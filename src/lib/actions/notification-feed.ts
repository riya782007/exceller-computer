'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ActionResult } from '@/types'
import type { NotificationSeverity } from '@/types/database'

/**
 * Reading the in-app notification centre.
 *
 * Kept separate from `notifications.ts`, which is about pushing owner alerts *out*
 * over Telegram. This file is the feed the console reads *in*. Same word, opposite
 * direction, and merging them would produce a module nobody can reason about.
 *
 * Every read goes through here rather than straight from the browser to Supabase.
 * Notification bodies quote customer names and payment amounts, and the owner's
 * console session is an access code (migration 00011) rather than a Supabase JWT —
 * so the browser has no identity Postgres could enforce RLS against. Authorising
 * on the server and using the service role is the only shape that protects the data
 * and still works for the one person who most needs the alerts.
 */

export interface NotificationItem {
  id: string
  kind: string
  severity: NotificationSeverity
  title: string
  body: string | null
  href: string | null
  readAt: string | null
  createdAt: string
}

export interface NotificationFeed {
  items: NotificationItem[]
  unread: number
  /** Set when the notifications table is not there yet, so the UI can say which migration to run. */
  needsMigration?: boolean
}

/** Postgres: relation does not exist. Migration 00018 has not been run. */
const UNDEFINED_TABLE = '42P01'

const DEFAULT_LIMIT = 12
const MAX_LIMIT = 60

/**
 * The badge count and the most recent items in a single round trip.
 *
 * Deliberately one call rather than two. The console polls this as a fallback for
 * the realtime signal, and on Vercel every extra invocation on a 25-second timer is
 * a recurring cost for the life of the business.
 */
export async function getNotificationFeed(limit = DEFAULT_LIMIT): Promise<ActionResult<NotificationFeed>> {
  try {
    await requireRole('admin', 'technician')
    const take = Math.min(Math.max(Math.trunc(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT)

    const supabase = createAdminClient()
    const [listResult, countResult] = await Promise.all([
      supabase
        .from('notifications')
        .select('id, kind, severity, title, body, href, read_at, created_at')
        .order('created_at', { ascending: false })
        .limit(take),
      supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .is('read_at', null),
    ])

    if (listResult.error) {
      if (listResult.error.code === UNDEFINED_TABLE) {
        return { success: true, data: { items: [], unread: 0, needsMigration: true } }
      }
      console.error('[getNotificationFeed] failed:', listResult.error.message)
      return { success: false, error: 'Could not load your alerts.' }
    }

    const items: NotificationItem[] = (listResult.data ?? []).map((row) => ({
      id: row.id,
      kind: row.kind,
      severity: row.severity,
      title: row.title,
      body: row.body,
      href: row.href,
      readAt: row.read_at,
      createdAt: row.created_at,
    }))

    /*
     * A failed count must not blank the list. Showing the alerts with a missing
     * badge is far better than showing nothing because one of two queries tripped.
     */
    const unread = countResult.error ? items.filter((item) => item.readAt === null).length : (countResult.count ?? 0)

    return { success: true, data: { items, unread } }
  } catch {
    return { success: false, error: 'You are not authorised to view alerts.' }
  }
}

const markSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200).optional(),
})

/**
 * Marks alerts read. Omitting `ids` clears everything — the "mark all read" button.
 *
 * Returns the number actually cleared so the badge is corrected from the database
 * rather than from what the browser assumed. If two devices are open, an optimistic
 * count on one of them is already wrong.
 */
export async function markNotificationsRead(input: { ids?: string[] } = {}): Promise<ActionResult<{ cleared: number }>> {
  try {
    await requireRole('admin', 'technician')
    const parsed = markSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: 'Could not work out which alerts to clear.' }
    }

    const { data, error } = await createAdminClient().rpc('mark_notifications_read', {
      p_ids: parsed.data.ids ?? null,
    })

    if (error) {
      if (error.code === UNDEFINED_TABLE) {
        return { success: false, error: 'Alerts are not installed yet. Run migration 00018.' }
      }
      console.error('[markNotificationsRead] failed:', error.message)
      return { success: false, error: 'Could not clear those alerts.' }
    }

    revalidatePath('/admin/notifications')
    return { success: true, data: { cleared: typeof data === 'number' ? data : 0 } }
  } catch {
    return { success: false, error: 'You are not authorised to clear alerts.' }
  }
}

/* ------------------------------------------------------------- push enrolment */

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  p256dh: z.string().min(8).max(255),
  auth: z.string().min(8).max(255),
  userAgent: z.string().max(400).optional(),
})

/**
 * Stores a browser push endpoint.
 *
 * Nothing sends to these yet — that needs a VAPID key pair the owner has not
 * generated. Enrolling from the first deploy anyway, because the alternative is
 * walking round every installed phone and re-enabling notifications on the day the
 * keys are added.
 */
export async function savePushSubscription(input: unknown): Promise<ActionResult<undefined>> {
  try {
    const actor = await requireRole('admin', 'technician')
    const parsed = subscriptionSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: 'That subscription was not valid.' }
    }

    const { error } = await createAdminClient()
      .from('push_subscriptions')
      .upsert(
        {
          endpoint: parsed.data.endpoint,
          p256dh: parsed.data.p256dh,
          auth: parsed.data.auth,
          // Null for the owner's access-code session, which has no profiles row.
          user_id: actor.userId,
          user_agent: parsed.data.userAgent ?? null,
          // Re-enrolling clears a previous failure: the device is demonstrably alive.
          failed_at: null,
        },
        { onConflict: 'endpoint' }
      )

    if (error) {
      if (error.code === UNDEFINED_TABLE) {
        return { success: false, error: 'Push is not installed yet. Run migration 00018.' }
      }
      console.error('[savePushSubscription] failed:', error.message)
      return { success: false, error: 'Could not enable notifications on this device.' }
    }

    return { success: true, data: undefined }
  } catch {
    return { success: false, error: 'You are not authorised to enable notifications.' }
  }
}
