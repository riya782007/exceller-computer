'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ActionResult } from '@/types'

const UNDEFINED_TABLE = '42P01'
const UNDEFINED_FUNCTION = '42883'

function needsMigration(code: string | undefined): boolean {
  return code === UNDEFINED_TABLE || code === UNDEFINED_FUNCTION || code === '42703'
}

const pingSchema = z.object({
  jobId: z.string().uuid('Invalid job.'),
  latitude: z.number().gte(-90).lte(90),
  longitude: z.number().gte(-180).lte(180),
  accuracyMetres: z.number().int().nonnegative().nullable(),
})

export async function pingJobLocation(input: z.infer<typeof pingSchema>): Promise<ActionResult<{ sharingUntil: string }>> {
  try {
    const actor = await requireRole('admin', 'technician')
    const parsed = pingSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid location.' }
    }

    const denied = await assertCanShare(parsed.data.jobId, actor)
    if (denied) return { success: false, error: denied }

    const { data, error } = await createAdminClient().rpc('ping_job_location', {
      p_job_id: parsed.data.jobId,
      p_latitude: parsed.data.latitude,
      p_longitude: parsed.data.longitude,
      p_accuracy_metres: parsed.data.accuracyMetres,
      p_recorded_by: actor.userId,
    })

    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Live location is not installed yet. Run migration 00024.' }
      }
      console.error('[pingJobLocation] rpc failed:', error.message)
      return { success: false, error: 'Could not share this location.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      const code = typeof record.error === 'string' ? record.error : ''
      if (code === 'job_closed') {
        return { success: false, error: 'This job is closed, so location sharing is off.' }
      }
      return { success: false, error: 'Could not share this location.' }
    }

    revalidatePath(`/admin/jobs/${parsed.data.jobId}`)
    return {
      success: true,
      data: { sharingUntil: String(record.sharing_until ?? '') },
    }
  } catch {
    return { success: false, error: 'You are not authorised to share a location on this job.' }
  }
}

export async function stopJobLocationShare(jobId: string): Promise<ActionResult<undefined>> {
  try {
    const actor = await requireRole('admin', 'technician')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const denied = await assertCanShare(jobId, actor)
    if (denied) return { success: false, error: denied }

    const { error } = await createAdminClient().rpc('stop_job_location_share', { p_job_id: jobId })
    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Live location is not installed yet. Run migration 00024.' }
      }
      console.error('[stopJobLocationShare] rpc failed:', error.message)
      return { success: false, error: 'Could not stop sharing.' }
    }

    revalidatePath(`/admin/jobs/${jobId}`)
    return { success: true, data: undefined }
  } catch {
    return { success: false, error: 'You are not authorised to stop sharing on this job.' }
  }
}

export interface StaffLiveLocation {
  sharing: boolean
  sharingUntil: string | null
  lastPing: {
    latitude: number
    longitude: number
    accuracyMetres: number | null
    recordedAt: string
  } | null
  needsMigration?: boolean
}

async function assertCanShare(jobId: string, actor: { role: string; userId: string | null }): Promise<string | null> {
  if (actor.role !== 'technician' || !actor.userId) return null
  const { data: job, error } = await createAdminClient()
    .from('repair_jobs')
    .select('technician_id')
    .eq('id', jobId)
    .maybeSingle()
  if (error) {
    console.error('[live-location] assignment read failed:', error.message)
    return 'Could not confirm this job is assigned to you.'
  }
  if (!job || job.technician_id !== actor.userId) {
    return 'You can only share location on a job assigned to you.'
  }
  return null
}

export async function getStaffLiveLocation(jobId: string): Promise<ActionResult<StaffLiveLocation>> {
  try {
    const actor = await requireRole('admin', 'technician')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const denied = await assertCanShare(jobId, actor)
    if (denied) return { success: false, error: denied }

    const supabase = createAdminClient()
    const [{ data: job, error: jobError }, { data: ping, error: pingError }] = await Promise.all([
      supabase.from('repair_jobs').select('location_share_until').eq('id', jobId).maybeSingle(),
      supabase
        .from('job_location_pings')
        .select('latitude, longitude, accuracy_metres, created_at')
        .eq('job_id', jobId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])

    if ((jobError && needsMigration(jobError.code)) || (pingError && needsMigration(pingError.code))) {
      return {
        success: true,
        data: { sharing: false, sharingUntil: null, lastPing: null, needsMigration: true },
      }
    }

    if (jobError) {
      console.error('[getStaffLiveLocation] job read failed:', jobError.message)
      return { success: false, error: 'Could not read location sharing.' }
    }

    const sharingUntil = job?.location_share_until ?? null
    const lastPing = ping
      ? {
          latitude: Number(ping.latitude),
          longitude: Number(ping.longitude),
          accuracyMetres: ping.accuracy_metres,
          recordedAt: ping.created_at,
        }
      : null
    const sharing = Boolean(sharingUntil && Date.parse(sharingUntil) > Date.now() && lastPing)

    return {
      success: true,
      data: { sharing, sharingUntil, lastPing },
    }
  } catch {
    return { success: false, error: 'You are not authorised to read this location.' }
  }
}
