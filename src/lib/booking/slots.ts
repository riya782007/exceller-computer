/**
 * Booking slot engine.
 *
 * Pure and dependency-free so it can run identically in the browser (to render
 * the picker) and on the server (to re-derive what the customer actually asked
 * for). The client sends only an opaque slot *key*; the server resolves that key
 * back into timestamps itself, so a tampered request cannot book outside opening
 * hours, in the past, or months ahead.
 *
 * All wall-clock reasoning is in Asia/Kolkata. India has observed no daylight
 * saving since 1945, so constructing an instant from an IST wall time with a
 * fixed +05:30 offset is safe; reading an instant back uses Intl so it stays
 * correct regardless of where the server runs.
 */

export const BUSINESS_TIME_ZONE = 'Asia/Kolkata'
/** Fixed offset, in minutes, used only when building an instant from a wall time. */
const IST_OFFSET_MINUTES = 330

export const BUSINESS_OPEN_HOUR = 10
export const BUSINESS_CLOSE_HOUR = 20
export const SLOT_LENGTH_HOURS = 2
/** Sunday. The workshop is closed; capacity throttling handles everything else. */
const CLOSED_WEEKDAY = 0

/** A customer cannot book a window starting sooner than this. */
export const MIN_LEAD_MINUTES = 120
/** How far ahead the picker offers, in days including today. */
export const BOOKING_HORIZON_DAYS = 14

export interface Slot {
  /** Stable IST-local identifier, e.g. `2026-08-24T10:00`. The only value the client sends back. */
  key: string
  startIso: string
  endIso: string
  /** e.g. `10:00 – 12:00` */
  label: string
}

export interface BookingDay {
  /** IST calendar date, `YYYY-MM-DD`. */
  date: string
  /** e.g. `Mon` */
  weekdayLabel: string
  /** e.g. `24 Aug` */
  dayLabel: string
  isToday: boolean
  isClosed: boolean
  /** Empty when closed, or when every window has already passed. */
  slots: Slot[]
}

interface IstParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Reads an instant as Asia/Kolkata wall-clock components. */
function toIstParts(instant: Date): IstParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(instant)

  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? '0')
  // Intl can render midnight as hour 24 in some engines.
  const hour = read('hour') % 24

  return { year: read('year'), month: read('month'), day: read('day'), hour, minute: read('minute') }
}

/** The IST calendar date of an instant, as `YYYY-MM-DD`. */
export function istDateKey(instant: Date): string {
  const { year, month, day } = toIstParts(instant)
  return `${year}-${pad(month)}-${pad(day)}`
}

/** Weekday (0 = Sunday) for an IST calendar date. */
function weekdayOf(dateKey: string): number {
  const [year, month, day] = dateKey.split('-').map(Number)
  // Midday avoids any edge effects from the offset arithmetic.
  return new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay()
}

/** Builds the UTC instant for an IST wall time on a given IST date. */
function instantFor(dateKey: string, hour: number): Date {
  const [year, month, day] = dateKey.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day, hour, 0) - IST_OFFSET_MINUTES * MINUTE_MS)
}

/** Shifts an IST date key by whole days. */
function addDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS)
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
}

/** The opening hours of a day, as start hours. 10, 12, 14, 16, 18. */
function slotHours(): number[] {
  const hours: number[] = []
  for (let hour = BUSINESS_OPEN_HOUR; hour + SLOT_LENGTH_HOURS <= BUSINESS_CLOSE_HOUR; hour += SLOT_LENGTH_HOURS) {
    hours.push(hour)
  }
  return hours
}

export function slotKeyFor(dateKey: string, hour: number): string {
  return `${dateKey}T${pad(hour)}:00`
}

function buildSlot(dateKey: string, hour: number): Slot {
  const start = instantFor(dateKey, hour)
  const end = instantFor(dateKey, hour + SLOT_LENGTH_HOURS)
  return {
    key: slotKeyFor(dateKey, hour),
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    label: `${pad(hour)}:00 – ${pad(hour + SLOT_LENGTH_HOURS)}:00`,
  }
}

/**
 * Resolves a client-supplied key into real timestamps, or null when the key is
 * malformed or not actually bookable. This is the server's trust boundary: it
 * never accepts timestamps from the client.
 */
export function resolveSlot(key: string, now: Date = new Date()): Slot | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):00$/.exec(key)
  if (!match) return null

  const [, year, month, day, hourText] = match
  const dateKey = `${year}-${month}-${day}`
  const hour = Number(hourText)

  // Reject a date that does not exist, e.g. 2026-02-31.
  const [y, m, d] = [Number(year), Number(month), Number(day)]
  const probe = new Date(Date.UTC(y, m - 1, d))
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null

  if (!slotHours().includes(hour)) return null
  if (weekdayOf(dateKey) === CLOSED_WEEKDAY) return null

  const slot = buildSlot(dateKey, hour)
  const start = new Date(slot.startIso).getTime()

  if (start < now.getTime() + MIN_LEAD_MINUTES * MINUTE_MS) return null

  // The picker offers `BOOKING_HORIZON_DAYS` days *including today*, so the last
  // bookable day is today + (horizon - 1). Using the horizon directly here would
  // accept one day beyond anything the UI ever renders.
  const lastDay = addDays(istDateKey(now), BOOKING_HORIZON_DAYS - 1)
  const horizonEnd = instantFor(lastDay, BUSINESS_CLOSE_HOUR).getTime()
  if (start > horizonEnd) return null

  return slot
}

/**
 * The days and windows the picker should offer. Past and too-soon windows are
 * omitted rather than shown disabled, so the customer is never invited to pick
 * something that will be rejected.
 */
export function generateBookingDays(now: Date = new Date(), horizonDays: number = BOOKING_HORIZON_DAYS): BookingDay[] {
  const todayKey = istDateKey(now)
  const earliest = now.getTime() + MIN_LEAD_MINUTES * MINUTE_MS
  const days: BookingDay[] = []

  for (let offset = 0; offset < horizonDays; offset += 1) {
    const dateKey = addDays(todayKey, offset)
    const [, month, day] = dateKey.split('-').map(Number)
    const weekday = weekdayOf(dateKey)
    const isClosed = weekday === CLOSED_WEEKDAY

    const slots = isClosed
      ? []
      : slotHours()
          .map((hour) => buildSlot(dateKey, hour))
          .filter((slot) => new Date(slot.startIso).getTime() >= earliest)

    days.push({
      date: dateKey,
      weekdayLabel: WEEKDAY_LABELS[weekday],
      dayLabel: `${day} ${MONTH_LABELS[month - 1]}`,
      isToday: dateKey === todayKey,
      isClosed,
      slots,
    })
  }

  return days
}

/** Human-readable window for confirmations and the admin queue. */
export function formatSlotRange(startIso: string, endIso: string): string {
  const start = toIstParts(new Date(startIso))
  const end = toIstParts(new Date(endIso))
  const weekday = WEEKDAY_LABELS[weekdayOf(`${start.year}-${pad(start.month)}-${pad(start.day)}`)]
  return `${weekday} ${start.day} ${MONTH_LABELS[start.month - 1]}, ${pad(start.hour)}:00 – ${pad(end.hour)}:00`
}
