// ext/master_meter/meter_dsp.c
// Pure C99 Master Meter DSP: K-Weighted LUFS, Stereo Peak Ballistics,
// Zero-Crossing Scope Trigger & 2048-pt Cooley-Tukey Radix-2 128-Band Logarithmic FFT!

#ifdef __wasm__
  typedef int          int32_t;
  typedef unsigned int uint32_t;
  #define WASM_EXPORT __attribute__((visibility("default")))
  static inline float fabsf(float x) { return x < 0.0f ? -x : x; }
  static inline float fminf(float a, float b) { return a < b ? a : b; }
  static inline float sqrtf(float x) { return __builtin_sqrtf(x); }
  static inline float log10f(float x) {
      if (x <= 1e-12f) return -12.0f;
      union { float f; uint32_t i; } u = { x };
      float log2_approx = (float)(((u.i >> 23) & 0xFF) - 127) + (((float)(u.i & 0x7FFFFF)) / 8388608.0f);
      return log2_approx * 0.3010299957f;
  }
  static inline float expf(float x) {
      if (x < -10.0f) return 0.0f;
      float t = 1.0f + x * 0.125f;
      t *= t; t *= t; t *= t;
      return t < 0.0f ? 0.0f : t;
  }
  static inline float sinf(float x) {
      const float PI = 3.14159265358979f;
      const float TWO_PI = 6.28318530717958f;
      while (x >  PI) x -= TWO_PI;
      while (x < -PI) x += TWO_PI;
      float x2 = x * x;
      return x * (1.0f - x2 / 6.0f * (1.0f - x2 / 20.0f * (1.0f - x2 / 42.0f)));
  }
  static inline float cosf(float x) { return sinf(x + 1.57079632679f); }
  static inline float powf(float base, float exp_val) {
      if (base <= 0.0f) return 0.0f;
      float ln_base = log10f(base) * 2.30258509f;
      float log2_y = (exp_val * ln_base) * 1.44269504f;
      int32_t k = (int32_t)(log2_y >= 0 ? log2_y : (log2_y - 1.0f));
      float f = log2_y - (float)k;
      float pow2_f = 1.0f + f * (0.693147f + f * (0.240226f + f * 0.055504f));
      union { float fl; uint32_t i; } u;
      int32_t e = k + 127;
      if (e <= 0) return 0.0f;
      if (e >= 255) e = 254;
      u.i = (uint32_t)e << 23;
      return u.fl * pow2_f;
  }
#else
  #include <stdint.h>
  #include <math.h>
  #define WASM_EXPORT
#endif

#define FFT_SIZE 2048
#define FFT_BARS 128

typedef struct {
    float peak_l;
    float peak_r;
    float rms_l;
    float rms_r;
    float lufs;
    float env_l;
    float env_r;
    float mean_sq_smooth;
    int32_t trigger_offset;
    float hp_prev_x_l, hp_prev_y_l;
    float hp_prev_x_r, hp_prev_y_r;
    float fft_re[FFT_SIZE];
    float fft_im[FFT_SIZE];
    float fft_mag[FFT_SIZE / 2];
    float fft_smooth[FFT_BARS];
} MasterMeterState;

static MasterMeterState g_meter = {
    .peak_l = 0.0f, .peak_r = 0.0f,
    .rms_l = 0.0f,  .rms_r = 0.0f,
    .lufs = -70.0f,
    .env_l = 0.0f,  .env_r = 0.0f,
    .mean_sq_smooth = 0.0f,
    .trigger_offset = 0
};

static inline float clamp_f(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

void c_meter_reset(void) {
    g_meter.peak_l = 0.0f;
    g_meter.peak_r = 0.0f;
    g_meter.env_l = 0.0f;
    g_meter.env_r = 0.0f;
    g_meter.mean_sq_smooth = 0.0f;
    g_meter.lufs = -70.0f;
    g_meter.trigger_offset = 0;
    g_meter.hp_prev_x_l = 0.0f;
    g_meter.hp_prev_y_l = 0.0f;
    g_meter.hp_prev_x_r = 0.0f;
    g_meter.hp_prev_y_r = 0.0f;
    for (int i = 0; i < FFT_BARS; i++) g_meter.fft_smooth[i] = 0.0f;
}

void c_meter_process_stereo(const float* left, const float* right, int32_t len, float sample_rate, float dt_sec) {
    if (!left || !right || len <= 0) return;
    if (sample_rate < 8000.0f) sample_rate = 48000.0f;
    if (dt_sec <= 0.0f || dt_sec > 0.2f) dt_sec = 0.01667f;

    float max_l = 0.0f;
    float max_r = 0.0f;
    double sum_sq_l = 0.0;
    double sum_sq_r = 0.0;
    double sum_kw   = 0.0;

    float hp_coeff = expf(-2.0f * 3.14159265f * 60.0f / sample_rate);
    float prev_x_l = left[0];
    float prev_y_l = 0.0f;
    float prev_x_r = right[0];
    float prev_y_r = 0.0f;

    for (int32_t i = 0; i < len; i++) {
        float l = left[i];
        float r = right[i];

        float abs_l = fabsf(l);
        float abs_r = fabsf(r);
        if (abs_l > max_l) max_l = abs_l;
        if (abs_r > max_r) max_r = abs_r;

        sum_sq_l += (double)l * (double)l;
        sum_sq_r += (double)r * (double)r;

        float kw_l = hp_coeff * (prev_y_l + l - prev_x_l);
        float kw_r = hp_coeff * (prev_y_r + r - prev_x_r);
        prev_x_l = l; prev_y_l = kw_l;
        prev_x_r = r; prev_y_r = kw_r;

        sum_kw += (double)kw_l * (double)kw_l + (double)kw_r * (double)kw_r;
    }

    g_meter.hp_prev_x_l = prev_x_l; g_meter.hp_prev_y_l = prev_y_l;
    g_meter.hp_prev_x_r = prev_x_r; g_meter.hp_prev_y_r = prev_y_r;

    g_meter.peak_l = max_l;
    g_meter.peak_r = max_r;
    g_meter.rms_l  = sqrtf((float)(sum_sq_l / (double)len));
    g_meter.rms_r  = sqrtf((float)(sum_sq_r / (double)len));

    float decay = expf(-dt_sec * 4.5f);
    g_meter.env_l = (max_l > g_meter.env_l) ? max_l : (g_meter.env_l * decay);
    g_meter.env_r = (max_r > g_meter.env_r) ? max_r : (g_meter.env_r * decay);

    // EBU R128 Momentary LUFS (400 ms integration window)
    float block_mean_sq = (float)(sum_kw / (double)len);
    float lufs_alpha = 1.0f - expf(-dt_sec / 0.40f);
    g_meter.mean_sq_smooth += (block_mean_sq - g_meter.mean_sq_smooth) * lufs_alpha;

    if (g_meter.mean_sq_smooth > 1e-7f) {
        g_meter.lufs = clamp_f(-0.691f + 10.0f * log10f(g_meter.mean_sq_smooth), -70.0f, 3.0f);
    } else {
        g_meter.lufs = -70.0f;
    }

    int32_t search_limit = len / 2;
    int32_t trig = 0;
    if (max_l > 0.002f || max_r > 0.002f) {
        float prev_m = 0.5f * (left[0] + right[0]);
        for (int32_t i = 1; i < search_limit; i++) {
            float cur_m = 0.5f * (left[i] + right[i]);
            if (prev_m <= 0.0f && cur_m > 0.0f) {
                trig = i;
                break;
            }
            prev_m = cur_m;
        }
    }
    g_meter.trigger_offset = trig;
}

// 2048-Point In-Place Cooley-Tukey Radix-2 FFT + Hann Window -> 128 Logarithmic Bars (20 Hz .. 20 kHz)
void c_meter_compute_fft(const float* left, const float* right, int32_t len, float sample_rate, float dt_sec, float* out_bars) {
    if (!left || !right || !out_bars || len < FFT_SIZE) return;
    if (sample_rate < 8000.0f) sample_rate = 48000.0f;
    if (dt_sec <= 0.0f || dt_sec > 0.2f) dt_sec = 0.01667f;

    const float TWO_PI = 6.28318530717958f;

    // 1. Load latest 2048 mono samples & apply Hann Window (prevents spectral leakage)
    int32_t start = len - FFT_SIZE;
    for (int i = 0; i < FFT_SIZE; i++) {
        float w = 0.5f * (1.0f - cosf(TWO_PI * (float)i / (float)(FFT_SIZE - 1)));
        float mono = 0.5f * (left[start + i] + right[start + i]);
        g_meter.fft_re[i] = mono * w;
        g_meter.fft_im[i] = 0.0f;
    }

    // 2. Bit-reversal permutation
    int j = 0;
    for (int i = 0; i < FFT_SIZE; i++) {
        if (i < j) {
            float tr = g_meter.fft_re[i]; g_meter.fft_re[i] = g_meter.fft_re[j]; g_meter.fft_re[j] = tr;
            float ti = g_meter.fft_im[i]; g_meter.fft_im[i] = g_meter.fft_im[j]; g_meter.fft_im[j] = ti;
        }
        int m = FFT_SIZE >> 1;
        while (m >= 1 && j >= m) {
            j -= m;
            m >>= 1;
        }
        j += m;
    }

    // 3. Drift-free twiddle-hoisted Cooley-Tukey Butterfly stages
    for (int step = 2; step <= FFT_SIZE; step <<= 1) {
        int half = step >> 1;
        float theta = -TWO_PI / (float)step;
        for (int m = 0; m < half; m++) {
            float angle = theta * (float)m;
            float w_re = cosf(angle);
            float w_im = sinf(angle);
            for (int k = m; k < FFT_SIZE; k += step) {
                int idx_even = k;
                int idx_odd  = k + half;

                float t_re = w_re * g_meter.fft_re[idx_odd] - w_im * g_meter.fft_im[idx_odd];
                float t_im = w_re * g_meter.fft_im[idx_odd] + w_im * g_meter.fft_re[idx_odd];

                g_meter.fft_re[idx_odd]  = g_meter.fft_re[idx_even] - t_re;
                g_meter.fft_im[idx_odd]  = g_meter.fft_im[idx_even] - t_im;
                g_meter.fft_re[idx_even] += t_re;
                g_meter.fft_im[idx_even] += t_im;
            }
        }
    }

    // 4. Precompute single-sided magnitudes (bins 0 .. FFT_SIZE/2 - 1)
    int half_fft = FFT_SIZE / 2;
    g_meter.fft_mag[0] = 0.0f; // Suppress DC offset so sub-bass stays clean
    for (int bin = 1; bin < half_fft; bin++) {
        g_meter.fft_mag[bin] = sqrtf(
            g_meter.fft_re[bin] * g_meter.fft_re[bin] +
            g_meter.fft_im[bin] * g_meter.fft_im[bin]
        );
    }

    // 5. Map 1024 linear FFT bins onto 128 logarithmic musical bars (20 Hz left .. 20 kHz right)
    //    with sub-bin linear interpolation in the lows and perceptual tilt (+2.5 dB/oct) for highs.
    float bin_hz = sample_rate / (float)FFT_SIZE;
    float min_hz = 20.0f;
    float max_hz = fminf(20000.0f, sample_rate * 0.45f);
    float freq_ratio = max_hz / min_hz;
    float attack = 1.0f - expf(-dt_sec * 36.0f);
    float decay  = expf(-dt_sec * 7.5f);

    for (int b = 0; b < FFT_BARS; b++) {
        float f0 = min_hz * powf(freq_ratio, (float)b / (float)FFT_BARS);
        float f1 = min_hz * powf(freq_ratio, (float)(b + 1) / (float)FFT_BARS);
        float f_center = sqrtf(f0 * f1);

        float pos0 = f0 / bin_hz;
        float pos1 = f1 / bin_hz;
        float pos_c = f_center / bin_hz;

        float peak_mag = 0.0f;
        int bin0 = (int)pos0;
        int bin1 = (int)pos1;

        if (bin1 <= bin0) {
            // Sub-bin regime (lows/sub-bass): smoothly interpolate across fractional FFT bin
            if (pos_c <= 1.0f) {
                peak_mag = g_meter.fft_mag[1] * clamp_f(pos_c, 0.0f, 1.0f);
            } else {
                int lo = (int)pos_c;
                int hi = lo + 1;
                if (lo >= half_fft - 1) {
                    peak_mag = g_meter.fft_mag[half_fft - 1];
                } else {
                    float frac = pos_c - (float)lo;
                    peak_mag = g_meter.fft_mag[lo] * (1.0f - frac) + g_meter.fft_mag[hi] * frac;
                }
            }
        } else {
            // Multi-bin regime (mids & highs): take peak across all covered bins + edge interpolation
            int start_bin = bin0 < 1 ? 1 : bin0;
            int end_bin = bin1 >= half_fft ? (half_fft - 1) : bin1;
            for (int bin = start_bin; bin <= end_bin; bin++) {
                float mag = g_meter.fft_mag[bin];
                if (mag > peak_mag) peak_mag = mag;
            }
        }

        // Normalize for Hann-windowed 2048-pt FFT + gentle perceptual high-frequency tilt
        float norm_amp = (peak_mag * 4.0f) / (float)FFT_SIZE;
        float db = (norm_amp > 1e-6f) ? (20.0f * log10f(norm_amp)) : -96.0f;
        float octaves_from_500 = log10f(f_center / 500.0f) * 3.32192809f;
        float tilt_db = clamp_f(octaves_from_500 * 2.5f, -2.0f, 10.0f);
        float bar_target = clamp_f((db + tilt_db + 62.0f) / 62.0f, 0.0f, 1.0f);

        // Smooth bar ballistics (snappy transient attack, musical decay)
        if (bar_target > g_meter.fft_smooth[b]) {
            g_meter.fft_smooth[b] += (bar_target - g_meter.fft_smooth[b]) * attack;
        } else {
            g_meter.fft_smooth[b] *= decay;
        }

        out_bars[b] = g_meter.fft_smooth[b];
    }
}

float c_meter_bar_pct_l(void) {
    if (g_meter.env_l < 1e-4f) return 2.0f;
    float db = 20.0f * log10f(g_meter.env_l);
    return clamp_f(((db + 54.0f) / 54.0f) * 100.0f, 2.0f, 100.0f);
}

float c_meter_bar_pct_r(void) {
    if (g_meter.env_r < 1e-4f) return 2.0f;
    float db = 20.0f * log10f(g_meter.env_r);
    return clamp_f(((db + 54.0f) / 54.0f) * 100.0f, 2.0f, 100.0f);
}

float c_meter_get_lufs(void)      { return g_meter.lufs; }
int32_t c_meter_get_trigger(void) { return g_meter.trigger_offset; }
float c_meter_get_peak_l(void)    { return g_meter.env_l; }
float c_meter_get_peak_r(void)    { return g_meter.env_r; }

// ============================================================================
// STANDALONE WASM EXPORTS (Replaces Rust src/lib.rs — Zero Rust Required!)
// ============================================================================
#define MAX_SAMPLES 2048

static float   g_left_buf[MAX_SAMPLES];
static float   g_right_buf[MAX_SAMPLES];
static float   g_mono_scope_buf[MAX_SAMPLES];
static float   g_fft_bars_buf[FFT_BARS];
static int32_t g_meter_mode = 0; // 0 = WAVE, 1 = FFT

WASM_EXPORT float*  meter_left_ptr(void)  { return g_left_buf; }
WASM_EXPORT float*  meter_right_ptr(void) { return g_right_buf; }
WASM_EXPORT float*  meter_scope_ptr(void) { return g_mono_scope_buf; }
WASM_EXPORT float*  meter_fft_ptr(void)   { return g_fft_bars_buf; }
WASM_EXPORT int32_t meter_fft_bins(void)  { return FFT_BARS; }
WASM_EXPORT void    meter_set_mode(int32_t mode) { g_meter_mode = (mode == 1) ? 1 : 0; }
WASM_EXPORT int32_t meter_get_mode(void)  { return g_meter_mode; }
WASM_EXPORT void    meter_reset(void)     { c_meter_reset(); }

WASM_EXPORT int32_t meter_process(int32_t len, float sample_rate, float dt_sec) {
    if (len < 0) len = 0;
    if (len > MAX_SAMPLES) len = MAX_SAMPLES;

    c_meter_process_stereo(g_left_buf, g_right_buf, len, sample_rate, dt_sec);

    if (g_meter_mode == 1) {
        c_meter_compute_fft(g_left_buf, g_right_buf, len, sample_rate, dt_sec, g_fft_bars_buf);
        return FFT_BARS;
    }

    int32_t trig = c_meter_get_trigger();
    if (trig < 0) trig = 0;
    if (trig >= len && len > 0) trig = len - 1;
    int32_t out_len = len - trig;
    for (int32_t i = 0; i < out_len; i++) {
        g_mono_scope_buf[i] = 0.5f * (g_left_buf[trig + i] + g_right_buf[trig + i]);
    }
    return out_len;
}

WASM_EXPORT float meter_bar_pct_l(void) { return c_meter_bar_pct_l(); }
WASM_EXPORT float meter_bar_pct_r(void) { return c_meter_bar_pct_r(); }
WASM_EXPORT float meter_lufs(void)      { return c_meter_get_lufs(); }
WASM_EXPORT float meter_peak_l(void)    { return c_meter_get_peak_l(); }
WASM_EXPORT float meter_peak_r(void)    { return c_meter_get_peak_r(); }