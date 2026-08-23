'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ActionResult } from '@/types'

/**
 * Customer records.
 *
 * These go through `upsert_customer()` rather than a plain insert, because the
 * duplicate it prevents is expensive: two profiles sharing a phone number used to
 * make `convert_booking_to_job()` refuse with 'ambiguous_customer' permanently,
 * and the only fix was editing the database. The function serialises on the phone
 * number so two people adding the same walk-in at the same moment cannot both
 * create a record.
 *
 * Until migration 00016, customers could not exist at all: `profiles.id`
 * referenced `auth.users`, so a record required a Supabase login that no walk-in
 * repair customer will ever have.
 */

/** Canonical bare 10 digits, matching `canonical_mobile()` and every other table. */
function canonicalMobile(raw: string): string {
  return raw.replace(/\D/g, '').slice(-10)
}

const customerSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter the customer’s name.').max(100),
  phone: z.string().trim().min(10, 'Enter a 10-digit mobile number.').max(20),
  email: z.string().trim().email('Enter a valid email or leave it blank.').max(200).optional().or(z.literal('')),
  address: z.string().trim().max(300).optional().or(z.literal('')),
})

export type CustomerInput = z.input<typeof customerSchema>

const RPC_ERRORS: Record<string, string> = {
  invalid_phone: 'That is not a valid 10-digit Indian mobile number.',
  invalid_name: 'Enter the customer’s name.',
}

export interface CustomerResult {
  id: string
  /** False when an existing customer with that number was reused. */
  created: boolean
}

export async function createCustomer(input: CustomerInput): Promise<ActionResult<CustomerResult>> {
  try {
    await requireRole('admin')
    const parsed = customerSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the details and try again.' }
    }
    const data = parsed.data

    const phone = canonicalMobile(data.phone)
    if (!/^[6-9]\d{9}$/.test(phone)) {
      return { success: false, error: 'That is not a valid 10-digit Indian mobile number.' }
    }

    const { data: result, error } = await createAdminClient().rpc('upsert_customer', {
      p_full_name: data.fullName,
      p_phone: phone,
      p_email: data.email || null,
      p_address: data.address || null,
    })

    if (error) {
      console.error('[createCustomer] rpc failed:', error.message)
      return { success: false, error: 'Could not save the customer. Please try again.' }
    }

    const payload = (result ?? {}) as { ok?: boolean; id?: string; created?: boolean; error?: string }
    if (!payload.ok || !payload.id) {
      const code = payload.error ?? ''
      return { success: false, error: RPC_ERRORS[code] ?? 'Could not save the customer.' }
    }

    revalidatePath('/admin/customers')
    // The job and invoice forms read this list, so a new customer must appear
    // there without the owner having to work out that a reload is needed.
    revalidatePath('/admin/jobs/new')
    revalidatePath('/admin/invoices/new')

    return { success: true, data: { id: payload.id, created: payload.created === true } }
  } catch {
    return { success: false, error: 'You are not authorised to manage customers.' }
  }
}

/* ------------------------------------------------------------------- updating */

const updateSchema = customerSchema.extend({
  customerId: z.string().uuid('Invalid customer.'),
  isActive: z.boolean().default(true),
})

export type CustomerUpdateInput = z.input<typeof updateSchema>

/**
 * Corrects a customer's details.
 *
 * A direct update rather than the upsert, because this is deliberately editing one
 * known record — and unlike the upsert it *does* overwrite, since the whole point
 * is fixing a name or a mistyped number.
 *
 * The phone is not allowed to collide with a different customer: silently merging
 * two people because someone corrected a digit would attach one customer's repair
 * history to another.
 */
export async function updateCustomer(input: CustomerUpdateInput): Promise<ActionResult<undefined>> {
  try {
    await requireRole('admin')
    const parsed = updateSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the details and try again.' }
    }
    const data = parsed.data

    const phone = canonicalMobile(data.phone)
    if (!/^[6-9]\d{9}$/.test(phone)) {
      return { success: false, error: 'That is not a valid 10-digit Indian mobile number.' }
    }

    const admin = createAdminClient()

    const { data: clash } = await admin
      .from('profiles')
      .select('id, full_name')
      .eq('role', 'customer')
      .eq('phone', phone)
      .neq('id', data.customerId)
      .limit(1)
      .maybeSingle()

    if (clash) {
      return {
        success: false,
        error: `${phone} already belongs to ${clash.full_name}. Two customers cannot share a number — check which record is correct.`,
      }
    }

    const { data: updated, error } = await admin
      .from('profiles')
      .update({
        full_name: data.fullName,
        phone,
        email: data.email || null,
        address: data.address || null,
        is_active: data.isActive,
      })
      .eq('id', data.customerId)
      .eq('role', 'customer')
      .select('id')

    if (error) {
      console.error('[updateCustomer] failed:', error.message)
      return { success: false, error: 'Could not save the changes.' }
    }
    // Row count checked: a filter that matched nothing would otherwise report
    // success while changing nothing.
    if (!updated || updated.length === 0) {
      return { success: false, error: 'That customer no longer exists. Reload the page.' }
    }

    revalidatePath('/admin/customers')
    revalidatePath(`/admin/customers/${data.customerId}`)
    return { success: true, data: undefined }
  } catch {
    return { success: false, error: 'You are not authorised to manage customers.' }
  }
}
