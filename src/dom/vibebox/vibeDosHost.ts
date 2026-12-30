// Isolated cross-origin host runtime for vibeDOS.
// Runs inside /vibedos-host, owns the dedicated CPU Web Worker, GPU OffscreenCanvas
// render worker, and SharedArrayBuffer framebuffer/control/disk-sync rings, and bridges
// control, telemetry, and streamed disk chunks over a MessagePort to the parent.
import type { WispNetStats } from '../../dos/wispNet';
import { computeGuestCanvasFit, getCrtDisplaySize } from './windowSizing';
import {
	CTRL_FRAME_SEQ,
	CTRL_KEY_HEAD,
	CTRL_KEY_RING_BASE,
	CTRL_KEY_RING_MASK,
	CTRL_KEY_TAIL,
	MAX_VIDEO_RGBA_BYTES,
	SHARED_CONTROL_BYTES,
	SharedControlBridge,
} from '../../dos/worker';
import {
	HostVirtualCursor,
	SubpixelDeltaAccumulator,
	computePaintedVideoRect,
	mapClientToGuestCoords,
} from '../../dos/mouseSync';
import {
	CTRL_CPU_SYS_MICROS,
	CTRL_CPU_USER_MICROS,
	CTRL_INSN_HI,
	CTRL_INSN_LO,
	DISK_SYNC_CTRL_BYTES,
	DISK_SYNC_CTRL_INTS,
	DISK_SYNC_CTRL_STATE,
	KEY_RING_HARDWARE_FLAG,
	type VibeDosRemoteDiskConfig,
	type VibeDosWorkerHostMessage,
	type VibeDosWorkerOutMessage,
} from '../../dos/vibeDosWorkerEntry';
import {
	VIBEDOS_HOST_PROTOCOL,
	type HostToRunnerMsg,
	type RunnerToHostMsg,
	type VibeDosBootStage,
	type VibeDosGpuInfo,
	type VibeDosGraphicsController,
	type VibeDosHandshakeMsg,
	type VibeDosShaderMode,
} from './vibeDosProtocol';
import { VmKeyboardTracker, isCtrlAltDelChord, sendSpacedCtrlAltDel } from './keyboardShortcuts';
import type {
	VibeDosGpuWorkerInMsg,
	VibeDosGpuWorkerOutMsg,
} from './vibeDosGpuWorker';
import { alignGuestDisplaySize, computeSeamlessDisplayGeometry } from './seamlessMode';
import type { WindowsBootSplashKind } from './osBootSplash';

const PROD_PARENT_ORIGIN = 'https://vibeos.fracit.al';
const WORKER_RUNNER_ORIGIN = 'https://vibeos.yeetahyeetah.workers.dev';
const TELEMETRY_INTERVAL_MS = 250;
const BOOT_PROGRESS_MIN_INTERVAL_MS = 120;
const GPU_INIT_TIMEOUT_MS = 3000;
const HELLO_RETRY_INTERVAL_MS = 50;
const HELLO_MAX_RETRIES = 60;
// pointer moves reach the worker at most this often (up to 250Hz / 4ms pacing)
// so input stays fluid while bounding burst traffic for legacy serial mouse guests
const MOUSE_MOVE_MIN_INTERVAL_MS = 4;

const KNOWN_BOOT_EXE_STEMS = new Set([
	'ntoskrnl',
	'ntkrnlpa',
	'ntkrnlmp',
	'ntkrpamp',
	'smss',
	'csrss',
	'winlogon',
	'services',
	'lsass',
	'svchost',
	'autochk',
	'explorer',
	'userinit',
	'spoolsv',
	'wininit',
	'logonui',
]);

const VALID_BOOT_MODULE_RE = /^[a-z0-9][a-z0-9_.-]{1,31}\.(exe|dll|sys|drv|vxd|cpl|ocx)$/;

function readU16LE(buf: Uint8Array, off: number): number {
	return buf[off] | (buf[off + 1] << 8);
}

function readU32LE(buf: Uint8Array, off: number): number {
	return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function readAsciiCString(buf: Uint8Array, off: number, maxLen: number): string {
	const end = Math.min(buf.length, off + maxLen);
	let out = '';
	for (let i = off; i < end; i++) {
		const b = buf[i];
		if (b === 0) break;
		if (b < 0x20 || b > 0x7e) return '';
		out += String.fromCharCode(b);
	}
	return out;
}

function normalizeBootModuleName(
	raw: string,
	characteristics: number,
	subsystem: number
): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const lowerFull = trimmed.toLowerCase();
	const slashIdx = Math.max(lowerFull.lastIndexOf('\\'), lowerFull.lastIndexOf('/'));
	let base = slashIdx >= 0 ? lowerFull.slice(slashIdx + 1) : lowerFull;
	if (!base) return null;

	if (base.endsWith('.pdb')) {
		const stem = base.slice(0, -4);
		if (!stem || !/[a-z]/.test(stem)) return null;
		let ext: string;
		if (KNOWN_BOOT_EXE_STEMS.has(stem)) {
			ext = '.exe';
		} else if (lowerFull.includes('\\sys\\') || lowerFull.includes('/sys/')) {
			ext = '.sys';
		} else if (lowerFull.includes('\\dll\\') || lowerFull.includes('/dll/')) {
			ext = '.dll';
		} else if (lowerFull.includes('\\exe\\') || lowerFull.includes('/exe/')) {
			ext = '.exe';
		} else if ((characteristics & 0x2000) !== 0) {
			ext = '.dll';
		} else if (subsystem === 1) {
			ext = '.sys';
		} else {
			ext = '.exe';
		}
		base = `${stem}${ext}`;
	}

	if (!VALID_BOOT_MODULE_RE.test(base)) return null;
	const dot = base.lastIndexOf('.');
	const stem = base.slice(0, dot);
	if (stem.length < 2 || !/[a-z]/.test(stem)) return null;
	return base;
}

function isFilenameChar(b: number): boolean {
	return (
		(b >= 0x41 && b <= 0x5a) ||
		(b >= 0x61 && b <= 0x7a) ||
		(b >= 0x30 && b <= 0x39) ||
		b === 0x5f ||
		b === 0x2d
	);
}

function extractPeModuleName(data: Uint8Array, mzOff: number, peOff: number): string | null {
	if (peOff + 24 > data.length) return null;
	const numSections = readU16LE(data, peOff + 6);
	const sizeOfOpt = readU16LE(data, peOff + 20);
	const characteristics = readU16LE(data, peOff + 22);
	if (numSections < 1 || numSections > 96 || sizeOfOpt < 96) return null;

	const optOff = peOff + 24;
	if (optOff + 96 > data.length) return null;
	const magic = readU16LE(data, optOff);
	const isPe32Plus = magic === 0x020b;
	if (magic !== 0x010b && !isPe32Plus) return null;

	const subsystem = optOff + 70 <= data.length ? readU16LE(data, optOff + 68) : 0;
	const numDdOff = isPe32Plus ? optOff + 108 : optOff + 92;
	const ddOff = isPe32Plus ? optOff + 112 : optOff + 96;
	if (numDdOff + 4 > data.length) return null;
	const numDd = Math.min(16, readU32LE(data, numDdOff));
	const secOff = optOff + sizeOfOpt;

	const rvaToOff = (rva: number): number => {
		if (rva === 0) return -1;
		for (let s = 0; s < numSections; s++) {
			const ent = secOff + s * 40;
			if (ent + 40 > data.length) break;
			const vSize = readU32LE(data, ent + 8);
			const vAddr = readU32LE(data, ent + 12);
			const rSize = readU32LE(data, ent + 16);
			const rPtr = readU32LE(data, ent + 20);
			const span = Math.max(vSize, rSize);
			if (rva >= vAddr && rva < vAddr + span) {
				const delta = rva - vAddr;
				if (delta < rSize && mzOff + rPtr + delta < data.length) {
					return mzOff + rPtr + delta;
				}
				return -1;
			}
		}
		if (rva < 0x1000 && mzOff + rva < data.length) {
			return mzOff + rva;
		}
		return -1;
	};

	// 1. Export Directory Name RVA (DataDirectory[0])
	if (numDd > 0 && ddOff + 8 <= data.length) {
		const expRva = readU32LE(data, ddOff);
		const expSize = readU32LE(data, ddOff + 4);
		if (expRva > 0 && expSize > 0) {
			const expOff = rvaToOff(expRva);
			if (expOff >= 0 && expOff + 16 <= data.length) {
				const nameRva = readU32LE(data, expOff + 12);
				const nameOff = rvaToOff(nameRva);
				if (nameOff >= 0) {
					const rawName = readAsciiCString(data, nameOff, 64);
					const normalized = normalizeBootModuleName(rawName, characteristics, subsystem);
					if (normalized) return normalized;
				}
			}
		}
	}

	// 2. Debug Directory CodeView NB10/RSDS .pdb path (DataDirectory[6])
	if (numDd > 6 && ddOff + 56 <= data.length) {
		const dbgRva = readU32LE(data, ddOff + 48);
		const dbgSize = readU32LE(data, ddOff + 52);
		if (dbgRva > 0 && dbgSize >= 28) {
			const dbgOff = rvaToOff(dbgRva);
			if (dbgOff >= 0) {
				const count = Math.min(8, Math.floor(dbgSize / 28));
				for (let i = 0; i < count; i++) {
					const ent = dbgOff + i * 28;
					if (ent + 28 > data.length) break;
					const dbgType = readU32LE(data, ent + 12);
					const rawSize = readU32LE(data, ent + 16);
					const rawPtr = readU32LE(data, ent + 24);
					if (dbgType === 2 && rawSize >= 20 && rawPtr > 0 && mzOff + rawPtr + 20 <= data.length) {
						const cv = mzOff + rawPtr;
						let pathOff = -1;
						// NB10 (Windows 2000 / NT4)
						if (
							data[cv] === 0x4e &&
							data[cv + 1] === 0x42 &&
							data[cv + 2] === 0x31 &&
							data[cv + 3] === 0x30
						) {
							pathOff = cv + 16;
						} else if (
							// RSDS (Windows XP and newer)
							data[cv] === 0x52 &&
							data[cv + 1] === 0x53 &&
							data[cv + 2] === 0x44 &&
							data[cv + 3] === 0x53
						) {
							pathOff = cv + 24;
						}
						if (pathOff >= 0 && pathOff < data.length) {
							const pdbPath = readAsciiCString(data, pathOff, 160);
							const normalized = normalizeBootModuleName(pdbPath, characteristics, subsystem);
							if (normalized) return normalized;
						}
					}
				}
			}
		}
	}

	return null;
}

// Fast zero-extra-IO sniffer for PE/NE/LE headers and ASCII module names inside disk chunks.
export function sniffBootModuleNames(data: Uint8Array): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const record = (name: string | null): void => {
		if (!name || seen.has(name)) return;
		seen.add(name);
		found.push(name);
	};

	// Pass 1: sector-aligned MZ headers (512 iterations per 256 KiB chunk).
	for (let off = 0; off + 0x40 <= data.length; off += 512) {
		if (data[off] !== 0x4d || data[off + 1] !== 0x5a) continue;
		const lfanew = readU32LE(data, off + 0x3c);
		if (lfanew < 0x40 || lfanew > 0x1000) continue;
		const hdr = off + lfanew;
		if (hdr + 4 > data.length) continue;

		if (
			data[hdr] === 0x50 &&
			data[hdr + 1] === 0x45 &&
			data[hdr + 2] === 0x00 &&
			data[hdr + 3] === 0x00
		) {
			record(extractPeModuleName(data, off, hdr));
		} else if (data[hdr] === 0x4e && data[hdr + 1] === 0x45 && hdr + 0x28 <= data.length) {
			// NE (16-bit Windows executable/DLL)
			const neFlags = readU16LE(data, hdr + 0x0c);
			const resNameOff = readU16LE(data, hdr + 0x26);
			const namePos = hdr + resNameOff;
			if (resNameOff > 0 && namePos + 2 < data.length) {
				const len = data[namePos];
				if (len >= 2 && len <= 32 && namePos + 1 + len <= data.length) {
					let raw = '';
					for (let i = 0; i < len; i++) {
						const ch = data[namePos + 1 + i];
						if (ch < 0x20 || ch > 0x7e) {
							raw = '';
							break;
						}
						raw += String.fromCharCode(ch);
					}
					if (raw) {
						const ext = (neFlags & 0x8000) !== 0 ? '.dll' : '.exe';
						record(normalizeBootModuleName(`${raw}${ext}`, neFlags & 0x8000 ? 0x2000 : 0, 0));
					}
				}
			}
		} else if (data[hdr] === 0x4c && data[hdr + 1] === 0x45 && hdr + 0x5c <= data.length) {
			// LE (Win9x VxD)
			const resNameOff = readU32LE(data, hdr + 0x58);
			const namePos = hdr + resNameOff;
			if (resNameOff > 0 && resNameOff < 0x4000 && namePos + 2 < data.length) {
				const len = data[namePos];
				if (len >= 2 && len <= 32 && namePos + 1 + len <= data.length) {
					let raw = '';
					for (let i = 0; i < len; i++) {
						const ch = data[namePos + 1 + i];
						if (ch < 0x20 || ch > 0x7e) {
							raw = '';
							break;
						}
						raw += String.fromCharCode(ch);
					}
					if (raw) {
						record(normalizeBootModuleName(`${raw}.vxd`, 0, 1));
					}
				}
			}
		}
	}

	if (found.length > 0) return found;

	// Pass 2: lightweight ASCII *.sys / *.dll / *.exe fallback for NTLDR / MFT / boot-list buffers.
	const maxFallback = 4;
	const limit = data.length - 4;
	for (let i = 2; i < limit && found.length < maxFallback; i++) {
		if (data[i] !== 0x2e) continue;
		const c1 = data[i + 1] | 0x20;
		const c2 = data[i + 2] | 0x20;
		const c3 = data[i + 3] | 0x20;
		let ext: string | null = null;
		if (c1 === 0x73 && c2 === 0x79 && c3 === 0x73) ext = '.sys';
		else if (c1 === 0x64 && c2 === 0x6c && c3 === 0x6c) ext = '.dll';
		else if (c1 === 0x65 && c2 === 0x78 && c3 === 0x65) ext = '.exe';
		if (!ext) continue;

		// Ensure extension ends at a non-filename delimiter.
		if (i + 4 < data.length) {
			const next = data[i + 4];
			if (isFilenameChar(next) || next === 0x2e) continue;
		}

		let start = i - 1;
		const minStart = Math.max(0, i - 24);
		while (start >= minStart && isFilenameChar(data[start])) {
			start--;
		}
		start++;
		const stemLen = i - start;
		if (stemLen < 2 || stemLen > 24) continue;
		if (start > 0) {
			const prev = data[start - 1];
			// Reject mid-word hits preceded by punctuation like '.'
			if (prev === 0x2e) continue;
		}
		let stem = '';
		for (let j = start; j < i; j++) {
			stem += String.fromCharCode(data[j]);
		}
		record(normalizeBootModuleName(`${stem}${ext}`, 0, 0));
		i += 4;
	}

	return found;
}

// Measures filled 0xDB full-block columns (0..80) on the bottom NTLDR text-mode progress bar row.
export function measureNtldrProgressBarCols(
	rgba: Uint8ClampedArray,
	width: number,
	height: number
): number {
	if (width !== 720 || height !== 400 || rgba.length < 720 * 400 * 4) return 0;
	const cellW = 9;
	const cellH = 16;
	let bestCols = 0;

	// Win2K / NT NTLDR draws the 0xDB progress bar near the bottom rows (rows 21..24).
	for (let row = 21; row <= 24; row++) {
		const baseY = row * cellH;
		let solidCols = 0;
		for (let col = 0; col < 80; col++) {
			const baseX = col * cellW;
			let isSolidBlock = true;
			const sampleCoords = [
				[baseX + 2, baseY + 2],
				[baseX + 6, baseY + 2],
				[baseX + 2, baseY + 13],
				[baseX + 6, baseY + 13],
			];
			for (let s = 0; s < sampleCoords.length; s++) {
				const idx = (sampleCoords[s][1] * width + sampleCoords[s][0]) * 4;
				const r = rgba[idx];
				const g = rgba[idx + 1];
				const b = rgba[idx + 2];
				if (
					r < 160 ||
					g < 160 ||
					b < 160 ||
					Math.abs(r - g) > 30 ||
					Math.abs(g - b) > 30
				) {
					isSolidBlock = false;
					break;
				}
			}
			if (isSolidBlock) solidCols++;
		}
		if (solidCols > bestCols) bestCols = solidCols;
	}
	return bestCols;
}

const SHIFTED_CHARS = new Set('~!@#$%^&*()_+{}|:"<>?ABCDEFGHIJKLMNOPQRSTUVWXYZ');

interface PixelCursorBitmap {
	dataUrl: string;
	width: number;
	height: number;
	hotX: number;
	hotY: number;
}

// user32.dll GROUP_CURSOR 100 of the XP guest (IDC_ARROW, the classic arrow 95 to XP share) and
// aero_arrow.cur of the Tiny 7 guest; tooling/extract-windows-boot-assets.mjs writes both
const CLASSIC_ARROW_CURSOR: PixelCursorBitmap = {
	dataUrl: '/vibedos-boot/cursor-xp-arrow.png',
	width: 32,
	height: 32,
	hotX: 10,
	hotY: 10,
};
const AERO_ARROW_CURSOR: PixelCursorBitmap = {
	dataUrl: '/vibedos-boot/cursor-aero-arrow.png',
	width: 32,
	height: 32,
	hotX: 0,
	hotY: 0,
};
// XP's system cursors from its user32.dll (tooling/extract-windows-boot-assets.mjs cursors):
// 32x32 each, drawn around (10, 10) except the pen
const XP_SYSTEM_CURSOR_HOT: Readonly<Record<string, [number, number]>> = {
	arrow: [10, 10],
	ibeam: [10, 10],
	wait: [10, 10],
	cross: [10, 10],
	uparrow: [10, 10],
	sizenwse: [10, 10],
	sizenesw: [10, 10],
	sizewe: [10, 10],
	sizens: [10, 10],
	sizeall: [10, 10],
	no: [10, 10],
	appstarting: [10, 10],
	help: [10, 10],
	nwpen: [5, 5],
	hand: [10, 10],
};

// one system cursor in public/vibedos-boot/cursors-<set>/cursors.json: the png (name + '.png'
// when absent) and its hot spot; an animated one is a strip of `frames` images left to right,
// shown in `sequence` order for `rates` jiffies (1/60 s) per step
interface GuestCursorEntry {
	file?: string;
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	frames?: number;
	sequence?: number[];
	rates?: number[];
}

interface AtomicsWaitAsyncResult {
	async: boolean;
	value: Promise<string> | string;
}

interface AtomicsWithWaitAsync extends Atomics {
	waitAsync?: (
		typedArray: Int32Array,
		index: number,
		value: number
	) => AtomicsWaitAsyncResult;
}

interface PointerLockTarget {
	requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void> | void;
}

function getAtomicsWaitAsync(): AtomicsWithWaitAsync['waitAsync'] {
	const atomicsApi: AtomicsWithWaitAsync = Atomics;
	return typeof atomicsApi.waitAsync === 'function' ? atomicsApi.waitAsync : undefined;
}

function assertNever(value: never): void {
	void value;
}

function isFiniteNumberArray(value: unknown): value is number[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item));
}

function parseGuestCursorSet(raw: unknown): Record<string, GuestCursorEntry> | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const out: Record<string, GuestCursorEntry> = {};
	for (const [name, entry] of Object.entries(raw)) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
		const rec = entry as Record<string, unknown>;
		if (
			typeof rec.width !== 'number' ||
			typeof rec.height !== 'number' ||
			typeof rec.hotX !== 'number' ||
			typeof rec.hotY !== 'number' ||
			rec.width <= 0 ||
			rec.height <= 0
		) {
			continue;
		}
		const parsed: GuestCursorEntry = {
			width: rec.width,
			height: rec.height,
			hotX: rec.hotX,
			hotY: rec.hotY,
		};
		if (typeof rec.file === 'string' && rec.file.length > 0) parsed.file = rec.file;
		if (typeof rec.frames === 'number' && rec.frames > 0) parsed.frames = rec.frames;
		if (isFiniteNumberArray(rec.sequence)) parsed.sequence = rec.sequence;
		if (isFiniteNumberArray(rec.rates)) parsed.rates = rec.rates;
		out[name] = parsed;
	}
	return out;
}

// a guest that paints its own cursor gets this long to have it learned before the fallback
// arrow shows, so two cursors never sit on top of each other
const FALLBACK_CURSOR_DELAY_MS = 700;
// largest cursor image browsers accept in CSS cursor: url() (Chromium and Firefox cap it at 128
// CSS px); a bigger one stays on the DOM element
const CSS_CURSOR_MAX = 128;

let cursorScratchCanvas: HTMLCanvasElement | null = null;

export function hasVisibleCursorPixels(rgba: Uint8Array | Uint8ClampedArray | null | undefined): boolean {
	if (!rgba || rgba.length < 4 || (rgba.length & 3) !== 0) return false;
	const pixelCount = rgba.length >>> 2;
	let visible = 0;
	let maxAlpha = 0;
	let firstR = 0;
	let firstG = 0;
	let firstB = 0;
	let firstA = 0;
	let hasVariance = false;
	for (let p = 0; p < pixelCount; p++) {
		const i = p << 2;
		const r = rgba[i];
		const g = rgba[i + 1];
		const b = rgba[i + 2];
		const a = rgba[i + 3];
		if (a > maxAlpha) maxAlpha = a;
		if (a >= 16) {
			visible++;
		}
		if (p === 0) {
			firstR = r;
			firstG = g;
			firstB = b;
			firstA = a;
		} else if (!hasVariance && (r !== firstR || g !== firstG || b !== firstB || a !== firstA)) {
			hasVariance = true;
		}
	}
	if (visible === 0 || maxAlpha < 16) return false;
	// Only reject empty/transparent masks or solid single-color dummy fills; keep Aero, Win10, and
	// Win11 antialiased cursors with drop shadows, gradients, high opacity, and >48 colors.
	if (pixelCount >= 256 && visible === pixelCount && !hasVariance) {
		return false;
	}
	return true;
}

export interface VibeDosCanvasCursorPolicyInput {
	live: boolean;
	over: boolean;
	locked: boolean;
	guestRawCapture: boolean;
	hostDomCursorActive: boolean;
	guestMouseActive: boolean;
	guestSoftwareCursor: boolean;
	guestHasHardwareCursor: boolean;
	guestCursorHidden: boolean;
	hasSystemCursor: boolean;
	hasPickedBitmap: boolean;
	cssCursor: string | null;
}

export interface VibeDosCanvasCursorPolicyResult {
	allowGuestHide: boolean;
	showDom: boolean;
	showOverlay: boolean;
	guestDrawsOwn: boolean;
	cursor: string;
	hideHostCursor: boolean;
}

export function computeVibeDosCanvasCursorPolicy(
	input: VibeDosCanvasCursorPolicyInput
): VibeDosCanvasCursorPolicyResult {
	// Only honor guest-requested cursor hiding while under Pointer Lock / raw capture;
	// outside Pointer Lock (e.g. XP SPI_SETMOUSEVANISH or transient gCursorLevel < 0),
	// hiding the host DOM cursor leaves the user with an invisible mouse.
	const allowGuestHide = input.locked || input.guestRawCapture;
	const effectiveHasBitmap = !(allowGuestHide && input.guestCursorHidden && input.hasSystemCursor) && input.hasPickedBitmap;
	const showDom = input.live && input.hostDomCursorActive && input.over && effectiveHasBitmap;
	// Only suppress the host cursor for guest-drawn cursors when the guest actually paints
	// a software cursor into the framebuffer (never when softwareCursor is false, e.g. XP
	// on Bochs VBE or trapped win32k pointer).
	const guestDrawsOwn =
		input.live &&
		input.over &&
		!effectiveHasBitmap &&
		input.guestMouseActive &&
		input.guestSoftwareCursor &&
		!input.guestHasHardwareCursor;
	// Never show a virtual DOM cursor overlay in normal mouse-integration mode: only use the
	// virtual overlay during explicit desktop Pointer Lock (locked && !guestRawCapture), where
	// the browser hides the OS cursor. Never return cursor: 'none' outside explicit Pointer Lock.
	// Keep the guest CSS cursor across pointerleave/blur while live so hovering the bottom
	// statusbar chin or re-entering the iframe never flashes or sticks on host OS 'default'.
	// Only reset to 'default' when paused/stopped or when no valid CSS cursor is available.
	const showOverlay = showDom && input.locked && !input.guestRawCapture;
	const canApplyCss = input.live && input.hostDomCursorActive && effectiveHasBitmap && !input.locked;
	const effectiveCss = canApplyCss ? input.cssCursor : null;
	// Hide the host DOM cursor when locked or when the guest is actively painting its own
	// software cursor into the framebuffer with no host bitmap yet, preventing duplicate cursors.
	const cursor = showOverlay
		? 'none'
		: (effectiveCss ?? (input.locked || guestDrawsOwn ? 'none' : 'default'));
	return {
		allowGuestHide,
		showDom,
		showOverlay,
		guestDrawsOwn,
		cursor,
		hideHostCursor: cursor === 'none',
	};
}

function hashCursorRgba(rgba: Uint8Array | Uint8ClampedArray): number {
	let h = 2166136261;
	for (let i = 0; i < rgba.byteLength; i++) {
		h ^= rgba[i];
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

function rgbaToPngDataUrl(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): string {
	if (!hasVisibleCursorPixels(rgba)) return '';
	if (!cursorScratchCanvas) {
		cursorScratchCanvas = document.createElement('canvas');
	}
	cursorScratchCanvas.width = width;
	cursorScratchCanvas.height = height;
	const ctx = cursorScratchCanvas.getContext('2d');
	if (!ctx) return '';
	ctx.imageSmoothingEnabled = false;
	const img = ctx.createImageData(width, height);
	const byteLen = Math.min(img.data.length, rgba.length);
	img.data.set(rgba.subarray(0, byteLen));
	ctx.putImageData(img, 0, 0);
	return cursorScratchCanvas.toDataURL('image/png');
}

// Map single ASCII character to PC AT Set-1 scancode for sendText()
const CHAR_TO_SCANCODE: Readonly<Record<string, number>> = {
	'\r': 0x1c,
	'\n': 0x1c,
	'\b': 0x0e,
	'\t': 0x0f,
	' ': 0x39,
	'1': 0x02,
	'!': 0x02,
	'2': 0x03,
	'@': 0x03,
	'3': 0x04,
	'#': 0x04,
	'4': 0x05,
	$: 0x05,
	'5': 0x06,
	'%': 0x06,
	'6': 0x07,
	'^': 0x07,
	'7': 0x08,
	'&': 0x08,
	'8': 0x09,
	'*': 0x09,
	'9': 0x0a,
	'(': 0x0a,
	'0': 0x0b,
	')': 0x0b,
	'-': 0x0c,
	_: 0x0c,
	'=': 0x0d,
	'+': 0x0d,
	q: 0x10,
	w: 0x11,
	e: 0x12,
	r: 0x13,
	t: 0x14,
	y: 0x15,
	u: 0x16,
	i: 0x17,
	o: 0x18,
	p: 0x19,
	'[': 0x1a,
	'{': 0x1a,
	']': 0x1b,
	'}': 0x1b,
	a: 0x1e,
	s: 0x1f,
	d: 0x20,
	f: 0x21,
	g: 0x22,
	h: 0x23,
	j: 0x24,
	k: 0x25,
	l: 0x26,
	';': 0x27,
	':': 0x27,
	"'": 0x28,
	'"': 0x28,
	'`': 0x29,
	'~': 0x29,
	'\\': 0x2b,
	'|': 0x2b,
	z: 0x2c,
	x: 0x2d,
	c: 0x2e,
	v: 0x2f,
	b: 0x30,
	n: 0x31,
	m: 0x32,
	',': 0x33,
	'<': 0x33,
	'.': 0x34,
	'>': 0x34,
	'/': 0x35,
	'?': 0x35,
};

function isAllowedParentOrigin(origin: string): boolean {
	if (!origin || origin === 'null') return false;
	if (
		origin === PROD_PARENT_ORIGIN ||
		origin === WORKER_RUNNER_ORIGIN ||
		origin === location.origin
	) {
		return true;
	}
	try {
		const parsed = new URL(origin);
		if (
			parsed.protocol === 'https:' &&
			(parsed.hostname.endsWith('.fracit.al') || parsed.hostname.endsWith('.yeetahyeetah.workers.dev'))
		) {
			return true;
		}
		return (
			(parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
			(parsed.protocol === 'http:' || parsed.protocol === 'https:')
		);
	} catch {
		return false;
	}
}

class VibeDosHostApp {
	private readonly container: HTMLElement;
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D | null = null;
	private imageData: ImageData | null = null;
	private imageDataU32: Uint32Array | null = null;
	private imageDataValid = false;

	private port: MessagePort | null = null;
	private helloRetryTimer: ReturnType<typeof setInterval> | null = null;
	private worker: Worker | null = null;
	private gpuWorker: Worker | null = null;
	private gpuInitTimer: ReturnType<typeof setTimeout> | null = null;
	private gpuInfo: VibeDosGpuInfo | null = null;
	private shaderMode: VibeDosShaderMode = 'nearest';
	private graphicsController: VibeDosGraphicsController = 'VBoxSVGA';
	private enable3d = true;
	private vramMb = 8;
	private canvasTransferred = false;
	private gpuActive = false;
	private gpuReady = false;
	private guestWindowWatch: Extract<HostToRunnerMsg, { type: 'watch-guest-windows' }> | null = null;
	private pendingCaptures = new Map<number, { kind: 'preview' | 'screenshot' }>();
	private onCanvasPointerEnter: ((event: PointerEvent) => void) | null = null;
	private onCanvasPointerLeave: ((event: PointerEvent) => void) | null = null;
	private onCanvasPointerMove: ((event: PointerEvent) => void) | null = null;
	private onCanvasPointerDown: ((event: PointerEvent) => void) | null = null;
	private onCanvasPointerUp: ((event: PointerEvent) => void) | null = null;
	private onCanvasPointerCancel: ((event: PointerEvent) => void) | null = null;
	private onCanvasContextMenu: ((event: MouseEvent) => void) | null = null;
	// fraction of a wheel notch carried to the next wheel event (trackpads send small deltas)
	private wheelRemainder = 0;
	private lastWheelTime = 0;

	private sharedBridge: SharedControlBridge | null = null;
	private sharedVideoU32: Uint32Array | null = null;
	private diskSyncCtrlBuffer: SharedArrayBuffer | null = null;
	private diskSyncDataBuffer: SharedArrayBuffer | null = null;
	private diskSyncCtrl: Int32Array | null = null;
	private diskSyncData: Uint8Array | null = null;

	private pendingWorkerFrame: {
		width: number;
		height: number;
		imageData?: ImageData;
		rgba?: Uint8ClampedArray;
	} | null = null;
	private pendingMouseMove: { x: number; y: number; buttons: number } | null = null;
	private lastFrameSeq = 0;
	private telemetryTimer: ReturnType<typeof setInterval> | null = null;
	private lastTelemetrySentMs = 0;

	private running = false;
	private paused = false;
	private focused = true;
	private visible = true;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private mouseIntegration = true;
	private guestMouseActive = false;
	private guestRawCapture = false;
	private guestHasHardwareCursor = false;
	private guestSoftwareCursor = false;
	private hostDomCursorActive = true;
	private pointerInsideVideo = false;
	private pointerInsideContainer = false;
	private guestCursorBitmap: PixelCursorBitmap | null = null;
	// the guest's own software cursor shape, learned in the CPU worker (guestCursorSprite.ts)
	private guestSpriteBitmap: PixelCursorBitmap | null = null;
	private readonly guestSpriteUrls = new Map<number, string>();
	// the era's default arrow from the guest's own system files, drawn when the guest gives no
	// shape at all: XP on the Bochs display has no hardware cursor and paints none into the
	// framebuffer, which left no cursor on screen
	private fallbackCursor: PixelCursorBitmap = CLASSIC_ARROW_CURSOR;
	private isProtectedModeWindows = false;
	// the system cursor the guest shows, read from its window manager (XP), and whether the guest
	// hides its cursor (show count below 0)
	private guestSystemCursor: PixelCursorBitmap | null = null;
	private lastValidGuestCursor: PixelCursorBitmap | null = null;
	private guestCursorHidden = false;
	// cursors-<set>/cursors.json per image set, loaded on first use, and the animated system
	// cursor being played (frames cut from its strip, one CSS cursor per step)
	private readonly guestCursorSets = new Map<string, Record<string, GuestCursorEntry> | null>();
	private guestCursorShapeMsg: { set: string; name: string | null; hidden: boolean } | null = null;
	private guestCursorAnim: { key: string; frames: PixelCursorBitmap[]; step: number; timer: number } | null = null;
	// Win16 and 9x cursor images by guest handle and bitmap signature (see 'guest-cursor-image')
	private readonly guestCursorImageUrls = new Map<string, string>();
	private fallbackCursorReady = false;
	private fallbackCursorTimer = 0;
	// guest cursor shapes as CSS cursor values, scaled to the guest's pixel scale on screen
	private readonly cssCursorCache = new Map<string, string | null>();
	private activeCursorHotX = 0;
	private activeCursorHotY = 0;
	private virtualCursorEl: HTMLDivElement | null = null;
	private virtualCursorImg: HTMLImageElement | null = null;
	private domCursorVisible = false;
	private lastPointerClientX = -1;
	private lastPointerClientY = -1;
	private canvasRectCache: DOMRect | null = null;
	private paintedRectCache: {
		rect: DOMRect;
		w: number;
		h: number;
		width: number;
		height: number;
	} | null = null;
	private lastViewportFitKey = '';
	private lastAppliedCursor = '';
	private lastSentHostCssCursor = '';
	private lastCursorHiddenClass: boolean | null = null;
	private lastGuestCursorActiveClass: boolean | null = null;
	private lastSentPointerInside: boolean | null = null;
	private lastSentHostCursor: boolean | null = null;
	private lastMouseSendMs = 0;
	private mouseFlushTimer: ReturnType<typeof setTimeout> | null = null;
	private frameWaitToken = 0;
	private frameRafPending = false;
	private workerFrameRafPending = false;
	private hostPresentCount = 0;
	private hostPresentWindowStart = 0;
	private hostPresentWindowCount = 0;
	private workerFrameSeq = 0;
	private readonly virtualCursor = new HostVirtualCursor(720, 400);
	private scaleMode: 'fit' | 'fill' | 'fixed' = 'fit';
	private fixedScale = 1;
	private seamlessMode = false;
	private seamlessHostWidth = 0;
	private seamlessHostHeight = 0;
	private pendingGuestResize: { width: number; height: number } | null = null;
	private pendingGuestResizeTimer = 0;
	private lastSeamlessPointerSentMs = 0;
	private lastSeamlessReply = '';
	private nativeWidth = 720;
	private nativeHeight = 400;
	private containerResizeObserver: ResizeObserver | null = null;

	private instructionCount = 0;
	private netStats: WispNetStats | undefined;
	private cpuUserMicros = 0;
	private cpuSystemMicros = 0;

	private bootTelemetryEnabled = false;
	private audioMuted = true;
	// the page's boot splash over the VM, forwarded to the worker (see 'set-splash-hold')
	private splashHoldKind: WindowsBootSplashKind | null = null;
	private bootStage: VibeDosBootStage = 'bios';
	private bootPercent = 0;
	private bootModuleName: string | null = null;
	private bootSeenModules = new Set<string>();
	private bootDiskChunksSeen = 0;
	private lastBootProgressSentKey = '';
	private lastBootProgressSentMs = 0;

	private readonly keyTracker = new VmKeyboardTracker();
	private mouseSynced = false;
	private guestMouseX = 360;
	private guestMouseY = 200;
	private lastMouseButtons = 0;
	private readonly lockedDelta = new SubpixelDeltaAccumulator();

	constructor() {
		const container = document.getElementById('screen_container');
		const canvas = document.getElementById('screen_canvas');
		if (!(container instanceof HTMLElement) || !(canvas instanceof HTMLCanvasElement)) {
			throw new Error('vibeDOS host page is missing #screen_container or #screen_canvas');
		}

		// Do not call canvas.getContext('2d') here: transferControlToOffscreen()
		// throws InvalidStateError if a rendering context was already acquired.
		this.container = container;
		this.canvas = canvas;
		if (this.canvas.tabIndex < 0) {
			this.canvas.tabIndex = 0;
		}
		this.canvas.width = this.nativeWidth;
		this.canvas.height = this.nativeHeight;
		this.canvas.style.imageRendering = this.shaderMode === 'nearest' ? 'pixelated' : 'auto';
		this.canvas.style.objectFit = 'contain';
		// touch drags must reach the guest as pointer moves, not scroll or zoom the page
		this.canvas.style.touchAction = 'none';

		this.installHostCursorStyles();
		this.updateCanvasCursor();
		this.applyViewportFit();
		this.attachDomListeners();
		this.startHandshake();
	}

	// Enforce cursor inheritance and zero cursor-reversion spots inside the isolated host document.
	private installHostCursorStyles(): void {
		if (!document.head || document.getElementById('vibedos-host-cursor-style')) return;
		const style = document.createElement('style');
		style.id = 'vibedos-host-cursor-style';
		style.textContent = [
			'html, body, #screen_container, #screen_container *, #screen_canvas { user-select: none !important; -webkit-user-select: none !important; }',
			'#screen_container > *, #screen_container * { cursor: inherit !important; }',
			'#screen_container.cursor-hidden, #screen_container.cursor-hidden *, .vibebox-guest-cursor-active, .vibebox-guest-cursor-active * { cursor: none !important; }',
		].join('\n');
		document.head.appendChild(style);
	}

	private postToGpuWorker(msg: VibeDosGpuWorkerInMsg, transfer?: Transferable[]): void {
		if (!this.gpuWorker) return;
		if (transfer && transfer.length > 0) {
			this.gpuWorker.postMessage(msg, transfer);
		} else {
			this.gpuWorker.postMessage(msg);
		}
	}

	private ensureFallback2dContext(): CanvasRenderingContext2D | null {
		if (this.canvasTransferred) return null;
		if (!this.ctx) {
			const ctx =
				this.canvas.getContext('2d', { alpha: false, desynchronized: true }) ??
				this.canvas.getContext('2d', { alpha: false });
			if (!ctx) return null;
			ctx.imageSmoothingEnabled = false;
			this.ctx = ctx;
		}
		if (!this.imageData) {
			this.imageData = this.ctx.createImageData(this.nativeWidth, this.nativeHeight);
			this.imageDataU32 = new Uint32Array(this.imageData.data.buffer);
			this.imageDataValid = false;
		}
		return this.ctx;
	}

	private clearGpuInitTimer(): void {
		if (this.gpuInitTimer !== null) {
			clearTimeout(this.gpuInitTimer);
			this.gpuInitTimer = null;
		}
	}

	private bindCanvasListeners(canvas: HTMLCanvasElement): void {
		if (this.onCanvasPointerEnter) canvas.addEventListener('pointerenter', this.onCanvasPointerEnter);
		if (this.onCanvasPointerLeave) canvas.addEventListener('pointerleave', this.onCanvasPointerLeave);
		if (this.onCanvasPointerMove) canvas.addEventListener('pointermove', this.onCanvasPointerMove);
		if (this.onCanvasPointerDown) canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
		if (this.onCanvasPointerUp) canvas.addEventListener('pointerup', this.onCanvasPointerUp);
		if (this.onCanvasPointerCancel) canvas.addEventListener('pointercancel', this.onCanvasPointerCancel);
		if (this.onCanvasContextMenu) canvas.addEventListener('contextmenu', this.onCanvasContextMenu);
	}

	private replaceTransferredCanvas(): void {
		if (!this.canvasTransferred) return;
		const oldCanvas = this.canvas;
		const fresh = document.createElement('canvas');
		fresh.id = 'screen_canvas';
		fresh.tabIndex = 0;
		fresh.width = Math.max(1, this.nativeWidth);
		fresh.height = Math.max(1, this.nativeHeight);
		fresh.style.display = 'block';
		fresh.style.background = '#000000';
		fresh.style.outline = 'none';
		fresh.style.objectFit = 'contain';
		fresh.style.imageRendering = this.shaderMode === 'nearest' ? 'pixelated' : 'auto';
		fresh.dataset.shaderMode = this.shaderMode;
		if (oldCanvas.parentNode) {
			oldCanvas.parentNode.replaceChild(fresh, oldCanvas);
		} else {
			this.container.appendChild(fresh);
		}
		this.canvas = fresh;
		this.canvasRectCache = null;
		this.paintedRectCache = null;
		this.lastViewportFitKey = '';
		this.lastAppliedCursor = '';
		fresh.style.touchAction = 'none';
		this.canvasTransferred = false;
		this.ctx = null;
		this.imageData = null;
		this.imageDataU32 = null;
		this.imageDataValid = false;
		this.pointerInsideVideo = false;
		this.bindCanvasListeners(fresh);
		this.updateCanvasCursor();
		this.applyViewportFit();
	}

	private createFallback2dGpuInfo(): VibeDosGpuInfo {
		return {
			backend: '2d',
			adapterName: 'Canvas 2D (Main Thread)',
			vendor: 'Browser',
			architecture: 'Software',
			maxTextureSize: 4096,
			shaderMode: this.shaderMode,
			enable3d: false,
			graphicsController: this.graphicsController,
			vramMb: this.vramMb,
		};
	}

	private syncCanvasGpuDataset(gpuInfo: VibeDosGpuInfo): void {
		this.canvas.dataset.gpuBackend = gpuInfo.backend;
		this.canvas.dataset.shaderMode = gpuInfo.shaderMode;
		this.canvas.dataset.graphicsController = this.graphicsController;
		this.canvas.dataset.enable3d = String(Boolean(gpuInfo.enable3d));
	}

	private resetGuestCursorState(): void {
		this.stopGuestCursorAnim();
		this.clearFallbackCursorTimer();
		this.hideVirtualCursor();
		this.guestMouseActive = false;
		this.guestRawCapture = false;
		this.guestHasHardwareCursor = false;
		this.guestSoftwareCursor = false;
		this.guestCursorBitmap = null;
		this.guestSpriteBitmap = null;
		this.guestSpriteUrls.clear();
		this.guestSystemCursor = null;
		this.guestCursorShapeMsg = null;
		this.guestCursorImageUrls.clear();
		this.guestCursorHidden = false;
		this.fallbackCursorReady = false;
	}

	private forwardGuestWindowWatch(): void {
		if (!this.worker || !this.guestWindowWatch || !this.guestWindowWatch.enabled) return;
		this.postToWorker(this.guestWindowWatch);
	}

	private fallbackToMainThread2d(reason: string): void {
		console.warn('[vibeDOS] Switching to main-thread 2D canvas fallback:', reason);
		this.clearGpuInitTimer();
		this.rejectPendingCaptures();
		this.gpuActive = false;
		this.gpuReady = false;
		if (this.gpuWorker) {
			try {
				this.gpuWorker.postMessage({ type: 'stop' } satisfies VibeDosGpuWorkerInMsg);
			} catch {
				// Ignore teardown postMessage errors.
			}
			this.gpuWorker.terminate();
			this.gpuWorker = null;
		}
		this.replaceTransferredCanvas();
		this.gpuInfo = this.createFallback2dGpuInfo();
		this.syncCanvasGpuDataset(this.gpuInfo);
		this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
		if (this.worker) {
			this.lastFrameSeq = 0;
			this.startLoop();
		}
	}

	private setupGpuWorker(
		controlBuffer: SharedArrayBuffer,
		videoBuffer: SharedArrayBuffer
	): boolean {
		if (this.gpuWorker) {
			this.gpuActive = true;
			this.postToGpuWorker({
				type: 'rebind',
				controlBuffer,
				videoBuffer,
				enable3d: this.enable3d,
				graphicsController: this.graphicsController,
				vramMb: this.vramMb,
			});
			this.postToGpuWorker({ type: 'set-shader-mode', mode: this.shaderMode });
			this.syncGpuActiveState();
			if (this.gpuInfo) {
				this.gpuInfo = {
					...this.gpuInfo,
					enable3d: this.enable3d && (this.gpuInfo.backend === 'webgpu' || this.gpuInfo.backend === 'webgl2'),
					graphicsController: this.graphicsController,
					vramMb: this.vramMb,
				};
				this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
			}
			return true;
		}
		if (this.canvasTransferred || typeof this.canvas.transferControlToOffscreen !== 'function') {
			return false;
		}
		try {
			// Construct the worker before transferring canvas control so a synchronous Worker
			// construction error never neuters the main-thread canvas.
			// Keep new URL(...) inline inside new Worker(...) so Vite bundles vibeDosGpuWorker.ts as JS.
			const gpuWorker = new Worker(new URL('./vibeDosGpuWorker.ts', import.meta.url), {
				type: 'module',
			});
			const offscreen = this.canvas.transferControlToOffscreen();
			this.canvasTransferred = true;
			this.gpuWorker = gpuWorker;
			this.gpuActive = true;
			this.gpuReady = false;

			gpuWorker.onmessage = (ev: MessageEvent<VibeDosGpuWorkerOutMsg>): void => {
				if (this.gpuWorker !== gpuWorker) return;
				this.handleGpuWorkerMessage(ev.data);
			};

			gpuWorker.onerror = (ev: ErrorEvent): void => {
				if (this.gpuWorker !== gpuWorker) return;
				ev.preventDefault();
				this.fallbackToMainThread2d(ev.message || 'GPU worker error');
			};

			gpuWorker.onmessageerror = (): void => {
				if (this.gpuWorker !== gpuWorker) return;
				this.fallbackToMainThread2d('GPU worker message deserialization error');
			};

			this.clearGpuInitTimer();
			this.gpuInitTimer = setTimeout(() => {
				if (this.gpuWorker === gpuWorker && !this.gpuReady) {
					this.fallbackToMainThread2d('GPU worker initialization timed out');
				}
			}, GPU_INIT_TIMEOUT_MS);

			this.postToGpuWorker(
				{
					type: 'init',
					canvas: offscreen,
					controlBuffer,
					videoBuffer,
					shaderMode: this.shaderMode,
					enable3d: this.enable3d,
					graphicsController: this.graphicsController,
					vramMb: this.vramMb,
				},
				[offscreen]
			);
			this.syncGpuActiveState();
			return true;
		} catch (error) {
			this.fallbackToMainThread2d(error instanceof Error ? error.message : String(error));
			return false;
		}
	}

	private handleGpuWorkerMessage(msg: VibeDosGpuWorkerOutMsg): void {
		if (!msg || typeof msg !== 'object') return;
		switch (msg.type) {
			case 'ready': {
				this.clearGpuInitTimer();
				this.gpuReady = true;
				this.gpuInfo = {
					...msg.gpuInfo,
					enable3d: this.enable3d && (msg.backend === 'webgpu' || msg.backend === 'webgl2'),
					graphicsController: this.graphicsController,
					vramMb: this.vramMb,
				};
				this.syncCanvasGpuDataset(this.gpuInfo);
				console.info(
					`[vibeDOS] GPU render worker ready (${msg.backend}: ${this.gpuInfo.adapterName}, ${this.graphicsController}, ${this.vramMb} MB VRAM)`
				);
				this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
				return;
			}

			case 'gpu-info': {
				this.gpuInfo = {
					...msg.gpuInfo,
					enable3d: this.enable3d && (msg.gpuInfo.backend === 'webgpu' || msg.gpuInfo.backend === 'webgl2'),
					graphicsController: this.graphicsController,
					vramMb: this.vramMb,
				};
				this.syncCanvasGpuDataset(this.gpuInfo);
				this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
				return;
			}

			case 'resize': {
				this.handleNativeResize(msg.width, msg.height);
				return;
			}

			case 'capture-result': {
				const pending = this.pendingCaptures.get(msg.reqId);
				if (!pending) return;
				this.pendingCaptures.delete(msg.reqId);
				this.postToParent({
					type: 'capture-result',
					requestId: msg.reqId,
					kind: pending.kind,
					dataUrl: msg.dataUrl,
				});
				return;
			}

			case 'error': {
				this.fallbackToMainThread2d(msg.message || 'GPU worker reported an error');
				return;
			}

			default: {
				assertNever(msg);
				return;
			}
		}
	}

	private syncGpuActiveState(): void {
		if (!this.gpuWorker || !this.gpuActive) return;
		this.postToGpuWorker({
			type: 'set-active',
			active: this.running && !this.paused && this.visible && !document.hidden,
		});
	}

	private rejectPendingCaptures(): void {
		for (const [reqId, pending] of this.pendingCaptures) {
			this.postToParent({
				type: 'capture-result',
				requestId: reqId,
				kind: pending.kind,
				dataUrl: null,
			});
		}
		this.pendingCaptures.clear();
	}

	private shutdownGpuWorker(): void {
		this.clearGpuInitTimer();
		this.rejectPendingCaptures();
		this.gpuActive = false;
		this.gpuReady = false;
		this.gpuInfo = null;
		if (this.gpuWorker) {
			try {
				this.gpuWorker.postMessage({ type: 'stop' } satisfies VibeDosGpuWorkerInMsg);
			} catch {
				// Ignore teardown postMessage errors.
			}
			this.gpuWorker.terminate();
			this.gpuWorker = null;
		}
	}

	private postToParent(msg: RunnerToHostMsg, transfer?: Transferable[]): void {
		if (!this.port) return;
		try {
			if (transfer && transfer.length > 0) {
				this.port.postMessage(msg, transfer);
			} else {
				this.port.postMessage(msg);
			}
		} catch {
			// Ignore MessagePort errors during teardown.
		}
	}

	private postToWorker(msg: VibeDosWorkerHostMessage, transfer?: Transferable[]): void {
		if (!this.worker) return;
		if (transfer && transfer.length > 0) {
			this.worker.postMessage(msg, transfer);
		} else {
			this.worker.postMessage(msg);
		}
	}

	private clearHelloRetry(): void {
		if (this.helloRetryTimer !== null) {
			clearInterval(this.helloRetryTimer);
			this.helloRetryTimer = null;
		}
	}

	private startHandshake(): void {
		window.addEventListener('message', (event: MessageEvent) => {
			if (event.source !== window.parent) return;
			if (!isAllowedParentOrigin(event.origin)) return;
			const data = event.data as VibeDosHandshakeMsg | null;
			if (!data || data.protocol !== VIBEDOS_HOST_PROTOCOL || data.type !== 'attach') return;
			const attachedPort = event.ports[0];
			if (!attachedPort) return;
			this.clearHelloRetry();
			this.attachPort(attachedPort);
		});

		const sendHello = (): void => {
			if (!window.parent || window.parent === window || this.port) return;
			const hello: VibeDosHandshakeMsg = {
				type: 'hello',
				protocol: VIBEDOS_HOST_PROTOCOL,
				crossOriginIsolated: Boolean(self.crossOriginIsolated),
			};
			try {
				window.parent.postMessage(hello, '*');
			} catch {
				// Ignore if parent window is already closing.
			}
		};

		if (window.parent && window.parent !== window) {
			sendHello();
			let attempts = 0;
			this.helloRetryTimer = setInterval(() => {
				attempts++;
				if (this.port || attempts >= HELLO_MAX_RETRIES) {
					this.clearHelloRetry();
					return;
				}
				sendHello();
			}, HELLO_RETRY_INTERVAL_MS);
		}
	}

	private attachPort(port: MessagePort): void {
		if (this.port) {
			this.port.onmessage = null;
			try {
				this.port.close();
			} catch {
				// Ignore close errors.
			}
		}
		this.port = port;
		port.onmessage = (ev: MessageEvent<HostToRunnerMsg>) => {
			this.handleHostMessage(ev.data);
		};
		port.start();
	}

	private handleHostMessage(msg: HostToRunnerMsg): void {
		if (!msg || typeof msg !== 'object') return;

		switch (msg.type) {
			case 'boot': {
				this.resetBootTelemetry(Boolean(msg.bootTelemetry));
				this.splashHoldKind = msg.splashHold ?? null;
				this.bootWorker(msg);
				return;
			}

			case 'set-splash-hold': {
				this.splashHoldKind = msg.kind ?? null;
				if (this.worker) this.postToWorker({ type: 'splash-hold', kind: this.splashHoldKind });
				return;
			}

			case 'watch-guest-windows': {
				this.guestWindowWatch = msg.enabled ? msg : null;
				if (this.worker) this.postToWorker(msg);
				return;
			}

			case 'set-boot-telemetry': {
				if (msg.enabled) {
					if (!this.bootTelemetryEnabled) {
						this.resetBootTelemetry(true);
					}
				} else {
					this.bootTelemetryEnabled = false;
					this.bootSeenModules.clear();
				}
				return;
			}

			case 'attach-hdb': {
				if (!this.worker) return;
				const transfer: Transferable[] = msg.hdbBytes ? [msg.hdbBytes.buffer] : [];
				this.postToWorker({ type: 'attach-hdb', hdbBytes: msg.hdbBytes ?? null }, transfer);
				return;
			}

			case 'http-proxy-response': {
				if (!this.worker) return;
				const transfer: Transferable[] = msg.body ? [msg.body.buffer] : [];
				this.postToWorker(msg, transfer);
				return;
			}

			case 'disk-chunk-response': {
				this.handleDiskChunkResponse(msg);
				return;
			}

			case 'disk-chunk-prefetch': {
				if (!this.worker) return;
				if (this.bootTelemetryEnabled && msg.data) {
					this.sniffBootDiskChunk(msg.data);
				}
				this.postToWorker(
					{ type: 'disk-chunk-prefetch', chunkIndex: msg.chunkIndex, data: msg.data },
					[msg.data.buffer]
				);
				return;
			}

			case 'mic-pcm': {
				if (!this.worker || !(msg.samples instanceof Int16Array) || msg.samples.length === 0) return;
				this.postToWorker(
					{ type: 'mic-pcm', samples: msg.samples, sampleRate: msg.sampleRate },
					[msg.samples.buffer]
				);
				return;
			}

			case 'audio-muted': {
				this.audioMuted = Boolean(msg.muted);
				if (this.worker) this.postToWorker({ type: 'audio-muted', muted: this.audioMuted });
				return;
			}

			case 'pause': {
				if (!this.worker || this.paused) return;
				this.releaseAllHeldKeys();
				this.releaseHeldMouseButtons();
				this.stopGuestCursorAnim();
				this.paused = true;
				this.running = false;
				this.updateCanvasCursor();
				this.syncGpuActiveState();
				this.postToWorker({ type: 'pause' });
				return;
			}

			case 'resume': {
				if (!this.worker) return;
				this.paused = false;
				this.running = true;
				if (this.guestCursorShapeMsg) this.applyGuestCursorShape();
				this.updateCanvasCursor();
				this.syncGpuActiveState();
				this.postToWorker({ type: 'resume' });
				this.resumeFallbackDisplayIfVisible();
				return;
			}

			case 'reset': {
				if (!this.worker) return;
				this.clearHeldInputState();
				this.resetGuestCursorState();
				this.lastFrameSeq = 0;
				this.pendingWorkerFrame = null;
				this.instructionCount = 0;
				this.cpuUserMicros = 0;
				this.cpuSystemMicros = 0;
				if (this.bootTelemetryEnabled) {
					this.resetBootTelemetry(true);
				}
				this.paused = false;
				this.running = true;
				this.resetMouseSync();
				this.syncHostCursorState();
				if (this.gpuActive) {
					this.postToGpuWorker({ type: 'reset' });
					this.syncGpuActiveState();
				}
				this.postToWorker({ type: 'reset' });
				this.lastSentHostCursor = null;
				this.postHostCursorState();
				this.forwardPendingGuestResize();
				this.forwardGuestWindowWatch();
				return;
			}

			case 'stop': {
				this.stopLoop();
				this.terminateWorker();
				this.running = false;
				this.paused = false;
				this.updateCanvasCursor();
				this.postToParent({ type: 'state', state: 'stopped' });
				return;
			}

			case 'focus': {
				this.focused = true;
				window.focus();
				this.canvas.focus({ preventScroll: true });
				return;
			}

			case 'send-scancodes':
			case 'scancodes': {
				if (!this.worker || !msg.codes.length) return;
				this.pushScancodeSequence(msg.codes, true);
				return;
			}

			case 'send-text': {
				if (!this.worker || !msg.text) return;
				const seq: number[] = [];
				for (const ch of msg.text) {
					const scancode = CHAR_TO_SCANCODE[ch.toLowerCase()];
					if (scancode !== undefined) {
						const needsShift = SHIFTED_CHARS.has(ch);
						if (needsShift) seq.push(0x2a);
						seq.push(scancode & 0xff, (scancode & 0xff) | 0x80);
						if (needsShift) seq.push(0xaa);
					} else {
						const ascii = ch === '\n' ? 0x0d : ch.charCodeAt(0) & 0xff;
						this.pushBiosKey(0, ascii, true);
					}
				}
				if (seq.length > 0) {
					this.pushScancodeSequence(seq, true);
				}
				return;
			}

			case 'send-mouse': {
				this.cancelPendingMouseMoveFlush();
				const maxX = Math.max(0, this.nativeWidth - 1);
				const maxY = Math.max(0, this.nativeHeight - 1);
				const tx = Math.max(0, Math.min(maxX, Math.round(msg.x)));
				const ty = Math.max(0, Math.min(maxY, Math.round(msg.y)));
				this.mouseSynced = true;
				this.guestMouseX = tx;
				this.guestMouseY = ty;
				this.pushMouse(tx, ty, msg.buttons);
				return;
			}

			case 'set-input': {
				if (typeof msg.keyboard === 'boolean') {
					this.keyboardEnabled = msg.keyboard;
					if (!this.keyboardEnabled) this.releaseAllHeldKeys();
				}
				if (typeof msg.mouse === 'boolean') {
					this.mouseEnabled = msg.mouse;
					if (!this.mouseEnabled) this.releaseHeldMouseButtons();
					this.syncHostCursorState();
				}
				if (
					typeof msg.pointerSpeed === 'number' ||
					typeof msg.enhancePointerPrecision === 'boolean' ||
					typeof msg.mouseSpeed === 'number' ||
					typeof msg.mouseThreshold1 === 'number' ||
					typeof msg.mouseThreshold2 === 'number'
				) {
					this.virtualCursor.setSettings({
						pointerSpeed: msg.pointerSpeed,
						enhancePointerPrecision: msg.enhancePointerPrecision,
						mouseSpeed: msg.mouseSpeed,
						threshold1: msg.mouseThreshold1,
						threshold2: msg.mouseThreshold2,
					});
				}
				if (typeof msg.mouseIntegration === 'boolean') {
					this.mouseIntegration = msg.mouseIntegration;
					if (this.mouseIntegration) {
						this.unlockMouse();
						this.resetMouseSync();
					} else {
						this.unlockMouse();
						this.lockedDelta.reset();
						this.pointerInsideVideo = false;
					}
					this.syncHostCursorState();
				}
				if (typeof msg.focused === 'boolean') {
					this.focused = msg.focused;
					if (!this.focused) this.releaseAllHeldKeys();
				}
				if (typeof msg.visible === 'boolean') {
					this.visible = msg.visible;
					if (!this.visible) {
						this.releaseAllHeldKeys();
						this.releaseHeldMouseButtons();
					}
					this.syncGpuActiveState();
					// the 2D fallback skips frames while hidden: draw the latest one on return
					this.resumeFallbackDisplayIfVisible();
				}
				return;
			}

			case 'set-scale': {
				this.scaleMode =
					msg.mode === 'fixed' ? 'fixed' : msg.mode === 'fill' ? 'fill' : 'fit';
				if (msg.mode === 'fixed' && typeof msg.scale === 'number' && msg.scale > 0) {
					this.fixedScale = msg.scale;
				}
				this.applyViewportFit();
				return;
			}

			case 'request-guest-resize': {
				const aligned = alignGuestDisplaySize(msg.width, msg.height);
				if (aligned) {
					const immediate = Boolean((msg as { immediate?: boolean }).immediate);
					if (aligned.width === this.nativeWidth && aligned.height === this.nativeHeight) {
						if (this.pendingGuestResizeTimer) {
							clearTimeout(this.pendingGuestResizeTimer);
							this.pendingGuestResizeTimer = 0;
						}
						this.pendingGuestResize = null;
						return;
					}
					if (
						!immediate &&
						this.pendingGuestResize &&
						this.pendingGuestResize.width === aligned.width &&
						this.pendingGuestResize.height === aligned.height
					) {
						return;
					}
					this.pendingGuestResize = aligned;
					if (this.pendingGuestResizeTimer) {
						clearTimeout(this.pendingGuestResizeTimer);
						this.pendingGuestResizeTimer = 0;
					}
					if (immediate) {
						this.forwardPendingGuestResize();
					} else {
						this.pendingGuestResizeTimer = window.setTimeout(() => {
							this.pendingGuestResizeTimer = 0;
							this.forwardPendingGuestResize();
						}, 180);
					}
				}
				return;
			}

			case 'set-seamless': {
				this.seamlessMode = Boolean(msg.enabled);
				// Always invalidate the cached frame key so the next request-seamless-frame
				// delivers a fresh framebuffer even if the guest has not repainted since boot.
				this.lastSeamlessReply = '';
				if (
					this.seamlessMode &&
					typeof msg.hostWidth === 'number' &&
					msg.hostWidth > 0 &&
					typeof msg.hostHeight === 'number' &&
					msg.hostHeight > 0
				) {
					this.seamlessHostWidth = Math.round(msg.hostWidth);
					this.seamlessHostHeight = Math.round(msg.hostHeight);
				} else if (!this.seamlessMode) {
					this.seamlessHostWidth = 0;
					this.seamlessHostHeight = 0;
				}
				const bg = '#000000';
				document.documentElement.style.background = bg;
				document.body.style.background = bg;
				this.container.style.background = bg;
				this.canvas.style.background = bg;
				this.applyViewportFit();
				return;
			}

			case 'request-seamless-frame': {
				if (!this.port) return;
				const w = Number.isFinite(this.nativeWidth) ? Math.max(0, Math.floor(this.nativeWidth)) : 0;
				const h = Number.isFinite(this.nativeHeight) ? Math.max(0, Math.floor(this.nativeHeight)) : 0;
				const byteLen = w * h * 4;
				const replyEmpty = (): void => {
					try {
						const empty = new ArrayBuffer(0);
						this.port?.postMessage(
							{
								type: 'seamless-frame',
								width: 0,
								height: 0,
								rgbaBuffer: empty,
							} satisfies RunnerToHostMsg,
							[empty]
						);
					} catch {
						// Ignore closed port during teardown.
					}
				};
				if (w <= 0 || h <= 0) {
					replyEmpty();
					return;
				}
				// an unchanged screen needs no 3 MiB copy: the parent keeps its last frame
				const frameKey = this.sharedBridge?.isShared
					? `${w}x${h}:${this.sharedBridge.readFrameMeta().seq}`
					: '';
				if (frameKey && frameKey === this.lastSeamlessReply) {
					replyEmpty();
					return;
				}
				this.lastSeamlessReply = frameKey;
				let src: Uint8Array | Uint8ClampedArray | null = null;
				if (this.sharedBridge && this.sharedBridge.videoBytes.byteLength >= byteLen) {
					src = this.sharedBridge.videoBytes.subarray(0, byteLen);
				} else if (
					this.imageData &&
					this.imageData.width === w &&
					this.imageData.height === h &&
					this.imageData.data.byteLength >= byteLen
				) {
					src = this.imageData.data;
				} else if (this.ctx && !this.canvasTransferred) {
					try {
						src = this.ctx.getImageData(0, 0, w, h).data;
					} catch {
						src = null;
					}
				}
				if (!src) {
					replyEmpty();
					return;
				}
				const copy = new Uint8Array(byteLen);
				copy.set(src.subarray(0, byteLen));
				try {
					this.port.postMessage(
						{
							type: 'seamless-frame',
							width: w,
							height: h,
							rgbaBuffer: copy.buffer,
						} satisfies RunnerToHostMsg,
						[copy.buffer]
					);
				} catch {
					// Ignore closed port during teardown.
				}
				return;
			}

			case 'set-shader-mode': {
				const nextMode: VibeDosShaderMode =
					msg.mode === 'linear' || msg.mode === 'crt' ? msg.mode : 'nearest';
				this.shaderMode = nextMode;
				this.canvas.dataset.shaderMode = nextMode;
				this.canvas.style.imageRendering = nextMode === 'nearest' ? 'pixelated' : 'auto';
				if (this.gpuWorker) {
					this.postToGpuWorker({ type: 'set-shader-mode', mode: nextMode });
				} else {
					if (this.ctx) {
						this.ctx.imageSmoothingEnabled = nextMode !== 'nearest';
					}
					if (this.gpuInfo) {
						this.gpuInfo = { ...this.gpuInfo, shaderMode: nextMode };
						this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
					}
				}
				return;
			}

			case 'lock-mouse': {
				this.lockMouse();
				return;
			}

			case 'unlock-mouse': {
				this.unlockMouse();
				return;
			}

			case 'get-regs': {
				if (!this.worker) {
					this.postToParent({ type: 'regs', requestId: msg.requestId, regs: null });
					return;
				}
				this.postToWorker({ type: 'get-regs', requestId: msg.requestId });
				return;
			}

			case 'vm-disk-info': {
				if (!this.worker) {
					this.postToParent({
						type: 'vm-disk-info-result',
						requestId: msg.requestId,
						ok: false,
						error: 'vibeDOS worker is not running.',
					});
					return;
				}
				this.postToWorker({ type: 'vm-disk-info', requestId: msg.requestId });
				return;
			}

			case 'vm-disk-read': {
				if (!this.worker) {
					this.postToParent({
						type: 'vm-disk-read-result',
						requestId: msg.requestId,
						ok: false,
						error: 'vibeDOS worker is not running.',
					});
					return;
				}
				this.postToWorker({
					type: 'vm-disk-read',
					requestId: msg.requestId,
					offset: msg.offset,
					length: msg.length,
				});
				return;
			}

			case 'vm-disk-write': {
				if (!this.worker) {
					this.postToParent({
						type: 'vm-disk-write-result',
						requestId: msg.requestId,
						ok: false,
						error: 'vibeDOS worker is not running.',
					});
					return;
				}
				const transfer: Transferable[] = msg.data.byteLength > 0 ? [msg.data.buffer] : [];
				this.postToWorker(
					{
						type: 'vm-disk-write',
						requestId: msg.requestId,
						offset: msg.offset,
						data: msg.data,
					},
					transfer
				);
				return;
			}

			case 'capture': {
				if (this.gpuWorker && this.canvasTransferred) {
					this.pendingCaptures.set(msg.requestId, { kind: msg.kind });
					this.postToGpuWorker({ type: 'capture', reqId: msg.requestId, kind: msg.kind });
					return;
				}
				let dataUrl: string | null = null;
				try {
					dataUrl = this.canvas.toDataURL('image/png');
				} catch {
					dataUrl = null;
				}
				this.postToParent({
					type: 'capture-result',
					requestId: msg.requestId,
					kind: msg.kind,
					dataUrl,
				});
				return;
			}

			case 'save-state': {
				if (!this.worker) {
					this.postToParent({
						type: 'save-state-result',
						requestId: msg.requestId,
						ok: false,
						error: 'vibeDOS worker is not running.',
					});
					return;
				}
				this.postToWorker({ type: 'save-state', requestId: msg.requestId });
				return;
			}

			case 'restore-state': {
				if (!this.worker) {
					this.postToParent({
						type: 'restore-state-result',
						requestId: msg.requestId,
						ok: false,
						error: 'vibeDOS worker is not running.',
					});
					return;
				}
				this.clearHeldInputState();
				this.resetGuestCursorState();
				this.resetMouseSync();
				this.syncHostCursorState();
				this.postToWorker(
					{ type: 'restore-state', requestId: msg.requestId, stateBytes: msg.stateBytes },
					[msg.stateBytes]
				);
				return;
			}

			default: {
				assertNever(msg);
				return;
			}
		}
	}

	private terminateWorker(): void {
		this.clearHeldInputState();
		this.stopGuestCursorAnim();
		this.clearFallbackCursorTimer();
		if (this.diskSyncCtrl) {
			Atomics.store(this.diskSyncCtrl, DISK_SYNC_CTRL_BYTES, 0);
			Atomics.store(this.diskSyncCtrl, DISK_SYNC_CTRL_STATE, -1);
			Atomics.notify(this.diskSyncCtrl, DISK_SYNC_CTRL_STATE, 1);
		}
		this.diskSyncCtrl = null;
		this.diskSyncData = null;
		this.diskSyncCtrlBuffer = null;
		this.diskSyncDataBuffer = null;

		if (this.gpuWorker && this.gpuActive) {
			this.postToGpuWorker({ type: 'detach' });
		}
		this.gpuActive = false;
		this.rejectPendingCaptures();

		if (this.worker) {
			try {
				this.worker.postMessage({ type: 'stop' } satisfies VibeDosWorkerHostMessage);
			} catch {
				// Ignore postMessage errors during teardown.
			}
			this.worker.terminate();
			this.worker = null;
		}
		this.sharedBridge = null;
		this.sharedVideoU32 = null;
		this.lastFrameSeq = 0;
		this.lastSeamlessReply = '';
		this.pendingWorkerFrame = null;
	}

	private bootWorker(msg: Extract<HostToRunnerMsg, { type: 'boot' }>): void {
		this.stopLoop();
		this.terminateWorker();
		this.resetGuestCursorState();
		const bootDiskUrl = (msg.hdaRemote?.url ?? '').toLowerCase();
		this.isProtectedModeWindows =
			/win30|win31|win95|win98|winme|winnt|win2k|winxp|vista|tinyvista|win7|tiny7|win81|tiny81|win10(?!\d)|tiny10|win11|tiny11|reactos/.test(
				bootDiskUrl
			);
		this.fallbackCursor = /win7|tiny7|win81|tiny81|win10(?!\d)|tiny10|win11|tiny11/.test(
			bootDiskUrl
		)
			? AERO_ARROW_CURSOR
			: CLASSIC_ARROW_CURSOR;
		this.resetMouseSync();
		this.syncHostCursorState();

		try {
			// Keep new URL(...) inline inside new Worker(...) so Vite bundles vibeDosWorkerEntry.ts as JS.
			const worker = new Worker(new URL('../../dos/vibeDosWorkerEntry.ts', import.meta.url), {
				type: 'module',
			});

			const useShared = typeof SharedArrayBuffer !== 'undefined';
			const memoryMb = Math.max(
				16,
				Math.min(3584, msg.memoryMb || (msg.hdaBytes || msg.hdaRemote ? 64 : 16))
			);
			this.graphicsController = msg.graphicsController ?? 'VBoxSVGA';
			this.enable3d = this.graphicsController !== 'None' && (msg.enable3d ?? true);
			this.vramMb = Math.max(1, Math.min(128, Math.round(msg.vramMb ?? 8)));
			this.canvas.dataset.graphicsController = this.graphicsController;
			this.canvas.dataset.enable3d = String(this.enable3d);
			// Only share control and framebuffer buffers; leave guest RAM private to the worker
			// so DosMemory allocates a native WebAssembly.Memory for inlineMem WASM JIT execution.
			const controlBuffer = useShared ? new SharedArrayBuffer(SHARED_CONTROL_BYTES) : null;
			const videoBuffer = useShared ? new SharedArrayBuffer(MAX_VIDEO_RGBA_BYTES) : null;
			const sharedBridge =
				controlBuffer && videoBuffer
					? new SharedControlBridge(controlBuffer, videoBuffer)
					: null;

			let hdaRemote: VibeDosRemoteDiskConfig | null = null;
			if (msg.hdaRemote) {
				if (useShared) {
					this.diskSyncCtrlBuffer = new SharedArrayBuffer(DISK_SYNC_CTRL_INTS * 4);
					this.diskSyncDataBuffer = new SharedArrayBuffer(
						Math.max(msg.hdaRemote.chunkSize, 1024 * 1024)
					);
					this.diskSyncCtrl = new Int32Array(this.diskSyncCtrlBuffer);
					this.diskSyncData = new Uint8Array(this.diskSyncDataBuffer);
				}
				hdaRemote = {
					url: msg.hdaRemote.url,
					totalSize: msg.hdaRemote.totalSize,
					chunkSize: msg.hdaRemote.chunkSize,
					useParts: msg.hdaRemote.useParts,
					partfileFormat: msg.hdaRemote.partfileFormat,
					initialChunks: msg.hdaRemote.initialChunks,
					syncCtrlBuffer: this.diskSyncCtrlBuffer ?? undefined,
					syncDataBuffer: this.diskSyncDataBuffer ?? undefined,
				};
			}

			this.worker = worker;
			this.sharedBridge = sharedBridge;
			this.sharedVideoU32 = sharedBridge ? new Uint32Array(sharedBridge.videoBytes.buffer) : null;
			this.lastFrameSeq = 0;
			this.pendingWorkerFrame = null;
			this.instructionCount = 0;
			this.cpuUserMicros = 0;
			this.cpuSystemMicros = 0;
			this.running = true;
			this.paused = false;

			// without 3D the GPU worker still presents through its OffscreenCanvas 2D backend, so
			// the main thread never copies frames; a worker made for 3D is rebuilt for 2D
			if (!this.enable3d && this.gpuWorker) {
				this.shutdownGpuWorker();
				this.replaceTransferredCanvas();
			}
			const gpuPresents = controlBuffer && videoBuffer ? this.setupGpuWorker(controlBuffer, videoBuffer) : false;
			if (!gpuPresents) {
				if (this.gpuWorker || this.canvasTransferred) {
					this.shutdownGpuWorker();
					this.replaceTransferredCanvas();
				}
				this.gpuActive = false;
				this.gpuReady = false;
				this.gpuInfo = this.createFallback2dGpuInfo();
				this.syncCanvasGpuDataset(this.gpuInfo);
				this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
			}

			worker.onmessage = (event: MessageEvent<VibeDosWorkerOutMessage>): void => {
				if (this.worker !== worker) return;
				this.handleWorkerMessage(event.data);
			};

			worker.onerror = (event: ErrorEvent): void => {
				if (this.worker !== worker) return;
				event.preventDefault();
				this.running = false;
				this.postToParent({
					type: 'error',
					message: event.message || 'vibeDOS worker encountered an error.',
				});
			};

			worker.onmessageerror = (): void => {
				if (this.worker !== worker) return;
				this.running = false;
				this.postToParent({
					type: 'error',
					message: 'vibeDOS worker message deserialization failed.',
				});
			};

			const bootBytes =
				msg.hdaRemote && msg.bootDrive === 0x80
					? null
					: msg.bootDrive === 0x00
						? (msg.fdaBytes ?? null)
						: (msg.hdaBytes ?? null);

			const bootMsg: VibeDosWorkerHostMessage = {
				type: 'boot',
				diskBytes: bootBytes,
				bootDrive: msg.bootDrive,
				cpuCount: msg.cpuCount,
				memoryMb,
				fdaBytes: msg.fdaBytes ?? null,
				hdaBytes: msg.hdaBytes ?? null,
				hdbBytes: msg.hdbBytes ?? null,
				hdaRemote,
				stateBytes: msg.stateBytes ?? null,
				vmAotBytes: msg.vmAotBytes ?? null,
				controlBuffer: controlBuffer ?? undefined,
				fbBuffer: videoBuffer ?? undefined,
				cyclesPerSlice: msg.cyclesPerSlice,
				splashHold: this.splashHoldKind,
				guestKernelHle: msg.guestKernelHle,
			};
			const transfer: Transferable[] = msg.stateBytes ? [msg.stateBytes] : [];
			if (msg.vmAotBytes) transfer.push(msg.vmAotBytes);
			worker.postMessage(bootMsg, transfer);
			this.postToWorker({ type: 'audio-muted', muted: this.audioMuted });
			this.syncHostCursorState();
			this.startLoop();
		} catch (error) {
			this.terminateWorker();
			this.running = false;
			const message = error instanceof Error ? error.message : String(error);
			this.postToParent({ type: 'error', message });
		}
	}

	private handleDiskChunkResponse(
		msg: Extract<HostToRunnerMsg, { type: 'disk-chunk-response' }>
	): void {
		const ctrl = this.diskSyncCtrl;
		const dataView = this.diskSyncData;
		if (!ctrl) return;

		if (msg.ok && msg.data && dataView) {
			const copyLen = Math.min(msg.data.byteLength, dataView.byteLength);
			dataView.set(msg.data.subarray(0, copyLen), 0);
			Atomics.store(ctrl, DISK_SYNC_CTRL_BYTES, copyLen);
			Atomics.store(ctrl, DISK_SYNC_CTRL_STATE, 1);
			Atomics.notify(ctrl, DISK_SYNC_CTRL_STATE, 1);
			if (this.bootTelemetryEnabled) {
				this.sniffBootDiskChunk(msg.data);
			}
			return;
		}

		Atomics.store(ctrl, DISK_SYNC_CTRL_BYTES, 0);
		Atomics.store(ctrl, DISK_SYNC_CTRL_STATE, -1);
		Atomics.notify(ctrl, DISK_SYNC_CTRL_STATE, 1);
	}

	private handleWorkerMessage(msg: VibeDosWorkerOutMessage): void {
		if (!msg || typeof msg !== 'object') return;

		switch (msg.type) {
			case 'booted': {
				if (this.gpuActive) {
					if (msg.width > 0 && msg.height > 0) {
						this.handleNativeResize(msg.width, msg.height, true);
					}
					this.syncGpuActiveState();
				} else if (this.sharedBridge?.isShared) {
					const meta = this.sharedBridge.readFrameMeta();
					if (meta.width > 0 && meta.height > 0) {
						this.blitSharedFrame(meta.width, meta.height);
						this.lastFrameSeq = meta.seq;
						this.applyViewportFit();
					}
				} else if (msg.width > 0 && msg.height > 0) {
					this.ensureCanvasSize(msg.width, msg.height);
					this.applyViewportFit();
				}
				if (!this.gpuActive && !this.gpuInfo) {
					this.gpuInfo = this.createFallback2dGpuInfo();
				}
				this.forwardPendingGuestResize();
				this.forwardGuestWindowWatch();
				this.postToParent({
					type: 'ready',
					isShared: msg.isShared,
					width: msg.width,
					height: msg.height,
					mode: msg.mode,
					gpuInfo: this.gpuInfo,
				});
				return;
			}

			case 'ready': {
				// Legacy VibeDosWorkerRuntime event; vibeDosWorkerEntry reports readiness via 'booted'.
				return;
			}

			case 'disk-read-chunk': {
				this.postToParent({
					type: 'disk-read-chunk',
					chunkIndex: msg.chunkIndex,
					prefetch: msg.prefetch,
				});
				return;
			}

			case 'http-proxy-request': {
				const transfer: Transferable[] = msg.body ? [msg.body.buffer] : [];
				this.postToParent(
					{
						type: 'http-proxy-request',
						requestId: msg.requestId,
						method: msg.method,
						url: msg.url,
						headers: msg.headers,
						body: msg.body,
					},
					transfer
				);
				return;
			}

			case 'net-stats': {
				this.netStats = msg.net;
				return;
			}

			case 'host-launch-app': {
				this.postToParent({ type: 'host-launch-app', appId: msg.appId });
				return;
			}

			case 'frame': {
				this.workerFrameSeq = msg.seq;
				if ('instructionCount' in msg && typeof msg.instructionCount === 'number') {
					this.instructionCount = msg.instructionCount;
					this.cpuUserMicros = msg.userMicros;
					this.cpuSystemMicros = msg.sysMicros;
				}
				if (msg.width > 0 && msg.height > 0 && ('imageData' in msg || msg.rgba)) {
					this.pendingWorkerFrame = {
						width: msg.width,
						height: msg.height,
						imageData: 'imageData' in msg ? msg.imageData : undefined,
						rgba: msg.rgba,
					};
					if (this.running && !this.paused && this.visible && !document.hidden && !this.gpuActive) {
						this.scheduleWorkerFrameBlit();
					} else {
						this.postToWorker({ type: 'frame-ack' });
					}
				}
				return;
			}

			case 'regs': {
				this.postToParent({
					type: 'regs',
					requestId: msg.requestId ?? 0,
					regs: msg.regs,
				});
				return;
			}

			case 'save-state-result': {
				const transfer: Transferable[] = msg.stateBytes ? [msg.stateBytes] : [];
				this.postToParent(
					{
						type: 'save-state-result',
						requestId: msg.requestId,
						ok: msg.ok,
						stateBytes: msg.stateBytes,
						error: msg.error,
					},
					transfer
				);
				return;
			}

			case 'vm-disk-info-result': {
				this.postToParent({
					type: 'vm-disk-info-result',
					requestId: msg.requestId,
					ok: msg.ok,
					size: msg.size,
					sectorSize: msg.sectorSize,
					drive: msg.drive,
					readOnly: msg.readOnly,
					error: msg.error,
				});
				return;
			}

			case 'vm-disk-read-result': {
				const transfer: Transferable[] = msg.data && msg.data.byteLength > 0 ? [msg.data.buffer] : [];
				this.postToParent(
					{
						type: 'vm-disk-read-result',
						requestId: msg.requestId,
						ok: msg.ok,
						data: msg.data,
						error: msg.error,
					},
					transfer
				);
				return;
			}

			case 'vm-disk-write-result': {
				this.postToParent({
					type: 'vm-disk-write-result',
					requestId: msg.requestId,
					ok: msg.ok,
					error: msg.error,
				});
				return;
			}

			case 'restore-state-result': {
				// Apply the restored snapshot's native dimensions first so any matching
				// pendingGuestResize is cleared before forwarding to the worker (avoids
				// a redundant mid-restore resize flash on fixed-res or matching snapshots).
				if (msg.ok && msg.width && msg.height && msg.width > 0 && msg.height > 0) {
					this.handleNativeResize(msg.width, msg.height, true);
					if (!this.gpuActive && this.sharedBridge?.isShared) {
						const meta = this.sharedBridge.readFrameMeta();
						if (meta.width > 0 && meta.height > 0) {
							this.blitSharedFrame(meta.width, meta.height);
							this.lastFrameSeq = meta.seq;
						}
					}
				}
				if (msg.ok) {
					this.forwardPendingGuestResize();
				}
				if (msg.ok) {
					this.guestCursorHidden = false;
					this.lastSentHostCursor = null;
					this.lastSentPointerInside = null;
					this.resetMouseSync();
					this.syncHostCursorState();
					if (
						!this.isPointerLocked() &&
						this.mouseIntegration &&
						(this.pointerInsideVideo || this.pointerInsideContainer) &&
						this.lastPointerClientX >= 0 &&
						this.lastPointerClientY >= 0
					) {
						const rect = this.getCanvasRect();
						if (rect.width > 0 && rect.height > 0 && this.nativeWidth > 0 && this.nativeHeight > 0) {
							const mapped = mapClientToGuestCoords(
								this.lastPointerClientX,
								this.lastPointerClientY,
								rect,
								this.nativeWidth,
								this.nativeHeight,
								this.getEffectiveFitMode()
							);
							if (mapped.inside) {
								this.syncGuestCursorTo(mapped.x, mapped.y, this.lastMouseButtons, true, true);
							}
						}
					}
				}
				this.postToParent({
					type: 'restore-state-result',
					requestId: msg.requestId,
					ok: msg.ok,
					width: msg.width,
					height: msg.height,
					error: msg.error,
				});
				return;
			}

			case 'terminated': {
				this.instructionCount = msg.instructionCount;
				this.running = false;
				this.paused = false;
				this.syncGpuActiveState();
				this.postToParent({
					type: 'state',
					state: 'terminated',
					exitCode: msg.exitCode,
					instructionCount: msg.instructionCount,
				});
				return;
			}

			case 'guest-windows': {
				this.postToParent(msg);
				return;
			}

			case 'mic-demand': {
				this.postToParent({ type: 'mic-demand', active: msg.active });
				return;
			}

			case 'audio-pcm': {
				if (!this.audioMuted && msg.pcm instanceof ArrayBuffer && msg.pcm.byteLength > 0) {
					this.postToParent(
						{ type: 'audio-pcm', pcm: msg.pcm, sampleRate: msg.sampleRate },
						[msg.pcm]
					);
				}
				return;
			}

			case 'mouse-status': {
				this.guestMouseActive = msg.active;
				this.guestRawCapture = Boolean(msg.rawCapture);
				this.guestHasHardwareCursor = Boolean(msg.hasHardwareCursor);
				this.guestSoftwareCursor = Boolean(msg.softwareCursor);
				this.syncHostCursorState();
				this.postToParent({
					type: 'mouse-status',
					active: msg.active,
					absolute: msg.absolute,
					rawCapture: this.guestRawCapture,
					hasHardwareCursor: this.guestHasHardwareCursor,
					softwareCursor: this.guestSoftwareCursor,
				});
				return;
			}

			case 'guest-cursor-image': {
				this.stopGuestCursorAnim();
				if (msg.rgba && msg.width > 0 && msg.height > 0 && hasVisibleCursorPixels(msg.rgba)) {
					const imgKey = `${msg.id}|${msg.width}x${msg.height}|${hashCursorRgba(msg.rgba)}`;
					let url = this.guestCursorImageUrls.get(imgKey);
					if (!url) {
						url = rgbaToPngDataUrl(msg.width, msg.height, msg.rgba);
						if (url) {
							if (this.guestCursorImageUrls.size > 64) this.guestCursorImageUrls.clear();
							this.guestCursorImageUrls.set(imgKey, url);
						}
					}
					if (url) {
						this.guestSystemCursor = { dataUrl: url, width: msg.width, height: msg.height, hotX: msg.hotX, hotY: msg.hotY };
						this.lastValidGuestCursor = this.guestSystemCursor;
					}
				}
				this.guestCursorHidden = false;
				this.updateCanvasCursor();
				return;
			}

			case 'guest-cursor-shape': {
				this.guestCursorShapeMsg = { set: msg.set ?? 'xp', name: msg.name, hidden: msg.hidden };
				this.applyGuestCursorShape();
				return;
			}

			case 'mouse-cursor': {
				if (msg.source === 'sprite') {
					this.applyGuestSprite(msg);
					return;
				}
				if (msg.visible && msg.width > 0 && msg.height > 0 && msg.rgba && hasVisibleCursorPixels(msg.rgba)) {
					const dataUrl = rgbaToPngDataUrl(msg.width, msg.height, msg.rgba);
					if (dataUrl) {
						this.guestCursorBitmap = {
							dataUrl,
							width: msg.width,
							height: msg.height,
							hotX: Math.max(0, Math.min(msg.width - 1, Math.trunc(msg.hotX))),
							hotY: Math.max(0, Math.min(msg.height - 1, Math.trunc(msg.hotY))),
						};
						this.lastValidGuestCursor = this.guestCursorBitmap;
						this.guestHasHardwareCursor = true;
					} else {
						this.guestCursorBitmap = null;
						this.guestHasHardwareCursor = false;
					}
				} else {
					this.guestCursorBitmap = null;
					this.guestHasHardwareCursor = false;
				}
				this.updateCanvasCursor();
				return;
			}

			case 'state': {
				if (msg.state === 'paused') {
					this.paused = true;
					this.running = false;
				} else if (msg.state === 'running') {
					this.paused = false;
					this.running = true;
				} else if (msg.state === 'stopped' || msg.state === 'terminated') {
					this.paused = false;
					this.running = false;
				}
				this.syncGpuActiveState();
				this.postToParent({
					type: 'state',
					state: msg.state,
					exitCode: msg.exitCode,
				});
				return;
			}

			case 'error': {
				this.postToParent({ type: 'error', message: msg.message });
				return;
			}

			case 'splash-release': {
				this.splashHoldKind = null;
				// the worker published the revealed frame just before this message; the GPU worker
				// reports its size only when it next presents, so send the size first and the page
				// sizes its window for this frame when it drops the splash
				if (this.sharedBridge?.isShared) {
					const meta = this.sharedBridge.readFrameMeta();
					if (meta.width > 0 && meta.height > 0) this.handleNativeResize(meta.width, meta.height);
				}
				this.postToParent({ type: 'splash-release', reason: msg.reason });
				return;
			}

			default: {
				assertNever(msg);
				return;
			}
		}
	}

	private syncSharedTelemetry(): void {
		if (!this.sharedBridge?.isShared) return;
		const ctrl = this.sharedBridge.ctrl;
		const lo = Atomics.load(ctrl, CTRL_INSN_LO) >>> 0;
		const hi = Atomics.load(ctrl, CTRL_INSN_HI) >>> 0;
		this.instructionCount = hi * 0x100000000 + lo;
		this.cpuUserMicros = Atomics.load(ctrl, CTRL_CPU_USER_MICROS) >>> 0;
		this.cpuSystemMicros = Atomics.load(ctrl, CTRL_CPU_SYS_MICROS) >>> 0;
	}

	private resetBootTelemetry(enabled: boolean): void {
		this.bootTelemetryEnabled = enabled;
		this.bootStage = 'bios';
		this.bootPercent = 0;
		this.bootModuleName = null;
		this.bootSeenModules.clear();
		this.bootDiskChunksSeen = 0;
		this.lastBootProgressSentKey = '';
		this.lastBootProgressSentMs = 0;
	}

	private emitBootProgress(force = false): void {
		if (!this.bootTelemetryEnabled) return;
		const now = performance.now();
		if (!force && now - this.lastBootProgressSentMs < BOOT_PROGRESS_MIN_INTERVAL_MS) return;
		const key = `${this.bootStage}|${this.bootModuleName ?? ''}|${this.bootPercent}`;
		if (key === this.lastBootProgressSentKey) return;
		this.lastBootProgressSentKey = key;
		this.lastBootProgressSentMs = now;
		this.postToParent({
			type: 'boot-progress',
			stage: this.bootStage,
			moduleName: this.bootModuleName,
			percent: this.bootPercent,
		});
	}

	private sniffBootDiskChunk(data: Uint8Array): void {
		if (!this.bootTelemetryEnabled || data.byteLength < 64) return;
		this.bootDiskChunksSeen++;
		const names = sniffBootModuleNames(data);
		if (names.length > 0) {
			let picked: string | null = null;
			for (const name of names) {
				if (!this.bootSeenModules.has(name)) {
					this.bootSeenModules.add(name);
					picked = name;
				}
			}
			if (!picked) {
				picked = names[names.length - 1];
			}
			this.bootModuleName = picked;

			const isKernelModule =
				picked.endsWith('.sys') ||
				picked === 'ntoskrnl.exe' ||
				picked === 'ntkrnlpa.exe' ||
				picked === 'hal.dll' ||
				picked === 'bootvid.dll' ||
				picked === 'kdcom.dll' ||
				picked === 'smss.exe' ||
				picked === 'winlogon.exe' ||
				this.nativeWidth !== 720 ||
				this.nativeHeight !== 400;
			if (isKernelModule) {
				this.bootStage = 'kernel';
			} else if (this.bootStage === 'bios') {
				this.bootStage = 'ntldr';
			}

			if (this.bootStage === 'kernel') {
				const modPct = Math.min(
					99,
					35 + Math.round(64 * (1 - Math.exp(-this.bootSeenModules.size / 22)))
				);
				this.bootPercent = Math.max(this.bootPercent, modPct);
			} else {
				const earlyPct = Math.min(34, 10 + this.bootSeenModules.size * 3);
				this.bootPercent = Math.max(this.bootPercent, earlyPct);
			}
			this.emitBootProgress(true);
			return;
		}

		if (this.bootPercent < 10) {
			this.bootPercent = Math.min(10, 4 + this.bootDiskChunksSeen);
			this.emitBootProgress();
		}
	}

	private sampleBootProgressFromScreen(): void {
		if (!this.bootTelemetryEnabled) return;
		if (this.nativeWidth === 720 && this.nativeHeight === 400) {
			const rgba = this.sharedBridge?.isShared
				? this.sharedBridge.videoBytes
				: this.pendingWorkerFrame?.rgba;
			if (!rgba) return;
			const cols = measureNtldrProgressBarCols(rgba, 720, 400);
			if (cols >= 2) {
				if (this.bootStage === 'bios') {
					this.bootStage = 'ntldr';
				}
				const ntldrPct = Math.min(35, Math.round(10 + (cols / 80) * 25));
				if (ntldrPct > this.bootPercent) {
					this.bootPercent = ntldrPct;
					this.emitBootProgress();
				}
			}
			return;
		}

		if (this.nativeWidth >= 640 && this.nativeHeight >= 480 && this.bootStage !== 'kernel') {
			this.bootStage = 'kernel';
			this.bootPercent = Math.max(this.bootPercent, 35);
			this.emitBootProgress(true);
		}
	}

	private maybeSendTelemetry(now: number): void {
		if (now - this.lastTelemetrySentMs < TELEMETRY_INTERVAL_MS) return;
		this.lastTelemetrySentMs = now;
		if (this.bootTelemetryEnabled) {
			this.sampleBootProgressFromScreen();
		}
		if (!this.gpuActive) this.sampleMainThreadPresentRate(now);
		this.postToParent({
			type: 'telemetry',
			instructionCount: this.instructionCount,
			userMicros: this.cpuUserMicros,
			sysMicros: this.cpuSystemMicros,
			threadCount: this.worker ? (this.gpuActive ? 3 : 2) : 1,
			net: this.netStats,
			frameSeq: this.sharedBridge?.isShared
				? Atomics.load(this.sharedBridge.ctrl, CTRL_FRAME_SEQ)
				: this.workerFrameSeq,
		});
	}

	// the GPU worker reports its presents as gpuInfo.uploadsPerSec; the main-thread 2D
	// fallback reports its blits the same way so the FPS overlay reads one field
	private sampleMainThreadPresentRate(now: number): void {
		if (this.hostPresentWindowStart === 0) {
			this.hostPresentWindowStart = now;
			this.hostPresentWindowCount = this.hostPresentCount;
			return;
		}
		const dt = now - this.hostPresentWindowStart;
		if (dt < 1000) return;
		const rate = Math.round(((this.hostPresentCount - this.hostPresentWindowCount) * 1000) / dt);
		this.hostPresentWindowStart = now;
		this.hostPresentWindowCount = this.hostPresentCount;
		if (this.gpuInfo && this.gpuInfo.uploadsPerSec !== rate) {
			this.gpuInfo = { ...this.gpuInfo, uploadsPerSec: rate };
			this.postToParent({ type: 'gpu-info', gpuInfo: this.gpuInfo });
		}
	}

	private startLoop(): void {
		this.stopLoop();
		// telemetry and boot progress sampling run on a low-frequency timer. Frames reach the
		// screen through the GPU worker's own loop, a 'frame' message (no shared memory), or an
		// Atomics.waitAsync wake-up (main-thread 2D fallback), so nothing polls per display frame.
		this.telemetryTimer = setInterval(() => {
			if (!this.worker) return;
			this.syncSharedTelemetry();
			this.maybeSendTelemetry(performance.now());
		}, TELEMETRY_INTERVAL_MS);
		if (!this.gpuActive && this.sharedBridge?.isShared) {
			this.waitForSharedFrame(Atomics.load(this.sharedBridge.ctrl, CTRL_FRAME_SEQ));
		}
	}

	private stopLoop(): void {
		this.frameWaitToken++;
		this.frameRafPending = false;
		this.workerFrameRafPending = false;
		this.cancelPendingMouseMoveFlush();
		if (this.telemetryTimer !== null) {
			clearInterval(this.telemetryTimer);
			this.telemetryTimer = null;
		}
	}

	private resumeFallbackDisplayIfVisible(): void {
		if (!this.visible || document.hidden || this.gpuActive || !this.running || this.paused) return;
		if (this.sharedBridge?.isShared) {
			this.lastFrameSeq = 0;
			this.scheduleSharedBlit();
		} else if (this.pendingWorkerFrame) {
			this.blitPendingWorkerFrame();
		}
	}

	// main-thread 2D fallback over a shared framebuffer: sleep until the worker bumps the
	// frame sequence (publishFrame calls Atomics.notify), then blit once on the next frame
	private waitForSharedFrame(seenSeq: number): void {
		const bridge = this.sharedBridge;
		if (!bridge?.isShared || this.gpuActive || !this.worker) return;
		if (!this.running || this.paused || !this.visible || document.hidden) return;
		const token = this.frameWaitToken;
		if (Atomics.load(bridge.ctrl, CTRL_FRAME_SEQ) !== seenSeq) {
			this.scheduleSharedBlit();
			return;
		}
		const waitAsync = getAtomicsWaitAsync();
		if (waitAsync) {
			const res = waitAsync(bridge.ctrl, CTRL_FRAME_SEQ, seenSeq);
			if (res.async && typeof res.value !== 'string') {
				void res.value.then(() => {
					if (token === this.frameWaitToken) this.scheduleSharedBlit();
				});
				return;
			}
			this.scheduleSharedBlit();
			return;
		}
		// browsers without Atomics.waitAsync check once per animation frame
		requestAnimationFrame(() => {
			if (token === this.frameWaitToken) this.waitForSharedFrame(seenSeq);
		});
	}

	private scheduleSharedBlit(): void {
		if (this.frameRafPending) return;
		this.frameRafPending = true;
		const token = this.frameWaitToken;
		requestAnimationFrame(() => {
			this.frameRafPending = false;
			if (token !== this.frameWaitToken || !this.sharedBridge?.isShared) return;
			const bridge = this.sharedBridge;
			let meta = bridge.readFrameMeta();
			// the worker may publish while the meta is read: a dirty band from one frame paired
			// with another frame's sequence leaves the rows of the skipped band stale on screen
			let torn = bridge.readFrameMeta().seq !== meta.seq;
			if (torn) {
				meta = bridge.readFrameMeta();
				torn = bridge.readFrameMeta().seq !== meta.seq;
			}
			if (this.running && !this.paused && this.visible && !document.hidden && meta.seq !== this.lastFrameSeq) {
				if (meta.width > 0 && meta.height > 0) {
					const consecutive = !torn && this.lastFrameSeq !== 0 && meta.seq === this.lastFrameSeq + 1;
					if (consecutive) {
						this.blitSharedFrame(meta.width, meta.height, meta.dirtyY0, meta.dirtyY1);
					} else {
						this.blitSharedFrame(meta.width, meta.height);
					}
				}
				this.lastFrameSeq = meta.seq;
			}
			this.waitForSharedFrame(meta.seq);
		});
	}

	private forwardPendingGuestResize(): void {
		if (this.pendingGuestResizeTimer) {
			clearTimeout(this.pendingGuestResizeTimer);
			this.pendingGuestResizeTimer = 0;
		}
		if (!this.worker || !this.pendingGuestResize) return;
		this.releaseHeldMouseButtons();
		this.postToWorker({
			type: 'request-display-resize',
			width: this.pendingGuestResize.width,
			height: this.pendingGuestResize.height,
		});
	}

	private handleNativeResize(width: number, height: number, forceEmit = false): void {
		if (width <= 0 || height <= 0) return;
		if (
			this.pendingGuestResize &&
			this.pendingGuestResize.width === width &&
			this.pendingGuestResize.height === height
		) {
			this.pendingGuestResize = null;
		}
		if (!forceEmit && width === this.nativeWidth && height === this.nativeHeight) return;
		this.nativeWidth = width;
		this.nativeHeight = height;
		if (!this.canvasTransferred && (this.canvas.width !== width || this.canvas.height !== height)) {
			this.canvas.width = width;
			this.canvas.height = height;
			if (this.ctx && this.imageData && this.imageDataValid && this.imageData.width === width && this.imageData.height === height) {
				this.ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
				this.ctx.putImageData(this.imageData, 0, 0);
			}
		}
		this.virtualCursor.setBounds(width, height);
		this.resetMouseSync();
		this.updateCanvasCursor();
		this.applyViewportFit();
		if (this.gpuWorker) {
			this.gpuWorker.postMessage({ type: 'redraw' });
		}
		this.postToParent({
			type: 'screen-size',
			width,
			height,
			isGraphical: true,
			preferredWidth: this.pendingGuestResize?.width,
			preferredHeight: this.pendingGuestResize?.height,
		});
	}

	private scheduleWorkerFrameBlit(): void {
		if (this.workerFrameRafPending) return;
		this.workerFrameRafPending = true;
		const token = this.frameWaitToken;
		requestAnimationFrame(() => {
			this.workerFrameRafPending = false;
			if (token !== this.frameWaitToken) return;
			if (this.running && !this.paused && this.visible && !document.hidden) {
				this.blitPendingWorkerFrame();
			}
			this.postToWorker({ type: 'frame-ack' });
		});
	}

	private ensureCanvasSize(width: number, height: number): boolean {
		if (width <= 0 || height <= 0) return false;
		if (this.canvasTransferred) {
			this.handleNativeResize(width, height);
			return false;
		}
		const ctx = this.ensureFallback2dContext();
		if (!ctx || !this.imageData) return false;
		if (
			this.pendingGuestResize &&
			this.pendingGuestResize.width === width &&
			this.pendingGuestResize.height === height
		) {
			this.pendingGuestResize = null;
		}
		if (
			width !== this.nativeWidth ||
			height !== this.nativeHeight ||
			this.imageData.width !== width ||
			this.imageData.height !== height
		) {
			const sizeChanged = width !== this.nativeWidth || height !== this.nativeHeight;
			this.nativeWidth = width;
			this.nativeHeight = height;
			this.virtualCursor.setBounds(width, height);
			this.canvas.width = width;
			this.canvas.height = height;
			ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
			this.imageData = ctx.createImageData(width, height);
			this.imageDataU32 = new Uint32Array(this.imageData.data.buffer);
			this.imageDataValid = false;
			if (sizeChanged) {
				this.resetMouseSync();
				this.updateCanvasCursor();
				this.applyViewportFit();
			}
			this.postToParent({
				type: 'screen-size',
				width,
				height,
				isGraphical: true,
				preferredWidth: this.pendingGuestResize?.width,
				preferredHeight: this.pendingGuestResize?.height,
			});
		}
		return true;
	}

	private blitRectFromU32(
		srcU32: Uint32Array,
		width: number,
		height: number,
		scanY0: number,
		scanY1: number,
		forceFull: boolean
	): void {
		const ctx = this.ctx;
		const imageData = this.imageData;
		const dstU32 = this.imageDataU32;
		if (!ctx || !imageData || !dstU32) return;
		const pixelCount = width * height;
		if (srcU32.length < pixelCount || dstU32.length < pixelCount) return;

		if (forceFull || !this.imageDataValid) {
			dstU32.set(srcU32.subarray(0, pixelCount));
			this.imageDataValid = true;
			ctx.putImageData(imageData, 0, 0);
			this.hostPresentCount++;
			return;
		}

		const y0 = Math.max(0, Math.min(height, scanY0));
		const y1 = Math.max(y0, Math.min(height, scanY1));
		if (y1 <= y0) return;

		let minX = width;
		let maxX = -1;
		let minY = height;
		let maxY = -1;
		for (let y = y0; y < y1; y++) {
			const rowBase = y * width;
			let x = 0;
			while (x < width && srcU32[rowBase + x] === dstU32[rowBase + x]) x++;
			if (x === width) continue;
			let rx = width - 1;
			while (rx > x && srcU32[rowBase + rx] === dstU32[rowBase + rx]) rx--;
			const start = rowBase + x;
			const end = rowBase + rx;
			for (let i = start; i <= end; i++) dstU32[i] = srcU32[i];
			if (x < minX) minX = x;
			if (rx > maxX) maxX = rx;
			if (y < minY) minY = y;
			maxY = y;
		}
		if (maxY < minY || maxX < minX) return;
		ctx.putImageData(imageData, 0, 0, minX, minY, maxX - minX + 1, maxY - minY + 1);
		this.hostPresentCount++;
	}

	private blitSharedFrame(width: number, height: number, dirtyY0 = 0, dirtyY1 = height): void {
		if (this.gpuActive || !this.sharedBridge || !this.sharedVideoU32) return;
		const sameSize = width === this.nativeWidth && height === this.nativeHeight && this.imageData?.width === width;
		if (!this.ensureCanvasSize(width, height)) return;
		this.blitRectFromU32(this.sharedVideoU32, width, height, dirtyY0, dirtyY1, !sameSize);
	}

	private blitPendingWorkerFrame(): void {
		const pending = this.pendingWorkerFrame;
		if (!pending) return;
		this.pendingWorkerFrame = null;
		if (this.gpuActive) return;
		const sameSize =
			pending.width === this.nativeWidth &&
			pending.height === this.nativeHeight &&
			this.imageData?.width === pending.width;
		if (!this.ensureCanvasSize(pending.width, pending.height)) return;
		if (!this.ctx || !this.imageData) return;
		const srcBytes = pending.imageData?.data ?? pending.rgba;
		if (!srcBytes) return;
		const pixelCount = pending.width * pending.height;
		if ((srcBytes.byteOffset & 3) === 0 && srcBytes.byteLength >= pixelCount * 4) {
			const srcU32 = new Uint32Array(srcBytes.buffer, srcBytes.byteOffset, pixelCount);
			this.blitRectFromU32(srcU32, pending.width, pending.height, 0, pending.height, !sameSize);
			return;
		}
		const byteLen = Math.min(srcBytes.length, this.imageData.data.length);
		this.imageData.data.set(srcBytes.subarray(0, byteLen));
		this.imageDataValid = true;
		this.ctx.putImageData(this.imageData, 0, 0);
		this.hostPresentCount++;
	}

	private getEffectiveFitMode(): 'fill' | 'contain' {
		if (this.seamlessMode) {
			const vpW = this.container.clientWidth || this.seamlessHostWidth || window.innerWidth || 720;
			const vpH = this.container.clientHeight || this.seamlessHostHeight || window.innerHeight || 400;
			const geom = computeSeamlessDisplayGeometry(vpW, vpH, this.nativeWidth, this.nativeHeight);
			return geom.isDynamicMatch ? 'fill' : 'contain';
		}
		if (this.scaleMode === 'fill') return 'fill';
		const crt = getCrtDisplaySize(this.nativeWidth, this.nativeHeight);
		return crt.aspectCorrected ? 'fill' : 'contain';
	}

	private applyViewportFit(overrideVpW?: number, overrideVpH?: number): void {
		this.canvasRectCache = null;
		this.paintedRectCache = null;
		const vpW =
			(typeof overrideVpW === 'number' && overrideVpW > 0 ? Math.round(overrideVpW) : 0) ||
			this.container.clientWidth ||
			window.innerWidth ||
			720;
		const vpH =
			(typeof overrideVpH === 'number' && overrideVpH > 0 ? Math.round(overrideVpH) : 0) ||
			this.container.clientHeight ||
			window.innerHeight ||
			400;
		const rawW = Math.max(1, this.nativeWidth);
		const rawH = Math.max(1, this.nativeHeight);
		if (!this.canvasTransferred && (this.canvas.width !== rawW || this.canvas.height !== rawH)) {
			this.canvas.width = rawW;
			this.canvas.height = rawH;
			if (this.ctx && this.imageData && this.imageDataValid && this.imageData.width === rawW && this.imageData.height === rawH) {
				this.ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
				this.ctx.putImageData(this.imageData, 0, 0);
			}
		}
		const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
		const fitKey = `${this.seamlessMode ? 1 : 0}|${this.scaleMode}|${this.fixedScale}|${this.shaderMode}|${vpW}x${vpH}|${rawW}x${rawH}|${dpr}`;
		if (fitKey === this.lastViewportFitKey) {
			return;
		}
		this.lastViewportFitKey = fitKey;
		const crt = getCrtDisplaySize(rawW, rawH);
		const w = crt.width;
		const h = crt.height;

		const applyCrispRendering = (appliedScale: number): void => {
			if (this.shaderMode !== 'nearest') {
				this.canvas.style.imageRendering = 'auto';
				return;
			}
			this.canvas.style.imageRendering = appliedScale >= 0.99 ? 'pixelated' : 'auto';
		};

		if (this.seamlessMode) {
			this.container.style.overflow = 'hidden';
			this.container.style.alignItems = 'center';
			this.container.style.justifyContent = 'center';
			this.canvas.style.maxWidth = '100%';
			this.canvas.style.maxHeight = '100%';
			const geom = computeSeamlessDisplayGeometry(vpW, vpH, w, h);
			if (geom.isDynamicMatch) {
				this.canvas.style.objectFit = 'fill';
				this.canvas.style.aspectRatio = '';
				this.canvas.style.width = '100%';
				this.canvas.style.height = '100%';
				applyCrispRendering(vpW / Math.max(1, rawW));
			} else {
				// Fixed-resolution guest (e.g. Windows 1.x/2.x/3.x or non-resized 640x480/800x600):
				// preserve native aspect ratio centered inside the container without stretching.
				this.canvas.style.objectFit = crt.aspectCorrected ? 'fill' : 'contain';
				this.canvas.style.aspectRatio = `${w} / ${h}`;
				this.canvas.style.width = `${geom.renderedRect.width}px`;
				this.canvas.style.height = `${geom.renderedRect.height}px`;
				applyCrispRendering(geom.renderedRect.width / Math.max(1, rawW));
			}
			this.canvasRectCache = null;
			return;
		}

		const fit = computeGuestCanvasFit(vpW, vpH, rawW, rawH, this.scaleMode, this.fixedScale);
		if (this.scaleMode === 'fill') {
			this.container.style.overflow = 'hidden';
			this.container.style.alignItems = 'center';
			this.container.style.justifyContent = 'center';
			this.canvas.style.objectFit = 'fill';
			this.canvas.style.aspectRatio = '';
			this.canvas.style.maxWidth = '100%';
			this.canvas.style.maxHeight = '100%';
			this.canvas.style.width = '100%';
			this.canvas.style.height = '100%';
			applyCrispRendering(fit.scale);
			this.canvasRectCache = null;
			return;
		}

		this.canvas.style.objectFit = fit.objectFit;
		this.canvas.style.aspectRatio = `${fit.crtWidth} / ${fit.crtHeight}`;
		this.canvas.style.maxWidth = fit.allowScroll ? '' : '100%';
		this.canvas.style.maxHeight = fit.allowScroll ? '' : '100%';
		this.container.style.overflow = fit.allowScroll ? 'auto' : 'hidden';
		this.container.style.alignItems = fit.allowScroll ? 'safe center' : 'center';
		this.container.style.justifyContent = fit.allowScroll ? 'safe center' : 'center';
		this.canvas.style.width = `${fit.cssWidth}px`;
		this.canvas.style.height = `${fit.cssHeight}px`;
		applyCrispRendering(fit.cssWidth / Math.max(1, rawW));
		this.canvasRectCache = null;
	}

	private isPointerLocked(): boolean {
		const lockEl = document.pointerLockElement;
		return Boolean(
			lockEl &&
				(lockEl === this.canvas ||
					this.container.contains(lockEl) ||
					lockEl === document.body)
		);
	}

	// the visible cursor is this DOM element, moved with a CSS transform from pointer events on
	// this thread: the emulated CPU never sits between the host pointer and what the user sees
	private ensureVirtualCursorElement(): HTMLDivElement {
		if (this.virtualCursorEl) return this.virtualCursorEl;
		const el = document.createElement('div');
		el.setAttribute('aria-hidden', 'true');
		el.dataset.vibedosCursor = '';
		el.style.position = 'fixed';
		el.style.left = '0';
		el.style.top = '0';
		el.style.pointerEvents = 'none';
		el.style.cursor = 'inherit';
		el.style.zIndex = '9999';
		el.style.display = 'none';
		el.style.willChange = 'transform';
		el.style.transformOrigin = '0 0';
		el.style.lineHeight = '0';
		el.style.overflow = 'visible';
		el.style.contain = 'layout style';
		el.style.userSelect = 'none';
		const img = document.createElement('img');
		img.alt = '';
		img.draggable = false;
		img.style.display = 'block';
		img.style.pointerEvents = 'none';
		img.style.cursor = 'inherit';
		img.style.userSelect = 'none';
		img.style.imageRendering = 'pixelated';
		img.style.filter = 'none';
		el.appendChild(img);
		this.container.appendChild(el);
		this.virtualCursorEl = el;
		this.virtualCursorImg = img;
		return el;
	}

	private hideVirtualCursor(): void {
		this.domCursorVisible = false;
		if (this.virtualCursorEl) {
			this.virtualCursorEl.style.display = 'none';
			this.virtualCursorEl.dataset.shape = 'hidden';
		}
	}

	// the system cursor the worker named, drawn from cursors-<set>/cursors.json (fetched once per
	// set); XP keeps its built-in hot spots until its json arrives, other sets wait for theirs
	private applyGuestCursorShape(): void {
		const msg = this.guestCursorShapeMsg;
		if (!msg) return;
		const { set, name } = msg;
		if (!this.guestCursorSets.has(set)) {
			this.guestCursorSets.set(set, null);
			void this.loadGuestCursorSet(set);
		}
		const entry = name ? this.guestCursorSets.get(set)?.[name] : undefined;
		const key = `${set}|${name}`;
		if (this.guestCursorAnim && this.guestCursorAnim.key !== key) this.stopGuestCursorAnim();
		this.guestCursorHidden = msg.hidden;
		if (entry && name && (entry.frames ?? 1) > 1) {
			if (!this.guestCursorAnim) void this.startGuestCursorAnim(key, set, name, entry);
			this.updateCanvasCursor();
			return;
		}
		const hot = !entry && set === 'xp' && name ? XP_SYSTEM_CURSOR_HOT[name] : undefined;
		if (entry) {
			this.guestSystemCursor = {
				dataUrl: `/vibedos-boot/cursors-${set}/${entry.file ?? `${name}.png`}`,
				width: entry.width,
				height: entry.height,
				hotX: entry.hotX,
				hotY: entry.hotY,
			};
			this.lastValidGuestCursor = this.guestSystemCursor;
		} else if (hot) {
			this.guestSystemCursor = { dataUrl: `/vibedos-boot/cursors-xp/${name}.png`, width: 32, height: 32, hotX: hot[0], hotY: hot[1] };
			this.lastValidGuestCursor = this.guestSystemCursor;
		} else if (!this.guestSystemCursor) {
			this.guestSystemCursor = null;
		}
		this.updateCanvasCursor();
	}

	private async loadGuestCursorSet(set: string): Promise<void> {
		try {
			const res = await fetch(`/vibedos-boot/cursors-${encodeURIComponent(set)}/cursors.json`);
			if (!res.ok) return;
			const parsed = parseGuestCursorSet(await res.json());
			if (!parsed) return;
			this.guestCursorSets.set(set, parsed);
			if (this.guestCursorShapeMsg?.set === set) this.applyGuestCursorShape();
		} catch {
			// the set stays unknown: XP falls back to its built-in hot spots, others to the sprite
		}
	}

	// an animated system cursor (Windows 7 and 11 aero_busy.ani, aero_working.ani): the strip is
	// cut into one image per frame and the CSS cursor steps through them at the file's own rates
	private async startGuestCursorAnim(key: string, set: string, name: string, entry: GuestCursorEntry): Promise<void> {
		const count = entry.frames ?? 1;
		const anim = { key, frames: [] as PixelCursorBitmap[], step: 0, timer: 0 };
		this.guestCursorAnim = anim;
		try {
			const img = new Image();
			img.src = `/vibedos-boot/cursors-${set}/${entry.file ?? `${name}.png`}`;
			await img.decode();
			const c = document.createElement('canvas');
			c.width = entry.width;
			c.height = entry.height;
			const cx = c.getContext('2d');
			if (!cx) return;
			for (let i = 0; i < count; i++) {
				cx.clearRect(0, 0, entry.width, entry.height);
				cx.drawImage(img, i * entry.width, 0, entry.width, entry.height, 0, 0, entry.width, entry.height);
				anim.frames.push({ dataUrl: c.toDataURL('image/png'), width: entry.width, height: entry.height, hotX: entry.hotX, hotY: entry.hotY });
			}
		} catch {
			if (this.guestCursorAnim === anim) this.guestCursorAnim = null;
			return;
		}
		if (this.guestCursorAnim !== anim) return;
		// build every frame's CSS cursor up front so the first loop does not flicker
		anim.frames.forEach((f) => this.cssCursorFor(f));
		const sequence = entry.sequence?.length ? entry.sequence : anim.frames.map((_f, i) => i);
		const rates = entry.rates ?? [];
		const tick = (): void => {
			if (this.guestCursorAnim !== anim) return;
			const shown = anim.step > 0 ? anim.frames[sequence[(anim.step - 1) % sequence.length]] : null;
			// a reset elsewhere (new machine, state restore) took the cursor away
			if (shown && this.guestSystemCursor !== shown) {
				this.guestCursorAnim = null;
				return;
			}
			const i = anim.step % sequence.length;
			this.guestSystemCursor = anim.frames[Math.min(anim.frames.length - 1, sequence[i])];
			anim.step++;
			this.updateCanvasCursor();
			anim.timer = window.setTimeout(tick, Math.max(16, ((rates[i] || 6) * 1000) / 60));
		};
		tick();
	}

	// Host-driven smooth animation for classic eras (XP/2k/NT4/9x) whose static wait/appstarting
	// cursor sprites have 1 frame: renders a crisp animated spinner/hourglass cycle independent of guest FPS.
	private stopGuestCursorAnim(): void {
		if (!this.guestCursorAnim) return;
		window.clearTimeout(this.guestCursorAnim.timer);
		this.guestCursorAnim = null;
	}

	private clearFallbackCursorTimer(): void {
		if (this.fallbackCursorTimer) {
			window.clearTimeout(this.fallbackCursorTimer);
			this.fallbackCursorTimer = 0;
		}
	}

	private clearHeldInputState(): void {
		this.keyTracker.clear();
	}

	private releaseAllHeldKeys(): void {
		const seq = this.keyTracker.releaseAll();
		if (seq.length > 0 && this.worker) {
			this.pushScancodeSequence(seq, true);
		}
	}

	private releaseHeldMouseButtons(): void {
		if (this.lastMouseButtons === 0) return;
		if (!this.worker) {
			this.lastMouseButtons = 0;
			return;
		}
		if (!this.mouseIntegration && this.guestRawCapture) {
			this.pushMouseDelta(0, 0, 0);
			return;
		}
		this.syncGuestCursorTo(this.guestMouseX, this.guestMouseY, 0, true);
	}

	// the shape to draw comes from hardware/system guest cursor data (never framebuffer sprite
	// extraction, which can capture stale wallpaper chunks). Outside Pointer Lock, fall back cleanly
	// to the last valid guest cursor or the built-in default arrow so the mouse is never invisible.
	private pickCursorBitmap(): { bitmap: PixelCursorBitmap; kind: string } | null {
		if (this.guestHasHardwareCursor && this.guestCursorBitmap) {
			return { bitmap: this.guestCursorBitmap, kind: 'hardware' };
		}
		if (this.guestSystemCursor) return { bitmap: this.guestSystemCursor, kind: 'system' };
		if (this.lastValidGuestCursor) return { bitmap: this.lastValidGuestCursor, kind: 'system' };
		if (this.fallbackCursorReady || (this.guestMouseActive && !this.guestSoftwareCursor && !this.guestHasHardwareCursor)) {
			return { bitmap: this.fallbackCursor, kind: 'fallback' };
		}
		return null;
	}

	private applyGuestSprite(_msg: Extract<VibeDosWorkerOutMessage, { type: 'mouse-cursor' }>): void {
		// Disabled: never apply source: 'sprite' bitmaps scraped from the framebuffer.
		this.guestSpriteBitmap = null;
		this.updateCanvasCursor();
	}

	// guest pixels per CSS pixel on screen right now
	private guestPixelScale(): number {
		const rect = this.getCanvasRect();
		const w = Math.max(1, this.nativeWidth);
		const h = Math.max(1, this.nativeHeight);
		const painted = computePaintedVideoRect(rect, w, h, this.getEffectiveFitMode());
		return painted.width > 0 ? painted.width / w : 1;
	}

	// Crisp 1:1 native CSS cursor value with zero synthesized drop-shadow blur (no alpha halo
	// artifacting). Falls back safely to 'default' for oversized or unloaded bitmaps.
	private cssCursorFor(bitmap: PixelCursorBitmap): string {
		if (!bitmap.dataUrl) {
			return 'default';
		}
		const w = Math.max(1, Math.round(bitmap.width));
		const h = Math.max(1, Math.round(bitmap.height));
		if (w > CSS_CURSOR_MAX || h > CSS_CURSOR_MAX) {
			return 'default';
		}
		const hx = Math.max(0, Math.min(w - 1, Math.round(bitmap.hotX)));
		const hy = Math.max(0, Math.min(h - 1, Math.round(bitmap.hotY)));
		const key = `1|${hx},${hy}|${bitmap.dataUrl}`;
		const hit = this.cssCursorCache.get(key);
		if (hit !== undefined) return hit ?? 'default';
		const value = `url("${bitmap.dataUrl}") ${hx} ${hy}, default`;
		if (this.cssCursorCache.size > 64) this.cssCursorCache.clear();
		this.cssCursorCache.set(key, value);
		return value;
	}

	private getCanvasRect(): DOMRect {
		if (!this.canvasRectCache) {
			this.canvasRectCache = this.canvas.getBoundingClientRect();
			this.paintedRectCache = null;
		}
		return this.canvasRectCache;
	}

	private placeDomCursor(clientX: number, clientY: number): void {
		const el = this.virtualCursorEl;
		if (!el || !this.domCursorVisible) return;
		// Keep the Windows cursor at crisp native 1:1 desktop size regardless of guest resolution.
		const dpr = window.devicePixelRatio || 1;
		const x = Math.round((clientX - this.activeCursorHotX) * dpr) / dpr;
		const y = Math.round((clientY - this.activeCursorHotY) * dpr) / dpr;
		el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
	}

	private renderVirtualCursorOverlay(): void {
		if (!this.domCursorVisible) return;
		if (this.isPointerLocked()) {
			const rect = this.getCanvasRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const coords = this.virtualCursor.mapToDisplayCoords(rect, this.getEffectiveFitMode());
			this.placeDomCursor(coords.left, coords.top);
			return;
		}
		if (this.lastPointerClientX >= 0) this.placeDomCursor(this.lastPointerClientX, this.lastPointerClientY);
	}

	private syncHostCursorState(): void {
		const locked = this.isPointerLocked();
		// Host DOM owns cursor rendering across both graphical Windows and DOS text-mode INT 33h
		// apps unless the guest requested raw relative capture under Pointer Lock (a game drawing
		// its own crosshair).
		this.hostDomCursorActive = !(locked && this.guestRawCapture);
		this.updateCanvasCursor();
	}

	// tell the worker whether the host draws the cursor and whether the pointer is over the
	// guest: the worker hides the guest's own cursor only while the host one is on screen
	private postHostCursorState(): void {
		const inside = this.isPointerLocked() || this.pointerInsideVideo;
		if (this.lastSentHostCursor === this.hostDomCursorActive && this.lastSentPointerInside === inside) return;
		this.lastSentHostCursor = this.hostDomCursorActive;
		this.lastSentPointerInside = inside;
		this.postToWorker({ type: 'set-host-cursor', active: this.hostDomCursorActive, pointerInside: inside });
	}

	private updateCanvasCursor(): void {
		const locked = this.isPointerLocked();
		const live = this.running && !this.paused && this.mouseEnabled;
		const over = locked
			? !this.guestRawCapture
			: this.mouseIntegration && (this.pointerInsideVideo || this.pointerInsideContainer);
		const allowGuestHide = locked || this.guestRawCapture;
		const picked = allowGuestHide && this.guestCursorHidden && this.guestSystemCursor ? null : this.pickCursorBitmap();
		const cssCandidate =
			live && this.hostDomCursorActive && (over || this.mouseIntegration) && picked && !locked
				? this.cssCursorFor(picked.bitmap)
				: null;
		const policy = computeVibeDosCanvasCursorPolicy({
			live,
			over,
			locked,
			guestRawCapture: this.guestRawCapture,
			hostDomCursorActive: this.hostDomCursorActive,
			guestMouseActive: this.guestMouseActive,
			guestSoftwareCursor: this.guestSoftwareCursor,
			guestHasHardwareCursor: this.guestHasHardwareCursor,
			guestCursorHidden: this.guestCursorHidden,
			hasSystemCursor: this.guestSystemCursor !== null,
			hasPickedBitmap: picked !== null,
			cssCursor: cssCandidate,
		});
		const { showDom, showOverlay, guestDrawsOwn, cursor, hideHostCursor } = policy;
		// Do not arm fallbackCursorTimer when guestDrawsOwn is true: framebuffer sprite
		// scraping is disabled, so forcing a fallback CSS arrow after 700ms paints a
		// duplicate cursor over an unsuppressed guest software cursor.
		if (!guestDrawsOwn && this.fallbackCursorTimer) {
			this.clearFallbackCursorTimer();
		}
		const guestCursorActive = hideHostCursor && (locked || showDom || guestDrawsOwn);
		if (this.lastCursorHiddenClass !== hideHostCursor) {
			this.lastCursorHiddenClass = hideHostCursor;
			this.container.classList.toggle('cursor-hidden', hideHostCursor);
		}
		if (this.lastGuestCursorActiveClass !== guestCursorActive) {
			this.lastGuestCursorActiveClass = guestCursorActive;
			this.container.classList.toggle('vibebox-guest-cursor-active', guestCursorActive);
		}
		if (this.lastAppliedCursor !== cursor) {
			this.lastAppliedCursor = cursor;
			this.canvas.style.setProperty('cursor', cursor, 'important');
			this.container.style.setProperty('cursor', cursor, 'important');
			if (document.body) document.body.style.setProperty('cursor', cursor, 'important');
			if (document.documentElement) document.documentElement.style.setProperty('cursor', cursor, 'important');
		}
		// Keep the parent VM viewport and bottom statusbar chin synced to the active guest cursor
		// even when the pointer crosses out of the iframe onto the bottom statusbar margin.
		const parentCursor =
			live && this.hostDomCursorActive && picked && !locked
				? (this.cssCursorFor(picked.bitmap) ?? cursor)
				: cursor;
		if (this.lastSentHostCssCursor !== parentCursor) {
			this.lastSentHostCssCursor = parentCursor;
			this.postToParent({ type: 'host-cursor', cursor: parentCursor });
		}

		if (showOverlay && picked) {
			const { bitmap, kind } = picked;
			const el = this.ensureVirtualCursorElement();
			const img = this.virtualCursorImg;
			if (img && img.getAttribute('src') !== bitmap.dataUrl) img.src = bitmap.dataUrl;
			if (img) {
				img.width = bitmap.width;
				img.height = bitmap.height;
			}
			this.activeCursorHotX = bitmap.hotX;
			this.activeCursorHotY = bitmap.hotY;
			el.style.width = `${bitmap.width}px`;
			el.style.height = `${bitmap.height}px`;
			el.dataset.shape = kind;
			el.style.display = 'block';
			this.domCursorVisible = true;
			this.renderVirtualCursorOverlay();
		} else {
			this.hideVirtualCursor();
			if (this.virtualCursorEl && !picked) {
				this.virtualCursorEl.dataset.shape = 'guest';
			}
		}
		this.postHostCursorState();
	}

	private resetMouseSync(): void {
		this.cancelPendingMouseMoveFlush();
		this.mouseSynced = false;
		this.guestMouseX = Math.floor(this.nativeWidth / 2);
		this.guestMouseY = Math.floor(this.nativeHeight / 2);
		this.virtualCursor.setBounds(this.nativeWidth, this.nativeHeight);
		this.virtualCursor.setPosition(this.guestMouseX, this.guestMouseY);
		this.lastMouseButtons = 0;
		this.lockedDelta.reset();
	}

	private pushHardwareScancode(scancode: number, wake = true): void {
		if (!this.worker) return;
		const code = scancode & 0xff;
		if (this.sharedBridge?.isShared) {
			const ctrl = this.sharedBridge.ctrl;
			const head = Atomics.load(ctrl, CTRL_KEY_HEAD);
			const tail = Atomics.load(ctrl, CTRL_KEY_TAIL);
			const nextTail = (tail + 1) & CTRL_KEY_RING_MASK;
			if (nextTail !== head) {
				Atomics.store(ctrl, CTRL_KEY_RING_BASE + tail, KEY_RING_HARDWARE_FLAG | (code << 8));
				Atomics.store(ctrl, CTRL_KEY_TAIL, nextTail);
				if (wake) this.postToWorker({ type: 'wake' });
				return;
			}
		}
		this.postToWorker({ type: 'key', scancode: code, hardware: true });
	}

	private pushScancodeSequence(codes: readonly number[], wake = true): void {
		if (!this.worker || codes.length === 0) return;
		const lastIdx = codes.length - 1;
		for (let i = 0; i < codes.length; i++) {
			this.pushHardwareScancode(codes[i] & 0xff, wake && i === lastIdx);
		}
	}

	private pushBiosKey(scancode: number, ascii: number, wake = true): void {
		if (!this.worker || this.isProtectedModeWindows) return;
		const code = scancode & 0xff;
		const ch = ascii & 0xff;
		if (this.sharedBridge?.isShared && this.sharedBridge.pushKey(code, ch)) {
			if (wake) this.postToWorker({ type: 'wake' });
			return;
		}
		this.postToWorker({ type: 'key', scancode: code, ascii: ch, hardware: false });
	}

	private pushMouse(x: number, y: number, buttons: number, sync = false): void {
		const mask = buttons & 0x07;
		this.lastMouseButtons = mask;
		if (!this.worker) return;
		// Route mouse events exclusively over ordered postMessage so moves and button edges
		// are never double-delivered or reordered against SharedControlBridge.setMouse().
		// SandboXP direct-RAM mouse, corner-homing sync, and micro-stepping are applied inside vibeDosWorkerEntry.
		this.postToWorker({ type: 'mouse', x, y, buttons: mask, sync });
	}

	private pushMouseDelta(dx: number, dy: number, buttons: number): void {
		const mask = buttons & 0x07;
		this.lastMouseButtons = mask;
		if (!this.worker) return;
		this.postToWorker({ type: 'mouse-delta', dx, dy, buttons: mask });
	}

	private flushPendingMouseMove(): void {
		if (this.mouseFlushTimer !== null) {
			clearTimeout(this.mouseFlushTimer);
			this.mouseFlushTimer = null;
		}
		const pending = this.pendingMouseMove;
		if (!pending) return;
		this.pendingMouseMove = null;
		this.lastMouseSendMs = performance.now();
		this.pushMouse(pending.x, pending.y, pending.buttons, false);
	}

	private cancelPendingMouseMoveFlush(): void {
		if (this.mouseFlushTimer !== null) {
			clearTimeout(this.mouseFlushTimer);
			this.mouseFlushTimer = null;
		}
		this.pendingMouseMove = null;
	}

	// send from the pointer event itself; only a burst faster than the guest can take waits
	// for a trailing timer, so no animation frame sits between the host pointer and the guest
	private schedulePendingMouseMoveFlush(): void {
		const wait = MOUSE_MOVE_MIN_INTERVAL_MS - (performance.now() - this.lastMouseSendMs);
		if (wait <= 0) {
			this.flushPendingMouseMove();
			return;
		}
		if (this.mouseFlushTimer !== null) return;
		this.mouseFlushTimer = setTimeout(() => {
			this.mouseFlushTimer = null;
			this.flushPendingMouseMove();
		}, wait);
	}

	private syncGuestCursorTo(
		targetX: number,
		targetY: number,
		buttons: number,
		isButtonEdge: boolean,
		forceSync = false
	): void {
		const maxX = Math.max(0, this.nativeWidth - 1);
		const maxY = Math.max(0, this.nativeHeight - 1);
		const tx = Math.max(0, Math.min(maxX, Math.round(targetX)));
		const ty = Math.max(0, Math.min(maxY, Math.round(targetY)));

		if (!this.mouseSynced || forceSync) {
			this.cancelPendingMouseMoveFlush();
			this.mouseSynced = true;
			this.guestMouseX = tx;
			this.guestMouseY = ty;
			// Never request corner-homing sync on a button edge (pointerdown/pointerup)
			// so clicks are delivered immediately without being buried behind homing packets.
			this.pushMouse(tx, ty, buttons, !isButtonEdge);
			return;
		}

		if (
			!isButtonEdge &&
			tx === this.guestMouseX &&
			ty === this.guestMouseY &&
			(buttons & 0x07) === this.lastMouseButtons
		) {
			return;
		}

		this.guestMouseX = tx;
		this.guestMouseY = ty;
		if (isButtonEdge) {
			// Button presses/releases flush immediately at the exact cursor coordinate.
			this.cancelPendingMouseMoveFlush();
			this.pushMouse(tx, ty, buttons, false);
		} else {
			this.pendingMouseMove = { x: tx, y: ty, buttons };
			this.schedulePendingMouseMoveFlush();
		}
	}

	private lockMouse(): void {
		if (typeof this.canvas.requestPointerLock !== 'function') return;
		if (document.pointerLockElement === this.canvas) return;
		const target: PointerLockTarget = this.canvas;
		const requestFallbackLock = (): void => {
			try {
				const fallback = target.requestPointerLock();
				if (fallback && typeof fallback.catch === 'function') {
					fallback.catch(() => undefined);
				}
			} catch {
				// Pointer lock is optional and may be rejected outside a direct user gesture.
			}
		};
		try {
			const res = target.requestPointerLock({ unadjustedMovement: true });
			if (res && typeof res.catch === 'function') {
				res.catch(requestFallbackLock);
			}
		} catch {
			requestFallbackLock();
		}
	}

	private unlockMouse(): void {
		if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
			try {
				document.exitPointerLock();
			} catch {
				// Ignore exitPointerLock errors.
			}
		}
	}

	private attachDomListeners(): void {
		const invalidateCaches = (): void => {
			this.canvasRectCache = null;
			this.paintedRectCache = null;
		};
		this.container.addEventListener('scroll', invalidateCaches, { passive: true });
		window.addEventListener('scroll', invalidateCaches, { passive: true, capture: true });

		const isInputActive = (): boolean => {
			if (!this.running || this.paused || !this.worker) return false;
			if (!this.keyboardEnabled) return false;
			return this.focused || document.hasFocus();
		};

		window.addEventListener('keydown', (event: KeyboardEvent) => {
			if (this.isPointerLocked()) {
				if (
					event.code === 'ControlRight' ||
					(event.ctrlKey && event.altKey && event.key.toLowerCase() === 'g')
				) {
					event.preventDefault();
					event.stopPropagation();
					this.unlockMouse();
					this.releaseAllHeldKeys();
					return;
				}
			}
			if (!isInputActive()) return;
			if (isCtrlAltDelChord(event)) {
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat) {
					this.releaseAllHeldKeys();
					void sendSpacedCtrlAltDel((codes) => {
						this.pushScancodeSequence(codes, true);
					});
				}
				return;
			}
			const res = this.keyTracker.handleKeyDown(event);
			if (res.handled) {
				event.preventDefault();
				event.stopPropagation();
			}
			if (res.codes.length > 0) {
				this.pushScancodeSequence(res.codes, true);
			}
		}, true);

		window.addEventListener('keyup', (event: KeyboardEvent) => {
			const active = isInputActive();
			if (active && isCtrlAltDelChord(event)) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			const res = this.keyTracker.handleKeyUp(event, active);
			if (res.handled) {
				event.preventDefault();
				event.stopPropagation();
			}
			if (res.codes.length > 0 && this.worker && !this.paused) {
				this.pushScancodeSequence(res.codes, true);
			}
		}, true);

		window.addEventListener('focus', () => {
			this.focused = true;
			this.canvas.focus({ preventScroll: true });
			this.postToParent({ type: 'focus-request' });
		});

		window.addEventListener('blur', () => {
			this.focused = false;
			this.pointerInsideVideo = false;
			this.pointerInsideContainer = false;
			this.hideVirtualCursor();
			this.updateCanvasCursor();
			this.releaseAllHeldKeys();
			this.releaseHeldMouseButtons();
		});

		document.addEventListener('visibilitychange', () => {
			if (document.hidden) {
				this.focused = false;
				this.pointerInsideVideo = false;
				this.pointerInsideContainer = false;
				this.hideVirtualCursor();
				this.updateCanvasCursor();
				this.releaseAllHeldKeys();
				this.releaseHeldMouseButtons();
			}
			this.syncGpuActiveState();
			if (!document.hidden) {
				this.resumeFallbackDisplayIfVisible();
			}
		});

		const pointerButtonBit = (button: number): number =>
			button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0;

		const forwardMouse = (
			event: PointerEvent,
			edge: 'enter' | 'move' | 'down' | 'up' = 'move'
		): void => {
			if (edge === 'enter' || edge === 'move' || edge === 'down') {
				const wasInsideContainer = this.pointerInsideContainer;
				this.pointerInsideContainer = true;
				if (!wasInsideContainer) {
					this.updateCanvasCursor();
				}
			}
			// the visible cursor follows the host pointer first, whatever the guest is doing
			this.lastPointerClientX = event.clientX;
			this.lastPointerClientY = event.clientY;
			if (!this.isPointerLocked()) this.placeDomCursor(event.clientX, event.clientY);
			if (!this.running || this.paused || !this.worker || !this.mouseEnabled) return;
			let buttons = event.buttons & 0x07;
			if (edge === 'down') {
				buttons |= pointerButtonBit(event.button);
			} else if (edge === 'up') {
				buttons &= ~pointerButtonBit(event.button);
			}

			if (this.isPointerLocked()) {
				const isButtonEdge = edge === 'down' || edge === 'up';
				if (this.guestRawCapture) {
					// Guest explicitly entered raw relative capture (e.g. 3D game): forward raw
					// movementX/Y with sub-pixel remainder accumulation and no screen clamping.
					const { dx, dy } = this.lockedDelta.add(
						event.movementX || 0,
						event.movementY || 0
					);
					if (dx !== 0 || dy !== 0 || isButtonEdge || buttons !== this.lastMouseButtons) {
						this.pushMouseDelta(dx, dy, buttons);
					}
					return;
				}
				// Desktop Pointer Lock mode (e.g. Mouse Integration OFF): host DOM owns the cursor
				// at 120Hz with Windows pointer speed and ballistic acceleration, syncing exact (x, y)
				// straight into the guest kernel without letting the emulated CPU throttle pointer motion.
				const moved = this.virtualCursor.applyDelta(
					event.movementX || 0,
					event.movementY || 0,
					event.timeStamp
				);
				this.renderVirtualCursorOverlay();
				this.syncGuestCursorTo(moved.x, moved.y, buttons, isButtonEdge);
				return;
			}

			// In Mouse Integration OFF mode, ignore all pointer events until pointer lock is acquired.
			if (!this.mouseIntegration) {
				return;
			}

			const rect = this.getCanvasRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const fitMode = this.getEffectiveFitMode();
			const mapped = mapClientToGuestCoords(
				event.clientX,
				event.clientY,
				rect,
				this.nativeWidth,
				this.nativeHeight,
				fitMode
			);
			const wasInside = this.pointerInsideVideo;
			if (mapped.inside !== this.pointerInsideVideo) {
				this.pointerInsideVideo = mapped.inside;
				this.updateCanvasCursor();
			}
			if (!mapped.inside && !this.pointerInsideContainer && edge === 'move' && buttons === 0) {
				return;
			}
			const isButtonEdge = edge === 'down' || edge === 'up';
			const enteredVideo = !isButtonEdge && mapped.inside && (edge === 'enter' || !wasInside);
			this.syncGuestCursorTo(
				mapped.x,
				mapped.y,
				buttons,
				isButtonEdge,
				enteredVideo
			);
		};

		this.onCanvasPointerEnter = (event: PointerEvent) => {
			invalidateCaches();
			if (!this.pointerInsideContainer) {
				this.pointerInsideContainer = true;
				this.updateCanvasCursor();
			}
			forwardMouse(event, 'enter');
		};
		this.onCanvasPointerLeave = (event: PointerEvent) => {
			const staysInContainer =
				event.relatedTarget instanceof Node && this.container.contains(event.relatedTarget);
			if (this.seamlessMode && this.port && !staysInContainer) {
				this.lastSeamlessPointerSentMs = performance.now();
				this.postToParent({ type: 'seamless-pointer', normX: -1, normY: -1 });
			}
			this.pointerInsideVideo = false;
			if (!this.isPointerLocked() && !staysInContainer) {
				this.pointerInsideContainer = false;
				this.hideVirtualCursor();
			}
			this.updateCanvasCursor();
		};
		this.onCanvasPointerMove = (event: PointerEvent) => {
			if (this.seamlessMode && this.port) {
				const now = performance.now();
				if (now - this.lastSeamlessPointerSentMs >= 32) {
					const rect = this.getCanvasRect();
					if (rect.width > 0 && rect.height > 0) {
						this.lastSeamlessPointerSentMs = now;
						const normX = (event.clientX - rect.left) / rect.width;
						const normY = (event.clientY - rect.top) / rect.height;
						this.postToParent({ type: 'seamless-pointer', normX, normY });
					}
				}
			}
			forwardMouse(event, 'move');
		};
		this.onCanvasPointerDown = (event: PointerEvent) => {
			invalidateCaches();
			this.focused = true;
			window.focus();
			this.canvas.focus({ preventScroll: true });
			this.postToParent({ type: 'focus-request' });
			if (!this.mouseIntegration && !this.isPointerLocked()) {
				if (this.running && !this.paused && this.mouseEnabled) {
					this.lockMouse();
				}
				return;
			}
			// Keep pointermove and pointerup flowing while dragging guest scrollbars or windows near the canvas edge.
			if (!this.isPointerLocked() && this.mouseIntegration) {
				try {
					this.canvas.setPointerCapture(event.pointerId);
				} catch {
					// Synthetic or non-capturable pointer event.
				}
			}
			forwardMouse(event, 'down');
		};
		this.onCanvasPointerUp = (event: PointerEvent) => {
			try {
				if (this.canvas.hasPointerCapture(event.pointerId)) {
					this.canvas.releasePointerCapture(event.pointerId);
				}
			} catch {
				// Already released or synthetic event.
			}
			forwardMouse(event, 'up');
		};
		this.onCanvasPointerCancel = (event: PointerEvent) => {
			try {
				if (this.canvas.hasPointerCapture(event.pointerId)) {
					this.canvas.releasePointerCapture(event.pointerId);
				}
			} catch {
				// Already released or synthetic event.
			}
			this.releaseHeldMouseButtons();
		};
		this.onCanvasContextMenu = (event: MouseEvent) => {
			event.preventDefault();
		};
		this.bindCanvasListeners(this.canvas);
		this.container.addEventListener('contextmenu', this.onCanvasContextMenu);
		// Wheel input: a notch is 100 px in Chromium (deltaMode 0), 3 lines in Firefox (deltaMode
		// 1) and a page in page mode; smaller trackpad deltas add up until they make a notch.
		this.container.addEventListener(
			'wheel',
			(event: WheelEvent) => {
				if (!this.running || this.paused || !this.worker || !this.mouseEnabled) return;
				if (!this.isPointerLocked()) {
					if (!this.mouseIntegration) return;
					if (!this.pointerInsideVideo) {
						const rect = this.getCanvasRect();
						if (rect.width <= 0 || rect.height <= 0) return;
						const mapped = mapClientToGuestCoords(
							event.clientX,
							event.clientY,
							rect,
							this.nativeWidth,
							this.nativeHeight,
							this.getEffectiveFitMode()
						);
						if (!mapped.inside) return;
						this.pointerInsideVideo = true;
					}
				}
				event.preventDefault();
				if (event.deltaY === 0) return;
				// Emit Firefox line-mode notches immediately; in pixel mode ensure >=24px wheel
				// ticks never drop while smoothing smaller touchpad deltas across a 600ms window.
				if (event.deltaMode === 1) {
					this.wheelRemainder = 0;
					const notches =
						event.deltaY >= 0
							? Math.max(1, Math.round(event.deltaY / 3))
							: -Math.max(1, Math.round(Math.abs(event.deltaY) / 3));
					// deltaY > 0 scrolls down; the worker takes positive notches as up
					this.postToWorker({ type: 'mouse-wheel', notches: -notches, buttons: this.lastMouseButtons });
					return;
				}
				const unit = event.deltaMode === 2 ? 1 : 100;
				const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
				const step = event.deltaY / unit;
				if (
					(this.wheelRemainder !== 0 && Math.sign(step) !== Math.sign(this.wheelRemainder)) ||
					now - this.lastWheelTime > 600
				) {
					this.wheelRemainder = 0;
				}
				this.lastWheelTime = now;
				this.wheelRemainder += step;
				let notches = Math.trunc(this.wheelRemainder);
				if (notches !== 0) {
					this.wheelRemainder -= notches;
				} else if (event.deltaMode === 0 && Math.abs(event.deltaY) >= 24) {
					notches = Math.sign(event.deltaY);
					this.wheelRemainder = 0;
				}
				if (notches === 0) return;
				// deltaY > 0 scrolls down; the worker takes positive notches as up
				this.postToWorker({ type: 'mouse-wheel', notches: -notches, buttons: this.lastMouseButtons });
			},
			{ passive: false }
		);
		this.container.addEventListener('pointerenter', (event: PointerEvent) => {
			if (!this.pointerInsideContainer) {
				this.pointerInsideContainer = true;
				this.updateCanvasCursor();
			}
			if (event.target !== this.canvas) {
				forwardMouse(event, 'enter');
			}
		});
		this.container.addEventListener('pointermove', (event: PointerEvent) => {
			if (event.target === this.canvas) return;
			if (!this.pointerInsideContainer) {
				this.pointerInsideContainer = true;
				this.updateCanvasCursor();
			}
			forwardMouse(event, 'move');
		});
		this.container.addEventListener('pointerleave', () => {
			this.pointerInsideContainer = false;
			this.pointerInsideVideo = false;
			if (!this.isPointerLocked()) this.hideVirtualCursor();
			this.updateCanvasCursor();
		});
		this.container.addEventListener('pointerdown', (event: PointerEvent) => {
			if (event.target === this.canvas) return;
			this.focused = true;
			window.focus();
			this.canvas.focus({ preventScroll: true });
			this.postToParent({ type: 'focus-request' });
			if (!this.mouseIntegration && !this.isPointerLocked()) {
				if (this.running && !this.paused && this.mouseEnabled) {
					this.lockMouse();
				}
				return;
			}
			forwardMouse(event, 'down');
		});

		window.addEventListener('pointerup', (event: PointerEvent) => {
			if (this.lastMouseButtons === 0) return;
			if (event.target === this.canvas) return;
			const nextButtons = (event.buttons & 0x07) & ~pointerButtonBit(event.button);
			if (!this.mouseIntegration) {
				this.pushMouseDelta(0, 0, nextButtons);
				return;
			}
			this.syncGuestCursorTo(this.guestMouseX, this.guestMouseY, nextButtons, true);
		});

		document.addEventListener('pointerlockchange', () => {
			const locked = this.isPointerLocked();
			this.lockedDelta.reset();
			if (locked) {
				this.virtualCursor.setBounds(this.nativeWidth, this.nativeHeight);
				this.virtualCursor.setPosition(this.guestMouseX, this.guestMouseY);
			}
			this.syncHostCursorState();
			this.postToParent({ type: 'pointer-lock', locked });
		});

		const onWindowResize = (): void => {
			invalidateCaches();
			this.applyViewportFit();
		};
		window.addEventListener('resize', onWindowResize);

		if (typeof ResizeObserver === 'function') {
			this.containerResizeObserver = new ResizeObserver((entries) => {
				invalidateCaches();
				const containerEntry = entries.find((entry) => entry.target === this.container);
				const rect = containerEntry?.contentRect;
				this.applyViewportFit(rect?.width, rect?.height);
			});
			this.containerResizeObserver.observe(this.container);
			this.containerResizeObserver.observe(this.canvas);
		}

		window.addEventListener('pagehide', () => {
			window.removeEventListener('scroll', invalidateCaches, true);
			window.removeEventListener('resize', onWindowResize);
			if (this.onCanvasContextMenu) {
				this.container.removeEventListener('contextmenu', this.onCanvasContextMenu);
			}
			this.containerResizeObserver?.disconnect();
			this.containerResizeObserver = null;
			this.clearHelloRetry();
			this.clearFallbackCursorTimer();
			this.stopGuestCursorAnim();
			this.stopLoop();
			this.terminateWorker();
			this.shutdownGpuWorker();
			if (this.port) {
				this.port.onmessage = null;
				try {
					this.port.close();
				} catch {
					// Ignore close errors during teardown.
				}
				this.port = null;
			}
		});
	}
}

if (
	typeof document !== 'undefined' &&
	document.getElementById('screen_container') &&
	document.getElementById('screen_canvas')
) {
	new VibeDosHostApp();
}
