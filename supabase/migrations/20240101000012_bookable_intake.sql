-- Bookable repair intake (Phase 1a).
-- Run this after migrations 00000 through 00011.
--
-- Design notes:
--   * A booking is a *request for a time window*, not a promise. Staff confirm
--     it. Promising a slot the bench cannot honour damages trust more than
--     asking the customer to wait for confirmation.
--   * No payment is collected here. Exeller quotes only after diagnosis, so
--     charging at booking would contradict the approval-first promise. Payment
--     is attached to the invoice instead.
--   * Consent is itemised per purpose rather than bundled, which is what the
--     DPDP Rules 2025 require of a data fiduciary.
--   * PostGIS is deliberately NOT enabled here. Nothing writes coordinates yet,
--     and installing it into `public` would publish several hundred functions
--     through the REST API. It belongs in the dispatch phase that needs it.
--     `latitude`/`longitude` are plain numerics so that phase is additive.

-- ============================================================ enums

DO $$ BEGIN
  CREATE TYPE booking_status AS ENUM (
    'requested',   -- customer submitted, awaiting staff confirmation
    'confirmed',   -- staff accepted the window
    'converted',   -- became a repair job
    'cancelled',
    'no_show'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE service_mode AS ENUM ('walk_in', 'pickup_drop', 'on_site');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================ helpers

/*
 * One canonical phone shape for the whole table: bare 10 digits.
 *
 * Without this the same person is stored as 9876543210, 919876543210 and
 * +919876543210, which silently defeats duplicate detection and lets one
 * customer consume the same window three times.
 */
CREATE OR REPLACE FUNCTION public.canonical_mobile(p_raw TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT right(regexp_replace(coalesce(p_raw, ''), '\D', '', 'g'), 10);
$$;

-- ============================================================ serviceable areas

-- Editable by the owner without a deploy, so coverage can change with capacity.
CREATE TABLE IF NOT EXISTS public.service_pincodes (
  pincode TEXT PRIMARY KEY CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  area_name TEXT NOT NULL CHECK (char_length(area_name) BETWEEN 2 AND 80),
  supports_pickup BOOLEAN NOT NULL DEFAULT true,
  supports_on_site BOOLEAN NOT NULL DEFAULT false,
  pickup_fee NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (pickup_fee >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.service_pincodes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read active service areas" ON public.service_pincodes;
CREATE POLICY "Public can read active service areas"
  ON public.service_pincodes FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Admins manage service areas" ON public.service_pincodes;
CREATE POLICY "Admins manage service areas"
  ON public.service_pincodes FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

INSERT INTO public.service_pincodes (pincode, area_name, supports_pickup, supports_on_site)
VALUES
  ('110059', 'Dwarka Mor / Sewak Park', true, true),
  ('110045', 'Dwarka',                  true, true),
  ('110046', 'Uttam Nagar',             true, true),
  ('110058', 'Janakpuri',               true, true),
  ('110043', 'Najafgarh',               true, false),
  ('110078', 'Dwarka Sector 12',        true, false)
ON CONFLICT (pincode) DO NOTHING;

-- ============================================================ capacity

-- How many bookings the bench can absorb in one window, per mode. Kept in the
-- database so the owner can throttle demand during a backlog.
--
-- Known limitation: capacity is per mode, so one window can hold the walk-in
-- allowance *plus* the pickup allowance. The bench is shared. A combined cap is
-- deferred until there is real volume to calibrate it against.
CREATE TABLE IF NOT EXISTS public.booking_capacity (
  mode service_mode PRIMARY KEY,
  max_per_slot INTEGER NOT NULL DEFAULT 4 CHECK (max_per_slot BETWEEN 0 AND 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.booking_capacity ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read capacity" ON public.booking_capacity;
CREATE POLICY "Public can read capacity"
  ON public.booking_capacity FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins manage capacity" ON public.booking_capacity;
CREATE POLICY "Admins manage capacity"
  ON public.booking_capacity FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

INSERT INTO public.booking_capacity (mode, max_per_slot) VALUES
  ('walk_in', 6),
  ('pickup_drop', 4),
  ('on_site', 2)
ON CONFLICT (mode) DO NOTHING;

-- ============================================================ bookings

CREATE SEQUENCE IF NOT EXISTS booking_reference_seq START WITH 1;

CREATE TABLE IF NOT EXISTS public.bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT UNIQUE NOT NULL
    DEFAULT 'EXB-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('booking_reference_seq')::text, 4, '0'),

  -- Contact. Phone is stored canonically as bare 10 digits.
  full_name TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 100),
  phone TEXT NOT NULL CHECK (phone ~ '^[6-9][0-9]{9}$'),
  email TEXT CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),

  -- What is wrong
  service_slug TEXT CHECK (service_slug IS NULL OR char_length(service_slug) <= 120),
  device_type TEXT NOT NULL DEFAULT 'laptop' CHECK (char_length(device_type) <= 40),
  device_brand TEXT CHECK (device_brand IS NULL OR char_length(device_brand) <= 60),
  device_model TEXT CHECK (device_model IS NULL OR char_length(device_model) <= 120),
  issue_summary TEXT CHECK (issue_summary IS NULL OR char_length(issue_summary) <= 1000),

  -- How and where
  mode service_mode NOT NULL DEFAULT 'walk_in',
  address_line TEXT CHECK (address_line IS NULL OR char_length(address_line) <= 300),
  locality TEXT CHECK (locality IS NULL OR char_length(locality) <= 120),
  pincode TEXT CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  city TEXT NOT NULL DEFAULT 'New Delhi' CHECK (char_length(city) <= 80),
  -- Reserved for the dispatch phase; no writer yet.
  latitude NUMERIC(9, 6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  longitude NUMERIC(9, 6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),

  -- When. The application resolves the window from an opaque key, but the shape
  -- is constrained here too so no other writer can store an arbitrary span.
  slot_start TIMESTAMPTZ NOT NULL,
  slot_end TIMESTAMPTZ NOT NULL,
  CONSTRAINT bookings_slot_is_two_hours CHECK (slot_end = slot_start + interval '2 hours'),

  -- Lifecycle
  status booking_status NOT NULL DEFAULT 'requested',
  staff_note TEXT CHECK (staff_note IS NULL OR char_length(staff_note) <= 1000),
  cancel_reason TEXT CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
  confirmed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  converted_at TIMESTAMPTZ,
  converted_job_id UUID REFERENCES public.repair_jobs(id) ON DELETE SET NULL,
  lead_id UUID REFERENCES public.leads(id) ON DELETE SET NULL,

  -- DPDP: itemised consent, recorded per purpose rather than bundled.
  consent_service BOOLEAN NOT NULL DEFAULT false,
  consent_marketing BOOLEAN NOT NULL DEFAULT false,
  consent_recorded_at TIMESTAMPTZ,
  -- Marketing consent can be withdrawn later; the change is timestamped so the
  -- withdrawal is evidenced rather than silently overwritten.
  marketing_changed_at TIMESTAMPTZ,
  CONSTRAINT bookings_requires_service_consent CHECK (consent_service = true),

  source TEXT NOT NULL DEFAULT 'website_booking' CHECK (char_length(source) <= 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Doorstep modes need somewhere to go.
ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_doorstep_needs_address;
ALTER TABLE public.bookings ADD CONSTRAINT bookings_doorstep_needs_address CHECK (
  mode = 'walk_in' OR (address_line IS NOT NULL AND pincode IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_bookings_slot ON public.bookings (slot_start, status);
CREATE INDEX IF NOT EXISTS idx_bookings_status_created ON public.bookings (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_phone ON public.bookings (phone);
-- Supports the duplicate lookup inside create_booking.
CREATE INDEX IF NOT EXISTS idx_bookings_phone_slot ON public.bookings (phone, slot_start);

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

-- Anonymous visitors must not read or write this table directly; inserts go
-- through create_booking() under the service role, reads are staff-only.
DROP POLICY IF EXISTS "Staff read bookings" ON public.bookings;
CREATE POLICY "Staff read bookings"
  ON public.bookings FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS "Admins manage bookings" ON public.bookings;
CREATE POLICY "Admins manage bookings"
  ON public.bookings FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE OR REPLACE FUNCTION public.bookings_touch_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS bookings_touch_updated_at ON public.bookings;
CREATE TRIGGER bookings_touch_updated_at
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_touch_updated_at();

-- ============================================================ availability

-- How many slots are taken, so the picker can grey out full windows. Returns
-- counts only — no personal data — and the range is clamped so it cannot be
-- used to scan the table.
CREATE OR REPLACE FUNCTION public.booking_slot_usage(
  p_mode service_mode,
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS TABLE (slot_start TIMESTAMPTZ, taken BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.slot_start, count(*) AS taken
  FROM public.bookings b
  WHERE b.mode = p_mode
    AND b.status IN ('requested', 'confirmed')
    AND b.slot_start >= p_from
    AND b.slot_start < least(p_to, p_from + interval '60 days')
  GROUP BY b.slot_start;
$$;

-- Supabase grants EXECUTE on new public functions to anon/authenticated by
-- default, and REVOKE ... FROM PUBLIC does not remove an explicit grant, so
-- these roles must be named.
REVOKE ALL ON FUNCTION public.booking_slot_usage(service_mode, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_slot_usage(service_mode, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- ============================================================ create_booking

/*
 * Race-safe booking creation.
 *
 * Two customers can hit "confirm" on the last slot at the same moment. A
 * count-then-insert in application code would let both through, so the capacity
 * check and the insert happen inside one transaction guarded by an advisory
 * lock keyed on (mode, slot_start). The key uses the epoch rather than a text
 * rendering of the timestamp, because ::text depends on the session TimeZone
 * and two sessions would otherwise take different locks for the same window.
 *
 * Takes jsonb so the signature stays manageable; the caller validates shape
 * with Zod first and this re-validates the security-relevant parts.
 */
CREATE OR REPLACE FUNCTION public.create_booking(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode service_mode;
  v_slot_start TIMESTAMPTZ;
  v_slot_end TIMESTAMPTZ;
  v_pincode TEXT;
  v_phone TEXT;
  v_capacity INTEGER;
  v_taken INTEGER;
  v_duplicate UUID;
  v_id UUID;
  v_reference TEXT;
BEGIN
  v_mode := (payload->>'mode')::service_mode;
  v_slot_start := (payload->>'slot_start')::TIMESTAMPTZ;
  v_slot_end := (payload->>'slot_end')::TIMESTAMPTZ;
  v_pincode := nullif(payload->>'pincode', '');
  v_phone := public.canonical_mobile(payload->>'phone');

  IF v_phone !~ '^[6-9][0-9]{9}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_phone');
  END IF;

  IF v_slot_start IS NULL OR v_slot_end IS NULL
     OR v_slot_end <> v_slot_start + interval '2 hours' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_slot');
  END IF;

  -- A slot in the past is always a client bug or a stale page.
  IF v_slot_start < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'slot_in_past');
  END IF;

  -- Doorstep modes must be inside a serviceable, active area.
  IF v_mode <> 'walk_in' THEN
    IF v_pincode IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pincode_required');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.service_pincodes sp
      WHERE sp.pincode = v_pincode
        AND sp.is_active
        AND ((v_mode = 'pickup_drop' AND sp.supports_pickup)
          OR (v_mode = 'on_site' AND sp.supports_on_site))
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'area_not_served');
    END IF;
  END IF;

  -- Serialise everyone competing for this exact window.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_mode::text, 0),
    extract(epoch FROM v_slot_start)::BIGINT
  );

  -- Checked BEFORE capacity: a retried or double-tapped request has already
  -- consumed a unit of capacity, so testing capacity first would tell the
  -- customer the slot is full while they are holding a booking for it.
  SELECT b.id, b.reference INTO v_duplicate, v_reference
  FROM public.bookings b
  WHERE b.phone = v_phone
    AND b.slot_start = v_slot_start
    AND b.status IN ('requested', 'confirmed')
  LIMIT 1;

  IF v_duplicate IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'id', v_duplicate, 'reference', v_reference, 'duplicate', true);
  END IF;

  SELECT max_per_slot INTO v_capacity FROM public.booking_capacity WHERE mode = v_mode;
  v_capacity := coalesce(v_capacity, 0);

  IF v_capacity <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'mode_unavailable');
  END IF;

  SELECT count(*) INTO v_taken
  FROM public.bookings b
  WHERE b.mode = v_mode
    AND b.slot_start = v_slot_start
    AND b.status IN ('requested', 'confirmed');

  IF v_taken >= v_capacity THEN
    RETURN jsonb_build_object('ok', false, 'error', 'slot_full');
  END IF;

  INSERT INTO public.bookings (
    full_name, phone, email,
    service_slug, device_type, device_brand, device_model, issue_summary,
    mode, address_line, locality, pincode,
    slot_start, slot_end,
    consent_service, consent_marketing, consent_recorded_at,
    source
  ) VALUES (
    payload->>'full_name',
    v_phone,
    nullif(payload->>'email', ''),
    nullif(payload->>'service_slug', ''),
    coalesce(nullif(payload->>'device_type', ''), 'laptop'),
    nullif(payload->>'device_brand', ''),
    nullif(payload->>'device_model', ''),
    nullif(payload->>'issue_summary', ''),
    v_mode,
    nullif(payload->>'address_line', ''),
    nullif(payload->>'locality', ''),
    v_pincode,
    v_slot_start,
    v_slot_end,
    coalesce((payload->>'consent_service')::BOOLEAN, false),
    coalesce((payload->>'consent_marketing')::BOOLEAN, false),
    now(),
    coalesce(nullif(payload->>'source', ''), 'website_booking')
  )
  RETURNING id, reference INTO v_id, v_reference;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'reference', v_reference, 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION public.create_booking(JSONB) FROM PUBLIC, anon, authenticated;
-- Server-side only. The public flow goes through a validated server action that
-- resolves the window itself, so a direct caller must never reach this.
GRANT EXECUTE ON FUNCTION public.create_booking(JSONB) TO service_role;

-- ============================================================ status changes

CREATE OR REPLACE FUNCTION public.transition_booking_status(
  p_booking_id UUID,
  p_new_status booking_status,
  p_reason TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current booking_status;
  v_valid BOOLEAN;
BEGIN
  SELECT status INTO v_current FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;

  v_valid := CASE
    WHEN v_current = 'requested' AND p_new_status IN ('confirmed', 'cancelled') THEN true
    WHEN v_current = 'confirmed' AND p_new_status IN ('converted', 'cancelled', 'no_show') THEN true
    ELSE false
  END;

  IF NOT v_valid THEN
    RAISE EXCEPTION 'Cannot move a % booking to %', v_current, p_new_status;
  END IF;

  UPDATE public.bookings
  SET status = p_new_status,
      confirmed_at = CASE WHEN p_new_status = 'confirmed' THEN now() ELSE confirmed_at END,
      cancelled_at = CASE WHEN p_new_status = 'cancelled' THEN now() ELSE cancelled_at END,
      converted_at = CASE WHEN p_new_status = 'converted' THEN now() ELSE converted_at END,
      cancel_reason = CASE WHEN p_new_status IN ('cancelled', 'no_show') THEN p_reason ELSE cancel_reason END
  WHERE id = p_booking_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_booking_status(UUID, booking_status, TEXT) FROM PUBLIC, anon, authenticated;
-- Authorisation lives in the server action (requireRole('admin')); no client
-- role may drive another customer's booking through its lifecycle.
GRANT EXECUTE ON FUNCTION public.transition_booking_status(UUID, booking_status, TEXT) TO service_role;

-- ============================================================ reschedule

/*
 * Moving a booking has to respect capacity too, otherwise staff can quietly
 * overfill a window that create_booking would have refused. Same advisory lock,
 * same counting rule, and it reports whether the row actually moved so the
 * caller cannot claim success on a no-op.
 */
CREATE OR REPLACE FUNCTION public.reschedule_booking(
  p_booking_id UUID,
  p_slot_start TIMESTAMPTZ,
  p_slot_end TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode service_mode;
  v_status booking_status;
  v_capacity INTEGER;
  v_taken INTEGER;
BEGIN
  IF p_slot_end <> p_slot_start + interval '2 hours' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_slot');
  END IF;

  SELECT mode, status INTO v_mode, v_status
  FROM public.bookings WHERE id = p_booking_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_status NOT IN ('requested', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_open');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_mode::text, 0),
    extract(epoch FROM p_slot_start)::BIGINT
  );

  SELECT max_per_slot INTO v_capacity FROM public.booking_capacity WHERE mode = v_mode;

  SELECT count(*) INTO v_taken
  FROM public.bookings b
  WHERE b.mode = v_mode
    AND b.slot_start = p_slot_start
    AND b.status IN ('requested', 'confirmed')
    AND b.id <> p_booking_id;

  IF v_taken >= coalesce(v_capacity, 0) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'slot_full');
  END IF;

  UPDATE public.bookings
  SET slot_start = p_slot_start, slot_end = p_slot_end
  WHERE id = p_booking_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_booking(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reschedule_booking(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- ============================================================ convert to job

/*
 * Booking to repair job, atomically.
 *
 * `repair_jobs.customer_id` is NOT NULL and references profiles, but a booking
 * is made by an anonymous visitor with no profile. Matching happens on the
 * canonical 10-digit phone *in the database*, and an ambiguous match fails
 * loudly rather than attaching one customer's device to another's record.
 *
 * Doing the insert, the status transition and the link in one function makes a
 * double-click idempotent — previously two clicks could create two jobs.
 */
CREATE OR REPLACE FUNCTION public.convert_booking_to_job(p_booking_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.bookings;
  v_match_count INTEGER;
  v_customer_id UUID;
  v_job_id UUID;
  v_job_card TEXT;
BEGIN
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- Already converted: return the existing job so a retry is harmless.
  IF v_booking.status = 'converted' AND v_booking.converted_job_id IS NOT NULL THEN
    SELECT job_card_number INTO v_job_card FROM public.repair_jobs WHERE id = v_booking.converted_job_id;
    RETURN jsonb_build_object('ok', true, 'job_id', v_booking.converted_job_id,
                              'job_card_number', v_job_card, 'already', true);
  END IF;

  IF v_booking.status <> 'confirmed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_confirmed');
  END IF;

  SELECT count(*), min(p.id) INTO v_match_count, v_customer_id
  FROM public.profiles p
  WHERE p.phone IS NOT NULL
    AND public.canonical_mobile(p.phone) = v_booking.phone;

  IF v_match_count = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_customer');
  END IF;
  IF v_match_count > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ambiguous_customer');
  END IF;

  INSERT INTO public.repair_jobs (
    customer_id, device_type, device_brand, device_model, reported_fault, notes
  ) VALUES (
    v_customer_id,
    v_booking.device_type,
    coalesce(nullif(v_booking.device_brand, ''), 'Unknown'),
    v_booking.device_model,
    coalesce(
      nullif(trim(v_booking.issue_summary), ''),
      replace(coalesce(v_booking.service_slug, ''), '-', ' '),
      'Reported at booking; awaiting diagnosis'
    ),
    concat_ws(E'\n',
      'Created from booking ' || v_booking.reference,
      'Service option: ' || v_booking.mode::text,
      nullif(concat_ws(', ', v_booking.address_line, v_booking.locality, v_booking.pincode), '')
    )
  )
  RETURNING id, job_card_number INTO v_job_id, v_job_card;

  UPDATE public.bookings
  SET status = 'converted', converted_at = now(), converted_job_id = v_job_id
  WHERE id = p_booking_id;

  RETURN jsonb_build_object('ok', true, 'job_id', v_job_id,
                            'job_card_number', v_job_card, 'already', false);
END;
$$;

REVOKE ALL ON FUNCTION public.convert_booking_to_job(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.convert_booking_to_job(UUID) TO service_role;

-- ============================================================ retention

/*
 * DPDP purpose-limited retention. Bookings hold names, phone numbers and home
 * addresses, so closed records are anonymised once they can no longer serve the
 * purpose they were collected for. Converted bookings keep their link to the
 * repair job, which has its own retention under tax rules.
 *
 * Run from a scheduled job (pg_cron or an external scheduler).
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

SELECT 'Bookable intake installed: service areas, capacity, bookings, conversion.' AS status;
