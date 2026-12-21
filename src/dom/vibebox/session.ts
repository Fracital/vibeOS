// Shared VM session interface for vibeBox (vibeDOS).
import type { VmConfig, VmStorageSlot } from './model';
import type { NetworkTelemetry } from './network';

export type VmEngine = 'vibedos';

export interface VmProcessMeta {
	cmdline?: string[];
	execPath?: string;
	cwd?: string;
}

// Binary packet emitted over port 0x51C by a real guest Win16/Win32 HWND.
// opcode: 1 = HWND_SYNC (geometry/state), 2 = HWND_DESTROY.
// flags: bit 0 = visible, bit 1 = focused, bit 2 = minimized, bit 3 = maximized.
export interface GuestHwndSyncEvent {
	opcode: 1 | 2;
	flags: number;
	hwnd: number;
	clientX: number;
	clientY: number;
	clientW: number;
	clientH: number;
}

export interface VmSessionCallbacks {
	onProgress?: (label: string, fraction: number) => void;
	onReady?: () => void;
	onError?: (msg: string) => void;
	onDiskActivity?: (drive: 'hd' | 'cd' | 'fd', kind: 'read' | 'write') => void;
	onNetActivity?: (dir: 'tx' | 'rx') => void;
	onMouseIntegration?: (enabled: boolean) => void;
	onPointerLockChange?: (locked: boolean) => void;
	onScreenSize?: (width: number, height: number, isGraphical: boolean) => void;
	onSerialChar?: (port: number, byte: number) => void;
	onFocusRequest?: () => void;
	onHostLaunchApp?: (appId: string) => void;
	onCoExecApp?: (appId: string) => void;
	onHwndSync?: (ev: GuestHwndSyncEvent) => void;
	onStopped?: () => void;
	onKilled?: () => void;
}

export interface VmSessionStats {
	running: boolean;
	paused: boolean;
	startedAt: number | null;
	uptimeMs: number;
	memoryMb: number;
	cpuCount?: number;
	engine?: VmEngine;
	net: NetworkTelemetry;
	diskReads: number;
	diskWrites: number;
}

export interface VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine: VmEngine;
	start(screenContainer: HTMLElement, callbacks?: VmSessionCallbacks, options?: { cold?: boolean }): Promise<void>;
	stop(): Promise<void>;
	pause(): Promise<void>;
	resume(): void;
	reset(): void;
	restart(): void;
	acpiShutdown(): void;
	focus(): void;
	sendCtrlAltDel(): Promise<void>;
	sendCtrlAltBackspace(): Promise<void>;
	sendScancodes(codes: number[]): Promise<void>;
	sendText(text: string): Promise<void>;
	sendSerial?(data: string): void;
	getInstructionCounter?(): number;
	getHostPid?(): number | null;
	setKeyboardEnabled(enabled: boolean): void;
	setMouseEnabled(enabled: boolean): void;
	setMouseIntegration?(enabled: boolean): void;
	lockMouse(): void;
	unlockMouse?(): void;
	isPointerLocked?(): boolean;
	setAudioMuted(muted: boolean): void;
	setCableConnected(connected: boolean): void;
	attachSecondaryDisk?(slot: VmStorageSlot | null): Promise<void>;
	setFocused(focused: boolean): void;
	setVisible(visible: boolean): void;
	setScale(mode: 'fit' | 'fill' | 'fixed', scale?: number): void;
	requestGuestResize?(width: number, height: number): void;
	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean };
	getInstance(): unknown;
	isRunning(): boolean;
	isPaused(): boolean;
	isAudioMuted(): boolean;
	isCableConnected(): boolean;
	isRemote(): boolean;
	capturePreview(): string | null;
	captureScreenshot(): string | null;
	setSeamlessMode?(enabled: boolean, onPointerNorm?: (normX: number, normY: number) => void): void;
	requestSeamlessFrame?(): { width: number; height: number; rgba: Uint8ClampedArray } | null;
	saveState(): Promise<ArrayBuffer>;
	restoreState(buf: ArrayBuffer): Promise<void>;
	getLiveDiskInfo?(): Promise<{ size: number; sectorSize: number; drive: number; readOnly: boolean } | null>;
	readLiveDisk?(offset: number, length: number): Promise<Uint8Array>;
	writeLiveDisk?(offset: number, data: Uint8Array): Promise<void>;
	getGuestFsSource?(): import('../../nt/explorer/explorerFsBridge').ExplorerFsSource | null;
	getStats(): VmSessionStats;
	destroy(): Promise<void>;
}

export const activeVmSessions = new Map<string, VmSession>();
export const runningSessions = activeVmSessions;
