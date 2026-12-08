# frozen_string_literal: true

class WorkstationController < ApplicationController
  before_action :set_isolation_headers
  before_action :load_workstation_state, only: [ :index ]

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

  def create_track
    project = ensure_workstation_project!
    track_params = params.expect(track: [ :kind, :name ])
    kind = track_params[:kind].to_s.downcase
    kind = "audio" unless [ "audio", "midi", "bus" ].include?(kind)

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

    db_track = project.tracks.create!(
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
    )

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
      format.json { render json: { status: "ok", track: @new_track, collapsed: collapsed }, status: :created }
    end
  end

  def destroy_track
    track_id = params[:id].to_i
    Track.find_by(id: track_id)&.destroy

    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: [
          turbo_stream.remove("track_header_row_#{track_id}"),
          turbo_stream.remove("mixer_channel_card_#{track_id}"),
          turbo_stream.remove("ideas_track_column_#{track_id}")
        ]
      end
      format.json { render json: { status: "ok", track_id: track_id }, status: :ok }
    end
  end

  def update_mixer
    mixer_params = params.expect(mixer: [ :track_id, :gain_db, :pan, :muted, :soloed, :armed, :nr ])
    track = Track.find_by(id: mixer_params[:track_id])

    if track
      updates = {}
      updates[:volume_db] = mixer_params[:gain_db].to_f if mixer_params.key?(:gain_db)
      if mixer_params.key?(:pan)
        pan_val = mixer_params[:pan].to_f
        updates[:pan] = (pan_val.abs > 1.0 ? pan_val / 50.0 : pan_val).clamp(-1.0, 1.0)
      end
      updates[:muted] = ActiveModel::Type::Boolean.new.cast(mixer_params[:muted]) if mixer_params.key?(:muted)
      updates[:soloed] = ActiveModel::Type::Boolean.new.cast(mixer_params[:soloed]) if mixer_params.key?(:soloed)
      updates[:armed] = ActiveModel::Type::Boolean.new.cast(mixer_params[:armed]) if mixer_params.key?(:armed)

      if mixer_params.key?(:nr)
        routing = (track.input_routing_jsonb || {}).dup
        routing["nr"] = ActiveModel::Type::Boolean.new.cast(mixer_params[:nr])
        updates[:input_routing_jsonb] = routing
      end

      track.update(updates) if updates.any?
    end

    respond_to do |format|
      format.json do
        render json: {
          status: "synced",
          engine: "wasm_dsp_arena",
          telemetry: mixer_params.to_h
        }
      end
      format.turbo_stream { head :ok }
    end
  end

  def update_timeline
    project = ensure_workstation_project!
    raw_timeline = params[:timeline].is_a?(ActionController::Parameters) ? params[:timeline] : ActionController::Parameters.new

    ActiveRecord::Base.transaction do
      project_updates = {}
      if raw_timeline.key?(:bpm)
        project_updates[:bpm] = raw_timeline[:bpm].to_f.clamp(40.0, 240.0).round(2)
      end
      if raw_timeline.key?(:time_signature_numerator)
        project_updates[:time_signature_numerator] = raw_timeline[:time_signature_numerator].to_i.clamp(2, 12)
      end
      if raw_timeline.key?(:time_signature_denominator)
        denom = raw_timeline[:time_signature_denominator].to_i
        project_updates[:time_signature_denominator] = [ 2, 4, 8, 16 ].include?(denom) ? denom : 4
      end

      existing_settings = (project.settings_jsonb || {}).deep_dup
      existing_timeline = (existing_settings["timeline"] || {}).deep_dup
      merged_timeline = DEFAULT_TIMELINE_CONFIG.merge(existing_timeline)

      if raw_timeline.key?(:loop_enabled)
        merged_timeline["loop_enabled"] = ActiveModel::Type::Boolean.new.cast(raw_timeline[:loop_enabled])
      end
      if raw_timeline.key?(:loop_start_bar)
        merged_timeline["loop_start_bar"] = raw_timeline[:loop_start_bar].to_f.clamp(1.0, 255.0).round(4)
      end
      if raw_timeline.key?(:loop_end_bar)
        min_end = merged_timeline["loop_start_bar"].to_f + 0.25
        merged_timeline["loop_end_bar"] = raw_timeline[:loop_end_bar].to_f.clamp(min_end, 256.0).round(4)
      end
      if raw_timeline.key?(:snap_enabled)
        merged_timeline["snap_enabled"] = ActiveModel::Type::Boolean.new.cast(raw_timeline[:snap_enabled])
      end
      if raw_timeline.key?(:grid_step_bars)
        merged_timeline["grid_step_bars"] = raw_timeline[:grid_step_bars].to_f.clamp(0.0625, 4.0).round(4)
      end
      if raw_timeline.key?(:follow_playhead)
        merged_timeline["follow_playhead"] = ActiveModel::Type::Boolean.new.cast(raw_timeline[:follow_playhead])
      end
      if raw_timeline.key?(:metronome_enabled)
        merged_timeline["metronome_enabled"] = ActiveModel::Type::Boolean.new.cast(raw_timeline[:metronome_enabled])
      end
      if raw_timeline.key?(:total_bars)
        merged_timeline["total_bars"] = raw_timeline[:total_bars].to_i.clamp(8, 256)
      end
      if raw_timeline.key?(:markers)
        merged_timeline["markers"] = sanitize_markers_payload(raw_timeline[:markers])
      end

      merged_timeline["time_signature_numerator"] = project_updates[:time_signature_numerator] || project.time_signature_numerator || 4
      merged_timeline["time_signature_denominator"] = project_updates[:time_signature_denominator] || project.time_signature_denominator || 4
      existing_settings["timeline"] = merged_timeline
      project_updates[:settings_jsonb] = existing_settings

      project.update!(project_updates)

      if raw_timeline.key?(:tracks) && raw_timeline[:tracks].is_a?(Array)
        tracks_by_id = project.tracks.index_by(&:id)
        raw_timeline[:tracks].each do |track_entry|
          next unless track_entry.respond_to?(:[])

          track_id = track_entry[:id].to_i
          db_track = tracks_by_id[track_id]
          next unless db_track

          routing = (db_track.input_routing_jsonb || {}).deep_dup
          if track_entry.key?(:clips)
            routing["clips"] = sanitize_clips_payload(track_entry[:clips], fallback_kind: db_track.track_type)
          end
          if track_entry.key?(:automation)
            routing["automation"] = sanitize_automation_payload(track_entry[:automation])
          end
          db_track.update!(input_routing_jsonb: routing)
        end
      end
    end

    respond_to do |format|
      format.json { render json: { status: "synced", saved_at: Time.current.iso8601 }, status: :ok }
      format.turbo_stream { head :ok }
    end
  end

  def ai_analysis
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

  private

    def set_isolation_headers
      response.set_header("Cross-Origin-Opener-Policy", "same-origin")
      response.set_header("Cross-Origin-Embedder-Policy", "credentialless")
      response.set_header("Cross-Origin-Resource-Policy", "same-origin")
    end

    def load_workstation_state
      project = ensure_workstation_project!
      stored_timeline = project.settings_jsonb&.dig("timeline") || {}
      @timeline_config = DEFAULT_TIMELINE_CONFIG.merge(stored_timeline).merge(
        "time_signature_numerator" => (project.time_signature_numerator || 4).to_i,
        "time_signature_denominator" => (project.time_signature_denominator || 4).to_i
      )

      @transport = {
        bpm: project.bpm.to_f.round,
        position: "1.1",
        time_signature: "#{@timeline_config['time_signature_numerator']}/#{@timeline_config['time_signature_denominator']}",
        sample_rate: "48.0 kHz",
        bit_depth: "24-bit",
        low_latency: true,
        crdt_status: "CRDT Ready",
        lufs: "-∞ LUFS"
      }

      @library_items = [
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
      ]

      @user_sound_library_items =
        if user_signed_in?
          current_user.sound_library_items.recent_first.to_a
        else
          []
        end
      sound_items_by_id = @user_sound_library_items.index_by(&:id)

      @tracks = project.tracks.order(:position, :id).each_with_index.map do |db_track, idx|
        build_workstation_track_hash(db_track, idx + 1, selected: idx.zero?, sound_items_by_id: sound_items_by_id)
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

      @chat_messages = StudioChatMessage.default_messages_for("project_room")
      @crdt_branches = CrdtBranch.default_branches
    end

    def ensure_workstation_project!
      project = Project.find_by(name: WORKSTATION_PROJECT_NAME)

      ActiveRecord::Base.transaction do
        if project.nil?
          owner = User.find_by(email: "saanskarastudios@gmail.com") || User.first
          branch = CrdtBranch.find_by(name: "main") || CrdtBranch.first

          project = Project.create!(
            name: WORKSTATION_PROJECT_NAME,
            user: owner,
            crdt_branch: branch,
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
      end

      project
    end

    def build_workstation_track_hash(db_track, display_index, selected: false, sound_items_by_id: {})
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
            sound_item&.file&.attached? ? rails_blob_path(sound_item.file, disposition: "inline", only_path: true) : nil
          else
            sanitize_blob_path(clip["url"] || clip[:url])
          end

        {
          id: (clip["id"] || clip[:id]).presence || "track_#{db_track.id}_clip_#{clip_idx + 1}",
          title: (clip["title"] || clip[:title]).to_s,
          kind: normalize_clip_kind(clip["kind"] || clip[:kind], fallback: kind),
          start_bar: (clip["start_bar"] || clip[:start_bar] || 1.0).to_f.round(4),
          length_bars: (clip["length_bars"] || clip[:length_bars] || 2.0).to_f.clamp(0.0625, 256.0).round(4),
          source_offset_bars: (clip["source_offset_bars"] || clip[:source_offset_bars] || 0.0).to_f.clamp(0.0, 256.0).round(4),
          natural_length_bars: positive_float_or_nil(clip["natural_length_bars"] || clip[:natural_length_bars]),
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
        mode_badge: nr_enabled ? "NR ON" : "DIRECT",
        wave_style: routing["wave_style"].presence || (kind == "midi" ? "midiArp" : (kind == "bus" ? "drumBus" : "sub808")),
        clips: clips,
        automation: automation
      }
    end

    def sanitize_clips_payload(raw_clips, fallback_kind:)
      Array(raw_clips).first(256).filter_map do |clip|
        next unless clip.respond_to?(:[])

        item_id = clip[:sound_library_item_id].to_i
        item_id = nil if item_id <= 0
        start_bar = clip[:start_bar].to_f.clamp(1.0, 256.0).round(4)
        length_bars = clip[:length_bars].to_f.clamp(0.0625, 256.0).round(4)
        max_fade = (length_bars * 0.5).round(4)

        {
          "id" => clip[:id].to_s.strip.slice(0, 64).presence || "clip_#{SecureRandom.hex(4)}",
          "title" => clip[:title].to_s.strip.slice(0, 120).presence || "UNTITLED CLIP",
          "kind" => normalize_clip_kind(clip[:kind], fallback: fallback_kind),
          "start_bar" => start_bar,
          "length_bars" => length_bars,
          "source_offset_bars" => clip[:source_offset_bars].to_f.clamp(0.0, 256.0).round(4),
          "natural_length_bars" => positive_float_or_nil(clip[:natural_length_bars]),
          "fade_in_bars" => clip[:fade_in_bars].to_f.clamp(0.0, max_fade).round(4),
          "fade_out_bars" => clip[:fade_out_bars].to_f.clamp(0.0, max_fade).round(4),
          "gain_db" => clip[:gain_db].to_f.clamp(-36.0, 12.0).round(2),
          "muted" => ActiveModel::Type::Boolean.new.cast(clip[:muted]) || false,
          "loop_enabled" => ActiveModel::Type::Boolean.new.cast(clip[:loop_enabled]) || false,
          "color" => clip[:color].to_s.strip.slice(0, 32).presence || "cyan",
          "sound_library_item_id" => item_id,
          "url" => item_id ? nil : sanitize_blob_path(clip[:url])
        }
      end
    end

    def sanitize_automation_payload(raw_points)
      Array(raw_points).first(256).filter_map do |pt|
        next unless pt.respond_to?(:[])

        {
          "bar" => pt[:bar].to_f.clamp(1.0, 256.0).round(4),
          "value" => pt[:value].to_f.clamp(0.0, 1.0).round(4)
        }
      end.sort_by { |pt| pt["bar"] }
    end

    def sanitize_markers_payload(raw_markers)
      Array(raw_markers).first(64).filter_map do |marker|
        next unless marker.respond_to?(:[])

        color = marker[:color].to_s.strip
        color = "#f59e0b" unless color.match?(/\A#[0-9a-fA-F]{3,8}\z/)

        {
          "id" => marker[:id].to_s.strip.slice(0, 48).presence || "marker_#{SecureRandom.hex(3)}",
          "bar" => marker[:bar].to_f.clamp(1.0, 256.0).round(4),
          "label" => marker[:label].to_s.strip.slice(0, 40).presence || "Marker",
          "color" => color
        }
      end.sort_by { |m| m["bar"] }
    end

    def normalize_clip_kind(kind, fallback:)
      val = kind.to_s.downcase
      return val if [ "audio", "midi", "bus" ].include?(val)

      [ "audio", "midi", "bus" ].include?(fallback.to_s) ? fallback.to_s : "audio"
    end

    def sanitize_blob_path(url)
      str = url.to_s.strip
      return str if str.match?(%r{\A/rails/active_storage/blobs/[^\s"'<>]+\z})

      nil
    end

    def positive_float_or_nil(val)
      return nil if val.blank?

      num = val.to_f
      num.positive? ? num.clamp(0.0625, 256.0).round(4) : nil
    end
end
