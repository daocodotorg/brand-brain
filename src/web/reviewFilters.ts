import type { ModuleKey } from '../domain/types'

export type ReviewFilters = {
  status?: 'changes_requested' | 'history' | 'all'
  module?: ModuleKey | 'brain'
  mine?: '1'
  q?: string
}

// Swipe mode only covers pending decisions. Keep the same module, person and text filters.
export function readReviewFilters(params: URLSearchParams, swipe: boolean): ReviewFilters {
  const status = params.get('status')
  const source = params.get('module')
  const filters: ReviewFilters = {}
  if (!swipe && (status === 'changes_requested' || status === 'history' || status === 'all'))
    filters.status = status
  if (source === 'brain' || source === 'social' || source === 'search') filters.module = source
  if (!filters.status && params.get('mine') === '1') filters.mine = '1'
  const query = params.get('q')
  if (query) filters.q = query
  return filters
}

export function reviewPath(brandId: string, filters: ReviewFilters = {}, swipe = false, id?: string) {
  const params = new URLSearchParams()
  if (!swipe && filters.status) params.set('status', filters.status)
  if (filters.module) params.set('module', filters.module)
  if ((swipe || !filters.status) && filters.mine) params.set('mine', filters.mine)
  if (filters.q) params.set('q', filters.q)
  const sub = swipe ? '/swipe' : id ? '/' + encodeURIComponent(id) : ''
  return '#/' + brandId + '/reviews' + sub + (params.size ? '?' + params : '')
}
