import type { ReactElement } from 'react'
import { describeAccuracy, formatDistance, isPreciseEnoughToDispatch, type GeoSource } from '@/lib/geo/distance'
import { directionsUrl, directionsUrlForAddress } from '@/lib/geo/navigation'

/**
 * A customer's location as the workshop needs to read it: address, distance, how much
 * to trust it, and one tap to drive there.
 *
 * The trust part is not decoration. A device fix is good to tens of metres; a pincode
 * centroid is a guess covering square kilometres. Both are two numbers in the same
 * columns, so a screen that prints "4.2 km" without qualification invites a technician
 * to set off for a point that could be three kilometres from the customer. Approximate
 * locations are labelled as approximate, every time.
 */

export interface LocationLineProps {
  addressLine: string | null
  locality: string | null
  pincode: string | null
  latitude: number | null
  longitude: number | null
  geoSource: GeoSource | null
  geoAccuracyMetres: number | null
  distanceKm: number | null
  /** Hide the navigation link where it makes no sense, e.g. a walk-in. */
  showNavigation?: boolean
}

export function LocationLine({
  addressLine,
  locality,
  pincode,
  latitude,
  longitude,
  geoSource,
  geoAccuracyMetres,
  distanceKm,
  showNavigation = true,
}: LocationLineProps): ReactElement | null {
  const address = [addressLine, locality, pincode].filter(Boolean).join(', ')
  if (!address && latitude === null) return null

  const hasCoordinates = latitude !== null && longitude !== null
  const precise = isPreciseEnoughToDispatch(geoSource, geoAccuracyMetres)

  /*
   * Coordinates beat the typed address for navigation: a street name handed to Google
   * can resolve to the wrong end of a two-kilometre road, whereas a lat/long lands where
   * the customer actually stood. Falls back to the address only when there is no fix.
   */
  const navigationHref = hasCoordinates
    ? directionsUrl({ latitude, longitude })
    : address
      ? directionsUrlForAddress([addressLine, locality, pincode, 'Delhi'])
      : null

  return (
    <div className="mt-1.5">
      {address ? <p className="text-xs leading-5 text-slate-500">{address}</p> : null}

      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {distanceKm !== null ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              className="h-3 w-3 text-slate-400"
              aria-hidden="true"
            >
              <path d="M12 21s-6.5-5.4-6.5-10a6.5 6.5 0 1 1 13 0c0 4.6-6.5 10-6.5 10Z" />
              <circle cx="12" cy="11" r="2.2" />
            </svg>
            {formatDistance(distanceKm)}
            <span className="font-medium text-slate-400">straight line</span>
          </span>
        ) : null}

        {/* Amber, not grey. An unverified pin is a thing to act on, not a footnote. */}
        <span
          className={`text-[10px] font-semibold uppercase tracking-wide ${
            precise ? 'text-emerald-700' : 'text-amber-700'
          }`}
        >
          {describeAccuracy(geoSource, geoAccuracyMetres)}
        </span>
      </div>

      {showNavigation && navigationHref ? (
        <a
          href={navigationHref}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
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
          {/* Opens the technician's real Google Maps app. No API key, no bill. */}
          Navigate
          {!precise ? <span className="font-medium text-amber-700">· ring first</span> : null}
        </a>
      ) : null}
    </div>
  )
}
