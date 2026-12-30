import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

const role = v.union(v.literal('owner'), v.literal('editor'), v.literal('viewer'))
export default defineSchema({
  people: defineTable({ name: v.string(), email: v.optional(v.string()) }).index('email', ['email']),
  identities: defineTable({ provider: v.string(), subject: v.string(), person: v.id('people') })
    .index('account', ['provider', 'subject'])
    .index('person', ['person', 'provider']),
  memberships: defineTable({ person: v.id('people'), brand: v.string(), role })
    .index('member', ['person', 'brand'])
    .index('brand', ['brand']),
  brands: defineTable({
    key: v.string(),
    name: v.string(),
    createdAt: v.string(),
    storageGiB: v.optional(v.number()),
  }).index('key', ['key']),
  // Requests for a higher limit stay outside the metered document, even when storage is full.
  storageRequests: defineTable({
    brand: v.string(),
    person: v.id('people'),
    fromGiB: v.number(),
    totalGiB: v.number(),
    status: v.union(v.literal('pending'), v.literal('approved'), v.literal('declined')),
    reviewedAt: v.optional(v.number()),
  })
    .index('brand', ['brand'])
    .index('status', ['status']),
  brandParts: defineTable({ brand: v.string(), part: v.number(), json: v.string() }).index('part', [
    'brand',
    'part',
  ]),
  // The shared brand document and browser only know the logical file ID.
  assetBlobs: defineTable({
    brand: v.string(),
    assetId: v.string(),
    storageId: v.id('_storage'),
    // Existing files are a single blob. Record the layout for larger files
    // so changing the upload limits won't change how prior assets are read.
    multipart: v.optional(
      v.object({
        size: v.number(),
        partSize: v.number(),
        remaining: v.array(v.id('_storage')),
      }),
    ),
  }).index('by_brand_asset', ['brand', 'assetId']),
  mediaUploads: defineTable({
    brand: v.string(),
    person: v.union(v.id('people'), v.id('agents')),
    installationId: v.optional(v.string()),
    task: v.optional(v.object({ workId: v.string(), version: v.number() })),
    file: v.object({ name: v.string(), type: v.string(), size: v.number() }),
    parts: v.array(v.id('_storage')),
    // Only the server's incremental container parser can write this state.
    header: v.optional(
      v.union(
        v.object({
          header: v.bytes(),
          filled: v.number(),
          needed: v.number(),
          first: v.boolean(),
          skip: v.number(),
          movie: v.boolean(),
          media: v.boolean(),
          needsPayload: v.boolean(),
        }),
        v.object({ offset: v.number(), width: v.number(), size: v.number(), matched: v.number() }),
      ),
    ),
    expires: v.number(),
  })
    .index('by_brand', ['brand'])
    .index('expiry', ['expires']),
  // Only the Brain-facing connection and validated demo settings live here.
  // Each private service owns its credentials and operating data.
  moduleInstallations: defineTable({
    brandId: v.string(),
    module: v.union(v.literal('social'), v.literal('search')),
    installationId: v.optional(v.string()),
    version: v.number(),
    settings: v.optional(v.record(v.string(), v.any())),
  }).index('by_brand_module', ['brandId', 'module']),
  moduleDeliveries: defineTable({
    brandId: v.string(),
    installationId: v.string(),
    module: v.union(v.literal('social'), v.literal('search')),
    op: v.union(v.literal('connect'), v.literal('disconnect'), v.literal('submission')),
    payload: v.record(v.string(), v.any()),
    site: v.string(),
    attempts: v.number(),
    due: v.number(),
  })
    .index('by_due', ['due'])
    .index('by_installation', ['installationId']),
  agents: defineTable({
    paused: v.optional(v.boolean()),
    safetyVersion: v.optional(v.number()),
    handoffBlocked: v.optional(v.boolean()),
    paired: v.optional(v.id('agents')),
    moreBrands: v.optional(v.array(v.id('agents'))),
    brand: v.string(),
    person: v.id('people'),
    name: v.string(),
    hash: v.string(),
    expires: v.number(),
    lastSuccess: v.optional(v.number()),
    modules: v.array(v.object({ key: v.string(), installationId: v.string() })),
    outcomes: v.optional(v.boolean()),
    reporter: v.optional(v.boolean()),
    media: v.optional(v.boolean()),
    briefs: v.optional(v.boolean()),
    independent: v.optional(v.boolean()),
    proposals: v.optional(v.boolean()),
    oauth: v.optional(
      v.object({
        client: v.string(),
        resource: v.string(),
        accessExpires: v.number(),
        refreshHash: v.string(),
      }),
    ),
  })
    .index('hash', ['hash'])
    .index('brand', ['brand', 'expires']),
  receipts: defineTable({
    brand: v.string(),
    person: v.union(v.id('people'), v.id('agents')),
    request: v.string(),
    hash: v.string(),
    result: v.string(),
  }).index('request', ['brand', 'person', 'request']),
  requests: defineTable({ email: v.string() }).index('email', ['email']),
  // Only digests of bearer credentials are ever persisted.
  tickets: defineTable({ key: v.string(), expires: v.number(), value: v.any() })
    .index('key', ['key'])
    .index('expiry', ['expires']),
})
