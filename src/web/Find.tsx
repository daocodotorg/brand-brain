import { agentRuns } from './runStatus'
import { bookSections, sectionName } from '../domain/book'
import { navigationGroup, runsPage } from './moduleNavigation'
import { assetDetails, assetPath } from './assetDetails'
import { tagsOf, recordTags } from './recordTags'
import { useMemo, useEffect, useRef, useState } from 'react'
import type { NavigationProps, menu } from './Navigation'
import { QuickDialog } from './QuickDialog'
import { currentRecords } from '../domain/knowledge'
import { library, type Playbook } from '../domain/playbooks'
import {
  Activity,
  Bot,
  Layers,
  CheckSquare,
  FileText,
  FolderOpen,
  Film,
  Hash,
  Images,
  ListChecks,
  NotebookTabs,
  Plus,
  Search,
  Send,
  Users,
  User,
  type DaocoIcon,
} from './Icons'

type Menu = typeof menu
function buildItems(p: NavigationProps, menu: Menu) {
  const { brand, actor, openItem } = p
  const now = p.asOf ?? new Date().toISOString()
  const items: Item[] = []
  const add = (
    label: string,
    detail: string,
    icon: DaocoIcon,
    action: () => void,
    keywords: unknown[] = [],
    description?: string,
    thumbnail?: string,
  ) => {
    const snippet = description
      ?.slice(0, 280)
      .replace(/[*\x60_]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    items.push({
      label,
      detail,
      icon,
      action,
      snippet,
      thumbnail,
      text: [label, detail, ...keywords].join(' ').toLowerCase(),
    })
  }
  if (actor.role !== 'viewer') add('Add a record', 'Brand book', Plus, () => p.openRecord?.('new:profile'))
  const reviews = [...brand.reviews].reverse()
  function reviewItem(r: (typeof reviews)[number]) {
    const state =
      r.status === 'waiting'
        ? 'Open'
        : r.status === 'changes_requested'
          ? 'Sent back'
          : r.status.replaceAll('_', ' ')
    add(
      r.title,
      'Review · ' + state,
      CheckSquare,
      () => openItem({ kind: 'reviews', id: r.id }),
      [
        'reviews',
        r.status === 'waiting' ? 'pending needs decision approval' : 'history',
        r.body,
        r.record?.title,
        r.record?.body,
        ...tagsOf(r.record ?? {}).map((tag) => '#' + tag),
        r.record?.section,
        r.submittedBy?.name,
        ...r.decisions.flatMap((d: { comment?: string; actor: { name: string } }) => [
          d.comment,
          d.actor.name,
        ]),
      ],
      [r.submittedBy?.name, r.record?.title || r.body || r.record?.body].filter(Boolean).join(' · '),
    )
  }
  const pending = reviews.filter((r) => r.status === 'waiting')
  pending.slice(0, 4).forEach(reviewItem)
  const aliases: Record<string, string> = {
    home: 'brand map web graph',
    brain: 'brand book brand brain',
    files: 'assets library images videos documents fonts uploads',
  }
  for (const [key, label, icon] of menu) {
    add(label, navigationGroup(key) ?? 'Settings', icon, () => p.navigate(key), [key, aliases[key] ?? ''])
  }
  add('Agent runs', 'Activity', ListChecks, () => p.navigate(runsPage), ['work tasks queued running results'])
  add('Ask an agent', 'Request', Send, () => openItem({ kind: 'ask' }), ['prompt task brief'])
  add('Account', 'Settings', User, () => p.settings('account'), ['sign in'])
  add('Agent connections', 'Settings', Bot, () => p.settings('agents'), ['mcp token agents'])
  add('Brand members', 'Settings', Users, () => p.settings('members'), ['team invites'])
  add('Brands', 'Settings', FolderOpen, () => p.settings('brands'))
  if (actor.role === 'owner')
    add('Your data', 'Settings', FolderOpen, () => p.settings('data'), ['import export backup storage'])
  pending.slice(4).forEach(reviewItem)
  for (const a of brand.agents)
    add(a.name, 'Agent activity', Activity, () => p.openActivity?.(a.id), ['agents'])
  for (const section of bookSections(brand.settings))
    add(sectionName(section), 'Section', FolderOpen, () => openItem({ kind: 'book', section }), ['sections'])
  const records = currentRecords(brand, now)
  for (const { name, count } of recordTags(
    records.map((r) => r.revision),
    brand.settings.book?.tags,
  ))
    add(
      '#' + name,
      'Tag',
      Hash,
      () => openItem({ kind: 'book', filters: { tag: name } }),
      ['tags'],
      count + (count === 1 ? ' record' : ' records'),
    )
  for (const { entry, revision: r } of records)
    add(
      r.title,
      sectionName(r.section),
      FileText,
      () => p.openRecord?.(entry.id),
      ['records brand book', r.body, r.source, ...tagsOf(r).map((tag) => '#' + tag)],
      r.body,
    )
  const comments = new Map<string, string[]>()
  for (const m of brand.messages) {
    if (!m.workId || (m.to && m.from !== actor.id && m.to !== actor.id)) continue
    const group = comments.get(m.workId) ?? []
    group.push(m.body)
    comments.set(m.workId, group)
  }
  const agents = p.supportsWorkAssignment === false ? brand.agents.filter((a) => a.briefs) : brand.agents
  for (const { task: w, status } of agentRuns(brand, now, agents).runs)
    add(
      w.title,
      'Agent run · ' + status.label,
      ListChecks,
      () => openItem({ kind: 'work', id: w.id }),
      [
        'work tasks',
        w.description,
        w.output,
        w.next,
        w.checkpoint,
        w.createdByName,
        w.claimantName,
        brand.agents.find((a) => a.id === w.assigneeId)?.name,
        ...(comments.get(w.id) ?? []),
      ],
      [
        status.holder || status.reason || w.savedBy || w.createdByName,
        w.output || w.checkpoint || w.next || w.description,
      ]
        .filter(Boolean)
        .join(' · '),
    )
  const custom: Playbook[] = brand.playbooks.filter((p) => p.recordType === 'playbook')
  for (const book of [...custom, ...library]) {
    const v = book.versions.at(-1)
    if (v)
      add(
        v.title,
        'Playbook · ' + v.kind,
        NotebookTabs,
        () => openItem({ kind: 'playbooks', id: book.id }),
        ['playbooks', v.status, v.summary, v.body, ...v.steps],
        v.summary || v.body,
      )
  }
  for (const file of brand.assets)
    add(
      file.name,
      'File',
      file.type.startsWith('video/') ? Film : file.type.startsWith('image/') ? Images : FileText,
      () => openItem({ kind: 'files', id: file.id }),
      [
        'files assets',
        file.type,
        file.type.startsWith('image/')
          ? 'images photos'
          : file.type.startsWith('video/')
            ? 'videos movies'
            : file.type.startsWith('font/')
              ? 'fonts'
              : 'documents',
        assetDetails(file),
      ],
      assetDetails(file),
      file.type.startsWith('image/') ? assetPath(brand.id) + '/' + encodeURIComponent(file.id) : undefined,
    )
  reviews.filter((r) => r.status !== 'waiting').forEach(reviewItem)
  return items
}

type Item = {
  snippet?: string
  thumbnail?: string
  label: string
  detail: string
  icon: DaocoIcon
  action: () => void
  text: string
}
export default function Find({ p, menu, close }: { p: NavigationProps; menu: Menu; close: () => void }) {
  const [q, query] = useState('')
  const [index, choose] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const items = useMemo(() => buildItems(p, menu), [p, menu])
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return items.slice(0, 40)
    const terms = needle.split(/\s+/)
    const fileQuery =
      /^(files?|assets?|videos?|images?|photos?|documents?|fonts?|mp4|png|pdf|webm|jpe?g)( |$)/.test(needle)
    const openReviews = /^(?:open|pending) reviews?$/.test(terms.join(' '))
    return items
      .flatMap((item) => {
        if (openReviews && item.detail !== 'Review · Open') return []
        if (!terms.every((word) => item.text.includes(word))) return []
        if (fileQuery && item.detail === 'File') return [{ item, score: -1 }]
        const name = item.label.toLowerCase()
        const score =
          name === needle
            ? 0
            : name.startsWith(needle)
              ? 1
              : name.includes(needle)
                ? 2
                : terms.every((word) => name.includes(word))
                  ? 3
                  : item.detail.toLowerCase().includes(needle)
                    ? 4
                    : 5
        return [{ item, score }]
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, 40)
      .map((hit) => hit.item)
  }, [items, q])
  function run(item: Item) {
    close()
    item.action()
  }
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index, q])
  return (
    <QuickDialog
      className="jump-box"
      label="Find in brand"
      brand={p.brand.name}
      closeLabel="Close search"
      close={close}
    >
      <div>
        <div className="jump-field">
          <Search size={18} />
          <input
            type="text"
            enterKeyHint="search"
            placeholder={'Search all of ' + p.brand.name + '…'}
            aria-label="Search this brand"
            role="combobox"
            aria-controls="jump-list"
            aria-expanded="true"
            aria-activedescendant={visible.length ? 'choice-' + index : undefined}
            value={q}
            onChange={(e) => {
              query(e.target.value)
              choose(0)
            }}
            onKeyDown={(e) => {
              const n = visible.length
              if (e.key === 'Enter' && visible[index]) {
                e.preventDefault()
                run(visible[index])
              }
              if (n && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                choose((index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n)
              }
            }}
          />
        </div>
        <div ref={list} role="listbox" id="jump-list" aria-label="Search results">
          {visible.map(({ label, detail, snippet, thumbnail, icon: Icon }, i) => (
            <button
              id={'choice-' + i}
              key={i}
              role="option"
              tabIndex={-1}
              aria-selected={i === index}
              onMouseMove={() => choose(i)}
              onClick={() => run(visible[i])}
            >
              <span className="jump-icon">
                {thumbnail ? <img alt="" src={thumbnail} loading="lazy" /> : <Icon size={16} />}
              </span>
              <span className="jump-copy">
                <span>{label}</span>
                {snippet && (
                  <span className="jump-snippet" aria-hidden="true">
                    {snippet}
                  </span>
                )}
              </span>
              <small>{detail}</small>
            </button>
          ))}
          {!visible.length && <p>No results in this brand.</p>}
        </div>
      </div>
    </QuickDialog>
  )
}
