import type { Metadata } from 'next'
import Link from 'next/link'
import { BUSINESS } from '@/lib/constants'

export const metadata: Metadata = {
  title: 'You are offline',
  // No point letting a search engine index a page that says the network is down.
  robots: { index: false, follow: false },
}

/**
 * The offline fallback the service worker serves when a page cannot be fetched.
 *
 * The default browser error page reads, to a customer, as though the business has
 * shut down. This one does the one useful thing a page with no network still can:
 * give them the phone number, which works when data does not.
 */
export default function OfflinePage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-16">
      <div className="w-full max-w-md text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white ring-1 ring-slate-200">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            className="h-6 w-6 text-slate-400"
            aria-hidden="true"
          >
            <path d="M3 3l18 18" />
            <path d="M8.5 16.5a5 5 0 0 1 7 0" />
            <path d="M5 13a9 9 0 0 1 3.5-2.2" />
            <path d="M15.5 10.8A9 9 0 0 1 19 13" />
            <path d="M2 9a13 13 0 0 1 5-3.2" />
            <path d="M17 5.8A13 13 0 0 1 22 9" />
            <path d="M12 20h.01" />
          </svg>
        </span>

        <h1 className="mt-5 text-xl font-bold text-slate-900">No internet connection</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          This page needs a connection to load. Your booking details are not lost — nothing was submitted.
        </p>

        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 text-left">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400">Reach us without data</p>
          <a
            href={`tel:${BUSINESS.phone}`}
            className="mt-2 block text-lg font-bold text-slate-900 transition hover:text-brand-700"
          >
            {BUSINESS.phoneDisplay}
          </a>
          <p className="mt-1.5 text-xs leading-5 text-slate-500">
            {BUSINESS.address.street}, {BUSINESS.address.area}, {BUSINESS.address.city} {BUSINESS.address.pincode}
          </p>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            Open {BUSINESS.hours.weekday}
          </p>
        </div>

        <Link
          href="/"
          className="mt-6 inline-flex items-center justify-center rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
        >
          Try again
        </Link>
      </div>
    </main>
  )
}
