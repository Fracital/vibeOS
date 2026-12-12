/* tslint:disable */
/* eslint-disable */
export function lwjglKey(code: string): number;
export class JavaVm {
  free(): void;
  [Symbol.dispose](): void;
  takeAudio(): Float32Array;
  takeOutput(): string[];
  attachLwjgl(gl: any, width: number, height: number, on_frame: Function): void;
  enableAudio(rate: number): void;
  setProperty(key: string, value: string): void;
  addLazyFile(path: string, size: number): void;
  setAudioSink(rate: number, sink: Function): void;
  closeRequested(): boolean;
  setFileProvider(provider: Function): void;
  instructionsExecuted(): number;
  constructor();
  addJar(bytes: Uint8Array, name: string): void;
  setLog(log: Function): void;
  addFile(path: string, bytes: Uint8Array): void;
  runMain(_class: string, args: string[]): void;
  addClass(bytes: Uint8Array): string;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly __wbg_javavm_free: (a: number, b: number) => void;
  readonly javavm_addClass: (a: number, b: number, c: number) => [number, number, number, number];
  readonly javavm_addFile: (a: number, b: number, c: number, d: number, e: number) => void;
  readonly javavm_addJar: (a: number, b: number, c: number, d: number, e: number) => [number, number];
  readonly javavm_addLazyFile: (a: number, b: number, c: number, d: number) => void;
  readonly javavm_attachLwjgl: (a: number, b: any, c: number, d: number, e: any) => void;
  readonly javavm_closeRequested: (a: number) => number;
  readonly javavm_enableAudio: (a: number, b: number) => void;
  readonly javavm_instructionsExecuted: (a: number) => number;
  readonly javavm_new: () => number;
  readonly javavm_runMain: (a: number, b: number, c: number, d: number, e: number) => [number, number];
  readonly javavm_setAudioSink: (a: number, b: number, c: any) => void;
  readonly javavm_setFileProvider: (a: number, b: any) => void;
  readonly javavm_setLog: (a: number, b: any) => void;
  readonly javavm_setProperty: (a: number, b: number, c: number, d: number, e: number) => void;
  readonly javavm_takeAudio: (a: number) => [number, number];
  readonly javavm_takeOutput: (a: number) => [number, number];
  readonly lwjglKey: (a: number, b: number) => number;
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_exn_store: (a: number) => void;
  readonly __externref_table_alloc: () => number;
  readonly __wbindgen_externrefs: WebAssembly.Table;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __externref_drop_slice: (a: number, b: number) => void;
  readonly __externref_table_dealloc: (a: number) => void;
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
