import type { Metadata } from 'next'
import type { ReactElement } from 'react'
import Link from 'next/link'
import { getFieldUnitRoster } from '@/lib/actions/field-units'
import { skillLabels } from '@/lib/catalog/skills'
import { formatDistance } from '@/lib/geo/distance'
import { telHref } from '@/lib/utils/phone'
import { IconArrowRight, IconPhone, IconPlus, IconTechnician, IconWrench } from '@/components/admin/icons'
import {
  EmptyState,
  MetricCard,
  NoticeBanner,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  StatusPill,
} from '@/components/admin/ui'
import { DutyToggle } from './duty-toggle'

export const metadata: Metadata = { title: 'Team & dispatch' }
export const dynamic = 'force-dynamic'

/**
 * The dispatchable team.
 *
 * Replaces a page that listed names and nothing else, and whose two links both went
 * nowhere. The question this screen has to answer is not "who works here" — it is "who
 * can I send to the job in front of me", which needs location, availability and current
 * workload on the same row.
 */
export default async function TechniciansPage(): Promise<ReactElement> {
  const result = await getFieldUnitRoster()

  if (!result.success) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Deliver the work"
          title="Team & dispatch"
          description="Who can be sent out, where they work from, and how loaded they are right now."
        />
        <NoticeBanner tone="danger" title="Could not load your team">
          {result.error}
        </NoticeBanner>
      </div>
    )
  }

  const { units, needsMigration } = result.data

  const active = units.filter((unit) => unit.isActive)
  const onDuty = active.filter((unit) => unit.onDuty)
  const atCapacity = onDuty.filter((unit) => unit.openJobs >= unit.maxOpenJobs)
  const withoutBase = active.filter((unit) => unit.baseLatitude === null)
  const partners = active.filter((unit) => unit.kind === 'partner')
  const inactive = units.filter((unit) => !unit.isActive)

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Deliver the work"
        title="Team & dispatch"
        description="Who can be sent out, where they work from, and how loaded they are right now."
        actions={
          <Link
            href="/admin/technicians/new"
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
          >
            <IconPlus className="h-3.5 w-3.5" />
            Add to the team
          </Link>
        }
      />

      {needsMigration ? (
        <NoticeBanner tone="warning" title="Dispatch is not installed yet">
          Run <span className="font-mono">supabase/migrations/20240101000020_field_units.sql</span> in the Supabase SQL
          editor. Until then this page stays empty and jobs can still be assigned the old way.
        </NoticeBanner>
      ) : null}

      <section className="stagger grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          icon={IconTechnician}
          tone={onDuty.length === 0 ? 'rose' : 'emerald'}
          label="Available now"
          value={onDuty.length}
          meaning={
            onDuty.length === 0
              ? 'Nobody is on duty, so no job can be dispatched today.'
              : 'On duty and able to take work.'
          }
          note={active.length !== onDuty.length ? `${active.length - onDuty.length} off duty` : undefined}
        />
        <MetricCard
          icon={IconWrench}
          tone={atCapacity.length > 0 ? 'amber' : 'slate'}
          label="At capacity"
          value={atCapacity.length}
          meaning={
            atCapacity.length > 0
              ? 'Already carrying their comfortable load. Anything more needs a decision.'
              : 'Everyone has room for another job.'
          }
        />
        <MetricCard
          icon={IconTechnician}
          tone="brand"
          label="Partner shops"
          value={partners.length}
          meaning={
            partners.length > 0
              ? 'Outside vendors you can route overflow work to.'
              : 'Add a partner shop to route work you cannot take yourself.'
          }
        />
        <MetricCard
          icon={IconTechnician}
          tone={withoutBase.length > 0 ? 'amber' : 'slate'}
          label="No base location"
          value={withoutBase.length}
          meaning={
            withoutBase.length > 0
              ? 'These cannot be ranked by distance, so they always come last.'
              : 'Everyone can be matched by distance.'
          }
        />
      </section>

      <Panel>
        <PanelHeader
          icon={IconTechnician}
          title="The bench"
          hint="Busiest first. Duty can be switched here without opening anyone's record."
        />
        {active.length === 0 ? (
          <PanelBody>
            <EmptyState
              icon={IconTechnician}
              title={needsMigration ? 'Not installed yet' : 'Nobody on the team yet'}
              description={
                needsMigration
                  ? 'Run migration 00020 and your existing technicians will appear here automatically.'
                  : 'Add your technicians so jobs can be assigned by who is nearest and free, rather than from memory. A partner shop can go in here too.'
              }
              action={
                needsMigration ? undefined : (
                  <Link
                    href="/admin/technicians/new"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
                  >
                    <IconPlus className="h-3.5 w-3.5" />
                    Add the first
                  </Link>
                )
              }
            />
          </PanelBody>
        ) : (
          <ul className="divide-y divide-slate-100">
            {active.map((unit) => {
              const full = unit.openJobs >= unit.maxOpenJobs
              return (
                <li key={unit.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/admin/technicians/${unit.id}`}
                        className="text-[13px] font-bold text-slate-900 transition hover:text-brand-700"
                      >
                        {unit.fullName}
                      </Link>
                      <StatusPill tone={unit.kind === 'partner' ? 'violet' : 'brand'}>
                        {unit.kind === 'partner' ? 'Partner' : 'In-house'}
                      </StatusPill>
                      {unit.kind === 'partner' && unit.commissionPercent !== null ? (
                        <span className="text-[11px] font-semibold text-slate-500">
                          {unit.commissionPercent}% commission
                        </span>
                      ) : null}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                      <span className={cnLoad(full)}>
                        {unit.openJobs} of {unit.maxOpenJobs} jobs open
                      </span>
                      {unit.basePincode ? (
                        <span className="text-slate-500">
                          Based {unit.basePincode}
                          {unit.distanceFromShopKm !== null ? (
                            <span className="text-slate-400"> · {formatDistance(unit.distanceFromShopKm)} from shop</span>
                          ) : null}
                        </span>
                      ) : (
                        // Named rather than left blank: this is the reason they will
                        // never appear at the top of a dispatch list.
                        <span className="font-semibold text-amber-700">No base location — cannot be ranked by distance</span>
                      )}
                      <span className="text-slate-400">Travels {unit.serviceRadiusKm} km</span>
                      {unit.jobsDelivered > 0 ? (
                        <span className="text-slate-400">{unit.jobsDelivered} delivered</span>
                      ) : null}
                    </div>

                    {unit.skills.length > 0 ? (
                      <p className="mt-1.5 text-[11px] leading-4 text-slate-500">
                        {skillLabels(unit.skills).join(' · ')}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11px] font-semibold leading-4 text-amber-700">
                        No skills listed — they will not match a job that asks for one.
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <DutyToggle unitId={unit.id} onDuty={unit.onDuty} />
                    <div className="flex items-center gap-2">
                      {unit.phone ? (
                        <a
                          href={telHref(unit.phone) ?? '#'}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
                        >
                          <IconPhone className="h-3.5 w-3.5" />
                          Call
                        </a>
                      ) : null}
                      <Link
                        href={`/admin/technicians/${unit.id}`}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-slate-700"
                      >
                        Open
                        <IconArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      {/* Kept visible but out of the way — history matters, dispatch does not. */}
      {inactive.length > 0 ? (
        <Panel>
          <PanelHeader
            icon={IconTechnician}
            title="No longer working with you"
            hint="Kept so their finished jobs and invoices still make sense."
          />
          <ul className="divide-y divide-slate-100">
            {inactive.map((unit) => (
              <li key={unit.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0">
                  <Link
                    href={`/admin/technicians/${unit.id}`}
                    className="text-[13px] font-semibold text-slate-600 transition hover:text-brand-700"
                  >
                    {unit.fullName}
                  </Link>
                  <p className="text-[11px] text-slate-400">
                    {unit.jobsDelivered} delivered
                    {unit.openJobs > 0 ? ` · ${unit.openJobs} still open and assigned to them` : ''}
                  </p>
                </div>
                {unit.openJobs > 0 ? (
                  <StatusPill tone="warning">Reassign their open work</StatusPill>
                ) : (
                  <StatusPill tone="neutral">Inactive</StatusPill>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  )
}

/** Amber once somebody is at their comfortable limit, so the roster reads at a glance. */
function cnLoad(full: boolean): string {
  return full ? 'font-bold text-amber-700' : 'font-bold text-slate-700'
}
