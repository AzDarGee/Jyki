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

  class FakeGainNode extends FakeAudioNode {
    constructor(context) {
      super(context, "gain")
      this.gain = { value: 1.0, setTargetAtTime() {}, setValueAtTime() {} }
      this.channelCount = 2
      this.channelCountMode = "max"
      this.channelInterpretation = "speakers"
    }
  }

  class FakeSplitterNode extends FakeAudioNode {
    constructor(context, channels) {
      super(context, "splitter")
      this.numberOfOutputs = channels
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
    createChannelSplitter(n = 2) {
      return new FakeSplitterNode(this, n)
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
})

test("JykiMasterAudioBus configures masterInput with explicit stereo upmix for mono sources", () => {
  installFakeWebAudio()
  const bus = getJykiMasterBus()
  const ctx = bus.ensureContext()
  const masterInput = ctx.createdGains[0]
  assert.equal(masterInput.channelCount, 2)
  assert.equal(masterInput.channelCountMode, "explicit")
  assert.equal(masterInput.channelInterpretation, "speakers")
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
})
