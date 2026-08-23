'use client'

import { useCallback, useState } from 'react'

/**
 * Asking the customer where they are.
 *
 * This is the best location data in the whole system and it costs nothing: no key, no
 * card, no third party, and it is accurate to tens of metres because the customer is
 * standing at the address when they tap the button.
 *
 * The one rule that matters: **never request this automatically.** A permission prompt
 * fired on page load, with no explanation attached, gets denied — and in Chrome a
 * denial is sticky per origin. One badly-timed prompt permanently destroys the best
 * data source available, for that customer, on that device, with no way to ask again.
 * So it is only ever requested from an explicit tap, after the reason has been stated
 * in plain terms.
 */

export interface DeviceLocation {
  latitude: number
  longitude: number
  /** Metres. The browser's own estimate of how wrong it might be. */
  accuracyMetres: number | null
}

export type LocationStatus = 'idle' | 'requesting' | 'granted' | 'denied' | 'unavailable' | 'unsupported'

export interface UseDeviceLocation {
  location: DeviceLocation | null
  status: LocationStatus
  /** Written for the customer, not the console. */
  message: string | null
  request: () => void
  clear: () => void
}

/**
 * 12 seconds. A GPS fix indoors can take a while, and cutting it off at 5 would report
 * failure to people who were about to succeed. Beyond 12 the customer has moved on.
 */
const TIMEOUT_MS = 12_000

export function useDeviceLocation(): UseDeviceLocation {
  const [location, setLocation] = useState<DeviceLocation | null>(null)
  const [status, setStatus] = useState<LocationStatus>('idle')
  const [message, setMessage] = useState<string | null>(null)

  const request = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setStatus('unsupported')
      setMessage('This browser cannot share a location. Your typed address is enough.')
      return
    }

    setStatus('requesting')
    setMessage(null)

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const accuracy = Number.isFinite(position.coords.accuracy) ? Math.round(position.coords.accuracy) : null
        setLocation({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracyMetres: accuracy,
        })
        setStatus('granted')

        /*
         * A weak fix is reported honestly rather than presented as a success. A
         * kilometre-wide "exact location" is worse than no location, because the
         * technician stops double-checking the address.
         */
        if (accuracy !== null && accuracy > 500) {
          setMessage(
            `Location shared, but only accurate to about ${formatAccuracy(accuracy)}. Your typed address still matters.`
          )
        } else {
          setMessage('Thanks — the technician will come straight to you.')
        }
      },
      (error) => {
        switch (error.code) {
          case error.PERMISSION_DENIED:
            /*
             * They said no. That is a legitimate answer and the flow accepts it
             * without argument — nagging somebody about a location permission is how
             * a booking gets abandoned.
             */
            setStatus('denied')
            setMessage('No problem — we will use the address you typed.')
            break
          case error.POSITION_UNAVAILABLE:
            setStatus('unavailable')
            setMessage('Your device could not get a fix, which is common indoors. The typed address is fine.')
            break
          case error.TIMEOUT:
            setStatus('unavailable')
            setMessage('That took too long. Carry on — the address you typed is enough.')
            break
          default:
            setStatus('unavailable')
            setMessage('Could not read your location. The address you typed is enough.')
        }
      },
      {
        // Worth the extra battery and second or two: a coarse network fix would land
        // in the wrong street and defeat the entire point of asking.
        enableHighAccuracy: true,
        timeout: TIMEOUT_MS,
        // Never reuse a cached position. A fix from earlier in the day could be from
        // the customer's office, and this is being used to send someone to a door.
        maximumAge: 0,
      }
    )
  }, [])

  const clear = useCallback(() => {
    setLocation(null)
    setStatus('idle')
    setMessage(null)
  }, [])

  return { location, status, message, request, clear }
}

function formatAccuracy(metres: number): string {
  if (metres >= 1000) return `${(metres / 1000).toFixed(1)} km`
  return `${metres} m`
}
