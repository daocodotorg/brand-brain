import { reserve } from './agentSafety'
import { allowance as usageLimit } from '../src/domain/agentSafety.js'
import { lookup, ticket, put } from './tickets'
import { inviteOnly, mcpAuthorization } from './mcpOAuth'
import { learningOptions } from '../src/domain/learningSetup.js'
import { checkResultRetry } from '../src/domain/outcomes.js'
import {
  checkMedia,
  checkSingleUpload,
  maxMediaParts,
  mediaPartSize,
  previewBrandLimit,
  singleUploadLimit,
} from '../src/cloud/mediaRules.js'
import { assetBytes, GiB, maxStorageGiB, quotaMessage, storageWarning } from '../src/domain/storage.js'
import { inspectMedia } from '../src/cloud/inspectMedia.js'
import { ConvexError, v } from 'convex/values'
import { agentDispatch, activeAgents, authenticateAgent, libraryPrincipal, mediaPrincipal } from './agents'
import { internalMutation, type MutationCtx } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { check, str, type Brand, type Actor, type Args } from '../src/domain/types'
import type { VisibilityCheck } from '../src/domain/visibilityChecks'
import { empty } from '../src/domain/empty'
import { requireMediaTask, finishMediaTask, checkMediaKind } from '../src/domain/mediaRequests'
import { moduleKeys } from '../src/domain/modules'
import { checkDecisionRetry, reviewView, resetEditorApprovals } from '../src/domain/reviews'
import { releaseAgent, visibleMessages } from '../src/domain/work'
import { context, tools } from '../src/server/catalog'
import { singleRange } from '../src/server/mediaResponse.js'

type Db = MutationCtx['db']
const minute = 60_000
const contentLimit = 3_500_000
const uploadLifetime = 30 * minute
const encoder = new TextEncoder()
async function invite(db: Db, d: Args, consume = false) {
  const info = await ticket(db, 'invite:' + d.invite, consume)
  check(
    info && info.purpose === d.purpose && (!info.address || !d.address || info.address === d.address),
    'Check your invitation and email, or ask for a new invitation.',
    403,
  )
  return info
}
export const inviteOwner = internalMutation({
  args: { address: v.string(), hash: v.string() },
  handler: async ({ db }, args) => {
    check(
      [args.address, args.hash].every((s) => /^[a-f0-9]{64}$/.test(s)),
      'Use SHA-256 digests.',
    )
    await put(db, 'invite:' + args.hash, { purpose: 'owner', address: args.address }, 1440 * minute)
  },
})
async function discardUpload({ db, storage }: MutationCtx, upload: Doc<'mediaUploads'>) {
  for (const part of upload.parts) await storage.delete(part)
  await db.delete(upload._id)
}

export const clean = internalMutation({
  args: {},
  handler: async (ctx) => {
    const { db } = ctx
    const abandoned = await db
      .query('mediaUploads')
      .withIndex('expiry', (q) => q.lte('expires', Date.now()))
      .take(32)
    // Bound storage deletes even when every abandoned file was nearly 1 GiB.
    let remaining = maxMediaParts
    for (const upload of abandoned) {
      if (upload.parts.length > remaining) break
      await discardUpload(ctx, upload)
      remaining -= upload.parts.length
    }
    const expired = await db
      .query('tickets')
      .withIndex('expiry', (q) => q.lte('expires', Date.now()))
      .take(500)
    const old = await db
      .query('requests')
      .withIndex('by_creation_time', (q) => q.lt('_creationTime', Date.now() - 30 * 86400000))
      .take(200)
    for (const row of [...expired, ...old]) await db.delete(row._id)
  },
})

const findPerson = (db: Db, email: string) =>
  db
    .query('people')
    .withIndex('email', (q) => q.eq('email', email))
    .unique()
const member = (db: Db, person: Id<'people'>, brand: string) =>
  db
    .query('memberships')
    .withIndex('member', (q) => q.eq('person', person).eq('brand', brand))
    .unique()
const summary = (db: Db, key: string) =>
  db
    .query('brands')
    .withIndex('key', (q) => q.eq('key', key))
    .unique()
const parts = (db: Db, brand: string) =>
  db
    .query('brandParts')
    .withIndex('part', (q) => q.eq('brand', brand))
    .collect()
async function read(db: Db, id: string) {
  const [chunks, installations] = await Promise.all([
    parts(db, id),
    db
      .query('moduleInstallations')
      .withIndex('by_brand_module', (q) => q.eq('brandId', id))
      .collect(),
  ])
  const {
    visibilityHistory,
    ...brand
  }: Brand & {
    visibilityHistory?: { installationId: string; checks: VisibilityCheck[] }
  } = JSON.parse(chunks.map((row) => row.json).join(''))
  check(brand.id === id, 'Workspace unavailable.', 500)
  // Legacy inline settings are read until the next successful write. A stored
  // disconnection always wins over a stale inline copy.
  for (const { module, version, installationId, settings } of installations) {
    brand.modules ??= {}
    brand.modules[module] = installationId
      ? { id: installationId, version, ...(settings && { [module]: settings }) }
      : { version }
  }
  const search = brand.modules?.search
  if (search?.id && search.id === visibilityHistory?.installationId)
    search.visibilityChecks = visibilityHistory.checks
  return { brand, chunks, installations }
}

type Workspace = Awaited<ReturnType<typeof read>>

const reservations = (db: Db, id: string) =>
  db
    .query('mediaUploads')
    .withIndex('by_brand', (q) => q.eq('brand', id))
    .filter((q) => q.gt(q.field('expires'), Date.now()))
    .collect()

type Installation = Omit<Doc<'moduleInstallations'>, '_id' | '_creationTime'>

const allowance = (row: Doc<'brands'> | null) => row?.storageGiB ?? previewBrandLimit / GiB
const latestRequest = (db: Db, brand: string) =>
  db
    .query('storageRequests')
    .withIndex('brand', (q) => q.eq('brand', brand))
    .order('desc')
    .first()

function requestStatus({ _id, totalGiB, status }: Doc<'storageRequests'>) {
  return { id: _id, totalGiB, status }
}

function checkTotal(total: number) {
  check(Number.isInteger(total) && total > 0 && total <= maxStorageGiB, 'Enter a whole number of GB.')
}

// Quota changes require an operator. The legacy request table stays readable.
export const increaseStorage = internalMutation({
  args: { brandId: v.string(), totalGiB: v.number() },
  handler: async ({ db }, { brandId, totalGiB }) => {
    checkTotal(totalGiB)
    const row = await summary(db, brandId)
    check(row, 'Unknown brand.')
    check(totalGiB >= allowance(row), 'Cannot reduce the storage limit.')
    await db.patch(row._id, { storageGiB: totalGiB })
  },
})

function usage(
  brand: Brand,
  documentBytes: number,
  installations: Installation[],
  pending: Doc<'mediaUploads'>[],
  row: Doc<'brands'> | null,
) {
  // Settings live outside the chunked Book. Count only persisted fields, never
  // the owner-only service details or the second copy of visibility history.
  const moduleBytes = installations.reduce(
    (bytes, { brandId, module, version, installationId, settings }) =>
      bytes +
      encoder.encode(JSON.stringify({ brandId, module, version, installationId, settings })).byteLength,
    0,
  )
  return {
    used: documentBytes + moduleBytes + assetBytes(brand),
    limit: allowance(row) * GiB,
    reserved: pending.reduce((total, item) => total + item.file.size, 0),
    documentBytes,
    documentLimit: contentLimit,
  }
}

function storedUsage(
  { brand, chunks, installations }: Workspace,
  pending: Doc<'mediaUploads'>[],
  row: Doc<'brands'> | null,
) {
  const bytes = chunks.reduce((total, part) => total + encoder.encode(part.json).byteLength, 0)
  return usage(brand, bytes, installations, pending, row)
}

function checkCapacity({ used, reserved, limit }: ReturnType<typeof usage>, extra = 0) {
  check(used + reserved + extra <= limit, quotaMessage(limit), 413)
}

async function save(db: Db, { brand, chunks: old, installations }: Workspace, create = false) {
  if (!create) brand.version++
  const { modules, ...book } = brand
  // Checks change independently of settings. Keep them in the size-limited,
  // chunked brand content, scoped to this particular Search installation.
  const search = modules?.search
  const visibilityHistory =
    search?.id && search.visibilityChecks?.length
      ? { installationId: search.id, checks: search.visibilityChecks }
      : undefined
  const json = JSON.stringify({ ...book, agents: [], visibilityHistory })
  const documentBytes = encoder.encode(json).byteLength
  check(
    documentBytes < contentLimit,
    'Brand text, history and file details must stay below the 3.5 MB document content limit.',
    413,
  )
  const records = moduleKeys.flatMap((module) => {
    const state = modules?.[module]
    return state
      ? [
          {
            brandId: brand.id,
            module,
            version: state.version,
            ...(state.id && { installationId: state.id, settings: state[module] }),
          },
        ]
      : []
  })
  // All writes, including module edits, compete with active uploads. The
  // committing upload has already exchanged its reservation for an asset.
  const [row, pending] = await Promise.all([summary(db, brand.id), reservations(db, brand.id)])
  checkCapacity(usage(brand, documentBytes, records, pending, row))
  if (row) await db.patch(row._id, { name: brand.name })
  else await db.insert('brands', { key: brand.id, name: brand.name, createdAt: brand.createdAt })
  // Connections, Book changes, Work, Reviews and the command receipt commit
  // together. Only connect, disconnect and settings changes advance a version.
  for (const record of records) {
    const prior = installations.find((i) => i.module === record.module)
    if (prior?.version === record.version) continue
    // Keep the version after disconnect so a delayed connect cannot re-enable it.
    if (prior) await db.replace(prior._id, record)
    else await db.insert('moduleInstallations', record)
  }
  // Bound each UTF-8 document, without splitting surrogate pairs.
  let part = 0
  for (let start = 0; start < json.length; part++) {
    let end = Math.min(json.length, start + 200000)
    if (/[\uD800-\uDBFF]/.test(json[end - 1])) end--
    const slice = json.slice(start, end)
    if (!old[part]) await db.insert('brandParts', { brand: brand.id, part, json: slice })
    else if (old[part].json !== slice) await db.patch(old[part]._id, { json: slice })
    start = end
  }
  for (const extra of old.slice(part)) await db.delete(extra._id)
}

async function grant(db: Db, person: Id<'people'>, d: Args) {
  const invitation = await invite(db, d, true)
  if (invitation.purpose === 'owner') {
    check(invitation.address === d.address, 'Use your invited email.', 403)
    const brand = empty(d.brand)
    await save(db, { brand, chunks: [], installations: [] }, true)
    await db.insert('memberships', { person, brand: brand.id, role: 'owner' })
    return { id: brand.id, name: brand.name }
  }
  const { brand, role } = invitation
  const prior = await member(db, person, brand)
  const workspace = await read(db, brand)
  const state = workspace.brand
  if (!prior) await db.insert('memberships', { person, brand, role })
  else if (prior.role === 'viewer' && role === 'editor') await db.patch(prior._id, { role })
  if (role === 'editor' && (!prior || prior.role === 'viewer')) resetEditorApprovals(state)
  const name = (await db.get(person))!.name
  context(state, { id: person, name, kind: 'person', role }).event('member.invitation_accepted', name)
  await save(db, workspace)
  return { id: brand, name: state.name }
}

async function writeMedia(ctx: MutationCtx, actor: Actor, id: string, op: string, d: Args) {
  const { db, storage } = ctx
  const person = actor.id as Id<'people'> | Id<'agents'>
  const task: Doc<'mediaUploads'>['task'] = actor.kind === 'agent' ? d.task : undefined
  const library = !!task || d.library === true
  check(library, 'Choose a file or media request.', 403)
  const sameScope = (row: Pick<Doc<'mediaUploads'>, 'task' | 'installationId'>) =>
    (row.installationId === undefined) === library &&
    row.task?.workId === task?.workId &&
    row.task?.version === task?.version
  if (op !== 'asset:cancel')
    check(actor.role === 'owner' || actor.role === 'editor', 'This brand is read-only.', 403)
  let upload: Doc<'mediaUploads'> | undefined
  if (op === 'asset:part' || op === 'asset:cancel') {
    const uploadId = db.normalizeId('mediaUploads', d.uploadId)
    const row = uploadId && (await db.get(uploadId))
    if (!row) {
      // The last response can be lost even after the transaction has committed.
      // Match the exact final bytes and never append or charge for them twice.
      const done = uploadId && (await ticket(db, 'media:' + uploadId))
      check(
        done && done.brand === id && done.person === person && sameScope(done),
        'Upload unavailable.',
        404,
      )
      if (op === 'asset:cancel') return { asset: done.asset }
      check(done.index === d.index && done.hash === d.hash, 'Upload already completed.', 409)
      return done.asset
    }
    check(row.brand === id && row.person === person && sameScope(row), 'Upload unavailable.', 404)
    if (op === 'asset:cancel') {
      await discardUpload(ctx, row)
      return { ok: true }
    }
    check(row.expires > Date.now(), 'Upload expired. Try again.', 410)
    upload = row
  }

  // Match the same live assignment for every part, including the final commit.
  const assigned = task ? await read(db, id) : null
  if (assigned && task) {
    const work = requireMediaTask(context(assigned.brand, actor), task.workId, task.version)
    checkMediaKind(work, upload?.file ?? { type: d.type, size: d.size })
  }
  let blobs: Id<'_storage'>[] = []
  if (upload) {
    const { file } = upload
    check(d.index === upload.parts.length, 'Unexpected file part.', 409)
    const offset = d.index * mediaPartSize
    const bytes = d.bytes
    check(
      bytes instanceof ArrayBuffer && bytes.byteLength === Math.min(mediaPartSize, file.size - offset),
      'Invalid part size.',
    )
    const header = inspectMedia(file, new Uint8Array(bytes), offset, upload.header)
    // Store one bounded part in the same mutation as its reference. Rollback
    // removes both, including when a final workspace write fails.
    const part = await storage.store(new Blob([bytes], { type: file.type }))
    blobs = [...upload.parts, part]
    if (offset + bytes.byteLength < file.size) {
      await db.patch(upload._id, { parts: blobs, header, expires: Date.now() + uploadLifetime })
      return { received: offset + bytes.byteLength }
    }
  }

  const workspace = assigned ?? (await read(db, id))
  const { brand } = workspace
  const file = upload?.file ?? { name: d.name, type: d.type, size: d.size }
  if (upload || op === 'asset:begin') {
    checkMedia(file, !!d.assetAgentHash)
    check(d.assetAgentHash || file.size > singleUploadLimit, 'Use a single upload for files up to 4 MiB.')
  } else checkSingleUpload(file)

  if ((task || d.assetAgentHash) && (op === 'asset:prepare' || op === 'asset:begin')) {
    await reserve(db, [
      usageLimit('uploads:agent:' + actor.id, 12),
      usageLimit('uploads:brand:' + id, 36),
      usageLimit('uploadBytes:brand:' + id, 4 * 1024 ** 3, file.size, 3600000),
    ])
  }
  const pending = upload ? [] : await reservations(db, id)
  // A single assignment may reserve space for one output. An abandoned
  // transfer cannot consume the entire brand allowance through retries.
  if (task && !upload)
    check(
      !pending.some((row) => row.person === person && sameScope(row)),
      'This request already has an upload in progress. Cancel it or wait for it to expire.',
      409,
    )
  if (op === 'asset:prepare' || op === 'asset:begin')
    checkCapacity(storedUsage(workspace, pending, await summary(db, id)), file.size)
  if (op === 'asset:prepare') return null
  if (op === 'asset:begin') {
    // Bound the reservation scan independently of the much larger byte quota.
    check(pending.length < 32, 'Wait for another upload to finish or cancel it.', 429)
    const uploadId = await db.insert('mediaUploads', {
      person,
      brand: id,
      ...(task && { task }),
      file,
      parts: [],
      expires: Date.now() + uploadLifetime,
    })
    return { uploadId }
  }

  check((upload?.installationId ?? d.installationId) == null, 'The upload context changed. Try again.', 409)
  if (upload) {
    await db.delete(upload._id)
  } else {
    const stored = await db.system.get('_storage', d.storageId)
    check(
      stored && stored.size === file.size && stored.contentType === file.type,
      'Inconsistent upload.',
      409,
    )
    blobs = [stored._id]
  }

  const assetId = crypto.randomUUID()
  const asset = { id: assetId, key: id + '/' + assetId, ...file }
  await db.insert('assetBlobs', {
    brand: id,
    assetId,
    storageId: blobs[0],
    ...(upload && { multipart: { size: file.size, partSize: mediaPartSize, remaining: blobs.slice(1) } }),
  })
  brand.assets.unshift(asset)
  const actorContext = context(brand, actor)
  actorContext.event('asset.uploaded', asset.name)
  if (task) finishMediaTask(actorContext, task.workId, task.version, asset)
  await save(db, workspace)
  if (upload)
    await put(
      db,
      'media:' + upload._id,
      {
        brand: id,
        person,
        ...(task && { task }),
        index: d.index,
        hash: d.hash,
        asset,
      },
      10 * minute,
    )
  return asset
}

// Fixed one-minute windows live in the shared ticket store across workers.
// Return a delay instead of throwing so a rejected connection still counts
// against the IP budget in the same transaction.
async function rateLimit(db: Db, bucket: string, limit: number) {
  const key = 'rate:' + bucket
  const row = await lookup(db, key)
  if (!row || row.expires <= Date.now()) await put(db, key, 1, minute)
  else if (row.value < limit) await db.patch(row._id, { value: row.value + 1 })
  else return Math.ceil((row.expires - Date.now()) / 1000)
  return 0
}

async function limitMcp(db: Db, { ip, hash }: Args) {
  // Bound all traffic before checking a credential, including concurrent
  // sessions behind one proxy. Keep the original 60/minute for failed auth.
  const wait = await rateLimit(db, 'mcp-ip:' + ip, 600)
  if (wait) return wait
  const anonymous = 'mcp-anonymous:' + ip
  const anonymousLimit = 60
  if (!hash) return rateLimit(db, anonymous, anonymousLimit)
  const failures = await lookup(db, 'rate:' + anonymous)
  if (failures && failures.expires > Date.now() && failures.value >= anonymousLimit)
    return Math.ceil((failures.expires - Date.now()) / 1000)

  // Only a live connection with a current issuer gets its own budget.
  // This grants no access. The MCP endpoint still authenticates the POST.
  let agent
  try {
    agent = await authenticateAgent(db, hash)
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status !== 401 && status !== 403) throw error
    return rateLimit(db, anonymous, anonymousLimit)
  }
  // The ID stays the same across token refreshes and changes of IP.
  const denied = await rateLimit(db, 'mcp-agent:' + agent._id, 240)
  return denied || rateLimit(db, 'owner-requests:' + agent.person, 1200)
}

async function dispatch(mutation: MutationCtx, op: string, d: Args): Promise<any> {
  const { db } = mutation
  if (op.startsWith('mcp:'))
    return mcpAuthorization(mutation, op, d, {
      learning: async (id) => learningOptions((await read(db, id)).brand),
      agent: (operation, data) => agentDispatch(mutation, operation, data, { read, save }),
      async createBrand(person, name) {
        const brand = empty(name)
        await save(db, { brand, chunks: [], installations: [] }, true)
        await db.insert('memberships', { person, brand: brand.id, role: 'owner' })
        return brand.id
      },
    })
  if (op.startsWith('agent:')) return agentDispatch(mutation, op, d, { read, save })
  if (op === 'limitMcp') return limitMcp(db, d)
  if (op === 'limit') {
    check(!(await rateLimit(db, d.bucket, d.limit)), 'Too many attempts. Try again in a minute.', 429)
    return true
  }
  if (op === 'request') {
    if (
      !(await db
        .query('requests')
        .withIndex('email', (q) => q.eq('email', d.email))
        .unique())
    )
      await db.insert('requests', { email: d.email })
    return { ok: true }
  }
  if (op === 'check') {
    await invite(db, d)
    return { ok: true }
  }
  // Recheck in the writing transaction, including codes issued before a policy change.
  if (d.purpose === 'signup' && (op === 'send' || op === 'verify'))
    check(!inviteOnly(), 'Use an invitation to create your account.', 403)
  if (op === 'send') {
    if (d.purpose === 'signup') check(await ticket(db, 'mcp-flow:' + d.invite), 'Connection expired.', 403)
    else if (d.purpose !== 'login') await invite(db, d)
    else if (!(await findPerson(db, d.email))) return false
    if (await ticket(db, 'wait:' + d.address)) return false
    await reserve(db, [usageLimit('mail:' + d.address, 10, 1, 3600000)])
    await put(db, 'wait:' + d.address, true, minute)
    await put(db, 'code:' + d.binding, { hash: d.hash, attempts: 0 }, 10 * minute)
    return true
  }
  if (op === 'verify') {
    const row = await lookup(db, 'code:' + d.binding)
    if (!row || row.expires <= Date.now() || row.value.attempts >= 5) return null
    if (row.value.hash !== d.hash) {
      await db.patch(row._id, { value: { ...row.value, attempts: row.value.attempts + 1 } })
      return null
    }
    await db.delete(row._id)
    if (d.purpose === 'owner') {
      await put(db, 'proof:' + d.proof, d.binding, 15 * minute)
      return true
    }
    const existing = await findPerson(db, d.email)
    if (d.purpose === 'login') return existing ? { person: existing._id } : null
    const person =
      existing?._id ?? (await db.insert('people', { email: d.email, name: str(d.name, 'name', 100) }))
    if (d.purpose === 'signup') {
      check(await ticket(db, 'mcp-flow:' + d.invite), 'Connection expired.', 403)
      return { person }
    }
    return { person, brand: await grant(db, person, d) }
  }
  if (op === 'enroll') {
    check((await ticket(db, 'proof:' + d.proof, true)) === d.binding, 'Verify your email again.', 401)
    const existing = await findPerson(db, d.email)
    const person =
      existing?._id ?? (await db.insert('people', { email: d.email, name: str(d.name, 'name', 100) }))
    const brand = await grant(db, person, d)
    const request = await db
      .query('requests')
      .withIndex('email', (q) => q.eq('email', d.email))
      .unique()
    if (request) await db.delete(request._id)
    return { person, brand }
  }
  if (op === 'person') {
    const user = await db.get(d.id as Id<'people'>)
    return user
      ? { id: user._id, email: user.email ?? null, name: user.name, emailVerified: !!user.email }
      : null
  }
  if (op === 'issue') {
    check(await db.get(d.person as Id<'people'>), 'Account unavailable.', 401)
    await put(db, 'session:' + d.hash, { person: d.person, expires: d.expires }, d.expires - Date.now())
    return true
  }
  if (op === 'session' || op === 'logout') return ticket(db, 'session:' + d.hash, op === 'logout')
  if (op === 'oauth') {
    if (d.value.invite) await invite(db, { purpose: 'join', invite: d.value.invite })
    await put(db, 'oauth:' + d.key, d.value, 10 * minute)
    return true
  }
  if (op === 'consume') return ticket(db, 'oauth:' + d.key, true)
  if (op === 'identity') {
    const found = await db
      .query('identities')
      .withIndex('account', (q) => q.eq('provider', d.provider).eq('subject', d.subject))
      .unique()
    let person = found?.person
    if (d.link) {
      const session = await ticket(db, 'session:' + d.link)
      check(session && session.person === d.person, 'Session expired.', 401)
      check(!person || person === d.person, 'Already linked.', 409)
      person = session.person
    } else if (!person) {
      check(
        d.invite || (!inviteOnly() && d.mcpFlow && (await ticket(db, 'mcp-flow:' + d.mcpFlow))),
        'Unlinked account.',
        404,
      )
      if (d.email) check(!(await findPerson(db, d.email)), 'Sign in before linking this account.', 409)
      person = await db.insert('people', { name: d.name, email: d.email })
    }
    check(person, 'Account unavailable.', 401)
    if (!found) {
      check(
        !(await db
          .query('identities')
          .withIndex('person', (q) => q.eq('person', person!).eq('provider', d.provider))
          .unique()),
        'Already linked.',
        409,
      )
      await db.insert('identities', { person, provider: d.provider, subject: d.subject })
    }
    if (d.invite) return { person, brand: await grant(db, person, { purpose: 'join', invite: d.invite }) }
    return { person }
  }

  if (op.startsWith('asset:') && d.assetAgentHash) {
    check(
      ['asset:authorize', 'asset:begin', 'asset:part', 'asset:cancel'].includes(op),
      'Unknown file operation.',
      403,
    )
    const agent = await libraryPrincipal(db, d.assetAgentHash, d.brandId, 'upload_asset')
    const request = 'upload:' + str(d.requestId, 'request ID', 150)
    const receipt = await db
      .query('receipts')
      .withIndex('request', (q) => q.eq('brand', agent.brand).eq('person', agent._id).eq('request', request))
      .unique()
    if (receipt && op !== 'asset:cancel') {
      check(receipt.hash === d.commandHash, 'Request ID already used', 409)
      check(op === 'asset:authorize', 'Upload completed. Retry with the same requestId.', 409)
      return JSON.parse(receipt.result)
    }
    if (op === 'asset:authorize') {
      await reserve(db, [
        usageLimit('assetAttempts:agent:' + agent._id, 36),
        usageLimit('assetAttempts:brand:' + agent.brand, 108),
      ])
      return null
    }
    const result = await writeMedia(
      mutation,
      { id: agent._id, name: agent.name, kind: 'agent', role: 'editor' },
      agent.brand,
      op,
      { ...d, task: undefined, library: true },
    )
    if (!('id' in result)) return result
    const { id, name, size, type } = result
    const asset = { id, name, size, type }
    await db.insert('receipts', {
      brand: agent.brand,
      person: agent._id,
      request,
      hash: d.commandHash,
      result: JSON.stringify(asset),
    })
    return asset
  }

  const mediaAgent =
    op.startsWith('asset:') && d.agentHash ? await mediaPrincipal(db, d.agentHash, d.brandId) : undefined
  if (mediaAgent)
    check(d.task?.workId && Number.isSafeInteger(d.task.version), 'Media request required.', 403)
  // Resolve the single-file grant on every read, including each streamed part.
  // Revocation, expiry or a permission downgrade invalidates outstanding URLs.
  let downloadAgent
  if (d.downloadHash && (op === 'asset:metadata' || op === 'asset:resolve')) {
    const grant = await ticket(db, 'download:' + d.downloadHash)
    check(
      grant && grant.brandId === d.brandId && grant.assetId === d.assetId,
      'Invalid or expired file link.',
      403,
    )
    downloadAgent = await libraryPrincipal(db, grant.hash, d.brandId, 'get_asset')
    check(downloadAgent._id === grant.agentId, 'Invalid file link.', 403)
  }
  const person = downloadAgent?.person ?? mediaAgent?.person ?? (d.person as Id<'people'>)
  const user = await db.get(person)
  check(user, 'Sign in to continue', 401)
  const who = { id: person, kind: 'person' as const, name: user.name }
  if (op === 'connections' || op === 'unlink') {
    const links = await db
      .query('identities')
      .withIndex('person', (q) => q.eq('person', person))
      .collect()
    if (op === 'unlink') {
      const link = links.find((l) => l.provider === d.provider)
      check(
        (user.email && d.emailEnabled) ||
          links.some((l) => l.provider !== d.provider && d.enabled.includes(l.provider)),
        'Keep another method connected.',
        409,
      )
      if (link) await db.delete(link._id)
      return { ok: true }
    }
    return { linked: links.map((l) => l.provider), email: user.email ?? null, password: false }
  }
  if (op === 'me') {
    const access = await db
      .query('memberships')
      .withIndex('member', (q) => q.eq('person', person))
      .collect()
    const brands = await Promise.all(
      access.map(async (a) => ({ id: a.brand, name: (await summary(db, a.brand))!.name, role: a.role })),
    )
    return { actor: who, brands }
  }
  if (op === 'join') return grant(db, person, { purpose: 'join', invite: d.invite })
  const id = str(d.brandId, 'brand', 128)
  const access = await member(db, person, id)
  check(access, 'Brand unavailable', 403)
  const actor: Actor = mediaAgent
    ? { id: mediaAgent._id, name: mediaAgent.name, kind: 'agent', role: 'editor' }
    : { ...who, role: access.role }
  if (op === 'asset:metadata' || op === 'asset:resolve') {
    const assigned = mediaAgent ? await read(db, id) : null
    if (assigned) {
      const work = requireMediaTask(context(assigned.brand, actor), d.task.workId, d.task.version)
      check(work.media.referenceIds.includes(d.assetId), 'Reference unavailable.', 403)
    }
    const row = await db
      .query('assetBlobs')
      .withIndex('by_brand_asset', (q) => q.eq('brand', id).eq('assetId', d.assetId))
      .unique()
    check(row, 'Missing file.', 404)
    // Recheck membership and the brand-scoped mapping on every part. For
    // multipart playback only resolve one ID, even for a full-file stream.
    let size = row.multipart?.size
    if (op === 'asset:metadata' || size === undefined) {
      const { brand } = assigned ?? (await read(db, id))
      const asset = brand.assets.find((item) => item.id === d.assetId)
      check(asset, 'Missing file.', 404)
      if (op === 'asset:metadata') return { ...asset, partSize: row.multipart?.partSize }
      size = asset.size
    }
    const partSize = row.multipart?.partSize ?? size
    const range = d.range ? singleRange(d.range, size) : { start: 0, end: size - 1 }
    check(
      range && Math.floor(range.start / partSize) === Math.floor(range.end / partSize),
      'Invalid range.',
      416,
    )
    if (mediaAgent || downloadAgent)
      await reserve(db, [
        usageLimit('downloadBytes:brand:' + id, 8 * 1024 ** 3, range.end - range.start + 1, 3600000),
      ])
    const index = Math.floor(range.start / partSize)
    const offset = index * partSize
    const storageId = index ? row.multipart?.remaining[index - 1] : row.storageId
    check(storageId, 'Missing file.', 404)
    return {
      storageId,
      size: Math.min(partSize, size - offset),
      start: range.start - offset,
      end: range.end - offset,
    }
  }
  if (['asset:prepare', 'asset:commit', 'asset:begin', 'asset:part', 'asset:cancel'].includes(op))
    return writeMedia(mutation, actor, id, op, d)
  if (op === 'invite') {
    check(actor.role === 'owner' && ['editor', 'viewer'].includes(d.role), 'Cannot invite', 403)
    await reserve(db, [usageLimit('invites:owner:' + person, 20), usageLimit('invites:brand:' + id, 20)])
    await put(db, 'invite:' + d.hash, { brand: id, role: d.role, purpose: 'join' }, 1440 * minute)
    return true
  }
  if (op === 'removeMember') {
    check(actor.role === 'owner', 'Owner access required.', 403)
    const target = db.normalizeId('people', str(d.memberId, 'member', 128))
    const membership = target && (await member(db, target, id))
    check(membership && membership.role !== 'owner', 'No removable member in this brand.', 404)
    const workspace = await read(db, id)
    const { brand } = workspace
    const ctx = context(brand, actor)
    await db.delete(membership._id)
    if (membership.role === 'editor') resetEditorApprovals(brand)
    releaseAgent(brand, membership.person, ctx.now)
    ctx.event('member.removed', (await db.get(membership.person))?.name ?? 'Member')
    try {
      await save(db, workspace)
    } catch (error) {
      // Capacity is checked before save writes anything. Keep the revocation even when full.
      if ((error as { status?: number }).status !== 413) throw error
      return {
        ok: true,
        warning: 'Access removed. Workspace full, so task and activity updates were skipped.',
      }
    }
    return { ok: true }
  }
  const members = await db
    .query('memberships')
    .withIndex('brand', (q) => q.eq('brand', id))
    .collect()
  const roster = await Promise.all(
    members.map(async (m) => {
      const p = (await db.get(m.person))!
      return {
        id: m.person,
        name: p.name,
        role: m.role,
        ...(actor.role === 'owner' && { email: p.email ?? null }),
      }
    }),
  )
  if (op === 'members') return roster
  const reviewers: Actor[] = roster
    .filter((m) => m.role !== 'viewer')
    .map(({ id, name, role }) => ({ id, name, role, kind: 'person' }))
  const workspace = await read(db, id)
  const { brand } = workspace
  const ctx = context(brand, actor, reviewers)
  if (op === 'view') {
    brand.agents = await activeAgents(db, brand, actor.role)
    brand.approvalCounts = {
      owners: reviewers.filter((r) => r.role === 'owner').length,
      editors: reviewers.filter((r) => r.role === 'editor').length,
    }
    brand.reviews = brand.reviews.map((r) => reviewView(ctx, r))
    brand.messages = visibleMessages(brand, actor)
    if (brand.personalReviews)
      brand.personalReviews = brand.personalReviews.filter((row) => row.personId === actor.id)
    const view = { brand, actor, asOf: ctx.now }
    if (actor.role === 'viewer') return view
    const [pending, row, request] = await Promise.all([
      reservations(db, id),
      summary(db, id),
      actor.role === 'owner' ? latestRequest(db, id) : null,
    ])
    const current = storedUsage(workspace, pending, row)
    if (actor.role === 'editor')
      return { ...view, storageWarning: storageWarning(current.used + current.reserved, current.limit) }
    return {
      ...view,
      contentUsage: { ...current, ...(request && { storageRequest: requestStatus(request) }) },
    }
  }
  check(
    op === 'tool' &&
      Object.hasOwn(tools, d.name) &&
      !['create_brand', 'list_brands', 'whoami'].includes(d.name),
    'Unknown operation',
    404,
  )
  const tool = tools[d.name]
  const args = d.args
  if (args.expectedActorId !== undefined)
    check(args.expectedActorId === actor.id, 'Your account changed. Reopen the settings link.', 403)
  const managed = d.name === 'manage_work' ? brand.work.find((w) => w.id === args.id) : undefined
  if (d.name === 'configure_learning') brand.agents = await activeAgents(db, brand, actor.role)
  else if (d.name === 'request_media' || managed?.media)
    brand.agents = (await activeAgents(db, brand)).filter((a) => a.media)
  else if (
    d.name === 'queue_brief' ||
    (d.name === 'create_work' && args.queueAgent === true) ||
    (managed && (args.action === 'queue_agent' || managed.brief || managed.agentQueue))
  )
    brand.agents = (await activeAgents(db, brand)).filter((a) => a.briefs)
  if (!tool.write) return tool.run(ctx, args)
  check(actor.role !== 'viewer', 'This brand is read-only', 403)
  const request = str(args.requestId, 'request ID', 150)
  const old = await db
    .query('receipts')
    .withIndex('request', (q) => q.eq('brand', id).eq('person', person).eq('request', request))
    .unique()
  if (old) {
    check(old.hash === d.hash, 'Request ID already used', 409)
    if (d.name === 'decide_review') checkDecisionRetry(ctx, args)
    if (d.name === 'record_result') checkResultRetry(ctx, args)
    return JSON.parse(old.result)
  }
  const result = tool.run(ctx, args) ?? null
  await save(db, workspace)
  await db.insert('receipts', { brand: id, request, person, hash: d.hash, result: JSON.stringify(result) })
  return result
}

export const execute = internalMutation({
  args: { op: v.string(), data: v.any() },
  handler: async (ctx, { op, data }): Promise<string> => {
    try {
      return JSON.stringify((await dispatch(ctx, op, data)) ?? null)
    } catch (error: any) {
      if (error.status) throw new ConvexError({ status: error.status, error: error.message })
      throw error
    }
  },
})
