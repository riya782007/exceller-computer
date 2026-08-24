import { NextResponse, type NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { verifyRazorpayWebhookSignature } from '@/lib/payments/razorpay-signature'
import type { Json } from '@/types/database'

/**
 * Razorpay webhook.
 *
 * This endpoint is the only thing that turns a customer paying into an invoice marked
 * paid, which makes it the highest-consequence route in the application. Two properties
 * matter more than anything else here:
 *
 *   1. **Nothing unsigned is processed.** An unverified payment webhook is a URL that
 *      lets anyone mark any invoice paid — a way to collect a repaired laptop without
 *      paying for it. A missing secret rejects everything.
 *   2. **A replayed delivery cannot credit twice.** Razorpay retries. Two independent
 *      guards stop a double credit: this route refuses an event id it has already
 *      recorded, and `payments.gateway_payment_id` is UNIQUE in the database so the
 *      second write is impossible even if the first guard were bypassed.
 *
 * Processing is inline, not deferred to `after()`. A floating promise in a serverless
 * function lands or not depending on timing, and this session already found two writes
 * silently lost that way. There are three queries here; they belong in the request.
 *
 * https://razorpay.com/docs/webhooks/
 */

// Node runtime: the signature check needs `crypto`.
export const runtime = 'nodejs'

/*
 * Razorpay payloads are small. A cap stops an oversized body being read into memory
 * before the signature — which covers the whole body — can be checked at all.
 */
const MAX_WEBHOOK_BYTES = 256 * 1024

/** Only the events that move money or close a link. Everything else is acknowledged. */
const HANDLED = new Set(['payment_link.paid', 'payment_link.cancelled', 'payment_link.expired'])

export async function POST(request: NextRequest): Promise<Response> {
  /*
   * The raw body is read first and used for the signature. Parsing and re-serialising
   * would change key order and whitespace, and the HMAC would never match.
   */
  const rawBody = await request.text()

  if (rawBody.length > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }

  if (!verifyRazorpayWebhookSignature(rawBody, request.headers.get('x-razorpay-signature'))) {
    // 401 rather than 400: this is an authentication failure, and Razorpay's dashboard
    // shows the status so a misconfigured secret is visible rather than silent.
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let payload: RazorpayWebhook
  try {
    payload = JSON.parse(rawBody) as RazorpayWebhook
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const eventType = typeof payload.event === 'string' ? payload.event : ''

  /*
   * Razorpay's own delivery id, from the header. Preferred over anything in the body
   * because it is stable across retries of the same delivery, which is exactly what
   * de-duplication needs.
   */
  const eventId =
    request.headers.get('x-razorpay-event-id') ??
    // Fall back to something derived and still stable: the payment id plus the event
    // name. Never a timestamp or a random value, which would defeat the whole guard.
    `${eventType}:${paymentEntity(payload)?.id ?? linkEntity(payload)?.id ?? 'unknown'}`

  const supabase = createAdminClient()

  /*
   * Guard 1. The unique constraint on (provider, provider_event_id) from migration 00008
   * does the work: a duplicate insert fails, and that failure is the signal to stop.
   * Checked before doing anything, so a retry is cheap.
   */
  const { error: recordError } = await supabase.from('webhook_events').insert({
    provider: 'razorpay',
    provider_event_id: eventId,
    event_type: eventType || 'unknown',
    payload: payload as unknown as Json,
  })

  if (recordError) {
    // 23505 = unique violation, i.e. this exact delivery has been seen.
    if (recordError.code === '23505') {
      return NextResponse.json({ ok: true, duplicate: true })
    }
    /*
     * Could not even record the event. Returning 500 asks Razorpay to retry, which is
     * right: without the audit row there is no de-duplication guard, and processing
     * blind is how money gets credited twice.
     */
    console.error('[razorpay-webhook] could not record event:', recordError.message)
    return NextResponse.json({ error: 'Could not record event' }, { status: 500 })
  }

  if (!HANDLED.has(eventType)) {
    // Acknowledged so Razorpay stops retrying, and kept in webhook_events so an
    // unhandled event type is discoverable rather than invisible.
    await markProcessed(eventId, null)
    return NextResponse.json({ ok: true, ignored: eventType })
  }

  try {
    if (eventType === 'payment_link.paid') {
      const link = linkEntity(payload)
      const payment = paymentEntity(payload)

      if (!link?.id || !payment?.id || typeof payment.amount !== 'number') {
        await markProcessed(eventId, 'paid event missing link id, payment id or amount')
        // 200: retrying will not add the missing fields, and Razorpay would retry for
        // hours. The audit row carries the reason for a human to look at.
        return NextResponse.json({ ok: true, incomplete: true })
      }

      const { data, error } = await supabase.rpc('settle_payment_order', {
        p_gateway_link_id: link.id,
        p_gateway_payment_id: payment.id,
        p_amount_paise: payment.amount,
        p_gateway_method: payment.method ?? null,
      })

      if (error) {
        console.error('[razorpay-webhook] settle failed:', error.message)
        await markProcessed(eventId, error.message)
        // 500 so Razorpay retries: the money is real and the credit has not landed.
        return NextResponse.json({ error: 'Settlement failed' }, { status: 500 })
      }

      const result = (data ?? {}) as Record<string, unknown>

      if (result.ok !== true) {
        const reason = typeof result.error === 'string' ? result.error : 'unknown'
        await markProcessed(eventId, `not settled: ${reason}`)
        /*
         * A real payment we chose not to credit automatically — an unknown link, or a
         * cancelled invoice. 200, because retrying will reach the same conclusion; the
         * audit row is what tells the owner to deal with it by hand.
         */
        return NextResponse.json({ ok: true, unsettled: reason })
      }

      await markProcessed(eventId, null)
      return NextResponse.json({ ok: true, duplicate: result.duplicate === true })
    }

    // cancelled or expired
    const link = linkEntity(payload)
    if (link?.id) {
      const { error } = await supabase.rpc('close_payment_order', {
        p_gateway_link_id: link.id,
        p_status: eventType === 'payment_link.cancelled' ? 'cancelled' : 'expired',
      })
      if (error) console.error('[razorpay-webhook] close failed:', error.message)
    }

    await markProcessed(eventId, null)
    return NextResponse.json({ ok: true })
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : 'unexpected error'
    console.error('[razorpay-webhook] unhandled:', message)
    await markProcessed(eventId, message)
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 })
  }
}

/* -------------------------------------------------------------------- helpers */

/**
 * Records the outcome against the audit row.
 *
 * Awaited everywhere it is called. The point of this row is to explain, months later,
 * why a payment was or was not credited — a write that lands only sometimes would make
 * the audit trail worse than none, because it would be trusted.
 */
async function markProcessed(eventId: string, error: string | null): Promise<void> {
  const { error: updateError } = await createAdminClient()
    .from('webhook_events')
    .update({ processed_at: new Date().toISOString(), processing_error: error })
    .eq('provider', 'razorpay')
    .eq('provider_event_id', eventId)

  if (updateError) {
    console.error('[razorpay-webhook] could not mark processed:', updateError.message)
  }
}

interface RazorpayWebhook {
  event?: string
  payload?: {
    payment?: { entity?: { id?: string; amount?: number; method?: string } }
    payment_link?: { entity?: { id?: string; status?: string } }
  }
}

function paymentEntity(payload: RazorpayWebhook) {
  return payload.payload?.payment?.entity
}

function linkEntity(payload: RazorpayWebhook) {
  return payload.payload?.payment_link?.entity
}
