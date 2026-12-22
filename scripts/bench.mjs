// Measures the glass under load in headless Chromium with a 4x CPU throttle.
//   node scripts/bench.mjs                  every size: 1, 5, 20 controls at 390, 768, 1440 px
//   node scripts/bench.mjs --check          5 and 20 controls at 1440 px, fails past scripts/perf-budget.json
//   node scripts/bench.mjs --out file.json  also writes the raw numbers; --n=1,20 --w=390 pick sizes
//   node scripts/bench.mjs --build=old.js   measures another bundle in place of dist/glass-controls.js
// Workload: bench/index.html?n=N. Phases: idle, a mouse sweep (the cursor light redraws every glass),
// a press and drag on a button, and a scroll after one warm-up pass (the fixed bar's glass re-reads the page).
// "snap" counts page snapshots (calls of drawDom): the init script counts Intl.getCanonicalLocales,
// which drawDom calls once per walk to read the page's language.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const check = args.includes('--check')
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : null
// --build=file.js serves another bundle as dist/glass-controls.js, to compare builds without rebuilding.
const build = args.find((a) => a.startsWith('--build='))?.slice(8)
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1].split(',').map(Number)
const COUNTS = opt('n') ?? (check ? [5, 20] : [1, 5, 20])
const SIZES = { 390: [390, 844], 768: [768, 1024], 1440: [1440, 900] }
const WIDTHS = (opt('w') ?? (check ? [1440] : [390, 768, 1440])).map((w) => SIZES[w])

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg' }
const srv = http.createServer((q, r) => {
  const url = decodeURIComponent(q.url.split('?')[0])
  const f = build && url === '/dist/glass-controls.js' ? path.resolve(build) : path.join(root, url)
  if ((!f.startsWith(root + path.sep) && f !== path.resolve(build ?? '')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' })
  fs.createReadStream(f).pipe(r)
}).listen(0, '127.0.0.1')
await new Promise((r) => srv.once('listening', r))
const base = `http://127.0.0.1:${srv.address().port}/bench/index.html`

// Counters, a frame clock and a list of every canvas the page makes.
const INSTRUMENT = () => {
  const s = (window.__bench = { snap: 0, tex: 0, texBytes: 0, mip: 0, draws: 0, frames: [], canvases: [] })
  const canon = Intl.getCanonicalLocales
  Intl.getCanonicalLocales = function (...a) { s.snap++; return canon.apply(this, a) }
  const G = WebGL2RenderingContext.prototype, tex = G.texImage2D, mip = G.generateMipmap, draw = G.drawArrays
  G.texImage2D = function (...a) { s.tex++; const src = a[5]; if (src && src.width) s.texBytes += src.width * src.height * 4; return tex.apply(this, a) }
  G.generateMipmap = function (...a) { s.mip++; return mip.apply(this, a) }
  G.drawArrays = function (...a) { s.draws++; return draw.apply(this, a) }
  const get = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, ...a) { const c = get.call(this, type, ...a); if (type === 'webgl2' && c) s.gl = c; return c }
  const make = Document.prototype.createElement
  Document.prototype.createElement = function (tag, ...a) { const el = make.call(this, tag, ...a); if (String(tag).toLowerCase() === 'canvas') s.canvases.push(new WeakRef(el)); return el }
  const tick = (t) => { s.frames.push(t); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
}

const pct = (a, p) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(b.length * p))] }
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] })
const results = []
setTimeout(() => { console.error('bench: watchdog'); process.exit(2) }, 15 * 60 * 1000).unref()

for (const [W, H] of WIDTHS) {
  for (const n of COUNTS) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2 })
    await ctx.addInitScript(INSTRUMENT)
    const page = await ctx.newPage()
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.goto(`${base}?n=${n}`, { waitUntil: 'load' })
    await page.waitForFunction((n) => window.benchReady && document.querySelectorAll('[data-glass-ready]').length >= Math.min(n, 2), n, { timeout: 15000 }).catch(() => {})
    await page.waitForTimeout(800)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    // Trace the main thread and the GPU process; phases are marked with performance.mark.
    const events = []
    cdp.on('Tracing.dataCollected', (e) => events.push(...e.value))
    const traced = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
    await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['toplevel', 'blink.user_timing', '__metadata'], recordMode: 'recordContinuously' }, transferMode: 'ReportEvents' })

    const btn = (await page.locator('.grid [data-glass="button"], .bar [data-glass="button"]').first().boundingBox().catch(() => null)) ?? { x: W / 2, y: H / 2, width: 0, height: 0 }
    const phases = {}
    const phase = async (name, run) => {
      await page.evaluate((name) => { const s = window.__bench; s.snap = s.tex = s.texBytes = s.mip = s.draws = 0; s.frames = []; performance.mark(`bench:${name}:start`) }, name)
      const m0 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
      await run()
      const m1 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
      const s = await page.evaluate((name) => { performance.mark(`bench:${name}:end`); const s = window.__bench; return { ...s, canvases: undefined, frames: s.frames.slice() } }, name)
      const gaps = s.frames.slice(1).map((t, i) => t - s.frames[i])
      phases[name] = {
        frames: gaps.length, p50: round(pct(gaps, 0.5)), p95: round(pct(gaps, 0.95)),
        taskMs: (m1.TaskDuration - m0.TaskDuration) * 1000,
        snap: s.snap, tex: s.tex, texMB: round(s.texBytes / 2 ** 20), mip: s.mip, draws: s.draws,
      }
    }
    const pause = (ms) => page.waitForTimeout(ms)
    const until = async (ms, f) => { const end = Date.now() + ms; let i = 0; while (Date.now() < end) await f(i++) }
    await phase('idle', () => pause(1000))
    await phase('hover', () => until(2000, (i) => page.mouse.move(W * (0.5 + 0.4 * Math.sin(i / 9)), H * (0.5 + 0.35 * Math.sin(i / 13)))))
    await phase('press', async () => {
      const x = btn.x + btn.width / 2, y = btn.y + btn.height / 2
      await page.mouse.move(x, y); await page.mouse.down()
      await until(1200, (i) => page.mouse.move(x + 10 * Math.sin(i / 4), y + 6 * Math.cos(i / 5)))
      await page.mouse.up(); await pause(500)
    })
    await page.mouse.move(2, H - 2)
    // One unmeasured pass first: each photo is decoded once on first sight, by any build. The phase measures steady scrolling.
    // The phase's own wheel pattern, run until it has covered the same range twice (time-bound runs fall short under the throttle).
    for (let i = 0; i < 240; i++) await page.mouse.wheel(0, i % 120 < 60 ? 40 : -40)
    await pause(300)
    await phase('scroll', () => until(2000, (i) => page.mouse.wheel(0, i % 120 < 60 ? 40 : -40)))

    await cdp.send('Tracing.end')
    await traced
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    // Busy time per thread inside each phase: top-level tasks on the renderer's main thread and the GPU's.
    const names = new Map()
    for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
    const marks = {}
    for (const e of events) if (e.cat?.includes('blink.user_timing') && e.name.startsWith('bench:')) marks[e.name] = e.ts
    for (const [name, p] of Object.entries(phases)) {
      const a = marks[`bench:${name}:start`], b = marks[`bench:${name}:end`]
      let main = 0, gpu = 0
      for (const e of events) {
        if (e.ph !== 'X' || !e.dur || e.ts < a || e.ts > b || !/RunTask/.test(e.name)) continue
        const t = names.get(`${e.pid}:${e.tid}`)
        if (t === 'CrRendererMain') main += e.dur
        else if (t === 'CrGpuMain') gpu += e.dur
      }
      const f = Math.max(p.frames, 1)
      p.mainPerFrame = round(main / 1000 / f, 2)
      p.gpuPerFrame = round(gpu / 1000 / f, 2)
      p.taskMs = round(p.taskMs)
    }
    const mem = await page.evaluate(() => {
      const live = window.__bench.canvases.map((r) => r.deref()).filter(Boolean)
      return { canvases: live.length, canvasMB: live.reduce((a, c) => a + c.width * c.height * 4, 0) / 2 ** 20, heapMB: performance.memory ? performance.memory.usedJSHeapSize / 2 ** 20 : 0 }
    })
    results.push({ width: W, n, ...Object.fromEntries(Object.entries(mem).map(([k, v]) => [k, round(v)])), phases })
    const line = (k) => { const p = phases[k]; return `${k} ${p.frames}f p50 ${p.p50} p95 ${p.p95} main ${p.mainPerFrame} gpu ${p.gpuPerFrame} snap ${p.snap} draws ${p.draws} tex ${p.tex} (${p.texMB} MB)` }
    console.log(`${W}px n=${n} canvases ${round(mem.canvases)} (${round(mem.canvasMB)} MB) heap ${round(mem.heapMB)} MB\n  ${Object.keys(phases).map(line).join('\n  ')}`)
    await ctx.close()
  }
}
// Lifecycle: init and destroy 30 times must not keep canvases alive, and a lost GPU context must fall
// back to the CSS look and come back on its own.
const life = {}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  await ctx.addInitScript(INSTRUMENT)
  const page = await ctx.newPage()
  const cdp = await ctx.newCDPSession(page)
  await page.goto(`${base}?n=5`, { waitUntil: 'load' })
  await page.waitForFunction(() => document.querySelectorAll('[data-glass-ready]').length >= 2, null, { timeout: 15000 }).catch(() => {})
  const alive = async () => { await cdp.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(100); await cdp.send('HeapProfiler.collectGarbage'); return page.evaluate(() => window.__bench.canvases.filter((r) => r.deref()).length) }
  const before = await alive()
  for (let i = 0; i < 30; i++) await page.evaluate(async () => { window.glass.destroy(); window.glass = (await import('../dist/glass-controls.js')).init(); await new Promise(requestAnimationFrame) })
  await page.waitForTimeout(800)
  life.canvasesBefore = before
  life.canvasesAfter30 = await alive()
  const ready = () => page.evaluate(() => document.querySelectorAll('[data-glass-ready]').length)
  life.readyBefore = await ready()
  await page.evaluate(() => { window.__lose = window.__bench.gl.getExtension('WEBGL_lose_context'); window.__lose.loseContext() })
  await page.waitForTimeout(300)
  life.readyLost = await ready()
  await page.evaluate(() => window.__lose.restoreContext())
  await page.waitForTimeout(1200)
  life.readyRestored = await ready()
  console.log(`lifecycle: canvases ${life.canvasesBefore} -> ${life.canvasesAfter30} after 30 init/destroy; glass ready ${life.readyBefore}, lost ${life.readyLost}, restored ${life.readyRestored}`)
  await ctx.close()
}
await browser.close()
srv.close()
if (out) fs.writeFileSync(out, JSON.stringify({ results, life }, null, 2))

if (check) {
  const budget = JSON.parse(fs.readFileSync(path.join(root, 'scripts/perf-budget.json'), 'utf8'))
  let fails = 0
  for (const r of results) {
    const limits = budget[`n${r.n}`]
    if (!limits) { fails++; console.log(`FAIL no budget for n=${r.n}`); continue }
    // Glass that never drew would pass every limit: it must draw while the mouse moves.
    if (!(r.phases.hover?.draws > 0)) { fails++; console.log(`FAIL n=${r.n}: no glass drawn while the mouse moved`) }
    for (const [name, limit] of Object.entries(limits)) {
      const p = r.phases[name]
      for (const [k, max] of Object.entries(limit)) {
        if (!p || typeof p[k] !== 'number') { fails++; console.log(`FAIL n=${r.n} ${name} ${k}: not measured`) }
        else if (p[k] > max) { fails++; console.log(`FAIL n=${r.n} ${name} ${k} ${p[k]} > ${max}`) }
      }
    }
  }
  if (life.canvasesAfter30 > life.canvasesBefore + 4) { fails++; console.log(`FAIL canvases leak: ${life.canvasesBefore} -> ${life.canvasesAfter30}`) }
  if (life.readyBefore < 2 || life.readyLost !== 0 || life.readyRestored < life.readyBefore) { fails++; console.log(`FAIL context loss: ready ${life.readyBefore} / lost ${life.readyLost} / restored ${life.readyRestored}`) }
  if (fails) process.exit(1)
  console.log('perf check passed')
}
