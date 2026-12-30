import { lazy, useEffect, useState, type ComponentType } from 'react'
import { RotateCcw } from './Icons'
import { QuickDialog } from './QuickDialog'

// An open tab can still reference a chunk that disappeared in a new build.
// Only announce an update if the current HTML actually points to a new entry.
async function hasUpdate(signal: AbortSignal) {
  const selector = 'script[type="module"][src]'
  const entry = document.querySelector(selector)?.getAttribute('src')
  if (!entry) return false
  const response = await fetch('/', { cache: 'no-store', signal })
  if (!response.ok || response.redirected) return false
  const html = new DOMParser().parseFromString(await response.text(), 'text/html')
  const next = html.querySelector(selector)?.getAttribute('src')
  return !!next && next !== entry
}

type FailureProps = { name: string; retry?: () => void; detail?: string }

export function LoadFailure({ name, retry, detail }: FailureProps) {
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [update, setUpdate] = useState(false)
  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])
  const reload = !retry
  useEffect(() => {
    if (offline || !reload) return
    const controller = new AbortController()
    hasUpdate(controller.signal).then(setUpdate, () => {})
    return () => controller.abort()
  }, [offline, reload])

  const title = offline ? 'You’re offline' : update ? 'An update is ready' : 'We couldn’t load ' + name
  const message = offline
    ? 'Reconnect to open ' + name + '.'
    : update
      ? 'Reload to continue to ' + name + '.'
      : detail || 'Check your connection and try again.'
  return (
    <div className="load-failure">
      <img src="/mark.svg" width="32" height="46" alt="" />
      <div role="alert" aria-atomic="true">
        <h2>{title}</h2>
        <p>{message}</p>
      </div>
      <button
        type="button"
        className="btn primary"
        disabled={offline && reload}
        onClick={retry ?? (() => location.reload())}
      >
        <RotateCcw size={16} /> {retry ? 'Retry' : 'Reload page'}
      </button>
    </div>
  )
}

// Keep failed imports inside their original view. A full reload stays a user
// action so an update never silently discards edits elsewhere in the workspace.
type ImportView<P> = () => Promise<{ default: ComponentType<P> }>
export function lazyView<P extends object>(name: string, load: ImportView<P>) {
  return lazy(() => load().catch(() => ({ default: () => <LoadFailure name={name} /> })))
}

export function lazyDialog<P extends { p: { brand: { name: string } }; close: () => void }>(
  name: string,
  load: ImportView<P>,
) {
  return lazy(() =>
    load().catch(() => ({
      default: ({ p, close }: P) => (
        <QuickDialog
          className="load-dialog"
          label={name}
          brand={p.brand.name}
          closeLabel="Close"
          close={close}
        >
          <LoadFailure name={name} />
        </QuickDialog>
      ),
    })),
  )
}
