// ext/jyki_synths/maya_mandala.c
// Pure C99 Clay + NanoVG Esoteric Synth: Tibetan Bowls, Throat-Singing Formants, Gamelan Ombak & Cymatics Mandala XY Pad!

#define CLAY_IMPLEMENTATION
#include "clay.h"

#ifdef __EMSCRIPTEN__
  #include <GLES3/gl3.h>
  #include <emscripten.h>
  #include <emscripten/html5.h>
  #define NANOVG_GLES3_IMPLEMENTATION
#endif

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "nanovg.h"
#include "nanovg_gl.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846f
#endif

// ============================================================================
// 1. CONSTANTS, HELPERS & 7 ESOTERIC PARAMETERS (6 Knobs + 1 Breath Slider)
// ============================================================================
#define MAX_TOUCH_POINTS 4
#define NUM_PARAMS 7

static float clampf(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static NVGcolor hex_to_nvg(uint32_t rgb, float a) {
    return nvgRGBA((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF, (unsigned char)(a * 255.0f));
}

typedef struct {
    const char* name;
    const char* key;
    const char* fmt;
    float value;
    float min_val;
    float max_val;
    int is_slider;
    float bbox_x, bbox_y, bbox_w, bbox_h;
} MayaParam;

typedef struct {
    int active;
    int pointer_id;
    int param_index; // 0..6 = Param, 99 = Mandala XY Pad!
    float start_x;
    float start_y;
    float start_val;
} MayaTouchSlot;

static MayaParam g_params[NUM_PARAMS] = {
    { "ROOT HZ", "root_hz",      "%.0fHz", 136.1f, 55.0f,  440.0f, 0, 0,0,0,0 }, // 0: 136.1Hz = Cosmic OM (C#3)!
    { "FORMANT", "formant",      "%.2f",   0.38f,  0.0f,   1.0f,   0, 0,0,0,0 }, // 1: Throat-Singing Vowel (U-O-A-E-I)
    { "OMBAK",   "ombak_hz",     "%.1fHz", 2.4f,   0.0f,   8.0f,   0, 0,0,0,0 }, // 2: Gamelan Binaural Detune Wave
    { "BOWL",    "bowl_shimmer", "%.2f",   0.62f,  0.0f,   1.0f,   0, 0,0,0,0 }, // 3: Tibetan Metallic Inharmonic Partials
    { "SPACE",   "space_decay",  "%.2f",   0.72f,  0.0f,   0.95f,  0, 0,0,0,0 }, // 4: Temple Cavern Echo & Decay
    { "GAIN",    "master_gain",  "%.2f",   0.85f,  0.0f,   1.50f,  0, 0,0,0,0 }, // 5: Master Volume
    { "BREATH",  "breath_air",   "%.2f",   0.35f,  0.0f,   1.0f,   1, 0,0,0,0 }  // 6: Ney Flute / Didgeridoo Air Slider
};

static MayaTouchSlot g_touches[MAX_TOUCH_POINTS];
static NVGcontext* g_nvg = NULL;
static EMSCRIPTEN_WEBGL_CONTEXT_HANDLE g_gl = 0;
static char g_canvas_sel[64] = "#maya-mandala-canvas";
static float g_css_w = 800.0f, g_css_h = 280.0f;
static float g_phase = 0.0f;
static float g_strike_env = 0.4f;
static float g_pitch_ratio = 1.0f;
static float g_xy_x = 0.38f, g_xy_y = 0.62f;
static int   g_is_stopped = 0;

static NVGcolor g_col_canvas, g_col_surface, g_col_panel, g_col_accent, g_col_alert, g_col_text, g_col_muted;
static uint32_t g_hex_accent = 0x14b8a6, g_hex_alert = 0xf59e0b, g_hex_text = 0xf8fafc;

// ============================================================================
// 2. JS <-> C BRIDGES (Namespaced `mayaMandala*` to avoid colliding with Sitar!)
// ============================================================================
EM_JS(void, js_maya_emit_param, (const char* key, float val), {
    if (window.mayaMandalaOnParamChanged) {
        window.mayaMandalaOnParamChanged(UTF8ToString(key), val);
    }
});

EM_JS(void, js_maya_emit_strike, (float velocity, float pitch_ratio), {
    if (window.mayaMandalaOnStrike) {
        window.mayaMandalaOnStrike(velocity, pitch_ratio);
    }
});

EMSCRIPTEN_KEEPALIVE
void maya_set_param_value(int index, float val) {
    if (index < 0 || index >= NUM_PARAMS) return;
    MayaParam* p = &g_params[index];
    p->value = clampf(val, p->min_val, p->max_val);
    if (index == 1) g_xy_x = p->value;
    if (index == 3) g_xy_y = p->value;
    js_maya_emit_param(p->key, p->value);
}

EMSCRIPTEN_KEEPALIVE
void maya_trigger_strike(float velocity, float pitch_ratio) {
    g_is_stopped  = 0;
    g_strike_env  = clampf(velocity, 0.25f, 1.0f);
    g_pitch_ratio = clampf(pitch_ratio, 0.0625f, 16.0f);
    js_maya_emit_strike(g_strike_env, g_pitch_ratio);
}

EMSCRIPTEN_KEEPALIVE
void maya_stop_all(void) {
    g_is_stopped = 1;
    g_strike_env = 0.0f;
    for (int s = 0; s < MAX_TOUCH_POINTS; s++) g_touches[s].active = 0;
}

// ============================================================================
// 3. ZERO-DEPENDENCY GPU VECTOR MICRO-FONT
// ============================================================================
static void draw_glyph(char c, float x, float y, float w, float h) {
    if (c >= 'a' && c <= 'z') c -= 32;
    float mx = x + w * 0.5f, my = y + h * 0.5f, rx = x + w, by = y + h;
    switch (c) {
        case 'A': nvgMoveTo(g_nvg,x,by); nvgLineTo(g_nvg,mx,y); nvgLineTo(g_nvg,rx,by); nvgMoveTo(g_nvg,x+w*0.2f,my+h*0.15f); nvgLineTo(g_nvg,rx-w*0.2f,my+h*0.15f); break;
        case 'B': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgLineTo(g_nvg,rx,by-h*0.2f); nvgLineTo(g_nvg,mx,my); nvgLineTo(g_nvg,x,my); nvgMoveTo(g_nvg,mx,my); nvgLineTo(g_nvg,rx,y+h*0.2f); nvgLineTo(g_nvg,x,y); break;
        case 'C': nvgMoveTo(g_nvg,rx,y+h*0.2f); nvgLineTo(g_nvg,mx,y); nvgLineTo(g_nvg,x,y+h*0.2f); nvgLineTo(g_nvg,x,by-h*0.2f); nvgLineTo(g_nvg,mx,by); nvgLineTo(g_nvg,rx,by-h*0.2f); break;
        case 'D': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgLineTo(g_nvg,mx,by); nvgLineTo(g_nvg,rx,my); nvgLineTo(g_nvg,mx,y); nvgLineTo(g_nvg,x,y); break;
        case 'E': nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgLineTo(g_nvg,rx,by); nvgMoveTo(g_nvg,x,my); nvgLineTo(g_nvg,rx-w*0.2f,my); break;
        case 'F': nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgMoveTo(g_nvg,x,my); nvgLineTo(g_nvg,rx-w*0.2f,my); break;
        case 'G': nvgMoveTo(g_nvg,rx,y+h*0.2f); nvgLineTo(g_nvg,mx,y); nvgLineTo(g_nvg,x,y+h*0.2f); nvgLineTo(g_nvg,x,by-h*0.2f); nvgLineTo(g_nvg,rx,by); nvgLineTo(g_nvg,rx,my); nvgLineTo(g_nvg,mx,my); break;
        case 'H': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,rx,by); nvgMoveTo(g_nvg,x,my); nvgLineTo(g_nvg,rx,my); break;
        case 'I': nvgMoveTo(g_nvg,x+w*0.2f,y); nvgLineTo(g_nvg,rx-w*0.2f,y); nvgMoveTo(g_nvg,mx,y); nvgLineTo(g_nvg,mx,by); nvgMoveTo(g_nvg,x+w*0.2f,by); nvgLineTo(g_nvg,rx-w*0.2f,by); break;
        case 'K': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,my); nvgLineTo(g_nvg,rx,by); break;
        case 'L': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgLineTo(g_nvg,rx,by); break;
        case 'M': nvgMoveTo(g_nvg,x,by); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,mx,my); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,rx,by); break;
        case 'N': nvgMoveTo(g_nvg,x,by); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,by); nvgLineTo(g_nvg,rx,y); break;
        case 'O': case '0': nvgMoveTo(g_nvg,x,y+h*0.2f); nvgLineTo(g_nvg,mx,y); nvgLineTo(g_nvg,rx,y+h*0.2f); nvgLineTo(g_nvg,rx,by-h*0.2f); nvgLineTo(g_nvg,mx,by); nvgLineTo(g_nvg,x,by-h*0.2f); nvgClosePath(g_nvg); break;
        case 'P': nvgMoveTo(g_nvg,x,by); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,rx,my); nvgLineTo(g_nvg,x,my); break;
        case 'R': nvgMoveTo(g_nvg,x,by); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,rx,my); nvgLineTo(g_nvg,x,my); nvgMoveTo(g_nvg,mx,my); nvgLineTo(g_nvg,rx,by); break;
        case 'S': case '5': nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,x,my); nvgLineTo(g_nvg,rx,my); nvgLineTo(g_nvg,rx,by); nvgLineTo(g_nvg,x,by); break;
        case 'T': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgMoveTo(g_nvg,mx,y); nvgLineTo(g_nvg,mx,by); break;
        case 'U': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by-h*0.2f); nvgLineTo(g_nvg,mx,by); nvgLineTo(g_nvg,rx,by-h*0.2f); nvgLineTo(g_nvg,rx,y); break;
        case 'V': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,mx,by); nvgLineTo(g_nvg,rx,y); break;
        case 'W': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x+w*0.25f,by); nvgLineTo(g_nvg,mx,my); nvgLineTo(g_nvg,rx-w*0.25f,by); nvgLineTo(g_nvg,rx,y); break;
        case 'X': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,by); nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,by); break;
        case 'Y': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,mx,my); nvgLineTo(g_nvg,rx,y); nvgMoveTo(g_nvg,mx,my); nvgLineTo(g_nvg,mx,by); break;
        case 'Z': case '2': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,by); nvgLineTo(g_nvg,rx,by); break;
        case '1': nvgMoveTo(g_nvg,x+w*0.2f,y+h*0.2f); nvgLineTo(g_nvg,mx,y); nvgLineTo(g_nvg,mx,by); nvgMoveTo(g_nvg,x+w*0.2f,by); nvgLineTo(g_nvg,rx-w*0.2f,by); break;
        case '3': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,rx,by); nvgLineTo(g_nvg,x,by); nvgMoveTo(g_nvg,x+w*0.2f,my); nvgLineTo(g_nvg,rx,my); break;
        case '4': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,x,my); nvgLineTo(g_nvg,rx,my); nvgMoveTo(g_nvg,rx-w*0.2f,y); nvgLineTo(g_nvg,rx-w*0.2f,by); break;
        case '6': nvgMoveTo(g_nvg,rx,y); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,x,by); nvgLineTo(g_nvg,rx,by); nvgLineTo(g_nvg,rx,my); nvgLineTo(g_nvg,x,my); break;
        case '7': nvgMoveTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,mx,by); break;
        case '8': nvgRect(g_nvg,x,y,w,h); nvgMoveTo(g_nvg,x,my); nvgLineTo(g_nvg,rx,my); break;
        case '9': nvgMoveTo(g_nvg,rx,my); nvgLineTo(g_nvg,x,my); nvgLineTo(g_nvg,x,y); nvgLineTo(g_nvg,rx,y); nvgLineTo(g_nvg,rx,by); nvgLineTo(g_nvg,x,by); break;
        case '.': nvgRect(g_nvg,mx-0.8f,by-1.5f,1.6f,1.6f); break;
        case '-': nvgMoveTo(g_nvg,x+w*0.15f,my); nvgLineTo(g_nvg,rx-w*0.15f,my); break;
        case '(': nvgMoveTo(g_nvg,rx-w*0.2f,y); nvgLineTo(g_nvg,x+w*0.2f,my); nvgLineTo(g_nvg,rx-w*0.2f,by); break;
        case ')': nvgMoveTo(g_nvg,x+w*0.2f,y); nvgLineTo(g_nvg,rx-w*0.2f,my); nvgLineTo(g_nvg,x+w*0.2f,by); break;
        case '%': nvgMoveTo(g_nvg,x,by); nvgLineTo(g_nvg,rx,y); nvgCircle(g_nvg,x+w*0.2f,y+h*0.2f,1.2f); nvgCircle(g_nvg,rx-w*0.2f,by-h*0.2f,1.2f); break;
        default: break;
    }
}

static void draw_vector_text(const char* str, float cx, float cy, float char_w, float char_h, NVGcolor color, int align_center) {
    int len = (int)strlen(str);
    if (len <= 0) return;
    float pitch = char_w * 1.40f;
    float total_w = len * pitch - (pitch - char_w);
    float start_x = align_center ? (cx - total_w * 0.5f) : cx;
    float start_y = cy - char_h * 0.5f;

    nvgBeginPath(g_nvg);
    for (int i = 0; i < len; i++) {
        if (str[i] != ' ') draw_glyph(str[i], start_x + i * pitch, start_y, char_w, char_h);
    }
    nvgStrokeWidth(g_nvg, 1.38f);
    nvgLineCap(g_nvg, NVG_ROUND);
    nvgLineJoin(g_nvg, NVG_ROUND);
    nvgStrokeColor(g_nvg, color);
    nvgStroke(g_nvg);
}

// ============================================================================
// 4. 4-FINGER MULTI-TOUCH ENGINE (Knobs, Breath Slider + Mandala XY Pad!)
// ============================================================================
EMSCRIPTEN_KEEPALIVE
void maya_pointer_down(int pointer_id, float x, float y) {
    g_is_stopped = 0;
    int hit_idx = -1;

    for (int i = 0; i < NUM_PARAMS; i++) {
        MayaParam* p = &g_params[i];
        if (x >= p->bbox_x && x <= (p->bbox_x + p->bbox_w) &&
            y >= p->bbox_y && y <= (p->bbox_y + p->bbox_h)) {
            hit_idx = i;
            break;
        }
    }

    // Check if user touched the Sacred Mandala XY Resonator Pad!
    if (hit_idx < 0) {
        Clay_ElementData m = Clay_GetElementData(CLAY_ID("MandalaStage"));
        if (m.found && x >= m.boundingBox.x && x <= (m.boundingBox.x + m.boundingBox.width) &&
            y >= m.boundingBox.y && y <= (m.boundingBox.y + m.boundingBox.height)) {
            hit_idx = 99;
            g_xy_x = clampf((x - m.boundingBox.x) / m.boundingBox.width, 0.0f, 1.0f);
            g_xy_y = 1.0f - clampf((y - m.boundingBox.y) / m.boundingBox.height, 0.0f, 1.0f);
            maya_set_param_value(1, g_xy_x); // X -> Throat Formant (U-O-A-E-I)
            maya_set_param_value(3, g_xy_y); // Y -> Tibetan Bowl Shimmer
            maya_trigger_strike(0.95f, g_pitch_ratio);
        } else {
            return;
        }
    }

    for (int s = 0; s < MAX_TOUCH_POINTS; s++) {
        if (!g_touches[s].active || g_touches[s].pointer_id == pointer_id) {
            g_touches[s].active      = 1;
            g_touches[s].pointer_id  = pointer_id;
            g_touches[s].param_index = hit_idx;
            g_touches[s].start_x     = x;
            g_touches[s].start_y     = y;
            g_touches[s].start_val   = (hit_idx < NUM_PARAMS) ? g_params[hit_idx].value : 0.0f;

            if (hit_idx < NUM_PARAMS && g_params[hit_idx].is_slider && g_params[hit_idx].bbox_w > 80.0f) {
                MayaParam* p = &g_params[hit_idx];
                float norm = clampf((x - (p->bbox_x + 76.0f)) / (p->bbox_w - 130.0f), 0.0f, 1.0f);
                maya_set_param_value(hit_idx, p->min_val + norm * (p->max_val - p->min_val));
            }
            break;
        }
    }
}

EMSCRIPTEN_KEEPALIVE
void maya_pointer_move(int pointer_id, float x, float y) {
    for (int s = 0; s < MAX_TOUCH_POINTS; s++) {
        if (g_touches[s].active && g_touches[s].pointer_id == pointer_id) {
            int idx = g_touches[s].param_index;
            if (idx == 99) {
                Clay_ElementData m = Clay_GetElementData(CLAY_ID("MandalaStage"));
                if (m.found) {
                    g_xy_x = clampf((x - m.boundingBox.x) / m.boundingBox.width, 0.0f, 1.0f);
                    g_xy_y = 1.0f - clampf((y - m.boundingBox.y) / m.boundingBox.height, 0.0f, 1.0f);
                    maya_set_param_value(1, g_xy_x);
                    maya_set_param_value(3, g_xy_y);
                }
            } else if (idx >= 0 && idx < NUM_PARAMS) {
                MayaParam* p = &g_params[idx];
                float range = p->max_val - p->min_val;
                if (p->is_slider && p->bbox_w > 80.0f) {
                    float norm = clampf((x - (p->bbox_x + 76.0f)) / (p->bbox_w - 130.0f), 0.0f, 1.0f);
                    maya_set_param_value(idx, p->min_val + norm * range);
                } else {
                    float dy = (g_touches[s].start_y - y) / 110.0f;
                    float dx = (x - g_touches[s].start_x) / 180.0f;
                    maya_set_param_value(idx, g_touches[s].start_val + (dy + dx) * range);
                }
            }
            break;
        }
    }
}

EMSCRIPTEN_KEEPALIVE
void maya_pointer_up(int pointer_id) {
    for (int s = 0; s < MAX_TOUCH_POINTS; s++) {
        if (g_touches[s].active && g_touches[s].pointer_id == pointer_id) {
            g_touches[s].active = 0;
        }
    }
}

// ============================================================================
// 5. WIDGETS + HYPNOTIC CYMATICS MANDALA VISUALIZER (NanoVG WebGL2)
// ============================================================================
static void draw_maya_knob(MayaParam* p, int is_touched) {
    float cx = p->bbox_x + p->bbox_w * 0.5f;
    float cy = p->bbox_y + p->bbox_h * 0.50f;
    float radius = fminf(p->bbox_w * 0.42f, (p->bbox_h - 30.0f) * 0.46f);
    if (radius < 11.0f) radius = 11.0f;

    draw_vector_text(p->name, cx, p->bbox_y + 7.5f, 3.9f, 6.0f, g_col_text, 1);

    float norm = (p->value - p->min_val) / (p->max_val - p->min_val);
    float a0 = 0.75f * (float)M_PI;
    float a1 = 2.25f * (float)M_PI;
    float a_val = a0 + norm * (a1 - a0);

    nvgBeginPath(g_nvg);
    nvgArc(g_nvg, cx, cy, radius, a0, a1, NVG_CW);
    nvgStrokeWidth(g_nvg, radius * 0.18f);
    nvgStrokeColor(g_nvg, g_col_panel);
    nvgLineCap(g_nvg, NVG_ROUND);
    nvgStroke(g_nvg);

    if (norm > 0.005f) {
        nvgBeginPath(g_nvg);
        nvgArc(g_nvg, cx, cy, radius, a0, a_val, NVG_CW);
        nvgStrokeWidth(g_nvg, radius * (is_touched ? 0.22f : 0.18f));
        nvgStrokeColor(g_nvg, is_touched ? g_col_alert : g_col_accent);
        nvgLineCap(g_nvg, NVG_ROUND);
        nvgStroke(g_nvg);
    }

    float body_r = radius * 0.74f;
    NVGpaint knob_grad = nvgLinearGradient(g_nvg, cx, cy - body_r, cx, cy + body_r, g_col_panel, g_col_canvas);
    nvgBeginPath(g_nvg);
    nvgCircle(g_nvg, cx, cy, body_r);
    nvgFillPaint(g_nvg, knob_grad);
    nvgFill(g_nvg);

    float dx = cx + cosf(a_val) * (body_r * 0.65f);
    float dy = cy + sinf(a_val) * (body_r * 0.65f);
    nvgBeginPath(g_nvg);
    nvgCircle(g_nvg, dx, dy, radius * 0.11f);
    nvgFillColor(g_nvg, is_touched ? g_col_alert : g_col_text);
    nvgFill(g_nvg);

    char val_buf[24];
    snprintf(val_buf, sizeof(val_buf), p->fmt, p->value);
    float pill_w = fminf(p->bbox_w - 4.0f, 54.0f);
    float pill_y = p->bbox_y + p->bbox_h - 14.0f;
    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, cx - pill_w * 0.5f, pill_y, pill_w, 13.0f, 3.0f);
    nvgFillColor(g_nvg, g_col_panel);
    nvgFill(g_nvg);
    draw_vector_text(val_buf, cx, pill_y + 6.5f, 3.7f, 5.6f, is_touched ? g_col_alert : g_col_accent, 1);
}

static void draw_maya_slider(MayaParam* p, int is_touched) {
    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, p->bbox_x, p->bbox_y, p->bbox_w, p->bbox_h, 5.0f);
    nvgFillColor(g_nvg, g_col_panel);
    nvgFill(g_nvg);

    float cy = p->bbox_y + p->bbox_h * 0.5f;
    draw_vector_text(p->name, p->bbox_x + 8.0f, cy, 4.3f, 6.6f, g_col_text, 0);

    float track_x = p->bbox_x + 76.0f;
    float track_w = fmaxf(20.0f, p->bbox_w - 130.0f);
    float norm = (p->value - p->min_val) / (p->max_val - p->min_val);
    float fill_w = norm * track_w;

    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, track_x, cy - 5.0f, track_w, 10.0f, 4.0f);
    nvgFillColor(g_nvg, g_col_canvas);
    nvgFill(g_nvg);

    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, track_x, cy - 5.0f, fill_w, 10.0f, 4.0f);
    nvgFillColor(g_nvg, is_touched ? g_col_alert : g_col_accent);
    nvgFill(g_nvg);

    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, track_x + fill_w - 5.0f, cy - 7.5f, 10.0f, 15.0f, 3.0f);
    nvgFillColor(g_nvg, g_col_text);
    nvgFill(g_nvg);

    char val_buf[16];
    snprintf(val_buf, sizeof(val_buf), "%.0f%%", norm * 100.0f);
    draw_vector_text(val_buf, p->bbox_x + p->bbox_w - 26.0f, cy, 4.3f, 6.6f, g_col_accent, 1);
}

static void draw_cymatics_mandala(float x, float y, float w, float h) {
    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, x, y, w, h, 8.0f);
    nvgFillColor(g_nvg, g_col_canvas);
    nvgFill(g_nvg);
    nvgStrokeWidth(g_nvg, 1.0f);
    nvgStrokeColor(g_nvg, g_col_panel);
    nvgStroke(g_nvg);

    float cx = x + w * 0.5f;
    float cy = y + h * 0.52f;
    float max_r = fminf(w, h) * 0.40f;

    float formant = g_params[1].value;
    float ombak   = g_params[2].value;
    float bowl    = g_params[3].value;
    float space   = g_params[4].value;
    float gain    = g_params[5].value;
    float breath  = g_params[6].value;

    if (!g_is_stopped) {
        g_phase += 0.015f + ombak * 0.008f;
        g_strike_env = 0.25f + (g_strike_env - 0.25f) * 0.985f;
    }

    // 1. Sacred Concentric Reference Rings
    for (int ring = 1; ring <= 3; ring++) {
        nvgBeginPath(g_nvg);
        nvgCircle(g_nvg, cx, cy, max_r * ((float)ring / 3.0f));
        nvgStrokeWidth(g_nvg, 1.0f);
        nvgStrokeColor(g_nvg, hex_to_nvg(g_hex_accent, 0.12f));
        nvgStroke(g_nvg);
    }

    // 2. Outer Hypnotic Cymatics Lotus (Petals governed by Formant + Tibetan Bowl Partials!)
    float petals = 3.0f + floorf(formant * 9.0f); // 3 to 12 sacred lotus petals!
    float amp_scale = g_is_stopped ? 0.15f : clampf(gain * (0.65f + g_strike_env * 0.5f), 0.1f, 1.25f);

    nvgBeginPath(g_nvg);
    for (int i = 0; i <= 240; i++) {
        float theta = ((float)i / 240.0f) * 2.0f * (float)M_PI;
        float mod1  = sinf(petals * theta + g_phase);
        float mod2  = bowl * 0.45f * cosf((petals * 2.756f) * theta - g_phase * 1.4f); // Real Tibetan bowl ratio!
        float r     = max_r * (0.58f + 0.34f * (mod1 + mod2) * amp_scale);
        float px    = cx + cosf(theta) * r;
        float py    = cy + sinf(theta) * r;
        if (i == 0) nvgMoveTo(g_nvg, px, py);
        else        nvgLineTo(g_nvg, px, py);
    }
    nvgClosePath(g_nvg);
    nvgFillColor(g_nvg, hex_to_nvg(g_hex_accent, 0.14f + space * 0.12f));
    nvgFill(g_nvg);
    nvgStrokeWidth(g_nvg, 2.2f);
    nvgStrokeColor(g_nvg, g_col_accent);
    nvgStroke(g_nvg);

    // 3. Inner Counter-Rotating Gamelan Ombak Lissajous Star
    nvgBeginPath(g_nvg);
    for (int i = 0; i <= 180; i++) {
        float t = ((float)i / 180.0f) * 2.0f * (float)M_PI;
        float r = max_r * (0.34f + 0.20f * sinf((petals + 2.0f) * t - g_phase * 1.7f) * (0.4f + breath));
        float px = cx + cosf(t + g_phase * 0.3f) * r;
        float py = cy + sinf(t + g_phase * 0.3f) * r;
        if (i == 0) nvgMoveTo(g_nvg, px, py);
        else        nvgLineTo(g_nvg, px, py);
    }
    nvgClosePath(g_nvg);
    nvgStrokeWidth(g_nvg, 1.5f);
    nvgStrokeColor(g_nvg, g_col_alert);
    nvgStroke(g_nvg);

    // 4. Interactive XY Touch Orb (X = Throat Formant, Y = Bowl Shimmer)
    float orb_x = x + g_xy_x * w;
    float orb_y = y + (1.0f - g_xy_y) * h;
    nvgBeginPath(g_nvg);
    nvgCircle(g_nvg, orb_x, orb_y, 7.0f);
    nvgFillColor(g_nvg, hex_to_nvg(g_hex_alert, 0.35f));
    nvgFill(g_nvg);
    nvgBeginPath(g_nvg);
    nvgCircle(g_nvg, orb_x, orb_y, 3.5f);
    nvgFillColor(g_nvg, g_col_text);
    nvgFill(g_nvg);

    draw_vector_text("CYMATICS MANDALA XY PAD (X: VOWEL FORMANT  Y: TIBETAN BOWL)", x + 10.0f, y + 10.0f, 3.5f, 5.4f, g_col_muted, 0);
}

// ============================================================================
// 6. CLAY FLEXBOX LAYOUT + NANOVG RENDER LOOP
// ============================================================================
static void render_frame(void) {
    if (!g_nvg) return;

    double css_w = 0, css_h = 0;
    if (emscripten_get_element_css_size(g_canvas_sel, &css_w, &css_h) == EMSCRIPTEN_RESULT_SUCCESS && css_w > 50 && css_h > 50) {
        g_css_w = (float)css_w;
        g_css_h = (float)css_h;
    }

    int fb_w = 0, fb_h = 0;
    emscripten_webgl_get_drawing_buffer_size(g_gl, &fb_w, &fb_h);
    float dpr = (g_css_w > 0 && fb_w > 0) ? ((float)fb_w / g_css_w) : 1.0f;

    glViewport(0, 0, fb_w, fb_h);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT | GL_STENCIL_BUFFER_BIT);

    Clay_SetLayoutDimensions((Clay_Dimensions){ g_css_w, g_css_h });
    Clay_BeginLayout();

    int is_narrow = (g_css_w < 620.0f);
    Clay_LayoutDirection root_dir = is_narrow ? CLAY_TOP_TO_BOTTOM : CLAY_LEFT_TO_RIGHT;

    CLAY(CLAY_ID("MayaRoot"), {
        .layout = {
            .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) },
            .layoutDirection = root_dir,
            .padding = { 10, 10, 10, 10 },
            .childGap = 12
        }
    }) {
        CLAY(CLAY_ID("MayaRack"), {
            .layout = {
                .sizing = {
                    is_narrow ? CLAY_SIZING_GROW(0) : CLAY_SIZING_FIXED(340),
                    is_narrow ? CLAY_SIZING_FIXED(190) : CLAY_SIZING_GROW(0)
                },
                .layoutDirection = CLAY_TOP_TO_BOTTOM,
                .padding = { 8, 8, 22, 8 },
                .childGap = 6
            }
        }) {
            CLAY(CLAY_ID("MayaRow1"), {
                .layout = { .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) }, .layoutDirection = CLAY_LEFT_TO_RIGHT, .childGap = 6 }
            }) {
                for (int i = 0; i < 3; i++) {
                    CLAY(CLAY_IDI("MayaParam", i), { .layout = { .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) } } }) {}
                }
            }
            CLAY(CLAY_ID("MayaRow2"), {
                .layout = { .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) }, .layoutDirection = CLAY_LEFT_TO_RIGHT, .childGap = 6 }
            }) {
                for (int i = 3; i < 6; i++) {
                    CLAY(CLAY_IDI("MayaParam", i), { .layout = { .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) } } }) {}
                }
            }
            CLAY(CLAY_IDI("MayaParam", 6), { .layout = { .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_FIXED(26) } } }) {}
        }

        CLAY(CLAY_ID("MandalaStage"), {
            .layout = { .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) } }
        }) {}
    }

    Clay_EndLayout(0.016f);

    nvgBeginFrame(g_nvg, g_css_w, g_css_h, dpr);

    nvgBeginPath(g_nvg);
    nvgRoundedRect(g_nvg, 0, 0, g_css_w, g_css_h, 8.0f);
    nvgFillColor(g_nvg, g_col_surface);
    nvgFill(g_nvg);

    Clay_ElementData rack = Clay_GetElementData(CLAY_ID("MayaRack"));
    if (rack.found) {
        nvgBeginPath(g_nvg);
        nvgRoundedRect(g_nvg, rack.boundingBox.x, rack.boundingBox.y, rack.boundingBox.width, rack.boundingBox.height, 6.0f);
        nvgFillColor(g_nvg, g_col_canvas);
        nvgFill(g_nvg);
        draw_vector_text("MAYA MANDALA - BOWL + THROAT + OMBAK", rack.boundingBox.x + 10.0f, rack.boundingBox.y + 11.0f, 3.8f, 6.0f, g_col_muted, 0);
    }

    for (int i = 0; i < NUM_PARAMS; i++) {
        Clay_ElementData data = Clay_GetElementData(CLAY_IDI("MayaParam", i));
        if (data.found) {
            MayaParam* p = &g_params[i];
            p->bbox_x = data.boundingBox.x;
            p->bbox_y = data.boundingBox.y;
            p->bbox_w = data.boundingBox.width;
            p->bbox_h = data.boundingBox.height;

            int touched = 0;
            for (int s = 0; s < MAX_TOUCH_POINTS; s++) {
                if (g_touches[s].active && g_touches[s].param_index == i) touched = 1;
            }
            if (p->is_slider) draw_maya_slider(p, touched);
            else              draw_maya_knob(p, touched);
        }
    }

    Clay_ElementData m_data = Clay_GetElementData(CLAY_ID("MandalaStage"));
    if (m_data.found) {
        draw_cymatics_mandala(m_data.boundingBox.x, m_data.boundingBox.y, m_data.boundingBox.width, m_data.boundingBox.height);
    }

    nvgEndFrame(g_nvg);
}

// ============================================================================
// 7. THEME SYNC & INITIALIZATION
// ============================================================================
EMSCRIPTEN_KEEPALIVE
void maya_apply_raga_theme(uint32_t bg_canvas, uint32_t bg_surface, uint32_t bg_panel,
                           uint32_t accent_primary, uint32_t accent_alert, uint32_t text_main) {
    g_hex_accent  = accent_primary;
    g_hex_alert   = accent_alert;
    g_hex_text    = text_main;
    g_col_canvas  = hex_to_nvg(bg_canvas, 1.0f);
    g_col_surface = hex_to_nvg(bg_surface, 1.0f);
    g_col_panel   = hex_to_nvg(bg_panel, 1.0f);
    g_col_accent  = hex_to_nvg(accent_primary, 1.0f);
    g_col_alert   = hex_to_nvg(accent_alert, 1.0f);
    g_col_text    = hex_to_nvg(text_main, 1.0f);
    g_col_muted   = hex_to_nvg(text_main, 0.55f);
}

EMSCRIPTEN_KEEPALIVE
void maya_set_canvas_size(int width, int height) {
    if (width > 50)  g_css_w = (float)width;
    if (height > 50) g_css_h = (float)height;
}

static void handle_clay_error(Clay_ErrorData errorData) {
    printf("[MayaClay] %s\n", errorData.errorText.chars);
}

EMSCRIPTEN_KEEPALIVE
int init_maya_mandala(const char* canvas_selector) {
    snprintf(g_canvas_sel, sizeof(g_canvas_sel), "%s", canvas_selector);

    EmscriptenWebGLContextAttributes attrs;
    emscripten_webgl_init_context_attributes(&attrs);
    attrs.majorVersion = 2;
    attrs.stencil = 1;
    attrs.antialias = 1;

    g_gl = emscripten_webgl_create_context(canvas_selector, &attrs);
    if (g_gl <= 0) return -1;
    emscripten_webgl_make_context_current(g_gl);

    g_nvg = nvgCreateGLES3(NVG_ANTIALIAS | NVG_STENCIL_STROKES);

    Clay_SetMaxElementCount(256);
    uint32_t min_mem = Clay_MinMemorySize();
    void* clay_mem = malloc(min_mem);
    Clay_Arena arena = Clay_CreateArenaWithCapacityAndMemory(min_mem, clay_mem);
    Clay_Initialize(arena, (Clay_Dimensions){ g_css_w, g_css_h }, (Clay_ErrorHandler){ handle_clay_error });

    maya_apply_raga_theme(0x090d16, 0x111827, 0x1e293b, 0x14b8a6, 0xf59e0b, 0xf8fafc);
    emscripten_set_main_loop(render_frame, 0, 0);
    return 0;
}