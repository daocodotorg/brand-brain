import { Fragment, memo, useId, useState, type ReactNode } from 'react'
import { marked, type MarkedToken, type Token, type Tokens } from 'marked'
import { ChevronDown } from './Icons'

// Imported text can come from other agents. Render only inert React elements.
// In particular, don't turn raw HTML, links or image references into active content.
function render(tokens: Token[]): ReactNode {
  return tokens.map((token, i) => <Fragment key={i}>{renderToken(token as MarkedToken)}</Fragment>)
}

function renderToken(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null
    case 'text':
      return token.tokens ? render(token.tokens) : token.text
    case 'escape':
    case 'html':
    case 'image':
      return token.text
    case 'link':
      return render(token.tokens)
    case 'strong':
      return <strong>{render(token.tokens)}</strong>
    case 'em':
      return <em>{render(token.tokens)}</em>
    case 'del':
      return <del>{render(token.tokens)}</del>
    case 'br':
      return <br />
    case 'hr':
      return <hr />
    case 'code':
      return (
        <pre>
          <code>{token.text}</code>
        </pre>
      )
    case 'codespan':
      return <code>{token.text}</code>
    case 'paragraph':
      return <p>{render(token.tokens)}</p>
    case 'heading': {
      const Heading = token.depth > 3 ? 'h4' : 'h3'
      return <Heading className="record-heading">{render(token.tokens)}</Heading>
    }
    case 'blockquote':
      return <blockquote>{render(token.tokens)}</blockquote>
    case 'list':
      return token.ordered ? (
        <ol start={token.start || 1}>{render(token.items)}</ol>
      ) : (
        <ul>{render(token.items)}</ul>
      )
    case 'list_item':
      return <li>{render(token.tokens)}</li>
    case 'checkbox':
      return token.checked ? '☑ ' : '☐ '
    case 'table': {
      const cells = (row: Tokens.TableCell[]) =>
        row.map((cell, i) =>
          cell.header ? (
            <th key={i} scope="col">
              {render(cell.tokens)}
            </th>
          ) : (
            <td key={i}>{render(cell.tokens)}</td>
          ),
        )
      return (
        <div className="record-table">
          <table>
            <thead>
              <tr>{cells(token.header)}</tr>
            </thead>
            <tbody>
              {token.rows.map((row, i) => (
                <tr key={i}>{cells(row)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
  }
}

// Keep a short record intact. In a long one, stop at complete items or rows
// so the next paragraph or bullet never appears half cut off.
function excerpt(blocks: Token[]): Token[] {
  const result: Token[] = []
  let remaining = 380
  for (const block of blocks as MarkedToken[]) {
    if (block.type === 'list' && (block.items.length > 3 || block.raw.length > remaining)) {
      result.push({ ...block, items: block.items.slice(0, 2) })
      if (block.items.length > 2) return result
    } else if (block.type === 'table' && block.rows.length > 3) {
      return [...result, { ...block, rows: block.rows.slice(0, 3) }]
    } else {
      if (result.length && remaining < block.raw.length && remaining < 260) return result
      result.push(block)
    }
    remaining -= block.raw.length
  }
  return blocks
}

export const RecordPreview = memo(function RecordPreview({
  text,
  compact = false,
}: {
  text: string
  compact?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const blocks = marked
    .lexer(text, { gfm: true, breaks: true })
    .filter((t) => t.type !== 'space' && t.type !== 'def')
  const preview = compact ? excerpt(blocks) : blocks
  return (
    <>
      <div id={id} className="record-body">
        {render(expanded ? blocks : preview)}
      </div>
      {preview !== blocks && (
        <button
          type="button"
          className="record-toggle"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Read more'}
          <ChevronDown size={14} />
        </button>
      )}
    </>
  )
})
