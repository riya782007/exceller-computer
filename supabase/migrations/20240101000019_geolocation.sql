-- Geolocation foundation (Phase 6a).
-- Run this after migrations 00000 through 00018.
--
-- WHAT WAS WRONG
--
-- `bookings.latitude` and `bookings.longitude` have existed since migration 00012
-- and nothing has ever written to them. Migration 00012 even says so in its own
-- header: the columns were left as plain numerics "so that phase is additive". This
-- is that phase.
--
-- The practical effect: an on-site job carried a typed address and nothing else. No
-- distance, no way to sort today's visits into a sensible route, and no way to answer
-- "is this actually worth sending someone to?" before agreeing to go. A technician
-- sent to Najafgarh and back for a ₹600 job loses the shop money, and there was no
-- number on the screen that would have said so.
--
-- WHY THERE IS NO GOOGLE MAPS KEY HERE
--
-- Google Maps Platform requires a billing card on the account before it will issue a
-- usable key, even inside the free allowance. That is a standing liability attached
-- to a shop's card for a feature that, in this build, needs to do exactly three
-- things: find where a customer is, work out how far that is, and get a technician
-- there.
--
-- All three are available for nothing:
--
--   * Where the customer is  — the browser's own Geolocation API. Free, no key, and
--     more accurate than any geocoder because the customer is standing at the
--     address when they tap the button.
--   * How far that is        — arithmetic. Done here, in Postgres.
--   * Getting there          — a plain maps.google.com URL. No key, no SDK, and it
--     opens the technician's real Google Maps app with turn-by-turn, which is better
--     than anything embedded in a web page.
--
-- The day Maps earns its bill — live traffic-aware routing across a fleet — the
-- key drops into a system whose data model already holds coordinates.
--
-- AND NO POSTGIS
--
-- PostGIS was deliberately removed from migration 00012. Its functions live in the
-- `extensions` schema on Supabase, so they are invisible under `SET search_path =
-- public`, which every function here uses. Rather than weaken that, distance is
-- computed with plain trigonometry. For a repair shop serving one corner of Delhi,
-- great-circle distance is not an approximation worth apologising for.

-- ============================================================ the maths

/*
 * Great-circle distance in kilometres.
 *
 * IMMUTABLE and free of table reads, so Postgres can use it inside an index or a
 * generated column later without anything having to be rewritten.
 */
CREATE OR REPLACE FUNCTION public.haversine_km(
  p_lat1 NUMERIC,
  p_lon1 NUMERIC,
  p_lat2 NUMERIC,
  p_lon2 NUMERIC
)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_lat1 IS NULL OR p_lon1 IS NULL OR p_lat2 IS NULL OR p_lon2 IS NULL THEN NULL
    ELSE round(
      (
        -- 6371.0088 km: the IUGG mean earth radius. Using 6371 flat would be wrong
        -- by about 1 metre per 100 km, which is far below the accuracy of anything
        -- feeding into it.
        2 * 6371.0088 * asin(
          sqrt(
            power(sin(radians(p_lat2 - p_lat1) / 2), 2) +
            cos(radians(p_lat1)) * cos(radians(p_lat2)) *
            power(sin(radians(p_lon2 - p_lon1) / 2), 2)
          )
        )
      )::NUMERIC,
      2
    )
  END;
$$;

COMMENT ON FUNCTION public.haversine_km(NUMERIC, NUMERIC, NUMERIC, NUMERIC) IS
  'Straight-line distance in km. Road distance is longer; treat this as a lower bound.';

-- Safe to expose: it is arithmetic over values the caller already supplied.
GRANT EXECUTE ON FUNCTION public.haversine_km(NUMERIC, NUMERIC, NUMERIC, NUMERIC) TO anon, authenticated, service_role;

/*
 * The workshop's coordinates, in one place.
 *
 * Every distance in the system is measured from here, so this is deliberately a
 * function rather than a value copied into a dozen queries. Opposite Gate No. 2,
 * Dwarka Mor Metro Station, Sewak Park.
 *
 * If the shop ever moves, this function is the only thing that changes.
 */
CREATE OR REPLACE FUNCTION public.workshop_origin()
RETURNS TABLE (latitude NUMERIC, longitude NUMERIC)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT 28.619300::NUMERIC, 77.033100::NUMERIC;
$$;

GRANT EXECUTE ON FUNCTION public.workshop_origin() TO anon, authenticated, service_role;

-- ============================================================ area centroids

/*
 * A representative point for each serviced pincode.
 *
 * `centroid_samples` is the honest part. The seeded values below are approximate —
 * a pincode covers square kilometres and has no single true point, and I have no
 * survey data. So the system improves them itself: every time a customer shares a
 * precise device fix, `refine_pincode_centroid()` folds it into a running average.
 * After a handful of real bookings these stop being my estimates and start being
 * observations of where customers in that pincode actually are.
 */
ALTER TABLE public.service_pincodes
  ADD COLUMN IF NOT EXISTS latitude NUMERIC(9, 6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  ADD COLUMN IF NOT EXISTS longitude NUMERIC(9, 6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  ADD COLUMN IF NOT EXISTS centroid_samples INTEGER NOT NULL DEFAULT 0 CHECK (centroid_samples >= 0);

/*
 * Approximate centroids for the currently serviced pincodes.
 *
 * Only written where the value is still NULL, so a centroid the system has already
 * refined from real customer fixes is never overwritten by my estimate.
 */
UPDATE public.service_pincodes AS sp
SET latitude = seed.lat, longitude = seed.lon
FROM (
  VALUES
    ('110059', 28.619300::NUMERIC, 77.033100::NUMERIC), -- Dwarka Mor / Sewak Park
    ('110045', 28.610000::NUMERIC, 77.040000::NUMERIC), -- Dwarka
    ('110046', 28.622000::NUMERIC, 77.056000::NUMERIC), -- Uttam Nagar
    ('110058', 28.621000::NUMERIC, 77.087000::NUMERIC), -- Janakpuri
    ('110043', 28.609000::NUMERIC, 76.979000::NUMERIC), -- Najafgarh
    ('110078', 28.586000::NUMERIC, 77.048000::NUMERIC)  -- Dwarka Sector 12
) AS seed(pincode, lat, lon)
WHERE sp.pincode = seed.pincode
  AND sp.latitude IS NULL;

/*
 * Folds one observed device fix into a pincode's centroid.
 *
 * Two guards, both learned from how this goes wrong:
 *
 *   * Only fixes accurate to 100 m or better are accepted. A wifi-derived fix can be
 *     off by a kilometre, and averaging those in would make a good centroid worse.
 *   * A fix more than 8 km from the current centroid is rejected outright. That is
 *     not a customer at the edge of a pincode, it is a mistyped pincode — and
 *     without this guard one typo drags the centroid for a whole area across Delhi,
 *     silently, and every distance calculated afterwards is wrong.
 */
CREATE OR REPLACE FUNCTION public.refine_pincode_centroid(
  p_pincode TEXT,
  p_latitude NUMERIC,
  p_longitude NUMERIC,
  p_accuracy_m NUMERIC
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lat NUMERIC;
  v_lon NUMERIC;
  v_samples INTEGER;
BEGIN
  IF p_latitude IS NULL OR p_longitude IS NULL THEN RETURN false; END IF;
  IF p_accuracy_m IS NULL OR p_accuracy_m > 100 THEN RETURN false; END IF;

  SELECT latitude, longitude, centroid_samples
  INTO v_lat, v_lon, v_samples
  FROM public.service_pincodes
  WHERE pincode = p_pincode
  FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  -- Nothing seeded yet: adopt the observation outright.
  IF v_lat IS NULL OR v_lon IS NULL THEN
    UPDATE public.service_pincodes
    SET latitude = p_latitude, longitude = p_longitude, centroid_samples = 1, updated_at = now()
    WHERE pincode = p_pincode;
    RETURN true;
  END IF;

  -- Outlier rejection.
  IF public.haversine_km(v_lat, v_lon, p_latitude, p_longitude) > 8 THEN
    RETURN false;
  END IF;

  /*
   * Running mean, weighted so a seeded guess is displaced quickly but real
   * observations are not. The seed counts as one sample, so the third genuine fix
   * already outweighs it.
   */
  UPDATE public.service_pincodes
  SET latitude  = round(((v_lat * greatest(v_samples, 1) + p_latitude)  / (greatest(v_samples, 1) + 1))::NUMERIC, 6),
      longitude = round(((v_lon * greatest(v_samples, 1) + p_longitude) / (greatest(v_samples, 1) + 1))::NUMERIC, 6),
      centroid_samples = greatest(v_samples, 1) + 1,
      updated_at = now()
  WHERE pincode = p_pincode;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.refine_pincode_centroid(TEXT, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refine_pincode_centroid(TEXT, NUMERIC, NUMERIC, NUMERIC) TO service_role;

-- ============================================================ geocode cache

/*
 * Cached address lookups.
 *
 * The geocoder in use is OpenStreetMap's Nominatim: free, no key, no card. Its
 * usage policy asks for at most one request per second and a real User-Agent, and
 * it is a volunteer-funded service — so caching is not an optimisation here, it is
 * the condition of being allowed to use it at all. An address is looked up once,
 * ever.
 *
 * RLS is on with no policies. A row here maps a customer's street address to
 * coordinates, which is precisely the kind of thing that must never be readable
 * with a public key.
 */
CREATE TABLE IF NOT EXISTS public.geocode_cache (
  -- Normalised lookup key: lowercased, collapsed whitespace, plus the pincode.
  query_key TEXT PRIMARY KEY,
  latitude NUMERIC(9, 6),
  longitude NUMERIC(9, 6),
  display_name TEXT,
  -- Null latitude with a row present means "looked up, genuinely not found".
  -- Without that distinction the same dead address is retried forever.
  found BOOLEAN NOT NULL DEFAULT false,
  provider TEXT NOT NULL DEFAULT 'nominatim',
  hit_count INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.geocode_cache ENABLE ROW LEVEL SECURITY;

-- ============================================================ booking geo

/*
 * Where the coordinates came from, and how much to trust them.
 *
 * This is the column that stops the whole feature from being dangerous. A device fix
 * is good to ~20 m; a pincode centroid is a guess covering square kilometres. Both
 * are two numbers in the same pair of columns, and treating them alike is how a
 * technician gets dispatched to a point three kilometres from the customer while the
 * screen shows a confident distance.
 *
 * Nothing downstream may present a distance without also knowing this.
 */
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS geo_source TEXT
    CHECK (geo_source IS NULL OR geo_source IN ('device_gps', 'geocoded', 'pincode_centroid', 'manual')),
  ADD COLUMN IF NOT EXISTS geo_accuracy_m NUMERIC(8, 1)
    CHECK (geo_accuracy_m IS NULL OR geo_accuracy_m >= 0),
  ADD COLUMN IF NOT EXISTS distance_km NUMERIC(6, 2)
    CHECK (distance_km IS NULL OR distance_km >= 0);

CREATE INDEX IF NOT EXISTS idx_bookings_located
  ON public.bookings (created_at DESC)
  WHERE latitude IS NOT NULL;

/*
 * Fills in whatever the caller did not supply.
 *
 * If coordinates arrived, the distance is computed. If they did not, the pincode
 * centroid is used and `geo_source` is set to say so — an approximate location that
 * announces itself is useful, whereas an approximate location wearing the same
 * clothes as a precise one is a trap.
 */
CREATE OR REPLACE FUNCTION public.tg_bookings_geo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_origin_lat NUMERIC;
  v_origin_lon NUMERIC;
  v_lat NUMERIC;
  v_lon NUMERIC;
BEGIN
  -- Fall back to the area centroid when no fix was captured.
  IF NEW.latitude IS NULL OR NEW.longitude IS NULL THEN
    SELECT sp.latitude, sp.longitude INTO v_lat, v_lon
    FROM public.service_pincodes sp
    WHERE sp.pincode = NEW.pincode;

    IF v_lat IS NOT NULL THEN
      NEW.latitude := v_lat;
      NEW.longitude := v_lon;
      NEW.geo_source := 'pincode_centroid';
      -- Stated, not implied. A pincode is roughly this wide, so anything reading
      -- this knows the figure is an area rather than a doorstep.
      NEW.geo_accuracy_m := 2000;
    END IF;
  ELSIF NEW.geo_source IS NULL THEN
    -- Coordinates given without provenance. 'manual' is the honest label: it may be
    -- good, but nothing here can vouch for it.
    NEW.geo_source := 'manual';
  END IF;

  IF NEW.latitude IS NOT NULL AND NEW.longitude IS NOT NULL THEN
    SELECT o.latitude, o.longitude INTO v_origin_lat, v_origin_lon FROM public.workshop_origin() o;
    NEW.distance_km := public.haversine_km(v_origin_lat, v_origin_lon, NEW.latitude, NEW.longitude);
  ELSE
    NEW.distance_km := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_geo ON public.bookings;
CREATE TRIGGER trg_bookings_geo
  BEFORE INSERT OR UPDATE OF latitude, longitude, pincode ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.tg_bookings_geo();

-- Backfill existing bookings so the console is not half empty on day one.
UPDATE public.bookings b
SET latitude = sp.latitude,
    longitude = sp.longitude,
    geo_source = 'pincode_centroid',
    geo_accuracy_m = 2000,
    distance_km = public.haversine_km(o.latitude, o.longitude, sp.latitude, sp.longitude)
FROM public.service_pincodes sp, public.workshop_origin() o
WHERE b.pincode = sp.pincode
  AND b.latitude IS NULL
  AND sp.latitude IS NOT NULL;

-- ============================================================ attaching a fix

/*
 * Attaches a precise location to a booking that has just been made.
 *
 * A deliberate second step rather than a new argument on `create_booking()`.
 * `create_booking()` holds the advisory locking, the capacity check, the duplicate
 * detection and the consent record — it is the most load-bearing function in the
 * system, and rewriting it to carry two optional numbers would risk all of that for a
 * convenience. Doing it separately also makes a useful guarantee structural rather
 * than hoped for: **a geolocation failure cannot fail a booking**, because by the time
 * this runs the booking already exists.
 *
 * The BEFORE UPDATE trigger recomputes the distance, so nothing else has to.
 *
 * Not granted to `anon`. The reference is enough to identify a booking, and a caller
 * who guessed one should not be able to move somebody else's address.
 */
CREATE OR REPLACE FUNCTION public.set_booking_location(
  p_reference TEXT,
  p_latitude NUMERIC,
  p_longitude NUMERIC,
  p_accuracy_m NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_pincode TEXT;
BEGIN
  IF p_latitude IS NULL OR p_longitude IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_coordinates');
  END IF;
  IF p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'out_of_range');
  END IF;

  /*
   * Only a booking made in the last two hours, and only one that does not already
   * hold a device fix. Both conditions exist so that a leaked reference cannot be
   * used later to rewrite where a customer lives.
   */
  SELECT id, pincode INTO v_id, v_pincode
  FROM public.bookings
  WHERE reference = p_reference
    AND created_at > now() - interval '2 hours'
    AND coalesce(geo_source, '') <> 'device_gps'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_updatable');
  END IF;

  UPDATE public.bookings
  SET latitude = round(p_latitude, 6),
      longitude = round(p_longitude, 6),
      geo_source = 'device_gps',
      geo_accuracy_m = p_accuracy_m,
      updated_at = now()
  WHERE id = v_id;

  /*
   * Feed the observation back into the area centroid. This is what turns the
   * approximate seeds above into real measurements over time, at no cost and with no
   * third party involved. Guarded inside its own block because improving a centroid is
   * strictly optional and must never fail the update that triggered it.
   */
  IF v_pincode IS NOT NULL THEN
    BEGIN
      PERFORM public.refine_pincode_centroid(v_pincode, p_latitude, p_longitude, p_accuracy_m);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.set_booking_location(TEXT, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_booking_location(TEXT, NUMERIC, NUMERIC, NUMERIC) TO service_role;

-- ============================================================ serviceability

/*
 * Everything the booking form needs to know about an address, in one call.
 *
 * Returns JSONB rather than a row so a new field can be added later without every
 * caller having to change. The form asks this once, when the pincode is complete.
 */
CREATE OR REPLACE FUNCTION public.resolve_service_location(
  p_pincode TEXT,
  p_latitude NUMERIC DEFAULT NULL,
  p_longitude NUMERIC DEFAULT NULL,
  p_accuracy_m NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_area RECORD;
  v_origin_lat NUMERIC;
  v_origin_lon NUMERIC;
  v_lat NUMERIC := p_latitude;
  v_lon NUMERIC := p_longitude;
  v_source TEXT;
  v_accuracy NUMERIC := p_accuracy_m;
  v_distance NUMERIC;
BEGIN
  IF p_pincode IS NULL OR p_pincode !~ '^[1-9][0-9]{5}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pincode');
  END IF;

  SELECT * INTO v_area
  FROM public.service_pincodes
  WHERE pincode = p_pincode AND is_active;

  IF v_lat IS NOT NULL AND v_lon IS NOT NULL THEN
    v_source := 'device_gps';
  ELSIF v_area.latitude IS NOT NULL THEN
    v_lat := v_area.latitude;
    v_lon := v_area.longitude;
    v_source := 'pincode_centroid';
    v_accuracy := 2000;
  END IF;

  IF v_lat IS NOT NULL THEN
    SELECT o.latitude, o.longitude INTO v_origin_lat, v_origin_lon FROM public.workshop_origin() o;
    v_distance := public.haversine_km(v_origin_lat, v_origin_lon, v_lat, v_lon);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    -- False is a real answer, not an error: the customer can still walk in, and the
    -- form says so rather than dead-ending them.
    'serviced', v_area.pincode IS NOT NULL,
    'area_name', v_area.area_name,
    'supports_pickup', coalesce(v_area.supports_pickup, false),
    'supports_on_site', coalesce(v_area.supports_on_site, false),
    'pickup_fee', coalesce(v_area.pickup_fee, 0),
    'latitude', v_lat,
    'longitude', v_lon,
    'geo_source', v_source,
    'geo_accuracy_m', v_accuracy,
    'distance_km', v_distance,
    -- Straight-line distance understates a drive through Delhi. ~1.4x is the usual
    -- allowance for city road networks, and it is labelled as an estimate because
    -- that is what it is.
    'road_estimate_km', CASE WHEN v_distance IS NULL THEN NULL ELSE round(v_distance * 1.4, 1) END
  );
END;
$$;

/*
 * Callable by the public form. It reveals only coverage and a distance for a pincode
 * the caller already typed, which is the same information the /locations pages
 * publish. No customer data is reachable through it.
 */
REVOKE ALL ON FUNCTION public.resolve_service_location(TEXT, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_service_location(TEXT, NUMERIC, NUMERIC, NUMERIC) TO anon, authenticated, service_role;

-- ============================================================ ops view

/*
 * Today's doorstep visits, furthest first.
 *
 * The furthest job is the one that decides whether a run is worth making, and it is
 * the one a route should be built around. `geo_source` travels with every row so the
 * console can mark an approximate pin as approximate.
 */
CREATE OR REPLACE FUNCTION public.field_visits_for_day(p_day DATE DEFAULT NULL)
RETURNS TABLE (
  booking_id UUID,
  reference TEXT,
  full_name TEXT,
  phone TEXT,
  mode service_mode,
  status booking_status,
  address_line TEXT,
  locality TEXT,
  pincode TEXT,
  latitude NUMERIC,
  longitude NUMERIC,
  geo_source TEXT,
  distance_km NUMERIC,
  slot_start TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.id, b.reference, b.full_name, b.phone, b.mode, b.status,
         b.address_line, b.locality, b.pincode,
         b.latitude, b.longitude, b.geo_source, b.distance_km, b.slot_start
  FROM public.bookings b
  WHERE b.mode IN ('pickup_drop', 'on_site')
    AND b.status NOT IN ('cancelled', 'no_show')
    AND (b.slot_start AT TIME ZONE 'Asia/Kolkata')::DATE
        = coalesce(p_day, (now() AT TIME ZONE 'Asia/Kolkata')::DATE)
  ORDER BY b.distance_km DESC NULLS LAST, b.slot_start;
$$;

REVOKE ALL ON FUNCTION public.field_visits_for_day(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.field_visits_for_day(DATE) TO service_role;

-- ============================================================ privacy

/*
 * The anonymiser from migration 00012 already clears latitude and longitude. It now
 * also clears the derived geography.
 *
 * `distance_km` looks harmless and is not: a distance from a fixed, published
 * workshop address places someone on a circle, and combined with a pincode that is a
 * short street. Leaving it behind would quietly undo the erasure it sits next to.
 */
CREATE OR REPLACE FUNCTION public.anonymise_stale_bookings(p_days INTEGER DEFAULT 180)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.bookings
  SET full_name = 'Removed',
      phone = '6000000000',
      email = NULL,
      address_line = NULL,
      locality = NULL,
      latitude = NULL,
      longitude = NULL,
      geo_source = NULL,
      geo_accuracy_m = NULL,
      distance_km = NULL,
      issue_summary = NULL,
      staff_note = NULL
  WHERE status IN ('cancelled', 'no_show')
    AND created_at < now() - make_interval(days => greatest(p_days, 30))
    AND full_name <> 'Removed';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.anonymise_stale_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymise_stale_bookings(INTEGER) TO service_role;

SELECT 'Geolocation installed: bookings now carry coordinates, a distance, and an honest note of where those came from.' AS status;
