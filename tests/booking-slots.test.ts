import { describe, expect, it } from 'vitest'
import {
  BOOKING_HORIZON_DAYS,
  formatSlotRange,
  generateBookingDays,
  istDateKey,
  resolveSlot,
  slotKeyFor,
} from '@/lib/booking/slots'

/**
 * `resolveSlot` is the server's trust boundary — the client only ever sends a
 * key, and everything about whether that window is legitimate is decided here.
 * These tests are the guard against a tampered request booking outside opening
 * hours, in the past, or far into the future.
 */

/** 2026-08-24 is a Monday. 06:00 UTC = 11:30 IST. */
const MONDAY_MORNING = new Date('2026-08-24T06:00:00.000Z')

describe('resolveSlot', () => {
  it('accepts a valid future window and derives correct IST timestamps', () => {
    const slot = resolveSlot('2026-08-25T14:00', MONDAY_MORNING)
    expect(slot).not.toBeNull()
    // 14:00 IST is 08:30 UTC.
    expect(slot?.startIso).toBe('2026-08-25T08:30:00.000Z')
    expect(slot?.endIso).toBe('2026-08-25T10:30:00.000Z')
    expect(slot?.label).toBe('14:00 – 16:00')
  })

  it('rejects windows outside opening hours', () => {
    expect(resolveSlot('2026-08-25T09:00', MONDAY_MORNING)).toBeNull() // before 10:00
    expect(resolveSlot('2026-08-25T20:00', MONDAY_MORNING)).toBeNull() // would end at 22:00
    expect(resolveSlot('2026-08-25T22:00', MONDAY_MORNING)).toBeNull()
  })

  it('rejects windows off the two-hour grid', () => {
    expect(resolveSlot('2026-08-25T11:00', MONDAY_MORNING)).toBeNull()
    expect(resolveSlot('2026-08-25T13:00', MONDAY_MORNING)).toBeNull()
  })

  it('rejects Sunday', () => {
    // 2026-08-30 is a Sunday.
    expect(resolveSlot('2026-08-30T12:00', MONDAY_MORNING)).toBeNull()
  })

  it('rejects the past and anything inside the lead time', () => {
    expect(resolveSlot('2026-08-24T10:00', MONDAY_MORNING)).toBeNull() // already passed
    // At 11:30 IST, the 12:00 window is only 30 minutes away — inside the 2h lead.
    expect(resolveSlot('2026-08-24T12:00', MONDAY_MORNING)).toBeNull()
    // 14:00 is 2.5h away, so it is allowed.
    expect(resolveSlot('2026-08-24T14:00', MONDAY_MORNING)).not.toBeNull()
  })

  it('rejects dates beyond the booking horizon', () => {
    const farFuture = '2027-01-11T10:00'
    expect(resolveSlot(farFuture, MONDAY_MORNING)).toBeNull()
  })

  /**
   * The horizon is inclusive of today, so the picker's last day is
   * today + (horizon - 1). If `resolveSlot` used the horizon directly it would
   * silently accept one day that the UI never offers, which is exactly the kind
   * of gap a tampered request looks for.
   */
  it('agrees with the picker on where the horizon ends', () => {
    const days = generateBookingDays(MONDAY_MORNING)
    const withSlots = days.filter((day) => day.slots.length > 0)
    const lastOffered = withSlots[withSlots.length - 1]

    // With today = Mon 24 Aug 2026 and a 14-day horizon the picker's window is
    // 24 Aug – 6 Sep. 6 Sep is a Sunday, so 5 Sep is the last day with slots.
    expect(days[days.length - 1].date).toBe('2026-09-06')
    expect(lastOffered.date).toBe('2026-09-05')

    // Every window on the last offered day is still accepted.
    for (const slot of lastOffered.slots) {
      expect(resolveSlot(slot.key, MONDAY_MORNING), slot.key).not.toBeNull()
    }
    expect(resolveSlot('2026-09-05T18:00', MONDAY_MORNING)).not.toBeNull()

    // The next open day sits one day past the horizon and must be refused.
    // Before the fix this was accepted, so a hand-crafted key could book a day
    // the UI never offered.
    expect(resolveSlot('2026-09-07T10:00', MONDAY_MORNING)).toBeNull()
  })

  it('rejects malformed keys and impossible dates', () => {
    for (const key of [
      '',
      'tomorrow',
      '2026-08-25',
      '2026-08-25T14:30',
      '2026-13-01T10:00',
      '2026-02-31T10:00',
      "2026-08-25T10:00'; DROP TABLE bookings;--",
    ]) {
      expect(resolveSlot(key, MONDAY_MORNING), key).toBeNull()
    }
  })
})

describe('generateBookingDays', () => {
  it('offers the configured horizon', () => {
    const days = generateBookingDays(MONDAY_MORNING)
    expect(days).toHaveLength(BOOKING_HORIZON_DAYS)
    expect(days[0].isToday).toBe(true)
  })

  it('marks Sunday closed with no windows', () => {
    const sunday = generateBookingDays(MONDAY_MORNING).find((day) => day.date === '2026-08-30')
    expect(sunday?.isClosed).toBe(true)
    expect(sunday?.slots).toHaveLength(0)
  })

  it('omits windows that have passed or are inside the lead time', () => {
    const today = generateBookingDays(MONDAY_MORNING)[0]
    // At 11:30 IST only 14:00, 16:00 and 18:00 remain bookable.
    expect(today.slots.map((slot) => slot.key)).toEqual([
      '2026-08-24T14:00',
      '2026-08-24T16:00',
      '2026-08-24T18:00',
    ])
  })

  it('only produces windows that resolveSlot then accepts', () => {
    // The picker must never offer something the server would reject.
    for (const day of generateBookingDays(MONDAY_MORNING)) {
      for (const slot of day.slots) {
        expect(resolveSlot(slot.key, MONDAY_MORNING), slot.key).not.toBeNull()
      }
    }
  })
})

describe('helpers', () => {
  it('reads the IST calendar date, not the UTC one', () => {
    // 20:00 UTC on the 24th is already 01:30 IST on the 25th.
    expect(istDateKey(new Date('2026-08-24T20:00:00.000Z'))).toBe('2026-08-25')
  })

  it('builds a stable slot key', () => {
    expect(slotKeyFor('2026-08-24', 10)).toBe('2026-08-24T10:00')
  })

  it('formats a window for confirmations', () => {
    expect(formatSlotRange('2026-08-25T08:30:00.000Z', '2026-08-25T10:30:00.000Z')).toBe(
      'Tue 25 Aug, 14:00 – 16:00'
    )
  })
})
