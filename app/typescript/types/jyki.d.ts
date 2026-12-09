// app/typescript/types/jyki.d.ts

export interface MasterMeterWasmExports {
    memory: WebAssembly.Memory
    meter_left_ptr(): number
    meter_right_ptr(): number
    meter_scope_ptr(): number
    meter_fft_ptr(): number
    meter_fft_bins(): number
    meter_set_mode(mode: 0 | 1): void
    meter_reset(): void
    meter_process(len: number, sampleRate: number, dtSec: number): number
    meter_bar_pct_l(): number
    meter_bar_pct_r(): number
    meter_lufs(): number
    meter_peak_l(): number
    meter_peak_r(): number
}

export interface SaanskaraSynthWasm {
    ccall(ident: string, returnType: string, argTypes: string[], args: unknown[]): number
    _imgui_set_canvas_size(w: number, h: number): void
    _imgui_apply_raga_theme(bg: number, surf: number, panel: number, accent: number, alert: number, text: number): void
    _synth_pointer_down(id: number, x: number, y: number): void
    _synth_pointer_move(id: number, x: number, y: number): void
    _synth_pointer_up(id: number): void
    _synth_set_param_value(idx: number, val: number): void
    _synth_trigger_pluck(velocity: number, pitchRatio: number): void
    _synth_stop_all(): void
    _synth_seq_set_loop_bars(bars: number): void
    _synth_seq_set_bpm(bpm: number): void
    _synth_seq_set_state(playing: number, recording: number, tick: number): void
    _synth_seq_add_note(startTick: number, dur: number, semi: number, vel: number): number
    _synth_seq_clear_notes(): void
}

export interface CrdtDeltaPayload {
    entity_type: "Project" | "Track" | "TrackClip" | "MidiClip" | "AutomationLane"
    entity_uuid?: string
    entity_id?: number
    action: "create" | "update" | "delete"
    changes: Record<string, unknown>
    hlc?: string
}

declare global {
    interface Window {
        JykiMasterBus?: {
            ensureContext(existing?: AudioContext | null): AudioContext
            connectNode(node: AudioNode): void
            readStereoSamples(): { left: Float32Array; right: Float32Array; sampleRate: number } | null
        }
        createSaanskaraSynthModule?: () => Promise<SaanskaraSynthWasm>
        createMayaMandalaModule?: () => Promise<Record<string, any>>
        saanskaraOnImGuiParamChanged?: (param: string, value: number) => void
        saanskaraOnImGuiPluck?: (velocity: number, pitchRatio: number) => void
    }
}
