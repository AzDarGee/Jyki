# frozen_string_literal: true

require "test_helper"

class ApplicationCableConnectionTest < ActionCable::Connection::TestCase
  tests ApplicationCable::Connection
  self.fixture_table_names = []

  test "connects with deterministic guest collaborator profile from client_node_id" do
    connect params: { client_node_id: "node_tab_01", guest_name: "Aria_Guest" }

    assert_equal "node_tab_01", connection.collaborator_profile[:node_id]
    assert_equal "aria_guest", connection.collaborator_profile[:username]
    assert connection.collaborator_profile[:color_hex].present?
  end
end

class StudioSyncChannelTest < ActionCable::Channel::TestCase
  self.fixture_table_names = []

  setup do
    @user = User.create!(
      username: "aria_mastering",
      email: "aria_mastering@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    @project = StudioBootstrapper.ensure_default_project!
    @track = @project.tracks.order(:position).first
    @clip = @track.track_clips.order(:start_tick).first
    @stream_name = "studio_project_#{@project.uuid}"

    stub_connection(
      current_user: @user,
      collaborator_profile: {
        node_id: "node_peer_1",
        username: "aria_mastering",
        display_name: "Aria (Mastering)",
        role: "EDITOR",
        color_hex: "#10b981"
      }
    )
  end

  test "rejects unauthenticated subscription when user is not signed in" do
    stub_connection(current_user: nil, collaborator_profile: nil)
    subscribe(project_uuid: @project.uuid, client_node_id: "node_anon")

    assert subscription.rejected?
    assert_no_streams
  end

  test "rejects signed-in user who is not in the project collaborator ACL" do
    outsider = User.create!(
      username: "channel_outsider",
      email: "channel_outsider@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    stub_connection(current_user: outsider, collaborator_profile: { node_id: "node_out", username: "channel_outsider" })
    subscribe(project_uuid: @project.uuid, client_node_id: "node_out")

    assert subscription.rejected?
    assert_no_streams
  end

  test "blocks crdt_delta mutations from VIEWER collaborator role" do
    viewer = User.create!(
      username: "channel_viewer",
      email: "channel_viewer@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    @project.grant_collaborator!(user: viewer, role: "VIEWER")
    stub_connection(current_user: viewer, collaborator_profile: { node_id: "node_view", username: "channel_viewer", role: "VIEWER" })
    subscribe(project_uuid: @project.uuid, client_node_id: "node_view")
    assert subscription.confirmed?

    initial_vol = @track.volume_db
    perform :crdt_delta, {
      op_id: "op_viewer_blocked",
      origin_node_id: "node_view",
      actor: "channel_viewer",
      entity_type: "Track",
      entity_uuid: @track.uuid,
      action: "update",
      changes: { "volume_db" => -12.0 },
      hlc: "1762809150099-0001-node_view"
    }
    assert_in_delta initial_vol, @track.reload.volume_db, 0.001
  end

  test "subscribes to project stream and broadcasts presence_join and presence_leave" do
    assert_broadcasts(@stream_name, 1) do
      subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1")
    end

    assert subscription.confirmed?
    assert_has_stream @stream_name

    assert_broadcasts(@stream_name, 1) do
      unsubscribe
    end
  end

  test "crdt_delta applies HLC LWW mutation to PostgreSQL and broadcasts crdt_delta_ack" do
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1")

    assert_broadcasts(@stream_name, 1) do
      perform :crdt_delta, {
        op_id: "op_ws_vol_1",
        origin_node_id: "node_peer_1",
        actor: "aria_mastering",
        entity_type: "Track",
        entity_uuid: @track.uuid,
        action: "update",
        changes: { "volume_db" => -6.25, "soloed" => true },
        hlc: "1762809150000-0001-node_peer_1"
      }
    end

    @track.reload
    assert_in_delta(-6.25, @track.volume_db, 0.001)
    assert_equal true, @track.soloed
    assert_equal "1762809150000-0001-node_peer_1", @track.state_jsonb.dig("hlc", "volume_db")
  end

  test "ephemeral_telemetry broadcasts cursor and fader state with zero database writes" do
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1")

    assert_no_difference -> { Track.count + TrackClip.count + StudioChatMessage.count } do
      assert_broadcasts(@stream_name, 1) do
        perform :ephemeral_telemetry, {
          cursor_tick: 7680,
          cursor_track_uuid: @track.uuid,
          dragging_clip_uuid: @clip.uuid,
          preview_start_tick: 11520,
          live_fader: { track_uuid: @track.uuid, volume_db: -3.2, pan: -0.1 }
        }
      end
    end
  end

  test "chat_message and switch_or_snapshot_branch persist and broadcast to studio peers" do
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1")

    assert_difference -> { StudioChatMessage.count }, 1 do
      assert_broadcasts(@stream_name, 1) do
        perform :chat_message, {
          body: "Locking Sitar transient bus at -1.5dB",
          sender_name: "Aria (Mastering)",
          sender_role: "EDITOR"
        }
      end
    end

    assert_difference -> { CrdtBranch.count }, 1 do
      assert_broadcasts(@stream_name, 1) do
        perform :switch_or_snapshot_branch, {
          branch_name: "sitar-stem-v2"
        }
      end
    end

    assert_equal "sitar-stem-v2", @project.reload.crdt_branch.name
  end

  test "presence_announce broadcasts peer presence with zero DB writes" do
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1")

    assert_no_difference -> { Project.count + Track.count + CrdtBranch.count } do
      assert_broadcasts(@stream_name, 1) do
        perform :presence_announce, {}
      end
    end
  end

  test "suppresses transport broadcast in individual playback mode while keeping cursor telemetry" do
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1", playback_mode: "individual")

    broadcast_messages = capture_broadcasts(@stream_name) do
      perform :ephemeral_telemetry, {
        playback_mode: "individual",
        master_out_synced: false,
        cursor_bar: 3.5,
        transport: { playing: true, playhead_bar: 3.5 },
        live_master_volume: -9.0,
        live_master_dsp: { drive: 0.8 }
      }
    end

    assert_equal 1, broadcast_messages.size
    msg = broadcast_messages.first
    assert_equal "ephemeral_telemetry", msg["type"]
    assert_equal "individual", msg["playback_mode"]
    assert_equal false, msg["master_out_synced"]
    assert_in_delta 3.5, msg["cursor_bar"], 0.001
    assert_nil msg["transport"], "Individual playback mode must NOT broadcast transport commands to peers"
    assert_nil msg["live_master_volume"], "De-synced master out must NOT broadcast live_master_volume to peers"
    assert_nil msg["live_master_dsp"], "De-synced master out must NOT broadcast live_master_dsp to peers"
  end

  test "strips transport and master DSP telemetry from read-only VIEWER collaborators" do
    viewer = User.create!(
      username: "viewer_listener",
      email: "viewer_listener@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    @project.grant_collaborator!(user: viewer, role: "VIEWER")
    stub_connection(current_user: viewer, collaborator_profile: { node_id: "node_viewer", username: "viewer_listener", role: "VIEWER" })
    subscribe(project_uuid: @project.uuid, client_node_id: "node_viewer", playback_mode: "sync")

    broadcast_messages = capture_broadcasts(@stream_name) do
      perform :ephemeral_telemetry, {
        playback_mode: "sync",
        master_out_synced: true,
        cursor_bar: 2.0,
        transport: { playing: true, playhead_bar: 2.0 },
        live_master_volume: -10.0,
        live_master_dsp: { drive: 0.9 }
      }
    end

    assert_equal 1, broadcast_messages.size
    msg = broadcast_messages.first
    assert_nil msg["transport"], "VIEWER must not hijack synced playback transport"
    assert_nil msg["live_master_volume"], "VIEWER must not broadcast master out gain"
    assert_nil msg["live_master_dsp"], "VIEWER must not broadcast Main DSP parameters"
  end

  test "caches synced transport state and returns authoritative master_sync_state on request_master_sync" do
    @project.update!(
      master_volume_db: -2.5,
      settings_jsonb: (@project.settings_jsonb || {}).merge("master_dsp" => { "enabled" => true, "hpf_hz" => 65.0, "drive" => 0.35 })
    )
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1", playback_mode: "sync", master_out_synced: true)

    perform :ephemeral_telemetry, {
      playback_mode: "sync",
      master_out_synced: true,
      transport: { playing: true, recording: false, playhead_bar: 5.25, sent_at_ms: 1_762_809_999_000 },
      live_master_volume: -2.5,
      live_master_dsp: { hpf_hz: 65.0, drive: 0.35 }
    }

    assert_no_difference -> { Project.count + Track.count } do
      broadcasts = capture_broadcasts(@stream_name) do
        perform :request_master_sync, {}
      end
      assert_equal "master_sync_request", broadcasts.last["type"]
    end

    last_tx = transmissions.last
    assert_equal "master_sync_state", last_tx["type"]
    assert_in_delta(-2.5, last_tx.dig("master_out", "master_volume_db"), 0.01)
    assert_in_delta 65.0, last_tx.dig("master_out", "master_dsp", "hpf_hz"), 0.01
    assert_in_delta 0.35, last_tx.dig("master_out", "master_dsp", "drive"), 0.01
    assert_equal true, last_tx.dig("transport", "playing")
    assert_in_delta 5.25, last_tx.dig("transport", "playhead_bar"), 0.01
  end

  test "playback_mode_update broadcasts peer playback and master out sync status with zero DB writes" do
    subscribe(project_uuid: @project.uuid, client_node_id: "node_peer_1")

    assert_no_difference -> { Project.count + Track.count + ProjectCollaborator.count } do
      broadcasts = capture_broadcasts(@stream_name) do
        perform :playback_mode_update, {
          playback_mode: "individual",
          master_out_synced: true,
          main_dsp_synced: false
        }
      end
      assert_equal 1, broadcasts.size
      assert_equal "peer_playback_mode", broadcasts.first["type"]
      assert_equal "individual", broadcasts.first["playback_mode"]
      assert_equal true, broadcasts.first["master_out_synced"]
      assert_equal false, broadcasts.first["main_dsp_synced"]
    end
  end
end
