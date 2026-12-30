// Historical data format only. These checks run during portable archive import.
import { canUseAsLogo } from '../domain/identity.js'
import type { PostOptions } from '../domain/types.js'
import { isVideo } from '../domain/video.js'

const channels = {
  linkedin: {
    name: 'LinkedIn',
    limit: 3000,
    maxImages: 9,
  },
  threads: {
    name: 'Threads',
    limit: 500,
    maxImages: 10,
  },
} as const
type Platform = keyof typeof channels

const invalidCharacters = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u
const unfinished = /\{\{[^{}]+\}\}|\blorem ipsum\b|^\s*(?:TODO|TBD|TBC)\s*$/im

function onlyKeys(value: unknown, keys: string[]) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.keys(value).every((key) => keys.includes(key))
  )
}

function validText(value: unknown, limit: number) {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    value.trim().length > 0 &&
    !invalidCharacters.test(value) &&
    !unfinished.test(value)
  )
}

// Syntax checks only. A review must never cause a server or browser to fetch a link card.
function publicLink(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) ||
    /[\\\s]/.test(value) ||
    invalidCharacters.test(value)
  )
    return false
  try {
    const url = new URL(value)
    if (url.username || url.password) return false
    const host = url.hostname.replace(/\.$/, '')
    // URL normalizes numeric, hex and abbreviated IPv4 forms before this check.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a, b] = host.split('.').map(Number)
      return !(
        a === 0 ||
        a === 10 ||
        a === 127 ||
        a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 198 && (b === 18 || b === 19))
      )
    }
    if (host.startsWith('[')) return /^\[[23][0-9a-f]{3}:/.test(host) && !host.startsWith('[2001:db8:')
    return (
      host.includes('.') &&
      !/\.(localhost|local|internal|home\.arpa)$/.test(host) &&
      host.length <= 253 &&
      host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    )
  } catch {
    return false
  }
}

const fields = {
  linkedin: ['media', 'allowComments', 'firstComment', 'link', 'linkTitle', 'linkDescription', 'linkImage'],
  threads: ['media', 'aiDisclosure', 'replies'],
}

function optionsIssue(
  platform: Platform,
  options: PostOptions,
  file: (id: string) => { type: string } | undefined,
): string | undefined {
  if (!Object.hasOwn(fields, platform) || !onlyKeys(options, fields[platform]))
    return 'Use only the post settings available for this network.'
  const {
    allowComments,
    firstComment,
    link,
    linkImage,
    linkTitle,
    linkDescription,
    aiDisclosure,
    replies,
    media,
  } = options
  if (allowComments !== undefined && typeof allowComments !== 'boolean') return 'Check the comments setting.'
  if (firstComment !== undefined) {
    if (allowComments === false) return 'Allow comments or remove the first comment.'
    if (!validText(firstComment, 1250)) return 'Write a finished first comment of up to 1,250 characters.'
  }
  if (
    link === undefined &&
    (linkImage !== undefined || linkTitle !== undefined || linkDescription !== undefined)
  )
    return 'Add the link card URL before specifying card details.'
  if (link !== undefined && !publicLink(link))
    return 'Use a public HTTP or HTTPS card URL without credentials (up to 2,048 characters).'
  if (linkImage !== undefined && !publicLink(linkImage))
    return 'Use a public HTTP or HTTPS image URL without credentials (up to 2,048 characters).'
  if (linkTitle !== undefined && !validText(linkTitle, 200))
    return 'Write a finished card title of up to 200 characters.'
  if (linkDescription !== undefined && !validText(linkDescription, 1000))
    return 'Write a finished card description of up to 1,000 characters.'
  if (aiDisclosure !== undefined && typeof aiDisclosure !== 'boolean')
    return 'Check the AI disclosure setting.'
  if (replies !== undefined) {
    if (!Array.isArray(replies) || replies.length > 10) return 'Plan up to 10 replies for Threads.'
    for (const reply of replies)
      if (!validText(reply, channels.threads.limit))
        return 'Write a finished reply of up to 500 characters for each part.'
  }
  if (media === undefined) return
  const { maxImages, name } = channels[platform]
  if (!Array.isArray(media) || media.length > maxImages)
    return name + ' allows up to ' + maxImages + ' images or one video.'
  if (media.length && link !== undefined) return 'Choose a link card or attached media.'
  const used = new Set<string>()
  for (const item of media) {
    if (!onlyKeys(item, ['assetId', 'alt', 'coverId']) || typeof item.assetId !== 'string' || !item.assetId)
      return 'Choose an image or video from this brand’s Files.'
    const { assetId, alt, coverId } = item
    if (used.has(assetId)) return 'Use each attachment only once.'
    used.add(assetId)
    const asset = file(assetId)
    if (asset && !canUseAsLogo(asset) && !isVideo(asset))
      return 'An attachment is unavailable. Choose an image or video from this brand’s Files.'
    if (asset && isVideo(asset) && media.length !== 1) return 'Attach one video on its own.'
    if (alt !== undefined && !validText(alt, 1000)) return 'Write alternative text of up to 1,000 characters.'
    if (coverId !== undefined) {
      if (platform !== 'linkedin' || media.length !== 1 || (asset && !isVideo(asset)))
        return 'Only LinkedIn videos can have a custom cover.'
      if (typeof coverId !== 'string' || !coverId || coverId === assetId)
        return 'Choose a separate cover image from this brand’s Files.'
      const cover = file(coverId)
      if (cover && !canUseAsLogo(cover))
        return 'The video cover is unavailable. Choose an image from this brand’s Files.'
    }
  }
}

// Portable backups can omit the original files. Validate any embedded files without fetching links.
export function archivedPostOptionsIssue(
  platform: Platform,
  options: PostOptions,
  files: ReadonlyMap<string, { type: string }>,
) {
  return optionsIssue(platform, options, (id) => files.get(id))
}
