import { lazyDialog } from './LoadFailure'
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { BriefSession, createBriefSession } from './briefSession'
import type { PageProps } from './shared'

const AskDialog = lazyDialog('Ask an agent', () => import('./AskDialog'))
const Launcher = createContext<{
  ask: () => void
  askAbout: (prompt: string) => void
  unsent: boolean
} | null>(null)
export function useAskAgent() {
  const launcher = useContext(Launcher)
  if (!launcher) throw new Error('No agent brief launcher')
  return launcher
}

export function AskWorkspace({ p, page, children }: { p: PageProps; page: string; children: ReactNode }) {
  const { brand, actor } = p
  const session = useMemo(createBriefSession, [brand.id, actor.id, actor.kind, actor.role])
  const unsent = useSyncExternalStore(session.store.subscribe, session.store.hasChanges)
  const [open, setOpen] = useState(false)
  const ask = useCallback(() => setOpen(true), [])
  const askAbout = useCallback(
    (prompt: string) => {
      // Prefer an existing draft, including one with a pending upload or send.
      const { store } = session
      if (!store.hasChanges() && !store.field('busy', () => undefined).read()) {
        store
          .field(
            'task',
            () => '',
            (value: string) => !!value.trim(),
          )
          .write(prompt)
        store.field('error', () => '').write('')
        store.field('queued', () => undefined).write(undefined)
      }
      setOpen(true)
    },
    [session],
  )
  // Old /brain/ask and /work/ask bookmarks open the same dialog over Agent runs.
  useLayoutEffect(() => setOpen(p.destination?.kind === 'ask'), [session, page, p.destination])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        !e.shiftKey ||
        e.key.toLowerCase() !== 'k' ||
        document.querySelector('dialog[open]')
      )
        return
      e.preventDefault()
      ask()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [ask])
  return (
    <BriefSession.Provider value={session}>
      <Launcher.Provider value={{ ask, askAbout, unsent }}>{children}</Launcher.Provider>
      {open && (
        <Suspense fallback={null}>
          <AskDialog p={p} close={() => setOpen(false)} />
        </Suspense>
      )}
    </BriefSession.Provider>
  )
}
