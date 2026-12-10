// Real PE32 and PE32+ executable/DLL header, section, and import directory parser.

import {
	PeMachine,
	PeSubsystem,
	type PeDataDirectory,
	type PeImageInfo,
	type PeImportDescriptor,
	type PeSection,
} from './types';

const DOS_MAGIC = 0x5a4d; // 'MZ'
const PE_SIGNATURE = 0x00004550; // 'PE\0\0'
const PE32_MAGIC = 0x010b;
const PE32_PLUS_MAGIC = 0x020b;

const IMAGE_FILE_EXECUTABLE_IMAGE = 0x0002;
const IMAGE_FILE_DLL = 0x2000;

export class PeParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PeParseError';
	}
}

export function peMachineName(machine: number): string {
	switch (machine) {
		case PeMachine.I386:
			return 'i386 (x86)';
		case PeMachine.AMD64:
			return 'AMD64 (x86_64)';
		case PeMachine.ARM64:
			return 'ARM64 (aarch64)';
		case PeMachine.ARM:
			return 'ARM';
		case PeMachine.RISCV64:
			return 'RISC-V 64';
		default:
			return `UNKNOWN (0x${machine.toString(16).padStart(4, '0')})`;
	}
}

export function peSubsystemName(subsystem: number): string {
	switch (subsystem) {
		case PeSubsystem.NATIVE:
			return 'NATIVE';
		case PeSubsystem.WINDOWS_GUI:
			return 'WINDOWS_GUI';
		case PeSubsystem.WINDOWS_CUI:
			return 'WINDOWS_CUI';
		case PeSubsystem.POSIX_CUI:
			return 'POSIX_CUI';
		case PeSubsystem.WINDOWS_CE_GUI:
			return 'WINDOWS_CE_GUI';
		case PeSubsystem.EFI_APPLICATION:
			return 'EFI_APPLICATION';
		default:
			return `UNKNOWN (${subsystem})`;
	}
}

export function rvaToFileOffset(rva: number, sections: readonly PeSection[]): number | null {
	if (rva === 0) return null;
	for (const sec of sections) {
		const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
		if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
			const delta = rva - sec.virtualAddress;
			if (delta < sec.sizeOfRawData) {
				return sec.pointerToRawData + delta;
			}
			return null;
		}
	}
	return null;
}

function readAsciiZ(bytes: Uint8Array, offset: number, maxLen = 256): string {
	if (offset < 0 || offset >= bytes.length) return '';
	let end = offset;
	const limit = Math.min(bytes.length, offset + maxLen);
	while (end < limit && bytes[end] !== 0) end++;
	let out = '';
	for (let i = offset; i < end; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

function readSectionName(bytes: Uint8Array, offset: number): string {
	let end = offset;
	const limit = Math.min(bytes.length, offset + 8);
	while (end < limit && bytes[end] !== 0) end++;
	let out = '';
	for (let i = offset; i < end; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

export function isPeBinary(bytes: Uint8Array): boolean {
	if (bytes.length < 0x40) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(0, true) !== DOS_MAGIC) return false;
	const lfanew = view.getUint32(0x3c, true);
	if (lfanew + 4 > bytes.length) return false;
	return view.getUint32(lfanew, true) === PE_SIGNATURE;
}

export function parsePeImage(bytes: Uint8Array): PeImageInfo {
	if (bytes.length < 0x40) {
		throw new PeParseError('File too small to contain a valid DOS header');
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const dosMagic = view.getUint16(0, true);
	if (dosMagic !== DOS_MAGIC) {
		throw new PeParseError(`Invalid DOS magic: expected 0x5a4d (MZ), got 0x${dosMagic.toString(16).padStart(4, '0')}`);
	}

	const eLfanew = view.getUint32(0x3c, true);
	if (eLfanew < 0x40 || eLfanew + 24 > bytes.length) {
		throw new PeParseError(`Invalid e_lfanew offset: 0x${eLfanew.toString(16)}`);
	}

	const peSig = view.getUint32(eLfanew, true);
	if (peSig !== PE_SIGNATURE) {
		throw new PeParseError(`Invalid PE signature at 0x${eLfanew.toString(16)}: got 0x${peSig.toString(16)}`);
	}

	// COFF File Header (20 bytes starting at eLfanew + 4)
	const coffOffset = eLfanew + 4;
	const machine = view.getUint16(coffOffset, true);
	const numberOfSections = view.getUint16(coffOffset + 2, true);
	const timeDateStamp = view.getUint32(coffOffset + 4, true);
	const sizeOfOptionalHeader = view.getUint16(coffOffset + 16, true);
	const characteristics = view.getUint16(coffOffset + 18, true);

	const optOffset = coffOffset + 20;
	if (sizeOfOptionalHeader < 96 || optOffset + sizeOfOptionalHeader > bytes.length) {
		throw new PeParseError(`Invalid or truncated Optional Header (size=${sizeOfOptionalHeader})`);
	}

	const optMagic = view.getUint16(optOffset, true);
	if (optMagic !== PE32_MAGIC && optMagic !== PE32_PLUS_MAGIC) {
		throw new PeParseError(`Unsupported Optional Header magic: 0x${optMagic.toString(16)}`);
	}
	const isPe32Plus = optMagic === PE32_PLUS_MAGIC;
	if (isPe32Plus && sizeOfOptionalHeader < 112) {
		throw new PeParseError(`PE32+ Optional Header too small (size=${sizeOfOptionalHeader})`);
	}

	const entryPointRva = view.getUint32(optOffset + 16, true);
	const imageBase = isPe32Plus
		? view.getBigUint64(optOffset + 24, true)
		: BigInt(view.getUint32(optOffset + 28, true));
	const sectionAlignment = view.getUint32(optOffset + 32, true);
	const fileAlignment = view.getUint32(optOffset + 36, true);
	const majorOsVersion = view.getUint16(optOffset + 40, true);
	const minorOsVersion = view.getUint16(optOffset + 42, true);
	const sizeOfImage = view.getUint32(optOffset + 56, true);
	const sizeOfHeaders = view.getUint32(optOffset + 60, true);
	const subsystem = view.getUint16(optOffset + 68, true);
	const dllCharacteristics = view.getUint16(optOffset + 70, true);

	const numRvaOffset = isPe32Plus ? optOffset + 108 : optOffset + 92;
	const dataDirOffset = isPe32Plus ? optOffset + 112 : optOffset + 96;
	const numberOfRvaAndSizes = Math.min(view.getUint32(numRvaOffset, true), 16);

	const dataDirectories: PeDataDirectory[] = [];
	for (let i = 0; i < numberOfRvaAndSizes; i++) {
		const entryOff = dataDirOffset + i * 8;
		if (entryOff + 8 > optOffset + sizeOfOptionalHeader) break;
		dataDirectories.push({
			virtualAddress: view.getUint32(entryOff, true),
			size: view.getUint32(entryOff + 4, true),
		});
	}

	// Section Table (40 bytes per section)
	const sectionTableOffset = optOffset + sizeOfOptionalHeader;
	const sections: PeSection[] = [];
	for (let i = 0; i < numberOfSections; i++) {
		const off = sectionTableOffset + i * 40;
		if (off + 40 > bytes.length) {
			throw new PeParseError(`Truncated section header ${i} at offset 0x${off.toString(16)}`);
		}
		sections.push({
			name: readSectionName(bytes, off),
			virtualSize: view.getUint32(off + 8, true),
			virtualAddress: view.getUint32(off + 12, true),
			sizeOfRawData: view.getUint32(off + 16, true),
			pointerToRawData: view.getUint32(off + 20, true),
			characteristics: view.getUint32(off + 36, true),
		});
	}

	// Import Directory Table (Data Directory index 1)
	const imports: PeImportDescriptor[] = [];
	const importDir = dataDirectories[1];
	if (importDir && importDir.virtualAddress > 0 && importDir.size > 0) {
		const importFileOff = rvaToFileOffset(importDir.virtualAddress, sections);
		if (importFileOff !== null) {
			let descOff = importFileOff;
			const maxDescs = 256;
			for (let d = 0; d < maxDescs && descOff + 20 <= bytes.length; d++, descOff += 20) {
				const originalFirstThunk = view.getUint32(descOff, true);
				const timeDateStampImp = view.getUint32(descOff + 4, true);
				const forwarderChain = view.getUint32(descOff + 8, true);
				const nameRva = view.getUint32(descOff + 12, true);
				const firstThunk = view.getUint32(descOff + 16, true);
				if (
					originalFirstThunk === 0 &&
					timeDateStampImp === 0 &&
					forwarderChain === 0 &&
					nameRva === 0 &&
					firstThunk === 0
				) {
					break;
				}
				const nameOff = rvaToFileOffset(nameRva, sections);
				const dllName = nameOff !== null ? readAsciiZ(bytes, nameOff) : `<rva:0x${nameRva.toString(16)}>`;
				const functions: string[] = [];
				const thunkRva = originalFirstThunk !== 0 ? originalFirstThunk : firstThunk;
				const thunkOff = rvaToFileOffset(thunkRva, sections);
				if (thunkOff !== null) {
					const stride = isPe32Plus ? 8 : 4;
					for (let t = 0; t < 1024; t++) {
						const cur = thunkOff + t * stride;
						if (cur + stride > bytes.length) break;
						if (isPe32Plus) {
							const val = view.getBigUint64(cur, true);
							if (val === 0n) break;
							if ((val & 0x8000000000000000n) !== 0n) {
								functions.push(`Ordinal#${(val & 0xffffn).toString()}`);
							} else {
								const hintNameOff = rvaToFileOffset(Number(val & 0x7fffffffn), sections);
								if (hintNameOff !== null && hintNameOff + 2 < bytes.length) {
									functions.push(readAsciiZ(bytes, hintNameOff + 2));
								}
							}
						} else {
							const val = view.getUint32(cur, true);
							if (val === 0) break;
							if ((val & 0x80000000) !== 0) {
								functions.push(`Ordinal#${val & 0xffff}`);
							} else {
								const hintNameOff = rvaToFileOffset(val, sections);
								if (hintNameOff !== null && hintNameOff + 2 < bytes.length) {
									functions.push(readAsciiZ(bytes, hintNameOff + 2));
								}
							}
						}
					}
				}
				imports.push({ dllName, functions });
			}
		}
	}

	return {
		eLfanew,
		machine,
		machineName: peMachineName(machine),
		numberOfSections,
		timeDateStamp,
		characteristics,
		isDll: (characteristics & IMAGE_FILE_DLL) !== 0,
		isExecutable: (characteristics & IMAGE_FILE_EXECUTABLE_IMAGE) !== 0,
		isPe32Plus,
		entryPointRva,
		imageBase,
		sectionAlignment,
		fileAlignment,
		majorOsVersion,
		minorOsVersion,
		sizeOfImage,
		sizeOfHeaders,
		subsystem,
		subsystemName: peSubsystemName(subsystem),
		dllCharacteristics,
		dataDirectories,
		sections,
		imports,
	};
}

export function formatPeSummary(info: PeImageInfo, imagePath?: string): string {
	const lines: string[] = [];
	if (imagePath) lines.push(`Image:        ${imagePath}`);
	lines.push(`Format:       ${info.isPe32Plus ? 'PE32+ (64-bit)' : 'PE32 (32-bit)'}${info.isDll ? ' DLL' : ' Executable'}`);
	lines.push(`Architecture: ${info.machineName}`);
	lines.push(`Subsystem:    ${info.subsystemName}`);
	lines.push(`Entry Point:  0x${info.entryPointRva.toString(16).padStart(8, '0')} (ImageBase 0x${info.imageBase.toString(16)})`);
	lines.push(`Sections (${info.sections.length}): ${info.sections.map((s) => `${s.name}(0x${s.virtualAddress.toString(16)})`).join(', ') || 'none'}`);
	if (info.imports.length > 0) {
		lines.push(`Imports (${info.imports.length} DLLs):`);
		for (const imp of info.imports) {
			lines.push(`  ${imp.dllName}: ${imp.functions.join(', ') || '(none)'}`);
		}
	} else {
		lines.push('Imports:      none');
	}
	return lines.join('\n');
}
