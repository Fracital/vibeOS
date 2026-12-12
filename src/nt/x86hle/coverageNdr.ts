// rpcrt4.dll NDR 2.0 engine: buffer sizing, marshalling, unmarshalling and freeing of the type
// format string types (pointers, simple structs, conformant and fixed arrays, conformant
// strings), the COM proxy and stub plumbing over IRpcChannelBuffer, and the /Oi server
// interpreter (NdrServerCall).
//
// Every routine works on the caller's MIDL_STUB_MESSAGE in guest memory, so the MIDL-generated
// /Os stubs that call these exports one by one and the interpreter below share one state.
// Allocation and freeing go through the stub message's pfnAllocate and pfnFree. Failures are
// raised the way the runtime raises them: RpcRaiseException with the RPC status or HRESULT.
//
// Types outside this set (complex structs and arrays, unions, varying arrays, transmit_as,
// user_marshal, interface pointers, context handles) raise RPC_S_INTERNAL_ERROR.

import { CoverageCall, def } from './apiCoverageCore';

const RPC = 'rpcrt4.dll';

const RPC_S_OUT_OF_MEMORY = 14;
const RPC_X_INVALID_BOUND = 1734;
const RPC_S_INTERNAL_ERROR = 1766;
const RPC_X_NULL_REF_POINTER = 1780;
const RPC_X_ENUM_VALUE_OUT_OF_RANGE = 1781;
const RPC_X_BAD_STUB_DATA = 1783;
const RPC_X_WRONG_STUB_VERSION = 1829;
const CO_E_OBJNOTCONNECTED = 0x8004_01fd;
const RPC_E_FAULT = 0x8001_0104;

// NDR version 6.0, the newest stub descriptor this engine accepts
const NDR_VERSION = 0x0006_0000;
const NDR_LOCAL_DATA_REPRESENTATION = 0x10;
const RPC_FLAGS_VALID_BIT = 0x8000;
const RPC_BUFFER_PARTIAL = 0x2000;
const MSHCTX_DIFFERENTMACHINE = 2;

// PROXY_PHASE
const PROXY_GETBUFFER = 1;
const PROXY_MARSHAL = 2;
const PROXY_SENDRECEIVE = 3;
const PROXY_UNMARSHAL = 4;

// format characters
const FC_BYTE = 0x01;
const FC_CHAR = 0x02;
const FC_SMALL = 0x03;
const FC_USMALL = 0x04;
const FC_WCHAR = 0x05;
const FC_SHORT = 0x06;
const FC_USHORT = 0x07;
const FC_LONG = 0x08;
const FC_ULONG = 0x09;
const FC_HYPER = 0x0b;
const FC_ENUM16 = 0x0d;
const FC_ENUM32 = 0x0e;
const FC_IGNORE = 0x0f;
const FC_ERROR_STATUS_T = 0x10;
const FC_RP = 0x11;
const FC_UP = 0x12;
const FC_OP = 0x13;
const FC_FP = 0x14;
const FC_STRUCT = 0x15;
const FC_PSTRUCT = 0x16;
const FC_BOGUS_STRUCT = 0x1a;
const FC_CARRAY = 0x1b;
const FC_SMFARRAY = 0x1d;
const FC_LGFARRAY = 0x1e;
const FC_BOGUS_ARRAY = 0x21;
const FC_C_CSTRING = 0x22;
const FC_C_BSTRING = 0x23;
const FC_C_SSTRING = 0x24;
const FC_C_WSTRING = 0x25;
const FC_WSTRING = 0x29;
const FC_ENCAPSULATED_UNION = 0x2a;
const FC_NON_ENCAPSULATED_UNION = 0x2b;
const FC_TRANSMIT_AS = 0x2d;
const FC_REPRESENT_AS = 0x2e;
const FC_BIND_CONTEXT = 0x30;
const FC_BIND_GENERIC = 0x31;
const FC_BIND_PRIMITIVE = 0x32;
const FC_STRING_SIZED = 0x44;
const FC_NO_REPEAT = 0x46;
const FC_FIXED_REPEAT = 0x47;
const FC_VARIABLE_REPEAT = 0x48;
const FC_VARIABLE_OFFSET = 0x4a;
const FC_PP = 0x4b;
const FC_IN_PARAM = 0x4d;
const FC_IN_PARAM_BASETYPE = 0x4e;
const FC_IN_PARAM_NO_FREE_INST = 0x4f;
const FC_IN_OUT_PARAM = 0x50;
const FC_OUT_PARAM = 0x51;
const FC_RETURN_PARAM = 0x52;
const FC_RETURN_PARAM_BASETYPE = 0x53;
const FC_DEREFERENCE = 0x54;
const FC_DIV_2 = 0x55;
const FC_MULT_2 = 0x56;
const FC_ADD_1 = 0x57;
const FC_SUB_1 = 0x58;
const FC_CALLBACK = 0x59;
const FC_END = 0x5b;
const FC_HARD_STRUCT = 0xb1;
const FC_USER_MARSHAL = 0xb4;

// conformance description kinds (high nibble of its first byte)
const FC_NORMAL_CONFORMANCE = 0x00;
const FC_POINTER_CONFORMANCE = 0x10;
const FC_TOP_LEVEL_CONFORMANCE = 0x20;
const FC_CONSTANT_CONFORMANCE = 0x40;
const FC_TOP_LEVEL_MULTID_CONFORMANCE = 0x80;

// pointer attributes
const FC_ALLOCATE_ALL_NODES = 0x01;
const FC_DONT_FREE = 0x02;
const FC_ALLOCED_ON_STACK = 0x04;
const FC_SIMPLE_POINTER = 0x08;
const FC_POINTER_DEREF = 0x10;

// uFlags
const SKIP_REF_CHECK_FLAG = 0x40;
const CONF_FLAGS_STANDALONE_MASK = ~0x0d & 0xff;

// Oi procedure flags
const Oi_HAS_RPCFLAGS = 0x08;
const HANDLE_PARAM_IS_VIA_PTR = 0x80;

// MIDL_STUB_MESSAGE (x86 layout, 0xdc bytes)
const SM = {
	RpcMsg: 0x00,
	Buffer: 0x04,
	BufferStart: 0x08,
	BufferEnd: 0x0c,
	BufferMark: 0x10,
	BufferLength: 0x14,
	MemorySize: 0x18,
	Memory: 0x1c,
	IsClient: 0x20,
	ReuseBuffer: 0x24,
	pAllocAllNodesContext: 0x28,
	pPointerQueueState: 0x2c,
	IgnoreEmbeddedPointers: 0x30,
	PointerBufferMark: 0x34,
	fBufferValid: 0x38,
	uFlags: 0x39,
	MaxCount: 0x3c,
	Offset: 0x40,
	ActualCount: 0x44,
	pfnAllocate: 0x48,
	pfnFree: 0x4c,
	StackTop: 0x50,
	StubDesc: 0x60,
	FullPtrXlatTables: 0x64,
	FullPtrRefId: 0x68,
	PointerLength: 0x6c,
	// fInDontFree:1, fDontCallFreeInst:1, fInOnlyParam:1, fHasReturn:1, fHasExtensions:1,
	// fHasNewCorrDesc:1, fUnused:10, fUnused2:16
	Bits: 0x70,
	dwDestContext: 0x74,
	pvDestContext: 0x78,
	ParamNumber: 0x80,
	pRpcChannelBuffer: 0x84,
	pArrayInfo: 0x88,
	SizePtrCountArray: 0x8c,
	dwStubPhase: 0x9c,
	LowStackMark: 0xa0,
	pAsyncMsg: 0xa4,
	pCorrInfo: 0xa8,
	pCorrMemory: 0xac,
	pMemoryList: 0xb0,
	pCSInfo: 0xb4,
	size: 0xdc,
} as const;
const BIT_IN_DONT_FREE = 0x01;
const BIT_DONT_CALL_FREE_INST = 0x02;
const BIT_HAS_RETURN = 0x08;
const BIT_HAS_NEW_CORR_DESC = 0x20;

// RPC_MESSAGE: Handle, DataRepresentation, Buffer, BufferLength, ProcNum, TransferSyntax,
// RpcInterfaceInformation, ReservedForRuntime, ManagerEpv, ImportContext, RpcFlags
const MSG_HANDLE = 0x00;
const MSG_DATAREP = 0x04;
const MSG_BUFFER = 0x08;
const MSG_LENGTH = 0x0c;
const MSG_PROCNUM = 0x10;
const MSG_IFINFO = 0x18;
const MSG_EPV = 0x20;
const MSG_FLAGS = 0x28;

// MIDL_STUB_DESC: RpcInterfaceInformation, pfnAllocate, pfnFree, handle info, rundowns,
// generic binding pairs, apfnExprEval (+0x18), xmit quintuples, pFormatTypes (+0x20),
// fCheckBounds, Version (+0x28)
const DESC_IFINFO = 0x00;
const DESC_ALLOC = 0x04;
const DESC_FREE = 0x08;
const DESC_EXPR_EVAL = 0x18;
const DESC_FORMAT_TYPES = 0x20;
const DESC_VERSION = 0x28;

// IRpcChannelBuffer and IRpcStubBuffer slots
const CH_ADDREF = 1;
const CH_RELEASE = 2;
const CH_GETBUFFER = 3;
const CH_SENDRECEIVE = 4;
const CH_FREEBUFFER = 5;
const CH_GETDESTCTX = 6;
const STUB_INVOKE = 5;

class NdrRaise extends Error {
	readonly status: number;
	constructor(status: number) {
		super(`NDR exception 0x${(status >>> 0).toString(16)}`);
		this.status = status >>> 0;
	}
}
const raise = (status: number): never => {
	throw new NdrRaise(status);
};

const failed = (hr: number): boolean => hr >>> 0 >= 0x8000_0000;
const isBasicPointer = (fc: number): boolean => fc >= FC_RP && fc <= FC_FP;
const isByValue = (fc: number): boolean =>
	(fc >= FC_STRUCT && fc <= FC_BOGUS_STRUCT) ||
	fc === FC_HARD_STRUCT ||
	fc === FC_ENCAPSULATED_UNION ||
	fc === FC_NON_ENCAPSULATED_UNION ||
	fc === FC_TRANSMIT_AS ||
	fc === FC_REPRESENT_AS ||
	fc === FC_USER_MARSHAL;
const isArrayOrString = (fc: number): boolean => fc >= FC_CARRAY && fc <= FC_WSTRING;
const isCString = (fc: number): boolean => fc >= FC_C_CSTRING && fc <= FC_C_WSTRING;

// wire size (also its alignment) and memory size of the simple types
const SIMPLE_WIRE = [0, 1, 1, 1, 1, 2, 2, 2, 4, 4, 4, 8, 8, 2, 4, 0, 4];
const SIMPLE_MEM = [0, 1, 1, 1, 1, 2, 2, 2, 4, 4, 4, 8, 8, 4, 4, 4, 4];
const simpleWire = (fc: number): number => (fc > 0 && fc <= FC_ERROR_STATUS_T ? SIMPLE_WIRE[fc] : raise(RPC_S_INTERNAL_ERROR));
const simpleMem = (fc: number): number => (fc > 0 && fc <= FC_ERROR_STATUS_T ? SIMPLE_MEM[fc] : raise(RPC_S_INTERNAL_ERROR));

const align = (v: number, mask: number): number => ((v + mask) & ~mask) >>> 0;

// per-call pointer state the stub message has no room for: the unique pointer referent id
// counter and the full pointer translation tables, keyed by stub message address
interface PtrState {
	nextId: number;
	fullIds: Map<number, number>;
	fullMarshalled: Set<number>;
	fullSized: Set<number>;
	fullFreed: Set<number>;
	fullRefs: Map<number, number>;
}
const PTR_STATES = new WeakMap<object, Map<number, PtrState>>();
const newPtrState = (): PtrState => ({
	nextId: 0x2_0000,
	fullIds: new Map(),
	fullMarshalled: new Set(),
	fullSized: new Set(),
	fullFreed: new Set(),
	fullRefs: new Map(),
});
const ptrState = (c: CoverageCall, sm: number): PtrState => {
	let m = PTR_STATES.get(c.host);
	if (!m) PTR_STATES.set(c.host, (m = new Map()));
	let s = m.get(sm);
	if (!s) m.set(sm, (s = newPtrState()));
	return s;
};
const resetPtrState = (c: CoverageCall, sm: number): void => {
	let m = PTR_STATES.get(c.host);
	if (!m) PTR_STATES.set(c.host, (m = new Map()));
	m.set(sm, newPtrState());
};

// a guest stdcall whose stack use is not trusted: ESP comes back where it was either way
const guest = async (c: CoverageCall, fn: number, args: readonly number[]): Promise<number> => {
	const esp = c.cpu.esp >>> 0;
	try {
		return (await c.callGuest(fn, args)) >>> 0;
	} finally {
		c.cpu.esp = esp;
	}
};
const com = (c: CoverageCall, obj: number, slot: number, args: readonly number[]): Promise<number> =>
	guest(c, c.mem.readU32(c.mem.readU32(obj) + slot * 4), [obj, ...args]);

export class Ndr {
	readonly c: CoverageCall;
	readonly sm: number;
	private readonly m: CoverageCall['mem'];

	constructor(c: CoverageCall, sm: number) {
		this.c = c;
		this.sm = sm;
		this.m = c.mem;
	}

	get(off: number): number {
		return this.m.readU32(this.sm + off) >>> 0;
	}
	set(off: number, v: number): void {
		this.m.writeU32(this.sm + off, v >>> 0);
	}
	private u8(p: number): number {
		return this.m.readU8(p);
	}
	private u16(p: number): number {
		return this.m.readU16(p);
	}
	private s16(p: number): number {
		return this.m.readI16(p);
	}
	private u32(p: number): number {
		return this.m.readU32(p) >>> 0;
	}
	private get buf(): number {
		return this.get(SM.Buffer);
	}
	private set buf(v: number) {
		this.set(SM.Buffer, v);
	}
	private get isClient(): boolean {
		return this.get(SM.IsClient) !== 0;
	}
	private get uFlags(): number {
		return this.u8(this.sm + SM.uFlags);
	}
	private set uFlags(v: number) {
		this.m.writeU8(this.sm + SM.uFlags, v & 0xff);
	}
	private bit(b: number): boolean {
		return (this.get(SM.Bits) & b) !== 0;
	}
	setBit(b: number, on: boolean): void {
		const v = this.get(SM.Bits);
		this.set(SM.Bits, on ? v | b : v & ~b);
	}
	private alignBuf(mask: number): void {
		this.buf = align(this.buf, mask);
	}
	private alignLen(mask: number): void {
		this.set(SM.BufferLength, align(this.get(SM.BufferLength), mask));
	}
	private addLen(n: number): void {
		this.set(SM.BufferLength, this.get(SM.BufferLength) + n);
	}
	private checkEob(p: number, status = RPC_X_BAD_STUB_DATA): void {
		if (p >>> 0 > this.get(SM.BufferEnd) || p < 0) raise(status);
	}
	private corrIncrement(): number {
		return this.bit(BIT_HAS_NEW_CORR_DESC) ? 2 : 0;
	}
	// the type a pointer or a layout entry refers to through its 16-bit relative offset
	private target(fmtOffsetField: number): number {
		return (fmtOffsetField + this.s16(fmtOffsetField)) >>> 0;
	}
	nextId(): number {
		const s = ptrState(this.c, this.sm);
		const id = s.nextId;
		s.nextId = (s.nextId + 4) >>> 0;
		return id;
	}
	private strLen(p: number, wide: boolean): number {
		if (p === 0) raise(RPC_X_NULL_REF_POINTER);
		let n = 0;
		if (wide) while (this.u16(p + n * 2) !== 0) n++;
		else while (this.u8(p + n) !== 0) n++;
		return n;
	}

	// NdrAllocate: the stub message allocator; a NULL block raises RPC_S_OUT_OF_MEMORY
	async alloc(len: number): Promise<number> {
		const p = await guest(this.c, this.get(SM.pfnAllocate), [len >>> 0]);
		if (p === 0) raise(RPC_S_OUT_OF_MEMORY);
		return p;
	}
	async free(p: number): Promise<void> {
		await guest(this.c, this.get(SM.pfnFree), [p]);
	}

	// -----------------------------------------------------------------------
	// conformance

	private static readonly CONF_INCREMENT: Record<number, number> = {
		[FC_CARRAY]: 4,
		[FC_CARRAY + 1]: 4,
		[FC_BOGUS_ARRAY]: 4,
		[FC_C_CSTRING]: 2,
		[FC_C_BSTRING]: 2,
		[FC_C_SSTRING]: 4,
		[FC_C_WSTRING]: 2,
	};

	// NdrpComputeConformance: the size_is value for the array or sized string at fmt; also
	// stored in the stub message's MaxCount
	async conformance(pMem: number, fmt: number): Promise<number> {
		const inc = Ndr.CONF_INCREMENT[this.u8(fmt)];
		if (inc === undefined) raise(RPC_S_INTERNAL_ERROR);
		const d = fmt + inc;
		const kind = this.u8(d) & 0xf0;
		let op = this.u8(d + 1);
		if (op === FC_CALLBACK) {
			const fn = this.u32(this.u32(this.get(SM.StubDesc) + DESC_EXPR_EVAL) + this.u16(d + 2) * 4);
			const oldTop = this.get(SM.StackTop);
			if (kind !== FC_TOP_LEVEL_CONFORMANCE) {
				this.set(SM.StackTop, kind === FC_POINTER_CONFORMANCE ? this.get(SM.Memory) : pMem);
			}
			await guest(this.c, fn, [this.sm]);
			this.set(SM.StackTop, oldTop);
			return this.get(SM.MaxCount) | 0;
		}
		let pCount: number;
		if (kind === FC_NORMAL_CONFORMANCE) pCount = pMem + this.s16(d + 2);
		else {
			op &= ~0x20;
			if (kind === FC_TOP_LEVEL_CONFORMANCE) {
				// /Os stubs put the count in MaxCount themselves; /Oi passes the argument block
				const top = this.get(SM.StackTop);
				if (top === 0) return this.get(SM.MaxCount) | 0;
				pCount = top + this.u16(d + 2);
			} else if (kind === FC_POINTER_CONFORMANCE) {
				pCount = this.get(SM.Memory) + this.s16(d + 2);
			} else if (kind === FC_CONSTANT_CONFORMANCE) {
				const n = ((this.u8(d + 1) << 16) | this.u16(d + 2)) >>> 0;
				this.set(SM.MaxCount, n);
				return n;
			} else if (kind === FC_TOP_LEVEL_MULTID_CONFORMANCE) {
				const n = this.u32(this.get(SM.SizePtrCountArray) + this.u16(d + 2) * 4);
				this.set(SM.MaxCount, n);
				return n | 0;
			} else return raise(RPC_S_INTERNAL_ERROR);
		}
		pCount >>>= 0;
		if (op === FC_DEREFERENCE) pCount = this.u32(pCount);
		let n: number;
		switch (this.u8(d) & 0x0f) {
			case FC_ULONG:
			case FC_LONG:
			case FC_HYPER:
				n = this.m.readI32(pCount);
				break;
			case FC_ENUM16:
			case FC_USHORT:
				n = this.u16(pCount);
				break;
			case FC_SHORT:
				n = this.s16(pCount);
				break;
			case FC_USMALL:
				n = this.u8(pCount);
				break;
			case FC_SMALL:
				n = this.m.readI8(pCount);
				break;
			default:
				return raise(RPC_S_INTERNAL_ERROR);
		}
		if (op === FC_DIV_2) n = Math.trunc(n / 2);
		else if (op === FC_MULT_2) n *= 2;
		else if (op === FC_SUB_1) n -= 1;
		else if (op === FC_ADD_1) n += 1;
		n |= 0;
		this.set(SM.MaxCount, n);
		return n;
	}

	private checkBound(bound: number, type: number): void {
		const masks: Record<number, number> = {
			[FC_ULONG]: 0x8000_0000,
			[FC_LONG]: 0x8000_0000,
			[FC_USHORT]: 0xffff_0000,
			[FC_SHORT]: 0xffff_8000,
			[FC_USMALL]: 0xffff_ff00,
			[FC_SMALL]: 0xffff_ff80,
		};
		if (type === 0) return;
		const mask = masks[type];
		if (mask === undefined) raise(RPC_S_INTERNAL_ERROR);
		if ((bound & mask) !== 0) raise(RPC_X_INVALID_BOUND);
	}
	private mulCheck(count: number, size: number): number {
		const v = count * size;
		if (v > 0xffff_ffff) raise(RPC_X_INVALID_BOUND);
		return v >>> 0;
	}

	// -----------------------------------------------------------------------
	// simple types

	simpleMarshall(pMem: number, fc: number): void {
		const size = simpleWire(fc);
		if (fc === FC_IGNORE) return;
		if (fc === FC_ENUM16 && (this.m.readI32(pMem) & ~0x7fff) !== 0) raise(RPC_X_ENUM_VALUE_OUT_OF_RANGE);
		this.alignBuf(size - 1);
		this.m.copyBlock(this.buf, pMem, size);
		this.buf += size;
	}

	simpleUnmarshall(pMem: number, fc: number): void {
		const size = simpleWire(fc);
		if (fc === FC_IGNORE) return;
		this.alignBuf(size - 1);
		if (fc === FC_ENUM16) this.m.writeU32(pMem, this.u16(this.buf));
		else this.m.copyBlock(pMem, this.buf, size);
		this.buf += size;
	}

	// -----------------------------------------------------------------------
	// dispatch by format character (the pfn*Routines tables)

	async sizeType(pMem: number, fmt: number): Promise<void> {
		const fc = this.u8(fmt);
		if (isBasicPointer(fc)) return this.pointerBufferSize(pMem, fmt);
		if (fc === FC_STRUCT || fc === FC_PSTRUCT) return this.simpleStructBufferSize(pMem, fmt);
		if (fc === FC_CARRAY) return this.conformantArrayBufferSize(pMem, fmt);
		if (fc === FC_SMFARRAY || fc === FC_LGFARRAY) return this.fixedArrayBufferSize(pMem, fmt);
		if (fc === FC_C_CSTRING || fc === FC_C_BSTRING || fc === FC_C_WSTRING)
			return this.conformantStringBufferSize(pMem, fmt);
		raise(RPC_S_INTERNAL_ERROR);
	}

	async marshallType(pMem: number, fmt: number): Promise<void> {
		const fc = this.u8(fmt);
		if (isBasicPointer(fc)) return this.pointerMarshall(pMem, fmt);
		if (fc === FC_STRUCT || fc === FC_PSTRUCT) return this.simpleStructMarshall(pMem, fmt);
		if (fc === FC_CARRAY) return this.conformantArrayMarshall(pMem, fmt);
		if (fc === FC_SMFARRAY || fc === FC_LGFARRAY) return this.fixedArrayMarshall(pMem, fmt);
		if (fc === FC_C_CSTRING || fc === FC_C_BSTRING || fc === FC_C_WSTRING)
			return this.conformantStringMarshall(pMem, fmt);
		raise(RPC_S_INTERNAL_ERROR);
	}

	async unmarshallType(ppMem: number, fmt: number, mustAlloc: boolean): Promise<void> {
		const fc = this.u8(fmt);
		if (isBasicPointer(fc)) return this.pointerUnmarshall(ppMem, fmt);
		if (fc === FC_STRUCT || fc === FC_PSTRUCT) return this.simpleStructUnmarshall(ppMem, fmt, mustAlloc);
		if (fc === FC_CARRAY) return this.conformantArrayUnmarshall(ppMem, fmt, mustAlloc);
		if (fc === FC_SMFARRAY || fc === FC_LGFARRAY) return this.fixedArrayUnmarshall(ppMem, fmt, mustAlloc);
		if (fc === FC_C_CSTRING || fc === FC_C_BSTRING || fc === FC_C_WSTRING)
			return this.conformantStringUnmarshall(ppMem, fmt, mustAlloc);
		raise(RPC_S_INTERNAL_ERROR);
	}

	async freeType(pMem: number, fmt: number): Promise<void> {
		const fc = this.u8(fmt);
		if (isBasicPointer(fc)) return this.pointerFree(pMem, fmt);
		if (fc === FC_STRUCT) return;
		if (fc === FC_PSTRUCT) {
			await this.embeddedFree(pMem, fmt + 4);
			return;
		}
		if (fc === FC_SMFARRAY || fc === FC_LGFARRAY) {
			if (pMem === 0) return;
			const pp = fmt + (fc === FC_SMFARRAY ? 4 : 6);
			if (this.u8(pp) === FC_PP) await this.embeddedFree(pMem, pp);
			return;
		}
		if (fc === FC_CARRAY) {
			if (pMem === 0) return;
			const pp = fmt + 8 + this.corrIncrement();
			if (this.u8(pp) === FC_PP) {
				await this.conformance(pMem, fmt);
				await this.embeddedFree(pMem, pp);
			}
			return;
		}
		// strings and simple types own no pointees
		if (isCString(fc) || (fc > 0 && fc <= FC_ERROR_STATUS_T)) return;
		raise(RPC_S_INTERNAL_ERROR);
	}

	// NdrpMemoryIncrement with a NULL memory pointer: the memory size of a type
	async memorySize(fmt: number): Promise<number> {
		const fc = this.u8(fmt);
		if (fc === FC_STRUCT || fc === FC_PSTRUCT || fc === FC_HARD_STRUCT || fc === FC_SMFARRAY) return this.u16(fmt + 2);
		if (fc === FC_LGFARRAY) return this.u32(fmt + 2);
		if (fc === FC_CARRAY) return this.mulCheck(await this.conformance(0, fmt), this.u16(fmt + 2));
		if (fc === FC_C_CSTRING || fc === FC_C_BSTRING || fc === FC_C_WSTRING) {
			const n = await this.conformance(0, fmt);
			return this.mulCheck(n, fc === FC_C_WSTRING ? 2 : 1);
		}
		return raise(RPC_S_INTERNAL_ERROR);
	}

	// -----------------------------------------------------------------------
	// pointer layouts (FC_PP ... FC_END): calls visit(memory slot, buffer slot, pointer format)
	// for every embedded pointer; returns the format position of the closing FC_END

	private async walkLayout(
		pMem: number,
		fmt: number,
		bufMark: number,
		visit: (ppMem: number, pBuf: number, ptrFmt: number) => Promise<void>
	): Promise<number> {
		const maxSave = this.get(SM.MaxCount);
		const offSave = this.get(SM.Offset);
		const memSave = this.get(SM.Memory);
		this.set(SM.Memory, pMem);
		fmt += 2;
		for (;;) {
			const fc = this.u8(fmt);
			if (fc === FC_END) {
				this.set(SM.Memory, memSave);
				return fmt;
			}
			if (fc !== FC_NO_REPEAT) {
				this.set(SM.MaxCount, maxSave);
				this.set(SM.Offset, offSave);
				fmt = await this.walkRepeat(pMem, fmt, bufMark, visit);
				continue;
			}
			const ppMem = (pMem + this.s16(fmt + 2)) >>> 0;
			const pBuf = (bufMark + this.s16(fmt + 4)) >>> 0;
			await visit(ppMem, pBuf, fmt + 6);
			fmt += 10;
		}
	}

	private async walkRepeat(
		pMem: number,
		fmt: number,
		bufMark: number,
		visit: (ppMem: number, pBuf: number, ptrFmt: number) => Promise<void>
	): Promise<number> {
		const memSave = this.get(SM.Memory);
		let count: number;
		const fc = this.u8(fmt);
		if (fc === FC_FIXED_REPEAT) {
			fmt += 2;
			count = this.u16(fmt);
		} else if (fc === FC_VARIABLE_REPEAT) {
			count = this.get(SM.MaxCount);
			if (this.u8(fmt + 1) === FC_VARIABLE_OFFSET) pMem += this.u16(fmt + 2) * this.get(SM.Offset);
		} else return raise(RPC_S_INTERNAL_ERROR);
		fmt += 2;
		const increment = this.u16(fmt);
		this.set(SM.Memory, this.get(SM.Memory) + this.u16(fmt + 2));
		const pointers = this.u16(fmt + 4);
		const first = fmt + 6;
		for (let i = 0; i < count; i++) {
			let f = first;
			for (let j = 0; j < pointers; j++) {
				await visit((pMem + this.s16(f)) >>> 0, (bufMark + this.s16(f + 2)) >>> 0, f + 4);
				f += 8;
			}
			pMem += increment;
			bufMark += increment;
			this.set(SM.Memory, this.get(SM.Memory) + increment);
		}
		this.set(SM.Memory, memSave);
		return first + pointers * 8;
	}

	private async embeddedBufferSize(pMem: number, fmt: number): Promise<void> {
		if (this.get(SM.IgnoreEmbeddedPointers) !== 0) return;
		await this.walkLayout(pMem, fmt, 0, (ppMem, _pBuf, pf) => this.pointerBufferSizeInternal(this.u32(ppMem), pf));
	}
	private async embeddedMarshall(pMem: number, fmt: number): Promise<void> {
		await this.walkLayout(pMem, fmt, this.get(SM.BufferMark), (ppMem, pBuf, pf) =>
			this.pointerMarshallInternal(pBuf, this.u32(ppMem), pf)
		);
	}
	private async embeddedUnmarshall(pMem: number, fmt: number, newMemory: boolean): Promise<void> {
		await this.walkLayout(pMem, fmt, this.get(SM.BufferMark), async (ppMem, pBuf, pf) => {
			if (newMemory) this.m.writeU32(ppMem, 0);
			await this.pointerUnmarshallInternal(ppMem, this.u32(ppMem), pBuf, pf);
		});
	}
	private async embeddedFree(pMem: number, fmt: number): Promise<void> {
		await this.walkLayout(pMem, fmt, 0, (ppMem, _pBuf, pf) => this.pointerFree(this.u32(ppMem), pf));
	}

	// -----------------------------------------------------------------------
	// pointers: FC_RP, FC_UP, FC_OP, FC_FP followed by attributes and either a simple type
	// (FC_SIMPLE_POINTER) or a 16-bit offset to the pointee's description

	async pointerBufferSize(pMem: number, fmt: number): Promise<void> {
		if (this.u8(fmt) !== FC_RP) {
			this.alignLen(3);
			this.addLen(4);
		}
		await this.pointerBufferSizeInternal(pMem, fmt);
	}

	private async pointerBufferSizeInternal(pMem: number, fmt: number): Promise<void> {
		if (pMem === 0) return;
		const fc = this.u8(fmt);
		const attr = this.u8(fmt + 1);
		if (fc === FC_FP) {
			const s = ptrState(this.c, this.sm);
			if (s.fullSized.has(pMem)) return;
			s.fullSized.add(pMem);
		}
		if (!isBasicPointer(fc)) raise(RPC_S_INTERNAL_ERROR);
		let pointee: number;
		if ((attr & FC_SIMPLE_POINTER) === 0) {
			if (attr & FC_POINTER_DEREF) pMem = this.u32(pMem);
			pointee = this.target(fmt + 2);
		} else if (isCString(this.u8(fmt + 2))) {
			pointee = fmt + 2;
		} else {
			// a pointer to a simple type: an upper bound for any type and alignment
			this.addLen(16);
			return;
		}
		const saved = this.uFlags;
		this.uFlags = saved & CONF_FLAGS_STANDALONE_MASK;
		await this.sizeType(pMem, pointee);
		this.uFlags = saved;
	}

	async pointerMarshall(pMem: number, fmt: number): Promise<void> {
		let mark = 0;
		if (this.u8(fmt) !== FC_RP) {
			this.alignBuf(3);
			mark = this.buf;
			this.buf += 4;
		}
		await this.pointerMarshallInternal(mark, pMem, fmt);
	}

	private async pointerMarshallInternal(mark: number, pMem: number, fmt: number): Promise<void> {
		const fc = this.u8(fmt);
		const attr = this.u8(fmt + 1);
		switch (fc) {
			case FC_RP:
				if (pMem === 0) raise(RPC_X_NULL_REF_POINTER);
				break;
			case FC_UP:
			case FC_OP:
				this.m.writeU32(mark, pMem !== 0 ? this.nextId() : 0);
				if (pMem === 0) return;
				break;
			case FC_FP: {
				if (pMem === 0) {
					this.m.writeU32(mark, 0);
					return;
				}
				const s = ptrState(this.c, this.sm);
				let id = s.fullIds.get(pMem);
				if (id === undefined) s.fullIds.set(pMem, (id = s.fullIds.size + 1));
				this.m.writeU32(mark, id);
				if (s.fullMarshalled.has(pMem)) return;
				s.fullMarshalled.add(pMem);
				break;
			}
			default:
				raise(RPC_S_INTERNAL_ERROR);
		}
		if ((attr & FC_SIMPLE_POINTER) === 0) {
			if (attr & FC_POINTER_DEREF) pMem = this.u32(pMem);
			const saved = this.uFlags;
			this.uFlags = saved & CONF_FLAGS_STANDALONE_MASK;
			await this.marshallType(pMem, this.target(fmt + 2));
			this.uFlags = saved;
			return;
		}
		if (isCString(this.u8(fmt + 2))) await this.conformantStringMarshall(pMem, fmt + 2);
		else this.simpleMarshall(pMem, this.u8(fmt + 2));
	}

	async pointerUnmarshall(ppMem: number, fmt: number): Promise<void> {
		let pBuf = 0;
		if (this.u8(fmt) !== FC_RP) {
			this.alignBuf(3);
			pBuf = this.buf;
			this.buf += 4;
		} else if (this.isClient && (this.uFlags & SKIP_REF_CHECK_FLAG) === 0 && this.u32(ppMem) === 0) {
			// a top level [out] ref pointer the client passed as NULL
			raise(RPC_X_NULL_REF_POINTER);
		}
		await this.pointerUnmarshallInternal(ppMem, this.u32(ppMem), pBuf, fmt);
	}

	// ppMem receives the pointer; pBuf is the pointer's wire slot (0 for a ref pointer), which
	// is rewritten with the unmarshalled pointer so a struct copied out of the buffer
	// afterwards carries it
	private async pointerUnmarshallInternal(ppMem: number, pMem: number, pBuf: number, fmt: number): Promise<void> {
		this.checkEob(this.buf);
		const fc = this.u8(fmt);
		const attr = this.u8(fmt + 1);
		let fullRef = 0;
		switch (fc) {
			case FC_RP:
				break;
			case FC_OP:
				if (this.isClient) {
					await this.pointerFree(pMem, fmt);
					pMem = 0;
				}
			// fall through
			case FC_UP:
				if (this.u32(pBuf) === 0) {
					this.m.writeU32(ppMem, 0);
					return;
				}
				break;
			case FC_FP: {
				const ref = this.u32(pBuf);
				if (ref === 0) {
					this.m.writeU32(ppMem, 0);
					return;
				}
				const known = ptrState(this.c, this.sm).fullRefs.get(ref);
				if (known !== undefined) {
					this.m.writeU32(ppMem, known);
					this.m.writeU32(pBuf, known);
					return;
				}
				fullRef = ref;
				pMem = 0;
				break;
			}
			default:
				raise(RPC_S_INTERNAL_ERROR);
		}

		let mustAlloc: boolean;
		let newDontFree = false;
		if (this.isClient) {
			this.m.writeU32(ppMem, pMem);
			mustAlloc = pMem === 0;
		} else {
			this.m.writeU32(ppMem, attr & FC_ALLOCED_ON_STACK ? pMem : 0);
			mustAlloc = (attr & FC_DONT_FREE) !== 0 || this.get(SM.ReuseBuffer) !== 0 || this.bit(BIT_IN_DONT_FREE);
			if (mustAlloc && !this.bit(BIT_IN_DONT_FREE)) {
				newDontFree = true;
				this.setBit(BIT_IN_DONT_FREE, true);
			}
			if (fc === FC_OP) mustAlloc = true;
		}

		if ((attr & FC_SIMPLE_POINTER) === 0) {
			const pointee = this.target(fmt + 2);
			if (attr & FC_ALLOCATE_ALL_NODES) {
				this.m.writeU32(ppMem, 0);
				mustAlloc = true;
			}
			if (attr & FC_POINTER_DEREF) {
				// a pointer to a pointer is never placed in the buffer
				this.alignBuf(3);
				if (this.u32(ppMem) === 0 && !this.isClient) mustAlloc = true;
				if (mustAlloc) {
					const p = await this.alloc(4);
					this.m.writeU32(p, 0);
					this.m.writeU32(ppMem, p);
				}
				if (fullRef) ptrState(this.c, this.sm).fullRefs.set(fullRef, this.u32(ppMem));
				fullRef = 0;
				if (pBuf) this.m.writeU32(pBuf, this.u32(ppMem));
				pBuf = 0;
				ppMem = this.u32(ppMem);
			}
			const saved = this.uFlags;
			this.uFlags = (saved & CONF_FLAGS_STANDALONE_MASK) | (mustAlloc ? SKIP_REF_CHECK_FLAG : 0);
			await this.unmarshallType(ppMem, pointee, mustAlloc);
			this.uFlags = saved;
		} else if (isCString(this.u8(fmt + 2))) {
			await this.conformantStringUnmarshall(ppMem, fmt + 2, mustAlloc);
		} else {
			const t = this.u8(fmt + 2);
			const size = simpleWire(t);
			this.alignBuf(Math.max(size, 1) - 1);
			this.checkEob(this.buf + size);
			// an enum16 widens to 32 bits in memory and cannot overlay its 16-bit wire form
			if (t === FC_ENUM16 && !this.isClient && this.u32(ppMem) === 0) mustAlloc = true;
			if (mustAlloc) this.m.writeU32(ppMem, await this.alloc(simpleMem(t)));
			else if (!this.isClient && this.u32(ppMem) === 0) this.m.writeU32(ppMem, this.buf);
			if (this.u32(ppMem) === 0) raise(RPC_X_NULL_REF_POINTER);
			this.simpleUnmarshall(this.u32(ppMem), t);
		}

		if (fullRef) ptrState(this.c, this.sm).fullRefs.set(fullRef, this.u32(ppMem));
		if (newDontFree) this.setBit(BIT_IN_DONT_FREE, false);
		if (pBuf) this.m.writeU32(pBuf, this.u32(ppMem));
	}

	async pointerFree(pMem: number, fmt: number): Promise<void> {
		if (pMem === 0) return;
		const fc = this.u8(fmt);
		const attr = this.u8(fmt + 1);
		if (fc === FC_FP) {
			const s = ptrState(this.c, this.sm);
			if (s.fullFreed.has(pMem)) return;
			s.fullFreed.add(pMem);
		} else if (!isBasicPointer(fc)) raise(RPC_S_INTERNAL_ERROR);
		let pointee = pMem;
		let freeEmbedded = attr === 0;
		if (!freeEmbedded) {
			if (attr & FC_DONT_FREE) return;
			freeEmbedded = (attr & (FC_SIMPLE_POINTER | FC_ALLOCATE_ALL_NODES)) === 0;
			if (freeEmbedded && attr & FC_POINTER_DEREF) pointee = this.u32(pMem);
		}
		if (freeEmbedded) {
			const saved = this.uFlags;
			this.uFlags = saved & CONF_FLAGS_STANDALONE_MASK;
			await this.freeType(pointee, this.target(fmt + 2));
			this.uFlags = saved;
		}
		// data unmarshalled in place inside the received buffer is not a separate block
		if (pMem < this.get(SM.BufferStart) || pMem > this.get(SM.BufferEnd)) {
			if ((attr & FC_ALLOCED_ON_STACK) === 0 || fc === FC_FP) await this.free(pMem);
		}
	}

	// -----------------------------------------------------------------------
	// FC_STRUCT / FC_PSTRUCT: align, memory size (u16), then a pointer layout for FC_PSTRUCT

	async simpleStructBufferSize(pMem: number, fmt: number): Promise<void> {
		this.alignLen(this.u8(fmt + 1));
		this.addLen(this.u16(fmt + 2));
		if (this.u8(fmt) === FC_PSTRUCT) await this.embeddedBufferSize(pMem, fmt + 4);
	}

	async simpleStructMarshall(pMem: number, fmt: number): Promise<void> {
		this.alignBuf(this.u8(fmt + 1));
		const size = this.u16(fmt + 2);
		this.m.copyBlock(this.buf, pMem, size);
		this.set(SM.BufferMark, this.buf);
		this.buf += size;
		if (this.u8(fmt) === FC_PSTRUCT) await this.embeddedMarshall(pMem, fmt + 4);
	}

	async simpleStructUnmarshall(ppMem: number, fmt: number, mustAlloc: boolean): Promise<void> {
		this.alignBuf(this.u8(fmt + 1));
		const size = this.u16(fmt + 2);
		const start = this.buf;
		this.set(SM.BufferMark, start);
		this.checkEob(start + size);
		this.buf += size;
		if (mustAlloc) this.m.writeU32(ppMem, await this.alloc(size));
		else if (!this.isClient && this.u32(ppMem) === 0) this.m.writeU32(ppMem, start);
		const mem = this.u32(ppMem);
		if (mem === 0) raise(RPC_X_NULL_REF_POINTER);
		if (this.u8(fmt + 4) === FC_PP) await this.embeddedUnmarshall(mem, fmt + 4, mustAlloc);
		if (mem !== start) this.m.copyBlock(mem, start, size);
	}

	// -----------------------------------------------------------------------
	// FC_SMFARRAY (u16 size) / FC_LGFARRAY (u32 size), then an optional pointer layout

	private fixedSize(fmt: number): [number, number] {
		return this.u8(fmt) === FC_SMFARRAY ? [this.u16(fmt + 2), fmt + 4] : [this.u32(fmt + 2), fmt + 6];
	}

	async fixedArrayBufferSize(pMem: number, fmt: number): Promise<void> {
		const [size, pp] = this.fixedSize(fmt);
		this.alignLen(this.u8(fmt + 1));
		this.addLen(size);
		if (this.u8(pp) === FC_PP) await this.embeddedBufferSize(pMem, pp);
	}

	async fixedArrayMarshall(pMem: number, fmt: number): Promise<void> {
		const [size, pp] = this.fixedSize(fmt);
		this.alignBuf(this.u8(fmt + 1));
		this.m.copyBlock(this.buf, pMem, size);
		this.buf += size;
		if (this.u8(pp) === FC_PP) {
			this.set(SM.BufferMark, this.buf - size);
			await this.embeddedMarshall(pMem, pp);
		}
	}

	async fixedArrayUnmarshall(ppMem: number, fmt: number, mustAlloc: boolean): Promise<void> {
		const [size, pp] = this.fixedSize(fmt);
		this.alignBuf(this.u8(fmt + 1));
		const start = this.buf;
		this.checkEob(start + size);
		this.buf += size;
		if (mustAlloc) this.m.writeU32(ppMem, await this.alloc(size));
		else if (!this.isClient && this.u32(ppMem) === 0) this.m.writeU32(ppMem, start);
		const mem = this.u32(ppMem);
		if (mem === 0) raise(RPC_X_NULL_REF_POINTER);
		if (this.u8(pp) === FC_PP) {
			this.set(SM.BufferMark, start);
			await this.embeddedUnmarshall(mem, pp, mustAlloc);
		}
		if (mem !== start) this.m.copyBlock(mem, start, size);
	}

	// -----------------------------------------------------------------------
	// FC_CARRAY: align, element size (u16), conformance description, [correlation flags],
	// optional pointer layout, element description. On the wire: max count, then elements.

	async conformantArrayBufferSize(pMem: number, fmt: number): Promise<void> {
		this.alignLen(3);
		this.addLen(4);
		const count = await this.conformance(pMem, fmt);
		if (count < 0) raise(RPC_X_INVALID_BOUND);
		if (count === 0) return;
		this.alignLen(this.u8(fmt + 1));
		this.addLen(this.u16(fmt + 2) * count);
		const pp = fmt + 8 + this.corrIncrement();
		if (this.u8(pp) === FC_PP) await this.embeddedBufferSize(pMem, pp);
	}

	async conformantArrayMarshall(pMem: number, fmt: number): Promise<void> {
		this.alignBuf(3);
		const mark = this.buf;
		this.set(SM.BufferMark, mark);
		this.buf += 4;
		const count = (await this.conformance(pMem, fmt)) >>> 0;
		this.m.writeU32(mark, count);
		if (count === 0) return;
		this.alignBuf(this.u8(fmt + 1));
		const size = this.mulCheck(count, this.u16(fmt + 2));
		this.m.copyBlock(this.buf, pMem, size);
		this.buf += size;
		const pp = fmt + 8 + this.corrIncrement();
		if (this.u8(pp) === FC_PP) {
			this.set(SM.BufferMark, this.buf - size);
			await this.embeddedMarshall(pMem, pp);
		}
	}

	async conformantArrayUnmarshall(ppMem: number, fmt: number, mustAlloc: boolean): Promise<void> {
		this.alignBuf(3);
		this.checkEob(this.buf + 4);
		const count = this.u32(this.buf);
		this.set(SM.MaxCount, count);
		this.buf += 4;
		this.checkBound(count, this.u8(fmt + 4) & 0x0f);
		const size = this.mulCheck(count, this.u16(fmt + 2));
		if (!mustAlloc && !this.isClient && this.u32(ppMem) === 0) {
			this.m.writeU32(ppMem, align(this.buf, this.u8(fmt + 1)));
		}
		if (count === 0) {
			if (mustAlloc) this.m.writeU32(ppMem, await this.alloc(0));
			return;
		}
		this.alignBuf(this.u8(fmt + 1));
		const start = this.buf;
		this.checkEob(start + size, RPC_X_INVALID_BOUND);
		this.buf += size;
		if (mustAlloc) this.m.writeU32(ppMem, await this.alloc(size));
		const mem = this.u32(ppMem);
		if (mem === 0) raise(RPC_X_NULL_REF_POINTER);
		const pp = fmt + 8 + this.corrIncrement();
		if (this.u8(pp) === FC_PP) {
			this.set(SM.BufferMark, start);
			await this.embeddedUnmarshall(mem, pp, mustAlloc);
		}
		if ((this.isClient || mustAlloc) && mem !== start) this.m.copyBlock(mem, start, size);
	}

	// -----------------------------------------------------------------------
	// FC_C_CSTRING / FC_C_WSTRING (FC_C_BSTRING as a char string), optionally FC_STRING_SIZED
	// with a conformance description. On the wire: max count, offset 0, actual count (with
	// the terminator), characters.

	async conformantStringBufferSize(pMem: number, fmt: number): Promise<void> {
		this.alignLen(3);
		this.addLen(4);
		this.alignLen(3);
		this.addLen(8);
		const wide = this.u8(fmt) === FC_C_WSTRING;
		const length = (this.strLen(pMem, wide) + 1) * (wide ? 2 : 1);
		if (this.u8(fmt + 1) === FC_STRING_SIZED) {
			const max = (await this.conformance(pMem, fmt)) * (wide ? 2 : 1);
			if (max < 0 || length > max) raise(RPC_X_INVALID_BOUND);
		}
		this.addLen(length);
	}

	async conformantStringMarshall(pMem: number, fmt: number): Promise<void> {
		this.alignBuf(3);
		const mark = this.buf;
		this.set(SM.BufferMark, mark);
		this.buf += 4;
		const wide = this.u8(fmt) === FC_C_WSTRING;
		const actual = this.strLen(pMem, wide) + 1;
		const max = this.u8(fmt + 1) === FC_STRING_SIZED ? (await this.conformance(pMem, fmt)) >>> 0 : actual;
		this.m.writeU32(mark, max);
		this.alignBuf(3);
		this.m.writeU32(this.buf, 0);
		this.m.writeU32(this.buf + 4, actual);
		this.buf += 8;
		const size = actual * (wide ? 2 : 1);
		this.m.copyBlock(this.buf, pMem, size);
		this.buf += size;
	}

	async conformantStringUnmarshall(ppMem: number, fmt: number, mustAlloc: boolean): Promise<void> {
		const wide = this.u8(fmt) === FC_C_WSTRING;
		const elem = wide ? 2 : 1;
		const sized = this.u8(fmt + 1) === FC_STRING_SIZED;
		this.alignBuf(3);
		this.checkEob(this.buf + 12);
		const max = this.u32(this.buf);
		this.buf += 4;
		const offset = this.u32(this.buf);
		const actual = this.u32(this.buf + 4);
		this.checkBound(max, sized ? this.u8(fmt + 2) & 0x0f : FC_LONG);
		if (offset !== 0 || max < actual) raise(RPC_X_INVALID_BOUND);
		this.mulCheck(max, elem);
		this.checkEob(this.buf + actual * elem + 8, RPC_X_INVALID_BOUND);
		// a sized string always gets its own block on the server
		mustAlloc = mustAlloc || (!this.isClient && sized);
		const mustCopy = mustAlloc;
		if (!mustAlloc && !this.isClient) this.m.writeU32(ppMem, this.buf + 8);
		this.set(SM.MaxCount, max);

		this.buf += 8;
		const bytes = actual * elem;
		// the terminator must be there: the sender counted it in
		if (bytes === 0) raise(RPC_X_INVALID_BOUND);
		for (let i = bytes - elem; i < bytes; i++) if (this.u8(this.buf + i) !== 0) raise(RPC_X_INVALID_BOUND);
		if (mustAlloc) this.m.writeU32(ppMem, await this.alloc(max * elem));
		if (this.isClient || mustCopy) {
			const mem = this.u32(ppMem);
			if (mem === 0) raise(RPC_X_NULL_REF_POINTER);
			this.m.copyBlock(mem, this.buf, bytes);
		}
		this.buf += bytes;
	}

	// -----------------------------------------------------------------------
	// stub message setup

	clientInitialize(msg: number, desc: number, procNum: number): void {
		const m = this.m;
		m.writeU32(msg + MSG_IFINFO, this.u32(desc + DESC_IFINFO));
		m.writeU32(msg + MSG_PROCNUM, (procNum | RPC_FLAGS_VALID_BIT) >>> 0);
		m.writeU32(msg + MSG_FLAGS, 0);
		m.writeU32(msg + MSG_HANDLE, 0);
		this.set(SM.RpcMsg, msg);
		this.set(SM.StubDesc, desc);
		this.set(SM.pfnAllocate, this.u32(desc + DESC_ALLOC));
		this.set(SM.pfnFree, this.u32(desc + DESC_FREE));
		this.set(SM.Bits, this.get(SM.Bits) & 0xffff_0000);
		this.set(SM.IsClient, 1);
		for (const f of [SM.BufferLength, SM.BufferStart, SM.BufferEnd, SM.ReuseBuffer, SM.StackTop]) this.set(f, 0);
		this.m.writeU8(this.sm + SM.uFlags, 0);
		this.m.writeU8(this.sm + SM.fBufferValid, 0);
		for (const f of [SM.IgnoreEmbeddedPointers, SM.PointerBufferMark, SM.pAllocAllNodesContext, SM.pPointerQueueState])
			this.set(f, 0);
		this.set(SM.FullPtrRefId, 0);
		this.set(SM.PointerLength, 0);
		this.set(SM.dwDestContext, MSHCTX_DIFFERENTMACHINE);
		for (const f of [SM.pvDestContext, SM.pRpcChannelBuffer, SM.pArrayInfo, SM.dwStubPhase]) this.set(f, 0);
		this.set(SM.LowStackMark, this.c.cpu.esp - 0x1000);
		for (const f of [SM.pAsyncMsg, SM.pCorrInfo, SM.pCorrMemory, SM.pMemoryList]) this.set(f, 0);
		resetPtrState(this.c, this.sm);
		if (this.u32(desc + DESC_VERSION) > NDR_VERSION) raise(RPC_X_WRONG_STUB_VERSION);
		this.set(SM.pCSInfo, 0);
	}

	serverInitialize(msg: number, desc: number): void {
		this.set(SM.IsClient, 0);
		for (const f of [
			SM.pAllocAllNodesContext,
			SM.pPointerQueueState,
			SM.IgnoreEmbeddedPointers,
			SM.PointerBufferMark,
			SM.BufferLength,
			SM.StackTop,
			SM.FullPtrXlatTables,
			SM.FullPtrRefId,
			SM.PointerLength,
		])
			this.set(f, 0);
		this.set(SM.Bits, this.get(SM.Bits) & 0xffff_0000);
		this.set(SM.dwDestContext, MSHCTX_DIFFERENTMACHINE);
		for (const f of [SM.pvDestContext, SM.pRpcChannelBuffer, SM.pArrayInfo]) this.set(f, 0);
		this.set(SM.RpcMsg, msg);
		const buffer = this.u32(msg + MSG_BUFFER);
		this.set(SM.Buffer, buffer);
		this.set(SM.BufferStart, buffer);
		this.set(SM.BufferEnd, buffer + this.u32(msg + MSG_LENGTH));
		this.m.writeU8(this.sm + SM.uFlags, 0);
		this.set(SM.pfnAllocate, this.u32(desc + DESC_ALLOC));
		this.set(SM.pfnFree, this.u32(desc + DESC_FREE));
		this.set(SM.StubDesc, desc);
		this.set(SM.ReuseBuffer, 0);
		this.set(SM.dwStubPhase, 0);
		this.set(SM.LowStackMark, this.c.cpu.esp - 0x1000);
		for (const f of [SM.pAsyncMsg, SM.pCorrInfo, SM.pCorrMemory, SM.pMemoryList]) this.set(f, 0);
		resetPtrState(this.c, this.sm);
	}

	// I_RpcGetBuffer for the interpreter: an 8-aligned reply block of BufferLength bytes
	replyBuffer(len: number): void {
		const msg = this.get(SM.RpcMsg);
		const raw = this.m.heapAlloc(len + 8, true);
		const p = align(raw, 7);
		this.m.writeU32(msg + MSG_LENGTH, len);
		this.m.writeU32(msg + MSG_BUFFER, p);
		this.set(SM.Buffer, p);
		this.m.writeU8(this.sm + SM.fBufferValid, 1);
		resetPtrState(this.c, this.sm);
	}

	// NdrOutInit: server-side storage for an [out]-only parameter
	async outInit(fmt: number, ppArg: number): Promise<void> {
		let size: number;
		const fc = this.u8(fmt);
		if (isBasicPointer(fc) && this.u8(fmt + 1) & FC_SIMPLE_POINTER) size = simpleMem(this.u8(fmt + 2));
		else if (isBasicPointer(fc) && this.u8(fmt + 1) & FC_POINTER_DEREF) size = 4;
		else {
			const t = isBasicPointer(fc) ? this.target(fmt + 2) : fmt;
			if (this.u8(t) === FC_BIND_CONTEXT) raise(RPC_S_INTERNAL_ERROR);
			size = await this.memorySize(t);
		}
		if (size < 0) raise(RPC_X_INVALID_BOUND);
		const p = await this.alloc(size);
		this.m.zero(p, size);
		this.m.writeU32(ppArg, p);
	}
}

// ---------------------------------------------------------------------------
// exports

// runs body and returns its value; an NDR exception becomes RpcRaiseException(status) with this
// export's own frame rewritten into RpcRaiseException's, so an unhandled exception still
// returns to the caller with this export's arguments popped
const ndrDef = (fn: string, argc: number, body: (c: CoverageCall) => Promise<number | void>): void =>
	def(RPC, fn, argc, async (c) => {
		const esp = c.cpu.esp >>> 0;
		try {
			const r = await body(c);
			c.cpu.esp = esp;
			c.ret(r ?? 0);
		} catch (e) {
			if (!(e instanceof NdrRaise)) throw e;
			c.cpu.esp = esp;
			const ret = c.mem.readU32(esp);
			const frame = (esp + argc * 4 - 4) >>> 0;
			c.mem.writeU32(frame, ret);
			c.mem.writeU32(frame + 4, e.status);
			c.cpu.esp = frame;
			await c.tailCall(RPC, 'RpcRaiseException');
		}
	});

const engine = (c: CoverageCall): Ndr => new Ndr(c, c.arg(0));

// (pStubMsg, pMemory, pFormat)
ndrDef('NdrPointerBufferSize', 3, (c) => engine(c).pointerBufferSize(c.arg(1), c.arg(2)));
ndrDef('NdrSimpleStructBufferSize', 3, (c) => engine(c).simpleStructBufferSize(c.arg(1), c.arg(2)));
ndrDef('NdrConformantArrayBufferSize', 3, (c) => engine(c).conformantArrayBufferSize(c.arg(1), c.arg(2)));
ndrDef('NdrConformantStringBufferSize', 3, (c) => engine(c).conformantStringBufferSize(c.arg(1), c.arg(2)));

// (pStubMsg, pMemory, pFormat), returning NULL
ndrDef('NdrPointerMarshall', 3, (c) => engine(c).pointerMarshall(c.arg(1), c.arg(2)));
ndrDef('NdrSimpleStructMarshall', 3, (c) => engine(c).simpleStructMarshall(c.arg(1), c.arg(2)));
ndrDef('NdrConformantArrayMarshall', 3, (c) => engine(c).conformantArrayMarshall(c.arg(1), c.arg(2)));
ndrDef('NdrConformantStringMarshall', 3, (c) => engine(c).conformantStringMarshall(c.arg(1), c.arg(2)));
ndrDef('NdrFixedArrayMarshall', 3, (c) => engine(c).fixedArrayMarshall(c.arg(1), c.arg(2)));

// (pStubMsg, ppMemory, pFormat, fMustAlloc), returning NULL
const mustAlloc = (c: CoverageCall): boolean => (c.arg(3) & 0xff) !== 0;
ndrDef('NdrPointerUnmarshall', 4, (c) => engine(c).pointerUnmarshall(c.arg(1), c.arg(2)));
ndrDef('NdrSimpleStructUnmarshall', 4, (c) => engine(c).simpleStructUnmarshall(c.arg(1), c.arg(2), mustAlloc(c)));
ndrDef('NdrConformantArrayUnmarshall', 4, (c) =>
	engine(c).conformantArrayUnmarshall(c.arg(1), c.arg(2), mustAlloc(c))
);
ndrDef('NdrConformantStringUnmarshall', 4, (c) =>
	engine(c).conformantStringUnmarshall(c.arg(1), c.arg(2), mustAlloc(c))
);
ndrDef('NdrFixedArrayUnmarshall', 4, (c) => engine(c).fixedArrayUnmarshall(c.arg(1), c.arg(2), mustAlloc(c)));

ndrDef('NdrPointerFree', 3, (c) => engine(c).pointerFree(c.arg(1), c.arg(2)));

// NdrClearOutParameters(pStubMsg, pFormat, ArgAddr): after a failed object call, frees what
// unmarshalling put under an [out] parameter and zeroes it, so the caller never sees a
// half-filled result
ndrDef('NdrClearOutParameters', 3, async (c) => {
	const ndr = engine(c);
	let fmt = c.arg(1);
	let arg = c.arg(2);
	if (ndr.get(SM.dwStubPhase) !== PROXY_UNMARSHAL || arg === 0) return;
	const saved = arg;
	let size = 0;
	const m = c.mem;
	if (isBasicPointer(m.readU8(fmt))) {
		const attr = m.readU8(fmt + 1);
		if (attr & FC_SIMPLE_POINTER) {
			m.zero(saved, simpleMem(m.readU8(fmt + 2)));
			return;
		}
		if (attr & FC_POINTER_DEREF) {
			size = 4;
			arg = m.readU32(arg);
		}
		fmt = (fmt + 2 + m.readI16(fmt + 2)) >>> 0;
		if (m.readU8(fmt) === FC_BIND_CONTEXT) {
			m.writeU32(arg, 0);
			return;
		}
	}
	await ndr.freeType(arg, fmt);
	if (size === 0) size = await ndr.memorySize(fmt);
	m.zero(saved, size);
});

// ---------------------------------------------------------------------------
// proxy side. `This` is the interface pointer inside a CStdProxyBuffer (lpVtbl, pProxyVtbl,
// RefCount, punkOuter, pChannel, pPSFactory), so the channel is at This+12; the proxy vtable
// is preceded by its header, whose last field is the interface IID pointer.

const proxyIid = (c: CoverageCall, self: number): number => c.mem.readU32(c.mem.readU32(self) - 4);
const channelOf = (ndr: Ndr): number => ndr.get(SM.pRpcChannelBuffer);

// NdrProxyInitialize(This, pRpcMsg, pStubMsg, pStubDescriptor, ProcNum)
ndrDef('NdrProxyInitialize', 5, async (c) => {
	const [self, msg, sm, desc, procNum] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const ndr = new Ndr(c, sm);
	ndr.clientInitialize(msg, desc, procNum);
	// object calls carry no RPC_FLAGS_VALID_BIT in the procedure number
	c.mem.writeU32(msg + MSG_PROCNUM, c.mem.readU32(msg + MSG_PROCNUM) & ~RPC_FLAGS_VALID_BIT);
	const channel = c.mem.readU32(self + 12);
	ndr.set(SM.pRpcChannelBuffer, channel);
	if (channel === 0) raise(CO_E_OBJNOTCONNECTED);
	await com(c, channel, CH_ADDREF, []);
	await com(c, channel, CH_GETDESTCTX, [sm + SM.dwDestContext, sm + SM.pvDestContext]);
});

// NdrProxyGetBuffer(This, pStubMsg): IRpcChannelBuffer::GetBuffer for BufferLength bytes
ndrDef('NdrProxyGetBuffer', 2, async (c) => {
	const [self, sm] = [c.arg(0), c.arg(1)];
	const ndr = new Ndr(c, sm);
	const msg = ndr.get(SM.RpcMsg);
	c.mem.writeU32(msg + MSG_LENGTH, ndr.get(SM.BufferLength));
	c.mem.writeU32(msg + MSG_DATAREP, NDR_LOCAL_DATA_REPRESENTATION);
	ndr.set(SM.dwStubPhase, PROXY_GETBUFFER);
	const hr = await com(c, channelOf(ndr), CH_GETBUFFER, [msg, proxyIid(c, self)]);
	ndr.set(SM.dwStubPhase, PROXY_MARSHAL);
	if (failed(hr)) raise(hr);
	ndr.set(SM.Buffer, c.mem.readU32(msg + MSG_BUFFER));
	c.mem.writeU8(sm + SM.fBufferValid, 1);
	resetPtrState(c, sm);
});

// NdrProxySendReceive(This, pStubMsg): sends what was marshalled, takes the reply as the buffer
// to unmarshall from; a server fault (RPC_E_FAULT) raises the server's status
ndrDef('NdrProxySendReceive', 2, async (c) => {
	const sm = c.arg(1);
	const ndr = new Ndr(c, sm);
	const msg = ndr.get(SM.RpcMsg);
	const used = (ndr.get(SM.Buffer) - c.mem.readU32(msg + MSG_BUFFER)) >>> 0;
	if (c.mem.readU32(msg + MSG_LENGTH) < used) raise(RPC_S_INTERNAL_ERROR);
	c.mem.writeU32(msg + MSG_LENGTH, used);
	c.mem.writeU8(sm + SM.fBufferValid, 0);
	ndr.set(SM.dwStubPhase, PROXY_SENDRECEIVE);
	const status = c.scratch(4);
	let hr: number;
	let st: number;
	try {
		hr = await com(c, channelOf(ndr), CH_SENDRECEIVE, [msg, status]);
		st = c.mem.readU32(status);
	} finally {
		c.mem.heapFree(status);
	}
	ndr.set(SM.dwStubPhase, PROXY_UNMARSHAL);
	if (failed(hr)) raise(hr === RPC_E_FAULT ? st : hr);
	const buffer = c.mem.readU32(msg + MSG_BUFFER);
	ndr.set(SM.Buffer, buffer);
	ndr.set(SM.BufferStart, buffer);
	ndr.set(SM.BufferEnd, buffer + c.mem.readU32(msg + MSG_LENGTH));
	c.mem.writeU8(sm + SM.fBufferValid, 1);
});

// NdrProxyFreeBuffer(This, pStubMsg): frees a valid message buffer and drops the channel
// reference NdrProxyInitialize took
ndrDef('NdrProxyFreeBuffer', 2, async (c) => {
	const sm = c.arg(1);
	const ndr = new Ndr(c, sm);
	const channel = channelOf(ndr);
	if (channel === 0) return;
	if (c.mem.readU8(sm + SM.fBufferValid) === 1) {
		const msg = ndr.get(SM.RpcMsg);
		c.mem.writeU32(msg + MSG_FLAGS, c.mem.readU32(msg + MSG_FLAGS) & ~RPC_BUFFER_PARTIAL);
		await com(c, channel, CH_FREEBUFFER, [msg]);
	}
	await com(c, channel, CH_RELEASE, []);
	ndr.set(SM.pRpcChannelBuffer, 0);
});

// ---------------------------------------------------------------------------
// stub side. `This` is a CStdStubBuffer's lpVtbl field; the vtable follows the 16-byte
// CInterfaceStubHeader whose first field is the IID pointer. A delegating CStdStubBuffer2
// keeps the base interface's stub buffer just before lpVtbl.

// NdrStubInitialize(pRpcMsg, pStubMsg, pStubDescriptor, pRpcChannelBuffer)
ndrDef('NdrStubInitialize', 4, async (c) => {
	const [msg, sm, desc, channel] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const ndr = new Ndr(c, sm);
	ndr.serverInitialize(msg, desc);
	ndr.set(SM.pRpcChannelBuffer, channel);
	if (c.mem.readU32(desc + DESC_VERSION) > NDR_VERSION) raise(RPC_X_WRONG_STUB_VERSION);
	await com(c, channel, CH_GETDESTCTX, [sm + SM.dwDestContext, sm + SM.pvDestContext]);
});

// NdrStubGetBuffer(This, pRpcChannelBuffer, pStubMsg): the reply buffer from the channel
ndrDef('NdrStubGetBuffer', 3, async (c) => {
	const [self, channel, sm] = [c.arg(0), c.arg(1), c.arg(2)];
	const ndr = new Ndr(c, sm);
	const msg = ndr.get(SM.RpcMsg);
	c.mem.writeU32(msg + MSG_LENGTH, ndr.get(SM.BufferLength));
	c.mem.writeU32(msg + MSG_DATAREP, NDR_LOCAL_DATA_REPRESENTATION);
	const piid = c.mem.readU32(c.mem.readU32(self) - 16);
	const hr = await com(c, channel, CH_GETBUFFER, [msg, piid]);
	if (failed(hr)) raise(hr);
	ndr.set(SM.Buffer, c.mem.readU32(msg + MSG_BUFFER));
	c.mem.writeU8(sm + SM.fBufferValid, 1);
	resetPtrState(c, sm);
});

// NdrStubForwardingFunction(This, pChannel, pmsg, pdwStubPhase): a method the derived
// interface inherits goes to the base interface's stub, IRpcStubBuffer::Invoke(pmsg, pChannel)
ndrDef('NdrStubForwardingFunction', 4, async (c) => {
	const [self, channel, msg] = [c.arg(0), c.arg(1), c.arg(2)];
	const base = c.mem.readU32(self - 4);
	if (base === 0) raise(CO_E_OBJNOTCONNECTED);
	const hr = await com(c, base, STUB_INVOKE, [msg, channel]);
	if (failed(hr)) raise(hr);
});

// ---------------------------------------------------------------------------
// NdrServerCall(pRpcMsg): the /Oi interpreter for a non-object procedure. The procedure comes
// from the server interface's MIDL_SERVER_INFO (pStubDesc, DispatchTable, ProcString,
// FmtStringOffset, ThunkTable); its parameters are unmarshalled into an argument block, the
// manager routine runs on it, the [out] parameters and the return value are marshalled into
// a reply buffer, and everything the unmarshalling allocated is freed.

interface ArgEntry {
	fmt: number;
	pArg: number;
	ppArg: number;
	isOut: boolean;
	isOutOnly: boolean;
	isReturn: boolean;
	isBasetype: boolean;
	dontCallFreeInst: boolean;
}

ndrDef('NdrServerCall', 1, async (c) => {
	const m = c.mem;
	const msg = c.arg(0);
	const info = m.readU32(m.readU32(msg + MSG_IFINFO) + 0x3c);
	const desc = m.readU32(info);
	const dispatch = m.readU32(info + 4);
	const procs = m.readU32(info + 8);
	const thunks = m.readU32(info + 16);
	const procNum = m.readU32(msg + MSG_PROCNUM);
	let f = (procs + m.readU16(m.readU32(info + 12) + procNum * 2)) >>> 0;
	const hasRpcFlags = (m.readU8(f + 1) & Oi_HAS_RPCFLAGS) !== 0;
	const stackSize = m.readU16(f + (hasRpcFlags ? 8 : 4));
	const types = m.readU32(desc + DESC_FORMAT_TYPES);

	const sm = c.scratch(SM.size);
	const args = c.scratch(stackSize + 8);
	const cell = c.scratch(4);
	const ndr = new Ndr(c, sm);
	const queue: ArgEntry[] = [];
	const entry = (e: Partial<ArgEntry>): ArgEntry => ({
		fmt: 0,
		pArg: 0,
		ppArg: 0,
		isOut: false,
		isOutOnly: false,
		isReturn: false,
		isBasetype: false,
		dontCallFreeInst: false,
		...e,
	});
	try {
		ndr.serverInitialize(msg, desc);
		ndr.set(SM.StackTop, args);
		f += hasRpcFlags ? 10 : 6;
		const handle = m.readU8(f);
		if (handle === FC_BIND_PRIMITIVE) {
			let slot = args + m.readU16(f + 2);
			if (m.readU8(f + 1) & HANDLE_PARAM_IS_VIA_PTR) slot = m.readU32(slot);
			m.writeU32(slot, m.readU32(msg + MSG_HANDLE));
		}
		if (handle === FC_BIND_PRIMITIVE) f += 4;
		else if (handle === FC_BIND_CONTEXT || handle === FC_BIND_GENERIC) f += 6;

		let argList = args;
		let modifier = 0;
		let hasReturn = false;
		params: for (;;) {
			const kind = m.readU8(f);
			const typeAt = (p: number): number => (types + m.readI16(p)) >>> 0;
			switch (kind) {
				case FC_IN_PARAM_BASETYPE: {
					const t = m.readU8(f + 1);
					const b = ndr.get(SM.Buffer);
					if (t === FC_CHAR || t === FC_BYTE || t === FC_SMALL || t === FC_USMALL) {
						m.writeU32(argList, m.readU8(b));
						ndr.set(SM.Buffer, b + 1);
					} else if (t === FC_ENUM16 || t === FC_WCHAR || t === FC_SHORT || t === FC_USHORT) {
						const a = align(b, 1);
						m.writeU32(argList, m.readU16(a));
						ndr.set(SM.Buffer, a + 2);
					} else if (t === FC_LONG || t === FC_ULONG || t === FC_ENUM32 || t === FC_ERROR_STATUS_T) {
						const a = align(b, 3);
						m.writeU32(argList, m.readU32(a));
						ndr.set(SM.Buffer, a + 4);
					} else if (t === FC_HYPER) {
						const a = align(b, 7);
						m.copyBlock(argList, a, 8);
						ndr.set(SM.Buffer, a + 8);
					} else if (t !== FC_IGNORE) raise(RPC_S_INTERNAL_ERROR);
					queue.push(entry({ fmt: f + 1, pArg: argList, isBasetype: true }));
					argList += t === FC_HYPER ? 8 : 4;
					f += 2;
					continue;
				}
				case FC_IN_PARAM_NO_FREE_INST:
				case FC_IN_PARAM:
				case FC_IN_OUT_PARAM: {
					const tf = typeAt(f + 2);
					const slot = argList;
					argList += 4;
					let ppArg = slot;
					// structs travel by value in the argument block itself
					if (isByValue(m.readU8(tf))) {
						m.writeU32(cell, slot);
						ppArg = cell;
					}
					await ndr.unmarshallType(ppArg, tf, false);
					queue.push(
						entry({
							fmt: tf,
							pArg: m.readU32(ppArg),
							isOut: kind === FC_IN_OUT_PARAM,
							dontCallFreeInst: kind === FC_IN_PARAM_NO_FREE_INST,
						})
					);
					const stack = m.readU8(f + 1) * 4;
					if (stack > 4) argList += stack - 4;
					f += 4;
					continue;
				}
				case FC_OUT_PARAM:
					queue.push(entry({ fmt: typeAt(f + 2), ppArg: argList, isOut: true, isOutOnly: true }));
					argList += 4;
					f += 4;
					continue;
				case FC_RETURN_PARAM: {
					const tf = typeAt(f + 2);
					if (m.readU8(tf) === FC_BIND_CONTEXT) raise(RPC_S_INTERNAL_ERROR);
					queue.push(
						isByValue(m.readU8(tf))
							? entry({ fmt: tf, pArg: argList, isOut: true, isReturn: true })
							: entry({ fmt: tf, ppArg: argList, isOut: true, isReturn: true })
					);
					modifier--;
					hasReturn = true;
					break params;
				}
				case FC_RETURN_PARAM_BASETYPE:
					queue.push(entry({ fmt: f + 1, pArg: argList, isOut: true, isReturn: true, isBasetype: true }));
					modifier--;
					hasReturn = true;
					break params;
				default:
					break params;
			}
		}
		for (const q of queue) {
			if (!q.isOutOnly) continue;
			await ndr.outInit(q.fmt, q.ppArg);
			q.pArg = m.readU32(q.ppArg);
		}
		const msgBuffer = m.readU32(msg + MSG_BUFFER);
		if (m.readU32(msg + MSG_LENGTH) < ndr.get(SM.Buffer) - msgBuffer) raise(RPC_X_BAD_STUB_DATA);
		ndr.setBit(BIT_HAS_RETURN, hasReturn);

		const thunk = thunks !== 0 ? m.readU32(thunks + procNum * 4) : 0;
		if (thunk !== 0) await guest(c, thunk, [sm]);
		else {
			const epv = m.readU32(msg + MSG_EPV);
			const fn = m.readU32((epv !== 0 ? epv : dispatch) + procNum * 4);
			let argNum = stackSize >>> 2;
			if (argNum) argNum += modifier;
			const list = Array.from({ length: Math.max(0, argNum) }, (_, i) => m.readU32(args + i * 4));
			const r = await guest(c, fn, list);
			if (hasReturn) m.writeU32(args + argNum * 4, r);
		}

		ndr.set(SM.Memory, 0);
		for (const q of queue) {
			if (!q.isOut) continue;
			if (q.isReturn) {
				if (q.isBasetype) {
					ndr.set(SM.BufferLength, ndr.get(SM.BufferLength) + 16);
					continue;
				}
				if (q.ppArg !== 0) q.pArg = m.readU32(q.ppArg);
			}
			await ndr.sizeType(q.pArg, q.fmt);
		}
		ndr.replyBuffer(ndr.get(SM.BufferLength));
		for (const q of queue) {
			if (!q.isOut) continue;
			if (q.isBasetype) ndr.simpleMarshall(q.pArg, m.readU8(q.fmt));
			else await ndr.marshallType(q.pArg, q.fmt);
		}
		const reply = m.readU32(msg + MSG_BUFFER);
		const used = ndr.get(SM.Buffer) - reply;
		if (m.readU32(msg + MSG_LENGTH) < used) raise(RPC_X_BAD_STUB_DATA);
		m.writeU32(msg + MSG_LENGTH, used);
	} finally {
		try {
			const deferred: ArgEntry[] = [];
			for (const q of queue) {
				if (q.isBasetype) continue;
				const fc = m.readU8(q.fmt);
				// pointers to simple types may size another parameter's data: freed last
				if (isBasicPointer(fc) && m.readU8(q.fmt + 1) & FC_SIMPLE_POINTER) {
					deferred.push(q);
					continue;
				}
				ndr.setBit(BIT_DONT_CALL_FREE_INST, q.dontCallFreeInst);
				await ndr.freeType(q.pArg, q.fmt);
				if (isArrayOrString(fc) && q.pArg !== 0) {
					if (q.pArg < ndr.get(SM.BufferStart) || q.pArg > ndr.get(SM.BufferEnd)) await ndr.free(q.pArg);
				}
			}
			for (const q of deferred) await ndr.pointerFree(q.pArg, q.fmt);
		} finally {
			m.heapFree(cell);
			m.heapFree(args);
			m.heapFree(sm);
			PTR_STATES.get(c.host)?.delete(sm);
		}
	}
});
