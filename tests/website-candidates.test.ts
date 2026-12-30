import assert from 'node:assert/strict'
import { test } from 'node:test'
import { websiteCandidates } from '../src/cloud/website.js'

test('extracts same-origin starter media from HTML, styles and inert scripts with provenance', async () => {
  const site = 'https://example.org/'
  const sources: Record<string, string> = {
    '': '<h1>One <em>brand</em></h1><img src="/logo.png"><link href="/static/site.css"><script src="/static/app.js"></script><script src="https://unrelated.example/a.js"></script><link href="/missing.css">',
    'static/site.css':
      ':root{--ink:#abc}body{font-family:"Instrument Serif",serif;color:#abc;background:url(cover.webp)}',
    'static/app.js':
      'throw Error(); var movie=`/tour.mp4`, duplicate="/logo.png", unrelated="//other.example/logo.png";',
  }
  const seen: string[] = []
  const result = await websiteCandidates(site, async (link) => {
    seen.push(link)
    return { type: 'text/css', bytes: Buffer.from(sources[link.slice(site.length)]) }
  })
  assert.deepEqual(seen, [site, site + 'static/site.css', site + 'static/app.js', site + 'missing.css'])
  assert.deepEqual(result.skippedSources, [site + 'missing.css'])
  assert.deepEqual(
    result.assets.map((a) => a.url),
    [site + 'logo.png', site + 'static/cover.webp', site + 'tour.mp4'],
  )
  assert.equal(result.assets[2].source, site + 'static/app.js')
  assert.deepEqual(result.fonts, ['Instrument Serif'])
  assert.deepEqual(result.namedColors, { ink: ['#AABBCC'] })
  assert.deepEqual(result.colors, ['#AABBCC'])
  assert.equal(result.headline, 'One brand')
})
