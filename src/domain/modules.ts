import type { Brand, ModuleKey, Review } from './types'

// Reviews are appended in submission order. Match Work's latest-review rule
// even when two submissions have the same timestamp.
export function latestWorkReviews(brand: Brand) {
  const reviews = new Map<string, Review>()
  for (const review of brand.reviews) if (review.workId) reviews.set(review.workId, review)
  return reviews
}

// Reserved IDs allow reading historical work and reviews from portable archives.
// They do not install a product or grant access to a service.
export const moduleKeys: readonly ModuleKey[] = []
export function isModule(value: unknown): value is ModuleKey {
  return moduleKeys.some((key) => key === value)
}

export const moduleCatalog = { social: { name: 'Social' }, search: { name: 'Search' } } as const
