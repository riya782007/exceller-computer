import { createAdminClient } from '@/lib/supabase/admin'
import { BUSINESS } from '@/lib/constants'

/**
 * Turning a typed address into coordinates, for free.
 *
 * The geocoder is OpenStreetMap's Nominatim: no key, no card, no account. In return
 * its usage policy asks for a genuine identifying User-Agent and no more than one
 * request per second, and it is run on donated infrastructure — so the caching here
 * is not a performance tweak, it is the condition of being allowed to use it.
 *
 * Two rules follow from that, and both matter more than accuracy:
 *
 *   1. An address is looked up once, ever. Failures are cached too, otherwise the
 *      same unfindable address is retried on every booking forever.
 *   2. Geocoding may never block a booking. If it is slow, rate-limited or down, the
 *      caller falls back to the pincode centroid and the booking completes. Losing a
 *      customer because a free map service was busy would be an absurd trade.
 *
 * The best coordinates in this system do not come from here at all — they come from
 * the customer tapping "use my location", which is exact and involves no third party.
 * This is the fallback for people who type an address instead.
 */

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search'

/** Nominatim can be slow. A booking form must not wait on it. */
const TIMEOUT_MS = 4_000

/** Their policy is one request per second. */
const MIN_INTERVAL_MS = 1_100

export interface GeocodeResult {
  latitude: number
  longitude: number
  displayName: string | null
  /** True when this came from the cache, so no request was made. */
  cached: boolean
}

/**
 * Normalises an address into a stable cache key.
 *
 * Case and stray whitespace must not create a second cache entry for the same place —
 * that would double the number of requests made to a free service for no benefit.
 */
function cacheKey(address: string, pincode: string): string {
  const normalised = address.toLowerCase().replace(/\s+/g, ' ').replace(/[^a-z0-9 ,/-]/g, '').trim()
  return `${normalised}|${pincode}`
}

/**
 * Looks up an address, cache first.
 *
 * Returns null when the address could not be located — the caller is expected to fall
 * back to the pincode centroid rather than treat this as an error.
 */
export async function geocodeAddress(
  addressLine: string,
  pincode: string,
  locality?: string | null
): Promise<GeocodeResult | null> {
  if (!addressLine || addressLine.trim().length < 6) return null
  if (!/^[1-9][0-9]{5}$/.test(pincode)) return null

  const key = cacheKey(addressLine, pincode)
  const supabase = createAdminClient()

  /* ------------------------------------------------------------------ cache */
  const { data: cached } = await supabase
    .from('geocode_cache')
    .select('latitude, longitude, display_name, found, hit_count')
    .eq('query_key', key)
    .maybeSingle()

  if (cached) {
    /*
     * Awaited rather than fired and forgotten.
     *
     * A serverless function is frozen when it returns, so an un-awaited write lands or
     * not depending on timing — the worst of both worlds. The cost here is one extra
     * round trip on a cache hit for an UPDATE by primary key, which is the cheapest
     * write this database can do; `last_used_at` is what a future prune of this
     * ever-growing table will need, so it is worth keeping honest.
     *
     * The error is logged and ignored: a statistics failure must not change the answer.
     * That was always the intent — "ignore the error" and "do not wait for it" are
     * different decisions, and only the first one was wanted.
     */
    const { error: statsError } = await supabase
      .from('geocode_cache')
      .update({ hit_count: (cached.hit_count ?? 0) + 1, last_used_at: new Date().toISOString() })
      .eq('query_key', key)

    if (statsError) {
      console.error('[geocodeAddress] cache stats update failed:', statsError.message)
    }

    // A cached miss is a real answer. Re-querying it would waste somebody's donated
    // server capacity to learn the same thing again.
    if (!cached.found || cached.latitude === null || cached.longitude === null) return null

    return {
      latitude: Number(cached.latitude),
      longitude: Number(cached.longitude),
      displayName: cached.display_name,
      cached: true,
    }
  }

  /* --------------------------------------------------------- rate limit gate */
  /*
   * There is no shared memory between serverless invocations, so the rate limit is
   * enforced against the last write to the cache table. If another request went out
   * within the last second, this one declines rather than queues: waiting would make
   * the customer watch a spinner, and the centroid fallback is already good enough to
   * take a booking with.
   */
  const { data: recent } = await supabase
    .from('geocode_cache')
    .select('created_at')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (recent?.created_at) {
    const elapsed = Date.now() - new Date(recent.created_at).getTime()
    if (elapsed >= 0 && elapsed < MIN_INTERVAL_MS) return null
  }

  /* -------------------------------------------------------------- the lookup */
  const query = [addressLine, locality, pincode, 'Delhi', 'India'].filter(Boolean).join(', ')

  const params = new URLSearchParams({
    format: 'jsonv2',
    q: query,
    // Constrained to India so a Delhi street name cannot resolve to a namesake abroad.
    countrycodes: 'in',
    limit: '1',
    addressdetails: '0',
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const response = await fetch(`${NOMINATIM_URL}?${params.toString()}`, {
      signal: controller.signal,
      headers: {
        // Required by their policy: an anonymous scraper gets blocked, and rightly so.
        'User-Agent': `ExellerComputer/1.0 (${BUSINESS.website}; ${BUSINESS.email})`,
        Accept: 'application/json',
      },
      // Never cached by the platform: the answer is stored in our own table instead,
      // where we control how long it lives.
      cache: 'no-store',
    })

    if (!response.ok) return null

    const payload: unknown = await response.json()
    const first = Array.isArray(payload) ? payload[0] : null

    if (!first || typeof first !== 'object') {
      await recordMiss(key)
      return null
    }

    const record = first as { lat?: string; lon?: string; display_name?: string }
    const latitude = Number(record.lat)
    const longitude = Number(record.lon)

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      await recordMiss(key)
      return null
    }

    await supabase.from('geocode_cache').upsert(
      {
        query_key: key,
        latitude,
        longitude,
        display_name: record.display_name ?? null,
        found: true,
        provider: 'nominatim',
      },
      { onConflict: 'query_key' }
    )

    return { latitude, longitude, displayName: record.display_name ?? null, cached: false }
  } catch {
    /*
     * Aborted, offline, or Nominatim having a bad day. Not recorded as a miss —
     * the address may well be findable, and caching a transport failure would
     * permanently poison a valid address.
     */
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Remembers that an address genuinely has no match, so it is not retried forever. */
async function recordMiss(key: string): Promise<void> {
  await createAdminClient()
    .from('geocode_cache')
    .upsert({ query_key: key, found: false, provider: 'nominatim' }, { onConflict: 'query_key' })
}
