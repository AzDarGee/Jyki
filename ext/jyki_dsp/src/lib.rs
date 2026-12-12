// ext/jyki_dsp/src/lib.rs
// Safe Rust FFI Orchestration Layer over the Pure C23 Stereo Mastering DSP Kernel
// Exposed via C-ABI for Ruby `Fiddle` (`app/lib/jyki_dsp_engine.rb`)

use std::slice;
use std::time::Instant;

pub const JYKI_DSP_ABI_VERSION: u32 = 1;
pub const MAX_DSP_FRAMES: usize = 4096;
pub const MAX_CURVE_POINTS: usize = 512;

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct JykiDspParams {
    pub enabled: i32,
    pub muted: i32,
    pub sample_rate: f32,
    pub master_volume_db: f32,
    pub hpf_hz: f32,
    pub lpf_hz: f32,
    pub low_shelf_db: f32,
    pub mid_peak_db: f32,
    pub mid_peak_hz: f32,
    pub mid_peak_q: f32,
    pub high_shelf_db: f32,
    pub drive: f32,
    pub stereo_width: f32,
    pub comp_threshold_db: f32,
    pub comp_ratio: f32,
    pub comp_attack_ms: f32,
    pub comp_release_ms: f32,
    pub makeup_gain_db: f32,
    pub limiter_ceiling_db: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct JykiBiquadCoeffs {
    pub b0: f32,
    pub b1: f32,
    pub b2: f32,
    pub a1: f32,
    pub a2: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct JykiDspTelemetry {
    pub in_peak_l: f32,
    pub in_peak_r: f32,
    pub out_peak_l: f32,
    pub out_peak_r: f32,
    pub in_rms_l: f32,
    pub in_rms_r: f32,
    pub out_rms_l: f32,
    pub out_rms_r: f32,
    pub in_lufs: f32,
    pub out_lufs: f32,
    pub gain_reduction_db: f32,
    pub limiter_reduction_db: f32,
    pub stereo_correlation: f32,
    pub dc_offset: f32,
    pub harmonic_saturation_pct: f32,
    pub process_time_us: f32,
}

extern "C" {
    fn jyki_c_std_version() -> i64;
    fn jyki_c_compute_biquads(params: *const JykiDspParams, out_5: *mut JykiBiquadCoeffs);
    fn jyki_c_frequency_response(
        params: *const JykiDspParams,
        out_freqs: *mut f32,
        out_mag_db: *mut f32,
        num_points: i32,
    );
    fn jyki_c_transfer_curve(params: *const JykiDspParams, out_curve: *mut f32, num_points: i32);
    fn jyki_c_generate_test_signal(
        signal_type: i32,
        sample_rate: f32,
        out_l: *mut f32,
        out_r: *mut f32,
        frames: i32,
    );
    fn jyki_c_process_stereo_block(
        params: *const JykiDspParams,
        in_l: *const f32,
        in_r: *const f32,
        out_l: *mut f32,
        out_r: *mut f32,
        frames: i32,
        out_tel: *mut JykiDspTelemetry,
    ) -> i32;
}

fn sanitize_f32(val: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if !val.is_finite() {
        return fallback;
    }
    val.clamp(min, max)
}

pub fn sanitize_params(raw: JykiDspParams) -> JykiDspParams {
    JykiDspParams {
        enabled: if raw.enabled != 0 { 1 } else { 0 },
        muted: if raw.muted != 0 { 1 } else { 0 },
        sample_rate: sanitize_f32(raw.sample_rate, 22_050.0, 384_000.0, 48_000.0),
        master_volume_db: sanitize_f32(raw.master_volume_db, -24.0, 6.0, 0.0),
        hpf_hz: sanitize_f32(raw.hpf_hz, 20.0, 400.0, 20.0),
        lpf_hz: sanitize_f32(raw.lpf_hz, 1_000.0, 20_000.0, 20_000.0),
        low_shelf_db: sanitize_f32(raw.low_shelf_db, -12.0, 12.0, 0.0),
        mid_peak_db: sanitize_f32(raw.mid_peak_db, -12.0, 12.0, 0.0),
        mid_peak_hz: sanitize_f32(raw.mid_peak_hz, 250.0, 6_000.0, 1_200.0),
        mid_peak_q: sanitize_f32(raw.mid_peak_q, 0.4, 6.0, 1.0),
        high_shelf_db: sanitize_f32(raw.high_shelf_db, -12.0, 12.0, 0.0),
        drive: sanitize_f32(raw.drive, 0.0, 1.0, 0.0),
        stereo_width: sanitize_f32(raw.stereo_width, 0.0, 2.0, 1.0),
        comp_threshold_db: sanitize_f32(raw.comp_threshold_db, -40.0, 0.0, -12.0),
        comp_ratio: sanitize_f32(raw.comp_ratio, 1.0, 20.0, 3.0),
        comp_attack_ms: sanitize_f32(raw.comp_attack_ms, 0.5, 100.0, 5.0),
        comp_release_ms: sanitize_f32(raw.comp_release_ms, 20.0, 1_000.0, 120.0),
        makeup_gain_db: sanitize_f32(raw.makeup_gain_db, -6.0, 12.0, 0.0),
        limiter_ceiling_db: sanitize_f32(raw.limiter_ceiling_db, -6.0, 0.0, -0.3),
    }
}

#[no_mangle]
pub extern "C" fn jyki_dsp_abi_version() -> u32 {
    JYKI_DSP_ABI_VERSION
}

#[no_mangle]
pub extern "C" fn jyki_dsp_c_std_version() -> i64 {
    unsafe { jyki_c_std_version() }
}

#[no_mangle]
pub unsafe extern "C" fn jyki_dsp_evaluate(
    params_ptr: *const JykiDspParams,
    freqs_out: *mut f32,
    mag_db_out: *mut f32,
    freq_points: i32,
    transfer_out: *mut f32,
    transfer_points: i32,
    biquads_out: *mut JykiBiquadCoeffs,
    signal_type: i32,
    preview_frames: i32,
    wave_in_out: *mut f32,
    wave_out_out: *mut f32,
    telemetry_out: *mut JykiDspTelemetry,
) -> i32 {
    if params_ptr.is_null()
        || freqs_out.is_null()
        || mag_db_out.is_null()
        || transfer_out.is_null()
        || biquads_out.is_null()
        || wave_in_out.is_null()
        || wave_out_out.is_null()
        || telemetry_out.is_null()
    {
        return -1;
    }

    let n_freq = freq_points.clamp(8, MAX_CURVE_POINTS as i32);
    let n_xfer = transfer_points.clamp(16, MAX_CURVE_POINTS as i32);
    let n_frames = preview_frames.clamp(64, MAX_DSP_FRAMES as i32) as usize;

    let clean = sanitize_params(unsafe { *params_ptr });
    let t0 = Instant::now();

    let mut in_l = vec![0.0_f32; n_frames];
    let mut in_r = vec![0.0_f32; n_frames];
    let mut out_l = vec![0.0_f32; n_frames];
    let mut out_r = vec![0.0_f32; n_frames];
    let mut tel = JykiDspTelemetry::default();

    unsafe {
        jyki_c_compute_biquads(&clean, biquads_out);
        jyki_c_frequency_response(&clean, freqs_out, mag_db_out, n_freq);
        jyki_c_transfer_curve(&clean, transfer_out, n_xfer);
        jyki_c_generate_test_signal(
            signal_type.clamp(0, 3),
            clean.sample_rate,
            in_l.as_mut_ptr(),
            in_r.as_mut_ptr(),
            n_frames as i32,
        );

        let rc = jyki_c_process_stereo_block(
            &clean,
            in_l.as_ptr(),
            in_r.as_ptr(),
            out_l.as_mut_ptr(),
            out_r.as_mut_ptr(),
            n_frames as i32,
            &mut tel,
        );
        if rc != 0 {
            return rc;
        }
    }

    let wave_in = unsafe { slice::from_raw_parts_mut(wave_in_out, n_frames) };
    let wave_out = unsafe { slice::from_raw_parts_mut(wave_out_out, n_frames) };
    for i in 0..n_frames {
        wave_in[i] = 0.5 * (in_l[i] + in_r[i]);
        wave_out[i] = 0.5 * (out_l[i] + out_r[i]);
    }

    tel.process_time_us = (t0.elapsed().as_secs_f64() * 1_000_000.0) as f32;
    unsafe {
        *telemetry_out = tel;
    }

    0
}

#[no_mangle]
pub unsafe extern "C" fn jyki_dsp_process_stereo(
    params_ptr: *const JykiDspParams,
    in_l_ptr: *const f32,
    in_r_ptr: *const f32,
    out_l_ptr: *mut f32,
    out_r_ptr: *mut f32,
    frames: i32,
    telemetry_out: *mut JykiDspTelemetry,
) -> i32 {
    if params_ptr.is_null()
        || in_l_ptr.is_null()
        || in_r_ptr.is_null()
        || out_l_ptr.is_null()
        || out_r_ptr.is_null()
        || telemetry_out.is_null()
        || frames <= 0
        || (frames as usize) > MAX_DSP_FRAMES
    {
        return -1;
    }

    let n = frames as usize;
    let clean = sanitize_params(unsafe { *params_ptr });

    // Scrub any NaN / Inf samples from incoming untrusted buffers before handing to C DSP
    let raw_l = unsafe { slice::from_raw_parts(in_l_ptr, n) };
    let raw_r = unsafe { slice::from_raw_parts(in_r_ptr, n) };
    let safe_l: Vec<f32> = raw_l
        .iter()
        .map(|&v| if v.is_finite() { v.clamp(-8.0, 8.0) } else { 0.0 })
        .collect();
    let safe_r: Vec<f32> = raw_r
        .iter()
        .map(|&v| if v.is_finite() { v.clamp(-8.0, 8.0) } else { 0.0 })
        .collect();

    let t0 = Instant::now();
    let mut tel = JykiDspTelemetry::default();
    let rc = unsafe {
        jyki_c_process_stereo_block(
            &clean,
            safe_l.as_ptr(),
            safe_r.as_ptr(),
            out_l_ptr,
            out_r_ptr,
            frames,
            &mut tel,
        )
    };
    if rc != 0 {
        return rc;
    }

    tel.process_time_us = (t0.elapsed().as_secs_f64() * 1_000_000.0) as f32;
    unsafe {
        *telemetry_out = tel;
    }
    0
}

#[no_mangle]
pub unsafe extern "C" fn jyki_dsp_generate_signal(
    signal_type: i32,
    sample_rate: f32,
    out_l_ptr: *mut f32,
    out_r_ptr: *mut f32,
    frames: i32,
) -> i32 {
    if out_l_ptr.is_null() || out_r_ptr.is_null() || frames <= 0 || (frames as usize) > MAX_DSP_FRAMES {
        return -1;
    }
    let fs = sanitize_f32(sample_rate, 22_050.0, 384_000.0, 48_000.0);
    unsafe {
        jyki_c_generate_test_signal(signal_type.clamp(0, 3), fs, out_l_ptr, out_r_ptr, frames);
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_params() -> JykiDspParams {
        JykiDspParams {
            enabled: 1,
            muted: 0,
            sample_rate: 48_000.0,
            master_volume_db: 0.0,
            hpf_hz: 20.0,
            lpf_hz: 20_000.0,
            low_shelf_db: 0.0,
            mid_peak_db: 0.0,
            mid_peak_hz: 1_200.0,
            mid_peak_q: 1.0,
            high_shelf_db: 0.0,
            drive: 0.0,
            stereo_width: 1.0,
            comp_threshold_db: -12.0,
            comp_ratio: 3.0,
            comp_attack_ms: 5.0,
            comp_release_ms: 120.0,
            makeup_gain_db: 0.0,
            limiter_ceiling_db: -0.3,
        }
    }

    #[test]
    fn evaluate_produces_accurate_eq_curve_and_telemetry() {
        let mut p = default_params();
        p.hpf_hz = 250.0;
        p.mid_peak_hz = 1_000.0;
        p.mid_peak_db = 6.0;
        p.lpf_hz = 6_000.0;
        p.drive = 0.45;

        let mut freqs = [0.0_f32; 64];
        let mut mags = [0.0_f32; 64];
        let mut xfer = [0.0_f32; 128];
        let mut biquads = [JykiBiquadCoeffs::default(); 5];
        let mut wave_in = [0.0_f32; 256];
        let mut wave_out = [0.0_f32; 256];
        let mut tel = JykiDspTelemetry::default();

        let rc = unsafe {
            jyki_dsp_evaluate(
                &p,
                freqs.as_mut_ptr(),
                mags.as_mut_ptr(),
                64,
                xfer.as_mut_ptr(),
                128,
                biquads.as_mut_ptr(),
                0,
                256,
                wave_in.as_mut_ptr(),
                wave_out.as_mut_ptr(),
                &mut tel,
            )
        };

        assert_eq!(rc, 0);
        assert!(mags[0] < -18.0, "20 Hz should be heavily attenuated by 250 Hz HPF, got {}", mags[0]);
        assert!(mags[63] < -12.0, "20 kHz should be attenuated by 6 kHz LPF, got {}", mags[63]);

        // Closest bin to 1kHz should show boost
        let mid_idx = freqs
            .iter()
            .enumerate()
            .min_by(|a, b| (a.1 - 1000.0).abs().partial_cmp(&(b.1 - 1000.0).abs()).unwrap())
            .unwrap()
            .0;
        assert!(mags[mid_idx] > 3.5, "1 kHz should be boosted by +6dB mid peak, got {}", mags[mid_idx]);
        assert!(tel.harmonic_saturation_pct > 1.0, "Drive=0.45 should produce measurable saturation");
        assert!(tel.process_time_us >= 0.0);
    }

    #[test]
    fn stereo_width_zero_folds_signal_to_pure_mono() {
        let mut p = default_params();
        p.stereo_width = 0.0;
        p.comp_ratio = 1.0;

        let n = 256;
        let in_l: Vec<f32> = (0..n).map(|i| (i as f32 * 0.08).sin() * 0.5).collect();
        let in_r: Vec<f32> = (0..n).map(|i| (i as f32 * 0.19).cos() * 0.5).collect();
        let mut out_l = vec![0.0_f32; n];
        let mut out_r = vec![0.0_f32; n];
        let mut tel = JykiDspTelemetry::default();

        let rc = unsafe {
            jyki_dsp_process_stereo(
                &p,
                in_l.as_ptr(),
                in_r.as_ptr(),
                out_l.as_mut_ptr(),
                out_r.as_mut_ptr(),
                n as i32,
                &mut tel,
            )
        };
        assert_eq!(rc, 0);
        for i in 0..n {
            assert!((out_l[i] - out_r[i]).abs() < 1e-5, "Mono folddown mismatch at {}", i);
        }
        assert!((tel.stereo_correlation - 1.0).abs() < 1e-3);
    }

    #[test]
    fn brickwall_limiter_and_compressor_tame_hot_signal() {
        let mut p = default_params();
        p.comp_threshold_db = -24.0;
        p.comp_ratio = 8.0;
        p.makeup_gain_db = 9.0;
        p.limiter_ceiling_db = -3.0;

        let n = 512;
        let in_l: Vec<f32> = (0..n).map(|i| (i as f32 * 0.05).sin() * 0.95).collect();
        let in_r = in_l.clone();
        let mut out_l = vec![0.0_f32; n];
        let mut out_r = vec![0.0_f32; n];
        let mut tel = JykiDspTelemetry::default();

        let rc = unsafe {
            jyki_dsp_process_stereo(
                &p,
                in_l.as_ptr(),
                in_r.as_ptr(),
                out_l.as_mut_ptr(),
                out_r.as_mut_ptr(),
                n as i32,
                &mut tel,
            )
        };
        assert_eq!(rc, 0);
        let expected_ceil = 10.0_f32.powf(-3.0 / 20.0);
        assert!(tel.out_peak_l <= expected_ceil + 1e-4, "Limiter exceeded ceiling: {}", tel.out_peak_l);
        assert!(tel.gain_reduction_db < -1.0, "Expected compressor gain reduction, got {}", tel.gain_reduction_db);
    }

    #[test]
    fn sanitize_scrubs_nans_and_infinities() {
        let mut p = default_params();
        p.hpf_hz = f32::NAN;
        p.drive = f32::INFINITY;
        p.comp_ratio = -10.0;

        let in_l = [f32::NAN, f32::INFINITY, -f32::INFINITY, 0.25];
        let in_r = [0.25, f32::NAN, 0.1, -0.1];
        let mut out_l = [0.0_f32; 4];
        let mut out_r = [0.0_f32; 4];
        let mut tel = JykiDspTelemetry::default();

        let rc = unsafe {
            jyki_dsp_process_stereo(
                &p,
                in_l.as_ptr(),
                in_r.as_ptr(),
                out_l.as_mut_ptr(),
                out_r.as_mut_ptr(),
                4,
                &mut tel,
            )
        };
        assert_eq!(rc, 0);
        assert!(out_l.iter().all(|v| v.is_finite()));
        assert!(out_r.iter().all(|v| v.is_finite()));
    }
}
