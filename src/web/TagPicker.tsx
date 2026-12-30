import { useId, useRef, useState } from 'react'
import { Hash, Plus, X } from './Icons'
import { tagName, tagsOf } from './recordTags'

type Props = {
  tags: string[]
  options: { name: string }[]
  input: string
  setInput: (text: string) => void
  setTags: (tags: string[]) => void
  error?: string
}

export function TagPicker({ tags, options, input, setInput, setTags, error }: Props) {
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [focus, setFocus] = useState(-1)
  const key = (text: string) => tagName(text).toLowerCase()
  const selected = new Set(tags.map(key))
  const query = key(input)
  const suggestions = options.filter(({ name }) => !selected.has(key(name)) && key(name).includes(query))
  const create =
    query &&
    !input.includes(',') &&
    !selected.has(query) &&
    !suggestions.some(({ name }) => key(name) === query)
  const items = create ? [{ name: tagName(input) }, ...suggestions] : suggestions
  const expanded = open && !!items.length
  function commit(raw: string[]) {
    const names = raw.map((text) => options.find(({ name }) => key(name) === key(text))?.name ?? text)
    setTags(tagsOf({ tags: [...tags, ...names] }))
    setInput('')
    setFocus(-1)
  }
  function choose(name: string) {
    commit([name])
    field.current?.focus()
    setOpen(false)
  }
  return (
    <div className="record-tags">
      <label htmlFor={id}>Tags</label>
      <div className="tag-field" onClick={() => field.current?.focus()}>
        {tags.map((name) => (
          <button
            type="button"
            key={name}
            aria-label={'Remove tag ' + name}
            onClick={() => setTags(tags.filter((item) => item !== name))}
          >
            <span>#{name}</span>
            <X size={12} />
          </button>
        ))}
        <input
          id={id}
          ref={field}
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-controls={expanded ? id + '-menu' : undefined}
          aria-expanded={expanded}
          aria-activedescendant={expanded && items[focus] ? id + '-' + focus : undefined}
          aria-invalid={!!error}
          aria-describedby={error ? id + '-error' : undefined}
          placeholder={tags.length ? 'Add tag' : 'Choose or create tags'}
          value={input}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            const parts = e.target.value.split(',')
            const next = parts.pop()!
            if (parts.length) commit(parts)
            setInput(next.trimStart())
            setFocus(-1)
            setOpen(true)
          }}
          onBlur={() => {
            if (input) commit([input])
            setOpen(false)
            setFocus(-1)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return
            if (e.key === 'Enter') {
              e.preventDefault()
              if (expanded && items[focus]) choose(items[focus].name)
              else if (query) choose(input)
              else setOpen(false)
            } else if (e.key === 'Escape' && open) {
              e.preventDefault()
              setOpen(false)
              setFocus(-1)
            } else if (e.key === 'Backspace' && !input && tags.length) {
              setTags(tags.slice(0, -1))
            } else if (items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault()
              setOpen(true)
              const index =
                e.key === 'ArrowDown' ? (focus + 1) % items.length : focus <= 0 ? items.length - 1 : focus - 1
              setFocus(index)
              requestAnimationFrame(() =>
                document.getElementById(id + '-' + index)?.scrollIntoView({ block: 'nearest' }),
              )
            }
          }}
        />
      </div>
      {expanded && (
        <div id={id + '-menu'} role="listbox" aria-label="Available tags" className="tag-options">
          {items.map(({ name }, index) => (
            <button
              key={name}
              id={id + '-' + index}
              type="button"
              role="option"
              aria-selected={focus === index}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(name)}
            >
              {create && index === 0 ? (
                <>
                  <Plus size={14} />
                  Create #{name}
                </>
              ) : (
                <>
                  <Hash size={14} />
                  {name}
                </>
              )}
            </button>
          ))}
        </div>
      )}
      {error && (
        <span className="field-error" role="alert" id={id + '-error'}>
          {error}
        </span>
      )}
    </div>
  )
}
