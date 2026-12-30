// Rotate the rings as their axes change to form a single ribbon of light.
const rings = Array.from({ length: 32 }, (_, i) => {
  const t = i / 31
  return (
    <ellipse
      key={i}
      className={i % 2 ? 'gate-fine' : undefined}
      rx={210 + 91 * t}
      ry={124 - 43 * t}
      transform={`rotate(${-28 + 24 * t})`}
      opacity={0.2 + 0.47 * (1 - t) ** 2}
    />
  )
})

// The three faces follow public/mark.svg, with light catching the bevels.
function Prism() {
  return (
    <g transform="translate(-40 -60) scale(1.24)" strokeLinejoin="round" strokeWidth=".65">
      <path fill="#4943b2" d="M34 17 62.5 1 65.5 3V71.5L37 55Z" />
      <path fill="url(#orbit-facet)" stroke="#bfc1ff" d="M34 17 62.5 1V69.5L34 53Z" />
      <path fill="#3051cf" d="M.5 40 26 55V58L3.5 71.5 .5 69.5Z" />
      <path fill="url(#orbit-blue)" stroke="#94caff" d="M.5 40 26 55 .5 69.5Z" />
      <path fill="#147eda" d="M3 74.5H60V78L31.5 94.5 3 78Z" />
      <path fill="url(#orbit-ice)" stroke="#b8f9ff" d="M3 74.5 31.5 58 60 74.5 31.5 91Z" />
    </g>
  )
}

function Star({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <g className="gate-star" transform={`translate(${x} ${y}) scale(${size})`}>
      <circle r="8" fill="url(#orbit-shine)" />
      <circle r="1" fill="#f6faff" />
      <path d="M-6 0 0 -.28 6 0 0 .28Z" fill="white" />
    </g>
  )
}

export function BrandOrbit() {
  return (
    <svg className="gate-art" viewBox="-360 -228 720 456" aria-hidden="true">
      <defs>
        <linearGradient id="orbit-light" gradientUnits="userSpaceOnUse" x1="-305" x2="305" y1="0" y2="0">
          <stop stopColor="#506fff" />
          <stop offset=".17" stopColor="#86eaff" />
          <stop offset=".36" stopColor="#508bff" />
          <stop offset=".55" stopColor="#7261ff" />
          <stop offset=".83" stopColor="#d3aeff" />
          <stop offset="1" stopColor="#747fff" />
        </linearGradient>
        <linearGradient id="orbit-facet" x1=".8" y1="0" x2=".15" y2="1">
          <stop stopColor="#eee3ff" />
          <stop offset=".24" stopColor="#a393ff" />
          <stop offset=".75" stopColor="#6a5cfe" />
          <stop offset="1" stopColor="#4535d2" />
        </linearGradient>
        <linearGradient id="orbit-blue" x2=".65" y2="1">
          <stop stopColor="#85cbff" />
          <stop offset=".55" stopColor="#2f74f7" />
          <stop offset="1" stopColor="#4b4dff" />
        </linearGradient>
        <linearGradient id="orbit-ice" x2="1" y2=".15">
          <stop stopColor="#ecffff" />
          <stop offset=".55" stopColor="#4bd1fb" />
          <stop offset="1" stopColor="#568aff" />
        </linearGradient>
        <radialGradient id="orbit-shine">
          <stop stopColor="#fff" />
          <stop offset=".18" stopColor="#c5e5ff" stopOpacity=".84" />
          <stop offset=".55" stopColor="#778aff" stopOpacity=".23" />
          <stop offset="1" stopColor="#6270ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g fill="none" stroke="url(#orbit-light)" strokeWidth=".9">
        <g transform="rotate(-16)">
          <ellipse rx="350" ry="145" opacity=".37" />
          <ellipse rx="328" ry="178" opacity=".18" />
          <ellipse rx="180" ry="98" opacity=".35" />
          <ellipse rx="143" ry="81" opacity=".25" />
        </g>
        {rings}
      </g>
      <Prism />
      <g transform="rotate(-16)">
        <Star x={-280} y={-87} size={3.6} />
        <Star x={210} y={116} size={4} />
        <Star x={144} y={-58.8} size={2.4} />
        <Star x={-108} y={78.4} size={3} />
        <Star x={0} y={-178} size={1.7} />
        <Star x={-280} y={92.7} size={1.8} />
      </g>
    </svg>
  )
}
