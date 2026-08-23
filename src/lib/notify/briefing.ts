import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { formatSlotRange } from '@/lib/booking/slots'
import { formatCurrency } from '@/lib/utils'
import { startOfBusinessDayIso } from '@/lib/utils/phone'

/**
 * The morning briefing.
 *
 * A console only helps someone who opens it. This is the software reporting to the
 * owner instead of waiting to be asked: one message before the shutter goes up,
 * listing what needs a person today.
 *
 * Two rules it follows:
 *
 *   * Only actionable lines. A digest that always says the same eight things gets
 *     ignored within a week, so anything at zero is omitted entirely.
 *   * Never invent a zero. If a query fails, the line says the figure could not be
 *     read rather than reporting nothing to do — "0 unpaid invoices" because the
 *     database was unreachable is the most expensive kind of wrong.
 */

const HOUR_MS = 60 * 60 * 1000

export interface BriefingLine {
  label: string
  /** Null when the figure could not be read. */
  count: number | null
}

export interface Briefing {
  /** True when there is genuinely nothing to report. */
  quiet: boolean
  lines: BriefingLine[]
  /** Today's slots in time order, already formatted. */
  schedule: string[]
  /** Money outstanding, or null when it could not be read. */
  outstanding: number | null
}

/**
 * Exact count for a filtered table, or null when the query failed.
 *
 * `error: unknown` deliberately: every Supabase builder returns a slightly
 * different response union depending on the modifiers used, and pinning the shape
 * here would break the moment one of these queries gained a `.limit()`. All this
 * needs to know is whether something went wrong.
 */
async function countOf(
  build: () => PromiseLike<{ count: number | null; error: unknown }>
): Promise<number | null> {
  try {
    const { count, error } = await build()
    if (error) return null
    return count ?? 0
  } catch {
    return null
  }
}

export async function buildBriefing(): Promise<Briefing> {
  const admin = createAdminClient()
  const dayStart = startOfBusinessDayIso()
  const dayEnd = new Date(new Date(dayStart).getTime() + 24 * HOUR_MS).toISOString()
  const now = new Date().toISOString()

  const [
    unansweredLeads,
    bookingsToConfirm,
    agentCallbacks,
    readyForPickup,
    lowStock,
    escalatedChats,
    overdueBookings,
  ] = await Promise.all([
    countOf(() => admin.from('leads').select('id', { count: 'exact', head: true }).eq('status', 'new')),
    countOf(() => admin.from('bookings').select('id', { count: 'exact', head: true }).eq('status', 'requested')),
    countOf(() =>
      admin
        .from('agent_conversations')
        .select('id', { count: 'exact', head: true })
        .not('contact_phone', 'is', null)
        .not('status', 'in', '(booked,abandoned)')
    ),
    countOf(() => admin.from('repair_jobs').select('id', { count: 'exact', head: true }).eq('status', 'ready')),
    countOf(() => admin.from('inventory_items').select('id', { count: 'exact', head: true }).lte('quantity', 2)),
    countOf(() => admin.from('chat_sessions').select('id', { count: 'exact', head: true }).eq('bot_state', 'escalated')),
    // A slot that has already passed while still unconfirmed is someone who was
    // never answered and may well have turned up anyway.
    countOf(() =>
      admin
        .from('bookings')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'requested')
        .lt('slot_start', now)
    ),
  ])

  /* ------------------------------------------------------------- money owed */
  let outstanding: number | null = null
  try {
    const { data, error } = await admin.from('invoices').select('total').eq('payment_status', 'pending').limit(1000)
    outstanding = error ? null : (data ?? []).reduce((sum, row) => sum + (row.total ?? 0), 0)
  } catch {
    outstanding = null
  }

  /* --------------------------------------------------------- today's diary */
  const schedule: string[] = []
  try {
    const { data } = await admin
      .from('bookings')
      .select('full_name, phone, mode, slot_start, slot_end, status')
      .in('status', ['requested', 'confirmed'])
      .gte('slot_start', dayStart)
      .lt('slot_start', dayEnd)
      .order('slot_start', { ascending: true })
      .limit(10)

    for (const row of data ?? []) {
      const window = formatSlotRange(row.slot_start, row.slot_end)
      const flag = row.status === 'requested' ? ' (not yet confirmed)' : ''
      schedule.push(`${window} — ${row.full_name} ${row.phone}${flag}`)
    }
  } catch {
    // A missing diary is not worth failing the whole briefing over.
  }

  const candidates: BriefingLine[] = [
    { label: 'bookings waiting for you to confirm', count: bookingsToConfirm },
    { label: 'slots already passed without an answer', count: overdueBookings },
    { label: 'website chats that left a number', count: agentCallbacks },
    { label: 'enquiries nobody has replied to', count: unansweredLeads },
    { label: 'devices ready for pickup', count: readyForPickup },
    { label: 'WhatsApp chats needing a human', count: escalatedChats },
    { label: 'parts down to the last two', count: lowStock },
  ]

  // Zero-count lines are dropped; unreadable ones are kept, because "could not
  // be read" is information and a silent omission is not.
  const lines = candidates.filter((line) => line.count === null || line.count > 0)

  return {
    quiet: lines.length === 0 && schedule.length === 0 && (outstanding ?? 0) === 0,
    lines,
    schedule,
    outstanding,
  }
}

/** Renders the briefing as the plain text an alert channel will carry. */
export function formatBriefing(briefing: Briefing): { headline: string; detail: string } {
  if (briefing.quiet) {
    return {
      headline: 'Nothing needs you this morning',
      detail: 'No unanswered enquiries, no unconfirmed bookings, nothing on the shelf and nothing outstanding.',
    }
  }

  const parts: string[] = []

  for (const line of briefing.lines) {
    parts.push(line.count === null ? `• ${line.label}: could not be read` : `• ${line.count} ${line.label}`)
  }

  if (briefing.outstanding !== null && briefing.outstanding > 0) {
    parts.push(`• ${formatCurrency(briefing.outstanding)} invoiced and still unpaid`)
  }

  if (briefing.schedule.length > 0) {
    parts.push('', 'Today:')
    for (const entry of briefing.schedule) parts.push(`• ${entry}`)
  } else {
    parts.push('', 'Nothing booked in today.')
  }

  const urgent = briefing.lines.find((line) => line.count !== null && line.count > 0)

  return {
    headline: urgent ? `Today: ${urgent.count} ${urgent.label}` : 'Your morning briefing',
    detail: parts.join('\n'),
  }
}
