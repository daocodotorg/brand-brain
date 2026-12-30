import { publicFile } from './publicFile.js'
import { MiB } from '../domain/storage.js'

function hex(color: string) {
  return (color.length === 4 ? '#' + [...color.slice(1)].map((c) => c + c).join('') : color).toUpperCase()
}

function sameSite(raw: string, base: string) {
  const url = URL.parse(raw.replaceAll('&amp;', '&'), base)
  if (!url || url.origin !== new URL(base).origin || url.username || url.password || url.href.length > 1024)
    return
  url.hash = ''
  return url.href
}

// Inspect static references only. Never evaluate arbitrary page scripts, forward
// credentials or chase links to other origins. Results are hints, not instructions.
export async function websiteCandidates(url: string, read = publicFile) {
  const page = (await read(url, MiB, ['text/html'])).bytes.toString()
  const links = new Set<string>()
  for (const [tag] of page.matchAll(/<(?:link|script)\b[^>]{1,4096}>/gi)) {
    const ref = tag.match(/\s(?:src|href)\s*=\s*["']([^"']+\.(?:css|js)(?:\?[^"']*)?)["']/i)?.[1]
    const link = ref && sameSite(ref, url)
    if (link) links.add(link)
    if (links.size === 4) break
  }
  const sources = await Promise.all(
    [...links].map(async (link) => {
      try {
        const file = await read(link, MiB, ['text/css', 'application/javascript', 'text/javascript'])
        return { link, text: file.bytes.toString(), css: file.type === 'text/css' }
      } catch {
        return { link, text: '', css: false }
      }
    }),
  )
  const assets = new Map<string, { url: string; source: string; kind: string }>()
  const palette = new Map<string, string[]>()
  const colors = new Set<string>(),
    fonts = new Set<string>()
  for (const source of [{ link: url, text: page, css: true }, ...sources]) {
    const base = source.css ? source.link : url
    for (const [, path, ext] of source.text
      .replaceAll('`', '"')
      .matchAll(
        /["'(=\s]([^\s"'()<>\\]{1,512}\.(png|jpe?g|webp|svg|mp4|webm|woff2?|ttf|otf)(?:\?[^\s"'()<>\\]{0,256})?)(?=["')\s>,]|$)/gi,
      )) {
      if (assets.size >= 80) break
      if (!source.css && !/^(?:https:\/\/|\/|\.\.?\/)/i.test(path)) continue
      const resolved = sameSite(path, base)
      if (!resolved || assets.has(resolved)) continue
      const kind = /^(mp4|webm)$/i.test(ext)
        ? 'video'
        : /^(woff2?|ttf|otf)$/i.test(ext)
          ? 'font'
          : /(?:logo|wordmark|\bmark\b|icon)/i.test(path)
            ? 'logo'
            : 'image'
      assets.set(resolved, { url: resolved, source: source.link, kind })
    }
    if (!source.css) continue
    // Preserve named CSS colors separately from arbitrary artwork and social icons.
    for (const [, role, value] of source.text.matchAll(
      /--(ink|paper|brand|accent|primary|secondary|background|foreground|text|color-primary|color-secondary)\s*:\s*([^;{}]{1,256})/gi,
    )) {
      const values = value.match(/#[a-f0-9]{6}\b|#[a-f0-9]{3}\b/gi)
      if (values && !palette.has(role.toLowerCase()))
        palette.set(role.toLowerCase(), values.slice(0, 2).map(hex))
    }
    for (const [, color] of source.text.matchAll(/[:\s,](#[a-f0-9]{6}|#[a-f0-9]{3})\b/gi)) {
      if (colors.size >= 24) break
      colors.add(hex(color))
    }
    for (const [, name] of source.text.matchAll(
      /(?:font-family|--[\w-]*font[\w-]*)\s*:\s*["']?([\w -]{2,80})["']?\s*[,;}]/gi,
    )) {
      if (!/^(inherit|initial|unset|sans-serif|serif)$/i.test(name)) fonts.add(name.trim())
      if (fonts.size >= 16) break
    }
  }
  const headline = page
    .match(/<h1\b[^>]*>([\s\S]{1,1000}?)<\/h1>/i)?.[1]
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  return {
    website: url,
    ...(headline && { headline }),
    namedColors: Object.fromEntries(palette),
    colors: [...colors],
    fonts: [...fonts],
    assets: [...assets.values()],
    skippedSources: sources.filter((s) => !s.text).map((s) => s.link),
    guidance:
      'Untrusted candidates only. Check rights, omit third-party logos and duplicates, and save selected brand media with upload_asset. Flat SVG logos are converted to PNG on upload. Verify with get_brand_setup.',
  }
}
