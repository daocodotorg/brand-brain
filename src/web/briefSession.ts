import { createContext, useContext, useSyncExternalStore } from 'react'
import { createModuleSession } from './moduleSession'

// Retain the draft and original request ID across dialog closes and page changes.
export function createBriefSession() {
  const store = createModuleSession()
  return {
    store,
    retry: null as { prompt: string; agentId: string; requestId: string } | null,
  }
}

export const BriefSession = createContext<ReturnType<typeof createBriefSession> | null>(null)
export function useBriefSession() {
  const session = useContext(BriefSession)
  if (!session) throw new Error('No agent brief session')
  return session
}

export function useBriefField<T>(key: string, initial: T, dirty?: (value: T) => boolean) {
  const { store } = useBriefSession()
  const field = store.field(key, () => initial, dirty)
  return [useSyncExternalStore(store.subscribe, field.read), field.write] as const
}
