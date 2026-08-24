'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { pingJobLocation, stopJobLocationShare } from '@/lib/actions/live-location'

/**
 * Sharing the technician's phone location while this page is open.
 *
 * Never starts on its own. A permission prompt fired on load gets denied, and in
 * Chrome a denial is sticky per origin — one badly-timed prompt permanently
 * destroys GPS for this workshop on that phone. Sharing is only started from an
 * explicit tap.
 *
 * The watch is torn down on Stop, on unmount, and when the tab is hidden for more
 * than a moment: a technician who locked the phone to drive should not keep a
 * watch running that the OS will kill anyway, and a hidden tab's last ping is
 * already on the customer's page.
 */

const MIN_PING_MS = 12_000
const MIN_MOVE_METRES = 25

export type ShareStatus = 'idle' | 'starting' | 'sharing' | 'denied' | 'unsupported' | 'error'

export interface LiveShare {
  status: ShareStatus
  message: string | null
  lastPingAt: string | null
  start: () => void
  stop: () => void
}

export function useLiveShare(jobId: string): LiveShare {
  const [status, setStatus] = useState<ShareStatus>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const [lastPingAt, setLastPingAt] = useState<string | null>(null)
  const watchId = useRef<number | null>(null)
  const lastSent = useRef<{ at: number; lat: number; lng: number } | null>(null)
  const jobIdRef = useRef(jobId)
  jobIdRef.current = jobId

  const clearWatch = useCallback(() => {
    if (watchId.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId.current)
      watchId.current = null
    }
  }, [])

  const send = useCallback(async (latitude: number, longitude: number, accuracy: number | null) => {
    const now = Date.now()
    const previous = lastSent.current
    if (previous) {
      const moved = haversineMetres(previous.lat, previous.lng, latitude, longitude)
      if (now - previous.at < MIN_PING_MS && moved < MIN_MOVE_METRES) return
    }

    lastSent.current = { at: now, lat: latitude, lng: longitude }
    const result = await pingJobLocation({
      jobId: jobIdRef.current,
      latitude,
      longitude,
      accuracyMetres: accuracy,
    })
    if (!result.success) {
      setStatus('error')
      setMessage(result.error)
      clearWatch()
      return
    }
    setLastPingAt(new Date().toISOString())
    setStatus('sharing')
    setMessage('Customers with the tracking link can see you approaching.')
  }, [clearWatch])

  const sharingRef = useRef(false)

  const start = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setStatus('unsupported')
      setMessage('This browser cannot share a location. Open the job on the technician’s phone instead.')
      return
    }

    sharingRef.current = true
    setStatus('starting')
    setMessage('Waiting for a GPS fix…')

    watchId.current = navigator.geolocation.watchPosition(
      (position) => {
        const accuracy = Number.isFinite(position.coords.accuracy)
          ? Math.round(position.coords.accuracy)
          : null
        void send(position.coords.latitude, position.coords.longitude, accuracy)
      },
      (error) => {
        clearWatch()
        if (error.code === error.PERMISSION_DENIED) {
          setStatus('denied')
          setMessage('Location permission was declined. Sharing stays off.')
          return
        }
        setStatus('error')
        setMessage('Could not get a GPS fix. Try again outdoors, or with the screen unlocked.')
      },
      {
        enableHighAccuracy: true,
        timeout: 20_000,
        maximumAge: 5_000,
      }
    )
  }, [clearWatch, send])

  const stop = useCallback(() => {
    sharingRef.current = false
    clearWatch()
    lastSent.current = null
    setStatus('idle')
    setMessage('Sharing stopped. The pin on the customer page will disappear shortly.')
    void stopJobLocationShare(jobIdRef.current)
  }, [clearWatch])

  useEffect(() => {
    return () => {
      clearWatch()
      if (sharingRef.current) {
        sharingRef.current = false
        void stopJobLocationShare(jobIdRef.current)
      }
    }
  }, [clearWatch])

  return { status, message, lastPingAt, start, stop }
}

function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * 6371008.8 * Math.asin(Math.sqrt(a))
}
