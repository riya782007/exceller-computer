import type { ReactElement } from 'react'
import Link from 'next/link'
import { formatDistance } from '@/lib/geo/distance'
import { IconArrowRight, IconChat, IconTarget, IconTechnician, IconWrench } from '@/components/admin/icons'
import { Panel, PanelBody, PanelHeader, StatusPill, type PillTone } from '@/components/admin/ui'
import type { IconProps } from '@/components/admin/icons'

/**
 * The one panel that answers "what needs a person right now?".
 *
 * Five phases of work — parts costing, live alerts, distances, dispatch and customer
 * chat — went into the platform without a single line of it reaching the screen the
 * owner actually opens every morning. A capability nobody can see is a capability
 * nobody uses.
 *
 * Deliberately not more counters. This dashboard already has plenty, and another row of
 * numbers is another thing to scan past. These are only the states that cost money when
 * missed, each with somewhere to go, and each row disappears entirely when it is at
 * zero — a quiet morning shows a quiet panel rather than a wall of reassuring noughts.
 */

export interface OpsSignals {
  /** Customer messages nobody has answered. A person is waiting. */
  unansweredMessages: number
  /** Open jobs with no technician. Work nobody owns. */
  unassignedJobs: number
  /** Dispatchable units marked available today. */
  onDutyUnits: number
  /** Active units in total, so "nobody on duty" can be told apart from "no team yet". */
  activeUnits: number
  /** Doorstep visits scheduled today. */
  fieldVisitsToday: number
  /** Furthest of today's visits, straight-line km. Decides whether a run is worth making. */
  furthestVisitKm: number | null
  /** True when a migration behind one of these is not applied, so we do not imply zero. */
  partiallyUnavailable: boolean
}

interface Signal {
  key: string
  icon: (props: IconProps) => ReactElement
  tone: PillTone
  pill: string
  title: string
  /** Why it matters, in the owner's terms. */
  meaning: string
  href: string
  cta: string
}

export function WaitingOnYou({ signals }: { signals: OpsSignals }): ReactElement {
  const rows: Signal[] = []

  /*
   * Order is priority, not category. A customer who typed a question is the only one of
   * these with a human actually waiting at the other end, so it goes first — and an
   * unanswered message becomes the phone call this whole feature exists to prevent.
   */
  if (signals.unansweredMessages > 0) {
    rows.push({
      key: 'messages',
      icon: IconChat,
      tone: 'danger',
      pill: 'Someone is waiting',
      title: `${signals.unansweredMessages} customer message${signals.unansweredMessages === 1 ? '' : 's'} unanswered`,
      meaning:
        'They asked through their tracking link rather than phoning. Answer it there and it stays out of your call queue.',
      href: '/admin/jobs',
      cta: 'Open jobs',
    })
  }

  /*
   * Only shown when there is a team to be on duty. Zero active units is a setup task,
   * not a daily operational failure, and conflating the two would nag the owner every
   * morning about something they have not started yet.
   */
  if (signals.activeUnits > 0 && signals.onDutyUnits === 0) {
    rows.push({
      key: 'nobody-on-duty',
      icon: IconTechnician,
      tone: 'warning',
      pill: 'Blocks dispatch',
      title: 'Nobody is on duty today',
      meaning:
        'No pickup or on-site job can be assigned while the whole bench is off duty. If someone is in, switch them on.',
      href: '/admin/technicians',
      cta: 'Team & dispatch',
    })
  }

  if (signals.unassignedJobs > 0) {
    rows.push({
      key: 'unassigned',
      icon: IconWrench,
      tone: 'warning',
      pill: 'Nobody owns it',
      title: `${signals.unassignedJobs} open job${signals.unassignedJobs === 1 ? '' : 's'} with no technician`,
      meaning:
        'An unassigned job is one nobody is accountable for. Open the job card and the dispatch panel will rank who is nearest and free.',
      href: '/admin/jobs',
      cta: 'Assign work',
    })
  }

  if (signals.fieldVisitsToday > 0) {
    rows.push({
      key: 'field-runs',
      icon: IconTarget,
      tone: 'brand',
      pill: 'On the road',
      title: `${signals.fieldVisitsToday} doorstep visit${signals.fieldVisitsToday === 1 ? '' : 's'} today`,
      meaning:
        signals.furthestVisitKm !== null
          ? `Furthest is ${formatDistance(signals.furthestVisitKm)} out. That is the one that decides whether the run pays for itself.`
          : 'No distances recorded yet, so these cannot be sequenced into a sensible route.',
      href: '/admin/bookings',
      cta: 'Plan the route',
    })
  }

  return (
    <Panel className="mt-6">
      <PanelHeader
        icon={IconTarget}
        title="Waiting on you"
        hint="Only the things that cost money if they sit. Empty is good."
        action={
          rows.length > 0 ? (
            <span className="text-[11px] font-bold text-slate-500">
              {rows.length} thing{rows.length === 1 ? '' : 's'} to deal with
            </span>
          ) : null
        }
      />

      {rows.length === 0 ? (
        <PanelBody>
          <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3.5">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
            <p className="text-xs leading-5 text-emerald-900">
              <span className="font-bold">Nothing is waiting.</span> Every customer message is answered, every open job
              has a technician, and there is nobody stuck on the road.
              {signals.partiallyUnavailable
                ? ' One check could not run because its migration has not been applied yet — see the runbook.'
                : ''}
            </p>
          </div>
        </PanelBody>
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((row) => {
            const Icon = row.icon
            return (
              <li key={row.key} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div className="flex min-w-0 flex-1 gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                    <Icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[13px] font-bold text-slate-900">{row.title}</p>
                      <StatusPill tone={row.tone}>{row.pill}</StatusPill>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-slate-500">{row.meaning}</p>
                  </div>
                </div>
                <Link
                  href={row.href}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white transition hover:bg-slate-700"
                >
                  {row.cta}
                  <IconArrowRight className="h-3 w-3" />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}
