import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { resultReviewer, reviewResults, signedDraft } from '../domain/outcomes'
import type { Review, Work } from '../domain/types'
import type { PageProps } from './shared'
import { ArrowUpRight, ChevronDown } from './Icons'
import './record-outcome.css'

type Props = Pick<PageProps, 'brand' | 'actor' | 'run' | 'notify' | 'openRecord'> & {
  task?: Work
  review: Review
  now: string
  display?: { results: Result[]; heading: ReactNode; summary: (result: Result) => ReactNode }
}
type Result = ReturnType<typeof reviewResults>[number]

export function RecordOutcome({ brand, actor, run, notify, openRecord, task, review, now, display }: Props) {
  const [editing, setEditing] = useState<'new' | Result>()
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const signed = signedDraft(review, task)
  if (!signed) return null
  const results = display?.results ?? reviewResults(brand, review, now)
  const canWrite = resultReviewer(brand, actor)
  if (!canWrite && !results.length) return display?.heading ?? null
  const correction = editing === 'new' ? undefined : editing
  const m = correction?.measurement
  const dates = { type: 'date', max: now.slice(0, 10) }
  const followUp = { ...dates, min: signed.at.slice(0, 10), required: true }
  const fixed = !!correction
  function close() {
    setEditing(undefined)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const args: Record<string, string | number> = {}
    for (const input of e.currentTarget.querySelectorAll('input')) {
      if (input.value.trim()) args[input.name] = input.type === 'number' ? input.valueAsNumber : input.value
    }
    if (m && args.publishedAt === m.publishedAt.slice(0, 10)) args.publishedAt = m.publishedAt
    setBusy(true)
    try {
      const receipt = await run('record_result', {
        ...args,
        ...(task && { workId: task.id }),
        reviewId: review.id,
        reviewVersion: review.version,
        baseVersion: correction?.entry.version,
      })
      close()
      notify(
        receipt.status === 'unchanged'
          ? 'Result already recorded'
          : fixed
            ? 'Result corrected'
            : 'Result recorded',
      )
    } catch {
      // The shared client displays the error. Leave the form intact for retry.
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <section className="work-measurements" aria-label="Measured results">
      <div className="work-actions">
        {display?.heading ?? (results.length > 0 && <h3>Measured results · Draft v{signed.version}</h3>)}
        {canWrite && !editing && (
          <button
            ref={trigger}
            className={display ? 'btn' : 'bb-text'}
            type="button"
            onClick={() => setEditing('new')}
          >
            {display ? 'Record result' : 'Add metrics manually'}
          </button>
        )}
      </div>
      {results.map((result) => (
        <div className="work-measurement" key={result.entry.id}>
          {display ? display.summary(result) : <p>{result.summary}</p>}
          <small>
            {result.measurement.publicationId} · {result.entry.updatedBy?.name} · v{result.entry.version}
            {result.entry.signal.expiresAt <= now && ' · Expired'}
          </small>
          <div className="work-actions">
            {result.publicationUrl && (
              <a className="bb-text" href={result.publicationUrl} rel="noopener noreferrer" target="_blank">
                View publication <ArrowUpRight size={14} />
              </a>
            )}
            {openRecord && (
              <button className="bb-text" type="button" onClick={() => openRecord(result.entry.id)}>
                Open evidence
              </button>
            )}
            {canWrite && !editing && (!result.entry.locked || actor.role === 'owner') && (
              <button className="bb-text" type="button" onClick={() => setEditing(result)}>
                Correct result
              </button>
            )}
          </div>
        </div>
      ))}
      {editing && canWrite && (
        <form className="work-compose work-options" onSubmit={submit}>
          <small>
            {fixed
              ? 'Corrections keep the previous measurement in history.'
              : 'Enter observed counts for the approved draft. This saves evidence in Learnings and leaves guidance unchanged.'}{' '}
            Dates use UTC and include both days.
          </small>
          <div className="work-measure-fields">
            <label>
              Channel
              <input
                autoFocus={!fixed}
                name="channel"
                required
                readOnly={fixed || !!review.social}
                maxLength={64}
                defaultValue={m?.channel ?? review.social?.platform}
              />
            </label>
            <label>
              Published on
              <input name="publishedAt" {...followUp} defaultValue={m?.publishedAt.slice(0, 10)} />
            </label>
          </div>
          <label>
            Publication URL or ID
            <input
              name="publicationId"
              required
              readOnly={fixed}
              maxLength={500}
              defaultValue={m?.publicationId}
            />
          </label>
          <div className="work-measure-fields">
            <label>
              Metric
              <input
                name="metric"
                required
                readOnly={fixed}
                maxLength={64}
                placeholder="e.g. Bookings"
                defaultValue={m?.metric}
              />
            </label>
            <label>
              Count
              <input autoFocus={fixed} name="count" type="number" min={0} required defaultValue={m?.count} />
            </label>
            <label>
              Follow-up start
              <input name="windowStart" {...followUp} readOnly={fixed} defaultValue={m?.windowStart} />
            </label>
            <label>
              Follow-up end
              <input name="windowEnd" {...followUp} readOnly={fixed} defaultValue={m?.windowEnd} />
            </label>
          </div>
          <label>
            Measurement source
            <input
              name="source"
              required
              maxLength={500}
              placeholder="Report name, ID or URL"
              defaultValue={m?.source}
            />
          </label>
          <details open={fixed}>
            <summary>
              Audience, baseline and cost (optional) <ChevronDown size={14} />
            </summary>
            <div className="work-measure-fields">
              <label>
                Audience
                <input name="audience" maxLength={160} defaultValue={m?.audience} />
              </label>
              <label>
                Follow-up denominator
                <input name="denominator" type="number" min={1} defaultValue={m?.denominator} />
              </label>
              <label>
                Baseline start
                <input name="baselineStart" {...dates} defaultValue={m?.baselineStart} />
              </label>
              <label>
                Baseline end
                <input name="baselineEnd" {...dates} defaultValue={m?.baselineEnd} />
              </label>
              <label>
                Baseline count
                <input name="baselineCount" type="number" min={0} defaultValue={m?.baselineCount} />
              </label>
              <label>
                Baseline denominator
                <input
                  name="baselineDenominator"
                  type="number"
                  min={1}
                  defaultValue={m?.baselineDenominator}
                />
              </label>
              <label>
                Cost
                <input name="cost" type="number" min={0} step="any" defaultValue={m?.cost} />
              </label>
              <label>
                Currency
                <input name="currency" maxLength={3} placeholder="e.g. USD" defaultValue={m?.currency} />
              </label>
            </div>
            <label>
              Public URL for a publication ID
              <input name="url" type="url" maxLength={1000} defaultValue={m?.url} />
            </label>
          </details>
          <div className="work-actions">
            <button className="btn primary" disabled={busy}>
              {fixed ? 'Save correction' : 'Save result'}
            </button>
            <button className="btn" type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  )
  if (display || results.length) return content
  return (
    <details className="work-context">
      <summary>
        Performance after publication (optional) <ChevronDown size={15} />
      </summary>
      <small>
        After publication, you can add measured counts from a report. This doesn’t change the task or its
        approval.
      </small>
      {content}
    </details>
  )
}
