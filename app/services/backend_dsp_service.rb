# frozen_string_literal: true

class BackendDspService
  SIGNAL_TYPES = [
    { id: 0, key: "raga_chord", label: "Raga Chord (C23)" },
    { id: 1, key: "drum_transients", label: "Drum Transients (C23)" },
    { id: 2, key: "stereo_texture", label: "Stereo Texture (C23)" },
    { id: 3, key: "freq_sweep", label: "Log Sweep 40Hz–12kHz" }
  ].freeze

  PRESETS = [
    {
      id: "clean_master",
      name: "Clean Master",
      tagline: "Transparent unity mastering bus",
      master_volume_db: 0.0,
      master_dsp: {
        "enabled" => true,
        "muted" => false,
        "hpf_hz" => 20.0,
        "lpf_hz" => 20_000.0,
        "low_shelf_db" => 0.0,
        "mid_peak_db" => 0.0,
        "mid_peak_hz" => 1_200.0,
        "mid_peak_q" => 1.0,
        "high_shelf_db" => 0.0,
        "drive" => 0.0,
        "stereo_width" => 1.0,
        "comp_threshold_db" => -12.0,
        "comp_ratio" => 3.0,
        "comp_attack_ms" => 5.0,
        "comp_release_ms" => 120.0,
        "makeup_gain_db" => 0.0,
        "limiter_ceiling_db" => -0.3,
        "preset" => "clean_master"
      }
    },
    {
      id: "warm_tape",
      name: "Warm Tape",
      tagline: "35Hz sub tidy, analog tape saturation & glue",
      master_volume_db: -0.5,
      master_dsp: {
        "enabled" => true,
        "muted" => false,
        "hpf_hz" => 35.0,
        "lpf_hz" => 16_500.0,
        "low_shelf_db" => 2.2,
        "mid_peak_db" => -1.0,
        "mid_peak_hz" => 420.0,
        "mid_peak_q" => 0.9,
        "high_shelf_db" => 1.4,
        "drive" => 0.42,
        "stereo_width" => 1.12,
        "comp_threshold_db" => -16.0,
        "comp_ratio" => 3.2,
        "comp_attack_ms" => 12.0,
        "comp_release_ms" => 160.0,
        "makeup_gain_db" => 1.8,
        "limiter_ceiling_db" => -0.5,
        "preset" => "warm_tape"
      }
    },
    {
      id: "club_punch",
      name: "Club Punch",
      tagline: "Tight 30Hz sub weight, punchy bus comp & wide tops",
      master_volume_db: 0.0,
      master_dsp: {
        "enabled" => true,
        "muted" => false,
        "hpf_hz" => 30.0,
        "lpf_hz" => 19_000.0,
        "low_shelf_db" => 3.5,
        "mid_peak_db" => -1.8,
        "mid_peak_hz" => 520.0,
        "mid_peak_q" => 1.1,
        "high_shelf_db" => 2.6,
        "drive" => 0.28,
        "stereo_width" => 1.25,
        "comp_threshold_db" => -18.5,
        "comp_ratio" => 4.5,
        "comp_attack_ms" => 18.0,
        "comp_release_ms" => 90.0,
        "makeup_gain_db" => 3.0,
        "limiter_ceiling_db" => -0.2,
        "preset" => "club_punch"
      }
    },
    {
      id: "vocal_air",
      name: "Vocal Air",
      tagline: "Clean 80Hz rolloff, 2.8kHz presence & airy sheen",
      master_volume_db: -0.4,
      master_dsp: {
        "enabled" => true,
        "muted" => false,
        "hpf_hz" => 80.0,
        "lpf_hz" => 20_000.0,
        "low_shelf_db" => -1.5,
        "mid_peak_db" => 3.2,
        "mid_peak_hz" => 2_800.0,
        "mid_peak_q" => 1.4,
        "high_shelf_db" => 3.5,
        "drive" => 0.14,
        "stereo_width" => 1.05,
        "comp_threshold_db" => -15.0,
        "comp_ratio" => 2.8,
        "comp_attack_ms" => 8.0,
        "comp_release_ms" => 140.0,
        "makeup_gain_db" => 1.2,
        "limiter_ceiling_db" => -0.5,
        "preset" => "vocal_air"
      }
    },
    {
      id: "raga_silk",
      name: "Raga Silk",
      tagline: "Resonant acoustic sheen & gentle sitar/tabla dynamics",
      master_volume_db: -0.3,
      master_dsp: {
        "enabled" => true,
        "muted" => false,
        "hpf_hz" => 42.0,
        "lpf_hz" => 18_000.0,
        "low_shelf_db" => 1.5,
        "mid_peak_db" => 2.0,
        "mid_peak_hz" => 1_650.0,
        "mid_peak_q" => 1.6,
        "high_shelf_db" => 2.2,
        "drive" => 0.22,
        "stereo_width" => 1.32,
        "comp_threshold_db" => -14.0,
        "comp_ratio" => 2.4,
        "comp_attack_ms" => 15.0,
        "comp_release_ms" => 200.0,
        "makeup_gain_db" => 1.0,
        "limiter_ceiling_db" => -0.6,
        "preset" => "raga_silk"
      }
    },
    {
      id: "lo_fi_dub",
      name: "Lo-Fi Dub",
      tagline: "Warm 6kHz rolloff, heavy tape drive & narrow vintage stereo",
      master_volume_db: -1.0,
      master_dsp: {
        "enabled" => true,
        "muted" => false,
        "hpf_hz" => 95.0,
        "lpf_hz" => 6_200.0,
        "low_shelf_db" => 3.0,
        "mid_peak_db" => 2.5,
        "mid_peak_hz" => 850.0,
        "mid_peak_q" => 0.85,
        "high_shelf_db" => -4.5,
        "drive" => 0.72,
        "stereo_width" => 0.55,
        "comp_threshold_db" => -22.0,
        "comp_ratio" => 6.0,
        "comp_attack_ms" => 4.0,
        "comp_release_ms" => 220.0,
        "makeup_gain_db" => 3.5,
        "limiter_ceiling_db" => -1.0,
        "preset" => "lo_fi_dub"
      }
    }
  ].freeze

  class << self
    def preset_list
      PRESETS.map do |preset|
        {
          id: preset[:id],
          name: preset[:name],
          tagline: preset[:tagline],
          master_volume_db: preset[:master_volume_db],
          master_dsp: preset[:master_dsp].dup
        }
      end
    end

    def preset_for(preset_id)
      found = PRESETS.find { |p| p[:id] == preset_id.to_s } || PRESETS.first
      {
        "master_volume_db" => found[:master_volume_db],
        "master_dsp" => found[:master_dsp].dup
      }
    end

    def normalize_master_out(raw_master_out)
      src = raw_master_out.is_a?(Hash) ? raw_master_out.deep_stringify_keys : {}
      vol_db =
        if src.key?("master_volume_db")
          src["master_volume_db"].to_f.clamp(-24.0, 6.0).round(2)
        else
          0.0
        end

      raw_dsp = src["master_dsp"].is_a?(Hash) ? src["master_dsp"] : src
      sanitized_dsp = Project::DEFAULT_MASTER_DSP_CONFIG.merge(
        CrdtSyncEngine.sanitize_master_dsp_settings(raw_dsp)
      )

      {
        "master_volume_db" => vol_db,
        "master_dsp" => sanitized_dsp
      }
    end

    def evaluate(master_out: {}, sample_rate: 48_000.0, signal_type: 0, freq_points: 64, transfer_points: 256, preview_frames: 256)
      normalized = normalize_master_out(master_out)
      engine_params = normalized["master_dsp"].merge("master_volume_db" => normalized["master_volume_db"])

      result = JykiDspEngine.evaluate(
        engine_params,
        sample_rate: sample_rate,
        signal_type: signal_type,
        freq_points: freq_points,
        transfer_points: transfer_points,
        preview_frames: preview_frames
      )

      build_payload(normalized: normalized, result: result)
    end

    def process(master_out: {}, left: nil, right: nil, sample_rate: 48_000.0, signal_type: 0, frames: 512)
      normalized = normalize_master_out(master_out)
      engine_params = normalized["master_dsp"].merge("master_volume_db" => normalized["master_volume_db"])
      fs = sample_rate.to_f.clamp(22_050.0, 384_000.0)

      if left.is_a?(Array) && right.is_a?(Array) && left.any? && right.any?
        n = [ left.size, right.size, JykiDspEngine::MAX_FRAMES ].min
        in_l = left.first(n).map { |v| safe_sample(v) }
        in_r = right.first(n).map { |v| safe_sample(v) }
        source = "live_bus"
      else
        n = frames.to_i.clamp(64, JykiDspEngine::MAX_FRAMES)
        sig = JykiDspEngine.generate_signal(signal_type: signal_type, sample_rate: fs, frames: n)
        in_l = sig[:left]
        in_r = sig[:right]
        source = "test_signal"
      end

      processed = JykiDspEngine.process_stereo(in_l, in_r, engine_params, sample_rate: fs)
      curves = JykiDspEngine.evaluate(
        engine_params,
        sample_rate: fs,
        signal_type: signal_type,
        freq_points: 64,
        transfer_points: 256,
        preview_frames: 256
      )

      preview_len = [ 256, processed[:frames] ].min
      step = [ 1, processed[:frames] / preview_len ].max
      wave_in = []
      wave_out = []
      (0...processed[:frames]).step(step).first(preview_len).each do |idx|
        wave_in << (0.5 * (in_l[idx] + in_r[idx])).round(5)
        wave_out << (0.5 * (processed[:out_left][idx] + processed[:out_right][idx])).round(5)
      end

      build_payload(normalized: normalized, result: curves.merge(telemetry: processed[:telemetry])).merge(
        source: source,
        frames: processed[:frames],
        sample_rate: processed[:sample_rate],
        out_left: processed[:out_left],
        out_right: processed[:out_right],
        waveform_preview: { in: wave_in, out: wave_out }
      )
    end

    private

      def build_payload(normalized:, result:)
        info = JykiDspEngine.engine_info
        dsp = normalized["master_dsp"]
        {
          engine: info,
          master_out: normalized,
          signal_type: result[:signal_type],
          signal_types: SIGNAL_TYPES,
          presets: preset_list,
          biquads: result[:biquads],
          frequency_response: result[:frequency_response],
          transfer_curve: result[:transfer_curve],
          waveform_preview: result[:waveform_preview],
          telemetry: result[:telemetry],
          frontend_hookup: {
            engine_backend: info[:backend],
            stack: info[:stack],
            master_volume_db: normalized["master_volume_db"],
            master_dsp: dsp,
            waveshaper_curve: build_pure_waveshaper_curve(dsp),
            biquads: result[:biquads],
            process_time_us: result.dig(:telemetry, :process_time_us)
          }
        }
      end

      def build_pure_waveshaper_curve(dsp, points: 256)
        enabled = dsp["enabled"] != false
        drive = dsp["drive"].to_f.clamp(0.0, 1.0)
        denom = (points - 1).to_f
        k = 1.0 + drive * 12.0
        norm = Math.tanh(k)
        norm = 1.0 if norm < 1e-5

        Array.new(points) do |i|
          x = (i * 2.0 / denom) - 1.0
          if !enabled || drive <= 0.0001
            x.round(5)
          else
            (Math.tanh(x * k) / norm).round(5)
          end
        end
      end

      def safe_sample(val)
        n = Float(val)
        n.finite? ? n.clamp(-8.0, 8.0) : 0.0
      rescue ArgumentError, TypeError
        0.0
      end
  end
end
