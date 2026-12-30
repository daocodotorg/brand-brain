import { useId, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Bold, Code, Heading2, Italic, Link2, List, ListOrdered, TextQuote } from './Icons'
import { RecordPreview } from './RecordPreview'
import './markdown-editor.css'

// Replace from..to with text, then select start..end.
export type Change = { from: number; to: number; text: string; start: number; end: number }
type Format = 'heading' | 'bold' | 'italic' | 'code' | 'link' | 'bullets' | 'numbers' | 'quote'

const linePattern = /^((?: {0,3}> ?)*)(\s*)([-*+] \[[ xX]\] |[-*+] |\d{1,9}[.)] |#{1,6} )?(.*)$/s

function parseLine(line: string) {
  const [, quote = '', indent = '', marker = '', rest = ''] = line.match(linePattern)!
  return { quote, indent, marker, rest }
}

/** Whether a run of marker characters contains this mark: *** is both bold and italic. */
function contains(run: number, mark: string) {
  return mark === '**' ? run >= 2 : mark === '*' ? run % 2 === 1 : run > 0
}

function runs(text: string, char: string) {
  let head = 0
  let tail = 0
  while (text[head] === char) head++
  while (text[text.length - 1 - tail] === char) tail++
  return { head, tail }
}

function toggleInline(value: string, start: number, end: number, mark: string): Change {
  const char = mark[0]!
  const size = mark.length
  const selected = value.slice(start, end)
  const wrapped = (text: string) => {
    const { head, tail } = runs(text, char)
    return head + tail < text.length && contains(Math.min(head, tail), mark)
  }

  // Emphasis cannot span blocks, so format each selected line on its own.
  if (selected.trim().includes('\n')) {
    const lines = selected.split('\n').map((line) => {
      const { quote, indent, marker, rest } = parseLine(line)
      const text = rest.trimEnd()
      return { before: quote + indent + marker, text, after: rest.slice(text.length) }
    })
    const remove = lines.every((line) => !line.text || wrapped(line.text))
    const text = lines
      .map((line) => {
        let content = line.text
        if (content && remove) content = content.slice(size, -size)
        else if (content && !wrapped(content)) content = mark + content + mark
        return line.before + content + line.after
      })
      .join('\n')
    return { from: start, to: end, text, start, end: start + text.length }
  }

  let from = start
  let to = end
  if (selected.trim()) {
    from += selected.length - selected.trimStart().length
    to -= selected.length - selected.trimEnd().length
    const { head, tail } = runs(value.slice(from, to), char)
    const inner = Math.min(head, tail)
    if (head + tail < to - from) {
      from += inner
      to -= inner
    }
  } else {
    from = to = end
    const word = /[\p{L}\p{N}_'’]/u
    while (from > 0 && word.test(value[from - 1]!)) from--
    while (to < value.length && word.test(value[to]!)) to++
    // At the end of formatted text, step out of it so typing continues normally.
    if (to === end && from < end) {
      const line = value.slice(value.lastIndexOf('\n', end - 1) + 1, end)
      const { head } = runs(value.slice(end), char)
      if (contains(head, mark) && line.split(mark).length % 2 === 0) {
        return { from: end, to: end, text: '', start: end + size, end: end + size }
      }
    }
  }
  const caret = start === end ? start - from : undefined
  const text = value.slice(from, to)
  const before = runs(value.slice(0, from), char).tail
  const after = runs(value.slice(to), char).head
  const remove = contains(Math.min(before, after), mark)
  const at = remove ? from - size : from + size
  return {
    from: remove ? from - size : from,
    to: remove ? to + size : to,
    text: remove ? text : mark + text + mark,
    start: at + (caret ?? 0),
    end: at + (caret ?? text.length),
  }
}

function toggleBlock(
  value: string,
  start: number,
  end: number,
  kind: 'heading' | 'bullets' | 'numbers' | 'quote',
): Change {
  const from = start ? value.lastIndexOf('\n', start - 1) + 1 : 0
  // A selection ending at the start of a line does not include that line.
  const last = end > start && value[end - 1] === '\n' ? end - 1 : end
  const next = value.indexOf('\n', last)
  const to = next < 0 ? value.length : next
  const lines = value.slice(from, to).split('\n')
  const matches = { heading: /^#/, bullets: /^[-*+]/, numbers: /^\d/ }
  const has = (line: string) =>
    kind === 'quote' ? /^ {0,3}>/.test(line) : matches[kind].test(parseLine(line).marker)
  const content = lines.filter((line) => line.trim())
  const remove = content.length > 0 && content.every(has)
  const counts = new Map<string, number>()
  const text = lines
    .map((line) => {
      if (kind === 'quote') return remove ? line.replace(/^ {0,3}> ?/, '') : line ? '> ' + line : '>'
      if (!line.trim() && lines.length > 1) return line
      const { quote, indent, rest } = parseLine(line)
      if (remove) return quote + indent + rest
      if (kind === 'heading') return quote + '## ' + rest
      const count = (counts.get(indent) ?? 0) + 1
      counts.set(indent, count)
      return quote + indent + (kind === 'bullets' ? '- ' : count + '. ') + rest
    })
    .join('\n')
  if (lines.length > 1) return { from, to, text, start: from, end: from + text.length }
  // An empty quoted line still needs its space for typing.
  const result = text === '>' ? '> ' : text
  const shift = (at: number) =>
    Math.min(from + result.length, Math.max(from, at + result.length - (to - from)))
  return { from, to, text: result, start: shift(start), end: shift(last) }
}

function insertLink(value: string, start: number, end: number): Change {
  const selected = value.slice(start, end)
  const text = selected.trim()
  const lead = selected.length - selected.trimStart().length
  const from = start + (text ? lead : 0)
  const to = text ? from + text.length : end
  const isUrl = /^https?:\/\/\S+$/i.test(text)
  const label = isUrl || !text ? 'link text' : text
  const url = isUrl ? text : 'https://'
  // Select whichever half still needs to be written.
  const at = from + (label === text ? label.length + 3 : 1)
  return {
    from,
    to,
    text: `[${label}](${url})`,
    start: at,
    end: at + (label === text ? url.length : label.length),
  }
}

export function format(value: string, start: number, end: number, kind: Format): Change {
  switch (kind) {
    case 'bold':
      return toggleInline(value, start, end, '**')
    case 'italic':
      return toggleInline(value, start, end, '*')
    case 'code':
      return toggleInline(value, start, end, '`')
    case 'link':
      return insertLink(value, start, end)
    default:
      return toggleBlock(value, start, end, kind)
  }
}

/** Enter continues a list or quote. On an empty item it ends it. */
export function continueLine(value: string, at: number): Change | null {
  const from = at ? value.lastIndexOf('\n', at - 1) + 1 : 0
  const next = value.indexOf('\n', at)
  const to = next < 0 ? value.length : next
  const { quote, indent, marker, rest } = parseLine(value.slice(from, to))
  if ((!quote && !marker) || marker.startsWith('#')) return null
  if (at - from < (quote + indent + marker).length) return null
  const fences = value
    .slice(0, from)
    .split('\n')
    .filter((line) => /^\s*(```|~~~)/.test(line))
  if (fences.length % 2) return null
  if (!rest.trim()) {
    const text = marker ? quote : ''
    return { from, to, text, start: from + text.length, end: from + text.length }
  }
  const following = marker.replace(/^\d+/, (number) => String(Number(number) + 1)).replace(/\[[xX]\]/, '[ ]')
  const text = '\n' + quote + indent + following
  return { from: at, to: at, text, start: at + text.length, end: at + text.length }
}

function apply(input: HTMLTextAreaElement, change: Change) {
  input.focus({ preventScroll: true })
  const { from, to, text } = change
  if (text !== input.value.slice(from, to)) {
    input.setSelectionRange(from, to)
    // execCommand is the only way to edit a textarea and keep the browser's undo history.
    if (!document.execCommand(text ? 'insertText' : 'delete', false, text)) {
      input.setRangeText(text, from, to, 'end')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  input.setSelectionRange(change.start, change.end)
}

// Shortcuts use physical digits because Shift changes the character they type.
const tools = [
  { kind: 'heading', label: 'Heading', icon: Heading2, code: 'Digit2', shift: true, hint: '2' },
  { kind: 'bold', label: 'Bold', icon: Bold, key: 'b', hint: 'B' },
  { kind: 'italic', label: 'Italic', icon: Italic, key: 'i', hint: 'I' },
  { kind: 'code', label: 'Code', icon: Code, key: 'e', hint: 'E' },
  { kind: 'link', label: 'Link', icon: Link2, key: 'k', hint: 'K' },
  { kind: 'bullets', label: 'Bulleted list', icon: List, code: 'Digit8', shift: true, hint: '8' },
  { kind: 'numbers', label: 'Numbered list', icon: ListOrdered, code: 'Digit7', shift: true, hint: '7' },
  { kind: 'quote', label: 'Quote', icon: TextQuote, code: 'Digit9', shift: true, hint: '9' },
] satisfies {
  kind: Format
  label: string
  icon: typeof Bold
  hint: string
  key?: string
  code?: string
  shift?: boolean
}[]

const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')
const hint = (key: string, shift = false) =>
  mac ? (shift ? '⇧' : '') + '⌘' + key : 'Ctrl+' + (shift ? 'Shift+' : '') + key

/** Edits Markdown source directly, so saved text is exactly what was typed. */
export function MarkdownEditor({
  label,
  value,
  onChange,
  readOnly = false,
  initialFocus = false,
  maxLength,
  placeholder,
  error,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  readOnly?: boolean
  initialFocus?: boolean
  maxLength?: number
  placeholder?: string
  error?: string
}) {
  const errorId = useId()
  const [preview, setPreview] = useState(false)
  const [current, setCurrent] = useState(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const output = useRef<HTMLDivElement>(null)
  const moveFocus = useRef(false)

  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    const target = preview ? output.current : input.current
    target?.focus({ preventScroll: true })
  }, [preview])

  function run(kind: Format) {
    const el = input.current!
    apply(el, format(el.value, el.selectionStart, el.selectionEnd, kind))
  }

  function shortcuts(e: KeyboardEvent<HTMLDivElement>) {
    // On a Mac, Control plus a letter moves the caret, so leave it alone.
    const modifier = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
    if (!modifier || e.altKey || e.nativeEvent.isComposing) return
    const key = e.key.toLowerCase()
    if (e.shiftKey && key === 'e') {
      e.preventDefault()
      if (!value.trim()) return
      moveFocus.current = true
      setPreview(!preview)
      return
    }
    if (readOnly || preview) return
    const tool = tools.find((t) => !!t.shift === e.shiftKey && (t.code ? t.code === e.code : t.key === key))
    if (!tool) return
    e.preventDefault()
    run(tool.kind)
  }

  function enter(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
    const el = e.currentTarget
    if (readOnly || e.nativeEvent.isComposing || el.selectionStart !== el.selectionEnd) return
    const change = continueLine(el.value, el.selectionStart)
    if (!change) return
    e.preventDefault()
    apply(el, change)
  }

  function moveInToolbar(e: KeyboardEvent<HTMLDivElement>) {
    const target = {
      ArrowRight: (current + 1) % tools.length,
      ArrowLeft: (current + tools.length - 1) % tools.length,
      Home: 0,
      End: tools.length - 1,
    }[e.key]
    if (target === undefined) return
    e.preventDefault()
    e.currentTarget.querySelectorAll('button')[target]?.focus()
  }

  return (
    <div className="md-editor" onKeyDown={shortcuts}>
      <div className="md-bar">
        {!readOnly && !preview && (
          <div className="md-tools" role="toolbar" aria-label="Formatting" onKeyDown={moveInToolbar}>
            {tools.map((tool, i) => (
              <button
                key={tool.kind}
                type="button"
                aria-label={tool.label}
                title={`${tool.label} (${hint(tool.hint, tool.shift)})`}
                tabIndex={i === current ? 0 : -1}
                onFocus={() => setCurrent(i)}
                // Keep the selection and the phone keyboard in place.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(tool.kind)}
              >
                <tool.icon size={16} aria-hidden />
              </button>
            ))}
          </div>
        )}
        <div className="md-modes" role="group" aria-label="View">
          <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>
            {readOnly ? 'Markdown' : 'Write'}
          </button>
          <button
            type="button"
            aria-pressed={preview}
            title={`Preview (${hint('E', true)})`}
            disabled={!value.trim()}
            onClick={() => setPreview(true)}
          >
            Preview
          </button>
        </div>
      </div>
      {error && (
        <span id={errorId} role="alert" className="field-error">
          {error}
        </span>
      )}
      {/* Stays mounted during preview to keep its undo history and selection. */}
      <textarea
        ref={input}
        maxLength={maxLength}
        className="md-source"
        aria-label={label}
        data-initial={initialFocus ? '' : undefined}
        required
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        rows={10}
        hidden={preview}
        value={value}
        readOnly={readOnly}
        placeholder={placeholder}
        onKeyDown={enter}
        onChange={(e) => onChange(e.target.value)}
      />
      {preview && (
        <div ref={output} className="md-preview bb-copy" role="region" aria-label="Preview" tabIndex={0}>
          <RecordPreview text={value} />
        </div>
      )}
    </div>
  )
}
