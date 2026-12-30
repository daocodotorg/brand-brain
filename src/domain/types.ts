import type { SocialSettings, SearchSettings, Stage } from './moduleSettings'
export type PostOptions = {
  allowComments?: boolean
  firstComment?: string
  link?: string
  linkTitle?: string
  linkDescription?: string
  linkImage?: string
  aiDisclosure?: boolean
  replies?: string[]
  media?: { assetId: string; alt?: string; coverId?: string }[]
}

import type { VisibilityCheck } from './visibilityChecks'
import type { SearchBaseline, SearchExperiment } from './experimentTypes'
export type Role = 'owner' | 'editor' | 'viewer'
export interface Actor {
  id: string
  name: string
  kind: 'person' | 'agent'
  role: Role
}
export interface Entry {
  /** Lock changes do not create content revisions. */
  lockVersion?: number
  scope?: Learning['scope']
  basis?: BookSource[]
  id: string
  section: import('./book').Section
  category?: string
  archiveAt?: string
  title: string
  body: string
  version: number
  source?: string
  tags?: string[]
  [key: string]: any
}
export interface Work {
  bookRefs?: BookSource[]
  autonomyVersion?: number
  publication?: import('./publication').Publication
  agentReview?: 'require' | 'skip'
  reviewReason?: string
  brief?: boolean
  /** Explicit pickup for module work, which keeps its own review and delivery rules. */
  agentQueue?: boolean
  briefTargeted?: boolean
  /** Author of a finished brief delivered directly, without a review. */
  completedAgentId?: string
  media?: {
    /** Only explicitly queued requests may be picked up without a named assignment. */
    queue?: true
    kind: 'image' | 'video'
    format: 'square' | 'portrait' | 'vertical' | 'landscape'
    referenceIds: string[]
    assetId?: string
  }
  social?: boolean
  /** Completed by an agent without a human decision. */
  reviewSkipped?: true
  search?: {
    /** Captured at task creation, never inferred for existing tasks. */
    skipAgentReview?: true
    simulated: boolean
    source?: BookSource
    visibility?: boolean
    stages?: Stage[]
    installationId?: string
    baseline?: SearchBaseline
    experiment?: SearchExperiment
  }
  id: string
  title: string
  status: string
  version: number
  [key: string]: any
}
export interface ApprovalProgress {
  stage?: number
  assigned?: boolean
  missingReviewer?: boolean
  required: number
  eligible: number
  approved: number
  voters: { id: string; name: string }[]
  canApprove: boolean
  round: number
  policyVersion: number
}
export type SocialTiming = { plannedFor?: string; reviewBy?: string }
export interface SocialScheduleChange {
  version: number
  at: string
  actor: Actor
  before: SocialTiming
  after: SocialTiming
}
export interface Review {
  bookRefs?: BookSource[]
  autonomyVersion?: number
  publication?: import('./publication').Publication
  learning?: Learning
  proposalAgentId?: string
  briefAgentId?: string
  searchStages?: Stage[]
  social?: SocialTiming & {
    installationId?: string
    platform: 'linkedin' | 'threads'
    source?: BookSource
    account?: string
    scheduleVersion?: number
    scheduleHistory?: SocialScheduleChange[]
    options?: PostOptions
    stages?: Stage[]
  }
  comments?: { body: string; at: string; actor: Actor; version: number }[]
  approvalRound?: number
  approvalProgress?: ApprovalProgress
  id: string
  title: string
  status: string
  version: number
  [key: string]: any
}
export type ModuleKey = 'social' | 'search'
export interface ModuleState {
  social?: SocialSettings
  search?: SearchSettings
  visibilityChecks?: VisibilityCheck[]
  /** A new installation ID invalidates pending operations after a reconnect. */
  id?: string
  version: number
}
export type BookSource = Pick<Entry, 'id' | 'version'>
export const learningChannels = ['linkedin', 'threads', 'email', 'search'] as const
export type LearningChannel = (typeof learningChannels)[number]
export type Learning =
  | { kind: 'correction'; scope: LearningChannel | 'brand'; review: BookSource }
  | { kind: 'results'; scope: LearningChannel; results: BookSource[] }
export interface Brand {
  /** Live assignment and claim state, excluded from portable copies. */
  learningAutomation?: import('./learningQueue').LearningAutomation
  personalReviews?: import('./personalReview').PersonalReview[]
  modules?: Partial<Record<ModuleKey, ModuleState>>
  /** Derived from access when reading the brand, never saved in the brand document. */
  approvalCounts?: { owners: number; editors: number }
  id: string
  name: string
  version: number
  createdAt: string
  entries: Entry[]
  work: Work[]
  reviews: Review[]
  messages: any[]
  playbooks: any[]
  events: { id: string; at: string; actor: Actor; action: string; detail: string }[]
  assets: { id: string; name: string; size: number; type: string; key: string }[]
  agents: {
    paused?: boolean
    safetyVersion?: number
    handoffBlocked?: boolean
    bookOnly?: boolean
    id: string
    name: string
    media?: boolean
    briefs?: boolean
    /** Active module grants for brief pickup. Brand-wide connections omit this field. */
    briefModules?: ModuleKey[]
    /** Owner view of the remaining grants, limited to current installations. */
    access?: {
      brandCount?: number
      independent?: boolean
      proposals?: boolean
      oauth?: boolean
      mcpUrl?: string
      outcomes: boolean
      reporter: boolean
      modules: ModuleKey[]
    }
    expires?: string
    lastSuccess?: string | null
  }[]
  settings: Record<string, any>
}
export type Args = Record<string, any>
export interface Context {
  /** The person who connected this agent, from its authenticated grant in this brand. */
  agentOwnerId?: string
  /** Full Brain access with Book proposals, checked on the authenticated grant. */
  fullBookAccess?: boolean
  /** Supplied by the server for agent review links. Hosted grants are checked on every read. */
  publicOrigin?: string
  reviewGrants?: { proposals?: boolean; briefs: boolean; outcomes: boolean; modules: ModuleKey[] }
  /** Hosted workers can only pick up tasks from their current installation grants. */
  briefModules?: ModuleKey[]
  /** Current membership from the server, under the brand write lock for decisions. */
  reviewers?: Actor[]
  brand: Brand
  actor: Actor
  now: string
  event: (action: string, detail: string) => void
}
export type Handler = (ctx: Context, args: Args) => any
export interface Tool {
  /** Assigned by the server when it wraps an installed module operation. */
  module?: ModuleKey
  /** Search terms only. They are never executable names or instructions. */
  keywords?: string
  description: string
  write: boolean
  fields: Record<string, string>
  required?: string[]
  run: Handler
}
export type Tools = Record<string, Tool>
export function check(ok: unknown, message: string, status = 400): asserts ok {
  if (!ok) throw Object.assign(new Error(message), { status })
}
export function str(value: unknown, label = 'value', max = 5000): string {
  check(typeof value === 'string' && value.trim() && value.length <= max, 'Invalid ' + label)
  return value.trim()
}
