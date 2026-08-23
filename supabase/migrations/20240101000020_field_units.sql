-- Field units, nearest matching and dispatch (Phase 6b).
-- Run this after migrations 00000 through 00019.
--
-- WHAT THIS IS FOR
--
-- The brief asked for multi-vendor request dispatch and nearest-vendor matching. Two
-- things were missing before either could exist: somewhere to record who can be sent
-- out and where they are based, and any geography at all on a repair job.
--
-- The second one is worth stating plainly. `convert_booking_to_job()` currently writes
-- the customer's address into `repair_jobs.notes` as free text, like this:
--
--     Created from booking EXC-0007
--     Service option: on_site
--     H-42, Sewak Park, 110059
--
-- Readable by a person, useless to a query. Nothing could sort jobs by distance,
-- because nothing knew any distances. Migration 00019 gave bookings coordinates; this
-- carries them onto the job, which is what dispatch actually assigns.
--
-- WHY THIS EXTENDS `profiles` INSTEAD OF ADDING A `field_units` TABLE
--
-- `repair_jobs.technician_id` already exists, already points at `profiles`, and is
-- already wired into the job workspace, the jobs list and the RLS that stops a
-- technician opening someone else's job card.
--
-- A separate `field_units` table would need either a second assignment column on
-- `repair_jobs` — two columns that must never disagree, which they eventually would —
-- or a destructive repointing of an existing foreign key. That is the same trade that
-- was rejected in migration 00016, when SETUP_PART_B's parallel `customers` table was
-- turned down in favour of fixing `profiles` in place.
--
-- So a field unit is a `profiles` row with `role = 'technician'` and a `unit_kind`.
-- Every assignment path that exists today keeps working, and nothing has to be
-- migrated.
--
-- HOW MULTI-VENDOR WORKS HERE
--
-- `unit_kind` is `'in_house'` or `'partner'`. An in-house technician is on the payroll;
-- a partner is an outside shop that takes a commission. Both are dispatchable, both are
-- matched by distance, and both are scored the same way — so onboarding vendor number
-- two is **inserting a row**, not building a marketplace.
--
-- That ordering is deliberate. Nearest-vendor matching across many vendors is the same
-- code as nearest-technician matching across a few, and the version that earns money
-- today is the one that routes Exeller's own field visits. Nothing here commits the
-- business to recruiting competitors onto its own platform before it has decided that
-- is what it wants.
--
-- `user_role` is deliberately left alone. `ALTER TYPE ... ADD VALUE` cannot be used in
-- the same transaction that adds it, and the Supabase SQL editor runs a pasted script
-- as one transaction — so adding a `'vendor'` role value here would either fail or
-- half-apply. A TEXT column with a CHECK has none of that fragility.

-- ============================================================ the unit

ALTER TABLE public.profiles
  /*
   * NULL for customers and for the owner. Only a dispatchable unit has a kind, so
   * this column doubles as "is this row a field unit?".
   */
  ADD COLUMN IF NOT EXISTS unit_kind TEXT
    CHECK (unit_kind IS NULL OR unit_kind IN ('in_house', 'partner')),

  -- Where they start the day from. Nearest matching measures from here.
  ADD COLUMN IF NOT EXISTS base_latitude NUMERIC(9, 6)
    CHECK (base_latitude IS NULL OR base_latitude BETWEEN -90 AND 90),
  ADD COLUMN IF NOT EXISTS base_longitude NUMERIC(9, 6)
    CHECK (base_longitude IS NULL OR base_longitude BETWEEN -180 AND 180),
  ADD COLUMN IF NOT EXISTS base_pincode TEXT
    CHECK (base_pincode IS NULL OR base_pincode ~ '^[1-9][0-9]{5}$'),

  /*
   * How far this unit is willing to travel. 8 km is a sensible default for a scooter
   * in west Delhi; a partner shop across the city will set its own.
   */
  ADD COLUMN IF NOT EXISTS service_radius_km NUMERIC(5, 1) NOT NULL DEFAULT 8
    CHECK (service_radius_km > 0 AND service_radius_km <= 200),

  /*
   * Free-form skill tags, matched with `&&` against what a job needs.
   *
   * Deliberately TEXT[] and not an enum: the fault taxonomy of a repair shop changes
   * whenever a new device generation arrives, and an enum would need a migration every
   * time somebody learns to reball a GPU.
   */
  ADD COLUMN IF NOT EXISTS skills TEXT[] NOT NULL DEFAULT '{}',

  ADD COLUMN IF NOT EXISTS handles_on_site BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS handles_pickup BOOLEAN NOT NULL DEFAULT true,

  /*
   * A soft ceiling on concurrent work. Not a hard limit — see `assign_job_to_unit`,
   * which refuses by default but can be overridden with a reason, because sometimes
   * there is exactly one person who can do motherboard work and the job still has to
   * go somewhere.
   */
  ADD COLUMN IF NOT EXISTS max_open_jobs INTEGER NOT NULL DEFAULT 5
    CHECK (max_open_jobs BETWEEN 1 AND 100),

  /*
   * Only meaningful for a partner. The CHECK forces it to be cleared if a unit is ever
   * converted back to in-house, so a payroll technician can never silently carry a
   * commission rate that somebody later pays out.
   */
  ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(5, 2)
    CHECK (commission_percent IS NULL OR (commission_percent >= 0 AND commission_percent <= 100)),

  /*
   * Today's availability, separate from `is_active`.
   *
   * `is_active` means "still works with us". `on_duty` means "available right now".
   * Conflating them would mean marking somebody inactive because they are on leave, and
   * an inactive unit disappears from history and reporting.
   */
  ADD COLUMN IF NOT EXISTS on_duty BOOLEAN NOT NULL DEFAULT true;

DO $$ BEGIN
  ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_commission_only_for_partners
    CHECK (commission_percent IS NULL OR unit_kind = 'partner');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The roster query and nearest matching both start from this.
CREATE INDEX IF NOT EXISTS idx_profiles_field_units
  ON public.profiles (unit_kind, is_active, on_duty)
  WHERE unit_kind IS NOT NULL;

/*
 * Existing technicians become in-house units.
 *
 * They have no base coordinates yet, which is correct rather than a gap: guessing a
 * home address would produce confident distances measured from a place nobody works
 * from. `nearest_field_units` reports a unit with no base as "no base location set"
 * and ranks it last, so the omission is visible and fixable rather than silently wrong.
 */
UPDATE public.profiles
SET unit_kind = 'in_house'
WHERE role = 'technician'
  AND unit_kind IS NULL;

-- ============================================================ job geography

/*
 * Where the work actually happens.
 *
 * Separate from the customer's `profiles.address`, because they are genuinely different
 * facts: a customer's billing address is not necessarily where the laptop is, and an
 * on-site visit for an office machine goes to the office.
 */
ALTER TABLE public.repair_jobs
  ADD COLUMN IF NOT EXISTS service_mode service_mode,
  ADD COLUMN IF NOT EXISTS service_address TEXT,
  ADD COLUMN IF NOT EXISTS service_pincode TEXT
    CHECK (service_pincode IS NULL OR service_pincode ~ '^[1-9][0-9]{5}$'),
  ADD COLUMN IF NOT EXISTS service_latitude NUMERIC(9, 6)
    CHECK (service_latitude IS NULL OR service_latitude BETWEEN -90 AND 90),
  ADD COLUMN IF NOT EXISTS service_longitude NUMERIC(9, 6)
    CHECK (service_longitude IS NULL OR service_longitude BETWEEN -180 AND 180),

  -- Same provenance discipline as migration 00019: a distance is never shown without
  -- saying whether it came from a device fix or a pincode-wide guess.
  ADD COLUMN IF NOT EXISTS service_geo_source TEXT
    CHECK (service_geo_source IS NULL OR service_geo_source IN ('device_gps', 'geocoded', 'pincode_centroid', 'manual')),
  ADD COLUMN IF NOT EXISTS distance_km NUMERIC(6, 2)
    CHECK (distance_km IS NULL OR distance_km >= 0);

CREATE INDEX IF NOT EXISTS idx_jobs_located
  ON public.repair_jobs (status, distance_km)
  WHERE service_latitude IS NOT NULL;

/*
 * Keeps a job's distance in step with its coordinates.
 *
 * Mirrors `tg_bookings_geo` from migration 00019 rather than sharing it, because a job
 * has no pincode-centroid fallback of its own — it inherits whatever the booking
 * already resolved, and inventing a second fallback here would let a job and its
 * booking disagree about where the customer lives.
 */
CREATE OR REPLACE FUNCTION public.tg_jobs_geo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_origin_lat NUMERIC;
  v_origin_lon NUMERIC;
BEGIN
  IF NEW.service_latitude IS NOT NULL AND NEW.service_longitude IS NOT NULL THEN
    SELECT o.latitude, o.longitude INTO v_origin_lat, v_origin_lon FROM public.workshop_origin() o;
    NEW.distance_km := public.haversine_km(v_origin_lat, v_origin_lon, NEW.service_latitude, NEW.service_longitude);
    IF NEW.service_geo_source IS NULL THEN
      NEW.service_geo_source := 'manual';
    END IF;
  ELSE
    NEW.distance_km := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_jobs_geo ON public.repair_jobs;
CREATE TRIGGER trg_jobs_geo
  BEFORE INSERT OR UPDATE OF service_latitude, service_longitude ON public.repair_jobs
  FOR EACH ROW EXECUTE FUNCTION public.tg_jobs_geo();

/*
 * Carries a booking's resolved geography onto the job it becomes.
 *
 * Attached to `bookings` rather than folded into `convert_booking_to_job()` on purpose.
 * That function holds the customer upsert, the duplicate guard and the status
 * transition; it is load-bearing, it was the thing fixed in migration 00016, and it
 * does not need reopening to copy five columns. Firing on the `converted_job_id` write
 * gets the same result additively, and a failure here cannot roll back a conversion.
 */
CREATE OR REPLACE FUNCTION public.tg_booking_geo_to_job()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.converted_job_id IS NOT NULL AND coalesce(OLD.converted_job_id::TEXT, '') = '' THEN
    BEGIN
      UPDATE public.repair_jobs j
      SET service_mode = NEW.mode,
          service_address = nullif(concat_ws(', ', NEW.address_line, NEW.locality, NEW.pincode), ''),
          service_pincode = NEW.pincode,
          service_latitude = NEW.latitude,
          service_longitude = NEW.longitude,
          service_geo_source = NEW.geo_source,
          updated_at = now()
      WHERE j.id = NEW.converted_job_id
        -- Never overwrite a location somebody has since corrected by hand.
        AND j.service_latitude IS NULL;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_booking_geo_to_job ON public.bookings;
CREATE TRIGGER trg_booking_geo_to_job
  AFTER UPDATE OF converted_job_id ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.tg_booking_geo_to_job();

/*
 * Backfill jobs that were converted before this migration existed.
 *
 * `DISTINCT ON` guards against a booking table that somehow points two rows at one
 * job: without it this would be a non-deterministic update, and the address written
 * would depend on the plan.
 */
UPDATE public.repair_jobs j
SET service_mode = b.mode,
    service_address = nullif(concat_ws(', ', b.address_line, b.locality, b.pincode), ''),
    service_pincode = b.pincode,
    service_latitude = b.latitude,
    service_longitude = b.longitude,
    service_geo_source = b.geo_source
FROM (
  SELECT DISTINCT ON (converted_job_id)
         converted_job_id, mode, address_line, locality, pincode, latitude, longitude, geo_source
  FROM public.bookings
  WHERE converted_job_id IS NOT NULL
  ORDER BY converted_job_id, converted_at DESC NULLS LAST
) AS b
WHERE j.id = b.converted_job_id
  AND j.service_latitude IS NULL;

-- ============================================================ nearest matching

/*
 * Who could take this job, best first.
 *
 * The important design decision: **this does not filter candidates out.** It returns
 * every active unit, ranked, with a boolean for each reason it might not be suitable
 * and a plain-English explanation.
 *
 * A function that returned only perfect matches would return zero rows on a busy
 * Saturday, and the console would show "nobody available" while three technicians sat
 * two kilometres away slightly over their soft job cap. An empty list is not a useful
 * answer to "who can I send?" — a ranked list with the compromises spelled out is.
 * The owner decides; the database explains.
 */
CREATE OR REPLACE FUNCTION public.nearest_field_units(
  p_latitude NUMERIC DEFAULT NULL,
  p_longitude NUMERIC DEFAULT NULL,
  p_mode service_mode DEFAULT NULL,
  p_skill TEXT DEFAULT NULL,
  p_limit INTEGER DEFAULT 10
)
RETURNS TABLE (
  unit_id UUID,
  full_name TEXT,
  unit_kind TEXT,
  phone TEXT,
  base_pincode TEXT,
  commission_percent NUMERIC,
  skills TEXT[],
  distance_km NUMERIC,
  service_radius_km NUMERIC,
  open_jobs BIGINT,
  max_open_jobs INTEGER,
  on_duty BOOLEAN,
  has_base BOOLEAN,
  within_radius BOOLEAN,
  handles_mode BOOLEAN,
  has_skill BOOLEAN,
  has_capacity BOOLEAN,
  eligible BOOLEAN,
  blocker TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH load AS (
    SELECT technician_id, count(*) AS open_count
    FROM public.repair_jobs
    WHERE technician_id IS NOT NULL
      -- "Open" is anything not finished. A delivered or cancelled job occupies nobody.
      AND status NOT IN ('delivered', 'cancelled')
    GROUP BY technician_id
  ),
  scored AS (
    SELECT
      p.id,
      p.full_name,
      p.unit_kind,
      p.phone,
      p.base_pincode,
      p.commission_percent,
      p.skills,
      CASE
        WHEN p_latitude IS NULL OR p.base_latitude IS NULL THEN NULL
        ELSE public.haversine_km(p.base_latitude, p.base_longitude, p_latitude, p_longitude)
      END AS dist,
      p.service_radius_km,
      coalesce(l.open_count, 0) AS open_count,
      p.max_open_jobs,
      p.on_duty,
      (p.base_latitude IS NOT NULL) AS has_base,
      (p_mode IS NULL
        OR (p_mode = 'on_site' AND p.handles_on_site)
        OR (p_mode = 'pickup_drop' AND p.handles_pickup)
        -- A walk-in needs no travel, so every unit can take it.
        OR p_mode = 'walk_in') AS handles_mode,
      (p_skill IS NULL OR p.skills @> ARRAY[p_skill]) AS has_skill,
      (coalesce(l.open_count, 0) < p.max_open_jobs) AS has_capacity
    FROM public.profiles p
    LEFT JOIN load l ON l.technician_id = p.id
    WHERE p.unit_kind IS NOT NULL
      AND p.is_active
  ),
  flagged AS (
    SELECT
      s.*,
      /*
       * No base location, or no job location, means the radius cannot be tested.
       * Reported as unknown rather than assumed true — pretending an untested
       * constraint passed is how a technician gets sent 30 km.
       */
      CASE
        WHEN s.dist IS NULL THEN NULL
        ELSE s.dist <= s.service_radius_km
      END AS in_radius
    FROM scored s
  )
  SELECT
    f.id,
    f.full_name,
    f.unit_kind,
    f.phone,
    f.base_pincode,
    f.commission_percent,
    f.skills,
    f.dist,
    f.service_radius_km,
    f.open_count::BIGINT,
    f.max_open_jobs,
    f.on_duty,
    f.has_base,
    f.in_radius,
    f.handles_mode,
    f.has_skill,
    f.has_capacity,
    (f.on_duty AND f.handles_mode AND f.has_skill AND f.has_capacity AND coalesce(f.in_radius, false)) AS eligible,
    /*
     * The single most useful thing to say about a unit that cannot take the job.
     * Ordered by what a dispatcher would act on first: someone off duty is a phone
     * call, someone out of range is a decision, a missing base is a data problem.
     */
    CASE
      WHEN NOT f.on_duty              THEN 'Off duty today'
      WHEN NOT f.handles_mode         THEN 'Does not cover this service option'
      WHEN NOT f.has_skill            THEN 'Skill not listed'
      WHEN NOT f.has_capacity         THEN 'At capacity — ' || f.open_count || ' of ' || f.max_open_jobs || ' open'
      WHEN NOT f.has_base             THEN 'No base location set'
      WHEN f.in_radius IS NULL        THEN 'Distance unknown'
      WHEN f.in_radius = false        THEN 'Outside their ' || f.service_radius_km || ' km radius'
      ELSE NULL
    END AS blocker
  FROM flagged f
  ORDER BY
    (f.on_duty AND f.handles_mode AND f.has_skill AND f.has_capacity AND coalesce(f.in_radius, false)) DESC,
    -- Nulls last so a unit with no base never outranks one with a real distance.
    f.dist ASC NULLS LAST,
    -- Tie-break on the lighter workload, which spreads the bench evenly.
    f.open_count ASC,
    f.full_name ASC
  LIMIT greatest(coalesce(p_limit, 10), 1);
$$;

REVOKE ALL ON FUNCTION public.nearest_field_units(NUMERIC, NUMERIC, service_mode, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nearest_field_units(NUMERIC, NUMERIC, service_mode, TEXT, INTEGER) TO service_role;

-- ============================================================ the roster

/*
 * Every field unit with its live workload, for the console list.
 *
 * `open_jobs` is counted rather than stored. A denormalised counter on `profiles` would
 * be one more thing to drift, and this table will hold single digits of units for the
 * foreseeable life of the business.
 */
CREATE OR REPLACE FUNCTION public.field_unit_roster()
RETURNS TABLE (
  unit_id UUID,
  full_name TEXT,
  unit_kind TEXT,
  phone TEXT,
  email TEXT,
  base_pincode TEXT,
  base_latitude NUMERIC,
  base_longitude NUMERIC,
  service_radius_km NUMERIC,
  skills TEXT[],
  handles_on_site BOOLEAN,
  handles_pickup BOOLEAN,
  commission_percent NUMERIC,
  max_open_jobs INTEGER,
  on_duty BOOLEAN,
  is_active BOOLEAN,
  open_jobs BIGINT,
  jobs_delivered BIGINT,
  distance_from_shop_km NUMERIC
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.full_name,
    p.unit_kind,
    p.phone,
    p.email,
    p.base_pincode,
    p.base_latitude,
    p.base_longitude,
    p.service_radius_km,
    p.skills,
    p.handles_on_site,
    p.handles_pickup,
    p.commission_percent,
    p.max_open_jobs,
    p.on_duty,
    p.is_active,
    count(j.id) FILTER (WHERE j.status NOT IN ('delivered', 'cancelled'))::BIGINT,
    count(j.id) FILTER (WHERE j.status = 'delivered')::BIGINT,
    public.haversine_km(o.latitude, o.longitude, p.base_latitude, p.base_longitude)
  FROM public.profiles p
  CROSS JOIN public.workshop_origin() o
  LEFT JOIN public.repair_jobs j ON j.technician_id = p.id
  WHERE p.unit_kind IS NOT NULL
  GROUP BY p.id, p.full_name, p.unit_kind, p.phone, p.email, p.base_pincode,
           p.base_latitude, p.base_longitude, p.service_radius_km, p.skills,
           p.handles_on_site, p.handles_pickup, p.commission_percent,
           p.max_open_jobs, p.on_duty, p.is_active, o.latitude, o.longitude
  -- Active first, then busiest: the roster is read to decide who to load next.
  ORDER BY p.is_active DESC, p.on_duty DESC, count(j.id) FILTER (WHERE j.status NOT IN ('delivered', 'cancelled')) DESC, p.full_name;
$$;

REVOKE ALL ON FUNCTION public.field_unit_roster() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.field_unit_roster() TO service_role;

-- ============================================================ assignment

/*
 * Assigns a job to a unit.
 *
 * Refuses by default when the unit is off duty or at capacity, and returns a reason
 * the console can show. `p_force` exists because a soft cap has to be overridable:
 * there is sometimes exactly one person who can do board-level work, and the job still
 * has to go somewhere. Forcing is a deliberate act with the reason already on screen,
 * not a silent default.
 *
 * `FOR UPDATE` on the unit row serialises two dispatchers assigning the last slot at
 * the same moment — the same reason `allocate_part_to_job` locks the inventory row.
 */
CREATE OR REPLACE FUNCTION public.assign_job_to_unit(
  p_job_id UUID,
  p_unit_id UUID,
  p_force BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_unit RECORD;
  v_open INTEGER;
  v_job_status job_status;
BEGIN
  SELECT status INTO v_job_status FROM public.repair_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_found');
  END IF;

  -- Assigning finished work would corrupt every workload count that reads from status.
  IF v_job_status IN ('delivered', 'cancelled') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_closed');
  END IF;

  SELECT id, full_name, unit_kind, is_active, on_duty, max_open_jobs
  INTO v_unit
  FROM public.profiles
  WHERE id = p_unit_id AND unit_kind IS NOT NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_not_found');
  END IF;

  -- Inactive is never forceable. It means the unit no longer works with the business,
  -- which is a different thing from being busy or off for the day.
  IF NOT v_unit.is_active THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_inactive');
  END IF;

  SELECT count(*) INTO v_open
  FROM public.repair_jobs
  WHERE technician_id = p_unit_id
    AND status NOT IN ('delivered', 'cancelled')
    -- Reassigning a job the unit already holds must not count against them twice.
    AND id <> p_job_id;

  IF NOT p_force THEN
    IF NOT v_unit.on_duty THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unit_off_duty', 'unit_name', v_unit.full_name);
    END IF;
    IF v_open >= v_unit.max_open_jobs THEN
      RETURN jsonb_build_object(
        'ok', false, 'error', 'unit_at_capacity',
        'unit_name', v_unit.full_name, 'open_jobs', v_open, 'max_open_jobs', v_unit.max_open_jobs
      );
    END IF;
  END IF;

  UPDATE public.repair_jobs
  SET technician_id = p_unit_id, updated_at = now()
  WHERE id = p_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'unit_name', v_unit.full_name,
    'unit_kind', v_unit.unit_kind,
    'open_jobs', v_open + 1,
    'max_open_jobs', v_unit.max_open_jobs,
    -- True when the caller knowingly went past a limit, so the UI can say so plainly
    -- instead of reporting an ordinary success.
    'forced', p_force AND (NOT v_unit.on_duty OR v_open >= v_unit.max_open_jobs)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_job_to_unit(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_job_to_unit(UUID, UUID, BOOLEAN) TO service_role;

/*
 * Today's availability toggle.
 *
 * Separate from `is_active` so that "on leave" does not mean "no longer works here" —
 * an inactive unit drops out of the roster and out of historical reporting, which is
 * not what anybody means when somebody takes a day off.
 */
CREATE OR REPLACE FUNCTION public.set_unit_duty(p_unit_id UUID, p_on_duty BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
  v_open INTEGER;
BEGIN
  UPDATE public.profiles
  SET on_duty = coalesce(p_on_duty, true), updated_at = now()
  WHERE id = p_unit_id AND unit_kind IS NOT NULL
  RETURNING full_name INTO v_name;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_not_found');
  END IF;

  SELECT count(*) INTO v_open
  FROM public.repair_jobs
  WHERE technician_id = p_unit_id AND status NOT IN ('delivered', 'cancelled');

  /*
   * Going off duty does not unassign anything. Those jobs are still theirs and still
   * somebody's problem — reported back so the console can say "3 open jobs are still
   * assigned to them" rather than letting work quietly go dark.
   */
  RETURN jsonb_build_object('ok', true, 'unit_name', v_name, 'on_duty', coalesce(p_on_duty, true), 'open_jobs', v_open);
END;
$$;

REVOKE ALL ON FUNCTION public.set_unit_duty(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_unit_duty(UUID, BOOLEAN) TO service_role;

SELECT 'Field units installed: technicians and partner vendors are dispatchable, jobs carry a location, and nearest matching explains every ranking.' AS status;
