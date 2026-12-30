import { lazyDialog } from './LoadFailure'
import { useAskAgent } from './AskWorkspace'
import { Popover } from './Popover'
import { coreGroups, menu, navigationGroup } from './moduleNavigation'
import { preloadPage } from './routes'
import { BrandFonts } from './FontPicker'
import { BrandMark } from './BrandMark'
import { initialIdentity } from './visual'
import { Fragment, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  Bot,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Layers,
  LogOut,
  Menu,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  X,
} from './Icons'
import type { PageProps } from './shared'
import type { Summary } from './api'
import { Logo } from './Access'
import './navigation.css'

export { menu }

export type NavigationProps = PageProps & {
  brands: Summary[]
  page: string
  selectBrand: (id: string) => void
  settings: (section: PageProps['settingsSection']) => void
  logout: () => void
  children: ReactNode
  disconnected: boolean
}

function BrandPicker({ p }: { p: NavigationProps }) {
  const { brand: b, brands } = p
  const identity = b.settings.identity ?? initialIdentity(b.name)
  const id = useId()
  const picker = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<'first' | 'last' | null>(null)
  const choices = [{ id: b.id, name: b.name, role: p.actor.role }, ...brands.filter((v) => v.id !== b.id)]

  useEffect(() => {
    if (!open) return
    const items = picker.current!.querySelectorAll<HTMLButtonElement>('[role="menu"] button')
    items[open === 'first' ? 0 : items.length - 1].focus()
    function outside(e: Event) {
      if (!picker.current?.contains(e.target as Node)) setOpen(null)
    }
    const breakpoint = window.matchMedia('(max-width: 800px)')
    const dismiss = () => setOpen(null)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    breakpoint.addEventListener('change', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      breakpoint.removeEventListener('change', dismiss)
    }
  }, [open])

  function close() {
    setOpen(null)
    trigger.current?.focus({ preventScroll: true })
  }

  return (
    <div className="brand-picker" ref={picker}>
      <button
        className="bb-switch"
        ref={trigger}
        title={'Switch brand · ' + b.name}
        aria-label="Switch brand"
        aria-description={b.name}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(open ? null : 'first')}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(e.key === 'ArrowUp' ? 'last' : 'first')
          }
        }}
      >
        <BrandMark brandId={b.id} name={b.name} identity={identity} className="brand-monogram" />
        <strong>{b.name}</strong>
        <ChevronsUpDown size={14} />
      </button>
      {open && (
        <div
          className="brand-menu"
          id={id}
          role="menu"
          aria-label="Brands"
          onKeyDown={(e) => {
            if (e.key === 'Tab' || e.key === 'Escape') {
              if (e.key === 'Escape') e.preventDefault()
              close()
              return
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            const items = Array.from(e.currentTarget.querySelectorAll('button'))
            const index = items.indexOf(e.target as HTMLButtonElement)
            const next = index + (e.key === 'ArrowDown' ? 1 : -1)
            if (e.key === 'Home') items[0].focus()
            else if (e.key === 'End') items[items.length - 1].focus()
            else items[(next + items.length) % items.length].focus()
          }}
        >
          {choices.map((v) => {
            const selected = v.id === b.id
            const duplicate = choices.some((x) => x.id !== v.id && x.name === v.name)
            const suffix = duplicate ? ' · ' + v.id.slice(0, 6) : ''
            return (
              <button
                key={v.id}
                role="menuitemradio"
                aria-checked={selected}
                aria-label={v.name + suffix}
                aria-description={v.role}
                tabIndex={-1}
                onClick={() => {
                  close()
                  if (!selected) p.selectBrand(v.id)
                }}
              >
                <BrandMark
                  brandId={v.id}
                  name={v.name}
                  identity={selected ? identity : initialIdentity(v.name)}
                  className="brand-monogram"
                />
                <span className="brand-choice">
                  <strong>{v.name}</strong>
                  <small>{v.role + suffix}</small>
                </span>
                {selected && <Check size={16} />}
              </button>
            )
          })}
          <button
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close()
              p.settings('brands')
            }}
          >
            <Layers size={16} />
            Manage brands
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  )
}

function revealCurrent(container: HTMLElement | null) {
  const list = container?.querySelector('.rail-scroll')
  const item = list?.querySelector<HTMLElement>('[aria-current="page"]')
  if (!list || !item?.getClientRects().length) return
  const { top, bottom } = list.getBoundingClientRect()
  const rect = item.getBoundingClientRect()
  if (rect.top < top) list.scrollTop += rect.top - top
  else if (rect.bottom > bottom) list.scrollTop += rect.bottom - bottom
}

const Find = lazyDialog('Find in brand', () => import('./Find'))

export default function Navigation(p: NavigationProps) {
  const { brand: b, page, actor } = p
  const [collapsed, collapse] = useState(() => localStorage.getItem('rail') === 'closed')
  const [search, find] = useState(false)
  const { ask, unsent } = useAskAgent()
  const [hidden, hide] = useState<Record<string, boolean>>({})
  useEffect(() => {
    const group = navigationGroup(page)
    if (group) hide((old) => (old[group] ? { ...old, [group]: false } : old))
  }, [page])
  useEffect(() => hide({}), [b.id])
  const rail = useRef<HTMLElement>(null)
  const drawer = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    revealCurrent(rail.current)
  }, [page, b.id, collapsed, hidden])
  const pending = b.reviews.filter((r) => r.status === 'waiting').length
  const close = () => drawer.current?.close()
  function toggle() {
    collapse((v) => !v)
    localStorage.setItem('rail', collapsed ? 'open' : 'closed')
  }
  useEffect(() => {
    function shortcuts(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return
      if (e.key.toLowerCase() === 'k' && !e.shiftKey) {
        e.preventDefault()
        find(true)
      }
      if (
        e.key.toLowerCase() === 'b' &&
        window.innerWidth > 800 &&
        !/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')
      ) {
        e.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [collapsed])
  useEffect(() => {
    close()
    find(false)
  }, [b.id])
  function openPage(key: string) {
    close()
    p.navigate(key)
  }
  function settings(s: PageProps['settingsSection']) {
    close()
    p.settings(s)
  }
  function row([key, name, Icon]: (typeof menu)[number]) {
    return (
      <button
        key={key}
        className="rail-row"
        aria-label={name}
        title={collapsed ? name : undefined}
        aria-current={page === key ? 'page' : undefined}
        onPointerEnter={() => preloadPage(key)}
        onFocus={() => preloadPage(key)}
        onClick={() => openPage(key)}
      >
        <Icon size={17} />
        <span>{name}</span>
        {key === 'reviews' && pending > 0 && <small className="rail-count">{pending}</small>}
      </button>
    )
  }
  function group(name: string, children: ReactNode) {
    return (
      <div key={name} role="group" aria-label={name} className="rail-group">
        <button
          className="rail-heading"
          aria-expanded={!hidden[name]}
          onClick={() => hide((old) => ({ ...old, [name]: !old[name] }))}
        >
          {name}
          <ChevronDown size={13} aria-hidden="true" />
        </button>
        <div className="rail-tabs">{children}</div>
      </div>
    )
  }
  const sidebar = (
    <>
      <div className="rail-head">
        <Logo />
        <button
          className="shell-icon rail-fold"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={toggle}
        >
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={17} />}
        </button>
        <button className="shell-icon rail-close" aria-label="Close navigation" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <BrandPicker
        p={{
          ...p,
          settings,
          selectBrand: (id) => {
            close()
            p.selectBrand(id)
          },
        }}
      />
      <button
        className="rail-row rail-find"
        aria-label="Find in brand"
        title="Find in brand"
        onClick={() => {
          close()
          find(true)
        }}
      >
        <Search size={16} />
        <span>Find in brand</span>
        <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl '}K</kbd>
      </button>
      <button
        className="rail-row rail-ask"
        aria-label="Ask an agent"
        aria-keyshortcuts="Meta+Shift+K Control+Shift+K"
        aria-description={unsent ? 'Resume unsent brief' : undefined}
        title={unsent ? 'Resume unsent brief' : 'Ask an agent'}
        onClick={() => {
          close()
          ask()
        }}
      >
        <Bot size={17} />
        <span>Ask an agent</span>
        {unsent ? <i /> : <kbd>{navigator.platform.includes('Mac') ? '⌘⇧K' : 'Ctrl ⇧K'}</kbd>}
      </button>
      <div className="rail-scroll">
        <nav aria-label="Brand workspace">
          {Object.entries(coreGroups).map(([name, items]) => group(name, items.map(row)))}
        </nav>
      </div>
      <div className="rail-self">
        <Popover
          triggerClass="rail-account"
          triggerLabel="Account menu"
          role="menu"
          label="Account"
          className="rail-account-menu"
          trigger={
            <>
              <span className="rail-avatar">{actor.name.slice(0, 1).toUpperCase()}</span>
              <span className="rail-person">
                <b>{actor.name}</b>
                <small>{actor.role}</small>
              </span>
              <ChevronsUpDown size={15} />
            </>
          }
        >
          {(close) => (
            <>
              <button
                role="menuitem"
                onClick={() => {
                  close()
                  settings('account')
                }}
              >
                <Settings2 size={16} />
                Settings
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  close()
                  p.logout()
                }}
              >
                <LogOut size={16} />
                Sign out
              </button>
            </>
          )}
        </Popover>
      </div>
    </>
  )
  return (
    <div className={'shell' + (collapsed ? ' folded' : '')}>
      <BrandFonts brand={b} />
      <aside ref={rail} className="rail">
        {sidebar}
      </aside>
      <dialog
        ref={drawer}
        className="drawer"
        aria-label="Workspace navigation"
        onClick={(e) => {
          if (e.target === e.currentTarget) close()
        }}
      >
        <div className="rail">{sidebar}</div>
      </dialog>
      <main className="workspace">
        <header className="trail">
          <button
            className="shell-icon mobile-menu"
            aria-label="Open navigation"
            onClick={() => {
              drawer.current?.showModal()
              revealCurrent(drawer.current)
            }}
          >
            <Menu size={19} />
            {pending > 0 && <i />}
          </button>
          <div className="trail-phone">
            <BrandPicker p={p} />
          </div>
          <button
            className="shell-icon phone-ask"
            aria-label="Ask an agent"
            aria-description={unsent ? 'Resume unsent brief' : undefined}
            onClick={ask}
          >
            <Bot size={20} />
            {unsent && <i />}
          </button>
          <button className="shell-icon phone-find" aria-label="Find in brand" onClick={() => find(true)}>
            <Search size={18} />
          </button>
        </header>
        {p.disconnected && (
          <div className="notice" role="status">
            Connection interrupted. Showing the last saved version while Brain reconnects.
          </div>
        )}
        <Fragment key={b.id}>{p.children}</Fragment>
      </main>
      {search && (
        <Suspense fallback={null}>
          <Find
            p={{ ...p, openItem: (item) => (item.kind === 'ask' ? ask() : p.openItem(item)) }}
            menu={menu}
            close={() => find(false)}
          />
        </Suspense>
      )}
    </div>
  )
}
