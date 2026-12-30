import type { Brand } from './types.js'

export const MiB = 1024 ** 2
export const GiB = 1024 * MiB
export const maxAssetBytes = GiB
export const includedStorage = 25 * GiB
// Keep existing PostgreSQL brands exportable after a quota reduction or downgrade.
export const maxArchiveStorage = 256 * GiB
export const maxStorageGiB = Math.floor(Number.MAX_SAFE_INTEGER / GiB)
export const maxArchive = includedStorage + 128 * MiB

// The library owns the bytes. Module attachments reference those same files.
export function assetBytes(brand: Pick<Brand, 'assets'>) {
  return brand.assets.reduce((bytes, asset) => bytes + asset.size, 0)
}

// Match the persisted Postgres snapshot, before filtering messages or adding
// reviewer data. Active agent credentials live outside the brand document.
export function brandBytes(brand: Brand) {
  return new TextEncoder().encode(JSON.stringify({ ...brand, agents: [] })).byteLength + assetBytes(brand)
}

export function quotaMessage(limit: number) {
  return 'This change would exceed the ' + storageLabel(limit) + ' shared by this brand and its modules.'
}

export function storageWarning(used: number, limit: number) {
  if (limit > 0 && used >= limit) return 'full'
  if (limit > 0 && used >= limit * 0.8) return 'near'
}

export function storageLabel(bytes: number) {
  if (bytes >= GiB) return +(bytes / GiB).toFixed(2) + ' GB'
  if (bytes >= MiB) return +(bytes / MiB).toFixed(1) + ' MB'
  return bytes > 0 ? Math.ceil(bytes / 1024) + ' KB' : '0 MB'
}

export const uploadLimit = storageLabel(maxAssetBytes)
export const uploadTooLarge = 'Choose a file up to ' + uploadLimit + '.'
