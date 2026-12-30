import { check } from './types.js'

export type ExtraColor = { name?: string; color: string }
export const colorRoles = ['Ink', 'Paper', 'Accent'] as const
export const hexColor = /^#[a-f0-9]{6}$/i
export const colorNameLimit = 60

// Validate and normalize the colors beyond the three roles. Older identities have none.
export function cleanExtraColors(value: unknown): ExtraColor[] {
  if (value === undefined || value === null) return []
  check(Array.isArray(value), 'Use a list of extra colors')
  return value.map((item) => {
    check(
      item && typeof item.color === 'string' && hexColor.test(item.color),
      'Use a six-digit hex value for each extra color',
    )
    check(item.name === undefined || typeof item.name === 'string', 'Use text for color names')
    // Names appear in briefs and Markdown guides, so keep each one on a single line.
    const name = (item.name ?? '').trim().replace(/\s+/g, ' ')
    check(
      name.length <= colorNameLimit && !/[\p{Cc}\p{Cs}]/u.test(name),
      'Keep color names within ' + colorNameLimit + ' characters',
    )
    return { ...(name && { name }), color: item.color }
  })
}

// Every brand color in order, with a readable label for unnamed extras.
export function brandPalette(identity: { colors: string[]; extraColors?: ExtraColor[] }) {
  return [
    ...colorRoles.map((name, i) => ({ name: name as string, color: identity.colors[i] })),
    ...(identity.extraColors ?? []).map(({ name, color }, i) => ({
      name: name || 'Extra color ' + (i + 1),
      color,
    })),
  ]
}

export const fontChoices = [
  'Arial',
  'Courier New',
  'Georgia',
  'Instrument Sans',
  'Instrument Serif',
  'Inter',
  'Times New Roman',
  'Verdana',
] as const

export const fontExtensions = {
  'font/woff2': 'woff2',
  'font/woff': 'woff',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
} as const

export function canUseAsFont(asset: { type: string }): boolean {
  return Object.hasOwn(fontExtensions, asset.type)
}

export function fontAssetName(asset: { name: string }): string {
  const stem = asset.name
    .replace(/\.[^.]*$/, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
  return Array.from(stem).slice(0, 80).join('').trimEnd() || 'Custom font'
}

export function checkIdentityFonts(
  assets: { id: string; name: string; type: string }[],
  { font, fontAssetId, bodyFont, bodyFontAssetId }: Record<string, unknown>,
) {
  function matches(name: unknown, id: unknown) {
    if (id === undefined) return fontChoices.some((choice) => choice === name)
    return assets.some((asset) => asset.id === id && canUseAsFont(asset) && fontAssetName(asset) === name)
  }
  check(matches(font, fontAssetId), 'Select a heading font')
  if (bodyFont !== undefined || bodyFontAssetId !== undefined)
    check(matches(bodyFont, bodyFontAssetId), 'Select a body font')
}

export const canUseAsLogo = (asset: { type: string }) =>
  ['image/png', 'image/jpeg', 'image/webp'].includes(asset.type)

export function hasLogo(assets: { id: string; type: string }[], id: unknown) {
  return assets.some((asset) => asset.id === id && canUseAsLogo(asset))
}

export type Identity = {
  colors: string[]
  extraColors?: ExtraColor[]
  font: string
  fontAssetId?: string
  bodyFontAssetId?: string
  bodyFont?: string
  logoAssetId?: string
  tagline: string
}
export function initialIdentity(name: string): Identity {
  const index = Array.from(name).reduce((n, c) => n + c.charCodeAt(0), 0) % 3
  const accent = ['#6a5cfe', '#2f74f7', '#4bd1fb'][index]
  return { colors: ['#222339', '#f4f5fc', accent], font: 'Arial', tagline: '' }
}

export function cleanIdentity(
  assets: { id: string; name: string; type: string }[],
  a: Record<string, any>,
): Identity {
  check(
    Array.isArray(a.colors) &&
      a.colors.length === 3 &&
      a.colors.every((c: unknown) => typeof c === 'string' && hexColor.test(c)),
    'Use three valid colors',
  )
  const extraColors = cleanExtraColors(a.extraColors)
  checkIdentityFonts(assets, a)
  if (a.logoAssetId !== undefined)
    check(hasLogo(assets, a.logoAssetId), 'Choose a PNG, JPEG or WebP from this brand’s library')
  check(typeof a.tagline === 'string' && a.tagline.length <= 140, 'Keep the tagline within 140 characters')
  return {
    colors: a.colors,
    ...(extraColors.length && { extraColors }),
    font: a.font,
    ...(a.fontAssetId && { fontAssetId: a.fontAssetId }),
    tagline: a.tagline.trim(),
    ...(a.bodyFont && { bodyFont: a.bodyFont }),
    ...(a.bodyFontAssetId && { bodyFontAssetId: a.bodyFontAssetId }),
    ...(a.logoAssetId && { logoAssetId: a.logoAssetId }),
  }
}
