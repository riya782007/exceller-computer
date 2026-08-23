import 'server-only'
import { siteUrl } from '@/lib/constants'
import { sendOwnerWhatsApp } from '@/lib/whatsapp/notify'
import { escapeTelegramHtml, sendTelegramMessage, telegramCredentials } from './telegram'

/**
 * Telling the owner that work arrived.
 *
 * This is the piece the whole console depends on and never had. Every screen is
 * built around answering a customer within the hour, and until now the only way
 * to discover a booking was to open a browser and look. A booking made at 9pm was
 * found the next morning, by which point the customer had called someone else.
 *
 * CHANNEL ORDER, AND WHY
 *
 * Channels are tried in order and the first success wins. Two configured channels
 * should not mean two buzzes for one booking — an owner who is spammed starts
 * ignoring alerts, which is worse than having none.
 *
 *   1. Telegram — free, instant, no approval process, no messaging window.
 *   2. WhatsApp — the fallback, because Meta refuses free-form messages outside
 *      24 hours of the recipient writing to you, so it only works once an
 *      approved template exists.
 *
 * Every attempt is recorded even after one succeeds, so the caller and the logs
 * can tell "delivered by Telegram" from "delivered because WhatsApp caught it".
 */

export interface OwnerAlert {
  /** One line the owner reads on a lock screen. Keep it short. */
  headline: string
  /** Who and what, so the owner can act without opening the console. */
  detail: string
  /** Console path to deep-link to, e.g. `/admin/bookings`. */
  path?: string
}

export type OwnerChannel = 'telegram' | 'whatsapp'

export interface ChannelAttempt {
  channel: OwnerChannel
  sent: boolean
  /** Why it failed, or null on success. */
  detail: string | null
}

export interface OwnerAlertResult {
  delivered: boolean
  /** Which channel actually carried it, when one did. */
  via: OwnerChannel | null
  attempts: ChannelAttempt[]
  /** True when nothing is configured at all — a setup problem, not a failure. */
  unconfigured: boolean
}

/** True when at least one channel could deliver. Used by Settings. */
export function ownerAlertsConfigured(): boolean {
  return telegramCredentials() !== null || Boolean(process.env.OWNER_ALERT_WHATSAPP?.trim())
}

function absoluteLink(path: string | undefined): string | null {
  if (!path) return null
  return `${siteUrl()}${path.startsWith('/') ? path : `/${path}`}`
}

/**
 * Sends the alert on the first channel that works.
 *
 * Never throws. Callers are all "something good just happened" paths, and an
 * alert failing must never undo the booking or enquiry it was announcing.
 */
export async function notifyOwner(alert: OwnerAlert): Promise<OwnerAlertResult> {
  const attempts: ChannelAttempt[] = []
  const link = absoluteLink(alert.path)

  if (!ownerAlertsConfigured()) {
    return {
      delivered: false,
      via: null,
      attempts,
      unconfigured: true,
    }
  }

  /* ------------------------------------------------------------- 1. Telegram */
  if (telegramCredentials()) {
    // Escaped because headline and detail carry customer-supplied text.
    const html =
      `<b>${escapeTelegramHtml(alert.headline)}</b>\n${escapeTelegramHtml(alert.detail)}` +
      (link ? `\n\n<a href="${escapeTelegramHtml(link)}">Open the console</a>` : '')

    const result = await sendTelegramMessage({ html })
    attempts.push({ channel: 'telegram', sent: result.sent, detail: result.detail })
    if (result.sent) return { delivered: true, via: 'telegram', attempts, unconfigured: false }
  }

  /* ------------------------------------------------------------- 2. WhatsApp */
  const whatsapp = await sendOwnerWhatsApp({
    headline: alert.headline,
    detail: link ? `${alert.detail}\n${link}` : alert.detail,
  })
  if (whatsapp.reason !== 'not_configured') {
    attempts.push({ channel: 'whatsapp', sent: whatsapp.sent, detail: whatsapp.detail })
    if (whatsapp.sent) return { delivered: true, via: 'whatsapp', attempts, unconfigured: false }
  }

  // Configured but nothing got through. Worth a log line: the owner believes
  // they are being alerted, and silently failing would make that belief false.
  console.error(
    '[notify] owner alert undelivered:',
    attempts.map((attempt) => `${attempt.channel}=${attempt.detail ?? 'failed'}`).join('; ') || 'no channel attempted'
  )

  return { delivered: false, via: null, attempts, unconfigured: false }
}
