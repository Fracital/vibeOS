// Typed MessagePort protocol between the parent vibeBox VibeDosSession and the isolated vibedos-host iframe.
import type { VibeDosCpuRegs } from '../../dos/vibeDosWorkerEntry';

export type { VibeDosCpuRegs };

export const VIBEDOS_HOST_PROTOCOL = 'vibedos-host-v1';

export type VibeDosGpuBackend = 'webgpu' | 'webgl2' | '2d';
export type VibeDosShaderMode = 'nearest' | 'linear' | 'crt';
export type VibeDosGraphicsController = 'VBoxSVGA' | 'VBoxVGA' | 'VMSVGA' | 'None';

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
		cyclesPerSlice?: number;
	}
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
	| { type: 'send-text'; text: string }
	| { type: 'send-mouse'; x: number; y: number; buttons: number }
	| {
		type: 'set-input';
		keyboard?: boolean;
		mouse?: boolean;
		mouseIntegration?: boolean;
		focused?: boolean;
		visible?: boolean;
	}
	| {
		type: 'set-scale';
		mode: 'fit' | 'fixed';
		scale?: number;
	}
	| { type: 'set-shader-mode'; mode: VibeDosShaderMode }
	| { type: 'lock-mouse' }
	| { type: 'unlock-mouse' }
	| { type: 'get-regs'; requestId: number }
	| { type: 'capture'; requestId: number; kind: 'preview' | 'screenshot' }
	| { type: 'save-state'; requestId: number }
	| { type: 'restore-state'; requestId: number; stateBytes: ArrayBuffer };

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
	}
	| {
		type: 'telemetry';
		instructionCount: number;
		userMicros: number;
		sysMicros: number;
		threadCount?: number;
	}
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
	| { type: 'pointer-lock'; locked: boolean }
	| { type: 'mouse-status'; active: boolean; absolute: boolean }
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
