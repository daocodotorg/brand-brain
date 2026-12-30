import { useState } from 'react'
import { reviewChange } from '../domain/reviewPreferences'
import { ArrowRight } from './Icons'
import type { PageProps } from './shared'
import { useReviewers } from './useReviewers'
import './review-preference-change.css'

export default function ReviewPreferenceChange(props: PageProps & { query: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const stages = new URLSearchParams(props.query).get('change') === 'stages'
  const loadTeam = stages && props.actor.kind === 'person' && props.actor.role === 'owner'
  const { team, failed } = useReviewers(props, loadTeam)
  if (loadTeam && !team && !failed) return <small role="status">Checking reviewers…</small>
  let change: ReturnType<typeof reviewChange> | undefined
  let invalid = ''
  try {
    change = reviewChange(props.brand, props.actor, props.query, team)
  } catch (e) {
    invalid = e instanceof Error ? e.message : 'This review settings link is unavailable.'
  }

  function dismiss() {
    props.navigate('settings', 'reviews')
  }

  async function save() {
    if (!change || busy) return
    const hash = location.hash
    setBusy(true)
    setError('')
    try {
      await props.run(change.tool, { ...change.args, expectedActorId: props.actor.id })
      props.notify('Review settings saved')
      if (location.hash === hash) dismiss()
    } catch (e) {
      // Replace the temporary message from run with an inline error while this link is open.
      if (location.hash === hash) props.notify('')
      setError(e instanceof Error ? e.message : 'Could not save review settings.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      id="settings-reviews"
      className="set-group review-change"
      aria-labelledby="settings-title-reviews"
    >
      <header>
        <h2 id="settings-title-reviews">{change?.title ?? 'Review settings'}</h2>
        <p>{props.brand.name}</p>
      </header>
      {change && (
        <div className="set-form">
          <div
            className={
              stages || change.before.length + change.after.length > 80
                ? 'review-change-choices review-change-stacked'
                : 'review-change-choices'
            }
          >
            <div>
              <small>Current</small>
              {change.before}
            </div>
            <ArrowRight size={18} className="muted" />
            <div>
              <small>Proposed</small>
              <strong>{change.after}</strong>
            </div>
          </div>
          <p>{change.impact}</p>
        </div>
      )}
      {(invalid || error) && (
        <p role="alert" className="set-note">
          {invalid || error}
        </p>
      )}
      <div className="row">
        {change && (
          <button type="button" className="btn primary" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save change'}
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={dismiss}>
          {change ? 'Cancel' : 'Back to review settings'}
        </button>
      </div>
    </section>
  )
}
