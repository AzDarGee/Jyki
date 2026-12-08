import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

async function loadMeterWasm() {
  const wasmPath = path.resolve("public/wasm/jyki_master_meter.wasm")
  const bytes = fs.readFileSync(wasmPath)
  const { instance } = await WebAssembly.instantiate(bytes, {})
  return instance.exports
}

function feedStereoSine(wasm, { ampL = 0.5, ampR = 0.5, freq = 1000, sampleRate = 48000, frames = 60, dtSec = 1 / 60 } = {}) {
  const mem = new Float32Array(wasm.memory.buffer)
  const lOff = wasm.meter_left_ptr() >> 2
  const rOff = wasm.meter_right_ptr() >> 2
  const n = 2048
  const hop = Math.round(sampleRate * dtSec)
  let scopeLen = 0

  for (let f = 0; f < frames; f++) {
    const baseSample = f * hop
    for (let i = 0; i < n; i++) {
      const phase = (2 * Math.PI * freq * (baseSample + i)) / sampleRate
      const s = Math.sin(phase)
      mem[lOff + i] = s * ampL
      mem[rOff + i] = s * ampR
    }
    scopeLen = wasm.meter_process(n, sampleRate, dtSec)
  }
  return { mem, scopeLen }
}

test("MasterMeter WASM LUFS meter accurately tracks ITU-R BS.1770 levels", async () => {
  const wasm = await loadMeterWasm()

  // 1. Silence -> -70 LUFS
  wasm.meter_reset()
  feedStereoSine(wasm, { ampL: 0, ampR: 0, frames: 10 })
  assert.ok(wasm.meter_lufs() <= -65.0, `Expected silence <= -65 LUFS, got ${wasm.meter_lufs()}`)

  // 2. -6 dBFS stereo sine (amp 0.5) -> ~ -6.71 LUFS
  wasm.meter_reset()
  feedStereoSine(wasm, { ampL: 0.5, ampR: 0.5, freq: 1000, frames: 120 })
  const lufsHalf = wasm.meter_lufs()
  assert.ok(lufsHalf > -7.8 && lufsHalf < -5.8, `Expected -6 dBFS stereo sine around -6.7 LUFS, got ${lufsHalf}`)

  // 3. -20 dBFS stereo sine (amp 0.1) -> ~ -20.71 LUFS
  wasm.meter_reset()
  feedStereoSine(wasm, { ampL: 0.1, ampR: 0.1, freq: 1000, frames: 120 })
  const lufsQuiet = wasm.meter_lufs()
  assert.ok(lufsQuiet > -21.8 && lufsQuiet < -19.8, `Expected -20 dBFS stereo sine around -20.7 LUFS, got ${lufsQuiet}`)

  // 4. -40 dBFS stereo sine (amp 0.01) -> ~ -40.71 LUFS
  wasm.meter_reset()
  feedStereoSine(wasm, { ampL: 0.01, ampR: 0.01, freq: 1000, frames: 120 })
  const lufsVeryQuiet = wasm.meter_lufs()
  assert.ok(lufsVeryQuiet > -42.0 && lufsVeryQuiet < -39.5, `Expected -40 dBFS stereo sine around -40.7 LUFS, got ${lufsVeryQuiet}`)
})

test("MasterMeter WASM stereo peak bars scale logarithmically instead of pegging at 100%", async () => {
  const wasm = await loadMeterWasm()

  // -20 dBFS (amp 0.1) -> ~63% on a -54..0 dB scale
  wasm.meter_reset()
  feedStereoSine(wasm, { ampL: 0.1, ampR: 0.01, freq: 440, frames: 10 })
  const barL = wasm.meter_bar_pct_l()
  const barR = wasm.meter_bar_pct_r()
  assert.ok(barL > 55 && barL < 72, `Expected -20 dBFS barL around 63%, got ${barL}`)
  assert.ok(barR > 18 && barR < 34, `Expected -40 dBFS barR around 26%, got ${barR}`)
})

test("MasterMeter WASM FFT spectrum isolates tonal peaks with 128-band detail and maps lows left -> highs right", async () => {
  const wasm = await loadMeterWasm()
  wasm.meter_reset()
  wasm.meter_set_mode(1)
  assert.equal(wasm.meter_fft_bins(), 128)

  const fOff = wasm.meter_fft_ptr() >> 2
  const peakIndexOf = (arr) => arr.reduce((best, v, idx) => (v > arr[best] ? idx : best), 0)

  // 1. Mid tone (1 kHz, -12 dBFS) peaks cleanly in the center of the 128-band spectrum
  const midRes = feedStereoSine(wasm, { ampL: 0.25, ampR: 0.25, freq: 1000, frames: 30 })
  assert.equal(midRes.scopeLen, 128)
  const midBars = Array.from(midRes.mem.subarray(fOff, fOff + 128))
  const midPeakIdx = peakIndexOf(midBars)
  const midMax = midBars[midPeakIdx]
  const midAvg = midBars.reduce((a, b) => a + b, 0) / midBars.length

  assert.ok(midPeakIdx >= 68 && midPeakIdx <= 78, `Expected 1 kHz peak near center (68..78), got band ${midPeakIdx}`)
  assert.ok(midMax > 0.65 && midMax < 0.96, `Expected 1 kHz -12 dBFS peak bar in (0.65, 0.96), got ${midMax}`)
  assert.ok(midAvg < 0.12, `Expected sparse FFT average < 0.12 for pure sine, got ${midAvg}`)

  // 2. Low tone (80 Hz bass, -12 dBFS) plays on the low (left) side while high side stays quiet
  wasm.meter_reset()
  const lowRes = feedStereoSine(wasm, { ampL: 0.25, ampR: 0.25, freq: 80, frames: 30 })
  const lowBars = Array.from(lowRes.mem.subarray(fOff, fOff + 128))
  const lowPeakIdx = peakIndexOf(lowBars)
  const lowHighSideMax = Math.max(...lowBars.slice(80))
  assert.ok(lowPeakIdx >= 20 && lowPeakIdx <= 32, `Expected 80 Hz peak on low/left side (20..32), got band ${lowPeakIdx}`)
  assert.ok(lowBars[lowPeakIdx] > 0.55, `Expected strong 80 Hz bass bar > 0.55, got ${lowBars[lowPeakIdx]}`)
  assert.ok(lowHighSideMax < 0.05, `Expected high side silent (< 0.05) during 80 Hz bass tone, got ${lowHighSideMax}`)

  // 3. High tone (10 kHz air/hi-hat, -26 dBFS) plays on the high (right) side while low side stays quiet
  wasm.meter_reset()
  const highRes = feedStereoSine(wasm, { ampL: 0.05, ampR: 0.05, freq: 10000, frames: 30 })
  const highBars = Array.from(highRes.mem.subarray(fOff, fOff + 128))
  const highPeakIdx = peakIndexOf(highBars)
  const highLowSideMax = Math.max(...highBars.slice(0, 64))
  assert.ok(highPeakIdx >= 110 && highPeakIdx <= 122, `Expected 10 kHz peak on high/right side (110..122), got band ${highPeakIdx}`)
  assert.ok(highBars[highPeakIdx] > 0.55, `Expected 10 kHz high-side bar > 0.55 with perceptual tilt, got ${highBars[highPeakIdx]}`)
  assert.ok(highLowSideMax < 0.05, `Expected low side silent (< 0.05) during 10 kHz tone, got ${highLowSideMax}`)

  // 4. Strictly monotonic frequency ordering: lowPeakIdx < midPeakIdx < highPeakIdx
  assert.ok(lowPeakIdx < midPeakIdx && midPeakIdx < highPeakIdx, `Expected low (${lowPeakIdx}) < mid (${midPeakIdx}) < high (${highPeakIdx})`)

  // 5. Quieter signal (-26 dBFS, amp 0.05) yields a noticeably lower peak bar than -12 dBFS
  wasm.meter_reset()
  const quietRes = feedStereoSine(wasm, { ampL: 0.05, ampR: 0.05, freq: 1000, frames: 30 })
  const quietBars = Array.from(quietRes.mem.subarray(fOff, fOff + 128))
  const quietMax = Math.max(...quietBars)
  assert.ok(quietMax > 0.35 && quietMax < midMax - 0.12, `Expected quieter signal peak (${quietMax}) well below -12 dBFS peak (${midMax})`)
})
