-- Razorpay payment links and self-reconciling settlement (Phase 8).
-- Run this after migrations 00000 through 00022.
--
-- WHAT THIS ADDS, AND WHAT IT DOES NOT REPLACE
--
-- Migration 00015 built collection by UPI intent link: the customer taps, their UPI app
-- opens with the amount filled in, money moves bank-to-bank into the owner's account,
-- and the owner types the UTR into the console. Fee: **zero**. Cost: somebody has to
-- reconcile it by hand, because a UPI intent link has no callback.
--
-- This adds a Razorpay payment link as a second option, not a replacement. Razorpay
-- reconciles itself through a webhook, accepts cards, netbanking and EMI, and works
-- when the customer is not standing in the shop. It charges a platform fee of roughly
-- 2% plus 18% GST on that fee — including on UPI. The *network* MDR on bank-to-bank UPI
-- is zero by government mandate, but a gateway's platform fee is a separate charge and
-- is not zero, so "UPI through Razorpay" is not free.
--
-- Both paths therefore stay, and the console shows the cost of each at the moment the
-- owner chooses. On a ₹1,200 screen repair the customer is standing at the counter and
-- the free intent link is obviously right. On an ₹18,000 motherboard job where EMI is
-- what closes the sale, ~₹425 of fee is worth paying.
--
-- WHY PAYMENT LINKS AND NOT EMBEDDED CHECKOUT
--
-- A payment link is created server-side and opened by the customer on Razorpay's own
-- hosted page. No card data ever touches this domain, no client-side SDK is loaded, and
-- the link works when pasted into WhatsApp — which is how this shop already talks to its
-- customers. Embedded checkout would add a script, a client integration to keep working,
-- and card data in our page context, in exchange for a slightly shorter journey.
--
-- IDEMPOTENCY IS THE WHOLE PROBLEM
--
-- Razorpay retries webhooks. A delivery can arrive twice, or out of order, or hours
-- late. Crediting a payment twice would overstate what a customer has paid and
-- understate what they owe, which is the single worst class of bug in this file.
--
-- So there are two independent guards:
--
--   1. `webhook_events (provider, provider_event_id)` is already UNIQUE from migration
--      00008. The route refuses to process an event id it has seen.
--   2. `payments.gateway_payment_id` is UNIQUE here. Even if guard 1 were bypassed
--      entirely, the second credit for the same Razorpay payment cannot be written.
--
-- Guard 2 is the one that matters, because it is enforced by the database rather than by
-- application flow.

-- ============================================================ gateway identity

/*
 * The gateway's own payment id, recorded against the money it produced.
 *
 * UNIQUE, and nullable: cash, cheque and UPI-intent payments have no gateway id, and
 * Postgres allows any number of NULLs in a unique index. This one column is what makes
 * double-crediting physically impossible rather than merely unlikely.
 */
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT;

DO $$ BEGIN
  ALTER TABLE public.payments
    ADD CONSTRAINT payments_gateway_payment_id_key UNIQUE (gateway_payment_id);
EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL; END $$;

-- ============================================================ the order

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  invoice_id UUID NOT NULL REFERENCES public.invoices (id) ON DELETE CASCADE,
  -- Denormalised so the tracking page can find a link from a job without a join
  -- through invoices. Nullable because an invoice need not be tied to a repair.
  job_id UUID REFERENCES public.repair_jobs (id) ON DELETE SET NULL,

  /*
   * Razorpay's payment link id, e.g. `plink_ABC123`. UNIQUE so a retried creation
   * cannot leave two rows pointing at one link, and so the webhook can find the order
   * from the payload without guessing.
   */
  gateway_link_id TEXT NOT NULL UNIQUE,
  short_url TEXT NOT NULL,

  /*
   * Stored in paise, as an integer, because that is what Razorpay speaks and because
   * money should never pass through a floating-point value. Converted to rupees exactly
   * once, in SQL, using NUMERIC division.
   */
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),

  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'paid', 'cancelled', 'expired')),

  /*
   * The exact method string Razorpay reported — 'upi', 'card', 'netbanking', 'wallet',
   * 'emi', 'paylater' and so on.
   *
   * Kept because `payment_method` is a coarser enum that has no 'wallet' or 'emi' value,
   * and extending it would need `ALTER TYPE ... ADD VALUE`, which cannot be used in the
   * transaction that adds it. Rather than lose the truth, the enum gets a conservative
   * mapping and this column keeps what actually happened.
   */
  gateway_method TEXT,
  gateway_payment_id TEXT,

  -- Null for the owner's access-code session, which has no profiles row.
  created_by UUID REFERENCES public.profiles (id) ON DELETE SET NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_invoice
  ON public.payment_orders (invoice_id, created_at DESC);

-- Finding the one live link for a job is the tracking page's hot query.
CREATE INDEX IF NOT EXISTS idx_payment_orders_live
  ON public.payment_orders (job_id)
  WHERE status = 'created';

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;

/*
 * No policies. A row here ties an amount owed to an invoice and a customer's job, and
 * the `short_url` is a live instruction to pay. Everything reaches it through a function
 * that has already established who is asking, or through the job's tracking token.
 */

-- ============================================================ settlement

/*
 * Credits a Razorpay payment against its invoice, exactly once.
 *
 * Deliberately does NOT call `record_invoice_payment()` from migration 00015, even
 * though that would be the obvious reuse. That function's INSERT does not carry
 * `gateway_payment_id`, and adding a parameter to it would not replace it — Postgres
 * would create a second, overloaded function, and every existing six-argument call
 * would then be ambiguous and fail. Reopening a working money function to add a column
 * is not worth that risk.
 *
 * What IS reused is the part that matters: `recompute_invoice_payment_status()` derives
 * the invoice's status from the sum of its payments under lock. That logic is not
 * duplicated here, so the two paths can never disagree about whether an invoice is paid.
 *
 * Lock order is orders → invoices, consistently. Nothing in this schema locks invoices
 * before orders, so there is no cycle to deadlock on.
 *
 * The notification is not raised here either: migration 00018 already has
 * `trg_notify_payment` on INSERT INTO payments, so writing the payment row raises the
 * alert as a consequence. One source of truth for "money landed".
 */
CREATE OR REPLACE FUNCTION public.settle_payment_order(
  p_gateway_link_id TEXT,
  p_gateway_payment_id TEXT,
  p_amount_paise BIGINT,
  p_gateway_method TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_invoice_id UUID;
  v_job_id UUID;
  v_order_status TEXT;
  v_invoice_status payment_status;
  v_amount NUMERIC(10, 2);
  v_method payment_method;
  v_payment_id UUID;
  v_new_status payment_status;
  v_paid NUMERIC;
  v_total NUMERIC;
BEGIN
  IF p_gateway_link_id IS NULL OR p_gateway_payment_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_identifiers');
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  -- Scalars, not a RECORD: a link id we do not recognise is an ordinary case, and a
  -- RECORD left unassigned by a zero-row SELECT raises on field access. That bug cost
  -- us a live outage in migration 00019 and is not repeated here.
  SELECT o.id, o.invoice_id, o.job_id, o.status
  INTO v_order_id, v_invoice_id, v_job_id, v_order_status
  FROM public.payment_orders o
  WHERE o.gateway_link_id = p_gateway_link_id
  FOR UPDATE;

  IF v_order_id IS NULL THEN
    -- A real payment for a link this database does not know about. Reported rather than
    -- swallowed: it means a link was created outside this system, and the money still
    -- needs recording by hand.
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_link');
  END IF;

  -- Exact division, no float. 123450 paise becomes 1234.50 rupees.
  v_amount := (p_amount_paise::NUMERIC / 100)::NUMERIC(10, 2);

  /*
   * Razorpay's method vocabulary is wider than ours. Mapped conservatively, with the
   * exact string kept on the order row and repeated in the payment note, so nothing is
   * lost even where the enum is coarse.
   */
  v_method := CASE lower(coalesce(p_gateway_method, ''))
    WHEN 'upi'         THEN 'upi'
    WHEN 'card'        THEN 'card'
    WHEN 'netbanking'  THEN 'netbanking'
    WHEN 'bank_transfer' THEN 'netbanking'
    -- EMI and pay-later settle over card rails; 'wallet' has no closer match.
    WHEN 'emi'          THEN 'card'
    WHEN 'cardless_emi' THEN 'card'
    WHEN 'paylater'     THEN 'card'
    WHEN 'wallet'       THEN 'card'
    ELSE 'card'
  END::payment_method;

  SELECT i.payment_status, i.total INTO v_invoice_status, v_total
  FROM public.invoices i WHERE i.id = v_invoice_id FOR UPDATE;

  IF v_invoice_status = 'cancelled' THEN
    -- Money arrived against a cancelled invoice. Not credited automatically: that needs
    -- a human decision about a refund, and the order is left for the console to show.
    RETURN jsonb_build_object('ok', false, 'error', 'invoice_cancelled', 'amount', v_amount);
  END IF;

  /*
   * The idempotency point. If this gateway payment id has already produced a payment
   * row, the unique index makes the insert a no-op and `v_payment_id` stays NULL.
   */
  INSERT INTO public.payments (invoice_id, job_id, amount, method, reference, notes, gateway_payment_id)
  VALUES (
    v_invoice_id,
    v_job_id,
    v_amount,
    v_method,
    p_gateway_payment_id,
    'Razorpay' || coalesce(' · ' || p_gateway_method, '') || ' · link ' || p_gateway_link_id,
    p_gateway_payment_id
  )
  ON CONFLICT (gateway_payment_id) DO NOTHING
  RETURNING id INTO v_payment_id;

  IF v_payment_id IS NULL THEN
    /*
     * Already credited by an earlier delivery of this webhook.
     *
     * The status is still recomputed, and the order still marked paid. An earlier
     * delivery could have inserted the payment row and then failed before either — and
     * a webhook that gives up on a retry because "the payment already exists" would
     * leave an invoice permanently showing money it has actually received. Both
     * operations are idempotent, so repeating them costs nothing.
     */
    v_new_status := public.recompute_invoice_payment_status(v_invoice_id);

    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now()),
        gateway_payment_id = coalesce(gateway_payment_id, p_gateway_payment_id),
        gateway_method = coalesce(gateway_method, p_gateway_method)
    WHERE id = v_order_id;

    RETURN jsonb_build_object(
      'ok', true, 'duplicate', true, 'invoice_id', v_invoice_id, 'status', v_new_status
    );
  END IF;

  -- Reused, not reimplemented: one definition of "is this invoice paid".
  v_new_status := public.recompute_invoice_payment_status(v_invoice_id);

  SELECT coalesce(sum(amount), 0) INTO v_paid
  FROM public.payments WHERE invoice_id = v_invoice_id;

  UPDATE public.payment_orders
  SET status = 'paid',
      paid_at = now(),
      gateway_payment_id = p_gateway_payment_id,
      gateway_method = p_gateway_method
  WHERE id = v_order_id;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'payment_id', v_payment_id,
    'invoice_id', v_invoice_id,
    'amount', v_amount,
    'status', v_new_status,
    'paid', v_paid,
    'total', v_total,
    'balance', greatest(coalesce(v_total, 0) - v_paid, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_payment_order(TEXT, TEXT, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_payment_order(TEXT, TEXT, BIGINT, TEXT) TO service_role;

-- ============================================================ closing an order

/*
 * Marks a link cancelled or expired.
 *
 * Never touches a link already paid. Razorpay can send an expiry notice for a link that
 * was paid at the last moment, and letting that overwrite a settled order would make
 * collected money look uncollected.
 */
CREATE OR REPLACE FUNCTION public.close_payment_order(p_gateway_link_id TEXT, p_status TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF p_status NOT IN ('cancelled', 'expired') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_status');
  END IF;

  UPDATE public.payment_orders
  SET status = p_status, closed_at = now()
  WHERE gateway_link_id = p_gateway_link_id
    AND status = 'created'
  RETURNING id INTO v_id;

  -- Not an error: an already-paid or already-closed link is simply nothing to do, and
  -- the webhook must still get a 200 so it stops retrying.
  RETURN jsonb_build_object('ok', true, 'changed', v_id IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.close_payment_order(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_payment_order(TEXT, TEXT) TO service_role;

-- ============================================================ the customer's link

/*
 * The live payment link for a job, reachable with a tracking token.
 *
 * Migration 00021 gave the customer a page showing what they owe. This is what turns
 * that into collected money: the same token that proves they hold the link also gets
 * them the button to pay it.
 *
 * Returns only a URL and an amount — never an invoice id, never anything about other
 * jobs. Granted to `anon` because the token is the credential, exactly as in 00021.
 */
CREATE OR REPLACE FUNCTION public.payment_link_by_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job_id UUID;
  v_short_url TEXT;
  v_amount_paise BIGINT;
BEGIN
  IF p_token IS NULL OR char_length(p_token) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT id INTO v_job_id
  FROM public.repair_jobs
  WHERE track_token_hash = public.job_token_hash(p_token)
    AND track_token_revoked_at IS NULL;

  IF v_job_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- Newest live link wins. An older unpaid link for the same job is superseded rather
  -- than offered alongside, so a customer is never shown two amounts to pay.
  SELECT o.short_url, o.amount_paise
  INTO v_short_url, v_amount_paise
  FROM public.payment_orders o
  WHERE o.job_id = v_job_id
    AND o.status = 'created'
  ORDER BY o.created_at DESC
  LIMIT 1;

  IF v_short_url IS NULL THEN
    -- A normal answer, not an error: nothing to pay online right now.
    RETURN jsonb_build_object('ok', true, 'has_link', false);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'has_link', true,
    'short_url', v_short_url,
    'amount', (v_amount_paise::NUMERIC / 100)::NUMERIC(10, 2)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.payment_link_by_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.payment_link_by_token(TEXT) TO anon, authenticated, service_role;

-- ============================================================ console read

/*
 * What the invoice screen needs to know: is there a live link, and what happened to the
 * last one. Returns at most one row per invoice.
 */
CREATE OR REPLACE FUNCTION public.latest_payment_order(p_invoice_id UUID)
RETURNS TABLE (
  order_id UUID,
  gateway_link_id TEXT,
  short_url TEXT,
  amount NUMERIC,
  status TEXT,
  gateway_method TEXT,
  created_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.gateway_link_id, o.short_url,
         (o.amount_paise::NUMERIC / 100)::NUMERIC(10, 2),
         o.status, o.gateway_method, o.created_at, o.paid_at
  FROM public.payment_orders o
  WHERE o.invoice_id = p_invoice_id
  ORDER BY o.created_at DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.latest_payment_order(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.latest_payment_order(UUID) TO service_role;

SELECT 'Razorpay installed: payment links reconcile themselves, and a replayed webhook cannot credit the same payment twice.' AS status;
