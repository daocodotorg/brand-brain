import { FolderOpen, Plus, Check, Filter, Sort, X, type DaocoIcon } from './Icons'
import { Popover } from './Popover'
export type SortKey = 'section' | 'tag'
type Group = {
  icon?: DaocoIcon
  label: string
  selected?: string
  options: { name: string; count: number; icon: DaocoIcon }[]
  onCreate?: () => void
  onPick: (name: string) => void
}
export function RecordFilter({
  groups,
  sort,
  onSort,
}: {
  groups: Group[]
  sort?: SortKey
  onSort: (sort?: SortKey) => void
}) {
  const filtered = groups.some((group) => group.selected)
  return (
    <>
      <Popover
        role="menu"
        label="Filter records"
        triggerLabel="Filters"
        triggerClass={'bb-filter' + (filtered ? ' is-active' : '')}
        className="bb-filter-menu"
        trigger={
          <>
            <Filter size={17} />
            <span>Filters</span>
          </>
        }
      >
        {(close) => (
          <>
            {groups.map(
              ({ label, selected, options, onPick, onCreate }) =>
                (options.length > 0 || onCreate) && (
                  <div key={label} role="group" aria-label={label}>
                    <div className="bb-filter-heading">
                      <strong>{label}</strong>
                      {onCreate && (
                        <button
                          role="menuitem"
                          type="button"
                          aria-label={'New ' + label.toLowerCase()}
                          title={'New ' + label.toLowerCase()}
                          onClick={() => {
                            close()
                            onCreate()
                          }}
                        >
                          <Plus size={16} />
                        </button>
                      )}
                    </div>
                    {options.map(({ name, count, icon: Icon }) => (
                      <button
                        key={name}
                        role="menuitem"
                        aria-pressed={selected === name}
                        onClick={() => {
                          close()
                          onPick(selected === name ? '' : name)
                        }}
                      >
                        <Icon size={15} />
                        <span>{name}</span>
                        <small>{count}</small>
                        {selected === name && <Check size={15} />}
                      </button>
                    ))}
                  </div>
                ),
            )}
          </>
        )}
      </Popover>
      <Popover
        role="menu"
        label="Sort records"
        triggerLabel="Sort"
        triggerClass={'bb-filter' + (sort ? ' is-active' : '')}
        className="bb-filter-menu bb-sort-menu"
        trigger={
          <>
            <Sort size={16} />
            <span>{sort ? 'By ' + sort : 'Sort'}</span>
          </>
        }
      >
        {(close) => (
          <>
            {([undefined, 'section', 'tag'] as const).map((key) => (
              <button
                key={key ?? 'default'}
                role="menuitem"
                aria-pressed={key === sort}
                onClick={() => {
                  close()
                  onSort(key)
                }}
              >
                {key ? 'Sort by ' + key : 'Default order'}
                {key === sort && <Check size={15} />}
              </button>
            ))}
          </>
        )}
      </Popover>
    </>
  )
}
export function ActiveFilters({ groups, count }: { groups: Group[]; count: number }) {
  if (!groups.some((g) => g.selected)) return null
  return (
    <div className="bb-applied" role="group" aria-label="Active filters">
      {groups.map(({ label, selected, options, onPick, icon }) => {
        const Icon = options.find((o) => o.name === selected)?.icon ?? icon ?? FolderOpen
        return selected && Icon ? (
          <button
            key={label}
            aria-label={'Remove ' + label.toLowerCase() + ' filter · ' + selected}
            onClick={() => onPick('')}
          >
            <Icon size={14} />
            <span>{selected}</span>
            <X size={13} />
          </button>
        ) : null
      })}
      <small>
        {count} {count === 1 ? 'record' : 'records'}
      </small>
    </div>
  )
}
