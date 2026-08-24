'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import { siteUrl } from '@/lib/constants'
import type { ActionResult } from '@/types'

/**
 * The staff side of customer job tracking.
 *
 * Customers deliberately have no login — migration 00016 decoupled `profiles` from
 * `auth.users` so a walk-in record can exist without an account. So the customer
 * reaches their repair through a secret link, the way a courier tracking page works,
 * and everything customer-facing lives in `src/lib/actions/track.ts` behind the token.
 * This file is only ever called by an authenticated staff member.
 */

/** Postgres: relation or function does not exist. Migration 00021 has not been run. */
const UNDEFINED_TABLE = '42P01'
const UNDEFINED_FUNCTION = '42883'

function needsMigration(code: string | undefined): boolean {
  return code === UNDEFINED_TABLE || code === UNDEFINED_FUNCTION
}

/**
 * The full tracking URL for a raw token.
 *
 * Built from `siteUrl()` so a preview deployment links to itself rather than
 * advertising the production domain — the same rule the marketing metadata follows.
 */
function trackingUrl(token: string): string {
  return `${siteUrl()}/track/${token}`
}

/* -------------------------------------------------------------- issue / revoke */

export interface TrackLink {
  url: string
  /** A prefilled WhatsApp link that sends the customer their tracking URL. */
  whatsappHref: string | null
}

/**
 * Issues or rotates the customer's tracking link.
 *
 * The raw token comes back exactly once, here — the database keeps only its hash and
 * cannot reproduce it. Rotating is therefore also how a link is killed — every
 * previously shared URL stops resolving the moment a new hash is written.
 */
export async function issueTrackLink(jobId: string, customerPhone?: string | null): Promise<ActionResult<TrackLink>> {
  try {
    await requireRole('admin', 'technician')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const { data, error } = await createAdminClient().rpc('issue_job_track_token', { p_job_id: jobId })

    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Tracking is not installed yet. Run migration 00021.' }
      }
      console.error('[issueTrackLink] rpc failed:', error.message)
      return { success: false, error: 'Could not create a tracking link.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true || typeof record.token !== 'string') {
      return { success: false, error: 'Could not create a tracking link.' }
    }

    const url = trackingUrl(record.token)

    revalidatePath(`/admin/jobs/${jobId}`)

    return {
      success: true,
      data: {
        url,
        whatsappHref: buildWhatsAppShare(customerPhone, url),
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to manage tracking links.' }
  }
}

export async function revokeTrackLink(jobId: string): Promise<ActionResult<undefined>> {
  try {
    await requireRole('admin', 'technician')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const { data, error } = await createAdminClient().rpc('revoke_job_track_token', { p_job_id: jobId })

    if (error) {
      console.error('[revokeTrackLink] rpc failed:', error.message)
      return { success: false, error: 'Could not revoke the link.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      return { success: false, error: 'There is no active link to revoke.' }
    }

    revalidatePath(`/admin/jobs/${jobId}`)
    return { success: true, data: undefined }
  } catch {
    return { success: false, error: 'You are not authorised to manage tracking links.' }
  }
}

/**
 * A prefilled WhatsApp message carrying the tracking link.
 *
 * The whole point of the link is that it reaches the customer, and WhatsApp is how this
 * shop already talks to them. Returns null when there is no usable number rather than a
 * broken `wa.me/` with nothing after it.
 */
function buildWhatsAppShare(phone: string | null | undefined, url: string): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length < 10) return null

  // wa.me wants a country code; assume India for a bare 10-digit number, the same
  // assumption the rest of the app makes.
  const number = digits.length === 10 ? `91${digits}` : digits

  const message = `Hello, you can follow your repair with Exeller Computer here: ${url}\n\nYou can also reply on this page if you have any questions.`
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`
}

/* ---------------------------------------------------------------- the thread */

export interface StaffThreadMessage {
  id: string
  sender: 'customer' | 'staff'
  body: string
  createdAt: string
  readAt: string | null
}

export interface StaffThread {
  messages: StaffThreadMessage[]
  unreadFromCustomer: number
  /** True when a live link exists, so the UI can warn if a reply cannot yet be seen. */
  hasLiveLink: boolean
  linkRevoked: boolean
  needsMigration?: boolean
}

/**
 * The thread as staff see it, and marks the customer's messages read.
 *
 * Reads the table directly rather than through a token function, because this side is
 * already authenticated — the token path exists only for the person with no login.
 */
export async function getStaffThread(jobId: string): Promise<ActionResult<StaffThread>> {
  try {
    await requireRole('admin', 'technician')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const supabase = createAdminClient()

    const [{ data: rows, error }, { data: job }] = await Promise.all([
      supabase
        .from('job_messages')
        .select('id, sender, body, created_at, read_at')
        .eq('job_id', jobId)
        .order('created_at', { ascending: true }),
      supabase
        .from('repair_jobs')
        .select('track_token_hash, track_token_revoked_at')
        .eq('id', jobId)
        .maybeSingle(),
    ])

    if (error) {
      if (needsMigration(error.code)) {
        return { success: true, data: { messages: [], unreadFromCustomer: 0, hasLiveLink: false, linkRevoked: false, needsMigration: true } }
      }
      console.error('[getStaffThread] read failed:', error.message)
      return { success: false, error: 'Could not load the conversation.' }
    }

    const messages: StaffThreadMessage[] = (rows ?? []).map((row) => ({
      id: row.id,
      sender: row.sender,
      body: row.body,
      createdAt: row.created_at,
      readAt: row.read_at,
    }))

    const unreadFromCustomer = messages.filter((m) => m.sender === 'customer' && m.readAt === null).length

    /*
     * Opening the job card is reading the customer's messages.
     *
     * Awaited, not fired and forgotten. A serverless function is frozen the moment it
     * returns a response, so a floating promise is not "best effort" — it is a write
     * that lands sometimes, depending on timing. The result would be read receipts that
     * silently fail to stick, and staff answering a question they had already seen.
     *
     * The cost of awaiting is one indexed UPDATE on rows we have just read. The error is
     * swallowed rather than surfaced, because a failed receipt genuinely should not stop
     * the thread from being shown — but "swallow the error" and "do not wait for it" are
     * different decisions and only the first one was ever intended.
     */
    if (unreadFromCustomer > 0) {
      const { error: receiptError } = await supabase
        .from('job_messages')
        .update({ read_at: new Date().toISOString() })
        .eq('job_id', jobId)
        .eq('sender', 'customer')
        .is('read_at', null)

      if (receiptError) {
        console.error('[getStaffThread] read receipt failed:', receiptError.message)
      }
    }

    const hasLiveLink = Boolean(job?.track_token_hash) && !job?.track_token_revoked_at
    const linkRevoked = Boolean(job?.track_token_hash) && Boolean(job?.track_token_revoked_at)

    return { success: true, data: { messages, unreadFromCustomer, hasLiveLink, linkRevoked } }
  } catch {
    return { success: false, error: 'You are not authorised to view the conversation.' }
  }
}

const replySchema = z.object({
  jobId: z.string().uuid('Invalid job.'),
  body: z.string().trim().min(1, 'Type a message.').max(2000, 'That message is too long.'),
})

export interface StaffReplyResult {
  /** False when no live link exists yet — the message is stored but the customer cannot see it. */
  reachable: boolean
}

/** Posts a staff reply. Records who wrote it, and clears the customer's unread messages. */
export async function replyToCustomer(input: { jobId: string; body: string }): Promise<ActionResult<StaffReplyResult>> {
  try {
    const actor = await requireRole('admin', 'technician')
    const parsed = replySchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check your message.' }
    }

    const { data, error } = await createAdminClient().rpc('post_job_message_as_staff', {
      p_job_id: parsed.data.jobId,
      // Null for the owner's access-code session, which has no profiles row.
      p_author_id: actor.userId,
      p_body: parsed.data.body,
    })

    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Tracking is not installed yet. Run migration 00021.' }
      }
      console.error('[replyToCustomer] rpc failed:', error.message)
      return { success: false, error: 'Could not send that message.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      return { success: false, error: 'Could not send that message.' }
    }

    revalidatePath(`/admin/jobs/${parsed.data.jobId}`)
    return { success: true, data: { reachable: record.reachable === true } }
  } catch {
    return { success: false, error: 'You are not authorised to reply.' }
  }
}
