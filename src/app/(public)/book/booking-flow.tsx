'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { cn } from '@/lib/utils'
import { createBooking } from '@/lib/actions/bookings'
import { attachBookingLocation } from '@/lib/actions/geo'
import { useDeviceLocation } from '@/lib/geo/use-device-location'
import { formatDistance, haversineKm, WORKSHOP_ORIGIN } from '@/lib/geo/distance'
import { LocationShare } from './location-share'
import type { AvailabilityByMode, ServiceArea } from '@/lib/actions/bookings'
import type { BookingDay } from '@/lib/booking/slots'
import type { ServiceMode } from '@/types'
import { MOBILE_HINT, isValidIndianMobile } from '@/lib/utils/indian-mobile'
import {
  IconArrowLeft,
  IconArrowRight,
  IconBuilding,
  IconCheck,
  IconLaptop,
  IconPhone,
  IconPin,
  IconWhatsApp,
  type MarketingIcon,
} from '@/components/marketing/icons'

export interface BookingService {
  slug: string
  name: string
  priceBand: string
}

interface BookingFlowProps {
  services: BookingService[]
  brands: string[]
  days: BookingDay[]
  areas: ServiceArea[]
  /** Per-mode, because capacity is configured per mode. */
  availability: AvailabilityByMode
  whatsappHref: string
  phoneDisplay: string
  phoneHref: string
  /**
   * Arriving from the visitor agent's suggested-slot card. Already re-validated
   * on the server, so these can be trusted as starting values.
   */
  prefillSlotKey?: string | null
  prefillMode?: ServiceMode | null
  prefillServiceSlug?: string | null
}

type Step = 'problem' | 'mode' | 'slot' | 'details' | 'done'

const STEPS: Array<{ id: Step; label: string }> = [
  { id: 'problem', label: 'Problem' },
  { id: 'mode', label: 'How' },
  { id: 'slot', label: 'When' },
  { id: 'details', label: 'Details' },
]

const MODES: Array<{
  value: ServiceMode
  title: string
  copy: string
  icon: MarketingIcon
  needsAddress: boolean
}> = [
  {
    value: 'walk_in',
    title: 'Visit the workshop',
    copy: 'Opposite Dwarka Mor Metro Gate 2. Usually the fastest for common faults.',
    icon: IconBuilding,
    needsAddress: false,
  },
  {
    value: 'pickup_drop',
    title: 'Pickup and drop',
    copy: 'We collect the device, repair it at the workshop, and return it to you.',
    icon: IconLaptop,
    needsAddress: true,
  },
  {
    value: 'on_site',
    title: 'Technician visits me',
    copy: 'For setup, software and issues that can be resolved at your place.',
    icon: IconPin,
    needsAddress: true,
  },
]

const DEVICE_OPTIONS = [
  { value: 'laptop', label: 'Laptop' },
  { value: 'desktop', label: 'Desktop' },
  { value: 'custom_pc', label: 'Custom PC' },
] as const

type DeviceType = (typeof DEVICE_OPTIONS)[number]['value']

const inputClass =
  'mt-1.5 block w-full rounded-xl border border-slate-300 px-3.5 py-3 text-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100'

const chipClass =
  'block cursor-pointer rounded-xl border px-3 py-3 text-center text-sm font-bold transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-400 has-[:focus-visible]:ring-offset-2'

export function BookingFlow({
  services,
  brands,
  days,
  areas,
  availability,
  whatsappHref,
  phoneDisplay,
  phoneHref,
  prefillSlotKey = null,
  prefillMode = null,
  prefillServiceSlug = null,
}: BookingFlowProps) {
  /*
   * A visitor arriving from the agent has already discussed the fault and picked
   * a time, so replaying the problem and mode steps would be asking them to do
   * the conversation again. Walk-ins go straight to contact details; doorstep
   * modes still need an address, so they land on the mode step with the option
   * already chosen.
   */
  const [step, setStep] = useState<Step>(() => {
    if (!prefillSlotKey || !prefillMode) return 'problem'
    return prefillMode === 'walk_in' ? 'details' : 'mode'
  })

  const [serviceSlug, setServiceSlug] = useState(prefillServiceSlug ?? '')
  const [deviceType, setDeviceType] = useState<DeviceType>('laptop')
  const [deviceBrand, setDeviceBrand] = useState('')
  const [deviceModel, setDeviceModel] = useState('')
  const [issueSummary, setIssueSummary] = useState('')

  const [mode, setMode] = useState<ServiceMode>(prefillMode ?? 'walk_in')
  const [pincode, setPincode] = useState('')
  const [addressLine, setAddressLine] = useState('')
  const [locality, setLocality] = useState('')

  /*
   * Start on the day the prefilled slot actually falls on. Leaving this at 0
   * meant a visitor who stepped back to the calendar saw today, with their
   * chosen window nowhere on screen — it looked like the selection was lost.
   */
  const [dayIndex, setDayIndex] = useState(() => {
    if (!prefillSlotKey) return 0
    const date = prefillSlotKey.slice(0, 10)
    const index = days
      .filter((day) => !day.isClosed && day.slots.length > 0)
      .findIndex((day) => day.date === date)
    return index >= 0 ? index : 0
  })
  const [slotKey, setSlotKey] = useState(prefillSlotKey ?? '')

  const [fullName, setFullName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [consentService, setConsentService] = useState(false)
  const [consentMarketing, setConsentMarketing] = useState(false)

  /*
   * Never requested automatically. A geolocation prompt on page load gets denied, and
   * a denial is sticky per origin in Chrome — one badly-timed prompt would permanently
   * cost us the best location data available for that customer.
   */
  const deviceLocation = useDeviceLocation()

  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [confirmation, setConfirmation] = useState<{
    reference: string
    slotLabel: string
    duplicate: boolean
  } | null>(null)

  /**
   * Focus moves to the new step's heading. Without this the wizard changes
   * everything on screen while a screen reader stays on the button that was
   * pressed, and a keyboard user has to tab back through the whole page.
   */
  const headingRef = useRef<HTMLHeadingElement>(null)
  const mounted = useRef(false)
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    headingRef.current?.focus()
  }, [step])

  const modeAvailability = availability[mode] ?? { fullSlotKeys: [], modeAvailable: true }
  const fullSlots = useMemo(() => new Set(modeAvailability.fullSlotKeys), [modeAvailability.fullSlotKeys])
  const openDays = useMemo(() => days.filter((day) => !day.isClosed && day.slots.length > 0), [days])
  const selectedDay = openDays[dayIndex]
  const selectedMode = MODES.find((option) => option.value === mode) ?? MODES[0]

  /** Doorstep coverage for the entered pincode, resolved from the DB-backed list. */
  const area = useMemo(() => areas.find((item) => item.pincode === pincode.trim()), [areas, pincode])
  const pincodeComplete = /^[1-9][0-9]{5}$/.test(pincode.trim())
  const doorstepAllowed =
    mode === 'walk_in' ||
    (Boolean(area) && (mode === 'pickup_drop' ? Boolean(area?.supportsPickup) : Boolean(area?.supportsOnSite)))

  function goTo(next: Step) {
    setError(null)
    setStep(next)
  }

  /**
   * Which windows are full depends on the mode, so a slot chosen under one
   * option may be full under another. Clearing the choice forces a deliberate
   * re-pick instead of silently carrying a slot the server would refuse.
   */
  function chooseMode(next: ServiceMode) {
    setError(null)
    if (next === mode) return
    setMode(next)
    setSlotKey('')
  }

  function submitProblem() {
    if (!serviceSlug && issueSummary.trim().length < 5) {
      setError('Choose a service, or describe the problem in a few words.')
      return
    }
    goTo('mode')
  }

  function submitMode() {
    if (!modeAvailability.modeAvailable) {
      setError('That service option is paused right now. Choose another, or message us on WhatsApp.')
      return
    }
    if (selectedMode.needsAddress) {
      if (!pincodeComplete) {
        setError('Enter your 6-digit pincode so we can check coverage.')
        return
      }
      if (!doorstepAllowed) {
        setError('We do not cover that pincode for this option yet. You can still visit the workshop.')
        return
      }
      if (addressLine.trim().length < 8) {
        setError('Enter your address so the technician can find you.')
        return
      }
    }
    goTo('slot')
  }

  function submitSlot() {
    if (!slotKey) {
      setError('Choose a time window.')
      return
    }
    goTo('details')
  }

  async function submitBooking() {
    setError(null)

    if (fullName.trim().length < 2) {
      setError('Enter your name.')
      return
    }
    if (!isValidIndianMobile(phone)) {
      setError(MOBILE_HINT)
      return
    }
    if (!consentService) {
      setError('We need your permission to contact you about this repair.')
      return
    }

    setSubmitting(true)
    const result = await createBooking({
      fullName,
      phone,
      email,
      serviceSlug,
      deviceType,
      deviceBrand,
      deviceModel,
      issueSummary,
      mode,
      addressLine: selectedMode.needsAddress ? addressLine : '',
      locality: selectedMode.needsAddress ? locality : '',
      pincode: selectedMode.needsAddress ? pincode.trim() : '',
      slotKey,
      // Literal `true` because the guard above already refuses to submit
      // without it, and the schema types this field as exactly `true`.
      consentService: true,
      consentMarketing,
    })
    setSubmitting(false)

    if (!result.success) {
      setError(result.error)
      return
    }

    /*
     * Attach the precise fix *after* the booking exists, and never await it in a way
     * that could affect the outcome. The booking is already saved and the customer is
     * about to see their reference — a failure to record coordinates must not turn a
     * successful booking into an error message, and the pincode centroid already
     * covers the fallback.
     */
    if (deviceLocation.location && selectedMode.needsAddress) {
      void attachBookingLocation({
        reference: result.data.reference,
        latitude: deviceLocation.location.latitude,
        longitude: deviceLocation.location.longitude,
        accuracyMetres: deviceLocation.location.accuracyMetres,
      })
    }

    setConfirmation({
      reference: result.data.reference,
      slotLabel: result.data.slotLabel,
      duplicate: result.data.duplicate,
    })
    goTo('done')
  }

  /** Single submit path so the Enter key does the same thing as the button. */
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    if (step === 'problem') return submitProblem()
    if (step === 'mode') return submitMode()
    if (step === 'slot') return submitSlot()
    if (step === 'details') void submitBooking()
  }

  /* ------------------------------------------------------------ confirmation */

  if (step === 'done' && confirmation) {
    return (
      <div className="reveal rounded-3xl border border-emerald-200 bg-white p-7 shadow-sm sm:p-10">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
          <IconCheck className="h-7 w-7" />
        </span>
        <h2 className="mt-6 text-2xl font-black tracking-tight text-slate-950">
          {confirmation.duplicate ? 'You already have this slot' : 'Booking request received'}
        </h2>
        <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">
          {confirmation.duplicate ? (
            <>
              We already have a request for this window against your number, so nothing was booked twice. The reference
              is <span className="font-mono font-bold text-slate-900">{confirmation.reference}</span>.
            </>
          ) : (
            <>
              Your reference is <span className="font-mono font-bold text-slate-900">{confirmation.reference}</span>. We
              will confirm your slot shortly — you will hear from us on {phoneDisplay} or WhatsApp.
            </>
          )}
        </p>

        <dl className="mt-7 grid gap-4 rounded-2xl bg-slate-50 p-5 sm:grid-cols-2">
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">Requested window</dt>
            <dd className="mt-1 text-sm font-bold text-slate-900">{confirmation.slotLabel}</dd>
            <dd className="text-sm text-slate-600">{selectedDay?.dayLabel}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">Service option</dt>
            <dd className="mt-1 text-sm font-bold text-slate-900">{selectedMode.title}</dd>
          </div>
        </dl>

        <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-900">
          <strong className="font-bold">This is a request, not a confirmed appointment.</strong> We check bench
          capacity before confirming, so you are never given a slot we cannot honour. Nothing is charged now — you
          approve the cost after we diagnose the device.
        </div>

        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          <a
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-whatsapp-deep px-5 py-3.5 text-sm font-extrabold text-white transition hover:bg-whatsapp-dark"
          >
            <IconWhatsApp className="h-4 w-4" />
            Message us about this booking
          </a>
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 px-5 py-3.5 text-sm font-extrabold text-slate-800 transition hover:bg-slate-50"
          >
            Back to home
          </Link>
        </div>
      </div>
    )
  }

  const currentIndex = STEPS.findIndex((item) => item.id === step)

  /* -------------------------------------------------------------------- flow */

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-label="Book a repair"
      className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
    >
      {/* Progress */}
      <ol className="flex items-center gap-2 text-[11px] font-bold">
        {STEPS.map((item, index) => {
          const done = index < currentIndex
          const active = index === currentIndex
          return (
            <li
              key={item.id}
              aria-current={active ? 'step' : undefined}
              className="flex flex-1 items-center gap-2"
            >
              <span
                className={cn(
                  'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] transition',
                  active && 'bg-brand-700 text-white',
                  done && 'bg-emerald-600 text-white',
                  !active && !done && 'bg-slate-200 text-slate-500'
                )}
              >
                {done ? <IconCheck className="h-3 w-3" /> : index + 1}
              </span>
              <span className={cn('hidden sm:inline', active ? 'text-slate-900' : 'text-slate-500')}>
                {item.label}
                <span className="sr-only">
                  {' '}
                  — step {index + 1} of {STEPS.length}
                  {done ? ', completed' : ''}
                </span>
              </span>
              {index < STEPS.length - 1 ? <span className="h-px flex-1 bg-slate-200" aria-hidden="true" /> : null}
            </li>
          )
        })}
      </ol>

      {/* Step 1 — problem */}
      {step === 'problem' ? (
        <div className="mt-8">
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-black tracking-tight text-slate-950 outline-none">
            What is wrong with the device?
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Pick the closest match. If nothing fits, describe it and we will work it out.
          </p>

          <fieldset className="mt-6">
            <legend className="text-sm font-bold text-slate-900">Device</legend>
            <div className="mt-2.5 grid grid-cols-3 gap-2.5">
              {DEVICE_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className={cn(
                    chipClass,
                    deviceType === option.value
                      ? 'border-brand-600 bg-brand-50 text-brand-800 ring-1 ring-brand-600'
                      : 'border-slate-300 text-slate-700 hover:border-brand-300 hover:bg-slate-50'
                  )}
                >
                  <input
                    type="radio"
                    name="deviceType"
                    value={option.value}
                    checked={deviceType === option.value}
                    onChange={() => setDeviceType(option.value)}
                    className="sr-only"
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="mt-6 block">
            <span className="text-sm font-bold text-slate-900">Service</span>
            <select value={serviceSlug} onChange={(event) => setServiceSlug(event.target.value)} className={inputClass}>
              <option value="">Not sure — I will describe it</option>
              {services.map((service) => (
                <option key={service.slug} value={service.slug}>
                  {service.name} · {service.priceBand}
                </option>
              ))}
            </select>
          </label>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm font-bold text-slate-900">
                Brand <span className="font-medium text-slate-400">(optional)</span>
              </span>
              <select value={deviceBrand} onChange={(event) => setDeviceBrand(event.target.value)} className={inputClass}>
                <option value="">Select brand</option>
                {brands.map((brand) => (
                  <option key={brand} value={brand}>
                    {brand}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-bold text-slate-900">
                Model <span className="font-medium text-slate-400">(optional)</span>
              </span>
              <input
                value={deviceModel}
                onChange={(event) => setDeviceModel(event.target.value)}
                maxLength={120}
                placeholder="e.g. Inspiron 15 3520"
                className={inputClass}
              />
            </label>
          </div>

          <label className="mt-4 block">
            <span className="text-sm font-bold text-slate-900">What is happening?</span>
            <textarea
              value={issueSummary}
              onChange={(event) => setIssueSummary(event.target.value)}
              rows={3}
              maxLength={1000}
              placeholder="e.g. Screen cracked after a fall, display flickers at the bottom."
              className={cn(inputClass, 'resize-y')}
            />
          </label>
        </div>
      ) : null}

      {/* Step 2 — mode */}
      {step === 'mode' ? (
        <div className="mt-8">
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-black tracking-tight text-slate-950 outline-none">
            How would you like it serviced?
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">Doorstep options depend on your pincode.</p>

          <fieldset className="mt-6">
            <legend className="sr-only">Service option</legend>
            <div className="space-y-2.5">
              {MODES.map((option) => {
                const Icon = option.icon
                const active = mode === option.value
                const paused = availability[option.value]?.modeAvailable === false
                return (
                  <label
                    key={option.value}
                    className={cn(
                      'flex items-start gap-3.5 rounded-2xl border p-4 text-left transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-400 has-[:focus-visible]:ring-offset-2',
                      paused
                        ? 'cursor-not-allowed border-slate-200 bg-slate-50 opacity-60'
                        : 'cursor-pointer',
                      active && !paused
                        ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                        : !paused && 'border-slate-200 hover:border-brand-300 hover:bg-slate-50'
                    )}
                  >
                    <input
                      type="radio"
                      name="mode"
                      value={option.value}
                      checked={active}
                      disabled={paused}
                      onChange={() => chooseMode(option.value)}
                      className="sr-only"
                    />
                    <span
                      className={cn(
                        'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
                        active && !paused ? 'bg-brand-700 text-white' : 'bg-slate-100 text-slate-600'
                      )}
                    >
                      <Icon className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-black text-slate-950">
                        {option.title}
                        {paused ? (
                          <span className="ml-2 align-middle text-[10px] font-bold uppercase tracking-wide text-amber-700">
                            Paused
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block text-xs leading-5 text-slate-600">
                        {paused ? 'Not accepting bookings at the moment. Call or WhatsApp us instead.' : option.copy}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          {selectedMode.needsAddress ? (
            <div className="mt-6 rounded-2xl bg-slate-50 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="text-sm font-bold text-slate-900">Pincode</span>
                  <input
                    value={pincode}
                    onChange={(event) => setPincode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    inputMode="numeric"
                    autoComplete="postal-code"
                    placeholder="110059"
                    aria-describedby="pincode-coverage"
                    className={inputClass}
                  />
                  <span id="pincode-coverage" role="status" className="mt-1.5 block text-xs">
                    {!pincodeComplete ? (
                      <span className="text-slate-500">We serve Dwarka, Uttam Nagar, Janakpuri and nearby areas.</span>
                    ) : doorstepAllowed ? (
                      <span className="font-bold text-emerald-700">Covered — {area?.areaName}</span>
                    ) : (
                      <span className="font-bold text-amber-700">
                        Not covered for this option yet. Walk-in is still available.
                      </span>
                    )}
                  </span>
                </label>
                <label className="block">
                  <span className="text-sm font-bold text-slate-900">
                    Locality <span className="font-medium text-slate-400">(optional)</span>
                  </span>
                  <input
                    value={locality}
                    onChange={(event) => setLocality(event.target.value)}
                    maxLength={120}
                    placeholder="e.g. Sewak Park"
                    className={inputClass}
                  />
                </label>
              </div>
              <label className="mt-4 block">
                <span className="text-sm font-bold text-slate-900">Address</span>
                <textarea
                  value={addressLine}
                  onChange={(event) => setAddressLine(event.target.value)}
                  rows={2}
                  maxLength={300}
                  autoComplete="street-address"
                  placeholder="House / flat, building, street"
                  className={cn(inputClass, 'resize-y')}
                />
              </label>

              {/*
                Only offered once the pincode is valid. Asking for a location before we
                know whether we even cover the area would be requesting a permission we
                might have no use for.
              */}
              {pincodeComplete ? (
                <LocationShare
                  location={deviceLocation.location}
                  status={deviceLocation.status}
                  message={deviceLocation.message}
                  onRequest={deviceLocation.request}
                  onClear={deviceLocation.clear}
                  distanceLabel={
                    deviceLocation.location
                      ? formatDistance(
                          haversineKm(WORKSHOP_ORIGIN, {
                            latitude: deviceLocation.location.latitude,
                            longitude: deviceLocation.location.longitude,
                          })
                        )
                      : null
                  }
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Step 3 — slot */}
      {step === 'slot' ? (
        <div className="mt-8">
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-black tracking-tight text-slate-950 outline-none">
            When suits you?
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Mon–Sat, 10:00–20:00. Closed Sunday. Windows shown are for {selectedMode.title.toLowerCase()} — we confirm
            before it is final.
          </p>

          {openDays.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-900">
              No windows are open right now. Please message us on WhatsApp and we will find a time.
            </div>
          ) : (
            <>
              <fieldset className="mt-6">
                <legend className="sr-only">Date</legend>
                <div className="flex gap-2 overflow-x-auto pb-2">
                  {openDays.map((day, index) => (
                    <label
                      key={day.date}
                      className={cn(
                        'shrink-0 cursor-pointer rounded-xl border px-4 py-2.5 text-center transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-400 has-[:focus-visible]:ring-offset-2',
                        dayIndex === index
                          ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                          : 'border-slate-200 hover:border-brand-300 hover:bg-slate-50'
                      )}
                    >
                      <input
                        type="radio"
                        name="bookingDay"
                        value={day.date}
                        checked={dayIndex === index}
                        onChange={() => {
                          setDayIndex(index)
                          setSlotKey('')
                        }}
                        className="sr-only"
                      />
                      <span className="block text-[11px] font-bold text-slate-500">
                        {day.isToday ? 'Today' : day.weekdayLabel}
                      </span>
                      <span className="mt-0.5 block text-sm font-black text-slate-900">{day.dayLabel}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset className="mt-4">
                <legend className="sr-only">Two-hour window</legend>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {selectedDay?.slots.map((slot) => {
                    const isFull = fullSlots.has(slot.key)
                    return (
                      <label
                        key={slot.key}
                        className={cn(
                          chipClass,
                          isFull
                            ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400 line-through'
                            : slotKey === slot.key
                              ? 'border-brand-600 bg-brand-50 text-brand-800 ring-1 ring-brand-600'
                              : 'border-slate-300 text-slate-700 hover:border-brand-300 hover:bg-slate-50'
                        )}
                      >
                        <input
                          type="radio"
                          name="slotKey"
                          value={slot.key}
                          checked={slotKey === slot.key}
                          disabled={isFull}
                          onChange={() => {
                            setSlotKey(slot.key)
                            setError(null)
                          }}
                          className="sr-only"
                        />
                        {slot.label}
                        {isFull ? <span className="mt-0.5 block text-[10px] font-bold">Full</span> : null}
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            </>
          )}
        </div>
      ) : null}

      {/* Step 4 — details */}
      {step === 'details' ? (
        <div className="mt-8">
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-black tracking-tight text-slate-950 outline-none">
            Where should we send the confirmation?
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">Nothing is charged now. You approve the cost after diagnosis.</p>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm font-bold text-slate-900">Your name</span>
              <input
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                maxLength={100}
                autoComplete="name"
                className={inputClass}
              />
            </label>
            <label className="block">
              <span className="text-sm font-bold text-slate-900">Mobile number</span>
              <input
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                placeholder="10-digit mobile"
                className={inputClass}
              />
            </label>
          </div>

          <label className="mt-4 block">
            <span className="text-sm font-bold text-slate-900">
              Email <span className="font-medium text-slate-400">(optional)</span>
            </span>
            <input
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              autoComplete="email"
              maxLength={200}
              className={inputClass}
            />
          </label>

          {/* Itemised consent, not a single bundled checkbox. */}
          <div className="mt-6 space-y-3 rounded-2xl bg-slate-50 p-5">
            <label className="flex cursor-pointer gap-3">
              <input
                type="checkbox"
                checked={consentService}
                onChange={(event) => setConsentService(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-700 focus:ring-brand-500"
              />
              <span className="text-xs leading-5 text-slate-700">
                <strong className="font-bold text-slate-900">Required.</strong> Contact me about this repair — to
                confirm the slot, share the diagnosis and quote, and tell me when the device is ready.
              </span>
            </label>
            <label className="flex cursor-pointer gap-3">
              <input
                type="checkbox"
                checked={consentMarketing}
                onChange={(event) => setConsentMarketing(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-700 focus:ring-brand-500"
              />
              <span className="text-xs leading-5 text-slate-700">
                <strong className="font-bold text-slate-900">Optional.</strong> Send me service reminders and offers.
                You can decline and still book.
              </span>
            </label>
            <p className="border-t border-slate-200 pt-3 text-[11px] leading-4 text-slate-500">
              We use your details only for the purposes you tick above.{' '}
              <Link href="/privacy" className="font-bold text-brand-700 hover:text-brand-900">
                How we handle your data
              </Link>
            </p>
          </div>
        </div>
      ) : null}

      {/* Error + navigation */}
      {error ? (
        <p role="alert" className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}

      <div className="mt-7 flex flex-col-reverse gap-3 border-t border-slate-100 pt-6 sm:flex-row sm:items-center sm:justify-between">
        {currentIndex > 0 ? (
          <button
            type="button"
            onClick={() => goTo(STEPS[currentIndex - 1].id)}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-3 text-sm font-bold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
          >
            <IconArrowLeft className="h-4 w-4" />
            Back
          </button>
        ) : (
          <a
            href={phoneHref}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-3 text-sm font-bold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
          >
            <IconPhone className="h-4 w-4" />
            Rather call? {phoneDisplay}
          </a>
        )}

        <button type="submit" disabled={submitting || (step === 'slot' && !slotKey)} className={primaryButton}>
          {step === 'details' ? (
            submitting ? (
              'Requesting…'
            ) : (
              'Request this slot'
            )
          ) : (
            <>
              Continue
              <IconArrowRight className="h-4 w-4" />
            </>
          )}
        </button>
      </div>
    </form>
  )
}

const primaryButton =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-slate-950 px-6 py-3.5 text-sm font-extrabold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50'
