import { check, str, type Context, type Entry, type Args } from './types.js'

export const builtInSections = ['profile', 'guidelines', 'goals', 'library', 'learnings'] as const
export type Section = (typeof builtInSections)[number] | `custom:${string}`
const names = {
  profile: 'Profile',
  guidelines: 'Guidelines',
  goals: 'Goals',
  library: 'References',
  learnings: 'Learnings',
}
export function sectionName(id: string) {
  if (id.startsWith('custom:')) return id.slice(7)
  return Object.hasOwn(names, id) ? names[id as keyof typeof names] : id
}

type Settings = { [key: string]: unknown; book?: { sections?: string[]; tags?: string[] } }
export function bookSections(settings: Settings): Section[] {
  return [...builtInSections, ...(settings.book?.sections ?? []).map((name) => `custom:${name}` as const)]
}
export const tagName = (value: string) => value.trim().replace(/^#/, '').trim()
/** Older records had one extra label. Keep it searchable without rewriting their history. */
export function tagsOf(record: { tags?: string[]; category?: string }): string[] {
  const names = new Map<string, string>()
  for (const raw of [...(record.tags ?? []), record.category ?? '']) {
    const name = tagName(raw).normalize('NFC')
    const key = name.toLowerCase()
    if (name && !names.has(key)) names.set(key, name)
  }
  return [...names.values()]
}
export function labelName(value: unknown, kind: 'section' | 'tag') {
  const raw = str(value, kind, 61)
  const name = (kind === 'tag' ? tagName(raw) : raw).normalize('NFC')
  check(
    name.length &&
      name.length <= 60 &&
      !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(name) &&
      (kind === 'section' || !/[,#]/.test(name)),
    kind === 'section'
      ? 'Use a section name up to 60 characters on one line.'
      : 'Use a single tag up to 60 characters without commas or #.',
  )
  return name
}
export function checkLabels(settings: Settings) {
  for (const kind of ['section', 'tag'] as const) {
    const existing = new Set(
      kind === 'section' ? [...Object.values(names), 'Library'].map((n) => n.toLowerCase()) : [],
    )
    for (const name of settings.book?.[kind === 'section' ? 'sections' : 'tags'] ?? []) {
      check(
        labelName(name, kind) === name && !existing.has(name.toLowerCase()),
        'Invalid or duplicate ' + kind,
      )
      existing.add(name.toLowerCase())
    }
  }
}
export function createLabel({ brand, actor, event }: Context, { kind, name: input }: Args) {
  check(actor.kind === 'person' && actor.role !== 'viewer', 'You need edit access to organize the book.', 403)
  check(kind === 'tag' || kind === 'section', 'Choose a section or tag.')
  const name = labelName(input, kind)
  const key = kind === 'section' ? 'sections' : 'tags'
  const book: NonNullable<Settings['book']> = brand.settings.book ?? {}
  const labels = book[key] ?? []
  const existing =
    kind === 'section'
      ? [...bookSections(brand.settings).map(sectionName), 'Library']
      : [...labels, ...brand.entries.flatMap((e: Entry) => tagsOf(e))]
  check(
    !existing.some((v) => v.normalize('NFC').toLowerCase() === name.toLowerCase()),
    'That ' + kind + ' already exists.',
    409,
  )
  brand.settings.book = { ...book, [key]: [...labels, name] }
  event('book.' + kind, name)
  return { name }
}

export function recordTags(records: { tags?: string[]; category?: string }[], saved: string[] = []) {
  const tagCounts = new Map<string, { name: string; count: number }>()
  for (const name of saved) tagCounts.set(name.toLowerCase(), { name, count: 0 })
  for (const entry of records) {
    for (const name of tagsOf(entry)) {
      const key = name.toLowerCase()
      const item = tagCounts.get(key) ?? { name, count: 0 }
      item.count++
      tagCounts.set(key, item)
    }
  }
  return [...tagCounts.values()].sort((a, b) => a.name.localeCompare(b.name))
}
