import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Eye, EyeOff, LoaderCircle, Mail } from './Icons'
import { Setup, Progress, type SetupState } from './Setup'
import { BrandOrbit } from './BrandOrbit'
import { api } from './api'
import './access.css'

type Provider = 'google' | 'x'
type Methods = { providers: Provider[]; email: boolean; deployment?: { edition: string } }
type Problem = { text: string; top?: boolean; focus?: string }
const resendDelay = 60

export function Logo() {
  return (
    <div className="logo daoco-logo">
      <img src="/daoco.svg" alt="Daoco" width="180" height="40" />
    </div>
  )
}

/** The wordmark's letters are near black, so on dark they are drawn white beside the colour mark. */
function LogoOnDark() {
  return (
    <div className="gate-logo">
      <img src="/daoco.svg" alt="Daoco" width="180" height="40" />
      <img src="/daoco.svg" alt="" width="180" height="40" />
    </div>
  )
}

const authErrors: Record<string, string> = {
  unlinked:
    'That account isn’t linked to anyone here yet. Sign in another way, or use an invitation to join a brand.',
  expired: 'That sign-in or invitation is no longer valid. Try again, or ask for a new invitation.',
  cancelled: 'Sign-in was cancelled. Try again whenever you’re ready.',
  conflict: 'That account is already in use here. Sign in with the method you used before.',
  failed: 'We couldn’t complete that sign-in. Try again or use another method.',
}

export function returnedError(): Problem | undefined {
  const code = new URLSearchParams(location.search).get('authError')
  if (code === null) return
  return { text: Object.hasOwn(authErrors, code) ? authErrors[code] : authErrors.failed, top: true }
}

function explain(e: any) {
  return e?.status ? e.message : 'Couldn’t reach Brain. Check your connection and try again.'
}

export function ProviderIcon({ provider }: { provider: Provider }) {
  return provider === 'google' ? (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  ) : (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

export default function Access({
  first,
  done,
  status,
}: {
  first: boolean
  done: () => void
  status?: Methods
}) {
  const [view, setView] = useState<'login' | 'join' | 'code'>('login'),
    [problem, setProblem] = useState(returnedError),
    [busy, setBusy] = useState(''),
    [fallback, setFallback] = useState<Methods>({
      providers: [],
      email: false,
    }),
    [email, setEmail] = useState(''),
    [code, setCode] = useState(''),
    [delivery, setDelivery] = useState<{ address: string; deadline: number }>(),
    [wait, setWait] = useState(0),
    [visible, setVisible] = useState(false),
    [notice, setNotice] = useState('')
  const [setup, setSetup] = useState<SetupState>({ step: 'verify', data: { setupToken: '', brand: '' } })
  const methods = status ?? fallback
  const form = useRef<HTMLFormElement>(null)
  const previousView = useRef(view)
  const waitingForCode = wait > 0 && email.trim().toLowerCase() === delivery?.address
  const mode = first ? 'setup' : view
  const enrolling = mode === 'setup' || mode === 'join'
  const preparing = first && setup.step !== 'account'
  const showAccountForm = !first || (setup.step !== 'verify' && !!setup.data.brand)

  function changeSetup(next: SetupState) {
    setProblem(undefined)
    setVisible(false)
    setSetup(next)
  }
  useEffect(() => {
    if (first && setup.step === 'account') form.current?.querySelector('h1')?.focus()
  }, [first, setup.step])

  useEffect(() => {
    const url = new URL(location.href)
    if (url.searchParams.has('authError')) {
      url.searchParams.delete('authError')
      history.replaceState(history.state, '', url)
    }
    // Returning with the Back button can restore this page mid-redirect.
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy('')
    }
    window.addEventListener('pageshow', restored)
    return () => {
      window.removeEventListener('pageshow', restored)
    }
  }, [])
  useEffect(() => {
    if (status) return
    let live = true
    api('status')
      .then((s) => {
        if (!live) return
        const offered: unknown[] = Array.isArray(s.providers) ? s.providers : []
        setFallback({
          providers: (['google', 'x'] as const).filter((p) => offered.includes(p)),
          email: s.email === true,
        })
      })
      .catch(() => {}) // Password sign-in does not depend on this.
    return () => {
      live = false
    }
  }, [status])
  useEffect(() => {
    const returning = view === 'login' && previousView.current !== 'login'
    previousView.current = view
    const target = returning ? 'email' : problem?.focus
    if (target) {
      const field = form.current?.elements.namedItem(target)
      if (field instanceof HTMLElement) field.focus()
      if (target === 'code' && field instanceof HTMLInputElement) field.select()
    } else if (problem?.top) form.current?.querySelector<HTMLElement>('[role=alert]')?.focus()
  }, [view, problem])
  useEffect(() => {
    if (!delivery) return
    const timer = window.setInterval(() => {
      const remaining = Math.ceil((delivery.deadline - Date.now()) / 1000)
      setWait(Math.max(0, remaining))
      if (remaining <= 0) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [delivery])

  function go(next: typeof view) {
    setView(next)
    setProblem(undefined)
    setNotice('')
    setCode('')
    setVisible(false)
  }
  /** Checks only the fields this action needs, so a social sign-up never asks for a password. */
  function valid(...names: string[]) {
    return names.every((name) => {
      const field = form.current?.elements.namedItem(name)
      return !(field instanceof HTMLInputElement) || field.reportValidity()
    })
  }
  async function attempt(action: string, work: () => Promise<unknown>, top = false) {
    if (busy) return
    setProblem(undefined)
    setNotice('')
    setBusy(action)
    try {
      // A redirect stays busy until the browser leaves the page.
      if ((await work()) !== 'leaving') setBusy('')
    } catch (e: any) {
      if (first && e.status === 409) return done()
      if (first && e.status === 403 && e.message === 'Invalid setup token') {
        changeSetup({ step: 'verify', data: { ...setup.data, setupToken: '' } })
        setProblem({ text: 'Your setup code has changed. Enter the latest one from the server.' })
        setBusy('')
        return
      }
      let focus = action
      if (action === 'submit') focus = mode === 'code' ? 'code' : 'password'
      if (action === 'send') focus = mode === 'code' ? 'resend' : 'email'
      setProblem({ text: explain(e), top, focus })
      setBusy('')
    }
  }
  function continueWith(provider: Provider) {
    if (mode === 'join' && !valid('invite')) return
    const body = first
      ? setup.data
      : mode === 'join'
        ? { invite: String(new FormData(form.current!).get('invite')).trim() }
        : {}
    void attempt(
      provider,
      async () => {
        const { url } = await api('auth/' + provider + '/start', body)
        location.assign(url)
        return 'leaving'
      },
      mode === 'login',
    )
  }
  function sendCode() {
    if (mode === 'login' && !valid('email')) return
    if (waitingForCode) {
      if (mode === 'login') go('code')
      return
    }
    void attempt('send', async () => {
      await api('auth/email/start', { email })
      setDelivery({ address: email.trim().toLowerCase(), deadline: Date.now() + resendDelay * 1000 })
      setWait(resendDelay)
      if (mode === 'code') setNotice('New code requested. Use the most recent email.')
      else go('code')
    })
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const body = mode === 'code' ? { email, code } : Object.fromEntries(new FormData(e.currentTarget))
    void attempt('submit', async () => {
      await api(mode === 'code' ? 'auth/email/verify' : mode, first ? { ...setup.data, ...body } : body)
      done()
    })
  }

  const social = methods.providers.length > 0 && mode !== 'code' && (
    <div className="gate-reveal">
      <div>
        <div className="gate-social">
          {methods.providers.map((p) => (
            <button
              key={p}
              name={p}
              type="button"
              className="btn"
              aria-describedby={problem?.focus === p ? 'gate-error' : undefined}
              disabled={!!busy}
              onClick={() => continueWith(p)}
            >
              {busy === p ? <LoaderCircle size={17} className="gate-spin" /> : <ProviderIcon provider={p} />}
              Continue with {p === 'google' ? 'Google' : 'X'}
            </button>
          ))}
        </div>
        <div className="gate-or">{enrolling ? 'or set a password' : 'or'}</div>
      </div>
    </div>
  )
  const alert = problem && (
    <p role="alert" id="gate-error" tabIndex={-1} className="gate-alert">
      {problem.text}
    </p>
  )

  return (
    <main className="gate">
      <section className="gate-brand">
        <LogoOnDark />
        <div className="gate-sky">
          <BrandOrbit />
        </div>
        <div className="gate-words">
          <h2>
            One brand.
            <br />
            <span>Every agent.</span>
          </h2>
          <p>Switch agents without losing your brand’s voice, decisions, or history.</p>
        </div>
      </section>
      <div className="gate-panel">
        {preparing && (
          <Setup key={setup.step} setup={setup} change={changeSetup} refresh={done} message={problem?.text} />
        )}
        {/* Keep entered account fields mounted during a brand edit, never during verification. */}
        {showAccountForm && (
          <form ref={form} hidden={preparing} onSubmit={submit} aria-busy={!!busy}>
            {first && <Progress step="account" />}
            <header key={mode}>
              <h1 tabIndex={first ? -1 : undefined}>
                {
                  {
                    setup: 'Create your account',
                    join: 'Join a brand',
                    login: 'Welcome back',
                    code: 'Check your inbox',
                  }[mode]
                }
              </h1>
              <p>
                {mode === 'code' ? (
                  <>
                    Enter the 8-digit code for <b>{email}</b>. Codes expire after 10 minutes.
                  </>
                ) : (
                  {
                    setup: (
                      <>
                        You’ll use this account to manage <b>{setup.data.brand}</b> and invite teammates.
                      </>
                    ),
                    join: 'Use the invitation code from a brand owner.',
                    login: 'This Brain is already set up. Sign in with your account.',
                  }[mode]
                )}
              </p>
            </header>
            {problem?.top && alert}

            {mode === 'join' && (
              <label>
                Invitation code
                <input name="invite" required autoFocus autoComplete="off" spellCheck={false} />
              </label>
            )}

            {social}

            {mode === 'code' ? (
              <label>
                Sign-in code
                <input
                  className="gate-code"
                  name="code"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{8}"
                  title="Enter exactly 8 digits"
                  readOnly={busy === 'submit'}
                  aria-invalid={problem?.focus === 'code' || undefined}
                  aria-describedby={problem ? 'gate-error' : undefined}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.replace(/\s/g, ''))
                    setProblem(undefined)
                  }}
                />
              </label>
            ) : (
              <>
                {enrolling && (
                  <label>
                    Your name
                    <input name="name" required maxLength={100} autoComplete="name" />
                  </label>
                )}
                <label>
                  Email
                  <input
                    name="email"
                    maxLength={240}
                    type="email"
                    required
                    autoComplete="email"
                    readOnly={busy === 'send'}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <div className="gate-secret">
                  <label>
                    Password
                    <input
                      name="password"
                      required
                      type={visible ? 'text' : 'password'}
                      autoComplete={enrolling ? 'new-password' : 'current-password'}
                      minLength={enrolling ? 12 : undefined}
                      maxLength={enrolling ? 256 : undefined}
                      aria-describedby={enrolling ? 'gate-length' : undefined}
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setVisible(!visible)}
                    aria-label={visible ? 'Hide password' : 'Show password'}
                  >
                    {visible ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                  {enrolling && <small id="gate-length">At least 12 characters</small>}
                </div>
              </>
            )}

            {!problem?.top && alert}
            <button disabled={!!busy} className="btn primary">
              {{ setup: 'Create workspace', join: 'Join brand', login: 'Sign in', code: 'Verify code' }[mode]}
              {busy === 'submit' ? (
                <LoaderCircle size={16} className="gate-spin" />
              ) : (
                <ArrowRight size={16} aria-hidden="true" />
              )}
            </button>
            {mode === 'login' && methods.email && (
              <button type="button" className="btn" disabled={!!busy} onClick={sendCode}>
                {busy === 'send' ? <LoaderCircle size={16} className="gate-spin" /> : <Mail size={16} />}
                {waitingForCode ? 'Enter your sign-in code' : 'Email me a sign-in code'}
              </button>
            )}
            {mode === 'code' && (
              <p className="gate-foot" role="status">
                {notice}
              </p>
            )}

            {mode === 'login' && (
              <p className="gate-foot">
                Joining a brand?{' '}
                <button type="button" disabled={!!busy} onClick={() => go('join')}>
                  I have an invitation
                </button>
              </p>
            )}
            {mode === 'join' && (
              <p className="gate-foot">
                Already have an account? Sign in, then choose Settings → Brands → Join another brand.
              </p>
            )}
            {(mode === 'join' || mode === 'code') && (
              <div className="gate-links">
                <button type="button" disabled={!!busy} onClick={() => go('login')}>
                  <ArrowLeft size={15} aria-hidden="true" />
                  Back to sign in
                </button>
                {mode === 'code' && (
                  <button type="button" name="resend" disabled={!!busy || wait > 0} onClick={sendCode}>
                    {wait > 0 ? `Resend in ${wait}s` : 'Resend code'}
                  </button>
                )}
              </div>
            )}
            {first && (
              <div className="gate-links">
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => changeSetup({ ...setup, step: 'brand' })}
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  Edit brand
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </main>
  )
}
