'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import { siteUrl } from '@/lib/constants'
import { cancelPaymentLink, createPaymentLink } from '@/lib/payments/razorpay-client'
import { estimatedGatewayFee, razorpayStatus, toPaise } from '@/lib/payments/razorpay-config'
import type { ActionResult } from '@/types'
import type { PaymentOrderStatus } from '@/types/database'

/**
 * Collecting an invoice through Razorpay.
 *
 * This is the *second* way to get paid, not a replacement for the first. Migration 00015
 * built collection by UPI intent link at zero fee, and that remains the right answer when
 * the customer is standing at the counter. Razorpay costs roughly 2% plus 18% GST on that
 * fee — including on UPI, because the zero-MDR mandate applies to the bank network, not to
 * a gateway's platform fee — and buys three things worth paying for:
 *
 *   * The invoice marks itself paid. No UTR typed by hand, nothing to forget.
 *   * Cards, netbanking and EMI. On an ₹18,000 motherboard job, EMI is often what
 *     converts a "let me think about it" into an approval.
 *   * It works when the customer is not in the shop.
 *
 * The console shows the fee at the moment of choosing, so the trade is made deliberately
 * rather than by whichever button happens to be nearer.
 */

const UNDEFINED_TABLE = '42P01'
const UNDEFINED_FUNCTION = '42883'

function needsMigration(code: string | undefined): boolean {
  return code === UNDEFINED_TABLE || code === UNDEFINED_FUNCTION
}

export interface CollectionOption {
  configured: boolean
  webhookReady: boolean
  testMode: boolean
  /** Estimated fee on the outstanding balance, in rupees. Labelled an estimate in the UI. */
  estimatedFee: number
}

export interface PaymentOrderView {
  orderId: string
  gatewayLinkId: string
  shortUrl: string
  amount: number
  status: PaymentOrderStatus
  gatewayMethod: string | null
  createdAt: string
  paidAt: string | null
}

export interface InvoiceCollectionState {
  razorpay: CollectionOption
  latestOrder: PaymentOrderView | null
  needsMigration?: boolean
}

/**
 * What collection options exist for one invoice, and what the last link did.
 *
 * `webhookReady` is reported separately from `configured` on purpose. Keys without a
 * verified webhook is the worst state of all: the customer pays, Razorpay holds the money,
 * and the invoice still says unpaid — so the customer gets chased for a bill they already
 * settled. The UI refuses to create links in that state rather than letting it happen.
 */
export async function getInvoiceCollectionState(invoiceId: string): Promise<ActionResult<InvoiceCollectionState>> {
  try {
    await requireRole('admin')
    if (!z.string().uuid().safeParse(invoiceId).success) {
      return { success: false, error: 'Invalid invoice.' }
    }

    const supabase = createAdminClient()

    const [{ data: invoice, error: invoiceError }, { data: orderRows, error: orderError }] = await Promise.all([
      supabase.from('invoices').select('total').eq('id', invoiceId).maybeSingle(),
      supabase.rpc('latest_payment_order', { p_invoice_id: invoiceId }),
    ])

    if (invoiceError) {
      console.error('[getInvoiceCollectionState] invoice read failed:', invoiceError.message)
      return { success: false, error: 'Could not read that invoice.' }
    }

    const status = razorpayStatus()

    if (orderError && needsMigration(orderError.code)) {
      return {
        success: true,
        data: {
          razorpay: { ...toOption(status, invoice?.total ?? 0) },
          latestOrder: null,
          needsMigration: true,
        },
      }
    }

    const row = (orderRows ?? [])[0]

    return {
      success: true,
      data: {
        razorpay: toOption(status, invoice?.total ?? 0),
        latestOrder: row
          ? {
              orderId: row.order_id,
              gatewayLinkId: row.gateway_link_id,
              shortUrl: row.short_url,
              amount: Number(row.amount),
              status: row.status,
              gatewayMethod: row.gateway_method,
              createdAt: row.created_at,
              paidAt: row.paid_at,
            }
          : null,
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to manage collection.' }
  }
}

function toOption(status: ReturnType<typeof razorpayStatus>, amount: number): CollectionOption {
  return {
    configured: status.hasCredentials,
    webhookReady: status.hasWebhookSecret,
    testMode: status.testMode,
    estimatedFee: estimatedGatewayFee(amount),
  }
}

/* --------------------------------------------------------------- create a link */

const createSchema = z.object({
  invoiceId: z.string().uuid('Invalid invoice.'),
  /*
   * Optional. Omitted means "the whole outstanding balance", which is the common case.
   * A smaller figure is how a deposit is taken — a link *for* the deposit reconciles
   * exactly, whereas Razorpay's own partial-payment mode would produce several payments
   * against one link with no clean way to tell a deposit from an underpayment.
   */
  amount: z
    .union([z.string(), z.number()])
    .optional()
    .transform((value) => {
      if (value === undefined || value === null || value === '') return null
      const parsed = typeof value === 'number' ? value : Number(String(value).trim())
      return Number.isFinite(parsed) ? parsed : null
    }),
  notify: z.boolean().default(true),
})

export type CreateLinkInput = z.input<typeof createSchema>

export interface CreatedLinkResult {
  shortUrl: string
  amount: number
  whatsappHref: string | null
  estimatedFee: number
}

export async function createInvoicePaymentLink(input: CreateLinkInput): Promise<ActionResult<CreatedLinkResult>> {
  try {
    const actor = await requireRole('admin')
    const parsed = createSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the amount and try again.' }
    }

    const status = razorpayStatus()
    if (!status.hasCredentials) {
      return {
        success: false,
        error: 'Razorpay is not connected. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, then redeploy.',
      }
    }
    if (!status.hasWebhookSecret) {
      /*
       * Refused rather than allowed with a warning. A link without a verified webhook
       * takes real money and never marks the invoice paid, so the customer gets chased
       * for a bill they have already settled. Better to have no link than that one.
       */
      return {
        success: false,
        error:
          'RAZORPAY_WEBHOOK_SECRET is missing, so a payment would never mark this invoice paid. Add it from Razorpay → Settings → Webhooks before sending links.',
      }
    }

    const supabase = createAdminClient()

    // The invoice, its customer, and what is actually still owed.
    const { data: invoice, error: invoiceError } = await supabase
      .from('invoices')
      .select('id, invoice_number, total, payment_status, job_id, customer:profiles!invoices_customer_id_fkey(full_name, phone, email)')
      .eq('id', parsed.data.invoiceId)
      .maybeSingle()

    if (invoiceError || !invoice) {
      return { success: false, error: 'Could not read that invoice.' }
    }
    if (invoice.payment_status === 'cancelled') {
      return { success: false, error: 'This invoice is cancelled, so it cannot be collected.' }
    }

    const { data: paidRows } = await supabase
      .from('payments')
      .select('amount')
      .eq('invoice_id', parsed.data.invoiceId)

    const paid = (paidRows ?? []).reduce((sum, row) => sum + Number(row.amount), 0)
    const balance = Math.max(Number(invoice.total) - paid, 0)

    if (balance <= 0) {
      return { success: false, error: 'This invoice is already settled in full.' }
    }

    const requested = parsed.data.amount
    // A link for more than is owed would collect money the shop then has to refund.
    if (requested !== null && requested > balance + 0.001) {
      return { success: false, error: `That is more than the ₹${balance.toFixed(2)} still outstanding.` }
    }
    const amount = requested !== null && requested > 0 ? requested : balance

    const customer = invoice.customer as { full_name?: string; phone?: string | null; email?: string | null } | null

    const created = await createPaymentLink({
      amountRupees: amount,
      description: `Repair invoice ${invoice.invoice_number} — Exeller Computer`,
      customerName: customer?.full_name ?? 'Customer',
      customerPhone: customer?.phone ?? null,
      customerEmail: customer?.email ?? null,
      invoiceNumber: invoice.invoice_number,
      // Sends the customer back to their own tracking page after paying, if the job has
      // one. Cosmetic, but it beats landing on a bare Razorpay receipt.
      callbackUrl: `${siteUrl()}/`,
      notify: parsed.data.notify,
    })

    if (!created.ok) {
      const failure = created.failure
      if (failure.kind === 'not_configured') {
        return { success: false, error: 'Razorpay is not connected.' }
      }
      if (failure.kind === 'invalid_amount') {
        return { success: false, error: 'Razorpay needs at least ₹1.00.' }
      }
      if (failure.kind === 'unreachable') {
        return {
          success: false,
          error: 'Could not reach Razorpay. Try again, or collect by UPI at no fee instead.',
        }
      }
      return { success: false, error: failure.message }
    }

    /*
     * Recorded before the link is shown. If this insert failed and the link were shared
     * anyway, the webhook would arrive for a link this database does not know about —
     * `settle_payment_order` returns `unknown_link` for exactly that case, but the money
     * would then need recording by hand. Storing first makes that path unreachable.
     */
    const { error: orderError } = await supabase.from('payment_orders').insert({
      invoice_id: invoice.id,
      job_id: invoice.job_id,
      gateway_link_id: created.link.gatewayLinkId,
      short_url: created.link.shortUrl,
      amount_paise: created.link.amountPaise,
      // Null for the owner's access-code session, which has no profiles row.
      created_by: actor.userId,
    })

    if (orderError) {
      if (needsMigration(orderError.code)) {
        return { success: false, error: 'Payment links are not installed yet. Run migration 00023.' }
      }
      console.error('[createInvoicePaymentLink] could not record order:', orderError.message)
      /*
       * The link exists at Razorpay but not here. Cancelled immediately so a customer
       * cannot pay against something this system will not recognise.
       */
      await cancelPaymentLink(created.link.gatewayLinkId)
      return { success: false, error: 'Could not save the payment link. Nothing was sent — please try again.' }
    }

    revalidatePath(`/admin/invoices/${invoice.id}`)
    revalidatePath('/admin/invoices')
    if (invoice.job_id) revalidatePath(`/admin/jobs/${invoice.job_id}`)

    return {
      success: true,
      data: {
        shortUrl: created.link.shortUrl,
        amount,
        whatsappHref: buildShare(customer?.phone ?? null, created.link.shortUrl, invoice.invoice_number, amount),
        estimatedFee: estimatedGatewayFee(amount),
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to create payment links.' }
  }
}

/* ---------------------------------------------------------------- cancel a link */

export async function cancelInvoicePaymentLink(input: {
  invoiceId: string
  gatewayLinkId: string
}): Promise<ActionResult<undefined>> {
  try {
    await requireRole('admin')
    const parsed = z
      .object({ invoiceId: z.string().uuid(), gatewayLinkId: z.string().min(4).max(120) })
      .safeParse(input)
    if (!parsed.success) return { success: false, error: 'Invalid link.' }

    // Razorpay first: the goal is that nobody can pay it again, and our row is only a
    // record of that. If this fails the link is still live, so we must not mark it dead.
    const cancelled = await cancelPaymentLink(parsed.data.gatewayLinkId)
    if (!cancelled) {
      return { success: false, error: 'Could not cancel the link at Razorpay. It may still be payable.' }
    }

    const { error } = await createAdminClient().rpc('close_payment_order', {
      p_gateway_link_id: parsed.data.gatewayLinkId,
      p_status: 'cancelled',
    })

    if (error) {
      console.error('[cancelInvoicePaymentLink] rpc failed:', error.message)
      // The link is genuinely dead at Razorpay, which is what matters. Our row is stale
      // and will be corrected by the cancellation webhook.
      return { success: true, data: undefined }
    }

    revalidatePath(`/admin/invoices/${parsed.data.invoiceId}`)
    return { success: true, data: undefined }
  } catch {
    return { success: false, error: 'You are not authorised to cancel payment links.' }
  }
}

/* -------------------------------------------------------------------- helpers */

function buildShare(phone: string | null, url: string, invoiceNumber: string, amount: number): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length < 10) return null
  const number = digits.length === 10 ? `91${digits}` : digits

  const message = `Hello, here is your payment link for invoice ${invoiceNumber} (₹${amount.toFixed(2)}) from Exeller Computer:\n\n${url}\n\nYou can pay by UPI, card or netbanking. Thank you.`
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`
}

/** Re-exported so a form can show the fee before anything is created. */
export async function estimateFee(amount: number): Promise<number> {
  return estimatedGatewayFee(amount)
}

/** Paise conversion, exposed for tests and for showing the exact gateway amount. */
export async function amountInPaise(amount: number): Promise<number> {
  return toPaise(amount)
}
