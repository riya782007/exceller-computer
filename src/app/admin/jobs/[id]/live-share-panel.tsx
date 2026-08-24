'use client'

import { useLiveShare } from '@/lib/geo/use-live-share'
import { osmEmbedUrl, osmPinUrl, pingAgeLabel } from '@/lib/geo/live-map'
import { IconAlert, IconTarget } from '@/components/admin/icons'
import type { StaffLiveLocation } from '@/lib/actions/live-location'

interface LiveSharePanelProps {
  jobId: string
  initial: StaffLiveLocation | null
}

export function LiveSharePanel({ jobId, initial }: LiveSharePanelProps) {
  const share = useLiveShare(jobId)

  if (initial?.needsMigration) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <p className="text-xs leading-5 text-amber-900">
            Live GPS is not installed yet. Run{' '}
            <span className="font-mono">supabase/migrations/20240101000024_live_location.sql</span> in the Supabase SQL
            editor.
          </p>
        </div>
      </section>
    )
  }

  const sharing = share.status === 'sharing' || share.status === 'starting' || initial?.sharing === true
  const ping = initial?.lastPing
  const showMap = Boolean(ping) && (sharing || share.status === 'idle')

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-start gap-2.5">
        <IconTarget className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-slate-900">Share live location</h2>
          <p className="mt-0.5 text-xs leading-5 text-slate-500">
            Opt-in, on this phone, for this job. The customer sees a pin on their tracking page until you stop, or 25
            minutes pass without a ping. We never share a technician’s personal number.
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {share.status === 'sharing' || share.status === 'starting' ? (
          <button
            type="button"
            onClick={share.stop}
            className="rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-rose-700"
          >
            Stop sharing
          </button>
        ) : (
          <button
            type="button"
            onClick={share.start}
            className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
          >
            Share my location
          </button>
        )}
      </div>

      {share.message ? <p className="mt-3 text-xs leading-5 text-slate-600">{share.message}</p> : null}
      {share.lastPingAt ? (
        <p className="mt-1 text-[11px] text-slate-400">Last ping {pingAgeLabel(share.lastPingAt)}</p>
      ) : ping ? (
        <p className="mt-1 text-[11px] text-slate-400">Last ping {pingAgeLabel(ping.recordedAt)}</p>
      ) : null}

      {showMap && ping ? (
        <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
          <iframe
            title="Last shared location"
            src={osmEmbedUrl({ latitude: ping.latitude, longitude: ping.longitude })}
            className="h-48 w-full border-0"
            loading="lazy"
          />
          <a
            href={osmPinUrl({ latitude: ping.latitude, longitude: ping.longitude })}
            target="_blank"
            rel="noopener noreferrer"
            className="block bg-slate-50 px-3 py-2 text-center text-[11px] font-semibold text-slate-600 hover:text-slate-900"
          >
            Open the pin
          </a>
        </div>
      ) : null}
    </section>
  )
}
