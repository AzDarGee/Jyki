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

const geom = await import("lib/timeline_geometry")
const sceneMod = await import("lib/timeline_scene")
const renderMod = await import("lib/timeline_renderers")
const recorderMod = await import("lib/timeline_recorder")

test("coordinate transforms barToX / xToBar respect zoom and horizontal scrollX", () => {
  assert.equal(geom.pixelsPerBar(100), 68)
  assert.equal(geom.pixelsPerBar(200), 136)
  assert.equal(geom.barToX(1.0, 100, 0), 0)
  assert.equal(geom.barToX(3.0, 100, 0), 136)
  assert.equal(geom.barToX(3.0, 100, 50), 86)
  assert.ok(Math.abs(geom.xToBar(86, 100, 50) - 3.0) < 1e-6)
  assert.equal(geom.xToBar(-200, 100, 0), 1.0)
})

test("snapBar supports free cursor mode, quantized grid, Alt bypass, and magnetic snap to playhead", () => {
  const free = geom.snapBar(3.3712, { snapEnabled: false, gridStepBars: 0.25 })
  assert.equal(free.bar, 3.3712)
  assert.equal(free.snappedToPlayhead, false)

  const snapped = geom.snapBar(3.37, { snapEnabled: true, gridStepBars: 0.25 })
  assert.equal(snapped.bar, 3.25)

  const bypassed = geom.snapBar(3.37, { snapEnabled: true, gridStepBars: 0.25, bypassSnap: true })
  assert.equal(bypassed.bar, 3.37)

  const magnetic = geom.snapBar(4.32, {
    snapEnabled: true,
    gridStepBars: 1.0,
    playheadBar: 4.28,
    magneticPx: 14,
    ppb: 68
  })
  assert.equal(magnetic.bar, 4.28)
  assert.equal(magnetic.snappedToPlayhead, true)
})

test("timecode and musical position formatting", () => {
  assert.equal(geom.formatBarBeat(1.0, 4), "1.1")
  assert.equal(geom.formatBarBeat(3.5, 4), "3.3")
  assert.equal(geom.formatDetailedPosition(2.25, 4), "2.2.00")
  // At 120 BPM, 4/4 -> 1 bar = 2.0 seconds -> Bar 4.0 = 6.0s
  assert.ok(Math.abs(geom.barToSeconds(4.0, 120, 4) - 6.0) < 1e-6)
  assert.ok(Math.abs(geom.secondsToBars(6.0, 120, 4) - 3.0) < 1e-6)
  assert.equal(geom.formatTimecode(65.42), "01:05.42")
})

test("parseMidiArrayBuffer parses real Standard MIDI File notes and duration", () => {
  // Build a real SMF Format 0 binary with 2 notes (C4=60 for 1 beat, E4=64 for 1 beat) at 480 TPQ
  const bytes = [
    // MThd header (length 6, format 0, 1 track, 480 TPQ = 0x01E0)
    0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06,
    0x00, 0x00, 0x00, 0x01, 0x01, 0xe0,
    // MTrk header (length 23)
    0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x17,
    // delta=0, Note On ch0 pitch=60 vel=100
    0x00, 0x90, 60, 100,
    // delta=480 (VLQ: 0x83 0x60), Note Off ch0 pitch=60 vel=0
    0x83, 0x60, 0x80, 60, 0,
    // delta=0, Note On ch0 pitch=64 vel=110
    0x00, 0x90, 64, 110,
    // delta=480 (VLQ: 0x83 0x60), running status Note On vel=0 (= Note Off)
    0x83, 0x60, 64, 0,
    // delta=0, End of Track meta event
    0x00, 0xff, 0x2f, 0x00
  ]
  const buf = new Uint8Array(bytes).buffer
  const parsed = geom.parseMidiArrayBuffer(buf, 4)
  assert.equal(parsed.ticksPerBeat, 480)
  assert.equal(parsed.notes.length, 2)
  assert.equal(parsed.notes[0].pitch, 60)
  assert.equal(parsed.notes[0].startBeat, 0)
  assert.equal(parsed.notes[0].durationBeats, 1)
  assert.equal(parsed.notes[1].pitch, 64)
  assert.equal(parsed.notes[1].startBeat, 1)
  assert.equal(parsed.notes[1].durationBeats, 1)
  assert.equal(parsed.durationBars, 0.5)
})

test("extractWaveformPeaks extracts normalized peak bins from stereo audio buffer", () => {
  const len = 4096
  const left = new Float32Array(len)
  const right = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    left[i] = Math.sin((i / len) * Math.PI * 16) * 0.8
    right[i] = Math.cos((i / len) * Math.PI * 8) * 0.4
  }
  const fakeBuffer = {
    numberOfChannels: 2,
    length: len,
    getChannelData: (ch) => (ch === 0 ? left : right)
  }
  const peaks = geom.extractWaveformPeaks(fakeBuffer, 64)
  assert.equal(peaks.length, 64)
  assert.ok(peaks.some((v) => v > 0.7))
  assert.ok(peaks.every((v) => v >= 0 && v <= 1.0))
})

test("hitTestTimeline detects loop handles, markers, ruler, automation nodes, clip edges, fades, and empty lanes", () => {
  const tracks = [
    {
      id: 1,
      kind: "audio",
      clips: [
        { id: "c1", title: "Sample", startBar: 2.0, lengthBars: 3.0, fadeInBars: 0.5, fadeOutBars: 0.5 }
      ],
      automation: [
        { bar: 1.5, value: 0.5 }
      ]
    }
  ]
  const state = {
    rulerHeight: 28,
    laneHeight: 68,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    tracks,
    autoLanes: true,
    loopStartBar: 1.0,
    loopEndBar: 5.0,
    markers: [ { id: "m1", bar: 3.0, label: "Drop" } ],
    selectedClipIds: new Set([ "c1" ])
  }

  assert.equal(geom.hitTestTimeline(2, 5, state).kind, "loop-start")
  assert.equal(geom.hitTestTimeline(4 * 68, 5, state).kind, "loop-end")
  assert.equal(geom.hitTestTimeline(2 * 68, 5, state).kind, "loop-body")
  assert.equal(geom.hitTestTimeline(2 * 68 + 10, 18, state).kind, "marker")
  assert.equal(geom.hitTestTimeline(6 * 68, 18, state).kind, "ruler")

  // Clip 1 starts at bar 2.0 (x=68), ends at bar 5.0 (x=272), lane top=28, clipTop=31
  assert.equal(geom.hitTestTimeline(70, 60, state).kind, "clip-trim-left")
  assert.equal(geom.hitTestTimeline(269, 60, state).kind, "clip-trim-right")
  assert.equal(geom.hitTestTimeline(150, 60, state).kind, "clip-body")
  // Fade-in handle at x = 68 + 0.5*68 = 102, y = 31 + 17 = 48
  assert.equal(geom.hitTestTimeline(102, 48, state).kind, "clip-fade-in")
  // Empty lane at bar 7.0 (x=408)
  assert.equal(geom.hitTestTimeline(408, 60, state).kind, "lane-empty")
})

test("TimelineScene compiles unified WebGPU/WebGL2/Canvas2D instance buffer and renders on Canvas2D", () => {
  const scene = new sceneMod.TimelineScene(512)
  const theme = sceneMod.resolveThemeTokens(null)
  const peaks = new Float32Array(64).fill(0.65)
  const state = {
    width: 900,
    height: 360,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    beatsPerBar: 4,
    totalBars: 32,
    tracks: [
      {
        id: 1,
        name: "01. Audio",
        kind: "audio",
        waveStyle: "sub808",
        clips: [
          {
            id: "c1",
            title: "Uploaded.wav",
            kind: "audio",
            startBar: 1.5,
            lengthBars: 4.0,
            naturalLengthBars: 2.0,
            loopEnabled: true,
            fadeInBars: 0.25,
            fadeOutBars: 0.25,
            gainDb: 0,
            peaks,
            tint: "#14b8a6",
            bg: "rgba(18, 45, 43, 0.58)",
            border: "#1f5c54"
          }
        ],
        automation: [ { bar: 1.0, value: 0.4 }, { bar: 4.0, value: 0.8 } ]
      },
      {
        id: 2,
        name: "02. MIDI",
        kind: "midi",
        clips: [
          {
            id: "c2",
            title: "Pattern.mid",
            kind: "midi",
            startBar: 2.0,
            lengthBars: 2.0,
            midiNotes: [ { pitch: 60, startBeat: 0, durationBeats: 1, velocity: 0.9 } ],
            midiMinPitch: 48,
            midiMaxPitch: 72,
            tint: "#f59e0b",
            bg: "rgba(48, 30, 20, 0.58)",
            border: "#6b3e23"
          }
        ],
        automation: []
      }
    ],
    selectedTrackId: 1,
    selectedClipIds: new Set([ "c1" ]),
    autoLanes: true,
    loopEnabled: true,
    loopStartBar: 1.0,
    loopEndBar: 9.0,
    markers: [ { id: "m1", bar: 1.0, label: "Intro", color: "#f59e0b" } ],
    dropPreview: { trackIndex: 1, startBar: 4.25, lengthBars: 2.0, title: "Bass.wav", kind: "audio", snappedToPlayhead: true },
    razorPreview: { trackIndex: 0, bar: 3.0 },
    marqueeRect: { x1: 20, y1: 40, x2: 120, y2: 120 },
    tooltip: { x: 150, y: 60, text: "CURSOR 4.2.00" },
    activeTool: "razor"
  }

  sceneMod.buildTimelineScene(scene, state, theme)
  assert.ok(scene.instanceCount > 100, `Expected >100 GPU instances, got ${scene.instanceCount}`)
  assert.ok(scene.texts.length >= 8, `Expected >=8 text draw calls, got ${scene.texts.length}`)

  // Verify all 4 primitive types (rect, circle, line, triangle) are emitted in painter's order
  const shapeTypes = new Set()
  for (let i = 0; i < scene.instanceCount; i++) {
    shapeTypes.add(scene.instances[i * sceneMod.INSTANCE_FLOATS + 7])
  }
  assert.ok(shapeTypes.has(sceneMod.SHAPE_RECT))
  assert.ok(shapeTypes.has(sceneMod.SHAPE_CIRCLE))
  assert.ok(shapeTypes.has(sceneMod.SHAPE_LINE))
  assert.ok(shapeTypes.has(sceneMod.SHAPE_TRIANGLE))

  // Verify Canvas2D renderer runs full & text overlay passes cleanly
  const ops = []
  const mockCtx = {
    canvas: { width: 1800, height: 720 },
    save: () => ops.push("save"),
    restore: () => ops.push("restore"),
    setTransform: () => {},
    clearRect: () => ops.push("clearRect"),
    fillRect: () => ops.push("fillRect"),
    beginPath: () => {},
    roundRect: () => {},
    rect: () => {},
    clip: () => {},
    arc: () => ops.push("arc"),
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => ops.push("fill"),
    stroke: () => ops.push("stroke"),
    fillText: (t) => ops.push(`text:${t}`)
  }

  const c2d = new renderMod.Canvas2dTimelineRenderer()
  assert.equal(c2d.renderFull(mockCtx, 2, scene), true)
  assert.ok(ops.some((o) => o.startsWith("text:1.1")))
  assert.ok(ops.some((o) => o.includes("CURSOR 4.2.00")))

  ops.length = 0
  assert.equal(c2d.renderTextOverlay(mockCtx, 2, scene), true)
  assert.ok(ops.includes("clearRect"))
  assert.ok(ops.some((o) => o.startsWith("text:Intro")))
})

test("infinite zoom math, adaptive bar stride, and O(viewport) scene compilation at extreme scales", () => {
  // Unbounded zoom well below 25% and well above 400%
  assert.ok(Math.abs(geom.pixelsPerBar(5) - 3.4) < 1e-6)
  assert.ok(Math.abs(geom.pixelsPerBar(1000) - 680) < 1e-6)
  assert.ok(Math.abs(geom.pixelsPerBar(25000) - 17000) < 1e-6)

  assert.equal(geom.formatZoomLabel(0.5), "0.5%")
  assert.equal(geom.formatZoomLabel(4.2), "4.2%")
  assert.equal(geom.formatZoomLabel(100), "100%")
  assert.equal(geom.formatZoomLabel(12500), "12.5k%")

  // Logarithmic slider round-trip around 100%
  const slider100 = geom.zoomToSliderValue(100)
  assert.ok(Math.abs(geom.sliderValueToZoom(slider100) - 100) <= 5)

  // Adaptive stride keeps grid O(viewport) even at 0.05% zoom (0.034 px/bar)
  const strideLow = geom.computeBarGridStride(geom.pixelsPerBar(0.05))
  assert.ok(strideLow.barStride >= 256)
  assert.ok(strideLow.labelStride >= strideLow.barStride)

  // Scene renders bar 5000+ infinitely without capping at totalBars=32
  const scene = new sceneMod.TimelineScene(1024)
  const theme = sceneMod.resolveThemeTokens(null)
  const scrollAtBar5000 = (5000 - 1) * geom.pixelsPerBar(100)
  sceneMod.buildTimelineScene(scene, {
    width: 900,
    height: 300,
    zoom: 100,
    scrollX: scrollAtBar5000,
    scrollY: 0,
    totalBars: 32,
    tracks: [ { id: 1, name: "T1", kind: "audio", clips: [], automation: [] } ]
  }, theme)
  assert.ok(scene.texts.some((t) => t.text === "5001.1"), "Ruler should render bars infinitely past totalBars")

  // Extreme zoom-out (0.05%) stays fast with bounded primitive count
  sceneMod.buildTimelineScene(scene, {
    width: 900,
    height: 300,
    zoom: 0.05,
    scrollX: 0,
    scrollY: 0,
    totalBars: 32,
    tracks: [ { id: 1, name: "T1", kind: "audio", clips: [], automation: [] } ]
  }, theme)
  assert.ok(scene.instanceCount < 2000, `Expected bounded instances at extreme zoom-out, got ${scene.instanceCount}`)
})

test("hitTestTimeline detects marker inline delete button when marker is hovered or selected", () => {
  const marker = { id: "m1", bar: 3.0, label: "Drop" }
  const rect = geom.getMarkerFlagRect(marker, 100, 0, true)
  assert.ok(rect.deleteX !== null)

  const state = {
    rulerHeight: 28,
    laneHeight: 68,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    tracks: [],
    markers: [ marker ],
    hoveredMarkerId: "m1"
  }

  assert.equal(geom.hitTestTimeline(rect.flagX + 8, 17, state).kind, "marker")
  assert.equal(geom.hitTestTimeline(rect.deleteX + 6, 17, state).kind, "marker-delete")
})

test("hitTestTimeline distinguishes clip header vs clip range-select body and active clipSelection handles", () => {
  const tracks = [
    {
      id: 1,
      kind: "audio",
      clips: [
        { id: "c1", title: "Vocal", startBar: 2.0, lengthBars: 4.0, naturalLengthBars: 2.0 }
      ],
      automation: []
    }
  ]
  const clipSelection = { clipId: "c1", trackId: 1, trackIndex: 0, startBar: 3.0, endBar: 4.5 }
  const state = {
    rulerHeight: 28,
    laneHeight: 68,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    tracks,
    autoLanes: false,
    selectedClipIds: new Set([ "c1" ]),
    clipSelection
  }

  // Header strip is y = 31..46 (clipTop=31, headerH=15)
  const headerHit = geom.hitTestTimeline(150, 38, state)
  assert.equal(headerHit.kind, "clip-body")
  assert.equal(headerHit.subZone, "header")

  // Lower body is y >= 46 -> range selection zone
  const bodyHit = geom.hitTestTimeline(150, 62, state)
  assert.equal(bodyHit.kind, "clip-body")
  assert.equal(bodyHit.subZone, "range")

  // Left and right boundary handles of clipSelection (bar 3.0 = x 136, bar 4.5 = x 238)
  assert.equal(geom.hitTestTimeline(136, 62, state).kind, "clip-range-start")
  assert.equal(geom.hitTestTimeline(238, 62, state).kind, "clip-range-end")
})

test("computeAbletonLoopLayout calculates repeat cycles and loop seam offsets when clip is stretched past natural length", () => {
  const layout = geom.computeAbletonLoopLayout({
    lengthBars: 7.0,
    naturalLengthBars: 2.0,
    sourceOffsetBars: 0.5,
    loopEnabled: true
  })
  assert.equal(layout.isLooping, true)
  assert.equal(layout.naturalBars, 2.0)
  assert.equal(layout.repeatCount, 3.5)
  // First seam at 2.0 - 0.5 = 1.5, then 3.5, 5.5
  assert.deepEqual(layout.seamOffsets, [ 1.5, 3.5, 5.5 ])

  // Auto-detects looping even if loopEnabled flag wasn't set yet when stretched past naturalLengthBars
  const autoLayout = geom.computeAbletonLoopLayout({
    lengthBars: 5.0,
    naturalLengthBars: 2.0,
    sourceOffsetBars: 0,
    loopEnabled: false
  })
  assert.equal(autoLayout.isLooping, true)
  assert.deepEqual(autoLayout.seamOffsets, [ 2.0, 4.0 ])
})

test("buildTimelineScene renders clipSelection highlight, hover range guide, multi-selected tracks, and Ableton loop notches", () => {
  const scene = new sceneMod.TimelineScene(1024)
  const theme = sceneMod.resolveThemeTokens(null)
  const state = {
    width: 900,
    height: 300,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    beatsPerBar: 4,
    totalBars: 16,
    tracks: [
      {
        id: 1,
        name: "01. Loop Audio",
        kind: "audio",
        waveStyle: "sub808",
        clips: [
          {
            id: "c1",
            title: "Stretched Loop",
            kind: "audio",
            startBar: 1.0,
            lengthBars: 6.0,
            naturalLengthBars: 2.0,
            sourceOffsetBars: 0,
            loopEnabled: true,
            tint: "#14b8a6",
            bg: "rgba(18, 45, 43, 0.58)",
            border: "#1f5c54"
          }
        ],
        automation: []
      },
      {
        id: 2,
        name: "02. MIDI Loop",
        kind: "midi",
        clips: [
          {
            id: "c2",
            title: "MIDI Pattern",
            kind: "midi",
            startBar: 1.0,
            lengthBars: 6.0,
            naturalLengthBars: 2.0,
            loopEnabled: true,
            tint: "#f59e0b",
            bg: "rgba(48, 30, 20, 0.58)",
            border: "#6b3e23"
          }
        ],
        automation: []
      }
    ],
    selectedTrackId: 1,
    selectedTrackIds: new Set([ 1, 2 ]),
    selectedClipIds: new Set([ "c1" ]),
    hoveredClipId: "c1",
    hoveredClipRange: { clipId: "c1", trackIndex: 0, bar: 2.5 },
    clipSelection: { clipId: "c1", trackId: 1, trackIndex: 0, startBar: 2.0, endBar: 3.5 }
  }

  sceneMod.buildTimelineScene(scene, state, theme)
  assert.ok(scene.instanceCount > 100)
  assert.ok(scene.texts.some((t) => t.text.includes("↻ 3×")), "Stretched clip should show loop repeat count")
  assert.ok(scene.texts.some((t) => t.text.includes("1.50b")), "Selected clip portion should render duration badge")
})

test("hitTestTimeline and buildTimelineScene support multi-clip overlapped clipSelection ranges", () => {
  const tracks = [
    {
      id: 1,
      name: "01. Audio",
      kind: "audio",
      clips: [ { id: "c1", title: "Kick", kind: "audio", startBar: 1.0, lengthBars: 4.0 } ],
      automation: []
    },
    {
      id: 2,
      name: "02. MIDI",
      kind: "midi",
      clips: [ { id: "c2", title: "Keys", kind: "midi", startBar: 2.0, lengthBars: 5.0 } ],
      automation: []
    }
  ]
  const clipSelection = {
    clipId: "c1",
    trackId: 1,
    trackIndex: 0,
    startBar: 2.5,
    endBar: 5.5,
    ranges: [
      { clipId: "c1", trackId: 1, trackIndex: 0, startBar: 2.5, endBar: 5.0 },
      { clipId: "c2", trackId: 2, trackIndex: 1, startBar: 3.0, endBar: 5.5 }
    ]
  }
  const state = {
    width: 900,
    height: 300,
    rulerHeight: 28,
    laneHeight: 68,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    beatsPerBar: 4,
    totalBars: 16,
    tracks,
    autoLanes: false,
    selectedClipIds: new Set([ "c1", "c2" ]),
    clipSelection
  }

  // Track 2 clip (laneTop = 28 + 68 = 96, range zone y = 130) start handle at bar 3.0 (x = 136), end at bar 5.5 (x = 306)
  assert.equal(geom.hitTestTimeline(136, 130, state).kind, "clip-range-start")
  assert.equal(geom.hitTestTimeline(306, 130, state).kind, "clip-range-end")

  const scene = new sceneMod.TimelineScene(1024)
  const theme = sceneMod.resolveThemeTokens(null)
  sceneMod.buildTimelineScene(scene, state, theme)
  const durationBadges = scene.texts.filter((t) => t.text === "2.50b")
  assert.equal(durationBadges.length, 2, "Both selected clips should render their exact 2.50b overlapped range badge")
})

test("hitTestTimeline detects golden playhead handle vs independent ruler click and buildTimelineScene renders separate editCursorBar and live activeRecording waveform", () => {
  const state = {
    rulerHeight: 28,
    laneHeight: 68,
    zoom: 100,
    scrollX: 0,
    scrollY: 0,
    tracks: [
      { id: 1, name: "01. Armed Mic", kind: "audio", armed: true, clips: [], automation: [] }
    ],
    autoLanes: false,
    playheadBar: 3.0 // x = (3.0 - 1.0) * 68 = 136
  }

  assert.equal(geom.hitTestTimeline(136, 8, state).kind, "playhead-handle")
  assert.equal(geom.hitTestTimeline(340, 16, state).kind, "ruler")

  const scene = new sceneMod.TimelineScene(1024)
  const theme = sceneMod.resolveThemeTokens(null)
  sceneMod.buildTimelineScene(
    scene,
    {
      width: 800,
      height: 220,
      zoom: 100,
      scrollX: 0,
      scrollY: 0,
      beatsPerBar: 4,
      totalBars: 16,
      tracks: state.tracks,
      playheadBar: 2.5,
      editCursorBar: 6.0,
      activeRecording: {
        startBar: 1.5,
        endBar: 3.25,
        trackIds: [ 1 ],
        livePeaks: [ 0.2, 0.55, 0.85, 0.4, 0.72 ],
        inputSource: "mic"
      }
    },
    theme
  )

  assert.ok(scene.texts.some((t) => t.text === "6.1"), "Separated edit cursor should display its bar.beat badge")
  assert.ok(scene.texts.some((t) => t.text.includes("● REC [MIC]")), "Live recording clip should render on armed track")
})

test("encodePcmToWav produces valid 16-bit PCM RIFF/WAVE binary buffer", () => {
  const sampleRate = 48000
  const samples = new Float32Array(480)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5
  }

  const wavBuf = recorderMod.encodePcmToWav(samples, sampleRate)
  assert.equal(wavBuf.byteLength, 44 + samples.length * 2)

  const view = new DataView(wavBuf)
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))
  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11))
  const fmt = String.fromCharCode(view.getUint8(12), view.getUint8(13), view.getUint8(14), view.getUint8(15))
  const dataTag = String.fromCharCode(view.getUint8(36), view.getUint8(37), view.getUint8(38), view.getUint8(39))

  assert.equal(riff, "RIFF")
  assert.equal(wave, "WAVE")
  assert.equal(fmt, "fmt ")
  assert.equal(dataTag, "data")
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), sampleRate)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), samples.length * 2)
})
