import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Check } from './Icons'
import { Popover } from './Popover'
import { legible } from './visual'

type HSV = { h: number; s: number; v: number }
type Swatch = { name: string; color: string }

// The same compact presets as Daoco's brand color picker.
const presets: Swatch[] = [
  { name: 'Blue', color: '#3b82f6' },
  { name: 'Red', color: '#ef4444' },
  { name: 'Green', color: '#10b981' },
  { name: 'Amber', color: '#f59e0b' },
  { name: 'Purple', color: '#8b5cf6' },
  { name: 'Pink', color: '#ec4899' },
  { name: 'White', color: '#ffffff' },
  { name: 'Gray', color: '#6b7280' },
  { name: 'Black', color: '#000000' },
]

const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value))
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const toHex = (rgb: number[]) =>
  '#' + rgb.map((n) => Math.round(clamp(n, 255)).toString(16).padStart(2, '0')).join('')

function toHSV(hex: string): HSV {
  const [r, g, b] = channels(hex).map((n) => n / 255)
  const v = Math.max(r, g, b)
  const range = v - Math.min(r, g, b)
  let h = 0
  if (range) {
    if (v === r) h = ((g - b) / range + 6) % 6
    else if (v === g) h = (b - r) / range + 2
    else h = (r - g) / range + 4
  }
  return { h: h * 60, s: v ? (range / v) * 100 : 0, v: v * 100 }
}

function fromHSV({ h, s, v }: HSV) {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6
    return 255 * (v / 100) * (1 - (s / 100) * clamp(Math.min(k, 4 - k), 1))
  }
  return toHex([channel(5), channel(3), channel(1)])
}

export function ColorPicker({
  label,
  value,
  brandColors,
  onChange,
}: {
  label: string
  value: string
  brandColors: Swatch[]
  onChange: (color: string) => void
}) {
  const thumb = useRef<HTMLSpanElement>(null)
  const color = value.toLowerCase()
  // Hex loses the hue of grays and black, so remember the last position picked here.
  const [picked, setPicked] = useState(() => toHSV(color))
  const hsv = fromHSV(picked) === color ? picked : toHSV(color)
  const rgb = channels(color)
  function pick(next: HSV) {
    setPicked(next)
    onChange(fromHSV(next))
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    pick({
      h: hsv.h,
      s: clamp(((e.clientX - rect.left) / rect.width) * 100, 100),
      v: 100 - clamp(((e.clientY - rect.top) / rect.height) * 100, 100),
    })
  }
  function nudge(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1
    const moves: Record<string, Partial<HSV>> = {
      ArrowLeft: { s: hsv.s - step },
      ArrowRight: { s: hsv.s + step },
      ArrowUp: { v: hsv.v + step },
      ArrowDown: { v: hsv.v - step },
      PageUp: { v: hsv.v + 10 },
      PageDown: { v: hsv.v - 10 },
      Home: { s: 0 },
      End: { s: 100 },
    }
    if (!Object.hasOwn(moves, e.key)) return
    e.preventDefault()
    const next = { ...hsv, ...moves[e.key] }
    pick({ h: next.h, s: clamp(next.s, 100), v: clamp(next.v, 100) })
  }
  const swatches = (title: string, items: Swatch[]) => (
    <div role="group" aria-label={title} className="color-swatches">
      <span aria-hidden="true">{title}</span>
      <div>
        {items.map((item, i) => (
          <button
            key={i}
            type="button"
            title={item.name + ' ' + item.color}
            aria-label={item.name + ' ' + item.color}
            aria-pressed={item.color.toLowerCase() === color}
            style={{ backgroundColor: item.color, color: legible(item.color) }}
            onClick={() => onChange(item.color.toLowerCase())}
          >
            {item.color.toLowerCase() === color && <Check size={13} strokeWidth={3} />}
          </button>
        ))}
      </div>
    </div>
  )
  return (
    <Popover
      role="dialog"
      label={label + ' options'}
      triggerLabel={label}
      triggerClass="color-trigger"
      trigger={<span style={{ backgroundColor: color }} />}
      className="color-picker"
    >
      {() => (
        <>
          <div
            className="color-area"
            style={{ backgroundColor: 'hsl(' + hsv.h + ' 100% 50%)' }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.preventDefault()
              e.currentTarget.setPointerCapture(e.pointerId)
              thumb.current?.focus({ preventScroll: true })
              drag(e)
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e)
            }}
          >
            <span
              ref={thumb}
              role="slider"
              tabIndex={0}
              aria-label="Saturation and brightness"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(hsv.s)}
              aria-valuetext={'Saturation ' + Math.round(hsv.s) + '%, brightness ' + Math.round(hsv.v) + '%'}
              style={{ left: hsv.s + '%', top: 100 - hsv.v + '%', backgroundColor: color }}
              onKeyDown={nudge}
            />
          </div>
          <input
            type="range"
            className="color-hue"
            aria-label="Hue"
            min={0}
            max={359}
            value={Math.min(359, Math.round(hsv.h))}
            onChange={(e) => pick({ ...hsv, h: Number(e.target.value) })}
          />
          <div className="color-values">
            <span className="color-current" style={{ backgroundColor: color, color: legible(color) }}>
              {color.toUpperCase()}
            </span>
            {['Red', 'Green', 'Blue'].map((name, i) => (
              <label key={name}>
                <span aria-hidden="true">{name[0]}</span>
                <input
                  aria-label={name + ' value'}
                  inputMode="numeric"
                  maxLength={3}
                  value={rgb[i]}
                  onChange={(e) => {
                    const amount = Number(e.target.value.replace(/\D/g, ''))
                    onChange(toHex(rgb.map((n, at) => (at === i ? amount : n))))
                  }}
                />
              </label>
            ))}
          </div>
          {swatches('Brand', brandColors)}
          {swatches('Presets', presets)}
        </>
      )}
    </Popover>
  )
}
