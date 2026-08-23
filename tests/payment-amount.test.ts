import { describe, expect, it } from 'vitest'
import { z } from 'zod'

/**
 * The amount field's parsing rule, mirrored from `recordInvoicePayment`.
 *
 * Duplicated here rather than exported from the action, because that module is
 * `'use server'` — importing it into a test drags in the Supabase admin client and
 * the auth stack for the sake of one schema. The rule is small enough that a copy
 * with a test is better than plumbing the real one out.
 *
 * What it guards: someone types the amount the way they say it — 2,500 — and
 * `Number('2,500')` is NaN. Rejecting that with "expected number, received nan"
 * while the owner is standing at a counter with a customer is the kind of small
 * failure that makes people stop using a feature.
 */
const amountSchema = z
  .union([z.string(), z.number()])
  .transform((value) =>
    typeof value === 'number' ? value : Number(value.trim().replace(/,/g, '').replace(/^₹\s*/, ''))
  )
  .refine((value) => Number.isFinite(value) && value > 0, 'Enter an amount greater than zero.')
  .refine((value) => value <= 10_000_000, 'That amount looks wrong. Check it before recording.')

function parse(value: string | number) {
  return amountSchema.safeParse(value)
}

describe('payment amount parsing', () => {
  it('accepts plain numbers and numeric strings', () => {
    expect(parse(2500).success && parse(2500).data).toBe(2500)
    expect(parse('2500').success && parse('2500').data).toBe(2500)
    expect(parse('1999.50').success && parse('1999.50').data).toBe(1999.5)
  })

  it('accepts the grouped form people actually type', () => {
    const grouped = parse('2,500')
    expect(grouped.success).toBe(true)
    expect(grouped.success && grouped.data).toBe(2500)

    const lakh = parse('1,25,000.50')
    expect(lakh.success && lakh.data).toBe(125000.5)
  })

  it('tolerates a rupee sign and stray whitespace', () => {
    expect(parse('₹2500').success && parse('₹2500').data).toBe(2500)
    expect(parse('  2500  ').success && parse('  2500  ').data).toBe(2500)
  })

  it('rejects nothing, zero and negatives with a usable message', () => {
    for (const value of ['', '   ', '0', '-100']) {
      const result = parse(value)
      expect(result.success, value).toBe(false)
      if (!result.success) {
        expect(result.error.issues[0].message).toBe('Enter an amount greater than zero.')
      }
    }
  })

  it('rejects text rather than reporting a NaN', () => {
    const result = parse('abcd')
    expect(result.success).toBe(false)
    if (!result.success) {
      // Not "expected number, received nan" — that tells the owner nothing.
      expect(result.error.issues[0].message).toBe('Enter an amount greater than zero.')
    }
  })

  it('rejects an implausibly large amount, which is almost always a typo', () => {
    const result = parse('250000000')
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0].message).toMatch(/looks wrong/)
    }
  })
})
