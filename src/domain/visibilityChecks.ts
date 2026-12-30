import type { Snapshot } from './visibility.js'

export type VisibilityCheck = {
  id: string
  at: string
  note?: string
  snapshots: Snapshot[]
}
