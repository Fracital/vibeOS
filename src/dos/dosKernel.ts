// vibeDOS MS-DOS 5.0 kernel: MCB allocator, PSP, .COM/MZ .EXE/NE loader, INT 20h/21h/27h/2Fh, and virtual FS.

import { PcBios } from './bios';
import { Cpu16 } from './cpu16';
import { DosMemory } from './memory';

export const CB_INT20 = 0x40;
export const CB_INT21 = 0x41;
export const CB_INT27 = 0x42;
export const CB_INT2F = 0x43;

export const MCB_FIRST_SEG = 0x0800;
export const MCB_END_SEG = 0x9FFF;

// Standard DOS error codes
export const DOS_ERR_INVALID_FUNC = 0x01;
export const DOS_ERR_FILE_NOT_FOUND = 0x02;
export const DOS_ERR_PATH_NOT_FOUND = 0x03;
export const DOS_ERR_TOO_MANY_FILES = 0x04;
export const DOS_ERR_ACCESS_DENIED = 0x05;
export const DOS_ERR_INVALID_HANDLE = 0x06;
export const DOS_ERR_MCB_DESTROYED = 0x07;
export const DOS_ERR_INSUFFICIENT_MEM = 0x08;
export const DOS_ERR_INVALID_BLOCK = 0x09;
export const DOS_ERR_BAD_FORMAT = 0x0B;
export const DOS_ERR_INVALID_DRIVE = 0x0F;
export const DOS_ERR_NO_MORE_FILES = 0x12;

// DOS file attributes
export const DOS_ATTR_READONLY = 0x01;
export const DOS_ATTR_HIDDEN = 0x02;
export const DOS_ATTR_SYSTEM = 0x04;
export const DOS_ATTR_VOLUME = 0x08;
export const DOS_ATTR_DIRECTORY = 0x10;
export const DOS_ATTR_ARCHIVE = 0x20;

export interface DosFileStat {
	name: string;
	size: number;
	attributes: number;
	mtime: Date;
}

export interface DosFsLike {
	stat(relPath: string): DosFileStat | null;
	readFile(relPath: string): Uint8Array | null;
	writeFile(relPath: string, data: Uint8Array, attributes?: number): boolean;
	deleteFile(relPath: string): boolean;
	mkdir(relPath: string): boolean;
	rmdir(relPath: string): boolean;
	rename(oldRelPath: string, newRelPath: string): boolean;
	listDir(relPath: string): DosFileStat[] | null;
	setAttributes(relPath: string, attributes: number): boolean;
}

interface MemFsEntry {
	name: string;
	isDir: boolean;
	attributes: number;
	data: Uint8Array;
	mtime: Date;
}

function normalizeRelPath(p: string): string {
	const parts = p.replace(/\\/g, '/').split('/').filter((s) => s.length > 0 && s !== '.');
	const out: string[] = [];
	for (const part of parts) {
		if (part === '..') {
			out.pop();
		} else {
			out.push(part.toUpperCase());
		}
	}
	return out.join('/');
}

function parentDirOf(normPath: string): string {
	const idx = normPath.lastIndexOf('/');
	return idx < 0 ? '' : normPath.slice(0, idx);
}

function baseNameOf(normPath: string): string {
	const idx = normPath.lastIndexOf('/');
	return idx < 0 ? normPath : normPath.slice(idx + 1);
}

export class MemoryDosFs implements DosFsLike {
	private readonly entries = new Map<string, MemFsEntry>();

	constructor() {
		this.entries.set('', {
			name: '',
			isDir: true,
			attributes: DOS_ATTR_DIRECTORY,
			data: new Uint8Array(0),
			mtime: new Date(),
		});
	}

	stat(relPath: string): DosFileStat | null {
		const norm = normalizeRelPath(relPath);
		const e = this.entries.get(norm);
		if (!e) return null;
		return {
			name: e.name,
			size: e.isDir ? 0 : e.data.length,
			attributes: e.attributes,
			mtime: e.mtime,
		};
	}

	readFile(relPath: string): Uint8Array | null {
		const norm = normalizeRelPath(relPath);
		const e = this.entries.get(norm);
		if (!e || e.isDir) return null;
		return new Uint8Array(e.data);
	}

	writeFile(relPath: string, data: Uint8Array, attributes = DOS_ATTR_ARCHIVE): boolean {
		const norm = normalizeRelPath(relPath);
		if (!norm) return false;
		const parent = parentDirOf(norm);
		const parentEntry = this.entries.get(parent);
		if (!parentEntry || !parentEntry.isDir) return false;
		const copy = new Uint8Array(data.length);
		copy.set(data);
		this.entries.set(norm, {
			name: baseNameOf(norm),
			isDir: false,
			attributes: attributes & ~DOS_ATTR_DIRECTORY,
			data: copy,
			mtime: new Date(),
		});
		return true;
	}

	deleteFile(relPath: string): boolean {
		const norm = normalizeRelPath(relPath);
		const e = this.entries.get(norm);
		if (!e || e.isDir) return false;
		return this.entries.delete(norm);
	}

	mkdir(relPath: string): boolean {
		const norm = normalizeRelPath(relPath);
		if (!norm || this.entries.has(norm)) return false;
		const parent = parentDirOf(norm);
		const parentEntry = this.entries.get(parent);
		if (!parentEntry || !parentEntry.isDir) return false;
		this.entries.set(norm, {
			name: baseNameOf(norm),
			isDir: true,
			attributes: DOS_ATTR_DIRECTORY,
			data: new Uint8Array(0),
			mtime: new Date(),
		});
		return true;
	}

	rmdir(relPath: string): boolean {
		const norm = normalizeRelPath(relPath);
		if (!norm) return false;
		const e = this.entries.get(norm);
		if (!e || !e.isDir) return false;
		const prefix = norm + '/';
		for (const key of this.entries.keys()) {
			if (key.startsWith(prefix)) return false; // Directory not empty
		}
		return this.entries.delete(norm);
	}

	rename(oldRelPath: string, newRelPath: string): boolean {
		const oldNorm = normalizeRelPath(oldRelPath);
		const newNorm = normalizeRelPath(newRelPath);
		if (!oldNorm || !newNorm || this.entries.has(newNorm)) return false;
		const e = this.entries.get(oldNorm);
		if (!e) return false;
		const newParent = this.entries.get(parentDirOf(newNorm));
		if (!newParent || !newParent.isDir) return false;
		this.entries.delete(oldNorm);
		e.name = baseNameOf(newNorm);
		this.entries.set(newNorm, e);
		return true;
	}

	listDir(relPath: string): DosFileStat[] | null {
		const norm = normalizeRelPath(relPath);
		const dir = this.entries.get(norm);
		if (!dir || !dir.isDir) return null;
		const out: DosFileStat[] = [];
		const prefix = norm ? norm + '/' : '';
		for (const [key, e] of this.entries.entries()) {
			if (!key || !key.startsWith(prefix)) continue;
			const rest = key.slice(prefix.length);
			if (rest.includes('/')) continue;
			out.push({
				name: e.name,
				size: e.isDir ? 0 : e.data.length,
				attributes: e.attributes,
				mtime: e.mtime,
			});
		}
		out.sort((a, b) => a.name.localeCompare(b.name));
		return out;
	}

	setAttributes(relPath: string, attributes: number): boolean {
		const norm = normalizeRelPath(relPath);
		const e = this.entries.get(norm);
		if (!e) return false;
		e.attributes = e.isDir ? (attributes | DOS_ATTR_DIRECTORY) : (attributes & ~DOS_ATTR_DIRECTORY);
		return true;
	}
}

export interface MzHeader {
	signature: number;
	lastPageBytes: number;
	pageCount: number;
	relocCount: number;
	headerParas: number;
	minAlloc: number;
	maxAlloc: number;
	initSs: number;
	initSp: number;
	checksum: number;
	initIp: number;
	initCs: number;
	relocTableOffset: number;
	overlayNumber: number;
	newHeaderOffset: number;
}

export interface NeSegmentEntry {
	sectorOffset: number;
	length: number;
	flags: number;
	minAlloc: number;
}

export interface NeHeader {
	linkerVersion: number;
	linkerRevision: number;
	entryTableOffset: number;
	entryTableLength: number;
	flags: number;
	autoDataSeg: number;
	heapSize: number;
	stackSize: number;
	initIp: number;
	initCs: number;
	initSp: number;
	initSs: number;
	segmentCount: number;
	moduleRefCount: number;
	nonResNameTableSize: number;
	segTableOffset: number;
	resTableOffset: number;
	resNameTableOffset: number;
	modRefTableOffset: number;
	impNameTableOffset: number;
	alignShift: number;
	targetOs: number;
	expectedWinVersion: number;
	moduleName: string;
	segments: NeSegmentEntry[];
}

export function parseMzHeader(bytes: Uint8Array): MzHeader | null {
	if (bytes.length < 28) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const sig = dv.getUint16(0, true);
	if (sig !== 0x5A4D && sig !== 0x4D5A) return null;
	return {
		signature: sig,
		lastPageBytes: dv.getUint16(2, true),
		pageCount: dv.getUint16(4, true),
		relocCount: dv.getUint16(6, true),
		headerParas: dv.getUint16(8, true),
		minAlloc: dv.getUint16(10, true),
		maxAlloc: dv.getUint16(12, true),
		initSs: dv.getUint16(14, true),
		initSp: dv.getUint16(16, true),
		checksum: dv.getUint16(18, true),
		initIp: dv.getUint16(20, true),
		initCs: dv.getUint16(22, true),
		relocTableOffset: dv.getUint16(24, true),
		overlayNumber: dv.getUint16(26, true),
		newHeaderOffset: bytes.length >= 64 ? dv.getUint32(60, true) : 0,
	};
}

export function parseNeHeader(bytes: Uint8Array): NeHeader | null {
	const mz = parseMzHeader(bytes);
	if (!mz || mz.newHeaderOffset === 0 || mz.newHeaderOffset + 64 > bytes.length) return null;
	const base = mz.newHeaderOffset;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (dv.getUint16(base, true) !== 0x454E) return null; // 'NE'

	const segCount = dv.getUint16(base + 0x1C, true);
	const segTableOffset = dv.getUint16(base + 0x22, true);
	const resNameTableOffset = dv.getUint16(base + 0x26, true);
	const segments: NeSegmentEntry[] = [];

	for (let i = 0; i < segCount; i++) {
		const off = base + segTableOffset + i * 8;
		if (off + 8 > bytes.length) break;
		segments.push({
			sectorOffset: dv.getUint16(off, true),
			length: dv.getUint16(off + 2, true),
			flags: dv.getUint16(off + 4, true),
			minAlloc: dv.getUint16(off + 6, true),
		});
	}

	let moduleName = '';
	const namePos = base + resNameTableOffset;
	if (namePos < bytes.length) {
		const len = bytes[namePos];
		for (let i = 0; i < len && namePos + 1 + i < bytes.length; i++) {
			moduleName += String.fromCharCode(bytes[namePos + 1 + i]);
		}
	}

	return {
		linkerVersion: bytes[base + 2],
		linkerRevision: bytes[base + 3],
		entryTableOffset: dv.getUint16(base + 4, true),
		entryTableLength: dv.getUint16(base + 6, true),
		flags: dv.getUint16(base + 0x0C, true),
		autoDataSeg: dv.getUint16(base + 0x0E, true),
		heapSize: dv.getUint16(base + 0x10, true),
		stackSize: dv.getUint16(base + 0x12, true),
		initIp: dv.getUint16(base + 0x14, true),
		initCs: dv.getUint16(base + 0x16, true),
		initSp: dv.getUint16(base + 0x18, true),
		initSs: dv.getUint16(base + 0x1A, true),
		segmentCount: segCount,
		moduleRefCount: dv.getUint16(base + 0x1E, true),
		nonResNameTableSize: dv.getUint16(base + 0x20, true),
		segTableOffset,
		resTableOffset: dv.getUint16(base + 0x24, true),
		resNameTableOffset,
		modRefTableOffset: dv.getUint16(base + 0x28, true),
		impNameTableOffset: dv.getUint16(base + 0x2A, true),
		alignShift: dv.getUint16(base + 0x32, true) || 9,
		targetOs: bytes[base + 0x36],
		expectedWinVersion: dv.getUint16(base + 0x3E, true),
		moduleName,
		segments,
	};
}

interface OpenFileHandle {
	kind: 'console' | 'file';
	drive: number;
	relPath: string;
	mode: number; // 0=R, 1=W, 2=RW
	pos: number;
	data: Uint8Array;
	dirty: boolean;
	mtime: Date;
}

interface SavedParentProcess {
	regs: Uint16Array;
	sregs: Uint16Array;
	ip: number;
	flags: number;
	pspSeg: number;
	dtaSeg: number;
	dtaOff: number;
	childPspSeg: number;
	childEnvSeg: number;
}

interface FindSearchState {
	results: DosFileStat[];
	index: number;
}

function matchDosWildcard(name: string, pattern: string): boolean {
	const n = name.toUpperCase();
	const p = pattern.toUpperCase();
	if (p === '*' || p === '*.*') return true;

	const splitName = (s: string): [string, string] => {
		const dot = s.lastIndexOf('.');
		if (dot < 0) return [s, ''];
		return [s.slice(0, dot), s.slice(dot + 1)];
	};

	const matchPart = (str: string, pat: string): boolean => {
		let si = 0;
		let pi = 0;
		while (pi < pat.length) {
			const pc = pat[pi];
			if (pc === '*') return true;
			if (pc === '?') {
				if (si < str.length) si++;
				pi++;
				continue;
			}
			if (si >= str.length || str[si] !== pc) return false;
			si++;
			pi++;
		}
		return si === str.length;
	};

	const [ns, ne] = splitName(n);
	const [ps, pe] = splitName(p);
	return matchPart(ns, ps) && matchPart(ne, pe);
}

function encodeDosTime(d: Date): number {
	return ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() >> 1) & 0x1F);
}

function encodeDosDate(d: Date): number {
	const yr = Math.max(0, d.getFullYear() - 1980) & 0x7F;
	return (yr << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
}

export class DosKernel {
	readonly memory: DosMemory;
	readonly bios: PcBios;

	readonly drives = new Map<number, DosFsLike>();
	readonly cwdByDrive = new Map<number, string>();
	currentDrive = 2; // C: (0=A, 1=B, 2=C)

	currentPsp = 0x0008;
	dtaSeg = 0x0080;
	dtaOff = 0x0080;
	allocStrategy = 0; // 0=first fit, 1=best fit, 2=last fit
	lastExitCode = 0;
	verifyFlag = false;
	breakCheck = false;

	private readonly handles = new Map<number, OpenFileHandle>();
	private maxHandles = 64;
	private readonly processStack: SavedParentProcess[] = [];
	private findState: FindSearchState | null = null;

	constructor(memory: DosMemory, bios: PcBios) {
		this.memory = memory;
		this.bios = bios;
		this.mountDrive('C', new MemoryDosFs());
		this.initMcbChain();
		this.initStdHandles();
		this.installInterrupts();
	}

	private initStdHandles(): void {
		for (let h = 0; h < 5; h++) {
			this.handles.set(h, {
				kind: 'console',
				drive: this.currentDrive,
				relPath: '',
				mode: 2,
				pos: 0,
				data: new Uint8Array(0),
				dirty: false,
				mtime: new Date(),
			});
		}
	}

	private initMcbChain(): void {
		// Single free MCB spanning MCB_FIRST_SEG .. MCB_END_SEG
		const totalParas = MCB_END_SEG - MCB_FIRST_SEG;
		this.writeMcb(MCB_FIRST_SEG, 0x5A, 0x0000, totalParas, '');
	}

	private writeMcb(mcbSeg: number, type: number, owner: number, sizeParas: number, name: string): void {
		const addr = mcbSeg << 4;
		this.memory.write8(addr, type & 0xFF);
		this.memory.write16(addr + 1, owner & 0xFFFF);
		this.memory.write16(addr + 3, sizeParas & 0xFFFF);
		for (let i = 0; i < 8; i++) {
			this.memory.write8(addr + 8 + i, i < name.length ? name.charCodeAt(i) & 0xFF : 0);
		}
	}

	private readMcb(mcbSeg: number): { type: number; owner: number; size: number } | null {
		const addr = mcbSeg << 4;
		const type = this.memory.read8(addr);
		if (type !== 0x4D && type !== 0x5A) return null;
		return {
			type,
			owner: this.memory.read16(addr + 1),
			size: this.memory.read16(addr + 3),
		};
	}

	private coalesceFreeMcbs(): void {
		let seg = MCB_FIRST_SEG;
		for (let guard = 0; guard < 1024; guard++) {
			const m = this.readMcb(seg);
			if (!m) break;
			if (m.owner === 0 && m.type === 0x4D) {
				const nextSeg = seg + 1 + m.size;
				const next = this.readMcb(nextSeg);
				if (next && next.owner === 0) {
					this.writeMcb(seg, next.type, 0, m.size + 1 + next.size, '');
					continue;
				}
			}
			if (m.type === 0x5A) break;
			seg = seg + 1 + m.size;
		}
	}

	allocateMemory(paras: number, ownerPsp = this.currentPsp): { seg: number; maxAvail: number } {
		this.coalesceFreeMcbs();
		let seg = MCB_FIRST_SEG;
		let maxAvail = 0;
		let chosenSeg = -1;
		let chosenSize = -1;

		for (let guard = 0; guard < 1024; guard++) {
			const m = this.readMcb(seg);
			if (!m) break;
			if (m.owner === 0) {
				if (m.size > maxAvail) maxAvail = m.size;
				if (m.size >= paras) {
					if (this.allocStrategy === 0) {
						chosenSeg = seg;
						chosenSize = m.size;
						break;
					}
					if (this.allocStrategy === 1) {
						if (chosenSeg < 0 || m.size < chosenSize) {
							chosenSeg = seg;
							chosenSize = m.size;
						}
					} else {
						chosenSeg = seg;
						chosenSize = m.size;
					}
				}
			}
			if (m.type === 0x5A) break;
			seg = seg + 1 + m.size;
		}

		if (chosenSeg < 0) {
			return { seg: 0, maxAvail };
		}

		const m = this.readMcb(chosenSeg)!;
		if (m.size > paras) {
			const nextSeg = chosenSeg + 1 + paras;
			const rem = m.size - paras - 1;
			this.writeMcb(nextSeg, m.type, 0x0000, rem, '');
			this.writeMcb(chosenSeg, 0x4D, ownerPsp, paras, '');
		} else {
			this.writeMcb(chosenSeg, m.type, ownerPsp, m.size, '');
		}
		return { seg: chosenSeg + 1, maxAvail };
	}

	freeMemory(blockSeg: number): boolean {
		if (blockSeg <= MCB_FIRST_SEG) return false;
		const mcbSeg = blockSeg - 1;
		const m = this.readMcb(mcbSeg);
		if (!m) return false;
		this.writeMcb(mcbSeg, m.type, 0x0000, m.size, '');
		this.coalesceFreeMcbs();
		return true;
	}

	resizeMemory(blockSeg: number, newParas: number): { ok: boolean; maxAvail: number } {
		if (blockSeg <= MCB_FIRST_SEG) return { ok: false, maxAvail: 0 };
		this.coalesceFreeMcbs();
		const mcbSeg = blockSeg - 1;
		const m = this.readMcb(mcbSeg);
		if (!m) return { ok: false, maxAvail: 0 };

		if (newParas === m.size) {
			return { ok: true, maxAvail: m.size };
		}
		if (newParas < m.size) {
			const nextSeg = mcbSeg + 1 + newParas;
			const rem = m.size - newParas - 1;
			this.writeMcb(nextSeg, m.type, 0x0000, rem, '');
			this.writeMcb(mcbSeg, 0x4D, m.owner, newParas, '');
			this.coalesceFreeMcbs();
			return { ok: true, maxAvail: newParas };
		}

		// Expand into immediately following free MCB(s)
		let avail = m.size;
		let tailType = m.type;
		let nextSeg = mcbSeg + 1 + m.size;
		while (tailType === 0x4D) {
			const next = this.readMcb(nextSeg);
			if (!next || next.owner !== 0) break;
			avail += 1 + next.size;
			tailType = next.type;
			nextSeg = nextSeg + 1 + next.size;
			if (avail >= newParas) break;
		}

		if (avail < newParas) {
			return { ok: false, maxAvail: avail };
		}

		if (avail > newParas) {
			const splitSeg = mcbSeg + 1 + newParas;
			const rem = avail - newParas - 1;
			this.writeMcb(splitSeg, tailType, 0x0000, rem, '');
			this.writeMcb(mcbSeg, 0x4D, m.owner, newParas, '');
		} else {
			this.writeMcb(mcbSeg, tailType, m.owner, avail, '');
		}
		return { ok: true, maxAvail: newParas };
	}

	freeProcessBlocks(ownerPsp: number): void {
		let seg = MCB_FIRST_SEG;
		for (let guard = 0; guard < 1024; guard++) {
			const m = this.readMcb(seg);
			if (!m) break;
			if (m.owner === ownerPsp) {
				this.writeMcb(seg, m.type, 0x0000, m.size, '');
			}
			if (m.type === 0x5A) break;
			seg = seg + 1 + m.size;
		}
		this.coalesceFreeMcbs();
	}

	mountDrive(letter: string, fs: DosFsLike): void {
		const idx = letter.toUpperCase().charCodeAt(0) - 65;
		if (idx < 0 || idx > 25) return;
		this.drives.set(idx, fs);
		if (!this.cwdByDrive.has(idx)) {
			this.cwdByDrive.set(idx, '');
		}
	}

	unmountDrive(letter: string): boolean {
		const idx = letter.toUpperCase().charCodeAt(0) - 65;
		if (!this.drives.delete(idx)) return false;
		this.cwdByDrive.delete(idx);
		return true;
	}

	// commands implemented in TS (INTERLNK) that EXEC runs in place of a guest binary; each returns
	// the exit code that INT 21h AH=4Dh reports and writes its output through writeConsole
	readonly hostPrograms = new Map<string, (args: string, kernel: DosKernel) => number>();

	findHostProgram(path: string): ((args: string, kernel: DosKernel) => number) | null {
		const base = path.trim().replace(/\//g, '\\').split('\\').pop() ?? '';
		const name = base.replace(/^[A-Za-z]:/, '').replace(/\.(EXE|COM)$/i, '').toUpperCase();
		return this.hostPrograms.get(name) ?? null;
	}

	runHostProgram(path: string, args: string): number | null {
		const prog = this.findHostProgram(path);
		if (!prog) return null;
		this.lastExitCode = prog(args.trim(), this) & 0xFF;
		return this.lastExitCode;
	}

	writeConsole(text: string): void {
		for (const ch of text.replace(/\r?\n/g, '\r\n')) {
			this.bios.teletypeChar(ch.charCodeAt(0) & 0xFF);
		}
	}

	resolveDosPath(rawPath: string): { drive: number; fs: DosFsLike; relPath: string } | null {
		let p = rawPath.trim().replace(/\//g, '\\');
		let drive = this.currentDrive;
		if (p.length >= 2 && p[1] === ':') {
			drive = p.toUpperCase().charCodeAt(0) - 65;
			p = p.slice(2);
		}
		const fs = this.drives.get(drive);
		if (!fs) return null;

		const cwd = this.cwdByDrive.get(drive) ?? '';
		const combined = p.startsWith('\\') ? p.slice(1) : (cwd ? `${cwd}\\${p}` : p);
		return { drive, fs, relPath: normalizeRelPath(combined) };
	}

	private buildEnvBlock(progPath: string, ownerPsp: number): number {
		const envStrings = ['COMSPEC=C:\\COMMAND.COM', 'PATH=C:\\'];
		const bytes: number[] = [];
		for (const s of envStrings) {
			for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
			bytes.push(0);
		}
		bytes.push(0); // End of environment
		bytes.push(0x01, 0x00); // Additional string count = 1
		const upperProg = progPath.toUpperCase();
		for (let i = 0; i < upperProg.length; i++) bytes.push(upperProg.charCodeAt(i));
		bytes.push(0);

		const paras = Math.max(16, Math.ceil(bytes.length / 16));
		const alloc = this.allocateMemory(paras, ownerPsp);
		if (alloc.seg === 0) return 0;
		const envAddr = alloc.seg << 4;
		for (let i = 0; i < bytes.length; i++) {
			this.memory.write8(envAddr + i, bytes[i]);
		}
		return alloc.seg;
	}

	private buildPsp(pspSeg: number, topSeg: number, envSeg: number, parentPsp: number, cmdTail: string): void {
		const base = pspSeg << 4;
		for (let i = 0; i < 0x100; i++) this.memory.write8(base + i, 0);

		// 0x00: INT 20h
		this.memory.write8(base + 0x00, 0xCD);
		this.memory.write8(base + 0x01, 0x20);
		// 0x02: Top of conventional memory segment
		this.memory.write16(base + 0x02, topSeg);
		// 0x16: Parent PSP segment
		this.memory.write16(base + 0x16, parentPsp);
		// 0x18..0x2B: Default JFT
		for (let i = 0; i < 20; i++) {
			this.memory.write8(base + 0x18 + i, i < 5 ? i : 0xFF);
		}
		// 0x2C: Environment block segment
		this.memory.write16(base + 0x2C, envSeg);
		// 0x32: JFT size (20) & far pointer
		this.memory.write16(base + 0x32, 20);
		this.memory.write16(base + 0x34, 0x0018);
		this.memory.write16(base + 0x36, pspSeg);
		// 0x50: INT 21h; RETF
		this.memory.write8(base + 0x50, 0xCD);
		this.memory.write8(base + 0x51, 0x21);
		this.memory.write8(base + 0x52, 0xCB);
		// 0x80: Command tail (max 126 chars + CR)
		const tail = cmdTail.slice(0, 126);
		this.memory.write8(base + 0x80, tail.length);
		for (let i = 0; i < tail.length; i++) {
			this.memory.write8(base + 0x81 + i, tail.charCodeAt(i) & 0xFF);
		}
		this.memory.write8(base + 0x81 + tail.length, 0x0D);
	}

	loadProgram(path: string, args: string, cpu: Cpu16, asChild = false): { ok: boolean; errorCode: number; pspSeg: number } {
		const resolved = this.resolveDosPath(path);
		if (!resolved) return { ok: false, errorCode: DOS_ERR_PATH_NOT_FOUND, pspSeg: 0 };
		const bytes = resolved.fs.readFile(resolved.relPath);
		if (!bytes) return { ok: false, errorCode: DOS_ERR_FILE_NOT_FOUND, pspSeg: 0 };

		const mz = parseMzHeader(bytes);
		const parentPsp = this.currentPsp;
		const savedParent: SavedParentProcess | null = asChild
			? {
				regs: new Uint16Array(cpu.regs),
				sregs: new Uint16Array(cpu.sregs),
				ip: cpu.ip,
				flags: cpu.flags,
				pspSeg: this.currentPsp,
				dtaSeg: this.dtaSeg,
				dtaOff: this.dtaOff,
				childPspSeg: 0,
				childEnvSeg: 0,
			}
			: null;

		const envSeg = this.buildEnvBlock(path, 0xFFFF);
		if (envSeg === 0) return { ok: false, errorCode: DOS_ERR_INSUFFICIENT_MEM, pspSeg: 0 };

		let pspSeg = 0;
		let blockSizeParas = 0;

		if (mz) {
			const headerBytes = mz.headerParas * 16;
			let imageSize = mz.pageCount * 512;
			if (mz.lastPageBytes > 0) {
				imageSize = (mz.pageCount - 1) * 512 + mz.lastPageBytes;
			}
			imageSize = Math.min(bytes.length, imageSize) - headerBytes;
			if (imageSize < 0) {
				this.freeMemory(envSeg);
				return { ok: false, errorCode: DOS_ERR_BAD_FORMAT, pspSeg: 0 };
			}
			const imageParas = Math.ceil(imageSize / 16);
			const minParas = 0x10 + imageParas + mz.minAlloc;
			const probe = this.allocateMemory(0xFFFF, 0xFFFF);
			const maxAvail = probe.maxAvail;
			if (maxAvail < minParas) {
				this.freeMemory(envSeg);
				return { ok: false, errorCode: DOS_ERR_INSUFFICIENT_MEM, pspSeg: 0 };
			}
			const wantParas = mz.maxAlloc === 0xFFFF
				? maxAvail
				: Math.min(maxAvail, 0x10 + imageParas + mz.maxAlloc);
			const alloc = this.allocateMemory(wantParas, 0xFFFF);
			pspSeg = alloc.seg;
			blockSizeParas = wantParas;

			// Patch MCB owners to pspSeg
			this.memory.write16(((envSeg - 1) << 4) + 1, pspSeg);
			this.memory.write16(((pspSeg - 1) << 4) + 1, pspSeg);
			this.buildPsp(pspSeg, pspSeg + blockSizeParas, envSeg, parentPsp, args);

			const loadSeg = (pspSeg + 0x10) & 0xFFFF;
			const loadAddr = loadSeg << 4;
			for (let i = 0; i < imageSize; i++) {
				this.memory.write8(loadAddr + i, bytes[headerBytes + i]);
			}

			// Apply MZ relocation table
			const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			for (let i = 0; i < mz.relocCount; i++) {
				const rPos = mz.relocTableOffset + i * 4;
				if (rPos + 4 > bytes.length) break;
				const relOff = dv.getUint16(rPos, true);
				const relSeg = dv.getUint16(rPos + 2, true);
				const targetSeg = (loadSeg + relSeg) & 0xFFFF;
				const orig = this.memory.readSeg16(targetSeg, relOff);
				this.memory.writeSeg16(targetSeg, relOff, (orig + loadSeg) & 0xFFFF);
			}

			cpu.ds = pspSeg;
			cpu.es = pspSeg;
			cpu.cs = (loadSeg + mz.initCs) & 0xFFFF;
			cpu.ip = mz.initIp;
			cpu.ss = (loadSeg + mz.initSs) & 0xFFFF;
			cpu.sp = mz.initSp;
			cpu.ax = 0;
			cpu.bx = 0;
			cpu.cx = 0x00FF;
			cpu.dx = pspSeg;
			cpu.si = cpu.ip;
			cpu.di = cpu.sp;
		} else {
			// .COM binary
			const probe = this.allocateMemory(0xFFFF, 0xFFFF);
			const needParas = Math.max(0x100, Math.ceil((bytes.length + 0x100) / 16));
			if (probe.maxAvail < needParas) {
				this.freeMemory(envSeg);
				return { ok: false, errorCode: DOS_ERR_INSUFFICIENT_MEM, pspSeg: 0 };
			}
			const alloc = this.allocateMemory(probe.maxAvail, 0xFFFF);
			pspSeg = alloc.seg;
			blockSizeParas = probe.maxAvail;

			this.memory.write16(((envSeg - 1) << 4) + 1, pspSeg);
			this.memory.write16(((pspSeg - 1) << 4) + 1, pspSeg);
			this.buildPsp(pspSeg, pspSeg + blockSizeParas, envSeg, parentPsp, args);

			const loadAddr = (pspSeg << 4) + 0x100;
			for (let i = 0; i < bytes.length; i++) {
				this.memory.write8(loadAddr + i, bytes[i]);
			}

			cpu.cs = pspSeg;
			cpu.ds = pspSeg;
			cpu.es = pspSeg;
			cpu.ss = pspSeg;
			cpu.ip = 0x0100;
			cpu.sp = 0xFFFE;
			this.memory.writeSeg16(pspSeg, 0xFFFE, 0x0000); // RET -> PSP:0000 (INT 20h)
			cpu.ax = 0;
			cpu.bx = 0;
			cpu.cx = 0x00FF;
			cpu.dx = pspSeg;
			cpu.si = 0x0100;
			cpu.di = 0xFFFE;
		}

		this.currentPsp = pspSeg;
		this.dtaSeg = pspSeg;
		this.dtaOff = 0x0080;
		cpu.halted = false;
		cpu.terminated = false;

		if (savedParent) {
			savedParent.childPspSeg = pspSeg;
			savedParent.childEnvSeg = envSeg;
			this.processStack.push(savedParent);
		}

		return { ok: true, errorCode: 0, pspSeg };
	}

	private terminateProcess(cpu: Cpu16, exitCode: number, keepResidentParas = 0): void {
		this.lastExitCode = exitCode & 0xFF;
		const endingPsp = this.currentPsp;

		if (keepResidentParas > 0) {
			this.resizeMemory(endingPsp, keepResidentParas);
		} else {
			this.freeProcessBlocks(endingPsp);
		}

		const parent = this.processStack.pop();
		if (parent) {
			cpu.regs.set(parent.regs);
			cpu.sregs.set(parent.sregs);
			cpu.ip = parent.ip;
			cpu.flags = parent.flags;
			this.currentPsp = parent.pspSeg;
			this.dtaSeg = parent.dtaSeg;
			this.dtaOff = parent.dtaOff;
			cpu.setInterruptCarry(false);
			return;
		}

		cpu.exitCode = this.lastExitCode;
		cpu.terminated = true;
	}

	private installInterrupts(): void {
		this.memory.installInterruptCallback<Cpu16>(0x20, CB_INT20, (cpu) => {
			this.terminateProcess(cpu, 0);
		});
		this.memory.installInterruptCallback<Cpu16>(0x21, CB_INT21, (cpu) => {
			this.handleInt21(cpu);
		});
		this.memory.installInterruptCallback<Cpu16>(0x27, CB_INT27, (cpu) => {
			const paras = Math.ceil((cpu.dx + 15) / 16);
			this.terminateProcess(cpu, 0, Math.max(0x10, paras));
		});
		this.memory.installInterruptCallback<Cpu16>(0x2F, CB_INT2F, (cpu) => {
			this.handleInt2F(cpu);
		});
	}

	private handleInt2F(cpu: Cpu16): void {
		// Delegate XMS (4300h/4310h) and DPMI (1687h) to DosExtenders when attached.
		if (this.bios.dosExtenders && this.bios.dosExtenders.handleInt2F(cpu)) {
			return;
		}
		// Multiplex interrupt: XMS (4300h), DPMI (1687h), Windows enhanced mode (1600h)
		if (cpu.ax === 0x1600) {
			cpu.al = 0x00; // Neither Windows 386 nor Win 3.x enhanced mode active
			return;
		}
		if (cpu.ax === 0x4300) {
			cpu.al = 0x00; // No XMS driver
			return;
		}
		if (cpu.ax === 0x1680) {
			cpu.al = 0x00; // Release current VM time-slice acknowledged
			return;
		}
	}

	private allocHandle(entry: OpenFileHandle): number {
		for (let h = 5; h < this.maxHandles; h++) {
			if (!this.handles.has(h)) {
				this.handles.set(h, entry);
				return h;
			}
		}
		return -1;
	}

	private writeDtaFindEntry(stat: DosFileStat): void {
		const seg = this.dtaSeg;
		const off = this.dtaOff;
		this.memory.writeSeg8(seg, (off + 0x15) & 0xFFFF, stat.attributes & 0xFF);
		this.memory.writeSeg16(seg, (off + 0x16) & 0xFFFF, encodeDosTime(stat.mtime));
		this.memory.writeSeg16(seg, (off + 0x18) & 0xFFFF, encodeDosDate(stat.mtime));
		this.memory.writeSeg16(seg, (off + 0x1A) & 0xFFFF, stat.size & 0xFFFF);
		this.memory.writeSeg16(seg, (off + 0x1C) & 0xFFFF, (stat.size >>> 16) & 0xFFFF);
		const name = stat.name.toUpperCase().slice(0, 12);
		for (let i = 0; i < 13; i++) {
			this.memory.writeSeg8(seg, (off + 0x1E + i) & 0xFFFF, i < name.length ? name.charCodeAt(i) : 0);
		}
	}

	private handleInt21(cpu: Cpu16): void {
		const ah = cpu.ah;

		switch (ah) {
			case 0x00: // Terminate program
				this.terminateProcess(cpu, 0);
				return;

			case 0x01: { // Read char with echo
				const k = this.bios.popBiosKey();
				if (k === null) {
					cpu.ip = (cpu.ip - 3) & 0xFFFF;
					cpu.halted = true;
					return;
				}
				const ch = k & 0xFF;
				this.bios.teletypeChar(ch);
				cpu.al = ch;
				return;
			}

			case 0x02: { // Write char to stdout (DL)
				this.bios.teletypeChar(cpu.dl);
				cpu.al = cpu.dl;
				return;
			}

			case 0x06: { // Direct console I/O
				if (cpu.dl === 0xFF) {
					const k = this.bios.popBiosKey();
					if (k === null) {
						cpu.al = 0;
						cpu.setInterruptZero(true);
					} else {
						cpu.al = k & 0xFF;
						cpu.setInterruptZero(false);
					}
				} else {
					this.bios.teletypeChar(cpu.dl);
					cpu.al = cpu.dl;
				}
				return;
			}

			case 0x07:
			case 0x08: { // Read char without echo
				const k = this.bios.popBiosKey();
				if (k === null) {
					cpu.ip = (cpu.ip - 3) & 0xFFFF;
					cpu.halted = true;
					return;
				}
				cpu.al = k & 0xFF;
				return;
			}

			case 0x09: { // Write '$'-terminated string at DS:DX
				const str = this.memory.readDollarString(cpu.ds, cpu.dx);
				for (let i = 0; i < str.length; i++) {
					this.bios.teletypeChar(str.charCodeAt(i));
				}
				cpu.al = 0x24;
				return;
			}

			case 0x0A: { // Buffered keyboard input at DS:DX
				const maxLen = this.memory.readSeg8(cpu.ds, cpu.dx);
				let count = 0;
				while (count < Math.max(0, maxLen - 1)) {
					const k = this.bios.popBiosKey();
					if (k === null) break;
					const ch = k & 0xFF;
					if (ch === 0x0D) break;
					this.memory.writeSeg8(cpu.ds, (cpu.dx + 2 + count) & 0xFFFF, ch);
					this.bios.teletypeChar(ch);
					count++;
				}
				this.memory.writeSeg8(cpu.ds, (cpu.dx + 1) & 0xFFFF, count);
				this.memory.writeSeg8(cpu.ds, (cpu.dx + 2 + count) & 0xFFFF, 0x0D);
				return;
			}

			case 0x0B: { // Check stdin status
				cpu.al = this.bios.peekBiosKey() !== null ? 0xFF : 0x00;
				return;
			}

			case 0x0C: { // Flush keyboard buffer and invoke AL
				while (this.bios.popBiosKey() !== null) {
					// drain
				}
				if (cpu.al === 0x01 || cpu.al === 0x06 || cpu.al === 0x07 || cpu.al === 0x08 || cpu.al === 0x0A) {
					cpu.ah = cpu.al;
					this.handleInt21(cpu);
				}
				return;
			}

			case 0x0D: // Disk reset
				return;

			case 0x0E: { // Select default drive (DL: 0=A, 2=C)
				if (this.drives.has(cpu.dl)) {
					this.currentDrive = cpu.dl;
				}
				cpu.al = 26;
				return;
			}

			case 0x19: // Get current default drive
				cpu.al = this.currentDrive;
				return;

			case 0x1A: // Set DTA address (DS:DX)
				this.dtaSeg = cpu.ds;
				this.dtaOff = cpu.dx;
				return;

			case 0x25: // Set interrupt vector (AL=vec, DS:DX=handler)
				this.memory.setInterruptVector(cpu.al, cpu.ds, cpu.dx);
				return;

			case 0x2A: { // Get system date
				const now = new Date();
				cpu.cx = now.getFullYear();
				cpu.dh = now.getMonth() + 1;
				cpu.dl = now.getDate();
				cpu.al = now.getDay();
				return;
			}

			case 0x2B: // Set system date
				cpu.al = 0;
				return;

			case 0x2C: { // Get system time
				const now = new Date();
				cpu.ch = now.getHours();
				cpu.cl = now.getMinutes();
				cpu.dh = now.getSeconds();
				cpu.dl = Math.floor(now.getMilliseconds() / 10);
				return;
			}

			case 0x2D: // Set system time
				cpu.al = 0;
				return;

			case 0x2E:
				this.verifyFlag = cpu.al !== 0;
				return;

			case 0x2F: // Get DTA address -> ES:BX
				cpu.es = this.dtaSeg;
				cpu.bx = this.dtaOff;
				return;

			case 0x30: // Get DOS version (MS-DOS 5.00)
				cpu.al = 5;
				cpu.ah = 0;
				cpu.bh = 0xFF; // MS-DOS OEM ID
				cpu.bl = 0;
				cpu.cx = 0;
				return;

			case 0x33: // Ctrl-Break check / boot drive
				if (cpu.al === 0x00) cpu.dl = this.breakCheck ? 1 : 0;
				else if (cpu.al === 0x01) this.breakCheck = cpu.dl !== 0;
				else if (cpu.al === 0x05) cpu.dl = 3; // Boot drive C: (1=A, 3=C)
				else if (cpu.al === 0x06) {
					cpu.bl = 5; cpu.bh = 0; cpu.dl = 0; cpu.dh = 0x10;
				}
				return;

			case 0x35: { // Get interrupt vector (AL=vec -> ES:BX)
				const ivt = this.memory.getInterruptVector(cpu.al);
				cpu.es = ivt.seg;
				cpu.bx = ivt.off;
				return;
			}

			case 0x36: { // Get free disk space (DL: 0=default, 1=A, 3=C)
				const drv = cpu.dl === 0 ? this.currentDrive : cpu.dl - 1;
				if (!this.drives.has(drv)) {
					cpu.ax = 0xFFFF;
					return;
				}
				cpu.ax = 8;     // Sectors per cluster
				cpu.bx = 8192;  // Free clusters (~32 MB)
				cpu.cx = 512;   // Bytes per sector
				cpu.dx = 16384; // Total clusters (~64 MB)
				return;
			}

			case 0x39: { // MKDIR (DS:DX)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				if (!r || !r.fs.mkdir(r.relPath)) {
					cpu.ax = DOS_ERR_PATH_NOT_FOUND;
					cpu.setInterruptCarry(true);
				} else {
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x3A: { // RMDIR (DS:DX)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				if (!r || !r.fs.rmdir(r.relPath)) {
					cpu.ax = DOS_ERR_PATH_NOT_FOUND;
					cpu.setInterruptCarry(true);
				} else {
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x3B: { // CHDIR (DS:DX)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				const st = r ? r.fs.stat(r.relPath) : null;
				if (!r || !st || (st.attributes & DOS_ATTR_DIRECTORY) === 0) {
					cpu.ax = DOS_ERR_PATH_NOT_FOUND;
					cpu.setInterruptCarry(true);
				} else {
					this.cwdByDrive.set(r.drive, r.relPath);
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x3C: { // Create/truncate file (DS:DX, CX=attr)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				if (!r || !r.fs.writeFile(r.relPath, new Uint8Array(0), cpu.cx & 0x3F)) {
					cpu.ax = DOS_ERR_PATH_NOT_FOUND;
					cpu.setInterruptCarry(true);
					return;
				}
				const h = this.allocHandle({
					kind: 'file',
					drive: r.drive,
					relPath: r.relPath,
					mode: 2,
					pos: 0,
					data: new Uint8Array(0),
					dirty: true,
					mtime: new Date(),
				});
				if (h < 0) {
					cpu.ax = DOS_ERR_TOO_MANY_FILES;
					cpu.setInterruptCarry(true);
					return;
				}
				cpu.ax = h;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x3D: { // Open existing file (DS:DX, AL=mode)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				const data = r ? r.fs.readFile(r.relPath) : null;
				const st = r ? r.fs.stat(r.relPath) : null;
				if (!r || data === null || st === null) {
					cpu.ax = DOS_ERR_FILE_NOT_FOUND;
					cpu.setInterruptCarry(true);
					return;
				}
				const h = this.allocHandle({
					kind: 'file',
					drive: r.drive,
					relPath: r.relPath,
					mode: cpu.al & 3,
					pos: 0,
					data,
					dirty: false,
					mtime: st.mtime,
				});
				if (h < 0) {
					cpu.ax = DOS_ERR_TOO_MANY_FILES;
					cpu.setInterruptCarry(true);
					return;
				}
				cpu.ax = h;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x3E: { // Close file handle (BX)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				if (entry.kind === 'file') {
					if (entry.dirty) {
						const fs = this.drives.get(entry.drive);
						fs?.writeFile(entry.relPath, entry.data);
					}
					this.handles.delete(cpu.bx);
				}
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x3F: { // Read from file/device (BX=handle, CX=count, DS:DX=buf)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				if (entry.kind === 'console') {
					let read = 0;
					while (read < cpu.cx) {
						const k = this.bios.popBiosKey();
						if (k === null) break;
						this.memory.writeSeg8(cpu.ds, (cpu.dx + read) & 0xFFFF, k & 0xFF);
						read++;
					}
					cpu.ax = read;
					cpu.setInterruptCarry(false);
					return;
				}
				const avail = Math.max(0, entry.data.length - entry.pos);
				const toRead = Math.min(cpu.cx, avail);
				for (let i = 0; i < toRead; i++) {
					this.memory.writeSeg8(cpu.ds, (cpu.dx + i) & 0xFFFF, entry.data[entry.pos + i]);
				}
				entry.pos += toRead;
				cpu.ax = toRead;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x40: { // Write to file/device (BX=handle, CX=count, DS:DX=buf)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				if (entry.kind === 'console') {
					for (let i = 0; i < cpu.cx; i++) {
						this.bios.teletypeChar(this.memory.readSeg8(cpu.ds, (cpu.dx + i) & 0xFFFF));
					}
					cpu.ax = cpu.cx;
					cpu.setInterruptCarry(false);
					return;
				}
				if (entry.mode === 0) {
					cpu.ax = DOS_ERR_ACCESS_DENIED;
					cpu.setInterruptCarry(true);
					return;
				}
				if (cpu.cx === 0) {
					// Truncate file at current position
					entry.data = entry.data.slice(0, entry.pos);
					entry.dirty = true;
					const fs = this.drives.get(entry.drive);
					fs?.writeFile(entry.relPath, entry.data);
					cpu.ax = 0;
					cpu.setInterruptCarry(false);
					return;
				}
				const endPos = entry.pos + cpu.cx;
				if (endPos > entry.data.length) {
					const grown = new Uint8Array(endPos);
					grown.set(entry.data);
					entry.data = grown;
				}
				for (let i = 0; i < cpu.cx; i++) {
					entry.data[entry.pos + i] = this.memory.readSeg8(cpu.ds, (cpu.dx + i) & 0xFFFF);
				}
				entry.pos = endPos;
				entry.dirty = true;
				entry.mtime = new Date();
				const fs = this.drives.get(entry.drive);
				fs?.writeFile(entry.relPath, entry.data);
				cpu.ax = cpu.cx;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x41: { // Unlink / delete file (DS:DX)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				if (!r || !r.fs.deleteFile(r.relPath)) {
					cpu.ax = DOS_ERR_FILE_NOT_FOUND;
					cpu.setInterruptCarry(true);
				} else {
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x42: { // LSEEK (BX=handle, AL=origin, CX:DX=signed offset)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				const rawOff = ((cpu.cx << 16) | cpu.dx) >> 0;
				let newPos = entry.pos;
				if (cpu.al === 0) newPos = rawOff;
				else if (cpu.al === 1) newPos = entry.pos + rawOff;
				else if (cpu.al === 2) newPos = entry.data.length + rawOff;
				else {
					cpu.ax = DOS_ERR_INVALID_FUNC;
					cpu.setInterruptCarry(true);
					return;
				}
				if (newPos < 0) newPos = 0;
				entry.pos = newPos;
				cpu.dx = (newPos >>> 16) & 0xFFFF;
				cpu.ax = newPos & 0xFFFF;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x43: { // CHMOD / Get or set file attributes (DS:DX, AL=0 get / 1 set)
				const path = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(path);
				if (!r) {
					cpu.ax = DOS_ERR_FILE_NOT_FOUND;
					cpu.setInterruptCarry(true);
					return;
				}
				if (cpu.al === 0x00) {
					const st = r.fs.stat(r.relPath);
					if (!st) {
						cpu.ax = DOS_ERR_FILE_NOT_FOUND;
						cpu.setInterruptCarry(true);
						return;
					}
					cpu.cx = st.attributes;
					cpu.setInterruptCarry(false);
				} else if (cpu.al === 0x01) {
					if (!r.fs.setAttributes(r.relPath, cpu.cx)) {
						cpu.ax = DOS_ERR_FILE_NOT_FOUND;
						cpu.setInterruptCarry(true);
						return;
					}
					cpu.setInterruptCarry(false);
				} else {
					cpu.ax = DOS_ERR_INVALID_FUNC;
					cpu.setInterruptCarry(true);
				}
				return;
			}

			case 0x44: { // IOCTL
				const sub = cpu.al;
				if (sub === 0x00) { // Get device info
					const entry = this.handles.get(cpu.bx);
					if (!entry) {
						cpu.ax = DOS_ERR_INVALID_HANDLE;
						cpu.setInterruptCarry(true);
						return;
					}
					cpu.dx = entry.kind === 'console' ? 0x0083 : (entry.drive & 0x3F);
					cpu.setInterruptCarry(false);
					return;
				}
				if (sub === 0x08) { // Check if block device removable
					const drv = cpu.bl === 0 ? this.currentDrive : cpu.bl - 1;
					if (!this.drives.has(drv)) {
						cpu.ax = DOS_ERR_INVALID_DRIVE;
						cpu.setInterruptCarry(true);
						return;
					}
					cpu.ax = drv < 2 ? 0 : 1; // Floppy removable, HDD non-removable
					cpu.setInterruptCarry(false);
					return;
				}
				if (sub === 0x09) { // Check if block device remote
					cpu.dx = 0;
					cpu.setInterruptCarry(false);
					return;
				}
				cpu.ax = 0;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x45: { // DUP handle (BX -> AX)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				const h = this.allocHandle(entry);
				if (h < 0) {
					cpu.ax = DOS_ERR_TOO_MANY_FILES;
					cpu.setInterruptCarry(true);
					return;
				}
				cpu.ax = h;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x46: { // DUP2 (BX -> CX)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				this.handles.set(cpu.cx, entry);
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x47: { // GETCWD (DL=drive 0=cur/1=A, DS:SI=64-byte buf)
				const drv = cpu.dl === 0 ? this.currentDrive : cpu.dl - 1;
				if (!this.drives.has(drv)) {
					cpu.ax = DOS_ERR_INVALID_DRIVE;
					cpu.setInterruptCarry(true);
					return;
				}
				const cwd = (this.cwdByDrive.get(drv) ?? '').replace(/\//g, '\\');
				for (let i = 0; i < cwd.length && i < 63; i++) {
					this.memory.writeSeg8(cpu.ds, (cpu.si + i) & 0xFFFF, cwd.charCodeAt(i));
				}
				this.memory.writeSeg8(cpu.ds, (cpu.si + Math.min(63, cwd.length)) & 0xFFFF, 0);
				cpu.ax = 0x0100;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x48: { // Allocate memory (BX=paragraphs -> AX=seg)
				const res = this.allocateMemory(cpu.bx, this.currentPsp);
				if (res.seg === 0) {
					cpu.ax = DOS_ERR_INSUFFICIENT_MEM;
					cpu.bx = res.maxAvail;
					cpu.setInterruptCarry(true);
				} else {
					cpu.ax = res.seg;
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x49: { // Free memory (ES=seg)
				if (!this.freeMemory(cpu.es)) {
					cpu.ax = DOS_ERR_INVALID_BLOCK;
					cpu.setInterruptCarry(true);
				} else {
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x4A: { // Resize memory block (ES=seg, BX=new paras)
				const res = this.resizeMemory(cpu.es, cpu.bx);
				if (!res.ok) {
					cpu.ax = DOS_ERR_INSUFFICIENT_MEM;
					cpu.bx = res.maxAvail;
					cpu.setInterruptCarry(true);
				} else {
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x4B: { // EXEC (AL=00h load & execute, DS:DX=filename, ES:BX=param block)
				if (cpu.al !== 0x00) {
					cpu.ax = DOS_ERR_INVALID_FUNC;
					cpu.setInterruptCarry(true);
					return;
				}
				const filename = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const cmdOff = this.memory.readSeg16(cpu.es, (cpu.bx + 2) & 0xFFFF);
				const cmdSeg = this.memory.readSeg16(cpu.es, (cpu.bx + 4) & 0xFFFF);
				let args = '';
				if (cmdSeg !== 0 || cmdOff !== 0) {
					const len = this.memory.readSeg8(cmdSeg, cmdOff);
					for (let i = 0; i < len && i < 126; i++) {
						args += String.fromCharCode(this.memory.readSeg8(cmdSeg, (cmdOff + 1 + i) & 0xFFFF));
					}
				}
				if (this.runHostProgram(filename, args) !== null) {
					cpu.ax = 0;
					cpu.setInterruptCarry(false);
					return;
				}
				const res = this.loadProgram(filename, args, cpu, true);
				if (!res.ok) {
					cpu.ax = res.errorCode;
					cpu.setInterruptCarry(true);
				} else {
					// Bypass the IRET after callback by jumping directly into the loaded child.
					// loadProgram already set CS:IP and SS:SP for the child, and saved parent state.
					// To prevent the trailing IRET byte of the callback from popping the child's stack,
					// push a fake interrupt frame pointing to the child's entry point.
					cpu.push16(cpu.flags);
					cpu.push16(cpu.cs);
					cpu.push16(cpu.ip);
					const cbAddr = this.memory.getInterruptVector(0x21);
					cpu.cs = cbAddr.seg;
					cpu.ip = (cbAddr.off + 3) & 0xFFFF; // Points directly at 0xCF (IRET)
				}
				return;
			}

			case 0x4C: // Exit with return code (AL)
				this.terminateProcess(cpu, cpu.al);
				return;

			case 0x4D: // Get return code of child process
				cpu.ax = this.lastExitCode & 0xFF;
				return;

			case 0x4E: { // FindFirst (DS:DX=pattern, CX=attr mask)
				const raw = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const r = this.resolveDosPath(raw);
				if (!r) {
					cpu.ax = DOS_ERR_FILE_NOT_FOUND;
					cpu.setInterruptCarry(true);
					return;
				}
				const dir = parentDirOf(r.relPath);
				const pattern = baseNameOf(r.relPath) || '*.*';
				const entries = r.fs.listDir(dir);
				if (!entries) {
					cpu.ax = DOS_ERR_PATH_NOT_FOUND;
					cpu.setInterruptCarry(true);
					return;
				}
				const attrMask = cpu.cx & 0xFF;
				const matched = entries.filter((e) => {
					if ((e.attributes & DOS_ATTR_DIRECTORY) && (attrMask & DOS_ATTR_DIRECTORY) === 0) return false;
					if ((e.attributes & DOS_ATTR_HIDDEN) && (attrMask & DOS_ATTR_HIDDEN) === 0) return false;
					if ((e.attributes & DOS_ATTR_SYSTEM) && (attrMask & DOS_ATTR_SYSTEM) === 0) return false;
					return matchDosWildcard(e.name, pattern);
				});
				if (matched.length === 0) {
					this.findState = null;
					cpu.ax = DOS_ERR_NO_MORE_FILES;
					cpu.setInterruptCarry(true);
					return;
				}
				this.findState = { results: matched, index: 1 };
				this.writeDtaFindEntry(matched[0]);
				cpu.ax = 0;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x4F: { // FindNext
				if (!this.findState || this.findState.index >= this.findState.results.length) {
					this.findState = null;
					cpu.ax = DOS_ERR_NO_MORE_FILES;
					cpu.setInterruptCarry(true);
					return;
				}
				const entry = this.findState.results[this.findState.index++];
				this.writeDtaFindEntry(entry);
				cpu.ax = 0;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x50: // Set current PSP (BX)
				this.currentPsp = cpu.bx;
				return;

			case 0x51:
			case 0x62: // Get current PSP -> BX
				cpu.bx = this.currentPsp;
				return;

			case 0x56: { // Rename file (DS:DX -> ES:DI)
				const oldPath = this.memory.readAsciiZ(cpu.ds, cpu.dx);
				const newPath = this.memory.readAsciiZ(cpu.es, cpu.di);
				const rOld = this.resolveDosPath(oldPath);
				const rNew = this.resolveDosPath(newPath);
				if (!rOld || !rNew || rOld.drive !== rNew.drive || !rOld.fs.rename(rOld.relPath, rNew.relPath)) {
					cpu.ax = DOS_ERR_FILE_NOT_FOUND;
					cpu.setInterruptCarry(true);
				} else {
					cpu.setInterruptCarry(false);
				}
				return;
			}

			case 0x57: { // Get/Set file date & time (BX=handle, AL=0 get / 1 set)
				const entry = this.handles.get(cpu.bx);
				if (!entry) {
					cpu.ax = DOS_ERR_INVALID_HANDLE;
					cpu.setInterruptCarry(true);
					return;
				}
				if (cpu.al === 0x00) {
					cpu.cx = encodeDosTime(entry.mtime);
					cpu.dx = encodeDosDate(entry.mtime);
					cpu.setInterruptCarry(false);
				} else if (cpu.al === 0x01) {
					cpu.setInterruptCarry(false);
				} else {
					cpu.ax = DOS_ERR_INVALID_FUNC;
					cpu.setInterruptCarry(true);
				}
				return;
			}

			case 0x58: { // Get/Set memory allocation strategy
				if (cpu.al === 0x00) {
					cpu.ax = this.allocStrategy;
					cpu.setInterruptCarry(false);
				} else if (cpu.al === 0x01) {
					this.allocStrategy = cpu.bx & 3;
					cpu.setInterruptCarry(false);
				} else {
					cpu.ax = DOS_ERR_INVALID_FUNC;
					cpu.setInterruptCarry(true);
				}
				return;
			}

			case 0x67: { // Set handle count (BX)
				this.maxHandles = Math.max(20, Math.min(255, cpu.bx));
				cpu.setInterruptCarry(false);
				return;
			}

			default:
				cpu.al = 0;
				cpu.setInterruptCarry(false);
				return;
		}
	}
}
