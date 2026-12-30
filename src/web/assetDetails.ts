import { storageLabel } from '../domain/storage'
import type { Brand } from '../domain/types'
type Asset = Brand['assets'][number]
export function assetPath(brandId: string) {
  return '/api/brands/' + encodeURIComponent(brandId) + '/assets'
}
export function assetDetails(file: Asset) {
  const format = file.type.slice(file.type.indexOf('/') + 1).toUpperCase()
  const size = storageLabel(file.size)
  return (format === 'MARKDOWN' ? 'Markdown' : format === 'PLAIN' ? 'Text' : format) + ' · ' + size
}
