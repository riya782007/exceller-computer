import 'server-only'

/**
 * Razorpay credentials.
 *
 * Three separate secrets, deliberately kept apart:
 *
 *   RAZORPAY_KEY_ID       — public-ish identifier, but still not exposed to the browser
 *                           because nothing here needs it client-side.
 *   RAZORPAY_KEY_SECRET   — can create payment links and move money. Server only.
 *   RAZORPAY_WEBHOOK_SECRET — proves an inbound webhook came from Razorpay. Set
 *                           separately in the Razorpay dashboard, and NOT the same value
 *                           as the key secret. Mixing them up is the most common
 *                           Razorpay integration mistake.
 *
 * None is `NEXT_PUBLIC_`. Payment links are created server-side and the customer is sent
 * to Razorpay's own hosted page, so no key ever needs to reach a browser bundle.
 */

function value(name: string): string | null {
  const raw = process.env[name]
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

export interface RazorpayCredentials {
  keyId: string
  keySecret: string
}

/** Null when either half is missing — an id without a secret cannot authenticate. */
export function razorpayCredentials(): RazorpayCredentials | null {
  const keyId = value('RAZORPAY_KEY_ID')
  const keySecret = value('RAZORPAY_KEY_SECRET')
  if (!keyId || !keySecret) return null
  return { keyId, keySecret }
}

/** The secret Razorpay signs webhook bodies with. Separate from the key secret. */
export function razorpayWebhookSecret(): string | null {
  return value('RAZORPAY_WEBHOOK_SECRET')
}

/**
 * True when a key id is a test key.
 *
 * Surfaced so the console can say so out loud. A shop that has quietly been running on
 * test keys has been sending customers links that take no money, and the only symptom is
 * that nobody ever pays — which looks exactly like customers ignoring the link.
 */
export function isRazorpayTestMode(): boolean {
  const keyId = value('RAZORPAY_KEY_ID')
  return keyId !== null && keyId.startsWith('rzp_test')
}

export interface RazorpayStatus {
  hasCredentials: boolean
  hasWebhookSecret: boolean
  testMode: boolean
  /** True when a link can be created AND its payment can be reconciled automatically. */
  ready: boolean
}

/**
 * What is configured, for the Settings readiness screen. Presence only, never a value.
 *
 * `ready` requires the webhook secret as well as the keys, because links without a
 * verified webhook are worse than no gateway at all: the customer pays, the money is in
 * Razorpay, and the invoice still says unpaid. That is the failure that gets a customer
 * chased for a bill they already settled.
 */
export function razorpayStatus(): RazorpayStatus {
  const hasCredentials = razorpayCredentials() !== null
  const hasWebhookSecret = razorpayWebhookSecret() !== null
  return {
    hasCredentials,
    hasWebhookSecret,
    testMode: isRazorpayTestMode(),
    ready: hasCredentials && hasWebhookSecret,
  }
}

/**
 * Rupees to paise, as an integer.
 *
 * Razorpay speaks paise and rejects fractional values. `Math.round` on the scaled value
 * rather than `* 100` on a float result: 1234.56 * 100 is 123455.99999999999 in IEEE 754,
 * and truncating that bills the customer a paisa less than the invoice says. Rounding
 * after scaling is what keeps the gateway amount and the invoice total identical, which
 * is what makes reconciliation trustworthy.
 */
export function toPaise(rupees: number): number {
  return Math.round(rupees * 100)
}

/** Paise back to rupees, for display. */
export function fromPaise(paise: number): number {
  return paise / 100
}

/**
 * The fee a Razorpay collection costs, for showing the owner the real trade.
 *
 * Razorpay's platform fee is about 2% on domestic methods, plus 18% GST on that fee, so
 * the effective cost is ~2.36%. This applies to UPI as well: the *network* MDR on
 * bank-to-bank UPI is zero by government mandate, but a gateway's platform fee is a
 * separate charge and is not zero.
 *
 * An estimate, and labelled as one wherever it is shown — the owner's actual rate is
 * whatever Razorpay negotiated with him, and only his dashboard knows it.
 */
const PLATFORM_FEE_RATE = 0.02
const GST_ON_FEE = 0.18

export function estimatedGatewayFee(rupees: number): number {
  const fee = rupees * PLATFORM_FEE_RATE
  return Math.round(fee * (1 + GST_ON_FEE) * 100) / 100
}
