import type { Engine } from './visibility.js'
import { check, str, type Actor, type Brand, type Context, type Review } from './types.js'

export type Stage = { name: string; rule: 'any' | 'all'; people: Pick<Actor, 'id' | 'name'>[] }
export type SocialSettings = {
  skipAgentReview?: boolean
  platform: 'threads' | 'linkedin'
  linkedin: string
  threads: string
  trackWork: boolean
  stages: Stage[]
}
const intents = ['category', 'comparison', 'problem', 'brand', 'recommendation'] as const
export type QuestionIntent = (typeof intents)[number]
export type SearchSettings = {
  skipAgentReview?: boolean
  ctr: number
  position: number
  assigneeId: string
  stages: Stage[]
  questions: string[]
  questionIntents?: { questionKey: string; intent: QuestionIntent }[]
  engines: Engine[]
}
export const reviewStages = (review: Review) => review.social?.stages ?? review.searchStages ?? []

type Team = Pick<Context, 'brand' | 'reviewers'>
export function stageReviewers(ctx: Team) {
  return (ctx.reviewers ?? []).filter(
    (p) =>
      p.kind === 'person' &&
      (p.role === 'owner' || (p.role === 'editor' && ctx.brand.settings.reviewPolicy?.approver !== 'owner')),
  )
}

// Resolve assignments from current membership. Never trust a display name,
// role or an email supplied by a browser or by an imported review.
export function resolveStages(ctx: Team, input: unknown): Stage[] {
  check(Array.isArray(input) && input.length <= 4, 'Use up to four stages before brand approval.')
  const team = stageReviewers(ctx)
  return input.map((s) => {
    check(
      s &&
        (s.rule === 'any' || s.rule === 'all') &&
        Array.isArray(s.people) &&
        s.people.length > 0 &&
        s.people.length <= 10,
      'Choose one to ten reviewers per stage.',
    )
    const ids = new Set<string>()
    const people = s.people.map((value: unknown) => {
      const p = team.find((a) => a.id === value)
      check(p && !ids.has(p.id), 'Choose current reviewers allowed by the brand rules.', 409)
      ids.add(p.id)
      return { id: p.id, name: p.name }
    })
    return { name: str(s.name, 'stage name', 48), rule: s.rule, people }
  })
}
function stageVotes(review: Review, policyVersion: number, stage: number): Set<string> {
  return new Set(
    review.decisions
      .filter(
        (d: any) =>
          d.actor.kind === 'person' &&
          d.version === review.version &&
          d.approvalRound === (review.approvalRound ?? 0) &&
          d.policyVersion === policyVersion &&
          d.stage === stage &&
          d.decision === 'approved',
      )
      .map((d: any) => d.actor.id),
  )
}
export function currentStage(review: Review, policyVersion: number) {
  const stages = reviewStages(review)
  const index = stages.findIndex((s, i) => {
    const votes = stageVotes(review, policyVersion, i)
    return s.people.filter((p) => votes.has(p.id)).length < (s.rule === 'all' ? s.people.length : 1)
  })
  return index < 0 ? stages.length : index
}
