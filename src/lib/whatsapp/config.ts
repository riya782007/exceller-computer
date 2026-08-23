import 'server-only'

/**
 * WhatsApp Cloud API credentials.
 *
 * Exeller is one workshop with one WhatsApp number, so these live in environment
 * variables. The CRM this layer was ported from is multi-tenant and therefore
 * keeps per-account credentials encrypted in the database with a separate
 * `ENCRYPTION_KEY` — correct for that product, pure overhead here. Dropping it
 * removes a key to rotate, a table to migrate, and a decryption path that can
 * silently orphan every stored token.
 *
 * Nothing here is `NEXT_PUBLIC_`: the access token can send messages as the
 * business, so it must never reach a browser bundle.
 */

export interface WhatsAppCredentials {
  /** Meta's id for the sending number. Not the phone number itself. */
  phoneNumberId: string
  accessToken: string
}

export interface WhatsAppConfigStatus {
  hasCredentials: boolean
  hasVerifyToken: boolean
  hasAppSecret: boolean
  /** True when inbound webhooks can actually be accepted end to end. */
  inboundReady: boolean
  /** True when outbound sending can actually be attempted. */
  outboundReady: boolean
}

function value(name: string): string | null {
  const raw = process.env[name]
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Null when either half is missing — a token without a number cannot send. */
export function whatsAppCredentials(): WhatsAppCredentials | null {
  const phoneNumberId = value('WHATSAPP_PHONE_NUMBER_ID')
  const accessToken = value('WHATSAPP_ACCESS_TOKEN')
  if (!phoneNumberId || !accessToken) return null
  return { phoneNumberId, accessToken }
}

/** The token Meta echoes back during the webhook handshake. */
export function whatsAppVerifyToken(): string | null {
  return value('WHATSAPP_VERIFY_TOKEN')
}

/** Meta's app secret, used to prove an inbound webhook really came from Meta. */
export function metaAppSecret(): string | null {
  return value('META_APP_SECRET')
}

/** Only needed to manage message templates. Sending and receiving work without it. */
export function whatsAppWabaId(): string | null {
  return value('WHATSAPP_WABA_ID')
}

/**
 * What is configured, for the Settings readiness screen. Reports presence only —
 * never a value, so the page is safe to look at over someone's shoulder.
 */
export function whatsAppConfigStatus(): WhatsAppConfigStatus {
  const hasCredentials = whatsAppCredentials() !== null
  const hasVerifyToken = whatsAppVerifyToken() !== null
  const hasAppSecret = metaAppSecret() !== null

  return {
    hasCredentials,
    hasVerifyToken,
    hasAppSecret,
    // The handshake needs the verify token; every POST after it needs the app
    // secret. Missing either means inbound is dead, not degraded.
    inboundReady: hasVerifyToken && hasAppSecret,
    outboundReady: hasCredentials,
  }
}
