// Fast ZIP/JAR reader supporting stored and raw-deflate entries for rt.jar, 1.12.2.jar, and classpath JARs.

import { parseClassFile, type ClassFile } from './classFile';

const SIG_EOCD = 0x06054b50;
const SIG_CD = 0x02014b50;
const SIG_LFH = 0x04034b50;

export interface ZipEntryMeta {
	name: string;
	compressionMethod: number;
	compressedSize: number;
	uncompressedSize: number;
	crc32: number;
	localHeaderOffset: number;
}

// RFC 1951 fixed Huffman tables and pure-TS synchronous raw inflate for browser + Node parity.
const LEN_BASE = new Uint16Array([
	3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]);
const LEN_EXTRA = new Uint8Array([
	0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const DIST_BASE = new Uint16Array([
	1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
	8193, 12289, 16385, 24577,
]);
const DIST_EXTRA = new Uint8Array([
	0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
const CL_ORDER = new Uint8Array([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);

interface HuffTable {
	maxBits: number;
	table: Int32Array;
}

function buildHuffTable(lengths: Uint8Array, numSyms: number): HuffTable {
	let maxBits = 0;
	for (let i = 0; i < numSyms; i++) {
		if (lengths[i] > maxBits) maxBits = lengths[i];
	}
	if (maxBits === 0) {
		return { maxBits: 1, table: new Int32Array(2) };
	}
	const blCount = new Uint16Array(maxBits + 1);
	for (let i = 0; i < numSyms; i++) {
		const len = lengths[i];
		if (len > 0) blCount[len]++;
	}
	const nextCode = new Uint16Array(maxBits + 1);
	let code = 0;
	for (let bits = 1; bits <= maxBits; bits++) {
		code = (code + blCount[bits - 1]) << 1;
		nextCode[bits] = code;
	}
	const tableSize = 1 << maxBits;
	const table = new Int32Array(tableSize);
	table.fill(-1);
	for (let sym = 0; sym < numSyms; sym++) {
		const len = lengths[sym];
		if (len === 0) continue;
		const c = nextCode[len]++;
		// reverse bits of c (len bits)
		let rev = 0;
		for (let b = 0; b < len; b++) {
			rev = (rev << 1) | ((c >>> b) & 1);
		}
		const val = (sym << 5) | len;
		const step = 1 << len;
		for (let idx = rev; idx < tableSize; idx += step) {
			table[idx] = val;
		}
	}
	return { maxBits, table };
}

const FIXED_LIT_TABLE = (() => {
	const lens = new Uint8Array(288);
	lens.fill(8, 0, 144);
	lens.fill(9, 144, 256);
	lens.fill(7, 256, 280);
	lens.fill(8, 280, 288);
	return buildHuffTable(lens, 288);
})();

const FIXED_DIST_TABLE = (() => {
	const lens = new Uint8Array(32);
	lens.fill(5, 0, 32);
	return buildHuffTable(lens, 32);
})();

export function inflateRawSync(src: Uint8Array, expectedSize = 0): Uint8Array {
	return inflateRawWithConsumed(src, expectedSize).output;
}

export function inflateRawWithConsumed(src: Uint8Array, expectedSize = 0): { output: Uint8Array; bytesConsumed: number } {
	let out = new Uint8Array(expectedSize > 0 ? expectedSize : Math.max(64, src.length * 2));
	let outPos = 0;
	let bitPos = 0;

	const ensureCapacity = (extra: number): void => {
		if (outPos + extra <= out.length) return;
		let nextLen = out.length * 2;
		while (nextLen < outPos + extra) nextLen *= 2;
		const next = new Uint8Array(nextLen);
		next.set(out.subarray(0, outPos));
		out = next;
	};

	const readBits = (n: number): number => {
		let val = 0;
		for (let i = 0; i < n; i++) {
			const byteIdx = bitPos >>> 3;
			const bit = (src[byteIdx] >>> (bitPos & 7)) & 1;
			val |= bit << i;
			bitPos++;
		}
		return val;
	};

	const decodeSym = (h: HuffTable): number => {
		let bits = 0;
		const maxB = h.maxBits;
		for (let i = 0; i < maxB; i++) {
			const bp = bitPos + i;
			const byteIdx = bp >>> 3;
			if (byteIdx < src.length) {
				bits |= ((src[byteIdx] >>> (bp & 7)) & 1) << i;
			}
		}
		const entry = h.table[bits];
		if (entry < 0) {
			throw new Error('Corrupt deflate stream: invalid Huffman code');
		}
		bitPos += entry & 31;
		return entry >>> 5;
	};

	let isFinal = 0;
	while (!isFinal) {
		isFinal = readBits(1);
		const btype = readBits(2);
		if (btype === 0) {
			// stored block: align to byte boundary
			if ((bitPos & 7) !== 0) bitPos += 8 - (bitPos & 7);
			const bytePos = bitPos >>> 3;
			const len = src[bytePos] | (src[bytePos + 1] << 8);
			const nlen = src[bytePos + 2] | (src[bytePos + 3] << 8);
			if ((len ^ 0xffff) !== nlen) {
				throw new Error('Corrupt deflate stream: stored block length mismatch');
			}
			const start = bytePos + 4;
			ensureCapacity(len);
			out.set(src.subarray(start, start + len), outPos);
			outPos += len;
			bitPos = (start + len) * 8;
		} else if (btype === 1 || btype === 2) {
			let litTable: HuffTable;
			let distTable: HuffTable;
			if (btype === 1) {
				litTable = FIXED_LIT_TABLE;
				distTable = FIXED_DIST_TABLE;
			} else {
				const hlit = readBits(5) + 257;
				const hdist = readBits(5) + 1;
				const hclen = readBits(4) + 4;
				const clLens = new Uint8Array(19);
				for (let i = 0; i < hclen; i++) {
					clLens[CL_ORDER[i]] = readBits(3);
				}
				const clTable = buildHuffTable(clLens, 19);
				const total = hlit + hdist;
				const codeLens = new Uint8Array(total);
				let idx = 0;
				while (idx < total) {
					const sym = decodeSym(clTable);
					if (sym < 16) {
						codeLens[idx++] = sym;
					} else if (sym === 16) {
						const rep = readBits(2) + 3;
						const prev = idx > 0 ? codeLens[idx - 1] : 0;
						for (let r = 0; r < rep; r++) codeLens[idx++] = prev;
					} else if (sym === 17) {
						const rep = readBits(3) + 3;
						for (let r = 0; r < rep; r++) codeLens[idx++] = 0;
					} else if (sym === 18) {
						const rep = readBits(7) + 11;
						for (let r = 0; r < rep; r++) codeLens[idx++] = 0;
					}
				}
				litTable = buildHuffTable(codeLens.subarray(0, hlit), hlit);
				distTable = buildHuffTable(codeLens.subarray(hlit, total), hdist);
			}

			for (;;) {
				const sym = decodeSym(litTable);
				if (sym < 256) {
					ensureCapacity(1);
					out[outPos++] = sym;
				} else if (sym === 256) {
					break;
				} else {
					const lenIdx = sym - 257;
					const length = LEN_BASE[lenIdx] + (LEN_EXTRA[lenIdx] > 0 ? readBits(LEN_EXTRA[lenIdx]) : 0);
					const distSym = decodeSym(distTable);
					const distance = DIST_BASE[distSym] + (DIST_EXTRA[distSym] > 0 ? readBits(DIST_EXTRA[distSym]) : 0);
					ensureCapacity(length);
					let copyFrom = outPos - distance;
					for (let k = 0; k < length; k++) {
						out[outPos++] = out[copyFrom++];
					}
				}
			}
		} else {
			throw new Error(`Invalid deflate block type ${btype}`);
		}
	}

	const output = outPos === out.length ? out : out.subarray(0, outPos);
	return { output, bytesConsumed: (bitPos + 7) >>> 3 };
}

export function deflateStored(src: Uint8Array): Uint8Array {
	const maxBlock = 65535;
	const numBlocks = Math.max(1, Math.ceil(src.length / maxBlock));
	const out = new Uint8Array(src.length + numBlocks * 5);
	let srcPos = 0;
	let dstPos = 0;
	for (let b = 0; b < numBlocks; b++) {
		const isFinal = b === numBlocks - 1 ? 1 : 0;
		const chunkLen = Math.min(maxBlock, src.length - srcPos);
		const nlen = chunkLen ^ 0xffff;
		out[dstPos++] = isFinal;
		out[dstPos++] = chunkLen & 0xff;
		out[dstPos++] = (chunkLen >>> 8) & 0xff;
		out[dstPos++] = nlen & 0xff;
		out[dstPos++] = (nlen >>> 8) & 0xff;
		if (chunkLen > 0) {
			out.set(src.subarray(srcPos, srcPos + chunkLen), dstPos);
			srcPos += chunkLen;
			dstPos += chunkLen;
		}
	}
	return out;
}

export async function inflateRawAsync(src: Uint8Array, expectedSize = 0): Promise<Uint8Array> {
	if (typeof DecompressionStream !== 'undefined') {
		try {
			const ds = new DecompressionStream('deflate-raw');
			const writer = ds.writable.getWriter();
			const copy = new Uint8Array(src.byteLength);
			copy.set(src);
			void writer.write(copy).then(() => writer.close());
			const reader = ds.readable.getReader();
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				chunks.push(value);
				total += value.byteLength;
			}
			const result = new Uint8Array(total);
			let offset = 0;
			for (const c of chunks) {
				result.set(c, offset);
				offset += c.byteLength;
			}
			return result;
		} catch {
			return inflateRawSync(src, expectedSize);
		}
	}
	return inflateRawSync(src, expectedSize);
}

const utf8Decoder = new TextDecoder('utf-8');

export class JarArchive {
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly view: DataView;
	readonly entries = new Map<string, ZipEntryMeta>();
	private readonly classCache = new Map<string, ClassFile>();

	constructor(bytes: Uint8Array, name = 'archive.jar') {
		this.name = name;
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.parseCentralDirectory();
	}

	private parseCentralDirectory(): void {
		const len = this.bytes.byteLength;
		const minPos = Math.max(0, len - 65557);
		let eocdPos = -1;
		for (let i = len - 22; i >= minPos; i--) {
			if (this.view.getUint32(i, true) === SIG_EOCD) {
				eocdPos = i;
				break;
			}
		}
		if (eocdPos < 0) {
			throw new Error(`Invalid JAR/ZIP archive "${this.name}": EOCD signature not found`);
		}

		const totalEntries = this.view.getUint16(eocdPos + 10, true);
		const cdOffset = this.view.getUint32(eocdPos + 16, true);
		let pos = cdOffset;
		for (let i = 0; i < totalEntries; i++) {
			if (pos + 46 > len) break;
			const sig = this.view.getUint32(pos, true);
			if (sig !== SIG_CD) {
				throw new Error(`Invalid Central Directory header at offset ${pos} in "${this.name}"`);
			}
			const compressionMethod = this.view.getUint16(pos + 10, true);
			const crc32 = this.view.getUint32(pos + 16, true);
			const compressedSize = this.view.getUint32(pos + 20, true);
			const uncompressedSize = this.view.getUint32(pos + 24, true);
			const nameLen = this.view.getUint16(pos + 28, true);
			const extraLen = this.view.getUint16(pos + 30, true);
			const commentLen = this.view.getUint16(pos + 32, true);
			const localHeaderOffset = this.view.getUint32(pos + 42, true);
			const entryName = utf8Decoder.decode(this.bytes.subarray(pos + 46, pos + 46 + nameLen));
			this.entries.set(entryName, {
				name: entryName,
				compressionMethod,
				compressedSize,
				uncompressedSize,
				crc32,
				localHeaderOffset,
			});
			pos += 46 + nameLen + extraLen + commentLen;
		}
	}

	hasEntry(name: string): boolean {
		return this.entries.has(name);
	}

	private getCompressedSlice(meta: ZipEntryMeta): Uint8Array {
		const off = meta.localHeaderOffset;
		if (this.view.getUint32(off, true) !== SIG_LFH) {
			throw new Error(`Invalid local file header at ${off} for "${meta.name}"`);
		}
		const nameLen = this.view.getUint16(off + 26, true);
		const extraLen = this.view.getUint16(off + 28, true);
		const dataStart = off + 30 + nameLen + extraLen;
		return this.bytes.subarray(dataStart, dataStart + meta.compressedSize);
	}

	readEntrySync(name: string): Uint8Array | null {
		const meta = this.entries.get(name);
		if (!meta) return null;
		const slice = this.getCompressedSlice(meta);
		if (meta.compressionMethod === 0) {
			return new Uint8Array(slice);
		}
		if (meta.compressionMethod === 8) {
			return inflateRawSync(slice, meta.uncompressedSize);
		}
		throw new Error(`Unsupported ZIP compression method ${meta.compressionMethod} for "${name}"`);
	}

	async readEntry(name: string): Promise<Uint8Array | null> {
		const meta = this.entries.get(name);
		if (!meta) return null;
		const slice = this.getCompressedSlice(meta);
		if (meta.compressionMethod === 0) {
			return new Uint8Array(slice);
		}
		if (meta.compressionMethod === 8) {
			return inflateRawAsync(slice, meta.uncompressedSize);
		}
		throw new Error(`Unsupported ZIP compression method ${meta.compressionMethod} for "${name}"`);
	}

	readClassSync(internalClassName: string): ClassFile | null {
		const normalized = internalClassName.replace(/\./g, '/');
		const cached = this.classCache.get(normalized);
		if (cached) return cached;
		const raw = this.readEntrySync(`${normalized}.class`);
		if (!raw) return null;
		const cf = parseClassFile(raw);
		this.classCache.set(normalized, cf);
		return cf;
	}

	readManifest(): Record<string, string> {
		const raw = this.readEntrySync('META-INF/MANIFEST.MF');
		if (!raw) return {};
		const text = utf8Decoder.decode(raw);
		const result: Record<string, string> = {};
		let lastKey = '';
		for (const line of text.split(/\r?\n/)) {
			if (line.length === 0) break;
			if (line.startsWith(' ') && lastKey) {
				result[lastKey] += line.slice(1);
				continue;
			}
			const idx = line.indexOf(':');
			if (idx > 0) {
				lastKey = line.slice(0, idx).trim();
				result[lastKey] = line.slice(idx + 1).trim();
			}
		}
		return result;
	}

	listClasses(): string[] {
		const out: string[] = [];
		for (const key of this.entries.keys()) {
			if (key.endsWith('.class')) out.push(key.slice(0, -6));
		}
		return out;
	}
}

export class JarClassPath {
	readonly archives: JarArchive[] = [];
	private readonly looseClasses = new Map<string, ClassFile>();
	private readonly looseResources = new Map<string, Uint8Array>();

	addJar(bytes: Uint8Array, name = 'archive.jar'): JarArchive {
		const jar = new JarArchive(bytes, name);
		this.archives.push(jar);
		return jar;
	}

	addArchive(jar: JarArchive): void {
		this.archives.push(jar);
	}

	addClassBytes(bytes: Uint8Array): ClassFile {
		const cf = parseClassFile(bytes);
		this.looseClasses.set(cf.thisClass, cf);
		return cf;
	}

	addClassFile(cf: ClassFile): void {
		this.looseClasses.set(cf.thisClass, cf);
	}

	addResource(path: string, bytes: Uint8Array): void {
		const clean = path.startsWith('/') ? path.slice(1) : path;
		this.looseResources.set(clean, bytes);
	}

	loadClassSync(internalClassName: string): ClassFile | null {
		const normalized = internalClassName.replace(/\./g, '/');
		const loose = this.looseClasses.get(normalized);
		if (loose) return loose;
		for (const jar of this.archives) {
			const cf = jar.readClassSync(normalized);
			if (cf) return cf;
		}
		return null;
	}

	getResourceSync(path: string): Uint8Array | null {
		const clean = path.startsWith('/') ? path.slice(1) : path;
		const loose = this.looseResources.get(clean);
		if (loose) return loose;
		for (const jar of this.archives) {
			const data = jar.readEntrySync(clean);
			if (data) return data;
		}
		return null;
	}

	hasResourceOrDirSync(path: string): boolean {
		const clean = path.replace(/^\/+/, '').replace(/\/+$/, '');
		if (!clean) return true;
		if (this.looseResources.has(clean)) return true;
		const dirPrefix = `${clean}/`;
		for (const k of this.looseResources.keys()) {
			if (k.startsWith(dirPrefix)) return true;
		}
		for (const jar of this.archives) {
			if (jar.entries.has(clean) || jar.entries.has(dirPrefix)) return true;
			for (const k of jar.entries.keys()) {
				if (k.startsWith(dirPrefix)) return true;
			}
		}
		return false;
	}

	listResourcesSync(prefix: string): string[] {
		const clean = prefix.replace(/^\/+/, '').replace(/\/+$/, '');
		const dirPrefix = clean ? `${clean}/` : '';
		const found = new Set<string>();
		for (const k of this.looseResources.keys()) {
			if (!dirPrefix || k === clean || k.startsWith(dirPrefix)) found.add(k);
		}
		for (const jar of this.archives) {
			for (const k of jar.entries.keys()) {
				if (!dirPrefix || k === clean || k.startsWith(dirPrefix)) found.add(k);
			}
		}
		return Array.from(found);
	}

	async getResource(path: string): Promise<Uint8Array | null> {
		const clean = path.startsWith('/') ? path.slice(1) : path;
		const loose = this.looseResources.get(clean);
		if (loose) return loose;
		for (const jar of this.archives) {
			const data = await jar.readEntry(clean);
			if (data) return data;
		}
		return null;
	}
}
