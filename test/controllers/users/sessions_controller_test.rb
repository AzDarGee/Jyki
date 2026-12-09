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

  test "sign in via turbo_stream adds sound browser, toggle, and right sidebar and closes auth drawer" do
    post user_session_path, params: {
      user: {
        login: @user.email,
        password: "password123"
      }
    }, as: :turbo_stream

    assert_response :success
    assert_includes response.media_type, "text/vnd.turbo-stream.html"
    assert_select "turbo-stream[action='replace'][target='studio_auth_drawer'] template #studio_auth_drawer[data-auth-drawer-open-value='false']", count: 1
    assert_select "turbo-stream[action='prepend'][target='jyki_create_sub_nav'] template button#jyki_sound_browser_toggle", count: 1
    assert_select "turbo-stream[action='prepend'][target='jyki_create_workspace'] template aside#jyki_sound_browser", count: 1
    assert_select "turbo-stream[action='append'][target='jaku_stage_body'] template aside#jyki_right_sidebar", count: 1
    assert_select "turbo-stream[action='append'][target='jaku_stage_body'] template aside#jyki_utility_rail", count: 1
  end

  test "sign out via turbo_stream removes right sidebar, utility rail, and sound browser" do
    sign_in @user

    delete destroy_user_session_path, as: :turbo_stream

    assert_response :success
    assert_includes response.media_type, "text/vnd.turbo-stream.html"
    assert_select "turbo-stream[action='remove'][target='jyki_right_sidebar']", count: 1
    assert_select "turbo-stream[action='remove'][target='jyki_utility_rail']", count: 1
    assert_select "turbo-stream[action='remove'][target='jyki_sound_browser']", count: 1
    assert_select "turbo-stream[action='remove'][target='jyki_sound_browser_toggle']", count: 1
  end
end
