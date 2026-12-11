#!/usr/bin/env node
// Builds public/catalogs/pe-stubs.json.br from:
// 1. Real local PE binaries found in public/ and appfiles/ (parsed directly).
// 2. Existing catalog metadata in public/catalogs/index.json.br and app-previews.json.br.
// 3. Spec-accurate synthesized NT PE stubs for all 38 core Windows DLLs & EXEs,
//    enriched with real Win32 export tables from src/nt/x86hle/win32ApiCatalog.ts.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const CATALOG_INDEX_PATH = path.join(ROOT, 'public/catalogs/index.json.br');
const APP_PREVIEWS_PATH = path.join(ROOT, 'public/catalogs/app-previews.json.br');
const OUTPUT_PATH = path.join(ROOT, 'public/catalogs/pe-stubs.json.br');

const PE_MACHINE_X86 = 0x014c;
const PE_MACHINE_X64 = 0x8664;
const PE32_MAGIC = 0x010b;
const PE32_PLUS_MAGIC = 0x020b;

const IMAGE_FILE_RELOCS_STRIPPED = 0x0001;
const IMAGE_FILE_EXECUTABLE_IMAGE = 0x0002;
const IMAGE_FILE_LARGE_ADDRESS_AWARE = 0x0020;
const IMAGE_FILE_32BIT_MACHINE = 0x0100;
const IMAGE_FILE_DLL = 0x2000;

const SUBSYSTEM_NATIVE = 1;
const SUBSYSTEM_WINDOWS_GUI = 2;
const SUBSYSTEM_WINDOWS_CUI = 3;

const DLL_CHAR_DEFAULT = 0x8140; // DYNAMIC_BASE | NX_COMPAT | TERMINAL_SERVER_AWARE

const SEC_CODE = 0x60000020; // CNT_CODE | MEM_EXECUTE | MEM_READ
const SEC_RDATA = 0x40000040; // CNT_INITIALIZED_DATA | MEM_READ
const SEC_DATA = 0xc0000040; // CNT_INITIALIZED_DATA | MEM_READ | MEM_WRITE

const OS_PRIORITY = {
	win10: 100,
	win11: 98,
	win81: 95,
	win7: 92,
	winxp: 90,
	win2k: 85,
	winnt4: 75,
	winme: 65,
	win98: 60,
	win95: 55,
	winnt351: 50,
	winnt31: 45,
	local: 80,
	synthetic: 40,
};

function alignUp(val, align) {
	if (align <= 0) return val;
	return Math.ceil(val / align) * align;
}

function readAsciiZ(bytes, offset, maxLen = 256) {
	if (offset < 0 || offset >= bytes.length) return '';
	let end = offset;
	const limit = Math.min(bytes.length, offset + maxLen);
	while (end < limit && bytes[end] !== 0) end++;
	let out = '';
	for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i]);
	return out;
}

function rvaToFileOffset(rva, sections) {
	if (rva <= 0) return null;
	for (const sec of sections) {
		const vAddr = sec[1];
		const vSize = sec[2];
		const rawAddr = sec[3];
		const rawSize = sec[4];
		const span = Math.max(vSize, rawSize);
		if (rva >= vAddr && rva < vAddr + span) {
			const delta = rva - vAddr;
			return delta < rawSize ? rawAddr + delta : null;
		}
	}
	return null;
}

/**
 * Extracts UTF-16LE StringFileInfo keys from a PE resource section (VS_VERSION_INFO).
 */
function extractVersionInfoFromPe(bytes, dataDirectories, sections) {
	const rsrcDir = dataDirectories[2];
	if (!rsrcDir || rsrcDir.virtualAddress === 0 || rsrcDir.size === 0) return undefined;
	const rsrcOff = rvaToFileOffset(rsrcDir.virtualAddress, sections);
	if (rsrcOff === null) return undefined;
	const rsrcLen = Math.min(rsrcDir.size, bytes.length - rsrcOff);
	if (rsrcLen < 64) return undefined;

	const slice = bytes.subarray(rsrcOff, rsrcOff + rsrcLen);
	const utf16 = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('utf16le');

	const keys = [
		['FileVersion', 'fileVersion'],
		['ProductVersion', 'productVersion'],
		['FileDescription', 'fileDescription'],
		['CompanyName', 'companyName'],
		['ProductName', 'productName'],
		['OriginalFilename', 'originalFilename'],
	];

	const info = {};
	for (const [winKey, prop] of keys) {
		const idx = utf16.indexOf(winKey + '\0');
		if (idx < 0) continue;
		let pos = idx + winKey.length + 1;
		while (pos < utf16.length && utf16.charCodeAt(pos) === 0) pos++;
		let end = pos;
		while (end < utf16.length && end - pos < 160 && utf16.charCodeAt(end) !== 0) end++;
		const val = utf16.slice(pos, end).replace(/[\u0000-\u001f]/g, '').trim();
		if (val && val.length >= 2) {
			info[prop] = val;
		}
	}
	return Object.keys(info).length > 0 ? info : undefined;
}

/**
 * Parses a real PE32/PE32+ file on disk into a PeStubEntry.
 */
function parseRealPeFile(bytes, name, osId, relPath) {
	if (bytes.length < 0x80) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(0, true) !== 0x5a4d) return null;
	const eLfanew = view.getUint32(0x3c, true);
	if (eLfanew < 0x40 || eLfanew + 24 > bytes.length) return null;
	if (view.getUint32(eLfanew, true) !== 0x00004550) return null;

	const coffOff = eLfanew + 4;
	const machine = view.getUint16(coffOff, true);
	const numberOfSections = view.getUint16(coffOff + 2, true);
	const timeDateStamp = view.getUint32(coffOff + 4, true);
	const sizeOfOptionalHeader = view.getUint16(coffOff + 16, true);
	const characteristics = view.getUint16(coffOff + 18, true);

	const optOff = coffOff + 20;
	if (sizeOfOptionalHeader < 96 || optOff + sizeOfOptionalHeader > bytes.length) return null;
	const optMagic = view.getUint16(optOff, true);
	if (optMagic !== PE32_MAGIC && optMagic !== PE32_PLUS_MAGIC) return null;
	const isPe32Plus = optMagic === PE32_PLUS_MAGIC;

	const entryPointRva = view.getUint32(optOff + 16, true);
	const imageBase = isPe32Plus
		? Number(view.getBigUint64(optOff + 24, true))
		: view.getUint32(optOff + 28, true);
	const sizeOfImage = view.getUint32(optOff + 56, true);
	const sizeOfHeaders = view.getUint32(optOff + 60, true);
	const subsystem = view.getUint16(optOff + 68, true);
	const dllCharacteristics = view.getUint16(optOff + 70, true);

	const numRvaOff = isPe32Plus ? optOff + 108 : optOff + 92;
	const dataDirOff = isPe32Plus ? optOff + 112 : optOff + 96;
	const numDirs = Math.min(view.getUint32(numRvaOff, true), 16);
	const dataDirectories = [];
	for (let i = 0; i < numDirs; i++) {
		const off = dataDirOff + i * 8;
		if (off + 8 > optOff + sizeOfOptionalHeader) break;
		dataDirectories.push({
			virtualAddress: view.getUint32(off, true),
			size: view.getUint32(off + 4, true),
		});
	}

	const secTableOff = optOff + sizeOfOptionalHeader;
	const sections = [];
	for (let i = 0; i < numberOfSections; i++) {
		const off = secTableOff + i * 40;
		if (off + 40 > bytes.length) break;
		const secName = readAsciiZ(bytes, off, 8);
		const vSize = view.getUint32(off + 8, true);
		const vAddr = view.getUint32(off + 12, true);
		const rawSize = view.getUint32(off + 16, true);
		const rawAddr = view.getUint32(off + 20, true);
		const secChar = view.getUint32(off + 36, true);
		sections.push([secName, vAddr, vSize, rawAddr, rawSize, secChar]);
	}

	// Exports (DataDirectory[0])
	const exports = [];
	const expDir = dataDirectories[0];
	if (expDir && expDir.virtualAddress > 0 && expDir.size >= 40) {
		const expOff = rvaToFileOffset(expDir.virtualAddress, sections);
		if (expOff !== null && expOff + 40 <= bytes.length) {
			const base = view.getUint32(expOff + 16, true);
			const numFuncs = Math.min(view.getUint32(expOff + 20, true), 16384);
			const numNames = Math.min(view.getUint32(expOff + 24, true), 16384);
			const funcsOff = rvaToFileOffset(view.getUint32(expOff + 28, true), sections);
			const namesOff = rvaToFileOffset(view.getUint32(expOff + 32, true), sections);
			const ordsOff = rvaToFileOffset(view.getUint32(expOff + 36, true), sections);
			if (funcsOff !== null && namesOff !== null && ordsOff !== null) {
				const seenOrds = new Set();
				for (let i = 0; i < numNames; i++) {
					if (namesOff + i * 4 + 4 > bytes.length || ordsOff + i * 2 + 2 > bytes.length) break;
					const nameRva = view.getUint32(namesOff + i * 4, true);
					const ordIdx = view.getUint16(ordsOff + i * 2, true);
					if (ordIdx >= numFuncs || funcsOff + ordIdx * 4 + 4 > bytes.length) continue;
					const fnRva = view.getUint32(funcsOff + ordIdx * 4, true);
					const nameOff = rvaToFileOffset(nameRva, sections);
					const fnName = nameOff !== null ? readAsciiZ(bytes, nameOff, 256) : '';
					if (fnName) {
						exports.push([fnName, base + ordIdx, fnRva]);
						seenOrds.add(ordIdx);
					}
				}
			}
		}
	}

	// Imports (DataDirectory[1])
	const imports = {};
	const impDir = dataDirectories[1];
	if (impDir && impDir.virtualAddress > 0 && impDir.size > 0) {
		const impOff = rvaToFileOffset(impDir.virtualAddress, sections);
		if (impOff !== null) {
			for (let d = 0; d < 256; d++) {
				const dOff = impOff + d * 20;
				if (dOff + 20 > bytes.length) break;
				const oft = view.getUint32(dOff, true);
				const nameRva = view.getUint32(dOff + 12, true);
				const ft = view.getUint32(dOff + 16, true);
				if (oft === 0 && nameRva === 0 && ft === 0) break;
				const dllNameOff = rvaToFileOffset(nameRva, sections);
				if (dllNameOff === null) continue;
				const dllName = readAsciiZ(bytes, dllNameOff, 128).toLowerCase();
				if (!dllName) continue;
				const fns = [];
				const thunkOff = rvaToFileOffset(oft || ft, sections);
				if (thunkOff !== null) {
					const stride = isPe32Plus ? 8 : 4;
					for (let t = 0; t < 1024; t++) {
						const cur = thunkOff + t * stride;
						if (cur + stride > bytes.length) break;
						if (isPe32Plus) {
							const v = view.getBigUint64(cur, true);
							if (v === 0n) break;
							if ((v & 0x8000000000000000n) !== 0n) {
								fns.push(`Ordinal#${Number(v & 0xffffn)}`);
							} else {
								const hnOff = rvaToFileOffset(Number(v & 0x7fffffffn), sections);
								if (hnOff !== null && hnOff + 2 < bytes.length) {
									const fn = readAsciiZ(bytes, hnOff + 2, 128);
									if (fn) fns.push(fn);
								}
							}
						} else {
							const v = view.getUint32(cur, true);
							if (v === 0) break;
							if ((v & 0x80000000) !== 0) {
								fns.push(`Ordinal#${v & 0xffff}`);
							} else {
								const hnOff = rvaToFileOffset(v, sections);
								if (hnOff !== null && hnOff + 2 < bytes.length) {
									const fn = readAsciiZ(bytes, hnOff + 2, 128);
									if (fn) fns.push(fn);
								}
							}
						}
					}
				}
				imports[dllName] = fns;
			}
		}
	}

	const versionInfo = extractVersionInfoFromPe(bytes, dataDirectories, sections);
	const headerLen = Math.min(
		bytes.length,
		Math.max(secTableOff + numberOfSections * 40, Math.min(sizeOfHeaders || 1024, 4096)),
	);
	const headersB64 = Buffer.from(bytes.subarray(0, headerLen)).toString('base64');

	return {
		name: name.toLowerCase(),
		osId,
		path: relPath,
		fileSize: bytes.length,
		machine,
		imageBase,
		sizeOfImage,
		entryPointRva,
		subsystem,
		characteristics,
		dllCharacteristics,
		timeDateStamp,
		headersB64,
		exports,
		imports,
		...(versionInfo ? { versionInfo } : {}),
		sections,
	};
}

/**
 * Synthesizes a valid PE32 or PE32+ header block (DOS + PE + OptionalHeader + Section Table)
 * and matching section tuples for a stub entry.
 */
function synthesizePeHeadersAndSections({
	name,
	fileSize,
	machine,
	isDll,
	subsystem,
	timeDateStamp,
	exportCount,
}) {
	const isPe32Plus = machine === PE_MACHINE_X64;
	const fileAlignment = 0x200;
	const sectionAlignment = 0x1000;
	const effectiveFileSize = Math.max(fileSize || 0, 0x1000);
	const sizeOfHeaders = 0x400; // 1024 bytes fits DOS + PE + OptHdr + up to 14 sections

	const imageBase = isDll
		? isPe32Plus
			? 0x180000000
			: 0x10000000
		: isPe32Plus
			? 0x140000000
			: 0x00400000;

	const characteristics = isDll
		? IMAGE_FILE_EXECUTABLE_IMAGE | IMAGE_FILE_DLL | (isPe32Plus ? IMAGE_FILE_LARGE_ADDRESS_AWARE : IMAGE_FILE_32BIT_MACHINE)
		: IMAGE_FILE_EXECUTABLE_IMAGE |
			(isPe32Plus ? IMAGE_FILE_LARGE_ADDRESS_AWARE : IMAGE_FILE_32BIT_MACHINE | IMAGE_FILE_RELOCS_STRIPPED);

	const payloadBytes = Math.max(effectiveFileSize - sizeOfHeaders, 0x600);
	const hasEdata = exportCount > 0;
	const estEdataSize = hasEdata ? alignUp(Math.max(0x200, 64 + exportCount * 36), fileAlignment) : 0;

	// Partition raw file bytes cleanly across .text, .rdata, .data, (.edata)
	let cursorRaw = sizeOfHeaders;
	let cursorRva = sectionAlignment;
	const sections = [];

	const remainingForCodeAndData = Math.max(0x600, payloadBytes - estEdataSize);
	const textRaw = Math.max(0x200, alignUp(Math.floor(remainingForCodeAndData * 0.6), fileAlignment));
	const rdataRaw = Math.max(0x200, alignUp(Math.floor(remainingForCodeAndData * 0.25), fileAlignment));
	const dataRaw = Math.max(0x200, alignUp(Math.max(0x200, remainingForCodeAndData - textRaw - rdataRaw), fileAlignment));

	const pushSec = (secName, rawSz, chars) => {
		const rawAddr = cursorRaw;
		const clampedRaw = Math.min(rawSz, Math.max(0x200, effectiveFileSize - cursorRaw));
		const vAddr = cursorRva;
		const vSize = clampedRaw;
		sections.push([secName, vAddr, vSize, rawAddr, clampedRaw, chars]);
		cursorRaw += clampedRaw;
		cursorRva += alignUp(Math.max(vSize, sectionAlignment), sectionAlignment);
		return sections[sections.length - 1];
	};

	const textSec = pushSec('.text', textRaw, SEC_CODE);
	pushSec('.rdata', rdataRaw, SEC_RDATA);
	pushSec('.data', dataRaw, SEC_DATA);

	let edataSec = null;
	if (hasEdata) {
		const edataRaw = Math.max(0x200, estEdataSize);
		const vAddr = cursorRva;
		const rawAddr = cursorRaw < effectiveFileSize ? cursorRaw : sizeOfHeaders;
		const clampedRaw = Math.min(edataRaw, Math.max(0x200, effectiveFileSize - rawAddr));
		edataSec = ['.edata', vAddr, clampedRaw, rawAddr, clampedRaw, SEC_RDATA];
		sections.push(edataSec);
		cursorRaw = Math.min(effectiveFileSize, rawAddr + clampedRaw);
		cursorRva += alignUp(Math.max(clampedRaw, sectionAlignment), sectionAlignment);
	}

	const entryPointRva = textSec[1];
	const sizeOfImage = alignUp(cursorRva, sectionAlignment);

	const buf = new Uint8Array(sizeOfHeaders);
	const view = new DataView(buf.buffer);

	// DOS Header (0x00..0x3F) + tiny DOS stub (0x40..0x7F)
	view.setUint16(0x00, 0x5a4d, true); // 'MZ'
	view.setUint16(0x02, 0x0090, true); // e_cblp
	view.setUint16(0x04, 0x0003, true); // e_cp
	view.setUint16(0x08, 0x0004, true); // e_cparhdr
	view.setUint16(0x0c, 0xffff, true); // e_maxalloc
	view.setUint16(0x10, 0x00b8, true); // e_sp
	view.setUint16(0x18, 0x0040, true); // e_lfarlc
	const eLfanew = 0x80;
	view.setUint32(0x3c, eLfanew, true);

	// Standard DOS stub message
	const stubMsg = 'This program cannot be run in DOS mode.\r\n$';
	for (let i = 0; i < stubMsg.length && 0x4e + i < eLfanew; i++) {
		buf[0x4e + i] = stubMsg.charCodeAt(i);
	}

	// PE Signature
	view.setUint32(eLfanew, 0x00004550, true); // 'PE\0\0'

	// COFF File Header (20 bytes at eLfanew + 4)
	const coffOff = eLfanew + 4;
	const optSize = isPe32Plus ? 240 : 224;
	view.setUint16(coffOff + 0, machine, true);
	view.setUint16(coffOff + 2, sections.length, true);
	view.setUint32(coffOff + 4, (timeDateStamp || 0x4802a112) >>> 0, true);
	view.setUint32(coffOff + 8, 0, true);
	view.setUint32(coffOff + 12, 0, true);
	view.setUint16(coffOff + 16, optSize, true);
	view.setUint16(coffOff + 18, characteristics, true);

	// Optional Header
	const optOff = coffOff + 20;
	view.setUint16(optOff + 0, isPe32Plus ? PE32_PLUS_MAGIC : PE32_MAGIC, true);
	buf[optOff + 2] = 14; // MajorLinkerVersion
	buf[optOff + 3] = 0; // MinorLinkerVersion
	view.setUint32(optOff + 4, textSec[4], true); // SizeOfCode
	view.setUint32(optOff + 8, rdataRaw + dataRaw, true); // SizeOfInitializedData
	view.setUint32(optOff + 12, 0, true); // SizeOfUninitializedData
	view.setUint32(optOff + 16, entryPointRva, true); // AddressOfEntryPoint
	view.setUint32(optOff + 20, textSec[1], true); // BaseOfCode

	if (isPe32Plus) {
		view.setBigUint64(optOff + 24, BigInt(imageBase), true);
	} else {
		view.setUint32(optOff + 24, sections[1][1], true); // BaseOfData
		view.setUint32(optOff + 28, imageBase >>> 0, true); // ImageBase
	}

	view.setUint32(optOff + 32, sectionAlignment, true);
	view.setUint32(optOff + 36, fileAlignment, true);
	view.setUint16(optOff + 40, 6, true); // MajorOperatingSystemVersion
	view.setUint16(optOff + 42, 1, true); // MinorOperatingSystemVersion
	view.setUint16(optOff + 44, 6, true); // MajorImageVersion
	view.setUint16(optOff + 46, 1, true); // MinorImageVersion
	view.setUint16(optOff + 48, 5, true); // MajorSubsystemVersion
	view.setUint16(optOff + 50, 1, true); // MinorSubsystemVersion
	view.setUint32(optOff + 56, sizeOfImage, true);
	view.setUint32(optOff + 60, sizeOfHeaders, true);
	view.setUint32(optOff + 64, 0, true); // CheckSum
	view.setUint16(optOff + 68, subsystem, true);
	view.setUint16(optOff + 70, DLL_CHAR_DEFAULT, true);

	if (isPe32Plus) {
		view.setBigUint64(optOff + 72, 0x100000n, true); // SizeOfStackReserve
		view.setBigUint64(optOff + 80, 0x1000n, true); // SizeOfStackCommit
		view.setBigUint64(optOff + 88, 0x100000n, true); // SizeOfHeapReserve
		view.setBigUint64(optOff + 96, 0x1000n, true); // SizeOfHeapCommit
		view.setUint32(optOff + 108, 16, true); // NumberOfRvaAndSizes
	} else {
		view.setUint32(optOff + 72, 0x100000, true);
		view.setUint32(optOff + 76, 0x1000, true);
		view.setUint32(optOff + 80, 0x100000, true);
		view.setUint32(optOff + 84, 0x1000, true);
		view.setUint32(optOff + 92, 16, true); // NumberOfRvaAndSizes
	}

	const dataDirOff = isPe32Plus ? optOff + 112 : optOff + 96;
	if (edataSec) {
		view.setUint32(dataDirOff + 0, edataSec[1], true); // Export Directory RVA
		view.setUint32(dataDirOff + 4, edataSec[2], true); // Export Directory Size
	}

	// Section Headers (40 bytes each)
	const secTableOff = optOff + optSize;
	for (let i = 0; i < sections.length; i++) {
		const [secName, vAddr, vSize, rawAddr, rawSize, secChar] = sections[i];
		const off = secTableOff + i * 40;
		for (let c = 0; c < Math.min(8, secName.length); c++) {
			buf[off + c] = secName.charCodeAt(c) & 0x7f;
		}
		view.setUint32(off + 8, vSize, true);
		view.setUint32(off + 12, vAddr, true);
		view.setUint32(off + 16, rawSize, true);
		view.setUint32(off + 20, rawAddr, true);
		view.setUint32(off + 36, secChar >>> 0, true);
	}

	return {
		imageBase,
		sizeOfImage,
		entryPointRva,
		characteristics,
		dllCharacteristics: DLL_CHAR_DEFAULT,
		headersB64: Buffer.from(buf).toString('base64'),
		sections,
		textRva: textSec[1],
	};
}

// Supplementary C/CRT and modern API exports (cdecl / newer DLLs) so every core DLL has rich exports.
const EXTRA_DLL_EXPORTS = {
	'kernelbase.dll': [
		'CreateFileW', 'CreateFileA', 'ReadFile', 'WriteFile', 'CloseHandle', 'DeleteFileW', 'DeleteFileA',
		'MoveFileExW', 'CopyFileExW', 'CreateDirectoryW', 'RemoveDirectoryW', 'FindFirstFileW', 'FindFirstFileExW',
		'FindNextFileW', 'FindClose', 'GetFileAttributesW', 'GetFileAttributesExW', 'GetFileSize', 'GetFileSizeEx',
		'SetFilePointer', 'SetFilePointerEx', 'SetEndOfFile', 'FlushFileBuffers', 'GetFullPathNameW',
		'GetModuleHandleW', 'GetModuleHandleA', 'GetModuleHandleExW', 'GetModuleFileNameW', 'GetModuleFileNameA',
		'LoadLibraryExW', 'LoadLibraryExA', 'FreeLibrary', 'GetProcAddress', 'GetProcAddressForCaller',
		'VirtualAlloc', 'VirtualAllocEx', 'VirtualFree', 'VirtualFreeEx', 'VirtualProtect', 'VirtualProtectEx',
		'VirtualQuery', 'VirtualQueryEx', 'HeapAlloc', 'HeapFree', 'HeapReAlloc', 'HeapCreate', 'HeapDestroy',
		'CreateProcessW', 'CreateProcessA', 'CreateProcessInternalW', 'OpenProcess', 'TerminateProcess',
		'ExitProcess', 'GetExitCodeProcess', 'GetCurrentProcess', 'GetCurrentProcessId', 'GetCurrentThread',
		'GetCurrentThreadId', 'CreateThread', 'CreateRemoteThreadEx', 'SuspendThread', 'ResumeThread',
		'WaitForSingleObject', 'WaitForSingleObjectEx', 'WaitForMultipleObjects', 'WaitForMultipleObjectsEx',
		'Sleep', 'SleepEx', 'CreateEventW', 'CreateEventExW', 'SetEvent', 'ResetEvent', 'CreateMutexW',
		'CreateMutexExW', 'ReleaseMutex', 'CreateSemaphoreExW', 'ReleaseSemaphore', 'InitializeCriticalSectionEx',
		'EnterCriticalSection', 'LeaveCriticalSection', 'DeleteCriticalSection', 'TlsAlloc', 'TlsFree',
		'TlsGetValue', 'TlsSetValue', 'FlsAlloc', 'FlsFree', 'FlsGetValue', 'FlsSetValue', 'GetLastError',
		'SetLastError', 'FormatMessageW', 'FormatMessageA', 'MultiByteToWideChar', 'WideCharToMultiByte',
		'GetEnvironmentVariableW', 'SetEnvironmentVariableW', 'ExpandEnvironmentStringsW', 'GetCommandLineW',
		'GetCommandLineA', 'GetSystemInfo', 'GetNativeSystemInfo', 'GetSystemTime', 'GetSystemTimeAsFileTime',
		'GetSystemTimePreciseAsFileTime', 'GetLocalTime', 'GetTickCount', 'GetTickCount64',
		'QueryPerformanceCounter', 'QueryPerformanceFrequency', 'GetVersionExW', 'RegOpenKeyExW',
		'RegCreateKeyExW', 'RegQueryValueExW', 'RegSetValueExW', 'RegDeleteKeyExW', 'RegDeleteValueW',
		'RegEnumKeyExW', 'RegEnumValueW', 'RegCloseKey', 'OutputDebugStringW', 'OutputDebugStringA',
		'IsDebuggerPresent', 'RaiseException', 'UnhandledExceptionFilter', 'SetUnhandledExceptionFilter',
		'GetStdHandle', 'SetStdHandle', 'ReadConsoleW', 'WriteConsoleW', 'GetConsoleMode', 'SetConsoleMode',
	],
	'ntdll.dll': [
		'NtCreateFile', 'NtOpenFile', 'NtReadFile', 'NtWriteFile', 'NtClose', 'NtQueryInformationFile',
		'NtSetInformationFile', 'NtQueryDirectoryFile', 'NtCreateSection', 'NtMapViewOfSection',
		'NtUnmapViewOfSection', 'NtAllocateVirtualMemory', 'NtFreeVirtualMemory', 'NtProtectVirtualMemory',
		'NtQueryVirtualMemory', 'NtCreateProcess', 'NtCreateProcessEx', 'NtTerminateProcess',
		'NtOpenProcess', 'NtQueryInformationProcess', 'NtSetInformationProcess', 'NtCreateThread',
		'NtCreateThreadEx', 'NtTerminateThread', 'NtSuspendThread', 'NtResumeThread', 'NtDelayExecution',
		'NtYieldExecution', 'NtWaitForSingleObject', 'NtWaitForMultipleObjects', 'NtCreateEvent',
		'NtSetEvent', 'NtResetEvent', 'NtCreateMutant', 'NtReleaseMutant', 'NtCreateSemaphore',
		'NtReleaseSemaphore', 'NtOpenKey', 'NtCreateKey', 'NtQueryValueKey', 'NtSetValueKey',
		'NtDeleteKey', 'NtDeleteValueKey', 'NtEnumerateKey', 'NtEnumerateValueKey', 'NtQuerySystemInformation',
		'NtQueryPerformanceCounter', 'NtQuerySystemTime', 'NtRaiseException', 'NtContinue',
		'RtlInitUnicodeString', 'RtlInitAnsiString', 'RtlUnicodeStringToAnsiString', 'RtlAnsiStringToUnicodeString',
		'RtlFreeUnicodeString', 'RtlFreeAnsiString', 'RtlAllocateHeap', 'RtlFreeHeap', 'RtlReAllocateHeap',
		'RtlSizeHeap', 'RtlCreateHeap', 'RtlDestroyHeap', 'RtlEnterCriticalSection', 'RtlLeaveCriticalSection',
		'RtlInitializeCriticalSection', 'RtlInitializeCriticalSectionAndSpinCount', 'RtlDeleteCriticalSection',
		'RtlTryEnterCriticalSection', 'RtlAcquireSRWLockExclusive', 'RtlReleaseSRWLockExclusive',
		'RtlAcquireSRWLockShared', 'RtlReleaseSRWLockShared', 'RtlNtStatusToDosError', 'RtlGetVersion',
		'RtlGetLastWin32Error', 'RtlSetLastWin32Error', 'RtlMoveMemory', 'RtlCopyMemory', 'RtlZeroMemory',
		'RtlFillMemory', 'RtlCompareMemory', 'RtlCaptureContext', 'RtlUnwind', 'LdrLoadDll', 'LdrUnloadDll',
		'LdrGetDllHandle', 'LdrGetProcedureAddress', 'KiUserExceptionDispatcher', 'KiUserApcDispatcher',
	],
	'msvcrt.dll': [
		'malloc', 'calloc', 'realloc', 'free', 'memcpy', 'memmove', 'memset', 'memcmp', 'memchr',
		'strlen', 'strcpy', 'strncpy', 'strcat', 'strncat', 'strcmp', 'strncmp', 'strchr', 'strrchr',
		'strstr', 'strtok', 'strdup', '_strdup', '_stricmp', '_strnicmp', 'wcslen', 'wcscpy', 'wcsncpy',
		'wcscat', 'wcscmp', 'wcsncmp', 'wcschr', 'wcsrchr', 'wcsstr', '_wcsicmp', '_wcsnicmp',
		'printf', 'fprintf', 'sprintf', 'snprintf', '_snprintf', 'vprintf', 'vfprintf', 'vsprintf',
		'vsnprintf', '_vsnprintf', 'wprintf', 'fwprintf', 'swprintf', '_snwprintf', 'vswprintf',
		'scanf', 'fscanf', 'sscanf', 'puts', 'fputs', 'putchar', 'fputc', 'getchar', 'fgetc', 'fgets',
		'fopen', 'fclose', 'fread', 'fwrite', 'fseek', 'ftell', 'rewind', 'fflush', 'feof', 'ferror',
		'remove', 'rename', 'tmpfile', 'setvbuf', 'exit', '_exit', 'abort', 'atexit', 'getenv', 'system',
		'atoi', 'atol', 'atof', 'strtol', 'strtoul', 'strtod', 'qsort', 'bsearch', 'rand', 'srand',
		'abs', 'labs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sqrt', 'pow', 'exp',
		'log', 'log10', 'ceil', 'floor', 'fabs', 'fmod', 'ldexp', 'frexp', 'time', 'clock', 'difftime',
		'mktime', 'localtime', 'gmtime', 'strftime', 'setlocale', 'errno', '_errno', '__p__environ',
		'__getmainargs', '__wgetmainargs', '_initterm', '_amsg_exit', '__set_app_type', '_controlfp',
		'__CxxFrameHandler', '_CxxThrowException', '??2@YAPAXI@Z', '??3@YAXPAX@Z', '_beginthreadex',
		'_endthreadex', '_open', '_close', '_read', '_write', '_lseek', '_stat', '_fstat', '_access',
		'_mkdir', '_rmdir', '_unlink', '_getcwd', '_chdir', '_fileno', '_isatty', '_setmode',
	],
	'ucrtbase.dll': [
		'malloc', 'calloc', 'realloc', 'free', 'memcpy', 'memmove', 'memset', 'memcmp', 'strlen',
		'strcpy', 'strncpy', 'strcat', 'strcmp', 'strncmp', 'strchr', 'strrchr', 'strstr', '_stricmp',
		'wcslen', 'wcscpy', 'wcscmp', '_wcsicmp', 'printf', 'fprintf', 'sprintf', 'snprintf',
		'__stdio_common_vfprintf', '__stdio_common_vsprintf', '__stdio_common_vswprintf',
		'__stdio_common_vsscanf', '__acrt_iob_func', 'fopen', 'fclose', 'fread', 'fwrite', 'fseek',
		'ftell', 'fflush', 'exit', '_exit', 'abort', 'atexit', '_crt_atexit', 'getenv', 'qsort',
		'bsearch', 'strtol', 'strtoul', 'strtod', 'sin', 'cos', 'tan', 'sqrt', 'pow', 'floor', 'ceil',
		'fabs', 'time', '_time64', 'localtime', '_localtime64_s', 'setlocale', '_errno', '_initterm',
		'_initterm_e', '_configure_narrow_argv', '_configure_wide_argv', '_initialize_narrow_environment',
		'_initialize_wide_environment', '_get_initial_narrow_environment', '_get_initial_wide_environment',
		'_set_app_type', '_register_onexit_function', '_execute_onexit_table', '_initialize_onexit_table',
		'_beginthreadex', '_endthreadex', '_seh_filter_exe', '_seh_filter_dll',
	],
	'd3d11.dll': [
		'D3D11CreateDevice', 'D3D11CreateDeviceAndSwapChain', 'CreateDirect3D11DeviceFromDXGIDevice',
		'CreateDirect3D11SurfaceFromDXGISurface', 'D3D11CoreCreateDevice', 'D3D11CoreCreateLayeredDevice',
		'D3D11CoreGetLayeredDeviceSize', 'D3D11CoreRegisterLayers', 'D3D11On12CreateDevice',
	],
	'd3d9.dll': [
		'Direct3DCreate9', 'Direct3DCreate9Ex', 'Direct3DShaderValidatorCreate9', 'D3DPERF_BeginEvent',
		'D3DPERF_EndEvent', 'D3DPERF_GetStatus', 'D3DPERF_QueryRepeatFrame', 'D3DPERF_SetMarker',
		'D3DPERF_SetOptions', 'D3DPERF_SetRegion', 'DebugSetLevel', 'DebugSetMute',
	],
	'dwmapi.dll': [
		'DwmIsCompositionEnabled', 'DwmEnableComposition', 'DwmExtendFrameIntoClientArea',
		'DwmGetWindowAttribute', 'DwmSetWindowAttribute', 'DwmFlush', 'DwmGetCompositionTimingInfo',
		'DwmGetColorizationColor', 'DwmEnableBlurBehindWindow', 'DwmRegisterThumbnail',
		'DwmUnregisterThumbnail', 'DwmUpdateThumbnailProperties', 'DwmQueryThumbnailSourceSize',
		'DwmDefWindowProc', 'DwmInvalidateIconicBitmaps', 'DwmSetIconicThumbnail',
		'DwmSetIconicLivePreviewBitmap',
	],
	'uxtheme.dll': [
		'OpenThemeData', 'OpenThemeDataEx', 'CloseThemeData', 'DrawThemeBackground', 'DrawThemeBackgroundEx',
		'DrawThemeText', 'DrawThemeTextEx', 'DrawThemeEdge', 'DrawThemeIcon', 'DrawThemeParentBackground',
		'GetThemeBackgroundContentRect', 'GetThemeBackgroundExtent', 'GetThemePartSize', 'GetThemeTextExtent',
		'GetThemeColor', 'GetThemeMetric', 'GetThemeInt', 'GetThemeBool', 'GetThemeFont', 'GetThemeSysColor',
		'GetThemeSysColorBrush', 'GetThemeSysFont', 'GetThemeSysSize', 'IsThemeActive', 'IsAppThemed',
		'IsThemePartDefined', 'IsThemeBackgroundPartiallyTransparent', 'SetWindowTheme', 'EnableThemeDialogTexture',
		'GetCurrentThemeName', 'BufferedPaintInit', 'BufferedPaintUnInit', 'BeginBufferedPaint', 'EndBufferedPaint',
	],
};

// Core 38 Windows system DLLs & EXEs that MUST always exist in the stub pack.
const CORE_SYSTEM_BINARIES = [
	// 20 Core DLLs
	{ name: 'ntdll.dll', path: 'WINDOWS/system32/ntdll.dll', fileSize: 714752, isDll: true, subsystem: SUBSYSTEM_NATIVE, desc: 'NT Layer DLL', imports: {} },
	{ name: 'kernel32.dll', path: 'WINDOWS/system32/kernel32.dll', fileSize: 989696, isDll: true, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Windows NT BASE API Client DLL', imports: { 'ntdll.dll': ['NtCreateFile', 'NtReadFile', 'NtWriteFile', 'NtClose', 'RtlAllocateHeap', 'RtlFreeHeap', 'LdrLoadDll', 'LdrGetProcedureAddress'] } },
	{ name: 'kernelbase.dll', path: 'WINDOWS/system32/kernelbase.dll', fileSize: 1966080, isDll: true, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Windows NT BASE API Client DLL', imports: { 'ntdll.dll': ['NtCreateFile', 'NtAllocateVirtualMemory', 'NtClose', 'RtlNtStatusToDosError'] } },
	{ name: 'user32.dll', path: 'WINDOWS/system32/user32.dll', fileSize: 578560, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows USER API Client DLL', imports: { 'ntdll.dll': ['RtlAllocateHeap', 'RtlFreeHeap'], 'kernel32.dll': ['GetModuleHandleW', 'GetProcAddress', 'LoadLibraryW'], 'gdi32.dll': ['CreateCompatibleDC', 'SelectObject', 'DeleteDC', 'BitBlt'] } },
	{ name: 'gdi32.dll', path: 'WINDOWS/system32/gdi32.dll', fileSize: 286720, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'GDI Client DLL', imports: { 'ntdll.dll': ['RtlAllocateHeap', 'RtlFreeHeap'], 'kernel32.dll': ['GetCurrentProcessId', 'GetLastError', 'SetLastError'] } },
	{ name: 'advapi32.dll', path: 'WINDOWS/system32/advapi32.dll', fileSize: 617472, isDll: true, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Advanced Windows 32 Base API', imports: { 'ntdll.dll': ['NtOpenKey', 'NtQueryValueKey', 'NtSetValueKey', 'NtClose'], 'kernel32.dll': ['GetLastError', 'SetLastError', 'LocalAlloc', 'LocalFree'] } },
	{ name: 'shell32.dll', path: 'WINDOWS/system32/shell32.dll', fileSize: 8462336, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Shell Common Dll', imports: { 'kernel32.dll': ['CreateProcessW', 'GetModuleFileNameW', 'LoadLibraryW'], 'user32.dll': ['CreateWindowExW', 'SendMessageW', 'LoadIconW'], 'gdi32.dll': ['CreateDIBSection', 'DeleteObject'], 'advapi32.dll': ['RegOpenKeyExW', 'RegQueryValueExW'], 'shlwapi.dll': ['PathCombineW', 'PathFileExistsW'] } },
	{ name: 'ole32.dll', path: 'WINDOWS/system32/ole32.dll', fileSize: 1287168, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Microsoft OLE for Windows', imports: { 'kernel32.dll': ['HeapAlloc', 'HeapFree', 'GetCurrentThreadId'], 'user32.dll': ['CreateWindowExW', 'DispatchMessageW'], 'advapi32.dll': ['RegOpenKeyExW', 'RegQueryValueExW'] } },
	{ name: 'oleaut32.dll', path: 'WINDOWS/system32/oleaut32.dll', fileSize: 551936, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Microsoft OLE Automation', imports: { 'kernel32.dll': ['MultiByteToWideChar', 'WideCharToMultiByte'], 'ole32.dll': ['CoTaskMemAlloc', 'CoTaskMemFree'] } },
	{ name: 'comctl32.dll', path: 'WINDOWS/system32/comctl32.dll', fileSize: 617472, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'User Experience Controls Library', imports: { 'kernel32.dll': ['LocalAlloc', 'LocalFree'], 'user32.dll': ['RegisterClassExW', 'CreateWindowExW', 'DefWindowProcW', 'SendMessageW'], 'gdi32.dll': ['CreateFontIndirectW', 'BitBlt', 'SelectObject'] } },
	{ name: 'comdlg32.dll', path: 'WINDOWS/system32/comdlg32.dll', fileSize: 276992, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Common Dialogs DLL', imports: { 'kernel32.dll': ['GetCurrentDirectoryW', 'FindFirstFileW'], 'user32.dll': ['DialogBoxParamW', 'EndDialog', 'SendMessageW'], 'shell32.dll': ['SHGetPathFromIDListW'], 'comctl32.dll': ['InitCommonControlsEx'] } },
	{ name: 'msvcrt.dll', path: 'WINDOWS/system32/msvcrt.dll', fileSize: 343040, isDll: true, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Windows NT CRT DLL', imports: { 'kernel32.dll': ['HeapAlloc', 'HeapFree', 'CreateFileW', 'ReadFile', 'WriteFile', 'CloseHandle', 'ExitProcess'] } },
	{ name: 'ucrtbase.dll', path: 'WINDOWS/system32/ucrtbase.dll', fileSize: 1183744, isDll: true, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Microsoft C Runtime Library', imports: { 'kernel32.dll': ['HeapAlloc', 'HeapFree', 'CreateFileW', 'ReadFile', 'WriteFile', 'ExitProcess'] } },
	{ name: 'ws2_32.dll', path: 'WINDOWS/system32/ws2_32.dll', fileSize: 82432, isDll: true, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Windows Socket 2.0 32-Bit DLL', imports: { 'ntdll.dll': ['NtDeviceIoControlFile', 'NtClose'], 'kernel32.dll': ['GetLastError', 'SetLastError', 'CreateEventW'] } },
	{ name: 'winmm.dll', path: 'WINDOWS/system32/winmm.dll', fileSize: 176128, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'MCI API DLL', imports: { 'kernel32.dll': ['CreateThread', 'GetTickCount', 'Sleep'], 'user32.dll': ['PostMessageW', 'DefWindowProcW'] } },
	{ name: 'opengl32.dll', path: 'WINDOWS/system32/opengl32.dll', fileSize: 713728, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'OpenGL Client DLL', imports: { 'kernel32.dll': ['LoadLibraryW', 'GetProcAddress'], 'gdi32.dll': ['ChoosePixelFormat', 'SetPixelFormat', 'SwapBuffers'], 'user32.dll': ['GetDC', 'ReleaseDC'] } },
	{ name: 'd3d9.dll', path: 'WINDOWS/system32/d3d9.dll', fileSize: 1689088, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Microsoft Direct3D 9 Runtime', imports: { 'kernel32.dll': ['LoadLibraryW', 'GetProcAddress'], 'user32.dll': ['GetClientRect', 'GetDC'], 'gdi32.dll': ['CreateCompatibleDC', 'BitBlt'] } },
	{ name: 'd3d11.dll', path: 'WINDOWS/system32/d3d11.dll', fileSize: 2150400, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Direct3D 11 Runtime', imports: { 'kernel32.dll': ['LoadLibraryExW', 'GetProcAddress'], 'msvcrt.dll': ['malloc', 'free'] } },
	{ name: 'dwmapi.dll', path: 'WINDOWS/system32/dwmapi.dll', fileSize: 147456, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Microsoft Desktop Window Manager API', imports: { 'kernel32.dll': ['GetCurrentProcessId'], 'user32.dll': ['GetWindowRect', 'IsWindow'] } },
	{ name: 'uxtheme.dll', path: 'WINDOWS/system32/uxtheme.dll', fileSize: 218624, isDll: true, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Microsoft UxTheme Library', imports: { 'kernel32.dll': ['HeapAlloc', 'HeapFree'], 'user32.dll': ['GetDC', 'ReleaseDC', 'GetWindowRect'], 'gdi32.dll': ['BitBlt', 'CreateCompatibleBitmap'] } },

	// 18 Core EXEs
	{ name: 'smss.exe', path: 'WINDOWS/system32/smss.exe', fileSize: 50688, isDll: false, subsystem: SUBSYSTEM_NATIVE, desc: 'Windows NT Session Manager', imports: { 'ntdll.dll': ['NtCreateProcess', 'NtOpenKey', 'NtQueryValueKey', 'NtDelayExecution'] } },
	{ name: 'csrss.exe', path: 'WINDOWS/system32/csrss.exe', fileSize: 6144, isDll: false, subsystem: SUBSYSTEM_NATIVE, desc: 'Client Server Runtime Process', imports: { 'ntdll.dll': ['NtCreateEvent', 'NtWaitForSingleObject', 'NtTerminateProcess'] } },
	{ name: 'wininit.exe', path: 'WINDOWS/system32/wininit.exe', fileSize: 96256, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Start-Up Application', imports: { 'ntdll.dll': ['NtQuerySystemInformation'], 'kernel32.dll': ['CreateProcessW', 'WaitForSingleObject'], 'advapi32.dll': ['OpenProcessToken'] } },
	{ name: 'services.exe', path: 'WINDOWS/system32/services.exe', fileSize: 108544, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Services and Controller app', imports: { 'kernel32.dll': ['CreateProcessW', 'CreateEventW', 'WaitForMultipleObjects'], 'advapi32.dll': ['RegOpenKeyExW', 'RegEnumKeyExW'] } },
	{ name: 'lsass.exe', path: 'WINDOWS/system32/lsass.exe', fileSize: 13312, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'LSA Shell (Export Version)', imports: { 'ntdll.dll': ['NtQuerySystemInformation'], 'kernel32.dll': ['LoadLibraryW', 'GetProcAddress'], 'advapi32.dll': ['RegOpenKeyExW'] } },
	{ name: 'svchost.exe', path: 'WINDOWS/system32/svchost.exe', fileSize: 14336, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Generic Host Process for Win32 Services', imports: { 'kernel32.dll': ['LoadLibraryExW', 'GetProcAddress', 'GetCommandLineW'], 'advapi32.dll': ['StartServiceCtrlDispatcherW', 'RegOpenKeyExW'] } },
	{ name: 'winlogon.exe', path: 'WINDOWS/system32/winlogon.exe', fileSize: 507904, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows NT Logon Application', imports: { 'kernel32.dll': ['CreateProcessW', 'LoadLibraryW'], 'user32.dll': ['CreateDesktopW', 'SwitchDesktop', 'DialogBoxParamW'], 'advapi32.dll': ['LogonUserW', 'RegOpenKeyExW'] } },
	{ name: 'userinit.exe', path: 'WINDOWS/system32/userinit.exe', fileSize: 26112, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Userinit Logon Application', imports: { 'kernel32.dll': ['CreateProcessW', 'ExpandEnvironmentStringsW'], 'advapi32.dll': ['RegOpenKeyExW', 'RegQueryValueExW'], 'user32.dll': ['SystemParametersInfoW'] } },
	{ name: 'explorer.exe', path: 'WINDOWS/explorer.exe', fileSize: 1033728, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Explorer', imports: { 'kernel32.dll': ['GetModuleHandleW', 'CreateProcessW'], 'user32.dll': ['CreateWindowExW', 'GetMessageW', 'DispatchMessageW', 'ShowWindow'], 'gdi32.dll': ['BitBlt', 'CreateCompatibleDC'], 'shell32.dll': ['ShellExecuteExW', 'SHGetFolderPathW'], 'comctl32.dll': ['InitCommonControlsEx'], 'ole32.dll': ['CoInitializeEx'] } },
	{ name: 'taskmgr.exe', path: 'WINDOWS/system32/taskmgr.exe', fileSize: 135680, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Task Manager', imports: { 'kernel32.dll': ['OpenProcess', 'TerminateProcess', 'GlobalMemoryStatusEx'], 'user32.dll': ['DialogBoxParamW', 'SetTimer', 'SendMessageW'], 'gdi32.dll': ['CreatePen', 'LineTo', 'MoveToEx'], 'comctl32.dll': ['InitCommonControlsEx'], 'ntdll.dll': ['NtQuerySystemInformation'] } },
	{ name: 'notepad.exe', path: 'WINDOWS/system32/notepad.exe', fileSize: 69120, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Notepad', imports: { 'kernel32.dll': ['CreateFileW', 'ReadFile', 'WriteFile', 'CloseHandle', 'GetCommandLineW'], 'user32.dll': ['RegisterClassExW', 'CreateWindowExW', 'GetMessageW', 'DispatchMessageW', 'TranslateMessage', 'DefWindowProcW', 'SendMessageW'], 'gdi32.dll': ['CreateFontIndirectW', 'DeleteObject'], 'comdlg32.dll': ['GetOpenFileNameW', 'GetSaveFileNameW', 'ChooseFontW'], 'advapi32.dll': ['RegOpenKeyExW', 'RegQueryValueExW'] } },
	{ name: 'calc.exe', path: 'WINDOWS/system32/calc.exe', fileSize: 114688, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Calculator', imports: { 'kernel32.dll': ['GetModuleHandleW', 'ExitProcess'], 'user32.dll': ['RegisterClassW', 'CreateDialogParamW', 'GetMessageW', 'DispatchMessageW', 'SetDlgItemTextW'], 'gdi32.dll': ['GetStockObject'], 'shell32.dll': ['ShellAboutW'] } },
	{ name: 'cmd.exe', path: 'WINDOWS/system32/cmd.exe', fileSize: 389120, isDll: false, subsystem: SUBSYSTEM_WINDOWS_CUI, desc: 'Windows Command Processor', imports: { 'kernel32.dll': ['GetStdHandle', 'ReadConsoleW', 'WriteConsoleW', 'CreateProcessW', 'FindFirstFileW', 'FindNextFileW', 'GetCurrentDirectoryW', 'SetCurrentDirectoryW', 'GetEnvironmentVariableW', 'ExitProcess'], 'msvcrt.dll': ['malloc', 'free', 'wcscmp', 'wcslen'] } },
	{ name: 'control.exe', path: 'WINDOWS/system32/control.exe', fileSize: 82944, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Control Panel', imports: { 'kernel32.dll': ['GetCommandLineW', 'LoadLibraryW', 'GetProcAddress'], 'shell32.dll': ['ShellExecuteW'], 'user32.dll': ['MessageBoxW'] } },
	{ name: 'regedit.exe', path: 'WINDOWS/regedit.exe', fileSize: 146432, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Registry Editor', imports: { 'kernel32.dll': ['GetModuleHandleW', 'LocalAlloc', 'LocalFree'], 'user32.dll': ['RegisterClassExW', 'CreateWindowExW', 'GetMessageW', 'DispatchMessageW'], 'advapi32.dll': ['RegOpenKeyExW', 'RegEnumKeyExW', 'RegEnumValueW', 'RegQueryValueExW', 'RegSetValueExW'], 'comctl32.dll': ['InitCommonControlsEx'], 'comdlg32.dll': ['GetOpenFileNameW', 'GetSaveFileNameW'] } },
	{ name: 'rundll32.exe', path: 'WINDOWS/system32/rundll32.exe', fileSize: 33280, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Run a DLL as an App', imports: { 'kernel32.dll': ['GetCommandLineW', 'LoadLibraryW', 'GetProcAddress', 'FreeLibrary', 'ExitProcess'], 'user32.dll': ['CreateWindowExW', 'DestroyWindow'] } },
	{ name: 'msiexec.exe', path: 'WINDOWS/system32/msiexec.exe', fileSize: 78848, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Windows Installer', imports: { 'kernel32.dll': ['GetCommandLineW', 'LoadLibraryW', 'GetProcAddress', 'ExitProcess'], 'advapi32.dll': ['OpenProcessToken', 'RegOpenKeyExW'], 'user32.dll': ['MessageBoxW'] } },
	{ name: 'mmc.exe', path: 'WINDOWS/system32/mmc.exe', fileSize: 817664, isDll: false, subsystem: SUBSYSTEM_WINDOWS_GUI, desc: 'Microsoft Management Console', imports: { 'kernel32.dll': ['GetModuleHandleW', 'LoadLibraryW'], 'user32.dll': ['CreateWindowExW', 'GetMessageW', 'DispatchMessageW'], 'ole32.dll': ['CoInitializeEx', 'CoCreateInstance'], 'comctl32.dll': ['InitCommonControlsEx'] } },
];

const CORE_IMPORTS_BY_NAME = new Map(CORE_SYSTEM_BINARIES.map((b) => [b.name, b.imports]));

function defaultImportsForCatalogItem(name, isDll, subsystem) {
	const core = CORE_IMPORTS_BY_NAME.get(name);
	if (core) return core;
	if (isDll) {
		return {
			'kernel32.dll': ['GetLastError', 'SetLastError', 'HeapAlloc', 'HeapFree'],
		};
	}
	if (subsystem === SUBSYSTEM_WINDOWS_CUI) {
		return {
			'kernel32.dll': ['GetStdHandle', 'WriteFile', 'ReadFile', 'GetCommandLineW', 'ExitProcess'],
			'msvcrt.dll': ['printf', 'malloc', 'free', 'exit'],
		};
	}
	return {
		'kernel32.dll': ['GetModuleHandleW', 'GetCommandLineW', 'ExitProcess'],
		'user32.dll': ['RegisterClassExW', 'CreateWindowExW', 'GetMessageW', 'DispatchMessageW'],
		'gdi32.dll': ['GetStockObject'],
	};
}

function buildExportTuples(names, baseRva = 0x1000) {
	const unique = [...new Set(names.filter((n) => typeof n === 'string' && n.length > 0))].sort();
	return unique.map((fnName, idx) => [fnName, idx + 1, baseRva + idx * 16]);
}

function scanLocalPeFiles(dirs) {
	const found = [];
	const peExtRe = /\.(exe|dll|cpl|sys)$/i;

	const walk = (dir, depth) => {
		if (depth > 4 || !fs.existsSync(dir)) return;
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			if (ent.name.startsWith('.')) continue;
			const full = path.join(dir, ent.name);
			if (ent.isDirectory()) {
				walk(full, depth + 1);
			} else if (ent.isFile() && peExtRe.test(ent.name)) {
				found.push(full);
			}
		}
	};

	for (const d of dirs) walk(d, 0);
	return found;
}

async function main() {
	// 1. Load real Win32 DLL export catalog from src/nt/x86hle/win32ApiCatalog.ts
	const apiCatalogMod = await import(path.join(ROOT, 'src/nt/x86hle/win32ApiCatalog.ts'));
	const packedCatalog = apiCatalogMod.WIN32_STDCALL_CATALOG_PACKED || {};

	// Map lowercase dllName (with .dll) -> Set<string> of export names
	const dllExportNames = new Map();
	for (const [stem, arityMap] of Object.entries(packedCatalog)) {
		const dllKey = stem.toLowerCase().endsWith('.dll') ? stem.toLowerCase() : `${stem.toLowerCase()}.dll`;
		let set = dllExportNames.get(dllKey);
		if (!set) {
			set = new Set();
			dllExportNames.set(dllKey, set);
		}
		for (const listStr of Object.values(arityMap)) {
			for (const fn of String(listStr).split(/\s+/)) {
				if (fn) set.add(fn);
			}
		}
	}
	for (const [dllKey, extraList] of Object.entries(EXTRA_DLL_EXPORTS)) {
		let set = dllExportNames.get(dllKey);
		if (!set) {
			set = new Set();
			dllExportNames.set(dllKey, set);
		}
		for (const fn of extraList) set.add(fn);
	}

	// 2. Load app-previews.json.br to attach previewId to known apps
	const previewByExeName = new Map();
	if (fs.existsSync(APP_PREVIEWS_PATH)) {
		const raw = zlib.brotliDecompressSync(fs.readFileSync(APP_PREVIEWS_PATH));
		const previewsDoc = JSON.parse(raw.toString('utf8'));
		for (const [appId, info] of Object.entries(previewsDoc.entries || {})) {
			const exeName = `${appId.toLowerCase()}.exe`;
			previewByExeName.set(exeName, info.appId || appId);
		}
	}

	const stubs = [];
	const seenOsPath = new Set();
	const seenNames = new Set();
	// Track which DLLs already had their full export list attached (so we don't duplicate
	// 1,200 exports x 14 Windows editions, keeping the pack tiny while O(1) lookup still
	// resolves every DLL export).
	const dllExportsAttached = new Set();

	const addStub = (entry) => {
		const osPathKey = `${entry.osId.toLowerCase()}:${entry.path.replace(/\\/g, '/').toLowerCase()}`;
		if (seenOsPath.has(osPathKey)) return false;
		seenOsPath.add(osPathKey);
		seenNames.add(entry.name.toLowerCase());
		stubs.push(entry);
		return true;
	};

	// 3. Scan real local PE binaries on disk
	const localPePaths = scanLocalPeFiles([
		path.join(ROOT, 'public/win32-games'),
		path.join(ROOT, 'public/vibedos-apps'),
		path.join(ROOT, 'appfiles'),
	]);
	let localRealCount = 0;
	for (const absPath of localPePaths) {
		try {
			const bytes = new Uint8Array(fs.readFileSync(absPath));
			const relPath = path.relative(ROOT, absPath).replace(/\\/g, '/');
			const baseName = path.basename(absPath).toLowerCase();
			const parsed = parseRealPeFile(bytes, baseName, 'local', relPath);
			if (parsed) {
				if (previewByExeName.has(baseName)) parsed.previewId = previewByExeName.get(baseName);
				addStub(parsed);
				localRealCount++;
			}
		} catch {
			// Skip unreadable or non-PE files
		}
	}

	// 4. Scan public/catalogs/index.json.br for all real cataloged x86/x64 Windows PEs
	let catalogPeCount = 0;
	if (fs.existsSync(CATALOG_INDEX_PATH)) {
		const raw = zlib.brotliDecompressSync(fs.readFileSync(CATALOG_INDEX_PATH));
		const idx = JSON.parse(raw.toString('utf8'));

		// Sort editions by priority descending so the primary/modern edition gets the
		// canonical export list for each DLL.
		const editionEntries = Object.entries(idx.editions || {}).sort(
			(a, b) => (OS_PRIORITY[b[0]] ?? 20) - (OS_PRIORITY[a[0]] ?? 20),
		);

		for (const [osId, ed] of editionEntries) {
			const collected = [];
			for (const pkg of Object.values(ed.packages || {})) {
				if (Array.isArray(pkg.files)) {
					for (const f of pkg.files) collected.push(f);
				}
			}
			for (const app of Object.values(ed.coreApps || {})) {
				collected.push(app);
			}

			for (const item of collected) {
				if (!item || !item.name || !item.path) continue;
				if (item.arch !== 'x86' && item.arch !== 'x64') continue;
				const lowerName = item.name.toLowerCase();
				if (!/\.(exe|dll|cpl|sys)$/i.test(lowerName)) continue;

				const machine = item.arch === 'x64' ? PE_MACHINE_X64 : PE_MACHINE_X86;
				const isDll = lowerName.endsWith('.dll') || lowerName.endsWith('.cpl');
				const subsystem =
					item.subsystem === 'windows_cui'
						? SUBSYSTEM_WINDOWS_CUI
						: item.subsystem === 'native'
							? SUBSYSTEM_NATIVE
							: isDll
								? SUBSYSTEM_WINDOWS_CUI
								: SUBSYSTEM_WINDOWS_GUI;

				// Attach full export list once per DLL (on its highest-priority edition)
				let exports = [];
				if (isDll && dllExportNames.has(lowerName) && !dllExportsAttached.has(lowerName)) {
					exports = buildExportTuples([...dllExportNames.get(lowerName)]);
					dllExportsAttached.add(lowerName);
				}

				const synth = synthesizePeHeadersAndSections({
					name: lowerName,
					fileSize: item.size || 65536,
					machine,
					isDll,
					subsystem,
					timeDateStamp: item.mtime || 0x4802a112,
					exportCount: exports.length,
				});

				const versionInfo = {};
				if (item.fileVersion) versionInfo.fileVersion = item.fileVersion;
				if (item.productVersion) versionInfo.productVersion = item.productVersion;
				if (item.fileDescription) versionInfo.fileDescription = item.fileDescription;
				versionInfo.companyName = 'Microsoft Corporation';
				versionInfo.productName = ed.osName || 'Microsoft Windows Operating System';
				versionInfo.originalFilename = item.name;

				const previewId = previewByExeName.get(lowerName);
				const added = addStub({
					name: lowerName,
					osId,
					path: item.path,
					fileSize: item.size || 65536,
					machine,
					imageBase: synth.imageBase,
					sizeOfImage: synth.sizeOfImage,
					entryPointRva: synth.entryPointRva,
					subsystem,
					characteristics: synth.characteristics,
					dllCharacteristics: synth.dllCharacteristics,
					timeDateStamp: item.mtime || 0x4802a112,
					headersB64: synth.headersB64,
					exports,
					imports: defaultImportsForCatalogItem(lowerName, isDll, subsystem),
					versionInfo,
					...(previewId ? { previewId } : {}),
					sections: synth.sections,
				});
				if (added) catalogPeCount++;
			}
		}
	}

	// 5. Guarantee all 38 core Windows system DLLs & EXEs are present with exports & headers
	let synthesizedCoreCount = 0;
	for (const core of CORE_SYSTEM_BINARIES) {
		const lowerName = core.name.toLowerCase();
		const alreadyPresent = seenNames.has(lowerName);
		const needsExports = core.isDll && !dllExportsAttached.has(lowerName);
		if (alreadyPresent && !needsExports) continue;

		let exports = [];
		if (core.isDll && !dllExportsAttached.has(lowerName)) {
			const names = dllExportNames.get(lowerName);
			if (names && names.size > 0) {
				exports = buildExportTuples([...names]);
			}
			dllExportsAttached.add(lowerName);
		}

		const synth = synthesizePeHeadersAndSections({
			name: lowerName,
			fileSize: core.fileSize,
			machine: PE_MACHINE_X86,
			isDll: core.isDll,
			subsystem: core.subsystem,
			timeDateStamp: 0x4802a112,
			exportCount: exports.length,
		});

		const previewId = previewByExeName.get(lowerName);
		addStub({
			name: lowerName,
			osId: 'synthetic',
			path: core.path,
			fileSize: core.fileSize,
			machine: PE_MACHINE_X86,
			imageBase: synth.imageBase,
			sizeOfImage: synth.sizeOfImage,
			entryPointRva: synth.entryPointRva,
			subsystem: core.subsystem,
			characteristics: synth.characteristics,
			dllCharacteristics: synth.dllCharacteristics,
			timeDateStamp: 0x4802a112,
			headersB64: synth.headersB64,
			exports,
			imports: core.imports,
			versionInfo: {
				fileVersion: '5.1.2600.5512',
				productVersion: '5.1.2600.5512',
				fileDescription: core.desc,
				companyName: 'Microsoft Corporation',
				productName: 'Microsoft Windows Operating System',
				originalFilename: core.name,
			},
			...(previewId ? { previewId } : {}),
			sections: synth.sections,
		});
		synthesizedCoreCount++;
	}

	const doc = {
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		stubCount: stubs.length,
		stubs,
	};

	const jsonBuf = Buffer.from(JSON.stringify(doc), 'utf8');
	const brBuf = zlib.brotliCompressSync(jsonBuf, {
		params: {
			[zlib.constants.BROTLI_PARAM_QUALITY]: 11,
			[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
		},
	});

	fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
	fs.writeFileSync(OUTPUT_PATH, brBuf);

	const totalExports = stubs.reduce((acc, s) => acc + s.exports.length, 0);
	const ratio = (jsonBuf.length / brBuf.length).toFixed(2);
	const avgCompressed = (brBuf.length / Math.max(1, stubs.length)).toFixed(1);

	console.log(`[build-pe-stub-pack] Output: ${path.relative(ROOT, OUTPUT_PATH)}`);
	console.log(
		`[build-pe-stub-pack] Stubs packed: ${stubs.length} (local real PEs: ${localRealCount}, catalog PEs: ${catalogPeCount}, synthesized core: ${synthesizedCoreCount})`,
	);
	console.log(`[build-pe-stub-pack] Unique module names: ${seenNames.size}, total exports: ${totalExports}`);
	console.log(
		`[build-pe-stub-pack] Raw JSON: ${(jsonBuf.length / 1024).toFixed(1)} KiB | Brotli (.json.br): ${(brBuf.length / 1024).toFixed(1)} KiB (${ratio}x compression, ${avgCompressed} B/stub)`,
	);

	if (brBuf.length > 5 * 1024 * 1024) {
		throw new Error(`pe-stubs.json.br exceeded 5 MiB budget (${brBuf.length} bytes)`);
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
