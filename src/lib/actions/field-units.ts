'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/auth/require-role'
import { createAdminClient } from '@/lib/supabase/admin'
import { SKILL_VALUES } from '@/lib/catalog/skills'
import type { ActionResult, ServiceMode } from '@/types'
import type { GeoSourceValue } from '@/types/database'

/**
 * Field units — the people and partner shops a job can be sent to.
 *
 * A unit is a `profiles` row with `role = 'technician'` and a `unit_kind`. See migration
 * 00020 for why this extends `profiles` rather than introducing a parallel table: a
 * second assignment column on `repair_jobs` would be two columns that must never
 * disagree, and they eventually would.
 */

/** Postgres: relation or function does not exist. Migration 00020 has not been run. */
const UNDEFINED_TABLE = '42P01'
const UNDEFINED_FUNCTION = '42883'

function needsMigration(code: string | undefined): boolean {
  return code === UNDEFINED_TABLE || code === UNDEFINED_FUNCTION
}

export type UnitKind = 'in_house' | 'partner'

export interface FieldUnit {
  id: string
  fullName: string
  kind: UnitKind
  phone: string | null
  email: string | null
  basePincode: string | null
  baseLatitude: number | null
  baseLongitude: number | null
  serviceRadiusKm: number
  skills: string[]
  handlesOnSite: boolean
  handlesPickup: boolean
  commissionPercent: number | null
  maxOpenJobs: number
  onDuty: boolean
  isActive: boolean
  openJobs: number
  jobsDelivered: number
  /** Straight-line km from the workshop. Null when no base is recorded. */
  distanceFromShopKm: number | null
}

export interface FieldUnitRoster {
  units: FieldUnit[]
  needsMigration?: boolean
}

/* --------------------------------------------------------------- the roster */

export async function getFieldUnitRoster(): Promise<ActionResult<FieldUnitRoster>> {
  try {
    await requireRole('admin')

    const { data, error } = await createAdminClient().rpc('field_unit_roster')

    if (error) {
      if (needsMigration(error.code)) {
        return { success: true, data: { units: [], needsMigration: true } }
      }
      console.error('[getFieldUnitRoster] rpc failed:', error.message)
      return { success: false, error: 'Could not load your team.' }
    }

    return {
      success: true,
      data: {
        units: (data ?? []).map((row) => ({
          id: row.unit_id,
          fullName: row.full_name,
          kind: (row.unit_kind === 'partner' ? 'partner' : 'in_house') as UnitKind,
          phone: row.phone,
          email: row.email,
          basePincode: row.base_pincode,
          baseLatitude: row.base_latitude,
          baseLongitude: row.base_longitude,
          serviceRadiusKm: Number(row.service_radius_km),
          skills: row.skills ?? [],
          handlesOnSite: row.handles_on_site,
          handlesPickup: row.handles_pickup,
          commissionPercent: row.commission_percent,
          maxOpenJobs: row.max_open_jobs,
          onDuty: row.on_duty,
          isActive: row.is_active,
          openJobs: Number(row.open_jobs),
          jobsDelivered: Number(row.jobs_delivered),
          distanceFromShopKm: row.distance_from_shop_km,
        })),
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to view the team.' }
  }
}

/* ------------------------------------------------------- creating & editing */

/**
 * Ten bare digits, matching `canonical_mobile()` in migration 00012.
 *
 * Stored the same way everywhere so that a unit's number can be matched against a
 * customer's or a lead's without one of them carrying a `+91` the other does not.
 */
const phoneSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/\D/g, '').slice(-10))
  .refine((value) => /^[6-9][0-9]{9}$/.test(value), 'Enter a valid 10-digit Indian mobile number.')

/**
 * A number that may arrive as a string.
 *
 * `z.coerce.number()` types its *input* as `number`, which is wrong for a form: an
 * `<input>` always hands over a string. This mirrors the union-and-transform pattern
 * already used in `job-parts.ts` so the shape a form can actually produce is the shape
 * the schema accepts.
 */
function numericField(min: number, max: number, minMessage: string, maxMessage: string) {
  return z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? value : Number(String(value).trim())))
    .refine((value) => Number.isFinite(value), 'Enter a number.')
    .refine((value) => value >= min, minMessage)
    .refine((value) => value <= max, maxMessage)
}

const unitSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Enter a name.').max(100),
    kind: z.enum(['in_house', 'partner']),
    phone: phoneSchema,
    email: z.string().trim().email('Enter a valid email or leave it blank.').max(200).optional().or(z.literal('')),

    basePincode: z
      .string()
      .trim()
      .regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit pincode.')
      .optional()
      .or(z.literal('')),

    serviceRadiusKm: numericField(
      0.5,
      200,
      'A radius of less than half a kilometre is not useful.',
      'That radius is larger than Delhi.'
    ),

    skills: z.array(z.string()).max(20).default([]),
    handlesOnSite: z.boolean().default(true),
    handlesPickup: z.boolean().default(true),

    maxOpenJobs: numericField(1, 100, 'At least one job.', 'That is not a realistic workload.').refine(
      (value) => Number.isInteger(value),
      'Enter a whole number of jobs.'
    ),

    commissionPercent: z
      .union([z.string(), z.number()])
      .nullable()
      .optional()
      // An empty field means "no commission", not "zero commission" — a partner on 0%
      // and a partner nobody has agreed terms with are different situations.
      .transform((value) => {
        if (value === null || value === undefined || value === '') return null
        const parsed = typeof value === 'number' ? value : Number(String(value).trim())
        return Number.isFinite(parsed) ? parsed : null
      })
      .refine((value) => value === null || (value >= 0 && value <= 100), 'Commission must be between 0 and 100 percent.'),

    isActive: z.boolean().default(true),
  })
  /*
   * Mirrors the database CHECK. Validating here as well means the owner gets a sentence
   * explaining the rule instead of a Postgres constraint name.
   */
  .refine((data) => data.kind === 'partner' || data.commissionPercent === null, {
    message: 'Commission only applies to a partner shop. Clear it for an in-house technician.',
    path: ['commissionPercent'],
  })
  .refine((data) => data.handlesOnSite || data.handlesPickup, {
    message: 'A unit that does neither on-site nor pickup work can never be dispatched.',
    path: ['handlesOnSite'],
  })

export type FieldUnitInput = z.input<typeof unitSchema>

/**
 * Resolves a base pincode to coordinates so the unit can be matched by distance.
 *
 * Uses the serviced-area centroids from migration 00019. A unit based outside every
 * serviced pincode gets no coordinates, which `nearest_field_units` reports as "no base
 * location set" and ranks last — visible and fixable, rather than a confident distance
 * measured from a place nobody works from.
 */
async function resolveBase(pincode: string): Promise<{ latitude: number | null; longitude: number | null }> {
  if (!pincode) return { latitude: null, longitude: null }

  const { data } = await createAdminClient()
    .from('service_pincodes')
    .select('latitude, longitude')
    .eq('pincode', pincode)
    .maybeSingle()

  return { latitude: data?.latitude ?? null, longitude: data?.longitude ?? null }
}

function unknownSkills(skills: string[]): string[] {
  return skills.filter((skill) => !SKILL_VALUES.includes(skill))
}

export async function createFieldUnit(input: FieldUnitInput): Promise<ActionResult<{ id: string }>> {
  try {
    await requireRole('admin')
    const parsed = unitSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the details and try again.' }
    }
    const data = parsed.data

    const stray = unknownSkills(data.skills)
    if (stray.length > 0) {
      return { success: false, error: `Unrecognised skill: ${stray[0]}.` }
    }

    const base = await resolveBase(data.basePincode || '')

    const { data: created, error } = await createAdminClient()
      .from('profiles')
      .insert({
        full_name: data.fullName,
        // Field units are technicians as far as every existing assignment path and RLS
        // policy is concerned. `unit_kind` is what separates a partner from staff.
        role: 'technician',
        phone: data.phone,
        email: data.email || null,
        unit_kind: data.kind,
        base_pincode: data.basePincode || null,
        base_latitude: base.latitude,
        base_longitude: base.longitude,
        service_radius_km: data.serviceRadiusKm,
        skills: data.skills,
        handles_on_site: data.handlesOnSite,
        handles_pickup: data.handlesPickup,
        max_open_jobs: data.maxOpenJobs,
        commission_percent: data.kind === 'partner' ? (data.commissionPercent ?? null) : null,
        is_active: data.isActive,
      })
      .select('id')
      .single()

    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Field units are not installed yet. Run migration 00020.' }
      }
      console.error('[createFieldUnit] insert failed:', error.message)
      return { success: false, error: 'Could not add them. Please try again.' }
    }

    revalidatePath('/admin/technicians')
    revalidatePath('/admin/dashboard')
    return { success: true, data: { id: created.id } }
  } catch {
    return { success: false, error: 'You are not authorised to manage the team.' }
  }
}

export async function updateFieldUnit(
  unitId: string,
  input: FieldUnitInput
): Promise<ActionResult<{ id: string }>> {
  try {
    await requireRole('admin')
    if (!z.string().uuid().safeParse(unitId).success) {
      return { success: false, error: 'Invalid unit.' }
    }

    const parsed = unitSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? 'Check the details and try again.' }
    }
    const data = parsed.data

    const stray = unknownSkills(data.skills)
    if (stray.length > 0) {
      return { success: false, error: `Unrecognised skill: ${stray[0]}.` }
    }

    const base = await resolveBase(data.basePincode || '')

    const { error } = await createAdminClient()
      .from('profiles')
      .update({
        full_name: data.fullName,
        phone: data.phone,
        email: data.email || null,
        unit_kind: data.kind,
        base_pincode: data.basePincode || null,
        base_latitude: base.latitude,
        base_longitude: base.longitude,
        service_radius_km: data.serviceRadiusKm,
        skills: data.skills,
        handles_on_site: data.handlesOnSite,
        handles_pickup: data.handlesPickup,
        max_open_jobs: data.maxOpenJobs,
        // Cleared when converting a partner back to in-house, so nobody on the payroll
        // silently carries a commission rate somebody later pays out.
        commission_percent: data.kind === 'partner' ? (data.commissionPercent ?? null) : null,
        is_active: data.isActive,
      })
      .eq('id', unitId)
      .not('unit_kind', 'is', null)

    if (error) {
      console.error('[updateFieldUnit] update failed:', error.message)
      return { success: false, error: 'Could not save those changes.' }
    }

    revalidatePath('/admin/technicians')
    revalidatePath(`/admin/technicians/${unitId}`)
    return { success: true, data: { id: unitId } }
  } catch {
    return { success: false, error: 'You are not authorised to manage the team.' }
  }
}

/* ------------------------------------------------------------------- duty */

const DUTY_ERRORS: Record<string, string> = {
  unit_not_found: 'That team member no longer exists. Reload the page.',
}

export interface DutyResult {
  unitName: string
  onDuty: boolean
  /** Jobs still assigned to them. Going off duty does not unassign anything. */
  openJobs: number
}

export async function setUnitDuty(input: { unitId: string; onDuty: boolean }): Promise<ActionResult<DutyResult>> {
  try {
    await requireRole('admin')
    if (!z.string().uuid().safeParse(input.unitId).success) {
      return { success: false, error: 'Invalid unit.' }
    }

    const { data, error } = await createAdminClient().rpc('set_unit_duty', {
      p_unit_id: input.unitId,
      p_on_duty: input.onDuty,
    })

    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Field units are not installed yet. Run migration 00020.' }
      }
      console.error('[setUnitDuty] rpc failed:', error.message)
      return { success: false, error: 'Could not change their availability.' }
    }

    const record = (data ?? {}) as Record<string, unknown>
    if (record.ok !== true) {
      const code = typeof record.error === 'string' ? record.error : ''
      return { success: false, error: DUTY_ERRORS[code] ?? 'Could not change their availability.' }
    }

    revalidatePath('/admin/technicians')
    revalidatePath(`/admin/technicians/${input.unitId}`)

    return {
      success: true,
      data: {
        unitName: typeof record.unit_name === 'string' ? record.unit_name : 'They',
        onDuty: record.on_duty === true,
        openJobs: Number(record.open_jobs ?? 0),
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to manage the team.' }
  }
}

/* -------------------------------------------------------- nearest matching */

export interface UnitMatch {
  unitId: string
  fullName: string
  kind: UnitKind
  phone: string | null
  basePincode: string | null
  commissionPercent: number | null
  skills: string[]
  distanceKm: number | null
  serviceRadiusKm: number
  openJobs: number
  maxOpenJobs: number
  onDuty: boolean
  hasBase: boolean
  /** Null when it could not be tested, which is not the same as false. */
  withinRadius: boolean | null
  handlesMode: boolean
  hasSkill: boolean
  hasCapacity: boolean
  eligible: boolean
  /** The single most useful reason this unit is not suitable. Null when it is. */
  blocker: string | null
}

export interface JobLocation {
  latitude: number | null
  longitude: number | null
  address: string | null
  pincode: string | null
  geoSource: GeoSourceValue | null
  distanceKm: number | null
  mode: ServiceMode | null
}

export interface MatchResult {
  matches: UnitMatch[]
  location: JobLocation | null
  needsMigration?: boolean
}

/**
 * Who could take this job, best first.
 *
 * Returns unsuitable units too, each with the reason. A list filtered down to perfect
 * matches would be empty on a busy Saturday while three technicians sat two kilometres
 * away slightly over their soft job cap — and "nobody available" is a worse answer than
 * "these three, here is the compromise".
 */
export async function getUnitMatchesForJob(jobId: string, skill?: string | null): Promise<ActionResult<MatchResult>> {
  try {
    await requireRole('admin')
    if (!z.string().uuid().safeParse(jobId).success) {
      return { success: false, error: 'Invalid job.' }
    }

    const supabase = createAdminClient()

    const { data: job, error: jobError } = await supabase
      .from('repair_jobs')
      .select('service_latitude, service_longitude, service_address, service_pincode, service_geo_source, service_mode, distance_km')
      .eq('id', jobId)
      .maybeSingle()

    if (jobError) {
      if (needsMigration(jobError.code)) {
        return { success: true, data: { matches: [], location: null, needsMigration: true } }
      }
      console.error('[getUnitMatchesForJob] job read failed:', jobError.message)
      return { success: false, error: 'Could not read that job.' }
    }
    if (!job) return { success: false, error: 'That job no longer exists.' }

    const location: JobLocation = {
      latitude: job.service_latitude,
      longitude: job.service_longitude,
      address: job.service_address,
      pincode: job.service_pincode,
      geoSource: job.service_geo_source,
      distanceKm: job.distance_km,
      mode: job.service_mode,
    }

    const { data, error } = await supabase.rpc('nearest_field_units', {
      p_latitude: job.service_latitude,
      p_longitude: job.service_longitude,
      p_mode: job.service_mode,
      p_skill: skill && SKILL_VALUES.includes(skill) ? skill : null,
      p_limit: 12,
    })

    if (error) {
      if (needsMigration(error.code)) {
        return { success: true, data: { matches: [], location, needsMigration: true } }
      }
      console.error('[getUnitMatchesForJob] rpc failed:', error.message)
      return { success: false, error: 'Could not work out who to send.' }
    }

    return {
      success: true,
      data: {
        location,
        matches: (data ?? []).map((row) => ({
          unitId: row.unit_id,
          fullName: row.full_name,
          kind: (row.unit_kind === 'partner' ? 'partner' : 'in_house') as UnitKind,
          phone: row.phone,
          basePincode: row.base_pincode,
          commissionPercent: row.commission_percent,
          skills: row.skills ?? [],
          distanceKm: row.distance_km,
          serviceRadiusKm: Number(row.service_radius_km),
          openJobs: Number(row.open_jobs),
          maxOpenJobs: row.max_open_jobs,
          onDuty: row.on_duty,
          hasBase: row.has_base,
          withinRadius: row.within_radius,
          handlesMode: row.handles_mode,
          hasSkill: row.has_skill,
          hasCapacity: row.has_capacity,
          eligible: row.eligible,
          blocker: row.blocker,
        })),
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to dispatch work.' }
  }
}

/* ------------------------------------------------------------- assignment */

const ASSIGN_ERRORS: Record<string, string> = {
  job_not_found: 'That job no longer exists. Reload the page.',
  job_closed: 'This job is already delivered or cancelled, so it cannot be reassigned.',
  unit_not_found: 'That team member no longer exists. Reload the page.',
  unit_inactive: 'They are marked inactive. Reactivate them first if they are working again.',
}

export interface AssignResult {
  unitName: string
  kind: UnitKind
  openJobs: number
  maxOpenJobs: number
  /** True when a limit was knowingly overridden, so the UI can say so plainly. */
  forced: boolean
}

/**
 * Assigns a job to a unit.
 *
 * Off duty and at capacity are refusals the owner can override with `force`, because a
 * soft cap has to be overridable — there is sometimes exactly one person who can do
 * board-level work. Inactive is never overridable: that means they no longer work here.
 */
export async function assignJobToUnit(input: {
  jobId: string
  unitId: string
  force?: boolean
}): Promise<ActionResult<AssignResult>> {
  try {
    await requireRole('admin')
    const ids = z.object({ jobId: z.string().uuid(), unitId: z.string().uuid() }).safeParse(input)
    if (!ids.success) return { success: false, error: 'Invalid job or team member.' }

    const { data, error } = await createAdminClient().rpc('assign_job_to_unit', {
      p_job_id: ids.data.jobId,
      p_unit_id: ids.data.unitId,
      p_force: input.force === true,
    })

    if (error) {
      if (needsMigration(error.code)) {
        return { success: false, error: 'Dispatch is not installed yet. Run migration 00020.' }
      }
      console.error('[assignJobToUnit] rpc failed:', error.message)
      return { success: false, error: 'Could not assign that job.' }
    }

    const record = (data ?? {}) as Record<string, unknown>

    if (record.ok !== true) {
      const code = typeof record.error === 'string' ? record.error : ''
      const name = typeof record.unit_name === 'string' ? record.unit_name : 'They'

      /*
       * Both of these are overridable, so the message says what the override would mean
       * rather than just refusing. A dispatcher who is told "at capacity" and nothing
       * else will edit the cap, which loses the information permanently.
       */
      if (code === 'unit_off_duty') {
        return { success: false, error: `${name} is off duty today. Assign anyway if you have spoken to them.` }
      }
      if (code === 'unit_at_capacity') {
        return {
          success: false,
          error: `${name} already has ${record.open_jobs} of ${record.max_open_jobs} jobs open. Assign anyway if this one has to go to them.`,
        }
      }

      return { success: false, error: ASSIGN_ERRORS[code] ?? 'Could not assign that job.' }
    }

    revalidatePath(`/admin/jobs/${ids.data.jobId}`)
    revalidatePath('/admin/jobs')
    revalidatePath('/admin/technicians')

    return {
      success: true,
      data: {
        unitName: typeof record.unit_name === 'string' ? record.unit_name : 'They',
        kind: (record.unit_kind === 'partner' ? 'partner' : 'in_house') as UnitKind,
        openJobs: Number(record.open_jobs ?? 0),
        maxOpenJobs: Number(record.max_open_jobs ?? 0),
        forced: record.forced === true,
      },
    }
  } catch {
    return { success: false, error: 'You are not authorised to dispatch work.' }
  }
}
