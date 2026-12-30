import { check, type Tools } from '../domain/types.js'
import { canUseAsLogo, canUseAsFont, fontAssetName } from '../domain/identity.js'

export const assetTools: Tools = {
  get_asset: {
    description:
      'Download the original library file for editing, B-roll, footage, design or reuse. Returns a private 15-minute downloadUrl for one asset. GET or HEAD with optional byte Range. Keep the link private, download locally and renew by calling get_asset again.',
    write: false,
    fields: { id: 'File ID from list_assets or upload_asset' },
    required: ['id'],
    run({ brand }, args) {
      const asset = brand.assets.find((a) => a.id === args.id)
      check(asset, 'Missing file.', 404)
      const { id, name, type, size } = asset
      return { id, name, type, size }
    },
  },
  list_assets: {
    description:
      'List existing brand library files, including logos, images, videos and fonts. Check before uploading. Use returned IDs with get_asset to download originals or prepare_identity for visual identity.',
    write: false,
    fields: { cursor: 'Last asset ID from nextCursor', query: 'Filter filenames by text' },
    run({ brand }, args) {
      const query = args.query?.trim().toLowerCase()
      const assets = brand.assets.filter((a) => !query || a.name.toLowerCase().includes(query))
      const start = args.cursor ? assets.findIndex((a) => a.id === args.cursor) + 1 : 0
      check(!args.cursor || start, 'Invalid asset cursor.')
      const items = assets.slice(start, start + 50).map(({ id, name, type, size }) => ({
        id,
        name,
        type,
        size,
        canUseAsLogo: canUseAsLogo({ type }),
        ...(canUseAsFont({ type }) && { font: fontAssetName({ name }) }),
      }))
      return { assets: items, ...(start + items.length < assets.length && { nextCursor: items.at(-1)!.id }) }
    },
  },
  upload_asset: {
    description:
      'Save one authorized starter file to the brand library. Supply a direct public HTTPS url (up to 16 MiB, no redirects) or base64 and type (up to 512 KiB). PNG, JPEG, WebP, MP4, WebM, WOFF, WOFF2, OTF or TTF. Flat SVG logos with solid paths up to 64 KiB are saved as PNG. Reuse requestId on retries. Returns the new asset ID.',
    write: true,
    fields: {
      name: 'Filename with extension',
      url: 'Direct public HTTPS file URL',
      base64: 'Standard base64 file bytes without data URL prefix',
      type: 'MIME type, required with base64',
    },
    required: ['name', 'requestId'],
    run() {
      throw new Error('Use the hosted file gateway.')
    },
  },
}
