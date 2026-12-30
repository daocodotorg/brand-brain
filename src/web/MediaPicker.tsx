import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { canUseAsLogo } from '../domain/identity'
import { isVideo, videoExtensions } from '../domain/video'
import { assetDetails } from './assetDetails'
import { ImageOff, Images, Play, Search, Upload, VideoOff, X } from './Icons'
import type { PageProps } from './shared'
import './post-media.css'

type Asset = PageProps['brand']['assets'][number]

type ThumbnailProps = { file?: Asset; cover?: Asset; path: string }

export function Thumbnail(props: ThumbnailProps) {
  return <ThumbnailContent key={[props.path, props.file?.id, props.cover?.id].join('/')} {...props} />
}

function ThumbnailContent({ file, cover, path }: ThumbnailProps) {
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(true)
  const [attempt, setAttempt] = useState(0)
  // A thumbnail lives inside an existing button. Recover without stealing
  // the button's action or retrying a permanently missing asset forever.
  useEffect(() => {
    if (!failed) return
    const retry = () => {
      setPending(true)
      setFailed(false)
      setAttempt((n) => n + 1)
    }
    const timer = attempt < 2 ? window.setTimeout(retry, attempt ? 1600 : 400) : undefined
    window.addEventListener('online', retry)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', retry)
    }
  }, [failed, attempt])
  if (!file || (!canUseAsLogo(file) && !isVideo(file))) return <ImageOff size={20} />
  if (failed) return isVideo(file) ? <VideoOff size={20} /> : <ImageOff size={20} />
  const video = isVideo(file)
  const poster = video && cover && canUseAsLogo(cover) ? cover : undefined
  const src = path + '/' + encodeURIComponent(poster?.id ?? file.id) + (attempt ? '?retry=' + attempt : '')
  return (
    <>
      {video && !poster ? (
        <video
          src={src}
          muted
          playsInline
          preload="metadata"
          aria-hidden="true"
          onError={() => setFailed(true)}
          onLoadedData={() => setPending(false)}
          onLoadedMetadata={({ currentTarget: player }) => {
            if (Number.isFinite(player.duration) && player.duration > 0)
              player.currentTime = Math.min(0.1, player.duration / 2)
          }}
        />
      ) : (
        <img
          src={src}
          loading="lazy"
          decoding="async"
          draggable={false}
          alt=""
          onLoad={() => setPending(false)}
          onError={() => setFailed(true)}
        />
      )}
      {pending && <span className="pm-pending" aria-hidden="true" />}
      {video && <Play size={24} />}
    </>
  )
}

export function mediaAccept(allowVideo: boolean) {
  const images = 'image/jpeg,image/png,image/webp'
  return allowVideo ? [images, ...Object.keys(videoExtensions)].join(',') : images
}

type PickerUpload = {
  send: (batch: File[], pending: number) => Promise<string[] | void>
  allowVideo: boolean
  sizeLimit: string
  status: string
  error: string
  storageFull: boolean
}

const kinds = ['All', 'Images', 'Videos'] as const
const pageSize = 40

export function FilePicker({
  brand,
  files,
  path,
  cover = false,
  references,
  attached = [],
  upload,
  limit,
  choose,
  close,
}: {
  brand?: string
  files: Asset[]
  path: string
  cover?: boolean
  references?: string[]
  attached?: string[]
  upload?: PickerUpload
  limit: number
  choose: (ids: string[]) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState('')
  const [kind, setKind] = useState<(typeof kinds)[number]>('All')
  const [count, setCount] = useState(pageSize)
  const [dropping, setDropping] = useState(false)
  const [selection, setSelection] = useState<string[]>(references ?? [])
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  const selected = selection.filter((id) => !attached.includes(id) && files.some((f) => f.id === id))
  const video = !references && files.some((f) => isVideo(f) && selected.includes(f.id))
  const full = !cover && (video || selected.length >= limit)
  const busy = !!upload?.status
  const canUpload = upload && !busy && !upload.storageFull && !full
  const videoAllowed = !!upload?.allowVideo && !selected.length
  const mixed = files.some(isVideo) && files.some(canUseAsLogo)
  const query = filter.trim().toLowerCase()
  const results = files.filter((file) => {
    if (mixed && kind !== 'All' && isVideo(file) !== (kind === 'Videos')) return false
    return (file.name + ' ' + file.type).toLowerCase().includes(query)
  })
  const title = references ? 'Choose references' : cover ? 'Choose cover from Files' : 'Choose from Files'

  function guidance() {
    if (upload?.status) return upload.status
    if (upload?.storageFull) return 'Brand storage is full. Uploads are paused.'
    if (references) return 'Choose up to ' + limit + ' images or videos.'
    if (!files.length) return 'Uploads are saved in this brand’s Files.'
    if (cover) return 'Choose one image for your video cover.'
    if (video) return 'One video per post. Clear it to choose images.'
    if (full) return 'Image limit reached. Deselect an image to swap it.'
    if (mixed && kind === 'Videos' && selected.length) return 'Clear your image selection to choose a video.'
    const images = limit === 1 ? 'one image' : 'up to ' + limit + ' images'
    return (
      'Choose ' +
      images +
      (videoAllowed ? ' or one video.' : '.') +
      (selected.length ? '' : ' Uploads are saved in Files.')
    )
  }

  function resetGrid(text = '', type: typeof kind = 'All') {
    setFilter(text)
    setKind(type)
    setCount(pageSize)
    if (grid.current) grid.current.scrollTop = 0
  }
  async function addFiles(batch: File[]) {
    if (!canUpload || !batch.length) return
    const ids = await upload.send(batch, cover ? 0 : selected.length)
    if (ids?.length && dialog.current?.open) {
      setSelection(cover ? ids : [...selected, ...ids])
      resetGrid()
    }
  }
  const uploadButton = upload && !upload.storageFull && (
    <button
      className={files.length ? 'btn' : 'btn primary'}
      type="button"
      disabled={!canUpload}
      onClick={() => input.current?.click()}
    >
      <Upload size={16} /> {files.length ? 'Upload' : 'Choose from device'}
    </button>
  )
  return (
    <dialog
      ref={dialog}
      className="bb-dialog pm-picker"
      aria-label={title}
      aria-description={brand}
      onCancel={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div
        className="pm-browser"
        data-dropping={dropping}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = canUpload ? 'copy' : 'none'
          setDropping(!!canUpload)
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(event) => {
          event.preventDefault()
          setDropping(false)
          void addFiles(Array.from(event.dataTransfer.files))
        }}
      >
        <div className="pm-picker-head">
          <div className="pm-picker-title">
            <h3>{title}</h3>
            {brand && <small dir="auto">{brand}</small>}
          </div>
          {files.length > 0 && uploadButton}
          <button type="button" className="pm-icon" aria-label="Close Files" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {upload && (
          <input
            ref={input}
            hidden
            type="file"
            aria-label="Upload to Files"
            multiple={!cover && limit - selected.length > 1}
            accept={mediaAccept(videoAllowed)}
            disabled={!canUpload}
            onChange={(event) => {
              void addFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
        )}
        {!files.length ? (
          <div className="pm-empty">
            <Images size={36} />
            <strong>
              {references || videoAllowed ? 'No images or videos in Files' : 'No images in Files'}
            </strong>
            {upload && !upload.storageFull && (
              <>
                <small>
                  Drop {videoAllowed ? 'JPEG, PNG, WebP, MP4 or WebM' : 'JPEG, PNG or WebP'} files here · Up
                  to {upload.sizeLimit} each
                </small>
                {uploadButton}
              </>
            )}
          </div>
        ) : (
          <>
            <div className="pm-filters">
              <div className="pm-search">
                <Search size={17} />
                <input
                  type="search"
                  aria-label="Search files"
                  placeholder="Search files"
                  title="Search by name or format"
                  value={filter}
                  onChange={(e) => resetGrid(e.target.value, kind)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault()
                  }}
                />
              </div>
              {mixed && (
                <div className="pm-kinds" role="group" aria-label="Filter files">
                  {kinds.map((name) => (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={kind === name}
                      onClick={() => resetGrid(filter, name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="pm-grid" ref={grid} data-many={files.length > 5}>
              {results.slice(0, count).map((file) => {
                const index = selected.indexOf(file.id)
                const inPost = attached.includes(file.id)
                const conflict = !references && selected.length > 0 && isVideo(file)
                return (
                  <button
                    key={file.id}
                    type="button"
                    className="pm-file"
                    aria-label={inPost ? file.name + ', in this post' : file.name}
                    title={file.name + ' · ' + assetDetails(file)}
                    aria-pressed={index >= 0}
                    disabled={busy || inPost || (index < 0 && (full || conflict))}
                    onClick={() => {
                      if (index >= 0) setSelection(selected.filter((id) => id !== file.id))
                      else setSelection(cover ? [file.id] : [...selected, file.id])
                    }}
                  >
                    <span className="pm-thumb">
                      <Thumbnail file={file} path={path} />
                      {inPost ? <b>In this post</b> : index >= 0 && <b>{index + 1}</b>}
                    </span>
                    <span className="pm-name">{file.name}</span>
                    <small>{assetDetails(file)}</small>
                  </button>
                )
              })}
              {results.length > count && (
                <button className="btn pm-more" type="button" onClick={() => setCount(count + pageSize)}>
                  Show more files
                </button>
              )}
              {!results.length && (
                <div className="pm-empty">
                  <Search size={28} />
                  <strong>No matching files</strong>
                  <button type="button" className="btn" onClick={() => resetGrid()}>
                    Clear filters
                  </button>
                </div>
              )}
            </div>
          </>
        )}
        <div className="pm-picker-footer">
          {upload?.error && <small role="alert">{upload.error}</small>}
          <small role="status">{guidance()}</small>
          {(files.length > 0 || references) && (
            <div className="pm-picker-actions">
              <span aria-live="polite">
                {selected.length
                  ? selected.length + ' selected'
                  : results.length + (results.length === 1 ? ' file' : ' files')}
              </span>
              {selected.length > 0 && (
                <button type="button" disabled={busy} onClick={() => setSelection([])}>
                  Clear selection
                </button>
              )}
              <button
                type="button"
                className="btn primary"
                disabled={busy || (!references && !selected.length)}
                onClick={() => {
                  close()
                  choose(selected)
                }}
              >
                {references ? 'Use references' : cover ? 'Use cover' : 'Add to post'}
              </button>
            </div>
          )}
        </div>
      </div>
    </dialog>
  )
}
