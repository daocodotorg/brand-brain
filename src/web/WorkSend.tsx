import { useRef, useState } from 'react'
import type { Brand, Review, Work } from '../domain/types'
import { Bot } from './Icons'
import { QuickDialog } from './QuickDialog'
import type { PageProps } from './shared'
import { draftSummary } from './workPresentation'
import { pickupAgents, sendBlocker } from './workRouting'

export type SendSelection = { tasks: Work[]; batch: boolean }
type Props = {
  p: PageProps & { briefAgents: Brand['agents']; agentNames: ReadonlyMap<string, string> }
  selection: SendSelection
  reviews: Map<string, Review>
  now: string
  close: () => void
}

export function WorkSend({ p, selection, reviews, now, close }: Props) {
  const { brand, actor, briefAgents } = p
  const { tasks, batch } = selection
  const [checked, setChecked] = useState<string[]>(batch ? [] : [tasks[0].id])
  const [recipient, setRecipient] = useState('')
  const [progress, setProgress] = useState(0)
  const [failures, setFailures] = useState<string[]>([])
  const sending = useRef(false)
  const busy = progress > 0

  // Freeze the visible task IDs and versions when opening. Polls can invalidate
  // a choice but must never silently include new work or a newer version.
  const live = new Map(brand.work.map((task) => [task.id, task]))
  const rows = tasks.map((task) => {
    const review = reviews.get(task.id)
    const draft = draftSummary(task, review)
    const title = draft?.excerpt ?? draft?.title ?? task.title
    const blocked =
      live.get(task.id)?.version !== task.version
        ? 'Task changed. Reopen to check the latest version.'
        : sendBlocker(brand, actor, task, review, now)
    return {
      task,
      title,
      category: draft?.category,
      blocked,
      agents: pickupAgents(brand, briefAgents, task, review),
    }
  })
  const eligible = rows.filter((row) => !row.blocked)
  const selected = rows.filter((row) => checked.includes(row.task.id))
  const stale = selected.some((row) => row.blocked)
  const audience = selected.length ? selected : eligible
  const waiting = audience.filter((row) => !row.agents.length).length
  const agents = briefAgents.filter((agent) =>
    audience.every((row) => row.agents.some((a) => a.id === agent.id)),
  )
  const noneReady = !eligible.length && !selected.length
  const target = agents.find((a) => a.id === recipient)
  const unavailable = !!recipient && !target
  const ready = !busy && !failures.length && selected.length > 0 && !stale && !unavailable
  const all = !!eligible.length && !stale && eligible.length === selected.length
  const title = batch ? 'Select tasks' : 'Send to agent'

  async function submit() {
    if (!ready || sending.current) return
    sending.current = true
    const errors: string[] = []
    // Each call refreshes the runs and enforces the original version and permissions.
    // Preserve the chosen recipient even if its grant changes between requests.
    for (const [i, row] of selected.entries()) {
      setProgress(i + 1)
      const { id, version } = row.task
      try {
        await p.run('manage_work', {
          id,
          version,
          action: 'queue_agent',
          ...(recipient && { assigneeId: recipient }),
        })
      } catch (error) {
        errors.push(
          row.title + ' · ' + (error instanceof Error ? error.message : 'Check the task before retrying.'),
        )
      }
    }
    if (errors.length) {
      setFailures(errors)
      setProgress(0)
      return
    }
    close()
    const count = selected.length === 1 ? '1 task' : selected.length + ' tasks'
    p.notify(
      count +
        ' queued' +
        (target
          ? ' for ' + (p.agentNames.get(target.id) ?? target.name)
          : waiting
            ? ' · Waiting for an agent to connect'
            : ''),
    )
  }

  return (
    <QuickDialog
      className="work-send"
      label={title}
      brand={brand.name}
      closeLabel="Close selection"
      close={close}
      busy={busy}
    >
      <div className="work-compose" aria-busy={busy}>
        {failures.length ? (
          <>
            <h2>
              {checked.length - failures.length} of {checked.length} queued
            </h2>
            <p role="alert">Couldn’t confirm these tasks. Check their status before retrying.</p>
            <ul className="work-send-list">
              {failures.map((error, i) => (
                <li key={i}>{error}</li>
              ))}
            </ul>
            <button type="button" className="btn" onClick={close}>
              Done
            </button>
          </>
        ) : (
          <>
            <div className="row apart">
              <h2>{title}</h2>
              {batch && !noneReady && (
                <button
                  type="button"
                  className="bb-text"
                  disabled={busy || !eligible.length}
                  onClick={() => setChecked(all ? [] : eligible.map(({ task }) => task.id))}
                >
                  {all ? 'Clear selection' : 'Select all ready (' + eligible.length + ')'}
                </button>
              )}
            </div>
            {batch ? (
              <div className="work-send-list" role="group" aria-label="Active tasks">
                {rows.map(({ task, title, category, blocked, agents }) => {
                  const checkedRow = checked.includes(task.id)
                  return (
                    <label key={task.id}>
                      <input
                        type="checkbox"
                        checked={checkedRow}
                        disabled={busy || (!!blocked && !checkedRow)}
                        onChange={() =>
                          setChecked(
                            checkedRow ? checked.filter((id) => id !== task.id) : [...checked, task.id],
                          )
                        }
                      />
                      <span>
                        <strong dir="auto">{title}</strong>
                        <small>
                          {category && category + ' · '}
                          {blocked || (agents.length ? 'Ready' : 'Will wait for an agent')}
                        </small>
                      </span>
                    </label>
                  )
                })}
              </div>
            ) : (
              <p dir="auto">{rows[0].title}</p>
            )}
            {!noneReady && (!!agents.length || unavailable) && (
              <label>
                Assign to
                <select disabled={busy} value={recipient} onChange={(e) => setRecipient(e.target.value)}>
                  <option value="">
                    {agents.length
                      ? 'Next available agent'
                      : waiting === audience.length
                        ? 'Queue until an agent connects'
                        : 'Queue separately by task'}
                  </option>
                  {unavailable && (
                    <option value={recipient} disabled>
                      Agent unavailable
                    </option>
                  )}
                  {agents.map((agent) => (
                    <option value={agent.id} key={agent.id}>
                      {p.agentNames.get(agent.id) ?? agent.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {busy ? (
              <p role="status">
                Queueing {progress} of {selected.length}…
              </p>
            ) : stale ? (
              <p role="alert">
                A selected task changed.{' '}
                {batch ? 'Deselect it or reopen this list.' : 'Reopen it to check its status.'}
              </p>
            ) : noneReady ? (
              <p role="status">No tasks in this view are ready to send.</p>
            ) : unavailable ? (
              <p role="alert">This agent can’t take every selected task. Choose another recipient.</p>
            ) : (
              <small>
                {waiting
                  ? waiting < audience.length
                    ? waiting + ' will wait until an agent with access connects. '
                    : 'No agents available. Requests stay queued until an agent with access connects. '
                  : !recipient && selected.length > 1
                    ? 'Each task goes to the next agent with access. '
                    : ''}
                Existing review rules apply. Nothing is published.
              </small>
            )}
            <div className="work-actions">
              {batch && !noneReady && <span role="status">{selected.length} selected</span>}
              <button type="button" className="bb-text" onClick={close} disabled={busy}>
                {noneReady ? 'Close' : 'Cancel'}
              </button>
              {!noneReady && (
                <button type="button" className="btn primary" disabled={!ready} onClick={submit}>
                  <Bot size={16} /> {batch ? 'Send to agent' : 'Confirm send'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </QuickDialog>
  )
}
