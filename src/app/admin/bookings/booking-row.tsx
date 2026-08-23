'use client'

import { useState, useTransition } from 'react'
import { cn } from '@/lib/utils'
import {
  cancelBooking,
  confirmBooking,
  convertBookingToJob,
  markBookingNoShow,
  rescheduleBooking,
  saveBookingNote,
} from '@/lib/actions/bookings-admin'
import type { ActionResult, BookingStatus, ServiceMode } from '@/types'
import { IconCheck, IconClose, IconPhone, IconWhatsApp, IconWrench } from '@/components/admin/icons'
import { StatusPill, type PillTone } from '@/components/admin/ui'
import { LocationLine } from '@/components/admin/location-line'
import type { GeoSource } from '@/lib/geo/distance'

export interface QueueBooking {
  id: string
  reference: string
  name: string
  phone: string
  device: string
  need: string
  detail: string | null
  mode: ServiceMode
  address: string | null
  /** Migration 00019. Provenance travels with the coordinates, never separately. */
  geo: {
    addressLine: string | null
    locality: string | null
    pincode: string | null
    latitude: number | null
    longitude: number | null
    geoSource: GeoSource | null
    geoAccuracyMetres: number | null
    distanceKm: number | null
  } | null
  slotLabel: string
  /** Pre-computed server-side so every viewer reads the same wording. */
  timing: string
  isPast: boolean
  status: BookingStatus
  marketingOptIn: boolean
  whatsappHref: string | null
  telHref: string | null
  jobCardNumber: string | null
  staffNote: string | null
}

/** Windows the bench can still offer, computed once on the server. */
export interface SlotOption {
  key: string
  label: string
}

const STATUS: Record<BookingStatus, { label: string; tone: PillTone }> = {
  requested: { label: 'Needs confirming', tone: 'warning' },
  confirmed: { label: 'Confirmed', tone: 'brand' },
  converted: { label: 'Job created', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  no_show: { label: 'No show', tone: 'danger' },
}

const MODE_LABEL: Record<ServiceMode, string> = {
  walk_in: 'Walk-in',
  pickup_drop: 'Pickup & drop',
  on_site: 'On-site visit',
}

export function BookingRow({
  booking,
  slotOptions,
}: {
  booking: QueueBooking
  slotOptions: SlotOption[]
}) {
  const [status, setStatus] = useState<BookingStatus>(booking.status)
  const [jobCard, setJobCard] = useState<string | null>(booking.jobCardNumber)
  const [slotLabel, setSlotLabel] = useState(booking.slotLabel)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [panel, setPanel] = useState<'none' | 'cancel' | 'move' | 'note'>('none')
  const [reason, setReason] = useState('')
  const [newSlotKey, setNewSlotKey] = useState('')
  const [note, setNote] = useState(booking.staffNote ?? '')
  const [pending, startTransition] = useTransition()

  /**
   * Generic over the action's payload so callers receive what the server
   * returned — the job card number, for instance, has to reach the row or the
   * owner has no way to quote it to the customer without reloading.
   */
  function run<T>(action: () => Promise<ActionResult<T>>, onDone: (data: T) => void) {
    setError(null)
    setNotice(null)
    startTransition(async () => {
      const result = await action()
      if (!result.success) {
        setError(result.error)
        return
      }
      onDone(result.data)
    })
  }

  /** Only one panel open at a time, so the row never grows into a wall of forms. */
  function toggle(next: 'cancel' | 'move' | 'note') {
    setError(null)
    setPanel((current) => (current === next ? 'none' : next))
  }

  const meta = STATUS[status]
  const open = status === 'requested' || status === 'confirmed'

  return (
    <li className={cn('px-5 py-4 transition-colors', pending && 'opacity-60', !open && 'bg-slate-50/60')}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-bold text-slate-900">{booking.name}</p>
            <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
            <span className="font-mono text-[11px] text-slate-400">{booking.reference}</span>
            {booking.marketingOptIn ? (
              <span className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">Marketing OK</span>
            ) : null}
          </div>

          <p className="mt-1.5 text-[13px] font-semibold text-slate-800">
            {slotLabel}
            {slotLabel === booking.slotLabel ? (
              <span className={cn('ml-2 font-medium', booking.isPast && open ? 'text-rose-600' : 'text-slate-400')}>
                {booking.timing}
              </span>
            ) : (
              <span className="ml-2 font-medium text-brand-700">moved</span>
            )}
          </p>

          <p className="mt-1 text-[13px] text-slate-700">
            {MODE_LABEL[booking.mode]} · {booking.device} · {booking.need}
          </p>
          {booking.detail ? <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{booking.detail}</p> : null}
          {/*
            Doorstep bookings get the full location block with a distance and a
            navigation link. A walk-in only ever needs the address, if that.
          */}
          {booking.geo && booking.mode !== 'walk_in' ? (
            <LocationLine {...booking.geo} />
          ) : booking.address ? (
            <p className="mt-1 text-xs text-slate-500">{booking.address}</p>
          ) : null}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            <span className="font-semibold text-slate-500">{booking.phone}</span>
            {jobCard ? <span className="font-mono font-bold text-emerald-700">{jobCard}</span> : null}
          </div>

          {error ? (
            <p role="alert" className="mt-2 text-[11px] font-semibold text-rose-600">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="mt-2 text-[11px] font-semibold text-emerald-700">
              {notice}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {booking.whatsappHref ? (
            <a
              href={booking.whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-whatsapp-deep px-2.5 py-2 text-xs font-bold text-white transition hover:bg-whatsapp-dark"
            >
              <IconWhatsApp className="h-3.5 w-3.5" />
              WhatsApp
            </a>
          ) : null}
          {booking.telHref ? (
            <a
              href={booking.telHref}
              aria-label={`Call ${booking.name}`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition hover:bg-white hover:text-slate-900"
            >
              <IconPhone className="h-4 w-4" />
            </a>
          ) : null}

          {status === 'requested' ? (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(
                  () => confirmBooking(booking.id),
                  (data) => {
                    setStatus('confirmed')
                    // Say plainly whether the customer was actually told, so
                    // nobody assumes a message went out that did not.
                    setNotice(
                      data.notified
                        ? 'Confirmed, and the customer has been messaged on WhatsApp.'
                        : `Confirmed. ${data.notifyDetail ?? 'WhatsApp is not connected'} — message them yourself using the button.`
                    )
                  }
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              <IconCheck className="h-3.5 w-3.5" />
              Confirm slot
            </button>
          ) : null}

          {status === 'confirmed' ? (
            <>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  run(
                    () => convertBookingToJob(booking.id),
                    (data) => {
                      setStatus('converted')
                      setJobCard(data.jobCardNumber)
                      setNotice(
                        data.already
                          ? `Already converted — job card ${data.jobCardNumber}.`
                          : data.customerCreated
                            ? `Job card ${data.jobCardNumber} created, and ${booking.name} was added as a customer.`
                            : `Job card ${data.jobCardNumber} created. Find it under Jobs.`
                      )
                    }
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                <IconWrench className="h-3.5 w-3.5" />
                Create job
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  run(
                    () => markBookingNoShow(booking.id),
                    () => setStatus('no_show')
                  )
                }
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-slate-600 transition hover:bg-white hover:text-slate-900 disabled:opacity-50"
              >
                No show
              </button>
            </>
          ) : null}

          {open ? (
            <>
              <button
                type="button"
                disabled={pending || slotOptions.length === 0}
                onClick={() => toggle('move')}
                aria-expanded={panel === 'move'}
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-slate-600 transition hover:bg-white hover:text-slate-900 disabled:opacity-50"
              >
                Move
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => toggle('note')}
                aria-expanded={panel === 'note'}
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-slate-600 transition hover:bg-white hover:text-slate-900 disabled:opacity-50"
              >
                {booking.staffNote ? 'Note ·' : 'Note'}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => toggle('cancel')}
                aria-expanded={panel === 'cancel'}
                aria-label="Cancel booking"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
              >
                <IconClose className="h-4 w-4" />
              </button>
            </>
          ) : null}
        </div>
      </div>

      {panel === 'move' ? (
        <div className="mt-3 flex flex-col gap-2 rounded-xl bg-slate-50 p-3 sm:flex-row sm:items-center">
          <label className="min-w-0 flex-1">
            <span className="sr-only">New window</span>
            <select
              value={newSlotKey}
              onChange={(event) => setNewSlotKey(event.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            >
              <option value="">Choose a new window…</option>
              {slotOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={pending || !newSlotKey}
            onClick={() =>
              run(
                () => rescheduleBooking({ bookingId: booking.id, slotKey: newSlotKey }),
                (data) => {
                  setSlotLabel(data.slotLabel)
                  setPanel('none')
                  setNewSlotKey('')
                  setNotice(`Moved to ${data.slotLabel}. Tell the customer.`)
                }
              )
            }
            className="shrink-0 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            Move booking
          </button>
        </div>
      ) : null}

      {panel === 'note' ? (
        <div className="mt-3 flex flex-col gap-2 rounded-xl bg-slate-50 p-3 sm:flex-row sm:items-center">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Note for the bench</span>
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={1000}
              placeholder="Internal note, e.g. bringing charger too, arriving after 5"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
          </label>
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              run(
                () => saveBookingNote({ bookingId: booking.id, note }),
                () => {
                  setPanel('none')
                  setNotice('Note saved.')
                }
              )
            }
            className="shrink-0 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            Save note
          </button>
        </div>
      ) : null}

      {panel === 'cancel' ? (
        <div className="mt-3 flex flex-col gap-2 rounded-xl bg-slate-50 p-3 sm:flex-row sm:items-center">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Reason for cancelling</span>
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={300}
              placeholder="Reason the customer will be told, e.g. part not available until Friday"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
          </label>
          <button
            type="button"
            disabled={pending || reason.trim().length < 3}
            onClick={() =>
              run(
                () => cancelBooking({ bookingId: booking.id, reason }),
                () => {
                  setStatus('cancelled')
                  setPanel('none')
                }
              )
            }
            className="shrink-0 rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-rose-700 disabled:opacity-50"
          >
            Cancel booking
          </button>
        </div>
      ) : null}
    </li>
  )
}
