export { tagName, tagsOf, recordTags } from '../domain/book'

/** Imported documents are saved as "Document · Part". */
export function titleParts(title: string) {
  const at = title.indexOf(' · ')
  return at > 0 ? { document: title.slice(0, at).trim(), part: title.slice(at + 3).trim() } : undefined
}
