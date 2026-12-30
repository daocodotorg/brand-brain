import { useId, useState, type FormEvent } from 'react'
import { learningConfirmation, type learningOptions } from '../domain/learningSetup'
import { learningMode, type LearningAutomation, type LearningMode } from '../domain/learningQueue'
import type { PageProps } from './shared'
import './cloud/cloud-access.css'

export type LearningOptions = ReturnType<typeof learningOptions>
const names = { observe: 'Observe', suggest: 'Suggest', adapt: 'Adapt' }

export function learningGrant(form: FormData, options: LearningOptions) {
  const mode = form.get('learningMode')
  if (mode !== 'suggest' && mode !== 'adapt') return
  return {
    mode,
    policyVersion: options.policyVersion,
    corrections: form.has('corrections'),
    results: form.has('results'),
  }
}

export function LearningChoices({
  options,
  requested,
  state,
}: {
  options: LearningOptions
  requested?: LearningMode
  state?: LearningAutomation
}) {
  const id = useId()
  const [choice, setChoice] = useState<LearningMode>('adapt')
  const mode = requested ?? choice
  if (!requested && options.configured)
    return <small>This brand already has learning settings. They’ll stay the same.</small>
  if (!requested && options.blocked) return <small>Brand rules block agent learning.</small>
  return (
    <div className="connect-learning">
      <div className="connect-heading">
        {!requested && <label htmlFor={id}>Brand learning</label>}
        <a href="https://docs.daoco.org/brain/learning" target="_blank" rel="noopener noreferrer">
          How learning works
        </a>
      </div>
      {requested ? (
        <input type="hidden" name="learningMode" value={mode} />
      ) : (
        <select
          id={id}
          name="learningMode"
          value={mode}
          onChange={(e) => setChoice(e.target.value as LearningMode)}
        >
          <option value="adapt">Adapt · Auto-save when allowed</option>
          <option value="suggest">Suggest · Always ask first</option>
          <option value="observe">Observe · No agent checks</option>
        </select>
      )}
      {mode === 'observe' ? (
        requested && (
          <p>
            Stop agent pickup and cancel the active claim. Brain keeps your feedback, results and guidelines.
            Stop the recurring task in your agent app too.
          </p>
        )
      ) : (
        <>
          <div className="connect-sources" role="group" aria-label="Learning sources">
            <label className="connect-check">
              <input type="checkbox" name="corrections" defaultChecked={state?.corrections ?? true} />
              Drafts and feedback
            </label>
            <label className="connect-check">
              <input type="checkbox" name="results" defaultChecked={state?.results ?? true} />
              Published results
            </label>
          </div>
          <small aria-live="polite">
            {mode === 'suggest'
              ? 'You review every suggestion.'
              : options.automatic
                ? 'Only new channel guidelines can save automatically.'
                : 'Your rules require review.'}{' '}
            Hourly checks may cost extra.
          </small>
        </>
      )}
    </div>
  )
}

export default function LearningConsent({ brand, actor, query, run }: PageProps & { query: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  let proposal: ReturnType<typeof learningConfirmation> | undefined
  let invalid = ''
  try {
    proposal = learningConfirmation(brand, actor, query)
  } catch (e) {
    invalid = e instanceof Error ? e.message : 'This setup link is unavailable.'
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!proposal || busy) return
    const { agent, mode, options } = proposal
    const grant = learningGrant(new FormData(event.currentTarget), options)
    if (mode !== 'observe' && !grant?.corrections && !grant?.results)
      return setError('Choose at least one source.')
    setBusy(true)
    setError('')
    try {
      await run('configure_learning', {
        ...grant,
        mode,
        agentId: agent.id,
        expectedActorId: actor.id,
        policyVersion: options.policyVersion,
        version: brand.learningAutomation?.version ?? 0,
        hourlyRequested: mode !== 'observe',
      })
      setDone(
        mode === 'observe'
          ? 'Observe saved. Return to your agent to stop the recurring task.'
          : names[mode] + ' saved. Return to your agent to finish setup and verify the schedule.',
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save learning settings.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="host-access">
      <form className="connect-agent" onSubmit={save}>
        <div className="host-top">
          <img src="/daoco.svg" alt="Daoco" />
        </div>
        <h1>Brand learning</h1>
        <p>
          {brand.name} · Signed in as {actor.name}
        </p>
        {done ? (
          <p role="status">{done}</p>
        ) : !proposal ? (
          <p role="alert">{invalid}</p>
        ) : (
          <fieldset disabled={busy}>
            <p className="connect-destination">
              Agent <bdi>{proposal.agent.name}</bdi> · {proposal.agent.id.slice(-8)}
            </p>
            <p>
              {learningMode(brand.learningAutomation) === proposal.mode
                ? 'Set up hourly checks for ' + names[proposal.mode]
                : names[learningMode(brand.learningAutomation)] + ' → ' + names[proposal.mode]}
            </p>
            <LearningChoices
              options={proposal.options}
              requested={proposal.mode}
              state={brand.learningAutomation}
            />
            {error && <p role="alert">{error}</p>}
            <button className="btn primary" type="submit">
              Confirm {names[proposal.mode]}
            </button>
            <button
              className="host-switch"
              type="button"
              onClick={() => setDone('No settings changed. You can return to your agent.')}
            >
              Cancel
            </button>
          </fieldset>
        )}
      </form>
    </main>
  )
}
