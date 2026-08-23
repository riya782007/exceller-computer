import type { Metadata } from 'next'
import { getAvailabilityByMode, getServiceAreas } from '@/lib/actions/bookings'
import { generateBookingDays } from '@/lib/booking/slots'
import { SERVICES, SUPPORTED_BRANDS } from '@/lib/catalog/services'
import { formatPriceBand } from '@/lib/catalog/format'
import { BUSINESS, siteUrl, whatsappLink } from '@/lib/constants'
import { Container, Section } from '@/components/ui/layout'
import { Breadcrumbs, BreadcrumbsJsonLd } from '@/components/marketing/breadcrumbs'
import { TrustBar } from '@/components/marketing/trust-bar'
import { IconCheck, IconClose } from '@/components/marketing/icons'
import { BookingFlow, type BookingService } from './booking-flow'

export const metadata: Metadata = {
  title: 'Book a Repair — Choose Your Slot',
  description:
    'Book a laptop or computer repair at Exeller Computer. Walk in, request pickup and drop, or have a technician visit. Choose a two-hour window. No payment until after diagnosis.',
  alternates: { canonical: '/book' },
  openGraph: {
    type: 'website',
    locale: 'en_IN',
    siteName: BUSINESS.name,
    title: 'Book a Repair | Exeller Computer',
    description:
      'Pick a two-hour window for walk-in, pickup and drop, or an on-site visit. Nothing is charged until you approve the quote.',
    url: `${siteUrl()}/book`,
  },
}

/** Availability and coverage change constantly, so this must not be cached. */
export const dynamic = 'force-dynamic'

const CRUMBS = [{ label: 'Home', href: '/' }, { label: 'Book a repair' }]

export default async function BookPage() {
  const days = generateBookingDays()

  // Trim the catalog to what the client actually renders, so the full service
  // descriptions and FAQs never reach the browser bundle.
  const services: BookingService[] = SERVICES.map((service) => ({
    slug: service.slug,
    name: service.name,
    priceBand: formatPriceBand(service.priceMin, service.priceMax),
  }))

  const first = days.find((day) => day.slots.length > 0)
  const last = [...days].reverse().find((day) => day.slots.length > 0)

  // Availability is fetched for every service option, not just walk-in, because
  // capacity is per mode: a window that is full for on-site visits can still be
  // open for walk-ins. Fetching one mode meant switching options showed windows
  // the server would then refuse.
  const openAvailability = { fullSlotKeys: [] as string[], modeAvailable: true }
  const [areas, availability] = await Promise.all([
    getServiceAreas(),
    first && last
      ? getAvailabilityByMode(first.slots[0].startIso, last.slots[last.slots.length - 1].endIso)
      : Promise.resolve({
          walk_in: openAvailability,
          pickup_drop: openAvailability,
          on_site: openAvailability,
        }),
  ])

  return (
    <>
      <BreadcrumbsJsonLd items={CRUMBS} />

      <Section className="pb-8 lg:pb-10">
        <Container>
          <Breadcrumbs items={CRUMBS} />
          <div className="mt-6 max-w-3xl">
            <p className="text-xs font-black uppercase tracking-[0.16em] text-brand-700">Book a repair</p>
            <h1 className="mt-3 text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">
              Pick a time. We confirm before it is final.
            </h1>
            <p className="mt-4 text-base leading-7 text-slate-600">
              Four short steps. You will not be asked to pay anything now — we diagnose the device first, then send you
              the cost to approve.
            </p>
          </div>

          <ul className="mt-7 flex flex-wrap gap-x-6 gap-y-2.5 text-sm font-semibold text-slate-700">
            {['No payment until you approve the quote', 'Two-hour windows, Mon–Sat', 'Walk-in, pickup or on-site'].map(
              (item) => (
                <li key={item} className="flex items-center gap-2">
                  <IconCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                  {item}
                </li>
              )
            )}
          </ul>
        </Container>
      </Section>

      <Section className="py-0">
        <Container>
          <div className="grid gap-8 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <BookingFlow
                services={services}
                brands={[...SUPPORTED_BRANDS]}
                days={days}
                areas={areas}
                availability={availability}
                whatsappHref={whatsappLink(`Hi ${BUSINESS.name}, I have just requested a booking.`)}
                phoneDisplay={BUSINESS.phoneDisplay}
                phoneHref={`tel:${BUSINESS.phone}`}
              />
            </div>

            <aside className="lg:col-span-1">
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <h2 className="text-base font-black text-slate-950">What happens next</h2>
                <ol className="mt-4 space-y-4">
                  {[
                    ['We confirm the window', 'We check bench capacity, then confirm on WhatsApp or by phone.'],
                    ['We diagnose the device', 'You get the actual fault and the actual cost — not a guess.'],
                    ['You approve', 'Nothing is repaired and nothing is charged until you say yes.'],
                    ['Collect with the invoice', 'GST invoice and applicable warranty on handover.'],
                  ].map(([title, copy], index) => (
                    <li key={title} className="flex gap-3">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-700 text-[11px] font-black text-white">
                        {index + 1}
                      </span>
                      <span>
                        <span className="block text-sm font-bold text-slate-900">{title}</span>
                        <span className="mt-0.5 block text-xs leading-5 text-slate-600">{copy}</span>
                      </span>
                    </li>
                  ))}
                </ol>

                <div className="mt-6 border-t border-slate-100 pt-5">
                  <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">Workshop hours</p>
                  <p className="mt-2 text-sm text-slate-700">
                    Mon–Sat: {BUSINESS.hours.weekday}
                    <br />
                    <span className="inline-flex items-center gap-1.5 text-slate-500">
                      <IconClose className="h-3 w-3" />
                      Sunday: {BUSINESS.hours.weekend}
                    </span>
                  </p>
                  <address className="mt-4 text-sm not-italic leading-6 text-slate-600">
                    {BUSINESS.address.street}
                    <br />
                    {BUSINESS.address.area}, {BUSINESS.address.city} – {BUSINESS.address.pincode}
                  </address>
                </div>
              </div>
            </aside>
          </div>
        </Container>
      </Section>

      <Section muted className="mt-4">
        <Container>
          <TrustBar />
        </Container>
      </Section>
    </>
  )
}
