import { describe, expect, it } from 'vitest'
import { toWhatsAppRecipient } from '@/lib/whatsapp/send'

/**
 * Phone numbers reach this function in three different shapes because three
 * different tables store them differently: `bookings`, `leads` and
 * `agent_conversations` hold bare 10 digits, `chat_sessions` holds `+91…`, and a
 * visitor may type anything. Meta wants E.164 digits with no plus.
 *
 * Getting this wrong does not throw — it sends a booking confirmation to the
 * wrong number, or silently to nobody.
 */
describe('toWhatsAppRecipient', () => {
  it('adds the India country code to a bare 10-digit mobile', () => {
    expect(toWhatsAppRecipient('9876543210')).toBe('919876543210')
    expect(toWhatsAppRecipient('6012345678')).toBe('916012345678')
  })

  it('accepts a number that already carries 91', () => {
    expect(toWhatsAppRecipient('919876543210')).toBe('919876543210')
  })

  it('strips the formatting people actually type', () => {
    expect(toWhatsAppRecipient('+91 98765 43210')).toBe('919876543210')
    expect(toWhatsAppRecipient('+91-98765-43210')).toBe('919876543210')
    expect(toWhatsAppRecipient('(098765) 43210')).toBe('919876543210')
    // The `+91…` form chat_sessions stores.
    expect(toWhatsAppRecipient('+919876543210')).toBe('919876543210')
  })

  it('rejects a 10-digit number that cannot be an Indian mobile', () => {
    // Indian mobiles start 6–9. A leading 1–5 is a landline or a typo, and
    // prefixing 91 would produce a plausible-looking number belonging to
    // somebody else entirely.
    expect(toWhatsAppRecipient('1234567890')).toBeNull()
    expect(toWhatsAppRecipient('5876543210')).toBeNull()
  })

  it('rejects anything too short to be a phone number', () => {
    expect(toWhatsAppRecipient('')).toBeNull()
    expect(toWhatsAppRecipient('98765')).toBeNull()
    expect(toWhatsAppRecipient('987654321')).toBeNull()
    expect(toWhatsAppRecipient('not a phone number')).toBeNull()
  })

  it('rejects a number longer than E.164 allows', () => {
    expect(toWhatsAppRecipient('1234567890123456')).toBeNull()
  })

  it('passes other international numbers through for Meta to judge', () => {
    // 11–15 digits that are not Indian are forwarded rather than guessed at.
    // Exeller serves Delhi, but refusing an NRI customer's number outright
    // would be worse than letting Meta return a clear error.
    expect(toWhatsAppRecipient('+1 415 555 2671')).toBe('14155552671')
    expect(toWhatsAppRecipient('+44 20 7946 0958')).toBe('442079460958')
  })
})
