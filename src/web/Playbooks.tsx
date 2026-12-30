import { confirmAction, discardChanges } from './confirmAction'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { Work } from '../domain/types'
import { runsPage } from './moduleNavigation'
import { Popover } from './Popover'
import { useDocuments, type PlaybookEditorProps } from './Documents'
import {
  BookOpen,
  ChevronDown,
  Clapperboard,
  Download,
  ListChecks,
  Pencil,
  Play,
  Plus,
  Search,
  Zap,
} from './Icons'
import {
  library,
  skillMarkdown,
  workflowStatus,
  type Playbook,
  type PlaybookKind,
  type WorkflowRun,
} from '../domain/playbooks'
import { MarkdownEditor } from './MarkdownEditor'
import { RecordPreview } from './RecordPreview'
import { VideoFormatPicker, videoFormats, videoStyle, type VideoFormat } from './VideoStyle'
import type { PageProps } from './shared'
import './playbooks.css'

type Form = {
  id?: string
  baseVersion?: number
  forkOf?: string
  kind: PlaybookKind
  title: string
  summary: string
  body: string
  steps: string
}
const kindHelp = {
  method: 'A method explains how to approach a decision, like choosing an audience.',
  skill:
    'A skill gives an agent reusable instructions for a job, like editing a video. You can download it as SKILL.md.',
  workflow: 'A workflow links steps, like drafting, editing and reviewing a launch email.',
}
const blank: Form = { kind: 'method', title: '', summary: '', body: '', steps: '' }

const kindIcon = { method: BookOpen, skill: Zap, workflow: ListChecks }

export default function Playbooks(props: PageProps | PlaybookEditorProps) {
  return 'target' in props ? <PlaybookDocument {...props} /> : <PlaybookIndex {...props} />
}

function PlaybookIndex({ brand, actor, destination }: PageProps) {
  const { openPlaybook } = useDocuments()
  const linked = destination?.kind === 'playbooks' ? destination.id : undefined
  const opened = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (linked && opened.current !== linked) openPlaybook({ id: linked })
    opened.current = linked
  }, [linked, openPlaybook])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<PlaybookKind | ''>('')
  const terms = query.trim().toLowerCase().split(/\s+/)
  const custom: Playbook[] = brand.playbooks.filter((p) => p.recordType === 'playbook')
  const groups = [
    { title: 'Brand playbooks', items: custom },
    { title: 'Daoco library', items: library },
  ].map(({ title, items }) => ({
    title,
    items: items.filter((item) => {
      const v = item.versions.at(-1)!
      if (kind && v.kind !== kind) return false
      if (!terms[0]) return true
      const content = [v.title, v.summary, v.kind, v.body, ...v.steps].join(' ').toLowerCase()
      return terms.every((term) => content.includes(term))
    }),
  }))

  return (
    <div className="playbook-index">
      <h1 className="sr">Playbooks</h1>
      <header className="playbook-tools">
        <label className="bb-search">
          <Search size={16} />
          <input
            type="search"
            aria-label="Search playbooks"
            placeholder="Search playbooks"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div role="group" aria-label="Filter playbooks" className="playbook-filters">
          {(
            [
              ['', 'All'],
              ['method', 'Methods'],
              ['skill', 'Skills'],
              ['workflow', 'Workflows'],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)}>
              {label}
            </button>
          ))}
        </div>
        {actor.role !== 'viewer' && (
          <Popover
            role="menu"
            triggerClass="btn primary"
            triggerLabel="New playbook"
            className="playbook-templates"
            label="Playbook templates"
            trigger={
              <>
                <Plus size={16} />{' '}
                <span>
                  New <span className="playbook-noun">playbook</span>
                </span>{' '}
                <ChevronDown size={14} />
              </>
            }
          >
            {(close) => (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    close()
                    openPlaybook({ template: 'blank' })
                  }}
                >
                  <BookOpen size={17} />
                  Blank playbook
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    close()
                    openPlaybook({ template: 'conversation' })
                  }}
                >
                  <Zap size={17} /> From a conversation
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    close()
                    openPlaybook({ template: 'video' })
                  }}
                >
                  <Clapperboard size={17} />
                  Video style
                </button>
              </>
            )}
          </Popover>
        )}
      </header>
      {kind && <p className="playbook-kind-help">{kindHelp[kind]}</p>}
      {groups.map(
        ({ title, items }) =>
          items.length > 0 && (
            <section key={title} className="playbook-group">
              <h2>{title}</h2>
              <ul className="playbooks-list">
                {items.map((item) => {
                  const v = item.versions.at(-1)!
                  const Icon = kindIcon[v.kind]
                  return (
                    <li key={item.id}>
                      <button onClick={() => openPlaybook({ id: item.id })}>
                        <span className="playbook-name">
                          <strong>{v.title}</strong>
                          {item.origin === 'brand' && <small>{v.status}</small>}
                        </span>
                        <span className="playbook-summary">{v.summary}</span>
                        <span className="playbook-kind" data-kind={v.kind}>
                          <Icon size={15} />
                          {v.kind}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ),
      )}
      {!groups.some((g) => g.items.length) && (
        <p className="muted" role="status">
          No playbooks match.
        </p>
      )}
    </div>
  )
}

// Seed the process with editable steps, never a transcript or the finished deliverable.
function fromRun(work: Work, tasks: Work[]): Form {
  const steps = tasks
    .filter((t) => t.parentId === work.id && t.status === 'completed')
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
    .map((t) => t.title.replace(/\s+/g, ' ').trim())

  const title = work.title.replace(/\s+/g, ' ').trim().slice(0, 200)
  const checks = work.search
    ? 'Compare the same query or question, source and reporting window. Separate observations from assumptions.'
    : work.social
      ? 'Check each caption, destination and media choice against the current channel rules.'
      : work.media
        ? 'Confirm the format, dimensions and reference assets before preparing the final file.'
        : 'Check the result against the goal and flag anything the supplied material cannot establish.'
  return {
    title,
    kind: steps.length ? 'workflow' : 'skill',
    summary: 'Repeat this work with a new brief and current sources — ' + title,
    body: [
      '## Inputs',
      'Get the latest brand guidance, audience, goal, constraints and sources for this request.',
      '## Method',
      ...(steps.length ? ['Follow the steps below in order. Recheck inputs if a step changes.'] : [title]),
      '## Review',
      checks,
      'Verify each claim against its current source. Follow the brand’s review settings before handing off the result.',
    ].join('\n\n'),
    steps: steps.join('\n'),
  }
}

function ConversationHelp() {
  const prompt =
    'Turn the reusable method from this conversation into a new Daoco Playbook draft. List inputs, steps, decisions and checks. Replace names and one-off specifics with placeholders. Omit transcripts, secrets and private details. Use draft_playbook with source conversation and give me the link to review it. Leave it unpublished.'
  const [status, setStatus] = useState('')
  return (
    <div className="playbook-source">
      <strong>Use your current chat</strong>
      <p>
        Paste this request in the conversation with your connected agent. Hosted agents need Full Brain
        access. You can also fill in the draft below yourself.
      </p>
      <details>
        <summary>Show request</summary>
        <p>{prompt}</p>
      </details>
      <button
        type="button"
        className="btn"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(prompt)
            setStatus('Request copied')
          } catch {
            setStatus('Open Show request and copy the text manually.')
          }
        }}
      >
        Copy request
      </button>{' '}
      <small role="status">{status}</small>
    </div>
  )
}

function PlaybookDocument({ p, active, target, update, saved, close }: PlaybookEditorProps) {
  const { brand, actor, run, navigate, notify } = p
  const playbook: Playbook | undefined =
    'id' in target
      ? (brand.playbooks.find((item) => item.recordType === 'playbook' && item.id === target.id) ??
        library.find((item) => item.id === target.id))
      : undefined
  const [version, setVersion] = useState<number>()
  const [video, setVideo] = useState<VideoFormat | undefined>(
    'template' in target && target.template === 'video' ? videoFormats[0] : undefined,
  )
  const source =
    'template' in target && (target.template === 'work' || target.template === 'conversation')
      ? target
      : undefined
  const work =
    source?.template === 'work'
      ? brand.work.find(
          (w) => w.id === source.workId && w.version === source.workVersion && w.status === 'completed',
        )
      : undefined
  const discussion =
    source?.template === 'conversation' && source.notesFor
      ? brand.work.find((w) => w.id === source.notesFor)
      : undefined
  const notes = discussion ? brand.messages.filter((m) => m.workId === discussion.id && !m.to) : []
  const stale = source?.template === 'work' && !work
  const [form, setForm] = useState<Form | undefined>(() =>
    video
      ? { ...blank, ...videoStyle(video, brand.settings.identity) }
      : 'template' in target
        ? work
          ? fromRun(work, brand.work)
          : discussion
            ? {
                ...blank,
                kind: 'workflow',
                title: discussion.title,
                summary: 'Repeat the process agreed in the team discussion.',
                body: 'Confirm the goal and current brand guidance. Follow the agreed steps below. Flag missing inputs and ask for review before sharing the result.',
              }
            : blank
        : undefined,
  )
  const initialForm = useRef(form)
  const heading = useRef<HTMLHeadingElement>(null)
  const [context, setContext] = useState('')
  const [busy, setBusy] = useState(false)
  const canWrite = actor.role !== 'viewer'
  const builtIn = playbook?.origin === 'library'
  const latest = playbook?.versions.at(-1)
  const shown = playbook?.versions.find((v) => v.version === version) ?? latest
  const editing = !!form && canWrite
  const dirty =
    form && (Object.keys(form) as (keyof Form)[]).some((key) => form[key] !== initialForm.current?.[key])
  const label = (form?.title ?? shown?.title)?.trim() || 'New playbook'
  const modified = Boolean(dirty || context)

  useLayoutEffect(() => {
    update(label, modified, busy)
  }, [label, modified, busy])
  useEffect(() => {
    if (!active) return
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [active, editing])
  async function cancel() {
    if (busy) return
    if (!editing || !playbook) return close()
    if (!dirty || (await discardChanges())) setForm(undefined)
  }
  useEffect(() => {
    if (!active) return
    function escape(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector(':is(dialog[open],:popover-open,select:open)')
      ) {
        e.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [active, cancel])
  if (!active) return null

  async function openEditor(draft: Form, format?: VideoFormat) {
    if (
      dirty &&
      !(await confirmAction(
        'Switch formats?',
        'Switching formats will replace your unsaved changes.',
        'Switch formats',
      ))
    )
      return
    initialForm.current = draft
    setVideo(format)
    setForm(draft)
  }
  function startVideo(format: VideoFormat) {
    openEditor({ ...blank, ...videoStyle(format, brand.settings.identity) }, format)
  }
  async function act(work: () => Promise<void>) {
    setBusy(true)
    try {
      await work()
    } catch {
      /* run shows the error */
    } finally {
      setBusy(false)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!form || busy || !canWrite || stale) return
    void act(async () => {
      const result = await run(source ? 'draft_playbook' : 'save_playbook', {
        ...form,
        ...(source && { source: source.template }),
        ...(discussion && { workId: discussion.id }),
        ...(source?.template === 'work' && { workId: source.workId, workVersion: source.workVersion }),
        steps: form.steps
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      })
      saved(result.id)
      setForm(undefined)
      setVersion(undefined)
      setVideo(undefined)
      notify('Draft saved')
    })
  }
  function edit() {
    if (!playbook || !shown || !latest) return
    openEditor({
      ...(builtIn ? { forkOf: playbook.id } : { id: playbook.id, baseVersion: latest.version }),
      kind: shown.kind,
      title: shown.title,
      summary: shown.summary,
      body: shown.body,
      steps: shown.steps.join('\n'),
    })
  }
  function exportSkill() {
    if (!shown) return
    const url = URL.createObjectURL(new Blob([skillMarkdown(shown)], { type: 'text/markdown' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'SKILL.md'
    a.click()
    URL.revokeObjectURL(url)
  }
  const set = (patch: Partial<Form>) => setForm((f) => f && { ...f, ...patch })

  const history: WorkflowRun[] = brand.playbooks
    .filter((r) => r.recordType === 'run' && r.playbookId === playbook?.id)
    .reverse()

  return (
    <div className="playbooks">
      {form && canWrite ? (
        <form className="stack playbook-editor" aria-labelledby="playbook-title" onSubmit={submit}>
          <header className="row apart playbook-editor-head">
            <h1 id="playbook-title" tabIndex={-1} ref={heading}>
              {video ? 'New video style' : form.id || form.forkOf ? 'Edit playbook' : 'New playbook'}
            </h1>
            <div className="row">
              <button type="button" className="playbook-action" disabled={busy} onClick={cancel}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy || stale}>
                Save draft
              </button>
            </div>
          </header>
          {source?.template === 'conversation' && !discussion && <ConversationHelp />}
          {discussion && (
            <div className="playbook-source">
              <strong>Shared run notes</strong>
              <p>
                Choose the steps to keep, then edit them below. Summarize longer notes yourself. Leave out
                names, dates and private details. Direct messages stay out of this list.
              </p>
              <details open>
                <summary>
                  Choose from {notes.length} shared {notes.length === 1 ? 'note' : 'notes'}
                </summary>
                {notes.map((note) => {
                  const step = note.body.replace(/\s+/g, ' ').trim()
                  const steps = form.steps
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean)
                  const added = steps.includes(step)
                  return (
                    <div key={note.id}>
                      <p dir="auto">{note.body}</p>
                      {step.length <= 500 && form.kind === 'workflow' && (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy || added || steps.length >= 30}
                          onClick={() => set({ steps: [...steps, step].join('\n') })}
                        >
                          {added ? 'Added to steps' : 'Add as step'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </details>
            </div>
          )}
          {stale && <p role="alert">This run changed. Reopen the completed run to start a new draft.</p>}
          {work && (
            <div className="playbook-source">
              <strong>From a completed run · v{work.version}</strong>
              <p>
                Keep the reusable steps. Replace any names, dates and private details before saving. The
                original result stays in the run.
              </p>
              {form.kind === 'workflow' && form.steps.split('\n').filter((s) => s.trim()).length > 30 && (
                <p role="alert">A workflow can have up to 30 steps. Combine or remove steps before saving.</p>
              )}
              <details>
                <summary>See original work</summary>
                <p>{work.title}</p>
                {work.description && <p>{work.description}</p>}
                {work.output && <p>{work.output}</p>}
              </details>
            </div>
          )}
          {video && (
            <>
              <p className="muted playbook-note">
                Customize the guide and save it as a skill for your editors and agents.
              </p>
              <VideoFormatPicker selected={video} choose={startVideo} disabled={busy} />
            </>
          )}
          {form.forkOf && (
            <p className="muted playbook-note">
              Saving creates a draft for {brand.name}. The Daoco library stays unchanged.
            </p>
          )}
          {form.id && (
            <p className="muted playbook-note">
              Editing version {version ?? form.baseVersion}. Saving adds a new draft to the version history.
            </p>
          )}
          <div className="playbook-fields">
            <label>
              Title
              <input
                required
                readOnly={busy}
                maxLength={200}
                value={form.title}
                onChange={(e) => set({ title: e.target.value })}
              />
            </label>
            {!form.id && !video && (
              <label>
                Kind
                <select
                  disabled={busy}
                  value={form.kind}
                  onChange={(e) => set({ kind: e.target.value as PlaybookKind })}
                >
                  <option value="method">Method</option>
                  <option value="skill">Skill</option>
                  <option value="workflow">Workflow</option>
                </select>
              </label>
            )}
          </div>
          {!form.id && !video && <p className="playbook-kind-help">{kindHelp[form.kind]}</p>}
          <label>
            When to use it
            <textarea
              required
              readOnly={busy}
              rows={2}
              maxLength={500}
              value={form.summary}
              onChange={(e) => set({ summary: e.target.value })}
            />
          </label>
          <div className="playbook-instructions">
            <h3>{video ? 'Editing guide' : 'Instructions, sources and limits'}</h3>
            <MarkdownEditor
              key={video?.ratio}
              label={video ? 'Editing guide' : 'Instructions, sources and limits'}
              maxLength={30000}
              readOnly={busy}
              value={form.body}
              onChange={(body) => set({ body })}
            />
          </div>
          {form.kind === 'workflow' && (
            <label>
              Steps, one per line
              <textarea
                required
                readOnly={busy}
                rows={6}
                value={form.steps}
                onChange={(e) => set({ steps: e.target.value })}
              />
            </label>
          )}
        </form>
      ) : playbook && latest && shown ? (
        <article key={playbook.id} className="stack playbook-reader" aria-labelledby="playbook-title">
          <header className="playbook-intro">
            <h1 id="playbook-title" tabIndex={-1} ref={heading}>
              {shown.title}
            </h1>
            <div className="row apart playbooks-actions">
              <div className="muted playbooks-kind">
                <BookOpen size={15} aria-hidden="true" />
                <span>{shown.kind}</span> ·{' '}
                {playbook.versions.length > 1 ? (
                  <select
                    aria-label="Version"
                    disabled={busy}
                    value={shown.version}
                    onChange={(e) => setVersion(Number(e.target.value))}
                  >
                    {playbook.versions.map((v) => (
                      <option key={v.version} value={v.version}>
                        v{v.version} · {v.status} · {v.createdAt.slice(0, 10)}
                      </option>
                    ))}
                  </select>
                ) : builtIn ? (
                  'Daoco library'
                ) : (
                  <>
                    Your brand · <span>{shown.status}</span>
                  </>
                )}
              </div>
              {canWrite && (
                <div className="row">
                  <button className="playbook-action" disabled={busy} onClick={edit}>
                    <Pencil size={15} aria-hidden="true" /> Edit
                  </button>
                  {actor.kind === 'person' && !builtIn && shown === latest && latest.status === 'draft' && (
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await run('publish_playbook', { id: playbook.id, version: latest.version })
                          notify('Published')
                        })
                      }
                    >
                      Publish
                    </button>
                  )}
                </div>
              )}
            </div>
            <p>{shown.summary}</p>
            {playbook.createdFrom?.kind === 'conversation' &&
              (playbook.createdFrom.workId ? (
                <button
                  type="button"
                  className="bb-text"
                  onClick={() => {
                    const source = playbook.createdFrom
                    if (source?.kind === 'conversation' && source.workId)
                      p.openItem({ kind: 'work', id: source.workId })
                  }}
                >
                  Open run with shared notes
                </button>
              ) : (
                <small>Created from a conversation</small>
              ))}
            {playbook.createdFrom?.kind === 'work' && (
              <button
                type="button"
                className="bb-text"
                onClick={() => {
                  const source = playbook.createdFrom
                  if (source?.kind === 'work') p.openItem({ kind: 'work', id: source.id })
                }}
              >
                Open source run · based on v{playbook.createdFrom.version}
              </button>
            )}
            {shown.status === 'draft' && playbook.createdFrom && (
              <p className="muted playbook-note">
                Check the steps and remove private details before publishing. Published instructions can be
                reused by connected agents.
              </p>
            )}
          </header>
          <div className="playbooks-body">
            {!!shown.steps.length && (
              <ol className="playbook-steps">
                {shown.steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            )}
            <RecordPreview text={shown.body} />
          </div>
          {shown.kind === 'skill' && (
            <footer className="playbooks-section">
              <button className="playbook-action" onClick={exportSkill}>
                <Download size={15} aria-hidden="true" /> Export SKILL.md
              </button>
            </footer>
          )}
          {canWrite && shown.kind === 'workflow' && shown.status === 'published' && (
            <form
              className="stack playbooks-section"
              onSubmit={(e) => {
                e.preventDefault()
                void act(async () => {
                  await run('start_workflow', { id: playbook.id, version: shown.version, context })
                  setContext('')
                  notify('Workflow started. Follow its steps in Activity → Agent runs.')
                })
              }}
            >
              <label>
                Brief for this run
                <textarea
                  required
                  readOnly={busy}
                  rows={3}
                  maxLength={3000}
                  placeholder="Audience, goal and the evidence you have"
                  value={context}
                  onChange={(e) => setContext(e.target.value)}
                />
              </label>
              <div className="row">
                <button className="btn primary" disabled={busy}>
                  <Play size={16} /> Start workflow
                </button>
              </div>
            </form>
          )}
          {!!history.length && (
            <section className="stack playbooks-section">
              <h3>Runs</h3>
              {history.map((r) => {
                const s = workflowStatus({ brand, now: new Date().toISOString() }, r)
                return (
                  <div key={r.id}>
                    <strong>
                      {r.startedAt.slice(0, 10)} · v{r.playbookVersion} · {s.status}
                    </strong>
                    <p className="muted">{r.context}</p>
                    <ol>
                      {s.steps.map((step) => (
                        <li key={step.workId}>
                          <button
                            className="bb-text"
                            type="button"
                            onClick={() => p.openItem({ kind: 'work', id: step.workId })}
                          >
                            {step.title}
                          </button>{' '}
                          <span className="muted">({step.ready ? 'ready' : step.status})</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )
              })}
              <div className="row">
                <button className="btn" onClick={() => navigate(runsPage)}>
                  Open Agent runs
                </button>
              </div>
            </section>
          )}
        </article>
      ) : (
        <p role="status">This playbook is unavailable.</p>
      )}
    </div>
  )
}
