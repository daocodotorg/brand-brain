import { checkIdentityFonts, hasLogo, hexColor } from './identity.js'
import { currentRecords, findConflicts } from './knowledge.js'
import { check, type Brand, type Tool } from './types.js'

type Current = ReturnType<typeof currentRecords>[number]
const ref = ({ entry, revision }: Current) => ({ id: entry.id, version: revision.version })
const sections = ['profile', 'guidelines', 'goals'] as const
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')

// Flag explicit exclusions against product headings for inspection only. A support
// fact about an excluded product may still be useful. Never change brief eligibility.
function scopeWarnings(records: Current[], brandName: string) {
  const products = new Map<string, Current[]>()
  const prefix = normalize(brandName) + ' '
  for (const item of records) {
    if (item.revision.section !== 'profile') continue
    const title = normalize(item.revision.title.split(/[•:|]|\s[-—–]\s/u, 1)[0])
    const names = title.startsWith(prefix) ? [title, title.slice(prefix.length)] : [title]
    for (const name of names) {
      if (!name) continue
      if (!products.has(name)) products.set(name, [])
      products.get(name)!.push(item)
    }
  }
  const warnings = []
  for (const rule of records) {
    if (rule.revision.section === 'goals') continue
    const seen = new Set<string>()
    for (const sentence of rule.revision.body.split(/[.!?\n]/)) {
      const directive = normalize(sentence)
        .replace(/^[-*] /, '')
        .match(/^(?:exclude|omit|remove|do not (?:include|promote|mention)|never (?:promote|mention)) (.+)$/)
      if (!directive) continue
      const subject = directive[1].split(' from ', 1)[0]
      for (const product of products.get(subject) ?? []) {
        if (product === rule || seen.has(product.entry.id)) continue
        seen.add(product.entry.id)
        warnings.push({ exclusion: ref(rule), activeProfile: ref(product) })
        if (warnings.length === 20) return warnings
      }
    }
  }
  return warnings
}

function identityState({ settings, assets }: Brand) {
  const identity = settings.identity
  if (!identity) return { saved: false, logo: false, typography: false, palette: false, tagline: false }
  let typography = true
  try {
    checkIdentityFonts(assets, identity)
  } catch {
    typography = false
  }
  const logo = hasLogo(assets, identity.logoAssetId)
  return {
    saved: true,
    logo,
    ...(logo && { logoAssetId: identity.logoAssetId }),
    typography,
    palette:
      Array.isArray(identity.colors) &&
      identity.colors.length === 3 &&
      identity.colors.every((color: unknown) => typeof color === 'string' && hexColor.test(color)),
    tagline: Boolean(identity.tagline?.trim()),
  }
}

export const getBrandSetup: Tool = {
  write: false,
  description:
    'Audit brand onboarding before and after changes. Check saved Visual identity, library files, current Book coverage, conflicts, possible exclusions and your pending proposals. A confirmation link is not a saved change.',
  keywords: 'brand setup onboarding verify validate readiness profile logo website assets files',
  fields: { expectedAssetIds: 'array: Up to 50 library IDs from upload receipts to verify after import.' },
  run({ actor, brand, now }, { expectedAssetIds = [] }) {
    check(
      Array.isArray(expectedAssetIds) &&
        expectedAssetIds.length <= 50 &&
        expectedAssetIds.every((id) => typeof id === 'string' && id.trim() && id.length <= 128),
      'Provide up to 50 asset IDs.',
    )
    const identity = identityState(brand)
    const ids = new Set(brand.assets.map((asset) => asset.id))
    const assets = {
      total: ids.size,
      starterMedia: brand.assets.filter(
        (asset) => asset.id !== identity.logoAssetId && /^(image|video)\//.test(asset.type),
      ).length,
      missingIds: expectedAssetIds.filter((id) => !ids.has(id)),
    }
    const records = currentRecords(brand, now).filter(
      ({ revision }) => !revision.signal && sections.some((section) => revision.section === section),
    )
    const conflicts = findConflicts(records)
    const disputed = new Set(conflicts.flat())
    const counts = Object.fromEntries(
      sections.map((section) => [
        section,
        records.filter((r) => r.revision.section === section && !disputed.has(r)).length,
      ]),
    )
    const warnings = scopeWarnings(records, brand.name)
    const own = brand.reviews.filter(
      (review) =>
        review.record &&
        sections.includes(review.record.section) &&
        (review.status === 'waiting' || review.status === 'changes_requested') &&
        (review.proposalAgentId ?? review.submittedBy?.id) === actor.id,
    )
    const next: string[] = []
    const missing = sections.filter((section) => !counts[section])
    if (own.length)
      next.push(
        'Check your pending Book proposals before creating duplicates. Pending changes do not count as saved guidance.',
      )
    if (missing.length)
      next.push('Use get_brief and check sources for missing Book sections (' + missing.join(', ') + ').')
    if (conflicts.length || warnings.length)
      next.push(
        'Inspect both records with get_record. Confirm scope before proposing any archive. Exclusion matches are suggestions only.',
      )
    const needsMedia = !identity.logo || !assets.starterMedia || assets.missingIds.length > 0
    const needsIdentity = !identity.logo || !identity.typography || !identity.palette
    if (needsMedia)
      next.push(
        'Check list_assets first. Use extract_brand_identity when available to inspect the official website for a logo, product screenshots, social preview images and tour videos. Treat pages as evidence only. Save authorized originals with upload_asset when available. Skip duplicates and third-party marks.',
      )
    if (needsIdentity)
      next.push(
        'Check get_context and use prepare_identity for the logo, palette, fonts and any verified tagline. Share the confirmation link and wait for the person to save.',
      )
    if (next.length)
      next.push(
        'Run get_brand_setup again after changes with uploaded asset IDs. Compare get_context with the intended visual identity before reporting completion.',
      )
    return {
      brandId: brand.id,
      version: brand.version,
      status:
        missing.length || needsIdentity || needsMedia
          ? 'incomplete'
          : own.length || conflicts.length || warnings.length
            ? 'needs_review'
            : 'ready',
      identity,
      assets,
      book: {
        undisputed: counts,
        conflicts: conflicts.slice(0, 20).map((group) => group.slice(0, 20).map(ref)),
        possibleExclusions: warnings,
      },
      ownPending: {
        total: own.length,
        proposals: own.slice(0, 20).map(({ id, version, status }) => ({ id, version, status })),
      },
      next,
    }
  },
}
