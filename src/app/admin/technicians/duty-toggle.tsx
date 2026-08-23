'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { cn } from '@/lib/utils'
import { setUnitDuty } from '@/lib/actions/field-units'

/**
 * The on-duty switch.
 *
 * Separate from active/inactive on purpose. "On leave today" and "no longer works here"
 * are different facts, and conflating them means marking somebody inactive for a day off
 * — which removes them from the roster and from every historical report.
 *
 * Going off duty deliberately does not unassign anything. Those jobs are still theirs
 * and still somebody's problem, so the confirmation says how many rather than letting
 * work quietly go dark.
 */
export function DutyToggle({
  unitId,
  onDuty,
  disabled = false,
}: {
  unitId: string
  onDuty: boolean
  disabled?: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  function toggle() {
    setNote(null)
    setError(null)

    startTransition(async () => {
      const result = await setUnitDuty({ unitId, onDuty: !onDuty })
      if (!result.success) {
        setError(result.error)
        return
      }

      if (!result.data.onDuty && result.data.openJobs > 0) {
        setNote(
          `${result.data.openJobs} open job${result.data.openJobs === 1 ? '' : 's'} ${
            result.data.openJobs === 1 ? 'is' : 'are'
          } still assigned to them.`
        )
      }
      router.refresh()
    })
  }

  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        disabled={disabled || pending}
        aria-pressed={onDuty}
        className={cn(
          'inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-50',
          onDuty
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
            : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
        )}
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', onDuty ? 'bg-emerald-500' : 'bg-slate-300')} aria-hidden="true" />
        {pending ? 'Saving…' : onDuty ? 'On duty' : 'Off duty'}
      </button>

      {note ? <p className="mt-1.5 text-[11px] font-semibold leading-4 text-amber-700">{note}</p> : null}
      {error ? <p className="mt-1.5 text-[11px] font-semibold leading-4 text-rose-700">{error}</p> : null}
    </div>
  )
}
