import { discardChanges } from './confirmAction'
import {
  createContext,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type Ref,
} from 'react'
import { useBriefSession } from './briefSession'
import type { Entry } from '../domain/types'
import type { PageProps } from './shared'
import { ArrowLeft, FileText, NotebookTabs, Plus, X } from './Icons'
import { navigationGroup } from './moduleNavigation'
import './documents.css'

type Snapshot = {
  edit?: boolean
  entry?: Entry
  section: Entry['section']
  title?: string
  tag?: string
}
type PlaybookTarget =
  | { id: string }
  | { template: 'blank' | 'video' }
  | { template: 'conversation'; notesFor?: string }
  | { template: 'work'; workId: string; workVersion: number }
type WorkspaceSnapshot = Snapshot | { playbook: PlaybookTarget }
type Tab = { key: string; snapshot: WorkspaceSnapshot; label: string; dirty: boolean; saving: boolean }
type SharedProps = {
  p: PageProps
  active: boolean
  close: () => void
  update: (title: string, dirty: boolean, saving: boolean) => void
}
export type EditorProps = SharedProps & {
  modal: Snapshot
  saved: (entry: Entry) => void
}
export type PlaybookEditorProps = SharedProps & {
  target: PlaybookTarget
  saved: (id: string) => void
}
type Actions = {
  hasTabs: boolean
  openPlaybook: (target: PlaybookTarget) => void
  open: (entry: Entry, edit?: boolean) => void
  add: (section?: Entry['section'], title?: string, tag?: string) => void
}
export type WorkspaceHandle = {
  openRecord: (id: string) => void
  openPlaybook: Actions['openPlaybook']
  showPage: () => void
  canLeave: () => Promise<boolean>
}
const Documents = createContext<Actions | null>(null)
export function useDocuments() {
  const value = useContext(Documents)
  if (!value) throw new Error('No document workspace')
  return value
}

// Keep drafts in memory for the active brand only. Each open editor owns its
// fields, including its base version, across tab switches and server refreshes.
export function DocumentWorkspace({
  p,
  page,
  children,
  Editor,
  PlaybookEditor,
  ref,
}: {
  p: PageProps
  page: string
  children: ReactNode
  Editor: ComponentType<EditorProps>
  PlaybookEditor: ComponentType<PlaybookEditorProps>
  ref: Ref<WorkspaceHandle>
}) {
  const { store } = useBriefSession()
  const unsent = useSyncExternalStore(store.subscribe, store.hasChanges)
  const hasDraft = unsent && p.actor.role !== 'viewer'
  const [tabs, setTabs] = useState<Tab[]>([])
  const [current, setCurrent] = useState<string>()
  const bar = useRef<HTMLDivElement>(null)
  const previousScroll = useRef(0)
  const [dragged, setDragged] = useState<string>()
  const [target, setTarget] = useState<string>()
  function endDrag() {
    setDragged(undefined)
    setTarget(undefined)
  }
  const active = tabs.findIndex((t) => t.key === current)
  const visible = active !== -1
  const documentsPage = visible || navigationGroup(page) === 'Brand'
  function show(key?: string) {
    if (!visible && key) previousScroll.current = window.scrollY
    setCurrent(key)
  }
  useLayoutEffect(() => {
    window.scrollTo(0, current ? 0 : previousScroll.current)
  }, [current])
  useLayoutEffect(() => {
    // Keep the close button in reach even when a new title widens the active tab.
    bar.current
      ?.querySelector('[aria-pressed=true]')
      ?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, active, tabs[active]?.label])
  function create(snapshot: WorkspaceSnapshot, label: string) {
    const key = crypto.randomUUID()
    setTabs((old) => [...old, { key, snapshot, label, dirty: false, saving: false }])
    show(key)
  }
  function openPlaybook(playbook: PlaybookTarget) {
    if ('template' in playbook) {
      if (p.actor.role !== 'viewer')
        create({ playbook }, playbook.template === 'video' ? 'New video style' : 'New playbook')
      return
    }
    const existing = tabs.find(
      ({ snapshot }) =>
        'playbook' in snapshot && 'id' in snapshot.playbook && snapshot.playbook.id === playbook.id,
    )
    if (existing) show(existing.key)
    else create({ playbook }, 'Playbook')
  }
  function add(section: Entry['section'] = 'profile', title?: string, tag?: string) {
    if (p.actor.role !== 'viewer') create({ section, title, tag }, title || 'New record')
  }
  function open(record: Entry, edit = false) {
    const entry = p.brand.entries.find((e) => e.id === record.id)
    if (!entry) return p.notify('That record is unavailable.')
    const existing = tabs.find(({ snapshot }) => 'entry' in snapshot && snapshot.entry?.id === entry.id)
    if (!existing) return create({ entry, section: entry.section, edit }, entry.title)
    if (edit)
      setTabs((old) =>
        old.map((t) => (t.key === existing.key ? { ...t, snapshot: { ...t.snapshot, edit: true } } : t)),
      )
    show(existing.key)
  }
  async function close(tab: Tab, force = false) {
    if (
      !force &&
      (tab.saving ||
        (tab.dirty && !(await discardChanges('Your edits to “' + tab.label + '” will be lost.'))))
    )
      return
    setTabs((old) => old.filter((t) => t.key !== tab.key))
    if (current === tab.key) show()
  }
  function reorder(key: string, index: number) {
    const at = tabs.findIndex((t) => t.key === key)
    if (at < 0 || at === index || index < 0 || index >= tabs.length) return
    const next = tabs.slice()
    next.splice(index, 0, ...next.splice(at, 1))
    setTabs(next)
  }
  const unsavedPlaybook = tabs.some((t) => 'playbook' in t.snapshot && (t.saving || t.dirty))
  useEffect(() => {
    if (!unsavedPlaybook && !hasDraft) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsavedPlaybook, hasDraft])
  useImperativeHandle(ref, () => ({
    openPlaybook,
    showPage: () => {
      previousScroll.current = 0
      show()
    },
    openRecord: (id) => {
      if (id === 'new:profile') return add()
      const entry = p.brand.entries.find((e) => e.id === id)
      if (entry) open(entry)
      else p.notify('That record is unavailable.')
    },
    canLeave: async () => {
      if (tabs.some((t) => t.saving)) {
        p.notify('Wait for your changes to save.')
        return false
      }
      return (
        (!tabs.some((t) => t.dirty) && !hasDraft) ||
        discardChanges('Leaving this brand will discard your unsaved changes.')
      )
    },
  }))
  const tabBar =
    documentsPage && tabs.length > 0 ? (
      <div className="docs" role="group" aria-label="Open documents">
        {visible && (
          <button className="docs-page" aria-label="Back" onClick={() => show()}>
            <ArrowLeft size={16} />
            <span>Back</span>
          </button>
        )}
        <div className="docs-strip" ref={bar}>
          {tabs.map((tab, i) => (
            <div
              key={tab.key}
              className="docs-item"
              data-dragging={dragged === tab.key || undefined}
              data-drop={
                target === tab.key && dragged !== tab.key
                  ? tabs.findIndex((t) => t.key === dragged) < i
                    ? 'after'
                    : 'before'
                  : undefined
              }
              draggable
              onDragStart={(e) => {
                setDragged(tab.key)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', tab.key)
              }}
              onDragEnd={endDrag}
              onDragOver={(e) => {
                if (!dragged) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setTarget(tab.key)
              }}
              onDrop={(e) => {
                if (!dragged) return
                e.preventDefault()
                reorder(dragged, i)
                endDrag()
              }}
            >
              <button
                className="docs-label"
                aria-label={tab.label}
                aria-description={tab.dirty ? 'Unsaved changes' : undefined}
                aria-pressed={current === tab.key}
                aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
                onKeyDown={(event) => {
                  if (!event.altKey || !event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key))
                    return
                  event.preventDefault()
                  const button = event.currentTarget
                  reorder(tab.key, i + (event.key === 'ArrowLeft' ? -1 : 1))
                  requestAnimationFrame(() => {
                    button.focus({ preventScroll: true })
                    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                  })
                }}
                onClick={() => show(tab.key)}
              >
                {'playbook' in tab.snapshot ? <NotebookTabs size={15} /> : <FileText size={15} />}
                <span>{tab.label}</span>
                {tab.dirty && <i aria-hidden="true" />}
              </button>
              <button aria-label={'Close ' + tab.label} disabled={tab.saving} onClick={() => close(tab)}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
        {p.actor.role !== 'viewer' && (
          <button title="New document" aria-label="New document" onClick={() => add('library')}>
            <Plus size={17} />
          </button>
        )}
      </div>
    ) : null
  return (
    <Documents.Provider value={{ open, add, openPlaybook, hasTabs: tabs.length > 0 }}>
      {tabBar}
      <div className={page === 'home' && !visible ? 'canvas canvas-home' : 'canvas'}>
        <div hidden={visible}>{children}</div>
        {tabs.map((tab) => {
          const { snapshot, key } = tab
          const update = (title: string, dirty: boolean, saving: boolean) => {
            const label = title.trim() || 'New record'
            setTabs((old) => old.map((t) => (t.key !== key ? t : { ...t, label, dirty, saving })))
          }
          const saved = (next: WorkspaceSnapshot, label: string) =>
            setTabs((old) =>
              old.map((t) =>
                t.key !== key ? t : { ...t, label, snapshot: next, dirty: false, saving: false },
              ),
            )
          const props = { p, active: current === key, update }
          return 'playbook' in snapshot ? (
            <PlaybookEditor
              {...props}
              key={key}
              target={snapshot.playbook}
              close={() => close(tab)}
              saved={(id) => saved({ playbook: { id } }, tab.label)}
            />
          ) : (
            <Editor
              {...props}
              key={key + ':' + (snapshot.entry?.version ?? 0)}
              modal={snapshot}
              close={() => close(tab, true)}
              saved={(entry) => saved({ entry, section: entry.section }, entry.title)}
            />
          )
        })}
      </div>
    </Documents.Provider>
  )
}
