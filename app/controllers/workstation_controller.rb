# frozen_string_literal: true

class WorkstationController < ApplicationController
  include ProjectAclEnforcement

  before_action :set_isolation_headers
  before_action :authenticate_user!, only: [ :ai_analysis ]
  before_action :load_workstation_state, only: [ :index, :studio ]

  WORKSTATION_PROJECT_NAME = "Jaku Workstation Session"

  DEFAULT_TIMELINE_CONFIG = {
    "loop_enabled" => true,
    "loop_start_bar" => 1.0,
    "loop_end_bar" => 9.0,
    "snap_enabled" => true,
    "grid_step_bars" => 0.25,
    "follow_playhead" => true,
    "metronome_enabled" => false,
    "total_bars" => 32,
    "time_signature_numerator" => 4,
    "time_signature_denominator" => 4,
    "markers" => [
      { "id" => "marker_intro", "bar" => 1.0, "label" => "Intro", "color" => "#f59e0b" },
      { "id" => "marker_drop", "bar" => 5.0, "label" => "Drop", "color" => "#14b8a6" }
    ]
  }.freeze

  DEFAULT_LIBRARY_ITEMS = [
    {
      id: "sample-808",
      title: "Saanskara 808 Sub C1.wav",
      subtitle: "Sample Pack · 96kHz/24-bit",
      category: "library",
      kind: "audio",
      bpm: 128,
      active: true
    },
    {
      id: "vst-buchla",
      title: "Buchla West Coast Pluck.vstpreset",
      subtitle: "VST3 Patch · Synth",
      category: "library",
      kind: "midi",
      bpm: 128,
      active: false
    },
    {
      id: "au-tape",
      title: "Tape Saturator Master Chain.aupreset",
      subtitle: "AU Rack · Mastering",
      category: "library",
      kind: "bus",
      bpm: 128,
      active: false
    },
    {
      id: "flac-break",
      title: "Modular Breakbeat 128bpm.flac",
      subtitle: "Loop Stem · Lossless",
      category: "library",
      kind: "audio",
      bpm: 128,
      active: false
    }
  ].freeze

  DEFAULT_WORKSTATION_TRACKS = [
    {
      name: "01. Sub Bass 808",
      short_name: "01. Sub Bass 808",
      mixer_name: "01. Sub Bass 808",
      track_type: "audio",
      position: 0,
      color_hex: "#14b8a6",
      volume_db: -1.1,
      pan: 0.0,
      muted: false,
      soloed: false,
      armed: true,
      nr: true,
      fx_active: 4,
      fx_total: 4,
      wave_style: "sub808",
      clips: [
        { title: "808 SUB GLIDE A", start_bar: 1.0, length_bars: 2.0, color: "cyan" },
        { title: "808 SUB GLIDE B", start_bar: 3.0, length_bars: 2.0, color: "cyan" },
        { title: "808 DROP PEAK", start_bar: 5.0, length_bars: 3.0, color: "cyan" }
      ]
    },
    {
      name: "02. Prophet-6 Poly Synth",
      short_name: "02. Prophet-6 Po...",
      mixer_name: "02. Prophet-6 Poly ...",
      track_type: "midi",
      position: 1,
      color_hex: "#f59e0b",
      volume_db: -2.4,
      pan: -0.36,
      muted: false,
      soloed: false,
      armed: false,
      nr: false,
      fx_active: 2,
      fx_total: 3,
      wave_style: "midiArp",
      clips: [
        { title: "MIDI ARP PATTERN 01", start_bar: 1.0, length_bars: 4.0, color: "amber" },
        { title: "MIDI COUNTER LEAD", start_bar: 5.0, length_bars: 3.0, color: "amber" }
      ]
    },
    {
      name: "03. Granular Texture Pad",
      short_name: "03. Granular Text...",
      mixer_name: "03. Granular Textu...",
      track_type: "audio",
      position: 2,
      color_hex: "#2dd4bf",
      volume_db: -2.9,
      pan: 0.44,
      muted: false,
      soloed: false,
      armed: false,
      nr: true,
      fx_active: 3,
      fx_total: 3,
      wave_style: "granular",
      clips: [
        { title: "ATMOS FOIL STEM", start_bar: 2.0, length_bars: 3.0, color: "teal" },
        { title: "VOCAL RESAMPLE GRAIN", start_bar: 5.0, length_bars: 3.0, color: "teal" }
      ]
    },
    {
      name: "04. Analog Drum Bus",
      short_name: "04. Analog Drum ...",
      mixer_name: "04. Analog Drum Bus",
      track_type: "bus",
      position: 3,
      color_hex: "#ea580c",
      volume_db: -0.7,
      pan: 0.0,
      muted: false,
      soloed: false,
      armed: false,
      nr: false,
      fx_active: 2,
      fx_total: 2,
      wave_style: "drumBus",
      clips: [
        { title: "BREAKBEAT TRANSIENT LOOP", start_bar: 1.0, length_bars: 7.0, color: "terracotta" }
      ]
    }
  ].freeze

  def index
  end

  def studio
    @initial_mode_override = "studio"
    @user_ui_state = @user_ui_state.merge("mode" => "studio") if @user_ui_state.is_a?(Hash)

    respond_to do |format|
      format.html { render :index }
      format.json { render json: { ok: true, project: @studio_payload } }
    end
  end
  def create_track
    track_params = params.expect(track: [ :kind, :name ])
    kind = track_params[:kind].to_s.downcase
    kind = "audio" unless [ "audio", "midi", "bus" ].include?(kind)

    unless user_signed_in?
      next_index = (params[:current_count].presence || (DEFAULT_WORKSTATION_TRACKS.size + 1)).to_i
      collapsed = ActiveModel::Type::Boolean.new.cast(params[:collapsed])
      @new_track = build_guest_track_hash(kind: kind, name: track_params[:name], display_index: next_index)

      respond_to do |format|
        format.turbo_stream do
          render turbo_stream: [
            turbo_stream.append(
              "track_headers_list",
              partial: "workstation/track_header_row",
              locals: { track: @new_track, collapsed: collapsed }
            ),
            turbo_stream.append(
              "mixer_channels_list",
              partial: "workstation/mixer_channel_card",
              locals: { track: @new_track }
            )
          ]
        end
        format.json { render json: { status: "local_only", scope: "guest", track: @new_track, collapsed: collapsed }, status: :created }
      end
      return
    end

    project = resolve_workstation_project!
    return unless authorize_project_access!(project, write: true)

    next_pos = (project.tracks.maximum(:position) || -1) + 1
    next_index = (params[:current_count].presence || (project.tracks.count + 1)).to_i
    formatted_num = format("%02d", next_index)

    default_names = {
      "audio" => "Audio Stem #{next_index}",
      "midi" => "Synth Lead #{next_index}",
      "bus" => "Aux Group #{next_index}"
    }
    color_map = { "audio" => "#14b8a6", "midi" => "#f59e0b", "bus" => "#ea580c" }
    wave_map = { "audio" => "sub808", "midi" => "midiArp", "bus" => "drumBus" }

    track_name = track_params[:name].presence || "#{formatted_num}. #{default_names[kind]}"
    nr_enabled = kind == "audio"

    origin_node = extract_client_node_id
    actor_handle = extract_actor_handle
    incoming_hlc = extract_incoming_hlc(origin_node)

    result = CrdtSyncEngine.apply_delta!(
      project,
      {
        op_id: params[:op_id],
        origin_node_id: origin_node,
        actor: actor_handle,
        entity_type: "Track",
        entity_uuid: params[:uuid],
        action: "create",
        changes: {
          name: track_name,
          track_type: kind,
          position: next_pos,
          color_hex: color_map[kind] || "#f59e0b",
          volume_db: 0.0,
          pan: 0.0,
          muted: false,
          soloed: false,
          armed: false,
          input_routing_jsonb: {
            "number" => formatted_num,
            "short_name" => track_name,
            "mixer_name" => track_name,
            "nr" => nr_enabled,
            "fx_active" => 1,
            "fx_total" => 4,
            "wave_style" => wave_map[kind],
            "clips" => []
          }
        },
        hlc: incoming_hlc
      }
    )
    StudioSyncChannel.broadcast_delta_ack(project, result) if result[:applied]

    db_track = project.tracks.find(result[:entity_id])
    @new_track = build_workstation_track_hash(db_track, next_index, selected: false)
    collapsed = ActiveModel::Type::Boolean.new.cast(params[:collapsed])

    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: [
          turbo_stream.append(
            "track_headers_list",
            partial: "workstation/track_header_row",
            locals: { track: @new_track, collapsed: collapsed }
          ),
          turbo_stream.append(
            "mixer_channels_list",
            partial: "workstation/mixer_channel_card",
            locals: { track: @new_track }
          )
        ]
      end
      format.json { render json: { status: "ok", track: @new_track, collapsed: collapsed, crdt: result }, status: :created }
    end
  end

  def destroy_track
    raw_id = params[:id].to_s
    unless user_signed_in?
      track_id = raw_id.to_i
      respond_to do |format|
        format.turbo_stream do
          render turbo_stream: [
            turbo_stream.remove("track_header_row_#{track_id}"),
            turbo_stream.remove("mixer_channel_card_#{track_id}"),
            turbo_stream.remove("ideas_track_column_#{track_id}")
          ]
        end
        format.json { render json: { status: "local_only", scope: "guest", track_id: track_id }, status: :ok }
      end
      return
    end

    track = Track.find_by(id: raw_id.to_i)
    track ||= Track.find_by(uuid: raw_id) if raw_id.match?(CrdtSyncEngine::UUID_REGEX)
    project = track&.project || resolve_workstation_project!
    return unless authorize_project_access!(project, write: true)

    track_id = track&.id || raw_id.to_i
    result = nil

    if track
      origin_node = extract_client_node_id
      actor_handle = extract_actor_handle
      incoming_hlc = extract_incoming_hlc(origin_node)
      project = track.project

      result = CrdtSyncEngine.apply_delta!(
        project,
        {
          op_id: params[:op_id],
          origin_node_id: origin_node,
          actor: actor_handle,
          entity_type: "Track",
          entity_uuid: track.uuid,
          entity_id: track.id,
          action: "delete",
          hlc: incoming_hlc
        }
      )
      StudioSyncChannel.broadcast_delta_ack(project, result) if result[:applied]
    end

    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: [
          turbo_stream.remove("track_header_row_#{track_id}"),
          turbo_stream.remove("mixer_channel_card_#{track_id}"),
          turbo_stream.remove("ideas_track_column_#{track_id}")
        ]
      end
      format.json { render json: { status: "ok", track_id: track_id, crdt: result }, status: :ok }
    end
  end

  def update_mixer
    mixer_params = params.expect(mixer: [ :track_id, :track_uuid, :name, :gain_db, :pan, :muted, :soloed, :armed, :nr ])
    unless user_signed_in?
      respond_to do |format|
        format.json do
          render json: {
            status: "local_only",
            scope: "guest",
            engine: "wasm_dsp_arena",
            telemetry: mixer_params.to_h
          }
        end
        format.turbo_stream { head :ok }
      end
      return
    end

    track = Track.find_by(id: mixer_params[:track_id])
    if track.nil? && mixer_params[:track_uuid].present?
      track = Track.find_by(uuid: mixer_params[:track_uuid])
    end
    project = track&.project || resolve_workstation_project!
    return unless authorize_project_access!(project, write: true)

    result = nil
    if track
      changes = {}
      routing_patch = {}
      if mixer_params.key?(:name)
        clean_name = mixer_params[:name].to_s.strip.slice(0, 80)
        if clean_name.present?
          changes["name"] = clean_name
          routing_patch["short_name"] = clean_name
          routing_patch["mixer_name"] = clean_name
        end
      end
      changes["volume_db"] = mixer_params[:gain_db].to_f if mixer_params.key?(:gain_db)
      if mixer_params.key?(:pan)
        pan_val = mixer_params[:pan].to_f
        changes["pan"] = (pan_val.abs > 1.0 ? pan_val / 50.0 : pan_val).clamp(-1.0, 1.0)
      end
      changes["muted"] = ActiveModel::Type::Boolean.new.cast(mixer_params[:muted]) if mixer_params.key?(:muted)
      changes["soloed"] = ActiveModel::Type::Boolean.new.cast(mixer_params[:soloed]) if mixer_params.key?(:soloed)
      changes["armed"] = ActiveModel::Type::Boolean.new.cast(mixer_params[:armed]) if mixer_params.key?(:armed)

      if mixer_params.key?(:nr)
        routing_patch["nr"] = ActiveModel::Type::Boolean.new.cast(mixer_params[:nr])
      end
      changes["input_routing_jsonb"] = routing_patch if routing_patch.any?

      raw_fx_chain = params.dig(:mixer, :fx_chain)
      if raw_fx_chain.is_a?(Array)
        changes["fx_chain_jsonb"] = raw_fx_chain.first(16).filter_map do |slot|
          next unless slot.respond_to?(:[])

          {
            "slot" => slot[:slot].to_i,
            "name" => slot[:name].to_s.slice(0, 64),
            "full_name" => (slot[:full_name].presence || slot[:name]).to_s.slice(0, 120),
            "type" => slot[:type].to_s.slice(0, 32),
            "cpu" => slot[:cpu].to_s.slice(0, 16),
            "active" => ActiveModel::Type::Boolean.new.cast(slot[:active])
          }
        end
      end

      if changes.any?
        origin_node = extract_client_node_id
        actor_handle = extract_actor_handle
        incoming_hlc = extract_incoming_hlc(origin_node)

        result = CrdtSyncEngine.apply_delta!(
          track.project,
          {
            op_id: params[:op_id],
            origin_node_id: origin_node,
            actor: actor_handle,
            entity_type: "Track",
            entity_uuid: track.uuid,
            entity_id: track.id,
            action: "update",
            changes: changes,
            hlc: incoming_hlc
          }
        )
        StudioSyncChannel.broadcast_delta_ack(track.project, result) if result[:applied]
      end
    end

    respond_to do |format|
      format.json do
        render json: {
          status: "synced",
          engine: "wasm_dsp_arena",
          telemetry: mixer_params.to_h,
          crdt: result
        }
      end
      format.turbo_stream { head :ok }
    end
  end

  def update_timeline
    unless user_signed_in?
      respond_to do |format|
        format.json do
          render json: {
            status: "local_only",
            scope: "guest",
            saved_at: Time.current.iso8601
          }, status: :ok
        end
        format.turbo_stream { head :ok }
      end
      return
    end

    project = resolve_workstation_project!
    return unless authorize_project_access!(project, write: true)

    raw_timeline = params[:timeline].is_a?(ActionController::Parameters) ? params[:timeline] : ActionController::Parameters.new

    origin_node = extract_client_node_id
    actor_handle = extract_actor_handle
    incoming_hlc = extract_incoming_hlc(origin_node)

    project_changes = {}
    if raw_timeline.key?(:bpm)
      project_changes["bpm"] = raw_timeline[:bpm].to_f.clamp(40.0, 240.0).round(2)
    end
    if raw_timeline.key?(:time_signature_numerator)
      project_changes["time_signature_numerator"] = raw_timeline[:time_signature_numerator].to_i.clamp(2, 12)
    end
    if raw_timeline.key?(:time_signature_denominator)
      denom = raw_timeline[:time_signature_denominator].to_i
      project_changes["time_signature_denominator"] = [ 2, 4, 8, 16 ].include?(denom) ? denom : 4
    end
    if raw_timeline.key?(:theme_name) && %w[midnight saffron frost].include?(raw_timeline[:theme_name].to_s)
      project_changes["theme_name"] = raw_timeline[:theme_name].to_s
    end
    if raw_timeline.key?(:workspace_mode) && Project.workspace_modes.key?(raw_timeline[:workspace_mode].to_s)
      project_changes["workspace_mode"] = raw_timeline[:workspace_mode].to_s
    end
    if raw_timeline.key?(:sample_rate) && raw_timeline[:sample_rate].to_i.positive?
      project_changes["sample_rate"] = raw_timeline[:sample_rate].to_i.clamp(22_050, 384_000)
    end

    timeline_sub = {}
    timeline_keys = %i[
      loop_enabled loop_start_bar loop_end_bar snap_enabled grid_step_bars
      follow_playhead metronome_enabled auto_lanes total_bars markers
    ]
    timeline_keys.each do |k|
      next unless raw_timeline.key?(k)

      val = raw_timeline[k]
      timeline_sub[k.to_s] = val.respond_to?(:to_unsafe_h) ? val.to_unsafe_h : (val.is_a?(Array) ? val.map { |item| item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item } : val)
    end
    if project_changes.key?("time_signature_numerator")
      timeline_sub["time_signature_numerator"] = project_changes["time_signature_numerator"]
    end
    if project_changes.key?("time_signature_denominator")
      timeline_sub["time_signature_denominator"] = project_changes["time_signature_denominator"]
    end

    settings_patch = {}
    settings_patch["timeline"] = CrdtSyncEngine.sanitize_timeline_settings(timeline_sub) if timeline_sub.any?
    if raw_timeline[:audio].respond_to?(:to_unsafe_h)
      settings_patch["audio"] = raw_timeline[:audio].to_unsafe_h.stringify_keys.slice("bit_depth", "low_latency")
    end
    if raw_timeline[:dj].respond_to?(:to_unsafe_h)
      settings_patch["dj"] = raw_timeline[:dj].to_unsafe_h.deep_stringify_keys
    end
    project_changes["settings_jsonb"] = settings_patch if settings_patch.any?

    project_result = nil
    if project_changes.any?
      project_result = CrdtSyncEngine.apply_delta!(
        project,
        {
          op_id: params[:op_id],
          origin_node_id: origin_node,
          actor: actor_handle,
          entity_type: "Project",
          entity_uuid: project.uuid,
          action: "update",
          changes: project_changes,
          hlc: incoming_hlc
        }
      )
      StudioSyncChannel.broadcast_delta_ack(project, project_result) if project_result[:applied]
    end

    track_results = []
    if raw_timeline.key?(:tracks) && raw_timeline[:tracks].is_a?(Array)
      tracks_by_id = project.tracks.index_by(&:id)
      raw_timeline[:tracks].each do |track_entry|
        next unless track_entry.respond_to?(:[])

        track_id = track_entry[:id].to_i
        db_track = tracks_by_id[track_id]
        next unless db_track

        routing_patch = {}
        if track_entry.key?(:clips)
          routing_patch["clips"] = CrdtSyncEngine.sanitize_clips_payload(track_entry[:clips], fallback_kind: db_track.track_type)
        end
        if track_entry.key?(:automation)
          routing_patch["automation"] = CrdtSyncEngine.sanitize_automation_payload(track_entry[:automation])
        end
        next if routing_patch.empty?

        track_res = CrdtSyncEngine.apply_delta!(
          project,
          {
            op_id: params[:op_id],
            origin_node_id: origin_node,
            actor: actor_handle,
            entity_type: "Track",
            entity_uuid: db_track.uuid,
            entity_id: db_track.id,
            action: "update",
            changes: { "input_routing_jsonb" => routing_patch },
            hlc: incoming_hlc
          }
        )
        StudioSyncChannel.broadcast_delta_ack(project, track_res) if track_res[:applied]
        track_results << track_res
      end
    end

    respond_to do |format|
      format.json do
        render json: {
          status: "synced",
          saved_at: Time.current.iso8601,
          crdt: { project: project_result, tracks: track_results }
        }, status: :ok
      end
      format.turbo_stream { head :ok }
    end
  end

  def update_ui_state
    raw_state = params[:ui_state].is_a?(ActionController::Parameters) ? params[:ui_state] : ActionController::Parameters.new

    if user_signed_in?
      project_uuid = params[:project_uuid].presence || resolve_workstation_project!.uuid
      merged = current_user.merge_workstation_ui_preferences!(raw_state, project_uuid)
      render json: {
        status: "synced",
        scope: "cloud",
        user_id: current_user.id,
        project_uuid: project_uuid,
        ui_state: merged
      }, status: :ok
    else
      project_uuid = params[:project_uuid].presence || "guest_sandbox"
      sanitized = User.sanitize_ui_preferences(raw_state)
      merged = User::DEFAULT_UI_PREFERENCES.deep_dup.merge(sanitized)
      render json: {
        status: "local_only",
        scope: "guest",
        project_uuid: project_uuid,
        ui_state: merged
      }, status: :ok
    end
  end

  def ai_analysis
    project = resolve_workstation_project!
    return unless authorize_project_access!(project, write: false)

    analysis_params = params.expect(ai: [ :prompt, :mode ])
    @analysis_result = {
      mode: analysis_params[:mode] || "Mix Critic",
      model: "gemini-4-argon",
      summary: "Phase coherence 98.4% between Track 01 (Sub Bass 808) and Track 03 (Granular Texture). Suggested -2.1 dB dynamic dip at 62 Hz (Q=3.2) on Granular Pad sidechain."
    }

    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: turbo_stream.update(
          "ai_lab_response",
          partial: "workstation/ai_lab_response",
          locals: { result: @analysis_result }
        )
      end
      format.json { render json: @analysis_result }
    end
  end

  def self.build_track_hash(db_track, display_index, selected: false, sound_items_by_id: {})
    routing = db_track.input_routing_jsonb || {}
    kind = [ "audio", "midi", "bus" ].include?(db_track.track_type) ? db_track.track_type : "audio"
    badge_map = { "audio" => "AUDIO", "midi" => "MIDI", "bus" => "BUS" }
    formatted_num = routing["number"].presence || format("%02d", display_index)
    nr_enabled = routing.key?("nr") ? ActiveModel::Type::Boolean.new.cast(routing["nr"]) : (kind == "audio")
    pan_int = (db_track.pan.to_f * 50.0).round

    raw_clips = routing["clips"] || []
    clips = raw_clips.each_with_index.map do |clip, clip_idx|
      item_id = (clip["sound_library_item_id"] || clip[:sound_library_item_id]).to_i
      item_id = nil if item_id <= 0
      resolved_url =
        if item_id
          sound_item = sound_items_by_id[item_id]
          sound_item&.file&.attached? ? Rails.application.routes.url_helpers.rails_blob_path(sound_item.file, disposition: "inline", only_path: true) : nil
        else
          CrdtSyncEngine.sanitize_blob_path(clip["url"] || clip[:url])
        end

      {
        id: (clip["id"] || clip[:id]).presence || "track_#{db_track.id}_clip_#{clip_idx + 1}",
        title: (clip["title"] || clip[:title]).to_s,
        kind: CrdtSyncEngine.normalize_clip_kind(clip["kind"] || clip[:kind], fallback: kind),
        start_bar: (clip["start_bar"] || clip[:start_bar] || 1.0).to_f.round(4),
        length_bars: (clip["length_bars"] || clip[:length_bars] || 2.0).to_f.clamp(0.0625, 256.0).round(4),
        source_offset_bars: (clip["source_offset_bars"] || clip[:source_offset_bars] || 0.0).to_f.clamp(0.0, 256.0).round(4),
        natural_length_bars: CrdtSyncEngine.positive_float_or_nil(clip["natural_length_bars"] || clip[:natural_length_bars]),
        fade_in_bars: (clip["fade_in_bars"] || clip[:fade_in_bars] || 0.0).to_f.clamp(0.0, 64.0).round(4),
        fade_out_bars: (clip["fade_out_bars"] || clip[:fade_out_bars] || 0.0).to_f.clamp(0.0, 64.0).round(4),
        gain_db: (clip["gain_db"] || clip[:gain_db] || 0.0).to_f.clamp(-36.0, 12.0).round(2),
        muted: ActiveModel::Type::Boolean.new.cast(clip["muted"] || clip[:muted]) || false,
        loop_enabled: ActiveModel::Type::Boolean.new.cast(clip["loop_enabled"] || clip[:loop_enabled]) || false,
        color: (clip["color"] || clip[:color] || "cyan").to_s,
        sound_library_item_id: item_id,
        url: resolved_url
      }
    end

    raw_automation = routing["automation"]
    automation =
      if raw_automation.is_a?(Array) && raw_automation.any?
        raw_automation.map do |pt|
          {
            bar: (pt["bar"] || pt[:bar] || 1.0).to_f.clamp(1.0, 256.0).round(4),
            value: (pt["value"] || pt[:value] || 0.5).to_f.clamp(0.0, 1.0).round(4)
          }
        end
      end

    {
      id: db_track.id,
      uuid: db_track.uuid,
      number: formatted_num,
      name: db_track.name,
      short_name: routing["short_name"].presence || db_track.name,
      mixer_name: routing["mixer_name"].presence || db_track.name,
      kind: kind,
      badge: badge_map[kind],
      gain_db: db_track.volume_db.to_f.round(1),
      pan: pan_int,
      muted: db_track.muted,
      soloed: db_track.soloed,
      armed: db_track.armed,
      nr: nr_enabled,
      selected: selected,
      fx_active: (routing["fx_active"] || 1).to_i,
      fx_total: (routing["fx_total"] || 4).to_i,
      fx_chain: db_track.fx_chain_jsonb || [],
      state_jsonb: db_track.state_jsonb || {},
      mode_badge: nr_enabled ? "NR ON" : "DIRECT",
      wave_style: routing["wave_style"].presence || (kind == "midi" ? "midiArp" : (kind == "bus" ? "drumBus" : "sub808")),
      clips: clips,
      automation: automation
    }
  end

  def self.build_hydration_payload(project, user: nil)
    sound_items_by_id = user.present? ? user.sound_library_items.recent_first.to_a.index_by(&:id) : {}
    tracks = project.tracks.order(:position, :id).each_with_index.map do |db_track, idx|
      build_track_hash(db_track, idx + 1, selected: idx.zero?, sound_items_by_id: sound_items_by_id)
    end
    stored_timeline = project.settings_jsonb&.dig("timeline") || {}
    timeline_config = DEFAULT_TIMELINE_CONFIG.merge(stored_timeline).merge(
      "time_signature_numerator" => (project.time_signature_numerator || 4).to_i,
      "time_signature_denominator" => (project.time_signature_denominator || 4).to_i
    )
    bpm_float = project.bpm.to_f.round(2)
    formatted_bpm = (bpm_float == bpm_float.to_i) ? bpm_float.to_i : bpm_float
    studio_note = project.settings_jsonb&.dig("studio_note") || {}

    {
      project_id: project.id,
      project_uuid: project.uuid,
      project_name: project.name,
      project_type: project.project_type,
      bpm: formatted_bpm,
      time_signature_numerator: (project.time_signature_numerator || 4).to_i,
      time_signature_denominator: (project.time_signature_denominator || 4).to_i,
      sample_rate: project.sample_rate.to_i,
      timeline_config: timeline_config,
      studio_note: studio_note,
      tracks: tracks,
      active_branch: CrdtSyncEngine.serialize_branch(project.crdt_branch, active_branch_id: project.crdt_branch_id)
    }
  end

  private

    def set_isolation_headers
      # response.set_header("Cross-Origin-Opener-Policy", "same-origin")
      # response.set_header("Cross-Origin-Embedder-Policy", "credentialless")
      # response.set_header("Cross-Origin-Resource-Policy", "same-origin")
    end

    def load_studio_state
      @studio_project = if params[:project_id].present?
        StudioBootstrapper.load_full_project(params[:project_id])
      else
        StudioBootstrapper.ensure_default_project!
      end
      @studio_tracks = @studio_project.tracks.sort_by { |t| [ t.position, t.id ] }
      @studio_branches = CrdtBranch.default_branches
      @studio_active_branch = @studio_project.crdt_branch || @studio_branches.first
      slug_scope = [ @studio_project.slug, "proj_default" ].compact.uniq
      @studio_collaborators = ProjectCollaborator.where(project_slug: slug_scope).order(:id).to_a
      @studio_collaborators = ProjectCollaborator.default_roster_for("proj_default") if @studio_collaborators.empty?
      @studio_chat_messages = StudioChatMessage.where(room_type: "project_room").order(:id).last(30)
      @studio_chat_messages = StudioChatMessage.default_messages_for("project_room") if @studio_chat_messages.empty?
      @studio_payload = StudioBootstrapper.serialize_project(@studio_project)
      @studio_payload_json = @studio_payload.to_json
    end

    def load_workstation_state
      @initial_mode_override = params[:mode].to_s if %w[create dj studio].include?(params[:mode].to_s)

      if user_signed_in?
        project = resolve_workstation_project!
        @project = project
        @project_access_granted = @project.collaborator?(current_user)
        @project_can_edit = @project.can_edit?(current_user)
        @project_acl_role = @project.collaborator_role_for(current_user)
        @user_projects = current_user.accessible_projects.to_a
        @user_project_track_counts = Track.where(project_id: @user_projects.map(&:id)).group(:project_id).count
        @user_ui_state = current_user.workstation_ui_preferences(project.uuid)
        @crdt_branches = @project_access_granted ? CrdtBranch.default_branches_for(@project) : []
        @active_branch = @project_access_granted ? (@project.crdt_branch || @crdt_branches.last || @crdt_branches.first) : nil
        @studio_note = @project_access_granted ? (@project.settings_jsonb&.dig("studio_note") || {}) : {}
        stored_timeline = @project_access_granted ? (project.settings_jsonb&.dig("timeline") || {}) : {}
        @timeline_config = DEFAULT_TIMELINE_CONFIG.merge(stored_timeline).merge(
          "follow_playhead" => @user_ui_state["follow_playhead"],
          "time_signature_numerator" => (project.time_signature_numerator || 4).to_i,
          "time_signature_denominator" => (project.time_signature_denominator || 4).to_i
        )

        audio_cfg = project.settings_jsonb&.dig("audio") || {}
        sample_rate_khz = (project.sample_rate.to_f / 1000.0).round(1)
        bpm_float = project.bpm.to_f.round(2)
        formatted_bpm = (bpm_float == bpm_float.to_i) ? bpm_float.to_i : bpm_float
        @transport = {
          bpm: @project_access_granted ? formatted_bpm : 128,
          position: "1.1",
          time_signature: "#{@timeline_config['time_signature_numerator']}/#{@timeline_config['time_signature_denominator']}",
          sample_rate: "#{sample_rate_khz} kHz",
          bit_depth: audio_cfg["bit_depth"].presence || "24-bit",
          low_latency: audio_cfg.key?("low_latency") ? ActiveModel::Type::Boolean.new.cast(audio_cfg["low_latency"]) : true,
          crdt_status: @project_access_granted ? "CRDT Ready" : "ACL Restricted",
          lufs: "-∞ LUFS"
        }
      else
        @project = nil
        @project_access_granted = false
        @project_can_edit = false
        @project_acl_role = nil
        @user_projects = []
        @user_project_track_counts = {}
        @user_ui_state = User::DEFAULT_UI_PREFERENCES.deep_dup
        @crdt_branches = []
        @active_branch = nil
        @studio_note = {}
        @timeline_config = DEFAULT_TIMELINE_CONFIG.deep_dup.merge(
          "follow_playhead" => @user_ui_state["follow_playhead"]
        )
        @transport = {
          bpm: 128,
          position: "1.1",
          time_signature: "4/4",
          sample_rate: "48.0 kHz",
          bit_depth: "24-bit",
          low_latency: true,
          crdt_status: "Local Sandbox",
          lufs: "-∞ LUFS"
        }
      end

      @library_items = DEFAULT_LIBRARY_ITEMS

      @user_sound_library_items =
        if user_signed_in?
          current_user.sound_library_items.recent_first.to_a
        else
          []
        end
      sound_items_by_id = @user_sound_library_items.index_by(&:id)

      @tracks =
        if user_signed_in? && @project_access_granted
          @project.tracks.order(:position, :id).each_with_index.map do |db_track, idx|
            build_workstation_track_hash(db_track, idx + 1, selected: idx.zero?, sound_items_by_id: sound_items_by_id)
          end
        elsif user_signed_in?
          []
        else
          build_guest_sandbox_tracks
        end

      @inserts = [
        { slot: 1, name: "Saanskara Sp...", full_name: "Saanskara Spanda EQ", type: "Stock DSP", cpu: "1.2%", active: true },
        { slot: 2, name: "Saanskara Ta...", full_name: "Saanskara Tape Saturator", type: "Stock DSP", cpu: "0.8%", active: true },
        { slot: 3, name: "FabFilter Pro-C 2 D...", full_name: "FabFilter Pro-C 2 Drum", type: "VST3", cpu: "2.4%", active: true },
        { slot: 4, name: "Saanskara Sp...", full_name: "Saanskara Spatial Sub", type: "Stock DSP", cpu: "1.5%", active: true }
      ]

      @decks = [
        {
          id: "A",
          letter: "A",
          key_camelot: "8A",
          key_musical: "Am",
          status_badge: "👑 MASTER",
          status_kind: "master",
          title: "Saanskara Dubplate (VIP Mix)",
          artist: "Kora & Sub-Zero",
          bpm: 128.00,
          pitch: "+0.0%",
          color_hex: "#c28e5c",
          accent_hex: "#d97706",
          progress_pct: 62,
          is_master: true,
          synced: true,
          halftime: false
        },
        {
          id: "B",
          letter: "B",
          key_camelot: "9A",
          key_musical: "Em",
          status_badge: "KEY OK",
          status_kind: "ok",
          title: "Obsidian Warehouse Tool",
          artist: "Vortex Modular",
          bpm: 126.00,
          pitch: "+0.0%",
          color_hex: "#14b8a6",
          accent_hex: "#06b6d4",
          progress_pct: 54,
          is_master: false,
          synced: false,
          halftime: false
        },
        {
          id: "C",
          letter: "C",
          key_camelot: "7A",
          key_musical: "Dm",
          status_badge: "KEY OK",
          status_kind: "ok",
          title: "Granular Fog Loop",
          artist: "Aria Voss",
          bpm: 124.00,
          pitch: "+0.0%",
          color_hex: "#a86464",
          accent_hex: "#b87365",
          progress_pct: 48,
          is_master: false,
          synced: false,
          halftime: false
        },
        {
          id: "D",
          letter: "D",
          key_camelot: "8B",
          key_musical: "C",
          status_badge: "KEY OK",
          status_kind: "ok",
          title: "Neon Drift (Peak Hour)",
          artist: "Helix Unit",
          bpm: 130.00,
          pitch: "+0.0%",
          color_hex: "#c85a28",
          accent_hex: "#ea580c",
          progress_pct: 70,
          is_master: false,
          synced: false,
          halftime: false
        },
        {
          id: "E",
          letter: "E",
          key_camelot: "5A",
          key_musical: "Cm",
          status_badge: "KEY CLASH",
          status_kind: "clash",
          title: "Rust Belt Percussion",
          artist: "Tomas Reyes",
          bpm: 132.00,
          pitch: "+0.0%",
          color_hex: "#5c7a72",
          accent_hex: "#64827a",
          progress_pct: 42,
          is_master: false,
          synced: false,
          halftime: false
        },
        {
          id: "F",
          letter: "F",
          key_camelot: "8A",
          key_musical: "Am",
          status_badge: "KEY MATCH",
          status_kind: "match",
          title: "Halftime Sub Ritual",
          artist: "Moss & Ember",
          bpm: 64.00,
          pitch: "+0.0%",
          color_hex: "#b58952",
          accent_hex: "#ca8a04",
          progress_pct: 58,
          is_master: false,
          synced: false,
          halftime: true
        }
      ]

      @chat_messages = (user_signed_in? && @project_access_granted) ? StudioChatMessage.default_messages_for("project_room") : []
      @user_ui_state = @user_ui_state.merge("mode" => @initial_mode_override) if @initial_mode_override.present? && @user_ui_state.is_a?(Hash)
      load_studio_state
    end

    def build_guest_sandbox_tracks
      badge_map = { "audio" => "AUDIO", "midi" => "MIDI", "bus" => "BUS" }
      DEFAULT_WORKSTATION_TRACKS.each_with_index.map do |attrs, idx|
        track_id = idx + 1
        kind = attrs[:track_type]
        formatted_num = format("%02d", track_id)
        clips = attrs[:clips].each_with_index.map do |clip, clip_idx|
          {
            id: "guest_track_#{track_id}_clip_#{clip_idx + 1}",
            title: clip[:title].to_s,
            kind: normalize_clip_kind(clip[:kind], fallback: kind),
            start_bar: clip[:start_bar].to_f.round(4),
            length_bars: clip[:length_bars].to_f.round(4),
            source_offset_bars: 0.0,
            natural_length_bars: nil,
            fade_in_bars: 0.0,
            fade_out_bars: 0.0,
            gain_db: 0.0,
            muted: false,
            loop_enabled: false,
            color: (clip[:color] || "cyan").to_s,
            sound_library_item_id: nil,
            url: nil
          }
        end

        {
          id: track_id,
          uuid: "guest-track-#{track_id}",
          number: formatted_num,
          name: attrs[:name],
          short_name: attrs[:short_name],
          mixer_name: attrs[:mixer_name],
          kind: kind,
          badge: badge_map[kind],
          gain_db: attrs[:volume_db].to_f.round(1),
          pan: (attrs[:pan].to_f * 50.0).round,
          muted: attrs[:muted],
          soloed: attrs[:soloed],
          armed: attrs[:armed],
          nr: attrs[:nr],
          selected: idx.zero?,
          fx_active: attrs[:fx_active],
          fx_total: attrs[:fx_total],
          fx_chain: [],
          state_jsonb: {},
          mode_badge: attrs[:nr] ? "NR ON" : "DIRECT",
          wave_style: attrs[:wave_style],
          clips: clips,
          automation: nil
        }
      end
    end

    def build_guest_track_hash(kind:, name:, display_index:)
      formatted_num = format("%02d", display_index)
      default_names = {
        "audio" => "Audio Stem #{display_index}",
        "midi" => "Synth Lead #{display_index}",
        "bus" => "Aux Group #{display_index}"
      }
      badge_map = { "audio" => "AUDIO", "midi" => "MIDI", "bus" => "BUS" }
      wave_map = { "audio" => "sub808", "midi" => "midiArp", "bus" => "drumBus" }
      track_name = name.presence || "#{formatted_num}. #{default_names[kind]}"
      nr_enabled = kind == "audio"
      synthetic_id = 10_000 + SecureRandom.random_number(89_999)

      {
        id: synthetic_id,
        uuid: "guest-track-#{synthetic_id}",
        number: formatted_num,
        name: track_name,
        short_name: track_name,
        mixer_name: track_name,
        kind: kind,
        badge: badge_map[kind],
        gain_db: 0.0,
        pan: 0,
        muted: false,
        soloed: false,
        armed: false,
        nr: nr_enabled,
        selected: false,
        fx_active: 1,
        fx_total: 4,
        fx_chain: [],
        state_jsonb: {},
        mode_badge: nr_enabled ? "NR ON" : "DIRECT",
        wave_style: wave_map[kind],
        clips: [],
        automation: nil
      }
    end

    def extract_client_node_id
      params[:client_node_id].presence || request.headers["X-Saanskara-Node-Id"].presence || "rest_api"
    end

    def extract_actor_handle
      current_user&.username.presence || params[:actor].presence || "workstation_rest"
    end

    def extract_incoming_hlc(origin_node)
      params[:hlc].presence || request.headers["X-Saanskara-Hlc"].presence || CrdtSyncEngine.generate_hlc(node_id: origin_node)
    end

    def resolve_workstation_project!
      if params[:project_uuid].present?
        found = Project.find_by(uuid: params[:project_uuid])
        if found
          session[:active_workstation_project_uuid] = found.uuid if user_signed_in? && found.collaborator?(current_user)
          return found
        end
      end

      if params[:project_id].present?
        found = Project.find_by(id: params[:project_id])
        if found
          session[:active_workstation_project_uuid] = found.uuid if user_signed_in? && found.collaborator?(current_user)
          return found
        end
      end

      if session[:active_workstation_project_uuid].present?
        found = Project.find_by(uuid: session[:active_workstation_project_uuid])
        return found if found

        session.delete(:active_workstation_project_uuid)
      end

      ensure_workstation_project!
    end

    def ensure_workstation_project!
      project = Project.find_by(name: WORKSTATION_PROJECT_NAME)

      ActiveRecord::Base.transaction do
        if project.nil?
          owner = current_user || User.find_by(email: "saanskarastudios@gmail.com") || User.first

          project = Project.create!(
            name: WORKSTATION_PROJECT_NAME,
            project_type: "beat",
            user: owner,
            bpm: 128.0,
            time_signature_numerator: 4,
            time_signature_denominator: 4,
            ppqn: 960,
            sample_rate: 48000,
            root_note: 60,
            scale_name: "chromatic",
            master_volume_db: 0.0,
            swing_amount: 0.0,
            workspace_mode: "daw",
            theme_name: "midnight"
          )
        end

        if project.user_id.nil? && project.project_collaborators.empty? && current_user.present?
          project.update!(user: current_user)
          project.ensure_owner_in_collaborator_acl
        end

        if project.tracks.empty? && !project.settings_jsonb&.dig("seeded_defaults")
          DEFAULT_WORKSTATION_TRACKS.each_with_index do |attrs, idx|
            formatted_num = format("%02d", idx + 1)
            project.tracks.create!(
              name: attrs[:name],
              track_type: attrs[:track_type],
              position: attrs[:position],
              color_hex: attrs[:color_hex],
              volume_db: attrs[:volume_db],
              pan: attrs[:pan],
              muted: attrs[:muted],
              soloed: attrs[:soloed],
              armed: attrs[:armed],
              input_routing_jsonb: {
                "number" => formatted_num,
                "short_name" => attrs[:short_name],
                "mixer_name" => attrs[:mixer_name],
                "nr" => attrs[:nr],
                "fx_active" => attrs[:fx_active],
                "fx_total" => attrs[:fx_total],
                "wave_style" => attrs[:wave_style],
                "clips" => attrs[:clips].map(&:stringify_keys)
              }
            )
          end
          project.update!(settings_jsonb: (project.settings_jsonb || {}).merge("seeded_defaults" => true))
        end

        branches = CrdtBranch.default_branches_for(project)
        if project.crdt_branch_id.nil? && branches.any?
          main_branch = branches.find { |b| b.name.start_with?("main") } || branches.first
          project.update_column(:crdt_branch_id, main_branch.id)
          project.crdt_branch = main_branch
        end
      end

      project
    end

    def build_workstation_track_hash(db_track, display_index, selected: false, sound_items_by_id: {})
      self.class.build_track_hash(db_track, display_index, selected: selected, sound_items_by_id: sound_items_by_id)
    end

    def normalize_clip_kind(kind, fallback:)
      CrdtSyncEngine.normalize_clip_kind(kind, fallback: fallback)
    end

    def sanitize_blob_path(url)
      CrdtSyncEngine.sanitize_blob_path(url)
    end

    def positive_float_or_nil(val)
      CrdtSyncEngine.positive_float_or_nil(val)
    end
end
