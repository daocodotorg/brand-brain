import { RectangleHorizontal, RectangleVertical, Square } from './Icons'
import { brandPalette } from '../domain/identity'
import type { Identity } from './visual'

export const videoFormats = [
  {
    name: 'Vertical short',
    ratio: '9:16',
    icon: RectangleVertical,
    size: '1080 × 1920',
    fps: 30,
    duration: '20–30 seconds',
    summary: 'Edit a vertical video around one tip or product benefit for a mobile audience.',
    hook: 'Show the result in the first two seconds. Put the promise in one short line on screen.',
    pacing: 'Cut every 1–3 seconds as each step lands. Hold the payoff and next action for two seconds.',
    cuts: 'Cut on movement. Use close-up B-roll to show each action. Reserve one punch-in for the reveal.',
    framing:
      'Keep faces and key details near center. Leave the right edge and bottom fifth clear for player controls.',
  },
  {
    name: 'Widescreen',
    ratio: '16:9',
    icon: RectangleHorizontal,
    size: '1920 × 1080',
    fps: 24,
    duration: '2–3 minutes',
    summary: 'Edit a widescreen walkthrough or interview that explains a process from start to finish.',
    hook: 'Open on a five-second excerpt that shows what the viewer will learn. Follow it with the title.',
    pacing:
      'Build from the question to a demonstration and recap. Hold each shot for 5–8 seconds, longer for detailed steps.',
    cuts: 'Lead into the next shot with its audio. Cover trims with relevant B-roll. Use a short dissolve only to signal elapsed time.',
    framing:
      'Frame the speaker on a third with room to look into the shot. Keep labels inside the central 80% of the frame.',
  },
  {
    name: 'Square feed',
    ratio: '1:1',
    icon: Square,
    size: '1080 × 1080',
    fps: 30,
    duration: '15 seconds',
    summary: 'Edit a square feed post that makes one benefit clear even with sound off.',
    hook: 'Pair a bold first frame with a short question the viewer can read in two seconds.',
    pacing: 'Spend three seconds on the problem, nine on the solution and three on the end card.',
    cuts: 'Match the subject position across cuts. Use detail B-roll for proof. Cut straight to a still end card.',
    framing:
      'Center the subject and keep the outer 10% clear of text. Give each headline space above the product.',
  },
] as const

export type VideoFormat = (typeof videoFormats)[number]

// Name every extra color that fits, and point to the full palette if a long list would crowd the guide.
function supportingColors(identity: Identity) {
  const extras = brandPalette(identity).slice(3)
  if (!extras.length) return ''
  const listed: string[] = []
  let length = 0
  for (const { name, color } of extras) {
    const label = name + ' ' + color
    length += label.length + 2
    if (length > 2500) break
    listed.push(label)
  }
  const rest = extras.length - listed.length
  return (
    ' Supporting colors: ' +
    listed.join(', ') +
    (rest ? `, plus ${rest} more in the brand identity` : '') +
    '.'
  )
}

// Capture the design choices in the skill itself so older versions and downloads stay reproducible.
export function videoStyle(format: VideoFormat, identity?: Identity) {
  const type = identity
    ? `Set titles in ${identity.font} and captions in ${identity.bodyFont || identity.font}.`
    : 'Use a clear sans serif with bold titles and medium-weight captions.'
  const palette = identity
    ? `Use ${identity.colors[0]} for ink, ${identity.colors[1]} for backgrounds and ${identity.colors[2]} for accents.` +
      supportingColors(identity)
    : 'Use white lettering on a near-black backing with one accent color for emphasis.'
  return {
    kind: 'skill' as const,
    title: `Video style · ${format.name}`,
    summary: format.summary,
    body: `## Delivery
- **Frame** — ${format.ratio} · ${format.size} px · ${format.duration}
- **Timebase** — ${format.fps} fps for the timeline and export. Confirm source frame rates before cutting.
- **Files** — H.264 MP4 with captions, a clean master, an SRT file and a link to the editable project.

## Hook and pacing
${format.hook}
${format.pacing}

## Cuts, B-roll and transitions
${format.cuts}

## Framing and safe zones
${format.framing} Check the crop in the destination player.

## Captions and type
${type} Use sentence case and up to two lines per cue. Break at natural pauses and sync to speech.

## Palette
${palette} Check text contrast against the brightest and darkest shots.

## Audio
Keep dialogue clear and consistent. Lower the music under speech and use natural sound to connect cuts. Check the mix on a phone speaker.

## References
- **Editing reference** — Add the approved clip or link, timecode and the cut or rhythm to match.
- **Brand assets** — List the approved source footage, logo and audio files for this edit.

## Review checklist
- [ ] Verify names, claims, credits and permission to use each asset.
- [ ] Watch once muted for caption timing, readability and safe zones.
- [ ] Check the final export for sync, clipping, frame size and runtime.
- [ ] Send the review link and version number to the approver.`,
  }
}

export function VideoFormatPicker({
  selected,
  choose,
  disabled,
}: {
  selected: VideoFormat
  choose: (format: VideoFormat) => void
  disabled: boolean
}) {
  return (
    <div className="playbook-formats" role="group" aria-label="Video format">
      {videoFormats.map((format) => (
        <button
          key={format.ratio}
          type="button"
          aria-pressed={selected === format}
          disabled={disabled}
          onClick={() => {
            if (format !== selected) choose(format)
          }}
        >
          <format.icon size={19} aria-hidden="true" />
          <span>{format.name}</span>
          <small>{format.ratio}</small>
        </button>
      ))}
    </div>
  )
}
