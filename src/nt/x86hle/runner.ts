// Standalone 32-bit x86-to-WASM Win32 HLE kernel runner.
// Designed to run directly beside NtKernel OR inside a dedicated Web Worker
// or separate-origin iframe via a typed postMessage protocol (framebuffer blits,
// structured Win32 window/control tree snapshots, stdout/stderr, input, and VFS RPC).

import type { NtKernel } from '../ntoskrnl';
import { GuestMemory } from './memory';
import { HleImportRegistry, loadPe32, type LoadedPeImage, type LoadPeOptions } from './peLoader';
import { X86Cpu } from './cpu';
import { WasmJitCache, type WasmJitStats } from './wasmJit';
import {
	Win32HleSubsystem,
	WM_CHAR,
	WM_KEYDOWN,
	WM_KEYUP,
	WM_LBUTTONDOWN,
	WM_LBUTTONUP,
	WM_MOUSEMOVE,
	type Win32HleCallbacks,
	type Win32MessageBoxEvent,
	type Win32WindowTreeSnapshot,
} from './win32Hle';

const WNDPROC_RETURN_SENTINEL = 0xf0ff_fffc;

export interface X86HleRunOptions {
	kernel: NtKernel;
	commandLine?: string;
	env?: Record<string, string>;
	stdin?: string | Uint8Array;
	memoryMb?: number;
	maxMemoryMb?: number;
	enableJit?: boolean;
	jitThreshold?: number;
	maxSteps?: number;
	loadOptions?: LoadPeOptions;
	callbacks?: Omit<Win32HleCallbacks, 'onInvokeWndProc'>;
}

export interface X86HleRunResult {
	exitCode: number;
	exited: boolean;
	stdout: string;
	stderr: string;
	steps: number;
	instructions: number;
	jitStats: WasmJitStats;
	loadedImage: LoadedPeImage;
	windowTree: Win32WindowTreeSnapshot;
	messageBoxes: Win32MessageBoxEvent[];
}

export class X86HleKernel {
	readonly kernel: NtKernel;
	readonly mem: GuestMemory;
	readonly imports: HleImportRegistry;
	readonly cpu: X86Cpu;
	readonly jit: WasmJitCache | null;
	readonly win32: Win32HleSubsystem;
	loadedImage: LoadedPeImage | null = null;
	private readonly maxSteps: number;

	constructor(options: X86HleRunOptions) {
		this.kernel = options.kernel;
		this.mem = new GuestMemory(options.memoryMb ?? 16, options.maxMemoryMb ?? 64);
		this.imports = new HleImportRegistry();
		this.cpu = new X86Cpu(this.mem);
		this.jit = (options.enableJit ?? true) ? new WasmJitCache(options.jitThreshold ?? 2) : null;
		this.maxSteps = options.maxSteps ?? 10_000_000;

		this.win32 = new Win32HleSubsystem(this.kernel, this.mem, this.imports, {
			commandLine: options.commandLine,
			env: options.env,
			stdin: options.stdin,
			callbacks: {
				...options.callbacks,
				onInvokeWndProc: (wndProc, hwnd, msg, wParam, lParam) =>
					this.invokeGuestStdcall(wndProc, [hwnd, msg, wParam, lParam]),
			},
		});
	}

	loadPe(bytes: Uint8Array, loadOptions: LoadPeOptions = {}): LoadedPeImage {
		const loaded = loadPe32(bytes, this.mem, this.imports, loadOptions);
		this.loadedImage = loaded;
		this.win32.setImageBase(loaded.loadBase);
		this.cpu.eip = loaded.entryPoint;
		this.cpu.esp = loaded.stackTop;
		this.cpu.halted = false;
		if (this.jit) this.jit.invalidateAll();
		return loaded;
	}

	async runLoaded(maxSteps = this.maxSteps): Promise<X86HleRunResult> {
		if (!this.loadedImage) {
			throw new Error('No PE32 image loaded into X86HleKernel');
		}
		let steps = 0;
		while (!this.cpu.halted && !this.win32.exited && steps < maxSteps) {
			steps++;
			if (this.mem.isHleThunk(this.cpu.eip)) {
				await this.win32.dispatch(this.cpu, this.cpu.eip);
				continue;
			}
			if (this.jit && this.jit.tryExecute(this.cpu)) {
				continue;
			}
			const res = this.cpu.step();
			if (res.kind === 'hle') {
				await this.win32.dispatch(this.cpu, res.thunkAddr);
			} else if (res.kind === 'int3' || res.kind === 'halted') {
				break;
			}
		}

		return {
			exitCode: this.win32.exitCode,
			exited: this.win32.exited,
			stdout: this.win32.stdout,
			stderr: this.win32.stderr,
			steps,
			instructions: this.cpu.instructionCount,
			jitStats: this.jit
				? this.jit.getStats()
				: { compiledBlocks: 0, jitExecutions: 0, jitInstructionsExecuted: 0 },
			loadedImage: this.loadedImage,
			windowTree: this.win32.getWindowTreeSnapshot(),
			messageBoxes: [...this.win32.messageBoxes],
		};
	}

	async runPe(bytes: Uint8Array, loadOptions: LoadPeOptions = {}, maxSteps = this.maxSteps): Promise<X86HleRunResult> {
		this.loadPe(bytes, loadOptions);
		return this.runLoaded(maxSteps);
	}

	private async invokeGuestStdcall(entryAddr: number, args: number[]): Promise<number> {
		const savedEip = this.cpu.eip;
		// Push arguments right-to-left (stdcall) and then sentinel return address
		for (let i = args.length - 1; i >= 0; i--) {
			this.cpu.push32(args[i]);
		}
		this.cpu.push32(WNDPROC_RETURN_SENTINEL);
		this.cpu.eip = entryAddr >>> 0;

		let guard = 0;
		while (!this.cpu.halted && !this.win32.exited && this.cpu.eip !== WNDPROC_RETURN_SENTINEL && guard < 1_000_000) {
			guard++;
			if (this.mem.isHleThunk(this.cpu.eip)) {
				await this.win32.dispatch(this.cpu, this.cpu.eip);
				continue;
			}
			if (this.jit && this.jit.tryExecute(this.cpu)) {
				continue;
			}
			const res = this.cpu.step();
			if (res.kind === 'hle') {
				await this.win32.dispatch(this.cpu, res.thunkAddr);
			} else if (res.kind === 'int3' || res.kind === 'halted') {
				break;
			}
		}

		const retVal = this.cpu.eax;
		this.cpu.eip = savedEip;
		return retVal;
	}

	injectKeyEvent(hwnd: number, kind: 'down' | 'up' | 'char', keyCode: number): void {
		const message = kind === 'down' ? WM_KEYDOWN : kind === 'up' ? WM_KEYUP : WM_CHAR;
		this.win32.postMessage({
			hwnd,
			message,
			wParam: keyCode >>> 0,
			lParam: 0,
			time: Date.now() >>> 0,
			ptX: 0,
			ptY: 0,
		});
	}

	injectMouseEvent(hwnd: number, kind: 'move' | 'ldown' | 'lup', x: number, y: number): void {
		const message = kind === 'move' ? WM_MOUSEMOVE : kind === 'ldown' ? WM_LBUTTONDOWN : WM_LBUTTONUP;
		const lParam = ((y & 0xffff) << 16) | (x & 0xffff);
		this.win32.postMessage({
			hwnd,
			message,
			wParam: kind === 'ldown' ? 1 : 0,
			lParam: lParam >>> 0,
			time: Date.now() >>> 0,
			ptX: x,
			ptY: y,
		});
	}

	getWindowFramebuffer(hwnd: number): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		const win = this.win32.getWindow(hwnd);
		if (!win) return null;
		return { width: win.width, height: win.height, rgba: win.framebuffer };
	}

	getWindowTreeSnapshot(): Win32WindowTreeSnapshot {
		return this.win32.getWindowTreeSnapshot();
	}
}

// -----------------------------------------------------------------------------
// Dedicated Web Worker / Separate-Origin Iframe postMessage Protocol
// -----------------------------------------------------------------------------

export type X86HleHostMessage =
	| { type: 'run-pe'; peBytes: ArrayBuffer; commandLine?: string; env?: Record<string, string> }
	| { type: 'key-event'; hwnd: number; kind: 'down' | 'up' | 'char'; keyCode: number }
	| { type: 'mouse-event'; hwnd: number; kind: 'move' | 'ldown' | 'lup'; x: number; y: number }
	| { type: 'vfs-response'; reqId: number; ok: boolean; data?: unknown; error?: string };

export type X86HleWorkerMessage =
	| { type: 'stdout'; text: string }
	| { type: 'stderr'; text: string }
	| { type: 'framebuffer'; hwnd: number; width: number; height: number; rgba: ArrayBuffer }
	| { type: 'window-tree'; tree: Win32WindowTreeSnapshot }
	| { type: 'message-box'; event: Win32MessageBoxEvent }
	| { type: 'exit'; exitCode: number; instructions: number; jitStats: WasmJitStats }
	| { type: 'error'; message: string }
	| { type: 'vfs-request'; reqId: number; op: string; args: unknown[] };

export interface X86HleMessagePortLike {
	postMessage(message: X86HleWorkerMessage, transfer?: Transferable[]): void;
	addEventListener?(type: 'message', listener: (ev: { data: X86HleHostMessage }) => void): void;
}

export function attachX86HleWorkerPort(
	port: X86HleMessagePortLike,
	kernel: NtKernel,
): (msg: X86HleHostMessage) => Promise<void> {
	let activeRunner: X86HleKernel | null = null;

	const handleMessage = async (msg: X86HleHostMessage): Promise<void> => {
		if (msg.type === 'key-event') {
			activeRunner?.injectKeyEvent(msg.hwnd, msg.kind, msg.keyCode);
			return;
		}
		if (msg.type === 'mouse-event') {
			activeRunner?.injectMouseEvent(msg.hwnd, msg.kind, msg.x, msg.y);
			return;
		}
		if (msg.type === 'run-pe') {
			try {
				activeRunner = new X86HleKernel({
					kernel,
					commandLine: msg.commandLine,
					env: msg.env,
					callbacks: {
						onStdout: (text) => port.postMessage({ type: 'stdout', text }),
						onStderr: (text) => port.postMessage({ type: 'stderr', text }),
						onWindowTreeUpdate: (tree) => port.postMessage({ type: 'window-tree', tree }),
						onMessageBox: (event) => {
							port.postMessage({ type: 'message-box', event });
							return 1;
						},
						onFramebufferUpdate: (hwnd, width, height, rgba) => {
							const copy = new Uint8ClampedArray(rgba);
							port.postMessage(
								{ type: 'framebuffer', hwnd, width, height, rgba: copy.buffer },
								[copy.buffer],
							);
						},
					},
				});
				const res = await activeRunner.runPe(new Uint8Array(msg.peBytes));
				port.postMessage({
					type: 'exit',
					exitCode: res.exitCode,
					instructions: res.instructions,
					jitStats: res.jitStats,
				});
			} catch (err) {
				port.postMessage({
					type: 'error',
					message: err instanceof Error ? err.message : String(err),
				});
			}
		}
	};

	if (port.addEventListener) {
		port.addEventListener('message', (ev) => {
			void handleMessage(ev.data);
		});
	}

	return handleMessage;
}
