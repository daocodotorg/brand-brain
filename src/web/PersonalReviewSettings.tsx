import { useState } from 'react'
import { personalReview, type PersonalReview } from '../domain/personalReview'
import { draftChoices } from '../domain/reviewPreferences'
import type { PageProps } from './shared'
import './personal-review.css'

type Props = Pick<PageProps, 'brand' | 'actor' | 'run' | 'notify'>

export default function PersonalReviewSettings({ brand, actor, run, notify }: Props) {
  const saved = personalReview(brand, actor.id)
  const [draft, edit] = useState<PersonalReview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (actor.kind !== 'person' || actor.role === 'viewer') return null
  const current = draft ?? saved
  const changed =
    current.mode !== saved.mode ||
    (current.mode !== 'default' && (current.reason?.trim() ?? '') !== (saved.reason ?? ''))
  const conflict = !!draft && draft.version !== saved.version
  function discard() {
    edit(undefined)
    setError('')
  }
  return (
    <form
      className="personal-review"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!changed || busy || conflict) return
        setBusy(true)
        setError('')
        try {
          await run('set_personal_review', {
            version: current.version,
            mode: current.mode,
            reason: current.mode === 'default' ? '' : (current.reason?.trim() ?? ''),
          })
          discard()
          notify('Review preference saved')
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not save your preference.')
        } finally {
          setBusy(false)
        }
      }}
    >
      <div className="rv-choice">
        <div>
          <label htmlFor="personal-review-choice">My agent requests</label>
          <small id="personal-review-help" aria-live="polite">
            {current.mode === 'default'
              ? 'Agents can return drafts directly in Agent runs or linked chats.'
              : current.mode === 'require'
                ? 'New drafts from Ask and linked chats go to Reviews.'
                : 'Skip review for new drafts in Ask and linked chats. Book and module rules still apply.'}
          </small>
        </div>
        <select
          id="personal-review-choice"
          aria-describedby="personal-review-help"
          disabled={busy || conflict}
          value={current.mode}
          onChange={(e) => edit({ ...current, mode: e.target.value as PersonalReview['mode'] })}
        >
          {Object.entries(draftChoices).map(([mode, label]) => (
            <option key={mode} value={mode}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {current.mode !== 'default' && (
        <label className="personal-reason">
          Why? (optional)
          <input
            value={current.reason ?? ''}
            maxLength={240}
            disabled={busy || conflict}
            placeholder={current.mode === 'require' ? 'Check product claims' : 'Internal research notes'}
            onChange={(e) => edit({ ...current, reason: e.target.value })}
          />
          <small>Shared with your team and the agent on new requests.</small>
        </label>
      )}
      {(error || conflict) && (
        <p role="alert">{conflict ? 'Your preference changed elsewhere. Discard to see it.' : error}</p>
      )}
      {(changed || conflict) && (
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={discard}>
            Discard
          </button>
          <button type="submit" className="btn primary" disabled={busy || conflict}>
            Save preference
          </button>
        </div>
      )}
    </form>
  )
}
