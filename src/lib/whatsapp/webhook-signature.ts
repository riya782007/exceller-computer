import 'server-only'
import { createHmac, timingSafeEqual } from 'crypto'
import { metaAppSecret } from './config'

/**
 * Verifies the HMAC-SHA256 signature Meta attaches to webhook POSTs.
 *
 * Meta signs the **raw** request body with the app secret and sends the result
 * as `x-hub-signature-256: sha256=<hex>`. The body must therefore be hashed
 * exactly as received — re-serialising parsed JSON changes key order and
 * whitespace, and the signature stops matching.
 *
 * Ported from the blythediva-crm CRM, including its most important decision:
 * a missing `META_APP_SECRET` **fails closed**. An earlier version there logged a
 * warning and accepted the request, which meant forgetting one environment
 * variable left a fully spoofable webhook exposed to the internet — anyone who
 * learned the URL could inject fabricated customer messages into the inbox.
 *
 * https://developers.facebook.com/docs/graph-api/webhooks/getting-started#verify-payloads
 */
export function verifyMetaWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = metaAppSecret()
  if (!secret) {
    console.error(
      '[whatsapp-webhook] META_APP_SECRET is not set — rejecting the request. ' +
        'Add it from Meta → App Settings → Basic → App Secret, then redeploy.'
    )
    return false
  }

  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false

  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`

  const received = Buffer.from(signatureHeader)
  const computed = Buffer.from(expected)
  // timingSafeEqual throws on length mismatch, so check first. A differing
  // length is already a mismatch, so leaking that via an early return is fine.
  if (received.length !== computed.length) return false
  return timingSafeEqual(received, computed)
}

/**
 * Constant-time comparison for the `hub.verify_token` handshake.
 *
 * Meta sends the token in a query string during setup. Comparing with `===`
 * would leak how much of the token is correct through response timing, which is
 * a small leak but a free one to close.
 */
export function verifyHandshakeToken(received: string | null, expected: string | null): boolean {
  if (!received || !expected) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
