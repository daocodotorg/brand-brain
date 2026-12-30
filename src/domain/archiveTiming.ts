import type { SocialTiming } from './types.js'

export function canonicalTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 24 &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
}

export function sameTiming(a: SocialTiming, b: SocialTiming) {
  return a.plannedFor === b.plannedFor && a.reviewBy === b.reviewBy
}
