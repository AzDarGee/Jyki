// app/javascript/lib/master_meter_engine.js
// Shared Rust + C99 WASM Master Oscilloscope, 128-Band FFT Spectrum, L/R Peak Bars & LUFS Engine

export class MasterMeterEngine {
  constructor({ masterBus, initialMode = "wave", onTargets = () => ({}) } = {}) {
    this.masterBus = masterBus
    this.mode = initialMode === "fft" ? "fft" : "wave"
    this.onTargets = onTargets
    this.meterWasm = null
    this.fftPeakHold = new Float32Array(128)
    this.emptyFftBars = new Float32Array(128)
    this.lastTickMs = 0
    this.scopeVisualGain = 2.5
    this.rafId = null
  }

  async initWasm() {
    try {
      const resp = await fetch("/wasm/jyki_master_meter.wasm")
      if (!resp.ok) throw new Error(`HTTP ${resp.status} loading jyki_master_meter.wasm`)
      const bytes = await resp.arrayBuffer()
      const { instance } = await WebAssembly.instantiate(bytes, {})
      this.meterWasm = instance.exports
      this.meterWasm.meter_reset?.()
      this.meterWasm.meter_set_mode?.(this.mode === "fft" ? 1 : 0)
      return this.meterWasm
    } catch (err) {
      console.error("❌ [MasterMeter] WASM load failed:", err)
      return null
    }
  }

  setMode(mode) {
    this.mode = mode === "fft" ? "fft" : "wave"
    this.meterWasm?.meter_set_mode?.(this.mode === "fft" ? 1 : 0)
    return this.mode
  }

  toggleMode() {
    return this.setMode(this.mode === "wave" ? "fft" : "wave")
  }

  start() {
    if (this.rafId) return
    const tick = (nowMs) => {
      this.renderFrame(nowMs)
      this.rafId = requestAnimationFrame(tick)
    }
    this.rafId = requestAnimationFrame(tick)
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  renderFrame(nowMs) {
    const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - (this.lastTickMs || nowMs)) / 1000.0))
    this.lastTickMs = nowMs

    const audioData = this.masterBus?.readStereoSamples()
    const isFftMode = this.mode === "fft"
    let scopeWave = null
    let scopeLen = 0
    let fftBars = null
    let barPctL = 2
    let barPctR = 2
    let lufsVal = -70.0
    let peakLevel = 0.0
    let hasSignal = false

    if (audioData && this.meterWasm) {
      const mem = new Float32Array(this.meterWasm.memory.buffer)
      const srcLen = audioData.left.length
      const n = Math.min(2048, srcLen)
      const startIdx = srcLen - n
      const lOffset = this.meterWasm.meter_left_ptr() >> 2
      const rOffset = this.meterWasm.meter_right_ptr() >> 2

      mem.set(audioData.left.subarray(startIdx, srcLen), lOffset)
      mem.set(audioData.right.subarray(startIdx, srcLen), rOffset)

      scopeLen = this.meterWasm.meter_process(n, audioData.sampleRate, dtSec)
      barPctL = this.meterWasm.meter_bar_pct_l()
      barPctR = this.meterWasm.meter_bar_pct_r()
      lufsVal = this.meterWasm.meter_lufs()

      if (isFftMode && this.meterWasm.meter_fft_ptr) {
        const fOffset = this.meterWasm.meter_fft_ptr() >> 2
        fftBars = mem.subarray(fOffset, fOffset + scopeLen)
      } else {
        const sOffset = this.meterWasm.meter_scope_ptr() >> 2
        scopeWave = mem.subarray(sOffset, sOffset + scopeLen)
      }
      peakLevel = Math.max(this.meterWasm.meter_peak_l(), this.meterWasm.meter_peak_r())
      hasSignal = peakLevel > 0.0015
    } else if (audioData) {
      const left = audioData.left
      const right = audioData.right
      let peakL = 0
      let peakR = 0
      for (let i = 0; i < left.length; i++) {
        const al = Math.abs(left[i])
        const ar = Math.abs(right[i])
        if (al > peakL) peakL = al
        if (ar > peakR) peakR = ar
      }
      peakLevel = Math.max(peakL, peakR)
      hasSignal = peakLevel > 0.0015
      barPctL = peakL > 1e-4 ? Math.max(2, Math.min(100, ((20 * Math.log10(peakL) + 54) / 54) * 100)) : 2
      barPctR = peakR > 1e-4 ? Math.max(2, Math.min(100, ((20 * Math.log10(peakR) + 54) / 54) * 100)) : 2
      if (isFftMode) {
        fftBars = this.masterBus?.readFftBands(128) || this.emptyFftBars
      } else {
        scopeWave = left
        scopeLen = left.length
      }
    }

    const targetScopeGain = peakLevel > 0.002
      ? Math.max(1.5, Math.min(5.0, 0.72 / Math.max(peakLevel, 0.14)))
      : 2.5
    const gainAlpha = 1.0 - Math.exp(-dtSec * 4.0)
    this.scopeVisualGain = (this.scopeVisualGain ?? 2.5) + (targetScopeGain - (this.scopeVisualGain ?? 2.5)) * gainAlpha

    const { canvas, barL, barR, lufsEl } = this.onTargets()

    if (canvas) {
      const dpr = window.devicePixelRatio || 1
      const w = Math.floor(canvas.clientWidth * dpr)
      const h = Math.floor(canvas.clientHeight * dpr)
      if (w > 0 && h > 0) {
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w
          canvas.height = h
        }
        const ctx = canvas.getContext("2d")
        ctx.clearRect(0, 0, w, h)

        const styles = getComputedStyle(document.documentElement)
        const activeColor = styles.getPropertyValue("--saanskara-accent-cyan").trim() || "#14b8a6"
        const alertColor = styles.getPropertyValue("--saanskara-accent-amber").trim() || "#f59e0b"
        const idleColor = styles.getPropertyValue("--saanskara-border-bronze").trim() || "#5c3d1e"
        const midY = h / 2

        if (isFftMode) {
          const activeFftBars = (fftBars && fftBars.length > 0) ? fftBars : this.emptyFftBars
          const count = activeFftBars.length
          if (!this.fftPeakHold || this.fftPeakHold.length !== count) {
            this.fftPeakHold = new Float32Array(count)
          }

          const sampleRate = audioData?.sampleRate || 48000
          const minHz = 20
          const maxHz = Math.min(20000, sampleRate * 0.45)
          const logSpan = Math.log(maxHz / minHz)
          const markers = [
            { hz: 60, label: "60" },
            { hz: 250, label: "250" },
            { hz: 1000, label: "1k" },
            { hz: 4000, label: "4k" },
            { hz: 16000, label: "16k" }
          ]
          ctx.save()
          ctx.font = `${Math.max(8, Math.round(7.5 * dpr))}px ui-monospace, SFMono-Regular, Menlo, monospace`
          ctx.textAlign = "center"
          ctx.textBaseline = "top"
          for (const m of markers) {
            if (m.hz >= maxHz) continue
            const mx = (Math.log(m.hz / minHz) / logSpan) * w
            ctx.fillStyle = "rgba(142, 138, 131, 0.14)"
            ctx.fillRect(Math.round(mx), 0, Math.max(1, Math.floor(dpr * 0.75)), h)
            ctx.fillStyle = "rgba(142, 138, 131, 0.35)"
            ctx.fillText(m.label, mx, 1 * dpr)
          }
          ctx.restore()

          const gap = count > 80 ? Math.max(1, Math.round(1 * dpr)) : Math.max(1, Math.floor(2 * dpr))
          const stepW = w / count
          const barW = Math.max(1, stepW - gap)
          const usableH = h - 2 * dpr

          if (hasSignal) {
            ctx.beginPath()
            ctx.moveTo(0, h)
            for (let i = 0; i < count; i++) {
              const val = Math.max(0, Math.min(1, activeFftBars[i]))
              const cx = (i + 0.5) * stepW
              const cy = h - Math.max(1 * dpr, val * usableH)
              ctx.lineTo(cx, cy)
            }
            ctx.lineTo(w, h)
            ctx.closePath()
            ctx.save()
            ctx.globalAlpha = 0.14
            ctx.fillStyle = activeColor
            ctx.fill()
            ctx.restore()
          }

          const capH = Math.max(1, Math.round(1.25 * dpr))
          for (let i = 0; i < count; i++) {
            const val = Math.max(0, Math.min(1, activeFftBars[i]))
            if (val > this.fftPeakHold[i]) {
              this.fftPeakHold[i] = val
            } else {
              this.fftPeakHold[i] = Math.max(0, this.fftPeakHold[i] - dtSec * 0.42)
            }
            const x = i * stepW
            const barH = Math.max(1 * dpr, val * usableH)
            ctx.fillStyle = val > 0.82 ? alertColor : (hasSignal ? activeColor : idleColor)
            ctx.fillRect(x, h - barH, barW, barH)

            if (this.fftPeakHold[i] > 0.03) {
              const capY = Math.max(0, h - this.fftPeakHold[i] * usableH - capH)
              ctx.fillStyle = alertColor
              ctx.fillRect(x, capY, barW, capH)
            }
          }
        } else {
          ctx.beginPath()
          ctx.strokeStyle = hasSignal ? activeColor : idleColor
          ctx.lineWidth = hasSignal ? Math.max(1.5, 1.5 * dpr) : Math.max(1, 1 * dpr)

          if (scopeWave && scopeLen > 0 && hasSignal) {
            const step = Math.max(1, Math.floor(scopeLen / w))
            let x = 0
            const sliceWidth = w / (scopeLen / step)
            for (let i = 0; i < scopeLen; i += step) {
              const amplified = Math.tanh(scopeWave[i] * this.scopeVisualGain)
              const y = midY + amplified * (h * 0.44)
              if (i === 0) ctx.moveTo(x, y)
              else ctx.lineTo(x, y)
              x += sliceWidth
            }
          } else {
            ctx.moveTo(0, midY)
            ctx.lineTo(w, midY)
          }
          ctx.stroke()
        }
      }
    }

    if (barL) barL.style.height = `${barPctL.toFixed(1)}%`
    if (barR) barR.style.height = `${barPctR.toFixed(1)}%`
    if (lufsEl) {
      lufsEl.textContent = lufsVal <= -65.0 ? "-inf LUFS" : `${lufsVal.toFixed(1)} LUFS`
    }
  }
}
