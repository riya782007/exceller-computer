-- Visitor agent conversations and triage (Phase 2a).
-- Run this after migrations 00000 through 00013.
--
-- WHY THIS EXISTS
--
-- The website agent could hold a conversation but nothing survived it. A visitor
-- would describe a cracked screen in Hinglish, get a helpful answer, and leave —
-- and the owner never knew the conversation happened. Every one of those was a
-- customer who was already asking to be sold to.
--
-- These tables give the agent a memory and give the owner a record. The agent
-- now works out *what is actually wrong* across several turns, records the
-- structured result here, and the owner sees it in the console with a phone
-- number and a quote already attached.
--
-- Two deliberate constraints:
--
--   * Nothing anonymous can read or write these tables. The public route runs
--     under the service role, so a visitor cannot fetch anyone's transcript.
--   * A contact number is stored only when the visitor was asked and agreed.
--     `consent_contact` is not decoration — `contact_phone` is refused without
--     it by a CHECK, so a chatty model cannot quietly harvest numbers.

-- ============================================================ helpers

/*
 * One hashing rule for conversation tokens.
 *
 * Uses the built-in sha256(bytea) from Postgres 11+ rather than pgcrypto's
 * digest(). On Supabase pgcrypto is installed into the `extensions` schema, so
 * an unqualified digest() call inside a function pinned to
 * `SET search_path = public` fails at runtime — the same trap that made PostGIS
 * unusable in migration 00012. sha256 lives in pg_catalog, which is always on
 * the search path, so this resolves everywhere.
 */
CREATE OR REPLACE FUNCTION public.agent_token_hash(p_token TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex');
$$;

REVOKE ALL ON FUNCTION public.agent_token_hash(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_token_hash(TEXT) TO service_role;

-- ============================================================ enums

DO $$ BEGIN
  CREATE TYPE agent_conversation_status AS ENUM (
    'triaging',   -- agent is still working out what is wrong
    'qualified',  -- fault understood and a price band was given
    'proposed',   -- a specific slot was put in front of the visitor
    'booked',     -- became a booking
    'escalated',  -- needs a human
    'abandoned'   -- went quiet
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE agent_urgency AS ENUM ('routine', 'soon', 'urgent', 'hazard');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================ conversations

CREATE TABLE IF NOT EXISTS public.agent_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  /*
   * The browser is handed the conversation id plus a random token, and must
   * present both to append a turn. Only the token's hash is stored.
   *
   * Without this, ids are the only thing standing between a griefer and someone
   * else's transcript — and the owner *acts* on what he reads here, so injected
   * text is not a cosmetic problem. Appending is the only exposed operation;
   * transcripts are never returned to the public route.
   */
  client_token_hash TEXT NOT NULL,

  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi', 'hinglish')),
  status agent_conversation_status NOT NULL DEFAULT 'triaging',

  -- What the agent worked out. All nullable: a conversation that ends after one
  -- message is still worth showing the owner, half-filled.
  device_type TEXT CHECK (device_type IS NULL OR char_length(device_type) <= 40),
  device_brand TEXT CHECK (device_brand IS NULL OR char_length(device_brand) <= 60),
  device_model TEXT CHECK (device_model IS NULL OR char_length(device_model) <= 120),
  -- The agent's own plain-language statement of the fault, distilled from the
  -- whole conversation rather than copied from one message.
  symptom_summary TEXT CHECK (symptom_summary IS NULL OR char_length(symptom_summary) <= 1000),
  urgency agent_urgency,
  matched_service_slug TEXT CHECK (matched_service_slug IS NULL OR char_length(matched_service_slug) <= 120),

  -- The band actually shown to the visitor, so the owner is never surprised by a
  -- number the customer was quoted on the website.
  quoted_min NUMERIC(10, 2) CHECK (quoted_min IS NULL OR quoted_min >= 0),
  quoted_max NUMERIC(10, 2) CHECK (quoted_max IS NULL OR quoted_max >= 0),
  CONSTRAINT agent_quote_band_ordered CHECK (
    quoted_min IS NULL OR quoted_max IS NULL OR quoted_max >= quoted_min
  ),

  preferred_mode service_mode,
  pincode TEXT CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),

  -- Contact details, only with consent. Phone is canonical bare 10 digits, the
  -- same shape `bookings` and `leads` use, so one person is one person.
  contact_name TEXT CHECK (contact_name IS NULL OR char_length(contact_name) BETWEEN 2 AND 100),
  contact_phone TEXT CHECK (contact_phone IS NULL OR contact_phone ~ '^[6-9][0-9]{9}$'),
  consent_contact BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT agent_phone_requires_consent CHECK (
    contact_phone IS NULL OR consent_contact = true
  ),

  escalation_reason TEXT CHECK (escalation_reason IS NULL OR char_length(escalation_reason) <= 300),

  lead_id UUID REFERENCES public.leads(id) ON DELETE SET NULL,
  booking_id UUID REFERENCES public.bookings(id) ON DELETE SET NULL,

  -- Maintained by trigger from agent_messages, so no caller can forget to.
  turn_count INTEGER NOT NULL DEFAULT 0,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The console lists by recency, and filters to the ones worth acting on.
CREATE INDEX IF NOT EXISTS idx_agent_conv_activity ON public.agent_conversations (last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_conv_status ON public.agent_conversations (status, last_activity_at DESC);
-- Partial: "conversations that left a phone number" is the owner's call list.
CREATE INDEX IF NOT EXISTS idx_agent_conv_contactable
  ON public.agent_conversations (last_activity_at DESC)
  WHERE contact_phone IS NOT NULL;

ALTER TABLE public.agent_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff read agent conversations" ON public.agent_conversations;
CREATE POLICY "Staff read agent conversations"
  ON public.agent_conversations FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS "Admins manage agent conversations" ON public.agent_conversations;
CREATE POLICY "Admins manage agent conversations"
  ON public.agent_conversations FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP TRIGGER IF EXISTS agent_conversations_touch_updated_at ON public.agent_conversations;
CREATE TRIGGER agent_conversations_touch_updated_at
  BEFORE UPDATE ON public.agent_conversations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================ messages

/*
 * The transcript, so the owner can read what was actually said before he calls.
 *
 * Only visitor and agent turns are stored. The system prompt and tool payloads
 * are not: they are not what the customer said, they change with every deploy,
 * and keeping them would turn a customer record into a prompt archive.
 */
CREATE TABLE IF NOT EXISTS public.agent_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.agent_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('visitor', 'agent')),
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_messages_conversation
  ON public.agent_messages (conversation_id, created_at);

ALTER TABLE public.agent_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff read agent messages" ON public.agent_messages;
CREATE POLICY "Staff read agent messages"
  ON public.agent_messages FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS "Admins manage agent messages" ON public.agent_messages;
CREATE POLICY "Admins manage agent messages"
  ON public.agent_messages FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

/*
 * Keeps turn_count and last_activity_at correct by construction. Doing this in
 * application code meant every new caller had to remember two extra statements,
 * and the count drifted the first time one did not.
 */
CREATE OR REPLACE FUNCTION public.agent_messages_bump_conversation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.agent_conversations
  SET turn_count = turn_count + 1,
      last_activity_at = NEW.created_at
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent_messages_bump_conversation ON public.agent_messages;
CREATE TRIGGER agent_messages_bump_conversation
  AFTER INSERT ON public.agent_messages
  FOR EACH ROW EXECUTE FUNCTION public.agent_messages_bump_conversation();

-- ============================================================ start a conversation

/*
 * Issues a conversation and returns the plaintext token exactly once.
 *
 * The token is generated server-side rather than accepted from the browser, so a
 * client cannot choose a predictable value and then guess its way into someone
 * else's conversation. Only the hash is retained; there is no way to recover the
 * token afterwards, which is the point.
 */
CREATE OR REPLACE FUNCTION public.start_agent_conversation(p_language TEXT DEFAULT 'en')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token TEXT;
  v_id UUID;
BEGIN
  IF coalesce(p_language, '') NOT IN ('en', 'hi', 'hinglish') THEN
    p_language := 'en';
  END IF;

  -- Two UUIDs rather than pgcrypto's gen_random_bytes(): gen_random_uuid() is
  -- native to Postgres 13+ and draws from pg_strong_random, whereas pgcrypto
  -- lives in the `extensions` schema on Supabase and would not resolve under
  -- `SET search_path = public`. 256 bits of randomness, no extension dependency.
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

  INSERT INTO public.agent_conversations (client_token_hash, language)
  VALUES (public.agent_token_hash(v_token), p_language)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
END;
$$;

REVOKE ALL ON FUNCTION public.start_agent_conversation(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_agent_conversation(TEXT) TO service_role;

/*
 * Constant-time-ish check that a caller owns the conversation it claims.
 *
 * Returns the id on success so callers can use it directly, and NULL on
 * failure, which forces the caller to handle the miss rather than carry on with
 * an unverified id.
 */
CREATE OR REPLACE FUNCTION public.verify_agent_conversation(p_id UUID, p_token TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.id
  FROM public.agent_conversations c
  WHERE c.id = p_id
    AND c.client_token_hash = public.agent_token_hash(p_token);
$$;

REVOKE ALL ON FUNCTION public.verify_agent_conversation(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agent_conversation(UUID, TEXT) TO service_role;

-- ============================================================ retention

/*
 * DPDP purpose limitation. A conversation that never became a booking or a lead
 * has served its purpose once it is stale, so the personal parts are stripped
 * and the transcript is deleted, while the anonymous shape of the enquiry is
 * kept for understanding demand.
 *
 * Conversations that produced a booking or a lead are left alone: those records
 * have their own retention, and cutting the link would orphan them.
 *
 * Nothing calls this automatically. Schedule it (see SETUP_RUN_ORDER.md).
 */
CREATE OR REPLACE FUNCTION public.anonymise_stale_agent_conversations(p_days INTEGER DEFAULT 90)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  WITH stale AS (
    SELECT id FROM public.agent_conversations
    WHERE last_activity_at < now() - make_interval(days => greatest(p_days, 30))
      AND booking_id IS NULL
      AND lead_id IS NULL
      AND (contact_phone IS NOT NULL OR contact_name IS NOT NULL)
  )
  UPDATE public.agent_conversations c
  SET contact_name = NULL,
      contact_phone = NULL,
      consent_contact = false
  FROM stale
  WHERE c.id = stale.id;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  -- Transcripts of stale, unconverted conversations go entirely.
  DELETE FROM public.agent_messages m
  USING public.agent_conversations c
  WHERE m.conversation_id = c.id
    AND c.last_activity_at < now() - make_interval(days => greatest(p_days, 30))
    AND c.booking_id IS NULL
    AND c.lead_id IS NULL;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.anonymise_stale_agent_conversations(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymise_stale_agent_conversations(INTEGER) TO service_role;

SELECT 'Agent conversations installed: triage, transcript, consent-gated contact capture.' AS status;
