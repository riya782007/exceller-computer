import type { Metadata } from 'next'
import Link from 'next/link'
import { adminConsoleReader } from '@/lib/supabase/console'
import { BUSINESS } from '@/lib/constants'
import { formatCurrency } from '@/lib/utils'
import { telHref, whatsAppHref } from '@/lib/utils/phone'
import { SERVICES } from '@/lib/catalog/services'
import type { AgentConversationStatus, AgentUrgency } from '@/types/database'
import { IconArrowRight, IconChat, IconGlobe, IconSparkle, IconTarget } from '@/components/admin/icons'
import {
  ConsoleUnavailable,
  EmptyState,
  MetricCard,
  NoticeBanner,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
} from '@/components/admin/ui'
import { ConversationRow, type AgentConversationCard, type TranscriptLine } from './conversation-row'

export const metadata: Metadata = { title: 'Website conversations' }

export const dynamic = 'force-dynamic'

const FETCH_LIMIT = 60
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

function relativeWhen(iso: string, now: number): string {
  const elapsed = now - new Date(iso).getTime()
  if (elapsed < 2 * MINUTE) return 'just now'
  if (elapsed < HOUR) return `${Math.max(1, Math.round(elapsed / MINUTE))} min ago`
  if (elapsed < 24 * HOUR) return `${Math.round(elapsed / HOUR)}h ago`
  return `${Math.round(elapsed / (24 * HOUR))}d ago`
}

function serviceName(slug: string | null): string | null {
  if (!slug) return null
  return SERVICES.find((service) => service.slug === slug)?.name ?? slug.replace(/-/g, ' ')
}

function quoteBand(min: number | null, max: number | null): string | null {
  if (min === null && max === null) return null
  if (min !== null && max !== null) {
    return min === max ? formatCurrency(min) : `${formatCurrency(min)} – ${formatCurrency(max)}`
  }
  return formatCurrency((min ?? max) as number)
}

function deviceLabel(row: {
  device_brand: string | null
  device_type: string | null
  device_model: string | null
}): string | null {
  const parts = [row.device_brand, row.device_type, row.device_model].filter(Boolean)
  return parts.length > 0 ? parts.join(' ') : null
}

export default async function AgentConversationsPage() {
  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="website conversations" />
  const { supabase } = result.reader

  const now = Date.now()

  const { data, error } = await supabase
    .from('agent_conversations')
    .select(
      'id, status, urgency, language, turn_count, last_activity_at, contact_name, contact_phone, device_type, device_brand, device_model, symptom_summary, matched_service_slug, quoted_min, quoted_max, escalation_reason'
    )
    .order('last_activity_at', { ascending: false })
    .limit(FETCH_LIMIT)

  if (error) {
    // 42P01 = the table does not exist, i.e. the migration has not been run.
    const missingTable = error.code === '42P01'
    return (
      <div>
        <PageHeader
          eyebrow="Your AI adviser"
          title="Website conversations"
          description="What visitors told the agent, what it worked out, and who is worth calling."
        />
        <NoticeBanner
          tone={missingTable ? 'warning' : 'danger'}
          title={missingTable ? 'Conversations are not set up yet' : 'Conversations could not be loaded'}
        >
          {missingTable ? (
            <>
              Run migration <span className="font-mono">20240101000014_agent_conversations.sql</span> in the Supabase SQL
              editor. Until then the agent still answers visitors, but nothing it learns is kept.
            </>
          ) : (
            'Check the Supabase connection and reload. Counts are hidden so an empty list cannot be mistaken for no demand.'
          )}
        </NoticeBanner>
      </div>
    )
  }

  const rows = data ?? []

  // One query for every transcript on screen rather than one per row.
  const transcripts = new Map<string, TranscriptLine[]>()
  if (rows.length > 0) {
    const { data: messages } = await supabase
      .from('agent_messages')
      .select('id, conversation_id, role, content, created_at')
      .in(
        'conversation_id',
        rows.map((row) => row.id)
      )
      .order('created_at', { ascending: true })

    for (const message of messages ?? []) {
      const existing = transcripts.get(message.conversation_id) ?? []
      existing.push({ id: message.id, role: message.role, content: message.content })
      transcripts.set(message.conversation_id, existing)
    }
  }

  const cards: AgentConversationCard[] = rows.map((row) => {
    const name = row.contact_name?.trim() || null
    const service = serviceName(row.matched_service_slug)
    const message = `Hello${name ? ` ${name}` : ''}, this is ${BUSINESS.name}. You were asking on our website about ${
      service ?? 'your device'
    }.`

    return {
      id: row.id,
      status: row.status as AgentConversationStatus,
      urgency: (row.urgency as AgentUrgency | null) ?? null,
      when: relativeWhen(row.last_activity_at, now),
      language: row.language,
      turnCount: row.turn_count,
      contactName: name,
      contactPhone: row.contact_phone,
      device: deviceLabel(row),
      symptom: row.symptom_summary?.trim() || null,
      serviceName: service,
      quoteBand: quoteBand(row.quoted_min, row.quoted_max),
      escalationReason: row.escalation_reason?.trim() || null,
      whatsappHref: row.contact_phone ? whatsAppHref(row.contact_phone, message) : null,
      telHref: row.contact_phone ? telHref(row.contact_phone) : null,
      transcript: transcripts.get(row.id) ?? [],
    }
  })

  /*
   * Ordered by what costs money to ignore, not by recency.
   *
   * Someone who left a number after describing a fault has effectively raised
   * their hand. An escalation is someone the agent could not help. Everything
   * else is useful for understanding demand but does not need a phone call.
   */
  const escalated = cards.filter((card) => card.status === 'escalated')
  const callList = cards.filter(
    (card) => card.status !== 'escalated' && card.status !== 'booked' && card.contactPhone !== null
  )
  const placed = new Set([...escalated, ...callList].map((card) => card.id))
  const rest = cards.filter((card) => !placed.has(card.id))

  const hazards = cards.filter((card) => card.urgency === 'hazard').length
  const qualified = cards.filter((card) => card.status === 'qualified' || card.status === 'proposed').length

  return (
    <div>
      <PageHeader
        eyebrow="Your AI adviser"
        title="Website conversations"
        description="What visitors told the agent, what it worked out, and who is worth calling. Read the chat before you dial — they have already explained it once."
        actions={
          <Link
            href="/admin/agent/studio"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
          >
            Tune the agent
            <IconArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      />

      <section className="stagger grid gap-4 sm:grid-cols-3">
        <MetricCard
          icon={IconTarget}
          tone={callList.length > 0 ? 'rose' : 'emerald'}
          label="Waiting for your call"
          value={callList.length}
          meaning={
            callList.length > 0
              ? 'They described the fault and left a number. This is the warmest list you have.'
              : 'Nobody is waiting on a call back.'
          }
        />
        <MetricCard
          icon={IconSparkle}
          tone="brand"
          label="Faults the agent diagnosed"
          value={qualified}
          meaning="Conversations where the agent pinned down the problem and quoted a real band."
        />
        <MetricCard
          icon={IconChat}
          tone={escalated.length > 0 ? 'amber' : 'slate'}
          label="Handed to you"
          value={escalated.length}
          meaning={
            escalated.length > 0
              ? 'The agent judged these needed a person. Read the reason on each.'
              : 'The agent handled everything on its own.'
          }
        />
      </section>

      {hazards > 0 ? (
        <div className="mt-6">
          <NoticeBanner tone="danger" title={`${hazards} visitor${hazards === 1 ? '' : 's'} described an unsafe device`}>
            Swelling batteries, burning smells and liquid damage are marked{' '}
            <strong className="font-bold">Unsafe device</strong> below. These are worth a call today — both for their
            safety and because they almost always become a job.
          </NoticeBanner>
        </div>
      ) : null}

      {escalated.length > 0 ? (
        <Panel className="animate-rise mt-6 overflow-hidden">
          <PanelHeader
            icon={IconChat}
            title="The agent asked for you"
            hint="It could not answer these, or the visitor needed a person."
          />
          <ul className="divide-y divide-slate-100">
            {escalated.map((card) => (
              <ConversationRow key={card.id} conversation={card} />
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel className="animate-rise mt-6 overflow-hidden">
        <PanelHeader
          icon={IconTarget}
          title="Worth a call"
          hint="Fault described and a number left, but not yet booked."
        />
        {callList.length === 0 ? (
          <PanelBody>
            <EmptyState
              icon={IconSparkle}
              title="No call backs waiting"
              description="When a visitor describes a fault and agrees to be contacted, the agent saves their number here with the diagnosis and the price it quoted."
              action={
                <Link
                  href="/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                >
                  <IconGlobe className="h-3.5 w-3.5" />
                  Try the agent yourself
                </Link>
              }
            />
          </PanelBody>
        ) : (
          <ul className="divide-y divide-slate-100">
            {callList.map((card) => (
              <ConversationRow key={card.id} conversation={card} />
            ))}
          </ul>
        )}
      </Panel>

      {rest.length > 0 ? (
        <Panel className="animate-rise mt-6 overflow-hidden">
          <PanelHeader
            icon={IconChat}
            title="Everything else"
            hint="No number left, or already booked. Useful for seeing what people ask about."
          />
          <ul className="divide-y divide-slate-100">
            {rest.slice(0, 25).map((card) => (
              <ConversationRow key={card.id} conversation={card} />
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  )
}
