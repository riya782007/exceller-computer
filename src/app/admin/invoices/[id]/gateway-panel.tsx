'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { cn, formatCurrency, formatDateTime } from '@/lib/utils'
import {
  cancelInvoicePaymentLink,
  createInvoicePaymentLink,
  type InvoiceCollectionState,
} from '@/lib/actions/razorpay'
import { IconAlert, IconCheck, IconReceipt, IconWhatsApp } from '@/components/admin/icons'

/**
 * Collecting through Razorpay, presented as a choice rather than a default.
 *
 * The UPI panel above this one collects at zero fee, and for a customer standing at the
 * counter it is simply the better option. This panel exists for the cases where the fee
 * buys something real: the invoice reconciling itself, cards and EMI, and reaching
 * somebody who is not in the shop.
 *
 * So the fee is on screen before the button is pressed. Hiding it would make the more
 * expensive path the easier one, which is not a decision to make on the owner's behalf
 * several hundred times a year.
 */

interface GatewayPanelProps {
  invoiceId: string
  invoiceNumber: string
  /** Still outstanding. A link is created for this unless a smaller amount is typed. */
  balance: number
  state: InvoiceCollectionState
}

export function GatewayPanel({ invoiceId, invoiceNumber, balance, state }: GatewayPanelProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [notify, setNotify] = useState(true)

  // The raw link is shown once here after creation; the order row is the durable record.
  const [created, setCreated] = useState<{
    shortUrl: string
    amount: number
    whatsappHref: string | null
    estimatedFee: number
  } | null>(null)
  const [copied, setCopied] = useState(false)

  const { razorpay, latestOrder, needsMigration } = state

  /* ----------------------------------------------------------- not available */

  if (needsMigration) {
    return (
      <Shell invoiceNumber={invoiceNumber}>
        <Notice tone="warning">
          Payment links are not installed yet. Run{' '}
          <span className="font-mono">supabase/migrations/20240101000023_razorpay_payments.sql</span> in the Supabase SQL
          editor.
        </Notice>
      </Shell>
    )
  }

  if (!razorpay.configured) {
    return (
      <Shell invoiceNumber={invoiceNumber}>
        <Notice tone="info">
          Razorpay is not connected, so collection here is by UPI at no fee (panel above) or cash recorded by hand. To
          enable cards, netbanking and EMI — and have invoices mark themselves paid — add{' '}
          <span className="font-mono">RAZORPAY_KEY_ID</span>, <span className="font-mono">RAZORPAY_KEY_SECRET</span> and{' '}
          <span className="font-mono">RAZORPAY_WEBHOOK_SECRET</span>, then redeploy.
        </Notice>
      </Shell>
    )
  }

  /*
   * Keys present but no webhook secret. Deliberately blocked rather than warned about: a
   * link in this state takes real money and never marks the invoice paid, so the customer
   * ends up chased for a bill they have already settled.
   */
  if (!razorpay.webhookReady) {
    return (
      <Shell invoiceNumber={invoiceNumber}>
        <Notice tone="danger">
          <span className="font-bold">Links are disabled until the webhook is set up.</span>{' '}
          <span className="font-mono">RAZORPAY_WEBHOOK_SECRET</span> is missing, so a payment would be taken and this
          invoice would still say unpaid — and the customer would be chased for a bill they had already settled. Add it
          from Razorpay → Settings → Webhooks (that is the secret you set on the webhook, not the API key secret) and
          point the webhook at <span className="font-mono">/api/webhooks/razorpay</span>.
        </Notice>
      </Shell>
    )
  }

  /* ------------------------------------------------------------------ actions */

  function create() {
    setError(null)
    startTransition(async () => {
      const result = await createInvoicePaymentLink({ invoiceId, amount: amount.trim() || undefined, notify })
      if (!result.success) {
        setError(result.error)
        return
      }
      setCreated(result.data)
      setAmount('')
      router.refresh()
    })
  }

  function cancel(gatewayLinkId: string) {
    setError(null)
    startTransition(async () => {
      const result = await cancelInvoicePaymentLink({ invoiceId, gatewayLinkId })
      if (!result.success) {
        setError(result.error)
        return
      }
      setCreated(null)
      router.refresh()
    })
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard can be blocked; the URL is on screen to copy by hand.
    }
  }

  const typed = Number(amount)
  const linkAmount = amount.trim() !== '' && Number.isFinite(typed) && typed > 0 ? typed : balance
  // Recomputed client-side so the figure tracks what is typed. Server-side estimate is
  // authoritative and comes back with the created link.
  const feeOnLinkAmount = Math.round(linkAmount * 0.02 * 1.18 * 100) / 100

  const live = latestOrder && latestOrder.status === 'created' ? latestOrder : null
  const settled = latestOrder && latestOrder.status === 'paid' ? latestOrder : null

  return (
    <Shell invoiceNumber={invoiceNumber}>
      {razorpay.testMode ? (
        <Notice tone="warning">
          <span className="font-bold">Test keys are in use.</span> Links will open and appear to work, but no real money
          moves. Swap to live keys before sending one to a customer.
        </Notice>
      ) : null}

      {error ? (
        <div className="mt-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      ) : null}

      {/* ---------------------------------------------------------- settled */}
      {settled ? (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
          <p className="flex items-center gap-1.5 text-[13px] font-bold text-emerald-900">
            <IconCheck className="h-4 w-4" />
            Paid online — {formatCurrency(settled.amount)}
          </p>
          <p className="mt-1 text-[11px] leading-4 text-emerald-800">
            {settled.gatewayMethod ? `By ${settled.gatewayMethod.replace(/_/g, ' ')}. ` : ''}
            {settled.paidAt ? `Received ${formatDateTime(settled.paidAt)}. ` : ''}
            Recorded against this invoice automatically — nothing to type in.
          </p>
        </div>
      ) : null}

      {/* ------------------------------------------------------- a live link */}
      {live && !created ? (
        <div className="mt-4 rounded-xl border border-brand-200 bg-brand-50/60 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wide text-brand-700">
            Link waiting to be paid · {formatCurrency(live.amount)}
          </p>
          <p className="mt-1.5 break-all rounded-lg bg-white px-3 py-2 font-mono text-[11px] text-slate-700">
            {live.shortUrl}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500">Created {formatDateTime(live.createdAt)}.</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void copy(live.shortUrl)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
            <button
              type="button"
              onClick={() => cancel(live.gatewayLinkId)}
              disabled={pending}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel link
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-4 text-slate-500">
            Cancel it if you change the invoice — a live link for the old amount is how a customer pays the wrong figure.
          </p>
        </div>
      ) : null}

      {/* ------------------------------------------------ freshly created link */}
      {created ? (
        <div className="mt-4 rounded-xl border border-brand-300 bg-brand-50 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wide text-brand-700">
            Link ready · {formatCurrency(created.amount)}
          </p>
          <p className="mt-1.5 break-all rounded-lg bg-white px-3 py-2 font-mono text-[11px] text-slate-700">
            {created.shortUrl}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {created.whatsappHref ? (
              <a
                href={created.whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white transition hover:bg-emerald-700"
              >
                <IconWhatsApp className="h-3.5 w-3.5" />
                Send on WhatsApp
              </a>
            ) : (
              <span className="text-[11px] text-slate-500">No mobile on file — copy the link and send it your way.</span>
            )}
            <button
              type="button"
              onClick={() => void copy(created.shortUrl)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-4 text-slate-600">
            Roughly {formatCurrency(created.estimatedFee)} in gateway fees when this is paid. It will mark the invoice
            paid on its own.
          </p>
        </div>
      ) : null}

      {/* ----------------------------------------------------- create control */}
      {balance > 0 && !live && !created ? (
        <div className="mt-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0">
              <span className="block text-[11px] font-bold text-slate-700">
                Amount <span className="font-medium text-slate-400">(blank = whole balance)</span>
              </span>
              <div className="relative mt-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                  ₹
                </span>
                <input
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, '').slice(0, 10))}
                  inputMode="decimal"
                  placeholder={balance.toFixed(2)}
                  className="w-40 rounded-lg border border-slate-300 py-2 pl-7 pr-3 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
            </label>

            <button
              type="button"
              onClick={create}
              disabled={pending}
              className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {pending ? 'Creating…' : 'Create payment link'}
            </button>
          </div>

          <label className="mt-3 flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={notify}
              onChange={(event) => setNotify(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-brand-600"
            />
            <span className="text-[11px] leading-4 text-slate-600">
              Let Razorpay send its own reminders by SMS and email. Costs nothing and saves you chasing.
            </span>
          </label>

          {/*
            The fee, before the button is pressed. A smaller amount than the balance is how
            a deposit is taken — the link is for that figure and reconciles exactly.
          */}
          <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-4 text-slate-600">
            A link for {formatCurrency(linkAmount)} costs roughly{' '}
            <span className="font-bold text-slate-800">{formatCurrency(feeOnLinkAmount)}</span> in gateway fees — about
            2% plus GST, and that applies to UPI here too. Collecting by UPI in the panel above is free, but you record
            the reference yourself.
          </p>
        </div>
      ) : null}

      {balance <= 0 && !settled ? (
        <p className="mt-4 text-xs text-slate-500">Nothing outstanding on this invoice.</p>
      ) : null}
    </Shell>
  )
}

/* -------------------------------------------------------------------- chrome */

function Shell({ invoiceNumber, children }: { invoiceNumber: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-white p-6 shadow-sm">
      <div className="flex items-start gap-2.5">
        <IconReceipt className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-gray-900">Collect online (Razorpay)</h3>
          <p className="mt-0.5 text-xs leading-5 text-slate-500">
            Invoice {invoiceNumber}. Cards, netbanking, EMI and UPI on a hosted page. Marks the invoice paid by itself.
          </p>
        </div>
      </div>
      {children}
    </section>
  )
}

function Notice({ tone, children }: { tone: 'info' | 'warning' | 'danger'; children: React.ReactNode }) {
  const styles = {
    info: 'border-slate-200 bg-slate-50 text-slate-700',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    danger: 'border-rose-200 bg-rose-50 text-rose-900',
  }[tone]

  return (
    <div className={cn('mt-3 flex gap-3 rounded-xl border px-4 py-3', styles)}>
      <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="text-xs leading-5">{children}</p>
    </div>
  )
}
