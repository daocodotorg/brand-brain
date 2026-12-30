import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import postcss from 'postcss'
import ts from 'typescript'

// Keep exceptions specific to one edge of one selector.
const exceptions = new Set([
  'brain.css .record-table td border-top', // Align wrapped cells in user-authored Markdown tables.
])

const edge = /^border-(top|bottom|block(-start|-end)?)(-(width|style|color))?$/i
const invisible = /^(0(px)?|none|hidden|initial|unset|transparent|[\d.]+px solid transparent)$/i
const utility = /(?:^|[\s:])!?(?:border-[tby]|divide-y)(?:-(?:[1-9]\d*|\[[^\]]+\]))?!?(?=\s|$)/

function cssDividers(file: string, text: string) {
  const issues: string[] = []
  const sheet = postcss.parse(text, { from: file })
  sheet.walkDecls(edge, (decl) => {
    if (invisible.test(decl.value)) return
    const selector = decl.parent?.type === 'rule' ? decl.parent.selector : ''
    if (exceptions.has(`${file} ${selector} ${decl.prop}`)) return
    issues.push(`${file}:${decl.source?.start?.line} ${selector} → ${decl.prop}`)
  })
  sheet.walkAtRules('apply', (rule) => {
    if (utility.test(rule.params)) issues.push(`${file}:${rule.source?.start?.line} @apply ${rule.params}`)
  })
  return issues
}

function componentDividers(file: string, text: string) {
  const issues: string[] = []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  function report(node: ts.Node) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    issues.push(`${file}:${line + 1} ${node.getText(source)}`)
  }
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      const name = node.name.text.replace(/[A-Z]/g, '-$&')
      const value = node.initializer
      if (edge.test(name) && !(ts.isLiteralExpression(value) && invisible.test(value.text))) report(node)
    }
    if (ts.isJsxAttribute(node) && node.name.getText(source) === 'className' && node.initializer) {
      checkClasses(node.initializer)
    }
    ts.forEachChild(node, visit)
  }
  function checkClasses(node: ts.Node) {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && utility.test(node.text)) {
      report(node)
    }
    ts.forEachChild(node, checkClasses)
  }
  visit(source)
  return issues
}

test('frontend horizontal dividers are limited to documented exceptions', () => {
  const issues: string[] = []
  for (const file of readdirSync('src/web', { recursive: true, encoding: 'utf8' })) {
    if (!/\.(css|tsx?)$/.test(file)) continue
    const text = readFileSync('src/web/' + file, 'utf8')
    const lint = file.endsWith('.css') ? cssDividers : componentDividers
    issues.push(...lint(file, text))
  }
  if (issues.length) assert.fail('Use spacing or a hover state. See AGENTS.md.\n' + issues.join('\n'))
})

test('divider lint covers nested rules, logical edges, utilities and inline styles', () => {
  const css = `
    @container (width < 500px) {
      li + li { border-top: 1px solid red }
      li { border-block-end-width: 1px; border-bottom: solid; }
    }
    ul { @apply divide-y; border-block: var(--divider) }
    button { border: 1px solid; border-bottom: 0; border-top: none; border-bottom-left-radius: 8px }
  `
  assert.deepEqual(cssDividers('list.css', css), [
    'list.css:3 li + li → border-top',
    'list.css:4 li → border-block-end-width',
    'list.css:4 li → border-bottom',
    'list.css:6 ul → border-block',
    'list.css:6 @apply divide-y',
  ])
  const jsx = `<li title="divide-y" className={active ? 'md:border-b' : 'border-b-0'}
    style={{ borderBlockStart: '1px solid', borderBottom: 0 }} />`
  assert.deepEqual(componentDividers('list.tsx', jsx), [
    "list.tsx:1 'md:border-b'",
    "list.tsx:2 borderBlockStart: '1px solid'",
  ])
})
