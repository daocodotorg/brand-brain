import { bookRefsField, draftCitations } from '../domain/knowledge.js'
import { capturePersonalReview } from '../domain/personalReview.js'
import { approvedBrief, requestBookProposal, reviewTools } from '../domain/reviews.js'
import { latestWorkReviews } from '../domain/modules.js'
import { workTools } from '../domain/work.js'
import { check, str, type Args, type Context, type Review, type Tools, type Work } from '../domain/types.js'

function own(ctx: Context, id: string) {
  const review = ctx.brand.reviews.find((r) => r.id === id)
  check(review && review.proposalAgentId === ctx.actor.id, 'Proposal unavailable.', 403)
  if (review.workId) {
    const work = ctx.brand.work.find((w) => w.id === review.workId)
    check(
      work?.brief &&
        work.assigneeId === ctx.actor.id &&
        review.briefAgentId === ctx.actor.id &&
        ctx.brand.reviews.findLast((r) => r.workId === work.id) === review,
      'Proposal unavailable.',
      403,
    )
  }
  return review
}

function revision(ctx: Context, args: Args, kind: string) {
  if (args.reviewId === undefined && args.version === undefined) return
  const previous = own(ctx, args.reviewId)
  check(
    previous.status === 'changes_requested' && previous.version === args.version && previous.kind === kind,
    'Check the latest proposal and feedback before revising.',
    409,
  )
  return previous
}

function receipt(review: Review) {
  return {
    reviewId: review.id,
    version: review.version,
    status: review.status,
    ...(review.record &&
      review.resultId && { recordId: review.resultId, recordVersion: review.resultVersion }),
    ...(review.workId && { workId: review.workId }),
  }
}

const common = {
  title: 'Short title',
  body: 'Proposed text',
  reviewId: 'Only for changes requested on your prior proposal',
  version: 'number:Current review version, required for revisions',
}

export const proposalTools: Tools = {
  propose_records: {
    write: true,
    description:
      'Submit up to ten sourced new Book entries together under the same rules as propose_record. Check each receipt. Reuse requestId for the entire batch on retry.',
    fields: { records: 'New entries in order. Revisions use propose_record.' },
    required: ['records', 'requestId'],
    run(ctx, args) {
      check(
        Array.isArray(args.records) && args.records.length > 0 && args.records.length <= 10,
        'Supply 1–10 entries.',
      )
      return {
        results: args.records.map(({ section, title, body, source }: Args) =>
          proposalTools.propose_record.run(ctx, { section, title, body, source }),
        ),
      }
    },
  },
  withdraw_proposal: {
    write: true,
    description:
      'Withdraw your own pending Book entry or archive proposal. Keeps review history. Cannot undo an applied or approved change.',
    fields: { reviewId: 'Your Book proposal ID', version: 'number:Current review version from get_proposal' },
    required: ['reviewId', 'version', 'requestId'],
    run(ctx, args) {
      const review = own(ctx, args.reviewId)
      check(
        review.kind === 'knowledge' &&
          review.record &&
          !review.workId &&
          review.submittedBy.id === ctx.actor.id,
        'Only your own Book proposals can be withdrawn.',
        403,
      )
      check(
        review.version === args.version && ['waiting', 'changes_requested'].includes(review.status),
        'The proposal changed or was already decided. Check get_proposal.',
        409,
      )
      review.status = 'withdrawn'
      review.updatedAt = ctx.now
      review.version++
      ctx.event('review.withdrawn', review.title)
      return receipt(review)
    },
  },
  propose_archive: {
    ...reviewTools.propose_archive,
    run(ctx, args) {
      revision(ctx, args, 'knowledge')
      const review = reviewTools.propose_archive.run(ctx, args)
      review.proposalAgentId = ctx.actor.id
      return receipt(review)
    },
  },
  propose_record: {
    write: true,
    description:
      'Propose one sourced Book entry. Use profile for facts, guidelines for voice or goals for objectives. Full Brain can save new entries under Book rules or YOLO mode. Proposal-only access and revisions require a person. If applied, report the save. If waiting, share reviewUrl for approval.',
    fields: {
      ...common,
      section: 'profile, guidelines or goals',
      source: 'Where this came from, such as the URL or an owner statement',
    },
    required: ['section', 'source', 'title', 'body', 'requestId'],
    run(ctx, args) {
      const prior = revision(ctx, args, 'knowledge')
      const { section, title, body } = args
      check(
        ['profile', 'guidelines', 'goals'].includes(section) && (!prior || prior.record.section === section),
        'Choose the correct Book section.',
      )
      const record = { section, title, body, source: str(args.source, 'source') }
      // A proposal-only connection cannot acquire write access via a brand setting.
      const submit = !prior && ctx.fullBookAccess ? reviewTools.request_review.run : requestBookProposal
      const review = submit(ctx, {
        title,
        body,
        record,
        ...(prior && { id: prior.id, version: prior.version }),
      })
      // Activity has no review. Notify keeps a History receipt that this agent can read back.
      if (review.status === 'applied' && review.rule === 'activity')
        return { status: 'applied', recordId: review.resultId, version: review.resultVersion }
      review.proposalAgentId = ctx.actor.id
      return receipt(review)
    },
  },
  submit_draft: {
    write: true,
    description:
      'Request human review of a chat draft. With Full Brain, personal skip or YOLO mode can return completed with reviewSkipped and no approval. Recover that draft with list_my_briefs using workId. Otherwise share reviewUrl and wait, including for revisions. Use update_brief for queued briefs. Never publishes.',
    fields: { ...common, bookRefs: bookRefsField },
    required: ['title', 'body', 'requestId'],
    run(ctx, args) {
      const prior = revision(ctx, args, 'content')
      const { title, body } = args
      let work: Work
      if (prior) {
        const current = ctx.brand.work.find((w) => w.id === prior.workId)
        check(
          current &&
            current.status === 'open' &&
            current.version === prior.workVersion &&
            current.output === prior.body &&
            current.title === title,
          'The task changed. Check Agent runs and keep the original title.',
          409,
        )
        work = current
      } else {
        work = workTools.create_work.run(ctx, { title })
        // Only this agent may see feedback. Do not grant general queue access.
        work.brief = true
        work.briefTargeted = true
        work.assigneeId = ctx.actor.id
        if (ctx.fullBookAccess && ctx.agentOwnerId) capturePersonalReview(ctx.brand, ctx.agentOwnerId, work)
      }
      const { id, version, generation } = workTools.claim_work.run(ctx, {
        id: work.id,
        version: work.version,
      })
      const updated: Work = workTools.update_work.run(ctx, {
        id,
        version,
        generation,
        action: 'request_review',
        output: str(body, 'draft', 20000),
        bookRefs: args.bookRefs,
      })
      if (updated.status === 'completed' && updated.reviewSkipped)
        return { workId: id, workVersion: updated.version, status: updated.status, reviewSkipped: true }
      const review = ctx.brand.reviews.findLast((r) => r.workId === id)!
      review.proposalAgentId = ctx.actor.id
      return receipt(review)
    },
  },
  get_proposal: {
    write: false,
    description:
      'Check your own proposal status. Use feedback and version to revise requested changes. Approved drafts return the final signed copy.',
    fields: { reviewId: 'Review ID from submit_draft, propose_archive or propose_record' },
    required: ['reviewId'],
    run(ctx, args) {
      const review = own(ctx, args.reviewId)
      const result = { ...receipt(review), ...draftCitations(ctx, review.bookRefs) }
      if (review.status === 'changes_requested')
        return {
          ...result,
          title: review.title,
          body: review.body,
          feedback: review.decisions.at(-1)?.comment,
        }
      if (review.status === 'approved' && review.workId)
        return {
          ...result,
          ...approvedBrief(
            latestWorkReviews(ctx.brand),
            ctx.actor.id,
            review,
            ctx.brand.work.find((w) => w.id === review.workId),
          ),
        }
      return result
    },
  },
}
