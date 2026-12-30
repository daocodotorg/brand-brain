#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { watchBriefs } from './brain-briefs.mjs'
import { agentMedia } from './brain-media.mjs'

const usage = `Set BRAIN_URL to the Brain origin, e.g. http://127.0.0.1:3489.

  brain bootstrap OWNER EMAIL BRAND AGENT
      Set BRAIN_SETUP_TOKEN and BRAIN_PASSWORD. Capture stdout as BRAIN_TOKEN.
  brain mint EMAIL AGENT BRAND_ID [BRAND_ID ...]
      Set BRAIN_PASSWORD for the owner. Capture stdout as a new agent token.
  brain login-code EMAIL
      Request an email sign-in code for an existing Convex owner.
  brain mint-brain EMAIL AGENT BRAND_ID
      Set BRAIN_EMAIL_CODE. Grant one Convex brand's Book, briefs, media requests,
      chat work, research, results and opt-in sharing. No modules or publishing.
      Capture stdout as a new agent token.
  brain watch-briefs BRAND_ID [--once] -- PROGRAM [ARG ...]
      Pick up queued briefs and send drafts for human review. Set BRAIN_TOKEN.
      PROGRAM reads JSON on stdin and writes plain text to stdout.
  brain watch-learning BRAND_ID [--once] -- PROGRAM [ARG ...]
      Process assigned learning tasks via MCP. PROGRAM reads and writes JSON.
  brain media-reference BRAND_ID WORK_ID VERSION REFERENCE_ID FILE
      Save an assigned private reference to a new file. Set BRAIN_TOKEN.
  brain deliver-media BRAND_ID WORK_ID VERSION FILE
      Complete an assigned image or video request. Use the exact version from
      list_media_requests, or claim_media_request for a shared job. Set BRAIN_TOKEN. Maximum 1 GiB.
  brain TOOL [JSON]
      Set BRAIN_TOKEN. Arguments default to {}. Prints the JSON result.`

function required(value, name) {
  if (!value?.trim()) throw new Error(`Missing ${name}`)
  return value
}

function parseArgs(json = '{}') {
  let args
  try {
    args = JSON.parse(json)
  } catch {
    throw new Error('Tool arguments must be valid JSON')
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Tool arguments must be a JSON object')
  }
  return args
}

// A local envelope is untrusted input. Its producer never chooses the Brain
// URL, credential, target brand or which installation is currently active.
export async function run([command, ...params], env, request = fetch, input = process.stdin) {
  if (command === '--help' || command === '-h') return usage
  if (!command) throw new Error(usage)
  const url = new URL(required(env.BRAIN_URL, 'BRAIN_URL'))
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('BRAIN_URL must be an HTTP(S) origin without credentials or a path')
  }

  async function api(path, headers, body, signal) {
    const timeout = AbortSignal.timeout(30_000)
    const response = await request(new URL(path, url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    })
    const data = await response.json().catch(() => undefined)
    if (!response.ok)
      throw Object.assign(new Error(`HTTP ${response.status}: ${data?.error ?? 'Request failed'}`), {
        status: response.status,
      })
    return { data, headers: response.headers }
  }

  async function ownerSession(path, fields) {
    const { headers } = await api(path, {}, fields)
    const cookie = headers
      .getSetCookie()
      .map((value) => value.split(';', 1)[0])
      .join('; ')
    if (!cookie) throw new Error('Missing owner session cookie')
    return cookie
  }

  async function mint(cookie, name, brandIds, grants) {
    const { data } = await api('/api/agents', { cookie }, { name, brandIds, ...grants })
    return required(data?.token, 'agent token in response')
  }

  if (command === 'bootstrap') {
    if (params.length !== 4 || params.some((arg) => !arg.trim())) throw new Error(usage)
    const [name, email, brand, agent] = params
    const cookie = await ownerSession('/api/setup', {
      setupToken: required(env.BRAIN_SETUP_TOKEN, 'BRAIN_SETUP_TOKEN'),
      password: required(env.BRAIN_PASSWORD, 'BRAIN_PASSWORD'),
      name,
      email,
      brand,
    })
    const { data: me } = await api('/api/me', { cookie })
    const brands = me?.brands?.filter((item) => item.name === brand.trim())
    if (brands?.length !== 1 || !brands[0].id) {
      throw new Error('Could not uniquely identify the new brand. No agent was created.')
    }
    return mint(cookie, agent, [brands[0].id])
  }

  if (command === 'mint') {
    if (params.length < 3 || params.some((arg) => !arg.trim())) throw new Error(usage)
    const [email, agent, ...brandIds] = params
    const cookie = await ownerSession('/api/login', {
      email,
      password: required(env.BRAIN_PASSWORD, 'BRAIN_PASSWORD'),
    })
    return mint(cookie, agent, brandIds)
  }

  if (command === 'login-code' || command === 'mint-brain') {
    if (params.length !== (command === 'login-code' ? 1 : 3) || params.some((arg) => !arg.trim()))
      throw Error(usage)
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw Error('Use an HTTPS BRAIN_URL for remote sign-in')
    const [email, agent, brandId] = params
    // A PostgreSQL deployment has a different, brand-wide credential model.
    const { data: methods } = await api('/api/status', {})
    if (!methods?.candidate || !methods.email) throw Error('Convex email sign-in is unavailable')
    if (command === 'login-code') {
      await api('/api/auth/email/start', {}, { email })
      return 'Check your email or local inbox for the sign-in code.'
    }
    const code = required(env.BRAIN_EMAIL_CODE, 'BRAIN_EMAIL_CODE')
    const cookie = await ownerSession('/api/auth/email/verify', { email, code })
    try {
      return await mint(cookie, agent, [brandId], { independent: true, media: true })
    } finally {
      // A logout failure must not hide a token that has already been issued.
      await api('/api/logout', { cookie }, {}).catch(() => {})
    }
  }

  if (command === 'watch-briefs' || command === 'watch-learning') {
    const [brandId, ...args] = params
    const once = args[0] === '--once'
    if (once) args.shift()
    if (!brandId?.trim() || brandId.startsWith('-') || args.shift() !== '--' || !args[0]?.trim())
      throw Error(usage)
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw Error('Use an HTTPS BRAIN_URL for remote brief pickup')
    const headers = { Authorization: 'Bearer ' + required(env.BRAIN_TOKEN, 'BRAIN_TOKEN') }
    if (command === 'watch-learning') {
      const { watchLearning } = await import('./brain-learning.mjs')
      return JSON.stringify(await watchLearning({ url, headers, request, brandId, once, args, env }))
    }
    const call = async (name, body, signal) => (await api('/api/tools/' + name, headers, body, signal)).data
    return JSON.stringify(await watchBriefs({ brandId, once, args, env, call }))
  }

  if (command === 'deliver-media' || command === 'media-reference') {
    const reference = command === 'media-reference'
    if (params.length !== (reference ? 5 : 4) || params.some((arg) => !arg.trim())) throw Error(usage)
    const token = required(env.BRAIN_TOKEN, 'BRAIN_TOKEN')
    return JSON.stringify(await agentMedia(url, token, request, params), null, 2)
  }

  if (!/^[\w.-]+$/.test(command) || command === '.' || command === '..' || params.length > 1) {
    throw new Error(usage)
  }
  const token = required(env.BRAIN_TOKEN, 'BRAIN_TOKEN')
  const { data } = await api(
    `/api/tools/${command}`,
    { Authorization: `Bearer ${token}` },
    parseArgs(params[0]),
  )
  if (data === undefined) throw new Error('Expected JSON from Brain')
  return JSON.stringify(data, null, 2)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await run(process.argv.slice(2), process.env))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
