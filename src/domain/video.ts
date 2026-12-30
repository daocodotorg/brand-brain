export const videoExtensions = { 'video/mp4': 'mp4', 'video/webm': 'webm' } as const

export function isVideo(asset: { type: string }): boolean {
  return Object.hasOwn(videoExtensions, asset.type)
}
