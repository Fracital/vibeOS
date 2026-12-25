import {
	decodeUtf8,
	decompressGzip,
	isGzip,
	normalizeInstallPath,
	parentDir,
	type ArchiveEntry,
	type SessionFs,
	type UnpackResult,
} from './types.ts';

function readAscii(bytes: Uint8Array, start: number, length: number): string {
	let end = start;
	const limit = Math.min(bytes.length, start + length);
	while (end < limit && bytes[end] !== 0) {
		end++;
	}
	return decodeUtf8(bytes.subarray(start, end));
}

function readOctal(bytes: Uint8Array, start: number, length: number): number {
	// GNU base-256 extension when MSB of first byte is set
	if (bytes[start] & 0x80) {
		let value = bytes[start] & 0x7f;
		for (let i = 1; i < length; i++) {
			value = value * 256 + bytes[start + i];
		}
		return value;
	}
	const raw = readAscii(bytes, start, length).trim();
	if (!raw) {
		return 0;
	}
	const parsed = Number.parseInt(raw, 8);
	return Number.isFinite(parsed) ? parsed : 0;
}

function isZeroBlock(bytes: Uint8Array, offset: number): boolean {
	const end = Math.min(bytes.length, offset + 512);
	for (let i = offset; i < end; i++) {
		if (bytes[i] !== 0) {
			return false;
		}
	}
	return true;
}

export function parseTar(bytes: Uint8Array): ArchiveEntry[] {
	const entries: ArchiveEntry[] = [];
	let offset = 0;
	let longName: string | null = null;
	let longLink: string | null = null;

	while (offset + 512 <= bytes.length) {
		if (isZeroBlock(bytes, offset)) {
			break;
		}
		const nameField = readAscii(bytes, offset, 100);
		const mode = readOctal(bytes, offset + 100, 8);
		const size = readOctal(bytes, offset + 124, 12);
		const typeFlag = String.fromCharCode(bytes[offset + 156]);
		const linkField = readAscii(bytes, offset + 157, 100);
		const magic = readAscii(bytes, offset + 257, 6);
		const prefix = magic === 'ustar' || magic === 'ustar '
			? readAscii(bytes, offset + 345, 155)
			: '';

		const dataStart = offset + 512;
		const dataEnd = dataStart + size;
		if (dataEnd > bytes.length) {
			throw new Error(`Truncated tar entry ${nameField}: expected ${size} bytes`);
		}
		const data = bytes.subarray(dataStart, dataEnd);
		offset = dataStart + Math.ceil(size / 512) * 512;

		if (typeFlag === 'L') {
			longName = decodeUtf8(data).replace(/\0+$/, '');
			continue;
		}
		if (typeFlag === 'K') {
			longLink = decodeUtf8(data).replace(/\0+$/, '');
			continue;
		}

		const fullName = longName ?? (prefix ? `${prefix}/${nameField}` : nameField);
		const linkname = longLink ?? linkField;
		longName = null;
		longLink = null;

		if (typeFlag === '5') {
			entries.push({path: fullName, type: 'dir', mode, size: 0});
		} else if (typeFlag === '2') {
			entries.push({path: fullName, type: 'symlink', mode, size: 0, linkname});
		} else if (typeFlag === '0' || typeFlag === '\0') {
			entries.push({path: fullName, type: 'file', mode, size, data: data.slice()});
		}
	}

	return entries;
}

export interface ArMember {
	name: string;
	data: Uint8Array;
}

export function parseAr(bytes: Uint8Array): ArMember[] {
	const magic = decodeUtf8(bytes.subarray(0, 8));
	if (magic !== '!<arch>\n') {
		throw new Error(`Invalid ar archive magic: expected "!<arch>\\n", got ${JSON.stringify(magic)}`);
	}
	const members: ArMember[] = [];
	let offset = 8;
	while (offset + 60 <= bytes.length) {
		const fmag = decodeUtf8(bytes.subarray(offset + 58, offset + 60));
		if (fmag !== '`\n') {
			throw new Error(`Invalid ar member header trailer at offset ${offset}`);
		}
		const rawName = readAscii(bytes, offset, 16).trim();
		const name = rawName.endsWith('/') ? rawName.slice(0, -1) : rawName;
		const sizeStr = readAscii(bytes, offset + 48, 10).trim();
		const size = Number.parseInt(sizeStr, 10);
		if (!Number.isFinite(size) || size < 0) {
			throw new Error(`Invalid ar member size for ${name}: ${sizeStr}`);
		}
		const dataStart = offset + 60;
		const dataEnd = dataStart + size;
		if (dataEnd > bytes.length) {
			throw new Error(`Truncated ar member ${name}: expected ${size} bytes`);
		}
		members.push({name, data: bytes.subarray(dataStart, dataEnd)});
		offset = dataEnd + (size % 2);
	}
	return members;
}

async function decodeTarMember(member: ArMember): Promise<ArchiveEntry[]> {
	if (member.name.endsWith('.tar.gz') || member.name.endsWith('.tgz')) {
		return parseTar(await decompressGzip(member.data));
	}
	if (member.name.endsWith('.tar')) {
		return parseTar(member.data);
	}
	throw new Error(`Unsupported .deb archive compression: ${member.name}`);
}

export async function unpackDeb(bytes: Uint8Array): Promise<UnpackResult> {
	const members = parseAr(bytes);
	const dataMember = members.find(m => m.name.startsWith('data.tar'));
	if (!dataMember) {
		throw new Error('Invalid .deb package: missing data.tar* member');
	}
	const entries = await decodeTarMember(dataMember);
	let control: string | undefined;
	const controlMember = members.find(m => m.name.startsWith('control.tar'));
	if (controlMember && (controlMember.name.endsWith('.tar') || controlMember.name.endsWith('.tar.gz'))) {
		const controlEntries = await decodeTarMember(controlMember);
		const controlFile = controlEntries.find(e => e.path === 'control' || e.path === './control');
		if (controlFile?.data) {
			control = decodeUtf8(controlFile.data);
		}
	}
	return {format: 'deb', entries, control};
}

function align4(n: number): number {
	return (n + 3) & ~3;
}

function align8(n: number): number {
	return (n + 7) & ~7;
}

export function parseCpioNewc(bytes: Uint8Array): ArchiveEntry[] {
	const entries: ArchiveEntry[] = [];
	let offset = 0;

	while (offset + 110 <= bytes.length) {
		const magic = readAscii(bytes, offset, 6);
		if (magic !== '070701' && magic !== '070702') {
			throw new Error(`Invalid cpio newc magic at offset ${offset}: ${JSON.stringify(magic)}`);
		}
		const mode = Number.parseInt(readAscii(bytes, offset + 14, 8), 16);
		const filesize = Number.parseInt(readAscii(bytes, offset + 54, 8), 16);
		const namesize = Number.parseInt(readAscii(bytes, offset + 94, 8), 16);

		const nameStart = offset + 110;
		const nameEnd = nameStart + namesize;
		if (nameEnd > bytes.length) {
			throw new Error(`Truncated cpio entry name at offset ${offset}`);
		}
		const name = readAscii(bytes, nameStart, namesize);
		const dataStart = align4(nameEnd);
		const dataEnd = dataStart + filesize;
		if (dataEnd > bytes.length) {
			throw new Error(`Truncated cpio entry ${name}: expected ${filesize} bytes`);
		}
		offset = align4(dataEnd);

		if (name === 'TRAILER!!!') {
			break;
		}

		const data = bytes.subarray(dataStart, dataEnd);
		const kind = mode & 0o170000;
		if (kind === 0o040000) {
			entries.push({path: name, type: 'dir', mode: mode & 0o7777, size: 0});
		} else if (kind === 0o120000) {
			entries.push({
				path: name,
				type: 'symlink',
				mode: mode & 0o7777,
				size: 0,
				linkname: decodeUtf8(data),
			});
		} else {
			entries.push({
				path: name,
				type: 'file',
				mode: mode & 0o7777,
				size: filesize,
				data: data.slice(),
			});
		}
	}

	return entries;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
	return (
		(bytes[offset] << 24) |
		(bytes[offset + 1] << 16) |
		(bytes[offset + 2] << 8) |
		bytes[offset + 3]
	) >>> 0;
}

interface RpmHeaderInfo {
	endOffset: number;
	tags: Record<string, string>;
}

const RPM_TAG_NAMES: Record<number, string> = {
	1000: 'name',
	1001: 'version',
	1002: 'release',
	1022: 'arch',
	1125: 'payloadcompressor',
};

function readRpmHeader(bytes: Uint8Array, offset: number, alignEnd: boolean): RpmHeaderInfo {
	if (
		offset + 16 > bytes.length ||
		bytes[offset] !== 0x8e ||
		bytes[offset + 1] !== 0xad ||
		bytes[offset + 2] !== 0xe8 ||
		bytes[offset + 3] !== 0x01
	) {
		throw new Error(`Invalid RPM header magic at offset ${offset}`);
	}
	const nindex = readU32BE(bytes, offset + 8);
	const hsize = readU32BE(bytes, offset + 12);
	const indexStart = offset + 16;
	const storeStart = indexStart + nindex * 16;
	const rawEnd = storeStart + hsize;
	if (rawEnd > bytes.length) {
		throw new Error(`Truncated RPM header at offset ${offset}`);
	}

	const tags: Record<string, string> = {};
	for (let i = 0; i < nindex; i++) {
		const entryOff = indexStart + i * 16;
		const tag = readU32BE(bytes, entryOff);
		const type = readU32BE(bytes, entryOff + 4);
		const dataOffset = readU32BE(bytes, entryOff + 8);
		const key = RPM_TAG_NAMES[tag];
		if (key && type === 6 && storeStart + dataOffset < rawEnd) {
			tags[key] = readAscii(bytes, storeStart + dataOffset, rawEnd - (storeStart + dataOffset));
		}
	}

	return {
		endOffset: alignEnd ? align8(rawEnd) : rawEnd,
		tags,
	};
}

export async function unpackRpm(bytes: Uint8Array): Promise<UnpackResult> {
	if (
		bytes.length < 96 ||
		bytes[0] !== 0xed ||
		bytes[1] !== 0xab ||
		bytes[2] !== 0xee ||
		bytes[3] !== 0xdb
	) {
		throw new Error('Invalid RPM file: bad lead magic');
	}
	// Skip 96-byte lead, read signature header (8-byte aligned), then main header (unaligned)
	const sigHeader = readRpmHeader(bytes, 96, true);
	const mainHeader = readRpmHeader(bytes, sigHeader.endOffset, false);
	const payload = bytes.subarray(mainHeader.endOffset);

	let cpioBytes: Uint8Array;
	if (isGzip(payload)) {
		cpioBytes = await decompressGzip(payload);
	} else if (
		payload.length >= 6 &&
		(decodeUtf8(payload.subarray(0, 6)) === '070701' || decodeUtf8(payload.subarray(0, 6)) === '070702')
	) {
		cpioBytes = payload;
	} else {
		const comp = mainHeader.tags.payloadcompressor ?? 'unknown';
		throw new Error(`Unsupported RPM payload compression: ${comp}`);
	}

	return {
		format: 'rpm',
		entries: parseCpioNewc(cpioBytes),
		headerTags: mainHeader.tags,
	};
}

export async function extractArchiveToFs(
	entries: ArchiveEntry[],
	fs: SessionFs,
	root = '',
): Promise<string[]> {
	const prefix = root.replace(/\/+$/, '');
	const extracted: string[] = [];

	for (const entry of entries) {
		const normalized = normalizeInstallPath(entry.path);
		if (!normalized) {
			continue;
		}
		const dest = `${prefix}${normalized}`;
		if (entry.type === 'dir') {
			await fs.mkdir(dest, {recursive: true, mode: entry.mode});
			extracted.push(dest);
		} else if (entry.type === 'symlink') {
			await fs.mkdir(parentDir(dest), {recursive: true});
			if (fs.symlink && entry.linkname !== undefined) {
				await fs.symlink(entry.linkname, dest);
			}
			extracted.push(dest);
		} else if (entry.data) {
			await fs.mkdir(parentDir(dest), {recursive: true});
			await fs.writeFile(dest, entry.data, {mode: entry.mode});
			extracted.push(dest);
		}
	}

	return extracted;
}
