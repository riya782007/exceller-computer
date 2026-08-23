'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { cn, formatRelativeTime } from '@/lib/utils'
import { useLiveNotifications } from '@/lib/realtime/use-live-notifications'
import { IconAlert, IconBell, IconCheck, IconInbox } from '@/components/admin/icons'
import type { NotificationSeverity } from '@/types/database'

/**
 * The live alert bell.
 *
 * This exists because the owner's review of the platform was "it seems website,
 * dashboard, Inventory, CRM type" — and he was right. Nothing pushed. A booking made
 * at 10am was discovered whenever somebody next reloaded a page, and a customer who
 * hears nothing by lunchtime has already called another shop.
 */

const SEVERITY: Record<NotificationSeverity, { dot: string; label: string }> = {
  urgent: { dot: 'bg-rose-500', label: 'Needs you now' },
  action: { dot: 'bg-amber-500', label: 'Needs an action' },
  info: { dot: 'bg-slate-300', label: 'For information' },
}

export function NotificationBell({ collapsed = false }: { collapsed?: boolean }) {
  const { items, unread, loading, needsMigration, live, markAllRead, markRead } = useLiveNotifications()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  // Click-away and Escape. A panel that traps the user is worse than no panel.
  useEffect(() => {
    if (!open) return

    function onPointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const hasUrgent = items.some((item) => item.severity === 'urgent' && item.readAt === null)

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={unread > 0 ? `Alerts — ${unread} unread` : 'Alerts'}
        className={cn(
          'group relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-slate-600 transition-colors duration-200 hover:bg-slate-100 hover:text-slate-900',
          open && 'bg-slate-100 text-slate-900',
          collapsed && 'justify-center px-0'
        )}
      >
        <span className="relative shrink-0">
          <IconBell
            className={cn(
              'h-[18px] w-[18px] transition-transform duration-300',
              // Only the genuinely urgent kind animates. If everything moved, the
              // movement would stop meaning anything.
              hasUrgent && 'animate-pulse text-rose-600'
            )}
          />
          {unread > 0 && (
            <span
              className={cn(
                'absolute -right-1.5 -top-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9px] font-bold text-white ring-2 ring-white',
                hasUrgent ? 'bg-rose-600' : 'bg-brand-600'
              )}
            >
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </span>

        {!collapsed && (
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-[13px] font-semibold leading-tight">Alerts</span>
            <span className="mt-0.5 block truncate text-[11px] leading-4 text-slate-400">
              {/* "Live" is only claimed when the socket actually joined. */}
              {loading ? 'Checking…' : live ? 'Live — updates as things happen' : 'Checking every 25 seconds'}
            </span>
          </span>
        )}
      </button>

      {open && (
        <div
          className={cn(
            'absolute bottom-full z-50 mb-2 w-[22rem] origin-bottom-left animate-fade overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_20px_50px_-20px_rgba(15,23,42,0.35)]',
            collapsed ? 'left-0' : 'left-0'
          )}
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
            <div className="min-w-0">
              <p className="text-[13px] font-bold text-slate-900">Alerts</p>
              <p className="text-[11px] text-slate-500">
                {unread > 0 ? `${unread} waiting for you` : 'Nothing waiting'}
              </p>
            </div>
            {unread > 0 && (
              <button
                type="button"
                onClick={() => void markAllRead()}
                className="shrink-0 rounded-md px-2 py-1 text-[11px] font-bold text-brand-700 transition hover:bg-brand-50"
              >
                Mark all read
              </button>
            )}
          </div>

          <div className="max-h-[24rem] overflow-y-auto">
            {needsMigration ? (
              <div className="flex gap-3 px-4 py-5">
                <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <p className="text-xs leading-5 text-slate-600">
                  Live alerts are not installed yet. Run{' '}
                  <span className="font-mono text-[11px] text-slate-900">
                    supabase/migrations/20240101000018_live_notifications.sql
                  </span>{' '}
                  in the Supabase SQL editor and this will start filling up on its own.
                </p>
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <IconInbox className="mx-auto h-5 w-5 text-slate-300" />
                <p className="mt-2.5 text-xs font-semibold text-slate-700">Nothing has come in yet</p>
                <p className="mt-1 text-[11px] leading-4 text-slate-500">
                  Bookings, enquiries, payments and anyone the AI cannot help will land here the moment they happen.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {items.map((item) => {
                  const severity = SEVERITY[item.severity] ?? SEVERITY.info
                  const isUnread = item.readAt === null
                  const body = (
                    <div className="flex gap-2.5">
                      <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', isUnread ? severity.dot : 'bg-transparent')} />
                      <div className="min-w-0 flex-1">
                        <p className={cn('text-xs leading-5', isUnread ? 'font-bold text-slate-900' : 'text-slate-600')}>
                          {item.title}
                        </p>
                        {item.body && <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-slate-500">{item.body}</p>}
                        <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          {formatRelativeTime(item.createdAt)}
                          {isUnread && item.severity !== 'info' ? ` · ${severity.label}` : ''}
                        </p>
                      </div>
                    </div>
                  )

                  return (
                    <li key={item.id}>
                      {item.href ? (
                        <Link
                          href={item.href}
                          onClick={() => {
                            // Opening it is reading it. Making the owner also click a
                            // tick would leave the badge permanently wrong.
                            if (isUnread) void markRead(item.id)
                            setOpen(false)
                          }}
                          className="block px-4 py-3 transition hover:bg-slate-50"
                        >
                          {body}
                        </Link>
                      ) : (
                        <div className="px-4 py-3">{body}</div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <Link
            href="/admin/notifications"
            onClick={() => setOpen(false)}
            className="flex items-center justify-center gap-1.5 border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-[11px] font-bold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <IconCheck className="h-3.5 w-3.5" />
            See everything
          </Link>
        </div>
      )}
    </div>
  )
}
