// Messages between the page and a Win32 HLE session running in its own worker
// (src/nt/x86hle/hleSessionWorker.ts, page side in src/dom/win32SessionWorker.ts).
// The worker owns the NtKernel, the CPU, both JITs and the AOT modules; the page keeps
// the DOM desktop, window chrome and per-window canvases and serves what only it has:
// the file systems, dialogs, ShellExecute, the network transport and the process list.

import type { DecodedAppSnapshot } from './appSnapshot';
import type { LiveWin32ProcessInfo } from './liberntDlls';
import type { X86HleHostMessage } from './runner';
import type { Win32CompatProfile } from './win32Hle';

export type HleSessionFsTarget = 'kernel' | 'vibe';

// requests the worker makes of the page; each answered by one 'rpc-result'
export type HleSessionRpcOp =
	| 'fs'
	| 'file-dialog'
	| 'font-dialog'
	| 'color-dialog'
	| 'shell-execute'
	| 'run-dialog'
	| 'browse-folder'
	| 'resolve-dll'
	| 'net-fetch';

export interface HleSessionInit {
	type: 'init';
	compatProfile?: Win32CompatProfile;
	// NT prefix the page found for the profile (provisioned or on disk), if any
	prefix?: string;
	// registry hives of the profile (prefixManager memoryHives), mounted into the worker's
	// own NtRegistry
	hives: Array<{ mountPoint: string; bytes: ArrayBuffer }>;
	exeName: string;
	files: Record<string, ArrayBuffer>;
	commandLine: string;
	args?: string[];
	cwd: string;
	pid: number;
	snapshot?: DecodedAppSnapshot;
	processes: LiveWin32ProcessInfo[];
	memoryMb?: number;
	maxMemoryMb?: number;
	// the page resolves DLLs the image imports but the bundle lacks (portable apps: the
	// installed folder, then the catalog)
	resolvesDlls?: boolean;
	maxWallMs: number;
}

// control actions and DOM-owned window state from the renderer (htmlRenderer.ts
// patchGuestWindow and callGuestWin32)
export interface HleSessionWindowPatch {
	type: 'win32-patch';
	hwnd: number;
	fields: Record<string, number | string | boolean>;
}

export interface HleSessionWin32Call {
	type: 'win32-call';
	method: string;
	args: Array<number | string | boolean>;
}

export interface HleSessionMenuOpen {
	type: 'menu-open';
	hwnd: number;
	hmenu: number;
	subMenu: number;
	index: number;
}

export type HleSessionHostInput = X86HleHostMessage | HleSessionWindowPatch | HleSessionWin32Call | HleSessionMenuOpen;

export type HleSessionToWorker =
	| HleSessionInit
	| { type: 'host'; msg: HleSessionHostInput }
	| { type: 'rpc-result'; id: number; ok: boolean; value?: unknown; error?: string }
	| { type: 'resize-primary'; id: number; width: number; height: number }
	| { type: 'processes'; list: LiveWin32ProcessInfo[] }
	| { type: 'stop' };

export interface HleSessionLoopExit {
	exitCode: number;
	instructions: number;
	stdout: string;
	stderr: string;
}

export type HleSessionToPage =
	| { type: 'rpc'; id: number; op: HleSessionRpcOp; args: unknown[] }
	| { type: 'loaded'; subsystem: number; is64Bit: boolean; restoredFromSnapshot: boolean; loadMs: number }
	| { type: 'window-tree'; tree: import('./win32Hle').Win32WindowTreeSnapshot }
	| { type: 'framebuffer'; hwnd: number; width: number; height: number; rgba: ArrayBuffer }
	| { type: 'audio'; sampleRate: number; channels: number; format: 'f32' | 'i16'; pcm: ArrayBuffer }
	| { type: 'stderr'; text: string }
	| { type: 'shutdown'; flags: number }
	| { type: 'message-box'; event: import('./win32Hle').Win32MessageBoxEvent }
	| { type: 'open-help'; req: import('./win32Hle').Win32HelpRequest }
	| { type: 'guest-exit'; exitCode: number; reason: 'exit-process' | 'post-quit' }
	| { type: 'loop-exit'; result: HleSessionLoopExit }
	| { type: 'error'; message: string; stage: 'boot' | 'run' }
	| { type: 'resize-done'; id: number }
	| { type: 'terminate-process'; pid: number };
