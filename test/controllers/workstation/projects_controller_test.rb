# frozen_string_literal: true

require "test_helper"

class Workstation::ProjectsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    @owner = User.create!(
      username: "project_maker",
      email: "project_maker@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    @other_user = User.create!(
      username: "other_creator",
      email: "other_creator@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
  end

  test "requires authentication to create or list user projects" do
    post workstation_projects_url, params: { project: { name: "Anon Beat", project_type: "beat" } }, as: :json
    assert_response :unauthorized
  end

  test "creates custom projects across albums, ringtones, ads, comedy, and beats with starter templates and switches active workstation project" do
    sign_in @owner

    created_by_type = {}
    [
      [ "album", "Midnight Raga LP", 120 ],
      [ "ringtone", "Cosmic Alert Tone", 128 ],
      [ "ad", "Summer 30s Commercial Spot", 118 ],
      [ "comedy", "Late Night Stand-Up Sketch", 100 ],
      [ "beat", "808 Trap Anthem", 142 ]
    ].each do |ptype, name, bpm|
      assert_difference -> { Project.count }, 1 do
        post workstation_projects_url, params: {
          project: {
            name: name,
            project_type: ptype,
            bpm: bpm,
            time_signature_numerator: 4,
            time_signature_denominator: 4,
            description: "Created as #{ptype}",
            seed_starter_tracks: true
          }
        }, as: :json
      end
      assert_response :created
      body = JSON.parse(response.body)
      assert_equal true, body["ok"]
      assert_equal ptype, body.dig("project", "project_type")
      assert_equal name, body.dig("project", "name")

      proj = Project.find(body.dig("project", "id"))
      assert_equal @owner.id, proj.user_id
      assert proj.collaborator?(@owner)
      assert_operator proj.tracks.count, :>=, 2, "Template #{ptype} should seed starter tracks"
      assert_equal 1, proj.crdt_branches.count, "New project should start with an initial v1 CRDT branch snapshot"
      created_by_type[ptype] = proj
    end

    # The most recently created project ("808 Trap Anthem") is now active in the workstation
    get workstation_url
    assert_response :success
    assert_select "#jaku_workstation[data-workstation-project-uuid-value='#{created_by_type['beat'].uuid}']"
    assert_select "[data-zone='header']", /808 Trap Anthem/

    # Switch to the Comedy project via POST /workstation/projects/:id/switch
    comedy = created_by_type["comedy"]
    post switch_workstation_project_url(comedy)
    assert_redirected_to root_path

    get workstation_url
    assert_response :success
    assert_select "#jaku_workstation[data-workstation-project-uuid-value='#{comedy.uuid}']"
    assert_select "[data-zone='header']", /Late Night Stand-Up Sketch/

    # Other user cannot switch to or delete @owner's private project
    sign_out @owner
    sign_in @other_user
    post switch_workstation_project_url(comedy), as: :json
    assert_response :forbidden

    assert_no_difference -> { Project.count } do
      delete workstation_project_url(comedy), as: :json
    end
    assert_response :forbidden

    # Owner can delete their own custom project
    sign_out @other_user
    sign_in @owner
    assert_difference -> { Project.count }, -1 do
      delete workstation_project_url(comedy), as: :json
    end
    assert_response :success
  end
end
