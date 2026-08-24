import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { consoleReader, scopeToTechnician } from '@/lib/supabase/console'
import { ConsoleUnavailable } from '@/components/admin/ui'
import type { Database } from '@/types/database'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { getStatusColor, getStatusLabel } from '@/lib/utils/job-status'
import { JobWorkspace } from './job-workspace'
import { PartsPanel, type FittedPart, type StockOption } from './parts-panel'
import { DispatchPanel } from './dispatch-panel'
import { CustomerChatPanel } from './customer-chat-panel'
import { LiveSharePanel } from './live-share-panel'
import { StaffVoicePanel } from './staff-voice-panel'
import type { JobLocation } from '@/lib/actions/field-units'
import { getStaffThread } from '@/lib/actions/job-tracking'
import { getStaffLiveLocation } from '@/lib/actions/live-location'

type JobDetail = Pick<
  Database['public']['Tables']['repair_jobs']['Row'],
  | 'id'
  | 'job_card_number'
  | 'device_type'
  | 'device_brand'
  | 'device_model'
  | 'serial_number'
  | 'reported_fault'
  | 'diagnosis'
  | 'estimated_cost'
  | 'final_cost'
  | 'status'
  | 'received_at'
  | 'updated_at'
  | 'notes'
  // Migration 00020. Populated from the originating booking by a trigger.
  | 'service_mode'
  | 'service_address'
  | 'service_pincode'
  | 'service_latitude'
  | 'service_longitude'
  | 'service_geo_source'
  | 'distance_km'
> & {
  customer: Pick<Database['public']['Tables']['profiles']['Row'], 'full_name' | 'email' | 'phone' | 'address'> | null
  technician: Pick<Database['public']['Tables']['profiles']['Row'], 'full_name'> | null
}

export const metadata: Metadata = { title: 'Repair Job' }

export const dynamic = 'force-dynamic'

export default async function RepairJobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await consoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="this repair job" />
  const { reader } = result

  let query = reader.supabase
    .from('repair_jobs')
    .select(`
      id, job_card_number, device_type, device_brand, device_model, serial_number,
      reported_fault, diagnosis, estimated_cost, final_cost, status, received_at,
      updated_at, notes,
      service_mode, service_address, service_pincode, service_latitude, service_longitude,
      service_geo_source, distance_km,
      customer:profiles!repair_jobs_customer_id_fkey(full_name, email, phone, address),
      technician:profiles!repair_jobs_technician_id_fkey(full_name)
    `)
    .eq('id', id)

  // A technician may only open their own job card. Without this the service
  // role would happily return any job by guessing its id.
  if (scopeToTechnician(reader)) {
    query = query.eq('technician_id', reader.userId ?? '00000000-0000-0000-0000-000000000000')
  }

  const { data, error } = await query.single()

  if (error || !data) notFound()
  const job: JobDetail = data

  /*
   * Parts and stock.
   *
   * Both tolerate failure: a missing `job_parts_allocated.cost_price` means
   * migration 00017 has not been run, and the job card is still worth showing
   * without its parts list rather than 500-ing on the whole page.
   */
  /*
   * Passed to the dispatch panel so it can show the job's address and distance
   * immediately, before its own fetch resolves. Every field is optional-chained
   * because migration 00020 may not have been run, in which case these columns do not
   * exist and the select above simply returns them as undefined.
   */
  const jobLocation: JobLocation = {
    latitude: job.service_latitude ?? null,
    longitude: job.service_longitude ?? null,
    address: job.service_address ?? null,
    pincode: job.service_pincode ?? null,
    geoSource: job.service_geo_source ?? null,
    distanceKm: job.distance_km ?? null,
    mode: job.service_mode ?? null,
  }

  const [partsResult, stockResult] = await Promise.all([
    reader.supabase
      .from('job_parts_allocated')
      .select('id, item_id, quantity, unit_price, cost_price, allocated_at, item:inventory_items!job_parts_allocated_item_id_fkey(name, sku)')
      .eq('job_id', id)
      .order('allocated_at', { ascending: true }),
    // Only what can actually be fitted. Ordered by name because that is how a
    // technician looks for a part, not by when it was added.
    reader.supabase
      .from('inventory_items')
      .select('id, name, sku, quantity, selling_price')
      .gt('quantity', 0)
      .order('name')
      .limit(300),
  ])

  const fitted: FittedPart[] = (partsResult.data ?? []).map((row) => {
    const item = row.item as { name?: string; sku?: string } | null
    return {
      id: row.id,
      itemId: row.item_id,
      name: item?.name ?? 'Part',
      sku: item?.sku ?? '—',
      quantity: row.quantity,
      unitPrice: row.unit_price,
      costPrice: row.cost_price,
      when: formatDateTime(row.allocated_at),
    }
  })

  const stock: StockOption[] = (stockResult.data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    sku: row.sku,
    quantity: row.quantity,
    sellingPrice: row.selling_price,
  }))

  const partsRevenue = fitted.reduce((sum, part) => sum + part.quantity * part.unitPrice, 0)

  /*
   * The customer conversation. Read here so opening the job card also marks the
   * customer's messages read — a technician who is looking at the thread has, by
   * definition, seen it. Tolerates migration 00021 being unrun: the panel then shows
   * which file to run rather than the whole page failing.
   */
  const [threadResult, locationResult] = await Promise.all([getStaffThread(id), getStaffLiveLocation(id)])
  const thread = threadResult.success
    ? threadResult.data
    : { messages: [], unreadFromCustomer: 0, hasLiveLink: false, linkRevoked: false, needsMigration: false }
  const liveLocation = locationResult.success ? locationResult.data : null

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div><Link href="/admin/jobs" className="text-sm font-bold text-brand-700 hover:text-brand-900">← All repair jobs</Link><p className="mt-5 text-sm font-semibold uppercase tracking-[0.18em] text-brand-700">Job card {job.job_card_number}</p><h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">{job.device_brand} {job.device_model || job.device_type}</h1><p className="mt-2 text-sm text-slate-600">Received {formatDateTime(job.received_at)} · Last updated {formatDateTime(job.updated_at)}</p></div><span className={`inline-flex self-start rounded-full px-3 py-1.5 text-sm font-bold ${getStatusColor(job.status)}`}>{getStatusLabel(job.status)}</span>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.35fr_.65fr]">
        <div className="space-y-6">
          <JobWorkspace jobId={job.id} status={job.status} diagnosis={job.diagnosis} estimatedCost={job.estimated_cost} finalCost={job.final_cost} notes={job.notes} />
          <PartsPanel jobId={job.id} status={job.status} fitted={fitted} stock={stock} />
          {/*
            Dispatch sits under the parts panel rather than in the aside: choosing who
            takes a job is a decision, and the aside is reference material.
          */}
          <DispatchPanel jobId={job.id} currentUnitName={job.technician?.full_name ?? null} initialLocation={jobLocation} />
          <LiveSharePanel jobId={job.id} initial={liveLocation} />
          <StaffVoicePanel
            customerName={job.customer?.full_name ?? null}
            customerPhone={job.customer?.phone ?? null}
            jobCardNumber={job.job_card_number}
          />
          {/*
            Customer chat last in the main column: it is a running conversation, read
            top-to-bottom, and belongs below the operational panels rather than in the
            reference aside.
          */}
          <CustomerChatPanel
            jobId={job.id}
            customerName={job.customer?.full_name ?? null}
            customerPhone={job.customer?.phone ?? null}
            initialMessages={thread.messages}
            initialHasLiveLink={thread.hasLiveLink}
            initialLinkRevoked={thread.linkRevoked}
            needsMigration={thread.needsMigration === true}
          />
        </div>
        <aside className="space-y-6"><section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">Device intake</h2><dl className="mt-5 space-y-4 text-sm"><div><dt className="text-slate-500">Device</dt><dd className="mt-1 font-semibold text-slate-950">{job.device_type} · {job.device_brand} {job.device_model || ''}</dd></div><div><dt className="text-slate-500">Serial / tag</dt><dd className="mt-1 font-mono text-slate-800">{job.serial_number || 'Not recorded'}</dd></div><div><dt className="text-slate-500">Reported fault</dt><dd className="mt-1 whitespace-pre-wrap leading-6 text-slate-800">{job.reported_fault}</dd></div><div><dt className="text-slate-500">Assigned technician</dt><dd className="mt-1 font-semibold text-slate-800">{job.technician?.full_name || 'Unassigned'}</dd></div></dl></section><section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">Customer</h2>{job.customer ? <div className="mt-5 space-y-2 text-sm"><p className="font-bold text-slate-950">{job.customer.full_name}</p>{job.customer.phone && <a href={`tel:${job.customer.phone}`} className="block font-semibold text-brand-700 hover:text-brand-900">{job.customer.phone}</a>}{job.customer.email && <a href={`mailto:${job.customer.email}`} className="block text-slate-700 hover:text-brand-700">{job.customer.email}</a>}{job.customer.address && <p className="pt-2 leading-6 text-slate-600">{job.customer.address}</p>}</div> : <p className="mt-5 text-sm text-slate-500">Customer details are unavailable.</p>}</section><section className="rounded-2xl border border-slate-200 bg-slate-950 p-6 text-white"><p className="text-xs font-bold uppercase tracking-[0.16em] text-slate-400">Financial snapshot</p><div className="mt-4 grid grid-cols-2 gap-4"><div><p className="text-xs text-slate-400">Estimate</p><p className="mt-1 text-lg font-black">{job.estimated_cost === null ? '—' : formatCurrency(job.estimated_cost)}</p></div><div><p className="text-xs text-slate-400">Final cost</p><p className="mt-1 text-lg font-black">{job.final_cost === null ? '—' : formatCurrency(job.final_cost)}</p></div></div>{partsRevenue > 0 ? <div className="mt-4 border-t border-white/10 pt-3"><p className="text-xs text-slate-400">Parts fitted</p><p className="mt-1 text-sm font-bold">{formatCurrency(partsRevenue)}</p>{/* Flagged when the final cost does not cover the parts, which usually means the final cost has not been updated since fitting them. */}{job.final_cost !== null && job.final_cost < partsRevenue ? <p className="mt-1 text-[11px] leading-4 text-amber-300">Final cost is below the parts total — check it before invoicing.</p> : null}</div> : null}</section></aside>
      </div>
    </div>
  )
}
