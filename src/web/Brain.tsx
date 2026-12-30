import { confirmAction, discardChanges } from './confirmAction'
import { useDocuments, type EditorProps } from './Documents'
import { ActiveFilters, RecordFilter, type SortKey } from './RecordFilter'
import { tagName, recordTags, tagsOf, titleParts } from './recordTags'
import { TagPicker } from './TagPicker'
import { FontPicker } from './FontPicker'
import { ColorPicker } from './ColorPicker'
import { LogoPicker } from './LogoPicker'
import { RecordPreview } from './RecordPreview'
import { MarkdownEditor } from './MarkdownEditor'
import { BrandMark } from './BrandMark'
import { brandPalette, colorNameLimit, colorRoles, hexColor } from '../domain/identity'
import { readIdentityProposal } from '../domain/identityProposal'
import { initialIdentity, brandType, contrastRatio, legible, type Identity } from './visual'
import { useId, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowRight,
  BookOpen,
  CheckSquare,
  Clock3,
  FolderOpen,
  FileText,
  Link2,
  Hash,
  History,
  Target,
  Fingerprint,
  Lightbulb,
  LibraryBig,
  ListChecks,
  Palette,
  Pencil,
  Plus,
  Search,
  Settings2,
  X,
} from './Icons'
import type { Entry } from '../domain/types'
import { currentRecords, isArchived, scheduledChanges, type Revision } from '../domain/knowledge'
import { scopeNames } from '../domain/learning'
import type { PageProps, BookFilters } from './shared'
import './brain.css'

import { bookSections, builtInSections, sectionName, type Section } from '../domain/book'
export const sectionPath = (section?: Section) => (section === 'library' ? 'references' : section)
export function brainPath(path?: string) {
  if (!path) return
  try {
    const value = decodeURIComponent(path)
    if (builtInSections.some((s) => sectionPath(s) === value) || value.startsWith('custom:')) return value
  } catch {
    /* Ignore malformed links. */
  }
}
type BookProps = { p: PageProps; path?: string }

const icons: Partial<Record<Section, typeof FolderOpen>> = {
  profile: Fingerprint,
  guidelines: ListChecks,
  goals: Target,
  library: LibraryBig,
  learnings: Lightbulb,
}
function useGuard(dirty: boolean, saving: boolean, close: () => void) {
  useEffect(() => {
    if (!dirty && !saving) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, saving])
  return async () => {
    if (!saving && (!dirty || (await discardChanges()))) close()
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : 'Could not complete this request.')
const changedAt = (value?: string) =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : ''
function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    if (window.matchMedia('(pointer: fine)').matches) {
      dialog.querySelector<HTMLElement>('[data-initial]')?.focus({ preventScroll: true })
    }
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="bb-dialog"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
          e.preventDefault()
          ref.current?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
        }
      }}
      aria-labelledby="bb-dialog-title"
    >
      <div className="bb-between bb-dialog-head">
        <h2 id="bb-dialog-title">{title}</h2>
        <button type="button" className="bb-icon" aria-label="Close" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

function Cover({ brandId, name, style }: { brandId: string; name: string; style: Identity }) {
  const [ink, paper] = style.colors
  return (
    <div
      className="bb-cover"
      style={{ backgroundColor: paper, color: contrastRatio(ink, paper) >= 4.5 ? ink : legible(paper) }}
    >
      <BrandMark brandId={brandId} name={name} identity={style} className="bb-mark" />
      <div className="bb-cover-copy">
        <div
          style={brandType(brandId, style)}
          className={'bb-wordmark' + (name.length > 14 ? ' bb-long' : '')}
        >
          {name}
        </div>
        {style.tagline && (
          <div className="bb-tagline" style={brandType(brandId, style, true)}>
            {style.tagline}
          </div>
        )}
      </div>
    </div>
  )
}

function IdentityBanner({
  brandId,
  name,
  identity,
  configured = true,
  children,
}: {
  brandId: string
  name: string
  identity: Identity
  configured?: boolean
  children?: ReactNode
}) {
  const [ink, paper] = identity.colors
  return (
    <section
      className="bb-identity"
      style={{ background: paper, color: contrastRatio(ink, paper) >= 4.5 ? ink : legible(paper) }}
    >
      <Cover brandId={brandId} name={name} style={identity} />
      <div className="bb-between bb-idbar">
        {configured ? (
          <div className="bb-palette">
            {brandPalette(identity).map(({ name, color }, i) => (
              <span
                className="bb-dot"
                key={i}
                role="img"
                title={name + ' ' + color}
                aria-label={name + ' ' + color}
                style={{ backgroundColor: color }}
              />
            ))}
            <span style={brandType(brandId, identity)}>Aa</span> {identity.font}
            {identity.bodyFont && identity.bodyFont !== identity.font && ' / ' + identity.bodyFont}
          </div>
        ) : (
          <span className="muted">Identity preview</span>
        )}
        {children}
      </div>
    </section>
  )
}

function sameIdentity(a: Identity | null, b: Identity | null) {
  if (!a || !b) return a === b
  const extras = a.extraColors ?? []
  const others = b.extraColors ?? []
  return (
    a.font === b.font &&
    a.fontAssetId === b.fontAssetId &&
    a.bodyFontAssetId === b.bodyFontAssetId &&
    a.bodyFont === b.bodyFont &&
    a.logoAssetId === b.logoAssetId &&
    a.tagline === b.tagline &&
    a.colors.every((color, i) => color === b.colors[i]) &&
    extras.length === others.length &&
    extras.every(({ name, color }, i) => (name ?? '') === (others[i].name ?? '') && color === others[i].color)
  )
}

function IdentityProposal({ p, query }: { p: PageProps; query: string }) {
  // Keep the original proposal while editing. The editor checks concurrent changes at save.
  const [proposal] = useState(() => {
    try {
      return { identity: readIdentityProposal(p.brand, p.actor, query) }
    } catch (error) {
      return { error: message(error) }
    }
  })
  const close = () => p.navigate('brain')
  if (!proposal.identity)
    return (
      <Dialog title="Visual identity" close={close}>
        <p role="alert">{proposal.error}</p>
        <button className="btn" onClick={close}>
          Back to Book
        </button>
      </Dialog>
    )
  return <IdentityEditor p={p} close={close} proposal={proposal.identity} />
}

function IdentityEditor({ p, close, proposal }: { p: PageProps; close: () => void; proposal?: Identity }) {
  const owner = p.actor.role === 'owner'
  const current = p.brand.settings.identity ?? null
  // Capture the stored values when the editor opens, before applying preview defaults.
  const [baseName] = useState(p.brand.name)
  const [baseIdentity] = useState<Identity | null>(current)
  const initial = proposal ?? baseIdentity ?? initialIdentity(baseName)
  const [name, setName] = useState(baseName)
  const [style, setStyle] = useState<Identity>(initial)
  const [hex, setHex] = useState<string[]>(initial.colors)
  // Keep the typed hex apart from the last valid color, which the picker needs.
  const [extras, setExtras] = useState(() =>
    (initial.extraColors ?? []).map(({ name = '', color }, id) => ({ id, name, color, hex: color })),
  )
  const nextExtra = useRef(extras.length)
  const addColor = useRef<HTMLButtonElement>(null)
  const cleanName = name.trim()
  const stale = baseName !== p.brand.name || !sameIdentity(baseIdentity, current)
  const dirty =
    cleanName !== baseName ||
    !sameIdentity(
      {
        ...style,
        colors: hex,
        extraColors: extras.map((extra) => ({ name: extra.name.trim(), color: extra.hex })),
      },
      initial,
    )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const cancel = useGuard(dirty, saving || uploading, close)
  function change(index: number, value: string) {
    setHex((prev) => prev.map((c, i) => (i === index ? value : c)))
    if (!hexColor.test(value)) return
    setStyle((prev) => ({ ...prev, colors: prev.colors.map((c, i) => (i === index ? value : c)) }))
  }
  function changeExtra(id: number, change: { name?: string; hex?: string }) {
    setExtras((prev) =>
      prev.map((extra) =>
        extra.id === id
          ? {
              ...extra,
              ...change,
              color: change.hex && hexColor.test(change.hex) ? change.hex : extra.color,
            }
          : extra,
      ),
    )
  }
  const palette = brandPalette({
    colors: style.colors,
    extraColors: extras.map((extra) => ({ name: extra.name.trim(), color: extra.color })),
  })
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (stale || saving || uploading || !cleanName) return
    setSaving(true)
    try {
      await p.run('set_identity', {
        ...style,
        extraColors: extras.map(({ name, color }) => ({
          ...(name.trim() && { name: name.trim() }),
          color,
        })),
        baseName,
        baseIdentity,
        expectedActorId: p.actor.id,
        ...(owner && cleanName !== baseName ? { name: cleanName } : {}),
      })
      close()
      p.notify('Visual identity saved')
    } catch (e) {
      setError(message(e))
      setSaving(false)
    }
  }
  return (
    <Dialog title="Visual identity" close={cancel}>
      <form className="bb-form identity-form" inert={saving || uploading} onSubmit={submit}>
        {proposal && (
          <p>
            Review the proposed identity for <bdi>{baseName}</bdi>. Nothing changes until you save.
          </p>
        )}
        <Cover brandId={p.brand.id} name={cleanName || baseName} style={style} />
        {owner && (
          <label>
            Brand name
            <input
              data-initial=""
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        <LogoPicker
          p={p}
          name={cleanName || baseName}
          identity={style}
          onBusy={setUploading}
          onChange={(logoAssetId) => setStyle((prev) => ({ ...prev, logoAssetId }))}
        />
        <div className="bb-pair">
          <FontPicker
            p={p}
            label="Heading font"
            value={{ name: style.font, assetId: style.fontAssetId }}
            onBusy={setUploading}
            onChange={({ name, assetId }) =>
              setStyle((prev) => ({ ...prev, font: name, fontAssetId: assetId }))
            }
          />
          <FontPicker
            p={p}
            label="Body font"
            value={{ name: style.bodyFont ?? '', assetId: style.bodyFontAssetId }}
            onBusy={setUploading}
            onChange={({ name, assetId }) =>
              setStyle((prev) => ({ ...prev, bodyFont: name || undefined, bodyFontAssetId: assetId }))
            }
          />
        </div>
        <label>
          Tagline
          <input
            data-initial={owner ? undefined : ''}
            value={style.tagline}
            maxLength={140}
            onChange={(e) => setStyle({ ...style, tagline: e.target.value })}
          />
        </label>
        <div className="bb-color-grid">
          {colorRoles.map((role, i) => (
            <div className="bb-color-label" key={role}>
              {role}
              <span className="bb-color">
                <ColorPicker
                  label={role + ' color'}
                  value={style.colors[i]}
                  brandColors={palette}
                  onChange={(color) => change(i, color)}
                />
                <input
                  aria-label={role + ' hex'}
                  value={hex[i]}
                  required
                  pattern="#[a-fA-F0-9]{6}"
                  maxLength={7}
                  onChange={(e) => {
                    change(i, e.currentTarget.value)
                  }}
                />
              </span>
            </div>
          ))}
        </div>
        <div className="extra-colors" role="group" aria-label="Extra colors">
          {extras.length > 0 && (
            <div className="bb-color-grid">
              {extras.map((extra, i) => {
                const label = 'Extra color ' + (i + 1)
                return (
                  <div className="bb-color-label" key={extra.id}>
                    <input
                      className="extra-color-name"
                      aria-label={label + ' name'}
                      placeholder="Name (optional)"
                      autoFocus={extra.id >= (initial.extraColors?.length ?? 0)}
                      value={extra.name}
                      maxLength={colorNameLimit}
                      onChange={(e) => changeExtra(extra.id, { name: e.target.value })}
                    />
                    <span className="bb-color">
                      <ColorPicker
                        label={label}
                        value={extra.color}
                        brandColors={palette}
                        onChange={(color) => changeExtra(extra.id, { hex: color })}
                      />
                      <input
                        aria-label={label + ' hex'}
                        value={extra.hex}
                        required
                        pattern="#[a-fA-F0-9]{6}"
                        maxLength={7}
                        onChange={(e) => changeExtra(extra.id, { hex: e.target.value })}
                      />
                      <button
                        type="button"
                        className="bb-icon"
                        aria-label={'Remove ' + label.toLowerCase()}
                        title="Remove color"
                        onClick={() => {
                          setExtras((prev) => prev.filter((item) => item.id !== extra.id))
                          addColor.current?.focus()
                        }}
                      >
                        <X size={15} />
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
          <button
            ref={addColor}
            type="button"
            className="btn"
            onClick={() => {
              const id = nextExtra.current++
              setExtras((prev) => [...prev, { id, name: '', color: '#6b7280', hex: '#6b7280' }])
            }}
          >
            <Plus size={15} /> Add color
          </button>
        </div>
        {contrastRatio(style.colors[0], style.colors[1]) < 4.5 && (
          <div className="bb-error">
            Low contrast. Consider a darker ink or lighter paper to improve readability.
          </div>
        )}
        <SaveBar
          error={stale ? 'The brand name or identity changed. Reopen to see the latest version.' : error}
          disabled={stale || !cleanName}
          saving={saving}
          close={cancel}
        />
      </form>
    </Dialog>
  )
}

function SaveBar({
  error,
  saving,
  close,
  disabled = false,
}: {
  error: string
  saving: boolean
  close: () => void
  disabled?: boolean
}) {
  return (
    <>
      {error && (
        <div className="bb-error" role="alert">
          {error}
        </div>
      )}
      <div className="bb-actions bb-save">
        <button className="btn" type="button" disabled={saving} onClick={close}>
          Cancel
        </button>
        <button className="btn primary" type="submit" disabled={saving || disabled}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </>
  )
}

function localTime(iso?: string) {
  if (!iso) return ''
  const date = new Date(iso)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function EntryEditor({ p, modal, active, close, update, saved }: EditorProps) {
  const root = useRef<HTMLElement>(null)
  const formId = useId()
  const [newSection, setNewSection] = useState<string>()
  const [submitted, setSubmitted] = useState(false)
  const [panel, setPanel] = useState<'schedule' | 'source' | 'manage'>()
  const { entry } = modal
  const [title, setTitle] = useState(entry?.title ?? modal.title ?? '')
  const [body, setBody] = useState(entry?.body ?? '')
  const [section, setSection] = useState(modal.section)
  const [source, setSource] = useState(entry?.source ?? '')
  const initialTags = entry ? tagsOf(entry) : modal.tag ? [modal.tag] : []
  const [tags, setTags] = useState(initialTags)
  const [tagInput, setTagInput] = useState('')
  const allTags = tagsOf({ tags: [...tags, ...tagInput.split(',')] })
  const tagOptions = recordTags(
    currentRecords(p.brand, p.asOf ?? new Date().toISOString()).map((r) => r.revision),
    p.brand.settings.book?.tags,
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<(Revision & { state: string })[] | null>(null)
  const [archive, setArchive] = useState(false)
  const [initialStart] = useState(() =>
    entry?.effectiveFrom && entry.effectiveFrom > (p.asOf ?? new Date().toISOString())
      ? localTime(entry.effectiveFrom)
      : '',
  )
  const initialArchiveAt = localTime(entry?.archiveAt)
  const [start, setStart] = useState(initialStart)
  const [archiveAt, setArchiveAt] = useState(initialArchiveAt)
  const [copied, setCopied] = useState(false)
  const [restore, setRestore] = useState<number>()
  const latest = p.brand.entries.find((e) => e.id === entry?.id)
  const learningReview = entry?.scope && p.brand.reviews.find((r) => r.learning && r.resultId === entry.id)
  const stale = !!entry && (latest?.version !== entry.version || !!latest?.locked !== !!entry.locked)
  const readonly = p.actor.role === 'viewer' || (!!entry?.locked && p.actor.role !== 'owner')
  const archived = !!entry && isArchived(entry, p.asOf ?? new Date().toISOString())
  const [editing, setEditing] = useState(!entry)
  const reading = !!entry && (readonly || !(editing || modal.edit)) && !archived && !history
  const writing = !readonly && !reading && !archived && !history
  const sections = bookSections(p.brand.settings)
  const name = newSection?.trim().normalize('NFC')
  const sectionError =
    name === undefined
      ? ''
      : !name
        ? 'Name the new section.'
        : [...sections.map(sectionName), 'Library'].some((s) => s.toLowerCase() === name.toLowerCase())
          ? 'This section exists. Choose it from the list.'
          : ''
  // An older record can already have 20 tags plus its legacy category.
  const preserveLabel = !!entry?.category && allTags.length > 20 && allTags.includes(tagName(entry.category))
  const saveTags = preserveLabel ? allTags.filter((t) => t !== tagName(entry!.category!)) : allTags
  const tagError =
    saveTags.length > 20
      ? 'Use up to 20 tags.'
      : saveTags.some((t) => t.length > 60)
        ? 'Use up to 60 characters per tag.'
        : ''
  const scheduleError =
    archiveAt && Date.parse(archiveAt) <= Date.now()
      ? 'Choose a future archive date.'
      : archiveAt && start && Date.parse(archiveAt) <= Date.parse(start)
        ? 'Choose an archive date after the start date.'
        : ''
  const missing =
    !title.trim() && !body.trim()
      ? 'Add a title and content'
      : !title.trim()
        ? 'Add a title'
        : !body.trim()
          ? 'Add content'
          : ''
  const modified =
    title !== (entry?.title ?? modal.title ?? '') ||
    body !== (entry?.body ?? '') ||
    section !== modal.section ||
    newSection !== undefined ||
    source !== (entry?.source ?? '') ||
    JSON.stringify(allTags) !== JSON.stringify(initialTags) ||
    start !== initialStart ||
    archiveAt !== initialArchiveAt
  const cancel = useGuard(modified || !!restore, saving, close)
  useLayoutEffect(() => {
    update(title, modified || !!restore, saving)
  }, [title, modified, restore, saving])
  useEffect(() => {
    if (!active) return
    window.scrollTo(0, 0)
    if (!window.matchMedia('(pointer: fine)').matches) return
    root.current?.querySelector<HTMLElement>('[data-initial]')?.focus({ preventScroll: true })
  }, [active, reading, history])
  useEffect(() => {
    if (!active) return
    function escape(event: KeyboardEvent) {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector(':is(dialog[open],:popover-open,select:open)')
      ) {
        event.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [active, cancel])
  if (!active) return null
  async function manage(action: 'archive_record' | 'set_record_lock') {
    if (!entry || stale || saving) return
    if (modified && !(await discardChanges('Changing this record will discard your unsaved edits.'))) return
    setSaving(true)
    try {
      await p.run(action, {
        id: entry.id,
        baseVersion: entry.version,
        ...(action === 'set_record_lock' ? { locked: !entry.locked } : {}),
      })
      close()
      p.notify(
        action === 'archive_record' ? 'Record archived' : entry.locked ? 'Record unlocked' : 'Record locked',
      )
    } catch (e) {
      setError(message(e))
      setSaving(false)
    }
  }
  async function showHistory() {
    if (history) {
      setHistory(null)
      setRestore(undefined)
      return
    }
    try {
      const data = await p.run('get_history', { id: entry!.id })
      setHistory(data.revisions)
    } catch (e) {
      setError(message(e))
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (stale || saving || readonly || reading || (!restore && !writing)) return
    if (!restore) {
      setSubmitted(true)
      setError('')
      if (scheduleError) setPanel('schedule')
      if (missing || sectionError || tagError || scheduleError) {
        requestAnimationFrame(() => {
          const first = root.current?.querySelector<HTMLElement>('[aria-invalid=true]')
          first?.focus({ preventScroll: true })
          first?.scrollIntoView({ block: 'center', behavior: 'instant' })
        })
        return
      }
    }
    if (
      restore &&
      modified &&
      !(await confirmAction(
        'Restore this version?',
        'This version will replace your unsaved edits.',
        'Restore version',
      ))
    )
      return
    setSaving(true)
    try {
      if (restore && entry) {
        await p.run('restore_record', { id: entry.id, baseVersion: entry.version, version: restore })
        close()
      } else {
        const result = await p.run('save_record', {
          ...(entry ? { id: entry.id, baseVersion: entry.version } : {}),
          ...(name ? { newSection: name } : { section }),
          ...(entry?.category && !preserveLabel ? { category: '' } : {}),
          title,
          body,
          ...(source.trim() !== (entry?.source ?? '') ? { source: source.trim() } : {}),
          ...(start !== initialStart
            ? { effectiveFrom: start ? new Date(start).toISOString() : new Date().toISOString() }
            : {}),
          ...(archiveAt !== initialArchiveAt
            ? { archiveAt: archiveAt ? new Date(archiveAt).toISOString() : '' }
            : {}),
          tags: saveTags,
        })
        setSaving(false)
        saved(result.record)
      }
      p.notify(restore ? 'Version restored' : 'Record saved')
    } catch (e) {
      setError(message(e))
      setSaving(false)
    }
  }
  return (
    <section
      ref={root}
      className="bb document-editor"
      aria-label={reading ? 'Document preview' : 'Document editor'}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return
        if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 's' || e.key === 'Enter')) {
          e.preventDefault()
          root.current?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
        }
      }}
    >
      {entry && !writing && (
        <div className="bb-between bb-editmeta">
          <span>
            {['v' + entry.version, entry.updatedBy?.name, changedAt(entry.updatedAt)]
              .filter(Boolean)
              .join(' · ')}
            {entry.locked ? ' · Locked' : ''}
          </span>
          <div className="bb-actions">
            <button type="button" className="bb-text" disabled={saving} onClick={showHistory}>
              <History size={14} />
              {history ? 'Back to record' : 'Version history'}
            </button>
            {reading && !readonly && (
              <button type="button" className="btn primary" disabled={stale} onClick={() => setEditing(true)}>
                <Pencil size={15} /> Edit
              </button>
            )}
          </div>
        </div>
      )}
      {stale && (
        <div className="bb-error" role="alert">
          {reading
            ? 'This record changed. Close and reopen it to see the latest version.'
            : 'This record changed. Copy your draft before reopening it.'}
          {!readonly && !reading && (
            <button
              className="bb-text"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(body)
                  setCopied(true)
                } catch {
                  setError('Select and copy the content manually.')
                }
              }}
            >
              {copied ? 'Copied' : 'Copy draft'}
            </button>
          )}
          {!reading && latest && <RecordPreview text={latest.body} />}
        </div>
      )}
      {reading ? (
        <article className="document-reader">
          <h1 data-initial="" tabIndex={-1}>
            {title}
          </h1>
          <div className="bb-info">
            <button className="bb-tag" onClick={() => p.openItem({ kind: 'book', section })}>
              {sectionName(section)}
            </button>
            {initialTags.map((tag) => (
              <button
                className="bb-tag"
                key={tag}
                onClick={() => p.openItem({ kind: 'book', filters: { tag: tagName(tag) } })}
              >
                #{tagName(tag)}
              </button>
            ))}
          </div>
          {entry.effectiveFrom > new Date().toISOString() && (
            <p className="muted">Scheduled for {changedAt(entry.effectiveFrom)}</p>
          )}
          {entry.archiveAt && (
            <p className="muted">Auto-archives {new Date(entry.archiveAt).toLocaleString()}</p>
          )}
          {entry.scope && <p className="muted">Learned guideline · {scopeNames[entry.scope]}</p>}
          {learningReview && (
            <button
              className="bb-text"
              onClick={() => p.openItem({ kind: 'reviews', id: learningReview.id })}
            >
              View original decision
            </button>
          )}
          {entry.basis &&
            !currentRecords(p.brand, p.asOf ?? new Date().toISOString()).some(
              (r) => r.entry.id === entry.id,
            ) && (
              <p role="status">
                Paused because the underlying measurements changed or expired. Check the latest results in
                Learning before proposing a replacement.
              </p>
            )}
          <RecordPreview text={body} />
          {source && <p className="document-source">Source · {source}</p>}
          {error && <p role="alert">{error}</p>}
        </article>
      ) : (
        <form id={formId} className="bb-form md-form" noValidate inert={saving} onSubmit={submit}>
          {history ? (
            <div>
              {history.length === 0 && <p>No earlier versions.</p>}
              {history.map((h) => (
                <article className="bb-revision" key={h.version}>
                  <div className="bb-between">
                    <strong>
                      v{h.version} · {h.title}
                    </strong>
                    {h.change === 'archived' ? (
                      <small>Archived</small>
                    ) : h.version === entry?.version && !archived ? (
                      <small>Latest</small>
                    ) : (
                      !readonly && (
                        <button
                          className="btn"
                          type="button"
                          aria-pressed={restore === h.version}
                          onClick={() => setRestore(h.version)}
                        >
                          {restore === h.version ? 'Selected' : 'Restore'}
                        </button>
                      )
                    )}
                  </div>
                  <small>
                    {h.author.name} · {changedAt(h.recordedAt)} · {h.state}
                  </small>
                  <div className="bb-copy">
                    <RecordPreview text={h.body} />
                  </div>
                  {tagsOf(h).length > 0 && (
                    <small>
                      {tagsOf(h)
                        .map((t) => '#' + t)
                        .join(' · ')}{' '}
                    </small>
                  )}
                  {h.archiveAt && <small>Auto-archive · {new Date(h.archiveAt).toLocaleString()} </small>}
                  {h.source && <small>{h.source}</small>}
                </article>
              ))}
              {restore && (
                <p>Saving will restore version {restore} and cancel scheduled changes to this record.</p>
              )}
            </div>
          ) : archived ? (
            <div>
              <p>Archived. Open version history to restore this record.</p>
              {modified && (
                <div className="bb-error" role="alert">
                  This record was archived while you were editing. Copy your draft before closing it.
                  <textarea
                    readOnly
                    aria-label="Unsaved content"
                    value={body}
                    onFocus={(event) => event.target.select()}
                  />
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="record-command">
                {entry ? (
                  <button type="button" className="bb-text" onClick={showHistory}>
                    <History size={14} />
                    Version history
                  </button>
                ) : (
                  <span className="muted" aria-live="polite">
                    {missing ||
                      (sectionError || tagError || scheduleError ? 'Check record details' : 'Unsaved draft')}
                  </span>
                )}
                <div className="bb-actions">
                  <button type="button" className="btn" disabled={saving} onClick={cancel}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn primary"
                    disabled={saving || stale || (!!entry && !modified)}
                    aria-keyshortcuts="Control+S Meta+S"
                  >
                    {saving ? 'Saving…' : entry ? 'Save changes' : 'Save record'}
                  </button>
                </div>
                {error && (
                  <div className="bb-error" role="alert">
                    {error}
                  </div>
                )}
              </div>
              <div>
                <input
                  className="md-title"
                  aria-label="Title"
                  data-initial={!title ? '' : undefined}
                  required
                  maxLength={200}
                  value={title}
                  placeholder="Record title"
                  aria-invalid={submitted && !title.trim()}
                  aria-describedby={submitted && !title.trim() ? formId + '-title' : undefined}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      root.current
                        ?.querySelector<HTMLElement>('.md-source:not([hidden]),.md-preview')
                        ?.focus()
                    }
                  }}
                />
                {submitted && !title.trim() && (
                  <span id={formId + '-title'} role="alert" className="field-error">
                    Give this record a title.
                  </span>
                )}
              </div>
              <div className="record-fields">
                <div>
                  {newSection === undefined ? (
                    <label>
                      Section
                      <select
                        aria-label="Section"
                        value={section}
                        disabled={!!entry?.signal}
                        onChange={(e) =>
                          e.target.value === 'new' ? setNewSection('') : setSection(e.target.value as Section)
                        }
                      >
                        {sections.map((s) => (
                          <option key={s} value={s}>
                            {sectionName(s)}
                          </option>
                        ))}
                        <option value="new">+ New section</option>
                      </select>
                    </label>
                  ) : (
                    <>
                      <label htmlFor={formId + '-section'}>New section</label>
                      <div className="section-new">
                        <input
                          id={formId + '-section'}
                          autoFocus
                          maxLength={60}
                          placeholder="Section name"
                          value={newSection}
                          aria-invalid={submitted && !!sectionError}
                          aria-describedby={submitted && sectionError ? formId + '-name' : undefined}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              setNewSection(undefined)
                            }
                          }}
                          onChange={(e) => setNewSection(e.target.value)}
                        />
                        <button
                          aria-label="Choose an existing section"
                          type="button"
                          onClick={() => setNewSection(undefined)}
                        >
                          <X size={15} />
                        </button>
                      </div>
                      {submitted && sectionError && (
                        <span id={formId + '-name'} role="alert" className="field-error">
                          {sectionError}
                        </span>
                      )}
                    </>
                  )}
                </div>
                <TagPicker
                  tags={tags}
                  setTags={setTags}
                  input={tagInput}
                  setInput={setTagInput}
                  options={tagOptions}
                  error={submitted ? tagError : undefined}
                />
                <div className="record-tools">
                  <button
                    type="button"
                    aria-expanded={panel === 'source'}
                    data-set={!!source}
                    onClick={() => setPanel(panel === 'source' ? undefined : 'source')}
                  >
                    <Link2 size={15} />
                    Source
                  </button>
                  <button
                    type="button"
                    aria-expanded={panel === 'schedule'}
                    data-set={!!(start || archiveAt)}
                    onClick={() => setPanel(panel === 'schedule' ? undefined : 'schedule')}
                  >
                    <Clock3 size={15} />
                    Schedule
                  </button>
                  {entry && (
                    <button
                      aria-label="Manage record"
                      title="Manage record"
                      type="button"
                      aria-expanded={panel === 'manage'}
                      onClick={() => {
                        setArchive(false)
                        setPanel(panel === 'manage' ? undefined : 'manage')
                      }}
                    >
                      <Settings2 size={16} />
                    </button>
                  )}
                </div>
              </div>
              {panel === 'source' && (
                <label className="record-options">
                  Source <small>Optional</small>
                  <input
                    autoFocus
                    maxLength={5000}
                    value={source}
                    placeholder="Document, conversation or URL"
                    onChange={(e) => setSource(e.target.value)}
                  />
                </label>
              )}
              {panel === 'schedule' ? (
                <div className="record-options record-schedule">
                  <label>
                    Start date <small>Optional</small>
                    <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
                  </label>
                  <label>
                    Auto-archive on <small>Optional</small>
                    <input
                      type="datetime-local"
                      value={archiveAt}
                      aria-invalid={!!scheduleError}
                      aria-describedby={scheduleError ? formId + '-schedule' : undefined}
                      onChange={(e) => setArchiveAt(e.target.value)}
                    />
                  </label>
                  {scheduleError && (
                    <span className="field-error" role="alert" id={formId + '-schedule'}>
                      {scheduleError}
                    </span>
                  )}
                  <div className="bb-between">
                    <small>
                      Dates use your local time. Archived records leave agent briefs and can be restored in
                      Book.
                    </small>
                    {(archiveAt || start) && (
                      <button
                        type="button"
                        className="bb-text"
                        onClick={() => {
                          setStart('')
                          setArchiveAt('')
                        }}
                      >
                        Clear dates
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                (start || archiveAt) && (
                  <button className="bb-text record-dates" type="button" onClick={() => setPanel('schedule')}>
                    {[
                      start && 'Starts ' + new Date(start).toLocaleString(),
                      archiveAt && 'Auto-archives ' + new Date(archiveAt).toLocaleString(),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </button>
                )
              )}
              {entry && panel === 'manage' && (
                <div className="record-options bb-between">
                  {p.actor.role === 'owner' && (
                    <button type="button" className="btn" onClick={() => manage('set_record_lock')}>
                      {entry.locked ? 'Unlock' : 'Lock'} record
                    </button>
                  )}
                  {archive ? (
                    <p className="bb-error">
                      Remove this record from briefs and keep its history?{' '}
                      <button type="button" className="bb-text" onClick={() => manage('archive_record')}>
                        Confirm archive
                      </button>
                    </p>
                  ) : (
                    <button type="button" className="btn" onClick={() => setArchive(true)}>
                      Archive
                    </button>
                  )}
                </div>
              )}
              <MarkdownEditor
                label="Content"
                initialFocus={!!(entry || modal.title)}
                value={body}
                maxLength={100000}
                error={submitted && !body.trim() ? 'Add the content you want your agents to use.' : undefined}
                placeholder="What should your agents know?"
                onChange={(value) => {
                  setBody(value)
                  setCopied(false)
                }}
              />
            </>
          )}
          {!readonly && restore ? (
            <SaveBar error={error} saving={saving} disabled={stale} close={cancel} />
          ) : (
            !writing && error && <p role="alert">{error}</p>
          )}
        </form>
      )}
    </section>
  )
}

export function useBrandEditor(p: PageProps) {
  const { open, add } = useDocuments()
  const [editingIdentity, setEditingIdentity] = useState(false)
  function openRecord(target: string) {
    const section = bookSections(p.brand.settings).find((s) => target === 'new:' + s)
    if (section) add(section, section === 'goals' ? 'Current goal' : undefined)
    else if (target === 'identity' && p.actor.role !== 'viewer') setEditingIdentity(true)
    else p.openRecord?.(target)
  }
  const modal = editingIdentity ? <IdentityEditor p={p} close={() => setEditingIdentity(false)} /> : null
  return { open, add, openRecord, modal }
}

function NewLabel({
  p,
  kind,
  created,
  close,
}: {
  p: PageProps
  kind: 'section' | 'tag'
  created: (name: string) => void
  close: () => void
}) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const { name } = await p.run('create_book_label', { kind, name: value })
      created(name)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={'New ' + kind}
      close={() => {
        if (!busy) close()
      }}
    >
      <form className="bb-new-label" onSubmit={save}>
        <label>
          {kind === 'tag' ? 'Tag name' : 'Section name'}
          <input
            data-initial=""
            value={value}
            maxLength={kind === 'tag' ? 61 : 60}
            required
            disabled={busy}
            placeholder={kind === 'tag' ? 'e.g. product launch' : 'e.g. Campaigns'}
            onChange={(e) => {
              setValue(e.target.value)
              setError('')
            }}
          />
        </label>
        {error && <span role="alert">{error}</span>}
        <div className="bb-actions">
          <button className="btn" type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={!value.trim() || busy}>
            Create {kind}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Book({ p, path }: BookProps) {
  const order = bookSections(p.brand.settings)
  const filter = order.find((s) => sectionPath(s) === path)
  const [creating, setCreating] = useState<'section' | 'tag'>()
  const { brand, actor } = p
  const canEdit = actor.role !== 'viewer'
  const [query, setQuery] = useState('')
  const filters: BookFilters = p.destination?.kind === 'book' ? (p.destination.filters ?? {}) : {}
  const { tag = '' } = filters
  const [sort, setSort] = useState<SortKey>()
  const { open, openRecord, add, modal } = useBrandEditor(p)
  const [limit, setLimit] = useState(20)
  const identity: Identity = brand.settings.identity ?? initialIdentity(brand.name)
  const now = p.asOf ?? new Date().toISOString()
  const records = currentRecords(brand, now)
  const live: Entry[] = records.map(({ entry, revision }) => ({
    ...entry,
    ...revision,
    category: undefined,
    tags: tagsOf(revision),
  }))
  const scheduled = brand.entries.flatMap((e) => scheduledChanges(e, now).map((rev) => ({ entry: e, rev })))
  const archived = brand.entries.filter((e) => isArchived(e, now))
  const pending = brand.reviews.filter((r) => r.record && r.status === 'waiting')
  const counts = (s: Section) => live.filter((e) => e.section === s).length
  const tags = recordTags(live, brand.settings.book?.tags)
  const selectedTag = tags.find((t) => t.name.toLowerCase() === tag.toLowerCase())?.name ?? tag
  const term = query.trim().toLowerCase()
  const matches = live.filter(
    (e) =>
      (!filters.document || titleParts(e.title)?.document.toLowerCase() === filters.document.toLowerCase()) &&
      (!filters.source || e.source?.trim().toLowerCase() === filters.source.toLowerCase()) &&
      (!filter || e.section === filter) &&
      (!selectedTag || e.tags?.some((t) => tagName(t).toLowerCase() === selectedTag.toLowerCase())) &&
      (term.startsWith('#')
        ? e.tags?.some((t) => tagName(t).toLowerCase().includes(term.slice(1)))
        : [e.title, e.body, e.source, ...(e.tags ?? [])].join(' ').toLowerCase().includes(term)),
  )
  const overview =
    !filter &&
    !filters.document &&
    !filters.source &&
    !selectedTag &&
    !sort &&
    !term &&
    new Set(matches.map((e) => e.section)).size > 1
  const sortValue = (entry: Entry) =>
    sort === 'section' ? sectionName(entry.section) : tagName(entry.tags?.[0] ?? '')
  if (sort)
    matches.sort((a, b) => {
      const left = sortValue(a),
        right = sortValue(b)
      return (
        Number(!left) - Number(!right) ||
        (left ?? '').localeCompare(right ?? '', undefined, { sensitivity: 'base' }) ||
        a.title.localeCompare(b.title)
      )
    })
  const visible = sort
    ? matches.slice(0, limit)
    : overview
      ? order.flatMap((s) => matches.filter((e) => e.section === s).slice(0, 3))
      : order.flatMap((s) => matches.filter((e) => e.section === s)).slice(0, limit)
  const searchInput = useRef<HTMLInputElement>(null)
  function clearFilters() {
    setSort(undefined)
    setLimit(20)
    setQuery('')
  }
  const localChange = useRef<PageProps['destination']>(undefined)
  useLayoutEffect(() => {
    if (p.destination !== localChange.current) clearFilters()
    localChange.current = undefined
  }, [p.destination])
  function choose(section?: Section, next = filters) {
    const target = { kind: 'book' as const, section, filters: next }
    localChange.current = target
    p.openItem(target)
    setLimit(20)
  }
  function changeFilter(key: keyof BookFilters, value: string) {
    const next = { ...filters }
    if (value) next[key] = value
    else delete next[key]
    choose(filter, next)
  }
  const groups = [
    {
      label: 'Section',
      onCreate: canEdit ? () => setCreating('section') : undefined,
      selected: filter && sectionName(filter),
      options: order.map((s) => ({ name: sectionName(s), count: counts(s), icon: icons[s] ?? FolderOpen })),
      onPick: (name: string) => choose(order.find((s) => sectionName(s) === name)),
    },
    {
      label: 'Tag',
      onCreate: canEdit ? () => setCreating('tag') : undefined,
      selected: selectedTag,
      options: tags.map((t) => ({ ...t, icon: Hash })),
      onPick: (name: string) => {
        changeFilter('tag', name)
      },
    },
  ]
  const applied = [
    ...groups,
    {
      label: 'Document',
      selected: filters.document,
      options: [],
      icon: FileText,
      onPick: () => changeFilter('document', ''),
    },
    {
      label: 'Source',
      selected: filters.source,
      options: [],
      icon: Link2,
      onPick: () => changeFilter('source', ''),
    },
  ]
  return (
    <div className="bb">
      <h1 className="sr">Brand book</h1>
      {p.destination?.kind === 'book' && p.destination.identityQuery && (
        <IdentityProposal
          key={p.actor.id + p.actor.role + p.brand.id + p.destination.identityQuery}
          p={p}
          query={p.destination.identityQuery}
        />
      )}
      <IdentityBanner
        brandId={brand.id}
        name={brand.name}
        identity={identity}
        configured={!!brand.settings.identity}
      >
        {canEdit && (
          <button className="btn" onClick={() => openRecord('identity')}>
            <Palette size={15} />
            Edit identity
          </button>
        )}
      </IdentityBanner>
      <div className="bb-between bb-tools">
        <label className="bb-search">
          <Search size={16} />
          <input
            ref={searchInput}
            aria-label="Search records"
            type="search"
            placeholder="Search records"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setLimit(20)
            }}
          />
        </label>
        <RecordFilter
          groups={groups}
          sort={sort}
          onSort={(value) => {
            setSort(value)
            setLimit(20)
          }}
        />
        {pending.length > 0 && (
          <button
            className="bb-text bb-pending"
            aria-label={
              pending.length +
              (pending.length === 1 ? ' proposed change' : ' proposed changes') +
              ' awaiting review'
            }
            onClick={() => p.openItem({ kind: 'reviews', id: pending.at(-1)!.id })}
          >
            <CheckSquare size={15} />
            {pending.length}
            <span>to review</span>
          </button>
        )}
        {canEdit && (
          <button
            className="btn primary"
            aria-label="Add record"
            title="Add record"
            onClick={() => add(filter, undefined, selectedTag)}
          >
            <Plus size={16} />
            <span>Add record</span>
          </button>
        )}
      </div>
      {creating && (
        <NewLabel
          kind={creating}
          p={p}
          close={() => setCreating(undefined)}
          created={(name) => {
            clearFilters()
            if (creating === 'section') choose(('custom:' + name) as Section, {})
            else choose(filter, { tag: name })
            setCreating(undefined)
          }}
        />
      )}
      <ActiveFilters groups={applied} count={matches.length} />
      {scheduled.length > 0 && (
        <details>
          <summary>Upcoming changes ({scheduled.length})</summary>
          {scheduled.map(({ entry, rev }) => (
            <button key={entry.id + rev.version} className="bb-text" onClick={() => open(entry)}>
              {rev.title} · {changedAt(rev.effectiveFrom)}
            </button>
          ))}
        </details>
      )}
      <div className="bb-notes">
        {(sort ? [undefined] : order).map((s) => {
          const Icon = s ? (icons[s] ?? FolderOpen) : FolderOpen
          const entries = s ? visible.filter((e) => e.section === s) : visible
          return (
            entries.length > 0 && (
              <section key={s ?? sort} className="bb-group">
                {s && !filter && (
                  <div className="bb-between bb-section-head">
                    <h3>
                      <Icon size={16} />
                      {sectionName(s)}
                    </h3>
                    {canEdit && (
                      <button
                        className="bb-icon"
                        aria-label={'Add to ' + sectionName(s)}
                        onClick={() => add(s, undefined, selectedTag)}
                      >
                        <Plus size={16} />
                      </button>
                    )}
                  </div>
                )}
                {entries.map((entry) => {
                  const editable = canEdit && (!entry.locked || actor.role === 'owner')
                  const date = changedAt(entry.updatedAt)
                  return (
                    <article className="bb-item" data-section={entry.section} key={entry.id}>
                      <div className="bb-between">
                        <h4>
                          <button type="button" onClick={() => open(entry)}>
                            {entry.title}
                          </button>
                        </h4>
                        <button
                          className="bb-text"
                          aria-label={(editable ? 'Edit ' : 'View ') + entry.title}
                          onClick={() => open(entry, editable)}
                        >
                          {editable ? <Pencil size={13} /> : <BookOpen size={14} />}
                          {editable ? 'Edit' : 'View'}
                        </button>
                      </div>
                      <div className="bb-copy">
                        <RecordPreview text={entry.body} compact />
                      </div>
                      <div className="bb-info">
                        {sort && <span>{sectionName(entry.section)}</span>}
                        <span>
                          <Clock3 size={12} />
                          {date && date + ' · '}v{entry.version}
                        </span>
                        {entry.locked && <span>Locked</span>}
                        {entry.archiveAt && <span>Auto-archives {changedAt(entry.archiveAt)}</span>}
                        {entry.signal?.expiresAt && (
                          <span>
                            {entry.signal.expiresAt <= now ? 'Expired' : 'Expires'}{' '}
                            {changedAt(entry.signal.expiresAt)}
                          </span>
                        )}
                        {entry.source && <span title={entry.source}>{entry.source}</span>}
                        {entry.tags?.map((t) => (
                          <button
                            className="bb-tag"
                            key={t}
                            onClick={() => {
                              changeFilter('tag', tagName(t))
                            }}
                          >
                            #{tagName(t)}
                          </button>
                        ))}
                      </div>
                    </article>
                  )
                })}
                {s && overview && counts(s) > entries.length && (
                  <button
                    className="bb-see-all"
                    onClick={() => {
                      choose(s)
                      searchInput.current?.focus({ preventScroll: true })
                      searchInput.current?.scrollIntoView({ block: 'center' })
                    }}
                  >
                    View all {counts(s)} in {sectionName(s)} <ArrowRight size={14} />
                  </button>
                )}
              </section>
            )
          )
        })}
      </div>
      {matches.length === 0 &&
        (query || selectedTag || filters.document || filters.source ? (
          <div className="bb-placeholder">
            {selectedTag && !term && !tags.some((t) => t.name === selectedTag && t.count)
              ? 'No records tagged #' + selectedTag + ' yet.'
              : 'No matches.'}{' '}
            <button
              className="bb-text"
              onClick={() => {
                clearFilters()
                choose(undefined, {})
              }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="bb-placeholder">
            <h2>
              {filter
                ? 'No ' + sectionName(filter).toLowerCase() + ' records yet'
                : 'What should your agents know?'}
            </h2>
            {canEdit && !filter && (
              <>
                <p className="muted">Start with one detail. You can add more as you go.</p>
                <div className="bb-quick">
                  <button className="btn" onClick={() => add('profile', 'Audience')}>
                    Audience <ArrowRight size={14} />
                  </button>
                  <button className="btn" onClick={() => add('guidelines', 'Voice')}>
                    Voice <ArrowRight size={14} />
                  </button>
                  <button className="btn" onClick={() => add('goals', 'Current goal')}>
                    Current goal <ArrowRight size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      {archived.length > 0 && (
        <details>
          <summary>Archived records ({archived.length})</summary>
          {archived.map((e) => (
            <button className="bb-text" key={e.id} onClick={() => open(e)}>
              {e.title}
            </button>
          ))}
        </details>
      )}
      {!overview && matches.length > limit && (
        <button className="btn" onClick={() => setLimit(limit + 20)}>
          Show more ({matches.length - limit})
        </button>
      )}
      {modal}
    </div>
  )
}

export default function Brain(props: BookProps) {
  return <Book key={props.p.brand.id} {...props} />
}
