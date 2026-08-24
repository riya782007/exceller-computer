'use client'

import { useEffect, useState } from 'react'
import { getTrackedLocation, requestTrackedCallback, type TrackedLocation } from '@/lib/actions/track'
import { osmEmbedUrl, osmPinUrl, pingAgeLabel } from '@/lib/geo/live-map'
import { BUSINESS, whatsappLink } from '@/lib/constants'

interface TrackLiveMapProps {
  token: string
  initial: TrackedLocation | null
  closed: boolean
}

export function TrackLiveMap({ token, initial, closed }: TrackLiveMapProps) {
  const [location, setLocation] = useState<TrackedLocation | null>(initial)

  useEffect(() => {
    if (closed) return

    async function refresh() {
      const next = await getTrackedLocation(token)
      if (next) setLocation(next)
    }

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 15_000)

    return () => {
      clearInterval(timer)
    }
  }, [token, closed])

  if (closed) return null

  if (!location?.sharing) return null

  const point = { latitude: location.latitude, longitude: location.longitude }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-sm font-bold text-slate-900">Technician on the way</h2>
      <p className="mt-1 text-xs leading-5 text-slate-500">
        Live location from their phone, updated {pingAgeLabel(location.recordedAt)}.
        {location.accuracyMetres !== null && location.accuracyMetres > 0
          ? ` Accurate to about ${location.accuracyMetres} m.`
          : ''}
      </p>
      <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
        <iframe title="Technician location" src={osmEmbedUrl(point)} className="h-56 w-full border-0" loading="lazy" />
        <a
          href={osmPinUrl(point)}
          target="_blank"
          rel="noopener noreferrer"
          className="block bg-slate-50 px-3 py-2 text-center text-[11px] font-semibold text-slate-600 hover:text-slate-900"
        >
          Open a larger map
        </a>
      </div>
    </section>
  )
}

interface TrackVoiceProps {
  token: string
  jobCardNumber: string
  closed: boolean
}

export function TrackVoice({ token, jobCardNumber, closed }: TrackVoiceProps) {
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)

  async function requestCall() {
    if (status === 'sending') return
    setStatus('sending')
    setMessage(null)
    const result = await requestTrackedCallback(token)
    if (!result.ok) {
      setStatus('error')
      setMessage(result.message)
      return
    }
    setStatus('sent')
    setMessage('We have been asked to call you. If it is urgent, tap Call below.')
  }

  const wa = whatsappLink(
    `Hello Exeller Computer, I am checking on repair ${jobCardNumber} and would like to talk.`
  )

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-sm font-bold text-slate-900">Talk to us</h2>
      <p className="mt-1 text-xs leading-5 text-slate-500">
        Call the workshop, message us on WhatsApp, or ask us to ring you. You always reach the shop number
        ({BUSINESS.phoneDisplay}) — we do not share a technician’s personal mobile.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <a
          href={`tel:${BUSINESS.phone}`}
          className="inline-flex items-center justify-center rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
        >
          Call {BUSINESS.phoneDisplay}
        </a>
        <a
          href={wa}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-800 transition hover:bg-emerald-100"
        >
          WhatsApp
        </a>
        {!closed ? (
          <button
            type="button"
            onClick={() => void requestCall()}
            disabled={status === 'sending' || status === 'sent'}
            className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {status === 'sending' ? 'Asking…' : status === 'sent' ? 'Call requested' : 'Please call me'}
          </button>
        ) : null}
      </div>
      {message ? <p className="mt-3 text-xs leading-5 text-slate-600">{message}</p> : null}
    </section>
  )
}
