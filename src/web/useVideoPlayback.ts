import { useEffect, useRef, useState } from 'react'

// Match Daoco's review player. Brief seeks should never flash a loader.
const showAfter = 300
const frozenAfter = 1_000
const retryAfter = 10_000
type Status = 'ready' | 'loading' | 'buffering' | 'stuck' | 'failed'

function readStatus(video: HTMLVideoElement, waiting: boolean): Status {
  if (video.error) return 'failed'
  if (video.ended) return 'ready'
  if (!video.paused) return waiting || video.readyState < video.HAVE_FUTURE_DATA ? 'buffering' : 'ready'
  // Phones can defer the entire request until play. A poster is already a usable preview.
  if (video.networkState !== video.NETWORK_LOADING) return 'ready'
  if (video.seeking) return 'buffering'
  return !video.poster && video.readyState < video.HAVE_METADATA ? 'loading' : 'ready'
}

// Each attachment owns one player. Reload it in place so the controls and full screen survive.
export function useVideoPlayback(video: HTMLVideoElement | null) {
  const [status, setStatus] = useState<Status>('ready')
  const wantsPlay = useRef(false)
  const resumeAt = useRef<number | undefined>(undefined)
  const lastTime = useRef(0)

  useEffect(() => {
    if (!video) return
    let waitingAt: number | undefined
    let show: number | undefined
    let stuck: number | undefined
    let frozen: number | undefined
    let observed: number | undefined

    function clearWait() {
      window.clearTimeout(show)
      window.clearTimeout(stuck)
      show = stuck = undefined
    }
    const read = () => readStatus(video, waitingAt === video.currentTime)
    const armRetry = () => {
      window.clearTimeout(stuck)
      stuck = window.setTimeout(() => setStatus('stuck'), retryAfter)
    }
    const update = (event?: Event) => {
      const at = video.currentTime
      if (event?.type === 'emptied') {
        clearWait()
        setStatus('ready')
      }
      if (event?.type === 'play') wantsPlay.current = true
      // A browser may pause the video itself when a network request fails.
      if ((event?.type === 'pause' && !video.error) || video.ended) wantsPlay.current = false
      if (event?.type === 'loadedmetadata' && resumeAt.current !== undefined) {
        const target = resumeAt.current
        resumeAt.current = undefined
        if (target > 0 && at === 0) video.currentTime = target
      }
      if (!video.error && !video.seeking && video.readyState >= video.HAVE_METADATA)
        lastTime.current = video.currentTime
      if (video.paused || video.ended || video.seeking || document.hidden) {
        window.clearTimeout(frozen)
        observed = waitingAt = undefined
      } else {
        if (at !== observed || event?.type === 'playing' || event?.type === 'canplay') {
          observed = at
          waitingAt = undefined
          window.clearTimeout(frozen)
          // Some browsers stop advancing without sending waiting or lowering readyState.
          frozen = window.setTimeout(() => {
            if (video.currentTime === at) waitingAt = at
            update()
          }, frozenAfter)
        }
        if (event?.type === 'waiting') waitingAt = at
      }

      const next = read()
      if (next === 'ready' || next === 'failed') {
        clearWait()
        setStatus(next)
      } else if (stuck !== undefined) {
        if (event?.type === 'progress') armRetry()
        setStatus((current) => (current === 'stuck' && event?.type !== 'progress' ? current : next))
      } else if (show === undefined) {
        show = window.setTimeout(() => {
          show = undefined
          const current = read()
          setStatus(current)
          if (current === 'loading' || current === 'buffering') armRetry()
        }, showAfter)
      }
    }
    const events = [
      'loadstart',
      'loadedmetadata',
      'loadeddata',
      'waiting',
      'stalled',
      'progress',
      'suspend',
      'play',
      'playing',
      'canplay',
      'pause',
      'ended',
      'seeking',
      'seeked',
      'timeupdate',
      'error',
      'emptied',
    ]
    for (const name of events) video.addEventListener(name, update)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      clearWait()
      window.clearTimeout(frozen)
      document.removeEventListener('visibilitychange', update)
      for (const name of events) video.removeEventListener(name, update)
    }
  }, [video])

  function retry() {
    if (!video) return
    const resume = wantsPlay.current || !video.paused
    // A second failure before metadata should keep the original target.
    resumeAt.current ??= video.currentTime || lastTime.current
    video.defaultPlaybackRate = video.playbackRate
    video.load()
    if (resumeAt.current > 0) video.currentTime = resumeAt.current
    if (resume) void video.play().catch(() => {})
    video.focus({ preventScroll: true })
  }

  return { status, retry }
}
