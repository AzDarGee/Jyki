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

const { HybridLogicalClock } = await import("lib/crdt_clock")

test("HybridLogicalClock uses 4-digit lowercase hex counters matching Ruby CrdtSyncEngine", () => {
  const clock = new HybridLogicalClock("node_alpha")
  let last = null
  for (let i = 0; i < 12; i++) {
    const cur = clock.now(1762809123000)
    if (last) {
      assert.equal(HybridLogicalClock.compare(cur, last), 1, `${cur} should sort after ${last}`)
    }
    last = cur
  }

  // 12th call at same wallMs => counter = 11 => "000b" in hex
  assert.equal(last, "1762809123000-000b-node_alpha")

  const parsed = HybridLogicalClock.parse("1762809123000-000a-node_beta")
  assert.equal(parsed.wallMs, 1762809123000)
  assert.equal(parsed.counter, 10)
  assert.equal(parsed.nodeId, "node_beta")

  // Counter 0x000a (10) must sort strictly AFTER 0x0009 (9)
  assert.equal(
    HybridLogicalClock.compare("1762809123000-000a-node_a", "1762809123000-0009-node_z"),
    1
  )

  // Receiving a hex remote HLC advances the local clock past it
  const next = clock.receive("1762809123000-000f-node_beta", 1762809123000)
  assert.equal(next, "1762809123000-0010-node_alpha")
})

test("HybridLogicalClock.mergeJsonbField merges nested keys via per-leaf HLC watermarks", () => {
  const project = {
    settings_jsonb: {
      timeline: { loop_enabled: true, snap_enabled: true },
      studio_note: { content: "Initial" }
    },
    state_jsonb: { hlc: {} }
  }

  // Record a newer watermark on timeline.loop_enabled
  HybridLogicalClock.recordJsonbWatermarks(
    project,
    "settings_jsonb",
    { timeline: { loop_enabled: false } },
    "1762809150000-0002-node_a",
    "aria"
  )
  project.settings_jsonb.timeline.loop_enabled = false

  // Incoming older delta tries to overwrite loop_enabled AND update sibling metronome_enabled
  const accepted = HybridLogicalClock.mergeJsonbField(
    project,
    "settings_jsonb",
    {
      timeline: { loop_enabled: true, metronome_enabled: true },
      studio_note: { content: "Synced note" }
    },
    "1762809149000-0001-node_b",
    "devon"
  )

  assert.equal(project.settings_jsonb.timeline.loop_enabled, false)
  assert.equal(project.settings_jsonb.timeline.metronome_enabled, true)
  assert.equal(project.settings_jsonb.studio_note.content, "Synced note")
  assert.equal(accepted.timeline.loop_enabled, undefined)
  assert.equal(accepted.timeline.metronome_enabled, true)
  assert.equal(accepted.studio_note.content, "Synced note")
})
