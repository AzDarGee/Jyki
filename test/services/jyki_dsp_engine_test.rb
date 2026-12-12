# frozen_string_literal: true

require "test_helper"

class JykiDspEngineTest < ActiveSupport::TestCase
  self.fixture_table_names = []

  test "loads compiled native Rust + C23 shared library via Ruby Fiddle" do
    assert_equal :native_rust_c, JykiDspEngine.backend
    assert_equal 1, JykiDspEngine.abi_version
    assert_operator JykiDspEngine.c_std_version, :>=, 199901

    info = JykiDspEngine.engine_info
    assert_equal true, info[:native_loaded]
    assert_equal "native_rust_c", info[:backend]
    assert_match(/Ruby.*Rust.*C/i, info[:stack])
  end

  test "evaluates EQ frequency response, transfer curve, biquads, and telemetry accurately in native Rust+C" do
    params = {
      "enabled" => true,
      "muted" => false,
      "master_volume_db" => -1.5,
      "hpf_hz" => 240.0,
      "lpf_hz" => 5500.0,
      "low_shelf_db" => 0.0,
      "mid_peak_db" => 6.0,
      "mid_peak_hz" => 1000.0,
      "mid_peak_q" => 1.2,
      "high_shelf_db" => 0.0,
      "drive" => 0.5,
      "stereo_width" => 1.25,
      "comp_threshold_db" => -22.0,
      "comp_ratio" => 5.0,
      "comp_attack_ms" => 3.0,
      "comp_release_ms" => 100.0,
      "makeup_gain_db" => 2.0,
      "limiter_ceiling_db" => -1.0
    }

    res = JykiDspEngine.evaluate(params, sample_rate: 48_000.0, signal_type: 0, freq_points: 64, transfer_points: 256, preview_frames: 256)

    assert_equal :native_rust_c, res[:backend]
    assert_equal 64, res.dig(:frequency_response, :freqs_hz).size
    assert_equal 64, res.dig(:frequency_response, :mag_db).size
    assert_equal 256, res[:transfer_curve].size
    assert_equal 256, res.dig(:waveform_preview, :in).size
    assert_equal 256, res.dig(:waveform_preview, :out).size

    # 20Hz attenuated by 240Hz HPF; 20kHz attenuated by 5.5kHz LPF
    assert_operator res.dig(:frequency_response, :mag_db).first, :<, -16.0
    assert_operator res.dig(:frequency_response, :mag_db).last, :<, -12.0

    # Peak around 1 kHz boosted by +6dB
    freqs = res.dig(:frequency_response, :freqs_hz)
    mags = res.dig(:frequency_response, :mag_db)
    idx_1k = freqs.each_with_index.min_by { |f, _| (f - 1000.0).abs }.last
    assert_operator mags[idx_1k], :>, 3.5

    # All 5 biquad stages returned
    assert_equal %i[hpf low_shelf mid_peak high_shelf lpf], res[:biquads].keys

    # Telemetry populated with realistic saturation and timing
    tel = res[:telemetry]
    assert_operator tel[:harmonic_saturation_pct], :>, 1.0
    assert_operator tel[:process_time_us], :>=, 0.0
    assert_operator tel[:out_peak_l], :<=, 1.0
  end

  test "processes stereo buffers through native Rust+C with mono folddown, limiter ceiling, bypass, and mute" do
    n = 512
    in_l = Array.new(n) { |i| 0.85 * Math.sin(2.0 * Math::PI * 220.0 * i / 48_000.0) }
    in_r = Array.new(n) { |i| 0.85 * Math.cos(2.0 * Math::PI * 330.0 * i / 48_000.0) }

    # 1. Stereo width = 0 folds stereo to pure mono & limiter clamps at -3 dB
    res = JykiDspEngine.process_stereo(
      in_l,
      in_r,
      {
        "enabled" => true,
        "muted" => false,
        "stereo_width" => 0.0,
        "comp_threshold_db" => -24.0,
        "comp_ratio" => 6.0,
        "makeup_gain_db" => 8.0,
        "limiter_ceiling_db" => -3.0,
        "master_volume_db" => 0.0
      },
      sample_rate: 48_000.0
    )

    assert_equal n, res[:out_left].size
    assert_equal n, res[:out_right].size
    expected_ceil = 10.0**(-3.0 / 20.0)
    assert_operator res.dig(:telemetry, :out_peak_l), :<=, expected_ceil + 1e-3
    assert_in_delta 1.0, res.dig(:telemetry, :stereo_correlation), 0.01
    assert_operator res.dig(:telemetry, :gain_reduction_db), :<, -0.5

    # 2. Bypass flattens EQ & transfer curve and skips compression
    bypassed = JykiDspEngine.evaluate({ "enabled" => false, "hpf_hz" => 350.0, "mid_peak_db" => 10.0, "drive" => 0.9 })
    assert bypassed.dig(:frequency_response, :mag_db).all? { |db| db.abs < 1e-4 }
    assert_in_delta 0.0, bypassed.dig(:telemetry, :gain_reduction_db), 1e-4
    assert_in_delta 0.0, bypassed.dig(:telemetry, :harmonic_saturation_pct), 1e-4

    # 3. Mute silences output
    muted = JykiDspEngine.process_stereo(in_l, in_r, { "enabled" => true, "muted" => true })
    assert muted[:out_left].all? { |s| s.abs < 1e-6 }
    assert muted[:out_right].all? { |s| s.abs < 1e-6 }
  end

  test "pure-Ruby fallback matches native Rust+C frequency response and transfer curve closely" do
    params = {
      "enabled" => true,
      "muted" => false,
      "hpf_hz" => 110.0,
      "lpf_hz" => 12_000.0,
      "low_shelf_db" => 3.5,
      "mid_peak_db" => -4.0,
      "mid_peak_hz" => 900.0,
      "mid_peak_q" => 1.5,
      "high_shelf_db" => 2.5,
      "drive" => 0.35,
      "comp_threshold_db" => -16.0,
      "comp_ratio" => 4.0,
      "makeup_gain_db" => 1.5,
      "limiter_ceiling_db" => -0.5
    }

    native_res = JykiDspEngine.evaluate(params, sample_rate: 48_000.0, freq_points: 32, transfer_points: 64, preview_frames: 128)
    ruby_res = JykiDspEngine.evaluate_ruby_fallback(params, sample_rate: 48_000.0, freq_points: 32, transfer_points: 64, preview_frames: 128)

    assert_equal :ruby_fallback, ruby_res[:backend]
    native_res.dig(:frequency_response, :mag_db).zip(ruby_res.dig(:frequency_response, :mag_db)).each do |n_db, r_db|
      assert_in_delta n_db, r_db, 0.05
    end
    native_res[:transfer_curve].zip(ruby_res[:transfer_curve]).each do |n_y, r_y|
      assert_in_delta n_y, r_y, 0.02
    end
  end

  test "BackendDspService exposes presets, evaluates chain, and builds frontend_hookup contract" do
    presets = BackendDspService.preset_list
    assert_operator presets.size, :>=, 5
    assert presets.any? { |p| p[:id] == "warm_tape" }

    warm = BackendDspService.preset_for("warm_tape")
    eval_payload = BackendDspService.evaluate(master_out: warm, sample_rate: 48_000.0, signal_type: 0)

    assert_equal "native_rust_c", eval_payload.dig(:engine, :backend)
    assert_equal 256, eval_payload.dig(:frontend_hookup, :waveshaper_curve).size
    assert_equal 64, eval_payload.dig(:frequency_response, :mag_db).size
    assert_in_delta warm["master_dsp"]["drive"], eval_payload.dig(:frontend_hookup, :master_dsp, "drive"), 0.001

    proc_payload = BackendDspService.process(master_out: warm, sample_rate: 48_000.0, signal_type: 1, frames: 512)
    assert_equal 512, proc_payload[:out_left].size
    assert_equal 512, proc_payload[:out_right].size
    assert proc_payload.dig(:telemetry, :out_lufs).is_a?(Numeric)
  end
end
