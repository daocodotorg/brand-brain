import { check } from '../domain/types.js'

// Render only reconstructed, flat path geometry. Untrusted XML, styles, external
// references, embedded files and scripts never reach the renderer or library.
export async function logoPng(bytes: Buffer) {
  const message = 'Use a flat SVG logo with a viewBox and solid path fills, or supply a PNG.'
  check(bytes.length <= 65536, message)
  const svg = bytes.toString().trim()
  const root = svg.match(/^<svg\s+([^<>]+)>([\s\S]+)<\/svg>$/)
  check(root, message)
  const box = root[1]
    .match(/\bviewBox=["']([\d.,\s-]+)["']/)?.[1]
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  check(
    box &&
      box.length === 4 &&
      box.every((n) => Number.isFinite(n) && Math.abs(n) <= 100000) &&
      box[2] >= 1 &&
      box[3] >= 1,
    message,
  )
  const scale = 1024 / Math.max(box[2], box[3])
  const width = Math.round(box[2] * scale),
    height = Math.round(box[3] * scale)
  check(width > 0 && height > 0, message)
  const paths: string[] = []
  // Use the default fills for logos with a dark-mode color override.
  const body = root[2].replace(
    /<style>\s*@media\s*\(prefers-color-scheme:\s*dark\)\s*\{[^<>]*\}\s*<\/style>/g,
    '',
  )
  const leftover = body.replace(/<path\s+([^<>]*)\/>/g, (_tag, attrs: string) => {
    const d = attrs.match(/\bd=["']([MmLlHhVvCcSsQqTtAaZz0-9Ee, .+\s-]+)["']/)?.[1]
    const fill = attrs.match(/\bfill=["'](#[a-f\d]{3}|#[a-f\d]{6}|black|white)["']/i)?.[1]
    check(
      d && fill && paths.length < 128 && !attrs.replace(/\b(?:d|fill)=("[^"]*"|'[^']*')/g, '').trim(),
      message,
    )
    paths.push('<path d="' + d + '" fill="' + fill + '"/>')
    return ''
  })
  check(!leftover.trim() && paths.length, message)
  const { Resvg } = await import('@resvg/resvg-js')
  const safe =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="' +
    box.join(' ') +
    '">' +
    paths.join('') +
    '</svg>'
  const image = new Resvg(safe, { font: { loadSystemFonts: false } })
  check(image.getBBox(), message)
  return image.render().asPng()
}
