import { latestWorkReviews } from '../domain/modules'
import type { Brand, Review, Work } from '../domain/types'
import { currentAgentModule, workState } from '../domain/work'
import { draftSummary, reviewState } from './workPresentation'
import { pickupAgents } from './workRouting'

type Agents = Brand['agents']

export function needsBriefAgent(task: Work, agents: Agents) {
  return (
    !!(task.brief || task.agentQueue) &&
    !!(task.briefTargeted || task.assigneeId) &&
    !agents.some((a) => a.id === task.assigneeId)
  )
}

type Status = {
  label: string
  tone: 'running' | 'queued' | 'blocked' | 'waiting' | 'review' | 'done' | 'cancelled'
  holder?: string
  reason?: string
}

function runStatus(
  t: Work,
  state: string,
  review: Review | undefined,
  agents: Agents,
  {
    connected,
    waitingOnInput,
    waitingForSteps,
    now,
  }: {
    connected: boolean
    waitingOnInput: boolean
    waitingForSteps: boolean
    now: string
  },
): Status {
  if (state === 'completed')
    return {
      label: 'Completed',
      tone: 'done',
      holder: t.completedBy || t.savedBy,
      reason: t.reviewSkipped ? 'Review skipped' : undefined,
    }
  if (state === 'cancelled') return { label: 'Cancelled', tone: 'cancelled' }
  if (review?.status === 'waiting')
    return { label: 'In review', tone: 'review', holder: review.submittedBy?.name }
  const holder = agents.find((a) => a.id === t.assigneeId)?.name
  if (state === 'paused') return { label: 'Paused', tone: 'blocked', holder }
  if (state === 'open' && review?.status === 'approved')
    return review.body === t.output
      ? { label: 'Draft approved', tone: 'done', holder: review.submittedBy?.name }
      : { label: 'Needs review', tone: 'blocked', reason: 'Approval covers an earlier draft' }
  if (!connected) return { label: 'Blocked', tone: 'blocked', reason: 'Module connection changed' }
  if (state === 'claimed') return { label: 'Running', tone: 'running', holder: t.claimantName }
  if (waitingOnInput || waitingForSteps)
    return {
      label: 'Waiting',
      tone: 'waiting',
      reason: waitingOnInput ? 'Waiting on earlier work' : 'Waiting for steps to finish',
    }
  if (needsBriefAgent(t, agents) || (t.media && !t.media.queue && !holder))
    return { label: 'Needs an agent', tone: 'blocked', reason: 'Previous agent unavailable' }
  if (t.brief || t.agentQueue || t.media?.queue) {
    const reason = !agents.length
      ? 'Waiting for an agent with access to connect'
      : review?.status === 'changes_requested'
        ? 'Changes requested'
        : !holder
          ? 'Waiting for pickup'
          : undefined
    return {
      label: 'Queued',
      tone: 'queued',
      holder,
      reason: t.status === 'claimed' ? 'Claim expired · Waiting for pickup' : reason,
    }
  }
  if (t.assigneeId) return { label: 'Assigned', tone: 'waiting', holder, reason: 'Waiting for pickup' }
  if (t.offer?.expiresAt > now) return { label: 'Waiting', tone: 'waiting', reason: 'Assignment proposed' }
  const decision = reviewState(t, review, state)
  if (decision) return { label: decision, tone: 'blocked' }
  return { label: 'Unassigned', tone: 'waiting' }
}

// One projection for the list, individual links, related steps and Find. Only a
// current claim counts as running. A module draft can stay open after approval.
export function agentRuns(brand: Brand, now: string, briefAgents = brand.agents, mediaAgents = brand.agents) {
  const reviews = latestWorkReviews(brand)
  const byId = new Map(brand.work.map((t) => [t.id, t]))
  const unfinished = new Set(
    brand.work.filter((t) => t.parentId && t.status !== 'completed').map((t) => t.parentId),
  )
  const media = mediaAgents.filter((a) => a.media !== false)
  const runs = brand.work.map((task) => {
    const state = workState(task, now)
    const review = reviews.get(task.id)
    const connected = currentAgentModule(brand, task, review)
    const waitingOnInput =
      !!task.dependsOn?.some((id: string) => byId.get(id)?.status !== 'completed') ||
      byId.get(task.parentId)?.status === 'paused'
    const agents = task.media
      ? media
      : task.brief || task.agentQueue
        ? pickupAgents(brand, briefAgents, task, review)
        : brand.agents
    const status = runStatus(task, state, review, agents, {
      connected,
      waitingOnInput,
      waitingForSteps: unfinished.has(task.id),
      now,
    })
    const draft = draftSummary(task, review)
    const source = task.media
      ? 'Media'
      : task.social
        ? 'Social'
        : task.search?.visibility
          ? 'AI visibility'
          : task.search
            ? 'Search'
            : undefined
    const recent = ['review', 'done', 'cancelled'].includes(status.tone)
    return { task, state, review, connected, waitingOnInput, status, draft, source, recent }
  })
  return { runs, reviews }
}
export type AgentRun = ReturnType<typeof agentRuns>['runs'][number]
