'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { cn, formatCurrency, formatDateTime } from '@/lib/utils'
import {
  getTrackedThread,
  postTrackedMessage,
  type ThreadMessage,
  type TrackedJob,
  type TrackedLocation,
  type TrackedPayLink,
} from '@/lib/actions/track'
import { TrackLiveMap, TrackVoice } from './track-comms'
import type { JobStatus } from '@/types'

/**
 * The customer's view of their repair, and the reply box.
 *
 * Two jobs: answer "where is my laptop?" at a glance, and let them ask without phoning.
 * Everything shown here came through the token RPC, which already stripped anything a
 * customer should not see — this component only has to present it kindly.
 */

interface TrackViewProps {
  token: string
  job: TrackedJob
  initialMessages: ThreadMessage[]
  /** Null when nothing is collectable online right now — a normal state, not an error. */
  payLink: TrackedPayLink | null
  initialLocation: TrackedLocation | null
}

/*
 * The happy path, in order. `cancelled` is deliberately not in this list — it is not a
 * later stage of the same journey, it is the journey stopping, and it gets its own
 * treatment below.
 */
const TIMELINE: Array<{ status: JobStatus; label: string; blurb: string }> = [
  { status: 'received', label: 'Received', blurb: 'We have your device.' },
  { status: 'diagnosed', label: 'Diagnosed', blurb: 'We have worked out what is wrong.' },
  { status: 'quoted', label: 'Quoted', blurb: 'We have sent you a price to approve.' },
  { status: 'approved', label: 'Approved', blurb: 'You approved the work.' },
  { status: 'in_repair', label: 'In repair', blurb: 'Work is under way.' },
  { status: 'ready', label: 'Ready', blurb: 'Ready for collection or return.' },
  { status: 'delivered', label: 'Delivered', blurb: 'Back with you.' },
]

const STATUS_TIME: Record<JobStatus, keyof TrackedJob> = {
  received: 'receivedAt',
  diagnosed: 'diagnosedAt',
  quoted: 'quotedAt',
  approved: 'approvedAt',
  in_repair: 'repairStartedAt',
  ready: 'readyAt',
  delivered: 'deliveredAt',
  cancelled: 'cancelledAt',
}

export function TrackView({ token, job, initialMessages, payLink, initialLocation }: TrackViewProps) {
  const cancelled = job.status === 'cancelled'
  const currentIndex = TIMELINE.findIndex((step) => step.status === job.status)

  return (
    <div className="mt-8 space-y-6">
      {/* --------------------------------------------------------------- header */}
      <header className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400">
          Repair {job.jobCardNumber}
        </p>
        <h1 className="mt-1 text-xl font-bold text-slate-900">
          {job.device ?? job.deviceType}
        </h1>
        {job.customerName ? <p className="mt-0.5 text-sm text-slate-500">For {job.customerName}</p> : null}

        <div className="mt-4 rounded-xl bg-slate-50 p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-400">What we are fixing</p>
          <p className="mt-1 text-sm leading-6 text-slate-700">{job.reportedFault}</p>
          {job.diagnosis ? (
            <>
              <p className="mt-3 text-xs font-bold uppercase tracking-wide text-slate-400">What we found</p>
              <p className="mt-1 text-sm leading-6 text-slate-700">{job.diagnosis}</p>
            </>
          ) : null}
        </div>

        {job.technicianName ? (
          <p className="mt-3 text-xs text-slate-500">
            Your technician: <span className="font-semibold text-slate-700">{job.technicianName}</span>
          </p>
        ) : null}
      </header>

      {/* ------------------------------------------------------------- timeline */}
      {cancelled ? (
        <section className="rounded-2xl border border-rose-200 bg-rose-50 p-6">
          <h2 className="text-sm font-bold text-rose-900">This repair was cancelled</h2>
          <p className="mt-1 text-sm leading-6 text-rose-800">
            {job.cancelledAt ? `Cancelled on ${formatDateTime(job.cancelledAt)}. ` : ''}
            If this is unexpected, please call us and we will explain.
          </p>
        </section>
      ) : (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-sm font-bold text-slate-900">Progress</h2>
          <ol className="mt-4 space-y-0">
            {TIMELINE.map((step, index) => {
              const done = index < currentIndex
              const current = index === currentIndex
              const when = job[STATUS_TIME[step.status]] as string | null
              const last = index === TIMELINE.length - 1
              return (
                <li key={step.status} className="flex gap-3.5">
                  <div className="flex flex-col items-center">
                    <span
                      className={cn(
                        'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ring-1',
                        done && 'bg-emerald-500 text-white ring-emerald-500',
                        current && 'bg-slate-900 text-white ring-slate-900',
                        !done && !current && 'bg-white text-slate-300 ring-slate-200'
                      )}
                    >
                      {done ? '✓' : index + 1}
                    </span>
                    {!last ? (
                      <span className={cn('my-1 w-px flex-1', index < currentIndex ? 'bg-emerald-400' : 'bg-slate-200')} />
                    ) : null}
                  </div>
                  <div className={cn('pb-5', last && 'pb-0')}>
                    <p
                      className={cn(
                        'text-sm font-bold',
                        current ? 'text-slate-900' : done ? 'text-slate-700' : 'text-slate-400'
                      )}
                    >
                      {step.label}
                    </p>
                    <p className={cn('text-xs leading-5', current || done ? 'text-slate-500' : 'text-slate-400')}>
                      {step.blurb}
                    </p>
                    {when && (done || current) ? (
                      <p className="mt-0.5 text-[11px] text-slate-400">{formatDateTime(when)}</p>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ol>
        </section>
      )}

      {/* --------------------------------------------------------------- money */}
      {job.estimatedCost !== null || job.invoiceNumber ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-sm font-bold text-slate-900">Cost</h2>
          <dl className="mt-3 space-y-2 text-sm">
            {job.estimatedCost !== null ? (
              <div className="flex justify-between">
                <dt className="text-slate-500">Estimate</dt>
                <dd className="font-semibold text-slate-800">{formatCurrency(job.estimatedCost)}</dd>
              </div>
            ) : null}
            {job.finalCost !== null ? (
              <div className="flex justify-between">
                <dt className="text-slate-500">Final</dt>
                <dd className="font-semibold text-slate-800">{formatCurrency(job.finalCost)}</dd>
              </div>
            ) : null}
            {job.invoiceNumber ? (
              <>
                <div className="flex justify-between border-t border-slate-100 pt-2">
                  <dt className="text-slate-500">Invoice {job.invoiceNumber}</dt>
                  <dd className="font-semibold text-slate-800">
                    {job.invoiceTotal !== null ? formatCurrency(job.invoiceTotal) : '—'}
                  </dd>
                </div>
                {job.invoiceBalance !== null && job.invoiceBalance > 0 ? (
                  <div className="flex justify-between">
                    <dt className="font-bold text-amber-700">Still to pay</dt>
                    <dd className="font-bold text-amber-700">{formatCurrency(job.invoiceBalance)}</dd>
                  </div>
                ) : job.paymentStatus === 'paid' ? (
                  <p className="text-xs font-semibold text-emerald-700">Paid in full — thank you.</p>
                ) : null}
              </>
            ) : null}
          </dl>

          {/*
            The whole point of this page knowing the balance. Only rendered when the shop
            has actually raised a link — never a dead "pay now" button, which would send a
            customer who wants to pay somewhere that cannot take their money.

            Opens Razorpay's hosted page: no card details are entered on this domain.
          */}
          {payLink ? (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <a
                href={payLink.shortUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white transition hover:bg-emerald-700"
              >
                Pay {formatCurrency(payLink.amount)} now
              </a>
              <p className="mt-2 text-center text-[11px] leading-4 text-slate-400">
                UPI, card, netbanking or EMI. Handled by Razorpay — we never see your card details.
              </p>
            </div>
          ) : null}
        </section>
      ) : null}

      <TrackLiveMap token={token} initial={initialLocation} closed={cancelled} />
      <TrackVoice token={token} jobCardNumber={job.jobCardNumber} closed={cancelled} />

      {/* ---------------------------------------------------------------- chat */}
      <ChatBox token={token} initialMessages={initialMessages} closed={cancelled} />
    </div>
  )
}

/* ------------------------------------------------------------------- the chat */

function ChatBox({
  token,
  initialMessages,
  closed,
}: {
  token: string
  initialMessages: ThreadMessage[]
  closed: boolean
}) {
  const [messages, setMessages] = useState<ThreadMessage[]>(initialMessages)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  // Keep the newest message in view whenever the thread grows.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length])

  /*
   * Light polling so a reply typed by staff appears without the customer reloading.
   * 20 seconds, and only while the tab is visible — a tracking page left open in a
   * background tab should not keep hitting the server.
   */
  useEffect(() => {
    if (closed) return

    let timer: ReturnType<typeof setInterval> | undefined

    async function refresh() {
      const result = await getTrackedThread(token)
      if (result.ok) setMessages(result.messages)
    }

    function start() {
      if (timer) return
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') void refresh()
      }, 20_000)
    }

    start()
    return () => {
      if (timer) clearInterval(timer)
    }
  }, [token, closed])

  async function send(event: FormEvent) {
    event.preventDefault()
    const body = draft.trim()
    if (!body || sending) return

    setSending(true)
    setError(null)

    const result = await postTrackedMessage(token, body)
    if (!result.ok) {
      setError(result.message)
      setSending(false)
      return
    }

    setDraft('')
    setSending(false)
    // Pull the authoritative thread rather than optimistically appending, so the
    // customer sees exactly what was stored.
    const refreshed = await getTrackedThread(token)
    if (refreshed.ok) setMessages(refreshed.messages)
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-sm font-bold text-slate-900">Questions about your repair?</h2>
      <p className="mt-1 text-xs leading-5 text-slate-500">
        Send us a message here and we will reply on this page. You do not need an account.
      </p>

      <div className="mt-4 space-y-3">
        {messages.length === 0 ? (
          <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-xs text-slate-400">
            No messages yet. Ask us anything about your repair.
          </p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={cn('flex', message.sender === 'customer' ? 'justify-end' : 'justify-start')}
            >
              <div
                className={cn(
                  'max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-5',
                  message.sender === 'customer'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-800'
                )}
              >
                {message.sender === 'staff' ? (
                  <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Exeller Computer</p>
                ) : null}
                <p className="whitespace-pre-wrap">{message.body}</p>
                <p
                  className={cn(
                    'mt-1 text-[10px]',
                    message.sender === 'customer' ? 'text-slate-400' : 'text-slate-400'
                  )}
                >
                  {formatDateTime(message.createdAt)}
                </p>
              </div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {closed ? (
        <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-xs text-slate-500">
          Messaging is closed for this repair. Please call us if you need anything.
        </p>
      ) : (
        <form onSubmit={send} className="mt-4">
          {error ? <p className="mb-2 text-xs font-semibold text-rose-700">{error}</p> : null}
          <div className="flex gap-2">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              maxLength={2000}
              placeholder="Type your message…"
              className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
            <button
              type="submit"
              disabled={sending || draft.trim().length === 0}
              className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
