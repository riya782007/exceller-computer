import type { Metadata } from 'next'
import Link from 'next/link'
import { adminConsoleReader } from '@/lib/supabase/console'
import { formatDate } from '@/lib/utils'
import { telHref, whatsAppHref } from '@/lib/utils/phone'
import { BUSINESS } from '@/lib/constants'
import type { Database } from '@/types/database'
import { IconArrowRight, IconPhone, IconPlus, IconUsers, IconWhatsApp } from '@/components/admin/icons'
import {
  ConsoleUnavailable,
  EmptyState,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  StatusPill,
} from '@/components/admin/ui'

export const metadata: Metadata = { title: 'Customers' }

export const dynamic = 'force-dynamic'

type CustomerRow = Pick<
  Database['public']['Tables']['profiles']['Row'],
  'id' | 'full_name' | 'email' | 'phone' | 'created_at' | 'is_active'
>

export default async function CustomersPage() {
  const result = await adminConsoleReader()
  if (!result.ready) return <ConsoleUnavailable reason={result.reason} subject="customers" />
  const supabase = result.reader.supabase

  const { data: customers, error } = await supabase
    .from('profiles')
    .select('id, full_name, email, phone, created_at, is_active')
    .eq('role', 'customer')
    .order('created_at', { ascending: false })
    .limit(100)

  if (error) {
    return (
      <div>
        <PageHeader eyebrow="Win the work" title="Customers" description="Everyone whose device you have handled." />
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
          <p className="text-sm text-rose-700">Customers could not be loaded: {error.message}</p>
        </div>
      </div>
    )
  }

  const customerRows: CustomerRow[] = customers ?? []
  const active = customerRows.filter((customer) => customer.is_active).length

  return (
    <div>
      <PageHeader
        eyebrow="Win the work"
        title="Customers"
        description="Everyone whose device you have handled. Open a record to see their repair history and what they still owe."
        actions={
          <Link
            href="/admin/customers/new"
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800"
          >
            <IconPlus className="h-3.5 w-3.5" />
            Add customer
          </Link>
        }
      />

      <Panel className="animate-rise overflow-hidden">
        <PanelHeader
          icon={IconUsers}
          title={customerRows.length > 0 ? `${customerRows.length} on file` : 'Customers'}
          hint={
            customerRows.length > 0
              ? `${active} active · newest first`
              : 'A customer record is what a job card and an invoice hang off.'
          }
        />

        {customerRows.length === 0 ? (
          <PanelBody>
            {/*
              The empty state has to explain the two ways records appear, because
              "no customers" used to be a dead end: customers required a Supabase
              login, so this list could never fill up and no job could be created.
            */}
            <EmptyState
              icon={IconUsers}
              title="No customers yet"
              description="Add one here when a device is handed over the counter. Website bookings create the record for you when you turn them into a job card, so you will rarely need this form."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Link
                    href="/admin/customers/new"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
                  >
                    <IconPlus className="h-3.5 w-3.5" />
                    Add a customer
                  </Link>
                  <Link
                    href="/admin/bookings"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                  >
                    See bookings
                    <IconArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              }
            />
          </PanelBody>
        ) : (
          <ul className="divide-y divide-slate-100">
            {customerRows.map((customer) => {
              const message = `Hello ${customer.full_name}, this is ${BUSINESS.name}.`
              const whatsapp = customer.phone ? whatsAppHref(customer.phone, message) : null
              const tel = customer.phone ? telHref(customer.phone) : null

              return (
                <li key={customer.id} className="flex items-center gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/admin/customers/${customer.id}`}
                      className="group flex items-center gap-2 text-[13px] font-bold text-slate-900 transition hover:text-brand-700"
                    >
                      {customer.full_name}
                      {!customer.is_active ? <StatusPill tone="neutral">Inactive</StatusPill> : null}
                      <IconArrowRight className="h-3 w-3 text-slate-300 transition group-hover:text-brand-700" />
                    </Link>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[11px] text-slate-500">
                      {customer.phone ? <span className="font-mono">{customer.phone}</span> : <span className="italic">No number</span>}
                      {customer.email ? <span>{customer.email}</span> : null}
                      <span>added {formatDate(customer.created_at)}</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {whatsapp ? (
                      <a
                        href={whatsapp}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`WhatsApp ${customer.full_name}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-whatsapp-deep text-white transition hover:bg-whatsapp-dark"
                      >
                        <IconWhatsApp className="h-3.5 w-3.5" />
                      </a>
                    ) : null}
                    {tel ? (
                      <a
                        href={tel}
                        aria-label={`Call ${customer.full_name}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                      >
                        <IconPhone className="h-3.5 w-3.5" />
                      </a>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>
    </div>
  )
}
