// Pure DAW Timeline Geometry, Color Parsing, Snapping, Hit-Testing & SMF MIDI Parser
// Shared across WebGPU (WGSL), WebGL2 (GLSL3), Canvas2D, and Web Audio engines.

const COLOR_CACHE = new Map()

export function parseCssColor(raw, fallback = [ 0.05, 0.05, 0.05, 1.0 ]) {
  if (!raw || typeof raw !== "string") return fallback
  const key = raw.trim()
  if (COLOR_CACHE.has(key)) return COLOR_CACHE.get(key)

  let parsed = fallback
  if (key.startsWith("#")) {
    const hex = key.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16) / 255
      const g = parseInt(hex[1] + hex[1], 16) / 255
      const b = parseInt(hex[2] + hex[2], 16) / 255
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1.0
      parsed = [ r, g, b, a ]
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255
      const g = parseInt(hex.slice(2, 4), 16) / 255
      const b = parseInt(hex.slice(4, 6), 16) / 255
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1.0
      parsed = [ r, g, b, a ]
    }
  } else if (key.startsWith("rgb")) {
    const m = key.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i)
    if (m) {
      const r = Math.min(255, Math.max(0, Number(m[1]))) / 255
      const g = Math.min(255, Math.max(0, Number(m[2]))) / 255
      const b = Math.min(255, Math.max(0, Number(m[3]))) / 255
      let a = 1.0
      if (m[4] !== undefined) {
        a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4])
      }
      parsed = [ r, g, b, Math.min(1, Math.max(0, Number.isFinite(a) ? a : 1.0)) ]
    }
  }

  if (COLOR_CACHE.size > 512) COLOR_CACHE.clear()
  COLOR_CACHE.set(key, parsed)
  return parsed
}

export function withAlpha(rgba, alpha) {
  return [ rgba[0], rgba[1], rgba[2], Math.min(1, Math.max(0, alpha)) ]
}

export const MIN_ZOOM = 0.01
export const MAX_ZOOM = 1000000
const SLIDER_MIN_ZOOM = 5
const SLIDER_MAX_ZOOM = 2000

export function clampZoom(zoom = 100) {
  const num = Number(zoom)
  if (!Number.isFinite(num) || num <= 0) return 100
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, num))
}

export function formatZoomLabel(zoom = 100) {
  const z = clampZoom(zoom)
  if (z < 1) return `${Number(z.toFixed(2))}%`
  if (z < 10) return `${Number(z.toFixed(1))}%`
  if (z >= 10000) return `${Number((z / 1000).toFixed(1))}k%`
  return `${Math.round(z)}%`
}

export function zoomToSliderValue(zoom = 100) {
  const clamped = Math.max(SLIDER_MIN_ZOOM, Math.min(SLIDER_MAX_ZOOM, clampZoom(zoom)))
  const minLog = Math.log(SLIDER_MIN_ZOOM)
  const maxLog = Math.log(SLIDER_MAX_ZOOM)
  return Math.round(((Math.log(clamped) - minLog) / (maxLog - minLog)) * 1000)
}

export function sliderValueToZoom(sliderVal = 500) {
  const t = Math.max(0, Math.min(1, Number(sliderVal) / 1000))
  const minLog = Math.log(SLIDER_MIN_ZOOM)
  const maxLog = Math.log(SLIDER_MAX_ZOOM)
  const raw = Math.exp(minLog + t * (maxLog - minLog))
  if (raw < 10) return Number(raw.toFixed(1))
  if (raw < 100) return Math.round(raw)
  return Math.round(raw / 5) * 5
}

export function computeBarGridStride(ppb) {
  const safePpb = Math.max(0.0001, Number(ppb) || 68)
  let barStride = 1
  while (barStride * safePpb < 10) {
    barStride *= 2
  }
  let labelStride = barStride
  while (labelStride * safePpb < 56) {
    labelStride *= 2
  }
  return { barStride, labelStride }
}

export function getMarkerFlagRect(marker, zoom = 100, scrollX = 0, showDeleteBtn = false) {
  const mx = Math.floor(barToX(marker.bar, zoom, scrollX))
  const label = (marker.label || "M").slice(0, 12)
  const flagX = mx + 22
  const textW = Math.max(30, label.length * 5.6 + 8)
  const deleteW = showDeleteBtn ? 14 : 0
  const flagW = textW + deleteW
  const flagY = 11
  const flagH = 13
  return {
    mx,
    label,
    flagX,
    flagY,
    flagW,
    flagH,
    textW,
    deleteX: showDeleteBtn ? flagX + textW : null,
    deleteW
  }
}

export function pixelsPerBar(zoom = 100) {
  return 68 * (clampZoom(zoom) / 100)
}

export function barToX(bar, zoom = 100, scrollX = 0) {
  return (bar - 1.0) * pixelsPerBar(zoom) - (scrollX || 0)
}

export function xToBar(x, zoom = 100, scrollX = 0) {
  const ppb = pixelsPerBar(zoom)
  return Math.max(1.0, 1.0 + (x + (scrollX || 0)) / ppb)
}

export function snapBar(rawBar, options = {}) {
  const {
    snapEnabled = true,
    gridStepBars = 0.25,
    bypassSnap = false,
    playheadBar = null,
    magneticPx = 0,
    ppb = 68,
    minBar = 1.0
  } = options

  const clamped = Math.max(minBar, rawBar)

  if (magneticPx > 0 && typeof playheadBar === "number" && Number.isFinite(playheadBar)) {
    const distPx = Math.abs((clamped - playheadBar) * ppb)
    if (distPx <= magneticPx) {
      return {
        bar: Math.max(minBar, Number(playheadBar.toFixed(4))),
        snappedToPlayhead: true
      }
    }
  }

  if (!snapEnabled || bypassSnap || !gridStepBars || gridStepBars <= 0) {
    return {
      bar: Math.max(minBar, Number(clamped.toFixed(4))),
      snappedToPlayhead: false
    }
  }

  const steps = Math.round((clamped - 1.0) / gridStepBars)
  const snapped = Math.max(minBar, 1.0 + steps * gridStepBars)
  return {
    bar: Number(snapped.toFixed(4)),
    snappedToPlayhead: false
  }
}

export function formatBarBeat(bar, beatsPerBar = 4) {
  const safeBar = Math.max(1.0, Number(bar) || 1.0)
  const bpb = Math.max(1, Number(beatsPerBar) || 4)
  const barInt = Math.floor(safeBar)
  const beatInt = Math.min(bpb, Math.floor((safeBar - barInt) * bpb) + 1)
  return `${barInt}.${beatInt}`
}

export function formatDetailedPosition(bar, beatsPerBar = 4) {
  const safeBar = Math.max(1.0, Number(bar) || 1.0)
  const bpb = Math.max(1, Number(beatsPerBar) || 4)
  const barInt = Math.floor(safeBar)
  const beatFloat = (safeBar - barInt) * bpb
  const beatInt = Math.min(bpb, Math.floor(beatFloat) + 1)
  const sub = Math.min(99, Math.floor((beatFloat - Math.floor(beatFloat)) * 100))
  return `${barInt}.${beatInt}.${String(sub).padStart(2, "0")}`
}

export function barToSeconds(bar, bpm = 128, beatsPerBar = 4) {
  const safeBpm = Math.max(20, Number(bpm) || 128)
  const bpb = Math.max(1, Number(beatsPerBar) || 4)
  const elapsedBars = Math.max(0, (Number(bar) || 1.0) - 1.0)
  return (elapsedBars * bpb * 60.0) / safeBpm
}

export function secondsToBars(seconds, bpm = 128, beatsPerBar = 4) {
  const safeBpm = Math.max(20, Number(bpm) || 128)
  const bpb = Math.max(1, Number(beatsPerBar) || 4)
  const sec = Math.max(0, Number(seconds) || 0)
  return (sec * safeBpm) / (60.0 * bpb)
}

export function formatTimecode(seconds) {
  const totalSec = Math.max(0, Number(seconds) || 0)
  const mins = Math.floor(totalSec / 60)
  const secs = Math.floor(totalSec % 60)
  const centis = Math.floor((totalSec - Math.floor(totalSec)) * 100)
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`
}

export function evaluateAutomationAtBar(points, bar) {
  if (!Array.isArray(points) || points.length === 0) return 0.75
  if (bar <= points[0].bar) return points[0].value
  const last = points[points.length - 1]
  if (bar >= last.bar) return last.value

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    if (bar >= a.bar && bar <= b.bar) {
      const span = b.bar - a.bar
      if (span <= 0.0001) return b.value
      const t = (bar - a.bar) / span
      return a.value + (b.value - a.value) * t
    }
  }
  return last.value
}

export function extractWaveformPeaks(audioBuffer, binCount = 256) {
  if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
    return null
  }
  const channels = Math.max(1, audioBuffer.numberOfChannels || 1)
  const totalSamples = audioBuffer.length || 0
  if (totalSamples <= 0) return null

  const bins = Math.max(32, Math.min(1024, binCount))
  const peaks = new Float32Array(bins)
  const samplesPerBin = Math.max(1, totalSamples / bins)

  const channelArrays = []
  for (let ch = 0; ch < Math.min(channels, 2); ch++) {
    channelArrays.push(audioBuffer.getChannelData(ch))
  }

  let globalMax = 0.001
  for (let i = 0; i < bins; i++) {
    const start = Math.floor(i * samplesPerBin)
    const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((i + 1) * samplesPerBin)))
    const stride = Math.max(1, Math.floor((end - start) / 64))
    let peak = 0
    for (let s = start; s < end; s += stride) {
      let val = 0
      for (let ch = 0; ch < channelArrays.length; ch++) {
        val = Math.max(val, Math.abs(channelArrays[ch][s]))
      }
      if (val > peak) peak = val
    }
    peaks[i] = peak
    if (peak > globalMax) globalMax = peak
  }

  // Soft-normalize very quiet signals while keeping dynamics intact
  const norm = globalMax < 0.1 ? 1.0 / Math.max(0.02, globalMax) : 1.0
  for (let i = 0; i < bins; i++) {
    peaks[i] = Math.min(1.0, peaks[i] * norm)
  }
  return peaks
}

// Lightweight Standard MIDI File (SMF Format 0 & 1) Parser
export function parseMidiArrayBuffer(arrayBuffer, beatsPerBar = 4) {
  if (!arrayBuffer || arrayBuffer.byteLength < 14) {
    return { notes: [], durationBars: 2.0, minPitch: 48, maxPitch: 84, ticksPerBeat: 480 }
  }

  const view = new DataView(arrayBuffer)
  const readStr = (off, len) => {
    let out = ""
    for (let i = 0; i < len && off + i < view.byteLength; i++) {
      out += String.fromCharCode(view.getUint8(off + i))
    }
    return out
  }

  if (readStr(0, 4) !== "MThd") {
    return { notes: [], durationBars: 2.0, minPitch: 48, maxPitch: 84, ticksPerBeat: 480 }
  }

  const headerLen = view.getUint32(4, false)
  const trackCount = view.getUint16(10, false)
  const rawDivision = view.getUint16(12, false)
  const ticksPerBeat = (rawDivision & 0x8000) === 0 ? Math.max(1, rawDivision) : 480

  let offset = 8 + headerLen
  const notes = []
  let maxEndTick = 0

  const readVlq = (pos, limit) => {
    let value = 0
    let cursor = pos
    for (let i = 0; i < 4 && cursor < limit; i++) {
      const byte = view.getUint8(cursor++)
      value = (value << 7) | (byte & 0x7f)
      if ((byte & 0x80) === 0) break
    }
    return { value, next: cursor }
  }

  for (let t = 0; t < trackCount && offset + 8 <= view.byteLength; t++) {
    const chunkId = readStr(offset, 4)
    const chunkLen = view.getUint32(offset + 4, false)
    offset += 8
    const trackEnd = Math.min(view.byteLength, offset + chunkLen)

    if (chunkId !== "MTrk") {
      offset = trackEnd
      continue
    }

    let cursor = offset
    let absTick = 0
    let runningStatus = 0
    const activeNotes = new Map()

    while (cursor < trackEnd) {
      const delta = readVlq(cursor, trackEnd)
      absTick += delta.value
      cursor = delta.next
      if (cursor >= trackEnd) break

      let status = view.getUint8(cursor)
      if (status < 0x80) {
        if (!runningStatus) break
        status = runningStatus
      } else {
        cursor++
        if (status < 0xf0) runningStatus = status
      }

      if (status === 0xff) {
        if (cursor >= trackEnd) break
        cursor++ // meta type
        const metaLen = readVlq(cursor, trackEnd)
        cursor = Math.min(trackEnd, metaLen.next + metaLen.value)
        continue
      }

      if (status === 0xf0 || status === 0xf7) {
        const sysexLen = readVlq(cursor, trackEnd)
        cursor = Math.min(trackEnd, sysexLen.next + sysexLen.value)
        continue
      }

      const cmd = status & 0xf0
      const channel = status & 0x0f

      if (cmd === 0x90 || cmd === 0x80) {
        if (cursor + 1 >= trackEnd) break
        const pitch = view.getUint8(cursor++)
        const velocity = view.getUint8(cursor++)
        const noteKey = `${channel}:${pitch}`

        if (cmd === 0x90 && velocity > 0) {
          if (activeNotes.has(noteKey)) {
            const prev = activeNotes.get(noteKey)
            const durTicks = Math.max(ticksPerBeat * 0.125, absTick - prev.startTick)
            notes.push({
              pitch: prev.pitch,
              startBeat: prev.startTick / ticksPerBeat,
              durationBeats: durTicks / ticksPerBeat,
              velocity: prev.velocity / 127
            })
            maxEndTick = Math.max(maxEndTick, prev.startTick + durTicks)
          }
          activeNotes.set(noteKey, { pitch, startTick: absTick, velocity })
        } else {
          const open = activeNotes.get(noteKey)
          if (open) {
            const durTicks = Math.max(ticksPerBeat * 0.125, absTick - open.startTick)
            notes.push({
              pitch: open.pitch,
              startBeat: open.startTick / ticksPerBeat,
              durationBeats: durTicks / ticksPerBeat,
              velocity: open.velocity / 127
            })
            maxEndTick = Math.max(maxEndTick, open.startTick + durTicks)
            activeNotes.delete(noteKey)
          }
        }
      } else if (cmd === 0xc0 || cmd === 0xd0) {
        cursor = Math.min(trackEnd, cursor + 1)
      } else {
        cursor = Math.min(trackEnd, cursor + 2)
      }
    }

    // Close any unclosed Note On events cleanly
    activeNotes.forEach((open) => {
      const durTicks = Math.max(ticksPerBeat * 0.25, absTick - open.startTick)
      notes.push({
        pitch: open.pitch,
        startBeat: open.startTick / ticksPerBeat,
        durationBeats: durTicks / ticksPerBeat,
        velocity: open.velocity / 127
      })
      maxEndTick = Math.max(maxEndTick, open.startTick + durTicks)
    })

    offset = trackEnd
  }

  notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch)
  let minPitch = 127
  let maxPitch = 0
  notes.forEach((n) => {
    if (n.pitch < minPitch) minPitch = n.pitch
    if (n.pitch > maxPitch) maxPitch = n.pitch
  })
  if (notes.length === 0) {
    minPitch = 48
    maxPitch = 84
  } else if (maxPitch - minPitch < 12) {
    minPitch = Math.max(0, minPitch - 6)
    maxPitch = Math.min(127, maxPitch + 6)
  }

  const bpb = Math.max(1, Number(beatsPerBar) || 4)
  const rawBars = maxEndTick > 0 ? maxEndTick / (ticksPerBeat * bpb) : 2.0
  const durationBars = Math.max(0.5, Number((Math.ceil(rawBars * 4) / 4).toFixed(4)))

  return { notes, durationBars, minPitch, maxPitch, ticksPerBeat }
}

// Deterministic Hit-Testing across Ruler, Loop Brace, Markers, Automation & Clips
export function computeAbletonLoopLayout(clip) {
  const lengthBars = Math.max(0.0625, Number(clip?.lengthBars) || 2.0)
  const rawNatural = Number(clip?.naturalLengthBars)
  const naturalBars = Number.isFinite(rawNatural) && rawNatural > 0.05 ? rawNatural : lengthBars
  const sourceOffsetBars = Math.max(0, Number(clip?.sourceOffsetBars) || 0)
  const stretchedPastLength = lengthBars > naturalBars + 0.01
  const isLooping = Boolean(clip?.loopEnabled) || stretchedPastLength
  const repeatCount = Number((lengthBars / naturalBars).toFixed(4))
  const seamOffsets = []

  if (isLooping && naturalBars > 0.05) {
    const rem = sourceOffsetBars % naturalBars
    let firstSeam = rem > 0.001 ? (naturalBars - rem) : naturalBars
    if (firstSeam <= 0.001) firstSeam = naturalBars
    const maxSeams = 256
    for (let off = firstSeam, count = 0; off < lengthBars - 0.01 && count < maxSeams; off += naturalBars, count++) {
      seamOffsets.push(Number(off.toFixed(4)))
    }
  }

  return {
    isLooping,
    stretchedPastLength,
    naturalBars,
    sourceOffsetBars,
    repeatCount,
    seamOffsets
  }
}

export function hitTestTimeline(x, y, state) {
  const {
    rulerHeight = 28,
    laneHeight = 68,
    zoom = 100,
    scrollX = 0,
    scrollY = 0,
    tracks = [],
    autoLanes = true,
    loopStartBar = 1.0,
    loopEndBar = 9.0,
    markers = [],
    selectedClipIds = new Set(),
    hoveredMarkerId = null,
    selectedMarkerId = null,
    clipSelection = null,
    playheadBar = null
  } = state

  // 1. Ruler Interactions: Playhead Handle -> Loop Brace handles -> Markers -> Ruler Click (Edit Cursor)
  if (y <= rulerHeight) {
    if (typeof playheadBar === "number" && Number.isFinite(playheadBar)) {
      const phX = barToX(playheadBar, zoom, scrollX)
      if (y <= 18 && Math.abs(x - phX) <= 9) {
        return { kind: "playhead-handle" }
      }
    }

    const loopX1 = barToX(loopStartBar, zoom, scrollX)
    const loopX2 = barToX(loopEndBar, zoom, scrollX)

    if (y <= 11) {
      if (Math.abs(x - loopX1) <= 7) {
        return { kind: "loop-start" }
      }
      if (Math.abs(x - loopX2) <= 7) {
        return { kind: "loop-end" }
      }
      if (x > loopX1 + 7 && x < loopX2 - 7) {
        return { kind: "loop-body" }
      }
    }

    for (let i = markers.length - 1; i >= 0; i--) {
      const m = markers[i]
      const showDeleteBtn = (hoveredMarkerId && hoveredMarkerId === m.id) || (selectedMarkerId && selectedMarkerId === m.id)
      const rect = getMarkerFlagRect(m, zoom, scrollX, showDeleteBtn)
      if (y >= rect.flagY && y <= rulerHeight) {
        if (showDeleteBtn && rect.deleteX !== null && x >= rect.deleteX && x <= rect.flagX + rect.flagW + 2) {
          return { kind: "marker-delete", marker: m, markerIndex: i }
        }
        if (x >= rect.mx - 2 && x <= rect.flagX + rect.flagW) {
          return { kind: "marker", marker: m, markerIndex: i }
        }
      }
    }

    return { kind: "ruler" }
  }

  // 2. Track Lane Calculation
  const contentY = y - rulerHeight + scrollY
  const trackIndex = Math.floor(contentY / laneHeight)
  const track = trackIndex >= 0 && trackIndex < tracks.length ? tracks[trackIndex] : null

  if (!track) {
    return { kind: "empty", trackIndex: -1 }
  }

  const laneTop = rulerHeight + trackIndex * laneHeight - scrollY
  const padTop = 18
  const usableH = laneHeight - padTop - 8

  // 3. Automation Node Hit-Test (when automation lanes are visible)
  if (autoLanes && Array.isArray(track.automation)) {
    for (let nIdx = 0; nIdx < track.automation.length; nIdx++) {
      const pt = track.automation[nIdx]
      const px = barToX(pt.bar, zoom, scrollX)
      const py = laneTop + padTop + (1.0 - pt.value) * usableH
      if (Math.hypot(x - px, y - py) <= 9) {
        return { kind: "automation-node", trackIndex, nodeIndex: nIdx, track }
      }
    }
  }

  // 4. Clip Hit-Test (iterate top-most last clip first)
  if (Array.isArray(track.clips)) {
    const clipTop = laneTop + 3
    const clipBottom = laneTop + laneHeight - 3
    if (y >= clipTop && y <= clipBottom) {
      for (let cIdx = track.clips.length - 1; cIdx >= 0; cIdx--) {
        const clip = track.clips[cIdx]
        const cx = barToX(clip.startBar, zoom, scrollX)
        const endBar = clip.startBar + clip.lengthBars
        const cw = Math.max(10, barToX(endBar, zoom, scrollX) - cx - 1)
        if (x >= cx - 3 && x <= cx + cw + 3) {
          const isSelected = selectedClipIds instanceof Set && selectedClipIds.has(clip.id)
          const fadeInPx = (clip.fadeInBars || 0) * pixelsPerBar(zoom)
          const fadeOutPx = (clip.fadeOutBars || 0) * pixelsPerBar(zoom)
          const fadeInHandleX = cx + fadeInPx
          const fadeOutHandleX = cx + cw - fadeOutPx
          const fadeHandleY = clipTop + 17

          // Fade handles (upper corner handles right below clip header)
          if (cw >= 28 && Math.abs(y - fadeHandleY) <= 8) {
            if (Math.abs(x - fadeInHandleX) <= 8 || (isSelected && Math.abs(x - (cx + 5)) <= 7 && fadeInPx < 4)) {
              return { kind: "clip-fade-in", trackIndex, clipIndex: cIdx, track, clip }
            }
            if (Math.abs(x - fadeOutHandleX) <= 8 || (isSelected && Math.abs(x - (cx + cw - 5)) <= 7 && fadeOutPx < 4)) {
              return { kind: "clip-fade-out", trackIndex, clipIndex: cIdx, track, clip }
            }
          }

          // Edge Trim handles (left & right 6px zone)
          if (cw >= 16 && x <= cx + 6) {
            return { kind: "clip-trim-left", trackIndex, clipIndex: cIdx, track, clip }
          }
          if (cw >= 16 && x >= cx + cw - 6) {
            return { kind: "clip-trim-right", trackIndex, clipIndex: cIdx, track, clip }
          }

          const headerH = 15
          const inRangeZone = y >= clipTop + headerH

          // Active clip portion selection edge handles (draggable to refine selected clip range)
          const clipSelEntry = clipSelection
            ? (Array.isArray(clipSelection.ranges)
              ? clipSelection.ranges.find((r) => r.clipId === clip.id)
              : (clipSelection.clipId === clip.id ? clipSelection : null))
            : null
          if (inRangeZone && clipSelEntry && clipSelEntry.endBar > clipSelEntry.startBar + 0.01) {
            const selX1 = barToX(clipSelEntry.startBar, zoom, scrollX)
            const selX2 = barToX(clipSelEntry.endBar, zoom, scrollX)
            if (Math.abs(x - selX1) <= 6) {
              return { kind: "clip-range-start", trackIndex, clipIndex: cIdx, track, clip }
            }
            if (Math.abs(x - selX2) <= 6) {
              return { kind: "clip-range-end", trackIndex, clipIndex: cIdx, track, clip }
            }
          }

          return {
            kind: "clip-body",
            subZone: inRangeZone ? "range" : "header",
            trackIndex,
            clipIndex: cIdx,
            track,
            clip
          }
        }
      }
    }
  }

  return { kind: "lane-empty", trackIndex, track }
}
