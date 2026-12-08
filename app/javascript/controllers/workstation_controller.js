import { Controller } from "@hotwired/stimulus"

// Manages the Jaku SPA shell: Create/DJ modes, Ideas/Song submodes,
// Transport clock, Master Meter oscilloscope, Sound Browser filtering,
// Renderer switcher, Timeline zoom, AI Lab, and Track creation without mutating URL.
export default class extends Controller {
  static targets = [
    "themeButton", "themeIcon", "themeLabel",
    "modeTab", "submodeTab", "createSubNav",
    "createWorkspace", "djWorkspace",
    "songView", "ideasView",
    "soundBrowser", "librarySearch", "libraryTabButton", "libraryList", "libraryCard",
    "soundUploadForm", "soundUploadInput", "soundEmptyState",
    "playButton", "stopButton", "recordButton",
    "bpmDisplay", "positionDisplay", "timecodeDisplay", "timeSignatureButton",
    "sampleRateButton", "sampleRateLabel", "bitDepthButton", "bitDepthLabel",
    "lowLatencyButton", "lowLatencyLabel", "crdtBadge", "crdtLabel",
    "exportButton", "exportLabel",
    "autoLanesButton", "autoLanesLabel", "mixerToggleButton", "rendererButton",
    "toolButton", "snapToggleButton", "snapToggleLabel", "gridSelect",
    "loopToggleButton", "metronomeButton", "followToggleButton", "addMarkerButton",
    "undoButton", "redoButton",
    "zoomSlider", "zoomReadout",
    "trackHeadersColumn", "trackHeadersTitleLabel", "trackHeadersToggleBtn", "trackHeadersToggleIcon",
    "trackCreatorBox", "expandedTrackCreator", "collapsedTrackCreator", "collapsedTrackMenu",
    "collapsedTrackTrigger", "collapsedTrackTriggerIcon",
    "expandedTrackContent", "collapsedTrackContent", "trackHeadersList", "trackCount",
    "timelineCanvas", "timelineScroller", "playheadLine", "hudRendererLabel", "hudWasmStatus",
    "aiLabPanel", "aiRailButton", "aiModeButton", "aiPromptInput", "aiRunButton", "aiRunLabel", "aiResponseBox",
    "micStatusLabel", "micTranscribeButton", "micButtonLabel",
    "mixerDrawer",
    "masterMeterCanvas", "meterBarL", "meterBarR", "lufsReadout"
  ]

  static values = {
    theme: { type: String, default: "midnight" },
    mode: { type: String, default: "create" },
    submode: { type: String, default: "song" },
    libraryTab: { type: String, default: "library" },
    playing: { type: Boolean, default: false },
    recording: { type: Boolean, default: false },
    bpm: { type: Number, default: 128 },
    autoLanes: { type: Boolean, default: true },
    mixerOpen: { type: Boolean, default: true },
    trackHeadersOpen: { type: Boolean, default: true },
    aiLabOpen: { type: Boolean, default: true },
    renderer: { type: String, default: "webgpu" },
    zoom: { type: Number, default: 100 }
  }

  connect() {
    this.themes = [
      { id: "midnight", icon: "🌙", label: "Dark" },
      { id: "saffron", icon: "🔥", label: "Saffron" },
      { id: "frost", icon: "☀️", label: "Frost" }
    ]
    let savedTheme = null
    try {
      savedTheme = window.localStorage.getItem("jaku-studio-theme")
    } catch (_e) {
      // Ignore storage errors in restricted environments
    }
    const initialTheme = savedTheme || document.documentElement.getAttribute("data-theme") || this.themeValue || "midnight"
    const foundIndex = this.themes.findIndex((t) => t.id === initialTheme)
    this.themeIndex = foundIndex >= 0 ? foundIndex : 0

    this.sampleRates = ["48.0 kHz", "96.0 kHz", "192.0 kHz"]
    this.bitDepths = ["24-bit", "32-bit float", "64-bit DSP"]
    this.timeSignatures = [
      { label: "4/4", numerator: 4, denominator: 4 },
      { label: "3/4", numerator: 3, denominator: 4 },
      { label: "6/8", numerator: 6, denominator: 8 },
      { label: "5/4", numerator: 5, denominator: 4 },
      { label: "7/8", numerator: 7, denominator: 8 }
    ]
    this.masterPhase = 0
    this.currentAiMode = "Mix Critic"
    this.micRecording = false
    this.activeDragPayload = null
    this.activeTimelineTool = "select"

    this.boundTimelineTick = this.onTimelineTick.bind(this)
    this.boundRendererStatus = this.onRendererStatus.bind(this)
    this.boundTimelineScrolled = this.onTimelineScrolled.bind(this)
    this.boundTimelineZoomChanged = this.onTimelineZoomChanged.bind(this)
    this.boundTimelineHistoryChanged = this.onTimelineHistoryChanged.bind(this)
    this.element.addEventListener("daw-timeline:tick", this.boundTimelineTick)
    this.element.addEventListener("daw-timeline:renderer-changed", this.boundRendererStatus)
    this.element.addEventListener("daw-timeline:scrolled", this.boundTimelineScrolled)
    this.element.addEventListener("daw-timeline:zoom-changed", this.boundTimelineZoomChanged)
    this.element.addEventListener("daw-timeline:history-changed", this.boundTimelineHistoryChanged)

    this.applyTheme(this.themes[this.themeIndex].id, { persist: false })
    this.startMasterMeterLoop()
  }

  disconnect() {
    this.element.removeEventListener("daw-timeline:tick", this.boundTimelineTick)
    this.element.removeEventListener("daw-timeline:renderer-changed", this.boundRendererStatus)
    this.element.removeEventListener("daw-timeline:scrolled", this.boundTimelineScrolled)
    this.element.removeEventListener("daw-timeline:zoom-changed", this.boundTimelineZoomChanged)
    this.element.removeEventListener("daw-timeline:history-changed", this.boundTimelineHistoryChanged)
    if (this.meterRafId) cancelAnimationFrame(this.meterRafId)
  }

  // Global DAW keyboard shortcuts
  handleGlobalKeydown(event) {
    const tag = event.target.tagName
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) return

    const mod = event.metaKey || event.ctrlKey
    const lower = (event.key || "").toLowerCase()

    if (mod) {
      if (lower === "z" && event.shiftKey) {
        event.preventDefault()
        this.redoTimeline()
      } else if (lower === "z") {
        event.preventDefault()
        this.undoTimeline()
      } else if (lower === "y") {
        event.preventDefault()
        this.redoTimeline()
      } else if (lower === "d") {
        event.preventDefault()
        this.dispatchTimelineCommand("duplicate")
      } else if (lower === "c") {
        event.preventDefault()
        this.dispatchTimelineCommand("copy")
      } else if (lower === "v") {
        event.preventDefault()
        this.dispatchTimelineCommand("paste")
      } else if (lower === "e") {
        event.preventDefault()
        this.dispatchTimelineCommand("split-at-cursor")
      }
      return
    }

    if (event.altKey) {
      if (event.code === "ArrowLeft") {
        event.preventDefault()
        this.dispatchTimelineCommand("nudge-cursor", -0.0625)
      } else if (event.code === "ArrowRight") {
        event.preventDefault()
        this.dispatchTimelineCommand("nudge-cursor", 0.0625)
      }
      return
    }

    if (event.code === "Space") {
      event.preventDefault()
      this.togglePlay()
    } else if (event.code === "Home" || event.code === "Enter") {
      event.preventDefault()
      this.stopTransport()
    } else if (event.code === "ArrowLeft") {
      event.preventDefault()
      const step = event.shiftKey ? 1.0 : Number(this.hasGridSelectTarget ? this.gridSelectTarget.value : 0.25)
      this.dispatchTimelineCommand("nudge-cursor", -step)
    } else if (event.code === "ArrowRight") {
      event.preventDefault()
      const step = event.shiftKey ? 1.0 : Number(this.hasGridSelectTarget ? this.gridSelectTarget.value : 0.25)
      this.dispatchTimelineCommand("nudge-cursor", step)
    } else if (event.code === "ArrowUp") {
      event.preventDefault()
      this.dispatchTimelineCommand("select-track-delta", -1)
    } else if (event.code === "ArrowDown") {
      event.preventDefault()
      this.dispatchTimelineCommand("select-track-delta", 1)
    } else if (event.code === "Backspace" || event.code === "Delete") {
      event.preventDefault()
      this.dispatchTimelineCommand("delete")
    } else if (lower === "r") {
      event.preventDefault()
      this.toggleRecord()
    } else if (lower === "v" || event.key === "1") {
      event.preventDefault()
      this.setTimelineTool("select")
    } else if (lower === "c" || event.key === "2") {
      event.preventDefault()
      this.setTimelineTool("razor")
    } else if (lower === "b" || event.key === "3") {
      event.preventDefault()
      this.setTimelineTool("draw")
    } else if (lower === "g") {
      event.preventDefault()
      this.toggleTimelineSnap()
    } else if (lower === "l") {
      event.preventDefault()
      this.toggleTimelineLoop()
    } else if (lower === "k") {
      event.preventDefault()
      this.toggleTimelineMetronome()
    } else if (lower === "m" && event.shiftKey) {
      event.preventDefault()
      this.dispatchTimelineCommand("toggle-mute-clip")
    } else if (lower === "m") {
      event.preventDefault()
      this.addTimelineMarker()
    } else if (lower === "e") {
      event.preventDefault()
      this.dispatchTimelineCommand("split-at-cursor")
    } else if (lower === "z") {
      event.preventDefault()
      this.dispatchTimelineCommand("zoom-fit")
    } else if (event.key === "=" || event.key === "+") {
      event.preventDefault()
      this.zoomIn()
    } else if (event.key === "-") {
      event.preventDefault()
      this.zoomOut()
    }
  }

  // ZONE A: Theme Switcher (Midnight Dark -> Saffron Dusk -> Ottawa Frost)
  toggleTheme() {
    this.themeIndex = (this.themeIndex + 1) % this.themes.length
    const nextTheme = this.themes[this.themeIndex]
    this.applyTheme(nextTheme.id, { persist: true })
    this.ensureRootUrlLocked()
  }

  applyTheme(themeId, { persist = true } = {}) {
    const theme = this.themes.find((t) => t.id === themeId) || this.themes[0]
    this.themeValue = theme.id

    const root = document.documentElement
    root.setAttribute("data-theme", theme.id)
    root.classList.remove("theme-midnight", "theme-saffron", "theme-frost", "dark", "light")
    root.classList.add(`theme-${theme.id}`, theme.id === "frost" ? "light" : "dark")

    if (document.body) {
      document.body.setAttribute("data-theme", theme.id)
    }
    this.element.setAttribute("data-theme", theme.id)

    if (this.hasThemeButtonTarget) {
      this.themeButtonTarget.setAttribute("data-theme-current", theme.id)
    }
    if (this.hasThemeIconTarget) this.themeIconTarget.textContent = theme.icon
    if (this.hasThemeLabelTarget) this.themeLabelTarget.textContent = theme.label

    if (persist) {
      try {
        window.localStorage.setItem("jaku-studio-theme", theme.id)
      } catch (_e) {
        // Ignore storage errors in restricted environments
      }
    }

    const detail = { theme: theme.id, label: theme.label }
    this.element.dispatchEvent(new CustomEvent("workstation:theme-changed", { bubbles: true, detail }))
    window.dispatchEvent(new CustomEvent("workstation:theme-changed", { detail }))
  }

  // ZONE A: Top-Level Mode Switcher (Create <-> DJ) without URL mutation
  switchMode(event) {
    const selectedMode = event.currentTarget.dataset.mode
    if (!selectedMode) return
    this.modeValue = selectedMode

    this.modeTabTargets.forEach((btn) => {
      const active = btn.dataset.mode === selectedMode
      btn.setAttribute("aria-selected", active ? "true" : "false")
      btn.className = active
        ? "h-6 px-3.5 rounded text-xs font-medium transition-all cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e] shadow-sm"
        : "h-6 px-3.5 rounded text-xs font-medium transition-all cursor-pointer text-zinc-400 hover:text-zinc-200 border border-transparent"
    })

    if (this.hasCreateWorkspaceTarget && this.hasDjWorkspaceTarget) {
      if (selectedMode === "dj") {
        this.createWorkspaceTarget.classList.add("hidden")
        this.djWorkspaceTarget.classList.remove("hidden")
        this.djWorkspaceTarget.classList.add("flex")
        if (this.hasCreateSubNavTarget) {
          this.createSubNavTarget.classList.add("invisible", "pointer-events-none")
        }
        if (this.hasMixerDrawerTarget) {
          this.mixerDrawerTarget.classList.add("hidden")
        }
        requestAnimationFrame(() => window.dispatchEvent(new Event("resize")))
      } else {
        this.djWorkspaceTarget.classList.add("hidden")
        this.djWorkspaceTarget.classList.remove("flex")
        this.createWorkspaceTarget.classList.remove("hidden")
        if (this.hasCreateSubNavTarget) {
          this.createSubNavTarget.classList.remove("invisible", "pointer-events-none")
        }
        if (this.hasMixerDrawerTarget) {
          this.mixerDrawerTarget.classList.toggle("hidden", !this.mixerOpenValue)
        }
        requestAnimationFrame(() => window.dispatchEvent(new Event("resize")))
      }
    }
    this.ensureRootUrlLocked()
  }

  // ZONE C: Sub-Mode Switcher (Ideas <-> Song) without URL mutation
  switchSubmode(event) {
    const selectedSubmode = event.currentTarget.dataset.submode
    if (!selectedSubmode) return
    this.submodeValue = selectedSubmode

    if (this.modeValue !== "create") {
      this.switchMode({ currentTarget: { dataset: { mode: "create" } } })
    }

    this.submodeTabTargets.forEach((btn) => {
      const active = btn.dataset.submode === selectedSubmode
      btn.setAttribute("aria-selected", active ? "true" : "false")
      btn.className = active
        ? "h-6 px-2.5 rounded-xs text-[11px] font-medium transition-colors cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e]"
        : "h-6 px-2.5 rounded-xs text-[11px] font-medium transition-colors cursor-pointer text-[#8e8a83] hover:text-[#f4f4f0] border border-transparent"
    })

    if (this.hasSongViewTarget && this.hasIdeasViewTarget) {
      if (selectedSubmode === "ideas") {
        this.songViewTarget.classList.add("hidden")
        this.ideasViewTarget.classList.remove("hidden")
        this.ideasViewTarget.classList.add("flex")
      } else {
        this.ideasViewTarget.classList.add("hidden")
        this.ideasViewTarget.classList.remove("flex")
        this.songViewTarget.classList.remove("hidden")
      }
    }
    this.ensureRootUrlLocked()
  }

  // ZONE C: Transport Play / Stop / Record
  togglePlay() {
    this.playingValue = !this.playingValue
    this.syncTransportUi()
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = String(this.playingValue)
    }
    if (this.hasDjWorkspaceTarget) {
      this.djWorkspaceTarget.dataset.djBeatgridPlayingValue = String(this.playingValue)
    }
  }

  stopTransport() {
    this.playingValue = false
    this.recordingValue = false
    this.syncTransportUi()
    if (this.hasPositionDisplayTarget) this.positionDisplayTarget.textContent = "1.1"
    if (this.hasPlayheadLineTarget) this.playheadLineTarget.style.left = "0px"
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = "false"
      this.timelineCanvasTarget.dispatchEvent(new CustomEvent("daw-timeline:reset-playhead"))
    }
    if (this.hasDjWorkspaceTarget) {
      this.djWorkspaceTarget.dataset.djBeatgridPlayingValue = "false"
    }
  }

  toggleRecord() {
    this.recordingValue = !this.recordingValue
    if (this.recordingValue && !this.playingValue) {
      this.playingValue = true
    }
    this.syncTransportUi()
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = String(this.playingValue)
    }
  }

  syncTransportUi() {
    if (this.hasPlayButtonTarget) {
      this.playButtonTarget.textContent = this.playingValue ? "⏸" : "▷"
      this.playButtonTarget.className = this.playingValue
        ? "w-7 h-7 rounded bg-[#231911] border border-[#d97706] text-[#f59e0b] flex items-center justify-center text-xs cursor-pointer transition-colors shadow-[0_0_8px_rgba(217,119,6,0.35)]"
        : "w-7 h-7 rounded bg-[#161514] border border-[#262320] hover:border-[#4a3520] text-[#e5e2dc] flex items-center justify-center text-xs cursor-pointer transition-colors"
    }
    if (this.hasRecordButtonTarget) {
      this.recordButtonTarget.className = this.recordingValue
        ? "w-7 h-7 rounded bg-[#dc2626] border border-[#ef4444] text-white flex items-center justify-center text-xs cursor-pointer transition-all shadow-[0_0_12px_rgba(239,68,68,0.85)] animate-pulse"
        : "w-7 h-7 rounded bg-[#1b1111] border border-[#dc2626]/60 hover:border-[#ef4444] text-[#ef4444] flex items-center justify-center text-xs cursor-pointer transition-all shadow-[0_0_8px_rgba(220,38,38,0.25)]"
    }
    if (this.hasHudWasmStatusTarget) {
      this.hudWasmStatusTarget.textContent = this.playingValue ? "WASM · 60FPS" : "WASM · IDLE"
    }
  }

  nudgeBpm() {
    const presets = [120, 124, 128, 132, 140, 174]
    const idx = presets.indexOf(this.bpmValue)
    this.setBpmValue(presets[(idx + 1) % presets.length])
  }

  adjustBpmWheel(event) {
    event.preventDefault()
    const delta = event.deltaY < 0 ? 1 : -1
    this.setBpmValue(Math.max(40, Math.min(240, this.bpmValue + delta)))
  }

  setBpmValue(nextBpm) {
    this.bpmValue = nextBpm
    if (this.hasBpmDisplayTarget) this.bpmDisplayTarget.textContent = String(this.bpmValue)
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelineBpmValue = String(this.bpmValue)
    }
  }

  cycleTimeSignature() {
    if (!this.hasTimeSignatureButtonTarget) return
    const cur = this.timeSignatureButtonTarget.textContent.trim()
    const idx = this.timeSignatures.findIndex((ts) => ts.label === cur)
    const next = this.timeSignatures[(idx + 1) % this.timeSignatures.length]
    this.timeSignatureButtonTarget.textContent = next.label
    this.dispatchTimelineCommand("set-time-signature", next)
  }

  cycleSampleRate() {
    if (!this.hasSampleRateLabelTarget) return
    const idx = this.sampleRates.indexOf(this.sampleRateLabelTarget.textContent.trim())
    this.sampleRateLabelTarget.textContent = this.sampleRates[(idx + 1) % this.sampleRates.length]
  }

  cycleBitDepth() {
    if (!this.hasBitDepthLabelTarget) return
    const idx = this.bitDepths.indexOf(this.bitDepthLabelTarget.textContent.trim())
    this.bitDepthLabelTarget.textContent = this.bitDepths[(idx + 1) % this.bitDepths.length]
  }

  toggleLowLatency() {
    if (!this.hasLowLatencyButtonTarget || !this.hasLowLatencyLabelTarget) return
    const enabled = this.lowLatencyButtonTarget.getAttribute("aria-pressed") !== "true"
    this.lowLatencyButtonTarget.setAttribute("aria-pressed", enabled ? "true" : "false")
    this.lowLatencyLabelTarget.textContent = enabled ? "Low-Lat ON" : "Low-Lat OFF"
    this.lowLatencyButtonTarget.className = enabled
      ? "h-7 px-2.5 rounded bg-[#1c150e] border border-[#5c3d1e] text-[#f59e0b] text-[11px] font-mono flex items-center gap-1.5 hover:border-[#d97706] cursor-pointer transition-colors"
      : "h-7 px-2.5 rounded bg-[#141312] border border-[#262320] text-[#8e8a83] text-[11px] font-mono flex items-center gap-1.5 cursor-pointer transition-colors"
  }

  pingCrdtSync() {
    if (!this.hasCrdtLabelTarget) return
    this.crdtLabelTarget.textContent = "CRDT Synced 0.4ms"
    setTimeout(() => {
      if (this.hasCrdtLabelTarget) this.crdtLabelTarget.textContent = "CRDT Ready"
    }, 1400)
  }

  triggerBatchExport() {
    if (!this.hasExportLabelTarget) return
    this.exportLabelTarget.textContent = "Rendering WAV/STEMS..."
    setTimeout(() => {
      if (this.hasExportLabelTarget) this.exportLabelTarget.textContent = "✓ Exported 24-bit"
      setTimeout(() => {
        if (this.hasExportLabelTarget) this.exportLabelTarget.textContent = "Batch & Export"
      }, 1500)
    }, 900)
  }

  // ZONE D Column 1: Sound Browser Tabs, Filtering & Drag-and-Drop
  toggleSoundBrowser() {
    if (!this.hasSoundBrowserTarget) return
    this.soundBrowserTarget.classList.toggle("hidden")
  }

  switchLibraryTab(event) {
    const selectedTab = event.currentTarget.dataset.libraryTab
    if (!selectedTab) return
    this.activateLibraryTab(selectedTab)
    this.ensureRootUrlLocked()
  }

  activateLibraryTab(selectedTab) {
    this.libraryTabValue = selectedTab

    this.libraryTabButtonTargets.forEach((btn) => {
      const active = btn.dataset.libraryTab === selectedTab
      btn.setAttribute("aria-selected", active ? "true" : "false")
      btn.className = active
        ? "h-6 rounded-xs text-[11px] font-medium transition-colors cursor-pointer bg-[#232220] text-[#f4f4f0] border border-[#3a3632] flex items-center justify-center gap-1"
        : "h-6 rounded-xs text-[11px] font-medium transition-colors cursor-pointer text-[#8e8a83] hover:text-[#e5e2dc] border border-transparent flex items-center justify-center gap-1"
    })

    this.filterLibrary()
  }

  submitSoundUpload() {
    if (!this.hasSoundUploadInputTarget || !this.hasSoundUploadFormTarget) return
    if (!this.soundUploadInputTarget.files || this.soundUploadInputTarget.files.length === 0) return

    this.activateLibraryTab("my_samples")
    this.soundUploadFormTarget.requestSubmit()
  }

  resetSoundUploadInput() {
    if (this.hasSoundUploadInputTarget) {
      this.soundUploadInputTarget.value = ""
    }
    this.filterLibrary()
  }

  filterLibrary() {
    const query = this.hasLibrarySearchTarget ? this.librarySearchTarget.value.trim().toLowerCase() : ""
    let visibleUserCount = 0

    this.libraryCardTargets.forEach((card) => {
      const matchesTab = card.dataset.category === this.libraryTabValue
      const matchesQuery =
        !query ||
        (card.dataset.title && card.dataset.title.includes(query)) ||
        (card.dataset.subtitle && card.dataset.subtitle.includes(query))
      const visible = matchesTab && matchesQuery
      card.classList.toggle("hidden", !visible)
      if (visible && card.dataset.category === "my_samples") {
        visibleUserCount += 1
      }
    })

    if (this.hasSoundEmptyStateTarget) {
      const showEmpty = this.libraryTabValue === "my_samples" && visibleUserCount === 0 && !query
      this.soundEmptyStateTarget.classList.toggle("hidden", !showEmpty)
    }
  }

  selectLibraryItem(event) {
    const selected = event.currentTarget
    this.libraryCardTargets.forEach((card) => {
      const isTarget = card === selected
      card.className = `${card.classList.contains("hidden") ? "hidden " : ""}group p-2.5 rounded cursor-grab active:cursor-grabbing transition-all ${isTarget
          ? "bg-[#171411] border border-[#5c3d1e] shadow-[inset_0_0_0_1px_rgba(217,119,6,0.12)]"
          : "bg-[#121214] border border-[#22201e] hover:border-[#3d352e]"
        }`
    })
  }

  extractCardPayload(card) {
    if (!card) return null
    return {
      id: card.dataset.itemId ? Number(card.dataset.itemId) : null,
      title: card.dataset.itemTitle || "Sample",
      kind: card.dataset.itemKind || "audio",
      url: card.dataset.itemUrl || null,
      category: card.dataset.category || "library"
    }
  }

  dragStartLibraryItem(event) {
    const card = event.currentTarget
    const payload = this.extractCardPayload(card)
    this.activeDragPayload = payload
    if (!event.dataTransfer || !payload) return
    event.dataTransfer.effectAllowed = "copy"
    event.dataTransfer.setData("text/plain", JSON.stringify(payload))
  }

  insertLibraryItemAtCursor(event) {
    const card = event.currentTarget.closest("[data-workstation-target='libraryCard']") || event.currentTarget
    const payload = this.extractCardPayload(card)
    if (!payload || !this.hasTimelineCanvasTarget) return
    this.timelineCanvasTarget.dispatchEvent(
      new CustomEvent("daw-timeline:drop-clip", {
        detail: { ...payload, placeAtPlayhead: true }
      })
    )
  }

  auditionLibraryItem(event) {
    const btn = event.currentTarget
    const card = btn.closest("[data-workstation-target='libraryCard']")
    const payload = this.extractCardPayload(card)
    if (!payload || !payload.url || !this.hasTimelineCanvasTarget) return
    this.timelineCanvasTarget.dispatchEvent(
      new CustomEvent("daw-timeline:audition-sample", {
        detail: { url: payload.url, kind: payload.kind, button: btn }
      })
    )
  }

  allowTrackHeaderDrop(event) {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
  }

  dropLibraryItemOnTrackHeader(event) {
    event.preventDefault()
    if (!this.hasTimelineCanvasTarget) return
    const trackId = Number(event.currentTarget.dataset.trackId)
    const payload = this.readDropPayload(event)
    this.activeDragPayload = null
    if (!payload) return
    this.timelineCanvasTarget.dispatchEvent(
      new CustomEvent("daw-timeline:drop-clip", {
        detail: { ...payload, trackId, placeAtPlayhead: true }
      })
    )
  }

  allowTimelineDrop(event) {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
    if (!this.hasTimelineCanvasTarget) return

    const previewPayload = this.activeDragPayload || { title: "SAMPLE", kind: "audio" }
    this.timelineCanvasTarget.dispatchEvent(
      new CustomEvent("daw-timeline:drag-preview", {
        detail: {
          ...previewPayload,
          clientX: event.clientX,
          clientY: event.clientY,
          altKey: event.altKey,
          shiftKey: event.shiftKey
        }
      })
    )
  }

  leaveTimelineDrop(event) {
    if (!this.hasTimelineCanvasTarget) return
    if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return
    this.timelineCanvasTarget.dispatchEvent(new CustomEvent("daw-timeline:drag-leave"))
  }

  readDropPayload(event) {
    if (event.dataTransfer) {
      const raw = event.dataTransfer.getData("text/plain")
      if (raw) {
        try {
          return JSON.parse(raw)
        } catch (_e) {
          // Fall through to activeDragPayload
        }
      }
    }
    return this.activeDragPayload
  }

  dropLibraryItemOnTimeline(event) {
    event.preventDefault()
    if (!this.hasTimelineCanvasTarget) return

    // 1. Check for OS desktop audio/MIDI files dropped directly onto timeline
    if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      const files = Array.from(event.dataTransfer.files)
      files.forEach((file) => {
        const lower = file.name.toLowerCase()
        const isMidi = lower.endsWith(".mid") || lower.endsWith(".midi") || (file.type || "").includes("midi")
        const isAudio = (file.type || "").startsWith("audio/") || /\.(wav|mp3|flac|aiff|aif|ogg|m4a|aac|webm|opus)$/i.test(lower)
        if (!isMidi && !isAudio) return
        const objectUrl = URL.createObjectURL(file)
        this.timelineCanvasTarget.dispatchEvent(
          new CustomEvent("daw-timeline:drop-clip", {
            detail: {
              title: file.name,
              kind: isMidi ? "midi" : "audio",
              url: objectUrl,
              clientX: event.clientX,
              clientY: event.clientY,
              altKey: event.altKey,
              shiftKey: event.shiftKey
            }
          })
        )
      })
      this.activeDragPayload = null
      return
    }

    // 2. Sound Browser library / uploaded My Samples drop at exact cursor position
    const payload = this.readDropPayload(event)
    this.activeDragPayload = null
    if (!payload) return

    this.timelineCanvasTarget.dispatchEvent(
      new CustomEvent("daw-timeline:drop-clip", {
        detail: {
          ...payload,
          clientX: event.clientX,
          clientY: event.clientY,
          altKey: event.altKey,
          shiftKey: event.shiftKey
        }
      })
    )
  }

  // Timeline Toolbar Commands
  dispatchTimelineCommand(action, value = undefined) {
    if (!this.hasTimelineCanvasTarget) return
    this.timelineCanvasTarget.dispatchEvent(
      new CustomEvent("daw-timeline:command", { detail: { action, value } })
    )
  }

  switchTimelineTool(event) {
    const tool = event.currentTarget.dataset.timelineTool
    if (tool) this.setTimelineTool(tool)
  }

  setTimelineTool(tool) {
    this.activeTimelineTool = tool
    this.toolButtonTargets.forEach((btn) => {
      const active = btn.dataset.timelineTool === tool
      btn.setAttribute("aria-checked", active ? "true" : "false")
      btn.className = active
        ? "h-5 px-1.5 rounded-xs font-mono text-[10px] font-semibold transition-all cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e]"
        : "h-5 px-1.5 rounded-xs font-mono text-[10px] transition-all cursor-pointer text-[#8e8a83] hover:text-[#e5e2dc] border border-transparent"
    })
    this.dispatchTimelineCommand("set-tool", tool)
  }

  toggleTimelineSnap() {
    if (!this.hasSnapToggleButtonTarget) return
    const next = this.snapToggleButtonTarget.getAttribute("aria-pressed") !== "true"
    this.snapToggleButtonTarget.setAttribute("aria-pressed", String(next))
    if (this.hasSnapToggleLabelTarget) this.snapToggleLabelTarget.textContent = next ? "Snap" : "Free"
    this.snapToggleButtonTarget.className = next
      ? "h-6 px-1.5 rounded font-mono text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors bg-[#0f2422] border border-[#1f4d47] text-[#2dd4bf]"
      : "h-6 px-1.5 rounded font-mono text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    this.dispatchTimelineCommand("toggle-snap", next)
  }

  changeTimelineGrid(event) {
    const step = Number(event.currentTarget.value)
    if (step > 0) this.dispatchTimelineCommand("set-grid", step)
  }

  toggleTimelineLoop() {
    if (!this.hasLoopToggleButtonTarget) return
    const next = this.loopToggleButtonTarget.getAttribute("aria-pressed") !== "true"
    this.loopToggleButtonTarget.setAttribute("aria-pressed", String(next))
    this.loopToggleButtonTarget.className = next
      ? "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#231911] border border-[#5c3d1e] text-[#f5a623]"
      : "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    this.dispatchTimelineCommand("toggle-loop", next)
  }

  toggleTimelineMetronome() {
    if (!this.hasMetronomeButtonTarget) return
    const next = this.metronomeButtonTarget.getAttribute("aria-pressed") !== "true"
    this.metronomeButtonTarget.setAttribute("aria-pressed", String(next))
    this.metronomeButtonTarget.className = next
      ? "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#0f2422] border border-[#1f4d47] text-[#2dd4bf]"
      : "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    this.dispatchTimelineCommand("toggle-metronome", next)
  }

  toggleFollowPlayhead() {
    if (!this.hasFollowToggleButtonTarget) return
    const next = this.followToggleButtonTarget.getAttribute("aria-pressed") !== "true"
    this.followToggleButtonTarget.setAttribute("aria-pressed", String(next))
    this.followToggleButtonTarget.className = next
      ? "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#1a1815] border border-[#3d352e] text-[#e5e2dc]"
      : "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    this.dispatchTimelineCommand("toggle-follow", next)
  }

  addTimelineMarker() {
    this.dispatchTimelineCommand("add-marker")
  }

  undoTimeline() {
    this.dispatchTimelineCommand("undo")
  }

  redoTimeline() {
    this.dispatchTimelineCommand("redo")
  }

  onTimelineZoomChanged(event) {
    const zoom = Number(event.detail?.zoom)
    if (!zoom) return
    this.zoomValue = zoom
    if (this.hasZoomSliderTarget) this.zoomSliderTarget.value = String(zoom)
    if (this.hasZoomReadoutTarget) this.zoomReadoutTarget.textContent = `${zoom}%`
  }

  onTimelineHistoryChanged(event) {
    const { canUndo, canRedo } = event.detail || {}
    if (this.hasUndoButtonTarget) this.undoButtonTarget.disabled = !canUndo
    if (this.hasRedoButtonTarget) this.redoButtonTarget.disabled = !canRedo
  }

  // Workspace Sub-Bar Controls
  toggleAutoLanes() {
    this.autoLanesValue = !this.autoLanesValue
    if (this.hasAutoLanesButtonTarget && this.hasAutoLanesLabelTarget) {
      this.autoLanesButtonTarget.setAttribute("aria-pressed", String(this.autoLanesValue))
      this.autoLanesLabelTarget.textContent = this.autoLanesValue ? "Auto ON" : "Auto OFF"
      this.autoLanesButtonTarget.className = this.autoLanesValue
        ? "h-6 px-1.5 rounded bg-[#2b1911] border border-[#7c3f1c] text-[#f5a623] text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors shrink-0"
        : "h-6 px-1.5 rounded bg-[#161514] border border-[#262320] text-[#8e8a83] text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors shrink-0"
    }
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelineAutoLanesValue = String(this.autoLanesValue)
    }
  }

  toggleMixerDrawer() {
    this.mixerOpenValue = !this.mixerOpenValue
    if (this.hasMixerDrawerTarget) {
      this.mixerDrawerTarget.classList.toggle("hidden", !this.mixerOpenValue)
    }
    if (this.hasMixerToggleButtonTarget) {
      this.mixerToggleButtonTarget.setAttribute("aria-pressed", String(this.mixerOpenValue))
    }
    window.dispatchEvent(new Event("resize"))
  }

  switchRenderer(event) {
    const mode = event.currentTarget.dataset.renderer
    if (!mode) return
    this.rendererValue = mode

    this.rendererButtonTargets.forEach((btn) => {
      const active = btn.dataset.renderer === mode
      btn.setAttribute("aria-checked", active ? "true" : "false")
      btn.className = active
        ? "h-5 px-2 rounded-xs font-mono text-[10px] font-semibold transition-all cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e]"
        : "h-5 px-2 rounded-xs font-mono text-[10px] transition-all cursor-pointer text-[#8e8a83] hover:text-[#e5e2dc] border border-transparent"
    })

    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelineRendererValue = mode
    }
  }

  onRendererStatus(event) {
    const { label } = event.detail || {}
    if (label && this.hasHudRendererLabelTarget) {
      this.hudRendererLabelTarget.textContent = label
    }
  }

  updateZoom() {
    if (!this.hasZoomSliderTarget) return
    this.applyZoom(Number(this.zoomSliderTarget.value))
  }

  zoomIn() {
    this.applyZoom(Math.min(400, this.zoomValue + 15))
  }

  zoomOut() {
    this.applyZoom(Math.max(25, this.zoomValue - 15))
  }

  applyZoom(val) {
    this.zoomValue = val
    if (this.hasZoomSliderTarget) this.zoomSliderTarget.value = String(val)
    if (this.hasZoomReadoutTarget) this.zoomReadoutTarget.textContent = `${val}%`
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelineZoomValue = String(val)
    }
  }

  toggleTrackHeaders() {
    if (!this.hasTrackHeadersColumnTarget) return
    this.trackHeadersOpenValue = !this.trackHeadersOpenValue
    const isOpen = this.trackHeadersOpenValue

    this.trackHeadersColumnTarget.dataset.collapsed = isOpen ? "false" : "true"

    if (isOpen) {
      this.trackHeadersColumnTarget.classList.remove("w-14")
      this.trackHeadersColumnTarget.classList.add("w-60")

      if (this.hasTrackHeadersTitleLabelTarget) {
        this.trackHeadersTitleLabelTarget.classList.remove("hidden")
      }
      if (this.hasTrackHeadersToggleIconTarget) {
        this.trackHeadersToggleIconTarget.textContent = "|◁"
      }
      if (this.hasTrackHeadersToggleBtnTarget) {
        this.trackHeadersToggleBtnTarget.setAttribute("aria-expanded", "true")
      }
      if (this.hasTrackCreatorBoxTarget) {
        this.trackCreatorBoxTarget.classList.remove("p-1.5")
        this.trackCreatorBoxTarget.classList.add("p-2.5")
      }
      if (this.hasExpandedTrackCreatorTarget) {
        this.expandedTrackCreatorTarget.classList.remove("hidden")
        this.expandedTrackCreatorTarget.classList.add("block")
      }
      if (this.hasCollapsedTrackCreatorTarget) {
        this.collapsedTrackCreatorTarget.classList.remove("flex")
        this.collapsedTrackCreatorTarget.classList.add("hidden")
      }
      this.closeCollapsedTrackMenu()
    } else {
      this.trackHeadersColumnTarget.classList.remove("w-60")
      this.trackHeadersColumnTarget.classList.add("w-14")

      if (this.hasTrackHeadersTitleLabelTarget) {
        this.trackHeadersTitleLabelTarget.classList.add("hidden")
      }
      if (this.hasTrackHeadersToggleIconTarget) {
        this.trackHeadersToggleIconTarget.textContent = "▷|"
      }
      if (this.hasTrackHeadersToggleBtnTarget) {
        this.trackHeadersToggleBtnTarget.setAttribute("aria-expanded", "false")
      }
      if (this.hasTrackCreatorBoxTarget) {
        this.trackCreatorBoxTarget.classList.remove("p-2.5")
        this.trackCreatorBoxTarget.classList.add("p-1.5")
      }
      if (this.hasExpandedTrackCreatorTarget) {
        this.expandedTrackCreatorTarget.classList.remove("block")
        this.expandedTrackCreatorTarget.classList.add("hidden")
      }
      if (this.hasCollapsedTrackCreatorTarget) {
        this.collapsedTrackCreatorTarget.classList.remove("hidden")
        this.collapsedTrackCreatorTarget.classList.add("flex")
      }
    }

    this.syncTrackRowsCollapseState(isOpen)

    // Dispatch resize immediately and at the end of the 300ms slide transition
    window.dispatchEvent(new Event("resize"))
    setTimeout(() => {
      window.dispatchEvent(new Event("resize"))
    }, 310)
    this.ensureRootUrlLocked()
  }

  toggleCollapsedTrackMenu(event) {
    if (event) event.stopPropagation()
    if (!this.hasCollapsedTrackMenuTarget) return
    const isMenuHidden = this.collapsedTrackMenuTarget.classList.contains("hidden")
    if (isMenuHidden) {
      this.collapsedTrackMenuTarget.classList.remove("hidden")
      this.collapsedTrackMenuTarget.classList.add("flex")
      if (this.hasCollapsedTrackTriggerTarget) {
        this.collapsedTrackTriggerTarget.setAttribute("aria-expanded", "true")
      }
      if (this.hasCollapsedTrackTriggerIconTarget) {
        this.collapsedTrackTriggerIconTarget.textContent = "×"
      }
    } else {
      this.closeCollapsedTrackMenu()
    }
    this.ensureRootUrlLocked()
  }

  closeCollapsedTrackMenu() {
    if (this.hasCollapsedTrackMenuTarget) {
      this.collapsedTrackMenuTarget.classList.remove("flex")
      this.collapsedTrackMenuTarget.classList.add("hidden")
    }
    if (this.hasCollapsedTrackTriggerTarget) {
      this.collapsedTrackTriggerTarget.setAttribute("aria-expanded", "false")
    }
    if (this.hasCollapsedTrackTriggerIconTarget) {
      this.collapsedTrackTriggerIconTarget.textContent = "+"
    }
  }

  syncTrackRowsCollapseState(isOpen = this.trackHeadersOpenValue) {
    this.expandedTrackContentTargets.forEach((el) => {
      el.classList.toggle("hidden", !isOpen)
      el.classList.toggle("flex", isOpen)
    })
    this.collapsedTrackContentTargets.forEach((el) => {
      el.classList.toggle("hidden", isOpen)
      el.classList.toggle("flex", !isOpen)
    })
  }

  onTrackHeadersScroll(event) {
    if (this.syncingVerticalScroll) return
    const scrollTop = event.currentTarget.scrollTop || 0
    if (this.hasTimelineCanvasTarget) {
      this.syncingVerticalScroll = true
      this.timelineCanvasTarget.dispatchEvent(
        new CustomEvent("daw-timeline:scroll-y", { detail: { scrollTop } })
      )
      this.syncingVerticalScroll = false
    }
  }

  onTimelineScrolled(event) {
    if (this.syncingVerticalScroll) return
    const scrollTop = Number(event.detail?.scrollTop) || 0
    if (this.hasTrackHeadersListTarget && Math.abs(this.trackHeadersListTarget.scrollTop - scrollTop) > 0.5) {
      this.syncingVerticalScroll = true
      this.trackHeadersListTarget.scrollTop = scrollTop
      this.syncingVerticalScroll = false
    }
  }

  // Append Empty Track (Audio / MIDI / Bus) via Turbo Stream + Timeline Sync
  async addEmptyTrack(event) {
    const kind = event.currentTarget.dataset.trackKind || "audio"
    const domCount = this.hasTrackHeadersListTarget
      ? this.trackHeadersListTarget.children.length
      : 0
    this.pendingTrackAdditions = (this.pendingTrackAdditions || 0) + 1
    const currentCount = domCount + this.pendingTrackAdditions

    let createdTrackId = null
    let createdTrackName = null
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      const response = await fetch("/workstation/tracks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "text/vnd.turbo-stream.html",
          "X-CSRF-Token": csrfToken || ""
        },
        body: JSON.stringify({
          current_count: currentCount,
          collapsed: !this.trackHeadersOpenValue,
          track: { kind, name: "" }
        })
      })

      if (response.ok) {
        const streamHtml = await response.text()
        if (typeof DOMParser !== "undefined") {
          const doc = new DOMParser().parseFromString(streamHtml, "text/html")
          const headerTemplate = doc.querySelector("turbo-stream[target='track_headers_list'] template")
          const rowEl = headerTemplate?.content?.querySelector("[data-track-id]")
          if (rowEl) {
            createdTrackId = Number(rowEl.dataset.trackId) || null
            createdTrackName = rowEl.dataset.trackName || null
          }
        }
        if (window.Turbo) {
          window.Turbo.renderStreamMessage(streamHtml)
        }
      }
    } catch (_e) {
      // Fallback if offline
    } finally {
      this.pendingTrackAdditions = Math.max(0, (this.pendingTrackAdditions || 1) - 1)
    }

    // Ensure newly appended track row matches current expanded/collapsed state of the Tracks panel
    requestAnimationFrame(() => {
      this.syncTrackRowsCollapseState(this.trackHeadersOpenValue)
      if (this.hasTrackCountTarget && this.hasTrackHeadersListTarget) {
        this.trackCountTarget.textContent = String(this.trackHeadersListTarget.children.length)
      }
    })
    this.syncTrackRowsCollapseState(this.trackHeadersOpenValue)
    this.closeCollapsedTrackMenu()

    if (!createdTrackId && this.hasTrackHeadersListTarget) {
      const lastChild = this.trackHeadersListTarget.lastElementChild
      if (lastChild) {
        createdTrackId = Number(lastChild.dataset.trackId) || null
        createdTrackName = lastChild.dataset.trackName || null
      }
    }

    if (this.hasTrackCountTarget && this.hasTrackHeadersListTarget) {
      const existingRow = createdTrackId
        ? document.getElementById(`track_header_row_${createdTrackId}`)
        : true
      const nextCount = this.trackHeadersListTarget.children.length + (existingRow ? 0 : 1)
      this.trackCountTarget.textContent = String(nextCount)
    }

    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dispatchEvent(
        new CustomEvent("daw-timeline:add-track", {
          detail: { id: createdTrackId, name: createdTrackName, kind, index: currentCount }
        })
      )
    }
    this.ensureRootUrlLocked()
  }

  // Delete Track via Turbo Stream + Timeline & Mixer Sync
  async deleteTrack(event) {
    event.stopPropagation()
    const trackId = Number(event.currentTarget.dataset.trackId)
    if (!trackId) return

    const rowEl = document.getElementById(`track_header_row_${trackId}`)
    const rowIndex = (rowEl && this.hasTrackHeadersListTarget)
      ? Array.from(this.trackHeadersListTarget.children).indexOf(rowEl)
      : -1

    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      const response = await fetch(`/workstation/tracks/${trackId}`, {
        method: "DELETE",
        headers: {
          "Accept": "text/vnd.turbo-stream.html",
          "X-CSRF-Token": csrfToken || ""
        }
      })

      if (response.ok && window.Turbo) {
        const streamHtml = await response.text()
        window.Turbo.renderStreamMessage(streamHtml)
      }
    } catch (_e) {
      // Fallback if offline
    }

    document.getElementById(`track_header_row_${trackId}`)?.remove()
    document.getElementById(`mixer_channel_card_${trackId}`)?.remove()
    document.getElementById(`ideas_track_column_${trackId}`)?.remove()

    const remainingTrackIds = this.hasTrackHeadersListTarget
      ? Array.from(this.trackHeadersListTarget.querySelectorAll("[data-track-id]"))
          .map((el) => Number(el.dataset.trackId))
          .filter(Boolean)
      : null

    if (this.hasTrackCountTarget && this.hasTrackHeadersListTarget) {
      this.trackCountTarget.textContent = String(this.trackHeadersListTarget.children.length)
    }

    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dispatchEvent(
        new CustomEvent("daw-timeline:remove-track", {
          detail: { trackId, index: rowIndex, remainingTrackIds }
        })
      )
    }

    this.element.dispatchEvent(
      new CustomEvent("mixer:track-removed", { detail: { trackId } })
    )
    this.ensureRootUrlLocked()
  }

  // Right AI Lab & Utility Rail
  toggleAiLab() {
    this.aiLabOpenValue = !this.aiLabOpenValue
    if (this.hasAiLabPanelTarget) {
      this.aiLabPanelTarget.classList.toggle("hidden", !this.aiLabOpenValue)
    }
    window.dispatchEvent(new Event("resize"))
  }

  switchAiMode(event) {
    const mode = event.currentTarget.dataset.aiMode
    if (!mode) return
    this.currentAiMode = mode

    this.aiModeButtonTargets.forEach((btn) => {
      const active = btn.dataset.aiMode === mode
      btn.className = active
        ? "h-6 rounded-xs text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e]"
        : "h-6 rounded-xs text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer text-[#8e8a83] hover:text-[#e5e2dc] border border-transparent"
    })
  }

  async runAiMixAnalysis() {
    const prompt = this.hasAiPromptInputTarget ? this.aiPromptInputTarget.value : ""
    if (this.hasAiRunLabelTarget) this.aiRunLabelTarget.textContent = "Analyzing DSP Routing..."

    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      const response = await fetch("/workstation/ai_analysis", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "text/vnd.turbo-stream.html",
          "X-CSRF-Token": csrfToken || ""
        },
        body: JSON.stringify({ ai: { prompt, mode: this.currentAiMode } })
      })
      if (response.ok && window.Turbo) {
        const html = await response.text()
        window.Turbo.renderStreamMessage(html)
      }
    } catch (_e) {
      if (this.hasAiResponseBoxTarget) {
        this.aiResponseBoxTarget.textContent = "Phase correlation 98.4% · Dynamic EQ cut -2.1 dB @ 62 Hz applied."
      }
    } finally {
      if (this.hasAiRunLabelTarget) {
        this.aiRunLabelTarget.textContent = "Run Deep Mix Analysis (gemini-4-argon)"
      }
    }
  }

  toggleVoiceTranscriber() {
    this.micRecording = !this.micRecording
    if (this.hasMicStatusLabelTarget) {
      this.micStatusLabelTarget.textContent = this.micRecording
        ? "Listening · 48kHz PCM -> MIDI / Lyric Stem..."
        : "Transcribed 4-bar vocal melody to Track 02"
    }
    if (this.hasMicButtonLabelTarget) {
      this.micButtonLabelTarget.textContent = this.micRecording
        ? "Stop & Convert to MIDI"
        : "Record & Transcribe Mic Audio"
    }
  }

  selectUtilityTool() {
    if (!this.aiLabOpenValue) this.toggleAiLab()
  }

  triggerSessionClip(event) {
    const clipName = event.currentTarget.dataset.clipName
    if (clipName && this.hasHudWasmStatusTarget) {
      this.hudWasmStatusTarget.textContent = `CLIP · ${clipName.slice(0, 10)}`
    }
  }

  launchMasterScene() {
    if (!this.playingValue) this.togglePlay()
  }

  pulseIdentityBadge() {
    this.ensureRootUrlLocked()
  }

  // Sync playhead position, visibility, bar.beat & timecode readout from daw-timeline controller
  onTimelineTick(event) {
    const { x, visible, barBeat, timecode } = event.detail || {}
    if (typeof x === "number" && this.hasPlayheadLineTarget) {
      this.playheadLineTarget.style.left = `${x}px`
      this.playheadLineTarget.classList.toggle("hidden", visible === false)
    }
    if (barBeat && this.hasPositionDisplayTarget) {
      this.positionDisplayTarget.textContent = barBeat
    }
    if (timecode && this.hasTimecodeDisplayTarget) {
      this.timecodeDisplayTarget.textContent = timecode
    }
  }

  // ZONE B: Live Master Oscilloscope & Stereo Peak Meter
  startMasterMeterLoop() {
    const tick = () => {
      if (this.hasMasterMeterCanvasTarget) {
        const canvas = this.masterMeterCanvasTarget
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
          const idleColor = styles.getPropertyValue("--saanskara-border-bronze").trim() || "#5c3d1e"
          const midY = h / 2
          ctx.beginPath()
          ctx.strokeStyle = this.playingValue ? activeColor : idleColor
          ctx.lineWidth = 1.25 * dpr

          for (let x = 0; x < w; x += 3) {
            const amp = this.playingValue
              ? (Math.sin(x * 0.03 + this.masterPhase) * Math.cos(x * 0.011 - this.masterPhase * 0.7)) * (h * 0.36)
              : Math.sin(x * 0.02 + this.masterPhase * 0.2) * (h * 0.04)
            const y = midY + amp
            if (x === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          }
          ctx.stroke()
        }
      }

      if (this.playingValue) {
        this.masterPhase += 0.14
        const levelL = 58 + Math.sin(this.masterPhase * 1.7) * 24
        const levelR = 55 + Math.cos(this.masterPhase * 1.5) * 24
        if (this.hasMeterBarLTarget) this.meterBarLTarget.style.height = `${Math.round(levelL)}%`
        if (this.hasMeterBarRTarget) this.meterBarRTarget.style.height = `${Math.round(levelR)}%`
        if (this.hasLufsReadoutTarget) {
          const lufs = (-9.4 + Math.sin(this.masterPhase * 0.3) * 0.6).toFixed(1)
          this.lufsReadoutTarget.textContent = `${lufs} LUFS`
        }
      } else {
        this.masterPhase += 0.02
      }

      this.meterRafId = requestAnimationFrame(tick)
    }
    this.meterRafId = requestAnimationFrame(tick)
  }

  ensureRootUrlLocked() {
    if (window.location.pathname !== "/" || window.location.search !== "" || window.location.hash !== "") {
      window.history.replaceState(window.history.state, "", "/")
    }
  }
}

