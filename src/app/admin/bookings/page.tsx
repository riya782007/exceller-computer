import type { Metadata } from 'next'
import Link from 'next/link'
import { createAdminClient } from '@/lib/supabase/admin'
import { formatSlotRange, generateBookingDays } from '@/lib/booking/slots'
import { BUSINESS } from '@/lib/constants'
import { telHref, whatsAppHref } from '@/lib/utils/phone'
import type { BookingStatus, ServiceMode } from '@/types'
import { IconArrowRight, IconCalendar, IconInbox, IconTarget } from '@/components/admin/icons'
import {
  EmptyState,
  MetricCard,
  NoticeBanner,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
} from '@/components/admin/ui'
import { BookingRow, type QueueBooking, type SlotOption } from './booking-row'
import { FieldRuns, type FieldVisit } from './field-runs'

export const metadata: Metadata = { title: 'Bookings' }
export const dynamic = 'force-dynamic'

const HOUR_MS = 60 * 60 * 1000

function relativeTiming(slotStartIso: string, now: number): { timing: string; isPast: boolean } {
  const start = new Date(slotStartIso).getTime()
  const delta = start - now

  if (delta < 0) {
    const hours = Math.round(-delta / HOUR_MS)
    if (hours < 1) return { timing: 'started just now', isPast: true }
    if (hours < 24) return { timing: `${hours}h ago`, isPast: true }
    return { timing: `${Math.round(hours / 24)}d ago`, isPast: true }
  }

  const hours = Math.round(delta / HOUR_MS)
  if (hours < 1) return { timing: 'within the hour', isPast: false }
  if (hours < 24) return { timing: `in ${hours}h`, isPast: false }
  return { timing: `in ${Math.round(hours / 24)}d`, isPast: false }
}

function describeNeed(serviceSlug: string | null, deviceBrand: string | null): string {
  if (serviceSlug) return serviceSlug.replace(/-/g, ' ')
  return deviceBrand ? `${deviceBrand} — fault to be diagnosed` : 'Fault to be diagnosed'
}

export default async function BookingsPage() {
  let supabase: ReturnType<typeof createAdminClient>
  try {
    supabase = createAdminClient()
  } catch {
    return (
      <div className="mx-auto max-w-2xl pt-10">
        <NoticeBanner tone="danger" title="Database connection is not configured">
          <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> is missing, so bookings cannot be loaded.
        </NoticeBanner>
      </div>
    )
  }

  const now = Date.now()
  const { data, error } = await supabase
    .from('bookings')
    .select(
      'id, reference, full_name, phone, device_type, device_brand, device_model, issue_summary, service_slug, mode, address_line, locality, pincode, latitude, longitude, geo_source, geo_accuracy_m, distance_km, slot_start, slot_end, status, staff_note, consent_marketing, converted_job_id'
    )
    .order('slot_start', { ascending: true })
    .limit(200)

  if (error) {
    // The migration may not have been applied yet; say so instead of showing an
    // empty queue that looks like "no customers booked".
    const missingTable = error.code === '42P01'
    return (
      <div>
        <PageHeader
          eyebrow="Win the work"
          title="Bookings"
          description="Slot requests from the website, waiting for your confirmation."
        />
        <NoticeBanner tone={missingTable ? 'warning' : 'danger'} title={missingTable ? 'Bookings are not set up yet' : 'Bookings could not be loaded'}>
          {missingTable ? (
            <>
              Run migration <span className="font-mono">20240101000012_bookable_intake.sql</span> in the Supabase SQL
              editor to enable online booking.
            </>
          ) : (
            'Check the Supabase connection and reload. Counts are hidden so you do not assume an empty queue.'
          )}
        </NoticeBanner>
      </div>
    )
  }

  const rows = data ?? []

  const jobCardById = new Map<string, string>()
  const jobIds = rows.map((row) => row.converted_job_id).filter((id): id is string => Boolean(id))
  if (jobIds.length > 0) {
    const { data: jobs } = await supabase.from('repair_jobs').select('id, job_card_number').in('id', jobIds)

    for (const job of jobs ?? []) jobCardById.set(job.id, job.job_card_number)
  }

  const queue: QueueBooking[] = rows.map((row) => {
    const { timing, isPast } = relativeTiming(row.slot_start, now)
    const need = describeNeed(row.service_slug, row.device_brand)
    const message = `Hello ${row.full_name}, this is ${BUSINESS.name} about your booking ${row.reference} for ${formatSlotRange(row.slot_start, row.slot_end)}.`

    return {
      id: row.id,
      reference: row.reference,
      name: row.full_name,
      phone: row.phone,
      device: [row.device_brand, row.device_type, row.device_model].filter(Boolean).join(' ') || row.device_type,
      need,
      detail: row.issue_summary?.trim() || null,
      mode: row.mode as ServiceMode,
      address: row.address_line
        ? [row.address_line, row.locality, row.pincode].filter(Boolean).join(', ')
        : null,
      geo:
        row.address_line || row.latitude !== null
          ? {
              addressLine: row.address_line,
              locality: row.locality,
              pincode: row.pincode,
              latitude: row.latitude,
              longitude: row.longitude,
              geoSource: row.geo_source,
              geoAccuracyMetres: row.geo_accuracy_m,
              distanceKm: row.distance_km,
            }
          : null,
      slotLabel: formatSlotRange(row.slot_start, row.slot_end),
      timing,
      isPast,
      status: row.status as BookingStatus,
      marketingOptIn: row.consent_marketing,
      whatsappHref: whatsAppHref(row.phone, message),
      telHref: telHref(row.phone),
      jobCardNumber: row.converted_job_id ? jobCardById.get(row.converted_job_id) ?? null : null,
      staffNote: row.staff_note?.trim() || null,
    }
  })

  // The same windows the public picker offers, so staff cannot move a booking
  // somewhere `reschedule_booking` would refuse.
  const slotOptions: SlotOption[] = generateBookingDays().flatMap((day) =>
    day.slots.map((slot) => ({
      key: slot.key,
      label: `${day.isToday ? 'Today' : day.weekdayLabel} ${day.dayLabel}, ${slot.label}`,
    }))
  )

  const awaiting = queue.filter((item) => item.status === 'requested')
  const confirmed = queue.filter((item) => item.status === 'confirmed')
  const overdue = awaiting.filter((item) => item.isPast)
  const settled = queue.filter((item) => !['requested', 'confirmed'].includes(item.status))
  const active = [...awaiting, ...confirmed].sort(
    (a, b) => Number(b.status === 'requested') - Number(a.status === 'requested')
  )

  /*
   * Today's doorstep runs, ordered by the database (furthest first). Fetched
   * separately rather than derived from `queue` above, because that list is capped and
   * scoped for the confirmation workflow — a visit scheduled for this afternoon could
   * easily fall outside it, and the one visit missing from a route is the one that
   * wastes the trip.
   */
  const { data: visitRows, error: visitsError } = await supabase.rpc('field_visits_for_day', { p_day: null })

  // 42883 = function missing, i.e. migration 00019 has not been run.
  const geoNotInstalled = visitsError?.code === '42883'

  const fieldVisits: FieldVisit[] = (visitRows ?? []).map((row) => ({
    bookingId: row.booking_id,
    reference: row.reference,
    name: row.full_name,
    phone: row.phone,
    mode: row.mode,
    addressLine: row.address_line,
    locality: row.locality,
    pincode: row.pincode,
    latitude: row.latitude,
    longitude: row.longitude,
    geoSource: row.geo_source,
    distanceKm: row.distance_km,
    slotStart: row.slot_start,
    // The RPC returns the start; a two-hour window is the fixed shape of a slot.
    slotEnd: new Date(new Date(row.slot_start).getTime() + 2 * 60 * 60 * 1000).toISOString(),
  }))

  return (
    <div>
      <PageHeader
        eyebrow="Win the work"
        title="Bookings"
        description="Slot requests from the website. Confirm the window, then turn it into a repair job at intake."
        actions={
          <Link
            href="/book"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
          >
            View booking page
            <IconArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      />

      <section className="stagger grid gap-4 sm:grid-cols-3">
        <MetricCard
          icon={IconTarget}
          tone={awaiting.length > 0 ? 'rose' : 'emerald'}
          label="Awaiting confirmation"
          value={awaiting.length}
          meaning={
            awaiting.length > 0
              ? 'A customer has asked for a window and does not yet know if they have it.'
              : 'Every request has an answer.'
          }
        />
        <MetricCard
          icon={IconCalendar}
          tone="brand"
          label="Confirmed ahead"
          value={confirmed.length}
          meaning="Windows the bench has committed to."
        />
        <MetricCard
          icon={IconInbox}
          tone={overdue.length > 0 ? 'amber' : 'slate'}
          label="Past window, unanswered"
          value={overdue.length}
          meaning={
            overdue.length > 0
              ? 'These slots have already passed without a reply. Call them.'
              : 'Nothing has slipped past its window.'
          }
        />
      </section>

      {/* Above the queue: this is a decision to make before the day starts, not a record. */}
      <FieldRuns visits={fieldVisits} needsMigration={geoNotInstalled} />

      <Panel className="animate-rise mt-6 overflow-hidden">
        <PanelHeader
          icon={IconInbox}
          title="Open bookings"
          hint="Requests first, then confirmed windows in time order."
        />
        {active.length === 0 ? (
          <PanelBody>
            <EmptyState
              icon={IconCalendar}
              title="No open bookings"
              description="Requests made on the booking page appear here with the customer's phone number, chosen window and what they need."
            />
          </PanelBody>
        ) : (
          <ul className="divide-y divide-slate-100">
            {active.map((booking) => (
              <BookingRow key={booking.id} booking={booking} slotOptions={slotOptions} />
            ))}
          </ul>
        )}
      </Panel>

      {settled.length > 0 ? (
        <Panel className="animate-rise mt-6 overflow-hidden">
          <PanelHeader icon={IconCalendar} title="Closed" hint="Converted, cancelled and no-shows." />
          <ul className="divide-y divide-slate-100">
            {settled.slice(0, 20).map((booking) => (
              <BookingRow key={booking.id} booking={booking} slotOptions={slotOptions} />
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  )
}
