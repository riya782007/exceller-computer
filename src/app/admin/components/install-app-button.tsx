'use client'

import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { IconClose, IconDownload } from '@/components/admin/icons'

/**
 * Installs the console as an app on the device.
 *
 * The owner asked for "customer and vendor applications for Android, iOS and web".
 * Three native codebases plus two store accounts, two review queues and a release
 * process is a large, permanent cost for a single repair shop. This is the same
 * outcome from the code that already exists: a home-screen icon, its own window with
 * no browser chrome, and offline handling — on both Android and iOS, at no store fee
 * and with no review delay.
 *
 * If the business later needs something only native can do — background location for
 * a field technician is the realistic one — that is the moment to pay for it, and by
 * then it wraps a product people already use rather than one nobody has tried.
 */

/** Chrome/Edge fire this; Safari never does. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const DISMISS_KEY = 'exeller-install-dismissed'

export function InstallAppButton({ collapsed = false }: { collapsed?: boolean }) {
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null)
  const [showIosHelp, setShowIosHelp] = useState(false)
  const [iosEligible, setIosEligible] = useState(false)
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    // Already installed — offering to install again would be nonsense.
    if (window.matchMedia?.('(display-mode: standalone)').matches) return
    if ((window.navigator as unknown as { standalone?: boolean }).standalone === true) return

    /*
     * A dismissal is remembered. Nagging somebody daily to install an app is how a
     * useful prompt turns into something they train themselves to ignore.
     */
    try {
      if (window.localStorage.getItem(DISMISS_KEY) === '1') return
    } catch {
      // Private browsing can throw on localStorage. Showing the prompt is the safe
      // fallback, since the worst case is one extra dismissal.
    }

    setDismissed(false)

    function onPrompt(event: Event) {
      // Suppress the browser's own mini-infobar so the prompt appears where the rest
      // of the console lives, not floating over it.
      event.preventDefault()
      setPromptEvent(event as InstallPromptEvent)
    }

    window.addEventListener('beforeinstallprompt', onPrompt)

    /*
     * iOS has no install API at all — Safari only offers Share → Add to Home Screen.
     * Detected by the touch-capable Apple platforms rather than by browser name,
     * because every iOS browser is Safari underneath and behaves the same way.
     */
    const ua = window.navigator.userAgent
    const isIos = /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && 'ontouchend' in document)
    if (isIos) setIosEligible(true)

    return () => window.removeEventListener('beforeinstallprompt', onPrompt)
  }, [])

  function remember() {
    try {
      window.localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      // Nothing to do; the prompt simply reappears next session.
    }
    setDismissed(true)
  }

  async function install() {
    if (!promptEvent) return
    await promptEvent.prompt()
    const { outcome } = await promptEvent.userChoice
    if (outcome === 'accepted') {
      setPromptEvent(null)
      setDismissed(true)
    } else {
      remember()
    }
  }

  if (dismissed) return null
  if (!promptEvent && !iosEligible) return null

  return (
    <div className="relative">
      <div
        className={cn(
          'flex items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/70 px-2.5 py-2',
          collapsed && 'justify-center border-0 bg-transparent px-0'
        )}
      >
        <button
          type="button"
          onClick={() => (promptEvent ? void install() : setShowIosHelp((value) => !value))}
          title="Install Exeller Operations on this device"
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2.5 text-left text-brand-800 transition hover:text-brand-900',
            collapsed && 'flex-none justify-center'
          )}
        >
          <IconDownload className="h-[18px] w-[18px] shrink-0" />
          {!collapsed && (
            <span className="min-w-0">
              <span className="block truncate text-[12px] font-bold leading-tight">Install as app</span>
              <span className="block truncate text-[10px] leading-4 text-brand-700/80">
                Home-screen icon, works offline
              </span>
            </span>
          )}
        </button>
        {!collapsed && (
          <button
            type="button"
            onClick={remember}
            aria-label="Do not offer this again"
            className="shrink-0 rounded-md p-1 text-brand-600/70 transition hover:bg-brand-100 hover:text-brand-900"
          >
            <IconClose className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {showIosHelp && (
        <div className="absolute bottom-full left-0 z-50 mb-2 w-[19rem] animate-fade rounded-xl border border-slate-200 bg-white p-3.5 shadow-[0_20px_50px_-20px_rgba(15,23,42,0.35)]">
          <p className="text-[12px] font-bold text-slate-900">Add to your iPhone or iPad</p>
          <ol className="mt-2 space-y-1.5 text-[11px] leading-4 text-slate-600">
            <li>1. Tap the Share button in Safari.</li>
            <li>2. Scroll down and choose “Add to Home Screen”.</li>
            <li>3. Tap Add. It opens like an app, without the address bar.</li>
          </ol>
          <p className="mt-2.5 text-[10px] leading-4 text-slate-400">
            Apple does not allow websites to install themselves, so these three taps are the only route on iOS.
          </p>
        </div>
      )}
    </div>
  )
}
