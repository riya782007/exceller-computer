/**
 * Distance and location helpers that are safe on the client.
 *
 * Deliberately no dependency and no API call. The same arithmetic exists in Postgres
 * (`haversine_km`) so the server never has to trust a number the browser calculated,
 * but having it here means the booking form can say "you are 4 km away" the instant a
 * customer shares their location, without a round trip.
 */

/** IUGG mean earth radius, in kilometres. */
const EARTH_RADIUS_KM = 6371.0088

/**
 * Delhi road distance runs longer than straight-line. 1.4x is the usual allowance for
 * a dense city network. Anything derived from this must be labelled an estimate.
 */
const ROAD_FACTOR = 1.4

export interface Coordinates {
  latitude: number
  longitude: number
}

/**
 * The workshop — opposite Gate No. 2, Dwarka Mor Metro Station, Sewak Park.
 *
 * **Must match `public.workshop_origin()` in migration 00019.** Duplicated here only so
 * the booking form can show a distance the moment a customer shares their location,
 * without a round trip. The database remains the authority: anything stored is computed
 * server-side, so a browser cannot report a shorter journey than the real one.
 */
export const WORKSHOP_ORIGIN: Coordinates = {
  latitude: 28.6193,
  longitude: 77.0331,
}

/**
 * Where a set of coordinates came from.
 *
 * This travels with every location in the system, because the alternative is treating
 * a ~2 km pincode guess and a ~20 m device fix as the same thing — which is how a
 * technician is sent confidently to the wrong street.
 */
export type GeoSource = 'device_gps' | 'geocoded' | 'pincode_centroid' | 'manual'

export function haversineKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.latitude - from.latitude)
  const dLon = toRadians(to.longitude - from.longitude)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) * Math.cos(toRadians(to.latitude)) * Math.sin(dLon / 2) ** 2

  return Math.round(2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a)) * 100) / 100
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

/** Straight-line km, adjusted for the fact that roads are not straight. */
export function estimateRoadKm(straightLineKm: number): number {
  return Math.round(straightLineKm * ROAD_FACTOR * 10) / 10
}

/**
 * How precise a location is, in words a person can act on.
 *
 * A technician reading "approximate — pincode area only" knows to ring before
 * setting off. Reading "4.2 km" with no qualifier, they will not.
 */
export function describeAccuracy(source: GeoSource | null, accuracyMetres: number | null): string {
  if (source === 'device_gps') {
    if (accuracyMetres !== null && accuracyMetres <= 50) return 'Exact — shared from the customer’s phone'
    if (accuracyMetres !== null && accuracyMetres <= 500) return `Close — within about ${Math.round(accuracyMetres)} m`
    return 'From the customer’s phone, but a weak fix'
  }
  if (source === 'geocoded') return 'From the address they typed'
  if (source === 'pincode_centroid') return 'Approximate — centre of the pincode, not the doorstep'
  if (source === 'manual') return 'Entered by hand — not verified'
  return 'No location on file'
}

/** True when a location is precise enough to drive to without ringing first. */
export function isPreciseEnoughToDispatch(source: GeoSource | null, accuracyMetres: number | null): boolean {
  if (source !== 'device_gps' && source !== 'geocoded') return false
  return accuracyMetres === null || accuracyMetres <= 500
}

/**
 * Distance for display.
 *
 * Under a kilometre reads as metres, because "0.4 km" is a number nobody says out
 * loud. Above that, one decimal — a second decimal on a straight-line estimate is
 * false precision.
 */
export function formatDistance(km: number | null): string {
  if (km === null || Number.isNaN(km)) return '—'
  if (km < 1) return `${Math.round(km * 1000)} m`
  return `${km.toFixed(1)} km`
}
