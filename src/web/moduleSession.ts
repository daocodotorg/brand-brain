import type { SetStateAction } from 'react'

// Only open work lives here. A late completion writes to its originating session,
// even if the user has gone to another page, brand or installation.
export function createModuleSession() {
  const fields = new Map<string, { value: unknown; dirty: () => boolean }>()
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    hasChanges: () => [...fields.values()].some((field) => field.dirty()),
    field<T>(key: string, initial: () => T, dirty?: (value: T) => boolean) {
      if (!fields.has(key)) {
        const value = initial()
        fields.set(key, { value, dirty: () => dirty?.(fields.get(key)!.value as T) ?? false })
      }
      const field = fields.get(key)!
      const read = () => field.value as T
      return {
        read,
        write(next: SetStateAction<T>) {
          const value = typeof next === 'function' ? (next as (old: T) => T)(read()) : next
          if (Object.is(field.value, value)) return
          field.value = value
          for (const listener of listeners) listener()
        },
      }
    },
  }
}
