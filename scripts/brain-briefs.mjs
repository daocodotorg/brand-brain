import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const minute = 60_000
const outputLimit = 20_000
const validId = (id) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)

// The operator chooses the command. All brand and brief content crosses stdin as data.
export async function draft([program, ...args], env, input, signal) {
  const workerEnv = {}
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'USERPROFILE']) {
    if (env[key]) workerEnv[key] = env[key]
  }
  const child = spawn(program, args, { env: workerEnv, stdio: ['pipe', 'pipe', 'ignore'], shell: false })
  const chunks = []
  let bytes = 0
  let failed = false
  const kill = () => {
    failed = true
    child.kill('SIGKILL')
    child.stdin.destroy()
    child.stdout.destroy()
  }
  signal.addEventListener('abort', kill, { once: true })
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
      child.stdin.once('error', kill)
      child.stdout.once('error', kill)
      child.stdout.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > 4 * outputLimit) kill()
        else chunks.push(chunk)
      })
      child.stdin.end(JSON.stringify(input) + '\n')
    })
    if (code !== 0 || failed) throw Error()
    const output = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)).trim()
    if (!output || output.length > outputLimit) throw Error()
    return output
  } finally {
    signal.removeEventListener('abort', kill)
  }
}

// Never log an HTTP error body, command, child output or brand content.
async function tool(call, name, body, signal) {
  try {
    const result = await call(name, body, signal)
    if (result === undefined) throw Error()
    return result
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : undefined
    const reason = status ? 'HTTP ' + status : 'connection error'
    throw Object.assign(Error(name + ' failed (' + reason + '). Check Work and the agent connection.'), {
      status,
    })
  }
}

async function pickup({ brandId, args, env, call }, signal) {
  const jobs = await tool(call, 'list_briefs', { brandId }, signal)
  if (!Array.isArray(jobs)) throw Error('Invalid brief list')
  const brief = jobs.find((job) => job?.status === 'open')
  if (!brief) return { status: 'idle' }
  const { id, version, prompt } = brief
  if (
    !validId(id) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof prompt !== 'string' ||
    !prompt.trim()
  )
    throw Error('Invalid brief')

  // Finish in-flight writes even on shutdown so we know whether we hold a claim.
  signal.throwIfAborted()
  const claim = await tool(call, 'claim_brief', { brandId, id, version, requestId: randomUUID() })
  const expiry = Date.parse(claim?.expiresAt)
  if (
    claim?.id !== id ||
    claim.status !== 'claimed' ||
    !Number.isSafeInteger(claim.version) ||
    claim.version <= version ||
    !Number.isSafeInteger(claim.generation) ||
    claim.generation < 1 ||
    !Number.isFinite(expiry)
  )
    throw Error('Invalid brief claim')
  const ref = { brandId, id, version: claim.version, generation: claim.generation }
  const release = () =>
    tool(call, 'update_brief', { ...ref, action: 'release', requestId: randomUUID() }).catch(() => {})
  let context
  let timeout
  try {
    signal.throwIfAborted()
    context = await tool(call, 'get_brief', { brandId, task: prompt }, signal)
    if (!context || typeof context !== 'object' || Array.isArray(context))
      throw Error('Invalid brand context')
    signal.throwIfAborted()
    timeout = Math.min(25 * minute, expiry - Date.now() - 90_000)
    if (timeout <= 0) throw Error('Brief claim is expiring. Check the local clock.')
  } catch (error) {
    await release()
    throw error
  }

  let output
  try {
    output = await draft(
      args,
      env,
      { brandId, brief, context },
      AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    )
  } catch {
    if (signal.aborted) await release()
    // Leave regular failures claimed until expiry to avoid a loop of paid executions.
    throw Error('Brief worker failed, timed out or returned invalid text. Check the worker before retrying.')
  }

  const body = { ...ref, action: 'request_review', output, requestId: randomUUID() }
  const submit = () => tool(call, 'update_brief', body)
  // Only replay the identical delivery. A conflict means the work has changed.
  const result = await submit().catch((error) => {
    if (error.status && error.status < 500) throw error
    return submit()
  })
  if (result?.id !== id || !Number.isSafeInteger(result.version) || result.version <= claim.version)
    throw Error('Unconfirmed delivery. Check Work.')
  if (result.status === 'completed' && result.reviewSkipped === true && result.reviewId === undefined)
    return { status: 'completed', id, version: result.version, reviewSkipped: true }
  if (result.status !== 'open' || result.reviewSkipped || !validId(result.reviewId))
    throw Error('Unconfirmed delivery. Check Work.')
  return { status: 'submitted', id, version: result.version, reviewId: result.reviewId }
}

export async function watchBriefs(options, runOnce = pickup) {
  const stop = new AbortController()
  const shutdown = () => stop.abort()
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  try {
    let delay = 30_000
    while (!stop.signal.aborted) {
      try {
        const receipt = await runOnce(options, stop.signal)
        if (options.once) return receipt
        if (receipt.status !== 'idle') {
          console.log(JSON.stringify(receipt))
          delay = 30_000
        }
      } catch (error) {
        if (stop.signal.aborted) break
        if (options.once || [401, 403].includes(error.status)) throw error
        console.error(error.message)
      }
      await sleep(delay, undefined, { signal: stop.signal }).catch(() => {})
      delay = Math.min(delay * 2, 2 * minute)
    }
    return { status: 'stopped' }
  } finally {
    process.off('SIGTERM', shutdown)
    process.off('SIGINT', shutdown)
  }
}
