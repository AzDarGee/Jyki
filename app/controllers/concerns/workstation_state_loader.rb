# frozen_string_literal: true

module WorkstationStateLoader
  extend ActiveSupport::Concern

  private

    def load_workstation_state
      return load_guest_workstation_state unless user_signed_in?

      @initial_mode_override = params[:mode].to_s if %w[create dj studio].include?(params[:mode].to_s)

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
      @master_out_state = @project_access_granted ? @project.master_out_state : { "master_volume_db" => 0.0, "master_dsp" => Project::DEFAULT_MASTER_DSP_CONFIG.deep_dup }
      @dsp_engine_info = JykiDspEngine.engine_info
      @dsp_presets = BackendDspService.preset_list
      stored_timeline = @project_access_granted ? (project.settings_jsonb&.dig("timeline") || {}) : {}
      @timeline_config = WorkstationController::DEFAULT_TIMELINE_CONFIG.merge(stored_timeline).merge(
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

      @library_items = WorkstationController::DEFAULT_LIBRARY_ITEMS
      @user_sound_library_items = current_user.sound_library_items.recent_first.to_a
      @user_sound_library_folders = build_sound_library_folders(
        items: @user_sound_library_items,
        active_project: @project,
        accessible_projects: @user_projects
      )
      sound_items_by_id = @user_sound_library_items.index_by(&:id)

      @tracks =
        if @project_access_granted
          project_tracks = @project.tracks.order(:position, :id).to_a
          resolved_sound_items_by_id = WorkstationController.resolve_sound_items_by_id(
            project_tracks,
            base_items_by_id: sound_items_by_id
          )
          project_tracks.each_with_index.map do |db_track, idx|
            build_workstation_track_hash(db_track, idx + 1, selected: idx.zero?, sound_items_by_id: resolved_sound_items_by_id)
          end
        else
          []
        end

      @inserts = default_inserts
      @decks = default_decks
      @chat_messages = @project_access_granted ? StudioChatMessage.default_messages_for("project_room") : []
      @user_ui_state = @user_ui_state.merge("mode" => @initial_mode_override) if @initial_mode_override.present? && @user_ui_state.is_a?(Hash)
      load_studio_state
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

      if user_signed_in?
        last_project = current_user.accessible_projects.where.not(name: StudioBootstrapper::DEFAULT_PROJECT_NAME).first
        if last_project
          session[:active_workstation_project_uuid] = last_project.uuid
          return last_project
        end
      end

      ensure_workstation_project!
    end

    def ensure_workstation_project!
      project = Project.find_by(name: WorkstationController::WORKSTATION_PROJECT_NAME)

      ActiveRecord::Base.transaction do
        if project.nil?
          owner = current_user || User.find_by(email: "saanskarastudios@gmail.com") || User.first

          project = Project.create!(
            name: WorkstationController::WORKSTATION_PROJECT_NAME,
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
          WorkstationController::DEFAULT_WORKSTATION_TRACKS.each_with_index do |attrs, idx|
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
      WorkstationController.build_track_hash(db_track, display_index, selected: selected, sound_items_by_id: sound_items_by_id)
    end

    def load_guest_workstation_state
      @initial_mode_override = params[:mode].to_s if %w[create dj studio].include?(params[:mode].to_s)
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
      @master_out_state = { "master_volume_db" => 0.0, "master_dsp" => Project::DEFAULT_MASTER_DSP_CONFIG.deep_dup }
      @dsp_engine_info = JykiDspEngine.engine_info
      @dsp_presets = BackendDspService.preset_list
      @timeline_config = WorkstationController::DEFAULT_TIMELINE_CONFIG.deep_dup.merge(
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
      @library_items = WorkstationController::DEFAULT_LIBRARY_ITEMS
      @user_sound_library_items = []
      @user_sound_library_folders = []
      @tracks = build_guest_sandbox_tracks
      @inserts = default_inserts
      @decks = default_decks
      @chat_messages = []
      @user_ui_state = @user_ui_state.merge("mode" => @initial_mode_override) if @initial_mode_override.present? && @user_ui_state.is_a?(Hash)
      load_studio_state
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

    def build_guest_sandbox_tracks
      badge_map = { "audio" => "AUDIO", "midi" => "MIDI", "bus" => "BUS" }
      WorkstationController::DEFAULT_WORKSTATION_TRACKS.each_with_index.map do |attrs, idx|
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

    def default_inserts
      [
        { slot: 1, name: "Saanskara Sp...", full_name: "Saanskara Spanda EQ", type: "Stock DSP", cpu: "1.2%", active: true },
        { slot: 2, name: "Saanskara Ta...", full_name: "Saanskara Tape Saturator", type: "Stock DSP", cpu: "0.8%", active: true },
        { slot: 3, name: "FabFilter Pro-C 2 D...", full_name: "FabFilter Pro-C 2 Drum", type: "VST3", cpu: "2.4%", active: true },
        { slot: 4, name: "Saanskara Sp...", full_name: "Saanskara Spatial Sub", type: "Stock DSP", cpu: "1.5%", active: true }
      ]
    end

    def default_decks
      [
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
    end

    def normalize_clip_kind(kind, fallback:)
      CrdtSyncEngine.normalize_clip_kind(kind, fallback: fallback)
    end

    def build_sound_library_folders(items:, active_project:, accessible_projects:)
      items_by_project_id = items.group_by(&:project_id)
      folders = []
      active_items = []

      if active_project.present?
        active_items = items_by_project_id.delete(active_project.id) || []
        folders << {
          key: SoundLibraryItem.folder_key_for(active_project.id),
          project_id: active_project.id,
          name: active_project.name,
          icon: active_project.project_type_meta[:icon],
          is_current: true,
          open: true,
          items: active_items
        }
      end

      other_projects = Array(accessible_projects).reject { |p| active_project && p.id == active_project.id }
      other_project_folders = other_projects.each_with_index.map do |proj, idx|
        proj_items = items_by_project_id.delete(proj.id) || []
        [
          proj_items.empty? ? 1 : 0,
          idx,
          {
            key: SoundLibraryItem.folder_key_for(proj.id),
            project_id: proj.id,
            name: proj.name,
            icon: proj.project_type_meta[:icon],
            is_current: false,
            open: false,
            items: proj_items
          }
        ]
      end

      other_project_folders.sort_by { |has_none, idx, _| [ has_none, idx ] }.each do |_, _, folder|
        folders << folder
      end

      unassigned_items = items_by_project_id.delete(nil) || []

      items_by_project_id.each_value do |orphan_items|
        proj = orphan_items.first&.project
        if proj.present?
          folders << {
            key: SoundLibraryItem.folder_key_for(proj.id),
            project_id: proj.id,
            name: proj.name,
            icon: proj.project_type_meta[:icon],
            is_current: false,
            open: false,
            items: orphan_items
          }
        else
          unassigned_items.concat(orphan_items)
        end
      end

      if unassigned_items.any?
        folders << {
          key: SoundLibraryItem.folder_key_for(nil),
          project_id: nil,
          name: "General Library",
          icon: "🗂️",
          is_current: false,
          open: active_project.nil? || active_items.empty?,
          items: unassigned_items
        }
      end

      folders
    end
end
