'use client'

import { cn } from '@/lib/utils'
import type { DeviceLocation, LocationStatus } from '@/lib/geo/use-device-location'

/**
 * The "share my exact location" control on the booking form.
 *
 * Two things are being balanced. A precise pin is worth real money — a technician who
 * finds the door first time instead of ringing from the wrong lane saves fifteen
 * minutes on every doorstep job. But a permission prompt is also the single easiest
 * place to lose a booking, because a browser dialog appearing unexplained reads as the
 * site doing something to you.
 *
 * So: the reason comes first, in the customer's terms, and nothing is ever requested
 * until they tap. Declining is presented as a normal choice with no consequence,
 * because it genuinely has none — the typed address still works.
 */

interface LocationShareProps {
  location: DeviceLocation | null
  status: LocationStatus
  message: string | null
  onRequest: () => void
  onClear: () => void
  /** Distance from the workshop once known, already formatted. */
  distanceLabel?: string | null
}

export function LocationShare({
  location,
  status,
  message,
  onRequest,
  onClear,
  distanceLabel,
}: LocationShareProps) {
  const shared = status === 'granted' && location !== null

  return (
    <div
      className={cn(
        'mt-4 rounded-xl border p-4 transition-colors',
        shared ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 gap-3">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={cn('mt-0.5 h-[18px] w-[18px] shrink-0', shared ? 'text-emerald-600' : 'text-slate-400')}
          >
            <path d="M12 21s-6.5-5.4-6.5-10a6.5 6.5 0 1 1 13 0c0 4.6-6.5 10-6.5 10Z" />
            <circle cx="12" cy="11" r="2.4" />
          </svg>

          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-900">
              {shared ? 'Exact location shared' : 'Help the technician find you first time'}
            </p>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              {shared ? (
                <>
                  {message}
                  {distanceLabel ? (
                    <span className="mt-1 block font-semibold text-slate-700">
                      About {distanceLabel} from our workshop.
                    </span>
                  ) : null}
                </>
              ) : (
                // Concrete and honest about what it is used for. "To improve your
                // experience" is the wording that gets prompts denied.
                <>
                  House numbers around Dwarka are hard to find. Sharing your location means the technician arrives at
                  your door instead of ringing from the wrong lane. It is only used for this visit.
                </>
              )}
            </p>

            {/* A refusal or a failure is acknowledged, then dropped. */}
            {!shared && message ? (
              <p className="mt-2 text-xs font-semibold text-slate-500">{message}</p>
            ) : null}
          </div>
        </div>

        <div className="shrink-0">
          {shared ? (
            <button
              type="button"
              onClick={onClear}
              className="rounded-lg px-3 py-2 text-xs font-bold text-slate-500 transition hover:bg-white hover:text-slate-900"
            >
              Remove
            </button>
          ) : (
            <button
              type="button"
              onClick={onRequest}
              disabled={status === 'requesting'}
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {status === 'requesting'
                ? 'Locating…'
                : status === 'denied' || status === 'unavailable'
                  ? 'Try again'
                  : 'Share my location'}
            </button>
          )}
        </div>
      </div>

      {!shared ? (
        <p className="mt-3 text-[11px] leading-4 text-slate-400">
          Optional. Skipping this changes nothing — we will use the address you typed above.
        </p>
      ) : null}
    </div>
  )
}
