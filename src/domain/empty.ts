import { str, type Brand } from './types'
export function empty(name: string): Brand {
  return {
    id: crypto.randomUUID(),
    name: str(name, 'brand name', 100),
    version: 1,
    createdAt: new Date().toISOString(),
    entries: [],
    events: [],
    work: [],
    messages: [],
    agents: [],
    reviews: [],
    assets: [],
    playbooks: [],
    settings: {},
  }
}
