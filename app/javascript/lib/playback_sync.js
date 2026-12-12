// app/javascript/lib/playback_sync.js
// Pure multi-creator Playback Sync / Individual Mode helpers, drift-compensated
// playhead projection, and Main DSP / Master Out parameter sanitization.

export const DEFAULT_MAIN_DSP = Object.freeze({
  enabled: true,
  muted: false,
  hpf_hz: 20.0,
  lpf_hz: 20000.0,
  drive: 0.0,
  comp_threshold_db: -12.0,
  comp_ratio: 3.0,
  limiter_ceiling_db: -0.3
})

export function normalizePlaybackMode(mode) {
  return String(mode || "").toLowerCase() === "individual" ? "individual" : "sync"
}

export function shouldBroadcastTransport(playbackMode) {
  return normalizePlaybackMode(playbackMode) === "sync"
}

export function shouldApplyRemoteTransport(playbackMode) {
  return normalizePlaybackMode(playbackMode) === "sync"
}

export function isSyncedWithProjectMasterOut({ masterAudioSync = true, mainDspSynced = true } = {}) {
  return Boolean(masterAudioSync && mainDspSynced)
}

export function computeSyncedPlayheadBar({
  playheadBar = 1.0,
  playing = false,
  bpm = 128.0,
  beatsPerBar = 4,
  sentAtMs = 0,
  nowMs = Date.now(),
  loopEnabled = false,
  loopStartBar = 1.0,
  loopEndBar = 9.0
} = {}) {
  const baseBar = Math.max(1.0, Number(playheadBar) || 1.0)
  if (!playing) return Number(baseBar.toFixed(4))

  const sent = Number(sentAtMs) || 0
  const now = Number(nowMs) || 0
  if (sent <= 0 || now <= sent) return Number(baseBar.toFixed(4))

  const elapsedSec = Math.max(0, Math.min(30, (now - sent) / 1000.0))
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 128.0))
  const safeBeatsPerBar = Math.max(1, Number(beatsPerBar) || 4)
  const barsPerSec = (safeBpm / 60.0) / safeBeatsPerBar
  let projected = baseBar + elapsedSec * barsPerSec

  const loopStart = Math.max(1.0, Number(loopStartBar) || 1.0)
  const loopEnd = Number(loopEndBar) || 0
  if (loopEnabled && loopEnd > loopStart && baseBar < loopEnd && projected >= loopEnd) {
    const span = loopEnd - loopStart
    projected = loopStart + ((projected - loopStart) % span)
  }

  return Number(Math.max(1.0, projected).toFixed(4))
}

export function computeSyncedTick({
  currentTick = 0,
  playing = false,
  bpm = 124.0,
  ppqn = 960,
  totalTicks = 30720,
  sentAtMs = 0,
  nowMs = Date.now(),
  loopEnabled = true
} = {}) {
  const baseTick = Math.max(0, Number(currentTick) || 0)
  const maxTicks = Math.max(1, Number(totalTicks) || 30720)
  if (!playing) return Math.round(Math.min(maxTicks, baseTick))

  const sent = Number(sentAtMs) || 0
  const now = Number(nowMs) || 0
  if (sent <= 0 || now <= sent) return Math.round(Math.min(maxTicks, baseTick))

  const elapsedSec = Math.max(0, Math.min(30, (now - sent) / 1000.0))
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 124.0))
  const safePpqn = Math.max(1, Number(ppqn) || 960)
  const ticksPerSec = (safeBpm / 60.0) * safePpqn
  let projected = baseTick + elapsedSec * ticksPerSec

  if (loopEnabled && maxTicks > 0) {
    projected = projected % maxTicks
  } else {
    projected = Math.min(maxTicks, projected)
  }

  return Math.round(Math.max(0, projected))
}

export function sanitizeMainDspConfig(raw, base = DEFAULT_MAIN_DSP) {
  const src = raw && typeof raw === "object" ? raw : {}
  const fallback = base && typeof base === "object" ? { ...DEFAULT_MAIN_DSP, ...base } : { ...DEFAULT_MAIN_DSP }

  const clampNum = (val, min, max, decimals, def) => {
    const n = Number(val)
    if (!Number.isFinite(n)) return def
    const clamped = Math.max(min, Math.min(max, n))
    const factor = Math.pow(10, decimals)
    return Math.round(clamped * factor) / factor
  }

  return {
    enabled: "enabled" in src ? Boolean(src.enabled) : Boolean(fallback.enabled),
    muted: "muted" in src ? Boolean(src.muted) : Boolean(fallback.muted),
    hpf_hz: "hpf_hz" in src ? clampNum(src.hpf_hz, 20.0, 400.0, 1, fallback.hpf_hz) : fallback.hpf_hz,
    lpf_hz: "lpf_hz" in src ? clampNum(src.lpf_hz, 1000.0, 20000.0, 1, fallback.lpf_hz) : fallback.lpf_hz,
    drive: "drive" in src ? clampNum(src.drive, 0.0, 1.0, 3, fallback.drive) : fallback.drive,
    comp_threshold_db: "comp_threshold_db" in src
      ? clampNum(src.comp_threshold_db, -40.0, 0.0, 1, fallback.comp_threshold_db)
      : fallback.comp_threshold_db,
    comp_ratio: "comp_ratio" in src
      ? clampNum(src.comp_ratio, 1.0, 20.0, 2, fallback.comp_ratio)
      : fallback.comp_ratio,
    limiter_ceiling_db: "limiter_ceiling_db" in src
      ? clampNum(src.limiter_ceiling_db, -6.0, 0.0, 2, fallback.limiter_ceiling_db)
      : fallback.limiter_ceiling_db
  }
}

export function formatPeerSyncSummary(peersCollection) {
  const peers = peersCollection instanceof Map
    ? Array.from(peersCollection.values())
    : (Array.isArray(peersCollection) ? peersCollection : [])

  let syncedPeers = 0
  let individualPeers = 0
  let masterOutSyncedPeers = 0

  peers.forEach((peer) => {
    if (!peer || typeof peer !== "object") return
    const mode = normalizePlaybackMode(peer.playback_mode)
    if (mode === "individual") individualPeers += 1
    else syncedPeers += 1

    const masterOutSynced = peer.master_out_synced !== false && peer.main_dsp_synced !== false
    if (masterOutSynced) masterOutSyncedPeers += 1
  })

  return {
    totalPeers: peers.length,
    syncedPeers,
    individualPeers,
    masterOutSyncedPeers
  }
}
