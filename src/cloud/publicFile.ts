import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { check } from '../domain/types.js'

// Resolve once, then connect to the checked IPv4 address. Keep the original
// host for SNI and certificate verification. Never forward cookies or follow redirects.
const blocked = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '168.63.129.16/32',
]) {
  const [ip, bits] = cidr.split('/')
  blocked.addSubnet(ip, Number(bits))
}

export function publicAddress(ip: string) {
  return isIP(ip) === 4 && !blocked.check(ip)
}

export async function publicFile(input: string, maxBytes: number, types: string[]) {
  const url = input.length <= 4096 && URL.parse(input)
  check(
    url &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      !isIP(url.hostname) &&
      !url.hostname.includes(':') &&
      url.hostname.includes('.') &&
      !url.hostname.endsWith('.'),
    'Use a direct public HTTPS link with a domain name.',
  )
  const signal = AbortSignal.timeout(12000)
  const addresses = await lookup(url.hostname, { family: 4, all: true }).catch(() => [])
  check(addresses.length && addresses.every(({ address }) => publicAddress(address)), 'Use a public website.')
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(
      {
        hostname: addresses[0].address,
        servername: url.hostname,
        headers: { Host: url.hostname, Accept: types.join(', ') },
        path: url.pathname + url.search,
        agent: false,
        signal,
      },
      resolve,
    ).once('error', () => reject(new Error('Unable to fetch the public file.')))
  })
  try {
    check(response.statusCode === 200, 'Use a direct file link without redirects.')
    const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
    check(type && types.includes(type), 'Unsupported website file type.')
    check(Number(response.headers['content-length'] ?? 0) <= maxBytes, 'Website file is too large.', 413)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      check(size <= maxBytes, 'Website file is too large.', 413)
      chunks.push(chunk)
    }
    check(size && response.complete, 'Incomplete website file.')
    return { type, bytes: Buffer.concat(chunks, size) }
  } finally {
    response.destroy()
  }
}
