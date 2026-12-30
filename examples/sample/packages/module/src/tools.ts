import type { SummaryHandler } from './sdk/index'

// The host authorizes brand.read and supplies the brand name from its own session.
const tools = {
  summary: ({ brandName }) => ({ text: 'Sample is connected to ' + brandName + '.' }),
} satisfies Record<string, SummaryHandler>

export default tools
