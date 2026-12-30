import type { MutationCtx } from './_generated/server'
import { rateError, type Allowance } from '../src/domain/agentSafety.js'
import { lookup, put } from './tickets'

export async function reserve(db: MutationCtx['db'], budgets: Allowance[]) {
  for (const bucket of budgets) {
    const key = 'usage:' + bucket.key
    const row = await lookup(db, key)
    const live = row && row.expires > Date.now()
    const value = (live ? row.value : 0) + bucket.units
    if (value > bucket.limit)
      throw rateError(bucket, Math.ceil((live ? row.expires - Date.now() : bucket.window) / 1000))
    if (live) await db.patch(row._id, { value })
    else await put(db, key, value, bucket.window)
  }
}
