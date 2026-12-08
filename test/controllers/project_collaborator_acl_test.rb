# frozen_string_literal: true

require "test_helper"

class ProjectCollaboratorAclControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    Project.where(name: WorkstationController::WORKSTATION_PROJECT_NAME).destroy_all
    @owner = create_user("proj_owner")
    @outsider = create_user("proj_outsider")
    @invited = create_user("proj_invited")

    # Owner bootstraps the workstation project and becomes its OWNER in the ACL
    sign_in @owner
    get workstation_url
    assert_response :success
    @project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)
    @track = @project.tracks.order(:position, :id).first
    sign_out @owner
  end

  test "blocks non-ACL signed-in users from viewing or mutating the project across all endpoints" do
    sign_in @outsider

    # 1. Workstation view renders locked gate and hides right sidebar / CRDT sync
    get workstation_url
    assert_response :success
    assert_select "#project_acl_locked_gate"
    assert_select "#jaku_workstation[data-project-acl-locked='true']"
    assert_select "#jyki_right_sidebar", count: 0
    assert_select "[data-zone='utility-rail']", count: 0
    assert_select "#jaku_workstation[data-controller*='crdt-sync']", count: 0

    # 2. Workstation mutation endpoints reject with 403 and do not mutate DB
    assert_no_difference -> { Track.count } do
      post workstation_tracks_url, params: { track: { kind: "audio", name: "Unauthorized Track" } }, as: :json
    end
    assert_response :forbidden

    patch workstation_mixer_url, params: { mixer: { track_id: @track.id, muted: true } }, as: :json
    assert_response :forbidden
    assert_not @track.reload.muted?

    patch workstation_timeline_url, params: { timeline: { bpm: 155 } }, as: :json
    assert_response :forbidden
    assert_in_delta 128.0, @project.reload.bpm.to_f, 0.01

    assert_no_difference -> { Track.count } do
      delete workstation_track_url(@track.id), as: :json
    end
    assert_response :forbidden

    post workstation_ai_analysis_url, params: { ai: { prompt: "Check mix", mode: "Mix Critic" } }, as: :json
    assert_response :forbidden

    # 3. Core REST endpoints (Projects, Tracks, TrackClips) reject with 403
    get project_url(@project), as: :json
    assert_response :forbidden

    patch project_url(@project), params: { project: { bpm: 144 } }, as: :json
    assert_response :forbidden

    assert_no_difference -> { Track.count } do
      post project_tracks_url(@project), params: { track: { name: "Blocked", track_type: "audio" } }, as: :json
    end
    assert_response :forbidden

    patch track_url(@track), params: { track: { muted: true } }, as: :json
    assert_response :forbidden

    assert_no_difference -> { TrackClip.count } do
      post track_track_clips_url(@track), params: { track_clip: { start_tick: 0, duration_ticks: 3840 } }, as: :json
    end
    assert_response :forbidden

    # 4. Right sidebar endpoints reject with 403
    assert_no_difference -> { StudioChatMessage.count } do
      post studio_chat_messages_url, params: { chat_message: { body: "Intruder msg" } }, as: :turbo_stream
    end
    assert_response :forbidden

    assert_no_difference -> { CrdtBranch.count } do
      post right_sidebar_branches_url, params: { crdt_branch: { name: "intruder-branch" } }, as: :turbo_stream
    end
    assert_response :forbidden

    post right_sidebar_save_note_url, params: { studio_note: { content: "Hacked note", tuning_hz: "432 Hz" } }, as: :json
    assert_response :forbidden

    # 5. Outsider cannot grant themselves collaborator ACL access
    assert_no_difference -> { ProjectCollaborator.count } do
      post studio_auth_collaborators_url, params: {
        project_id: @project.id,
        collaborator: { username: @outsider.username, role: "EDITOR" }
      }, as: :turbo_stream
    end
    assert_response :forbidden
  end

  test "owner grants, updates to VIEWER, and revokes collaborator access in Roles & ACL" do
    # 1. Owner grants @invited EDITOR access
    sign_in @owner
    assert_difference -> { @project.project_collaborators.count }, 1 do
      post studio_auth_collaborators_url, params: {
        project_id: @project.id,
        collaborator: { username: @invited.username, role: "EDITOR" }
      }, as: :turbo_stream
    end
    assert_response :success
    collab = @project.project_collaborators.find_by!(username: @invited.username)
    assert_equal "EDITOR", collab.role
    sign_out @owner

    # 2. @invited can now view workstation and edit project
    sign_in @invited
    get workstation_url
    assert_response :success
    assert_select "#project_acl_locked_gate", count: 0
    assert_select "#jyki_right_sidebar"

    patch workstation_timeline_url, params: { timeline: { bpm: 134 } }, as: :json
    assert_response :success
    assert_in_delta 134.0, @project.reload.bpm.to_f, 0.01

    # @invited (EDITOR) cannot manage ACL
    post studio_auth_collaborators_url, params: {
      project_id: @project.id,
      collaborator: { username: @outsider.username, role: "EDITOR" }
    }, as: :turbo_stream
    assert_response :forbidden
    sign_out @invited

    # 3. Owner downgrades @invited to VIEWER (Read-Only)
    sign_in @owner
    patch studio_auth_collaborator_url(collab), params: {
      collaborator: { role: "VIEWER" }
    }, as: :turbo_stream
    assert_response :success
    assert_equal "VIEWER", collab.reload.role
    sign_out @owner

    # 4. @invited (VIEWER) can still read project, but writes return 403
    sign_in @invited
    get project_url(@project), as: :json
    assert_response :success

    patch workstation_timeline_url, params: { timeline: { bpm: 150 } }, as: :json
    assert_response :forbidden
    assert_in_delta 134.0, @project.reload.bpm.to_f, 0.01
    sign_out @invited

    # 5. Owner revokes @invited
    sign_in @owner
    assert_difference -> { @project.project_collaborators.count }, -1 do
      delete studio_auth_collaborator_url(collab), as: :turbo_stream
    end
    assert_response :success
    sign_out @owner

    # 6. @invited is now locked out again
    sign_in @invited
    get workstation_url
    assert_response :success
    assert_select "#project_acl_locked_gate"

    get project_url(@project), as: :json
    assert_response :forbidden
  end

  private

    def create_user(handle)
      User.create!(
        username: handle,
        email: "#{handle}@example.com",
        password: "password123",
        password_confirmation: "password123",
        confirmed_at: Time.current
      )
    end
end
