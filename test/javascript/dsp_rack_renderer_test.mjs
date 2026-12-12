import test from "node:test"
import assert from "node:assert/strict"
import { register } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"

const libDirUrl = pathToFileURL(path.resolve("app/javascript/lib")).href + "/"
const loaderCode = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("lib/")) {
    const file = specifier.slice(4) + ".js"
    return { shortCircuit: true, url: new URL(file, ${JSON.stringify(libDirUrl)}).href }
  }
  return nextResolve(specifier, context)
}
`
register("data:text/javascript," + encodeURIComponent(loaderCode))

const {
  freqToNormX,
  normXToFreq,
  dbToNormY,
  normYToDb,
  buildEqHandles,
  hitTestEqHandle
} = await import("lib/dsp_rack_renderer")

test("logarithmic EQ frequency and dB coordinate conversions roundtrip accurately", () => {
  for (const hz of [ 20, 100, 440, 1200, 8000, 20000 ]) {
    const x = freqToNormX(hz)
    assert.ok(x >= 0 && x <= 1)
    assert.ok(Math.abs(normXToFreq(x) - hz) < 0.05, `Expected ${hz}, got ${normXToFreq(x)}`)
  }

  for (const db of [ -18, -6, 0, 6, 18 ]) {
    const y = dbToNormY(db)
    assert.ok(y >= 0 && y <= 1)
    assert.ok(Math.abs(normYToDb(y) - db) < 1e-6)
  }
})

test("buildEqHandles positions all 5 interactive DSP handles and hitTestEqHandle selects nearest node", () => {
  const handles = buildEqHandles({
    hpf_hz: 60,
    low_shelf_db: 3.0,
    mid_peak_hz: 1500,
    mid_peak_db: -4.0,
    high_shelf_db: 2.0,
    lpf_hz: 14000
  }, 600, 220)

  assert.equal(handles.length, 5)
  assert.deepEqual(handles.map((h) => h.id), [ "hpf", "low_shelf", "mid_peak", "high_shelf", "lpf" ])

  const mid = handles.find((h) => h.id === "mid_peak")
  const hit = hitTestEqHandle(handles, mid.x + 3, mid.y - 2, 16)
  assert.equal(hit?.id, "mid_peak")

  const miss = hitTestEqHandle(handles, 0, 0, 6)
  assert.equal(miss, null)
})
