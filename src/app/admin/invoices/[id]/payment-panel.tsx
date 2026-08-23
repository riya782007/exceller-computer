'use client'

import { useState, useTransition } from 'react'
import { cn } from '@/lib/utils'
import { formatCurrency } from '@/lib/utils'
import { deleteInvoicePayment, recordInvoicePayment } from '@/lib/actions/payments'
import type { PaymentMethod, PaymentStatus } from '@/types'
import { IconCheck, IconClose, IconReceipt } from '@/components/admin/icons'
import { StatusPill } from '@/components/admin/ui'

/**
 * Collecting and recording money on an invoice.
 *
 * Two halves that belong together: the QR and link the customer pays with, and
 * the record of what was actually received. Separating them is how a shop ends up
 * with money in the bank and an invoice still marked pending.
 */

export interface PaymentRow {
  id: string
  amount: number
  method: PaymentMethod
  reference: string | null
  /** Pre-formatted server-side so every viewer reads the same wording. */
  when: string
  notes: string | null
  /** True for rows created by the migration's backfill, not a real receipt. */
  backfilled: boolean
}

interface PaymentPanelProps {
  invoiceId: string
  invoiceNumber: string
  total: number
  status: PaymentStatus
  paid: number
  payments: PaymentRow[]
  /** `upi://pay` intent link, or null when no VPA is configured. */
  upiLink: string | null
  /** Pre-rendered QR markup, or null. */
  upiQrSvg: string | null
  upiVpa: string | null
}

const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  netbanking: 'Net banking',
  cheque: 'Cheque',
  credit: 'On credit',
}

const METHOD_OPTIONS: PaymentMethod[] = ['upi', 'cash', 'card', 'netbanking', 'cheque', 'credit']

export function PaymentPanel({
  invoiceId,
  invoiceNumber,
  total,
  status,
  paid,
  payments,
  upiLink,
  upiQrSvg,
  upiVpa,
}: PaymentPanelProps) {
  const balance = Math.max(total - paid, 0)

  // Pre-filled with what is still owed, which is what gets typed nine times in
  // ten. A part payment just means overwriting it.
  const [amount, setAmount] = useState(balance > 0 ? balance.toFixed(2) : '')
  const [method, setMethod] = useState<PaymentMethod>('upi')
  const [reference, setReference] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const settled = status === 'paid'
  const cancelled = status === 'cancelled'

  function submit() {
    setError(null)
    setNotice(null)
    startTransition(async () => {
      const result = await recordInvoicePayment({ invoiceId, amount, method, reference })
      if (!result.success) {
        setError(result.error)
        return
      }
      setReference('')
      setAmount(result.data.balance > 0 ? result.data.balance.toFixed(2) : '')
      setNotice(
        result.data.balance > 0
          ? `Recorded. ${formatCurrency(result.data.balance)} still outstanding.`
          : 'Recorded. This invoice is fully settled.'
      )
    })
  }

  function remove(paymentId: string) {
    setError(null)
    setNotice(null)
    startTransition(async () => {
      const result = await deleteInvoicePayment({ paymentId, invoiceId })
      if (!result.success) {
        setError(result.error)
        return
      }
      setNotice('Payment removed and the invoice recalculated.')
    })
  }

  return (
    <section className={cn('rounded-2xl border border-slate-200 bg-white shadow-sm', pending && 'opacity-70')}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex items-center gap-2">
          <IconReceipt className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-bold text-slate-900">Payment</h2>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-slate-500">
            Received <strong className="font-bold text-slate-900">{formatCurrency(paid)}</strong> of{' '}
            {formatCurrency(total)}
          </span>
          {settled ? (
            <StatusPill tone="success">Settled</StatusPill>
          ) : cancelled ? (
            <StatusPill tone="neutral">Cancelled</StatusPill>
          ) : (
            <StatusPill tone={paid > 0 ? 'warning' : 'danger'}>{formatCurrency(balance)} due</StatusPill>
          )}
        </div>
      </header>

      {/* ------------------------------------------------------------- collect */}
      {!settled && !cancelled ? (
        <div className="grid gap-5 border-b border-slate-100 p-5 sm:grid-cols-[auto_minmax(0,1fr)]">
          {upiQrSvg ? (
            <div className="flex flex-col items-center gap-2">
              {/*
                The QR is SVG generated locally by the qrcode library from our own
                UPI string — not user input — so injecting it as markup is safe,
                and it is the only way to render library-produced SVG.
              */}
              <div
                className="rounded-xl border border-slate-200 bg-white p-2 [&>svg]:block [&>svg]:h-[168px] [&>svg]:w-[168px]"
                dangerouslySetInnerHTML={{ __html: upiQrSvg }}
              />
              <p className="max-w-[168px] text-center text-[10px] leading-3 text-slate-500">
                Customer scans with any UPI app
              </p>
            </div>
          ) : null}

          <div className="min-w-0">
            {upiLink ? (
              <>
                <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">Collect by UPI</p>
                <p className="mt-1.5 text-xs leading-5 text-slate-600">
                  Have them scan the code, or send this link on WhatsApp — it opens their UPI app with{' '}
                  {formatCurrency(balance)} and invoice {invoiceNumber} already filled in.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <a
                    href={upiLink}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
                  >
                    Open UPI app
                  </a>
                  {upiVpa ? (
                    <span className="font-mono text-[11px] text-slate-500">{upiVpa}</span>
                  ) : null}
                </div>
                <p className="mt-2 text-[11px] leading-4 text-slate-500">
                  No gateway fee — the money reaches your account directly. Nothing tells the system it arrived, so
                  record it below with the UTR once you see it.
                </p>
              </>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] leading-4 text-amber-900">
                <strong className="font-bold">UPI collection is not set up.</strong> Add{' '}
                <span className="font-mono">UPI_VPA</span> in Vercel — your own UPI id, e.g.{' '}
                <span className="font-mono">yourshop@okhdfcbank</span> — and customers can scan to pay with no
                transaction fee. You can still record cash and card below.
              </div>
            )}

            {/* -------------------------------------------------------- record */}
            <div className="mt-5 border-t border-slate-100 pt-4">
              <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">Record what you received</p>
              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
                <label className="block">
                  <span className="text-[11px] font-semibold text-slate-600">Amount</span>
                  <input
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    inputMode="decimal"
                    placeholder="0.00"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] font-semibold text-slate-600">Method</span>
                  <select
                    value={method}
                    onChange={(event) => setMethod(event.target.value as PaymentMethod)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  >
                    {METHOD_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {METHOD_LABEL[option]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-[11px] font-semibold text-slate-600">
                    Reference {method === 'upi' ? '(UTR)' : '(optional)'}
                  </span>
                  <input
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    maxLength={80}
                    placeholder={method === 'upi' ? '12 digits from the app' : 'Cheque no., auth code'}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                </label>
              </div>

              <button
                type="button"
                disabled={pending}
                onClick={submit}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
              >
                <IconCheck className="h-3.5 w-3.5" />
                {pending ? 'Recording…' : 'Record payment'}
              </button>

              {error ? (
                <p role="alert" className="mt-2 text-[11px] font-semibold text-rose-600">
                  {error}
                </p>
              ) : null}
              {notice ? (
                <p role="status" className="mt-2 text-[11px] font-semibold text-emerald-700">
                  {notice}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* -------------------------------------------------------------- history */}
      <div className="p-5">
        <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">Received</p>
        {payments.length === 0 ? (
          <p className="mt-2 text-xs italic text-slate-400">Nothing recorded against this invoice yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {payments.map((payment) => (
              <li key={payment.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900">
                    {formatCurrency(payment.amount)}
                    <span className="ml-2 font-medium text-slate-500">{METHOD_LABEL[payment.method]}</span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {payment.when}
                    {payment.reference ? <span className="ml-2 font-mono">{payment.reference}</span> : null}
                  </p>
                  {payment.backfilled ? (
                    <p className="mt-0.5 text-[10px] leading-3 text-amber-700">
                      Carried over from the old paid/unpaid flag — method and reference were never recorded.
                    </p>
                  ) : null}
                </div>
                {!cancelled ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => remove(payment.id)}
                    aria-label={`Remove the ${formatCurrency(payment.amount)} payment`}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                  >
                    <IconClose className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
