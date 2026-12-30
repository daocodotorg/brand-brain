import { confirmAction } from './confirmAction'
import { ReviewSettingsLink } from './ReviewSettingsLink'
import type { PageProps } from './shared'
import { reviewStages } from '../domain/moduleSettings'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as SwipeEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useAskAgent } from './AskWorkspace'
import { ArrowLeft, Bot, Check, ChevronLeft, ChevronRight, CircleCheck, Lock, RotateCcw } from './Icons'
import type { Brand, Review } from '../domain/types'
import './review-deck.css'

/** What a swipe may do right now. Detail owns the rules, and leaves out what is not allowed. */
export interface SwipeActions {
  /** Person, review, version and rules on screen. A swipe only counts if this never changed under it. */
  key: string
  /** True only when the review is settled. A partial vote stays on the card. */
  approve?: () => Promise<boolean>
  partial?: boolean
  /** Opens the note. It never sends anything. */
  requestChanges?: () => void
  /** Why approving is unavailable. */
  blocked?: string
}
type Direction = 'left' | 'right'
interface Gesture {
  id: number
  x: number
  y: number
  key: string
  swiping: boolean
}

/** Movement before a drag is read as horizontal or vertical. */
const START_PX = 10
/** Horizontal travel must beat vertical by this much, both to start and to count. */
const STRAIGHT = 1.6
/** The screen edges belong to the phone's own Back gesture. */
const EDGE_PX = 24
/** A long, deliberate drag: 40% of the card, from 120 to 180px. A quick flick is never enough. */
const swipeDistance = (width: number) => Math.min(180, Math.max(120, width * 0.4))
const controls =
  'a,button,summary,label,input,textarea,select,video,audio,[contenteditable],[role=button],.rd-edit,.rd-info,.rd-bar'

/** Arrows browse and never decide. A long swipe right approves, and left opens the note. */
export default function ReviewDeck({
  brand,
  actor,
  navigate,
  queue,
  returnTo,
  canDecide,
  notify,
  children,
}: {
  actor: PageProps['actor']
  navigate: PageProps['navigate']
  brand: Brand
  queue: Set<string>
  returnTo: string
  canDecide: boolean
  notify: (message: string) => void
  children: (review: Review, hold: (id?: string) => void, swipe: RefObject<SwipeActions | null>) => ReactNode
}) {
  // Maintain creation order across edits, and keep the current card when a new proposal arrives.
  // Keep a draft reachable even if someone else settles it in another tab.
  const { ask, unsent } = useAskAgent()
  const [held, hold] = useState<string>()
  const pending = brand.reviews.filter((r) => queue.has(r.id) || r.id === held).reverse()
  const [position, setPosition] = useState({ id: pending[0]?.id, index: 0 })
  const match = pending.findIndex((r) => r.id === position.id)
  const index = match >= 0 ? match : Math.min(position.index, pending.length - 1)
  const review = pending[index]
  const progress = review?.approvalProgress
  const teamStep = progress?.stage !== undefined && review && reviewStages(review)[progress.stage]
  const partial = progress && (teamStep || progress.approved + 1 < progress.required)
  const card = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const actions = useRef<SwipeActions | null>(null)
  const gesture = useRef<Gesture | undefined>(undefined)
  const [drag, setDrag] = useState<{ to: Direction; armed: boolean; blocked?: string }>()
  // The version flying off after a swipe. It stays away until Brain drops it from the queue.
  const [leaving, setLeaving] = useState<string>()
  const total = pending.length
  useEffect(() => {
    if (review && (review.id !== position.id || index !== position.index))
      setPosition({ id: review.id, index })
  }, [review?.id, index, position])
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [review?.id])
  const shown = review && review.id + '/' + review.version
  const gone = Boolean(shown && leaving === shown)

  function cancel() {
    gesture.current = undefined
    stage.current?.style.removeProperty('--swipe-x')
    stage.current?.style.removeProperty('--swipe-progress')
    setDrag(undefined)
  }
  // Runs after Detail has updated its actions: let go if the card is no longer what was grabbed.
  useLayoutEffect(() => {
    const held = gesture.current
    if (!held || held.key === actions.current?.key) return
    cancel()
    if (held.swiping && review) notify('This review changed. Check it before deciding.')
  })
  useEffect(() => {
    const key = (event: KeyboardEvent) => event.key === 'Escape' && cancel()
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key)
    }
  }, [])

  function grab(event: SwipeEvent<HTMLDivElement>) {
    // A second finger is a pinch, never a swipe.
    if (gesture.current) return cancel()
    const now = actions.current
    const mouse = event.pointerType === 'mouse'
    if (
      gone ||
      !(now?.approve || now?.requestChanges) ||
      !event.isPrimary ||
      event.button > 0 ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (event.target as Element).closest(controls) ||
      (!mouse &&
        (event.clientX < EDGE_PX ||
          event.clientX > window.innerWidth - EDGE_PX ||
          window.getSelection()?.toString()))
    )
      return
    gesture.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      key: now.key,
      swiping: false,
    }
  }

  /** Follows the pointer. Returns the direction letting go here would mean. */
  function follow(event: SwipeEvent<HTMLDivElement>): Direction | undefined {
    const start = gesture.current
    const element = card.current
    if (!start || !element || start.id !== event.pointerId) return
    const now = actions.current
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    const straight = Math.abs(dx) > STRAIGHT * Math.abs(dy)
    if (!start.swiping) {
      if (Math.hypot(dx, dy) < START_PX) return
      // Up or down belongs to the page for the rest of this touch.
      if (!straight) {
        cancel()
        return
      }
      start.swiping = true
      const box = element.getBoundingClientRect()
      element.style.transformOrigin = `50% ${start.y - box.top}px`
      try {
        element.setPointerCapture(event.pointerId)
      } catch {
        /* The pointer has already gone. */
      }
    }
    if (event.pointerType === 'mouse') window.getSelection()?.removeAllRanges()
    const to: Direction = dx > 0 ? 'right' : 'left'
    const allowed = Boolean(to === 'right' ? now?.approve : now?.requestChanges)
    const progress = Math.min(1, Math.abs(dx) / swipeDistance(element.offsetWidth))
    const armed = allowed && straight && progress === 1
    const blocked = allowed ? undefined : (now?.blocked ?? 'Not available')
    stage.current?.style.setProperty('--swipe-x', `${allowed ? dx : dx * 0.12}px`)
    stage.current?.style.setProperty('--swipe-progress', String(progress))
    setDrag((old) =>
      old?.to === to && old.armed === armed && old.blocked === blocked ? old : { to, armed, blocked },
    )
    return armed ? to : undefined
  }

  async function release(event: SwipeEvent<HTMLDivElement>) {
    const start = gesture.current
    if (start?.id !== event.pointerId) return
    const to = follow(event)
    cancel()
    const now = actions.current
    if (!to || !now || now.key !== start.key) return
    if (to === 'left') return now.requestChanges?.()
    if (!now.approve) return
    if (!now.partial) setLeaving(shown)
    if (!(await now.approve())) setLeaving(undefined)
  }

  async function move(step: number) {
    const next = pending[index + step]
    if (!next || held) return
    const note = card.current?.querySelector<HTMLTextAreaElement>('#rv-note')
    if (
      note?.value &&
      !(await confirmAction(
        'Switch reviews?',
        'Your unsent feedback on this review will be lost.',
        'Discard feedback',
      ))
    )
      return
    setPosition({ id: next.id, index: index + step })
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        document.querySelector('dialog[open]') ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing
      )
        return
      if ((event.target as HTMLElement)?.closest?.('textarea,input,select,[contenteditable=true],.md-editor'))
        return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        move(event.key === 'ArrowLeft' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <main className="reviews rv-deck">
      <header className="rv-deck-head">
        <a href={returnTo} aria-label="Back to reviews">
          <ArrowLeft size={17} aria-hidden="true" /> Reviews
        </a>
        <h1>
          {brand.name}
          <span className="rv-sr"> swipe mode</span>
        </h1>
        <button
          className="shell-icon phone-ask"
          title="Ask an agent"
          aria-label="Ask an agent"
          aria-description={unsent ? 'Resume unsent brief' : undefined}
          onClick={ask}
        >
          <Bot size={19} />
          {unsent && <i />}
        </button>
        {review && (
          <nav aria-label="Browse pending reviews">
            <button aria-label="Previous review" disabled={!index || !!held} onClick={() => move(-1)}>
              <ChevronLeft size={19} />
            </button>
            <span aria-live="polite" aria-atomic="true">
              {index + 1} of {total}
              <span className="rv-sr"> · {review.title}</span>
            </span>
            <button aria-label="Next review" disabled={index === total - 1 || !!held} onClick={() => move(1)}>
              <ChevronRight size={19} />
            </button>
          </nav>
        )}
      </header>
      <ReviewSettingsLink actor={actor} brand={brand} navigate={navigate} />
      {review ? (
        <>
          <div
            className="rv-deck-stage"
            ref={stage}
            data-swipe={drag?.to}
            data-armed={drag?.armed || undefined}
            data-blocked={drag?.blocked ? true : undefined}
            data-leaving={gone || undefined}
          >
            <div
              className="rv-deck-card"
              key={review.id}
              ref={card}
              inert={gone}
              onPointerDown={grab}
              onPointerMove={(event) => {
                // The button came up somewhere this page could not see.
                if (event.pointerType === 'mouse' && gesture.current && !event.buttons) cancel()
                else follow(event)
              }}
              onPointerUp={(event) => void release(event)}
              onPointerCancel={cancel}
              onLostPointerCapture={(event) => {
                // Touches start captured by the text under the finger; only losing the card's own counts.
                if (event.target === event.currentTarget && gesture.current) cancel()
              }}
              // A double click and drag still selects text.
              onMouseDown={(event) => {
                if (event.detail > 1) cancel()
              }}
              onDragStart={(event) => {
                if (gesture.current) event.preventDefault()
              }}
            >
              {children(review, hold, actions)}
            </div>
            {drag && (
              <div className="rv-swipe-badge" aria-hidden="true">
                {drag.blocked ? (
                  <Lock size={18} />
                ) : drag.to === 'right' ? (
                  <Check size={20} />
                ) : (
                  <RotateCcw size={18} />
                )}
                {drag.blocked ??
                  (drag.to === 'right'
                    ? partial
                      ? drag.armed
                        ? 'Release to add approval'
                        : 'Add approval'
                      : drag.armed
                        ? 'Release to approve'
                        : 'Approve'
                    : drag.armed
                      ? 'Release to add a note'
                      : 'Request changes')}
              </div>
            )}
            {gone && (
              <p className="rv-deck-saving muted" role="status">
                Approving…
              </p>
            )}
          </div>
          {!held && (canDecide || total > 1) && (
            <p className="rv-deck-hint muted">
              {canDecide && (
                <span>
                  {progress?.stage !== undefined && !progress.canApprove
                    ? 'Waiting for the assigned reviewers.'
                    : progress?.canApprove === false
                      ? 'Swipe left to request changes.'
                      : partial
                        ? 'Swipe right to add your approval, left to request changes.'
                        : 'Swipe right to approve, left to request changes.'}
                </span>
              )}{' '}
              {total > 1 && <span className="rv-deck-keys">Arrow keys browse.</span>}
            </p>
          )}
        </>
      ) : (
        <div className="rv-empty" role="status">
          <CircleCheck aria-hidden="true" size={28} />
          <h2>All caught up</h2>
          <p className="muted">No more reviews in this queue.</p>
          <a href={returnTo}>Back to reviews</a>
        </div>
      )}
    </main>
  )
}
