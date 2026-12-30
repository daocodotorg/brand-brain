import { check, str, type Brand, type Tools, type Work } from './types.js'

// Separate from approval policy versions so toggling autonomy never invalidates a vote.
export function autonomy(brand: Brand): { enabled: boolean; version: number } {
  const value = brand.settings.agentAutonomy
  return { enabled: value?.enabled === true, version: value?.version ?? 0 }
}

export type PersonalReview = {
  personId: string
  version: number
  mode: 'default' | 'require' | 'skip'
  reason?: string
}

export function personalReview(brand: Brand, personId: string): PersonalReview {
  return (
    brand.personalReviews?.find((row) => row.personId === personId) ?? {
      personId,
      version: 0,
      mode: 'default',
    }
  )
}

// Capture the requester's choice once. Reassignment never changes the decision path.
export function capturePersonalReview(brand: Brand, personId: string, work: Work) {
  const mode = autonomy(brand)
  if (mode.enabled) {
    work.autonomyVersion = mode.version
    work.agentReview = 'skip'
    return
  }
  const choice = personalReview(brand, personId)
  if (choice.mode === 'default') return
  work.agentReview = choice.mode
  if (choice.reason) work.reviewReason = choice.reason
}

export const personalReviewTools: Tools = {
  set_agent_autonomy: {
    write: true,
    description: 'Change YOLO mode for new agent work in this brand.',
    fields: { version: 'number:Current mode version', enabled: 'boolean:Skip agent reviews' },
    required: ['version', 'enabled'],
    run({ brand, actor, event }, { version, enabled }) {
      check(actor.kind === 'person' && actor.role === 'owner', 'Only owners can change YOLO mode.', 403)
      const current = autonomy(brand)
      check(version === current.version, 'YOLO mode changed. Refresh and try again.', 409)
      check(typeof enabled === 'boolean', 'Choose whether to enable YOLO mode.')
      if (enabled === current.enabled) return current
      const next = { enabled, version: version + 1 }
      brand.settings.agentAutonomy = next
      event(enabled ? 'review.autonomy_enabled' : 'review.autonomy_disabled', 'YOLO mode')
      return next
    },
  },
  set_personal_review: {
    write: true,
    description: 'Set my review preference for new agent requests in this brand.',
    fields: {
      version: 'number:Current preference version',
      mode: 'default, require or skip',
      reason: 'Optional reason shared on new requests',
    },
    required: ['version', 'mode'],
    run({ brand, actor, event }, { version, mode, reason }) {
      check(actor.kind === 'person' && actor.role !== 'viewer', 'Editor access required.', 403)
      check(mode === 'default' || mode === 'require' || mode === 'skip', 'Choose a review preference.')
      const current = personalReview(brand, actor.id)
      check(version === current.version, 'Your preference changed. Refresh settings and try again.', 409)
      const note =
        reason === undefined || reason === '' || mode === 'default'
          ? undefined
          : str(reason, 'review reason', 240)
      const next: PersonalReview = {
        personId: actor.id,
        mode,
        version: current.version + 1,
        ...(note && { reason: note }),
      }
      brand.personalReviews = [
        ...(brand.personalReviews ?? []).filter((row) => row.personId !== actor.id),
        next,
      ]
      event(
        'review.preference',
        mode === 'require' ? 'Require review' : mode === 'skip' ? 'Skip review' : 'Agent decides',
      )
      return next
    },
  },
}
