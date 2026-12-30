import type { Review, Work } from '../domain/types'

const timestamp = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
export const date = (at?: string) => (at ? timestamp.format(new Date(at)) : '')

export function publicationStatus({ status, destination, at }: NonNullable<Work['publication']>) {
  return [
    status === 'published' ? 'Published' : 'Scheduled',
    destination,
    date(at),
    'Reported by agent',
  ].join(' · ')
}

export function draftSummary(
  task: Work,
  review?: Review,
): { title: string; category: string; context?: string; excerpt?: string } | undefined {
  if (task.social || task.search || review?.social) return { title: task.title, category: 'Imported work' }
}

export function reviewState(task: Work, review: Review | undefined, state: string) {
  if (review?.status === 'waiting') return 'In review'
  if (task.reviewSkipped && state === 'completed') return 'Review skipped'
  if (!(task.search || review?.social) || state !== 'open') return
  if (review?.status === 'approved') return review.body === task.output ? 'Draft approved' : 'Needs review'
  if (review?.status === 'changes_requested') return 'Changes requested'
  if (review?.status === 'declined') return 'Draft declined'
}
