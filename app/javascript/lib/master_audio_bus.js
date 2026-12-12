// app/javascript/lib/master_audio_bus.js
// Unified Stereo Master Bus — Manages Workstation DAW, DJ Deck Master Out, and Studio Master Out
// with Main DSP chain (HPF, LPF, Soft-Clip Drive, Bus Compressor, Master Out Gain/Mute),
// Project Master Out Sync / Local Split routing, and cross-tab BroadcastChannel synchronization.

import {
    DEFAULT_MAIN_DSP,
    sanitizeMainDspConfig,
    isSyncedWithProjectMasterOut
} from "lib/playback_sync"

const VALID_SOURCES = [ "workstation", "dj", "studio" ]

function clampMasterDb(db, fallback = 0.0) {
    const n = Number(db)
    if (!Number.isFinite(n)) return fallback
    return Math.round(Math.max(-24, Math.min(6, n)) * 100) / 100
}

function buildSoftClipCurve(driveAmount) {
    const drive = Math.max(0, Math.min(1, Number(driveAmount) || 0))
    const samples = 256
    const curve = new Float32Array(samples)
    const k = 1.0 + drive * 12.0
    const norm = Math.tanh(k) || 1.0
    for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1
        curve[i] = Math.tanh(x * k) / norm
    }
    return curve
}

class JykiMasterAudioBus {
    constructor() {
        this.ctx = null
        this.masterInput = null
        this.analyserL = null
        this.analyserR = null
        this.taps = new Map()
        this.floatBufL = new Float32Array(2048)
        this.floatBufR = new Float32Array(2048)
        this.freqBufL = new Float32Array(1024)
        this.freqBufR = new Float32Array(1024)
        this.fftBands = new Float32Array(128)
        this.syncEnabled = true
        this.mainDspSynced = true
        this.sourcesEnabled = { workstation: true, dj: true, studio: true }
        this.projectMasterState = {
            masterGainDb: 0.0,
            dsp: { ...DEFAULT_MAIN_DSP }
        }
        this.localMasterState = {
            masterGainDb: 0.0,
            dsp: { ...DEFAULT_MAIN_DSP }
        }
        this.masterGainDb = 0.0
        this.driveCurveCache = new Map()
        this.listeners = new Set()
        this.instanceId = `bus_${Math.random().toString(36).slice(2, 10)}`
        this.channel = null
        this.remoteFrames = new Map()
        this.meterBroadcastTimer = null
        this.lastBroadcastHadSignal = false

        this.installGlobalTap()
        this.setupBroadcastChannel()
    }

    destroy() {
        if (this.meterBroadcastTimer) {
            clearInterval(this.meterBroadcastTimer)
            this.meterBroadcastTimer = null
        }
        if (this.channel) {
            try {
                this.channel.close()
            } catch (_e) {
                // Ignore closed channel
            }
            this.channel = null
        }
        this.listeners.clear()
        this.remoteFrames.clear()
    }

    setupBroadcastChannel() {
        if (typeof BroadcastChannel === "undefined") return
        try {
            this.channel = new BroadcastChannel("jyki-master-audio-sync")
            this.channel.onmessage = (event) => {
                const msg = event?.data
                if (!msg || msg.sender === this.instanceId) return
                this.handleBroadcastMessage(msg)
            }
        } catch (_e) {
            this.channel = null
        }
    }

    handleBroadcastMessage(msg) {
        if (msg.type === "sync-state") {
            const wasSynced = this.isSyncedToProjectMasterOut()
            if (typeof msg.syncEnabled === "boolean") {
                this.syncEnabled = msg.syncEnabled
            }
            if (typeof msg.mainDspSynced === "boolean") {
                this.mainDspSynced = msg.mainDspSynced
            }
            if (msg.sourcesEnabled && typeof msg.sourcesEnabled === "object") {
                VALID_SOURCES.forEach((src) => {
                    if (typeof msg.sourcesEnabled[src] === "boolean") {
                        this.sourcesEnabled[src] = msg.sourcesEnabled[src]
                    }
                })
            }
            if (wasSynced && !this.isSyncedToProjectMasterOut()) {
                this.snapshotProjectToLocal()
            }
            this.syncActiveMasterGainCache()
            this.applyBusGains()
            this.applyMainDspParams()
            this.notifyListeners({ type: "sync-state", ...this.getState(), remote: true })
            return
        }

        if (msg.type === "meter-frame") {
            if (!this.syncEnabled && msg.source && !this.sourcesEnabled[msg.source]) return
            if (msg.left && msg.right) {
                this.remoteFrames.set(msg.sender, {
                    left: msg.left,
                    right: msg.right,
                    sampleRate: msg.sampleRate || 48000,
                    source: msg.source || "studio",
                    receivedAt: performance.now()
                })
            }
            return
        }

        if (msg.type === "master-dsp") {
            this.applyProjectMasterOutState(
                { master_volume_db: msg.masterGainDb, master_dsp: msg.dsp },
                { source: "remote", broadcast: false, notify: true }
            )
            return
        }

        if (!this.syncEnabled) return

        if (msg.type === "master-clock" || msg.type === "master-volume" || msg.type === "master-transport") {
            if (typeof msg.masterGainDb === "number") {
                this.applyProjectMasterOutState(
                    { master_volume_db: msg.masterGainDb },
                    { source: "remote", broadcast: false, notify: false }
                )
            }
            this.notifyListeners({ ...msg, remote: true })
        }
    }

    postBroadcast(payload) {
        if (!this.channel) return
        try {
            this.channel.postMessage({ ...payload, sender: this.instanceId })
        } catch (_e) {
            // Ignore closed channel
        }
    }

    subscribe(listener) {
        if (typeof listener !== "function") return () => {}
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    notifyListeners(event) {
        this.listeners.forEach((fn) => {
            try {
                fn(event)
            } catch (_e) {
                // Keep listeners isolated
            }
        })
    }

    isSyncedToProjectMasterOut() {
        return isSyncedWithProjectMasterOut({
            masterAudioSync: this.syncEnabled,
            mainDspSynced: this.mainDspSynced
        })
    }

    getActiveMasterOutState() {
        const active = this.isSyncedToProjectMasterOut() ? this.projectMasterState : this.localMasterState
        return {
            masterGainDb: active.masterGainDb,
            dsp: { ...active.dsp }
        }
    }

    snapshotProjectToLocal() {
        this.localMasterState = {
            masterGainDb: this.projectMasterState.masterGainDb,
            dsp: { ...this.projectMasterState.dsp }
        }
    }

    syncActiveMasterGainCache() {
        const active = this.isSyncedToProjectMasterOut() ? this.projectMasterState : this.localMasterState
        this.masterGainDb = active.masterGainDb
    }

    getState() {
        const active = this.getActiveMasterOutState()
        return {
            syncEnabled: this.syncEnabled,
            mainDspSynced: this.mainDspSynced,
            projectMasterSynced: this.isSyncedToProjectMasterOut(),
            sourcesEnabled: { ...this.sourcesEnabled },
            masterGainDb: active.masterGainDb,
            dsp: { ...active.dsp },
            projectMasterState: {
                masterGainDb: this.projectMasterState.masterGainDb,
                dsp: { ...this.projectMasterState.dsp }
            },
            localMasterState: {
                masterGainDb: this.localMasterState.masterGainDb,
                dsp: { ...this.localMasterState.dsp }
            }
        }
    }

    setSyncEnabled(enabled, { broadcast = true, notify = true } = {}) {
        const wasSynced = this.isSyncedToProjectMasterOut()
        const next = Boolean(enabled)
        this.syncEnabled = next
        if (next) {
            // Re-syncing links all three master outputs back together with the project master out
            VALID_SOURCES.forEach((src) => {
                this.sourcesEnabled[src] = true
            })
        } else if (wasSynced) {
            this.snapshotProjectToLocal()
        }
        this.syncActiveMasterGainCache()
        this.applyBusGains()
        this.applyMainDspParams()
        if (broadcast) {
            this.postBroadcast({
                type: "sync-state",
                syncEnabled: this.syncEnabled,
                mainDspSynced: this.mainDspSynced,
                sourcesEnabled: { ...this.sourcesEnabled }
            })
        }
        if (notify) {
            this.notifyListeners({ type: "sync-state", ...this.getState(), remote: false })
        }
    }

    setMainDspSynced(enabled, { broadcast = true, notify = true } = {}) {
        const wasSynced = this.isSyncedToProjectMasterOut()
        const next = Boolean(enabled)
        this.mainDspSynced = next
        if (next && !this.syncEnabled) {
            // Syncing to the Project Main DSP & Master Out channel re-engages Project Master Sync
            this.syncEnabled = true
            VALID_SOURCES.forEach((src) => {
                this.sourcesEnabled[src] = true
            })
        } else if (wasSynced && !next) {
            this.snapshotProjectToLocal()
        }
        this.syncActiveMasterGainCache()
        this.applyBusGains()
        this.applyMainDspParams()
        if (broadcast) {
            this.postBroadcast({
                type: "sync-state",
                syncEnabled: this.syncEnabled,
                mainDspSynced: this.mainDspSynced,
                sourcesEnabled: { ...this.sourcesEnabled }
            })
        }
        if (notify) {
            this.notifyListeners({ type: "sync-state", ...this.getState(), remote: false })
        }
    }

    isSourceEnabled(sourceName) {
        if (!VALID_SOURCES.includes(sourceName)) return false
        return this.syncEnabled ? true : Boolean(this.sourcesEnabled[sourceName])
    }

    setSourceEnabled(sourceName, enabled, { broadcast = true, notify = true } = {}) {
        if (!VALID_SOURCES.includes(sourceName)) return
        const wasSynced = this.isSyncedToProjectMasterOut()
        const next = Boolean(enabled)
        this.sourcesEnabled[sourceName] = next
        if (!next && this.syncEnabled) {
            // Turning off an individual master output automatically switches to split/de-synced mode
            this.syncEnabled = false
            if (wasSynced) this.snapshotProjectToLocal()
        }
        this.syncActiveMasterGainCache()
        this.applyBusGains()
        this.applyMainDspParams()
        if (broadcast) {
            this.postBroadcast({
                type: "sync-state",
                syncEnabled: this.syncEnabled,
                mainDspSynced: this.mainDspSynced,
                sourcesEnabled: { ...this.sourcesEnabled }
            })
        }
        if (notify) {
            this.notifyListeners({ type: "sync-state", ...this.getState(), remote: false })
        }
    }

    applyProjectMasterOutState(patch, { source = "remote", broadcast = false, notify = true } = {}) {
        if (!patch || typeof patch !== "object") return this.getActiveMasterOutState()

        const incomingVol = patch.master_volume_db ?? patch.masterGainDb
        if (incomingVol !== undefined && incomingVol !== null && Number.isFinite(Number(incomingVol))) {
            this.projectMasterState.masterGainDb = clampMasterDb(incomingVol, this.projectMasterState.masterGainDb)
        }

        const incomingDsp = patch.master_dsp ?? patch.dsp
        if (incomingDsp && typeof incomingDsp === "object") {
            this.projectMasterState.dsp = sanitizeMainDspConfig(incomingDsp, this.projectMasterState.dsp)
        }

        const synced = this.isSyncedToProjectMasterOut()
        if (synced) {
            this.syncActiveMasterGainCache()
            this.applyBusGains()
            this.applyMainDspParams()
            if (broadcast) {
                this.postBroadcast({
                    type: "master-dsp",
                    origin: source,
                    masterGainDb: this.projectMasterState.masterGainDb,
                    dsp: { ...this.projectMasterState.dsp }
                })
            }
            if (notify) {
                this.notifyListeners({
                    type: "master-dsp-state",
                    origin: source,
                    synced: true,
                    ...this.getState(),
                    remote: source === "remote"
                })
            }
        } else if (notify) {
            this.notifyListeners({
                type: "project-master-buffered",
                origin: source,
                synced: false,
                ...this.getState(),
                remote: source === "remote"
            })
        }

        return this.getActiveMasterOutState()
    }

    setMasterGainDb(db, { origin = "workstation", broadcast = true, target = "auto" } = {}) {
        const clamped = clampMasterDb(db, this.masterGainDb)
        const writeProject = target === "project" || (target === "auto" && this.isSyncedToProjectMasterOut())
        if (writeProject) {
            this.projectMasterState.masterGainDb = clamped
        } else {
            this.localMasterState.masterGainDb = clamped
        }
        this.syncActiveMasterGainCache()
        this.applyBusGains()
        if (writeProject && this.isSyncedToProjectMasterOut() && broadcast) {
            this.postBroadcast({ type: "master-volume", origin, masterGainDb: clamped })
            this.notifyListeners({ type: "master-volume", origin, masterGainDb: clamped, remote: false })
        } else if (broadcast) {
            this.notifyListeners({ type: "master-volume", origin, masterGainDb: clamped, localOnly: !writeProject, remote: false })
        }
    }

    setMainDspParams(dspPatch, { origin = "workstation", broadcast = true, target = "auto" } = {}) {
        if (!dspPatch || typeof dspPatch !== "object") return this.getActiveMasterOutState().dsp
        const writeProject = target === "project" || (target === "auto" && this.isSyncedToProjectMasterOut())
        if (writeProject) {
            this.projectMasterState.dsp = sanitizeMainDspConfig(dspPatch, this.projectMasterState.dsp)
        } else {
            this.localMasterState.dsp = sanitizeMainDspConfig(dspPatch, this.localMasterState.dsp)
        }
        this.syncActiveMasterGainCache()
        this.applyBusGains()
        this.applyMainDspParams()
        const active = this.getActiveMasterOutState()
        if (writeProject && this.isSyncedToProjectMasterOut() && broadcast) {
            this.postBroadcast({
                type: "master-dsp",
                origin,
                masterGainDb: active.masterGainDb,
                dsp: { ...active.dsp }
            })
            this.notifyListeners({
                type: "master-dsp-state",
                origin,
                synced: true,
                ...this.getState(),
                remote: false
            })
        } else if (broadcast) {
            this.notifyListeners({
                type: "master-dsp-state",
                origin,
                synced: false,
                ...this.getState(),
                localOnly: true,
                remote: false
            })
        }
        return active.dsp
    }

    broadcastClock(bpm, { origin = "workstation" } = {}) {
        if (!this.syncEnabled) return
        const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 128))
        this.postBroadcast({ type: "master-clock", origin, bpm: safeBpm })
        this.notifyListeners({ type: "master-clock", origin, bpm: safeBpm, remote: false })
    }

    broadcastTransport(playing, { origin = "workstation" } = {}) {
        if (!this.syncEnabled) return
        this.postBroadcast({ type: "master-transport", origin, playing: Boolean(playing) })
        this.notifyListeners({ type: "master-transport", origin, playing: Boolean(playing), remote: false })
    }

    getSoftClipCurve(drive) {
        const key = Math.round((Number(drive) || 0) * 100)
        if (key <= 0) return null
        if (!this.driveCurveCache.has(key)) {
            this.driveCurveCache.set(key, buildSoftClipCurve(key / 100))
        }
        return this.driveCurveCache.get(key)
    }

    applyBusGains() {
        const active = this.isSyncedToProjectMasterOut() ? this.projectMasterState : this.localMasterState
        const muted = Boolean(active.dsp?.muted)
        const masterLinear = muted || active.masterGainDb <= -23.5
            ? 0.0
            : Math.pow(10, active.masterGainDb / 20)

        for (const [ ctx, tap ] of this.taps.entries()) {
            if (ctx.state === "closed") continue
            const now = ctx.currentTime || 0
            if (tap.masterOutGain) {
                tap.masterOutGain.gain.setTargetAtTime(masterLinear, now, 0.015)
            } else if (tap.masterInput) {
                tap.masterInput.gain.setTargetAtTime(masterLinear, now, 0.015)
            }
            if (tap.sourceGains) {
                VALID_SOURCES.forEach((src) => {
                    const node = tap.sourceGains[src]
                    if (!node) return
                    const targetGain = this.syncEnabled ? 1.0 : (this.sourcesEnabled[src] ? 1.0 : 0.0)
                    node.gain.setTargetAtTime(targetGain, now, 0.015)
                })
            }
        }
    }

    applyMainDspParams() {
        const active = this.isSyncedToProjectMasterOut() ? this.projectMasterState : this.localMasterState
        const dsp = active.dsp || DEFAULT_MAIN_DSP
        const enabled = Boolean(dsp.enabled)

        for (const [ ctx, tap ] of this.taps.entries()) {
            if (ctx.state === "closed") continue
            const now = ctx.currentTime || 0
            if (tap.hpfFilter) {
                tap.hpfFilter.frequency.setTargetAtTime(enabled ? Number(dsp.hpf_hz || 20.0) : 20.0, now, 0.015)
            }
            if (tap.lpfFilter) {
                tap.lpfFilter.frequency.setTargetAtTime(enabled ? Number(dsp.lpf_hz || 20000.0) : 20000.0, now, 0.015)
            }
            if (tap.driveShaper) {
                tap.driveShaper.curve = enabled ? this.getSoftClipCurve(dsp.drive) : null
            }
            if (tap.busCompressor) {
                tap.busCompressor.threshold.setTargetAtTime(enabled ? Number(dsp.comp_threshold_db ?? -12.0) : 0.0, now, 0.015)
                tap.busCompressor.ratio.setTargetAtTime(enabled ? Number(dsp.comp_ratio ?? 3.0) : 1.0, now, 0.015)
            }
            if (tap.limiterNode) {
                tap.limiterNode.threshold.setTargetAtTime(enabled ? Number(dsp.limiter_ceiling_db ?? -0.3) : 0.0, now, 0.015)
                tap.limiterNode.ratio.setTargetAtTime(enabled ? 20.0 : 1.0, now, 0.015)
            }
        }
    }

    // Automatically intercept any AudioNode.connect(ctx.destination) so ALL audio feeds the Master Meter!
    installGlobalTap() {
        if (window.__jykiAudioTapInstalled) return
        window.__jykiAudioTapInstalled = true

        const bus = this
        const origConnect = AudioNode.prototype.connect

        AudioNode.prototype.connect = function (destination, ...rest) {
            if (destination && destination instanceof AudioDestinationNode && !this.__jykiBypassTap) {
                const targetCtx = destination.context
                const tap = bus.getTapForContext(targetCtx)
                if (tap && this !== tap.masterInput) {
                    const sourceKey = this.__jykiBusSource && tap.sourceGains?.[this.__jykiBusSource]
                        ? this.__jykiBusSource
                        : "workstation"
                    const targetNode = tap.sourceGains?.[sourceKey] || tap.masterInput
                    if (this !== targetNode) {
                        return origConnect.call(this, targetNode, ...rest)
                    }
                }
            }
            return origConnect.call(this, destination, ...rest)
        }
    }

    ensureContext(existingCtx = null) {
        let targetCtx = existingCtx
        if (!targetCtx) {
            if (!this.ctx || this.ctx.state === "closed") {
                const AudioCtx = window.AudioContext || window.webkitAudioContext
                if (!AudioCtx) return null
                this.ctx = new AudioCtx({ latencyHint: "interactive", sampleRate: 48000 })
            }
            targetCtx = this.ctx
        } else if (!this.ctx || this.ctx.state === "closed") {
            this.ctx = targetCtx
        }

        const tap = this.getTapForContext(targetCtx)
        if (targetCtx === this.ctx && tap) {
            this.masterInput = tap.masterInput
            this.analyserL = tap.analyserL
            this.analyserR = tap.analyserR
        }

        if (targetCtx.state === "suspended") {
            targetCtx.resume().catch(() => {})
        }
        return targetCtx
    }

    getTapForContext(ctx) {
        if (!ctx || ctx.state === "closed") return null
        const existing = this.taps.get(ctx)
        if (existing) return existing

        const tap = this.setupGraph(ctx)
        this.taps.set(ctx, tap)
        this.ensureMeterBroadcastLoop()
        if (!this.ctx || this.ctx.state === "closed") {
            this.ctx = ctx
            this.masterInput = tap.masterInput
            this.analyserL = tap.analyserL
            this.analyserR = tap.analyserR
        }
        return tap
    }

    setupGraph(ctx) {
        const masterInput = ctx.createGain()
        masterInput.gain.value = 1.0
        masterInput.channelCount = 2
        masterInput.channelCountMode = "explicit"
        masterInput.channelInterpretation = "speakers"
        masterInput.__jykiBypassTap = true

        const sourceGains = {}
        VALID_SOURCES.forEach((src) => {
            const g = ctx.createGain()
            g.gain.value = this.syncEnabled ? 1.0 : (this.sourcesEnabled[src] ? 1.0 : 0.0)
            g.__jykiBypassTap = true
            g.connect(masterInput)
            sourceGains[src] = g
        })

        // Main DSP Chain: HPF -> LPF -> Soft-Clip Drive -> Bus Compressor -> Master Out Gain
        let chainTail = masterInput
        let hpfFilter = null
        let lpfFilter = null
        let driveShaper = null
        let busCompressor = null
        let limiterNode = null

        if (typeof ctx.createBiquadFilter === "function") {
            hpfFilter = ctx.createBiquadFilter()
            hpfFilter.type = "highpass"
            hpfFilter.Q.value = 0.707
            hpfFilter.__jykiBypassTap = true
            chainTail.connect(hpfFilter)
            chainTail = hpfFilter

            lpfFilter = ctx.createBiquadFilter()
            lpfFilter.type = "lowpass"
            lpfFilter.Q.value = 0.707
            lpfFilter.__jykiBypassTap = true
            chainTail.connect(lpfFilter)
            chainTail = lpfFilter
        }

        if (typeof ctx.createWaveShaper === "function") {
            driveShaper = ctx.createWaveShaper()
            driveShaper.oversample = "2x"
            driveShaper.__jykiBypassTap = true
            chainTail.connect(driveShaper)
            chainTail = driveShaper
        }

        if (typeof ctx.createDynamicsCompressor === "function") {
            busCompressor = ctx.createDynamicsCompressor()
            busCompressor.knee.value = 6
            busCompressor.attack.value = 0.005
            busCompressor.release.value = 0.12
            busCompressor.__jykiBypassTap = true
            chainTail.connect(busCompressor)
            chainTail = busCompressor

            limiterNode = ctx.createDynamicsCompressor()
            limiterNode.knee.value = 0
            limiterNode.attack.value = 0.001
            limiterNode.release.value = 0.05
            limiterNode.__jykiBypassTap = true
            chainTail.connect(limiterNode)
            chainTail = limiterNode
        }

        const masterOutGain = ctx.createGain()
        masterOutGain.gain.value = 1.0
        masterOutGain.channelCount = 2
        masterOutGain.channelCountMode = "explicit"
        masterOutGain.channelInterpretation = "speakers"
        masterOutGain.__jykiBypassTap = true
        chainTail.connect(masterOutGain)

        const splitter = ctx.createChannelSplitter(2)
        const analyserL = ctx.createAnalyser()
        const analyserR = ctx.createAnalyser()
        analyserL.fftSize = 2048
        analyserR.fftSize = 2048
        analyserL.smoothingTimeConstant = 0.0
        analyserR.smoothingTimeConstant = 0.0

        // Connect masterOutGain -> Analyser L/R AND -> Speakers (bypass tap to avoid recursion!)
        masterOutGain.connect(splitter)
        splitter.connect(analyserL, 0)
        splitter.connect(analyserR, 1)
        masterOutGain.connect(ctx.destination)

        const tap = {
            masterInput,
            hpfFilter,
            lpfFilter,
            driveShaper,
            busCompressor,
            limiterNode,
            masterOutGain,
            sourceGains,
            analyserL,
            analyserR,
            bufL: new Float32Array(2048),
            bufR: new Float32Array(2048)
        }

        // Apply active Main DSP & Master Out gain parameters immediately
        const active = this.isSyncedToProjectMasterOut() ? this.projectMasterState : this.localMasterState
        const dsp = active.dsp || DEFAULT_MAIN_DSP
        const enabled = Boolean(dsp.enabled)
        const now = ctx.currentTime || 0
        if (hpfFilter) hpfFilter.frequency.setValueAtTime(enabled ? Number(dsp.hpf_hz || 20.0) : 20.0, now)
        if (lpfFilter) lpfFilter.frequency.setValueAtTime(enabled ? Number(dsp.lpf_hz || 20000.0) : 20000.0, now)
        if (driveShaper) driveShaper.curve = enabled ? this.getSoftClipCurve(dsp.drive) : null
        if (busCompressor) {
            busCompressor.threshold.setValueAtTime(enabled ? Number(dsp.comp_threshold_db ?? -12.0) : 0.0, now)
            busCompressor.ratio.setValueAtTime(enabled ? Number(dsp.comp_ratio ?? 3.0) : 1.0, now)
        }
        if (limiterNode) {
            limiterNode.threshold.setValueAtTime(enabled ? Number(dsp.limiter_ceiling_db ?? -0.3) : 0.0, now)
            limiterNode.ratio.setValueAtTime(enabled ? 20.0 : 1.0, now)
        }
        const muted = Boolean(dsp.muted)
        const masterLinear = muted || active.masterGainDb <= -23.5 ? 0.0 : Math.pow(10, active.masterGainDb / 20)
        masterOutGain.gain.setValueAtTime(masterLinear, now)

        return tap
    }

    connectNode(node, sourceName = "workstation") {
        if (!node || !node.context) return
        const resolvedSource = VALID_SOURCES.includes(sourceName) ? sourceName : "workstation"
        node.__jykiBusSource = resolvedSource
        const ctx = this.ensureContext(node.context)
        const tap = this.getTapForContext(ctx)
        const targetNode = tap?.sourceGains?.[resolvedSource] || tap?.masterInput
        if (targetNode && node.context === ctx) {
            node.connect(targetNode)
        } else if (node.context.destination) {
            node.connect(node.context.destination)
        }
    }

    ensureMeterBroadcastLoop() {
        if (this.meterBroadcastTimer || !this.channel) return
        this.meterBroadcastTimer = setInterval(() => {
            if (this.taps.size === 0) return
            const local = this.readLocalStereoSamples()
            if (!local) {
                if (this.lastBroadcastHadSignal) {
                    this.lastBroadcastHadSignal = false
                    this.postBroadcast({
                        type: "meter-frame",
                        sampleRate: 48000,
                        left: new Float32Array(512),
                        right: new Float32Array(512)
                    })
                }
                return
            }

            let peak = 0
            const step = 4 // 2048 / 4 = 512 samples
            const outL = new Float32Array(512)
            const outR = new Float32Array(512)
            for (let i = 0, j = 0; i < 512; i++, j += step) {
                const l = local.left[j] || 0
                const r = local.right[j] || 0
                outL[i] = l
                outR[i] = r
                const a = Math.max(Math.abs(l), Math.abs(r))
                if (a > peak) peak = a
            }

            const hasSignal = peak > 0.0005
            if (!hasSignal && !this.lastBroadcastHadSignal) return
            this.lastBroadcastHadSignal = hasSignal

            this.postBroadcast({
                type: "meter-frame",
                sampleRate: local.sampleRate,
                left: outL,
                right: outR
            })
        }, 33)
        if (typeof this.meterBroadcastTimer.unref === "function") {
            this.meterBroadcastTimer.unref()
        }
    }

    readLocalStereoSamples() {
        const active = []
        for (const [ ctx, tap ] of this.taps.entries()) {
            if (ctx.state === "closed") {
                this.taps.delete(ctx)
                continue
            }
            if (ctx.state === "running") {
                active.push({ ctx, tap })
            }
        }

        if (active.length === 0) return null

        if (active.length === 1) {
            const { ctx, tap } = active[0]
            tap.analyserL.getFloatTimeDomainData(this.floatBufL)
            tap.analyserR.getFloatTimeDomainData(this.floatBufR)
            return {
                left: this.floatBufL,
                right: this.floatBufR,
                sampleRate: ctx.sampleRate || 48000
            }
        }

        this.floatBufL.fill(0)
        this.floatBufR.fill(0)
        let sampleRate = 48000
        for (let t = 0; t < active.length; t++) {
            const { ctx, tap } = active[t]
            sampleRate = ctx.sampleRate || sampleRate
            tap.analyserL.getFloatTimeDomainData(tap.bufL)
            tap.analyserR.getFloatTimeDomainData(tap.bufR)
            for (let i = 0; i < 2048; i++) {
                this.floatBufL[i] += tap.bufL[i]
                this.floatBufR[i] += tap.bufR[i]
            }
        }
        return {
            left: this.floatBufL,
            right: this.floatBufR,
            sampleRate
        }
    }

    readStereoSamples() {
        const local = this.readLocalStereoSamples()
        const now = performance.now()
        let hasRemote = false

        for (const [ sender, frame ] of this.remoteFrames.entries()) {
            if (now - frame.receivedAt > 250) {
                this.remoteFrames.delete(sender)
                continue
            }
            if (!this.syncEnabled && frame.source && !this.sourcesEnabled[frame.source]) continue

            if (!local && !hasRemote) {
                this.floatBufL.fill(0)
                this.floatBufR.fill(0)
            }
            hasRemote = true
            const srcLen = frame.left.length
            if (srcLen > 0) {
                for (let i = 0; i < 2048; i++) {
                    const idx = i % srcLen
                    this.floatBufL[i] += frame.left[idx]
                    this.floatBufR[i] += frame.right[idx]
                }
            }
        }

        if (local) return local
        if (hasRemote) {
            const firstRemote = this.remoteFrames.values().next().value
            return {
                left: this.floatBufL,
                right: this.floatBufR,
                sampleRate: firstRemote?.sampleRate || 48000
            }
        }
        return null
    }

    readFftBands(bandCount = 128) {
        if (!this.fftBands || this.fftBands.length !== bandCount) {
            this.fftBands = new Float32Array(bandCount)
        }
        this.fftBands.fill(0)

        let activeCtx = null
        let activeTap = null
        for (const [ ctx, tap ] of this.taps.entries()) {
            if (ctx.state === "closed") {
                this.taps.delete(ctx)
                continue
            }
            if (ctx.state === "running") {
                activeCtx = ctx
                activeTap = tap
                break
            }
        }
        if (!activeTap) return this.fftBands

        const binCount = activeTap.analyserL.frequencyBinCount
        if (this.freqBufL.length !== binCount) {
            this.freqBufL = new Float32Array(binCount)
            this.freqBufR = new Float32Array(binCount)
        }
        activeTap.analyserL.getFloatFrequencyData(this.freqBufL)
        activeTap.analyserR.getFloatFrequencyData(this.freqBufR)

        const sampleRate = activeCtx.sampleRate || 48000
        const nyquist = sampleRate * 0.5
        const minHz = 20
        const maxHz = Math.min(20000, sampleRate * 0.45)
        const logRatio = Math.log(maxHz / minHz)

        for (let i = 0; i < bandCount; i++) {
            const f0 = minHz * Math.exp((i / bandCount) * logRatio)
            const f1 = minHz * Math.exp(((i + 1) / bandCount) * logRatio)
            const b0 = Math.max(0, Math.min(binCount - 1, Math.floor((f0 / nyquist) * binCount)))
            const b1 = Math.max(b0, Math.min(binCount - 1, Math.ceil((f1 / nyquist) * binCount)))
            let maxDb = -100
            for (let b = b0; b <= b1; b++) {
                const db = Math.max(this.freqBufL[b], this.freqBufR[b])
                if (db > maxDb) maxDb = db
            }
            // Map -72 dB..0 dB to 0..1
            this.fftBands[i] = Math.max(0, Math.min(1, (maxDb + 72) / 72))
        }
        return this.fftBands
    }
}

export function getJykiMasterBus() {
    if (!window.JykiMasterBus) {
        window.JykiMasterBus = new JykiMasterAudioBus()
    }
    return window.JykiMasterBus
}