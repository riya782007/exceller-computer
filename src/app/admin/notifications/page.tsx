import type { ReactElement } from 'react'
import { adminConsoleReader } from '@/lib/supabase/console'
import { ConsoleUnavailable, NoticeBanner, PageHeader, Panel, PanelBody } from '@/components/admin/ui'
import { IconBell } from '@/components/admin/icons'
import { NotificationStream } from './notification-stream'

export const metadata = { title: 'Alerts' }

/**
 * The full alert history.
 *
 * The bell shows the last dozen. This screen exists for the question the bell cannot
 * answer: "what came in while I was out, and did anyone deal with it?" A shop that
 * closes at 8pm and reopens at 10am needs to see the fourteen hours it missed.
 */
export default async function NotificationsPage(): Promise<ReactElement> {
  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="your alerts" />

  const { data, error } = await result.reader.supabase
    .from('notifications')
    .select('id, kind, severity, title, body, href, read_at, created_at')
    .order('created_at', { ascending: false })
    .limit(200)

  // 42P01 = relation does not exist. Naming the file beats a stack trace.
  const needsMigration = error?.code === '42P01'

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Live operations"
        title="Alerts"
        description="Everything the platform noticed on its own — bookings, enquiries, payments, devices ready for handover, and any visitor the AI could not help."
      />

      {needsMigration ? (
        <NoticeBanner tone="warning" title="Live alerts are not installed yet">
          Run <span className="font-mono">supabase/migrations/20240101000018_live_notifications.sql</span> in the
          Supabase SQL editor. Until then nothing is recorded here, and the rest of the console is unaffected.
        </NoticeBanner>
      ) : error ? (
        <NoticeBanner tone="danger" title="Could not load your alerts">
          {error.message}
        </NoticeBanner>
      ) : (
        <Panel>
          <PanelBody className="p-0">
            <NotificationStream
              initial={(data ?? []).map((row) => ({
                id: row.id,
                kind: row.kind,
                severity: row.severity,
                title: row.title,
                body: row.body,
                href: row.href,
                readAt: row.read_at,
                createdAt: row.created_at,
              }))}
            />
          </PanelBody>
        </Panel>
      )}

      {!needsMigration && !error && (
        <div className="flex gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5">
          <IconBell className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
          <p className="text-xs leading-5 text-slate-500">
            Alerts arrive without a page reload. The connection carries only the fact that something happened — never a
            name, a number or an amount — and the detail is fetched over your signed-in session. Only the last 200 are
            kept on this screen.
          </p>
        </div>
      )}
    </div>
  )
}
