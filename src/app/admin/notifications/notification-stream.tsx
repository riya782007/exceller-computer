'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { cn, formatDateTime, formatRelativeTime } from '@/lib/utils'
import { useLiveNotifications } from '@/lib/realtime/use-live-notifications'
import { markNotificationsRead, type NotificationItem } from '@/lib/actions/notification-feed'
import { IconArrowRight, IconInbox } from '@/components/admin/icons'
import { EmptyState, StatusPill, type PillTone } from '@/components/admin/ui'
import type { NotificationSeverity } from '@/types/database'

/**
 * The alert history, kept live.
 *
 * Server-rendered rows arrive first so the page is useful immediately, then the live
 * hook takes over. The hook only holds the most recent handful, so its items are
 * merged into the server list rather than replacing it — otherwise opening this page
 * on a live connection would shrink 200 rows of history down to 12.
 */

const SEVERITY_TONE: Record<NotificationSeverity, PillTone> = {
  urgent: 'danger',
  action: 'warning',
  info: 'neutral',
}

const SEVERITY_LABEL: Record<NotificationSeverity, string> = {
  urgent: 'Needs you now',
  action: 'Needs an action',
  info: 'Information',
}

/** Plain-English names, because `agent_escalated` is not a thing anyone says. */
const KIND_LABEL: Record<string, string> = {
  booking_new: 'Booking',
  booking_cancelled: 'Booking',
  lead_new: 'Enquiry',
  payment_received: 'Payment',
  job_ready: 'Repair',
  agent_escalated: 'AI agent',
  system_ready: 'System',
}

type Filter = 'unread' | 'action' | 'all'

export function NotificationStream({ initial }: { initial: NotificationItem[] }) {
  const live = useLiveNotifications()
  const [filter, setFilter] = useState<Filter>('unread')
  const [locallyRead, setLocallyRead] = useState<Set<string>>(new Set())

  const merged = useMemo(() => {
    const byId = new Map<string, NotificationItem>()
    // Server history first, then live items overwrite with the fresher read state.
    for (const item of initial) byId.set(item.id, item)
    for (const item of live.items) byId.set(item.id, item)

    return Array.from(byId.values())
      .map((item) => (locallyRead.has(item.id) && !item.readAt ? { ...item, readAt: new Date().toISOString() } : item))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [initial, live.items, locallyRead])

  const unreadCount = merged.filter((item) => item.readAt === null).length
  const actionCount = merged.filter((item) => item.readAt === null && item.severity !== 'info').length

  const visible = merged.filter((item) => {
    if (filter === 'unread') return item.readAt === null
    if (filter === 'action') return item.readAt === null && item.severity !== 'info'
    return true
  })

  async function clearAll() {
    setLocallyRead(new Set(merged.map((item) => item.id)))
    await markNotificationsRead({})
    await live.refresh()
  }

  async function clearOne(id: string) {
    setLocallyRead((prev) => new Set(prev).add(id))
    await markNotificationsRead({ ids: [id] })
  }

  const tabs: Array<{ key: Filter; label: string; count: number }> = [
    { key: 'unread', label: 'Unread', count: unreadCount },
    { key: 'action', label: 'Needs action', count: actionCount },
    { key: 'all', label: 'Everything', count: merged.length },
  ]

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-[11px] font-bold transition',
                filter === tab.key ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
              )}
            >
              {tab.label}
              <span className={cn('ml-1.5', filter === tab.key ? 'text-slate-400' : 'text-slate-400')}>{tab.count}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">
            <span
              className={cn('h-1.5 w-1.5 rounded-full', live.live ? 'bg-emerald-500' : 'bg-slate-300')}
              aria-hidden="true"
            />
            {/* Never claim "live" unless the socket actually joined. */}
            {live.live ? 'Live' : 'Checking every 25s'}
          </span>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => void clearAll()}
              className="rounded-md px-2 py-1 text-[11px] font-bold text-brand-700 transition hover:bg-brand-50"
            >
              Mark all read
            </button>
          )}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="p-5">
          <EmptyState
            icon={IconInbox}
            title={filter === 'all' ? 'Nothing has come in yet' : 'You are all caught up'}
            description={
              filter === 'all'
                ? 'Bookings, enquiries, payments, devices ready for handover and anyone the AI cannot help will land here the moment they happen.'
                : 'Every alert has been dealt with. Switch to Everything to see the history.'
            }
          />
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {visible.map((item) => {
            const isUnread = item.readAt === null
            return (
              <li
                key={item.id}
                className={cn('flex flex-wrap items-start gap-3 px-5 py-4 transition', isUnread && 'bg-brand-50/30')}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill tone={SEVERITY_TONE[item.severity] ?? 'neutral'}>
                      {KIND_LABEL[item.kind] ?? SEVERITY_LABEL[item.severity] ?? 'Alert'}
                    </StatusPill>
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                    <span className="text-[10px] text-slate-300" title={formatDateTime(item.createdAt)}>
                      {formatDateTime(item.createdAt)}
                    </span>
                  </div>
                  <p className={cn('mt-1.5 text-[13px] leading-5', isUnread ? 'font-bold text-slate-900' : 'text-slate-600')}>
                    {item.title}
                  </p>
                  {item.body && <p className="mt-0.5 text-xs leading-5 text-slate-500">{item.body}</p>}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {isUnread && (
                    <button
                      type="button"
                      onClick={() => void clearOne(item.id)}
                      className="rounded-md px-2 py-1 text-[11px] font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                    >
                      Mark read
                    </button>
                  )}
                  {item.href && (
                    <Link
                      href={item.href}
                      onClick={() => {
                        if (isUnread) void clearOne(item.id)
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white transition hover:bg-slate-700"
                    >
                      Open
                      <IconArrowRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
