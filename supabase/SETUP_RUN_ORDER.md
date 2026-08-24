# Exeller Computer — Supabase setup runbook

## Why the previous query failed

`20240101000008_media_and_whatsapp_audit.sql` assumes that the base platform is already installed. It references `public.profiles`, which is created by `20240101000001_create_profiles.sql`.

The `public.profiles does not exist` error means that migration 00008 was run before the foundational migrations.

## Fresh-project installation order

Open **Supabase Dashboard → SQL Editor → New query**. Copy and run these files **one at a time, in exactly this order**:

1. `supabase/migrations/20240101000000_create_enums.sql`
2. `supabase/migrations/20240101000001_create_profiles.sql`
3. `supabase/migrations/20240101000002_create_inventory.sql`
4. `supabase/migrations/20240101000003_create_repair_jobs.sql`
5. `supabase/migrations/20240101000004_create_job_parts_allocated.sql`
6. `supabase/migrations/20240101000005_create_invoices.sql`
7. `supabase/migrations/20240101000006_create_chat_sessions.sql`
8. `supabase/migrations/20240101000007_create_invoices_bucket.sql`
9. `supabase/migrations/20240101000008_media_and_whatsapp_audit.sql`
10. `supabase/migrations/20240101000009_job_workspace.sql`
11. `supabase/migrations/20240101000010_public_agent_offers.sql`
12. `supabase/migrations/20240101000011_owner_access_code_support.sql`
13. `supabase/migrations/20240101000012_bookable_intake.sql`
14. `supabase/migrations/20240101000013_leads_baseline.sql`
15. `supabase/migrations/20240101000014_agent_conversations.sql`
16. `supabase/migrations/20240101000015_invoice_payments.sql`
17. `supabase/migrations/20240101000016_customer_records.sql`
18. `supabase/migrations/20240101000017_job_parts.sql`
19. `supabase/migrations/20240101000018_live_notifications.sql`
20. `supabase/migrations/20240101000019_geolocation.sql`
21. `supabase/migrations/20240101000020_field_units.sql`
22. `supabase/migrations/20240101000021_job_tracking.sql`
23. `supabase/migrations/20240101000022_fix_service_location.sql`
24. `supabase/migrations/20240101000023_razorpay_payments.sql`
25. `supabase/migrations/20240101000024_live_location.sql`

Do **not** start at 00008. Do **not** run `SETUP_PART_A.sql` or `SETUP_PART_B.sql` during this baseline setup. Those are a later expanded CRM/RBAC architecture and require a separately reviewed migration plan.

## Bootstrap the owner account

1. Create the owner login in **Authentication → Users**, or sign up through the application.
2. Run this query, replacing the email:

```sql
UPDATE public.profiles
SET role = 'admin', is_active = true
WHERE email = 'OWNER_EMAIL_HERE';

SELECT id, full_name, email, role, is_active
FROM public.profiles
WHERE email = 'OWNER_EMAIL_HERE';
```

The result must show `role = admin` and `is_active = true`.

## Verify the installation

Run this after all 25 migrations:

```sql
SELECT
  to_regclass('public.profiles') AS profiles,
  to_regclass('public.inventory_items') AS inventory_items,
  to_regclass('public.repair_jobs') AS repair_jobs,
  to_regclass('public.invoices') AS invoices,
  to_regclass('public.leads') AS leads,
  to_regclass('public.chat_sessions') AS chat_sessions,
  to_regclass('public.business_assets') AS business_assets,
  to_regclass('public.webhook_events') AS webhook_events,
  to_regclass('public.chat_messages') AS chat_messages,
  to_regclass('public.public_agent_offers') AS public_agent_offers,
  to_regclass('public.public_agent_rate_limits') AS public_agent_rate_limits,
  to_regclass('public.bookings') AS bookings,
  to_regclass('public.service_pincodes') AS service_pincodes,
  to_regclass('public.agent_conversations') AS agent_conversations,
  to_regclass('public.agent_messages') AS agent_messages,
  to_regclass('public.payments') AS payments,
  to_regclass('public.payment_orders') AS payment_orders,
  to_regclass('public.job_location_pings') AS job_location_pings;
```

Every column must return the matching table name, not `NULL`.

### Confirm customers no longer need a login

Migration `00016` removes the foreign key that tied every customer record to a
Supabase account. Until it is run, no customer can exist — so no repair job and no
invoice can be created, and every booking fails to convert.

This must return **zero rows**:

```sql
SELECT conname
FROM pg_constraint
WHERE conrelid = 'public.profiles'::regclass
  AND contype = 'f'
  AND confrelid = 'auth.users'::regclass;
```

Then check the customer picker has something in it, after adding one at
`/admin/customers/new`:

```sql
SELECT count(*) AS customers FROM public.profiles WHERE role = 'customer';
```

### Confirm stock now moves when a part is fitted

Migration `00017` adds the cost captured at the moment of fitting, plus returns and
per-job totals. Before it is run, the parts panel on a job card cannot record cost,
so job margin stays unknown.

```sql
SELECT
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'job_parts_allocated'
      AND column_name = 'cost_price'
  ) AS has_cost_price,
  to_regprocedure('public.return_part_from_job(uuid)')            IS NOT NULL AS has_return,
  to_regprocedure('public.job_parts_summary(uuid)')               IS NOT NULL AS has_summary,
  to_regprocedure('public.item_allocation_history(uuid,integer)') IS NOT NULL AS has_history;
```

All four must be `true`.

Then fit a part on any approved job at `/admin/jobs/<id>` and confirm the shelf
count fell by the quantity fitted. If the count does not move, stock is fiction and
nothing below it can be trusted:

```sql
SELECT i.sku, i.name, i.quantity AS on_shelf,
       coalesce(sum(a.quantity), 0) AS fitted_to_jobs
FROM public.inventory_items i
LEFT JOIN public.job_parts_allocated a ON a.item_id = i.id
GROUP BY i.id, i.sku, i.name, i.quantity
ORDER BY fitted_to_jobs DESC
LIMIT 10;
```

### Confirm live alerts are recording

Migration `00018` adds the notification centre and the real-time signal. The console
degrades gracefully without it — the bell names this file instead of breaking — but
nothing is recorded until it runs.

```sql
SELECT
  to_regclass('public.notifications')                     AS notifications,
  to_regclass('public.push_subscriptions')                AS push_subscriptions,
  to_regprocedure('public.create_notification(text,text,text,text,text,text,uuid,text)') IS NOT NULL AS has_create,
  to_regprocedure('public.mark_notifications_read(uuid[])') IS NOT NULL AS has_mark_read;
```

Then check the triggers are attached. All five must be present:

```sql
SELECT tgname, relname
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal
  AND tgname LIKE 'trg_notify%'
ORDER BY relname, tgname;
```

The real test is to make a booking on `/book` and confirm a row appears:

```sql
SELECT kind, severity, title, created_at
FROM public.notifications
ORDER BY created_at DESC
LIMIT 5;
```

**If the broadcast is unavailable**, the console still works — it falls back to
checking every 25 seconds, and the bell says "Checking every 25s" instead of "Live".
`realtime.send()` does not exist on older Supabase projects; the migration checks for
it rather than assuming, so a missing function is a slower console, not a failed
paste. To confirm which path is active:

```sql
SELECT to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL AS broadcast_available;
```

### Confirm bookings now carry a location

Migration `00019` populates `bookings.latitude` / `longitude`, which have existed
since `00012` with nothing ever writing to them.

```sql
SELECT
  to_regprocedure('public.haversine_km(numeric,numeric,numeric,numeric)') IS NOT NULL AS has_haversine,
  to_regprocedure('public.workshop_origin()')                             IS NOT NULL AS has_origin,
  to_regprocedure('public.resolve_service_location(text,numeric,numeric,numeric)') IS NOT NULL AS has_resolve,
  to_regprocedure('public.set_booking_location(text,numeric,numeric,numeric)')      IS NOT NULL AS has_set_location,
  to_regclass('public.geocode_cache')                                     IS NOT NULL AS has_cache;
```

Check the seeded area centroids landed. Every serviced pincode must have a
coordinate and a sane distance from the workshop — a distance above ~40 km means a
centroid is wrong:

```sql
SELECT sp.pincode, sp.area_name, sp.latitude, sp.longitude, sp.centroid_samples,
       public.haversine_km(o.latitude, o.longitude, sp.latitude, sp.longitude) AS km_from_shop
FROM public.service_pincodes sp, public.workshop_origin() o
ORDER BY km_from_shop;
```

**The seeded coordinates are approximate.** A pincode covers square kilometres and
has no single true point. `centroid_samples` shows how many real device fixes have
been folded in — the system corrects its own estimates as customers share locations,
so these become measurements rather than guesses. To correct one by hand:

```sql
UPDATE public.service_pincodes
SET latitude = 28.6220, longitude = 77.0560, centroid_samples = 0
WHERE pincode = '110046';
```

If the workshop ever moves, change `public.workshop_origin()` and
`WORKSHOP_ORIGIN` in `src/lib/geo/distance.ts`. Those are the only two places.

Finally, make a doorstep booking on `/book` and confirm it was located:

```sql
SELECT reference, mode, pincode, geo_source, geo_accuracy_m, distance_km
FROM public.bookings
WHERE mode IN ('pickup_drop', 'on_site')
ORDER BY created_at DESC
LIMIT 5;
```

`geo_source` must be populated. `pincode_centroid` means the address was used;
`device_gps` means the customer tapped "share my location", which is accurate to
tens of metres. **Nothing in the console shows a distance without also showing which
of the two it came from** — a 2 km guess and a 20 m fix occupy the same columns, and
treating them alike sends a technician to the wrong street.

### Confirm dispatch is installed

Migration `00021` — file `20240101000020_field_units.sql` — makes technicians and
partner shops dispatchable, and gives repair jobs a location of their own.

```sql
SELECT
  to_regprocedure('public.nearest_field_units(numeric,numeric,service_mode,text,integer)') IS NOT NULL AS has_nearest,
  to_regprocedure('public.field_unit_roster()')                        IS NOT NULL AS has_roster,
  to_regprocedure('public.assign_job_to_unit(uuid,uuid,boolean)')       IS NOT NULL AS has_assign,
  to_regprocedure('public.set_unit_duty(uuid,boolean)')                IS NOT NULL AS has_duty,
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'unit_kind') AS has_unit_kind,
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'repair_jobs' AND column_name = 'service_latitude') AS has_job_geo;
```

All six must be `true`.

Existing technicians are converted to in-house units automatically. Check who is now
dispatchable, and note that a unit with no `base_latitude` can still be assigned by
hand but will always rank last — a distance measured from a place nobody works from
would be worse than no distance at all:

```sql
SELECT full_name, unit_kind, base_pincode, base_latitude IS NOT NULL AS can_be_ranked,
       service_radius_km, on_duty, is_active, array_length(skills, 1) AS skill_count
FROM public.profiles
WHERE unit_kind IS NOT NULL
ORDER BY is_active DESC, full_name;
```

Then confirm jobs picked up their location. Jobs converted from a booking before this
migration were backfilled:

```sql
SELECT job_card_number, service_mode, service_pincode, service_geo_source, distance_km
FROM public.repair_jobs
WHERE service_latitude IS NOT NULL
ORDER BY received_at DESC
LIMIT 10;
```

A walk-in job legitimately has no service location — the customer brings the device
in. Only `pickup_drop` and `on_site` jobs need one.

## Verify the booking functions are not reachable from the browser

Migration `00012` creates functions that write bookings and drive their
lifecycle. They are meant to be called only by the server, never by a visitor
holding the public anon key.

Supabase grants `EXECUTE` on new `public` functions to `anon` and
`authenticated` by default, and `REVOKE ... FROM PUBLIC` does **not** remove an
explicit grant — so the migration revokes those roles by name. Confirm it worked:

```sql
SELECT
  has_function_privilege('anon', 'public.create_booking(jsonb)', 'EXECUTE')                          AS anon_create,
  has_function_privilege('anon', 'public.convert_booking_to_job(uuid)', 'EXECUTE')                   AS anon_convert,
  has_function_privilege('anon', 'public.reschedule_booking(uuid,timestamptz,timestamptz)', 'EXECUTE') AS anon_reschedule,
  has_function_privilege('anon', 'public.anonymise_stale_bookings(integer)', 'EXECUTE')              AS anon_purge,
  has_function_privilege('anon', 'public.start_agent_conversation(text)', 'EXECUTE')                 AS anon_start_chat,
  has_function_privilege('anon', 'public.verify_agent_conversation(uuid,text)', 'EXECUTE')           AS anon_verify_chat,
  has_function_privilege('anon', 'public.record_invoice_payment(uuid,numeric,payment_method,text,text,uuid)', 'EXECUTE') AS anon_record_payment,
  has_function_privilege('anon', 'public.delete_invoice_payment(uuid)', 'EXECUTE')                   AS anon_delete_payment,
  has_function_privilege('anon', 'public.upsert_customer(text,text,text,text)', 'EXECUTE')           AS anon_upsert_customer,
  has_function_privilege('anon', 'public.allocate_part_to_job(uuid,uuid,integer,uuid)', 'EXECUTE')   AS anon_allocate_part,
  has_function_privilege('anon', 'public.return_part_from_job(uuid)', 'EXECUTE')                     AS anon_return_part,
  has_function_privilege('anon', 'public.job_parts_summary(uuid)', 'EXECUTE')                        AS anon_parts_summary,
  has_function_privilege('anon', 'public.item_allocation_history(uuid,integer)', 'EXECUTE')          AS anon_parts_history,
  has_function_privilege('anon', 'public.create_notification(text,text,text,text,text,text,uuid,text)', 'EXECUTE') AS anon_create_notification,
  has_function_privilege('anon', 'public.mark_notifications_read(uuid[])', 'EXECUTE')               AS anon_mark_read,
  has_function_privilege('anon', 'public.unread_notification_count()', 'EXECUTE')                   AS anon_unread_count,
  has_function_privilege('anon', 'public.set_booking_location(text,numeric,numeric,numeric)', 'EXECUTE') AS anon_set_location,
  has_function_privilege('anon', 'public.refine_pincode_centroid(text,numeric,numeric,numeric)', 'EXECUTE') AS anon_refine_centroid,
  has_function_privilege('anon', 'public.field_visits_for_day(date)', 'EXECUTE')                    AS anon_field_visits,
  has_function_privilege('anon', 'public.nearest_field_units(numeric,numeric,service_mode,text,integer)', 'EXECUTE') AS anon_nearest_units,
  has_function_privilege('anon', 'public.field_unit_roster()', 'EXECUTE')                           AS anon_roster,
  has_function_privilege('anon', 'public.assign_job_to_unit(uuid,uuid,boolean)', 'EXECUTE')          AS anon_assign,
  has_function_privilege('anon', 'public.set_unit_duty(uuid,boolean)', 'EXECUTE')                    AS anon_set_duty;
```

**Every column must return `false`.** If any returns `true`, re-run the
`REVOKE`/`GRANT` block at the end of `00012` before going live.

### Confirm job tracking is installed, and the token boundary holds

Migration `00021` — file `20240101000021_job_tracking.sql` — lets a customer follow a
repair and message the shop through a secret link, with no account.

```sql
SELECT
  to_regprocedure('public.resolve_job_by_token(text)')          IS NOT NULL AS has_resolve,
  to_regprocedure('public.job_thread_by_token(text)')           IS NOT NULL AS has_thread,
  to_regprocedure('public.post_job_message_by_token(text,text)') IS NOT NULL AS has_post,
  to_regprocedure('public.issue_job_track_token(uuid)')          IS NOT NULL AS has_issue,
  to_regclass('public.job_messages')                            IS NOT NULL AS has_messages;
```

All five must be `true`.

The token functions are the *only* new functions a browser may call, because the token
itself is the credential. The functions that must never be reachable — issuing a link,
posting as staff — must all be `false`; the three customer-facing ones are intentionally
granted to `anon`:

```sql
SELECT
  -- Must be FALSE — staff-only.
  has_function_privilege('anon', 'public.issue_job_track_token(uuid)', 'EXECUTE')            AS anon_issue,
  has_function_privilege('anon', 'public.post_job_message_as_staff(uuid,uuid,text)', 'EXECUTE') AS anon_post_staff,
  has_function_privilege('anon', 'public.job_token_hash(text)', 'EXECUTE')                   AS anon_hash,
  -- Intentionally TRUE — the token is the credential, and each returns a curated subset.
  has_function_privilege('anon', 'public.resolve_job_by_token(text)', 'EXECUTE')             AS anon_resolve,
  has_function_privilege('anon', 'public.post_job_message_by_token(text,text)', 'EXECUTE')   AS anon_post_customer;
```

The first three **false**, the last two **true**. And confirm the raw token is never
stored — only its hash:

```sql
SELECT job_card_number,
       track_token_hash IS NOT NULL AS has_link,
       length(track_token_hash) AS hash_len,   -- 64 (sha256 hex) when a link exists
       track_token_revoked_at IS NOT NULL AS revoked
FROM public.repair_jobs
WHERE track_token_hash IS NOT NULL
ORDER BY track_token_issued_at DESC NULLS LAST
LIMIT 5;
```

To test end to end: open any job in the console, use **Customer chat → Create tracking
link**, open the link in a private window, and confirm you see the repair timeline and
can send a message that appears back in the console.

### Confirm the coverage-check repair (migration 00022) — run this even on an existing install

Migration `00019` shipped `resolve_service_location()` using a PL/pgSQL `RECORD`
variable with no "no rows" guard. When `SELECT ... INTO` returns no rows a `RECORD` is
left **unassigned**, and any field reference then raises
`record "v_area" is not assigned yet`.

`service_pincodes` holds six areas around Dwarka Mor, so **any visitor typing a pincode
outside those six hit a database error** instead of the intended answer — and the
intended answer was already written correctly (`'serviced', v_area.pincode IS NOT NULL`).
The "we do not cover that for doorstep, but you can still walk in" path, which is what
keeps an out-of-range customer, was unreachable.

Migration `00022` replaces the function with scalar variables, which are simply set to
NULL when no row matches. Same signature, same return shape, same grants.

Running `00022` prints its own proof. Confirm the last three columns:

```sql
SELECT
  (public.resolve_service_location('110059') ->> 'serviced')::BOOLEAN AS served_area_ok,
  (public.resolve_service_location('110001') ->> 'ok')::BOOLEAN       AS unserved_no_longer_raises,
  (public.resolve_service_location('110001') ->> 'serviced')::BOOLEAN AS unserved_reports_false,
  public.resolve_service_location('110001') ->> 'area_name'           AS unserved_area_name_is_null;
```

Expected: `true`, `true`, `false`, `NULL`. Before the repair, the second query raised
instead of returning a row at all.

Then confirm it end to end on the site: open `/book`, choose pickup or on-site, and type
a pincode you do not serve — for example `110001`. It must say the area is not covered
for doorstep while still offering a walk-in, not show an error.

**If you are checking for this bug class elsewhere**, the rule is: a `RECORD` variable is
only safe when the `SELECT ... INTO` that fills it is immediately followed by
`IF NOT FOUND THEN RETURN`. `assign_job_to_unit` and `resolve_job_by_token` both do this
and are correct; scalar targets never have the problem.

### Confirm Razorpay collection (migration 00023)

```sql
SELECT
  to_regclass('public.payment_orders')                                        IS NOT NULL AS has_orders,
  to_regprocedure('public.settle_payment_order(text,text,bigint,text)')       IS NOT NULL AS has_settle,
  to_regprocedure('public.close_payment_order(text,text)')                    IS NOT NULL AS has_close,
  to_regprocedure('public.payment_link_by_token(text)')                       IS NOT NULL AS has_token_link,
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'payments'
            AND column_name = 'gateway_payment_id')                                       AS has_gateway_id;
```

All five must be `true`.

**The constraint that matters most** is the unique index on `payments.gateway_payment_id`.
It is what makes a replayed Razorpay webhook physically unable to credit the same payment
twice — a guarantee enforced by the database rather than by application flow:

```sql
SELECT conname, contype
FROM pg_constraint
WHERE conrelid = 'public.payments'::regclass
  AND conname = 'payments_gateway_payment_id_key';
```

One row, `contype = 'u'`.

Then the privilege boundary. Only the customer-facing token function may be reachable
from a browser; settling and closing payments must not be:

```sql
SELECT
  -- Must be FALSE.
  has_function_privilege('anon', 'public.settle_payment_order(text,text,bigint,text)', 'EXECUTE') AS anon_settle,
  has_function_privilege('anon', 'public.close_payment_order(text,text)', 'EXECUTE')              AS anon_close,
  has_function_privilege('anon', 'public.latest_payment_order(uuid)', 'EXECUTE')                  AS anon_latest,
  -- Intentionally TRUE — the tracking token is the credential, and it returns only a URL and an amount.
  has_function_privilege('anon', 'public.payment_link_by_token(text)', 'EXECUTE')                 AS anon_token_link;
```

First three **false**, last one **true**.

## Razorpay keys and the webhook

Three environment variables, all server-side. None is `NEXT_PUBLIC_`.

| Variable | Where it comes from |
|---|---|
| `RAZORPAY_KEY_ID` | Razorpay Dashboard → Account & Settings → API Keys |
| `RAZORPAY_KEY_SECRET` | Shown once when the key is generated |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay Dashboard → Settings → Webhooks — **the secret you type on the webhook, not the API key secret** |

Mixing up the last two is the most common Razorpay integration mistake, and the symptom is
that every webhook is rejected with a 401 while the keys themselves work fine.

**Add the webhook** at Razorpay → Settings → Webhooks:

- URL: `https://<your-domain>/api/webhooks/razorpay`
- Active events: `payment_link.paid`, `payment_link.cancelled`, `payment_link.expired`

Until `RAZORPAY_WEBHOOK_SECRET` is set, the console **refuses to create payment links at
all**. That is deliberate: a link without a verified webhook takes real money and leaves
the invoice saying unpaid, so the customer gets chased for a bill they already settled.
No link is better than that one.

A key id beginning `rzp_test` is a test key. The invoice panel says so out loud, because a
shop unknowingly running on test keys has been sending links that take no money — and the
only symptom is that nobody ever pays, which looks exactly like customers ignoring them.

### What this costs, and why UPI stays

Razorpay's platform fee is roughly 2% plus 18% GST on that fee, so about **2.36%
effective** — and that applies to UPI as well. The zero-MDR mandate covers the *bank
network*, not a gateway's platform fee, so "UPI through Razorpay" is not free.

The zero-fee UPI intent link from migration 00015 therefore stays, and both appear on the
invoice with the fee shown before you choose. For a customer at the counter, UPI at 0% is
simply better. For an ₹18,000 motherboard job where EMI closes the sale, or a customer who
is not in the shop, ~₹425 of fee buys a collection that reconciles itself.

### Confirm live GPS and callback (migration 00024)

```sql
SELECT
  to_regclass('public.job_location_pings') IS NOT NULL AS has_pings,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'repair_jobs'
      AND column_name = 'location_share_until'
  ) AS has_share_window,
  to_regprocedure('public.ping_job_location(uuid,numeric,numeric,integer,uuid)') IS NOT NULL AS has_ping,
  to_regprocedure('public.location_by_token(text)') IS NOT NULL AS has_token_location,
  to_regprocedure('public.request_callback_by_token(text)') IS NOT NULL AS has_callback;
```

All five must be `true`.

Then the privilege boundary. The customer-facing functions may be reachable from a
browser; writing a ping must not be:

```sql
SELECT
  has_function_privilege('anon', 'public.ping_job_location(uuid,numeric,numeric,integer,uuid)', 'EXECUTE') AS anon_ping,
  has_function_privilege('anon', 'public.stop_job_location_share(uuid)', 'EXECUTE') AS anon_stop,
  has_function_privilege('anon', 'public.location_by_token(text)', 'EXECUTE') AS anon_location,
  has_function_privilege('anon', 'public.request_callback_by_token(text)', 'EXECUTE') AS anon_callback;
```

First two **false**, last two **true**.

## Purge closed bookings on a schedule (DPDP)

Bookings hold a name, mobile number and — for doorstep jobs — a home address.
Cancelled and no-show records stop serving that purpose once they are closed, so
`anonymise_stale_bookings()` strips the personal fields and keeps only the
anonymous slot record for capacity planning. Converted bookings are untouched:
they belong to a repair job and invoice with their own retention under tax rules.

Nothing calls it automatically. Schedule it, e.g. with `pg_cron`:

```sql
SELECT cron.schedule(
  'anonymise-stale-bookings',
  '30 20 * * *',                                    -- 02:00 IST
  $$SELECT public.anonymise_stale_bookings(180)$$
);
```

Website agent conversations hold the same kind of data — a name, a mobile
number and a description of the device — for anyone who chatted and agreed to be
contacted. `anonymise_stale_agent_conversations()` strips the personal fields and
deletes the transcript for conversations that never became a booking or a lead,
while leaving converted ones alone (those belong to records with their own
retention). Schedule it the same way:

```sql
SELECT cron.schedule(
  'anonymise-stale-agent-conversations',
  '45 20 * * *',                                    -- 02:15 IST
  $$SELECT public.anonymise_stale_agent_conversations(90)$$
);
```

## Get told when work arrives (Telegram — about a minute, free)

Do this one **first**. Until an alert channel exists, a booking made at 9pm is
discovered the next morning, and the entire console is built around replying
within the hour.

Telegram is the recommended channel, and deliberately ranked above WhatsApp for
this job. WhatsApp only permits a free-form message within 24 hours of the
recipient writing to you, so alerting the owner's own mobile needs a Meta-approved
template and a review queue. Telegram has no template review, no messaging window,
no per-message cost, and no limit that matters at this volume.

### 1. Create the bot

1. Open Telegram and message **@BotFather**.
2. Send `/newbot`, then follow the two prompts (a display name, then a username
   ending in `bot`).
3. It replies with a token like `123456789:AAE...`. Put that in
   `TELEGRAM_BOT_TOKEN`.

### 2. Find your chat id

A bot cannot message you until **you have messaged it first** — this is Telegram's
anti-spam rule and the most common reason setup appears broken.

1. Open your new bot and send it anything, e.g. `hello`.
2. Visit this in a browser, with your token substituted:
   `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates`
3. Find `"chat":{"id":123456789` in the response. That number is your chat id —
   put it in `TELEGRAM_CHAT_ID`.

### 3. Arm the morning briefing

Set `CRON_SECRET` to any long random string. Vercel attaches it to scheduled
invocations; without it the briefing endpoint refuses to run, deliberately, so
nobody who guesses the URL can make your phone buzz.

The schedule itself is already committed in `vercel.json` — 03:30 UTC, which is
09:00 IST.

### 4. Prove it works

Redeploy, then open **`/admin/settings`** and press **Send a test alert**. It
reports which channel delivered, or exactly why nothing did. There is also
**Check Telegram token**, which asks Telegram rather than checking that the
variable is merely non-empty — a revoked token looks identical to a working one
until something needs delivering.

## Collect payments by UPI (no gateway, no fee)

Set one variable and every invoice gains a scannable QR and a tappable link.

```
UPI_VPA=yourshop@okhdfcbank
```

Find it in your bank or payment app — it is the address people already use to pay
you. `UPI_PAYEE_NAME` is optional and defaults to the business name.

**Why not a payment gateway.** Razorpay and the rest charge roughly 2% of every
transaction. A UPI intent link charges nothing, because there is no intermediary:
the customer's app pays your address directly, exactly as if they had typed it in.
On ₹5,00,000 of monthly billing that is about ₹10,000 a month kept in the business.

**What it costs instead.** There is no callback, so nothing tells the software the
money arrived. You record it on the invoice with the UTR once you see it. At a
counter where you are watching the transfer succeed that is a keystroke you are
already making — it would be the wrong trade for an unattended online checkout and
the right one here.

The invoice number travels into the customer's UPI app and bank statement as the
reference, which is what makes matching a UTR to an invoice practical later.

Nothing to sign up for, no keys, no approval. Run migration `00015` first so there
is somewhere to record what you collect.

## Connect WhatsApp (Meta Cloud API)

This is the one part nobody can do for you from inside the codebase — it needs
your Meta Business account. Budget an hour, plus waiting time for template
approval.

### The rule that explains the whole setup

WhatsApp only lets a business send a **free-form** message within **24 hours** of
the customer messaging first. Anything else needs a **template Meta approved in
advance**.

That includes a booking confirmation for someone who booked on the website, and
it includes an alert to your own phone. So the templates below are not optional
polish — without them, notifications only reach people who happen to have
WhatsApp'd you in the last day.

### 1. Create the app

1. Go to <https://developers.facebook.com/apps> → **Create app** → **Business**.
2. In the app dashboard, find **WhatsApp** and click **Set up**.
3. Link it to your Meta Business account when prompted.

### 2. Collect three values

On **WhatsApp → API Setup**:

| Vercel variable | Where |
|---|---|
| `WHATSAPP_PHONE_NUMBER_ID` | The **Phone number ID** under the test or live number. This is an id, not a phone number. |
| `WHATSAPP_WABA_ID` | **WhatsApp Business Account ID** on the same page. Only needed for templates. |
| `META_APP_SECRET` | **App Settings → Basic → App Secret** (click Show). |

### 3. Get a token that does not expire

The token shown on the API Setup page **expires in 24 hours**. Using it means
WhatsApp silently stops working tomorrow. Create a permanent one instead:

1. <https://business.facebook.com/settings> → **Users → System Users**.
2. **Add** a system user, give it the **Admin** role.
3. **Add Assets** → your app → enable **Manage app**.
4. **Generate new token** → select your app → tick **`whatsapp_business_messaging`**
   and **`whatsapp_business_management`** → set expiry to **Never**.
5. Copy it into `WHATSAPP_ACCESS_TOKEN`. It is shown once.

### 4. Add your own phone number

Under **WhatsApp → API Setup → Add phone number**. The number must not already be
on a personal WhatsApp or WhatsApp Business app — if it is, delete that account
first. Meta verifies it by SMS or call, and asks you to set a **two-step PIN**;
write the PIN down, it is needed if the number is ever re-registered.

### 5. Point Meta at this deployment

1. Invent a long random string and set it as `WHATSAPP_VERIFY_TOKEN` in Vercel.
2. **Redeploy** so the variable is live. The handshake fails otherwise.
3. In the app dashboard: **WhatsApp → Configuration → Edit** and enter:
   - **Callback URL:** `https://YOUR-DOMAIN/api/webhooks/whatsapp`
   - **Verify token:** exactly the value you just set
4. Click **Verify and save**. Meta calls the URL once and expects the challenge
   echoed back; if it fails, the variable is missing or the deploy has not
   finished.
5. Click **Manage** next to Webhook fields and subscribe to **`messages`**.

Send a WhatsApp to your business number. It should appear at
`/admin/whatsapp` within a few seconds.

### 6. Register the templates

**Meta → WhatsApp Manager → Message templates → Create template**, category
**Utility** (Utility is approved faster and priced lower than Marketing).

Create these four, then put each template's **name** into the matching Vercel
variable:

| Variable | Suggested body |
|---|---|
| `WHATSAPP_TEMPLATE_BOOKING_CONFIRMED` | `Hello {{1}}, your repair slot at Exeller Computer is confirmed for {{2}}. Reference {{3}}. Nothing is charged until you approve the quote.` |
| `WHATSAPP_TEMPLATE_BOOKING_RESCHEDULED` | `Hello {{1}}, your repair slot has been moved to {{2}}. Reference {{3}}. Reply if that does not suit you.` |
| `WHATSAPP_TEMPLATE_BOOKING_CANCELLED` | `Hello {{1}}, your {{2}} slot has been cancelled. Reason: {{3}}. Reply and we will find another time.` |
| `WHATSAPP_TEMPLATE_OWNER_ALERT` | `{{1}} — {{2}}` |

The `{{1}}`, `{{2}}`, `{{3}}` placeholders must appear in that order, because the
code passes the values positionally. Approval usually takes minutes to a few
hours.

### 7. Alerts to your own phone

Set `OWNER_ALERT_WHATSAPP` to **your personal mobile**, not the business number —
a number cannot message itself, and the code refuses if you use the business one.
Leave it blank to switch alerts off.

Then check `/admin/settings`, which reports what is connected without printing any
credential.

## Required Vercel variables

The application needs these before using admin, lead capture, media or WhatsApp flows:

```text
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
```

For WhatsApp intake, add at least one protected webhook authentication mechanism:

```text
N8N_WEBHOOK_SECRET
WEBHOOK_SIGNING_SECRET
```

For the public visitor agent, also configure server-only AI and rate-limit values, then enable Vercel Firewall / bot protection for `/api/public-chat` before making the assistant public:

```text
OPENAI_API_KEY
OPENAI_MODEL=gpt-4.1-mini
PUBLIC_CHAT_RATE_LIMIT_SALT
```

`PUBLIC_CHAT_RATE_LIMIT_SALT` must be a long random secret and must never use the `NEXT_PUBLIC_` prefix. Migration 00010 provides an atomic, shared per-visitor quota; Vercel Firewall provides the additional edge protection against bot traffic.

Never prefix service, webhook, OpenAI, or rate-limit secrets with `NEXT_PUBLIC_`.
