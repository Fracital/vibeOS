// Typed MessagePort protocol between the parent vibeBox VibeDosSession and the isolated vibedos-host iframe.
import type { VibeDosCpuRegs, VibeDosSplashReleaseReason } from '../../dos/vibeDosWorkerEntry';
import type { GuestWindowEra, GuestWindowInfo } from '../../dos/guestWindowSync';
import type { WispNetStats } from '../../dos/wispNet';
import type { WindowsBootSplashKind } from './osBootSplash';
import type { GuestHwndSyncEvent } from './session';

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
		url?: string;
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
	| { type: 'mic-pcm'; samples: Int16Array; sampleRate: number }
	| { type: 'audio-muted'; muted: boolean };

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
	| { type: 'audio-pcm'; pcm: ArrayBuffer; sampleRate: number }
	| { type: 'host-launch-app'; appId: string }
	| { type: 'co-exec-app'; appId: string }
	| { type: 'hwnd-sync'; event: GuestHwndSyncEvent }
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
		type: 'host-cursor';
		cursor: string;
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

export {
	VIBEDOS_MODIFIER_CODES,
	DOM_CODE_TO_SCANCODE,
	domCodeToPs2Scancodes,
} from './keyboardShortcuts';
