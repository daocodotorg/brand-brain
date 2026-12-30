import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Check, ChevronRight, Copy, LoaderCircle } from './Icons'
import { api } from './api'

const steps = { verify: 'Setup', brand: 'Brand', account: 'Account' }
type Step = keyof typeof steps
export type SetupState = {
  step: Step
  data: { setupToken: string; brand: string; goal?: string; profile?: string; source?: string }
}

export function Progress({ step }: { step: Step }) {
  const current = Object.keys(steps).indexOf(step)
  return (
    <ol className="setup-progress" aria-label="First-time setup">
      {Object.entries(steps).map(([key, label], index) => (
        <li
          key={key}
          aria-current={step === key ? 'step' : undefined}
          className={index < current ? 'complete' : ''}
        >
          <span>
            {index < current ? <Check size={13} strokeWidth={2.5} aria-label="Complete" /> : index + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  )
}

const command = 'docker compose logs app'
function CodeHelp() {
  const [notice, setNotice] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setNotice('Command copied')
    } catch {
      setNotice('Select the command and copy it manually.')
    }
  }
  return (
    <details className="setup-help">
      <summary>
        <ChevronRight size={16} aria-hidden="true" />
        Where do I find the code?
      </summary>
      <div>
        <p>
          If you configured <code>SETUP_TOKEN</code>, use its private value. Otherwise, check the app logs.
          For Docker Compose, run this in the project folder.
        </p>
        <div className="setup-command">
          <code>{command}</code>
          <button type="button" onClick={copy} aria-label="Copy command" title="Copy command">
            {notice === 'Command copied' ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
        <div role="status">{notice}</div>
        <p>
          Paste the latest line marked <b>First owner setup token</b> here. Keep that code private.
        </p>
      </div>
    </details>
  )
}

type Props = {
  setup: SetupState
  change: (next: SetupState) => void
  refresh: () => void
  message?: string
}

export function Setup({ setup: { step, data }, change, refresh, message }: Props) {
  const verify = step === 'verify'
  const [error, setError] = useState(message)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (error) {
      input.current?.focus()
      input.current?.select()
    }
  }, [error])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const raw = input.current!.value.trim()
    // Docker Compose prefixes the startup line with the service name.
    const value = verify ? (raw.match(/First owner setup token:\s*(\S+)\s*$/)?.[1] ?? raw) : raw
    if (!value) {
      setError(verify ? 'Enter your setup code.' : 'Enter a brand name.')
      return
    }
    if (!verify) {
      const fields = new FormData(event.currentTarget)
      const read = (name: string) => String(fields.get(name) || '').trim() || undefined
      change({
        step: 'account',
        data: {
          setupToken: data.setupToken,
          brand: value,
          goal: read('goal'),
          profile: read('profile'),
          source: read('source'),
        },
      })
      return
    }
    setError(undefined)
    setBusy(true)
    try {
      await api('setup/verify', { setupToken: value })
      change({ step: 'brand', data: { ...data, setupToken: value } })
    } catch (e: any) {
      if (e.status === 409) return refresh()
      setBusy(false)
      setError(e.status ? e.message : 'Couldn’t reach Brain. Check your connection and try again.')
    }
  }

  return (
    <form onSubmit={submit} aria-busy={busy}>
      <Progress step={step} />
      <header>
        <h1>{verify ? 'Create your Brain' : 'Name your brand'}</h1>
        <p>
          {verify
            ? 'No invitation needed. Enter the setup code from your server to confirm you own this installation.'
            : 'Use your own name or the name of a business or project. You can change it later.'}
        </p>
      </header>
      <label>
        {verify ? 'Setup code' : 'Brand name'}
        <input
          ref={input}
          required
          name={verify ? 'setupToken' : 'brand'}
          defaultValue={verify ? '' : data.brand}
          type={verify ? 'password' : 'text'}
          autoComplete="off"
          autoFocus={!verify}
          readOnly={busy}
          spellCheck={false}
          maxLength={verify ? undefined : 100}
          placeholder={verify ? 'Paste your setup code' : 'e.g. Juniper Press'}
          aria-describedby={error ? 'setup-error' : undefined}
          aria-invalid={error ? true : undefined}
          onChange={() => setError(undefined)}
        />
      </label>
      {error && (
        <p className="gate-alert" id="setup-error" role="alert">
          {error}
        </p>
      )}
      {!verify && (
        <details className="setup-details" open={!!(data.goal || data.profile || data.source)}>
          <summary>
            <ChevronRight size={16} aria-hidden="true" />
            Add brand details <small>Optional</small>
          </summary>
          <div className="gate-fields">
            <label>
              Current goal
              <input
                name="goal"
                defaultValue={data.goal}
                maxLength={5000}
                placeholder="What are you working toward?"
              />
            </label>
            <label>
              About the brand
              <textarea
                rows={3}
                maxLength={5000}
                name="profile"
                defaultValue={data.profile}
                placeholder="Describe what you do and who you serve."
              />
            </label>
            <label>
              Source
              <input
                name="source"
                maxLength={500}
                defaultValue={data.source}
                placeholder="Where did the description come from?"
              />
            </label>
          </div>
        </details>
      )}
      <button className="btn primary" disabled={busy}>
        {verify ? 'Verify code' : 'Continue'}
        {busy ? (
          <LoaderCircle size={16} className="gate-spin" />
        ) : (
          <ArrowRight size={16} aria-hidden="true" />
        )}
      </button>
      {verify && <CodeHelp />}
    </form>
  )
}
