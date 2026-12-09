# frozen_string_literal: true

require "test_helper"

class CrdtBranchingTest < ActiveSupport::TestCase
  self.fixture_table_names = []

  setup do
    @user = User.create!(
      username: "branch_architect",
      email: "branch_architect@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    @project = Project.create!(
      name: "Branching Test Beat",
      project_type: "beat",
      user: @user,
      bpm: 124.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      settings_jsonb: {
        "timeline" => {
          "loop_enabled" => true,
          "loop_start_bar" => 1.0,
          "loop_end_bar" => 9.0,
          "markers" => [ { "id" => "m_intro", "bar" => 1.0, "label" => "Intro", "color" => "#f59e0b" } ]
        },
        "studio_note" => { "content" => "Initial v1 mix note", "tuning_hz" => "440 Hz" }
      }
    )
    @track_a = @project.tracks.create!(
      name: "01. 808 Sub",
      track_type: "audio",
      position: 0,
      volume_db: -2.0,
      pan: 0.0,
      muted: false,
      armed: true,
      input_routing_jsonb: {
        "number" => "01",
        "short_name" => "01. 808 Sub",
        "mixer_name" => "01. 808 Sub",
        "nr" => true,
        "clips" => [
          { "id" => "clip_v1_sub", "title" => "SUB V1", "kind" => "audio", "start_bar" => 1.0, "length_bars" => 4.0 }
        ],
        "automation" => [ { "bar" => 1.0, "value" => 0.7 } ]
      }
    )
    @track_b = @project.tracks.create!(
      name: "02. Lead Synth",
      track_type: "midi",
      position: 1,
      volume_db: -4.0,
      pan: 0.25,
      muted: false,
      input_routing_jsonb: {
        "number" => "02",
        "short_name" => "02. Lead Synth",
        "mixer_name" => "02. Lead Synth",
        "nr" => false,
        "clips" => [
          { "id" => "clip_v1_lead", "title" => "LEAD V1", "kind" => "midi", "start_bar" => 2.0, "length_bars" => 2.0 }
        ]
      }
    )
  end

  test "commits lossless snapshot branches, checks out earlier version to restore BPM, tracks, clips, and notes, and merges non-destructively" do
    # 1. Commit v1 baseline branch
    branch_v1 = CrdtSyncEngine.commit_branch!(
      @project,
      name: "v1-clean-groove",
      commit_message: "Baseline 124 BPM two-track mix",
      author: @user.username
    )
    assert_equal @project.id, branch_v1.project_id
    assert_equal 1, branch_v1.version_number
    assert branch_v1.snapshot_jsonb.dig("tracks").is_a?(Array)
    assert_equal 2, branch_v1.snapshot_jsonb["tracks"].size
    assert_in_delta 124.0, branch_v1.snapshot_jsonb.dig("project", "bpm").to_f, 0.01

    # 2. Mutate working project heavily: change BPM, rename & mute track_a, delete track_b, add track_c, edit note
    @project.update!(
      bpm: 148.5,
      time_signature_numerator: 3,
      settings_jsonb: @project.settings_jsonb.deep_merge(
        "studio_note" => { "content" => "Heavy 148.5 BPM drop pass", "tuning_hz" => "432 Hz" }
      )
    )
    @track_a.update!(
      name: "01. Distorted 808",
      volume_db: 1.5,
      muted: true,
      input_routing_jsonb: @track_a.input_routing_jsonb.merge(
        "clips" => [
          { "id" => "clip_v2_drop", "title" => "DROP SUB V2", "kind" => "audio", "start_bar" => 5.0, "length_bars" => 4.0 }
        ]
      )
    )
    @track_b.destroy!
    track_c = @project.tracks.create!(
      name: "03. Vocal Chop FX",
      track_type: "audio",
      position: 2,
      volume_db: -3.0,
      input_routing_jsonb: {
        "number" => "03",
        "clips" => [
          { "id" => "clip_v2_vox", "title" => "VOX CHOP", "kind" => "audio", "start_bar" => 3.0, "length_bars" => 2.0 }
        ]
      }
    )

    # 3. Commit v2 branch (child of v1)
    branch_v2 = CrdtSyncEngine.commit_branch!(
      @project,
      name: "v2-drop-experiment",
      commit_message: "148.5 BPM drop + vocal chop",
      author: @user.username
    )
    assert_equal branch_v1.id, branch_v2.parent_branch_id
    assert_equal 2, branch_v2.version_number
    assert_not_equal branch_v1.delta_vector, branch_v2.delta_vector

    # 4. Checkout v1 -> MUST actually restore 124 BPM, 4/4, original 2 tracks (including deleted Lead Synth!), clips, and notes!
    checkout_v1 = CrdtSyncEngine.checkout_branch!(
      @project,
      branch_v1,
      actor: @user.username,
      origin_node_id: "node_test",
      mode: "checkout"
    )
    assert checkout_v1[:ok]
    @project.reload
    assert_equal branch_v1.id, @project.crdt_branch_id
    assert_in_delta 124.0, @project.bpm.to_f, 0.01
    assert_equal 4, @project.time_signature_numerator
    assert_equal "Initial v1 mix note", @project.settings_jsonb.dig("studio_note", "content")
    assert_equal "440 Hz", @project.settings_jsonb.dig("studio_note", "tuning_hz")

    restored_tracks = @project.tracks.order(:position, :id).to_a
    assert_equal [ "01. 808 Sub", "02. Lead Synth" ], restored_tracks.map(&:name)
    assert_equal false, restored_tracks.first.muted
    assert_in_delta(-2.0, restored_tracks.first.volume_db, 0.01)
    assert_equal [ "clip_v1_sub" ], restored_tracks.first.input_routing_jsonb["clips"].map { |c| c["id"] }
    assert_equal [ "clip_v1_lead" ], restored_tracks.second.input_routing_jsonb["clips"].map { |c| c["id"] }
    assert_nil @project.tracks.find_by(uuid: track_c.uuid)

    # 5. Merge v2 into v1 -> non-destructively keeps Lead Synth AND brings in Vocal Chop FX + DROP SUB V2 clip!
    merge_res = CrdtSyncEngine.checkout_branch!(
      @project,
      branch_v2,
      actor: @user.username,
      origin_node_id: "node_test",
      mode: "merge"
    )
    assert merge_res[:ok]
    assert_equal "merge", merge_res[:mode]
    @project.reload
    merged_tracks = @project.tracks.order(:position, :id).to_a
    assert_equal 3, merged_tracks.size
    assert_includes merged_tracks.map(&:name), "02. Lead Synth"
    assert_includes merged_tracks.map(&:name), "03. Vocal Chop FX"
    sub_clip_ids = merged_tracks.first.input_routing_jsonb["clips"].map { |c| c["id"] }
    assert_includes sub_clip_ids, "clip_v1_sub"
    assert_includes sub_clip_ids, "clip_v2_drop"
  end

  test "prevents checking out a branch belonging to a different project" do
    other_project = Project.create!(name: "Other Song", project_type: "song", user: @user, bpm: 95.0)
    other_branch = CrdtSyncEngine.commit_branch!(other_project, name: "other-main", author: @user.username)

    assert_raises(ArgumentError) do
      CrdtSyncEngine.checkout_branch!(@project, other_branch, actor: @user.username)
    end
  end
end
