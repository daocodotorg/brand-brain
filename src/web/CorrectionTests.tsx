import { useState, type FormEvent } from 'react'
import {
  checkCopy,
  correctionStats,
  correctionTests,
  draftChannel,
  rejectedCopy,
  scopeLabels,
  testScopes,
  type CorrectionTest,
  type TestScope,
} from '../domain/correctionTests'
import { resultReviewer } from '../domain/outcomes'
import type { Brand, Review } from '../domain/types'
import { ArrowRight, CircleCheck, Lightbulb } from './Icons'
import type { PageProps } from './shared'
import './correction-tests.css'

type Props = Pick<PageProps, 'actor' | 'brand' | 'run' | 'notify' | 'openItem'>
const channelOf = (brand: Brand, review: Review) =>
  draftChannel(
    review,
    brand.work.find((w) => w.id === review.workId),
  )
const options = testScopes.map((s) => (
  <option key={s} value={s}>
    {scopeLabels[s]}
  </option>
))

function Matches({ matches }: { matches: CorrectionTest[] }) {
  return (
    <aside className="correction-warning" aria-label="Repeated phrases">
      <strong>Check the wording</strong>
      {matches.map((t) => (
        <div key={t.id}>
          “{t.phrase}” came up in an earlier review. Try “{t.example}”
        </div>
      ))}
      <small>These suggestions don’t block approval.</small>
    </aside>
  )
}

export function CorrectionWarnings({ brand, review }: { brand: Brand; review: Review }) {
  const tests = correctionTests(brand)
  if (!tests.length || review.status !== 'waiting') return null
  const channel = channelOf(brand, review)
  if (!channel) return null
  const matches = checkCopy(tests, channel, review.body)
  return matches.length ? <Matches matches={matches} /> : null
}

export function SaveTest({ p, review }: { p: Props; review: Review }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const rejected = rejectedCopy(review)
  if (!resultReviewer(p.brand, p.actor) || !rejected) return null
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = e.currentTarget
    const { scope, phrase, example } = Object.fromEntries(new FormData(form))
    setBusy(true)
    setError('')
    try {
      await p.run('save_correction_test', {
        reviewId: review.id,
        reviewVersion: review.version,
        scope,
        phrase,
        example,
      })
      setSaved(true)
      p.notify('Test saved in Learning')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this test.')
    } finally {
      setBusy(false)
    }
  }
  if (saved)
    return (
      <div className="learn-heading">
        <span className="learn-state saved" role="status">
          <CircleCheck size={15} /> Saved in Tests
        </span>
        <button type="button" className="learn-link" onClick={() => setSaved(false)}>
          Add another phrase
        </button>
      </div>
    )
  return (
    <details className="learn-form">
      <summary>
        <Lightbulb size={16} />
        Save as a test
      </summary>
      <form onSubmit={submit}>
        <p>
          Reviews will flag the exact phrase, ignoring case and spacing. Your example stays with the team and
          won’t change the Book.
        </p>
        <label>
          Check in
          <select name="scope" defaultValue={channelOf(p.brand, review)}>
            {options}
          </select>
        </label>
        {rejected !== review.body && (
          <p className="rejected-copy">
            <small>Rejected text</small>
            {rejected}
          </p>
        )}
        <label>
          Phrase to flag
          <textarea
            name="phrase"
            rows={2}
            required
            maxLength={160}
            defaultValue={rejected.length <= 160 ? rejected : ''}
            placeholder="Choose a short phrase from the rejected text"
          />
        </label>
        <label>
          Better example
          <textarea
            name="example"
            rows={2}
            required
            maxLength={400}
            defaultValue={review.status === 'approved' && review.body.length <= 400 ? review.body : ''}
            placeholder="Give reviewers a reusable example"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>
          Save test
        </button>
      </form>
    </details>
  )
}

function TestRow({ p, test, hits }: { p: Props; test: CorrectionTest; hits: number }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function remove() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await p.run('remove_correction_test', { id: test.id })
      p.notify('Test removed')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove this test.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <article>
      <small>
        {scopeLabels[test.scope]} · {hits} {hits === 1 ? 'repeat' : 'repeats'} since{' '}
        {new Date(test.createdAt).toLocaleDateString()}
      </small>
      <strong>“{test.phrase}”</strong>
      <span>Try “{test.example}”</span>
      <div className="learn-toolbar">
        <button
          type="button"
          className="learn-link"
          onClick={() => p.openItem({ kind: 'reviews', id: test.reviewId })}
        >
          Original review · v{test.reviewVersion}
          <ArrowRight size={14} />
        </button>
        {resultReviewer(p.brand, p.actor) &&
          (confirm ? (
            <>
              <button type="button" className="btn" disabled={busy} onClick={remove}>
                Remove test
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setConfirm(false)
                  setError('')
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="learn-link" onClick={() => setConfirm(true)}>
              Remove
            </button>
          ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </article>
  )
}

export function TestList({ p }: { p: Props }) {
  const [channel, setChannel] = useState<TestScope>('brain')
  const [draft, setDraft] = useState('')
  const tests = correctionTests(p.brand)
  if (!tests.length)
    return (
      <div className="learn-empty">
        <Lightbulb size={22} />
        <h3>No correction tests yet</h3>
        <p>
          In Overview, open a reviewer correction and choose “Save as a test” to flag wording that comes up
          again. Only reviewers can add tests.
        </p>
      </div>
    )
  const { groups, hits } = correctionStats(p.brand)
  const matches = checkCopy(tests, channel, draft)
  const active = tests.filter((t) => t.scope === 'brand' || t.scope === channel)
  return (
    <section className="correction-tests">
      <h3>Correction tests</h3>
      <p>
        These checks flag wording in Reviews. They ignore case and spacing. Any draft without a Social or
        Search destination counts as a Brain draft.
      </p>
      <details className="learn-form">
        <summary>Check a draft</summary>
        <div className="test-check">
          <label>
            Draft channel
            <select value={channel} onChange={(e) => setChannel(e.target.value as TestScope)}>
              {options.slice(1)}
            </select>
          </label>
          <label>
            Draft text
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={20000}
              rows={4}
              placeholder="Paste a draft to check it on this device"
            />
          </label>
          <div role="status">
            {!active.length ? (
              'No tests apply to this channel.'
            ) : draft.trim() ? (
              matches.length ? (
                <Matches matches={matches} />
              ) : (
                'No repeated phrases found.'
              )
            ) : null}
          </div>
        </div>
      </details>
      {groups.length > 0 && (
        <>
          <h3>By agent and channel</h3>
          <p>
            Each initial draft since its tests began counts once. First-pass approvals cover decided drafts
            accepted without a revision.
          </p>
          {groups.map(({ agent, channel, checked, repeated, decided, firstPass }) => (
            <div key={agent.id + '/' + channel} className="test-stats">
              <strong>
                {agent.name} · {scopeLabels[channel]}
              </strong>
              <span>
                {repeated} of {checked} repeated a phrase
              </span>
              <span>
                {decided
                  ? Math.round((100 * firstPass) / decided) +
                    '% approved first pass (' +
                    firstPass +
                    '/' +
                    decided +
                    ')'
                  : 'No decisions yet'}
              </span>
            </div>
          ))}
        </>
      )}
      <h3>Saved phrases</h3>
      <p>Repeats count initial agent drafts that match while a test is active.</p>
      {tests.map((t) => (
        <TestRow key={t.id} test={t} p={p} hits={hits.get(t.id) ?? 0} />
      ))}
    </section>
  )
}
