import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { whatsAppCredentials } from './config'
import { MetaApiError, sendMedia, sendTemplate, sendText, type MediaKind } from './meta-api'

/**
 * Send a WhatsApp message and record it against the customer's conversation.
 *
 * Sending without recording would mean the inbox at /admin/whatsapp shows only
 * half the conversation: the owner would read a customer's question with no idea
 * the system had already answered it, and reply again. So the write is part of
 * the operation, not an afterthought.
 *
 * Nothing here throws. Every caller is a side effect of something more
 * important — a booking was made, an invoice was raised — and a WhatsApp outage
 * must never roll that back. Failures come back as data and are logged.
 */

export interface WhatsAppSendOutcome {
  sent: boolean
  /** Meta's `wamid` when the send succeeded. */
  messageId: string | null
  /** Machine-readable reason when it did not. */
  reason:
    | null
    | 'not_configured'
    | 'invalid_recipient'
    | 'needs_template'
    | 'send_failed'
  /** Human-readable detail, safe to show staff. */
  detail: string | null
}

function failure(reason: NonNullable<WhatsAppSendOutcome['reason']>, detail: string): WhatsAppSendOutcome {
  return { sent: false, messageId: null, reason, detail }
}

/**
 * Meta wants E.164 digits with no plus, and Indian numbers are stored here as
 * bare 10 digits (`bookings`, `leads`, `agent_conversations`) or as `+91…`
 * (`chat_sessions`). This normalises both, and refuses anything that is neither.
 */
export function toWhatsAppRecipient(raw: string): string | null {
  let digits = raw.replace(/\D/g, '')

  // Domestic Indian form: people write their own number as 098765 43210. Left
  // alone, the leading zero pushes it to eleven digits and it falls through to
  // the international branch, producing "09876543210" — a number Meta cannot
  // deliver to, and a confirmation nobody receives.
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)

  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`
  if (digits.length === 12 && digits.startsWith('91')) return digits
  // Longer international numbers are passed through; Meta is the final judge.
  if (digits.length >= 11 && digits.length <= 15) return digits
  return null
}

/** The `+<digits>` form `chat_sessions.phone_number` uses. */
function sessionPhone(recipient: string): string {
  return `+${recipient}`
}

/**
 * Finds or creates the conversation row for a recipient.
 *
 * `chat_sessions.phone_number` is unique, so this is an upsert. Returning null on
 * failure lets the caller still attempt the send — losing the transcript line is
 * worse than not sending, but not sending is worse still.
 */
async function resolveSession(recipient: string): Promise<string | null> {
  try {
    const { data, error } = await createAdminClient()
      .from('chat_sessions')
      .upsert(
        { phone_number: sessionPhone(recipient), last_message_at: new Date().toISOString() },
        { onConflict: 'phone_number' }
      )
      .select('id')
      .single()

    if (error || !data) {
      console.error('[whatsapp] could not resolve chat session:', error?.message ?? 'no row returned')
      return null
    }
    return data.id
  } catch (caught) {
    console.error('[whatsapp] resolveSession threw:', caught instanceof Error ? caught.message : 'unknown')
    return null
  }
}

async function recordOutbound(input: {
  sessionId: string
  messageId: string
  body: string
  messageType: string
  purpose: string
}): Promise<void> {
  try {
    const { error } = await createAdminClient().from('chat_messages').insert({
      session_id: input.sessionId,
      provider_message_id: input.messageId,
      direction: 'outbound',
      message_type: input.messageType,
      body: input.body.slice(0, 4000),
      // `purpose` is why the system sent this, which is what the owner needs
      // when a customer asks "who messaged me about my booking?".
      metadata: { purpose: input.purpose, provider: 'meta_cloud' },
    })
    if (error) console.error('[whatsapp] could not record outbound message:', error.message)
  } catch (caught) {
    console.error('[whatsapp] recordOutbound threw:', caught instanceof Error ? caught.message : 'unknown')
  }
}

/* ------------------------------------------------------------------- text send */

export interface SendWhatsAppTextInput {
  /** Any of the phone shapes used in this codebase. */
  phone: string
  text: string
  /** Why this was sent, stored on the message. e.g. `booking_confirmed`. */
  purpose: string
  /** Tighter deadline when a customer is waiting on a form to submit. */
  timeoutMs?: number
}

/**
 * Sends a free-form message.
 *
 * Free-form sends only reach a customer inside Meta's 24-hour customer service
 * window. Outside it the send is refused, and the outcome says `needs_template`
 * rather than pretending something went wrong — the caller can then fall back to
 * an approved template, or leave it for the owner to send by hand.
 */
export async function sendWhatsAppText(input: SendWhatsAppTextInput): Promise<WhatsAppSendOutcome> {
  const credentials = whatsAppCredentials()
  if (!credentials) {
    return failure('not_configured', 'WhatsApp is not connected. Add the Meta credentials in Vercel.')
  }

  const recipient = toWhatsAppRecipient(input.phone)
  if (!recipient) return failure('invalid_recipient', `${input.phone} is not a usable WhatsApp number.`)

  const sessionId = await resolveSession(recipient)

  try {
    const result = await sendText({
      credentials,
      to: recipient,
      text: input.text,
      timeoutMs: input.timeoutMs,
    })
    if (sessionId) {
      await recordOutbound({
        sessionId,
        messageId: result.messageId,
        body: input.text,
        messageType: 'text',
        purpose: input.purpose,
      })
    }
    return { sent: true, messageId: result.messageId, reason: null, detail: null }
  } catch (caught) {
    if (caught instanceof MetaApiError && caught.needsTemplate) {
      return failure(
        'needs_template',
        'This customer has not messaged in the last 24 hours, so WhatsApp only allows an approved template.'
      )
    }
    const detail = caught instanceof Error ? caught.message : 'Unknown WhatsApp error'
    console.error(`[whatsapp] text send failed (${input.purpose}):`, detail)
    return failure('send_failed', detail)
  }
}

/* --------------------------------------------------------------- template send */

export interface SendWhatsAppTemplateInput {
  phone: string
  templateName: string
  language?: string
  bodyParams?: string[]
  purpose: string
  /** What to write into the transcript, since the rendered text lives at Meta. */
  transcriptSummary: string
  timeoutMs?: number
}

/** Sends an approved template — the only route to a customer outside the window. */
export async function sendWhatsAppTemplate(
  input: SendWhatsAppTemplateInput
): Promise<WhatsAppSendOutcome> {
  const credentials = whatsAppCredentials()
  if (!credentials) {
    return failure('not_configured', 'WhatsApp is not connected. Add the Meta credentials in Vercel.')
  }

  const recipient = toWhatsAppRecipient(input.phone)
  if (!recipient) return failure('invalid_recipient', `${input.phone} is not a usable WhatsApp number.`)

  const sessionId = await resolveSession(recipient)

  try {
    const result = await sendTemplate({
      credentials,
      to: recipient,
      templateName: input.templateName,
      language: input.language,
      bodyParams: input.bodyParams,
      timeoutMs: input.timeoutMs,
    })
    if (sessionId) {
      await recordOutbound({
        sessionId,
        messageId: result.messageId,
        body: input.transcriptSummary,
        messageType: 'template',
        purpose: input.purpose,
      })
    }
    return { sent: true, messageId: result.messageId, reason: null, detail: null }
  } catch (caught) {
    const detail = caught instanceof Error ? caught.message : 'Unknown WhatsApp error'
    console.error(`[whatsapp] template send failed (${input.templateName}):`, detail)
    return failure('send_failed', detail)
  }
}

/* ------------------------------------------------------------------ media send */

export interface SendWhatsAppMediaInput {
  phone: string
  kind: MediaKind
  link: string
  caption?: string
  filename?: string
  purpose: string
}

/** Sends an image or document, e.g. handing over the invoice PDF. */
export async function sendWhatsAppMedia(input: SendWhatsAppMediaInput): Promise<WhatsAppSendOutcome> {
  const credentials = whatsAppCredentials()
  if (!credentials) {
    return failure('not_configured', 'WhatsApp is not connected. Add the Meta credentials in Vercel.')
  }

  const recipient = toWhatsAppRecipient(input.phone)
  if (!recipient) return failure('invalid_recipient', `${input.phone} is not a usable WhatsApp number.`)

  const sessionId = await resolveSession(recipient)

  try {
    const result = await sendMedia({
      credentials,
      to: recipient,
      kind: input.kind,
      link: input.link,
      caption: input.caption,
      filename: input.filename,
    })
    if (sessionId) {
      await recordOutbound({
        sessionId,
        messageId: result.messageId,
        body: input.caption ?? `Sent ${input.kind}`,
        messageType: input.kind,
        purpose: input.purpose,
      })
    }
    return { sent: true, messageId: result.messageId, reason: null, detail: null }
  } catch (caught) {
    if (caught instanceof MetaApiError && caught.needsTemplate) {
      return failure('needs_template', 'Outside the 24-hour window, so only an approved template can be sent.')
    }
    const detail = caught instanceof Error ? caught.message : 'Unknown WhatsApp error'
    console.error(`[whatsapp] media send failed (${input.purpose}):`, detail)
    return failure('send_failed', detail)
  }
}
