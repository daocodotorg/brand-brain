import { DraftSources } from './DraftSources'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  Bot,
  Check,
  CheckSquare,
  ChevronDown,
  CircleDashed,
  CircleSlash,
  Clock3,
  Download,
  ListChecks,
  MessageSquare,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CirclePlay,
  TriangleAlert,
  Send,
  UserRound,
} from './Icons'
import { agentRuns, needsBriefAgent, type AgentRun } from './runStatus'
import { runsPage } from './moduleNavigation'
import { useDocuments } from './Documents'
import { useAskAgent } from './AskWorkspace'
import { WorkSend, type SendSelection } from './WorkSend'
import { pickupAgents, sendBlocker, workLead } from './workRouting'
import { WorkNotes } from './WorkNotes'
import { WorkContext } from './WorkDraft'
import { date, publicationStatus, reviewState } from './workPresentation'
import { MediaPreview } from './Library'
import { mediaFormats } from './MediaRequest'
import { assetPath } from './assetDetails'
import { RecordOutcome } from './RecordOutcome'
import { Popover } from './Popover'
import { canQueueAgent } from '../domain/work'
import type { PageProps } from './shared'
import type { Work as Task } from '../domain/types'
import './work.css'

const closed = (t: Task) => ['completed', 'cancelled'].includes(t.status)
const current = (t: Task) => ({ id: t.id, version: t.version })
const download = (result: unknown, id: string) => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'handoff-' + id + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

type Agents = PageProps['brand']['agents']

const statusIcons = {
  running: CirclePlay,
  queued: Clock3,
  blocked: TriangleAlert,
  waiting: CircleDashed,
  review: CheckSquare,
  done: CircleCheck,
  cancelled: CircleSlash,
}

function RunStatus({ status }: Pick<AgentRun, 'status'>) {
  const Icon = statusIcons[status.tone]
  return (
    <span className="work-state" data-tone={status.tone}>
      <Icon size={15} />
      {status.label}
    </span>
  )
}

function RunRow({ item, openItem }: { item: AgentRun; openItem: PageProps['openItem'] }) {
  const { task, review, status, draft, source } = item
  const title = draft?.excerpt ?? draft?.title ?? task.title
  const output = !draft?.excerpt && (task.output || task.checkpoint || task.next)
  const at = task.updatedAt || task.createdAt
  const context = [draft?.category ?? source, task.parentId && 'Step', status.holder, status.reason].filter(
    Boolean,
  )
  return (
    <li>
      <button type="button" className="run-row" onClick={() => openItem({ kind: 'work', id: task.id })}>
        <RunStatus status={status} />
        <span className="run-title">
          <strong dir="auto">{title}</strong>
          {output && <small dir="auto">{output}</small>}
        </span>
        <span className="run-context">{context.join(' · ')}</span>
        {review?.status !== 'waiting' && (
          <>
            <time dateTime={at}>{date(at)}</time>
            <ChevronRight size={16} />
          </>
        )}
      </button>
      {review?.status === 'waiting' && (
        <button
          className="run-review"
          type="button"
          onClick={() => openItem({ kind: 'reviews', id: review.id })}
        >
          Open review <ArrowRight size={14} />
        </button>
      )}
    </li>
  )
}

const recentPage = 10
export default function AgentRuns(
  p: PageProps & { mediaAgents: Agents; briefAgents: Agents; agentNames: ReadonlyMap<string, string> },
) {
  const { brand, actor, navigate, destination, openItem } = p
  const [scope, setScope] = useState('')
  const [limit, setLimit] = useState(recentPage)
  const [send, setSend] = useState<SendSelection>()
  const { ask } = useAskAgent()
  const now = p.asOf ?? new Date().toISOString()
  const { runs, reviews } = agentRuns(brand, now, p.briefAgents, p.mediaAgents)
  const id = destination?.kind === 'work' ? destination.id : undefined
  const selected = id && runs.find((item) => item.task.id === id)
  const write = actor.kind === 'person' && actor.role !== 'viewer'
  const byId = new Map(runs.map((item) => [item.task.id, item]))
  const sources = [...new Set(runs.map((item) => item.source).filter(Boolean))]
  const visible = runs.filter((item) => !scope || scope === item.source)
  const active = visible.filter((item) => !item.recent)
  const recent = visible
    .filter((item) => item.recent)
    .sort((a, b) =>
      (b.task.updatedAt || b.task.createdAt || '').localeCompare(a.task.updatedAt || a.task.createdAt || ''),
    )
  const ready =
    !id && write ? active.filter(({ task, review }) => !sendBlocker(brand, actor, task, review, now)) : []
  const rows = (items: AgentRun[]) => (
    <ul className="work-list">
      {items.map((item) => (
        <RunRow key={item.task.id} item={item} openItem={openItem} />
      ))}
    </ul>
  )
  return (
    <div className="work-page">
      <h1 className="sr">Agent runs</h1>
      {id ? (
        <>
          <button type="button" className="run-back" onClick={() => navigate(runsPage)}>
            <ChevronLeft size={16} /> Back to runs
          </button>
          {selected ? (
            <RunDetail
              key={id}
              {...p}
              item={selected}
              byId={byId}
              mediaAgents={p.mediaAgents.filter((a) => a.media !== false)}
              send={() => setSend({ tasks: [selected.task], batch: false })}
              now={now}
            />
          ) : (
            <p role="status">This run is unavailable.</p>
          )}
        </>
      ) : (
        <>
          <div className="work-head">
            <h2>
              Active <span>{active.length}</span>
            </h2>
            <div className="work-actions">
              {ready.length > 1 && (
                <button
                  className="run-batch"
                  type="button"
                  aria-haspopup="dialog"
                  aria-label="Send multiple"
                  title="Send multiple requests to an agent"
                  onClick={() => setSend({ tasks: ready.map(({ task }) => task), batch: true })}
                >
                  <ListChecks size={17} />
                  <span>Send multiple</span>
                </button>
              )}
              {(sources.length > 0 || scope) && (
                <select
                  aria-label="Filter runs by source"
                  value={scope}
                  onChange={(e) => {
                    setScope(e.target.value)
                    setLimit(recentPage)
                  }}
                >
                  <option value="">All sources</option>
                  {sources.map((source) => (
                    <option key={source}>{source}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
          {active.length ? (
            rows(active)
          ) : (
            <section className="work-blank">
              <h3>No active runs</h3>
              <p className="muted">
                {scope ? 'Try another source.' : 'Queued and running requests will appear here.'}
              </p>
              {write && !scope && (
                <button
                  type="button"
                  className="btn"
                  aria-label="Ask an agent for new work"
                  aria-haspopup="dialog"
                  onClick={ask}
                >
                  <Bot size={16} /> Ask an agent
                </button>
              )}
            </section>
          )}
          {recent.length > 0 && (
            <>
              <div className="work-head">
                <h2>Recent</h2>
              </div>
              {rows(recent.slice(0, limit))}
              {recent.length > limit && (
                <button className="btn" type="button" onClick={() => setLimit(limit + recentPage)}>
                  Show older runs
                </button>
              )}
            </>
          )}
        </>
      )}
      {send && <WorkSend {...{ p, now, reviews, selection: send }} close={() => setSend(undefined)} />}
    </div>
  )
}

function AgentSelect({
  agents,
  names,
  task,
  assigned,
  pickup,
  onChange,
}: {
  agents: Agents
  names: ReadonlyMap<string, string>
  task: Task
  assigned: string | null
  pickup: boolean
  onChange: (id: string) => void
}) {
  return (
    <select
      name="assigneeId"
      aria-label="Assign to"
      value={assigned === null ? 'unavailable' : assigned}
      onChange={(e) => onChange(e.target.value)}
    >
      {assigned === null && (
        <option value="unavailable" disabled>
          Agent unavailable
        </option>
      )}
      <option value="">
        {task.media || pickup
          ? agents.length
            ? 'Next available agent'
            : 'Queue until an agent connects'
          : 'Unassigned'}
      </option>
      {agents.map((a) => (
        <option key={a.id} value={a.id}>
          {names.get(a.id) ?? a.name}
        </option>
      ))}
    </select>
  )
}

type Details = PageProps & {
  item: AgentRun
  byId: Map<string, AgentRun>
  send: () => void
  now: string
  mediaAgents: Agents
  briefAgents: Agents
  agentNames: ReadonlyMap<string, string>
}
type TaskPanel = 'notes' | 'assign' | 'cancel' | 'takeover'
function RunDetail({
  brand,
  actor,
  run,
  notify,
  navigate,
  openItem,
  openRecord,
  item,
  byId,
  send,
  now,
  mediaAgents,
  briefAgents,
  agentNames,
}: Details) {
  const { openPlaybook } = useDocuments()
  const { task: t, state, review, draft, status, waitingOnInput, connected } = item
  const open = (task: Task) => openItem({ kind: 'work', id: task.id })
  const detail = useRef<HTMLElement>(null)
  useEffect(() => {
    detail.current?.querySelector('h2')?.focus({ preventScroll: true })
  }, [])
  const [busy, setBusy] = useState(false)
  const [panel, setPanel] = useState<TaskPanel>()
  const toolbar = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const formId = useId()
  const notesId = useId()
  const [assignment, setAssignment] = useState<string | null>('')
  const [assignmentVersion, setAssignmentVersion] = useState(t.version)
  useEffect(() => {
    if (!panel || panel === 'notes' || !panelRef.current) return
    panelRef.current.focus({ preventScroll: true })
    panelRef.current.scrollIntoView({ block: 'nearest' })
  }, [panel])
  function dismiss() {
    setPanel(undefined)
    toolbar.current
      ?.querySelector<HTMLButtonElement>(panel === 'notes' ? '.work-notes-button' : '.work-menu-button')
      ?.focus()
  }
  const waiting = review?.status === 'waiting'
  const write = actor.kind === 'person' && actor.role !== 'viewer'
  const mine = state === 'claimed' && t.claimantId === actor.id
  const parent = brand.work.find((w) => w.id === t.parentId)
  const children = brand.work.filter((w) => w.parentId === t.id)
  const prerequisites = brand.work.filter((w) => t.dependsOn?.includes(w.id))
  const blocked = waiting || waitingOnInput
  const owner = actor.role === 'owner' && actor.kind === 'person'
  const lead = workLead(brand, actor, t, now)
  const queued = !!(t.brief || t.agentQueue)
  const readyForPickup = canQueueAgent(brand, t, now)
  const canQueue = lead && readyForPickup
  const pickup = queued || canQueue
  const agents = t.media ? mediaAgents : pickup ? pickupAgents(brand, briefAgents, t, review) : brand.agents
  const unavailable = assignment === null || (!!assignment && !agents.some((a) => a.id === assignment))
  const assignmentChanged = assignmentVersion !== t.version
  const messages = brand.messages.filter(
    (m) => m.workId === t.id && (!m.to || m.from === actor.id || m.to === actor.id),
  )
  const active = write && !closed(t)
  const editing = active && mine
  const canClaim = active && !t.media && state === 'open' && !blocked && !t.assigneeId
  const offerPickup = !sendBlocker(brand, actor, t, review, now)
  const queuedForPickup = t.media
    ? t.media.queue && state === 'open'
    : queued && readyForPickup && !t.assigneeId && !t.briefTargeted
  const canResume = active && lead && state === 'paused'
  const canReopen = owner && state === 'cancelled' && !(parent && closed(parent))
  const reviewLocked = (t.social || t.search || t.brief) && waiting
  const canAssign =
    active &&
    lead &&
    state !== 'paused' &&
    !reviewLocked &&
    !offerPickup &&
    review?.status !== 'approved' &&
    connected &&
    (pickup || t.media || brand.agents.length > 0)
  const canTakeOver =
    active &&
    !t.media &&
    owner &&
    !blocked &&
    !mine &&
    state !== 'paused' &&
    (state === 'claimed' || t.assigneeId)
  const canComplete = !children.some((child) => child.status !== 'completed')
  const showReview = review && (waiting || !(editing || offerPickup || canReopen || canResume))
  const approved = review?.status === 'approved' && review.body === t.output
  // Ask an agent uses the prompt itself, or an ellipsized excerpt, as the title.
  const prompt = t.description?.trim().replace(/\s+/g, ' ')
  const description = prompt && prompt !== t.title.trim().replace(/\s+/g, ' ') ? t.description : ''
  const excerpt = description && t.title.endsWith('…') && prompt.startsWith(t.title.slice(0, -1))
  const fullTitle = excerpt && prompt.length <= 180
  async function call(name: string, args: Record<string, unknown>, ok?: () => void) {
    if (busy) return false
    setBusy(true)
    try {
      const result = await run(name, args)
      if (name === 'get_handoff') download(result, t.id)
      if (name === 'update_work' && args.action === 'checkpoint') notify('Checkpoint saved')
      ok?.()
      return true
    } catch {
      // The shared client reports the server error. Keep unsaved forms in place.
      return false
    } finally {
      setBusy(false)
    }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const action =
      ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value || 'checkpoint'
    const data = Object.fromEntries(new FormData(e.currentTarget))
    void call('update_work', {
      ...current(t),
      generation: t.generation,
      action,
      checkpoint: data.checkpoint,
      next: data.next,
      output: data.output,
    })
  }
  const manage = (action: string) => call('manage_work', { ...current(t), action })
  const needsAgent = t.media
    ? !t.media.queue && !agents.some((a) => a.id === t.assigneeId)
    : needsBriefAgent(t, agents)
  function assign() {
    setAssignment(needsAgent ? null : t.assigneeId || '')
    setAssignmentVersion(t.version)
    setPanel('assign')
  }
  const related = (item: Task) => (
    <button className="work-link" key={item.id} type="button" onClick={() => open(item)}>
      <span>{item.title}</span>
      <small>{byId.get(item.id)?.status.label}</small>
      <ArrowRight size={15} />
    </button>
  )
  const reviewButton = (style: 'primary' | 'secondary' | 'menu') =>
    review && (
      <button
        type="button"
        className={style === 'menu' ? undefined : style === 'secondary' ? 'btn' : 'btn primary'}
        role={style === 'menu' ? 'menuitem' : undefined}
        onClick={() => openItem({ kind: 'reviews', id: review.id })}
      >
        Open review <ArrowRight size={15} />
      </button>
    )
  const actions = (
    <div className="work-toolbar" role="group" aria-label="Run controls" ref={toolbar}>
      {showReview && reviewButton(waiting ? 'primary' : 'secondary')}
      {editing && (
        <>
          <button form={formId} disabled={busy} className="btn primary" value="checkpoint">
            Save checkpoint
          </button>
          {approved ? (
            <button form={formId} disabled={busy || !canComplete} className="btn" value="complete">
              Complete
            </button>
          ) : (
            <button form={formId} disabled={busy} className="btn" value="request_review">
              Request review
            </button>
          )}
        </>
      )}
      {offerPickup && (
        <button type="button" className="btn primary" disabled={busy} aria-haspopup="dialog" onClick={send}>
          <Bot size={16} /> Send to agent
        </button>
      )}
      {queuedForPickup && !agents.length && owner && (
        <button className="btn" type="button" onClick={() => navigate('settings', 'agents')}>
          <Bot size={16} /> Connect an agent
        </button>
      )}
      {canAssign && needsAgent && state === 'open' && (t.media || readyForPickup) && (
        <button className="btn" type="button" disabled={busy} onClick={assign}>
          <Bot size={16} /> Choose agent
        </button>
      )}
      {canReopen && (
        <button type="button" className="btn primary" disabled={busy} onClick={() => manage('reopen')}>
          Reopen run
        </button>
      )}
      {canResume && !showReview && (
        <button type="button" className="btn primary" disabled={busy} onClick={() => manage('resume')}>
          Resume
        </button>
      )}
      {draft && !showReview && reviewButton('secondary')}
      {write && t.status === 'completed' && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => openPlaybook({ template: 'work', workId: t.id, workVersion: t.version })}
        >
          <ListChecks size={16} /> Save as Playbook
        </button>
      )}
      <button
        type="button"
        className="work-notes-button"
        aria-label="Run notes"
        aria-description={messages.length === 1 ? '1 note' : `${messages.length} notes`}
        aria-expanded={panel === 'notes'}
        aria-controls={notesId}
        onClick={() => setPanel(panel === 'notes' ? undefined : 'notes')}
      >
        <MessageSquare size={16} /> Notes
        {messages.length > 0 && <span>{messages.length}</span>}
      </button>
      <Popover
        role="menu"
        label="Run actions"
        triggerLabel="Run actions"
        triggerClass="work-menu-button"
        className="work-menu"
        trigger={
          <>
            <span>
              <span className="work-full">Run </span>actions
            </span>{' '}
            <ChevronDown size={15} />
          </>
        }
      >
        {(close) => (
          <div role="none" onClick={close}>
            {!draft && !showReview && reviewButton('menu')}
            {canClaim && (
              <button role="menuitem" disabled={busy} onClick={() => call('claim_work', current(t))}>
                <UserRound size={15} /> Do it myself
              </button>
            )}
            {canAssign && (
              <button role="menuitem" disabled={busy} onClick={assign}>
                <UserRound size={15} /> {state === 'claimed' || t.assigneeId ? 'Reassign' : 'Assign'}
              </button>
            )}
            {canTakeOver && (
              <button role="menuitem" disabled={busy} onClick={() => setPanel('takeover')}>
                <ArrowRight size={15} /> Take over
              </button>
            )}
            {editing && (
              <>
                {approved ? (
                  <button role="menuitem" form={formId} disabled={busy} value="request_review">
                    <Send size={15} /> Request review
                  </button>
                ) : (
                  <button
                    role="menuitem"
                    form={formId}
                    disabled={busy || !canComplete || (!!t.search && !approved)}
                    value="complete"
                  >
                    <Check size={15} /> Complete
                  </button>
                )}
                <button role="menuitem" form={formId} disabled={busy} value="release">
                  <ArrowRight size={15} /> Release run
                </button>
              </>
            )}
            {active && lead && !reviewLocked && (state !== 'paused' || showReview) && (
              <button
                role="menuitem"
                disabled={busy}
                onClick={() => manage(state === 'paused' ? 'resume' : 'pause')}
              >
                <Clock3 size={15} /> {state === 'paused' ? 'Resume' : 'Pause'}
              </button>
            )}
            <button role="menuitem" disabled={busy} onClick={() => call('get_handoff', { id: t.id })}>
              <Download size={15} /> Download handoff <small aria-hidden="true">JSON</small>
            </button>
            {active && lead && (
              <button
                role="menuitem"
                className="work-cancel"
                disabled={busy}
                onClick={() => setPanel('cancel')}
              >
                <CircleSlash size={15} /> Cancel run
              </button>
            )}
          </div>
        )}
      </Popover>
    </div>
  )
  const options = (
    <div
      ref={panelRef}
      tabIndex={-1}
      hidden={!panel || panel === 'notes'}
      className="work-options"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          dismiss()
        }
      }}
    >
      {panel === 'assign' && (assignmentChanged || !canAssign) && (
        <section>
          <p role="alert">The task changed. Check the latest assignment before continuing.</p>
          <button type="button" className="btn" onClick={dismiss}>
            Go back
          </button>
        </section>
      )}
      {panel === 'assign' && canAssign && !assignmentChanged && (
        <form
          className="work-compose"
          onSubmit={(e) => {
            e.preventDefault()
            if (unavailable) return
            void call(
              'manage_work',
              {
                ...current(t),
                action: canQueue && !queued ? 'queue_agent' : 'reassign',
                assigneeId: assignment,
              },
              dismiss,
            )
          }}
        >
          <label>
            {pickup || t.media ? 'Assign to' : 'Pass the last save to'}
            <AgentSelect
              agents={agents}
              names={agentNames}
              pickup={pickup}
              task={t}
              assigned={unavailable ? null : assignment}
              onChange={setAssignment}
            />
          </label>
          {state === 'claimed' && <small>Reassigning ends the current claim.</small>}
          {needsAgent && assignment === null && (
            <small>The previous agent is unavailable. Choose a new recipient to resume pickup.</small>
          )}
          {(t.media || pickup) && !agents.length && (
            <small>No agents available. Queued work waits until an agent with access connects.</small>
          )}
          <div className="work-actions">
            <button className="btn primary" disabled={busy || unavailable}>
              Save assignment
            </button>
            <button type="button" className="btn" onClick={dismiss}>
              Go back
            </button>
          </div>
        </form>
      )}
      {(panel === 'cancel' || panel === 'takeover') && (
        <section>
          <p>
            {panel === 'cancel'
              ? 'Cancel this run and all open steps? Existing results will stay in history.'
              : 'Take over from the last save? The previous worker can no longer submit changes.'}
          </p>
          <div className="work-actions">
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => call('manage_work', { ...current(t), action: panel }, dismiss)}
            >
              Confirm
            </button>
            <button className="btn" onClick={dismiss}>
              Go back
            </button>
          </div>
        </section>
      )}
    </div>
  )
  const progress = !editing && (t.checkpoint || t.next) && (
    <>
      {t.checkpoint && (
        <section>
          <h3>Checkpoint</h3>
          <p>{t.checkpoint}</p>
        </section>
      )}
      {t.next && (
        <section>
          <h3>Next action</h3>
          <p>{t.next}</p>
        </section>
      )}
    </>
  )
  const file = t.media?.assetId && brand.assets.find((f) => f.id === t.media?.assetId)
  const result = file ? (
    <section className="work-media" aria-label="Delivered media">
      <h3>{file.name}</h3>
      <MediaPreview file={{ ...file, href: assetPath(brand.id) + '/' + encodeURIComponent(file.id) }} />
      <div className="row">
        <button className="btn" type="button" onClick={() => openItem({ kind: 'files', id: file.id })}>
          Open in Files
        </button>
      </div>
    </section>
  ) : (
    !draft &&
    !editing &&
    t.output && (
      <section>
        <h3>Result</h3>
        <p>{t.output}</p>
        {t.publication && <small>{publicationStatus(t.publication)}</small>}
      </section>
    )
  )
  const comment = review?.decisions?.at(-1)?.comment
  const decision = reviewState(t, review, state)
  const changed = review?.status === 'approved' && !approved
  const showFeedback = comment || changed || !decision
  return (
    <article ref={detail} className="work-detail">
      <div className="work-byline">
        <RunStatus status={status} />
        {status.holder && <strong>{status.holder}</strong>}
        {status.reason && <small>{status.reason}</small>}
        {draft?.context && <small>{draft.context}</small>}
        {!draft && (
          <small>
            Opened by {t.createdByName} · {date(t.createdAt)}
          </small>
        )}
      </div>
      <h2 tabIndex={-1}>
        {t.media
          ? (t.media.kind === 'video' ? 'Video' : 'Image') + ' · ' + mediaFormats[t.media.format]
          : (draft?.title ?? (fullTitle ? prompt : t.title))}
      </h2>
      {t.agentReview && (
        <small>
          {t.agentReview === 'require' ? 'Review required' : 'Review optional'}
          {t.reviewReason && <> · {t.reviewReason}</>}
        </small>
      )}
      {actions}
      {options}
      {t.media && (
        <>
          <p>{t.description}</p>
          {t.media.referenceIds.length > 0 && (
            <div className="row work-references">
              <small>References</small>
              {t.media.referenceIds.map((id) => {
                const reference = brand.assets.find((f) => f.id === id)
                return reference ? (
                  <button
                    key={id}
                    type="button"
                    className="media-link"
                    onClick={() => openItem({ kind: 'files', id })}
                  >
                    {reference.name}
                  </button>
                ) : (
                  <small key={id}>File unavailable</small>
                )
              })}
            </div>
          )}
        </>
      )}
      {review?.comments?.length ? (
        <details>
          <summary>
            Review comments ({review.comments.length}) <ChevronDown size={15} />
          </summary>
          {review.comments.map((c, i) => (
            <p key={i}>
              <strong>
                {c.actor.name} · v{c.version}
              </strong>{' '}
              {c.body}
            </p>
          ))}
        </details>
      ) : null}

      {result}
      <DraftSources brand={brand} now={now} sources={t.bookRefs} openRecord={openRecord} />
      {review && !waiting && showFeedback && (
        <section>
          {(!changed || comment) && (
            <h3>
              {decision || changed
                ? 'Review feedback'
                : review.status === 'changes_requested'
                  ? 'Changes requested'
                  : 'Review · ' + review.status.replaceAll('_', ' ')}
            </h3>
          )}
          {comment && <p>{comment}</p>}
          {changed && <p>This draft has changed since approval. The approval covers the earlier version.</p>}
        </section>
      )}
      {!draft &&
        !t.media &&
        description &&
        !fullTitle &&
        (excerpt || waiting ? (
          <details>
            <summary>
              Full request <ChevronDown size={15} />
            </summary>
            <p>{description}</p>
          </details>
        ) : (
          <p>{description}</p>
        ))}
      {state === 'cancelled' && owner && (
        <p>
          {canReopen
            ? 'Reopening keeps saved work and leaves withdrawn reviews closed.'
            : 'Reopen the parent task first.'}
        </p>
      )}
      {t.offer && t.offer.expiresAt > now && (
        <p>
          Assignment proposed to {agentNames.get(t.offer.to) ?? 'an agent'} · {t.offer.reason}
        </p>
      )}
      {t.agreement && <p>Agreed handoff · {t.agreement}</p>}
      {parent && (
        <section>
          <h3>Part of</h3>
          {related(parent)}
        </section>
      )}
      {prerequisites.length > 0 && (
        <section>
          <h3>Depends on</h3>
          {prerequisites.map(related)}
        </section>
      )}
      {children.length > 0 && (
        <section>
          <h3>Steps</h3>
          {!closed(t) && children.some((w) => w.status === 'cancelled') && (
            <p>A brand owner must reopen each cancelled step before this task can finish.</p>
          )}
          {children.map(related)}
        </section>
      )}
      {editing ? (
        <form id={formId} key={t.generation} onSubmit={save} className="work-compose">
          <small>Claim expires {date(t.expiresAt)}. Saving extends it by 30 minutes.</small>
          <label>
            Result
            <textarea
              name="output"
              defaultValue={t.output}
              placeholder="Add the final copy or a link to the deliverable."
              rows={5}
              maxLength={20000}
            />
          </label>
          <label>
            Checkpoint
            <textarea
              name="checkpoint"
              defaultValue={t.checkpoint}
              placeholder="What have you finished?"
              maxLength={10000}
            />
          </label>
          <label>
            Next action
            <input
              name="next"
              defaultValue={t.next}
              placeholder="What should happen next?"
              maxLength={2000}
            />
          </label>
        </form>
      ) : (
        <>
          {waiting && progress ? (
            <details>
              <summary>
                Progress details <ChevronDown size={15} />
              </summary>
              {progress}
            </details>
          ) : (
            progress
          )}
          {!draft && t.savedAt && (
            <small className="work-saved">
              Saved by {t.savedBy} · {date(t.savedAt)}
            </small>
          )}
        </>
      )}
      {approved && !editing && (
        <RecordOutcome key={review.id} {...{ brand, actor, run, notify, openRecord, review, task: t, now }} />
      )}
      {draft && <WorkContext {...{ task: t, review, brand, openRecord, description }} />}
      <WorkNotes
        id={notesId}
        open={panel === 'notes'}
        close={dismiss}
        {...{ brand, actor, messages, busy }}
        makePlaybook={() => openPlaybook({ template: 'conversation', notesFor: t.id })}
        send={(body, to) => call('send_message', { workId: t.id, body, to })}
      />
    </article>
  )
}
