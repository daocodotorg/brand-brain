import { internalQueryGeneric } from 'convex/server'
import { v } from 'convex/values'
import tools from '../src/tools'

// Only a trusted server that has resolved and authorized the brand may call this query.
export const summary = internalQueryGeneric({
  args: { brandName: v.string() },
  returns: v.object({ text: v.string() }),
  handler: (_ctx, args) => tools.summary(args),
})
