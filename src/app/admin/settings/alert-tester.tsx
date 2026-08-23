'use client'

import { useState, useTransition } from 'react'
import { cn } from '@/lib/utils'
import { checkTelegramBot, sendBriefingNow, sendTestOwnerAlert } from '@/lib/actions/notifications'
import { IconBolt, IconCheck, IconChat } from '@/components/admin/icons'

/**
 * Proves alerts work without leaving the console.
 *
 * Notification setup is uniquely unforgiving: a mistyped chat id, or a bot the
 * owner has created but never messaged, behaves exactly like a working
 * configuration until a real booking is missed. This turns that into a button.
 */
export function AlertTester({ configured }: { configured: boolean }) {
  const [message, setMessage] = useState<string | null>(null)
  const [tone, setTone] = useState<'good' | 'bad'>('good')
  const [pending, startTransition] = useTransition()

  function run(action: () => Promise<void>) {
    setMessage(null)
    startTransition(async () => {
      await action()
    })
  }

  function report(good: boolean, text: string) {
    setTone(good ? 'good' : 'bad')
    setMessage(text)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const result = await sendTestOwnerAlert()
              if (!result.success) return report(false, result.error)
              if (result.data.delivered) {
                return report(true, `Sent via ${result.data.via}. Check your phone — it should be there now.`)
              }
              report(
                false,
                result.data.problems.length > 0
                  ? `Nothing was delivered. ${result.data.problems.join(' · ')}`
                  : 'Nothing was delivered, and no channel reported why.'
              )
            })
          }
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
        >
          <IconBolt className="h-3.5 w-3.5" />
          {pending ? 'Sending…' : 'Send a test alert'}
        </button>

        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const result = await sendBriefingNow()
              if (!result.success) return report(false, result.error)
              if (!result.data.delivered) {
                return report(
                  false,
                  result.data.problems.length > 0
                    ? `Not delivered. ${result.data.problems.join(' · ')}`
                    : 'Not delivered.'
                )
              }
              report(
                true,
                result.data.quiet
                  ? `Sent via ${result.data.via}. It is a quiet morning, so it says very little — that is correct, not broken.`
                  : `Briefing sent via ${result.data.via}.`
              )
            })
          }
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50"
        >
          Send today&apos;s briefing now
        </button>

        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const result = await checkTelegramBot()
              if (!result.success) return report(false, result.error)
              if (result.data.ok) {
                return report(
                  true,
                  result.data.username
                    ? `Telegram bot @${result.data.username} is valid.`
                    : 'Telegram bot token is valid.'
                )
              }
              report(false, `Telegram rejected the token: ${result.data.detail ?? 'no reason given'}`)
            })
          }
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50"
        >
          <IconChat className="h-3.5 w-3.5" />
          Check Telegram token
        </button>
      </div>

      {!configured ? (
        <p className="text-[11px] leading-4 text-amber-800">
          No channel is configured, so nothing can be delivered yet. Telegram is the quickest: message{' '}
          <span className="font-mono">@BotFather</span> on Telegram, send{' '}
          <span className="font-mono">/newbot</span>, and put the token it gives you in{' '}
          <span className="font-mono">TELEGRAM_BOT_TOKEN</span>.
        </p>
      ) : null}

      {message ? (
        <p
          role="status"
          className={cn(
            'flex items-start gap-1.5 text-[11px] font-semibold leading-4',
            tone === 'good' ? 'text-emerald-700' : 'text-rose-700'
          )}
        >
          {tone === 'good' ? <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : null}
          {message}
        </p>
      ) : null}
    </div>
  )
}
