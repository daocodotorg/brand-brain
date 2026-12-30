import { autonomy, personalReview } from './personalReview.js'
import { getReviewPolicy } from './reviews.js'
import { z } from 'zod'
import { check, type Args, type Brand, type Context } from './types.js'

// Set only in the operator's server environment. A brand owner cannot lift
// this hold by replacing a token or selecting a different agent.
export function heldBrand(id: string) {
  return process.env.BRAIN_PAUSED_AGENT_BRANDS?.split(',').some((key) => key.trim() === id) ?? false
}

export const safetyChange = z.strictObject({
  brandId: z.string().min(1).max(128),
  version: z.number().int().nonnegative(),
  action: z.enum(['pause', 'resume', 'blockHandoff', 'allowHandoff', 'bookOnly', 'fullAccess']),
})
export type SafetyChange = z.infer<typeof safetyChange>
export type AgentSafety = {
  paused?: boolean
  safetyVersion?: number
  handoffBlocked?: boolean
  bookOnly?: boolean
}

export function changeSafety(current: AgentSafety, input: SafetyChange) {
  check((current.safetyVersion ?? 0) === input.version, 'Agent controls changed. Refresh and try again.', 409)
  const { action } = input
  const safetyVersion = input.version + 1
  switch (action) {
    case 'pause':
      return { paused: true, handoffBlocked: true, safetyVersion }
    case 'resume':
      return { paused: false, safetyVersion }
    case 'blockHandoff':
    case 'allowHandoff':
      check(
        action === 'blockHandoff' || (!current.paused && !current.bookOnly),
        'Resume full access first.',
        409,
      )
      return { handoffBlocked: action === 'blockHandoff', safetyVersion }
    case 'bookOnly':
      return { bookOnly: true, handoffBlocked: true, safetyVersion }
    case 'fullAccess':
      return { bookOnly: false, safetyVersion }
  }
}

export const controlLabels = {
  pause: 'Paused connection',
  resume: 'Resumed connection',
  blockHandoff: 'Blocked publishing handoffs',
  allowHandoff: 'Allowed publishing handoffs',
  bookOnly: 'Restricted to Book reads',
  fullAccess: 'Restored full access',
}

// Classify resolved names, never the discovery alias or an agent-provided cost.
const groups = {
  book: ['whoami', 'list_brands', 'list_capabilities', 'get_context', 'get_brief', 'get_record', 'search'],
  read: [
    'get_brand_setup',
    'extract_brand_identity',
    'get_activity',
    'list_assets',
    'get_asset',
    'list_work',
    'get_handoff',
    'list_agents',
    'list_messages',
    'get_review_settings',
    'prepare_review_settings',
    'prepare_identity',
    'get_learning_setup',
    'list_learning_tasks',
    'list_media_requests',
    'list_my_briefs',
    'list_briefs',
    'search_playbooks',
    'read_playbook',
    'get_workflow',
    'list_reviews',
    'get_review',
    'list_my_reviews',
    'get_review_handoff',
    'list_tags',
    'get_history',
    'list_modules',
    'get_proposal',
  ],
  handoff: ['get_publish_handoff'],
  evidence: ['record_signal', 'record_result', 'record_work_result', 'record_publication'],
  work: [
    'claim_learning_task',
    'update_learning_task',
    'claim_work',
    'update_work',
    'manage_work',
    'claim_media_request',
    'claim_brief',
    'update_brief',
  ],
  create: ['upload_asset', 'create_work', 'start_workflow', 'start_brief', 'save_playbook', 'draft_playbook'],
  contact: ['send_message', 'propose_assignment', 'respond_to_assignment'],
  review: [
    'request_review',
    'save_record',
    'propose_archive',
    'propose_records',
    'withdraw_proposal',
    'propose_record',
    'submit_draft',
  ],
}
export const bookTools = groups.book
type Group = keyof typeof groups
const actions = new Map<string, Group>()
for (const key of Object.keys(groups) as Group[]) for (const name of groups[key]) actions.set(name, key)

export function agentAction(name: string, args: Args, sdkReader = false) {
  const group = actions.get(name) ?? (sdkReader ? 'read' : undefined)
  check(group, 'This operation has no agent policy.', 403)
  if (['update_brief', 'update_work', 'update_learning_task'].includes(name)) {
    if (args.action === 'release') return 'release'
    if (args.action === 'request_review' || args.action === 'propose') return 'review'
  }
  return group
}

export type Allowance = { key: string; limit: number; units: number; window: number }
export function allowance(key: string, limit: number, units = 1, window = 60000): Allowance {
  return { key, limit, units, window }
}

export function rateError(bucket: Allowance, seconds: number) {
  const category = bucket.key.split(':')[0]
  return Object.assign(
    new Error('AGENT_LIMIT (' + category + '). Retry after ' + seconds + ' seconds with the same requestId.'),
    { status: 429, retryAfter: seconds },
  )
}

// All limits count actual effects after receipt lookup. A retry spends only
// request capacity. The issuer limit survives token replacement.
export function budgets(
  group: Group | 'release',
  agent: string,
  issuer: string,
  brand: string,
  args: Args,
  scale = 1,
) {
  if (group === 'book' || group === 'read') return []
  if (group === 'release') return []
  const limit = { handoff: 6, evidence: 60, work: 90, create: 24, contact: 16, review: 12 }[group]
  const count = (n: number) => Math.max(1, Math.floor(n * scale))
  const rows = [
    allowance(group + ':agent:' + agent, count(limit)),
    allowance(group + ':brand:' + brand, count(limit * 3)),
    allowance(group + ':owner:' + issuer, count(limit * 6)),
  ]
  if (group === 'work' && args.action === 'renew' && typeof args.id === 'string')
    rows.push(allowance('renew:' + brand + ':' + args.id, 4, 1, 3600000))
  if (group === 'contact' && typeof args.to === 'string' && args.to.length <= 128)
    rows.push(allowance('recipient:' + brand + ':' + args.to, count(12)))
  if (group === 'handoff') rows.push(allowance('handoff:daily:' + brand, count(60), 1, 86400000))
  return rows
}

export function uncertainHandoff(reference: string) {
  return {
    ready: false,
    reference,
    status: 'unconfirmed',
    nextAction:
      'Handoff already issued. Check the provider using this reference before taking any action. Record a confirmed publication. Do not send again.',
  }
}

// Some work completions become review requests under the owner's policy.
// Count the actual result as well as the declared operation. Workflows can
// create multiple tasks in one call, so charge every new task to its own cap.
export function checkQueue(ctx: Context, group: Group | 'release', scale = 1) {
  const before = ctx.brand.work.length
  const count = () => {
    let reviews = 0,
      own = 0
    for (const r of ctx.brand.reviews) {
      if (r.status !== 'waiting' || r.submittedBy?.kind !== 'agent') continue
      reviews++
      if (r.submittedBy.id === ctx.actor.id) own++
    }
    return { reviews, own }
  }
  const prior = count()
  return () => {
    const next = count()
    check(
      (next.own <= 25 || next.own <= prior.own) && (next.reviews <= 100 || next.reviews <= prior.reviews),
      'REVIEW_QUEUE_FULL. Wait for a person to clear pending reviews before submitting more.',
      409,
    )
    const extra: Allowance[] = []
    const reviews = next.own - prior.own - (group === 'review' ? 1 : 0)
    if (reviews > 0) {
      for (const row of budgets('review', ctx.actor.id, ctx.agentOwnerId!, ctx.brand.id, {}, scale))
        extra.push({ ...row, units: reviews })
    }
    const tasks = ctx.brand.work.length - before
    if (tasks > 0)
      extra.push(
        allowance('tasks:agent:' + ctx.actor.id, Math.floor(96 * scale), tasks),
        allowance('tasks:brand:' + ctx.brand.id, Math.floor(288 * scale), tasks),
      )
    return extra
  }
}

// Reuse only an unchanged, still-pending submission by the same connection.
// An edited, reassigned or settled review must never be returned as a match.
export function reviewScope(ctx: Context) {
  return [
    getReviewPolicy(ctx.brand).version,
    autonomy(ctx.brand).version,
    personalReview(ctx.brand, ctx.agentOwnerId!).version,
    !!ctx.fullBookAccess,
  ].join('-')
}
export function pendingReview(brand: Brand, agent: string, receipt: Args | undefined) {
  const id = receipt?.reviewId ?? receipt?.id
  return (
    !!id &&
    brand.reviews.some(
      (r) =>
        r.id === id &&
        r.version === receipt?.version &&
        r.status === 'waiting' &&
        r.submittedBy?.id === agent &&
        (!r.workId ||
          brand.work.some(
            (w) => w.id === r.workId && w.version === r.workVersion && (!w.brief || w.assigneeId === agent),
          )),
    )
  )
}
export function canCoalesce(name: string, args: Args) {
  return (
    ['submit_draft', 'propose_record', 'request_review', 'save_record'].includes(name) &&
    args.id === undefined &&
    args.reviewId === undefined &&
    args.workId === undefined
  )
}
