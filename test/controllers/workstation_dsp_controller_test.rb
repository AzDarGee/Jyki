# frozen_string_literal: true

require "test_helper"

class WorkstationDspControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    @owner = User.create!(
      username: "dsp_owner_#{SecureRandom.hex(2)}",
      email: "dsp_owner_#{SecureRandom.hex(2)}@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
    @outsider = User.create!(
      username: "dsp_outsider_#{SecureRandom.hex(2)}",
      email: "dsp_outsider_#{SecureRandom.hex(2)}@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
  end

  test "GET /workstation/dsp returns native Rust+C DSP state, presets, curves, and frontend hookup for signed-in collaborators and guests" do
    # 1. Guest session evaluates cleanly with zero DB writes
    assert_no_difference -> { Project.count } do
      get workstation_dsp_url, as: :json
    end
    assert_response :success
    guest_body = JSON.parse(response.body)
    assert_equal "native_rust_c", guest_body.dig("engine", "backend")
    assert_equal 64, guest_body.dig("frequency_response", "mag_db").size
    assert_equal 256, guest_body.dig("frontend_hookup", "waveshaper_curve").size
    assert_operator guest_body["presets"].size, :>=, 5

    # 2. Signed-in project owner loads project's persisted mastering DSP state
    sign_in @owner
    get workstation_url
    assert_response :success
    project = Project.find_by!(name: WorkstationController::WORKSTATION_PROJECT_NAME)

    patch workstation_master_out_url(project_uuid: project.uuid), params: {
      master_out: {
        master_volume_db: -1.2,
        master_dsp: {
          enabled: true,
          hpf_hz: 60.0,
          lpf_hz: 15_500.0,
          low_shelf_db: 3.0,
          mid_peak_db: -2.0,
          mid_peak_hz: 900.0,
          mid_peak_q: 1.8,
          high_shelf_db: 2.5,
          drive: 0.4,
          stereo_width: 1.35,
          comp_threshold_db: -18.0,
          comp_ratio: 4.0,
          comp_attack_ms: 10.0,
          comp_release_ms: 150.0,
          makeup_gain_db: 2.0,
          limiter_ceiling_db: -0.6,
          preset: "warm_tape"
        }
      }
    }, as: :json
    assert_response :success

    get workstation_dsp_url(project_uuid: project.uuid), as: :json
    assert_response :success
    body = JSON.parse(response.body)
    assert_in_delta(-1.2, body.dig("master_out", "master_volume_db"), 0.01)
    assert_in_delta 3.0, body.dig("master_out", "master_dsp", "low_shelf_db"), 0.01
    assert_in_delta 1.35, body.dig("master_out", "master_dsp", "stereo_width"), 0.01
    assert_equal "warm_tape", body.dig("master_out", "master_dsp", "preset")
    assert_equal 256, body.dig("frontend_hookup", "waveshaper_curve").size

    # 3. Unauthorized signed-in user cannot inspect another user's private project DSP state
    sign_out @owner
    sign_in @outsider
    get workstation_dsp_url(project_uuid: project.uuid), as: :json
    assert_response :forbidden
  end

  test "POST /workstation/dsp/evaluate runs Ruby->Rust->C23 evaluation and returns biquads, EQ curve, transfer curve, and telemetry" do
    post evaluate_workstation_dsp_url, params: {
      sample_rate: 48_000,
      signal_type: 1,
      master_out: {
        master_volume_db: -0.5,
        master_dsp: {
          enabled: true,
          hpf_hz: 220.0,
          lpf_hz: 6000.0,
          low_shelf_db: 0.0,
          mid_peak_db: 5.5,
          mid_peak_hz: 1100.0,
          mid_peak_q: 1.4,
          high_shelf_db: -2.0,
          drive: 0.65,
          stereo_width: 0.5,
          comp_threshold_db: -20.0,
          comp_ratio: 5.0,
          comp_attack_ms: 4.0,
          comp_release_ms: 85.0,
          makeup_gain_db: 2.5,
          limiter_ceiling_db: -1.0
        }
      }
    }, as: :json

    assert_response :success
    body = JSON.parse(response.body)
    assert_equal "native_rust_c", body.dig("engine", "backend")
    assert_equal 64, body.dig("frequency_response", "freqs_hz").size
    assert_operator body.dig("frequency_response", "mag_db").first, :<, -14.0
    assert_operator body.dig("frequency_response", "mag_db").last, :<, -10.0
    assert_equal 256, body["transfer_curve"].size
    assert_equal 256, body.dig("frontend_hookup", "waveshaper_curve").size
    assert_operator body.dig("telemetry", "harmonic_saturation_pct"), :>, 1.0
    assert_operator body.dig("telemetry", "process_time_us"), :>=, 0.0
    assert_equal %w[hpf low_shelf mid_peak high_shelf lpf], body["biquads"].keys
  end

  test "POST /workstation/dsp/process processes live frontend stereo PCM frames and C test signals through Rust+C23 backend DSP" do
    frames = 256
    in_l = Array.new(frames) { |i| (0.8 * Math.sin(2.0 * Math::PI * 240.0 * i / 48_000.0)).round(5) }
    in_r = Array.new(frames) { |i| (0.8 * Math.cos(2.0 * Math::PI * 360.0 * i / 48_000.0)).round(5) }

    post process_workstation_dsp_url, params: {
      sample_rate: 48_000,
      left: in_l,
      right: in_r,
      master_out: {
        master_volume_db: 0.0,
        master_dsp: {
          enabled: true,
          stereo_width: 0.0,
          drive: 0.35,
          comp_threshold_db: -22.0,
          comp_ratio: 6.0,
          makeup_gain_db: 6.0,
          limiter_ceiling_db: -2.0
        }
      }
    }, as: :json

    assert_response :success
    body = JSON.parse(response.body)
    assert_equal "live_bus", body["source"]
    assert_equal frames, body["frames"]
    assert_equal frames, body["out_left"].size
    assert_equal frames, body["out_right"].size
    assert_in_delta 1.0, body.dig("telemetry", "stereo_correlation"), 0.01
    expected_ceil = 10.0**(-2.0 / 20.0)
    assert_operator body.dig("telemetry", "out_peak_l"), :<=, expected_ceil + 1e-3

    # Also supports built-in C23 test signal rendering when no PCM arrays supplied
    post process_workstation_dsp_url, params: {
      sample_rate: 48_000,
      signal_type: 2,
      frames: 512,
      master_out: { master_volume_db: -1.0, master_dsp: { enabled: true, drive: 0.25 } }
    }, as: :json
    assert_response :success
    sig_body = JSON.parse(response.body)
    assert_equal "test_signal", sig_body["source"]
    assert_equal 512, sig_body["out_left"].size
    assert_equal 512, sig_body["out_right"].size
  end

  test "workstation renders interactive visual DSP Rack dialog and launch triggers across zones" do
    get workstation_url
    assert_response :success

    assert_select "dialog#jaku-dsp-rack-modal[data-controller*='dsp-rack']"
    assert_select "#jaku-dsp-rack-modal canvas[data-dsp-rack-target='eqCanvas']"
    assert_select "#jaku-dsp-rack-modal canvas[data-dsp-rack-target='transferCanvas']"
    assert_select "#jaku-dsp-rack-modal canvas[data-dsp-rack-target='scopeCanvas']"
    assert_select "#jaku-dsp-rack-modal button[data-action*='dsp-rack#runBackendProcess']"
    assert_select "#jaku-dsp-rack-modal button[data-action*='dsp-rack#auditionBackendOutput']"
    assert_select "#jaku-dsp-rack-modal select[data-dsp-rack-target='presetSelect']"
    assert_select "[data-zone='header'] button[data-action*='workstation#openDspRack']"
    assert_select "[data-zone='master-meter'] button[data-action*='workstation#openDspRack']"
    assert_select "[data-zone='master-out-channel'] button[data-action*='workstation#openDspRack']"
  end
end
