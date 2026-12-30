import type { Hono } from 'hono'
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js'
import type { Args, Tools } from '../domain/types'
import { buildMcpCatalog, type ReadInstallations } from './mcpCatalog.js'

export function mountMcp(
  app: Hono,
  tools: Tools,
  invoke: (req: Request, tool: string, args: Args) => Promise<any>,
  authenticate: (req: Request) => Promise<void>,
  getAsset?: (
    req: Request,
    brand: string,
    asset: string,
  ) => Promise<{ asset: { type: string }; data?: Uint8Array }>,
  readInstallations?: ReadInstallations,
  listUpfront?: (req: Request) => boolean,
): void {
  const catalog = buildMcpCatalog(tools)
  app.all('/mcp', async (c) => {
    const req = c.req.raw
    if (req.method !== 'POST') {
      return c.body(null, 405, { Allow: 'POST' })
    }
    const origin = req.headers.get('origin')
    if (origin !== null && origin !== (process.env.PUBLIC_ORIGIN || new URL(req.url).origin)) {
      return c.json({ error: 'Invalid origin' }, 403)
    }
    // An empty Authorization header must never fall back to an owner's session cookie.
    if (!/^Bearer \S+$/i.test(req.headers.get('authorization') ?? '')) {
      return c.json({ error: 'Agent token required' }, 401, { 'WWW-Authenticate': 'Bearer' })
    }
    try {
      await authenticate(req)
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (status === 403) return c.json({ error: 'Forbidden' }, 403)
      if (status !== 401) throw error
      return c.json({ error: 'Invalid agent token' }, 401, { 'WWW-Authenticate': 'Bearer' })
    }

    // Each POST owns its transport and authenticated request, including concurrent calls.
    const preference = req.headers.get('x-daoco-tool-search')?.trim().toLowerCase()
    const upfront = preference !== 'on' && listUpfront?.(req) === true
    const native = upfront || preference === 'off'
    const server = new McpServer(
      { name: 'daoco-brand-brain', version: '0.1.0' },
      {
        capabilities: { tools: {} },
        instructions: native ? catalog.nativeInstructions : catalog.instructions,
      },
    )
    if (getAsset)
      server.registerResource(
        'Brand file',
        new ResourceTemplate('brain://brands/{brand}/assets/{asset}', { list: undefined }),
        { description: 'Get a private brand file by URI from list_assets.' },
        async (uri, vars) => {
          try {
            const { asset, data } = await getAsset(req, String(vars.brand), String(vars.asset))
            if (!data)
              return {
                contents: [
                  {
                    uri: uri.href,
                    mimeType: 'text/plain',
                    text: 'This file is too large to inline. Use the path from list_assets with an authenticated HTTP GET. Byte ranges are supported.',
                  },
                ],
              }
            return {
              contents: [{ uri: uri.href, mimeType: asset.type, blob: Buffer.from(data).toString('base64') }],
            }
          } catch {
            throw new Error('File unavailable')
          }
        },
      )
    // Direct, cached and discovered names all reach the same typed operation.
    // Do not register every tool again for each stateless POST.
    server.server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
      try {
        const modules = native ? ((await readInstallations?.(req)) ?? new Map()) : undefined
        return catalog.list(modules, params?.cursor, upfront)
      } catch {
        throw new McpError(ErrorCode.InvalidParams, 'Unable to list tools. Refresh without a cursor.')
      }
    })
    server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      try {
        if (upfront && !Object.hasOwn(tools, params.name)) {
          return { isError: true, content: [{ type: 'text', text: 'Unknown tool. Refresh tools/list.' }] }
        }
        const input = params.arguments ?? {}
        let result
        if (params.name === 'search_tools') {
          result = await catalog.search(input, async (brandId) => {
            if (!readInstallations) throw Error('Missing agent grant resolver')
            return readInstallations(req, brandId)
          })
        } else {
          const { name, args } = catalog.resolve(params.name, input)
          result = (await invoke(req, name, args)) ?? null
        }
        const structuredContent =
          typeof result === 'object' && result !== null && !Array.isArray(result) ? result : { result }
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent }
      } catch (error) {
        const status = (error as { status?: number })?.status
        const text =
          status && status >= 400 && status < 500 && error instanceof Error
            ? error.message
            : 'Internal tool error'
        return { isError: true, content: [{ type: 'text' as const, text }] }
      }
    })
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    try {
      await server.connect(transport)
      return await transport.handleRequest(req)
    } finally {
      await server.close()
    }
  })
}
