// app/javascript/lib/dsp_rack_renderer.js
// Pure high-DPI Canvas renderers & logarithmic coordinate math for the
// Saanskara Backend (Ruby/Rust/C23) <-> Frontend (WebAudio) DSP Rack.

export const EQ_MIN_HZ = 20
export const EQ_MAX_HZ = 20000
export const EQ_MIN_DB = -18
export const EQ_MAX_DB = 18

export function freqToNormX(hz) {
  const raw = Number(hz)
  const safeHz = Math.max(EQ_MIN_HZ, Math.min(EQ_MAX_HZ, Number.isFinite(raw) ? raw : EQ_MIN_HZ))
  return Math.log(safeHz / EQ_MIN_HZ) / Math.log(EQ_MAX_HZ / EQ_MIN_HZ)
}

export function normXToFreq(normX) {
  const raw = Number(normX)
  const t = Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0))
  return EQ_MIN_HZ * Math.pow(EQ_MAX_HZ / EQ_MIN_HZ, t)
}

export function dbToNormY(db) {
  const raw = Number(db)
  const safeDb = Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, Number.isFinite(raw) ? raw : 0))
  return 1.0 - (safeDb - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)
}

export function normYToDb(normY) {
  const raw = Number(normY)
  const t = Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0.5))
  return EQ_MAX_DB - t * (EQ_MAX_DB - EQ_MIN_DB)
}

export function buildEqHandles(dsp, width, height) {
  const padL = 28
  const padR = 12
  const padT = 14
  const padB = 20
  const plotW = Math.max(10, width - padL - padR)
  const plotH = Math.max(10, height - padT - padB)

  const xOf = (hz) => padL + freqToNormX(hz) * plotW
  const yOf = (db) => padT + dbToNormY(db) * plotH

  return [
    {
      id: "hpf",
      label: "HPF",
      x: xOf(dsp.hpf_hz ?? 20),
      y: yOf(-3.0),
      color: "#2dd4bf",
      readout: `${Math.round(dsp.hpf_hz ?? 20)}Hz`
    },
    {
      id: "low_shelf",
      label: "LOW",
      x: xOf(100),
      y: yOf(dsp.low_shelf_db ?? 0),
      color: "#f59e0b",
      readout: `${Number(dsp.low_shelf_db ?? 0).toFixed(1)}dB`
    },
    {
      id: "mid_peak",
      label: "MID",
      x: xOf(dsp.mid_peak_hz ?? 1200),
      y: yOf(dsp.mid_peak_db ?? 0),
      color: "#facc15",
      readout: `${Math.round(dsp.mid_peak_hz ?? 1200)}Hz ${Number(dsp.mid_peak_db ?? 0) >= 0 ? "+" : ""}${Number(dsp.mid_peak_db ?? 0).toFixed(1)}dB`
    },
    {
      id: "high_shelf",
      label: "HIGH",
      x: xOf(8000),
      y: yOf(dsp.high_shelf_db ?? 0),
      color: "#38bdf8",
      readout: `${Number(dsp.high_shelf_db ?? 0).toFixed(1)}dB`
    },
    {
      id: "lpf",
      label: "LPF",
      x: xOf(dsp.lpf_hz ?? 20000),
      y: yOf(-3.0),
      color: "#fb923c",
      readout: `${(Number(dsp.lpf_hz ?? 20000) / 1000).toFixed(1)}k`
    }
  ]
}

export function hitTestEqHandle(handles, x, y, radius = 16) {
  let best = null
  let bestDist = radius
  for (const h of handles) {
    const d = Math.hypot(h.x - x, h.y - y)
    if (d <= bestDist) {
      bestDist = d
      best = h
    }
  }
  return best
}

function readThemePalette() {
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") {
    return {
      bg: "#09090b",
      cyan: "#14b8a6",
      amber: "#f59e0b",
      border: "#262320",
      muted: "#8e8a83",
      text: "#f4f4f0"
    }
  }
  const styles = getComputedStyle(document.documentElement)
  return {
    bg: styles.getPropertyValue("--saanskara-bg-obsidian").trim() || "#09090b",
    cyan: styles.getPropertyValue("--saanskara-accent-cyan").trim() || "#14b8a6",
    amber: styles.getPropertyValue("--saanskara-accent-amber").trim() || "#f59e0b",
    border: styles.getPropertyValue("--saanskara-border-subtle").trim() || "#262320",
    muted: styles.getPropertyValue("--saanskara-text-muted").trim() || "#8e8a83",
    text: styles.getPropertyValue("--saanskara-text-primary").trim() || "#f4f4f0"
  }
}

export function renderEqCanvas(canvas, { dsp, frequencyResponse, fftBands, activeHandleId = null } = {}) {
  if (!canvas) return []
  const dpr = window.devicePixelRatio || 1
  const cssW = canvas.clientWidth || 560
  const cssH = canvas.clientHeight || 210
  const w = Math.floor(cssW * dpr)
  const h = Math.floor(cssH * dpr)
  if (w <= 0 || h <= 0) return []
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }

  const ctx = canvas.getContext("2d")
  const pal = readThemePalette()
  ctx.save()
  ctx.scale(dpr, dpr)
  ctx.clearRect(0, 0, cssW, cssH)

  const padL = 28
  const padR = 12
  const padT = 14
  const padB = 20
  const plotW = Math.max(10, cssW - padL - padR)
  const plotH = Math.max(10, cssH - padT - padB)
  const xOf = (hz) => padL + freqToNormX(hz) * plotW
  const yOf = (db) => padT + dbToNormY(db) * plotH

  // Background grid
  ctx.fillStyle = pal.bg
  ctx.fillRect(0, 0, cssW, cssH)

  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace"
  ctx.textBaseline = "middle"

  // Horizontal dB lines
  for (const db of [ 12, 6, 0, -6, -12, -18 ]) {
    const y = yOf(db)
    ctx.strokeStyle = db === 0 ? "rgba(245, 158, 11, 0.28)" : "rgba(142, 138, 131, 0.14)"
    ctx.lineWidth = db === 0 ? 1.2 : 0.8
    ctx.beginPath()
    ctx.moveTo(padL, y)
    ctx.lineTo(cssW - padR, y)
    ctx.stroke()

    ctx.fillStyle = pal.muted
    ctx.textAlign = "right"
    ctx.fillText(`${db > 0 ? "+" : ""}${db}`, padL - 4, y)
  }

  // Vertical logarithmic frequency markers
  const freqTicks = [
    { hz: 30, label: "30" },
    { hz: 60, label: "60" },
    { hz: 125, label: "125" },
    { hz: 250, label: "250" },
    { hz: 500, label: "500" },
    { hz: 1000, label: "1k" },
    { hz: 2000, label: "2k" },
    { hz: 4000, label: "4k" },
    { hz: 8000, label: "8k" },
    { hz: 16000, label: "16k" }
  ]
  for (const tick of freqTicks) {
    const x = xOf(tick.hz)
    ctx.strokeStyle = "rgba(142, 138, 131, 0.12)"
    ctx.lineWidth = 0.8
    ctx.beginPath()
    ctx.moveTo(x, padT)
    ctx.lineTo(x, padT + plotH)
    ctx.stroke()

    ctx.fillStyle = pal.muted
    ctx.textAlign = "center"
    ctx.fillText(tick.label, x, cssH - 9)
  }

  // Live FFT spectrum backdrop from frontend Master Bus
  if (fftBands && fftBands.length > 0) {
    const count = fftBands.length
    const barStep = plotW / count
    ctx.beginPath()
    ctx.moveTo(padL, padT + plotH)
    for (let i = 0; i < count; i++) {
      const val = Math.max(0, Math.min(1, fftBands[i] || 0))
      const bx = padL + (i + 0.5) * barStep
      const by = padT + plotH - val * plotH * 0.9
      ctx.lineTo(bx, by)
    }
    ctx.lineTo(padL + plotW, padT + plotH)
    ctx.closePath()
    ctx.fillStyle = "rgba(20, 184, 166, 0.16)"
    ctx.fill()
  }

  // C23-computed complex frequency response curve
  const freqs = frequencyResponse?.freqs_hz
  const mags = frequencyResponse?.mag_db
  const enabled = dsp?.enabled !== false

  if (Array.isArray(freqs) && Array.isArray(mags) && freqs.length >= 2) {
    const zeroY = yOf(0)
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH)
    grad.addColorStop(0, enabled ? "rgba(245, 158, 11, 0.30)" : "rgba(113, 113, 122, 0.12)")
    grad.addColorStop(0.5, enabled ? "rgba(20, 184, 166, 0.16)" : "rgba(113, 113, 122, 0.06)")
    grad.addColorStop(1, "rgba(20, 184, 166, 0.02)")

    ctx.beginPath()
    ctx.moveTo(xOf(freqs[0]), zeroY)
    for (let i = 0; i < freqs.length; i++) {
      ctx.lineTo(xOf(freqs[i]), yOf(mags[i]))
    }
    ctx.lineTo(xOf(freqs[freqs.length - 1]), zeroY)
    ctx.closePath()
    ctx.fillStyle = grad
    ctx.fill()

    ctx.beginPath()
    for (let i = 0; i < freqs.length; i++) {
      const px = xOf(freqs[i])
      const py = yOf(mags[i])
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.strokeStyle = enabled ? pal.cyan : pal.muted
    ctx.lineWidth = 2.2
    ctx.stroke()
  }

  // Draggable interactive handles
  const handles = buildEqHandles(dsp || {}, cssW, cssH)
  for (const handle of handles) {
    const isActive = activeHandleId === handle.id
    ctx.save()
    ctx.beginPath()
    ctx.arc(handle.x, handle.y, isActive ? 7.5 : 5.5, 0, Math.PI * 2)
    ctx.fillStyle = enabled ? handle.color : "#52525b"
    ctx.fill()
    ctx.lineWidth = isActive ? 2.5 : 1.5
    ctx.strokeStyle = pal.bg
    ctx.stroke()

    // Compact label chip
    ctx.font = "bold 8.5px ui-monospace, SFMono-Regular, Menlo, monospace"
    ctx.textAlign = "center"
    ctx.fillStyle = isActive ? pal.text : handle.color
    const labelY = handle.y < padT + 20 ? handle.y + 15 : handle.y - 12
    ctx.fillText(isActive ? `${handle.label} ${handle.readout}` : handle.label, handle.x, labelY)
    ctx.restore()
  }

  ctx.restore()
  return handles
}

export function renderTransferCanvas(canvas, { dsp, transferCurve, telemetry } = {}) {
  if (!canvas) return
  const dpr = window.devicePixelRatio || 1
  const cssW = canvas.clientWidth || 320
  const cssH = canvas.clientHeight || 104
  const w = Math.floor(cssW * dpr)
  const h = Math.floor(cssH * dpr)
  if (w <= 0 || h <= 0) return
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }

  const ctx = canvas.getContext("2d")
  const pal = readThemePalette()
  ctx.save()
  ctx.scale(dpr, dpr)
  ctx.clearRect(0, 0, cssW, cssH)
  ctx.fillStyle = pal.bg
  ctx.fillRect(0, 0, cssW, cssH)

  const meterZoneW = 92
  const plotX = 12
  const plotY = 10
  const plotW = Math.max(40, cssW - meterZoneW - 20)
  const plotH = Math.max(40, cssH - 20)

  // Center axes
  ctx.strokeStyle = "rgba(142, 138, 131, 0.18)"
  ctx.lineWidth = 0.8
  ctx.beginPath()
  ctx.moveTo(plotX, plotY + plotH / 2)
  ctx.lineTo(plotX + plotW, plotY + plotH / 2)
  ctx.moveTo(plotX + plotW / 2, plotY)
  ctx.lineTo(plotX + plotW / 2, plotY + plotH)
  ctx.stroke()

  // Unity 1:1 diagonal reference
  ctx.save()
  ctx.setLineDash([ 3, 3 ])
  ctx.strokeStyle = "rgba(142, 138, 131, 0.35)"
  ctx.beginPath()
  ctx.moveTo(plotX, plotY + plotH)
  ctx.lineTo(plotX + plotW, plotY)
  ctx.stroke()
  ctx.restore()

  // C23 nonlinear transfer curve
  if (Array.isArray(transferCurve) && transferCurve.length >= 2) {
    ctx.beginPath()
    const n = transferCurve.length
    for (let i = 0; i < n; i++) {
      const xNorm = i / (n - 1)
      const yVal = Math.max(-1, Math.min(1, Number(transferCurve[i]) || 0))
      const px = plotX + xNorm * plotW
      const py = plotY + (1 - (yVal + 1) * 0.5) * plotH
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.strokeStyle = dsp?.enabled !== false ? pal.amber : pal.muted
    ctx.lineWidth = 2.0
    ctx.stroke()
  }

  // Right-side Gain Reduction (GR) & Limiter bars
  const mx = cssW - meterZoneW + 4
  const mw = meterZoneW - 14
  const grDb = Math.abs(Number(telemetry?.gain_reduction_db || 0))
  const limDb = Math.abs(Number(telemetry?.limiter_reduction_db || 0))
  const grPct = Math.min(1, grDb / 18.0)
  const limPct = Math.min(1, limDb / 12.0)

  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace"
  ctx.textAlign = "left"
  ctx.fillStyle = pal.muted
  ctx.fillText("COMP GR", mx, 18)
  ctx.fillStyle = pal.amber
  ctx.textAlign = "right"
  ctx.fillText(`-${grDb.toFixed(1)}dB`, mx + mw, 18)

  ctx.fillStyle = "#18181b"
  ctx.fillRect(mx, 24, mw, 10)
  ctx.fillStyle = pal.amber
  ctx.fillRect(mx, 24, mw * grPct, 10)

  ctx.textAlign = "left"
  ctx.fillStyle = pal.muted
  ctx.fillText("LIMITER", mx, 54)
  ctx.fillStyle = "#ef4444"
  ctx.textAlign = "right"
  ctx.fillText(`-${limDb.toFixed(1)}dB`, mx + mw, 54)

  ctx.fillStyle = "#18181b"
  ctx.fillRect(mx, 60, mw, 10)
  ctx.fillStyle = "#ef4444"
  ctx.fillRect(mx, 60, mw * limPct, 10)

  // THD / Drive saturation badge
  const thd = Number(telemetry?.harmonic_saturation_pct || 0)
  ctx.textAlign = "left"
  ctx.fillStyle = pal.muted
  ctx.fillText("SAT THD", mx, 88)
  ctx.textAlign = "right"
  ctx.fillStyle = pal.cyan
  ctx.fillText(`${thd.toFixed(1)}%`, mx + mw, 88)

  ctx.restore()
}

export function renderScopeCanvas(canvas, { waveformPreview, enabled = true } = {}) {
  if (!canvas) return
  const dpr = window.devicePixelRatio || 1
  const cssW = canvas.clientWidth || 320
  const cssH = canvas.clientHeight || 86
  const w = Math.floor(cssW * dpr)
  const h = Math.floor(cssH * dpr)
  if (w <= 0 || h <= 0) return
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }

  const ctx = canvas.getContext("2d")
  const pal = readThemePalette()
  ctx.save()
  ctx.scale(dpr, dpr)
  ctx.clearRect(0, 0, cssW, cssH)
  ctx.fillStyle = pal.bg
  ctx.fillRect(0, 0, cssW, cssH)

  const midY = cssH * 0.5
  ctx.strokeStyle = "rgba(142, 138, 131, 0.16)"
  ctx.lineWidth = 0.8
  ctx.beginPath()
  ctx.moveTo(0, midY)
  ctx.lineTo(cssW, midY)
  ctx.stroke()

  const drawWave = (arr, color, lineWidth, dashed = false) => {
    if (!Array.isArray(arr) || arr.length < 2) return
    ctx.save()
    if (dashed) ctx.setLineDash([ 3, 2 ])
    ctx.beginPath()
    const stepX = cssW / (arr.length - 1)
    for (let i = 0; i < arr.length; i++) {
      const s = Math.max(-1, Math.min(1, Number(arr[i]) || 0))
      const x = i * stepX
      const y = midY - s * (cssH * 0.42)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.strokeStyle = color
    ctx.lineWidth = lineWidth
    ctx.stroke()
    ctx.restore()
  }

  drawWave(waveformPreview?.in, "rgba(142, 138, 131, 0.55)", 1.1, true)
  drawWave(waveformPreview?.out, enabled ? pal.cyan : pal.muted, 1.8, false)

  ctx.font = "8.5px ui-monospace, SFMono-Regular, Menlo, monospace"
  ctx.fillStyle = "rgba(142, 138, 131, 0.75)"
  ctx.textAlign = "left"
  ctx.fillText("DRY IN", 6, 11)
  ctx.fillStyle = enabled ? pal.cyan : pal.muted
  ctx.textAlign = "right"
  ctx.fillText("RUST+C OUT", cssW - 6, 11)

  ctx.restore()
}
