'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { updateCustomer } from '@/lib/actions/customers'
import { MOBILE_HINT, isValidIndianMobile } from '@/lib/utils/indian-mobile'
import { IconCheck } from '@/components/admin/icons'

/**
 * Correcting a customer's details.
 *
 * Read-only until "Edit" is pressed. A record the owner opens to check a phone
 * number should not present six editable inputs — that invites an accidental
 * change to the one field he was trying to read, on the record every job and
 * invoice hangs off.
 */
export function CustomerEditor({
  customerId,
  fullName,
  phone,
  email,
  address,
  isActive,
  joinedLabel,
}: {
  customerId: string
  fullName: string
  phone: string
  email: string
  address: string
  isActive: boolean
  joinedLabel: string
}) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const [form, setForm] = useState({ fullName, phone, email, address, isActive })

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  function save() {
    setError(null)
    setSaved(false)

    if (form.fullName.trim().length < 2) {
      setError('Enter the customer’s name.')
      return
    }
    if (!isValidIndianMobile(form.phone)) {
      setError(MOBILE_HINT)
      return
    }

    startTransition(async () => {
      const result = await updateCustomer({ customerId, ...form })
      if (!result.success) {
        setError(result.error)
        return
      }
      setEditing(false)
      setSaved(true)
      router.refresh()
    })
  }

  function cancel() {
    setForm({ fullName, phone, email, address, isActive })
    setError(null)
    setEditing(false)
  }

  const fieldClass =
    'mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100'

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-slate-900">Contact details</h2>
        {!editing ? (
          <button
            type="button"
            onClick={() => {
              setSaved(false)
              setEditing(true)
            }}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
          >
            Edit
          </button>
        ) : null}
      </div>

      {!editing ? (
        <dl className="mt-4 space-y-3 text-xs">
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Name</dt>
            <dd className="mt-0.5 font-semibold text-slate-900">{fullName}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Mobile</dt>
            <dd className="mt-0.5 font-mono text-slate-800">{phone || 'Not recorded'}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Email</dt>
            <dd className="mt-0.5 text-slate-800">{email || <span className="italic text-slate-400">None</span>}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Address</dt>
            <dd className="mt-0.5 whitespace-pre-wrap leading-5 text-slate-800">
              {address || <span className="italic text-slate-400">None</span>}
            </dd>
          </div>
          <div className="border-t border-slate-100 pt-3">
            <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">On file since</dt>
            <dd className="mt-0.5 text-slate-500">{joinedLabel}</dd>
          </div>
        </dl>
      ) : (
        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="text-[11px] font-semibold text-slate-600">Name</span>
            <input
              value={form.fullName}
              onChange={(event) => set('fullName', event.target.value)}
              maxLength={100}
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-semibold text-slate-600">Mobile</span>
            <input
              value={form.phone}
              onChange={(event) => set('phone', event.target.value)}
              type="tel"
              inputMode="numeric"
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-semibold text-slate-600">Email</span>
            <input
              value={form.email}
              onChange={(event) => set('email', event.target.value)}
              type="email"
              maxLength={200}
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-semibold text-slate-600">Address</span>
            <textarea
              value={form.address}
              onChange={(event) => set('address', event.target.value)}
              rows={2}
              maxLength={300}
              className={`${fieldClass} resize-y`}
            />
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-slate-50 p-3">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(event) => set('isActive', event.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span className="text-[11px] leading-4 text-slate-700">
              <span className="block font-bold text-slate-900">Active customer</span>
              {/* Deactivating hides them from new job cards without deleting
                  anything — their repair and billing history has to survive. */}
              Uncheck to hide them from new job cards. Their history is kept either way.
            </span>
          </label>

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={pending}
              onClick={save}
              className="flex-1 rounded-lg bg-brand-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-brand-700 disabled:opacity-50"
            >
              {pending ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={cancel}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error ? (
        <p role="alert" className="mt-3 text-[11px] font-semibold leading-4 text-rose-600">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
          <IconCheck className="h-3.5 w-3.5" />
          Saved.
        </p>
      ) : null}
    </section>
  )
}
