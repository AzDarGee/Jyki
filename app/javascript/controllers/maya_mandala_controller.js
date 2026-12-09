// app/javascript/controllers/maya_mandala_controller.js
import { Controller } from "@hotwired/stimulus"
import { getJykiMasterBus } from "lib/master_audio_bus"

// ============================================================================
// 48kHz ESOTERIC AUDIO WORKLET:
// Tibetan Singing Bowls (1.0, 2.756, 5.404) + Tuvan Throat Formants + Gamelan Ombak + Temple Space!
// ============================================================================
const MAYA_MANDALA_WORKLET_SOURCE = `
class MayaMandalaProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.droneActive = true;
    this.stopped     = false;
    this.rootHz      = 136.1; // Cosmic OM (C#3)
    this.formant     = 0.38;  // 0..1 sweeps throat vowels U -> O -> A -> E -> I
    this.ombakHz     = 2.4;   // Binaural Gamelan beat rate (Hz)
    this.bowlShimmer = 0.62;  // Tibetan metallic inharmonic partial strength
    this.spaceDecay  = 0.72;  // Stereo temple feedback delay
    this.masterGain  = 0.85;
    this.breathAir   = 0.35;  // Ney flute / Didgeridoo filtered breath noise
    this.pitchRatio  = 1.0;

    this.sHz      = 136.1;
    this.sFormant = 0.38;
    this.sOmbak   = 2.4;
    this.sBowl    = 0.62;
    this.sSpace   = 0.72;
    this.sGain    = 0.85;
    this.sBreath  = 0.35;

    // Independent Stereo Phases for Gamelan Binaural Ombak & Tibetan Bowl Partials
    this.pL1 = 0; this.pR1 = 0;
    this.pL2 = 0; this.pR2 = 0; // 2.756x singing bowl partial
    this.pL3 = 0; this.pR3 = 0; // 5.404x upper bell shimmer
    this.pSub = 0;
    this.strikeEnv = 0.0;

    // Dual State-Variable Bandpass Filters (Throat-Singing Vocal Formants F1 & F2)
    this.f1LowL = 0; this.f1BandL = 0; this.f1LowR = 0; this.f1BandR = 0;
    this.f2LowL = 0; this.f2BandL = 0; this.f2LowR = 0; this.f2BandR = 0;

    // Stereo Ping-Pong Temple Cavern Delay (~340ms L / ~490ms R)
    this.delayLen = 32768;
    this.delL = new Float32Array(this.delayLen);
    this.delR = new Float32Array(this.delayLen);
    this.delIdx = 0;

    // Fast LCG PRNG for organic Ney breath noise
    this.rng = 1234567;

    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "param") {
        if (m.key === "root_hz")      this.rootHz      = m.value;
        if (m.key === "formant")      this.formant     = m.value;
        if (m.key === "ombak_hz")     this.ombakHz     = m.value;
        if (m.key === "bowl_shimmer") this.bowlShimmer = m.value;
        if (m.key === "space_decay")  this.spaceDecay  = m.value;
        if (m.key === "master_gain")  this.masterGain  = m.value;
        if (m.key === "breath_air")   this.breathAir   = m.value;
      } else if (m.type === "strike") {
        this.stopped    = false;
        this.strikeEnv  = Math.min(1.0, Math.max(0.2, m.velocity || 0.95));
        this.pitchRatio = Math.min(16.0, Math.max(0.0625, m.pitchRatio || 1.0));
      } else if (m.type === "drone") {
        this.stopped     = false;
        this.droneActive = Boolean(m.active);
      } else if (m.type === "stop") {
        this.stopped     = true;
        this.droneActive = false;
        this.strikeEnv   = 0.0;
        this.delL.fill(0);
        this.delR.fill(0);
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : null;
    const frames = outL.length;

    if (this.stopped) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const TWO_PI = 6.283185307179586;
    const invSr  = 1.0 / sampleRate;
    const targetHz = this.rootHz * this.pitchRatio;

    for (let i = 0; i < frames; i++) {
      this.sHz      += (targetHz         - this.sHz)      * 0.0018;
      this.sFormant += (this.formant     - this.sFormant) * 0.002;
      this.sOmbak   += (this.ombakHz     - this.sOmbak)   * 0.002;
      this.sBowl    += (this.bowlShimmer - this.sBowl)    * 0.002;
      this.sSpace   += (this.spaceDecay  - this.sSpace)   * 0.002;
      this.sGain    += (this.masterGain  - this.sGain)    * 0.002;
      this.sBreath  += (this.breathAir   - this.sBreath)  * 0.002;

      // Long hypnotic singing-bowl decay
      this.strikeEnv *= 0.99991;
      const env = (this.droneActive ? 0.42 : 0.0) + this.strikeEnv * 0.95;

      // 1. Gamelan Paired Binaural Detune (L = f - ombak/2, R = f + ombak/2)
      const fL = Math.max(25.0, this.sHz - this.sOmbak * 0.5);
      const fR = Math.max(25.0, this.sHz + this.sOmbak * 0.5);

      this.pSub += TWO_PI * (this.sHz * 0.5) * invSr;
      this.pL1  += TWO_PI * fL * invSr;
      this.pR1  += TWO_PI * fR * invSr;
      // Tibetan Singing Bowl metallic inharmonic partials (2.756x & 5.404x!)
      this.pL2  += TWO_PI * (fL * 2.756) * invSr;
      this.pR2  += TWO_PI * (fR * 2.761) * invSr;
      this.pL3  += TWO_PI * (fL * 5.404) * invSr;
      this.pR3  += TWO_PI * (fR * 5.412) * invSr;

      if (this.pSub > TWO_PI) this.pSub -= TWO_PI;
      if (this.pL1  > TWO_PI) this.pL1  -= TWO_PI;
      if (this.pR1  > TWO_PI) this.pR1  -= TWO_PI;
      if (this.pL2  > TWO_PI) this.pL2  -= TWO_PI;
      if (this.pR2  > TWO_PI) this.pR2  -= TWO_PI;
      if (this.pL3  > TWO_PI) this.pL3  -= TWO_PI;
      if (this.pR3  > TWO_PI) this.pR3  -= TWO_PI;

      // Didgeridoo / Kargyraa rich harmonic pulse + Ney flute breath noise
      this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
      const white = ((this.rng / 4294967296.0) * 2.0 - 1.0) * this.sBreath * 0.35;

      const subWave = Math.sin(this.pSub) * 0.45;
      const rawSawL = (Math.sin(this.pL1) + 0.5 * Math.sin(this.pL1 * 2.0) + 0.33 * Math.sin(this.pL1 * 3.0) + 0.25 * Math.sin(this.pL1 * 4.0)) + white;
      const rawSawR = (Math.sin(this.pR1) + 0.5 * Math.sin(this.pR1 * 2.0) + 0.33 * Math.sin(this.pR1 * 3.0) + 0.25 * Math.sin(this.pR1 * 4.0)) + white;

      // 2. Throat-Singing Dual Vowel Formant Resonators (F1: 280..820Hz, F2: 750..2400Hz)
      const f1Hz = 280.0 + this.sFormant * 540.0;
      const f2Hz = 750.0 + Math.pow(this.sFormant, 1.3) * 1650.0;
      const f1g  = Math.min(0.65, 2.0 * Math.sin(Math.PI * f1Hz * invSr));
      const f2g  = Math.min(0.65, 2.0 * Math.sin(Math.PI * f2Hz * invSr));
      const q    = 0.14; // High vocal-tract resonance for clear overtone singing whistle!

      this.f1LowL += f1g * this.f1BandL;
      const hp1L   = rawSawL - this.f1LowL - q * this.f1BandL;
      this.f1BandL += f1g * hp1L;

      this.f1LowR += f1g * this.f1BandR;
      const hp1R   = rawSawR - this.f1LowR - q * this.f1BandR;
      this.f1BandR += f1g * hp1R;

      this.f2LowL += f2g * this.f2BandL;
      const hp2L   = rawSawL - this.f2LowL - (q * 0.85) * this.f2BandL;
      this.f2BandL += f2g * hp2L;

      this.f2LowR += f2g * this.f2BandR;
      const hp2R   = rawSawR - this.f2LowR - (q * 0.85) * this.f2BandR;
      this.f2BandR += f2g * hp2R;

      // 3. Tibetan Singing Bowl Metallic Shimmer Layer
      const bowlL = this.sBowl * (0.45 * Math.sin(this.pL2) + 0.22 * Math.sin(this.pL3)) * (0.4 + this.strikeEnv);
      const bowlR = this.sBowl * (0.45 * Math.sin(this.pR2) + 0.22 * Math.sin(this.pR3)) * (0.4 + this.strikeEnv);

      const dryL = (subWave + Math.sin(this.pL1) * 0.35 + this.f1BandL * 0.40 + this.f2BandL * 0.48 + bowlL) * env;
      const dryR = (subWave + Math.sin(this.pR1) * 0.35 + this.f1BandR * 0.40 + this.f2BandR * 0.48 + bowlR) * env;

      // 4. Stereo Ping-Pong Temple Cavern Space Delay
      const tapL = (this.delIdx - 16320 + this.delayLen) & (this.delayLen - 1); // ~340ms
      const tapR = (this.delIdx - 23520 + this.delayLen) & (this.delayLen - 1); // ~490ms
      const echoL = this.delL[tapL];
      const echoR = this.delR[tapR];

      const fb = this.sSpace * 0.68;
      this.delL[this.delIdx] = dryL + echoR * fb;
      this.delR[this.delIdx] = dryR + echoL * fb;
      this.delIdx = (this.delIdx + 1) & (this.delayLen - 1);

      const wet = this.sSpace * 0.55;
      const mixL = dryL + echoL * wet;
      const mixR = dryR + echoR * wet;

      // Soft Himalayan tape limiter
      outL[i] = (mixL / (1.0 + 0.45 * Math.abs(mixL))) * 0.32 * this.sGain;
      if (outR) outR[i] = (mixR / (1.0 + 0.45 * Math.abs(mixR))) * 0.32 * this.sGain;
    }
    return true;
  }
}
registerProcessor("maya-mandala-processor", MayaMandalaProcessor);
`;

// 6 Exotic Cultural Scales (Ratios relative to Root Hz, e.g. 136.1 Hz Cosmic OM!)
const EXOTIC_SCALES = {
    hijaz: {
        name: "🏜️ Arabic Maqam Hijaz (Hypnotic Desert)",
        ratios: [1.0, 16/15, 5/4, 4/3, 3/2, 8/5, 15/8, 2.0],
        labels: ["I", "bII", "III", "IV", "V", "bVI", "VII", "I'"]
    },
    pelog: {
        name: "🏯 Javanese Gamelan Pelog (Sacred Bronze)",
        ratios: [1.0, 1.072, 1.214, 1.498, 1.605, 1.870, 2.0],
        labels: ["1-Ji", "2-Ro", "3-Lu", "5-Ma", "6-Nem", "7-Pi", "1'"]
    },
    hirajoshi: {
        name: "⛩️ Japanese Hirajoshi Koto (Midnight Zen)",
        ratios: [1.0, 9/8, 6/5, 3/2, 8/5, 2.0],
        labels: ["Do", "Re", "mi", "Sol", "la", "Do'"]
    },
    byzantine: {
        name: "🕌 Double Harmonic Byzantine (Mystic Eastern)",
        ratios: [1.0, 16/15, 5/4, 4/3, 3/2, 8/5, 15/8, 2.0],
        labels: ["Sa", "re", "Ga", "Ma", "Pa", "dha", "Ni", "Sa'"]
    },
    tibetan_overtone: {
        name: "🔔 Tibetan Singing Bowl Overtones (Harmonic)",
        ratios: [1.0, 9/8, 5/4, 11/8, 3/2, 7/4, 2.0, 2.756],
        labels: ["OM", "9/8", "5/4", "11/8", "3/2", "7/4", "2/1", "BOWL"]
    },
    persian_shur: {
        name: "🌙 Persian Dastgah Shur (Quarter-Tone Koron)",
        ratios: [1.0, 1.090, 6/5, 4/3, 3/2, 8/5, 9/5, 2.0],
        labels: ["I", "II-koron", "bIII", "IV", "V", "bVI", "bVII", "I'"]
    }
}

export default class extends Controller {
    static targets = ["canvas", "readout", "droneBtn", "scaleSelect", "padsContainer"]

    async connect() {
        this.isDisconnected = false
        this.webglInitialized = false
        this.masterBus   = getJykiMasterBus()
        this.droneActive = true
        this.audioCtx    = null
        this.workletNode = null
        this.workletReady = null
        this.activeScaleKey = "hijaz"

        window.mayaMandalaOnParamChanged = (key, value) => {
            this.workletNode?.port.postMessage({ type: "param", key, value })
            if (this.hasReadoutTarget) {
                this.readoutTarget.textContent = `${key}: ${value.toFixed(2)}`
            }
        }

        window.mayaMandalaOnStrike = (velocity, pitchRatio) => {
            this.workletNode?.port.postMessage({ type: "strike", velocity, pitchRatio })
        }

        await this.loadWasmScript("/wasm/maya_mandala.js")
        if (this.isDisconnected) return
        this.wasm = await window.createMayaMandalaModule()
        if (this.isDisconnected || !this.hasCanvasTarget) return

        this.resizeCanvas()
        this.wasm.ccall("init_maya_mandala", "number", ["string"], ["#maya-mandala-canvas"])
        this.webglInitialized = true
        this.syncTheme()
        this.bindTouchEvents()
        this.renderScalePads()
        this.observeThemeChanges()
    }

    async ensureAudioEngine() {
        if (!this.audioCtx) {
            this.audioCtx = this.masterBus.ensureContext()
            const blob = new Blob([MAYA_MANDALA_WORKLET_SOURCE], { type: "application/javascript" })
            const url  = URL.createObjectURL(blob)

            this.workletReady = this.audioCtx.audioWorklet.addModule(url).then(() => {
                URL.revokeObjectURL(url)
                this.workletNode = new AudioWorkletNode(this.audioCtx, "maya-mandala-processor", {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [2]
                })
                // Route straight into JykiMasterBus ("studio" source) so the top-bar Rust+C Master Meter dances!
                this.masterBus.connectNode(this.workletNode, "studio")
                this.workletNode.port.postMessage({ type: "drone", active: this.droneActive })
            })
        }
        if (this.workletReady) await this.workletReady
        if (this.audioCtx.state === "suspended") await this.audioCtx.resume()
    }

    async toggleDrone() {
        await this.ensureAudioEngine()
        this.droneActive = !this.droneActive
        this.workletNode?.port.postMessage({ type: "drone", active: this.droneActive })
        if (this.hasDroneBtnTarget) {
            this.droneBtnTarget.textContent = this.droneActive ? "🕉️ OM Drone: ON" : "🔇 OM Drone: OFF"
            this.droneBtnTarget.setAttribute("aria-pressed", this.droneActive ? "true" : "false")
        }
    }

    async strikeBowl() {
        await this.ensureAudioEngine()
        this.wasm?._maya_trigger_strike?.(1.0, 1.0)
    }

    stopAudio() {
        this.droneActive = false
        this.wasm?._maya_stop_all?.()
        this.workletNode?.port.postMessage({ type: "stop" })
        if (this.hasDroneBtnTarget) {
            this.droneBtnTarget.textContent = "🔇 OM Drone: OFF"
            this.droneBtnTarget.setAttribute("aria-pressed", "false")
        }
        if (this.hasReadoutTarget) this.readoutTarget.textContent = "⏹ Mandala Silenced"
    }

    selectScale(e) {
        this.activeScaleKey = e.currentTarget.value
        this.renderScalePads()
    }

    renderScalePads() {
        if (!this.hasPadsContainerTarget) return
        const scale = EXOTIC_SCALES[this.activeScaleKey] || EXOTIC_SCALES.hijaz
        this.padsContainerTarget.innerHTML = scale.ratios.map((ratio, idx) => `
      <button type="button"
              data-ratio="${ratio}"
              data-label="${scale.labels[idx]}"
              data-action="pointerdown->maya-mandala#playPad"
              class="theme-pill-btn py-2 px-2 flex flex-col items-center justify-center">
        <span class="font-bold text-xs">${scale.labels[idx]}</span>
        <span class="text-[10px] opacity-60 font-mono">${ratio.toFixed(2)}x</span>
      </button>
    `).join("")
    }

    async playPad(e) {
        await this.ensureAudioEngine()
        const ratio = parseFloat(e.currentTarget.dataset.ratio) || 1.0
        const label = e.currentTarget.dataset.label || "OM"
        this.wasm?._maya_trigger_strike?.(0.95, ratio)
        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `🔔 ${label} (${ratio.toFixed(3)}x)`
        }
    }

    loadWasmScript(src) {
        return new Promise((resolve, reject) => {
            if (window.createMayaMandalaModule) return resolve()
            const s = document.createElement("script")
            s.src = `${src}?v=${Date.now()}`
            s.onload = resolve
            s.onerror = reject
            document.head.appendChild(s)
        })
    }

    resizeCanvas() {
        const c = this.canvasTarget
        const rect = c.getBoundingClientRect()
        const dpr = window.devicePixelRatio || 1.0
        c.width = Math.round(rect.width * dpr)
        c.height = Math.round(rect.height * dpr)
        this.wasm?._maya_set_canvas_size?.(Math.round(rect.width), Math.round(rect.height))
    }

    bindTouchEvents() {
        const c = this.canvasTarget
        c.style.touchAction = "none"
        c.style.userSelect = "none"
        this.boundResize = () => this.resizeCanvas()
        window.addEventListener("resize", this.boundResize)

        c.addEventListener("pointerdown", (e) => {
            e.preventDefault()
            this.ensureAudioEngine()
            c.setPointerCapture(e.pointerId)
            const r = c.getBoundingClientRect()
            this.wasm?._maya_pointer_down?.(e.pointerId, e.clientX - r.left, e.clientY - r.top)
        }, { passive: false })

        c.addEventListener("pointermove", (e) => {
            e.preventDefault()
            const r = c.getBoundingClientRect()
            this.wasm?._maya_pointer_move?.(e.pointerId, e.clientX - r.left, e.clientY - r.top)
        }, { passive: false })

        const endTouch = (e) => this.wasm?._maya_pointer_up?.(e.pointerId)
        c.addEventListener("pointerup", endTouch)
        c.addEventListener("pointercancel", endTouch)
    }

    syncTheme() {
        if (!this.wasm) return
        const styles = getComputedStyle(document.documentElement)
        const parseHex = (v, fb) => {
            const raw = styles.getPropertyValue(v).trim().replace("#", "")
            return parseInt(raw.length === 6 ? raw : fb, 16)
        }
        this.wasm._maya_apply_raga_theme(
            parseHex("--saanskara-bg-canvas", "090d16"),
            parseHex("--saanskara-bg-surface", "111827"),
            parseHex("--saanskara-bg-panel", "1e293b"),
            parseHex("--saanskara-accent-cyan", "14b8a6"),
            parseHex("--saanskara-accent-primary", "f59e0b"),
            parseHex("--saanskara-text-main", "f8fafc")
        )
    }

    observeThemeChanges() {
        this.themeObserver = new MutationObserver(() => this.syncTheme())
        this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
    }

    disconnect() {
        this.isDisconnected = true
        if (this.boundResize) {
            window.removeEventListener("resize", this.boundResize)
            this.boundResize = null
        }
        this.themeObserver?.disconnect()
        this.workletNode?.disconnect()
        if (this.wasm) {
            try { this.wasm.pauseMainLoop?.() } catch (_e) {}
            try { this.wasm._emscripten_cancel_main_loop?.() } catch (_e) {}
            try { this.wasm.Browser?.mainLoop?.pause?.() } catch (_e) {}
        }
        if (this.webglInitialized && this.hasCanvasTarget) {
            const gl = this.canvasTarget.getContext("webgl2") || this.canvasTarget.getContext("webgl")
            if (gl && !gl.isContextLost()) {
                gl.getExtension("WEBGL_lose_context")?.loseContext()
            }
            this.webglInitialized = false
        }
        this.wasm = null
    }
}