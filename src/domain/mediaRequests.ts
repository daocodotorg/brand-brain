import { canUseAsLogo } from './identity.js'
import { maxAssetBytes, uploadTooLarge } from './storage.js'
import { check, str, type Brand, type Context, type Tools, type Work } from './types.js'
import { isVideo } from './video.js'
import { workState, workTools } from './work.js'

type Asset = Brand['assets'][number]
type Request = Work & { media: NonNullable<Work['media']> }

function queued(work: Work): work is Request {
  return work.media?.queue === true && !work.assigneeId
}

function available(ctx: Context, work: Work): work is Request {
  if (ctx.actor.kind !== 'agent' || ctx.actor.role === 'viewer' || !work.media || work.media.assetId)
    return false
  if (work.assigneeId ? work.assigneeId !== ctx.actor.id : !work.media.queue) return false
  const state = workState(work, ctx.now)
  return state === 'open' || (state === 'claimed' && work.claimantId === ctx.actor.id)
}

function assigned(ctx: Context, work: Work): work is Request {
  return available(ctx, work) && (!queued(work) || workState(work, ctx.now) === 'claimed')
}

function job(ctx: Context, work: Request) {
  const { id, version, description, media } = work
  const brief = {
    id,
    version,
    prompt: description,
    kind: media.kind,
    format: media.format,
    aspectRatio: { square: '1:1', portrait: '4:5', vertical: '9:16', landscape: '16:9' }[media.format],
  }
  // Do not reveal even reference names or identifiers to workers browsing the queue.
  if (!assigned(ctx, work)) return { ...brief, status: 'open', claimRequired: true, references: [] }
  return {
    ...brief,
    ...(queued(work) && { status: 'claimed', generation: work.generation, expiresAt: work.expiresAt }),
    references: ctx.brand.assets
      .filter((file) => media.referenceIds.includes(file.id))
      .map(({ id, name, type, size }) => ({
        id,
        name,
        type,
        size,
        path: '/api/brands/' + ctx.brand.id + '/assets/' + id,
      })),
  }
}

export function requireMediaTask(ctx: Context, workId: string, version: number) {
  const work = ctx.brand.work.find((w) => w.id === workId)
  check(work && assigned(ctx, work), 'Media request unavailable.', 403)
  check(work.version === version, 'Media request changed. Check the current brief.', 409)
  return work
}

export function checkMediaKind(work: Request, file: Pick<Asset, 'type' | 'size'>) {
  check(file.size > 0 && file.size <= maxAssetBytes, uploadTooLarge, 413)
  check(
    work.media.kind === 'image' ? canUseAsLogo(file) : isVideo(file),
    work.media.kind === 'image' ? 'Deliver a PNG, JPEG or WebP image.' : 'Deliver an MP4 or WebM video.',
  )
}

// The caller commits both the asset and this Work transition in the same transaction.
export function finishMediaTask(ctx: Context, workId: string, version: number, asset: Asset) {
  const work = requireMediaTask(ctx, workId, version)
  checkMediaKind(work, asset)
  if (workState(work, ctx.now) === 'open') workTools.claim_work.run(ctx, { id: work.id, version })
  work.media.assetId = asset.id
  workTools.update_work.run(ctx, {
    id: work.id,
    version: work.version,
    generation: work.generation,
    action: 'complete',
    output: asset.name,
  })
}

export const mediaTools: Tools = {
  request_media: {
    write: true,
    description: 'Ask an agent to make an image or video for this brand.',
    fields: {
      prompt: 'Creative brief',
      kind: 'image or video',
      format: 'Aspect ratio preset',
      assigneeId: 'Optional media agent. Omit to queue for the next available media agent.',
      referenceIds: 'array:Selected brand files',
    },
    run(ctx, args) {
      const { brand, actor } = ctx
      check(actor.kind === 'person' && actor.role !== 'viewer', 'Editor access required.', 403)
      const prompt = str(args.prompt, 'creative brief', 4000)
      const { kind, format, assigneeId, referenceIds = [] } = args
      check(kind === 'image' || kind === 'video', 'Choose an image or video.')
      check(['square', 'portrait', 'vertical', 'landscape'].includes(format), 'Choose a format.')
      const queue = assigneeId === undefined || assigneeId === ''
      check(
        queue || brand.agents.some((a) => a.id === assigneeId && a.media !== false),
        'Choose an agent with media access.',
      )
      check(
        Array.isArray(referenceIds) &&
          referenceIds.length <= 4 &&
          new Set(referenceIds).size === referenceIds.length,
        'Choose up to four different reference files.',
      )
      for (const id of referenceIds) {
        const asset = brand.assets.find((file) => file.id === id)
        check(asset && (canUseAsLogo(asset) || isVideo(asset)), 'Choose an image or video from this brand.')
      }
      const title =
        (kind === 'image' ? 'Image' : 'Video') +
        ' · ' +
        Array.from(prompt.replace(/\s+/g, ' ')).slice(0, 90).join('')
      const work: Work = workTools.create_work.run(ctx, { title, description: prompt, assigneeId })
      work.media = { kind, format, referenceIds, ...(queue && { queue: true }) }
      return work
    },
  },
  list_media_requests: {
    write: false,
    description:
      'List assigned and queued media requests, oldest first. When claimRequired is true, use claim_media_request before starting. Use get_brief and deliver one file using the Brain CLI deliver-media command. Never publish.',
    fields: { workId: 'Optional exact Work request ID' },
    run(ctx, { workId }) {
      check(ctx.actor.kind === 'agent' && ctx.actor.role !== 'viewer', 'Agent token required.', 403)
      const jobs = []
      for (let i = ctx.brand.work.length - 1; i >= 0 && jobs.length < 25; i--) {
        const work = ctx.brand.work[i]
        if (workId !== undefined && work.id !== workId) continue
        if (available(ctx, work)) jobs.push(job(ctx, work))
      }
      return jobs
    },
  },
  claim_media_request: {
    write: true,
    description:
      'Reserve one queued media request for 30 minutes. Use the returned version for media-reference and deliver-media. Never publish.',
    fields: { id: 'Request ID from list_media_requests', version: 'number:Current Work version' },
    required: ['id', 'version'],
    run(ctx, { id, version }) {
      const work = ctx.brand.work.find((w) => w.id === id)
      check(ctx.actor.kind === 'agent' && ctx.actor.role !== 'viewer', 'Agent token required.', 403)
      check(work && queued(work) && !work.media.assetId, 'Media request unavailable.', 403)
      workTools.claim_work.run(ctx, { id, version })
      return job(ctx, work)
    },
  },
}
