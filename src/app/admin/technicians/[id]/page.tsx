import type { Metadata } from 'next'
import type { ReactElement } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { adminConsoleReader } from '@/lib/supabase/console'
import { skillLabels } from '@/lib/catalog/skills'
import { formatDistance } from '@/lib/geo/distance'
import { formatCurrency, formatDate } from '@/lib/utils'
import { telHref } from '@/lib/utils/phone'
import { getStatusLabel } from '@/lib/utils/job-status'
import { IconArrowRight, IconPhone, IconTechnician, IconWrench } from '@/components/admin/icons'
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
import type { JobStatus } from '@/types'
import { DutyToggle } from '../duty-toggle'
import { UnitForm, type UnitFormValues } from '../unit-form'

export const metadata: Metadata = { title: 'Team member' }
export const dynamic = 'force-dynamic'

/**
 * A single field unit: their setup, their current workload, and their record.
 *
 * The second of the two dead links. The edit form is on the same page as the job list on
 * purpose — the reason to open this screen is usually "why is this person not getting
 * work?", and the answer is almost always something on the form (off duty, no base
 * pincode, a missing skill) sitting right next to the empty job list that proves it.
 */
export default async function UnitPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactElement> {
  const { id } = await params

  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="this team member" />
  const supabase = result.reader.supabase

  const { data: unit, error } = await supabase
    .from('profiles')
    .select(
      'id, full_name, phone, email, role, is_active, unit_kind, base_pincode, base_latitude, base_longitude, service_radius_km, skills, handles_on_site, handles_pickup, max_open_jobs, commission_percent, on_duty, created_at'
    )
    .eq('id', id)
    .maybeSingle()

  // 42703 = column does not exist, i.e. migration 00020 has not been run.
  if (error?.code === '42703') {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Deliver the work" title="Team member" description="Dispatch setup and workload." />
        <NoticeBanner tone="warning" title="Dispatch is not installed yet">
          Run <span className="font-mono">supabase/migrations/20240101000020_field_units.sql</span> in the Supabase SQL
          editor, then reload this page.
        </NoticeBanner>
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Deliver the work" title="Team member" description="Dispatch setup and workload." />
        <NoticeBanner tone="danger" title="Could not load them">
          {error.message}
        </NoticeBanner>
      </div>
    )
  }

  if (!unit) notFound()

  // A customer id in this URL must not render a dispatch editor.
  if (unit.unit_kind === null && unit.role !== 'technician') notFound()

  const { data: jobRows } = await supabase
    .from('repair_jobs')
    .select('id, job_card_number, device_brand, device_model, status, final_cost, estimated_cost, distance_km, received_at')
    .eq('technician_id', id)
    .order('received_at', { ascending: false })
    .limit(50)

  const jobs = jobRows ?? []
  const open = jobs.filter((job) => job.status !== 'delivered' && job.status !== 'cancelled')
  const delivered = jobs.filter((job) => job.status === 'delivered')

  /*
   * Only counted where a final cost was actually recorded, and the count of missing
   * ones is shown separately. Summing estimates as though they were revenue would put a
   * number on this page that nobody could reconcile against the invoices.
   */
  const revenue = delivered.reduce((sum, job) => sum + (job.final_cost ?? 0), 0)
  const missingFinalCost = delivered.filter((job) => job.final_cost === null).length

  const initial: UnitFormValues = {
    fullName: unit.full_name,
    kind: unit.unit_kind === 'partner' ? 'partner' : 'in_house',
    phone: unit.phone ?? '',
    email: unit.email ?? '',
    basePincode: unit.base_pincode ?? '',
    serviceRadiusKm: String(unit.service_radius_km ?? 8),
    skills: unit.skills ?? [],
    handlesOnSite: unit.handles_on_site ?? true,
    handlesPickup: unit.handles_pickup ?? true,
    maxOpenJobs: String(unit.max_open_jobs ?? 5),
    commissionPercent: unit.commission_percent === null ? '' : String(unit.commission_percent),
    isActive: unit.is_active,
  }

  const atCapacity = open.length >= (unit.max_open_jobs ?? 5)

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Deliver the work"
        title={unit.full_name}
        description={
          unit.unit_kind === 'partner'
            ? 'A partner shop. Jobs sent here earn you the margin after their commission.'
            : 'An in-house technician. Their work is your revenue.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {unit.phone ? (
              <a
                href={telHref(unit.phone) ?? '#'}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
              >
                <IconPhone className="h-3.5 w-3.5" />
                {unit.phone}
              </a>
            ) : null}
            <Link
              href="/admin/technicians"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
            >
              Back to the team
            </Link>
          </div>
        }
      />

      {!unit.is_active && open.length > 0 ? (
        <NoticeBanner tone="danger" title="Inactive, but still holding open work">
          {open.length} job{open.length === 1 ? '' : 's'} {open.length === 1 ? 'is' : 'are'} still assigned to them.
          Reassign {open.length === 1 ? 'it' : 'them'} to somebody active, or that work has nobody looking after it.
        </NoticeBanner>
      ) : null}

      {unit.is_active && unit.base_latitude === null ? (
        <NoticeBanner tone="warning" title="No base location, so they never rank first">
          Nearest matching measures from a base pincode. Without one they can still be assigned by hand, but they will
          always appear last — a distance measured from a place nobody works from would be worse than none at all. Add a
          base pincode below.
        </NoticeBanner>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          icon={IconWrench}
          tone={atCapacity ? 'amber' : 'brand'}
          label="Open jobs"
          value={open.length}
          meaning={
            atCapacity
              ? `At their comfortable limit of ${unit.max_open_jobs}. More needs a decision.`
              : `Room for ${(unit.max_open_jobs ?? 5) - open.length} more.`
          }
        />
        <MetricCard
          icon={IconTechnician}
          tone="emerald"
          label="Delivered"
          value={delivered.length}
          meaning="Jobs they have completed and handed over."
        />
        <MetricCard
          icon={IconTechnician}
          tone="slate"
          label="Recorded revenue"
          value={formatCurrency(revenue)}
          meaning={
            missingFinalCost > 0
              ? `${missingFinalCost} delivered job${missingFinalCost === 1 ? '' : 's'} had no final cost recorded, so this is understated.`
              : 'Final cost of every job they delivered.'
          }
        />
        <MetricCard
          icon={IconTechnician}
          tone={unit.on_duty ? 'emerald' : 'slate'}
          label="Coverage"
          value={`${unit.service_radius_km} km`}
          meaning={
            unit.base_pincode
              ? `From ${unit.base_pincode}${
                  unit.base_latitude !== null ? '' : ' — not resolvable to coordinates'
                }.`
              : 'No base set, so this radius is not used.'
          }
        />
      </section>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <span className="text-xs font-bold text-slate-700">Available today</span>
        <DutyToggle unitId={unit.id} onDuty={unit.on_duty} disabled={!unit.is_active} />
        {!unit.is_active ? (
          <span className="text-[11px] text-slate-400">Inactive units cannot be put on duty.</span>
        ) : null}
        {unit.skills.length > 0 ? (
          <span className="ml-auto text-[11px] text-slate-500">{skillLabels(unit.skills).join(' · ')}</span>
        ) : (
          <span className="ml-auto text-[11px] font-semibold text-amber-700">No skills listed</span>
        )}
      </div>

      <Panel>
        <PanelHeader
          icon={IconWrench}
          title="Their jobs"
          hint="Open work first. The last 50, newest first."
          action={
            open.length > 0 ? (
              <span className="text-[11px] font-bold text-slate-500">{open.length} open</span>
            ) : null
          }
        />
        {jobs.length === 0 ? (
          <PanelBody>
            <EmptyState
              icon={IconWrench}
              title="No jobs yet"
              description={
                unit.on_duty && unit.base_latitude !== null
                  ? 'Nothing has been assigned to them. Open a job card and use the dispatch panel to send one.'
                  : 'Nothing has been assigned yet — and with the warnings above they will not be suggested automatically.'
              }
            />
          </PanelBody>
        ) : (
          <ul className="divide-y divide-slate-100">
            {[...open, ...delivered.slice(0, 20)].map((job) => (
              <li key={job.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-bold text-slate-500">{job.job_card_number}</span>
                    <StatusPill tone={statusTone(job.status)}>{getStatusLabel(job.status)}</StatusPill>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {job.device_brand} {job.device_model ?? ''}
                    {job.distance_km !== null ? (
                      <span className="text-slate-400"> · {formatDistance(job.distance_km)} out</span>
                    ) : null}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-[11px] text-slate-400">{formatDate(job.received_at)}</span>
                  <Link
                    href={`/admin/jobs/${job.id}`}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-700 transition hover:text-brand-900"
                  >
                    Open
                    <IconArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel>
        <PanelHeader
          icon={IconTechnician}
          title="Dispatch setup"
          hint="What they cover, how far they travel and how much work they can hold."
        />
        <PanelBody>
          <UnitForm unitId={unit.id} initial={initial} openJobs={open.length} />
        </PanelBody>
      </Panel>
    </div>
  )
}

function statusTone(status: JobStatus) {
  if (status === 'delivered') return 'success' as const
  if (status === 'cancelled') return 'neutral' as const
  if (status === 'ready') return 'brand' as const
  if (status === 'in_repair') return 'violet' as const
  return 'warning' as const
}
