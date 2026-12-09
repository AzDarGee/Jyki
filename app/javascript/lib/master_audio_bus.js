// app/javascript/lib/master_audio_bus.js
// Unified Stereo Master Bus — Manages Workstation DAW, DJ Deck Master Out, and Studio Master Out
// with live Sync / De-Sync routing and cross-tab BroadcastChannel synchronization.

const VALID_SOURCES = [ "workstation", "dj", "studio" ]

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
        this.sourcesEnabled = { workstation: true, dj: true, studio: true }
        this.masterGainDb = 0.0
        this.listeners = new Set()
        this.instanceId = `bus_${Math.random().toString(36).slice(2, 10)}`
        this.channel = null
        this.remoteFrames = new Map()
        this.meterBroadcastTimer = null
        this.lastBroadcastHadSignal = false

        this.installGlobalTap()
        this.setupBroadcastChannel()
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
            if (typeof msg.syncEnabled === "boolean") {
                this.syncEnabled = msg.syncEnabled
            }
            if (msg.sourcesEnabled && typeof msg.sourcesEnabled === "object") {
                VALID_SOURCES.forEach((src) => {
                    if (typeof msg.sourcesEnabled[src] === "boolean") {
                        this.sourcesEnabled[src] = msg.sourcesEnabled[src]
                    }
                })
            }
            this.applyBusGains()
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

        if (!this.syncEnabled) return

        if (msg.type === "master-clock" || msg.type === "master-volume" || msg.type === "master-transport") {
            if (typeof msg.masterGainDb === "number") {
                this.masterGainDb = msg.masterGainDb
                this.applyBusGains()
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

    getState() {
        return {
            syncEnabled: this.syncEnabled,
            sourcesEnabled: { ...this.sourcesEnabled },
            masterGainDb: this.masterGainDb
        }
    }

    setSyncEnabled(enabled, { broadcast = true, notify = true } = {}) {
        const next = Boolean(enabled)
        this.syncEnabled = next
        if (next) {
            // Re-syncing links all three master outputs back together
            VALID_SOURCES.forEach((src) => {
                this.sourcesEnabled[src] = true
            })
        }
        this.applyBusGains()
        if (broadcast) {
            this.postBroadcast({
                type: "sync-state",
                syncEnabled: this.syncEnabled,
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
        const next = Boolean(enabled)
        this.sourcesEnabled[sourceName] = next
        if (!next && this.syncEnabled) {
            // Turning off an individual master output automatically switches to split/de-synced mode
            this.syncEnabled = false
        }
        this.applyBusGains()
        if (broadcast) {
            this.postBroadcast({
                type: "sync-state",
                syncEnabled: this.syncEnabled,
                sourcesEnabled: { ...this.sourcesEnabled }
            })
        }
        if (notify) {
            this.notifyListeners({ type: "sync-state", ...this.getState(), remote: false })
        }
    }

    setMasterGainDb(db, { origin = "workstation", broadcast = true } = {}) {
        const clamped = Math.max(-24, Math.min(6, Number(db) || 0))
        this.masterGainDb = clamped
        this.applyBusGains()
        if (this.syncEnabled && broadcast) {
            this.postBroadcast({ type: "master-volume", origin, masterGainDb: clamped })
            this.notifyListeners({ type: "master-volume", origin, masterGainDb: clamped, remote: false })
        }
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

    applyBusGains() {
        const masterLinear = this.masterGainDb <= -23.5 ? 0.0 : Math.pow(10, this.masterGainDb / 20)
        for (const [ ctx, tap ] of this.taps.entries()) {
            if (ctx.state === "closed") continue
            const now = ctx.currentTime
            if (tap.masterInput) {
                tap.masterInput.gain.setTargetAtTime(this.syncEnabled ? masterLinear : 1.0, now, 0.015)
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

        const sourceGains = {}
        VALID_SOURCES.forEach((src) => {
            const g = ctx.createGain()
            g.gain.value = this.syncEnabled ? 1.0 : (this.sourcesEnabled[src] ? 1.0 : 0.0)
            g.__jykiBypassTap = true
            g.connect(masterInput)
            sourceGains[src] = g
        })

        const splitter = ctx.createChannelSplitter(2)
        const analyserL = ctx.createAnalyser()
        const analyserR = ctx.createAnalyser()
        analyserL.fftSize = 2048
        analyserR.fftSize = 2048
        analyserL.smoothingTimeConstant = 0.0
        analyserR.smoothingTimeConstant = 0.0

        // Connect masterInput -> Analyser L/R AND -> Speakers (bypass tap to avoid recursion!)
        masterInput.__jykiBypassTap = true
        masterInput.connect(splitter)
        splitter.connect(analyserL, 0)
        splitter.connect(analyserR, 1)
        masterInput.connect(ctx.destination)

        return {
            masterInput,
            sourceGains,
            analyserL,
            analyserR,
            bufL: new Float32Array(2048),
            bufR: new Float32Array(2048)
        }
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