/**
 * Live technician location, without a Maps API key.
 *
 * The pin is shown with OpenStreetMap's public embed. Google Maps Platform needs a
 * billing card even inside the free allowance, and embedding a map would attach a
 * standing liability to the shop so a customer can watch a pin for twenty minutes.
 * OSM's embed is a documented public URL, takes no key, and is enough to answer
 * "are they close?" — which is the only question this page exists to answer.
 *
 * Turn-by-turn for the technician is a different job and already lives in
 * `navigation.ts` (a Google Maps directions URL, also keyless).
 */

import type { Coordinates } from './distance'

/** Sharing is treated as live only while a ping is this fresh. Matches the SQL window. */
export const LIVE_SHARE_MAX_AGE_MS = 25 * 60 * 1000

export function isShareLive(sharingUntilIso: string | null | undefined, now = Date.now()): boolean {
  if (!sharingUntilIso) return false
  const until = Date.parse(sharingUntilIso)
  if (!Number.isFinite(until)) return false
  return until > now
}

export function pingAgeLabel(recordedAtIso: string, now = Date.now()): string {
  const recorded = Date.parse(recordedAtIso)
  if (!Number.isFinite(recorded)) return 'just now'
  const seconds = Math.max(0, Math.round((now - recorded) / 1000))
  if (seconds < 20) return 'just now'
  if (seconds < 60) return `${seconds} seconds ago`
  const minutes = Math.round(seconds / 60)
  if (minutes === 1) return '1 minute ago'
  if (minutes < 60) return `${minutes} minutes ago`
  return 'over an hour ago'
}

/**
 * OpenStreetMap embed for a single pin.
 *
 * bbox is a small box around the point so the street is readable on a phone.
 * ~0.008 degrees is roughly 800 m in Delhi — close enough to see the road, wide
 * enough that a 50 m GPS wobble does not look like the technician is on the
 * wrong side of a flyover.
 */
export function osmEmbedUrl(point: Coordinates, spanDegrees = 0.008): string {
  const west = point.longitude - spanDegrees
  const south = point.latitude - spanDegrees
  const east = point.longitude + spanDegrees
  const north = point.latitude + spanDegrees
  const bbox = `${west},${south},${east},${north}`
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(`${point.latitude},${point.longitude}`)}`
}

/** Opens the same pin in OSM's own site, for a customer who wants to zoom. */
export function osmPinUrl(point: Coordinates): string {
  return `https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(point.latitude))}&mlon=${encodeURIComponent(String(point.longitude))}#map=16/${encodeURIComponent(String(point.latitude))}/${encodeURIComponent(String(point.longitude))}`
}
