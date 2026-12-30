import { getBrandSetup } from '../domain/brandSetup.js'
import { publicationTools } from '../domain/publication.js'
import { reviewPreferenceTools } from '../domain/reviewPreferences.js'
import { personalReviewTools } from '../domain/personalReview.js'
import { bookSections, createLabel } from '../domain/book.js'
import { prepareIdentity } from '../domain/identityProposal.js'
import { cleanIdentity } from '../domain/identity.js'
import { dequal as isDeepStrictEqual } from 'dequal'
import { outcomeTools } from '../domain/outcomes.js'
import { correctionTestTools } from '../domain/correctionTests.js'
import { proposeLearning } from '../domain/learning.js'
import { learningTools } from '../domain/learningQueue.js'
import { getLearningSetup } from '../domain/learningSetup.js'
import { currentRecords, knowledgeTools } from '../domain/knowledge.js'
import { check, str, type Tools, type Args, type Context, type Brand, type Actor } from '../domain/types.js'
import { reviewTools } from '../domain/reviews.js'
import { reviewHandoffTools } from '../domain/reviewHandoff.js'
import { briefTools } from '../domain/briefs.js'
import { mediaTools } from '../domain/mediaRequests.js'
import { workTools } from '../domain/work.js'
import { playbookTools } from '../domain/playbooks.js'
import { moduleTools } from './modules.js'

export const listAssets = (brand: Brand) =>
  brand.assets.map(({ id, name, type, size }) => ({
    id,
    name,
    type,
    size,
    uri: 'brain://brands/' + brand.id + '/assets/' + id,
    path: '/api/brands/' + brand.id + '/assets/' + id,
  }))

export function context(brand: Brand, actor: Actor, reviewers?: Actor[]): Context {
  const now = new Date().toISOString()
  return {
    brand,
    actor,
    reviewers,
    now,
    event(action, detail) {
      brand.events.unshift({ id: crypto.randomUUID(), at: now, actor, action, detail })
    },
  }
}
const basic: Tools = {
  get_brand_setup: getBrandSetup,
  ...learningTools,
  get_learning_setup: getLearningSetup,
  ...correctionTestTools,
  propose_learning: proposeLearning,
  whoami: {
    description: 'Identify the authenticated connection',
    write: false,
    fields: {},
    run() {
      throw Error()
    },
  },
  list_brands: {
    description: 'List accessible brands before selecting a brandId.',
    write: false,
    fields: {},
    run() {
      throw Error()
    },
  },
  create_brand: {
    description: 'Create a brand as a person',
    write: true,
    fields: { name: 'Brand name' },
    run() {
      throw Error()
    },
  },
  list_assets: {
    description:
      'List brand files. GET the path with your bearer token for any size, or use MCP resources/read for files up to 10 MiB.',
    write: false,
    fields: {},
    run: ({ brand }) => listAssets(brand),
  },
  get_context: {
    description: 'Read brand identity and goals for this brand.',
    write: false,
    fields: {},
    run: ({ brand: b, now }) => ({
      id: b.id,
      name: b.name,
      identity: b.settings.identity,
      sections: bookSections(b.settings),
      version: b.version,
      goals: currentRecords(b, now)
        .filter((x) => x.revision.section === 'goals')
        .map(({ entry, revision }) => ({
          id: entry.id,
          title: revision.title,
          category: revision.category,
          ...(revision.archiveAt && { archiveAt: revision.archiveAt }),
          body: revision.body,
          version: revision.version,
        })),
    }),
  },
  get_activity: {
    description: 'Retrieve a page of changes, latest first.',
    write: false,
    fields: { before: 'Last event ID of previous page' },
    run: ({ brand: b }, a) => {
      const offset = a.before ? b.events.findIndex((e) => e.id === a.before) + 1 : 0
      check(!a.before || offset, 'Unknown event cursor')
      return b.events.slice(offset, offset + 50)
    },
  },
  create_book_label: {
    description: 'Create a section or tag in the brand book',
    write: true,
    fields: { kind: 'section or tag', name: 'Label name' },
    run: createLabel,
  },
  prepare_identity: prepareIdentity,
  set_identity: {
    description: 'Update the visual identity',
    write: true,
    fields: {},
    run: ({ brand: b, actor, event }, a) => {
      if ('baseName' in a || 'baseIdentity' in a)
        check(
          a.baseName === b.name && isDeepStrictEqual(a.baseIdentity, b.settings.identity ?? null),
          'The brand identity has changed. Reopen it before saving.',
          409,
        )
      if ('name' in a) {
        check(actor.role === 'owner', 'Only owners can rename a brand.', 403)
        const name = str(a.name, 'brand name', 100)
        if (name !== b.name) {
          event('brand.renamed', b.name + ' → ' + name)
          b.name = name
        }
      }
      const identity = cleanIdentity(b.assets, a)
      event('identity.updated', 'Updated visual identity')
      return (b.settings.identity = identity)
    },
  },
  list_capabilities: {
    description: 'List tools available for this connection',
    write: false,
    fields: {},
    run: () => Object.keys(agentTools),
  },
}
// A new module must never replace an existing tool or inherit its authority.
export const tools: Tools = Object.create(null)
for (const group of [
  basic,
  workTools,
  personalReviewTools,
  reviewPreferenceTools,
  publicationTools,
  mediaTools,
  briefTools,
  playbookTools,
  reviewTools,
  reviewHandoffTools,
  { ...knowledgeTools, ...outcomeTools },
  moduleTools,
]) {
  for (const [name, tool] of Object.entries(group)) {
    if (Object.hasOwn(tools, name)) throw Error('Duplicate tool: ' + name)
    tools[name] = tool
  }
}
const personOnly = new Set([
  'configure_learning',
  ...Object.keys(correctionTestTools),
  'propose_learning',
  'request_media',
  'queue_brief',
  'set_personal_review',
  'set_agent_autonomy',
  'comment_review',
  'create_brand',
  'set_identity',
  'create_book_label',
  'restore_record',
  'archive_record',
  'set_record_lock',
  'edit_review',
  'decide_review',
  'set_review_policy',
  'publish_playbook',
])
export const agentTools: Tools = Object.fromEntries(
  Object.entries(tools).filter(([name]) => !personOnly.has(name) && name !== 'list_categories'),
)
// A proposal can target an existing section, but only direct human edits
// can create one or change a record's archival schedule.
const { newSection: _newSection, archiveAt: _archiveAt, ...proposalFields } = tools.save_record.fields
agentTools.save_record = {
  ...tools.save_record,
  fields: proposalFields,
  required: ['section', ...tools.save_record.required!],
}
// Only a person can opt a task into agent pickup.
const { queueAgent: _queueAgent, ...workFields } = tools.create_work.fields
agentTools.create_work = { ...tools.create_work, fields: workFields }
