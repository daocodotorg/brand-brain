import type { MutationCtx } from './_generated/server'

type Db = MutationCtx['db']
export async function lookup(db: Db, key: string) {
  return db
    .query('tickets')
    .withIndex('key', (q) => q.eq('key', key))
    .unique()
}
export async function ticket(db: Db, key: string, consume = false) {
  const row = await lookup(db, key)
  if (!row || row.expires <= Date.now()) return null
  if (consume) await db.delete(row._id)
  return row.value
}
export async function put(db: Db, key: string, value: any, ttl: number) {
  const row = await lookup(db, key)
  const expires = Date.now() + ttl
  if (row) await db.patch(row._id, { value, expires })
  else await db.insert('tickets', { key, value, expires })
}
