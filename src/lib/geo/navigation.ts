/**
 * Turn-by-turn navigation, without a Maps API key.
 *
 * Google Maps Platform needs a billing card on the account before it will issue a
 * working key, even inside the free allowance. Embedding a map would attach a
 * standing liability to the shop's card so that a technician can look at a pin.
 *
 * These are plain documented URLs. No key, no SDK, no bill, nothing to load — and
 * they open the real Google Maps app already installed on the technician's phone,
 * with live traffic and voice directions. An embedded web map would have been worse
 * in every respect except looking modern.
 *
 * https://developers.google.com/maps/documentation/urls/get-started
 */

import type { Coordinates } from './distance'

/**
 * Directions to a set of coordinates.
 *
 * Coordinates rather than the typed address, wherever they exist. An address string
 * gets re-geocoded by Google and can land on the wrong end of a long road; a
 * lat/long lands exactly where the customer stood when they shared it.
 */
export function directionsUrl(destination: Coordinates): string {
  const params = new URLSearchParams({
    api: '1',
    destination: `${destination.latitude},${destination.longitude}`,
    travelmode: 'driving',
  })
  return `https://www.google.com/maps/dir/?${params.toString()}`
}

/**
 * Directions to a typed address, for when no coordinates were ever captured.
 *
 * A deliberate fallback rather than the default: this hands Google a string and
 * accepts whatever it resolves to, which is exactly the ambiguity coordinates exist
 * to remove.
 */
export function directionsUrlForAddress(parts: Array<string | null | undefined>): string {
  const query = parts.filter((part): part is string => Boolean(part && part.trim())).join(', ')
  const params = new URLSearchParams({
    api: '1',
    destination: query,
    travelmode: 'driving',
  })
  return `https://www.google.com/maps/dir/?${params.toString()}`
}

/** A dropped pin, for confirming a location rather than driving to it. */
export function mapPinUrl(point: Coordinates): string {
  const params = new URLSearchParams({
    api: '1',
    query: `${point.latitude},${point.longitude}`,
  })
  return `https://www.google.com/maps/search/?${params.toString()}`
}
