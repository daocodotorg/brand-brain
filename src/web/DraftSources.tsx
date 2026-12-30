import { draftSources, revisionsOf } from '../domain/knowledge'
import type { BookSource } from '../domain/types'
import { ArrowUpRight, ChevronDown } from './Icons'
import type { PageProps } from './shared'
import './module-source.css'

/** Always show what the author cited. A newer Book revision may disagree. */
export function DraftSources({
  brand,
  sources,
  now,
  openRecord,
}: Pick<PageProps, 'brand' | 'openRecord'> & { sources?: BookSource[]; now: string }) {
  if (!sources?.length) return null
  const current = new Map(
    Array.from(draftSources(brand, now).values(), ({ entry, revision }) => [entry.id, revision]),
  )
  return (
    <section aria-label="Book sources">
      {sources.map(({ id, version }) => {
        const entry = brand.entries.find((e) => e.id === id)
        const cited = entry && revisionsOf(entry).find((r) => r.version === version)
        if (!cited)
          return (
            <p key={id} className="rv-warning">
              Book source unavailable · v{version}
            </p>
          )
        const active = current.get(id)
        const evidence = cited.source?.trim()
        return (
          <details className="module-source" key={id}>
            <summary>
              <span>
                Book source · {cited.title} · v{version}
                {!active ? ' · No longer valid' : active.version !== version && ` · Now v${active.version}`}
              </span>
              <ChevronDown size={14} />
            </summary>
            <p>{cited.body}</p>
            {evidence && (
              <p>
                {cited.evidence === 'carried' ? 'Source carried over' : 'Source'} ·{' '}
                {/^https?:\/\/\S+$/i.test(evidence) ? (
                  <a className="bb-text" href={evidence} target="_blank" rel="noopener noreferrer">
                    {evidence}
                  </a>
                ) : (
                  evidence
                )}
              </p>
            )}
            {active && active.version !== version && (
              <p>
                <strong>
                  Current version · {active.title} · v{active.version}
                </strong>
                {'\n'}
                {active.body}
              </p>
            )}
            {openRecord && (
              <button type="button" className="bb-text" onClick={() => openRecord(id)}>
                Open record <ArrowUpRight size={14} />
              </button>
            )}
          </details>
        )
      })}
    </section>
  )
}
