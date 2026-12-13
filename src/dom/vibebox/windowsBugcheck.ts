// Era-accurate Windows BugCheck (BSOD) DOM renderer for all 16 Windows editions
// supported by vibeBox (Win 1.x through Win 11). Used when a Windows VM encounters
// a boot, restore, disk, or engine error so failures present as authentic Windows
// stop screens matching the guest OS era.

import type { WindowsBootSplashKind } from './osBootSplash';

export type WindowsBugcheckEra =
	| 'win9x'
	| 'winnt'
	| 'win2k'
	| 'winxp'
	| 'win81'
	| 'win10'
	| 'win11';

export interface WindowsBugcheckInfo {
	readonly stopCodeHex: string;
	readonly stopCodeName: string;
	readonly params: readonly [string, string, string, string];
	readonly detail: string;
	readonly failedModule: string;
	readonly exceptionCode: string;
	readonly exceptionAddr: string;
}

const KNOWN_STOP_CODES: ReadonlyArray<{
	readonly name: string;
	readonly hex: string;
	readonly module: string;
	readonly exc: string;
}> = [
	{ name: 'INACCESSIBLE_BOOT_DEVICE', hex: '0x0000007B', module: 'atapi.sys', exc: '0E' },
	{ name: 'UNMOUNTABLE_BOOT_VOLUME', hex: '0x000000ED', module: 'ntfs.sys', exc: '0E' },
	{ name: 'KERNEL_DATA_INPAGE_ERROR', hex: '0x0000007A', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'IRQL_NOT_LESS_OR_EQUAL', hex: '0x0000000A', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'PAGE_FAULT_IN_NONPAGED_AREA', hex: '0x00000050', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'KMODE_EXCEPTION_NOT_HANDLED', hex: '0x0000001E', module: 'ntoskrnl.exe', exc: '0D' },
	{ name: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', hex: '0x0000007E', module: 'ntoskrnl.exe', exc: '0D' },
	{ name: 'CRITICAL_PROCESS_DIED', hex: '0x000000EF', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'MEMORY_MANAGEMENT', hex: '0x0000001A', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'BAD_POOL_HEADER', hex: '0x00000019', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'BAD_POOL_CALLER', hex: '0x000000C2', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL', hex: '0x000000D1', module: 'atapi.sys', exc: '0E' },
	{ name: 'NTFS_FILE_SYSTEM', hex: '0x00000024', module: 'ntfs.sys', exc: '0E' },
	{ name: 'FAT_FILE_SYSTEM', hex: '0x00000023', module: 'fastfat.sys', exc: '0E' },
	{ name: 'UNEXPECTED_KERNEL_MODE_TRAP', hex: '0x0000007F', module: 'ntoskrnl.exe', exc: '06' },
	{ name: 'MACHINE_CHECK_EXCEPTION', hex: '0x0000009C', module: 'hal.dll', exc: '0D' },
	{ name: 'CLOCK_WATCHDOG_TIMEOUT', hex: '0x00000101', module: 'hal.dll', exc: '0D' },
	{ name: 'WHEA_UNCORRECTABLE_ERROR', hex: '0x00000124', module: 'hal.dll', exc: '0D' },
	{ name: 'HAL_INITIALIZATION_FAILED', hex: '0x0000005C', module: 'hal.dll', exc: '0D' },
];

export function getBugcheckEra(kind: WindowsBootSplashKind): WindowsBugcheckEra {
	switch (kind) {
		case 'win1':
		case 'win2':
		case 'win30':
		case 'win31':
		case 'win95':
		case 'win98':
		case 'winme':
			return 'win9x';
		case 'winnt31':
		case 'winnt35':
		case 'winnt4':
			return 'winnt';
		case 'win2k':
			return 'win2k';
		case 'winxp':
		case 'win7':
			return 'winxp';
		case 'win81':
			return 'win81';
		case 'win10':
			return 'win10';
		case 'win11':
			return 'win11';
	}
}

function sanitizeErrorDetail(raw: string): string {
	const cleaned = raw
		.replace(/^Boot error:\s*/i, '')
		.replace(/[\r\n]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned) return 'Boot device or system image could not be initialized.';
	return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

function hashToHex32(input: string, seed: number): string {
	let h = seed >>> 0;
	for (let i = 0; i < input.length; i++) {
		h = Math.imul(h ^ input.charCodeAt(i), 0x01000193) >>> 0;
	}
	return `0x${h.toString(16).toUpperCase().padStart(8, '0')}`;
}

export function mapBootErrorToBugcheck(errorText: string): WindowsBugcheckInfo {
	const detail = sanitizeErrorDetail(errorText);
	const upper = detail.toUpperCase();
	const lower = detail.toLowerCase();

	let stopCodeName = 'INACCESSIBLE_BOOT_DEVICE';
	let stopCodeHex = '0x0000007B';
	let failedModule = 'atapi.sys';
	let exceptionCode = '0E';

	const explicitName = KNOWN_STOP_CODES.find((entry) => upper.includes(entry.name));
	const hexMatch = detail.match(/\b0x([0-9a-f]{2,8})\b/i);
	const explicitHex = hexMatch
		? `0x${hexMatch[1].toUpperCase().padStart(8, '0')}`
		: null;

	if (explicitName) {
		stopCodeName = explicitName.name;
		stopCodeHex = explicitHex ?? explicitName.hex;
		failedModule = explicitName.module;
		exceptionCode = explicitName.exc;
	} else if (explicitHex) {
		const byHex = KNOWN_STOP_CODES.find((entry) => entry.hex === explicitHex);
		stopCodeHex = explicitHex;
		if (byHex) {
			stopCodeName = byHex.name;
			failedModule = byHex.module;
			exceptionCode = byHex.exc;
		}
	} else if (
		/\b(restore|snapshot|saved\s+state|vds1|corrupt|checksum|brotli|decompress|invalid\s+state)\b/.test(lower)
	) {
		stopCodeName = 'KERNEL_DATA_INPAGE_ERROR';
		stopCodeHex = '0x0000007A';
		failedModule = 'ntoskrnl.exe';
		exceptionCode = '0E';
	} else if (
		/\b(memory|oom|out\s+of\s+memory|alloc|sharedarraybuffer|rangeerror)\b/.test(lower)
	) {
		stopCodeName = 'MEMORY_MANAGEMENT';
		stopCodeHex = '0x0000001A';
		failedModule = 'ntoskrnl.exe';
		exceptionCode = '0E';
	} else if (/\b(timeout|timed\s+out|watchdog|unresponsive)\b/.test(lower)) {
		stopCodeName = 'CLOCK_WATCHDOG_TIMEOUT';
		stopCodeHex = '0x00000101';
		failedModule = 'hal.dll';
		exceptionCode = '0D';
	} else if (
		/\b(worker|wasm|unreachable|panic|abort|trap|exception|crash|terminated)\b/.test(lower)
	) {
		stopCodeName = 'KMODE_EXCEPTION_NOT_HANDLED';
		stopCodeHex = '0x0000001E';
		failedModule = 'ntoskrnl.exe';
		exceptionCode = '0D';
	} else if (
		/\b(disk|vpack|image|sector|volume|storage|boot|iso|cdrom|floppy|fetch|network|http|404|502|503|failed\s+to\s+load)\b/.test(
			lower
		)
	) {
		stopCodeName = 'INACCESSIBLE_BOOT_DEVICE';
		stopCodeHex = '0x0000007B';
		failedModule = /\b(ntfs|volume)\b/.test(lower) ? 'ntfs.sys' : 'atapi.sys';
		exceptionCode = '0E';
	}

	const p1 = hashToHex32(detail, 0xf78d2524);
	const p2 = '0xC0000034';
	const p3 = '0x00000000';
	const p4 = '0x00000000';
	const addrOffset = hashToHex32(detail, 0xc0011e36).slice(2);

	return {
		stopCodeHex,
		stopCodeName,
		params: [p1, p2, p3, p4],
		detail,
		failedModule,
		exceptionCode,
		exceptionAddr: `0028:${addrOffset}`,
	};
}

function makeDiv(className: string, text?: string): HTMLDivElement {
	const el = document.createElement('div');
	el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

function makeSpan(className: string, text: string): HTMLSpanElement {
	const el = document.createElement('span');
	el.className = className;
	el.textContent = text;
	return el;
}

function makeSvgNode(tag: string): Element {
	if (typeof document.createElementNS === 'function') {
		return document.createElementNS('http://www.w3.org/2000/svg', tag);
	}
	return document.createElement(tag);
}

// ISO/IEC 18004 QR Code Version 3-M (29x29, 44 data codewords, 26 RS EC codewords)
// Zero-dependency encoder used to render a real scannable QR code for
// https://www.windows.com/stopcode on Windows 10 and Windows 11 bugchecks.

export const WINDOWS_STOPCODE_URL = 'https://www.windows.com/stopcode';

const QR_VERSION = 3;
const QR_SIZE = 17 + 4 * QR_VERSION; // 29
const QR_QUIET_ZONE = 4;
const QR_DATA_CODEWORDS = 44;
const QR_EC_CODEWORDS = 26;
const QR_EC_LEVEL_M_BITS = 0; // ISO/IEC 18004 Table 25: M = 00

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
	let x = 1;
	for (let i = 0; i < 255; i++) {
		GF_EXP[i] = x;
		GF_LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i++) {
		GF_EXP[i] = GF_EXP[i - 255];
	}
}

function gfMul(a: number, b: number): number {
	if (a === 0 || b === 0) return 0;
	return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
	let poly = new Uint8Array([1]);
	for (let i = 0; i < degree; i++) {
		const next = new Uint8Array(poly.length + 1);
		const root = GF_EXP[i];
		for (let j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], root);
		}
		poly = next;
	}
	return poly;
}

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
	const gen = rsGeneratorPoly(ecCount);
	const rem = new Uint8Array(ecCount);
	for (let i = 0; i < data.length; i++) {
		const factor = data[i] ^ rem[0];
		rem.copyWithin(0, 1);
		rem[ecCount - 1] = 0;
		if (factor !== 0) {
			for (let j = 0; j < ecCount; j++) {
				rem[j] ^= gfMul(gen[j + 1], factor);
			}
		}
	}
	return rem;
}

function computeFormatBits(ecLevelBits: number, mask: number): number {
	const data = ((ecLevelBits & 3) << 3) | (mask & 7);
	let rem = data << 10;
	for (let i = 14; i >= 10; i--) {
		if (rem & (1 << i)) {
			rem ^= 0x537 << (i - 10);
		}
	}
	return ((data << 10) | rem) ^ 0x5412;
}

function encodeByteModeDataCodewords(text: string, capacity: number): Uint8Array {
	const bytes = new TextEncoder().encode(text);
	const bitLen = 4 + 8 + bytes.length * 8;
	if (bitLen > capacity * 8) {
		throw new Error(`QR Version 3-M payload exceeds ${capacity} bytes (${bytes.length} input bytes)`);
	}

	const bits: number[] = [];
	const pushBits = (val: number, count: number): void => {
		for (let i = count - 1; i >= 0; i--) {
			bits.push((val >>> i) & 1);
		}
	};

	pushBits(0b0100, 4); // Byte mode indicator
	pushBits(bytes.length, 8); // 8-bit character count for Version 1-9
	for (let i = 0; i < bytes.length; i++) {
		pushBits(bytes[i], 8);
	}

	// Up to 4-bit terminator
	const terminatorLen = Math.min(4, capacity * 8 - bits.length);
	for (let i = 0; i < terminatorLen; i++) bits.push(0);

	// Pad to byte boundary
	while ((bits.length & 7) !== 0) bits.push(0);

	const out = new Uint8Array(capacity);
	let byteIdx = 0;
	for (let i = 0; i < bits.length; i += 8) {
		let b = 0;
		for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
		out[byteIdx++] = b;
	}

	// Alternating 0xEC and 0x11 pad codewords
	let padToggle = 0;
	while (byteIdx < capacity) {
		out[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
		padToggle ^= 1;
	}
	return out;
}

function applyFormatBits(modules: Uint8Array, formatBits: number): void {
	// Copy 1: around top-left finder
	for (let i = 0; i <= 5; i++) {
		modules[i * QR_SIZE + 8] = (formatBits >>> i) & 1;
	}
	modules[7 * QR_SIZE + 8] = (formatBits >>> 6) & 1;
	modules[8 * QR_SIZE + 8] = (formatBits >>> 7) & 1;
	modules[8 * QR_SIZE + 7] = (formatBits >>> 8) & 1;
	for (let i = 9; i < 15; i++) {
		modules[8 * QR_SIZE + (14 - i)] = (formatBits >>> i) & 1;
	}

	// Copy 2: top-right row 8 (bits 0..7) and bottom-left col 8 (bits 8..14)
	for (let i = 0; i < 8; i++) {
		modules[8 * QR_SIZE + (QR_SIZE - 1 - i)] = (formatBits >>> i) & 1;
	}
	for (let i = 8; i < 15; i++) {
		modules[(QR_SIZE - 15 + i) * QR_SIZE + 8] = (formatBits >>> i) & 1;
	}
}

function maskBit(mask: number, r: number, c: number): boolean {
	switch (mask) {
		case 0:
			return ((r + c) & 1) === 0;
		case 1:
			return (r & 1) === 0;
		case 2:
			return c % 3 === 0;
		case 3:
			return (r + c) % 3 === 0;
		case 4:
			return (((r >> 1) + Math.floor(c / 3)) & 1) === 0;
		case 5:
			return ((r * c) & 1) + ((r * c) % 3) === 0;
		case 6:
			return ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0;
		default:
			return ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0;
	}
}

function scoreQrPenalty(modules: Uint8Array): number {
	let penalty = 0;

	// Rule 1: 5 or more same-colored modules in a row or column
	for (let y = 0; y < QR_SIZE; y++) {
		let runColor = modules[y * QR_SIZE];
		let runLen = 1;
		for (let x = 1; x < QR_SIZE; x++) {
			const c = modules[y * QR_SIZE + x];
			if (c === runColor) {
				runLen++;
			} else {
				if (runLen >= 5) penalty += 3 + (runLen - 5);
				runColor = c;
				runLen = 1;
			}
		}
		if (runLen >= 5) penalty += 3 + (runLen - 5);
	}
	for (let x = 0; x < QR_SIZE; x++) {
		let runColor = modules[x];
		let runLen = 1;
		for (let y = 1; y < QR_SIZE; y++) {
			const c = modules[y * QR_SIZE + x];
			if (c === runColor) {
				runLen++;
			} else {
				if (runLen >= 5) penalty += 3 + (runLen - 5);
				runColor = c;
				runLen = 1;
			}
		}
		if (runLen >= 5) penalty += 3 + (runLen - 5);
	}

	// Rule 2: 2x2 blocks of same color
	for (let y = 0; y < QR_SIZE - 1; y++) {
		for (let x = 0; x < QR_SIZE - 1; x++) {
			const c = modules[y * QR_SIZE + x];
			if (
				c === modules[y * QR_SIZE + x + 1] &&
				c === modules[(y + 1) * QR_SIZE + x] &&
				c === modules[(y + 1) * QR_SIZE + x + 1]
			) {
				penalty += 3;
			}
		}
	}

	// Rule 3: finder-like 1:1:3:1:1 pattern with 4 light modules on either side
	const matchesFinderLike = (get: (i: number) => number, start: number): boolean => {
		const a =
			get(start) === 1 &&
			get(start + 1) === 0 &&
			get(start + 2) === 1 &&
			get(start + 3) === 1 &&
			get(start + 4) === 1 &&
			get(start + 5) === 0 &&
			get(start + 6) === 1 &&
			get(start + 7) === 0 &&
			get(start + 8) === 0 &&
			get(start + 9) === 0 &&
			get(start + 10) === 0;
		if (a) return true;
		return (
			get(start) === 0 &&
			get(start + 1) === 0 &&
			get(start + 2) === 0 &&
			get(start + 3) === 0 &&
			get(start + 4) === 1 &&
			get(start + 5) === 0 &&
			get(start + 6) === 1 &&
			get(start + 7) === 1 &&
			get(start + 8) === 1 &&
			get(start + 9) === 0 &&
			get(start + 10) === 1
		);
	};

	for (let y = 0; y < QR_SIZE; y++) {
		const rowOffset = y * QR_SIZE;
		const rowGet = (i: number): number => modules[rowOffset + i];
		for (let x = 0; x <= QR_SIZE - 11; x++) {
			if (matchesFinderLike(rowGet, x)) penalty += 40;
		}
	}
	for (let x = 0; x < QR_SIZE; x++) {
		const colGet = (i: number): number => modules[i * QR_SIZE + x];
		for (let y = 0; y <= QR_SIZE - 11; y++) {
			if (matchesFinderLike(colGet, y)) penalty += 40;
		}
	}

	// Rule 4: balance of dark and light modules
	let dark = 0;
	for (let i = 0; i < modules.length; i++) dark += modules[i];
	const total = QR_SIZE * QR_SIZE;
	const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
	penalty += k * 10;

	return penalty;
}

export interface QrMatrixResult {
	readonly version: number;
	readonly size: number;
	readonly quietZone: number;
	readonly mask: number;
	readonly formatBits: number;
	readonly modules: Uint8Array;
}

export function generateWindowsStopcodeQr(text = WINDOWS_STOPCODE_URL): QrMatrixResult {
	const dataCodewords = encodeByteModeDataCodewords(text, QR_DATA_CODEWORDS);
	const ecCodewords = rsComputeRemainder(dataCodewords, QR_EC_CODEWORDS);
	const allCodewords = new Uint8Array(QR_DATA_CODEWORDS + QR_EC_CODEWORDS);
	allCodewords.set(dataCodewords, 0);
	allCodewords.set(ecCodewords, QR_DATA_CODEWORDS);

	const base = new Uint8Array(QR_SIZE * QR_SIZE);
	const isFunc = new Uint8Array(QR_SIZE * QR_SIZE);

	const setFunc = (x: number, y: number, dark: boolean): void => {
		const idx = y * QR_SIZE + x;
		isFunc[idx] = 1;
		base[idx] = dark ? 1 : 0;
	};

	// 1. Finder patterns (7x7) + 1-module white separators at (0,0), (22,0), (0,22)
	const finderOrigins: ReadonlyArray<readonly [number, number]> = [
		[0, 0],
		[QR_SIZE - 7, 0],
		[0, QR_SIZE - 7],
	];
	for (const [ox, oy] of finderOrigins) {
		for (let dy = -1; dy <= 7; dy++) {
			for (let dx = -1; dx <= 7; dx++) {
				const x = ox + dx;
				const y = oy + dy;
				if (x < 0 || x >= QR_SIZE || y < 0 || y >= QR_SIZE) continue;
				const inFinder = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
				const dark =
					inFinder &&
					(dx === 0 ||
						dx === 6 ||
						dy === 0 ||
						dy === 6 ||
						(dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
				setFunc(x, y, dark);
			}
		}
	}

	// 2. Version 3 alignment pattern (5x5) centered at (22, 22)
	const alignCenter = 22;
	for (let dy = -2; dy <= 2; dy++) {
		for (let dx = -2; dx <= 2; dx++) {
			const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
			setFunc(alignCenter + dx, alignCenter + dy, dark);
		}
	}

	// 3. Timing patterns on row 6 and col 6
	for (let i = 8; i < QR_SIZE - 8; i++) {
		setFunc(i, 6, (i & 1) === 0);
		setFunc(6, i, (i & 1) === 0);
	}

	// 4. Reserve format information modules and set dark module at (8, 21)
	for (let i = 0; i < 9; i++) {
		if (!isFunc[i * QR_SIZE + 8]) setFunc(8, i, false);
		if (!isFunc[8 * QR_SIZE + i]) setFunc(i, 8, false);
	}
	for (let i = 0; i < 8; i++) {
		setFunc(QR_SIZE - 1 - i, 8, false);
	}
	for (let i = 0; i < 7; i++) {
		setFunc(8, QR_SIZE - 1 - i, false);
	}
	setFunc(8, 4 * QR_VERSION + 9, true); // Dark module at (8, 21)

	// 5. Place 70 codewords (560 bits) + 7 remainder zero bits in zigzag order
	const totalDataBits = allCodewords.length * 8;
	let bitIndex = 0;
	let upward = true;
	for (let rightCol = QR_SIZE - 1; rightCol >= 1; rightCol -= 2) {
		if (rightCol === 6) rightCol--;
		for (let step = 0; step < QR_SIZE; step++) {
			const y = upward ? QR_SIZE - 1 - step : step;
			for (let dx = 0; dx < 2; dx++) {
				const x = rightCol - dx;
				const idx = y * QR_SIZE + x;
				if (isFunc[idx]) continue;
				let bit = 0;
				if (bitIndex < totalDataBits) {
					bit = (allCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
				}
				base[idx] = bit;
				bitIndex++;
			}
		}
		upward = !upward;
	}

	// 6. Evaluate all 8 masks and pick the lowest-penalty pattern
	let bestMask = 0;
	let bestFormat = computeFormatBits(QR_EC_LEVEL_M_BITS, 0);
	let bestPenalty = Number.POSITIVE_INFINITY;
	let bestModules = new Uint8Array(QR_SIZE * QR_SIZE);

	for (let mask = 0; mask < 8; mask++) {
		const candidate = new Uint8Array(base);
		for (let y = 0; y < QR_SIZE; y++) {
			for (let x = 0; x < QR_SIZE; x++) {
				const idx = y * QR_SIZE + x;
				if (!isFunc[idx] && maskBit(mask, y, x)) {
					candidate[idx] ^= 1;
				}
			}
		}
		const formatBits = computeFormatBits(QR_EC_LEVEL_M_BITS, mask);
		applyFormatBits(candidate, formatBits);
		const penalty = scoreQrPenalty(candidate);
		if (penalty < bestPenalty) {
			bestPenalty = penalty;
			bestMask = mask;
			bestFormat = formatBits;
			bestModules = candidate;
		}
	}

	return {
		version: QR_VERSION,
		size: QR_SIZE,
		quietZone: QR_QUIET_ZONE,
		mask: bestMask,
		formatBits: bestFormat,
		modules: bestModules,
	};
}

let cachedStopcodeQr: QrMatrixResult | null = null;
function getStopcodeQr(): QrMatrixResult {
	if (!cachedStopcodeQr) {
		cachedStopcodeQr = generateWindowsStopcodeQr(WINDOWS_STOPCODE_URL);
	}
	return cachedStopcodeQr;
}

function createModernQrSvg(moduleColor = '#0078D7'): Element {
	const qr = getStopcodeQr();
	const total = qr.size + qr.quietZone * 2;
	const svg = makeSvgNode('svg');
	svg.setAttribute('class', 'vb-bsod-qr-svg');
	svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
	svg.setAttribute('width', '108');
	svg.setAttribute('height', '108');
	svg.setAttribute('shape-rendering', 'crispEdges');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', `QR code for ${WINDOWS_STOPCODE_URL}`);
	svg.setAttribute('data-qr-version', String(qr.version));
	svg.setAttribute('data-qr-size', String(qr.size));
	svg.setAttribute('data-qr-mask', String(qr.mask));

	const bg = makeSvgNode('rect');
	bg.setAttribute('x', '0');
	bg.setAttribute('y', '0');
	bg.setAttribute('width', String(total));
	bg.setAttribute('height', String(total));
	bg.setAttribute('fill', '#ffffff');
	svg.appendChild(bg);

	// Merge horizontal dark runs into compact path subpaths for sharp rendering
	const parts: string[] = [];
	for (let y = 0; y < qr.size; y++) {
		const rowOffset = y * qr.size;
		let x = 0;
		while (x < qr.size) {
			if (qr.modules[rowOffset + x] === 1) {
				const startX = x;
				while (x < qr.size && qr.modules[rowOffset + x] === 1) x++;
				const run = x - startX;
				parts.push(`M${startX + qr.quietZone} ${y + qr.quietZone}h${run}v1h-${run}z`);
			} else {
				x++;
			}
		}
	}

	const path = makeSvgNode('path');
	path.setAttribute('d', parts.join(''));
	path.setAttribute('fill', moduleColor);
	svg.appendChild(path);
	return svg;
}

function startProgressTicker(
	root: HTMLDivElement,
	target: HTMLElement,
	format: (pct: number) => string
): void {
	if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return;
	const steps: ReadonlyArray<readonly [number, number]> = [
		[15, 700],
		[30, 950],
		[45, 1100],
		[65, 1300],
		[85, 1400],
		[100, 1200],
	];
	let idx = 0;
	const tick = (): void => {
		if (idx >= steps.length) return;
		if ('isConnected' in root && root.isConnected === false) return;
		const [pct, nextDelay] = steps[idx++];
		target.textContent = format(pct);
		if (idx < steps.length) {
			window.setTimeout(tick, nextDelay);
		}
	};
	window.setTimeout(tick, steps[0][1]);
}

function moduleBaseAddress(addrHex: string): string {
	const raw = addrHex.replace(/^0x/i, '').toUpperCase().padStart(8, '0');
	return `${raw.slice(0, 4)}0000`;
}

function buildWin9xBugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-win9x-inner');

	const header = makeDiv('vb-bsod-win9x-header');
	header.appendChild(makeSpan('vb-bsod-win9x-badge', ' Windows '));

	const body = makeDiv('vb-bsod-win9x-body');
	body.append(
		makeDiv(
			'vb-bsod-line',
			`A fatal exception ${info.exceptionCode} has occurred at ${info.exceptionAddr} in VXD VMM(01) + 00010E36. The current application will be terminated.`
		),
		makeDiv('vb-bsod-line vb-bsod-gap', '*  Press any key to terminate the current application.'),
		makeDiv(
			'vb-bsod-line',
			'*  Press CTRL+ALT+DEL again to restart your computer. You will lose any unsaved information in all applications.'
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap vb-bsod-detail',
			`STOP: ${info.stopCodeHex} ${info.stopCodeName} - ${info.detail}`
		)
	);

	const footer = makeDiv('vb-bsod-win9x-footer');
	footer.append(
		makeSpan('vb-bsod-prompt', 'Press any key to continue '),
		makeSpan('vb-bsod-cursor', '_')
	);

	inner.append(header, body, footer);
	root.appendChild(inner);
}

function ntVersionMeta(kind: WindowsBootSplashKind): {
	header: string;
	sysver: string;
	build: string;
} {
	if (kind === 'winnt31') {
		return {
			header: 'Windows NT Version 3.1 (Build 528)',
			sysver: '0xf0000210',
			build: '528',
		};
	}
	if (kind === 'winnt35') {
		return {
			header: 'Windows NT Version 3.51 (Build 1057: Service Pack 5)',
			sysver: '0xf0000421',
			build: '1057',
		};
	}
	return {
		header: 'Windows NT Version 4.0 (Build 1381: Service Pack 6)',
		sysver: '0xf0000565',
		build: '1381',
	};
}

function buildWinNtBugcheck(
	root: HTMLDivElement,
	kind: WindowsBootSplashKind,
	info: WindowsBugcheckInfo
): void {
	const meta = ntVersionMeta(kind);
	const inner = makeDiv('vb-bsod-nt-inner');
	const faultAddr = info.params[0].slice(2);
	const faultBase = moduleBaseAddress(info.params[0]);

	const driverTable = [
		'Dll Base DateStmp - Name               Dll Base DateStmp - Name',
		'80100000 384d9b17 - ntoskrnl.exe       80001000 37d8c520 - hal.dll',
		'80010000 37b1a402 - atapi.sys          80018000 37b1a418 - pci.sys',
		'80024000 37b1a440 - disk.sys           8002c000 37b1a464 - ntfs.sys',
		'80038000 37b1a488 - scsiport.sys       80044000 37b1a4ac - class2.sys',
		'',
		`Address  dword dump   Build [${meta.build}]                             - Name`,
		`8013c6b8 8014981c ${faultAddr} 00000000 80100000 00000000 - ntoskrnl.exe`,
		`8013c6dc 80004b20 ${faultBase} c0000034 80010000 00000000 - ${info.failedModule}`,
		'8013c700 801412a4 80001000 0000001f 00000000 00000000 - hal.dll',
	].join('\n');

	const pre = document.createElement('pre');
	pre.className = 'vb-bsod-nt-table';
	pre.textContent = driverTable;

	inner.append(
		makeDiv('vb-bsod-line', `*** STOP: ${info.stopCodeHex} (${info.params.join(',')})`),
		makeDiv('vb-bsod-line', info.stopCodeName),
		makeDiv(
			'vb-bsod-line',
			`*** Address ${faultAddr} has base at ${faultBase} - ${info.failedModule}`
		),
		makeDiv('vb-bsod-line vb-bsod-detail', `*** ${info.failedModule} - ${info.detail}`),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			`CPUID:GenuineIntel 6.8.3 irql:1f  SYSVER ${meta.sysver}  (${meta.header})`
		),
		pre,
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Restart and set the recovery options in the system control panel or the /CRASHDEBUG system start option. If this message reappears, contact your system administrator or technical support group.'
		)
	);

	root.appendChild(inner);
}

function buildWin2kBugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-win2k-inner');
	const faultAddr = info.params[0].slice(2);
	const faultBase = moduleBaseAddress(info.params[0]);

	inner.append(
		makeDiv('vb-bsod-line', `*** STOP: ${info.stopCodeHex} (${info.params.join(',')})`),
		makeDiv('vb-bsod-line', info.stopCodeName),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			`*** Address ${faultAddr} base at ${faultBase}, DateStamp 384d9b17 - ${info.failedModule}`
		),
		makeDiv('vb-bsod-line vb-bsod-detail', `*** ${info.failedModule} - ${info.detail}`),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			"If this is the first time you've seen this Stop error screen, restart your computer. If this screen appears again, follow these steps:"
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Check for viruses on your computer. Remove any newly installed hard drives or hard drive controllers. Check your hard drive to make sure it is properly configured and terminated. Run CHKDSK /F to check for hard drive corruption, and then restart your computer.'
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Refer to your Getting Started manual for more information on troubleshooting Stop errors.'
		),
		makeDiv('vb-bsod-line vb-bsod-gap', 'Beginning dump of physical memory'),
		makeDiv(
			'vb-bsod-line',
			'Physical memory dump complete. Contact your system administrator or technical support group.'
		)
	);
	root.appendChild(inner);
}

function buildWinXpBugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-winxp-inner');
	const faultAddr = info.params[0].slice(2);
	const faultBase = moduleBaseAddress(info.params[0]);

	inner.append(
		makeDiv(
			'vb-bsod-line',
			'A problem has been detected and Windows has been shut down to prevent damage to your computer.'
		),
		makeDiv('vb-bsod-line vb-bsod-gap', info.stopCodeName),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			"If this is the first time you've seen this Stop error screen, restart your computer. If this screen appears again, follow these steps:"
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Check to make sure any new hardware or software is properly installed. If this is a new installation, ask your hardware or software manufacturer for any Windows updates you might need.'
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'If problems continue, disable or remove any newly installed hardware or software. Disable BIOS memory options such as caching or shadowing. If you need to use Safe Mode to remove or disable components, restart your computer, press F8 to select Advanced Startup Options, and then select Safe Mode.'
		),
		makeDiv('vb-bsod-line vb-bsod-gap', 'Technical information:'),
		makeDiv('vb-bsod-line', `*** STOP: ${info.stopCodeHex} (${info.params.join(', ')})`),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			`***  ${info.failedModule} - Address ${faultAddr} base at ${faultBase}, DateStamp 4802539d`
		),
		makeDiv('vb-bsod-line vb-bsod-detail', `***  ${info.detail}`),
		makeDiv('vb-bsod-line vb-bsod-gap', 'Collecting data for crash dump ...'),
		makeDiv('vb-bsod-line', 'Initializing disk for crash dump ...'),
		makeDiv('vb-bsod-line', 'Beginning dump of physical memory.')
	);
	root.appendChild(inner);
}

function buildWin81Bugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-modern-inner vb-bsod-win81-inner');
	const lead = makeDiv('vb-bsod-modern-lead');
	const leadPrefix =
		"Your PC ran into a problem and needs to restart. We're just collecting some error info, and then we'll restart for you. ";
	const progressSpan = makeSpan('vb-bsod-modern-progress-inline', '(0% complete)');
	lead.append(makeSpan('vb-bsod-modern-lead-copy', leadPrefix), progressSpan);
	startProgressTicker(root, progressSpan, (pct) => `(${pct}% complete)`);

	inner.append(
		makeDiv('vb-bsod-sad', ':('),
		lead,
		makeDiv(
			'vb-bsod-win81-stop',
			`If you'd like to know more, you can search online later for this error: ${info.stopCodeName}`
		),
		makeDiv('vb-bsod-modern-detail vb-bsod-detail', info.detail)
	);
	root.appendChild(inner);
}

function buildWin10Or11Bugcheck(
	root: HTMLDivElement,
	era: 'win10' | 'win11',
	info: WindowsBugcheckInfo
): void {
	const inner = makeDiv(`vb-bsod-modern-inner vb-bsod-${era}-inner`);
	const subject = era === 'win11' ? 'Your device' : 'Your PC';
	const progressEl = makeDiv('vb-bsod-modern-progress', '0% complete');
	startProgressTicker(root, progressEl, (pct) => `${pct}% complete`);

	const qrRow = makeDiv('vb-bsod-qr-row');
	const qrWrap = makeDiv('vb-bsod-qr-wrap');
	qrWrap.appendChild(createModernQrSvg('#0078D7'));

	const qrText = makeDiv('vb-bsod-qr-text');
	const qrLink = makeDiv(
		'vb-bsod-qr-link',
		`For more information about this issue and possible fixes, visit ${WINDOWS_STOPCODE_URL}`
	);
	const qrSupportBlock = makeDiv('vb-bsod-qr-support-block');
	qrSupportBlock.append(
		makeDiv('vb-bsod-qr-support', 'If you call a support person, give them this info:'),
		makeDiv('vb-bsod-qr-stop', `Stop code: ${info.stopCodeName}`),
		makeDiv('vb-bsod-qr-failed vb-bsod-detail', `What failed: ${info.detail}`)
	);
	qrText.append(qrLink, qrSupportBlock);

	qrRow.append(qrWrap, qrText);

	inner.append(
		makeDiv('vb-bsod-sad', ':('),
		makeDiv(
			'vb-bsod-modern-lead',
			`${subject} ran into a problem and needs to restart. We're just collecting some error info, and then we'll restart for you.`
		),
		progressEl,
		qrRow
	);
	root.appendChild(inner);
}

export function renderWindowsBugcheck(
	kind: WindowsBootSplashKind,
	errorText: string
): HTMLDivElement {
	const era = getBugcheckEra(kind);
	const info = mapBootErrorToBugcheck(errorText);

	const root = document.createElement('div');
	root.className = `vb-bsod vb-bsod-era-${era} vb-bsod-kind-${kind}`;
	root.setAttribute('data-era', era);
	root.setAttribute('data-kind', kind);
	root.setAttribute('data-stop-code', info.stopCodeName);
	root.setAttribute('data-stop-hex', info.stopCodeHex);
	root.style.pointerEvents = 'none';
	root.style.cursor = 'inherit';

	switch (era) {
		case 'win9x':
			buildWin9xBugcheck(root, info);
			break;
		case 'winnt':
			buildWinNtBugcheck(root, kind, info);
			break;
		case 'win2k':
			buildWin2kBugcheck(root, info);
			break;
		case 'winxp':
			buildWinXpBugcheck(root, info);
			break;
		case 'win81':
			buildWin81Bugcheck(root, info);
			break;
		case 'win10':
		case 'win11':
			buildWin10Or11Bugcheck(root, era, info);
			break;
	}

	return root;
}
