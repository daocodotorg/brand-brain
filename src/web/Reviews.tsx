import { discardChanges } from './confirmAction'
import { ReviewSettingsLink } from './ReviewSettingsLink'
import { DraftSources } from './DraftSources'
import { CorrectionWarnings } from './CorrectionTests'
import { reviewHeading } from './reviewHeading'
import { moduleCatalog } from '../domain/modules'
import { reviewPath, type ReviewFilters } from './reviewFilters'
import { reviewStages } from '../domain/moduleSettings'
import { signedDraft } from '../domain/outcomes'
import { TeamNotes, ReviewLink } from './TeamReview'
import { importedReview } from '../domain/reviews'
import { tagsOf } from './recordTags'
import { sectionName } from '../domain/book'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  History,
  Layers,
  Scan,
  box,
  icon,
  Bot,
  Check,
  ChevronDown,
  CircleSlash,
  Clock3,
  Inbox,
  Info,
  Lock,
  MessageSquare,
  Pencil,
  RotateCcw,
  Search,
  TriangleAlert,
  User,
  Zap,
} from './Icons'
import type { Review } from '../domain/types'
import {
  bookProposalBlocked,
  getReviewPolicy,
  reviewSourceIssue,
  workOutputLimit,
  type ReviewPolicy,
} from '../domain/reviews'
import { ReviewLearning } from './Learning'
import type { PageProps } from './shared'
import { api } from './api'
import { MarkdownEditor } from './MarkdownEditor'
import './reviews.css'
import ReviewDeck, { type SwipeActions } from './ReviewDeck'
import './review-detail.css'

const SwipeCards = icon('SwipeCards', {
  line: box(7, 5, 14, 16, 3) + 'M4 17 2.6 6.8a2.7 2.7 0 0 1 2.3-3L15 2.4M11 13h6m-3-3 3 3-3 3',
  tone: box(7, 5, 14, 16, 3),
})
const queueViews = {
  waiting: { name: 'Needs decision', icon: Clock3 },
  changes_requested: { name: 'Sent back', icon: RotateCcw },
  history: { name: 'History', icon: History },
  all: { name: 'All statuses', icon: Inbox },
} as const
const statusNames: Record<string, string> = {
  waiting: 'Needs decision',
  changes_requested: 'Changes requested',
  approved: 'Approved',
  skipped: 'Review skipped',
  vote: 'Approval added',
  declined: 'Declined',
  applied: 'Saved automatically',
}
const statusIcons: Record<string, typeof Check> = {
  waiting: Clock3,
  changes_requested: RotateCcw,
  approved: Check,
  skipped: Bot,
  vote: Check,
  declined: CircleSlash,
  applied: Zap,
}
const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const isOpen = (r: Review) => r.status === 'waiting' || r.status === 'changes_requested'

function Status({ status }: { status: string }) {
  const Icon = statusIcons[status] ?? Clock3
  return (
    <span className={`rv-status rv-${status}`}>
      <Icon size={13} aria-hidden="true" />
      {statusNames[status] ?? status}
    </span>
  )
}

function Who({ actor }: { actor: Review['submittedBy'] }) {
  const Icon = actor.kind === 'agent' ? Bot : User
  return (
    <span className="rv-who">
      <Icon size={14} aria-hidden="true" />
      {actor.name}
      {actor.kind === 'agent' && <span className="rv-sr"> (agent)</span>}
    </span>
  )
}

/** Word-level comparison. Returns null when the texts are too long to compare without stalling the page. */
function compare(before: string, after: string) {
  const a = before.split(/(\s+)/),
    b = after.split(/(\s+)/)
  if (a.length * b.length > 4_000_000) return null
  const width = b.length + 1
  const lengths = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i * width + j] =
        a[i] === b[j]
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!)
  const parts: { kind: 'same' | 'del' | 'ins'; text: string }[] = []
  const add = (kind: 'same' | 'del' | 'ins', text: string) => {
    const last = parts[parts.length - 1]
    if (last?.kind === kind) last.text += text
    else parts.push({ kind, text })
  }
  let i = 0,
    j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      add('same', a[i]!)
      i++
      j++
    } else if (
      j >= b.length ||
      (i < a.length && lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!)
    )
      add('del', a[i++]!)
    else add('ins', b[j++]!)
  }
  return parts
}

function Diff({ before, after, earlier = false }: { before: string; after: string; earlier?: boolean }) {
  const parts = useMemo(() => compare(before, after), [before, after])
  if (!parts)
    return (
      <div className="rv-pair">
        <div>
          <h4>{earlier ? 'Earlier' : 'Current'}</h4>
          <p className="rv-copy">{before}</p>
        </div>
        <div>
          <h4>{earlier ? 'Current' : 'Proposed'}</h4>
          <p className="rv-copy">{after}</p>
        </div>
      </div>
    )
  return (
    <p className="rv-copy">
      {parts.map((part, n) =>
        part.kind === 'del' ? (
          <del key={n}>
            <span className="rv-sr">Removed: </span>
            {part.text}
          </del>
        ) : part.kind === 'ins' ? (
          <ins key={n}>
            <span className="rv-sr">Added: </span>
            {part.text}
          </ins>
        ) : (
          <span key={n}>{part.text}</span>
        ),
      )}
    </p>
  )
}

function VersionChanges({ review }: { review: Review }) {
  const [selected, setSelected] = useState<number>()
  const [expanded, setExpanded] = useState(false)
  const versions = review.revisions as {
    version: number
    body: string
    submittedBy: Review['submittedBy']
    at: string
  }[]
  const old = versions.find((v) => v.version === selected) ?? versions.at(-1)!
  return (
    <details className="rv-more" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Earlier versions ({versions.length})</summary>
      {expanded && (
        <div className="rv-revision">
          <div className="row">
            <label>
              Compare
              <select value={old.version} onChange={(e) => setSelected(Number(e.target.value))}>
                {versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    Version {v.version}
                  </option>
                ))}
              </select>
            </label>
            <strong>with version {review.version}</strong>
          </div>
          <p className="rv-meta">
            <Who actor={old.submittedBy} />
            <time dateTime={old.at}>{when(old.at)}</time>
          </p>
          {old.body === review.body ? (
            <p className="muted">No changes to the text.</p>
          ) : (
            <Diff before={old.body} after={review.body} earlier />
          )}
        </div>
      )}
    </details>
  )
}

function Proposal({
  record,
  previous,
  editor,
}: {
  record: Record<string, any>
  previous?: Record<string, any>
  /** Shown in place of the body while a person edits it. */
  editor?: ReactNode
}) {
  if (record.archive)
    return (
      <>
        <p>
          Archive <strong>{record.title}</strong> from {sectionName(record.section)}. This removes it from
          briefs and search. Its history stays available for restoration.
        </p>
        <p className="rv-copy">{record.body}</p>
        <details>
          <summary>Record to archive · version {record.baseVersion}</summary>
          <p className="rv-copy">{previous?.body}</p>
        </details>
      </>
    )
  const field = (label: string, key: string, format: (value: any) => string = String) => {
    // Omitted means keep the saved value. An empty value clears it.
    const valueForKey =
      key === 'tags' && (record.tags !== undefined || record.category !== undefined)
        ? tagsOf({ tags: record.tags ?? previous?.tags, category: record.category ?? previous?.category })
        : record[key]
    const next = valueForKey === undefined ? undefined : valueForKey === '' ? '' : format(valueForKey)
    const old =
      key === 'tags' && previous
        ? format(tagsOf(previous))
        : previous?.[key]
          ? format(previous[key])
          : undefined
    if (!next && !old) return null
    let value: ReactNode = next
    if (previous && next === undefined)
      value = (
        <>
          {old} <span className="muted">(unchanged)</span>
        </>
      )
    else if (previous && next !== (old ?? ''))
      value = (
        <>
          {old && (
            <>
              <del>
                <span className="rv-sr">Removed: </span>
                {old}
              </del>{' '}
            </>
          )}
          {next && (
            <ins>
              <span className="rv-sr">Added: </span>
              {next}
            </ins>
          )}
        </>
      )
    return (
      <div>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    )
  }
  return (
    <>
      <dl className="rv-facts">
        {field('Section', 'section', sectionName)}
        {field('Record title', 'title')}
        {field('Source', 'source')}
        {field('Key', 'key')}
        {field('Tags', 'tags', (tags: string[]) => tags.join(', '))}
        {record.effectiveFrom ? (
          field('Effective from', 'effectiveFrom', when)
        ) : (
          <div>
            <dt>Effective from</dt>
            <dd>
              {previous?.effectiveFrom
                ? 'On approval, or the date already scheduled if that is later'
                : 'On approval'}
            </dd>
          </div>
        )}
      </dl>
      {editor ??
        (previous ? (
          <Diff before={previous.body} after={record.body} />
        ) : (
          <p className="rv-copy">{record.body}</p>
        ))}
    </>
  )
}

/** version and original are what the person was looking at when they started typing. */
interface Draft {
  version: number
  original: string
  text: string
}
// Kept outside the component so opening another review, or a background refresh, never loses typing.
const drafts = new Map<string, Draft>()
const hasTyping = (draft: Draft) => draft.text !== draft.original
globalThis.window?.addEventListener('beforeunload', (event) => {
  if (![...drafts.values()].some(hasTyping)) return
  event.preventDefault()
  event.returnValue = true
})

function useDraft(key: string) {
  const [draft, setDraft] = useState(() => drafts.get(key))
  const update = (next?: Draft) => {
    if (next) drafts.set(key, next)
    else drafts.delete(key)
    setDraft(next)
  }
  return [draft, update] as const
}

const canDecide = (actor: PageProps['actor'], policy: ReviewPolicy) =>
  actor.kind === 'person' &&
  (actor.role === 'owner' || (actor.role === 'editor' && policy.approver === 'editor'))

/** What a decision does, kept beside the heading so the actions stay uncluttered. */
function DecisionInfo({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (root.current?.contains(document.activeElement)) button.current?.focus()
      setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return (
    <span className="rd-info" ref={root}>
      <button
        type="button"
        ref={button}
        aria-label="About this decision"
        aria-expanded={open}
        aria-controls="rd-info-text"
        onClick={() => setOpen(!open)}
      >
        <Info size={15} aria-hidden="true" />
      </button>
      {/* Always present, so the Approve button can point to it while it is closed. */}
      <span id="rd-info-text" className="rd-info-text" hidden={!open}>
        {children}
      </span>
    </span>
  )
}

function Detail({
  review,
  brand,
  actor,
  policy,
  run,
  notify,
  navigate,
  openItem,
  openRecord,
  hold,
  swipeActions,
}: PageProps & {
  review: Review
  policy: ReviewPolicy
  hold?: (id?: string) => void
  /** Where swipe mode finds what a swipe may do to exactly what is on screen. */
  swipeActions?: RefObject<SwipeActions | null>
}) {
  const [note, setNote] = useState('')
  const [asking, setAsking] = useState(false)
  const receipt = useRef<{ key: string; requestId: string }>(undefined)
  const [busy, setBusy] = useState(false)
  // Set synchronously: two events in one frame must not send two decisions.
  const deciding = useRef(false)
  const [noteError, setNoteError] = useState(false)
  const [stored, setDraft] = useDraft([actor.id, brand.id, review.id].join('/'))
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const askButton = useRef<HTMLButtonElement>(null)
  const record = review.record
  const task = review.workId ? brand.work.find((w) => w.id === review.workId) : undefined
  const now = new Date().toISOString()
  const sourceIssue =
    (review.status === 'waiting' || (review.status === 'approved' && !review.learning)) &&
    reviewSourceIssue(brand, review, now)
  const moduleReview = importedReview(brand, review)
  const myComments =
    asking &&
    review.comments
      ?.filter((c) => c.version === review.version && c.actor.kind === actor.kind && c.actor.id === actor.id)
      .map((c) => c.body)
      .join('\n\n')
  const saved: string = record ? record.body : review.body
  const current = record?.id ? brand.entries.find((e) => e.id === record.id) : undefined
  const bookBlocked = isOpen(review) && bookProposalBlocked(brand, review, current)
  const stale = Boolean(isOpen(review) && record?.id && (!current || current.version !== record.baseVersion))
  const lockedOut = Boolean(current?.locked && actor.role !== 'owner')
  const route = review.approvalProgress
  const stage = route?.stage !== undefined ? reviewStages(review)[route.stage] : undefined
  const mayDecide =
    !moduleReview &&
    canDecide(actor, policy) &&
    (!reviewStages(review).length ||
      (route?.assigned && !route.missingReviewer && !route.voters.some((v) => v.id === actor.id)))
  const mayEdit = !record?.archive && mayDecide && review.status === 'waiting' && !stale && !lockedOut
  const progress = review.status === 'waiting' ? review.approvalProgress : undefined
  const voted = progress?.voters.some((person) => person.id === actor.id)
  const short = progress && progress.eligible < progress.required
  const partial = progress && (!!stage || progress.approved + 1 < progress.required)
  function approvalBlocker() {
    if (bookBlocked) return 'Blocked by Book rules'
    if (sourceIssue) return 'Check source'
    if (stale) return 'Out of date'
    if (lockedOut) return 'Owner approval required'
    if (voted) return 'You approved'
    if (short) return 'Too few reviewers'
    if (progress?.canApprove === false) return 'Approval unavailable'
    if (!progress && (policy.approvals ?? 'one') !== 'one') return 'Waiting for approval details'
  }
  const unavailable = approvalBlocker()
  const approvalLabel = voted
    ? 'You approved'
    : stage
      ? 'Sign off stage'
      : partial
        ? 'Add approval'
        : record
          ? record.archive
            ? 'Approve archive'
            : 'Approve and save'
          : 'Approve content'

  // Until something is typed, an open editor simply follows the latest version.
  const draft =
    stored && !hasTyping(stored) ? { version: review.version, original: saved, text: saved } : stored
  const editing = Boolean(draft && mayEdit)
  const unsaved = Boolean(draft && draft.text.trim() !== saved.trim())
  const conflict = Boolean(draft && unsaved && !busy && draft.version !== review.version)
  const editText = draft?.text ?? saved

  useEffect(() => {
    hold?.(editing || unsaved ? review.id : undefined)
  }, [hold, editing, unsaved, review.id])

  function startEdit() {
    setAsking(false)
    setDraft({ version: review.version, original: saved, text: saved })
    requestAnimationFrame(() => editorRef.current?.querySelector('textarea')?.focus())
  }

  function finishEdit() {
    setDraft()
    requestAnimationFrame(() => (editButton.current ?? heading.current)?.focus())
  }

  async function closeEdit() {
    if (unsaved && !(await discardChanges())) return
    finishEdit()
  }

  async function saveEdit() {
    if (!mayEdit || !draft || busy || !unsaved || conflict || !draft.text.trim()) return
    setBusy(true)
    try {
      await run('edit_review', { id: review.id, version: draft.version, body: draft.text })
      finishEdit()
      notify('Edits saved. This review still needs a decision.')
    } catch {
      /* run already shows the error, and the draft stays open */
    } finally {
      setBusy(false)
    }
  }

  function openNote() {
    setAsking(true)
    requestAnimationFrame(() => noteRef.current?.focus())
  }

  function requestChanges() {
    if (asking) return void decide('changes_requested')
    openNote()
  }

  /** Swipe mode only dismisses the card when it leaves the queue. */
  async function decide(decision: 'approved' | 'changes_requested' | 'declined') {
    // Never decide on the saved text while different text is on screen.
    if (deciding.current || (editing && unsaved) || !mayDecide) return false
    if (decision === 'approved' && (unavailable || review.status !== 'waiting')) return false
    if (decision === 'changes_requested' && !note.trim()) {
      setNoteError(true)
      noteRef.current?.focus()
      return false
    }
    deciding.current = true
    setBusy(true)
    try {
      const args = {
        id: review.id,
        version: review.version,
        policyVersion: policy.version,
        approvalRound: progress?.round,
        stage: progress?.stage,
        decision,
        ...(decision === 'changes_requested' ? { comment: note.trim() } : {}),
      }
      const key = JSON.stringify(args)
      if (receipt.current?.key !== key) receipt.current = { key, requestId: crypto.randomUUID() }
      const pending = run('decide_review', { ...args, requestId: receipt.current.requestId })
      const result = await pending
      setNote('')
      setAsking(false)
      notify(
        decision === 'approved'
          ? result.status === 'waiting'
            ? 'Approval added. Waiting for more approvals.'
            : record
              ? 'Approved and saved to Brain'
              : 'Content approved'
          : decision === 'declined'
            ? 'Declined'
            : 'Sent back with your note',
      )
      heading.current?.focus()
      return result.status !== 'waiting'
    } catch (error) {
      return false
    } finally {
      deciding.current = false
      setBusy(false)
    }
  }

  useLayoutEffect(() => {
    if (!swipeActions) return
    // An open editor or note is unfinished work, so nothing can be swiped past it.
    const ready = mayDecide && review.status === 'waiting' && !busy && !editing && !unsaved && !asking
    swipeActions.current = {
      key: JSON.stringify([
        actor.id,
        actor.role,
        brand.id,
        review.id,
        review.version,
        review.status,
        policy.version,
        progress?.round,
        progress?.stage,
        progress?.approved,
        progress?.required,
        progress?.canApprove,
        current?.version,
        current?.locked,
      ]),
      approve: ready && !unavailable ? () => decide('approved') : undefined,
      requestChanges: ready ? openNote : undefined,
      blocked: unavailable,
      partial,
    }
    return () => {
      swipeActions.current = null
    }
  })

  function change(text: string) {
    if (busy || !mayEdit) return
    setDraft({ ...(draft ?? { version: review.version, original: saved }), text })
  }
  const editActions = editing && (
    <div className="rv-actions">
      <button
        type="button"
        className="btn primary"
        disabled={busy || !unsaved || conflict || !editText.trim()}
        onClick={() => void saveEdit()}
      >
        Save edits
      </button>
      <button type="button" className="btn rd-quiet" disabled={busy} onClick={closeEdit}>
        Cancel
      </button>
    </div>
  )
  const editor =
    mayEdit && draft ? (
      <div
        className="rd-edit"
        ref={editorRef}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || busy) return
          if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return
          e.preventDefault()
          void saveEdit()
        }}
      >
        {conflict && draft && (
          <div className="rv-warning" role="alert">
            <TriangleAlert size={18} aria-hidden="true" />
            <div className="rd-conflict">
              <p>
                <strong>Version {review.version} arrived while you were editing.</strong> Your text is still
                here. Check what differs before replacing the newer version.
              </p>
              <details className="rv-more">
                <summary>Newer version compared with your edits</summary>
                <Diff before={saved} after={draft.text} />
              </details>
              <div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setDraft({ version: review.version, original: saved, text: draft.text })}
                >
                  Keep my edits
                </button>
              </div>
            </div>
          </div>
        )}
        {record ? (
          <MarkdownEditor
            label="Proposed record"
            value={editText}
            onChange={change}
            readOnly={busy}
            maxLength={20_000}
          />
        ) : (
          <textarea
            aria-label="Content"
            value={editText}
            readOnly={busy}
            maxLength={review.workId ? workOutputLimit : 100_000}
            onChange={(e) => change(e.target.value)}
          />
        )}
        {unsaved && !!progress?.approved && <small>Saving a new version resets its approvals.</small>}
        {editActions}
      </div>
    ) : undefined

  return (
    <article className="rv-detail rd" aria-labelledby="rv-title" data-editing={editing || undefined}>
      <header>
        <div className="rd-status-line">
          <Status status={review.status} />
          {!swipeActions && <ReviewLink {...{ brand, review, notify }} />}
        </div>
        <h2 id="rv-title" ref={heading} tabIndex={-1}>
          {reviewHeading(review)}
        </h2>
        {typeof task?.reviewReason === 'string' && task.reviewReason.trim() && (
          <p className="rd-reason">
            <strong>Reason for review</strong> <bdi>{task.reviewReason}</bdi>
          </p>
        )}
        <p className="rv-meta">
          <Who actor={review.submittedBy} />
          <time dateTime={review.updatedAt}>{when(review.updatedAt)}</time>
          <span>Version {review.version}</span>
          {task && !swipeActions && (
            <button type="button" className="bb-text" onClick={() => openItem({ kind: 'work', id: task.id })}>
              View run <ArrowRight size={14} />
            </button>
          )}
        </p>
        {task?.brief && task.description && (
          <details className="module-source" key={task.id}>
            <summary>
              Agent brief <ChevronDown size={14} />
            </summary>
            <p>{task.description}</p>
          </details>
        )}
        {moduleReview && <small>Imported review · Read-only</small>}
        <DraftSources
          brand={brand}
          now={now}
          sources={review.bookRefs}
          openRecord={swipeActions ? undefined : openRecord}
        />
        {!moduleReview && progress && progress.required > 1 && (
          <div className="rd-progress" role="status">
            <progress aria-label="Approvals" value={progress.approved} max={progress.required} />
            <strong>
              {progress.approved} of {progress.required} approvals
            </strong>
            {progress.voters.length > 0 && <span>{progress.voters.map((v) => v.name).join(', ')}</span>}
          </div>
        )}
      </header>

      {!moduleReview && short && (
        <p className="rv-warning" role="status">
          This review needs {progress.required} approvals. Only {progress.eligible}{' '}
          {progress.eligible === 1 ? 'person is' : 'people are'} eligible.
          {current?.locked ? ' Only owners can approve this locked record.' : ''} A brand owner can update the
          rules or team.
        </p>
      )}
      {bookBlocked && (
        <p className="rv-warning" role="status" id="rv-book-block">
          Current Book rules block approval of this agent proposal, even after a person edits it.
        </p>
      )}
      <CorrectionWarnings brand={brand} review={review} />
      {sourceIssue && (
        <p className="rv-warning" role="status">
          {sourceIssue}
        </p>
      )}
      {stale && (
        <div className="rv-warning" role="status">
          <TriangleAlert size={18} aria-hidden="true" />
          <p>
            <strong>This proposal is out of date.</strong>{' '}
            {current
              ? `The record is now version ${current.version}, but this was written against version ${record?.baseVersion}. Send it back for an updated version.`
              : 'The record it changes no longer exists.'}
          </p>
        </div>
      )}

      {draft && unsaved && !mayEdit && (
        <section>
          <div className="rd-top">
            <h3>Your unsaved edits</h3>
            <button type="button" className="btn rd-quiet" disabled={busy} onClick={closeEdit}>
              Discard
            </button>
          </div>
          <p className="muted">This review can no longer be edited. Copy anything you want to keep.</p>
          <p className="rv-copy">{draft.text}</p>
        </section>
      )}

      <section>
        <div className="rd-top">
          <div className="rd-heading">
            <h3>{!record ? 'Content' : review.previous ? 'Proposed change' : 'New record'}</h3>
            {isOpen(review) && mayDecide && !bookBlocked && (
              <DecisionInfo>
                {editing
                  ? 'Saving creates a new version that needs fresh approval.'
                  : review.status === 'changes_requested'
                    ? 'Waiting for a revised version. You can also decline it.'
                    : partial
                      ? 'Your approval counts toward the total. The review stays open until enough people approve this version.'
                      : record
                        ? record.archive
                          ? 'Approving archives this version.'
                          : 'Approving saves exactly what is shown here to Brain.'
                        : 'Approving records your sign-off. Nothing is published or sent.'}
              </DecisionInfo>
            )}
          </div>
          {mayEdit && !editing && (
            <button
              type="button"
              ref={editButton}
              className="btn rd-quiet rd-edit-start"
              disabled={busy}
              onClick={startEdit}
            >
              <Pencil size={14} aria-hidden="true" />
              Edit inline
            </button>
          )}
        </div>
        {record ? (
          <Proposal record={record} previous={review.previous} editor={editor} />
        ) : (
          (editor ?? <p className="rv-copy">{review.body}</p>)
        )}
      </section>

      {!swipeActions && (
        <ReviewLearning p={{ brand, actor, run, notify, openItem, openRecord }} review={review} now={now} />
      )}

      {record && (
        <section className="rd-note">
          <h3>Reason</h3>
          <p className="rv-copy">{review.body}</p>
        </section>
      )}

      {review.decisions.length > 0 && (
        <section>
          <h3>Decisions</h3>
          <ol className="rv-log">
            {review.decisions.map((d: any, n: number) => (
              <li key={n}>
                <Status status={d.partial ? 'vote' : d.decision} />
                <span>
                  <strong>{d.actor.name}</strong>
                  {d.stageName ? ' · ' + d.stageName : ''} on version {d.version},{' '}
                  <time dateTime={d.at}>{when(d.at)}</time>
                </span>
                {d.comment && <p className="rv-copy">{d.comment}</p>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {!swipeActions && !!review.comments?.length && (
        <TeamNotes key={review.id + ':' + review.version} {...{ review, actor, brand, notify, run }} />
      )}
      {review.revisions.length > 0 &&
        (moduleReview ? (
          <VersionChanges review={review} />
        ) : (
          <details className="rv-more">
            <summary>Earlier versions ({review.revisions.length})</summary>
            {review.revisions.map((old: any) => (
              <div className="rv-revision" key={old.version}>
                <h4>
                  Version {old.version}: {old.title}
                </h4>
                <p className="rv-meta">
                  <Who actor={old.submittedBy} />
                  <time dateTime={old.at}>{when(old.at)}</time>
                </p>
                {old.record && <Proposal record={old.record} previous={old.previous} />}
                <p className="rv-copy">{old.body}</p>
                <DraftSources
                  brand={brand}
                  now={now}
                  sources={old.bookRefs}
                  openRecord={swipeActions ? undefined : openRecord}
                />
              </div>
            ))}
          </details>
        ))}

      {isOpen(review) &&
        !moduleReview &&
        !editing &&
        (mayDecide ? (
          <section className="rv-decide rd-bar" aria-label="Your decision">
            {asking && review.status === 'waiting' && (
              <>
                <div className="row apart">
                  <label htmlFor="rv-note">What needs to change?</label>
                  {myComments && !note && myComments.length <= 5000 && (
                    <button
                      className="bb-text"
                      onClick={() => {
                        setNote(myComments)
                        setNoteError(false)
                        noteRef.current?.focus()
                      }}
                    >
                      Use my comments on v{review.version}
                    </button>
                  )}
                </div>
                <textarea
                  id="rv-note"
                  ref={noteRef}
                  rows={3}
                  maxLength={5000}
                  value={note}
                  aria-invalid={noteError}
                  aria-describedby={noteError ? 'rv-note-error' : undefined}
                  onChange={(e) => {
                    setNote(e.target.value)
                    setNoteError(false)
                  }}
                />
                {noteError && (
                  <p id="rv-note-error" className="rv-error" role="alert">
                    Say what needs to change first.
                  </p>
                )}
              </>
            )}
            {!asking && lockedOut && (
              <p id="rv-next" className="muted">
                This record is locked. Only owners can approve changes.
              </p>
            )}
            <div className="rv-actions rd-glass">
              {review.status === 'waiting' && (
                <>
                  {!asking && (
                    <button
                      className="btn primary"
                      disabled={busy || !!unavailable}
                      aria-label={approvalLabel}
                      title={unavailable || approvalLabel}
                      aria-describedby={
                        bookBlocked ? 'rv-book-block' : lockedOut ? 'rv-next' : 'rd-info-text'
                      }
                      onClick={() => decide('approved')}
                    >
                      <Check size={17} />
                      <span>{approvalLabel}</span>
                    </button>
                  )}
                  <button
                    ref={askButton}
                    aria-label="Request changes"
                    title="Request changes"
                    className={asking ? 'btn primary' : 'btn'}
                    disabled={busy}
                    onClick={requestChanges}
                  >
                    <MessageSquare size={16} />
                    <span>Request changes</span>
                  </button>
                </>
              )}
              {asking && review.status === 'waiting' ? (
                <button
                  className="btn rd-quiet"
                  disabled={busy}
                  onClick={() => {
                    setAsking(false)
                    setNoteError(false)
                    askButton.current?.focus()
                  }}
                >
                  Cancel
                </button>
              ) : (
                <button
                  className="btn rd-quiet rd-decline"
                  disabled={busy}
                  aria-label="Decline"
                  title="Decline"
                  onClick={() => decide('declined')}
                >
                  <CircleSlash size={16} />
                  <span>Decline</span>
                </button>
              )}
            </div>
          </section>
        ) : (
          <p className="muted rv-decide">
            {voted
              ? 'You signed this stage. Waiting for other reviewers.'
              : stage
                ? 'Waiting for the assigned reviewers.'
                : review.status === 'changes_requested'
                  ? 'Waiting for a revised draft.'
                  : policy.approver === 'owner'
                    ? 'Brand owners decide this review.'
                    : 'Owners and editors decide this review.'}
          </p>
        ))}
    </article>
  )
}

export default function Reviews(
  props: PageProps & { swipe?: boolean; filter: (filters: ReviewFilters, id?: string) => void },
) {
  const { brand, filter } = props
  const policy = getReviewPolicy(brand)
  const target = props.destination?.kind === 'reviews' ? props.destination : undefined
  const item = target?.id ? brand.reviews.find((r) => r.id === target.id) : undefined
  // Direct links follow a review into Sent back or History after a decision.
  const filters = { ...target?.filters }
  if (item && !filters.mine && filters.status !== 'all') {
    filters.status =
      item.status === 'waiting'
        ? undefined
        : item.status === 'changes_requested'
          ? 'changes_requested'
          : 'history'
  }
  const view = filters.status ?? 'waiting'
  const narrowed = Boolean(filters.q?.trim() || filters.module || filters.mine)
  const detail = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  // A module can have several kinds of work. Only reviews contribute to the inbox.
  const sources = useMemo(() => {
    const tasks = new Map(brand.work.map((task) => [task.id, task]))
    return brand.reviews.map((review) => {
      const task = tasks.get(review.workId)
      const brief = task?.brief ? task.description : undefined
      const source =
        review.social || task?.social ? 'social' : task?.search || review.searchStages ? 'search' : 'brain'
      const label =
        source === 'brain'
          ? review.record
            ? sectionName(review.record.section)
            : brief
              ? 'Agent brief'
              : 'Content'
          : moduleCatalog[source].name
      return { review, source, label, brief }
    })
  }, [brand])
  const modules = (Object.keys(moduleCatalog) as (keyof typeof moduleCatalog)[]).filter(
    (key) => filters.module === key || sources.some((row) => row.source === key),
  )

  const matches = useMemo(() => {
    const words = filters.q?.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return sources
      .filter(({ review: r, source, label, brief }) => {
        if (filters.module && source !== filters.module) return false
        if (!words?.length) return true
        const text = [
          label,
          source === 'brain' ? 'Brand Brain' : source,
          r.title,
          r.body,
          brief,
          r.record?.title,
          r.record?.body,
          r.record?.section,
          ...tagsOf(r.record ?? {}),
          r.submittedBy.name,
          statusNames[r.status],
          ...(r.comments ?? []).flatMap((note) => [note.actor.name, note.body]),
          ...r.decisions.flatMap((d: any) => [d.actor.name, d.comment]),
        ]
          .join(' ')
          .toLowerCase()
        return words.every((w) => text.includes(w))
      })
      .sort((a, b) => String(b.review.updatedAt).localeCompare(String(a.review.updatedAt)))
  }, [sources, filters.module, filters.q])
  const queues = {
    waiting: matches.filter(
      ({ review }) => review.status === 'waiting' && (!filters.mine || review.approvalProgress?.canApprove),
    ),
    changes_requested: matches.filter(({ review }) => review.status === 'changes_requested'),
    history: matches.filter(({ review }) => !isOpen(review)),
    all: matches,
  }
  const shown = queues[view]
  const chosen = item && shown.some(({ review }) => review.id === item.id) ? item.id : undefined
  // A missing handoff must never show decision controls for a different draft.
  const missing = !!target?.id && !item
  const selected = missing ? undefined : chosen ? item : shown[0]?.review
  useEffect(() => {
    if (chosen) detail.current?.querySelector<HTMLElement>('#rv-title')?.focus()
  }, [chosen])
  const back = () => {
    filter(filters)
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('.rv-item')?.focus())
  }

  if (props.swipe) {
    return (
      <ReviewDeck
        actor={props.actor}
        navigate={props.navigate}
        brand={brand}
        queue={new Set(queues.waiting.map(({ review }) => review.id))}
        returnTo={reviewPath(brand.id, filters)}
        canDecide={canDecide(props.actor, policy)}
        notify={props.notify}
      >
        {(review, hold, actions) => (
          <Detail
            key={review.id}
            hold={hold}
            swipeActions={actions}
            {...props}
            review={review}
            policy={policy}
          />
        )}
      </ReviewDeck>
    )
  }

  const QueueIcon = queueViews[view].icon
  const SourceIcon = filters.module
    ? { brain: BookOpen, social: MessageSquare, search: Scan }[filters.module]
    : Layers
  const sourceName = !filters.module
    ? 'All modules'
    : filters.module === 'brain'
      ? 'Brand Brain'
      : moduleCatalog[filters.module].name

  return (
    <div className="reviews">
      <h1 className="rv-sr">Reviews</h1>
      <ReviewSettingsLink actor={props.actor} brand={brand} navigate={props.navigate} />
      {missing && (
        <p role="status" className="muted">
          This review is unavailable. Choose another review below.
        </p>
      )}
      <div className={`rv-layout${chosen ? ' rv-open' : ''}${selected ? '' : ' rv-none'}`}>
        <header className="rv-controls">
          {chosen && (
            <button type="button" className="rv-back" onClick={back}>
              <ArrowLeft size={16} /> All reviews
            </button>
          )}
          <div className="rv-toolbar" role="group" aria-label="Filter reviews">
            <label className="rv-search">
              <Search size={16} aria-hidden="true" />
              <span className="rv-sr">Search reviews</span>
              <input
                type="search"
                value={filters.q ?? ''}
                placeholder="Search"
                onChange={(e) => filter({ ...filters, q: e.target.value })}
              />
            </label>
            <div
              className="rv-filter-choice rv-status-choice"
              data-active={filters.status}
              title={queueViews[view].name + ' · ' + shown.length}
            >
              <select
                aria-label="Review status"
                value={view}
                onChange={(e) =>
                  filter({
                    ...filters,
                    status:
                      e.target.value === 'waiting' ? undefined : (e.target.value as ReviewFilters['status']),
                    mine: undefined,
                  })
                }
              >
                {(Object.keys(queueViews) as (keyof typeof queueViews)[]).map((key) => (
                  <option key={key} value={key}>
                    {queueViews[key].name} · {queues[key].length}
                  </option>
                ))}
              </select>
              <span className="rv-symbol" aria-hidden="true">
                <QueueIcon size={17} />
                <span>{shown.length}</span>
              </span>
            </div>
            {(modules.length > 0 || filters.module) && (
              <div
                className="rv-filter-choice rv-module-choice"
                data-active={filters.module}
                title={sourceName}
              >
                <select
                  aria-label="Filter by module"
                  value={filters.module ?? ''}
                  onChange={(e) =>
                    filter({ ...filters, module: (e.target.value || undefined) as ReviewFilters['module'] })
                  }
                >
                  <option value="">All modules</option>
                  <option value="brain">Brand Brain</option>
                  {modules.map((key) => (
                    <option key={key} value={key}>
                      {moduleCatalog[key].name}
                    </option>
                  ))}
                </select>
                <span className="rv-symbol" aria-hidden="true">
                  <SourceIcon size={18} />
                </span>
              </div>
            )}
            {view === 'waiting' && (
              <button
                className="rv-mine"
                title="For me"
                aria-label="For me"
                type="button"
                aria-pressed={!!filters.mine}
                onClick={() => filter({ ...filters, mine: filters.mine ? undefined : '1' })}
              >
                <User size={17} /> <span>For me</span>
              </button>
            )}
          </div>
          <div className="rv-tools">
            {view === 'waiting' && shown.length > 0 && (
              <a
                className="rv-swipe-link"
                aria-label="Swipe mode"
                title="Swipe mode · Opens in a new tab"
                href={reviewPath(brand.id, filters, true)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <SwipeCards size={19} /> <span>Swipe mode</span>
              </a>
            )}
          </div>
        </header>
        <div className="rv-list" ref={list}>
          {shown.length === 0 ? (
            <div className="rv-empty">
              <Inbox size={24} aria-hidden="true" />
              <h2>
                {narrowed
                  ? 'No matching reviews'
                  : view === 'all'
                    ? 'No reviews yet'
                    : view === 'waiting'
                      ? 'Nothing needs a decision'
                      : view === 'history'
                        ? 'No decisions yet'
                        : 'Nothing sent back'}
              </h2>
              <p className="muted">
                {narrowed
                  ? 'Try a different search or filter.'
                  : view === 'waiting' || view === 'all'
                    ? 'New requests will appear here.'
                    : view === 'history'
                      ? 'Settled reviews will appear here.'
                      : 'Drafts awaiting revisions appear here.'}
              </p>
              {narrowed && (
                <button type="button" className="bb-text" onClick={() => filter({ status: filters.status })}>
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <ul>
              {shown.map(({ review: r, label }) => (
                <li key={r.id}>
                  <button
                    className="rv-item"
                    aria-current={selected?.id === r.id ? 'true' : undefined}
                    onClick={() => filter(filters, r.id)}
                  >
                    <span className="rv-item-top">
                      <span>{label}</span>
                      <time dateTime={r.updatedAt} title={when(r.updatedAt)}>
                        {new Date(r.updatedAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </time>
                    </span>
                    <strong>{reviewHeading(r)}</strong>
                    {reviewStages(r).length > 0 && r.approvalProgress ? (
                      <small>
                        {reviewStages(r)[r.approvalProgress.stage ?? reviewStages(r).length]?.name ??
                          'Brand approval'}
                        {r.approvalProgress.canApprove ? ' · Your turn' : ''}
                      </small>
                    ) : null}
                    <span className="rv-item-top">
                      <Who actor={r.submittedBy} />
                      {!!r.comments?.length && (
                        <span className="rv-comments" title="Team comments">
                          <MessageSquare size={14} />
                          {r.comments.length}
                          <span className="rv-sr">
                            {r.comments.length === 1 ? ' team comment' : ' team comments'}
                          </span>
                        </span>
                      )}
                      {(view === 'history' || view === 'all') && <Status status={r.status} />}
                    </span>
                    {r.status === 'waiting' && r.approvalProgress && r.approvalProgress.required > 1 && (
                      <small>
                        {r.approvalProgress.approved} of {r.approvalProgress.required} approvals
                      </small>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {selected && (
          <div className="rv-pane" ref={detail}>
            <Detail key={selected.id} {...props} review={selected} policy={policy} />
          </div>
        )}
      </div>
    </div>
  )
}
