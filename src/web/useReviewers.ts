import { useEffect, useState } from 'react'
import { getReviewPolicy } from '../domain/reviews'
import type { Actor } from '../domain/types'
import { api } from './api'
import type { PageProps } from './shared'

export type Reviewer = Pick<Actor, 'id' | 'name' | 'role'>

export function useReviewers({ brand, actor }: PageProps, owner: boolean) {
  const [retry, setRetry] = useState(0)
  const [roster, setRoster] = useState<Actor[] | null>()
  useEffect(() => {
    setRoster(undefined)
    if (!owner) return
    let active = true
    api('members/' + encodeURIComponent(brand.id))
      .then(({ members }: { members: Reviewer[] }) => {
        if (!active) return
        if (!Array.isArray(members) || !members.some((m) => m.id === actor.id && m.role === 'owner'))
          throw new Error('Missing brand owner')
        setRoster(members.map(({ id, name, role }) => ({ id, name, role, kind: 'person' })))
      })
      .catch(() => {
        if (active) setRoster(null)
      })
    return () => {
      active = false
    }
  }, [brand.id, actor.id, owner, retry, brand.approvalCounts?.editors, brand.approvalCounts?.owners])
  const { approver } = getReviewPolicy(brand)
  return {
    team: owner
      ? roster?.filter((m) => m.role === 'owner' || (m.role === 'editor' && approver === 'editor'))
      : undefined,
    failed: roster === null,
    reload: () => setRetry((n) => n + 1),
  }
}
