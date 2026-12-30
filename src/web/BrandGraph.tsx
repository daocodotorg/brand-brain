import { bookSections, sectionName } from '../domain/book'
import { tagsOf, titleParts } from './recordTags'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import {
  FileText,
  Fingerprint,
  Hash,
  LibraryBig,
  Lightbulb,
  Link2,
  ListChecks,
  FolderOpen,
  Scan,
  Minus,
  Plus,
  Target,
  type DaocoIcon,
} from './Icons'
import type { Revision } from '../domain/knowledge'
import type { Brand, Entry } from '../domain/types'
import { BrandMark } from './BrandMark'
import { useDocuments } from './Documents'
import type { PageProps } from './shared'
import type { Identity } from './visual'
import './BrandGraph.css'

type Section = Entry['section']
export type GraphRecord = { entry: Entry; revision: Revision }

const icons: Partial<Record<Section, DaocoIcon>> = {
  profile: Fingerprint,
  guidelines: ListChecks,
  goals: Target,
  library: LibraryBig,
  learnings: Lightbulb,
}
const toneClass = (id: Section) => (id.startsWith('custom:') ? 'bw-custom' : 'bw-' + id)
// ---------- the web, built only from what the records say ----------

interface Hub {
  id: string
  kind: 'tag' | 'document' | 'source'
  name: string
  detail?: string
  members: string[]
}
interface Node {
  id: string
  kind: 'brand' | 'section' | 'record' | Hub['kind']
  label: string
  name: string
  section?: Section
  size: number
}
interface Link {
  from: string
  to: string
  kind: 'section' | 'shared' | 'mention'
}
interface Web {
  nodes: Node[]
  links: Link[]
  hubs: Hub[]
  near: Map<string, Set<string>>
  hiddenRecords: number
  hiddenHubs: number
}

const MAX_RECORDS = 120
const MAX_SHARED_HUBS = 14
const BRAND = 'brand'
const recordId = (id: string) => 'record:' + id
const sectionId = (id: string) => 'section:' + id
const hubKinds = { tag: 'Tag', document: 'Document', source: 'Source' }
const hubIcons = { tag: Hash, document: FileText, source: Link2 }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function sourceName(source: string) {
  try {
    const url = new URL(source)
    if (/^https?:$/.test(url.protocol))
      return url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, '')
  } catch {
    // Most sources are names, not addresses.
  }
  const line = source.split('\n')[0]
  return /\/[^/]+\.\w{1,5}$/.test(line) ? line.split('/').at(-1)! : line
}

function findHubs(records: GraphRecord[]) {
  const groups = new Map<string, Hub>()
  const add = (kind: Hub['kind'], value: string, name: string, record: string, detail?: string) => {
    const id = kind + ':' + value.trim().toLowerCase()
    const hub = groups.get(id) ?? { id, kind, name, detail, members: [] }
    if (!hub.members.includes(record)) hub.members.push(record)
    groups.set(id, hub)
  }
  for (const { entry, revision } of records) {
    const parts = titleParts(revision.title)
    if (parts) add('document', parts.document, parts.document, entry.id)
    if (revision.source?.trim())
      add('source', revision.source, sourceName(revision.source.trim()), entry.id, revision.source.trim())
    for (const tag of tagsOf(revision)) add('tag', tag, '#' + tag, entry.id, tag)
  }
  const seen = new Set<string>()
  return [...groups.values()]
    .filter((hub) => {
      // A tag is an explicit way to open the Book, including on a single record.
      if (hub.kind === 'tag') return true
      // Documents and sources are inferred connections. Skip near-universal
      // sources and draw only one link group for a document and its source.
      if (hub.members.length < 2 || (records.length > 6 && hub.members.length > records.length * 0.8))
        return false
      const key = hub.members.join()
      return !seen.has(key) && seen.add(key)
    })
    .sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id))
}

const wordy = /[\p{L}\p{N}]/u
function mentions(body: string, title: string) {
  for (let at = body.indexOf(title); at >= 0; at = body.indexOf(title, at + 1))
    if (!wordy.test(body[at - 1] ?? '') && !wordy.test(body[at + title.length] ?? '')) return true
  return false
}

/** Take turns between sections, so a large library cannot push everything else out. */
function pickRecords(records: GraphRecord[], sections: Section[]) {
  if (records.length <= MAX_RECORDS) return records
  const queues = sections.map((s) =>
    records
      .filter((r) => r.revision.section === s)
      .sort((a, b) => b.revision.recordedAt.localeCompare(a.revision.recordedAt)),
  )
  const picked: GraphRecord[] = []
  for (let i = 0; picked.length < MAX_RECORDS; i++)
    for (const queue of queues) if (queue[i] && picked.length < MAX_RECORDS) picked.push(queue[i])
  return picked
}

function buildWeb(records: GraphRecord[], sections: Section[]): Web {
  const shown = pickRecords(records, sections)
  const visible = new Set(shown.map((r) => r.entry.id))
  const allHubs = findHubs(records)
  const tags = allHubs.filter((h) => h.kind === 'tag' && h.members.some((id) => visible.has(id)))
  const shared = allHubs
    .filter((h) => h.kind !== 'tag' && h.members.filter((id) => visible.has(id)).length >= 2)
    .slice(0, MAX_SHARED_HUBS)
  const hubs = [...tags, ...shared]
  const links: Link[] = sections.map((s) => ({ from: BRAND, to: sectionId(s), kind: 'section' }))
  for (const { entry, revision } of shown)
    links.push({ from: sectionId(revision.section), to: recordId(entry.id), kind: 'section' })
  for (const hub of hubs)
    for (const id of hub.members)
      if (visible.has(id)) links.push({ from: hub.id, to: recordId(id), kind: 'shared' })

  // One-word titles such as "Audience" are ordinary words, so they only count as [[Audience]].
  const bodies = shown.map((r) => r.revision.body.toLowerCase())
  for (const target of shown) {
    const title = target.revision.title.trim().toLowerCase()
    const phrase = title.length >= 8 && /\s/.test(title)
    shown.forEach((from, i) => {
      if (from.entry.id === target.entry.id) return
      if (bodies[i].includes('[[' + title + ']]') || (phrase && mentions(bodies[i], title)))
        links.push({ from: recordId(from.entry.id), to: recordId(target.entry.id), kind: 'mention' })
    })
  }

  const near = new Map<string, Set<string>>()
  const join = (a: string, b: string) => near.set(a, (near.get(a) ?? new Set<string>()).add(b))
  for (const { from, to } of links) {
    join(from, to)
    join(to, from)
  }
  const nodes: Node[] = [
    { id: BRAND, kind: 'brand', label: '', name: '', size: 52 },
    ...sections.map<Node>((s) => ({
      id: sectionId(s),
      kind: 'section',
      label: sectionName(s),
      name: sectionName(s),
      section: s,
      size: 34,
    })),
    ...hubs.map<Node>((hub) => ({ id: hub.id, kind: hub.kind, label: hub.name, name: hub.name, size: 20 })),
    ...shown.map<Node>(({ entry, revision }) => ({
      id: recordId(entry.id),
      kind: 'record',
      label: titleParts(revision.title)?.part || revision.title,
      name: revision.title,
      section: revision.section,
      size: Math.min(17, 10 + 1.5 * (near.get(recordId(entry.id))!.size - 1)),
    })),
  ]
  return {
    nodes,
    links,
    hubs,
    near,
    hiddenRecords: records.length - shown.length,
    hiddenHubs: allHubs.length - hubs.length,
  }
}

// ---------- layout ----------

interface Point {
  x: number
  y: number
}
type Points = Map<string, Point>
interface Size {
  w: number
  h: number
}

// Both passes compare every pair of nodes. Bound the work on heavily tagged books.
const layoutSteps = (count: number, normal: number) =>
  Math.max(1, Math.round(normal * Math.min(1, (160 / count) ** 2)))

/** A small force layout. It has no randomness, so the same brain always draws the same web. */
function arrange({ nodes, links }: Web, sections: Section[]): Points {
  const at = nodes.map(() => ({ x: 0, y: 0, vx: 0, vy: 0 }))
  const index = new Map(nodes.map((n, i) => [n.id, i]))
  const total = nodes.filter((n) => n.kind === 'record').length
  let turn = -Math.PI / 2
  for (const s of sections) {
    const members = nodes.flatMap((n, i) => (n.kind === 'record' && n.section === s ? [i] : []))
    const share = ((members.length + 3) / (total + 3 * sections.length)) * Math.PI * 2
    const angle = turn + share / 2
    turn += share
    const hub = at[index.get(sectionId(s))!]
    hub.x = Math.cos(angle) * 150
    hub.y = Math.sin(angle) * 150
    members.forEach((member, i) => {
      const reach = 40 + 14 * Math.sqrt(i)
      at[member].x = hub.x * 1.4 + Math.cos(i * 2.39996) * reach
      at[member].y = hub.y * 1.4 + Math.sin(i * 2.39996) * reach
    })
  }
  nodes.forEach((n, i) => {
    if (n.kind === 'brand' || n.kind === 'section' || n.kind === 'record') return
    const members = links.filter((l) => l.from === n.id).map((l) => at[index.get(l.to)!])
    at[i].x = members.reduce((sum, m) => sum + m.x, 0) / members.length + Math.cos(i) * 12
    at[i].y = members.reduce((sum, m) => sum + m.y, 0) / members.length + Math.sin(i) * 12
  })

  const charge = nodes.map((n) => (n.kind === 'brand' ? 3 : n.kind === 'section' ? 2.4 : 1))
  const springs = links.map((l) => {
    const [a, b] = [index.get(l.from)!, index.get(l.to)!]
    if (l.from === BRAND) return { a, b, rest: 120, pull: 0.12 }
    return l.kind === 'section' ? { a, b, rest: 62, pull: 0.14 } : { a, b, rest: 80, pull: 0.025 }
  })
  const steps = layoutSteps(nodes.length, 280)
  for (let step = 0; step < steps; step++) {
    const heat = 1 - step / steps
    for (let i = 0; i < at.length; i++)
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[j].x - at[i].x || 0.1
        const dy = at[j].y - at[i].y || 0.1
        const d2 = Math.max(100, dx * dx + dy * dy)
        const push = (520 * charge[i] * charge[j]) / d2 / Math.sqrt(d2)
        at[i].vx -= (dx * push) / charge[i]
        at[i].vy -= (dy * push) / charge[i]
        at[j].vx += (dx * push) / charge[j]
        at[j].vy += (dy * push) / charge[j]
      }
    for (const { a, b, rest, pull } of springs) {
      const dx = at[b].x - at[a].x
      const dy = at[b].y - at[a].y
      const d = Math.hypot(dx, dy) || 1
      const force = ((d - rest) / d) * pull
      const lean = charge[b] / (charge[a] + charge[b])
      at[a].vx += dx * force * lean
      at[a].vy += dy * force * lean
      at[b].vx -= dx * force * (1 - lean)
      at[b].vy -= dy * force * (1 - lean)
    }
    at.forEach((p, i) => {
      if (i === 0) return
      p.vx = (p.vx - p.x * 0.004) * 0.6
      p.vy = (p.vy - p.y * 0.004) * 0.6
      p.x += Math.max(-20, Math.min(20, p.vx)) * heat
      p.y += Math.max(-20, Math.min(20, p.vy)) * heat
    })
    at[0].vx = at[0].vy = 0
  }
  return new Map(nodes.map((n, i) => [n.id, { x: at[i].x, y: at[i].y }]))
}

/** Stretch the web to fill the space available, then nudge apart anything that would overlap. */
function fit(nodes: Node[], world: Points, { w, h }: Size): Points {
  const raw = [...world.values()]
  const [x0, x1] = [Math.min(...raw.map((p) => p.x)), Math.max(...raw.map((p) => p.x))]
  const [y0, y1] = [Math.min(...raw.map((p) => p.y)), Math.max(...raw.map((p) => p.y))]
  // On a wide canvas, leave room for a full label under the outermost records.
  const side = w > 600 ? 80 : 40
  const box = { left: side, right: w - side, top: 32, bottom: h - (w < 450 ? 99 : 68) }
  const points = nodes.map((n) => {
    const p = world.get(n.id)!
    return {
      x: box.left + ((p.x - x0) / (x1 - x0 || 1)) * (box.right - box.left),
      y: box.top + ((p.y - y0) / (y1 - y0 || 1)) * (box.bottom - box.top),
    }
  })
  const steps = layoutSteps(nodes.length, 60)
  for (let step = 0; step < steps; step++)
    for (let i = 0; i < points.length; i++)
      for (let j = i + 1; j < points.length; j++) {
        const [a, b] = [points[i], points[j]]
        const gap = (nodes[i].size + nodes[j].size) / 2 + 13
        const dx = b.x - a.x || 0.1
        const dy = b.y - a.y || 0.1
        const d = Math.hypot(dx, dy)
        if (d >= gap) continue
        const move = (gap - d) / d / 2
        a.x -= dx * move
        a.y -= dy * move
        b.x += dx * move
        b.y += dy * move
        for (const p of [a, b]) {
          p.x = Math.max(box.left, Math.min(box.right, p.x))
          p.y = Math.max(box.top, Math.min(box.bottom, p.y))
        }
      }
  return new Map(nodes.map((n, i) => [n.id, points[i]]))
}

// ---------- labels ----------

type Side = 'below' | 'above' | 'right' | 'left'
type Box = [left: number, top: number, right: number, bottom: number]
const LINE = 17
const overlap = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

function labelBox(node: Node, p: Point, side: Side): Box {
  const width =
    node.kind === 'section' ? node.label.length * 7.4 + 8 : Math.min(144, node.label.length * 6.5 + 8)
  const r = node.size / 2 + 3
  if (side === 'below') return [p.x - width / 2, p.y + r, p.x + width / 2, p.y + r + LINE]
  if (side === 'above') return [p.x - width / 2, p.y - r - LINE, p.x + width / 2, p.y - r]
  if (side === 'right') return [p.x + r, p.y - LINE / 2, p.x + r + width, p.y + LINE / 2]
  return [p.x - r - width, p.y - LINE / 2, p.x - r, p.y + LINE / 2]
}

/** Show each label only where there is room for it. Zooming in makes room for more. */
function placeLabels(nodes: Node[], points: Points, size: Size, keep?: Map<string, Side>) {
  const placed = new Map<string, Side>()
  const taken = nodes.map((n): [string, Box] => {
    const p = points.get(n.id)!
    const r = n.size / 2 + 1
    return [n.id, [p.x - r, p.y - r, p.x + r, p.y + r]]
  })
  // The zoom controls sit in the corner.
  taken.push(['', [size.w - 182, size.h - 62, size.w, size.h]])
  for (const n of nodes) {
    const side = keep?.get(n.id)
    if (!side) continue
    placed.set(n.id, side)
    taken.push([n.id, labelBox(n, points.get(n.id)!, side)])
  }
  for (const n of nodes) {
    if (!n.label || placed.has(n.id)) continue
    for (const side of ['below', 'above', 'right', 'left'] as const) {
      const box = labelBox(n, points.get(n.id)!, side)
      if (box[0] < 4 || box[1] < 4 || box[2] > size.w - 4 || box[3] > size.h - 4) continue
      if (taken.some(([id, other]) => id !== n.id && overlap(box, other))) continue
      placed.set(n.id, side)
      taken.push([n.id, box])
      break
    }
    // Section names orient everything else, so they stay even in a tight space.
    if (n.kind === 'section' && !placed.has(n.id)) {
      placed.set(n.id, 'below')
      taken.push([n.id, labelBox(n, points.get(n.id)!, 'below')])
    }
  }
  return placed
}

// ---------- view ----------

interface View extends Point {
  k: number
}
const HOME: View = { k: 1, x: 0, y: 0 }
/** Some of the web always stays in sight. */
const hold = ({ k, x, y }: View, { w, h }: Size): View => ({
  k,
  x: Math.min(w * 0.4, Math.max(w * (0.6 - k), x)),
  y: Math.min(h * 0.4, Math.max(h * (0.6 - k), y)),
})
function zoom(
  view: View,
  by: number,
  size: Size,
  at: Point = { x: size.w / 2, y: size.h / 2 },
  to = at,
): View {
  const k = Math.min(4, Math.max(1, view.k * by))
  if (k === 1) return HOME
  const ratio = k / view.k
  return hold({ k, x: to.x - (at.x - view.x) * ratio, y: to.y - (at.y - view.y) * ratio }, size)
}

export function BrandGraph({
  brand,
  identity,
  records,
  write,
  openRecord,
  openBrain,
}: {
  brand: Brand
  identity: Identity
  records: GraphRecord[]
  write: boolean
  openRecord: (id: string) => void
  openBrain: PageProps['openItem']
}) {
  const uid = useId()
  const { hasTabs } = useDocuments()
  const canvas = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const touches = useRef(new Map<number, Point>())
  const drag = useRef<{ pointer: number; id?: string; from: Point; last: Point; moved: boolean } | undefined>(
    undefined,
  )
  const dragged = useRef(false)

  const [size, setSize] = useState<Size>({ w: 720, h: 560 })
  const [view, setView] = useState(HOME)
  const [offsets, setOffsets] = useState<Record<string, Point>>({})
  const [chosen, setChosen] = useState<string>()
  const [hover, setHover] = useState<string>()
  const [focused, setFocused] = useState<string>()
  const [grabbing, setGrabbing] = useState(false)

  // The page refreshes every few seconds. Only a real change should redraw the web.
  const signature = records.map((r) => r.entry.id + '@' + r.revision.version).join()
  const sectionSignature = JSON.stringify(brand.settings.book?.sections)
  const sections = useMemo(() => bookSections(brand.settings), [brand.id, sectionSignature])
  const web = useMemo(() => buildWeb(records, sections), [brand.id, signature, sections])
  const world = useMemo(() => arrange(web, sections), [web, sections])
  const base = useMemo(() => fit(web.nodes, world, size), [web, world, size])

  useLayoutEffect(() => {
    const el = canvas.current!
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      if (!next.w || !next.h) return
      setSize((old) => (old.w === next.w && old.h === next.h ? old : next))
      setView((old) => (old.k === 1 ? HOME : hold(old, next)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Trackpads send Ctrl + wheel or a WebKit gesture with a cumulative scale.
  useEffect(() => {
    const el = canvas.current!
    let gesture: { at: Point; scale: number } | undefined
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      if (gesture || touches.current.size > 1) return
      const box = el.getBoundingClientRect()
      const by = Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.008)
      setView((old) => zoom(old, by, size, { x: e.clientX - box.left, y: e.clientY - box.top }))
    }
    const onGesture = (event: Event) => {
      event.preventDefault()
      if (event.type === 'gestureend') {
        gesture = undefined
        return
      }
      // Touchscreen Safari can also supply pointer events for the same pinch.
      if (touches.current.size) return
      const { clientX, clientY, scale } = event as Event & { clientX: number; clientY: number; scale: number }
      if (event.type === 'gesturestart') {
        const box = el.getBoundingClientRect()
        const at = { x: clientX - box.left, y: clientY - box.top }
        gesture = {
          at:
            at.x >= 0 && at.x <= box.width && at.y >= 0 && at.y <= box.height
              ? at
              : { x: size.w / 2, y: size.h / 2 },
          scale: scale || 1,
        }
        return
      }
      if (!gesture || !Number.isFinite(scale) || scale <= 0) return
      const { at, scale: previous } = gesture
      gesture.scale = scale
      setView((old) => zoom(old, scale / previous, size, at))
    }
    const events = ['gesturestart', 'gesturechange', 'gestureend']
    el.addEventListener('wheel', wheel, { passive: false })
    for (const name of events) el.addEventListener(name, onGesture, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      for (const name of events) el.removeEventListener(name, onGesture)
    }
  }, [size])

  const points = useMemo(() => {
    const result: Points = new Map()
    for (const [id, p] of base) {
      const by = offsets[id] ?? { x: 0, y: 0 }
      result.set(id, {
        x: (p.x + by.x * size.w) * view.k + view.x,
        y: (p.y + by.y * size.h) * view.k + view.y,
      })
    }
    return result
  }, [base, offsets, view, size])

  const selected = chosen && web.near.has(chosen) ? chosen : undefined
  const pointed = hover ?? focused
  const active = pointed && web.near.has(pointed) ? pointed : undefined
  const lit = useMemo(
    () => (active && active !== BRAND ? new Set([active, ...(web.near.get(active) ?? [])]) : undefined),
    [active, web],
  )
  const resting = useMemo(() => placeLabels(web.nodes, points, size), [web, points, size])
  const labels = useMemo(() => {
    if (!lit) return resting
    const first = web.nodes.filter((n) => lit.has(n.id))
    const labels = new Map([...resting, ...placeLabels(first, points, size, resting)])
    if (active && !labels.has(active)) labels.set(active, 'below')
    return labels
  }, [lit, active, resting, web, points, size])

  function choose(id?: string) {
    setHover(undefined)
    setChosen(id === BRAND ? undefined : id)
    if (!id) return
    if (id === BRAND) return openBrain({ kind: 'book' })
    if (id.startsWith('record:')) return openRecord(id.slice(7))
    const section = sections.find((s) => sectionId(s) === id)
    if (section) return openBrain({ kind: 'book', section })
    const hub = web.hubs.find((h) => h.id === id)
    if (!hub) return
    openBrain({ kind: 'book', filters: { [hub.kind]: hub.detail || hub.name } })
  }

  function pointerDown(e: PointerEvent) {
    if (e.button !== 0) return
    const from = { x: e.clientX, y: e.clientY }
    if (touches.current.size) {
      if (e.pointerType !== 'touch') return
      touches.current.set(e.pointerId, from)
      drag.current = undefined
      dragged.current = true
      setHover(undefined)
      setGrabbing(true)
      return
    }
    dragged.current = false
    if ((e.target as Element).closest('.bw-zoom')) return
    if (e.pointerType === 'touch') touches.current.set(e.pointerId, from)
    // A finger always moves the view, so a stray touch cannot rearrange the web.
    const id =
      e.pointerType === 'touch'
        ? undefined
        : (e.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node
    drag.current = { pointer: e.pointerId, id, from, last: from, moved: false }
  }
  function pointerMove(e: PointerEvent) {
    const fingers = touches.current
    const previous = fingers.get(e.pointerId)
    if (previous) {
      const next = { x: e.clientX, y: e.clientY }
      fingers.set(e.pointerId, next)
      if (fingers.size > 1) {
        if (fingers.size > 2) return
        const [a, b] = fingers.values()
        const other = a === next ? b : a
        const box = canvas.current!.getBoundingClientRect()
        const midpoint = (p: Point) => ({
          x: (p.x + other.x) / 2 - box.left,
          y: (p.y + other.y) / 2 - box.top,
        })
        const span = (p: Point) => Math.max(4, Math.hypot(p.x - other.x, p.y - other.y))
        const by = span(next) / span(previous)
        const at = midpoint(previous)
        const to = midpoint(next)
        setView((old) => zoom(old, by, size, at, to))
        return
      }
    }
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.from.x, e.clientY - d.from.y) < 5) return
      d.moved = dragged.current = true
      setGrabbing(true)
      // Touch pointers already have implicit capture on their original target.
      if (!previous) canvas.current!.setPointerCapture(e.pointerId)
    }
    const dx = e.clientX - d.last.x
    const dy = e.clientY - d.last.y
    d.last = { x: e.clientX, y: e.clientY }
    if (!d.id) {
      setView((old) => hold({ ...old, x: old.x + dx, y: old.y + dy }, size))
      return
    }
    // A section carries its records with it.
    const moving = [d.id]
    if (d.id.startsWith('section:')) moving.push(...[...web.near.get(d.id)!].filter((id) => id !== BRAND))
    setOffsets((old) => {
      const next = { ...old }
      for (const id of moving) {
        const by = old[id] ?? { x: 0, y: 0 }
        next[id] = { x: by.x + dx / view.k / size.w, y: by.y + dy / view.k / size.h }
      }
      return next
    })
  }
  function pointerEnd(e: PointerEvent) {
    const fingers = touches.current
    if (!fingers.delete(e.pointerId) && drag.current?.pointer !== e.pointerId) return
    if (fingers.size > 1) return
    if (fingers.size === 1) {
      // Continue panning with the remaining finger, without selecting a node on release.
      const [[pointer, from]] = fingers
      drag.current = { pointer, from, last: from, moved: true }
      return
    }
    drag.current = undefined
    setGrabbing(false)
  }

  function keyDown(e: KeyboardEvent, id: string) {
    if (e.key === 'Escape' && selected) {
      e.preventDefault()
      choose(undefined)
      return
    }
    const way = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key]
    if (!way || e.metaKey || e.ctrlKey || e.altKey) return
    e.preventDefault()
    const here = points.get(id)!
    let best: { id: string; cost: number } | undefined
    for (const [other, p] of points) {
      const ahead = (p.x - here.x) * way[0] + (p.y - here.y) * way[1]
      const aside = Math.abs((p.x - here.x) * way[1]) + Math.abs((p.y - here.y) * way[0])
      if (other === id || ahead < 1) continue
      const cost = ahead + aside * 2
      if (!best || cost < best.cost) best = { id: other, cost }
    }
    if (!best) return
    const p = points.get(best.id)!
    if (p.x < 24 || p.y < 24 || p.x > size.w - 24 || p.y > size.h - 24)
      setView((old) => hold({ ...old, x: old.x + size.w / 2 - p.x, y: old.y + size.h / 2 - p.y }, size))
    buttons.current.get(best.id)?.focus({ preventScroll: true })
  }

  const tabStop = [focused, selected].find((id) => id && points.has(id)) ?? BRAND
  const moved = view !== HOME || Object.keys(offsets).length > 0
  const connections = (id: string) => web.near.get(id)?.size ?? 0

  const describe = (n: Node) => {
    if (n.kind === 'brand') return 'Open brand book'
    const count = records.filter((r) => r.revision.section === n.section).length
    if (n.kind === 'section') return `${n.name}, section, ${plural(count, 'record')}`
    if (n.kind === 'record')
      return `${n.name}, ${sectionName(n.section!)} record, ${plural(connections(n.id), 'connection')}`
    const members = web.hubs.find((h) => h.id === n.id)!.members.length
    return `${n.name}, ${hubKinds[n.kind].toLowerCase()}, ${plural(members, 'record')}`
  }

  return (
    <section className="bw" aria-labelledby={uid}>
      <header className={hasTabs ? 'bw-head sr' : 'bw-head'}>
        <div className="bw-title">
          <h1 id={uid}>Explore</h1>
          <span title={web.hiddenHubs ? 'Showing the most shared connections' : undefined}>
            {web.hiddenRecords > 0 && records.length - web.hiddenRecords + ' of '}
            {plural(records.length, 'record')}
          </span>
        </div>
        <div className="bw-tools">
          {write && !hasTabs && (
            <button
              type="button"
              className="btn primary"
              aria-label="Add record"
              onClick={() => openRecord('new:profile')}
            >
              <Plus size={16} aria-hidden="true" />
              <span>
                Add<span className="bw-long"> record</span>
              </span>
            </button>
          )}
        </div>
      </header>
      <div className="bw-body">
        <div
          ref={canvas}
          className={'bw-canvas' + (grabbing ? ' bw-grabbing' : '') + (view.k > 1 ? ' bw-zoomed' : '')}
          role="group"
          aria-label="Explore brand records. Pinch to zoom or drag to pan. Use the arrow keys to move between items and Enter to open."
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerEnd}
          onPointerCancel={pointerEnd}
          onLostPointerCapture={pointerEnd}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'touch' && !drag.current?.moved) drag.current = undefined
          }}
          onClickCapture={(e) => {
            // Ignore clicks synthesized for either finger until the next press.
            if (dragged.current && e.detail) e.stopPropagation()
          }}
          onClick={(e) => {
            if (!(e.target as Element).closest('button')) choose(undefined)
          }}
        >
          <svg width={size.w} height={size.h} aria-hidden="true">
            {web.links.map((l) => {
              const [a, b] = [points.get(l.from)!, points.get(l.to)!]
              const bend = l.kind === 'section' ? 0.05 : 0.12
              const on = active && lit && (l.from === active || l.to === active)
              const tone = web.nodes.find((n) => n.id === (l.kind === 'section' ? l.to : l.from))?.section
              return (
                <path
                  key={l.kind + l.from + '>' + l.to}
                  className={`bw-link bw-link-${l.kind}${tone ? ' ' + toneClass(tone) : ''}${on ? ' bw-on' : lit ? ' bw-dim' : ''}`}
                  d={`M${a.x} ${a.y}Q${(a.x + b.x) / 2 - (b.y - a.y) * bend} ${(a.y + b.y) / 2 + (b.x - a.x) * bend} ${b.x} ${b.y}`}
                />
              )
            })}
          </svg>
          {web.nodes.map((n) => {
            const p = points.get(n.id)!
            const side = labels.get(n.id)
            const Icon =
              n.kind === 'section'
                ? (icons[n.section!] ?? FolderOpen)
                : n.kind === 'record' || n.kind === 'brand'
                  ? undefined
                  : hubIcons[n.kind]
            const empty = n.kind === 'section' && connections(n.id) === 1
            return (
              <button
                key={n.id}
                ref={(el) => {
                  if (el) buttons.current.set(n.id, el)
                  else buttons.current.delete(n.id)
                }}
                type="button"
                data-node={n.id}
                className={[
                  'bw-node bw-node-' + n.kind,
                  n.section && toneClass(n.section),
                  empty && 'bw-vacant',
                  lit && !lit.has(n.id) && 'bw-dim',
                  n.id === active && 'bw-active',
                  n.id === selected && 'bw-selected',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ transform: `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)` }}
                tabIndex={n.id === tabStop ? 0 : -1}
                aria-label={describe(n)}
                aria-pressed={n.id === (selected ?? BRAND)}
                title={side && n.label.length < 20 ? undefined : n.name || brand.name}
                onClick={() => choose(n.id)}
                onKeyDown={(e) => keyDown(e, n.id)}
                onPointerEnter={(e) => e.pointerType !== 'touch' && !drag.current && setHover(n.id)}
                onPointerLeave={() => setHover(undefined)}
                onFocus={(e) => setFocused(e.currentTarget.matches(':focus-visible') ? n.id : undefined)}
                onBlur={() => setFocused(undefined)}
              >
                <span className="bw-dot" style={{ width: n.size, height: n.size }}>
                  {n.kind === 'brand' ? (
                    <BrandMark brandId={brand.id} name={brand.name} identity={identity} className="bw-mark" />
                  ) : (
                    Icon && <Icon size={n.kind === 'section' ? 17 : 11} aria-hidden="true" />
                  )}
                </span>
                {side && (
                  <span
                    className={'bw-label bw-' + side}
                    style={{ '--r': n.size / 2 + 3 + 'px' } as CSSProperties}
                  >
                    {n.label}
                  </span>
                )}
              </button>
            )
          })}
          <div className="bw-zoom" role="group" aria-label="Zoom">
            {moved && (
              <button
                type="button"
                aria-label="Reset map"
                title="Reset"
                onClick={() => {
                  setView(HOME)
                  setOffsets({})
                }}
              >
                <Scan size={16} />
              </button>
            )}
            <button
              type="button"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={view.k <= 1}
              onClick={() => setView((old) => zoom(old, 1 / 1.4, size))}
            >
              <Minus size={16} />
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={view.k >= 4}
              onClick={() => setView((old) => zoom(old, 1.4, size))}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
