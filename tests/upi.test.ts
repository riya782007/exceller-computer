import { describe, expect, it } from 'vitest'
import { buildUpiLink, isValidVpa, upiButtonLabel } from '@/lib/payments/upi'

/**
 * A malformed UPI link either fails to open, or — much worse — opens with the
 * wrong amount. Several UPI apps parse this URL loosely, and a stray `&` in the
 * payee name has been observed to truncate everything after it, producing a
 * request for ₹0 that the customer happily confirms. Then the shop has handed
 * back a laptop and collected nothing.
 */

const CONFIG = { vpa: 'excellercomputer@okhdfcbank', payeeName: 'Exeller Computer' }

function paramsOf(link: string): URLSearchParams {
  return new URLSearchParams(link.slice(link.indexOf('?') + 1))
}

describe('isValidVpa', () => {
  it('accepts the handles Indian banks and PSPs actually issue', () => {
    for (const vpa of [
      'excellercomputer@okhdfcbank',
      'exeller@ybl',
      'shop.name@paytm',
      'exeller-computer@axl',
      'exeller_1@ibl',
      '9876543210@upi',
    ]) {
      expect(isValidVpa(vpa), vpa).toBe(true)
    }
  })

  it('rejects things that are not a VPA', () => {
    for (const value of ['', 'no-at-sign', '@okhdfcbank', 'exeller@', 'exeller@@ybl', 'exeller @ybl']) {
      expect(isValidVpa(value), value).toBe(false)
    }
  })

  it('tolerates surrounding whitespace, because pasted values carry it', () => {
    expect(isValidVpa('  exeller@ybl  ')).toBe(true)
  })
})

describe('buildUpiLink', () => {
  it('builds a link carrying the amount, payee and invoice reference', () => {
    const link = buildUpiLink({ amount: 2500, reference: 'EXC-2026-0042' }, CONFIG)
    expect(link).not.toBeNull()
    expect(link?.startsWith('upi://pay?')).toBe(true)

    const params = paramsOf(link as string)
    expect(params.get('pa')).toBe('excellercomputer@okhdfcbank')
    expect(params.get('pn')).toBe('Exeller Computer')
    // Two decimals exactly: UPI rejects more precision.
    expect(params.get('am')).toBe('2500.00')
    expect(params.get('cu')).toBe('INR')
    // The reference is what makes manual reconciliation possible — it reaches the
    // customer's bank statement, so a UTR can be matched back to an invoice.
    expect(params.get('tr')).toBe('EXC-2026-0042')
  })

  it('formats paise correctly rather than truncating them', () => {
    expect(paramsOf(buildUpiLink({ amount: 1999.5, reference: 'X' }, CONFIG) as string).get('am')).toBe('1999.50')
    expect(paramsOf(buildUpiLink({ amount: 0.99, reference: 'X' }, CONFIG) as string).get('am')).toBe('0.99')
  })

  /** The one that actually loses money. */
  it('strips characters that can truncate the URL in loose UPI apps', () => {
    const link = buildUpiLink(
      { amount: 100, reference: 'EXC-1', note: 'Repair & parts = ₹100 #urgent' },
      { vpa: 'a@ybl', payeeName: 'Tom & Jerry Computers' }
    ) as string

    // No raw ampersand or equals survives into a value.
    const query = link.slice(link.indexOf('?') + 1)
    const decodedValues = paramsOf(link)
    expect(decodedValues.get('pn')).toBe('Tom Jerry Computers')
    expect(decodedValues.get('tn')).not.toContain('&')
    expect(decodedValues.get('tn')).not.toContain('=')
    // The amount must still be present and correct — this is what a truncating
    // app would have silently dropped.
    expect(decodedValues.get('am')).toBe('100.00')
    // Spaces are percent-encoded rather than left raw.
    expect(query).not.toContain(' ')
  })

  it('keeps the note within the length UPI apps accept', () => {
    const link = buildUpiLink(
      { amount: 100, reference: 'EXC-1', note: 'x'.repeat(200) },
      CONFIG
    ) as string
    expect((paramsOf(link).get('tn') ?? '').length).toBeLessThanOrEqual(50)
  })

  it('returns null rather than a broken link when collection is not configured', () => {
    expect(buildUpiLink({ amount: 100, reference: 'EXC-1' }, null)).toBeNull()
  })

  it('refuses a zero, negative or non-finite amount', () => {
    expect(buildUpiLink({ amount: 0, reference: 'X' }, CONFIG)).toBeNull()
    expect(buildUpiLink({ amount: -50, reference: 'X' }, CONFIG)).toBeNull()
    expect(buildUpiLink({ amount: Number.NaN, reference: 'X' }, CONFIG)).toBeNull()
    expect(buildUpiLink({ amount: Number.POSITIVE_INFINITY, reference: 'X' }, CONFIG)).toBeNull()
  })

  it('defaults the note to the invoice when none is given', () => {
    const link = buildUpiLink({ amount: 100, reference: 'EXC-2026-0007' }, CONFIG) as string
    expect(paramsOf(link).get('tn')).toBe('Invoice EXC-2026-0007')
  })
})

describe('upiButtonLabel', () => {
  it('matches Indian grouping, so the button agrees with the link', () => {
    expect(upiButtonLabel(2500)).toBe('Pay ₹2,500.00')
    expect(upiButtonLabel(125000)).toBe('Pay ₹1,25,000.00')
    expect(upiButtonLabel(1999.5)).toBe('Pay ₹1,999.50')
  })
})
