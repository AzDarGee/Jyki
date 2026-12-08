import { Controller } from "@hotwired/stimulus"
import { HybridLogicalClock } from "lib/crdt_clock"

// Manages the Bottom Mixer Console, Web Audio GainNode.setTargetAtTime de-zippered automation,
// bidirectional fader sync with Track Headers, double-click fader reset, Inserts Rack, and real-time CRDT sync.
export default class extends Controller {
  static targets = [
    "trackHeaderRow",
    "soloButton",
    "collapsedTrackPill",
    "collapsedSoloBadge",
    "headerGainSlider",
    "headerGainReadout",
    "channelStripCard",
    "stripGainSlider",
    "stripPanSlider",
    "stripPanLabel",
    "stripModeBadge",
    "insertsTrackTitle",
    "insertsCpuSummary",
    "insertsList",
    "pluginSlot",
    "hardwareTelemetryBadge",
    "audioOutputSelect"
  ]

  static values = {
    selectedTrack: { type: Number, default: 1 }
  }

  connect() {
    this.audioCtx = null
    this.masterMerger = null
    this.selectedSinkId = ""
    this.trackNodes = new Map()
    this.trackCrdtStates = new Map()
    this.mixerDebounceTimers = new Map()
    this.clientNodeId = this.element.dataset.crdtNodeId || null

    this.boundCrdtReady = (e) => {
      if (e.detail?.nodeId) this.clientNodeId = e.detail.nodeId
    }
    this.boundTrackRemoved = this.onTrackRemoved.bind(this)
    this.boundRemoteCrdtDelta = (e) => this.onRemoteCrdtDelta(e.detail)
    this.boundRemoteCrdtTelemetry = (e) => this.onRemoteCrdtTelemetry(e.detail)
    this.element.addEventListener("crdt:ready", this.boundCrdtReady)
    this.element.addEventListener("mixer:track-removed", this.boundTrackRemoved)
    this.element.addEventListener("crdt:remote-delta", this.boundRemoteCrdtDelta)
    this.element.addEventListener("crdt:remote-telemetry", this.boundRemoteCrdtTelemetry)
  }

  disconnect() {
    this.element.removeEventListener("crdt:ready", this.boundCrdtReady)
    this.element.removeEventListener("mixer:track-removed", this.boundTrackRemoved)
    this.element.removeEventListener("crdt:remote-delta", this.boundRemoteCrdtDelta)
    this.element.removeEventListener("crdt:remote-telemetry", this.boundRemoteCrdtTelemetry)
    this.mixerDebounceTimers.forEach((timerId) => clearTimeout(timerId))
    this.mixerDebounceTimers.clear()
  }

  resolveTrackUuid(trackId) {
    const row = this.trackHeaderRowTargets.find((r) => Number(r.dataset.trackId) === Number(trackId))
    if (row?.dataset?.trackUuid) return row.dataset.trackUuid
    const card = this.channelStripCardTargets.find((c) => Number(c.dataset.trackId) === Number(trackId))
    return card?.dataset?.trackUuid || null
  }

  getTrackCrdtState(trackId) {
    const key = Number(trackId)
    if (!this.trackCrdtStates.has(key)) {
      this.trackCrdtStates.set(key, { state_jsonb: { hlc: {} }, input_routing_jsonb: {} })
    }
    return this.trackCrdtStates.get(key)
  }

  emitTrackTelemetry(trackId, liveFader) {
    this.element.dispatchEvent(
      new CustomEvent("crdt:local-telemetry", {
        detail: {
          cursor_track_id: trackId,
          cursor_track_uuid: this.resolveTrackUuid(trackId),
          live_fader: { track_id: trackId, track_uuid: this.resolveTrackUuid(trackId), ...liveFader }
        }
      })
    )
  }

  persistMixerState(trackId, attrs, debounceMs = 150) {
    if (!trackId) return
    const key = `${trackId}:${Object.keys(attrs).join(",")}`
    if (this.mixerDebounceTimers.has(key)) {
      clearTimeout(this.mixerDebounceTimers.get(key))
    }

    const sendRequest = async () => {
      this.mixerDebounceTimers.delete(key)
      const trackUuid = this.resolveTrackUuid(trackId)
      const crdtChanges = {}
      if ("gain_db" in attrs) crdtChanges.volume_db = Number(attrs.gain_db)
      if ("pan" in attrs) crdtChanges.pan = Math.max(-1, Math.min(1, Number(attrs.pan) / 50))
      if ("muted" in attrs) crdtChanges.muted = Boolean(attrs.muted)
      if ("soloed" in attrs) crdtChanges.soloed = Boolean(attrs.soloed)
      if ("armed" in attrs) crdtChanges.armed = Boolean(attrs.armed)
      if ("nr" in attrs) crdtChanges.input_routing_jsonb = { nr: Boolean(attrs.nr) }
      if ("fx_chain" in attrs) crdtChanges.fx_chain_jsonb = attrs.fx_chain

      let assignedHlc = null
      let assignedNodeId = null
      this.element.dispatchEvent(
        new CustomEvent("crdt:local-change", {
          detail: {
            entity_type: "Track",
            entity_id: trackId,
            entity_uuid: trackUuid,
            action: "update",
            changes: crdtChanges,
            onHlcAssigned: (hlc, nodeId) => {
              assignedHlc = hlc
              assignedNodeId = nodeId
            }
          }
        })
      )
      const nodeId = assignedNodeId || this.clientNodeId || this.element.dataset.crdtNodeId
      if (assignedHlc) {
        const st = this.getTrackCrdtState(trackId)
        Object.entries(crdtChanges).forEach(([ field, val ]) => {
          if (field === "input_routing_jsonb" && HybridLogicalClock.isPlainObject(val)) {
            HybridLogicalClock.recordJsonbWatermarks(st, "input_routing_jsonb", val, assignedHlc, nodeId || "local")
          } else {
            HybridLogicalClock.recordFieldWatermark(st, field, assignedHlc, nodeId || "local")
          }
        })
      }

      const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
      try {
        await fetch("/workstation/mixer", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-CSRF-Token": csrfToken || "",
            ...(nodeId ? { "X-Saanskara-Node-Id": nodeId } : {}),
            ...(assignedHlc ? { "X-Saanskara-Hlc": assignedHlc } : {})
          },
          body: JSON.stringify({
            hlc: assignedHlc,
            client_node_id: nodeId,
            mixer: { track_id: trackId, track_uuid: trackUuid, ...attrs }
          })
        })
      } catch (_e) {
        // Ignore network errors when offline (queued in crdt-sync controller)
      }
    }

    if (debounceMs <= 0) {
      sendRequest()
    } else {
      this.mixerDebounceTimers.set(key, setTimeout(sendRequest, debounceMs))
    }
  }

  onTrackRemoved(event) {
    const { trackId } = event.detail || {}
    if (!trackId) return

    const nodes = this.trackNodes.get(trackId)
    if (nodes) {
      try {
        nodes.gainNode.disconnect()
        nodes.panNode.disconnect()
      } catch (_e) {
        // Ignore if already disconnected
      }
      this.trackNodes.delete(trackId)
    }

    if (this.selectedTrackValue === trackId) {
      const remainingRow = this.trackHeaderRowTargets.find((r) => Number(r.dataset.trackId) !== trackId)
      if (remainingRow) {
        this.selectTrack({ currentTarget: remainingRow })
      } else {
        this.selectedTrackValue = 0
        if (this.hasInsertsTrackTitleTarget) {
          this.insertsTrackTitleTarget.textContent = "No Track Selected"
        }
      }
    }
  }

  // Lazy-initialize Web Audio API GainNode + StereoPannerNode graph for smooth setTargetAtTime automation
  ensureAudioNode(trackId) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext
    if (!AudioContextClass) return null

    if (!this.audioCtx) {
      try {
        this.audioCtx = window.JykiMasterBus
          ? window.JykiMasterBus.ensureContext()
          : new AudioContextClass({ latencyHint: "interactive", sampleRate: 48000 })
        this.configureDestinationRouting(this.audioCtx)
        if (this.selectedSinkId && typeof this.audioCtx.setSinkId === "function") {
          this.audioCtx.setSinkId(this.selectedSinkId).catch(() => {})
        }
        this.updateHardwareTelemetry()
      } catch (_e) {
        return null
      }
    }

    if (!this.trackNodes.has(trackId)) {
      const gainNode = this.audioCtx.createGain()
      const panNode = this.audioCtx.createStereoPanner()
      gainNode.connect(panNode)

      if (this.masterMerger && this.audioCtx.destination.channelCount >= 4) {
        const splitter = this.audioCtx.createChannelSplitter(2)
        const cueLeftGain = this.audioCtx.createGain()
        const cueRightGain = this.audioCtx.createGain()
        cueLeftGain.gain.value = 0.0
        cueRightGain.gain.value = 0.0

        panNode.connect(splitter)
        // Channels 1-2 (indices 0, 1) -> Master Out
        splitter.connect(this.masterMerger, 0, 0)
        splitter.connect(this.masterMerger, 1, 1)
        // Channels 3-4 (indices 2, 3) -> DJ Headphone Cue Out
        splitter.connect(cueLeftGain, 0)
        splitter.connect(cueRightGain, 1)
        cueLeftGain.connect(this.masterMerger, 0, 2)
        cueRightGain.connect(this.masterMerger, 0, 3)

        this.trackNodes.set(trackId, { gainNode, panNode, splitter, cueLeftGain, cueRightGain })
      } else {
        if (window.JykiMasterBus) {
          window.JykiMasterBus.connectNode(panNode)
        } else {
          panNode.connect(this.audioCtx.destination)
        }

        this.trackNodes.set(trackId, { gainNode, panNode })
      }
    }
    return this.trackNodes.get(trackId)
  }

  configureDestinationRouting(audioCtx) {
    if (!audioCtx || !audioCtx.destination) return
    const dest = audioCtx.destination
    const maxChannelCount = dest.maxChannelCount || 2

    if (maxChannelCount >= 4) {
      const targetChannels = Math.min(maxChannelCount, 8)
      dest.channelCount = targetChannels
      dest.channelCountMode = "explicit"
      dest.channelInterpretation = "discrete"

      this.masterMerger = audioCtx.createChannelMerger(targetChannels)
      this.masterMerger.channelCountMode = "explicit"
      this.masterMerger.channelInterpretation = "discrete"
      this.masterMerger.connect(dest)
    } else {
      this.masterMerger = null
    }
  }

  updateHardwareTelemetry() {
    if (!this.audioCtx || !this.hasHardwareTelemetryBadgeTarget) return
    const audioCtx = this.audioCtx
    this.hardwareTelemetryBadgeTarget.textContent = `${audioCtx.sampleRate / 1000}kHz • ${(audioCtx.baseLatency * 1000).toFixed(1)}ms • ${audioCtx.destination.channelCount}ch`
  }

  async refreshAudioOutputDevices() {
    if (!this.hasAudioOutputSelectTarget) return
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") return

    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const outputs = devices.filter((d) => d.kind === "audiooutput")
      const select = this.audioOutputSelectTarget
      const currentVal = this.selectedSinkId || select.value || ""

      select.innerHTML = ""
      const defaultOpt = document.createElement("option")
      defaultOpt.value = ""
      defaultOpt.textContent = "Default Audio Out (CoreAudio / WASAPI)"
      select.appendChild(defaultOpt)

      outputs.forEach((device, idx) => {
        if (!device.deviceId || device.deviceId === "default") return
        const opt = document.createElement("option")
        opt.value = device.deviceId
        opt.textContent = device.label || `Pro Audio Output #${idx + 1}`
        select.appendChild(opt)
      })

      select.value = currentVal
    } catch (_e) {
      // Ignore enumeration errors
    }
  }

  async changeAudioOutputDevice(event) {
    const deviceId = event.currentTarget.value || ""
    this.selectedSinkId = deviceId
    if (this.audioCtx && typeof this.audioCtx.setSinkId === "function") {
      try {
        await this.audioCtx.setSinkId(deviceId)
        this.configureDestinationRouting(this.audioCtx)
        this.updateHardwareTelemetry()
      } catch (_e) {
        // Ignore unsupported sink switch
      }
    }
  }

  dbToLinear(db) {
    if (db <= -24) return 0.0
    return Math.pow(10, db / 20)
  }

  formatDb(db) {
    const num = Number(db)
    if (Math.abs(num) < 0.05) return "0.0 dB"
    return `${num > 0 ? "+" : ""}${num.toFixed(1)} dB`
  }

  // Select track and sync Left Track Header + Bottom Channel Strip + Inserts Rack header.
  // When the Tracks panel is collapsed (data-collapsed="true"), clicking a track row also toggles Solo mode!
  handleTrackRowClick(event) {
    this.selectTrack(event)

    const panel = event.currentTarget.closest("[data-zone='track-headers']")
    if (panel && panel.dataset.collapsed === "true") {
      const trackId = Number(event.currentTarget.dataset.trackId)
      this.toggleSoloForTrack(trackId)
    }
  }

  selectTrack(event) {
    const trackId = Number(event.currentTarget.dataset.trackId)
    const trackName = event.currentTarget.dataset.trackName
    if (!trackId) return

    this.selectedTrackValue = trackId

    this.trackHeaderRowTargets.forEach((row) => {
      const active = Number(row.dataset.trackId) === trackId
      row.className = `h-[68px] px-2.5 py-2 flex flex-col justify-between transition-colors cursor-pointer relative overflow-hidden ${
        active
          ? "bg-[#191613] border-l-2 border-l-[#d97706]"
          : "bg-[#121110] hover:bg-[#161513]"
      }`
    })

    this.channelStripCardTargets.forEach((card) => {
      const active = Number(card.dataset.trackId) === trackId
      card.className = `flex-1 min-w-[180px] max-w-[240px] bg-[#111315] border ${
        active ? "border-[#5c3d1e]" : "border-[#22252a]"
      } rounded p-3 flex flex-col justify-between transition-colors cursor-pointer`
    })

    if (trackName && this.hasInsertsTrackTitleTarget) {
      this.insertsTrackTitleTarget.textContent = trackName
    }

    window.dispatchEvent(new CustomEvent("mixer:track-selected", { detail: { trackId } }))
  }

  // Bidirectional Gain Fader Update + GainNode.setTargetAtTime smoothing
  updateTrackGain(event) {
    const slider = event.currentTarget
    const trackId = Number(slider.dataset.trackId)
    const dbValue = Number(slider.value)

    this.applyGainToTrack(trackId, dbValue)
  }

  applyGainToTrack(trackId, dbValue, { remote = false } = {}) {
    // 1. Update Web Audio GainNode smoothly with 15ms timeConstant (zero zipper noise)
    const nodes = this.ensureAudioNode(trackId)
    if (nodes && this.audioCtx) {
      const linear = this.dbToLinear(dbValue)
      nodes.gainNode.gain.setTargetAtTime(linear, this.audioCtx.currentTime, 0.015)
    }

    // 2. Sync Left Track Header slider + readout
    this.headerGainSliderTargets.forEach((el) => {
      if (Number(el.dataset.trackId) === trackId && Number(el.value) !== dbValue) {
        el.value = String(dbValue)
      }
    })
    this.headerGainReadoutTargets.forEach((el) => {
      if (Number(el.dataset.trackId) === trackId) {
        el.textContent = this.formatDb(dbValue)
      }
    })

    // 3. Sync Bottom Mixer Strip slider
    this.stripGainSliderTargets.forEach((el) => {
      if (Number(el.dataset.trackId) === trackId && Number(el.value) !== dbValue) {
        el.value = String(dbValue)
      }
    })

    if (!remote) {
      this.emitTrackTelemetry(trackId, { volume_db: dbValue })
      this.persistMixerState(trackId, { gain_db: dbValue }, 150)
    }
    window.dispatchEvent(new CustomEvent("mixer:track-updated", { detail: { trackId, gainDb: dbValue } }))
  }

  // Pan Slider Update + StereoPannerNode.pan.setTargetAtTime smoothing
  updateTrackPan(event) {
    const slider = event.currentTarget
    const trackId = Number(slider.dataset.trackId)
    const panVal = Number(slider.value)
    this.applyPanToTrack(trackId, panVal)
  }

  applyPanToTrack(trackId, panVal, { remote = false } = {}) {
    const nodes = this.ensureAudioNode(trackId)
    if (nodes && this.audioCtx) {
      const normPan = Math.max(-1, Math.min(1, panVal / 50))
      nodes.panNode.pan.setTargetAtTime(normPan, this.audioCtx.currentTime, 0.015)
    }

    this.stripPanSliderTargets.forEach((el) => {
      if (Number(el.dataset.trackId) === trackId && Number(el.value) !== panVal) {
        el.value = String(panVal)
      }
    })

    this.stripPanLabelTargets.forEach((el) => {
      if (Number(el.dataset.trackId) === trackId) {
        el.textContent = `PAN (${panVal})`
      }
    })

    if (!remote) {
      this.emitTrackTelemetry(trackId, { pan: panVal })
      this.persistMixerState(trackId, { pan: panVal }, 150)
    }
    window.dispatchEvent(new CustomEvent("mixer:track-updated", { detail: { trackId, pan: panVal } }))
  }

  // Double-Click Fader Reset to 0.0 dB
  resetFader(event) {
    const trackId = Number(event.currentTarget.dataset.trackId)
    this.applyGainToTrack(trackId, 0.0)
  }

  // Double-Click Pan Reset to 0
  resetPan(event) {
    const trackId = Number(event.currentTarget.dataset.trackId)
    this.applyPanToTrack(trackId, 0)
  }

  // Toggle M / S / R / NR flags on Track Header
  toggleTrackFlag(event) {
    const btn = event.currentTarget
    const flag = btn.dataset.flag
    const trackId = Number(btn.dataset.trackId)
    const active = btn.getAttribute("aria-pressed") !== "true"
    this.applyTrackFlagUI(trackId, flag, active, { remote: false })
  }

  applyTrackFlagUI(trackId, flag, active, { remote = false } = {}) {
    if (flag === "soloed") {
      this.syncSoloState(trackId, active, { remote })
      return
    }

    const row = document.getElementById(`track_header_row_${trackId}`)
    const btn = row?.querySelector(`button[data-track-id="${trackId}"][data-flag="${flag}"]`)
    if (btn) {
      btn.setAttribute("aria-pressed", active ? "true" : "false")
      if (flag === "muted") {
        btn.className = `w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors ${
          active
            ? "bg-[#d97706] text-[#09090b] border-[#f59e0b]"
            : "bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]"
        }`
      } else if (flag === "armed") {
        btn.className = `w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors ${
          active
            ? "bg-[#dc2626] text-white border-[#ef4444] shadow-[0_0_6px_rgba(220,38,38,0.5)]"
            : "bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]"
        }`
      } else if (flag === "nr") {
        btn.className = `px-1 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors ${
          active
            ? "bg-[#14b8a6] text-[#042f2e] border-[#2dd4bf] shadow-[0_0_6px_rgba(20,184,166,0.4)]"
            : "bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]"
        }`
      }
    }

    if (flag === "nr") {
      this.stripModeBadgeTargets.forEach((badge) => {
        if (Number(badge.dataset.trackId) === trackId) {
          badge.innerHTML = `<span>⚡</span><span>${active ? "NR ON" : "DIRECT"}</span>`
        }
      })
    }

    if (!remote && flag) {
      this.persistMixerState(trackId, { [flag]: active }, 0)
    }
    if (flag === "muted") {
      window.dispatchEvent(new CustomEvent("mixer:track-updated", { detail: { trackId, muted: active } }))
    }
  }

  toggleSoloForTrack(trackId) {
    const row = this.trackHeaderRowTargets.find((r) => Number(r.dataset.trackId) === trackId)
    const currentlySoloed = row ? row.dataset.soloed === "true" : false
    this.syncSoloState(trackId, !currentlySoloed)
  }

  syncSoloState(trackId, active, { remote = false } = {}) {
    this.trackHeaderRowTargets.forEach((row) => {
      if (Number(row.dataset.trackId) === trackId) {
        row.dataset.soloed = active ? "true" : "false"
      }
    })

    this.soloButtonTargets.forEach((btn) => {
      if (Number(btn.dataset.trackId) === trackId) {
        btn.setAttribute("aria-pressed", active ? "true" : "false")
        btn.className = `w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors ${
          active
            ? "bg-[#f59e0b] text-[#09090b] border-[#fbbf24]"
            : "bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]"
        }`
      }
    })

    this.collapsedSoloBadgeTargets.forEach((badge) => {
      if (Number(badge.dataset.trackId) === trackId) {
        badge.textContent = active ? "SOLO" : "S"
        badge.className = `px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold border transition-colors ${
          active
            ? "bg-[#f59e0b] text-[#09090b] border-[#fbbf24] shadow-[0_0_8px_rgba(245,158,11,0.5)]"
            : "bg-[#1a1918] text-[#8e8a83] border-[#2b2825]"
        }`
      }
    })

    // Route soloed/cued track to DJ Headphone Cue Out (Channels 3-4) when discrete multi-channel is active
    const nodes = this.trackNodes.get(trackId)
    if (nodes && nodes.cueLeftGain && nodes.cueRightGain && this.audioCtx) {
      const targetCue = active ? 1.0 : 0.0
      nodes.cueLeftGain.gain.setTargetAtTime(targetCue, this.audioCtx.currentTime, 0.015)
      nodes.cueRightGain.gain.setTargetAtTime(targetCue, this.audioCtx.currentTime, 0.015)
    }

    if (!remote) {
      this.persistMixerState(trackId, { soloed: active }, 0)
    }
    window.dispatchEvent(new CustomEvent("mixer:track-updated", { detail: { trackId, soloed: active } }))
  }

  // Inserts Rack Actions
  togglePluginSlot(event) {
    const btn = event.currentTarget
    const active = btn.getAttribute("aria-pressed") !== "true"
    btn.setAttribute("aria-pressed", active ? "true" : "false")
    btn.className = active
      ? "w-3.5 h-3.5 rounded-full bg-[#14b8a6]/20 border border-[#14b8a6] text-[#2dd4bf] flex items-center justify-center text-[8px] cursor-pointer shrink-0"
      : "w-3.5 h-3.5 rounded-full bg-[#1f2229] border border-[#3f3f46] text-[#71717a] flex items-center justify-center text-[8px] cursor-pointer shrink-0"
    this.recalculateInsertsCpu()
    this.persistCurrentInserts()
  }

  removePluginSlot(event) {
    const slotEl = event.currentTarget.closest("[data-mixer-target='pluginSlot']")
    if (slotEl) {
      slotEl.remove()
      this.recalculateInsertsCpu()
      this.persistCurrentInserts()
    }
  }

  addPluginSlot() {
    if (!this.hasInsertsListTarget) return
    const currentSlots = this.insertsListTarget.children.length
    if (currentSlots >= 8) return

    const presets = [
      { name: "Saanskara Comb...", full: "Saanskara Comb Delay", type: "Stock DSP", cpu: "0.9%" },
      { name: "Valhalla Vintage...", full: "Valhalla VintageVerb", type: "VST3", cpu: "1.8%" },
      { name: "Saanskara Clipper", full: "Saanskara Soft Clipper", type: "Stock DSP", cpu: "0.6%" }
    ]
    const pick = presets[currentSlots % presets.length]
    this.appendPluginSlotElement({ name: pick.name, full_name: pick.full, type: pick.type, cpu: pick.cpu, active: true })
    this.recalculateInsertsCpu()
    this.persistCurrentInserts()
  }

  appendPluginSlotElement(slot) {
    if (!this.hasInsertsListTarget) return
    const active = slot.active !== false
    const row = document.createElement("div")
    row.className = "h-6 px-2 rounded bg-[#17191e] border border-[#242830] flex items-center justify-between gap-2 text-[10px] font-mono"
    row.setAttribute("data-mixer-target", "pluginSlot")
    row.innerHTML = `
      <div class="flex items-center gap-1.5 min-w-0">
        <button type="button"
                data-action="click->mixer#togglePluginSlot"
                aria-pressed="${active ? "true" : "false"}"
                class="${active
                  ? "w-3.5 h-3.5 rounded-full bg-[#14b8a6]/20 border border-[#14b8a6] text-[#2dd4bf] flex items-center justify-center text-[8px] cursor-pointer shrink-0"
                  : "w-3.5 h-3.5 rounded-full bg-[#1f2229] border border-[#3f3f46] text-[#71717a] flex items-center justify-center text-[8px] cursor-pointer shrink-0"}">
          ⏻
        </button>
        <span class="text-[#e5e2dc] truncate" title="${this.escapeHtml(slot.full_name || slot.name)}">${this.escapeHtml(slot.name)}</span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <span class="px-1.5 py-0.2 rounded ${
          slot.type === "Stock DSP"
            ? "bg-[#0f2926] border border-[#14b8a6]/50 text-[#2dd4bf]"
            : "bg-[#271b11] border border-[#d97706]/50 text-[#f59e0b]"
        } text-[9px]">${this.escapeHtml(slot.type || "Stock DSP")}</span>
        <span class="text-[#8e8a83] w-8 text-right">${this.escapeHtml(slot.cpu || "0.9%")}</span>
        <button type="button"
                data-action="click->mixer#removePluginSlot"
                class="text-[#8e8a83] hover:text-[#ef4444] cursor-pointer px-0.5">×</button>
      </div>
    `
    this.insertsListTarget.appendChild(row)
  }

  serializeCurrentInserts() {
    if (!this.hasInsertsListTarget) return []
    return Array.from(this.insertsListTarget.children).map((row, idx) => {
      const powerBtn = row.querySelector("button[data-action*='togglePluginSlot']")
      const nameSpan = row.querySelector("span[title]")
      const spans = row.querySelectorAll("div:last-child span")
      return {
        slot: idx + 1,
        name: nameSpan?.textContent?.trim() || `FX Slot ${idx + 1}`,
        full_name: nameSpan?.getAttribute("title") || nameSpan?.textContent?.trim() || `FX Slot ${idx + 1}`,
        type: spans[0]?.textContent?.trim() || "Stock DSP",
        cpu: spans[1]?.textContent?.trim() || "0.9%",
        active: powerBtn ? powerBtn.getAttribute("aria-pressed") === "true" : true
      }
    })
  }

  persistCurrentInserts() {
    if (!this.selectedTrackValue) return
    this.persistMixerState(this.selectedTrackValue, { fx_chain: this.serializeCurrentInserts() }, 100)
  }

  recalculateInsertsCpu() {
    if (!this.hasInsertsCpuSummaryTarget || !this.hasInsertsListTarget) return
    const count = this.insertsListTarget.children.length
    const cpu = (count * 1.45).toFixed(1)
    this.insertsCpuSummaryTarget.textContent = `${count}/8 · ${cpu}%`
  }

  // --- INBOUND REAL-TIME CRDT MIXER SYNC ---

  onRemoteCrdtTelemetry(data) {
    if (!data || !data.live_fader) return
    const { track_id: trackId, volume_db: volDb, pan } = data.live_fader
    const id = Number(trackId)
    if (!id) return
    if (typeof volDb === "number") {
      this.applyGainToTrack(id, volDb, { remote: true })
    }
    if (typeof pan === "number") {
      const panInt = Math.abs(pan) <= 1 ? Math.round(pan * 50) : Math.round(pan)
      this.applyPanToTrack(id, panInt, { remote: true })
    }
  }

  onRemoteCrdtDelta(data) {
    if (!data || !data.applied || data.entity_type !== "Track" || data.action !== "update") return
    const trackId = Number(data.entity_id)
    if (!trackId) return
    const changes = data.applied_changes || {}
    const hlc = data.hlc
    const actor = data.actor || "peer"
    const st = this.getTrackCrdtState(trackId)

    Object.entries(changes).forEach(([ field, value ]) => {
      if (field === "input_routing_jsonb" && HybridLogicalClock.isPlainObject(value)) {
        const accepted = HybridLogicalClock.mergeJsonbField(st, "input_routing_jsonb", value, hlc, actor)
        if (typeof accepted.nr === "boolean") {
          this.applyTrackFlagUI(trackId, "nr", accepted.nr, { remote: true })
        }
        return
      }

      if (!HybridLogicalClock.shouldApplyField(st.state_jsonb, field, hlc)) return
      HybridLogicalClock.recordFieldWatermark(st, field, hlc, actor)

      if (field === "volume_db") {
        this.applyGainToTrack(trackId, Number(value), { remote: true })
      } else if (field === "pan") {
        const num = Number(value)
        const panInt = Math.abs(num) <= 1 ? Math.round(num * 50) : Math.round(num)
        this.applyPanToTrack(trackId, panInt, { remote: true })
      } else if (field === "muted" || field === "soloed" || field === "armed") {
        this.applyTrackFlagUI(trackId, field, Boolean(value), { remote: true })
      } else if (field === "fx_chain_jsonb" && Array.isArray(value) && trackId === this.selectedTrackValue && this.hasInsertsListTarget) {
        this.insertsListTarget.innerHTML = ""
        value.forEach((slot) => this.appendPluginSlotElement(slot))
        this.recalculateInsertsCpu()
      }
    })
  }

  escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  }
}

