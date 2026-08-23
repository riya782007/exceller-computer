'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { createCustomer } from '@/lib/actions/customers'
import { MOBILE_HINT, isValidIndianMobile } from '@/lib/utils/indian-mobile'

/**
 * Adding a customer at the counter.
 *
 * Two required fields, because that is genuinely all the workshop needs to open a
 * job card — a name and a number. Asking for an address and email before a device
 * can be booked in would mean staff invent values to get past the form, and
 * invented data is worse than absent data.
 *
 * The phone is prefillable from the query string so a booking or an agent
 * conversation can hand its details straight across instead of making someone
 * retype what the customer already gave.
 */
export function CustomerForm({
  defaultName = '',
  defaultPhone = '',
  defaultAddress = '',
}: {
  defaultName?: string
  defaultPhone?: string
  defaultAddress?: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [phone, setPhone] = useState(defaultPhone)

  function submit(formData: FormData) {
    setError(null)

    // Checked here as well as on the server so a typo is caught before a round
    // trip, using the same rule the public forms use.
    if (!isValidIndianMobile(phone)) {
      setError(MOBILE_HINT)
      return
    }

    startTransition(async () => {
      const result = await createCustomer({
        fullName: String(formData.get('fullName') ?? ''),
        phone,
        email: String(formData.get('email') ?? ''),
        address: String(formData.get('address') ?? ''),
      })

      if (!result.success) {
        setError(result.error)
        return
      }

      // An existing customer with this number is reused rather than duplicated, so
      // land on their record — which is what the person actually wanted.
      router.push(`/admin/customers/${result.data.id}`)
      router.refresh()
    })
  }

  const fieldClass =
    'mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100'

  return (
    <form action={submit} className="max-w-2xl space-y-6">
      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-slate-950">Who is the customer?</h2>
        <p className="mt-1 text-sm text-slate-600">
          A name and a mobile number are enough to open a job card. Everything else can be filled in later.
        </p>

        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <label className="block">
            <span className="text-sm font-semibold text-slate-900">Full name</span>
            <input
              required
              name="fullName"
              defaultValue={defaultName}
              maxLength={100}
              autoComplete="name"
              placeholder="e.g. Asha Verma"
              className={fieldClass}
            />
          </label>

          <label className="block">
            <span className="text-sm font-semibold text-slate-900">Mobile number</span>
            <input
              required
              name="phone"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              placeholder="10-digit mobile"
              className={fieldClass}
            />
            <span className="mt-1.5 block text-xs text-slate-500">
              Used to find this customer again, and to reach them about the repair. If the number is already on file,
              you will be taken to that record instead of a duplicate.
            </span>
          </label>
        </div>

        <div className="mt-5 grid gap-5">
          <label className="block">
            <span className="text-sm font-semibold text-slate-900">
              Email <span className="font-medium text-slate-400">(optional)</span>
            </span>
            <input name="email" type="email" maxLength={200} autoComplete="email" className={fieldClass} />
          </label>

          <label className="block">
            <span className="text-sm font-semibold text-slate-900">
              Address <span className="font-medium text-slate-400">(optional)</span>
            </span>
            <textarea
              name="address"
              defaultValue={defaultAddress}
              rows={2}
              maxLength={300}
              placeholder="Needed only for pickup or an on-site visit"
              className={`${fieldClass} resize-y`}
            />
          </label>
        </div>
      </section>

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <button
          type="button"
          onClick={() => router.back()}
          className="rounded-lg border border-slate-300 px-5 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          disabled={pending}
          className="rounded-lg bg-brand-600 px-5 py-3 text-sm font-bold text-white transition hover:bg-brand-700 disabled:opacity-50"
        >
          {pending ? 'Saving…' : 'Save customer'}
        </button>
      </div>
    </form>
  )
}
