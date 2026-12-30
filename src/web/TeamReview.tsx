import { memo, useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { importedReview } from '../domain/reviews'
import type { Review } from '../domain/types'
import type { PageProps } from './shared'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  History,
  Link2,
  TextQuote,
  TriangleAlert,
  X,
} from './Icons'
import { initials } from './visual'
import './team-review.css'

type Props = Pick<PageProps, 'actor' | 'brand' | 'notify' | 'run'> & { review: Review }

export function ReviewLink({ brand, review, notify }: Pick<Props, 'brand' | 'review' | 'notify'>) {
  const [manual, setManual] = useState('')
  async function copy() {
    // Never copy query parameters or an invite from the current location.
    const url = new URL(location.origin + location.pathname)
    url.hash = '/' + encodeURIComponent(brand.id) + '/reviews/' + encodeURIComponent(review.id)
    try {
      await navigator.clipboard.writeText(url.href)
      setManual('')
      notify('Review link copied. Only signed-in brand members can open it.')
    } catch {
      setManual(url.href)
    }
  }
  return (
    <>
      <button
        type="button"
        className="mr-link"
        aria-label="Copy review link"
        onClick={copy}
        title="For signed-in brand members only"
      >
        <Link2 size={15} /> Copy review link
      </button>
      {manual && (
        <label className="mr-manual">
          Copy this link for signed-in brand members
          <input readOnly value={manual} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
    </>
  )
}

type Note = NonNullable<Review['comments']>[number]
const recentCount = 4
const commentLimit = 2000

function CommentBody({ body }: { body: string }) {
  const copy = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [long, setLong] = useState(false)
  // Quoted excerpts stay plain text in runs, archives and agent handoffs.
  const excerpt = body.match(/^[^\n]+ · v\d+ “[^\n]+”\n/)?.[0]
  useLayoutEffect(() => {
    const el = copy.current!
    const measure = () => setLong(el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 4 + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [body])
  return (
    <>
      <div className="mr-copy" ref={copy} data-open={expanded || undefined}>
        {excerpt && <span dir="auto">{excerpt.trimEnd()}</span>}
        <p dir="auto">{body.slice(excerpt?.length ?? 0)}</p>
      </div>
      {long && (
        <button
          type="button"
          className="mr-link"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  )
}

// An expanded history can be large. Typing a reply should leave its rows alone.
const CommentRow = memo(function CommentRow({
  note,
  tone,
  showVersion,
  quote,
  busy,
}: {
  note: Note
  tone: number
  showVersion: boolean
  quote?: (source: string, label: string, version: number) => void
  busy: boolean
}) {
  const by = note.actor.name
  const when = new Date(note.at)
  const today = new Date()
  const time = when.toLocaleString(undefined, {
    ...(when.toDateString() !== today.toDateString() && { month: 'short', day: 'numeric' }),
    ...(when.getFullYear() !== today.getFullYear() && { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  })
  return (
    <li className="mr-comment">
      <span className="mr-avatar" data-tone={tone} aria-hidden="true">
        {initials(by)}
      </span>
      <div>
        <div className="mr-byline">
          <strong dir="auto">{by}</strong>
          <time dateTime={note.at} title={when.toLocaleString()}>
            {time}
          </time>
          {showVersion && <span>v{note.version}</span>}
        </div>
        <CommentBody body={note.body} />
      </div>
      {quote && (
        <button
          type="button"
          className="mr-tool mr-quote"
          disabled={busy}
          aria-label={'Quote ' + by + ' on version ' + note.version}
          title="Quote comment"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => quote(note.body, by, note.version)}
        >
          <TextQuote size={16} />
        </button>
      )}
    </li>
  )
})

export function TeamNotes({ review, actor, brand, notify, run }: Props) {
  const [text, setText] = useState('')
  const [excerpt, setExcerpt] = useState('')
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState('')
  const [expanded, setExpanded] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const thread = useRef<HTMLOListElement>(null)
  const audience = useId()
  const historyId = useId()
  const comments = review.comments ?? []
  const authors = [...new Set(comments.map((note) => note.actor.id))]
  const versions = [...new Set(comments.map((note) => note.version))].sort((a, b) => b - a)
  const filtered = version ? comments.filter((note) => note.version === Number(version)) : comments
  const earlier = Math.max(0, filtered.length - recentCount)
  const visible = expanded ? filtered : filtered.slice(earlier)
  const sentBack = review.status === 'changes_requested'
  const writable =
    !importedReview(brand, review) &&
    actor.kind === 'person' &&
    actor.role !== 'viewer' &&
    (sentBack || review.status === 'waiting')
  const body = (excerpt ? excerpt + '\n' : '') + text.trim()
  const ready = !!text.trim() && body.length <= commentLimit && !busy
  const quoteLabel = 'Quote result'

  useLayoutEffect(() => {
    if (thread.current) thread.current.scrollTop = 0
  }, [expanded, version])
  useLayoutEffect(() => {
    const el = field.current
    if (!el || CSS.supports('field-sizing', 'content')) return
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [text])
  useLayoutEffect(() => {
    const el = field.current
    const form = el?.form
    if (!form) return
    // Keep the last line and send button clear of the floating decision controls.
    const observer = new ResizeObserver(() => {
      if (document.activeElement === el) form.scrollIntoView({ block: 'nearest' })
    })
    observer.observe(form)
    return () => observer.disconnect()
  }, [writable])
  const quote = useCallback((source: string, label: string, version: number) => {
    const selection = window.getSelection()?.toString().trim()
    const value = (selection && source.includes(selection) ? selection : source.trim()).replace(/\s+/g, ' ')
    const preview = Array.from(value).slice(0, 180).join('')
    setExcerpt(label + ' · v' + version + ' “' + preview + (preview.length < value.length ? '…' : '') + '”')
    field.current?.focus()
  }, [])
  async function submit() {
    if (busy || !writable || !ready) return
    setBusy(true)
    try {
      await run('comment_review', { id: review.id, version: review.version, body })
      setText('')
      setExcerpt('')
      setExpanded(false)
      setVersion('')
      field.current?.focus()
      notify('Comment added.')
    } catch {
      // The shared request handler shows the error.
    } finally {
      setBusy(false)
    }
  }
  if (!writable && !comments.length) return null
  return (
    <section className="mr-chat">
      {!!comments.length && (
        <div className="mr-heading mr-discussion">
          <h3>
            Comments <span>{filtered.length}</span>
          </h3>
          {earlier > 0 && (
            <button
              type="button"
              className="mr-earlier"
              aria-label={
                expanded
                  ? 'Show latest'
                  : 'Show ' + earlier + ' earlier ' + (earlier === 1 ? 'comment' : 'comments')
              }
              aria-expanded={expanded}
              aria-controls={historyId}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ChevronDown size={15} /> : <History size={15} />}
              {expanded ? 'Latest' : earlier + ' earlier'}
            </button>
          )}
          {versions.length > 1 && (
            <select
              aria-label="Filter comments by version"
              value={version}
              onChange={(e) => {
                setVersion(e.target.value)
                setExpanded(false)
              }}
            >
              <option value="">All versions</option>
              {versions.map((v) => (
                <option key={v} value={v}>
                  Version {v}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {!!visible.length && (
        <ol
          id={historyId}
          className="mr-thread"
          aria-label="Comment history"
          ref={thread}
          data-expanded={expanded || undefined}
          tabIndex={expanded ? 0 : undefined}
        >
          {visible.map((note, i) => (
            <CommentRow
              key={note.at + ':' + note.actor.id + ':' + (filtered.length - visible.length + i)}
              note={note}
              tone={authors.indexOf(note.actor.id) % 4}
              showVersion={versions.length > 1 && !version && note.version !== visible[i - 1]?.version}
              busy={busy}
              quote={writable ? quote : undefined}
            />
          ))}
        </ol>
      )}
      {writable && (
        <form
          className="mr-composer"
          data-dirty={!!body || undefined}
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div className="mr-input">
            {excerpt && (
              <div className="mr-quote-preview">
                <TextQuote size={15} />
                <span dir="auto">{excerpt}</span>
                <button
                  type="button"
                  disabled={busy}
                  aria-label="Remove quote"
                  className="mr-tool"
                  onClick={() => {
                    setExcerpt('')
                    field.current?.focus()
                  }}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            <div className="mr-write">
              <textarea
                ref={field}
                aria-label="Team comment"
                aria-describedby={audience}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                rows={1}
                placeholder="Add a team comment…"
                value={text}
                readOnly={busy}
                dir="auto"
                maxLength={commentLimit}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  e.stopPropagation()
                  if (ready) e.currentTarget.form?.requestSubmit()
                }}
              />
              <button
                type="button"
                className="mr-tool"
                disabled={busy}
                aria-label={quoteLabel}
                title={quoteLabel + ' or selected text'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => quote(review.body, 'Result', review.version)}
              >
                <TextQuote size={18} />
              </button>
              <button
                type="submit"
                className="mr-tool mr-send"
                aria-label="Comment"
                title="Comment (⌘ / Ctrl + Enter)"
                disabled={!ready}
              >
                <ArrowRight size={18} />
              </button>
            </div>
          </div>
          <small className="mr-audience" id={audience}>
            <span>v{review.version} · Team and agents</span>
            {body.length >= 1800 && (
              <span role="status" data-over={body.length > commentLimit || undefined}>
                {body.length} / {commentLimit}
              </span>
            )}
          </small>
        </form>
      )}
    </section>
  )
}
