import { connectionNames } from './agentNames'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, Lock, Send, Users, X } from './Icons'
import { initials } from './visual'
import { date } from './workPresentation'
import type { PageProps } from './shared'

type Props = Pick<PageProps, 'brand' | 'actor'> & {
  id: string
  open: boolean
  close: () => void
  messages: PageProps['brand']['messages']
  busy: boolean
  makePlaybook: () => void
  send: (body: string, to?: string) => Promise<boolean>
}

export function WorkNotes({ id, open, close, brand, actor, messages, busy, send, makePlaybook }: Props) {
  const panel = useRef<HTMLElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  const follow = useRef(true)
  const audienceId = useId()
  const [recipient, setRecipient] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const names = connectionNames(brand.agents)
  const agent = names.get(recipient)
  const disconnected = !!recipient && !agent
  const write = actor.role !== 'viewer'
  const ready = write && !busy && !sending && !disconnected && !!body.trim()
  const audience = agent ? 'Only you and ' + agent : 'Everyone in this brand'
  const action = recipient ? 'Send privately' : 'Post note'

  useEffect(() => {
    if (!open) return
    follow.current = true
    const target = input.current ?? dismiss.current
    target?.focus({ preventScroll: true })
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  useEffect(() => {
    // Leave the reader in place if they scrolled up to read older notes.
    if (!open || !follow.current || !log.current) return
    log.current.scrollTop = log.current.scrollHeight
    if (document.activeElement === input.current) input.current?.form?.scrollIntoView({ block: 'nearest' })
  }, [open, messages.at(-1)?.id])

  useEffect(() => {
    if (open && (failed || disconnected)) input.current?.form?.scrollIntoView({ block: 'nearest' })
  }, [open, failed, disconnected])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ready) return
    input.current?.focus({ preventScroll: true })
    setFailed(false)
    setSending(true)
    follow.current = true
    const sent = await send(body.trim(), recipient || undefined)
    setSending(false)
    if (sent) setBody('')
    else setFailed(true)
  }

  return (
    <section
      ref={panel}
      id={id}
      hidden={!open}
      className="work-notes"
      aria-label="Run notes"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.defaultPrevented) {
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="work-notes-head">
        <h3>Run notes</h3>
        {!messages.length && <small>No notes yet</small>}
        <button type="button" ref={dismiss} aria-label="Close notes" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {messages.length > 0 && (
        <div
          className="work-notes-log"
          role="log"
          aria-label="Conversation"
          ref={log}
          tabIndex={0}
          onScroll={({ currentTarget: el }) => {
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
          }}
        >
          {messages.map((m) => (
            <div key={m.id} className="work-comment">
              <span aria-hidden="true" className="work-initials">
                {initials(m.author)}
              </span>
              <div>
                <small>
                  <strong>{m.author}</strong>
                  <time dateTime={m.at}>{date(m.at)}</time>
                  {m.to && (
                    <span>
                      <Lock size={12} /> Private ·{' '}
                      {m.to === actor.id ? 'to you' : (names.get(m.to) ?? 'former agent')}
                    </span>
                  )}
                </small>
                <p dir="auto">{m.body}</p>
              </div>
            </div>
          ))}
        </div>
      )}
      {write && messages.some((m) => !m.to) && (
        <button type="button" className="bb-text" disabled={busy || sending} onClick={makePlaybook}>
          Create Playbook from shared notes
        </button>
      )}
      {write && (
        <form className="work-note-form" aria-busy={sending} onSubmit={submit}>
          <textarea
            ref={input}
            name="body"
            value={body}
            readOnly={busy || sending}
            onChange={(e) => {
              setBody(e.target.value)
              setFailed(false)
            }}
            aria-label="Message"
            aria-describedby={audienceId}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            rows={1}
            required
            maxLength={4000}
            placeholder={recipient ? 'Write a private note…' : 'Add a note or ask a question…'}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return
              e.preventDefault()
              if (ready && !e.repeat) e.currentTarget.form?.requestSubmit()
            }}
          />
          <div className="work-actions">
            <div className="work-audience">
              {recipient ? <Lock size={14} /> : <Users size={15} />}
              {brand.agents.length || recipient ? (
                <>
                  <span className="sr" id={audienceId}>
                    {disconnected ? 'Disconnected agent' : audience}
                  </span>
                  <select
                    disabled={busy || sending}
                    aria-label="Send message to"
                    title={disconnected ? undefined : audience}
                    value={recipient}
                    onChange={(e) => {
                      setRecipient(e.target.value)
                      setFailed(false)
                    }}
                  >
                    <option value="">Everyone in this brand</option>
                    {disconnected && (
                      <option value={recipient} disabled>
                        Disconnected agent
                      </option>
                    )}
                    {brand.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        Only you and {names.get(a.id)}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <small id={audienceId}>{audience}</small>
              )}
            </div>
            <button
              className="btn primary"
              disabled={!ready}
              title={action + ' (⌘/Ctrl + Enter)'}
              aria-label={action}
            >
              {sending ? <LoaderCircle size={15} /> : <Send size={15} />}
              <span>{sending ? 'Sending…' : action}</span>
            </button>
          </div>
          {(failed || disconnected) && (
            <small role="alert">
              {disconnected
                ? 'This agent disconnected. Choose another recipient.'
                : 'Couldn’t confirm this note was sent. Check the conversation before retrying.'}
            </small>
          )}
        </form>
      )}
      <span className="sr" role="status">
        {sending ? 'Sending note…' : ''}
      </span>
    </section>
  )
}
