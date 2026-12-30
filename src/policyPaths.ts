// Serve the same static documents under the original and current app-directory URLs.
const pages = new Map([
  ['/privacy', '/privacy.html'],
  ['/terms', '/terms.html'],
  ['/tos', '/terms.html'],
  ['/data-deletion', '/data-deletion.html'],
  ['/personal-data', '/data-deletion.html'],
])

export function policyPath(path: string) {
  return pages.get(path.replace(/\/$/, '')) ?? path
}
