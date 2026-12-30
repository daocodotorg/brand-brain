export async function api(path: string, body?: unknown, method?: string, headers?: Record<string, string>) {
  const raw = body instanceof FormData || body instanceof Blob
  const r = await fetch('/api/' + path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    body: raw ? body : JSON.stringify(body),
    headers: raw ? headers : { 'Content-Type': 'application/json', ...headers },
  })
  if (!r.ok) {
    const e = await r.json().catch(() => ({}))
    throw Object.assign(
      new Error(
        (e.error || 'Request failed. Try again.') +
          (r.status >= 500 && r.headers.has('X-Request-ID')
            ? ' Reference ' + r.headers.get('X-Request-ID')
            : ''),
      ),
      { status: r.status },
    )
  }
  return r.json()
}
export type Summary = { id: string; name: string; role: string }

export type ContentUsage = {
  used: number
  limit: number
  storageHost?: 'docker' | 'render' | 'railway' | 's3'
  reserved?: number
  documentBytes?: number
  documentLimit?: number
  storageRequest?: { id: string; totalGiB: number; status: 'pending' | 'approved' | 'declined' }
}

export function storageUsed(usage: ContentUsage) {
  return usage.used + (usage.reserved ?? 0)
}
