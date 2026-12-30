import { connectionNames } from './agentNames'
import { automationPrompt } from '../domain/learningSetup'
import { useId, useState, type FormEvent } from 'react'
import {
  canAdaptLearning,
  eligibleLearner,
  learningBlocked,
  learningMode,
  learningQueue,
  liveClaim,
  type LearningMode,
} from '../domain/learningQueue'
import { scopeNames } from '../domain/learning'
import { LearningReview } from './Learning'
import { Bot, Copy, ArrowRight } from './Icons'
import type { PageProps } from './shared'

const modes = {
  observe: ['Observe', 'Collect reviewer feedback and results as they arrive.'],
  suggest: ['Suggest', 'Have your agent spot patterns and send improvements to Reviews.'],
  adapt: ['Adapt', 'Apply permitted channel preferences automatically. Undo changes in the Book.'],
} satisfies Record<LearningMode, [string, string]>

function Automation({ p, now }: { p: PageProps; now: string }) {
  const { brand, actor } = p
  const state = brand.learningAutomation
  const names = connectionNames(brand.agents)
  const agents = brand.agents.filter(eligibleLearner)
  const assigned = agents.find((a) => a.id === state?.agentId)
  const owner = actor.role === 'owner'
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manual, setManual] = useState(false)
  const group = useId()
  const current = learningMode(state)
  const [mode, setMode] = useState(current)
  const blocked = learningBlocked(brand)
  const active = current !== 'observe'
  const jobs = learningQueue(brand, now)
  const claim = liveClaim(brand, now, jobs)
  const automatic = canAdaptLearning(brand)
  const last = state?.last
  function select(next: LearningMode) {
    setMode(next)
    setEditing(next !== current)
    setError('')
  }
  async function save(settings: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await p.run('configure_learning', { version: state?.version ?? 0, ...settings })
      setEditing(false)
      p.notify('Learning mode saved · ' + modes[mode][0])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save settings.')
    } finally {
      setBusy(false)
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (mode === 'observe') {
      void save({ mode })
      return
    }
    const data = new FormData(e.currentTarget)
    void save({
      mode,
      agentId: data.get('agentId'),
      corrections: data.has('corrections'),
      results: data.has('results'),
      includeCurrent: data.has('includeCurrent'),
    })
  }
  const status = !active
    ? 'No agent required'
    : blocked
      ? 'Blocked by Book rules'
      : !assigned
        ? 'Agent disconnected'
        : claim
          ? 'In progress'
          : jobs.length
            ? 'Waiting for pickup'
            : 'Queue empty'
  const prompt = automationPrompt(brand.id)
  return (
    <section className="learn-auto">
      <div className="learn-toolbar">
        <h3>
          <Bot size={18} /> Learning mode
        </h3>
        <span>{editing ? 'Current mode · ' + modes[current][0] : status}</span>
      </div>
      <div className="learn-modes" role="radiogroup" aria-label="Learning mode">
        {(Object.keys(modes) as LearningMode[]).map((key) => {
          const [title, description] = modes[key]
          return (
            <label key={key} className="learn-mode" data-selected={mode === key}>
              <input
                type="radio"
                name={group}
                checked={mode === key}
                disabled={!owner || busy}
                aria-label={title}
                aria-describedby={group + key}
                onChange={() => select(key)}
              />
              <span>
                <strong>{title}</strong>
                <small id={group + key}>{description}</small>
              </span>
            </label>
          )
        })}
      </div>
      {mode === 'adapt' && !blocked && (
        <p>
          {automatic
            ? 'Only new channel guidelines can apply automatically. Brand-wide changes and revisions still go to Reviews.'
            : 'Your current Book rules require review. Adapt can add new channel guidelines automatically if those rules change.'}{' '}
          Open a guideline in the Book to restore a version or archive it.
        </p>
      )}
      {!editing && (
        <>
          {owner && mode === 'adapt' && !automatic && (
            <button className="btn" onClick={() => p.navigate('settings', 'reviews')}>
              Review Book rules <ArrowRight size={14} />
            </button>
          )}
          {active && (
            <p>
              {assigned ? names.get(assigned.id) : 'Assigned agent'} · {jobs.length} pending
            </p>
          )}
          {!owner && <p>Only a brand owner can change the learning mode.</p>}
          {active && assigned && !blocked && (
            <>
              {jobs.length > 0 && (
                <details>
                  <summary>Learning queue</summary>
                  {jobs.slice(0, 20).map((j) => (
                    <p key={j.key}>
                      {claim?.key === j.key ? 'In progress' : 'Queued'} · {scopeNames[j.learning.scope]} ·{' '}
                      {j.revision ? 'Requested revision' : (j.draft?.title ?? 'Measured results')}
                    </p>
                  ))}
                </details>
              )}
              {owner && (
                <>
                  <p>
                    {state?.hourlyRequested
                      ? 'Hourly checks requested. Verify the schedule in your agent app before starting another runner.'
                      : 'Run a recurring task in your agent or use the Brain watcher. Connecting an agent alone won’t start a schedule.'}
                  </p>
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(prompt)
                        p.notify('Setup prompt copied')
                      } catch {
                        setManual(true)
                      }
                    }}
                  >
                    <Copy size={15} /> Copy automation prompt
                  </button>
                  <details open={manual || undefined}>
                    <summary>Setup instructions</summary>
                    <p>
                      Give this prompt to the selected agent in its own app. Check that it confirms the
                      schedule. Each run can use model credits.
                    </p>
                    <textarea
                      readOnly
                      aria-label="Automation prompt"
                      rows={5}
                      value={prompt}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <p>For a local program, run the watcher with its own Brain token.</p>
                    <code>bun run brain watch-learning {brand.id} -- PROGRAM</code>
                  </details>
                </>
              )}
            </>
          )}
          {last && (
            <div className="learn-toolbar">
              <p>
                Last result ·{' '}
                {last.status === 'waiting'
                  ? 'Sent for review'
                  : last.status === 'applied'
                    ? 'Guideline applied'
                    : 'Skipped'}{' '}
                · {new Date(last.at).toLocaleString()}
                {last.reason && ' · ' + last.reason}
              </p>
              {last.reviewId && (
                <button className="btn" onClick={() => p.openItem({ kind: 'reviews', id: last.reviewId })}>
                  View decision <ArrowRight size={14} />
                </button>
              )}
            </div>
          )}
          {owner && active && (
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              Manage agent and sources
            </button>
          )}
        </>
      )}
      {owner && editing && (
        <form onSubmit={submit}>
          {mode === 'observe' ? (
            <p>
              Brain will keep collecting evidence. The agent will stop receiving learning tasks and any active
              claim will end. Existing guidelines and pending reviews stay in place. Stop any recurring task
              separately in your agent app.
            </p>
          ) : blocked ? (
            <p>
              Guideline changes are blocked.{' '}
              <button type="button" className="btn" onClick={() => p.navigate('settings', 'reviews')}>
                Review Book rules
              </button>
            </p>
          ) : !agents.length ? (
            <>
              <p>Connect an agent with full Brain access to pick up learning tasks.</p>
              <button type="button" className="btn" onClick={() => p.navigate('settings', 'agents')}>
                Connect an agent
              </button>
            </>
          ) : (
            <>
              <label>
                Learning agent
                <select name="agentId" required defaultValue={assigned?.id ?? ''}>
                  <option value="" disabled>
                    Select an agent
                  </option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {names.get(a.id)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="learn-choice">
                <input name="corrections" type="checkbox" defaultChecked={state?.corrections ?? true} />
                Reviewer edits and feedback
              </label>
              <label className="learn-choice">
                <input name="results" type="checkbox" defaultChecked={state?.results ?? true} />
                Comparable publication results
              </label>
              {state?.since !== '' && (
                <label className="learn-choice">
                  <input name="includeCurrent" type="checkbox" />
                  Include earlier evidence
                </label>
              )}
              <p>
                Feedback includes draft excerpts and reviewer comments. Results include counts and dates,
                including earlier measurements in new comparisons. Enable both to include approved copy with
                results. Saving cancels any current claim.
              </p>
            </>
          )}
          <div className="learn-toolbar">
            {(mode === 'observe' || (!blocked && !!agents.length)) && (
              <button type="submit" className="btn primary" disabled={busy}>
                Save learning settings
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => select(current)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
export default function LearningPage(p: PageProps) {
  const now = p.asOf ?? new Date().toISOString()
  return (
    <LearningReview p={p} now={now}>
      <Automation key={p.brand.id + '/' + (p.brand.learningAutomation?.version ?? 0)} p={p} now={now} />
    </LearningReview>
  )
}
