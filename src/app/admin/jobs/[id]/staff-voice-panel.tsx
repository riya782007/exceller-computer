'use client'

import { telHref, whatsAppHref } from '@/lib/utils/phone'
import { IconChat, IconPhone, IconWhatsApp } from '@/components/admin/icons'

interface StaffVoicePanelProps {
  customerName: string | null
  customerPhone: string | null
  jobCardNumber: string
}

export function StaffVoicePanel({ customerName, customerPhone, jobCardNumber }: StaffVoicePanelProps) {
  const callHref = telHref(customerPhone)
  const chatHref = whatsAppHref(
    customerPhone,
    `Hello${customerName ? ` ${customerName}` : ''}, this is Exeller Computer regarding repair ${jobCardNumber}.`
  )

  if (!callHref && !chatHref) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-sm font-bold text-slate-900">Talk to the customer</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          No usable mobile is on file, so there is nothing to tap. Add a number on the customer record first.
        </p>
      </section>
    )
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-sm font-bold text-slate-900">Talk to the customer</h2>
      <p className="mt-1 text-xs leading-5 text-slate-500">
        Call or WhatsApp from the shop line. Do not give out a technician’s personal mobile — once it is in their
        WhatsApp, the job has left the platform.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {callHref ? (
          <a
            href={callHref}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700"
          >
            <IconPhone className="h-4 w-4" />
            Call
          </a>
        ) : null}
        {chatHref ? (
          <a
            href={chatHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-800 transition hover:bg-emerald-100"
          >
            <IconWhatsApp className="h-4 w-4" />
            WhatsApp
          </a>
        ) : null}
      </div>
      <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-4 text-slate-400">
        <IconChat className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        WhatsApp opens a chat. From there you can start a voice call without putting a second number on the job card.
      </p>
    </section>
  )
}
