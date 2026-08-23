import 'server-only'
import QRCode from 'qrcode'

/**
 * Renders a UPI link as a scannable QR.
 *
 * Generated locally rather than through a QR image service. A hosted generator
 * would mean sending the workshop's VPA, the invoice number and the exact amount
 * to a third party on every page view, and a payment QR is the last thing to fetch
 * from a server someone else controls — a swapped VPA would route a customer's
 * money elsewhere and look completely normal on screen.
 *
 * SVG rather than PNG so it stays sharp when a customer holds a phone up to a
 * monitor at an angle, which is how this is actually used.
 */

/** Medium error correction: still scans with a fingerprint on the screen. */
const ERROR_CORRECTION = 'M' as const

export async function renderUpiQrSvg(upiLink: string, size = 200): Promise<string | null> {
  try {
    return await QRCode.toString(upiLink, {
      type: 'svg',
      errorCorrectionLevel: ERROR_CORRECTION,
      // A tight quiet zone. The default of 4 modules wastes noticeable space at
      // this size, and 1 still scans reliably against the panel background.
      margin: 1,
      width: size,
    })
  } catch (error) {
    // A missing QR is a degraded panel; a thrown error is a blank invoice page.
    console.error('[upi-qr] could not render:', error instanceof Error ? error.message : 'unknown')
    return null
  }
}
