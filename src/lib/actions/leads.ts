'use server'

import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ActionResult } from '@/types'

/**
 * Public lead capture from the estimator and enquiry forms.
 *
 * Deliberately fail-soft: WhatsApp is the primary conversion path for this
 * business, so a database problem must never block the customer from reaching
 * the shop. Losing a CRM row is survivable; losing the customer is not.
 *
 * But fail-soft is only honest if the caller is told. `captured: false` means
 * the enquiry was NOT stored, and the form must then stop promising a callback
 * nobody will make — it has to push the visitor to WhatsApp instead, which is
 * the channel that still works. Returning `success: true` and letting the UI
 * show "we have your enquiry" is the worst of both worlds: the visitor waits for
 * a call and the owner never learns there was one to make.
 *
 * Uses the admin client because this is called by anonymous visitors who have no
 * session, and the `leads` RLS policies intentionally grant no anonymous insert.
 * All input is validated below before it reaches the database.
 */

const leadSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^(\+?91)?[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'),
  full_name: z.string().trim().max(100).optional().or(z.literal('')),
  device_type: z.string().trim().max(40).optional().or(z.literal('')),
  brand: z.string().trim().max(60).optional().or(z.literal('')),
  service_interest: z.string().trim().max(120).optional().or(z.literal('')),
  issue_summary: z.string().trim().max(1000).optional().or(z.literal('')),
  locality: z.string().trim().max(120).optional().or(z.literal('')),
  estimated_value: z.coerce.number().min(0).max(10_000_000).optional(),
  source: z.string().trim().max(60).default('website_estimator'),
})

export type LeadInput = z.input<typeof leadSchema>

/** Normalise to bare 10-digit form so duplicates collapse in the CRM. */
function normalisePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  return digits.length > 10 ? digits.slice(-10) : digits
}

function emptyToNull(value: string | undefined): string | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

export async function captureLead(
  input: LeadInput
): Promise<ActionResult<{ captured: boolean; leadId: string | null }>> {
  const parsed = leadSchema.safeParse(input)

  if (!parsed.success) {
    const message =
      parsed.error.issues[0]?.message ?? 'Please check the details entered.'
    return { success: false, error: message }
  }

  const data = parsed.data

  try {
    const admin = createAdminClient()

    // `.select('id')` so the agent can link the conversation it came from to the
    // lead row, which is what lets the owner read the chat behind an enquiry.
    const { data: inserted, error } = await admin.from('leads').insert({
      phone: normalisePhone(data.phone),
      full_name: emptyToNull(data.full_name),
      device_type: emptyToNull(data.device_type),
      brand: emptyToNull(data.brand),
      service_interest: emptyToNull(data.service_interest),
      issue_summary: emptyToNull(data.issue_summary),
      locality: emptyToNull(data.locality),
      estimated_value: data.estimated_value ?? null,
      source: data.source,
      channel: 'whatsapp',
      status: 'new',
    })
      .select('id')
      .maybeSingle()

    if (error) {
      // A missing table used to be the expected case, because `leads` was only
      // created by SETUP_PART_B.sql which the run order says not to run. That is
      // fixed by migration 00013, so any failure here is now a real fault worth
      // investigating rather than an expected setup gap.
      const missingTable = error.code === '42P01'
      console.error(
        missingTable
          ? '[captureLead] LEAD LOST — `leads` table does not exist. Run migration 20240101000013_leads_baseline.sql.'
          : `[captureLead] LEAD LOST — insert failed: ${error.message} (code ${error.code ?? 'unknown'})`
      )
      return { success: true, data: { captured: false, leadId: null } }
    }

    return { success: true, data: { captured: true, leadId: inserted?.id ?? null } }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown lead capture error'
    console.error(`[captureLead] LEAD LOST — unexpected error: ${message}`)
    return { success: true, data: { captured: false, leadId: null } }
  }
}
