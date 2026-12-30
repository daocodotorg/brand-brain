import { connectionNames } from './agentNames'
import { useBrandEditor } from './Brain'
import { BrandGraph } from './BrandGraph'
import { initialIdentity, type Identity } from './visual'
import { useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Bot, ChevronDown, Search, X } from './Icons'
import { activityLog, filterActivity, type ActivityRow, type ActivityFilters } from './activityLog'
import { runsPage } from './moduleNavigation'
import { reviewPath } from './reviewFilters'
import { currentRecords } from '../domain/knowledge'
import type { Brand } from '../domain/types'
import type { PageProps } from './shared'
import './home.css'

export default function Home(p: PageProps) {
  const { brand, actor } = p
  const { openRecord, modal } = useBrandEditor(p)
  const identity: Identity = brand.settings.identity ?? initialIdentity(brand.name)
  const records = currentRecords(brand, p.asOf ?? new Date().toISOString())
  return (
    <>
      <div className="hm">
        <BrandGraph
          key={brand.id}
          brand={brand}
          identity={identity}
          records={records}
          write={actor.role !== 'viewer'}
          openRecord={openRecord}
          openBrain={p.openItem}
        />
      </div>
      {modal && <div className="bb">{modal}</div>}
    </>
  )
}

const PAGE = 40
const filtersByActor = [
  ['all', 'Everyone'],
  ['person', 'People'],
  ['agent', 'Agents'],
] as const

// Keep disconnected agents in the log, and include connections that haven't made a change yet.
function activityAgents(brand: Brand) {
  const agents = new Map(brand.agents.map(({ id, name }) => [id, { id, name, current: true }]))
  for (const { actor } of brand.events) {
    if (actor.kind === 'agent' && !agents.has(actor.id))
      agents.set(actor.id, { id: actor.id, name: actor.name, current: false })
  }
  const options = [...agents.values()].sort(
    (a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name),
  )
  const active = connectionNames(brand.agents)
  const past = connectionNames(options.filter((agent) => !agent.current))
  return options.map(({ id, current }) => ({
    id,
    label: current ? active.get(id)! : past.get(id) + ' · Past agent',
  }))
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const precise = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  timeZoneName: 'short',
})
const calendar = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

function byDay(rows: ActivityRow[], now: Date) {
  const days = new Map<string, { label: string; rows: ActivityRow[] }>()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  for (const row of rows) {
    const day = new Date(row.at)
    const date = calendar.format(day)
    if (!days.has(date)) {
      const label =
        date === calendar.format(now)
          ? 'Today'
          : date === calendar.format(yesterday)
            ? 'Yesterday'
            : day.toLocaleDateString(undefined, { weekday: 'long' })
      days.set(date, { label, rows: [] })
    }
    days.get(date)!.rows.push(row)
  }
  return [...days]
}

function Subject({ row: { subject, target }, p }: { row: ActivityRow; p: PageProps }) {
  if (!target || (target.kind === 'record' && !p.openRecord))
    return <span className="hm-subject">{subject}</span>

  const open = () => {
    if (target.kind === 'record') p.openRecord?.(target.id)
    else if (target.kind === 'settings') p.navigate('settings', target.section)
    else p.openItem(target)
  }
  const content = (
    <>
      <span>{subject}</span>
      <ArrowUpRight size={14} />
    </>
  )
  const base = '#/' + encodeURIComponent(p.brand.id)
  const href =
    target.kind === 'work'
      ? base + '/' + runsPage + '/' + encodeURIComponent(target.id)
      : target.kind === 'reviews'
        ? reviewPath(p.brand.id, {}, false, target.id)
        : target.kind === 'settings'
          ? base + '/settings/' + target.section
          : undefined
  if (!href)
    return (
      <button className="hm-subject" type="button" onClick={open}>
        {content}
      </button>
    )
  return (
    <a
      className="hm-subject"
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        open()
      }}
    >
      {content}
    </a>
  )
}

function LogEntry({ row, p }: { row: ActivityRow; p: PageProps }) {
  const [expanded, setExpanded] = useState(false)
  const { actor, action, subject, at, area, note } = row
  const date = new Date(at)
  const agent = actor.kind === 'agent'
  const you = actor.kind === p.actor.kind && actor.id === p.actor.id
  const timestamp = precise.format(date)
  return (
    <li className={expanded ? 'hm-open' : undefined}>
      <div className="hm-row">
        <div className="hm-event">
          <span className="hm-who">
            <span className={'hm-face' + (agent ? ' hm-agent' : '')} aria-hidden>
              {agent ? <Bot size={16} /> : Array.from(actor.name)[0]?.toUpperCase()}
            </span>
            <b>
              {agent && <span className="sr">Agent </span>}
              {you ? 'You' : actor.name}
            </b>
          </span>
          <span className="hm-action">{action}</span>
        </div>
        <Subject p={p} row={row} />
        <button
          className="hm-expand"
          type="button"
          aria-expanded={expanded}
          title={timestamp}
          aria-label={['Details', actor.name, action, subject, timestamp].filter(Boolean).join(' · ')}
          onClick={() => setExpanded(!expanded)}
        >
          <time dateTime={at}>{clock.format(date)}</time>
          <ChevronDown size={15} />
        </button>
      </div>
      {expanded && (
        <div className="hm-details">
          <span>
            {actor.name} · {agent && 'Agent · '}
            <span className="hm-role">{actor.role}</span>
          </span>
          <time dateTime={at}>{timestamp}</time>
          <span>
            {area}
            {note && ' · ' + note}
          </span>
        </div>
      )}
    </li>
  )
}

const defaults: ActivityFilters = { who: 'all', area: '', days: 0, query: '' }

export function Activity({ children, ...p }: PageProps & { children?: React.ReactNode }) {
  const [filters, setFilters] = useState(defaults)
  const [limit, setLimit] = useState(PAGE)
  return (
    <>
      <div className="activity-views" role="group" aria-label="Activity views">
        <button type="button" aria-pressed={!children} onClick={() => p.navigate('activity')}>
          All activity
        </button>
        <button type="button" aria-pressed={!!children} onClick={() => p.navigate(runsPage)}>
          Agent runs
        </button>
      </div>
      {children || (
        <AuditTrail p={p} filters={filters} limit={limit} setFilters={setFilters} setLimit={setLimit} />
      )}
    </>
  )
}

function AuditTrail({
  p,
  filters,
  limit,
  setFilters,
  setLimit,
}: {
  p: PageProps
  filters: ActivityFilters
  limit: number
  setFilters: (filters: ActivityFilters) => void
  setLimit: (limit: number) => void
}) {
  const search = useRef<HTMLInputElement>(null)
  const now = new Date()
  const rows = useMemo(() => activityLog(p.brand), [p.brand])
  const areas = [...new Set(rows.map((row) => row.area))].sort()
  const agents = useMemo(() => activityAgents(p.brand), [p.brand])
  const selected = agents.find((agent) => agent.id === p.activityActor)
  const who = p.activityActor ? 'agent' : filters.who
  const matches = filterActivity(rows, { ...filters, who, agent: p.activityActor }, p.actor, now)
  const days = byDay(matches.slice(0, limit), now)
  const narrowed = Boolean(filters.query.trim() || filters.area || filters.days)
  const filtered = narrowed || who !== 'all'

  function update(change: Partial<ActivityFilters>) {
    setLimit(PAGE)
    setFilters({ ...filters, ...change })
  }
  function choose(who: ActivityFilters['who'], agent?: string) {
    update({ who: agent ? 'all' : who })
    if (p.activityActor !== agent) p.openActivity?.(agent)
  }
  function clear() {
    update(defaults)
    if (p.activityActor) p.openActivity?.()
    search.current?.focus()
  }

  return (
    <section className="hm hm-activity" aria-labelledby="activity-title">
      <h1 className="sr" id="activity-title">
        Activity
      </h1>
      <div className="hm-activity-tools">
        <label className="hm-search">
          <Search size={16} />
          <input
            ref={search}
            type="search"
            aria-label="Search activity"
            placeholder="Search names, actions or titles"
            value={filters.query}
            onChange={(e) => update({ query: e.target.value })}
          />
        </label>
        <select
          aria-label="Filter by area"
          value={filters.area}
          onChange={(e) => update({ area: e.target.value })}
        >
          <option value="">All areas</option>
          {areas.map((area) => (
            <option key={area}>{area}</option>
          ))}
        </select>
        <select
          aria-label="Filter by date"
          value={filters.days}
          onChange={(e) => update({ days: Number(e.target.value) })}
        >
          <option value={0}>Any time</option>
          <option value={1}>Today</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
        </select>
        <div className="hm-filter" role="group" aria-label="Show activity from">
          {filtersByActor.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={who === value} onClick={() => choose(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {filtered && (
        <div className="hm-results">
          {who === 'agent' && (agents.length > 0 || p.activityActor) && (
            <select
              aria-label="Filter by agent"
              value={p.activityActor ?? ''}
              onChange={(e) => choose('agent', e.target.value || undefined)}
            >
              <option value="">All agents</option>
              {p.activityActor && !selected && <option value={p.activityActor}>Agent unavailable</option>}
              {agents.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <span role="status">
            {matches.length} {matches.length === 1 ? 'event' : 'events'}
          </span>
          <button type="button" onClick={clear}>
            <X size={14} /> Clear filter
          </button>
        </div>
      )}
      {days.map(([date, day]) => (
        <section key={date}>
          <h2 className="hm-day">
            {day.label} <span>{date}</span>
          </h2>
          <ol className="hm-feed">
            {day.rows.map((row) => (
              <LogEntry key={row.id} p={p} row={row} />
            ))}
          </ol>
        </section>
      ))}
      {!days.length && (
        <div className="hm-empty">
          <b>
            {p.activityActor && !selected
              ? 'Agent unavailable'
              : narrowed
                ? 'No matching activity'
                : who === 'agent'
                  ? selected
                    ? 'No changes from this agent yet'
                    : 'Nothing from agents yet'
                  : who === 'person'
                    ? 'Nothing from people yet'
                    : 'No activity yet'}
          </b>
          <p>
            {!filtered
              ? 'Record changes, tasks and review decisions will appear here.'
              : selected && !narrowed
                ? 'Read-only requests aren’t logged here.'
                : 'Clear the filter to see all activity.'}
          </p>
        </div>
      )}
      {matches.length > limit && (
        <button type="button" className="btn hm-more" onClick={() => setLimit(limit + PAGE)}>
          Show older activity
        </button>
      )}
    </section>
  )
}
