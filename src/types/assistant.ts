/**
 * Types shared between the public assistant UI and the server that feeds it.
 *
 * Deliberately a standalone module: `src/lib/ai/public-chat.ts` imports the
 * service-role Supabase client and the whole service catalog, so a client
 * component importing types from there is one accidental value-import away from
 * shipping server credentials to the browser.
 */
export const PUBLIC_CHAT_LANGUAGES = ['en', 'hi', 'hinglish'] as const
export type PublicChatLanguage = (typeof PUBLIC_CHAT_LANGUAGES)[number]

export interface PublicAgentOffer {
  id: string
  title: string
  summary: string
  priceNote: string | null
  imageUrl: string | null
  paymentUrl: string | null
  serviceSlug: string | null
  ctaLabel: string
}

export interface VisitorRecommendation extends PublicAgentOffer {
  serviceHref: string | null
}

/**
 * Duplicated from the `service_mode` database enum rather than imported, to keep
 * this module free of any import that could drag server code into the browser
 * bundle. Three values that have not changed since the booking migration.
 */
export type ServiceModeValue = 'walk_in' | 'pickup_drop' | 'on_site'

/** A real catalog price band the agent showed. Never model-generated. */
export interface AgentQuote {
  serviceSlug: string
  serviceName: string
  priceMin: number
  priceMax: number
  turnaroundHours: number
  warrantyMonths: number
}

/**
 * A slot the agent put forward. Deliberately *not* a booking: the visitor
 * confirms it themselves, so the agent can never commit the bench on the
 * strength of untrusted conversation text.
 */
export interface AgentBookingProposal {
  slotKey: string
  slotLabel: string
  mode: ServiceModeValue
  serviceSlug: string | null
  serviceName: string | null
}

/** Everything the chat widget may render beyond the reply text. */
export interface AgentTurnExtras {
  quote: AgentQuote | null
  proposal: AgentBookingProposal | null
  escalated: boolean
}
