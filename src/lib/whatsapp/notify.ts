import 'server-only'
import { BUSINESS } from '@/lib/constants'
import { sendWhatsAppTemplate, sendWhatsAppText, type WhatsAppSendOutcome } from './send'

/**
 * Proactive WhatsApp notifications.
 *
 * THE RULE THAT SHAPES ALL OF THIS
 *
 * WhatsApp only permits a free-form message inside a 24-hour window that opens
 * when the *customer* messages you. Every other message must use a template Meta
 * has approved in advance.
 *
 * That is not a detail — it decides the whole design. A booking made on the
 * website by someone who has never WhatsApp'd the workshop is outside the
 * window, so a plain "your slot is confirmed" is refused by Meta. So is an alert
 * to the owner's own mobile. Notifications are therefore **template-first**, and
 * free-form is only a fallback for the case where the customer happens to have
 * messaged recently.
 *
 * Template names are configuration rather than code because the owner registers
 * them in Meta's console and Meta approves them there; hardcoding a name would
 * mean a deploy every time one was renamed or re-approved in another language.
 *
 * Nothing here throws. A confirmation that fails to send must never undo the
 * booking it was confirming.
 */

/** Notifications happen while someone waits, so they fail fast. */
const NOTIFY_TIMEOUT_MS = 8_000

function templateName(variable: string): string | null {
  const raw = process.env[variable]
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** The owner's personal mobile, which must differ from the business number. */
export function ownerAlertNumber(): string | null {
  const raw = process.env.OWNER_ALERT_WHATSAPP
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  // Alerting the business number from itself is a no-op that looks like a bug,
  // so refuse it rather than sending a message nobody receives.
  const digits = trimmed.replace(/\D/g, '').slice(-10)
  const business = BUSINESS.phone.replace(/\D/g, '').slice(-10)
  if (digits === business) {
    console.error(
      '[whatsapp] OWNER_ALERT_WHATSAPP matches the business number. Set it to the owner\'s personal mobile instead.'
    )
    return null
  }
  return trimmed
}

interface ProactiveInput {
  phone: string
  purpose: string
  /** Env var holding the approved template name for this notification. */
  templateVariable: string
  /** Ordered substitutions for the template body. */
  bodyParams: string[]
  /** Used only when the recipient is inside the 24-hour window. */
  fallbackText: string
}

/**
 * Sends a notification, template first.
 *
 * When no template is configured we still try free-form: for a customer who has
 * just been chatting on WhatsApp that genuinely works, and it means the feature
 * does something useful before the owner has finished Meta's approval process.
 * When it is refused, the outcome says `needs_template` so the caller can say so
 * plainly instead of reporting a generic failure.
 */
async function sendProactive(input: ProactiveInput): Promise<WhatsAppSendOutcome> {
  const template = templateName(input.templateVariable)

  if (template) {
    const result = await sendWhatsAppTemplate({
      phone: input.phone,
      templateName: template,
      bodyParams: input.bodyParams,
      purpose: input.purpose,
      transcriptSummary: input.fallbackText,
      timeoutMs: NOTIFY_TIMEOUT_MS,
    })
    if (result.sent) return result

    // A template that Meta rejects is a configuration problem the owner needs to
    // see, not something to paper over — but try free-form so a customer who is
    // in-window still hears from us.
    console.error(
      `[whatsapp] template "${template}" failed (${input.purpose}): ${result.detail ?? 'unknown'} — trying free-form.`
    )
  }

  return sendWhatsAppText({
    phone: input.phone,
    text: input.fallbackText,
    purpose: input.purpose,
    timeoutMs: NOTIFY_TIMEOUT_MS,
  })
}

/* ------------------------------------------------------------ customer notices */

export interface BookingNotice {
  phone: string
  customerName: string
  reference: string
  /** Already formatted, e.g. `Tue 25 Aug, 14:00 – 16:00`. */
  slotLabel: string
}

/**
 * Tells the customer their requested slot is confirmed.
 *
 * Template body should read roughly:
 *   "Hello {{1}}, your repair slot at Exeller Computer is confirmed for {{2}}.
 *    Reference {{3}}. Reply here if you need to change it."
 */
export async function notifyBookingConfirmed(notice: BookingNotice): Promise<WhatsAppSendOutcome> {
  return sendProactive({
    phone: notice.phone,
    purpose: 'booking_confirmed',
    templateVariable: 'WHATSAPP_TEMPLATE_BOOKING_CONFIRMED',
    bodyParams: [notice.customerName, notice.slotLabel, notice.reference],
    fallbackText:
      `Hello ${notice.customerName}, your repair slot at ${BUSINESS.name} is confirmed for ${notice.slotLabel}. ` +
      `Your reference is ${notice.reference}. Nothing is charged until you approve the quote after we check the device. ` +
      `Reply here if you need to change the time.`,
  })
}

export interface BookingCancellationNotice extends BookingNotice {
  reason: string
}

/** Tells the customer their slot was cancelled, and why. */
export async function notifyBookingCancelled(
  notice: BookingCancellationNotice
): Promise<WhatsAppSendOutcome> {
  return sendProactive({
    phone: notice.phone,
    purpose: 'booking_cancelled',
    templateVariable: 'WHATSAPP_TEMPLATE_BOOKING_CANCELLED',
    bodyParams: [notice.customerName, notice.slotLabel, notice.reason],
    fallbackText:
      `Hello ${notice.customerName}, we are sorry — your ${notice.slotLabel} slot at ${BUSINESS.name} has been ` +
      `cancelled. Reason: ${notice.reason}. Reply here and we will find you another time, or call ${BUSINESS.phoneDisplay}.`,
  })
}

/** Tells the customer their slot moved. */
export async function notifyBookingRescheduled(notice: BookingNotice): Promise<WhatsAppSendOutcome> {
  return sendProactive({
    phone: notice.phone,
    purpose: 'booking_rescheduled',
    templateVariable: 'WHATSAPP_TEMPLATE_BOOKING_RESCHEDULED',
    bodyParams: [notice.customerName, notice.slotLabel, notice.reference],
    fallbackText:
      `Hello ${notice.customerName}, your repair slot at ${BUSINESS.name} has been moved to ${notice.slotLabel}. ` +
      `Reference ${notice.reference}. Reply here if that does not suit you.`,
  })
}

/* --------------------------------------------------- owner alerts (one channel) */

/**
 * WhatsApp as an owner-alert *channel*.
 *
 * Deliberately not the entry point any more. Callers go through
 * `notifyOwner()` in `@/lib/notify/owner`, which tries Telegram first and falls
 * back to here — because Meta refuses a free-form message outside 24 hours of the
 * recipient writing to you, so WhatsApp cannot reach the owner's own mobile until
 * an approved template exists. Making this the only channel meant that until Meta
 * finished a review, nothing reached anybody.
 *
 * Returns `reason: 'not_configured'` rather than a failure when no owner number is
 * set, so the fan-out can tell "switched off" from "tried and could not".
 */
export async function sendOwnerWhatsApp(alert: {
  headline: string
  detail: string
}): Promise<WhatsAppSendOutcome> {
  const phone = ownerAlertNumber()
  if (!phone) {
    return {
      sent: false,
      messageId: null,
      reason: 'not_configured',
      detail: 'OWNER_ALERT_WHATSAPP is not set.',
    }
  }

  return sendProactive({
    phone,
    purpose: 'owner_alert',
    templateVariable: 'WHATSAPP_TEMPLATE_OWNER_ALERT',
    bodyParams: [alert.headline, alert.detail],
    fallbackText: `${alert.headline}\n${alert.detail}`,
  })
}
