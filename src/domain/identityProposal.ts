import { cleanIdentity, fontAssetName, fontChoices, initialIdentity, type Identity } from './identity.js'
import { check, type Actor, type Brand, type Tool } from './types.js'

// Only the saved identity matters. Adding files or editing the Book between
// preparation and confirmation must not invalidate a proposal.
function baseline(brand: Brand) {
  return JSON.stringify([brand.id, brand.name, brand.settings.identity ?? null])
}

const invalid = 'Invalid visual identity link. Ask for a new proposal.'

export function readIdentityProposal(brand: Brand, actor: Actor, query: string): Identity {
  const params = new URLSearchParams(query)
  check(params.size === 3 && params.has('identity') && params.has('base') && params.has('owner'), invalid)
  check(
    actor.kind === 'person' && actor.role !== 'viewer' && params.get('owner') === actor.id,
    'Sign in as the person who connected the agent with edit access to this brand.',
    403,
  )
  check(params.get('base') === baseline(brand), 'The brand or identity changed. Ask for a new proposal.', 409)
  let value
  try {
    value = JSON.parse(params.get('identity')!)
  } catch {
    throw new Error(invalid)
  }
  check(value && typeof value === 'object' && !Array.isArray(value), invalid)
  // Treat every link as untrusted. Recheck assets and project only identity
  // properties before using them as editor state.
  return cleanIdentity(brand.assets, value)
}

export const prepareIdentity: Tool = {
  write: false,
  description:
    'Prepare Visual identity changes for the connecting person. Omitted fields stay unchanged or use preview defaults on first setup. Show before and after, share confirmationUrl and verify get_context after the person saves. The link includes identity values. Never treat it as a save.',
  fields: {
    colors: 'array: Three six-digit hex colors in ink, paper, accent order, including #.',
    extraColors:
      'array: Replace additional palette colors. Each item is #RRGGBB optionally followed by a space and color name. Use [] to clear.',
    tagline: 'Up to 140 characters. Empty clears it.',
    logoAssetId: 'Brand library PNG, JPEG or WebP asset ID. Empty clears the logo.',
    font: 'Heading font. Use one of ' + fontChoices.join(', ') + ' or supply fontAssetId instead.',
    fontAssetId: 'Heading font file ID in this brand’s library.',
    bodyFont: 'Body font from the same list, or empty to inherit the heading font.',
    bodyFontAssetId: 'Body font file ID in this brand’s library.',
  },
  run({ brand, actor, agentOwnerId, publicOrigin }, args) {
    check(actor.kind === 'agent' && agentOwnerId && publicOrigin, 'Use a linked Brain agent.', 403)
    const before: Identity | null = brand.settings.identity ?? null
    const draft: Identity = { ...(before ?? initialIdentity(brand.name)) }
    check(
      Object.keys(prepareIdentity.fields).some((key) => args[key] !== undefined),
      'Specify at least one identity field.',
    )
    if (args.colors !== undefined) draft.colors = args.colors
    if (args.tagline !== undefined) draft.tagline = args.tagline
    if (args.logoAssetId !== undefined)
      draft.logoAssetId = args.logoAssetId === '' ? undefined : args.logoAssetId
    if (args.extraColors !== undefined) {
      check(Array.isArray(args.extraColors), 'Use a list of extra colors')
      draft.extraColors = args.extraColors.map((item: unknown) => {
        check(typeof item === 'string', 'Use hex values with optional color names')
        const [color, ...name] = item.trim().split(/\s+/)
        return { color, name: name.join(' ') }
      })
    }
    for (const [field, key] of [
      ['font', 'fontAssetId'],
      ['bodyFont', 'bodyFontAssetId'],
    ] as const) {
      if (args[key] !== undefined) {
        const file = brand.assets.find((a) => a.id === args[key])
        check(file, 'Choose a font from this brand’s library')
        const family = fontAssetName(file)
        check(args[field] === undefined || args[field] === family, 'Font name must match the selected file')
        draft[field] = family
        draft[key] = file.id
      } else if (args[field] !== undefined) {
        draft[field] = field === 'bodyFont' && args[field] === '' ? undefined : args[field]
        delete draft[key]
      }
    }
    const after = cleanIdentity(brand.assets, draft)
    const params = new URLSearchParams({
      owner: agentOwnerId,
      base: baseline(brand),
      identity: JSON.stringify(after),
    })
    const confirmationUrl = publicOrigin + '/#/' + encodeURIComponent(brand.id) + '/brain?' + params
    return { before, after, confirmationUrl, applied: false }
  },
}
