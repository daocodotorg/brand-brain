import { useState } from 'react'
import { autonomy } from '../domain/personalReview'
import { X, Zap } from './Icons'
import type { PageProps } from './shared'
import './review-settings-link.css'

export function ReviewSettingsLink({
  actor,
  brand,
  navigate,
}: Pick<PageProps, 'actor' | 'brand' | 'navigate'>) {
  const key = 'daoco.hideReviewHint:' + actor.id + ':' + brand.id
  const [dismissed, setDismissed] = useState<string>()
  if (dismissed === key || localStorage.getItem(key) === '1') return null
  function dismiss() {
    setDismissed(key)
    localStorage.setItem(key, '1')
  }
  const { enabled } = autonomy(brand)
  return (
    <div className="review-settings-hint">
      <button type="button" className="review-settings-link" onClick={() => navigate('settings', 'reviews')}>
        <span>
          <strong>
            <Zap size={15} aria-hidden /> YOLO mode is {enabled ? 'on' : 'off'} for <bdi>{brand.name}</bdi>.
          </strong>{' '}
          {enabled
            ? 'Eligible new work skips review. Pending reviews still need a decision.'
            : 'Review rules apply to new agent work.'}
        </span>
        <span>Account settings → Reviews</span>
      </button>
      <button
        type="button"
        className="review-settings-dismiss"
        aria-label="Dismiss YOLO tip"
        title="Hide this tip for this brand on this browser"
        onClick={dismiss}
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  )
}
