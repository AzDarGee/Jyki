// app/javascript/lib/master_audio_bus.js
// Unified Stereo Master Bus feeding the Rust + C99 Master Meter & Oscilloscope!

class JykiMasterAudioBus {
    constructor() {
        this.ctx = null
        this.masterInput = null
        this.analyserL = null
        this.analyserR = null
        this.floatBufL = new Float32Array(2048)
        this.floatBufR = new Float32Array(2048)
        this.activeSources = 0
    }

    ensureContext(existingCtx = null) {
        if (!this.ctx) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext
            this.ctx = existingCtx || new AudioCtx({ latencyHint: "interactive", sampleRate: 48000 })
            this.setupGraph(this.ctx)
        } else if (existingCtx && existingCtx !== this.ctx) {
            // Adopt existing AudioContext if a controller already created one first
            this.ctx = existingCtx
            this.setupGraph(this.ctx)
        }

        if (this.ctx.state === "suspended") {
            this.ctx.resume().catch(() => {})
        }
        return this.ctx
    }

    setupGraph(ctx) {
        this.masterInput = ctx.createGain()
        this.masterInput.gain.value = 1.0

        const splitter = ctx.createChannelSplitter(2)
        this.analyserL = ctx.createAnalyser()
        this.analyserR = ctx.createAnalyser()
        this.analyserL.fftSize = 2048
        this.analyserR.fftSize = 2048
        this.analyserL.smoothingTimeConstant = 0.0
        this.analyserR.smoothingTimeConstant = 0.0

        this.masterInput.connect(splitter)
        splitter.connect(this.analyserL, 0)
        splitter.connect(this.analyserR, 1)
        this.masterInput.connect(ctx.destination)
    }

    // Call this from ANY synth/deck/track node instead of `.connect(audioCtx.destination)`!
    connectNode(node) {
        const ctx = this.ensureContext(node.context)
        if (node.context === ctx && this.masterInput) {
            node.connect(this.masterInput)
            this.activeSources++
        } else {
            node.connect(node.context.destination)
        }
    }

    // Pulls raw 48kHz L/R time-domain float buffers for the Rust+C WASM analyzer
    readStereoSamples() {
        if (!this.analyserL || !this.analyserR || this.ctx?.state !== "running") {
            return null
        }
        this.analyserL.getFloatTimeDomainData(this.floatBufL)
        this.analyserR.getFloatTimeDomainData(this.floatBufR)
        return {
            left: this.floatBufL,
            right: this.floatBufR,
            sampleRate: this.ctx.sampleRate || 48000
        }
    }
}

export function getJykiMasterBus() {
    if (!window.JykiMasterBus) {
        window.JykiMasterBus = new JykiMasterAudioBus()
    }
    return window.JykiMasterBus
}