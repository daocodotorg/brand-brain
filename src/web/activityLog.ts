import type { Actor, Brand } from '../domain/types'
import type { Playbook, WorkflowRun } from '../domain/playbooks'
import type { Destination, PageProps } from './shared'

type Event = Brand['events'][number]
type Target =
  | Destination
  | { kind: 'record'; id: string }
  | { kind: 'settings'; section: NonNullable<PageProps['settingsSection']> }

export interface ActivityRow {
  id: string
  at: string
  actor: Actor
  area: string
  action: string
  subject?: string
  note?: string
  target?: Target
}

const actions: Record<string, [string, string]> = {
  'book.section': ['Book', 'Created section'],
  'book.tag': ['Book', 'Created tag'],
  'record.created': ['Book', 'Added record'],
  'record.updated': ['Book', 'Updated record'],
  'record.restored': ['Book', 'Restored record'],
  'record.archived': ['Book', 'Archived record'],
  'record.locked': ['Book', 'Locked record'],
  'record.unlocked': ['Book', 'Unlocked record'],
  'signal.recorded': ['Book', 'Recorded signal'],
  'signal.updated': ['Book', 'Updated signal'],
  'learning.test_saved': ['Learning', 'Saved a correction test'],
  'learning.test_removed': ['Learning', 'Removed a correction test'],
  'learning.configured': ['Learning', 'Changed automation'],
  'learning.claimed': ['Learning', 'Claimed evidence'],
  'learning.released': ['Learning', 'Released task'],
  'learning.waiting': ['Learning', 'Proposed a guideline'],
  'learning.applied': ['Learning', 'Applied a guideline'],
  'learning.skipped': ['Learning', 'Skipped evidence'],
  'identity.updated': ['Book', 'Updated identity'],
  'brand.renamed': ['Settings', 'Renamed brand'],
  'asset.uploaded': ['Files', 'Uploaded file'],
  'agent.connected': ['Settings', 'Connected agent'],
  'agent.rotated': ['Settings', 'Rotated agent token'],
  'agent.permissions': ['Settings', 'Updated agent permissions'],
  'agent.revoked': ['Settings', 'Revoked agent'],
  'module.connected': ['Settings', 'Connected module'],
  'module.configured': ['Settings', 'Updated module'],
  'module.disconnected': ['Settings', 'Disconnected module'],
  'member.removed': ['Settings', 'Removed member'],
  'member.invitation_accepted': ['Settings', 'Joined brand'],
  save_playbook: ['Playbooks', 'Saved draft'],
  publish_playbook: ['Playbooks', 'Published playbook'],
  start_workflow: ['Playbooks', 'Started workflow'],
  'review.skipped': ['Reviews', 'Skipped human review'],
  'review.requested': ['Reviews', 'Requested review'],
  'review.edited': ['Reviews', 'Edited proposal'],
  'review.revised': ['Reviews', 'Revised proposal'],
  'review.vote': ['Reviews', 'Voted to approve'],
  'review.stage': ['Reviews', 'Approved stage'],
  'review.rerouted': ['Reviews', 'Restarted review'],
  'review.commented': ['Reviews', 'Commented'],
  'review.approved': ['Reviews', 'Approved'],
  'review.changes_requested': ['Reviews', 'Requested changes'],
  'review.declined': ['Reviews', 'Declined'],
  'review.withdrawn': ['Reviews', 'Withdrew review'],
  'review.automatic': ['Reviews', 'Applied by rule'],
  'publication.scheduled': ['Agent runs', 'Reported a scheduled post'],
  'publication.published': ['Agent runs', 'Reported a published post'],
  'review.autonomy_enabled': ['Settings', 'Enabled YOLO mode'],
  'review.autonomy_disabled': ['Settings', 'Disabled YOLO mode'],
  'review.preference': ['Settings', 'Changed personal review preference'],
  'review.policy_changed': ['Reviews', 'Changed rules'],
  'work.created': ['Agent runs', 'Created task'],
  'work.queue_agent': ['Agent runs', 'Queued for an agent'],
  'work.claimed': ['Agent runs', 'Claimed task'],
  'work.checkpoint': ['Agent runs', 'Saved progress'],
  'work.renew': ['Agent runs', 'Renewed claim'],
  'work.release': ['Agent runs', 'Released task'],
  'work.complete': ['Agent runs', 'Completed task'],
  'work.request_review': ['Agent runs', 'Sent for review'],
  'work.pause': ['Agent runs', 'Paused task'],
  'work.resume': ['Agent runs', 'Resumed task'],
  'work.cancel': ['Agent runs', 'Cancelled task'],
  'work.reopen': ['Agent runs', 'Reopened task'],
  'work.reassign': ['Agent runs', 'Changed assignment'],
  'work.takeover': ['Agent runs', 'Took over task'],
  'work.offered': ['Agent runs', 'Offered handoff'],
  'work.countered': ['Agent runs', 'Countered offer'],
  'work.swapped': ['Agent runs', 'Swapped tasks'],
  'work.offer_accept': ['Agent runs', 'Accepted handoff'],
  'work.offer_decline': ['Agent runs', 'Declined handoff'],
  'work.offer_withdraw': ['Agent runs', 'Withdrew handoff'],
  'message.sent': ['Agent runs', 'Sent message'],
  'search.visibility_saved': ['Search', 'Saved check'],
  'search.experiment_start': ['Search', 'Started experiment'],
  'search.experiment_measure': ['Search', 'Measured change'],
  'search.experiment_decide': ['Search', 'Recorded decision'],
  'social.schedule_changed': ['Social', 'Changed schedule'],
}

// Events identify subjects by title. A reused name, including a past revision's
// title, must never send the reader to an arbitrary item.
function titles(items: { id: string; title: string; revisions?: { title: string }[] }[]) {
  const ids = new Map<string, string | null>()
  for (const item of items) {
    for (const { title } of [item, ...(item.revisions ?? [])]) {
      ids.set(title, ids.has(title) && ids.get(title) !== item.id ? null : item.id)
    }
  }
  return ids
}

const scheduled = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function schedule(detail: string) {
  const match = /^(.*) · (Plan cleared|[\dT:.-]+Z)(?: · Review by ([\dT:.-]+Z))?$/s.exec(detail)
  if (!match) return {}
  const [, subject, plan, review] = match
  if (
    (plan !== 'Plan cleared' && !Number.isFinite(Date.parse(plan))) ||
    (review && !Number.isFinite(Date.parse(review)))
  )
    return {}
  const when = plan === 'Plan cleared' ? plan : 'Planned for ' + scheduled.format(new Date(plan))
  return { subject, note: when + (review ? ' · Review by ' + scheduled.format(new Date(review)) : '') }
}

// Review titles may themselves contain the separator. Bail out on conflicting
// matches instead of treating part of a comment or stage name as a title.
function reviewTitle(text: string, separator: string, reviews: ReturnType<typeof titles>) {
  let match = reviews.has(text) ? text : undefined
  for (let i = text.indexOf(separator); i >= 0 && i <= 200; i = text.indexOf(separator, i + 1)) {
    const prefix = text.slice(0, i)
    if (!reviews.has(prefix)) continue
    if (match) return
    match = prefix
  }
  return match
}

const ruleLabels: Record<string, string> = {
  ask: 'Ask first',
  notify: 'Notify after',
  activity: 'Activity only',
  blocked: 'Blocked',
}

function reviewDetails({ action, detail }: Event, reviews: ReturnType<typeof titles>) {
  if (action === 'review.policy_changed') {
    const rule =
      /^Default (ask|notify|activity|blocked);.*; decided by (owner|owner or editor), approvals (one|all|\d+)$/.exec(
        detail,
      )
    const subject = 'Review rules'
    if (!rule) return { subject }
    const count =
      rule[3] === 'one' ? 'One approval' : rule[3] === 'all' ? 'All approvals' : rule[3] + ' approvals'
    return { subject, note: `${ruleLabels[rule[1]]} by default · ${count} required · ${rule[2]}` }
  }
  if (action === 'review.automatic') {
    const match = /^(.*): applied under the "(notify|activity)" rule, policy version (\d+)$/s.exec(detail)
    return match ? { subject: match[1], note: ruleLabels[match[2]] + ' · Policy version ' + match[3] } : {}
  }
  let subject = detail
  let note: string | undefined
  if (/^review\.(approved|declined|changes_requested)$/.test(action) && detail.includes(': ')) {
    const title = reviewTitle(detail, ': ', reviews)
    if (!title) return {}
    subject = title
  }
  if (action === 'review.stage' || action === 'review.vote') {
    const match = /^(.*) · (\d+ of \d+ approvals)$/s.exec(detail)
    if (!match) return {}
    subject = match[1]
    note = match[2]
    if (action === 'review.stage') {
      const title = reviewTitle(subject, ' · ', reviews)
      if (!title || title === subject) return { note }
      note = subject.slice(title.length + 3) + ' · ' + note
      subject = title
    }
  }
  const id = reviews.get(subject)
  return { subject, note, target: id ? { kind: 'reviews' as const, id } : undefined }
}

export function activityLog(brand: Brand): ActivityRow[] {
  const work = titles(brand.work)
  const reviews = titles(brand.reviews)
  const records = titles(brand.entries)
  const files = titles(brand.assets.map(({ id, name }) => ({ id, title: name })))
  const books = titles(
    brand.playbooks.flatMap((p: Playbook | WorkflowRun) =>
      p.recordType === 'run'
        ? [{ id: p.playbookId, title: p.title + ' v' + p.playbookVersion }]
        : p.versions.map((v) => ({ id: p.id, title: v.title + ' v' + v.version })),
    ),
  )

  // Project only the public fields we understand. Unknown events remain visible
  // without rendering their detail or indexing arbitrary payloads.
  return brand.events.map((event): ActivityRow => {
    const { id, at, actor, action: key, detail } = event
    if (!Object.hasOwn(actions, key)) {
      const action = /^[a-z][a-z0-9_.]{0,60}$/i.test(key) ? key.replace(/[_.]/g, ' ') : 'Other activity'
      return { id, at, actor, area: 'Other', action }
    }
    const [area, action] = actions[key]
    const row = { id, at, actor, area, action }
    if (key === 'identity.updated') return { ...row, subject: 'Visual identity', target: { kind: 'book' } }
    if (key === 'search.visibility_saved') return { ...row, subject: 'AI visibility' }
    if (!detail || /^\s*(?:\{|\[.*\]\s*$)/s.test(detail)) return row
    if (key === 'review.skipped' && !reviews.has(detail)) {
      const id = work.get(detail)
      return { ...row, subject: detail, target: id ? { kind: 'work', id } : undefined }
    }
    if (area === 'Reviews') return { ...row, ...reviewDetails(event, reviews) }
    if (key === 'social.schedule_changed') {
      const timing = schedule(detail)
      const review = timing.subject && reviews.get(timing.subject)
      return { ...row, ...timing, target: review ? { kind: 'reviews', id: review } : undefined }
    }
    if (key === 'message.sent') {
      if (detail === 'Direct message') return { ...row, action: 'Sent direct message' }
      if (!work.has(detail)) return row
    }
    let subject = detail
    let note: string | undefined
    let target: Target | undefined
    if (area === 'Agent runs' || area === 'Search') {
      const task = work.get(subject)
      if (task) target = { kind: 'work', id: task }
    } else if (area === 'Book') {
      const version = /^(.*) \(version (\d+)(?: restored as version (\d+))?\)$/s.exec(detail)
      if (version && /^record\.(created|updated|restored)$/.test(key)) {
        subject = version[1]
        note = 'Version ' + version[2] + (version[3] ? ' restored as version ' + version[3] : '')
      }
      if (key === 'book.tag') target = { kind: 'book', filters: { tag: subject } }
      else if (key === 'book.section') target = { kind: 'book', section: `custom:${subject}` }
      else {
        const record = records.get(subject)
        if (record) target = { kind: 'record', id: record }
      }
    } else if (area === 'Files') {
      const file = files.get(subject)
      if (file) target = { kind: 'files', id: file }
    } else if (area === 'Playbooks') {
      const version = /^(.*) v(\d+)$/s.exec(detail)
      if (version) {
        subject = version[1]
        note = 'Version ' + version[2]
      }
      const book = books.get(detail)
      if (book) target = { kind: 'playbooks', id: book }
    } else if (area === 'Settings') {
      const section = key.startsWith('agent.')
        ? 'agents'
        : key.startsWith('module.')
          ? 'modules'
          : key.startsWith('member.')
            ? 'members'
            : 'brands'
      target = { kind: 'settings', section }
      if (key === 'member.invitation_accepted') subject = 'Brand members'
    }
    return { ...row, subject, note, target }
  })
}

export type ActivityFilters = {
  who: 'all' | Actor['kind']
  agent?: string
  area: string
  days: number
  query: string
}

export function filterActivity(rows: ActivityRow[], filters: ActivityFilters, viewer: Actor, now: Date) {
  const { who, agent, area, days, query } = filters
  const start = new Date(now)
  const end = start.setHours(24, 0, 0, 0)
  start.setDate(start.getDate() - days)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    const { actor } = row
    if (agent ? actor.kind !== 'agent' || actor.id !== agent : who !== 'all' && who !== actor.kind)
      return false
    if (area && row.area !== area) return false
    if (days) {
      const at = Date.parse(row.at)
      if (at < start.getTime() || at >= end) return false
    }
    if (!words.length) return true
    const you = actor.kind === viewer.kind && actor.id === viewer.id ? 'You' : ''
    const text = [
      actor.name,
      you,
      actor.kind,
      row.area,
      row.area === 'Agent runs' ? 'work' : '',
      row.action,
      row.subject,
      row.note,
    ]
      .join(' ')
      .toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
