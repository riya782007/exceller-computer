# Deploy Checklist

## Why this exists

Five consecutive Vercel deploys failed. Every failure was a bug that `tsc`,
`eslint` or `next build` would have caught locally in seconds. The fix is to run
those three commands **before** pushing, rather than using Vercel as the
type-checker.

## Run before every push

```bash
npm install --legacy-peer-deps   # once, or after package.json changes
npm run verify                   # type-check + lint + test + build
```

`npm run verify` must exit 0. If it fails, the deploy will fail — fix it first.

CI (`.github/workflows/ci.yml`) runs the same commands on every push and PR, so
a red check on GitHub means a red deploy on Vercel.

---

## One-time setup

### 1. Database

Run in the Supabase SQL Editor, **in this order, as two separate queries**:

1. `supabase/SETUP_PART_A.sql` — enum extensions
2. `supabase/SETUP_PART_B.sql` — full platform schema

They must be separate runs: PostgreSQL will not let a value added by
`ALTER TYPE … ADD VALUE` be referenced in the same transaction, and Part B's
functions reference the new statuses.

Both scripts are idempotent — re-running them is safe.

### 2. Create the first admin

Create a user in Supabase → Authentication → Users, then:

```sql
UPDATE profiles
SET role = 'admin',
    role_id = (SELECT id FROM roles WHERE key = 'super_admin')
WHERE email = 'you@example.com';
```

### 3. Set the GSTIN

Tax invoices are not legally valid without it:

```sql
UPDATE app_settings SET value = '"07XXXXXXXXXXXZX"'::jsonb
WHERE key = 'business.gstin';
```

### 4. Confirm the legal name

⚠️ `business.legal_name` prints on tax invoices and must match the GST
certificate character-for-character. Currently `Exeller Infosolutions LLP`,
based on the live site and the operational research. **Verify before invoicing.**

```sql
UPDATE app_settings SET value = '"<exact name from GST certificate>"'::jsonb
WHERE key = 'business.legal_name';
```

### 5. Vercel environment variables

Project Settings → Environment Variables. Add to **Production and Preview**, then **redeploy**.
Existing builds do not pick up new variables.

#### Already required (site will not boot without these)

| Variable | How to get it |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Project Settings → API → Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Same page → `anon` `public` key |
| `SUPABASE_SERVICE_ROLE_KEY` | Same page → `service_role`. **Never** prefix with `NEXT_PUBLIC_` |
| `NEXT_PUBLIC_APP_URL` | Your live URL, e.g. `https://exellercomputer.com` |
| `NEXT_PUBLIC_BUSINESS_PHONE` | Workshop number in E.164, e.g. `+919718828173` |

#### Payments (Razorpay is built; keys are what turn it on)

The screenshot of Environment Variables currently has none of these. Until they exist,
the invoice page keeps the free UPI panel and **refuses** to create Razorpay links.

| Variable | How to get it |
|---|---|
| `UPI_VPA` | Your UPI id from the bank or GPay/PhonePe, e.g. `shop@okhdfcbank`. Money lands directly. No fee. |
| `UPI_PAYEE_NAME` | Optional. Name shown in the UPI app. Defaults to Exeller Computer. |
| `RAZORPAY_KEY_ID` | [Razorpay Dashboard](https://dashboard.razorpay.com/) → Account & Settings → API Keys → Generate. Live keys start `rzp_live_`. Test keys start `rzp_test_` and take no real money. |
| `RAZORPAY_KEY_SECRET` | Shown **once** when the key is generated. Store it immediately. |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay → Settings → Webhooks → Add webhook. **This is a secret you type**, not the API key secret. Mixing them up is the usual 401. |

Webhook URL: `https://<your-domain>/api/webhooks/razorpay`  
Events: `payment_link.paid`, `payment_link.cancelled`, `payment_link.expired`

No Google Maps key, no Exotel/Twilio key, and no GPS SDK key are required for the
current GPS or voice features. Live location uses the phone browser + OpenStreetMap.
Voice uses `tel:` and WhatsApp to the shop number already in `NEXT_PUBLIC_BUSINESS_PHONE`.

#### Already present on the Vercel screenshot (keep them)

`ADMIN_ACCESS_CODE`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `PUBLIC_CHAT_RATE_LIMIT_SALT`,
and the four Supabase / app URL variables.

#### WhatsApp and owner alerts (optional, but this is how automation actually reaches a phone)

See `.env.local.example` for the click-by-click. The short list: `WHATSAPP_PHONE_NUMBER_ID`,
`WHATSAPP_ACCESS_TOKEN` (permanent System User token, not the 24-hour one),
`WHATSAPP_VERIFY_TOKEN`, `META_APP_SECRET`, plus `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`
for owner alerts (free, no Meta template).

Redeploy after adding — existing builds do not pick up new variables.

### 6. Regenerate database types

After running the SQL, replace the hand-written types with generated ones:

```bash
export SUPABASE_PROJECT_ID=your-project-ref
npm run gen:types
```

The hand-written `database.ts` is what drifted and caused the `never`-inference
build failure. Generating it removes that class of bug and guarantees the types
match the real schema — the new tables will not be usable from TypeScript until
you do this.

---

## Expected state after setup

| Route | Status |
|---|---|
| `/` | works |
| `/login` | works |
| `/admin/*` | works (admin role required) |
| `/services`, `/estimator`, `/catalog`, `/contact`, `/about` | **404 — not built yet** |

Those public routes are linked from the header and footer but do not exist yet.
They are Phase 1 of the delivery plan in `PLATFORM_ARCHITECTURE.md`.
