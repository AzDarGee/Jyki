# frozen_string_literal: true

require "application_system_test_case"

class CrdtRealtimeSyncTest < ApplicationSystemTestCase
  self.fixture_table_names = []

  teardown do
    [ :peer_a, :peer_b, :guest ].each do |sess|
      Capybara.using_session(sess) { visit "about:blank" }
    rescue StandardError
      nil
    end
    Project.where(name: WorkstationController::WORKSTATION_PROJECT_NAME).destroy_all
    Project.where(slug: "saanskara-raga-session").destroy_all
    ProjectCollaborator.where(username: [ "sync_peer_a", "sync_peer_b" ]).destroy_all
    CrdtBranch.where("name LIKE ? OR name LIKE ?", "realtime-%", "snapshot-%").destroy_all
    StudioChatMessage.where("body LIKE ?", "CRDT live%").destroy_all
    User.where(username: [ "sync_peer_a", "sync_peer_b" ]).destroy_all
  end

  test "syncs all edits in real time between two live browsers on Workstation view" do
    user_a = User.create!(
      username: "sync_peer_a",
      email: "sync_peer_a@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    user_b = User.create!(
      username: "sync_peer_b",
      email: "sync_peer_b@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    # Warm up workstation seed cleanly before opening parallel sessions
    Capybara.using_session(:peer_a) do
      sign_in_via_drawer(user_a.email, "password123")
      visit workstation_url
      assert_selector "#jaku_workstation[data-crdt-connected='true']", wait: 10
      assert_selector "#jyki_right_sidebar"
    end

    workstation_project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)
    workstation_project.grant_collaborator!(user: user_b, role: "EDITOR")

    Capybara.using_session(:peer_b) do
      sign_in_via_drawer(user_b.email, "password123")
      visit workstation_url
      assert_selector "#jaku_workstation[data-crdt-connected='true']", wait: 10
      assert_selector "#jaku_workstation[data-crdt-peer-count='2']", wait: 10
      assert_selector "#jyki_right_sidebar"
    end

    # Open an anonymous guest session: must NOT see right-side drawer and must NOT be affected by Peer A/B edits
    Capybara.using_session(:guest) do
      visit workstation_url
      assert_no_selector "#jyki_right_sidebar"
      assert_no_selector "[data-zone='utility-rail']"
      assert_equal "128", find("[data-workstation-target='bpmDisplay']").text
    end

    Capybara.using_session(:peer_a) do
      assert_selector "#jaku_workstation[data-crdt-peer-count='2']", wait: 10

      # 1. Edit BPM (128 -> 132)
      find("[data-workstation-target='bpmDisplay']").click
      assert_equal "132", find("[data-workstation-target='bpmDisplay']").text

      # 2. Switch Theme (midnight -> saffron) — must stay local to Peer A and NOT change Peer B's theme!
      find("[data-workstation-target='themeButton']").click
      assert_selector "#jaku_workstation[data-theme='saffron']"

      # 3. Mixer Mute + Gain edit on Track 1
      first_row = first("[data-mixer-target='trackHeaderRow']")
      @first_track_id = first_row["data-track-id"]
      first_row.find("button[data-flag='muted']").click
      page.execute_script(<<~JS, @first_track_id)
        const slider = document.querySelector(`input[data-mixer-target='headerGainSlider'][data-track-id='${arguments[0]}']`);
        slider.value = "-6.0";
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      JS

      # 4. Toggle Timeline Snap button
      find("[data-workstation-target='snapToggleButton']").click
      assert_equal "false", find("[data-workstation-target='snapToggleButton']")["aria-pressed"]

      # 5. Drop a new clip onto the Timeline Canvas
      @initial_clip_count = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
      page.execute_script(<<~JS, @first_track_id.to_i)
        document.getElementById("jaku-daw-timeline-canvas").dispatchEvent(
          new CustomEvent("daw-timeline:drop-clip", {
            detail: { title: "CRDT Live Loop", kind: "audio", trackId: arguments[0], placeAtPlayhead: true }
          })
        );
      JS
      assert_selector "#jaku-daw-timeline-canvas[data-clip-count='#{@initial_clip_count + 1}']", wait: 5
    end

    # Verify Peer B received BPM, Mute, Gain, Snap, and Clip changes in real time (NO reload!),
    # while keeping Peer B's own theme ("midnight") untouched!
    Capybara.using_session(:peer_b) do
      assert_selector "[data-workstation-target='bpmDisplay']", text: "132", wait: 8
      assert_selector "#jaku_workstation[data-theme='midnight']"
      assert_selector "#track_header_row_#{@first_track_id} button[data-flag='muted'][aria-pressed='true']", wait: 8
      assert_selector "[data-mixer-target='headerGainReadout'][data-track-id='#{@first_track_id}']", text: "-6.0 dB", wait: 8
      assert_selector "[data-workstation-target='snapToggleButton'][aria-pressed='false']", wait: 8
      assert_selector "#jaku-daw-timeline-canvas[data-clip-count='#{@initial_clip_count + 1}']", wait: 8
    end

    # Verify anonymous guest session was NOT affected by Peer A's live edits (neither live nor after reload!)
    Capybara.using_session(:guest) do
      assert_equal "128", find("[data-workstation-target='bpmDisplay']").text
      assert_selector "#jaku_workstation[data-theme='midnight']"
      assert_no_selector "#jyki_right_sidebar"
      visit workstation_url
      assert_equal "128", find("[data-workstation-target='bpmDisplay']").text
      assert_no_selector "#jyki_right_sidebar"
    end

    # 6. Add Track & Delete Track real-time sync
    Capybara.using_session(:peer_a) do
      @before_tracks = find("[data-workstation-target='trackCount']").text.to_i
      find("[data-workstation-target='trackCreatorToggleBtn']").click
      find("#jaku-add-empty-track-body button[data-action='click->workstation#addEmptyTrack'][data-track-kind='midi']").click
      assert_selector "[data-workstation-target='trackCount']", text: (@before_tracks + 1).to_s, wait: 8
      @new_track_id = all("[data-mixer-target='trackHeaderRow']").last["data-track-id"]
    end

    Capybara.using_session(:peer_b) do
      assert_selector "[data-workstation-target='trackCount']", text: (@before_tracks + 1).to_s, wait: 8
      assert_selector "#track_header_row_#{@new_track_id}", wait: 8
    end

    Capybara.using_session(:peer_a) do
      find("#track_header_row_#{@new_track_id} button[data-action='click->workstation#deleteTrack:stop']").click
      assert_no_selector "#track_header_row_#{@new_track_id}", wait: 8
    end

    Capybara.using_session(:peer_b) do
      assert_no_selector "#track_header_row_#{@new_track_id}", wait: 8
      assert_selector "[data-workstation-target='trackCount']", text: @before_tracks.to_s, wait: 8
    end

    # 7. Chat message, CRDT Branch commit & Studio Note live sync
    Capybara.using_session(:peer_a) do
      find("[data-right-sidebar-target='chatBodyInput']").set("CRDT live workstation hello")
      find("button[aria-label='Send chat message']").click

      find("button[data-tool='branches']").click
      find("[data-right-sidebar-target='branchNameInput']").set("realtime-ws-v1")
      click_button "Commit Branch"

      find("button[data-tool='notes']").click
      note_input = find("[data-right-sidebar-target='noteContentInput']")
      note_input.set("Live CRDT synced mix note 432Hz")
    end

    Capybara.using_session(:peer_b) do
      assert_selector "#jyki_chat_messages", text: "CRDT live workstation hello", wait: 8
      find("button[data-tool='branches']").click
      assert_selector "#crdt_branches_list", text: "realtime-ws-v1", wait: 8
      find("button[data-tool='notes']").click
      assert_selector "[data-right-sidebar-target='noteContentInput']", wait: 8
      assert_equal "Live CRDT synced mix note 432Hz", find("[data-right-sidebar-target='noteContentInput']").value
    end

    # 8. Create <-> DJ mode switching stays local per browser (NO cross-browser sync), while DJ quantize still syncs
    Capybara.using_session(:peer_a) do
      find("button[data-mode='dj']").click
      assert_selector "[data-workstation-target='djWorkspace']", visible: true
      find("[data-dj-beatgrid-target='quantizeButton']").click
      assert_selector "[data-dj-beatgrid-target='quantizeButton']", text: "QUANTIZE OFF"
    end

    Capybara.using_session(:peer_b) do
      # Peer B must remain in Create mode (not forced into DJ mode by Peer A)
      sleep 0.5
      assert_selector "[data-workstation-target='createWorkspace']", visible: true
      assert_no_selector "[data-workstation-target='djWorkspace']", visible: true

      # Peer B switches locally to DJ mode -> sees synced DJ quantize state
      find("button[data-mode='dj']").click
      assert_selector "[data-workstation-target='djWorkspace']", visible: true
      assert_selector "[data-dj-beatgrid-target='quantizeButton']", text: "QUANTIZE OFF", wait: 8
    end

    # When Peer A switches back from DJ -> Create, Peer B must remain in DJ mode
    Capybara.using_session(:peer_a) do
      find("button[data-mode='create']").click
      assert_selector "[data-workstation-target='createWorkspace']", visible: true
    end

    Capybara.using_session(:peer_b) do
      sleep 0.5
      assert_selector "[data-workstation-target='djWorkspace']", visible: true
      assert_no_selector "[data-workstation-target='createWorkspace']", visible: true
    end
  end

  test "syncs all edits in real time between two live browsers on Studio view" do
    user_a = User.create!(
      username: "sync_peer_a",
      email: "sync_peer_a@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    user_b = User.create!(
      username: "sync_peer_b",
      email: "sync_peer_b@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    studio_project = StudioBootstrapper.ensure_default_project!
    studio_project.grant_collaborator!(user: user_a, role: "OWNER")
    studio_project.grant_collaborator!(user: user_b, role: "EDITOR")

    Capybara.using_session(:peer_a) do
      sign_in_via_drawer(user_a.email, "password123")
      visit studio_url
      assert_selector "#saanskara-daw[data-crdt-connected='true']", wait: 10
    end

    Capybara.using_session(:peer_b) do
      sign_in_via_drawer(user_b.email, "password123")
      visit studio_url
      assert_selector "#saanskara-daw[data-crdt-connected='true']", wait: 10
      assert_selector "#saanskara-daw[data-crdt-peer-count='2']", wait: 10
    end

    Capybara.using_session(:peer_a) do
      assert_selector "#saanskara-daw[data-crdt-peer-count='2']", wait: 10

      # 1. Edit BPM
      page.execute_script(<<~JS)
        const el = document.querySelector("[data-studio-target='bpmInput']");
        el.value = "138";
        el.dispatchEvent(new Event("change", { bubbles: true }));
      JS

      # 2. Switch Theme to saffron
      find("button[data-set-theme='saffron']").click
      assert_selector "#saanskara-daw[data-theme='saffron']"

      # 3. Change Raga Scale
      find("[data-studio-target='scaleSelect']").select("YAMAN")

      # 4. Mute Track 1 & adjust volume
      first_row = first("[data-track-row-id]")
      @studio_track_id = first_row["data-track-row-id"]
      first_row.find("button[data-field='muted']").click
      page.execute_script(<<~JS, @studio_track_id)
        const slider = document.querySelector(`input[data-track-id='${arguments[0]}'][data-action*='changeTrackVolume']`);
        slider.value = "-5.5";
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      JS

      # 5. Add Track (+ MIDI)
      @studio_initial_tracks = all("[data-track-row-id]").size
      find("button[data-action='click->studio#addTrack'][data-track-type='midi']").click
      assert_selector "[data-studio-target='trackCountBadge']", text: "#{@studio_initial_tracks + 1} Tracks", wait: 8
      @studio_new_track_id = all("[data-track-row-id]").last["data-track-row-id"]

      # 6. Double-click canvas to create clip
      @studio_initial_clips = find("[data-studio-target='clipCountBadge']").text.to_i
      page.execute_script(<<~JS)
        const c = document.getElementById("waveform-canvas");
        const r = c.getBoundingClientRect();
        c.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: r.left + 120, clientY: r.top + 55 }));
      JS
      assert_selector "[data-studio-target='clipCountBadge']", text: "#{@studio_initial_clips + 1} Clips", wait: 8
    end

    # Verify Peer B received all Studio edits in real time (NO reload!),
    # while keeping Peer B's own theme ("midnight") untouched!
    Capybara.using_session(:peer_b) do
      assert_selector "[data-studio-target='trackCountBadge']", text: "#{@studio_initial_tracks + 1} Tracks", wait: 8
      assert_selector "#saanskara-daw[data-theme='midnight']"
      assert_equal "138.0", find("[data-studio-target='bpmInput']").value
      assert_equal "yaman", find("[data-studio-target='scaleSelect']").value
      assert_selector "[data-track-row-id='#{@studio_track_id}'] button[data-field='muted'][aria-pressed='true']", wait: 8
      assert_selector "[data-track-volume-label='#{@studio_track_id}']", text: "-5.5 dB", wait: 8
      assert_selector "[data-track-row-id='#{@studio_new_track_id}']", wait: 8
      assert_selector "[data-studio-target='clipCountBadge']", text: "#{@studio_initial_clips + 1} Clips", wait: 8
    end

    # 7. Delete Track, send Chat Message, and fork Snapshot Branch in Studio View
    Capybara.using_session(:peer_a) do
      find("[data-track-row-id='#{@studio_new_track_id}'] button[data-action='click->studio#deleteTrack']").click
      assert_no_selector "[data-track-row-id='#{@studio_new_track_id}']", wait: 8

      find("button[data-drawer-tab='chat']").click
      find("[data-crdt-sync-target='chatInput']").set("CRDT live studio sync check")
      find("[data-crdt-sync-target='chatInput']").send_keys(:enter)

      find("button[data-action='click->crdt-sync#snapshotBranch']").click
      @snapshot_branch = find("[data-crdt-sync-target='branchSelect']").value
    end

    Capybara.using_session(:peer_b) do
      assert_no_selector "[data-track-row-id='#{@studio_new_track_id}']", wait: 8
      assert_selector "[data-studio-target='trackCountBadge']", text: "#{@studio_initial_tracks} Tracks", wait: 8
      find("button[data-drawer-tab='chat']").click
      assert_selector "[data-crdt-sync-target='chatMessagesList']", text: "CRDT live studio sync check", wait: 8
      assert_equal @snapshot_branch, find("[data-crdt-sync-target='branchSelect']").value
    end
  end

  private

    def sign_in_via_drawer(email, password)
      visit workstation_url
      find("#top_bar_auth_badge button").click
      find("#studio_auth_drawer button", text: "Sign In (Existing)").click
      fill_in "signin_user_login", with: email
      fill_in "signin_user_password", with: password
      click_button "Sign In to Studio Matrix"
      assert_selector "#top_bar_auth_badge", text: "@", wait: 8
    end
end
