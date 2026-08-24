import type { Metadata } from 'next'
import type { ReactElement } from 'react'
import Link from 'next/link'
import { getTrackedJob, getTrackedLocation, getTrackedPayLink, getTrackedThread, type TrackError } from '@/lib/actions/track'
import { BUSINESS } from '@/lib/constants'
import { TrackView } from './track-view'

/*
 * A tracking link is a secret. Keeping it out of every search index is the baseline;
 * `referrer: 'no-referrer'` in the layout stops the token leaking through the Referer
 * header when the customer taps an outbound link from this page.
 */
export const metadata: Metadata = {
  title: 'Track your repair — Exeller Computer',
  robots: { index: false, follow: false, nocache: true },
  referrer: 'no-referrer',
}

// Status changes constantly; a cached tracking page would show a stale repair.
export const dynamic = 'force-dynamic'

/** What to say when a link does not resolve. Each case is a real, different situation. */
const ERRORS: Record<TrackError, { title: string; body: string }> = {
  not_found: {
    title: 'We could not find this repair',
    body: 'This tracking link is not valid. Please check the link we sent you, or call the workshop and we will help.',
  },
  invalid: {
    title: 'This link is not valid',
    body: 'The tracking link looks incomplete. Please open the full link exactly as we sent it.',
  },
  revoked: {
    title: 'This link has been turned off',
    body: 'For your security this tracking link is no longer active. Please call the workshop for an update.',
  },
  expired: {
    title: 'This link has expired',
    body: 'Your repair was completed a while ago, so this link is no longer active. Please call us if you need anything about it.',
  },
}

export default async function TrackPage({ params }: { params: Promise<{ token: string }> }): Promise<ReactElement> {
  const { token } = await params
  const result = await getTrackedJob(token)

  if (!result.ok) {
    const copy = ERRORS[result.error]
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 py-16 text-center">
        <BrandMark />
        <h1 className="mt-8 text-xl font-bold text-slate-900">{copy.title}</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">{copy.body}</p>
        <a
          href={`tel:${BUSINESS.phone}`}
          className="mt-6 inline-flex items-center justify-center rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
        >
          Call {BUSINESS.phoneDisplay}
        </a>
        <Link href="/" className="mt-4 text-xs font-semibold text-slate-500 transition hover:text-slate-900">
          Go to exellercomputer.com
        </Link>
      </main>
    )
  }

  /*
   * The thread and the pay link, together.
   *
   * Both are fetched server-side so the first paint is already complete — a customer who
   * opened this to find out what they owe should not watch it appear. Marking-as-read
   * happens inside the thread call (that RPC is VOLATILE).
   */
  const [thread, payLink, location] = await Promise.all([
    getTrackedThread(token),
    getTrackedPayLink(token),
    getTrackedLocation(token),
  ])
  const initialMessages = thread.ok ? thread.messages : []

  return (
    <main className="mx-auto max-w-2xl px-4 py-8 sm:py-12">
      <BrandMark />
      <TrackView
        token={token}
        job={result.job}
        initialMessages={initialMessages}
        payLink={payLink}
        initialLocation={location}
      />
      <p className="mt-10 text-center text-xs leading-5 text-slate-400">
        Prefer to talk to us?{' '}
        <a href={`tel:${BUSINESS.phone}`} className="font-semibold text-slate-600 transition hover:text-slate-900">
          Call {BUSINESS.phoneDisplay}
        </a>
      </p>
    </main>
  )
}

/** The workshop's name, kept simple so this page never depends on the marketing shell. */
function BrandMark(): ReactElement {
  return (
    <div className="flex items-center justify-center gap-2.5">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-sm font-bold text-white">
        E
      </span>
      <span className="text-base font-bold text-slate-900">{BUSINESS.name}</span>
    </div>
  )
}
