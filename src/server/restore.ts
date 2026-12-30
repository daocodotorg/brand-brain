import type { FileHandle } from 'node:fs/promises'
import type { Brand } from '../domain/types'
import { importStream } from './archive'
import { putStream, remove } from './storage'

// Use the same validation, fresh IDs and inactive grants for every kind of move.
// Include database commit in the failure boundary for staged file cleanup.
export async function restoreCopy<T>(
  file: FileHandle,
  commit: (brand: Brand) => Promise<T>,
  capacity?: number,
) {
  const keys: string[] = []
  try {
    const brand = await importStream(
      file,
      crypto.randomUUID(),
      async (key, content) => {
        keys.push(key)
        await putStream(key, content)
      },
      capacity,
    )
    return await commit(brand)
  } catch (e) {
    await Promise.allSettled(keys.map(remove))
    throw e
  }
}
