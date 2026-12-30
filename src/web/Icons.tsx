import {
  forwardRef,
  type ForwardRefExoticComponent,
  type ReactNode,
  type RefAttributes,
  type SVGAttributes,
} from 'react'

/*
 * Daoco's own icon family, drawn on a 24 grid.
 *
 * Each icon has up to three layers, all in currentColor:
 *   line   the outline, round caps and joins
 *   tone   one translucent facet, echoing the planes of the Daoco mark
 *   solid  small full-strength details such as dots
 *
 * Set --icon-tone (0 to 1) on any ancestor to change the facet strength, e.g. on a dark surface.
 */

export interface IconProps extends SVGAttributes<SVGSVGElement> {
  size?: string | number
  /** Keeps the stroke at strokeWidth pixels whatever the size. */
  absoluteStrokeWidth?: boolean
}
export type DaocoIcon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>

type Drawing = { line?: string; tone?: string; solid?: string }

const facet = { fillOpacity: 'var(--icon-tone, 0.2)' }

export function icon(name: string, { line, tone, solid }: Drawing): DaocoIcon {
  const slug = name.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase()
  const Icon = forwardRef<SVGSVGElement, IconProps>(function Icon(
    {
      size = 24,
      color = 'currentColor',
      strokeWidth = 1.75,
      absoluteStrokeWidth,
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const named: ReactNode = rest['aria-label'] || rest['aria-labelledby'] || children
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        color={color === 'currentColor' ? undefined : color}
        stroke="currentColor"
        strokeWidth={absoluteStrokeWidth ? (Number(strokeWidth) * 24) / Number(size) : strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
        className={['dc-icon', 'dc-icon-' + slug, className].filter(Boolean).join(' ')}
        {...(named ? { role: 'img' } : { 'aria-hidden': true })}
        {...rest}
      >
        {children}
        {tone && <path d={tone} fill="currentColor" fillRule="evenodd" stroke="none" style={facet} />}
        {line && <path d={line} />}
        {solid && <path d={solid} fill="currentColor" stroke="none" />}
      </svg>
    )
  })
  Icon.displayName = name
  return Icon
}

/** Circle. */
export const o = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`
/** Rounded box. */
export const box = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
  `h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`
/** A closed shape that is both outlined and toned. */
const both = (shape: string, detail = '', solid?: string): Drawing => ({
  line: shape + detail,
  tone: shape,
  solid,
})

const disc = o(12, 12, 9)

// Navigation
const houseBody =
  'M4 10.6a2 2 0 0 1 .8-1.6l6-4.5a2 2 0 0 1 2.4 0l6 4.5a2 2 0 0 1 .8 1.6v6.9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z'
const door = 'M9.5 20.5V16a2.5 2.5 0 0 1 5 0v4.5'
export const House = icon('House', { line: houseBody + door, tone: houseBody + door + 'z' })
export const BookOpen = icon('BookOpen', {
  line: 'M12 7.2 4.9 4.9A1.5 1.5 0 0 0 3 6.3v10.3A1.5 1.5 0 0 0 4 18l8 2.6 8-2.6a1.5 1.5 0 0 0 1-1.4V6.3a1.5 1.5 0 0 0-1.9-1.4zv13.4',
  tone: 'M12 7.2l7.1-2.3A1.5 1.5 0 0 1 21 6.3v10.3a1.5 1.5 0 0 1-1 1.4l-8 2.6z',
})
export const NotebookTabs = icon('NotebookTabs', {
  line:
    box(3.5, 3, 14, 18, 3) +
    'M8 3v18M17.5 6.2H19A1.5 1.5 0 0 1 20.5 7.7v1.1a1.5 1.5 0 0 1-1.5 1.5h-1.5M17.5 13.7H19a1.5 1.5 0 0 1 1.5 1.5v1.1a1.5 1.5 0 0 1-1.5 1.5h-1.5',
  tone: 'M8 3h6.5a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H8z',
})
export const CheckSquare = icon('CheckSquare', both(box(3.5, 3.5, 17, 17, 4.5), 'M8 12.3l2.8 2.8 5.4-5.8'))
export const CalendarDays = icon('CalendarDays', {
  line: box(3.5, 5, 17, 16, 3.5) + 'M3.5 10h17M8 3v4M16 3v4',
  tone: 'M3.5 10V8.5A3.5 3.5 0 0 1 7 5h10a3.5 3.5 0 0 1 3.5 3.5V10z',
  solid: o(8, 13.5, 1) + o(12, 13.5, 1) + o(16, 13.5, 1) + o(8, 17.5, 1) + o(12, 17.5, 1),
})
export const Activity = icon('Activity', {
  line: 'M3 12.5h3.6l3-7.5 4.8 14 3-6.5H21',
  tone: 'M6.6 12.5l3-7.5 2.57 7.5zM12.17 12.5 14.4 19l3-6.5z',
})
export const Filter = icon('Filter', { line: 'M3.5 5.5h17M6.8 12h10.4M10 18.5h4' })
export const Sort = icon('Sort', { line: 'M6 4v16m-3.5-3.5L6 20l3.5-3.5M12 5h9m-9 6h6m-6 6h3' })
export const Layers = icon('Layers', {
  line: 'M12 3.5 20.5 8 12 12.5 3.5 8zM3.5 12.2l8.5 4.5 8.5-4.5M3.5 16.2l8.5 4.5 8.5-4.5',
  tone: 'M12 3.5 20.5 8 12 12.5 3.5 8z',
})
export const Bot = icon(
  'Bot',
  both(
    box(5, 8, 14, 12, 4),
    'M12 8V5M2.4 12.8v2.6M21.6 12.8v2.6',
    o(12, 4, 1.7) + o(9.2, 14, 1.35) + o(14.8, 14, 1.35),
  ),
)
const torso = 'M3 19.5c0-3.4 2.7-5.7 6-5.7s6 2.3 6 5.7'
export const Users = icon('Users', {
  line: o(9, 7.8, 3.5) + torso + 'M15.6 4.6a3.4 3.4 0 0 1 0 6.4M17.7 14.2c2 .8 3.3 2.7 3.3 5.3',
  tone: o(9, 7.8, 3.5) + torso + 'z',
})
const shoulders = 'M4.5 20c0-4 3.3-6.4 7.5-6.4s7.5 2.4 7.5 6.4'
export const User = icon('User', { line: o(12, 7.5, 4) + shoulders, tone: o(12, 7.5, 4) + shoulders + 'z' })
export const UserRound = icon('UserRound', both(disc, o(12, 9.8, 3.1) + 'M6.1 18.6a6.4 6.4 0 0 1 11.8 0'))
const nut =
  'M10.5 3.1a3 3 0 0 1 3 0l5.5 3.2a3 3 0 0 1 1.5 2.6v6.2a3 3 0 0 1-1.5 2.6l-5.5 3.2a3 3 0 0 1-3 0L5 17.7a3 3 0 0 1-1.5-2.6V8.9A3 3 0 0 1 5 6.3z'
const bore = o(12, 12, 3.4)
export const Settings2 = icon('Settings2', { line: nut + bore, tone: nut + bore })
export const Search = icon('Search', both(o(10.5, 10.5, 6.5), 'M15.4 15.4 20 20'))
const rail = 'M9 4H6.5A3.5 3.5 0 0 0 3 7.5v9A3.5 3.5 0 0 0 6.5 20H9z'
export const PanelLeftClose = icon('PanelLeftClose', {
  line: box(3, 4, 18, 16, 3.5) + 'M9 4v16M16.5 9l-3 3 3 3',
  tone: rail,
})
export const PanelLeftOpen = icon('PanelLeftOpen', {
  line: box(3, 4, 18, 16, 3.5) + 'M9 4v16M13.5 9l3 3-3 3',
  tone: rail,
})
export const Menu = icon('Menu', { line: 'M4 7h16M4 12h16M4 17h10' })
export const LogOut = icon('LogOut', {
  line: 'M10 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h3M10 12h10M16 8l4 4-4 4',
  tone: 'M10 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h3z',
})

// Brand sections and the knowledge graph
export const Fingerprint = icon('Fingerprint', {
  line: 'M4.8 15.2V11a7.2 7.2 0 0 1 14.4 0v4.2M8.4 18.6V11a3.6 3.6 0 0 1 7.2 0v4.2c0 1.6-.3 3-.9 4.4M12 11v4.4c0 1.9-.4 3.5-1.2 5.1',
  tone: 'M4.8 15.2V11a7.2 7.2 0 0 1 14.4 0v4.2h-3.6V11a3.6 3.6 0 0 0-7.2 0v4.2z',
})
export const ListChecks = icon('ListChecks', {
  line: 'M3.8 7.2l2 2 3.7-4M3.8 16.7l2 2 3.7-4M13.5 7.2h7M13.5 16.7h7',
  tone: box(2.2, 3.2, 8.8, 8, 2.5) + box(2.2, 12.7, 8.8, 8, 2.5),
})
export const Target = icon('Target', { line: disc, tone: o(12, 12, 5.6), solid: o(12, 12, 2.1) })
const leaning = 'M14.9 8.3l3.4-.9 3 11.3-3.4.9z'
export const LibraryBig = icon('LibraryBig', {
  line: box(3, 4, 5.3, 16, 1.5) + box(8.3, 7, 5, 13, 1.5) + leaning,
  tone: box(3, 4, 5.3, 16, 1.5) + leaning,
})
const bulb = 'M9 17c0-1.8-.8-2.8-1.8-4a6.3 6.3 0 1 1 9.6 0c-1 1.2-1.8 2.2-1.8 4z'
export const Lightbulb = icon('Lightbulb', both(bulb, 'M10 20.7h4M12 17v-4.6'))
export const Hash = icon('Hash', {
  line: 'M9.5 4.5l-2 15M16.5 4.5l-2 15M4.8 9h15.2M4 15h15.2',
  tone: 'M8.9 9h7l-.8 6h-7z',
})
const sheet = 'M13.2 3H7a2.5 2.5 0 0 0-2.5 2.5v13A2.5 2.5 0 0 0 7 21h10a2.5 2.5 0 0 0 2.5-2.5V9.3z'
export const FileText = icon('FileText', both(sheet, 'M13.2 3v4.3a2 2 0 0 0 2 2h4.3M8.5 13.2h7M8.5 16.9h4.2'))
export const Link2 = icon('Link2', {
  line: box(2.5, 7.8, 11.8, 8.4, 4.2) + box(9.7, 7.8, 11.8, 8.4, 4.2),
  tone: box(9.7, 7.8, 11.8, 8.4, 4.2),
})
const graphNodes = o(11.3, 12.4, 3.3) + o(5, 5, 2.2) + o(19, 6.4, 2.2) + o(17, 19.4, 2.2)
export const Network = icon('Network', both(graphNodes, 'M6.4 6.7l2.8 3.2M13.9 10.4l3.3-2.6M13.3 15l2.3 2.7'))
export const Palette = icon(
  'Palette',
  both(
    'M12 3.2a8.8 8.8 0 1 0 0 17.6c1.5 0 2.2-1 2.2-2 0-1.4-.9-1.7-.9-2.9 0-1 .8-1.7 1.9-1.7h2.3c2 0 3.3-1.3 3.3-3.2 0-4.5-3.9-7.8-8.8-7.8z',
    '',
    o(7.6, 12.6, 1.35) + o(9.4, 8, 1.35) + o(14.6, 7.6, 1.35),
  ),
)
const corners =
  'M4 8.5V7a3 3 0 0 1 3-3h1.5M15.5 4H17a3 3 0 0 1 3 3v1.5M20 15.5V17a3 3 0 0 1-3 3h-1.5M8.5 20H7a3 3 0 0 1-3-3v-1.5'
export const Scan = icon('Scan', { line: corners, tone: box(7.8, 7.8, 8.4, 8.4, 2.4) })
export const ScanText = icon('ScanText', {
  line: corners + 'M8 10h8M8 14h4.5',
  tone: box(4, 4, 16, 16, 3),
})
export const Expand = icon('Expand', {
  line: 'M13.8 4.5h5.7v5.7M10.2 19.5H4.5v-5.7M19.5 4.5l-6 6M4.5 19.5l6-6',
  tone: 'M13.8 4.5h5.7v5.7zM10.2 19.5H4.5v-5.7z',
})
export const Minimize = icon('Minimize', {
  line: 'M13.8 4.5v5.7h5.7M10.2 19.5v-5.7H4.5M13.8 10.2l5.7-5.7M10.2 13.8l-5.7 5.7',
  tone: 'M13.8 4.5v5.7h5.7zM10.2 19.5v-5.7H4.5z',
})
export const Lock = icon(
  'Lock',
  both(box(4.5, 10.5, 15, 10, 3), 'M8 10.5V7.4a4 4 0 0 1 8 0v3.1', o(12, 15.5, 1.6)),
)
export const FolderOpen = icon('FolderOpen', {
  line: 'M3.6 17.5V7a2.5 2.5 0 0 1 2.5-2.5h3a2.5 2.5 0 0 1 2 1l1 1.3h5.2A2.5 2.5 0 0 1 19.8 9.3v.7M3.6 17.5l2-5.9A2.3 2.3 0 0 1 7.8 10h12.4a1.5 1.5 0 0 1 1.4 2l-2 6a2.3 2.3 0 0 1-2.2 1.5H5.5a2 2 0 0 1-1.9-2z',
  tone: 'M3.6 17.5l2-5.9A2.3 2.3 0 0 1 7.8 10h12.4a1.5 1.5 0 0 1 1.4 2l-2 6a2.3 2.3 0 0 1-2.2 1.5H5.5a2 2 0 0 1-1.9-2z',
})

// Arrows and basic controls
export const ArrowRight = icon('ArrowRight', {
  line: 'M4.5 12h15M13.5 6l6 6-6 6',
  tone: 'M13.5 6l6 6-6 6z',
})
export const ArrowLeft = icon('ArrowLeft', {
  line: 'M19.5 12h-15M10.5 6l-6 6 6 6',
  tone: 'M10.5 6l-6 6 6 6z',
})
export const ArrowUpRight = icon('ArrowUpRight', {
  line: 'M6.5 17.5l11-11M8.8 6.5h8.7v8.7',
  tone: 'M8.8 6.5h8.7v8.7z',
})
export const ChevronDown = icon('ChevronDown', { line: 'M5.8 9l6.2 6.2L18.2 9' })
export const ChevronLeft = icon('ChevronLeft', { line: 'M15 5.8 8.8 12l6.2 6.2' })
export const ChevronRight = icon('ChevronRight', { line: 'M9 5.8l6.2 6.2L9 18.2' })
export const ChevronsUpDown = icon('ChevronsUpDown', {
  line: 'M7.5 9.3 12 4.8l4.5 4.5M7.5 14.7l4.5 4.5 4.5-4.5',
  tone: 'M7.5 9.3 12 4.8l4.5 4.5zM7.5 14.7l4.5 4.5 4.5-4.5z',
})
export const Check = icon('Check', { line: 'M4.8 12.8l4.7 4.7L19.3 7' })
export const Plus = icon('Plus', { line: 'M12 4.8v14.4M4.8 12h14.4' })
export const Minus = icon('Minus', { line: 'M4.8 12h14.4' })
export const X = icon('X', { line: 'M6.3 6.3l11.4 11.4M17.7 6.3 6.3 17.7' })

// Actions
export const Copy = icon('Copy', {
  line: box(8.5, 8.5, 12, 12, 3.5) + 'M5.2 15.4a2 2 0 0 1-1.7-2V6.5a3 3 0 0 1 3-3h6.9a2 2 0 0 1 2 1.7',
  tone: box(8.5, 8.5, 12, 12, 3.5),
})
const tray = 'M4 16v1.5a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V16'
export const Download = icon('Download', {
  line: 'M12 3.8V15M7.3 10.3 12 15l4.7-4.7' + tray,
  tone: 'M7.3 10.3 12 15l4.7-4.7z',
})
export const Paperclip = icon('Paperclip', {
  line: 'M20.7 11.2 12 19.9a5.8 5.8 0 0 1-8.2-8.2l9-9a4 4 0 0 1 5.7 5.7l-9 9a2.2 2.2 0 1 1-3.1-3.1l8.3-8.3',
})
export const Upload = icon('Upload', {
  line: 'M12 15.2V4M7.3 8.7 12 4l4.7 4.7' + tray,
  tone: 'M7.3 8.7 12 4l4.7 4.7z',
})
export const ExternalLink = icon('ExternalLink', {
  line: 'M10 5H7a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3v-3M14.5 4H20v5.5M20 4l-8 8',
  tone: box(4, 5, 15, 15, 3),
})
const pencil = 'M15.2 5.2a2.55 2.55 0 0 1 3.6 3.6L8.6 19 4 20l1-4.6z'
export const Pencil = icon('Pencil', both(pencil, 'M13 7.4l3.6 3.6'))
export const Send = icon('Send', {
  line: 'M20.6 3.4 3.9 9.2a.9.9 0 0 0 0 1.7l6.5 2.7 2.7 6.5a.9.9 0 0 0 1.7 0zL10.4 13.6',
  tone: 'M20.6 3.4 10.4 13.6l2.7 6.5a.9.9 0 0 0 1.7 0z',
})
export const RotateCcw = icon('RotateCcw', {
  line: 'M4.1 8.5A8.6 8.6 0 1 1 5 17M4.1 3.8v4.7h4.7',
  tone: o(12, 12, 4.6),
})
export const History = icon('History', {
  line: 'M4.1 8.5a8.6 8.6 0 1 1-.7 4.1M4.1 3.8v4.7h4.7M12 7.6v4.8l3.2 1.9',
  tone: o(12, 12, 8.6),
})
const lids = 'M2.8 12C5 7.9 8.3 5.8 12 5.8s7 2.1 9.2 6.2c-2.2 4.1-5.5 6.2-9.2 6.2S5 16.1 2.8 12z'
export const Eye = icon('Eye', { line: lids + o(12, 12, 2.9), tone: lids + o(12, 12, 2.9) })
export const EyeOff = icon('EyeOff', {
  line: 'M3.2 9.5c2.2 3.4 5.2 5.1 8.8 5.1s6.6-1.7 8.8-5.1M12 14.6V18M6.8 13.3l-1.7 2.8M17.2 13.3l1.7 2.8',
  tone: 'M3.2 9.5c2.2 3.4 5.2 5.1 8.8 5.1s6.6-1.7 8.8-5.1z',
})

// Status
export const CircleCheck = icon('CircleCheck', both(disc, 'M8 12.4l2.8 2.8 5.3-5.9'))
export const Info = icon('Info', both(disc, 'M12 11.4v5', o(12, 7.7, 1.2)))
export const CircleDashed = icon('CircleDashed', {
  line: 'M9.67 3.31a9 9 0 0 1 4.66 0M18.36 5.64a9 9 0 0 1 2.33 4.03M20.69 14.33a9 9 0 0 1-2.33 4.03M14.33 20.69a9 9 0 0 1-4.66 0M5.64 18.36a9 9 0 0 1-2.33-4.03M3.31 9.67a9 9 0 0 1 2.33-4.03',
  tone: o(12, 12, 5),
})
export const CircleSlash = icon('CircleSlash', both(disc, 'M5.64 18.36 18.36 5.64'))
export const Clock3 = icon('Clock3', {
  line: disc + 'M12 7v5h4.2',
  tone: 'M12 3a9 9 0 0 1 9 9h-9z',
})
export const LoaderCircle = icon('LoaderCircle', {
  line: 'M20.5 12A8.5 8.5 0 0 0 12 3.5',
  tone: o(12, 12, 9.375) + o(12, 12, 7.625),
})
const shieldRight = 'M12 3l7 2.6A1.5 1.5 0 0 1 20 7v4.5c0 4.5-3 7.7-8 9.5'
export const ShieldCheck = icon('ShieldCheck', {
  line: shieldRight + 'c-5-1.8-8-5-8-9.5V7a1.5 1.5 0 0 1 1-1.4zM8.4 11.9l2.5 2.5 4.7-5.1',
  tone: shieldRight + 'z',
})
export const TriangleAlert = icon(
  'TriangleAlert',
  both(
    'M10.2 4.6a2.1 2.1 0 0 1 3.6 0l7 12.2A2.1 2.1 0 0 1 19 20H5a2.1 2.1 0 0 1-1.8-3.2z',
    'M12 9.2v4',
    o(12, 16.6, 1.15),
  ),
)
export const Zap = icon('Zap', both('M13.2 3 5 13.2h5.8L9.8 21 19 10.2h-6.1z'))

// Objects
const basin = 'M3.5 13.5h4.7L9.5 16h5l1.3-2.5h4.7v3a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3z'
export const Inbox = icon('Inbox', {
  line: basin + 'M3.5 13.5l2.3-7.1a2.6 2.6 0 0 1 2.5-1.9h7.4a2.6 2.6 0 0 1 2.5 1.9l2.3 7.1',
  tone: basin,
})
export const Mail = icon('Mail', both(box(3, 5, 18, 14, 3.5), 'M4 7.3l6.3 4.9a2.8 2.8 0 0 0 3.4 0L20 7.3'))
export const MessageSquare = icon(
  'MessageSquare',
  both(
    'M7 4.5h10A3.5 3.5 0 0 1 20.5 8v6a3.5 3.5 0 0 1-3.5 3.5h-4.5L8 21v-3.5H7A3.5 3.5 0 0 1 3.5 14V8A3.5 3.5 0 0 1 7 4.5z',
    'M8 9.3h8M8 12.9h4.5',
  ),
)
export const Database = icon('Database', {
  line: 'M4.5 6c0-1.7 3.4-3 7.5-3s7.5 1.3 7.5 3-3.4 3-7.5 3-7.5-1.3-7.5-3v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3',
  tone: 'M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v6c0 1.7-3.4 3-7.5 3s-7.5-1.3-7.5-3z',
})
export const ImageOff = icon('ImageOff', {
  line: 'M8.5 4H17a3.5 3.5 0 0 1 3.5 3.5v8.3M17 20H7a3.5 3.5 0 0 1-3.5-3.5v-9c0-.9.3-1.7.9-2.3M3.8 17l5.4-5.2M3 3l18 18',
  tone: 'M3.8 17l5.4-5.2L17 20H7a3.5 3.5 0 0 1-3.2-3z',
  solid: o(15.4, 8.7, 1.5),
})
export const RectangleHorizontal = icon('RectangleHorizontal', both(box(2.5, 6, 19, 12, 3)))
export const RectangleVertical = icon('RectangleVertical', both(box(6, 2.5, 12, 19, 3)))
export const Square = icon('Square', both(box(4, 4, 16, 16, 3)))

// Video
const camera = box(2.5, 6, 13, 12, 3.5)
export const VideoOff = icon('VideoOff', {
  line: 'M3.5 3.5l17 17M8.8 6H12a3.5 3.5 0 0 1 3.5 3.5v1.3l4.3-2.7a1.1 1.1 0 0 1 1.7.95v5.9a1.1 1.1 0 0 1-1.7.95l-2.2-1.4M14.2 17.2A3.5 3.5 0 0 1 12 18H6a3.5 3.5 0 0 1-3.5-3.5v-5A3.5 3.5 0 0 1 4.6 6.3',
  tone: camera,
})
export const Video = icon('Video', {
  line: camera + 'M15.5 10.8l4.3-2.7a1.1 1.1 0 0 1 1.7.95v5.9a1.1 1.1 0 0 1-1.7.95l-4.3-2.7',
  tone: camera,
  solid: o(6.8, 10.2, 1.3),
})
export const Play = icon(
  'Play',
  both('M7 5.9a1.8 1.8 0 0 1 2.75-1.52l9.6 6.1a1.8 1.8 0 0 1 0 3.04l-9.6 6.1A1.8 1.8 0 0 1 7 18.1z'),
)
export const CirclePlay = icon(
  'CirclePlay',
  both(disc, '', 'M9.6 8.9a1 1 0 0 1 1.54-.84l4.8 3.1a1 1 0 0 1 0 1.68l-4.8 3.1a1 1 0 0 1-1.54-.84z'),
)
export const Film = icon('Film', {
  line: box(3.5, 3.5, 17, 17, 3.5) + 'M8 3.5v17M16 3.5v17M3.5 9.2H8M3.5 14.8H8M16 9.2h4.5M16 14.8h4.5',
  tone: 'M8 3.5h8v17H8z',
})
const slate = 'M3 10h18v7.5a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z'
export const Clapperboard = icon(
  'Clapperboard',
  both(
    slate,
    'M3 10l-.6-2.5A1.6 1.6 0 0 1 3.6 5.6l13-3.1a1.6 1.6 0 0 1 1.9 1.2l.6 2.4zM7.8 4.6l2.6 3.6M12.8 3.4 15.4 7',
    'M10.2 13.3a.7.7 0 0 1 1.07-.6l3.2 1.95a.7.7 0 0 1 0 1.2l-3.2 1.95a.7.7 0 0 1-1.07-.6z',
  ),
)

// Text editing
export const Bold = icon('Bold', {
  line: 'M7 5h5.8a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  tone: 'M7 12h7a3.5 3.5 0 0 1 0 7H7z',
})
export const Italic = icon('Italic', { line: 'M10.2 5H17M7 19h6.8M13.7 5l-3.4 14' })
export const Heading2 = icon('Heading2', {
  line: 'M4 6v12M12 6v12M4 12h8M16 12.4a2.3 2.3 0 1 1 4 1.6l-4 4h4.7',
  tone: 'M4 12h8v6H4z',
})
export const Type = icon('Type', {
  line: 'M5 8.2V5.5h14v2.7M12 5.5v13M9 18.5h6',
  tone: 'M5 5.5h14v2.7H5z',
})
export const Code = icon('Code', {
  line: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.4 5.5l-2.8 13',
  tone: 'M8 7l-5 5 5 5zM16 7l5 5-5 5z',
})
export const List = icon('List', {
  line: 'M10 6.5h10M10 12h10M10 17.5h6.5',
  solid: o(5, 6.5, 1.6) + o(5, 12, 1.6) + o(5, 17.5, 1.6),
})
export const ListOrdered = icon('ListOrdered', {
  line: 'M11.5 6.5H20M11.5 12H20M11.5 17.5h5M4.2 5.6 6 4.4v5.2M4 15.3a1.7 1.7 0 1 1 2.9 1.2L4 19.6h3.4',
})
export const TextQuote = icon('TextQuote', {
  line: 'M4.5 5v14M9.5 8H18M9.5 12H18M9.5 16h5',
  tone: 'M4.5 4.5H18a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H4.5z',
})

export const Images = icon('Images', {
  line:
    box(6, 3, 15.5, 14, 3.5) +
    'M6.5 14l4-4a1.5 1.5 0 0 1 2 0l3.5 3 2-2 3.5 3M2.5 8v9.5A3.5 3.5 0 0 0 6 21h10',
  tone: 'M6.5 14l5-4.6 4.5 3.6 2-2 3.5 3Q21 17 18 17H9.5Q6.5 17 6.5 14',
  solid: o(16.7, 7.2, 1.5),
})
export const Trash2 = icon('Trash2', {
  line: 'M3 6.5h18M9 6V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v2M5 6.5l1.1 12A3 3 0 0 0 9 21.3h6a3 3 0 0 0 2.9-2.8l1.1-12M10 10.5l.3 6.5m3.7-6.5-.3 6.5',
  tone: 'M5 6.5h14l-1 11.7q-.2 3-3 3H9q-2.8 0-3-3z',
})

export const CreditCard = icon('CreditCard', both(box(2.5, 5, 19, 14, 3), 'M3 9.5h18M6 15h3'))
