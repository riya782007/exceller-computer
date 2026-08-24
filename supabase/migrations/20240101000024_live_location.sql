-- Live GPS sharing and a customer callback request (Phase 9).
-- Run this after migrations 00000 through 00023.
--
-- WHAT THIS IS FOR
--
-- The brief asked for GPS tracking so a customer can watch the technician approach,
-- and for voice communication. Native background GPS (Android 14/15 foreground
-- services, a Transistorsoft licence, two app-store listings) is the right answer
-- at marketplace scale. It is the wrong answer for a single workshop whose
-- technicians already carry a phone with a browser.
--
-- So sharing is opt-in, in the PWA, while the technician is looking at that job:
-- they tap "Share my location", the browser asks once, and pings land here. The
-- customer tracking page shows the last ping and an OpenStreetMap pin. No Google
-- Maps key, no SDK, no standing bill. When they tap Stop, or 25 minutes pass
-- without a ping, the pin disappears. Historical pings stay on the job card for
-- the shop and are not shown to the customer.
--
-- Voice is the shop number plus WhatsApp. Masked calling (Exotel) is a later paid
-- add-on; leaking a technician's personal mobile is never the fallback. The
-- customer calls the workshop, or taps "please call me" which buzzes the console
-- and (if configured) the owner's Telegram.
--
-- PRIVACY
--
-- A live coordinate is more sensitive than a booking address: it is where a person
-- is standing right now. So:
--
--   * Sharing is never on by default. A ping writes `location_share_until`.
--   * The customer token RPC returns one point, and only while that window is open
--     and the job is not cancelled or delivered.
--   * Pings older than 24 hours are deleted as new ones arrive.
--   * `anon` cannot read the table. The token function is the only public path.

ALTER TABLE public.repair_jobs
  ADD COLUMN IF NOT EXISTS location_share_until TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.job_location_pings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.repair_jobs (id) ON DELETE CASCADE,
  latitude NUMERIC(9, 6) NOT NULL
    CHECK (latitude BETWEEN -90 AND 90),
  longitude NUMERIC(9, 6) NOT NULL
    CHECK (longitude BETWEEN -180 AND 180),
  accuracy_metres INTEGER
    CHECK (accuracy_metres IS NULL OR accuracy_metres >= 0),
  recorded_by UUID REFERENCES public.profiles (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS job_location_pings_job_created_idx
  ON public.job_location_pings (job_id, created_at DESC);

ALTER TABLE public.job_location_pings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.job_location_pings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.job_location_pings TO service_role;

-- ============================================================ ping

CREATE OR REPLACE FUNCTION public.ping_job_location(
  p_job_id UUID,
  p_latitude NUMERIC,
  p_longitude NUMERIC,
  p_accuracy_metres INTEGER DEFAULT NULL,
  p_recorded_by UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status public.job_status;
  v_until TIMESTAMPTZ;
BEGIN
  IF p_job_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_job');
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude < -180 OR p_longitude > 180 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_coordinates');
  END IF;

  SELECT status INTO v_status
  FROM public.repair_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_status IN ('cancelled', 'delivered') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_closed');
  END IF;

  v_until := now() + interval '25 minutes';

  UPDATE public.repair_jobs
  SET location_share_until = v_until
  WHERE id = p_job_id;

  INSERT INTO public.job_location_pings (
    job_id, latitude, longitude, accuracy_metres, recorded_by
  ) VALUES (
    p_job_id, p_latitude, p_longitude, p_accuracy_metres, p_recorded_by
  );

  DELETE FROM public.job_location_pings
  WHERE job_id = p_job_id
    AND created_at < now() - interval '24 hours';

  DELETE FROM public.job_location_pings p
  WHERE p.job_id = p_job_id
    AND p.id NOT IN (
      SELECT id FROM public.job_location_pings
      WHERE job_id = p_job_id
      ORDER BY created_at DESC
      LIMIT 80
    );

  RETURN jsonb_build_object(
    'ok', true,
    'sharing_until', v_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ping_job_location(UUID, NUMERIC, NUMERIC, INTEGER, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ping_job_location(UUID, NUMERIC, NUMERIC, INTEGER, UUID)
  TO service_role;

-- ============================================================ stop sharing

CREATE OR REPLACE FUNCTION public.stop_job_location_share(p_job_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.repair_jobs
  SET location_share_until = now()
  WHERE id = p_job_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.stop_job_location_share(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stop_job_location_share(UUID) TO service_role;

-- ============================================================ customer read

CREATE OR REPLACE FUNCTION public.location_by_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job RECORD;
  v_ping RECORD;
BEGIN
  IF p_token IS NULL OR char_length(p_token) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid');
  END IF;

  SELECT
    id,
    status,
    location_share_until,
    track_token_revoked_at
  INTO v_job
  FROM public.repair_jobs
  WHERE track_token_hash = public.job_token_hash(p_token);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_job.track_token_revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'revoked');
  END IF;

  IF v_job.status IN ('cancelled', 'delivered')
     OR v_job.location_share_until IS NULL
     OR v_job.location_share_until <= now() THEN
    RETURN jsonb_build_object('ok', true, 'sharing', false);
  END IF;

  SELECT latitude, longitude, accuracy_metres, created_at
  INTO v_ping
  FROM public.job_location_pings
  WHERE job_id = v_job.id
  ORDER BY created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'sharing', false);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'sharing', true,
    'latitude', v_ping.latitude,
    'longitude', v_ping.longitude,
    'accuracy_metres', v_ping.accuracy_metres,
    'recorded_at', v_ping.created_at,
    'sharing_until', v_job.location_share_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.location_by_token(TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.location_by_token(TEXT) TO anon, service_role;

-- ============================================================ callback

CREATE OR REPLACE FUNCTION public.request_callback_by_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job RECORD;
  v_id UUID;
  v_dedupe TEXT;
BEGIN
  IF p_token IS NULL OR char_length(p_token) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid');
  END IF;

  SELECT
    id,
    job_card_number,
    status,
    track_token_revoked_at
  INTO v_job
  FROM public.repair_jobs
  WHERE track_token_hash = public.job_token_hash(p_token);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_job.track_token_revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'revoked');
  END IF;

  IF v_job.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_cancelled');
  END IF;

  -- One request per job per hour. A second tap in the same hour is a no-op
  -- success so the customer is not told to try again for something already queued.
  v_dedupe := 'callback:' || v_job.id::text || ':' || to_char(date_trunc('hour', now()), 'YYYYMMDDHH24');

  v_id := public.create_notification(
    'callback_requested',
    'Please call ' || v_job.job_card_number,
    'The customer tapped “please call me” on their tracking page.',
    '/admin/jobs/' || v_job.id::text,
    'warning',
    'repair_jobs',
    v_job.id,
    v_dedupe
  );

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', v_id IS NULL,
    'job_id', v_job.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.request_callback_by_token(TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.request_callback_by_token(TEXT) TO anon, service_role;
