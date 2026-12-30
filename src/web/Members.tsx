import { confirmAction } from './confirmAction'
import { useEffect, useState, type FormEvent } from 'react'
import { api } from './api'
import type { PageProps } from './shared'
import type { Role } from '../domain/types'

type Member = { id: string; name: string; email?: string; role: Role }
const describe = (error: unknown) => (error instanceof Error ? error.message : 'Please try again.')

export function JoinBrand() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const invite = new FormData(event.currentTarget).get('invite')
    setBusy(true)
    setError('')
    try {
      const { id } = await api('members/join', { invite })
      window.location.href = '#/' + encodeURIComponent(id) + '/home'
      window.location.reload()
    } catch (e) {
      setError(describe(e))
      setBusy(false)
    }
  }

  return (
    <form className="stack" onSubmit={join}>
      <label>
        Invitation code
        <input
          type="password"
          autoComplete="off"
          name="invite"
          required
          maxLength={128}
          placeholder="Paste your code"
          onChange={() => setError('')}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="btn" disabled={busy}>
        {busy ? 'Joining…' : 'Join brand'}
      </button>
    </form>
  )
}

export default function Members({
  brand,
  actor,
  run,
  notify,
}: Pick<PageProps, 'brand' | 'actor' | 'run' | 'notify'>) {
  const [members, setMembers] = useState<Member[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [removing, setRemoving] = useState('')
  const base = 'members/' + encodeURIComponent(brand.id)
  useEffect(() => {
    let live = true
    setError('')
    api(base).then(
      ({ members }) => {
        if (live) {
          setMembers(members)
          setLoaded(true)
        }
      },
      (e) => {
        if (live) {
          setError(describe(e))
          setMembers([])
        }
      },
    )
    return () => {
      live = false
    }
  }, [base, brand.version, refresh])

  async function remove(person: Member) {
    if (
      !(await confirmAction(
        'Remove member?',
        `Remove ${person.name}${person.email ? ' (' + person.email + ')' : ''} from ${brand.name}? Their open work will be released.`,
        'Remove member',
      ))
    )
      return
    setRemoving(person.id)
    try {
      const result = await api(base + '/' + encodeURIComponent(person.id), undefined, 'DELETE')
      setMembers((rows) => rows.filter((row) => row.id !== person.id))
      notify(result.warning ?? person.name + ' removed from ' + brand.name)
      await run('get_context')
    } catch (e) {
      notify(describe(e))
    } finally {
      setRemoving('')
    }
  }

  if (error)
    return (
      <div className="set-row">
        <p role="alert">{error}</p>
        <button className="btn" onClick={() => setRefresh((n) => n + 1)}>
          Retry
        </button>
      </div>
    )
  if (!loaded) return <p className="set-empty">Loading members…</p>
  return (
    <div className="set-list">
      {members.map((person) => (
        <div className="set-row" key={person.id}>
          <span className="set-icon" aria-hidden="true">
            {person.name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <b>
              {person.name}
              {person.id === actor.id ? ' (you)' : ''}
            </b>
            {person.email && <small>{person.email}</small>}
          </div>
          <span className="set-status">{person.role}</span>
          {actor.role === 'owner' && person.role !== 'owner' && (
            <button
              className="btn danger"
              disabled={!!removing}
              onClick={() => remove(person)}
              aria-label={'Remove ' + person.name}
            >
              {removing === person.id ? 'Removing…' : 'Remove'}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
