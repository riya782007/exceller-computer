import { BUSINESS } from '@/lib/constants'

/**
 * UPI collection links.
 *
 * WHY NOT A PAYMENT GATEWAY
 *
 * A gateway charges roughly 2% of every transaction. A UPI intent link charges
 * nothing, because there is no intermediary — the customer's app pays the
 * workshop's VPA directly, exactly as if they had typed it in. On ₹5,00,000 of
 * monthly billing that is about ₹10,000 a month that stays in the business.
 *
 * WHAT IT COSTS INSTEAD
 *
 * There is no callback. Nothing tells the server that money arrived, so the
 * payment has to be recorded deliberately with its UTR reference. For a workshop
 * where the customer pays at the counter or on handover, that is a keystroke the
 * owner is already making — he is standing there watching the transfer succeed.
 * It would be the wrong trade for an unattended e-commerce checkout, and the right
 * one here.
 *
 * The `tr` field carries the invoice number into the customer's UPI app and bank
 * statement, which is what makes the manual reconciliation tolerable: the owner
 * matches a UTR to an invoice instead of guessing from an amount and a date.
 *
 * Pure and dependency-free so it can be unit tested and used from either side.
 */

/**
 * A UPI virtual payment address, e.g. `excellercomputer@okhdfcbank`.
 *
 * Deliberately permissive on the handle: banks and PSPs keep adding new ones
 * (`@okhdfcbank`, `@ybl`, `@paytm`, `@axl`, `@ibl`), and a strict allow-list would
 * reject a valid address the day a customer's bank launched a new suffix.
 */
const VPA_PATTERN = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z][a-zA-Z0-9.\-]{1,32}$/

export function isValidVpa(value: string): boolean {
  return VPA_PATTERN.test(value.trim())
}

export interface UpiConfig {
  vpa: string
  payeeName: string
}

/**
 * The workshop's collection details, or null when no VPA is configured.
 *
 * Server-only by convention rather than by the `server-only` guard, because this
 * module is imported by the pure link builder used in tests. The values are not
 * secret in any case: a VPA is printed on shop counters across India, and knowing
 * it lets someone pay you, not charge you.
 */
export function upiConfig(): UpiConfig | null {
  const vpa = process.env.UPI_VPA?.trim()
  if (!vpa || !isValidVpa(vpa)) return null

  return {
    vpa,
    payeeName: process.env.UPI_PAYEE_NAME?.trim() || BUSINESS.name,
  }
}

/**
 * Strips characters that break UPI apps.
 *
 * The note and payee name travel through a URL that several third-party apps
 * parse loosely. Ampersands and equals signs in particular have been observed to
 * truncate the remaining parameters in some apps, which silently drops the amount
 * — producing a payment request for ₹0 that the customer happily "pays".
 */
function sanitiseUpiText(value: string, maxLength: number): string {
  return value
    .replace(/[&=?#%]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export interface UpiLinkInput {
  /** Rupees. Rounded to two decimals; UPI rejects more precision. */
  amount: number
  /** Invoice number, carried into the customer's statement as the reference. */
  reference: string
  /** Short description shown in the payer's app. */
  note?: string
}

/**
 * Builds a `upi://pay` intent link.
 *
 * Tapping it on a phone opens the payer's UPI app with everything pre-filled.
 * Encoded as a QR, any UPI app scans it. Returns null when no VPA is configured,
 * so callers must handle "collection not set up" rather than rendering a broken
 * link that appears to work.
 */
export function buildUpiLink(input: UpiLinkInput, config: UpiConfig | null = upiConfig()): string | null {
  if (!config) return null
  if (!Number.isFinite(input.amount) || input.amount <= 0) return null

  const amount = input.amount.toFixed(2)
  const note = sanitiseUpiText(input.note ?? `Invoice ${input.reference}`, 50)
  const payeeName = sanitiseUpiText(config.payeeName, 50)
  const reference = sanitiseUpiText(input.reference, 35)

  /*
   * Built with URLSearchParams so every value is percent-encoded once, correctly.
   * Hand-concatenating this is how a payee name containing a space ends up
   * truncating the amount in some apps.
   */
  const params = new URLSearchParams({
    pa: config.vpa,
    pn: payeeName,
    am: amount,
    cu: 'INR',
    tn: note,
    tr: reference,
  })

  return `upi://pay?${params.toString()}`
}

/**
 * The same link, as a `Pay ₹X` label for a button.
 *
 * Kept next to the builder so the number on the button and the number in the link
 * can never disagree — showing "Pay ₹2,000" on a link that requests ₹200 is the
 * kind of mistake that ends in an argument at the counter.
 */
export function upiButtonLabel(amount: number): string {
  return `Pay ₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
