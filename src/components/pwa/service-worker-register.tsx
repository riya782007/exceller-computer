'use client'

import { useEffect } from 'react'

/**
 * Registers the service worker.
 *
 * Deliberately does nothing in development. A service worker caching a dev server is
 * the classic way to spend an afternoon debugging a fix that was applied twenty
 * minutes ago and is being served from disk.
 *
 * Registration is also deferred until after load. The worker's job is offline
 * support and push, neither of which is needed in the first second — and installing
 * it during page load competes for bandwidth with the content the visitor is
 * actually waiting for.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return

    let cancelled = false

    function register() {
      if (cancelled) return
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        /*
         * Registration fails on an insecure origin, in some private modes, and when
         * a corporate proxy strips it. None of that should surface to a customer —
         * the site works perfectly well without a service worker.
         */
      })
    }

    if (document.readyState === 'complete') {
      register()
    } else {
      window.addEventListener('load', register, { once: true })
      return () => {
        cancelled = true
        window.removeEventListener('load', register)
      }
    }

    return () => {
      cancelled = true
    }
  }, [])

  return null
}
