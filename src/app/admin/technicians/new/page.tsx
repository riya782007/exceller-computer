import type { Metadata } from 'next'
import type { ReactElement } from 'react'
import { PageHeader } from '@/components/admin/ui'
import { EMPTY_UNIT, UnitForm } from '../unit-form'

export const metadata: Metadata = { title: 'Add to the team' }

/**
 * One of the two dead links this console has carried since Phase 2. The button existed
 * on the technicians page and went to a 404.
 */
export default function NewUnitPage(): ReactElement {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        eyebrow="Deliver the work"
        title="Add to the team"
        description="A technician on your payroll, or a partner shop you send overflow work to. Both are dispatched the same way."
      />
      <UnitForm initial={EMPTY_UNIT} />
    </div>
  )
}
