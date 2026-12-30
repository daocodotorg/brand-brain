import { revisionsOf } from '../domain/knowledge'
import type { Review, Work } from '../domain/types'
import { date } from './workPresentation'
import { ArrowUpRight, ChevronDown } from './Icons'
import type { PageProps } from './shared'
import './module-source.css'

type Props = Pick<PageProps, 'brand' | 'openRecord'> & {
  task: Work
  review?: Review
}

export function WorkContext({
  task,
  review,
  brand,
  openRecord,
  description,
}: Props & { description: string }) {
  const source = task.search?.source ?? review?.social?.source
  const entry = source && brand.entries.find((e) => e.id === source.id)
  const revision = entry && revisionsOf(entry).find((r) => r.version === source.version)
  // The Search handoff can already include the entire cited record.
  const request =
    task.search && revision
      ? description.replace(
          'Book · ' + revision.title + ' (v' + revision.version + ')\n' + revision.body + '\n\n',
          '',
        )
      : description
  const saved = task.savedAt && (task.savedBy !== task.createdByName || task.savedAt !== task.createdAt)
  return (
    <details className="work-context">
      <summary>
        {task.search ? 'Evidence and task details' : revision ? 'Reference and task details' : 'Task details'}
        <ChevronDown size={15} />
      </summary>
      {revision && (
        <section>
          <h3>
            From the Book · {revision.title} <small>v{revision.version}</small>
          </h3>
          <p>{revision.body}</p>
          {openRecord && (
            <button className="bb-text" type="button" onClick={() => openRecord(source.id)}>
              Open record <ArrowUpRight size={14} />
            </button>
          )}
        </section>
      )}
      {request && request !== task.output && (
        <section>
          <h3>{task.search ? 'Original brief and evidence' : 'Original request'}</h3>
          <p>{request.replace(/\n{2,}/g, '\n')}</p>
        </section>
      )}
      {!!task.search?.stages?.length && (
        <p>{[...task.search.stages.map((s) => s.name), 'Brand approval'].join(' → ')}</p>
      )}
      <small>
        Created by {task.createdByName} · {date(task.createdAt)}
      </small>
      {saved && (
        <small>
          Last edited by {task.savedBy} · {date(task.savedAt)}
        </small>
      )}
    </details>
  )
}
