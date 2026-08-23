import { describe, expect, it } from 'vitest'

/**
 * How a customer is identified.
 *
 * Mirrored from `canonical_mobile()` in SQL and the copy in every action that
 * writes a phone number. The rule is trivial; the consequence of getting it wrong
 * is not.
 *
 * `upsert_customer()` matches on this form. If two callers disagree about it, the
 * same person becomes two profiles — and that used to make
 * `convert_booking_to_job()` refuse with 'ambiguous_customer' permanently, with no
 * way to fix it from the console. One customer's repair history would also end up
 * split across two records.
 */
function canonicalMobile(raw: string): string {
  return raw.replace(/\D/g, '').slice(-10)
}

const VALID = /^[6-9]\d{9}$/

describe('customer phone identity', () => {
  it('collapses every form the same person might be entered as', () => {
    // The same customer, typed six ways across the booking form, the agent, a
    // WhatsApp contact and the counter.
    const forms = [
      '9876543210',
      '919876543210',
      '+919876543210',
      '+91 98765 43210',
      '098765 43210',
      '+91-98765-43210',
    ]

    const canonical = new Set(forms.map(canonicalMobile))
    expect(canonical.size).toBe(1)
    expect([...canonical][0]).toBe('9876543210')
  })

  it('produces a value the database CHECK will accept', () => {
    expect(VALID.test(canonicalMobile('+91 98765 43210'))).toBe(true)
    expect(VALID.test(canonicalMobile('6012345678'))).toBe(true)
  })

  it('does not silently rescue a number that is not an Indian mobile', () => {
    // Landline-style leading digits must fail the CHECK rather than be stored,
    // otherwise a customer is created that WhatsApp can never reach.
    expect(VALID.test(canonicalMobile('1234567890'))).toBe(false)
    expect(VALID.test(canonicalMobile('5876543210'))).toBe(false)
  })

  it('does not turn a too-short number into a plausible one', () => {
    // slice(-10) on nine digits returns nine digits, not a padded ten — so the
    // CHECK rejects it instead of a wrong number reaching a real person.
    expect(canonicalMobile('987654321')).toBe('987654321')
    expect(VALID.test(canonicalMobile('987654321'))).toBe(false)
    expect(VALID.test(canonicalMobile(''))).toBe(false)
  })

  it('keeps the last ten digits when a country code is present', () => {
    // The trailing ten are the subscriber number; taking the first ten would
    // produce '9198765432' — a different, possibly real, person.
    expect(canonicalMobile('919876543210')).toBe('9876543210')
    expect(canonicalMobile('0919876543210')).toBe('9876543210')
  })
})
