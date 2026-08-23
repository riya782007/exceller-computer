import 'server-only'
import type { WhatsAppCredentials } from './config'

/**
 * Meta WhatsApp Cloud API client.
 *
 * Ported from blythediva-crm and trimmed to what a repair workshop needs:
 * text, template, media and phone-number verification. Broadcasts, interactive
 * lists, reactions and the resumable media upload used for template headers were
 * left behind — none of them serve a booking confirmation, and unused API
 * surface is unused risk.
 *
 * Every function takes a single named-options object rather than positional
 * arguments. That is inherited deliberately: the source repo hit the same
 * swapped-argument bug four times with `(accessToken, phoneNumberId)` vs
 * `(phoneNumberId, accessToken)`. Both are strings, so the compiler could not
 * help and the failure only appeared as a rejection from Meta at runtime.
 */

const META_API_VERSION = 'v21.0'
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`

/** Outbound calls must not hold a serverless function open indefinitely. */
const REQUEST_TIMEOUT_MS = 15_000

export interface MetaSendResult {
  /** Meta's `wamid`, used later to match delivery-status callbacks. */
  messageId: string
}

export interface MetaPhoneInfo {
  id: string
  displayPhoneNumber: string
  verifiedName: string | null
  qualityRating: string | null
}

/**
 * A failed Meta call, carrying the provider's own code.
 *
 * The code matters for one case in particular: 131047 / 131026 mean the message
 * was refused because the 24-hour customer service window has closed, which is a
 * "send a template instead" problem rather than a broken integration. Callers
 * that cannot tell those apart end up logging a scary error for something
 * completely expected.
 */
export class MetaApiError extends Error {
  readonly code: number | null
  readonly status: number

  constructor(message: string, options: { code?: number | null; status: number }) {
    super(message)
    this.name = 'MetaApiError'
    this.code = options.code ?? null
    this.status = options.status
  }

  /** True when Meta refused a free-form message outside the 24-hour window. */
  get needsTemplate(): boolean {
    return this.code === 131047 || this.code === 131026 || this.code === 470
  }
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

async function metaFetch(
  url: string,
  init: { method: 'GET' | 'POST'; accessToken: string; body?: unknown; timeoutMs?: number }
): Promise<unknown> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), init.timeoutMs ?? REQUEST_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(url, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${init.accessToken}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
      signal: controller.signal,
    })
  } catch (caught) {
    if (caught instanceof Error && caught.name === 'AbortError') {
      throw new MetaApiError('WhatsApp did not respond in time.', { status: 504 })
    }
    throw caught
  } finally {
    clearTimeout(timeout)
  }

  const payload: unknown = await response.json().catch(() => null)

  if (!response.ok) {
    const error = getRecord(getRecord(payload)?.error)
    const message = typeof error?.message === 'string' ? error.message : `WhatsApp API error ${response.status}`
    const code = typeof error?.code === 'number' ? error.code : null
    throw new MetaApiError(message, { code, status: response.status })
  }

  return payload
}

/** Reads the `wamid` out of a send response, or fails loudly. */
function readMessageId(payload: unknown): string {
  const messages = getRecord(payload)?.messages
  if (Array.isArray(messages)) {
    const first = getRecord(messages[0])
    if (typeof first?.id === 'string') return first.id
  }
  // A 200 with no id would otherwise be recorded as a delivered message that
  // can never be matched to a status callback.
  throw new MetaApiError('WhatsApp accepted the message but returned no id.', { status: 502 })
}

/* -------------------------------------------------------------------- sending */

export interface SendTextArgs {
  credentials: WhatsAppCredentials
  /** E.164 without the plus, e.g. `919876543210`. */
  to: string
  text: string
  /** Quote an earlier message, so the reply threads in the customer's chat. */
  contextMessageId?: string
  /**
   * Shorter deadline for sends that happen while a customer waits on a form. A
   * booking must not appear to hang for fifteen seconds because Meta is slow.
   */
  timeoutMs?: number
}

/**
 * Sends a free-form text message.
 *
 * Only permitted inside the 24-hour customer service window — that is, when the
 * customer messaged first and recently. Outside it Meta refuses the send and the
 * resulting `MetaApiError.needsTemplate` is true; use `sendTemplate` instead.
 */
export async function sendText(args: SendTextArgs): Promise<MetaSendResult> {
  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: args.to,
    type: 'text',
    text: { body: args.text.slice(0, 4096) },
  }
  if (args.contextMessageId) body.context = { message_id: args.contextMessageId }

  const payload = await metaFetch(`${META_API_BASE}/${args.credentials.phoneNumberId}/messages`, {
    method: 'POST',
    accessToken: args.credentials.accessToken,
    body,
    timeoutMs: args.timeoutMs,
  })

  return { messageId: readMessageId(payload) }
}

export interface SendTemplateArgs {
  credentials: WhatsAppCredentials
  to: string
  /** The approved template's name, exactly as registered with Meta. */
  templateName: string
  /** Meta language code, e.g. `en` or `en_US`. Must match the approved template. */
  language?: string
  /** Ordered substitutions for the template body's {{1}}, {{2}}, … */
  bodyParams?: string[]
  timeoutMs?: number
}

/**
 * Sends an approved message template.
 *
 * This is the only way to open a conversation the customer did not start, or to
 * reach them once the 24-hour window has closed — which is exactly the case for
 * a booking confirmation sent the morning after someone booked at midnight.
 */
export async function sendTemplate(args: SendTemplateArgs): Promise<MetaSendResult> {
  const components =
    args.bodyParams && args.bodyParams.length > 0
      ? [
          {
            type: 'body',
            parameters: args.bodyParams.map((text) => ({ type: 'text', text })),
          },
        ]
      : []

  const payload = await metaFetch(`${META_API_BASE}/${args.credentials.phoneNumberId}/messages`, {
    method: 'POST',
    accessToken: args.credentials.accessToken,
    body: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: args.to,
      type: 'template',
      template: {
        name: args.templateName,
        language: { code: args.language ?? 'en' },
        ...(components.length > 0 ? { components } : {}),
      },
    },
    timeoutMs: args.timeoutMs,
  })

  return { messageId: readMessageId(payload) }
}

export type MediaKind = 'image' | 'document'

export interface SendMediaArgs {
  credentials: WhatsAppCredentials
  to: string
  kind: MediaKind
  /** Public HTTPS URL Meta fetches at send time. */
  link: string
  caption?: string
  /** Documents only — what the file is called in the customer's chat. */
  filename?: string
}

/**
 * Sends an image or a document by public URL. Intended for handing over a GST
 * invoice PDF or a photo of the fault.
 *
 * Audio and video are omitted; the source repo special-cases audio because Meta
 * rejects `caption` and `filename` on it, and there is no reason to carry that
 * trap for a capability nothing here uses.
 */
export async function sendMedia(args: SendMediaArgs): Promise<MetaSendResult> {
  if (!args.link.startsWith('https://')) {
    throw new MetaApiError('WhatsApp media must be served over HTTPS.', { status: 400 })
  }

  const media: Record<string, unknown> = { link: args.link }
  if (args.caption) media.caption = args.caption.slice(0, 1024)
  if (args.kind === 'document' && args.filename) media.filename = args.filename

  const payload = await metaFetch(`${META_API_BASE}/${args.credentials.phoneNumberId}/messages`, {
    method: 'POST',
    accessToken: args.credentials.accessToken,
    body: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: args.to,
      type: args.kind,
      [args.kind]: media,
    },
  })

  return { messageId: readMessageId(payload) }
}

/* ---------------------------------------------------------------- diagnostics */

/**
 * Confirms the credentials actually address a real number, and reports its
 * quality rating. Used by the Settings screen so "connected" is a measured fact
 * rather than an inference from an environment variable being present.
 */
export async function verifyPhoneNumber(credentials: WhatsAppCredentials): Promise<MetaPhoneInfo> {
  const payload = await metaFetch(
    `${META_API_BASE}/${credentials.phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating`,
    { method: 'GET', accessToken: credentials.accessToken }
  )

  const record = getRecord(payload)
  return {
    id: typeof record?.id === 'string' ? record.id : credentials.phoneNumberId,
    displayPhoneNumber: typeof record?.display_phone_number === 'string' ? record.display_phone_number : 'unknown',
    verifiedName: typeof record?.verified_name === 'string' ? record.verified_name : null,
    qualityRating: typeof record?.quality_rating === 'string' ? record.quality_rating : null,
  }
}
