import type { Metadata } from 'next'
import Link from 'next/link'
import { PageHeader } from '@/components/admin/ui'
import { IconArrowRight } from '@/components/admin/icons'
import { CustomerForm } from './customer-form'

export const metadata: Metadata = { title: 'Add customer' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>

function readParam(params: Record<string, string | string[] | undefined>, key: string): string {
  const value = params[key]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0] ?? ''
  return ''
}

/**
 * Adding a customer.
 *
 * Accepts `name`, `phone` and `address` in the query string so other screens can
 * hand details across rather than making staff retype what a customer already
 * gave — a booking, or a website chat that captured a number.
 *
 * Nothing is trusted from the URL beyond being prefilled text: the action
 * re-validates the phone and the database enforces the canonical form.
 */
export default async function NewCustomerPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="Customers"
        title="Add a customer"
        description="Open a record so you can book a device in, raise a job card and invoice it."
        actions={
          <Link
            href="/admin/customers"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
          >
            All customers
            <IconArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      />

      <CustomerForm
        defaultName={readParam(params, 'name').slice(0, 100)}
        defaultPhone={readParam(params, 'phone').slice(0, 20)}
        defaultAddress={readParam(params, 'address').slice(0, 300)}
      />
    </div>
  )
}
