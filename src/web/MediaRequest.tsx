import { connectionNames } from './agentNames'
import { useState, type FormEvent } from 'react'
import { canUseAsLogo } from '../domain/identity'
import type { Work } from '../domain/types'
import { workState } from '../domain/work'
import { isVideo } from '../domain/video'
import { assetPath } from './assetDetails'
import { ArrowRight, ArrowUpRight, Bot, Check, FolderOpen, Images, Plus, Send, Video, X } from './Icons'
import { FilePicker, Thumbnail } from './MediaPicker'
import { QuickDialog } from './QuickDialog'
import type { PageProps } from './shared'
import './media-request.css'

type Brief = NonNullable<Work['media']>
export const mediaFormats: Record<Brief['format'], string> = {
  square: 'Square · 1:1',
  portrait: 'Portrait · 4:5',
  vertical: 'Vertical · 9:16',
  landscape: 'Landscape · 16:9',
}

export function MediaRequest({ p, disabled }: { p: PageProps; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  if (p.actor.role === 'viewer' || p.actor.kind !== 'person') return null
  return (
    <>
      <button
        type="button"
        className="btn media-request-button"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Bot size={16} /> Request media
      </button>
      {open && <RequestForm p={p} close={() => setOpen(false)} />}
    </>
  )
}

function RequestForm({ p, close }: { p: PageProps; close: () => void }) {
  const names = connectionNames(p.brand.agents)
  const agents = p.brand.agents.filter((a) => a.media !== false)
  const [agent, setAgent] = useState('')
  const [kind, setKind] = useState<Brief['kind']>('image')
  const [format, setFormat] = useState<Brief['format']>()
  const [prompt, setPrompt] = useState('')
  const [references, setReferences] = useState<string[]>([])
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const files = p.brand.assets.filter((f) => canUseAsLogo(f) || isVideo(f))
  const path = assetPath(p.brand.id)
  const selected = references.map((id) => files.find((f) => f.id === id))
  const available = agents.find((a) => a.id === agent)
  const aspect = format ?? (kind === 'image' ? 'square' : 'vertical')
  const ready = (!agent || available) && prompt.trim() && selected.every(Boolean) && !busy
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      await p.run('request_media', {
        kind,
        format: aspect,
        prompt: prompt.trim(),
        referenceIds: references,
        ...(available && { assigneeId: available.id }),
      })
      close()
      p.notify(
        available
          ? 'Request sent to ' + names.get(available.id)
          : agents.length
            ? 'Queued for the next available agent'
            : 'Queued until an agent connects',
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send this request.')
      setBusy(false)
    }
  }
  return (
    <QuickDialog
      className="media-request"
      label="Request media"
      brand={p.brand.name}
      closeLabel="Close request"
      close={close}
      busy={busy}
    >
      <form onSubmit={submit} aria-busy={busy}>
        <textarea
          autoFocus
          aria-label="Prompt"
          name="prompt"
          rows={3}
          maxLength={4000}
          required
          disabled={busy}
          placeholder={kind === 'video' ? 'Describe your video…' : 'Describe your image…'}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <div className="media-fields">
          <div className="media-kinds" role="group" aria-label="Media type">
            <button
              type="button"
              disabled={busy}
              aria-pressed={kind === 'image'}
              onClick={() => setKind('image')}
            >
              <Images size={17} /> Image
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={kind === 'video'}
              onClick={() => setKind('video')}
            >
              <Video size={17} /> Video
            </button>
          </div>

          <label>
            <span className="sr">Format</span>
            <select
              aria-label="Format"
              name="format"
              value={aspect}
              disabled={busy}
              onChange={(e) => setFormat(e.target.value as Brief['format'])}
            >
              {Object.entries(mediaFormats).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {(files.length > 0 || references.length > 0) && (
          <div className="media-references">
            {files.length > 0 && (
              <button
                type="button"
                className="media-link"
                disabled={busy}
                aria-haspopup="dialog"
                onClick={() => setPicking(true)}
              >
                <FolderOpen size={15} /> Choose references
              </button>
            )}

            {selected.length > 0 && (
              <div className="pm-strip">
                {selected.map((file, i) => (
                  <button
                    type="button"
                    key={references[i]}
                    className="pm-thumb"
                    disabled={busy}
                    title={file?.name}
                    aria-label={'Remove reference ' + (file?.name ?? 'Unavailable file')}
                    onClick={() => setReferences(references.filter((_, index) => index !== i))}
                  >
                    <Thumbnail file={file} path={path} />
                    <b>
                      <X size={13} />
                    </b>
                  </button>
                ))}
              </div>
            )}
            {selected.includes(undefined) && (
              <small role="alert">Remove unavailable references to continue.</small>
            )}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {agents.length > 0 && agent && !available && (
          <p role="alert">Agent unavailable. Choose another agent.</p>
        )}
        <div className="media-send">
          {agents.length ? (
            <label className="media-recipient">
              <Bot size={16} />
              <select
                aria-label="Agent"
                name="assigneeId"
                value={agent && !available ? 'unavailable' : agent}
                disabled={busy}
                onChange={(e) => setAgent(e.target.value)}
              >
                {agent && !available && (
                  <option value="unavailable" disabled>
                    Agent unavailable
                  </option>
                )}
                <option value="">Next available agent</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {names.get(a.id)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="media-unavailable" role="status">
              <Bot size={18} />
              <div>
                <strong>No agents available</strong>
                {agent ? (
                  <button type="button" className="bb-text" onClick={() => setAgent('')}>
                    Queue instead
                  </button>
                ) : (
                  <small>Your request stays queued until one connects.</small>
                )}
              </div>
            </div>
          )}
          <button type="submit" className="btn primary" disabled={!ready}>
            <Send size={15} /> {busy ? 'Sending…' : available ? 'Send request' : 'Queue ' + kind}
          </button>
        </div>
      </form>
      {picking && (
        <FilePicker
          files={files}
          path={path}
          references={references}
          limit={4}
          choose={setReferences}
          close={() => setPicking(false)}
        />
      )}
    </QuickDialog>
  )
}

export function MediaStatus({
  p,
  attach,
  attachments,
  disabled,
}: {
  p: PageProps
  attach?: (id: string) => void
  attachments?: { assetId: string }[]
  disabled?: boolean
}) {
  const latest = p.brand.work.find((w) => w.media && w.status !== 'cancelled')
  if (!latest?.media) return null
  const { kind, assetId } = latest.media
  const file = latest.status === 'completed' && p.brand.assets.find((f) => f.id === assetId)
  const Icon = kind === 'image' ? Images : Video
  const state = workState(latest, new Date().toISOString())
  const agent = p.brand.agents.find(
    (a) => a.id === (state === 'claimed' ? latest.claimantId : latest.assigneeId),
  )
  const status = file
    ? 'Delivered'
    : latest.status === 'completed'
      ? 'Unavailable'
      : latest.status === 'paused'
        ? 'Paused'
        : state === 'claimed'
          ? 'Running'
          : latest.media.queue
            ? p.brand.agents.some((a) => a.media !== false)
              ? 'Queued · Next available agent'
              : 'Queued · Waiting for an agent to connect'
            : agent
              ? 'Requested'
              : 'Needs an agent'
  return (
    <div className="media-status" role="group" aria-label="Latest media request">
      {file ? (
        <button
          type="button"
          className="pm-thumb"
          disabled={disabled}
          aria-label={'Open ' + file.name + ' in Files'}
          onClick={() => p.openItem({ kind: 'files', id: file.id })}
        >
          <Thumbnail key={file.id} file={file} path={assetPath(p.brand.id)} />
        </button>
      ) : (
        <Icon size={18} />
      )}
      <div>
        <strong title={latest.description}>{file ? file.name : latest.title}</strong>
        <small>
          {status}
          {agent && ' · ' + connectionNames(p.brand.agents).get(agent.id)}
        </small>
      </div>
      <button
        type="button"
        className="media-link"
        disabled={disabled}
        onClick={() => p.openItem({ kind: 'work', id: latest.id })}
      >
        View run <ArrowUpRight size={14} />
      </button>
      {file &&
        attach &&
        (attachments?.some((item) => item.assetId === file.id) ? (
          <small className="media-attached">
            <Check size={14} /> Attached
          </small>
        ) : (
          <button className="btn" type="button" disabled={disabled} onClick={() => attach(file.id)}>
            <Plus size={14} /> Attach to post
          </button>
        ))}
    </div>
  )
}
