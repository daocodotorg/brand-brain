import type { Identity } from '../domain/identity'
export { initialIdentity, type Identity } from '../domain/identity'

export function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join('')
    .toUpperCase()
}
export function contrastRatio(a: string, b: string) {
  const luminance = (hex: string) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
      const channel = parseInt(hex.slice(index * 2 + 1, index * 2 + 3), 16) / 255
      return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    }, 0)
  const values = [luminance(a), luminance(b)]
  return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05)
}

export const legible = (color: string) =>
  contrastRatio('#ffffff', color) > contrastRatio('#131320', color) ? '#ffffff' : '#131320'

export function typeStyle(font: string) {
  if (font === 'Instrument Serif') return { fontFamily: font, fontWeight: 400, letterSpacing: 'normal' }
  return { fontFamily: font === 'Instrument Sans' || font === 'Inter' ? font + ' Variable' : font }
}

// Library IDs are unique within an installation. Do not register a customer-supplied
// filename as a CSS font family or let an upload replace an application font.
export function fontFamilyId(brandId: string, assetId: string) {
  return 'brain-' + brandId + '-' + assetId
}
export function brandType(brandId: string, identity: Identity, body = false) {
  const useBody = body && !!identity.bodyFont
  const id = useBody ? identity.bodyFontAssetId : identity.fontAssetId
  return id
    ? { fontFamily: fontFamilyId(brandId, id), fontWeight: 400 }
    : typeStyle(useBody ? identity.bodyFont! : identity.font)
}
