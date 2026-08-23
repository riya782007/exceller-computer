'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { getNotificationFeed, markNotificationsRead, type NotificationItem } from '@/lib/actions/notification-feed'

/**
 * The console's live connection.
 *
 * Two mechanisms, on purpose.
 *
 * The fast one is a Supabase broadcast channel. A database trigger calls
 * `realtime.send()` with nothing but a kind and a severity, this hook hears it and
 * re-fetches through an authenticated server action. The signal is deliberately
 * empty of customer data because the channel cannot be authorised — the owner signs
 * in with an access code and holds no Supabase JWT, so there is no identity for RLS
 * to check. Notify-then-fetch is what makes that safe.
 *
 * It is also what makes it free: the socket runs browser-to-Supabase, so no
 * serverless function is held open. An SSE stream would have billed for every hour
 * a dashboard sat on screen in the shop, which for an always-open console is the
 * difference between nothing and a real monthly cost.
 *
 * The slow one is a poll. `realtime.send()` does not exist on older Supabase
 * projects, and a socket can drop without saying so. Without the poll, a failure in
 * the fast path looks exactly like a quiet afternoon — and a bell that has silently
 * stopped working is worse than no bell, because the owner has learned to trust it.
 */

const CHANNEL = 'exeller-console'
const POLL_MS = 25_000

export interface LiveNotifications {
  items: NotificationItem[]
  unread: number
  loading: boolean
  /** True when migration 00018 has not been run, so the UI can name the file. */
  needsMigration: boolean
  /** True once the broadcast channel is joined — surfaced so "Live" is not a lie. */
  live: boolean
  refresh: () => Promise<void>
  markAllRead: () => Promise<void>
  markRead: (id: string) => Promise<void>
}

export function useLiveNotifications(): LiveNotifications {
  const [items, setItems] = useState<NotificationItem[]>([])
  const [unread, setUnread] = useState(0)
  const [loading, setLoading] = useState(true)
  const [needsMigration, setNeedsMigration] = useState(false)
  const [live, setLive] = useState(false)

  /*
   * A fetch already in flight is not repeated. A burst of five bookings would
   * otherwise fire five identical queries, and the last one to land — not the newest
   * — would win.
   */
  const inFlight = useRef(false)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const result = await getNotificationFeed()
      if (!mounted.current) return
      if (result.success) {
        setItems(result.data.items)
        setUnread(result.data.unread)
        setNeedsMigration(result.data.needsMigration === true)
      }
      // A failed refresh leaves the previous list in place. Blanking the bell on a
      // dropped request would read as "nothing needs your attention", which is a
      // dangerous thing to say when it is not known to be true.
    } finally {
      inFlight.current = false
      if (mounted.current) setLoading(false)
    }
  }, [])

  const markAllRead = useCallback(async () => {
    // Optimistic, then corrected by the refresh below — two devices may be open, so
    // the local count is a guess until the database says otherwise.
    setUnread(0)
    setItems((prev) => prev.map((item) => (item.readAt ? item : { ...item, readAt: new Date().toISOString() })))
    await markNotificationsRead({})
    await refresh()
  }, [refresh])

  const markRead = useCallback(
    async (id: string) => {
      setUnread((prev) => Math.max(prev - 1, 0))
      setItems((prev) => prev.map((item) => (item.id === id ? { ...item, readAt: new Date().toISOString() } : item)))
      await markNotificationsRead({ ids: [id] })
    },
    []
  )

  useEffect(() => {
    mounted.current = true
    void refresh()

    /* ------------------------------------------------------- the fast path */
    let unsubscribe: (() => void) | undefined
    try {
      const supabase = createClient()
      const channel = supabase
        .channel(CHANNEL)
        .on('broadcast', { event: 'notify' }, () => {
          void refresh()
        })
        .subscribe((status) => {
          if (!mounted.current) return
          setLive(status === 'SUBSCRIBED')
        })

      unsubscribe = () => {
        void supabase.removeChannel(channel)
      }
    } catch {
      // Misconfigured public Supabase env, or a blocked WebSocket on a locked-down
      // shop network. The poll below still keeps the console honest.
      setLive(false)
    }

    /* ------------------------------------------------------- the slow path */
    let timer: ReturnType<typeof setInterval> | undefined

    const startPolling = () => {
      if (timer) return
      timer = setInterval(() => {
        void refresh()
      }, POLL_MS)
    }

    const stopPolling = () => {
      if (timer) clearInterval(timer)
      timer = undefined
    }

    /*
     * Nothing polls while the tab is in the background. A console left open
     * overnight would otherwise run ~3,500 pointless queries before morning, and
     * on a phone it would drain the battery for alerts nobody is looking at.
     */
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh()
        startPolling()
      } else {
        stopPolling()
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
      if (document.visibilityState === 'visible') startPolling()
    } else {
      startPolling()
    }

    return () => {
      mounted.current = false
      stopPolling()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      unsubscribe?.()
    }
  }, [refresh])

  return { items, unread, loading, needsMigration, live, refresh, markAllRead, markRead }
}
