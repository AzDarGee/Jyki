// ext/master_meter/src/lib.rs
const MAX_SAMPLES: usize = 2048;
const FFT_BARS: usize = 128;

static mut LEFT_BUF: [f32; MAX_SAMPLES] = [0.0; MAX_SAMPLES];
static mut RIGHT_BUF: [f32; MAX_SAMPLES] = [0.0; MAX_SAMPLES];
static mut MONO_SCOPE_BUF: [f32; MAX_SAMPLES] = [0.0; MAX_SAMPLES];
static mut FFT_BARS_BUF: [f32; FFT_BARS] = [0.0; FFT_BARS];
static mut METER_MODE: i32 = 0; // 0 = Time-Domain Waveform, 1 = 128-Band Log FFT Spectrum

extern "C" {
    fn c_meter_reset();
    fn c_meter_process_stereo(left: *const f32, right: *const f32, len: i32, sample_rate: f32, dt_sec: f32);
    fn c_meter_compute_fft(left: *const f32, right: *const f32, len: i32, sample_rate: f32, dt_sec: f32, out_bars: *mut f32);
    fn c_meter_bar_pct_l() -> f32;
    fn c_meter_bar_pct_r() -> f32;
    fn c_meter_get_lufs() -> f32;
    fn c_meter_get_trigger() -> i32;
    fn c_meter_get_peak_l() -> f32;
    fn c_meter_get_peak_r() -> f32;
}

#[no_mangle]
pub extern "C" fn meter_left_ptr() -> *mut f32 { core::ptr::addr_of_mut!(LEFT_BUF).cast::<f32>() }

#[no_mangle]
pub extern "C" fn meter_right_ptr() -> *mut f32 { core::ptr::addr_of_mut!(RIGHT_BUF).cast::<f32>() }

#[no_mangle]
pub extern "C" fn meter_scope_ptr() -> *const f32 { core::ptr::addr_of!(MONO_SCOPE_BUF).cast::<f32>() }

#[no_mangle]
pub extern "C" fn meter_fft_ptr() -> *const f32 { core::ptr::addr_of!(FFT_BARS_BUF).cast::<f32>() }

#[no_mangle]
pub extern "C" fn meter_fft_bins() -> i32 { FFT_BARS as i32 }

#[no_mangle]
pub extern "C" fn meter_set_mode(mode: i32) {
    unsafe { METER_MODE = if mode == 1 { 1 } else { 0 }; }
}

#[no_mangle]
pub extern "C" fn meter_get_mode() -> i32 {
    unsafe { METER_MODE }
}

#[no_mangle]
pub extern "C" fn meter_reset() {
    unsafe { c_meter_reset(); }
}

#[no_mangle]
pub extern "C" fn meter_process(len: i32, sample_rate: f32, dt_sec: f32) -> i32 {
    let n = (len.max(0) as usize).min(MAX_SAMPLES);
    unsafe {
        let left_ptr = core::ptr::addr_of!(LEFT_BUF).cast::<f32>();
        let right_ptr = core::ptr::addr_of!(RIGHT_BUF).cast::<f32>();

        c_meter_process_stereo(left_ptr, right_ptr, n as i32, sample_rate, dt_sec);

        if METER_MODE == 1 {
            c_meter_compute_fft(
                left_ptr,
                right_ptr,
                n as i32,
                sample_rate,
                dt_sec,
                core::ptr::addr_of_mut!(FFT_BARS_BUF).cast::<f32>(),
            );
            return FFT_BARS as i32;
        }

        let trig = (c_meter_get_trigger().max(0) as usize).min(n.saturating_sub(1));
        let out_len = n.saturating_sub(trig);
        let scope_ptr = core::ptr::addr_of_mut!(MONO_SCOPE_BUF).cast::<f32>();
        for i in 0..out_len {
            let src_idx = trig + i;
            *scope_ptr.add(i) = 0.5 * (*left_ptr.add(src_idx) + *right_ptr.add(src_idx));
        }
        out_len as i32
    }
}

#[no_mangle]
pub extern "C" fn meter_bar_pct_l() -> f32 { unsafe { c_meter_bar_pct_l() } }

#[no_mangle]
pub extern "C" fn meter_bar_pct_r() -> f32 { unsafe { c_meter_bar_pct_r() } }

#[no_mangle]
pub extern "C" fn meter_lufs() -> f32 { unsafe { c_meter_get_lufs() } }

#[no_mangle]
pub extern "C" fn meter_peak_l() -> f32 { unsafe { c_meter_get_peak_l() } }

#[no_mangle]
pub extern "C" fn meter_peak_r() -> f32 { unsafe { c_meter_get_peak_r() } }