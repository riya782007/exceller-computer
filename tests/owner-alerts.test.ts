import { describe, expect, it } from 'vitest'
import { escapeTelegramHtml } from '@/lib/notify/telegram'
import { formatBriefing, type Briefing } from '@/lib/notify/briefing'

/**
 * Owner alerts carry text typed by anonymous visitors on the public website — a
 * customer's name, and the agent's summary of what they said. That text is sent to
 * Telegram with HTML parse mode, so it has to be escaped.
 *
 * The stakes are not cosmetic. The owner reads these alerts on a lock screen and
 * acts on them, so forged formatting in an alert is a way to mislead him about who
 * is asking for what.
 */
describe('escapeTelegramHtml', () => {
  it('escapes the three characters Telegram treats as markup', () => {
    expect(escapeTelegramHtml('<b>bold</b>')).toBe('&lt;b&gt;bold&lt;/b&gt;')
    expect(escapeTelegramHtml('Tom & Jerry')).toBe('Tom &amp; Jerry')
  })

  it('escapes the ampersand first, so escapes are not double-escaped', () => {
    // If `<` were replaced before `&`, the resulting "&lt;" would then have its
    // own ampersand escaped and the reader would see "&amp;lt;".
    expect(escapeTelegramHtml('&<')).toBe('&amp;&lt;')
    expect(escapeTelegramHtml('&amp;')).toBe('&amp;amp;')
  })

  it('neutralises a link a visitor tried to smuggle into an alert', () => {
    const hostile = '<a href="https://evil.example">Exeller Computer</a>'
    const escaped = escapeTelegramHtml(hostile)
    expect(escaped).not.toContain('<a')
    expect(escaped).toContain('&lt;a href=')
  })

  it('leaves ordinary text, including Hindi and emoji, untouched', () => {
    expect(escapeTelegramHtml('Screen toot gaya hai')).toBe('Screen toot gaya hai')
    expect(escapeTelegramHtml('स्क्रीन टूटी है')).toBe('स्क्रीन टूटी है')
    expect(escapeTelegramHtml('')).toBe('')
  })
})

/**
 * The briefing has one job beyond listing numbers: not becoming noise. A digest
 * that says the same eight things every morning gets swiped away unread within a
 * week, and then the one that mattered is missed too.
 */
describe('formatBriefing', () => {
  const quiet: Briefing = { quiet: true, lines: [], schedule: [], outstanding: 0 }

  it('says so plainly on a quiet day', () => {
    const { headline, detail } = formatBriefing(quiet)
    expect(headline).toMatch(/nothing needs you/i)
    expect(detail).toMatch(/no unanswered enquiries/i)
  })

  it('leads with the most urgent count', () => {
    const { headline } = formatBriefing({
      quiet: false,
      lines: [
        { label: 'bookings waiting for you to confirm', count: 3 },
        { label: 'devices ready for pickup', count: 1 },
      ],
      schedule: [],
      outstanding: 0,
    })
    expect(headline).toBe('Today: 3 bookings waiting for you to confirm')
  })

  /**
   * The important one. A count that could not be read must never render as
   * nothing-to-do — "0 unpaid invoices" because the database was unreachable is
   * the most expensive way this could be wrong.
   */
  it('reports an unreadable figure rather than implying zero', () => {
    const { detail } = formatBriefing({
      quiet: false,
      lines: [{ label: 'enquiries nobody has replied to', count: null }],
      schedule: [],
      outstanding: null,
    })
    expect(detail).toContain('could not be read')
    expect(detail).not.toMatch(/0 enquiries/)
  })

  it('includes money outstanding only when there is some', () => {
    const withMoney = formatBriefing({
      quiet: false,
      lines: [{ label: 'devices ready for pickup', count: 2 }],
      schedule: [],
      outstanding: 12500,
    })
    expect(withMoney.detail).toMatch(/still unpaid/)

    const withoutMoney = formatBriefing({
      quiet: false,
      lines: [{ label: 'devices ready for pickup', count: 2 }],
      schedule: [],
      outstanding: 0,
    })
    expect(withoutMoney.detail).not.toMatch(/still unpaid/)
  })

  it('states an empty diary explicitly instead of leaving a gap', () => {
    const empty = formatBriefing({
      quiet: false,
      lines: [{ label: 'devices ready for pickup', count: 1 }],
      schedule: [],
      outstanding: 0,
    })
    // Silence about today would read as "the briefing is broken", not "free day".
    expect(empty.detail).toMatch(/nothing booked in today/i)

    const busy = formatBriefing({
      quiet: false,
      lines: [{ label: 'devices ready for pickup', count: 1 }],
      schedule: ['Tue 25 Aug, 14:00 – 16:00 — Asha 9876543210'],
      outstanding: 0,
    })
    expect(busy.detail).toContain('Asha 9876543210')
  })
})
