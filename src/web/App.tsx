import { connectionNames } from './agentNames'
import { lazyView, LoadFailure } from './LoadFailure'
import { previewFileLimit } from '../cloud/mediaRules'
import type { Deployment } from '../server/deployment'
import { menu, pageTitle, runsPage } from './moduleNavigation'
import { AgentRuns, Learning, Playbooks, preloadPage, Reviews } from './routes'
import { readReviewFilters, reviewPath, type ReviewFilters } from './reviewFilters'
import { JoinBrand } from './Members'
import { Suspense, useEffect, useState, useRef } from 'react'
import { AskWorkspace } from './AskWorkspace'
import Navigation from './Navigation'
import Home, { Activity } from './Home'
import { api, type Summary, type ContentUsage } from './api'
import { readBookFilters, type PageProps } from './shared'
import type { Brand, Actor } from '../domain/types'
import Access from './Access'
import Library from './Library'
import Loading, { WorkspaceLoading } from './Loading'
import Brain, { brainPath, sectionPath, EntryEditor } from './Brain'
import { DocumentWorkspace, type WorkspaceHandle } from './Documents'
import Settings, { settingsSectionFor } from './Settings'

type State = { brand: Brand; actor: Actor; asOf: string; contentUsage?: ContentUsage }

const CloudAccess = lazyView('Daoco', async () => ({
  default: (await import('./cloud/CloudAccess')).CloudAccess,
}))
const LearningConsent = lazyView('learning settings', () => import('./LearningConsent'))

// Keep links from the former Brand brain tabs working.
function readRoute() {
  const [, brand, page, sub, section] = location.hash.split('?')[0].split('/')
  if (page === 'activity' && sub === 'runs') return [brand, runsPage, section]
  if (page === 'work' || (page === 'brain' && sub === 'ask')) return [brand, runsPage, sub]
  if (page === 'brain' && sub === 'files') return [brand, 'files']
  return [brand, page, sub]
}

function knownPage(page: string) {
  return page === runsPage || menu.some(([key]) => key === page)
}

function settingsForPage(page: string, section?: string): PageProps['settingsSection'] {
  if (page === 'settings') return settingsSectionFor(section)
  if (page.endsWith('/settings') && section === 'reviews') return section
}

function readTarget(page: string, sub?: string): PageProps['destination'] {
  if (page === 'learning') {
    const query = new URLSearchParams(location.hash.split('?')[1])
    if (query.has('setup')) return { kind: 'learningSetup', query: query.toString() }
  }
  if (page === 'settings' && sub === 'reviews') {
    const query = new URLSearchParams(location.hash.split('?')[1])
    if (query.has('change')) return { kind: 'reviewChange', query: query.toString() }
  }
  if (page === runsPage && sub === 'ask') return { kind: 'ask' }
  if (page === 'brain') {
    const params = new URLSearchParams(location.hash.split('?')[1])
    if (params.has('identity')) return { kind: 'book', identityQuery: params.toString() }
    return { kind: 'book', filters: readBookFilters(params) }
  }
  const id = sub && /^[a-f0-9-]{36}$/.test(sub) ? sub : undefined
  if (page === 'playbooks' && id) return { kind: 'playbooks', id }
  if (page === runsPage && id) return { kind: 'work', id }
  if (page === 'swipe' || page === 'reviews') {
    const params = new URLSearchParams(location.hash.split('?')[1])
    return { kind: 'reviews', id, filters: readReviewFilters(params, page === 'swipe') }
  }
}

function pageHash(brandId: string, page: string, section?: string, target?: PageProps['destination']) {
  if (page === 'swipe' || page === 'reviews') {
    const queue = target?.kind === 'reviews' ? target : undefined
    return reviewPath(brandId, queue?.filters, page === 'swipe', queue?.id)
  }
  const sub = target?.kind === 'work' || target?.kind === 'playbooks' ? target.id : section
  const params =
    target?.kind === 'reviewChange' || target?.kind === 'learningSetup'
      ? target.query
      : target?.kind === 'book'
        ? (target.identityQuery ?? new URLSearchParams(target.filters).toString())
        : ''
  return (
    '#/' +
    brandId +
    '/' +
    page +
    (sub && sub !== 'account' ? '/' + encodeURIComponent(sub) : '') +
    (params ? '?' + params : '')
  )
}

export default function App() {
  const [brands, setBrands] = useState<Summary[]>([]),
    [state, setState] = useState<State>(),
    [deployment, setDeployment] = useState<Deployment>(),
    [login, setLogin] = useState<{
      deployment?: Deployment
      setup: boolean
      providers: ('google' | 'x')[]
      email: boolean
      candidate?: boolean
    }>(),
    [destination, setDestination] = useState<PageProps['destination']>(),
    [brainView, setBrainView] = useState<string>(),
    [activityActor, setActivityActor] = useState<string>(),
    [settingsSection, setSection] = useState<PageProps['settingsSection']>(),
    [disconnected, setDisconnected] = useState(false),
    [error, setError] = useState(''),
    [toast, setToast] = useState(''),
    [page, setPage] = useState('')
  const workspace = useRef<WorkspaceHandle>(null)
  const timer = useRef(0),
    active = useRef(''),
    sequence = useRef(0)
  function notify(s: string) {
    if (state && state.brand.id !== active.current) return
    setToast(s)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(''), 4000)
  }
  function show(name: string) {
    preloadPage(name)
    setPage(name)
  }
  function navigate(n: string, section?: PageProps['settingsSection']) {
    setDestination(undefined)
    const next = settingsForPage(n, section)
    workspace.current?.showPage()
    if (n !== page || next !== settingsSection || activityActor || brainView || destination) {
      setBrainView(undefined)
      setActivityActor(undefined)
      setSection(next)
      show(n)
      const hash = pageHash(active.current, n, next)
      // The previous entry retains the selected review and its inbox filters.
      const fromReviews = (page === 'reviews' || page === 'swipe') && n === 'settings' && next === 'reviews'
      if (hash !== location.hash) history.pushState(fromReviews ? { fromReviews } : null, '', hash)
    }
    window.scrollTo(0, 0)
  }
  async function refresh(id = active.current, n = ++sequence.current) {
    try {
      const data: State = await api('brands/' + id)
      if (n !== sequence.current) return
      if (data.brand.id !== id) throw new Error('Could not open the selected brand.')
      // Don't let focus or polling supersede the initial request while switching.
      active.current = id
      setDisconnected(false)
      setState(data)
      setBrands((list) =>
        list.some((v) => v.id === id && v.name !== data.brand.name)
          ? list.map((v) => (v.id === id ? { ...v, name: data.brand.name } : v))
          : list,
      )
    } catch (error) {
      if (n === sequence.current) throw error
    }
  }
  async function start(selected?: string) {
    setError('')
    setLogin(undefined)
    setDestination(undefined)
    setActivityActor(undefined)
    setSection(undefined)
    workspace.current?.showPage()
    setState(undefined)
    show(selected ? 'home' : '')
    setToast('')
    active.current = ''
    const pending = ++sequence.current
    try {
      const [key, pageKey, sectionKey] = readRoute()
      if (!selected && pageKey) preloadPage(pageKey)
      const me = await api('me?optional=1')
      if (sequence.current !== pending) return
      if (me.signIn) {
        setLogin(me.signIn)
        return
      }
      setDeployment(me.deployment)
      setBrands(me.brands)
      const id = selected || key || localStorage.getItem('lastBrand')
      const brand = me.brands.find((b: Summary) => b.id === id) || me.brands[0]
      if (!brand) {
        setError('access')
        return
      }
      localStorage.setItem('lastBrand', brand.id)
      const params = new URLSearchParams(location.search)
      const linking = params.has('authError') || params.has('linked')
      const name = linking
        ? 'settings'
        : !selected && brand.id === key && knownPage(pageKey)
          ? pageKey === 'reviews' && sectionKey === 'swipe'
            ? 'swipe'
            : pageKey
          : 'home'
      const section = settingsForPage(name, linking ? undefined : sectionKey)
      const view = name === 'brain' ? brainPath(sectionKey) : undefined
      setBrainView(view)
      const target = readTarget(name, sectionKey)
      setDestination(target)
      const actorId =
        name === 'activity' && sectionKey && /^[a-zA-Z0-9_-]+$/.test(sectionKey) ? sectionKey : undefined
      setActivityActor(actorId)
      setSection(section)
      show(name)
      const hash = pageHash(brand.id, name, section ?? actorId ?? view, target)
      if (hash !== location.hash) history.replaceState(null, '', hash)
      await refresh(brand.id, pending)
    } catch (e: any) {
      if (pending !== sequence.current) return
      if (e.status === 401) {
        active.current = ''
        try {
          const status = await api('status')
          if (pending === sequence.current) setLogin(status)
        } catch {
          if (pending === sequence.current) setError('Could not connect to Brain.')
        }
      } else
        setError(
          e instanceof TypeError || e instanceof SyntaxError
            ? 'Check your connection and try again.'
            : e.message,
        )
    }
  }
  useEffect(() => {
    document.title = state ? pageTitle(page) + ' · ' + state.brand.name + ' · Daoco' : 'Daoco · Brand Brain'
  }, [state?.brand.name, page])
  useEffect(() => {
    void start()
    const back = async () => {
      const [brandId, next, sub] = readRoute()
      const target = readTarget(next, sub)
      if (target?.kind === 'learningSetup') {
        // The owner may have connected the requesting agent in another tab.
        if (workspace.current && !(await workspace.current.canLeave())) return history.go(1)
        return void start()
      }
      setDestination(target)
      if (brandId === active.current && knownPage(next) && sub !== 'swipe' && workspace.current) {
        workspace.current.showPage()
        const view = next === 'brain' ? brainPath(sub) : undefined
        setBrainView(view)
        if (target?.kind === 'book' && new URLSearchParams(location.hash.split('?')[1]).has('category'))
          history.replaceState(null, '', pageHash(brandId, next, view, target))
        if (next === runsPage) history.replaceState(null, '', pageHash(brandId, next, undefined, target))
        setSection(settingsForPage(next, sub))
        setActivityActor(next === 'activity' ? sub : undefined)
        show(next)
        // A teammate may have just shared a link to a new draft or task.
        if (target?.kind === 'reviews' || target?.kind === 'work' || target?.kind === 'playbooks') sync()
        return
      }
      if (workspace.current && !(await workspace.current.canLeave())) return history.go(1)
      void start()
    }
    const sync = () => {
      if (active.current && document.visibilityState === 'visible')
        refresh().catch((e) => {
          if ([401, 403].includes(e.status)) void start()
          else setDisconnected(true)
        })
    }
    const poll = setInterval(sync, 12000)
    window.addEventListener('popstate', back)
    window.addEventListener('focus', sync)
    return () => {
      clearInterval(poll)
      window.removeEventListener('popstate', back)
      window.removeEventListener('focus', sync)
    }
  }, [])
  if (error === 'access')
    return (
      <main className="center">
        <div className="panel stack">
          <h1>Join a brand</h1>
          <p>Ask a brand owner for a new invitation code.</p>
          <JoinBrand />
          <button
            className="btn"
            onClick={async () => {
              await api('logout', {})
              location.replace('/')
            }}
          >
            Sign out
          </button>
        </div>
      </main>
    )
  if (error)
    return (
      <main>
        <LoadFailure name="your workspace" detail={error} retry={() => start()} />
      </main>
    )
  if (login?.candidate && login.deployment) {
    return (
      <Suspense fallback={<Loading />}>
        <CloudAccess key={location.hash} methods={login} done={start} />
      </Suspense>
    )
  }
  if (login !== undefined) return <Access first={login.setup} status={login} done={() => start()} />
  if (!state)
    return page && destination?.kind !== 'learningSetup' ? <WorkspaceLoading page={page} /> : <Loading />
  const { brand: b, actor } = state
  async function run(op: string, args: Record<string, any> = {}) {
    try {
      const r = await api('tools/' + op, { requestId: crypto.randomUUID(), ...args, brandId: b.id })
      if (active.current === b.id) await refresh(b.id)
      return r
    } catch (e: any) {
      notify(e.message)
      if (active.current === b.id && e.status === 401) void start()
      throw e
    }
  }
  const props: PageProps = {
    ...state,
    supportsWorkAssignment: !deployment?.candidate,
    mediaFileLimit: deployment?.candidate ? previewFileLimit : undefined,
    run,
    notify,
    navigate,
    settingsSection,
    destination,
    openItem: (item) => {
      if (item.kind === 'reviewChange') return
      if (item.kind === 'playbooks') return workspace.current?.openPlaybook({ id: item.id })
      const next =
        item.kind === 'book' ? 'brain' : item.kind === 'ask' || item.kind === 'work' ? runsPage : item.kind
      const view = item.kind === 'book' ? sectionPath(item.section) : undefined
      workspace.current?.showPage()
      setSection(undefined)
      setActivityActor(undefined)
      setBrainView(view)
      setDestination(item)
      show(next)
      const hash = pageHash(b.id, next, view, item)
      if (hash !== location.hash) history.pushState(null, '', hash)
      window.scrollTo(0, 0)
    },
    activityActor,
    openActivity: (id) => {
      workspace.current?.showPage()
      if (page === 'activity' && id === activityActor) return
      setSection(undefined)
      setBrainView(undefined)
      setDestination(undefined)
      setActivityActor(id)
      show('activity')
      history.pushState(null, '', pageHash(b.id, 'activity', id))
      window.scrollTo(0, 0)
    },
    openRecord: (id) => workspace.current?.openRecord(id),
  }
  function filterReviews(filters: ReviewFilters, id?: string) {
    setDestination({ kind: 'reviews', filters, id })
    history.replaceState(null, '', reviewPath(b.id, filters, false, id))
  }
  const workBrand = props.supportsWorkAssignment ? b : { ...b, agents: [] }
  // Resolve duplicate names before filtering out agents that cannot take briefs.
  const agentNames = connectionNames(b.agents)
  const briefAgents = deployment?.candidate
    ? b.agents.filter((a) => a.briefs === true)
    : b.agents.filter((a) => a.briefs !== false)
  const changeBrand = async (id: string) => {
    if (!workspace.current || (await workspace.current.canLeave())) void start(id)
  }
  const logout = async () => {
    if (workspace.current && !(await workspace.current.canLeave())) return
    try {
      await api('logout', {})
      location.replace('/')
    } catch {
      notify('Sign out failed. Check your connection.')
    }
  }
  if (page === 'learning' && destination?.kind === 'learningSetup')
    return (
      <Suspense fallback={<Loading />}>
        <LearningConsent key={b.id + destination.query} {...props} query={destination.query} />
      </Suspense>
    )
  return (
    <>
      <AskWorkspace
        page={page}
        p={{
          ...props,
          brand: { ...b, agents: briefAgents.map((a) => ({ ...a, name: agentNames.get(a.id)! })) },
        }}
      >
        {page === 'swipe' ? (
          <>
            {disconnected && <p role="alert">Connection lost. Reconnecting…</p>}
            <Reviews {...props} filter={filterReviews} swipe />
          </>
        ) : (
          <Navigation
            {...props}
            page={page === runsPage ? 'activity' : page}
            brands={brands}
            disconnected={disconnected}
            selectBrand={changeBrand}
            logout={logout}
            settings={(section) => navigate('settings', section)}
          >
            <DocumentWorkspace
              ref={workspace}
              p={props}
              Editor={EntryEditor}
              PlaybookEditor={Playbooks}
              page={page}
            >
              {page === 'brain' ? (
                <Brain p={props} path={brainView} />
              ) : page === 'learning' ? (
                <Learning {...props} key={b.id} />
              ) : page === 'files' ? (
                <div className="bb">
                  <Library p={props} />
                </div>
              ) : page === 'home' ? (
                <Home {...props} />
              ) : page === 'reviews' ? (
                <Reviews {...props} filter={filterReviews} />
              ) : page === 'playbooks' ? (
                <Playbooks {...props} />
              ) : page === 'settings' ? (
                <Settings
                  {...props}
                  contentUsage={state.contentUsage}
                  deployment={deployment}
                  brands={brands}
                  switchTo={changeBrand}
                />
              ) : (
                <Activity {...props}>
                  {page === runsPage && (
                    <AgentRuns
                      {...props}
                      brand={workBrand}
                      agentNames={agentNames}
                      mediaAgents={b.agents}
                      briefAgents={briefAgents}
                    />
                  )}
                </Activity>
              )}
            </DocumentWorkspace>
          </Navigation>
        )}
      </AskWorkspace>
      {toast && (
        <div role="status" className="toast">
          {toast}
        </div>
      )}
    </>
  )
}
