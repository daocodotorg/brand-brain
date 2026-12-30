import { pageTitle } from './moduleNavigation'
import './loading.css'

function layout(page: string) {
  if (page === 'home') return 'map'
  if (page === 'reviews' || page === 'settings') return 'split'
  if (page === 'files') return 'grid'
  if (page === 'playbook' || page === 'swipe') return 'document'
  return 'list'
}

function Rows() {
  return (
    <div className="loading-rows">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i}>
          <i />
          <i />
        </div>
      ))}
    </div>
  )
}

export default function Loading({ page }: { page?: string }) {
  // Keep the initial status identical to the pre-React markup in index.html.
  if (!page)
    return (
      <div className="daoco-loading" role="status">
        <img src="/mark.svg" width="56" height="80" alt="" />
        <span>Opening your workspace…</span>
        <div className="loading-lines" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      </div>
    )

  const shape = layout(page)
  return (
    <div className="page-loading" data-page={page} data-layout={shape} role="status">
      <div className="loading-tools">
        <span>
          <img src="/mark.svg" width="17" height="25" alt="" />
          Loading {page === 'playbook' ? 'playbook' : pageTitle(page)}…
        </span>
        {page === 'playbooks' && <i />}
        <i />
      </div>
      <div className="loading-body" aria-hidden="true">
        {shape === 'list' && <i />}
        {(shape === 'list' || shape === 'grid' || shape === 'split') && <Rows />}
        {(shape === 'document' || shape === 'split') && (
          <div className="loading-lines">
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
        )}
      </div>
    </div>
  )
}

// Before a brand has opened, reserve the shell without rendering any of its data.
export function WorkspaceLoading({ page }: { page: string }) {
  if (page === 'swipe') return <Loading page={page} />
  return (
    <div className={localStorage.getItem('rail') === 'closed' ? 'shell folded' : 'shell'}>
      <aside className="rail loading-rail" aria-hidden="true">
        {Array.from({ length: 10 }, (_, i) => (
          <i key={i} />
        ))}
      </aside>
      <div className="workspace">
        <div className="trail" aria-hidden="true" />
        <div className={page === 'home' ? 'canvas canvas-home' : 'canvas'}>
          <Loading page={page} />
        </div>
      </div>
    </div>
  )
}
