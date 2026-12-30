import { AgentBrandChecklist } from './AgentBrandChecklist'
import { useEffect, useState } from 'react'
import type { PermissionState, ScopedGrant, ServerGrant } from '../domain/agentPermissions'
import { api, type Summary } from './api'
import './agent-permissions.css'
function brandLabel(brand: Pick<Summary, 'id' | 'name'>, brands: Summary[]) {
  return brands.some((b) => b.id !== brand.id && b.name === brand.name)
    ? brand.name + ' · ' + brand.id.slice(0, 6)
    : brand.name
}

const capabilities = [
  ['proposals', 'Propose edits'],
  ['briefs', 'Handle briefs'],
  ['media', 'Create media'],
  ['outcomes', 'Report results'],
  ['independent', 'Work independently'],
] as const
const levels = ['book', 'proposals', 'brain'] as const
const labels = { book: 'Read only', proposals: 'Propose', brain: 'Full Brain' }

function preset(g: ScopedGrant) {
  if (g.independent) return 'brain'
  if (g.media || g.briefs || g.outcomes) return 'custom'
  return g.proposals ? 'proposals' : 'book'
}

function toggle(list: string[], key: string) {
  return list.includes(key) ? list.filter((id) => id !== key) : [...list, key]
}

function ScopedAccess({
  state,
  grant,
  change,
  owners,
  label,
}: {
  state: Extract<PermissionState, { scoped: true }>
  grant: ScopedGrant
  change: (grant: ScopedGrant) => void
  owners: Summary[]
  label: (id: string) => string
}) {
  const { oauth, grant: initial, brandId } = state
  const level = preset(grant)
  const patch = (values: Partial<ScopedGrant>) => change({ ...grant, ...values })
  function choose(value: string) {
    const brain = value === 'brain'
    patch({
      independent: brain,
      briefs: brain,
      outcomes: brain,
      media: brain && (!oauth || initial.media),
      proposals: value === 'proposals' || (brain && initial.proposals),
    })
  }
  return (
    <>
      <div className="perm-row">
        <span>
          <strong>{label(brandId)}</strong>
          <small>Brand access</small>
        </span>
        <select
          aria-label={'Access for ' + label(brandId)}
          value={level}
          onChange={(e) => choose(e.target.value)}
        >
          {levels.map((key) => (
            <option
              key={key}
              value={key}
              disabled={
                oauth &&
                ((key === 'proposals' && !initial.proposals) || (key === 'brain' && !initial.independent))
              }
            >
              {labels[key]}
            </option>
          ))}
          {level === 'custom' && (
            <option disabled value="custom">
              Custom
            </option>
          )}
        </select>
      </div>
      <small className="perm-help" aria-live="polite">
        {level === 'book'
          ? 'Can read the Brand Book. Customize access to allow more.'
          : level === 'proposals'
            ? 'Can read the Book and propose edits for review.'
            : grant.independent
              ? 'Can work independently under this brand’s review rules.'
              : 'Can read the Book and use the permissions selected below.'}
      </small>
      {oauth && <small>Reconnect from your MCP client to grant more access.</small>}
      <details className="perm-custom" open={level === 'custom' || undefined}>
        <summary>Customize Brain access</summary>
        <div className="set-checks">
          {capabilities.map(([key, title]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={grant[key]}
                disabled={
                  (oauth && !initial[key]) || (grant.independent && (key === 'briefs' || key === 'outcomes'))
                }
                onChange={(e) =>
                  patch({
                    [key]: e.target.checked,
                    ...(key === 'independent' && e.target.checked && { briefs: true, outcomes: true }),
                  })
                }
              />
              {title}
            </label>
          ))}
        </div>
        {grant.independent && <small>Independent work requires briefs and results.</small>}
      </details>
      <AgentBrandChecklist
        primary={brandId}
        brands={owners}
        value={grant.additionalBrands ?? []}
        consent={oauth ? (initial.additionalBrands ?? []) : undefined}
        onChange={(additionalBrands) =>
          patch({ additionalBrands: additionalBrands.length ? additionalBrands : undefined })
        }
      />
    </>
  )
}

export function AgentPermissions({
  id,
  brandId,
  brands,
  busy,
  close,
  saved,
  perform,
}: {
  id: string
  brandId: string
  brands: Summary[]
  busy: boolean
  close: () => void
  saved: () => Promise<void>
  perform: (fn: () => Promise<void>) => Promise<void>
}) {
  const path = 'agents/' + encodeURIComponent(id) + '/permissions'
  const [state, setState] = useState<PermissionState>()
  const [draft, change] = useState<ScopedGrant | ServerGrant>()
  const [error, fail] = useState('')
  const owners = brands.filter((b) => b.role === 'owner')
  const label = (id: string) => brandLabel(brands.find((b) => b.id === id) ?? { id, name: 'Brand' }, brands)
  useEffect(() => {
    let active = true
    api(path, { brandId })
      .then((data: PermissionState) => {
        if (active) {
          setState(data)
          change(data.grant)
        }
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [path, brandId])
  if (error) return <p role="alert">{error}</p>
  if (!state || !draft) return <small role="status">Loading permissions…</small>
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.grant)
  const hasAccess = !('brandIds' in draft) || draft.brandIds.length > 0
  return (
    <form
      className="set-form agent-permissions"
      aria-label="Agent permissions"
      onSubmit={(e) => {
        e.preventDefault()
        if (!dirty || busy || !draft.name.trim() || !hasAccess) return
        perform(async () => {
          await api(path, { brandId, update: { version: state.version, grant: draft } })
          close()
          await saved()
        })
      }}
    >
      <fieldset disabled={busy}>
        <label className="perm-name">
          Agent name
          <input
            required
            maxLength={80}
            value={draft.name}
            onChange={(e) => change({ ...draft, name: e.target.value })}
          />
        </label>
        {state.scoped && 'independent' in draft && (
          <ScopedAccess state={state} grant={draft} change={change} owners={owners} label={label} />
        )}
        {'brandIds' in draft && (
          <>
            <strong>Brand access</strong>
            <div className="set-checks">
              {owners.map((b) => (
                <label key={b.id}>
                  <input
                    type="checkbox"
                    checked={draft.brandIds.includes(b.id)}
                    onChange={() =>
                      change({
                        ...draft,
                        brandIds: toggle(draft.brandIds, b.id),
                        ...(brandId === b.id && { modules: [] }),
                      })
                    }
                  />
                  {label(b.id)}
                </label>
              ))}
            </div>
            <small>
              {hasAccess
                ? 'The connection’s access level applies to every selected brand.'
                : 'Select a brand or revoke the connection.'}
            </small>
          </>
        )}
        <div className="perm-footer">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={!dirty || !hasAccess || !draft.name.trim() || busy}
          >
            Save permissions
          </button>
        </div>
      </fieldset>
    </form>
  )
}
