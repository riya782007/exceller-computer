'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ActionResult } from '@/types'

/**
 * Fitting parts to a repair job.
 *
 * `allocate_part_to_job()` has existed since migration 00004 and nothing ever
 * called it, so stock never moved when a part was used. The inventory count was
 * fiction after the first repair, and job cost lived in a free-text notes field.
 *
 * The database does the work — it locks the inventory row, checks availability and
 * deducts in one transaction — so these actions are deliberately thin. Two
 * technicians claiming the last screen at the same moment is resolved there, not
 * here.
 */

const allocateSchema = z.object({
  jobId: z.string().uuid('Invalid job.'),
  itemId: z.string().uuid('Choose a part from stock.'),
  quantity: z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? value : Number(value.trim())))
    .refine((value) => Number.isInteger(value) && value > 0, 'Enter a whole quantity of at least 1.')
    .refine((value) => value <= 500, 'That quantity looks wrong. Check it before fitting.'),
})

export type AllocatePartInput = z.input<typeof allocateSchema>

export interface AllocationResult {
  allocationId: string
}

/**
 * Records a part as fitted and takes it out of stock.
 *
 * The database's own error messages are surfaced verbatim. "Insufficient stock.
 * Available: 2, Requested: 3" tells a technician exactly what to do next, which is
 * more than any generic wording would, and these messages are written for staff
 * rather than customers so they are safe to show.
 */
export async function allocatePart(input: AllocatePartInput): Promise<ActionResult<AllocationResult>> {
  try {
    const actor = await requireRole('admin', 'technician')
    const parsed = allocateSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the part and quantity.' }
    }
    const data = parsed.data

    const { data: allocationId, error } = await createAdminClient().rpc('allocate_part_to_job', {
      p_job_id: data.jobId,
      p_item_id: data.itemId,
      p_quantity: data.quantity,
      // Null for the owner's access-code session, which has no profiles row.
      // Migration 00011 made this column nullable for exactly that reason.
      p_allocated_by: actor.userId,
    })

    if (error) {
      return { success: false, error: error.message || 'Could not fit that part.' }
    }
    if (typeof allocationId !== 'string') {
      return { success: false, error: 'The part was not recorded. Please try again.' }
    }

    revalidatePath(`/admin/jobs/${data.jobId}`)
    // Stock changed, so every screen showing a quantity is now stale — including
    // the dashboard's low-stock warning.
    revalidatePath('/admin/inventory')
    revalidatePath(`/admin/inventory/${data.itemId}`)
    revalidatePath('/admin/dashboard')

    return { success: true, data: { allocationId } }
  } catch {
    return { success: false, error: 'You are not authorised to fit parts.' }
  }
}

/* -------------------------------------------------------------------- returns */

const returnSchema = z.object({
  allocationId: z.string().uuid('Invalid allocation.'),
  jobId: z.string().uuid('Invalid job.'),
  itemId: z.string().uuid('Invalid part.'),
})

const RETURN_ERRORS: Record<string, string> = {
  not_found: 'That allocation no longer exists. Reload the page.',
  job_delivered:
    'The device has already been handed over, so its parts are the record of what was fitted. Returning stock now would count a part that is physically inside the customer’s machine.',
}

/** Undoes an allocation and puts the stock back. */
export async function returnPart(input: {
  allocationId: string
  jobId: string
  itemId: string
}): Promise<ActionResult<undefined>> {
  try {
    await requireRole('admin', 'technician')
    const parsed = returnSchema.safeParse(input)
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message }

    const { data: result, error } = await createAdminClient().rpc('return_part_from_job', {
      p_allocation_id: parsed.data.allocationId,
    })

    if (error) {
      console.error('[returnPart] rpc failed:', error.message)
      return { success: false, error: 'Could not return that part to stock.' }
    }

    const record = typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : null
    if (record?.ok !== true) {
      const code = typeof record?.error === 'string' ? record.error : ''
      return { success: false, error: RETURN_ERRORS[code] ?? 'Could not return that part to stock.' }
    }

    revalidatePath(`/admin/jobs/${parsed.data.jobId}`)
    revalidatePath('/admin/inventory')
    revalidatePath(`/admin/inventory/${parsed.data.itemId}`)
    revalidatePath('/admin/dashboard')

    return { success: true, data: undefined }
  } catch {
    return { success: false, error: 'You are not authorised to return parts.' }
  }
}

/* ------------------------------------------------------- parts for an invoice */

export interface InvoicePartLine {
  description: string
  quantity: number
  unitPrice: number
  hsnSac: string
}

/**
 * The fitted parts of a job, shaped as invoice line items.
 *
 * Retyping these by hand is where a wrong price or a forgotten part comes from, and
 * the customer only notices the ones in their favour. Prices come from
 * `unit_price` as captured when the part was fitted — not today's selling price —
 * so an invoice raised next week still bills what was quoted.
 */
export async function getJobPartsForInvoice(jobId: string): Promise<ActionResult<InvoicePartLine[]>> {
  try {
    await requireRole('admin')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const { data, error } = await createAdminClient()
      .from('job_parts_allocated')
      .select('quantity, unit_price, item:inventory_items!job_parts_allocated_item_id_fkey(name, sku, hsn_sac)')
      .eq('job_id', jobId)
      .order('allocated_at', { ascending: true })

    if (error) {
      console.error('[getJobPartsForInvoice] failed:', error.message)
      return { success: false, error: 'Could not read the parts fitted to that job.' }
    }

    const lines: InvoicePartLine[] = (data ?? []).map((row) => {
      const item = row.item as { name?: string; sku?: string; hsn_sac?: string | null } | null
      return {
        // The SKU goes in the description because a customer querying an invoice
        // six months later needs it to be identifiable, and "Screen" is not.
        description: [item?.name, item?.sku ? `(${item.sku})` : null].filter(Boolean).join(' ') || 'Part',
        quantity: row.quantity,
        unitPrice: row.unit_price,
        hsnSac: item?.hsn_sac ?? '',
      }
    })

    return { success: true, data: lines }
  } catch {
    return { success: false, error: 'You are not authorised to read job parts.' }
  }
}
