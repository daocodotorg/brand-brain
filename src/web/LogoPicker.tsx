import { maxAssetBytes, uploadLimit } from '../domain/storage'
import { useEffect, useRef, useState } from 'react'
import { Check, Images, Trash2, Upload } from './Icons'
import { canUseAsLogo } from '../domain/identity'
import { uploadPostMedia } from './uploadPostMedia'
import { BrandMark } from './BrandMark'
import { Popover } from './Popover'
import type { PageProps } from './shared'
import type { Identity } from './visual'

const columns = 3

export function LogoPicker({
  p,
  name,
  identity,
  onChange,
  onBusy,
}: {
  p: PageProps
  name: string
  identity: Identity
  onChange: (assetId?: string) => void
  onBusy: (busy: boolean) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const images = p.brand.assets.filter(canUseAsLogo)
  const selected = images.find((image) => image.id === identity.logoAssetId)
  const url = 'brands/' + encodeURIComponent(p.brand.id) + '/assets'
  // The form is inert during an upload, which drops focus.
  useEffect(() => {
    if (uploading || !refocus.current) return
    refocus.current = false
    button.current?.focus({ preventScroll: true })
  }, [uploading])
  async function upload(file: File) {
    setError('')
    if (!canUseAsLogo(file) || !file.size || file.size > maxAssetBytes) {
      setError('Choose a PNG, JPEG or WebP image up to ' + uploadLimit + '.')
      return
    }
    setUploading(true)
    onBusy(true)
    try {
      const bitmap = await createImageBitmap(file).catch(() => {
        throw Error('This image could not be read. Try a different file.')
      })
      bitmap.close()
      const asset = await uploadPostMedia(p.brand.id, file, p.mediaFileLimit !== undefined, () => {}, true)
      await p.run('get_context')
      onChange(asset.id)
      p.notify('Logo added to Files')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed. Try again.')
    } finally {
      refocus.current = true
      setUploading(false)
      onBusy(false)
    }
  }
  return (
    <div role="group" aria-label="Brand logo" className="logo-field">
      <span aria-hidden="true">Brand logo</span>
      <div className="logo-row">
        <BrandMark brandId={p.brand.id} name={name} identity={identity} className="logo-preview" />
        <div className="logo-copy">
          <strong role="status" title={selected?.name}>
            {uploading ? 'Uploading…' : (selected?.name ?? 'Using initials')}
          </strong>
          <small>PNG, JPEG or WebP up to {uploadLimit}. Stored in Files.</small>
          <div className="logo-actions">
            <button ref={button} type="button" className="btn" onClick={() => picker.current?.click()}>
              <Upload size={15} /> {identity.logoAssetId ? 'Change logo' : 'Upload logo'}
            </button>
            {images.length > 0 && (
              <Popover
                role="menu"
                label="Images in Files"
                triggerClass="btn"
                trigger={
                  <>
                    <Images size={15} /> Choose from Files
                  </>
                }
                className="logo-library"
                onKeyDown={(e) => {
                  const items = Array.from(e.currentTarget.querySelectorAll('button'))
                  const current = items.indexOf(document.activeElement as HTMLButtonElement)
                  const moves: Record<string, number> = {
                    ArrowLeft: current - 1,
                    ArrowRight: current + 1,
                    ArrowUp: current - columns,
                    ArrowDown: current + columns,
                    Home: 0,
                    End: items.length - 1,
                  }
                  if (e.key === 'Tab') {
                    // Return focus first so Tab continues from the button that opened this.
                    e.currentTarget.hidePopover()
                    ;(e.currentTarget.previousElementSibling as HTMLElement | null)?.focus()
                  } else if (Object.hasOwn(moves, e.key)) {
                    e.preventDefault()
                    items[Math.max(0, Math.min(items.length - 1, moves[e.key]))]?.focus()
                  }
                }}
              >
                {(close) =>
                  images.map((image) => (
                    <button
                      key={image.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={image.id === identity.logoAssetId}
                      aria-label={image.name}
                      title={image.name}
                      tabIndex={-1}
                      onClick={() => {
                        setError('')
                        onChange(image.id)
                        close()
                      }}
                    >
                      <img
                        src={'/api/' + url + '/' + encodeURIComponent(image.id)}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                      <span>{image.name}</span>
                      {image.id === identity.logoAssetId && <Check size={14} strokeWidth={3} />}
                    </button>
                  ))
                }
              </Popover>
            )}
            {identity.logoAssetId && (
              <button
                type="button"
                className="btn logo-remove"
                aria-label="Remove logo"
                title="Remove logo"
                onClick={() => {
                  setError('')
                  onChange(undefined)
                  button.current?.focus()
                }}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="Logo file"
        accept="image/png,image/jpeg,image/webp"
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
