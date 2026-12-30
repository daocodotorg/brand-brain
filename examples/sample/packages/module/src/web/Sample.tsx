import { useState } from 'react'
import type { ModulePageProps } from '../sdk/index'

export default function ModulePage({ moduleId, page, run }: ModulePageProps) {
  const [result, setResult] = useState('')
  const [pending, setPending] = useState(false)

  async function load() {
    setPending(true)
    setResult('')
    try {
      const reply = await run('sample_summary', {})
      if (typeof reply === 'string') setResult(reply)
      else if (reply && typeof reply === 'object' && 'text' in reply && typeof reply.text === 'string')
        setResult(reply.text)
      else setResult('The summary was unavailable.')
    } catch {
      setResult('Could not load the summary. Check access and try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <section data-module={moduleId} data-page={page}>
      <h2>Sample</h2>
      <button type="button" onClick={load} disabled={pending}>
        {pending ? 'Loading…' : 'Show brand summary'}
      </button>
      <p role="status">{result}</p>
    </section>
  )
}
