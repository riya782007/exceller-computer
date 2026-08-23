# Exeller marketplace: technology decisions and cost

Review of the proposed marketplace architecture, corrected against what is already
built in this repository and against current (August 2026) vendor pricing and
Indian regulation.

Sources are linked inline. Third-party content has been rephrased and summarised
for compliance with licensing restrictions.

---

## 1. What the owner actually asked for

His three messages contain one criticism and one brief.

**The criticism:** *"less automation and AI and chat bot integration, it seems
website, dashboard, Inventory, CRM type."* He is saying the system **records**
work rather than **generating and routing** it. That judgement is fair about the
original build and is largely addressed by the AI assistant and lead inbox now in
place — but it remains true of the core operating model: jobs still arrive because
a human answered a phone.

**The brief**, decoded into buildable units:

| He asked for | What it actually means | Hard part |
| --- | --- | --- |
| Omnichannel, Android + iOS + web | Three clients, one API | Not the apps — keeping one source of truth |
| Multi-vendor | Independent shops/technicians take Exeller's jobs | **Getting vendors to sign up** |
| Real-time service marketplace | Live state, not page refreshes | Presence accuracy when phones sleep |
| Online booking | Customer picks slot without calling | Honest capacity, not a fake calendar |
| Google Maps geolocation + nearest-vendor matching | Spatial query | Cost control on Maps APIs |
| Real-time availability | Online / busy / en route | Stale state is worse than no state |
| Multi-vendor request dispatch | Offer → accept → fallback | Race conditions on accept |
| Customer–vendor chat + voice | Talk without leaking phone numbers | Preventing off-platform leakage |
| WhatsApp integration | Book and get updates in WhatsApp | Per-message cost after Oct 2026 |
| AI chatbot | Agent that books, not an FAQ | Letting AI write to the DB safely |
| Live notifications | Push + WhatsApp + email | One event → many channels, no duplicates |
| GPS tracking | Customer watches technician approach | Android 14/15 foreground-service rules |
| Payment integration | UPI/cards, vendor gets their share | **Split-settlement eligibility** |
| Common backend + real-time API | One backend behind all of it | Already true here |

**And the question he actually wants answered:** *"pls let me know the cost of the
above requirement roughly."* That is section 5.

---

## 2. Start here: the foundation is already the recommended one

The blueprint states the repository was inaccessible and therefore proposes an
eleven-phase Strangler Fig migration onto Supabase + Next.js + Vercel.

**That migration is unnecessary. This repository is already Supabase + Next.js +
Vercel.** There is nothing to strangle.

Already in production:

| Capability | Where |
| --- | --- |
| Next.js 15 (App Router) + React 19 + Tailwind + Zod | `package.json` |
| Supabase Postgres, 12 migrations, RLS throughout | `supabase/migrations/` |
| Auth (owner access code, HMAC-signed sessions) | `src/lib/auth/` |
| Service catalog, price bands, warranty/turnaround terms | `src/lib/catalog/services.ts` |
| Repair job lifecycle with enforced transitions | `transition_job_status()` |
| GST invoicing + PDF generation + storage | `src/lib/actions/invoices.ts` |
| Inventory with parts allocation | `inventory_items`, `job_parts_allocated` |
| Lead capture from web + estimator | `leads`, `src/lib/actions/leads.ts` |
| AI assistant, EN/HI/Hinglish, voice input, grounded | `src/lib/ai/`, `/api/public-chat` |
| WhatsApp inbound webhook (signed, idempotent) | `/api/webhooks/whatsapp` |
| Admin console with live lead inbox | `src/app/admin/` |
| Owner Copilot | `/admin/agent` |

**What is genuinely missing for a marketplace:**

1. PostGIS — not enabled, no coordinates stored anywhere
2. Vendors — no vendor entity, KYC, service area or availability model
3. Dispatch — no offer/accept/timeout state machine
4. Realtime — Supabase Realtime is available but unused; nothing subscribes
5. Mobile — no React Native project
6. Outbound WhatsApp — inbound capture only, by design
7. Payments — no gateway at all; invoices are records, not collection
8. Voice masking — none

That is a materially smaller and cheaper project than the blueprint describes,
because roughly 40% of a marketplace is the boring operational core — jobs,
parts, invoicing, tax, auth, admin — and that part exists and works.

---

## 3. Four findings that change the plan

### 3.1 Razorpay Route may not be available to Exeller yet

The blueprint's strongest recommendation is *"integrating Razorpay Route from day
one."* Route's own FAQ states an eligibility requirement: domestic turnover above
**₹40 lakh** (or export turnover above ₹5 lakh) in the current or preceding
financial year — [Razorpay Route FAQs](https://razorpay.com/docs/payments/route/faqs/?preferred-country=IN).

For a single repair shop entering the marketplace model, that is a plausible
blocker, and it gates the entire payment design. **Confirm eligibility before any
payment code is written.**

If Exeller does not clear the threshold, the alternative is
[Cashfree Easy Split](https://www.cashfree.com/en/marketplace-settlements/), which
provides vendor KYC, configurable settlement cycles and line-item reconciliation
— [vendor KYC](https://www.cashfree.com/docs/payments/split/vendor/kyc),
[reconciliation](https://www.cashfree.com/docs/payments/split/reports/recon).

Also note RBI's Payment Aggregator Directions 2025 require merchant funds to be
credited no later than T+1 — [Razorpay](https://razorpay.com/blog/settlement-transparency-the-complete-merchant-playbook-for-questioning-your-payment-gateway-in-2026/).

**Do not route vendor money through Exeller's own account as an interim measure.**
It inflates Exeller's declared revenue with money that belongs to vendors and
creates a tax position that is expensive to unwind.

### 3.2 The recommended AI models are a generation out of date

The blueprint recommends GPT-4o-mini and Gemini 2.5 Flash-Lite. Both are
superseded. Current budget tier with tool calling:

| Model | Input / output per 1M tokens | Note |
| --- | --- | --- |
| **Gemini 3.1 Flash-Lite** | ~$0.25 / $1.00 | Cheapest capable tier, 1M context — [Digital Applied](https://www.digitalapplied.com/blog/gemini-3-1-flash-lite-cheapest-ai-model-beats-gpt-5-mini) |
| **GPT-5 mini** | ~$0.25–0.40 / $1.60–2.00 | Strong on OpenAI-native tool workflows — [IntuitionLabs](https://intuitionlabs.ai/articles/llm-api-pricing-comparison-2025) |
| GPT-5 nano | ~$0.05 / $0.40 | Classification and routing only |
| Gemini 3.5 Flash | higher | Reported best-in-class multi-step tool orchestration — [CodingFleet](https://codingfleet.com/blog/gpt-5-5-vs-gemini-3-5-flash/) |

**Recommendation:** keep the existing OpenAI Responses integration and move the
default to **GPT-5 mini**, which is a one-line environment change — the code
already reads `OPENAI_MODEL` (`src/lib/ai/openai-responses.ts`). Revisit
Gemini 3.1 Flash-Lite if AI cost ever becomes a top-three line item; it will not
at Exeller's volume.

Also budget for the fact that Meta's own in-WhatsApp AI replies are billed per
token from 1 August 2026 — [Wati](https://www.wati.io/en/blog/whatsapp-api-pricing-guide/).
Prefer our own agent over Meta's.

### 3.3 The tax exposure is TCS + GSTR-8, not Section 9(5)

The blueprint gestures at GST and TCS without landing the distinction, which
matters because the two regimes are very different in effort:

- **Section 9(5)** makes the platform liable for the *whole* GST on certain
  notified services — currently cab rides, accommodation and food delivery
  ([Aditya Birla Capital](https://www.adityabirlacapital.com/abc-of-money/gst-on-notified-services-ecommerce-operators-95),
  [ClearTax](https://cleartax.in/s/gst-impact-on-cabs)). **Laptop repair is not on
  that list.** Exeller does not become the deemed supplier.
- **Section 52** makes the platform collect **TCS at 0.5%** on taxable supplies
  by other suppliers through it, where the platform collects the money
  ([ClearTax](https://cleartax.in/s/gst-registration-for-ecommerce),
  [Sovos](https://sovos.com/in/tax-collected-at-source-tcs-by-an-e-commerce-operator-all-you-need-to-know/)).
  That is the regime Exeller enters, and it brings a **monthly GSTR-8 return**
  ([ClearTax](https://cleartax.in/s/gstr-8-gst-return)).

So: the day the first third-party vendor is paid through the platform, Exeller
acquires a recurring monthly compliance filing. That is an operating cost and a
process, not a line of code. It is also a strong argument for keeping Phase 1
single-vendor.

### 3.4 WhatsApp gets more expensive on 1 October 2026 — and there is a lever

Confirmed: from 1 October 2026 free-form service replies inside the 24-hour
window become billable, and utility templates lose their in-window free status —
[Wati](https://www.wati.io/en/blog/whatsapp-service-message-pricing/),
[ChatMaxima](https://chatmaxima.com/whatsapp-api-pricing/india/).

The blueprint's mitigation is "minimise round-trips", which is right but weak.
The lever it missed: **Click-to-WhatsApp Ads open a 72-hour free messaging
window** — [Ozonetel](https://ozonetel.com/whatsapp-business-api/). For a business
already advertising locally, routing ad clicks into WhatsApp converts paid
messaging into free messaging for three days. That belongs in the acquisition
design, not just the cost model.

Note also that going direct to Meta's Cloud API avoids BSP subscription fees,
which run roughly ₹1,500–5,000/month on top of Meta's per-message charges —
[AiSensy](https://m.aisensy.com/blog/whatsapp-api-providers/).

### 3.5 Two costs the blueprint omitted entirely

- **Background GPS is paid software.** The Transistorsoft plugin the blueprint
  correctly recommends requires a licence for release builds: **$399 one-time**,
  covering both iOS and Android for one app identifier —
  [pricing](https://shop.transistorsoft.com/products/react-native-background-geolocation-premium-license),
  [licensing FAQ](https://docs.transistorsoft.com/help/faq/). Two apps
  (customer + vendor) only need it in the vendor app. Debug builds run unlicensed.
- **Mapbox mobile is priced per monthly active user, not per map load.** Web is
  session-based with a free allowance; mobile SDKs bill MAU —
  [Mapbox pricing](https://www.mapbox.com/pricing),
  [docs](https://docs.mapbox.com/accounts/guides/pricing/). The blueprint's flat
  "50,000 free map loads" only describes the web side.

### 3.6 One piece of good news: DPDP has runway

The DPDP Rules 2025 were notified on 13 November 2025 with an **18-month phased
rollout, full compliance around 13 May 2027** —
[Thales](https://cpl.thalesgroup.com/sites/default/files/content/compliance_brief/india-dpdp-rules-2025-compliance-guide-cb.pdf),
[Fisher Phillips](https://www.fisherphillips.com/en/insights/insights/indias-new-data-privacy-rules-are-here).
Itemised notice, purpose-based retention and 72-hour breach notification are the
substantive duties — [EY](https://www.ey.com/en_in/insights/cybersecurity/transforming-data-privacy-digital-personal-data-protection-rules-2025).

The obligations are real but not immediate. Build **itemised consent** and
**per-purpose retention** into the vendor and GPS schema from the start anyway:
both are nearly free to design in now and expensive to retrofit across a live
marketplace.

---

## 4. Corrected stack

Where the blueprint is right, it is right. Changes are marked.

| Layer | Decision | Why |
| --- | --- | --- |
| Web + admin | **Keep Next.js 15 on Vercel** | Already built, already fast, already SEO-indexed |
| Database | **Supabase Postgres + enable PostGIS** | Spatial queries in the DB you already have |
| Realtime | **Supabase Realtime** | Already paid for; no Socket.io server to run |
| Auth | **Supabase Auth + existing owner code** | Add real vendor/customer accounts alongside the console code |
| Mobile | **Expo (React Native)** | One codebase; vendor app first, as a PWA if budget is tight |
| Maps – address entry | **Google Places Autocomplete** | Best Indian address quality; used once per address |
| Maps – distance | **PostGIS `ST_DWithin` + GiST index** | Free, in-database, sub-30ms |
| Maps – rendering | **Mapbox** (web sessions, mobile MAU) | Cheaper than Google; ⚠️ two different pricing models |
| Maps – final ETA | **Google Routes, top 3 vendors only** | Most expensive call, made fewest times |
| GPS | **Transistorsoft plugin** ⚠️ **$399 licence** | Only library that survives Android 14/15 foreground rules |
| Chat | **Supabase Realtime on a `messages` table** | No third-party chat bill; history stays queryable for AI + audit |
| Voice | **Exotel call masking** | Indian rates, number privacy, prevents platform leakage |
| WhatsApp | **Meta Cloud API direct** | Avoids BSP monthly fee; ⚠️ price up 1 Oct 2026; use CTWA 72h window |
| AI | ⚠️ **GPT-5 mini** (not GPT-4o-mini) | Current budget tier; one env-var change |
| Payments | ⚠️ **Razorpay Route *if eligible*, else Cashfree Easy Split** | ₹40L turnover gate must be checked first |
| Push | **Expo Notifications / FCM** | Free at this scale |
| Tax | ⚠️ **TCS 0.5% + monthly GSTR-8** | Triggered by the first third-party vendor payout |

Everything else in the blueprint's "what not to build" list is correct and should
be respected: no microservices, no Kubernetes, no self-hosted tile server, no
in-app video, no vendor-tiering algorithm in V1.

---

## 5. Cost

Two separate questions. The owner asked about the first.

### 5.1 Build cost

Indian agency rates for a multi-vendor marketplace with two mobile apps, live
dispatch, GPS tracking and split payments typically run **₹18–45 lakh over 5–9
months**. That is the number to compare against.

It is lower here because the operational core exists. Phased, so it can stop at
any point:

| Phase | Scope | Effort | Indicative cost |
| --- | --- | --- | --- |
| **0. Commercial gates** | Confirm split-settlement eligibility, GST/TCS position, whether vendors will actually join | ~1 week | Owner + CA time |
| **1. Booking + payment** | Slots, PostGIS coordinates, Razorpay/Cashfree, WhatsApp confirmations. **Single vendor (Exeller).** | 3–4 weeks | ₹1.5–3 L |
| **2. Vendor platform** | Vendor entity, KYC, service-area geofence, availability toggle, job accept/reject. PWA. | 4–5 weeks | ₹2.5–4.5 L |
| **3. Dispatch engine** | `ST_DWithin` ranking, offer→accept→timeout→next, optimistic locking, Realtime broadcast | 3–4 weeks | ₹2–3.5 L |
| **4. Chat + voice** | Realtime chat, Exotel masked calling | 2 weeks | ₹1–2 L |
| **5. Mobile apps** | Expo customer + vendor apps, background GPS, live tracking | 5–7 weeks | ₹3.5–7 L |
| **6. AI booking agent** | Tool-calling agent that books through the same guarded API | 2–3 weeks | ₹1–2 L |
| | **Total to full brief** | **5–6 months** | **₹11.5–22 L** |

Plus one-time: Transistorsoft licence ~₹35,000, Apple Developer ~₹9,000/yr,
Google Play ~₹2,200 once.

**Phases 1 and 2 alone — about ₹4–7.5 L — deliver the visible half of the brief:**
online booking, real payment collection, vendors onboarded and taking jobs,
WhatsApp confirmations.

### 5.2 Running cost

| | 100 jobs/mo | 1,000 jobs/mo | 10,000 jobs/mo |
| --- | --- | --- | --- |
| Supabase + Vercel | ₹4,000 | ₹6,000 | ₹14,000 |
| Google Places (address entry) | ₹0 | ₹3,000 | ₹28,000 |
| Mapbox rendering | ₹0 | ₹0 | ₹8,000 |
| Google Routes (top-3 ETA only) | ₹0 | ₹1,500 | ₹14,000 |
| WhatsApp | ₹300 | ₹3,000 | ₹30,000 |
| Exotel masked calls | ₹1,500 | ₹6,000 | ₹55,000 |
| AI (GPT-5 mini) | ₹150 | ₹1,200 | ₹10,000 |
| Payment gateway (~2% of GMV) | *volume-dependent* | | |
| **Infrastructure subtotal** | **~₹6,000** | **~₹21,000** | **~₹1,59,000** |

Gateway fees scale with money moved, not with users, and are the largest variable
cost at scale. At ₹3,000 average job value and 1,000 jobs, ~2% of ₹30 L GMV is
₹60,000/month — three times the entire infrastructure bill. **Commission rate,
not cloud cost, decides whether this business works.**

---

## 6. Sequence by revenue, not by architecture

The blueprint sequences by technical layer. That builds the exciting parts before
the parts that earn money. Reordered by payback:

1. **Online booking + payment collection, single vendor.** Converts the traffic
   the site already gets. Earns from week one. Needs no vendors and no dispatch.
2. **Vendor onboarding.** Nothing else in the brief has any value until vendors
   exist. This is a sales problem wearing a software costume.
3. **Dispatch.** Only worth automating once there are enough vendors that manual
   allocation actually hurts. Below ~5 active vendors, a WhatsApp group
   outperforms an algorithm.
4. **Chat + voice.** Needed once customers and vendors who have never met must
   coordinate.
5. **Mobile apps.** The vendor app earns its cost (GPS, job flow). The customer
   app is largely a wrapper around a site that already works well on mobile —
   build it last, and only if customers ask.
6. **AI booking.** Highest leverage, but only after the booking API it must call
   is stable and correct.

---

## 7. Before writing any code

Four questions whose answers change the design. None are technical.

1. **Will vendors join, and on what commission?** Ask five independent repair
   shops. If they say no, the marketplace does not exist and the correct plan is
   a much cheaper one: booking, payments and dispatch to Exeller's *own*
   technicians.
2. **Does Exeller clear the split-settlement turnover threshold?** Decides
   Razorpay Route vs Cashfree Easy Split, and therefore the payment schema.
3. **Is the business ready for monthly GSTR-8 filing?** The first third-party
   payout starts the clock.
4. **Who answers the phone at 9pm?** Real-time promises create real-time
   obligations. An app that dispatches faster than the team can respond damages
   trust more than the current phone-based process.

---

## 8. Honest assessment

The brief is a well-specified version of Urban Company. It is buildable on the
existing foundation, and the foundation is genuinely the right one — no rewrite,
no migration, no re-platforming.

The risk is not technical. It is that **dispatch, GPS tracking, call masking and
two native apps are all solutions to problems of scale**, and Exeller is not yet
at that scale. Built too early they become fixed cost and maintenance burden
attached to features nobody uses.

The strongest version of this plan is therefore: build Phase 1 and 2, get real
vendors and real online payments running, and let the observed volume decide
whether Phases 3–6 are justified. That is roughly ₹4–7.5 lakh to find out —
against ₹18–45 lakh to build the whole brief on faith.
