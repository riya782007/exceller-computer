-- Customer job tracking and two-way chat (Phase 6c).
-- Run this after migrations 00000 through 00020.
--
-- WHAT THIS IS FOR
--
-- The brief asked for customer-vendor chat. The obvious implementation — give the
-- customer a login — is not available here, and that is deliberate: migration 00016
-- removed the foreign key tying `profiles` to `auth.users` precisely so a customer
-- record could exist without a Supabase account. Requiring 200 walk-in customers a
-- month to create a password before they can ask "is it ready yet?" would mean nobody
-- ever asks, and the question comes down the phone line instead.
--
-- So access is by secret link, the way a courier tracking page works. The customer gets
-- a URL, opens it, sees where their laptop is, and can reply. No account, no password,
-- no support burden.
--
-- The same page also answers the single most expensive interruption in a repair shop:
-- "where is my laptop?". Every one of those calls stops a technician mid-repair. A page
-- that answers it without a human is worth more than the chat feature it was built for.
--
-- SECURITY MODEL
--
-- Only a *hash* of the token is stored. The raw value is returned once, at the moment it
-- is issued, and after that the database cannot reproduce it — so a leaked database
-- dump does not hand over working tracking links. This mirrors `agent_token_hash` in
-- migration 00014, and uses `sha256()` from `pg_catalog` rather than pgcrypto's
-- `digest()`, which lives in the `extensions` schema and is invisible under
-- `SET search_path = ''`. That trap already cost us PostGIS in migration 00012.
--
-- The token is 64 hex characters from two `gen_random_uuid()` values. No
-- `gen_random_bytes()`, for the same pgcrypto reason.
--
-- What the customer can see is a deliberately narrow, hand-audited subset. In
-- particular `repair_jobs.notes` is never exposed — that is where staff write things
-- like "customer argued about the last bill", and it is one careless column list away
-- from being on a public page.

-- ============================================================ token hashing

/*
 * Deliberately a second function rather than reusing `agent_token_hash`.
 *
 * The bodies are identical today, but the agent's token and a job's tracking token have
 * different lifetimes and different threat models — one is a 20-minute chat session, the
 * other is a link a customer may keep in WhatsApp for a year. Coupling them means a
 * change to either becomes a change to both.
 */
CREATE OR REPLACE FUNCTION public.job_token_hash(p_token TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
-- Empty search_path: sha256 and convert_to are in pg_catalog, which is always resolved.
SET search_path = ''
AS $$
  SELECT encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex');
$$;

REVOKE ALL ON FUNCTION public.job_token_hash(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_token_hash(TEXT) TO service_role;

-- ============================================================ the token

ALTER TABLE public.repair_jobs
  ADD COLUMN IF NOT EXISTS track_token_hash TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS track_token_issued_at TIMESTAMPTZ,
  /*
   * Set when a link must stop working — a customer forwarded it to the wrong person, or
   * a device was handed to somebody else. Revoking is preferred over deleting the hash
   * so the console can still say "this link was revoked" rather than silently issuing a
   * new one and leaving nobody sure which is live.
   */
  ADD COLUMN IF NOT EXISTS track_token_revoked_at TIMESTAMPTZ;

-- ============================================================ the thread

CREATE TABLE IF NOT EXISTS public.job_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.repair_jobs (id) ON DELETE CASCADE,

  /*
   * TEXT with a CHECK rather than an enum. Consistent with `unit_kind` in migration
   * 00020 and for the same reason: `ALTER TYPE ... ADD VALUE` cannot run in the
   * transaction that adds it, and the Supabase SQL editor runs a pasted script as one
   * transaction. If an 'agent' sender is ever wanted, this is a one-line change.
   */
  sender TEXT NOT NULL CHECK (sender IN ('customer', 'staff')),

  /*
   * Which staff member wrote it. Null for a customer message, and also null for the
   * owner's access-code session, which has no `profiles` row — the same reason
   * `job_parts_allocated.allocated_by` was made nullable in migration 00011.
   */
  author_id UUID REFERENCES public.profiles (id) ON DELETE SET NULL,

  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),

  /*
   * When the *other* side read it. A staff message is read when the customer opens the
   * tracking page; a customer message is read when staff open the job card.
   */
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reading one job's thread in order is the only access pattern.
CREATE INDEX IF NOT EXISTS idx_job_messages_job
  ON public.job_messages (job_id, created_at);

-- Drives the unread badge, which is checked far more often than the thread is read.
CREATE INDEX IF NOT EXISTS idx_job_messages_unread_from_customer
  ON public.job_messages (job_id)
  WHERE sender = 'customer' AND read_at IS NULL;

ALTER TABLE public.job_messages ENABLE ROW LEVEL SECURITY;

/*
 * No policies. A message thread quotes a customer by name and discusses their device
 * and their bill, so nothing holding only the public anon key may read this table.
 * Customer access goes exclusively through the token functions below, which return a
 * curated subset — never a table read.
 */

-- ============================================================ issuing a link

/*
 * Issues, or rotates, a tracking link.
 *
 * Rotating is the revocation mechanism that matters: because only the hash is stored,
 * writing a new hash makes every previously shared URL permanently useless. There is no
 * way to "recover" the old link, which is the point.
 */
CREATE OR REPLACE FUNCTION public.issue_job_track_token(p_job_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token TEXT;
  v_exists BOOLEAN;
BEGIN
  SELECT true INTO v_exists FROM public.repair_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_found');
  END IF;

  /*
   * 64 hex characters from two v4 UUIDs — 244 bits of randomness, which is far beyond
   * anything that could be guessed. `gen_random_bytes()` would be the conventional
   * choice and is deliberately avoided: it is pgcrypto, and pgcrypto lives in the
   * `extensions` schema where these functions cannot see it.
   */
  v_token := replace(gen_random_uuid()::TEXT, '-', '') || replace(gen_random_uuid()::TEXT, '-', '');

  UPDATE public.repair_jobs
  SET track_token_hash = public.job_token_hash(v_token),
      track_token_issued_at = now(),
      -- Rotating always un-revokes: the new link is live by definition.
      track_token_revoked_at = NULL,
      updated_at = now()
  WHERE id = p_job_id;

  -- Returned exactly once. Nothing stored can reproduce it.
  RETURN jsonb_build_object('ok', true, 'token', v_token);
END;
$$;

REVOKE ALL ON FUNCTION public.issue_job_track_token(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_job_track_token(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_job_track_token(p_job_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.repair_jobs
  SET track_token_revoked_at = now(), updated_at = now()
  WHERE id = p_job_id AND track_token_hash IS NOT NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_link');
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_job_track_token(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_job_track_token(UUID) TO service_role;

-- ============================================================ resolving a link

/*
 * What the customer is allowed to see.
 *
 * Every field here was chosen one at a time. The omissions matter more than the
 * inclusions:
 *
 *   * `notes` is NOT returned. That is the staff scratchpad. It has held sentences like
 *     "argued about the last bill" and must never reach a page a customer can open.
 *   * The technician's *name* is returned but not their phone. For a doorstep visit a
 *     customer knowing who is coming is a safety feature; giving out a staff mobile is
 *     not, and it would be permanent.
 *   * `final_cost` is withheld until the device is ready or delivered. Before that the
 *     number is still moving, and a customer who sees a working figure treats it as a
 *     quote.
 *   * Service coordinates are not echoed back. The customer supplied their own address;
 *     repeating our stored precision adds nothing and confirms what we retain.
 *
 * A link expires 90 days after handover. Long enough to cover a warranty conversation,
 * short enough that a URL sitting in an old WhatsApp thread does not stay live forever.
 */
CREATE OR REPLACE FUNCTION public.resolve_job_by_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job RECORD;
  v_tech_name TEXT;
  v_customer_name TEXT;
  /*
   * Scalars, not a RECORD, and this is not a style preference.
   *
   * When `SELECT ... INTO` finds no rows, a RECORD variable is left *unassigned* — its
   * tuple structure is indeterminate — and any field reference then raises
   * "record v_invoice is not assigned yet". Scalar targets are simply set to NULL.
   *
   * A job with no invoice raised yet is the ordinary case, not the edge case, so a
   * RECORD here would have failed the tracking page for most jobs in the shop.
   * `v_job` above is safe because it is guarded by an `IF NOT FOUND` return.
   */
  v_invoice_id UUID;
  v_invoice_number TEXT;
  v_invoice_total NUMERIC;
  v_payment_status payment_status;
  v_paid NUMERIC;
  v_unread INTEGER;
BEGIN
  -- Length-checked before hashing so a malformed guess costs nothing.
  IF p_token IS NULL OR char_length(p_token) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT * INTO v_job
  FROM public.repair_jobs
  WHERE track_token_hash = public.job_token_hash(p_token);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_job.track_token_revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'revoked');
  END IF;

  IF v_job.delivered_at IS NOT NULL AND v_job.delivered_at < now() - interval '90 days' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'expired');
  END IF;

  SELECT full_name INTO v_customer_name FROM public.profiles WHERE id = v_job.customer_id;

  IF v_job.technician_id IS NOT NULL THEN
    SELECT full_name INTO v_tech_name FROM public.profiles WHERE id = v_job.technician_id;
  END IF;

  -- Most recent invoice for this job, if one has been raised. All four targets are
  -- simply NULL when there is none.
  SELECT i.id, i.invoice_number, i.total, i.payment_status
  INTO v_invoice_id, v_invoice_number, v_invoice_total, v_payment_status
  FROM public.invoices i
  WHERE i.job_id = v_job.id
  ORDER BY i.created_at DESC
  LIMIT 1;

  IF v_invoice_id IS NOT NULL THEN
    -- Summed by invoice id rather than by invoice_number: the id is the key, and
    -- matching on a human-facing number would break the day one is ever corrected.
    SELECT coalesce(sum(p.amount), 0) INTO v_paid
    FROM public.payments p
    WHERE p.invoice_id = v_invoice_id;
  END IF;

  SELECT count(*) INTO v_unread
  FROM public.job_messages m
  WHERE m.job_id = v_job.id AND m.sender = 'staff' AND m.read_at IS NULL;

  RETURN jsonb_build_object(
    'ok', true,
    'job_id', v_job.id,
    'job_card_number', v_job.job_card_number,
    'customer_name', v_customer_name,
    'device', nullif(btrim(concat_ws(' ', v_job.device_brand, v_job.device_model)), ''),
    'device_type', v_job.device_type,
    'reported_fault', v_job.reported_fault,
    'diagnosis', v_job.diagnosis,
    'status', v_job.status,
    'service_mode', v_job.service_mode,
    'estimated_cost', v_job.estimated_cost,
    -- Withheld while it is still moving.
    'final_cost', CASE WHEN v_job.status IN ('ready', 'delivered') THEN v_job.final_cost ELSE NULL END,
    -- Name only. Never the phone number.
    'technician_name', v_tech_name,
    'received_at', v_job.received_at,
    'diagnosed_at', v_job.diagnosed_at,
    'quoted_at', v_job.quoted_at,
    'approved_at', v_job.approved_at,
    'repair_started_at', v_job.repair_started_at,
    'ready_at', v_job.ready_at,
    'delivered_at', v_job.delivered_at,
    'cancelled_at', v_job.cancelled_at,
    'invoice_number', v_invoice_number,
    'invoice_total', v_invoice_total,
    'invoice_paid', v_paid,
    'invoice_balance', CASE
      WHEN v_invoice_total IS NULL THEN NULL
      -- Floored at zero: an overpayment shown as a negative "balance due" reads as the
      -- shop owing the customer, which is the same guard used in migration 00015.
      ELSE greatest(v_invoice_total - coalesce(v_paid, 0), 0)
    END,
    'payment_status', v_payment_status,
    'unread_from_staff', coalesce(v_unread, 0)
  );
END;
$$;

/*
 * Callable with the public anon key, because the token *is* the credential. Everything
 * returned belongs to the person holding it, and the curated field list above is what
 * makes that safe.
 */
REVOKE ALL ON FUNCTION public.resolve_job_by_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_job_by_token(TEXT) TO anon, authenticated, service_role;

-- ============================================================ reading the thread

/*
 * The conversation, and marking the staff side read.
 *
 * VOLATILE rather than STABLE because opening the page *is* reading the messages, and
 * recording that in the same call is what lets the console show "delivered and read"
 * instead of guessing. A separate mark-as-read endpoint would be cleaner in theory and
 * would drift out of step in practice — the read receipt would depend on a second
 * request that a closed tab never sends.
 */
CREATE OR REPLACE FUNCTION public.job_thread_by_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job_id UUID;
  v_revoked TIMESTAMPTZ;
  v_messages JSONB;
BEGIN
  IF p_token IS NULL OR char_length(p_token) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT id, track_token_revoked_at INTO v_job_id, v_revoked
  FROM public.repair_jobs
  WHERE track_token_hash = public.job_token_hash(p_token);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_revoked IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'revoked');
  END IF;

  UPDATE public.job_messages
  SET read_at = now()
  WHERE job_id = v_job_id AND sender = 'staff' AND read_at IS NULL;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'sender', m.sender,
        -- The shop is one voice to the customer. Which staff member typed it is an
        -- internal detail, and naming them invites a request for them by name later.
        'body', m.body,
        'created_at', m.created_at
      )
      ORDER BY m.created_at
    ),
    '[]'::JSONB
  )
  INTO v_messages
  FROM public.job_messages m
  WHERE m.job_id = v_job_id;

  RETURN jsonb_build_object('ok', true, 'messages', v_messages);
END;
$$;

REVOKE ALL ON FUNCTION public.job_thread_by_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.job_thread_by_token(TEXT) TO anon, authenticated, service_role;

-- ============================================================ customer replies

/*
 * A message from the customer.
 *
 * Rate limited per job rather than per IP. An IP limit throttles a whole apartment
 * block behind one NAT, and the token already scopes abuse to a single job — the worst
 * case is one customer filling their own thread, which is visible and revocable.
 *
 * Raises a notification at 'action' severity: a customer who has taken the trouble to
 * type a question is waiting for an answer, and an unanswered one becomes a phone call.
 */
CREATE OR REPLACE FUNCTION public.post_job_message_by_token(p_token TEXT, p_body TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job RECORD;
  v_recent INTEGER;
  v_body TEXT;
  v_id UUID;
BEGIN
  v_body := btrim(coalesce(p_body, ''));

  IF p_token IS NULL OR char_length(p_token) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF char_length(v_body) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'empty');
  END IF;
  IF char_length(v_body) > 2000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_long');
  END IF;

  SELECT id, job_card_number, status, device_brand, device_model, customer_id
  INTO v_job
  FROM public.repair_jobs
  WHERE track_token_hash = public.job_token_hash(p_token)
    AND track_token_revoked_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- A cancelled job has no conversation left to have; the customer should call.
  IF v_job.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_cancelled');
  END IF;

  SELECT count(*) INTO v_recent
  FROM public.job_messages
  WHERE job_id = v_job.id
    AND sender = 'customer'
    AND created_at > now() - interval '1 hour';

  IF v_recent >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  INSERT INTO public.job_messages (job_id, sender, body)
  VALUES (v_job.id, 'customer', v_body)
  RETURNING id INTO v_id;

  /*
   * Guarded in its own block. A notification failure must never lose the customer's
   * message — the same rule every trigger in migration 00018 follows.
   */
  BEGIN
    PERFORM public.create_notification(
      'customer_message',
      'A customer replied about their repair',
      concat_ws(' — ',
        v_job.job_card_number,
        nullif(btrim(concat_ws(' ', v_job.device_brand, v_job.device_model)), ''),
        left(v_body, 120)
      ),
      '/admin/jobs/' || v_job.id::TEXT,
      'action',
      'job_messages',
      v_id,
      -- Deliberately unique per message: every reply deserves its own alert, unlike a
      -- status change that might be written twice.
      'customer_message:' || v_id::TEXT
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.post_job_message_by_token(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.post_job_message_by_token(TEXT, TEXT) TO anon, authenticated, service_role;

-- ============================================================ staff replies

CREATE OR REPLACE FUNCTION public.post_job_message_as_staff(
  p_job_id UUID,
  p_author_id UUID,
  p_body TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_body TEXT;
  v_id UUID;
  v_has_link BOOLEAN;
BEGIN
  v_body := btrim(coalesce(p_body, ''));

  IF char_length(v_body) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'empty');
  END IF;
  IF char_length(v_body) > 2000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_long');
  END IF;

  SELECT track_token_hash IS NOT NULL AND track_token_revoked_at IS NULL
  INTO v_has_link
  FROM public.repair_jobs
  WHERE id = p_job_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_found');
  END IF;

  INSERT INTO public.job_messages (job_id, sender, author_id, body)
  VALUES (p_job_id, 'staff', p_author_id, v_body)
  RETURNING id INTO v_id;

  -- Reading a staff message marks the thread; sending one clears the customer's side,
  -- because a reply is proof the question was seen.
  UPDATE public.job_messages
  SET read_at = now()
  WHERE job_id = p_job_id AND sender = 'customer' AND read_at IS NULL;

  /*
   * `reachable` is the honest part. A message written before the customer has ever been
   * sent a tracking link is stored but unread by anybody, and the console needs to say
   * so rather than showing a sent-looking message nobody will see.
   */
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'reachable', coalesce(v_has_link, false));
END;
$$;

REVOKE ALL ON FUNCTION public.post_job_message_as_staff(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_job_message_as_staff(UUID, UUID, TEXT) TO service_role;

-- ============================================================ privacy

/*
 * Clears the conversation and the link when a job's customer data is erased.
 *
 * Migration 00012's `anonymise_stale_bookings` handles bookings; nothing yet handled
 * jobs. A message thread is free text a customer wrote about themselves, so it is the
 * most sensitive thing this feature creates and the easiest to forget.
 *
 * Deliberately conservative: only cancelled jobs, only after the retention window, and
 * the job itself is left intact because its invoice may still be needed for GST.
 */
CREATE OR REPLACE FUNCTION public.purge_stale_job_threads(p_days INTEGER DEFAULT 365)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  WITH stale AS (
    SELECT id FROM public.repair_jobs
    WHERE status = 'cancelled'
      AND coalesce(cancelled_at, created_at) < now() - make_interval(days => greatest(p_days, 30))
  ),
  cleared AS (
    DELETE FROM public.job_messages m
    USING stale s
    WHERE m.job_id = s.id
    RETURNING m.id
  )
  SELECT count(*) INTO v_count FROM cleared;

  -- Any link to an erased thread must stop working too.
  UPDATE public.repair_jobs
  SET track_token_hash = NULL,
      track_token_revoked_at = now()
  WHERE status = 'cancelled'
    AND track_token_hash IS NOT NULL
    AND coalesce(cancelled_at, created_at) < now() - make_interval(days => greatest(p_days, 30));

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_stale_job_threads(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_stale_job_threads(INTEGER) TO service_role;

SELECT 'Job tracking installed: customers can follow a repair and reply without an account, and only a hash of each link is stored.' AS status;
