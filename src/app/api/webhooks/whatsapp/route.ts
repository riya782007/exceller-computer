import { NextResponse, type NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { whatsAppVerifyToken } from '@/lib/whatsapp/config'
import { verifyHandshakeToken, verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import type { Json } from '@/types/database'

/**
 * Meta WhatsApp Cloud API webhook.
 *
 * Replaces the previous n8n/Evolution relay endpoint. Messages now arrive
 * directly from Meta, which removes a hop, a second service to keep running, and
 * a shared static secret.
 *
 * Two entirely separate jobs live here:
 *
 *   GET  — the one-time handshake when you paste the callback URL into Meta.
 *          Meta sends `hub.verify_token` and expects `hub.challenge` echoed back
 *          as plain text.
 *   POST — every real event, authenticated by an HMAC over the raw body.
 *
 * Inbound is recorded and routed to the human inbox. Automatic AI replies to
 * WhatsApp are deliberately not enabled: the website agent answers strangers
 * browsing anonymously, whereas a WhatsApp message usually comes from someone
 * with a device already on the bench, where a wrong answer costs more than a
 * slow one.
 */

// Node runtime: the signature check needs `crypto`, which the Edge runtime does
// not provide in the form used here.
export const runtime = 'nodejs'

const MAX_WEBHOOK_BYTES = 256 * 1024

/* ------------------------------------------------------------------ handshake */

export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams
  const mode = params.get('hub.mode')
  const challenge = params.get('hub.challenge')
  const token = params.get('hub.verify_token')

  // Not a handshake attempt — answer as a health probe so uptime monitors and
  // curl checks get something sensible.
  if (mode === null && challenge === null && token === null) {
    return NextResponse.json({ status: 'ok', service: 'exeller-whatsapp-webhook' })
  }

  const expected = whatsAppVerifyToken()
  if (!expected) {
    console.error('[whatsapp-webhook] WHATSAPP_VERIFY_TOKEN is not set — cannot complete the Meta handshake.')
    return new NextResponse('Verify token is not configured', { status: 503 })
  }

  if (mode !== 'subscribe' || !challenge || !verifyHandshakeToken(token, expected)) {
    return new NextResponse('Forbidden', { status: 403 })
  }

  // Meta requires the raw challenge, as text. A JSON body fails verification.
  return new NextResponse(challenge, {
    status: 200,
    headers: { 'Content-Type': 'text/plain' },
  })
}

/* -------------------------------------------------------------------- payloads */

interface InboundMessage {
  wamid: string
  from: string
  type: string
  text: string | null
  timestamp: string | null
  senderName: string | null
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * Pulls readable text out of the message shapes Meta sends.
 *
 * Media messages carry only a caption here — the binary is left at Meta. Storing
 * customer photos would mean a storage bucket, a retention policy and a DPDP
 * question, for a feature nobody has asked for. The inbox notes that an image
 * arrived so the owner knows to open WhatsApp.
 */
function readText(message: Record<string, unknown>): string | null {
  const type = typeof message.type === 'string' ? message.type : ''

  if (type === 'text') {
    const body = getRecord(message.text)?.body
    return typeof body === 'string' ? body.slice(0, 4000) : null
  }

  if (type === 'image' || type === 'video' || type === 'document') {
    const caption = getRecord(message[type])?.caption
    if (typeof caption === 'string' && caption.trim()) return caption.slice(0, 4000)
    return `[${type} received — open WhatsApp to view]`
  }

  if (type === 'button') {
    const text = getRecord(message.button)?.text
    return typeof text === 'string' ? text.slice(0, 4000) : null
  }

  if (type === 'interactive') {
    const interactive = getRecord(message.interactive)
    const reply = getRecord(interactive?.button_reply) ?? getRecord(interactive?.list_reply)
    const title = reply?.title
    return typeof title === 'string' ? title.slice(0, 4000) : null
  }

  if (type === 'location') return '[location shared — open WhatsApp to view]'
  if (type === 'audio') return '[voice note received — open WhatsApp to listen]'

  return null
}

/** Extracts the inbound messages from a Meta webhook envelope. */
function collectMessages(body: unknown): InboundMessage[] {
  const collected: InboundMessage[] = []

  for (const entry of asArray(getRecord(body)?.entry)) {
    for (const change of asArray(getRecord(entry)?.changes)) {
      const value = getRecord(getRecord(change)?.value)
      if (!value) continue

      // Contact profile names arrive alongside the messages, not inside them.
      const names = new Map<string, string>()
      for (const contact of asArray(value.contacts)) {
        const record = getRecord(contact)
        const waId = typeof record?.wa_id === 'string' ? record.wa_id : null
        const name = getRecord(record?.profile)?.name
        if (waId && typeof name === 'string') names.set(waId, name)
      }

      for (const item of asArray(value.messages)) {
        const message = getRecord(item)
        if (!message) continue

        const wamid = typeof message.id === 'string' ? message.id : null
        const from = typeof message.from === 'string' ? message.from : null
        if (!wamid || !from) continue

        collected.push({
          wamid,
          from,
          type: typeof message.type === 'string' ? message.type : 'unknown',
          text: readText(message),
          timestamp: typeof message.timestamp === 'string' ? message.timestamp : null,
          senderName: names.get(from) ?? null,
        })
      }
    }
  }

  return collected
}

/** Meta's unix-seconds timestamp, or now when it is missing or nonsense. */
function receivedAt(timestamp: string | null): string {
  if (!timestamp) return new Date().toISOString()
  const seconds = Number(timestamp)
  if (!Number.isFinite(seconds) || seconds <= 0) return new Date().toISOString()
  return new Date(seconds * 1000).toISOString()
}

/* -------------------------------------------------------------------- delivery */

export async function POST(request: NextRequest): Promise<NextResponse> {
  const contentLength = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }

  // Read the body as text FIRST. The signature covers the exact bytes Meta sent,
  // so parsing and re-serialising would change key order and whitespace and the
  // HMAC would never match.
  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }

  if (!verifyMetaWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'))) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    // Signed but unparseable. Retrying will not help, so acknowledge.
    return NextResponse.json({ received: true, processed: false })
  }

  const messages = collectMessages(body)

  // Status callbacks (sent/delivered/read) and template updates also arrive here.
  // Nothing consumes them yet, so acknowledge rather than have Meta retry.
  if (messages.length === 0) {
    return NextResponse.json({ received: true, processed: false })
  }

  /*
   * Processed inline rather than deferred.
   *
   * The CRM this was ported from defers with Next's `after()` because it fans out
   * to automations, flows and an AI reply. Here it is three queries per message,
   * comfortably inside Meta's timeout, and doing it inline means the work is
   * finished before the response is sent — no window where the function is frozen
   * with an insert still pending. The source repo lost a non-deterministic subset
   * of messages to exactly that.
   */
  try {
    const admin = createAdminClient()
    let stored = 0

    for (const message of messages) {
      /*
       * Idempotency first. Meta retries on any non-2xx, and a retry must not
       * duplicate a customer's message in the inbox. The unique constraint on
       * (provider, provider_event_id) is what actually enforces this — checking
       * for an existing row first would leave a race between the check and the
       * insert.
       */
      const { error: eventError } = await admin.from('webhook_events').insert({
        provider: 'meta_cloud',
        provider_event_id: message.wamid,
        event_type: `message.${message.type}`,
        payload: body as Json,
      })

      if (eventError) {
        // 23505 = unique violation, i.e. we have already handled this message.
        if (eventError.code === '23505') continue
        throw eventError
      }

      const { data: session, error: sessionError } = await admin
        .from('chat_sessions')
        .upsert(
          { phone_number: `+${message.from}`, last_message_at: receivedAt(message.timestamp) },
          { onConflict: 'phone_number' }
        )
        .select('id')
        .single()

      if (sessionError || !session) throw sessionError ?? new Error('Could not resolve chat session')

      const { error: messageError } = await admin.from('chat_messages').insert({
        session_id: session.id,
        provider_message_id: message.wamid,
        direction: 'inbound',
        message_type: message.type,
        body: message.text,
        metadata: {
          provider: 'meta_cloud',
          sender_name: message.senderName,
          has_text: Boolean(message.text),
        },
        received_at: receivedAt(message.timestamp),
      })
      if (messageError) throw messageError

      await admin
        .from('webhook_events')
        .update({ processed_at: new Date().toISOString() })
        .eq('provider', 'meta_cloud')
        .eq('provider_event_id', message.wamid)

      stored += 1
    }

    return NextResponse.json({ received: true, processed: true, stored })
  } catch (error) {
    // A 500 makes Meta retry, which is what we want for a transient database
    // problem — the idempotency insert above makes the retry safe.
    console.error(
      '[whatsapp-webhook] processing failed:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 })
  }
}
