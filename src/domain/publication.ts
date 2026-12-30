import { draftCitations } from './knowledge.js'
import { completedBrief } from './briefs.js'
import { autonomy } from './personalReview.js'
import { check, str, type Args, type Context, type Tools, type Work, type Review } from './types.js'

export type Publication = {
  destination: string
  providerId: string
  status: 'scheduled' | 'published'
  at: string
}

// Only the originating agent can take its exact output to a separate live
// connection.
function source(ctx: Context, args: Args) {
  const { actor, brand, now } = ctx
  check(actor.kind === 'agent' && actor.role !== 'viewer', 'Agent access required.', 403)
  const id = str(args.id, 'draft ID', 128)
  const { version } = args
  const draft = completedBrief(brand, actor.id, id, version)
  const mode = autonomy(brand)
  check(mode.enabled && draft.autonomyVersion === mode.version, 'Start new work with YOLO mode on.', 403)
  const reference = id + '-' + version
  return { draft, reference, now }
}

const fields = {
  id: 'ID from update_brief',
  version: 'number:Exact final version',
}

export const publicationTools: Tools = {
  get_publish_handoff: {
    write: false,
    description:
      'For a requested live post or schedule in YOLO mode, check permission immediately before using your connected provider. Use the returned copy and reference. Never publish on a draft-only request.',
    fields,
    required: ['id', 'version'],
    run(ctx, args) {
      const { draft, reference, now } = source(ctx, args)
      if (draft.publication)
        return {
          ready: false,
          reference,
          publication: draft.publication,
          nextAction: 'Already reported. Check the provider. Do not send again.',
        }
      const citations = draftCitations(ctx, draft.bookRefs)
      if (citations.sourceIssue) check(false, citations.sourceIssue, 409)
      return {
        ready: true,
        ...citations,
        reference,
        body: draft.output,
        nextAction:
          'Use the requested live account on your separately authorized publishing tool. Check the reference before retrying. After the provider confirms, call record_publication with its ID and time.',
      }
    },
  },
  record_publication: {
    write: true,
    description:
      'Log a confirmed YOLO publish or schedule from your external tool. Never report a preview, failed request or uncertain response as a success.',
    fields: {
      ...fields,
      destination: 'Provider and live account label',
      providerId: 'Stable post ID from the provider',
      status: 'published or scheduled',
      providerTime: 'Actual publication or scheduled time in ISO UTC',
    },
    required: ['id', 'version', 'destination', 'providerId', 'status', 'providerTime', 'requestId'],
    run(ctx, args) {
      const { draft, reference, now } = source(ctx, args)
      const destination = str(args.destination, 'destination', 120)
      const providerId = str(args.providerId, 'provider post ID', 200)
      const { status, providerTime: at } = args
      check(status === 'published' || status === 'scheduled', 'Expected published or scheduled.')
      check(
        typeof at === 'string' &&
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(at) &&
          Number.isFinite(Date.parse(at)),
        'Use the provider’s ISO UTC time.',
      )
      const time = new Date(at).toISOString()
      check(
        status === 'scheduled'
          ? time > now
          : time <= now &&
              Math.floor(Date.parse(time) / 1000) >=
                Math.floor(Date.parse(draft.completedAt ?? draft.createdAt) / 1000),
        'Check the provider time and status.',
      )
      const prior = draft.publication
      if (prior) {
        check(
          prior.destination === destination && prior.providerId === providerId,
          'This draft already has a provider post.',
          409,
        )
        if (prior.status === status && prior.at === time) return { reference, publication: prior }
        check(prior.status === 'scheduled' && status === 'published', 'Check the existing publication.', 409)
      }
      draft.publication = { status, at: time, destination, providerId }
      ctx.event('publication.' + status, draft.title)
      return { reference, publication: draft.publication }
    },
  },
}
