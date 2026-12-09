// Web Audio Timeline Playback Engine, Active Storage Sample Decoder,
// Standard MIDI File Polyphonic Synth & Sample-Accurate Metronome

import {
  extractWaveformPeaks,
  parseMidiArrayBuffer,
  evaluateAutomationAtBar,
  barToSeconds,
  secondsToBars,
  computeAbletonLoopLayout
} from "lib/timeline_geometry"

export class TimelineAudioEngine {
  constructor() {
    this.audioCtx = null
    this.ownsAudioCtx = false
    this.masterGain = null
    this.audioAssetCache = new Map() // url -> Promise<{ buffer, peaks, durationSec }>
    this.midiAssetCache = new Map()  // url -> Promise<{ notes, durationBars, minPitch, maxPitch }>
    this.activeSources = new Set()
    this.scheduledClips = new Map()  // clipId -> { source, gainNode, panNode, trackId }
    this.lastScheduledBar = null
    this.lastMetronomeBeatIndex = -1
    this.auditionState = null
  }

  ensureContext() {
    const AudioCtx = typeof window !== "undefined" ? (window.AudioContext || window.webkitAudioContext) : null
    if (!AudioCtx) return null
    if (!this.audioCtx) {
      try {
        if (typeof window !== "undefined" && window.JykiMasterBus) {
          this.audioCtx = window.JykiMasterBus.ensureContext()
          this.ownsAudioCtx = false
        } else {
          this.audioCtx = new AudioCtx({ latencyHint: "interactive" })
          this.ownsAudioCtx = true
        }
        if (!this.audioCtx) return null
        this.masterGain = this.audioCtx.createGain()
        this.masterGain.gain.value = 0.85
        if (typeof window !== "undefined" && window.JykiMasterBus) {
          window.JykiMasterBus.connectNode(this.masterGain, "workstation")
        } else {
          this.masterGain.connect(this.audioCtx.destination)
        }
      } catch (_e) {
        return null
      }
    }
    if (this.audioCtx.state === "suspended") {
      this.audioCtx.resume().catch(() => {})
    }
    return this.audioCtx
  }

  dbToLinear(db) {
    const clamped = Math.max(-36, Math.min(12, Number(db) || 0))
    if (clamped <= -35.5) return 0.0
    return Math.pow(10, clamped / 20)
  }

  registerAudioAsset(url, asset) {
    if (!url || !asset) return
    this.audioAssetCache.set(url, Promise.resolve(asset))
  }

  async loadAudioAsset(url) {
    if (!url) return null
    if (this.audioAssetCache.has(url)) return this.audioAssetCache.get(url)

    const promise = (async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin" })
        if (!res.ok) return null
        const arrayBuf = await res.arrayBuffer()
        const ctx = this.ensureContext()
        if (!ctx) return null
        const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0))
        const peaks = extractWaveformPeaks(audioBuffer, 256)
        return {
          buffer: audioBuffer,
          peaks,
          durationSec: audioBuffer.duration
        }
      } catch (_e) {
        return null
      }
    })()

    this.audioAssetCache.set(url, promise)
    return promise
  }

  async loadMidiAsset(url, beatsPerBar = 4) {
    if (!url) return null
    if (this.midiAssetCache.has(url)) return this.midiAssetCache.get(url)

    const promise = (async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin" })
        if (!res.ok) return null
        const arrayBuf = await res.arrayBuffer()
        return parseMidiArrayBuffer(arrayBuf, beatsPerBar)
      } catch (_e) {
        return null
      }
    })()

    this.midiAssetCache.set(url, promise)
    return promise
  }

  async auditionSample(url, kind = "audio", bpm = 128, beatsPerBar = 4) {
    if (this.auditionState && this.auditionState.url === url) {
      this.stopAudition()
      return { playing: false }
    }
    this.stopAudition()

    const ctx = this.ensureContext()
    if (!ctx || !url) return { playing: false }

    if (kind === "midi") {
      const parsed = await this.loadMidiAsset(url, beatsPerBar)
      if (!parsed || !parsed.notes.length) return { playing: false }
      const now = ctx.currentTime + 0.02
      const secPerBeat = 60.0 / Math.max(40, bpm)
      const timers = []
      const previewNotes = parsed.notes.slice(0, 64)
      previewNotes.forEach((note) => {
        const startAt = now + note.startBeat * secPerBeat
        const dur = Math.max(0.08, Math.min(2.0, note.durationBeats * secPerBeat))
        this.triggerMidiVoice(ctx, startAt, note.pitch, dur, note.velocity * 0.55, 0)
      })
      const totalMs = Math.min(6000, parsed.durationBars * beatsPerBar * secPerBeat * 1000 + 250)
      const endTimer = setTimeout(() => {
        if (this.auditionState?.url === url) this.auditionState = null
      }, totalMs)
      timers.push(endTimer)
      this.auditionState = { url, kind: "midi", timers }
      return { playing: true }
    }

    const asset = await this.loadAudioAsset(url)
    if (!asset || !asset.buffer) return { playing: false }

    const src = ctx.createBufferSource()
    const gain = ctx.createGain()
    src.buffer = asset.buffer
    gain.gain.value = 0.85
    src.connect(gain)
    gain.connect(this.masterGain)
    src.onended = () => {
      if (this.auditionState?.source === src) {
        this.auditionState = null
      }
    }
    src.start()
    this.auditionState = { url, kind: "audio", source: src, gain }
    return { playing: true }
  }

  stopAudition() {
    if (!this.auditionState) return
    try {
      this.auditionState.source?.stop()
      this.auditionState.source?.disconnect()
    } catch (_e) {
      // Ignore already stopped source
    }
    if (Array.isArray(this.auditionState.timers)) {
      this.auditionState.timers.forEach((t) => clearTimeout(t))
    }
    this.auditionState = null
  }

  stopAllPlayback() {
    this.scheduledClips.forEach((entry) => {
      try {
        entry.source.stop()
        entry.source.disconnect()
        entry.gainNode?.disconnect()
        entry.panNode?.disconnect()
      } catch (_e) {
        // Ignore stopped nodes
      }
    })
    this.scheduledClips.clear()

    this.activeSources.forEach((node) => {
      try {
        node.stop()
        node.disconnect()
      } catch (_e) {
        // Ignore stopped nodes
      }
    })
    this.activeSources.clear()
    this.lastScheduledBar = null
    this.lastMetronomeBeatIndex = -1
  }

  syncPlayback(params) {
    const {
      playing,
      playheadBar,
      prevBar,
      bpm,
      beatsPerBar,
      tracks,
      autoLanes,
      metronomeEnabled
    } = params

    if (!playing) {
      if (this.scheduledClips.size > 0 || this.lastScheduledBar !== null) {
        this.stopAllPlayback()
      }
      return
    }

    const ctx = this.ensureContext()
    if (!ctx) return

    const anySoloed = tracks.some((t) => t.soloed)
    const now = ctx.currentTime

    // Detect jump / loop wrap -> reset active clips so audio restarts cleanly at new cursor
    const jumped =
      this.lastScheduledBar !== null &&
      (playheadBar < this.lastScheduledBar - 0.02 || Math.abs(playheadBar - this.lastScheduledBar) > 0.75)

    if (jumped) {
      this.stopAllPlayback()
    }

    // 1. Optional Metronome Click Track
    if (metronomeEnabled) {
      const totalBeatFloat = (playheadBar - 1.0) * beatsPerBar
      const beatIdx = Math.floor(totalBeatFloat)
      if (beatIdx >= 0 && beatIdx !== this.lastMetronomeBeatIndex) {
        this.lastMetronomeBeatIndex = beatIdx
        const isDownbeat = beatIdx % beatsPerBar === 0
        this.triggerMetronomeClick(ctx, now + 0.005, isDownbeat)
      }
    } else {
      this.lastMetronomeBeatIndex = -1
    }

    // 2. Schedule Audio & MIDI Clips across active tracks
    const activeClipIds = new Set()
    const windowStartBar = prevBar !== null && !jumped ? Math.min(prevBar, playheadBar) : playheadBar

    tracks.forEach((track) => {
      const trackAudible = !track.muted && (!anySoloed || Boolean(track.soloed))
      const trackGainLinear = this.dbToLinear(track.gainDb || 0)
      const autoMul = autoLanes && Array.isArray(track.automation) && track.automation.length > 0
        ? Math.max(0.05, evaluateAutomationAtBar(track.automation, playheadBar) * 1.35)
        : 1.0
      const panValue = Math.max(-1, Math.min(1, (track.pan || 0) / 50))

      ;(track.clips || []).forEach((clip) => {
        const clipEnd = clip.startBar + clip.lengthBars
        const isWithinClip = playheadBar >= clip.startBar && playheadBar < clipEnd
        if (!isWithinClip || clip.muted || !trackAudible) return

        activeClipIds.add(clip.id)
        const clipLinearGain = trackGainLinear * this.dbToLinear(clip.gainDb || 0) * autoMul

        // Calculate clip fade envelope multiplier at current playheadBar
        let fadeMul = 1.0
        const relBar = playheadBar - clip.startBar
        if ((clip.fadeInBars || 0) > 0.005 && relBar < clip.fadeInBars) {
          fadeMul *= Math.max(0.001, relBar / clip.fadeInBars)
        }
        const remBar = clipEnd - playheadBar
        if ((clip.fadeOutBars || 0) > 0.005 && remBar < clip.fadeOutBars) {
          fadeMul *= Math.max(0.001, remBar / clip.fadeOutBars)
        }

        // Update already-playing audio clip's live gain & pan smoothly
        const running = this.scheduledClips.get(clip.id)
        if (running) {
          running.gainNode.gain.setTargetAtTime(clipLinearGain * fadeMul, now, 0.015)
          if (running.panNode) {
            running.panNode.pan.setTargetAtTime(panValue, now, 0.015)
          }
          return
        }

        const clipKind = clip.kind || track.kind || "audio"
        if (clipKind === "midi") {
          this.scheduleMidiNotesInWindow(ctx, clip, windowStartBar, playheadBar, bpm, beatsPerBar, clipLinearGain * fadeMul, panValue)
        } else if (clip.audioBuffer) {
          this.startAudioClip(ctx, clip, playheadBar, bpm, beatsPerBar, clipLinearGain * fadeMul, panValue)
        }
      })
    })

    // Stop any audio clip whose playhead exited or got muted
    this.scheduledClips.forEach((entry, clipId) => {
      if (!activeClipIds.has(clipId)) {
        try {
          entry.gainNode.gain.setTargetAtTime(0.0, now, 0.01)
          entry.source.stop(now + 0.04)
        } catch (_e) {
          // Ignore
        }
        this.scheduledClips.delete(clipId)
      }
    })

    this.lastScheduledBar = playheadBar
  }

  startAudioClip(ctx, clip, playheadBar, bpm, beatsPerBar, initialGain, panValue) {
    const buffer = clip.audioBuffer
    if (!buffer) return

    const loopLayout = computeAbletonLoopLayout(clip)
    const shouldLoop = loopLayout.isLooping && buffer.duration > 0.05
    const offsetBars = (playheadBar - clip.startBar) + (clip.sourceOffsetBars || 0)
    let offsetSec = barToSeconds(1.0 + offsetBars, bpm, beatsPerBar)
    const remainingBars = Math.max(0.01, (clip.startBar + clip.lengthBars) - playheadBar)
    const remainingSec = barToSeconds(1.0 + remainingBars, bpm, beatsPerBar)

    if (shouldLoop) {
      offsetSec = offsetSec % buffer.duration
    } else if (offsetSec >= buffer.duration) {
      return
    }

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = shouldLoop
    if (source.loop) {
      source.loopStart = 0
      source.loopEnd = buffer.duration
    }

    const gainNode = ctx.createGain()
    gainNode.gain.setValueAtTime(Math.max(0.0001, initialGain), ctx.currentTime)

    let panNode = null
    if (typeof ctx.createStereoPanner === "function") {
      panNode = ctx.createStereoPanner()
      panNode.pan.setValueAtTime(panValue, ctx.currentTime)
      source.connect(gainNode)
      gainNode.connect(panNode)
      panNode.connect(this.masterGain)
    } else {
      source.connect(gainNode)
      gainNode.connect(this.masterGain)
    }

    source.onended = () => {
      if (this.scheduledClips.get(clip.id)?.source === source) {
        this.scheduledClips.delete(clip.id)
      }
    }

    const playDuration = source.loop ? remainingSec : Math.min(remainingSec, Math.max(0.01, buffer.duration - offsetSec))
    source.start(ctx.currentTime, offsetSec, playDuration)
    this.scheduledClips.set(clip.id, { source, gainNode, panNode })
  }

  scheduleMidiNotesInWindow(ctx, clip, windowStartBar, windowEndBar, bpm, beatsPerBar, gainLinear, panValue) {
    const notes = Array.isArray(clip.midiNotes) && clip.midiNotes.length > 0 ? clip.midiNotes : null
    if (!notes) return

    const offsetBeats = (clip.sourceOffsetBars || 0) * beatsPerBar
    const relStartBeats = (windowStartBar - clip.startBar) * beatsPerBar + offsetBeats
    const relEndBeats = (windowEndBar - clip.startBar) * beatsPerBar + offsetBeats
    if (relEndBeats <= relStartBeats) return

    const loopLayout = computeAbletonLoopLayout(clip)
    const naturalBeats = Math.max(beatsPerBar * 0.25, loopLayout.naturalBars * beatsPerBar)
    const secPerBeat = 60.0 / Math.max(40, bpm)
    const now = ctx.currentTime

    const startCycle = loopLayout.isLooping ? Math.floor(Math.max(0, relStartBeats) / naturalBeats) : 0
    const endCycle = loopLayout.isLooping ? Math.floor(Math.max(0, relEndBeats) / naturalBeats) : 0

    for (let cycle = startCycle; cycle <= endCycle; cycle++) {
      const cycleBase = cycle * naturalBeats
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i]
        const noteBeat = cycleBase + n.startBeat
        if (noteBeat >= relStartBeats && noteBeat < relEndBeats) {
          const delaySec = Math.max(0, (noteBeat - relStartBeats) * secPerBeat)
          const durSec = Math.max(0.06, Math.min(2.5, n.durationBeats * secPerBeat))
          const vel = (n.velocity || 0.75) * Math.min(1.0, gainLinear * 0.45)
          this.triggerMidiVoice(ctx, now + delaySec, n.pitch, durSec, vel, panValue)
        }
      }
    }
  }

  triggerMidiVoice(ctx, startTime, midiPitch, durationSec, volume, panValue = 0) {
    const freq = 440 * Math.pow(2, (midiPitch - 69) / 12)
    const osc = ctx.createOscillator()
    const filter = ctx.createBiquadFilter()
    const env = ctx.createGain()

    osc.type = "triangle"
    osc.frequency.setValueAtTime(freq, startTime)

    filter.type = "lowpass"
    filter.frequency.setValueAtTime(Math.min(6000, freq * 4.5), startTime)
    filter.Q.value = 1.4

    const peak = Math.max(0.001, Math.min(0.65, volume))
    env.gain.setValueAtTime(0.0001, startTime)
    env.gain.exponentialRampToValueAtTime(peak, startTime + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec + 0.06)

    osc.connect(filter)
    filter.connect(env)

    if (typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner()
      panner.pan.setValueAtTime(panValue, startTime)
      env.connect(panner)
      panner.connect(this.masterGain)
    } else {
      env.connect(this.masterGain)
    }

    this.activeSources.add(osc)
    osc.onended = () => {
      this.activeSources.delete(osc)
      try {
        osc.disconnect()
        filter.disconnect()
        env.disconnect()
      } catch (_e) {
        // Ignore
      }
    }

    osc.start(startTime)
    osc.stop(startTime + durationSec + 0.08)
  }

  triggerMetronomeClick(ctx, startTime, isDownbeat) {
    const osc = ctx.createOscillator()
    const env = ctx.createGain()
    osc.type = "sine"
    osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, startTime)

    env.gain.setValueAtTime(0.0001, startTime)
    env.gain.exponentialRampToValueAtTime(isDownbeat ? 0.24 : 0.14, startTime + 0.003)
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.045)

    osc.connect(env)
    env.connect(this.masterGain)
    this.activeSources.add(osc)
    osc.onended = () => {
      this.activeSources.delete(osc)
      try {
        osc.disconnect()
        env.disconnect()
      } catch (_e) {
        // Ignore
      }
    }

    osc.start(startTime)
    osc.stop(startTime + 0.05)
  }

  computeNaturalLengthBars(durationSec, bpm, beatsPerBar) {
    const bars = secondsToBars(durationSec, bpm, beatsPerBar)
    return Math.max(0.25, Number(bars.toFixed(4)))
  }

  destroy() {
    this.stopAudition()
    this.stopAllPlayback()
    if (this.masterGain) {
      try {
        this.masterGain.disconnect()
      } catch (_e) {
        // Ignore
      }
      this.masterGain = null
    }
    if (this.audioCtx && this.ownsAudioCtx) {
      try {
        this.audioCtx.close()
      } catch (_e) {
        // Ignore
      }
    }
    this.audioCtx = null
    this.ownsAudioCtx = false
  }
}
