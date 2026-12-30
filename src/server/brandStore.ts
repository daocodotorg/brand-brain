import type { Tx } from './db'
import { check, type Brand } from '../domain/types'
import { assetBytes } from '../domain/storage'

const parts = ['entries', 'work', 'events'] as const
type Part = (typeof parts)[number]
type Item = Brand[Part][number]
type Index = Record<Part, Map<string, string>>

function encodeHead(b: Brand) {
  const { version, ...head } = b
  return JSON.stringify({ ...head, entries: [], work: [], events: [], agents: [] })
}

export function beforeEdit(b: Brand) {
  const index: Index = { entries: new Map(), work: new Map(), events: new Map() }
  for (const part of parts) for (const item of b[part]) index[part].set(item.id, JSON.stringify(item))
  return { index, head: encodeHead(b) }
}

// Each number counts the compact UTF-8 payloads plus one separator per item.
// Subtract the trailing separator once per nonempty array at quota check time.
async function saveItems(tx: Tx, b: Brand, previous?: Index) {
  const delta = { entries: 0, work: 0, events: 0 }
  for (const part of parts) {
    const changes: string[] = []
    let existing = 0
    // The database assigns ascending positions. Work and activity are newest first.
    const items: Item[] = b[part]
    for (let i = 0; i < items.length; i++) {
      const item = items[part === 'entries' ? i : items.length - 1 - i]
      const old = previous?.[part].get(item.id)
      if (old) existing++
      const encoded = JSON.stringify(item)
      if (encoded === old) continue
      delta[part] += Buffer.byteLength(encoded) + 1 - (old ? Buffer.byteLength(old) + 1 : 0)
      changes.push(encoded)
    }
    // These collections retain their IDs even after archival or cancellation.
    check(existing === (previous?.[part].size ?? 0), 'Unexpected removal of a stored item', 500)
    if (changes.length)
      await tx`insert into brand_items (brand,kind,id,body,goal,dependent)
        select ${b.id},${part},item->>'id',item,
          coalesce(item->>'section'='goals',false) or exists(
            select 1 from json_array_elements(item->'revisions') r where r->>'section'='goals'),
          item->'basis' is not null or exists(
            select 1 from json_array_elements(item->'revisions') r where r->'basis' is not null)
        from json_array_elements(${'[' + changes.join(',') + ']'}::text::json) with ordinality as t(item,n)
        order by n on conflict (brand,kind,id) do update set body=excluded.body,goal=excluded.goal,dependent=excluded.dependent`
  }
  return delta
}

export async function storeNewBrand(tx: Tx, b: Brand, upgrading = false) {
  const head = encodeHead(b)
  if (upgrading) await tx`update brands set state=${head}::text::jsonb where id=${b.id}`
  else await tx`insert into brands (id,state) values(${b.id},${head}::text::jsonb)`
  const bytes = await saveItems(tx, b)
  await tx`insert into brand_totals(brand,version,entries,work,events)
    values(${b.id},${b.version},${bytes.entries},${bytes.work},${bytes.events})`
}

export async function splitSnapshots(tx: Tx) {
  // Keep at most one legacy document in the process. The migration and data
  // conversion commit together, including records belonging to archived brands.
  for (const { id } of await tx`select id from brands order by id`) {
    const [{ state }] = await tx`select state from brands where id=${id} for update`
    check(state?.id === id, 'Inconsistent stored brand', 500)
    await storeNewBrand(tx, state, true)
  }
}

export type Projection =
  | { kind: 'full' | 'command' | 'context' | 'brief' | 'queue' }
  | { kind: 'work'; id: string }
  | { kind: 'newWork'; assigneeId?: string }
  | { kind: 'signal'; source: string; externalId: string }
  | { kind: 'activity'; before?: string }

// One statement keeps the head, version and related rows on the same MVCC snapshot.
// A writer takes its gate before this statement, so a waiter sees the preceding commit.
export async function readBrand(
  tx: Tx,
  id: string,
  view: Projection = { kind: 'full' },
): Promise<Brand | undefined> {
  const complete = view.kind === 'full' || view.kind === 'command'
  const work = complete || view.kind === 'brief' || view.kind === 'work' || view.kind === 'queue'
  const eventPage = view.kind === 'activity'
  const cursor = eventPage && view.before
  const allEntries = tx`(select json_agg(body order by position) from brand_items
    where brand=b.id and kind='entries')`
  // A goal may depend on a measurement, including in a scheduled revision.
  // Resolve those timelines with the complete evidence set.
  const entries =
    view.kind === 'context'
      ? tx`case when exists(select 1 from brand_items where brand=b.id and kind='entries' and goal and dependent)
        then ${allEntries} else (select json_agg(body order by position)
        from brand_items where brand=b.id and kind='entries' and goal) end`
      : view.kind === 'signal'
        ? tx`(select json_agg(body order by position) from brand_items
        where brand=b.id and kind='entries' and body->'signal' is not null
        and hashtext(body->>'source')=hashtext(${view.source})
        and hashtext(coalesce(body->'signal'->>'externalId',''))=hashtext(${view.externalId})
        and body->>'source'=${view.source}
        and coalesce(body->'signal'->>'externalId','')=${view.externalId})`
        : complete || view.kind === 'brief'
          ? allEntries
          : tx`null`
  const workFilter =
    view.kind === 'work'
      ? tx`and id = any(array(
        select ${view.id}::text
        union all select id from brand_items where brand=${id} and kind='work' and body->>'parentId'=${view.id}
        union all select json_array_elements_text(body->'dependsOn') from brand_items
          where brand=${id} and kind='work' and id=${view.id}))`
      : view.kind === 'brief'
        ? tx`and body->>'status' not in ('completed','cancelled')`
        : tx``
  const [row] = await tx`
    select b.state,t.version::float8 as version,
      ${entries} as entries,
      ${
        work
          ? tx`(select json_agg(body order by position desc) from brand_items
        where brand=b.id and kind='work' ${workFilter})`
          : tx`null`
      } as work,
      ${
        eventPage || view.kind === 'full'
          ? tx`(select json_agg(x.body order by x.position desc) from (
        select body,position from brand_items where brand=b.id and kind='events'
        ${
          cursor
            ? tx`and position <= (select position from brand_items
          where brand=b.id and kind='events' and id=${cursor})`
            : tx``
        }
        order by position desc ${eventPage ? tx`limit 51` : tx``}) x)`
          : tx`null`
      } as events
    from brands b join brand_totals t on t.brand=b.id where b.id=${id}`
  if (!row) return
  return {
    ...row.state,
    version: row.version,
    entries: row.entries ?? [],
    work: row.work ?? [],
    events: row.events ?? [],
  }
}

// A personal review or another exceptional workflow can change the shared
// settings/reviews. Re-evaluate such a command under the full brand write lock.
export class NeedsExclusiveEdit extends Error {}

export async function storeEdit(tx: Tx, b: Brand, before: ReturnType<typeof beforeEdit>, shared: boolean) {
  const head = encodeHead(b)
  if (head !== before.head) {
    if (shared) throw new NeedsExclusiveEdit()
    await tx`update brands set state=${head}::text::jsonb where id=${b.id}`
  }
  const d = await saveItems(tx, b, before.index)
  // This short update orders concurrent commits and includes every prior write
  // in the quota calculation. Failure rolls back items, counters and receipts.
  const [total] = await tx`update brand_totals set version=version+1, entries=entries+${d.entries},
    work=work+${d.work},events=events+${d.events} where brand=${b.id}
    returning version::float8 as version,
      (greatest(entries-1,0)+greatest(work-1,0)+greatest(events-1,0))::float8 as bytes`
  b.version = total.version
  // The stored head omits the version. The logical snapshot includes ,"version":N.
  return Buffer.byteLength(head) + Buffer.byteLength(',"version":' + b.version) + total.bytes + assetBytes(b)
}
