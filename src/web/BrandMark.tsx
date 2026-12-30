import { useState } from 'react'
import { initials, legible, brandType, type Identity } from './visual'

type Props = { brandId: string; name: string; identity: Identity; className?: string }

export function BrandMark({ brandId, name, identity, className }: Props) {
  const [failed, setFailed] = useState('')
  const [, paper, accent] = identity.colors
  const url =
    identity.logoAssetId &&
    '/api/brands/' + encodeURIComponent(brandId) + '/assets/' + encodeURIComponent(identity.logoAssetId)
  const image = url && url !== failed
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{
        background: image ? paper : accent,
        color: legible(accent),
        borderColor: accent,
        ...brandType(brandId, identity),
      }}
    >
      {image ? (
        <img className="brand-image" src={url} alt="" onError={() => setFailed(url)} />
      ) : (
        initials(name)
      )}
    </span>
  )
}
