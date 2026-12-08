// ext/master_meter/meter_dsp.c
// Pure C99 Master Meter DSP: K-Weighted LUFS, Stereo Peak Ballistics,
// Zero-Crossing Scope Trigger & 512-pt Cooley-Tukey Radix-2 Logarithmic FFT!

#include <stdint.h>

#ifdef __wasm__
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
  // Fast freestanding Taylor-series sinf/cosf (range-reduced to [-PI, PI]) for WASM FFT
  static inline float sinf(float x) {
      const float PI = 3.14159265358979f;
      const float TWO_PI = 6.28318530717958f;
      while (x >  PI) x -= TWO_PI;
      while (x < -PI) x += TWO_PI;
      float x2 = x * x;
      return x * (1.0f - x2 / 6.0f * (1.0f - x2 / 20.0f * (1.0f - x2 / 42.0f)));
  }
  static inline float cosf(float x) {
      return sinf(x + 1.57079632679f);
  }
  static inline float powf(float base, float exp_val) {
      // Exact base-2 / natural-log identity for log-frequency bin mapping
      if (base <= 0.0f) return 0.0f;
      float ln_base = log10f(base) * 2.30258509f;
      float y = exp_val * ln_base;
      // exp(y) via 2^(y / ln2) integer + fractional split
      float log2_y = y * 1.44269504f;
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
  #include <math.h>
#endif

#define FFT_SIZE 512
#define FFT_BARS 48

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

    for (int32_t i = 0; i < len; i++) {
        float l = left[i];
        float r = right[i];

        float abs_l = fabsf(l);
        float abs_r = fabsf(r);
        if (abs_l > max_l) max_l = abs_l;
        if (abs_r > max_r) max_r = abs_r;

        sum_sq_l += (double)l * (double)l;
        sum_sq_r += (double)r * (double)r;

        float kw_l = hp_coeff * (g_meter.hp_prev_y_l + l - g_meter.hp_prev_x_l);
        float kw_r = hp_coeff * (g_meter.hp_prev_y_r + r - g_meter.hp_prev_x_r);
        g_meter.hp_prev_x_l = l; g_meter.hp_prev_y_l = kw_l;
        g_meter.hp_prev_x_r = r; g_meter.hp_prev_y_r = kw_r;

        sum_kw += (double)kw_l * (double)kw_l + (double)kw_r * (double)kw_r;
    }

    g_meter.peak_l = max_l;
    g_meter.peak_r = max_r;
    g_meter.rms_l  = sqrtf((float)(sum_sq_l / (double)len));
    g_meter.rms_r  = sqrtf((float)(sum_sq_r / (double)len));

    float decay = expf(-dt_sec * 4.5f);
    g_meter.env_l = (max_l > g_meter.env_l) ? max_l : (g_meter.env_l * decay);
    g_meter.env_r = (max_r > g_meter.env_r) ? max_r : (g_meter.env_r * decay);

    float block_mean_sq = (float)(sum_kw / (double)len);
    float lufs_alpha = 1.0f - expf(-dt_sec / 0.30f);
    g_meter.mean_sq_smooth += (block_mean_sq - g_meter.mean_sq_smooth) * lufs_alpha;

    if (g_meter.mean_sq_smooth > 1e-9f) {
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

// 512-Point In-Place Cooley-Tukey Radix-2 FFT + Hann Window -> 48 Logarithmic Bars!
void c_meter_compute_fft(const float* left, const float* right, int32_t len, float sample_rate, float dt_sec, float* out_bars) {
    if (!left || !right || !out_bars || len < FFT_SIZE) return;
    if (sample_rate < 8000.0f) sample_rate = 48000.0f;

    const float TWO_PI = 6.28318530717958f;

    // 1. Load latest 512 mono samples & apply Hann Window (prevents spectral leakage)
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

    // 3. Cooley-Tukey Butterfly stages
    for (int step = 2; step <= FFT_SIZE; step <<= 1) {
        int half = step >> 1;
        float theta = -TWO_PI / (float)step;
        float w_step_re = cosf(theta);
        float w_step_im = sinf(theta);

        for (int k = 0; k < FFT_SIZE; k += step) {
            float w_re = 1.0f;
            float w_im = 0.0f;
            for (int m = 0; m < half; m++) {
                int idx_even = k + m;
                int idx_odd  = idx_even + half;

                float t_re = w_re * g_meter.fft_re[idx_odd] - w_im * g_meter.fft_im[idx_odd];
                float t_im = w_re * g_meter.fft_im[idx_odd] + w_im * g_meter.fft_re[idx_odd];

                g_meter.fft_re[idx_odd]  = g_meter.fft_re[idx_even] - t_re;
                g_meter.fft_im[idx_odd]  = g_meter.fft_im[idx_even] - t_im;
                g_meter.fft_re[idx_even] += t_re;
                g_meter.fft_im[idx_even] += t_im;

                float next_re = w_re * w_step_re - w_im * w_step_im;
                w_im = w_re * w_step_im + w_im * w_step_re;
                w_re = next_re;
            }
        }
    }

    // 4. Map 256 linear FFT bins onto 48 logarithmic musical frequency bars (45 Hz .. 16,000 Hz)
    float bin_hz = sample_rate / (float)FFT_SIZE;
    float min_hz = 45.0f;
    float max_hz = fminf(16000.0f, sample_rate * 0.45f);
    float decay  = expf(-dt_sec * 8.0f);

    for (int b = 0; b < FFT_BARS; b++) {
        float f0 = min_hz * powf(max_hz / min_hz, (float)b / (float)FFT_BARS);
        float f1 = min_hz * powf(max_hz / min_hz, (float)(b + 1) / (float)FFT_BARS);

        int bin0 = (int)(f0 / bin_hz);
        int bin1 = (int)(f1 / bin_hz);
        if (bin0 < 1) bin0 = 1;
        if (bin1 < bin0) bin1 = bin0;
        if (bin1 >= (FFT_SIZE / 2)) bin1 = (FFT_SIZE / 2) - 1;

        float peak_mag = 0.0f;
        for (int bin = bin0; bin <= bin1; bin++) {
            float mag = sqrtf(g_meter.fft_re[bin] * g_meter.fft_re[bin] + g_meter.fft_im[bin] * g_meter.fft_im[bin]);
            if (mag > peak_mag) peak_mag = mag;
        }

        // Normalize for Hann-windowed 512-pt FFT & map -66 dB .. -3 dB to 0.0 .. 1.0
        float norm_amp = (peak_mag * 4.0f) / (float)FFT_SIZE;
        float db = (norm_amp > 1e-6f) ? (20.0f * log10f(norm_amp)) : -90.0f;
        float bar_target = clamp_f((db + 64.0f) / 60.0f, 0.0f, 1.0f);

        // Smooth bar ballistics (fast rise, crisp smooth decay)
        g_meter.fft_smooth[b] = (bar_target > g_meter.fft_smooth[b])
            ? bar_target
            : (g_meter.fft_smooth[b] * decay);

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