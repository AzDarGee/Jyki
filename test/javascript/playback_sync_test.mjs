import test from "node:test"
import assert from "node:assert/strict"
import { register } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"

const libDirUrl = pathToFileURL(path.resolve("app/javascript/lib")).href + "/"
const loaderCode = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("lib/")) {
    const file = specifier.slice(4) + ".js"
    return { shortCircuit: true, url: new URL(file, ${JSON.stringify(libDirUrl)}).href }
  }
  return nextResolve(specifier, context)
}
`
register("data:text/javascript," + encodeURIComponent(loaderCode))

const {
  DEFAULT_MAIN_DSP,
  normalizePlaybackMode,
  shouldBroadcastTransport,
  shouldApplyRemoteTransport,
  isSyncedWithProjectMasterOut,
  computeSyncedPlayheadBar,
  computeSyncedTick,
  sanitizeMainDspConfig,
  formatPeerSyncSummary
} = await import("lib/playback_sync")

test("normalizePlaybackMode and transport sync gating separate sync vs individual mode", () => {
  assert.equal(normalizePlaybackMode("sync"), "sync")
  assert.equal(normalizePlaybackMode("individual"), "individual")
  assert.equal(normalizePlaybackMode("INVALID"), "sync")
  assert.equal(normalizePlaybackMode(null), "sync")

  assert.equal(shouldBroadcastTransport("sync"), true)
  assert.equal(shouldApplyRemoteTransport("sync"), true)
  assert.equal(shouldBroadcastTransport("individual"), false)
  assert.equal(shouldApplyRemoteTransport("individual"), false)
})

test("isSyncedWithProjectMasterOut requires both project master out sync and main DSP sync", () => {
  assert.equal(isSyncedWithProjectMasterOut({ masterAudioSync: true, mainDspSynced: true }), true)
  assert.equal(isSyncedWithProjectMasterOut({ masterAudioSync: false, mainDspSynced: true }), false)
  assert.equal(isSyncedWithProjectMasterOut({ masterAudioSync: true, mainDspSynced: false }), false)
  assert.equal(isSyncedWithProjectMasterOut({ masterAudioSync: false, mainDspSynced: false }), false)
})

test("computeSyncedPlayheadBar projects live playhead with drift compensation and loop wrap", () => {
  // Paused transport returns exact bar
  assert.equal(
    computeSyncedPlayheadBar({
      playheadBar: 4.5,
      playing: false,
      bpm: 120,
      beatsPerBar: 4,
      sentAtMs: 1000,
      nowMs: 3000
    }),
    4.5
  )

  // Playing at 120 BPM (4/4 -> 0.5 bars/sec) for 2 seconds advances 1.0 bar
  assert.equal(
    computeSyncedPlayheadBar({
      playheadBar: 3.0,
      playing: true,
      bpm: 120,
      beatsPerBar: 4,
      sentAtMs: 1000,
      nowMs: 3000,
      loopEnabled: false
    }),
    4.0
  )

  // Loop wrapping across [1.0, 5.0): bar 4.5 + 1.0 bar -> wraps to 1.5
  assert.equal(
    computeSyncedPlayheadBar({
      playheadBar: 4.5,
      playing: true,
      bpm: 120,
      beatsPerBar: 4,
      sentAtMs: 1000,
      nowMs: 3000,
      loopEnabled: true,
      loopStartBar: 1.0,
      loopEndBar: 5.0
    }),
    1.5
  )
})

test("computeSyncedTick projects live 960-PPQN Studio playhead with loop wrap", () => {
  // 120 BPM = 2 beats/sec = 1920 ticks/sec -> +0.5s = +960 ticks
  assert.equal(
    computeSyncedTick({
      currentTick: 1920,
      playing: true,
      bpm: 120,
      ppqn: 960,
      totalTicks: 30720,
      sentAtMs: 1000,
      nowMs: 1500,
      loopEnabled: true
    }),
    2880
  )

  // Loop wrap around totalTicks
  assert.equal(
    computeSyncedTick({
      currentTick: 30240,
      playing: true,
      bpm: 120,
      ppqn: 960,
      totalTicks: 30720,
      sentAtMs: 1000,
      nowMs: 1500,
      loopEnabled: true
    }),
    480
  )
})

test("sanitizeMainDspConfig clamps parameters safely and preserves defaults", () => {
  const clean = sanitizeMainDspConfig({
    enabled: false,
    muted: true,
    hpf_hz: 999,
    lpf_hz: 50,
    low_shelf_db: 24,
    mid_peak_db: -30,
    mid_peak_hz: 9000,
    mid_peak_q: 12,
    high_shelf_db: 18,
    drive: 2.5,
    stereo_width: 4.0,
    comp_threshold_db: -90,
    comp_ratio: 50,
    comp_attack_ms: 0.05,
    comp_release_ms: 5000,
    makeup_gain_db: 25,
    limiter_ceiling_db: 4,
    preset: "Warm_Tape!!"
  })

  assert.equal(clean.enabled, false)
  assert.equal(clean.muted, true)
  assert.equal(clean.hpf_hz, 400)
  assert.equal(clean.lpf_hz, 1000)
  assert.equal(clean.low_shelf_db, 12)
  assert.equal(clean.mid_peak_db, -12)
  assert.equal(clean.mid_peak_hz, 6000)
  assert.equal(clean.mid_peak_q, 6)
  assert.equal(clean.high_shelf_db, 12)
  assert.equal(clean.drive, 1)
  assert.equal(clean.stereo_width, 2)
  assert.equal(clean.comp_threshold_db, -40)
  assert.equal(clean.comp_ratio, 20)
  assert.equal(clean.comp_attack_ms, 0.5)
  assert.equal(clean.comp_release_ms, 1000)
  assert.equal(clean.makeup_gain_db, 12)
  assert.equal(clean.limiter_ceiling_db, 0)
  assert.equal(clean.preset, "warm_tape")

  const defaults = sanitizeMainDspConfig({})
  assert.deepEqual(defaults, DEFAULT_MAIN_DSP)
})

test("formatPeerSyncSummary counts synced, individual, and master-out synced creators", () => {
  const peers = new Map([
    [ "node_a", { playback_mode: "sync", master_out_synced: true } ],
    [ "node_b", { playback_mode: "individual", master_out_synced: true } ],
    [ "node_c", { playback_mode: "individual", master_out_synced: false } ]
  ])

  const summary = formatPeerSyncSummary(peers)
  assert.deepEqual(summary, {
    totalPeers: 3,
    syncedPeers: 1,
    individualPeers: 2,
    masterOutSyncedPeers: 2
  })
})
