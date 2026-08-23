import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { adminConsoleReader } from '@/lib/supabase/console'
import { formatCurrency, formatDate, formatDateTime } from '@/lib/utils'
import { getStatusColor, getStatusLabel } from '@/lib/utils/job-status'
import type { Database } from '@/types/database'
import type { JobStatus } from '@/types'
import { IconArrowRight, IconBox, IconReceipt, IconWrench } from '@/components/admin/icons'
import {
  ConsoleUnavailable,
  EmptyState,
  MetricCard,
  NoticeBanner,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  StatusPill,
} from '@/components/admin/ui'

export const metadata: Metadata = { title: 'Stock item' }
export const dynamic = 'force-dynamic'

type ItemRow = Database['public']['Tables']['inventory_items']['Row']

interface Allocation {
  allocationId: string
  jobId: string
  jobCardNumber: string
  quantity: number
  unitPrice: number
  when: string
  status: JobStatus
}

const CATEGORY_LABEL: Record<string, string> = {
  part: 'Part',
  refurbished_laptop: 'Refurbished laptop',
  accessory: 'Accessory',
}

export default async function InventoryItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="this stock item" />
  const supabase = result.reader.supabase

  const { data: item, error } = await supabase.from('inventory_items').select('*').eq('id', id).maybeSingle()

  if (error || !item) notFound()
  const row: ItemRow = item

  /*
   * Where the units went.
   *
   * Tolerated separately: `item_allocation_history()` only exists after migration
   * 00017, and the item is still worth showing without its history rather than
   * failing the whole page.
   */
  const { data: historyRows, error: historyError } = await supabase.rpc('item_allocation_history', {
    p_item_id: id,
    p_limit: 30,
  })

  const history: Allocation[] = (Array.isArray(historyRows) ? historyRows : []).map((entry) => ({
    allocationId: entry.allocation_id,
    jobId: entry.job_id,
    jobCardNumber: entry.job_card_number,
    quantity: entry.quantity,
    unitPrice: entry.unit_price,
    when: formatDateTime(entry.allocated_at),
    status: entry.job_status,
  }))

  const consumed = history.reduce((sum, entry) => sum + entry.quantity, 0)
  const stockValueAtCost = row.quantity * row.cost_price
  const marginPerUnit = row.selling_price - row.cost_price
  // Guarded: a zero cost price is legitimate for a part received free under
  // warranty, and dividing by it would render Infinity%.
  const marginPercent = row.cost_price > 0 ? Math.round((marginPerUnit / row.cost_price) * 100) : null

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow={CATEGORY_LABEL[row.category] ?? 'Stock'}
        title={row.name}
        description={
          [row.brand, row.model].filter(Boolean).join(' ') ||
          `Added ${formatDate(row.created_at)}. Last changed ${formatDate(row.updated_at)}.`
        }
        actions={
          <Link
            href="/admin/inventory"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
          >
            All stock
            <IconArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      />

      <section className="stagger grid gap-4 sm:grid-cols-3">
        <MetricCard
          icon={IconBox}
          tone={row.quantity === 0 ? 'rose' : row.quantity <= 2 ? 'amber' : 'emerald'}
          label="On the shelf"
          value={row.quantity}
          meaning={
            row.quantity === 0
              ? 'None left. Reorder before you promise this to anyone.'
              : row.quantity <= 2
                ? 'Down to the last few. Reorder before a paying repair is turned away.'
                : 'Enough to take work on.'
          }
          note={stockValueAtCost > 0 ? `${formatCurrency(stockValueAtCost)} tied up at cost` : undefined}
        />
        <MetricCard
          icon={IconReceipt}
          tone="slate"
          label="Margin per unit"
          value={formatCurrency(marginPerUnit)}
          meaning={
            marginPerUnit < 0
              ? 'You are selling this below what it cost you. Check the prices.'
              : 'Selling price less cost price, before labour.'
          }
          note={marginPercent === null ? 'Cost is zero' : `${marginPercent}% on cost`}
        />
        <MetricCard
          icon={IconWrench}
          tone="brand"
          label="Fitted to jobs"
          value={consumed}
          meaning={
            consumed > 0
              ? 'Units that left the shelf and went into a customer’s device.'
              : 'None of these have been used on a repair yet.'
          }
          note={history.length > 0 ? `across ${history.length} allocation${history.length === 1 ? '' : 's'}` : undefined}
        />
      </section>

      {marginPerUnit < 0 ? (
        <div className="mt-6">
          <NoticeBanner tone="danger" title="Selling below cost">
            This item costs {formatCurrency(row.cost_price)} and sells for {formatCurrency(row.selling_price)}. Every
            one fitted loses {formatCurrency(Math.abs(marginPerUnit))}. Most likely the selling price was never updated
            after a supplier increase.
          </NoticeBanner>
        </div>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Panel className="animate-rise overflow-hidden">
          <PanelHeader
            icon={IconWrench}
            title="Where the units went"
            hint="Most recent first. Use this to check the count on the shelf."
          />
          {historyError ? (
            <PanelBody>
              {/* 42883 = the function does not exist, i.e. migration not yet run. */}
              <NoticeBanner
                tone={historyError.code === '42883' ? 'warning' : 'danger'}
                title={historyError.code === '42883' ? 'Parts tracking is not set up yet' : 'History unavailable'}
              >
                {historyError.code === '42883' ? (
                  <>
                    Run migration <span className="font-mono">20240101000017_job_parts.sql</span> so fitting a part
                    deducts stock and appears here.
                  </>
                ) : (
                  'The allocation history could not be read. The stock figures above are still accurate.'
                )}
              </NoticeBanner>
            </PanelBody>
          ) : history.length === 0 ? (
            <PanelBody>
              <EmptyState
                icon={IconBox}
                title="Not used on a repair yet"
                description="When a technician fits this part to a job it is deducted from stock and listed here with the job card, so a physical count can be reconciled against it."
              />
            </PanelBody>
          ) : (
            <ul className="divide-y divide-slate-100">
              {history.map((entry) => (
                <li key={entry.allocationId} className="px-5 py-3">
                  <Link href={`/admin/jobs/${entry.jobId}`} className="group flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-[13px] font-bold text-slate-900">
                        <span className="font-mono text-xs text-slate-500">{entry.jobCardNumber}</span>
                        {entry.quantity} unit{entry.quantity === 1 ? '' : 's'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">{entry.when}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-[13px] font-bold text-slate-900">
                        {formatCurrency(entry.quantity * entry.unitPrice)}
                      </span>
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${getStatusColor(entry.status)}`}>
                        {getStatusLabel(entry.status)}
                      </span>
                      <IconArrowRight className="h-3.5 w-3.5 text-slate-300 transition group-hover:text-slate-600" />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <aside className="space-y-6">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-bold text-slate-900">Item details</h2>
            <dl className="mt-4 space-y-3 text-xs">
              <Detail label="SKU" value={row.sku} mono />
              <Detail label="Category" value={CATEGORY_LABEL[row.category] ?? row.category} />
              <Detail label="Brand" value={row.brand} />
              <Detail label="Model" value={row.model} />
              <Detail label="Condition" value={row.condition} />
              <Detail label="HSN / SAC" value={row.hsn_sac} mono />
              <Detail
                label="Warranty"
                value={row.warranty_months ? `${row.warranty_months} months` : null}
              />
              <div className="border-t border-slate-100 pt-3">
                <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Pricing</dt>
                <dd className="mt-1.5 space-y-1">
                  <p className="flex justify-between text-slate-700">
                    <span>Cost</span>
                    <span className="font-semibold">{formatCurrency(row.cost_price)}</span>
                  </p>
                  <p className="flex justify-between text-slate-700">
                    <span>Sells for</span>
                    <span className="font-semibold">{formatCurrency(row.selling_price)}</span>
                  </p>
                </dd>
              </div>
              <div className="border-t border-slate-100 pt-3">
                <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Public listing</dt>
                <dd className="mt-1.5">
                  <StatusPill tone={row.is_public ? 'success' : 'neutral'}>
                    {row.is_public ? 'Shown on the website' : 'Internal only'}
                  </StatusPill>
                </dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  )
}

function Detail({ label, value, mono = false }: { label: string; value: string | null; mono?: boolean }) {
  return (
    <div>
      <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">{label}</dt>
      <dd className={`mt-0.5 text-slate-800 ${mono ? 'font-mono' : 'font-medium'}`}>
        {value || <span className="italic text-slate-400">Not recorded</span>}
      </dd>
    </div>
  )
}
