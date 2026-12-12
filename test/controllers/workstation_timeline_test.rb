# frozen_string_literal: true

require "test_helper"

class WorkstationTimelineTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    @user = User.create!(
      username: "timeline_producer",
      email: "timeline_producer@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
  end

  test "renders multi-backend WebGPU, WebGL2, and Canvas2D timeline surfaces and DAW toolbar controls" do
    get workstation_url
    assert_response :success

    # Dedicated hardware GPU canvases layered beneath interactive timeline canvas
    assert_select "[data-zone='timeline'] canvas#jaku-daw-timeline-webgpu[data-timeline-backend='webgpu']"
    assert_select "[data-zone='timeline'] canvas#jaku-daw-timeline-webgl2[data-timeline-backend='webgl2']"
    assert_select "[data-zone='timeline'] canvas#jaku-daw-timeline-canvas[data-controller*='daw-timeline'][data-daw-timeline-config-value]"

    # Horizontal & vertical scrollbars
    assert_select "[data-zone='timeline'] #jaku-daw-timeline-vscroll"
    assert_select "[data-zone='timeline'] #jaku-daw-timeline-hscroll"

    # Pro DAW timeline controls in workspace sub-bar
    assert_select "[data-zone='workspace-subbar'] button[data-timeline-tool='select']"
    assert_select "[data-zone='workspace-subbar'] button[data-timeline-tool='razor']"
    assert_select "[data-zone='workspace-subbar'] button[data-timeline-tool='draw']"
    assert_select "[data-zone='workspace-subbar'] button[data-workstation-target='snapToggleButton']"
    assert_select "[data-zone='workspace-subbar'] select[data-workstation-target='gridSelect']"
    assert_select "[data-zone='workspace-subbar'] button[data-workstation-target='loopToggleButton']"
    assert_select "[data-zone='workspace-subbar'] button[data-workstation-target='metronomeButton']"
    assert_select "[data-zone='workspace-subbar'] button[data-workstation-target='addMarkerButton']"
    assert_select "[data-zone='workspace-subbar'] button[data-workstation-target='undoButton']"
    assert_select "[data-zone='workspace-subbar'] button[data-workstation-target='redoButton']"

    # Contextual clip inspector bar & native arrangement marker modal
    assert_select "[data-zone='timeline'] #jaku-daw-clip-inspector"
    assert_select "[data-zone='timeline'] dialog#jaku-marker-modal"
    assert_select "dialog#jaku-marker-modal input#jaku-marker-label-input"
    assert_select "dialog#jaku-marker-modal input#jaku-marker-bar-input"
    assert_select "dialog#jaku-marker-modal button[data-marker-modal='delete']"
    assert_select "dialog#jaku-marker-modal button[data-marker-modal='save']"
  end

  test "persists timeline clips, markers, and total_bars far beyond bar 256 for infinite timeline" do
    sign_in @user
    get workstation_url
    assert_response :success
    project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)
    track = project.tracks.order(:position, :id).first

    patch workstation_timeline_url, params: {
      timeline: {
        total_bars: 2048,
        loop_start_bar: 512.0,
        loop_end_bar: 528.0,
        markers: [
          { id: "m_far", bar: 1024.5, label: "Finale", color: "#38bdf8" }
        ],
        tracks: [
          {
            id: track.id,
            clips: [
              { id: "clip_far", title: "Far Stem", kind: "audio", start_bar: 1200.25, length_bars: 16.0 }
            ]
          }
        ]
      }
    }, as: :json

    assert_response :success
    project.reload
    track.reload
    assert_equal 2048, project.settings_jsonb.dig("timeline", "total_bars")
    assert_in_delta 1024.5, project.settings_jsonb.dig("timeline", "markers").first["bar"], 0.001
    assert_in_delta 1200.25, track.input_routing_jsonb["clips"].first["start_bar"], 0.001
  end

  test "persists dropped uploaded sample clip at exact cursor position, automation, loop, and markers across reload" do
    sign_in @user

    sound_item = @user.sound_library_items.new
    sound_item.file.attach(
      io: StringIO.new("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\x77\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00"),
      filename: "raga_lead_loop.wav",
      content_type: "audio/wav"
    )
    sound_item.save!

    get workstation_url
    assert_response :success
    target_track = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME).tracks.order(:position, :id).second
    assert_not_nil target_track

    # Verify sound browser card exposes item id and audition / insert-at-cursor controls
    assert_select "#sound_library_item_#{sound_item.id}[data-item-id='#{sound_item.id}']"
    assert_select "#sound_library_item_#{sound_item.id} button[data-action*='workstation#insertLibraryItemAtCursor']"
    assert_select "#sound_library_item_#{sound_item.id} button[data-action*='workstation#auditionLibraryItem']"

    patch workstation_timeline_url, params: {
      timeline: {
        bpm: 134,
        time_signature_numerator: 3,
        time_signature_denominator: 4,
        loop_enabled: true,
        loop_start_bar: 2.0,
        loop_end_bar: 6.0,
        snap_enabled: false,
        grid_step_bars: 0.25,
        total_bars: 32,
        markers: [
          { id: "m1", bar: 1.0, label: "Intro", color: "#f59e0b" },
          { id: "m2", bar: 5.0, label: "Drop", color: "#14b8a6" }
        ],
        tracks: [
          {
            id: target_track.id,
            clips: [
              {
                id: "clip_drop_1",
                title: "raga_lead_loop.wav",
                kind: "audio",
                start_bar: 4.375,
                length_bars: 2.5,
                source_offset_bars: 0.25,
                natural_length_bars: 2.5,
                fade_in_bars: 0.125,
                fade_out_bars: 0.25,
                gain_db: -1.5,
                muted: false,
                loop_enabled: true,
                sound_library_item_id: sound_item.id,
                url: "https://evil.example.com/should-not-persist.wav"
              }
            ],
            automation: [
              { bar: 1.0, value: 0.5 },
              { bar: 4.5, value: 0.85 }
            ]
          }
        ]
      }
    }, as: :json

    assert_response :success
    body = JSON.parse(response.body)
    assert_equal "synced", body["status"]

    target_track.reload
    saved_clips = target_track.input_routing_jsonb["clips"]
    assert_equal 1, saved_clips.size
    saved_clip = saved_clips.first
    assert_in_delta 4.375, saved_clip["start_bar"], 0.001
    assert_in_delta 2.5, saved_clip["length_bars"], 0.001
    assert_in_delta 0.25, saved_clip["source_offset_bars"], 0.001
    assert_in_delta 0.125, saved_clip["fade_in_bars"], 0.001
    assert_in_delta 0.25, saved_clip["fade_out_bars"], 0.001
    assert_in_delta(-1.5, saved_clip["gain_db"], 0.01)
    assert_equal true, saved_clip["loop_enabled"]
    assert_equal sound_item.id, saved_clip["sound_library_item_id"]
    assert_nil saved_clip["url"], "External non-ActiveStorage URLs must be sanitized out"

    # Reload workstation and verify persisted clips, active storage blob URL, automation, and config appear
    get workstation_url
    assert_response :success

    canvas = css_select("#jaku-daw-timeline-canvas").first
    tracks_json = JSON.parse(canvas["data-daw-timeline-tracks-value"])
    config_json = JSON.parse(canvas["data-daw-timeline-config-value"])

    reloaded_track = tracks_json.find { |t| t["id"] == target_track.id }
    assert_not_nil reloaded_track
    reloaded_clip = reloaded_track["clips"].first
    assert_in_delta 4.375, reloaded_clip["start_bar"], 0.001
    assert_match(%r{\A/rails/active_storage/blobs/}, reloaded_clip["url"])
    assert_equal 2, reloaded_track["automation"].size

    assert_equal true, config_json["loop_enabled"]
    assert_in_delta 2.0, config_json["loop_start_bar"], 0.001
    assert_in_delta 6.0, config_json["loop_end_bar"], 0.001
    assert_equal 2, config_json["markers"].size
    assert_equal "Drop", config_json["markers"].second["label"]
    assert_equal 134, canvas["data-daw-timeline-bpm-value"].to_i

    # Another signed-in collaborator receives the playable blob URL on the timeline while ownership stays with the uploader
    other_user = User.create!(
      username: "other_producer",
      email: "other_producer@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME).grant_collaborator!(user: other_user, role: "EDITOR")
    sign_out @user
    sign_in other_user

    get workstation_url
    assert_response :success
    assert_select "#sound_library_item_#{sound_item.id}", count: 0
    assert_equal @user.id, sound_item.reload.user_id
    other_canvas = css_select("#jaku-daw-timeline-canvas").first
    other_tracks = JSON.parse(other_canvas["data-daw-timeline-tracks-value"])
    other_clip = other_tracks.find { |t| t["id"] == target_track.id }["clips"].first
    assert_match(%r{\A/rails/active_storage/blobs/}, other_clip["url"])
  end

  test "timeline updates write per-field CRDT HLC watermarks and reject stale concurrent overwrites" do
    sign_in @user
    get workstation_url
    assert_response :success
    project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)
    track = project.tracks.order(:position, :id).first

    # Peer A updates BPM and track clips at t=6000
    patch workstation_timeline_url, params: {
      hlc: "1762809600000-0002-node_a",
      client_node_id: "node_a",
      timeline: {
        bpm: 136,
        loop_enabled: false,
        tracks: [
          {
            id: track.id,
            clips: [ { id: "c_fresh", title: "Fresh Clip", kind: "audio", start_bar: 2.0, length_bars: 2.0 } ]
          }
        ]
      }
    }, as: :json
    assert_response :success

    # Peer B sends an older HLC trying to revert BPM=120 while updating sibling snap_enabled=false
    patch workstation_timeline_url, params: {
      hlc: "1762809550000-0001-node_b",
      client_node_id: "node_b",
      timeline: {
        bpm: 120,
        snap_enabled: false
      }
    }, as: :json
    assert_response :success

    project.reload
    track.reload
    assert_in_delta 136.0, project.bpm.to_f, 0.01
    assert_equal false, project.settings_jsonb.dig("timeline", "loop_enabled")
    assert_equal false, project.settings_jsonb.dig("timeline", "snap_enabled")
    assert_equal "1762809600000-0002-node_a", project.state_jsonb.dig("hlc", "bpm")
    assert_equal "1762809600000-0002-node_a", track.state_jsonb.dig("hlc", "input_routing_jsonb.clips")
  end

  test "persists per-user cloud UI state independently across different users" do
    user_b = User.create!(
      username: "studio_collab_b",
      email: "studio_collab_b@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    # User A signs in, closes mixer drawer, turns automation OFF, de-syncs master audio
    sign_in @user
    get workstation_url
    assert_response :success
    project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)

    patch workstation_ui_state_url, params: {
      project_uuid: project.uuid,
      ui_state: {
        theme: "saffron",
        mixer_open: false,
        auto_lanes: false,
        master_audio_sync: false,
        master_audio_sources: { workstation: true, dj: false, studio: true },
        updated_at_ms: 1762810000000
      }
    }, as: :json
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal "saffron", body.dig("ui_state", "theme")
    assert_equal false, body.dig("ui_state", "mixer_open")
    assert_equal false, body.dig("ui_state", "auto_lanes")
    assert_equal false, body.dig("ui_state", "master_audio_sync")

    # Reload for User A -> renders saffron theme, mixer hidden, automation OFF, master audio de-synced
    get workstation_url
    assert_response :success
    assert_select "#jaku_workstation[data-theme='saffron'][data-workstation-theme-value='saffron']"
    assert_select "#jaku_workstation[data-workstation-mixer-open-value='false']"
    assert_select "#jaku_workstation[data-workstation-auto-lanes-value='false']"
    assert_select "#jaku_workstation[data-workstation-master-audio-sync-value='false']"
    assert_select "footer[data-zone='mixer-console'].hidden"
    assert_select "button[data-workstation-target='autoLanesButton'][aria-pressed='false']"
    assert_select "button[data-workstation-target='masterAudioSyncButton'][aria-pressed='false']"

    # User B signs in -> still sees default midnight theme, mixer OPEN, automation ON, master audio SYNCED!
    sign_out @user
    sign_in user_b
    get workstation_url
    assert_response :success
    assert_select "#jaku_workstation[data-theme='midnight'][data-workstation-theme-value='midnight']"
    assert_select "#jaku_workstation[data-workstation-mixer-open-value='true']"
    assert_select "#jaku_workstation[data-workstation-auto-lanes-value='true']"
    assert_select "#jaku_workstation[data-workstation-master-audio-sync-value='true']"
    assert_select "footer[data-zone='mixer-console']:not(.hidden)"
    assert_select "button[data-workstation-target='autoLanesButton'][aria-pressed='true']"
    assert_select "button[data-workstation-target='masterAudioSyncButton'][aria-pressed='true']"
  end

  test "supports inline track rename persistence, manual decimal BPM, and master audio sync controls" do
    sign_in @user
    get workstation_url
    assert_response :success
    track = Track.order(:position, :id).first

    # Inline track rename UI controls and manual BPM input exist
    assert_select "#track_header_row_#{track.id} [data-mixer-target='trackNameLabel']"
    assert_select "[data-zone='transport'] input[data-workstation-target='bpmInput']"
    assert_select "[data-zone='master-meter'] button[data-workstation-target='masterAudioSyncButton']"
    assert_select "[data-zone='dj-beatgrid'] button[data-workstation-target='masterAudioSyncButton']"

    # Rename track via PATCH /workstation/mixer
    patch workstation_mixer_url, params: {
      mixer: {
        track_id: track.id,
        name: "01. Tabla Sub Bass"
      }
    }, as: :json
    assert_response :success
    track.reload
    assert_equal "01. Tabla Sub Bass", track.name
    assert_equal "01. Tabla Sub Bass", track.input_routing_jsonb["short_name"]

    # Manual decimal BPM via PATCH /workstation/timeline
    patch workstation_timeline_url, params: {
      timeline: { bpm: 137.5 }
    }, as: :json
    assert_response :success

    get workstation_url
    assert_response :success
    assert_select "#track_header_row_#{track.id}[data-track-name='01. Tabla Sub Bass']"
    assert_select "[data-workstation-target='bpmDisplay']", text: "137.5"

    # Studio page also exposes Master Audio Sync toggle
    get studio_url
    assert_response :success
    assert_select "button[data-studio-target='masterAudioSyncButton']"
  end

  test "loads owner uploaded sound elements on collaborator timeline while keeping ownership with uploader" do
    collaborator = User.create!(
      username: "collab_listener",
      email: "collab_listener@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    sign_in @user
    get workstation_url
    assert_response :success

    project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)
    track = project.tracks.order(:position, :id).first

    sound_item = @user.sound_library_items.new(project: project)
    sound_item.file.attach(
      io: StringIO.new("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\x77\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00"),
      filename: "owner_sitar_riff.wav",
      content_type: "audio/wav"
    )
    sound_item.save!

    patch workstation_timeline_url, params: {
      timeline: {
        tracks: [
          {
            id: track.id,
            clips: [
              {
                id: "clip_shared_sitar",
                title: "owner_sitar_riff.wav",
                kind: "audio",
                start_bar: 2.0,
                length_bars: 4.0,
                sound_library_item_id: sound_item.id
              }
            ]
          }
        ]
      }
    }, as: :json
    assert_response :success

    ProjectCollaborator.create!(
      project_slug: project.acl_slug,
      username: collaborator.username,
      email: collaborator.email,
      role: "EDITOR"
    )

    sign_out @user
    sign_in collaborator

    get workstation_url(project_uuid: project.uuid)
    assert_response :success

    # Collaborator does not own the file in their Sound Browser
    assert_select "#sound_library_item_#{sound_item.id}", count: 0
    assert_equal @user.id, sound_item.reload.user_id

    # Collaborator cannot delete the owner's sound library item
    assert_no_difference "SoundLibraryItem.count" do
      delete workstation_sound_library_item_url(sound_item)
      assert_response :not_found
    end

    # Collaborator's timeline canvas receives the clip with a playable blob URL
    get workstation_url(project_uuid: project.uuid)
    assert_response :success

    canvas = css_select("canvas#jaku-daw-timeline-canvas").first
    tracks_json = JSON.parse(canvas["data-daw-timeline-tracks-value"])
    rendered_track = tracks_json.find { |t| t["id"] == track.id }
    rendered_clip = rendered_track["clips"].find { |c| c["id"] == "clip_shared_sitar" }

    assert_not_nil rendered_clip
    assert_equal sound_item.id, rendered_clip["sound_library_item_id"]
    assert_match %r{\A/rails/active_storage/blobs/}, rendered_clip["url"].to_s

    # The resolved blob URL is actually fetchable/playable by the collaborator
    get rendered_clip["url"]
    assert_includes [ 200, 302 ], response.status

    # Hydration payloads (for collaborator and broadcast user: nil) also resolve the clip URL
    collab_hydration = WorkstationController.build_hydration_payload(project.reload, user: collaborator)
    collab_clip = collab_hydration[:tracks].find { |t| t[:id] == track.id }[:clips].find { |c| c[:id] == "clip_shared_sitar" }
    assert_match %r{\A/rails/active_storage/blobs/}, collab_clip[:url].to_s

    broadcast_hydration = WorkstationController.build_hydration_payload(project.reload, user: nil)
    broadcast_clip = broadcast_hydration[:tracks].find { |t| t[:id] == track.id }[:clips].find { |c| c[:id] == "clip_shared_sitar" }
    assert_match %r{\A/rails/active_storage/blobs/}, broadcast_clip[:url].to_s
  end

  test "renders multi-creator playback sync/individual controls and Master Out Main DSP strip and persists master_out + per-user sync preferences" do
    user_b = User.create!(
      username: "collab_playback_b",
      email: "collab_playback_b@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    sign_in @user
    get workstation_url
    assert_response :success
    project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)
    project.grant_collaborator!(user: user_b, role: "VIEWER")

    # Zone C exposes Playback Sync / Individual radiogroup
    assert_select "[data-zone='transport'] button[data-workstation-target='playbackModeButton'][data-playback-mode='sync'][aria-checked='true']"
    assert_select "[data-zone='transport'] button[data-workstation-target='playbackModeButton'][data-playback-mode='individual'][aria-checked='false']"

    # Zone E exposes Project Master Out & Main DSP channel strip with Sync DSP control
    assert_select "[data-zone='master-out-channel']"
    assert_select "[data-zone='master-out-channel'] button[data-workstation-target='mainDspSyncButton'][aria-pressed='true']"
    assert_select "[data-zone='master-out-channel'] input[data-workstation-target='masterOutGainSlider']"
    assert_select "[data-zone='master-out-channel'] input[data-workstation-target='masterDspHpfSlider']"
    assert_select "[data-zone='master-out-channel'] input[data-workstation-target='masterDspDriveSlider']"
    assert_select "[data-zone='master-out-channel'] input[data-workstation-target='masterDspCompSlider']"

    # Studio view also exposes Playback Sync / Individual and Main DSP sync controls
    get studio_url
    assert_response :success
    assert_select "button[data-studio-target='playbackModeButton'][data-playback-mode='sync']"
    assert_select "button[data-studio-target='playbackModeButton'][data-playback-mode='individual']"
    assert_select "button[data-studio-target='mainDspSyncButton']"

    # Persist User A's per-user playback_sync_mode: "individual" & master_dsp_sync: false
    patch workstation_ui_state_url, params: {
      project_uuid: project.uuid,
      ui_state: {
        playback_sync_mode: "individual",
        master_dsp_sync: false,
        updated_at_ms: 1762820000000
      }
    }, as: :json
    assert_response :success
    ui_body = JSON.parse(response.body)
    assert_equal "individual", ui_body.dig("ui_state", "playback_sync_mode")
    assert_equal false, ui_body.dig("ui_state", "master_dsp_sync")

    # Persist Project Master Out & Main DSP via PATCH /workstation/master_out through CrdtSyncEngine
    patch workstation_master_out_url, params: {
      hlc: "1762820005000-0001-node_a",
      client_node_id: "node_a",
      master_out: {
        master_volume_db: -3.2,
        master_dsp: {
          enabled: true,
          muted: false,
          hpf_hz: 75.0,
          lpf_hz: 16500.0,
          drive: 0.42,
          comp_threshold_db: -16.0,
          comp_ratio: 4.0,
          limiter_ceiling_db: -0.5
        }
      }
    }, as: :json
    assert_response :success
    master_body = JSON.parse(response.body)
    assert_equal "synced", master_body["status"]
    assert_in_delta(-3.2, master_body.dig("master_out", "master_volume_db"), 0.01)
    assert_in_delta 75.0, master_body.dig("master_out", "master_dsp", "hpf_hz"), 0.01
    assert_in_delta 0.42, master_body.dig("master_out", "master_dsp", "drive"), 0.01

    project.reload
    assert_in_delta(-3.2, project.master_volume_db, 0.01)
    assert_in_delta 75.0, project.master_dsp_config["hpf_hz"], 0.01
    assert_in_delta 0.42, project.master_dsp_config["drive"], 0.01

    # Reload for User A -> sees Individual playback mode & Main DSP sync OFF
    get workstation_url(project_uuid: project.uuid)
    assert_response :success
    assert_select "#jaku_workstation[data-workstation-playback-sync-mode-value='individual'][data-workstation-master-dsp-sync-value='false']"
    assert_select "[data-zone='transport'] button[data-playback-mode='individual'][aria-checked='true']"

    # User B (VIEWER) still sees default Sync mode & Main DSP Sync ON, and cannot mutate project master_out (403)
    sign_out @user
    sign_in user_b
    get workstation_url(project_uuid: project.uuid)
    assert_response :success
    assert_select "#jaku_workstation[data-workstation-playback-sync-mode-value='sync'][data-workstation-master-dsp-sync-value='true']"

    patch workstation_master_out_url(project_uuid: project.uuid), params: {
      master_out: { master_volume_db: -12.0 }
    }, as: :json
    assert_response :forbidden
    assert_in_delta(-3.2, project.reload.master_volume_db, 0.01)

    # Signed-out guest gets local_only and never mutates DB
    sign_out user_b
    patch workstation_master_out_url, params: {
      master_out: { master_volume_db: -15.0 }
    }, as: :json
    assert_response :success
    assert_equal "local_only", JSON.parse(response.body)["status"]
    assert_in_delta(-3.2, project.reload.master_volume_db, 0.01)
  end
end
