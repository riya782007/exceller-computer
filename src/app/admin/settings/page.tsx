import type { Metadata } from 'next'
import Link from 'next/link'
import { createAdminClient } from '@/lib/supabase/admin'
import { whatsAppConfigStatus } from '@/lib/whatsapp/config'
import { ownerAlertNumber } from '@/lib/whatsapp/notify'
import { ownerAlertsConfigured } from '@/lib/notify/owner'
import { telegramCredentials } from '@/lib/notify/telegram'
import { razorpayStatus } from '@/lib/payments/razorpay-config'
import { upiConfig } from '@/lib/payments/upi'
import { AlertTester } from './alert-tester'
import { BUSINESS, siteUrl } from '@/lib/constants'
import { DEFAULT_TAX_CONFIG } from '@/types'
import {
  IconAlert,
  IconArrowRight,
  IconBolt,
  IconBox,
  IconChat,
  IconCheck,
  IconGlobe,
  IconImage,
  IconReceipt,
  IconShield,
  IconSparkle,
  IconTarget,
} from '@/components/admin/icons'
import {
  NoticeBanner,
  Panel,
  PanelBody,
  PanelHeader,
  PageHeader,
  StatusPill,
} from '@/components/admin/ui'

export const metadata: Metadata = { title: 'Settings' }
export const dynamic = 'force-dynamic'

type Readiness = 'live' | 'setup' | 'blocked'

interface Capability {
  icon: (props: { className?: string }) => React.ReactElement
  name: string
  /** What the owner gets in business terms — not a feature description. */
  payoff: string
  state: Readiness
  /** Exact next step when it is not live. */
  next: string
  href?: string
}

const READINESS: Record<Readiness, { tone: 'success' | 'warning' | 'danger'; label: string }> = {
  live: { tone: 'success', label: 'Live' },
  setup: { tone: 'warning', label: 'Needs setup' },
  blocked: { tone: 'danger', label: 'Action required' },
}

export default async function SettingsPage() {
  let supabase: ReturnType<typeof createAdminClient>
  try {
    supabase = createAdminClient()
  } catch {
    return (
      <div className="mx-auto max-w-2xl pt-10">
        <NoticeBanner tone="danger" title="Database connection is not configured">
          <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> is missing, so readiness cannot be measured. Add
          it in your hosting environment variables and redeploy.
        </NoticeBanner>
      </div>
    )
  }

  // Presence of an env var is a fact we can state honestly; we never print values.
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY)

  const hasChatSalt = Boolean(process.env.PUBLIC_CHAT_RATE_LIMIT_SALT)
  const hasCustomCode = Boolean(process.env.ADMIN_ACCESS_CODE)

  // Presence only — the page never prints a credential.
  const whatsapp = whatsAppConfigStatus()
  const hasOwnerAlerts = ownerAlertNumber() !== null
  const hasBookingTemplate = Boolean(process.env.WHATSAPP_TEMPLATE_BOOKING_CONFIRMED)
  const hasTelegram = telegramCredentials() !== null
  const alertsConfigured = ownerAlertsConfigured()
  const hasCronSecret = Boolean(process.env.CRON_SECRET?.trim())
  const razorpay = razorpayStatus()
  const upi = upiConfig()

  // Probe the tables the newer features depend on, so "needs migration" is a
  // measured fact rather than a guess.
  const [offersProbe, chatProbe, mediaProbe, leadsProbe, stockProbe, quotaProbe] = await Promise.all([
    supabase.from('public_agent_offers').select('id', { count: 'exact', head: true }),
    supabase.from('chat_messages').select('id', { count: 'exact', head: true }),
    supabase.from('business_assets').select('id', { count: 'exact', head: true }),
    supabase.from('leads').select('id', { count: 'exact', head: true }),
    supabase.from('inventory_items').select('id', { count: 'exact', head: true }),
    // A dry-run of the quota function proves the migration landed, rather than
    // inferring protection from an environment variable alone.
    supabase.rpc('consume_public_agent_rate_limit', {
      p_key_hash: 'f'.repeat(64),
      p_max_requests: 60,
    }),
  ])

  /**
   * A missing relation and a broken connection need different advice, so the
   * error code decides the message. 42P01 = undefined table, 42883 = undefined
   * function; anything else is treated as a connection or permission fault.
   */
  function probeState(error: { code?: string | null } | null): 'ready' | 'missing' | 'unreachable' {
    if (!error) return 'ready'
    return error.code === '42P01' || error.code === '42883' ? 'missing' : 'unreachable'
  }

  const offers = probeState(offersProbe.error)
  const chat = probeState(chatProbe.error)
  const media = probeState(mediaProbe.error)
  const leadsState = probeState(leadsProbe.error)
  const stock = probeState(stockProbe.error)
  const quota = probeState(quotaProbe.error)

  const offersReady = offers === 'ready'
  const chatReady = chat === 'ready'
  const mediaReady = media === 'ready'
  const leadsReady = leadsState === 'ready'

  const CONNECTION_HINT = 'Database could not be reached. Check the Supabase connection before running any migration.'

  const capabilities: Capability[] = [
    {
      icon: IconTarget,
      name: 'Website enquiry capture',
      payoff: 'Turns anonymous visitors into a phone number and a stated need you can call back.',
      state: leadsReady ? 'live' : 'blocked',
      next: leadsReady
        ? `${leadsProbe.count ?? 0} enquiries captured so far.`
        : leadsState === 'unreachable'
          ? CONNECTION_HINT
          : 'Run the Supabase migrations so the leads table exists.',
      href: '/admin/leads',
    },
    {
      icon: IconGlobe,
      name: 'Website AI assistant',
      payoff: 'Answers service and price questions in English, Hindi and Hinglish while the shop is closed.',
      state: hasOpenAi ? (offersReady ? 'live' : 'setup') : 'setup',
      next: !hasOpenAi
        ? 'Add OPENAI_API_KEY in Vercel, then redeploy.'
        : offersReady
          ? `${offersProbe.count ?? 0} owner-approved recommendations configured.`
          : offers === 'unreachable'
            ? CONNECTION_HINT
            : 'Run migration 00010 to enable curated offers and payment links.',
      href: '/admin/agent/studio',
    },
    {
      icon: IconSparkle,
      name: 'Owner Copilot',
      payoff: 'Converts today’s numbers into a short action plan so you decide faster.',
      state: hasOpenAi ? 'live' : 'setup',
      next: hasOpenAi ? 'Ready to use from the Copilot screen.' : 'Add OPENAI_API_KEY in Vercel, then redeploy.',
      href: '/admin/agent',
    },
    {
      icon: IconChat,
      name: 'WhatsApp message capture',
      payoff: 'Keeps a written record of every customer conversation instead of one person’s phone.',
      state: whatsapp.inboundReady && chatReady ? 'live' : 'setup',
      next: !chatReady
        ? chat === 'unreachable'
          ? CONNECTION_HINT
          : 'Run migration 00008 to create the conversation tables.'
        : !whatsapp.hasVerifyToken
          ? 'Add WHATSAPP_VERIFY_TOKEN in Vercel, then paste the callback URL into Meta.'
          : !whatsapp.hasAppSecret
            ? 'Add META_APP_SECRET in Vercel. Without it every incoming message is rejected, which is deliberate — an unverified webhook can be spoofed.'
            : 'Receiving and logging messages from Meta.',
      href: '/admin/whatsapp',
    },
    {
      icon: IconBolt,
      name: 'Alerts to your phone',
      payoff: 'A booking at 9pm reaches you the same evening instead of next morning.',
      state: alertsConfigured ? 'live' : 'blocked',
      next: alertsConfigured
        ? hasTelegram
          ? 'Telegram is delivering new bookings, agent call-backs and the 9am briefing.'
          : 'Delivering over WhatsApp. Telegram is more reliable for this — it has no 24-hour messaging window.'
        : 'Nothing is telling you when work arrives. Telegram takes about a minute and is free: message @BotFather, send /newbot, then set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.',
      href: '/admin/dashboard',
    },
    {
      icon: IconChat,
      name: 'WhatsApp to customers',
      payoff: 'Confirms bookings and tells people when their slot moves, without you typing it.',
      state: whatsapp.outboundReady ? 'live' : 'setup',
      next: !whatsapp.outboundReady
        ? 'Add WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN in Vercel to send messages.'
        : hasBookingTemplate
          ? 'Sending confirmations to customers.'
          : 'Working, but only for customers who messaged in the last 24 hours. Register an approved template and set WHATSAPP_TEMPLATE_BOOKING_CONFIRMED to reach everyone.',
      href: '/admin/bookings',
    },
    {
      icon: IconImage,
      name: 'Brand media library',
      payoff: 'One approved set of photos for the website, quotes and social posts.',
      state: mediaReady ? 'live' : 'setup',
      next: mediaReady
        ? `${mediaProbe.count ?? 0} approved images stored privately.`
        : media === 'unreachable'
          ? CONNECTION_HINT
          : 'Run migration 00008 to create the media library.',
      href: '/admin/media',
    },
    {
      icon: IconReceipt,
      name: 'Zero-fee UPI collection',
      payoff: 'Customer pays the shop directly. No gateway fee. You record the UTR at the counter.',
      state: upi ? 'live' : 'setup',
      next: upi
        ? `Collecting to ${upi.vpa}.`
        : 'Add UPI_VPA in Vercel (your UPI id, e.g. shop@okhdfcbank), then redeploy.',
      href: '/admin/invoices',
    },
    {
      icon: IconReceipt,
      name: 'Razorpay payment links',
      payoff: 'Cards, netbanking, EMI and UPI on a hosted page. Invoice marks itself paid via webhook.',
      state: razorpay.ready ? (razorpay.testMode ? 'setup' : 'live') : 'setup',
      next: !razorpay.hasCredentials
        ? 'Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET from Razorpay → Account & Settings → API Keys, then redeploy.'
        : !razorpay.hasWebhookSecret
          ? 'Add RAZORPAY_WEBHOOK_SECRET from Razorpay → Settings → Webhooks (not the API key secret). Point the webhook at /api/webhooks/razorpay. Links stay disabled until this is set, on purpose.'
          : razorpay.testMode
            ? 'Connected on test keys (rzp_test…). Swap to live keys before sending a link to a real customer.'
            : 'Ready. Create a link from any invoice. ~2.36% estimated fee; UPI intent above remains free.',
      href: '/admin/invoices',
    },
    {
      icon: IconTarget,
      name: 'Live GPS on a job',
      payoff: 'Technician shares location from the job card; customer sees a pin on their tracking page. No Maps API key.',
      state: 'live',
      next: 'Open a doorstep job, tap Share my location on the technician’s phone. Run migration 00024 if the panel names that file.',
      href: '/admin/jobs',
    },
    {
      icon: IconReceipt,
      name: 'GST tax invoicing',
      payoff: 'Compliant invoices with a PDF you can hand over or send on WhatsApp.',
      state: BUSINESS.gst ? 'live' : 'blocked',
      next: BUSINESS.gst
        ? 'GSTIN configured and printing on invoices.'
        : 'Your GSTIN is missing. Invoices are legal documents — add it before issuing more.',
      href: '/admin/invoices',
    },
    {
      icon: IconBox,
      name: 'Parts and stock control',
      payoff: 'Stops you promising a part that is not on the shelf.',
      state: stock === 'ready' ? 'live' : 'setup',
      next:
        stock === 'ready'
          ? `${stockProbe.count ?? 0} items tracked with cost price, selling price and quantity.`
          : stock === 'unreachable'
            ? CONNECTION_HINT
            : 'Run the Supabase migrations so the inventory table exists.',
      href: '/admin/inventory',
    },
    {
      icon: IconShield,
      name: 'Public endpoint protection',
      payoff: 'Stops bots from running up your AI bill on the public chat.',
      state: hasChatSalt && quota === 'ready' ? 'live' : 'setup',
      next: !hasChatSalt
        ? 'Add PUBLIC_CHAT_RATE_LIMIT_SALT in Vercel and enable Vercel Firewall for /api/public-chat.'
        : quota === 'missing'
          ? 'Run migration 00010 — the shared request quota function is not installed yet.'
          : quota === 'unreachable'
            ? CONNECTION_HINT
            : 'Shared request quota verified and active.',
    },
  ]

  const liveCount = capabilities.filter((c) => c.state === 'live').length
  const blockers = capabilities.filter((c) => c.state === 'blocked')

  return (
    <div>
      <PageHeader
        eyebrow="Business setup"
        title="Readiness &amp; configuration"
        description="What is switched on, what it earns you, and the exact next step for anything that is not live yet."
        actions={
          <StatusPill tone={liveCount === capabilities.length ? 'success' : 'warning'}>
            <IconCheck className="h-3 w-3" />
            {liveCount} of {capabilities.length} capabilities live
          </StatusPill>
        }
      />

      {blockers.length > 0 ? (
        <div className="mb-6">
          <NoticeBanner tone="danger" title={`${blockers.length} item${blockers.length === 1 ? '' : 's'} need your attention`}>
            {blockers.map((b) => b.name).join(' · ')}. These affect compliance or customer capture, so clear them first.
          </NoticeBanner>
        </div>
      ) : null}

      {/* Capability ledger — the honest answer to "what am I paying for?" */}
      <Panel className="animate-rise overflow-hidden">
        <PanelHeader
          icon={IconAlert}
          title="What this software is doing for you"
          hint="Each line states the business payoff, current state and next action."
        />
        <ul className="divide-y divide-slate-100">
          {capabilities.map((capability) => {
            const Icon = capability.icon
            const readiness = READINESS[capability.state]
            return (
              <li key={capability.name} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:gap-4">
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    capability.state === 'live'
                      ? 'bg-emerald-50 text-emerald-700'
                      : capability.state === 'blocked'
                        ? 'bg-rose-50 text-rose-700'
                        : 'bg-amber-50 text-amber-700'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-bold text-slate-900">{capability.name}</p>
                    <StatusPill tone={readiness.tone}>{readiness.label}</StatusPill>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-slate-600">{capability.payoff}</p>
                  <p
                    className={`mt-1 text-[11px] font-semibold leading-4 ${
                      capability.state === 'live' ? 'text-slate-400' : 'text-slate-700'
                    }`}
                  >
                    {capability.next}
                  </p>
                </div>
                {capability.href ? (
                  <Link
                    href={capability.href}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                  >
                    Open
                    <IconArrowRight className="h-3.5 w-3.5" />
                  </Link>
                ) : null}
              </li>
            )
          })}
        </ul>
      </Panel>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {/* Legal identity */}
        <Panel className="animate-rise">
          <PanelHeader
            icon={IconReceipt}
            title="Legal &amp; invoicing identity"
            hint="Printed on every tax invoice, so it must match your GST registration."
          />
          <PanelBody className="space-y-3.5">
            <Field label="Trading name" value={BUSINESS.name} />
            <Field label="Registered entity" value={BUSINESS.legalName} />
            <Field
              label="Registered address"
              value={`${BUSINESS.address.street}, ${BUSINESS.address.area}, ${BUSINESS.address.city} – ${BUSINESS.address.pincode}`}
            />
            <Field label="GSTIN" value={BUSINESS.gst || null} missing="Required on tax invoices" />
            <Field label="Contact" value={`${BUSINESS.phoneDisplay} · ${BUSINESS.email}`} />
            <Field label="Public website" value={siteUrl()} />
            <p className="rounded-lg bg-slate-50 px-3 py-2.5 text-[11px] leading-4 text-slate-500">
              These values come from the application configuration. Ask your developer to update them if the GST
              registration differs by even one character.
            </p>
          </PanelBody>
        </Panel>

        <div className="flex flex-col gap-6">
          {/* Tax */}
          <Panel className="animate-rise">
            <PanelHeader icon={IconReceipt} title="Tax rates" hint="Applied automatically when you raise an invoice." />
            <PanelBody className="space-y-2.5">
              <RateRow label="CGST (within Delhi)" value={`${DEFAULT_TAX_CONFIG.cgstRate}%`} />
              <RateRow label="SGST (within Delhi)" value={`${DEFAULT_TAX_CONFIG.sgstRate}%`} />
              <RateRow label="IGST (other states)" value={`${DEFAULT_TAX_CONFIG.igstRate}%`} />
              <p className="pt-1 text-[11px] leading-4 text-slate-500">
                The invoice builder picks intra-state or inter-state for you and shows a live tax preview before you
                save.
              </p>
            </PanelBody>
          </Panel>

          {/* Access */}
          <Panel className="animate-rise">
            <PanelHeader icon={IconShield} title="Console access" hint="Who can reach this admin area." />
            <PanelBody className="space-y-2.5">
              <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-100 bg-white p-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-bold text-slate-900">Owner access code</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                    One code opens the console. No user list to maintain, no password resets.
                  </p>
                </div>
                <StatusPill tone={hasCustomCode ? 'success' : 'warning'}>
                  {hasCustomCode ? 'Custom code set' : 'Using default'}
                </StatusPill>
              </div>
              {!hasCustomCode ? (
                <NoticeBanner tone="warning" title="Change the default access code">
                  Set <span className="font-mono">ADMIN_ACCESS_CODE</span> in Vercel to a private value, then redeploy.
                  Anyone with the default code can open this console.
                </NoticeBanner>
              ) : null}
              <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-100 bg-white p-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-bold text-slate-900">WhatsApp sending</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                    Meta Cloud API. Sends booking confirmations and alerts you when work arrives.
                  </p>
                </div>
                <StatusPill tone={whatsapp.outboundReady ? 'success' : 'neutral'}>
                  {whatsapp.outboundReady ? 'Connected' : 'Not connected'}
                </StatusPill>
              </div>
              <div className="rounded-xl border border-slate-100 bg-white p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13px] font-bold text-slate-900">Alerts to your phone</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                      New bookings, website chats that leave a number, and a 9am briefing.
                    </p>
                  </div>
                  <StatusPill tone={alertsConfigured ? 'success' : 'warning'}>
                    {hasTelegram ? 'Telegram' : hasOwnerAlerts ? 'WhatsApp' : 'Off'}
                  </StatusPill>
                </div>
                <div className="mt-3 border-t border-slate-100 pt-3">
                  <AlertTester configured={alertsConfigured} />
                </div>
              </div>

              <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-100 bg-white p-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-bold text-slate-900">Morning briefing</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                    Runs at 9am IST. Needs <span className="font-mono">CRON_SECRET</span> so the schedule cannot be
                    triggered by anyone who guesses the URL.
                  </p>
                </div>
                <StatusPill tone={hasCronSecret && alertsConfigured ? 'success' : 'warning'}>
                  {hasCronSecret ? (alertsConfigured ? 'Scheduled' : 'No channel') : 'Not armed'}
                </StatusPill>
              </div>
            </PanelBody>
          </Panel>
        </div>
      </div>
    </div>
  )
}

function Field({ label, value, missing }: { label: string; value: string | null; missing?: string }) {
  return (
    <div>
      <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-400">{label}</p>
      {value ? (
        <p className="mt-1 text-[13px] font-medium leading-5 text-slate-900">{value}</p>
      ) : (
        <p className="mt-1 inline-flex items-center gap-1.5 text-[13px] font-bold text-rose-600">
          <IconAlert className="h-3.5 w-3.5" />
          {missing ?? 'Not configured'}
        </p>
      )}
    </div>
  )
}

function RateRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 last:border-0 last:pb-0">
      <span className="text-[13px] text-slate-600">{label}</span>
      <span className="text-[13px] font-bold tabular-nums text-slate-900">{value}</span>
    </div>
  )
}
