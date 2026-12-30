import { useState } from 'react'
import { autonomy } from '../domain/personalReview'
import { bookSections, sectionName } from '../domain/book'
import { approvalChoices, approvers, bookChoices } from '../domain/reviewPreferences'
import {
  getReviewPolicy,
  isAgentBookProposal,
  resolveRule,
  type ReviewPolicy,
  type Rule,
  type Section,
} from '../domain/reviews'
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  Clock3,
  FileText,
  Lock,
  TriangleAlert,
  Zap,
} from './Icons'
import type { PageProps } from './shared'
import PersonalReviewSettings from './PersonalReviewSettings'
import './review-rules.css'

type RuleChoice = Rule | 'inherit'
const ruleOptions = Object.entries(bookChoices).map(([rule, name]) => (
  <option key={rule} value={rule}>
    {name}
  </option>
))
const ruleEffects: Record<Rule, string> = {
  ask: 'Changes need approval before they’re saved.',
  notify: 'Save now and add a receipt to History.',
  activity: 'Save now and log only in Activity.',
  blocked: 'Agents can’t change these records, even with approval.',
}

function Summary({ title, value }: { title: string; value?: string }) {
  return (
    <summary>
      <span>{title}</span>
      {value && <small>{value}</small>}
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
  )
}

function approvalLabel(approver: ReviewPolicy['approver'], approvals: ReviewPolicy['approvals']) {
  if (approvals === 'all') return approver === 'owner' ? 'All owners' : 'All owners and editors'
  if (typeof approvals === 'number')
    return `${approvals} ${approver === 'owner' ? 'owners' : 'owners or editors'}`
  return approver === 'owner' ? 'One owner' : 'One owner or editor'
}

function Rules({ brand, actor, policy, run, notify, navigate }: PageProps & { policy: ReviewPolicy }) {
  const sectionKeys = bookSections(brand.settings)
  const [fallback, setFallback] = useState<Rule>(policy.default)
  const [editedRules, setChoices] = useState<Partial<Record<Section, RuleChoice>>>({})
  const choices = Object.fromEntries(
    sectionKeys.map((s) => [s, editedRules[s] ?? policy.sections[s] ?? 'inherit']),
  ) as Record<Section, RuleChoice>
  const [approver, setApprover] = useState(policy.approver)
  const initialMode = typeof policy.approvals === 'number' ? 'count' : (policy.approvals ?? 'one')
  const initialCount = String(typeof policy.approvals === 'number' ? policy.approvals : 2)
  const [mode, setMode] = useState<'one' | 'all' | 'count'>(initialMode)
  const [count, setCount] = useState(initialCount)
  const approvals = mode === 'count' ? Number(count) : mode
  const owners = brand.approvalCounts?.owners ?? 1
  const eligible = owners + (approver === 'editor' ? (brand.approvalCounts?.editors ?? 0) : 0)
  const invalid =
    typeof approvals === 'number' && (!Number.isInteger(approvals) || approvals < 2 || approvals > eligible)
  const pending = brand.reviews.filter((r) => r.status === 'waiting')
  const resets = pending.some((r) => r.approvalProgress?.approved)
  const [busy, setBusy] = useState(false)
  const canEdit = actor.kind === 'person' && actor.role === 'owner'
  const overrides = sectionKeys.filter((s) => choices[s] !== 'inherit')
  const effective = (s: Section): Rule => (choices[s] === 'inherit' ? fallback : (choices[s] as Rule))
  const automatic = fallback === 'activity' || fallback === 'notify'
  const dirty =
    fallback !== policy.default ||
    approver !== policy.approver ||
    approvals !== (policy.approvals ?? 'one') ||
    sectionKeys.some((s) => choices[s] !== (policy.sections[s] ?? 'inherit'))
  const draftPolicy = {
    ...policy,
    default: fallback,
    sections: Object.fromEntries(overrides.map((s) => [s, effective(s)])),
  }
  const recent = brand.reviews
    .filter(isAgentBookProposal)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 10)
    .map((review) => {
      const touched = [review.record.section, review.previous?.section].filter(Boolean) as Section[]
      const rule = resolveRule(draftPolicy, ...touched)
      const locked = brand.entries.find((e) => e.id === review.record.id)?.locked
      return { review, locked, rule: locked && rule !== 'blocked' ? ('ask' as Rule) : rule }
    })

  function previewEffect(rule: Rule, locked: boolean) {
    if (rule === 'blocked')
      return { Icon: CircleSlash, label: 'Would be blocked', detail: 'Approval can’t override this rule.' }
    if (rule !== 'ask')
      return {
        Icon: Zap,
        label: 'Would save immediately',
        detail: rule === 'notify' ? 'A receipt would appear in History.' : 'Logged in Activity only.',
      }
    if (invalid)
      return {
        Icon: TriangleAlert,
        label: 'Check approval count',
        detail:
          eligible < 2 ? 'Only one person can approve.' : `Choose a whole number from 2 to ${eligible}.`,
      }
    if (locked && typeof approvals === 'number' && approvals > owners)
      return {
        Icon: TriangleAlert,
        label: 'Too few owners',
        detail: `${approvals} owners must approve, but only ${owners} ${owners === 1 ? 'is' : 'are'} available.`,
      }
    const waiting = { Icon: Clock3, label: 'Would wait' }
    const ownerOnly = locked || approver === 'owner'
    if (approvals === 'one')
      return {
        ...waiting,
        detail: ownerOnly ? 'One owner must approve.' : 'One owner or editor must approve.',
      }
    if (approvals === 'all') {
      const available = ownerOnly ? owners : eligible
      if (available === 1) return { ...waiting, detail: 'The owner must approve.' }
      if (available === 2)
        return {
          ...waiting,
          detail: owners === 2 ? 'Both owners must approve.' : 'The owner and editor must both approve.',
        }
      const roles = ownerOnly || eligible === owners ? 'owners' : 'owners and editors'
      return { ...waiting, detail: `All ${available} ${roles} must approve.` }
    }
    return { ...waiting, detail: `${approvals} ${ownerOnly ? 'owners' : 'owners or editors'} must approve.` }
  }

  async function save() {
    setBusy(true)
    try {
      await run('set_review_policy', {
        version: policy.version,
        default: fallback,
        approver,
        approvals,
        ...choices,
      })
      notify('Review rules saved')
    } catch {
      /* run already shows the error */
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (canEdit && dirty && !busy && !invalid) void save()
        }}
      >
        <div className="rv-choice">
          <div>
            <label htmlFor="rule-default">Agent edits to the Book</label>
            <small id="rule-default-help" aria-live="polite">
              {ruleEffects[fallback]}
              {automatic && ' Locked records need owner approval.'}
            </small>
          </div>
          <select
            id="rule-default"
            disabled={!canEdit || busy}
            aria-describedby="rule-default-help"
            value={fallback}
            onChange={(e) => setFallback(e.target.value as Rule)}
          >
            {ruleOptions}
          </select>
        </div>
        <details name="review-options">
          <Summary
            title="Section rules"
            value={overrides.length ? `${overrides.length} custom` : 'Use Book default'}
          />
          <fieldset disabled={!canEdit || busy}>
            <legend className="sr">Rules by section</legend>
            {sectionKeys.map((s) => {
              const id = 'rule-' + encodeURIComponent(s)
              return (
                <div className="rv-choice" key={s}>
                  <div>
                    <label htmlFor={id}>{sectionName(s)}</label>
                    {choices[s] !== 'inherit' && <small id={id + '-help'}>{ruleEffects[effective(s)]}</small>}
                  </div>
                  <select
                    id={id}
                    value={choices[s]}
                    aria-describedby={choices[s] === 'inherit' ? 'rule-default-help' : id + '-help'}
                    onChange={(e) => setChoices({ ...choices, [s]: e.target.value as RuleChoice })}
                  >
                    <option value="inherit">Use Book default</option>
                    {ruleOptions}
                  </select>
                </div>
              )
            })}
            {!automatic && overrides.some((s) => choices[s] === 'activity' || choices[s] === 'notify') && (
              <small>Locked records need owner approval even in sections that save automatically.</small>
            )}
          </fieldset>
        </details>
        <details name="review-options">
          <Summary
            title="Final approval"
            value={invalid ? 'Check approval count' : approvalLabel(approver, approvals)}
          />
          <fieldset disabled={!canEdit || busy}>
            <legend className="sr">Final approval</legend>
            <div className="rv-choice">
              <div>
                <label htmlFor="rule-approver">Who can approve</label>
                <small>Agents and viewers can’t approve.</small>
              </div>
              <select
                id="rule-approver"
                value={approver}
                onChange={(e) => setApprover(e.target.value as ReviewPolicy['approver'])}
              >
                <option value="editor">{approvers.editor}</option>
                <option value="owner">{approvers.owner}</option>
              </select>
            </div>
            <div className="rv-choice">
              <div>
                <label htmlFor="rule-approvals">Approvals required</label>
                <small
                  id="rule-approvals-help"
                  aria-live="polite"
                  className={invalid ? 'rv-error' : undefined}
                >
                  {invalid
                    ? eligible < 2
                      ? 'A custom count needs at least two reviewers.'
                      : `Enter a whole number from 2 to ${eligible}.`
                    : mode === 'all'
                      ? `All eligible reviewers (${eligible} today).`
                      : eligible < 2
                        ? 'Only one eligible reviewer.'
                        : `${mode === 'one' ? 1 : count} of ${eligible} reviewers per version.`}
                </small>
              </div>
              <select
                id="rule-approvals"
                aria-describedby="rule-approvals-help"
                value={mode}
                onChange={(e) => setMode(e.target.value as typeof mode)}
              >
                <option value="one">{approvalChoices.one}</option>
                <option value="all">{approvalChoices.all}</option>
                <option value="count" disabled={eligible < 2 && mode !== 'count'}>
                  Custom
                </option>
              </select>
            </div>
            {mode === 'count' && (
              <label className="rv-choice">
                Number of approvals
                <input
                  type="number"
                  min={2}
                  max={eligible}
                  step={1}
                  required
                  value={count}
                  aria-invalid={invalid}
                  aria-describedby="rule-approvals-help"
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>
            )}
            {typeof approvals === 'number' && !invalid && approvals > owners && (
              <small className="rv-error" role="status">
                Locked records would need {approvals} owners. This brand has {owners}.
              </small>
            )}
          </fieldset>
        </details>
        {canEdit && dirty && (
          <div className="rv-policy-actions">
            {pending.length > 0 && (
              <small role="status">
                {resets ? 'Saving resets pending votes.' : 'Pending reviews stay on hold.'}
              </small>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setFallback(policy.default)
                setChoices({})
                setApprover(policy.approver)
                setMode(initialMode)
                setCount(initialCount)
              }}
            >
              Discard rules
            </button>
            <button className="btn primary" disabled={busy || invalid}>
              {busy ? 'Saving…' : 'Save rules'}
            </button>
          </div>
        )}
      </form>
      <details name="review-reference" className="rv-scope">
        <Summary title="How rules work" />
        <p>
          Your preference applies to new requests in this brand. Only owners can change the brand’s rules.
          Existing reviews stay open, but changing the rules resets pending votes.
        </p>
        <p>
          Section rules override the Book default. Moves use the stricter rule. Locked records need owner
          approval even with automatic saves. Blocked edits stay blocked. Signals go straight to Learnings.
        </p>
      </details>
      {recent.length > 0 && (
        <details name="review-reference" className="rv-policy-preview">
          <Summary
            title="Rule preview"
            value={recent.length === 1 ? '1 proposal' : `${recent.length} proposals`}
          />
          <ul aria-live="polite" aria-label="How these rules would apply to recent agent proposals">
            {recent.map(({ review, rule, locked }) => {
              const { Icon, label, detail } = previewEffect(rule, locked)
              const previous = review.previous?.section
              return (
                <li key={review.id}>
                  <div className="rv-proposal-source">
                    <FileText size={14} />
                    {previous && previous !== review.record.section && (
                      <>
                        {sectionName(previous)}
                        <ArrowRight size={13} aria-label="to" />
                      </>
                    )}
                    {sectionName(review.record.section)}
                    {locked && (
                      <span>
                        <Lock size={13} /> Locked
                      </span>
                    )}
                  </div>
                  <strong>{review.title}</strong>
                  <div data-rule={rule} className={Icon === TriangleAlert ? 'rv-preview-warning' : undefined}>
                    <Icon size={21} />
                    <strong>{label}</strong>
                    <p>{detail}</p>
                  </div>
                </li>
              )
            })}
          </ul>
        </details>
      )}
      {policy.history.length > 0 && (
        <details name="review-reference">
          <Summary
            title="Rule history"
            value={policy.history.length === 1 ? '1 change' : `${policy.history.length} changes`}
          />
          <ol className="rv-log">
            {[...policy.history].reverse().map((h) => (
              <li key={h.version}>
                <span>
                  <strong>{h.actor.name}</strong>,{' '}
                  <time dateTime={h.at}>
                    {new Date(h.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  </time>
                </span>
                <p>
                  Previous default was {bookChoices[h.default]}.
                  {sectionKeys
                    .filter((s) => h.sections[s])
                    .map((s) => ` ${sectionName(s)} used ${bookChoices[h.sections[s]!]}. `)
                    .join('')}
                  {h.approver === 'owner'
                    ? ' Only owners could decide.'
                    : ' Owners and editors could decide.'}
                  {h.approvals === 'all'
                    ? ' Everyone had to approve.'
                    : typeof h.approvals === 'number'
                      ? ` Required ${h.approvals} approvals.`
                      : ' One approval was enough.'}
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  )
}

export default function ReviewSettings(props: PageProps) {
  const policy = getReviewPolicy(props.brand)
  const { enabled, version } = autonomy(props.brand)
  const [busy, setBusy] = useState(false)
  const owner = props.actor.kind === 'person' && props.actor.role === 'owner'
  async function toggle() {
    if (busy || !owner) return
    setBusy(true)
    try {
      await props.run('set_agent_autonomy', { version, enabled: !enabled, expectedActorId: props.actor.id })
      props.notify(enabled ? 'Saved review rules restored' : 'YOLO mode enabled')
    } catch {
      // run displays the error and refreshes stale state.
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rv-policy">
      <div className="rv-autonomy">
        <div>
          <label htmlFor="yolo">
            <Zap size={16} aria-hidden="true" /> YOLO mode
          </label>
          <small id="yolo-info">
            For <bdi>{props.brand.name}</bdi>, skip review for new tasks and Book edits that agents have
            permission to make. Agents also need publishing handoff permission and a connected account to
            publish or schedule requested posts.
            {!owner && ' Only an owner can change this.'}
          </small>
        </div>
        <button
          type="button"
          id="yolo"
          role="switch"
          aria-label="YOLO mode"
          aria-checked={enabled}
          aria-describedby={enabled ? 'yolo-info yolo-access' : 'yolo-info'}
          onClick={toggle}
          disabled={busy || !owner}
        />
      </div>
      {enabled && (
        <small id="yolo-access" className="rv-running" role="status">
          Applies to new work across {props.brand.name}. Existing reviews, locks and access limits stay in
          place. Demo accounts cannot publish.
        </small>
      )}
      <div className="rv-rules" hidden={enabled}>
        <PersonalReviewSettings key={props.brand.id + ':' + props.actor.id} {...props} />
        <Rules key={`${props.brand.id}-${policy.version}`} {...props} policy={policy} />
      </div>
    </div>
  )
}
