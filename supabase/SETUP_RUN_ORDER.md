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

Run this after all 15 migrations:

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
  to_regclass('public.leads') AS leads,
  to_regclass('public.agent_conversations') AS agent_conversations,
  to_regclass('public.agent_messages') AS agent_messages;
```

Every column must return the matching table name, not `NULL`.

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
  has_function_privilege('anon', 'public.verify_agent_conversation(uuid,text)', 'EXECUTE')           AS anon_verify_chat;
```

**Every column must return `false`.** If any returns `true`, re-run the
`REVOKE`/`GRANT` block at the end of `00012` before going live.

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
