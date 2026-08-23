'use client'

import { useState } from 'react'
import { cn } from '@/lib/utils'
import type { AgentConversationStatus, AgentUrgency } from '@/types/database'
import { IconChat, IconChevron, IconPhone, IconWhatsApp } from '@/components/admin/icons'
import { StatusPill, type PillTone } from '@/components/admin/ui'

export interface TranscriptLine {
  id: string
  role: string
  content: string
}

export interface AgentConversationCard {
  id: string
  status: AgentConversationStatus
  urgency: AgentUrgency | null
  /** Pre-formatted server-side so every viewer reads the same wording. */
  when: string
  language: string
  turnCount: number

  contactName: string | null
  contactPhone: string | null

  device: string | null
  symptom: string | null
  serviceName: string | null
  /** e.g. `₹2,500 – ₹4,000`, or null when no price was shown. */
  quoteBand: string | null
  escalationReason: string | null

  whatsappHref: string | null
  telHref: string | null
  transcript: TranscriptLine[]
}

const STATUS: Record<AgentConversationStatus, { label: string; tone: PillTone }> = {
  triaging: { label: 'Still asking', tone: 'neutral' },
  qualified: { label: 'Fault understood', tone: 'brand' },
  proposed: { label: 'Slot offered', tone: 'warning' },
  booked: { label: 'Booked', tone: 'success' },
  escalated: { label: 'Needs you', tone: 'danger' },
  abandoned: { label: 'Went quiet', tone: 'neutral' },
}

const URGENCY: Record<AgentUrgency, { label: string; tone: PillTone } | null> = {
  // Routine is the default; a pill for it would be noise on every row.
  routine: null,
  soon: { label: 'Soon', tone: 'warning' },
  urgent: { label: 'Urgent', tone: 'warning' },
  hazard: { label: 'Unsafe device', tone: 'danger' },
}

const LANGUAGE_LABEL: Record<string, string> = {
  en: 'English',
  hi: 'Hindi',
  hinglish: 'Hinglish',
}

export function ConversationRow({ conversation }: { conversation: AgentConversationCard }) {
  const [open, setOpen] = useState(false)

  const status = STATUS[conversation.status]
  const urgency = conversation.urgency ? URGENCY[conversation.urgency] : null
  const hasTranscript = conversation.transcript.length > 0

  return (
    <li className="px-5 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-bold text-slate-900">
              {conversation.contactName?.trim() || (conversation.contactPhone ? 'Name not given' : 'Anonymous visitor')}
            </p>
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
            {urgency ? <StatusPill tone={urgency.tone}>{urgency.label}</StatusPill> : null}
            <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
              {LANGUAGE_LABEL[conversation.language] ?? conversation.language}
            </span>
          </div>

          {/* What the agent worked out — the reason this screen exists. */}
          {conversation.symptom ? (
            <p className="mt-1.5 text-[13px] leading-5 text-slate-800">{conversation.symptom}</p>
          ) : (
            <p className="mt-1.5 text-[13px] italic text-slate-400">
              The agent had not pinned down the fault before the visitor stopped replying.
            </p>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
            {conversation.device ? <span className="font-semibold">{conversation.device}</span> : null}
            {conversation.serviceName ? <span>{conversation.serviceName}</span> : null}
            {conversation.quoteBand ? (
              <span className="font-bold text-brand-700">Quoted {conversation.quoteBand}</span>
            ) : null}
          </div>

          {conversation.escalationReason ? (
            <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold leading-4 text-rose-800">
              {conversation.escalationReason}
            </p>
          ) : null}

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
            {conversation.contactPhone ? (
              <span className="font-semibold text-slate-500">{conversation.contactPhone}</span>
            ) : (
              <span className="italic">No number left</span>
            )}
            <span>
              {conversation.turnCount} message{conversation.turnCount === 1 ? '' : 's'}
            </span>
            <span>{conversation.when}</span>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {conversation.whatsappHref ? (
            <a
              href={conversation.whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-whatsapp-deep px-2.5 py-2 text-xs font-bold text-white transition hover:bg-whatsapp-dark"
            >
              <IconWhatsApp className="h-3.5 w-3.5" />
              WhatsApp
            </a>
          ) : null}
          {conversation.telHref ? (
            <a
              href={conversation.telHref}
              aria-label={`Call ${conversation.contactName ?? 'this visitor'}`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition hover:bg-white hover:text-slate-900"
            >
              <IconPhone className="h-4 w-4" />
            </a>
          ) : null}
          {hasTranscript ? (
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-slate-600 transition hover:bg-white hover:text-slate-900"
            >
              <IconChat className="h-3.5 w-3.5" />
              {open ? 'Hide chat' : 'Read chat'}
              <IconChevron className={cn('h-3 w-3 transition-transform', open && 'rotate-180')} />
            </button>
          ) : null}
        </div>
      </div>

      {/* The actual conversation. Read this before calling — the customer has
          already explained everything once and will not enjoy repeating it. */}
      {open && hasTranscript ? (
        <div className="mt-3 space-y-2 rounded-xl bg-slate-50 p-3">
          {conversation.transcript.map((line) => (
            <div
              key={line.id}
              className={cn(
                'max-w-[85%] rounded-xl px-3 py-2 text-xs leading-5',
                line.role === 'visitor'
                  ? 'bg-white text-slate-800 shadow-sm'
                  : 'ml-auto bg-slate-900 text-white'
              )}
            >
              <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide opacity-60">
                {line.role === 'visitor' ? 'Visitor' : 'Agent'}
              </span>
              {line.content}
            </div>
          ))}
        </div>
      ) : null}
    </li>
  )
}
