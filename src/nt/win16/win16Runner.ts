// Standalone 16-bit Win16 NE executable runner on Cpu16 + Win16Hle.
// Emits standard Win32WindowTreeSnapshot and RGBA framebuffer messages so
// Win32HtmlRenderer renders Win16 apps with zero renderer duplication.

import { Cpu16 } from '../../dos/cpu16';
import { DosMemory } from '../../dos/memory';
import type { X86HleHostMessage, X86HleWorkerMessage } from '../x86hle/runner';
import type { Win32WindowTreeSnapshot } from '../x86hle/win32Hle';
import { parseNeImage, type NeImage } from './neLoader';
import {
	WM16_CHAR,
	WM16_CLOSE,
	WM16_COMMAND,
	WM16_KEYDOWN,
	WM16_KEYUP,
	WM16_LBUTTONDOWN,
	WM16_LBUTTONUP,
	WM16_MBUTTONDOWN,
	WM16_MBUTTONUP,
	WM16_MOUSEMOVE,
	WM16_RBUTTONDOWN,
	WM16_RBUTTONUP,
	WM16_SIZE,
	Win16Hle,
	Win16MemoryManager,
} from './win16Hle';

export interface Win16NeRunnerOptions {
	exeName?: string;
	commandLine?: string;
	memoryMb?: number;
	onWorkerMessage?: (msg: X86HleWorkerMessage) => void;
	onDebugLog?: (msg: string) => void;
}

export interface Win16StepResult {
	instructions: number;
	waitingForMessage: boolean;
	exited: boolean;
	exitCode: number;
	error?: string;
}

export class Win16NeRunner {
	readonly memory: DosMemory;
	readonly cpu: Cpu16;
	readonly memMgr: Win16MemoryManager;
	readonly image: NeImage;
	readonly hle: Win16Hle;
	private readonly onWorkerMessage?: (msg: X86HleWorkerMessage) => void;
	private readonly onDebugLog?: (msg: string) => void;
	totalInstructions = 0;
	lastError: string | null = null;
	private stopped = false;

	constructor(neBytes: Uint8Array, options: Win16NeRunnerOptions = {}) {
		this.onWorkerMessage = options.onWorkerMessage;
		this.onDebugLog = options.onDebugLog;
		this.image = parseNeImage(neBytes);
		this.memory = new DosMemory({ memoryMb: options.memoryMb ?? 4 });
		this.cpu = new Cpu16(this.memory);
		this.memMgr = new Win16MemoryManager(this.memory);
		this.memMgr.setupProtectedMode(this.cpu);

		this.hle = new Win16Hle(this.cpu, this.memMgr, this.image, {
			onWindowTree: (tree) => {
				this.onWorkerMessage?.({ type: 'window-tree', tree });
			},
			onFramebuffer: (hwnd, width, height, rgba) => {
				const copy = new Uint8ClampedArray(rgba);
				this.onWorkerMessage?.({
					type: 'framebuffer',
					hwnd,
					width,
					height,
					rgba: copy.buffer,
				});
			},
			onMessageBox: (event) => {
				this.onWorkerMessage?.({ type: 'message-box', event });
			},
			onDebugLog: (msg) => {
				this.onDebugLog?.(msg);
			},
		});

		this.hle.loadIntoProtectedMode(
			options.exeName ?? `${this.image.moduleName || 'APP'}.EXE`,
			options.commandLine ?? '',
		);
	}

	stepFrame(maxInstructions = 250_000): Win16StepResult {
		if (this.stopped || this.hle.exited) {
			return {
				instructions: 0,
				waitingForMessage: false,
				exited: true,
				exitCode: this.hle.exitCode,
			};
		}

		// Tick any active Win16 timers and wake GetMessage if a message is queued.
		this.hle.tickTimers();
		if (this.hle.waitingForMessage) {
			this.hle.resumeIfMessageAvailable();
		}

		let executed = 0;
		while (!this.hle.exited && !this.hle.waitingForMessage && executed < maxInstructions) {
			try {
				if (!this.cpu.step()) break;
			} catch (err) {
				const msg = `Win16 CPU fault at ${this.cpu.cs.toString(16)}:${this.cpu.eip.toString(16)}: ${String(err)}`;
				this.lastError = msg;
				this.onDebugLog?.(msg);
				this.hle.exited = true;
				this.onWorkerMessage?.({ type: 'error', message: msg });
				break;
			}
			executed++;
			this.totalInstructions++;
		}

		// Flush window tree and dirty GDI framebuffers to Win32HtmlRenderer.
		this.hle.flushOutputs();

		if (this.hle.exited) {
			this.onWorkerMessage?.({
				type: 'exit',
				exitCode: this.hle.exitCode,
				instructions: this.totalInstructions,
				jitStats: {
					compiledBlocks: 0,
					jitExecutions: 0,
					jitInstructionsExecuted: 0,
				},
			});
		}

		return {
			instructions: executed,
			waitingForMessage: this.hle.waitingForMessage,
			exited: this.hle.exited,
			exitCode: this.hle.exitCode,
			error: this.lastError ?? undefined,
		};
	}

	handleHostMessage(msg: X86HleHostMessage): void {
		if (this.stopped || this.hle.exited) return;

		switch (msg.type) {
			case 'mouse-event': {
				const targetHwnd = msg.hwnd || this.hle.getPrimaryWindow()?.hwnd || 0;
				if (!targetHwnd) return;
				const lParam = (((msg.y & 0xffff) << 16) | (msg.x & 0xffff)) >>> 0;
				const wParam = (msg.buttons ?? 0) & 0xffff;
				let wm = WM16_MOUSEMOVE;
				if (msg.kind === 'ldown') wm = WM16_LBUTTONDOWN;
				else if (msg.kind === 'lup') wm = WM16_LBUTTONUP;
				else if (msg.kind === 'rdown') wm = WM16_RBUTTONDOWN;
				else if (msg.kind === 'rup') wm = WM16_RBUTTONUP;
				else if (msg.kind === 'mdown') wm = WM16_MBUTTONDOWN;
				else if (msg.kind === 'mup') wm = WM16_MBUTTONUP;
				this.hle.postMessage(targetHwnd, wm, wParam, lParam);
				break;
			}
			case 'key-event': {
				const targetHwnd = msg.hwnd || this.hle.focusHwnd || this.hle.getPrimaryWindow()?.hwnd || 0;
				if (!targetHwnd) return;
				const wm = msg.kind === 'down' ? WM16_KEYDOWN : msg.kind === 'up' ? WM16_KEYUP : WM16_CHAR;
				this.hle.postMessage(targetHwnd, wm, msg.keyCode & 0xffff, (msg.lParam ?? 1) >>> 0);
				break;
			}
			case 'command': {
				const targetHwnd = msg.hwnd || this.hle.getPrimaryWindow()?.hwnd || 0;
				if (!targetHwnd) return;
				// In Win16 WM_COMMAND: wParam = id, LOWORD(lParam) = controlHwnd, HIWORD(lParam) = notifyCode
				const notify = (msg.notifyCode ?? 0) & 0xffff;
				const ctrlHwnd = (msg.controlHwnd ?? 0) & 0xffff;
				const lParam = (((notify << 16) | ctrlHwnd) >>> 0);
				this.hle.postMessage(targetHwnd, WM16_COMMAND, msg.id & 0xffff, lParam);
				break;
			}
			case 'resize-window': {
				const win = this.hle.windows.get(msg.hwnd) ?? this.hle.getPrimaryWindow();
				if (!win) return;
				const w = Math.max(1, msg.width | 0);
				const h = Math.max(1, msg.height | 0);
				if (w !== win.clientWidth || h !== win.clientHeight) {
					win.clientWidth = w;
					win.clientHeight = h;
					win.width = w;
					win.height = h;
					win.needsPaint = true;
					this.hle.postMessage(win.hwnd, WM16_SIZE, 0, ((h & 0xffff) << 16) | (w & 0xffff));
					this.hle.treeDirty = true;
				}
				break;
			}
			case 'close-window': {
				const targetHwnd = msg.hwnd || this.hle.getPrimaryWindow()?.hwnd || 0;
				if (targetHwnd) {
					this.hle.postMessage(targetHwnd, WM16_CLOSE, 0, 0);
				}
				break;
			}
			case 'timer': {
				this.hle.tickTimers(msg.nowMs ?? Date.now());
				break;
			}
			case 'stop': {
				this.stop();
				break;
			}
			default:
				break;
		}
	}

	getWindowTreeSnapshot(): Win32WindowTreeSnapshot {
		return this.hle.getWindowTreeSnapshot();
	}

	stop(): void {
		this.stopped = true;
		this.hle.exited = true;
	}
}
