// app/javascript/controllers/imgui_synth_controller.js
import { Controller } from "@hotwired/stimulus"
import { getJykiMasterBus } from "lib/master_audio_bus"

const SAANSKARA_WORKLET_SOURCE = `
class SaanskaraSitarProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.droneActive = true;
    this.stopped     = false;
    this.rootHz      = 240.0;
    this.jawari      = 0.42;
    this.resonance   = 0.68;
    this.drive       = 1.65;
    this.meendMs     = 180.0;
    this.morph       = 0.75;
    this.meendRatio  = 1.0;
    this.noteHeld    = false;

    this.sRootHz = 240.0;
    this.sLeadHz = 240.0;
    this.sJaw    = 0.42;
    this.sRes    = 0.68;
    this.sDrive  = 1.65;
    this.sMorph  = 0.75;
    this.masterGain = 0.85;
    this.sGain      = 0.85;

    this.pDroneSa = 0.0;
    this.pSub     = 0.0;
    this.pPa      = 0.0;
    this.pLead    = 0.0;
    this.pJawari  = 0.0;
    this.pLfo     = 0.0;
    this.pluckEnv = 0.0;
    this.tarabEnv = 0.8;
    
    this.recordingWav = false;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === "param") {
        if (msg.key === "root_hz")      this.rootHz    = msg.value;
        if (msg.key === "jawari_buzz")  this.jawari    = msg.value;
        if (msg.key === "resonance")    this.resonance = msg.value;
        if (msg.key === "analog_drive") this.drive     = msg.value;
        if (msg.key === "meend_ms")     this.meendMs   = msg.value;
        if (msg.key === "master_gain")  this.masterGain = msg.value;
        if (msg.key === "morph_slider") this.morph     = msg.value;
      } else if (msg.type === "pluck") {
        this.stopped    = false;
        this.pluckEnv   = Math.min(1.0, Math.max(0.15, msg.velocity || 0.9));
        this.tarabEnv   = 1.0;
        this.meendRatio = Math.min(4.0, Math.max(0.25, msg.pitchRatio || 1.0));
        this.noteHeld   = Boolean(msg.sustain);
        if (this.meendMs <= 2.0) {
          this.sLeadHz = this.rootHz * this.meendRatio;
        }
      } else if (msg.type === "note_off") {
        this.noteHeld = false;
      } else if (msg.type === "pitch_bend") {
        this.meendRatio = Math.min(4.0, Math.max(0.25, msg.pitchRatio || 1.0));
      } else if (msg.type === "drone") {
        this.stopped     = false;
        this.droneActive = Boolean(msg.active);
      } else if (msg.type === "stop") {
        this.stopped     = true;
        this.droneActive = false;
        this.noteHeld    = false;
        this.pluckEnv    = 0.0;
        this.tarabEnv    = 0.0;
      } else if (msg.type === "rec_wav") {
        this.recordingWav = Boolean(msg.active);
      }
    };
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const frames = outL.length;

    if (this.stopped) {
      for (let i = 0; i < frames; i++) {
        outL[i] = 0.0;
        if (outR) outR[i] = 0.0;
      }
      return true;
    }

    const invSr = 1.0 / sampleRate;
    const TWO_PI = 6.283185307179586;
    const targetLeadHz = this.rootHz * this.meendRatio;

    const meendCoeff = this.meendMs <= 2.0
      ? 1.0
      : (1.0 - Math.exp(-1000.0 / (Math.max(2.0, this.meendMs * 0.35) * sampleRate)));

    for (let i = 0; i < frames; i++) {
      this.sRootHz += (this.rootHz   - this.sRootHz) * 0.002;
      this.sLeadHz += (targetLeadHz  - this.sLeadHz) * meendCoeff;
      this.sJaw    += (this.jawari   - this.sJaw)    * 0.0025;
      this.sRes    += (this.resonance- this.sRes)    * 0.0025;
      this.sDrive  += (this.drive    - this.sDrive)  * 0.0025;
      this.sGain   += (this.masterGain - this.sGain) * 0.0025;
      this.sMorph  += (this.morph    - this.sMorph)  * 0.0025;

      this.pluckEnv *= this.noteHeld ? 0.99992 : 0.99972;
      this.tarabEnv *= 0.99994;

      this.pLfo += TWO_PI * 0.35 * invSr;
      if (this.pLfo > TWO_PI) this.pLfo -= TWO_PI;
      const breath = 0.85 + 0.15 * Math.sin(this.pLfo);

      const droneGain = this.droneActive ? (0.38 * breath) : 0.0;
      const leadGain  = (this.droneActive ? 0.25 : 0.0) + this.pluckEnv * 0.95;

      this.pDroneSa += TWO_PI * this.sRootHz * invSr;
      this.pSub     += TWO_PI * (this.sRootHz * 0.5) * invSr;
      this.pPa      += TWO_PI * (this.sRootHz * 1.4983) * invSr;

      this.pLead    += TWO_PI * this.sLeadHz * invSr;
      this.pJawari  += TWO_PI * (this.sLeadHz * (2.0 + this.sMorph * 3.0)) * invSr;

      if (this.pDroneSa > TWO_PI) this.pDroneSa -= TWO_PI;
      if (this.pSub     > TWO_PI) this.pSub     -= TWO_PI;
      if (this.pPa      > TWO_PI) this.pPa      -= TWO_PI;
      if (this.pLead    > TWO_PI) this.pLead    -= TWO_PI;
      if (this.pJawari  > TWO_PI) this.pJawari  -= TWO_PI;

      const droneSa = Math.sin(this.pDroneSa);
      const sub     = Math.sin(this.pSub) * (0.65 * (1.0 - this.sMorph * 0.6));
      const pa      = Math.sin(this.pPa)  * (this.sRes * 0.60);

      const leadSa  = Math.sin(this.pLead);
      const tarab   = Math.sin(this.pLead * 3.0 + 1.5 * pa) * (this.sRes * 0.45 * this.tarabEnv);

      const dynJaw = this.sJaw * (1.0 + 0.65 * this.pluckEnv);
      const buzz   = dynJaw * 0.90 * Math.sin(this.pJawari + (1.0 + dynJaw * 3.5) * leadSa);

      const droneMix = (droneSa * 0.5 + sub + pa) * droneGain;
      const leadMix  = (leadSa + buzz + tarab) * leadGain;

      const raw = (droneMix + leadMix) * this.sDrive;
      const sample = (raw / (1.0 + 0.50 * Math.abs(raw))) * (0.20 + 0.25 * this.sMorph) * this.sGain;

      outL[i] = sample;
      if (outR) outR[i] = sample;
    }
    
    if (this.recordingWav) {
      this.port.postMessage({ type: "wav_chunk", samples: outL.slice(0) });
    }   

    return true;
  }
}
registerProcessor("saanskara-sitar-processor", SaanskaraSitarProcessor);
`;

const KEYBOARD_SWARA_MAP = {
    KeyA: { semi: 0,  swara: "Sa" },
    KeyW: { semi: 1,  swara: "komal re" },
    KeyS: { semi: 2,  swara: "Re" },
    KeyE: { semi: 3,  swara: "komal ga" },
    KeyD: { semi: 4,  swara: "Ga" },
    KeyF: { semi: 5,  swara: "Ma" },
    KeyT: { semi: 6,  swara: "Tivra Ma" },
    KeyG: { semi: 7,  swara: "Pa" },
    KeyY: { semi: 8,  swara: "komal dha" },
    KeyH: { semi: 9,  swara: "Dha" },
    KeyU: { semi: 10, swara: "komal ni" },
    KeyJ: { semi: 11, swara: "Ni" },
    KeyK: { semi: 12, swara: "Sa'" },
    KeyO: { semi: 13, swara: "komal re'" },
    KeyL: { semi: 14, swara: "Re'" },
    KeyP: { semi: 15, swara: "komal ga'" },
    Semicolon: { semi: 16, swara: "Ga'" }
}

const SWARA_NAMES = ["Sa", "re", "Re", "ga", "Ga", "Ma", "Ma#", "Pa", "dha", "Dha", "ni", "Ni"]
const LOOP_TICKS = 7680 // 2 Bars @ 960 PPQN

// The 12 Primary Swara Just-Intonation Ratios + 22-Shruti Microtonal Variants (Relative to Sa = 1/1)
const SHRUTI_PROFILES = {
    // 1. Standard Shuddha / Bilawal / Yaman 22-Shruti Just Intonation (Harmonic Series Purity)
    shruti_just: {
        label: "🕉️ 22-Shruti Just (Swayambhu)",
        paRatio: 1.5, // Exact 3/2 Pancham
        ratios: [
            1.0,        // 0:  Sa          (1/1    •   0.0 cents • Chandovati)
            16 / 15,    // 1:  komal re    (16/15  • 111.7 cents • Roudri)
            9 / 8,      // 2:  Shuddha Re  (9/8    • 203.9 cents • Ratika)
            6 / 5,      // 3:  komal ga    (6/5    • 315.6 cents • Krodha)
            5 / 4,      // 4:  Shuddha Ga  (5/4    • 386.3 cents • Antara Ga — 14c flatter than 12-TET!)
            4 / 3,      // 5:  Shuddha Ma  (4/3    • 498.0 cents • Sarvasaha)
            45 / 32,    // 6:  Tivra Ma    (45/32  • 590.2 cents • Tivra)
            3 / 2,      // 7:  Pa          (3/2    • 702.0 cents • मार्जनी / Marjani)
            8 / 5,      // 8:  komal dha   (8/5    • 813.7 cents • Hradayonmulini)
            5 / 3,      // 9:  Shuddha Dha (5/3    • 884.4 cents • Madanti — 16c flatter than 12-TET!)
            9 / 5,      // 10: komal ni    (9/5    • 1017.6 cents • Rohini)
            15 / 8      // 11: Shuddha Ni  (15/8   • 1088.3 cents • Kakali Ni)
        ],
        names: ["Sa (1/1)", "re (16/15)", "Re (9/8)", "ga (6/5)", "Ga (5/4)", "Ma (4/3)", "Ma# (45/32)", "Pa (3/2)", "dha (8/5)", "Dha (5/3)", "ni (9/5)", "Ni (15/8)"]
    },

    // 2. Ati-Komal / Bhairavi / Todi Deep Shruti Profile (Activates the other 10 Shrutis of the 22!)
    shruti_deep: {
        label: "🌙 22-Shruti Ati-Komal (Bhairavi/Todi)",
        paRatio: 1.5,
        ratios: [
            1.0,        // 0:  Sa          (1/1)
            256 / 243,  // 1:  ati-komal re(256/243 •  90.2 cents • Dayavati)
            10 / 9,     // 2:  low Shuddha Re (10/9 • 182.4 cents • Ranjani)
            32 / 27,    // 3:  ati-komal ga(32/27   • 294.1 cents • Raudri Ga)
            81 / 64,    // 4:  Tivra Ga    (81/64   • 407.8 cents • Cyuti Ga)
            27 / 20,    // 5:  Tivra Shuddha Ma (27/20 • 519.5 cents)
            729 / 512,  // 6:  Ati-Tivra Ma(729/512 • 611.7 cents)
            3 / 2,      // 7:  Pa          (3/2     • 702.0 cents)
            128 / 81,   // 8:  ati-komal dha (128/81• 792.2 cents • Sandipani)
            27 / 16,    // 9:  Tivra Dha   (27/16   • 905.9 cents • Ramya)
            16 / 9,     // 10: low komal ni(16/9    • 996.1 cents • Ugra)
            243 / 128   // 11: Tivra Ni    (243/128 • 1109.8 cents • Kshobhini)
        ],
        names: ["Sa (1/1)", "re-- (256/243)", "Re- (10/9)", "ga-- (32/27)", "Ga+ (81/64)", "Ma+ (27/20)", "Ma++ (729/512)", "Pa (3/2)", "dha-- (128/81)", "Dha+ (27/16)", "ni- (16/9)", "Ni+ (243/128)"]
    }
}

// ============================================================================
// SACRED RAGA PRESET ENGINE (Exact 22-Shruti Ratios + Allowed Swara Masks!)
// Each Raga defines:
//  • allowed: Set of semitone degrees (0..11) permitted in Arohana/Avarohana
//  • ratios:  Exact 22-Shruti Just Intonation fraction for each degree (0..11)
//  • vadi:    Primary king note (highlighted in UI)
// ============================================================================
const RAGA_PRESETS = {
    chromatic_free: {
        name: "🌐 Chromatic (All 12 Swaras Unlocked)",
        rasa: "All 12 notes active • Use Scale button for 22-Shruti vs 12-TET",
        allowed: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        ratios: null // Uses active tuningMode (shruti_just / shruti_deep / western_12tet)
    },
    yaman: {
        name: "🌅 Raga Yaman (Kalyan • Evening • Tivra Ma)",
        rasa: "Shringara & Bhakti • Sa Re Ga Ma# Pa Dha Ni (Shuddha Ma & Komal notes locked)",
        allowed: [0, 2, 4, 6, 7, 9, 11],
        ratios: { 0: 1.0, 2: 9/8, 4: 5/4, 6: 45/32, 7: 3/2, 9: 5/3, 11: 15/8 },
        labels: { 0: "Sa (1/1)", 2: "Re (9/8)", 4: "Ga (5/4)", 6: "Ma# (45/32)", 7: "Pa (3/2)", 9: "Dha (5/3)", 11: "Ni (15/8)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 720, semitone: -1, velocity: 0.85 }, // Mandra Ni
            { startTick: 960,  durationTicks: 960, semitone: 2,  velocity: 0.90 }, // Re
            { startTick: 1920, durationTicks: 1440,semitone: 4,  velocity: 0.95 }, // Ga
            { startTick: 3840, durationTicks: 960, semitone: 6,  velocity: 0.90 }, // Tivra Ma
            { startTick: 4800, durationTicks: 1440,semitone: 7,  velocity: 0.95 }, // Pa
            { startTick: 6240, durationTicks: 1200,semitone: 12, velocity: 0.95 }  // Sa'
        ]
    },
    bhairav: {
        name: "🔱 Raga Bhairav (Dawn • Shiva • Ati-Komal re & dha)",
        rasa: "Shanta & Gambhir • Sa re♭ Ga Ma Pa dha♭ Ni (256/243 Ati-Komal Shrutis!)",
        allowed: [0, 1, 4, 5, 7, 8, 11],
        ratios: { 0: 1.0, 1: 256/243, 4: 5/4, 5: 4/3, 7: 3/2, 8: 128/81, 11: 15/8 },
        labels: { 0: "Sa (1/1)", 1: "re-- (256/243)", 4: "Ga (5/4)", 5: "Ma (4/3)", 7: "Pa (3/2)", 8: "dha-- (128/81)", 11: "Ni (15/8)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 960, semitone: 0, velocity: 0.95 }, // Sa
            { startTick: 960,  durationTicks: 960, semitone: 1, velocity: 0.90 }, // Ati-komal re
            { startTick: 1920, durationTicks: 1680,semitone: 4, velocity: 0.95 }, // Ga
            { startTick: 3840, durationTicks: 960, semitone: 5, velocity: 0.90 }, // Ma
            { startTick: 4800, durationTicks: 960, semitone: 7, velocity: 0.95 }, // Pa
            { startTick: 5760, durationTicks: 1680,semitone: 8, velocity: 0.92 }  // Ati-komal dha
        ]
    },
    bhairavi: {
        name: "🌙 Raga Bhairavi (Queen of Morning • All 4 Komal Swaras)",
        rasa: "Karuna & Devotion • Sa re♭ ga♭ Ma Pa dha♭ ni♭",
        allowed: [0, 1, 3, 5, 7, 8, 10],
        ratios: { 0: 1.0, 1: 16/15, 3: 6/5, 5: 4/3, 7: 3/2, 8: 8/5, 10: 9/5 },
        labels: { 0: "Sa (1/1)", 1: "re (16/15)", 3: "ga (6/5)", 5: "Ma (4/3)", 7: "Pa (3/2)", 8: "dha (8/5)", 10: "ni (9/5)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 720, semitone: 0,  velocity: 0.95 },
            { startTick: 960,  durationTicks: 720, semitone: 1,  velocity: 0.85 },
            { startTick: 1920, durationTicks: 1440,semitone: 3,  velocity: 0.95 },
            { startTick: 3840, durationTicks: 1440,semitone: 7,  velocity: 0.95 },
            { startTick: 5760, durationTicks: 1440,semitone: 12, velocity: 0.90 }
        ]
    },
    malkauns: {
        name: "🌌 Raga Malkauns (Midnight Pentatonic • No Re, No Pa!)",
        rasa: "Veera & Mystical • 5 Swaras Only: Sa ga♭ Ma dha♭ ni♭ (Re & Pa strictly locked!)",
        allowed: [0, 3, 5, 8, 10],
        ratios: { 0: 1.0, 3: 6/5, 5: 4/3, 8: 8/5, 10: 9/5 },
        labels: { 0: "Sa (1/1)", 3: "ga (6/5)", 5: "Ma (4/3)", 8: "dha (8/5)", 10: "ni (9/5)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 1200, semitone: 0,  velocity: 0.95 }, // Sa
            { startTick: 1440, durationTicks: 1200, semitone: 3,  velocity: 0.90 }, // komal ga
            { startTick: 2880, durationTicks: 1680, semitone: 5,  velocity: 0.98 }, // Ma (Vadi!)
            { startTick: 4800, durationTicks: 1200, semitone: 8,  velocity: 0.90 }, // komal dha
            { startTick: 6240, durationTicks: 1200, semitone: 10, velocity: 0.92 }  // komal ni
        ]
    },
    bhoopali: {
        name: "✨ Raga Bhoopali (Golden Pentatonic • Sa Re Ga Pa Dha)",
        rasa: "Shanta & Joyful • 5 Swaras Only: Sa Re Ga Pa Dha (Ma & Ni strictly locked!)",
        allowed: [0, 2, 4, 7, 9],
        ratios: { 0: 1.0, 2: 9/8, 4: 5/4, 7: 3/2, 9: 5/3 },
        labels: { 0: "Sa (1/1)", 2: "Re (9/8)", 4: "Ga (5/4)", 7: "Pa (3/2)", 9: "Dha (5/3)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 960, semitone: 0,  velocity: 0.95 }, // Sa
            { startTick: 960,  durationTicks: 960, semitone: 2,  velocity: 0.90 }, // Re
            { startTick: 1920, durationTicks: 1680,semitone: 4,  velocity: 0.98 }, // Ga (Vadi!)
            { startTick: 3840, durationTicks: 1680,semitone: 7,  velocity: 0.95 }, // Pa
            { startTick: 5760, durationTicks: 1680,semitone: 9,  velocity: 0.92 }  // Dha
        ]
    },
    todi: {
        name: "🔥 Raga Miyan ki Todi (Late Morning • Ati-Komal re, ga, dha + Tivra Ma)",
        rasa: "Deep Pathos & Majesty • Sa re♭ ga♭ Ma# Pa dha♭ Ni",
        allowed: [0, 1, 3, 6, 7, 8, 11],
        ratios: { 0: 1.0, 1: 256/243, 3: 32/27, 6: 45/32, 7: 3/2, 8: 128/81, 11: 15/8 },
        labels: { 0: "Sa (1/1)", 1: "re-- (256/243)", 3: "ga-- (32/27)", 6: "Ma# (45/32)", 7: "Pa (3/2)", 8: "dha-- (128/81)", 11: "Ni (15/8)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 960, semitone: 0, velocity: 0.95 },
            { startTick: 960,  durationTicks: 960, semitone: 1, velocity: 0.92 },
            { startTick: 1920, durationTicks: 1680,semitone: 3, velocity: 0.98 },
            { startTick: 3840, durationTicks: 1440,semitone: 6, velocity: 0.90 },
            { startTick: 5760, durationTicks: 1680,semitone: 7, velocity: 0.95 }
        ]
    },
    darbari: {
        name: "👑 Raga Darbari Kanada (Tansen's Midnight Court Raga)",
        rasa: "Regal Gravity • Sa Re ga♭ Ma Pa dha♭ ni♭ (Deep Andolan on ga♭ & dha♭!)",
        allowed: [0, 2, 3, 5, 7, 8, 10],
        ratios: { 0: 1.0, 2: 9/8, 3: 32/27, 5: 4/3, 7: 3/2, 8: 128/81, 10: 16/9 },
        labels: { 0: "Sa (1/1)", 2: "Re (9/8)", 3: "ga-- (32/27)", 5: "Ma (4/3)", 7: "Pa (3/2)", 8: "dha-- (128/81)", 10: "ni- (16/9)" },
        demoNotes: [
            { startTick: 0,    durationTicks: 1200, semitone: 2,  velocity: 0.95 }, // Re
            { startTick: 1440, durationTicks: 1680, semitone: 3,  velocity: 0.98 }, // Ati-komal ga
            { startTick: 3840, durationTicks: 1440, semitone: 0,  velocity: 0.95 }, // Sa
            { startTick: 5760, durationTicks: 1680, semitone: -2, velocity: 0.92 }  // Mandra ni
        ]
    }
}

export default class extends Controller {
    static targets = [
        "canvas", "readout", "audioBtn", "stopBtn",
        "seqPlayBtn", "seqRecBtn", "tuningBtn",
        "ragaSelect", "ragaInfo", "lockModeBtn",
        "paramInput", "midiStatus", "swaraBtn",
        "bpmInput", "loopBarsSelect", "metronomeBtn",
        "wavRecBtn"
    ]

    async connect() {
        this.isDisconnected = false
        this.webglInitialized = false
        this.masterBus = getJykiMasterBus()
        this.droneEnabled = true
        this.audioCtx = null
        this.ownsAudioCtx = false
        this.workletNode = null
        this.workletReady = null
        this.octaveShift = 0
        this.midiRootNote = 60
        this.currentSemitone = 0
        this.pitchBendSemitones = 0
        this.heldKeys = new Set()

        // 2-Bar (7680-tick) Internal MIDI Clip Sequencer State
        this.seqPlaying   = false
        this.seqRecording = false
        this.seqBpm       = 120.0
        this.playheadTick = 0
        this.lastSeqTime  = performance.now()
        this.activeRecNote = null
        this.recordedNotes = [
            { startTick: 0,    durationTicks: 720, semitone: 0,  velocity: 0.95 },
            { startTick: 1920, durationTicks: 720, semitone: 3,  velocity: 0.85 },
            { startTick: 3840, durationTicks: 960, semitone: 7,  velocity: 0.95 },
            { startTick: 5760, durationTicks: 960, semitone: 12, velocity: 0.90 }
        ]
        this.tuningMode = "shruti_just"
        this.activeRagaKey  = "chromatic_free"
        this.outOfScaleMode = "lock" // "lock" (block forbidden keys) or "snap" (quantize to nearest Raga note!)
        this.loopBars = 4
        this.loopTicks = 4 * 3840
        this.seqBpm = 120.0
        this.metronomeEnabled = false
        this.tapTimes = []

        this.isRecordingWav = false
        this.wavChunks      = []

        // Syncs when user clicks inside the C99 MIDI Timeline to stamp or delete a note!
        window.saanskaraOnCanvasNoteAction = (action, cIndex, startTick, durationTicks, semitone) => {
            if (action === 0) {
                // Deleted note
                this.recordedNotes = this.recordedNotes.filter(n => n.cIndex !== cIndex)
                if (this.hasReadoutTarget) this.readoutTarget.textContent = `🗑️ Removed note at tick ${startTick}`
            } else if (action === 1) {
                // Added note via canvas tap
                const resolved = this.resolveRagaSemitone(semitone)
                const finalSemi = resolved.allowed ? resolved.semitone : 0
                this.recordedNotes.push({ startTick, durationTicks, semitone: finalSemi, velocity: 0.92, cIndex })
                this.triggerSwaraSemitone(finalSemi, 0.92, null, false, true)
            }
        }

        window.saanskaraOnImGuiParamChanged = (param, value) => {
            if (this.hasReadoutTarget) {
                const suffix = param === "meend_ms" ? "ms" : (param === "root_hz" ? "Hz" : "")
                this.readoutTarget.textContent = `${param}: ${value.toFixed(param === "meend_ms" || param === "root_hz" ? 0 : 2)}${suffix}`
            }
            this.workletNode?.port.postMessage({ type: "param", key: param, value })

            this.paramInputTargets.forEach((input) => {
                if (input.dataset.paramKey === param && document.activeElement !== input) {
                    input.value = (param === "root_hz" || param === "meend_ms") ? Math.round(value) : value.toFixed(2)
                }
            })

            this.element.dispatchEvent(new CustomEvent("imgui:param", {
                bubbles: true,
                detail: { param, value }
            }))
        }

        window.saanskaraOpenParamEditor = (meta) => this.spawnInlineCanvasInput(meta)
        window.saanskaraOnImGuiPluck = (velocity, pitchRatio) => {
            this.workletNode?.port.postMessage({ type: "pluck", velocity, pitchRatio })
        }

        await this.loadWasmScript("/wasm/saanskara_synth.js")
        if (this.isDisconnected) return
        this.wasm = await window.createSaanskaraSynthModule()
        if (this.isDisconnected || !this.hasCanvasTarget) return

        this.resizeCanvas()
        this.wasm.ccall("init_saanskara_imgui", "number", ["string"], ["#imgui-synth-canvas"])
        this.webglInitialized = true
        this.syncRagaThemeToImGui()

        this.bindMultiTouchEvents()
        this.bindKeyboardAndMidi()
        this.observeThemeChanges()
        this.updateAudioButtonUI()
        this.startSequencerLoop()
    }

    // ==========================================================================
    // 1. EXPORT STANDARD BINARY `.mid` FILE (SMF Format 0 @ 960 PPQN + BPM!)
    // ==========================================================================
    downloadMidiFile() {
        if (!this.recordedNotes || this.recordedNotes.length === 0) {
            if (this.hasReadoutTarget) this.readoutTarget.textContent = "⚠️ No MIDI notes to export!"
            return
        }

        // Helper: Encode integer as MIDI Variable-Length Quantity (VLQ)
        const toVlq = (val) => {
            let buffer = val & 0x7f
            const bytes = []
            while ((val >>= 7) > 0) {
                buffer <<= 8
                buffer |= ((val & 0x7f) | 0x80)
            }
            while (true) {
                bytes.push(buffer & 0xff)
                if (buffer & 0x80) buffer >>= 8
                else break
            }
            return bytes
        }

        // Build chronological list of Note-On (0x90) and Note-Off (0x80) events
        const rawEvents = []
        this.recordedNotes.forEach((n) => {
            const midiNote = Math.min(127, Math.max(0, this.midiRootNote + n.semitone))
            const vel      = Math.min(127, Math.max(1, Math.round((n.velocity || 0.9) * 127)))
            const start    = Math.max(0, Math.round(n.startTick))
            const end      = start + Math.max(60, Math.round(n.durationTicks))

            rawEvents.push({ tick: start, bytes: [0x90, midiNote, vel] })
            rawEvents.push({ tick: end,   bytes: [0x80, midiNote, 0x00] })
        })
        rawEvents.sort((a, b) => a.tick - b.tick || a.bytes[0] - b.bytes[0])

        const trackBytes = []

        // Meta Event 1: Tempo (Microseconds per Quarter Note = 60,000,000 / BPM)
        const mpqn = Math.round(60000000 / (this.seqBpm || 120))
        trackBytes.push(0x00, 0xff, 0x51, 0x03, (mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff)

        // Encode all Note On / Note Off delta ticks
        let lastTick = 0
        rawEvents.forEach((ev) => {
            const delta = Math.max(0, ev.tick - lastTick)
            lastTick = ev.tick
            trackBytes.push(...toVlq(delta), ...ev.bytes)
        })

        // Meta Event 2: End of Track (at end of loopTicks)
        const endDelta = Math.max(0, this.loopTicks - lastTick)
        trackBytes.push(...toVlq(endDelta), 0xff, 0x2f, 0x00)

        // Assemble MThd (Header: Format 0, 1 Track, 960 PPQN = 0x03C0) + MTrk
        const tLen = trackBytes.length
        const smf = new Uint8Array([
            0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, // "MThd" + length 6
            0x00, 0x00,                                     // Format 0
            0x00, 0x01,                                     // 1 Track
            0x03, 0xc0,                                     // 960 PPQN (0x03C0)
            0x4d, 0x54, 0x72, 0x6b,                         // "MTrk"
            (tLen >> 24) & 0xff, (tLen >> 16) & 0xff, (tLen >> 8) & 0xff, tLen & 0xff,
            ...trackBytes
        ])

        const blob = new Blob([smf], { type: "audio/midi" })
        const url  = URL.createObjectURL(blob)
        const a    = document.createElement("a")
        a.href     = url
        a.download = `saanskara_${this.activeRagaKey || "raga"}_${this.seqBpm}bpm_${this.loopBars}bars.mid`
        a.click()
        URL.revokeObjectURL(url)

        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `⬇️ Downloaded .MID (${this.recordedNotes.length} notes @ ${this.seqBpm} BPM)`
        }
    }

    // ==========================================================================
    // 2. RECORD & DOWNLOAD UNCOMPRESSED 48kHz STEREO `.WAV` AUDIO!
    // ==========================================================================
    async toggleWavRecording() {
        await this.ensureAudioEngine()

        if (!this.isRecordingWav) {
            this.wavChunks = []
            this.isRecordingWav = true
            this.workletNode?.port.postMessage({ type: "rec_wav", active: true })
            if (this.hasWavRecBtnTarget) {
                this.wavRecBtnTarget.textContent = "⏹ Stop & Download .WAV"
                this.wavRecBtnTarget.setAttribute("aria-pressed", "true")
            }
            if (this.hasReadoutTarget) {
                this.readoutTarget.textContent = "🔴 Recording 48kHz Stereo .WAV Audio..."
            }
        } else {
            this.isRecordingWav = false
            this.workletNode?.port.postMessage({ type: "rec_wav", active: false })
            if (this.hasWavRecBtnTarget) {
                this.wavRecBtnTarget.textContent = "🎙️ Rec .WAV Audio"
                this.wavRecBtnTarget.setAttribute("aria-pressed", "false")
            }
            this.encodeAndDownloadWav()
        }
    }

    encodeAndDownloadWav() {
        const totalFrames = this.wavChunks.reduce((acc, c) => acc + c.length, 0)
        if (totalFrames === 0) return

        const sampleRate  = this.audioCtx?.sampleRate || 48000
        const numChannels = 2
        const bytesPerSample = 2 // 16-bit PCM
        const dataSize    = totalFrames * numChannels * bytesPerSample
        const buffer      = new ArrayBuffer(44 + dataSize)
        const view        = new DataView(buffer)

        const writeStr = (offset, str) => {
            for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
        }

        // 44-Byte RIFF WAVE Header
        writeStr(0, "RIFF")
        view.setUint32(4, 36 + dataSize, true)
        writeStr(8, "WAVE")
        writeStr(12, "fmt ")
        view.setUint32(16, 16, true) // PCM chunk size
        view.setUint16(20, 1, true)  // PCM format = 1
        view.setUint16(22, numChannels, true)
        view.setUint32(24, sampleRate, true)
        view.setUint32(28, sampleRate * numChannels * bytesPerSample, true)
        view.setUint16(32, numChannels * bytesPerSample, true)
        view.setUint16(34, 16, true) // 16-bit
        writeStr(36, "data")
        view.setUint32(40, dataSize, true)

        let offset = 44
        this.wavChunks.forEach((chunk) => {
            for (let i = 0; i < chunk.length; i++) {
                const s = Math.max(-1.0, Math.min(1.0, chunk[i]))
                const pcm16 = s < 0 ? s * 0x8000 : s * 0x7fff
                view.setInt16(offset, pcm16, true)     // Left
                view.setInt16(offset + 2, pcm16, true) // Right
                offset += 4
            }
        })

        const blob = new Blob([buffer], { type: "audio/wav" })
        const url  = URL.createObjectURL(blob)
        const a    = document.createElement("a")
        const durationSec = (totalFrames / sampleRate).toFixed(1)
        a.href     = url
        a.download = `saanskara_${this.activeRagaKey || "sitar"}_${this.seqBpm}bpm_${durationSec}s.wav`
        a.click()
        URL.revokeObjectURL(url)
        this.wavChunks = []

        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `⬇️ Downloaded 48kHz .WAV (${durationSec}s stereo)`
        }
    }

    // ==========================================================================
    // 🎹 LIVE 16-BAR MIDI CLIP RECORDER & SEQUENCER ENGINE (960 PPQN)
    // ==========================================================================
    startSequencerLoop() {
        const step = (now) => {
            const dtSec = (now - this.lastSeqTime) / 1000.0
            this.lastSeqTime = now

            if (this.seqPlaying && this.wasm) {
                const ticksPerSec = (this.seqBpm / 60.0) * 960.0
                const prevTick = this.playheadTick
                const nextTick = (prevTick + dtSec * ticksPerSec) % this.loopTicks
                this.playheadTick = nextTick

                // Optional Tala Metronome Bell on each beat (every 960 ticks)!
                if (this.metronomeEnabled && Math.floor(prevTick / 960) !== Math.floor(nextTick / 960)) {
                    const beatInLoop = Math.floor(nextTick / 960)
                    this.playMetronomeTick(beatInLoop % 4 === 0)
                }

                if (this.seqRecording && this.activeRecNote) {
                    let dur = Math.round(nextTick - this.activeRecNote.startTick)
                    if (dur < 0) dur += this.loopTicks
                    this.activeRecNote.durationTicks = Math.max(180, dur)
                    this.wasm._synth_seq_update_note_duration?.(this.activeRecNote.cIndex, this.activeRecNote.durationTicks)
                }

                this.recordedNotes.forEach((n) => {
                    if (n.startTick >= this.loopTicks) return
                    const crossed = (nextTick >= prevTick)
                        ? (n.startTick >= prevTick && n.startTick < nextTick)
                        : (n.startTick >= prevTick || n.startTick < nextTick)

                    if (crossed && n !== this.activeRecNote) {
                        this.triggerSwaraSemitone(n.semitone, n.velocity, null, false, true)
                    }
                })

                this.wasm._synth_seq_set_state?.(1, this.seqRecording ? 1 : 0, Math.floor(this.playheadTick))
            }

            this.seqRafId = requestAnimationFrame(step)
        }
        this.seqRafId = requestAnimationFrame(step)
    }

    changeTempo(e) {
        const val = parseFloat(e.currentTarget.value)
        if (Number.isNaN(val)) return
        this.seqBpm = Math.min(300.0, Math.max(30.0, val))
        this.wasm?._synth_seq_set_bpm?.(this.seqBpm)
        if (this.hasReadoutTarget) {
            const laya = this.seqBpm < 75 ? "Vilambit (Slow)" : (this.seqBpm < 150 ? "Madhya (Medium)" : "Drut (Fast)")
            this.readoutTarget.textContent = `🪘 Tempo: ${this.seqBpm.toFixed(0)} BPM (${laya})`
        }
    }

    tapTempo() {
        const now = performance.now()
        this.tapTimes = (this.tapTimes || []).filter(t => now - t < 2500)
        this.tapTimes.push(now)
        if (this.tapTimes.length >= 2) {
            let sumDiff = 0
            for (let i = 1; i < this.tapTimes.length; i++) {
                sumDiff += (this.tapTimes[i] - this.tapTimes[i - 1])
            }
            const avgMs = sumDiff / (this.tapTimes.length - 1)
            this.seqBpm = Math.min(300, Math.max(30, Math.round(60000.0 / avgMs)))
            if (this.hasBpmInputTarget) this.bpmInputTarget.value = this.seqBpm
            this.wasm?._synth_seq_set_bpm?.(this.seqBpm)
            if (this.hasReadoutTarget) this.readoutTarget.textContent = `🥁 Tap Tempo: ${this.seqBpm} BPM`
        }
    }

    changeLoopBars(e) {
        const bars = parseInt(e.currentTarget.value, 10) || 4
        this.loopBars  = Math.min(16, Math.max(1, bars))
        this.loopTicks = this.loopBars * 3840
        this.wasm?._synth_seq_set_loop_bars?.(this.loopBars)
        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `📏 Loop Length: ${this.loopBars} Bars (${this.loopBars * 4} Beats • ${this.loopTicks} Ticks)`
        }
    }

// Ableton-style "×2 Duplicate Loop": doubles loop bars (up to 16) and copies all existing notes into the second half!
    duplicateLoop() {
        if (this.loopBars >= 16) {
            if (this.hasReadoutTarget) this.readoutTarget.textContent = "⚠️ Max loop length (16 Bars) reached!"
            return
        }
        const oldTicks = this.loopTicks
        this.loopBars *= 2
        this.loopTicks = this.loopBars * 3840
        if (this.hasLoopBarsSelectTarget) this.loopBarsSelectTarget.value = String(this.loopBars)
        this.wasm?._synth_seq_set_loop_bars?.(this.loopBars)

        const cloned = []
        this.recordedNotes.forEach((n) => {
            if (n.startTick < oldTicks) {
                const newStart = n.startTick + oldTicks
                const cIndex = this.wasm?._synth_seq_add_note?.(newStart, n.durationTicks, n.semitone, n.velocity)
                cloned.push({ ...n, startTick: newStart, cIndex })
            }
        })
        this.recordedNotes.push(...cloned)
        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `✨ Duplicated Loop -> ${this.loopBars} Bars (${this.recordedNotes.length} notes)`
        }
    }

    toggleMetronome() {
        this.ensureAudioEngine()
        this.metronomeEnabled = !this.metronomeEnabled
        if (this.hasMetronomeBtnTarget) {
            this.metronomeBtnTarget.textContent = this.metronomeEnabled ? "🔔 Click: ON" : "🔕 Click: OFF"
            this.metronomeBtnTarget.setAttribute("aria-pressed", this.metronomeEnabled ? "true" : "false")
        }
    }

    playMetronomeTick(isSamDownbeat) {
        if (!this.audioCtx) return
        const osc  = this.audioCtx.createOscillator()
        const gain = this.audioCtx.createGain()
        osc.type = "triangle"
        osc.frequency.value = isSamDownbeat ? 1046.5 : 659.25 // High C6 on Sam (Beat 1), E5 on other beats
        gain.gain.setValueAtTime(isSamDownbeat ? 0.14 : 0.06, this.audioCtx.currentTime)
        gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.045)
        osc.connect(gain)
        const bus = this.masterBus || window.JykiMasterBus
        if (bus) {
            bus.connectNode(gain, "studio")
        } else {
            gain.connect(this.audioCtx.destination)
        }
        osc.start()
        osc.stop(this.audioCtx.currentTime + 0.05)
    }

    // Switches Raga Preset: Locks out-of-scale Swara buttons, loads Raga Shruti map & seeds Raga phrase!
    selectRagaPreset(e) {
        const ragaKey = e?.currentTarget?.value || "chromatic_free"
        this.activeRagaKey = ragaKey
        const raga = RAGA_PRESETS[ragaKey] || RAGA_PRESETS.chromatic_free

        if (this.hasRagaInfoTarget) {
            this.ragaInfoTarget.textContent = raga.rasa
        }

        // Visually lock/disable forbidden (Varjya) Swara pads & highlight allowed Raga Swaras!
        this.swaraBtnTargets.forEach((btn) => {
            const semi = parseInt(btn.dataset.semitone, 10)
            const degree = ((semi % 12) + 12) % 12
            const isAllowed = raga.allowed.includes(degree)

            btn.disabled = !isAllowed && this.outOfScaleMode === "lock"
            btn.style.opacity = isAllowed ? "1.0" : "0.22"
            btn.style.textDecoration = isAllowed ? "none" : "line-through"
            btn.title = isAllowed
                ? (raga.labels?.[degree] || "Allowed Swara")
                : `Varjya Swara (Forbidden in ${raga.name})`
        })

        // Load the Raga's signature Pakad / Arohana phrase onto the 2-bar C99 MIDI timeline!
        if (raga.demoNotes && this.wasm?._synth_seq_clear_notes) {
            this.wasm._synth_seq_clear_notes()
            this.recordedNotes = []
            raga.demoNotes.forEach((dn) => {
                const cIndex = this.wasm._synth_seq_add_note(dn.startTick, dn.durationTicks, dn.semitone, dn.velocity)
                this.recordedNotes.push({ ...dn, cIndex })
            })
        }

        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `🪕 ${raga.name}`
        }
    }

    toggleOutOfScaleMode() {
        this.outOfScaleMode = this.outOfScaleMode === "lock" ? "snap" : "lock"
        if (this.hasLockModeBtnTarget) {
            this.lockModeBtnTarget.textContent = this.outOfScaleMode === "lock"
                ? "🔒 Out-of-Scale Keys: LOCKED"
                : "🧲 Out-of-Scale Keys: AUTO-SNAP"
        }
        this.selectRagaPreset({ currentTarget: { value: this.activeRagaKey } })
    }

    // Validates or snaps a semitone against the active Raga's allowed Swaras!
    resolveRagaSemitone(rawSemitone) {
        const raga = RAGA_PRESETS[this.activeRagaKey] || RAGA_PRESETS.chromatic_free
        const intSemi = Math.round(rawSemitone)
        const octave  = Math.floor(intSemi / 12)
        const degree  = ((intSemi % 12) + 12) % 12

        if (raga.allowed.includes(degree)) {
            return { allowed: true, semitone: intSemi, degree, octave }
        }

        // Out-of-scale key pressed!
        if (this.outOfScaleMode === "lock") {
            return { allowed: false, semitone: intSemi, degree, octave }
        }

        // In "snap" mode, quantize to the nearest allowed Swara degree in the Raga!
        let bestDegree = raga.allowed[0]
        let minDiff = 99
        raga.allowed.forEach((d) => {
            const diff = Math.abs(d - degree)
            if (diff < minDiff) {
                minDiff = diff
                bestDegree = d
            }
        })
        return { allowed: true, semitone: octave * 12 + bestDegree, degree: bestDegree, octave }
    }

    // Computes exact frequency multiplier relative to SA (Hz) for Western 12-TET vs 22-Shruti Just Intonation!
    computePitchRatio(semitonesFromSa) {
        const totalSemis = semitonesFromSa + this.pitchBendSemitones
        const raga = RAGA_PRESETS[this.activeRagaKey]

        // 1. If Western 12-TET is explicitly selected AND we are in Chromatic mode:
        if (this.tuningMode === "western_12tet" && (!raga || !raga.ratios)) {
            return {
                ratio: Math.pow(2.0, totalSemis / 12.0),
                centsDiff: 0.0,
                ratioLabel: SWARA_NAMES[((Math.round(semitonesFromSa) % 12) + 12) % 12]
            }
        }

        const intSemi = Math.round(semitonesFromSa)
        const octave  = Math.floor(intSemi / 12)
        const degree  = ((intSemi % 12) + 12) % 12

        // 2. Use the active Raga's exact Shruti ratio if defined; otherwise fall back to SHRUTI_PROFILES
        const profile = SHRUTI_PROFILES[this.tuningMode] || SHRUTI_PROFILES.shruti_just
        const degreeRatio = (raga?.ratios && raga.ratios[degree]) ? raga.ratios[degree] : profile.ratios[degree]
        const label = (raga?.labels && raga.labels[degree]) ? raga.labels[degree] : profile.names[degree]

        const baseRatio  = degreeRatio * Math.pow(2.0, octave)
        const bendFactor = Math.pow(2.0, this.pitchBendSemitones / 12.0)
        const finalRatio = baseRatio * bendFactor

        const westernRatio = Math.pow(2.0, intSemi / 12.0)
        const centsDiff = 1200.0 * Math.log2(baseRatio / westernRatio)

        return { ratio: finalRatio, centsDiff, ratioLabel: label }
    }

    toggleTuningMode() {
        const modes = ["shruti_just", "shruti_deep", "western_12tet"]
        const nextIdx = (modes.indexOf(this.tuningMode || "shruti_just") + 1) % modes.length
        this.tuningMode = modes[nextIdx]

        if (this.hasTuningBtnTarget) {
            const labels = {
                shruti_just:   "🕉️ Scale: 22-Shruti Just (5/4 • 3/2)",
                shruti_deep:   "🌙 Scale: 22-Shruti Ati-Komal (Bhairavi)",
                western_12tet: "🎹 Scale: Western 12-TET (Equal)"
            }
            this.tuningBtnTarget.textContent = labels[this.tuningMode]
            this.tuningBtnTarget.setAttribute("aria-pressed", this.tuningMode !== "western_12tet" ? "true" : "false")
        }

        // Immediately re-tune the currently ringing note so you hear the Shruti lock in live!
        const { ratio, centsDiff, ratioLabel } = this.computePitchRatio(this.currentSemitone || 0)
        this.wasm?._synth_trigger_pluck?.(0.65, ratio)
        this.workletNode?.port.postMessage({ type: "pitch_bend", pitchRatio: ratio })

        if (this.hasReadoutTarget) {
            const sign = centsDiff >= 0 ? "+" : ""
            this.readoutTarget.textContent = `${ratioLabel} (${sign}${centsDiff.toFixed(1)}¢ vs 12-TET)`
        }
    }

    async toggleSeqPlay() {
        await this.ensureAudioEngine()
        this.seqPlaying = !this.seqPlaying
        if (!this.seqPlaying) {
            this.seqRecording = false
            this.activeRecNote = null
        }
        this.lastSeqTime = performance.now()
        this.wasm?._synth_seq_set_state?.(this.seqPlaying ? 1 : 0, this.seqRecording ? 1 : 0, Math.floor(this.playheadTick))
        this.updateSeqButtonsUI()
    }

    async toggleSeqRecord() {
        await this.ensureAudioEngine()
        this.seqRecording = !this.seqRecording
        if (this.seqRecording && !this.seqPlaying) {
            this.seqPlaying = true
            this.lastSeqTime = performance.now()
        }
        this.wasm?._synth_seq_set_state?.(this.seqPlaying ? 1 : 0, this.seqRecording ? 1 : 0, Math.floor(this.playheadTick))
        this.updateSeqButtonsUI()
    }

    clearMidiClip() {
        this.recordedNotes = []
        this.activeRecNote = null
        this.wasm?._synth_seq_clear_notes?.()
        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = "🗑️ MIDI Clip Cleared (0 notes)"
        }
    }

    exportMidiClipToDaw() {
        const events = this.recordedNotes.map((n) => ({
            t: Math.round(n.startTick),
            d: Math.round(n.durationTicks),
            n: this.midiRootNote + n.semitone,
            semitone_from_sa: n.semitone,
            v: Math.round(n.velocity * 127)
        }))

        // Dispatch DOM event so parent Studio/Workstation controller can add or persist the MidiClip!
        this.element.dispatchEvent(new CustomEvent("imgui:midi-clip-recorded", {
            bubbles: true,
            detail: {
                name: `Jawari Raga Phrase (${events.length} notes)`,
                length_ticks: this.loopTicks,
                note_count: events.length,
                events_jsonb: events
            }
        }))

        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = `💾 Saved MIDI Clip (${events.length} Swaras @ 960 PPQN)`
        }
    }

    updateSeqButtonsUI() {
        if (this.hasSeqPlayBtnTarget) {
            this.seqPlayBtnTarget.textContent = this.seqPlaying ? "⏸ Pause Loop" : "▶ Play Loop"
            this.seqPlayBtnTarget.setAttribute("aria-pressed", this.seqPlaying ? "true" : "false")
        }
        if (this.hasSeqRecBtnTarget) {
            this.seqRecBtnTarget.textContent = this.seqRecording ? "🔴 REC: ARMED" : "⏺ Record MIDI"
            this.seqRecBtnTarget.setAttribute("aria-pressed", this.seqRecording ? "true" : "false")
        }
    }

    async stopAudio() {
        this.droneEnabled = false
        this.seqPlaying   = false
        this.seqRecording = false
        this.activeRecNote = null
        this.heldKeys.clear()
        this.wasm?._synth_stop_all?.()
        this.workletNode?.port.postMessage({ type: "stop" })

        if (this.ownsAudioCtx && this.audioCtx && this.audioCtx.state === "running") {
            await this.audioCtx.suspend()
        }

        this.updateAudioButtonUI()
        this.updateSeqButtonsUI()
        if (this.hasReadoutTarget) {
            this.readoutTarget.textContent = "⏹ Audio & Sequencer Stopped"
        }
    }

    async triggerSwaraSemitone(rawSemitone, velocity = 0.92, swaraLabel = null, sustain = true, fromSequencer = false) {
        const resolved = this.resolveRagaSemitone(rawSemitone)

        // Block forbidden (Varjya) notes when in strict Lock mode!
        if (!resolved.allowed) {
            if (this.hasReadoutTarget) {
                const forbiddenName = SWARA_NAMES[resolved.degree]
                this.readoutTarget.textContent = `🚫 Varjya Swara '${forbiddenName}' Locked in this Raga!`
            }
            return
        }

        const semitonesFromSa = resolved.semitone
        await this.ensureAudioEngine()
        this.currentSemitone = semitonesFromSa
        const { ratio: pitchRatio, centsDiff, ratioLabel } = this.computePitchRatio(semitonesFromSa)

        this.wasm?._synth_trigger_pluck?.(velocity, pitchRatio)
        this.workletNode?.port.postMessage({ type: "pluck", velocity, pitchRatio, sustain })

        if (this.seqRecording && !fromSequencer && this.wasm?._synth_seq_add_note) {
            const snappedTick = Math.round(this.playheadTick / 120) * 120
            const cIndex = this.wasm._synth_seq_add_note(snappedTick, 360, semitonesFromSa, velocity)
            if (cIndex >= 0) {
                const noteObj = { startTick: snappedTick, durationTicks: 360, semitone: semitonesFromSa, velocity, cIndex }
                this.recordedNotes.push(noteObj)
                this.activeRecNote = sustain ? noteObj : null
            }
        }

        if (this.hasReadoutTarget) {
            const rootInput = this.paramInputTargets.find(i => i.dataset.paramKey === "root_hz")
            const baseHz = rootInput ? parseFloat(rootInput.value) : 261.63
            const actualHz = (baseHz * pitchRatio).toFixed(1)
            const centStr = `${centsDiff >= 0 ? "+" : ""}${centsDiff.toFixed(1)}¢`
            this.readoutTarget.textContent = `${this.seqRecording && !fromSequencer ? "🔴 " : ""}${ratioLabel} • ${actualHz}Hz (${centStr})`
        }

        this.swaraBtnTargets.forEach((btn) => {
            const btnSemi = parseInt(btn.dataset.semitone, 10)
            btn.setAttribute("aria-pressed", btnSemi === resolved.degree ? "true" : "false")
        })
    }

    playSwaraPad(e) {
        const semi = parseInt(e.currentTarget.dataset.semitone, 10) + (this.octaveShift * 12)
        const label = e.currentTarget.dataset.swara
        this.triggerSwaraSemitone(semi, 0.95, label, false, false)
    }

    bindKeyboardAndMidi() {
        this.onKeyDown = (e) => {
            if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName) || e.metaKey || e.ctrlKey || e.altKey) return

            if (e.code === "Escape") { this.stopAudio(); return }
            if (e.code === "KeyZ") {
                this.octaveShift = Math.max(-2, this.octaveShift - 1)
                if (this.hasReadoutTarget) this.readoutTarget.textContent = `Octave (Saptak): ${this.octaveShift >= 0 ? "+" : ""}${this.octaveShift}`
                return
            }
            if (e.code === "KeyX") {
                this.octaveShift = Math.min(2, this.octaveShift + 1)
                if (this.hasReadoutTarget) this.readoutTarget.textContent = `Octave (Saptak): ${this.octaveShift >= 0 ? "+" : ""}${this.octaveShift}`
                return
            }

            const mapped = KEYBOARD_SWARA_MAP[e.code]
            if (mapped && !e.repeat) {
                e.preventDefault()
                this.heldKeys.add(e.code)
                const semi = mapped.semi + (this.octaveShift * 12)
                this.triggerSwaraSemitone(semi, 0.92, mapped.swara, true, false)
            }
        }

        this.onKeyUp = (e) => {
            if (this.heldKeys.has(e.code)) {
                this.heldKeys.delete(e.code)
                if (this.heldKeys.size === 0) {
                    this.activeRecNote = null
                    this.workletNode?.port.postMessage({ type: "note_off" })
                }
            }
        }

        window.addEventListener("keydown", this.onKeyDown)
        window.addEventListener("keyup", this.onKeyUp)

        if (navigator.requestMIDIAccess) {
            navigator.requestMIDIAccess({ sysex: false }).then((midiAccess) => {
                const bindInputs = () => {
                    const inputs = Array.from(midiAccess.inputs.values())
                    inputs.forEach((input) => {
                        input.onmidimessage = (msg) => this.handleMidiMessage(msg)
                    })
                    if (this.hasMidiStatusTarget) {
                        this.midiStatusTarget.textContent = inputs.length > 0
                            ? `🎹 MIDI: ${inputs[0].name} (C4 = Sa)`
                            : "🎹 Keys: A-K (Z/X Oct, Esc Stop) • MIDI Ready"
                    }
                }
                bindInputs()
                midiAccess.onstatechange = bindInputs
            }).catch(() => {})
        }
    }

    handleMidiMessage(msg) {
        const [status, data1, data2] = msg.data
        const command = status & 0xf0

        if (command === 0x90 && data2 > 0) {
            const semitonesFromSa = data1 - this.midiRootNote
            const velocity = Math.max(0.2, data2 / 127.0)
            this.triggerSwaraSemitone(semitonesFromSa, velocity, null, true, false)
        } else if (command === 0x80 || (command === 0x90 && data2 === 0)) {
            this.activeRecNote = null
            this.workletNode?.port.postMessage({ type: "note_off" })
        } else if (command === 0xe0) {
            const bend14 = ((data2 << 7) | data1) - 8192
            this.pitchBendSemitones = (bend14 / 8192.0) * 2.0
            const pitchRatio = Math.pow(2.0, (this.currentSemitone + this.pitchBendSemitones) / 12.0)
            this.wasm?._synth_trigger_pluck?.(0.5, pitchRatio)
            this.workletNode?.port.postMessage({ type: "pitch_bend", pitchRatio })
        } else if (command === 0xb0 && data1 === 1) {
            this.wasm?._synth_set_param_value?.(1, data2 / 127.0)
        } else if (command === 0xb0 && data1 === 5) {
            this.wasm?._synth_set_param_value?.(4, (data2 / 127.0) * 1200.0)
        } else if (command === 0xb0 && data1 === 7) {
            this.wasm?._synth_set_param_value?.(5, (data2 / 127.0) * 1.5)
        }
    }

    setManualParam(e) {
        this.ensureAudioEngine()
        const input = e.currentTarget
        const idx = parseInt(input.dataset.paramIndex, 10)
        const val = parseFloat(input.value)
        if (!Number.isNaN(idx) && !Number.isNaN(val) && this.wasm?._synth_set_param_value) {
            this.wasm._synth_set_param_value(idx, val)
        }
    }

    spawnInlineCanvasInput(meta) {
        this.closeInlineInput()
        const c = this.canvasTarget
        const parent = c.parentElement
        if (getComputedStyle(parent).position === "static") parent.style.position = "relative"

        const isIntParam = (meta.key === "root_hz" || meta.key === "meend_ms")
        const input = document.createElement("input")
        input.type = "number"
        input.inputMode = "decimal"
        input.step = isIntParam ? "1" : "0.01"
        input.min = meta.min
        input.max = meta.max
        input.value = isIntParam ? Math.round(meta.value) : meta.value.toFixed(2)

        Object.assign(input.style, {
            position: "absolute",
            left: `${ c.offsetLeft + meta.x - 4 }px`,
            top: `${ c.offsetTop + meta.y - 2 }px`,
            width: `${ Math.max(64, meta.w + 8) }px`,
            height: "22px",
            fontSize: "11px",
            fontFamily: "monospace",
            fontWeight: "bold",
            textAlign: "center",
            backgroundColor: "var(--saanskara-bg-canvas)",
            color: "var(--saanskara-accent-primary)",
            border: "1.5px solid var(--saanskara-accent-primary)",
            borderRadius: "4px",
            outline: "none",
            zIndex: "50",
            boxShadow: "0 0 10px var(--saanskara-accent-primary)"
        })

        const commit = () => {
            const parsed = parseFloat(input.value)
            if (!Number.isNaN(parsed) && this.wasm?._synth_set_param_value) {
                this.wasm._synth_set_param_value(meta.index, parsed)
            }
            this.closeInlineInput()
        }

        input.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter") { ev.preventDefault(); commit() }
            if (ev.key === "Escape") { ev.preventDefault(); this.closeInlineInput() }
        })
        input.addEventListener("blur", commit)

        parent.appendChild(input)
        this.activeInlineInput = input
        requestAnimationFrame(() => { input.focus(); input.select() })
    }

    closeInlineInput() {
        if (this.activeInlineInput) {
            const el = this.activeInlineInput
            this.activeInlineInput = null
            el.remove()
        }
    }

    async toggleAudio() {
        await this.ensureAudioEngine()
        this.droneEnabled = !this.droneEnabled
        this.wasm?._synth_set_drone_active?.(this.droneEnabled ? 1 : 0)
        this.workletNode?.port.postMessage({ type: "drone", active: this.droneEnabled })
        this.updateAudioButtonUI()
    }

    async pluckNote() {
        await this.triggerSwaraSemitone(0, 1.0, "Sa", false, false)
    }

    async ensureAudioEngine() {
        if (!this.audioCtx) {
            this.masterBus = this.masterBus || getJykiMasterBus()
            const AudioContextClass = window.AudioContext || window.webkitAudioContext
            if (this.masterBus) {
                this.audioCtx = this.masterBus.ensureContext()
                this.ownsAudioCtx = false
            } else {
                this.audioCtx = new AudioContextClass({ latencyHint: "interactive", sampleRate: 48000 })
                this.ownsAudioCtx = true
            }

            const blob = new Blob([SAANSKARA_WORKLET_SOURCE], { type: "application/javascript" })
            const workletUrl = URL.createObjectURL(blob)

            this.workletReady = this.audioCtx.audioWorklet.addModule(workletUrl).then(() => {
                URL.revokeObjectURL(workletUrl)
                this.workletNode = new AudioWorkletNode(this.audioCtx, "saanskara-sitar-processor", {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [2]
                })
                if (this.masterBus) {
                    this.masterBus.connectNode(this.workletNode, "studio")
                } else {
                    this.workletNode.connect(this.audioCtx.destination)
                }
                this.workletNode.port.onmessage = (e) => {
                    if (e.data?.type === "wav_chunk" && this.isRecordingWav) {
                        this.wavChunks.push(e.data.samples)
                    }
                }
                this.workletNode.port.postMessage({ type: "drone", active: this.droneEnabled })
            })
        }

        if (this.workletReady) await this.workletReady
        if (this.audioCtx.state === "suspended") {
            await this.audioCtx.resume()
        }
        this.updateAudioButtonUI()
    }

    updateAudioButtonUI() {
        if (!this.hasAudioBtnTarget) return
        this.audioBtnTarget.textContent = this.droneEnabled ? "🔊 Drone: ON" : "🔇 Drone: OFF"
        this.audioBtnTarget.setAttribute("aria-pressed", this.droneEnabled ? "true" : "false")
    }

    loadWasmScript(src) {
        return new Promise((resolve, reject) => {
            if (window.createSaanskaraSynthModule) return resolve()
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
        if (this.wasm) {
            this.wasm._imgui_set_canvas_size(Math.round(rect.width), Math.round(rect.height))
        }
    }

    bindMultiTouchEvents() {
        const c = this.canvasTarget
        c.style.touchAction = "none"
        c.style.userSelect = "none"
        c.style.webkitUserSelect = "none"

        this.boundResize = () => this.resizeCanvas()
        window.addEventListener("resize", this.boundResize)

        c.addEventListener("pointerdown", (e) => {
            e.preventDefault()
            this.ensureAudioEngine()
            c.setPointerCapture(e.pointerId)
            const r = c.getBoundingClientRect()
            this.wasm._synth_pointer_down(e.pointerId, e.clientX - r.left, e.clientY - r.top)
        }, { passive: false })

        c.addEventListener("pointermove", (e) => {
            e.preventDefault()
            const r = c.getBoundingClientRect()
            this.wasm._synth_pointer_move(e.pointerId, e.clientX - r.left, e.clientY - r.top)
        }, { passive: false })

        const endTouch = (e) => {
            this.wasm._synth_pointer_up(e.pointerId)
        }
        c.addEventListener("pointerup", endTouch)
        c.addEventListener("pointercancel", endTouch)
    }

    syncRagaThemeToImGui() {
        if (!this.wasm) return
        const styles = getComputedStyle(document.documentElement)
        const parseHex = (varName, fallback) => {
            const raw = styles.getPropertyValue(varName).trim().replace("#", "")
            return parseInt(raw.length === 6 ? raw : fallback, 16)
        }

        this.wasm._imgui_apply_raga_theme(
            parseHex("--saanskara-bg-canvas", "090d16"),
            parseHex("--saanskara-bg-surface", "111827"),
            parseHex("--saanskara-bg-panel", "1e293b"),
            parseHex("--saanskara-accent-primary", "f59e0b"),
            parseHex("--saanskara-accent-alert", "e11d48"),
            parseHex("--saanskara-text-main", "f8fafc")
        )
    }

    observeThemeChanges() {
        this.themeObserver = new MutationObserver(() => this.syncRagaThemeToImGui())
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme"]
        })
    }

    disconnect() {
        this.isDisconnected = true
        if (this.seqRafId) cancelAnimationFrame(this.seqRafId)
        if (this.boundResize) {
            window.removeEventListener("resize", this.boundResize)
            this.boundResize = null
        }
        window.removeEventListener("keydown", this.onKeyDown)
        window.removeEventListener("keyup", this.onKeyUp)
        this.closeInlineInput()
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
        if (this.ownsAudioCtx) {
            this.audioCtx?.close()
        }
    }
}