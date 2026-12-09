// Unified Backend-Agnostic DAW Timeline Display List / Scene Compiler
// Compiles timeline state + live CSS theme tokens into packed Float32Array GPU buffers
// (instanced shapes + colored triangles) and a lightweight typography list for exact
// visual parity across WebGPU (WGSL), WebGL2 (GLSL 300 es), and Canvas2D.

import {
  parseCssColor,
  withAlpha,
  pixelsPerBar,
  barToX,
  formatBarBeat,
  computeBarGridStride,
  getMarkerFlagRect,
  computeAbletonLoopLayout
} from "lib/timeline_geometry"

export const SHAPE_RECT = 0.0
export const SHAPE_CIRCLE = 1.0
export const SHAPE_LINE = 2.0
export const SHAPE_TRIANGLE = 3.0

// 12 floats (48 bytes) per instanced primitive:
// a_p0:    [0..3]  rect(x,y,w,h) | circle(cx,cy,r,0) | line(x1,y1,x2,y2) | tri(x1,y1,x2,y2)
// a_p1:    [4..7]  rect(radius,0,0,0) | circle(0,0,0,1) | line(thick,0,0,2) | tri(x3,y3,0,3)
// a_color: [8..11] rgba in [0..1]
export const INSTANCE_FLOATS = 12

export class TimelineScene {
  constructor(initialInstances = 8192) {
    this.instances = new Float32Array(initialInstances * INSTANCE_FLOATS)
    this.instanceCount = 0
    this.texts = []
    this.clearColor = [ 0.047, 0.043, 0.039, 1.0 ]
    this.width = 1
    this.height = 1
  }

  reset(width, height, clearColor) {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.clearColor = clearColor || [ 0.047, 0.043, 0.039, 1.0 ]
    this.instanceCount = 0
    this.texts.length = 0
  }

  ensureInstanceCapacity(additional = 1) {
    const needed = (this.instanceCount + additional) * INSTANCE_FLOATS
    if (needed <= this.instances.length) return
    let nextLen = this.instances.length * 2
    while (nextLen < needed) nextLen *= 2
    const next = new Float32Array(nextLen)
    next.set(this.instances)
    this.instances = next
  }

  pushRect(x, y, w, h, color, cornerRadius = 0) {
    if (w <= 0 || h <= 0 || color[3] <= 0.001) return
    this.ensureInstanceCapacity(1)
    const off = this.instanceCount * INSTANCE_FLOATS
    const buf = this.instances
    buf[off] = x
    buf[off + 1] = y
    buf[off + 2] = w
    buf[off + 3] = h
    buf[off + 4] = cornerRadius
    buf[off + 5] = 0
    buf[off + 6] = 0
    buf[off + 7] = SHAPE_RECT
    buf[off + 8] = color[0]
    buf[off + 9] = color[1]
    buf[off + 10] = color[2]
    buf[off + 11] = color[3]
    this.instanceCount++
  }

  pushStrokeRect(x, y, w, h, color, thickness = 1) {
    if (w <= 0 || h <= 0 || thickness <= 0) return
    this.pushRect(x, y, w, thickness, color)
    this.pushRect(x, y + h - thickness, w, thickness, color)
    this.pushRect(x, y + thickness, thickness, Math.max(0, h - thickness * 2), color)
    this.pushRect(x + w - thickness, y + thickness, thickness, Math.max(0, h - thickness * 2), color)
  }

  pushCircle(cx, cy, radius, color) {
    if (radius <= 0 || color[3] <= 0.001) return
    this.ensureInstanceCapacity(1)
    const off = this.instanceCount * INSTANCE_FLOATS
    const buf = this.instances
    buf[off] = cx
    buf[off + 1] = cy
    buf[off + 2] = radius
    buf[off + 3] = 0
    buf[off + 4] = 0
    buf[off + 5] = 0
    buf[off + 6] = 0
    buf[off + 7] = SHAPE_CIRCLE
    buf[off + 8] = color[0]
    buf[off + 9] = color[1]
    buf[off + 10] = color[2]
    buf[off + 11] = color[3]
    this.instanceCount++
  }

  pushLine(x1, y1, x2, y2, thickness, color) {
    if (thickness <= 0 || color[3] <= 0.001) return
    if (Math.hypot(x2 - x1, y2 - y1) < 0.05) return
    this.ensureInstanceCapacity(1)
    const off = this.instanceCount * INSTANCE_FLOATS
    const buf = this.instances
    buf[off] = x1
    buf[off + 1] = y1
    buf[off + 2] = x2
    buf[off + 3] = y2
    buf[off + 4] = thickness
    buf[off + 5] = 0
    buf[off + 6] = 0
    buf[off + 7] = SHAPE_LINE
    buf[off + 8] = color[0]
    buf[off + 9] = color[1]
    buf[off + 10] = color[2]
    buf[off + 11] = color[3]
    this.instanceCount++
  }

  pushTriangle(x1, y1, x2, y2, x3, y3, color) {
    if (color[3] <= 0.001) return
    this.ensureInstanceCapacity(1)
    const off = this.instanceCount * INSTANCE_FLOATS
    const buf = this.instances
    buf[off] = x1
    buf[off + 1] = y1
    buf[off + 2] = x2
    buf[off + 3] = y2
    buf[off + 4] = x3
    buf[off + 5] = y3
    buf[off + 6] = 0
    buf[off + 7] = SHAPE_TRIANGLE
    buf[off + 8] = color[0]
    buf[off + 9] = color[1]
    buf[off + 10] = color[2]
    buf[off + 11] = color[3]
    this.instanceCount++
  }

  pushQuadTris(x1, y1, x2, y2, x3, y3, x4, y4, color) {
    this.pushTriangle(x1, y1, x2, y2, x3, y3, color)
    this.pushTriangle(x1, y1, x3, y3, x4, y4, color)
  }

  pushText(text, x, y, color, options = {}) {
    if (!text) return
    this.texts.push({
      text,
      x,
      y,
      color,
      font: options.font || "600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      align: options.align || "left",
      baseline: options.baseline || "middle",
      clipRect: options.clipRect || null
    })
  }
}

export function resolveThemeTokens(doc = null) {
  const defaults = {
    isLight: false,
    stageBg: "#0c0b0a",
    rulerBg: "#11100f",
    gridBar: "#1e1b18",
    gridBeat: "#141210",
    laneTint: "rgba(18, 17, 16, 0.35)",
    laneBorder: "#1c1917",
    borderCard: "#262320",
    borderElevated: "#3a3530",
    borderSubtle: "#24201d",
    accentAmber: "#f59e0b",
    accentWarm: "#fde047",
    accentCyan: "#14b8a6",
    accentTeal: "#2dd4bf",
    bgObsidian: "#09090b",
    textPrimary: "#f4f4f0",
    textSecondary: "#e5e2dc",
    textMuted: "#8e8a83"
  }

  if (!doc || typeof getComputedStyle !== "function") return defaults

  const rootEl = doc.documentElement
  const styles = getComputedStyle(rootEl)
  const tok = (name, fb) => {
    const v = styles.getPropertyValue(name).trim()
    return v || fb
  }

  return {
    isLight: rootEl.getAttribute("data-theme") === "frost",
    stageBg: tok("--saanskara-bg-stage", tok("--saanskara-bg-canvas", defaults.stageBg)),
    rulerBg: tok("--saanskara-ruler-bg", defaults.rulerBg),
    gridBar: tok("--saanskara-grid-bar", defaults.gridBar),
    gridBeat: tok("--saanskara-grid-beat", defaults.gridBeat),
    laneTint: tok("--saanskara-lane-tint", defaults.laneTint),
    laneBorder: tok("--saanskara-lane-border", defaults.laneBorder),
    borderCard: tok("--saanskara-border-card", defaults.borderCard),
    borderElevated: tok("--saanskara-border-elevated", defaults.borderElevated),
    borderSubtle: tok("--saanskara-border-subtle", defaults.borderSubtle),
    accentAmber: tok("--saanskara-accent-amber", defaults.accentAmber),
    accentWarm: tok("--saanskara-accent-warm", defaults.accentWarm),
    accentCyan: tok("--saanskara-accent-cyan", defaults.accentCyan),
    accentTeal: tok("--saanskara-accent-teal", defaults.accentTeal),
    bgObsidian: tok("--saanskara-bg-obsidian", defaults.bgObsidian),
    textPrimary: tok("--saanskara-text-primary", defaults.textPrimary),
    textSecondary: tok("--saanskara-text-secondary", defaults.textSecondary),
    textMuted: tok("--saanskara-text-muted", defaults.textMuted)
  }
}

export function buildTimelineScene(scene, state, theme) {
  const {
    width,
    height,
    rulerHeight = 28,
    laneHeight = 68,
    zoom = 100,
    scrollX = 0,
    scrollY = 0,
    beatsPerBar = 4,
    totalBars = 32,
    tracks = [],
    selectedTrackId = null,
    selectedTrackIds = null,
    selectedClipIds = new Set(),
    hoveredClipId = null,
    hoveredClipRange = null,
    clipSelection = null,
    selectedMarkerId = null,
    hoveredMarkerId = null,
    hoveredMarkerDeleteId = null,
    autoLanes = true,
    hoveredNode = null,
    loopEnabled = true,
    loopStartBar = 1.0,
    loopEndBar = 9.0,
    markers = [],
    dropPreview = null,
    marqueeRect = null,
    razorPreview = null,
    animPhase = 0,
    tooltip = null,
    activeTool = "select",
    playheadBar = 1.0,
    editCursorBar = 1.0,
    activeRecording = null
  } = state

  const cStage = parseCssColor(theme.stageBg, [ 0.047, 0.043, 0.039, 1 ])
  const cRuler = parseCssColor(theme.rulerBg, [ 0.067, 0.063, 0.059, 1 ])
  const cGridBar = parseCssColor(theme.gridBar, [ 0.118, 0.106, 0.094, 1 ])
  const cGridBeat = parseCssColor(theme.gridBeat, [ 0.078, 0.071, 0.063, 1 ])
  const cGridSub = withAlpha(cGridBeat, theme.isLight ? 0.45 : 0.65)
  const cLaneTint = parseCssColor(theme.laneTint, [ 0.07, 0.067, 0.063, 0.35 ])
  const cLaneBorder = parseCssColor(theme.laneBorder, [ 0.11, 0.098, 0.09, 1 ])
  const cBorderCard = parseCssColor(theme.borderCard, [ 0.15, 0.137, 0.125, 1 ])
  const cBorderElev = parseCssColor(theme.borderElevated, [ 0.227, 0.208, 0.188, 1 ])
  const cBorderSubtle = parseCssColor(theme.borderSubtle, [ 0.141, 0.125, 0.114, 1 ])
  const cAmber = parseCssColor(theme.accentAmber, [ 0.96, 0.62, 0.04, 1 ])
  const cWarm = parseCssColor(theme.accentWarm, [ 0.99, 0.88, 0.28, 1 ])
  const cTeal = parseCssColor(theme.accentTeal, [ 0.176, 0.831, 0.749, 1 ])
  const cObsidian = parseCssColor(theme.bgObsidian, [ 0.035, 0.035, 0.043, 1 ])

  scene.reset(width, height, cStage)

  const ppb = pixelsPerBar(zoom)
  const { barStride, labelStride } = computeBarGridStride(ppb)
  const rawFirstBar = Math.max(1, Math.floor(1 + scrollX / ppb))
  const firstVisibleBar = Math.max(1, 1 + Math.floor((rawFirstBar - 1) / barStride) * barStride)
  const lastVisibleBar = Math.ceil(1 + (scrollX + width) / ppb) + barStride

  // 1. Track Lanes Background & Dividers (clipped vertically to [rulerHeight, height])
  for (let idx = 0; idx < tracks.length; idx++) {
    const track = tracks[idx]
    const rawTop = rulerHeight + idx * laneHeight - scrollY
    const rawBottom = rawTop + laneHeight
    if (rawBottom <= rulerHeight || rawTop >= height) continue

    const visTop = Math.max(rulerHeight, rawTop)
    const visBottom = Math.min(height, rawBottom)
    const visH = visBottom - visTop

    const isSelectedTrack = (selectedTrackIds instanceof Set && selectedTrackIds.has(Number(track.id))) ||
      (selectedTrackId !== null && Number(track.id) === Number(selectedTrackId))
    const isDropTrack = dropPreview && dropPreview.trackIndex === idx

    const isArmedTrack = Boolean(track.armed)
    const isRecordingTrack = Boolean(
      activeRecording &&
      Array.isArray(activeRecording.trackIds) &&
      activeRecording.trackIds.includes(Number(track.id))
    )
    const cCrimson = [ 0.937, 0.267, 0.267, 1.0 ]

    // Subtle alternating lane shading + active/multi-selected/recording track tint
    const laneColor = isRecordingTrack
      ? withAlpha(cCrimson, theme.isLight ? 0.10 : 0.085)
      : isDropTrack
        ? withAlpha(cTeal, theme.isLight ? 0.14 : 0.11)
        : isSelectedTrack
          ? withAlpha(cAmber, theme.isLight ? 0.10 : 0.065)
          : (idx % 2 === 1 ? cLaneTint : withAlpha(cLaneTint, cLaneTint[3] * 0.45))

    scene.pushRect(0, visTop, width, visH, laneColor)
    if (isArmedTrack) {
      scene.pushRect(0, visTop, 3, visH, withAlpha(cCrimson, isRecordingTrack ? 0.98 : 0.65))
    } else if (isSelectedTrack && selectedTrackIds instanceof Set && selectedTrackIds.size > 1) {
      scene.pushRect(0, visTop, 2.5, visH, withAlpha(cAmber, 0.85))
    }

    if (rawBottom >= rulerHeight && rawBottom <= height) {
      scene.pushRect(0, Math.floor(rawBottom) - 1, width, 1, cLaneBorder)
    }
  }

  // Bottom border beneath last track
  const bottomTracksY = rulerHeight + tracks.length * laneHeight - scrollY
  if (bottomTracksY >= rulerHeight && bottomTracksY <= height) {
    scene.pushRect(0, Math.floor(bottomTracksY), width, 1, cLaneBorder)
  }

  // 2. Vertical Bar, Beat & Sub-Beat Grid Lines (O(viewport) across infinite zoom & scroll)
  const beatStepPx = ppb / beatsPerBar
  const phraseStride = Math.max(4, barStride * 4)
  for (let bar = firstVisibleBar; bar <= lastVisibleBar; bar += barStride) {
    const barX = Math.floor(barToX(bar, zoom, scrollX))
    if (barX >= -1 && barX <= width + 1) {
      const isPhrase = (bar - 1) % phraseStride === 0
      scene.pushRect(barX, rulerHeight, 1, Math.max(0, height - rulerHeight), isPhrase ? cBorderElev : cGridBar)
    }

    if (barStride === 1 && beatStepPx >= 11) {
      const minBeat = Math.max(1, Math.floor(-barX / beatStepPx))
      const maxBeat = Math.min(beatsPerBar - 1, Math.ceil((width - barX) / beatStepPx))
      for (let b = minBeat; b <= maxBeat; b++) {
        const bx = Math.floor(barX + b * beatStepPx)
        if (bx >= 0 && bx <= width) {
          scene.pushRect(bx, rulerHeight, 1, Math.max(0, height - rulerHeight), cGridBeat)
        }
      }
    }

    // Adaptive sub-beat grid lines (1/8, 1/16, 1/32, 1/64...) clipped to viewport when zoomed in
    if (barStride === 1 && beatStepPx >= 28) {
      let subDivPerBeat = 2
      while ((beatStepPx / (subDivPerBeat * 2)) >= 18 && subDivPerBeat < 64) {
        subDivPerBeat *= 2
      }
      const subStepPx = beatStepPx / subDivPerBeat
      const totalSubs = beatsPerBar * subDivPerBeat
      const minSub = Math.max(1, Math.floor(-barX / subStepPx))
      const maxSub = Math.min(totalSubs - 1, Math.ceil((width - barX) / subStepPx))
      for (let s = minSub; s <= maxSub; s++) {
        if (s % subDivPerBeat === 0) continue
        const sx = Math.floor(barX + s * subStepPx)
        if (sx >= 0 && sx <= width) {
          scene.pushRect(sx, rulerHeight, 1, Math.max(0, height - rulerHeight), cGridSub)
        }
      }
    }
  }

  // 3. Loop Region Subtle Vertical Band in Lanes
  if (loopEnabled && loopEndBar > loopStartBar) {
    const lx1 = Math.max(0, barToX(loopStartBar, zoom, scrollX))
    const lx2 = Math.min(width, barToX(loopEndBar, zoom, scrollX))
    if (lx2 > lx1) {
      scene.pushRect(lx1, rulerHeight, lx2 - lx1, Math.max(0, height - rulerHeight), withAlpha(cAmber, theme.isLight ? 0.05 : 0.035))
      scene.pushRect(lx1, rulerHeight, 1, Math.max(0, height - rulerHeight), withAlpha(cAmber, 0.35))
      scene.pushRect(lx2 - 1, rulerHeight, 1, Math.max(0, height - rulerHeight), withAlpha(cAmber, 0.35))
    }
  }

  // 4. Arrangement Marker Vertical Guides across Lanes
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i]
    const mx = Math.floor(barToX(m.bar, zoom, scrollX))
    if (mx >= -1 && mx <= width + 1) {
      const mColor = parseCssColor(m.color || theme.accentAmber, cAmber)
      scene.pushRect(mx, rulerHeight, 1, Math.max(0, height - rulerHeight), withAlpha(mColor, 0.25))
    }
  }

  // 5. Track Clips (Waveforms, MIDI Notes, Fades, Loop Seams) & Automation Envelopes
  for (let idx = 0; idx < tracks.length; idx++) {
    const track = tracks[idx]
    const laneTop = rulerHeight + idx * laneHeight - scrollY
    const laneBottom = laneTop + laneHeight
    if (laneBottom <= rulerHeight || laneTop >= height) continue

    const trackMuted = Boolean(track.muted)

    if (Array.isArray(track.clips)) {
      for (let cIdx = 0; cIdx < track.clips.length; cIdx++) {
        const clip = track.clips[cIdx]
        emitClip(scene, {
          track,
          clip,
          laneTop,
          laneHeight,
          rulerHeight,
          width,
          height,
          zoom,
          scrollX,
          ppb,
          beatsPerBar,
          theme,
          isSelected: selectedClipIds instanceof Set && selectedClipIds.has(clip.id),
          isHovered: hoveredClipId === clip.id,
          hoveredClipRange,
          clipSelection,
          trackMuted,
          animPhase,
          cAmber,
          cTeal,
          cBorderCard,
          cObsidian
        })
      }
    }

    if (autoLanes && Array.isArray(track.automation) && track.automation.length > 0) {
      emitAutomationCurve(scene, {
        track,
        trackIndex: idx,
        laneTop,
        laneHeight,
        rulerHeight,
        width,
        height,
        zoom,
        scrollX,
        hoveredNode,
        cAmber,
        cWarm,
        cObsidian
      })
    }

    // Live Recording Clip Overlay (crimson growing waveform on every armed track)
    if (
      activeRecording &&
      Array.isArray(activeRecording.trackIds) &&
      activeRecording.trackIds.includes(Number(track.id))
    ) {
      emitLiveRecordingClip(scene, {
        activeRecording,
        laneTop,
        laneHeight,
        rulerHeight,
        width,
        height,
        zoom,
        scrollX,
        ppb,
        beatsPerBar,
        cObsidian
      })
    }
  }

  // 6. Drop Ghost Preview (exact sample landing spot during drag-over!)
  if (dropPreview && dropPreview.trackIndex >= 0 && dropPreview.trackIndex < tracks.length) {
    const laneTop = rulerHeight + dropPreview.trackIndex * laneHeight - scrollY
    const clipTop = Math.max(rulerHeight, laneTop + 3)
    const clipBottom = Math.min(height, laneTop + laneHeight - 3)
    if (clipBottom > clipTop + 4) {
      const gx = barToX(dropPreview.startBar, zoom, scrollX)
      const gw = Math.max(24, (dropPreview.lengthBars || 2.0) * ppb)
      const ghostColor = dropPreview.kind === "midi" ? cAmber : cTeal
      scene.pushRect(gx, clipTop, gw, clipBottom - clipTop, withAlpha(ghostColor, 0.22), 2)
      scene.pushStrokeRect(gx, clipTop, gw, clipBottom - clipTop, withAlpha(ghostColor, 0.92), 1.5)
      // Vertical glowing drop-insertion guide line
      const guideColor = dropPreview.snappedToPlayhead ? cAmber : ghostColor
      scene.pushRect(Math.floor(gx) - 1, rulerHeight, 2, Math.max(0, height - rulerHeight), withAlpha(guideColor, 0.9))

      const badgeText = `${dropPreview.snappedToPlayhead ? "⊙ CURSOR " : ""}${formatBarBeat(dropPreview.startBar, beatsPerBar)} · ${(dropPreview.title || "SAMPLE").slice(0, 20)}`
      const badgeW = Math.min(220, badgeText.length * 6.2 + 12)
      const bx = Math.max(4, Math.min(width - badgeW - 4, gx + 4))
      const by = Math.max(rulerHeight + 4, clipTop + 2)
      scene.pushRect(bx, by, badgeW, 16, withAlpha(cObsidian, 0.92), 2)
      scene.pushStrokeRect(bx, by, badgeW, 16, withAlpha(guideColor, 0.85), 1)
      scene.pushText(badgeText, bx + 6, by + 8, dropPreview.snappedToPlayhead ? theme.accentAmber : theme.accentTeal, {
        font: "600 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
      })
    }
  }

  // 7. Razor Split Preview Guide Line
  if (activeTool === "razor" && razorPreview) {
    const rx = barToX(razorPreview.bar, zoom, scrollX)
    const laneTop = rulerHeight + razorPreview.trackIndex * laneHeight - scrollY
    const y1 = Math.max(rulerHeight, laneTop + 2)
    const y2 = Math.min(height, laneTop + laneHeight - 2)
    if (y2 > y1) {
      const red = [ 0.97, 0.44, 0.44, 0.95 ]
      scene.pushRect(Math.floor(rx), y1, 2, y2 - y1, red)
    }
  }

  // 8. Marquee Selection Box
  if (marqueeRect) {
    const mx = Math.min(marqueeRect.x1, marqueeRect.x2)
    const my = Math.max(rulerHeight, Math.min(marqueeRect.y1, marqueeRect.y2))
    const mw = Math.abs(marqueeRect.x2 - marqueeRect.x1)
    const mh = Math.min(height, Math.max(marqueeRect.y1, marqueeRect.y2)) - my
    if (mw > 2 && mh > 2) {
      scene.pushRect(mx, my, mw, mh, withAlpha(cAmber, 0.14))
      scene.pushStrokeRect(mx, my, mw, mh, withAlpha(cAmber, 0.85), 1)
    }
  }

  // 9. Top Ruler Bar (drawn LAST so scrolled lanes/clips NEVER bleed above rulerHeight)
  emitRuler(scene, {
    width,
    rulerHeight,
    zoom,
    scrollX,
    ppb,
    beatsPerBar,
    barStride,
    labelStride,
    firstVisibleBar,
    lastVisibleBar,
    loopEnabled,
    loopStartBar,
    loopEndBar,
    markers,
    selectedMarkerId,
    hoveredMarkerId,
    hoveredMarkerDeleteId,
    theme,
    cRuler,
    cBorderCard,
    cBorderElev,
    cBorderSubtle,
    cAmber,
    cObsidian
  })

  // 9B. Separate Edit / Click Cursor (crisp teal hairline + ruler-edge chevron, independent from golden Playhead!)
  if (typeof editCursorBar === "number" && Number.isFinite(editCursorBar)) {
    const ecx = barToX(editCursorBar, zoom, scrollX)
    if (ecx >= -4 && ecx <= width + 4) {
      const ix = Math.floor(ecx)
      const isSeparated = Math.abs(editCursorBar - (Number(playheadBar) || 1.0)) > 0.008
      const lineAlpha = isSeparated ? 0.92 : 0.45
      scene.pushRect(ix, rulerHeight, 1.5, Math.max(0, height - rulerHeight), withAlpha(cTeal, lineAlpha))
      // Crisp teal inverted triangle cap anchored at bottom of ruler
      scene.pushTriangle(ecx - 4.5, rulerHeight - 6, ecx + 4.5, rulerHeight - 6, ecx, rulerHeight + 1, withAlpha(cTeal, isSeparated ? 0.98 : 0.6))
      if (isSeparated) {
        const curLabel = formatBarBeat(editCursorBar, beatsPerBar)
        const bw = curLabel.length * 5.8 + 10
        const bx = Math.max(2, Math.min(width - bw - 2, ecx + 4))
        scene.pushRect(bx, rulerHeight + 2, bw, 13, withAlpha(cObsidian, 0.9), 2)
        scene.pushStrokeRect(bx, rulerHeight + 2, bw, 13, withAlpha(cTeal, 0.8), 1)
        scene.pushText(curLabel, bx + 5, rulerHeight + 8.5, theme.accentTeal, {
          font: "700 8.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
        })
      }
    }
  }

  // 10. Live Remote Collaborator Presence Cursors & Ghost Clip Previews (WebGPU/WebGL2/Canvas2D)
  const remotePeers = state.remotePeers
  if (remotePeers && remotePeers.size > 0) {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    remotePeers.forEach((peer) => {
      if (!peer || (peer.updated_at && nowMs - peer.updated_at > 15000)) return
      const peerRgb = parseCssColor(peer.color_hex || "#38bdf8")

      if (typeof peer.preview_start_bar === "number" && typeof peer.preview_length_bars === "number" && peer.cursor_track_id) {
        const tIdx = tracks.findIndex((t) => Number(t.id) === Number(peer.cursor_track_id))
        if (tIdx >= 0) {
          const laneTop = rulerHeight + tIdx * laneHeight - scrollY
          const clipTop = Math.max(rulerHeight, laneTop + 3)
          const clipBot = Math.min(height, laneTop + laneHeight - 3)
          if (clipBot > clipTop + 4) {
            const gx = barToX(peer.preview_start_bar, zoom, scrollX)
            const gw = Math.max(12, peer.preview_length_bars * ppb)
            scene.pushRect(gx, clipTop, gw, clipBot - clipTop, withAlpha(peerRgb, 0.2), 2)
            scene.pushStrokeRect(gx, clipTop, gw, clipBot - clipTop, withAlpha(peerRgb, 0.85), 1.5)
          }
        }
      }

      if (typeof peer.cursor_bar === "number") {
        const cx = barToX(peer.cursor_bar, zoom, scrollX)
        if (cx >= -2 && cx <= width + 2) {
          scene.pushRect(Math.floor(cx), rulerHeight, 1.5, Math.max(0, height - rulerHeight), withAlpha(peerRgb, 0.78))
          const label = `@${String(peer.username || "peer").slice(0, 14)}`
          const bw = label.length * 6.0 + 10
          const bx = Math.max(2, Math.min(width - bw - 2, cx + 3))
          scene.pushRect(bx, 3, bw, 14, withAlpha(peerRgb, 0.92), 2)
          scene.pushText(label, bx + 5, 10, "#09090b", {
            font: "700 9px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
          })
        }
      }
    })
  }

  // 11. Floating Interactive Tooltip (scrubbing / dragging clip / dragging automation / fades)
  if (tooltip && tooltip.text) {
    const tw = Math.min(260, tooltip.text.length * 6.3 + 14)
    const th = 18
    const tx = Math.max(6, Math.min(width - tw - 16, tooltip.x + 10))
    const ty = Math.max(rulerHeight + 4, Math.min(height - th - 6, tooltip.y - 24))
    scene.pushRect(tx, ty, tw, th, withAlpha(cObsidian, 0.94), 3)
    scene.pushStrokeRect(tx, ty, tw, th, withAlpha(cAmber, 0.8), 1)
    scene.pushText(tooltip.text, tx + 7, ty + th / 2, theme.textPrimary, {
      font: "600 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    })
  }
}

function emitLiveRecordingClip(scene, ctx) {
  const {
    activeRecording, laneTop, laneHeight, rulerHeight, width, height,
    zoom, scrollX, ppb, beatsPerBar, cObsidian
  } = ctx

  const startBar = Number(activeRecording.startBar) || 1.0
  const endBar = Math.max(startBar + 0.06, Number(activeRecording.endBar) || startBar + 0.06)
  const x = barToX(startBar, zoom, scrollX)
  const rawW = Math.max(14, (endBar - startBar) * ppb)
  if (x + rawW < -2 || x > width + 2) return

  const y = laneTop + 3
  const h = laneHeight - 6
  const visTop = Math.max(rulerHeight, y)
  const visBottom = Math.min(height, y + h)
  if (visBottom <= visTop) return

  const visX = Math.max(0, x)
  const visRight = Math.min(width, x + rawW)
  const visW = visRight - visX
  if (visW <= 0) return

  const headerH = 15
  const cRedBody = [ 0.55, 0.08, 0.1, 0.58 ]
  const cRedHdr = [ 0.72, 0.11, 0.14, 0.82 ]
  const cRedBorder = [ 0.97, 0.34, 0.34, 0.98 ]
  const cRedWave = [ 0.99, 0.65, 0.65, 0.95 ]

  scene.pushRect(visX, visTop, visW, visBottom - visTop, cRedBody, 2)
  const hdrTop = Math.max(rulerHeight, y)
  const hdrBot = Math.min(visBottom, y + headerH)
  if (hdrBot > hdrTop) {
    scene.pushRect(visX, hdrTop, visW, hdrBot - hdrTop, cRedHdr)
  }
  scene.pushStrokeRect(visX, visTop, visW, visBottom - visTop, cRedBorder, 1.5)

  if (y + headerH / 2 > rulerHeight + 4 && rawW > 24) {
    const srcTag = activeRecording.inputSource === "mic" ? "MIC" : "INT"
    const label = `● REC [${srcTag}] ${formatBarBeat(startBar, beatsPerBar)} → ${formatBarBeat(endBar, beatsPerBar)}`
    scene.pushText(label, x + 5, y + headerH / 2 + 0.5, "#fff1f2", {
      font: "700 9px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      clipRect: { x: Math.max(0, x + 2), y: Math.max(rulerHeight, y), w: Math.max(0, visRight - Math.max(0, x + 2) - 2), h: headerH }
    })
  }

  const contentTop = y + headerH + 2
  const contentBottom = y + h - 2
  const visContentTop = Math.max(rulerHeight, contentTop)
  const visContentBottom = Math.min(height, contentBottom)
  const contentH = contentBottom - contentTop

  if (visContentBottom > visContentTop + 2 && contentH > 4) {
    const midY = contentTop + contentH / 2
    const peaks = activeRecording.livePeaks || []
    const step = 2.5
    const startDx = Math.max(2, Math.floor((visX - x) / step) * step)
    const endDx = Math.min(rawW - 2, visRight - x)

    if (midY >= visContentTop && midY <= visContentBottom) {
      scene.pushRect(visX + 1, Math.floor(midY), Math.max(0, visW - 2), 1, withAlpha(cObsidian, 0.35))
    }

    for (let dx = startDx; dx < endDx; dx += step) {
      const ratio = rawW > 0 ? Math.min(0.999, Math.max(0, dx / rawW)) : 0
      const idx = peaks.length > 0 ? Math.floor(ratio * peaks.length) : 0
      const ampNorm = peaks.length > 0 ? Math.max(0.06, peaks[idx] || 0.08) : 0.15
      const amp = Math.min(contentH * 0.46, ampNorm * (contentH * 0.45))
      const barTop = Math.max(visContentTop, midY - amp)
      const barBot = Math.min(visContentBottom, midY + amp)
      if (barBot > barTop) {
        scene.pushRect(x + dx, barTop, 1.5, Math.max(1, barBot - barTop), cRedWave)
      }
    }
  }
}

function emitClip(scene, ctx) {
  const {
    track, clip, laneTop, laneHeight, rulerHeight, width, height,
    zoom, scrollX, ppb, beatsPerBar, theme, isSelected, isHovered,
    hoveredClipRange, clipSelection, trackMuted, animPhase, cAmber, cTeal, cBorderCard, cObsidian
  } = ctx

  const x = barToX(clip.startBar, zoom, scrollX)
  const endBar = clip.startBar + clip.lengthBars
  const rawW = Math.max(10, barToX(endBar, zoom, scrollX) - x - 1)
  if (x + rawW < -2 || x > width + 2) return

  const y = laneTop + 3
  const h = laneHeight - 6
  const visTop = Math.max(rulerHeight, y)
  const visBottom = Math.min(height, y + h)
  if (visBottom <= visTop) return

  const visX = Math.max(0, x)
  const visRight = Math.min(width, x + rawW)
  const visW = visRight - visX
  if (visW <= 0) return

  const muted = trackMuted || Boolean(clip.muted)
  const alphaMul = muted ? 0.36 : 1.0
  const headerH = 15

  const bodyBg = theme.isLight
    ? [ 1.0, 1.0, 1.0, 0.88 * alphaMul ]
    : withAlpha(parseCssColor(clip.bg || "rgba(18, 45, 43, 0.58)"), 0.62 * alphaMul)

  const headerBg = theme.isLight
    ? [ 0.886, 0.91, 0.941, 0.94 * alphaMul ]
    : [ 0.0, 0.0, 0.0, 0.42 * alphaMul ]

  const borderColor = isSelected
    ? cAmber
    : isHovered
      ? withAlpha(parseCssColor(clip.tint || "#14b8a6"), 0.9)
      : theme.isLight
        ? cBorderCard
        : withAlpha(parseCssColor(clip.border || "#1f5c54"), muted ? 0.5 : 1.0)

  // Clip body
  scene.pushRect(visX, visTop, visW, visBottom - visTop, bodyBg, 2)

  // Clip header strip (clipped to rulerHeight)
  const hdrTop = Math.max(rulerHeight, y)
  const hdrBot = Math.min(visBottom, y + headerH)
  if (hdrBot > hdrTop) {
    scene.pushRect(visX, hdrTop, visW, hdrBot - hdrTop, headerBg)
  }

  // Selection glow border
  const borderWidth = isSelected ? 1.5 : 1.0
  scene.pushStrokeRect(visX, visTop, visW, visBottom - visTop, borderColor, borderWidth)

  const loopLayout = computeAbletonLoopLayout(clip)

  // Clip title text (only if header is visible below ruler)
  if (y + headerH / 2 > rulerHeight + 4 && rawW > 18) {
    let loopBadge = ""
    if (loopLayout.isLooping) {
      if (loopLayout.repeatCount > 1.01) {
        const repLabel = Math.abs(loopLayout.repeatCount - Math.round(loopLayout.repeatCount)) < 0.05
          ? String(Math.round(loopLayout.repeatCount))
          : loopLayout.repeatCount.toFixed(1)
        loopBadge = `↻ ${repLabel}× `
      } else {
        loopBadge = "↻ "
      }
    }
    const titlePrefix = muted ? "[M] " : loopBadge
    const gainSuffix = Math.abs(clip.gainDb || 0) >= 0.1 ? ` ${clip.gainDb > 0 ? "+" : ""}${Number(clip.gainDb).toFixed(1)}dB` : ""
    scene.pushText(`${titlePrefix}${clip.title}${gainSuffix}`, x + 5, y + headerH / 2 + 0.5, theme.isLight ? "#0f172a" : theme.textSecondary, {
      font: "600 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      clipRect: { x: Math.max(0, x + 2), y: Math.max(rulerHeight, y), w: Math.max(0, Math.min(width, x + rawW - 2) - Math.max(0, x + 2)), h: headerH }
    })
  }

  // Clip content area (Audio Waveform or MIDI Piano-Roll)
  const contentTop = y + headerH + 2
  const contentBottom = y + h - 2
  const visContentTop = Math.max(rulerHeight, contentTop)
  const visContentBottom = Math.min(height, contentBottom)
  const contentH = contentBottom - contentTop

  if (visContentBottom > visContentTop + 2 && contentH > 4) {
    const midY = contentTop + contentH / 2
    const tintColor = withAlpha(parseCssColor(clip.tint || "#14b8a6"), muted ? 0.35 : 0.94)
    const clipKind = clip.kind || track.kind || "audio"

    if (clipKind === "midi") {
      emitMidiContent(scene, {
        clip, loopLayout, x, rawW, contentTop, contentH, visX, visRight, visContentTop, visContentBottom,
        ppb, beatsPerBar, muted
      })
    } else {
      emitWaveformContent(scene, {
        track, clip, loopLayout, x, rawW, midY, contentH, visX, visRight, visContentTop, visContentBottom,
        ppb, tintColor, theme, animPhase
      })
    }

    // Ableton-style loop cycle seam notches whenever clip loops past naturalLengthBars
    if (loopLayout.isLooping && loopLayout.seamOffsets.length > 0) {
      const seamColor = withAlpha(cAmber, 0.65)
      const notchColor = withAlpha(cAmber, 0.92)
      for (let i = 0; i < loopLayout.seamOffsets.length; i++) {
        const sx = x + loopLayout.seamOffsets[i] * ppb
        if (sx > visX + 2 && sx < visRight - 2) {
          const ix = Math.floor(sx)
          scene.pushRect(ix, visContentTop, 1, visContentBottom - visContentTop, seamColor)
          // Top & bottom Ableton-style triangular loop indent notches
          if (visContentTop + 5 < visContentBottom) {
            scene.pushTriangle(ix - 3, visContentTop, ix + 4, visContentTop, ix + 0.5, visContentTop + 4, notchColor)
            scene.pushTriangle(ix - 3, visContentBottom, ix + 4, visContentBottom, ix + 0.5, visContentBottom - 4, notchColor)
          }
        }
      }
    }

    // Hover Range-Select Hairline inside clip body (audio or MIDI)
    if (hoveredClipRange && hoveredClipRange.clipId === clip.id) {
      const hx = barToX(hoveredClipRange.bar, zoom, scrollX)
      if (hx >= visX + 1 && hx <= visRight - 1) {
        const guideColor = withAlpha(cTeal || cAmber, 0.8)
        scene.pushRect(Math.floor(hx), visContentTop, 1, visContentBottom - visContentTop, guideColor)
        if (visContentBottom - visContentTop >= 8) {
          scene.pushRect(Math.floor(hx) - 2, visContentTop, 5, 2, guideColor)
          scene.pushRect(Math.floor(hx) - 2, visContentBottom - 2, 5, 2, guideColor)
        }
      }
    }

    // Active Selected Clip Portion Highlight (draggable portion to split/crop/delete/dup/mute)
    const clipSelEntry = clipSelection
      ? (Array.isArray(clipSelection.ranges)
        ? clipSelection.ranges.find((r) => r.clipId === clip.id)
        : (clipSelection.clipId === clip.id ? clipSelection : null))
      : null
    if (clipSelEntry) {
      const clipEnd = clip.startBar + clip.lengthBars
      const selStart = Math.max(clip.startBar, Math.min(clipEnd, clipSelEntry.startBar))
      const selEnd = Math.max(selStart, Math.min(clipEnd, clipSelEntry.endBar))
      if (selEnd > selStart + 0.01) {
        const sx1 = Math.max(visX, barToX(selStart, zoom, scrollX))
        const sx2 = Math.min(visRight, barToX(selEnd, zoom, scrollX))
        const sw = sx2 - sx1
        if (sw > 1) {
          scene.pushRect(sx1, visContentTop, sw, visContentBottom - visContentTop, withAlpha(cAmber, 0.28))
          scene.pushRect(sx1, visContentTop, sw, 1.5, withAlpha(cAmber, 0.95))
          scene.pushRect(sx1, visContentBottom - 1.5, sw, 1.5, withAlpha(cAmber, 0.95))
          // Left & right draggable boundary handles
          scene.pushRect(Math.floor(sx1), visContentTop, 2, visContentBottom - visContentTop, cAmber)
          scene.pushRect(Math.floor(sx2) - 2, visContentTop, 2, visContentBottom - visContentTop, cAmber)
          const midSelY = (visContentTop + visContentBottom) * 0.5
          scene.pushCircle(sx1 + 1, midSelY, 3, cObsidian)
          scene.pushCircle(sx1 + 1, midSelY, 2, cAmber)
          scene.pushCircle(sx2 - 1, midSelY, 3, cObsidian)
          scene.pushCircle(sx2 - 1, midSelY, 2, cAmber)

          const durBars = selEnd - selStart
          const selText = `${durBars.toFixed(2)}b`
          if (sw >= 30 && visContentBottom - visContentTop >= 14) {
            const bw = Math.min(sw - 6, selText.length * 6 + 8)
            const bx = sx1 + (sw - bw) * 0.5
            const by = visContentBottom - 14
            scene.pushRect(bx, by, bw, 12, withAlpha(cObsidian, 0.88), 2)
            scene.pushText(selText, bx + 4, by + 6, theme.accentAmber, {
              font: "600 8.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
            })
          }
        }
      }
    }

    // Fade-In & Fade-Out shaded ramps + curves + corner handles
    const fadeInPx = Math.min(rawW * 0.5, Math.max(0, (clip.fadeInBars || 0) * ppb))
    const fadeOutPx = Math.min(rawW * 0.5, Math.max(0, (clip.fadeOutBars || 0) * ppb))
    const fadeFill = withAlpha(cObsidian, theme.isLight ? 0.2 : 0.45)
    const fadeStroke = withAlpha(cAmber, 0.9)

    if (fadeInPx >= 2 && x + fadeInPx > 0 && x < width) {
      scene.pushTriangle(x, visContentTop, x + fadeInPx, visContentTop, x, visContentBottom, fadeFill)
      scene.pushLine(x, visContentBottom, x + fadeInPx, visContentTop, 1.4, fadeStroke)
    }

    if (fadeOutPx >= 2 && x + rawW > 0 && x + rawW - fadeOutPx < width) {
      const fx = x + rawW - fadeOutPx
      scene.pushTriangle(fx, visContentTop, x + rawW, visContentTop, x + rawW, visContentBottom, fadeFill)
      scene.pushLine(fx, visContentTop, x + rawW, visContentBottom, 1.4, fadeStroke)
    }

    // Corner fade handles visible when selected or hovered
    if ((isSelected || isHovered) && rawW >= 28) {
      const handleY = Math.max(rulerHeight + 4, contentTop + 2)
      if (handleY < height - 2) {
        const inHandleX = x + Math.max(4, fadeInPx)
        const outHandleX = x + rawW - Math.max(4, fadeOutPx)
        if (inHandleX >= 0 && inHandleX <= width) {
          scene.pushCircle(inHandleX, handleY, 3.2, cObsidian)
          scene.pushCircle(inHandleX, handleY, 2.2, cAmber)
        }
        if (outHandleX >= 0 && outHandleX <= width) {
          scene.pushCircle(outHandleX, handleY, 3.2, cObsidian)
          scene.pushCircle(outHandleX, handleY, 2.2, cAmber)
        }
      }
    }
  }
}

function emitWaveformContent(scene, ctx) {
  const {
    track, clip, loopLayout, x, rawW, midY, contentH, visX, visRight, visContentTop, visContentBottom,
    ppb, tintColor, theme, animPhase
  } = ctx

  // Center zero-crossing reference line
  if (midY >= visContentTop && midY <= visContentBottom) {
    const zeroColor = theme.isLight ? [ 0.06, 0.09, 0.16, 0.14 ] : [ 1.0, 1.0, 1.0, 0.09 ]
    scene.pushRect(visX + 1, Math.floor(midY), Math.max(0, visRight - visX - 2), 1, zeroColor)
  }

  const gainMul = Math.pow(10, Math.max(-24, Math.min(12, clip.gainDb || 0)) / 20)
  const step = 2.5
  const startDx = Math.max(2, Math.floor((visX - x) / step) * step)
  const endDx = Math.min(rawW - 2, visRight - x)

  const peaks = clip.peaks
  const hasRealPeaks = peaks && peaks.length > 0
  const naturalBars = loopLayout?.naturalBars || Math.max(0.25, clip.naturalLengthBars || clip.lengthBars || 2.0)
  const isLooping = loopLayout ? loopLayout.isLooping : Boolean(clip.loopEnabled)
  const sourceOffsetBars = Math.max(0, clip.sourceOffsetBars || 0)
  const style = clip.waveStyle || track.waveStyle || "sub808"

  for (let dx = startDx; dx < endDx; dx += step) {
    const px = x + dx
    let ampNorm = 0.25
    let sampleBar = sourceOffsetBars + dx / ppb
    if (isLooping && naturalBars > 0.05) {
      sampleBar = sampleBar % naturalBars
    }

    if (hasRealPeaks) {
      if (sampleBar > naturalBars) {
        ampNorm = 0.02
      } else {
        const u = Math.min(0.9999, Math.max(0, sampleBar / naturalBars))
        const binIdx = Math.floor(u * peaks.length)
        ampNorm = Math.max(0.04, peaks[binIdx])
      }
    } else {
      const sampleX = sampleBar * 68
      if (style === "sub808") {
        const beatEnv = Math.abs(Math.sin(sampleX * 0.095))
        const carrier = Math.abs(Math.cos(sampleX * 0.42 + animPhase * 0.2))
        ampNorm = 0.18 + 0.76 * beatEnv * carrier
      } else if (style === "granular") {
        const cloud = 0.5 + 0.5 * Math.sin(sampleX * 0.055 + 1.2)
        const grain = Math.abs(Math.sin(sampleX * 0.55) * Math.cos(sampleX * 0.23))
        ampNorm = 0.12 + 0.78 * cloud * grain
      } else {
        const transient = Math.pow(Math.abs(Math.sin(sampleX * 0.14)), 3.2)
        const body = 0.22 * Math.abs(Math.cos(sampleX * 0.37))
        ampNorm = Math.min(1.0, 0.12 + transient * 0.85 + body)
      }
    }

    const amp = Math.min(contentH * 0.47, ampNorm * gainMul * (contentH * 0.45))
    const barTop = Math.max(visContentTop, midY - amp)
    const barBot = Math.min(visContentBottom, midY + amp)
    if (barBot > barTop) {
      scene.pushRect(px, barTop, 1.5, Math.max(1, barBot - barTop), tintColor)
    }
  }
}

function emitMidiContent(scene, ctx) {
  const {
    clip, loopLayout, x, rawW, contentTop, contentH, visX, visRight, visContentTop, visContentBottom,
    ppb, beatsPerBar, muted
  } = ctx

  const alpha = muted ? 0.35 : 1.0
  const noteOrange = [ 0.984, 0.573, 0.235, alpha ]
  const noteAmber = [ 0.961, 0.651, 0.137, alpha ]
  const noteCap = [ 0.992, 0.902, 0.541, alpha ]
  const isLooping = loopLayout ? loopLayout.isLooping : Boolean(clip.loopEnabled)
  const naturalBars = loopLayout?.naturalBars || Math.max(0.25, clip.naturalLengthBars || clip.lengthBars || 2.0)

  if (Array.isArray(clip.midiNotes) && clip.midiNotes.length > 0) {
    const minP = clip.midiMinPitch ?? 48
    const maxP = Math.max(minP + 1, clip.midiMaxPitch ?? 84)
    const range = maxP - minP
    const beatPx = ppb / beatsPerBar
    const offsetBeats = (clip.sourceOffsetBars || 0) * beatsPerBar
    const naturalBeats = Math.max(beatsPerBar * 0.25, naturalBars * beatsPerBar)
    const clipBeats = clip.lengthBars * beatsPerBar
    const totalRepeats = isLooping ? Math.ceil((offsetBeats + clipBeats) / naturalBeats) : 1
    const visStartBeat = Math.max(0, (visX - x) / beatPx)
    const visEndBeat = Math.min(clipBeats, (visRight - x) / beatPx)
    const firstRep = isLooping ? Math.max(0, Math.floor((visStartBeat + offsetBeats) / naturalBeats) - 1) : 0
    const lastRep = isLooping ? Math.min(totalRepeats - 1, Math.ceil((visEndBeat + offsetBeats) / naturalBeats)) : 0

    for (let rep = firstRep; rep <= lastRep; rep++) {
      const repOffsetBeats = rep * naturalBeats
      for (let i = 0; i < clip.midiNotes.length; i++) {
        const n = clip.midiNotes[i]
        const relStart = n.startBeat + repOffsetBeats - offsetBeats
        if (relStart >= clipBeats) continue
        const relEnd = Math.min(clipBeats, relStart + Math.max(0.125, n.durationBeats))
        if (relEnd <= 0) continue

        const nx1 = Math.max(visX + 2, x + Math.max(0, relStart) * beatPx)
        const nx2 = Math.min(visRight - 2, x + relEnd * beatPx)
        const nw = nx2 - nx1
        if (nw < 1.5) continue

        const normPitch = 1.0 - (n.pitch - minP) / range
        const ny = contentTop + normPitch * Math.max(4, contentH - 6)
        const nh = Math.min(4.5, Math.max(2.5, contentH / 8))
        if (ny + nh < visContentTop || ny > visContentBottom) continue

        const y1 = Math.max(visContentTop, ny)
        const y2 = Math.min(visContentBottom, ny + nh)
        const color = (n.velocity || 0.7) > 0.72 ? noteOrange : noteAmber
        scene.pushRect(nx1, y1, nw, y2 - y1, color)
        if (nw >= 4) {
          scene.pushRect(nx1, y1, 2, y2 - y1, noteCap)
        }
      }
    }
    return
  }

  // Deterministic stepped arpeggio MIDI notes fallback (loops cleanly modulo naturalBars when stretched!)
  const noteWidth = 9
  const gap = 4
  const stepX = noteWidth + gap
  const patternOffsets = [ 0.72, 0.54, 0.34, 0.18, 0.38, 0.58, 0.74, 0.46, 0.26, 0.48, 0.68, 0.32 ]
  const sourceOffsetBars = Math.max(0, clip.sourceOffsetBars || 0)
  for (let dx = 4; dx < rawW - noteWidth - 2; dx += stepX) {
    const nx = x + dx
    if (nx + noteWidth < visX || nx > visRight) continue
    let sampleBar = sourceOffsetBars + dx / ppb
    if (isLooping && naturalBars > 0.05) {
      sampleBar = sampleBar % naturalBars
    }
    const idx = Math.floor((sampleBar * 68) / stepX)
    const normY = patternOffsets[((idx % patternOffsets.length) + patternOffsets.length) % patternOffsets.length]
    const ny = contentTop + normY * Math.max(4, contentH - 7)
    if (ny + 4.5 >= visContentTop && ny <= visContentBottom) {
      const y1 = Math.max(visContentTop, ny)
      const y2 = Math.min(visContentBottom, ny + 4.5)
      const cx1 = Math.max(visX + 1, nx)
      const cx2 = Math.min(visRight - 1, nx + noteWidth)
      if (cx2 > cx1) {
        scene.pushRect(cx1, y1, cx2 - cx1, y2 - y1, idx % 3 === 0 ? noteOrange : noteAmber)
        if (cx2 - cx1 >= 3) {
          scene.pushRect(cx1, y1, Math.min(2, cx2 - cx1), y2 - y1, noteCap)
        }
      }
    }
  }
}

function emitAutomationCurve(scene, ctx) {
  const {
    track, trackIndex, laneTop, laneHeight, rulerHeight, width, height,
    zoom, scrollX, hoveredNode, cAmber, cWarm, cObsidian
  } = ctx

  const pts = track.automation
  const padTop = 18
  const usableH = laneHeight - padTop - 8
  const laneBottom = Math.min(height, laneTop + laneHeight - 3)
  if (laneBottom <= rulerHeight) return

  const screenPts = pts.map((pt) => ({
    x: barToX(pt.bar, zoom, scrollX),
    y: Math.max(rulerHeight, Math.min(height, laneTop + padTop + (1.0 - pt.value) * usableH))
  }))

  const fillColor = withAlpha(cAmber, 0.08)
  for (let i = 0; i < screenPts.length - 1; i++) {
    const p1 = screenPts[i]
    const p2 = screenPts[i + 1]
    if (p2.x < -10 || p1.x > width + 10) continue

    // Soft envelope fill under segment (2 triangles forming trapezoid)
    scene.pushQuadTris(p1.x, p1.y, p2.x, p2.y, p2.x, laneBottom, p1.x, laneBottom, fillColor)
    // Anti-aliased envelope curve line
    scene.pushLine(p1.x, p1.y, p2.x, p2.y, 1.7, cAmber)
  }

  for (let nIdx = 0; nIdx < screenPts.length; nIdx++) {
    const p = screenPts[nIdx]
    if (p.x < -8 || p.x > width + 8) continue
    if (p.y < rulerHeight + 2 || p.y > height - 2) continue

    const isHovered = hoveredNode && hoveredNode.trackIndex === trackIndex && hoveredNode.nodeIndex === nIdx
    const r = isHovered ? 4.6 : 3.2
    scene.pushCircle(p.x, p.y, r + 1.2, cObsidian)
    scene.pushCircle(p.x, p.y, r, isHovered ? cWarm : cAmber)
  }
}

function emitRuler(scene, ctx) {
  const {
    width, rulerHeight, zoom, scrollX, ppb, beatsPerBar,
    barStride = 1, labelStride = 1,
    firstVisibleBar, lastVisibleBar, loopEnabled, loopStartBar, loopEndBar,
    markers, selectedMarkerId, hoveredMarkerId, hoveredMarkerDeleteId,
    theme, cRuler, cBorderCard, cBorderElev, cBorderSubtle, cAmber, cObsidian
  } = ctx

  // Solid ruler bar background & bottom border
  scene.pushRect(0, 0, width, rulerHeight, cRuler)
  scene.pushRect(0, rulerHeight - 1, width, 1, cBorderCard)

  // Loop Brace Bar along top 7px of ruler
  if (loopEndBar > loopStartBar) {
    const lx1 = barToX(loopStartBar, zoom, scrollX)
    const lx2 = barToX(loopEndBar, zoom, scrollX)
    const visL1 = Math.max(0, lx1)
    const visL2 = Math.min(width, lx2)
    if (visL2 > visL1) {
      const braceColor = loopEnabled ? withAlpha(cAmber, 0.85) : withAlpha(cBorderElev, 0.65)
      scene.pushRect(visL1, 1, visL2 - visL1, 6, braceColor, 1)
      // Left & right loop end caps (triangles)
      if (lx1 >= -4 && lx1 <= width + 4) {
        scene.pushTriangle(lx1, 1, lx1 + 7, 1, lx1, 10, loopEnabled ? cAmber : cBorderElev)
      }
      if (lx2 >= -4 && lx2 <= width + 4) {
        scene.pushTriangle(lx2, 1, lx2 - 7, 1, lx2, 10, loopEnabled ? cAmber : cBorderElev)
      }
    }
  }

  const beatStepPx = ppb / beatsPerBar

  for (let bar = firstVisibleBar; bar <= lastVisibleBar; bar += barStride) {
    const x = Math.floor(barToX(bar, zoom, scrollX))
    if (x >= -2 && x <= width + 2) {
      scene.pushRect(x, rulerHeight - 8, 1, 8, cBorderElev)
      if ((bar - 1) % labelStride === 0) {
        const barLabel = barStride >= 4 ? `${bar}` : `${bar}.1`
        scene.pushText(barLabel, x + 4, 15, theme.textMuted, {
          font: "600 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
        })
      }
    }

    if (barStride === 1 && beatStepPx >= 11) {
      const minBeat = Math.max(1, Math.floor(-x / beatStepPx))
      const maxBeat = Math.min(beatsPerBar - 1, Math.ceil((width - x) / beatStepPx))
      for (let b = minBeat; b <= maxBeat; b++) {
        const bx = Math.floor(x + b * beatStepPx)
        if (bx >= 0 && bx <= width) {
          scene.pushRect(bx, rulerHeight - 4, 1, 4, cBorderSubtle)
          if (beatStepPx >= 42) {
            scene.pushText(`${bar}.${b + 1}`, bx + 3, 15, theme.textMuted, {
              font: "500 8.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
            })
          }
        }
      }
    }
  }

  // Arrangement Marker Flags neatly placed right beside bar labels so "1.1", "5.1" stay clear
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i]
    const isSelected = Boolean(selectedMarkerId && selectedMarkerId === m.id)
    const isHovered = Boolean(hoveredMarkerId && hoveredMarkerId === m.id)
    const showDeleteBtn = isSelected || isHovered
    const rect = getMarkerFlagRect(m, zoom, scrollX, showDeleteBtn)
    if (rect.mx < -120 || rect.mx > width + 20) continue

    const mColor = parseCssColor(m.color || theme.accentAmber, cAmber)
    scene.pushRect(rect.mx, 10, isSelected ? 2 : 1.5, 18, mColor)
    scene.pushTriangle(rect.mx, 12, rect.mx + 6, 15, rect.mx, 18, mColor)
    scene.pushRect(rect.flagX, rect.flagY, rect.flagW, rect.flagH, withAlpha(mColor, isSelected ? 1.0 : 0.9), 2)

    if (isSelected) {
      scene.pushStrokeRect(rect.flagX - 0.5, rect.flagY - 0.5, rect.flagW + 1, rect.flagH + 1, theme.isLight ? cObsidian : [ 1.0, 1.0, 1.0, 0.92 ], 1)
    }

    scene.pushText(rect.label, rect.flagX + 4, rect.flagY + rect.flagH / 2, theme.isLight ? "#ffffff" : "#09090b", {
      font: "700 8.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      clipRect: { x: rect.flagX + 2, y: rect.flagY, w: Math.max(0, rect.textW - 4), h: rect.flagH }
    })

    if (showDeleteBtn && rect.deleteX !== null) {
      const isDelHover = Boolean(hoveredMarkerDeleteId && hoveredMarkerDeleteId === m.id)
      const delBg = isDelHover ? [ 0.86, 0.15, 0.15, 0.96 ] : [ 0.04, 0.04, 0.05, 0.35 ]
      scene.pushRect(rect.deleteX, rect.flagY + 1, rect.deleteW - 1, rect.flagH - 2, delBg, 1.5)
      scene.pushText("×", rect.deleteX + (rect.deleteW - 1) / 2, rect.flagY + rect.flagH / 2 + 0.5, isDelHover ? "#ffffff" : (theme.isLight ? "#ffffff" : "#09090b"), {
        font: "700 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        align: "center"
      })
    }
  }
}
