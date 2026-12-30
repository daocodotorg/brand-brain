import type { Actor, Brand, Entry } from '../domain/types'
import { tagsOf } from './recordTags'
export const bookKeys = ['tag', 'document', 'source'] as const
export type BookFilters = Partial<Record<(typeof bookKeys)[number], string>>
export function readBookFilters(params: URLSearchParams): BookFilters {
  const filters: BookFilters = {}
  for (const key of bookKeys) {
    const value = params.get(key)
    if (value) filters[key] = value
  }
  // Old links can carry both filters. Keep an explicit tag when present.
  const legacy = params.get('category')
  if (legacy && !filters.tag) {
    const [tag] = tagsOf({ category: legacy })
    if (tag) filters.tag = tag
  }
  return filters
}
export type Destination =
  | { kind: 'learningSetup'; query: string }
  | { kind: 'reviewChange'; query: string }
  | { kind: 'reviews'; id?: string; filters?: import('./reviewFilters').ReviewFilters }
  | { kind: 'playbooks' | 'work' | 'social'; id: string }
  | { kind: 'files' | 'ask'; id?: string }
  | { kind: 'book'; identityQuery?: string; section?: Entry['section']; filters?: BookFilters }
export interface PageProps {
  contentUsage?: import('./api').ContentUsage
  storageWarning?: 'near' | 'full'
  mediaFileLimit?: number
  supportsWorkAssignment?: boolean
  destination?: Destination
  openItem: (item: Destination) => void
  asOf?: string
  openRecord?: (id: string) => void
  activityActor?: string
  openActivity?: (actorId?: string) => void
  settingsSection?: 'account' | 'agents' | 'members' | 'data' | 'brands' | 'modules' | 'reviews'
  brand: Brand
  actor: Actor
  run: (tool: string, args?: Record<string, any>) => Promise<any>
  navigate: (page: string, section?: PageProps['settingsSection']) => void
  notify: (message: string) => void
}
