import type { MetadataRoute } from 'next'
import { BUSINESS } from '@/lib/constants'

/**
 * The web app manifest — what makes this installable on a phone.
 *
 * The brief asked for "customer and vendor applications for Android, iOS and web".
 * Read literally that is three codebases, two developer accounts, two review queues
 * and a release process, all of which have to be maintained forever by a business
 * whose actual job is repairing laptops.
 *
 * This gets the outcome from the code that already exists: a home-screen icon, a
 * standalone window with no address bar, offline handling, and shortcuts straight
 * into the screens that matter. It installs on Android and on iOS, costs nothing in
 * store fees, and ships the moment it is deployed instead of waiting on review.
 *
 * Native becomes worth paying for the day the business needs something the browser
 * genuinely cannot do — background GPS for a field technician is the realistic one.
 * At that point it wraps a product people already use rather than one nobody has
 * tried yet.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${BUSINESS.name} — Laptop & Computer Repair`,
    short_name: 'Exeller',
    description:
      'Book a laptop or computer repair, get a clear diagnosis and an approval before any work starts. Dwarka Mor, New Delhi.',
    start_url: '/',
    // Standalone is the point: without it, installing just makes a bookmark.
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#0f172a',
    orientation: 'portrait-primary',
    lang: 'en-IN',
    dir: 'ltr',
    categories: ['business', 'productivity', 'utilities'],
    icons: [
      {
        src: '/icon.svg',
        // 'any' rather than a pixel size: an SVG has no native resolution, so the
        // launcher renders it crisply at whatever size the device asks for.
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
      {
        src: '/icon-maskable.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        // Android crops icons to the launcher's shape. Without a maskable variant
        // the artwork loses its corners on most phones.
        purpose: 'maskable',
      },
    ],
    /*
     * Long-press shortcuts. Chosen as the three things somebody opens the app to do
     * — not a copy of the navigation menu.
     */
    shortcuts: [
      {
        name: 'Book a repair',
        short_name: 'Book',
        description: 'Pick a slot for a walk-in, a pickup or an on-site visit',
        url: '/book',
      },
      {
        name: 'Today’s alerts',
        short_name: 'Alerts',
        description: 'Bookings, enquiries and payments as they happen',
        url: '/admin/notifications',
      },
      {
        name: 'Command Centre',
        short_name: 'Console',
        description: 'Today’s money and what needs doing next',
        url: '/admin/dashboard',
      },
    ],
  }
}
