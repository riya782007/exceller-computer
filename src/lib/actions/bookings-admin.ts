'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import { formatSlotRange, resolveSlot } from '@/lib/booking/slots'
import { notifyBookingCancelled, notifyBookingConfirmed, notifyBookingRescheduled } from '@/lib/whatsapp/notify'
import type { ActionResult, BookingStatus } from '@/types'

/**
 * Staff-side booking management.
 *
 * Every state change goes through a database function rather than a bare
 * UPDATE, so the lifecycle rules, the capacity rules and the booking-to-job
 * conversion are enforced in one place regardless of which screen calls them.
 */

const idSchema = z.string().uuid('Invalid booking.')

const NOT_AUTHORISED = 'You are not authorised to manage bookings.'

function revalidate(): void {
  revalidatePath('/admin/bookings')
  revalidatePath('/admin/dashboard')
}

function failure(error: unknown, fallback: string): string {
  // Postgres RAISE messages here are written for staff, so they are safe to surface.
  if (error instanceof Error && error.message) return error.message
  return fallback
}

/** Shape every booking RPC in migration 00012 returns. */
interface RpcResult {
  ok?: boolean
  error?: string
  [key: string]: unknown
}

async function transition(
  bookingId: string,
  status: BookingStatus,
  reason?: string
): Promise<ActionResult<undefined>> {
  try {
    await requireRole('admin')
    const parsed = idSchema.safeParse(bookingId)
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message }

    const { error } = await createAdminClient().rpc('transition_booking_status', {
      p_booking_id: parsed.data,
      p_new_status: status,
      p_reason: reason ?? null,
    })

    if (error) return { success: false, error: failure(error, 'That status change is not allowed.') }
    revalidate()
    return { success: true, data: undefined }
  } catch {
    return { success: false, error: NOT_AUTHORISED }
  }
}

/**
 * Confirms the slot and tells the customer on WhatsApp.
 *
 * The message is sent after the status change, and its failure is not allowed to
 * fail the confirmation: the booking genuinely is confirmed either way, and the
 * owner still has the WhatsApp button on the row. Reported separately so staff
 * know whether they need to send it by hand.
 */
export async function confirmBooking(
  bookingId: string
): Promise<ActionResult<{ notified: boolean; notifyDetail: string | null }>> {
  const changed = await transition(bookingId, 'confirmed')
  if (!changed.success) return changed

  let notified = false
  let notifyDetail: string | null = null

  try {
    const { data } = await createAdminClient()
      .from('bookings')
      .select('reference, full_name, phone, slot_start, slot_end')
      .eq('id', bookingId)
      .maybeSingle()

    if (data) {
      const outcome = await notifyBookingConfirmed({
        phone: data.phone,
        customerName: data.full_name,
        reference: data.reference,
        slotLabel: formatSlotRange(data.slot_start, data.slot_end),
      })
      notified = outcome.sent
      notifyDetail = outcome.sent ? null : outcome.detail
    }
  } catch (caught) {
    notifyDetail = caught instanceof Error ? caught.message : 'WhatsApp notification failed.'
    console.error('[confirmBooking] notification failed:', notifyDetail)
  }

  return { success: true, data: { notified, notifyDetail } }
}

export async function cancelBooking(input: {
  bookingId: string
  reason: string
}): Promise<ActionResult<undefined>> {
  const reason = input.reason.trim()
  if (reason.length < 3) return { success: false, error: 'Give a short reason so the customer can be told why.' }
  if (reason.length > 300) return { success: false, error: 'Keep the reason under 300 characters.' }

  // Read the booking before cancelling: the reason is stored on the row, but the
  // customer's name and slot are needed for the message and reading them after
  // the transition is one more round trip for no benefit.
  let notice: { phone: string; customerName: string; reference: string; slotLabel: string } | null = null
  try {
    const { data } = await createAdminClient()
      .from('bookings')
      .select('reference, full_name, phone, slot_start, slot_end')
      .eq('id', input.bookingId)
      .maybeSingle()
    if (data) {
      notice = {
        phone: data.phone,
        customerName: data.full_name,
        reference: data.reference,
        slotLabel: formatSlotRange(data.slot_start, data.slot_end),
      }
    }
  } catch {
    // Cancelling matters more than telling them about it.
  }

  const changed = await transition(input.bookingId, 'cancelled', reason)
  if (!changed.success) return changed

  if (notice) {
    // Telling someone their slot is gone is the message that matters most, but a
    // WhatsApp failure must not leave the booking in limbo.
    await notifyBookingCancelled({ ...notice, reason }).catch(() => undefined)
  }

  return { success: true, data: undefined }
}

export async function markBookingNoShow(bookingId: string): Promise<ActionResult<undefined>> {
  return transition(bookingId, 'no_show', 'Customer did not arrive')
}

/* --------------------------------------------------------------- reschedule */

const RESCHEDULE_ERRORS: Record<string, string> = {
  not_found: 'That booking no longer exists. Reload the page.',
  not_open: 'Only requested or confirmed bookings can be moved.',
  invalid_slot: 'That window is not a valid two-hour slot.',
  slot_full: 'That window is already full for this service option. Pick another.',
}

/**
 * Moves an open booking to a different window.
 *
 * The window is re-derived from the opaque key server-side, then the database
 * re-checks capacity under the same advisory lock `create_booking` uses. A plain
 * UPDATE here would let staff quietly overfill a window that a customer would
 * have been refused.
 */
export async function rescheduleBooking(input: {
  bookingId: string
  slotKey: string
}): Promise<ActionResult<{ slotLabel: string }>> {
  try {
    await requireRole('admin')
    const parsed = idSchema.safeParse(input.bookingId)
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message }

    const slot = resolveSlot(input.slotKey)
    if (!slot) return { success: false, error: 'That window is not bookable. Choose another.' }

    const { data, error } = await createAdminClient().rpc('reschedule_booking', {
      p_booking_id: parsed.data,
      p_slot_start: slot.startIso,
      p_slot_end: slot.endIso,
    })

    if (error) return { success: false, error: failure(error, 'Could not move the booking.') }

    const result = (data ?? {}) as RpcResult
    if (!result.ok) {
      const code = typeof result.error === 'string' ? result.error : ''
      return { success: false, error: RESCHEDULE_ERRORS[code] ?? 'Could not move the booking.' }
    }

    // A moved slot the customer does not know about is worse than no move at
    // all — they turn up at the old time. Best effort, never fatal.
    try {
      const { data: moved } = await createAdminClient()
        .from('bookings')
        .select('reference, full_name, phone, slot_start, slot_end')
        .eq('id', parsed.data)
        .maybeSingle()

      if (moved) {
        await notifyBookingRescheduled({
          phone: moved.phone,
          customerName: moved.full_name,
          reference: moved.reference,
          slotLabel: formatSlotRange(moved.slot_start, moved.slot_end),
        })
      }
    } catch (caught) {
      console.error(
        '[rescheduleBooking] notification failed:',
        caught instanceof Error ? caught.message : 'unknown'
      )
    }

    revalidate()
    return { success: true, data: { slotLabel: slot.label } }
  } catch {
    return { success: false, error: NOT_AUTHORISED }
  }
}

/* --------------------------------------------------------------- staff note */

export async function saveBookingNote(input: {
  bookingId: string
  note: string
}): Promise<ActionResult<undefined>> {
  try {
    await requireRole('admin')
    const parsed = idSchema.safeParse(input.bookingId)
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message }
    if (input.note.length > 1000) return { success: false, error: 'Keep the note under 1,000 characters.' }

    // `.select('id')` so a filter that matched nothing is reported as a failure.
    // Without it, saving a note against a deleted booking returned success and
    // the note was silently lost.
    const { data, error } = await createAdminClient()
      .from('bookings')
      .update({ staff_note: input.note.trim() || null })
      .eq('id', parsed.data)
      .select('id')

    if (error) return { success: false, error: 'Could not save the note.' }
    if (!data || data.length === 0) {
      return { success: false, error: 'That booking no longer exists. Reload the page.' }
    }

    revalidate()
    return { success: true, data: undefined }
  } catch {
    return { success: false, error: NOT_AUTHORISED }
  }
}

/* ------------------------------------------------------------- convert to job */

const CONVERT_ERRORS: Record<string, string> = {
  not_found: 'That booking no longer exists. Reload the page.',
  not_confirmed: 'Confirm the booking before turning it into a repair job.',
  // The customer is created from the booking now, so 'no_customer' and
  // 'ambiguous_customer' are gone. What can still fail is the booking's own
  // details being unusable — which points at the booking, not at a missing record.
  invalid_phone: 'This booking has an unusable phone number, so no customer record could be opened for it.',
  invalid_name: 'This booking has no usable name, so no customer record could be opened for it.',
  customer_failed: 'The customer record could not be opened. Try again, or add the customer manually first.',
}

export interface ConversionResult {
  jobId: string
  jobCardNumber: string
  /** True when the booking had already been converted, so this was a no-op. */
  already: boolean
  /**
   * True when a new customer record was opened from the booking's details.
   *
   * Worth telling the owner: the system just created a record on his behalf, and
   * silently doing that is how people stop trusting a tool.
   */
  customerCreated: boolean
}

/**
 * Turns a confirmed booking into a repair job.
 *
 * All of it — finding or creating the customer, inserting the job, flipping the
 * booking to `converted` and storing the link — happens inside
 * `convert_booking_to_job()`. Doing it in steps from here meant a double-click
 * created two jobs, and a failure between the insert and the transition left an
 * orphan job with the booking still showing as confirmed.
 *
 * Since migration 00016 the customer is created from the booking rather than
 * required to exist first. Requiring it was a dead end: `profiles` needed a
 * Supabase login, so no customer could exist and every conversion failed.
 */
export async function convertBookingToJob(bookingId: string): Promise<ActionResult<ConversionResult>> {
  try {
    await requireRole('admin')
    const parsed = idSchema.safeParse(bookingId)
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message }

    const { data, error } = await createAdminClient().rpc('convert_booking_to_job', {
      p_booking_id: parsed.data,
    })

    if (error) return { success: false, error: failure(error, 'Could not create the repair job.') }

    const result = (data ?? {}) as RpcResult
    if (!result.ok) {
      const code = typeof result.error === 'string' ? result.error : ''
      return { success: false, error: CONVERT_ERRORS[code] ?? 'Could not create the repair job.' }
    }

    const jobId = typeof result.job_id === 'string' ? result.job_id : null
    const jobCardNumber = typeof result.job_card_number === 'string' ? result.job_card_number : null
    if (!jobId || !jobCardNumber) {
      return {
        success: false,
        error: 'The repair job was created but its job card could not be read. Check the Jobs screen.',
      }
    }

    revalidate()
    revalidatePath('/admin/jobs')
    // A customer may have just been opened, so the list and the pickers change.
    revalidatePath('/admin/customers')
    revalidatePath('/admin/jobs/new')

    return {
      success: true,
      data: {
        jobId,
        jobCardNumber,
        already: result.already === true,
        customerCreated: result.customer_created === true,
      },
    }
  } catch {
    return { success: false, error: NOT_AUTHORISED }
  }
}
