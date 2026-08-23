-- Customer records without logins (Phase 4a).
-- Run this after migrations 00000 through 00015.
--
-- THE DEFECT THIS FIXES
--
-- `profiles.id` referenced `auth.users(id)`, so a customer record could only exist
-- if that person had a Supabase login. A walk-in repair customer will never sign
-- up for one. There was also no screen or action anywhere that created a customer.
--
-- Meanwhile `repair_jobs.customer_id` and `invoices.customer_id` are both NOT NULL
-- and point at `profiles`. The result: the customer dropdown on /admin/jobs/new was
-- permanently empty, `convert_booking_to_job()` returned 'no_customer' every single
-- time, and no repair job or invoice could be created at all. Every feature
-- upstream — the website agent, online booking, owner alerts — funnelled into that
-- dead end.
--
-- THE FIX, AND THE ONE REJECTED
--
-- `profiles` becomes a table of *people*. Those with a login have a matching
-- `auth.users` row; walk-in customers simply do not. Nothing else in the schema
-- moves: repair jobs, invoices, the conversion function and every existing join
-- keep working untouched.
--
-- The alternative was adopting the parallel `customers` table from
-- SETUP_PART_B.sql. Rejected: `repair_jobs.customer_id` and `invoices.customer_id`
-- would both have to be repointed — a destructive change to tables holding live
-- data — plus a rewrite of every join, every RLS policy, the whole invoice
-- pipeline and the booking conversion, to arrive at exactly the same capability.

-- ============================================================ decouple

/*
 * Drops the foreign key from profiles.id to auth.users.
 *
 * Found by looking it up rather than assuming `profiles_id_fkey`: the name depends
 * on how the table was created, and a DROP CONSTRAINT IF EXISTS on a guessed name
 * would silently succeed while changing nothing — leaving the defect in place and
 * the migration reporting success.
 *
 * The old constraint also carried ON DELETE CASCADE, so deleting a login used to
 * erase that person's profile. Losing that is an improvement: a customer's repair
 * and billing history should not disappear because an account was removed.
 */
DO $$
DECLARE
  v_constraint TEXT;
BEGIN
  SELECT conname INTO v_constraint
  FROM pg_constraint
  WHERE conrelid = 'public.profiles'::regclass
    AND contype = 'f'
    AND confrelid = 'auth.users'::regclass
  LIMIT 1;

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', v_constraint);
    RAISE NOTICE 'Dropped % — profiles no longer requires an auth user.', v_constraint;
  ELSE
    RAISE NOTICE 'profiles is already decoupled from auth.users.';
  END IF;
END $$;

-- The id was previously always supplied by the auth trigger, so it had no default.
-- Without one, every insert would have to invent a UUID in application code.
ALTER TABLE public.profiles ALTER COLUMN id SET DEFAULT gen_random_uuid();

-- Customer lookup is by phone everywhere: booking conversion, the agent's contact
-- capture, and the console's search.
CREATE INDEX IF NOT EXISTS idx_profiles_phone ON public.profiles (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_role_name ON public.profiles (role, full_name);

-- ============================================================ find or create

/*
 * One customer per phone number, atomically.
 *
 * Matching is on the canonical 10-digit form, so 9876543210, 919876543210 and
 * +91 98765 43210 all resolve to the same person. Doing this check in application
 * code left a race: two staff adding the same walk-in at the same moment created
 * two profiles, and `convert_booking_to_job()` would then refuse with
 * 'ambiguous_customer' forever after. Serialising on an advisory lock keyed to the
 * phone number makes that unreachable.
 *
 * Existing rows are enriched, never overwritten: a blank stored name is filled in
 * from a later booking, but a name already on file is not replaced by whatever a
 * customer typed into a web form at midnight.
 */
CREATE OR REPLACE FUNCTION public.upsert_customer(
  p_full_name TEXT,
  p_phone TEXT,
  p_email TEXT DEFAULT NULL,
  p_address TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_phone TEXT;
  v_name TEXT;
  v_id UUID;
  v_created BOOLEAN := false;
BEGIN
  v_phone := public.canonical_mobile(p_phone);
  IF v_phone !~ '^[6-9][0-9]{9}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_phone');
  END IF;

  v_name := nullif(trim(coalesce(p_full_name, '')), '');
  IF v_name IS NULL OR char_length(v_name) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;

  -- Serialise everyone touching this phone number for the rest of the transaction.
  PERFORM pg_advisory_xact_lock(hashtextextended('customer', 0), hashtextextended(v_phone, 0));

  SELECT p.id INTO v_id
  FROM public.profiles p
  WHERE p.role = 'customer'
    AND p.phone IS NOT NULL
    AND public.canonical_mobile(p.phone) = v_phone
  ORDER BY p.created_at
  LIMIT 1;

  IF v_id IS NULL THEN
    INSERT INTO public.profiles (full_name, phone, email, address, role)
    VALUES (
      v_name,
      v_phone,
      nullif(trim(coalesce(p_email, '')), ''),
      nullif(trim(coalesce(p_address, '')), ''),
      'customer'
    )
    RETURNING id INTO v_id;
    v_created := true;
  ELSE
    -- Fill gaps only.
    UPDATE public.profiles p
    SET full_name = CASE WHEN coalesce(trim(p.full_name), '') IN ('', 'New User') THEN v_name ELSE p.full_name END,
        email = coalesce(p.email, nullif(trim(coalesce(p_email, '')), '')),
        address = coalesce(p.address, nullif(trim(coalesce(p_address, '')), ''))
    WHERE p.id = v_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'created', v_created, 'phone', v_phone);
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_customer(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_customer(TEXT, TEXT, TEXT, TEXT) TO service_role;

-- ============================================================ booking → job

/*
 * Replaces the version in migration 00012, which refused to convert a booking
 * unless a customer profile already existed.
 *
 * That was the wrong call, and it was made on a misreading of the schema. A
 * booking already carries the customer's name, phone and address — supplied by
 * them, with recorded consent, which is a better source than anything typed at a
 * counter later. Refusing to proceed until somebody hand-created a profile turned
 * the main intake path into a dead end, and there was no screen to create one on
 * anyway.
 *
 * The customer is now found or created through `upsert_customer()`, so a booking
 * becomes a job in one click and the 'ambiguous_customer' branch is unreachable.
 * The address is carried across only for doorstep bookings, since a walk-in
 * customer never gave one.
 */
CREATE OR REPLACE FUNCTION public.convert_booking_to_job(p_booking_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.bookings;
  v_customer JSONB;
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

  v_customer := public.upsert_customer(
    v_booking.full_name,
    v_booking.phone,
    v_booking.email,
    -- Only doorstep bookings have an address worth keeping on the customer.
    CASE WHEN v_booking.mode <> 'walk_in'
      THEN nullif(concat_ws(', ', v_booking.address_line, v_booking.locality, v_booking.pincode), '')
      ELSE NULL END
  );

  IF coalesce((v_customer->>'ok')::BOOLEAN, false) IS NOT TRUE THEN
    -- Surfaces as invalid_phone or invalid_name, both of which point at the
    -- booking record rather than at a missing customer.
    RETURN jsonb_build_object('ok', false, 'error', coalesce(v_customer->>'error', 'customer_failed'));
  END IF;

  v_customer_id := (v_customer->>'id')::UUID;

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

  RETURN jsonb_build_object(
    'ok', true,
    'job_id', v_job_id,
    'job_card_number', v_job_card,
    'already', false,
    -- Lets the console say "and a new customer record was created", which is the
    -- difference between the owner trusting this and wondering what it just did.
    'customer_created', coalesce((v_customer->>'created')::BOOLEAN, false)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.convert_booking_to_job(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.convert_booking_to_job(UUID) TO service_role;

-- ============================================================ customer summary

/*
 * A customer's history in one query.
 *
 * Computed in SQL because the console needs it per customer: fetching every job
 * and invoice into the application to add them up would be three round trips and a
 * pile of rows to render two numbers.
 */
CREATE OR REPLACE FUNCTION public.customer_summary(p_customer_id UUID)
RETURNS TABLE (
  job_count BIGINT,
  open_job_count BIGINT,
  invoice_count BIGINT,
  lifetime_billed NUMERIC,
  outstanding NUMERIC,
  last_seen TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    (SELECT count(*) FROM public.repair_jobs j WHERE j.customer_id = p_customer_id),
    (SELECT count(*) FROM public.repair_jobs j
      WHERE j.customer_id = p_customer_id AND j.status NOT IN ('delivered', 'cancelled')),
    (SELECT count(*) FROM public.invoices i WHERE i.customer_id = p_customer_id),
    (SELECT coalesce(sum(i.total), 0) FROM public.invoices i
      WHERE i.customer_id = p_customer_id AND i.payment_status <> 'cancelled'),
    -- Balance rather than invoice total, so a part-paid bill is not counted whole.
    (SELECT coalesce(sum(greatest(
        i.total - coalesce((SELECT sum(pm.amount) FROM public.payments pm WHERE pm.invoice_id = i.id), 0), 0)), 0)
      FROM public.invoices i
      WHERE i.customer_id = p_customer_id AND i.payment_status IN ('pending', 'partial')),
    (SELECT max(j.created_at) FROM public.repair_jobs j WHERE j.customer_id = p_customer_id);
$$;

REVOKE ALL ON FUNCTION public.customer_summary(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_summary(UUID) TO service_role;

SELECT 'Customer records installed: profiles no longer need a login, bookings convert in one click.' AS status;
