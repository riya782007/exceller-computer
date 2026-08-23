-- Payment records against invoices (Phase 3b).
-- Run this after migrations 00000 through 00014.
--
-- WHY THIS EXISTS
--
-- `invoices.payment_status` could already be set to 'partial', but no amount was
-- stored anywhere. So "partially paid" meant nothing: the owner could not tell
-- whether ₹500 or ₹5,000 of a ₹6,000 invoice had been collected, and the
-- dashboard's "money not yet collected" figure counted the whole invoice either
-- way. That figure is the one the owner plans cash flow around.
--
-- This also gives UPI collection somewhere to land. A UPI intent link costs
-- nothing per transaction — against roughly 2% to a payment gateway — but it has
-- no callback, so the payment has to be recorded deliberately along with its UTR
-- reference. That is the trade: no fee, one manual confirmation.
--
-- REUSES THE EXPANDED CRM'S SHAPE ON PURPOSE
--
-- `payments` and the `payment_method` enum are already defined in
-- `SETUP_PART_B.sql`, which the production database has (it is where `leads` and
-- `customers` came from). Creating a second, competing table here would split
-- payment history across two places depending on which script had been run.
-- Everything below is idempotent and matches Part B exactly, so this changes
-- nothing on production and lets a fresh project reach the same schema by
-- following the documented run order — the same reasoning as migration 00013.

-- ============================================================ enum

-- Values match SETUP_PART_B.sql exactly. Do not reorder or rename: an enum in use
-- cannot have values removed, and a mismatch here would diverge from production.
DO $$ BEGIN
  CREATE TYPE payment_method AS ENUM ('cash', 'upi', 'card', 'netbanking', 'cheque', 'credit');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================ payments

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE CASCADE,
  job_id UUID REFERENCES public.repair_jobs(id) ON DELETE SET NULL,
  amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
  method payment_method NOT NULL,
  -- UPI UTR, cheque number, card auth code. The only thread back to the bank
  -- statement when a customer disputes having paid.
  reference TEXT,
  is_deposit BOOLEAN NOT NULL DEFAULT false,
  received_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_payments_invoice ON public.payments (invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_job ON public.payments (job_id);
-- Supports the daily takings figure.
CREATE INDEX IF NOT EXISTS idx_payments_received ON public.payments (received_at DESC);

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

/*
 * No anonymous access. Payments are written by a server action under the service
 * role, and staff reads go the same way — the owner signs in with a console
 * access code rather than a Supabase account, so `auth.uid()` is NULL for them
 * and an `authenticated`-scoped policy silently returns zero rows. These policies
 * therefore only matter for provisioned staff accounts.
 */
DROP POLICY IF EXISTS "Staff read payments" ON public.payments;
CREATE POLICY "Staff read payments"
  ON public.payments FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS "Admins manage payments" ON public.payments;
CREATE POLICY "Admins manage payments"
  ON public.payments FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ============================================================ recompute helper

/*
 * Derives `invoices.payment_status` from what has actually been received.
 *
 * Status is computed, never set by hand, so it cannot drift from the payment rows
 * that justify it. 'cancelled' is left alone: a cancelled invoice with a payment
 * against it is a refund situation for a human, not something to quietly flip
 * back to paid.
 */
CREATE OR REPLACE FUNCTION public.recompute_invoice_payment_status(p_invoice_id UUID)
RETURNS payment_status
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total NUMERIC(10, 2);
  v_paid NUMERIC(10, 2);
  v_current payment_status;
  v_next payment_status;
BEGIN
  SELECT total, payment_status INTO v_total, v_current
  FROM public.invoices WHERE id = p_invoice_id;

  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_current = 'cancelled' THEN RETURN v_current; END IF;

  SELECT coalesce(sum(amount), 0) INTO v_paid
  FROM public.payments WHERE invoice_id = p_invoice_id;

  v_next := CASE
    WHEN v_paid <= 0 THEN 'pending'::payment_status
    -- Overpayment still counts as paid. Rounding a ₹1,999.50 bill to ₹2,000 is
    -- normal at a counter and must not leave the invoice looking unsettled.
    WHEN v_paid >= v_total THEN 'paid'::payment_status
    ELSE 'partial'::payment_status
  END;

  UPDATE public.invoices
  SET payment_status = v_next, updated_at = now()
  WHERE id = p_invoice_id;

  RETURN v_next;
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_invoice_payment_status(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recompute_invoice_payment_status(UUID) TO service_role;

-- ============================================================ record a payment

/*
 * Records money received and updates the invoice in one transaction.
 *
 * The invoice row is locked first. Two staff recording the same ₹3,000 at the
 * same moment would otherwise both read "nothing paid", both insert, and both
 * compute 'partial' — leaving ₹6,000 recorded against a ₹3,000 invoice with a
 * status that agreed with neither.
 */
CREATE OR REPLACE FUNCTION public.record_invoice_payment(
  p_invoice_id UUID,
  p_amount NUMERIC,
  p_method payment_method,
  p_reference TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_received_by UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total NUMERIC(10, 2);
  v_status payment_status;
  v_paid NUMERIC(10, 2);
  v_payment_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  -- FOR UPDATE serialises everyone recording against this invoice.
  SELECT total, payment_status INTO v_total, v_status
  FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invoice_cancelled');
  END IF;

  INSERT INTO public.payments (invoice_id, amount, method, reference, notes, received_by)
  VALUES (
    p_invoice_id,
    p_amount,
    p_method,
    nullif(trim(coalesce(p_reference, '')), ''),
    nullif(trim(coalesce(p_notes, '')), ''),
    p_received_by
  )
  RETURNING id INTO v_payment_id;

  v_status := public.recompute_invoice_payment_status(p_invoice_id);

  SELECT coalesce(sum(amount), 0) INTO v_paid
  FROM public.payments WHERE invoice_id = p_invoice_id;

  RETURN jsonb_build_object(
    'ok', true,
    'payment_id', v_payment_id,
    'status', v_status,
    'paid', v_paid,
    'total', v_total,
    -- Never negative: an overpayment leaves nothing outstanding, and a negative
    -- "balance due" on screen reads as the shop owing the customer.
    'balance', greatest(v_total - v_paid, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_invoice_payment(UUID, NUMERIC, payment_method, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_invoice_payment(UUID, NUMERIC, payment_method, TEXT, TEXT, UUID) TO service_role;

-- ============================================================ undo a payment

/*
 * Removes a payment and recomputes the invoice.
 *
 * A mistyped amount or a UTR pasted against the wrong invoice is an ordinary
 * mistake, and without this the only fix is editing the database by hand. Deletes
 * rather than reverses: this is a small workshop correcting its own typo minutes
 * later, not a ledger requiring immutable contra entries.
 */
CREATE OR REPLACE FUNCTION public.delete_invoice_payment(p_payment_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invoice_id UUID;
  v_status payment_status;
  v_paid NUMERIC(10, 2);
  v_total NUMERIC(10, 2);
BEGIN
  SELECT invoice_id INTO v_invoice_id FROM public.payments WHERE id = p_payment_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  DELETE FROM public.payments WHERE id = p_payment_id;

  IF v_invoice_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'status', NULL);
  END IF;

  v_status := public.recompute_invoice_payment_status(v_invoice_id);

  SELECT coalesce(sum(p.amount), 0), max(i.total)
  INTO v_paid, v_total
  FROM public.invoices i
  LEFT JOIN public.payments p ON p.invoice_id = i.id
  WHERE i.id = v_invoice_id;

  RETURN jsonb_build_object(
    'ok', true,
    'status', v_status,
    'paid', v_paid,
    'total', v_total,
    'balance', greatest(coalesce(v_total, 0) - coalesce(v_paid, 0), 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_invoice_payment(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_invoice_payment(UUID) TO service_role;

-- ============================================================ outstanding money

/*
 * What is genuinely still owed.
 *
 * The dashboard previously summed the full `total` of invoices marked 'pending'
 * and ignored 'partial' entirely — so a ₹6,000 invoice with ₹5,500 collected
 * contributed nothing, while a ₹6,000 invoice with ₹500 collected contributed the
 * whole ₹6,000. Both wrong, in opposite directions, on the one number the owner
 * plans cash flow around.
 *
 * Computed in SQL rather than by paging rows into the application, so it stays
 * correct as volume grows and cannot silently truncate at a page boundary.
 */
CREATE OR REPLACE FUNCTION public.outstanding_invoice_total()
RETURNS TABLE (invoice_count BIGINT, outstanding NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH balances AS (
    SELECT i.id,
           i.total - coalesce((SELECT sum(p.amount) FROM public.payments p WHERE p.invoice_id = i.id), 0) AS balance
    FROM public.invoices i
    WHERE i.payment_status IN ('pending', 'partial')
  )
  SELECT count(*)::BIGINT, coalesce(sum(balance), 0)::NUMERIC
  FROM balances
  -- An overpaid invoice still sitting as 'partial' would otherwise subtract from
  -- the total and understate what is owed.
  WHERE balance > 0;
$$;

REVOKE ALL ON FUNCTION public.outstanding_invoice_total() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outstanding_invoice_total() TO service_role;

-- ============================================================ backfill

/*
 * Aligns any invoice already marked 'paid' by hand with a payment record.
 *
 * Before this migration the status was set directly from a dropdown, so a paid
 * invoice has no rows to justify it. Left alone, the new "collected" figures would
 * report those invoices as unpaid and the owner would be told money was
 * outstanding that he had already banked.
 *
 * The synthetic rows are marked in `notes` so they are never mistaken for a real
 * reconciled receipt, and `reference` is deliberately left NULL because inventing
 * a UTR would be worse than admitting there is not one.
 */
INSERT INTO public.payments (invoice_id, amount, method, notes, received_at)
SELECT i.id, i.total, 'cash'::payment_method,
       'Backfilled from the old paid/unpaid dropdown. Method and reference unknown.',
       i.updated_at
FROM public.invoices i
WHERE i.payment_status = 'paid'
  AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.invoice_id = i.id);

SELECT 'Invoice payments installed: UPI-ready records, derived status, backfilled history.' AS status;
