import { AgentBrandChecklist, extraGrant } from '../AgentBrandChecklist'
import { useEffect, useState, type FormEvent } from 'react'
import { api, type Summary } from '../api'
import { CloudAccess, type AccessMethods } from './CloudAccess'
import { LearningChoices, learningGrant, type LearningOptions } from '../LearningConsent'
import { ArrowRight, LoaderCircle } from '../Icons'
import './cloud-access.css'

type Connection = {
  dedicated?: boolean
  primary?: string
  name: string
  destination: string
  id: string
  inviteOnly?: boolean
}
type Account = { actor: { id: string; name: string }; brands: Summary[] }

function problem(e: any) {
  return e.status ? e.message : 'Couldn’t reach Daoco. Check your connection and try again.'
}

async function decide(id: string, grant?: object) {
  const { url } = await api('mcp/decide', { id, allow: !!grant, grant })
  location.replace(url)
}

export default function ConnectAgent({ id }: { id: string }) {
  const [info, setInfo] = useState<Connection>()
  const [account, setAccount] = useState<Account>()
  const [methods, setMethods] = useState<AccessMethods>()
  const [error, fail] = useState('')
  const [page, setPage] = useState(location.hash)
  useEffect(() => {
    document.title = 'Connect an agent · Daoco'
    const route = () => setPage(location.hash)
    window.addEventListener('hashchange', route)
    async function load() {
      const flow = await api('mcp/connection?id=' + encodeURIComponent(id))
      setInfo({ ...flow, id })
      try {
        const me = await api('me?optional=1')
        if (me.signIn) setMethods(me.signIn)
        else {
          if (flow.dedicated)
            setInfo({ ...(await api('mcp/connection?signedIn=1&id=' + encodeURIComponent(id))), id })
          setAccount(me)
        }
      } catch (e: any) {
        if (e.status !== 401) throw e
        setMethods(await api('status'))
      }
    }
    void load().catch((e) => fail(problem(e)))
    return () => window.removeEventListener('hashchange', route)
  }, [id])
  if (error)
    return (
      <main className="host-access">
        <form>
          <h1>Connection unavailable</h1>
          <p role="alert">{error}</p>
          <footer>
            <a href="/">Open Daoco</a>
          </footer>
        </form>
      </main>
    )
  if (info && methods)
    return (
      <CloudAccess
        key={page}
        methods={methods}
        connectId={info.id}
        inviteOnly={info.inviteOnly}
        cancel={() => decide(id)}
        done={() => location.replace('/?connect=' + id)}
      />
    )
  if (info && account) return <Consent info={info} account={account} />
  return (
    <main className="host-access">
      <p role="status">Checking connection…</p>
    </main>
  )
}

function Consent({ info, account }: { info: Connection; account: Account }) {
  const owners = account.brands.filter(
    (b) => (!info.dedicated || b.id === info.primary) && b.role === 'owner',
  )
  const fresh = !info.inviteOnly && !account.brands.length
  const [brandId, select] = useState(owners.length === 1 ? owners[0].id : '')
  const [learning, setLearning] = useState<LearningOptions | undefined>(
    fresh ? { configured: false, policyVersion: 0, blocked: false, automatic: false } : undefined,
  )
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [joined, setJoined] = useState(false)
  const [joining, setJoining] = useState(false)
  const [access, setAccess] = useState(fresh ? 'brain' : 'proposals')
  const independent = access === 'brain'
  useEffect(() => {
    let active = true
    if (brandId)
      api('mcp/modules?learning=1&id=' + info.id + '&brandId=' + encodeURIComponent(brandId)).then(
        (value) => {
          if (active) {
            setLearning(value.learning)
          }
        },
        (e) => {
          if (active) fail(problem(e))
        },
      )
    return () => {
      active = false
    }
  }, [brandId, info.id])
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      await action()
    } catch (e) {
      fail(problem(e))
    } finally {
      setBusy(false)
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    if (joining)
      return void run(async () => {
        await api('members/join', { invite: form.get('invite') })
        setJoining(false)
        setJoined(true)
      })
    if (!fresh && !brandId) return
    const choice = independent && learning ? learningGrant(form, learning) : undefined
    if (choice && !choice.corrections && !choice.results) return fail('Choose at least one learning source.')
    void run(() =>
      decide(info.id, {
        actorId: account.actor.id,
        agent: form.get('agent'),
        ...extraGrant(form),
        ...(fresh ? { brand: form.get('brand') } : { brandId }),
        proposals: access !== 'book',
        independent,
        briefs: independent,
        outcomes: independent,
        learning: choice,
        installations: {},
      }),
    )
  }
  const agentName = (
    <label>
      Agent name
      <input
        name="agent"
        required
        maxLength={80}
        defaultValue={info.dedicated ? '' : info.name}
        placeholder={info.dedicated ? 'e.g. Market Researcher' : undefined}
      />
    </label>
  )
  const canConnect = !joined && (fresh || owners.length > 0)
  return (
    <main className="host-access">
      <form className="connect-agent" onSubmit={submit} aria-busy={busy}>
        <div className="host-top">
          <img src="/daoco.svg" alt="Daoco" />
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api('logout', {})
                location.replace('/?connect=' + info.id + '#signin')
              })
            }
          >
            Switch account
          </button>
        </div>
        <h1>{joining ? 'Join a brand' : canConnect ? 'Connect your agent' : 'Owner access required'}</h1>
        <p>
          Signed in as <b>{account.actor.name}</b>
        </p>
        {info.dedicated && (
          <p>
            {info.primary
              ? 'This MCP URL connects one bot. Give it a distinct name and review its access.'
              : 'Switch to the account that created this MCP URL.'}
          </p>
        )}
        <fieldset disabled={busy}>
          {joining ? (
            <>
              <label>
                Invitation code
                <input name="invite" autoComplete="off" spellCheck={false} required maxLength={128} />
              </label>
              <button className="btn primary" type="submit">
                Join brand
              </button>
              <button type="button" className="host-switch" onClick={() => setJoining(false)}>
                Back
              </button>
            </>
          ) : canConnect ? (
            <>
              <p className="connect-destination">
                Only connect if you trust <bdi>{info.name}</bdi> and its return address{' '}
                <bdi>{info.destination}</bdi>.
              </p>
              {fresh ? (
                <div className="connect-names">
                  <label>
                    Brand name
                    <input
                      required
                      name="brand"
                      placeholder="Company or project"
                      maxLength={100}
                      autoComplete="organization"
                    />
                  </label>
                  {agentName}
                </div>
              ) : (
                <label>
                  Brand
                  <select
                    value={brandId}
                    required
                    onChange={(e) => {
                      setLearning(undefined)
                      setAccess('proposals')
                      select(e.target.value)
                      fail('')
                    }}
                  >
                    <option value="" disabled>
                      Choose a brand
                    </option>
                    {owners.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                        {owners.some((x) => x !== b && x.name === b.name) && ' · ' + b.id.slice(0, 6)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!fresh && agentName}
              <div className="connect-heading">
                <label htmlFor="agent-access">Brain access</label>
                <a
                  href="https://docs.daoco.org/agents/connect#brand-access"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Permissions guide
                </a>
              </div>
              <select id="agent-access" value={access} onChange={(e) => setAccess(e.target.value)}>
                <option value="book">Read the Book only</option>
                <option value="proposals">Propose changes for review</option>
                <option value="brain">Full Brain access</option>
              </select>
              <small>
                {independent
                  ? 'Work on briefs, inspect public websites, list, download and upload brand files, and update Brain under your review rules. You confirm visual identity changes.'
                  : access === 'proposals'
                    ? 'Submit entries and drafts for review.'
                    : 'Read current brand guidance. No access to tasks or results.'}
              </small>
              {brandId && <AgentBrandChecklist key={brandId} primary={brandId} brands={owners} />}
              {learning && (
                <div hidden={!independent}>
                  <LearningChoices key={brandId} options={learning} />
                </div>
              )}
              <small>90-day access · Revoke anytime · No publishing</small>
              <button type="submit" className="btn primary" disabled={!fresh && !brandId}>
                {fresh ? 'Create brand and connect' : 'Connect agent'}{' '}
                {busy ? <LoaderCircle className="gate-spin" size={16} /> : <ArrowRight size={16} />}
              </button>
            </>
          ) : (
            <>
              <p>
                {joined ? 'You’ve joined the brand. ' : ''}Ask the brand owner to connect an agent. A team
                invitation gives you access to the workspace.
              </p>
              <a className="btn primary" href="/">
                Open Daoco
              </a>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </fieldset>
        {!joining && (
          <footer className="connect-actions">
            <button
              disabled={busy}
              className="host-switch"
              type="button"
              onClick={() => void run(() => decide(info.id))}
            >
              Cancel connection
            </button>
            {!joined && (
              <button
                disabled={busy}
                type="button"
                className="host-switch"
                onClick={() => {
                  fail('')
                  setJoining(true)
                }}
              >
                Join with a code
              </button>
            )}
          </footer>
        )}
      </form>
    </main>
  )
}
