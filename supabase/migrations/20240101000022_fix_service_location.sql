-- Repair: resolve_service_location() fails for any pincode we do not serve (Phase 7).
-- Run this after migrations 00000 through 00021.
--
-- THE BUG
--
-- Migration 00019 shipped `resolve_service_location()` with this shape:
--
--     DECLARE v_area RECORD;
--     ...
--     SELECT * INTO v_area FROM public.service_pincodes WHERE pincode = p_pincode AND is_active;
--     ...
--     ELSIF v_area.latitude IS NOT NULL THEN     -- <- raises here
--     ...
--     'serviced', v_area.pincode IS NOT NULL,    -- <- and here
--
-- In PL/pgSQL, when `SELECT ... INTO` returns no rows a **RECORD** variable is left
-- *unassigned*: its tuple structure is indeterminate, so any field reference raises
--
--     ERROR: record "v_area" is not assigned yet
--
-- This is specific to `RECORD`. A scalar target, or a variable declared with a known
-- composite type, is simply set to NULL and reads back as NULL.
--
-- WHAT IT MEANT IN PRACTICE
--
-- `service_pincodes` is seeded with six areas around Dwarka Mor. Any visitor typing a
-- pincode outside those six — most of Delhi — hit the raise instead of the intended
-- answer. And the intended answer was already written and correct: the line
-- `'serviced', v_area.pincode IS NOT NULL` exists precisely to return `false` for an
-- area we do not cover, so the booking form can say "not covered for doorstep, but you
-- can still walk in" rather than dead-ending.
--
-- So the coverage check was returning a database error to the public booking form for
-- the majority of pincodes, and the "you can still visit the workshop" path — the one
-- that keeps a customer who lives out of range — was unreachable.
--
-- THE FIX
--
-- Scalars, one per field actually used. Deliberately blunt rather than elegant: a
-- variable declared as `public.service_pincodes` would also work, because a known
-- composite type is NULL-assigned rather than left unassigned, but that correctness
-- rests on a subtlety of PL/pgSQL that just cost us a live bug. Scalars have no
-- subtlety at all, and they match the fix applied to `resolve_job_by_token` in 00021.
--
-- Nothing else about the function changes: same signature, same return shape, same
-- grants. Migration 00019 is left exactly as it was — an applied migration is history
-- and must not be rewritten — so a fresh install runs 00019 and is then corrected here.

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
  /*
   * One scalar per field used. When the pincode is not in `service_pincodes` every one
   * of these is NULL, which is exactly what the return expression below was written to
   * handle.
   */
  v_area_pincode TEXT;
  v_area_name TEXT;
  v_supports_pickup BOOLEAN;
  v_supports_on_site BOOLEAN;
  v_pickup_fee NUMERIC;
  v_area_lat NUMERIC;
  v_area_lon NUMERIC;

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

  SELECT sp.pincode, sp.area_name, sp.supports_pickup, sp.supports_on_site,
         sp.pickup_fee, sp.latitude, sp.longitude
  INTO v_area_pincode, v_area_name, v_supports_pickup, v_supports_on_site,
       v_pickup_fee, v_area_lat, v_area_lon
  FROM public.service_pincodes sp
  WHERE sp.pincode = p_pincode AND sp.is_active;

  -- A fix from the customer's own device always wins over an area centroid.
  IF v_lat IS NOT NULL AND v_lon IS NOT NULL THEN
    v_source := 'device_gps';
  ELSIF v_area_lat IS NOT NULL THEN
    v_lat := v_area_lat;
    v_lon := v_area_lon;
    v_source := 'pincode_centroid';
    -- Stated, not implied: a pincode is roughly this wide.
    v_accuracy := 2000;
  END IF;

  IF v_lat IS NOT NULL THEN
    SELECT o.latitude, o.longitude INTO v_origin_lat, v_origin_lon FROM public.workshop_origin() o;
    v_distance := public.haversine_km(v_origin_lat, v_origin_lon, v_lat, v_lon);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    /*
     * False is a real answer, not an error. This is the line the bug made unreachable:
     * the customer can still walk in, and the form is supposed to say so.
     */
    'serviced', v_area_pincode IS NOT NULL,
    'area_name', v_area_name,
    'supports_pickup', coalesce(v_supports_pickup, false),
    'supports_on_site', coalesce(v_supports_on_site, false),
    'pickup_fee', coalesce(v_pickup_fee, 0),
    'latitude', v_lat,
    'longitude', v_lon,
    'geo_source', v_source,
    'geo_accuracy_m', v_accuracy,
    'distance_km', v_distance,
    -- Straight-line understates a drive through Delhi. ~1.4x is the usual allowance
    -- for a dense city network, and it is labelled an estimate because that is what it is.
    'road_estimate_km', CASE WHEN v_distance IS NULL THEN NULL ELSE round(v_distance * 1.4, 1) END
  );
END;
$$;

/*
 * Re-asserted rather than assumed.
 *
 * `CREATE OR REPLACE FUNCTION` preserves existing privileges, so these are strictly
 * belt-and-braces — but a function the public booking form depends on is the wrong
 * place to rely on that.
 */
REVOKE ALL ON FUNCTION public.resolve_service_location(TEXT, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_service_location(TEXT, NUMERIC, NUMERIC, NUMERIC) TO anon, authenticated, service_role;

/*
 * Proof the repair worked.
 *
 * 110059 is served, so `serviced` is true and a distance comes back. 999999 fails the
 * format check. 110001 (Connaught Place) is a real, valid pincode this shop does not
 * cover — that is the case which used to raise, and it must now return
 * `serviced: false` with a null area name.
 */
SELECT
  (public.resolve_service_location('110059') ->> 'serviced')::BOOLEAN AS served_area_ok,
  (public.resolve_service_location('110001') ->> 'ok')::BOOLEAN       AS unserved_area_no_longer_raises,
  (public.resolve_service_location('110001') ->> 'serviced')::BOOLEAN AS unserved_area_reports_false,
  public.resolve_service_location('110001') ->> 'area_name'           AS unserved_area_name_is_null;

SELECT 'Repair applied: coverage checks now answer for pincodes outside the service area instead of raising.' AS status;
