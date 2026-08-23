'use client'

import { useCallback, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatDistance, describeAccuracy } from '@/lib/geo/distance'
import { directionsUrl, directionsUrlForAddress } from '@/lib/geo/navigation'
import { skillLabels, SKILL_OPTIONS } from '@/lib/catalog/skills'
import {
  assignJobToUnit,
  getUnitMatchesForJob,
  type JobLocation,
  type UnitMatch,
} from '@/lib/actions/field-units'
import { IconAlert, IconCheck, IconTechnician } from '@/components/admin/icons'

/**
 * Who to send, and why.
 *
 * The list is not filtered down to perfect matches. Every candidate is shown with the
 * reason it is or is not suitable, because a filtered list is empty on a busy Saturday
 * while three technicians sit two kilometres away slightly over their soft job cap —
 * and "nobody available" is a worse answer than "these three, here is the compromise".
 *
 * Nothing is ever auto-assigned. A ranking built from a straight-line distance and a
 * skill checkbox is a good suggestion and a bad decision-maker; the owner knows which
 * technician is already halfway to Janakpuri and the database does not.
 */

interface DispatchPanelProps {
  jobId: string
  currentUnitName: string | null
  /** Server-rendered so the panel is useful before any client fetch resolves. */
  initialLocation: JobLocation | null
}

export function DispatchPanel({ jobId, currentUnitName, initialLocation }: DispatchPanelProps) {
  const [matches, setMatches] = useState<UnitMatch[]>([])
  const [location, setLocation] = useState<JobLocation | null>(initialLocation)
  const [skill, setSkill] = useState('')
  const [loading, setLoading] = useState(true)
  const [needsMigration, setNeedsMigration] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; message: string } | null>(null)
  const [assigning, setAssigning] = useState<string | null>(null)
  /** Set when an assignment was refused for a reason the owner may override. */
  const [overridable, setOverridable] = useState<{ unitId: string; message: string } | null>(null)

  const load = useCallback(
    async (skillFilter: string) => {
      setLoading(true)
      setError(null)
      const result = await getUnitMatchesForJob(jobId, skillFilter || null)
      if (!result.success) {
        setError(result.error)
        setLoading(false)
        return
      }
      setMatches(result.data.matches)
      if (result.data.location) setLocation(result.data.location)
      setNeedsMigration(result.data.needsMigration === true)
      setLoading(false)
    },
    [jobId]
  )

  useEffect(() => {
    void load(skill)
  }, [load, skill])

  async function assign(unitId: string, force: boolean) {
    setAssigning(unitId)
    setNotice(null)
    setError(null)
    if (!force) setOverridable(null)

    const result = await assignJobToUnit({ jobId, unitId, force })
    setAssigning(null)

    if (!result.success) {
      /*
       * Off duty and at capacity are soft refusals. Offering the override inline, with
       * the reason still on screen, is the difference between the owner making an
       * informed exception and the owner editing somebody's job cap to get past a
       * wall — which loses the information permanently.
       */
      if (/off duty|jobs open/i.test(result.error)) {
        setOverridable({ unitId, message: result.error })
      } else {
        setError(result.error)
      }
      return
    }

    setNotice({
      tone: result.data.forced ? 'warning' : 'success',
      message: result.data.forced
        ? `Assigned to ${result.data.unitName} past their normal limit — now ${result.data.openJobs} of ${result.data.maxOpenJobs} open.`
        : `Assigned to ${result.data.unitName} — ${result.data.openJobs} of ${result.data.maxOpenJobs} open.`,
    })
    setOverridable(null)
    await load(skill)
  }

  const eligible = matches.filter((match) => match.eligible)
  const rest = matches.filter((match) => !match.eligible)

  const navigationHref =
    location && location.latitude !== null && location.longitude !== null
      ? directionsUrl({ latitude: location.latitude, longitude: location.longitude })
      : location?.address
        ? directionsUrlForAddress([location.address, 'Delhi'])
        : null

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-6 py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-slate-900">Who to send</h2>
          <p className="mt-0.5 text-xs leading-5 text-slate-500">
            {currentUnitName ? (
              <>
                Currently with <span className="font-bold text-slate-800">{currentUnitName}</span>. Assigning below
                moves the job.
              </>
            ) : (
              'Ranked by distance from the job, then by who has the lightest load.'
            )}
          </p>
        </div>

        <label className="shrink-0">
          <span className="sr-only">Filter by required skill</span>
          <select
            value={skill}
            onChange={(event) => setSkill(event.target.value)}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm focus:border-brand-500 focus:outline-none"
          >
            <option value="">Any skill</option>
            {SKILL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                Needs {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* ------------------------------------------------------- job location */}
      {location ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 bg-slate-50/60 px-6 py-3">
          {location.address ? (
            <span className="text-xs text-slate-600">{location.address}</span>
          ) : (
            <span className="text-xs font-semibold text-amber-700">
              No service address on this job — nobody can be ranked by distance.
            </span>
          )}
          {location.distanceKm !== null ? (
            <span className="text-[11px] font-bold text-slate-700">
              {formatDistance(location.distanceKm)} <span className="font-medium text-slate-400">from the shop</span>
            </span>
          ) : null}
          {location.latitude !== null ? (
            <span
              className={cn(
                'text-[10px] font-semibold uppercase tracking-wide',
                location.geoSource === 'device_gps' ? 'text-emerald-700' : 'text-amber-700'
              )}
            >
              {describeAccuracy(location.geoSource, null)}
            </span>
          ) : null}
          {navigationHref ? (
            <a
              href={navigationHref}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
            >
              Navigate
            </a>
          ) : null}
        </div>
      ) : null}

      <div className="px-6 py-5">
        {needsMigration ? (
          <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p className="text-xs leading-5 text-amber-900">
              Dispatch is not installed yet. Run{' '}
              <span className="font-mono">supabase/migrations/20240101000020_field_units.sql</span> in the Supabase SQL
              editor.
            </p>
          </div>
        ) : error ? (
          <div className="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <p className="text-xs leading-5 text-rose-900">{error}</p>
          </div>
        ) : loading ? (
          <p className="text-xs text-slate-500">Working out who is nearest…</p>
        ) : matches.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center">
            <IconTechnician className="mx-auto h-5 w-5 text-slate-300" />
            <p className="mt-2.5 text-xs font-bold text-slate-700">Nobody on the team yet</p>
            <p className="mt-1 text-[11px] leading-4 text-slate-500">
              Add your technicians under Team &amp; dispatch and they will be suggested here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {notice ? (
              <p
                className={cn(
                  'rounded-lg px-3 py-2 text-xs font-medium',
                  notice.tone === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'
                )}
              >
                {notice.message}
              </p>
            ) : null}

            {eligible.length > 0 ? (
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Best matches</p>
                <ul className="mt-2 space-y-2">
                  {eligible.map((match) => (
                    <UnitRow
                      key={match.unitId}
                      match={match}
                      busy={assigning === match.unitId}
                      overridable={overridable?.unitId === match.unitId ? overridable.message : null}
                      onAssign={(force) => void assign(match.unitId, force)}
                    />
                  ))}
                </ul>
              </div>
            ) : (
              <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <p className="text-xs leading-5 text-amber-900">
                  Nobody is a clean match for this job right now. Everyone is listed below with the reason — you can
                  still assign, and you will be told what you are overriding.
                </p>
              </div>
            )}

            {rest.length > 0 ? (
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                  {eligible.length > 0 ? 'Also on the team' : 'Everyone else'}
                </p>
                <ul className="mt-2 space-y-2">
                  {rest.map((match) => (
                    <UnitRow
                      key={match.unitId}
                      match={match}
                      busy={assigning === match.unitId}
                      overridable={overridable?.unitId === match.unitId ? overridable.message : null}
                      onAssign={(force) => void assign(match.unitId, force)}
                    />
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ one unit */

function UnitRow({
  match,
  busy,
  overridable,
  onAssign,
}: {
  match: UnitMatch
  busy: boolean
  overridable: string | null
  onAssign: (force: boolean) => void
}) {
  return (
    <li
      className={cn(
        'rounded-xl border p-3.5 transition',
        match.eligible ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50/60'
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('text-[13px] font-bold', match.eligible ? 'text-slate-900' : 'text-slate-600')}>
              {match.fullName}
            </span>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset',
                match.kind === 'partner'
                  ? 'bg-violet-50 text-violet-700 ring-violet-200'
                  : 'bg-brand-50 text-brand-700 ring-brand-200'
              )}
            >
              {match.kind === 'partner' ? 'Partner' : 'In-house'}
            </span>
            {/* Shown on the dispatch row because it changes what the job is worth. */}
            {match.kind === 'partner' && match.commissionPercent !== null ? (
              <span className="text-[11px] font-semibold text-slate-500">{match.commissionPercent}% commission</span>
            ) : null}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            {match.distanceKm !== null ? (
              <span className="font-bold text-slate-700">
                {formatDistance(match.distanceKm)}
                <span className="font-medium text-slate-400"> from the job</span>
              </span>
            ) : (
              <span className="font-semibold text-amber-700">Distance unknown</span>
            )}
            <span className={match.hasCapacity ? 'text-slate-500' : 'font-bold text-amber-700'}>
              {match.openJobs} of {match.maxOpenJobs} open
            </span>
            {match.basePincode ? <span className="text-slate-400">Based {match.basePincode}</span> : null}
          </div>

          {match.skills.length > 0 ? (
            <p className="mt-1 truncate text-[11px] text-slate-400">{skillLabels(match.skills).join(' · ')}</p>
          ) : null}

          {/* The single most useful reason, not a list of every failed check. */}
          {match.blocker ? (
            <p className="mt-1.5 text-[11px] font-bold text-amber-700">{match.blocker}</p>
          ) : null}
        </div>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => onAssign(false)}
            disabled={busy}
            className={cn(
              'rounded-lg px-3 py-1.5 text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-50',
              match.eligible
                ? 'bg-slate-900 text-white hover:bg-slate-700'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-white'
            )}
          >
            {busy ? 'Assigning…' : 'Assign'}
          </button>
        </div>
      </div>

      {/*
        The override. Only appears after a refusal, and repeats the reason next to the
        button so nobody clicks past a warning they have already stopped reading.
      */}
      {overridable ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
          <p className="text-[11px] leading-4 text-amber-900">{overridable}</p>
          <button
            type="button"
            onClick={() => onAssign(true)}
            disabled={busy}
            className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-amber-700 disabled:opacity-50"
          >
            <IconCheck className="h-3 w-3" />
            Assign anyway
          </button>
        </div>
      ) : null}
    </li>
  )
}
