# frozen_string_literal: true

require "application_system_test_case"

class WorkstationDawTimelineTest < ApplicationSystemTestCase
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    @user = User.create!(
      username: "daw_system_producer",
      email: "daw_system_producer@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    # Create a real valid 16-bit PCM WAV file (0.1s sine tone @ 440Hz, 44100Hz mono)
    @sound_item = @user.sound_library_items.new
    @sound_item.file.attach(
      io: StringIO.new(build_valid_wav_bytes),
      filename: "saanskara_sine_lead.wav",
      content_type: "audio/wav"
    )
    @sound_item.save!

    # Create a real valid Standard MIDI File (.mid) with 2 notes
    @midi_item = @user.sound_library_items.new
    @midi_item.file.attach(
      io: StringIO.new(build_valid_midi_bytes),
      filename: "raga_arp_phrase.mid",
      content_type: "audio/midi"
    )
    @midi_item.save!
  end

  teardown do
    Project.where(name: WorkstationController::WORKSTATION_PROJECT_NAME).destroy_all
    Project.where(user_id: @user.id).destroy_all if @user
    @user&.destroy
  end

  test "renders WebGPU, WebGL2, and Canvas2D, scrubs cursor freely, drops uploaded audio & MIDI samples at cursor, edits and persists" do
    sign_in @user
    visit workstation_url

    assert_selector "#jaku-daw-timeline-canvas"
    assert_selector "#jaku-daw-timeline-webgpu", visible: :all
    assert_selector "#jaku-daw-timeline-webgl2", visible: :all

    # Wait until Stimulus daw-timeline controller mounts and emits instanceCount > 0
    assert_selector "#jaku-daw-timeline-canvas[data-instance-count]"
    initial_instances = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.instanceCount)")
    assert_operator initial_instances, :>, 50, "Timeline scene should render primitives immediately"

    # 1. Switch across all three rendering backends (WebGPU -> WebGL2 -> Canvas2D -> WebGPU) and verify active rendering
    find("[data-renderer='webgl2']").click
    assert_equal "webgl2", page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.requestedBackend")
    gl_active = page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.activeBackend")
    assert_includes [ "webgl2", "canvas2d" ], gl_active
    assert_match(/WEBGL2/, find("[data-workstation-target='hudRendererLabel']").text)

    find("[data-renderer='canvas2d']").click
    assert_equal "canvas2d", page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.activeBackend")
    assert_match(/CANVAS2D/, find("[data-workstation-target='hudRendererLabel']").text)

    # Verify Canvas2D actually painted non-uniform timeline pixels
    unique_pixel_buckets = page.evaluate_script(<<~JS)
      (() => {
        const c = document.getElementById("jaku-daw-timeline-canvas");
        const ctx = c.getContext("2d");
        const data = ctx.getImageData(0, 0, Math.min(c.width, 400), Math.min(c.height, 200)).data;
        const colors = new Set();
        for (let i = 0; i < data.length; i += 40) {
          colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
        }
        return colors.size;
      })()
    JS
    assert_operator unique_pixel_buckets, :>, 5, "Canvas2D timeline should paint rich multi-color waveform/grid/ruler pixels"

    find("[data-renderer='webgpu']").click
    assert_equal "webgpu", page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.requestedBackend")
    gpu_active = page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.activeBackend")
    assert_includes [ "webgpu", "webgl2", "canvas2d" ], gpu_active
    assert_match(/WEBGPU/, find("[data-workstation-target='hudRendererLabel']").text)

    # 2. Click anywhere on the timeline across ALL 3 rendering modes (WebGPU, WebGL2, Canvas2D) ->
    #    Edit Cursor moves to the exact clicked bar while Playhead stays completely separate!
    canvas_rect = page.evaluate_script("(() => { const r = document.getElementById('jaku-daw-timeline-canvas').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()")
    [
      [ "webgpu", 170, 62 ],   # inside a clip body (~bar 3.50)
      [ "webgl2", 420, 62 ],   # empty lane (~bar 7.18)
      [ "canvas2d", 255, 220 ] # empty area / lower lane (~bar 4.75)
    ].each do |renderer_mode, offset_x, offset_y|
      find("[data-renderer='#{renderer_mode}']").click
      assert_equal renderer_mode, page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.requestedBackend")
      click_x = canvas_rect["left"] + offset_x
      click_y = canvas_rect["top"] + offset_y
      page.execute_script(<<~JS, click_x, click_y)
        const c = document.getElementById("jaku-daw-timeline-canvas");
        c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
        window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      JS
      expected_bar = 1.0 + offset_x / 68.0
      actual_edit_bar = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.editCursorBar)")
      assert_in_delta expected_bar, actual_edit_bar, 0.03, "Clicking (#{offset_x}, #{offset_y}) in #{renderer_mode} should place edit cursor at bar #{expected_bar}"
      actual_playhead_bar = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
      assert_in_delta expected_bar, actual_playhead_bar, 0.03, "Clicking timeline while stopped should also move Playhead to bar #{expected_bar} in #{renderer_mode}"
    end
    find("[data-renderer='webgpu']").click

    # Ruler drag scrubs Edit Cursor smoothly; Shift+Click on ruler scrubs Playhead explicitly
    scrub_x = canvas_rect["left"] + 230 # ~bar 4.38 at 68 px/bar
    scrub_y = canvas_rect["top"] + 16   # inside top ruler
    page.execute_script(<<~JS, scrub_x, scrub_y)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0] + 45, clientY: arguments[1] + 50 }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0] + 45, clientY: arguments[1] + 50 }));
    JS

    edit_cursor_bar = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.editCursorBar)")
    assert_operator edit_cursor_bar, :>, 4.5, "Edit cursor should scrub freely past bar 4.5 (got #{edit_cursor_bar})"
    assert_operator edit_cursor_bar, :<, 5.5, "Edit cursor should land around bar 5.04 (got #{edit_cursor_bar})"
    assert_not_equal "1.1", find("[data-workstation-target='editCursorDisplay']").text
    assert_in_delta edit_cursor_bar, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)"), 0.01

    # Dragging on empty lane draws marquee and selects clips without needing Shift
    marquee_start_x = canvas_rect["left"] + 505 # right of Track 1 clips
    marquee_start_y = canvas_rect["top"] + 28 + 10
    marquee_end_x = canvas_rect["left"] + 20    # across Track 1 & Track 2 clips
    marquee_end_y = canvas_rect["top"] + 28 + 130
    page.execute_script(<<~JS, marquee_start_x, marquee_start_y, marquee_end_x, marquee_end_y)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[2], clientY: arguments[3] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[2], clientY: arguments[3] }));
    JS
    selected_count = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.selectedClipCount)")
    assert_operator selected_count, :>=, 2, "Dragging on timeline should marquee-select clips (got #{selected_count})"
    assert_selector "#jaku-daw-clip-inspector", visible: true

    # Clear selection by clicking empty spot (moves Edit Cursor there without disturbing Playhead!)
    page.execute_script(<<~JS, canvas_rect["left"] + 503, canvas_rect["top"] + 28 + 34)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS
    assert_equal 0, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.selectedClipCount)")
    assert_in_delta 1.0 + 503.0 / 68.0, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.editCursorBar)"), 0.04

    # 3. Drag and drop uploaded WAV sample from Sound Browser ("My Samples") onto Track 2 at exact cursor drop position
    find("[data-library-tab='my_samples']").click
    assert_selector "#sound_library_item_#{@sound_item.id}"
    assert_selector "#sound_library_item_#{@midi_item.id}"

    before_clips = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")

    # Turn off Snap to test exact free cursor placement at a specific drop x, y on Track 2
    find("[data-workstation-target='snapToggleButton']").click
    assert_equal "Free", find("[data-workstation-target='snapToggleLabel']").text

    drop_x = canvas_rect["left"] + 340 # exact bar 6.0 (340 / 68 + 1 = 6.0)
    drop_y = canvas_rect["top"] + 28 + 68 + 30 # Track index 1 (Track 02)
    page.execute_script(<<~JS, @sound_item.id, drop_x, drop_y)
      const card = document.getElementById("sound_library_item_" + arguments[0]);
      const zone = document.querySelector("[data-zone='timeline']");
      const dt = new DataTransfer();
      card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
      zone.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: arguments[1], clientY: arguments[2], dataTransfer: dt }));
      zone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: arguments[1], clientY: arguments[2], dataTransfer: dt }));
    JS

    after_clips = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    assert_equal before_clips + 1, after_clips, "Dropped sample should create a new clip on the timeline"

    # Clip inspector should open for the newly dropped clip showing its title and exact dropped bar (6.1)
    assert_selector "#jaku-daw-clip-inspector", visible: true
    assert_text "saanskara_sine_lead.wav"
    assert_match(/6\.1 →/, find("#jaku-daw-clip-inspector [data-clip-inspector='range']").text)

    # 4. Clip Inspector: toggle Loop & Mute, Duplicate, and Undo/Redo
    find("#jaku-daw-clip-inspector [data-clip-inspector='loop']").click
    find("#jaku-daw-clip-inspector [data-clip-inspector='mute']").click
    find("#jaku-daw-clip-inspector [data-clip-inspector='duplicate']").click
    assert_equal after_clips + 1, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")

    # Undo duplicate back to after_clips
    assert_not find("[data-workstation-target='undoButton']").disabled?
    find("[data-workstation-target='undoButton']").click
    assert_equal after_clips, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")

    # Redo duplicate -> delete duplicate via inspector
    assert_not find("[data-workstation-target='redoButton']").disabled?
    find("[data-workstation-target='redoButton']").click
    assert_equal after_clips + 1, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    find("[data-workstation-target='undoButton']").click
    assert_equal after_clips, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")

    # 5. Razor split tool on existing long clip (Track 1 clip 3 spans bars 5.0..8.0 -> split at bar 6.5)
    find("[data-timeline-tool='razor']").click
    razor_x = canvas_rect["left"] + (6.5 - 1.0) * 68
    razor_y = canvas_rect["top"] + 28 + 34
    page.execute_script(<<~JS, razor_x, razor_y)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS
    assert_equal after_clips + 1, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    find("[data-timeline-tool='select']").click

    # 6. Move cursor to Bar 4.0 and insert uploaded MIDI sample right at playhead cursor
    page.execute_script(<<~JS, canvas_rect["left"] + 204, canvas_rect["top"] + 14)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS
    cursor_bar_before_insert = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.editCursorBar)")
    assert_in_delta 4.0, cursor_bar_before_insert, 0.08

    find("#sound_library_item_#{@midi_item.id} button[data-action*='insertLibraryItemAtCursor']").click
    expected_final_clips = after_clips + 2
    assert_equal expected_final_clips, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    assert_match(/4\.1 →/, find("#jaku-daw-clip-inspector [data-clip-inspector='range']").text)
    assert_text "raga_arp_phrase.mid"

    # 7. Arrangement markers: add, double-click to edit via app's native modal, and delete via modal & inline delete
    markers_before = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.markerCount)")
    find("[data-workstation-target='addMarkerButton']").click
    assert_equal markers_before + 1, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.markerCount)")

    # Double-click the newly added marker at Bar 4.0 (mx = (4 - 1) * 68 = 204, flag at mx + 22 = 226)
    marker_flag_x = canvas_rect["left"] + 234
    marker_flag_y = canvas_rect["top"] + 17
    page.execute_script(<<~JS, marker_flag_x, marker_flag_y)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS

    assert_selector "dialog#jaku-marker-modal[open]"
    find("#jaku-marker-label-input").set("Chorus Peak")
    find("#jaku-marker-bar-input").set("5.5")
    find("dialog#jaku-marker-modal button[data-marker-color='#38bdf8']").click
    find("dialog#jaku-marker-modal button[data-marker-modal='save']").click
    assert_no_selector "dialog#jaku-marker-modal[open]"

    # Add a second marker at bar 2.0 and delete it via the modal's Delete Marker button
    page.execute_script(<<~JS, canvas_rect["left"] + 68, canvas_rect["top"] + 16)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS
    find("[data-workstation-target='addMarkerButton']").click
    assert_equal markers_before + 2, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.markerCount)")

    page.execute_script(<<~JS, canvas_rect["left"] + 68 + 30, canvas_rect["top"] + 17)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS
    assert_selector "dialog#jaku-marker-modal[open]"
    find("dialog#jaku-marker-modal button[data-marker-modal='delete']").click
    assert_no_selector "dialog#jaku-marker-modal[open]"
    assert_equal markers_before + 1, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.markerCount)")

    # 8. Infinite horizontal scroll & infinite zoom (well past 400% and below 25%)
    page.execute_script(<<~JS)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      // Scroll right 20 times via Shift+Wheel well past the initial 32-bar horizon
      for (let i = 0; i < 20; i++) {
        c.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, shiftKey: true, deltaY: 600 }));
      }
    JS
    total_bars_after_scroll = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.totalBars)")
    scroll_x_after = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.scrollX)")
    assert_operator total_bars_after_scroll, :>, 100, "Infinite scroll should dynamically grow totalBars past 100 (got #{total_bars_after_scroll})"
    assert_operator scroll_x_after, :>, 5000, "Infinite scroll should scroll smoothly past 5000px (got #{scroll_x_after})"

    # Infinite zoom in past 400%
    8.times { find("button[aria-label='Zoom In Timeline']").click }
    zoomed_in = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.dawTimelineZoomValue)")
    assert_operator zoomed_in, :>, 400, "Infinite zoom-in should exceed 400% (got #{zoomed_in})"

    # Infinite zoom out below 25%
    16.times { find("button[aria-label='Zoom Out Timeline']").click }
    zoomed_out = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.dawTimelineZoomValue)")
    assert_operator zoomed_out, :<, 25, "Infinite zoom-out should go below 25% (got #{zoomed_out})"

    find("[data-workstation-target='loopToggleButton']").click
    find("[data-workstation-target='metronomeButton']").click

    # Wait briefly for debounced PATCH /workstation/timeline persistence, then reload and verify clips & edited marker persisted!
    sleep 0.6
    visit workstation_url
    assert_selector "#jaku-daw-timeline-canvas[data-clip-count='#{expected_final_clips}']"
    persisted_config = page.evaluate_script("JSON.parse(document.getElementById('jaku-daw-timeline-canvas').dataset.dawTimelineConfigValue)")
    edited_marker = persisted_config["markers"].find { |m| m["label"] == "Chorus Peak" }
    assert_not_nil edited_marker, "Marker edited via app modal should persist across reload"
    assert_in_delta 5.5, edited_marker["bar"].to_f, 0.01
    assert_equal "#38bdf8", edited_marker["color"]

    # Check browser console for severe JS errors (ignoring optional unbuilt WASM binary 404)
    logs = page.driver.browser.logs.get(:browser).select do |entry|
      entry.level == "SEVERE" && !entry.message.include?("jyki_master_meter.wasm")
    end
    assert_empty logs, "Expected zero severe browser console errors, got: #{logs.map(&:message).join('; ')}"
  end

  test "supports clip portion selection, Ableton stretch looping, per-user local+cloud UI state, inline track rename, Shift+select multi-track edit, manual BPM, and master audio sync toggle" do
    user_b = User.create!(
      username: "daw_system_collab_b",
      email: "daw_system_collab_b@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    sign_in @user
    visit workstation_url
    assert_selector "#jaku-daw-timeline-canvas[data-instance-count]"

    canvas_rect = page.evaluate_script("(() => { const r = document.getElementById('jaku-daw-timeline-canvas').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()")

    # 1A. Hover & drag across interior of Track 0 audio clip body (bar 1.0..3.0 -> x 0..136, drag bar 1.5..2.5 -> x 34..102)
    page.execute_script(<<~JS, canvas_rect["left"] + 34, canvas_rect["left"] + 102, canvas_rect["top"] + 62)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: arguments[0], clientY: arguments[2] }));
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[2] }));
    JS

    sel_start = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionStart)")
    sel_end = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionEnd)")
    assert_operator sel_end - sel_start, :>=, 0.9, "Dragging across clip body should select a clip portion (got #{sel_start}..#{sel_end})"
    assert_selector "#jaku-daw-clip-inspector [data-clip-inspector='crop']", visible: true
    assert_match(/SEL /, find("#jaku-daw-clip-inspector [data-clip-inspector='range']").text)

    # Isolate / Split the selected portion into its own editable clip
    clips_before_isolate = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    find("#jaku-daw-clip-inspector [data-clip-inspector='split']").click
    clips_after_isolate = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    assert_equal clips_before_isolate + 2, clips_after_isolate, "Isolating an interior clip portion should split into left, selected, and right clips"

    # 1B. Ableton-style stretch looping: stretch Track 1 MIDI clip ("MIDI COUNTER LEAD", bar 5..8 -> right edge x = 7 * 68 = 476)
    # at y = 152 (below automation nodes) past its 3-bar natural length to x = 748 (bar 12 -> 7 bars = 2.33x repeat!)
    page.execute_script(<<~JS, canvas_rect["left"] + 473, canvas_rect["left"] + 748, canvas_rect["top"] + 152)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[2] }));
    JS
    assert_equal "true", page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.primaryClipLoopEnabled")
    repeat_count = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.primaryClipRepeatCount)")
    assert_operator repeat_count, :>, 2.0, "Stretching clip past natural length should enable Ableton looping (>2x repeat, got #{repeat_count})"

    # 3. Inline track name editing
    first_track_id = page.evaluate_script("Number(document.querySelector('[data-mixer-target=\"trackHeaderRow\"]').dataset.trackId)")
    find("#track_header_row_#{first_track_id} [data-mixer-target='trackNameLabel']").double_click
    rename_input = find("#track_header_row_#{first_track_id} input[data-inline-track-rename='true']")
    rename_input.set("01. Deep Tabla 808")
    rename_input.send_keys(:enter)
    assert_equal "01. Deep Tabla 808", find("#track_header_row_#{first_track_id} [data-mixer-target='trackNameLabel']").text
    assert_equal "01. Deep Tabla 808", find("#mixer_channel_card_#{first_track_id} [data-mixer-target='mixerTrackNameLabel']").text

    # 4. SHIFT+select multiple tracks & edit simultaneously
    track_ids = page.evaluate_script("Array.from(document.querySelectorAll('[data-mixer-target=\"trackHeaderRow\"]')).map(el => Number(el.dataset.trackId))")
    assert_operator track_ids.length, :>=, 3
    find("#track_header_row_#{track_ids[0]}").click
    page.execute_script(<<~JS, track_ids[2])
      const row = document.getElementById("track_header_row_" + arguments[0]);
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    JS
    assert_selector "[data-mixer-target='multiSelectBadge']", text: "3 SEL", visible: true
    assert_equal "true", find("#track_header_row_#{track_ids[0]}")["data-selected"]
    assert_equal "true", find("#track_header_row_#{track_ids[1]}")["data-selected"]
    assert_equal "true", find("#track_header_row_#{track_ids[2]}")["data-selected"]

    # Clicking Mute on track 0 mutes ALL 3 selected tracks simultaneously!
    find("#track_header_row_#{track_ids[0]} button[data-flag='muted']").click
    track_ids.first(3).each do |tid|
      assert_equal "true", find("#track_header_row_#{tid} button[data-flag='muted']")["aria-pressed"]
    end

    # 5. Manual BPM entry (decimal tempo)
    find("[data-workstation-target='bpmEditButton']").click
    bpm_input = find("input[data-workstation-target='bpmInput']")
    bpm_input.set("142.5")
    bpm_input.send_keys(:enter)
    assert_equal "142.5", find("[data-workstation-target='bpmDisplay']").text
    assert_equal "142.5", page.evaluate_script("document.getElementById('jaku-daw-timeline-canvas').dataset.dawTimelineBpmValue")

    # 6. Master Audio Sync / De-Sync toggle (Workstation <-> DJ Deck <-> Studio)
    sync_btn = find("[data-zone='master-meter'] button[data-workstation-target='masterAudioSyncButton']")
    assert_equal "true", sync_btn["aria-pressed"]
    # When synced, manual BPM 142.5 propagated to DJ Beatgrid readout!
    assert_match(/142\.50 BPM/, page.evaluate_script("document.querySelector('[data-dj-beatgrid-target=\"headerReadout\"]').textContent"))

    # Toggle De-Sync OFF -> changing Workstation BPM to 118 must NOT overwrite DJ Beatgrid's 142.50 BPM
    sync_btn.click
    assert_equal "false", sync_btn["aria-pressed"]
    assert_match(/Master Split/i, find("[data-zone='master-meter'] [data-workstation-target='masterAudioSyncLabel']").text)

    find("[data-workstation-target='bpmEditButton']").click
    bpm_input = find("input[data-workstation-target='bpmInput']")
    bpm_input.set("118")
    bpm_input.send_keys(:enter)
    assert_equal "118", find("[data-workstation-target='bpmDisplay']").text
    assert_match(/142\.50 BPM/, page.evaluate_script("document.querySelector('[data-dj-beatgrid-target=\"headerReadout\"]').textContent"))

    # 2. Per-user local cache + cloud UI state isolation (User A closes Mixer & turns Auto OFF)
    find("button[data-workstation-target='mixerToggleButton']").click
    find("button[data-workstation-target='autoLanesButton']").click
    assert_selector "footer[data-zone='mixer-console'].hidden", visible: :all
    assert_equal "false", find("button[data-workstation-target='autoLanesButton']")["aria-pressed"]

    sleep 0.6

    # Reload as User A -> mixer stays closed, automation stays OFF, Master Split stays OFF, rename & BPM persisted!
    visit workstation_url
    assert_selector "footer[data-zone='mixer-console'].hidden", visible: :all
    assert_equal "false", find("button[data-workstation-target='autoLanesButton']")["aria-pressed"]
    assert_equal "false", find("[data-zone='master-meter'] button[data-workstation-target='masterAudioSyncButton']")["aria-pressed"]
    assert_equal "01. Deep Tabla 808", find("#track_header_row_#{first_track_id} [data-mixer-target='trackNameLabel']").text
    assert_equal "118", find("[data-workstation-target='bpmDisplay']").text

    # Sign in as User B -> User B still sees Mixer OPEN, Automation ON, and Master Sync ON!
    sign_out @user
    sign_in user_b
    visit workstation_url
    assert_selector "footer[data-zone='mixer-console']", visible: true
    assert_equal "true", find("button[data-workstation-target='autoLanesButton']")["aria-pressed"]
    assert_equal "true", find("[data-zone='master-meter'] button[data-workstation-target='masterAudioSyncButton']")["aria-pressed"]

    # Check browser console for severe JS errors (ignoring optional unbuilt WASM binary 404)
    logs = page.driver.browser.logs.get(:browser).select do |entry|
      entry.level == "SEVERE" && !entry.message.include?("jyki_master_meter.wasm")
    end
    assert_empty logs, "Expected zero severe browser console errors, got: #{logs.map(&:message).join('; ')}"
  ensure
    user_b&.destroy
  end

  test "collapses Add Empty Track container with animation and selects overlapped clip portion when marquee-dragging from outside a clip" do
    sign_in @user
    visit workstation_url
    assert_selector "#jaku-daw-timeline-canvas[data-instance-count]"

    # 1. Animated header-bar Add Empty Track popover (beside trackHeadersTitleLabel, left of close drawer button)
    #    and 1:1 vertical alignment between tracklist rows and DAW timeline lanes
    toggle_btn = find("[data-workstation-target='trackCreatorToggleBtn']")
    body = find("#jaku-add-empty-track-body", visible: :all)
    assert_equal "false", toggle_btn["aria-expanded"]
    assert_equal "true", body["data-collapsed"]
    assert_includes body[:class], "opacity-0"
    assert_includes body[:class], "scale-95"

    # Verify horizontal placement in header bar: title < add button < collapse drawer button
    header_layout = page.evaluate_script(<<~JS)
      (() => {
        const title = document.querySelector("[data-workstation-target='trackHeadersTitleLabel']").getBoundingClientRect();
        const addBtn = document.querySelector("[data-workstation-target='trackCreatorToggleBtn']").getBoundingClientRect();
        const closeBtn = document.querySelector("[data-workstation-target='trackHeadersToggleBtn']").getBoundingClientRect();
        const canvas = document.getElementById("jaku-daw-timeline-canvas").getBoundingClientRect();
        const rows = Array.from(document.querySelectorAll("[data-mixer-target='trackHeaderRow']")).map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, height: r.height };
        });
        return { title, addBtn, closeBtn, canvasTop: canvas.top, rows };
      })()
    JS
    assert_operator header_layout["title"]["right"], :<=, header_layout["addBtn"]["left"] + 1
    assert_operator header_layout["addBtn"]["right"], :<=, header_layout["closeBtn"]["left"] + 1
    header_layout["rows"].each_with_index do |row, idx|
      expected_top = header_layout["canvasTop"] + 28 + (idx * 68)
      assert_in_delta expected_top, row["top"], 1.5, "Track header row #{idx} top should align with timeline lane #{idx}"
      assert_in_delta 68.0, row["height"], 1.0, "Track header row #{idx} height should match timeline laneHeight (68px)"
    end

    toggle_btn.click
    assert_equal "true", toggle_btn["aria-expanded"]
    assert_equal "false", body["data-collapsed"]
    assert_includes body[:class], "opacity-100"
    assert_includes body[:class], "scale-100"
    assert_selector "#jaku-add-empty-track-body button[data-track-kind='audio']"
    assert_selector "#jaku-add-empty-track-body button[data-track-kind='midi']"
    assert_selector "#jaku-add-empty-track-body button[data-track-kind='bus']"

    # Add a new MIDI track and verify the track lane immediately renders in the DAW timeline
    initial_track_count = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.trackCount)")
    find("#jaku-add-empty-track-body button[data-track-kind='midi']").click
    assert_equal "false", toggle_btn["aria-expanded"]
    assert_equal "true", body["data-collapsed"]
    assert_selector "[data-mixer-target='trackHeaderRow']", count: initial_track_count + 1
    assert_selector "#jaku-daw-timeline-canvas[data-track-count='#{initial_track_count + 1}']"

    new_row_layout = page.evaluate_script(<<~JS)
      (() => {
        const canvas = document.getElementById("jaku-daw-timeline-canvas").getBoundingClientRect();
        const rows = Array.from(document.querySelectorAll("[data-mixer-target='trackHeaderRow']")).map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, height: r.height };
        });
        return { canvasTop: canvas.top, rows };
      })()
    JS
    assert_equal initial_track_count + 1, new_row_layout["rows"].size
    new_row_layout["rows"].each_with_index do |row, idx|
      expected_top = new_row_layout["canvasTop"] + 28 + (idx * 68)
      assert_in_delta expected_top, row["top"], 1.5, "Track header row #{idx} top should align with timeline lane #{idx}"
      assert_in_delta 68.0, row["height"], 1.0, "Track header row #{idx} height should match timeline laneHeight (68px)"
    end

    # 2. Marquee drag starting OUTSIDE Track 2 clip ("ATMOS FOIL STEM", bar 2..5 -> x 68..272)
    # from true empty space x = 20 (bar 1.29, y = 174) into x = 136 (bar 3.0)
    # should select the overlapped portion (bar 2.0..3.0) for editing!
    canvas_rect = page.evaluate_script("(() => { const r = document.getElementById('jaku-daw-timeline-canvas').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()")
    page.execute_script(<<~JS, canvas_rect["left"] + 20, canvas_rect["left"] + 136, canvas_rect["top"] + 174)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[2] }));
    JS

    sel_start = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionStart)")
    sel_end = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionEnd)")
    assert_in_delta 2.0, sel_start, 0.15, "Marquee from outside clip should select overlapped portion start near bar 2.0 (got #{sel_start})"
    assert_in_delta 3.0, sel_end, 0.15, "Marquee from outside clip should select overlapped portion end near bar 3.0 (got #{sel_end})"
    assert_selector "#jaku-daw-clip-inspector [data-clip-inspector='crop']", visible: true
    assert_match(/SEL /, find("#jaku-daw-clip-inspector [data-clip-inspector='range']").text)

    # Verify the selected portion can be edited (Split / Isolate)
    clips_before = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    find("#jaku-daw-clip-inspector [data-clip-inspector='split']").click
    clips_after = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    assert_equal clips_before + 1, clips_after, "Splitting the left-edge portion selected from outside should split the clip into 2"

    # 3. Multi-clip marquee drag from empty space right of clips across Track 0 & Track 1
    # selects multiple clips and sets clipSelection to the exact overlapped bar range
    page.execute_script(<<~JS, canvas_rect["left"] + 505, canvas_rect["left"] + 136, canvas_rect["top"] + 38, canvas_rect["top"] + 140)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[3] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[3] }));
    JS

    multi_selected = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.selectedClipCount)")
    multi_range_count = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionCount)")
    multi_start = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionStart)")
    multi_end = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionEnd)")
    assert_operator multi_selected, :>=, 2, "Marquee across multiple tracks should select multiple clips (got #{multi_selected})"
    assert_operator multi_range_count, :>=, 2, "Multi-clip marquee should set clipSelection ranges for all overlapped clips (got #{multi_range_count})"
    assert_in_delta 3.0, multi_start, 0.2, "Multi-clip overlapped range start should match bar 3.0 (got #{multi_start})"
    assert_operator multi_end, :>, multi_start + 1.0, "Multi-clip overlapped range end should exceed start bar (got #{multi_start}..#{multi_end})"
    assert_selector "#jaku-daw-clip-inspector [data-clip-inspector='crop']", visible: true
    assert_match(/SEL /, find("#jaku-daw-clip-inspector [data-clip-inspector='range']").text)

    # 4. Drag-select starting FROM WITHIN Track 0's clip range zone (bar 1.5 -> x = 34, y = 72)
    # diagonally across Track 0 & Track 1 to bar 4.0 (x = 204, y = 140)
    # should select all involved clips with their exact overlapped bar ranges!
    page.execute_script(<<~JS, canvas_rect["left"] + 34, canvas_rect["left"] + 204, canvas_rect["top"] + 72, canvas_rect["top"] + 140)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[2] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[3] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[1], clientY: arguments[3] }));
    JS

    inside_selected = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.selectedClipCount)")
    inside_range_count = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionCount)")
    inside_start = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionStart)")
    inside_end = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipSelectionEnd)")
    assert_operator inside_selected, :>=, 2, "Drag starting within a clip across multiple tracks should select all involved clips (got #{inside_selected})"
    assert_operator inside_range_count, :>=, 2, "Drag starting within a clip across multiple tracks should set overlapped clipSelection ranges for all involved clips (got #{inside_range_count})"
    assert_in_delta 1.5, inside_start, 0.2, "Inside-clip multi-select range start should match bar 1.5 (got #{inside_start})"
    assert_in_delta 4.0, inside_end, 0.2, "Inside-clip multi-select range end should match bar 4.0 (got #{inside_end})"
  end

  test "separates playhead from click cursor with zero jitter, records armed track onto timeline, checks out CRDT branches, and creates custom projects" do
    sign_in @user
    visit workstation_url
    assert_selector "#jaku-daw-timeline-canvas[data-instance-count]"

    canvas_rect = page.evaluate_script("(() => { const r = document.getElementById('jaku-daw-timeline-canvas').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()")

    # --- 1. Separate Playhead vs Edit Cursor with ZERO jitter during live playback ---
    find("[data-workstation-target='playButton']").click
    sleep 0.25
    ph_before = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
    assert_operator ph_before, :>, 1.05, "Playhead should be advancing during playback (got #{ph_before})"

    # Click far ahead at bar 7.0 on the ruler and bar 5.0 on a track lane while playing
    [ [ 408, 16 ], [ 272, 110 ] ].each do |offset_x, offset_y|
      pre_ph = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
      page.execute_script(<<~JS, canvas_rect["left"] + offset_x, canvas_rect["top"] + offset_y)
        const c = document.getElementById("jaku-daw-timeline-canvas");
        c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
        window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      JS
      sleep 0.12
      post_ph = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
      edit_bar = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.editCursorBar)")
      assert_in_delta 1.0 + offset_x / 68.0, edit_bar, 0.05, "Edit cursor should land where clicked"
      assert_operator post_ph, :>=, pre_ph, "Playhead must continue smoothly forward without jitter (pre=#{pre_ph}, post=#{post_ph})"
      assert_operator (post_ph - pre_ph), :<, 1.0, "Playhead must NOT jump to clicked bar #{edit_bar} (pre=#{pre_ph}, post=#{post_ph})"
    end

    # Pause -> playhead stays paused; Replay -> playhead jumps to edit cursor (5.0) and resumes from there
    find("[data-workstation-target='playButton']").click
    paused_ph = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
    assert_operator paused_ph, :<, 4.0, "Paused playhead should remain where it paused before replay (got #{paused_ph})"

    find("[data-workstation-target='playButton']").click
    sleep 0.2
    resumed_ph = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
    assert_operator resumed_ph, :>, 5.02, "Replaying after pause should jump playhead to edit cursor (5.0) and resume playback from there (got #{resumed_ph})"

    # Pause & test explicit Jump Playhead to Edit Cursor via CUR transport button
    find("[data-workstation-target='playButton']").click
    find("[data-workstation-target='editCursorButton']").click
    assert_in_delta 5.0, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)"), 0.08
    find("[data-workstation-target='stopButton']").click

    # --- 2. Arm a Track & Record a Sample directly onto the Timeline ---
    # Place edit cursor at bar 3.0 before recording
    page.execute_script(<<~JS, canvas_rect["left"] + 136, canvas_rect["top"] + 16)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
    JS

    # Arm Track 2 via its R button (Track 1 is armed by default; disarm Track 1 and arm Track 2!)
    track_rows = all("[data-mixer-target='trackHeaderRow']")
    track1_r = track_rows[0].find("button[data-flag='armed']")
    track2_r = track_rows[1].find("button[data-flag='armed']")
    track1_r.click if track1_r["aria-pressed"] == "true"
    track2_r.click if track2_r["aria-pressed"] != "true"
    assert_equal "true", track2_r["aria-pressed"]

    clips_before_rec = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    find("[data-workstation-target='recordButton']").click
    assert_selector "#jaku-daw-timeline-canvas[data-recording='true']"
    assert_selector "[data-workstation-target='recordingStatusBadge']", visible: true
    sleep 0.45

    # Stop recording -> creates a real playable WAV clip on Track 2 and uploads to Active Storage
    find("[data-workstation-target='recordButton']").click
    assert_selector "#jaku-daw-timeline-canvas[data-recording='false']"
    assert_selector "#jaku-daw-timeline-canvas[data-last-recorded-clip-id]"
    assert_selector "#jaku-daw-timeline-canvas[data-last-recorded-item-id]"
    clips_after_rec = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    assert_equal clips_before_rec + 1, clips_after_rec, "Recording armed track should add a new audio clip directly to the timeline"
    assert_text(/REC TAKE 1/)

    # Stop transport
    find("[data-workstation-target='stopButton']").click

    # --- 3. Real CRDT Version History & Branching applied to the Current Project ---
    find("[data-right-sidebar-target='railButton'][data-tool='branches']").click
    assert_selector "#crdt_branches_list"

    # Commit v1 baseline branch with current BPM (128) & tracks
    initial_tracks = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.trackCount)")
    find("[data-right-sidebar-target='branchNameInput']").set("v1-studio-baseline")
    find("[data-right-sidebar-target='branchMessageInput']").set("Baseline 128 BPM with recorded take")
    click_button "Commit Branch"
    assert_selector "#crdt_branches_list", text: "v1-studio-baseline"

    # Mutate current project: change BPM to 156 and add a new MIDI track
    find("[data-workstation-target='bpmEditButton']").click
    bpm_in = find("[data-workstation-target='bpmInput']")
    bpm_in.set("156")
    bpm_in.send_keys(:enter)
    assert_equal "156", find("[data-workstation-target='bpmDisplay']").text

    find("[data-workstation-target='trackCreatorToggleBtn']").click
    find("#jaku-add-empty-track-body button[data-track-kind='midi']").click
    assert_selector "#jaku-daw-timeline-canvas[data-track-count='#{initial_tracks + 1}']"

    # Commit v2 branch
    find("[data-right-sidebar-target='branchNameInput']").set("v2-fast-156-pass")
    click_button "Commit Branch"
    assert_selector "#crdt_branches_list", text: "v2-fast-156-pass"

    # Checkout v1-studio-baseline -> MUST actually restore BPM=128 and original track count on the live DAW!
    v1_card = find("#crdt_branches_list [data-branch-id]", text: "v1-studio-baseline")
    within(v1_card) do
      click_button "Merge / Checkout Delta"
    end
    assert_selector "#crdt_checkout_notice", text: /Checked out v1-studio-baseline/
    assert_equal "128", find("[data-workstation-target='bpmDisplay']").text
    assert_selector "#jaku-daw-timeline-canvas[data-track-count='#{initial_tracks}']"

    # --- 4. Create Your Own Projects (Albums, Ringtones, Ads, Comedy, Beats, etc.) ---
    find("[data-workstation-target='newProjectButton']").click
    assert_selector "dialog#jaku-new-project-modal[open]"

    # Select Comedy / Sketch template -> BPM auto-updates to 100
    find("dialog#jaku-new-project-modal button[data-project-type='comedy']").click
    assert_equal "100", find("#new_project_bpm_input").value

    fill_in "new_project_name_input", with: "Late Night Standup Set"
    fill_in "new_project_description_input", with: "Live club set with mic & rimshots"
    within("dialog#jaku-new-project-modal") do
      click_button "Create & Open Project"
    end

    # Workstation opens the brand-new Comedy project with its starter tracks & header badge
    assert_selector "[data-workstation-target='activeProjectName']", text: "Late Night Standup Set"
    assert_selector "#jyki_project_switcher", text: "COMEDY"
    assert_equal "100", find("[data-workstation-target='bpmDisplay']").text
    assert_selector "#jaku-daw-timeline-canvas[data-track-count='4']"

    # Open Project Switcher menu and verify both projects are listed
    find("[data-workstation-target='projectMenuButton']").click
    assert_selector "#jyki_project_menu_dropdown", visible: true
    assert_selector "#jyki_project_menu_dropdown", text: "Late Night Standup Set"
    assert_selector "#jyki_project_menu_dropdown", text: "Jaku Workstation Session"

    logs = page.driver.browser.logs.get(:browser).select do |entry|
      entry.level == "SEVERE" && !entry.message.include?("jyki_master_meter.wasm")
    end
    assert_empty logs, "Expected zero severe browser console errors, got: #{logs.map(&:message).join('; ')}"
  end

  private

    def build_valid_wav_bytes
      sample_rate = 44_100
      num_samples = 4410 # 0.1s sine tone
      data_bytes = num_samples * 2
      header = [
        "RIFF", 36 + data_bytes, "WAVE",
        "fmt ", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16,
        "data", data_bytes
      ].pack("A4VA4A4VvvVVvvA4V")
      samples = Array.new(num_samples) { |i| (Math.sin(2.0 * Math::PI * 440.0 * i / sample_rate) * 16_000).round }
      header + samples.pack("s<*")
    end

    def build_valid_midi_bytes
      [
        0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06,
        0x00, 0x00, 0x00, 0x01, 0x01, 0xe0,
        0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x17,
        0x00, 0x90, 60, 100,
        0x83, 0x60, 0x80, 60, 0,
        0x00, 0x90, 64, 110,
        0x83, 0x60, 64, 0,
        0x00, 0xff, 0x2f, 0x00
      ].pack("C*")
    end
end
