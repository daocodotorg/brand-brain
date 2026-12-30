import type { Actor, Brand, Review, Work } from '../domain/types'
import { canQueueAgent, currentAgentModule, workState } from '../domain/work'

export function workLead(brand: Brand, actor: Actor, task: Work, now: string) {
  if (actor.kind !== 'person' || actor.role === 'viewer') return false
  if (actor.role === 'owner' || actor.id === task.createdBy) return true
  const parent = task.parentId && brand.work.find((w) => w.id === task.parentId)
  return (
    !!parent &&
    (parent.createdBy === actor.id ||
      (workState(parent, now) === 'claimed' && parent.claimantId === actor.id))
  )
}

// Sending adds new work to the brief queue. It must never take over a claim,
// widen a private assignment, or substitute for the media delivery queue.
export function sendBlocker(brand: Brand, actor: Actor, task: Work, review: Review | undefined, now: string) {
  const state = workState(task, now)
  if (state === 'paused') return 'Paused'
  if (state === 'claimed') return 'Running'
  if (state !== 'open') return 'Closed'
  if (review?.status === 'waiting') return 'In review'
  if (review?.status === 'approved')
    return review.body === task.output ? 'Draft approved' : 'Approval covers an earlier version'
  if (task.media) return 'Managed through media assignments'
  if (task.parentId) return 'Step of another task'
  if (!workLead(brand, actor, task, now)) return 'Only the task lead or owner can send this'
  if (!currentAgentModule(brand, task, review)) return 'Module connection changed'
  if (task.assigneeId) return 'Already assigned'
  if (task.briefTargeted) return 'Choose a replacement in Run actions'
  if (task.brief || task.agentQueue) return 'Already queued'
  if (task.offer?.expiresAt > now) return 'Assignment pending'
  if (!canQueueAgent(brand, task, now)) return 'Waiting on other work'
}

export function pickupAgents(brand: Brand, agents: Brand['agents'], task: Work, review?: Review) {
  return agents.filter(
    (agent) => agent.briefs !== false && currentAgentModule(brand, task, review, agent.briefModules),
  )
}
