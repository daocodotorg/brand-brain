import { useEffect, useRef, useState, type FormEvent } from 'react'
import { maxArchive } from '../../domain/storage'
import { api } from '../api'
import { ProviderIcon, returnedError } from '../Access'
import { ArrowLeft, ArrowRight, Eye, EyeOff, LoaderCircle, Mail } from '../Icons'
import './cloud-access.css'

type Provider = 'google' | 'x'
export type AccessMethods = {
  deployment?: { edition: string }
  providers: Provider[]
  localInbox?: boolean
  email: boolean
  candidate?: boolean
}
type Step = 'invite' | 'account' | 'code' | 'brand'

export function CloudAccess({
  methods,
  done,
  connectId,
  inviteOnly,
  cancel,
}: {
  connectId?: string
  inviteOnly?: boolean
  cancel?: () => Promise<void>
  methods: AccessMethods
  done: (id?: string) => void
}) {
  const owner = ['#start', '#import'].includes(location.hash)
  const selfHosted = methods.deployment?.edition === 'self-hosted'
  const setup = selfHosted && owner
  const createTitle = selfHosted ? 'Create your Brain' : 'Create a workspace'
  const join = location.hash === '#join'
  const login = !owner && !join
  const [step, change] = useState<Step>(login ? 'account' : 'invite')
  const [copy, setCopy] = useState(!methods.candidate && location.hash === '#import')
  const [passwordMode, setPasswordMode] = useState(!methods.email)
  const [showPassword, reveal] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, fail] = useState(() => returnedError()?.text ?? '')
  const [invite, setInvite] = useState('')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [proof, setProof] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [brand, setBrand] = useState('')
  const [deadline, setDeadline] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  const purpose = owner ? 'owner' : 'join'
  const account = step === 'account'
  const useCode = methods.email && !passwordMode
  const socials = account && !owner && methods.providers.length > 0
  const details = { email: email.trim(), invite: invite.trim(), purpose }
  const title =
    step === 'invite'
      ? owner
        ? createTitle
        : 'Join a brand'
      : step === 'code'
        ? methods.localInbox
          ? 'Get your local code'
          : 'Check your email'
        : step === 'brand'
          ? copy
            ? 'Bring your brand over'
            : 'Name your brand'
          : login
            ? connectId
              ? 'Connect to Daoco'
              : 'Welcome back'
            : owner
              ? 'Set up your account'
              : 'Join your team'
  const ownerIntro = setup ? (
    <>
      No invitation needed. In the Brain project on your server, run{' '}
      <code>bun run self-host:convex setup YOUR_EMAIL</code> with your email address. Paste the private setup
      code below.
    </>
  ) : (
    'Enter the owner code from your Daoco invitation.'
  )
  const intro =
    step === 'invite'
      ? owner
        ? ownerIntro
        : 'Enter the code your brand owner shared with you.'
      : step === 'code'
        ? methods.localInbox
          ? 'Run bun run self-host:convex code ' +
            (/^[a-z0-9+_.-]+@[a-z0-9.-]+$/i.test(details.email) ? details.email : 'YOUR_EMAIL') +
            ' in the Brain project. Enter the 8-digit code here.'
          : 'Enter the 8-digit code sent to ' + details.email + '. It expires in 10 minutes.'
        : step === 'brand'
          ? 'Your workspace is private until you invite your team.'
          : login
            ? connectId
              ? inviteOnly
                ? 'Sign in with your existing account. New here? Use an invitation below to get started.'
                : 'Sign in or sign up. No invitation needed.'
              : selfHosted
                ? 'Sign in to your self-hosted Brain.'
                : 'Sign in to your Daoco workspace.'
            : owner
              ? setup
                ? 'Enter the email address you used to generate the setup code.'
                : 'Use the email address on your invitation.'
              : 'Choose how you’ll sign in to this brand.'

  useEffect(() => {
    const url = new URL(location.href)
    if (url.searchParams.has('authError')) {
      url.searchParams.delete('authError')
      history.replaceState(history.state, '', url)
    }
    const restore = () => setBusy('')
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [])
  useEffect(() => {
    if (!deadline) return
    const timer = window.setInterval(() => {
      const left = Math.ceil((deadline - Date.now()) / 1000)
      setSeconds(Math.max(0, left))
      if (left <= 0) window.clearInterval(timer)
    }, 500)
    return () => window.clearInterval(timer)
  }, [deadline])
  useEffect(() => {
    if (step === 'code') form.current?.querySelector<HTMLInputElement>('[name=code]')?.focus()
    else form.current?.querySelector('h1')?.focus()
  }, [step])
  function go(next: Step) {
    reveal(false)
    fail('')
    change(next)
  }
  function invalid(message: string, field: string) {
    fail(message)
    form.current?.querySelector<HTMLInputElement>('[name=' + field + ']')?.focus()
  }
  async function run(label: string, action: () => Promise<void>) {
    if (busy) return
    fail('')
    setBusy(label)
    try {
      await action()
    } catch (e: any) {
      if (setup && e.status === 403 && e.message.includes('invitation'))
        fail('Check your setup code and email address, or generate a new setup code on your server.')
      else fail(e.status ? e.message : 'Couldn’t reach Daoco. Check your connection and try again.')
    } finally {
      setBusy('')
    }
  }
  function social(provider: Provider) {
    void run(provider, async () => {
      const result = await api('auth/' + provider + '/start', {
        ...(join && { invite: details.invite }),
        connect: connectId,
      })
      location.assign(result.url)
    })
  }
  async function sendCode() {
    await api(
      login ? 'auth/email/start' : 'hosted/code',
      login ? { email: details.email, connect: connectId } : details,
    )
    setCode('')
    setDeadline(Date.now() + 60_000)
    setSeconds(60)
    go('code')
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    if (step === 'invite' && !details.invite)
      return invalid(
        setup ? 'Paste your setup code to continue.' : 'Paste your invitation code to continue.',
        'invite',
      )
    if (account) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email))
        return invalid('Enter a valid email address.', 'email')
      if (!login && !name.trim()) return invalid('Enter your name.', 'name')
      if (passwordMode && password.length < 12)
        return invalid('Use at least 12 characters for your password.', 'password')
    }
    if (step === 'code' && code.length !== 8) return invalid('Enter all 8 digits of the code.', 'code')
    if (step === 'brand') {
      const file = data.get('file')
      if (copy && (!(file instanceof File) || !file.size || file.size > maxArchive))
        return invalid('Choose a Brain ZIP with up to 25 GB of files.', 'file')
      if (!copy && !brand.trim()) return invalid('Enter a name for your brand.', 'brand')
    }
    void run('submit', async () => {
      if (step === 'invite') {
        await api('hosted/check-invite', { invite: details.invite, purpose })
        return go('account')
      }
      if (account && useCode) return sendCode()
      const credentials = { email: details.email, ...(useCode ? { code } : { password }) }
      if (login) {
        await api(useCode ? 'auth/email/verify' : 'login', { ...credentials, connect: connectId })
        return done()
      }
      if (join) {
        const result = await api('join', { ...credentials, name: name.trim(), invite: details.invite })
        return done(result.brand?.id)
      }
      if (step !== 'brand') {
        if (useCode) setProof((await api('hosted/verify', { ...details, code })).proof)
        return go('brand')
      }
      for (const [key, value] of Object.entries({
        email: details.email,
        ...(useCode ? { proof } : { password }),
        name: name.trim(),
      }))
        data.set(key, value)
      const result = await api('hosted/enroll', data, 'POST', { Authorization: 'Invite ' + details.invite })
      done(result.brand.id)
    })
  }
  const action =
    step === 'invite'
      ? 'Continue'
      : step === 'brand'
        ? copy
          ? 'Upload and create a copy'
          : 'Create workspace'
        : account && useCode
          ? methods.localInbox
            ? 'Get a local code'
            : 'Email me a code'
          : login
            ? 'Sign in'
            : join
              ? 'Join brand'
              : 'Continue'
  return (
    <main className="host-access">
      <form ref={form} onSubmit={submit} noValidate aria-busy={!!busy}>
        <div className="host-top">
          <a href="/" aria-label="Daoco home">
            <img src="/daoco.svg" alt="Daoco" />
          </a>
          {(!login || !account) && step !== 'invite' ? (
            <button disabled={!!busy} type="button" onClick={() => go(account ? 'invite' : 'account')}>
              <ArrowLeft size={15} /> Back
            </button>
          ) : null}
        </div>
        <h1 tabIndex={-1}>{title}</h1>
        <p>{intro}</p>
        <fieldset disabled={!!busy}>
          {step === 'invite' && (
            <label>
              {setup ? 'Setup code' : owner ? 'Owner invitation code' : 'Invitation code'}
              <input
                name="invite"
                type={setup ? 'password' : 'text'}
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                maxLength={128}
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste your code"
              />
            </label>
          )}
          {socials && (
            <>
              <div className="host-social">
                {methods.providers.map((provider) => (
                  <button type="button" className="btn" key={provider} onClick={() => social(provider)}>
                    {busy === provider ? (
                      <LoaderCircle className="gate-spin" size={17} />
                    ) : (
                      <ProviderIcon provider={provider} />
                    )}
                    Continue with {provider === 'google' ? 'Google' : 'X'}
                  </button>
                ))}
              </div>
              <div className="host-divider">or use email</div>
            </>
          )}
          {account && (
            <>
              <label>
                {owner && !setup ? 'Invited email' : 'Email'}
                <input
                  name="email"
                  type="email"
                  maxLength={240}
                  autoComplete="email"
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {!login && (
                <label>
                  Your name
                  <input
                    name="name"
                    autoComplete="name"
                    maxLength={100}
                    placeholder="Full name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              {passwordMode && (
                <label>
                  Password
                  <span className="host-password">
                    <input
                      name="password"
                      aria-label="Password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={login ? 'current-password' : 'new-password'}
                      maxLength={256}
                      value={password}
                      placeholder={login ? 'Your password' : 'At least 12 characters'}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => reveal(!showPassword)}
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </span>
                </label>
              )}
            </>
          )}
          {step === 'code' && (
            <label>
              Email code
              <input
                name="code"
                value={code}
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="00000000"
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              />
            </label>
          )}
          {step === 'brand' && (
            <>
              {!methods.candidate && (
                <div className="host-mode">
                  {['New brand', 'Import a ZIP'].map((label, i) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={copy === !!i}
                      onClick={() => {
                        setCopy(!!i)
                        fail('')
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {copy ? (
                <>
                  <label>
                    Brand export
                    <input name="file" type="file" accept=".zip,application/zip" />
                  </label>
                  <small>
                    Use a trusted ZIP from Settings → Data. You’ll get a copy with tasks paused and reviews
                    archived. Reconnect agents and invite teammates after import.
                  </small>
                </>
              ) : (
                <label>
                  Brand name
                  <input
                    name="brand"
                    autoComplete="organization"
                    placeholder="Company or project"
                    maxLength={100}
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="btn primary">
            {busy === 'submit' ? (
              <LoaderCircle size={16} className="gate-spin" />
            ) : account && useCode ? (
              <Mail size={16} />
            ) : null}
            {busy === 'submit' && step === 'brand' ? 'Creating workspace…' : action}
            {!busy && !(account && useCode) && <ArrowRight size={16} />}
          </button>
          {step === 'code' && (
            <button
              className="host-switch"
              type="button"
              disabled={seconds > 0}
              onClick={() => void run('resend', sendCode)}
            >
              {seconds ? 'Resend in ' + seconds + 's' : 'Resend code'}
            </button>
          )}
          {methods.email && account && !methods.candidate && (
            <button
              type="button"
              className="host-switch"
              onClick={() => {
                setPasswordMode(!passwordMode)
                fail('')
                reveal(false)
              }}
            >
              {passwordMode ? 'Use an email code' : 'Use a password'}
            </button>
          )}
        </fieldset>
        {login && account && (
          <footer>
            <a href="#start">{connectId ? 'Use an owner invitation' : createTitle}</a>
            <span>·</span>
            <a href="#join">Join a brand</a>
          </footer>
        )}
        {!login && (
          <footer>
            {connectId && !inviteOnly ? (
              <a href="#signin">Continue without an invitation</a>
            ) : (
              <>
                Already a member? <a href="#signin">Sign in</a>
              </>
            )}
          </footer>
        )}
        {cancel && (
          <footer>
            <button
              type="button"
              className="host-switch"
              disabled={!!busy}
              onClick={() => void run('cancel', cancel)}
            >
              Cancel connection
            </button>
          </footer>
        )}
      </form>
    </main>
  )
}
