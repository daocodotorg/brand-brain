import type { Snapshot } from './visibility'

export type SeoMetrics = {
  startDate: string
  endDate: string
  impressions: number
  clicks: number
  position: number
}

export const accuracyValues = ['correct', 'incorrect', 'insufficient'] as const
export type Accuracy = (typeof accuracyValues)[number]
// A person checks each answer against the same Book version pinned on the task.
export type AeoMetrics = { date: string; mentioned: boolean; cited: boolean; accuracy?: Accuracy }

export type SearchBaseline =
  | ({ kind: 'seo'; siteUrl: string; query: string; page: string } & SeoMetrics)
  | ({
      kind: 'aeo'
      engine: Snapshot['engine']
      promptText: string
      answerSource?: Snapshot['answerSource']
    } & AeoMetrics)

export type ExperimentMetric =
  'ctr' | 'clicks' | 'position' | 'impressions' | 'mentioned' | 'cited' | 'accuracy'
export type SearchExperiment = {
  version: number
  reviewId: string
  reviewVersion: number
  implementedOn: string
  hypothesis: string
  change: string
  metric: ExperimentMetric
  observations: ((SeoMetrics | AeoMetrics) & { at: string })[]
  decision?: { outcome: 'keep' | 'iterate' | 'revert' | 'inconclusive'; note: string; at: string }
}
