import type { ReactElement } from 'react'
import { formatDistance, isPreciseEnoughToDispatch, type GeoSource } from '@/lib/geo/distance'
import { directionsUrl, directionsUrlForAddress } from '@/lib/geo/navigation'
import { telHref } from '@/lib/utils/phone'
import { formatSlotRange } from '@/lib/booking/slots'
import { IconPhone, IconTarget } from '@/components/admin/icons'
import { NoticeBanner, Panel, PanelBody, PanelHeader, StatusPill } from '@/components/admin/ui'

/**
 * Today's doorstep runs, furthest first.
 *
 * The order is the point. The furthest visit is what decides whether a run is worth
 * making at all — a technician sent to Najafgarh and back for a ₹600 job costs the shop
 * more than it earns, and until now there was no number on any screen that would have
 * said so before somebody set off.
 *
 * Sorting nearest-first would have buried exactly the visit that needs a decision.
 */

export interface FieldVisit {
  bookingId: string
  reference: string
  name: string
  phone: string
  mode: 'walk_in' | 'pickup_drop' | 'on_site'
  addressLine: string | null
  locality: string | null
  pincode: string | null
  latitude: number | null
  longitude: number | null
  geoSource: GeoSource | null
  distanceKm: number | null
  slotStart: string
  slotEnd: string
}

export interface FieldRunsProps {
  visits: FieldVisit[]
  /** True when migration 00019 has not been run, so the panel can name the file. */
  needsMigration?: boolean
}

export function FieldRuns({ visits, needsMigration = false }: FieldRunsProps): ReactElement | null {
  if (needsMigration) {
    return (
      <Panel className="mt-6">
        <PanelBody>
          <NoticeBanner tone="warning" title="Distances are not installed yet">
            Run <span className="font-mono">supabase/migrations/20240101000019_geolocation.sql</span> in the Supabase SQL
            editor. Bookings still work without it — they simply carry no distance and no navigation link.
          </NoticeBanner>
        </PanelBody>
      </Panel>
    )
  }

  // Nothing on the road today is a normal, quiet day. An empty panel would be noise.
  if (visits.length === 0) return null

  const furthest = visits[0]?.distanceKm ?? null
  const totalKm = visits.reduce((sum, visit) => sum + (visit.distanceKm ?? 0), 0)

  return (
    <Panel className="mt-6">
      <PanelHeader
        icon={IconTarget}
        title="On the road today"
        hint="Furthest first — that is the visit that decides whether the run is worth making."
        action={
          furthest !== null ? (
            <span className="text-[11px] font-bold text-slate-500">
              {visits.length} stop{visits.length === 1 ? '' : 's'} · furthest {formatDistance(furthest)}
            </span>
          ) : null
        }
      />
      <PanelBody className="p-0">
        <ul className="divide-y divide-slate-100">
          {visits.map((visit) => {
            const hasCoordinates = visit.latitude !== null && visit.longitude !== null
            const precise = isPreciseEnoughToDispatch(visit.geoSource, null)
            const navigationHref = hasCoordinates
              ? directionsUrl({ latitude: visit.latitude as number, longitude: visit.longitude as number })
              : visit.addressLine
                ? directionsUrlForAddress([visit.addressLine, visit.locality, visit.pincode, 'Delhi'])
                : null

            return (
              <li key={visit.bookingId} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-bold text-slate-900">{visit.name}</span>
                    <StatusPill tone={visit.mode === 'on_site' ? 'violet' : 'brand'}>
                      {visit.mode === 'on_site' ? 'On site' : 'Pickup'}
                    </StatusPill>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {formatSlotRange(visit.slotStart, visit.slotEnd)}
                    </span>
                  </div>

                  <p className="mt-1 text-xs leading-5 text-slate-500">
                    {[visit.addressLine, visit.locality, visit.pincode].filter(Boolean).join(', ') || 'No address given'}
                  </p>

                  <div className="mt-1 flex flex-wrap items-center gap-2.5">
                    <span className="text-[11px] font-bold text-slate-700">
                      {formatDistance(visit.distanceKm)} <span className="font-medium text-slate-400">straight line</span>
                    </span>
                    {/*
                      An approximate pin says so here too. A technician who knows the
                      location is a pincode guess will ring before setting off; one who
                      sees a bare distance will not.
                    */}
                    {!precise ? (
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                        Approximate — ring first
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <a
                    href={telHref(visit.phone) ?? '#'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
                  >
                    <IconPhone className="h-3.5 w-3.5" />
                    Call
                  </a>
                  {navigationHref ? (
                    <a
                      href={navigationHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-slate-700"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.6}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      >
                        <path d="m3 11 18-8-8 18-2-8-8-2Z" />
                      </svg>
                      Navigate
                    </a>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>

        {/*
          Round trip, not one way. A run is out and back, and the number that matters
          when deciding whether to send someone is the whole journey.
        */}
        <p className="border-t border-slate-100 bg-slate-50 px-5 py-2.5 text-[11px] text-slate-500">
          Roughly {formatDistance(Math.round(totalKm * 2 * 1.4 * 10) / 10)} of driving if every stop is made and returned
          from, allowing for city roads. Straight-line distances understate a real journey.
        </p>
      </PanelBody>
    </Panel>
  )
}
