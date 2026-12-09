import { Controller } from "@hotwired/stimulus"
import { HybridLogicalClock } from "lib/crdt_clock"

// Manages the Bottom Mixer Console, Web Audio GainNode.setTargetAtTime de-zippered automation,
// bidirectional fader sync with Track Headers, double-click fader reset, Inserts Rack, and real-time CRDT sync.
export default class extends Controller {
  static targets = [
    "trackHeaderRow",
    "trackNameLabel",
    "mixerTrackNameLabel",
    "multiSelectBadge",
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
    this.lastTrackGains = new Map()
    this.lastTrackPans = new Map()
    this.selectedTrackIds = new Set(this.selectedTrackValue ? [ Number(this.selectedTrackValue) ] : [])
    this.selectionAnchorTrackId = this.selectedTrackValue || null
    this.clientNodeId = this.element.dataset.crdtNodeId || null

    this.headerGainSliderTargets.forEach((el) => {
      const tid = Number(el.dataset.trackId)
      if (tid) this.lastTrackGains.set(tid, Number(el.value))
    })
    this.stripPanSliderTargets.forEach((el) => {
      const tid = Number(el.dataset.trackId)
      if (tid) this.lastTrackPans.set(tid, Number(el.value))
    })
    this.element.dataset.selectedTrackIds = Array.from(this.selectedTrackIds).join(",")

    this.boundCrdtReady = (e) => {
      if (e.detail?.nodeId) this.clientNodeId = e.detail.nodeId
    }
    this.boundTrackRemoved = this.onTrackRemoved.bind(this)
    this.boundTimelineTrackArmed = (e) => {
      if (e.detail?.trackId) {
        this.applyTrackFlagUI(Number(e.detail.trackId), "armed", Boolean(e.detail.armed), { remote: false })
      }
    }
    this.boundRemoteCrdtDelta = (e) => this.onRemoteCrdtDelta(e.detail)
    this.boundRemoteCrdtTelemetry = (e) => this.onRemoteCrdtTelemetry(e.detail)
    this.element.addEventListener("crdt:ready", this.boundCrdtReady)
    this.element.addEventListener("mixer:track-removed", this.boundTrackRemoved)
    this.element.addEventListener("daw-timeline:track-armed", this.boundTimelineTrackArmed)
    this.element.addEventListener("crdt:remote-delta", this.boundRemoteCrdtDelta)
    this.element.addEventListener("crdt:remote-telemetry", this.boundRemoteCrdtTelemetry)
  }

  disconnect() {
    this.element.removeEventListener("crdt:ready", this.boundCrdtReady)
    this.element.removeEventListener("mixer:track-removed", this.boundTrackRemoved)
    this.element.removeEventListener("daw-timeline:track-armed", this.boundTimelineTrackArmed)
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
      if ("name" in attrs) {
        crdtChanges.name = String(attrs.name)
        crdtChanges.input_routing_jsonb = {
          ...(crdtChanges.input_routing_jsonb || {}),
          short_name: String(attrs.name),
          mixer_name: String(attrs.name)
        }
      }
      if ("gain_db" in attrs) crdtChanges.volume_db = Number(attrs.gain_db)
      if ("pan" in attrs) crdtChanges.pan = Math.max(-1, Math.min(1, Number(attrs.pan) / 50))
      if ("muted" in attrs) crdtChanges.muted = Boolean(attrs.muted)
      if ("soloed" in attrs) crdtChanges.soloed = Boolean(attrs.soloed)
      if ("armed" in attrs) crdtChanges.armed = Boolean(attrs.armed)
      if ("nr" in attrs) {
        crdtChanges.input_routing_jsonb = {
          ...(crdtChanges.input_routing_jsonb || {}),
          nr: Boolean(attrs.nr)
        }
      }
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

    this.selectedTrackIds.delete(Number(trackId))
    this.lastTrackGains.delete(Number(trackId))
    this.lastTrackPans.delete(Number(trackId))

    if (this.selectedTrackValue === trackId || this.selectedTrackIds.size === 0) {
      const remainingRow = this.trackHeaderRowTargets.find((r) => Number(r.dataset.trackId) !== trackId)
      if (remainingRow) {
        this.selectTrack({ currentTarget: remainingRow })
      } else {
        this.selectedTrackValue = 0
        this.selectedTrackIds.clear()
        this.syncTrackSelectionUI()
        if (this.hasInsertsTrackTitleTarget) {
          this.insertsTrackTitleTarget.textContent = "No Track Selected"
        }
      }
    } else {
      this.syncTrackSelectionUI()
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
          window.JykiMasterBus.connectNode(panNode, "workstation")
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

  // Select track (supports SHIFT+click contiguous range selection & Cmd/Ctrl+click toggle selection)
  // and sync Left Track Header + Bottom Channel Strip + Inserts Rack header + Timeline lanes.
  // When the Tracks panel is collapsed (data-collapsed="true"), clicking a track row also toggles Solo mode!
  handleTrackRowClick(event) {
    if (event.target.closest("input[data-inline-track-rename='true']")) return
    this.selectTrack(event)

    const panel = event.currentTarget.closest("[data-zone='track-headers']")
    if (panel && panel.dataset.collapsed === "true") {
      const trackId = Number(event.currentTarget.dataset.trackId)
      this.toggleSoloForTrack(trackId)
    }
  }

  orderedTrackIds() {
    const rows = this.trackHeaderRowTargets
    if (rows.length > 0) {
      return rows.map((r) => Number(r.dataset.trackId)).filter(Boolean)
    }
    return this.channelStripCardTargets.map((c) => Number(c.dataset.trackId)).filter(Boolean)
  }

  selectTrack(event) {
    if (event?.target?.closest && event.target.closest("input[data-inline-track-rename='true']")) return
    const trackId = Number(event.currentTarget.dataset.trackId)
    const trackName = event.currentTarget.dataset.trackName
    if (!trackId) return

    const ordered = this.orderedTrackIds()
    if (event.shiftKey) {
      const anchor = this.selectionAnchorTrackId || this.selectedTrackValue || trackId
      const idxA = ordered.indexOf(Number(anchor))
      const idxB = ordered.indexOf(trackId)
      if (idxA >= 0 && idxB >= 0) {
        const start = Math.min(idxA, idxB)
        const end = Math.max(idxA, idxB)
        this.selectedTrackIds = new Set(ordered.slice(start, end + 1))
      } else {
        this.selectedTrackIds.add(trackId)
      }
      this.selectedTrackValue = trackId
    } else if (event.metaKey || event.ctrlKey) {
      if (this.selectedTrackIds.has(trackId) && this.selectedTrackIds.size > 1) {
        this.selectedTrackIds.delete(trackId)
        if (this.selectedTrackValue === trackId) {
          this.selectedTrackValue = this.selectedTrackIds.values().next().value
        }
      } else {
        this.selectedTrackIds.add(trackId)
        this.selectedTrackValue = trackId
      }
      this.selectionAnchorTrackId = this.selectedTrackValue
    } else {
      this.selectedTrackIds = new Set([ trackId ])
      this.selectedTrackValue = trackId
      this.selectionAnchorTrackId = trackId
    }

    this.syncTrackSelectionUI(trackName)
  }

  syncTrackSelectionUI(primaryTrackName = null) {
    const ids = this.selectedTrackIds
    const count = ids.size

    this.trackHeaderRowTargets.forEach((row) => {
      const tid = Number(row.dataset.trackId)
      const active = ids.has(tid)
      row.dataset.selected = active ? "true" : "false"
      row.setAttribute("aria-selected", active ? "true" : "false")
      row.className = `group h-[68px] px-2.5 py-2 flex flex-col justify-between transition-colors cursor-pointer relative overflow-hidden ${
        active
          ? "bg-[#191613] border-l-2 border-l-[#d97706]"
          : "bg-[#121110] hover:bg-[#161513]"
      }`
    })

    this.channelStripCardTargets.forEach((card) => {
      const tid = Number(card.dataset.trackId)
      const active = ids.has(tid)
      card.dataset.selected = active ? "true" : "false"
      card.setAttribute("aria-selected", active ? "true" : "false")
      card.className = `flex-1 min-w-[180px] max-w-[240px] bg-[#111315] border ${
        active ? "border-[#d97706] shadow-[inset_0_0_0_1px_rgba(217,119,6,0.2)]" : "border-[#22252a]"
      } rounded p-3 flex flex-col justify-between transition-colors cursor-pointer`
    })

    if (this.hasMultiSelectBadgeTarget) {
      this.multiSelectBadgeTarget.classList.toggle("hidden", count <= 1)
      this.multiSelectBadgeTarget.textContent = `${count} SEL`
    }

    this.element.dataset.selectedTrackIds = Array.from(ids).join(",")

    if (this.hasInsertsTrackTitleTarget) {
      const row = this.trackHeaderRowTargets.find((r) => Number(r.dataset.trackId) === this.selectedTrackValue)
      const resolvedName = primaryTrackName || row?.dataset?.trackName
      if (resolvedName) {
        this.insertsTrackTitleTarget.textContent = count > 1 ? `${resolvedName} (+${count - 1})` : resolvedName
      }
    }

    window.dispatchEvent(new CustomEvent("mixer:track-selected", { detail: { trackId: this.selectedTrackValue } }))
    window.dispatchEvent(
      new CustomEvent("mixer:tracks-selected", {
        detail: { trackId: this.selectedTrackValue, selectedTrackIds: Array.from(ids) }
      })
    )
  }

  // Inline Track Name Editing (Double-click name or click ✎ icon)
  startInlineTrackRename(event) {
    event?.stopPropagation?.()
    const trigger = event.currentTarget
    const trackId = Number(trigger.dataset.trackId || trigger.closest("[data-track-id]")?.dataset?.trackId)
    if (!trackId) return

    const row = document.getElementById(`track_header_row_${trackId}`)
    const card = document.getElementById(`mixer_channel_card_${trackId}`)
    const currentName = row?.dataset?.trackName || card?.dataset?.trackName || trigger.textContent.trim()

    // Determine which label element to replace inline
    let labelEl = trigger.matches("[data-mixer-target='trackNameLabel'], [data-mixer-target='mixerTrackNameLabel']")
      ? trigger
      : row?.querySelector("[data-mixer-target='trackNameLabel']")
    if (!labelEl || labelEl.parentElement?.querySelector("input[data-inline-track-rename='true']")) return

    const input = document.createElement("input")
    input.type = "text"
    input.value = currentName
    input.maxLength = 80
    input.setAttribute("data-inline-track-rename", "true")
    input.setAttribute("data-track-id", String(trackId))
    input.setAttribute("aria-label", `Rename track ${currentName}`)
    input.className = "w-full min-w-[72px] h-5 px-1.5 rounded bg-[#0c0b0a] border border-[#d97706] text-[11px] font-semibold text-[#f5a623] focus:outline-none"

    labelEl.classList.add("hidden")
    labelEl.insertAdjacentElement("afterend", input)

    let finalized = false
    const cleanup = () => {
      if (finalized) return
      finalized = true
      input.remove()
      labelEl.classList.remove("hidden")
    }

    const commit = () => {
      if (finalized) return
      const nextName = input.value.trim().slice(0, 80)
      cleanup()
      if (nextName && nextName !== currentName) {
        this.applyTrackNameToDom(trackId, nextName, { remote: false })
      }
    }

    input.addEventListener("click", (e) => e.stopPropagation())
    input.addEventListener("mousedown", (e) => e.stopPropagation())
    input.addEventListener("keydown", (e) => {
      e.stopPropagation()
      if (e.key === "Enter") {
        e.preventDefault()
        commit()
      } else if (e.key === "Escape") {
        e.preventDefault()
        cleanup()
      }
    })
    input.addEventListener("blur", commit)

    input.focus()
    input.select()
  }

  applyTrackNameToDom(trackId, nextName, { remote = false } = {}) {
    const clean = String(nextName || "").trim().slice(0, 80)
    if (!trackId || !clean) return

    const row = document.getElementById(`track_header_row_${trackId}`)
    if (row) {
      row.dataset.trackName = clean
      row.title = `${clean} (Shift+Click to multi-select tracks · Double-click name to rename · Drop sample here)`
      const label = row.querySelector("[data-mixer-target='trackNameLabel']")
      if (label) {
        label.textContent = clean
        label.title = `Double-click to rename ${clean}`
      }
    }

    const card = document.getElementById(`mixer_channel_card_${trackId}`)
    if (card) {
      card.dataset.trackName = clean
      const cardLabel = card.querySelector("[data-mixer-target='mixerTrackNameLabel']")
      if (cardLabel) {
        cardLabel.textContent = clean
        cardLabel.title = `Double-click to rename ${clean}`
      }
    }

    if (Number(this.selectedTrackValue) === Number(trackId) && this.hasInsertsTrackTitleTarget) {
      const count = this.selectedTrackIds.size
      this.insertsTrackTitleTarget.textContent = count > 1 ? `${clean} (+${count - 1})` : clean
    }

    window.dispatchEvent(new CustomEvent("mixer:track-renamed", { detail: { trackId: Number(trackId), name: clean } }))

    if (!remote) {
      this.persistMixerState(Number(trackId), { name: clean }, 0)
    }
  }

  // Bidirectional Gain Fader Update + Multi-Track Linked Relative Editing + GainNode.setTargetAtTime smoothing
  updateTrackGain(event) {
    const slider = event.currentTarget
    const trackId = Number(slider.dataset.trackId)
    const dbValue = Number(slider.value)
    const prevDb = this.lastTrackGains.has(trackId) ? this.lastTrackGains.get(trackId) : dbValue
    const deltaDb = dbValue - prevDb

    this.applyGainToTrack(trackId, dbValue)

    if (this.selectedTrackIds.size > 1 && this.selectedTrackIds.has(trackId) && Math.abs(deltaDb) > 0.0001) {
      this.selectedTrackIds.forEach((otherId) => {
        if (otherId === trackId) return
        const otherSlider = this.headerGainSliderTargets.find((el) => Number(el.dataset.trackId) === otherId) ||
          this.stripGainSliderTargets.find((el) => Number(el.dataset.trackId) === otherId)
        const baseDb = this.lastTrackGains.has(otherId)
          ? this.lastTrackGains.get(otherId)
          : (otherSlider ? Number(otherSlider.value) : 0)
        const nextOtherDb = Number(Math.max(-24, Math.min(6, baseDb + deltaDb)).toFixed(1))
        this.applyGainToTrack(otherId, nextOtherDb)
      })
    }
  }

  applyGainToTrack(trackId, dbValue, { remote = false } = {}) {
    this.lastTrackGains.set(Number(trackId), Number(dbValue))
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

  // Pan Slider Update + Multi-Track Linked Relative Editing + StereoPannerNode.pan.setTargetAtTime smoothing
  updateTrackPan(event) {
    const slider = event.currentTarget
    const trackId = Number(slider.dataset.trackId)
    const panVal = Number(slider.value)
    const prevPan = this.lastTrackPans.has(trackId) ? this.lastTrackPans.get(trackId) : panVal
    const deltaPan = panVal - prevPan

    this.applyPanToTrack(trackId, panVal)

    if (this.selectedTrackIds.size > 1 && this.selectedTrackIds.has(trackId) && deltaPan !== 0) {
      this.selectedTrackIds.forEach((otherId) => {
        if (otherId === trackId) return
        const otherSlider = this.stripPanSliderTargets.find((el) => Number(el.dataset.trackId) === otherId)
        const basePan = this.lastTrackPans.has(otherId)
          ? this.lastTrackPans.get(otherId)
          : (otherSlider ? Number(otherSlider.value) : 0)
        const nextOtherPan = Math.round(Math.max(-50, Math.min(50, basePan + deltaPan)))
        this.applyPanToTrack(otherId, nextOtherPan)
      })
    }
  }

  applyPanToTrack(trackId, panVal, { remote = false } = {}) {
    this.lastTrackPans.set(Number(trackId), Number(panVal))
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

  // Double-Click Fader Reset to 0.0 dB (applies to all selected tracks when multi-selected!)
  resetFader(event) {
    const trackId = Number(event.currentTarget.dataset.trackId)
    const targets = (this.selectedTrackIds.size > 1 && this.selectedTrackIds.has(trackId))
      ? Array.from(this.selectedTrackIds)
      : [ trackId ]
    targets.forEach((tid) => this.applyGainToTrack(tid, 0.0))
  }

  // Double-Click Pan Reset to 0 (applies to all selected tracks when multi-selected!)
  resetPan(event) {
    const trackId = Number(event.currentTarget.dataset.trackId)
    const targets = (this.selectedTrackIds.size > 1 && this.selectedTrackIds.has(trackId))
      ? Array.from(this.selectedTrackIds)
      : [ trackId ]
    targets.forEach((tid) => this.applyPanToTrack(tid, 0))
  }

  // Toggle M / S / R / NR flags on Track Header (applies to ALL selected tracks when multi-selected!)
  toggleTrackFlag(event) {
    const btn = event.currentTarget
    const flag = btn.dataset.flag
    const trackId = Number(btn.dataset.trackId)
    const active = btn.getAttribute("aria-pressed") !== "true"
    const targets = (this.selectedTrackIds.size > 1 && this.selectedTrackIds.has(trackId))
      ? Array.from(this.selectedTrackIds)
      : [ trackId ]
    targets.forEach((tid) => this.applyTrackFlagUI(tid, flag, active, { remote: false }))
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
    } else if (flag === "armed") {
      window.dispatchEvent(new CustomEvent("mixer:track-updated", { detail: { trackId, armed: active } }))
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

      if (field === "name" && typeof value === "string") {
        this.applyTrackNameToDom(trackId, value, { remote: true })
      } else if (field === "volume_db") {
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

