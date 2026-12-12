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

function installFakeWebAudio() {
  class FakeAudioNode {
    constructor(context, kind = "node") {
      this.context = context
      this.kind = kind
      this.connections = []
    }
    connect(dest, ...rest) {
      this.connections.push({ dest, rest })
      return dest
    }
    disconnect() {
      this.connections = []
    }
  }

  class FakeAudioDestinationNode extends FakeAudioNode {
    constructor(context) {
      super(context, "destination")
      this.channelCount = 2
      this.maxChannelCount = 2
    }
  }

  class FakeAudioParam {
    constructor(initialValue = 0) {
      this.value = initialValue
      this.lastTarget = initialValue
    }
    setTargetAtTime(val) {
      this.value = val
      this.lastTarget = val
    }
    setValueAtTime(val) {
      this.value = val
      this.lastTarget = val
    }
  }

  class FakeGainNode extends FakeAudioNode {
    constructor(context) {
      super(context, "gain")
      this.gain = new FakeAudioParam(1.0)
      this.channelCount = 2
      this.channelCountMode = "max"
      this.channelInterpretation = "speakers"
    }
  }

  class FakeBiquadFilterNode extends FakeAudioNode {
    constructor(context) {
      super(context, "biquad")
      this.type = "lowpass"
      this.frequency = new FakeAudioParam(350)
      this.Q = new FakeAudioParam(1)
      this.gain = new FakeAudioParam(0)
    }
  }

  class FakeWaveShaperNode extends FakeAudioNode {
    constructor(context) {
      super(context, "waveshaper")
      this.curve = null
      this.oversample = "none"
    }
  }

  class FakeDynamicsCompressorNode extends FakeAudioNode {
    constructor(context) {
      super(context, "compressor")
      this.threshold = new FakeAudioParam(-24)
      this.knee = new FakeAudioParam(30)
      this.ratio = new FakeAudioParam(12)
      this.attack = new FakeAudioParam(0.003)
      this.release = new FakeAudioParam(0.25)
    }
  }

  class FakeSplitterNode extends FakeAudioNode {
    constructor(context, channels) {
      super(context, "splitter")
      this.numberOfOutputs = channels
    }
  }

  class FakeMergerNode extends FakeAudioNode {
    constructor(context, channels) {
      super(context, "merger")
      this.numberOfInputs = channels
    }
  }

  class FakeAudioBuffer {
    constructor(channels, length, sampleRate) {
      this.numberOfChannels = channels
      this.length = length
      this.sampleRate = sampleRate
      this._data = Array.from({ length: channels }, () => new Float32Array(length))
    }
    getChannelData(ch) {
      return this._data[ch]
    }
  }

  class FakeBufferSourceNode extends FakeAudioNode {
    constructor(context) {
      super(context, "buffer-source")
      this.buffer = null
      this.started = false
    }
    start() {
      this.started = true
    }
    stop() {
      this.started = false
    }
  }

  class FakeAnalyserNode extends FakeAudioNode {
    constructor(context) {
      super(context, "analyser")
      this.fftSize = 2048
      this.smoothingTimeConstant = 0.8
      this._samples = new Float32Array(2048)
    }
    getFloatTimeDomainData(target) {
      target.set(this._samples.subarray(0, target.length))
    }
  }

  let nextCtxId = 1
  class FakeAudioContext {
    constructor(opts = {}) {
      this.id = nextCtxId++
      this.sampleRate = opts.sampleRate || 48000
      this.state = "running"
      this.closed = false
      this.destination = new FakeAudioDestinationNode(this)
      this.createdAnalysers = []
      this.createdGains = []
      this.createdFilters = []
      this.createdShapers = []
      this.createdCompressors = []
      this.createdBufferSources = []
      this.currentTime = 0
    }
    resume() {
      this.state = "running"
      return Promise.resolve()
    }
    close() {
      this.closed = true
      this.state = "closed"
      return Promise.resolve()
    }
    createGain() {
      const g = new FakeGainNode(this)
      this.createdGains.push(g)
      return g
    }
    createBiquadFilter() {
      const f = new FakeBiquadFilterNode(this)
      this.createdFilters.push(f)
      return f
    }
    createWaveShaper() {
      const w = new FakeWaveShaperNode(this)
      this.createdShapers.push(w)
      return w
    }
    createDynamicsCompressor() {
      const c = new FakeDynamicsCompressorNode(this)
      this.createdCompressors.push(c)
      return c
    }
    createChannelSplitter(n = 2) {
      return new FakeSplitterNode(this, n)
    }
    createChannelMerger(n = 2) {
      return new FakeMergerNode(this, n)
    }
    createBuffer(channels, length, sampleRate) {
      return new FakeAudioBuffer(channels, length, sampleRate)
    }
    createBufferSource() {
      const s = new FakeBufferSourceNode(this)
      this.createdBufferSources.push(s)
      return s
    }
    createAnalyser() {
      const a = new FakeAnalyserNode(this)
      this.createdAnalysers.push(a)
      return a
    }
  }

  globalThis.window = {
    AudioContext: FakeAudioContext,
    __jykiAudioTapInstalled: false,
    JykiMasterBus: null
  }
  globalThis.AudioNode = FakeAudioNode
  globalThis.AudioDestinationNode = FakeAudioDestinationNode

  return { FakeAudioContext, FakeAudioNode, FakeAudioDestinationNode }
}

const { getJykiMasterBus } = await import("lib/master_audio_bus")
const { TimelineAudioEngine } = await import("lib/timeline_audio_engine")

test("JykiMasterAudioBus.connectNode safely ignores undefined/invalid nodes", () => {
  installFakeWebAudio()
  const bus = getJykiMasterBus()
  assert.doesNotThrow(() => bus.connectNode(undefined))
  assert.doesNotThrow(() => bus.connectNode(null))
  assert.doesNotThrow(() => bus.connectNode({}))
  bus.destroy()
})

test("JykiMasterAudioBus does not clobber an active AudioContext when another AudioContext connects", () => {
  const { FakeAudioContext } = installFakeWebAudio()
  const bus = getJykiMasterBus()

  // Context 1 (e.g. workstation preview / synth) produces live stereo signal
  const ctx1 = bus.ensureContext()
  assert.equal(ctx1.createdAnalysers.length, 2)
  ctx1.createdAnalysers[0]._samples.fill(0.4)
  ctx1.createdAnalysers[1]._samples.fill(-0.25)

  // Context 2 (e.g. another controller creating its own AudioContext) connects to destination with silence
  const ctx2 = new FakeAudioContext()
  const silentGain = ctx2.createGain()
  silentGain.connect(ctx2.destination)

  const samples = bus.readStereoSamples()
  assert.ok(samples, "readStereoSamples should return stereo buffers")
  assert.ok(Math.abs(samples.left[0] - 0.4) < 1e-5, `Expected left signal 0.4 to survive ctx2 connect, got ${samples.left[0]}`)
  assert.ok(Math.abs(samples.right[0] - (-0.25)) < 1e-5, `Expected right signal -0.25 to survive ctx2 connect, got ${samples.right[0]}`)

  // Context 2 starts producing signal too -> both contexts should sum cleanly
  ctx2.createdAnalysers[0]._samples.fill(0.15)
  ctx2.createdAnalysers[1]._samples.fill(0.1)
  const summed = bus.readStereoSamples()
  assert.ok(Math.abs(summed.left[0] - 0.55) < 1e-5, `Expected summed left 0.55, got ${summed.left[0]}`)
  assert.ok(Math.abs(summed.right[0] - (-0.15)) < 1e-5, `Expected summed right -0.15, got ${summed.right[0]}`)

  // Calling connectNode again on ctx1 should NOT create duplicate analyser graphs
  const extraGain = ctx1.createGain()
  bus.connectNode(extraGain)
  assert.equal(ctx1.createdAnalysers.length, 2, "Should reuse existing tap graph per AudioContext")
  bus.destroy()
})

test("JykiMasterAudioBus configures masterInput with explicit stereo upmix for mono sources", () => {
  installFakeWebAudio()
  const bus = getJykiMasterBus()
  const ctx = bus.ensureContext()
  const masterInput = ctx.createdGains[0]
  assert.equal(masterInput.channelCount, 2)
  assert.equal(masterInput.channelCountMode, "explicit")
  assert.equal(masterInput.channelInterpretation, "speakers")
  bus.destroy()
})

test("TimelineAudioEngine reuses shared JykiMasterBus AudioContext and does not close it on destroy", () => {
  installFakeWebAudio()
  const bus = getJykiMasterBus()
  const sharedCtx = bus.ensureContext()

  const engine = new TimelineAudioEngine()
  const engineCtx = engine.ensureContext()
  assert.strictEqual(engineCtx, sharedCtx, "TimelineAudioEngine should share JykiMasterBus AudioContext")

  engine.destroy()
  assert.equal(sharedCtx.closed, false, "Destroying TimelineAudioEngine must not close shared JykiMasterBus context")
  bus.destroy()
})

test("JykiMasterAudioBus syncs Main DSP chain and Master Out channel when synced with project master out, isolates local edits when split, and snaps on re-sync", () => {
  installFakeWebAudio()
  const bus = getJykiMasterBus()
  const ctx = bus.ensureContext()
  const tap = bus.getTapForContext(ctx)

  assert.ok(tap.hpfFilter, "Main DSP should attach HPF BiquadFilterNode")
  assert.ok(tap.lpfFilter, "Main DSP should attach LPF BiquadFilterNode")
  assert.ok(tap.driveShaper, "Main DSP should attach soft-clip WaveShaperNode")
  assert.ok(tap.busCompressor, "Main DSP should attach bus DynamicsCompressorNode")
  assert.ok(tap.masterOutGain, "Master Out channel should attach masterOutGain GainNode")

  // 1. Synced with Project Master Out -> project updates apply live to DSP & Master Out
  assert.equal(bus.isSyncedToProjectMasterOut(), true)
  bus.applyProjectMasterOutState({
    master_volume_db: -3.5,
    master_dsp: {
      enabled: true,
      muted: false,
      hpf_hz: 85,
      lpf_hz: 14500,
      drive: 0.4,
      comp_threshold_db: -18,
      comp_ratio: 4.5
    }
  })

  assert.equal(bus.masterGainDb, -3.5)
  assert.equal(tap.hpfFilter.frequency.value, 85)
  assert.equal(tap.lpfFilter.frequency.value, 14500)
  assert.ok(tap.driveShaper.curve instanceof Float32Array)
  assert.equal(tap.busCompressor.threshold.value, -18)
  assert.equal(tap.busCompressor.ratio.value, 4.5)
  assert.ok(Math.abs(tap.masterOutGain.gain.value - Math.pow(10, -3.5 / 20)) < 1e-4)

  // 2. Creator splits / de-syncs from Project Master Out -> local changes stay local
  bus.setMainDspSynced(false, { broadcast: false })
  assert.equal(bus.isSyncedToProjectMasterOut(), false)

  bus.setMasterGainDb(-9.0, { broadcast: false })
  bus.setMainDspParams({ hpf_hz: 160, drive: 0.0 }, { broadcast: false })
  assert.equal(bus.masterGainDb, -9.0)
  assert.equal(tap.hpfFilter.frequency.value, 160)
  assert.equal(bus.projectMasterState.masterGainDb, -3.5, "Local edits must NOT mutate project master state while de-synced")
  assert.equal(bus.projectMasterState.dsp.hpf_hz, 85)

  // 3. Remote creator updates Project Master Out while local creator is de-synced -> buffered without overriding local bus
  bus.applyProjectMasterOutState({
    master_volume_db: -1.5,
    master_dsp: { hpf_hz: 45, drive: 0.7, comp_threshold_db: -22 }
  })
  assert.equal(bus.masterGainDb, -9.0, "Remote project update must not override de-synced local master out")
  assert.equal(tap.hpfFilter.frequency.value, 160)
  assert.equal(bus.projectMasterState.masterGainDb, -1.5)
  assert.equal(bus.projectMasterState.dsp.hpf_hz, 45)

  // 4. Re-sync with Project Master Out -> immediately snaps live Main DSP & Master Out channel to buffered project state!
  bus.setMainDspSynced(true, { broadcast: false })
  assert.equal(bus.isSyncedToProjectMasterOut(), true)
  assert.equal(bus.masterGainDb, -1.5)
  assert.equal(tap.hpfFilter.frequency.value, 45)
  assert.equal(tap.busCompressor.threshold.value, -22)
  assert.ok(Math.abs(tap.masterOutGain.gain.value - Math.pow(10, -1.5 / 20)) < 1e-4)

  bus.destroy()
})

test("JykiMasterAudioBus hooks up 3-band EQ, Mid/Side stereo width, backend Rust+C curve/telemetry, live capture, and audition", () => {
  installFakeWebAudio()
  const bus = getJykiMasterBus()
  try {
    const ctx = bus.ensureContext()
    const tap = bus.getTapForContext(ctx)

    // Verify extended frontend DSP nodes exist
    assert.ok(tap.lowShelfFilter, "Main DSP should attach lowShelfFilter BiquadFilterNode")
    assert.ok(tap.midPeakFilter, "Main DSP should attach midPeakFilter BiquadFilterNode")
    assert.ok(tap.highShelfFilter, "Main DSP should attach highShelfFilter BiquadFilterNode")
    assert.ok(tap.msMatrix, "Main DSP should attach Mid/Side stereo width matrix")
    assert.ok(tap.makeupGain, "Main DSP should attach bus compressor makeupGain GainNode")

    // Apply extended mastering DSP parameters
    bus.setMainDspParams({
      enabled: true,
      low_shelf_db: 3.5,
      mid_peak_db: -2.5,
      mid_peak_hz: 950,
      mid_peak_q: 1.8,
      high_shelf_db: 4.0,
      drive: 0.5,
      stereo_width: 0.0,
      comp_attack_ms: 15.0,
      comp_release_ms: 250.0,
      makeup_gain_db: 3.0
    }, { broadcast: false })

    assert.equal(tap.lowShelfFilter.gain.value, 3.5)
    assert.equal(tap.midPeakFilter.gain.value, -2.5)
    assert.equal(tap.midPeakFilter.frequency.value, 950)
    assert.equal(tap.midPeakFilter.Q.value, 1.8)
    assert.equal(tap.highShelfFilter.gain.value, 4.0)
    assert.ok(Math.abs(tap.msMatrix.ll.gain.value - 0.5) < 1e-4, "Width=0 mono folddown should set L->L gain to 0.5")
    assert.ok(Math.abs(tap.msMatrix.rl.gain.value - 0.5) < 1e-4, "Width=0 mono folddown should set R->L gain to 0.5")
    assert.ok(Math.abs(tap.busCompressor.attack.value - 0.015) < 1e-4)
    assert.ok(Math.abs(tap.busCompressor.release.value - 0.25) < 1e-4)
    assert.ok(Math.abs(tap.makeupGain.gain.value - Math.pow(10, 3.0 / 20)) < 1e-4)

    // Hook up backend Rust+C DSP spec -> injects backend waveshaper curve & telemetry into frontend bus
    const backendCurve = Array.from({ length: 64 }, (_, i) => Math.tanh(((i * 2) / 63 - 1) * 4) / Math.tanh(4))
    bus.applyBackendDspSpec({
      engine: { backend: "native_rust_c", stack: "Ruby -> Rust -> C23" },
      telemetry: { out_lufs: -11.4, gain_reduction_db: -3.2, process_time_us: 38.5 },
      frontend_hookup: {
        engine_backend: "native_rust_c",
        waveshaper_curve: backendCurve,
        process_time_us: 38.5
      }
    })

    const state = bus.getState()
    assert.equal(state.backendHookupEnabled, true)
    assert.equal(state.backendDsp.connected, true)
    assert.equal(state.backendDsp.engine.backend, "native_rust_c")
    assert.equal(state.backendDsp.telemetry.out_lufs, -11.4)
    assert.equal(tap.driveShaper.curve.length, 64, "Frontend WaveShaperNode should receive the exact backend Rust+C curve")

    // Capture live stereo frame from active analysers
    ctx.createdAnalysers[0]._samples.fill(0.32)
    ctx.createdAnalysers[1]._samples.fill(-0.18)
    const captured = bus.captureLiveStereoFrame(256)
    assert.equal(captured.left.length, 256)
    assert.equal(captured.right.length, 256)
    assert.equal(captured.hasSignal, true)
    assert.ok(Math.abs(captured.left[0] - 0.32) < 1e-4)

    // Audition backend-rendered stereo buffer plays cleanly through AudioBufferSourceNode
    const played = bus.auditionStereoBuffer(
      Array.from({ length: 256 }, () => 0.25),
      Array.from({ length: 256 }, () => -0.25),
      48000
    )
    assert.equal(played, true)
    assert.equal(ctx.createdBufferSources.length, 1)
    assert.equal(ctx.createdBufferSources[0].started, true)
  } finally {
    bus.destroy()
  }
})
