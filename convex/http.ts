import { httpRouter } from 'convex/server'
import { ConvexError, convexToJson, jsonToConvex } from 'convex/values'
import { httpAction, type ActionCtx } from './_generated/server'
import { internal } from './_generated/api'
import { mediaPartSize } from '../src/cloud/mediaRules.js'
import type { Args } from '../src/domain/types.js'

// Only the authenticated gateway moves bytes. Never mint a public storage URL
// or return a storage ID to the web process.
async function media(ctx: ActionCtx, op: string, data: Args): Promise<string> {
  const run = (op: string, data: Args) => ctx.runMutation(internal.workspace.execute, { op, data })
  if (op === 'asset:upload') {
    const { bytes, ...file } = data
    const installationId = JSON.parse(await run('asset:prepare', file))
    const body = jsonToConvex(bytes)
    if (!(body instanceof ArrayBuffer) || body.byteLength !== file.size)
      throw new ConvexError({ status: 400, error: 'Inconsistent upload.' })
    const storageId = await ctx.storage.store(new Blob([body], { type: file.type }))
    try {
      return await run('asset:commit', { ...file, installationId, storageId })
    } catch (error) {
      await ctx.storage.delete(storageId)
      throw error
    }
  }
  if (op === 'asset:part') {
    const bytes = jsonToConvex(data.bytes)
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > mediaPartSize)
      throw new ConvexError({ status: 400, error: 'Invalid file part.' })
    return run(op, { ...data, bytes })
  }
  if (op === 'asset:authorize' || op === 'asset:metadata' || op === 'asset:begin' || op === 'asset:cancel')
    return run(op, data)
  if (op === 'asset:read') {
    const { storageId, size, start, end } = JSON.parse(await run('asset:resolve', data))
    const file = await ctx.storage.get(storageId)
    if (!file || file.size !== size) throw new ConvexError({ status: 404, error: 'Missing file.' })
    const selected = file.slice(start, end + 1)
    return JSON.stringify(convexToJson(await selected.arrayBuffer()))
  }
  throw new ConvexError({ status: 404, error: 'Unknown operation.' })
}

const http = httpRouter()
http.route({
  path: '/gateway',
  method: 'POST',
  handler: httpAction(async (ctx, req) => {
    const secret = process.env.BRAIN_GATEWAY?.trim()
    if (!secret || secret.length < 32 || req.headers.get('authorization') !== 'Bearer ' + secret)
      return new Response(null, { status: 401 })
    const { op, data } = await req.json()
    try {
      const result = op.startsWith('asset:')
        ? await media(ctx, op, data)
        : await ctx.runMutation(internal.workspace.execute, { op, data })
      return new Response(result, {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      })
    } catch (e) {
      if (e instanceof ConvexError && typeof e.data?.status === 'number')
        return Response.json({ error: e.data.error }, { status: e.data.status })
      return Response.json({ error: 'Workspace unavailable.' }, { status: 500 })
    }
  }),
})
export default http
