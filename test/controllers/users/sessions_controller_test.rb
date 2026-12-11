# frozen_string_literal: true

require "test_helper"

class Users::SessionsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    @user = User.create!(
      email: "signout_stream_test@example.com",
      username: "signout_stream_user",
      password: "password123",
      confirmed_at: Time.current
    )
  end

  test "sign in via turbo_stream loads last worked on project into workstation without page refresh" do
    older_project = Project.create!(
      user: @user,
      name: "Older Beat Session",
      project_type: "beat",
      bpm: 110.0,
      updated_at: 2.hours.ago
    )
    older_project.tracks.create!(name: "01. Old Kick", track_type: "audio", position: 0)

    last_project = Project.create!(
      user: @user,
      name: "Midnight Raga Master",
      project_type: "album",
      bpm: 136.0,
      updated_at: 5.minutes.ago
    )
    last_project.tracks.create!(name: "01. Sitar Lead", track_type: "audio", position: 0)
    last_project.tracks.create!(name: "02. Tabla Groove", track_type: "midi", position: 1)

    post user_session_path, params: {
      user: {
        login: @user.email,
        password: "password123"
      }
    }, as: :turbo_stream

    assert_response :success
    assert_includes response.media_type, "text/vnd.turbo-stream.html"
    assert_equal last_project.uuid, session[:active_workstation_project_uuid]
    assert_select "turbo-stream[action='replace'][target='jaku_workstation']", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template turbo-frame#jaku_workstation[data-workstation-user-id-value='#{@user.id}'][data-workstation-project-uuid-value='#{last_project.uuid}']", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #jyki_project_switcher", /Midnight Raga Master/
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #studio_auth_drawer[data-auth-drawer-open-value='false']", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template button#jyki_sound_browser_toggle", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template aside#jyki_sound_browser", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template aside#jyki_right_sidebar", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template aside#jyki_utility_rail", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #track_headers_list > [data-track-id]", count: 2
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #track_headers_list", /01\. Sitar Lead/
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #track_headers_list", /02\. Tabla Groove/
  end

  test "sign out via turbo_stream resets workstation to default signed-out state without page refresh" do
    sign_in @user

    delete destroy_user_session_path, as: :turbo_stream

    assert_response :success
    assert_includes response.media_type, "text/vnd.turbo-stream.html"
    assert_select "turbo-stream[action='replace'][target='jaku_workstation']", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template turbo-frame#jaku_workstation[data-workstation-user-id-value='0']", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #top_bar_auth_badge", /Sign In/i
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #studio_auth_drawer[data-auth-drawer-open-value='false']", count: 1
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #jyki_sound_browser", count: 0
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #jyki_sound_browser_toggle", count: 0
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #jyki_right_sidebar", count: 0
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #jyki_utility_rail", count: 0
    assert_select "turbo-stream[action='replace'][target='jaku_workstation'] template #track_headers_list > [data-track-id]", count: 4
  end
end
