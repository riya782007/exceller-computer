'use server'

import { requireRole } from '@/lib/auth/require-role'
import { buildBriefing, formatBriefing } from '@/lib/notify/briefing'
import { notifyOwner } from '@/lib/notify/owner'
import { verifyTelegramBot } from '@/lib/notify/telegram'
import type { ActionResult } from '@/types'

/**
 * Letting the owner prove alerts work, from the console, in one click.
 *
 * Setting up a notification channel is the one job where "it looks configured" and
 * "it works" are completely different states, and the failure is silent: a
 * mistyped chat id or a bot the owner has not messaged yet behaves exactly like a
 * working setup until a real booking is missed. Testing it any other way means
 * curl, which is not a reasonable thing to ask.
 */

export interface AlertTestResult {
  delivered: boolean
  /** Which channel carried it — so the owner learns which one is actually live. */
  via: string | null
  /** Per-channel failure reasons, plain enough to act on. */
  problems: string[]
}

function describeAttempts(attempts: Array<{ channel: string; sent: boolean; detail: string | null }>): string[] {
  return attempts
    .filter((attempt) => !attempt.sent)
    .map((attempt) => `${attempt.channel}: ${attempt.detail ?? 'failed for an unknown reason'}`)
}

/** Sends a harmless test alert on whichever channel is configured. */
export async function sendTestOwnerAlert(): Promise<ActionResult<AlertTestResult>> {
  try {
    await requireRole('admin')

    const result = await notifyOwner({
      headline: 'Test alert from Exeller Computer',
      detail:
        'If you are reading this on your phone, alerts are working. Real ones arrive when a booking comes in, ' +
        'when the website agent takes a number, and every morning at 9am.',
      path: '/admin/settings',
    })

    if (result.unconfigured) {
      return {
        success: false,
        error:
          'No alert channel is set up yet. Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Vercel — it takes about a minute and costs nothing.',
      }
    }

    return {
      success: true,
      data: {
        delivered: result.delivered,
        via: result.via,
        problems: describeAttempts(result.attempts),
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to send test alerts.' }
  }
}

/**
 * Sends the morning briefing now.
 *
 * Useful for seeing what it will actually say, and for a mid-day catch-up on a
 * busy Saturday without opening the console.
 */
export async function sendBriefingNow(): Promise<ActionResult<AlertTestResult & { quiet: boolean }>> {
  try {
    await requireRole('admin')

    const briefing = await buildBriefing()
    const { headline, detail } = formatBriefing(briefing)
    const result = await notifyOwner({ headline, detail, path: '/admin/dashboard' })

    if (result.unconfigured) {
      return {
        success: false,
        error: 'No alert channel is set up yet, so there is nowhere to send the briefing.',
      }
    }

    return {
      success: true,
      data: {
        delivered: result.delivered,
        via: result.via,
        problems: describeAttempts(result.attempts),
        // Reported so the owner understands a quiet day, rather than assuming
        // the briefing is broken because it said very little.
        quiet: briefing.quiet,
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to send the briefing.' }
  }
}

export interface TelegramCheck {
  ok: boolean
  username: string | null
  detail: string | null
}

/**
 * Asks Telegram whether the bot token is genuinely valid.
 *
 * A revoked or mistyped token is indistinguishable from a working one until
 * delivery is attempted, so this asks the provider rather than checking that an
 * environment variable is non-empty.
 */
export async function checkTelegramBot(): Promise<ActionResult<TelegramCheck>> {
  try {
    await requireRole('admin')
    return { success: true, data: await verifyTelegramBot() }
  } catch {
    return { success: false, error: 'You are not authorised to check this.' }
  }
}
