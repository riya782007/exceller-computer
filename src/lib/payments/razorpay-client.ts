import 'server-only'
import { razorpayCredentials, toPaise } from './razorpay-config'

/**
 * The Razorpay Payment Links API.
 *
 * Deliberately a hand-written fetch rather than the `razorpay` npm package. The package
 * pulls in a request stack this project does not otherwise need, and the whole surface
 * used here is two endpoints. A dependency that can send money is one worth not having.
 *
 * Payment Links rather than Orders + embedded Checkout, because:
 *
 *   * No card data touches this domain, and no client-side SDK is loaded.
 *   * The `short_url` can be pasted into WhatsApp, which is how this shop already talks
 *     to its customers — a hosted page works in any messaging app, on any device.
 *   * Nothing to keep working on the frontend when Razorpay changes their JS.
 *
 * The cost is one extra tap for the customer. Worth it.
 *
 * https://razorpay.com/docs/api/payments/payment-links/
 */

const API_BASE = 'https://api.razorpay.com/v1'

/** Razorpay can be slow under load; a console action must not hang on it. */
const TIMEOUT_MS = 12_000

export interface CreateLinkInput {
  amountRupees: number
  /** Shown to the customer on the hosted page. Keep it recognisable. */
  description: string
  customerName: string
  customerPhone: string | null
  customerEmail: string | null
  /** Our invoice number, carried into Razorpay so their dashboard reconciles too. */
  invoiceNumber: string
  /** Where Razorpay sends the customer after paying. */
  callbackUrl: string | null
  /** Ask Razorpay to send its own SMS/email nudge. */
  notify: boolean
}

export interface CreatedLink {
  gatewayLinkId: string
  shortUrl: string
  amountPaise: number
}

export type LinkFailure =
  | { kind: 'not_configured' }
  | { kind: 'invalid_amount' }
  | { kind: 'rejected'; message: string }
  | { kind: 'unreachable' }

export type CreateLinkResult = { ok: true; link: CreatedLink } | { ok: false; failure: LinkFailure }

/**
 * Creates a hosted payment link for one invoice.
 *
 * `accept_partial` is deliberately false. A repair invoice is a fixed amount, and partial
 * payment through a link would produce several gateway payments against one link with no
 * clean way to tell a deposit from an underpayment. Taking a deposit is done by creating a
 * link *for* the deposit amount, which reconciles exactly and reads clearly on the invoice.
 */
export async function createPaymentLink(input: CreateLinkInput): Promise<CreateLinkResult> {
  const credentials = razorpayCredentials()
  if (!credentials) return { ok: false, failure: { kind: 'not_configured' } }

  const amountPaise = toPaise(input.amountRupees)
  // Razorpay's own floor is 100 paise. Rejecting here gives a clearer message than
  // their API error would.
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    return { ok: false, failure: { kind: 'invalid_amount' } }
  }

  const contact = (input.customerPhone ?? '').replace(/\D/g, '')

  const body: Record<string, unknown> = {
    amount: amountPaise,
    currency: 'INR',
    accept_partial: false,
    description: input.description.slice(0, 2048),
    customer: {
      name: input.customerName.slice(0, 128),
      // Razorpay wants an E.164-ish number; assume India for a bare 10 digits, the same
      // assumption the rest of the app makes.
      ...(contact.length >= 10
        ? { contact: contact.length === 10 ? `+91${contact}` : `+${contact}` }
        : {}),
      ...(input.customerEmail ? { email: input.customerEmail } : {}),
    },
    /*
     * Razorpay's own reminders are left ON. They cost nothing, they arrive from a number
     * the customer already associates with payments, and the alternative is the owner
     * remembering to chase — which is the thing this whole feature exists to remove.
     */
    notify: { sms: input.notify, email: input.notify && Boolean(input.customerEmail) },
    reminder_enable: input.notify,
    // Surfaces in the Razorpay dashboard, so their reconciliation and ours agree.
    notes: { invoice_number: input.invoiceNumber },
    ...(input.callbackUrl ? { callback_url: input.callbackUrl, callback_method: 'get' } : {}),
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const response = await fetch(`${API_BASE}/payment_links`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        // Basic auth: key id as username, key secret as password.
        Authorization: `Basic ${Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
    })

    const payload: unknown = await response.json().catch(() => null)

    if (!response.ok) {
      /*
       * Razorpay's error descriptions are written for developers but are specific and
       * actionable — "The amount must be atleast INR 1.00", "Authentication failed".
       * Surfaced rather than replaced, because a generic "payment failed" would leave the
       * owner with nothing to do next.
       */
      const record = payload as { error?: { description?: string; code?: string } } | null
      const message = record?.error?.description ?? `Razorpay rejected the request (HTTP ${response.status}).`
      console.error('[razorpay] create link failed:', response.status, record?.error?.code, message)
      return { ok: false, failure: { kind: 'rejected', message } }
    }

    const record = payload as { id?: string; short_url?: string; amount?: number } | null
    if (!record?.id || !record?.short_url) {
      console.error('[razorpay] create link returned an unexpected shape')
      return { ok: false, failure: { kind: 'rejected', message: 'Razorpay returned an unexpected response.' } }
    }

    return {
      ok: true,
      link: {
        gatewayLinkId: record.id,
        shortUrl: record.short_url,
        // Trust our own computed value over the echo, so the stored amount and the
        // invoice can never drift apart.
        amountPaise,
      },
    }
  } catch {
    // Aborted, offline, or Razorpay having a bad day. The owner can retry, or fall back
    // to the free UPI intent link, which needs no third party at all.
    return { ok: false, failure: { kind: 'unreachable' } }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Cancels a link so it can no longer be paid.
 *
 * Used when an invoice is corrected after a link was sent. Leaving a live link for the
 * wrong amount is how a customer pays the old figure and everyone argues about it later.
 */
export async function cancelPaymentLink(gatewayLinkId: string): Promise<boolean> {
  const credentials = razorpayCredentials()
  if (!credentials) return false

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const response = await fetch(`${API_BASE}/payment_links/${encodeURIComponent(gatewayLinkId)}/cancel`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Basic ${Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString('base64')}`,
      },
      cache: 'no-store',
    })

    /*
     * A link that is already paid or already cancelled returns an error, and that is not
     * a failure of intent — the desired end state (nobody can pay this link again) holds
     * either way. Only a transport failure is reported as false.
     */
    return response.ok || response.status === 400
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}
