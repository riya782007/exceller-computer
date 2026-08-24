import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { adminConsoleReader } from '@/lib/supabase/console'
import { ConsoleUnavailable } from '@/components/admin/ui'
import type { Database } from '@/types/database'
import { formatCurrency, formatDate, formatDateTime } from '@/lib/utils'
import { IconReceipt } from '@/components/admin/icons'
import { InvoiceActions } from './invoice-actions'
import { PaymentPanel, type PaymentRow } from './payment-panel'
import { GatewayPanel } from './gateway-panel'
import { getInvoiceCollectionState, type InvoiceCollectionState } from '@/lib/actions/razorpay'
import { buildUpiLink, upiConfig } from '@/lib/payments/upi'
import { renderUpiQrSvg } from '@/lib/payments/qr'

type InvoiceRow = Pick<
  Database['public']['Tables']['invoices']['Row'],
  | 'id'
  | 'invoice_number'
  | 'subtotal'
  | 'tax_type'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'total'
  | 'payment_status'
  | 'pdf_url'
  | 'notes'
  | 'created_at'
  | 'updated_at'
>
type InvoiceCustomer = Pick<
  Database['public']['Tables']['profiles']['Row'],
  'id' | 'full_name' | 'email' | 'phone' | 'address'
>
type InvoiceJob = Pick<
  Database['public']['Tables']['repair_jobs']['Row'],
  'id' | 'job_card_number' | 'device_brand' | 'device_model' | 'status'
>
type InvoiceDetail = InvoiceRow & {
  customer: InvoiceCustomer | null
  job: InvoiceJob | null
}
type InvoiceItem = Pick<
  Database['public']['Tables']['invoice_items']['Row'],
  'id' | 'description' | 'quantity' | 'unit_price' | 'hsn_sac' | 'amount'
>

export const metadata: Metadata = {
  title: 'Invoice Detail',
}

export const dynamic = 'force-dynamic'

interface InvoiceDetailPageProps {
  params: Promise<{ id: string }>
}

export default async function InvoiceDetailPage({ params }: InvoiceDetailPageProps) {
  const { id } = await params
  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="this invoice" />
  const supabase = result.reader.supabase

  // Fetch invoice with customer and job details
  const { data: invoice, error } = await supabase
    .from('invoices')
    .select(`
      id,
      invoice_number,
      subtotal,
      tax_type,
      cgst,
      sgst,
      igst,
      total,
      payment_status,
      pdf_url,
      notes,
      created_at,
      updated_at,
      customer:profiles!invoices_customer_id_fkey(id, full_name, email, phone, address),
      job:repair_jobs!invoices_job_id_fkey(id, job_card_number, device_brand, device_model, status)
    `)
    .eq('id', id)
    .single()

  if (error || !invoice) {
    notFound()
  }

  // Fetch invoice items
  const { data: items } = await supabase
    .from('invoice_items')
    .select('id, description, quantity, unit_price, hsn_sac, amount')
    .eq('invoice_id', id)
    .order('created_at', { ascending: true })

  // Make the selected database contract explicit. This keeps the admin route
  // type-safe until live Supabase type generation is available in CI.
  const invoiceRow: InvoiceDetail = invoice
  const invoiceItems: InvoiceItem[] = items ?? []
  const customer = invoiceRow.customer
  const job = invoiceRow.job

  /*
   * Payments. A missing `payments` table means migration 00015 has not been run —
   * treated as "no payments recorded" rather than an error, so the rest of the
   * invoice still renders and the panel simply offers nothing to collect with.
   */
  const { data: paymentRows } = await supabase
    .from('payments')
    .select('id, amount, method, reference, received_at, notes')
    .eq('invoice_id', id)
    .order('received_at', { ascending: false })

  const payments: PaymentRow[] = (paymentRows ?? []).map((row) => ({
    id: row.id,
    amount: row.amount,
    method: row.method,
    reference: row.reference,
    when: formatDateTime(row.received_at),
    notes: row.notes,
    // Marked by the migration's backfill so a carried-over row is never mistaken
    // for a genuinely reconciled receipt.
    backfilled: (row.notes ?? '').startsWith('Backfilled from the old'),
  }))

  const paid = payments.reduce((sum, payment) => sum + payment.amount, 0)
  const balance = Math.max(invoiceRow.total - paid, 0)

  /*
   * The UPI link asks for whatever is still outstanding, not the invoice total —
   * on a part-paid invoice a QR for the full amount would collect the deposit
   * twice.
   */
  const upiTarget = balance > 0 ? balance : invoiceRow.total
  const upi = upiConfig()
  const upiLink = buildUpiLink(
    { amount: upiTarget, reference: invoiceRow.invoice_number, note: `Invoice ${invoiceRow.invoice_number}` },
    upi
  )
  const upiQrSvg = upiLink ? await renderUpiQrSvg(upiLink) : null

  /*
   * Razorpay availability and the last link raised for this invoice.
   *
   * Falls back to "not configured" rather than failing the page: an invoice must stay
   * readable whether or not a gateway is connected, and the panel explains what is missing.
   */
  const collectionResult = await getInvoiceCollectionState(invoiceRow.id)
  const collectionState: InvoiceCollectionState = collectionResult.success
    ? collectionResult.data
    : {
        razorpay: { configured: false, webhookReady: false, testMode: false, estimatedFee: 0 },
        latestOrder: null,
      }

  const getPaymentStatusColor = (status: string): string => {
    switch (status) {
      case 'paid': return 'bg-green-100 text-green-800 border-green-200'
      case 'pending': return 'bg-amber-100 text-amber-800 border-amber-200'
      case 'partial': return 'bg-blue-100 text-blue-800 border-blue-200'
      case 'cancelled': return 'bg-red-100 text-red-800 border-red-200'
      default: return 'bg-gray-100 text-gray-800 border-gray-200'
    }
  }

  return (
    <div className="max-w-4xl">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-gray-900">{invoiceRow.invoice_number}</h1>
            <span className={`inline-flex rounded-full border px-3 py-1 text-xs font-medium capitalize ${getPaymentStatusColor(invoiceRow.payment_status)}`}>
              {invoiceRow.payment_status}
            </span>
          </div>
          <p className="mt-1 text-sm text-gray-500">
            Created {formatDateTime(invoiceRow.created_at)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {invoiceRow.pdf_url && (
            <a
              href={invoiceRow.pdf_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 transition-colors"
            >
              <IconReceipt className="mr-2 h-4 w-4" />
              Download PDF
            </a>
          )}
          <InvoiceActions
            invoiceId={invoiceRow.id}
            currentStatus={invoiceRow.payment_status}
            hasPdf={!!invoiceRow.pdf_url}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Main Content */}
        <div className="space-y-6 lg:col-span-2">
          {/* Items Table */}
          <div className="rounded-lg border bg-white shadow-sm">
            <div className="border-b px-6 py-4">
              <h2 className="text-base font-semibold text-gray-900">Invoice Items</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">#</th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">Description</th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">HSN/SAC</th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase text-gray-500">Qty</th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase text-gray-500">Rate</th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase text-gray-500">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {invoiceItems.map((item, index) => (
                    <tr key={item.id}>
                      <td className="whitespace-nowrap px-4 py-3 text-sm text-gray-500">{index + 1}</td>
                      <td className="px-4 py-3 text-sm text-gray-900">{item.description}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-sm text-gray-500 font-mono">{item.hsn_sac || '—'}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-sm text-gray-700">{item.quantity}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-sm text-gray-700">{formatCurrency(item.unit_price)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-sm font-medium text-gray-900">{formatCurrency(item.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Totals */}
            <div className="border-t bg-gray-50 px-6 py-4">
              <div className="flex justify-end">
                <div className="w-64 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">Subtotal</span>
                    <span className="font-medium text-gray-900">{formatCurrency(invoiceRow.subtotal)}</span>
                  </div>
                  {invoiceRow.tax_type === 'intra_state' ? (
                    <>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">CGST @ 9%</span>
                        <span className="text-gray-900">{formatCurrency(invoiceRow.cgst)}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">SGST @ 9%</span>
                        <span className="text-gray-900">{formatCurrency(invoiceRow.sgst)}</span>
                      </div>
                    </>
                  ) : (
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">IGST @ 18%</span>
                      <span className="text-gray-900">{formatCurrency(invoiceRow.igst)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t pt-2">
                    <span className="text-base font-bold text-gray-900">Total</span>
                    <span className="text-base font-bold text-brand-700">{formatCurrency(invoiceRow.total)}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Collection and receipts, directly under the total it settles. */}
          <PaymentPanel
            invoiceId={invoiceRow.id}
            invoiceNumber={invoiceRow.invoice_number}
            total={invoiceRow.total}
            status={invoiceRow.payment_status}
            paid={paid}
            payments={payments}
            upiLink={upiLink}
            upiQrSvg={upiQrSvg}
            upiVpa={upi?.vpa ?? null}
          />

          {/*
            The paid-but-automatic alternative, deliberately below the free one. Both are
            shown together so the fee is a visible choice rather than a default.
          */}
          <GatewayPanel
            invoiceId={invoiceRow.id}
            invoiceNumber={invoiceRow.invoice_number}
            balance={balance}
            state={collectionState}
          />

          {/* Notes */}
          {invoiceRow.notes && (
            <div className="rounded-lg border bg-white p-6 shadow-sm">
              <h3 className="mb-2 text-sm font-semibold text-gray-900">Notes</h3>
              <p className="text-sm text-gray-600 whitespace-pre-wrap">{invoiceRow.notes}</p>
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Customer */}
          <div className="rounded-lg border bg-white p-5 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-gray-900">Customer</h3>
            {customer ? (
              <div className="space-y-1">
                <p className="text-sm font-medium text-gray-900">{customer.full_name}</p>
                {customer.phone && <p className="text-sm text-gray-600">{customer.phone}</p>}
                {customer.email && <p className="text-sm text-gray-600">{customer.email}</p>}
                {customer.address && <p className="text-sm text-gray-500 mt-1">{customer.address}</p>}
              </div>
            ) : (
              <p className="text-sm text-gray-500 italic">Customer data unavailable</p>
            )}
          </div>

          {/* Linked Job */}
          {job && (
            <div className="rounded-lg border bg-white p-5 shadow-sm">
              <h3 className="mb-3 text-sm font-semibold text-gray-900">Linked Job</h3>
              <div className="space-y-1">
                <Link href={`/admin/jobs/${job.id}`} className="text-sm font-medium text-brand-600 hover:text-brand-800">
                  {job.job_card_number}
                </Link>
                <p className="text-sm text-gray-600">{job.device_brand} {job.device_model || ''}</p>
                <p className="text-xs text-gray-500 capitalize">Status: {job.status.replace('_', ' ')}</p>
              </div>
            </div>
          )}

          {/* Invoice Meta */}
          <div className="rounded-lg border bg-white p-5 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-gray-900">Details</h3>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-gray-500">Tax Type</dt>
                <dd className="font-medium text-gray-900 capitalize">{invoiceRow.tax_type.replace('_', '-')}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">Created</dt>
                <dd className="text-gray-900">{formatDate(invoiceRow.created_at)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">Last Updated</dt>
                <dd className="text-gray-900">{formatDate(invoiceRow.updated_at)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">PDF</dt>
                <dd className={invoiceRow.pdf_url ? 'font-medium text-emerald-700' : 'font-medium text-slate-500'}>
                  {invoiceRow.pdf_url ? 'Available' : 'Not generated'}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
    </div>
  )
}
