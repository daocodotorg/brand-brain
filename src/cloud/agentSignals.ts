import { isArchived, recordSignal, resolveRecord } from '../domain/knowledge.js'
import { check, str, type Args, type Brand, type Context, type Entry, type Tool } from '../domain/types.js'

const fields = {
  title: 'Short title, up to 200 characters',
  body: 'One line of up to 600 characters. Include measured zeros, omit unknowns.',
  source: 'Source name or public HTTP(S) URL without credentials, query or fragment',
  externalId: 'Stable item ID at this source. Kept out of other agents’ briefs.',
  observedAt: 'Actual observation date (UTC) or ISO time with timezone',
  expiresAt: 'Defaults to 90 days after observation. Same-date corrections retain expiry.',
  tags: 'array: Up to 20 topic tags for this revision. Omit for none.',
  share:
    'boolean: Include this revision in other authorized agents’ briefs for this brand. Defaults to false.',
  baseVersion: 'number: To correct or stop sharing, resend with the current version and a new requestId.',
}

const credential = /\b(?:bearer\s+|db[bm]_|sk-[\w-]{12}|ghp_[\w]{12}|xox[baprs]-|eyJ[\w-]+\.[\w-]+\.)/i
const assignment = /(?:^|[\W_])(?:authorization|password|secret|token|api[_ -]?key)\s*[:=]/i

function line(input: unknown, label: string, limit: number) {
  const value = str(input, label, limit)
  check(
    !/[\x00-\x1f\x7f\u2028\u2029\uD800-\uDFFF{}@]|^\[|^\x60{3}/u.test(value) &&
      !credential.test(value) &&
      !assignment.test(value),
    'Use a one-line summary without raw reports, identities or credentials.',
  )
  for (const word of value.split(/\s+/)) {
    if (!word.includes('://') && !/^(?:data|javascript|file|blob):/i.test(word)) continue
    check(
      /^https?:\/\//i.test(word) && !/[?#\\]/.test(word) && URL.canParse(word),
      'Use a plain HTTP(S) URL without credentials, parameters or fragments.',
    )
  }
  return value
}

// Apply the same constraints at the read boundary. Only these selected fields can reach a peer.
function summary(input: Args) {
  const { tags = [] } = input
  check(Array.isArray(tags) && tags.length <= 20, 'Invalid tags')
  return {
    title: line(input.title, 'title', 200),
    body: line(input.body, 'body', 600),
    source: line(input.source, 'source', 500),
    tags: tags.map((tag) => line(tag, 'tag', 60)),
  }
}

// Only the server can mark a revision as a hosted observation. Portable imports drop this field.
// Never fall back to a previously shared version after a correction, human edit or restore.
function current(brand: Brand, entry: Entry, now: string) {
  if (!entry.signal || isArchived(entry, now)) return
  const r = resolveRecord(entry, now)
  if (
    r?.agentSignal?.brandId === brand.id &&
    r.version === entry.version &&
    r.change === 'signal' &&
    r.section === 'learnings' &&
    r.author?.kind === 'agent' &&
    r.source === entry.source &&
    typeof r.signal?.externalId === 'string' &&
    r.signal.externalId === entry.signal?.externalId &&
    !r.signal.externalId.startsWith('work-result/')
  )
    return r
}

function target({ brand, actor, now }: Context, args: Args) {
  check(args.brandId === brand.id, 'Brand unavailable', 403)
  check(actor.kind === 'agent' && actor.role === 'editor', 'Agent write access required.', 403)
  check(
    Object.keys(args).every((k) => k === 'brandId' || k === 'requestId' || Object.hasOwn(fields, k)),
    'Only selected observation fields are accepted.',
  )
  str(args.requestId, 'request ID', 150)
  const selected = summary(args)
  const externalId = line(args.externalId, 'externalId', 300)
  check(!externalId.startsWith('work-result/'), 'Use record_result for publication results.', 403)
  const matches = brand.entries.filter(
    (e) => e.source === selected.source && e.signal?.externalId === externalId,
  )
  const [entry] = matches
  if (entry) {
    check(
      matches.length === 1 && current(brand, entry, now)?.author.id === actor.id,
      'This observation is unavailable to this connection.',
      403,
    )
    check(!entry.locked, 'This record is locked. Only an owner can change it', 403)
  }
  return { entry, selected, externalId }
}

// Call after matching the receipt hash and rechecking the live brand grant. A newer correction
// by this writer is fine. Replaying a receipt must never apply the original sharing decision again.
export function checkSignalRetry(ctx: Context, args: Args) {
  check(target(ctx, args).entry, 'Observation unavailable.', 409)
}

export const hostedSignalTool: Tool = {
  write: true,
  keywords: 'research SEO AEO search visibility observation finding evidence share learnings',
  description:
    'Save a sourced summary to Learnings as untrusted evidence. No review, publication or guidance change. Never send raw reports, identities or credentials.',
  fields,
  required: ['title', 'body', 'source', 'externalId', 'observedAt', 'requestId'],
  run(ctx, args) {
    const { entry, selected, externalId } = target(ctx, args)
    const { share = false, baseVersion } = args
    check(typeof share === 'boolean', 'Invalid share')
    if (baseVersion !== undefined) {
      check(Number.isSafeInteger(baseVersion) && baseVersion > 0, 'Invalid baseVersion')
      check(entry, 'No matching observation to correct.', 409)
    }
    const observedAt = str(args.observedAt, 'observedAt', 64)
    const expiresAt = args.expiresAt === undefined ? undefined : str(args.expiresAt, 'expiresAt', 64)
    const { id, version, status } = recordSignal(
      ctx,
      { ...selected, externalId, observedAt, expiresAt, baseVersion },
      { share },
    )
    return { id, version, status }
  },
}

/** For get_brief only, after authenticating the reader and checking its grant on this brand.
 * The brief builder handles relevance, expiry (including freshness gaps) and the token budget.
 */
export function agentSignals(brand: Brand, agentId: string, now: string): Entry[] {
  if (!agentId) return []
  return brand.entries.flatMap((entry) => {
    const r = current(brand, entry, now)
    if (!r?.signal || (r.author.id !== agentId && r.agentSignal?.share !== true)) return []
    const { observedAt, expiresAt, externalId } = r.signal
    try {
      return [
        {
          ...summary(r),
          id: entry.id,
          version: r.version,
          section: 'learnings' as const,
          effectiveFrom: r.effectiveFrom,
          updatedAt: r.recordedAt,
          signal: { observedAt, expiresAt, ...(r.author.id === agentId && { externalId }) },
        },
      ]
    } catch {
      // A malformed stored summary must not reach the brief or block the rest of the Book.
      return []
    }
  })
}
