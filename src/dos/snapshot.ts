// vibeDOS VM snapshot binary serialization (VDS1 format).
// Layout:
//   [0..3]   Magic "VDS1" (4 bytes)
//   [4..7]   Version = 1 (u32 LE)
//   [8..11]  metaJsonLen (u32 LE)
//   [...]    metaJsonUtf8 (metaJsonLen bytes)
//   [...]    Sparse 4 KiB RAM pages:       numRamPages (u32 LE), [pageIdx (u32 LE), 4096B] * N
//   [...]    Sparse 4 KiB SVGA VRAM pages: numVramPages (u32 LE), [pageIdx (u32 LE), 4096B] * N
//   [...]    Sparse 4 KiB VGA plane pages: numVgaPlanePages (u32 LE), [chunkIdx (u32 LE), 4096B] * N

import type { E1000State } from './e1000';
import type { DirtySectorEntry } from './ide';
import type { VibeDosMachine } from './vibeDos';

export const SNAPSHOT_MAGIC_0 = 0x56; // 'V'
export const SNAPSHOT_MAGIC_1 = 0x44; // 'D'
export const SNAPSHOT_MAGIC_2 = 0x53; // 'S'
export const SNAPSHOT_MAGIC_3 = 0x31; // '1'
export const SNAPSHOT_VERSION = 1;
export const SNAPSHOT_PAGE_SIZE = 4096;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
	B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

function bytesToBase64(bytes: Uint8Array): string {
	const len = bytes.length;
	if (len === 0) return '';
	const parts: string[] = [];
	const chunkLimit = 12288; // divisible by 3
	for (let offset = 0; offset < len; offset += chunkLimit) {
		const end = Math.min(len, offset + chunkLimit);
		let out = '';
		let i = offset;
		for (; i + 2 < end; i += 3) {
			const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
			out +=
				B64_ALPHABET[(n >>> 18) & 63] +
				B64_ALPHABET[(n >>> 12) & 63] +
				B64_ALPHABET[(n >>> 6) & 63] +
				B64_ALPHABET[n & 63];
		}
		if (i < end) {
			const b0 = bytes[i];
			const hasB1 = i + 1 < end;
			const b1 = hasB1 ? bytes[i + 1] : 0;
			const n = (b0 << 16) | (b1 << 8);
			out += B64_ALPHABET[(n >>> 18) & 63];
			out += B64_ALPHABET[(n >>> 12) & 63];
			out += hasB1 ? B64_ALPHABET[(n >>> 6) & 63] : '=';
			out += '=';
		}
		parts.push(out);
	}
	return parts.join('');
}

function base64ToBytes(str: string): Uint8Array {
	const len = str.length;
	if (len === 0) return new Uint8Array(0);
	let pad = 0;
	if (str.charCodeAt(len - 1) === 61) pad++;
	if (len > 1 && str.charCodeAt(len - 2) === 61) pad++;
	const outLen = ((len * 3) >>> 2) - pad;
	const out = new Uint8Array(outLen);
	let outPos = 0;
	for (let i = 0; i < len; i += 4) {
		const c0 = B64_LOOKUP[str.charCodeAt(i) & 0x7F];
		const c1 = B64_LOOKUP[str.charCodeAt(i + 1) & 0x7F];
		const ch2 = str.charCodeAt(i + 2);
		const ch3 = str.charCodeAt(i + 3);
		const c2 = ch2 === 61 ? 0 : B64_LOOKUP[ch2 & 0x7F];
		const c3 = ch3 === 61 ? 0 : B64_LOOKUP[ch3 & 0x7F];
		const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
		if (outPos < outLen) out[outPos++] = (n >>> 16) & 0xFF;
		if (outPos < outLen) out[outPos++] = (n >>> 8) & 0xFF;
		if (outPos < outLen) out[outPos++] = n & 0xFF;
	}
	return out;
}

interface SerializedDirtySector {
	lba: number;
	dataB64: string;
}

function encodeDirtySectors(entries: ReadonlyArray<DirtySectorEntry>): SerializedDirtySector[] {
	return entries.map((e) => ({
		lba: e.lba,
		dataB64: bytesToBase64(e.data),
	}));
}

function decodeDirtySectors(entries: ReadonlyArray<SerializedDirtySector> | undefined): DirtySectorEntry[] {
	if (!entries || entries.length === 0) return [];
	return entries.map((e) => ({
		lba: e.lba,
		data: base64ToBytes(e.dataB64),
	}));
}

function isPageNonZero(buf: Uint8Array, pageOffset: number): boolean {
	// Fast u32 scan when aligned; falls back cleanly for unaligned views.
	if (((buf.byteOffset + pageOffset) & 3) === 0 && pageOffset + SNAPSHOT_PAGE_SIZE <= buf.byteLength) {
		const u32 = new Uint32Array(buf.buffer, buf.byteOffset + pageOffset, SNAPSHOT_PAGE_SIZE >>> 2);
		for (let i = 0; i < u32.length; i++) {
			if (u32[i] !== 0) return true;
		}
		return false;
	}
	const end = Math.min(buf.byteLength, pageOffset + SNAPSHOT_PAGE_SIZE);
	for (let i = pageOffset; i < end; i++) {
		if (buf[i] !== 0) return true;
	}
	return false;
}

// zeroes the pages of [start, end) that hold data, leaving pages that already read as zero
// untouched: a page the guest never wrote is never committed by the host OS. Eight bytes
// per compare when the view is 8-byte aligned (v !== 0 misses only -0, which 1 / v < 0 catches).
function zeroDirtyPages(buf: Uint8Array, start: number, end: number, f64View?: Float64Array | null): void {
	const aligned = ((buf.byteOffset + start) & 7) === 0;
	const f64 =
		f64View !== undefined
			? f64View
			: aligned
				? new Float64Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 3)
				: null;
	for (let off = start; off < end; off += SNAPSHOT_PAGE_SIZE) {
		const pageEnd = Math.min(end, off + SNAPSHOT_PAGE_SIZE);
		let dirty = false;
		if (f64 && ((pageEnd - off) & 7) === 0) {
			for (let i = off >>> 3, e = pageEnd >>> 3; i < e; i++) {
				const v = f64[i];
				if (v !== 0 || 1 / v < 0) {
					dirty = true;
					break;
				}
			}
		} else {
			for (let i = off; i < pageEnd; i++) {
				if (buf[i] !== 0) {
					dirty = true;
					break;
				}
			}
		}
		if (dirty) buf.fill(0, off, pageEnd);
	}
}

// Restores COUNT sparse [pageIdx u32, 4096 bytes] entries at POS into DST and zeroes
// everything else; returns the position after them. Every entry is checked before DST is
// touched. Pages saved in ascending order (saveVibeDosSnapshot writes them so) are copied
// with only the gaps between them zeroed, and only where a gap holds data: a full
// dst.fill(0) first wrote every byte of guest RAM, 90 ms and 128 to 210 MB of newly
// committed memory for a 256 MB machine restoring winxp or win98.
function restoreSparsePages(
	dst: Uint8Array,
	buf: Uint8Array,
	view: DataView,
	pos: number,
	count: number,
	label: string,
): number {
	let ascending = true;
	let prevIdx = -1;
	for (let i = 0, p = pos; i < count; i++, p += 4 + SNAPSHOT_PAGE_SIZE) {
		if (p + 4 + SNAPSHOT_PAGE_SIZE > buf.byteLength) {
			throw new Error(`Invalid vibeDOS snapshot: truncated ${label} page ${i}/${count}`);
		}
		const pageIdx = view.getUint32(p, true);
		if (pageIdx * SNAPSHOT_PAGE_SIZE + SNAPSHOT_PAGE_SIZE > dst.byteLength) {
			throw new Error(`Invalid vibeDOS snapshot: ${label} page index ${pageIdx} out of bounds`);
		}
		if (pageIdx <= prevIdx) ascending = false;
		prevIdx = pageIdx;
	}
	const dstF64 = (dst.byteOffset & 7) === 0 ? new Float64Array(dst.buffer, dst.byteOffset, dst.byteLength >>> 3) : null;
	if (!ascending) zeroDirtyPages(dst, 0, dst.byteLength, dstF64);
	let next = 0;
	for (let i = 0; i < count; i++) {
		const dstOff = view.getUint32(pos, true) * SNAPSHOT_PAGE_SIZE;
		pos += 4;
		if (ascending && dstOff > next) zeroDirtyPages(dst, next, dstOff, dstF64);
		// Sparse VDS1 pages are already non-zero by construction; copy directly without
		// re-scanning every byte or allocating per-page Float64Array views.
		dst.set(buf.subarray(pos, pos + SNAPSHOT_PAGE_SIZE), dstOff);
		next = dstOff + SNAPSHOT_PAGE_SIZE;
		pos += SNAPSHOT_PAGE_SIZE;
	}
	if (ascending && next < dst.byteLength) zeroDirtyPages(dst, next, dst.byteLength, dstF64);
	return pos;
}

function collectNonZeroPages(buf: Uint8Array): number[] {
	const totalPages = Math.floor(buf.byteLength / SNAPSHOT_PAGE_SIZE);
	const pages: number[] = [];
	for (let p = 0; p < totalPages; p++) {
		if (isPageNonZero(buf, p * SNAPSHOT_PAGE_SIZE)) {
			pages.push(p);
		}
	}
	return pages;
}

function collectNonZeroVgaPlaneChunks(planes: readonly Uint8Array[]): number[] {
	const chunks: number[] = [];
	for (let planeIdx = 0; planeIdx < 4; planeIdx++) {
		const plane = planes[planeIdx];
		const numChunks = Math.floor(plane.byteLength / SNAPSHOT_PAGE_SIZE);
		for (let c = 0; c < numChunks; c++) {
			if (isPageNonZero(plane, c * SNAPSHOT_PAGE_SIZE)) {
				chunks.push((planeIdx << 4) | c);
			}
		}
	}
	return chunks;
}

export interface SnapshotSummary {
	version: number;
	metaJsonLen: number;
	ramSize: number;
	memoryMb: number;
	numRamPages: number;
	numVramPages: number;
	numVgaPlanePages: number;
	totalBytes: number;
}

function encodeE1000State(state: E1000State): Omit<E1000State, 'txPending'> & { txPending: string } {
	return { ...state, txPending: bytesToBase64(state.txPending) };
}

function decodeE1000State(raw: Omit<E1000State, 'txPending'> & { txPending: string }): E1000State {
	return { ...raw, txPending: base64ToBytes(raw.txPending ?? '') };
}

export function saveVibeDosSnapshot(machine: VibeDosMachine): Uint8Array {
	const vgaRaw = machine.vga.exportState();
	const svgaRaw = machine.svga.exportState();
	const ideRaw = machine.ide.exportState();
	const pciRaw = machine.pci.exportState();
	const nicRaw = machine.nic.exportState();
	const biosRaw = machine.bios.exportState();

	const meta = {
		version: SNAPSHOT_VERSION,
		machine: machine.exportMachineMeta(),
		memory: machine.memory.exportState(),
		cpu: machine.cpu.exportState(),
		apCpus: machine.apCpus.map((ap) => ap.exportState()),
		apic: machine.apic.exportState(),
		apApics: machine.apApics.map((apApic) => apApic.exportState()),
		ioApic: machine.ioApic.exportState(),
		vga: {
			...vgaRaw,
			dac: bytesToBase64(vgaRaw.dac),
		},
		svga: {
			...svgaRaw,
			palette: bytesToBase64(svgaRaw.palette),
			hwCursor: svgaRaw.hwCursor
				? {
						...svgaRaw.hwCursor,
						rgba: svgaRaw.hwCursor.rgba ? bytesToBase64(svgaRaw.hwCursor.rgba) : null,
					}
				: undefined,
		},
		ide: {
			...ideRaw,
			transferData: ideRaw.transferData ? bytesToBase64(ideRaw.transferData) : null,
			drives: ideRaw.drives.map((d) =>
				d
					? {
							currentCylinders: d.currentCylinders,
							currentHeads: d.currentHeads,
							currentSpt: d.currentSpt,
							multipleSectors: d.multipleSectors,
							mwdmaMode: d.mwdmaMode,
							udmaMode: d.udmaMode,
							cowSectors: encodeDirtySectors(d.cowSectors),
							deviceDirtySectors: encodeDirtySectors(d.deviceDirtySectors),
						}
					: null,
			),
		},
		pci: {
			configAddress: pciRaw.configAddress,
			devices: pciRaw.devices.map((d) => ({
				bus: d.bus,
				slot: d.slot,
				func: d.func,
				config: bytesToBase64(d.config),
				probingBars: d.probingBars,
			})),
		},
		dma: machine.dma.exportState(),
		nic: {
			...nicRaw,
			sram: bytesToBase64(nicRaw.sram),
		},
		nicModel: machine.nicModel,
		e1000: machine.nicModel === 'e1000' ? encodeE1000State(machine.e1000.exportState()) : null,
		bios: {
			...biosRaw,
			extraDiskDirtySectors: biosRaw.extraDiskDirtySectors.map((entry) => ({
				drive: entry.drive,
				sectors: encodeDirtySectors(entry.sectors),
			})),
		},
		serialMouse: machine.serialMouse.exportState(),
		inPortMouse: machine.inPortMouse.exportState(),
		vmmouse: machine.vmmouse.exportState(),
		usbTablet: machine.usbTablet.exportState(),
		hpet: machine.hpet.exportState(),
		acpiPm: machine.acpiPm.exportState(),
		ahci: machine.ahci ? machine.ahci.exportState() : null,
		vmmDev: machine.vmmDev.exportState(),
		hyperv: machine.hyperv.exportState(),
		hvRefTscPage: machine.hvRefTscPage.exportState(),
		hvApicAssistPage: machine.hvApicAssistPage.exportState(),
		audio: machine.audio.exportState(),
	};

	const encoder = new TextEncoder();
	const metaBytes = encoder.encode(JSON.stringify(meta));

	const ramPages = collectNonZeroPages(machine.memory.ram);
	const vramPages = collectNonZeroPages(machine.svga.vram);
	const vgaPlaneChunks = collectNonZeroVgaPlaneChunks(machine.vga.planes);

	const pageEntrySize = 4 + SNAPSHOT_PAGE_SIZE;
	const totalSize =
		12 +
		metaBytes.byteLength +
		4 +
		ramPages.length * pageEntrySize +
		4 +
		vramPages.length * pageEntrySize +
		4 +
		vgaPlaneChunks.length * pageEntrySize;

	const out = new Uint8Array(totalSize);
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

	// Header
	out[0] = SNAPSHOT_MAGIC_0;
	out[1] = SNAPSHOT_MAGIC_1;
	out[2] = SNAPSHOT_MAGIC_2;
	out[3] = SNAPSHOT_MAGIC_3;
	view.setUint32(4, SNAPSHOT_VERSION, true);
	view.setUint32(8, metaBytes.byteLength, true);
	out.set(metaBytes, 12);

	let pos = 12 + metaBytes.byteLength;

	// Sparse RAM pages
	view.setUint32(pos, ramPages.length, true);
	pos += 4;
	const ram = machine.memory.ram;
	for (let i = 0; i < ramPages.length; i++) {
		const pageIdx = ramPages[i];
		view.setUint32(pos, pageIdx, true);
		pos += 4;
		const off = pageIdx * SNAPSHOT_PAGE_SIZE;
		out.set(ram.subarray(off, off + SNAPSHOT_PAGE_SIZE), pos);
		pos += SNAPSHOT_PAGE_SIZE;
	}

	// Sparse SVGA VRAM pages
	view.setUint32(pos, vramPages.length, true);
	pos += 4;
	const vram = machine.svga.vram;
	for (let i = 0; i < vramPages.length; i++) {
		const pageIdx = vramPages[i];
		view.setUint32(pos, pageIdx, true);
		pos += 4;
		const off = pageIdx * SNAPSHOT_PAGE_SIZE;
		out.set(vram.subarray(off, off + SNAPSHOT_PAGE_SIZE), pos);
		pos += SNAPSHOT_PAGE_SIZE;
	}

	// Sparse VGA planar pages (4 x 64 KiB = 64 chunks)
	view.setUint32(pos, vgaPlaneChunks.length, true);
	pos += 4;
	const planes = machine.vga.planes;
	for (let i = 0; i < vgaPlaneChunks.length; i++) {
		const chunkIdx = vgaPlaneChunks[i];
		view.setUint32(pos, chunkIdx, true);
		pos += 4;
		const plane = planes[chunkIdx >>> 4];
		const off = (chunkIdx & 0x0F) * SNAPSHOT_PAGE_SIZE;
		out.set(plane.subarray(off, off + SNAPSHOT_PAGE_SIZE), pos);
		pos += SNAPSHOT_PAGE_SIZE;
	}

	return out;
}

export function restoreVibeDosSnapshot(machine: VibeDosMachine, buf: Uint8Array): void {
	if (buf.byteLength < 24) {
		throw new Error(`Invalid vibeDOS snapshot: truncated header (${buf.byteLength} bytes)`);
	}
	if (
		buf[0] !== SNAPSHOT_MAGIC_0 ||
		buf[1] !== SNAPSHOT_MAGIC_1 ||
		buf[2] !== SNAPSHOT_MAGIC_2 ||
		buf[3] !== SNAPSHOT_MAGIC_3
	) {
		throw new Error('Invalid vibeDOS snapshot: bad magic (expected VDS1)');
	}

	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const version = view.getUint32(4, true);
	if (version !== SNAPSHOT_VERSION) {
		throw new Error(`Unsupported vibeDOS snapshot version: ${version}`);
	}

	const metaJsonLen = view.getUint32(8, true);
	if (12 + metaJsonLen + 12 > buf.byteLength) {
		throw new Error(`Invalid vibeDOS snapshot: metadata length ${metaJsonLen} out of bounds`);
	}

	const decoder = new TextDecoder();
	const isResizable = Boolean((buf.buffer as { resizable?: boolean }).resizable);
	const metaSlice = isResizable ? buf.slice(12, 12 + metaJsonLen) : buf.subarray(12, 12 + metaJsonLen);
	const meta = JSON.parse(decoder.decode(metaSlice));

	if (meta.memory && typeof meta.memory.ramSize === 'number' && meta.memory.ramSize > machine.memory.ramSize) {
		throw new Error(
			`Snapshot requires ${meta.memory.ramSize} bytes of RAM, but machine only has ${machine.memory.ramSize} bytes`,
		);
	}

	let pos = 12 + metaJsonLen;

	// the PCI function set must match the snapshot before its PCI state is imported; switching
	// rewrites the $PIR table in ROM, so it happens before the RAM pages land on top
	machine.setNicModel(meta.nicModel === 'e1000' ? 'e1000' : 'ne2k');

	// 1. Restore sparse 4 KiB RAM pages
	if (pos + 4 > buf.byteLength) throw new Error('Invalid vibeDOS snapshot: missing RAM page count');
	const numRamPages = view.getUint32(pos, true);
	pos += 4;
	pos = restoreSparsePages(machine.memory.ram, buf, view, pos, numRamPages, 'RAM');

	// 2. Restore sparse 4 KiB SVGA VRAM pages
	if (pos + 4 > buf.byteLength) throw new Error('Invalid vibeDOS snapshot: missing SVGA VRAM page count');
	const numVramPages = view.getUint32(pos, true);
	pos += 4;
	pos = restoreSparsePages(machine.svga.vram, buf, view, pos, numVramPages, 'SVGA VRAM');

	// 3. Restore sparse 4 KiB VGA planar pages
	if (pos + 4 > buf.byteLength) throw new Error('Invalid vibeDOS snapshot: missing VGA plane page count');
	const numVgaPlanePages = view.getUint32(pos, true);
	pos += 4;
	for (let p = 0; p < 4; p++) {
		machine.vga.planes[p].fill(0);
	}
	for (let i = 0; i < numVgaPlanePages; i++) {
		if (pos + 4 + SNAPSHOT_PAGE_SIZE > buf.byteLength) {
			throw new Error(`Invalid vibeDOS snapshot: truncated VGA plane chunk ${i}/${numVgaPlanePages}`);
		}
		const chunkIdx = view.getUint32(pos, true);
		pos += 4;
		const planeIdx = chunkIdx >>> 4;
		const subIdx = chunkIdx & 0x0F;
		if (planeIdx >= 4) {
			throw new Error(`Invalid vibeDOS snapshot: VGA plane chunk index ${chunkIdx} out of bounds`);
		}
		machine.vga.planes[planeIdx].set(
			buf.subarray(pos, pos + SNAPSHOT_PAGE_SIZE),
			subIdx * SNAPSHOT_PAGE_SIZE,
		);
		pos += SNAPSHOT_PAGE_SIZE;
	}

	// 4. Restore hardware controller states
	machine.memory.importState(meta.memory);

	if (meta.pci) {
		machine.pci.importState({
			configAddress: meta.pci.configAddress,
			devices: meta.pci.devices.map((d: {
				bus: number;
				slot: number;
				func: number;
				config: string;
				probingBars?: number[];
			}) => ({
				bus: d.bus,
				slot: d.slot,
				func: d.func,
				config: base64ToBytes(d.config),
				probingBars: d.probingBars ?? [],
			})),
		});
	}

	if (meta.svga) {
		machine.svga.importState(
			{
				...meta.svga,
				palette: base64ToBytes(meta.svga.palette),
				hwCursor: meta.svga.hwCursor
					? {
							...meta.svga.hwCursor,
							rgba: meta.svga.hwCursor.rgba ? base64ToBytes(meta.svga.hwCursor.rgba) : null,
						}
					: undefined,
			},
			machine.memory,
		);
	} else {
		// Older snapshot without SVGA metadata: disable DISPI and clear any stale HW cursor.
		machine.memory.out16(0x01CE, 4);
		machine.memory.out16(0x01CF, 0);
		machine.svga.setHardwareCursor(false);
	}

	if (meta.vga) {
		machine.vga.importState({
			...meta.vga,
			dac: base64ToBytes(meta.vga.dac),
		});
	} else {
		machine.vga.dacDirty = true;
		machine.vga.dirty = true;
	}

	if (meta.ide) {
		machine.ide.importState({
			...meta.ide,
			transferData: meta.ide.transferData ? base64ToBytes(meta.ide.transferData) : null,
			drives: meta.ide.drives.map((d: {
				currentCylinders: number;
				currentHeads: number;
				currentSpt: number;
				multipleSectors: number;
				cowSectors?: SerializedDirtySector[];
				deviceDirtySectors?: SerializedDirtySector[];
			} | null) =>
				d
					? {
							currentCylinders: d.currentCylinders,
							currentHeads: d.currentHeads,
							currentSpt: d.currentSpt,
							multipleSectors: d.multipleSectors,
							cowSectors: decodeDirtySectors(d.cowSectors),
							deviceDirtySectors: decodeDirtySectors(d.deviceDirtySectors),
						}
					: null,
			),
		});
	}

	if (meta.dma) {
		machine.dma.importState(meta.dma);
	}

	if (meta.nic) {
		machine.nic.importState(
			{
				...meta.nic,
				sram: base64ToBytes(meta.nic.sram),
			},
			machine.memory,
		);
	}

	if (meta.e1000) {
		machine.e1000.importState(decodeE1000State(meta.e1000), machine.memory);
	}

	if (meta.serialMouse) {
		machine.serialMouse.importState(meta.serialMouse);
	}

	if (meta.inPortMouse) {
		machine.inPortMouse.importState(meta.inPortMouse);
	}

	if (meta.vmmouse) {
		machine.vmmouse.importState(meta.vmmouse);
	} else {
		machine.vmmouse.reset();
	}

	if (meta.usbTablet) {
		machine.usbTablet.importState(meta.usbTablet, machine.memory);
	} else {
		machine.usbTablet.reset();
	}

	if (meta.hpet) {
		machine.hpet.importState(meta.hpet);
	} else {
		machine.hpet.reset();
	}

	if (meta.acpiPm) {
		machine.acpiPm.importState(meta.acpiPm);
	} else {
		machine.acpiPm.reset();
	}

	// sections added 2026-12-11; snapshots without them get the power-on state, as before
	if (meta.vmmDev) {
		machine.vmmDev.importState(meta.vmmDev);
	} else {
		machine.vmmDev.reset();
	}
	// Strip VBoxVmmDev (80EE:CAFE) from PCI config space on restore unless explicitly enabled
	// or Guest Additions already negotiated with it, so Windows never raises "Found New Hardware".
	if (!machine.enableVmmDev) {
		const info = machine.vmmDev.getGuestInfo();
		const active =
			machine.vmmDev.getGuestFilterMask() !== 0 ||
			info.interfaceVersion !== 0 ||
			info.additionsMajor !== 0;
		if (!active) {
			machine.pci.removeVmmDev();
		}
	}

	if (meta.hyperv) {
		machine.hyperv.importState(meta.hyperv);
	} else {
		machine.hyperv.reset();
	}

	if (meta.hvRefTscPage) {
		machine.hvRefTscPage.importState(meta.hvRefTscPage);
	} else {
		machine.hvRefTscPage.reset();
	}

	if (meta.hvApicAssistPage) {
		machine.hvApicAssistPage.importState(meta.hvApicAssistPage);
	} else {
		machine.hvApicAssistPage.reset();
	}

	if (meta.audio) {
		machine.audio.importState(meta.audio);
	} else {
		machine.audio.reset();
	}

	if (machine.ahci) {
		if (meta.ahci) {
			machine.ahci.importState(meta.ahci, machine.memory);
		} else {
			machine.ahci.reset();
		}
	}

	if (meta.bios) {
		machine.bios.importState({
			...meta.bios,
			extraDiskDirtySectors: (meta.bios.extraDiskDirtySectors ?? []).map(
				(entry: { drive: number; sectors: SerializedDirtySector[] }) => ({
					drive: entry.drive,
					sectors: decodeDirtySectors(entry.sectors),
				}),
			),
		});
	}

	if (meta.apic) {
		machine.apic.importState(meta.apic);
	} else {
		machine.apic.reset();
	}

	const apApicStates = Array.isArray(meta.apApics) ? meta.apApics : [];
	for (let i = 0; i < machine.apApics.length; i++) {
		if (apApicStates[i]) {
			machine.apApics[i].importState(apApicStates[i]);
		} else {
			machine.apApics[i].reset();
		}
	}

	if (meta.ioApic) {
		machine.ioApic.importState(meta.ioApic);
	} else {
		machine.ioApic.reset();
	}

	machine.hltWarper.reset();

	if (meta.machine) {
		machine.importMachineMeta(meta.machine);
	}

	// 5. Restore CPU + MMU (flushes TLB + clears WASM JIT cache + invalidates code page cache)
	machine.cpu.importState(meta.cpu);
	const apCpuStates = Array.isArray(meta.apCpus) ? meta.apCpus : [];
	for (let i = 0; i < machine.apCpus.length; i++) {
		if (apCpuStates[i]) {
			machine.apCpus[i].importState(apCpuStates[i]);
		} else {
			const ap = machine.apCpus[i];
			ap.reset();
			ap.apicId = i + 1;
			ap.cpuCount = machine.cpuCount;
			ap.halted = true;
		}
	}

	// 6. Repair interrupt state no running guest code can recover from (see
	// repairSnapshotInterruptState), clear reset flag, render immediately, and keep
	// VGA/SVGA marked full-dirty so any subsequent dirty-frame check also paints.
	machine.resetRequested = false;
	repairSnapshotInterruptState(machine);
	machine.vga.dacDirty = true;
	machine.vga.dirty = true;
	machine.svga.dirty = true;
	machine.svga.dirtyY0 = 0;
	machine.svga.dirtyY1 = machine.svga.getMode().height;
	machine.renderFrame();
	machine.vga.dirty = true;
	machine.svga.dirty = true;
	machine.svga.dirtyY0 = 0;
	machine.svga.dirtyY1 = machine.svga.getMode().height;
}

// A BSP halted with IF=1 and no AP running is idle between interrupts, so a legacy PIC
// or Local APIC in-service bit set at capture belongs to a handler that already returned
// without EOI and would block every lower-priority IRQ after resume. Hardware IRQ vectors
// still aimed at the pre-2026-12-11 BIOS default IRET get the EOI-sending default handler
// a fresh boot installs. Also clears stuck BDA modifier keys, sanitizes out-of-bounds BDA
// keyboard ring pointers, and re-raises pending IDE/AHCI IRQs.
export function repairSnapshotInterruptState(machine: VibeDosMachine): {
	clearedIsr: number;
	repointedVectors: number;
	clearedRemoteIrr: number;
} {
	const cpu = machine.cpu;
	const ifSet = cpu.isLongMode64() ? (cpu.x64.rflags & 0x200n) !== 0n : (cpu.eflags & 0x200) !== 0;
	let apsIdle = true;
	for (let i = 0; i < machine.apCpus.length; i++) {
		const ap = machine.apCpus[i];
		if (!ap.halted && !ap.terminated) apsIdle = false;
	}
	const idle = cpu.halted && ifSet && apsIdle;
	const clearedIsr = machine.memory.repairInterruptStateAfterRestore(idle);
	if (idle) {
		machine.apic.isr.fill(0);
	}
	const clearedRemoteIrr = machine.repairOrphanedRemoteIrr();
	// Clear stuck Shift/Ctrl/Alt modifier bits in BDA 0x0417/0x0418 and sanitize ring pointers.
	const ram = machine.memory.ram;
	if (ram.byteLength >= 0x500) {
		ram[0x0417] &= 0xF0;
		ram[0x0418] = 0;
		const kbdStart = ram[0x0480] | (ram[0x0481] << 8);
		const kbdEnd = ram[0x0482] | (ram[0x0483] << 8);
		if (kbdStart >= 0x1E && kbdEnd > kbdStart && kbdEnd <= 0x100 && (kbdEnd - kbdStart) >= 4) {
			const head = ram[0x041A] | (ram[0x041B] << 8);
			const tail = ram[0x041C] | (ram[0x041D] << 8);
			const bad =
				head < kbdStart ||
				head >= kbdEnd ||
				tail < kbdStart ||
				tail >= kbdEnd ||
				((head - kbdStart) & 1) !== 0 ||
				((tail - kbdStart) & 1) !== 0;
			if (bad) {
				ram[0x041A] = kbdStart & 0xFF;
				ram[0x041B] = (kbdStart >>> 8) & 0xFF;
				ram[0x041C] = kbdStart & 0xFF;
				ram[0x041D] = (kbdStart >>> 8) & 0xFF;
			}
		}
	}
	if (
		machine.ide.isIrqPending() &&
		((machine.memory.picSlave.irr | machine.memory.picSlave.isr) & 0x40) === 0
	) {
		machine.memory.raiseIrq(14);
	}
	if (machine.ahci) {
		const ghc = machine.ahci.read32(0x04);
		const is = machine.ahci.read32(0x08);
		if ((ghc & 0x02) !== 0 && (is & 1) !== 0) {
			machine.memory.raiseIrq(machine.ahci.irq);
		}
	}
	const repointedVectors = machine.bios.repairHwIrqDefaultVectors();
	return { clearedIsr, repointedVectors, clearedRemoteIrr };
}

export function inspectVibeDosSnapshot(buf: Uint8Array): SnapshotSummary {
	if (buf.byteLength < 24) {
		throw new Error('Invalid vibeDOS snapshot: too small');
	}
	if (
		buf[0] !== SNAPSHOT_MAGIC_0 ||
		buf[1] !== SNAPSHOT_MAGIC_1 ||
		buf[2] !== SNAPSHOT_MAGIC_2 ||
		buf[3] !== SNAPSHOT_MAGIC_3
	) {
		throw new Error('Invalid vibeDOS snapshot: bad magic');
	}
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const version = view.getUint32(4, true);
	const metaJsonLen = view.getUint32(8, true);
	const meta = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + metaJsonLen)));
	let pos = 12 + metaJsonLen;
	const numRamPages = view.getUint32(pos, true);
	pos += 4 + numRamPages * (4 + SNAPSHOT_PAGE_SIZE);
	const numVramPages = view.getUint32(pos, true);
	pos += 4 + numVramPages * (4 + SNAPSHOT_PAGE_SIZE);
	const numVgaPlanePages = view.getUint32(pos, true);
	return {
		version,
		metaJsonLen,
		ramSize: meta.memory?.ramSize ?? 0,
		memoryMb: meta.memory?.memoryMb ?? 0,
		numRamPages,
		numVramPages,
		numVgaPlanePages,
		totalBytes: buf.byteLength,
	};
}
