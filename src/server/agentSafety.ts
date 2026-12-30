import type { Tx } from './db'
import { allowance, rateError, type Allowance } from '../domain/agentSafety'
import { check, type Args, type Context } from '../domain/types'
import { currentRecords } from '../domain/knowledge'

// This tuning knob is only evaluated by a locally operated PostgreSQL server.
export function localScale() {
  const value = Number(process.env.BRAIN_AGENT_LIMIT_SCALE ?? 1)
  check(Number.isFinite(value) && value >= 0.1 && value <= 10, 'Invalid BRAIN_AGENT_LIMIT_SCALE.', 503)
  return value
}

// INSERT ON CONFLICT serializes writers on these short-lived rows. Always
// acquire overlapping budgets in key order. Rolling back refunds every unit.
export async function reserve(tx: Tx, rows: Allowance[]) {
  for (const row of rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const [updated] = await tx`insert into agent_usage as u (bucket, units, expires)
      values (${row.key}, ${row.units}, statement_timestamp() + ${row.window} * interval '1 millisecond')
      on conflict (bucket) do update set
        units = case when u.expires <= statement_timestamp() then excluded.units else u.units + excluded.units end,
        expires = case when u.expires <= statement_timestamp() then excluded.expires else u.expires end
      returning units, greatest(1,ceil(extract(epoch from expires-statement_timestamp()))) as wait`
    if (Number(updated.units) > row.limit) throw rateError(row, Number(updated.wait))
  }
}

export async function admit(tx: Tx, hash: string) {
  const [row] = await tx`select agent,person from credentials where digest=${hash} and agent is not null
    and not paused and expires>now()`
  const scale = localScale()
  await reserve(
    tx,
    row
      ? [
          allowance('requests:agent:' + row.agent, Math.floor(240 * scale)),
          allowance('requests:owner:' + row.person, Math.floor(1200 * scale)),
        ]
      : [allowance('requests:invalid', Math.floor(60 * scale))],
  )
  // Bound cleanup even when an installation has been idle for a long time.
  await tx`delete from agent_usage where bucket in
    (select bucket from agent_usage where expires <= now() order by expires limit 16 for update skip locked)`
  await tx`delete from agent_pending where expires <= now() and effect in
    (select effect from agent_pending where expires <= now() order by expires limit 16 for update skip locked)`
}

export function bookResult(ctx: Context, name: string, args: Args, run: (ctx: Context, args: Args) => any) {
  const entries = currentRecords(ctx.brand, ctx.now)
    .filter(({ revision }) => !revision.signal)
    .map(({ entry, revision: { basis: _basis, ...revision } }) => ({
      ...revision,
      id: entry.id,
      locked: entry.locked,
      revisions: [revision],
    }))
  const { identity, book } = ctx.brand.settings
  const brand = {
    ...ctx.brand,
    entries,
    agents: [],
    work: [],
    messages: [],
    events: [],
    reviews: [],
    assets: [],
    playbooks: [],
    modules: undefined,
    settings: { identity, book },
  }
  const value = run({ ...ctx, brand }, args)
  if (name !== 'get_record') return value
  const { author, proposedBy, reviewId, ...record } = value
  return record
}
