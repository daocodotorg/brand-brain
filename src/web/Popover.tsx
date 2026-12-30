import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import './identity-controls.css'

// A native popover stays above the modal editor and closes on an outside click.
export function Popover({
  label,
  triggerLabel,
  triggerClass,
  triggerRef,
  trigger,
  role,
  className,
  onKeyDown,
  children,
}: {
  label: string
  triggerLabel?: string
  triggerClass: string
  triggerRef?: RefObject<HTMLButtonElement | null>
  trigger: ReactNode
  role: 'dialog' | 'menu'
  className: string
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
  children: (close: () => void, open: boolean) => ReactNode
}) {
  const id = useId()
  const localButton = useRef<HTMLButtonElement>(null)
  const button = triggerRef ?? localButton
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  function position() {
    if (!button.current || !panel.current) return
    const rect = button.current.getBoundingClientRect()
    // The soft keyboard can cover part of the layout viewport while entering a URL or searching.
    const viewport = window.visualViewport
    const left = viewport?.offsetLeft ?? 0
    const top = viewport?.offsetTop ?? 0
    const right = left + (viewport?.width ?? innerWidth)
    const bottom = top + (viewport?.height ?? innerHeight)
    panel.current.style.setProperty('--popover-height', bottom - top - 24 + 'px')
    const { offsetWidth: width, offsetHeight: height } = panel.current
    const below = rect.bottom + 6
    const above = rect.top - height - 6
    const y = below + height <= bottom - 12 || above < top + 12 ? below : above
    panel.current.style.left = Math.max(left + 12, Math.min(rect.left, right - width - 12)) + 'px'
    panel.current.style.top = Math.max(top + 12, Math.min(y, bottom - height - 12)) + 'px'
  }
  function close() {
    panel.current?.hidePopover()
    button.current?.focus()
  }
  useEffect(() => {
    if (!open || !panel.current) return
    const observer = new ResizeObserver(position)
    observer.observe(panel.current)
    window.visualViewport?.addEventListener('resize', position)
    window.visualViewport?.addEventListener('scroll', position)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.visualViewport?.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('scroll', position)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
    }
  }, [open])
  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        className={triggerClass}
        aria-label={triggerLabel}
        aria-haspopup={role}
        aria-expanded={open}
        onKeyDown={(e) => {
          if (!open && e.key === 'ArrowDown') {
            e.preventDefault()
            panel.current?.showPopover()
          }
        }}
      >
        {trigger}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role={role}
        aria-label={label}
        className={'identity-popover ' + className}
        onBeforeToggle={(e) => {
          // Its size is unknown until it opens, so keep it hidden until it is placed.
          if (e.newState === 'open') e.currentTarget.style.opacity = '0'
          // Browsers can coalesce toggle events on a quick close and reopen.
          else setOpen(false)
        }}
        onToggle={(e) => {
          const visible = e.newState === 'open'
          setOpen(visible)
          if (!visible) return
          position()
          e.currentTarget.style.opacity = ''
          const target =
            e.currentTarget.querySelector<HTMLElement>('[aria-checked="true"]') ??
            e.currentTarget.querySelector<HTMLElement>(
              '[role="slider"], [role="menuitemradio"], [role="menuitem"]',
            )
          target?.focus({ preventScroll: true })
          // Scroll only this panel. scrollIntoView would also move the dialog behind it.
          if (target && target.getAttribute('role') !== 'slider')
            e.currentTarget.scrollTop +=
              target.getBoundingClientRect().top - e.currentTarget.getBoundingClientRect().top - 14
        }}
        onBlur={(e) => {
          const next = e.relatedTarget
          if (next && next !== button.current && !e.currentTarget.contains(next))
            e.currentTarget.hidePopover()
        }}
        onKeyDown={(e) => {
          const enter =
            e.key === 'Enter' &&
            !e.metaKey &&
            !e.ctrlKey &&
            e.target instanceof HTMLInputElement &&
            !e.currentTarget.contains(e.target.form)
          if (e.key === 'Escape' || enter) {
            e.preventDefault()
            e.stopPropagation()
            close()
          } else if (role === 'menu' && !onKeyDown && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'),
            )
            const step = e.key === 'ArrowDown' ? 1 : -1
            items[
              (items.indexOf(e.target as HTMLButtonElement) + step + items.length) % items.length
            ]?.focus()
          } else onKeyDown?.(e)
        }}
      >
        {children(close, open)}
      </div>
    </>
  )
}
