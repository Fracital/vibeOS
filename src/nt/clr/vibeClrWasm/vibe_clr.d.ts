/* tslint:disable */
/* eslint-disable */
export class ClrRuntime {
  free(): void;
  [Symbol.dispose](): void;
  pushInput(line: string): void;
  takeStderr(): string;
  takeStdout(): string;
  addAssembly(name: string, bytes: Uint8Array): void;
  constructor();
  run(exe: Uint8Array, path: string, args: string[]): number;
  runImage(exe: Uint8Array, path: string, args: string[], mapped: boolean): number;
  readonly instructions: number;
  readonly runMs: number;
  readonly unhandled: string | undefined;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly __wbg_clrruntime_free: (a: number, b: number) => void;
  readonly clrruntime_addAssembly: (a: number, b: number, c: number, d: number, e: number) => void;
  readonly clrruntime_instructions: (a: number) => number;
  readonly clrruntime_new: () => number;
  readonly clrruntime_pushInput: (a: number, b: number, c: number) => void;
  readonly clrruntime_run: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
  readonly clrruntime_runImage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
  readonly clrruntime_runMs: (a: number) => number;
  readonly clrruntime_takeStderr: (a: number) => [number, number];
  readonly clrruntime_takeStdout: (a: number) => [number, number];
  readonly clrruntime_unhandled: (a: number) => [number, number];
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_externrefs: WebAssembly.Table;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __externref_table_alloc: () => number;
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
