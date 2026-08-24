import 'server-only'
import { createHmac, timingSafeEqual } from 'crypto'
import { razorpayWebhookSecret } from './razorpay-config'

/**
 * Verifies the HMAC-SHA256 signature Razorpay attaches to webhook POSTs.
 *
 * Razorpay signs the **raw** request body with the webhook secret and sends the result as
 * a hex digest in `x-razorpay-signature`. The body must be hashed exactly as received:
 * parsing and re-serialising JSON changes key order and whitespace, and the signature
 * stops matching.
 *
 * Unlike Meta, Razorpay sends a bare hex digest with no `sha256=` prefix.
 *
 * Fails closed when `RAZORPAY_WEBHOOK_SECRET` is absent — the same rule the Meta webhook
 * follows, and for a worse reason here. An unverified payment webhook is an endpoint
 * where anyone who learns the URL can mark any invoice paid. That is not a data-integrity
 * problem, it is a way to walk out with a repaired laptop without paying for it.
 *
 * https://razorpay.com/docs/webhooks/validate-test/
 */
export function verifyRazorpayWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = razorpayWebhookSecret()
  if (!secret) {
    console.error(
      '[razorpay-webhook] RAZORPAY_WEBHOOK_SECRET is not set — rejecting the request. ' +
        'Add it from Razorpay Dashboard → Settings → Webhooks (it is the secret you set on ' +
        'the webhook, NOT the API key secret), then redeploy.'
    )
    return false
  }

  if (!signatureHeader) return false

  const expected = createHmac('sha256', secret).update(rawBody).digest('hex')

  const received = Buffer.from(signatureHeader)
  const computed = Buffer.from(expected)
  // timingSafeEqual throws on a length mismatch, so check first. A differing length is
  // already a mismatch, so returning early leaks nothing useful.
  if (received.length !== computed.length) return false
  return timingSafeEqual(received, computed)
}
