import { useRef, useState } from 'react'
import type { Brand, Work } from '../domain/types'
import { needsBriefAgent } from './runStatus'
import { workState } from '../domain/work'
import { useBriefField, useBriefSession } from './briefSession'
import { ArrowRight, Bot, CircleCheck, Paperclip, Send } from './Icons'
import type { PageProps } from './shared'
import './agent-brief.css'

const briefLimit = 4000
const tooLong = 'Shorten the brief to 4,000 characters or fewer.'
function queueReceipt(task: Work, agents: Brand['agents'], state: string) {
  if (state === 'claimed') return (task.claimantName || 'An agent') + ' is working on it'
  if (state === 'completed') return 'Brief complete'
  if (state === 'cancelled') return 'Brief cancelled'
  if (state === 'paused') return 'Brief paused'
  if (needsBriefAgent(task, agents)) return 'Needs an agent'
  if (!agents.length) return 'Queued until an agent connects'
  const agent = agents.find((a) => a.id === task.assigneeId)
  return agent ? 'Queued for ' + agent.name : 'Queued for the next available agent'
}

export default function AgentBrief({ p, close }: { p: PageProps; close: () => void }) {
  const { agents } = p.brand
  const session = useBriefSession()
  const [task, setTask] = useBriefField('task', '', (value) => !!value.trim())
  const [agentId, setAgentId] = useBriefField('agent', agents.length === 1 ? agents[0].id : '')
  const [busy, setBusy] = useBriefField<'send' | 'reading' | undefined>('busy', undefined)
  const [dropping, setDropping] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [queued, setQueued] = useBriefField<Work | undefined>('queued', undefined)
  const sent = queued && (p.brand.work.find((w) => w.id === queued.id) ?? queued)
  const review = sent && p.brand.reviews.findLast((r) => r.workId === sent.id && r.status === 'waiting')
  const [error, setError] = useBriefField('error', '')
  const missing = !!agentId && !agents.some((a) => a.id === agentId)
  const prompt = task.trim()
  const overLimit = task.length > briefLimit
  const ready = !!prompt && !overLimit && !busy && !missing
  const problem = overLimit ? tooLong : error

  function edit(text: string) {
    setTask(text)
    setQueued(undefined)
    setError('')
  }

  function dragBrief(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = busy ? 'none' : 'copy'
    setDropping(!busy)
  }

  async function addBrief(files: FileList) {
    if (busy || !files.length) return
    editor.current?.focus({ preventScroll: true })
    const file = files[0]
    if (files.length !== 1) return setError('Choose one file at a time.')
    const unreadable = 'This file can’t be read as text. Try a text file or paste the content.'
    if (/^(image\/|video\/|audio\/|application\/pdf)/i.test(file.type)) return setError(unreadable)
    // Bound the read before decoding UTF-8, including multi-byte characters.
    if (file.size > briefLimit * 4 + 3) return setError(tooLong)
    setBusy('reading')
    try {
      const text = new TextDecoder('utf-8', { fatal: true })
        .decode(await file.arrayBuffer())
        .replace(/\r\n?/g, '\n')
      if (!text.trim()) return setError('Choose a file with text.')
      if (/[\u0000-\u0008\u000B\u000E-\u001F]/.test(text) || text.startsWith('%PDF-'))
        return setError(unreadable)
      const combined = task ? task + '\n\n' + text : text
      if (combined.length > briefLimit) return setError(tooLong)
      edit(combined)
    } catch {
      setError(unreadable)
    } finally {
      setBusy(undefined)
    }
  }

  async function submit() {
    if (!ready) return
    setBusy('send')
    setError('')
    try {
      // Reuse the receipt on retry if the server saved the task but the refresh failed.
      if (session.retry?.prompt !== prompt || session.retry.agentId !== agentId) {
        session.retry = { prompt, agentId, requestId: crypto.randomUUID() }
      }
      const work = await p.run('queue_brief', {
        prompt,
        ...(agentId && { assigneeId: agentId }),
        requestId: session.retry.requestId,
      })
      session.retry = null
      setQueued(work)
      setTask('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not complete this request.')
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div
      className="context-composer"
      aria-busy={!!busy}
      onDragEnter={dragBrief}
      onDragOver={dragBrief}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(false)
        void addBrief(e.dataTransfer.files)
      }}
    >
      {dropping && (
        <div className="context-drop" role="status">
          <Paperclip size={24} />
          Drop a file here
        </div>
      )}
      <textarea
        ref={editor}
        aria-label="Task"
        aria-invalid={overLimit}
        value={task}
        rows={3}
        readOnly={!!busy}
        placeholder="Describe a task or drop a file"
        onChange={(e) => edit(e.target.value)}
      />
      <input
        type="file"
        hidden
        aria-label="Brief file"
        ref={input}
        disabled={!!busy}
        onChange={(e) => {
          if (e.target.files) void addBrief(e.target.files)
          e.target.value = ''
        }}
      />
      <div className="context-tools">
        {!agents.length && !missing ? (
          <a
            className="context-wait"
            href={'#/' + encodeURIComponent(p.brand.id) + '/settings/agents'}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              close()
              p.navigate('settings', 'agents')
            }}
          >
            <strong>No agents available</strong>
            <span>
              {p.actor.role === 'owner' ? 'Add agent' : 'View agents'} <ArrowRight size={14} />
            </span>
            <small>Requests stay queued until an agent connects.</small>
          </a>
        ) : (
          <label className="context-target">
            <Bot size={17} />
            <select
              aria-label="Agent"
              value={agentId}
              disabled={!!busy}
              onChange={(e) => {
                setAgentId(e.target.value)
                setError('')
              }}
            >
              <option value="">
                {agents.length ? 'Next available agent' : 'Queue until an agent connects'}
              </option>
              {missing && (
                <option value={agentId} disabled>
                  Agent unavailable
                </option>
              )}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="bb-text context-add"
          aria-label="Attach file"
          title="Add text from a file"
          disabled={!!busy}
          onClick={() => input.current?.click()}
        >
          <Paperclip size={19} />
        </button>
        <button
          type="button"
          className="btn primary"
          title="Queue a request for an agent"
          onClick={submit}
          disabled={!ready}
        >
          <Send size={16} /> {busy === 'send' ? 'Sending…' : agentId ? 'Send to agent' : 'Queue brief'}
        </button>
      </div>
      {missing && (
        <p className="bb-error" role="alert">
          This agent is no longer available. Choose another recipient.
        </p>
      )}
      {problem && (
        <p className="bb-error" role="alert">
          {problem}
        </p>
      )}
      {sent && (
        <div className="context-queued" role="status">
          <CircleCheck size={19} />
          <div>
            <b>
              {review
                ? 'Ready for review'
                : queueReceipt(sent, agents, workState(sent, p.asOf ?? new Date().toISOString()))}
            </b>
            <p>
              {review
                ? (review.submittedBy?.name || 'An agent') + ' submitted a draft.'
                : sent.output || sent.checkpoint || sent.title}
            </p>
          </div>
          <button
            type="button"
            className="bb-text"
            onClick={() =>
              p.openItem(review ? { kind: 'reviews', id: review.id } : { kind: 'work', id: sent.id })
            }
          >
            {review ? 'Open review' : 'View run'} <ArrowRight size={15} />
          </button>
        </div>
      )}
    </div>
  )
}
