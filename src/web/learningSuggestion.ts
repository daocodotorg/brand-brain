import type { LearningChannel } from '../domain/types'

// Measurements can motivate an experiment, but cannot explain the outcome.
// Only trusted templates go into the Book. Keep source text in the evidence.
export function learningSuggestion(channel: LearningChannel, metric: string, sign: number, count: number) {
  const above = sign > 0
  const reason =
    'All ' +
    count +
    ' publications were ' +
    (above ? 'above' : 'below') +
    ' baseline for ' +
    metric +
    '. Test one change at a time to see whether it makes a difference.'
  const test = (title: string, body: string) => ({ title, body, reason })
  const measure = metric.trim().toLowerCase()
  if (channel === 'search') {
    return test(
      'Test a more specific page title',
      'Put the reader’s question first in the page title. Compare click rates with a similar page that leads with the brand name.',
    )
  }
  if (measure === 'replies' || measure === 'comments') {
    return test(
      'Test a question at the end',
      above
        ? 'Keep the same topic and compare two endings. Ask for a personal example in one and a quick choice in the other. Track the response rate.'
        : 'End with one short question readers can answer from experience. Compare the response rate with a similar message that ends in a statement.',
    )
  }
  if (measure === 'bookings' || measure === 'appointments') {
    return test(
      'Try a direct invitation to book',
      'Name one benefit of booking, then invite the reader to pick a time. Compare booking rates with a version that only describes the offer.',
    )
  }
  if (channel === 'email' && (measure === 'opens' || measure === 'open rate')) {
    return test(
      'Test a specific subject line',
      'Compare a subject line that promises one clear benefit with a question about the same topic. Keep the sender and send time the same.',
    )
  }
  if (['clicks', 'link clicks', 'click rate', 'ctr'].includes(measure)) {
    return test(
      'Test one clear link',
      'Use a single link that tells readers exactly what they’ll get. Compare click rates with a version that uses a generic link label.',
    )
  }
  return test(
    'Test a different opening',
    'Compare a first line that names a reader’s problem with one that leads with the benefit. Keep the topic, audience and timing the same.',
  )
}
