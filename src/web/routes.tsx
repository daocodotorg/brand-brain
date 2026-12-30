import { useEffect, useState, type ComponentType } from 'react'
import Loading from './Loading'
import { LoadFailure } from './LoadFailure'
import { pageTitle, runsPage } from './moduleNavigation'

// Share only the imported code. Mount a warm page synchronously, and reveal a
// cold one as soon as its import settles, without Suspense's fallback throttle.
function route<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  page: string | ((props: P) => string | undefined),
) {
  type Module = Awaited<ReturnType<typeof load>>
  let ready: Module | undefined
  let pending: Promise<Module | null> | undefined
  function preload() {
    return (pending ??= load().then(
      (module) => (ready = module),
      () => {
        pending = undefined
        return null
      },
    ))
  }
  function Route(props: P) {
    const [module, setModule] = useState<Module | null | undefined>(ready)
    useEffect(() => {
      if (module !== undefined) return
      let current = true
      void preload().then((value) => {
        if (current) setModule(value)
      })
      return () => {
        current = false
      }
    }, [module])
    if (module) return <module.default {...props} />
    const name = typeof page === 'string' ? page : page(props)
    if (!name) return null
    if (module === null) return <LoadFailure name={name === 'playbook' ? 'this playbook' : pageTitle(name)} />
    return <Loading page={name} />
  }
  return Object.assign(Route, { preload })
}

export const Playbooks = route(
  () => import('./Playbooks'),
  (props) => ('target' in props ? (props.active ? 'playbook' : undefined) : 'playbooks'),
)
export const AgentRuns = route(() => import('./AgentRuns'), runsPage)
export const Learning = route(() => import('./LearningPage'), 'learning')
export const Reviews = route(
  () => import('./Reviews'),
  (props) => (props.swipe ? 'swipe' : 'reviews'),
)
export function preloadPage(page: string) {
  if (page === 'playbooks') void Playbooks.preload()
  if (page === runsPage) void AgentRuns.preload()
  if (page === 'learning') void Learning.preload()
  if (page === 'reviews' || page === 'swipe') void Reviews.preload()
}
