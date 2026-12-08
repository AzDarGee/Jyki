// app/javascript/lib/master_audio_bus.js
// Unified Stereo Master Bus — Automatically taps ANY WebAudio output going to speakers!

class JykiMasterAudioBus {
    constructor() {
        this.ctx = null
        this.masterInput = null
        this.analyserL = null
        this.analyserR = null
        this.taps = new Map()
        this.floatBufL = new Float32Array(2048)
        this.floatBufR = new Float32Array(2048)
        this.installGlobalTap()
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
                    return origConnect.call(this, tap.masterInput, ...rest)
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
            analyserL,
            analyserR,
            bufL: new Float32Array(2048),
            bufR: new Float32Array(2048)
        }
    }

    connectNode(node) {
        if (!node || !node.context) return
        const ctx = this.ensureContext(node.context)
        const tap = this.getTapForContext(ctx)
        if (tap && node.context === ctx) {
            node.connect(tap.masterInput)
        } else if (node.context.destination) {
            node.connect(node.context.destination)
        }
    }

    readStereoSamples() {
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
}

export function getJykiMasterBus() {
    if (!window.JykiMasterBus) {
        window.JykiMasterBus = new JykiMasterAudioBus()
    }
    return window.JykiMasterBus
}