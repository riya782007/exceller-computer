import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import type { UserRole } from '@/types'
import { createAdminClient } from './admin'
import { getCurrentUser } from '@/lib/auth/require-role'

/**
 * Data access for admin console *reads*.
 *
 * WHY THE SERVICE ROLE, AND WHY THIS IS NOT A SECURITY HOLE
 *
 * The owner signs in with a console access code, not a Supabase account, so
 * `auth.uid()` is NULL for them and the Postgres role is `anon`. Every RLS
 * policy on the business tables is written `TO authenticated USING
 * (is_admin())`, so none of them apply — a `SELECT` returns zero rows without
 * raising an error. Pages built on the anon client therefore rendered as an
 * empty list, which reads as "you have no customers" rather than "you cannot
 * see your customers". Writes never had this problem because every server action
 * already used the service role.
 *
 * Authorisation has not been weakened, only moved somewhere that can see the
 * actor. It is enforced twice before any query here runs:
 *
 *   1. `src/middleware.ts` verifies the HMAC-signed session cookie for every
 *      `/admin/*` request and redirects to /login otherwise.
 *   2. `src/app/admin/layout.tsx` resolves the actor and bounces customers.
 *
 * What RLS *did* give us for free was row scoping by role — a technician could
 * only select their assigned jobs. The service role bypasses that, so any page
 * that needs it must filter explicitly on `role`/`userId` from the result below.
 * `scopeToTechnician()` exists so that intent is impossible to miss.
 */
export interface ConsoleReader {
  supabase: SupabaseClient<Database>
  role: UserRole
  /** `profiles.id` for a provisioned staff account; null for the owner access code. */
  userId: string | null
}

export type ConsoleReaderResult =
  | { ready: true; reader: ConsoleReader }
  /** `SUPABASE_SERVICE_ROLE_KEY` is absent, so no console read can be served. */
  | { ready: false; reason: 'not_configured' }
  /** Nobody is signed in. The layout normally prevents this from being reached. */
  | { ready: false; reason: 'no_actor' }

export async function consoleReader(): Promise<ConsoleReaderResult> {
  const actor = await getCurrentUser()
  if (!actor) return { ready: false, reason: 'no_actor' }

  try {
    return {
      ready: true,
      reader: { supabase: createAdminClient(), role: actor.role, userId: actor.userId },
    }
  } catch {
    // createAdminClient throws when the service-role key is missing. Report it
    // rather than letting an admin page crash with a stack trace.
    return { ready: false, reason: 'not_configured' }
  }
}

/**
 * True when rows must be narrowed to the signed-in technician's own work.
 *
 * A technician with no `userId` cannot be scoped safely, so callers must treat
 * that as "show nothing" rather than "show everything" — the failure mode of
 * getting this backwards is one technician reading the whole workshop.
 */
export function scopeToTechnician(reader: ConsoleReader): boolean {
  return reader.role === 'technician'
}

export type AdminReaderResult = ConsoleReaderResult | { ready: false; reason: 'forbidden' }

/**
 * Reader for screens only the owner may see — customers, enquiries, invoices,
 * stock, technicians, conversations.
 *
 * The sidebar hides these from a technician, but hiding a link is not
 * authorisation: the URL can still be typed. Previously RLS was the real gate,
 * because every policy on those tables required `is_admin()`. Moving reads to
 * the service role removes that gate, so the role check has to be reinstated
 * here or a technician could read the whole customer list.
 */
export async function adminConsoleReader(): Promise<AdminReaderResult> {
  const result = await consoleReader()
  if (!result.ready) return result
  if (result.reader.role !== 'admin') return { ready: false, reason: 'forbidden' }
  return result
}
