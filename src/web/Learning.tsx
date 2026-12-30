import { useState, type FormEvent, type ReactNode } from 'react'
import { correction, corrections, existingLearning, resultGroups, scopeNames } from '../domain/learning'
import { currentRecords } from '../domain/knowledge'
import { citedMeasurements, resultReviewer } from '../domain/outcomes'
import type { Learning, Review } from '../domain/types'
import {
  canAdaptLearning,
  eligibleLearner,
  learningMode,
  learningQueue,
  liveClaim,
} from '../domain/learningQueue'
import { SaveTest, TestList } from './CorrectionTests'
import { correctionTests } from '../domain/correctionTests'
import { learningSuggestion } from './learningSuggestion'
import {
  ArrowRight,
  BookOpen,
  Bot,
  Lightbulb,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock3,
  MessageSquare,
  Settings2,
} from './Icons'
import type { PageProps } from './shared'
import './learning.css'

type Props = Pick<PageProps, 'actor' | 'brand' | 'run' | 'notify' | 'openItem' | 'openRecord'>
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
function original(p: Props, r: Review): Learning {
  const task = p.brand.work.find((w) => w.id === r.workId)
  return {
    kind: 'correction',
    review: { id: r.id, version: r.version },
    scope: r.social?.platform ?? (task?.search ? 'search' : 'brand'),
  }
}

type Progress = { status: string; automatic: boolean }

function learningProgress(brand: Props['brand'], now: string) {
  const progress = new Map<string, Progress>()
  const state = brand.learningAutomation
  if (!state || state.mode === 'paused') return progress
  const agent = brand.agents.find((a) => a.id === state.agentId && eligibleLearner(a))
  if (!agent) return progress
  const jobs = learningQueue(brand, now)
  const active = liveClaim(brand, now, jobs)
  const adapt = state.mode === 'adapt' && canAdaptLearning(brand)
  for (const job of jobs) {
    progress.set(job.id, {
      status: active?.key === job.key ? agent.name + ' is checking this' : 'Queued for ' + agent.name,
      automatic: adapt && !job.revision && job.learning.scope !== 'brand',
    })
  }
  return progress
}

function Suggest({
  p,
  learning,
  revise,
  draft,
  progress,
}: {
  p: Props
  learning: Learning
  revise?: Review
  draft?: ReturnType<typeof learningSuggestion>
  progress?: Progress
}) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const prior = existingLearning(p.brand, learning)
  if (progress && !revise && !prior)
    return (
      <div className="learn-progress">
        <strong>
          <Bot size={16} /> {progress.status}
        </strong>
        <p>
          {progress.automatic
            ? 'Your agent can save a new channel guideline directly to the Book.'
            : 'If your agent finds a useful pattern, it will send a guideline to Reviews.'}
        </p>
      </div>
    )
  if (!revise && prior && prior.status !== 'declined')
    return (
      <button className="learn-link" onClick={() => p.openItem({ kind: 'reviews', id: prior.id })}>
        {prior.status === 'approved' || prior.status === 'applied'
          ? 'View guideline decision'
          : 'View proposal'}{' '}
        <ArrowRight size={14} />
      </button>
    )
  if (!resultReviewer(p.brand, p.actor)) return null
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setError('')
    setBusy(true)
    const { title, body, reason, scope } = Object.fromEntries(new FormData(e.currentTarget))
    try {
      const result = await p.run('propose_learning', {
        title: title ?? draft?.title,
        body: body ?? draft?.body,
        reason: reason ?? draft?.reason,
        learning: { ...learning, scope: scope ?? learning.scope },
        ...(revise && { id: revise.id, version: revise.version }),
      })
      p.notify('Guideline sent to Reviews')
      p.openItem({ kind: 'reviews', id: result.id })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit this guideline.')
    } finally {
      setBusy(false)
    }
  }
  if (draft)
    return (
      <form className="learn-suggestion learn-form" onSubmit={submit}>
        <div className="learn-heading">
          <strong>
            <Lightbulb size={16} /> Suggested test
          </strong>
          <button
            type="button"
            className="learn-link"
            disabled={busy}
            onClick={() => {
              setError('')
              setEditing(!editing)
            }}
          >
            {editing ? 'Cancel' : 'Edit'}
          </button>
        </div>
        {editing ? (
          <>
            <label>
              Title
              <input name="title" required maxLength={120} defaultValue={draft.title} />
            </label>
            <label>
              What should agents try?
              <textarea name="body" rows={4} required maxLength={600} defaultValue={draft.body} />
            </label>
          </>
        ) : (
          <div>
            <strong>{draft.title}</strong>
            <p>{draft.body}</p>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Submitting…' : 'Send for review'} <ArrowRight size={15} />
        </button>
      </form>
    )
  return (
    <details className="learn-form">
      <summary>
        <Lightbulb size={16} />
        {revise ? 'Revise guideline' : 'Remember this correction'}
      </summary>
      <form onSubmit={submit}>
        <label>
          Guideline title
          <input
            name="title"
            required
            maxLength={120}
            defaultValue={revise?.record.title}
            placeholder={revise ? undefined : 'Opening line'}
          />
        </label>
        {revise ? (
          <p>Applies to {scopeNames[learning.scope]}</p>
        ) : (
          <label>
            Apply to
            <select name="scope" defaultValue={learning.scope}>
              {Object.entries(scopeNames).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          What should agents do next time?
          <textarea
            name="body"
            rows={3}
            maxLength={600}
            required
            defaultValue={revise?.record.body}
            placeholder={
              revise ? undefined : 'Lead with the customer’s problem. Avoid “unlock” in the opening.'
            }
          />
        </label>
        <label>
          Reason for reviewers
          <textarea
            name="reason"
            rows={2}
            required
            maxLength={600}
            defaultValue={revise?.body}
            placeholder={revise ? undefined : 'Why should this apply beyond this draft?'}
          />
        </label>
        <p>Once approved, the title and instruction go into the Brand Book. The reason stays in Reviews.</p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Submitting…' : 'Send for review'}
        </button>
      </form>
    </details>
  )
}

export function ReviewLearning({ p, review, now }: { p: Props; review: Review; now: string }) {
  const learning = review.learning
  if (!learning) {
    if (!correction(review) || !corrections(p.brand).some((r) => r.id === review.id)) return null
    return (
      <Suggest
        p={p}
        learning={original(p, review)}
        progress={learningProgress(p.brand, now).get(review.id)}
      />
    )
  }
  const source = learning.kind === 'correction' && p.brand.reviews.find((r) => r.id === learning.review.id)
  return (
    <section className="learn-proof">
      <h3>Applies to {scopeNames[learning.scope]}</h3>
      {source && learning.kind === 'correction' && (
        <button className="btn" onClick={() => p.openItem({ kind: 'reviews', id: source.id })}>
          Original review · v{learning.review.version} <ArrowRight size={14} />
        </button>
      )}
      {learning.kind === 'results' && (
        <Measurements p={p} rows={citedMeasurements(p.brand, learning.results, now)} />
      )}
      {review.status === 'changes_requested' && <Suggest p={p} learning={learning} revise={review} />}
      {review.resultId && p.openRecord && (
        <button className="btn" onClick={() => p.openRecord?.(review.resultId)}>
          <BookOpen size={15} /> Open guideline
        </button>
      )}
    </section>
  )
}

function Measurements({ p, rows }: { p: Props; rows: ReturnType<typeof citedMeasurements> }) {
  if (!rows.length) return null
  const count = (n: number, d?: number) => n.toLocaleString() + (d ? ' / ' + d.toLocaleString() : '')
  const range = (start?: string, end?: string) => (start === end ? start : start + ' – ' + end)
  const buttons = rows.map(({ id, version, m }) => (
    <button key={id} type="button" onClick={() => p.openRecord?.(id)}>
      <strong>
        {m.publicationId} · v{version}
      </strong>
      <span>
        {m.baselineCount === undefined
          ? 'Baseline unknown'
          : 'Baseline · ' +
            range(m.baselineStart, m.baselineEnd) +
            ' · ' +
            count(m.baselineCount, m.baselineDenominator)}
      </span>
      <span>
        {range(m.windowStart, m.windowEnd)} · {count(m.count, m.denominator)} {m.metric}
      </span>
      <small>{m.source}</small>
    </button>
  ))
  return (
    <details className="learn-data">
      <summary>
        <ChevronDown size={14} /> View measurements ({rows.length})
      </summary>
      {buttons}
    </details>
  )
}

type ResultGroup = ReturnType<typeof resultGroups>[number]

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 })

function ResultSummary({ group }: { group: ResultGroup }) {
  const { rows, m, candidate, sign } = group
  const data = rows.map(({ m }) => m)
  // The comparison is per publication. Give each the same weight in both periods.
  const measured = data.every((item) => item.denominator)
  const comparable = measured && data.every((item) => item.baselineDenominator && item.baselineCount != null)
  const rate = measured
    ? data.reduce((sum, item) => sum + item.count / item.denominator!, 0) / data.length
    : undefined
  const baseline = comparable
    ? data.reduce((sum, item) => sum + item.baselineCount! / item.baselineDenominator!, 0) / data.length
    : undefined
  const max = Math.max(rate ?? 0, baseline ?? 0)
  const channel = candidate ? scopeNames[candidate.scope] : m.channel === 'linkedin' ? 'LinkedIn' : m.channel
  const pair = (label: string, value: number) => (
    <span className="learn-bar">
      <span>{label}</span>
      <span aria-hidden="true">
        <i style={{ width: (max ? value / max : 0) * 100 + '%' }} />
      </span>
      <strong>{percent.format(value)}</strong>
    </span>
  )
  return (
    <>
      <span className="learn-heading">
        <strong>
          <span className="learn-cap">{channel}</span> · <span className="learn-cap">{m.metric}</span>
        </strong>
        <ChevronDown size={16} />
      </span>
      <span className="learn-meta">
        {rows.length} {rows.length === 1 ? 'publication' : 'publications'}
        {m.audience && ' · ' + m.audience}
      </span>
      {rate !== undefined && baseline !== undefined ? (
        <span className="learn-bars">
          {pair(rows.length === 1 ? 'Rate' : 'Avg. rate', rate)}
          {pair('Baseline', baseline)}
        </span>
      ) : (
        <strong className="learn-total">
          {rate !== undefined
            ? percent.format(rate)
            : data.reduce((sum, item) => sum + item.count, 0).toLocaleString() + ' ' + m.metric}
        </strong>
      )}
      <span className="learn-trend">
        {sign
          ? (rows.length > 1 ? 'All ' + rows.length + ' ' : '') + (sign > 0 ? 'above' : 'below') + ' baseline'
          : comparable
            ? 'No consistent change'
            : 'No comparable baseline'}
      </span>
    </>
  )
}

function Results({ p, group, progress }: { p: Props; group: ResultGroup; progress?: Progress }) {
  const { rows, candidate, revisit } = group
  const prior = candidate && existingLearning(p.brand, candidate)
  const draft =
    candidate?.kind === 'results' &&
    !progress &&
    (!prior || prior.status === 'declined') &&
    resultReviewer(p.brand, p.actor)
      ? learningSuggestion(candidate.scope, group.m.metric, group.sign, rows.length)
      : undefined
  return (
    <details className="learn-result">
      <summary>
        <ResultSummary group={group} />
        <span className="learn-hint">
          {progress ? (
            <>
              <Bot size={15} /> {progress.status}
            </>
          ) : draft ? (
            <>
              <Lightbulb size={15} /> {draft.title}
            </>
          ) : prior?.resultId ? (
            <>
              <BookOpen size={15} /> {prior.record.title}
            </>
          ) : prior?.status === 'waiting' ? (
            <>
              <Clock3 size={15} /> Awaiting review
            </>
          ) : prior?.status === 'changes_requested' ? (
            'Changes requested'
          ) : null}
        </span>
      </summary>
      <div className="learn-details">
        {revisit.map((rule) => (
          <button key={rule.id} className="learn-link" onClick={() => p.openRecord?.(rule.id)}>
            Revisit “{rule.title}” · Results changed direction <ArrowRight size={14} />
          </button>
        ))}
        {candidate?.kind === 'results' ? (
          <Suggest
            key={JSON.stringify(candidate.results)}
            p={p}
            learning={candidate}
            progress={progress}
            draft={draft}
          />
        ) : (
          <small>
            A guideline needs three publications for the same audience with rates consistently above or below
            baseline. Use LinkedIn, Threads, email or search.
          </small>
        )}
        <Measurements p={p} rows={rows} />
      </div>
    </details>
  )
}

function Feedback({
  p,
  review,
  learned,
  progress,
}: {
  p: Props
  review: Review
  learned: Props['brand']['entries']
  progress?: Progress
}) {
  const { before, feedback } = correction(review)!
  const source = original(p, review)
  const prior = existingLearning(p.brand, source)
  const saved = prior?.resultId ? learned.find((e) => e.id === prior.resultId) : undefined
  return (
    <details className="learn-feedback">
      <summary>
        <MessageSquare size={17} />
        <span className="learn-subject">
          <strong>{review.title}</strong>
          <span>
            {feedback || (before ? 'The reviewer edited this draft.' : 'The reviewer requested changes.')}
          </span>
        </span>
        <span className={'learn-state' + (saved ? ' saved' : '')}>
          {saved ? (
            <>
              <CircleCheck size={14} />
              Saved to Book
            </>
          ) : prior?.status === 'waiting' ? (
            'In review'
          ) : prior?.status === 'changes_requested' ? (
            'Needs changes'
          ) : prior?.status === 'declined' ? (
            'Declined'
          ) : (
            (progress?.status ?? 'Feedback only')
          )}
        </span>
        <ChevronDown size={16} />
      </summary>
      <div className="learn-details">
        {feedback && (
          <p>
            <small>Reviewer feedback</small>
            {feedback}
          </p>
        )}
        {before && (
          <p>
            <small>Original draft</small>
            {before}
          </p>
        )}
        <p>
          <small>
            {review.status === 'approved'
              ? 'Approved copy'
              : review.status === 'declined'
                ? 'Declined draft'
                : 'Draft sent back'}
          </small>
          {review.body}
        </p>
        {saved && (
          <button className="learn-link" onClick={() => p.openRecord?.(saved.id)}>
            <BookOpen size={15} />
            {saved.title}
            <ArrowRight size={14} />
          </button>
        )}
        <button className="learn-link" onClick={() => p.openItem({ kind: 'reviews', id: review.id })}>
          Original review · {date(review.updatedAt)} <ArrowRight size={14} />
        </button>
        <SaveTest p={p} review={review} />
        <Suggest p={p} learning={source} progress={progress} />
      </div>
    </details>
  )
}

export function LearningReview({ p, now, children }: { p: Props; now: string; children?: ReactNode }) {
  const [week, setWeek] = useState(true)
  const [tab, setTab] = useState<'overview' | 'saved' | 'tests' | 'mode'>('overview')
  const include = (at: string) => !week || Date.parse(at) >= Date.parse(now) - 7 * 86400000
  const changes = corrections(p.brand).filter((r) => include(r.updatedAt))
  const groups = resultGroups(p.brand, now).filter((g) => g.revisit.length || include(g.rows[0].at))
  const live = new Set(currentRecords(p.brand, now).map((r) => r.entry.id))
  const learned = p.brand.entries
    .filter((e) => e.scope && !e.archived && (!e.archiveAt || e.archiveAt > now))
    .reverse()
  const pending = p.brand.reviews
    .filter((r) => r.learning && (r.status === 'waiting' || r.status === 'changes_requested'))
    .reverse()
  const mode = learningMode(p.brand.learningAutomation)
  const progress = tab === 'overview' ? learningProgress(p.brand, now) : undefined
  const modeLabel =
    mode === 'observe' && tab !== 'mode' && p.actor.role === 'owner'
      ? 'Automate learning'
      : mode[0].toUpperCase() + mode.slice(1) + ' mode'
  return (
    <div className="learn-page">
      <header>
        <nav aria-label="Learning">
          <button aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}>
            Overview
          </button>
          <button aria-pressed={tab === 'saved'} onClick={() => setTab('saved')}>
            Saved guidelines <span>{learned.length}</span>
          </button>
          <button aria-pressed={tab === 'tests'} onClick={() => setTab('tests')}>
            Tests <span>{correctionTests(p.brand).length}</span>
          </button>
        </nav>
        <button
          className="learn-settings"
          aria-label={modeLabel}
          aria-pressed={tab === 'mode'}
          onClick={() => setTab(tab === 'mode' ? 'overview' : 'mode')}
        >
          <Settings2 size={16} />
          <span>{modeLabel}</span>
        </button>
      </header>
      {tab === 'mode' ? (
        children
      ) : tab === 'tests' ? (
        <TestList key={p.brand.id} p={p} />
      ) : tab === 'saved' ? (
        <section className="learn-saved">
          <h3>Guidelines in the Book</h3>
          <p>Agents use these instructions when working on the matching channel.</p>
          {learned.map((e) => (
            <button className="learn-record" key={e.id} onClick={() => p.openRecord?.(e.id)}>
              <span className={'learn-state' + (live.has(e.id) ? ' saved' : '')}>
                {live.has(e.id) ? <CircleCheck size={16} /> : <Clock3 size={16} />}
                {live.has(e.id) ? scopeNames[e.scope!] : 'Paused · Check evidence'}
              </span>
              <span>
                <strong>{e.title}</strong>
                <span>{e.body}</span>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
          {!learned.length && (
            <div className="learn-empty">
              <BookOpen size={22} />
              <h3>No saved guidelines yet</h3>
              <p>Open feedback or results in Overview to propose a guideline.</p>
            </div>
          )}
        </section>
      ) : (
        <>
          {!!pending.length && (
            <section aria-label="Pending guidelines" className="learn-pending">
              {pending.map((r) => (
                <button key={r.id} onClick={() => p.openItem({ kind: 'reviews', id: r.id })}>
                  <span>
                    <span className="learn-state">
                      <Clock3 size={15} />
                      {r.status === 'waiting' ? 'Awaiting review' : 'Changes requested'} ·{' '}
                      {scopeNames[r.learning!.scope]}
                    </span>
                    <strong>{r.record.title}</strong>
                    <span>{r.record.body}</span>
                  </span>
                  <span className="learn-link">
                    Open review <ArrowRight size={15} />
                  </span>
                </button>
              ))}
            </section>
          )}
          <section aria-label="Learning evidence">
            <div className="learn-heading">
              <h3>
                {groups.length ? 'Performance' : changes.length ? 'Reviewer feedback' : 'Recent activity'}
              </h3>
              <select
                aria-label="Learning period"
                value={week ? 'week' : 'all'}
                onChange={(e) => setWeek(e.target.value === 'week')}
              >
                <option value="week">Last 7 days</option>
                <option value="all">All current evidence</option>
              </select>
            </div>
            {!!groups.length && (
              <div className="learn-results">
                {groups.map((group) => (
                  <Results key={group.key} p={p} group={group} progress={progress?.get(group.rows[0].id)} />
                ))}
              </div>
            )}
            {!changes.length && !groups.length && (
              <div className="learn-empty">
                <Lightbulb size={22} />
                <h3>{week ? 'No new feedback or results this week' : 'No feedback or results yet'}</h3>
                <p>
                  Reviewer edits and publication results appear here. You can turn them into guidelines for
                  future drafts.
                </p>
                {week && (
                  <button className="btn" onClick={() => setWeek(false)}>
                    Show all current evidence
                  </button>
                )}
              </div>
            )}
            {!!changes.length && (
              <div className="learn-corrections">
                {!!groups.length && <h3>Reviewer feedback</h3>}
                {changes.map((r) => (
                  <Feedback
                    key={r.id + '@' + r.version}
                    p={p}
                    learned={learned}
                    review={r}
                    progress={progress?.get(r.id)}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
