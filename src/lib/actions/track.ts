'use server'

import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { notifyOwner } from '@/lib/notify/owner'
import type { JobStatus, PaymentStatus, ServiceMode } from '@/types'

/**
 * The customer side of job tracking.
 *
 * Every function here takes a raw token and nothing else. The token *is* the
 * credential — there is no session, because the customer has no account — so these are
 * the only things a person with a tracking link can do, and they map one-to-one onto
 * the token RPCs, which are the only functions granted to `anon` in migration 00021.
 *
 * No `requireRole` here, on purpose. Requiring a role would defeat the entire feature.
 * Safety comes from the token being unguessable (244 bits) and from the RPC returning a
 * curated, customer-safe subset rather than a table row.
 */

// A token is always exactly two hex UUIDs concatenated. Anything else is rejected
// before it reaches the database, so a malformed guess never even hashes.
const tokenSchema = z.string().trim().regex(/^[0-9a-f]{64}$/i)

export type TrackError = 'not_found' | 'revoked' | 'expired' | 'invalid'

export interface TrackedJob {
  jobId: string
  jobCardNumber: string
  customerName: string | null
  device: string | null
  deviceType: string
  reportedFault: string
  diagnosis: string | null
  status: JobStatus
  serviceMode: ServiceMode | null
  estimatedCost: number | null
  /** Only present once the device is ready or delivered; withheld while it moves. */
  finalCost: number | null
  technicianName: string | null
  receivedAt: string | null
  diagnosedAt: string | null
  quotedAt: string | null
  approvedAt: string | null
  repairStartedAt: string | null
  readyAt: string | null
  deliveredAt: string | null
  cancelledAt: string | null
  invoiceNumber: string | null
  invoiceTotal: number | null
  invoicePaid: number | null
  invoiceBalance: number | null
  paymentStatus: PaymentStatus | null
  unreadFromStaff: number
}

export type TrackResult = { ok: true; job: TrackedJob } | { ok: false; error: TrackError }

/**
 * Resolves a tracking link to the customer-safe view of their repair.
 *
 * Returns a discriminated result rather than throwing, because the caller is a page
 * that must render something honest for a revoked or expired link — "this link is no
 * longer active" is a real answer, not an error to swallow.
 */
export async function getTrackedJob(token: string): Promise<TrackResult> {
  const parsed = tokenSchema.safeParse(token)
  if (!parsed.success) return { ok: false, error: 'invalid' }

  try {
    const { data, error } = await createAdminClient().rpc('resolve_job_by_token', { p_token: parsed.data })

    if (error) {
      console.error('[getTrackedJob] rpc failed:', error.message)
      return { ok: false, error: 'not_found' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      const code = typeof record.error === 'string' ? record.error : 'not_found'
      return { ok: false, error: normaliseError(code) }
    }

    return { ok: true, job: mapJob(record) }
  } catch {
    return { ok: false, error: 'not_found' }
  }
}

export interface ThreadMessage {
  id: string
  sender: 'customer' | 'staff'
  body: string
  createdAt: string
}

export type ThreadResult = { ok: true; messages: ThreadMessage[] } | { ok: false; error: TrackError }

/** The conversation, and marks the staff side read in the same call (the RPC is VOLATILE). */
export async function getTrackedThread(token: string): Promise<ThreadResult> {
  const parsed = tokenSchema.safeParse(token)
  if (!parsed.success) return { ok: false, error: 'invalid' }

  try {
    const { data, error } = await createAdminClient().rpc('job_thread_by_token', { p_token: parsed.data })

    if (error) {
      console.error('[getTrackedThread] rpc failed:', error.message)
      return { ok: false, error: 'not_found' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      return { ok: false, error: normaliseError(typeof record.error === 'string' ? record.error : 'not_found') }
    }

    const raw = Array.isArray(record.messages) ? record.messages : []
    const messages: ThreadMessage[] = raw.map((row) => {
      const m = row as Record<string, unknown>
      return {
        id: String(m.id),
        sender: m.sender === 'customer' ? 'customer' : 'staff',
        body: typeof m.body === 'string' ? m.body : '',
        createdAt: String(m.created_at),
      }
    })

    return { ok: true, messages }
  } catch {
    return { ok: false, error: 'not_found' }
  }
}

const POST_ERRORS: Record<string, string> = {
  empty: 'Type a message first.',
  too_long: 'That message is too long. Please shorten it.',
  not_found: 'This tracking link is no longer active.',
  revoked: 'This tracking link has been turned off. Please call us instead.',
  job_cancelled: 'This repair was cancelled, so messaging is closed. Please call us if you need anything.',
  rate_limited: 'You have sent a lot of messages in a short time. Please wait a little, or call us.',
}

export type PostResult = { ok: true } | { ok: false; message: string }

/* ------------------------------------------------------------- paying online */

export interface TrackedPayLink {
  shortUrl: string
  amount: number
}

/**
 * The live payment link for this repair, if one has been raised.
 *
 * Migration 00021 gave the customer a page showing what they owe; this is what turns it
 * into collected money. The same token that proves they hold the link gets them the
 * button to pay it — no login, and no card details on our domain, because the link opens
 * Razorpay's own hosted page.
 *
 * Returns null for "nothing to pay online right now", which is a normal answer: the shop
 * may be collecting cash at handover, or no link has been created yet.
 */
export async function getTrackedPayLink(token: string): Promise<TrackedPayLink | null> {
  const parsed = tokenSchema.safeParse(token)
  if (!parsed.success) return null

  try {
    const { data, error } = await createAdminClient().rpc('payment_link_by_token', { p_token: parsed.data })

    if (error) {
      // 42883 = the function is missing, i.e. migration 00023 has not been run. Not
      // surfaced to the customer: the page is still entirely useful without a pay button.
      if (error.code !== '42883') {
        console.error('[getTrackedPayLink] rpc failed:', error.message)
      }
      return null
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true || record.has_link !== true) return null

    const shortUrl = typeof record.short_url === 'string' ? record.short_url : null
    const amount = Number(record.amount)
    if (!shortUrl || !Number.isFinite(amount)) return null

    return { shortUrl, amount }
  } catch {
    return null
  }
}

/** Sends a customer message. All failure codes are mapped to a customer-facing sentence. */
export async function postTrackedMessage(token: string, body: string): Promise<PostResult> {
  const parsedToken = tokenSchema.safeParse(token)
  if (!parsedToken.success) return { ok: false, message: 'This tracking link is not valid.' }

  const trimmed = (body ?? '').trim()
  if (trimmed.length === 0) return { ok: false, message: POST_ERRORS.empty }
  if (trimmed.length > 2000) return { ok: false, message: POST_ERRORS.too_long }

  try {
    const { data, error } = await createAdminClient().rpc('post_job_message_by_token', {
      p_token: parsedToken.data,
      p_body: trimmed,
    })

    if (error) {
      console.error('[postTrackedMessage] rpc failed:', error.message)
      return { ok: false, message: 'Could not send your message. Please try again.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      const code = typeof record.error === 'string' ? record.error : ''
      return { ok: false, message: POST_ERRORS[code] ?? 'Could not send your message. Please try again.' }
    }

    return { ok: true }
  } catch {
    return { ok: false, message: 'Could not send your message. Please try again.' }
  }
}

/* ------------------------------------------------------------- live location */

export interface TrackedLocation {
  sharing: boolean
  latitude: number
  longitude: number
  accuracyMetres: number | null
  recordedAt: string
}

export async function getTrackedLocation(token: string): Promise<TrackedLocation | null> {
  const parsed = tokenSchema.safeParse(token)
  if (!parsed.success) return null

  try {
    const { data, error } = await createAdminClient().rpc('location_by_token', { p_token: parsed.data })
    if (error) {
      if (error.code !== '42883') {
        console.error('[getTrackedLocation] rpc failed:', error.message)
      }
      return null
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) return null
    if (record.sharing !== true) return { sharing: false, latitude: 0, longitude: 0, accuracyMetres: null, recordedAt: '' }

    const latitude = Number(record.latitude)
    const longitude = Number(record.longitude)
    const recordedAt = typeof record.recorded_at === 'string' ? record.recorded_at : ''
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !recordedAt) {
      return { sharing: false, latitude: 0, longitude: 0, accuracyMetres: null, recordedAt: '' }
    }

    return {
      sharing: true,
      latitude,
      longitude,
      accuracyMetres: numberOrNull(record.accuracy_metres),
      recordedAt,
    }
  } catch {
    return null
  }
}

const CALLBACK_ERRORS: Record<string, string> = {
  invalid: 'This tracking link is not valid.',
  not_found: 'This tracking link is no longer active.',
  revoked: 'This tracking link has been turned off. Please call us instead.',
  job_cancelled: 'This repair was cancelled. Please call us if you still need help.',
}

export async function requestTrackedCallback(token: string): Promise<PostResult> {
  const parsed = tokenSchema.safeParse(token)
  if (!parsed.success) return { ok: false, message: CALLBACK_ERRORS.invalid }

  try {
    const { data, error } = await createAdminClient().rpc('request_callback_by_token', { p_token: parsed.data })
    if (error) {
      if (error.code === '42883') {
        return { ok: false, message: 'Call-back requests are not available yet. Please call us instead.' }
      }
      console.error('[requestTrackedCallback] rpc failed:', error.message)
      return { ok: false, message: 'Could not send that request. Please call us instead.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      const code = typeof record.error === 'string' ? record.error : ''
      return { ok: false, message: CALLBACK_ERRORS[code] ?? 'Could not send that request. Please call us instead.' }
    }

    if (record.duplicate !== true) {
      const jobId = typeof record.job_id === 'string' ? record.job_id : null
      await notifyOwner({
        headline: 'Customer asked you to call',
        detail: 'They tapped “please call me” on their tracking page.',
        path: jobId ? `/admin/jobs/${jobId}` : '/admin/jobs',
      })
    }

    return { ok: true }
  } catch {
    return { ok: false, message: 'Could not send that request. Please call us instead.' }
  }
}

/* -------------------------------------------------------------------- helpers */

function normaliseError(code: string): TrackError {
  if (code === 'revoked' || code === 'expired') return code
  return 'not_found'
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function mapJob(record: Record<string, unknown>): TrackedJob {
  return {
    jobId: String(record.job_id),
    jobCardNumber: String(record.job_card_number),
    customerName: stringOrNull(record.customer_name),
    device: stringOrNull(record.device),
    deviceType: typeof record.device_type === 'string' ? record.device_type : 'device',
    reportedFault: typeof record.reported_fault === 'string' ? record.reported_fault : '',
    diagnosis: stringOrNull(record.diagnosis),
    status: record.status as JobStatus,
    serviceMode: (record.service_mode ?? null) as ServiceMode | null,
    estimatedCost: numberOrNull(record.estimated_cost),
    finalCost: numberOrNull(record.final_cost),
    technicianName: stringOrNull(record.technician_name),
    receivedAt: stringOrNull(record.received_at),
    diagnosedAt: stringOrNull(record.diagnosed_at),
    quotedAt: stringOrNull(record.quoted_at),
    approvedAt: stringOrNull(record.approved_at),
    repairStartedAt: stringOrNull(record.repair_started_at),
    readyAt: stringOrNull(record.ready_at),
    deliveredAt: stringOrNull(record.delivered_at),
    cancelledAt: stringOrNull(record.cancelled_at),
    invoiceNumber: stringOrNull(record.invoice_number),
    invoiceTotal: numberOrNull(record.invoice_total),
    invoicePaid: numberOrNull(record.invoice_paid),
    invoiceBalance: numberOrNull(record.invoice_balance),
    paymentStatus: (record.payment_status ?? null) as PaymentStatus | null,
    unreadFromStaff: numberOrNull(record.unread_from_staff) ?? 0,
  }
}
