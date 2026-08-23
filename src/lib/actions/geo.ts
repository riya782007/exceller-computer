'use server'

import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { geocodeAddress } from '@/lib/geo/geocode'
import type { ActionResult } from '@/types'
import type { GeoSource } from '@/lib/geo/distance'

/**
 * Location lookups for the public booking form.
 *
 * Everything here is designed so that **no geolocation failure can stop a booking**.
 * A free geocoder being slow, a customer refusing a permission prompt, or a pincode
 * with no centroid yet all degrade to a less precise answer, never to an error the
 * customer has to solve. The alternative — a form that will not submit because a map
 * service was busy — would cost real jobs.
 */

const pincodeSchema = z.string().trim().regex(/^[1-9][0-9]{5}$/)

const coordinateSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMetres: z.number().min(0).max(100_000).nullable().optional(),
})

export interface ServiceLocation {
  /** False is a normal answer: the customer can still walk in. */
  serviced: boolean
  areaName: string | null
  supportsPickup: boolean
  supportsOnSite: boolean
  pickupFee: number
  latitude: number | null
  longitude: number | null
  geoSource: GeoSource | null
  geoAccuracyMetres: number | null
  /** Straight-line km from the workshop. */
  distanceKm: number | null
  /** Straight-line adjusted for city roads. An estimate, and labelled as one. */
  roadEstimateKm: number | null
}

/**
 * Coverage and distance for an address.
 *
 * Called when the pincode is complete, and again if the customer shares a precise
 * location. Reads only from data the `/locations` pages already publish, so it exposes
 * nothing that is not public.
 */
export async function resolveServiceLocation(input: {
  pincode: string
  latitude?: number | null
  longitude?: number | null
  accuracyMetres?: number | null
}): Promise<ActionResult<ServiceLocation>> {
  const pincode = pincodeSchema.safeParse(input.pincode)
  if (!pincode.success) {
    return { success: false, error: 'Enter a valid 6-digit pincode.' }
  }

  // Coordinates are optional, and bad ones are dropped rather than rejected — the
  // pincode alone is enough to answer the question.
  let latitude: number | null = null
  let longitude: number | null = null
  let accuracy: number | null = null

  if (typeof input.latitude === 'number' && typeof input.longitude === 'number') {
    const parsed = coordinateSchema.safeParse({
      latitude: input.latitude,
      longitude: input.longitude,
      accuracyMetres: input.accuracyMetres ?? null,
    })
    if (parsed.success) {
      latitude = parsed.data.latitude
      longitude = parsed.data.longitude
      accuracy = parsed.data.accuracyMetres ?? null
    }
  }

  try {
    const { data, error } = await createAdminClient().rpc('resolve_service_location', {
      p_pincode: pincode.data,
      p_latitude: latitude,
      p_longitude: longitude,
      p_accuracy_m: accuracy,
    })

    if (error) {
      // 42883 = function missing, i.e. migration 00019 has not been run.
      if (error.code === '42883') {
        return { success: false, error: 'Coverage lookup is not installed yet.' }
      }
      console.error('[resolveServiceLocation] rpc failed:', error.message)
      return { success: false, error: 'We could not check coverage for that pincode.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      return { success: false, error: 'Enter a valid 6-digit pincode.' }
    }

    return {
      success: true,
      data: {
        serviced: record.serviced === true,
        areaName: typeof record.area_name === 'string' ? record.area_name : null,
        supportsPickup: record.supports_pickup === true,
        supportsOnSite: record.supports_on_site === true,
        pickupFee: numberOrZero(record.pickup_fee),
        latitude: numberOrNull(record.latitude),
        longitude: numberOrNull(record.longitude),
        geoSource: isGeoSource(record.geo_source) ? record.geo_source : null,
        geoAccuracyMetres: numberOrNull(record.geo_accuracy_m),
        distanceKm: numberOrNull(record.distance_km),
        roadEstimateKm: numberOrNull(record.road_estimate_km),
      },
    }
  } catch {
    return { success: false, error: 'We could not check coverage right now.' }
  }
}

/* --------------------------------------------------- attaching a precise fix */

const attachSchema = z.object({
  reference: z.string().trim().min(4).max(40),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMetres: z.number().min(0).max(100_000).nullable().optional(),
})

/**
 * Records the exact location a customer shared, against a booking just created.
 *
 * Returns void and swallows every failure on purpose. By the time this runs the
 * booking exists and the customer has seen their reference — surfacing "we could not
 * save your location" at that point would make a successful booking look broken, to
 * fix something the pincode centroid already covers well enough.
 */
export async function attachBookingLocation(input: {
  reference: string
  latitude: number
  longitude: number
  accuracyMetres?: number | null
}): Promise<void> {
  const parsed = attachSchema.safeParse(input)
  if (!parsed.success) return

  try {
    const { error } = await createAdminClient().rpc('set_booking_location', {
      p_reference: parsed.data.reference,
      p_latitude: parsed.data.latitude,
      p_longitude: parsed.data.longitude,
      p_accuracy_m: parsed.data.accuracyMetres ?? null,
    })
    if (error) console.error('[attachBookingLocation] rpc failed:', error.message)
  } catch {
    // Nothing to do and nothing to tell the customer.
  }
}

/* ---------------------------------------------------------- address geocoding */

export interface GeocodedAddress {
  latitude: number
  longitude: number
  displayName: string | null
}

/**
 * Best-effort coordinates from a typed address.
 *
 * Used for bookings where the customer did not share a device location. Returns null
 * rather than an error for every kind of failure, because the caller's fallback — the
 * pincode centroid — is a perfectly usable answer.
 */
export async function geocodeBookingAddress(input: {
  addressLine: string
  pincode: string
  locality?: string | null
}): Promise<GeocodedAddress | null> {
  const pincode = pincodeSchema.safeParse(input.pincode)
  if (!pincode.success) return null
  if (typeof input.addressLine !== 'string' || input.addressLine.trim().length < 6) return null

  const result = await geocodeAddress(input.addressLine.trim().slice(0, 300), pincode.data, input.locality ?? null)
  if (!result) return null

  return { latitude: result.latitude, longitude: result.longitude, displayName: result.displayName }
}

/* -------------------------------------------------------------------- helpers */

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function numberOrZero(value: unknown): number {
  return numberOrNull(value) ?? 0
}

function isGeoSource(value: unknown): value is GeoSource {
  return value === 'device_gps' || value === 'geocoded' || value === 'pincode_centroid' || value === 'manual'
}
