'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { cn, formatDateTime } from '@/lib/utils'
import {
  issueTrackLink,
  replyToCustomer,
  revokeTrackLink,
  type StaffThreadMessage,
} from '@/lib/actions/job-tracking'
import { IconAlert, IconCheck, IconChat, IconWhatsApp } from '@/components/admin/icons'

/**
 * The staff side of the customer conversation, on the job card.
 *
 * The customer has no login, so the whole exchange hangs off a tracking link. This
 * panel is where that link is created and shared, and where staff answer. Its most
 * important honesty is the "reachable" state: a reply typed before the customer has
 * ever been sent a link is stored but invisible to them, and the panel says so rather
 * than showing a sent-looking message nobody will read.
 */

interface CustomerChatPanelProps {
  jobId: string
  customerName: string | null
  customerPhone: string | null
  initialMessages: StaffThreadMessage[]
  initialHasLiveLink: boolean
  initialLinkRevoked: boolean
  needsMigration: boolean
}

export function CustomerChatPanel({
  jobId,
  customerName,
  customerPhone,
  initialMessages,
  initialHasLiveLink,
  initialLinkRevoked,
  needsMigration,
}: CustomerChatPanelProps) {
  const [messages, setMessages] = useState<StaffThreadMessage[]>(initialMessages)
  const [hasLiveLink, setHasLiveLink] = useState(initialHasLiveLink)
  const [linkRevoked, setLinkRevoked] = useState(initialLinkRevoked)

  const [draft, setDraft] = useState('')
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  // The raw link is returned once, so it lives in component state only until the page
  // is reloaded. It is never persisted anywhere the database could read it back.
  const [link, setLink] = useState<{ url: string; whatsappHref: string | null } | null>(null)
  const [copied, setCopied] = useState(false)

  if (needsMigration) {
    return (
      <Panel>
        <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <p className="text-xs leading-5 text-amber-900">
            Customer chat is not installed yet. Run{' '}
            <span className="font-mono">supabase/migrations/20240101000021_job_tracking.sql</span> in the Supabase SQL
            editor.
          </p>
        </div>
      </Panel>
    )
  }

  function createLink() {
    setError(null)
    startTransition(async () => {
      const result = await issueTrackLink(jobId, customerPhone)
      if (!result.success) {
        setError(result.error)
        return
      }
      setLink({ url: result.data.url, whatsappHref: result.data.whatsappHref })
      setHasLiveLink(true)
      setLinkRevoked(false)
    })
  }

  function revoke() {
    setError(null)
    startTransition(async () => {
      const result = await revokeTrackLink(jobId)
      if (!result.success) {
        setError(result.error)
        return
      }
      setLink(null)
      setHasLiveLink(false)
      setLinkRevoked(true)
    })
  }

  async function copyLink() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link.url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard can be blocked; the link is on screen to copy by hand regardless.
    }
  }

  function send(event: FormEvent) {
    event.preventDefault()
    const body = draft.trim()
    if (!body || pending) return

    setError(null)
    startTransition(async () => {
      const result = await replyToCustomer({ jobId, body })
      if (!result.success) {
        setError(result.error)
        return
      }

      // Optimistic: the reply is authoritative the moment the action returns success.
      setMessages((prev) => [
        ...prev,
        { id: `local-${Date.now()}`, sender: 'staff', body, createdAt: new Date().toISOString(), readAt: null },
      ])
      setDraft('')

      // A reply written with no live link is stored but unreachable — surface that
      // rather than letting staff think the customer saw it.
      if (!result.data.reachable) {
        setError('Message saved, but the customer has no active link yet. Create and send one so they can see it.')
      }
    })
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <IconChat className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">Customer chat</h2>
            <p className="mt-0.5 text-xs leading-5 text-slate-500">
              {customerName ? `${customerName} can follow this repair and message you` : 'Share a link so the customer can follow this repair'} — no account needed.
            </p>
          </div>
        </div>

        <div className="shrink-0">
          {hasLiveLink ? (
            <button
              type="button"
              onClick={revoke}
              disabled={pending}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
            >
              Turn off link
            </button>
          ) : (
            <button
              type="button"
              onClick={createLink}
              disabled={pending}
              className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-slate-700 disabled:opacity-50"
            >
              {pending ? 'Working…' : linkRevoked ? 'Create a new link' : 'Create tracking link'}
            </button>
          )}
        </div>
      </div>

      {error ? (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">{error}</p>
      ) : null}

      {/* The freshly issued link, shown once with the share options. */}
      {link ? (
        <div className="mt-3 rounded-xl border border-brand-200 bg-brand-50/60 p-3.5">
          <p className="text-[11px] font-bold uppercase tracking-wide text-brand-700">Tracking link ready</p>
          <p className="mt-1 break-all rounded-lg bg-white px-3 py-2 font-mono text-[11px] text-slate-700">{link.url}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {link.whatsappHref ? (
              <a
                href={link.whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white transition hover:bg-emerald-700"
              >
                <IconWhatsApp className="h-3.5 w-3.5" />
                Send on WhatsApp
              </a>
            ) : (
              <span className="text-[11px] text-slate-500">No mobile on file — copy the link and send it your way.</span>
            )}
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
            >
              {copied ? <IconCheck className="h-3.5 w-3.5 text-emerald-600" /> : null}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Standing status when there is no just-issued link on screen. */}
      {!link ? (
        <div className="mt-3">
          {hasLiveLink ? (
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              A tracking link is active. Your replies below reach the customer.
            </p>
          ) : linkRevoked ? (
            <p className="text-[11px] font-semibold text-amber-700">
              The previous link was turned off. Create a new one to reach this customer again.
            </p>
          ) : (
            <p className="text-[11px] text-slate-500">
              No link shared yet. Create one so the customer can see progress and message you.
            </p>
          )}
        </div>
      ) : null}

      {/* --------------------------------------------------------------- thread */}
      <div className="mt-4 space-y-3">
        {messages.length === 0 ? (
          <p className="rounded-xl bg-slate-50 px-4 py-5 text-center text-xs text-slate-400">
            No messages yet.
          </p>
        ) : (
          messages.map((message) => (
            <div key={message.id} className={cn('flex', message.sender === 'staff' ? 'justify-end' : 'justify-start')}>
              <div
                className={cn(
                  'max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-5',
                  message.sender === 'staff' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-800'
                )}
              >
                {message.sender === 'customer' ? (
                  <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    {customerName ?? 'Customer'}
                  </p>
                ) : null}
                <p className="whitespace-pre-wrap">{message.body}</p>
                <p className={cn('mt-1 text-[10px]', message.sender === 'staff' ? 'text-slate-400' : 'text-slate-400')}>
                  {formatDateTime(message.createdAt)}
                </p>
              </div>
            </div>
          ))
        )}
      </div>

      <form onSubmit={send} className="mt-4 flex gap-2">
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={2000}
          placeholder={hasLiveLink ? 'Reply to the customer…' : 'Write a message (send a link so they can see it)…'}
          className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
        />
        <button
          type="submit"
          disabled={pending || draft.trim().length === 0}
          className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          Send
        </button>
      </form>
    </Panel>
  )
}

function Panel({ children }: { children: React.ReactNode }) {
  return <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">{children}</section>
}
