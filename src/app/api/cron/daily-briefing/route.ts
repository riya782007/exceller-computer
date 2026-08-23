import { NextResponse, type NextRequest } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { buildBriefing, formatBriefing } from '@/lib/notify/briefing'
import { notifyOwner } from '@/lib/notify/owner'

/**
 * The 9am briefing, sent by Vercel Cron.
 *
 * Scheduled in `vercel.json` at 03:30 UTC, which is 09:00 IST — before the
 * shutter goes up, so the owner walks in already knowing what needs a person.
 *
 * The endpoint is public in the sense that it has a URL, so it is authenticated
 * by a shared secret. Without that, anyone who guessed the path could make the
 * owner's phone buzz at will, and an alert channel people learn to ignore is
 * worse than no alert channel.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Vercel attaches `Authorization: Bearer $CRON_SECRET` to cron invocations when
 * that variable is set.
 *
 * Fails closed when it is not set. An unauthenticated trigger is a way to spam
 * the owner, and defaulting to open would mean forgetting one variable quietly
 * published that capability.
 */
function isAuthorisedCron(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    console.error('[cron] CRON_SECRET is not set — refusing to run the briefing.')
    return false
  }

  const header = request.headers.get('authorization')
  if (!header) return false

  const expected = `Bearer ${secret}`
  const received = Buffer.from(header)
  const computed = Buffer.from(expected)
  if (received.length !== computed.length) return false
  return timingSafeEqual(received, computed)
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isAuthorisedCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const briefing = await buildBriefing()

    /*
     * A quiet day is not worth a notification. Sending "nothing needs you" every
     * morning is exactly how an owner learns to swipe the alert away without
     * reading it, and then misses the one that mattered.
     */
    if (briefing.quiet) {
      return NextResponse.json({ sent: false, reason: 'nothing_to_report' })
    }

    const { headline, detail } = formatBriefing(briefing)
    const result = await notifyOwner({ headline, detail, path: '/admin/dashboard' })

    return NextResponse.json({
      sent: result.delivered,
      via: result.via,
      unconfigured: result.unconfigured,
    })
  } catch (error) {
    console.error('[cron] briefing failed:', error instanceof Error ? error.message : 'unknown error')
    return NextResponse.json({ error: 'Briefing failed' }, { status: 500 })
  }
}
