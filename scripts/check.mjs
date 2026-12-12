// Runs without a browser: the built package must import on a server, and its spring must settle.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import * as kit from '../dist/glass-controls.js'
const { Spring, init } = kit

const s = new Spring(0, 0.001)
s.to = 1
let peak = 0, frames = 0
while (!s.still && frames++ < 600) { s.step(1 / 60); peak = Math.max(peak, s.x) }
assert.ok(s.still, 'the spring settles')
assert.ok(peak > 1 && peak < 1.12, `one small overshoot, got ${peak.toFixed(3)}`)
assert.equal(typeof init().destroy, 'function', 'init is a no-op without a DOM')

// Time-step independent: half a second at 60 Hz and at 120 Hz lands in the same place.
const at = (hz) => { const p = new Spring(0, 0.001); p.to = 1; for (let i = 0; i < hz / 2; i++) p.step(1 / hz); return p }
const s60 = at(60), s120 = at(120)
assert.ok(Math.abs(s60.x - s120.x) < 1e-9 && Math.abs(s60.v - s120.v) < 1e-7, `60 Hz ${s60.x} vs 120 Hz ${s120.x}`)
// Heavier damping creeps in: no overshoot, and behind a critically damped spring at the same moment.
const run = (z) => { const p = new Spring(0, 0.001, 0.3, z); p.to = 1; let top = 0; for (let i = 0; i < 12; i++) { p.step(1 / 60); top = Math.max(top, p.x) } return { x: p.x, top } }
const crit = run(1), heavy = run(2)
assert.ok(heavy.top <= 1 && heavy.x < crit.x && heavy.x > 0, `damping 2: ${heavy.x} vs damping 1: ${crit.x}`)

// The entry points a consumer imports.
assert.equal((await import('glass-controls')).Spring, Spring, 'the package name resolves to the bundle')
assert.ok(existsSync(new URL(import.meta.resolve('glass-controls/glass-controls.css'))), 'the CSS entry point exists')

const js = readFileSync(new URL('../dist/glass-controls.js', import.meta.url), 'utf8')
assert.ok(js.includes('Bilal Abdullah'), 'the engine keeps its MIT notice in the bundle')
assert.ok(!/^import\s/m.test(js), 'the bundle has no runtime dependency')
const css = readFileSync(new URL('../dist/glass-controls.css', import.meta.url), 'utf8')
for (const v of ['--gc-tint-amount: 32%', '--gc-blur: 1px', '--gc-menu-tint-amount: 66%', '--gc-menu-blur: 16px']) assert.ok(css.includes(v), v)

// Every export has a type, and every typed name is exported.
const dts = readFileSync(new URL('../dist/glass-controls.d.ts', import.meta.url), 'utf8')
assert.deepEqual([...dts.matchAll(/^export (?:function|class|const) (\w+)/gm)].map((m) => m[1]).sort(), Object.keys(kit).sort(), 'dist/glass-controls.d.ts matches the exports')

// Every image has words: alt text in the docs, an alt attribute in the examples.
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
for (const f of ['README.md', ...readdirSync(new URL('../docs', import.meta.url)).filter((n) => n.endsWith('.md')).map((n) => `docs/${n}`)])
  for (const m of read(f).matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)) assert.ok(m[1].trim(), `${f}: image ${m[2]} has no alt text`)
for (const f of readdirSync(new URL('../examples', import.meta.url)).filter((n) => n.endsWith('.html')))
  for (const m of read(`examples/${f}`).matchAll(/<img\b[^>]*>/g)) assert.ok(/\balt=/.test(m[0]), `examples/${f}: ${m[0]} has no alt`)
console.log('check passed')
