'use client'

import { useMemo, useState, useTransition } from 'react'
import { cn } from '@/lib/utils'
import { formatCurrency } from '@/lib/utils'
import { allocatePart, returnPart } from '@/lib/actions/job-parts'
import { canAllocateParts } from '@/lib/utils/job-status'
import type { JobStatus } from '@/types'
import { IconBox, IconCheck, IconClose, IconPlus } from '@/components/admin/icons'

/**
 * Parts fitted to this job.
 *
 * Until now the workshop had nowhere to record this, so it went into a free-text
 * notes field — the placeholder on that field still reads "Parts used". The cost of
 * that was real: stock never moved, so the count was fiction after the first
 * repair, and the shop promised screens it had already fitted.
 */

export interface StockOption {
  id: string
  name: string
  sku: string
  quantity: number
  sellingPrice: number
}

export interface FittedPart {
  id: string
  itemId: string
  name: string
  sku: string
  quantity: number
  unitPrice: number
  /** Null for rows created before cost was captured. */
  costPrice: number | null
  when: string
}

interface PartsPanelProps {
  jobId: string
  status: JobStatus
  fitted: FittedPart[]
  stock: StockOption[]
}

export function PartsPanel({ jobId, status, fitted, stock }: PartsPanelProps) {
  const [filter, setFilter] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [quantity, setQuantity] = useState('1')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const allowed = canAllocateParts(status)

  const matches = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase('en-IN')
    // Out-of-stock items are hidden rather than shown disabled: the database will
    // refuse them anyway, and a list of things you cannot pick is just noise.
    const available = stock.filter((item) => item.quantity > 0)
    if (needle.length === 0) return available.slice(0, 8)
    return available
      .filter(
        (item) =>
          item.name.toLocaleLowerCase('en-IN').includes(needle) ||
          item.sku.toLocaleLowerCase('en-IN').includes(needle)
      )
      .slice(0, 8)
  }, [filter, stock])

  const selected = selectedId ? stock.find((item) => item.id === selectedId) ?? null : null

  const revenue = fitted.reduce((sum, part) => sum + part.quantity * part.unitPrice, 0)
  const knownCost = fitted
    .filter((part) => part.costPrice !== null)
    .reduce((sum, part) => sum + part.quantity * (part.costPrice ?? 0), 0)
  const unknownCostLines = fitted.filter((part) => part.costPrice === null).length

  function fit() {
    setError(null)
    setNotice(null)
    if (!selectedId) {
      setError('Choose a part from stock first.')
      return
    }

    startTransition(async () => {
      const result = await allocatePart({ jobId, itemId: selectedId, quantity })
      if (!result.success) {
        setError(result.error)
        return
      }
      setNotice(`${selected?.name ?? 'Part'} fitted and taken out of stock.`)
      setSelectedId(null)
      setQuantity('1')
      setFilter('')
    })
  }

  function takeBack(part: FittedPart) {
    setError(null)
    setNotice(null)
    startTransition(async () => {
      const result = await returnPart({ allocationId: part.id, jobId, itemId: part.itemId })
      if (!result.success) {
        setError(result.error)
        return
      }
      setNotice(`${part.name} returned to stock.`)
    })
  }

  return (
    <section className={cn('rounded-2xl border border-slate-200 bg-white shadow-sm', pending && 'opacity-70')}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
        <div className="flex items-center gap-2">
          <IconBox className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-bold text-slate-900">Parts fitted</h2>
        </div>
        {fitted.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="text-slate-500">
              Charging <strong className="font-bold text-slate-900">{formatCurrency(revenue)}</strong>
            </span>
            {/*
              Margin is only shown when every fitted part has a known cost.
              A confident-looking figure computed from partial data is worse than
              no figure — the owner would price future jobs against it.
            */}
            {unknownCostLines === 0 && knownCost > 0 ? (
              <span className="text-slate-500">
                Parts margin{' '}
                <strong className={cn('font-bold', revenue - knownCost >= 0 ? 'text-emerald-700' : 'text-rose-700')}>
                  {formatCurrency(revenue - knownCost)}
                </strong>
              </span>
            ) : unknownCostLines > 0 ? (
              <span className="text-slate-400">
                Margin unavailable — {unknownCostLines} part{unknownCostLines === 1 ? '' : 's'} fitted before cost was
                recorded
              </span>
            ) : null}
          </div>
        ) : null}
      </header>

      {/* ---------------------------------------------------------------- fitting */}
      {allowed ? (
        <div className="border-b border-slate-100 p-6">
          <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">Fit a part from stock</p>

          <input
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value)
              setSelectedId(null)
            }}
            placeholder="Search by name or SKU…"
            className="mt-2.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
          />

          {matches.length === 0 ? (
            <p className="mt-3 text-xs italic text-slate-500">
              {stock.some((item) => item.quantity > 0)
                ? 'Nothing in stock matches that.'
                : 'Nothing is in stock. Add stock before fitting parts.'}
            </p>
          ) : (
            <ul className="mt-2.5 space-y-1.5">
              {matches.map((item) => {
                const isSelected = selectedId === item.id
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      aria-pressed={isSelected}
                      className={cn(
                        'flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition',
                        isSelected
                          ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                          : 'border-slate-200 hover:border-brand-300 hover:bg-slate-50'
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-bold text-slate-900">{item.name}</span>
                        <span className="mt-0.5 block font-mono text-[10px] text-slate-500">{item.sku}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-xs font-bold text-slate-900">
                          {formatCurrency(item.sellingPrice)}
                        </span>
                        {/* Stock level shown at the point of choosing, so nobody
                            picks the last unit and then gets refused. */}
                        <span
                          className={cn(
                            'mt-0.5 block text-[10px] font-semibold',
                            item.quantity <= 2 ? 'text-amber-700' : 'text-slate-500'
                          )}
                        >
                          {item.quantity} in stock
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {selected ? (
            <div className="mt-3 flex flex-wrap items-end gap-2.5 rounded-lg bg-slate-50 p-3">
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600">Quantity</span>
                <input
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  inputMode="numeric"
                  className="mt-1 w-20 rounded-lg border border-slate-300 px-2.5 py-2 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
              </label>
              <p className="flex-1 text-[11px] leading-4 text-slate-600">
                Fitting <strong className="font-bold text-slate-900">{selected.name}</strong> at{' '}
                {formatCurrency(selected.sellingPrice)} each. This comes out of stock immediately.
              </p>
              <button
                type="button"
                disabled={pending}
                onClick={fit}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
              >
                <IconPlus className="h-3.5 w-3.5" />
                {pending ? 'Fitting…' : 'Fit part'}
              </button>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="mt-3 text-[11px] font-semibold leading-4 text-rose-600">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
              <IconCheck className="h-3.5 w-3.5 shrink-0" />
              {notice}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="border-b border-slate-100 px-6 py-4">
          {/*
            The database enforces this too. Explaining it here means the owner
            understands the rule instead of meeting an error he cannot act on.
          */}
          <p className="text-xs leading-5 text-slate-600">
            Parts can be fitted once the customer has approved the quote. Move this job to{' '}
            <strong className="font-bold text-slate-900">Approved</strong> first — committing stock to work nobody has
            agreed to pay for is how parts go missing.
          </p>
          {error ? (
            <p role="alert" className="mt-2 text-[11px] font-semibold text-rose-600">
              {error}
            </p>
          ) : null}
        </div>
      )}

      {/* ---------------------------------------------------------------- fitted */}
      <div className="p-6">
        {fitted.length === 0 ? (
          <p className="text-xs italic text-slate-400">No parts recorded against this job yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {fitted.map((part) => (
              <li key={part.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900">
                    {part.quantity} × {part.name}
                    <span className="ml-2 font-medium text-slate-500">{formatCurrency(part.unitPrice)} each</span>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-slate-500">
                    <span className="font-mono">{part.sku}</span>
                    <span>{part.when}</span>
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs font-bold text-slate-900">
                    {formatCurrency(part.quantity * part.unitPrice)}
                  </span>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => takeBack(part)}
                    aria-label={`Return ${part.name} to stock`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                  >
                    <IconClose className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
