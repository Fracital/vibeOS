// Typed MessagePort protocol between the parent vibeBox VibeDosSession and the isolated vibedos-host iframe.
import type { VibeDosCpuRegs, VibeDosSplashReleaseReason } from '../../dos/vibeDosWorkerEntry';
import type { GuestWindowEra, GuestWindowInfo } from '../../dos/guestWindowSync';
import type { WispNetStats } from '../../dos/wispNet';
import type { WindowsBootSplashKind } from './osBootSplash';

export type { GuestWindowEra, GuestWindowInfo, VibeDosCpuRegs, VibeDosSplashReleaseReason };

export const VIBEDOS_HOST_PROTOCOL = 'vibedos-host-v1';

export type VibeDosGpuBackend = 'webgpu' | 'webgl2' | '2d';
export type VibeDosShaderMode = 'nearest' | 'linear' | 'crt';
export type VibeDosGraphicsController = 'VBoxSVGA' | 'VBoxVGA' | 'VMSVGA' | 'None';
export type VibeDosBootStage = 'bios' | 'ntldr' | 'kernel';

export interface VibeDosBootProgress {
	stage: VibeDosBootStage;
	moduleName: string | null;
	percent: number;
}

export interface VibeDosGpuInfo {
	backend: VibeDosGpuBackend;
	adapterName: string;
	vendor: string;
	architecture: string;
	maxTextureSize: number;
	shaderMode: VibeDosShaderMode;
	uploadsPerSec?: number;
	enable3d?: boolean;
	graphicsController?: VibeDosGraphicsController;
	vramMb?: number;
}

export interface VibeDosRemoteDiskMeta {
	url: string;
	totalSize: number;
	chunkSize: number;
	useParts: boolean;
	partfileFormat?: 'range' | 'start';
	initialChunks?: Array<{ index: number; data: Uint8Array }>;
}

export type VibeDosHandshakeMsg =
	| {
		type: 'hello';
		protocol: typeof VIBEDOS_HOST_PROTOCOL;
		crossOriginIsolated: boolean;
	}
	| {
		type: 'attach';
		protocol: typeof VIBEDOS_HOST_PROTOCOL;
	};

export type HostToRunnerMsg =
	| {
		type: 'boot';
		bootDrive: number;
		memoryMb: number;
		cpuCount?: number;
		vramMb?: number;
		graphicsController?: VibeDosGraphicsController;
		enable3d?: boolean;
		fdaBytes?: Uint8Array | null;
		hdaBytes?: Uint8Array | null;
		hdbBytes?: Uint8Array | null;
		hdaRemote?: VibeDosRemoteDiskMeta | null;
		stateBytes?: ArrayBuffer | null;
		// decoded <state>.aot.br: server-side precompiled guest code for the resumed state (src/dos/vmAot.ts)
		vmAotBytes?: ArrayBuffer | null;
		cyclesPerSlice?: number;
		bootTelemetry?: boolean;
		splashHold?: WindowsBootSplashKind | null;
		// guest kernel HLE (src/dos/guestKernelHle.ts, win32kHle.ts) on for this VM
		guestKernelHle?: boolean;
	}
	| { type: 'set-boot-telemetry'; enabled: boolean }
	| { type: 'watch-guest-windows'; enabled: boolean; children?: boolean; hideCursor?: boolean; intervalMs?: number }
	// the page's Windows boot splash covers the VM (kind) or is gone (null): while it covers
	// the VM the worker converts and publishes no frames
	| { type: 'set-splash-hold'; kind: WindowsBootSplashKind | null }
	| { type: 'attach-hdb'; hdbBytes: Uint8Array | null }
	| {
		type: 'http-proxy-response';
		requestId: number;
		ok: boolean;
		status?: number;
		statusText?: string;
		headers?: Record<string, string>;
		body?: Uint8Array;
		error?: string;
	}
	| {
		type: 'disk-chunk-response';
		chunkIndex: number;
		ok: boolean;
		data?: Uint8Array;
	}
	| {
		type: 'disk-chunk-prefetch';
		chunkIndex: number;
		data: Uint8Array;
	}
	| { type: 'pause' }
	| { type: 'resume' }
	| { type: 'reset' }
	| { type: 'stop' }
	| { type: 'focus' }
	| { type: 'send-scancodes'; codes: number[] }
	| { type: 'scancodes'; codes: number[] }
	| { type: 'send-text'; text: string }
	| { type: 'send-mouse'; x: number; y: number; buttons: number }
	| {
		type: 'set-input';
		keyboard?: boolean;
		mouse?: boolean;
		mouseIntegration?: boolean;
		focused?: boolean;
		visible?: boolean;
		pointerSpeed?: number;
		enhancePointerPrecision?: boolean;
		mouseSpeed?: number;
		mouseThreshold1?: number;
		mouseThreshold2?: number;
	}
	| {
		type: 'set-scale';
		mode: 'fit' | 'fill' | 'fixed';
		scale?: number;
	}
	| { type: 'request-guest-resize'; width: number; height: number }
	| { type: 'set-shader-mode'; mode: VibeDosShaderMode }
	| { type: 'set-seamless'; enabled: boolean; hostWidth?: number; hostHeight?: number }
	| { type: 'request-seamless-frame' }
	| { type: 'lock-mouse' }
	| { type: 'unlock-mouse' }
	| { type: 'get-regs'; requestId: number }
	| { type: 'capture'; requestId: number; kind: 'preview' | 'screenshot' }
	| { type: 'save-state'; requestId: number }
	| { type: 'restore-state'; requestId: number; stateBytes: ArrayBuffer }
	| { type: 'vm-disk-info'; requestId: number }
	| { type: 'vm-disk-read'; requestId: number; offset: number; length: number }
	| { type: 'vm-disk-write'; requestId: number; offset: number; data: Uint8Array }
	| { type: 'mic-pcm'; samples: Int16Array; sampleRate: number };

export type RunnerToHostMsg =
	| {
		type: 'ready';
		isShared: boolean;
		width: number;
		height: number;
		mode: number;
		gpuInfo?: VibeDosGpuInfo | null;
	}
	| {
		type: 'gpu-info';
		gpuInfo: VibeDosGpuInfo;
	}
	| {
		type: 'screen-size';
		width: number;
		height: number;
		isGraphical: boolean;
		preferredWidth?: number;
		preferredHeight?: number;
	}
	| {
		type: 'telemetry';
		instructionCount: number;
		userMicros: number;
		sysMicros: number;
		threadCount?: number;
		// count of framebuffer updates the guest published, for the FPS / MIPS overlay
		frameSeq?: number;
		// guest NIC and relay counters, once the worker has a network stack
		net?: WispNetStats;
	}
	| {
		type: 'boot-progress';
		stage: VibeDosBootStage;
		moduleName: string | null;
		percent: number;
	}
	| { type: 'splash-release'; reason: VibeDosSplashReleaseReason }
	| {
		type: 'disk-read-chunk';
		chunkIndex: number;
		prefetch?: number[];
	}
	| {
		type: 'http-proxy-request';
		requestId: number;
		method: string;
		url: string;
		headers: Record<string, string>;
		body?: Uint8Array;
	}
	| {
		type: 'regs';
		requestId: number;
		regs: VibeDosCpuRegs | null;
	}
	| {
		type: 'capture-result';
		requestId: number;
		kind: 'preview' | 'screenshot';
		dataUrl: string | null;
	}
	| {
		type: 'save-state-result';
		requestId: number;
		ok: boolean;
		stateBytes?: ArrayBuffer;
		error?: string;
	}
	| {
		type: 'restore-state-result';
		requestId: number;
		ok: boolean;
		width?: number;
		height?: number;
		error?: string;
	}
	| {
		type: 'vm-disk-info-result';
		requestId: number;
		ok: boolean;
		size?: number;
		sectorSize?: number;
		drive?: number;
		readOnly?: boolean;
		error?: string;
	}
	| {
		type: 'vm-disk-read-result';
		requestId: number;
		ok: boolean;
		data?: Uint8Array;
		error?: string;
	}
	| {
		type: 'vm-disk-write-result';
		requestId: number;
		ok: boolean;
		error?: string;
	}
	| { type: 'guest-windows'; era: GuestWindowEra | null; windows: GuestWindowInfo[] }
	| { type: 'pointer-lock'; locked: boolean }
	| { type: 'mic-demand'; active: boolean }
	| { type: 'focus-request' }
	| {
		type: 'mouse-status';
		active: boolean;
		absolute: boolean;
		rawCapture?: boolean;
		hasHardwareCursor?: boolean;
		softwareCursor?: boolean;
	}
	| {
		type: 'mouse-cursor';
		visible: boolean;
		width: number;
		height: number;
		hotX: number;
		hotY: number;
		rgba: Uint8Array | null;
	}
	| {
		type: 'seamless-frame';
		width: number;
		height: number;
		rgbaBuffer: ArrayBuffer;
	}
	| {
		type: 'seamless-pointer';
		normX: number;
		normY: number;
	}
	| {
		type: 'state';
		state: 'running' | 'paused' | 'stopped' | 'terminated';
		exitCode?: number;
		instructionCount?: number;
	}
	| {
		type: 'error';
		message: string;
	};

export function buildRemoteChunkUrl(
	baseUrl: string,
	chunkIndex: number,
	chunkSize: number,
	partfileFormat: 'range' | 'start' = 'range'
): string {
	const extMatch = baseUrl.match(/\.[^.]+(\.zst)?$/);
	const ext = extMatch ? extMatch[0] : '';
	let prefix = baseUrl.substring(0, baseUrl.length - ext.length);
	if (!prefix.endsWith('/')) prefix += '-';
	const start = chunkIndex * chunkSize;
	if (partfileFormat === 'start') {
		return `${prefix}${start}${ext}`;
	}
	const end = start + chunkSize;
	return `${prefix}${start}-${end}${ext}`;
}

export const VIBEDOS_MODIFIER_CODES: ReadonlySet<string> = new Set([
	'ShiftLeft',
	'ShiftRight',
	'ControlLeft',
	'ControlRight',
	'AltLeft',
	'AltRight',
]);

// DOM KeyboardEvent.code -> PC AT Set-1 make scancode.
// Values with high byte 0xE0 are extended keys and must be emitted as [0xE0, low] on make
// and [0xE0, low | 0x80] on break.
export const DOM_CODE_TO_SCANCODE: Readonly<Record<string, number>> = {
	Escape: 0x01,
	Digit1: 0x02,
	Digit2: 0x03,
	Digit3: 0x04,
	Digit4: 0x05,
	Digit5: 0x06,
	Digit6: 0x07,
	Digit7: 0x08,
	Digit8: 0x09,
	Digit9: 0x0a,
	Digit0: 0x0b,
	Minus: 0x0c,
	Equal: 0x0d,
	Backspace: 0x0e,
	Tab: 0x0f,
	KeyQ: 0x10,
	KeyW: 0x11,
	KeyE: 0x12,
	KeyR: 0x13,
	KeyT: 0x14,
	KeyY: 0x15,
	KeyU: 0x16,
	KeyI: 0x17,
	KeyO: 0x18,
	KeyP: 0x19,
	BracketLeft: 0x1a,
	BracketRight: 0x1b,
	Enter: 0x1c,
	NumpadEnter: 0xe01c,
	ControlLeft: 0x1d,
	ControlRight: 0xe01d,
	KeyA: 0x1e,
	KeyS: 0x1f,
	KeyD: 0x20,
	KeyF: 0x21,
	KeyG: 0x22,
	KeyH: 0x23,
	KeyJ: 0x24,
	KeyK: 0x25,
	KeyL: 0x26,
	Semicolon: 0x27,
	Quote: 0x28,
	Backquote: 0x29,
	ShiftLeft: 0x2a,
	Backslash: 0x2b,
	KeyZ: 0x2c,
	KeyX: 0x2d,
	KeyC: 0x2e,
	KeyV: 0x2f,
	KeyB: 0x30,
	KeyN: 0x31,
	KeyM: 0x32,
	Comma: 0x33,
	Period: 0x34,
	Slash: 0x35,
	ShiftRight: 0x36,
	NumpadMultiply: 0x37,
	AltLeft: 0x38,
	AltRight: 0xe038,
	Space: 0x39,
	CapsLock: 0x3a,
	F1: 0x3b,
	F2: 0x3c,
	F3: 0x3d,
	F4: 0x3e,
	F5: 0x3f,
	F6: 0x40,
	F7: 0x41,
	F8: 0x42,
	F9: 0x43,
	F10: 0x44,
	NumLock: 0x45,
	ScrollLock: 0x46,
	Home: 0xe047,
	ArrowUp: 0xe048,
	PageUp: 0xe049,
	NumpadSubtract: 0x4a,
	ArrowLeft: 0xe04b,
	ArrowRight: 0xe04d,
	NumpadAdd: 0x4e,
	End: 0xe04f,
	ArrowDown: 0xe050,
	PageDown: 0xe051,
	Insert: 0xe052,
	Delete: 0xe053,
	Numpad0: 0x52,
	Numpad1: 0x4f,
	Numpad2: 0x50,
	Numpad3: 0x51,
	Numpad4: 0x4b,
	Numpad5: 0x4c,
	Numpad6: 0x4d,
	Numpad7: 0x47,
	Numpad8: 0x48,
	Numpad9: 0x49,
	NumpadDecimal: 0x53,
	NumpadDivide: 0xe035,
	IntlBackslash: 0x56,
	F11: 0x57,
	F12: 0x58,
	ContextMenu: 0xe05d,
};

export function domCodeToPs2Scancodes(code: string, isBreak = false): number[] | null {
	const raw = DOM_CODE_TO_SCANCODE[code];
	if (raw === undefined) return null;
	const low = (raw & 0xff) | (isBreak ? 0x80 : 0);
	if ((raw & 0xff00) === 0xe000) {
		return [0xe0, low];
	}
	return [low];
}
