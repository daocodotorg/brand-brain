import { maxAssetBytes, storageLabel, storageWarning, uploadTooLarge } from '../domain/storage'
import { api, storageUsed } from './api'
import { singleUploadLimit } from '../cloud/mediaRules'
import { uploadPostMedia } from './uploadPostMedia'
import { MediaRequest, MediaStatus } from './MediaRequest'
import { assetDetails, assetPath } from './assetDetails'
import { Fragment, useEffect, useRef, useState, type DragEvent } from 'react'
import { Download, Expand, FileText, ImageOff, Play, TriangleAlert, Type, Upload, VideoOff, X } from './Icons'
import { canUseAsFont, canUseAsLogo } from '../domain/identity'
import { isVideo, videoExtensions } from '../domain/video'
import { fontUpload } from './fontUpload'
import { RecordPreview } from './RecordPreview'
import type { PageProps } from './shared'
import './library.css'

type Asset = PageProps['brand']['assets'][number]
type LibraryFile = Asset & { href: string }
const filters = ['All', 'Images', 'Videos', 'Documents', 'Fonts'] as const
const formats = 'JPEG, PNG, WebP, MP4, WebM, PDF, Markdown, plain text or fonts (WOFF2, WOFF, TTF, OTF)'
const previewLimit = 32000

function normalizeUpload(file: File) {
  // File pickers don't always supply a MIME type for videos.
  const name = file.name.toLowerCase()
  const mime = Object.entries(videoExtensions).find(([, ext]) => name.endsWith('.' + ext))?.[0]
  return mime && mime !== file.type ? new File([file], file.name, { type: mime }) : fontUpload(file)
}

type Transfer = { file: File; progress: number; cancel?: () => void }

// Browser upload progress is available on XMLHttpRequest. Send the File
// directly so even a large video never becomes a JavaScript byte array.
function sendFile(url: string, file: File, update: (transfer: Transfer) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    const cancel = () => request.abort()
    request.open('POST', url)
    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) update({ file, progress: event.loaded / event.total, cancel })
    }
    request.upload.onload = () => update({ file, progress: 1, cancel })
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return resolve()
      const fallback =
        request.status === 413
          ? 'The server rejected this file size. Check the upload limit on your host.'
          : 'Upload failed. Check the file type and try again.'
      reject(new Error(request.response?.error || fallback))
    }
    request.onerror = () => reject(new Error('Upload interrupted. Check your connection and try again.'))
    request.onabort = () => reject(new DOMException('Upload canceled.', 'AbortError'))
    const data = new FormData()
    data.append('file', normalizeUpload(file))
    update({ file, progress: 0, cancel })
    request.send(data)
  })
}

function UploadProgress({ file, progress, cancel }: Transfer) {
  return (
    <div className="library-transfer">
      <div>
        <strong>{file.name}</strong>
        <small>
          {progress === 1 ? 'Saving…' : Math.floor(progress * 100) + '%'} · {storageLabel(file.size)}
        </small>
        <progress aria-label={'Uploading ' + file.name} value={progress || undefined} max={1} />
      </div>
      {progress < 1 && cancel && (
        <button className="btn" onClick={cancel} aria-label="Cancel upload">
          Cancel
        </button>
      )}
    </div>
  )
}

function ImagePreview({ file, thumbnail = false }: { file: LibraryFile; thumbnail?: boolean }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="library-image" data-type={file.type}>
      {failed ? (
        <span role="status">
          <ImageOff size={18} /> Preview unavailable
        </span>
      ) : (
        <img
          loading={thumbnail ? 'lazy' : 'eager'}
          decoding="async"
          alt={thumbnail ? '' : file.name}
          src={file.href}
          onError={() => setFailed(true)}
        />
      )}
      {thumbnail && <Expand className="library-expand" size={16} aria-hidden />}
    </span>
  )
}

function VideoPreview({ file, thumbnail = false }: { file: LibraryFile; thumbnail?: boolean }) {
  const player = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  const [duration, setDuration] = useState('')
  useEffect(() => {
    const video = player.current
    return () => video?.pause()
  }, [])
  return (
    <span className="library-video">
      {failed ? (
        <span role="status">
          <VideoOff size={20} />
          {thumbnail ? 'Preview unavailable' : 'This video can’t play here. Download it to watch it.'}
        </span>
      ) : (
        <>
          <video
            ref={player}
            src={file.href}
            preload="metadata"
            playsInline
            muted={thumbnail}
            controls={!thumbnail}
            aria-hidden={thumbnail || undefined}
            aria-label={thumbnail ? undefined : file.name}
            onError={() => setFailed(true)}
            onLoadedMetadata={({ currentTarget: video }) => {
              if (!video.videoWidth) return setFailed(true)
              if (!thumbnail || !Number.isFinite(video.duration) || video.duration <= 0) return
              const seconds = Math.ceil(video.duration)
              setDuration(Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'))
              // Ask for a still frame even on browsers that leave a paused video blank.
              video.currentTime = Math.min(0.1, video.duration / 2)
            }}
          />
          {thumbnail && (
            <>
              <Play className="library-play" size={17} fill="currentColor" aria-hidden />
              {duration && <span className="library-duration">{duration}</span>}
            </>
          )}
        </>
      )}
    </span>
  )
}

function TextPreview({ href }: { href: string }) {
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        // Four bytes per character covers even multi-byte UTF-8 previews.
        const response = await fetch(href, {
          signal: controller.signal,
          headers: { Range: 'bytes=0-' + (previewLimit * 4 - 1) },
        })
        setText(response.ok ? await response.text() : null)
      } catch {
        if (!controller.signal.aborted) setText(null)
      }
    }
    void load()
    return () => controller.abort()
  }, [href])
  if (text === undefined) return <p role="status">Loading preview…</p>
  if (text === null) return <p role="alert">Preview unavailable. Download the file to read it.</p>
  return (
    <div className="library-reading" role="region" aria-label="File contents" tabIndex={0}>
      <RecordPreview text={text.slice(0, previewLimit)} />
      {text.length > previewLimit && <p className="muted">Download the file to read the rest.</p>}
    </div>
  )
}

export function MediaPreview({ file }: { file: LibraryFile }) {
  return isVideo(file) ? (
    <VideoPreview key={file.id} file={file} />
  ) : (
    <ImagePreview key={file.id} file={file} />
  )
}

function FilePreview({ p, file, close }: { p: PageProps; file: LibraryFile; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="bb-dialog library-preview"
      aria-labelledby="library-preview-title"
      onClose={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close()
      }}
    >
      <div className="library-bar">
        <div>
          <h2 id="library-preview-title">{file.name}</h2>
          <small>{assetDetails(file)}</small>
        </div>
        <a
          className="library-save"
          href={file.href}
          download={file.name}
          aria-label={'Download ' + file.name}
        >
          <Download size={16} />
          <span>Download</span>
        </a>
        <button className="bb-icon" aria-label="Close preview" onClick={() => ref.current?.close()}>
          <X size={20} />
        </button>
      </div>
      {canUseAsLogo(file) || isVideo(file) ? (
        <>
          <MediaPreview file={file} />
        </>
      ) : (
        <TextPreview key={file.id} href={file.href} />
      )}
    </dialog>
  )
}

function FileCard({ file, open, logo }: { file: LibraryFile; open: () => void; logo: boolean }) {
  const image = canUseAsLogo(file)
  const video = isVideo(file)
  const visual = image || video
  const font = canUseAsFont(file)
  const Icon = font ? Type : FileText
  const download = { href: file.href, download: file.name, 'aria-label': 'Download ' + file.name }
  const caption = (
    <span className="library-caption">
      {!visual && (
        <span className="library-symbol" data-kind={font ? 'font' : file.type}>
          <Icon size={18} />
        </span>
      )}
      <span>
        <strong>
          {file.name.split(/(?<=[_-])/).map((part, i) => (
            <Fragment key={i}>
              {part}
              <wbr />
            </Fragment>
          ))}
        </strong>
        <small>
          {logo && <span>Logo · </span>}
          {assetDetails(file)}
        </small>
      </span>
    </span>
  )
  if (!visual && !file.type.startsWith('text/')) {
    return (
      <a className="library-card" data-id={file.id} {...download} title={download['aria-label']}>
        {caption}
        <Download className="library-download" size={16} />
      </a>
    )
  }
  return (
    <div className={'library-card' + (visual ? ' library-visual' : '')} data-logo={logo || undefined}>
      <button
        aria-label={'Preview ' + file.name}
        title={'Preview ' + file.name}
        aria-haspopup="dialog"
        onClick={open}
      >
        {image && <ImagePreview file={file} thumbnail />}
        {video && <VideoPreview file={file} thumbnail />}
        {caption}
      </button>
      <a className="library-download" {...download} title={download['aria-label']}>
        <Download size={16} />
      </a>
    </div>
  )
}

export default function Library({ p }: { p: PageProps }) {
  const picker = useRef<HTMLInputElement>(null)
  const [transfer, setTransfer] = useState<Transfer>()
  const [dropping, setDropping] = useState(false)
  const busy = !!transfer
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<string>()
  const [filter, setFilter] = useState<(typeof filters)[number]>('All')
  const url = assetPath(p.brand.id)
  const mediaOnly = p.mediaFileLimit !== undefined
  const usage = p.contentUsage
  const warning = usage ? storageWarning(storageUsed(usage), usage.limit) : p.storageWarning
  const full = warning === 'full'
  const supported = mediaOnly ? 'JPEG, PNG, WebP, MP4 or WebM' : formats
  const files = p.brand.assets
    .filter((asset) => !mediaOnly || canUseAsLogo(asset) || isVideo(asset))
    .map((asset) => ({ ...asset, href: url + '/' + encodeURIComponent(asset.id) }))
  const images = files.filter(canUseAsLogo)
  const videos = files.filter(isVideo)
  const documents = files.filter((file) => !canUseAsLogo(file) && !isVideo(file) && !canUseAsFont(file))
  const fonts = files.filter(canUseAsFont)
  const groups = {
    All: [...files.filter((file) => canUseAsLogo(file) || isVideo(file)), ...documents, ...fonts],
    Images: images,
    Videos: videos,
    Documents: documents,
    Fonts: fonts,
  }
  const names = filters.filter((name) => groups[name].length)
  const current = groups[filter].length ? filter : 'All'
  useEffect(() => {
    const dest = p.destination
    if (dest?.kind !== 'files') return
    setFilter('All')
    const asset = files.find((f) => f.id === dest.id)
    if (!asset) return
    if (canUseAsLogo(asset) || isVideo(asset) || asset.type.startsWith('text/')) setPreview(asset.id)
    else
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.library-card[data-id="' + CSS.escape(asset.id) + '"]')?.focus(),
      )
  }, [p.destination])
  const selected = files.find((file) => file.id === preview)
  const canUpload = p.actor.role !== 'viewer'
  const ready = canUpload && !busy && !full
  function handleDrag(event: DragEvent<HTMLElement>) {
    if (event.defaultPrevented || !event.dataTransfer.types.includes('Files')) return
    // Dialogs such as Request media handle their own drops.
    const allowed = ready && !(event.target as Element).closest('dialog')
    event.preventDefault()
    setDropping(allowed && event.type !== 'drop')
    if (event.type === 'drop') {
      if (allowed) void upload(event.dataTransfer.files)
    } else event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
  }
  async function upload(batch: FileList) {
    if (!ready || !batch.length) return
    if (batch.length > 1) return setError('Upload one file at a time.')
    const file = batch[0]
    setError('')
    if (!file.size) return setError('Choose a file that isn’t empty.')
    if (file.size > maxAssetBytes) return setError(uploadTooLarge)
    try {
      if (mediaOnly) {
        const normalized = normalizeUpload(file)
        const controller = new AbortController()
        const cancel = file.size > singleUploadLimit ? () => controller.abort() : undefined
        setTransfer({ file, progress: 0, cancel })
        await uploadPostMedia(
          p.brand.id,
          normalized,
          true,
          (percent, final) =>
            setTransfer({ file, progress: percent / 100, cancel: final ? undefined : cancel }),
          true,
          controller.signal,
        )
        setTransfer({ file, progress: 1 })
      } else await sendFile(url, file, setTransfer)
      await p.run('get_context')
      setFilter('All')
      p.notify('File uploaded')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      setError(e instanceof Error ? e.message : 'Could not complete this request.')
    } finally {
      setTransfer(undefined)
    }
  }
  return (
    <section
      className="bb-files"
      aria-label="Files"
      data-dropping={(ready && dropping) || undefined}
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={handleDrag}
    >
      <div className="library-header">
        <h2>
          Files <small>{files.length}</small>
        </h2>
        {names.length > 2 && (
          <div role="group" aria-label="Filter files" className="library-filters">
            {names.map((name) => (
              <button key={name} aria-pressed={name === current} onClick={() => setFilter(name)}>
                {name}
              </button>
            ))}
          </div>
        )}
        {canUpload && (
          <div className="library-actions">
            <button
              className="btn"
              title={supported}
              disabled={!ready}
              onClick={() => picker.current?.click()}
            >
              <Upload size={15} />
              {busy ? 'Uploading…' : 'Upload file'}
            </button>
            <input
              ref={picker}
              hidden
              type="file"
              accept={
                mediaOnly
                  ? '.jpg,.jpeg,.png,.webp,.mp4,.webm'
                  : '.jpg,.jpeg,.png,.webp,.mp4,.webm,.pdf,.md,.txt,.woff2,.woff,.ttf,.otf'
              }
              aria-label="Upload file"
              disabled={!ready}
              onChange={(e) => {
                if (e.target.files) void upload(e.target.files)
                e.target.value = ''
              }}
            />
            <MediaRequest p={p} disabled={!ready} />
          </div>
        )}
      </div>
      {warning && (
        <div className="library-storage" role="status" data-full={full || undefined}>
          <TriangleAlert size={17} />
          <span>
            {full ? 'Brand storage is full. New uploads are paused.' : 'Brand storage is nearly full.'}
            {p.actor.role !== 'owner' && ' Ask a brand owner for more space.'}
          </span>
          {p.actor.role === 'owner' && (
            <button type="button" onClick={() => p.navigate('settings', 'data')}>
              Manage storage
            </button>
          )}
        </div>
      )}
      <MediaStatus p={p} disabled={busy} />
      {transfer && <UploadProgress {...transfer} />}
      {error && (
        <p role="alert" className="bb-error">
          {error}
        </p>
      )}
      {ready && (
        <button
          type="button"
          className="library-drop"
          data-empty={!files.length || undefined}
          title={supported}
          onClick={() => picker.current?.click()}
        >
          <Upload size={files.length ? 17 : 30} />
          <strong>
            {dropping ? (
              'Release to upload'
            ) : (
              <>
                Drop a file here or <span>browse</span>
              </>
            )}
          </strong>
          {!files.length && <small>{supported}</small>}
        </button>
      )}
      {!files.length && !busy && !ready && (
        <div className="bb-placeholder">
          <strong>No files yet</strong>
        </div>
      )}
      {files.length > 0 && (
        <div className="library-gallery">
          {groups[current].map((file) => (
            <FileCard
              key={file.id}
              file={file}
              logo={p.brand.settings.identity?.logoAssetId === file.id}
              open={() => setPreview(file.id)}
            />
          ))}
        </div>
      )}
      {selected && <FilePreview p={p} file={selected} close={() => setPreview(undefined)} />}
    </section>
  )
}
