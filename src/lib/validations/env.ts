import { z } from 'zod'

/**
 * Server-side environment variable validation.
 * Validated at build time and runtime to catch missing configuration early.
 */
/**
 * Only variables the code actually reads belong here.
 *
 * `EVOLUTION_API_URL`, `EVOLUTION_API_KEY` and `ANTHROPIC_API_KEY` were listed
 * for a long time and read by nothing — the WhatsApp integration is Meta Cloud
 * API and the only AI provider is OpenAI. A schema that lists dead variables
 * tells the operator to go and obtain credentials that will change nothing,
 * which is worse than not mentioning them.
 */
const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),

  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_MODEL: z.string().min(1).optional(),
  PUBLIC_CHAT_RATE_LIMIT_SALT: z.string().min(1).optional(),

  ADMIN_ACCESS_CODE: z.string().min(1).optional(),
  ADMIN_SESSION_SECRET: z.string().min(8).optional(),

  // Razorpay payment links. All three required before the console will create a link.
  RAZORPAY_KEY_ID: z.string().min(1).optional(),
  RAZORPAY_KEY_SECRET: z.string().min(1).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1).optional(),

  // Owner alerts. Telegram is the primary channel because it has no messaging
  // window and needs no template approval.
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_CHAT_ID: z.string().min(1).optional(),
  CRON_SECRET: z.string().min(1).optional(),

  // UPI collection. No gateway, so no API keys — just the shop's own address.
  UPI_VPA: z.string().min(3).optional(),
  UPI_PAYEE_NAME: z.string().min(1).optional(),

  // WhatsApp Cloud API. All optional: the site works without WhatsApp, it just
  // cannot confirm bookings or alert the owner.
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1).optional(),
  META_APP_SECRET: z.string().min(1).optional(),
  WHATSAPP_WABA_ID: z.string().min(1).optional(),
  OWNER_ALERT_WHATSAPP: z.string().min(1).optional(),
  WHATSAPP_TEMPLATE_BOOKING_CONFIRMED: z.string().min(1).optional(),
  WHATSAPP_TEMPLATE_BOOKING_CANCELLED: z.string().min(1).optional(),
  WHATSAPP_TEMPLATE_BOOKING_RESCHEDULED: z.string().min(1).optional(),
  WHATSAPP_TEMPLATE_OWNER_ALERT: z.string().min(1).optional(),

  // Still used by the generic n8n relay endpoint, not by the WhatsApp webhook.
  N8N_WEBHOOK_SECRET: z.string().min(1).optional(),
  WEBHOOK_SIGNING_SECRET: z.string().min(1).optional(),
})

const clientEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  NEXT_PUBLIC_BUSINESS_PHONE: z.string().optional(),
})

export type ServerEnv = z.infer<typeof serverEnvSchema>
export type ClientEnv = z.infer<typeof clientEnvSchema>

/**
 * Validates server environment variables.
 * Call this in server-side code to ensure all required env vars are present.
 */
export function validateServerEnv(): ServerEnv {
  const result = serverEnvSchema.safeParse(process.env)
  if (!result.success) {
    const missingVars = result.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`Missing or invalid server environment variables: ${missingVars}`)
  }
  return result.data
}

/**
 * Validates client environment variables.
 */
export function validateClientEnv(): ClientEnv {
  const result = clientEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_BUSINESS_PHONE: process.env.NEXT_PUBLIC_BUSINESS_PHONE,
  })
  if (!result.success) {
    const missingVars = result.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`Missing or invalid client environment variables: ${missingVars}`)
  }
  return result.data
}
