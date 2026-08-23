import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { adminConsoleReader } from '@/lib/supabase/console'
import { BUSINESS } from '@/lib/constants'
import { formatCurrency, formatDate, formatDateTime } from '@/lib/utils'
import { getStatusColor, getStatusLabel } from '@/lib/utils/job-status'
import { telHref, whatsAppHref } from '@/lib/utils/phone'
import type { Database } from '@/types/database'
import { IconArrowRight, IconPhone, IconPlus, IconReceipt, IconWhatsApp, IconWrench } from '@/components/admin/icons'
import {
  ConsoleUnavailable,
  EmptyState,
  MetricCard,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  StatusPill,
} from '@/components/admin/ui'
import { CustomerEditor } from './customer-editor'

export const metadata: Metadata = { title: 'Customer' }
export const dynamic = 'force-dynamic'

type CustomerRow = Pick<
  Database['public']['Tables']['profiles']['Row'],
  'id' | 'full_name' | 'email' | 'phone' | 'address' | 'is_active' | 'created_at'
>

interface Summary {
  jobCount: number
  openJobCount: number
  invoiceCount: number
  lifetimeBilled: number
  outstanding: number
  lastSeen: string | null
}

const EMPTY_SUMMARY: Summary = {
  jobCount: 0,
  openJobCount: 0,
  invoiceCount: 0,
  lifetimeBilled: 0,
  outstanding: 0,
  lastSeen: null,
}

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="this customer" />
  const supabase = result.reader.supabase

  const { data: customer, error } = await supabase
    .from('profiles')
    .select('id, full_name, email, phone, address, is_active, created_at')
    .eq('id', id)
    .eq('role', 'customer')
    .maybeSingle()

  if (error || !customer) notFound()
  const record: CustomerRow = customer

  /*
   * History and totals. Requested together, and each tolerated independently:
   * `customer_summary()` only exists after migration 00016, and a customer record
   * is still worth showing without its totals.
   */
  const [summaryResult, jobsResult, invoicesResult] = await Promise.all([
    supabase.rpc('customer_summary', { p_customer_id: id }),
    supabase
      .from('repair_jobs')
      .select('id, job_card_number, device_brand, device_model, device_type, status, final_cost, estimated_cost, created_at')
      .eq('customer_id', id)
      .order('created_at', { ascending: false })
      .limit(20),
    supabase
      .from('invoices')
      .select('id, invoice_number, total, payment_status, created_at')
      .eq('customer_id', id)
      .order('created_at', { ascending: false })
      .limit(20),
  ])

  const summaryRow = Array.isArray(summaryResult.data) ? summaryResult.data[0] : null
  const summary: Summary = summaryRow
    ? {
        jobCount: Number(summaryRow.job_count ?? 0),
        openJobCount: Number(summaryRow.open_job_count ?? 0),
        invoiceCount: Number(summaryRow.invoice_count ?? 0),
        lifetimeBilled: Number(summaryRow.lifetime_billed ?? 0),
        outstanding: Number(summaryRow.outstanding ?? 0),
        lastSeen: summaryRow.last_seen ?? null,
      }
    : EMPTY_SUMMARY

  const jobs = jobsResult.data ?? []
  const invoices = invoicesResult.data ?? []

  const greeting = `Hello ${record.full_name}, this is ${BUSINESS.name}.`
  const whatsapp = record.phone ? whatsAppHref(record.phone, greeting) : null
  const tel = record.phone ? telHref(record.phone) : null

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow="Customer"
        title={record.full_name}
        description={
          summary.lastSeen
            ? `Last brought a device in on ${formatDate(summary.lastSeen)}. On file since ${formatDate(record.created_at)}.`
            : `On file since ${formatDate(record.created_at)}. No device booked in yet.`
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {whatsapp ? (
              <a
                href={whatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl bg-whatsapp-deep px-4 py-2.5 text-sm font-bold text-white transition hover:bg-whatsapp-dark"
              >
                <IconWhatsApp className="h-3.5 w-3.5" />
                WhatsApp
              </a>
            ) : null}
            {tel ? (
              <a
                href={tel}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
              >
                <IconPhone className="h-3.5 w-3.5" />
                Call
              </a>
            ) : null}
            <Link
              href="/admin/jobs/new"
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800"
            >
              <IconPlus className="h-3.5 w-3.5" />
              New job card
            </Link>
          </div>
        }
      />

      {!record.is_active ? (
        <div className="mb-6">
          <StatusPill tone="neutral">Marked inactive — kept for history, hidden from new job cards</StatusPill>
        </div>
      ) : null}

      <section className="stagger grid gap-4 sm:grid-cols-3">
        <MetricCard
          icon={IconWrench}
          tone={summary.openJobCount > 0 ? 'brand' : 'slate'}
          label="Devices with you now"
          value={summary.openJobCount}
          meaning={
            summary.openJobCount > 0
              ? 'Repairs you are accountable for on this customer’s behalf.'
              : 'Nothing of theirs is on the bench.'
          }
          note={summary.jobCount > 0 ? `${summary.jobCount} in total` : undefined}
        />
        <MetricCard
          icon={IconReceipt}
          tone="slate"
          label="Billed to date"
          value={summary.lifetimeBilled > 0 ? formatCurrency(summary.lifetimeBilled) : '₹0'}
          meaning="What this customer has been worth across every invoice."
          note={summary.invoiceCount > 0 ? `${summary.invoiceCount} invoices` : undefined}
        />
        <MetricCard
          icon={IconReceipt}
          tone={summary.outstanding > 0 ? 'amber' : 'emerald'}
          label="Still owed"
          value={summary.outstanding > 0 ? formatCurrency(summary.outstanding) : '₹0'}
          meaning={
            summary.outstanding > 0
              ? 'Ask before you hand over the next device.'
              : 'Every invoice settled.'
          }
        />
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Panel className="animate-rise overflow-hidden">
            <PanelHeader icon={IconWrench} title="Repair history" hint="Most recent first." />
            {jobs.length === 0 ? (
              <PanelBody>
                <EmptyState
                  icon={IconWrench}
                  title="No devices booked in yet"
                  description="Open a job card when they bring something in. It will appear here with its status and final cost."
                  action={
                    <Link
                      href="/admin/jobs/new"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                    >
                      <IconPlus className="h-3.5 w-3.5" />
                      New job card
                    </Link>
                  }
                />
              </PanelBody>
            ) : (
              <ul className="divide-y divide-slate-100">
                {jobs.map((job) => (
                  <li key={job.id} className="px-5 py-3.5">
                    <Link href={`/admin/jobs/${job.id}`} className="group flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-[13px] font-bold text-slate-900">
                          <span className="font-mono text-xs text-slate-500">{job.job_card_number}</span>
                          {[job.device_brand, job.device_model || job.device_type].filter(Boolean).join(' ')}
                        </p>
                        <p className="mt-1 text-[11px] text-slate-500">{formatDate(job.created_at)}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {/* Final cost once known, otherwise the estimate, labelled
                            so the two are never confused on a customer's record. */}
                        {job.final_cost !== null ? (
                          <span className="text-[13px] font-bold text-slate-900">{formatCurrency(job.final_cost)}</span>
                        ) : job.estimated_cost !== null ? (
                          <span className="text-[13px] text-slate-500">est. {formatCurrency(job.estimated_cost)}</span>
                        ) : null}
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${getStatusColor(job.status)}`}>
                          {getStatusLabel(job.status)}
                        </span>
                        <IconArrowRight className="h-3.5 w-3.5 text-slate-300 transition group-hover:text-slate-600" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel className="animate-rise overflow-hidden">
            <PanelHeader icon={IconReceipt} title="Invoices" hint="Most recent first." />
            {invoices.length === 0 ? (
              <PanelBody>
                <EmptyState
                  icon={IconReceipt}
                  title="Nothing invoiced yet"
                  description="Invoices raised against this customer appear here with what is still outstanding."
                />
              </PanelBody>
            ) : (
              <ul className="divide-y divide-slate-100">
                {invoices.map((invoice) => (
                  <li key={invoice.id} className="px-5 py-3">
                    <Link href={`/admin/invoices/${invoice.id}`} className="group flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold text-slate-900">{invoice.invoice_number}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500">{formatDate(invoice.created_at)}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-[13px] font-bold text-slate-900">{formatCurrency(invoice.total)}</span>
                        <StatusPill
                          tone={
                            invoice.payment_status === 'paid'
                              ? 'success'
                              : invoice.payment_status === 'partial'
                                ? 'warning'
                                : invoice.payment_status === 'cancelled'
                                  ? 'neutral'
                                  : 'danger'
                          }
                        >
                          {invoice.payment_status}
                        </StatusPill>
                        <IconArrowRight className="h-3.5 w-3.5 text-slate-300 transition group-hover:text-slate-600" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <aside>
          <CustomerEditor
            customerId={record.id}
            fullName={record.full_name}
            phone={record.phone ?? ''}
            email={record.email ?? ''}
            address={record.address ?? ''}
            isActive={record.is_active}
            joinedLabel={formatDateTime(record.created_at)}
          />
        </aside>
      </div>
    </div>
  )
}
