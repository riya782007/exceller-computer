'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { cn } from '@/lib/utils'
import { createFieldUnit, updateFieldUnit, type FieldUnitInput, type UnitKind } from '@/lib/actions/field-units'
import { SKILL_OPTIONS } from '@/lib/catalog/skills'
import { IconCheck, IconClose } from '@/components/admin/icons'

/**
 * Adding or editing a field unit.
 *
 * One form for both, because "add a technician" and "edit a technician" differ only in
 * where the values start. Two near-identical forms is how one of them ends up missing a
 * field nobody notices for six months.
 */

export interface UnitFormValues {
  fullName: string
  kind: UnitKind
  phone: string
  email: string
  basePincode: string
  serviceRadiusKm: string
  skills: string[]
  handlesOnSite: boolean
  handlesPickup: boolean
  maxOpenJobs: string
  commissionPercent: string
  isActive: boolean
}

export const EMPTY_UNIT: UnitFormValues = {
  fullName: '',
  kind: 'in_house',
  phone: '',
  email: '',
  basePincode: '',
  // 8 km is a realistic scooter radius across west Delhi.
  serviceRadiusKm: '8',
  skills: [],
  handlesOnSite: true,
  handlesPickup: true,
  maxOpenJobs: '5',
  commissionPercent: '',
  isActive: true,
}

interface UnitFormProps {
  /** Present when editing. Absent means create. */
  unitId?: string
  initial: UnitFormValues
  /** Shown on the edit form so a change of base is understood to move dispatch. */
  openJobs?: number
}

const inputClass =
  'mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-sm transition focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500'

export function UnitForm({ unitId, initial, openJobs = 0 }: UnitFormProps) {
  const router = useRouter()
  const [values, setValues] = useState<UnitFormValues>(initial)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const isPartner = values.kind === 'partner'

  function set<K extends keyof UnitFormValues>(key: K, value: UnitFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }))
    setError(null)
  }

  function toggleSkill(skill: string) {
    setValues((prev) => ({
      ...prev,
      skills: prev.skills.includes(skill) ? prev.skills.filter((item) => item !== skill) : [...prev.skills, skill],
    }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSaving(true)

    const payload: FieldUnitInput = {
      fullName: values.fullName,
      kind: values.kind,
      phone: values.phone,
      email: values.email,
      basePincode: values.basePincode,
      serviceRadiusKm: values.serviceRadiusKm,
      skills: values.skills,
      handlesOnSite: values.handlesOnSite,
      handlesPickup: values.handlesPickup,
      maxOpenJobs: values.maxOpenJobs,
      // Passed through as typed; the schema turns an empty field into null. Cleared
      // for in-house so the database CHECK is never the thing that explains the rule.
      commissionPercent: isPartner ? values.commissionPercent : null,
      isActive: values.isActive,
    }

    const result = unitId ? await updateFieldUnit(unitId, payload) : await createFieldUnit(payload)
    setSaving(false)

    if (!result.success) {
      setError(result.error)
      return
    }

    router.push(unitId ? `/admin/technicians/${unitId}` : '/admin/technicians')
    router.refresh()
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      {error ? (
        <div role="alert" className="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <IconClose className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <p className="text-xs leading-5 text-rose-900">{error}</p>
        </div>
      ) : null}

      {/* ------------------------------------------------------------ identity */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-bold text-slate-900">Who they are</h2>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-bold text-slate-700">Name</span>
            <input
              value={values.fullName}
              onChange={(event) => set('fullName', event.target.value)}
              maxLength={100}
              required
              placeholder="Ravi Kumar, or Sharma Computers"
              className={inputClass}
            />
          </label>

          <label className="block">
            <span className="text-xs font-bold text-slate-700">Mobile</span>
            <input
              value={values.phone}
              onChange={(event) => set('phone', event.target.value.replace(/\D/g, '').slice(0, 10))}
              inputMode="numeric"
              required
              placeholder="9718828173"
              className={inputClass}
            />
            <span className="mt-1 block text-[11px] text-slate-400">
              Ten digits. Stored the same way as customer numbers so they can be matched.
            </span>
          </label>

          <label className="block sm:col-span-2">
            <span className="text-xs font-bold text-slate-700">
              Email <span className="font-medium text-slate-400">(optional)</span>
            </span>
            <input
              type="email"
              value={values.email}
              onChange={(event) => set('email', event.target.value)}
              maxLength={200}
              className={inputClass}
            />
          </label>
        </div>

        {/* --------------------------------------------------------------- kind */}
        <fieldset className="mt-5">
          <legend className="text-xs font-bold text-slate-700">Type</legend>
          <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
            {(
              [
                {
                  value: 'in_house' as UnitKind,
                  label: 'In-house technician',
                  note: 'On your payroll. No commission — their work is your revenue.',
                },
                {
                  value: 'partner' as UnitKind,
                  label: 'Partner shop',
                  note: 'An outside vendor taking a commission on jobs you send them.',
                },
              ]
            ).map((option) => (
              <label
                key={option.value}
                className={cn(
                  'flex cursor-pointer gap-3 rounded-xl border p-3.5 transition',
                  values.kind === option.value
                    ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                )}
              >
                <input
                  type="radio"
                  name="kind"
                  checked={values.kind === option.value}
                  onChange={() => set('kind', option.value)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600"
                />
                <span className="min-w-0">
                  <span className="block text-[13px] font-bold text-slate-900">{option.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">{option.note}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {/*
          Only shown for a partner. The database refuses a commission on an in-house
          unit, so offering the field would be offering something that cannot be saved.
        */}
        {isPartner ? (
          <label className="mt-4 block max-w-xs">
            <span className="text-xs font-bold text-slate-700">
              Commission <span className="font-medium text-slate-400">(optional)</span>
            </span>
            <div className="relative mt-1">
              <input
                value={values.commissionPercent}
                onChange={(event) => set('commissionPercent', event.target.value.replace(/[^\d.]/g, '').slice(0, 5))}
                inputMode="decimal"
                placeholder="20"
                className={cn(inputClass, 'mt-0 pr-8')}
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                %
              </span>
            </div>
            <span className="mt-1 block text-[11px] text-slate-400">
              What they keep of a job you send them. Cleared automatically if you switch them to in-house.
            </span>
          </label>
        ) : null}
      </section>

      {/* ------------------------------------------------------------- location */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-bold text-slate-900">Where they work from</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Used to rank who is nearest to a job. Without a base pincode they can still be assigned by hand, but they will
          always rank last — a distance measured from a place nobody works from is worse than no distance.
        </p>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-bold text-slate-700">
              Base pincode <span className="font-medium text-slate-400">(optional)</span>
            </span>
            <input
              value={values.basePincode}
              onChange={(event) => set('basePincode', event.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              placeholder="110059"
              className={inputClass}
            />
            <span className="mt-1 block text-[11px] text-slate-400">
              Resolved to coordinates from your serviced-area list.
            </span>
          </label>

          <label className="block">
            <span className="text-xs font-bold text-slate-700">Willing to travel</span>
            <div className="relative mt-1">
              <input
                value={values.serviceRadiusKm}
                onChange={(event) => set('serviceRadiusKm', event.target.value.replace(/[^\d.]/g, '').slice(0, 5))}
                inputMode="decimal"
                required
                className={cn(inputClass, 'mt-0 pr-12')}
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                km
              </span>
            </div>
            <span className="mt-1 block text-[11px] text-slate-400">Straight-line, not road distance.</span>
          </label>
        </div>

        <fieldset className="mt-5">
          <legend className="text-xs font-bold text-slate-700">Service options they cover</legend>
          <div className="mt-2 space-y-2">
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={values.handlesOnSite}
                onChange={(event) => set('handlesOnSite', event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-brand-600"
              />
              <span className="text-xs leading-5 text-slate-700">
                <span className="font-bold text-slate-900">On-site visits</span> — travels to the customer’s address.
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={values.handlesPickup}
                onChange={(event) => set('handlesPickup', event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-brand-600"
              />
              <span className="text-xs leading-5 text-slate-700">
                <span className="font-bold text-slate-900">Pickup and drop</span> — collects the device and returns it.
              </span>
            </label>
          </div>
          {!values.handlesOnSite && !values.handlesPickup ? (
            <p className="mt-2 text-[11px] font-semibold text-amber-700">
              With neither selected they can only take walk-in work and will never appear in a dispatch list.
            </p>
          ) : null}
        </fieldset>
      </section>

      {/* --------------------------------------------------------------- skills */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-bold text-slate-900">What they can do</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Only tick what they can genuinely handle unsupervised. These decide who a job can be routed to, so an
          optimistic tick here becomes a device that comes back.
        </p>

        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {SKILL_OPTIONS.map((option) => {
            const checked = values.skills.includes(option.value)
            return (
              <label
                key={option.value}
                className={cn(
                  'flex cursor-pointer gap-2.5 rounded-lg border p-3 transition',
                  checked ? 'border-brand-300 bg-brand-50/50' : 'border-slate-200 hover:border-slate-300'
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSkill(option.value)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded accent-brand-600"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-bold text-slate-900">{option.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">{option.note}</span>
                </span>
              </label>
            )
          })}
        </div>
      </section>

      {/* -------------------------------------------------------------- capacity */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-bold text-slate-900">Workload and status</h2>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-bold text-slate-700">Comfortable number of open jobs</span>
            <input
              value={values.maxOpenJobs}
              onChange={(event) => set('maxOpenJobs', event.target.value.replace(/\D/g, '').slice(0, 3))}
              inputMode="numeric"
              required
              className={inputClass}
            />
            <span className="mt-1 block text-[11px] text-slate-400">
              A guide, not a wall. You can still assign past it — you will just be told first.
            </span>
          </label>

          <div>
            <span className="text-xs font-bold text-slate-700">Still working with you</span>
            <label className="mt-2 flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={values.isActive}
                onChange={(event) => set('isActive', event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-brand-600"
              />
              <span className="text-xs leading-5 text-slate-700">
                Active
                <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">
                  Turn this off only when someone has left. For a day off, use the duty toggle instead — an inactive unit
                  disappears from the roster and cannot be assigned at all.
                </span>
              </span>
            </label>
            {!values.isActive && openJobs > 0 ? (
              <p className="mt-2 text-[11px] font-semibold text-amber-700">
                {openJobs} open job{openJobs === 1 ? '' : 's'} {openJobs === 1 ? 'is' : 'are'} still assigned to them.
                Reassign those first, or the work goes dark.
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          <IconCheck className="h-4 w-4" />
          {saving ? 'Saving…' : unitId ? 'Save changes' : 'Add to the team'}
        </button>
        <button
          type="button"
          onClick={() => router.back()}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
