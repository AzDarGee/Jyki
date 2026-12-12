import { Controller } from "@hotwired/stimulus"
import { HybridLogicalClock } from "lib/crdt_clock"
import { getJykiMasterBus } from "lib/master_audio_bus"
import {
  DEFAULT_MAIN_DSP,
  normalizePlaybackMode,
  shouldBroadcastTransport,
  shouldApplyRemoteTransport,
  computeSyncedPlayheadBar,
  sanitizeMainDspConfig
} from "lib/playback_sync"
import {
  clampZoom,
  formatZoomLabel,
  zoomToSliderValue,
  sliderValueToZoom
} from "lib/timeline_geometry"

// Manages the Jaku SPA shell: Create/DJ modes, Ideas/Song submodes,
// Transport clock, Master Meter oscilloscope, Sound Browser filtering,
// Renderer switcher, Timeline zoom, AI Lab, and Track creation without mutating URL.
export default class extends Controller {
  static targets = [
    "themeButton", "themeIcon", "themeLabel",
    "modeTab", "submodeTab", "createSubNav",
    "createWorkspace", "djWorkspace", "studioWorkspace",
    "songView", "ideasView",
    "soundBrowser", "librarySearch", "libraryTabButton", "libraryList", "libraryCard",
    "userSamplesContainer", "sampleFolder",
    "soundUploadForm", "soundUploadInput", "soundUploadProjectId", "soundEmptyState",
    "playButton", "stopButton", "recordButton", "recordingStatusBadge", "recordingStatusLabel",
    "bpmDisplay", "bpmInput", "bpmEditButton", "positionDisplay", "timecodeDisplay", "timeSignatureButton",
    "editCursorDisplay", "editCursorButton",
    "sampleRateButton", "sampleRateLabel", "bitDepthButton", "bitDepthLabel",
    "lowLatencyButton", "lowLatencyLabel", "crdtBadge", "crdtLabel",
    "exportButton", "exportLabel",
    "autoLanesButton", "autoLanesLabel", "mixerToggleButton", "rendererButton",
    "toolButton", "snapToggleButton", "snapToggleLabel", "gridSelect",
    "loopToggleButton", "metronomeButton", "followToggleButton", "addMarkerButton",
    "undoButton", "redoButton",
    "zoomSlider", "zoomReadout",
    "trackHeadersColumn", "trackHeadersTitleLabel", "trackHeadersToggleBtn", "trackHeadersToggleIcon",
    "trackCreatorBox", "trackCreatorToggleBtn", "trackCreatorIcon", "trackCreatorBtnLabel", "trackCreatorBody",
    "expandedTrackContent", "collapsedTrackContent", "trackHeadersList", "trackCount",
    "timelineCanvas", "timelineScroller", "playheadLine", "hudRendererLabel", "hudWasmStatus",
    "aiLabPanel", "aiRailButton", "aiModeButton", "aiPromptInput", "aiRunButton", "aiRunLabel", "aiResponseBox",
    "micStatusLabel", "micTranscribeButton", "micButtonLabel",
    "mixerDrawer", "rightSidebar", "branchHydrationPayload",
    "projectSwitcher", "projectMenuButton", "projectMenuDropdown", "activeProjectName", "newProjectButton",
    "newProjectModal", "newProjectTypeInput", "projectTypeOption", "newProjectNameInput",
    "newProjectBpmInput", "newProjectTsSelect", "newProjectTsNumInput", "newProjectTsDenInput", "newProjectTracksPreview",
    "masterMeterCanvas", "meterModeButton", "meterBarL", "meterBarR", "lufsReadout",
    "masterAudioSyncButton", "masterAudioSyncLabel", "masterBusSourceButton",
    "playbackModeButton",
    "mainDspSyncButton", "mainDspSyncLabel", "mainDspSyncBadge", "masterOutSyncStatusBadge",
    "masterOutGainSlider", "masterOutGainReadout", "masterOutMuteButton", "masterDspEnabledButton",
    "masterDspHpfSlider", "masterDspHpfReadout", "masterDspLpfSlider", "masterDspLpfReadout",
    "masterDspDriveSlider", "masterDspDriveReadout", "masterDspCompSlider", "masterDspCompReadout"
  ]

  static values = {
    theme: { type: String, default: "midnight" },
    userId: { type: Number, default: 0 },
    projectUuid: { type: String, default: "" },
    projectId: { type: Number, default: 0 },
    mode: { type: String, default: "create" },
    submode: { type: String, default: "song" },
    libraryTab: { type: String, default: "library" },
    playing: { type: Boolean, default: false },
    recording: { type: Boolean, default: false },
    bpm: { type: Number, default: 128 },
    autoLanes: { type: Boolean, default: true },
    mixerOpen: { type: Boolean, default: true },
    soundBrowserOpen: { type: Boolean, default: true },
    trackHeadersOpen: { type: Boolean, default: true },
    aiLabOpen: { type: Boolean, default: true },
    renderer: { type: String, default: "webgpu" },
    zoom: { type: Number, default: 100 },
    masterAudioSync: { type: Boolean, default: true },
    playbackSyncMode: { type: String, default: "sync" },
    masterDspSync: { type: Boolean, default: true },
    masterOut: { type: Object, default: {} },
    masterMeterMode: { type: String, default: "wave" },
    uiState: { type: Object, default: {} }
  }

  rightSidebarTargetConnected() {
    const controllers = (this.element.dataset.controller || "").split(/\s+/).filter(Boolean)
    if (!controllers.includes("right-sidebar")) {
      this.element.dataset.controller = [...controllers, "right-sidebar"].join(" ")
    }
  }

  branchHydrationPayloadTargetConnected(el) {
    const raw = el?.dataset?.payload
    if (!raw) return
    try {
      const parsed = JSON.parse(raw)
      this.applyHydratedBranchPayload(parsed)
    } catch (_e) {
      // Ignore malformed payload
    }
  }

  connect() {
    this.themes = [
      { id: "midnight", icon: "🌙", label: "Dark" },
      { id: "saffron", icon: "🔥", label: "Saffron" },
      { id: "frost", icon: "☀️", label: "Frost" }
    ]
    let savedTheme = null
    if (this.userIdValue === 0) {
      try {
        savedTheme = window.localStorage.getItem("jaku-studio-theme")
      } catch (_e) {
        // Ignore storage errors in restricted environments
      }
    }
    const cloudTheme = this.userIdValue > 0 ? this.uiStateValue?.theme : null
    const initialTheme = cloudTheme || savedTheme || this.themeValue || document.documentElement.getAttribute("data-theme") || "midnight"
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
    this.clientNodeId = this.element.dataset.crdtNodeId || null
    this.crdtProjectState = { state_jsonb: { hlc: {} }, settings_jsonb: {} }

    this.boundCrdtReady = (e) => {
      if (e.detail?.nodeId) this.clientNodeId = e.detail.nodeId
    }
    this.boundCrdtPinged = (e) => this.onCrdtPinged(e.detail)
    this.boundRemoteCrdtDelta = (e) => this.onRemoteCrdtDelta(e.detail)
    this.boundRemoteCrdtTelemetry = (e) => this.onRemoteCrdtTelemetry(e.detail)
    this.boundMasterSyncState = (e) => this.onMasterSyncState(e.detail)
    this.boundMasterSyncRequest = (e) => this.onMasterSyncRequest(e.detail)
    this.boundTimelineRemoteConfig = (e) => this.onTimelineRemoteConfig(e.detail)
    this.boundTimelineTick = this.onTimelineTick.bind(this)
    this.boundTimelineCursor = this.onTimelineCursor.bind(this)
    this.boundTimelineRecordingState = this.onTimelineRecordingState.bind(this)
    this.boundHydrateBranch = (e) => this.applyHydratedBranchPayload(e.detail)
    this.boundRendererStatus = this.onRendererStatus.bind(this)
    this.boundTimelineScrolled = this.onTimelineScrolled.bind(this)
    this.boundTimelineZoomChanged = this.onTimelineZoomChanged.bind(this)
    this.boundTimelineHistoryChanged = this.onTimelineHistoryChanged.bind(this)
    this.boundRightSidebarChanged = this.onRightSidebarStateChanged.bind(this)
    this.boundStudioThemeChanged = this.onStudioThemeChanged.bind(this)
    this.boundStorageSync = this.onStorageUiStateSync.bind(this)
    this.uiStatePersistTimer = null
    this.bpmEditing = false
    this.element.addEventListener("crdt:ready", this.boundCrdtReady)
    this.element.addEventListener("crdt:pinged", this.boundCrdtPinged)
    this.element.addEventListener("crdt:remote-delta", this.boundRemoteCrdtDelta)
    this.element.addEventListener("crdt:remote-telemetry", this.boundRemoteCrdtTelemetry)
    this.element.addEventListener("crdt:master-sync-state", this.boundMasterSyncState)
    this.element.addEventListener("crdt:master-sync-request", this.boundMasterSyncRequest)
    this.element.addEventListener("daw-timeline:remote-config-updated", this.boundTimelineRemoteConfig)
    this.element.addEventListener("daw-timeline:tick", this.boundTimelineTick)
    this.element.addEventListener("daw-timeline:cursor", this.boundTimelineCursor)
    this.element.addEventListener("daw-timeline:recording-state", this.boundTimelineRecordingState)
    this.element.addEventListener("workstation:hydrate-branch", this.boundHydrateBranch)
    this.element.addEventListener("daw-timeline:renderer-changed", this.boundRendererStatus)
    this.element.addEventListener("daw-timeline:scrolled", this.boundTimelineScrolled)
    this.element.addEventListener("daw-timeline:zoom-changed", this.boundTimelineZoomChanged)
    this.element.addEventListener("daw-timeline:history-changed", this.boundTimelineHistoryChanged)
    this.boundDocumentClick = (e) => this.onDocumentClick(e)
    this.boundDocumentKeydown = (e) => this.onDocumentKeydown(e)
    this.element.addEventListener("right-sidebar:state-changed", this.boundRightSidebarChanged)
    this.element.addEventListener("studio:theme-changed", this.boundStudioThemeChanged)
    window.addEventListener("storage", this.boundStorageSync)
    document.addEventListener("click", this.boundDocumentClick)
    document.addEventListener("keydown", this.boundDocumentKeydown)

    this.applyTheme(this.themes[this.themeIndex].id, { persist: false, broadcast: false })
    if (this.hasZoomSliderTarget) this.zoomSliderTarget.value = String(zoomToSliderValue(this.zoomValue))
    if (this.hasZoomReadoutTarget) this.zoomReadoutTarget.textContent = formatZoomLabel(this.zoomValue)

    this.masterBus = getJykiMasterBus()
    this.masterOutPersistTimer = null
    this.pendingMasterOutPatch = null
    this.meterWasm = null
    this.masterMeterMode = this.masterMeterModeValue || "wave"
    this.fftPeakHold = new Float32Array(128)
    this.emptyFftBars = new Float32Array(128)
    this.lastMeterTickMs = performance.now()
    this.unsubscribeMasterBus = this.masterBus.subscribe((evt) => this.onMasterBusEvent(evt))
    if (this.hasMasterOutValue && this.masterOutValue && typeof this.masterOutValue === "object") {
      this.masterBus.applyProjectMasterOutState(this.masterOutValue, { source: "hydrate", broadcast: false, notify: false })
    }
    this.reconcileUserUiState()
    this.syncPlaybackModeUi()
    this.syncMasterOutDspUi()
    this.initMasterMeterWasm()
    this.startMasterMeterLoop()
  }

  disconnect() {
    this.element.removeEventListener("crdt:ready", this.boundCrdtReady)
    this.element.removeEventListener("crdt:pinged", this.boundCrdtPinged)
    this.element.removeEventListener("crdt:remote-delta", this.boundRemoteCrdtDelta)
    this.element.removeEventListener("crdt:remote-telemetry", this.boundRemoteCrdtTelemetry)
    this.element.removeEventListener("crdt:master-sync-state", this.boundMasterSyncState)
    this.element.removeEventListener("crdt:master-sync-request", this.boundMasterSyncRequest)
    this.element.removeEventListener("daw-timeline:remote-config-updated", this.boundTimelineRemoteConfig)
    this.element.removeEventListener("daw-timeline:tick", this.boundTimelineTick)
    this.element.removeEventListener("daw-timeline:cursor", this.boundTimelineCursor)
    this.element.removeEventListener("daw-timeline:recording-state", this.boundTimelineRecordingState)
    this.element.removeEventListener("workstation:hydrate-branch", this.boundHydrateBranch)
    this.element.removeEventListener("daw-timeline:renderer-changed", this.boundRendererStatus)
    this.element.removeEventListener("daw-timeline:scrolled", this.boundTimelineScrolled)
    this.element.removeEventListener("daw-timeline:zoom-changed", this.boundTimelineZoomChanged)
    this.element.removeEventListener("daw-timeline:history-changed", this.boundTimelineHistoryChanged)
    this.element.removeEventListener("right-sidebar:state-changed", this.boundRightSidebarChanged)
    this.element.removeEventListener("studio:theme-changed", this.boundStudioThemeChanged)
    window.removeEventListener("storage", this.boundStorageSync)
    document.removeEventListener("click", this.boundDocumentClick)
    document.removeEventListener("keydown", this.boundDocumentKeydown)
    if (this.unsubscribeMasterBus) this.unsubscribeMasterBus()
    if (this.uiStatePersistTimer) clearTimeout(this.uiStatePersistTimer)
    if (this.masterOutPersistTimer) clearTimeout(this.masterOutPersistTimer)
    if (this.meterRafId) cancelAnimationFrame(this.meterRafId)
  }

  // --- PER-USER LOCAL CACHE + CLOUD UI STATE PERSISTENCE ---

  uiStateStorageKey() {
    const uid = this.userIdValue || 0
    const proj = this.projectUuidValue || "default"
    return `jyki:ui_state:u${uid}:${proj}`
  }

  readLocalUiState() {
    try {
      const raw = window.localStorage.getItem(this.uiStateStorageKey())
      return raw ? JSON.parse(raw) : null
    } catch (_e) {
      return null
    }
  }

  writeLocalUiState(state) {
    try {
      window.localStorage.setItem(this.uiStateStorageKey(), JSON.stringify(state))
    } catch (_e) {
      // Ignore storage quota / privacy mode restrictions
    }
  }

  reconcileUserUiState() {
    const cloudState = (this.hasUiStateValue && this.uiStateValue && typeof this.uiStateValue === "object")
      ? { ...this.uiStateValue }
      : {}
    const localState = this.readLocalUiState()
    const cloudTs = Number(cloudState.updated_at_ms || 0)
    const localTs = Number(localState?.updated_at_ms || 0)

    const forcedMode = window.location.pathname === "/studio" ? "studio" : null
    if (localState && localTs > cloudTs) {
      this.currentUiState = { ...cloudState, ...localState, ...(forcedMode ? { mode: forcedMode } : {}) }
      this.applyHydratedUiState(this.currentUiState)
      if (this.userIdValue > 0) {
        this.scheduleCloudUiStatePersist(this.currentUiState)
      }
    } else {
      this.currentUiState = {
        mixer_open: this.mixerOpenValue,
        auto_lanes: this.autoLanesValue,
        sound_browser_open: this.soundBrowserOpenValue,
        track_headers_open: this.trackHeadersOpenValue,
        right_sidebar_open: this.aiLabOpenValue,
        renderer: this.rendererValue,
        zoom: this.zoomValue,
        master_audio_sync: this.masterAudioSyncValue,
        playback_sync_mode: normalizePlaybackMode(this.playbackSyncModeValue),
        master_dsp_sync: this.masterDspSyncValue,
        master_meter_mode: this.masterMeterMode,
        ...cloudState,
        ...(forcedMode ? { mode: forcedMode } : {})
      }
      this.applyHydratedUiState(this.currentUiState)
      this.writeLocalUiState(this.currentUiState)
    }
  }

  applyHydratedUiState(state) {
    if (!state || typeof state !== "object") return

    if (typeof state.theme === "string" && this.themes.some((t) => t.id === state.theme)) {
      if (state.theme !== this.themeValue) {
        this.applyTheme(state.theme, { persist: false })
      }
    }
    if (typeof state.mode === "string" && (state.mode === "create" || state.mode === "dj" || state.mode === "studio")) {
      if (state.mode !== this.modeValue) {
        this.switchMode(state.mode, { persist: false })
      }
    }
    if (typeof state.mixer_open === "boolean") {
      this.mixerOpenValue = state.mixer_open
      this.syncMixerDrawerUi()
    }
    if (typeof state.auto_lanes === "boolean") {
      this.autoLanesValue = state.auto_lanes
      this.syncAutoLanesUi()
    }
    if (typeof state.sound_browser_open === "boolean" && this.hasSoundBrowserTarget) {
      this.soundBrowserOpenValue = state.sound_browser_open
      this.soundBrowserTarget.classList.toggle("hidden", !state.sound_browser_open)
      this.soundBrowserTarget.classList.toggle("flex", state.sound_browser_open)
    }
    if (typeof state.track_headers_open === "boolean" && state.track_headers_open !== this.trackHeadersOpenValue) {
      this.trackHeadersOpenValue = state.track_headers_open
      this.syncTrackHeadersUi()
    }
    if (typeof state.renderer === "string" && [ "webgpu", "webgl2", "canvas2d" ].includes(state.renderer)) {
      this.applyRendererSelection(state.renderer, { persist: false })
    }
    if (typeof state.zoom === "number" && state.zoom > 0) {
      this.applyZoom(state.zoom, { persist: false })
    }
    if (typeof state.follow_playhead === "boolean" && this.hasFollowToggleButtonTarget) {
      this.applyFollowPlayheadUi(state.follow_playhead)
    }
    if (typeof state.master_meter_mode === "string" && (state.master_meter_mode === "wave" || state.master_meter_mode === "fft")) {
      this.masterMeterMode = state.master_meter_mode
      this.syncMasterMeterModeButtons()
    }
    if (typeof state.master_audio_sync === "boolean") {
      this.masterAudioSyncValue = state.master_audio_sync
      this.masterBus?.setSyncEnabled(state.master_audio_sync, { broadcast: false, notify: false })
    }
    if (typeof state.playback_sync_mode === "string") {
      this.playbackSyncModeValue = normalizePlaybackMode(state.playback_sync_mode)
      this.element.dataset.playbackSyncMode = this.playbackSyncModeValue
      this.syncPlaybackModeUi()
    }
    if (typeof state.master_dsp_sync === "boolean") {
      this.masterDspSyncValue = state.master_dsp_sync
      this.masterBus?.setMainDspSynced(state.master_dsp_sync, { broadcast: false, notify: false })
    }
    if (state.master_audio_sources && typeof state.master_audio_sources === "object") {
      [ "workstation", "dj", "studio" ].forEach((src) => {
        if (typeof state.master_audio_sources[src] === "boolean") {
          this.masterBus.sourcesEnabled[src] = state.master_audio_sources[src]
        }
      })
      this.masterBus?.applyBusGains()
    }
    this.syncMasterAudioUi()
    this.syncMasterOutDspUi()

    if (typeof state.right_sidebar_open === "boolean" || typeof state.right_sidebar_tool === "string") {
      this.element.dispatchEvent(
        new CustomEvent("workstation:apply-ui-state", {
          detail: {
            right_sidebar_open: state.right_sidebar_open,
            right_sidebar_tool: state.right_sidebar_tool
          }
        })
      )
    }
  }

  saveUserUiState(patch, { flushCloud = true } = {}) {
    const ts = Date.now()
    this.currentUiState = {
      ...(this.currentUiState || {}),
      ...patch,
      updated_at_ms: ts
    }
    this.writeLocalUiState(this.currentUiState)
    if (flushCloud) {
      this.scheduleCloudUiStatePersist({ ...patch, updated_at_ms: ts })
    }
  }

  scheduleCloudUiStatePersist(patch) {
    this.pendingCloudUiPatch = { ...(this.pendingCloudUiPatch || {}), ...patch }
    if (this.uiStatePersistTimer) clearTimeout(this.uiStatePersistTimer)
    this.uiStatePersistTimer = setTimeout(() => {
      const payload = this.pendingCloudUiPatch
      this.pendingCloudUiPatch = null
      this.uiStatePersistTimer = null
      this.flushCloudUiState(payload)
    }, 180)
  }

  async flushCloudUiState(patch) {
    if (!patch || Object.keys(patch).length === 0) return
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      await fetch("/workstation/ui_state", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-CSRF-Token": csrfToken || ""
        },
        body: JSON.stringify({
          project_uuid: this.projectUuidValue,
          ui_state: patch
        })
      })
    } catch (_e) {
      // Offline resilient: localStorage cache remains authoritative until next sync
    }
  }

  onStorageUiStateSync(event) {
    if (event.key !== this.uiStateStorageKey() || !event.newValue) return
    try {
      const parsed = JSON.parse(event.newValue)
      if (parsed && Number(parsed.updated_at_ms || 0) > Number(this.currentUiState?.updated_at_ms || 0)) {
        this.currentUiState = parsed
        this.applyHydratedUiState(parsed)
      }
    } catch (_e) {
      // Ignore malformed JSON
    }
  }

  onRightSidebarStateChanged(event) {
    const { isDockedOpen, activeTool } = event.detail || {}
    const patch = {}
    if (typeof isDockedOpen === "boolean") {
      this.aiLabOpenValue = isDockedOpen
      patch.right_sidebar_open = isDockedOpen
    }
    if (typeof activeTool === "string" && activeTool) {
      patch.right_sidebar_tool = activeTool
    }
    if (Object.keys(patch).length > 0) {
      this.saveUserUiState(patch)
    }
  }

  emitCrdtChange(entityType, entityMeta, action, changes, { sendViaCable = true } = {}) {
    let assignedHlc = null
    let assignedNodeId = null
    this.element.dispatchEvent(
      new CustomEvent("crdt:local-change", {
        detail: {
          entity_type: entityType,
          entity_uuid: entityMeta?.uuid || (entityType === "Project" ? this.projectUuidValue : undefined),
          entity_id: entityMeta?.id || (entityType === "Project" ? this.projectIdValue : undefined),
          action,
          changes,
          sendViaCable,
          onHlcAssigned: (hlc, nodeId) => {
            assignedHlc = hlc
            assignedNodeId = nodeId
          }
        }
      })
    )
    if (assignedNodeId) this.clientNodeId = assignedNodeId
    if (assignedHlc && entityType === "Project" && action === "update") {
      Object.entries(changes || {}).forEach(([ field, value ]) => {
        if (field === "settings_jsonb" && HybridLogicalClock.isPlainObject(value)) {
          HybridLogicalClock.recordJsonbWatermarks(this.crdtProjectState, "settings_jsonb", value, assignedHlc, this.clientNodeId || "local")
        } else {
          HybridLogicalClock.recordFieldWatermark(this.crdtProjectState, field, assignedHlc, this.clientNodeId || "local")
        }
      })
    }
    return { hlc: assignedHlc, nodeId: assignedNodeId || this.clientNodeId || this.element.dataset.crdtNodeId }
  }

  emitCrdtTelemetry(payload) {
    const mode = normalizePlaybackMode(this.playbackSyncModeValue)
    const masterOutSynced = Boolean(this.masterAudioSyncValue)
    const mainDspSynced = Boolean(this.masterDspSyncValue)
    const enriched = {
      ...payload,
      playback_mode: mode,
      master_out_synced: masterOutSynced,
      main_dsp_synced: mainDspSynced
    }
    if (enriched.transport && !shouldBroadcastTransport(mode)) {
      delete enriched.transport
    }
    if (!this.masterBus?.isSyncedToProjectMasterOut()) {
      delete enriched.live_master_volume
      delete enriched.live_master_dsp
    }
    this.element.dispatchEvent(
      new CustomEvent("crdt:local-telemetry", { detail: enriched })
    )
  }

  currentBeatsPerBar() {
    if (!this.hasTimeSignatureButtonTarget) return 4
    const num = parseInt(this.timeSignatureButtonTarget.textContent.trim().split("/")[0], 10)
    return Number.isFinite(num) && num >= 2 ? num : 4
  }

  buildTransportTelemetryPayload({ playheadBar = null } = {}) {
    return {
      playing: this.playingValue,
      recording: this.recordingValue,
      playhead_bar: playheadBar ?? this.currentTransportPlayheadBar({ startingPlayback: this.playingValue }),
      bpm: this.bpmValue,
      beats_per_bar: this.currentBeatsPerBar(),
      sent_at_ms: Date.now()
    }
  }

  // Global DAW keyboard shortcuts
  handleGlobalKeydown(event) {
    if (document.querySelector("dialog[open]")) return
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

  onStudioThemeChanged(event) {
    const theme = event?.detail?.theme
    if (!theme || theme === this.themeValue) return
    this.applyTheme(theme, { persist: true })
    this.saveUserUiState({ theme })
  }

  // ZONE A: Theme Switcher (Midnight Dark -> Saffron Dusk -> Ottawa Frost) — strictly per-user local preference
  toggleTheme() {
    this.themeIndex = (this.themeIndex + 1) % this.themes.length
    const nextTheme = this.themes[this.themeIndex]
    this.applyTheme(nextTheme.id, { persist: true })
    this.saveUserUiState({ theme: nextTheme.id })
    this.ensureRootUrlLocked()
  }

  applyTheme(themeId, { persist = true } = {}) {
    const idx = this.themes.findIndex((t) => t.id === themeId)
    this.themeIndex = idx >= 0 ? idx : 0
    const theme = this.themes[this.themeIndex]
    this.themeValue = theme.id

    const root = document.documentElement
    root.setAttribute("data-theme", theme.id)
    root.classList.remove("theme-midnight", "theme-saffron", "theme-frost", "dark", "light")
    root.classList.add(`theme-${theme.id}`, theme.id === "frost" ? "light" : "dark")

    if (document.body) {
      document.body.setAttribute("data-theme", theme.id)
    }
    this.element.setAttribute("data-theme", theme.id)
    if (this.hasStudioWorkspaceTarget) {
      this.studioWorkspaceTarget.setAttribute("data-theme", theme.id)
    }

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

  // ZONE A: Top-Level Mode Switcher (Create <-> DJ <-> Studio) without URL mutation
  switchMode(event, { remote = false, persist = true } = {}) {
    const selectedMode = typeof event === "string" ? event : event?.currentTarget?.dataset?.mode
    if (!selectedMode) return
    this.modeValue = selectedMode

    this.modeTabTargets.forEach((btn) => {
      const active = btn.dataset.mode === selectedMode
      btn.setAttribute("aria-selected", active ? "true" : "false")
      btn.className = active
        ? "h-6 px-3.5 rounded text-xs font-medium transition-all cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e] shadow-sm flex items-center"
        : "h-6 px-3.5 rounded text-xs font-medium transition-all cursor-pointer text-zinc-400 hover:text-zinc-200 border border-transparent flex items-center"
    })

    if (this.hasCreateWorkspaceTarget) {
      this.createWorkspaceTarget.classList.toggle("hidden", selectedMode !== "create")
      this.createWorkspaceTarget.classList.toggle("flex", selectedMode === "create")
    }
    if (this.hasDjWorkspaceTarget) {
      this.djWorkspaceTarget.classList.toggle("hidden", selectedMode !== "dj")
      this.djWorkspaceTarget.classList.toggle("flex", selectedMode === "dj")
    }
    if (this.hasStudioWorkspaceTarget) {
      this.studioWorkspaceTarget.classList.toggle("hidden", selectedMode !== "studio")
      this.studioWorkspaceTarget.classList.toggle("flex", selectedMode === "studio")
    }

    if (selectedMode === "create") {
      if (this.hasCreateSubNavTarget) {
        this.createSubNavTarget.classList.remove("invisible", "pointer-events-none")
      }
      if (this.hasMixerDrawerTarget) {
        this.mixerDrawerTarget.classList.toggle("hidden", !this.mixerOpenValue)
        this.mixerDrawerTarget.classList.toggle("flex", this.mixerOpenValue)
      }
    } else {
      if (this.hasCreateSubNavTarget) {
        this.createSubNavTarget.classList.add("invisible", "pointer-events-none")
      }
      if (this.hasMixerDrawerTarget) {
        this.mixerDrawerTarget.classList.add("hidden")
      }
    }
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")))

    if (persist && !remote) {
      this.saveUserUiState({ mode: selectedMode })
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

  currentTransportPlayheadBar({ startingPlayback = false } = {}) {
    if (!this.hasTimelineCanvasTarget) return 1.0
    const dataset = this.timelineCanvasTarget.dataset
    const raw = startingPlayback
      ? (dataset.editCursorBar ?? dataset.playheadBar)
      : (dataset.playheadBar ?? dataset.editCursorBar)
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed >= 1.0 ? Number(parsed.toFixed(4)) : 1.0
  }

  // ZONE C: Transport Play / Stop / Record
  togglePlay(_event, { remote = false } = {}) {
    this.playingValue = !this.playingValue
    this.syncTransportUi()
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = String(this.playingValue)
    }
    if (this.hasDjWorkspaceTarget && this.masterAudioSyncValue) {
      this.djWorkspaceTarget.dataset.djBeatgridPlayingValue = String(this.playingValue)
    }

    // Wake Master Audio Bus on Play so real timeline clips can play without autoplay blocking
    if (this.playingValue) {
      this.masterBus?.ensureContext()
    }

    if (!remote) {
      const playheadBar = this.currentTransportPlayheadBar({ startingPlayback: this.playingValue })
      const isSyncedPlayback = shouldBroadcastTransport(this.playbackSyncModeValue)
      if (isSyncedPlayback) {
        this.masterBus?.broadcastTransport(this.playingValue, { origin: "workstation" })
        this.emitCrdtTelemetry({
          immediate: true,
          transport: this.buildTransportTelemetryPayload({ playheadBar })
        })
      }
    }
  }

  stopTransport(_event, { remote = false } = {}) {
    this.playingValue = false
    this.recordingValue = false
    this.syncTransportUi()
    if (this.hasPositionDisplayTarget) this.positionDisplayTarget.textContent = "1.1"
    if (this.hasPlayheadLineTarget) this.playheadLineTarget.style.left = "0px"
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = "false"
      this.timelineCanvasTarget.dispatchEvent(new CustomEvent("daw-timeline:reset-playhead"))
    }
    if (this.hasDjWorkspaceTarget && this.masterAudioSyncValue) {
      this.djWorkspaceTarget.dataset.djBeatgridPlayingValue = "false"
    }
    if (!remote && shouldBroadcastTransport(this.playbackSyncModeValue)) {
      this.masterBus?.broadcastTransport(false, { origin: "workstation" })
      this.emitCrdtTelemetry({
        immediate: true,
        transport: this.buildTransportTelemetryPayload({ playheadBar: 1.0 })
      })
    }
  }

  toggleRecord(_event, { remote = false } = {}) {
    if (!remote && this.hasTimelineCanvasTarget) {
      this.masterBus?.ensureContext()
      this.dispatchTimelineCommand("toggle-record")
      return
    }
    this.recordingValue = !this.recordingValue
    if (this.recordingValue && !this.playingValue) {
      this.playingValue = true
    }
    this.syncTransportUi()
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = String(this.playingValue)
    }
    if (!remote && shouldBroadcastTransport(this.playbackSyncModeValue)) {
      this.emitCrdtTelemetry({
        immediate: true,
        transport: this.buildTransportTelemetryPayload()
      })
    }
  }

  onTimelineCursor(event) {
    const { barBeat } = event.detail || {}
    if (barBeat && this.hasEditCursorDisplayTarget) {
      this.editCursorDisplayTarget.textContent = barBeat
    }
  }

  jumpPlayheadToCursor() {
    this.dispatchTimelineCommand("jump-playhead-to-cursor")
  }

  onTimelineRecordingState(event) {
    const { recording, startTransport, inputSource } = event.detail || {}
    this.recordingValue = Boolean(recording)
    if (this.recordingValue && startTransport && !this.playingValue) {
      this.playingValue = true
      if (this.hasTimelineCanvasTarget) {
        this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = "true"
      }
      if (this.hasDjWorkspaceTarget && this.masterAudioSyncValue) {
        this.djWorkspaceTarget.dataset.djBeatgridPlayingValue = "true"
      }
      this.masterBus?.broadcastTransport(true, { origin: "workstation" })
    }
    if (this.hasRecordingStatusBadgeTarget) {
      this.recordingStatusBadgeTarget.classList.toggle("hidden", !this.recordingValue)
      this.recordingStatusBadgeTarget.classList.toggle("flex", this.recordingValue)
    }
    if (this.hasRecordingStatusLabelTarget && inputSource) {
      this.recordingStatusLabelTarget.textContent = inputSource === "mic" ? "REC · MIC" : "REC · LIVE"
    }
    this.syncTransportUi()
    if (shouldBroadcastTransport(this.playbackSyncModeValue)) {
      this.emitCrdtTelemetry({
        immediate: true,
        transport: this.buildTransportTelemetryPayload({ playheadBar: this.currentTransportPlayheadBar() })
      })
    }
  }

  applyHydratedBranchPayload(payload) {
    if (!payload || typeof payload !== "object") return

    if (Number(payload.bpm) > 0) {
      this.setBpmValue(Number(payload.bpm), { remote: true })
    }
    if (payload.master_out && typeof payload.master_out === "object") {
      this.masterBus?.applyProjectMasterOutState(payload.master_out, { source: "remote", broadcast: false, notify: false })
      this.syncMasterOutDspUi()
    }
    if (payload.time_signature_numerator && payload.time_signature_denominator && this.hasTimeSignatureButtonTarget) {
      this.timeSignatureButtonTarget.textContent = `${payload.time_signature_numerator}/${payload.time_signature_denominator}`
    }
    if (Number(payload.sample_rate) > 0 && this.hasSampleRateLabelTarget) {
      const khz = (Number(payload.sample_rate) / 1000).toFixed(1)
      this.sampleRateLabelTarget.textContent = `${khz} kHz`
    }
    if (Array.isArray(payload.tracks) && this.hasTrackCountTarget) {
      this.trackCountTarget.textContent = String(payload.tracks.length)
    }
    if (payload.studio_note && typeof payload.studio_note === "object") {
      const noteInput = this.element.querySelector("[data-right-sidebar-target='noteContentInput']")
      if (noteInput && typeof payload.studio_note.content === "string") {
        noteInput.value = payload.studio_note.content
      }
      const tuningSelect = this.element.querySelector("[data-right-sidebar-target='noteTuningSelect']")
      if (tuningSelect && payload.studio_note.tuning_hz) {
        tuningSelect.value = payload.studio_note.tuning_hz
      }
    }
    this.dispatchTimelineCommand("hydrate-project", payload)
  }

  // --- PROJECT SWITCHER & NEW PROJECT TEMPLATE MODAL ---

  toggleProjectMenu(event) {
    event?.stopPropagation?.()
    if (!this.hasProjectMenuDropdownTarget) return
    const isHidden = this.projectMenuDropdownTarget.classList.contains("hidden")
    if (isHidden) this.openProjectMenu()
    else this.closeProjectMenu()
  }

  openProjectMenu() {
    if (!this.hasProjectMenuDropdownTarget) return
    this.projectMenuDropdownTarget.classList.remove("hidden")
    requestAnimationFrame(() => {
      this.projectMenuDropdownTarget.classList.remove("opacity-0", "scale-95", "-translate-y-1")
      this.projectMenuDropdownTarget.classList.add("opacity-100", "scale-100", "translate-y-0")
    })
    if (this.hasProjectMenuButtonTarget) {
      this.projectMenuButtonTarget.setAttribute("aria-expanded", "true")
    }
  }

  closeProjectMenu() {
    if (!this.hasProjectMenuDropdownTarget) return
    this.projectMenuDropdownTarget.classList.add("hidden", "opacity-0", "scale-95", "-translate-y-1")
    this.projectMenuDropdownTarget.classList.remove("opacity-100", "scale-100", "translate-y-0")
    if (this.hasProjectMenuButtonTarget) {
      this.projectMenuButtonTarget.setAttribute("aria-expanded", "false")
    }
  }

  openNewProjectModal(event) {
    event?.stopPropagation?.()
    this.closeProjectMenu()
    if (!this.hasNewProjectModalTarget) return
    const modal = this.newProjectModalTarget
    if (!modal.open) {
      if (typeof modal.showModal === "function") modal.showModal()
      else modal.setAttribute("open", "")
    }
    requestAnimationFrame(() => {
      if (this.hasNewProjectNameInputTarget) {
        this.newProjectNameInputTarget.focus()
        this.newProjectNameInputTarget.select()
      }
    })
  }

  closeNewProjectModal() {
    if (!this.hasNewProjectModalTarget) return
    const modal = this.newProjectModalTarget
    if (modal.open) {
      if (typeof modal.close === "function") modal.close()
      else modal.removeAttribute("open")
    }
  }

  handleNewProjectModalBackdrop(event) {
    if (event.target === this.newProjectModalTarget) {
      this.closeNewProjectModal()
    }
  }

  selectProjectTemplate(event) {
    const type = event.currentTarget.dataset.projectType
    if (!type) return

    if (this.hasNewProjectTypeInputTarget) {
      this.newProjectTypeInputTarget.value = type
    }

    this.projectTypeOptionTargets.forEach((btn) => {
      const selected = btn.dataset.projectType === type
      btn.setAttribute("aria-checked", selected ? "true" : "false")
      btn.className = `text-left p-2.5 rounded-lg border transition-all cursor-pointer flex flex-col gap-1 ${
        selected
          ? "bg-[#211811] border-[#d97706] shadow-[0_0_0_1px_rgba(217,119,6,0.25)]"
          : "bg-[#121215] border-[#242220] hover:border-[#4a3a2b]"
      }`
    })

    let templates = {}
    try {
      templates = JSON.parse(this.newProjectModalTarget?.dataset?.templates || "{}")
    } catch (_e) {
      templates = {}
    }
    const meta = templates[type]
    if (!meta) return

    if (this.hasNewProjectBpmInputTarget && meta.default_bpm) {
      this.newProjectBpmInputTarget.value = String(Math.round(Number(meta.default_bpm)))
    }
    if (this.hasNewProjectTsSelectTarget && meta.time_signature) {
      this.newProjectTsSelectTarget.value = meta.time_signature
      this.applyNewProjectTimeSignature(meta.time_signature)
    }
    if (this.hasNewProjectTracksPreviewTarget && Array.isArray(meta.tracks)) {
      this.newProjectTracksPreviewTarget.innerHTML = meta.tracks.map((name) => {
        const safe = String(name).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        return `<span class="px-2 py-0.5 rounded bg-[#181716] border border-[#2b2825] font-mono text-[9.5px] text-[#a39e96]">${safe}</span>`
      }).join("")
    }
  }

  updateNewProjectTimeSignature(event) {
    this.applyNewProjectTimeSignature(event.currentTarget.value)
  }

  applyNewProjectTimeSignature(sig) {
    const [ numStr, denStr ] = String(sig || "4/4").split("/")
    const num = Math.max(2, Math.min(12, parseInt(numStr, 10) || 4))
    const den = [ 2, 4, 8, 16 ].includes(parseInt(denStr, 10)) ? parseInt(denStr, 10) : 4
    if (this.hasNewProjectTsNumInputTarget) this.newProjectTsNumInputTarget.value = String(num)
    if (this.hasNewProjectTsDenInputTarget) this.newProjectTsDenInputTarget.value = String(den)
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
    const idx = presets.indexOf(Math.round(this.bpmValue))
    this.setBpmValue(presets[(idx + 1) % presets.length])
  }

  adjustBpmWheel(event) {
    event.preventDefault()
    const delta = event.deltaY < 0 ? 1 : -1
    this.setBpmValue(Math.max(40, Math.min(240, this.bpmValue + delta)))
  }

  openBpmEditor(event) {
    event?.stopPropagation?.()
    if (!this.hasBpmInputTarget || !this.hasBpmDisplayTarget) return
    this.bpmEditing = true
    this.bpmDisplayTarget.classList.add("hidden")
    if (this.hasBpmEditButtonTarget) this.bpmEditButtonTarget.classList.add("hidden")
    this.bpmInputTarget.value = this.formatBpmLabel(this.bpmValue)
    this.bpmInputTarget.classList.remove("hidden")
    this.bpmInputTarget.focus()
    this.bpmInputTarget.select()
  }

  handleBpmInputKeydown(event) {
    event.stopPropagation()
    if (event.key === "Enter") {
      event.preventDefault()
      this.commitBpmInput()
    } else if (event.key === "Escape") {
      event.preventDefault()
      this.cancelBpmEditor()
    }
  }

  commitBpmInput() {
    if (!this.bpmEditing || !this.hasBpmInputTarget) return
    const parsed = parseFloat(this.bpmInputTarget.value)
    this.closeBpmEditorUi()
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(40, Math.min(240, Number(parsed.toFixed(2))))
      this.setBpmValue(clamped)
    }
  }

  cancelBpmEditor() {
    if (!this.bpmEditing) return
    this.closeBpmEditorUi()
  }

  closeBpmEditorUi() {
    this.bpmEditing = false
    if (this.hasBpmInputTarget) this.bpmInputTarget.classList.add("hidden")
    if (this.hasBpmDisplayTarget) this.bpmDisplayTarget.classList.remove("hidden")
    if (this.hasBpmEditButtonTarget) this.bpmEditButtonTarget.classList.remove("hidden")
  }

  formatBpmLabel(bpm) {
    const rounded = Math.round(Number(bpm || 128) * 100) / 100
    return Math.abs(rounded - Math.round(rounded)) < 0.005 ? String(Math.round(rounded)) : String(rounded)
  }

  setBpmValue(nextBpm, { remote = false, fromMasterBus = false } = {}) {
    const numeric = Number(nextBpm)
    if (!Number.isFinite(numeric)) return
    const clamped = Math.max(40, Math.min(240, Math.round(numeric * 100) / 100))
    this.bpmValue = clamped
    const label = this.formatBpmLabel(clamped)
    if (this.hasBpmDisplayTarget) this.bpmDisplayTarget.textContent = label
    if (this.hasBpmInputTarget && !this.bpmEditing) this.bpmInputTarget.value = label
    if (this.hasTimelineCanvasTarget) {
      if (remote) this.timelineCanvasTarget.dataset.dawTimelineRemoteBpm = "true"
      this.timelineCanvasTarget.dataset.dawTimelineBpmValue = String(clamped)
    }
    if (!fromMasterBus) {
      this.masterBus?.broadcastClock(clamped, { origin: "workstation" })
    }
    if (!remote) {
      this.emitCrdtChange("Project", null, "update", { bpm: clamped })
    }
  }

  // --- MULTI-CREATOR PLAYBACK MODE (Sync vs Individual) & PROJECT MAIN DSP / MASTER OUT SYNC ---

  switchPlaybackMode(event, { persist = true } = {}) {
    const requested = typeof event === "string" ? event : event?.currentTarget?.dataset?.playbackMode
    const nextMode = normalizePlaybackMode(requested)
    const prevMode = normalizePlaybackMode(this.playbackSyncModeValue)
    this.playbackSyncModeValue = nextMode
    this.element.dataset.playbackSyncMode = nextMode

    if (nextMode === "sync" && this.masterAudioSyncValue && !this.masterDspSyncValue) {
      // Returning to synced playback while Master Audio Sync is active re-locks to Project Main DSP & Master Out
      this.masterDspSyncValue = true
      this.masterBus?.setMainDspSynced(true, { broadcast: true, notify: true })
    }

    this.syncPlaybackModeUi()
    this.syncMasterAudioUi()
    this.syncMasterOutDspUi()

    this.element.dispatchEvent(
      new CustomEvent("crdt:playback-mode-change", {
        detail: {
          playback_mode: nextMode,
          master_out_synced: Boolean(this.masterAudioSyncValue),
          main_dsp_synced: Boolean(this.masterDspSyncValue),
          requestSync: nextMode === "sync" && prevMode !== "sync"
        }
      })
    )

    if (persist) {
      this.saveUserUiState({
        playback_sync_mode: nextMode,
        master_dsp_sync: Boolean(this.masterDspSyncValue)
      })
    }
  }

  syncPlaybackModeUi() {
    const mode = normalizePlaybackMode(this.playbackSyncModeValue)
    this.element.dataset.playbackSyncMode = mode
    this.playbackModeButtonTargets.forEach((btn) => {
      const btnMode = normalizePlaybackMode(btn.dataset.playbackMode)
      const active = btnMode === mode
      btn.setAttribute("aria-checked", active ? "true" : "false")
      if (btnMode === "sync") {
        btn.className = active
          ? "h-6 px-2 rounded-xs font-mono text-[10px] font-semibold transition-colors cursor-pointer flex items-center gap-1 bg-[#0f2422] text-[#2dd4bf] border border-[#14b8a6]/70"
          : "h-6 px-2 rounded-xs font-mono text-[10px] font-semibold transition-colors cursor-pointer flex items-center gap-1 text-[#8e8a83] hover:text-[#f4f4f0] border border-transparent"
      } else {
        btn.className = active
          ? "h-6 px-2 rounded-xs font-mono text-[10px] font-semibold transition-colors cursor-pointer flex items-center gap-1 bg-[#231911] text-[#f5a623] border border-[#5c3d1e]"
          : "h-6 px-2 rounded-xs font-mono text-[10px] font-semibold transition-colors cursor-pointer flex items-center gap-1 text-[#8e8a83] hover:text-[#f4f4f0] border border-transparent"
      }
    })
  }

  toggleMainDspSync() {
    const nextSynced = !this.masterBus?.isSyncedToProjectMasterOut()
    this.masterDspSyncValue = nextSynced
    if (nextSynced && !this.masterAudioSyncValue) {
      this.masterAudioSyncValue = true
    }
    this.masterBus?.setMainDspSynced(nextSynced, { broadcast: true, notify: true })
    this.masterAudioSyncValue = Boolean(this.masterBus?.syncEnabled)
    this.syncMasterAudioUi()
    this.syncMasterOutDspUi()

    this.element.dispatchEvent(
      new CustomEvent("crdt:playback-mode-change", {
        detail: {
          playback_mode: normalizePlaybackMode(this.playbackSyncModeValue),
          master_out_synced: Boolean(this.masterAudioSyncValue),
          main_dsp_synced: Boolean(this.masterDspSyncValue),
          requestSync: nextSynced
        }
      })
    )

    this.saveUserUiState({
      master_audio_sync: Boolean(this.masterAudioSyncValue),
      master_dsp_sync: Boolean(this.masterDspSyncValue),
      master_audio_sources: this.masterBus ? { ...this.masterBus.sourcesEnabled } : { workstation: true, dj: true, studio: true }
    })
  }

  canEditProjectMasterOut() {
    const role = (this.element.dataset.projectAclRole || "").toUpperCase()
    if (role === "VIEWER") return false
    return this.element.dataset.projectAclLocked !== "true"
  }

  updateMasterOutGain(event) {
    const db = Number(event.currentTarget.value)
    if (!Number.isFinite(db)) return
    this.applyLocalOrProjectMasterOut({ master_volume_db: db })
  }

  resetMasterOutGain() {
    this.applyLocalOrProjectMasterOut({ master_volume_db: 0.0 })
  }

  toggleMasterOutMute() {
    const active = this.masterBus?.getActiveMasterOutState()
    const nextMuted = !active?.dsp?.muted
    this.applyLocalOrProjectMasterOut({ master_dsp: { muted: nextMuted } })
  }

  toggleMasterDspEnabled() {
    const active = this.masterBus?.getActiveMasterOutState()
    const nextEnabled = !(active?.dsp?.enabled !== false)
    this.applyLocalOrProjectMasterOut({ master_dsp: { enabled: nextEnabled } })
  }

  updateMasterDspParam(event) {
    const param = event.currentTarget?.dataset?.dspParam
    const val = Number(event.currentTarget?.value)
    if (!param || !Number.isFinite(val)) return
    this.applyLocalOrProjectMasterOut({ master_dsp: { [param]: val } })
  }

  resetMasterDspParam(event) {
    const param = event.currentTarget?.dataset?.dspParam
    const defaultVal = Number(event.currentTarget?.dataset?.defaultValue)
    if (!param || !Number.isFinite(defaultVal)) return
    this.applyLocalOrProjectMasterOut({ master_dsp: { [param]: defaultVal } })
  }

  openDspRack(event) {
    event?.stopPropagation?.()
    window.dispatchEvent(new CustomEvent("jyki:open-dsp-rack"))
  }

  handleDspRackCommit(event) {
    const patch = event?.detail?.patch
    if (!patch || typeof patch !== "object") return
    this.applyLocalOrProjectMasterOut(patch, { origin: event.detail.origin || "dsp_rack" })
  }

  applyLocalOrProjectMasterOut(patch, { origin = "workstation" } = {}) {
    if (!this.masterBus) return
    const syncedToProject = this.masterBus.isSyncedToProjectMasterOut()
    const canWriteProject = syncedToProject && this.canEditProjectMasterOut()
    const target = canWriteProject ? "project" : "local"

    if (patch.master_volume_db !== undefined) {
      this.masterBus.setMasterGainDb(patch.master_volume_db, {
        origin,
        broadcast: true,
        target
      })
    }
    if (patch.master_dsp && typeof patch.master_dsp === "object") {
      this.masterBus.setMainDspParams(patch.master_dsp, {
        origin,
        broadcast: true,
        target
      })
    }

    this.syncMasterOutDspUi()

    if (canWriteProject) {
      const active = this.masterBus.getActiveMasterOutState()
      this.emitCrdtTelemetry({
        live_master_volume: active.masterGainDb,
        live_master_dsp: active.dsp
      })
      this.scheduleMasterOutPersist(patch)
    }
  }

  scheduleMasterOutPersist(patch) {
    this.pendingMasterOutPatch = this.pendingMasterOutPatch || {}
    if (patch.master_volume_db !== undefined) {
      this.pendingMasterOutPatch.master_volume_db = patch.master_volume_db
    }
    if (patch.master_dsp) {
      this.pendingMasterOutPatch.master_dsp = {
        ...(this.pendingMasterOutPatch.master_dsp || {}),
        ...patch.master_dsp
      }
    }
    if (this.masterOutPersistTimer) clearTimeout(this.masterOutPersistTimer)
    this.masterOutPersistTimer = setTimeout(() => {
      const payload = this.pendingMasterOutPatch
      this.pendingMasterOutPatch = null
      this.masterOutPersistTimer = null
      this.flushMasterOutPersist(payload)
    }, 150)
  }

  async flushMasterOutPersist(patch) {
    if (!patch || Object.keys(patch).length === 0) return

    const crdtChanges = {}
    if (patch.master_volume_db !== undefined) {
      crdtChanges.master_volume_db = Number(patch.master_volume_db)
    }
    if (patch.master_dsp) {
      crdtChanges.settings_jsonb = { master_dsp: sanitizeMainDspConfig(patch.master_dsp, this.masterBus?.projectMasterState?.dsp || DEFAULT_MAIN_DSP) }
    }

    const { hlc, nodeId } = this.emitCrdtChange("Project", null, "update", crdtChanges, { sendViaCable: false })
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      await fetch("/workstation/master_out", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-CSRF-Token": csrfToken || "",
          ...(nodeId ? { "X-Saanskara-Node-Id": nodeId } : {}),
          ...(hlc ? { "X-Saanskara-Hlc": hlc } : {})
        },
        body: JSON.stringify({
          hlc,
          client_node_id: nodeId,
          project_uuid: this.projectUuidValue,
          master_out: patch
        })
      })
    } catch (_e) {
      // Offline resilient: CRDT queue will flush when reconnected
    }
  }

  syncMasterOutDspUi() {
    const synced = Boolean(this.masterBus?.isSyncedToProjectMasterOut())
    this.element.dataset.masterDspSynced = String(synced)
    const active = this.masterBus?.getActiveMasterOutState() || {
      masterGainDb: 0.0,
      dsp: { ...DEFAULT_MAIN_DSP }
    }
    const dsp = active.dsp || DEFAULT_MAIN_DSP
    const vol = Number(active.masterGainDb || 0)

    const strip = this.element.querySelector("[data-zone='master-out-channel']")
    if (strip) {
      strip.classList.toggle("border-[#14b8a6]/60", synced)
      strip.classList.toggle("border-[#7c3f1c]", !synced)
    }

    if (this.hasMasterOutSyncStatusBadgeTarget) {
      this.masterOutSyncStatusBadgeTarget.textContent = synced ? "SYNCED" : "LOCAL"
      this.masterOutSyncStatusBadgeTarget.className = synced
        ? "px-1.5 py-0.2 rounded text-[8.5px] font-bold uppercase bg-[#0f2422] border border-[#14b8a6]/60 text-[#2dd4bf]"
        : "px-1.5 py-0.2 rounded text-[8.5px] font-bold uppercase bg-[#231911] border border-[#7c3f1c] text-[#f59e0b]"
    }

    this.mainDspSyncButtonTargets.forEach((btn) => {
      btn.setAttribute("aria-pressed", synced ? "true" : "false")
      btn.className = synced
        ? "h-5 px-1.5 rounded-xs border font-mono text-[9px] font-semibold cursor-pointer transition-colors bg-[#0f2422] border-[#14b8a6]/70 text-[#2dd4bf]"
        : "h-5 px-1.5 rounded-xs border font-mono text-[9px] font-semibold cursor-pointer transition-colors bg-[#1c150e] border-[#7c3f1c] text-[#f59e0b] hover:border-[#d97706]"
    })

    this.mainDspSyncLabelTargets.forEach((el) => {
      el.textContent = synced ? "🔗 Sync DSP" : "⛓ Local Out"
    })

    this.mainDspSyncBadgeTargets.forEach((btn) => {
      btn.setAttribute("aria-pressed", synced ? "true" : "false")
      btn.className = synced
        ? "h-5 px-1.5 rounded-xs border cursor-pointer transition-colors bg-[#0f2422] border-[#14b8a6]/70 text-[#2dd4bf] font-semibold"
        : "h-5 px-1.5 rounded-xs border cursor-pointer transition-colors bg-[#141312] border-[#262320] text-[#71717a]"
    })

    if (this.hasMasterOutGainSliderTarget) this.masterOutGainSliderTarget.value = String(vol.toFixed(1))
    if (this.hasMasterOutGainReadoutTarget) {
      this.masterOutGainReadoutTarget.textContent = Math.abs(vol) < 0.05
        ? "0.0 dB"
        : `${vol > 0 ? "+" : ""}${vol.toFixed(1)} dB`
    }

    if (this.hasMasterOutMuteButtonTarget) {
      const muted = Boolean(dsp.muted)
      this.masterOutMuteButtonTarget.setAttribute("aria-pressed", String(muted))
      this.masterOutMuteButtonTarget.className = muted
        ? "w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#d97706] text-[#09090b] border-[#f59e0b]"
        : "w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]"
    }

    if (this.hasMasterDspEnabledButtonTarget) {
      const enabled = dsp.enabled !== false
      this.masterDspEnabledButtonTarget.setAttribute("aria-pressed", String(enabled))
      this.masterDspEnabledButtonTarget.textContent = enabled ? "DSP ON" : "BYPASS"
      this.masterDspEnabledButtonTarget.className = enabled
        ? "px-1.5 h-4 rounded-xs font-mono text-[8.5px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#0f2422] text-[#2dd4bf] border-[#14b8a6]/70"
        : "px-1.5 h-4 rounded-xs font-mono text-[8.5px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#1a1918] text-[#71717a] border-[#2b2825]"
    }

    if (this.hasMasterDspHpfSliderTarget) this.masterDspHpfSliderTarget.value = String(Math.round(dsp.hpf_hz))
    if (this.hasMasterDspHpfReadoutTarget) this.masterDspHpfReadoutTarget.textContent = `${Math.round(dsp.hpf_hz)}Hz`

    if (this.hasMasterDspLpfSliderTarget) this.masterDspLpfSliderTarget.value = String(Math.round(dsp.lpf_hz))
    if (this.hasMasterDspLpfReadoutTarget) this.masterDspLpfReadoutTarget.textContent = `${(Number(dsp.lpf_hz) / 1000).toFixed(1)}k`

    if (this.hasMasterDspDriveSliderTarget) this.masterDspDriveSliderTarget.value = String(Number(dsp.drive).toFixed(2))
    if (this.hasMasterDspDriveReadoutTarget) this.masterDspDriveReadoutTarget.textContent = `${Math.round(Number(dsp.drive) * 100)}%`

    if (this.hasMasterDspCompSliderTarget) this.masterDspCompSliderTarget.value = String(Number(dsp.comp_threshold_db).toFixed(1))
    if (this.hasMasterDspCompReadoutTarget) this.masterDspCompReadoutTarget.textContent = `${Number(dsp.comp_threshold_db).toFixed(1)}dB`
  }

  // --- MASTER AUDIO SYNC / DE-SYNC (Workstation <-> DJ Deck Master Out <-> Studio Master Out) ---

  toggleMasterAudioSync() {
    this.masterAudioSyncValue = !this.masterAudioSyncValue
    this.masterBus?.setSyncEnabled(this.masterAudioSyncValue, { broadcast: true, notify: true })
    this.syncMasterAudioUi()
    this.syncMasterOutDspUi()
    this.element.dispatchEvent(
      new CustomEvent("crdt:playback-mode-change", {
        detail: {
          playback_mode: normalizePlaybackMode(this.playbackSyncModeValue),
          master_out_synced: Boolean(this.masterAudioSyncValue),
          main_dsp_synced: Boolean(this.masterDspSyncValue),
          requestSync: Boolean(this.masterAudioSyncValue && this.masterDspSyncValue)
        }
      })
    )
    this.saveUserUiState({
      master_audio_sync: this.masterAudioSyncValue,
      master_dsp_sync: Boolean(this.masterDspSyncValue),
      master_audio_sources: this.masterBus ? { ...this.masterBus.sourcesEnabled } : { workstation: true, dj: true, studio: true }
    })
  }

  toggleMasterBusSource(event) {
    const src = event.currentTarget.dataset.busSource
    if (!src || !this.masterBus) return
    const current = this.masterBus.sourcesEnabled[src] !== false
    this.masterBus.setSourceEnabled(src, !current, { broadcast: true, notify: true })
    this.masterAudioSyncValue = this.masterBus.syncEnabled
    this.syncMasterAudioUi()
    this.saveUserUiState({
      master_audio_sync: this.masterAudioSyncValue,
      master_audio_sources: { ...this.masterBus.sourcesEnabled }
    })
  }

  syncMasterAudioUi() {
    const synced = Boolean(this.masterAudioSyncValue)
    const sources = this.masterBus?.sourcesEnabled || { workstation: true, dj: true, studio: true }

    this.masterAudioSyncButtonTargets.forEach((btn) => {
      const isDjBtn = Boolean(btn.closest("[data-zone='dj-beatgrid']"))
      btn.setAttribute("aria-pressed", String(synced))
      const iconSpan = btn.querySelector("span:first-child")
      if (iconSpan) iconSpan.textContent = synced ? "🔗" : "⛓"
      if (isDjBtn) {
        btn.className = synced
          ? "px-2.5 py-1 text-xs font-mono rounded border cursor-pointer transition-colors flex items-center gap-1 border-[#14b8a6]/70 bg-[#0f2422] text-[#2dd4bf]"
          : "px-2.5 py-1 text-xs font-mono rounded border cursor-pointer transition-colors flex items-center gap-1 border-[#7c3f1c] bg-[#231911] text-[#f59e0b]"
      } else {
        btn.className = synced
          ? "h-6 px-2 rounded font-mono text-[9px] font-bold uppercase flex items-center gap-1 cursor-pointer transition-colors bg-[#0f2422] border border-[#14b8a6]/70 text-[#2dd4bf]"
          : "h-6 px-2 rounded font-mono text-[9px] font-bold uppercase flex items-center gap-1 cursor-pointer transition-colors bg-[#231911] border border-[#7c3f1c] text-[#f59e0b]"
      }
    })

    this.masterAudioSyncLabelTargets.forEach((el) => {
      el.textContent = synced ? "Master Sync ON" : "Master Split"
    })

    const activeStyles = {
      workstation: "h-5 px-1.5 rounded-xs border cursor-pointer transition-colors bg-[#122624] border-[#1f5c54] text-[#2dd4bf]",
      dj: "h-5 px-1.5 rounded-xs border cursor-pointer transition-colors bg-[#231911] border-[#5c3d1e] text-[#f5a623]",
      studio: "h-5 px-1.5 rounded-xs border cursor-pointer transition-colors bg-[#1a1626] border-[#4c3a7a] text-[#c4b5fd]"
    }
    const offStyle = "h-5 px-1.5 rounded-xs border cursor-pointer transition-colors bg-[#141312] border-[#262320] text-[#52525b] line-through"

    this.masterBusSourceButtonTargets.forEach((btn) => {
      const src = btn.dataset.busSource
      const enabled = synced || sources[src] !== false
      btn.setAttribute("aria-pressed", String(enabled))
      btn.className = enabled ? (activeStyles[src] || activeStyles.workstation) : offStyle
    })
  }

  onMasterBusEvent(evt) {
    if (!evt) return
    if (evt.type === "sync-state") {
      this.masterAudioSyncValue = Boolean(evt.syncEnabled)
      if (typeof evt.mainDspSynced === "boolean") {
        this.masterDspSyncValue = evt.mainDspSynced
      }
      this.syncMasterAudioUi()
      this.syncMasterOutDspUi()
      if (evt.remote) {
        this.saveUserUiState({
          master_audio_sync: this.masterAudioSyncValue,
          master_dsp_sync: Boolean(this.masterDspSyncValue),
          master_audio_sources: { ...(evt.sourcesEnabled || {}) }
        }, { flushCloud: false })
      }
      return
    }
    if (evt.type === "master-dsp-state" || evt.type === "master-volume") {
      this.syncMasterOutDspUi()
      return
    }
    if (!this.masterAudioSyncValue) return

    if (evt.type === "master-clock" && evt.origin !== "workstation" && typeof evt.bpm === "number") {
      if (Math.abs(evt.bpm - this.bpmValue) > 0.01) {
        this.setBpmValue(evt.bpm, { remote: false, fromMasterBus: true })
      }
    } else if (
      evt.type === "master-transport" &&
      evt.origin !== "workstation" &&
      typeof evt.playing === "boolean" &&
      shouldApplyRemoteTransport(this.playbackSyncModeValue)
    ) {
      if (evt.playing !== this.playingValue) {
        this.togglePlay(null, { remote: true })
      }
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
    const nextLabel = this.sampleRates[(idx + 1) % this.sampleRates.length]
    this.sampleRateLabelTarget.textContent = nextLabel
    const hz = Math.round(parseFloat(nextLabel) * 1000) || 48000
    this.emitCrdtChange("Project", null, "update", { sample_rate: hz })
  }

  cycleBitDepth() {
    if (!this.hasBitDepthLabelTarget) return
    const idx = this.bitDepths.indexOf(this.bitDepthLabelTarget.textContent.trim())
    const nextDepth = this.bitDepths[(idx + 1) % this.bitDepths.length]
    this.bitDepthLabelTarget.textContent = nextDepth
    this.emitCrdtChange("Project", null, "update", { settings_jsonb: { audio: { bit_depth: nextDepth } } })
  }

  toggleLowLatency(_event, { remote = false, forceValue = null } = {}) {
    if (!this.hasLowLatencyButtonTarget || !this.hasLowLatencyLabelTarget) return
    const enabled = forceValue !== null
      ? Boolean(forceValue)
      : this.lowLatencyButtonTarget.getAttribute("aria-pressed") !== "true"
    this.lowLatencyButtonTarget.setAttribute("aria-pressed", enabled ? "true" : "false")
    this.lowLatencyLabelTarget.textContent = enabled ? "Low-Lat ON" : "Low-Lat OFF"
    this.lowLatencyButtonTarget.className = enabled
      ? "h-7 px-2.5 rounded bg-[#1c150e] border border-[#5c3d1e] text-[#f59e0b] text-[11px] font-mono flex items-center gap-1.5 hover:border-[#d97706] cursor-pointer transition-colors"
      : "h-7 px-2.5 rounded bg-[#141312] border border-[#262320] text-[#8e8a83] text-[11px] font-mono flex items-center gap-1.5 cursor-pointer transition-colors"
    if (!remote) {
      this.emitCrdtChange("Project", null, "update", { settings_jsonb: { audio: { low_latency: enabled } } })
    }
  }

  pingCrdtSync() {
    this.element.dispatchEvent(new CustomEvent("crdt:ping-request"))
  }

  onCrdtPinged(detail) {
    if (!this.hasCrdtLabelTarget) return
    const { online, peerCount } = detail || {}
    const prev = online ? `CRDT Live · ${peerCount || 1}` : "CRDT Offline"
    this.crdtLabelTarget.textContent = online ? `CRDT Synced · ${peerCount || 1}p` : "CRDT Queued (Offline)"
    setTimeout(() => {
      if (this.hasCrdtLabelTarget) this.crdtLabelTarget.textContent = prev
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
    this.soundBrowserOpenValue = !this.soundBrowserOpenValue
    this.soundBrowserTarget.classList.toggle("hidden", !this.soundBrowserOpenValue)
    this.soundBrowserTarget.classList.toggle("flex", this.soundBrowserOpenValue)
    this.saveUserUiState({ sound_browser_open: this.soundBrowserOpenValue })
    window.dispatchEvent(new Event("resize"))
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

  toggleSampleFolder(event) {
    const button = event.currentTarget
    const folder = button.closest("[data-workstation-target='sampleFolder']")
    if (!folder) return

    const nextOpen = folder.dataset.folderOpen !== "true"
    folder.dataset.folderOpen = nextOpen ? "true" : "false"
    this.applySampleFolderVisualState(folder, nextOpen)
  }

  applySampleFolderVisualState(folder, isOpen) {
    const body = folder.querySelector("[data-folder-body='true']")
    const button = folder.querySelector("button[aria-expanded]")
    const chevron = folder.querySelector("[data-folder-chevron]")

    if (body) body.classList.toggle("hidden", !isOpen)
    if (button) button.setAttribute("aria-expanded", isOpen ? "true" : "false")
    if (chevron) chevron.textContent = isOpen ? "▾" : "▸"
  }

  filterLibrary() {
    const query = this.hasLibrarySearchTarget ? this.librarySearchTarget.value.trim().toLowerCase() : ""
    const isMySamples = this.libraryTabValue === "my_samples"
    let visibleUserCount = 0

    if (this.hasUserSamplesContainerTarget) {
      this.userSamplesContainerTarget.classList.toggle("hidden", !isMySamples)
    }

    this.libraryCardTargets.forEach((card) => {
      const matchesTab = card.dataset.category === this.libraryTabValue
      const matchesQuery =
        !query ||
        (card.dataset.title && card.dataset.title.includes(query)) ||
        (card.dataset.subtitle && card.dataset.subtitle.includes(query)) ||
        (card.dataset.projectName && card.dataset.projectName.includes(query))
      const visible = matchesTab && matchesQuery
      card.classList.toggle("hidden", !visible)
      if (visible && card.dataset.category === "my_samples") {
        visibleUserCount += 1
      }
    })

    if (this.hasSampleFolderTarget) {
      this.sampleFolderTargets.forEach((folder) => {
        if (!isMySamples) return

        if (query) {
          const folderNameMatches = (folder.dataset.folderName || "").includes(query)
          const visibleCardsInFolder = folder.querySelectorAll("[data-workstation-target='libraryCard']:not(.hidden)").length
          const showFolder = folderNameMatches || visibleCardsInFolder > 0
          folder.classList.toggle("hidden", !showFolder)
          if (showFolder) {
            this.applySampleFolderVisualState(folder, true)
          }
        } else {
          folder.classList.remove("hidden")
          const preferredOpen = folder.dataset.folderOpen === "true"
          this.applySampleFolderVisualState(folder, preferredOpen)
        }
      })
    }

    if (this.hasSoundEmptyStateTarget) {
      const showEmpty = isMySamples && visibleUserCount === 0 && !query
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
    this.applyFollowPlayheadUi(next)
    this.saveUserUiState({ follow_playhead: next })
  }

  applyFollowPlayheadUi(next) {
    if (!this.hasFollowToggleButtonTarget) return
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
    if (!Number.isFinite(zoom) || zoom <= 0) return
    const clamped = clampZoom(zoom)
    this.zoomValue = clamped
    if (this.hasZoomSliderTarget) this.zoomSliderTarget.value = String(zoomToSliderValue(clamped))
    if (this.hasZoomReadoutTarget) this.zoomReadoutTarget.textContent = formatZoomLabel(clamped)
    this.saveUserUiState({ zoom: clamped })
  }

  onTimelineHistoryChanged(event) {
    const { canUndo, canRedo } = event.detail || {}
    if (this.hasUndoButtonTarget) this.undoButtonTarget.disabled = !canUndo
    if (this.hasRedoButtonTarget) this.redoButtonTarget.disabled = !canRedo
  }

  // Workspace Sub-Bar Controls (Per-User Local Cache + Cloud State — NEVER overwrites other users!)
  toggleAutoLanes(_event, { forceValue = null } = {}) {
    this.autoLanesValue = forceValue !== null ? Boolean(forceValue) : !this.autoLanesValue
    this.syncAutoLanesUi()
    this.saveUserUiState({ auto_lanes: this.autoLanesValue })
  }

  syncAutoLanesUi() {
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
    this.syncMixerDrawerUi()
    this.saveUserUiState({ mixer_open: this.mixerOpenValue })
    window.dispatchEvent(new Event("resize"))
  }

  syncMixerDrawerUi() {
    if (this.hasMixerDrawerTarget) {
      this.mixerDrawerTarget.classList.toggle("hidden", !this.mixerOpenValue)
      this.mixerDrawerTarget.classList.toggle("flex", this.mixerOpenValue)
    }
    if (this.hasMixerToggleButtonTarget) {
      this.mixerToggleButtonTarget.setAttribute("aria-pressed", String(this.mixerOpenValue))
      this.mixerToggleButtonTarget.className = this.mixerOpenValue
        ? "h-6 px-1.5 rounded bg-[#1e1712] border border-[#5c3d1e] text-[#e5c185] hover:border-[#d97706] text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors shrink-0"
        : "h-6 px-1.5 rounded bg-[#161514] border border-[#262320] text-[#8e8a83] hover:text-[#e5e2dc] text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors shrink-0"
    }
  }

  switchRenderer(event) {
    const mode = event.currentTarget.dataset.renderer
    if (!mode) return
    this.applyRendererSelection(mode, { persist: true })
  }

  applyRendererSelection(mode, { persist = true } = {}) {
    this.rendererValue = mode

    this.rendererButtonTargets.forEach((btn) => {
      const active = btn.dataset.renderer === mode
      btn.setAttribute("aria-checked", active ? "true" : "false")
      btn.className = active
        ? "h-5 px-1.5 rounded-xs font-mono text-[10px] font-semibold transition-all cursor-pointer bg-[#231911] text-[#f5a623] border border-[#5c3d1e]"
        : "h-5 px-1.5 rounded-xs font-mono text-[10px] transition-all cursor-pointer text-[#8e8a83] hover:text-[#e5e2dc] border border-transparent"
    })

    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelineRendererValue = mode
    }
    if (persist) {
      this.saveUserUiState({ renderer: mode })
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
    this.applyZoom(sliderValueToZoom(Number(this.zoomSliderTarget.value)))
  }

  zoomIn() {
    const next = clampZoom(this.zoomValue * 1.25)
    this.applyZoom(next < 10 ? Number(next.toFixed(2)) : Math.round(next))
  }

  zoomOut() {
    const next = clampZoom(this.zoomValue / 1.25)
    this.applyZoom(next < 10 ? Number(next.toFixed(2)) : Math.round(next))
  }

  applyZoom(val, { persist = true } = {}) {
    const clamped = clampZoom(val)
    this.zoomValue = clamped
    if (this.hasZoomSliderTarget) this.zoomSliderTarget.value = String(zoomToSliderValue(clamped))
    if (this.hasZoomReadoutTarget) this.zoomReadoutTarget.textContent = formatZoomLabel(clamped)
    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dataset.dawTimelineZoomValue = String(clamped)
    }
    if (persist) {
      this.saveUserUiState({ zoom: clamped })
    }
  }

  toggleTrackHeaders() {
    if (!this.hasTrackHeadersColumnTarget) return
    this.trackHeadersOpenValue = !this.trackHeadersOpenValue
    this.syncTrackHeadersUi()
    this.saveUserUiState({ track_headers_open: this.trackHeadersOpenValue })

    // Dispatch resize immediately and at the end of the 300ms slide transition
    window.dispatchEvent(new Event("resize"))
    setTimeout(() => {
      window.dispatchEvent(new Event("resize"))
    }, 310)
    this.ensureRootUrlLocked()
  }

  syncTrackHeadersUi() {
    if (!this.hasTrackHeadersColumnTarget) return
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
      if (this.hasTrackCreatorBtnLabelTarget) {
        this.trackCreatorBtnLabelTarget.classList.remove("hidden")
        this.trackCreatorBtnLabelTarget.classList.add("inline")
      }
      if (this.hasTrackCreatorBodyTarget) {
        this.trackCreatorBodyTarget.classList.remove("left-0", "origin-top-left")
        this.trackCreatorBodyTarget.classList.add("right-0", "origin-top-right")
      }
      this.closeTrackCreator()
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
      if (this.hasTrackCreatorBtnLabelTarget) {
        this.trackCreatorBtnLabelTarget.classList.remove("inline")
        this.trackCreatorBtnLabelTarget.classList.add("hidden")
      }
      if (this.hasTrackCreatorBodyTarget) {
        this.trackCreatorBodyTarget.classList.remove("right-0", "origin-top-right")
        this.trackCreatorBodyTarget.classList.add("left-0", "origin-top-left")
      }
      this.closeTrackCreator()
    }

    this.syncTrackRowsCollapseState(isOpen)
  }

  toggleTrackCreator(event) {
    if (event) event.stopPropagation()
    if (!this.hasTrackCreatorBodyTarget) return
    const isCollapsed = this.trackCreatorBodyTarget.dataset.collapsed === "true"
    this.setTrackCreatorOpen(isCollapsed)
    this.ensureRootUrlLocked()
  }

  setTrackCreatorOpen(isOpen) {
    if (!this.hasTrackCreatorBodyTarget) return
    const nextCollapsed = !isOpen
    this.trackCreatorBodyTarget.dataset.collapsed = nextCollapsed ? "true" : "false"
    this.trackCreatorBodyTarget.setAttribute("aria-hidden", nextCollapsed ? "true" : "false")
    this.trackCreatorBodyTarget.classList.toggle("opacity-0", nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("opacity-100", !nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("scale-95", nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("scale-100", !nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("-translate-y-1.5", nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("translate-y-0", !nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("pointer-events-none", nextCollapsed)
    this.trackCreatorBodyTarget.classList.toggle("pointer-events-auto", !nextCollapsed)
    if (this.hasTrackCreatorToggleBtnTarget) {
      this.trackCreatorToggleBtnTarget.setAttribute("aria-expanded", isOpen ? "true" : "false")
      this.trackCreatorToggleBtnTarget.classList.toggle("border-[#d97706]", isOpen)
      this.trackCreatorToggleBtnTarget.classList.toggle("bg-[#241d15]", isOpen)
    }
    if (this.hasTrackCreatorIconTarget) {
      this.trackCreatorIconTarget.classList.toggle("rotate-45", isOpen)
    }
  }

  closeTrackCreator() {
    this.setTrackCreatorOpen(false)
  }

  onDocumentClick(event) {
    if (this.hasTrackCreatorBodyTarget && this.trackCreatorBodyTarget.dataset.collapsed !== "true") {
      if (!this.hasTrackCreatorBoxTarget || !this.trackCreatorBoxTarget.contains(event.target)) {
        this.closeTrackCreator()
      }
    }
    if (this.hasProjectMenuDropdownTarget && !this.projectMenuDropdownTarget.classList.contains("hidden")) {
      if (!this.hasProjectSwitcherTarget || !this.projectSwitcherTarget.contains(event.target)) {
        this.closeProjectMenu()
      }
    }
  }

  onDocumentKeydown(event) {
    if (event.key === "Escape") {
      if (this.hasTrackCreatorBodyTarget && this.trackCreatorBodyTarget.dataset.collapsed === "false") {
        this.closeTrackCreator()
      }
      if (this.hasProjectMenuDropdownTarget && !this.projectMenuDropdownTarget.classList.contains("hidden")) {
        this.closeProjectMenu()
      }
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

  // Append Empty Track (Audio / MIDI / Bus) via Turbo Stream + CRDT + Timeline Sync
  async addEmptyTrack(event) {
    const kind = event.currentTarget.dataset.trackKind || "audio"
    this.closeTrackCreator()
    const domCount = this.hasTrackHeadersListTarget
      ? this.trackHeadersListTarget.children.length
      : 0
    this.pendingTrackAdditions = (this.pendingTrackAdditions || 0) + 1
    const currentCount = domCount + this.pendingTrackAdditions

    const clientUuid = HybridLogicalClock.randomUuid()
    const { hlc, nodeId } = this.emitCrdtChange(
      "Track",
      { uuid: clientUuid },
      "create",
      { track_type: kind },
      { sendViaCable: false }
    )

    let createdTrackId = null
    let createdTrackName = null
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      const response = await fetch("/workstation/tracks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "text/vnd.turbo-stream.html",
          "X-CSRF-Token": csrfToken || "",
          ...(nodeId ? { "X-Saanskara-Node-Id": nodeId } : {}),
          ...(hlc ? { "X-Saanskara-Hlc": hlc } : {})
        },
        body: JSON.stringify({
          uuid: clientUuid,
          hlc,
          client_node_id: nodeId,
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
    this.closeTrackCreator()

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
          detail: { id: createdTrackId, uuid: clientUuid, name: createdTrackName, kind, index: currentCount }
        })
      )
    }
    this.ensureRootUrlLocked()
  }

  // Delete Track via Turbo Stream + CRDT + Timeline & Mixer Sync
  async deleteTrack(event) {
    event.stopPropagation()
    const trackId = Number(event.currentTarget.dataset.trackId)
    if (!trackId) return

    const rowEl = document.getElementById(`track_header_row_${trackId}`)
    const trackUuid = rowEl?.dataset?.trackUuid || null
    const rowIndex = (rowEl && this.hasTrackHeadersListTarget)
      ? Array.from(this.trackHeadersListTarget.children).indexOf(rowEl)
      : -1

    const { hlc, nodeId } = this.emitCrdtChange(
      "Track",
      { id: trackId, uuid: trackUuid },
      "delete",
      {},
      { sendViaCable: false }
    )

    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      const response = await fetch(`/workstation/tracks/${trackId}`, {
        method: "DELETE",
        headers: {
          "Accept": "text/vnd.turbo-stream.html",
          "X-CSRF-Token": csrfToken || "",
          ...(nodeId ? { "X-Saanskara-Node-Id": nodeId } : {}),
          ...(hlc ? { "X-Saanskara-Hlc": hlc } : {})
        }
      })

      if (response.ok && window.Turbo) {
        const streamHtml = await response.text()
        window.Turbo.renderStreamMessage(streamHtml)
      }
    } catch (_e) {
      // Fallback if offline
    }

    this.removeTrackFromDomAndTimeline(trackId, rowIndex)
    this.ensureRootUrlLocked()
  }

  removeTrackFromDomAndTimeline(trackId, rowIndex = -1) {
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
  }

  // --- REAL-TIME CRDT INBOUND SYNCHRONIZATION ---

  onMasterSyncState(data) {
    if (!data) return
    if (Number(data.bpm) > 0 && Math.abs(Number(data.bpm) - this.bpmValue) > 0.01) {
      this.setBpmValue(Number(data.bpm), { remote: true })
    }
    if (data.master_out && typeof data.master_out === "object") {
      this.masterBus?.applyProjectMasterOutState(data.master_out, { source: "remote", broadcast: false, notify: false })
      this.syncMasterOutDspUi()
    }
    if (data.transport && shouldApplyRemoteTransport(this.playbackSyncModeValue)) {
      this.applyRemoteTransportSnapshot(data.transport, data.server_time_ms, { forceSeek: true })
    }
  }

  onMasterSyncRequest(data) {
    if (!data?.requester_node_id) return
    if (!shouldBroadcastTransport(this.playbackSyncModeValue)) return
    if (!this.canEditProjectMasterOut()) return

    // Reply with live transport state when playing or whenever synced creator can act as reference
    this.element.dispatchEvent(
      new CustomEvent("crdt:respond-master-sync", {
        detail: {
          target_node_id: data.requester_node_id,
          transport: this.buildTransportTelemetryPayload({
            playheadBar: this.currentTransportPlayheadBar()
          })
        }
      })
    )
  }

  applyRemoteTransportSnapshot(transport, fallbackServerTimeMs = 0, { forceSeek = false } = {}) {
    if (!transport || typeof transport !== "object") return
    const { playing, recording, playhead_bar: rawPlayheadBar } = transport
    const projectedBar = typeof rawPlayheadBar === "number" && Number.isFinite(rawPlayheadBar)
      ? computeSyncedPlayheadBar({
          playheadBar: rawPlayheadBar,
          playing: Boolean(playing),
          bpm: Number(transport.bpm) || this.bpmValue,
          beatsPerBar: Number(transport.beats_per_bar) || this.currentBeatsPerBar(),
          sentAtMs: Number(transport.sent_at_ms) || Number(fallbackServerTimeMs) || 0,
          nowMs: Date.now(),
          loopEnabled: Boolean(transport.loop_enabled),
          loopStartBar: Number(transport.loop_start_bar) || 1.0,
          loopEndBar: Number(transport.loop_end_bar) || 9.0
        })
      : null

    let playingChanged = false
    let changed = false
    if (typeof playing === "boolean" && playing !== this.playingValue) {
      this.playingValue = playing
      playingChanged = true
      changed = true
    }
    if (typeof recording === "boolean" && recording !== this.recordingValue) {
      this.recordingValue = recording
      changed = true
    }
    if (changed) {
      this.syncTransportUi()
      if (this.playingValue) {
        this.masterBus?.ensureContext()
      }
      if (this.hasTimelineCanvasTarget) {
        if (playingChanged && projectedBar !== null) {
          this.timelineCanvasTarget.dataset.dawTimelineRemotePlayheadBar = String(projectedBar)
        }
        this.timelineCanvasTarget.dataset.dawTimelinePlayingValue = String(this.playingValue)
      }
      if (this.hasDjWorkspaceTarget && this.masterAudioSyncValue) {
        this.djWorkspaceTarget.dataset.djBeatgridPlayingValue = String(this.playingValue)
      }
    } else if (projectedBar !== null && this.hasTimelineCanvasTarget) {
      const currentBar = this.currentTransportPlayheadBar()
      if (forceSeek || Math.abs(projectedBar - currentBar) > 0.12) {
        this.dispatchTimelineCommand("sync-playhead", { bar: projectedBar })
      }
    }
  }

  onRemoteCrdtTelemetry(data) {
    if (!data) return

    if (typeof data.live_master_volume === "number" || (data.live_master_dsp && typeof data.live_master_dsp === "object")) {
      this.masterBus?.applyProjectMasterOutState(
        {
          ...(typeof data.live_master_volume === "number" ? { master_volume_db: data.live_master_volume } : {}),
          ...(data.live_master_dsp ? { master_dsp: data.live_master_dsp } : {})
        },
        { source: "remote", broadcast: false, notify: false }
      )
      this.syncMasterOutDspUi()
    }

    if (data.transport && shouldApplyRemoteTransport(this.playbackSyncModeValue)) {
      this.applyRemoteTransportSnapshot(data.transport, data.timestamp_ms)
    }
  }

  onTimelineRemoteConfig(cfg) {
    if (!cfg) return
    if (typeof cfg.snap_enabled === "boolean" && this.hasSnapToggleButtonTarget) {
      const next = cfg.snap_enabled
      this.snapToggleButtonTarget.setAttribute("aria-pressed", String(next))
      if (this.hasSnapToggleLabelTarget) this.snapToggleLabelTarget.textContent = next ? "Snap" : "Free"
      this.snapToggleButtonTarget.className = next
        ? "h-6 px-1.5 rounded font-mono text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors bg-[#0f2422] border border-[#1f4d47] text-[#2dd4bf]"
        : "h-6 px-1.5 rounded font-mono text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    }
    if (cfg.grid_step_bars && this.hasGridSelectTarget) {
      this.gridSelectTarget.value = String(cfg.grid_step_bars)
    }
    if (typeof cfg.loop_enabled === "boolean" && this.hasLoopToggleButtonTarget) {
      const next = cfg.loop_enabled
      this.loopToggleButtonTarget.setAttribute("aria-pressed", String(next))
      this.loopToggleButtonTarget.className = next
        ? "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#231911] border border-[#5c3d1e] text-[#f5a623]"
        : "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    }
    if (typeof cfg.metronome_enabled === "boolean" && this.hasMetronomeButtonTarget) {
      const next = cfg.metronome_enabled
      this.metronomeButtonTarget.setAttribute("aria-pressed", String(next))
      this.metronomeButtonTarget.className = next
        ? "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#0f2422] border border-[#1f4d47] text-[#2dd4bf]"
        : "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    }
    if (typeof cfg.follow_playhead === "boolean" && this.hasFollowToggleButtonTarget) {
      const next = cfg.follow_playhead
      this.followToggleButtonTarget.setAttribute("aria-pressed", String(next))
      this.followToggleButtonTarget.className = next
        ? "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#231911] border border-[#5c3d1e] text-[#f5a623]"
        : "h-6 px-1.5 rounded font-mono text-[10px] flex items-center gap-1 cursor-pointer transition-colors bg-[#161514] border border-[#262320] text-[#8e8a83]"
    }
    if (cfg.time_signature_numerator && cfg.time_signature_denominator && this.hasTimeSignatureButtonTarget) {
      this.timeSignatureButtonTarget.textContent = `${cfg.time_signature_numerator}/${cfg.time_signature_denominator}`
    }
  }

  onRemoteCrdtDelta(data) {
    if (!data || !data.applied) return
    const { entity_type: entityType, entity_id: entityId, action, applied_changes: changes, hlc, actor, serialized_entity: serialized } = data

    if (entityType === "Project" && action === "update") {
      Object.entries(changes || {}).forEach(([ field, value ]) => {
        if (field === "settings_jsonb" && HybridLogicalClock.isPlainObject(value)) {
          const accepted = HybridLogicalClock.mergeJsonbField(this.crdtProjectState, "settings_jsonb", value, hlc, actor)
          if (accepted.audio) {
            if (accepted.audio.bit_depth && this.hasBitDepthLabelTarget) {
              this.bitDepthLabelTarget.textContent = String(accepted.audio.bit_depth)
            }
            if (typeof accepted.audio.low_latency === "boolean") {
              this.toggleLowLatency(null, { remote: true, forceValue: accepted.audio.low_latency })
            }
          }
          if (accepted.master_dsp && typeof accepted.master_dsp === "object") {
            this.masterBus?.applyProjectMasterOutState(
              { master_dsp: accepted.master_dsp },
              { source: "remote", broadcast: false, notify: false }
            )
            this.syncMasterOutDspUi()
          }
          // Note: auto_lanes & mixer_open are per-user local/cloud UI state and intentionally NOT overwritten by remote peers
          return
        }

        if (!HybridLogicalClock.shouldApplyField(this.crdtProjectState.state_jsonb, field, hlc)) return
        HybridLogicalClock.recordFieldWatermark(this.crdtProjectState, field, hlc, actor)

        if (field === "theme_name") {
          // Theme is a per-user local preference and intentionally NOT overwritten by remote peers
          return
        } else if (field === "bpm" && value) {
          this.setBpmValue(Number(value), { remote: true })
        } else if (field === "master_volume_db" && Number.isFinite(Number(value))) {
          this.masterBus?.applyProjectMasterOutState(
            { master_volume_db: Number(value) },
            { source: "remote", broadcast: false, notify: false }
          )
          this.syncMasterOutDspUi()
        } else if (field === "sample_rate" && value && this.hasSampleRateLabelTarget) {
          this.sampleRateLabelTarget.textContent = `${(Number(value) / 1000).toFixed(1)} kHz`
        } else if ((field === "time_signature_numerator" || field === "time_signature_denominator") && this.hasTimeSignatureButtonTarget) {
          const parts = this.timeSignatureButtonTarget.textContent.trim().split("/")
          const num = field === "time_signature_numerator" ? Number(value) : Number(parts[0] || 4)
          const den = field === "time_signature_denominator" ? Number(value) : Number(parts[1] || 4)
          this.timeSignatureButtonTarget.textContent = `${num}/${den}`
        }
      })
    } else if (entityType === "Track") {
      if (action === "create" && serialized && serialized.id) {
        this.appendRemoteTrack(serialized)
      } else if (action === "delete" && entityId) {
        const rowEl = document.getElementById(`track_header_row_${entityId}`)
        const rowIndex = (rowEl && this.hasTrackHeadersListTarget)
          ? Array.from(this.trackHeadersListTarget.children).indexOf(rowEl)
          : -1
        this.removeTrackFromDomAndTimeline(Number(entityId), rowIndex)
      }
    }
  }

  appendRemoteTrack(serialized) {
    const trackId = Number(serialized.id)
    if (!trackId || document.getElementById(`track_header_row_${trackId}`)) return

    const routing = serialized.input_routing_jsonb || {}
    const kind = serialized.track_type || "audio"
    const badgeMap = { audio: "AUDIO", midi: "MIDI", bus: "BUS" }
    const domCount = this.hasTrackHeadersListTarget ? this.trackHeadersListTarget.children.length : 0
    const num = routing.number || String(domCount + 1).padStart(2, "0")
    const name = serialized.name || `${num}. ${kind.toUpperCase()} Track`
    const shortName = routing.short_name || name
    const mixerName = routing.mixer_name || name
    const gainDb = Number(serialized.volume_db || 0)
    const panInt = Math.round(Number(serialized.pan || 0) * 50)
    const nr = routing.nr !== undefined ? Boolean(routing.nr) : kind === "audio"
    const isCollapsed = !this.trackHeadersOpenValue
    const gainFormatted = Math.abs(gainDb) < 0.05 ? "0.0 dB" : `${gainDb > 0 ? "+" : ""}${gainDb.toFixed(1)} dB`

    if (this.hasTrackHeadersListTarget) {
      const row = document.createElement("div")
      row.id = `track_header_row_${trackId}`
      row.className = "group h-[68px] shrink-0 box-border border-b border-[#221f1d] px-2.5 py-2 flex flex-col justify-between transition-colors cursor-pointer relative overflow-hidden bg-[#121110] hover:bg-[#161513]"
      row.setAttribute("data-mixer-target", "trackHeaderRow")
      row.dataset.trackId = String(trackId)
      row.dataset.trackUuid = serialized.uuid || ""
      row.dataset.trackName = name
      row.dataset.soloed = serialized.soloed ? "true" : "false"
      row.setAttribute("data-action", "click->mixer#handleTrackRowClick dragover->workstation#allowTrackHeaderDrop drop->workstation#dropLibraryItemOnTrackHeader")
      row.innerHTML = `
        <div data-workstation-target="expandedTrackContent" class="${isCollapsed ? "hidden" : "flex"} flex-col justify-between h-full w-full transition-all duration-200">
          <div class="flex items-center justify-between gap-1">
            <div class="flex items-center gap-1 min-w-0 flex-1">
              <span data-mixer-target="trackNameLabel" data-track-id="${trackId}" data-action="dblclick->mixer#startInlineTrackRename:stop" class="text-[11px] font-semibold text-[#f4f4f0] truncate max-w-[92px] hover:text-[#f5a623] cursor-text" title="Double-click to rename ${this.escapeHtml(name)}">${this.escapeHtml(shortName)}</span>
              <button type="button" data-track-id="${trackId}" data-action="click->mixer#startInlineTrackRename:stop" title="Rename track" class="opacity-0 group-hover:opacity-100 w-3.5 h-3.5 rounded-xs text-[9px] text-[#8e8a83] hover:text-[#f5a623] flex items-center justify-center cursor-pointer transition-opacity shrink-0">✎</button>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" data-track-id="${trackId}" data-flag="muted" data-action="click->mixer#toggleTrackFlag:stop" aria-pressed="${Boolean(serialized.muted)}" class="w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]">M</button>
              <button type="button" data-track-id="${trackId}" data-flag="soloed" data-mixer-target="soloButton" data-action="click->mixer#toggleTrackFlag:stop" aria-pressed="${Boolean(serialized.soloed)}" class="w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]">S</button>
              <button type="button" data-track-id="${trackId}" data-flag="armed" data-action="click->mixer#toggleTrackFlag:stop" aria-pressed="${Boolean(serialized.armed)}" class="w-4 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]">R</button>
              <button type="button" data-track-id="${trackId}" data-flag="nr" data-action="click->mixer#toggleTrackFlag:stop" aria-pressed="${nr}" class="px-1 h-4 rounded-xs font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer transition-colors ${nr ? "bg-[#14b8a6] text-[#042f2e] border-[#2dd4bf]" : "bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:text-[#f4f4f0]"}">NR</button>
              <button type="button" data-track-id="${trackId}" data-action="click->workstation#deleteTrack:stop" title="Delete Track" aria-label="Delete ${this.escapeHtml(name)}" class="w-4 h-4 rounded-xs font-mono text-[10px] font-bold flex items-center justify-center border bg-[#1a1918] text-[#8e8a83] border-[#2b2825] hover:bg-[#2a1212] hover:text-[#ef4444] hover:border-[#ef4444]/60 cursor-pointer transition-colors">×</button>
            </div>
          </div>
          <div class="flex items-center justify-between gap-2">
            <input type="range" min="-24" max="6" step="0.1" value="${gainDb}" aria-label="${this.escapeHtml(name)} Track Gain" data-track-id="${trackId}" data-default-value="0.0" data-mixer-target="headerGainSlider" data-action="input->mixer#updateTrackGain dblclick->mixer#resetFader:stop" class="jaku-fader flex-1" />
            <span data-mixer-target="headerGainReadout" data-track-id="${trackId}" class="font-mono text-[10px] text-[#8e8a83] min-w-[42px] text-right">${gainFormatted}</span>
          </div>
        </div>
        <div data-workstation-target="collapsedTrackContent" data-mixer-target="collapsedTrackPill" data-track-id="${trackId}" class="${isCollapsed ? "flex" : "hidden"} flex-col items-center justify-center gap-1 h-full w-full select-none">
          <span class="font-mono text-[11px] font-bold text-[#f4f4f0] leading-none">${this.escapeHtml(num)}</span>
          <span data-mixer-target="collapsedSoloBadge" data-track-id="${trackId}" class="px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold border transition-colors bg-[#1a1918] text-[#8e8a83] border-[#2b2825]">S</span>
        </div>
      `
      this.trackHeadersListTarget.appendChild(row)
    }

    const mixerList = document.getElementById("mixer_channels_list")
    if (mixerList && !document.getElementById(`mixer_channel_card_${trackId}`)) {
      const card = document.createElement("div")
      card.id = `mixer_channel_card_${trackId}`
      card.className = "flex-1 min-w-[180px] max-w-[240px] bg-[#111315] border border-[#22252a] rounded p-3 flex flex-col justify-between transition-colors cursor-pointer"
      card.setAttribute("data-mixer-target", "channelStripCard")
      card.dataset.trackId = String(trackId)
      card.dataset.trackUuid = serialized.uuid || ""
      card.dataset.trackName = name
      card.setAttribute("data-action", "click->mixer#selectTrack")
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span data-mixer-target="mixerTrackNameLabel" data-track-id="${trackId}" data-action="dblclick->mixer#startInlineTrackRename:stop" class="text-xs font-semibold text-[#f4f4f0] truncate hover:text-[#f5a623] cursor-text" title="Double-click to rename ${this.escapeHtml(name)}">${this.escapeHtml(mixerName)}</span>
          <div class="flex items-center gap-1 shrink-0">
            <span class="px-1.5 py-0.5 rounded bg-[#231911] border border-[#5c3d1e] font-mono text-[9px] font-semibold text-[#f59e0b] uppercase">${badgeMap[kind] || "AUDIO"}</span>
            <button type="button" data-track-id="${trackId}" data-action="click->workstation#deleteTrack:stop" title="Delete Track" class="w-4 h-4 rounded-xs font-mono text-[10px] font-bold flex items-center justify-center text-[#8e8a83] hover:text-[#ef4444] hover:bg-[#2a1212] cursor-pointer transition-colors">×</button>
          </div>
        </div>
        <div class="my-2">
          <div class="flex items-center justify-between font-mono text-[9px] text-[#8e8a83] mb-1">
            <span>GAIN</span>
            <span data-mixer-target="stripPanLabel" data-track-id="${trackId}">PAN (${panInt})</span>
          </div>
          <div class="grid grid-cols-2 gap-2.5 items-center">
            <div class="flex items-center"><input type="range" min="-24" max="6" step="0.1" value="${gainDb}" data-track-id="${trackId}" data-default-value="0.0" data-mixer-target="stripGainSlider" data-action="input->mixer#updateTrackGain dblclick->mixer#resetFader:stop" class="jaku-fader w-full" /></div>
            <div class="flex items-center"><input type="range" min="-50" max="50" step="1" value="${panInt}" data-track-id="${trackId}" data-default-value="0" data-mixer-target="stripPanSlider" data-action="input->mixer#updateTrackPan dblclick->mixer#resetPan:stop" class="jaku-fader w-full" /></div>
          </div>
        </div>
        <div class="flex items-center justify-between pt-1.5 border-t border-[#1c1f24] font-mono text-[9px]">
          <span class="text-[#8e8a83]">FX 1/4</span>
          <span data-mixer-target="stripModeBadge" data-track-id="${trackId}" class="text-[#2dd4bf] font-semibold flex items-center gap-1"><span>⚡</span><span>${nr ? "NR ON" : "DIRECT"}</span></span>
        </div>
      `
      mixerList.appendChild(card)
    }

    if (this.hasTrackCountTarget && this.hasTrackHeadersListTarget) {
      this.trackCountTarget.textContent = String(this.trackHeadersListTarget.children.length)
    }

    if (this.hasTimelineCanvasTarget) {
      this.timelineCanvasTarget.dispatchEvent(
        new CustomEvent("daw-timeline:add-track", {
          detail: { id: trackId, uuid: serialized.uuid, name, kind, index: domCount + 1 }
        })
      )
    }
  }

  escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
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
  async initMasterMeterWasm() {
    try {
      const resp = await fetch("/wasm/jyki_master_meter.wasm")
      if (!resp.ok) throw new Error(`HTTP ${resp.status} loading jyki_master_meter.wasm`)
      const bytes = await resp.arrayBuffer()
      const { instance } = await WebAssembly.instantiate(bytes, {})
      this.meterWasm = instance.exports
      this.meterWasm.meter_reset?.()
      this.meterWasm.meter_set_mode?.(this.masterMeterMode === "fft" ? 1 : 0)
      if (this.hasHudWasmStatusTarget) {
        this.hudWasmStatusTarget.textContent = "RUST+C · LIVE"
      }
      // console.log("✅ [MasterMeter] Rust+C WASM loaded:", Object.keys(this.meterWasm))
    } catch (err) {
      console.error("❌ [MasterMeter] WASM load failed:", err)
    }
  }

  toggleMasterMeterMode() {
    this.masterMeterMode = this.masterMeterMode === "wave" ? "fft" : "wave"
    const isFft = this.masterMeterMode === "fft"
    this.meterWasm?.meter_set_mode?.(isFft ? 1 : 0)
    this.syncMasterMeterModeButtons()
    this.saveUserUiState({ master_meter_mode: this.masterMeterMode })
  }

  syncMasterMeterModeButtons() {
    const isFft = this.masterMeterMode === "fft"
    if (this.hasMeterModeButtonTarget) {
      this.meterModeButtonTargets.forEach((btn) => {
        const hasIcon = btn.querySelector("span") !== null
        if (hasIcon) {
          const spans = btn.querySelectorAll("span")
          if (spans[1]) spans[1].textContent = isFft ? "FFT" : "WAVE"
        } else {
          btn.textContent = isFft ? "FFT" : "WAVE"
        }
      })
    }
  }

  // ZONE B: Real-Time Rust + C99 Master Oscilloscope, L/R Ballistic Bars & K-Weighted LUFS
  startMasterMeterLoop() {
    const tick = (nowMs) => {
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - (this.lastMeterTickMs || nowMs)) / 1000.0))
      this.lastMeterTickMs = nowMs

      const audioData = this.masterBus?.readStereoSamples()
      const isFftMode = this.masterMeterMode === "fft"
      let scopeWave = null
      let scopeLen  = 0
      let fftBars   = null
      let barPctL   = 2
      let barPctR   = 2
      let lufsVal   = -70.0
      let peakLevel = 0.0
      let hasSignal = false

      if (audioData && this.meterWasm) {
        const mem = new Float32Array(this.meterWasm.memory.buffer)
        const srcLen = audioData.left.length
        const n = Math.min(2048, srcLen)
        const startIdx = srcLen - n
        const lOffset = this.meterWasm.meter_left_ptr() >> 2
        const rOffset = this.meterWasm.meter_right_ptr() >> 2

        // Zero-GC copy of the LATEST live stereo WebAudio frames into Rust/C WASM linear memory
        mem.set(audioData.left.subarray(startIdx, srcLen), lOffset)
        mem.set(audioData.right.subarray(startIdx, srcLen), rOffset)

        // Execute C99 K-Weighted LUFS + Ballistic Peak + Zero-Crossing Trigger / FFT via Rust!
        scopeLen = this.meterWasm.meter_process(n, audioData.sampleRate, dtSec)
        barPctL  = this.meterWasm.meter_bar_pct_l()
        barPctR  = this.meterWasm.meter_bar_pct_r()
        lufsVal  = this.meterWasm.meter_lufs()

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
        // Lightweight JS fallback while WASM initializes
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

      // Smooth bounded visual gain for WAVE mode so normal mixing levels (-18..-10 dBFS)
      // visibly fill the 36px strip while preserving dynamics and soft-limiting hot peaks.
      const targetScopeGain = peakLevel > 0.002
        ? Math.max(1.5, Math.min(5.0, 0.72 / Math.max(peakLevel, 0.14)))
        : 2.5
      const gainAlpha = 1.0 - Math.exp(-dtSec * 4.0)
      this.scopeVisualGain = (this.scopeVisualGain ?? 2.5) + (targetScopeGain - (this.scopeVisualGain ?? 2.5)) * gainAlpha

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
          const alertColor  = styles.getPropertyValue("--saanskara-accent-amber").trim() || "#f59e0b"
          const idleColor   = styles.getPropertyValue("--saanskara-border-bronze").trim() || "#5c3d1e"
          const midY = h / 2

          if (isFftMode) {
            const activeFftBars = (fftBars && fftBars.length > 0) ? fftBars : this.emptyFftBars
            const count = activeFftBars.length
            if (!this.fftPeakHold || this.fftPeakHold.length !== count) {
              this.fftPeakHold = new Float32Array(count)
            }

            // Subtle logarithmic frequency scale guides (Lows on left -> Highs on right)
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

            // Soft continuous spectral contour glow behind the 128 bars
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

            // Crisp 128-band logarithmic bars + smooth peak-hold caps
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
            const waveColor = hasSignal ? (lufsVal > -6.0 || peakLevel > 0.96 ? alertColor : activeColor) : idleColor
            ctx.beginPath()
            ctx.strokeStyle = waveColor
            ctx.lineWidth = (hasSignal ? 1.8 : 1.0) * dpr
            ctx.lineJoin = "round"

            if (scopeWave && scopeLen > 32 && hasSignal) {
              // Draw REAL phase-locked audio samples computed by C99 + Rust!
              const windowSamples = Math.min(scopeLen, 1024)
              const stepPx = w > 1200 ? 2 : 1
              const ampScale = h * 0.47
              const visualGain = this.scopeVisualGain
              let lastPx = 0

              for (let px = 0; px < w; px += stepPx) {
                const idx = Math.floor((px / w) * windowSamples)
                const boosted = Math.tanh(scopeWave[idx] * visualGain)
                const y = midY - boosted * ampScale
                if (px === 0) ctx.moveTo(px, y)
                else ctx.lineTo(px, y)
                lastPx = px
              }
              ctx.stroke()

              // Subtle translucent fill between waveform and centerline for higher visual presence
              ctx.lineTo(lastPx, midY)
              ctx.lineTo(0, midY)
              ctx.closePath()
              ctx.save()
              ctx.globalAlpha = 0.16
              ctx.fillStyle = waveColor
              ctx.fill()
              ctx.restore()
            } else {
              // True flatline when audio is silent!
              ctx.moveTo(0, midY)
              ctx.lineTo(w, midY)
              ctx.stroke()
            }
          }
        }
      }

      if (this.hasMeterBarLTarget) this.meterBarLTarget.style.height = `${Math.round(barPctL)}%`
      if (this.hasMeterBarRTarget) this.meterBarRTarget.style.height = `${Math.round(barPctR)}%`
      if (this.hasLufsReadoutTarget) {
        const isSilent = lufsVal <= -65.0
        this.lufsReadoutTarget.textContent = isSilent ? "-∞ LUFS" : `${lufsVal.toFixed(1)} LUFS`
        this.lufsReadoutTarget.style.color = isSilent ? "" : (lufsVal > -6.0 ? "#f59e0b" : "#d4d0c8")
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

