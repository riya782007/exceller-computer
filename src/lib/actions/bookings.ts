'use server'

import { createHash } from 'crypto'
import { headers } from 'next/headers'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { resolveSlot } from '@/lib/booking/slots'
import { notifyOwner } from '@/lib/notify/owner'
import type { ActionResult, Json, ServiceMode } from '@/types'

/** Plain-language service options, for the owner's alert message. */
const MODE_LABEL: Record<ServiceMode, string> = {
  walk_in: 'Walk-in',
  pickup_drop: 'Pickup & drop',
  on_site: 'On-site visit',
}

/**
 * Public booking intake.
 *
 * Anonymous visitors have no session, and `bookings` grants no anonymous insert,
 * so this runs with the service role. Everything therefore has to be validated
 * here: the shape with Zod, the requested window by re-deriving it from the
 * opaque slot key, and the request rate by a shared quota.
 *
 * Unlike `captureLead`, this is deliberately *not* fail-soft. A lead that fails
 * to save costs a follow-up call; a booking that appears to succeed but was
 * never stored means a customer turns up to a workshop expecting to be served.
 */

const MAX_BOOKINGS_PER_HOUR = 5

const bookingSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your name.').max(100),
  phone: z.string().trim().min(10, 'Enter your mobile number.').max(20),
  email: z.string().trim().email('Enter a valid email or leave it blank.').max(200).optional().or(z.literal('')),

  serviceSlug: z.string().trim().max(120).optional().or(z.literal('')),
  deviceType: z.enum(['laptop', 'desktop', 'custom_pc', 'aio']).default('laptop'),
  deviceBrand: z.string().trim().max(60).optional().or(z.literal('')),
  deviceModel: z.string().trim().max(120).optional().or(z.literal('')),
  issueSummary: z.string().trim().max(1000).optional().or(z.literal('')),

  mode: z.enum(['walk_in', 'pickup_drop', 'on_site']),
  addressLine: z.string().trim().max(300).optional().or(z.literal('')),
  locality: z.string().trim().max(120).optional().or(z.literal('')),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit pincode.').optional().or(z.literal('')),

  /** Opaque key. Timestamps are never accepted from the client. */
  slotKey: z.string().trim().min(1, 'Choose a time slot.').max(32),

  // DPDP: itemised, not bundled. Service consent is required to fulfil the
  // request; marketing consent is genuinely optional and defaults to off.
  consentService: z.literal(true, {
    errorMap: () => ({ message: 'We need your permission to contact you about this repair.' }),
  }),
  consentMarketing: z.boolean().default(false),
})

export type BookingInput = z.input<typeof bookingSchema>

export interface BookingConfirmation {
  reference: string
  slotLabel: string
  mode: ServiceMode
  /**
   * True when this phone number already held that exact window, so the flow can
   * say "you already have this" rather than implying a second booking was made.
   */
  duplicate: boolean
}

/** Messages for the failure codes `create_booking` can return. */
const RPC_ERRORS: Record<string, string> = {
  invalid_phone: 'Enter a valid 10-digit Indian mobile number.',
  invalid_slot: 'That time slot is not valid. Please choose another.',
  slot_in_past: 'That time slot has already passed. Please choose another.',
  slot_full: 'That slot just filled up. Please pick a different time.',
  mode_unavailable: 'That service option is not available right now. Please choose another.',
  pincode_required: 'We need your pincode for a doorstep booking.',
  area_not_served: 'We do not cover that pincode for doorstep service yet. You can still visit the workshop.',
}

/**
 * The canonical shape the `bookings` table stores: bare 10 digits.
 *
 * Must match `public.canonical_mobile()` in migration 00012. If the application
 * sent `+919876543210` while the database stored `9876543210`, duplicate
 * detection would miss and one customer could occupy the same window repeatedly.
 */
function canonicalMobile(raw: string): string {
  return raw.replace(/\D/g, '').slice(-10)
}

/**
 * Quota key. Bound to the requesting network *and* the phone number, because a
 * phone-only key lets one script exhaust a stranger's allowance and lock them
 * out of booking, while an IP-only key throttles everyone behind one NAT.
 *
 * Deliberately coarse: the per-window advisory lock in the database is what
 * guarantees correctness, this only blunts obvious abuse.
 */
async function quotaKey(phone: string): Promise<string> {
  const salt = process.env.PUBLIC_CHAT_RATE_LIMIT_SALT ?? 'booking'
  let network = 'unknown'
  try {
    const requestHeaders = await headers()
    network =
      requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      requestHeaders.get('x-real-ip') ||
      'unknown'
  } catch {
    // Outside a request scope; the phone component still applies.
  }
  return createHash('sha256').update(`booking\u0000${salt}\u0000${network}\u0000${phone}`).digest('hex')
}

async function withinQuota(phone: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc('consume_public_agent_rate_limit', {
      p_key_hash: await quotaKey(phone),
      p_max_requests: MAX_BOOKINGS_PER_HOUR,
    })
    // A missing quota function must not stop a genuine customer booking.
    if (error) return true
    return data !== false
  } catch {
    return true
  }
}

export async function createBooking(input: BookingInput): Promise<ActionResult<BookingConfirmation>> {
  const parsed = bookingSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? 'Please check the details and try again.' }
  }
  const data = parsed.data

  // Server-side truth: the client sent a key, not a time.
  const slot = resolveSlot(data.slotKey)
  if (!slot) {
    return { success: false, error: 'That time slot is no longer available. Please choose another.' }
  }

  // Stored canonically as bare 10 digits, matching the table's CHECK constraint.
  const phone = canonicalMobile(data.phone)
  if (!/^[6-9]\d{9}$/.test(phone)) {
    return { success: false, error: 'Enter a valid 10-digit Indian mobile number.' }
  }

  if (data.mode !== 'walk_in' && (!data.addressLine || !data.pincode)) {
    return { success: false, error: 'We need your address and pincode for a doorstep booking.' }
  }

  if (!(await withinQuota(phone))) {
    return {
      success: false,
      error: 'You have made several booking requests recently. Please call the workshop so we can help directly.',
    }
  }

  try {
    const { data: result, error } = await createAdminClient().rpc('create_booking', {
      payload: {
        full_name: data.fullName,
        phone,
        email: data.email || null,
        service_slug: data.serviceSlug || null,
        device_type: data.deviceType,
        device_brand: data.deviceBrand || null,
        device_model: data.deviceModel || null,
        issue_summary: data.issueSummary || null,
        mode: data.mode,
        address_line: data.addressLine || null,
        locality: data.locality || null,
        pincode: data.pincode || null,
        slot_start: slot.startIso,
        slot_end: slot.endIso,
        // Forwarded, not hardcoded. The schema requires it, but writing `true`
        // here would mean the stored consent record reflects the code's
        // assumption rather than what the customer actually ticked.
        consent_service: data.consentService,
        consent_marketing: data.consentMarketing,
        source: 'website_booking',
      } as unknown as Json,
    })

    if (error) {
      console.error('[createBooking] rpc failed:', error.message)
      return {
        success: false,
        error: 'We could not save your booking. Please try again, or message us on WhatsApp and we will book it for you.',
      }
    }

    const payload = (result ?? {}) as {
      ok?: boolean
      reference?: string
      error?: string
      duplicate?: boolean
    }

    if (!payload.ok || !payload.reference) {
      const code = payload.error ?? ''
      return { success: false, error: RPC_ERRORS[code] ?? 'That slot is no longer available. Please choose another.' }
    }

    /*
     * Tell the owner, unless this was a duplicate — a customer double-tapping
     * should not buzz the owner's phone twice for one booking.
     *
     * Awaited rather than fired and forgotten: a promise left running after the
     * response can be killed when the serverless function freezes, which is
     * exactly the "notification sometimes never arrives" bug that makes a feature
     * like this untrustworthy. `notifyOwner` fails fast and never throws.
     */
    if (payload.duplicate !== true) {
      await notifyOwner({
        headline: `New booking request — ${slot.label}`,
        detail:
          `${data.fullName} (${phone}) · ${MODE_LABEL[data.mode]} · ` +
          `${data.deviceBrand || ''} ${data.deviceType}`.replace(/\s+/g, ' ').trim() +
          ` · ref ${payload.reference}`,
        path: '/admin/bookings',
      })
    }

    return {
      success: true,
      data: {
        reference: payload.reference,
        slotLabel: slot.label,
        mode: data.mode,
        duplicate: payload.duplicate === true,
      },
    }
  } catch (caught) {
    console.error('[createBooking] unexpected error:', caught instanceof Error ? caught.message : 'unknown')
    return {
      success: false,
      error: 'We could not save your booking. Please try again, or message us on WhatsApp and we will book it for you.',
    }
  }
}

/* --------------------------------------------------------------- availability */

export interface SlotAvailability {
  /** Slot keys that are full for the chosen mode. */
  fullSlotKeys: string[]
  /** False when the mode is switched off entirely (capacity 0). */
  modeAvailable: boolean
}

// Not exported: a "use server" module may only export async functions, so this
// stays module-local. The client-side list of modes lives in the flow component.
const SERVICE_MODES: readonly ServiceMode[] = ['walk_in', 'pickup_drop', 'on_site']

/** Converts an instant back to the IST-local key the picker uses. */
function slotKeyFromInstant(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso))
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? '00'
  const hour = String(Number(read('hour')) % 24).padStart(2, '0')
  return `${read('year')}-${read('month')}-${read('day')}T${hour}:00`
}

export type AvailabilityByMode = Record<ServiceMode, SlotAvailability>

/**
 * Availability for every mode in one round trip.
 *
 * The picker has to know this up front: capacity is per mode, so a window that
 * is full for on-site visits may still be open for walk-ins. Fetching only the
 * default mode meant switching to "technician visits me" showed windows that
 * `create_booking` would then refuse with "that slot just filled up" — after the
 * customer had already typed their address.
 */
export async function getAvailabilityByMode(fromIso: string, toIso: string): Promise<AvailabilityByMode> {
  const open: SlotAvailability = { fullSlotKeys: [], modeAvailable: true }
  // Degrades to "everything looks open" — create_booking still enforces truth,
  // so the worst case is a customer being asked to pick again.
  const fallback: AvailabilityByMode = { walk_in: open, pickup_drop: open, on_site: open }

  try {
    const admin = createAdminClient()

    const { data: capacityRows } = await admin.from('booking_capacity').select('mode, max_per_slot')
    const capacityByMode = new Map<ServiceMode, number>(
      (capacityRows ?? []).map((row): [ServiceMode, number] => [row.mode, row.max_per_slot])
    )

    const usageByMode = await Promise.all(
      SERVICE_MODES.map((mode) => admin.rpc('booking_slot_usage', { p_mode: mode, p_from: fromIso, p_to: toIso }))
    )

    const result: AvailabilityByMode = { ...fallback }
    SERVICE_MODES.forEach((mode, index) => {
      const capacity = capacityByMode.get(mode) ?? 0
      if (capacity <= 0) {
        result[mode] = { fullSlotKeys: [], modeAvailable: false }
        return
      }
      const usage = usageByMode[index]?.data
      const rows = Array.isArray(usage) ? usage : []
      result[mode] = {
        fullSlotKeys: rows
          .filter((row) => Number(row.taken) >= capacity)
          .map((row) => slotKeyFromInstant(row.slot_start)),
        modeAvailable: true,
      }
    })
    return result
  } catch {
    return fallback
  }
}

export interface ServiceArea {
  pincode: string
  areaName: string
  supportsPickup: boolean
  supportsOnSite: boolean
}

export async function getServiceAreas(): Promise<ServiceArea[]> {
  try {
    const { data, error } = await createAdminClient()
      .from('service_pincodes')
      .select('pincode, area_name, supports_pickup, supports_on_site')
      .eq('is_active', true)
      .order('area_name')

    if (error || !data) return []
    return data.map((row) => ({
      pincode: row.pincode,
      areaName: row.area_name,
      supportsPickup: row.supports_pickup,
      supportsOnSite: row.supports_on_site,
    }))
  } catch {
    return []
  }
}
