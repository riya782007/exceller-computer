import 'server-only'

/**
 * Telegram Bot API channel for owner alerts.
 *
 * WHY TELEGRAM, WHEN WHATSAPP IS ALREADY BUILT
 *
 * WhatsApp cannot reliably reach the owner. Meta only permits a free-form
 * message inside 24 hours of the recipient messaging you first, so an alert to
 * the owner's own mobile needs an approved template — and template approval is a
 * process with a queue. Until that is done, "a booking arrived" reaches nobody.
 *
 * Telegram has none of that. A bot token takes about a minute to create, there is
 * no template review, no messaging window, no per-message cost, and no monthly
 * limit that matters at this volume. It is the difference between the owner being
 * told today and being told after a Meta review.
 *
 * So Telegram is the primary alert channel and WhatsApp is the fallback. That is
 * the opposite of what you would guess for a business whose customers all use
 * WhatsApp — but this channel is for the *owner*, not for customers, and the
 * owner is one person who can install one app.
 */

const TELEGRAM_API = 'https://api.telegram.org'
/** Alerts fire while someone waits on a form, so they fail fast. */
const REQUEST_TIMEOUT_MS = 7_000

export interface TelegramCredentials {
  botToken: string
  chatId: string
}

function value(name: string): string | null {
  const raw = process.env[name]
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Null when either half is missing — a token with no chat has nowhere to send. */
export function telegramCredentials(): TelegramCredentials | null {
  const botToken = value('TELEGRAM_BOT_TOKEN')
  const chatId = value('TELEGRAM_CHAT_ID')
  if (!botToken || !chatId) return null
  return { botToken, chatId }
}

/**
 * Escapes text for Telegram's HTML parse mode.
 *
 * This matters more than it looks. Alert bodies carry customer names and fault
 * descriptions typed by anonymous visitors on the public website. A visitor
 * calling themselves `<b>` would otherwise break the message, and a determined
 * one could forge convincing-looking formatting in an alert the owner acts on.
 * Only three characters are special, so the fix is small and absolute.
 */
export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export interface TelegramSendResult {
  sent: boolean
  detail: string | null
}

/**
 * Sends a message to the owner's chat.
 *
 * Never throws: an alert is always a side effect of something more important
 * having just succeeded, and a Telegram outage must not roll that back.
 */
export async function sendTelegramMessage(input: {
  /** Already-escaped HTML. Use `escapeTelegramHtml` on anything untrusted. */
  html: string
}): Promise<TelegramSendResult> {
  const credentials = telegramCredentials()
  if (!credentials) {
    return { sent: false, detail: 'Telegram is not configured.' }
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`${TELEGRAM_API}/bot${credentials.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: credentials.chatId,
        text: input.html,
        parse_mode: 'HTML',
        // Console links would otherwise render a large preview card that pushes
        // the actual message off a phone screen.
        disable_web_page_preview: true,
      }),
      cache: 'no-store',
      signal: controller.signal,
    })

    const payload: unknown = await response.json().catch(() => null)
    const record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null

    if (!response.ok || record?.ok !== true) {
      // Telegram's `description` is genuinely useful — "chat not found" means the
      // owner has not messaged the bot yet, which is the most common mistake.
      const description = typeof record?.description === 'string' ? record.description : `HTTP ${response.status}`
      console.error('[telegram] send failed:', description)
      return { sent: false, detail: description }
    }

    return { sent: true, detail: null }
  } catch (caught) {
    const detail =
      caught instanceof Error && caught.name === 'AbortError'
        ? 'Telegram did not respond in time.'
        : caught instanceof Error
          ? caught.message
          : 'Unknown Telegram error'
    console.error('[telegram] send threw:', detail)
    return { sent: false, detail }
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Confirms the bot token works and reports the bot's username.
 *
 * Used by Settings so "connected" is a measured fact rather than an inference
 * from an environment variable being present — a revoked or mistyped token looks
 * identical to a working one until something needs to be delivered.
 */
export async function verifyTelegramBot(): Promise<{ ok: boolean; username: string | null; detail: string | null }> {
  const credentials = telegramCredentials()
  if (!credentials) return { ok: false, username: null, detail: 'Telegram is not configured.' }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`${TELEGRAM_API}/bot${credentials.botToken}/getMe`, {
      cache: 'no-store',
      signal: controller.signal,
    })
    const payload: unknown = await response.json().catch(() => null)
    const record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null

    if (!response.ok || record?.ok !== true) {
      const description = typeof record?.description === 'string' ? record.description : `HTTP ${response.status}`
      return { ok: false, username: null, detail: description }
    }

    const result = typeof record.result === 'object' && record.result !== null
      ? (record.result as Record<string, unknown>)
      : null
    return {
      ok: true,
      username: typeof result?.username === 'string' ? result.username : null,
      detail: null,
    }
  } catch (caught) {
    return {
      ok: false,
      username: null,
      detail: caught instanceof Error ? caught.message : 'Unknown Telegram error',
    }
  } finally {
    clearTimeout(timeout)
  }
}
