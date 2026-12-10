// Real PE32 (i386) image loader for the x86-32 Win32 HLE kernel runner.
// Maps headers and sections into GuestMemory, zeroes BSS, applies .reloc
// IMAGE_REL_BASED_HIGHLOW relocations, and patches the Import Address Table
// with synthetic HLE thunk addresses in 0xF100_0000..0xF1FF_FFFF.

import { parsePeImage, PeParseError } from '../pe';
import { PeMachine, type PeImageInfo } from '../types';
import {
	alignUp,
	GuestMemory,
	HLE_THUNK_BASE,
	HLE_THUNK_LIMIT,
	HLE_THUNK_STRIDE,
	PAGE_SIZE,
	STACK_LIMIT,
	STACK_TOP,
} from './memory';

const IMAGE_DIRECTORY_ENTRY_IMPORT = 1;
const IMAGE_DIRECTORY_ENTRY_BASERELOC = 5;

const IMAGE_REL_BASED_ABSOLUTE = 0;
const IMAGE_REL_BASED_HIGHLOW = 3;

export interface HleThunkEntry {
	id: number;
	thunkAddr: number;
	dllName: string;
	funcName: string;
	ordinal: number | null;
}

export class HleImportRegistry {
	private nextId = 0;
	private readonly byKey = new Map<string, HleThunkEntry>();
	private readonly byAddr = new Map<number, HleThunkEntry>();

	private makeKey(dllName: string, funcName: string, ordinal: number | null): string {
		const normDll = dllName.toLowerCase();
		if (ordinal !== null) {
			return `${normDll}!#${ordinal}`;
		}
		return `${normDll}!${funcName}`;
	}

	register(dllName: string, funcName: string, ordinal: number | null = null): HleThunkEntry {
		const key = this.makeKey(dllName, funcName, ordinal);
		const existing = this.byKey.get(key);
		if (existing) return existing;

		const id = this.nextId++;
		const thunkAddr = (HLE_THUNK_BASE + id * HLE_THUNK_STRIDE) >>> 0;
		if (thunkAddr >= HLE_THUNK_LIMIT) {
			throw new Error('HLE import thunk address space exhausted');
		}
		const entry: HleThunkEntry = {
			id,
			thunkAddr,
			dllName: dllName.toLowerCase(),
			funcName,
			ordinal,
		};
		this.byKey.set(key, entry);
		this.byAddr.set(thunkAddr, entry);
		return entry;
	}

	resolve(thunkAddr: number): HleThunkEntry | null {
		return this.byAddr.get(thunkAddr >>> 0) ?? null;
	}

	list(): HleThunkEntry[] {
		return [...this.byAddr.values()];
	}
}

export interface ResolvedImportRecord {
	dllName: string;
	funcName: string;
	ordinal: number | null;
	iatAddr: number;
	thunkAddr: number;
}

export interface LoadedPeImage {
	info: PeImageInfo;
	loadBase: number;
	sizeOfImage: number;
	entryPoint: number;
	stackTop: number;
	stackLimit: number;
	relocationsApplied: number;
	resolvedImports: ResolvedImportRecord[];
}

export interface LoadPeOptions {
	preferredBase?: number;
	pid?: number;
	tid?: number;
}

export function loadPe32(
	bytes: Uint8Array,
	mem: GuestMemory,
	imports: HleImportRegistry,
	options: LoadPeOptions = {},
): LoadedPeImage {
	const info = parsePeImage(bytes);

	if (info.machine !== PeMachine.I386 || info.isPe32Plus) {
		throw new PeParseError(
			`Unsupported PE architecture for x86-32 HLE: ${info.machineName} (expected i386 PE32)`,
		);
	}

	const preferredBase = Number(info.imageBase) >>> 0;
	const loadBase = (options.preferredBase !== undefined ? options.preferredBase : preferredBase) >>> 0;
	const alignedImageSize = alignUp(Math.max(info.sizeOfImage, PAGE_SIZE), PAGE_SIZE);

	mem.ensureCapacity(loadBase + alignedImageSize);
	mem.zero(loadBase, alignedImageSize);

	// 1. Map PE headers
	const headerLen = Math.min(info.sizeOfHeaders, bytes.length);
	if (headerLen > 0) {
		mem.writeBytes(loadBase, bytes.subarray(0, headerLen));
	}

	// 2. Map every section and ensure BSS (virtualSize > sizeOfRawData) is zeroed
	for (const sec of info.sections) {
		const dest = (loadBase + sec.virtualAddress) >>> 0;
		const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
		if (span > 0) {
			mem.ensureCapacity(dest + span);
			mem.zero(dest, span);
		}
		if (sec.sizeOfRawData > 0 && sec.pointerToRawData < bytes.length) {
			const copyLen = Math.min(sec.sizeOfRawData, bytes.length - sec.pointerToRawData);
			mem.writeBytes(dest, bytes.subarray(sec.pointerToRawData, sec.pointerToRawData + copyLen));
		}
	}

	// 3. Apply .reloc base relocations if loaded at a different base than ImageBase
	let relocationsApplied = 0;
	const delta = (loadBase - preferredBase) | 0;
	const relocDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_BASERELOC];
	if (delta !== 0 && relocDir && relocDir.virtualAddress > 0 && relocDir.size > 0) {
		const relocStart = (loadBase + relocDir.virtualAddress) >>> 0;
		const relocEnd = (relocStart + relocDir.size) >>> 0;
		let cursor = relocStart;
		while (cursor + 8 <= relocEnd) {
			const pageRva = mem.readU32(cursor);
			const blockSize = mem.readU32(cursor + 4);
			if (blockSize < 8 || cursor + blockSize > relocEnd) break;
			const entryCount = (blockSize - 8) >>> 1;
			for (let i = 0; i < entryCount; i++) {
				const entry = mem.readU16(cursor + 8 + i * 2);
				const type = entry >>> 12;
				const offset = entry & 0x0fff;
				if (type === IMAGE_REL_BASED_ABSOLUTE) {
					continue;
				}
				if (type === IMAGE_REL_BASED_HIGHLOW) {
					const patchAddr = (loadBase + pageRva + offset) >>> 0;
					const orig = mem.readU32(patchAddr);
					mem.writeU32(patchAddr, (orig + delta) >>> 0);
					relocationsApplied++;
				}
			}
			cursor += blockSize;
		}
	}

	// 4. Walk Import Directory Table and patch guest IAT with synthetic HLE thunk addresses
	const resolvedImports: ResolvedImportRecord[] = [];
	const importDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_IMPORT];
	if (importDir && importDir.virtualAddress > 0) {
		let descAddr = (loadBase + importDir.virtualAddress) >>> 0;
		for (let d = 0; d < 256; d++, descAddr += 20) {
			const originalFirstThunk = mem.readU32(descAddr + 0);
			const timeDateStamp = mem.readU32(descAddr + 4);
			const forwarderChain = mem.readU32(descAddr + 8);
			const nameRva = mem.readU32(descAddr + 12);
			const firstThunk = mem.readU32(descAddr + 16);

			if (
				originalFirstThunk === 0 &&
				timeDateStamp === 0 &&
				forwarderChain === 0 &&
				nameRva === 0 &&
				firstThunk === 0
			) {
				break;
			}

			const dllName = mem.readCString((loadBase + nameRva) >>> 0);
			const lookupRva = originalFirstThunk !== 0 ? originalFirstThunk : firstThunk;
			if (lookupRva === 0 || firstThunk === 0) continue;

			let lookupAddr = (loadBase + lookupRva) >>> 0;
			let iatAddr = (loadBase + firstThunk) >>> 0;

			for (let t = 0; t < 2048; t++, lookupAddr += 4, iatAddr += 4) {
				const thunkVal = mem.readU32(lookupAddr);
				if (thunkVal === 0) break;

				let funcName: string;
				let ordinal: number | null = null;
				if ((thunkVal & 0x8000_0000) !== 0) {
					ordinal = thunkVal & 0xffff;
					funcName = `Ordinal#${ordinal}`;
				} else {
					// Hint (2 bytes) + null-terminated ASCII name
					funcName = mem.readCString((loadBase + thunkVal + 2) >>> 0);
				}

				const entry = imports.register(dllName, funcName, ordinal);
				mem.writeU32(iatAddr, entry.thunkAddr);
				resolvedImports.push({
					dllName: entry.dllName,
					funcName: entry.funcName,
					ordinal: entry.ordinal,
					iatAddr,
					thunkAddr: entry.thunkAddr,
				});
			}
		}
	}

	// 5. Initialize TEB and PEB
	mem.initTebPeb(loadBase, options.pid ?? 1200, options.tid ?? 1204);

	return {
		info,
		loadBase,
		sizeOfImage: alignedImageSize,
		entryPoint: (loadBase + info.entryPointRva) >>> 0,
		stackTop: STACK_TOP,
		stackLimit: STACK_LIMIT,
		relocationsApplied,
		resolvedImports,
	};
}
