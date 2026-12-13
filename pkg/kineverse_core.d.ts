/* tslint:disable */
/* eslint-disable */

export class WasmHandPipeline {
    free(): void;
    [Symbol.dispose](): void;
    constructor();
    on_hand_lost(t_sec: number): string;
    /**
     * Process 21 MediaPipe landmarks flattened as [x0, y0, z0, ..., x20, y20, z20].
     */
    process_landmarks(flat_xyz: Float32Array | number[], aspect: number, hand: string, hscore: number, t_sec: number): string;
    /**
     * Process 2 hands (each 21*3 floats). When both hands are pinching, runs the
     * dominant-intent axis-locked Zoom/Rotate coordinator; otherwise drives hand 1.
     */
    process_two_hands(flat_h1: Float32Array | number[], hand1: string, score1: number, flat_h2: Float32Array | number[], _hand2: string, score2: number, aspect: number, t_sec: number): string;
    reset(): void;
    set_sensitivity(s: number): void;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmhandpipeline_free: (a: number, b: number) => void;
    readonly kineverse_create_engine: () => number;
    readonly kineverse_create_one_euro: (a: number, b: number, c: number) => number;
    readonly kineverse_destroy_engine: (a: number) => void;
    readonly kineverse_destroy_one_euro: (a: number) => void;
    readonly kineverse_extract_features: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly kineverse_filter_point: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly kineverse_get_engine_state: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly kineverse_process_frame: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly wasmhandpipeline_new: () => number;
    readonly wasmhandpipeline_on_hand_lost: (a: number, b: number) => [number, number];
    readonly wasmhandpipeline_process_landmarks: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly wasmhandpipeline_process_two_hands: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => [number, number];
    readonly wasmhandpipeline_reset: (a: number) => void;
    readonly wasmhandpipeline_set_sensitivity: (a: number, b: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
