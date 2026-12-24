// Real Roblox Studio place/map open path (1:1 with RobloxStudioBeta.exe 0.578.0.5780566).
//
// Verified against PE32 i386 (ImageBase 0x00400000) in docs/roblox-studio-place-open-flow.md:
// - UI action: Ui_RBXMainWindow::retranslateUi (0x00ec9f90) -> RobloxMainWindow::setupActions
//   (0x00ed7b60, connect at 0x00ed8048) -> RobloxMainWindow::fileOpen (0x00ec15f0)
// - Filter builder: 0x00c39e70 -> 0x014d0bb0 (union entry 1 via 0x014d09b0)
// - Path dispatch: RobloxMainWindow::handleFileOpen (0x00ebff30, also called directly by
//   RobloxMainWindow::onLoginSuccess 0x00ec53a0 at 0x00ec57ea) ->
//   RobloxMainWindow::createAndShowIDEDoc (0x00ebf170) -> RobloxIDEDoc::open (0x00c47830 ->
//   0x00c47fd0, anchor 0x00c4880f) -> LocalFileLoader (0x00dbce10) -> Serializer::load (0x01665ef0)
// - Format sniffing: Serializer::checkHeaderForXML (0x01665c60, 8-byte "<roblox!" at 0x04a28adc)
//   and XML 1-byte '<' validator (0x01665e80)
// - Binary deserialization: SerializerBinary::deserialize (0x015874b0), readChunk (0x01589a00,
//   plain / Zstd 0x01a67de0 magic 0xFD2FB528 / LZ4 0x029e7150), readInst (0x015859b0),
//   readProp (0x01586e70 -> 0x0158ab80), readPrnt (0x015869c0 -> 0x0214e0b0),
//   readMeta (0x01586650), SSTR inline (0x01587af0), readSign (0x01587010),
//   END\0 inline exit (0x01588d83 -> 0x015852a0)
// - XML deserialization: SerializerPugi::deserializeImpl (0x016fe030)

export const ROBLOX_PLACE_OPEN_VAS = {
	RETRANSLATE_UI: 0x00ec9f90,
	SETUP_ACTIONS: 0x00ed7b60,
	CONNECT_FILE_OPEN: 0x00ed8048,
	FILE_OPEN: 0x00ec15f0,
	ENSURE_LOGGED_IN: 0x00ebd930,
	FILTER_BUILDER: 0x00c39e70,
	FILTER_FORMATTER: 0x014d0bb0,
	FILTER_UNION_BUILDER: 0x014d09b0,
	SAVE_LAST_DIRECTORY: 0x00ef69a0,
	HANDLE_FILE_OPEN: 0x00ebff30,
	ON_LOGIN_SUCCESS: 0x00ec53a0,
	ON_LOGIN_SUCCESS_OPEN_CALL: 0x00ec57ea,
	IS_RBXP_PATH: 0x02160510,
	CONFIGURE_LOCAL_PLACE: 0x00db4950,
	CONFIGURE_PROJECT_PLACE: 0x00db4a10,
	CREATE_AND_SHOW_IDE_DOC: 0x00ebf170,
	IDE_DOC_OPEN_WRAPPER: 0x00c47830,
	IDE_DOC_OPEN_STREAM: 0x00c47fd0,
	IDE_DOC_OPEN_ANCHOR: 0x00c4880f,
	LOCAL_FILE_LOADER: 0x00dbce10,
	SERIALIZER_LOAD_WRAPPER: 0x01bcaaf0,
	SERIALIZER_LOAD: 0x01665ef0,
	CHECK_HEADER_FOR_XML: 0x01665c60,
	VALIDATE_XML_HEADER: 0x01665e80,
	BINARY_MAGIC_HI: 0x04a28adc,
	BINARY_MAGIC_LO: 0x04a28ae0,
	SERIALIZER_BINARY_THROW_WRAPPER: 0x01587400,
	SERIALIZER_BINARY_DESERIALIZE: 0x015874b0,
	SERIALIZER_PUGI_DESERIALIZE: 0x016fe030,
	SERIALIZER_PUGI_DESERIALIZE_INSTANCES: 0x016fdcc0,
	READ_CHUNK: 0x01589a00,
	ZSTD_DECOMPRESS: 0x01a67de0,
	LZ4_DECOMPRESS_SAFE: 0x029e7150,
	READ_INST: 0x015859b0,
	READ_PROP: 0x01586e70,
	APPLY_PROP: 0x0158ab80,
	READ_PRNT: 0x015869c0,
	SET_PARENT: 0x0214e0b0,
	READ_META: 0x01586650,
	READ_SSTR_INLINE: 0x01587af0,
	READ_SIGN: 0x01587010,
	END_EXIT_INLINE: 0x01588d83,
	FINALIZE_BINARY: 0x015852a0,
	SHOW_DOCK_PANEL_CALL: 0x00ebf854,
	SHOW_NATIVE_START_PAGE_WIDGETS: 0x00ee5ba0,
	RESTORE_DOCK_PANEL: 0x00ee5ca5,
	SHOW_TAB_WIDGETS: 0x00ee6170,
} as const;

export const ROBLOX_BINARY_MAGIC_BYTES = new Uint8Array([
	0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21, // "<roblox!"
]);

export const ROBLOX_BINARY_SIG_BYTES = new Uint8Array([
	0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export const ZSTD_FRAME_MAGIC_LE = 0xfd2fb528;

export const ROBLOX_DESERIALIZE_FLAG_PARSE_SIGN = 0x02;
export const ROBLOX_DESERIALIZE_FLAG_DISALLOW_XML = 0x10;

export const ROBLOX_PROP_TYPE_NAMES: Readonly<Record<number, string>> = {
	0x01: 'String',
	0x02: 'Bool',
	0x03: 'Int32',
	0x04: 'Float32',
	0x05: 'Float64',
	0x06: 'UDim',
	0x07: 'UDim2',
	0x08: 'Ray',
	0x09: 'Faces',
	0x0a: 'Axes',
	0x0b: 'BrickColor',
	0x0c: 'Color3',
	0x0d: 'Vector2',
	0x0e: 'Vector3',
	0x10: 'CFrame',
	0x11: 'Quaternion',
	0x12: 'Enum',
	0x13: 'Ref',
	0x14: 'Vector3int16',
	0x15: 'NumberSequence',
	0x16: 'ColorSequence',
	0x17: 'NumberRange',
	0x18: 'Rect',
	0x19: 'PhysicalProperties',
	0x1a: 'Color3uint8',
	0x1b: 'Int64',
	0x1c: 'SharedString',
	0x1d: 'ProtectedString',
	0x1e: 'OptionalCFrame',
	0x1f: 'UniqueId',
	0x20: 'Font',
	0x21: 'SecurityCapabilities',
	0x22: 'Content',
	0x23: 'ContentMap',
};

export interface PlaceOpenFilterEntry {
	readonly enumId: number;
	readonly translationKey: string;
	readonly keyAddress: number;
	readonly glob: string;
	readonly globAddress: number;
}

// Populated at startup by 0x005b24d0 (0x05bc97f8) and 0x005b2760 (0x05bc97f0).
export const ROBLOX_PLACE_FILTER_TABLE: Readonly<Record<number, PlaceOpenFilterEntry>> = {
	0: {
		enumId: 0,
		translationKey: 'Studio.App.FileType.AllFiles',
		keyAddress: 0x047c4ab4,
		glob: '*.*',
		globAddress: 0x047c4b74,
	},
	1: {
		enumId: 1,
		translationKey: 'Studio.App.FileType.RobloxAllFiles',
		keyAddress: 0x047c485c,
		glob: '',
		globAddress: 0x014d09b0,
	},
	2: {
		enumId: 2,
		translationKey: 'Studio.App.FileType.RobloxAllPlaceFiles',
		keyAddress: 0x047c48d0,
		glob: '*.rbxl *.rbxlx',
		globAddress: 0x047c4b78,
	},
	5: {
		enumId: 5,
		translationKey: 'Studio.App.FileType.RobloxPlaceFiles',
		keyAddress: 0x047c4880,
		glob: '*.rbxl',
		globAddress: 0x047c4b98,
	},
	6: {
		enumId: 6,
		translationKey: 'Studio.App.FileType.RobloxXMLPlaceFiles',
		keyAddress: 0x047c48a8,
		glob: '*.rbxlx',
		globAddress: 0x047c4ba0,
	},
	9: {
		enumId: 9,
		translationKey: 'Studio.App.FileType.RobloxProjectFiles',
		keyAddress: 0x047c48f8,
		glob: '*.rbxl *.rbxlx',
		globAddress: 0x047c4b78,
	},
	10: {
		enumId: 10,
		translationKey: 'Studio.App.FileType.RobloxInternalProjectFiles',
		keyAddress: 0x047c4920,
		glob: '*.rbxp',
		globAddress: 0x047c4ba8,
	},
	11: {
		enumId: 11,
		translationKey: 'Studio.App.FileType.RobloxWorkspaceFiles',
		keyAddress: 0x047c4950,
		glob: '*.config',
		globAddress: 0x047c4bb0,
	},
};

export const ROBLOX_STANDARD_OPEN_ENUM_IDS = [1, 2, 5, 6] as const; // 0x03f3f4a0
export const ROBLOX_EXTENDED_OPEN_ENUM_IDS = [1, 9, 10, 5, 6, 11] as const; // 0x03f3f490 + 6, 11

// Exact en-US strings from RobloxStudioBeta.exe embedded translation table.
export const ROBLOX_PLACE_FILTER_EN_US: Readonly<Record<string, string>> = {
	'Studio.App.FileType.AllFiles': 'All Files',
	'Studio.App.FileType.RobloxAllFiles': 'All Supported Files',
	'Studio.App.FileType.RobloxAllPlaceFiles': 'All Roblox Place Files',
	'Studio.App.FileType.RobloxPlaceFiles': 'Roblox Place Files',
	'Studio.App.FileType.RobloxXMLPlaceFiles': 'Roblox XML Place Files',
	'Studio.App.FileType.RobloxProjectFiles': 'Roblox Project Files',
	'Studio.App.FileType.RobloxInternalProjectFiles': 'Roblox Internal Project Files',
	'Studio.App.FileType.RobloxWorkspaceFiles': 'Roblox Workspace Files',
};

// Converts a Qt ";;"-separated filter string (from 0x00c39e70 -> 0x014d0bb0)
// into a Win32 OPENFILENAMEW.lpstrFilter double-null-terminated string.
export function qtFilterStringToWin32DoubleNull(qtFilter: string): string {
	const chunks: string[] = [];
	for (const rawEntry of qtFilter.split(';;')) {
		const entry = rawEntry.trim();
		if (!entry) continue;
		const m = /\(([^)]+)\)\s*$/.exec(entry);
		const patterns = m
			? m[1]!
					.split(/\s+/)
					.map((p) => p.trim())
					.filter(Boolean)
			: ['*.*'];
		chunks.push(entry, patterns.join(';'));
	}
	return `${chunks.join('\0')}\0\0`;
}

// Mirrors win32Hle.ts readDoubleNullFilter (line 32445) for OPENFILENAMEW.lpstrFilter.
export function parseWin32DoubleNullFilter(doubleNull: string): GuestFileDialogFilterLike[] {
	const parts = doubleNull.split('\0');
	const filters: GuestFileDialogFilterLike[] = [];
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const name = parts[i] ?? '';
		if (!name) break;
		const patternStr = parts[i + 1] ?? '';
		if (!patternStr) break;
		const patterns = patternStr
			.split(';')
			.map((p) => p.trim())
			.filter((p) => p.length > 0);
		filters.push({ name, patterns });
	}
	return filters;
}

export class RobloxPlaceOpenError extends Error {
	readonly address: number;
	readonly code: string;

	constructor(message: string, address: number, code: string) {
		super(message);
		this.name = 'RobloxPlaceOpenError';
		this.address = address;
		this.code = code;
	}
}

export type ZstdDecompressFn = (src: Uint8Array, expectedUncompressedLength: number) => Uint8Array;

export interface PlaceOpenOptions {
	flags?: number;
	validateXml?: boolean;
	collectSigningInfo?: boolean;
	zstdDecompress?: ZstdDecompressFn;
}

export type PlaceFormatKind = 'binary' | 'xml';

export interface PlaceChunkSummary {
	index: number;
	offset: number;
	tag: string;
	compressedLength: number;
	uncompressedLength: number;
	reserved: number;
	compression: 'none' | 'zstd' | 'lz4';
}

export interface PlacePropertyRecord {
	name: string;
	typeId: number;
	typeName: string;
	payloadBytes: number;
}

export interface PlaceClassRecord {
	classId: number;
	className: string;
	objectFormat: number;
	isService: boolean;
	instanceCount: number;
	referents: number[];
	serviceMarkers: number[] | null;
	properties: PlacePropertyRecord[];
}

export interface PlaceInstanceNode {
	referent: number;
	classId: number;
	className: string;
	name: string | null;
	parent: number;
	children: number[];
	propCount: number;
	isService: boolean;
}

export interface PlaceSharedStringRecord {
	index: number;
	version: number;
	md5Hex: string;
	length: number;
	data: Uint8Array;
}

export interface PlaceSignatureEntry {
	type: number;
	publicKeyId: bigint;
	value: Uint8Array;
}

export interface PlaceSigningInfo {
	startOffset: number;
	endOffset: number;
	entries: PlaceSignatureEntry[];
}

export interface PlaceDocument {
	format: PlaceFormatKind;
	fileSize: number;
	bytesConsumed: number;
	header: {
		magic: string;
		signatureHex: string;
		version: number;
		classCount: number;
		instanceCount: number;
	} | null;
	meta: Record<string, string>;
	sharedStrings: PlaceSharedStringRecord[];
	hasSign: boolean;
	signingInfo: PlaceSigningInfo | null;
	chunks: PlaceChunkSummary[];
	classes: PlaceClassRecord[];
	instances: PlaceInstanceNode[];
	roots: PlaceInstanceNode[];
}

const utf8Decoder = new TextDecoder('utf-8');

function toHex(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i]!.toString(16).padStart(2, '0');
	}
	return out;
}

function readU16LE(buf: Uint8Array, pos: number): number {
	return buf[pos]! | (buf[pos + 1]! << 8);
}

function readU32LE(buf: Uint8Array, pos: number): number {
	return (
		(buf[pos]! |
			(buf[pos + 1]! << 8) |
			(buf[pos + 2]! << 16) |
			(buf[pos + 3]! << 24)) >>>
		0
	);
}

function readI32LE(buf: Uint8Array, pos: number): number {
	return (
		buf[pos]! |
		(buf[pos + 1]! << 8) |
		(buf[pos + 2]! << 16) |
		(buf[pos + 3]! << 24)
	);
}

function readI64LE(buf: Uint8Array, pos: number): bigint {
	const lo = BigInt(readU32LE(buf, pos));
	const hi = BigInt(readI32LE(buf, pos + 4));
	return (hi << 32n) | lo;
}

function readAscii(buf: Uint8Array, start: number, end: number): string {
	let s = '';
	for (let i = start; i < end; i++) {
		s += String.fromCharCode(buf[i]!);
	}
	return s;
}

// Mirrors 0x00c39e70 -> 0x014d0bb0 -> 0x014d09b0.
export function buildPlaceOpenFileFilterString(
	extendedProjectMode = false,
	translate?: (key: string) => string,
): string {
	const tr = translate ?? ((k: string) => k);
	const ids: readonly number[] = extendedProjectMode
		? ROBLOX_EXTENDED_OPEN_ENUM_IDS
		: ROBLOX_STANDARD_OPEN_ENUM_IDS;
	const hasAllFiles = ids.includes(0);
	const parts: string[] = [];

	for (const id of ids) {
		if (id === 1) {
			if (!hasAllFiles && ids.length > 2) {
				const seen = new Set<string>();
				const union: string[] = [];
				for (const otherId of ids) {
					if (otherId === 1) continue;
					const entry = ROBLOX_PLACE_FILTER_TABLE[otherId];
					if (!entry) {
						throw new RobloxPlaceOpenError(
							'invalid map<K, T> key',
							0x03e33880,
							'INVALID_FILTER_KEY',
						);
					}
					for (const token of entry.glob.split(' ')) {
						if (token && !seen.has(token)) {
							seen.add(token);
							union.push(token);
						}
					}
				}
				const label = tr(ROBLOX_PLACE_FILTER_TABLE[1]!.translationKey);
				parts.push(`${label} (${union.join(' ')})`);
			}
			continue;
		}
		const entry = ROBLOX_PLACE_FILTER_TABLE[id];
		if (!entry) {
			throw new RobloxPlaceOpenError(
				'invalid map<K, T> key',
				0x03e33880,
				'INVALID_FILTER_KEY',
			);
		}
		parts.push(`${tr(entry.translationKey)} (${entry.glob})`);
	}

	return parts.join(';;');
}

// Mirrors 0x02160510 (".rbxp" check in RobloxMainWindow::handleFileOpen 0x00ebff30).
export function isRobloxProjectPath(filePath: string): boolean {
	return filePath.toLowerCase().endsWith('.rbxp');
}

// Mirrors Serializer::checkHeaderForXML (0x01665c60).
// Returns false for binary ("<roblox!" at 0x04a28adc/0x04a28ae0), true for XML.
export function checkHeaderForXML(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 8) {
		throw new RobloxPlaceOpenError(
			"Serializer::checkHeaderForXML can't read header",
			0x04a28ca8,
			'SHORT_HEADER',
		);
	}
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== ROBLOX_BINARY_MAGIC_BYTES[i]) {
			return true;
		}
	}
	return false;
}

// Mirrors XML 1-byte '<' header validator (0x01665e80).
export function validateXmlHeader(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 1) {
		throw new RobloxPlaceOpenError(
			"Can't read validation data",
			0x04a28cd8,
			'SHORT_XML_VALIDATION',
		);
	}
	return bytes[0] === 0x3c; // '<'
}

// Mirrors format dispatch in Serializer::load (0x01665ef0 / 0x01666190).
export function detectPlaceFormat(
	bytes: Uint8Array,
	options: Pick<PlaceOpenOptions, 'flags' | 'validateXml'> = {},
): PlaceFormatKind {
	const isXml = checkHeaderForXML(bytes);
	if (!isXml) return 'binary';

	const flags = options.flags ?? 0;
	if ((flags & ROBLOX_DESERIALIZE_FLAG_DISALLOW_XML) !== 0) {
		throw new RobloxPlaceOpenError(
			'Not allowed to deserialize using the XML format',
			0x04a28d00,
			'XML_DISALLOWED',
		);
	}

	const shouldValidateXml = options.validateXml ?? true;
	if (shouldValidateXml && !validateXmlHeader(bytes)) {
		throw new RobloxPlaceOpenError('Invalid XML', 0x04a28cf4, 'INVALID_XML');
	}

	return 'xml';
}

// Pure TypeScript LZ4 block decompressor (matches LZ4_decompress_safe at 0x029e7150).
export function decompressLz4Block(
	src: Uint8Array,
	uncompressedLength: number,
): Uint8Array {
	const dst = new Uint8Array(uncompressedLength);
	let sp = 0;
	let dp = 0;
	const srcEnd = src.byteLength;

	while (sp < srcEnd) {
		const token = src[sp++]!;
		let litLen = token >>> 4;
		if (litLen === 15) {
			let b = 0;
			do {
				if (sp >= srcEnd) {
					throw new RobloxPlaceOpenError(
						`Malformed data (${dp} != ${uncompressedLength})`,
						0x04a171f8,
						'MALFORMED_CHUNK_DATA',
					);
				}
				b = src[sp++]!;
				litLen += b;
			} while (b === 255);
		}
		if (litLen > 0) {
			if (sp + litLen > srcEnd || dp + litLen > uncompressedLength) {
				throw new RobloxPlaceOpenError(
					`Malformed data (${dp + litLen} != ${uncompressedLength})`,
					0x04a171f8,
					'MALFORMED_CHUNK_DATA',
				);
			}
			dst.set(src.subarray(sp, sp + litLen), dp);
			sp += litLen;
			dp += litLen;
		}
		if (sp >= srcEnd) break;

		if (sp + 2 > srcEnd) {
			throw new RobloxPlaceOpenError(
				`Malformed data (${dp} != ${uncompressedLength})`,
				0x04a171f8,
				'MALFORMED_CHUNK_DATA',
			);
		}
		const offset = src[sp]! | (src[sp + 1]! << 8);
		sp += 2;
		if (offset === 0 || offset > dp) {
			throw new RobloxPlaceOpenError(
				`Malformed data (${dp} != ${uncompressedLength})`,
				0x04a171f8,
				'MALFORMED_CHUNK_DATA',
			);
		}

		let matchLen = (token & 0x0f) + 4;
		if ((token & 0x0f) === 15) {
			let b = 0;
			do {
				if (sp >= srcEnd) {
					throw new RobloxPlaceOpenError(
						`Malformed data (${dp} != ${uncompressedLength})`,
						0x04a171f8,
						'MALFORMED_CHUNK_DATA',
					);
				}
				b = src[sp++]!;
				matchLen += b;
			} while (b === 255);
		}

		if (dp + matchLen > uncompressedLength) {
			throw new RobloxPlaceOpenError(
				`Malformed data (${dp + matchLen} != ${uncompressedLength})`,
				0x04a171f8,
				'MALFORMED_CHUNK_DATA',
			);
		}
		let ref = dp - offset;
		for (let i = 0; i < matchLen; i++) {
			dst[dp++] = dst[ref++]!;
		}
	}

	if (dp !== uncompressedLength) {
		throw new RobloxPlaceOpenError(
			`Malformed data (${dp} != ${uncompressedLength})`,
			0x04a171f8,
			'MALFORMED_CHUNK_DATA',
		);
	}
	return dst;
}

export function unzigzag32(u: number): number {
	return (u >>> 1) ^ -(u & 1);
}

export function readInterleavedU32(
	buf: Uint8Array,
	pos: number,
	count: number,
): Uint32Array {
	const needed = count * 4;
	if (pos + needed > buf.byteLength) {
		throw new RobloxPlaceOpenError(
			` << ids, size=${count}`,
			0x04a18204,
			'TRUNCATED_REFERENTS',
		);
	}
	const out = new Uint32Array(count);
	for (let i = 0; i < count; i++) {
		out[i] =
			((buf[pos + i]! << 24) |
				(buf[pos + count + i]! << 16) |
				(buf[pos + count * 2 + i]! << 8) |
				buf[pos + count * 3 + i]!) >>>
			0;
	}
	return out;
}

// Mirrors 0x0158a1d0 (interleaved zigzag-delta referents).
export function readReferents(
	buf: Uint8Array,
	pos: number,
	count: number,
): { refs: Int32Array; nextPos: number } {
	const raw = readInterleavedU32(buf, pos, count);
	const refs = new Int32Array(count);
	let acc = 0;
	for (let i = 0; i < count; i++) {
		acc = (acc + unzigzag32(raw[i]!)) | 0;
		refs[i] = acc;
	}
	return { refs, nextPos: pos + count * 4 };
}

export interface ReadChunkResult {
	tag: string;
	compressedLength: number;
	uncompressedLength: number;
	reserved: number;
	compression: 'none' | 'zstd' | 'lz4';
	data: Uint8Array;
	nextPos: number;
}

// Mirrors SerializerBinary::readChunk (0x01589a00).
export function readChunk(
	buf: Uint8Array,
	pos: number,
	zstdDecompress?: ZstdDecompressFn,
): ReadChunkResult {
	if (pos + 16 > buf.byteLength) {
		throw new RobloxPlaceOpenError(' << header', 0x04a171c8, 'TRUNCATED_CHUNK_HEADER');
	}
	const tag = readAscii(buf, pos, pos + 4);
	const compressedLength = readU32LE(buf, pos + 4);
	const uncompressedLength = readU32LE(buf, pos + 8);
	const reserved = readU32LE(buf, pos + 12);
	const payloadPos = pos + 16;

	if (compressedLength === 0) {
		if (payloadPos + uncompressedLength > buf.byteLength) {
			throw new RobloxPlaceOpenError(
				' << plain data',
				0x04a171d4,
				'TRUNCATED_PLAIN_CHUNK',
			);
		}
		return {
			tag,
			compressedLength,
			uncompressedLength,
			reserved,
			compression: 'none',
			data: buf.subarray(payloadPos, payloadPos + uncompressedLength),
			nextPos: payloadPos + uncompressedLength,
		};
	}

	if (payloadPos + compressedLength > buf.byteLength) {
		throw new RobloxPlaceOpenError(
			' << compressed data',
			0x04a171e4,
			'TRUNCATED_COMPRESSED_CHUNK',
		);
	}
	const compressed = buf.subarray(payloadPos, payloadPos + compressedLength);
	const nextPos = payloadPos + compressedLength;

	if (compressedLength > 4 && readU32LE(compressed, 0) === ZSTD_FRAME_MAGIC_LE) {
		if (!zstdDecompress) {
			throw new RobloxPlaceOpenError(
				'Zstd decompressor not provided for 0xFD2FB528 chunk',
				0x01a67de0,
				'MISSING_ZSTD_DECOMPRESSOR',
			);
		}
		const out = zstdDecompress(compressed, uncompressedLength);
		if (out.byteLength !== uncompressedLength) {
			throw new RobloxPlaceOpenError(
				`Malformed data (${out.byteLength} != ${uncompressedLength})`,
				0x04a171f8,
				'MALFORMED_CHUNK_DATA',
			);
		}
		return {
			tag,
			compressedLength,
			uncompressedLength,
			reserved,
			compression: 'zstd',
			data: out,
			nextPos,
		};
	}

	const out = decompressLz4Block(compressed, uncompressedLength);
	return {
		tag,
		compressedLength,
		uncompressedLength,
		reserved,
		compression: 'lz4',
		data: out,
		nextPos,
	};
}

// Mirrors SerializerBinary::readSign (0x01587010).
export function readSignChunk(
	data: Uint8Array,
	startOffset: number,
	endOffset: number,
): PlaceSigningInfo {
	let p = 0;
	if (p + 4 > data.byteLength) {
		throw new RobloxPlaceOpenError(' << length', 0x04a17214, 'TRUNCATED_SIGN_LENGTH');
	}
	const length = readU32LE(data, p);
	p += 4;
	const entries: PlaceSignatureEntry[] = [];
	for (let i = 0; i < length; i++) {
		if (p + 4 > data.byteLength) {
			throw new RobloxPlaceOpenError(
				` << type << signature ${i}/${length}`,
				0x04a184b8,
				'TRUNCATED_SIGN_TYPE',
			);
		}
		const type = readI32LE(data, p);
		p += 4;
		if (p + 8 > data.byteLength) {
			throw new RobloxPlaceOpenError(
				` << publicKeyId << signature ${i}/${length}`,
				0x04a184c4,
				'TRUNCATED_SIGN_KEY_ID',
			);
		}
		const publicKeyId = readI64LE(data, p);
		p += 8;
		if (p + 4 > data.byteLength) {
			throw new RobloxPlaceOpenError(
				` << value << signature ${i}/${length}`,
				0x04a184d4,
				'TRUNCATED_SIGN_VALUE_LEN',
			);
		}
		const valLen = readU32LE(data, p);
		p += 4;
		if (p + valLen > data.byteLength) {
			throw new RobloxPlaceOpenError(
				` << value << signature ${i}/${length}`,
				0x04a184d4,
				'TRUNCATED_SIGN_VALUE',
			);
		}
		const value = data.slice(p, p + valLen);
		p += valLen;
		entries.push({ type, publicKeyId, value });
	}
	return { startOffset, endOffset, entries };
}

// Mirrors SerializerBinary::deserialize (0x015874b0).
export function deserializeBinaryPlace(
	buf: Uint8Array,
	options: PlaceOpenOptions = {},
): PlaceDocument {
	if (buf.byteLength < 32) {
		throw new RobloxPlaceOpenError(' << header', 0x04a171c8, 'TRUNCATED_FILE_HEADER');
	}

	for (let i = 0; i < 8; i++) {
		if (buf[i] !== ROBLOX_BINARY_MAGIC_BYTES[i]) {
			throw new RobloxPlaceOpenError(
				`Unrecognized format: ${readAscii(buf, 0, 8)}`,
				0x04a184f4,
				'UNRECOGNIZED_FORMAT',
			);
		}
	}

	for (let i = 0; i < 6; i++) {
		if (buf[8 + i] !== ROBLOX_BINARY_SIG_BYTES[i]) {
			throw new RobloxPlaceOpenError(
				`The file header is corrupted, unexpected signature: ${toHex(buf.subarray(8, 14))}`,
				0x04a1850c,
				'CORRUPTED_HEADER_SIGNATURE',
			);
		}
	}

	const version = readU16LE(buf, 14);
	if (version !== 0) {
		throw new RobloxPlaceOpenError(
			`Unrecognized version ${version}`,
			0x04a18544,
			'UNRECOGNIZED_VERSION',
		);
	}

	const classCount = readU32LE(buf, 16);
	const instanceCount = readU32LE(buf, 20);
	const flags = options.flags ?? 0;

	const chunks: PlaceChunkSummary[] = [];
	const classesById = new Map<number, PlaceClassRecord>();
	const instancesByRef = new Map<number, PlaceInstanceNode>();
	const meta: Record<string, string> = {};
	const sharedStrings: PlaceSharedStringRecord[] = [];
	let hasSstr = false;
	let hasSign = false;
	let signingInfo: PlaceSigningInfo | null = null;
	let sawEnd = false;
	let prntOrder: Array<[number, number]> = [];

	let pos = 32;
	let chunkIndex = 0;

	while (pos < buf.byteLength) {
		const chunkOffset = pos;
		const chunk = readChunk(buf, pos, options.zstdDecompress);
		pos = chunk.nextPos;

		chunks.push({
			index: chunkIndex,
			offset: chunkOffset,
			tag: chunk.tag,
			compressedLength: chunk.compressedLength,
			uncompressedLength: chunk.uncompressedLength,
			reserved: chunk.reserved,
			compression: chunk.compression,
		});

		const data = chunk.data;
		const tag = chunk.tag;

		if (tag === 'INST') {
			// Mirrors 0x01587745 -> SerializerBinary::readInst (0x015859b0).
			let p = 0;
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(
					` << chunk#${chunkIndex}[INST], typeIndex`,
					0x04a18570,
					'TRUNCATED_INST_TYPE_INDEX',
				);
			}
			const classId = readU32LE(data, p);
			p += 4;
			if (classId >= classCount) {
				throw new RobloxPlaceOpenError(
					`chunk#${chunkIndex}[INST], type index ${classId} out of bounds ${classCount}`,
					0x04a18590,
					'TYPE_INDEX_OUT_OF_BOUNDS',
				);
			}
			if (classesById.has(classId)) {
				throw new RobloxPlaceOpenError(
					`chunk#${chunkIndex}[INST], duplicate type index ${classId}`,
					0x04a185c0,
					'DUPLICATE_TYPE_INDEX',
				);
			}
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(
					` << typeName << chunk#${chunkIndex}[INST], instances`,
					0x04a181a8,
					'TRUNCATED_INST_TYPENAME',
				);
			}
			const nameLen = readU32LE(data, p);
			p += 4;
			if (p + nameLen > data.byteLength) {
				throw new RobloxPlaceOpenError(
					` << typeName << chunk#${chunkIndex}[INST], instances`,
					0x04a181a8,
					'TRUNCATED_INST_TYPENAME',
				);
			}
			const className = utf8Decoder.decode(data.subarray(p, p + nameLen));
			p += nameLen;

			if (p + 1 > data.byteLength) {
				throw new RobloxPlaceOpenError(' << format', 0x04a181b8, 'TRUNCATED_INST_FORMAT');
			}
			const objectFormat = data[p++]!;
			if (objectFormat !== 0 && objectFormat !== 1) {
				throw new RobloxPlaceOpenError(
					`Unrecognized object format ${objectFormat} (expected 0 or 1)`,
					0x04a181c4,
					'UNRECOGNIZED_OBJECT_FORMAT',
				);
			}

			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(' << idCount', 0x04a181f8, 'TRUNCATED_INST_COUNT');
			}
			const count = readU32LE(data, p);
			p += 4;

			const { refs, nextPos } = readReferents(data, p, count);
			p = nextPos;

			let serviceMarkers: number[] | null = null;
			if (objectFormat === 1) {
				if (p + count > data.byteLength) {
					throw new RobloxPlaceOpenError(
						` << isServiceRooted ${data.byteLength - p}/${count}`,
						0x04a18218,
						'TRUNCATED_SERVICE_MARKERS',
					);
				}
				serviceMarkers = Array.from(data.subarray(p, p + count));
				p += count;
			}

			const cls: PlaceClassRecord = {
				classId,
				className,
				objectFormat,
				isService: objectFormat === 1,
				instanceCount: count,
				referents: Array.from(refs),
				serviceMarkers,
				properties: [],
			};
			classesById.set(classId, cls);

			for (let i = 0; i < count; i++) {
				const ref = refs[i]!;
				instancesByRef.set(ref, {
					referent: ref,
					classId,
					className,
					name: null,
					parent: -1,
					children: [],
					propCount: 0,
					isService: objectFormat === 1 && serviceMarkers?.[i] === 1,
				});
			}
		} else if (tag === 'PROP') {
			// Mirrors 0x0158781e -> SerializerBinary::readProp (0x01586e70 -> 0x0158ab80).
			let p = 0;
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(
					` << chunk#${chunkIndex}[PROP], typeIndex`,
					0x04a18570,
					'TRUNCATED_PROP_TYPE_INDEX',
				);
			}
			const classId = readU32LE(data, p);
			p += 4;
			if (classId >= classCount) {
				throw new RobloxPlaceOpenError(
					`chunk#${chunkIndex}[PROP], type index ${classId} out of bounds ${classCount}`,
					0x04a18590,
					'TYPE_INDEX_OUT_OF_BOUNDS',
				);
			}
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(' << property name', 0x04a18340, 'TRUNCATED_PROP_NAME');
			}
			const propNameLen = readU32LE(data, p);
			p += 4;
			if (p + propNameLen + 1 > data.byteLength) {
				throw new RobloxPlaceOpenError(' << property name', 0x04a18340, 'TRUNCATED_PROP_NAME');
			}
			const propName = utf8Decoder.decode(data.subarray(p, p + propNameLen));
			p += propNameLen;
			const typeId = data[p++]!;
			const typeName = ROBLOX_PROP_TYPE_NAMES[typeId] ?? `Unknown(0x${typeId.toString(16)})`;

			const cls = classesById.get(classId);
			if (cls) {
				cls.properties.push({
					name: propName,
					typeId,
					typeName,
					payloadBytes: data.byteLength - p,
				});
				for (const ref of cls.referents) {
					const inst = instancesByRef.get(ref);
					if (inst) inst.propCount++;
				}
				if (propName === 'Name' && typeId === 0x01) {
					let sp = p;
					for (let i = 0; i < cls.referents.length; i++) {
						if (sp + 4 > data.byteLength) break;
						const sLen = readU32LE(data, sp);
						sp += 4;
						if (sp + sLen > data.byteLength) break;
						const val = utf8Decoder.decode(data.subarray(sp, sp + sLen));
						sp += sLen;
						const inst = instancesByRef.get(cls.referents[i]!);
						if (inst) inst.name = val;
					}
				}
			}
		} else if (tag === 'PRNT') {
			// Mirrors 0x01587915 -> SerializerBinary::readPrnt (0x015869c0 -> 0x0214e0b0).
			let p = 0;
			if (p + 1 > data.byteLength) {
				throw new RobloxPlaceOpenError(' << format', 0x04a181b8, 'TRUNCATED_PRNT_FORMAT');
			}
			const format = data[p++]!;
			if (format !== 0) {
				throw new RobloxPlaceOpenError(
					`Unrecognized parent link format ${format} (expected 0)`,
					0x04a1837c,
					'UNRECOGNIZED_PRNT_FORMAT',
				);
			}
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(' << linkCount', 0x04a183b0, 'TRUNCATED_PRNT_COUNT');
			}
			const linkCount = readU32LE(data, p);
			p += 4;
			const childRes = readReferents(data, p, linkCount);
			p = childRes.nextPos;
			const parentRes = readReferents(data, p, linkCount);
			p = parentRes.nextPos;

			prntOrder = [];
			for (let i = 0; i < linkCount; i++) {
				const childId = childRes.refs[i]!;
				const parentId = parentRes.refs[i]!;
				const child = instancesByRef.get(childId);
				if (!child) {
					throw new RobloxPlaceOpenError(
						`Invalid object id ${childId}/${instanceCount} while deserializing parents, ${i}/${linkCount}`,
						0x04a183e8,
						'INVALID_PRNT_OBJECT_ID',
					);
				}
				if (parentId !== -1 && !instancesByRef.has(parentId)) {
					throw new RobloxPlaceOpenError(
						`Invalid parent id ${parentId}/${instanceCount} while deserializing parents, ${i}/${linkCount}`,
						0x04a18428,
						'INVALID_PRNT_PARENT_ID',
					);
				}
				child.parent = parentId;
				if (parentId !== -1) {
					instancesByRef.get(parentId)!.children.push(childId);
				}
				prntOrder.push([childId, parentId]);
			}
		} else if (tag === 'META') {
			// Mirrors 0x015879d0 -> SerializerBinary::readMeta (0x01586650).
			let p = 0;
			if (p + 4 <= data.byteLength) {
				const entryCount = readU32LE(data, p);
				p += 4;
				for (let i = 0; i < entryCount; i++) {
					const kLen = readU32LE(data, p);
					p += 4;
					const key = utf8Decoder.decode(data.subarray(p, p + kLen));
					p += kLen;
					const vLen = readU32LE(data, p);
					p += 4;
					const val = utf8Decoder.decode(data.subarray(p, p + vLen));
					p += vLen;
					meta[key] = val;
				}
			}
		} else if (tag === 'SSTR') {
			// Mirrors inline SSTR handler (0x01587af0).
			if (hasSstr) {
				throw new RobloxPlaceOpenError(
					`chunk#${chunkIndex}[SSTR], unexpected second shared strings chunk`,
					0x04a186e0,
					'DUPLICATE_SSTR',
				);
			}
			hasSstr = true;
			let p = 0;
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(
					` << chunk#${chunkIndex}[SSTR], version`,
					0x04a18718,
					'TRUNCATED_SSTR_VERSION',
				);
			}
			const sstrVersion = readU32LE(data, p);
			p += 4;
			if (sstrVersion !== 0) {
				throw new RobloxPlaceOpenError(
					`chunk#${chunkIndex}[SSTR], unknown shared string dictionary version: ${sstrVersion}`,
					0x04a18734,
					'UNKNOWN_SSTR_VERSION',
				);
			}
			if (p + 4 > data.byteLength) {
				throw new RobloxPlaceOpenError(
					` << chunk#${chunkIndex}[SSTR], count`,
					0x04a18774,
					'TRUNCATED_SSTR_COUNT',
				);
			}
			const count = readU32LE(data, p);
			p += 4;
			for (let i = 0; i < count; i++) {
				if (p + 16 > data.byteLength) {
					throw new RobloxPlaceOpenError(
						` << chunk#${chunkIndex}[SSTR], shared string md5 ${i}/${count}`,
						0x04a18790,
						'TRUNCATED_SSTR_MD5',
					);
				}
				const md5Hex = toHex(data.subarray(p, p + 16));
				p += 16;
				if (p + 4 > data.byteLength) {
					throw new RobloxPlaceOpenError(
						` << chunk#${chunkIndex}[SSTR], shared string value ${i}/${count}`,
						0x04a187bc,
						'TRUNCATED_SSTR_VALUE',
					);
				}
				const len = readU32LE(data, p);
				p += 4;
				if (p + len > data.byteLength) {
					throw new RobloxPlaceOpenError(
						` << chunk#${chunkIndex}[SSTR], shared string value ${i}/${count}`,
						0x04a187bc,
						'TRUNCATED_SSTR_VALUE',
					);
				}
				sharedStrings.push({
					index: i,
					version: sstrVersion,
					md5Hex,
					length: len,
					data: data.slice(p, p + len),
				});
				p += len;
			}
		} else if (tag === 'SIGN') {
			// Mirrors 0x01587d8d -> SerializerBinary::readSign (0x01587010).
			if (hasSign) {
				throw new RobloxPlaceOpenError(
					`chunk#${chunkIndex}[SIGN], unexpected second signatures chunk`,
					0x04a187ec,
					'DUPLICATE_SIGN',
				);
			}
			hasSign = true;
			if ((flags & ROBLOX_DESERIALIZE_FLAG_PARSE_SIGN) !== 0 && options.collectSigningInfo) {
				signingInfo = readSignChunk(data, chunkOffset, pos);
			}
		} else if (tag === 'END\0') {
			// Mirrors 0x01587e40 -> 0x01588d83 -> 0x015852a0.
			sawEnd = true;
			break;
		}
		// Unknown tags fall through (0x01587e4c) and increment chunkIndex.
		chunkIndex++;
	}

	// Mirrors EOF check without END\0 at 0x01587e66 -> 0x01587e75.
	if (!sawEnd) {
		throw new RobloxPlaceOpenError(
			`Unexpected end of file after reading ${chunkIndex} chunks`,
			0x04a18840,
			'UNEXPECTED_EOF',
		);
	}

	const roots: PlaceInstanceNode[] = [];
	for (const [childId, parentId] of prntOrder) {
		if (parentId === -1) {
			const node = instancesByRef.get(childId);
			if (node) roots.push(node);
		}
	}

	return {
		format: 'binary',
		fileSize: buf.byteLength,
		bytesConsumed: pos,
		header: {
			magic: '<roblox!',
			signatureHex: toHex(buf.subarray(8, 14)),
			version,
			classCount,
			instanceCount,
		},
		meta,
		sharedStrings,
		hasSign,
		signingInfo,
		chunks,
		classes: Array.from(classesById.values()),
		instances: Array.from(instancesByRef.values()),
		roots,
	};
}

// Mirrors SerializerPugi::deserializeImpl (0x016fe030) for XML .rbxlx / .rbxmx files.
export function deserializeXmlPlace(buf: Uint8Array): PlaceDocument {
	const text = utf8Decoder.decode(buf);
	const trimmed = text.trim();
	if (!trimmed.startsWith('<') || !/<roblox\b/i.test(trimmed) || !/<\/roblox\s*>/i.test(trimmed)) {
		throw new RobloxPlaceOpenError(
			'SerializerPugi::deserializeImpl ill-formed XML.',
			0x04a39c3c,
			'ILL_FORMED_XML',
		);
	}

	const meta: Record<string, string> = {};
	const metaRe = /<Meta\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/Meta>/gi;
	let m: RegExpExecArray | null;
	while ((m = metaRe.exec(trimmed)) !== null) {
		meta[m[1]!] = m[2]!;
	}

	const classesByName = new Map<string, PlaceClassRecord>();
	const instances: PlaceInstanceNode[] = [];
	const roots: PlaceInstanceNode[] = [];
	const parentStack: number[] = [];

	// Walk <Item ...> and </Item> tags in document order.
	const tokenRe = /<Item\s+[^>]*class="([^"]+)"[^>]*>|<\/Item>|<string\s+name="Name"[^>]*>([\s\S]*?)<\/string>/gi;
	let nextClassId = 0;
	let nextRef = 0;

	while ((m = tokenRe.exec(trimmed)) !== null) {
		const full = m[0]!;
		if (full.startsWith('<Item')) {
			const className = m[1]!;
			let cls = classesByName.get(className);
			if (!cls) {
				cls = {
					classId: nextClassId++,
					className,
					objectFormat: 0,
					isService: false,
					instanceCount: 0,
					referents: [],
					serviceMarkers: null,
					properties: [],
				};
				classesByName.set(className, cls);
			}
			const referent = nextRef++;
			const parentRef = parentStack.length > 0 ? parentStack[parentStack.length - 1]! : -1;
			const node: PlaceInstanceNode = {
				referent,
				classId: cls.classId,
				className,
				name: null,
				parent: parentRef,
				children: [],
				propCount: 0,
				isService: false,
			};
			cls.referents.push(referent);
			cls.instanceCount++;
			instances.push(node);
			if (parentRef === -1) {
				roots.push(node);
			} else {
				instances[parentRef]!.children.push(referent);
			}
			parentStack.push(referent);
		} else if (full === '</Item>') {
			if (parentStack.length === 0) {
				throw new RobloxPlaceOpenError(
					'SerializerPugi::deserializeImpl ill-formed XML.',
					0x04a39c3c,
					'ILL_FORMED_XML',
				);
			}
			parentStack.pop();
		} else if (m[2] !== undefined && parentStack.length > 0) {
			const cur = instances[parentStack[parentStack.length - 1]!]!;
			if (cur.name === null) {
				cur.name = m[2]!;
			}
			cur.propCount++;
		}
	}

	if (parentStack.length !== 0) {
		throw new RobloxPlaceOpenError(
			'SerializerPugi::deserializeImpl ill-formed XML.',
			0x04a39c3c,
			'ILL_FORMED_XML',
		);
	}

	return {
		format: 'xml',
		fileSize: buf.byteLength,
		bytesConsumed: buf.byteLength,
		header: null,
		meta,
		sharedStrings: [],
		hasSign: false,
		signingInfo: null,
		chunks: [],
		classes: Array.from(classesByName.values()),
		instances,
		roots,
	};
}

// Unified entry point mirroring Serializer::load (0x01665ef0).
export function openRobloxPlaceBytes(
	bytes: Uint8Array,
	options: PlaceOpenOptions = {},
): PlaceDocument {
	const format = detectPlaceFormat(bytes, options);
	if (format === 'binary') {
		return deserializeBinaryPlace(bytes, options);
	}
	return deserializeXmlPlace(bytes);
}

export interface GuestFileDialogFilterLike {
	name: string;
	patterns: string[];
}

export interface GuestFileDialogRequestLike {
	mode: 'open' | 'save';
	title: string;
	filters: GuestFileDialogFilterLike[];
	defaultFile: string;
	defaultExt: string;
	initialDir: string;
}

// Recognizes the QFileDialog / GetOpenFileNameW call emitted by RobloxMainWindow::fileOpen (0x00ec15f0).
export function isStudioPlaceOpenDialog(req: GuestFileDialogRequestLike): boolean {
	if (req.mode !== 'open') return false;
	for (const f of req.filters) {
		for (const p of f.patterns) {
			const lower = p.trim().toLowerCase();
			if (lower === '*.rbxl' || lower === '*.rbxlx' || lower.includes('*.rbxl')) {
				return true;
			}
		}
	}
	return false;
}

export interface StudioPlaceOpenHandlerOptions extends PlaceOpenOptions {
	readGuestFile: (guestPath: string) => Promise<Uint8Array | null> | Uint8Array | null;
	onPlaceParsed?: (guestPath: string, doc: PlaceDocument, rawBytes: Uint8Array) => Promise<void> | void;
	onPlaceError?: (guestPath: string, err: Error) => void;
}

// Host-side hook for wiring guest RobloxMainWindow::fileOpen (0x00ec15f0) / GetOpenFileNameW
// selection to the real place parser without modifying win32Runner.ts or win32Hle.ts directly.
export function createGuestPlaceOpenHandler(options: StudioPlaceOpenHandlerOptions): {
	handleSelectedPath: (guestPath: string) => Promise<PlaceDocument | null>;
} {
	return {
		async handleSelectedPath(guestPath: string): Promise<PlaceDocument | null> {
			if (!guestPath || isRobloxProjectPath(guestPath)) {
				return null;
			}
			try {
				const raw = await options.readGuestFile(guestPath);
				if (!raw) {
					throw new RobloxPlaceOpenError(
						'Studio.App.MainWindow.UnableToOpenDeletedFile1',
						0x03f6fba4,
						'FILE_NOT_FOUND',
					);
				}
				const doc = openRobloxPlaceBytes(raw, options);
				if (options.onPlaceParsed) {
					await options.onPlaceParsed(guestPath, doc, raw);
				}
				return doc;
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				if (options.onPlaceError) {
					options.onPlaceError(guestPath, error);
				}
				throw error;
			}
		},
	};
}
