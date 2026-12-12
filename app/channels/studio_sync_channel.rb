# frozen_string_literal: true

class StudioSyncChannel < ApplicationCable::Channel
  @transport_mutex = Mutex.new
  @project_transport_states = {}

  def subscribed
    if current_user.nil?
      reject
      return
    end

    @project = resolve_project
    if @project.nil? || !@project.collaborator?(current_user)
      reject
      return
    end

    @playback_mode = normalize_playback_mode(params[:playback_mode])
    @master_out_synced = params.key?(:master_out_synced) ? ActiveModel::Type::Boolean.new.cast(params[:master_out_synced]) : true
    @main_dsp_synced = params.key?(:main_dsp_synced) ? ActiveModel::Type::Boolean.new.cast(params[:main_dsp_synced]) : true

    @stream_name = self.class.stream_name_for(@project)
    stream_from @stream_name

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "presence_join",
        peer: peer_metadata,
        branch: CrdtSyncEngine.serialize_branch(@project.crdt_branch),
        master_out: @project.master_out_state,
        timestamp_ms: (Time.current.to_f * 1000).to_i
      }
    )
  end

  def unsubscribed
    return if @stream_name.blank?

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "presence_leave",
        peer: peer_metadata,
        timestamp_ms: (Time.current.to_f * 1000).to_i
      }
    )
  end

  def crdt_delta(data)
    return if @project.nil? || !@project.can_edit?(current_user)

    payload = data.to_h.with_indifferent_access
    payload[:origin_node_id] ||= peer_metadata[:node_id]
    payload[:actor] ||= peer_metadata[:username]

    result = CrdtSyncEngine.apply_delta!(@project, payload)
    self.class.broadcast_delta_ack(@project, result, peer_metadata)
  end

  def presence_announce(_data = {})
    return if @stream_name.blank?

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "presence_announce",
        peer: peer_metadata,
        branch: CrdtSyncEngine.serialize_branch(@project&.crdt_branch),
        timestamp_ms: (Time.current.to_f * 1000).to_i
      }
    )
  end

  def ephemeral_telemetry(data)
    return if @stream_name.blank? || !@project&.collaborator?(current_user)

    payload = data.to_h.with_indifferent_access
    bool_caster = ActiveModel::Type::Boolean.new
    mode = normalize_playback_mode(payload[:playback_mode].presence || @playback_mode)
    master_out_synced = payload.key?(:master_out_synced) ? bool_caster.cast(payload[:master_out_synced]) : @master_out_synced
    main_dsp_synced = payload.key?(:main_dsp_synced) ? bool_caster.cast(payload[:main_dsp_synced]) : @main_dsp_synced

    @playback_mode = mode
    @master_out_synced = master_out_synced
    @main_dsp_synced = main_dsp_synced

    can_control = @project.can_edit?(current_user)
    allow_transport = can_control && mode == "sync"
    allow_master_out = can_control && master_out_synced && main_dsp_synced

    origin_node_id = payload[:node_id].presence || peer_metadata[:node_id]
    username = payload[:username].presence || peer_metadata[:username]
    now_ms = (Time.current.to_f * 1000).to_i

    transport_payload = allow_transport ? sanitize_transport_payload(payload[:transport], now_ms: now_ms) : nil
    live_master_volume =
      if allow_master_out && payload[:live_master_volume].present?
        payload[:live_master_volume].to_f.clamp(-24.0, 6.0).round(2)
      end
    live_master_dsp =
      if allow_master_out && payload[:live_master_dsp].is_a?(Hash)
        sanitized = CrdtSyncEngine.sanitize_master_dsp_settings(payload[:live_master_dsp])
        sanitized.presence
      end

    if transport_payload.present?
      self.class.record_project_transport(
        @project.uuid,
        transport_payload.merge(
          "origin_node_id" => origin_node_id,
          "username" => username,
          "server_time_ms" => now_ms
        )
      )
    end

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "ephemeral_telemetry",
        origin_node_id: origin_node_id,
        username: username,
        display_name: peer_metadata[:display_name],
        color_hex: payload[:color_hex].presence || peer_metadata[:color_hex],
        playback_mode: mode,
        master_out_synced: master_out_synced,
        main_dsp_synced: main_dsp_synced,
        cursor_tick: payload[:cursor_tick]&.to_i,
        cursor_bar: payload[:cursor_bar]&.to_f,
        cursor_track_uuid: payload[:cursor_track_uuid],
        cursor_track_id: payload[:cursor_track_id],
        dragging_clip_uuid: payload[:dragging_clip_uuid],
        dragging_clip_id: payload[:dragging_clip_id],
        preview_start_tick: payload[:preview_start_tick]&.to_i,
        preview_duration_ticks: payload[:preview_duration_ticks]&.to_i,
        preview_start_bar: payload[:preview_start_bar]&.to_f,
        preview_length_bars: payload[:preview_length_bars]&.to_f,
        live_fader: payload[:live_fader],
        live_master_volume: live_master_volume,
        live_master_dsp: live_master_dsp,
        transport: transport_payload,
        dj_state: allow_transport ? payload[:dj_state] : nil,
        timestamp_ms: now_ms
      }
    )
  end

  def playback_mode_update(data)
    return if @stream_name.blank? || !@project&.collaborator?(current_user)

    payload = data.to_h.with_indifferent_access
    bool_caster = ActiveModel::Type::Boolean.new
    @playback_mode = normalize_playback_mode(payload[:playback_mode].presence || @playback_mode)
    @master_out_synced = bool_caster.cast(payload[:master_out_synced]) if payload.key?(:master_out_synced)
    @main_dsp_synced = bool_caster.cast(payload[:main_dsp_synced]) if payload.key?(:main_dsp_synced)

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "peer_playback_mode",
        peer: peer_metadata,
        playback_mode: @playback_mode,
        master_out_synced: @master_out_synced,
        main_dsp_synced: @main_dsp_synced,
        timestamp_ms: (Time.current.to_f * 1000).to_i
      }
    )
  end

  def request_master_sync(_data = {})
    return if @stream_name.blank? || @project.nil? || !@project.collaborator?(current_user)

    @project.reload
    now_ms = (Time.current.to_f * 1000).to_i
    live_transport = self.class.fetch_project_transport(@project.uuid)

    transmit(
      {
        type: "master_sync_state",
        requester_node_id: peer_metadata[:node_id],
        project_uuid: @project.uuid,
        bpm: @project.bpm.to_f.round(2),
        time_signature_numerator: @project.time_signature_numerator.to_i,
        time_signature_denominator: @project.time_signature_denominator.to_i,
        sample_rate: @project.sample_rate.to_i,
        master_out: @project.master_out_state,
        transport: live_transport,
        server_time_ms: now_ms
      }
    )

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "master_sync_request",
        requester_node_id: peer_metadata[:node_id],
        requester_username: peer_metadata[:username],
        timestamp_ms: now_ms
      }
    )
  end

  def respond_master_sync(data)
    return if @stream_name.blank? || @project.nil? || !@project.can_edit?(current_user)

    payload = data.to_h.with_indifferent_access
    now_ms = (Time.current.to_f * 1000).to_i
    transport_payload = sanitize_transport_payload(payload[:transport], now_ms: now_ms)
    return if transport_payload.nil?

    self.class.record_project_transport(
      @project.uuid,
      transport_payload.merge(
        "origin_node_id" => peer_metadata[:node_id],
        "username" => peer_metadata[:username],
        "server_time_ms" => now_ms
      )
    )

    @project.reload
    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "master_sync_state",
        target_node_id: payload[:target_node_id].presence,
        origin_node_id: peer_metadata[:node_id],
        actor: peer_metadata[:username],
        project_uuid: @project.uuid,
        bpm: @project.bpm.to_f.round(2),
        time_signature_numerator: @project.time_signature_numerator.to_i,
        time_signature_denominator: @project.time_signature_denominator.to_i,
        sample_rate: @project.sample_rate.to_i,
        master_out: @project.master_out_state,
        transport: transport_payload,
        server_time_ms: now_ms
      }
    )
  end

  def chat_message(data)
    return if @project.nil? || !@project.collaborator?(current_user)

    payload = data.to_h.with_indifferent_access
    body = payload[:body].to_s.strip
    return if body.blank?

    message = StudioChatMessage.create!(
      sender_name: payload[:sender_name].presence || peer_metadata[:display_name] || peer_metadata[:username],
      sender_role: payload[:sender_role].presence || peer_metadata[:role] || "COLLABORATOR",
      body: body,
      room_type: payload[:room_type].presence || "project_room",
      recipient_handle: payload[:recipient_handle].presence || peer_metadata[:username]
    )

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "chat_message",
        origin_node_id: peer_metadata[:node_id],
        message: StudioBootstrapper.serialize_chat_message(message)
      }
    )
  end

  def add_collaborator(data)
    return if @project.nil? || !@project.can_manage_acl?(current_user)

    payload = data.to_h.with_indifferent_access
    raw_username = payload[:username].to_s.strip
    return if raw_username.blank?

    slug = @project.slug.presence || "proj_default"
    collaborator = ProjectCollaborator.find_or_initialize_by(
      project_slug: slug,
      username: raw_username.sub(/\A@/, "").downcase
    )
    collaborator.role = payload[:role].to_s.upcase.presence || "COLLABORATOR"
    collaborator.email = payload[:email].presence if payload[:email].present?
    collaborator.save!

    ActionCable.server.broadcast(
      @stream_name,
      {
        type: "collaborator_added",
        origin_node_id: peer_metadata[:node_id],
        collaborator: StudioBootstrapper.serialize_collaborator(collaborator)
      }
    )
  end

  def switch_or_snapshot_branch(data)
    return if @project.nil? || !@project.can_edit?(current_user)

    payload = data.to_h.with_indifferent_access
    branch_name = payload[:branch_name].to_s.strip.presence || "snapshot-#{Time.current.utc.strftime('%H%M%S')}"
    hlc = payload[:hlc].presence || CrdtSyncEngine.generate_hlc(node_id: peer_metadata[:node_id])

    existing = @project.crdt_branches.find_by(name: branch_name)
    project_state = nil
    action_kind = "commit"

    if existing
      CrdtSyncEngine.checkout_branch!(
        @project,
        existing,
        actor: peer_metadata[:username],
        origin_node_id: peer_metadata[:node_id],
        hlc: hlc,
        mode: payload[:mode].presence || "checkout"
      )
      branch = existing
      action_kind = payload[:mode].to_s == "merge" ? "merge" : "checkout"
      project_state = WorkstationController.build_hydration_payload(@project.reload, user: nil)
    else
      branch = CrdtSyncEngine.commit_branch!(
        @project,
        name: branch_name,
        commit_message: payload[:commit_message],
        author: peer_metadata[:username],
        hlc: hlc
      )
    end

    self.class.broadcast_branch_switched(
      @project,
      branch,
      origin_node_id: peer_metadata[:node_id],
      actor: peer_metadata[:username],
      hlc: hlc,
      action_kind: action_kind,
      project_state: project_state
    )
  end

  class << self
    def stream_name_for(project)
      "studio_project_#{project.uuid}"
    end

    def record_project_transport(project_uuid, transport_state)
      return if project_uuid.blank? || !transport_state.is_a?(Hash)

      @transport_mutex.synchronize do
        existing = @project_transport_states[project_uuid.to_s] || {}
        @project_transport_states[project_uuid.to_s] = existing.merge(transport_state.deep_stringify_keys)
      end
    end

    def fetch_project_transport(project_uuid)
      return nil if project_uuid.blank?

      @transport_mutex.synchronize do
        state = @project_transport_states[project_uuid.to_s]
        state&.deep_dup
      end
    end

    def clear_project_transport(project_uuid)
      return if project_uuid.blank?

      @transport_mutex.synchronize do
        @project_transport_states.delete(project_uuid.to_s)
      end
    end

    def broadcast_delta_ack(project, result, peer = nil)
      return if project.nil? || result.nil?

      ActionCable.server.broadcast(
        stream_name_for(project),
        {
          type: "crdt_delta_ack",
          ok: result[:ok],
          applied: result[:applied],
          op_id: result[:op_id],
          origin_node_id: result[:origin_node_id],
          actor: result[:actor],
          peer: peer,
          entity_type: result[:entity_type],
          entity_uuid: result[:entity_uuid],
          entity_id: result[:entity_id],
          action: result[:action],
          applied_changes: result[:applied_changes],
          rejected_fields: result[:rejected_fields],
          hlc: result[:hlc],
          state_jsonb: result[:state_jsonb],
          serialized_entity: result[:serialized_entity],
          branch: result[:branch]
        }
      )
    end

    def broadcast_branch_switched(project, branch, origin_node_id: "rest_api", actor: "studio", hlc: nil, action_kind: "checkout", project_state: nil)
      return if project.nil? || branch.nil?

      scoped_branches = CrdtBranch.for_project(project).includes(:parent_branch).to_a
      ActionCable.server.broadcast(
        stream_name_for(project),
        {
          type: "branch_switched",
          action_kind: action_kind,
          origin_node_id: origin_node_id,
          actor: actor,
          hlc: hlc || CrdtSyncEngine.generate_hlc(node_id: origin_node_id),
          branch: CrdtSyncEngine.serialize_branch(branch, active_branch_id: project.crdt_branch_id),
          branches: scoped_branches.map { |b| CrdtSyncEngine.serialize_branch(b, active_branch_id: project.crdt_branch_id) },
          project_state: project_state
        }
      )
    end

    def broadcast_chat_message(project, message, origin_node_id: "rest_api")
      return if project.nil? || message.nil?

      ActionCable.server.broadcast(
        stream_name_for(project),
        {
          type: "chat_message",
          origin_node_id: origin_node_id,
          message: StudioBootstrapper.serialize_chat_message(message)
        }
      )
    end

    def broadcast_collaborator_added(project, collaborator, origin_node_id: "rest_api")
      return if project.nil? || collaborator.nil?

      ActionCable.server.broadcast(
        stream_name_for(project),
        {
          type: "collaborator_added",
          origin_node_id: origin_node_id,
          collaborator: StudioBootstrapper.serialize_collaborator(collaborator)
        }
      )
    end

    def broadcast_collaborator_removed(project, collaborator_id:, username:, origin_node_id: "rest_api")
      return if project.nil?

      ActionCable.server.broadcast(
        stream_name_for(project),
        {
          type: "collaborator_removed",
          origin_node_id: origin_node_id,
          collaborator_id: collaborator_id,
          username: username
        }
      )
    end
  end

  private

    def resolve_project
      uuid = params[:project_uuid].to_s.strip.presence
      if uuid.present?
        found = Project.find_by(uuid: uuid)
        return found if found
      end

      if params[:project_id].present?
        found = Project.find_by(id: params[:project_id])
        return found if found
      end

      Project.first || StudioBootstrapper.ensure_default_project!
    end

    def peer_metadata
      base = (respond_to?(:current_collaborator) && current_collaborator).presence ||
             (respond_to?(:collaborator_profile) && collaborator_profile).presence || {
        node_id: "node_guest",
        username: "studio_guest",
        display_name: "Studio Guest",
        role: "COLLABORATOR",
        color_hex: "#38bdf8"
      }

      if params[:client_node_id].present?
        custom_node = params[:client_node_id].to_s.gsub(/[^a-zA-Z0-9_]/, "_")[0, 32]
        base = base.merge(node_id: custom_node) if custom_node.present?
      end

      base.merge(
        playback_mode: @playback_mode || "sync",
        master_out_synced: @master_out_synced.nil? ? true : @master_out_synced,
        main_dsp_synced: @main_dsp_synced.nil? ? true : @main_dsp_synced
      )
    end

    def normalize_playback_mode(raw_mode)
      raw_mode.to_s.downcase == "individual" ? "individual" : "sync"
    end

    def sanitize_transport_payload(raw_transport, now_ms:)
      return nil unless raw_transport.is_a?(Hash)

      src = raw_transport.with_indifferent_access
      bool_caster = ActiveModel::Type::Boolean.new
      out = {}
      out["playing"] = bool_caster.cast(src[:playing]) if src.key?(:playing)
      out["recording"] = bool_caster.cast(src[:recording]) if src.key?(:recording)
      out["loop_enabled"] = bool_caster.cast(src[:loop_enabled]) if src.key?(:loop_enabled)
      if src[:playhead_bar].present?
        out["playhead_bar"] = src[:playhead_bar].to_f.clamp(1.0, CrdtSyncEngine::MAX_TIMELINE_BARS).round(4)
      end
      if src[:current_tick].present?
        out["current_tick"] = [ 0, src[:current_tick].to_i ].max
      end
      if src[:bpm].present?
        out["bpm"] = src[:bpm].to_f.clamp(40.0, 240.0).round(2)
      end
      if src[:beats_per_bar].present?
        out["beats_per_bar"] = src[:beats_per_bar].to_i.clamp(2, 12)
      end
      if src[:loop_start_bar].present?
        out["loop_start_bar"] = src[:loop_start_bar].to_f.clamp(1.0, CrdtSyncEngine::MAX_TIMELINE_BARS).round(4)
      end
      if src[:loop_end_bar].present?
        out["loop_end_bar"] = src[:loop_end_bar].to_f.clamp(1.0, CrdtSyncEngine::MAX_TIMELINE_BARS).round(4)
      end
      return nil if out.empty?

      sent_ms = src[:sent_at_ms].to_i
      out["sent_at_ms"] = sent_ms.positive? ? sent_ms : now_ms
      out
    end
end
