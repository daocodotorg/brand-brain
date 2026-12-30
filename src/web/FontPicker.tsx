import { maxAssetBytes, uploadLimit } from '../domain/storage'
import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, Upload } from './Icons'
import { canUseAsFont, fontAssetName, fontChoices, fontExtensions } from '../domain/identity'
import type { PageProps } from './shared'
import { fontFamilyId, typeStyle } from './visual'
import { fontUpload } from './fontUpload'
import { api } from './api'
import './font-picker.css'

type FontOption = { name: string; assetId?: string; filename?: string }

// Register local files only for this workspace. The browser downloads a face
// when it is actually used, such as in a menu sample or on a brand cover.
export function BrandFonts({ brand }: Pick<PageProps, 'brand'>) {
  const ids = brand.assets
    .filter(canUseAsFont)
    .map((a) => a.id)
    .join(',')
  useEffect(() => {
    if (!ids) return
    const faces = ids.split(',').map((id) => {
      const url = '/api/brands/' + encodeURIComponent(brand.id) + '/assets/' + encodeURIComponent(id)
      const face = new FontFace(fontFamilyId(brand.id, id), 'url("' + url + '")')
      document.fonts.add(face)
      return face
    })
    return () => faces.forEach((face) => document.fonts.delete(face))
  }, [brand.id, ids])
  return null
}

export function FontPicker({
  p,
  label,
  value,
  onChange,
  onBusy,
}: {
  p: PageProps
  label: 'Heading font' | 'Body font'
  value: FontOption
  onChange: (font: FontOption) => void
  onBusy: (busy: boolean) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const id = useId()
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [uploading, setUploading] = useState(false)
  const choices: FontOption[] = [
    ...(label === 'Body font' ? [{ name: '' }] : []),
    ...p.brand.assets
      .filter(canUseAsFont)
      .map((a) => ({ name: fontAssetName(a), assetId: a.id, filename: a.name })),
    ...fontChoices.map((name) => ({ name })),
  ]
  const style = (option: FontOption) =>
    option.assetId ? { fontFamily: fontFamilyId(p.brand.id, option.assetId) } : typeStyle(option.name)
  const selected = (option: FontOption) => option.name === value.name && option.assetId === value.assetId
  const display = (option: FontOption) => option.name || 'Same as heading'
  function position() {
    const rect = trigger.current!.getBoundingClientRect()
    const width = Math.min(innerWidth - 24, Math.max(rect.width, 260))
    const below = innerHeight - rect.bottom
    const above = below < 285 && rect.top > below
    Object.assign(menu.current!.style, {
      width: width + 'px',
      left: Math.max(12, Math.min(rect.left, innerWidth - width - 12)) + 'px',
      top: above ? 'auto' : rect.bottom + 5 + 'px',
      bottom: above ? innerHeight - rect.top + 5 + 'px' : 'auto',
      maxHeight: Math.min(320, (above ? rect.top : below) - 16) + 'px',
    })
  }
  useEffect(() => {
    if (!open) return
    const dialog = trigger.current?.closest('dialog')
    dialog?.addEventListener('scroll', position)
    window.addEventListener('resize', position)
    return () => {
      dialog?.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
    }
  }, [open])
  async function upload(file: File) {
    setError('')
    setUploading(true)
    onBusy(true)
    try {
      const font = fontUpload(file)
      if (!canUseAsFont(font) || !font.size || font.size > maxAssetBytes)
        throw Error('Choose a WOFF2, WOFF, TTF or OTF file up to ' + uploadLimit + '.')
      const preview = URL.createObjectURL(font)
      try {
        await new FontFace('brain-preview', 'url("' + preview + '")').load()
      } catch {
        throw Error('This font could not be read. Try a different file.')
      } finally {
        URL.revokeObjectURL(preview)
      }
      const data = new FormData()
      data.append('file', font)
      const asset = await api('brands/' + encodeURIComponent(p.brand.id) + '/assets', data)
      await p.run('get_context')
      onChange({ name: fontAssetName(asset), assetId: asset.id })
      p.notify('Font added to Files')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed. Try again.')
    } finally {
      setUploading(false)
      onBusy(false)
    }
  }
  return (
    <div className="font-field">
      <span>{label}</span>
      <button
        type="button"
        popoverTarget={id}
        ref={trigger}
        className="font-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={position}
        onKeyDown={(e) => {
          if (!open && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault()
            position()
            menu.current?.showPopover()
          }
        }}
      >
        <span style={style(value)}>{uploading ? 'Uploading…' : display(value)}</span>
        <ChevronDown size={15} />
      </button>
      <div
        id={id}
        popover="auto"
        ref={menu}
        className="font-picker"
        role="menu"
        aria-label={label}
        onToggle={(e) => {
          const visible = e.currentTarget.matches(':popover-open')
          setOpen(visible)
          if (visible) {
            position()
            const selected = e.currentTarget.querySelector<HTMLElement>('[aria-checked="true"]')
            selected?.focus({ preventScroll: true })
            selected?.scrollIntoView({ block: 'nearest' })
          }
        }}
        onKeyDown={(e) => {
          const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
          const move: Record<string, number> = {
            ArrowDown: current + 1,
            ArrowUp: current - 1,
            Home: 0,
            End: buttons.length - 1,
          }
          if (e.key === 'Tab' || e.key === 'Escape') {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
            }
            menu.current?.hidePopover()
            trigger.current?.focus()
          } else if (Object.hasOwn(move, e.key)) {
            e.preventDefault()
            buttons[(move[e.key] + buttons.length) % buttons.length].focus()
          }
        }}
      >
        {choices.map((option) => (
          <button
            key={option.assetId || option.name}
            role="menuitemradio"
            aria-checked={selected(option)}
            type="button"
            tabIndex={-1}
            title={option.filename}
            onClick={() => {
              onChange(option)
              menu.current?.hidePopover()
              trigger.current?.focus()
            }}
          >
            <span style={style(option)}>{display(option)}</span>
            {option.assetId && <small>Files</small>}
            {selected(option) && <Check size={15} />}
          </button>
        ))}
        <button
          type="button"
          role="menuitem"
          className="font-upload"
          tabIndex={-1}
          onClick={() => {
            menu.current?.hidePopover()
            trigger.current?.focus()
            picker.current?.click()
          }}
        >
          <Upload size={15} /> Add font to Files
        </button>
      </div>
      <input
        type="file"
        ref={picker}
        hidden
        accept={Object.values(fontExtensions)
          .map((ext) => '.' + ext)
          .join(',')}
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void upload(file)
          e.target.value = ''
        }}
      />
      {error && (
        <p role="alert" className="bb-error">
          {error}
        </p>
      )}
    </div>
  )
}
