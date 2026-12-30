import { GiB, includedStorage, maxArchiveStorage } from '../domain/storage'

// Deployment is a property of the running service. It never comes from an
// account, a request, a brand export or an agent's permissions.
export function deployment(env: NodeJS.ProcessEnv) {
  const destination = env.BRAIN_HOSTED_URL
  return {
    edition: 'self-hosted' as const,
    ...(destination && { hostedUrl: validateOrigin(destination, 'BRAIN_HOSTED_URL') }),
  }
}

function validateOrigin(value: string | undefined, name: string) {
  const url = URL.parse(value || '')
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    )
  )
    throw Error(name + ' must be an HTTPS origin or a local loopback HTTP origin')
  return url.origin
}

// This is a logical allowance per brand. The database and the file store
// may share physical capacity with other brands or have independent limits.
export function storagePolicy(env: NodeJS.ProcessEnv) {
  const raw = env.BRAIN_STORAGE_GIB?.trim()
  const max = maxArchiveStorage / GiB
  if (raw && (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > max))
    throw Error('BRAIN_STORAGE_GIB must be a whole number from 1 to ' + max + '.')
  // Return only the installation type to owners, never the endpoint or credentials.
  const storageHost =
    env.S3_ENDPOINT === 'http://storage:9000'
      ? 'docker'
      : env.STORAGE_HOST && env.S3_ENDPOINT === 'http://' + env.STORAGE_HOST + ':9000'
        ? 'render'
        : env.RAILWAY_PROJECT_ID && env.RAILWAY_SERVICE_ID
          ? 'railway'
          : 's3'
  return { limit: raw ? Number(raw) * GiB : includedStorage, storageHost } as const
}

export type Deployment = {
  // The Convex adapter reports "hosted" when it runs outside the self-hosted Docker setup.
  edition: 'self-hosted' | 'hosted'
  hostedUrl?: string
  candidate?: boolean
}
export const profile = deployment(process.env)
export const installationStorage = storagePolicy(process.env)
export const sessionCookie = 'brain'
