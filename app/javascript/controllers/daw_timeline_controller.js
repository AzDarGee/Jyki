import { Controller } from "@hotwired/stimulus"
import {
  clampZoom,
  pixelsPerBar,
  barToX,
  xToBar,
  snapBar,
  formatBarBeat,
  formatDetailedPosition,
  barToSeconds,
  formatTimecode,
  hitTestTimeline,
  computeAbletonLoopLayout
} from "lib/timeline_geometry"
import {
  TimelineScene,
  resolveThemeTokens,
  buildTimelineScene
} from "lib/timeline_scene"
import {
  WebGpuTimelineRenderer,
  WebGl2TimelineRenderer,
  Canvas2dTimelineRenderer
} from "lib/timeline_renderers"
import { TimelineAudioEngine } from "lib/timeline_audio_engine"
import { TimelineRecorder } from "lib/timeline_recorder"
import { HybridLogicalClock } from "lib/crdt_clock"
import {
  shouldBroadcastTransport,
  shouldApplyRemoteTransport,
  computeSyncedPlayheadBar
} from "lib/playback_sync"

const TRACK_STYLES = {
  audio: { waveStyle: "sub808", tint: "#14b8a6", bg: "rgba(18, 45, 43, 0.58)", border: "#1f5c54" },
  midi: { waveStyle: "midiArp", tint: "#f59e0b", bg: "rgba(48, 30, 20, 0.58)", border: "#6b3e23" },
  bus: { waveStyle: "drumBus", tint: "#ea580c", bg: "rgba(52, 26, 14, 0.60)", border: "#7c3715" }
}

const MARKER_PALETTE = [ "#f59e0b", "#14b8a6", "#ea580c", "#a855f7", "#38bdf8", "#ec4899" ]

// Full-Featured Multi-Backend DAW Timeline Controller (WebGPU WGSL / WebGL2 GLSL3 / Canvas2D)
export default class extends Controller {
  static values = {
    projectUuid: { type: String, default: "" },
    renderer: { type: String, default: "webgpu" },
    zoom: { type: Number, default: 100 },
    autoLanes: { type: Boolean, default: true },
    playing: { type: Boolean, default: false },
    bpm: { type: Number, default: 128 },
    tracks: { type: Array, default: [] },
    config: { type: Object, default: {} }
  }

  initialize() {
    this.rulerHeight = 28
    this.laneHeight = 68
    this.scrollX = 0
    this.scrollY = 0
    this.playheadBar = 1.0
    this.prevPlayheadBar = 1.0
    this.editCursorBar = 1.0
    this.animPhase = 0
    this.activeRecording = null
    this.recordingTakeCounter = 0

    // Timeline DAW state
    this.activeTool = "select" // select | razor | draw
    this.snapEnabled = true
    this.gridStepBars = 0.25
    this.loopEnabled = true
    this.loopStartBar = 1.0
    this.loopEndBar = 9.0
    this.followPlayhead = true
    this.metronomeEnabled = false
    this.beatsPerBar = 4
    this.beatUnit = 4
    this.totalBars = 32
    this.markers = []

    // Selection, hover & interaction state
    this.selectedTrackId = null
    this.selectedTrackIds = new Set()
    this.selectedClipIds = new Set()
    this.hoveredClipId = null
    this.hoveredClipRange = null
    this.clipSelection = null
    this.selectedMarkerId = null
    this.hoveredMarkerId = null
    this.hoveredMarkerDeleteId = null
    this.editingMarkerId = null
    this.hoveredNode = null
    this.dropPreview = null
    this.marqueeRect = null
    this.razorPreview = null
    this.tooltip = null
    this.interaction = null
    this.clipboardClips = []
    this.hScrollScale = 1
    this.zoomAnchorActive = false

    // Undo / Redo history stack
    this.undoStack = []
    this.redoStack = []
    this.maxHistory = 50
    this.persistTimer = null

    // Rendering & Audio subsystems
    this.scene = new TimelineScene(8192)
    this.canvas2dRenderer = new Canvas2dTimelineRenderer()
    this.webgpuRenderer = null
    this.webgl2Renderer = null
    this.activeBackend = "canvas2d"
    this.audioEngine = new TimelineAudioEngine()
    this.recorder = new TimelineRecorder()
    this.tracks = []

    // Real-time CRDT Sync state & Remote Peer presence cursors
    this.crdtHost = null
    this.clientNodeId = null
    this.remotePeers = new Map()
    this.crdtProjectState = { state_jsonb: { hlc: {} }, settings_jsonb: { timeline: {} } }
    this.lastSyncedSnapshot = { project: {}, tracks: new Map() }
  }

  connect() {
    this.isReady = true
    this.crdtHost = this.element.closest("[data-controller*='crdt-sync']")
    this.clientNodeId = this.crdtHost?.dataset?.crdtNodeId || null
    this.applyConfigValue()
    this.tracks = this.buildInitialTracks()
    if (this.tracks.length > 0) {
      this.selectedTrackId = this.tracks[0].id
      this.selectedTrackIds = new Set([ Number(this.tracks[0].id) ])
    }
    this.captureSyncedBaseline()

    this.webgpuCanvas = this.element.parentElement?.querySelector("[data-timeline-backend='webgpu']") || null
    this.webgl2Canvas = this.element.parentElement?.querySelector("[data-timeline-backend='webgl2']") || null
    this.vScrollerEl = document.getElementById("jaku-daw-timeline-vscroll")
    this.vScrollerSpacerEl = document.getElementById("jaku-daw-timeline-vscroll-spacer")
    this.hScrollerEl = document.getElementById("jaku-daw-timeline-hscroll")
    this.hScrollerSpacerEl = document.getElementById("jaku-daw-timeline-hscroll-spacer")
    this.clipInspectorEl = document.getElementById("jaku-daw-clip-inspector")
    this.markerModalEl = document.getElementById("jaku-marker-modal")

    this.initBackends()
    this.bindEvents()
    this.bindInspectorEvents()
    this.bindMarkerModalEvents()
    this.hydrateRemoteClipAssets()

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.resizeAndRender())
      this.resizeObserver.observe(this.element)
    }

    this.resizeAndRender()
    this.emitPlayheadPosition()
    this.emitCursorPosition()
    this.emitHistoryState()
    this.updateClipInspector()
    this.startLoop()
  }

  disconnect() {
    this.isReady = false
    this.unbindEvents()
    this.unbindInspectorEvents()
    this.unbindMarkerModalEvents()
    if (this.resizeObserver) this.resizeObserver.disconnect()
    if (this.rafId) cancelAnimationFrame(this.rafId)
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.webgpuRenderer?.destroy()
    this.webgl2Renderer?.destroy()
    this.recorder?.destroy()
    this.audioEngine?.destroy()
  }

  initBackends() {
    if (this.webgl2Canvas) {
      this.webgl2Renderer = new WebGl2TimelineRenderer(this.webgl2Canvas)
      this.webgl2Renderer.init(() => {
        this.syncBackendSurfaceVisibility()
        this.emitRendererStatus()
        this.renderFrame()
      })
    }

    if (this.webgpuCanvas) {
      this.webgpuRenderer = new WebGpuTimelineRenderer(this.webgpuCanvas)
      this.webgpuRenderer.init(() => {
        this.syncBackendSurfaceVisibility()
        this.emitRendererStatus()
        this.renderFrame()
      }).then(() => {
        if (!this.isReady) return
        this.resizeSurfaces()
        this.syncBackendSurfaceVisibility()
        this.emitRendererStatus()
        this.renderFrame()
      })
    }

    this.syncBackendSurfaceVisibility()
    this.emitRendererStatus()
  }

  resolveActiveBackend() {
    const requested = this.rendererValue || "webgpu"
    if (requested === "webgpu") {
      if (this.webgpuRenderer?.ready) return "webgpu"
      if (this.webgl2Renderer?.ready) return "webgl2"
      return "canvas2d"
    }
    if (requested === "webgl2") {
      if (this.webgl2Renderer?.ready) return "webgl2"
      return "canvas2d"
    }
    return "canvas2d"
  }

  syncBackendSurfaceVisibility() {
    this.activeBackend = this.resolveActiveBackend()
    this.element.dataset.activeBackend = this.activeBackend
    this.element.dataset.requestedBackend = this.rendererValue || "webgpu"

    if (this.webgpuCanvas) {
      this.webgpuCanvas.classList.toggle("hidden", this.activeBackend !== "webgpu")
    }
    if (this.webgl2Canvas) {
      this.webgl2Canvas.classList.toggle("hidden", this.activeBackend !== "webgl2")
    }
  }

  emitRendererStatus() {
    const requested = this.rendererValue || "webgpu"
    const actual = this.activeBackend
    let label = "CANVAS2D · CPU"

    if (requested === "webgpu") {
      if (actual === "webgpu") label = "WEBGPU · WGSL"
      else if (actual === "webgl2") label = "WEBGPU · GL2 FALLBACK"
      else label = "WEBGPU · 2D FALLBACK"
    } else if (requested === "webgl2") {
      label = actual === "webgl2" ? "WEBGL2 · GLSL3" : "WEBGL2 · 2D FALLBACK"
    } else {
      label = "CANVAS2D · CPU"
    }

    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:renderer-changed", {
        bubbles: true,
        detail: { renderer: requested, activeBackend: actual, label }
      })
    )
  }

  bindEvents() {
    this.boundResize = this.resizeAndRender.bind(this)
    this.boundThemeChanged = this.renderFrame.bind(this)
    this.boundContextLost = (e) => { e.preventDefault() }
    this.boundContextRestored = () => this.renderFrame()
    this.boundResetPlayhead = this.resetPlayhead.bind(this)
    this.boundAddTrack = this.onAddTrack.bind(this)
    this.boundRemoveTrack = this.onRemoveTrack.bind(this)
    this.boundDropClip = this.onDropClip.bind(this)
    this.boundDragPreview = this.onDragPreview.bind(this)
    this.boundDragLeave = this.onDragLeave.bind(this)
    this.boundExternalScroll = this.onExternalScroll.bind(this)
    this.boundVScrollerScroll = this.onVScrollerScroll.bind(this)
    this.boundHScrollerScroll = this.onHScrollerScroll.bind(this)
    this.boundCommand = this.onTimelineCommand.bind(this)
    this.boundAuditionSample = this.onAuditionSample.bind(this)
    this.boundMixerUpdated = this.onMixerTrackUpdated.bind(this)
    this.boundMixerSelected = this.onMixerTrackSelected.bind(this)
    this.boundMixerTracksSelected = this.onMixerTracksSelected.bind(this)
    this.boundMixerTrackRenamed = this.onMixerTrackRenamed.bind(this)
    this.boundCrdtReady = (e) => {
      if (e.detail?.nodeId) this.clientNodeId = e.detail.nodeId
    }
    this.boundCrdtRemoteDelta = (e) => this.onCrdtRemoteDelta(e.detail)
    this.boundCrdtRemoteTelemetry = (e) => this.onCrdtRemoteTelemetry(e.detail)
    this.boundCrdtPeerLeave = (e) => this.onCrdtPeerLeave(e.detail)

    window.addEventListener("resize", this.boundResize)
    window.addEventListener("workstation:theme-changed", this.boundThemeChanged)
    window.addEventListener("mixer:track-updated", this.boundMixerUpdated)
    window.addEventListener("mixer:track-selected", this.boundMixerSelected)
    window.addEventListener("mixer:tracks-selected", this.boundMixerTracksSelected)
    window.addEventListener("mixer:track-renamed", this.boundMixerTrackRenamed)

    if (this.crdtHost) {
      this.crdtHost.addEventListener("crdt:ready", this.boundCrdtReady)
      this.crdtHost.addEventListener("crdt:remote-delta", this.boundCrdtRemoteDelta)
      this.crdtHost.addEventListener("crdt:remote-telemetry", this.boundCrdtRemoteTelemetry)
      this.crdtHost.addEventListener("crdt:peer-leave", this.boundCrdtPeerLeave)
    }

    this.element.addEventListener("contextlost", this.boundContextLost)
    this.element.addEventListener("contextrestored", this.boundContextRestored)
    this.element.addEventListener("daw-timeline:reset-playhead", this.boundResetPlayhead)
    this.element.addEventListener("daw-timeline:add-track", this.boundAddTrack)
    this.element.addEventListener("daw-timeline:remove-track", this.boundRemoveTrack)
    this.element.addEventListener("daw-timeline:drop-clip", this.boundDropClip)
    this.element.addEventListener("daw-timeline:drag-preview", this.boundDragPreview)
    this.element.addEventListener("daw-timeline:drag-leave", this.boundDragLeave)
    this.element.addEventListener("daw-timeline:scroll-y", this.boundExternalScroll)
    this.element.addEventListener("daw-timeline:command", this.boundCommand)
    this.element.addEventListener("daw-timeline:audition-sample", this.boundAuditionSample)

    if (this.vScrollerEl) {
      this.vScrollerEl.addEventListener("scroll", this.boundVScrollerScroll, { passive: true })
    }
    if (this.hScrollerEl) {
      this.hScrollerEl.addEventListener("scroll", this.boundHScrollerScroll, { passive: true })
    }
  }

  unbindEvents() {
    window.removeEventListener("resize", this.boundResize)
    window.removeEventListener("workstation:theme-changed", this.boundThemeChanged)
    window.removeEventListener("mixer:track-updated", this.boundMixerUpdated)
    window.removeEventListener("mixer:track-selected", this.boundMixerSelected)
    window.removeEventListener("mixer:tracks-selected", this.boundMixerTracksSelected)
    window.removeEventListener("mixer:track-renamed", this.boundMixerTrackRenamed)

    if (this.crdtHost) {
      this.crdtHost.removeEventListener("crdt:ready", this.boundCrdtReady)
      this.crdtHost.removeEventListener("crdt:remote-delta", this.boundCrdtRemoteDelta)
      this.crdtHost.removeEventListener("crdt:remote-telemetry", this.boundCrdtRemoteTelemetry)
      this.crdtHost.removeEventListener("crdt:peer-leave", this.boundCrdtPeerLeave)
    }

    this.element.removeEventListener("contextlost", this.boundContextLost)
    this.element.removeEventListener("contextrestored", this.boundContextRestored)
    this.element.removeEventListener("daw-timeline:reset-playhead", this.boundResetPlayhead)
    this.element.removeEventListener("daw-timeline:add-track", this.boundAddTrack)
    this.element.removeEventListener("daw-timeline:remove-track", this.boundRemoveTrack)
    this.element.removeEventListener("daw-timeline:drop-clip", this.boundDropClip)
    this.element.removeEventListener("daw-timeline:drag-preview", this.boundDragPreview)
    this.element.removeEventListener("daw-timeline:drag-leave", this.boundDragLeave)
    this.element.removeEventListener("daw-timeline:scroll-y", this.boundExternalScroll)
    this.element.removeEventListener("daw-timeline:command", this.boundCommand)
    this.element.removeEventListener("daw-timeline:audition-sample", this.boundAuditionSample)

    if (this.vScrollerEl) {
      this.vScrollerEl.removeEventListener("scroll", this.boundVScrollerScroll)
    }
    if (this.hScrollerEl) {
      this.hScrollerEl.removeEventListener("scroll", this.boundHScrollerScroll)
    }
  }

  bindInspectorEvents() {
    if (!this.clipInspectorEl) return
    this.boundInspectorClick = (event) => {
      const btn = event.target.closest("[data-clip-inspector]")
      if (!btn) return
      const action = btn.dataset.clipInspector
      if (action === "loop") this.toggleSelectedClipsLoop()
      else if (action === "mute") this.toggleSelectedClipsMute()
      else if (action === "split") {
        if (this.hasActiveClipRange()) this.splitSelectedClipRange()
        else this.splitSelectedClipsAtPlayhead()
      } else if (action === "crop") {
        this.cropClipToSelectedRange()
      } else if (action === "duplicate") {
        if (this.hasActiveClipRange()) this.duplicateSelectedClipRange()
        else this.duplicateSelectedClips()
      } else if (action === "delete") {
        if (this.hasActiveClipRange()) this.deleteSelectedClipRange()
        else this.deleteSelectedClips()
      } else if (action === "close") {
        this.selectedClipIds.clear()
        this.clipSelection = null
        this.updateClipInspector()
        this.renderFrame()
      }
    }
    this.boundInspectorInput = (event) => {
      if (event.target.dataset.clipInspector !== "gain") return
      const db = Number(event.target.value)
      const clip = this.getPrimarySelectedClip()
      if (!clip) return
      clip.gainDb = db
      this.updateClipInspector()
      this.renderFrame()
      this.schedulePersist()
    }
    this.clipInspectorEl.addEventListener("click", this.boundInspectorClick)
    this.clipInspectorEl.addEventListener("input", this.boundInspectorInput)
  }

  unbindInspectorEvents() {
    if (!this.clipInspectorEl) return
    this.clipInspectorEl.removeEventListener("click", this.boundInspectorClick)
    this.clipInspectorEl.removeEventListener("input", this.boundInspectorInput)
  }

  bindMarkerModalEvents() {
    if (!this.markerModalEl) return
    this.markerModalForm = this.markerModalEl.querySelector("#jaku-marker-modal-form")
    this.markerModalLabelInput = this.markerModalEl.querySelector("[data-marker-modal='label']")
    this.markerModalBarInput = this.markerModalEl.querySelector("[data-marker-modal='bar']")
    this.markerModalBarPreview = this.markerModalEl.querySelector("[data-marker-modal='barPreview']")
    this.markerModalColorButtons = Array.from(this.markerModalEl.querySelectorAll("[data-marker-color]"))
    this.markerModalSelectedColor = MARKER_PALETTE[0]

    this.boundMarkerModalClick = (event) => {
      // Backdrop click closes dialog cleanly
      if (event.target === this.markerModalEl) {
        this.closeMarkerModal()
        return
      }
      const colorBtn = event.target.closest("[data-marker-color]")
      if (colorBtn) {
        this.setMarkerModalColor(colorBtn.dataset.markerColor)
        return
      }
      const actionBtn = event.target.closest("[data-marker-modal]")
      if (!actionBtn) return
      const action = actionBtn.dataset.markerModal
      if (action === "close" || action === "cancel") {
        this.closeMarkerModal()
      } else if (action === "delete") {
        if (this.editingMarkerId) {
          this.deleteMarkerById(this.editingMarkerId)
        }
        this.closeMarkerModal()
      }
    }

    this.boundMarkerModalBarInput = () => {
      if (!this.markerModalBarInput || !this.markerModalBarPreview) return
      const barVal = Math.max(1.0, Number(this.markerModalBarInput.value) || 1.0)
      this.markerModalBarPreview.textContent = formatBarBeat(barVal, this.beatsPerBar)
    }

    this.boundMarkerModalSubmit = (event) => {
      event.preventDefault()
      const idx = this.markers.findIndex((m) => m.id === this.editingMarkerId)
      if (idx === -1) {
        this.closeMarkerModal()
        return
      }
      const rawLabel = (this.markerModalLabelInput?.value || "").trim()
      const nextLabel = (rawLabel || this.markers[idx].label || "Marker").slice(0, 40)
      const rawBar = Number(this.markerModalBarInput?.value)
      const nextBar = Number.isFinite(rawBar) && rawBar >= 1.0 ? Number(rawBar.toFixed(4)) : this.markers[idx].bar
      const nextColor = this.markerModalSelectedColor || this.markers[idx].color || MARKER_PALETTE[0]

      this.pushUndoSnapshot()
      this.markers[idx].label = nextLabel
      this.markers[idx].bar = nextBar
      this.markers[idx].color = nextColor
      this.markers.sort((a, b) => a.bar - b.bar)
      this.selectedMarkerId = this.markers.find((m) => m.id === this.editingMarkerId)?.id || null
      this.ensureHorizonForBar(nextBar)
      this.setEditCursorBar(nextBar)
      this.closeMarkerModal()
      this.schedulePersist()
    }

    this.boundMarkerModalClose = () => {
      this.editingMarkerId = null
    }

    this.markerModalEl.addEventListener("click", this.boundMarkerModalClick)
    this.markerModalEl.addEventListener("close", this.boundMarkerModalClose)
    this.markerModalBarInput?.addEventListener("input", this.boundMarkerModalBarInput)
    this.markerModalForm?.addEventListener("submit", this.boundMarkerModalSubmit)
  }

  unbindMarkerModalEvents() {
    if (!this.markerModalEl) return
    this.markerModalEl.removeEventListener("click", this.boundMarkerModalClick)
    this.markerModalEl.removeEventListener("close", this.boundMarkerModalClose)
    this.markerModalBarInput?.removeEventListener("input", this.boundMarkerModalBarInput)
    this.markerModalForm?.removeEventListener("submit", this.boundMarkerModalSubmit)
  }

  setMarkerModalColor(hex) {
    this.markerModalSelectedColor = hex || MARKER_PALETTE[0]
    ;(this.markerModalColorButtons || []).forEach((btn) => {
      const active = (btn.dataset.markerColor || "").toLowerCase() === this.markerModalSelectedColor.toLowerCase()
      btn.setAttribute("aria-checked", active ? "true" : "false")
    })
  }

  openMarkerModal(marker) {
    if (!marker || !this.markerModalEl) return
    this.editingMarkerId = marker.id
    this.selectedMarkerId = marker.id
    this.selectedClipIds.clear()
    this.updateClipInspector()

    if (this.markerModalLabelInput) this.markerModalLabelInput.value = marker.label || ""
    if (this.markerModalBarInput) this.markerModalBarInput.value = String(Number(marker.bar || 1.0))
    if (this.markerModalBarPreview) this.markerModalBarPreview.textContent = formatBarBeat(marker.bar || 1.0, this.beatsPerBar)
    this.setMarkerModalColor(marker.color || MARKER_PALETTE[0])

    if (!this.markerModalEl.open) {
      if (typeof this.markerModalEl.showModal === "function") {
        this.markerModalEl.showModal()
      } else {
        this.markerModalEl.setAttribute("open", "")
      }
    }
    this.renderFrame()
    requestAnimationFrame(() => {
      this.markerModalLabelInput?.focus()
      this.markerModalLabelInput?.select()
    })
  }

  closeMarkerModal() {
    this.editingMarkerId = null
    if (!this.markerModalEl) return
    if (this.markerModalEl.open) {
      if (typeof this.markerModalEl.close === "function") {
        this.markerModalEl.close()
      } else {
        this.markerModalEl.removeAttribute("open")
      }
    }
  }

  deleteMarkerByIndex(index) {
    if (typeof index !== "number" || index < 0 || index >= this.markers.length) return false
    const removed = this.markers[index]
    this.pushUndoSnapshot()
    this.markers.splice(index, 1)
    if (removed && this.selectedMarkerId === removed.id) this.selectedMarkerId = null
    if (removed && this.hoveredMarkerId === removed.id) this.hoveredMarkerId = null
    if (removed && this.hoveredMarkerDeleteId === removed.id) this.hoveredMarkerDeleteId = null
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  deleteMarkerById(markerId) {
    if (!markerId) return false
    const idx = this.markers.findIndex((m) => m.id === markerId)
    if (idx === -1) return false
    return this.deleteMarkerByIndex(idx)
  }

  // Stimulus Value Observers
  projectUuidValueChanged(value, previousValue) {
    if (!this.isReady) return
    if (!previousValue || !value || value === previousValue) return
    this.reloadProjectState()
  }

  reloadProjectState() {
    this.isReloadingProject = true
    try {
      if (this.persistTimer) {
        clearTimeout(this.persistTimer)
        this.persistTimer = null
      }
      this.audioEngine?.stopAllPlayback()
      this.activeRecording = null
      this.interaction = null
      this.marqueeRect = null
      this.razorPreview = null
      this.dropPreview = null
      this.tooltip = null
      this.playheadBar = 1.0
      this.prevPlayheadBar = 1.0
      this.editCursorBar = 1.0
      this.scrollX = 0
      this.scrollY = 0
      this.selectedClipIds = new Set()
      this.clipSelection = null
      this.selectedMarkerId = null
      this.hoveredClipId = null
      this.hoveredClipRange = null
      this.hoveredMarkerId = null
      this.hoveredMarkerDeleteId = null
      this.editingMarkerId = null
      this.hoveredNode = null
      this.undoStack = []
      this.redoStack = []
      this.remotePeers = new Map()
      this.crdtHost = this.element.closest("[data-controller*='crdt-sync']")
      this.clientNodeId = this.crdtHost?.dataset?.crdtNodeId || null

      this.applyConfigValue()
      this.tracks = this.buildInitialTracks()
      if (this.tracks.length > 0) {
        this.selectedTrackId = this.tracks[0].id
        this.selectedTrackIds = new Set([ Number(this.tracks[0].id) ])
      } else {
        this.selectedTrackId = null
        this.selectedTrackIds = new Set()
      }
      this.captureSyncedBaseline()
      this.hydrateRemoteClipAssets()
      this.resizeAndRender()
      this.syncScrollerGeometry()
      this.emitPlayheadPosition()
      this.emitCursorPosition()
      this.emitHistoryState()
      this.updateClipInspector()
    } finally {
      this.isReloadingProject = false
    }
  }

  rendererValueChanged() {
    if (!this.isReady) return
    this.resizeSurfaces()
    this.syncBackendSurfaceVisibility()
    this.emitRendererStatus()
    this.emitPlayheadPosition()
    this.renderFrame()
  }

  zoomValueChanged(value, previousValue) {
    if (!this.isReady) return
    const nextZoom = clampZoom(value)
    if (!this.zoomAnchorActive && previousValue && Number.isFinite(previousValue) && previousValue > 0 && Math.abs(previousValue - nextZoom) > 1e-6) {
      const { width } = this.viewportSize()
      const playheadX = barToX(this.playheadBar, previousValue, this.scrollX)
      const anchorX = playheadX >= 0 && playheadX <= width ? playheadX : width * 0.5
      const anchorBar = xToBar(anchorX, previousValue, this.scrollX)
      const nextScrollX = Math.max(0, (anchorBar - 1.0) * pixelsPerBar(nextZoom) - anchorX)
      this.scrollX = nextScrollX
    }
    this.ensureHorizonForScroll(this.scrollX)
    this.syncScrollerGeometry()
    this.emitPlayheadPosition()
    this.renderFrame()
  }

  autoLanesValueChanged() {
    if (!this.isReady) return
    this.renderFrame()
  }

  playingValueChanged() {
    this.lastTickTime = performance.now()
    const remotePlayheadRaw = this.element.dataset.dawTimelineRemotePlayheadBar
    const hasRemotePlayhead = remotePlayheadRaw !== undefined
    const remotePlayheadBar = hasRemotePlayhead ? Math.max(1.0, Number(remotePlayheadRaw) || 1.0) : null
    if (hasRemotePlayhead) {
      delete this.element.dataset.dawTimelineRemotePlayheadBar
    }

    if (!this.playingValue) {
      this.audioEngine.stopAllPlayback()
      if (this.isReady && remotePlayheadBar !== null) {
        this.playheadBar = Number(remotePlayheadBar.toFixed(4))
        this.prevPlayheadBar = this.playheadBar
        this.ensureHorizonForBar(this.playheadBar)
        this.emitPlayheadPosition()
        this.renderFrame()
      }
    } else {
      if (this.isReady && this.activeRecording === null) {
        const startBar = remotePlayheadBar !== null ? Number(remotePlayheadBar.toFixed(4)) : this.editCursorBar
        this.playheadBar = startBar
        this.prevPlayheadBar = startBar
        this.ensureHorizonForBar(this.playheadBar)
        if (this.followPlayhead) this.ensurePlayheadVisible()
        this.emitPlayheadPosition()
        this.renderFrame()
      }
      this.audioEngine.ensureContext()
    }
  }

  bpmValueChanged() {
    if (!this.isReady || this.isReloadingProject) return
    if (this.element.dataset.dawTimelineRemoteBpm === "true") {
      delete this.element.dataset.dawTimelineRemoteBpm
      this.lastSyncedSnapshot.project.bpm = this.bpmValue
      this.emitPlayheadPosition()
      return
    }
    this.emitPlayheadPosition()
    this.schedulePersist()
  }

  applyConfigValue() {
    const cfg = this.hasConfigValue && this.configValue ? this.configValue : {}
    if (typeof cfg.loop_enabled === "boolean") this.loopEnabled = cfg.loop_enabled
    if (Number(cfg.loop_start_bar) >= 1) this.loopStartBar = Number(cfg.loop_start_bar)
    if (Number(cfg.loop_end_bar) > this.loopStartBar) this.loopEndBar = Number(cfg.loop_end_bar)
    if (typeof cfg.snap_enabled === "boolean") this.snapEnabled = cfg.snap_enabled
    if (Number(cfg.grid_step_bars) > 0) this.gridStepBars = Number(cfg.grid_step_bars)
    if (typeof cfg.follow_playhead === "boolean") this.followPlayhead = cfg.follow_playhead
    if (typeof cfg.metronome_enabled === "boolean") this.metronomeEnabled = cfg.metronome_enabled
    if (Number(cfg.total_bars) >= 8) this.totalBars = Number(cfg.total_bars)
    if (Number(cfg.time_signature_numerator) >= 2) this.beatsPerBar = Number(cfg.time_signature_numerator)
    if (Number(cfg.time_signature_denominator) >= 2) this.beatUnit = Number(cfg.time_signature_denominator)
    if (Array.isArray(cfg.markers)) {
      this.markers = cfg.markers.map((m, idx) => ({
        id: m.id || `marker_${idx + 1}`,
        bar: Math.max(1.0, Number(m.bar) || 1.0),
        label: String(m.label || `M${idx + 1}`),
        color: m.color || MARKER_PALETTE[idx % MARKER_PALETTE.length]
      }))
    }
  }

  buildInitialTracks() {
    if (!this.hasTracksValue || !Array.isArray(this.tracksValue)) return []

    return this.tracksValue.map((t, idx) => {
      const kind = t.kind || "audio"
      const style = TRACK_STYLES[kind] || TRACK_STYLES.audio
      const num = String(t.number || idx + 1).padStart(2, "0")
      const rawClips = Array.isArray(t.clips)
        ? t.clips.map((c, cIdx) => {
            const clipKind = c.kind || kind
            const clipStyle = TRACK_STYLES[clipKind] || style
            const startBar = Math.max(1.0, Number(c.start_bar ?? c.startBar ?? 1.0))
            const lengthBars = Math.max(
              0.0625,
              Number(c.length_bars ?? c.lengthBars ?? (c.endBar ? Number(c.endBar) - startBar : 2.0))
            )
            return {
              id: c.id || `track_${t.id || idx + 1}_clip_${cIdx + 1}`,
              title: c.title || `${clipKind.toUpperCase()} STEM ${num}`,
              kind: clipKind,
              startBar,
              lengthBars,
              sourceOffsetBars: Math.max(0, Number(c.source_offset_bars ?? c.sourceOffsetBars ?? 0)),
              naturalLengthBars: c.natural_length_bars ? Number(c.natural_length_bars) : lengthBars,
              fadeInBars: Math.max(0, Number(c.fade_in_bars ?? c.fadeInBars ?? 0)),
              fadeOutBars: Math.max(0, Number(c.fade_out_bars ?? c.fadeOutBars ?? 0)),
              gainDb: Number(c.gain_db ?? c.gainDb ?? 0),
              muted: Boolean(c.muted),
              loopEnabled: Boolean(c.loop_enabled ?? c.loopEnabled),
              color: c.color || "cyan",
              soundLibraryItemId: c.sound_library_item_id || c.soundLibraryItemId || null,
              url: c.url || null,
              waveStyle: c.wave_style || t.wave_style || clipStyle.waveStyle,
              tint: clipStyle.tint,
              bg: clipStyle.bg,
              border: clipStyle.border,
              peaks: null,
              audioBuffer: null,
              midiNotes: null
            }
          })
        : []

      const automation = Array.isArray(t.automation) && t.automation.length > 0
        ? t.automation.map((pt) => ({
            bar: Math.max(1.0, Number(pt.bar) || 1.0),
            value: Math.max(0.0, Math.min(1.0, Number(pt.value) ?? 0.5))
          }))
        : [
            { bar: 1.25, value: 0.45 },
            { bar: 2.95, value: 0.65 },
            { bar: 4.85, value: 0.50 },
            { bar: 6.75, value: 0.68 }
          ]

      return {
        id: Number(t.id) || (idx + 1),
        uuid: t.uuid || null,
        number: num,
        state_jsonb: t.state_jsonb || { hlc: {} },
        input_routing_jsonb: {},
        name: t.name || `${num}. ${kind.toUpperCase()} Track`,
        kind,
        gainDb: Number(t.gain_db ?? 0),
        pan: Number(t.pan ?? 0),
        muted: Boolean(t.muted),
        soloed: Boolean(t.soloed),
        armed: Boolean(t.armed),
        waveStyle: t.wave_style || style.waveStyle,
        clips: rawClips,
        automation
      }
    })
  }

  hydrateRemoteClipAssets() {
    this.tracks.forEach((track) => {
      track.clips.forEach((clip) => {
        if (clip.url) {
          this.loadClipMedia(clip, { resizeToNatural: false })
        }
      })
    })
  }

  async loadClipMedia(clip, { resizeToNatural = true } = {}) {
    if (!clip || !clip.url) return
    if (clip.kind === "midi") {
      const parsed = await this.audioEngine.loadMidiAsset(clip.url, this.beatsPerBar)
      if (!parsed || !this.isReady) return
      clip.midiNotes = parsed.notes
      clip.midiMinPitch = parsed.minPitch
      clip.midiMaxPitch = parsed.maxPitch
      clip.naturalLengthBars = parsed.durationBars
      if (resizeToNatural && !clip.userResized) {
        clip.lengthBars = Math.max(0.5, parsed.durationBars)
        this.ensureTotalBarsForClip(clip)
      }
      this.updateClipInspector()
      this.renderFrame()
      this.schedulePersist()
    } else {
      const asset = await this.audioEngine.loadAudioAsset(clip.url)
      if (!asset || !this.isReady) return
      clip.audioBuffer = asset.buffer
      clip.peaks = asset.peaks
      const naturalBars = this.audioEngine.computeNaturalLengthBars(asset.durationSec, this.bpmValue, this.beatsPerBar)
      clip.naturalLengthBars = naturalBars
      if (resizeToNatural && !clip.userResized) {
        clip.lengthBars = Math.max(0.25, naturalBars)
        this.ensureTotalBarsForClip(clip)
      }
      this.updateClipInspector()
      this.renderFrame()
      this.schedulePersist()
    }
  }

  ensureHorizonForBar(targetBar) {
    const safeBar = Math.max(1, Number(targetBar) || 1)
    const { width } = this.viewportSize()
    const ppb = pixelsPerBar(this.zoomValue)
    const visibleBars = width / Math.max(0.0001, ppb)
    const bufferBars = Math.max(16, Math.ceil(visibleBars * 0.5))
    const needed = Math.ceil(safeBar + bufferBars)
    if (needed > this.totalBars) {
      this.totalBars = needed
      this.syncScrollerGeometry()
    }
  }

  ensureHorizonForScroll(scrollX = this.scrollX) {
    const { width } = this.viewportSize()
    const ppb = pixelsPerBar(this.zoomValue)
    const visibleBars = width / Math.max(0.0001, ppb)
    const rightBar = xToBar(width, this.zoomValue, scrollX)
    if (rightBar > this.totalBars - Math.max(8, visibleBars * 0.25)) {
      this.totalBars = Math.max(this.totalBars, Math.ceil(rightBar + Math.max(16, visibleBars * 0.5)))
    }
  }

  ensureTotalBarsForClip(clip) {
    this.ensureHorizonForBar(clip.startBar + clip.lengthBars)
  }

  // Geometry & Scrolling
  viewportSize() {
    const dpr = window.devicePixelRatio || 1
    const width = (this.element.width / dpr) || this.element.clientWidth || 1
    const height = (this.element.height / dpr) || this.element.clientHeight || 1
    return { width, height, dpr }
  }

  resizeSurfaces() {
    const dpr = window.devicePixelRatio || 1
    const rect = this.element.getBoundingClientRect()
    const pixelW = Math.max(1, Math.floor(rect.width * dpr))
    const pixelH = Math.max(1, Math.floor(rect.height * dpr))

    if (this.element.width !== pixelW || this.element.height !== pixelH) {
      this.element.width = pixelW
      this.element.height = pixelH
    }
    this.webgpuRenderer?.resize(pixelW, pixelH)
    this.webgl2Renderer?.resize(pixelW, pixelH)
  }

  resizeAndRender() {
    this.resizeSurfaces()
    this.syncScrollerGeometry()
    this.emitPlayheadPosition()
    this.renderFrame()
  }

  maxScrollY() {
    const { height } = this.viewportSize()
    const viewportH = Math.max(0, height - this.rulerHeight)
    const contentH = this.tracks.length * this.laneHeight
    return Math.max(0, contentH - viewportH)
  }

  maxScrollX() {
    const { width } = this.viewportSize()
    const contentW = this.totalBars * pixelsPerBar(this.zoomValue)
    return Math.max(0, contentW - width)
  }

  syncScrollerGeometry() {
    this.ensureHorizonForScroll(this.scrollX || 0)
    const contentH = this.tracks.length * this.laneHeight
    const rawContentW = Math.ceil(this.totalBars * pixelsPerBar(this.zoomValue))
    const maxDomW = 1000000
    this.hScrollScale = rawContentW > maxDomW ? rawContentW / maxDomW : 1
    const spacerW = Math.max(1, Math.round(rawContentW / this.hScrollScale))

    if (this.vScrollerSpacerEl) {
      this.vScrollerSpacerEl.style.height = `${contentH}px`
    }
    if (this.hScrollerSpacerEl) {
      this.hScrollerSpacerEl.style.width = `${spacerW}px`
    }

    const clampedY = Math.max(0, Math.min(this.maxScrollY(), this.scrollY || 0))
    const clampedX = Math.max(0, this.scrollX || 0)
    this.scrollY = clampedY
    this.scrollX = clampedX

    if (this.vScrollerEl && Math.abs(this.vScrollerEl.scrollTop - clampedY) > 0.5) {
      this.syncingVScroller = true
      this.vScrollerEl.scrollTop = clampedY
      this.syncingVScroller = false
    }
    const domScrollLeft = clampedX / this.hScrollScale
    if (this.hScrollerEl && Math.abs(this.hScrollerEl.scrollLeft - domScrollLeft) > 0.5) {
      this.syncingHScroller = true
      this.hScrollerEl.scrollLeft = domScrollLeft
      this.syncingHScroller = false
    }
  }

  setScrollY(nextScrollY, { emit = true, syncScroller = true } = {}) {
    const clamped = Math.max(0, Math.min(this.maxScrollY(), nextScrollY || 0))
    const changed = Math.abs(clamped - (this.scrollY || 0)) > 0.25
    this.scrollY = clamped

    if (syncScroller && this.vScrollerEl && Math.abs(this.vScrollerEl.scrollTop - clamped) > 0.5) {
      this.syncingVScroller = true
      this.vScrollerEl.scrollTop = clamped
      this.syncingVScroller = false
    }

    if (changed) this.renderFrame()
    if (emit && changed) {
      this.element.dispatchEvent(
        new CustomEvent("daw-timeline:scrolled", { bubbles: true, detail: { scrollTop: clamped } })
      )
    }
  }

  setScrollX(nextScrollX, { syncScroller = true } = {}) {
    const clamped = Math.max(0, Number(nextScrollX) || 0)
    const changed = Math.abs(clamped - (this.scrollX || 0)) > 0.25
    this.scrollX = clamped

    const prevTotalBars = this.totalBars
    this.ensureHorizonForScroll(clamped)
    if (this.totalBars !== prevTotalBars) {
      this.syncScrollerGeometry()
    } else if (syncScroller && this.hScrollerEl) {
      const domScrollLeft = clamped / (this.hScrollScale || 1)
      if (Math.abs(this.hScrollerEl.scrollLeft - domScrollLeft) > 0.5) {
        this.syncingHScroller = true
        this.hScrollerEl.scrollLeft = domScrollLeft
        this.syncingHScroller = false
      }
    }

    if (changed) {
      this.emitPlayheadPosition()
      this.renderFrame()
    }
  }

  onExternalScroll(event) {
    const scrollTop = Number(event.detail?.scrollTop) || 0
    this.setScrollY(scrollTop, { emit: false, syncScroller: true })
  }

  onVScrollerScroll() {
    if (this.syncingVScroller || !this.vScrollerEl) return
    this.setScrollY(this.vScrollerEl.scrollTop, { emit: true, syncScroller: false })
  }

  onHScrollerScroll() {
    if (this.syncingHScroller || !this.hScrollerEl) return
    const nextX = this.hScrollerEl.scrollLeft * (this.hScrollScale || 1)
    const nearRightEdge = this.hScrollerEl.scrollLeft + this.hScrollerEl.clientWidth >= this.hScrollerEl.scrollWidth - 24
    if (nearRightEdge) {
      const { width } = this.viewportSize()
      const visibleBars = width / Math.max(0.0001, pixelsPerBar(this.zoomValue))
      this.totalBars += Math.max(16, Math.ceil(visibleBars * 0.75))
      this.syncScrollerGeometry()
    }
    this.setScrollX(nextX, { syncScroller: false })
  }

  // Main Playback & Render Loop
  startLoop() {
    this.lastTickTime = performance.now()
    const step = (now) => {
      const dt = Math.min(0.1, Math.max(0, (now - this.lastTickTime) / 1000))
      this.lastTickTime = now

      if (this.playingValue) {
        this.prevPlayheadBar = this.playheadBar
        const barsPerSec = (this.bpmValue / 60.0) / this.beatsPerBar
        this.playheadBar += barsPerSec * dt

        if (this.loopEnabled && this.loopEndBar > this.loopStartBar && this.playheadBar >= this.loopEndBar) {
          this.playheadBar = this.loopStartBar + ((this.playheadBar - this.loopEndBar) % (this.loopEndBar - this.loopStartBar))
        } else {
          this.ensureHorizonForBar(this.playheadBar)
        }

        if (this.activeRecording) {
          const recEnd = Math.max(this.activeRecording.startBar + 0.06, this.playheadBar)
          if (recEnd > this.activeRecording.endBar) {
            this.activeRecording.endBar = Number(recEnd.toFixed(4))
          }
          if (now - this.activeRecording.lastSampleMs >= 28) {
            this.activeRecording.lastSampleMs = now
            this.activeRecording.livePeaks.push(this.recorder.getLivePeak())
            if (this.activeRecording.livePeaks.length > 512) {
              this.activeRecording.livePeaks.shift()
            }
          }
        }

        if (this.followPlayhead) {
          this.ensurePlayheadVisible()
        }

        this.animPhase += dt * 5.0
        this.audioEngine.syncPlayback({
          playing: true,
          playheadBar: this.playheadBar,
          prevBar: this.prevPlayheadBar,
          bpm: this.bpmValue,
          beatsPerBar: this.beatsPerBar,
          tracks: this.tracks,
          autoLanes: this.autoLanesValue,
          metronomeEnabled: this.metronomeEnabled
        })

        this.emitPlayheadPosition()
        this.renderFrame()
      }

      this.rafId = requestAnimationFrame(step)
    }
    this.rafId = requestAnimationFrame(step)
  }

  ensurePlayheadVisible() {
    const { width } = this.viewportSize()
    const px = barToX(this.playheadBar, this.zoomValue, this.scrollX)
    const margin = Math.min(80, width * 0.15)
    if (px > width - margin) {
      this.setScrollX(this.scrollX + (px - width * 0.25))
    } else if (px < 0) {
      this.setScrollX(Math.max(0, this.scrollX + px - margin))
    }
  }

  resetPlayhead() {
    if (this.activeRecording) {
      this.stopRecording()
    }
    this.setPlayheadBar(1.0)
    this.setScrollX(0)
    this.audioEngine.stopAllPlayback()
  }

  setPlayheadBar(nextBar, { autoScroll = false } = {}) {
    const clamped = Math.max(1.0, Number(nextBar) || 1.0)
    this.playheadBar = Number(clamped.toFixed(4))
    this.ensureHorizonForBar(this.playheadBar)
    if (autoScroll) this.ensurePlayheadVisible()
    this.emitPlayheadPosition()
    this.renderFrame()
  }

  // Edit / Click Cursor — moves Playhead along with it when stopped,
  // but NEVER moves or jitters the running Playhead while audio is playing!
  setEditCursorBar(nextBar, { autoScroll = false } = {}) {
    const clamped = Math.max(1.0, Number(nextBar) || 1.0)
    this.editCursorBar = Number(clamped.toFixed(4))
    const isAudioPlaying = this.playingValue || this.activeRecording !== null
    if (!isAudioPlaying) {
      this.playheadBar = this.editCursorBar
    }
    this.ensureHorizonForBar(this.editCursorBar)
    if (autoScroll) {
      const { width } = this.viewportSize()
      const cx = barToX(this.editCursorBar, this.zoomValue, this.scrollX)
      const margin = Math.min(80, width * 0.15)
      if (cx > width - margin) this.setScrollX(this.scrollX + (cx - width * 0.25))
      else if (cx < 0) this.setScrollX(Math.max(0, this.scrollX + cx - margin))
    }
    this.emitCursorPosition()
    if (!isAudioPlaying) {
      this.emitPlayheadPosition()
    }
    this.renderFrame()
  }

  emitCursorPosition() {
    const barBeat = formatBarBeat(this.editCursorBar, this.beatsPerBar)
    const detailedPos = formatDetailedPosition(this.editCursorBar, this.beatsPerBar)
    const timecode = formatTimecode(barToSeconds(this.editCursorBar, this.bpmValue, this.beatsPerBar))

    this.element.dataset.editCursorBar = String(this.editCursorBar)
    this.element.dataset.editCursorLabel = barBeat

    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:cursor", {
        bubbles: true,
        detail: { bar: this.editCursorBar, barBeat, detailedPos, timecode }
      })
    )
  }

  emitPlayheadPosition() {
    const { width } = this.viewportSize()
    const rawX = barToX(this.playheadBar, this.zoomValue, this.scrollX)
    const x = Number(rawX.toFixed(2))
    const visible = rawX >= -4 && rawX <= width + 4
    const barBeat = formatBarBeat(this.playheadBar, this.beatsPerBar)
    const detailedPos = formatDetailedPosition(this.playheadBar, this.beatsPerBar)
    const timecode = formatTimecode(barToSeconds(this.playheadBar, this.bpmValue, this.beatsPerBar))

    this.element.dataset.playheadBar = String(this.playheadBar)
    this.element.dataset.playheadLabel = barBeat
    this.element.dataset.editCursorBar = String(this.editCursorBar)

    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:tick", {
        bubbles: true,
        detail: { x, visible, bar: this.playheadBar, barBeat, detailedPos, timecode }
      })
    )
  }

  // Pointer Interactions: Separate Edit Cursor & Playhead, Clips, Trims, Fades, Razor, Draw, Loop, Markers, Automation
  buildHitState() {
    return {
      rulerHeight: this.rulerHeight,
      laneHeight: this.laneHeight,
      zoom: this.zoomValue,
      scrollX: this.scrollX,
      scrollY: this.scrollY,
      tracks: this.tracks,
      autoLanes: this.autoLanesValue,
      loopStartBar: this.loopStartBar,
      loopEndBar: this.loopEndBar,
      markers: this.markers,
      selectedClipIds: this.selectedClipIds,
      hoveredMarkerId: this.hoveredMarkerId,
      selectedMarkerId: this.selectedMarkerId,
      clipSelection: this.clipSelection,
      playheadBar: this.playheadBar
    }
  }

  pointerCoords(event) {
    const rect = this.element.getBoundingClientRect()
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    }
  }

  onPointerDown(event) {
    if (event.button === 1) {
      // Middle-click drag pans viewport horizontally & vertically
      event.preventDefault()
      this.interaction = {
        type: "pan",
        startClientX: event.clientX,
        startClientY: event.clientY,
        origScrollX: this.scrollX,
        origScrollY: this.scrollY
      }
      this.element.style.cursor = "grabbing"
      return
    }
    if (event.button !== 0) return

    const { x, y } = this.pointerCoords(event)
    const hit = hitTestTimeline(x, y, this.buildHitState())
    const ppb = pixelsPerBar(this.zoomValue)
    const rawBar = xToBar(x, this.zoomValue, this.scrollX)

    // 0. Golden Playhead Handle in Top Ruler -> Explicit Playhead Scrub
    if (hit.kind === "playhead-handle") {
      const targetBar = event.shiftKey
        ? snapBar(rawBar, { snapEnabled: true, gridStepBars: this.gridStepBars, ppb }).bar
        : Number(rawBar.toFixed(4))
      this.setPlayheadBar(targetBar)
      this.emitTimelineTelemetry({
        cursor_bar: this.playheadBar,
        transport: { playhead_bar: this.playheadBar }
      })
      this.interaction = { type: "scrub-playhead" }
      this.tooltip = {
        x,
        y: this.rulerHeight + 18,
        text: `PLAYHEAD ${formatDetailedPosition(this.playheadBar, this.beatsPerBar)} · ${formatTimecode(barToSeconds(this.playheadBar, this.bpmValue, this.beatsPerBar))}`
      }
      this.renderFrame()
      return
    }

    // 1. Loop Brace Resize / Move in Top Ruler
    if (hit.kind === "loop-start" || hit.kind === "loop-end" || hit.kind === "loop-body") {
      this.selectedMarkerId = null
      this.interaction = {
        type: hit.kind,
        startBar: rawBar,
        clickRawBar: Number(rawBar.toFixed(4)),
        startClientX: event.clientX,
        startClientY: event.clientY,
        origLoopStart: this.loopStartBar,
        origLoopEnd: this.loopEndBar,
        moved: false
      }
      return
    }

    // 2A. Arrangement Marker Inline Delete Button Click
    if (hit.kind === "marker-delete") {
      this.deleteMarkerByIndex(hit.markerIndex)
      return
    }

    // 2B. Arrangement Marker Flag Click -> Select, Place Edit Cursor & Allow Dragging Marker (never jitters running playhead!)
    if (hit.kind === "marker") {
      this.selectedMarkerId = hit.marker.id
      this.selectedClipIds.clear()
      this.updateClipInspector()
      this.setEditCursorBar(hit.marker.bar)
      this.interaction = {
        type: "marker-drag",
        markerIndex: hit.markerIndex,
        markerId: hit.marker.id,
        origBar: hit.marker.bar,
        moved: false
      }
      return
    }

    // Clear selected marker when interacting anywhere else
    if (this.selectedMarkerId !== null) {
      this.selectedMarkerId = null
    }

    // 3. Top Ruler -> Normal click moves Edit Cursor independently (zero playhead jitter!); Shift+Click scrubs Playhead!
    if (hit.kind === "ruler") {
      if (event.shiftKey) {
        const targetBar = Number(rawBar.toFixed(4))
        this.setPlayheadBar(targetBar)
        this.emitTimelineTelemetry({
          cursor_bar: this.playheadBar,
          transport: { playhead_bar: this.playheadBar }
        })
        this.interaction = { type: "scrub-playhead" }
        this.tooltip = {
          x,
          y: this.rulerHeight + 18,
          text: `PLAYHEAD ${formatDetailedPosition(this.playheadBar, this.beatsPerBar)} · ${formatTimecode(barToSeconds(this.playheadBar, this.bpmValue, this.beatsPerBar))}`
        }
      } else {
        const targetBar = Number(rawBar.toFixed(4))
        this.setEditCursorBar(targetBar)
        this.emitTimelineTelemetry({
          cursor_bar: this.editCursorBar
        })
        this.interaction = { type: "scrub-edit-cursor" }
        this.tooltip = {
          x,
          y: this.rulerHeight + 18,
          text: `CURSOR ${formatDetailedPosition(this.editCursorBar, this.beatsPerBar)} · ${formatTimecode(barToSeconds(this.editCursorBar, this.bpmValue, this.beatsPerBar))}`
        }
      }
      this.renderFrame()
      return
    }

    // Track lane focus sync
    if (hit.track) {
      this.selectedTrackId = hit.track.id
    }

    // 4. Automation Node Drag (pure click without drag still places cursor bar there!)
    if (hit.kind === "automation-node") {
      this.interaction = {
        type: "automation-node",
        trackIndex: hit.trackIndex,
        nodeIndex: hit.nodeIndex,
        startClientX: event.clientX,
        startClientY: event.clientY,
        clickRawBar: Number(rawBar.toFixed(4)),
        moved: false
      }
      this.element.style.cursor = "grabbing"
      return
    }

    // 5. Razor Tool Split on Clip
    if (this.activeTool === "razor" && (hit.kind === "clip-body" || hit.kind === "clip-trim-left" || hit.kind === "clip-trim-right")) {
      const cut = snapBar(rawBar, {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 10,
        ppb
      })
      this.splitClipAtBar(hit.trackIndex, hit.clipIndex, cut.bar)
      return
    }

    // 6. Clip Fade-In / Fade-Out Drag (pure click selects & moves cursor bar there)
    if (hit.kind === "clip-fade-in" || hit.kind === "clip-fade-out") {
      this.selectSingleClip(hit.clip.id)
      this.interaction = {
        type: hit.kind,
        trackIndex: hit.trackIndex,
        clip: hit.clip,
        origFadeIn: hit.clip.fadeInBars || 0,
        origFadeOut: hit.clip.fadeOutBars || 0,
        startClientX: event.clientX,
        startClientY: event.clientY,
        clickRawBar: Number(rawBar.toFixed(4)),
        moved: false
      }
      this.renderFrame()
      return
    }

    // 7A. Active Clip Portion Selection Edge Resize (left / right handle)
    if (hit.kind === "clip-range-start" || hit.kind === "clip-range-end") {
      this.selectSingleClip(hit.clip.id, { keepRange: true })
      this.interaction = {
        type: hit.kind,
        trackIndex: hit.trackIndex,
        clip: hit.clip,
        startClientX: event.clientX,
        startClientY: event.clientY,
        clickRawBar: Number(rawBar.toFixed(4)),
        moved: false
      }
      this.element.style.cursor = "ew-resize"
      this.renderFrame()
      return
    }

    // 7. Clip Edge Trim Left / Right (pure click selects & moves cursor bar there; stretching past length loops Ableton-style!)
    if (hit.kind === "clip-trim-left" || hit.kind === "clip-trim-right") {
      this.selectSingleClip(hit.clip.id)
      const naturalLengthBars = (hit.clip.naturalLengthBars && hit.clip.naturalLengthBars > 0.05)
        ? hit.clip.naturalLengthBars
        : hit.clip.lengthBars
      hit.clip.naturalLengthBars = naturalLengthBars
      this.interaction = {
        type: hit.kind,
        trackIndex: hit.trackIndex,
        clip: hit.clip,
        origStartBar: hit.clip.startBar,
        origLengthBars: hit.clip.lengthBars,
        origSourceOffset: hit.clip.sourceOffsetBars || 0,
        naturalLengthBars,
        startClientX: event.clientX,
        startClientY: event.clientY,
        clickRawBar: Number(rawBar.toFixed(4)),
        moved: false
      }
      this.renderFrame()
      return
    }

    // 8A. Clip Waveform/MIDI Body Portion Range Selection (Smart Tool: drag selects portion to edit; pure click moves cursor there!)
    if (hit.kind === "clip-body" && hit.subZone === "range" && this.activeTool === "select") {
      const clipEnd = hit.clip.startBar + hit.clip.lengthBars
      const clampedBar = Math.max(hit.clip.startBar, Math.min(clipEnd, rawBar))
      const anchorSnap = snapBar(clampedBar, {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 8,
        ppb
      }).bar
      const anchorBar = Math.max(hit.clip.startBar, Math.min(clipEnd, anchorSnap))

      const initialSelection = event.shiftKey ? new Set(this.selectedClipIds) : null
      if (!event.shiftKey) {
        this.selectedClipIds.clear()
        this.selectedClipIds.add(hit.clip.id)
      } else {
        this.selectedClipIds.add(hit.clip.id)
      }
      this.clipSelection = null
      this.updateClipInspector()
      this.renderFrame()

      this.interaction = {
        type: "clip-range-select",
        trackIndex: hit.trackIndex,
        track: hit.track,
        clip: hit.clip,
        anchorBar: Number(anchorBar.toFixed(4)),
        clickRawBar: Number(rawBar.toFixed(4)),
        startX: x,
        startY: y,
        startClientX: event.clientX,
        startClientY: event.clientY,
        initialSelection,
        moved: false
      }
      this.element.style.cursor = "text"
      return
    }

    // 8B. Clip Header Strip Selection & Move (click moves cursor bar exactly there; drag moves selected clip(s)!)
    if (hit.kind === "clip-body") {
      const wasAlreadySelected = this.selectedClipIds.has(hit.clip.id)
      if (event.shiftKey) {
        if (wasAlreadySelected) {
          this.selectedClipIds.delete(hit.clip.id)
        } else {
          this.selectedClipIds.add(hit.clip.id)
        }
      } else if (!wasAlreadySelected) {
        this.selectedClipIds.clear()
        this.selectedClipIds.add(hit.clip.id)
      }
      if (this.clipSelection && !this.getActiveClipSelectionRanges().some((r) => r.clipId === hit.clip.id)) {
        this.clipSelection = null
      }
      this.updateClipInspector()
      this.renderFrame()

      // Capture all selected clips for group movement
      const movingClips = []
      this.tracks.forEach((tr, tIdx) => {
        tr.clips.forEach((c) => {
          if (this.selectedClipIds.has(c.id)) {
            movingClips.push({
              clip: c,
              origTrackIndex: tIdx,
              origStartBar: c.startBar
            })
          }
        })
      })

      this.interaction = {
        type: "clip-move",
        anchorClip: hit.clip,
        anchorTrackIndex: hit.trackIndex,
        pointerOffsetBar: rawBar - hit.clip.startBar,
        startClientX: event.clientX,
        startClientY: event.clientY,
        clickRawBar: Number(rawBar.toFixed(4)),
        narrowOnClick: !event.shiftKey && wasAlreadySelected && this.selectedClipIds.size > 1,
        movingClips,
        snapshotTaken: false
      }
      return
    }

    // 9. Draw Tool on Empty Lane -> Draw New Clip Region
    if (this.activeTool === "draw" && hit.kind === "lane-empty" && hit.track) {
      const snappedStart = snapBar(rawBar, {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        ppb
      }).bar
      this.pushUndoSnapshot()
      const style = TRACK_STYLES[hit.track.kind] || TRACK_STYLES.audio
      const newClip = {
        id: this.generateClipId(),
        title: hit.track.kind === "midi" ? "NEW MIDI CLIP" : "NEW REGION",
        kind: hit.track.kind,
        startBar: snappedStart,
        lengthBars: Math.max(0.25, this.gridStepBars),
        sourceOffsetBars: 0,
        naturalLengthBars: null,
        fadeInBars: 0,
        fadeOutBars: 0,
        gainDb: 0,
        muted: false,
        loopEnabled: false,
        color: hit.track.kind === "midi" ? "amber" : "cyan",
        soundLibraryItemId: null,
        url: null,
        waveStyle: hit.track.waveStyle || style.waveStyle,
        tint: style.tint,
        bg: style.bg,
        border: style.border
      }
      hit.track.clips.push(newClip)
      this.selectSingleClip(newClip.id)
      this.interaction = {
        type: "draw-clip",
        trackIndex: hit.trackIndex,
        clip: newClip,
        anchorBar: snappedStart
      }
      this.renderFrame()
      return
    }

    // 10. Empty Lane / Timeline Area -> Click moves cursor bar exactly there; Drag marquee-selects clips!
    this.interaction = {
      type: "lane-press",
      startX: x,
      startY: y,
      startContentX: x + this.scrollX,
      startContentY: y + this.scrollY,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBar: Number(rawBar.toFixed(4)),
      shiftKey: event.shiftKey,
      prevSelection: new Set(this.selectedClipIds)
    }
    this.renderFrame()
  }

  onPointerMove(event) {
    if (this.interaction) return // handled globally by onWindowPointerMove
    const { x, y } = this.pointerCoords(event)
    const hit = hitTestTimeline(x, y, this.buildHitState())
    let needsRender = false

    const nextHoverMarkerId = (hit.kind === "marker" || hit.kind === "marker-delete") ? hit.marker.id : null
    const nextHoverMarkerDeleteId = hit.kind === "marker-delete" ? hit.marker.id : null
    if (nextHoverMarkerId !== this.hoveredMarkerId || nextHoverMarkerDeleteId !== this.hoveredMarkerDeleteId) {
      this.hoveredMarkerId = nextHoverMarkerId
      this.hoveredMarkerDeleteId = nextHoverMarkerDeleteId
      needsRender = true
    }

    const nextHoverNode = hit.kind === "automation-node"
      ? { trackIndex: hit.trackIndex, nodeIndex: hit.nodeIndex }
      : null
    if (
      nextHoverNode?.trackIndex !== this.hoveredNode?.trackIndex ||
      nextHoverNode?.nodeIndex !== this.hoveredNode?.nodeIndex
    ) {
      this.hoveredNode = nextHoverNode
      needsRender = true
    }

    const nextHoverClipId = hit.clip ? hit.clip.id : null
    if (nextHoverClipId !== this.hoveredClipId) {
      this.hoveredClipId = nextHoverClipId
      needsRender = true
    }

    // Hover range-select hairline when hovering over audio or MIDI clip waveform/note body
    if (hit.kind === "clip-body" && hit.subZone === "range" && this.activeTool === "select") {
      const ppb = pixelsPerBar(this.zoomValue)
      const clipEnd = hit.clip.startBar + hit.clip.lengthBars
      const snappedHover = snapBar(xToBar(x, this.zoomValue, this.scrollX), {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 8,
        ppb
      }).bar
      const clampedHover = Number(Math.max(hit.clip.startBar, Math.min(clipEnd, snappedHover)).toFixed(4))
      if (
        !this.hoveredClipRange ||
        this.hoveredClipRange.clipId !== hit.clip.id ||
        Math.abs(this.hoveredClipRange.bar - clampedHover) > 0.001
      ) {
        this.hoveredClipRange = { clipId: hit.clip.id, trackIndex: hit.trackIndex, bar: clampedHover }
        needsRender = true
      }
    } else if (this.hoveredClipRange) {
      this.hoveredClipRange = null
      needsRender = true
    }

    if (this.activeTool === "razor" && hit.clip) {
      const ppb = pixelsPerBar(this.zoomValue)
      const cut = snapBar(xToBar(x, this.zoomValue, this.scrollX), {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 10,
        ppb
      })
      this.razorPreview = { trackIndex: hit.trackIndex, bar: cut.bar }
      needsRender = true
    } else if (this.razorPreview) {
      this.razorPreview = null
      needsRender = true
    }

    // Dynamic tactile cursor feedback
    if (hit.kind === "playhead-handle") {
      this.element.style.cursor = "ew-resize"
    } else if (hit.kind === "marker-delete") {
      this.element.style.cursor = "pointer"
    } else if (
      hit.kind === "loop-start" || hit.kind === "loop-end" ||
      hit.kind === "clip-trim-left" || hit.kind === "clip-trim-right" ||
      hit.kind === "clip-fade-in" || hit.kind === "clip-fade-out" ||
      hit.kind === "clip-range-start" || hit.kind === "clip-range-end"
    ) {
      this.element.style.cursor = "ew-resize"
    } else if (hit.kind === "automation-node" || hit.kind === "loop-body" || hit.kind === "marker") {
      this.element.style.cursor = "grab"
    } else if (hit.kind === "clip-body") {
      if (this.activeTool === "razor") {
        this.element.style.cursor = "col-resize"
      } else if (hit.subZone === "range" && this.activeTool === "select") {
        this.element.style.cursor = "text"
      } else {
        this.element.style.cursor = "grab"
      }
    } else if (hit.kind === "ruler") {
      this.element.style.cursor = "col-resize"
    } else if (this.activeTool === "draw") {
      this.element.style.cursor = "cell"
    } else {
      this.element.style.cursor = "crosshair"
    }

    const hoverBar = xToBar(x, this.zoomValue, this.scrollX)
    const hoverTrack = typeof hit.trackIndex === "number" && hit.trackIndex >= 0 ? this.tracks[hit.trackIndex] : null
    this.emitTimelineTelemetry({
      cursor_bar: Number(hoverBar.toFixed(3)),
      cursor_track_id: hoverTrack?.id || null,
      dragging_clip_id: null,
      preview_start_bar: null,
      preview_length_bars: null
    })

    if (needsRender) this.renderFrame()
  }

  onPointerLeave() {
    if (this.hoveredClipRange || this.hoveredClipId || this.hoveredNode || this.hoveredMarkerId) {
      this.hoveredClipRange = null
      this.hoveredClipId = null
      this.hoveredNode = null
      this.hoveredMarkerId = null
      this.hoveredMarkerDeleteId = null
      this.renderFrame()
    }
  }

  onWindowPointerMove(event) {
    if (!this.interaction) return
    const { x, y } = this.pointerCoords(event)
    const { width } = this.viewportSize()
    const ppb = pixelsPerBar(this.zoomValue)
    const rawBar = xToBar(x, this.zoomValue, this.scrollX)
    const op = this.interaction

    if (op.type === "pan") {
      const dx = event.clientX - op.startClientX
      const dy = event.clientY - op.startClientY
      this.setScrollX(op.origScrollX - dx)
      this.setScrollY(op.origScrollY - dy, { emit: true, syncScroller: true })
      return
    }

    if (op.type === "scrub-playhead") {
      if (x > width - 24) {
        this.setScrollX(this.scrollX + Math.max(14, (x - (width - 24)) * 0.45))
      } else if (x < 20 && this.scrollX > 0) {
        this.setScrollX(this.scrollX - Math.max(14, (20 - x) * 0.45))
      }
      const nextBar = event.altKey
        ? Number(xToBar(x, this.zoomValue, this.scrollX).toFixed(4))
        : Number(xToBar(x, this.zoomValue, this.scrollX).toFixed(4))
      this.setPlayheadBar(nextBar)
      this.emitTimelineTelemetry({
        cursor_bar: this.playheadBar,
        transport: { playhead_bar: this.playheadBar }
      })
      this.tooltip = {
        x,
        y: Math.max(this.rulerHeight + 18, y),
        text: `PLAYHEAD ${formatDetailedPosition(this.playheadBar, this.beatsPerBar)} · ${formatTimecode(barToSeconds(this.playheadBar, this.bpmValue, this.beatsPerBar))}`
      }
      this.renderFrame()
      return
    }

    if (op.type === "scrub-edit-cursor") {
      // Smooth edge auto-scroll when dragging the edit cursor (Playhead keeps playing with ZERO jitter!)
      if (x > width - 24) {
        this.setScrollX(this.scrollX + Math.max(14, (x - (width - 24)) * 0.45))
      } else if (x < 20 && this.scrollX > 0) {
        this.setScrollX(this.scrollX - Math.max(14, (20 - x) * 0.45))
      }
      const nextBar = Number(xToBar(x, this.zoomValue, this.scrollX).toFixed(4))
      this.setEditCursorBar(nextBar)
      this.emitTimelineTelemetry({
        cursor_bar: this.editCursorBar
      })
      this.tooltip = {
        x,
        y: Math.max(this.rulerHeight + 18, y),
        text: `CURSOR ${formatDetailedPosition(this.editCursorBar, this.beatsPerBar)} · ${formatTimecode(barToSeconds(this.editCursorBar, this.bpmValue, this.beatsPerBar))}`
      }
      this.renderFrame()
      return
    }

    if (op.type === "loop-start") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const snapped = snapBar(rawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      this.loopStartBar = Math.max(1.0, Math.min(this.loopEndBar - 0.25, snapped))
      this.tooltip = { x, y: this.rulerHeight + 18, text: `LOOP ${formatBarBeat(this.loopStartBar, this.beatsPerBar)} → ${formatBarBeat(this.loopEndBar, this.beatsPerBar)}` }
      this.renderFrame()
      return
    }

    if (op.type === "loop-end") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const snapped = snapBar(rawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      this.loopEndBar = Math.max(this.loopStartBar + 0.25, snapped)
      this.ensureHorizonForBar(this.loopEndBar)
      this.tooltip = { x, y: this.rulerHeight + 18, text: `LOOP ${formatBarBeat(this.loopStartBar, this.beatsPerBar)} → ${formatBarBeat(this.loopEndBar, this.beatsPerBar)}` }
      this.renderFrame()
      return
    }

    if (op.type === "loop-body") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const span = op.origLoopEnd - op.origLoopStart
      const delta = rawBar - op.startBar
      const snappedStart = snapBar(op.origLoopStart + delta, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      this.loopStartBar = Math.max(1.0, snappedStart)
      this.loopEndBar = Number((this.loopStartBar + span).toFixed(4))
      this.ensureHorizonForBar(this.loopEndBar)
      this.tooltip = { x, y: this.rulerHeight + 18, text: `LOOP ${formatBarBeat(this.loopStartBar, this.beatsPerBar)} → ${formatBarBeat(this.loopEndBar, this.beatsPerBar)}` }
      this.renderFrame()
      return
    }

    if (op.type === "marker-drag") {
      const m = this.markers[op.markerIndex]
      if (!m) return
      if (x > width - 24) {
        this.setScrollX(this.scrollX + 14)
      } else if (x < 20 && this.scrollX > 0) {
        this.setScrollX(this.scrollX - 14)
      }
      const dragBar = xToBar(x, this.zoomValue, this.scrollX)
      const snapped = snapBar(dragBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      if (Math.abs(snapped - m.bar) > 0.001) {
        if (!op.moved) {
          this.pushUndoSnapshot()
          op.moved = true
        }
        m.bar = snapped
        this.ensureHorizonForBar(snapped)
        this.setEditCursorBar(snapped)
        this.tooltip = { x, y: this.rulerHeight + 18, text: `MARKER "${m.label}" @ ${formatBarBeat(m.bar, this.beatsPerBar)}` }
        this.renderFrame()
      }
      return
    }

    if (op.type === "automation-node") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const track = this.tracks[op.trackIndex]
      if (!track) return
      const node = track.automation[op.nodeIndex]
      if (!node) return
      const laneTop = this.rulerHeight + op.trackIndex * this.laneHeight - this.scrollY
      const padTop = 18
      const usableH = this.laneHeight - padTop - 8
      const normY = 1.0 - Math.max(0.02, Math.min(0.98, (y - (laneTop + padTop)) / usableH))

      const minBar = op.nodeIndex > 0 ? track.automation[op.nodeIndex - 1].bar + 0.08 : 1.0
      const maxBar = op.nodeIndex < track.automation.length - 1 ? track.automation[op.nodeIndex + 1].bar - 0.08 : Infinity
      const snappedBar = snapBar(rawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar

      node.bar = Math.max(minBar, Math.min(maxBar, snappedBar))
      node.value = Number(normY.toFixed(4))
      this.ensureHorizonForBar(node.bar)
      this.tooltip = { x, y, text: `AUTO ${Math.round(node.value * 100)}% @ ${formatBarBeat(node.bar, this.beatsPerBar)}` }
      this.renderFrame()
      return
    }

    if (op.type === "clip-fade-in") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const maxFade = op.clip.lengthBars * 0.5
      const nextFade = Math.max(0, Math.min(maxFade, rawBar - op.clip.startBar))
      op.clip.fadeInBars = Number(nextFade.toFixed(4))
      this.tooltip = { x, y, text: `FADE IN ${op.clip.fadeInBars.toFixed(2)} bars` }
      this.renderFrame()
      return
    }

    if (op.type === "clip-fade-out") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const maxFade = op.clip.lengthBars * 0.5
      const endBar = op.clip.startBar + op.clip.lengthBars
      const nextFade = Math.max(0, Math.min(maxFade, endBar - rawBar))
      op.clip.fadeOutBars = Number(nextFade.toFixed(4))
      this.tooltip = { x, y, text: `FADE OUT ${op.clip.fadeOutBars.toFixed(2)} bars` }
      this.renderFrame()
      return
    }

    if (op.type === "clip-range-select") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 4) return
      op.moved = true
      const curBar = xToBar(x, this.zoomValue, this.scrollX)
      const snapped = snapBar(curBar, {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 8,
        ppb
      }).bar
      const clampedBar = Math.max(1.0, snapped)
      const dragStartBar = Number(Math.min(op.anchorBar, clampedBar).toFixed(4))
      const dragEndBar = Number(Math.max(op.anchorBar, clampedBar).toFixed(4))
      const y1 = Math.min(op.startY, y)
      const y2 = Math.max(op.startY, y)

      const matched = []
      const nextSelected = op.initialSelection ? new Set(op.initialSelection) : new Set()
      if (dragEndBar - dragStartBar >= 0.03125) {
        this.tracks.forEach((track, tIdx) => {
          const laneTop = this.rulerHeight + tIdx * this.laneHeight - this.scrollY
          const laneBot = laneTop + this.laneHeight
          if (laneBot < y1 || laneTop > y2) return
          track.clips.forEach((clip) => {
            const clipEnd = clip.startBar + clip.lengthBars
            const overlapStart = Math.max(clip.startBar, dragStartBar)
            const overlapEnd = Math.min(clipEnd, dragEndBar)
            if (overlapEnd - overlapStart >= 0.03125) {
              nextSelected.add(clip.id)
              matched.push({
                clipId: clip.id,
                trackId: track?.id ?? null,
                trackIndex: tIdx,
                startBar: Number(overlapStart.toFixed(4)),
                endBar: Number(overlapEnd.toFixed(4))
              })
            }
          })
        })
      }

      if (matched.length > 0) {
        this.selectedClipIds = nextSelected
        const rangeStart = Math.min(...matched.map((r) => r.startBar))
        const rangeEnd = Math.max(...matched.map((r) => r.endBar))
        const primary = matched.find((r) => r.clipId === op.clip.id) || matched[0]
        this.clipSelection = {
          clipId: primary.clipId,
          trackId: primary.trackId,
          trackIndex: primary.trackIndex,
          startBar: Number(rangeStart.toFixed(4)),
          endBar: Number(rangeEnd.toFixed(4)),
          ranges: matched
        }
        const multiTrackOrClip = matched.length > 1 || matched[0].clipId !== op.clip.id
        this.marqueeRect = multiTrackOrClip
          ? {
              x1: barToX(dragStartBar, this.zoomValue, this.scrollX),
              y1: op.startY,
              x2: barToX(dragEndBar, this.zoomValue, this.scrollX),
              y2: y
            }
          : null
        const dur = this.clipSelection.endBar - this.clipSelection.startBar
        const prefix = matched.length > 1 ? `PORTION (${matched.length} CLIPS)` : "PORTION"
        this.tooltip = {
          x,
          y: Math.max(this.rulerHeight + 18, y),
          text: `${prefix} ${formatBarBeat(this.clipSelection.startBar, this.beatsPerBar)} → ${formatBarBeat(this.clipSelection.endBar, this.beatsPerBar)} (${dur.toFixed(2)}b)`
        }
      } else {
        this.marqueeRect = null
        this.clipSelection = null
        this.tooltip = null
      }
      this.updateClipInspector()
      this.renderFrame()
      return
    }

    if (op.type === "clip-range-start" || op.type === "clip-range-end") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      op.moved = true
      const activeEntry = this.clipSelection
        ? (Array.isArray(this.clipSelection.ranges)
          ? this.clipSelection.ranges.find((r) => r.clipId === op.clip.id)
          : (this.clipSelection.clipId === op.clip.id ? this.clipSelection : null))
        : null
      if (!activeEntry) return
      const clipEnd = op.clip.startBar + op.clip.lengthBars
      const snapped = snapBar(rawBar, {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 8,
        ppb
      }).bar
      const clamped = Math.max(op.clip.startBar, Math.min(clipEnd, snapped))
      if (op.type === "clip-range-start") {
        const nextStart = Number(Math.min(activeEntry.endBar - 0.0625, clamped).toFixed(4))
        this.clipSelection.startBar = nextStart
        if (Array.isArray(this.clipSelection.ranges)) {
          this.clipSelection.ranges.forEach((r) => {
            const found = this.findClipAndTrack(r.clipId)
            if (!found) return
            const cEnd = found.clip.startBar + found.clip.lengthBars
            const cClamped = Math.max(found.clip.startBar, Math.min(cEnd, nextStart))
            r.startBar = Number(Math.min(r.endBar - 0.03125, cClamped).toFixed(4))
          })
        }
      } else {
        const nextEnd = Number(Math.max(activeEntry.startBar + 0.0625, clamped).toFixed(4))
        this.clipSelection.endBar = nextEnd
        if (Array.isArray(this.clipSelection.ranges)) {
          this.clipSelection.ranges.forEach((r) => {
            const found = this.findClipAndTrack(r.clipId)
            if (!found) return
            const cEnd = found.clip.startBar + found.clip.lengthBars
            const cClamped = Math.max(found.clip.startBar, Math.min(cEnd, nextEnd))
            r.endBar = Number(Math.max(r.startBar + 0.03125, cClamped).toFixed(4))
          })
        }
      }
      const dur = this.clipSelection.endBar - this.clipSelection.startBar
      this.tooltip = {
        x,
        y,
        text: `PORTION ${formatBarBeat(this.clipSelection.startBar, this.beatsPerBar)} → ${formatBarBeat(this.clipSelection.endBar, this.beatsPerBar)} (${dur.toFixed(2)}b)`
      }
      this.updateClipInspector()
      this.renderFrame()
      return
    }

    if (op.type === "clip-trim-left") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      const snapped = snapBar(rawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, playheadBar: this.playheadBar, magneticPx: 10, ppb }).bar
      const origEnd = op.origStartBar + op.origLengthBars
      const clampedStart = Math.max(1.0, Math.min(origEnd - 0.125, snapped))
      const delta = clampedStart - op.origStartBar
      const nextLen = Number((origEnd - clampedStart).toFixed(4))
      const nat = op.naturalLengthBars || op.clip.naturalLengthBars || op.origLengthBars
      let nextOffset = op.origSourceOffset + delta
      if (nextOffset < 0 && nat > 0.05) {
        nextOffset = ((nextOffset % nat) + nat) % nat
        op.clip.loopEnabled = true
      } else {
        nextOffset = Math.max(0, nextOffset)
      }
      if (nextLen > nat + 0.01) {
        op.clip.loopEnabled = true
      }
      op.clip.startBar = Number(clampedStart.toFixed(4))
      op.clip.lengthBars = nextLen
      op.clip.sourceOffsetBars = Number(nextOffset.toFixed(4))
      op.clip.fadeInBars = Math.min(op.clip.fadeInBars || 0, op.clip.lengthBars * 0.5)
      op.clip.fadeOutBars = Math.min(op.clip.fadeOutBars || 0, op.clip.lengthBars * 0.5)
      op.clip.userResized = true
      const loopInfo = computeAbletonLoopLayout(op.clip)
      const loopSuffix = loopInfo.isLooping && loopInfo.repeatCount > 1.01 ? ` · ↻ ${loopInfo.repeatCount.toFixed(1)}× LOOP` : ""
      this.tooltip = { x, y, text: `TRIM START ${formatBarBeat(op.clip.startBar, this.beatsPerBar)} (${op.clip.lengthBars.toFixed(2)} bars${loopSuffix})` }
      this.updateClipInspector()
      this.renderFrame()
      return
    }

    if (op.type === "clip-trim-right") {
      if (!op.moved && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 3) return
      if (!op.moved) {
        this.pushUndoSnapshot()
        op.moved = true
      }
      if (x > width - 24) this.setScrollX(this.scrollX + 14)
      const trimBar = xToBar(x, this.zoomValue, this.scrollX)
      const snapped = snapBar(trimBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, playheadBar: this.playheadBar, magneticPx: 10, ppb }).bar
      const nextLen = Math.max(0.125, snapped - op.origStartBar)
      const nat = op.naturalLengthBars || op.clip.naturalLengthBars || op.origLengthBars
      op.clip.naturalLengthBars = nat
      op.clip.lengthBars = Number(nextLen.toFixed(4))
      if (op.clip.lengthBars > nat + 0.01) {
        op.clip.loopEnabled = true
      }
      op.clip.fadeInBars = Math.min(op.clip.fadeInBars || 0, op.clip.lengthBars * 0.5)
      op.clip.fadeOutBars = Math.min(op.clip.fadeOutBars || 0, op.clip.lengthBars * 0.5)
      op.clip.userResized = true
      this.ensureTotalBarsForClip(op.clip)
      const loopInfo = computeAbletonLoopLayout(op.clip)
      const loopSuffix = loopInfo.isLooping && loopInfo.repeatCount > 1.01 ? ` · ↻ ${loopInfo.repeatCount.toFixed(1)}× LOOP` : ""
      this.tooltip = { x, y, text: `LENGTH ${op.clip.lengthBars.toFixed(2)} bars${loopSuffix}` }
      this.updateClipInspector()
      this.renderFrame()
      return
    }

    if (op.type === "clip-move") {
      if (!op.snapshotTaken && Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 4) {
        return
      }
      if (!op.snapshotTaken) {
        this.pushUndoSnapshot()
        op.snapshotTaken = true
        this.element.style.cursor = "grabbing"
      }

      if (x > width - 24) {
        this.setScrollX(this.scrollX + Math.max(14, (x - (width - 24)) * 0.45))
      } else if (x < 20 && this.scrollX > 0) {
        this.setScrollX(this.scrollX - Math.max(14, (20 - x) * 0.45))
      }

      const dragRawBar = xToBar(x, this.zoomValue, this.scrollX)
      const desiredAnchorStart = Math.max(1.0, dragRawBar - op.pointerOffsetBar)
      const snapped = snapBar(desiredAnchorStart, {
        snapEnabled: this.snapEnabled,
        gridStepBars: this.gridStepBars,
        bypassSnap: event.altKey,
        playheadBar: this.playheadBar,
        magneticPx: 12,
        ppb
      })
      const deltaBar = snapped.bar - op.anchorClip.startBar

      // Target track calculation for cross-track vertical dragging
      const contentY = y - this.rulerHeight + this.scrollY
      const hoverTrackIdx = Math.max(0, Math.min(this.tracks.length - 1, Math.floor(contentY / this.laneHeight)))
      const trackShift = hoverTrackIdx - op.anchorTrackIndex

      op.movingClips.forEach((entry) => {
        const nextStart = Math.max(1.0, Number((entry.clip.startBar + deltaBar).toFixed(4)))
        entry.clip.startBar = nextStart
        this.ensureTotalBarsForClip(entry.clip)
      })

      if (trackShift !== 0 && this.tracks.length > 1) {
        const canShiftAll = op.movingClips.every((entry) => {
          const curIdx = this.findClipTrackIndex(entry.clip.id)
          const dstIdx = curIdx + trackShift
          return curIdx !== -1 && dstIdx >= 0 && dstIdx < this.tracks.length
        })
        if (canShiftAll) {
          op.movingClips.forEach((entry) => {
            const curIdx = this.findClipTrackIndex(entry.clip.id)
            const dstIdx = curIdx + trackShift
            if (curIdx !== dstIdx) {
              const srcArr = this.tracks[curIdx].clips
              const cPos = srcArr.indexOf(entry.clip)
              if (cPos !== -1) srcArr.splice(cPos, 1)
              this.tracks[dstIdx].clips.push(entry.clip)
            }
          })
          op.anchorTrackIndex = hoverTrackIdx
          this.selectedTrackId = this.tracks[hoverTrackIdx]?.id ?? this.selectedTrackId
        }
      }

      this.tooltip = {
        x,
        y,
        text: `${snapped.snappedToPlayhead ? "⊙ CURSOR " : ""}${formatBarBeat(op.anchorClip.startBar, this.beatsPerBar)} → ${formatBarBeat(op.anchorClip.startBar + op.anchorClip.lengthBars, this.beatsPerBar)}`
      }
      this.emitTimelineTelemetry({
        cursor_bar: op.anchorClip.startBar,
        cursor_track_id: this.tracks[op.anchorTrackIndex]?.id || null,
        dragging_clip_id: op.anchorClip.id,
        preview_start_bar: op.anchorClip.startBar,
        preview_length_bars: op.anchorClip.lengthBars
      })
      this.updateClipInspector()
      this.renderFrame()
      return
    }

    if (op.type === "draw-clip") {
      if (x > width - 24) this.setScrollX(this.scrollX + 14)
      const drawBar = xToBar(x, this.zoomValue, this.scrollX)
      const snapped = snapBar(drawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      const start = Math.min(op.anchorBar, snapped)
      const end = Math.max(op.anchorBar + Math.max(0.25, this.gridStepBars), snapped)
      op.clip.startBar = Math.max(1.0, Number(start.toFixed(4)))
      op.clip.lengthBars = Math.max(0.25, Number((end - op.clip.startBar).toFixed(4)))
      this.ensureTotalBarsForClip(op.clip)
      this.tooltip = { x, y, text: `DRAW ${formatBarBeat(op.clip.startBar, this.beatsPerBar)} (${op.clip.lengthBars.toFixed(2)} bars)` }
      this.updateClipInspector()
      this.renderFrame()
      return
    }

    if (op.type === "lane-press") {
      if (Math.hypot(event.clientX - op.startClientX, event.clientY - op.startClientY) < 4) {
        return
      }
      op.type = "marquee"
      this.marqueeRect = {
        x1: op.startContentX - this.scrollX,
        y1: op.startContentY - this.scrollY,
        x2: x,
        y2: y
      }
    }

    if (op.type === "marquee" && this.marqueeRect) {
      if (x > width - 24) {
        this.setScrollX(this.scrollX + Math.max(14, (x - (width - 24)) * 0.45))
      } else if (x < 20 && this.scrollX > 0) {
        this.setScrollX(this.scrollX - Math.max(14, (20 - x) * 0.45))
      }
      this.marqueeRect = {
        x1: op.startContentX - this.scrollX,
        y1: op.startContentY - this.scrollY,
        x2: x,
        y2: y
      }
      this.selectClipsInsideMarquee(this.marqueeRect, op.shiftKey ? op.prevSelection : null)
      const count = this.selectedClipIds.size
      let tooltipText = count > 0 ? `SELECTED ${count} CLIP${count === 1 ? "" : "S"}` : "DRAG TO SELECT CLIPS"
      if (this.clipSelection) {
        const dur = this.clipSelection.endBar - this.clipSelection.startBar
        const rangeCount = Array.isArray(this.clipSelection.ranges) ? this.clipSelection.ranges.length : 1
        const prefix = rangeCount > 1 ? `PORTION (${rangeCount} CLIPS)` : "PORTION"
        tooltipText = `${prefix} ${formatBarBeat(this.clipSelection.startBar, this.beatsPerBar)} → ${formatBarBeat(this.clipSelection.endBar, this.beatsPerBar)} (${dur.toFixed(2)}b)`
      }
      this.tooltip = {
        x,
        y: Math.max(this.rulerHeight + 18, y),
        text: tooltipText
      }
      this.updateClipInspector()
      this.renderFrame()
    }
  }

  onPointerUp() {
    if (!this.interaction) return
    const op = this.interaction
    this.interaction = null
    this.marqueeRect = null
    this.tooltip = null
    this.element.style.cursor = "crosshair"

    // Pure click on empty lane / below tracks -> move Edit Cursor EXACTLY there (Playhead keeps playing undisturbed!)
    if (op.type === "lane-press") {
      if (!op.shiftKey) {
        this.selectedClipIds.clear()
        this.clipSelection = null
        this.updateClipInspector()
      }
      this.setEditCursorBar(op.startBar)
      this.emitTimelineTelemetry({
        cursor_bar: this.editCursorBar
      })
      return
    }

    // Marquee finish: if a partial clip portion was selected, place Edit Cursor on its start without disturbing Playhead
    if (op.type === "marquee") {
      if (this.clipSelection) {
        this.setEditCursorBar(this.clipSelection.startBar)
        this.updateClipInspector()
      }
      this.renderFrame()
      return
    }

    // Clip range-select finish: pure click moves Edit Cursor there; drag leaves clip portion highlighted for editing!
    if (op.type === "clip-range-select" || op.type === "clip-range-start" || op.type === "clip-range-end") {
      if (!op.moved) {
        this.setEditCursorBar(op.clickRawBar)
        this.emitTimelineTelemetry({
          cursor_bar: this.editCursorBar
        })
      } else if (this.clipSelection) {
        this.setEditCursorBar(this.clipSelection.startBar)
        this.updateClipInspector()
        this.renderFrame()
      }
      return
    }

    // Pure click on clip body (without dragging) -> move Edit Cursor EXACTLY there while keeping clip selected & Playhead uninterrupted!
    if (op.type === "clip-move" && !op.snapshotTaken) {
      if (op.narrowOnClick && op.anchorClip) {
        this.selectSingleClip(op.anchorClip.id)
      }
      this.setEditCursorBar(op.clickRawBar)
      this.emitTimelineTelemetry({
        cursor_bar: this.editCursorBar
      })
      return
    }

    // Pure click on clip edge, fade handle, automation node, or loop body (without dragging) -> place Edit Cursor there!
    const clickCursorFallbackTypes = [
      "loop-start", "loop-end", "loop-body",
      "automation-node", "clip-fade-in", "clip-fade-out",
      "clip-trim-left", "clip-trim-right"
    ]
    if (clickCursorFallbackTypes.includes(op.type) && !op.moved) {
      this.setEditCursorBar(op.clickRawBar)
      this.emitTimelineTelemetry({
        cursor_bar: this.editCursorBar
      })
      return
    }

    if (
      (clickCursorFallbackTypes.includes(op.type) && op.moved) ||
      op.type === "draw-clip" ||
      (op.type === "clip-move" && op.snapshotTaken) ||
      (op.type === "marker-drag" && op.moved)
    ) {
      if (op.type === "marker-drag" && op.moved) {
        this.markers.sort((a, b) => a.bar - b.bar)
      }
      this.schedulePersist()
    }

    this.renderFrame()
  }

  onDoubleClick(event) {
    const { x, y } = this.pointerCoords(event)
    const hit = hitTestTimeline(x, y, this.buildHitState())
    const ppb = pixelsPerBar(this.zoomValue)
    const rawBar = xToBar(x, this.zoomValue, this.scrollX)

    // Double-click marker -> open app's native Arrangement Marker Edit Modal
    if (hit.kind === "marker") {
      this.openMarkerModal(hit.marker)
      return
    }

    if (hit.kind === "marker-delete") {
      return
    }

    // Double-click ruler -> add arrangement marker right at that bar
    if (hit.kind === "ruler") {
      const snapped = snapBar(rawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      this.addMarkerAtBar(snapped)
      return
    }

    // Double-click existing automation node -> remove it (if > 2 points remain)
    if (hit.kind === "automation-node") {
      const pts = hit.track.automation
      if (pts && pts.length > 2) {
        this.pushUndoSnapshot()
        pts.splice(hit.nodeIndex, 1)
        this.hoveredNode = null
        this.renderFrame()
        this.schedulePersist()
      }
      return
    }

    // Double-click in track lane when Auto Lanes ON -> insert new automation node
    if (this.autoLanesValue && hit.track && hit.trackIndex >= 0) {
      const laneTop = this.rulerHeight + hit.trackIndex * this.laneHeight - this.scrollY
      const padTop = 18
      const usableH = this.laneHeight - padTop - 8
      const normY = 1.0 - Math.max(0.05, Math.min(0.95, (y - (laneTop + padTop)) / usableH))
      const bar = snapBar(rawBar, { snapEnabled: this.snapEnabled, gridStepBars: this.gridStepBars, bypassSnap: event.altKey, ppb }).bar
      this.pushUndoSnapshot()
      if (!Array.isArray(hit.track.automation)) hit.track.automation = []
      hit.track.automation.push({ bar, value: Number(normY.toFixed(4)) })
      hit.track.automation.sort((a, b) => a.bar - b.bar)
      this.renderFrame()
      this.schedulePersist()
    }
  }

  onContextMenu(event) {
    const { x, y } = this.pointerCoords(event)
    const hit = hitTestTimeline(x, y, this.buildHitState())
    if (hit.kind === "marker" || hit.kind === "marker-delete") {
      event.preventDefault()
      this.deleteMarkerByIndex(hit.markerIndex)
    } else if (hit.kind === "clip-body") {
      event.preventDefault()
      this.selectSingleClip(hit.clip.id)
      this.toggleSelectedClipsMute()
    }
  }

  onWheel(event) {
    // 1. Ctrl/Cmd + Wheel -> Infinite Cursor-Anchored Exponential Timeline Zoom
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      const { x } = this.pointerCoords(event)
      const anchorBar = xToBar(x, this.zoomValue, this.scrollX)
      const clampedDelta = Math.max(-180, Math.min(180, event.deltaY))
      const factor = Math.pow(1.0022, -clampedDelta)
      const nextZoom = clampZoom(this.zoomValue * factor)
      if (Math.abs(nextZoom - this.zoomValue) > 1e-6) {
        this.zoomAnchorActive = true
        this.zoomValue = nextZoom
        const newScrollX = Math.max(0, (anchorBar - 1.0) * pixelsPerBar(nextZoom) - x)
        this.setScrollX(newScrollX)
        this.zoomAnchorActive = false
        this.element.dispatchEvent(
          new CustomEvent("daw-timeline:zoom-changed", { bubbles: true, detail: { zoom: nextZoom } })
        )
      }
      return
    }

    // 2. Shift + Wheel or Trackpad Horizontal Scroll -> Infinite Horizontal Timeline Panning
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      const hDelta = Math.abs(event.deltaX) > 0.5 ? event.deltaX : event.deltaY
      if (hDelta !== 0) {
        event.preventDefault()
        this.setScrollX(this.scrollX + hDelta)
      }
      return
    }

    // 3. Vertical Wheel -> Synced Track Scrolling (or infinite horizontal scroll when tracks don't overflow)
    if (event.deltaY !== 0) {
      if (this.maxScrollY() > 0) {
        event.preventDefault()
        this.setScrollY((this.scrollY || 0) + event.deltaY, { emit: true, syncScroller: true })
      } else {
        event.preventDefault()
        this.setScrollX(this.scrollX + event.deltaY)
      }
    }
  }

  // Drag-and-Drop from Sound Browser & OS Files (places exactly where the cursor left off!)
  computeDropTarget(detail) {
    const ppb = pixelsPerBar(this.zoomValue)
    let trackIndex = 0
    let startBar = this.editCursorBar
    let snappedToPlayhead = false

    if (detail && typeof detail.trackId === "number") {
      const foundIdx = this.tracks.findIndex((t) => Number(t.id) === Number(detail.trackId))
      trackIndex = foundIdx >= 0 ? foundIdx : 0
    } else if (detail && typeof detail.clientY === "number") {
      const rect = this.element.getBoundingClientRect()
      const localY = detail.clientY - rect.top
      const contentY = localY - this.rulerHeight + this.scrollY
      trackIndex = Math.max(0, Math.min(this.tracks.length - 1, Math.floor(contentY / this.laneHeight)))
    } else if (this.selectedTrackId !== null) {
      const foundIdx = this.tracks.findIndex((t) => Number(t.id) === Number(this.selectedTrackId))
      trackIndex = foundIdx >= 0 ? foundIdx : 0
    }

    if (detail && detail.placeAtPlayhead) {
      startBar = this.editCursorBar
      snappedToPlayhead = true
    } else if (detail && typeof detail.clientX === "number") {
      const rect = this.element.getBoundingClientRect()
      const localX = detail.clientX - rect.left
      if (detail.shiftKey) {
        startBar = this.editCursorBar
        snappedToPlayhead = true
      } else {
        const rawBar = xToBar(localX, this.zoomValue, this.scrollX)
        const snapped = snapBar(rawBar, {
          snapEnabled: this.snapEnabled,
          gridStepBars: this.gridStepBars,
          bypassSnap: Boolean(detail.altKey),
          playheadBar: this.editCursorBar,
          magneticPx: 14,
          ppb
        })
        startBar = snapped.bar
        snappedToPlayhead = snapped.snappedToPlayhead
      }
    }

    return { trackIndex, startBar, snappedToPlayhead }
  }

  onDragPreview(event) {
    if (!this.tracks.length) return
    const detail = event.detail || {}
    const { trackIndex, startBar, snappedToPlayhead } = this.computeDropTarget(detail)
    this.dropPreview = {
      trackIndex,
      startBar,
      lengthBars: 2.0,
      title: detail.title || "SAMPLE",
      kind: detail.kind || "audio",
      snappedToPlayhead
    }
    this.renderFrame()
  }

  onDragLeave() {
    if (this.dropPreview) {
      this.dropPreview = null
      this.renderFrame()
    }
  }

  onDropClip(event) {
    const detail = event.detail || {}
    this.dropPreview = null

    if (!this.tracks.length) return

    const { trackIndex, startBar } = this.computeDropTarget(detail)
    const targetTrack = this.tracks[trackIndex] || this.tracks[0]
    if (!targetTrack) return

    const clipKind = detail.kind || targetTrack.kind || "audio"
    const style = TRACK_STYLES[clipKind] || TRACK_STYLES.audio

    this.pushUndoSnapshot()

    const newClip = {
      id: this.generateClipId(),
      title: (detail.title || "DROPPED SAMPLE").slice(0, 60),
      kind: clipKind,
      startBar: Number(startBar.toFixed(4)),
      lengthBars: Number(detail.lengthBars || 2.0),
      sourceOffsetBars: 0,
      naturalLengthBars: Number(detail.lengthBars || 2.0),
      fadeInBars: 0,
      fadeOutBars: 0,
      gainDb: 0,
      muted: false,
      loopEnabled: false,
      color: clipKind === "midi" ? "amber" : (clipKind === "bus" ? "terracotta" : "cyan"),
      soundLibraryItemId: detail.id ? Number(detail.id) : null,
      url: detail.url || null,
      waveStyle: style.waveStyle,
      tint: style.tint,
      bg: style.bg,
      border: style.border,
      peaks: null,
      audioBuffer: null,
      midiNotes: null
    }

    targetTrack.clips.push(newClip)
    this.selectedTrackId = targetTrack.id
    this.selectSingleClip(newClip.id)
    this.ensureTotalBarsForClip(newClip)
    this.setEditCursorBar(newClip.startBar)
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()

    if (newClip.url) {
      this.loadClipMedia(newClip, { resizeToNatural: true })
    }
  }

  async onAuditionSample(event) {
    const { url, kind, button } = event.detail || {}
    if (!url) return
    const result = await this.audioEngine.auditionSample(url, kind || "audio", this.bpmValue, this.beatsPerBar)
    if (button) {
      button.textContent = result.playing ? "■" : "▶"
    }
  }

  // Track & Mixer Synchronization
  onAddTrack(event) {
    const { id, uuid, name, kind, index, armed, number } = event.detail || {}
    const resolvedKind = kind || "audio"
    const style = TRACK_STYLES[resolvedKind] || TRACK_STYLES.audio
    const num = String(number || index || this.tracks.length + 1).padStart(2, "0")
    const maxExistingId = this.tracks.reduce((max, t) => Math.max(max, Number(t.id) || 0), 0)
    const resolvedId = Number(id) || (maxExistingId + 1)

    if (this.tracks.some((t) => Number(t.id) === resolvedId || (uuid && t.uuid === uuid))) {
      return
    }

    const nextTrack = {
      id: resolvedId,
      uuid: uuid || null,
      state_jsonb: { hlc: {} },
      input_routing_jsonb: {},
      name: name || `${num}. New ${resolvedKind.toUpperCase()} Track`,
      kind: resolvedKind,
      gainDb: 0,
      pan: 0,
      muted: false,
      soloed: false,
      armed: Boolean(armed),
      number: num,
      waveStyle: style.waveStyle,
      clips: [],
      automation: [
        { bar: 1.2, value: 0.5 },
        { bar: 3.0, value: 0.7 },
        { bar: 4.8, value: 0.55 }
      ]
    }
    this.tracks.push(nextTrack)
    this.lastSyncedSnapshot.tracks.set(resolvedId, {
      clips: JSON.stringify([]),
      automation: JSON.stringify(this.serializeTrackAutomation(nextTrack))
    })
    this.selectedTrackId = resolvedId
    this.selectedTrackIds = new Set([ resolvedId ])
    this.syncScrollerGeometry()
    this.renderFrame()
  }

  onRemoveTrack(event) {
    const { trackId, index, remainingTrackIds } = event.detail || {}
    const beforeLen = this.tracks.length

    if (trackId !== undefined && trackId !== null) {
      const targetId = Number(trackId)
      const matchIdx = this.tracks.findIndex((t) => Number(t.id) === targetId)
      if (matchIdx !== -1) this.tracks.splice(matchIdx, 1)
    }

    if (this.tracks.length === beforeLen && typeof index === "number" && index >= 0 && index < this.tracks.length) {
      this.tracks.splice(index, 1)
    }

    if (Array.isArray(remainingTrackIds)) {
      if (remainingTrackIds.length === 0) {
        this.tracks = []
      } else if (this.tracks.length > remainingTrackIds.length) {
        const allowed = new Set(remainingTrackIds.map(Number))
        const filtered = this.tracks.filter((t) => allowed.has(Number(t.id)))
        this.tracks = filtered.length === remainingTrackIds.length
          ? filtered
          : this.tracks.slice(0, remainingTrackIds.length)
      }
    }

    this.hoveredNode = null
    this.selectedClipIds.clear()
    this.updateClipInspector()
    this.syncScrollerGeometry()
    this.renderFrame()
  }

  onMixerTrackUpdated(event) {
    const { trackId, gainDb, pan, muted, soloed, armed } = event.detail || {}
    const track = this.tracks.find((t) => Number(t.id) === Number(trackId))
    if (!track) return
    if (typeof gainDb === "number") track.gainDb = gainDb
    if (typeof pan === "number") track.pan = pan
    if (typeof muted === "boolean") track.muted = muted
    if (typeof soloed === "boolean") track.soloed = soloed
    if (typeof armed === "boolean") track.armed = armed
    this.renderFrame()
  }

  onMixerTrackSelected(event) {
    const { trackId } = event.detail || {}
    if (!trackId) return
    this.selectedTrackId = Number(trackId)
    this.selectedTrackIds = new Set([ Number(trackId) ])
    this.renderFrame()
  }

  onMixerTracksSelected(event) {
    const { trackId, selectedTrackIds } = event.detail || {}
    if (Array.isArray(selectedTrackIds) && selectedTrackIds.length > 0) {
      this.selectedTrackIds = new Set(selectedTrackIds.map(Number))
    } else if (trackId) {
      this.selectedTrackIds = new Set([ Number(trackId) ])
    }
    if (trackId) this.selectedTrackId = Number(trackId)
    this.renderFrame()
  }

  onMixerTrackRenamed(event) {
    const { trackId, name } = event.detail || {}
    if (!trackId || !name) return
    const track = this.tracks.find((t) => Number(t.id) === Number(trackId))
    if (track) {
      track.name = name
      this.renderFrame()
    }
  }

  // External Toolbar & Keyboard Commands
  onTimelineCommand(event) {
    const { action, value } = event.detail || {}
    switch (action) {
      case "set-tool":
        this.activeTool = value || "select"
        this.razorPreview = null
        this.renderFrame()
        break
      case "toggle-snap":
        this.snapEnabled = typeof value === "boolean" ? value : !this.snapEnabled
        this.schedulePersist()
        break
      case "set-grid":
        this.gridStepBars = Math.max(0.0625, Number(value) || 0.25)
        this.schedulePersist()
        break
      case "toggle-loop":
        this.loopEnabled = typeof value === "boolean" ? value : !this.loopEnabled
        this.renderFrame()
        this.schedulePersist()
        break
      case "toggle-metronome":
        this.metronomeEnabled = typeof value === "boolean" ? value : !this.metronomeEnabled
        this.schedulePersist()
        break
      case "toggle-follow":
        this.followPlayhead = typeof value === "boolean" ? value : !this.followPlayhead
        break
      case "set-time-signature":
        if (value?.numerator) this.beatsPerBar = Number(value.numerator)
        if (value?.denominator) this.beatUnit = Number(value.denominator)
        this.emitPlayheadPosition()
        this.renderFrame()
        this.schedulePersist()
        break
      case "add-marker":
        this.addMarkerAtBar(this.editCursorBar)
        break
      case "nudge-cursor":
        this.setEditCursorBar(this.editCursorBar + (Number(value) || 0.25), { autoScroll: true })
        break
      case "jump-playhead-to-cursor":
        this.setPlayheadBar(this.editCursorBar, { autoScroll: true })
        break
      case "sync-playhead": {
        const targetBar = Math.max(1.0, Number(value?.bar ?? value) || 1.0)
        this.setPlayheadBar(targetBar, { autoScroll: this.followPlayhead })
        this.prevPlayheadBar = this.playheadBar
        break
      }
      case "record-start":
        this.startRecording()
        break
      case "record-stop":
        this.stopRecording()
        break
      case "toggle-record":
        if (this.activeRecording) this.stopRecording()
        else this.startRecording()
        break
      case "hydrate-project":
        this.hydrateProjectState(value)
        break
      case "select-track-delta":
        this.shiftSelectedTrack(Number(value) || 0)
        break
      case "split-at-cursor":
        if (this.hasActiveClipRange()) this.splitSelectedClipRange()
        else this.splitSelectedClipsAtPlayhead()
        break
      case "duplicate":
        if (this.hasActiveClipRange()) this.duplicateSelectedClipRange()
        else this.duplicateSelectedClips()
        break
      case "copy":
        if (this.hasActiveClipRange()) this.copySelectedClipRange()
        else this.copySelectedClips()
        break
      case "paste":
        this.pasteClipsAtPlayhead()
        break
      case "delete":
        if (this.hasActiveClipRange()) {
          this.deleteSelectedClipRange()
        } else if (this.selectedClipIds.size > 0) {
          this.deleteSelectedClips()
        } else if (this.selectedMarkerId) {
          this.deleteMarkerById(this.selectedMarkerId)
        }
        break
      case "toggle-mute-clip":
        if (this.hasActiveClipRange()) this.muteSelectedClipRange()
        else this.toggleSelectedClipsMute()
        break
      case "undo":
        this.undo()
        break
      case "redo":
        this.redo()
        break
      case "zoom-fit":
        this.zoomToFitArrangement()
        break
      default:
        break
    }
  }

  // Pro DAW Clip & Arrangement Operations
  selectSingleClip(clipId, { keepRange = false } = {}) {
    this.selectedClipIds.clear()
    if (clipId) this.selectedClipIds.add(clipId)
    if (!keepRange && this.clipSelection && this.clipSelection.clipId !== clipId) {
      this.clipSelection = null
    }
    this.updateClipInspector()
  }

  getActiveClipSelectionRanges() {
    if (!this.clipSelection) return []
    const raw = Array.isArray(this.clipSelection.ranges) && this.clipSelection.ranges.length > 0
      ? this.clipSelection.ranges
      : [ this.clipSelection ]
    return raw.filter((r) => r && r.clipId && r.endBar > r.startBar + 0.03 && Boolean(this.findClipAndTrack(r.clipId)))
  }

  hasActiveClipRange() {
    return this.getActiveClipSelectionRanges().length > 0
  }

  findClipAndTrack(clipId) {
    for (let tIdx = 0; tIdx < this.tracks.length; tIdx++) {
      const cIdx = this.tracks[tIdx].clips.findIndex((c) => c.id === clipId)
      if (cIdx !== -1) {
        return { trackIndex: tIdx, clipIndex: cIdx, track: this.tracks[tIdx], clip: this.tracks[tIdx].clips[cIdx] }
      }
    }
    return null
  }

  // Isolates the selected portion of a clip into its own editable middle clip (up to 3 slices: left, middle, right)
  extractClipRangeSlice(sel, { pushUndo = true } = {}) {
    if (!sel) return null
    const found = this.findClipAndTrack(sel.clipId)
    if (!found) return null
    const { track, clipIndex, clip } = found
    const clipStart = clip.startBar
    const clipEnd = clip.startBar + clip.lengthBars
    const selStart = Number(Math.max(clipStart, Math.min(clipEnd, sel.startBar)).toFixed(4))
    const selEnd = Number(Math.max(selStart, Math.min(clipEnd, sel.endBar)).toFixed(4))
    if (selEnd - selStart < 0.03125) return null

    if (pushUndo) this.pushUndoSnapshot()

    const baseOffset = clip.sourceOffsetBars || 0
    const leftLen = Number((selStart - clipStart).toFixed(4))
    const midLen = Number((selEnd - selStart).toFixed(4))
    const rightLen = Number((clipEnd - selEnd).toFixed(4))

    const replacement = []
    if (leftLen >= 0.03125) {
      replacement.push({
        ...clip,
        id: clip.id,
        startBar: clipStart,
        lengthBars: leftLen,
        sourceOffsetBars: baseOffset,
        fadeInBars: Math.min(clip.fadeInBars || 0, leftLen * 0.5),
        fadeOutBars: 0
      })
    }

    const middleClip = {
      ...clip,
      id: leftLen >= 0.03125 ? this.generateClipId() : clip.id,
      startBar: selStart,
      lengthBars: midLen,
      sourceOffsetBars: Number((baseOffset + leftLen).toFixed(4)),
      fadeInBars: leftLen >= 0.03125 ? 0 : Math.min(clip.fadeInBars || 0, midLen * 0.5),
      fadeOutBars: rightLen >= 0.03125 ? 0 : Math.min(clip.fadeOutBars || 0, midLen * 0.5)
    }
    replacement.push(middleClip)

    if (rightLen >= 0.03125) {
      replacement.push({
        ...clip,
        id: this.generateClipId(),
        startBar: selEnd,
        lengthBars: rightLen,
        sourceOffsetBars: Number((baseOffset + leftLen + midLen).toFixed(4)),
        fadeInBars: 0,
        fadeOutBars: Math.min(clip.fadeOutBars || 0, rightLen * 0.5)
      })
    }

    track.clips.splice(clipIndex, 1, ...replacement)
    return { track, middleClip, replacement }
  }

  splitSelectedClipRange() {
    const ranges = this.getActiveClipSelectionRanges()
    if (ranges.length === 0) return false
    this.pushUndoSnapshot()
    const isolatedIds = []
    ranges.forEach((entry) => {
      const result = this.extractClipRangeSlice(entry, { pushUndo: false })
      if (result?.middleClip) isolatedIds.push(result.middleClip.id)
    })
    if (isolatedIds.length === 0) return false
    this.clipSelection = null
    this.selectedClipIds = new Set(isolatedIds)
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  cropClipToSelectedRange() {
    const ranges = this.getActiveClipSelectionRanges()
    if (ranges.length === 0) return false
    this.pushUndoSnapshot()
    const croppedIds = []
    ranges.forEach((entry) => {
      const found = this.findClipAndTrack(entry.clipId)
      if (!found) return
      const { clip } = found
      const clipStart = clip.startBar
      const clipEnd = clip.startBar + clip.lengthBars
      const selStart = Number(Math.max(clipStart, Math.min(clipEnd, entry.startBar)).toFixed(4))
      const selEnd = Number(Math.max(selStart, Math.min(clipEnd, entry.endBar)).toFixed(4))
      const nextLen = Number((selEnd - selStart).toFixed(4))
      if (nextLen < 0.03125) return
      clip.sourceOffsetBars = Number(((clip.sourceOffsetBars || 0) + (selStart - clipStart)).toFixed(4))
      clip.startBar = selStart
      clip.lengthBars = nextLen
      clip.fadeInBars = Math.min(clip.fadeInBars || 0, nextLen * 0.5)
      clip.fadeOutBars = Math.min(clip.fadeOutBars || 0, nextLen * 0.5)
      croppedIds.push(clip.id)
    })
    if (croppedIds.length === 0) return false
    this.clipSelection = null
    this.selectedClipIds = new Set(croppedIds)
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  deleteSelectedClipRange() {
    const ranges = this.getActiveClipSelectionRanges()
    if (ranges.length === 0) return false
    this.pushUndoSnapshot()
    let deletedAny = false
    ranges.forEach((entry) => {
      const result = this.extractClipRangeSlice(entry, { pushUndo: false })
      if (!result) return
      result.track.clips = result.track.clips.filter((c) => c.id !== result.middleClip.id)
      deletedAny = true
    })
    if (!deletedAny) return false
    this.clipSelection = null
    this.selectedClipIds.clear()
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  duplicateSelectedClipRange() {
    const ranges = this.getActiveClipSelectionRanges()
    if (ranges.length === 0) return false
    this.pushUndoSnapshot()
    const cloneIds = []
    ranges.forEach((entry) => {
      const found = this.findClipAndTrack(entry.clipId)
      if (!found) return
      const { track, clip } = found
      const selStart = entry.startBar
      const selEnd = entry.endBar
      const sliceLen = Number((selEnd - selStart).toFixed(4))
      if (sliceLen < 0.03125) return
      const clone = {
        ...clip,
        id: this.generateClipId(),
        startBar: Number((clip.startBar + clip.lengthBars).toFixed(4)),
        lengthBars: sliceLen,
        sourceOffsetBars: Number(((clip.sourceOffsetBars || 0) + (selStart - clip.startBar)).toFixed(4)),
        fadeInBars: 0,
        fadeOutBars: 0
      }
      track.clips.push(clone)
      this.ensureTotalBarsForClip(clone)
      cloneIds.push(clone.id)
    })
    if (cloneIds.length === 0) return false
    this.clipSelection = null
    this.selectedClipIds = new Set(cloneIds)
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  copySelectedClipRange() {
    const ranges = this.getActiveClipSelectionRanges()
    if (ranges.length === 0) return false
    const minStart = Math.min(...ranges.map((r) => r.startBar))
    const copied = []
    ranges.forEach((entry) => {
      const found = this.findClipAndTrack(entry.clipId)
      if (!found) return
      const { trackIndex, clip } = found
      const selStart = entry.startBar
      const selEnd = entry.endBar
      const sliceLen = Number((selEnd - selStart).toFixed(4))
      if (sliceLen < 0.03125) return
      copied.push({
        trackIndex,
        offsetBar: Number((selStart - minStart).toFixed(4)),
        clip: {
          ...clip,
          startBar: selStart,
          lengthBars: sliceLen,
          sourceOffsetBars: Number(((clip.sourceOffsetBars || 0) + (selStart - clip.startBar)).toFixed(4)),
          fadeInBars: 0,
          fadeOutBars: 0
        }
      })
    })
    if (copied.length === 0) return false
    this.clipboardClips = copied
    return true
  }

  muteSelectedClipRange() {
    const ranges = this.getActiveClipSelectionRanges()
    if (ranges.length === 0) return false
    this.pushUndoSnapshot()
    const mutedIds = []
    ranges.forEach((entry) => {
      const result = this.extractClipRangeSlice(entry, { pushUndo: false })
      if (!result?.middleClip) return
      result.middleClip.muted = !result.middleClip.muted
      mutedIds.push(result.middleClip.id)
    })
    if (mutedIds.length === 0) return false
    this.clipSelection = null
    this.selectedClipIds = new Set(mutedIds)
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  getPrimarySelectedClip() {
    if (this.selectedClipIds.size === 0) return null
    const firstId = this.selectedClipIds.values().next().value
    for (let t = 0; t < this.tracks.length; t++) {
      const found = this.tracks[t].clips.find((c) => c.id === firstId)
      if (found) return found
    }
    return null
  }

  findClipTrackIndex(clipId) {
    for (let i = 0; i < this.tracks.length; i++) {
      if (this.tracks[i].clips.some((c) => c.id === clipId)) return i
    }
    return -1
  }

  selectClipsInsideMarquee(rect, additiveSelection = null) {
    const x1 = Math.min(rect.x1, rect.x2)
    const x2 = Math.max(rect.x1, rect.x2)
    const y1 = Math.min(rect.y1, rect.y2)
    const y2 = Math.max(rect.y1, rect.y2)
    const marqueeStartBar = xToBar(x1, this.zoomValue, this.scrollX)
    const marqueeEndBar = xToBar(x2, this.zoomValue, this.scrollX)

    this.selectedClipIds = additiveSelection ? new Set(additiveSelection) : new Set()
    const matched = []

    this.tracks.forEach((track, tIdx) => {
      const laneTop = this.rulerHeight + tIdx * this.laneHeight - this.scrollY
      const laneBot = laneTop + this.laneHeight
      if (laneBot < y1 || laneTop > y2) return
      track.clips.forEach((clip) => {
        const cx1 = barToX(clip.startBar, this.zoomValue, this.scrollX)
        const cx2 = barToX(clip.startBar + clip.lengthBars, this.zoomValue, this.scrollX)
        if (cx2 >= x1 && cx1 <= x2) {
          this.selectedClipIds.add(clip.id)
          const clipEnd = clip.startBar + clip.lengthBars
          const overlapStart = Math.max(clip.startBar, marqueeStartBar)
          const overlapEnd = Math.min(clipEnd, marqueeEndBar)
          matched.push({
            clip,
            track,
            trackIndex: tIdx,
            overlapStart,
            overlapEnd,
            isPartial: overlapStart > clip.startBar + 0.001 || overlapEnd < clipEnd - 0.001
          })
        }
      })
    })

    // Set clipSelection to the exact overlapped bar range for all matched clips
    // (supports both multi-clip marquee range selection and single-clip partial portion selection).
    const validOverlaps = matched.filter((m) => m.overlapEnd - m.overlapStart >= 0.03125)
    if (validOverlaps.length > 0 && (validOverlaps.length > 1 || validOverlaps[0].isPartial)) {
      const ranges = validOverlaps.map((m) => ({
        clipId: m.clip.id,
        trackId: m.track?.id ?? null,
        trackIndex: m.trackIndex,
        startBar: Number(m.overlapStart.toFixed(4)),
        endBar: Number(m.overlapEnd.toFixed(4))
      }))
      const rangeStart = Math.min(...ranges.map((r) => r.startBar))
      const rangeEnd = Math.max(...ranges.map((r) => r.endBar))
      const primary = ranges[0]
      this.clipSelection = {
        clipId: primary.clipId,
        trackId: primary.trackId,
        trackIndex: primary.trackIndex,
        startBar: Number(rangeStart.toFixed(4)),
        endBar: Number(rangeEnd.toFixed(4)),
        ranges
      }
    } else {
      this.clipSelection = null
    }
  }

  splitClipAtBar(trackIndex, clipIndex, cutBar) {
    const track = this.tracks[trackIndex]
    if (!track) return false
    const clip = track.clips[clipIndex]
    if (!clip) return false
    const endBar = clip.startBar + clip.lengthBars
    if (cutBar <= clip.startBar + 0.0625 || cutBar >= endBar - 0.0625) return false

    this.pushUndoSnapshot()
    const leftLen = Number((cutBar - clip.startBar).toFixed(4))
    const rightLen = Number((endBar - cutBar).toFixed(4))

    const rightClip = {
      ...clip,
      id: this.generateClipId(),
      startBar: Number(cutBar.toFixed(4)),
      lengthBars: rightLen,
      sourceOffsetBars: Number(((clip.sourceOffsetBars || 0) + leftLen).toFixed(4)),
      fadeInBars: 0,
      fadeOutBars: Math.min(clip.fadeOutBars || 0, rightLen * 0.5)
    }

    clip.lengthBars = leftLen
    clip.fadeOutBars = 0
    clip.fadeInBars = Math.min(clip.fadeInBars || 0, leftLen * 0.5)

    track.clips.splice(clipIndex + 1, 0, rightClip)
    this.selectSingleClip(rightClip.id)
    this.renderFrame()
    this.schedulePersist()
    return true
  }

  splitSelectedClipsAtPlayhead() {
    let didSplit = false
    const targets = []
    this.tracks.forEach((track, tIdx) => {
      track.clips.forEach((clip, cIdx) => {
        if (this.selectedClipIds.has(clip.id)) {
          targets.push({ tIdx, cIdx, clip })
        }
      })
    })

    // Split from right to left so indices stay valid (prefer editCursorBar, fallback to playheadBar)
    for (let i = targets.length - 1; i >= 0; i--) {
      const { tIdx, clip } = targets[i]
      const cIdx = this.tracks[tIdx].clips.indexOf(clip)
      if (cIdx !== -1) {
        const splitAtEdit = this.splitClipAtBar(tIdx, cIdx, this.editCursorBar)
        if (splitAtEdit) {
          didSplit = true
        } else if (Math.abs(this.playheadBar - this.editCursorBar) > 0.01 && this.splitClipAtBar(tIdx, cIdx, this.playheadBar)) {
          didSplit = true
        }
      }
    }
    return didSplit
  }

  duplicateSelectedClips() {
    if (this.selectedClipIds.size === 0) return
    this.pushUndoSnapshot()
    const nextSelection = new Set()

    this.tracks.forEach((track) => {
      const toDup = track.clips.filter((c) => this.selectedClipIds.has(c.id))
      toDup.forEach((clip) => {
        const clone = {
          ...clip,
          id: this.generateClipId(),
          startBar: Number((clip.startBar + clip.lengthBars).toFixed(4))
        }
        track.clips.push(clone)
        this.ensureTotalBarsForClip(clone)
        nextSelection.add(clone.id)
      })
    })

    this.selectedClipIds = nextSelection
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
  }

  copySelectedClips() {
    const copied = []
    let minBar = Infinity
    this.tracks.forEach((track, tIdx) => {
      track.clips.forEach((clip) => {
        if (this.selectedClipIds.has(clip.id)) {
          minBar = Math.min(minBar, clip.startBar)
          copied.push({ trackIndex: tIdx, clip: { ...clip } })
        }
      })
    })
    if (copied.length === 0) return
    this.clipboardClips = copied.map((item) => ({
      trackIndex: item.trackIndex,
      offsetBar: item.clip.startBar - minBar,
      clip: item.clip
    }))
  }

  pasteClipsAtPlayhead() {
    if (!this.clipboardClips.length || !this.tracks.length) return
    this.pushUndoSnapshot()
    const nextSelection = new Set()

    this.clipboardClips.forEach((entry) => {
      const tIdx = Math.min(this.tracks.length - 1, Math.max(0, entry.trackIndex))
      const pasted = {
        ...entry.clip,
        id: this.generateClipId(),
        startBar: Number((this.editCursorBar + entry.offsetBar).toFixed(4))
      }
      this.tracks[tIdx].clips.push(pasted)
      this.ensureTotalBarsForClip(pasted)
      nextSelection.add(pasted.id)
    })

    this.selectedClipIds = nextSelection
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
  }

  deleteSelectedClips() {
    if (this.selectedClipIds.size === 0) return
    this.pushUndoSnapshot()
    this.tracks.forEach((track) => {
      track.clips = track.clips.filter((c) => !this.selectedClipIds.has(c.id))
    })
    this.selectedClipIds.clear()
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
  }

  toggleSelectedClipsMute() {
    if (this.selectedClipIds.size === 0) return
    this.pushUndoSnapshot()
    const primary = this.getPrimarySelectedClip()
    const nextMuted = primary ? !primary.muted : true
    this.tracks.forEach((track) => {
      track.clips.forEach((clip) => {
        if (this.selectedClipIds.has(clip.id)) clip.muted = nextMuted
      })
    })
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
  }

  toggleSelectedClipsLoop() {
    if (this.selectedClipIds.size === 0) return
    this.pushUndoSnapshot()
    const primary = this.getPrimarySelectedClip()
    const nextLoop = primary ? !primary.loopEnabled : true
    this.tracks.forEach((track) => {
      track.clips.forEach((clip) => {
        if (this.selectedClipIds.has(clip.id)) clip.loopEnabled = nextLoop
      })
    })
    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()
  }

  addMarkerAtBar(bar) {
    this.pushUndoSnapshot()
    const idx = this.markers.length
    const defaultLabels = [ "Intro", "Verse", "Build", "Drop", "Bridge", "Breakdown", "Outro" ]
    const label = defaultLabels[idx % defaultLabels.length]
    const safeBar = Math.max(1.0, Number(bar.toFixed(4)))
    this.markers.push({
      id: `marker_${Date.now()}_${idx}`,
      bar: safeBar,
      label,
      color: MARKER_PALETTE[idx % MARKER_PALETTE.length]
    })
    this.markers.sort((a, b) => a.bar - b.bar)
    this.ensureHorizonForBar(safeBar)
    this.renderFrame()
    this.schedulePersist()
  }

  shiftSelectedTrack(delta) {
    if (!this.tracks.length) return
    const curIdx = this.tracks.findIndex((t) => Number(t.id) === Number(this.selectedTrackId))
    const nextIdx = Math.max(0, Math.min(this.tracks.length - 1, (curIdx >= 0 ? curIdx : 0) + delta))
    this.selectedTrackId = this.tracks[nextIdx].id
    this.renderFrame()
  }

  zoomToFitArrangement() {
    let maxBar = 9.0
    this.tracks.forEach((t) => {
      t.clips.forEach((c) => {
        maxBar = Math.max(maxBar, c.startBar + c.lengthBars + 1)
      })
    })
    const { width } = this.viewportSize()
    const targetPpb = Math.max(0.01, (width - 24) / Math.max(4, maxBar - 1))
    const nextZoom = clampZoom((targetPpb / 68) * 100)
    this.zoomAnchorActive = true
    this.zoomValue = nextZoom
    this.setScrollX(0)
    this.zoomAnchorActive = false
    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:zoom-changed", { bubbles: true, detail: { zoom: nextZoom } })
    )
  }

  // Contextual Clip Inspector UI Sync
  updateClipInspector() {
    if (!this.clipInspectorEl) return
    const clip = this.getPrimarySelectedClip()
    if (!clip) {
      this.clipInspectorEl.classList.add("hidden")
      return
    }
    this.clipInspectorEl.classList.remove("hidden")

    const q = (key) => this.clipInspectorEl.querySelector(`[data-clip-inspector='${key}']`)
    const kindEl = q("kind")
    const titleEl = q("title")
    const rangeEl = q("range")
    const gainEl = q("gain")
    const gainReadoutEl = q("gainReadout")
    const loopBtn = q("loop")
    const muteBtn = q("mute")
    const cropBtn = q("crop")
    const splitBtn = q("split")
    const hasRange = this.hasActiveClipRange()
    const loopInfo = computeAbletonLoopLayout(clip)

    if (kindEl) kindEl.textContent = (clip.kind || "audio").toUpperCase()
    if (titleEl) {
      const multi = this.selectedClipIds.size > 1 ? ` (+${this.selectedClipIds.size - 1})` : ""
      titleEl.textContent = `${clip.title}${multi}`
    }
    if (rangeEl) {
      if (hasRange) {
        const dur = this.clipSelection.endBar - this.clipSelection.startBar
        rangeEl.textContent = `SEL ${formatBarBeat(this.clipSelection.startBar, this.beatsPerBar)} → ${formatBarBeat(this.clipSelection.endBar, this.beatsPerBar)} (${dur.toFixed(2)}b)`
      } else {
        const endBar = clip.startBar + clip.lengthBars
        const loopTag = loopInfo.isLooping && loopInfo.repeatCount > 1.01 ? ` · ↻ ${loopInfo.repeatCount.toFixed(1)}×` : ""
        rangeEl.textContent = `${formatBarBeat(clip.startBar, this.beatsPerBar)} → ${formatBarBeat(endBar, this.beatsPerBar)} (${clip.lengthBars.toFixed(2)} bars${loopTag})`
      }
    }
    if (cropBtn) cropBtn.classList.toggle("hidden", !hasRange)
    if (splitBtn) splitBtn.textContent = hasRange ? "✂ Isolate" : "✂ Split"
    if (gainEl) gainEl.value = String(clip.gainDb || 0)
    if (gainReadoutEl) {
      const db = Number(clip.gainDb || 0)
      gainReadoutEl.textContent = `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`
    }
    if (loopBtn) {
      loopBtn.className = clip.loopEnabled
        ? "h-5 px-1.5 rounded bg-[#0f2422] border border-[#1f4d47] text-[#2dd4bf] cursor-pointer transition-colors"
        : "h-5 px-1.5 rounded bg-[#1a1918] border border-[#2b2825] text-[#8e8a83] hover:text-[#f4f4f0] cursor-pointer transition-colors"
    }
    if (muteBtn) {
      muteBtn.className = clip.muted
        ? "h-5 px-1.5 rounded bg-[#231911] border border-[#d97706] text-[#f59e0b] cursor-pointer transition-colors"
        : "h-5 px-1.5 rounded bg-[#1a1918] border border-[#2b2825] text-[#8e8a83] hover:text-[#f4f4f0] cursor-pointer transition-colors"
    }
  }

  // Undo / Redo Snapshot Stack (preserves decoded AudioBuffer/peaks references!)
  captureSnapshot() {
    return {
      loopEnabled: this.loopEnabled,
      loopStartBar: this.loopStartBar,
      loopEndBar: this.loopEndBar,
      markers: this.markers.map((m) => ({ ...m })),
      tracks: this.tracks.map((t) => ({
        id: t.id,
        clips: t.clips.map((c) => ({ ...c })),
        automation: (t.automation || []).map((p) => ({ ...p }))
      }))
    }
  }

  restoreSnapshot(snap) {
    if (!snap) return
    this.loopEnabled = snap.loopEnabled
    this.loopStartBar = snap.loopStartBar
    this.loopEndBar = snap.loopEndBar
    this.markers = snap.markers.map((m) => ({ ...m }))

    const snapById = new Map(snap.tracks.map((st) => [ st.id, st ]))
    this.tracks.forEach((t) => {
      const st = snapById.get(t.id)
      if (st) {
        t.clips = st.clips.map((c) => ({ ...c }))
        t.automation = st.automation.map((p) => ({ ...p }))
      }
    })

    this.selectedClipIds.clear()
    this.clipSelection = null
    this.updateClipInspector()
    this.renderFrame()
    this.emitHistoryState()
    this.schedulePersist()
  }

  pushUndoSnapshot() {
    this.undoStack.push(this.captureSnapshot())
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift()
    this.redoStack.length = 0
    this.emitHistoryState()
  }

  undo() {
    if (this.undoStack.length === 0) return
    this.redoStack.push(this.captureSnapshot())
    this.restoreSnapshot(this.undoStack.pop())
  }

  redo() {
    if (this.redoStack.length === 0) return
    this.undoStack.push(this.captureSnapshot())
    this.restoreSnapshot(this.redoStack.pop())
  }

  emitHistoryState() {
    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:history-changed", {
        bubbles: true,
        detail: { canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 }
      })
    )
  }

  // Debounced Persistence to PATCH /workstation/timeline + Granular CRDT Delta Sync
  schedulePersist(delayMs = 180) {
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistTimelineState()
    }, delayMs)
  }

  serializeTrackClips(track) {
    return (track.clips || []).map((c) => ({
      id: c.id,
      title: c.title,
      kind: c.kind,
      start_bar: c.startBar,
      length_bars: c.lengthBars,
      source_offset_bars: c.sourceOffsetBars || 0,
      natural_length_bars: c.naturalLengthBars || null,
      fade_in_bars: c.fadeInBars || 0,
      fade_out_bars: c.fadeOutBars || 0,
      gain_db: c.gainDb || 0,
      muted: Boolean(c.muted),
      loop_enabled: Boolean(c.loopEnabled),
      color: c.color || "cyan",
      sound_library_item_id: c.soundLibraryItemId || null,
      url: c.soundLibraryItemId ? null : (c.url && c.url.startsWith("/rails/active_storage/blobs/") ? c.url : null)
    }))
  }

  serializeTrackAutomation(track) {
    return (track.automation || []).map((pt) => ({ bar: pt.bar, value: pt.value }))
  }

  currentProjectTimelineSnapshot() {
    return {
      bpm: this.bpmValue,
      time_signature_numerator: this.beatsPerBar,
      time_signature_denominator: this.beatUnit,
      loop_enabled: this.loopEnabled,
      loop_start_bar: this.loopStartBar,
      loop_end_bar: this.loopEndBar,
      snap_enabled: this.snapEnabled,
      grid_step_bars: this.gridStepBars,
      follow_playhead: this.followPlayhead,
      metronome_enabled: this.metronomeEnabled,
      total_bars: this.totalBars,
      markers: this.markers
    }
  }

  captureSyncedBaseline() {
    const proj = this.currentProjectTimelineSnapshot()
    this.lastSyncedSnapshot.project = {}
    Object.entries(proj).forEach(([ k, v ]) => {
      this.lastSyncedSnapshot.project[k] = JSON.stringify(v)
    })
    this.lastSyncedSnapshot.tracks = new Map()
    this.tracks.forEach((t) => {
      this.lastSyncedSnapshot.tracks.set(t.id, {
        clips: JSON.stringify(this.serializeTrackClips(t)),
        automation: JSON.stringify(this.serializeTrackAutomation(t))
      })
    })
  }

  emitTimelineTelemetry(detail) {
    if (!this.crdtHost) return
    const playbackMode = this.crdtHost.dataset.playbackSyncMode || "sync"
    const payload = { ...detail, playback_mode: playbackMode }
    if (payload.transport && !shouldBroadcastTransport(playbackMode)) {
      delete payload.transport
    } else if (payload.transport) {
      payload.transport = {
        ...payload.transport,
        bpm: this.bpmValue,
        beats_per_bar: this.beatsPerBar,
        loop_enabled: this.loopEnabled,
        loop_start_bar: this.loopStartBar,
        loop_end_bar: this.loopEndBar,
        sent_at_ms: Date.now()
      }
    }
    this.crdtHost.dispatchEvent(new CustomEvent("crdt:local-telemetry", { detail: payload }))
  }

  emitTimelineCrdtDelta(entityType, entityMeta, changes, { sendViaCable = false } = {}) {
    if (!this.crdtHost) return { hlc: null, nodeId: null }
    let assignedHlc = null
    let assignedNodeId = null
    this.crdtHost.dispatchEvent(
      new CustomEvent("crdt:local-change", {
        detail: {
          entity_type: entityType,
          entity_uuid: entityMeta?.uuid,
          entity_id: entityMeta?.id,
          action: "update",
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
    return { hlc: assignedHlc, nodeId: assignedNodeId || this.clientNodeId || this.crdtHost.dataset.crdtNodeId }
  }

  async persistTimelineState() {
    const curProj = this.currentProjectTimelineSnapshot()
    const dirtyTimeline = {}
    const dirtyProjectCrdt = {}
    const dirtyTimelineSettings = {}

    Object.entries(curProj).forEach(([ k, v ]) => {
      const serialized = JSON.stringify(v)
      if (this.lastSyncedSnapshot.project[k] !== serialized) {
        dirtyTimeline[k] = v
        this.lastSyncedSnapshot.project[k] = serialized
        if (k === "bpm" || k === "time_signature_numerator" || k === "time_signature_denominator") {
          dirtyProjectCrdt[k] = v
        } else {
          dirtyTimelineSettings[k] = v
        }
      }
    })
    if (Object.keys(dirtyTimelineSettings).length > 0) {
      dirtyProjectCrdt.settings_jsonb = { timeline: dirtyTimelineSettings }
    }

    const dirtyTracksPayload = []
    const dirtyTrackCrdtOps = []
    this.tracks.forEach((t) => {
      const prev = this.lastSyncedSnapshot.tracks.get(t.id) || { clips: "", automation: "" }
      const clips = this.serializeTrackClips(t)
      const automation = this.serializeTrackAutomation(t)
      const clipsStr = JSON.stringify(clips)
      const autoStr = JSON.stringify(automation)
      const entry = { id: t.id }
      const routingPatch = {}

      if (prev.clips !== clipsStr) {
        entry.clips = clips
        routingPatch.clips = clips
        prev.clips = clipsStr
      }
      if (prev.automation !== autoStr) {
        entry.automation = automation
        routingPatch.automation = automation
        prev.automation = autoStr
      }
      this.lastSyncedSnapshot.tracks.set(t.id, prev)

      if (Object.keys(routingPatch).length > 0) {
        dirtyTracksPayload.push(entry)
        dirtyTrackCrdtOps.push({ track: t, routingPatch })
      }
    })

    if (Object.keys(dirtyTimeline).length === 0 && dirtyTracksPayload.length === 0) {
      return
    }
    if (dirtyTracksPayload.length > 0) {
      dirtyTimeline.tracks = dirtyTracksPayload
    }

    // Assign unified HLC watermark & record locally (and queue to crdt-sync if offline)
    let hlc = null
    let nodeId = this.clientNodeId || this.crdtHost?.dataset?.crdtNodeId || null

    if (Object.keys(dirtyProjectCrdt).length > 0) {
      const res = this.emitTimelineCrdtDelta(
        "Project",
        {
          uuid: this.crdtHost?.dataset?.crdtSyncProjectUuidValue,
          id: Number(this.crdtHost?.dataset?.crdtSyncProjectIdValue) || undefined
        },
        dirtyProjectCrdt,
        { sendViaCable: false }
      )
      hlc = res.hlc || hlc
      nodeId = res.nodeId || nodeId
      if (hlc) {
        Object.entries(dirtyProjectCrdt).forEach(([ k, v ]) => {
          if (k === "settings_jsonb") {
            HybridLogicalClock.recordJsonbWatermarks(this.crdtProjectState, "settings_jsonb", v, hlc, nodeId || "local")
          } else {
            HybridLogicalClock.recordFieldWatermark(this.crdtProjectState, k, hlc, nodeId || "local")
          }
        })
      }
    }

    dirtyTrackCrdtOps.forEach(({ track, routingPatch }) => {
      const res = this.emitTimelineCrdtDelta(
        "Track",
        { id: track.id, uuid: track.uuid },
        { input_routing_jsonb: routingPatch },
        { sendViaCable: false }
      )
      hlc = res.hlc || hlc
      nodeId = res.nodeId || nodeId
      if (hlc) {
        HybridLogicalClock.recordJsonbWatermarks(track, "input_routing_jsonb", routingPatch, hlc, nodeId || "local")
      }
    })

    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content
    try {
      await fetch("/workstation/timeline", {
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
          timeline: dirtyTimeline
        })
      })
    } catch (_e) {
      // Offline resilient: deltas are queued in crdt-sync controller
    }
  }

  onCrdtRemoteTelemetry(data) {
    if (!data || !data.origin_node_id) return
    if (typeof data.cursor_bar === "number" || typeof data.preview_start_bar === "number") {
      this.remotePeers.set(data.origin_node_id, {
        node_id: data.origin_node_id,
        username: data.username || data.origin_node_id,
        color_hex: data.color_hex || "#38bdf8",
        cursor_bar: typeof data.cursor_bar === "number" ? data.cursor_bar : null,
        cursor_track_id: data.cursor_track_id ? Number(data.cursor_track_id) : null,
        dragging_clip_id: data.dragging_clip_id || null,
        preview_start_bar: typeof data.preview_start_bar === "number" ? data.preview_start_bar : null,
        preview_length_bars: typeof data.preview_length_bars === "number" ? data.preview_length_bars : null,
        updated_at: performance.now()
      })
      this.renderFrame()
    }
    const localPlaybackMode = this.crdtHost?.dataset?.playbackSyncMode || "sync"
    if (
      shouldApplyRemoteTransport(localPlaybackMode) &&
      data.transport &&
      typeof data.transport.playhead_bar === "number" &&
      Number.isFinite(data.transport.playhead_bar)
    ) {
      const remoteBar = computeSyncedPlayheadBar({
        playheadBar: data.transport.playhead_bar,
        playing: Boolean(data.transport.playing),
        bpm: Number(data.transport.bpm) || this.bpmValue,
        beatsPerBar: Number(data.transport.beats_per_bar) || this.beatsPerBar,
        sentAtMs: Number(data.transport.sent_at_ms) || Number(data.timestamp_ms) || 0,
        nowMs: Date.now(),
        loopEnabled: data.transport.loop_enabled !== undefined ? Boolean(data.transport.loop_enabled) : this.loopEnabled,
        loopStartBar: Number(data.transport.loop_start_bar) || this.loopStartBar,
        loopEndBar: Number(data.transport.loop_end_bar) || this.loopEndBar
      })
      if (typeof data.transport.playing === "boolean" && data.transport.playing !== this.playingValue) {
        this.element.dataset.dawTimelineRemotePlayheadBar = String(remoteBar)
      }
      this.setPlayheadBar(remoteBar, { autoScroll: this.followPlayhead })
      this.prevPlayheadBar = this.playheadBar
    }
  }

  onCrdtPeerLeave(data) {
    if (!data?.node_id) return
    if (this.remotePeers.delete(data.node_id)) {
      this.renderFrame()
    }
  }

  onCrdtRemoteDelta(data) {
    if (!data || !data.applied) return
    const { entity_type: entityType, entity_uuid: entityUuid, entity_id: entityId, action, applied_changes: changes, hlc, actor } = data
    if (action !== "update") return

    if (entityType === "Project") {
      const configUpdate = {}
      let dirtyRender = false

      if ("time_signature_numerator" in (changes || {})) {
        if (HybridLogicalClock.shouldApplyField(this.crdtProjectState.state_jsonb, "time_signature_numerator", hlc)) {
          this.beatsPerBar = Number(changes.time_signature_numerator) || 4
          HybridLogicalClock.recordFieldWatermark(this.crdtProjectState, "time_signature_numerator", hlc, actor)
          this.lastSyncedSnapshot.project.time_signature_numerator = JSON.stringify(this.beatsPerBar)
          configUpdate.time_signature_numerator = this.beatsPerBar
          dirtyRender = true
        }
      }
      if ("time_signature_denominator" in (changes || {})) {
        if (HybridLogicalClock.shouldApplyField(this.crdtProjectState.state_jsonb, "time_signature_denominator", hlc)) {
          this.beatUnit = Number(changes.time_signature_denominator) || 4
          HybridLogicalClock.recordFieldWatermark(this.crdtProjectState, "time_signature_denominator", hlc, actor)
          this.lastSyncedSnapshot.project.time_signature_denominator = JSON.stringify(this.beatUnit)
          configUpdate.time_signature_denominator = this.beatUnit
          dirtyRender = true
        }
      }

      const incomingTimeline = changes?.settings_jsonb?.timeline
      if (incomingTimeline && HybridLogicalClock.isPlainObject(incomingTimeline)) {
        const accepted = HybridLogicalClock.mergeJsonbField(
          this.crdtProjectState,
          "settings_jsonb",
          { timeline: incomingTimeline },
          hlc,
          actor
        )
        const tl = accepted.timeline || {}
        if (typeof tl.loop_enabled === "boolean") {
          this.loopEnabled = tl.loop_enabled
          this.lastSyncedSnapshot.project.loop_enabled = JSON.stringify(this.loopEnabled)
          configUpdate.loop_enabled = this.loopEnabled
          dirtyRender = true
        }
        if (typeof tl.loop_start_bar === "number") {
          this.loopStartBar = tl.loop_start_bar
          this.lastSyncedSnapshot.project.loop_start_bar = JSON.stringify(this.loopStartBar)
          dirtyRender = true
        }
        if (typeof tl.loop_end_bar === "number") {
          this.loopEndBar = tl.loop_end_bar
          this.lastSyncedSnapshot.project.loop_end_bar = JSON.stringify(this.loopEndBar)
          dirtyRender = true
        }
        if (typeof tl.snap_enabled === "boolean") {
          this.snapEnabled = tl.snap_enabled
          this.lastSyncedSnapshot.project.snap_enabled = JSON.stringify(this.snapEnabled)
          configUpdate.snap_enabled = this.snapEnabled
        }
        if (typeof tl.grid_step_bars === "number") {
          this.gridStepBars = tl.grid_step_bars
          this.lastSyncedSnapshot.project.grid_step_bars = JSON.stringify(this.gridStepBars)
          configUpdate.grid_step_bars = this.gridStepBars
          dirtyRender = true
        }
        if (typeof tl.follow_playhead === "boolean") {
          this.followPlayhead = tl.follow_playhead
          this.lastSyncedSnapshot.project.follow_playhead = JSON.stringify(this.followPlayhead)
          configUpdate.follow_playhead = this.followPlayhead
        }
        if (typeof tl.metronome_enabled === "boolean") {
          this.metronomeEnabled = tl.metronome_enabled
          this.lastSyncedSnapshot.project.metronome_enabled = JSON.stringify(this.metronomeEnabled)
          configUpdate.metronome_enabled = this.metronomeEnabled
        }
        if (typeof tl.total_bars === "number") {
          this.totalBars = Math.max(this.totalBars, 8, tl.total_bars)
          this.lastSyncedSnapshot.project.total_bars = JSON.stringify(this.totalBars)
          this.syncScrollerGeometry()
          dirtyRender = true
        }
        if (Array.isArray(tl.markers)) {
          this.markers = tl.markers.map((m, idx) => ({
            id: m.id || `marker_${idx + 1}`,
            bar: Math.max(1.0, Number(m.bar) || 1.0),
            label: String(m.label || `M${idx + 1}`),
            color: m.color || MARKER_PALETTE[idx % MARKER_PALETTE.length]
          }))
          this.lastSyncedSnapshot.project.markers = JSON.stringify(this.markers)
          dirtyRender = true
        }
      }

      if (Object.keys(configUpdate).length > 0) {
        this.element.dispatchEvent(
          new CustomEvent("daw-timeline:remote-config-updated", { bubbles: true, detail: configUpdate })
        )
      }
      if (dirtyRender) {
        this.emitPlayheadPosition()
        this.renderFrame()
      }
    } else if (entityType === "Track") {
      const routing = changes?.input_routing_jsonb
      if (!routing || !HybridLogicalClock.isPlainObject(routing)) return

      const track = this.tracks.find((t) => (entityUuid && t.uuid === entityUuid) || Number(t.id) === Number(entityId))
      if (!track) return

      const accepted = HybridLogicalClock.mergeJsonbField(track, "input_routing_jsonb", routing, hlc, actor)
      const prevSnap = this.lastSyncedSnapshot.tracks.get(track.id) || { clips: "", automation: "" }
      let changed = false

      if (Array.isArray(accepted.clips)) {
        const existingById = new Map((track.clips || []).map((c) => [ c.id, c ]))
        const style = TRACK_STYLES[track.kind] || TRACK_STYLES.audio
        track.clips = accepted.clips.map((c, cIdx) => {
          const prev = existingById.get(c.id)
          const clipKind = c.kind || track.kind || "audio"
          const clipStyle = TRACK_STYLES[clipKind] || style
          const nextClip = {
            id: c.id || `track_${track.id}_clip_${cIdx + 1}`,
            title: c.title || "CLIP",
            kind: clipKind,
            startBar: Math.max(1.0, Number(c.start_bar ?? 1.0)),
            lengthBars: Math.max(0.0625, Number(c.length_bars ?? 2.0)),
            sourceOffsetBars: Math.max(0, Number(c.source_offset_bars ?? 0)),
            naturalLengthBars: c.natural_length_bars ? Number(c.natural_length_bars) : null,
            fadeInBars: Math.max(0, Number(c.fade_in_bars ?? 0)),
            fadeOutBars: Math.max(0, Number(c.fade_out_bars ?? 0)),
            gainDb: Number(c.gain_db ?? 0),
            muted: Boolean(c.muted),
            loopEnabled: Boolean(c.loop_enabled),
            color: c.color || "cyan",
            soundLibraryItemId: c.sound_library_item_id || null,
            url: c.url || prev?.url || null,
            waveStyle: c.wave_style || track.waveStyle || clipStyle.waveStyle,
            tint: clipStyle.tint,
            bg: clipStyle.bg,
            border: clipStyle.border,
            peaks: prev?.peaks || null,
            audioBuffer: prev?.audioBuffer || null,
            midiNotes: prev?.midiNotes || null,
            midiMinPitch: prev?.midiMinPitch,
            midiMaxPitch: prev?.midiMaxPitch
          }
          if (nextClip.url && !nextClip.audioBuffer && !nextClip.midiNotes) {
            this.loadClipMedia(nextClip, { resizeToNatural: false })
          }
          return nextClip
        })
        prevSnap.clips = JSON.stringify(this.serializeTrackClips(track))
        changed = true
      }

      if (Array.isArray(accepted.automation)) {
        track.automation = accepted.automation.map((pt) => ({
          bar: Math.max(1.0, Number(pt.bar) || 1.0),
          value: Math.max(0.0, Math.min(1.0, Number(pt.value) ?? 0.5))
        }))
        prevSnap.automation = JSON.stringify(this.serializeTrackAutomation(track))
        changed = true
      }

      this.lastSyncedSnapshot.tracks.set(track.id, prevSnap)
      if (changed) {
        this.updateClipInspector()
        this.renderFrame()
      }
    }
  }

  // Live Armed-Track Sample Recording directly onto the Timeline (Web Audio PCM WAV + Active Storage persistence)
  async startRecording() {
    if (this.activeRecording) return
    if (!this.tracks.length) return

    let armedTracks = this.tracks.filter((t) => t.armed)
    if (armedTracks.length === 0) {
      const fallback = this.tracks.find((t) => Number(t.id) === Number(this.selectedTrackId)) || this.tracks[0]
      if (!fallback) return
      fallback.armed = true
      armedTracks = [ fallback ]
      this.element.dispatchEvent(
        new CustomEvent("daw-timeline:track-armed", {
          bubbles: true,
          detail: { trackId: fallback.id, armed: true }
        })
      )
    }

    const ctx = this.audioEngine.ensureContext()
    const started = await this.recorder.start({ audioCtx: ctx, preferMic: true })
    if (!started?.ok) return

    const startBar = this.playingValue ? this.playheadBar : this.editCursorBar
    if (!this.playingValue) {
      this.setPlayheadBar(startBar)
    }

    this.activeRecording = {
      startBar: Number(startBar.toFixed(4)),
      endBar: Number((startBar + 0.06).toFixed(4)),
      trackIds: armedTracks.map((t) => Number(t.id)),
      livePeaks: [ this.recorder.getLivePeak() ],
      lastSampleMs: performance.now(),
      inputSource: started.inputSource || "internal"
    }

    this.element.dataset.recording = "true"
    this.element.dataset.recordingInput = this.activeRecording.inputSource
    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:recording-state", {
        bubbles: true,
        detail: {
          recording: true,
          startTransport: !this.playingValue,
          inputSource: this.activeRecording.inputSource,
          trackIds: this.activeRecording.trackIds
        }
      })
    )
    this.renderFrame()
  }

  async stopRecording() {
    if (!this.activeRecording) return
    const rec = this.activeRecording
    this.activeRecording = null
    this.element.dataset.recording = "false"

    const capture = await this.recorder.stop()
    if (!capture || !capture.wavBlob) {
      this.element.dispatchEvent(
        new CustomEvent("daw-timeline:recording-state", {
          bubbles: true,
          detail: { recording: false, clipCount: 0 }
        })
      )
      this.renderFrame()
      return
    }

    const barsPerSec = (this.bpmValue / 60.0) / this.beatsPerBar
    const audioLenBars = Math.max(0.25, capture.durationSec * barsPerSec)
    const visualLenBars = Math.max(0.25, rec.endBar - rec.startBar)
    const finalLenBars = Number(Math.max(audioLenBars, visualLenBars).toFixed(4))

    const takeNumber = ++this.recordingTakeCounter
    const localUrl = URL.createObjectURL(capture.wavBlob)
    this.audioEngine.registerAudioAsset(localUrl, {
      buffer: capture.audioBuffer,
      peaks: capture.peaks,
      durationSec: capture.durationSec
    })

    this.pushUndoSnapshot()
    const createdClips = []
    const style = TRACK_STYLES.audio

    rec.trackIds.forEach((trackId) => {
      const track = this.tracks.find((t) => Number(t.id) === Number(trackId))
      if (!track) return

      const clip = {
        id: this.generateClipId(),
        title: `REC TAKE ${takeNumber} (${track.number || track.id})`,
        kind: "audio",
        startBar: rec.startBar,
        lengthBars: finalLenBars,
        sourceOffsetBars: 0,
        naturalLengthBars: finalLenBars,
        fadeInBars: 0,
        fadeOutBars: 0,
        gainDb: 0,
        muted: false,
        loopEnabled: false,
        color: "rose",
        soundLibraryItemId: null,
        url: localUrl,
        waveStyle: style.waveStyle,
        tint: "#f43f5e",
        bg: "rgba(69, 18, 28, 0.65)",
        border: "#e11d48",
        peaks: capture.peaks,
        audioBuffer: capture.audioBuffer,
        midiNotes: null
      }
      track.clips.push(clip)
      this.ensureTotalBarsForClip(clip)
      createdClips.push(clip)
    })

    if (createdClips.length > 0) {
      this.selectedClipIds = new Set(createdClips.map((c) => c.id))
      this.clipSelection = null
      this.element.dataset.lastRecordedClipId = createdClips[0].id
      this.setEditCursorBar(Number((rec.startBar + finalLenBars).toFixed(4)))
    }

    this.updateClipInspector()
    this.renderFrame()
    this.schedulePersist()

    this.element.dispatchEvent(
      new CustomEvent("daw-timeline:recording-state", {
        bubbles: true,
        detail: {
          recording: false,
          clipCount: createdClips.length,
          clipIds: createdClips.map((c) => c.id),
          inputSource: capture.inputSource
        }
      })
    )

    // Persist recorded WAV into Active Storage / S3 & user's My Samples library when signed in
    this.uploadRecordedTakeToLibrary(capture, takeNumber, createdClips)
  }

  async uploadRecordedTakeToLibrary(capture, takeNumber, createdClips) {
    if (!capture?.wavBlob || !createdClips.length) return
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content || ""

    try {
      const formData = new FormData()
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(11, 19)
      const fileName = `rec_take_${takeNumber}_${stamp}.wav`
      formData.append("sound_library_item[file]", capture.wavBlob, fileName)
      const workstationEl = document.getElementById("jaku_workstation")
      const activeProjectId = workstationEl?.dataset?.workstationProjectIdValue
      if (activeProjectId) {
        formData.append("sound_library_item[project_id]", String(activeProjectId))
      }

      const response = await fetch("/workstation/sound_library_items.json", {
        method: "POST",
        headers: {
          ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
          Accept: "application/json"
        },
        credentials: "same-origin",
        body: formData
      })
      if (!response.ok) return

      const data = await response.json()
      const uploaded = Array.isArray(data.items) ? data.items[0] : null
      if (!uploaded?.url) return

      this.audioEngine.registerAudioAsset(uploaded.url, {
        buffer: capture.audioBuffer,
        peaks: capture.peaks,
        durationSec: capture.durationSec
      })

      createdClips.forEach((clip) => {
        clip.soundLibraryItemId = uploaded.id
        clip.url = uploaded.url
      })

      // Dynamically inject new take into Sound Browser -> My Samples project folder list
      const listEl =
        (data.folder_list_dom_id && document.getElementById(data.folder_list_dom_id)) ||
        document.getElementById("sound_browser_user_items")
      if (listEl && uploaded.card_html) {
        listEl.insertAdjacentHTML("afterbegin", uploaded.card_html)
        const emptyEl = document.getElementById("sound_browser_empty_state")
        if (emptyEl) emptyEl.classList.add("hidden")
        const folderEmptyEl = data.folder_empty_dom_id && document.getElementById(data.folder_empty_dom_id)
        if (folderEmptyEl) folderEmptyEl.classList.add("hidden")
      }
      const folderCountEl = data.folder_count_dom_id && document.getElementById(data.folder_count_dom_id)
      if (folderCountEl && typeof data.folder_count === "number") {
        folderCountEl.textContent = String(data.folder_count)
      }
      const countEl = document.getElementById("sound_browser_my_samples_count")
      if (countEl && typeof data.total_count === "number") {
        countEl.textContent = String(data.total_count)
      }

      this.element.dataset.lastRecordedItemId = String(uploaded.id)
      this.schedulePersist()
    } catch (_err) {
      // Local blob URL remains playable even when signed out or offline
    }
  }

  // Hydrate entire DAW timeline state from a CRDT Branch Checkout or Merge
  hydrateProjectState(payload) {
    if (!payload || typeof payload !== "object") return

    if (this.activeRecording) {
      this.stopRecording()
    }

    const cfg = payload.timeline_config || {}
    if (typeof cfg.loop_enabled === "boolean") this.loopEnabled = cfg.loop_enabled
    if (Number(cfg.loop_start_bar) >= 1) this.loopStartBar = Number(cfg.loop_start_bar)
    if (Number(cfg.loop_end_bar) > this.loopStartBar) this.loopEndBar = Number(cfg.loop_end_bar)
    if (typeof cfg.snap_enabled === "boolean") this.snapEnabled = cfg.snap_enabled
    if (Number(cfg.grid_step_bars) > 0) this.gridStepBars = Number(cfg.grid_step_bars)
    if (Number(cfg.total_bars) >= 8) this.totalBars = Number(cfg.total_bars)

    const tsNum = Number(payload.time_signature_numerator ?? cfg.time_signature_numerator)
    const tsDen = Number(payload.time_signature_denominator ?? cfg.time_signature_denominator)
    if (tsNum >= 2) this.beatsPerBar = tsNum
    if (tsDen >= 2) this.beatUnit = tsDen

    if (Array.isArray(cfg.markers)) {
      this.markers = cfg.markers.map((m, idx) => ({
        id: m.id || `marker_${idx + 1}`,
        bar: Math.max(1.0, Number(m.bar) || 1.0),
        label: String(m.label || `M${idx + 1}`),
        color: m.color || MARKER_PALETTE[idx % MARKER_PALETTE.length]
      }))
    }

    if (Array.isArray(payload.tracks)) {
      this.tracksValue = payload.tracks
      this.tracks = this.buildInitialTracks()
      if (this.tracks.length > 0) {
        this.selectedTrackId = this.tracks[0].id
        this.selectedTrackIds = new Set([ Number(this.tracks[0].id) ])
      } else {
        this.selectedTrackId = null
        this.selectedTrackIds = new Set()
      }
    }

    if (Number(payload.bpm) > 0) {
      this.element.dataset.dawTimelineRemoteBpm = "true"
      this.bpmValue = Number(payload.bpm)
    }

    this.selectedClipIds.clear()
    this.clipSelection = null
    this.selectedMarkerId = null
    this.captureSyncedBaseline()
    this.hydrateRemoteClipAssets()
    this.syncScrollerGeometry()
    this.updateClipInspector()
    this.emitPlayheadPosition()
    this.emitCursorPosition()
    this.renderFrame()
  }

  generateClipId() {
    return `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  }

  // Main Multi-Backend Render Execution (WebGPU WGSL | WebGL2 GLSL3 | Canvas2D)
  renderFrame() {
    if (!this.isReady) return
    const { width, height, dpr } = this.viewportSize()
    if (width < 1 || height < 1) return

    const theme = resolveThemeTokens(document)
    buildTimelineScene(
      this.scene,
      {
        width,
        height,
        rulerHeight: this.rulerHeight,
        laneHeight: this.laneHeight,
        zoom: this.zoomValue,
        scrollX: this.scrollX,
        scrollY: this.scrollY,
        beatsPerBar: this.beatsPerBar,
        totalBars: this.totalBars,
        tracks: this.tracks,
        selectedTrackId: this.selectedTrackId,
        selectedTrackIds: this.selectedTrackIds,
        selectedClipIds: this.selectedClipIds,
        hoveredClipId: this.hoveredClipId,
        hoveredClipRange: this.hoveredClipRange,
        clipSelection: this.clipSelection,
        selectedMarkerId: this.selectedMarkerId,
        hoveredMarkerId: this.hoveredMarkerId,
        hoveredMarkerDeleteId: this.hoveredMarkerDeleteId,
        autoLanes: this.autoLanesValue,
        hoveredNode: this.hoveredNode,
        loopEnabled: this.loopEnabled,
        loopStartBar: this.loopStartBar,
        loopEndBar: this.loopEndBar,
        markers: this.markers,
        dropPreview: this.dropPreview,
        marqueeRect: this.marqueeRect,
        razorPreview: this.razorPreview,
        animPhase: this.animPhase,
        tooltip: this.tooltip,
        activeTool: this.activeTool,
        playheadBar: this.playheadBar,
        editCursorBar: this.editCursorBar,
        activeRecording: this.activeRecording,
        remotePeers: this.remotePeers
      },
      theme
    )

    const ctx2d = this.element.getContext("2d", { willReadFrequently: true })
    const backend = this.resolveActiveBackend()
    if (backend !== this.activeBackend) {
      this.syncBackendSurfaceVisibility()
      this.emitRendererStatus()
    }

    let renderedOnGpu = false
    if (backend === "webgpu" && this.webgpuRenderer?.ready) {
      renderedOnGpu = this.webgpuRenderer.render(this.scene)
    } else if (backend === "webgl2" && this.webgl2Renderer?.ready) {
      renderedOnGpu = this.webgl2Renderer.render(this.scene)
    }

    if (renderedOnGpu) {
      this.canvas2dRenderer.renderTextOverlay(ctx2d, dpr, this.scene)
    } else {
      // Seamless fallback to Canvas2D full render
      if (this.webgpuCanvas) this.webgpuCanvas.classList.add("hidden")
      if (this.webgl2Canvas) this.webgl2Canvas.classList.add("hidden")
      this.canvas2dRenderer.renderFull(ctx2d, dpr, this.scene)
    }

    const totalClips = this.tracks.reduce((sum, t) => sum + (t.clips?.length || 0), 0)
    const primaryClip = this.getPrimarySelectedClip()
    const primaryLoop = primaryClip ? computeAbletonLoopLayout(primaryClip) : null
    this.element.dataset.trackCount = String(this.tracks.length)
    this.element.dataset.clipCount = String(totalClips)
    this.element.dataset.selectedClipCount = String(this.selectedClipIds.size)
    this.element.dataset.clipSelectionId = this.clipSelection?.clipId || ""
    this.element.dataset.clipSelectionCount = String(this.getActiveClipSelectionRanges().length)
    this.element.dataset.clipSelectionStart = this.clipSelection ? String(this.clipSelection.startBar) : ""
    this.element.dataset.clipSelectionEnd = this.clipSelection ? String(this.clipSelection.endBar) : ""
    this.element.dataset.primaryClipLoopEnabled = primaryClip ? String(Boolean(primaryClip.loopEnabled)) : ""
    this.element.dataset.primaryClipRepeatCount = primaryLoop ? String(primaryLoop.repeatCount) : ""
    this.element.dataset.markerCount = String(this.markers.length)
    this.element.dataset.totalBars = String(this.totalBars)
    this.element.dataset.scrollX = String(Math.round(this.scrollX || 0))
    this.element.dataset.instanceCount = String(this.scene.instanceCount)
  }
}
