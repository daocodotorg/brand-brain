import type { Tools } from '../domain/types.js'

// The independent Brain distribution has no module handlers. Historical
// installation records are data only and must never grant authority.
export const moduleTools: Tools = {
  list_modules: {
    description: 'List installed modules. A standalone Brain has none.',
    fields: {},
    write: false,
    run: () => [],
  },
}
