-- Live notifications and the real-time signal channel (Phase 5a).
-- Run this after migrations 00000 through 00017.
--
-- WHAT WAS WRONG
--
-- Nothing in this platform pushed anything. Searching the whole codebase for
-- `.channel(` or `postgres_changes` returned zero results, which is the technical
-- version of the owner's own review: "it seems website, dashboard, Inventory, CRM
-- type". A booking could sit unread for four hours because the console only learned
-- about it when somebody happened to reload a page.
--
-- For a repair shop that is money. A customer who books at 10am and hears nothing
-- by lunchtime calls the next shop, and the first anyone here knows of it is a slot
-- that quietly never converted.
--
-- HOW THE SIGNAL WORKS, AND WHY IT IS SHAPED THIS WAY
--
-- The obvious approach — subscribe the browser to `postgres_changes` on this table
-- — does not work here. The owner signs in with a console access code (migration
-- 00011), so the browser holds no Supabase JWT; every RLS-protected subscription
-- would return nothing for the one person who most needs the alerts.
--
-- So this uses notify-then-fetch. A trigger broadcasts a payload containing only a
-- kind and a severity — never a name, never a phone number, never an amount. The
-- browser hears "something of kind booking_new happened" and then re-fetches
-- through an authenticated server action. The channel carries no secret, so it does
-- not matter that it cannot be authorised; and the data still only travels over a
-- request that proved who was asking.
--
-- It also costs nothing. The socket runs browser-to-Supabase, so no serverless
-- function is held open, which is the difference between free and a bill that grows
-- with every hour a dashboard is left on screen.

-- ============================================================ the table

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Machine-readable so the UI can group and route without parsing prose.
  kind TEXT NOT NULL,

  /*
   * Three levels, not five. 'action' means a human must do something or money is
   * at risk; 'urgent' means a customer is currently waiting on a person. Any more
   * gradations than this and everything drifts to the top level, which is the same
   * as having none.
   */
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'action', 'urgent')),

  title TEXT NOT NULL,
  body TEXT,

  -- Where to go to deal with it. A notification you cannot act on is noise.
  href TEXT,

  entity_table TEXT,
  entity_id UUID,

  /*
   * Stops the same event buzzing twice. Webhooks retry, a status can be written
   * again by a careless save, and an owner who learns the bell lies starts ignoring
   * it — at which point the whole feature is worse than nothing.
   */
  dedupe_key TEXT UNIQUE,

  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The unread badge is the hottest query in the console; keep it off the heap.
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON public.notifications (created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_recent
  ON public.notifications (created_at DESC);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

/*
 * No policies, deliberately. Notification bodies quote customer names and repair
 * amounts, so nothing holding only the public anon key may read them. Every read
 * goes through a server action that has already established who is asking.
 * `service_role` bypasses RLS, so the console still works.
 */

-- ============================================================ the signal

/*
 * Broadcasts that something changed, without saying what.
 *
 * `realtime.send` is guarded rather than assumed: it does not exist on older
 * Supabase projects, and a missing function must not turn this migration into a
 * failed paste in the SQL editor. The client polls as well as subscribes, so an
 * absent broadcast degrades to a slower console, not a broken one.
 */
CREATE OR REPLACE FUNCTION public.broadcast_console_signal(p_kind TEXT, p_severity TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
    PERFORM realtime.send(
      -- Kind and severity only. This channel cannot be authorised, so it is
      -- treated as public and given nothing worth reading.
      jsonb_build_object('kind', p_kind, 'severity', p_severity, 'at', now()),
      'notify',
      'exeller-console',
      false
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  /*
   * A failed buzz must never roll back the thing that caused it. Losing a booking
   * because a notification could not be delivered would be a far more expensive
   * bug than a silent bell.
   */
  NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.broadcast_console_signal(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broadcast_console_signal(TEXT, TEXT) TO service_role;

-- ============================================================ writing one

CREATE OR REPLACE FUNCTION public.create_notification(
  p_kind TEXT,
  p_title TEXT,
  p_body TEXT DEFAULT NULL,
  p_href TEXT DEFAULT NULL,
  p_severity TEXT DEFAULT 'info',
  p_entity_table TEXT DEFAULT NULL,
  p_entity_id UUID DEFAULT NULL,
  p_dedupe_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO public.notifications (kind, title, body, href, severity, entity_table, entity_id, dedupe_key)
  VALUES (p_kind, p_title, p_body, p_href, p_severity, p_entity_table, p_entity_id, p_dedupe_key)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  -- Only buzz when a row was actually written, so a suppressed duplicate is silent.
  IF v_id IS NOT NULL THEN
    PERFORM public.broadcast_console_signal(p_kind, p_severity);
  END IF;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_notification(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_notification(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT) TO service_role;

-- ============================================================ reading them

CREATE OR REPLACE FUNCTION public.unread_notification_count()
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::INTEGER FROM public.notifications WHERE read_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.unread_notification_count() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unread_notification_count() TO service_role;

/*
 * Marks notifications read. A NULL id list means "everything", which is the
 * "clear all" button. Returns the number affected so the UI can correct its badge
 * from the truth rather than from an optimistic guess.
 */
CREATE OR REPLACE FUNCTION public.mark_notifications_read(p_ids UUID[] DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.notifications
  SET read_at = now()
  WHERE read_at IS NULL
    AND (p_ids IS NULL OR id = ANY(p_ids));

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notifications_read(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read(UUID[]) TO service_role;

-- ============================================================ what raises one

/*
 * Every trigger below is wrapped so that a notification failure cannot roll back
 * the business event. The order of priority is: never lose the booking, the lead or
 * the payment. Telling somebody about it is strictly second.
 */

-- A booking request is the most time-sensitive event this business has.
CREATE OR REPLACE FUNCTION public.tg_notify_booking()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    PERFORM public.create_notification(
      'booking_new',
      'New booking request',
      concat_ws(' — ',
        NEW.full_name,
        nullif(concat_ws(' ', NEW.device_brand, NEW.device_model), ''),
        CASE NEW.mode
          WHEN 'pickup_drop' THEN 'pickup and drop'
          WHEN 'on_site'     THEN 'at their address'
          ELSE 'walk-in'
        END
      ),
      '/admin/bookings',
      'action',
      'bookings',
      NEW.id,
      'booking_new:' || NEW.id::TEXT
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_booking ON public.bookings;
CREATE TRIGGER trg_notify_booking
  AFTER INSERT ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.tg_notify_booking();

/*
 * Cancellations matter as much as requests: the slot is now free and can be sold
 * again, which nobody will do if they never hear about it.
 */
CREATE OR REPLACE FUNCTION public.tg_notify_booking_cancelled()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'cancelled' AND coalesce(OLD.status::TEXT, '') <> 'cancelled' THEN
    BEGIN
      PERFORM public.create_notification(
        'booking_cancelled',
        'Booking cancelled — slot is free again',
        concat_ws(' — ', NEW.full_name, nullif(NEW.cancel_reason, '')),
        '/admin/bookings',
        'info',
        'bookings',
        NEW.id,
        'booking_cancelled:' || NEW.id::TEXT
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_booking_cancelled ON public.bookings;
CREATE TRIGGER trg_notify_booking_cancelled
  AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.tg_notify_booking_cancelled();

-- An enquiry that nobody calls back is the cheapest lost sale there is.
CREATE OR REPLACE FUNCTION public.tg_notify_lead()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    PERFORM public.create_notification(
      'lead_new',
      'New enquiry',
      concat_ws(' — ',
        NEW.full_name,
        nullif(NEW.issue_summary, ''),
        nullif(NEW.channel::TEXT, '')
      ),
      '/admin/leads',
      'action',
      'leads',
      NEW.id,
      'lead_new:' || NEW.id::TEXT
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_lead ON public.leads;
CREATE TRIGGER trg_notify_lead
  AFTER INSERT ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.tg_notify_lead();

/*
 * Money landing is worth a buzz on its own. UPI has no callback (see migration
 * 00015 — an intent link avoids a ~2% gateway fee), so a payment row appearing is
 * the moment the owner's own reconciliation happened, and confirming it on screen
 * is what closes the loop.
 */
CREATE OR REPLACE FUNCTION public.tg_notify_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    PERFORM public.create_notification(
      'payment_received',
      -- The rupee sign is concatenated rather than embedded in the to_char template:
      -- a multi-byte literal inside a format pattern is not worth the risk here.
      'Payment recorded: ₹' || trim(to_char(NEW.amount, 'FM999999990.00')),
      concat_ws(' — ',
        replace(NEW.method::TEXT, '_', ' '),
        nullif(NEW.reference, ''),
        CASE WHEN NEW.is_deposit THEN 'deposit' ELSE NULL END
      ),
      '/admin/invoices/' || NEW.invoice_id::TEXT,
      'info',
      'payments',
      NEW.id,
      'payment:' || NEW.id::TEXT
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_payment ON public.payments;
CREATE TRIGGER trg_notify_payment
  AFTER INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.tg_notify_payment();

/*
 * A device that is ready but not collected is finished work that has not been paid
 * for, and it occupies bench space. This is the notification that turns completed
 * repairs into cash.
 */
CREATE OR REPLACE FUNCTION public.tg_notify_job_ready()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'ready' AND coalesce(OLD.status::TEXT, '') <> 'ready' THEN
    BEGIN
      PERFORM public.create_notification(
        'job_ready',
        'Ready for handover — call the customer',
        concat_ws(' — ', NEW.job_card_number, nullif(concat_ws(' ', NEW.device_brand, NEW.device_model), '')),
        '/admin/jobs/' || NEW.id::TEXT,
        'action',
        'repair_jobs',
        NEW.id,
        'job_ready:' || NEW.id::TEXT
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_job_ready ON public.repair_jobs;
CREATE TRIGGER trg_notify_job_ready
  AFTER UPDATE OF status ON public.repair_jobs
  FOR EACH ROW EXECUTE FUNCTION public.tg_notify_job_ready();

/*
 * The agent escalating is the single most urgent event in the system.
 *
 * It means a real person is on the website right now, the AI has decided it cannot
 * help them, and they are waiting. Every other notification here can wait an hour.
 * This one cannot, which is why it is the only 'urgent' severity raised anywhere.
 */
CREATE OR REPLACE FUNCTION public.tg_notify_agent_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status::TEXT = 'escalated' AND coalesce(OLD.status::TEXT, '') <> 'escalated' THEN
    BEGIN
      PERFORM public.create_notification(
        'agent_escalated',
        'A visitor needs a human now',
        concat_ws(' — ',
          nullif(NEW.contact_name, ''),
          nullif(NEW.symptom_summary, ''),
          nullif(NEW.escalation_reason, '')
        ),
        '/admin/agent/conversations',
        'urgent',
        'agent_conversations',
        NEW.id,
        'agent_escalated:' || NEW.id::TEXT
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_agent_escalation ON public.agent_conversations;
CREATE TRIGGER trg_notify_agent_escalation
  AFTER UPDATE OF status ON public.agent_conversations
  FOR EACH ROW EXECUTE FUNCTION public.tg_notify_agent_escalation();

-- ============================================================ push, for later

/*
 * Browser push subscriptions.
 *
 * Created now but dormant: sending requires a VAPID key pair, which the owner has
 * not generated yet. The table exists so the service worker can register an
 * endpoint from the first deploy — otherwise the day the keys arrive, every
 * installed device has to be re-enrolled by hand.
 *
 * VAPID keys are self-generated and free. There is no third party and no bill,
 * which is why this was chosen over a hosted push vendor.
 */
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The endpoint is the browser's own unique URL; it is the natural identity.
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,

  -- Null for the owner's access-code session, which has no profiles row.
  user_id UUID REFERENCES public.profiles (id) ON DELETE CASCADE,
  user_agent TEXT,

  -- Set when a send is rejected with 404/410, so dead devices stop being retried.
  failed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
-- No policies: an endpoint plus its keys is enough to push to that device.

CREATE INDEX IF NOT EXISTS idx_push_live
  ON public.push_subscriptions (created_at DESC)
  WHERE failed_at IS NULL;

/*
 * One seed row so the bell is not empty on first load. An empty notification
 * centre looks broken, and the owner cannot tell "nothing has happened yet" from
 * "this feature does not work".
 */
INSERT INTO public.notifications (kind, title, body, href, severity, dedupe_key)
VALUES (
  'system_ready',
  'Live alerts are on',
  'Bookings, enquiries, payments, devices ready for handover and any visitor the AI cannot help will now appear here the moment they happen — no page reload.',
  '/admin/notifications',
  'info',
  'system_ready:00018'
)
ON CONFLICT (dedupe_key) DO NOTHING;

SELECT 'Live notifications installed: the console now hears about bookings, enquiries, payments and escalations as they happen.' AS status;
