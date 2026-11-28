// Types of emscripten-fs.js (the Emscripten file system the busybox.wasm
// glue contains): dynamic objects of the glue, typed loosely.
export const PATH: any;
export const PATH_FS: any;
export const MEMFS: any;
export const TTY: any;
export const FS: any;
export function UTF8ArrayToString(heapOrArray: Uint8Array | number[], idx?: number, maxBytesToRead?: number, ignoreNul?: boolean): string;
export function UTF8ToString(ptr: number, maxBytesToRead?: number, ignoreNul?: boolean): string;
export function stringToUTF8Array(str: string, heap: Uint8Array, outIdx: number, maxBytesToWrite: number): number;
export function lengthBytesUTF8(str: string): number;
export function FS_modeStringToFlags(str: string | number): number;
export function FS_getMode(canRead: boolean, canWrite: boolean): number;
export function setOutput(out: (s: string) => void, err: (s: string) => void): void;
