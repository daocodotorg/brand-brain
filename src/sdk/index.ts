// This entry point is also used in generated modules. Keep it free of host and runtime dependencies.
export const MODULE_SDK_VERSION = 1
export const MODULE_CAPABILITIES = Object.freeze([
  'brand.read',
  'files.read',
  'files.write',
  'reviews.create',
  'learning.submit',
  'work.create',
  'provider.read',
  'provider.write',
] as const)

export type ModuleCapability = (typeof MODULE_CAPABILITIES)[number]
export type ModuleTool = { name: string; description: string; operation: string }
export type ModuleManifest = {
  id: string
  name: string
  version: string
  sdkVersion: typeof MODULE_SDK_VERSION
  navigation: { path: string; label: string }[]
  tools: ModuleTool[]
  capabilities: ModuleCapability[]
  ui: string
}

export type ModulePageProps = {
  page: string
  moduleId: string
  run: (name: string, args: Record<string, unknown>) => Promise<unknown>
}

// The host supplies the authorized context. The caller supplies no arguments.
export type SummaryHandler = (context: { brandName: string }) => string | { text: string }

function invalid(field: string, reason: string): never {
  throw new TypeError(`Invalid module manifest ${field}: ${reason}`)
}

function record(value: unknown, field: string, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    invalid(field, 'expected an object')
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) invalid(field, 'unexpected field')
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) invalid(`${field}.${key}`, 'missing field')
  }
  return value as Record<string, unknown>
}

function text(value: unknown, field: string, limit: number, pattern?: RegExp) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > limit ||
    value.trim() !== value ||
    /[\p{Cc}\p{Cf}]/u.test(value) ||
    (pattern && !pattern.test(value))
  )
    invalid(field, 'expected valid text')
  return value
}

function list<T>(
  value: unknown,
  field: string,
  limit: number,
  parse: (entry: unknown, field: string) => T,
  key: (entry: T) => string,
) {
  if (!Array.isArray(value) || value.length > limit || (!value.length && field !== 'capabilities'))
    invalid(field, 'invalid array length')
  const seen = new Set<string>()
  return Array.from(value, (entry, i) => {
    const item = parse(entry, `${field}[${i}]`)
    const id = key(item)
    if (seen.has(id)) invalid(field, 'duplicate entry')
    seen.add(id)
    return item
  })
}

const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const uiPath = /^web\/(?:[a-zA-Z][a-zA-Z0-9_-]*\/)*[a-zA-Z][a-zA-Z0-9_-]*\.tsx$/

function identifier(value: unknown, field: string, max: number, pattern: RegExp) {
  const id = text(value, field, max, pattern)
  if (Object.hasOwn(Object.prototype, id) || id === 'prototype') invalid(field, 'reserved identifier')
  return id
}

/** Parse the JSON descriptor only. The host must separately approve routes, tools and grants. */
export function parseModuleManifest(raw: unknown): ModuleManifest {
  const m = record(raw, 'root', [
    'id',
    'name',
    'version',
    'sdkVersion',
    'navigation',
    'tools',
    'capabilities',
    'ui',
  ])
  if (m.sdkVersion !== MODULE_SDK_VERSION) invalid('sdkVersion', `expected ${MODULE_SDK_VERSION}`)
  return {
    id: identifier(m.id, 'id', 48, slug),
    name: text(m.name, 'name', 80),
    version: text(m.version, 'version', 32, stableVersion),
    sdkVersion: m.sdkVersion,
    navigation: list(
      m.navigation,
      'navigation',
      32,
      (entry, field) => {
        const item = record(entry, field, ['path', 'label'])
        const path = text(item.path, field + '.path', 128)
        for (const segment of path.split('/')) identifier(segment, field + '.path', 48, slug)
        return { path, label: text(item.label, field + '.label', 80) }
      },
      (item) => item.path,
    ),
    tools: list(
      m.tools,
      'tools',
      128,
      (entry, field) => {
        const tool = record(entry, field, ['name', 'description', 'operation'])
        return {
          name: identifier(tool.name, field + '.name', 64, /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/),
          description: text(tool.description, field + '.description', 1024),
          operation: identifier(
            tool.operation,
            field + '.operation',
            80,
            /^[a-z][a-zA-Z0-9]*(?:_[a-z0-9]+)*$/,
          ),
        }
      },
      (tool) => tool.name,
    ),
    capabilities: list(
      m.capabilities,
      'capabilities',
      MODULE_CAPABILITIES.length,
      (entry, field) => {
        const capability = MODULE_CAPABILITIES.find((known) => known === entry)
        return capability ?? invalid(field, 'unknown capability')
      },
      (capability) => capability,
    ),
    ui: text(m.ui, 'ui', 160, uiPath),
  }
}
