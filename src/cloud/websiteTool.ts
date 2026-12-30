import { str, type Tool } from '../domain/types.js'

// Network access runs only in the HTTP gateway after authorization and metering.
export const extractBrandIdentity: Tool = {
  write: false,
  description:
    'Find candidate logo, images, videos, fonts, colors and headline on an authorized public brand website. Reads HTML and up to four same-origin CSS/JS files without executing scripts. Verify ownership and relevance before upload_asset. No files saved.',
  fields: { url: 'Direct public HTTPS page URL without redirects' },
  required: ['url'],
  run(_ctx, args) {
    return { url: str(args.url, 'website', 2048) }
  },
}
