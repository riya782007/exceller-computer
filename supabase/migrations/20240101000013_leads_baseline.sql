-- Website lead capture (baseline).
-- Run this after migrations 00000 through 00012.
--
-- WHY THIS EXISTS
--
-- `leads` is the table the estimator, the contact form and the dashboard inbox
-- all depend on, but nothing in the numbered migration chain ever created it —
-- it was only defined in `SETUP_PART_B.sql`, which SETUP_RUN_ORDER.md explicitly
-- tells you *not* to run. Migration 00012 then added
-- `bookings.lead_id REFERENCES public.leads(id)`, so on a by-the-book install
-- 00012 would fail outright on a missing relation.
--
-- Every statement here is idempotent. On the production database, where `leads`
-- was already created out-of-band, this migration changes nothing. Its purpose
-- is that a fresh project — a staging copy, or a restore after data loss —
-- reaches the same schema by following the documented run order.
--
-- The column set is deliberately identical to the one already in production, so
-- this cannot drift from the live table.

-- ============================================================ enums

-- Also absent from the numbered chain, and referenced by src/types/database.ts.
DO $$ BEGIN
  CREATE TYPE lead_status AS ENUM ('new', 'contacted', 'qualified', 'converted', 'lost');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE msg_channel AS ENUM ('whatsapp', 'sms', 'email', 'in_app');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================ leads

/*
 * A lead is an enquiry from someone who has not yet booked. `phone` is the only
 * required field: a visitor who abandons the estimator halfway is still worth
 * calling back, and demanding a full record would lose exactly the enquiries
 * this table exists to keep.
 *
 * Note this is *not* the same thing as a booking. A lead is "someone asked";
 * a booking is "someone chose a window". Keeping them separate means the
 * dashboard can distinguish work that needs chasing from work that is committed.
 */
CREATE TABLE IF NOT EXISTS public.leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT,
  phone TEXT NOT NULL,
  email TEXT,
  city TEXT,
  locality TEXT,
  device_type TEXT,
  brand TEXT,
  issue_summary TEXT,
  service_interest TEXT,
  estimated_value NUMERIC(10, 2),
  -- website_estimator | website_contact | ai_diagnostic | whatsapp | call
  source TEXT,
  channel msg_channel,
  status lead_status NOT NULL DEFAULT 'new',
  assigned_to UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Plain UUID, not a foreign key. The expanded CRM's `customers` table is not
  -- part of the numbered chain, so constraining to it here would make this
  -- migration fail on a fresh project. The FK is added below only where that
  -- table actually exists, which keeps production and staging consistent
  -- without making the baseline depend on a table it cannot guarantee.
  converted_customer_id UUID,
  converted_job_id UUID REFERENCES public.repair_jobs(id) ON DELETE SET NULL,
  lost_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Attach the customer FK only if the expanded CRM is installed. Guarded so
-- re-running is safe and so a fresh baseline install skips it silently.
DO $$ BEGIN
  IF to_regclass('public.customers') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint WHERE conname = 'leads_converted_customer_id_fkey'
     )
  THEN
    ALTER TABLE public.leads
      ADD CONSTRAINT leads_converted_customer_id_fkey
      FOREIGN KEY (converted_customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
  END IF;
END $$;

-- The inbox is ordered oldest-first within open statuses, and the dashboard
-- counts by status, so both columns are worth indexing.
CREATE INDEX IF NOT EXISTS idx_leads_status ON public.leads (status);
CREATE INDEX IF NOT EXISTS idx_leads_phone ON public.leads (phone);
CREATE INDEX IF NOT EXISTS idx_leads_created ON public.leads (created_at DESC);

-- ============================================================ RLS

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;

/*
 * No anonymous policy. Visitors submit through `captureLead`, a server action
 * running under the service role, which is also why the public forms cannot be
 * used to read anyone else's enquiry.
 *
 * Staff reads go through the service role too: the owner signs in with a console
 * access code rather than a Supabase account, so `auth.uid()` is NULL for them
 * and an `authenticated`-scoped policy would silently return zero rows. The
 * policy below therefore only matters for provisioned staff accounts, and the
 * console does not depend on it.
 */
DROP POLICY IF EXISTS "Staff read leads" ON public.leads;
CREATE POLICY "Staff read leads"
  ON public.leads FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS "Admins manage leads" ON public.leads;
CREATE POLICY "Admins manage leads"
  ON public.leads FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ============================================================ updated_at

DROP TRIGGER IF EXISTS leads_touch_updated_at ON public.leads;
CREATE TRIGGER leads_touch_updated_at
  BEFORE UPDATE ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

SELECT 'Leads baseline installed. The documented run order is now reproducible.' AS status;
