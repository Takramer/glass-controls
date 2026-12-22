// The design rules (docs/design-rules.md) that a browser can measure, run on every example page in Chromium.
// check.mjs covers what needs no browser. Run by `npm run check` after the build.
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg' }
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]))
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' })
  fs.createReadStream(f).pipe(r)
}).listen(0, '127.0.0.1')
await new Promise((r) => srv.once('listening', r))
const base = `http://127.0.0.1:${srv.address().port}/examples/`
const pages = fs.readdirSync(path.join(root, 'examples')).filter((f) => f.endsWith('.html'))

// Runs in the page: one message per broken rule.
const RULES = () => {
  const out = [], name = (el) => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 20) || el.getAttribute('aria-label')}"`
  const material = '[data-glass="surface"], [data-glass="button"]'
  const px = (el, p) => parseFloat(getComputedStyle(el)[p]) || 0
  // Rule 2: one depth of glass.
  for (const el of document.querySelectorAll(material)) if (el.parentElement?.closest(material)) out.push(`glass inside glass: ${name(el)}`)
  for (const s of document.querySelectorAll('[data-glass="surface"]')) {
    // Rule 9: a surface that holds rows (a column of items, or switches) is a frosted menu.
    if (s.querySelector('[data-glass="segmented"][aria-orientation="vertical"], [data-glass="switch"]') && !s.hasAttribute('data-glass-menu')) out.push(`menu without data-glass-menu: ${name(s)}`)
    // Rule 5: a row inside a rounded sheet takes the sheet's radius minus the padding between them.
    const r = s.getBoundingClientRect(), R = px(s, 'borderTopLeftRadius')
    if (R >= r.height / 2) continue // a capsule: its items are capsules too
    for (const it of s.querySelectorAll('[data-glass="segmented"] :is(button, a[href])')) {
      const want = R - px(s, 'paddingTop'), got = px(it, 'borderTopLeftRadius')
      if (Math.abs(got - want) > 0.5) out.push(`corner not concentric: ${name(it)} ${got}px, want ${want}px`)
    }
  }
  // Rule 4: 44 px to touch. An item in a padded surface counts the padding round it.
  const small = (el, w, h) => { if (w < 44 || h < 44) out.push(`target under 44 px: ${name(el)} ${w.toFixed(0)} x ${h.toFixed(0)}`) }
  for (const el of document.querySelectorAll('[data-glass="button"], [data-glass="slider"], [data-glass="switch"]')) {
    if (!el.offsetParent) continue
    const b = el.getBoundingClientRect(); small(el, el.matches('[data-glass="slider"], [data-glass="switch"]') ? 44 : b.width, b.height)
  }
  for (const el of document.querySelectorAll('[data-glass="surface"] :is(button, a[href]):not([data-glass])')) {
    if (!el.offsetParent || getComputedStyle(el).visibility === 'hidden') continue
    const s = el.closest('[data-glass="surface"]'), b = el.getBoundingClientRect()
    const vertical = el.closest('[aria-orientation="vertical"]')
    small(el, b.width, vertical ? b.height : b.height + px(s, 'paddingTop') + px(s, 'paddingBottom'))
  }
  return out
}

// Rule 8: under reduced motion a press snaps to its size and never overshoots; with motion it overshoots once.
const peakScale = async (page) => {
  await page.hover('#play'); await page.mouse.down()
  const top = await page.evaluate(() => new Promise((done) => {
    let n = 0, top = 1
    const f = () => { const m = new DOMMatrix(getComputedStyle(play).transform); top = Math.max(top, m.a); ++n < 40 ? requestAnimationFrame(f) : done(top) }
    requestAnimationFrame(f)
  }))
  await page.mouse.up()
  return top
}

const browser = await chromium.launch()
const fails = []
try {
  for (const [w, h] of [[390, 844], [1440, 900]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    for (const p of pages) {
      await page.goto(base + p, { waitUntil: 'load' })
      await page.waitForFunction(() => window.glass)
      await page.waitForTimeout(300)
      for (const m of [...await page.evaluate(RULES), ...errors.splice(0)]) fails.push(`${p} @${w}: ${m}`)
    }
    await page.close()
  }
  for (const motion of ['reduce', 'no-preference']) {
    const page = await browser.newPage({ reducedMotion: motion })
    await page.goto(base + 'button.html'); await page.waitForFunction(() => window.glass)
    const top = await peakScale(page)
    if (motion === 'reduce' && top > 1.1001) fails.push(`button.html: overshoots to ${top.toFixed(3)} under reduced motion`)
    if (motion !== 'reduce' && top <= 1.1) fails.push(`button.html: no press swell measured (${top.toFixed(3)}); the probe is broken`)
    await page.close()
  }
} finally { await browser.close(); srv.close() }
assert.deepEqual(fails, [], fails.join('\n'))
console.log(`rules passed on ${pages.length} example pages`)
