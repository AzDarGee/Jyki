// app/javascript/controllers/dsp_rack_controller.js
// Visual Interactive Mastering DSP Rack — Hooks the Backend Ruby -> Rust -> C23
// DSP Engine directly to the Frontend Web Audio `JykiMasterAudioBus` with live
// draggable EQ curve, FFT overlay, transfer curve, Pre/Post scope, and auditioning.

import { Controller } from "@hotwired/stimulus"
import { getJykiMasterBus } from "lib/master_audio_bus"
import { DEFAULT_MAIN_DSP, sanitizeMainDspConfig } from "lib/playback_sync"
import {
  normXToFreq,
  normYToDb,
  hitTestEqHandle,
  renderEqCanvas,
  renderTransferCanvas,
  renderScopeCanvas
} from "lib/dsp_rack_renderer"

export default class extends Controller {
  static targets = [
    "eqCanvas",
    "transferCanvas",
    "scopeCanvas",
    "engineBadge",
    "engineStackReadout",
    "syncBadge",
    "hookupToggleButton",
    "powerButton",
    "presetSelect",
    "signalSourceSelect",
    "masterLevelSlider",
    "masterLevelReadout",
    "masterMuteButton",
    "paramSlider",
    "paramReadout",
    "inLufsReadout",
    "outLufsReadout",
    "peakReadout",
    "corrReadout",
    "corrBar",
    "execTimeReadout",
    "biquadReadout",
    "bridgeStatus",
    "processButton",
    "auditionButton"
  ]

  static values = {
    projectUuid: { type: String, default: "" },
    presets: { type: Array, default: [] }
  }

  connect() {
    this.masterBus = getJykiMasterBus()
    this.evalTimer = null
    this.rafId = null
    this.activeDragHandle = null
    this.eqHandles = []
    this.lastPayload = null
    this.lastProcessedStereo = null

    this.boundOpenEvent = () => this.open()
    this.boundBusUpdate = (evt) => this.onBusEvent(evt)
    window.addEventListener("jyki:open-dsp-rack", this.boundOpenEvent)
    this.unsubscribeBus = this.masterBus.subscribe(this.boundBusUpdate)

    // Initial silent hookup so Frontend WebAudio WaveShaper & telemetry connect to Ruby->Rust->C23 immediately
    this.fetchBackendSnapshot({ silent: true })
  }

  disconnect() {
    this.stopAnimationLoop()
    if (this.evalTimer) clearTimeout(this.evalTimer)
    window.removeEventListener("jyki:open-dsp-rack", this.boundOpenEvent)
    if (this.unsubscribeBus) this.unsubscribeBus()
  }

  open() {
    if (typeof this.element.showModal === "function") {
      if (!this.element.open) this.element.showModal()
    } else {
      this.element.setAttribute("open", "open")
    }
    this.syncControlsFromBus()
    this.startAnimationLoop()
    this.evaluateBackendDsp({ immediate: true })
  }

  close() {
    this.stopAnimationLoop()
    if (typeof this.element.close === "function" && this.element.open) {
      this.element.close()
    } else {
      this.element.removeAttribute("open")
    }
  }

  handleBackdropClick(event) {
    if (event.target === this.element) {
      this.close()
    }
  }

  onBusEvent(evt) {
    if (!evt) return
    if (evt.type === "master-dsp-state" || evt.type === "master-volume" || evt.type === "sync-state") {
      this.syncControlsFromBus()
      if (this.element.open && evt.origin !== "dsp_rack") {
        this.evaluateBackendDsp()
      }
    } else if (evt.type === "backend-dsp-sync" || evt.type === "backend-dsp-hookup") {
      this.syncBridgeBadges()
    }
  }

  startAnimationLoop() {
    if (this.rafId) return
    const tick = () => {
      if (!this.element.open) {
        this.rafId = null
        return
      }
      this.renderCanvases()
      this.rafId = requestAnimationFrame(tick)
    }
    this.rafId = requestAnimationFrame(tick)
  }

  stopAnimationLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  // --- USER CONTROLS & TWEAKS ---

  updateParam(event) {
    const input = event.currentTarget
    const param = input.dataset.dspParam
    const val = Number(input.value)
    if (!param || !Number.isFinite(val)) return
    this.commitMasterOutPatch({ master_dsp: { [param]: val, preset: "custom" } })
  }

  resetParam(event) {
    const input = event.currentTarget
    const param = input.dataset.dspParam
    const def = Number(input.dataset.defaultValue)
    if (!param || !Number.isFinite(def)) return
    this.commitMasterOutPatch({ master_dsp: { [param]: def, preset: "custom" } })
  }

  updateMasterLevel(event) {
    const db = Number(event.currentTarget.value)
    if (!Number.isFinite(db)) return
    this.commitMasterOutPatch({ master_volume_db: db })
  }

  resetMasterLevel() {
    this.commitMasterOutPatch({ master_volume_db: 0.0 })
  }

  toggleMute() {
    const active = this.masterBus.getActiveMasterOutState()
    this.commitMasterOutPatch({ master_dsp: { muted: !active.dsp.muted } })
  }

  togglePower() {
    const active = this.masterBus.getActiveMasterOutState()
    this.commitMasterOutPatch({ master_dsp: { enabled: !(active.dsp.enabled !== false) } })
  }

  toggleProjectSync() {
    const nextSynced = !this.masterBus.isSyncedToProjectMasterOut()
    this.element.dispatchEvent(
      new CustomEvent("dsp-rack:toggle-project-sync", {
        bubbles: true,
        detail: { synced: nextSynced }
      })
    )
    this.syncControlsFromBus()
    this.evaluateBackendDsp({ immediate: true })
  }

  toggleBackendHookup() {
    const next = !this.masterBus.backendHookupEnabled
    this.masterBus.setBackendHookupEnabled(next)
    this.syncBridgeBadges()
    if (next) {
      this.evaluateBackendDsp({ immediate: true })
    }
  }

  applyPreset(event) {
    const presetId = event.currentTarget.value
    const found = (this.presetsValue || []).find((p) => p.id === presetId)
    if (!found) return
    this.commitMasterOutPatch({
      master_volume_db: found.master_volume_db,
      master_dsp: { ...found.master_dsp, preset: found.id }
    })
  }

  resetAll() {
    const clean = (this.presetsValue || []).find((p) => p.id === "clean_master")
    this.commitMasterOutPatch({
      master_volume_db: clean ? clean.master_volume_db : 0.0,
      master_dsp: clean ? { ...clean.master_dsp } : { ...DEFAULT_MAIN_DSP }
    })
  }

  onSignalSourceChange() {
    this.evaluateBackendDsp({ immediate: true })
  }

  commitMasterOutPatch(patch) {
    // Route through workstation_controller (updates frontend JykiMasterAudioBus immediately + CRDT/DB persistence)
    this.element.dispatchEvent(
      new CustomEvent("dsp-rack:commit-master-out", {
        bubbles: true,
        detail: { patch, origin: "dsp_rack" }
      })
    )
    this.syncControlsFromBus()
    this.evaluateBackendDsp()
  }

  // --- INTERACTIVE DRAGGABLE EQ CANVAS ---

  onEqPointerDown(event) {
    if (!this.hasEqCanvasTarget) return
    const rect = this.eqCanvasTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    const hit = hitTestEqHandle(this.eqHandles, x, y, 18)
    if (!hit) return

    this.activeDragHandle = hit.id
    this.eqCanvasTarget.setPointerCapture?.(event.pointerId)
    this.applyEqDragPosition(hit.id, x, y, rect.width, rect.height)
  }

  onEqPointerMove(event) {
    if (!this.activeDragHandle || !this.hasEqCanvasTarget) return
    const rect = this.eqCanvasTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    this.applyEqDragPosition(this.activeDragHandle, x, y, rect.width, rect.height)
  }

  onEqPointerUp(event) {
    if (!this.activeDragHandle) return
    this.activeDragHandle = null
    this.eqCanvasTarget?.releasePointerCapture?.(event.pointerId)
    this.evaluateBackendDsp({ immediate: true })
  }

  onEqWheel(event) {
    event.preventDefault()
    const active = this.masterBus.getActiveMasterOutState()
    const currentQ = Number(active.dsp.mid_peak_q || 1.0)
    const delta = event.deltaY < 0 ? 0.15 : -0.15
    const nextQ = Math.round(Math.max(0.4, Math.min(6.0, currentQ + delta)) * 100) / 100
    this.commitMasterOutPatch({ master_dsp: { mid_peak_q: nextQ, preset: "custom" } })
  }

  applyEqDragPosition(handleId, x, y, width, height) {
    const padL = 28
    const padR = 12
    const padT = 14
    const padB = 20
    const normX = Math.max(0, Math.min(1, (x - padL) / Math.max(10, width - padL - padR)))
    const normY = Math.max(0, Math.min(1, (y - padT) / Math.max(10, height - padT - padB)))
    const freq = normXToFreq(normX)
    const db = Math.round(Math.max(-12, Math.min(12, normYToDb(normY))) * 10) / 10

    const patch = { preset: "custom" }
    if (handleId === "hpf") {
      patch.hpf_hz = Math.round(Math.max(20, Math.min(400, freq)))
    } else if (handleId === "lpf") {
      patch.lpf_hz = Math.round(Math.max(1000, Math.min(20000, freq)) / 50) * 50
    } else if (handleId === "low_shelf") {
      patch.low_shelf_db = db
    } else if (handleId === "mid_peak") {
      patch.mid_peak_hz = Math.round(Math.max(250, Math.min(6000, freq)))
      patch.mid_peak_db = db
    } else if (handleId === "high_shelf") {
      patch.high_shelf_db = db
    }

    this.commitMasterOutPatch({ master_dsp: patch })
  }

  // --- BACKEND RUBY -> RUST -> C23 BRIDGE CALLS ---

  selectedSignalInfo() {
    const raw = this.hasSignalSourceSelectTarget ? this.signalSourceSelectTarget.value : "0"
    if (raw === "live_bus") return { useLiveBus: true, signalType: 0 }
    return { useLiveBus: false, signalType: Math.max(0, Math.min(3, Number(raw) || 0)) }
  }

  async fetchBackendSnapshot({ silent = false } = {}) {
    try {
      const qs = this.projectUuidValue ? `?project_uuid=${encodeURIComponent(this.projectUuidValue)}` : ""
      const resp = await fetch(`/workstation/dsp${qs}`, {
        headers: { "Accept": "application/json" }
      })
      if (!resp.ok) return
      const payload = await resp.json()
      this.ingestBackendPayload(payload, { silent })
    } catch (_e) {
      // Keep UI responsive offline
    }
  }

  evaluateBackendDsp({ immediate = false } = {}) {
    if (this.evalTimer) clearTimeout(this.evalTimer)
    const run = async () => {
      this.evalTimer = null
      const active = this.masterBus.getActiveMasterOutState()
      const { signalType } = this.selectedSignalInfo()
      const csrfToken = document.querySelector("meta[name='csrf-token']")?.content || ""
      try {
        const resp = await fetch("/workstation/dsp/evaluate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-CSRF-Token": csrfToken
          },
          body: JSON.stringify({
            sample_rate: this.masterBus.ctx?.sampleRate || 48000,
            signal_type: signalType,
            master_out: {
              master_volume_db: active.masterGainDb,
              master_dsp: active.dsp
            }
          })
        })
        if (!resp.ok) return
        const payload = await resp.json()
        this.ingestBackendPayload(payload)
      } catch (_e) {
        if (this.hasBridgeStatusTarget) {
          this.bridgeStatusTarget.textContent = "Backend DSP unreachable — running local WebAudio DSP"
        }
      }
    }

    if (immediate) {
      run()
    } else {
      this.evalTimer = setTimeout(run, 55)
    }
  }

  async runBackendProcess() {
    if (this.hasProcessButtonTarget) this.processButtonTarget.disabled = true
    const active = this.masterBus.getActiveMasterOutState()
    const { useLiveBus, signalType } = this.selectedSignalInfo()
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content || ""

    const body = {
      sample_rate: this.masterBus.ctx?.sampleRate || 48000,
      signal_type: signalType,
      frames: 1024,
      master_out: {
        master_volume_db: active.masterGainDb,
        master_dsp: active.dsp
      }
    }

    let sourceNote = "C23 Test Signal"
    if (useLiveBus) {
      const captured = this.masterBus.captureLiveStereoFrame(1024)
      if (captured.hasSignal) {
        body.left = captured.left
        body.right = captured.right
        body.sample_rate = captured.sampleRate
        sourceNote = "Live Frontend Master Bus Tap"
      } else {
        sourceNote = "C23 Raga Chord (bus idle)"
      }
    }

    try {
      const resp = await fetch("/workstation/dsp/process", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-CSRF-Token": csrfToken
        },
        body: JSON.stringify(body)
      })
      if (!resp.ok) return null
      const payload = await resp.json()
      this.lastProcessedStereo = {
        left: payload.out_left,
        right: payload.out_right,
        sampleRate: payload.sample_rate || 48000
      }
      this.ingestBackendPayload(payload, { sourceNote })
      return payload
    } catch (_e) {
      if (this.hasBridgeStatusTarget) {
        this.bridgeStatusTarget.textContent = "Backend process failed — check server"
      }
      return null
    } finally {
      if (this.hasProcessButtonTarget) this.processButtonTarget.disabled = false
    }
  }

  async auditionBackendOutput() {
    if (this.hasAuditionButtonTarget) this.auditionButtonTarget.disabled = true
    try {
      const payload = await this.runBackendProcess()
      const stereo = payload
        ? { left: payload.out_left, right: payload.out_right, sampleRate: payload.sample_rate || 48000 }
        : this.lastProcessedStereo
      if (stereo?.left?.length) {
        this.masterBus.auditionStereoBuffer(stereo.left, stereo.right, stereo.sampleRate)
        if (this.hasBridgeStatusTarget) {
          const us = Number(payload?.telemetry?.process_time_us || 0).toFixed(1)
          this.bridgeStatusTarget.textContent = `🔊 Auditioning ${stereo.left.length}-frame Rust+C23 output (${us} µs)`
        }
      }
    } finally {
      if (this.hasAuditionButtonTarget) this.auditionButtonTarget.disabled = false
    }
  }

  ingestBackendPayload(payload, { silent = false, sourceNote = null } = {}) {
    if (!payload) return
    this.lastPayload = payload
    // Hook backend Rust+C23 curves, coefficients & telemetry straight into Frontend JykiMasterAudioBus!
    this.masterBus.applyBackendDspSpec(payload, { applyParams: false, notify: !silent })

    this.syncBridgeBadges()
    this.updateTelemetryReadouts(payload, sourceNote)
    if (this.element.open) {
      this.renderCanvases()
    }
  }

  // --- UI SYNC & CANVAS RENDERING ---

  syncControlsFromBus() {
    const active = this.masterBus.getActiveMasterOutState()
    const dsp = sanitizeMainDspConfig(active.dsp)
    const vol = Number(active.masterGainDb || 0)

    if (this.hasMasterLevelSliderTarget) {
      this.masterLevelSliderTarget.value = String(vol.toFixed(1))
    }
    if (this.hasMasterLevelReadoutTarget) {
      this.masterLevelReadoutTarget.textContent = Math.abs(vol) < 0.05
        ? "0.0 dB"
        : `${vol > 0 ? "+" : ""}${vol.toFixed(1)} dB`
    }
    if (this.hasMasterMuteButtonTarget) {
      const muted = Boolean(dsp.muted)
      this.masterMuteButtonTarget.setAttribute("aria-pressed", String(muted))
      this.masterMuteButtonTarget.textContent = muted ? "MUTED" : "MUTE"
    }
    if (this.hasPowerButtonTarget) {
      const enabled = dsp.enabled !== false
      this.powerButtonTarget.setAttribute("aria-pressed", String(enabled))
      this.powerButtonTarget.textContent = enabled ? "⏻ DSP ACTIVE" : "⏻ BYPASSED"
    }
    if (this.hasPresetSelectTarget) {
      const presetVal = dsp.preset || "clean_master"
      const hasOpt = Array.from(this.presetSelectTarget.options).some((o) => o.value === presetVal)
      this.presetSelectTarget.value = hasOpt ? presetVal : "custom"
    }

    this.paramSliderTargets.forEach((slider) => {
      const key = slider.dataset.dspParam
      if (key && key in dsp) {
        slider.value = String(dsp[key])
      }
    })

    this.paramReadoutTargets.forEach((el) => {
      const key = el.dataset.dspReadout
      if (!key || !(key in dsp)) return
      el.textContent = this.formatParamValue(key, dsp[key])
    })

    this.syncBridgeBadges()
  }

  syncBridgeBadges() {
    const state = this.masterBus.getState()
    const synced = Boolean(state.projectMasterSynced)
    const hookupOn = Boolean(state.backendHookupEnabled)
    const engine = this.lastPayload?.engine || state.backendDsp?.engine
    const execUs = this.lastPayload?.telemetry?.process_time_us ?? state.backendDsp?.processTimeUs

    if (this.hasSyncBadgeTarget) {
      this.syncBadgeTarget.textContent = synced ? "🔗 PROJECT MASTER SYNC" : "⛓ LOCAL MASTER SPLIT"
      this.syncBadgeTarget.setAttribute("aria-pressed", String(synced))
      this.syncBadgeTarget.dataset.synced = String(synced)
    }

    if (this.hasHookupToggleButtonTarget) {
      this.hookupToggleButtonTarget.setAttribute("aria-pressed", String(hookupOn))
      this.hookupToggleButtonTarget.textContent = hookupOn ? "⚡ HOOKUP: LIVE" : "⚡ HOOKUP: LOCAL"
    }

    if (this.hasEngineBadgeTarget && engine) {
      const isNative = engine.backend === "native_rust_c"
      const usLabel = execUs !== null && execUs !== undefined ? ` · ${Number(execUs).toFixed(1)} µs` : ""
      this.engineBadgeTarget.textContent = isNative
        ? `NATIVE RUST+C${usLabel}`
        : `RUBY FALLBACK${usLabel}`
      this.engineBadgeTarget.dataset.native = String(isNative)
    }

    if (this.hasEngineStackReadoutTarget && engine?.stack) {
      this.engineStackReadoutTarget.textContent = `${engine.stack} <-> WebAudio Master Bus`
    }
  }

  updateTelemetryReadouts(payload, sourceNote = null) {
    const tel = payload?.telemetry
    if (!tel) return

    if (this.hasInLufsReadoutTarget) {
      this.inLufsReadoutTarget.textContent = tel.in_lufs <= -65 ? "-inf" : `${Number(tel.in_lufs).toFixed(1)} LUFS`
    }
    if (this.hasOutLufsReadoutTarget) {
      this.outLufsReadoutTarget.textContent = tel.out_lufs <= -65 ? "-inf" : `${Number(tel.out_lufs).toFixed(1)} LUFS`
    }
    if (this.hasPeakReadoutTarget) {
      const pk = Math.max(Number(tel.out_peak_l || 0), Number(tel.out_peak_r || 0))
      const pkDb = pk > 1e-5 ? (20 * Math.log10(pk)).toFixed(1) : "-inf"
      this.peakReadoutTarget.textContent = `${pkDb} dBFS`
    }
    if (this.hasCorrReadoutTarget) {
      const corr = Number(tel.stereo_correlation ?? 1)
      this.corrReadoutTarget.textContent = `${corr >= 0 ? "+" : ""}${corr.toFixed(2)}`
      if (this.hasCorrBarTarget) {
        const pct = Math.max(0, Math.min(100, ((corr + 1) * 0.5) * 100))
        this.corrBarTarget.style.width = `${pct.toFixed(1)}%`
      }
    }
    if (this.hasExecTimeReadoutTarget) {
      this.execTimeReadoutTarget.textContent = `${Number(tel.process_time_us || 0).toFixed(1)} µs`
    }
    if (this.hasBiquadReadoutTarget && payload.biquads?.mid_peak) {
      const m = payload.biquads.mid_peak
      this.biquadReadoutTarget.textContent = `MID b0=${Number(m.b0).toFixed(3)} b1=${Number(m.b1).toFixed(3)} a1=${Number(m.a1).toFixed(3)}`
    }
    if (this.hasBridgeStatusTarget) {
      const modeLabel = this.masterBus.backendHookupEnabled ? "256-pt curve hooked to WebAudio" : "hookup paused"
      const srcLabel = sourceNote ? ` [${sourceNote}]` : ""
      this.bridgeStatusTarget.textContent = `✓ ${payload.engine?.backend || "native_rust_c"} evaluated in ${Number(tel.process_time_us || 0).toFixed(1)} µs · ${modeLabel}${srcLabel}`
    }
  }

  renderCanvases() {
    const active = this.masterBus.getActiveMasterOutState()
    const dsp = active.dsp || DEFAULT_MAIN_DSP
    const fftBands = this.masterBus.readFftBands(128)

    if (this.hasEqCanvasTarget) {
      this.eqHandles = renderEqCanvas(this.eqCanvasTarget, {
        dsp,
        frequencyResponse: this.lastPayload?.frequency_response,
        fftBands,
        activeHandleId: this.activeDragHandle
      })
    }
    if (this.hasTransferCanvasTarget) {
      renderTransferCanvas(this.transferCanvasTarget, {
        dsp,
        transferCurve: this.lastPayload?.transfer_curve,
        telemetry: this.lastPayload?.telemetry
      })
    }
    if (this.hasScopeCanvasTarget) {
      renderScopeCanvas(this.scopeCanvasTarget, {
        waveformPreview: this.lastPayload?.waveform_preview,
        enabled: dsp.enabled !== false
      })
    }
  }

  formatParamValue(key, raw) {
    const n = Number(raw)
    switch (key) {
      case "hpf_hz":
        return `${Math.round(n)} Hz`
      case "lpf_hz":
        return n >= 1000 ? `${(n / 1000).toFixed(1)} kHz` : `${Math.round(n)} Hz`
      case "mid_peak_hz":
        return n >= 1000 ? `${(n / 1000).toFixed(2)} kHz` : `${Math.round(n)} Hz`
      case "low_shelf_db":
      case "mid_peak_db":
      case "high_shelf_db":
      case "makeup_gain_db":
        return `${n >= 0 ? "+" : ""}${n.toFixed(1)} dB`
      case "mid_peak_q":
        return `Q ${n.toFixed(2)}`
      case "drive":
        return `${Math.round(n * 100)}%`
      case "stereo_width":
        return `${Math.round(n * 100)}%`
      case "comp_threshold_db":
      case "limiter_ceiling_db":
        return `${n.toFixed(1)} dB`
      case "comp_ratio":
        return `${n.toFixed(1)}:1`
      case "comp_attack_ms":
        return `${n.toFixed(1)} ms`
      case "comp_release_ms":
        return `${Math.round(n)} ms`
      default:
        return String(raw)
    }
  }
}
