import { Controller } from "@hotwired/stimulus"
import { HybridLogicalClock } from "lib/crdt_clock"

// Controls the Dockable Right-Side Utility Sidebar (#jyki_right_sidebar) and
// the 5-button Far-Right Vertical Icon Rail, with real-time ActionCable CRDT sync for
// Chat/DM messages, CRDT Branches, and Studio Notes & Patch Scratchpad.
export default class extends Controller {
  static targets = [
    "dockPanel",
    "dockToggleButton",
    "dockToggleIcon",
    "railButton",
    "toolPanel",
    "chatSubmodeButton",
    "dmCollaboratorBar",
    "dmRecipientPill",
    "chatMessagesList",
    "chatRoomTypeInput",
    "chatRecipientInput",
    "chatBodyInput",
    "branchNameInput",
    "branchMessageInput",
    "roundtripSyncReadout",
    "crdtNodeIdInput",
    "noteTuningSelect",
    "noteContentInput"
  ]

  initialize() {
    this.isDockedOpen = true
    this.activeTool = "chat"
    this.activeChatSubmode = "project_room"
    this.activeDmRecipient = "aria_mastering"
    this.noteDebounceTimer = null
    this.noteCrdtState = { state_jsonb: { hlc: {} }, settings_jsonb: {} }
  }

  connect() {
    this.syncStateFromDom()
    this.boundCrdtReady = () => this.syncHiddenNodeInputs()
    this.boundRemoteDelta = (e) => this.onRemoteCrdtDelta(e.detail)
    this.boundBranchSwitched = (e) => this.onRemoteBranchSwitched(e.detail)
    this.boundChatMessage = (e) => this.onRemoteChatMessage(e.detail)
    this.boundApplyUiState = (e) => this.onApplyUiState(e.detail)

    this.element.addEventListener("crdt:ready", this.boundCrdtReady)
    this.element.addEventListener("crdt:remote-delta", this.boundRemoteDelta)
    this.element.addEventListener("crdt:branch-switched", this.boundBranchSwitched)
    this.element.addEventListener("crdt:chat-message", this.boundChatMessage)
    this.element.addEventListener("workstation:apply-ui-state", this.boundApplyUiState)
    this.syncHiddenNodeInputs()
  }

  dockPanelTargetConnected() {
    this.syncStateFromDom()
    this.syncHiddenNodeInputs()
  }

  syncStateFromDom() {
    if (this.hasDockPanelTarget) {
      this.isDockedOpen = !this.dockPanelTarget.classList.contains("hidden")
    }
    const visiblePanel = this.toolPanelTargets.find((p) => !p.classList.contains("hidden"))
    if (visiblePanel?.dataset?.panelName) {
      this.activeTool = visiblePanel.dataset.panelName
    }
  }

  disconnect() {
    this.element.removeEventListener("crdt:ready", this.boundCrdtReady)
    this.element.removeEventListener("crdt:remote-delta", this.boundRemoteDelta)
    this.element.removeEventListener("crdt:branch-switched", this.boundBranchSwitched)
    this.element.removeEventListener("crdt:chat-message", this.boundChatMessage)
    this.element.removeEventListener("workstation:apply-ui-state", this.boundApplyUiState)
    if (this.noteDebounceTimer) clearTimeout(this.noteDebounceTimer)
  }

  onApplyUiState(detail) {
    if (!detail) return
    if (typeof detail.right_sidebar_open === "boolean" && detail.right_sidebar_open !== this.isDockedOpen) {
      this.isDockedOpen = detail.right_sidebar_open
      this.applyDockState()
    }
    if (typeof detail.right_sidebar_tool === "string" && detail.right_sidebar_tool && detail.right_sidebar_tool !== this.activeTool) {
      this.activeTool = detail.right_sidebar_tool
      this.applyActiveTool(this.activeTool)
    }
  }

  emitSidebarStateChanged() {
    this.element.dispatchEvent(
      new CustomEvent("right-sidebar:state-changed", {
        bubbles: true,
        detail: { isDockedOpen: this.isDockedOpen, activeTool: this.activeTool }
      })
    )
  }

  syncHiddenNodeInputs() {
    const nodeId = this.element.dataset.crdtNodeId || ""
    this.crdtNodeIdInputTargets.forEach((input) => {
      input.value = nodeId
    })
  }

  attachCrdtMetadata() {
    this.syncHiddenNodeInputs()
  }

  onNoteInput() {
    if (this.noteDebounceTimer) clearTimeout(this.noteDebounceTimer)
    this.noteDebounceTimer = setTimeout(() => {
      const content = this.hasNoteContentInputTarget ? this.noteContentInputTarget.value : ""
      const tuningHz = this.hasNoteTuningSelectTarget ? this.noteTuningSelectTarget.value : "440 Hz"
      const savedLabel = new Date().toISOString().slice(11, 19) + " UTC"
      const patch = {
        studio_note: {
          content,
          tuning_hz: tuningHz,
          saved_at_label: savedLabel
        }
      }

      let assignedHlc = null
      this.element.dispatchEvent(
        new CustomEvent("crdt:local-change", {
          detail: {
            entity_type: "Project",
            entity_uuid: this.element.dataset.crdtSyncProjectUuidValue,
            entity_id: Number(this.element.dataset.crdtSyncProjectIdValue) || undefined,
            action: "update",
            changes: { settings_jsonb: patch },
            onHlcAssigned: (hlc) => {
              assignedHlc = hlc
            }
          }
        })
      )
      if (assignedHlc) {
        HybridLogicalClock.recordJsonbWatermarks(this.noteCrdtState, "settings_jsonb", patch, assignedHlc, "local")
      }
      const statusEl = document.getElementById("studio_note_save_status")
      if (statusEl) {
        statusEl.textContent = `⚡ Auto-synced (${tuningHz}) · ${savedLabel}`
      }
    }, 220)
  }

  onRemoteCrdtDelta(data) {
    if (!data || !data.applied || data.entity_type !== "Project") return
    const settings = data.applied_changes?.settings_jsonb
    if (!settings || !settings.studio_note) return

    const accepted = HybridLogicalClock.mergeJsonbField(
      this.noteCrdtState,
      "settings_jsonb",
      { studio_note: settings.studio_note },
      data.hlc,
      data.actor || "peer"
    )
    const note = accepted.studio_note
    if (!note) return

    if (typeof note.content === "string" && this.hasNoteContentInputTarget && this.noteContentInputTarget.value !== note.content) {
      this.noteContentInputTarget.value = note.content
    }
    if (note.tuning_hz && this.hasNoteTuningSelectTarget && this.noteTuningSelectTarget.value !== note.tuning_hz) {
      this.noteTuningSelectTarget.value = note.tuning_hz
    }
    const statusEl = document.getElementById("studio_note_save_status")
    if (statusEl) {
      statusEl.textContent = `⚡ Synced @${data.actor || "peer"} (${note.tuning_hz || "440 Hz"})`
    }
  }

  onRemoteBranchSwitched(data) {
    const branch = data?.branch
    if (!branch) return

    const topLabel = document.getElementById("top_bar_crdt_status_label")
    if (topLabel && branch.name) {
      topLabel.textContent = `CRDT · ${String(branch.name).slice(0, 18)}`
    }

    const listEl = document.getElementById("crdt_branches_list")
    const branchesList = Array.isArray(data.branches) && data.branches.length > 0 ? data.branches : [ branch ]
    const projectUuid = this.element.dataset.workstationProjectUuidValue || this.element.dataset.crdtSyncProjectUuidValue || ""
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.content || ""

    if (listEl) {
      if (Array.isArray(data.branches) && data.branches.length > 0) {
        listEl.innerHTML = branchesList.map((b) => this.renderBranchCardHtml(b, projectUuid, csrfToken)).join("")
      } else if (branch.id && !document.getElementById(`crdt_branch_${branch.id}`)) {
        listEl.insertAdjacentHTML("afterbegin", this.renderBranchCardHtml(branch, projectUuid, csrfToken))
      }
    }

    if (data.project_state && typeof data.project_state === "object") {
      this.element.dispatchEvent(
        new CustomEvent("workstation:hydrate-branch", {
          bubbles: true,
          detail: data.project_state
        })
      )
    }

    const notice = document.getElementById("crdt_checkout_notice")
    if (notice) {
      const verb = data.action_kind === "merge" ? "Merged" : (data.action_kind === "commit" ? "Committed" : "Checked out")
      notice.className = "px-2.5 py-1.5 rounded bg-[#0d2822] border border-[#115e59] text-[10px] font-mono text-[#2dd4bf]"
      notice.textContent = `⚡ ${verb} CRDT branch: ${branch.name}`
    }
    this.pulseCrdtCheckout()
  }

  renderBranchCardHtml(branch, projectUuid, csrfToken) {
    const isActive = Boolean(branch.active)
    const summary = branch.summary || {}
    const version = branch.version_number || 1
    const cardBorder = isActive ? "bg-[#131a18] border-[#14b8a6]/60" : "bg-[#121215] border-[#222120]"
    const activePill = isActive
      ? "<span class=\"px-1.5 py-0.2 rounded bg-[#0d2822] border border-[#14b8a6]/60 text-[8.5px] font-mono font-bold text-[#2dd4bf] shrink-0\">ACTIVE</span>"
      : ""
    const msgRow = branch.commit_message
      ? `<div class="text-[10.5px] text-[#c4bfb6] leading-snug">${this.escapeHtml(branch.commit_message)}</div>`
      : ""
    const summaryRow = summary.has_snapshot
      ? `<div class="flex flex-wrap items-center gap-1.5 text-[9.5px] font-mono text-[#8e8a83]">
          <span class="text-[#f5a623]">${this.escapeHtml(summary.bpm)} BPM</span>
          <span>·</span>
          <span>${Number(summary.track_count || 0)} tracks</span>
          <span>·</span>
          <span>${Number(summary.clip_count || 0)} clips</span>
        </div>`
      : ""
    const mergeOnlyBtn = isActive
      ? ""
      : `<form class="inline" method="post" action="/right_sidebar/branches/${branch.id}/checkout" data-turbo="true">
          <input type="hidden" name="authenticity_token" value="${this.escapeHtml(csrfToken)}" />
          <input type="hidden" name="project_uuid" value="${this.escapeHtml(projectUuid)}" />
          <input type="hidden" name="mode" value="merge" />
          <button type="submit" data-action="click->right-sidebar#pulseCrdtCheckout"
                  class="px-2 py-1 rounded bg-[#161514] hover:bg-[#231911] border border-[#2e2c29] hover:border-[#6b4926] text-[10px] font-mono text-[#f3be7a] transition cursor-pointer">
            Merge Only
          </button>
        </form>`

    return `
      <div id="crdt_branch_${branch.id}" data-branch-id="${branch.id}" data-branch-active="${isActive ? "true" : "false"}"
           class="p-3 rounded-md flex flex-col gap-1.5 border transition-colors ${cardBorder}">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="px-1 py-0.2 rounded bg-[#1b1a18] border border-[#2e2c29] text-[9px] font-mono text-[#f3be7a] shrink-0">v${version}</span>
            <span class="text-xs font-mono font-semibold text-[#f4f4f0] truncate">${this.escapeHtml(branch.name)}</span>
            ${activePill}
          </div>
          <span class="text-[10px] font-mono text-[#6e6a64] shrink-0">${this.escapeHtml(branch.committed_at_label || "now")}</span>
        </div>
        ${msgRow}
        ${summaryRow}
        <div class="text-[10px] font-mono text-[#7c7872] truncate">
          Yjs Delta: ${this.escapeHtml(branch.delta_vector || "")}
        </div>
        <div class="flex items-center gap-1.5 mt-1">
          <form class="inline" method="post" action="/right_sidebar/branches/${branch.id}/checkout" data-turbo="true">
            <input type="hidden" name="authenticity_token" value="${this.escapeHtml(csrfToken)}" />
            <input type="hidden" name="project_uuid" value="${this.escapeHtml(projectUuid)}" />
            <input type="hidden" name="mode" value="checkout" />
            <button type="submit" data-action="click->right-sidebar#pulseCrdtCheckout"
                    class="px-2.5 py-1 rounded bg-[#18181b] hover:bg-[#222226] border border-[#2e2c29] text-[10.5px] font-mono text-[#d4d0c8] transition cursor-pointer">
              Merge / Checkout Delta
            </button>
          </form>
          ${mergeOnlyBtn}
        </div>
      </div>
    `
  }

  onRemoteChatMessage(data) {
    const msg = data?.message
    if (!msg || !this.hasChatMessagesListTarget) return
    if (msg.id && document.getElementById(`studio_chat_message_${msg.id}`)) return

    const card = document.createElement("div")
    if (msg.id) card.id = `studio_chat_message_${msg.id}`
    card.dataset.roomType = msg.room_type || "project_room"
    card.dataset.recipient = msg.recipient_handle || ""
    card.className = "p-2.5 rounded-md bg-[#121215] border border-[#222120] flex flex-col gap-1"
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="text-[11px] font-semibold text-[#f3be7a]">${this.escapeHtml(msg.sender_name)}</span>
        <span class="text-[10px] font-mono text-[#6e6a64]">${this.escapeHtml(msg.sent_at_label || "now")}</span>
      </div>
      <div class="text-[11px] leading-relaxed text-[#d4d0c8]">
        ${this.escapeHtml(msg.body)}
      </div>
    `
    this.chatMessagesListTarget.appendChild(card)
    this.filterChatMessages()
    this.chatMessagesListTarget.scrollTop = this.chatMessagesListTarget.scrollHeight
  }

  toggleDock() {
    this.isDockedOpen = !this.isDockedOpen
    this.applyDockState()
    this.emitSidebarStateChanged()
    this.ensureRootUrlLocked()
  }

  switchTool(event) {
    const selectedTool = event.currentTarget.dataset.tool
    if (!selectedTool) return

    if (this.isDockedOpen && this.activeTool === selectedTool) {
      this.applyActiveTool(selectedTool)
    } else {
      this.activeTool = selectedTool
      if (!this.isDockedOpen) {
        this.isDockedOpen = true
        this.applyDockState()
      }
      this.applyActiveTool(selectedTool)
    }

    this.emitSidebarStateChanged()
    this.ensureRootUrlLocked()
  }

  applyDockState() {
    if (this.hasDockPanelTarget) {
      if (this.isDockedOpen) {
        this.dockPanelTarget.classList.remove("w-0", "hidden")
        this.dockPanelTarget.classList.add("w-80")
      } else {
        this.dockPanelTarget.classList.remove("w-80")
        this.dockPanelTarget.classList.add("w-0", "hidden")
      }
    }

    if (this.hasDockToggleIconTarget) {
      this.dockToggleIconTarget.textContent = this.isDockedOpen ? "|▷" : "◁|"
    }

    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"))
    })
  }

  applyActiveTool(toolName) {
    this.railButtonTargets.forEach((btn) => {
      const isSelected = btn.dataset.tool === toolName && this.isDockedOpen
      const fontClass = btn.dataset.tool === "branches" ? "font-mono " : ""
      btn.className = `w-7 h-7 rounded flex items-center justify-center transition text-xs ${fontClass}cursor-pointer ${
        isSelected
          ? "bg-[#231911] border border-[#6b4926] text-[#f3be7a]"
          : "text-[#7c7872] hover:text-[#e5e2dc] hover:bg-[#161514] border border-transparent"
      }`
    })

    this.toolPanelTargets.forEach((panel) => {
      const isTarget = panel.dataset.panelName === toolName
      panel.classList.toggle("hidden", !isTarget)
      panel.classList.toggle("flex", isTarget)
    })

    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"))
    })
  }

  switchChatSubmode(event) {
    const submode = event.currentTarget.dataset.chatSubmode
    if (!submode) return
    this.activeChatSubmode = submode

    this.chatSubmodeButtonTargets.forEach((btn) => {
      const active = btn.dataset.chatSubmode === submode
      btn.className = active
        ? "py-1 px-2.5 rounded text-[11px] font-medium bg-[#18181b] border border-[#2e2c29] text-[#f4f4f0] text-center cursor-pointer transition"
        : "py-1 px-2.5 rounded text-[11px] font-medium bg-[#111113] border border-[#1f1e1c] text-[#7c7872] hover:text-[#e5e2dc] text-center cursor-pointer transition"
    })

    if (this.hasDmCollaboratorBarTarget) {
      this.dmCollaboratorBarTarget.classList.toggle("hidden", submode !== "dm")
      this.dmCollaboratorBarTarget.classList.toggle("flex", submode === "dm")
    }

    if (this.hasChatRoomTypeInputTarget) {
      this.chatRoomTypeInputTarget.value = submode
    }
    if (this.hasChatRecipientInputTarget) {
      this.chatRecipientInputTarget.value = submode === "dm" ? this.activeDmRecipient : ""
    }
    if (this.hasChatBodyInputTarget) {
      this.chatBodyInputTarget.placeholder =
        submode === "dm"
          ? `Direct message @${this.activeDmRecipient}...`
          : "Message project collaborators..."
    }

    this.filterChatMessages()
    this.ensureRootUrlLocked()
  }

  selectDmRecipient(event) {
    const recipient = event.currentTarget.dataset.dmRecipient
    if (!recipient) return
    this.activeDmRecipient = recipient

    this.dmRecipientPillTargets.forEach((pill) => {
      const active = pill.dataset.dmRecipient === recipient
      pill.className = active
        ? "px-2 py-0.5 rounded text-[10px] font-mono bg-[#231911] border border-[#6b4926] text-[#f3be7a] cursor-pointer"
        : "px-2 py-0.5 rounded text-[10px] font-mono bg-[#141416] border border-[#262320] text-[#8e8a83] hover:text-[#e5e2dc] cursor-pointer"
    })

    if (this.hasChatRecipientInputTarget) {
      this.chatRecipientInputTarget.value = recipient
    }
    if (this.hasChatBodyInputTarget) {
      this.chatBodyInputTarget.placeholder = `Direct message @${recipient}...`
    }

    this.filterChatMessages()
    this.ensureRootUrlLocked()
  }

  filterChatMessages() {
    if (!this.hasChatMessagesListTarget) return
    const cards = Array.from(this.chatMessagesListTarget.children)
    cards.forEach((card) => {
      if (this.activeChatSubmode === "project_room") {
        card.classList.remove("hidden")
      } else {
        const recipient = card.dataset.recipient || ""
        const matches = !recipient || recipient === this.activeDmRecipient
        card.classList.toggle("hidden", !matches)
      }
    })
  }

  resetChatInput(event) {
    if (event.detail?.success && this.hasChatBodyInputTarget) {
      this.chatBodyInputTarget.value = ""
      if (this.hasChatMessagesListTarget) {
        this.chatMessagesListTarget.scrollTop = this.chatMessagesListTarget.scrollHeight
      }
    }
    this.ensureRootUrlLocked()
  }

  resetBranchInput(event) {
    if (event.detail?.success) {
      if (this.hasBranchNameInputTarget) this.branchNameInputTarget.value = ""
      if (this.hasBranchMessageInputTarget) this.branchMessageInputTarget.value = ""
    }
    this.ensureRootUrlLocked()
  }

  pulseCrdtCheckout() {
    const badge = document.getElementById("top_bar_crdt_status_label")?.closest("button")
    if (badge) {
      badge.classList.add("border-[#14b8a6]", "text-[#2dd4bf]")
      setTimeout(() => {
        badge.classList.remove("border-[#14b8a6]", "text-[#2dd4bf]")
      }, 1400)
    }
    this.ensureRootUrlLocked()
  }

  ensureRootUrlLocked() {
    if (window.location.pathname !== "/" || window.location.search !== "" || window.location.hash !== "") {
      window.history.replaceState(window.history.state, "", "/")
    }
  }

  escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  }
}
