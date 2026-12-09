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

  test "sign out via turbo_stream removes right sidebar, utility rail, and sound browser" do
    sign_in @user

    delete destroy_user_session_path, as: :turbo_stream

    assert_response :success
    assert_includes response.media_type, "text/vnd.turbo-stream.html"
    assert_select "turbo-stream[action='remove'][target='jyki_right_sidebar']", count: 1
    assert_select "turbo-stream[action='remove'][target='jyki_utility_rail']", count: 1
    assert_select "turbo-stream[action='remove'][target='jyki_sound_browser']", count: 1
  end
end
