import { fontExtensions } from '../domain/identity'

export function fontUpload(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase()
  const mime = Object.entries(fontExtensions).find(([, ext]) => ext === extension)?.[0]
  return mime && mime !== file.type ? new File([file], file.name, { type: mime }) : file
}
