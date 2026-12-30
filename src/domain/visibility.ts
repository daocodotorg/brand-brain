export const engines = {
  openai_web_search: 'ChatGPT',
  perplexity: 'Perplexity',
  gemini_grounded: 'Gemini',
  claude: 'Claude',
  google_ai_mode: 'AI Mode',
  google_ai_overview: 'AI Overviews',
}
export type Engine = keyof typeof engines
export const engineIds = Object.keys(engines) as Engine[]
export const questionKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}&]+/gu, ' ')
    .trim()
export type Snapshot = {
  /** Keep the sample label even when an individual answer is copied out of its report. */
  simulated?: true
  /** Self-reported provenance only. No provider verification. */
  entry?: 'manual' | 'summary'
  engine: Engine
  promptText: string
  status: 'ok' | 'error' | 'not_configured' | 'no_answer'
  mentioned: boolean
  cited: boolean
  mentionRank?: number
  answerSource?: 'api' | 'consumer'
  answerExcerpt?: string
  citedUrls?: string[]
  evidenceTrimmed?: boolean
  sources: { url: string; domain: string }[]
  competitors: { name: string; mentioned: boolean; cited: boolean }[]
}
