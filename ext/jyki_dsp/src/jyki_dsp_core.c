// ext/jyki_dsp/src/jyki_dsp_core.c
// Pure C23/C99 Stereo Mastering Backend DSP Kernel — Zero-Malloc, 100% Reentrant & Thread-Safe
// Chain: HPF -> Low Shelf -> Parametric Mid EQ -> High Shelf -> LPF ->
//        Analog Soft-Clip Saturator -> Mid/Side Stereo Width ->
//        Stereo Bus Compressor -> Makeup Gain -> Brickwall Limiter -> Master Out Gain

#include <stdint.h>
#include <stddef.h>
#include <math.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

typedef struct {
    int32_t enabled;
    int32_t muted;
    float   sample_rate;
    float   master_volume_db;
    float   hpf_hz;
    float   lpf_hz;
    float   low_shelf_db;
    float   mid_peak_db;
    float   mid_peak_hz;
    float   mid_peak_q;
    float   high_shelf_db;
    float   drive;
    float   stereo_width;
    float   comp_threshold_db;
    float   comp_ratio;
    float   comp_attack_ms;
    float   comp_release_ms;
    float   makeup_gain_db;
    float   limiter_ceiling_db;
} JykiDspParams;

typedef struct {
    float b0;
    float b1;
    float b2;
    float a1;
    float a2;
} JykiBiquadCoeffs;

typedef struct {
    float in_peak_l;
    float in_peak_r;
    float out_peak_l;
    float out_peak_r;
    float in_rms_l;
    float in_rms_r;
    float out_rms_l;
    float out_rms_r;
    float in_lufs;
    float out_lufs;
    float gain_reduction_db;
    float limiter_reduction_db;
    float stereo_correlation;
    float dc_offset;
    float harmonic_saturation_pct;
    float process_time_us;
} JykiDspTelemetry;

typedef struct {
    float z1;
    float z2;
} BiquadState;

static inline double clamp_d(double v, double lo, double hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static inline float clamp_f(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static inline float db_to_lin(float db) {
    return powf(10.0f, db * 0.05f);
}

static inline float lin_to_db(float lin) {
    if (lin <= 1e-6f) return -120.0f;
    return 20.0f * log10f(lin);
}

static inline JykiBiquadCoeffs unity_biquad(void) {
    JykiBiquadCoeffs c = { 1.0f, 0.0f, 0.0f, 0.0f, 0.0f };
    return c;
}

static JykiBiquadCoeffs make_hpf(double fs, double f0, double q) {
    if (f0 <= 20.05) return unity_biquad();
    double fc = clamp_d(f0, 10.0, fs * 0.45);
    double w0 = 2.0 * M_PI * fc / fs;
    double cw = cos(w0);
    double sw = sin(w0);
    double alpha = sw / (2.0 * q);
    double a0 = 1.0 + alpha;
    JykiBiquadCoeffs c;
    c.b0 = (float)(((1.0 + cw) * 0.5) / a0);
    c.b1 = (float)(-(1.0 + cw) / a0);
    c.b2 = (float)(((1.0 + cw) * 0.5) / a0);
    c.a1 = (float)((-2.0 * cw) / a0);
    c.a2 = (float)((1.0 - alpha) / a0);
    return c;
}

static JykiBiquadCoeffs make_lpf(double fs, double f0, double q) {
    if (f0 >= 19950.0) return unity_biquad();
    double fc = clamp_d(f0, 100.0, fs * 0.45);
    double w0 = 2.0 * M_PI * fc / fs;
    double cw = cos(w0);
    double sw = sin(w0);
    double alpha = sw / (2.0 * q);
    double a0 = 1.0 + alpha;
    JykiBiquadCoeffs c;
    c.b0 = (float)(((1.0 - cw) * 0.5) / a0);
    c.b1 = (float)((1.0 - cw) / a0);
    c.b2 = (float)(((1.0 - cw) * 0.5) / a0);
    c.a1 = (float)((-2.0 * cw) / a0);
    c.a2 = (float)((1.0 - alpha) / a0);
    return c;
}

static JykiBiquadCoeffs make_low_shelf(double fs, double f0, double gain_db) {
    if (fabs(gain_db) < 0.01) return unity_biquad();
    double fc = clamp_d(f0, 20.0, fs * 0.45);
    double a = pow(10.0, gain_db / 40.0);
    double w0 = 2.0 * M_PI * fc / fs;
    double cw = cos(w0);
    double sw = sin(w0);
    double alpha = sw * 0.7071067811865476;
    double two_sqrt_a_alpha = 2.0 * sqrt(a) * alpha;
    double a0 = (a + 1.0) + (a - 1.0) * cw + two_sqrt_a_alpha;
    JykiBiquadCoeffs c;
    c.b0 = (float)((a * ((a + 1.0) - (a - 1.0) * cw + two_sqrt_a_alpha)) / a0);
    c.b1 = (float)((2.0 * a * ((a - 1.0) - (a + 1.0) * cw)) / a0);
    c.b2 = (float)((a * ((a + 1.0) - (a - 1.0) * cw - two_sqrt_a_alpha)) / a0);
    c.a1 = (float)((-2.0 * ((a - 1.0) + (a + 1.0) * cw)) / a0);
    c.a2 = (float)(((a + 1.0) + (a - 1.0) * cw - two_sqrt_a_alpha) / a0);
    return c;
}

static JykiBiquadCoeffs make_peaking(double fs, double f0, double q, double gain_db) {
    if (fabs(gain_db) < 0.01) return unity_biquad();
    double fc = clamp_d(f0, 40.0, fs * 0.45);
    double safe_q = clamp_d(q, 0.4, 6.0);
    double a = pow(10.0, gain_db / 40.0);
    double w0 = 2.0 * M_PI * fc / fs;
    double cw = cos(w0);
    double sw = sin(w0);
    double alpha = sw / (2.0 * safe_q);
    double a0 = 1.0 + alpha / a;
    JykiBiquadCoeffs c;
    c.b0 = (float)((1.0 + alpha * a) / a0);
    c.b1 = (float)((-2.0 * cw) / a0);
    c.b2 = (float)((1.0 - alpha * a) / a0);
    c.a1 = (float)((-2.0 * cw) / a0);
    c.a2 = (float)((1.0 - alpha / a) / a0);
    return c;
}

static JykiBiquadCoeffs make_high_shelf(double fs, double f0, double gain_db) {
    if (fabs(gain_db) < 0.01) return unity_biquad();
    double fc = clamp_d(f0, 500.0, fs * 0.45);
    double a = pow(10.0, gain_db / 40.0);
    double w0 = 2.0 * M_PI * fc / fs;
    double cw = cos(w0);
    double sw = sin(w0);
    double alpha = sw * 0.7071067811865476;
    double two_sqrt_a_alpha = 2.0 * sqrt(a) * alpha;
    double a0 = (a + 1.0) - (a - 1.0) * cw + two_sqrt_a_alpha;
    JykiBiquadCoeffs c;
    c.b0 = (float)((a * ((a + 1.0) + (a - 1.0) * cw + two_sqrt_a_alpha)) / a0);
    c.b1 = (float)((-2.0 * a * ((a - 1.0) + (a + 1.0) * cw)) / a0);
    c.b2 = (float)((a * ((a + 1.0) + (a - 1.0) * cw - two_sqrt_a_alpha)) / a0);
    c.a1 = (float)((2.0 * ((a - 1.0) - (a + 1.0) * cw)) / a0);
    c.a2 = (float)(((a + 1.0) - (a - 1.0) * cw - two_sqrt_a_alpha) / a0);
    return c;
}

static inline float apply_biquad(const JykiBiquadCoeffs* c, BiquadState* s, float x) {
    float y = c->b0 * x + s->z1;
    s->z1 = c->b1 * x - c->a1 * y + s->z2;
    s->z2 = c->b2 * x - c->a2 * y;
    return y;
}

static inline float apply_soft_clip(float x, float drive) {
    if (drive <= 0.0001f) return x;
    float k = 1.0f + drive * 12.0f;
    float norm = tanhf(k);
    if (norm < 1e-5f) norm = 1.0f;
    return tanhf(x * k) / norm;
}

static inline float compute_comp_gain_db(float env_db, float threshold_db, float ratio, float knee_db) {
    if (ratio <= 1.001f) return 0.0f;
    float over = env_db - threshold_db;
    float half_knee = knee_db * 0.5f;
    if (over <= -half_knee) {
        return 0.0f;
    } else if (over >= half_knee) {
        return (threshold_db + over / ratio) - env_db;
    } else {
        float x = over + half_knee;
        return ((1.0f / ratio - 1.0f) * x * x) / (2.0f * knee_db);
    }
}

int64_t jyki_c_std_version(void) {
#ifdef __STDC_VERSION__
    return (int64_t)__STDC_VERSION__;
#else
    return 199901L;
#endif
}

void jyki_c_compute_biquads(const JykiDspParams* p, JykiBiquadCoeffs* out_5) {
    if (!p || !out_5) return;
    if (!p->enabled) {
        for (int i = 0; i < 5; i++) out_5[i] = unity_biquad();
        return;
    }

    double fs = clamp_d((double)p->sample_rate, 22050.0, 384000.0);
    out_5[0] = make_hpf(fs, (double)p->hpf_hz, 0.7071067811865476);
    out_5[1] = make_low_shelf(fs, 100.0, (double)p->low_shelf_db);
    out_5[2] = make_peaking(fs, (double)p->mid_peak_hz, (double)p->mid_peak_q, (double)p->mid_peak_db);
    out_5[3] = make_high_shelf(fs, 8000.0, (double)p->high_shelf_db);
    out_5[4] = make_lpf(fs, (double)p->lpf_hz, 0.7071067811865476);
}

void jyki_c_frequency_response(const JykiDspParams* p, float* out_freqs, float* out_mag_db, int32_t num_points) {
    if (!p || !out_freqs || !out_mag_db || num_points <= 0) return;

    JykiBiquadCoeffs bands[5];
    jyki_c_compute_biquads(p, bands);

    double fs = clamp_d((double)p->sample_rate, 22050.0, 384000.0);
    double min_hz = 20.0;
    double max_hz = fmin(20000.0, fs * 0.45);
    double ratio = max_hz / min_hz;
    double denom_steps = (num_points > 1) ? (double)(num_points - 1) : 1.0;

    for (int32_t i = 0; i < num_points; i++) {
        double t = (double)i / denom_steps;
        double freq = min_hz * pow(ratio, t);
        out_freqs[i] = (float)freq;

        if (!p->enabled) {
            out_mag_db[i] = 0.0f;
            continue;
        }

        double w = 2.0 * M_PI * freq / fs;
        double cw = cos(w);
        double sw = sin(w);
        double cw2 = cos(2.0 * w);
        double sw2 = sin(2.0 * w);

        double total_mag2 = 1.0;
        for (int b = 0; b < 5; b++) {
            double num_re = (double)bands[b].b0 + (double)bands[b].b1 * cw + (double)bands[b].b2 * cw2;
            double num_im = -(double)bands[b].b1 * sw - (double)bands[b].b2 * sw2;
            double den_re = 1.0 + (double)bands[b].a1 * cw + (double)bands[b].a2 * cw2;
            double den_im = -(double)bands[b].a1 * sw - (double)bands[b].a2 * sw2;
            double num2 = num_re * num_re + num_im * num_im;
            double den2 = den_re * den_re + den_im * den_im;
            if (den2 < 1e-18) den2 = 1e-18;
            total_mag2 *= (num2 / den2);
        }

        double db = 10.0 * log10(total_mag2 > 1e-12 ? total_mag2 : 1e-12);
        out_mag_db[i] = (float)clamp_d(db, -36.0, 24.0);
    }
}

void jyki_c_transfer_curve(const JykiDspParams* p, float* out_curve, int32_t num_points) {
    if (!p || !out_curve || num_points <= 0) return;

    float denom = (num_points > 1) ? (float)(num_points - 1) : 1.0f;
    float drive = clamp_f(p->drive, 0.0f, 1.0f);
    float makeup = db_to_lin(clamp_f(p->makeup_gain_db, -6.0f, 12.0f));
    float ceil_lin = db_to_lin(clamp_f(p->limiter_ceiling_db, -6.0f, 0.0f));

    for (int32_t i = 0; i < num_points; i++) {
        float x = ((float)i * 2.0f / denom) - 1.0f;
        if (!p->enabled) {
            out_curve[i] = x;
            continue;
        }
        float y = apply_soft_clip(x, drive);
        float abs_y = fabsf(y);
        if (abs_y > 1e-6f) {
            float gr_db = compute_comp_gain_db(lin_to_db(abs_y), p->comp_threshold_db, p->comp_ratio, 6.0f);
            y *= db_to_lin(gr_db) * makeup;
        }
        if (y > ceil_lin) y = ceil_lin;
        if (y < -ceil_lin) y = -ceil_lin;
        out_curve[i] = clamp_f(y, -1.0f, 1.0f);
    }
}

void jyki_c_generate_test_signal(int32_t signal_type, float sample_rate, float* out_l, float* out_r, int32_t frames) {
    if (!out_l || !out_r || frames <= 0) return;
    double fs = clamp_d((double)sample_rate, 22050.0, 384000.0);

    for (int32_t i = 0; i < frames; i++) {
        double t = (double)i / fs;
        double l = 0.0;
        double r = 0.0;

        switch (signal_type) {
            case 1: {
                // Punchy Drum Transient + Sub Kick + Hi-Hat Burst
                int32_t beat_pos = i % (frames / 2 > 1 ? frames / 2 : 1);
                double bt = (double)beat_pos / fs;
                double kick_env = exp(-bt * 42.0);
                double kick_freq = 55.0 + 140.0 * exp(-bt * 80.0);
                double kick = 0.78 * kick_env * sin(2.0 * M_PI * kick_freq * bt);
                double hat_env = exp(-fmod(t, 0.004) * 900.0);
                double hat = 0.22 * hat_env * sin(2.0 * M_PI * 7400.0 * t);
                double snare_tone = 0.24 * exp(-bt * 26.0) * sin(2.0 * M_PI * 220.0 * bt);
                l = kick + snare_tone + hat * 1.1;
                r = kick + snare_tone * 0.9 - hat * 0.9;
                break;
            }
            case 2: {
                // Deterministic Stereo Broadband Texture (pseudo-pink LCG + phase-spread harmonics)
                uint32_t seed_l = (uint32_t)(i * 1664525u + 1013904223u);
                uint32_t seed_r = (uint32_t)((i + 137) * 22695477u + 1u);
                double nl = ((double)(seed_l & 0xFFFFu) / 32768.0 - 1.0) * 0.35;
                double nr = ((double)(seed_r & 0xFFFFu) / 32768.0 - 1.0) * 0.35;
                double pad_l = 0.42 * sin(2.0 * M_PI * 165.0 * t) + 0.24 * sin(2.0 * M_PI * 495.0 * t);
                double pad_r = 0.42 * sin(2.0 * M_PI * 165.0 * t + 0.55) + 0.24 * sin(2.0 * M_PI * 660.0 * t);
                l = pad_l + nl;
                r = pad_r + nr;
                break;
            }
            case 3: {
                // Logarithmic Frequency Sweep (40 Hz -> 12 kHz)
                double norm = (double)i / (double)(frames > 1 ? frames - 1 : 1);
                double freq = 40.0 * pow(300.0, norm);
                double phase = 2.0 * M_PI * freq * t;
                l = 0.65 * sin(phase);
                r = 0.65 * sin(phase + 0.35);
                break;
            }
            default: {
                // 0: Raga Studio Master Chord (Sub 80Hz + Sa 240Hz + Ga 300Hz + Pa 360Hz + Shimmer 3.6kHz)
                double sub = 0.44 * sin(2.0 * M_PI * 80.0 * t);
                double sa = 0.30 * sin(2.0 * M_PI * 240.0 * t);
                double ga_l = 0.22 * sin(2.0 * M_PI * 300.0 * t);
                double pa_r = 0.22 * sin(2.0 * M_PI * 360.0 * t + 0.4);
                double air_l = 0.14 * sin(2.0 * M_PI * 3600.0 * t);
                double air_r = 0.14 * sin(2.0 * M_PI * 4800.0 * t + 0.8);
                l = sub + sa + ga_l + air_l;
                r = sub + sa + pa_r + air_r;
                break;
            }
        }

        out_l[i] = clamp_f((float)l, -1.0f, 1.0f);
        out_r[i] = clamp_f((float)r, -1.0f, 1.0f);
    }
}

int32_t jyki_c_process_stereo_block(
    const JykiDspParams* p,
    const float* in_l,
    const float* in_r,
    float* out_l,
    float* out_r,
    int32_t frames,
    JykiDspTelemetry* out_tel
) {
    if (!p || !in_l || !in_r || !out_l || !out_r || frames <= 0) return -1;

    double fs = clamp_d((double)p->sample_rate, 22050.0, 384000.0);
    JykiBiquadCoeffs bands[5];
    jyki_c_compute_biquads(p, bands);

    BiquadState st_l[5] = { {0, 0}, {0, 0}, {0, 0}, {0, 0}, {0, 0} };
    BiquadState st_r[5] = { {0, 0}, {0, 0}, {0, 0}, {0, 0}, {0, 0} };

    float drive = clamp_f(p->drive, 0.0f, 1.0f);
    float width = clamp_f(p->stereo_width, 0.0f, 2.0f);
    float comp_thresh = clamp_f(p->comp_threshold_db, -40.0f, 0.0f);
    float comp_ratio = clamp_f(p->comp_ratio, 1.0f, 20.0f);
    float comp_att_ms = clamp_f(p->comp_attack_ms, 0.5f, 100.0f);
    float comp_rel_ms = clamp_f(p->comp_release_ms, 20.0f, 1000.0f);
    float makeup_lin = db_to_lin(clamp_f(p->makeup_gain_db, -6.0f, 12.0f));
    float lim_ceil_db = clamp_f(p->limiter_ceiling_db, -6.0f, 0.0f);
    float lim_ceil_lin = db_to_lin(lim_ceil_db);

    float master_lin = (p->muted || p->master_volume_db <= -23.5f)
        ? 0.0f
        : db_to_lin(clamp_f(p->master_volume_db, -24.0f, 6.0f));

    float att_coeff = expf(-1.0f / (float)((comp_att_ms * 0.001) * fs));
    float rel_coeff = expf(-1.0f / (float)((comp_rel_ms * 0.001) * fs));
    float lim_att = expf(-1.0f / (float)(0.0005 * fs));
    float lim_rel = expf(-1.0f / (float)(0.050 * fs));

    float comp_env = 0.0f;
    float lim_env = 0.0f;
    float max_gr_db = 0.0f;
    float max_lim_db = 0.0f;

    float in_pk_l = 0.0f, in_pk_r = 0.0f;
    float out_pk_l = 0.0f, out_pk_r = 0.0f;
    double in_sq_l = 0.0, in_sq_r = 0.0;
    double out_sq_l = 0.0, out_sq_r = 0.0;
    double corr_dot = 0.0;
    double dc_sum = 0.0;
    double sat_xx = 0.0;
    double sat_yy = 0.0;
    double sat_xy = 0.0;

    // Simple 60Hz high-pass state for K-weighted LUFS proxy
    float kw_coeff = expf(-2.0f * (float)M_PI * 60.0f / (float)fs);
    float kw_in_px_l = in_l[0], kw_in_py_l = 0.0f;
    float kw_in_px_r = in_r[0], kw_in_py_r = 0.0f;
    float kw_out_px_l = 0.0f, kw_out_py_l = 0.0f;
    float kw_out_px_r = 0.0f, kw_out_py_r = 0.0f;
    double kw_in_sq = 0.0, kw_out_sq = 0.0;

    for (int32_t i = 0; i < frames; i++) {
        float xl = in_l[i];
        float xr = in_r[i];

        float axl = fabsf(xl);
        float axr = fabsf(xr);
        if (axl > in_pk_l) in_pk_l = axl;
        if (axr > in_pk_r) in_pk_r = axr;
        in_sq_l += (double)xl * (double)xl;
        in_sq_r += (double)xr * (double)xr;

        float kw_il = kw_coeff * (kw_in_py_l + xl - kw_in_px_l);
        float kw_ir = kw_coeff * (kw_in_py_r + xr - kw_in_px_r);
        kw_in_px_l = xl; kw_in_py_l = kw_il;
        kw_in_px_r = xr; kw_in_py_r = kw_ir;
        kw_in_sq += (double)kw_il * (double)kw_il + (double)kw_ir * (double)kw_ir;

        float yl = xl;
        float yr = xr;

        if (p->enabled) {
            // Stage 1: 5-Stage Biquad Filter + 3-Band Mastering EQ
            for (int b = 0; b < 5; b++) {
                yl = apply_biquad(&bands[b], &st_l[b], yl);
                yr = apply_biquad(&bands[b], &st_r[b], yr);
            }

            // Stage 2: Analog Soft-Clip Saturation
            if (drive > 0.0001f) {
                float pre_l = yl;
                float pre_r = yr;
                yl = apply_soft_clip(yl, drive);
                yr = apply_soft_clip(yr, drive);
                sat_xx += (double)pre_l * (double)pre_l + (double)pre_r * (double)pre_r;
                sat_yy += (double)yl * (double)yl + (double)yr * (double)yr;
                sat_xy += (double)pre_l * (double)yl + (double)pre_r * (double)yr;
            }

            // Stage 3: Mid/Side Stereo Width Matrix
            float mid = 0.5f * (yl + yr);
            float side = 0.5f * (yl - yr) * width;
            yl = mid + side;
            yr = mid - side;

            // Stage 4: Stereo-Linked Bus Compressor + Makeup Gain
            float det = fmaxf(fabsf(yl), fabsf(yr));
            float coeff = (det > comp_env) ? att_coeff : rel_coeff;
            comp_env = det + coeff * (comp_env - det);
            float gr_db = compute_comp_gain_db(lin_to_db(comp_env), comp_thresh, comp_ratio, 6.0f);
            if (gr_db < max_gr_db) max_gr_db = gr_db;
            float comp_lin = db_to_lin(gr_db) * makeup_lin;
            yl *= comp_lin;
            yr *= comp_lin;

            // Stage 5: Brickwall Limiter
            float lim_det = fmaxf(fabsf(yl), fabsf(yr));
            float l_coeff = (lim_det > lim_env) ? lim_att : lim_rel;
            lim_env = lim_det + l_coeff * (lim_env - lim_det);
            if (lim_env > lim_ceil_lin && lim_env > 1e-6f) {
                float lim_gain = lim_ceil_lin / lim_env;
                float lim_db = lin_to_db(lim_gain);
                if (lim_db < max_lim_db) max_lim_db = lim_db;
                yl *= lim_gain;
                yr *= lim_gain;
            }
            // Hard safety ceiling guarantee
            yl = clamp_f(yl, -lim_ceil_lin, lim_ceil_lin);
            yr = clamp_f(yr, -lim_ceil_lin, lim_ceil_lin);
        }

        // Stage 6: Master Output Gain & Mute
        yl *= master_lin;
        yr *= master_lin;

        out_l[i] = yl;
        out_r[i] = yr;

        float aol = fabsf(yl);
        float aor = fabsf(yr);
        if (aol > out_pk_l) out_pk_l = aol;
        if (aor > out_pk_r) out_pk_r = aor;
        out_sq_l += (double)yl * (double)yl;
        out_sq_r += (double)yr * (double)yr;
        corr_dot += (double)yl * (double)yr;
        dc_sum += 0.5 * ((double)yl + (double)yr);

        if (i == 0) {
            kw_out_px_l = yl;
            kw_out_px_r = yr;
        }
        float kw_ol = kw_coeff * (kw_out_py_l + yl - kw_out_px_l);
        float kw_or = kw_coeff * (kw_out_py_r + yr - kw_out_px_r);
        kw_out_px_l = yl; kw_out_py_l = kw_ol;
        kw_out_px_r = yr; kw_out_py_r = kw_or;
        kw_out_sq += (double)kw_ol * (double)kw_ol + (double)kw_or * (double)kw_or;
    }

    if (out_tel) {
        double n = (double)frames;
        out_tel->in_peak_l = in_pk_l;
        out_tel->in_peak_r = in_pk_r;
        out_tel->out_peak_l = out_pk_l;
        out_tel->out_peak_r = out_pk_r;
        out_tel->in_rms_l = sqrtf((float)(in_sq_l / n));
        out_tel->in_rms_r = sqrtf((float)(in_sq_r / n));
        out_tel->out_rms_l = sqrtf((float)(out_sq_l / n));
        out_tel->out_rms_r = sqrtf((float)(out_sq_r / n));

        double in_kw_mean = kw_in_sq / n;
        double out_kw_mean = kw_out_sq / n;
        out_tel->in_lufs = in_kw_mean > 1e-7
            ? clamp_f((float)(-0.691 + 10.0 * log10(in_kw_mean)), -70.0f, 3.0f)
            : -70.0f;
        out_tel->out_lufs = out_kw_mean > 1e-7
            ? clamp_f((float)(-0.691 + 10.0 * log10(out_kw_mean)), -70.0f, 3.0f)
            : -70.0f;

        out_tel->gain_reduction_db = max_gr_db;
        out_tel->limiter_reduction_db = max_lim_db;

        double denom = sqrt(out_sq_l * out_sq_r);
        out_tel->stereo_correlation = denom > 1e-9
            ? clamp_f((float)(corr_dot / denom), -1.0f, 1.0f)
            : 1.0f;
        out_tel->dc_offset = (float)(dc_sum / n);
        if (sat_xx > 1e-9 && sat_yy > 1e-9) {
            double proj = (sat_xy * sat_xy) / sat_xx;
            double err2 = sat_yy - proj;
            if (err2 < 0.0) err2 = 0.0;
            out_tel->harmonic_saturation_pct = clamp_f((float)(sqrt(err2 / sat_yy) * 100.0), 0.0f, 100.0f);
        } else {
            out_tel->harmonic_saturation_pct = 0.0f;
        }
        out_tel->process_time_us = 0.0f;
    }

    return 0;
}
