'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ActionResult, PaymentStatus } from '@/types'

/**
 * Recording money received.
 *
 * Status is never set directly any more. `record_invoice_payment()` inserts the
 * payment and derives `payment_status` from the sum in one locked transaction, so
 * the status on screen always has payment rows behind it. Setting a dropdown to
 * "paid" with nothing to justify it is what made the old "money not yet collected"
 * figure unreliable.
 */

const PAYMENT_METHODS = ['cash', 'upi', 'card', 'netbanking', 'cheque', 'credit'] as const

const recordSchema = z.object({
  invoiceId: z.string().uuid('Invalid invoice.'),
  /*
   * Accepts either form, because this arrives from a text input as a string.
   *
   * Commas are stripped before parsing: people type ₹2,500 the way they say it,
   * and `Number('2,500')` is NaN — which would have rejected a perfectly clear
   * amount with a confusing message. `z.coerce.number()` does not handle that,
   * and its NaN message ("expected number, received nan") is no use to anyone
   * standing at a counter.
   */
  amount: z
    .union([z.string(), z.number()])
    .transform((value) =>
      typeof value === 'number' ? value : Number(value.trim().replace(/,/g, '').replace(/^₹\s*/, ''))
    )
    .refine((value) => Number.isFinite(value) && value > 0, 'Enter an amount greater than zero.')
    .refine((value) => value <= 10_000_000, 'That amount looks wrong. Check it before recording.'),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().trim().max(80).optional().or(z.literal('')),
  notes: z.string().trim().max(300).optional().or(z.literal('')),
})

export type RecordPaymentInput = z.input<typeof recordSchema>

export interface PaymentOutcome {
  status: PaymentStatus
  paid: number
  total: number
  balance: number
}

const RPC_ERRORS: Record<string, string> = {
  invalid_amount: 'Enter an amount greater than zero.',
  not_found: 'That invoice no longer exists. Reload the page.',
  invoice_cancelled:
    'This invoice is cancelled, so a payment cannot be recorded against it. If money was received, reopen the invoice first.',
}

function readOutcome(data: unknown): PaymentOutcome | null {
  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null
  if (!record || record.ok !== true) return null

  const status = typeof record.status === 'string' ? (record.status as PaymentStatus) : null
  if (!status) return null

  return {
    status,
    paid: Number(record.paid ?? 0),
    total: Number(record.total ?? 0),
    balance: Number(record.balance ?? 0),
  }
}

function revalidate(invoiceId: string): void {
  revalidatePath(`/admin/invoices/${invoiceId}`)
  revalidatePath('/admin/invoices')
  // The dashboard's outstanding-money figure is derived from these.
  revalidatePath('/admin/dashboard')
}

export async function recordInvoicePayment(
  input: RecordPaymentInput
): Promise<ActionResult<PaymentOutcome>> {
  try {
    const actor = await requireRole('admin')
    const parsed = recordSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the payment details.' }
    }
    const data = parsed.data

    // A UPI payment without its UTR cannot be matched to a bank statement later,
    // which is the whole reason for taking the reference. Blocked rather than
    // warned: the owner is looking at the number on screen as he types this.
    if (data.method === 'upi' && !data.reference) {
      return {
        success: false,
        error: 'Enter the UPI reference (UTR) so this can be matched to your bank statement later.',
      }
    }

    const { data: result, error } = await createAdminClient().rpc('record_invoice_payment', {
      p_invoice_id: data.invoiceId,
      p_amount: data.amount,
      p_method: data.method,
      p_reference: data.reference || null,
      p_notes: data.notes || null,
      // Null for the owner's access-code session, which has no profiles row.
      p_received_by: actor.userId,
    })

    if (error) {
      console.error('[recordInvoicePayment] rpc failed:', error.message)
      return { success: false, error: 'Could not record the payment. Please try again.' }
    }

    const outcome = readOutcome(result)
    if (!outcome) {
      const record = typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : null
      const code = typeof record?.error === 'string' ? record.error : ''
      return { success: false, error: RPC_ERRORS[code] ?? 'Could not record the payment.' }
    }

    revalidate(data.invoiceId)
    return { success: true, data: outcome }
  } catch {
    return { success: false, error: 'You are not authorised to record payments.' }
  }
}

const deleteSchema = z.object({
  paymentId: z.string().uuid('Invalid payment.'),
  invoiceId: z.string().uuid('Invalid invoice.'),
})

/** Removes a payment recorded in error and recomputes the invoice. */
export async function deleteInvoicePayment(input: {
  paymentId: string
  invoiceId: string
}): Promise<ActionResult<PaymentOutcome | null>> {
  try {
    await requireRole('admin')
    const parsed = deleteSchema.safeParse(input)
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message }

    const { data: result, error } = await createAdminClient().rpc('delete_invoice_payment', {
      p_payment_id: parsed.data.paymentId,
    })

    if (error) {
      console.error('[deleteInvoicePayment] rpc failed:', error.message)
      return { success: false, error: 'Could not remove the payment.' }
    }

    const record = typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : null
    if (record?.ok !== true) {
      const code = typeof record?.error === 'string' ? record.error : ''
      return { success: false, error: RPC_ERRORS[code] ?? 'Could not remove the payment.' }
    }

    revalidate(parsed.data.invoiceId)
    return { success: true, data: readOutcome(result) }
  } catch {
    return { success: false, error: 'You are not authorised to remove payments.' }
  }
}
