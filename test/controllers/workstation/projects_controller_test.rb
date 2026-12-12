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

  test "turbo_stream create reloads workstation in place with default state tailored to selected project type" do
    @owner.merge_workstation_ui_preferences!({ "theme" => "saffron", "mode" => "dj", "mixer_open" => true })
    sign_in @owner

    cases = [
      {
        project_type: "podcast",
        name: "Deep Tech Weekly",
        expected_bpm: "100",
        expected_mixer_open: "false",
        expected_auto_lanes: "false",
        expected_sound_browser_open: "false",
        expected_right_sidebar_open: "true",
        expected_right_sidebar_tool: "notes",
        expected_zoom: "80.0",
        expected_track: "01. Host Mic"
      },
      {
        project_type: "ringtone",
        name: "Sunrise Chime",
        expected_bpm: "128",
        expected_mixer_open: "false",
        expected_auto_lanes: "false",
        expected_sound_browser_open: "true",
        expected_right_sidebar_open: "false",
        expected_right_sidebar_tool: "chat",
        expected_zoom: "150.0",
        expected_track: "01. Signature Chime"
      },
      {
        project_type: "album",
        name: "Saanskara LP",
        expected_bpm: "120",
        expected_mixer_open: "true",
        expected_auto_lanes: "true",
        expected_sound_browser_open: "true",
        expected_right_sidebar_open: "true",
        expected_right_sidebar_tool: "branches",
        expected_zoom: "80.0",
        expected_track: "05. Album Master Bus"
      },
      {
        project_type: "beat",
        name: "Midnight 808",
        expected_bpm: "140",
        expected_mixer_open: "true",
        expected_auto_lanes: "true",
        expected_sound_browser_open: "true",
        expected_right_sidebar_open: "true",
        expected_right_sidebar_tool: "chat",
        expected_zoom: "100.0",
        expected_track: "01. 808 Sub Bass"
      }
    ]

    cases.each do |tc|
      user_projects_scope = @owner.projects.where.not(name: StudioBootstrapper::DEFAULT_PROJECT_NAME)
      assert_difference -> { user_projects_scope.count }, 1 do
        post workstation_projects_url,
             params: {
               project: {
                 name: tc[:name],
                 project_type: tc[:project_type],
                 seed_starter_tracks: "1"
               }
             },
             as: :turbo_stream
      end

      assert_response :success
      assert_equal "text/vnd.turbo-stream.html", response.media_type

      created = user_projects_scope.order(:id).last
      assert_equal tc[:project_type], created.project_type
      assert_equal Project::PROJECT_TYPES[tc[:project_type]][:default_note], created.settings_jsonb.dig("studio_note", "content")

      assert_select "turbo-stream[action='replace'][target='jaku_workstation']" do
        assert_select "turbo-frame#jaku_workstation" \
                      "[data-workstation-project-uuid-value='#{created.uuid}']" \
                      "[data-workstation-mode-value='create']" \
                      "[data-workstation-theme-value='saffron']" \
                      "[data-workstation-bpm-value='#{tc[:expected_bpm]}']" \
                      "[data-workstation-mixer-open-value='#{tc[:expected_mixer_open]}']" \
                      "[data-workstation-auto-lanes-value='#{tc[:expected_auto_lanes]}']" \
                      "[data-workstation-sound-browser-open-value='#{tc[:expected_sound_browser_open]}']" \
                      "[data-workstation-ai-lab-open-value='#{tc[:expected_right_sidebar_open]}']" \
                      "[data-workstation-zoom-value='#{tc[:expected_zoom]}']"
        assert_select "[data-zone='header']", /#{Regexp.escape(tc[:name])}/
        assert_select "#track_headers_list", /#{Regexp.escape(tc[:expected_track])}/
        assert_select "[data-right-sidebar-target='toolPanel'][data-panel-name='#{tc[:expected_right_sidebar_tool]}']" do |panels|
          assert_not_includes panels.first["class"].to_s.split, "hidden",
                              "Expected #{tc[:project_type]} to activate #{tc[:expected_right_sidebar_tool]} right sidebar panel"
        end
      end
    end
  end

  test "turbo_stream switch reloads workstation in place and updates daw timeline for the selected project" do
    sign_in @owner

    post workstation_projects_url,
         params: { project: { name: "Album Session", project_type: "album", bpm: 118, seed_starter_tracks: "1" } },
         as: :json
    assert_response :created
    album = Project.find(JSON.parse(response.body).dig("project", "id"))

    post workstation_projects_url,
         params: { project: { name: "Ringtone Session", project_type: "ringtone", bpm: 132, seed_starter_tracks: "1" } },
         as: :json
    assert_response :created
    ringtone = Project.find(JSON.parse(response.body).dig("project", "id"))

    # Switch back to Album via turbo_stream
    post switch_workstation_project_url(album), as: :turbo_stream
    assert_response :success
    assert_equal "text/vnd.turbo-stream.html", response.media_type

    assert_select "turbo-stream[action='replace'][target='jaku_workstation']" do
      assert_select "turbo-frame#jaku_workstation[data-workstation-project-uuid-value='#{album.uuid}'][data-workstation-bpm-value='118']"
      assert_select "[data-zone='header']", /Album Session/
      assert_select "#track_headers_list", /01\. Lead Vocals/
      assert_select "canvas#jaku-daw-timeline-canvas[data-daw-timeline-project-uuid-value='#{album.uuid}'][data-daw-timeline-bpm-value='118']" do |canvases|
        tracks_json = JSON.parse(canvases.first["data-daw-timeline-tracks-value"])
        config_json = JSON.parse(canvases.first["data-daw-timeline-config-value"])
        assert_includes tracks_json.map { |t| t["name"] }, "01. Lead Vocals"
        assert_equal 64, config_json["total_bars"]
      end
    end

    # Switch to Ringtone via turbo_stream and verify timeline updates to ringtone's tracks & config
    post switch_workstation_project_url(ringtone), as: :turbo_stream
    assert_response :success
    assert_equal "text/vnd.turbo-stream.html", response.media_type

    assert_select "turbo-stream[action='replace'][target='jaku_workstation']" do
      assert_select "turbo-frame#jaku_workstation[data-workstation-project-uuid-value='#{ringtone.uuid}'][data-workstation-bpm-value='132']"
      assert_select "canvas#jaku-daw-timeline-canvas[data-daw-timeline-project-uuid-value='#{ringtone.uuid}'][data-daw-timeline-bpm-value='132']" do |canvases|
        tracks_json = JSON.parse(canvases.first["data-daw-timeline-tracks-value"])
        config_json = JSON.parse(canvases.first["data-daw-timeline-config-value"])
        assert_includes tracks_json.map { |t| t["name"] }, "01. Signature Chime"
        assert_equal 16, config_json["total_bars"]
      end
    end
  end
end
