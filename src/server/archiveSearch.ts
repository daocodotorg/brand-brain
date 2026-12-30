import { z } from 'zod'
import { accuracyValues, type SeoMetrics } from '../domain/experimentTypes.js'
import type { Work } from '../domain/types.js'
import { engineIds, questionKey } from '../domain/visibility.js'

const day = z.iso.date()
const at = z.iso.datetime().max(64)
const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\x00-\x1f\x7f\uD800-\uDFFF]+$/u)
    .refine((s) => !!s.trim())
const note = z
  .string()
  .max(300)
  .regex(/^[^\x00\uD800-\uDFFF]+$/u)
  .refine((s) => !!s.trim())
const seo = {
  startDate: day,
  endDate: day,
  impressions: z.number().int().positive().max(1e12),
  clicks: z.number().int().nonnegative(),
  position: z.number().min(1).max(1e6),
}
const aeo = {
  date: day,
  mentioned: z.boolean(),
  cited: z.boolean(),
  accuracy: z.enum(accuracyValues).optional(),
}
const validRow = (row: SeoMetrics) => row.startDate <= row.endDate && row.clicks <= row.impressions
const duration = (row: SeoMetrics) => Date.parse(row.endDate) - Date.parse(row.startDate)

// Match Search Console's domain and URL-prefix properties without visiting the page.
function address(input: string) {
  if (input.length > 1500 || !/^https?:\/\//i.test(input) || /[?#\s\\]/.test(input)) return
  const url = URL.parse(input)
  if (url && !url.username && !url.password && url.href.length <= 1500) return url
}

function inProperty({ siteUrl, page }: { siteUrl: string; page: string }) {
  const url = address(page)
  if (!url) return false
  if (/^sc-domain:[a-z0-9.-]+$/.test(siteUrl)) {
    const domain = siteUrl.slice(10)
    return (
      address('https://' + domain)?.hostname === domain &&
      (url.hostname === domain || url.hostname.endsWith('.' + domain))
    )
  }
  const site = address(siteUrl)
  if (!site || site.origin !== url.origin) return false
  const prefix = site.pathname.endsWith('/') ? site.pathname : site.pathname + '/'
  return url.pathname === site.pathname || url.pathname.startsWith(prefix)
}

export const searchBaseline = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('seo'),
      siteUrl: line(1500),
      query: line(500),
      page: line(1500),
      ...seo,
    })
    .refine(validRow)
    .refine(inProperty),
  z.strictObject({
    kind: z.literal('aeo'),
    engine: z.enum(engineIds),
    promptText: line(350).refine((s) => !!questionKey(s)),
    answerSource: z.enum(['api', 'consumer']).optional(),
    ...aeo,
  }),
])

const observation = z.union([z.strictObject({ at, ...seo }).refine(validRow), z.strictObject({ at, ...aeo })])
export const experimentFields = {
  implementedOn: day,
  hypothesis: note,
  change: note,
  metric: z.enum(['ctr', 'clicks', 'position', 'impressions', 'mentioned', 'cited', 'accuracy']),
  // Check the cap before generating per-row diagnostics for an untrusted archive.
  observations: z.array(z.unknown()).max(12).pipe(z.array(observation)),
  decision: z
    .strictObject({
      outcome: z.enum(['keep', 'iterate', 'revert', 'inconclusive']),
      note,
      at,
    })
    .optional(),
}

export function validSearchHistory({
  visibility,
  baseline,
  experiment,
  source,
  simulated,
}: NonNullable<Work['search']>) {
  if (!baseline) return !experiment // Legacy tasks have neither field.
  if ((baseline.kind === 'aeo') !== !!visibility) return false
  if (baseline.kind === 'aeo' && baseline.accuracy && (!source || simulated)) return false
  if (!experiment) return true
  const { version, implementedOn, metric, observations, decision } = experiment
  if (version !== 1 + observations.length + (decision ? 1 : 0)) return false
  if (baseline.kind === 'aeo') {
    if (implementedOn < baseline.date) return false
    if (metric === 'accuracy' ? !baseline.accuracy : !['mentioned', 'cited'].includes(metric)) return false
  } else if (
    implementedOn <= baseline.endDate ||
    !['ctr', 'clicks', 'position', 'impressions'].includes(metric)
  )
    return false

  let after = implementedOn
  let recorded = -Infinity
  for (const row of observations) {
    if ('date' in row) {
      if (baseline.kind !== 'aeo' || row.date <= after || !!row.accuracy !== !!baseline.accuracy) return false
      after = row.date
    } else {
      if (baseline.kind !== 'seo' || row.startDate <= after || duration(row) !== duration(baseline))
        return false
      after = row.endDate
    }
    const time = Date.parse(row.at)
    if (after > row.at.slice(0, 10) || time < recorded) return false
    recorded = time
  }
  return !decision || (observations.length > 0 && Date.parse(decision.at) >= recorded)
}
