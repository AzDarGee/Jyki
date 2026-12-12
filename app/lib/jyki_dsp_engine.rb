# frozen_string_literal: true

require "fiddle"
require "rbconfig"

module JykiDspEngine
  MAX_FRAMES = 4096
  DEFAULT_FREQ_POINTS = 64
  DEFAULT_TRANSFER_POINTS = 256
  DEFAULT_PREVIEW_FRAMES = 256

  BIQUAD_NAMES = [ :hpf, :low_shelf, :mid_peak, :high_shelf, :lpf ].freeze

  TELEMETRY_KEYS = [
    :in_peak_l, :in_peak_r, :out_peak_l, :out_peak_r,
    :in_rms_l, :in_rms_r, :out_rms_l, :out_rms_r,
    :in_lufs, :out_lufs, :gain_reduction_db, :limiter_reduction_db,
    :stereo_correlation, :dc_offset, :harmonic_saturation_pct, :process_time_us
  ].freeze

  DEFAULT_PARAMS = {
    "enabled" => true,
    "muted" => false,
    "sample_rate" => 48_000.0,
    "master_volume_db" => 0.0,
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
    "limiter_ceiling_db" => -0.3
  }.freeze

  @mutex = Mutex.new
  @loaded = false
  @native_fns = nil
  @library_path = nil

  class << self
    def library_path
      ext = RbConfig::CONFIG["host_os"] =~ /darwin/ ? "dylib" : "so"
      Rails.root.join("ext/jyki_dsp/target/release/libjyki_dsp.#{ext}")
    end

    def load!
      @mutex.synchronize do
        return @native_fns.present? if @loaded

        @loaded = true
        path = library_path
        if File.exist?(path)
          handle = Fiddle.dlopen(path.to_s)
          @library_path = path.to_s
          @native_fns = {
            handle: handle,
            abi_version: Fiddle::Function.new(handle["jyki_dsp_abi_version"], [], Fiddle::TYPE_UINT),
            c_std_version: Fiddle::Function.new(handle["jyki_dsp_c_std_version"], [], Fiddle::TYPE_LONG_LONG),
            evaluate: Fiddle::Function.new(
              handle["jyki_dsp_evaluate"],
              [
                Fiddle::TYPE_VOIDP, # params
                Fiddle::TYPE_VOIDP, # freqs_out
                Fiddle::TYPE_VOIDP, # mag_db_out
                Fiddle::TYPE_INT,   # freq_points
                Fiddle::TYPE_VOIDP, # transfer_out
                Fiddle::TYPE_INT,   # transfer_points
                Fiddle::TYPE_VOIDP, # biquads_out
                Fiddle::TYPE_INT,   # signal_type
                Fiddle::TYPE_INT,   # preview_frames
                Fiddle::TYPE_VOIDP, # wave_in_out
                Fiddle::TYPE_VOIDP, # wave_out_out
                Fiddle::TYPE_VOIDP  # telemetry_out
              ],
              Fiddle::TYPE_INT
            ),
            process_stereo: Fiddle::Function.new(
              handle["jyki_dsp_process_stereo"],
              [
                Fiddle::TYPE_VOIDP, # params
                Fiddle::TYPE_VOIDP, # in_l
                Fiddle::TYPE_VOIDP, # in_r
                Fiddle::TYPE_VOIDP, # out_l
                Fiddle::TYPE_VOIDP, # out_r
                Fiddle::TYPE_INT,   # frames
                Fiddle::TYPE_VOIDP  # telemetry_out
              ],
              Fiddle::TYPE_INT
            ),
            generate_signal: Fiddle::Function.new(
              handle["jyki_dsp_generate_signal"],
              [
                Fiddle::TYPE_INT,   # signal_type
                Fiddle::TYPE_FLOAT, # sample_rate
                Fiddle::TYPE_VOIDP, # out_l
                Fiddle::TYPE_VOIDP, # out_r
                Fiddle::TYPE_INT    # frames
              ],
              Fiddle::TYPE_INT
            )
          }
          Rails.logger&.info("🎛 [JykiDspEngine] Loaded native Rust + C23 DSP engine from #{path}")
          return true
        end

        Rails.logger&.warn("⚠️ [JykiDspEngine] Native library not found at #{path}; using Ruby fallback until `bin/rails jyki_dsp:compile`.")
        false
      rescue StandardError => e
        Rails.logger&.error("⚠️ [JykiDspEngine] Failed to load native Rust + C23 library (#{e.message}); falling back to Ruby.")
        @native_fns = nil
        false
      end
    end

    def reload!
      @mutex.synchronize do
        @loaded = false
        @native_fns = nil
      end
      load!
    end

    def native_loaded?
      load! unless @loaded
      @native_fns.present?
    end

    def backend
      native_loaded? ? :native_rust_c : :ruby_fallback
    end

    def abi_version
      return @native_fns[:abi_version].call.to_i if native_loaded?

      1
    end

    def c_std_version
      return @native_fns[:c_std_version].call.to_i if native_loaded?

      0
    end

    def engine_info
      native = native_loaded?
      c_ver = c_std_version
      c_label = c_ver >= 202311 ? "C23" : (c_ver >= 201710 ? "C17" : "C99")
      {
        backend: backend.to_s,
        native_loaded: native,
        abi_version: abi_version,
        c_std_version: c_ver,
        stack: native ? "Ruby #{RUBY_VERSION} -> Rust cdylib -> #{c_label} Kernel" : "Ruby #{RUBY_VERSION} Fallback DSP",
        library_path: native ? @library_path : nil
      }
    end

    def normalize_params(raw_params, sample_rate: nil)
      src = raw_params.is_a?(Hash) ? raw_params.stringify_keys : {}
      bool_caster = ActiveModel::Type::Boolean.new

      enabled = src.key?("enabled") ? bool_caster.cast(src["enabled"]) : DEFAULT_PARAMS["enabled"]
      muted = src.key?("muted") ? bool_caster.cast(src["muted"]) : DEFAULT_PARAMS["muted"]
      fs = finite_clamp(sample_rate || src["sample_rate"], 22_050.0, 384_000.0, DEFAULT_PARAMS["sample_rate"])

      {
        "enabled" => !!enabled,
        "muted" => !!muted,
        "sample_rate" => fs,
        "master_volume_db" => finite_clamp(src["master_volume_db"], -24.0, 6.0, DEFAULT_PARAMS["master_volume_db"]),
        "hpf_hz" => finite_clamp(src["hpf_hz"], 20.0, 400.0, DEFAULT_PARAMS["hpf_hz"]),
        "lpf_hz" => finite_clamp(src["lpf_hz"], 1_000.0, 20_000.0, DEFAULT_PARAMS["lpf_hz"]),
        "low_shelf_db" => finite_clamp(src["low_shelf_db"], -12.0, 12.0, DEFAULT_PARAMS["low_shelf_db"]),
        "mid_peak_db" => finite_clamp(src["mid_peak_db"], -12.0, 12.0, DEFAULT_PARAMS["mid_peak_db"]),
        "mid_peak_hz" => finite_clamp(src["mid_peak_hz"], 250.0, 6_000.0, DEFAULT_PARAMS["mid_peak_hz"]),
        "mid_peak_q" => finite_clamp(src["mid_peak_q"], 0.4, 6.0, DEFAULT_PARAMS["mid_peak_q"]),
        "high_shelf_db" => finite_clamp(src["high_shelf_db"], -12.0, 12.0, DEFAULT_PARAMS["high_shelf_db"]),
        "drive" => finite_clamp(src["drive"], 0.0, 1.0, DEFAULT_PARAMS["drive"]),
        "stereo_width" => finite_clamp(src["stereo_width"], 0.0, 2.0, DEFAULT_PARAMS["stereo_width"]),
        "comp_threshold_db" => finite_clamp(src["comp_threshold_db"], -40.0, 0.0, DEFAULT_PARAMS["comp_threshold_db"]),
        "comp_ratio" => finite_clamp(src["comp_ratio"], 1.0, 20.0, DEFAULT_PARAMS["comp_ratio"]),
        "comp_attack_ms" => finite_clamp(src["comp_attack_ms"], 0.5, 100.0, DEFAULT_PARAMS["comp_attack_ms"]),
        "comp_release_ms" => finite_clamp(src["comp_release_ms"], 20.0, 1_000.0, DEFAULT_PARAMS["comp_release_ms"]),
        "makeup_gain_db" => finite_clamp(src["makeup_gain_db"], -6.0, 12.0, DEFAULT_PARAMS["makeup_gain_db"]),
        "limiter_ceiling_db" => finite_clamp(src["limiter_ceiling_db"], -6.0, 0.0, DEFAULT_PARAMS["limiter_ceiling_db"])
      }
    end

    def evaluate(raw_params = {}, sample_rate: 48_000.0, signal_type: 0, freq_points: DEFAULT_FREQ_POINTS, transfer_points: DEFAULT_TRANSFER_POINTS, preview_frames: DEFAULT_PREVIEW_FRAMES)
      return evaluate_ruby_fallback(raw_params, sample_rate: sample_rate, signal_type: signal_type, freq_points: freq_points, transfer_points: transfer_points, preview_frames: preview_frames) unless native_loaded?

      p = normalize_params(raw_params, sample_rate: sample_rate)
      n_freq = freq_points.to_i.clamp(8, 512)
      n_xfer = transfer_points.to_i.clamp(16, 512)
      n_frames = preview_frames.to_i.clamp(64, MAX_FRAMES)
      sig = signal_type.to_i.clamp(0, 3)

      params_buf = pack_params(p)
      freqs_buf = "\0".b * (n_freq * 4)
      mags_buf = "\0".b * (n_freq * 4)
      xfer_buf = "\0".b * (n_xfer * 4)
      biquads_buf = "\0".b * (5 * 5 * 4)
      wave_in_buf = "\0".b * (n_frames * 4)
      wave_out_buf = "\0".b * (n_frames * 4)
      tel_buf = "\0".b * (16 * 4)

      rc = @native_fns[:evaluate].call(
        params_buf,
        freqs_buf,
        mags_buf,
        n_freq,
        xfer_buf,
        n_xfer,
        biquads_buf,
        sig,
        n_frames,
        wave_in_buf,
        wave_out_buf,
        tel_buf
      )
      raise "JykiDspEngine native evaluate failed (rc=#{rc})" unless rc == 0

      {
        backend: :native_rust_c,
        abi_version: abi_version,
        c_std_version: c_std_version,
        sample_rate: p["sample_rate"],
        signal_type: sig,
        biquads: unpack_biquads(biquads_buf),
        frequency_response: {
          freqs_hz: freqs_buf.unpack("f*").map { |v| v.round(2) },
          mag_db: mags_buf.unpack("f*").map { |v| v.round(3) }
        },
        transfer_curve: xfer_buf.unpack("f*").map { |v| v.round(5) },
        waveform_preview: {
          in: wave_in_buf.unpack("f*").map { |v| v.round(5) },
          out: wave_out_buf.unpack("f*").map { |v| v.round(5) }
        },
        telemetry: unpack_telemetry(tel_buf)
      }
    end

    def process_stereo(left_samples, right_samples, raw_params = {}, sample_rate: 48_000.0)
      return process_stereo_ruby_fallback(left_samples, right_samples, raw_params, sample_rate: sample_rate) unless native_loaded?

      frames = [ left_samples.size, right_samples.size, MAX_FRAMES ].min
      raise ArgumentError, "Stereo buffer must contain at least 1 frame" if frames <= 0

      p = normalize_params(raw_params, sample_rate: sample_rate)
      params_buf = pack_params(p)
      in_l_buf = left_samples.first(frames).map(&:to_f).pack("f*")
      in_r_buf = right_samples.first(frames).map(&:to_f).pack("f*")
      out_l_buf = "\0".b * (frames * 4)
      out_r_buf = "\0".b * (frames * 4)
      tel_buf = "\0".b * (16 * 4)

      rc = @native_fns[:process_stereo].call(
        params_buf,
        in_l_buf,
        in_r_buf,
        out_l_buf,
        out_r_buf,
        frames,
        tel_buf
      )
      raise "JykiDspEngine native process_stereo failed (rc=#{rc})" unless rc == 0

      {
        backend: :native_rust_c,
        sample_rate: p["sample_rate"],
        frames: frames,
        out_left: out_l_buf.unpack("f*").map { |v| v.round(6) },
        out_right: out_r_buf.unpack("f*").map { |v| v.round(6) },
        telemetry: unpack_telemetry(tel_buf)
      }
    end

    def generate_signal(signal_type: 0, sample_rate: 48_000.0, frames: 512)
      n = frames.to_i.clamp(1, MAX_FRAMES)
      sig = signal_type.to_i.clamp(0, 3)
      fs = finite_clamp(sample_rate, 22_050.0, 384_000.0, 48_000.0)

      if native_loaded?
        out_l_buf = "\0".b * (n * 4)
        out_r_buf = "\0".b * (n * 4)
        rc = @native_fns[:generate_signal].call(sig, fs, out_l_buf, out_r_buf, n)
        raise "JykiDspEngine native generate_signal failed (rc=#{rc})" unless rc == 0

        {
          left: out_l_buf.unpack("f*"),
          right: out_r_buf.unpack("f*"),
          sample_rate: fs,
          signal_type: sig
        }
      else
        generate_signal_ruby(sig, fs, n)
      end
    end

    # Deterministic Pure-Ruby Fallback (1:1 mathematical mirror of C23 kernel)
    def evaluate_ruby_fallback(raw_params = {}, sample_rate: 48_000.0, signal_type: 0, freq_points: DEFAULT_FREQ_POINTS, transfer_points: DEFAULT_TRANSFER_POINTS, preview_frames: DEFAULT_PREVIEW_FRAMES)
      t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      p = normalize_params(raw_params, sample_rate: sample_rate)
      n_freq = freq_points.to_i.clamp(8, 512)
      n_xfer = transfer_points.to_i.clamp(16, 512)
      n_frames = preview_frames.to_i.clamp(64, MAX_FRAMES)
      sig = signal_type.to_i.clamp(0, 3)

      biquads_list = ruby_compute_biquads(p)
      freqs, mags = ruby_frequency_response(p, biquads_list, n_freq)
      xfer = ruby_transfer_curve(p, n_xfer)
      sig_data = generate_signal_ruby(sig, p["sample_rate"], n_frames)
      processed = process_stereo_ruby_fallback(sig_data[:left], sig_data[:right], p, sample_rate: p["sample_rate"])

      wave_in = Array.new(n_frames) { |i| (0.5 * (sig_data[:left][i] + sig_data[:right][i])).round(5) }
      wave_out = Array.new(n_frames) { |i| (0.5 * (processed[:out_left][i] + processed[:out_right][i])).round(5) }
      elapsed_us = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1_000_000.0).round(2)

      biquad_hash = {}
      BIQUAD_NAMES.each_with_index { |name, idx| biquad_hash[name] = biquads_list[idx] }

      {
        backend: :ruby_fallback,
        abi_version: 1,
        c_std_version: 0,
        sample_rate: p["sample_rate"],
        signal_type: sig,
        biquads: biquad_hash,
        frequency_response: {
          freqs_hz: freqs.map { |v| v.round(2) },
          mag_db: mags.map { |v| v.round(3) }
        },
        transfer_curve: xfer.map { |v| v.round(5) },
        waveform_preview: { in: wave_in, out: wave_out },
        telemetry: processed[:telemetry].merge(process_time_us: elapsed_us)
      }
    end

    def process_stereo_ruby_fallback(left_samples, right_samples, raw_params = {}, sample_rate: 48_000.0)
      t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      frames = [ left_samples.size, right_samples.size, MAX_FRAMES ].min
      raise ArgumentError, "Stereo buffer must contain at least 1 frame" if frames <= 0

      p = normalize_params(raw_params, sample_rate: sample_rate)
      fs = p["sample_rate"]
      biquads = ruby_compute_biquads(p)
      st_l = Array.new(5) { [ 0.0, 0.0 ] }
      st_r = Array.new(5) { [ 0.0, 0.0 ] }

      drive = p["drive"]
      width = p["stereo_width"]
      comp_thresh = p["comp_threshold_db"]
      comp_ratio = p["comp_ratio"]
      makeup_lin = 10.0**(p["makeup_gain_db"] / 20.0)
      lim_ceil_lin = 10.0**(p["limiter_ceiling_db"] / 20.0)
      master_lin = (p["muted"] || p["master_volume_db"] <= -23.5) ? 0.0 : (10.0**(p["master_volume_db"] / 20.0))

      att_coeff = Math.exp(-1.0 / ((p["comp_attack_ms"] * 0.001) * fs))
      rel_coeff = Math.exp(-1.0 / ((p["comp_release_ms"] * 0.001) * fs))
      lim_att = Math.exp(-1.0 / (0.0005 * fs))
      lim_rel = Math.exp(-1.0 / (0.050 * fs))

      comp_env = 0.0
      lim_env = 0.0
      max_gr_db = 0.0
      max_lim_db = 0.0

      in_pk_l = 0.0
      in_pk_r = 0.0
      out_pk_l = 0.0
      out_pk_r = 0.0
      in_sq_l = 0.0
      in_sq_r = 0.0
      out_sq_l = 0.0
      out_sq_r = 0.0
      corr_dot = 0.0
      dc_sum = 0.0
      sat_xx = 0.0
      sat_yy = 0.0
      sat_xy = 0.0

      out_l = Array.new(frames, 0.0)
      out_r = Array.new(frames, 0.0)

      frames.times do |i|
        xl = finite_clamp(left_samples[i], -8.0, 8.0, 0.0)
        xr = finite_clamp(right_samples[i], -8.0, 8.0, 0.0)

        in_pk_l = xl.abs if xl.abs > in_pk_l
        in_pk_r = xr.abs if xr.abs > in_pk_r
        in_sq_l += xl * xl
        in_sq_r += xr * xr

        yl = xl
        yr = xr

        if p["enabled"]
          5.times do |b|
            c = biquads[b]
            yl, st_l[b][0], st_l[b][1] = ruby_apply_biquad(c, st_l[b][0], st_l[b][1], yl)
            yr, st_r[b][0], st_r[b][1] = ruby_apply_biquad(c, st_r[b][0], st_r[b][1], yr)
          end

          if drive > 0.0001
            pre_l = yl
            pre_r = yr
            yl = ruby_soft_clip(yl, drive)
            yr = ruby_soft_clip(yr, drive)
            sat_xx += (pre_l * pre_l) + (pre_r * pre_r)
            sat_yy += (yl * yl) + (yr * yr)
            sat_xy += (pre_l * yl) + (pre_r * yr)
          end

          mid = 0.5 * (yl + yr)
          side = 0.5 * (yl - yr) * width
          yl = mid + side
          yr = mid - side

          det = [ yl.abs, yr.abs ].max
          coeff = det > comp_env ? att_coeff : rel_coeff
          comp_env = det + coeff * (comp_env - det)
          gr_db = ruby_comp_gain_db(ruby_lin_to_db(comp_env), comp_thresh, comp_ratio, 6.0)
          max_gr_db = gr_db if gr_db < max_gr_db
          comp_lin = (10.0**(gr_db / 20.0)) * makeup_lin
          yl *= comp_lin
          yr *= comp_lin

          lim_det = [ yl.abs, yr.abs ].max
          l_coeff = lim_det > lim_env ? lim_att : lim_rel
          lim_env = lim_det + l_coeff * (lim_env - lim_det)
          if lim_env > lim_ceil_lin && lim_env > 1e-6
            lim_gain = lim_ceil_lin / lim_env
            lim_db = ruby_lin_to_db(lim_gain)
            max_lim_db = lim_db if lim_db < max_lim_db
            yl *= lim_gain
            yr *= lim_gain
          end
          yl = yl.clamp(-lim_ceil_lin, lim_ceil_lin)
          yr = yr.clamp(-lim_ceil_lin, lim_ceil_lin)
        end

        yl *= master_lin
        yr *= master_lin
        out_l[i] = yl.round(6)
        out_r[i] = yr.round(6)

        out_pk_l = yl.abs if yl.abs > out_pk_l
        out_pk_r = yr.abs if yr.abs > out_pk_r
        out_sq_l += yl * yl
        out_sq_r += yr * yr
        corr_dot += yl * yr
        dc_sum += 0.5 * (yl + yr)
      end

      in_mean = (in_sq_l + in_sq_r) / frames.to_f
      out_mean = (out_sq_l + out_sq_r) / frames.to_f
      denom = Math.sqrt(out_sq_l * out_sq_r)
      elapsed_us = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1_000_000.0).round(2)

      thd_pct =
        if sat_xx > 1e-9 && sat_yy > 1e-9
          err2 = [ sat_yy - ((sat_xy * sat_xy) / sat_xx), 0.0 ].max
          (Math.sqrt(err2 / sat_yy) * 100.0).clamp(0.0, 100.0)
        else
          0.0
        end

      {
        backend: :ruby_fallback,
        sample_rate: fs,
        frames: frames,
        out_left: out_l,
        out_right: out_r,
        telemetry: {
          in_peak_l: in_pk_l.round(5),
          in_peak_r: in_pk_r.round(5),
          out_peak_l: out_pk_l.round(5),
          out_peak_r: out_pk_r.round(5),
          in_rms_l: Math.sqrt(in_sq_l / frames).round(5),
          in_rms_r: Math.sqrt(in_sq_r / frames).round(5),
          out_rms_l: Math.sqrt(out_sq_l / frames).round(5),
          out_rms_r: Math.sqrt(out_sq_r / frames).round(5),
          in_lufs: (in_mean > 1e-7 ? (-0.691 + 10.0 * Math.log10(in_mean)).clamp(-70.0, 3.0) : -70.0).round(2),
          out_lufs: (out_mean > 1e-7 ? (-0.691 + 10.0 * Math.log10(out_mean)).clamp(-70.0, 3.0) : -70.0).round(2),
          gain_reduction_db: max_gr_db.round(2),
          limiter_reduction_db: max_lim_db.round(2),
          stereo_correlation: (denom > 1e-9 ? (corr_dot / denom).clamp(-1.0, 1.0) : 1.0).round(4),
          dc_offset: (dc_sum / frames).round(6),
          harmonic_saturation_pct: thd_pct.round(2),
          process_time_us: elapsed_us
        }
      }
    end

    private

      def finite_clamp(raw, min_val, max_val, fallback)
        return fallback if raw.nil?

        n = Float(raw)
        return fallback unless n.finite?

        n.clamp(min_val, max_val)
      rescue ArgumentError, TypeError
        fallback
      end

      def pack_params(p)
        [
          p["enabled"] ? 1 : 0,
          p["muted"] ? 1 : 0,
          p["sample_rate"],
          p["master_volume_db"],
          p["hpf_hz"],
          p["lpf_hz"],
          p["low_shelf_db"],
          p["mid_peak_db"],
          p["mid_peak_hz"],
          p["mid_peak_q"],
          p["high_shelf_db"],
          p["drive"],
          p["stereo_width"],
          p["comp_threshold_db"],
          p["comp_ratio"],
          p["comp_attack_ms"],
          p["comp_release_ms"],
          p["makeup_gain_db"],
          p["limiter_ceiling_db"]
        ].pack("l2f17")
      end

      def unpack_biquads(buf)
        vals = buf.unpack("f25")
        out = {}
        BIQUAD_NAMES.each_with_index do |name, idx|
          base = idx * 5
          out[name] = {
            b0: vals[base].round(6),
            b1: vals[base + 1].round(6),
            b2: vals[base + 2].round(6),
            a1: vals[base + 3].round(6),
            a2: vals[base + 4].round(6)
          }
        end
        out
      end

      def unpack_telemetry(buf)
        vals = buf.unpack("f16")
        out = {}
        TELEMETRY_KEYS.each_with_index do |key, idx|
          val = vals[idx]
          out[key] =
            case key
            when :in_lufs, :out_lufs, :gain_reduction_db, :limiter_reduction_db, :harmonic_saturation_pct, :process_time_us
              val.round(2)
            when :stereo_correlation
              val.round(4)
            else
              val.round(5)
            end
        end
        out
      end

      def unity_biquad
        { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 }
      end

      def ruby_compute_biquads(p)
        return Array.new(5) { unity_biquad } unless p["enabled"]

        fs = p["sample_rate"]
        [
          ruby_make_hpf(fs, p["hpf_hz"], 0.7071067811865476),
          ruby_make_low_shelf(fs, 100.0, p["low_shelf_db"]),
          ruby_make_peaking(fs, p["mid_peak_hz"], p["mid_peak_q"], p["mid_peak_db"]),
          ruby_make_high_shelf(fs, 8_000.0, p["high_shelf_db"]),
          ruby_make_lpf(fs, p["lpf_hz"], 0.7071067811865476)
        ]
      end

      def ruby_make_hpf(fs, f0, q)
        return unity_biquad if f0 <= 20.05

        w0 = 2.0 * Math::PI * f0.clamp(10.0, fs * 0.45) / fs
        cw = Math.cos(w0)
        alpha = Math.sin(w0) / (2.0 * q)
        a0 = 1.0 + alpha
        { b0: ((1.0 + cw) * 0.5) / a0, b1: -(1.0 + cw) / a0, b2: ((1.0 + cw) * 0.5) / a0, a1: (-2.0 * cw) / a0, a2: (1.0 - alpha) / a0 }
      end

      def ruby_make_lpf(fs, f0, q)
        return unity_biquad if f0 >= 19_950.0

        w0 = 2.0 * Math::PI * f0.clamp(100.0, fs * 0.45) / fs
        cw = Math.cos(w0)
        alpha = Math.sin(w0) / (2.0 * q)
        a0 = 1.0 + alpha
        { b0: ((1.0 - cw) * 0.5) / a0, b1: (1.0 - cw) / a0, b2: ((1.0 - cw) * 0.5) / a0, a1: (-2.0 * cw) / a0, a2: (1.0 - alpha) / a0 }
      end

      def ruby_make_low_shelf(fs, f0, gain_db)
        return unity_biquad if gain_db.abs < 0.01

        a = 10.0**(gain_db / 40.0)
        w0 = 2.0 * Math::PI * f0.clamp(20.0, fs * 0.45) / fs
        cw = Math.cos(w0)
        alpha = Math.sin(w0) * 0.7071067811865476
        tsa = 2.0 * Math.sqrt(a) * alpha
        a0 = (a + 1.0) + (a - 1.0) * cw + tsa
        {
          b0: (a * ((a + 1.0) - (a - 1.0) * cw + tsa)) / a0,
          b1: (2.0 * a * ((a - 1.0) - (a + 1.0) * cw)) / a0,
          b2: (a * ((a + 1.0) - (a - 1.0) * cw - tsa)) / a0,
          a1: (-2.0 * ((a - 1.0) + (a + 1.0) * cw)) / a0,
          a2: ((a + 1.0) + (a - 1.0) * cw - tsa) / a0
        }
      end

      def ruby_make_peaking(fs, f0, q, gain_db)
        return unity_biquad if gain_db.abs < 0.01

        a = 10.0**(gain_db / 40.0)
        w0 = 2.0 * Math::PI * f0.clamp(40.0, fs * 0.45) / fs
        cw = Math.cos(w0)
        alpha = Math.sin(w0) / (2.0 * q.clamp(0.4, 6.0))
        a0 = 1.0 + alpha / a
        { b0: (1.0 + alpha * a) / a0, b1: (-2.0 * cw) / a0, b2: (1.0 - alpha * a) / a0, a1: (-2.0 * cw) / a0, a2: (1.0 - alpha / a) / a0 }
      end

      def ruby_make_high_shelf(fs, f0, gain_db)
        return unity_biquad if gain_db.abs < 0.01

        a = 10.0**(gain_db / 40.0)
        w0 = 2.0 * Math::PI * f0.clamp(500.0, fs * 0.45) / fs
        cw = Math.cos(w0)
        alpha = Math.sin(w0) * 0.7071067811865476
        tsa = 2.0 * Math.sqrt(a) * alpha
        a0 = (a + 1.0) - (a - 1.0) * cw + tsa
        {
          b0: (a * ((a + 1.0) + (a - 1.0) * cw + tsa)) / a0,
          b1: (-2.0 * a * ((a - 1.0) + (a + 1.0) * cw)) / a0,
          b2: (a * ((a + 1.0) + (a - 1.0) * cw - tsa)) / a0,
          a1: (2.0 * ((a - 1.0) - (a + 1.0) * cw)) / a0,
          a2: ((a + 1.0) - (a - 1.0) * cw - tsa) / a0
        }
      end

      def ruby_apply_biquad(c, z1, z2, x)
        y = c[:b0] * x + z1
        nz1 = c[:b1] * x - c[:a1] * y + z2
        nz2 = c[:b2] * x - c[:a2] * y
        [ y, nz1, nz2 ]
      end

      def ruby_soft_clip(x, drive)
        return x if drive <= 0.0001

        k = 1.0 + drive * 12.0
        norm = Math.tanh(k)
        norm = 1.0 if norm < 1e-5
        Math.tanh(x * k) / norm
      end

      def ruby_lin_to_db(lin)
        lin <= 1e-6 ? -120.0 : 20.0 * Math.log10(lin)
      end

      def ruby_comp_gain_db(env_db, thresh_db, ratio, knee_db)
        return 0.0 if ratio <= 1.001

        over = env_db - thresh_db
        half_knee = knee_db * 0.5
        if over <= -half_knee
          0.0
        elsif over >= half_knee
          (thresh_db + over / ratio) - env_db
        else
          x = over + half_knee
          ((1.0 / ratio - 1.0) * x * x) / (2.0 * knee_db)
        end
      end

      def ruby_frequency_response(p, bands, num_points)
        fs = p["sample_rate"]
        min_hz = 20.0
        max_hz = [ 20_000.0, fs * 0.45 ].min
        ratio = max_hz / min_hz
        denom = num_points > 1 ? (num_points - 1).to_f : 1.0

        freqs = []
        mags = []
        num_points.times do |i|
          freq = min_hz * (ratio**(i / denom))
          freqs << freq
          unless p["enabled"]
            mags << 0.0
            next
          end
          w = 2.0 * Math::PI * freq / fs
          cw = Math.cos(w)
          sw = Math.sin(w)
          cw2 = Math.cos(2.0 * w)
          sw2 = Math.sin(2.0 * w)

          total_mag2 = 1.0
          bands.each do |b|
            num_re = b[:b0] + b[:b1] * cw + b[:b2] * cw2
            num_im = -b[:b1] * sw - b[:b2] * sw2
            den_re = 1.0 + b[:a1] * cw + b[:a2] * cw2
            den_im = -b[:a1] * sw - b[:a2] * sw2
            den2 = [ den_re * den_re + den_im * den_im, 1e-18 ].max
            total_mag2 *= ((num_re * num_re + num_im * num_im) / den2)
          end
          mags << (10.0 * Math.log10([ total_mag2, 1e-12 ].max)).clamp(-36.0, 24.0)
        end
        [ freqs, mags ]
      end

      def ruby_transfer_curve(p, num_points)
        denom = num_points > 1 ? (num_points - 1).to_f : 1.0
        makeup = 10.0**(p["makeup_gain_db"] / 20.0)
        ceil_lin = 10.0**(p["limiter_ceiling_db"] / 20.0)

        Array.new(num_points) do |i|
          x = (i * 2.0 / denom) - 1.0
          next x unless p["enabled"]

          y = ruby_soft_clip(x, p["drive"])
          if y.abs > 1e-6
            gr_db = ruby_comp_gain_db(ruby_lin_to_db(y.abs), p["comp_threshold_db"], p["comp_ratio"], 6.0)
            y *= (10.0**(gr_db / 20.0)) * makeup
          end
          y.clamp(-ceil_lin, ceil_lin).clamp(-1.0, 1.0)
        end
      end

      def generate_signal_ruby(sig_type, fs, frames)
        left = Array.new(frames, 0.0)
        right = Array.new(frames, 0.0)
        frames.times do |i|
          t = i / fs
          l = 0.44 * Math.sin(2.0 * Math::PI * 80.0 * t) + 0.30 * Math.sin(2.0 * Math::PI * 240.0 * t)
          r = 0.44 * Math.sin(2.0 * Math::PI * 80.0 * t) + 0.30 * Math.sin(2.0 * Math::PI * 360.0 * t + 0.4)
          left[i] = l.clamp(-1.0, 1.0)
          right[i] = r.clamp(-1.0, 1.0)
        end
        { left: left, right: right, sample_rate: fs, signal_type: sig_type }
      end
  end
end
