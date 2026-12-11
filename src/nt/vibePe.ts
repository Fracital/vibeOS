// TypeScript side of the vibe-pe wasm32 module (rust/crates/vibe-pe, src/wasm.rs).
// The module has no imports and exports a plain C ABI over its linear memory: the caller
// copies file bytes into a buffer from vibe_pe_alloc, calls vibe_pe_parse, and reads the
// JSON result at vibe_pe_result_ptr. Build it with
//   cargo build --manifest-path rust/Cargo.toml -p vibe-pe --release --target wasm32-unknown-unknown
// (output: $CARGO_TARGET_DIR/wasm32-unknown-unknown/release/vibe_pe.wasm). Nothing in the
// loader calls this yet; src/nt/pe.ts and src/nt/win16/neLoader.ts stay authoritative
// until tooling/vibe-pe-diff.mjs shows identical results on the catalog.

export const VIBE_PE_DEFAULT_URL = '/wasm/vibe_pe.wasm';

// directory selection bits for vibe_pe_parse (rust/crates/vibe-pe/src/wasm.rs, mod flags)
export const VibePeFlags = {
	IMPORTS: 1 << 0,
	EXPORTS: 1 << 1,
	RELOCATIONS: 1 << 2,
	TLS: 1 << 3,
	LOAD_CONFIG: 1 << 4,
	EXCEPTIONS: 1 << 5,
	UNWIND: 1 << 6,
	DEBUG: 1 << 7,
	CLR: 1 << 8,
	RESOURCES: 1 << 9,
	SECURITY: 1 << 10,
	RICH: 1 << 11,
	DECODE_RESOURCES: 1 << 16,
	NE_RELOCATIONS: 1 << 17,
} as const;

// what the PE loader needs to map and link an image, plus NE relocations
export const VIBE_PE_LOADER_FLAGS =
	VibePeFlags.IMPORTS |
	VibePeFlags.EXPORTS |
	VibePeFlags.RELOCATIONS |
	VibePeFlags.TLS |
	VibePeFlags.LOAD_CONFIG |
	VibePeFlags.CLR |
	VibePeFlags.RESOURCES |
	VibePeFlags.NE_RELOCATIONS;

export const VIBE_PE_ALL_FLAGS = 0x0fff | VibePeFlags.NE_RELOCATIONS;

export type VibePeFormat = 'unknown' | 'mz' | 'ne' | 'le' | 'lx' | 'pe';
const FORMATS: VibePeFormat[] = ['unknown', 'mz', 'ne', 'le', 'lx', 'pe'];

// 64-bit fields arrive as "0x..." strings so they survive JSON.parse without rounding
export type Hex64 = string;

export interface VibePeError {
	error: { kind: string; message: string };
}

export interface VibePeImportFunction {
	name?: string | null;
	hint?: number;
	ordinal?: number;
	iatRva: number;
}

export interface VibePeImportDll {
	dllName: string;
	originalFirstThunk: number;
	timeDateStamp: number;
	forwarderChain: number;
	firstThunk: number;
	truncated: boolean;
	functions: VibePeImportFunction[];
}

export interface VibePeSection {
	name: string;
	virtualSize: number;
	virtualAddress: number;
	sizeOfRawData: number;
	pointerToRawData: number;
	pointerToRelocations: number;
	pointerToLinenumbers: number;
	numberOfRelocations: number;
	numberOfLinenumbers: number;
	characteristics: number;
}

export interface VibePeExports {
	dllName: string;
	ordinalBase: number;
	numberOfFunctions: number;
	numberOfNames: number;
	functions: { ordinal: number; rva: number; forwarder?: string }[];
	// [name, biased ordinal]
	names: [string, number][];
}

export interface VibePeResource {
	index: number;
	type: number | string;
	name: number | string;
	lang: number;
	dataRva: number;
	size: number;
	codePage: number;
	decoded?: VibePeDecodedResource;
}

export interface VibePeImage {
	format: 'pe';
	eLfanew: number;
	machine: number;
	machineName: string;
	numberOfSections: number;
	timeDateStamp: number;
	characteristics: number;
	isDll: boolean;
	isExecutable: boolean;
	isPe32Plus: boolean;
	entryPointRva: number;
	imageBase: Hex64;
	sectionAlignment: number;
	fileAlignment: number;
	majorOsVersion: number;
	minorOsVersion: number;
	majorSubsystemVersion: number;
	minorSubsystemVersion: number;
	sizeOfImage: number;
	sizeOfHeaders: number;
	checkSum: number;
	subsystem: number;
	dllCharacteristics: number;
	dataDirectories: { virtualAddress: number; size: number }[];
	sections: VibePeSection[];
	imports?: VibePeImportDll[];
	delayImports?: (VibePeImportDll & { attributes: number; rvaBased: boolean; iatRva: number; intRva: number })[];
	boundImports?: { name: string; timeDateStamp: number; forwarders: { name: string; timeDateStamp: number }[] }[];
	exports?: VibePeExports;
	relocations?: { blocks: number; entries: number; pages: [number, number[]][] };
	tls?: {
		startAddressOfRawData: Hex64;
		endAddressOfRawData: Hex64;
		addressOfIndex: Hex64;
		addressOfCallbacks: Hex64;
		sizeOfZeroFill: number;
		characteristics: number;
		callbacks: Hex64[];
		callbacksTruncated: boolean;
	};
	loadConfig?: { size: number; fields: Record<string, Hex64>; guardFlags: number; seHandlers: number[]; guardCfFunctions: number[] };
	hybrid?: string;
	exceptions?: { format?: string; functions: [number, number, number][]; unwind: unknown[] };
	debug?: { type: number; typeName: string; codeview?: { signature: string; guid: string; age: number; pdbPath: string } }[];
	clr?: { flags: number; entryPoint: number; metadataVersion?: string; streams: { name: string; offset: number; size: number }[] };
	resources?: VibePeResource[];
	security?: { offset: number; size: number; truncated: boolean; authenticode: boolean };
	overlay?: { offset: number; size: number };
	anomalies: string[];
}

export interface VibeNeImage {
	format: 'ne';
	header: Record<string, number | boolean>;
	moduleName: string;
	description: string;
	segments: {
		index: number;
		sectorOffset: number;
		fileOffset: number;
		dataLength: number;
		flags: number;
		minAllocSize: number;
		dataPresent: boolean;
		relocationCount: number;
		relocations?: Record<string, number | boolean | string>[];
	}[];
	entries: { ordinal: number; kind: 'fixed' | 'movable' | 'constant'; flags: number; segmentNumber: number; offset: number }[];
	residentNames: { name: string; ordinal: number }[];
	nonResidentNames: { name: string; ordinal: number }[];
	moduleRefs: string[];
	resourceAlignShift: number;
	resources: {
		typeId: number | string;
		entries: { id: number | string; fileOffset: number; length: number; flags: number; dataPresent: boolean; decoded?: VibePeDecodedResource }[];
	}[];
}

export interface VibeMzImage {
	format: 'mz';
	imageOffset: number;
	imageSize: number;
	// [segment, offset]
	relocations: [number, number][];
}

export interface VibeLeImage {
	format: 'le' | 'lx';
	moduleName: string;
	description: string;
	importModules: string[];
}

export type VibePeDecodedResource = { kind: string } & Record<string, unknown>;

export type VibePeResult = VibePeImage | VibeNeImage | VibeMzImage | VibeLeImage | VibePeError;

interface VibePeAbi {
	memory: WebAssembly.Memory;
	vibe_pe_alloc(len: number): number;
	vibe_pe_free(ptr: number, len: number): void;
	vibe_pe_detect(ptr: number, len: number): number;
	vibe_pe_parse(ptr: number, len: number, flags: number): number;
	vibe_pe_decode_resource(ptr: number, len: number, typeId: number, nameId: number, ne: number): number;
	vibe_pe_result_ptr(): number;
}

// the Rust encoder emits pure ASCII JSON (\u escapes for everything else)
const decoder = new TextDecoder('latin1');

export class VibePe {
	private module: WebAssembly.Module;
	private exports: VibePeAbi;

	private constructor(module: WebAssembly.Module) {
		this.module = module;
		this.exports = this.instantiate();
	}

	static async load(source: BufferSource | string | URL = VIBE_PE_DEFAULT_URL): Promise<VibePe> {
		let bytes: BufferSource;
		if (typeof source === 'string' || source instanceof URL) {
			const res = await fetch(source);
			if (!res.ok) throw new Error(`vibe-pe: ${source} returned ${res.status}`);
			bytes = await res.arrayBuffer();
		} else {
			bytes = source;
		}
		return new VibePe(await WebAssembly.compile(bytes));
	}

	static fromModule(module: WebAssembly.Module): VibePe {
		return new VibePe(module);
	}

	private instantiate(): VibePeAbi {
		return new WebAssembly.Instance(this.module, {}).exports as unknown as VibePeAbi;
	}

	// a trap (a Rust panic compiles to unreachable) leaves the instance unusable, so the
	// next call gets a fresh one
	private call<T>(data: Uint8Array, run: (ex: VibePeAbi, ptr: number) => T): T {
		const ex = this.exports;
		const ptr = ex.vibe_pe_alloc(data.length);
		new Uint8Array(ex.memory.buffer, ptr, data.length).set(data);
		try {
			return run(ex, ptr);
		} catch (err) {
			this.exports = this.instantiate();
			throw err;
		} finally {
			if (this.exports === ex) ex.vibe_pe_free(ptr, data.length);
		}
	}

	private result(ex: VibePeAbi, len: number): string {
		return decoder.decode(new Uint8Array(ex.memory.buffer, ex.vibe_pe_result_ptr(), len));
	}

	detect(data: Uint8Array): VibePeFormat {
		return this.call(data, (ex, ptr) => FORMATS[ex.vibe_pe_detect(ptr, data.length)] ?? 'unknown');
	}

	parseJson(data: Uint8Array, flags = VIBE_PE_ALL_FLAGS): string {
		return this.call(data, (ex, ptr) => this.result(ex, ex.vibe_pe_parse(ptr, data.length, flags >>> 0)));
	}

	parse(data: Uint8Array, flags = VIBE_PE_ALL_FLAGS): VibePeResult {
		return JSON.parse(this.parseJson(data, flags)) as VibePeResult;
	}

	// decodes one resource leaf; nameId is the integer resource name (the block number for
	// RT_STRING), or null for a named resource
	decodeResource(data: Uint8Array, typeId: number, nameId: number | null, ne = false): VibePeDecodedResource | null {
		const json = this.call(data, (ex, ptr) =>
			this.result(ex, ex.vibe_pe_decode_resource(ptr, data.length, typeId >>> 0, nameId == null ? 0xffffffff : nameId >>> 0, ne ? 1 : 0)),
		);
		return JSON.parse(json) as VibePeDecodedResource | null;
	}
}

export function isVibePeError(r: VibePeResult): r is VibePeError {
	return 'error' in r;
}
