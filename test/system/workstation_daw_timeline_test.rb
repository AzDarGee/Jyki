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

    # 2. Move the cursor freely on the timeline (ruler drag + empty lane drag to arbitrary non-integer bar)
    canvas_rect = page.evaluate_script("(() => { const r = document.getElementById('jaku-daw-timeline-canvas').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()")
    scrub_x = canvas_rect["left"] + 230 # ~bar 4.38 at 68 px/bar
    scrub_y = canvas_rect["top"] + 16   # inside top ruler
    page.execute_script(<<~JS, scrub_x, scrub_y)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0] + 45, clientY: arguments[1] + 50 }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0] + 45, clientY: arguments[1] + 50 }));
    JS

    playhead_bar = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
    assert_operator playhead_bar, :>, 4.5, "Cursor should scrub freely past bar 4.5 (got #{playhead_bar})"
    assert_operator playhead_bar, :<, 5.5, "Cursor should land around bar 5.04 (got #{playhead_bar})"
    assert_not_equal "1.1", find("[data-workstation-target='positionDisplay']").text

    # Free cursor scrubbing directly inside an empty lane region (Track 1 right of bar 8 -> bar 8.4 dragged left to bar 7.9)
    lane_x = canvas_rect["left"] + 503 # bar 8.40 (past 808 DROP PEAK clip & automation points, safely inside viewport)
    lane_y = canvas_rect["top"] + 28 + 34
    page.execute_script(<<~JS, lane_x, lane_y)
      const c = document.getElementById("jaku-daw-timeline-canvas");
      c.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0], clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0] - 34, clientY: arguments[1] }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: arguments[0] - 34, clientY: arguments[1] }));
    JS
    lane_playhead = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
    assert_in_delta 7.9, lane_playhead, 0.12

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
    cursor_bar_before_insert = page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.playheadBar)")
    assert_in_delta 4.0, cursor_bar_before_insert, 0.08

    find("#sound_library_item_#{@midi_item.id} button[data-action*='insertLibraryItemAtCursor']").click
    expected_final_clips = after_clips + 2
    assert_equal expected_final_clips, page.evaluate_script("Number(document.getElementById('jaku-daw-timeline-canvas').dataset.clipCount)")
    assert_match(/4\.1 →/, find("#jaku-daw-clip-inspector [data-clip-inspector='range']").text)
    assert_text "raga_arp_phrase.mid"

    # 7. Arrangement marker, loop toggle, metronome toggle
    find("[data-workstation-target='addMarkerButton']").click
    find("[data-workstation-target='loopToggleButton']").click
    find("[data-workstation-target='metronomeButton']").click

    # Wait briefly for debounced PATCH /workstation/timeline persistence, then reload and verify clips persisted!
    sleep 0.6
    visit workstation_url
    assert_selector "#jaku-daw-timeline-canvas[data-clip-count='#{expected_final_clips}']"

    # Check browser console for severe JS errors
    logs = page.driver.browser.logs.get(:browser).select { |entry| entry.level == "SEVERE" }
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
