import { useState } from 'react'
import type { BrandGrant } from '../domain/agentPermissions'
import type { Summary } from './api'
import './agent-brand-checklist.css'

const levels = ['book', 'proposals', 'brain'] as const
const names = { book: 'Read only', proposals: 'Propose', brain: 'Full Brain' }
export function extraGrant(data: FormData) {
  const additionalBrands = data
    .getAll('additional')
    .map((id) => ({ brandId: id, access: data.get('access:' + id) }))
  return additionalBrands.length ? { additionalBrands } : {}
}

type Props = {
  primary: string
  brands: Summary[]
  value?: BrandGrant[]
  onChange?: (grants: BrandGrant[]) => void
  consent?: BrandGrant[]
}

export function AgentBrandChecklist({ primary, brands, value, onChange, consent }: Props) {
  const [local, setLocal] = useState<BrandGrant[]>([])
  const [filter, search] = useState('')
  const grants = value ?? local
  const update = onChange ?? setLocal
  const eligible = brands.filter(
    (b) => b.role === 'owner' && b.id !== primary && (!consent || consent.some((c) => c.brandId === b.id)),
  )
  if (!primary || !eligible.length) return null
  const query = filter.trim().toLowerCase()
  const options = eligible.filter((b) => b.name.toLowerCase().includes(query))
  return (
    <fieldset className="agent-brand-checklist">
      <legend>
        Additional brands <small>{grants.length} selected</small>
      </legend>
      {eligible.length > 5 && (
        <input
          type="search"
          placeholder="Find a brand"
          aria-label="Find a brand"
          value={filter}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
          onChange={(e) => search(e.target.value)}
        />
      )}
      <div className="agent-brand-options">
        {options.map((b) => {
          const selected = grants.find((g) => g.brandId === b.id)
          const limit = consent?.find((g) => g.brandId === b.id)
          const name = brands.some((x) => x.id !== b.id && x.name === b.name)
            ? b.name + ' · ' + b.id.slice(0, 6)
            : b.name
          return (
            <div key={b.id} className="agent-brand-choice">
              <label>
                <input
                  type="checkbox"
                  checked={!!selected}
                  disabled={!selected && grants.length >= 99}
                  onChange={() =>
                    update(
                      selected
                        ? grants.filter((g) => g.brandId !== b.id)
                        : [...grants, { brandId: b.id, access: 'book' }],
                    )
                  }
                />
                <bdi>{name}</bdi>
              </label>
              {selected && (
                <select
                  value={selected.access}
                  aria-label={'Access for ' + name}
                  onChange={(e) =>
                    update(
                      grants.map((g) =>
                        g.brandId === b.id ? { ...g, access: e.target.value as BrandGrant['access'] } : g,
                      ),
                    )
                  }
                >
                  {levels.map((key, i) => (
                    <option key={key} value={key} disabled={!!limit && i > levels.indexOf(limit.access)}>
                      {names[key]}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )
        })}
        {!options.length && <small>No matching brands.</small>}
      </div>
      {!onChange &&
        grants.map((g) => (
          <span key={g.brandId} hidden>
            <input type="hidden" name="additional" value={g.brandId} />
            <input type="hidden" name={'access:' + g.brandId} value={g.access} />
          </span>
        ))}
      {grants.length > 0 && (
        <small className="brand-access-notice">
          The agent can read each selected Book, including private entries. Modules and media stay with the
          primary brand.
        </small>
      )}
      {grants.length >= 99 && <small>Up to 100 brands per connection.</small>}
    </fieldset>
  )
}
