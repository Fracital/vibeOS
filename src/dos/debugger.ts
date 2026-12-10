// Diagnostic debugger for vibeDOS: zero-overhead when disabled, flat typed-array
// instruction trace ring buffer, exception/interrupt log, I/O port spin detector,
// CPU mode transition log, IDE/INT 13h disk log, breakpoints, and stall detection.

export type CpuModeName = 'RM' | 'PM16' | 'PM32' | 'Paged' | 'V86' | 'LM64';

export type InterruptEventType = 'hw_irq' | 'sw_int' | 'exception';

export type DiskIoSource = 'int13' | 'ata';

export type DiskIoDirection = 'read' | 'write' | 'control';

export type PortDirection = 'read' | 'write';

export type BreakpointPortDirection = 'read' | 'write' | 'both';

// Bit layout for the compact per-instruction modeFlags byte.
export const MODE_FLAG_MODE_MASK = 0x07;
export const MODE_FLAG_PAGING = 0x08;
export const MODE_FLAG_CS32 = 0x10;
export const MODE_FLAG_USER = 0x20;
export const MODE_FLAG_IF = 0x40;
export const MODE_FLAG_HALTED = 0x80;

const MODE_TO_CODE: Record<CpuModeName, number> = {
	RM: 0,
	PM16: 1,
	PM32: 2,
	Paged: 3,
	V86: 4,
	LM64: 5,
};

const CODE_TO_MODE: readonly CpuModeName[] = ['RM', 'PM16', 'PM32', 'Paged', 'V86', 'LM64'];

const MAX_OPCODE_BYTES = 8;
const DEFAULT_TRACE_CAPACITY = 4096;
const DEFAULT_EVENT_CAPACITY = 512;
const DEFAULT_DISK_CAPACITY = 256;
const DEFAULT_MODE_CAPACITY = 256;
const DEFAULT_HOT_PORT_THRESHOLD = 5000;
const DEFAULT_STALL_INSN_THRESHOLD = 500_000;
const DEFAULT_STALL_PC_WINDOW = 64;

export interface InstructionTraceEntry {
	cycle: number;
	cs: number;
	eip: number;
	eax: number;
	ecx: number;
	edx: number;
	ebx: number;
	esp: number;
	ebp: number;
	esi: number;
	edi: number;
	eflags: number;
	cr0: number;
	opcodeBytes: Uint8Array;
	modeFlags: number;
	mode: CpuModeName;
}

export interface InterruptEvent {
	vector: number;
	errorCode: number | null;
	cr2: number;
	cs: number;
	eip: number;
	cycle: number;
	type: InterruptEventType;
}

export interface PortActivitySummary {
	port: number;
	reads: number;
	writes: number;
	total: number;
	lastReadValue: number;
	lastWriteValue: number;
	lastCycle: number;
}

export interface HotPortSpinEvent {
	port: number;
	direction: PortDirection;
	consecutiveCount: number;
	lastValue: number;
	cs: number;
	eip: number;
	cycle: number;
}

export interface ModeTransitionEvent {
	fromMode: CpuModeName;
	toMode: CpuModeName;
	cycle: number;
	cs: number;
	eip: number;
	cr0: number;
	cr3: number;
}

export interface DiskIoEvent {
	cycle: number;
	source: DiskIoSource;
	command: number;
	commandName: string;
	drive: number;
	lba: number;
	sectorCount: number;
	direction: DiskIoDirection;
	status: number;
}

export interface ExecBreakpointHit {
	id: number;
	linearAddr: number;
	cs: number;
	eip: number;
	cycle: number;
}

export interface PortBreakpointHit {
	id: number;
	port: number;
	direction: PortDirection;
	value: number;
	cs: number;
	eip: number;
	cycle: number;
}

export interface ExceptionTrapHit {
	id: number;
	event: InterruptEvent;
}

export type ExecBreakpointCallback = (hit: ExecBreakpointHit) => void;
export type PortBreakpointCallback = (hit: PortBreakpointHit) => void;
export type ExceptionTrapCallback = (hit: ExceptionTrapHit) => void;
export type StallCallback = (report: StallReport) => void;
export type HotPortSpinCallback = (event: HotPortSpinEvent) => void;

export interface CpuSnapshot {
	cycle: number;
	cs: number;
	eip: number;
	linearPc: number;
	eax: number;
	ecx: number;
	edx: number;
	ebx: number;
	esp: number;
	ebp: number;
	esi: number;
	edi: number;
	eflags: number;
	cr0: number;
	cr2: number;
	cr3: number;
	mode: CpuModeName;
	halted: boolean;
}

export interface StallReport {
	reason: string;
	detectedAtCycle: number;
	insnCountInLoop: number;
	cs: number;
	eip: number;
	linearPc: number;
	pcRangeMin: number;
	pcRangeMax: number;
	mode: CpuModeName;
	cr0: number;
	cr2: number;
	cr3: number;
	eflags: number;
	regs: {
		eax: number;
		ecx: number;
		edx: number;
		ebx: number;
		esp: number;
		ebp: number;
		esi: number;
		edi: number;
	};
	codeBytes: Uint8Array;
	topPolledPorts: PortActivitySummary[];
	hotPortSpins: HotPortSpinEvent[];
	recentExceptions: InterruptEvent[];
	recentDiskIo: DiskIoEvent[];
	recentModes: ModeTransitionEvent[];
}

export interface VibeDosDebuggerOptions {
	enabled?: boolean;
	traceCapacity?: number;
	eventCapacity?: number;
	diskCapacity?: number;
	modeCapacity?: number;
	hotPortThreshold?: number;
	stallInsnThreshold?: number;
	stallPcWindow?: number;
	readCodeBytes?: (linearAddr: number, length: number) => Uint8Array;
	onStall?: StallCallback;
	onHotPortSpin?: HotPortSpinCallback;
}

export interface FormatReportOptions {
	traceTail?: number;
	maxPorts?: number;
	maxEvents?: number;
	maxDiskIo?: number;
	maxModes?: number;
	title?: string;
}

// Structural interfaces for non-invasive machine attachment without coupling to internal module edits.
export interface DebuggableCpuLike {
	readonly regs: Uint32Array;
	readonly sregs: Uint16Array;
	readonly segCache?: ReadonlyArray<{ base: number; is32: boolean }>;
	eip: number;
	eflags: number;
	readonly cr0: number;
	readonly cr2: number;
	readonly cr3: number;
	cpl?: number;
	halted: boolean;
	cycles: number;
	step?: () => boolean;
}

export interface DebuggableMemoryLike {
	in8(port: number): number;
	out8(port: number, value: number): void;
	in16?(port: number): number;
	out16?(port: number, value: number): void;
	in32?(port: number): number;
	out32?(port: number, value: number): void;
	read8(physAddr: number): number;
}

export interface DebuggableMachineLike {
	readonly cpu: DebuggableCpuLike;
	readonly memory: DebuggableMemoryLike;
}

interface ExecBreakpointEntry {
	id: number;
	linearAddr: number;
	callback?: ExecBreakpointCallback;
}

interface PortBreakpointEntry {
	id: number;
	port: number;
	direction: BreakpointPortDirection;
	callback?: PortBreakpointCallback;
}

interface ExceptionTrapEntry {
	id: number;
	vector: number;
	callback?: ExceptionTrapCallback;
}

interface InternalPortStats {
	port: number;
	reads: number;
	writes: number;
	lastReadValue: number;
	lastWriteValue: number;
	lastCycle: number;
}

export function detectCpuMode(
	cr0: number,
	eflags: number,
	csIs32: boolean,
	isLongMode = false
): CpuModeName {
	if (isLongMode) return 'LM64';
	if ((cr0 & 1) === 0) return 'RM';
	if ((eflags & 0x20000) !== 0) return 'V86';
	if ((cr0 & 0x80000000) !== 0) return 'Paged';
	return csIs32 ? 'PM32' : 'PM16';
}

export function encodeModeFlags(
	mode: CpuModeName,
	cr0: number,
	eflags: number,
	csIs32: boolean,
	cpl = 0,
	halted = false
): number {
	let flags = MODE_TO_CODE[mode] & MODE_FLAG_MODE_MASK;
	if ((cr0 & 0x80000000) !== 0) flags |= MODE_FLAG_PAGING;
	if (csIs32) flags |= MODE_FLAG_CS32;
	if ((cpl & 3) !== 0) flags |= MODE_FLAG_USER;
	if ((eflags & 0x0200) !== 0) flags |= MODE_FLAG_IF;
	if (halted) flags |= MODE_FLAG_HALTED;
	return flags;
}

export function decodeModeFromFlags(modeFlags: number): CpuModeName {
	const idx = modeFlags & MODE_FLAG_MODE_MASK;
	return CODE_TO_MODE[idx] ?? 'RM';
}

function hex(value: number, width: number): string {
	return (value >>> 0).toString(16).toUpperCase().padStart(width, '0');
}

function formatBytesHex(bytes: Uint8Array): string {
	if (bytes.length === 0) return '(none)';
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		if (i > 0) out += ' ';
		out += hex(bytes[i] & 0xFF, 2);
	}
	return out;
}

function ataCommandName(cmd: number): string {
	switch (cmd & 0xFF) {
		case 0x20:
		case 0x21:
			return 'READ_SECTORS';
		case 0x24:
			return 'READ_SECTORS_EXT';
		case 0x30:
		case 0x31:
			return 'WRITE_SECTORS';
		case 0x34:
			return 'WRITE_SECTORS_EXT';
		case 0xC4:
			return 'READ_MULTIPLE';
		case 0xC5:
			return 'WRITE_MULTIPLE';
		case 0xC6:
			return 'SET_MULTIPLE_MODE';
		case 0xC8:
			return 'READ_DMA';
		case 0xCA:
			return 'WRITE_DMA';
		case 0xEC:
			return 'IDENTIFY_DEVICE';
		case 0xA1:
			return 'IDENTIFY_PACKET_DEVICE';
		case 0x91:
			return 'INIT_DEV_PARAMS';
		case 0xEF:
			return 'SET_FEATURES';
		case 0xE7:
			return 'FLUSH_CACHE';
		default:
			return `ATA_0x${hex(cmd & 0xFF, 2)}`;
	}
}

function int13CommandName(ah: number): string {
	switch (ah & 0xFF) {
		case 0x00:
			return 'RESET_DISK';
		case 0x01:
			return 'GET_STATUS';
		case 0x02:
			return 'READ_CHS';
		case 0x03:
			return 'WRITE_CHS';
		case 0x08:
			return 'GET_DRIVE_PARAMS';
		case 0x15:
			return 'GET_DISK_TYPE';
		case 0x41:
			return 'EXT_CHECK';
		case 0x42:
			return 'EXT_READ_LBA';
		case 0x43:
			return 'EXT_WRITE_LBA';
		case 0x48:
			return 'EXT_GET_PARAMS';
		default:
			return `INT13_AH_0x${hex(ah & 0xFF, 2)}`;
	}
}

function exceptionVectorName(vector: number): string {
	switch (vector & 0xFF) {
		case 0x00: return '#DE';
		case 0x01: return '#DB';
		case 0x02: return 'NMI';
		case 0x03: return '#BP';
		case 0x04: return '#OF';
		case 0x05: return '#BR';
		case 0x06: return '#UD';
		case 0x07: return '#NM';
		case 0x08: return '#DF';
		case 0x0A: return '#TS';
		case 0x0B: return '#NP';
		case 0x0C: return '#SS';
		case 0x0D: return '#GP';
		case 0x0E: return '#PF';
		case 0x10: return '#MF';
		case 0x11: return '#AC';
		case 0x12: return '#MC';
		case 0x13: return '#XM';
		default: return `VEC_0x${hex(vector & 0xFF, 2)}`;
	}
}

export class VibeDosDebugger {
	enabled: boolean;

	// Flat typed-array instruction trace ring buffer.
	readonly traceCapacity: number;
	private readonly traceCycle: Float64Array;
	private readonly traceCs: Uint16Array;
	private readonly traceEip: Uint32Array;
	private readonly traceEax: Uint32Array;
	private readonly traceEcx: Uint32Array;
	private readonly traceEdx: Uint32Array;
	private readonly traceEbx: Uint32Array;
	private readonly traceEsp: Uint32Array;
	private readonly traceEbp: Uint32Array;
	private readonly traceEsi: Uint32Array;
	private readonly traceEdi: Uint32Array;
	private readonly traceEflags: Uint32Array;
	private readonly traceCr0: Uint32Array;
	private readonly traceOpcodeBytes: Uint8Array;
	private readonly traceOpcodeLen: Uint8Array;
	private readonly traceModeFlags: Uint8Array;
	private traceWriteIdx = 0;
	private traceTotalCount = 0;

	// Exception and interrupt ring buffer.
	readonly eventCapacity: number;
	private readonly events: Array<InterruptEvent | undefined>;
	private eventWriteIdx = 0;
	private eventTotalCount = 0;

	// IDE / INT 13h disk log ring buffer.
	readonly diskCapacity: number;
	private readonly diskLog: Array<DiskIoEvent | undefined>;
	private diskWriteIdx = 0;
	private diskTotalCount = 0;
	totalSectorsRead = 0;
	totalSectorsWritten = 0;
	totalDiskOps = 0;

	// CPU mode transition log ring buffer.
	readonly modeCapacity: number;
	private readonly modeLog: Array<ModeTransitionEvent | undefined>;
	private modeWriteIdx = 0;
	private modeTotalCount = 0;
	private currentMode: CpuModeName = 'RM';
	private hasInitialMode = false;

	// I/O port activity map and hot-port spin detector.
	readonly hotPortThreshold: number;
	private readonly portStats = new Map<number, InternalPortStats>();
	private lastPolledPort = -1;
	private lastPolledDir: PortDirection = 'read';
	private consecutivePortCount = 0;
	private hotPortReportedForRun = false;
	private readonly hotPortSpins: HotPortSpinEvent[] = [];

	// Breakpoints and watchpoints.
	private nextBpId = 1;
	private readonly execBreakpoints = new Map<number, ExecBreakpointEntry[]>();
	private readonly portBreakpoints = new Map<number, PortBreakpointEntry[]>();
	private readonly exceptionTraps = new Map<number, ExceptionTrapEntry[]>();
	private hasExecBreakpoints = false;
	private hasPortBreakpoints = false;
	private hasExceptionTraps = false;
	breakpointHitCount = 0;
	lastExecBreakpointHit: ExecBreakpointHit | null = null;
	lastPortBreakpointHit: PortBreakpointHit | null = null;
	lastExceptionTrapHit: ExceptionTrapHit | null = null;

	// Automatic stall / spin-loop detector state.
	readonly stallInsnThreshold: number;
	readonly stallPcWindow: number;
	private stallWindowCs = -1;
	private stallWindowMinPc = 0;
	private stallWindowMaxPc = 0;
	private stallWindowInsnCount = 0;
	private stallWindowDiskOps = 0;
	private stallWindowVideoFrames = 0;
	private videoProgressCounter = 0;
	private stallTriggeredForWindow = false;
	lastStallReport: StallReport | null = null;

	// Latest CPU snapshot for reports and breakpoint context.
	private lastSnapshot: CpuSnapshot = {
		cycle: 0,
		cs: 0,
		eip: 0,
		linearPc: 0,
		eax: 0,
		ecx: 0,
		edx: 0,
		ebx: 0,
		esp: 0,
		ebp: 0,
		esi: 0,
		edi: 0,
		eflags: 0x0002,
		cr0: 0,
		cr2: 0,
		cr3: 0,
		mode: 'RM',
		halted: false,
	};

	private readCodeBytes?: (linearAddr: number, length: number) => Uint8Array;
	private onStall?: StallCallback;
	private onHotPortSpin?: HotPortSpinCallback;
	private detachCleanup: (() => void) | null = null;

	constructor(options?: VibeDosDebuggerOptions) {
		this.enabled = options?.enabled ?? false;
		this.traceCapacity = Math.max(1, Math.floor(options?.traceCapacity ?? DEFAULT_TRACE_CAPACITY));
		this.eventCapacity = Math.max(1, Math.floor(options?.eventCapacity ?? DEFAULT_EVENT_CAPACITY));
		this.diskCapacity = Math.max(1, Math.floor(options?.diskCapacity ?? DEFAULT_DISK_CAPACITY));
		this.modeCapacity = Math.max(1, Math.floor(options?.modeCapacity ?? DEFAULT_MODE_CAPACITY));
		this.hotPortThreshold = Math.max(1, Math.floor(options?.hotPortThreshold ?? DEFAULT_HOT_PORT_THRESHOLD));
		this.stallInsnThreshold = Math.max(1, Math.floor(options?.stallInsnThreshold ?? DEFAULT_STALL_INSN_THRESHOLD));
		this.stallPcWindow = Math.max(1, Math.floor(options?.stallPcWindow ?? DEFAULT_STALL_PC_WINDOW));
		this.readCodeBytes = options?.readCodeBytes;
		this.onStall = options?.onStall;
		this.onHotPortSpin = options?.onHotPortSpin;

		this.traceCycle = new Float64Array(this.traceCapacity);
		this.traceCs = new Uint16Array(this.traceCapacity);
		this.traceEip = new Uint32Array(this.traceCapacity);
		this.traceEax = new Uint32Array(this.traceCapacity);
		this.traceEcx = new Uint32Array(this.traceCapacity);
		this.traceEdx = new Uint32Array(this.traceCapacity);
		this.traceEbx = new Uint32Array(this.traceCapacity);
		this.traceEsp = new Uint32Array(this.traceCapacity);
		this.traceEbp = new Uint32Array(this.traceCapacity);
		this.traceEsi = new Uint32Array(this.traceCapacity);
		this.traceEdi = new Uint32Array(this.traceCapacity);
		this.traceEflags = new Uint32Array(this.traceCapacity);
		this.traceCr0 = new Uint32Array(this.traceCapacity);
		this.traceOpcodeBytes = new Uint8Array(this.traceCapacity * MAX_OPCODE_BYTES);
		this.traceOpcodeLen = new Uint8Array(this.traceCapacity);
		this.traceModeFlags = new Uint8Array(this.traceCapacity);

		this.events = new Array<InterruptEvent | undefined>(this.eventCapacity);
		this.diskLog = new Array<DiskIoEvent | undefined>(this.diskCapacity);
		this.modeLog = new Array<ModeTransitionEvent | undefined>(this.modeCapacity);
	}

	get traceCount(): number {
		return Math.min(this.traceTotalCount, this.traceCapacity);
	}

	get traceTotal(): number {
		return this.traceTotalCount;
	}

	get eventCount(): number {
		return Math.min(this.eventTotalCount, this.eventCapacity);
	}

	get diskLogCount(): number {
		return Math.min(this.diskTotalCount, this.diskCapacity);
	}

	get modeTransitionCount(): number {
		return Math.min(this.modeTotalCount, this.modeCapacity);
	}

	setCallbacks(callbacks: {
		readCodeBytes?: (linearAddr: number, length: number) => Uint8Array;
		onStall?: StallCallback;
		onHotPortSpin?: HotPortSpinCallback;
	}): void {
		if (callbacks.readCodeBytes !== undefined) this.readCodeBytes = callbacks.readCodeBytes;
		if (callbacks.onStall !== undefined) this.onStall = callbacks.onStall;
		if (callbacks.onHotPortSpin !== undefined) this.onHotPortSpin = callbacks.onHotPortSpin;
	}

	reset(): void {
		this.traceWriteIdx = 0;
		this.traceTotalCount = 0;
		this.eventWriteIdx = 0;
		this.eventTotalCount = 0;
		this.events.fill(undefined);
		this.diskWriteIdx = 0;
		this.diskTotalCount = 0;
		this.diskLog.fill(undefined);
		this.totalSectorsRead = 0;
		this.totalSectorsWritten = 0;
		this.totalDiskOps = 0;
		this.modeWriteIdx = 0;
		this.modeTotalCount = 0;
		this.modeLog.fill(undefined);
		this.currentMode = 'RM';
		this.hasInitialMode = false;
		this.portStats.clear();
		this.lastPolledPort = -1;
		this.consecutivePortCount = 0;
		this.hotPortReportedForRun = false;
		this.hotPortSpins.length = 0;
		this.breakpointHitCount = 0;
		this.lastExecBreakpointHit = null;
		this.lastPortBreakpointHit = null;
		this.lastExceptionTrapHit = null;
		this.stallWindowCs = -1;
		this.stallWindowMinPc = 0;
		this.stallWindowMaxPc = 0;
		this.stallWindowInsnCount = 0;
		this.stallWindowDiskOps = 0;
		this.stallWindowVideoFrames = 0;
		this.videoProgressCounter = 0;
		this.stallTriggeredForWindow = false;
		this.lastStallReport = null;
	}

	// Mark external video/framebuffer progress so active animation or text updates do not look like a stall.
	markVideoProgress(): void {
		if (!this.enabled) return;
		this.videoProgressCounter++;
		this.resetPortSpinCounter();
	}

	private resetPortSpinCounter(): void {
		this.lastPolledPort = -1;
		this.consecutivePortCount = 0;
		this.hotPortReportedForRun = false;
	}

	// Record one executed instruction into the flat typed-array ring buffer.
	// Returns true if an execution breakpoint was hit.
	recordInstruction(
		cycle: number,
		cs: number,
		eip: number,
		linearPc: number,
		eax: number,
		ecx: number,
		edx: number,
		ebx: number,
		esp: number,
		ebp: number,
		esi: number,
		edi: number,
		eflags: number,
		cr0: number,
		cr2: number,
		cr3: number,
		modeFlags: number,
		opcodeBytes?: ArrayLike<number> | null,
		opcodeLen = 0
	): boolean {
		if (!this.enabled) return false;

		const idx = this.traceWriteIdx;
		this.traceCycle[idx] = cycle;
		this.traceCs[idx] = cs & 0xFFFF;
		this.traceEip[idx] = eip >>> 0;
		this.traceEax[idx] = eax >>> 0;
		this.traceEcx[idx] = ecx >>> 0;
		this.traceEdx[idx] = edx >>> 0;
		this.traceEbx[idx] = ebx >>> 0;
		this.traceEsp[idx] = esp >>> 0;
		this.traceEbp[idx] = ebp >>> 0;
		this.traceEsi[idx] = esi >>> 0;
		this.traceEdi[idx] = edi >>> 0;
		this.traceEflags[idx] = eflags >>> 0;
		this.traceCr0[idx] = cr0 >>> 0;
		this.traceModeFlags[idx] = modeFlags & 0xFF;

		const clampedLen = opcodeBytes ? Math.min(MAX_OPCODE_BYTES, Math.max(0, opcodeLen || opcodeBytes.length)) : 0;
		this.traceOpcodeLen[idx] = clampedLen;
		const byteBase = idx * MAX_OPCODE_BYTES;
		for (let i = 0; i < clampedLen; i++) {
			this.traceOpcodeBytes[byteBase + i] = (opcodeBytes as ArrayLike<number>)[i] & 0xFF;
		}

		this.traceWriteIdx = idx + 1 === this.traceCapacity ? 0 : idx + 1;
		this.traceTotalCount++;

		const mode = decodeModeFromFlags(modeFlags);
		this.updateSnapshot(
			cycle, cs, eip, linearPc,
			eax, ecx, edx, ebx, esp, ebp, esi, edi,
			eflags, cr0, cr2, cr3, mode, (modeFlags & MODE_FLAG_HALTED) !== 0
		);

		if (!this.hasInitialMode) {
			this.currentMode = mode;
			this.hasInitialMode = true;
		} else if (mode !== this.currentMode) {
			this.recordModeTransition(this.currentMode, mode, cycle, cs, eip, cr0, cr3);
		}

		this.updateStallDetector(cs & 0xFFFF, linearPc >>> 0, 1);

		if (this.hasExecBreakpoints) {
			return this.checkExecBreakpoint(linearPc >>> 0, cs & 0xFFFF, eip >>> 0, cycle);
		}
		return false;
	}

	// Fast batch-sampling entry point when stepping the CPU in chunks (e.g. stepFrame)
	// without per-instruction instrumentation overhead.
	sampleBatchProgress(snapshot: CpuSnapshot, executedInsns: number, codeBytes?: Uint8Array): StallReport | null {
		if (!this.enabled) return null;

		const prevMode = this.currentMode;
		this.updateSnapshot(
			snapshot.cycle,
			snapshot.cs,
			snapshot.eip,
			snapshot.linearPc,
			snapshot.eax,
			snapshot.ecx,
			snapshot.edx,
			snapshot.ebx,
			snapshot.esp,
			snapshot.ebp,
			snapshot.esi,
			snapshot.edi,
			snapshot.eflags,
			snapshot.cr0,
			snapshot.cr2,
			snapshot.cr3,
			snapshot.mode,
			snapshot.halted
		);

		if (!this.hasInitialMode) {
			this.currentMode = snapshot.mode;
			this.hasInitialMode = true;
		} else if (snapshot.mode !== prevMode) {
			this.recordModeTransition(prevMode, snapshot.mode, snapshot.cycle, snapshot.cs, snapshot.eip, snapshot.cr0, snapshot.cr3);
		}

		if (executedInsns > 0) {
			this.updateStallDetector(snapshot.cs & 0xFFFF, snapshot.linearPc >>> 0, executedInsns, codeBytes);
		}

		return this.lastStallReport;
	}

	private updateSnapshot(
		cycle: number,
		cs: number,
		eip: number,
		linearPc: number,
		eax: number,
		ecx: number,
		edx: number,
		ebx: number,
		esp: number,
		ebp: number,
		esi: number,
		edi: number,
		eflags: number,
		cr0: number,
		cr2: number,
		cr3: number,
		mode: CpuModeName,
		halted: boolean
	): void {
		const s = this.lastSnapshot;
		s.cycle = cycle;
		s.cs = cs & 0xFFFF;
		s.eip = eip >>> 0;
		s.linearPc = linearPc >>> 0;
		s.eax = eax >>> 0;
		s.ecx = ecx >>> 0;
		s.edx = edx >>> 0;
		s.ebx = ebx >>> 0;
		s.esp = esp >>> 0;
		s.ebp = ebp >>> 0;
		s.esi = esi >>> 0;
		s.edi = edi >>> 0;
		s.eflags = eflags >>> 0;
		s.cr0 = cr0 >>> 0;
		s.cr2 = cr2 >>> 0;
		s.cr3 = cr3 >>> 0;
		s.mode = mode;
		s.halted = halted;
	}

	recordInterrupt(
		vector: number,
		type: InterruptEventType,
		cs: number,
		eip: number,
		cycle: number,
		errorCode: number | null = null,
		cr2 = 0
	): boolean {
		if (!this.enabled) return false;

		const event: InterruptEvent = {
			vector: vector & 0xFF,
			errorCode: errorCode === null ? null : (errorCode >>> 0),
			cr2: cr2 >>> 0,
			cs: cs & 0xFFFF,
			eip: eip >>> 0,
			cycle,
			type,
		};

		this.events[this.eventWriteIdx] = event;
		this.eventWriteIdx = this.eventWriteIdx + 1 === this.eventCapacity ? 0 : this.eventWriteIdx + 1;
		this.eventTotalCount++;

		if (this.hasExceptionTraps) {
			const traps = this.exceptionTraps.get(event.vector);
			if (traps && traps.length > 0) {
				for (let i = 0; i < traps.length; i++) {
					const trap = traps[i];
					const hit: ExceptionTrapHit = { id: trap.id, event };
					this.breakpointHitCount++;
					this.lastExceptionTrapHit = hit;
					if (trap.callback) trap.callback(hit);
				}
				return true;
			}
		}
		return false;
	}

	recordException(
		vector: number,
		errorCode: number | null,
		cr2: number,
		cs: number,
		eip: number,
		cycle: number
	): boolean {
		if (!this.enabled) return false;
		return this.recordInterrupt(vector, 'exception', cs, eip, cycle, errorCode, cr2);
	}

	recordPortRead(port: number, value: number, cycle = this.lastSnapshot.cycle): boolean {
		if (!this.enabled) return false;
		return this.recordPortAccess(port & 0xFFFF, 'read', value >>> 0, cycle);
	}

	recordPortWrite(port: number, value: number, cycle = this.lastSnapshot.cycle): boolean {
		if (!this.enabled) return false;
		return this.recordPortAccess(port & 0xFFFF, 'write', value >>> 0, cycle);
	}

	private recordPortAccess(port: number, direction: PortDirection, value: number, cycle: number): boolean {
		let stats = this.portStats.get(port);
		if (!stats) {
			stats = {
				port,
				reads: 0,
				writes: 0,
				lastReadValue: 0,
				lastWriteValue: 0,
				lastCycle: cycle,
			};
			this.portStats.set(port, stats);
		}
		if (direction === 'read') {
			stats.reads++;
			stats.lastReadValue = value;
		} else {
			stats.writes++;
			stats.lastWriteValue = value;
		}
		stats.lastCycle = cycle;

		// Hot-port spin detector: consecutive accesses to the same port without other port activity or progress.
		if (port === this.lastPolledPort) {
			this.consecutivePortCount++;
			if (this.consecutivePortCount > this.hotPortThreshold && !this.hotPortReportedForRun) {
				this.hotPortReportedForRun = true;
				const spinEvent: HotPortSpinEvent = {
					port,
					direction,
					consecutiveCount: this.consecutivePortCount,
					lastValue: value,
					cs: this.lastSnapshot.cs,
					eip: this.lastSnapshot.eip,
					cycle,
				};
				this.hotPortSpins.push(spinEvent);
				if (this.hotPortSpins.length > 64) {
					this.hotPortSpins.shift();
				}
				if (this.onHotPortSpin) {
					this.onHotPortSpin(spinEvent);
				}
			}
		} else {
			this.lastPolledPort = port;
			this.lastPolledDir = direction;
			this.consecutivePortCount = 1;
			this.hotPortReportedForRun = false;
		}

		if (this.hasPortBreakpoints) {
			const bps = this.portBreakpoints.get(port);
			if (bps && bps.length > 0) {
				let hitAny = false;
				for (let i = 0; i < bps.length; i++) {
					const bp = bps[i];
					if (bp.direction !== 'both' && bp.direction !== direction) continue;
					hitAny = true;
					const hit: PortBreakpointHit = {
						id: bp.id,
						port,
						direction,
						value,
						cs: this.lastSnapshot.cs,
						eip: this.lastSnapshot.eip,
						cycle,
					};
					this.breakpointHitCount++;
					this.lastPortBreakpointHit = hit;
					if (bp.callback) bp.callback(hit);
				}
				return hitAny;
			}
		}
		return false;
	}

	recordModeTransition(
		fromMode: CpuModeName,
		toMode: CpuModeName,
		cycle: number,
		cs: number,
		eip: number,
		cr0: number,
		cr3: number
	): void {
		if (!this.enabled) return;

		this.currentMode = toMode;
		this.hasInitialMode = true;
		this.resetPortSpinCounter();

		const entry: ModeTransitionEvent = {
			fromMode,
			toMode,
			cycle,
			cs: cs & 0xFFFF,
			eip: eip >>> 0,
			cr0: cr0 >>> 0,
			cr3: cr3 >>> 0,
		};
		this.modeLog[this.modeWriteIdx] = entry;
		this.modeWriteIdx = this.modeWriteIdx + 1 === this.modeCapacity ? 0 : this.modeWriteIdx + 1;
		this.modeTotalCount++;
	}

	recordDiskIo(
		source: DiskIoSource,
		command: number,
		drive: number,
		lba: number,
		sectorCount: number,
		direction: DiskIoDirection = 'read',
		status = 0,
		cycle = this.lastSnapshot.cycle
	): void {
		if (!this.enabled) return;

		const cmdByte = command & 0xFF;
		const entry: DiskIoEvent = {
			cycle,
			source,
			command: cmdByte,
			commandName: source === 'ata' ? ataCommandName(cmdByte) : int13CommandName(cmdByte),
			drive: drive & 0xFF,
			lba,
			sectorCount,
			direction,
			status: status & 0xFF,
		};

		this.diskLog[this.diskWriteIdx] = entry;
		this.diskWriteIdx = this.diskWriteIdx + 1 === this.diskCapacity ? 0 : this.diskWriteIdx + 1;
		this.diskTotalCount++;
		this.totalDiskOps++;
		if (direction === 'read') {
			this.totalSectorsRead += Math.max(0, sectorCount);
		} else if (direction === 'write') {
			this.totalSectorsWritten += Math.max(0, sectorCount);
		}
		this.resetPortSpinCounter();
	}

	// Breakpoints & watchpoints API.
	addExecBreakpoint(linearAddr: number, callback?: ExecBreakpointCallback): number {
		const addr = linearAddr >>> 0;
		const id = this.nextBpId++;
		let list = this.execBreakpoints.get(addr);
		if (!list) {
			list = [];
			this.execBreakpoints.set(addr, list);
		}
		list.push({ id, linearAddr: addr, callback });
		this.hasExecBreakpoints = true;
		return id;
	}

	removeExecBreakpoint(id: number): boolean {
		for (const [addr, list] of this.execBreakpoints) {
			const idx = list.findIndex((bp) => bp.id === id);
			if (idx !== -1) {
				list.splice(idx, 1);
				if (list.length === 0) this.execBreakpoints.delete(addr);
				this.hasExecBreakpoints = this.execBreakpoints.size > 0;
				return true;
			}
		}
		return false;
	}

	addPortBreakpoint(
		port: number,
		callback?: PortBreakpointCallback,
		direction: BreakpointPortDirection = 'both'
	): number {
		const p = port & 0xFFFF;
		const id = this.nextBpId++;
		let list = this.portBreakpoints.get(p);
		if (!list) {
			list = [];
			this.portBreakpoints.set(p, list);
		}
		list.push({ id, port: p, direction, callback });
		this.hasPortBreakpoints = true;
		return id;
	}

	removePortBreakpoint(id: number): boolean {
		for (const [port, list] of this.portBreakpoints) {
			const idx = list.findIndex((bp) => bp.id === id);
			if (idx !== -1) {
				list.splice(idx, 1);
				if (list.length === 0) this.portBreakpoints.delete(port);
				this.hasPortBreakpoints = this.portBreakpoints.size > 0;
				return true;
			}
		}
		return false;
	}

	addExceptionTrap(vector: number, callback?: ExceptionTrapCallback): number {
		const vec = vector & 0xFF;
		const id = this.nextBpId++;
		let list = this.exceptionTraps.get(vec);
		if (!list) {
			list = [];
			this.exceptionTraps.set(vec, list);
		}
		list.push({ id, vector: vec, callback });
		this.hasExceptionTraps = true;
		return id;
	}

	removeExceptionTrap(id: number): boolean {
		for (const [vec, list] of this.exceptionTraps) {
			const idx = list.findIndex((t) => t.id === id);
			if (idx !== -1) {
				list.splice(idx, 1);
				if (list.length === 0) this.exceptionTraps.delete(vec);
				this.hasExceptionTraps = this.exceptionTraps.size > 0;
				return true;
			}
		}
		return false;
	}

	clearBreakpoints(): void {
		this.execBreakpoints.clear();
		this.portBreakpoints.clear();
		this.exceptionTraps.clear();
		this.hasExecBreakpoints = false;
		this.hasPortBreakpoints = false;
		this.hasExceptionTraps = false;
	}

	checkExecBreakpoint(linearAddr: number, cs: number, eip: number, cycle: number): boolean {
		if (!this.enabled || !this.hasExecBreakpoints) return false;
		const bps = this.execBreakpoints.get(linearAddr >>> 0);
		if (!bps || bps.length === 0) return false;
		for (let i = 0; i < bps.length; i++) {
			const bp = bps[i];
			const hit: ExecBreakpointHit = {
				id: bp.id,
				linearAddr: linearAddr >>> 0,
				cs: cs & 0xFFFF,
				eip: eip >>> 0,
				cycle,
			};
			this.breakpointHitCount++;
			this.lastExecBreakpointHit = hit;
			if (bp.callback) bp.callback(hit);
		}
		return true;
	}

	private updateStallDetector(cs: number, linearPc: number, insnDelta: number, explicitCodeBytes?: Uint8Array): void {
		// Reset window if disk or video progress happened since window started.
		if (
			this.stallWindowCs !== cs ||
			this.totalDiskOps !== this.stallWindowDiskOps ||
			this.videoProgressCounter !== this.stallWindowVideoFrames
		) {
			this.resetStallWindow(cs, linearPc);
			this.stallWindowInsnCount = insnDelta;
			return;
		}

		const nextMin = linearPc < this.stallWindowMinPc ? linearPc : this.stallWindowMinPc;
		const nextMax = linearPc > this.stallWindowMaxPc ? linearPc : this.stallWindowMaxPc;
		if (nextMax - nextMin >= this.stallPcWindow) {
			this.resetStallWindow(cs, linearPc);
			this.stallWindowInsnCount = insnDelta;
			return;
		}

		this.stallWindowMinPc = nextMin;
		this.stallWindowMaxPc = nextMax;
		this.stallWindowInsnCount += insnDelta;

		if (this.stallWindowInsnCount >= this.stallInsnThreshold && !this.stallTriggeredForWindow) {
			this.stallTriggeredForWindow = true;
			const report = this.buildStallReport(explicitCodeBytes);
			this.lastStallReport = report;
			if (this.onStall) {
				this.onStall(report);
			}
		}
	}

	private resetStallWindow(cs: number, linearPc: number): void {
		this.stallWindowCs = cs;
		this.stallWindowMinPc = linearPc;
		this.stallWindowMaxPc = linearPc;
		this.stallWindowInsnCount = 0;
		this.stallWindowDiskOps = this.totalDiskOps;
		this.stallWindowVideoFrames = this.videoProgressCounter;
		this.stallTriggeredForWindow = false;
	}

	private getCodeBytesAtCurrentPc(explicitBytes?: Uint8Array): Uint8Array {
		if (explicitBytes && explicitBytes.length > 0) {
			return explicitBytes.slice(0, 16);
		}
		if (this.readCodeBytes) {
			try {
				const bytes = this.readCodeBytes(this.lastSnapshot.linearPc, 16);
				if (bytes && bytes.length > 0) return bytes.slice(0, 16);
			} catch {
				// Fall back to trace buffer bytes below.
			}
		}
		if (this.traceTotalCount > 0) {
			const lastIdx = (this.traceWriteIdx - 1 + this.traceCapacity) % this.traceCapacity;
			const len = this.traceOpcodeLen[lastIdx];
			if (len > 0) {
				const base = lastIdx * MAX_OPCODE_BYTES;
				return this.traceOpcodeBytes.slice(base, base + len);
			}
		}
		return new Uint8Array(0);
	}

	private buildStallReport(explicitCodeBytes?: Uint8Array): StallReport {
		const s = this.lastSnapshot;
		const span = (this.stallWindowMaxPc - this.stallWindowMinPc) + 1;
		const codeBytes = this.getCodeBytesAtCurrentPc(explicitCodeBytes);
		return {
			reason: `Spin-loop detected: ${this.stallWindowInsnCount} insns in ${span}-byte range at ${hex(s.cs, 4)}:${hex(s.eip, 8)} (${s.mode})`,
			detectedAtCycle: s.cycle,
			insnCountInLoop: this.stallWindowInsnCount,
			cs: s.cs,
			eip: s.eip,
			linearPc: s.linearPc,
			pcRangeMin: this.stallWindowMinPc >>> 0,
			pcRangeMax: this.stallWindowMaxPc >>> 0,
			mode: s.mode,
			cr0: s.cr0,
			cr2: s.cr2,
			cr3: s.cr3,
			eflags: s.eflags,
			regs: {
				eax: s.eax,
				ecx: s.ecx,
				edx: s.edx,
				ebx: s.ebx,
				esp: s.esp,
				ebp: s.ebp,
				esi: s.esi,
				edi: s.edi,
			},
			codeBytes,
			topPolledPorts: this.getTopPorts(10),
			hotPortSpins: this.getHotPortSpins(),
			recentExceptions: this.getEvents(16),
			recentDiskIo: this.getDiskLog(16),
			recentModes: this.getModeTransitions(16),
		};
	}

	// Readback queries (chronological order, oldest to newest).
	getTrace(limit = this.traceCapacity): InstructionTraceEntry[] {
		const count = Math.min(this.traceTotalCount, this.traceCapacity);
		const take = Math.min(count, Math.max(0, limit));
		if (take === 0) return [];

		const out: InstructionTraceEntry[] = new Array(take);
		const startOffset = count - take;
		const oldestIdx = this.traceTotalCount >= this.traceCapacity ? this.traceWriteIdx : 0;

		for (let i = 0; i < take; i++) {
			const idx = (oldestIdx + startOffset + i) % this.traceCapacity;
			const opLen = this.traceOpcodeLen[idx];
			const opBase = idx * MAX_OPCODE_BYTES;
			const opcodeBytes = this.traceOpcodeBytes.slice(opBase, opBase + opLen);
			const modeFlags = this.traceModeFlags[idx];
			out[i] = {
				cycle: this.traceCycle[idx],
				cs: this.traceCs[idx],
				eip: this.traceEip[idx],
				eax: this.traceEax[idx],
				ecx: this.traceEcx[idx],
				edx: this.traceEdx[idx],
				ebx: this.traceEbx[idx],
				esp: this.traceEsp[idx],
				ebp: this.traceEbp[idx],
				esi: this.traceEsi[idx],
				edi: this.traceEdi[idx],
				eflags: this.traceEflags[idx],
				cr0: this.traceCr0[idx],
				opcodeBytes,
				modeFlags,
				mode: decodeModeFromFlags(modeFlags),
			};
		}
		return out;
	}

	getEvents(limit = this.eventCapacity): InterruptEvent[] {
		const count = Math.min(this.eventTotalCount, this.eventCapacity);
		const take = Math.min(count, Math.max(0, limit));
		if (take === 0) return [];

		const out: InterruptEvent[] = [];
		const startOffset = count - take;
		const oldestIdx = this.eventTotalCount >= this.eventCapacity ? this.eventWriteIdx : 0;
		for (let i = 0; i < take; i++) {
			const entry = this.events[(oldestIdx + startOffset + i) % this.eventCapacity];
			if (entry) out.push(entry);
		}
		return out;
	}

	getDiskLog(limit = this.diskCapacity): DiskIoEvent[] {
		const count = Math.min(this.diskTotalCount, this.diskCapacity);
		const take = Math.min(count, Math.max(0, limit));
		if (take === 0) return [];

		const out: DiskIoEvent[] = [];
		const startOffset = count - take;
		const oldestIdx = this.diskTotalCount >= this.diskCapacity ? this.diskWriteIdx : 0;
		for (let i = 0; i < take; i++) {
			const entry = this.diskLog[(oldestIdx + startOffset + i) % this.diskCapacity];
			if (entry) out.push(entry);
		}
		return out;
	}

	getModeTransitions(limit = this.modeCapacity): ModeTransitionEvent[] {
		const count = Math.min(this.modeTotalCount, this.modeCapacity);
		const take = Math.min(count, Math.max(0, limit));
		if (take === 0) return [];

		const out: ModeTransitionEvent[] = [];
		const startOffset = count - take;
		const oldestIdx = this.modeTotalCount >= this.modeCapacity ? this.modeWriteIdx : 0;
		for (let i = 0; i < take; i++) {
			const entry = this.modeLog[(oldestIdx + startOffset + i) % this.modeCapacity];
			if (entry) out.push(entry);
		}
		return out;
	}

	getPortStats(port: number): PortActivitySummary | null {
		const stats = this.portStats.get(port & 0xFFFF);
		if (!stats) return null;
		return {
			port: stats.port,
			reads: stats.reads,
			writes: stats.writes,
			total: stats.reads + stats.writes,
			lastReadValue: stats.lastReadValue,
			lastWriteValue: stats.lastWriteValue,
			lastCycle: stats.lastCycle,
		};
	}

	getTopPorts(limit = 12): PortActivitySummary[] {
		const list: PortActivitySummary[] = [];
		for (const s of this.portStats.values()) {
			list.push({
				port: s.port,
				reads: s.reads,
				writes: s.writes,
				total: s.reads + s.writes,
				lastReadValue: s.lastReadValue,
				lastWriteValue: s.lastWriteValue,
				lastCycle: s.lastCycle,
			});
		}
		list.sort((a, b) => b.total - a.total || a.port - b.port);
		return list.slice(0, Math.max(0, limit));
	}

	getHotPortSpins(): HotPortSpinEvent[] {
		return this.hotPortSpins.slice();
	}

	getLastSnapshot(): CpuSnapshot {
		return { ...this.lastSnapshot };
	}

	// Non-invasive runtime instrumentation for an existing VibeDosMachine.
	// Wraps memory I/O port methods and optionally cpu.step without modifying core files.
	attachToMachine(
		machine: DebuggableMachineLike,
		options?: { tracePorts?: boolean; traceInstructions?: boolean }
	): void {
		this.detachFromMachine();

		const tracePorts = options?.tracePorts ?? true;
		const traceInstructions = options?.traceInstructions ?? false;
		const cleanups: Array<() => void> = [];
		const cpu = machine.cpu;
		const mem = machine.memory;

		this.readCodeBytes = (linearAddr: number, length: number): Uint8Array => {
			const out = new Uint8Array(length);
			for (let i = 0; i < length; i++) {
				out[i] = mem.read8((linearAddr + i) >>> 0) & 0xFF;
			}
			return out;
		};

		if (tracePorts) {
			const origIn8 = mem.in8.bind(mem);
			const origOut8 = mem.out8.bind(mem);
			mem.in8 = (port: number): number => {
				const v = origIn8(port);
				if (this.enabled) this.recordPortRead(port, v, cpu.cycles);
				return v;
			};
			mem.out8 = (port: number, value: number): void => {
				if (this.enabled) this.recordPortWrite(port, value, cpu.cycles);
				origOut8(port, value);
			};
			cleanups.push(() => {
				mem.in8 = origIn8;
				mem.out8 = origOut8;
			});

			if (typeof mem.in16 === 'function' && typeof mem.out16 === 'function') {
				const origIn16 = mem.in16.bind(mem);
				const origOut16 = mem.out16.bind(mem);
				mem.in16 = (port: number): number => {
					const v = origIn16(port);
					if (this.enabled) this.recordPortRead(port, v, cpu.cycles);
					return v;
				};
				mem.out16 = (port: number, value: number): void => {
					if (this.enabled) this.recordPortWrite(port, value, cpu.cycles);
					origOut16(port, value);
				};
				cleanups.push(() => {
					mem.in16 = origIn16;
					mem.out16 = origOut16;
				});
			}

			if (typeof mem.in32 === 'function' && typeof mem.out32 === 'function') {
				const origIn32 = mem.in32.bind(mem);
				const origOut32 = mem.out32.bind(mem);
				mem.in32 = (port: number): number => {
					const v = origIn32(port);
					if (this.enabled) this.recordPortRead(port, v, cpu.cycles);
					return v;
				};
				mem.out32 = (port: number, value: number): void => {
					if (this.enabled) this.recordPortWrite(port, value, cpu.cycles);
					origOut32(port, value);
				};
				cleanups.push(() => {
					mem.in32 = origIn32;
					mem.out32 = origOut32;
				});
			}
		}

		if (traceInstructions && typeof cpu.step === 'function') {
			const origStep = cpu.step.bind(cpu);
			const opcodeScratch = new Uint8Array(MAX_OPCODE_BYTES);
			cpu.step = (): boolean => {
				if (!this.enabled) return origStep();
				const cs = cpu.sregs[1] & 0xFFFF;
				const eip = cpu.eip >>> 0;
				const csCache = cpu.segCache?.[1];
				const csBase = csCache ? csCache.base : (cs << 4);
				const csIs32 = csCache ? csCache.is32 : false;
				const linearPc = (csBase + eip) >>> 0;
				for (let i = 0; i < MAX_OPCODE_BYTES; i++) {
					opcodeScratch[i] = mem.read8((linearPc + i) >>> 0) & 0xFF;
				}
				const mode = detectCpuMode(cpu.cr0, cpu.eflags, csIs32);
				const modeFlags = encodeModeFlags(mode, cpu.cr0, cpu.eflags, csIs32, cpu.cpl ?? 0, cpu.halted);
				const bpHit = this.recordInstruction(
					cpu.cycles,
					cs,
					eip,
					linearPc,
					cpu.regs[0],
					cpu.regs[1],
					cpu.regs[2],
					cpu.regs[3],
					cpu.regs[4],
					cpu.regs[5],
					cpu.regs[6],
					cpu.regs[7],
					cpu.eflags,
					cpu.cr0,
					cpu.cr2,
					cpu.cr3,
					modeFlags,
					opcodeScratch,
					MAX_OPCODE_BYTES
				);
				if (bpHit) return false;
				return origStep();
			};
			cleanups.push(() => {
				cpu.step = origStep;
			});
		}

		this.detachCleanup = () => {
			for (let i = cleanups.length - 1; i >= 0; i--) {
				cleanups[i]();
			}
		};
	}

	detachFromMachine(): void {
		if (this.detachCleanup) {
			this.detachCleanup();
			this.detachCleanup = null;
		}
	}

	// Crisp, copy-pasteable diagnostic report for CLI terminals and the vibeBox Debug Drawer.
	formatReport(options?: FormatReportOptions): string {
		const traceTail = options?.traceTail ?? 16;
		const maxPorts = options?.maxPorts ?? 10;
		const maxEvents = options?.maxEvents ?? 16;
		const maxDiskIo = options?.maxDiskIo ?? 16;
		const maxModes = options?.maxModes ?? 16;

		const s = this.lastSnapshot;
		const stall = this.lastStallReport;
		const status = stall
			? 'STALL'
			: this.breakpointHitCount > 0
				? 'BREAKPOINT'
				: s.halted
					? 'HALTED'
					: 'ACTIVE';
		const title = options?.title ?? 'vibeDOS Diagnostic Report';
		const codeBytes = stall ? stall.codeBytes : this.getCodeBytesAtCurrentPc();

		const lines: string[] = [];
		lines.push(`=== ${title} [${status}] ===`);
		lines.push(
			`State: mode=${s.mode} cycle=${s.cycle} CS:EIP=${hex(s.cs, 4)}:${hex(s.eip, 8)} linear=0x${hex(s.linearPc, 8)} halted=${s.halted}`
		);
		lines.push(
			`Regs:  EAX=${hex(s.eax, 8)} EBX=${hex(s.ebx, 8)} ECX=${hex(s.ecx, 8)} EDX=${hex(s.edx, 8)}`
		);
		lines.push(
			`       ESP=${hex(s.esp, 8)} EBP=${hex(s.ebp, 8)} ESI=${hex(s.esi, 8)} EDI=${hex(s.edi, 8)}`
		);
		lines.push(
			`Ctrl:  EFLAGS=${hex(s.eflags, 8)} CR0=${hex(s.cr0, 8)} CR2=${hex(s.cr2, 8)} CR3=${hex(s.cr3, 8)}`
		);
		lines.push(`Code:  [${formatBytesHex(codeBytes)}]`);

		if (stall) {
			lines.push('');
			lines.push('-- Stall / Spin-Loop Detection --');
			lines.push(`Reason: ${stall.reason}`);
			lines.push(
				`Window: 0x${hex(stall.pcRangeMin, 8)}..0x${hex(stall.pcRangeMax, 8)} (${stall.insnCountInLoop} insns)`
			);
		}

		const modes = this.getModeTransitions(maxModes);
		if (modes.length > 0) {
			lines.push('');
			lines.push(`-- Mode Transitions (${modes.length}/${this.modeTotalCount}) --`);
			for (const m of modes) {
				lines.push(
					`  @${m.cycle} ${m.fromMode} -> ${m.toMode} at ${hex(m.cs, 4)}:${hex(m.eip, 8)} CR0=${hex(m.cr0, 8)} CR3=${hex(m.cr3, 8)}`
				);
			}
		}

		const topPorts = this.getTopPorts(maxPorts);
		if (topPorts.length > 0) {
			lines.push('');
			lines.push(`-- Top I/O Ports (${topPorts.length}/${this.portStats.size}) --`);
			for (const p of topPorts) {
				lines.push(
					`  0x${hex(p.port, 4)}: total=${p.total} (R=${p.reads} last=0x${hex(p.lastReadValue, 2)}, W=${p.writes} last=0x${hex(p.lastWriteValue, 2)})`
				);
			}
		}

		if (this.hotPortSpins.length > 0) {
			lines.push('');
			lines.push(`-- Hot-Port Spins (${this.hotPortSpins.length}) --`);
			for (const sp of this.hotPortSpins) {
				lines.push(
					`  @${sp.cycle} port 0x${hex(sp.port, 4)} (${sp.direction}) x${sp.consecutiveCount} last=0x${hex(sp.lastValue, 2)} at ${hex(sp.cs, 4)}:${hex(sp.eip, 8)}`
				);
			}
		}

		const events = this.getEvents(maxEvents);
		if (events.length > 0) {
			lines.push('');
			lines.push(`-- Recent Exceptions & Interrupts (${events.length}/${this.eventTotalCount}) --`);
			for (const ev of events) {
				const errStr = ev.errorCode !== null ? ` err=0x${hex(ev.errorCode, 4)}` : '';
				const cr2Str = ev.vector === 0x0E ? ` CR2=0x${hex(ev.cr2, 8)}` : '';
				const vecLabel = ev.type === 'exception' ? exceptionVectorName(ev.vector) : `INT 0x${hex(ev.vector, 2)}`;
				lines.push(
					`  @${ev.cycle} [${ev.type}] ${vecLabel} (0x${hex(ev.vector, 2)})${errStr}${cr2Str} at ${hex(ev.cs, 4)}:${hex(ev.eip, 8)}`
				);
			}
		}

		const diskEntries = this.getDiskLog(maxDiskIo);
		if (diskEntries.length > 0) {
			lines.push('');
			lines.push(
				`-- Recent Disk I/O (${diskEntries.length}/${this.diskTotalCount}, read=${this.totalSectorsRead} sectors, write=${this.totalSectorsWritten} sectors) --`
			);
			for (const d of diskEntries) {
				lines.push(
					`  @${d.cycle} [${d.source}] ${d.commandName} drv=0x${hex(d.drive, 2)} lba=${d.lba} cnt=${d.sectorCount} dir=${d.direction} st=0x${hex(d.status, 2)}`
				);
			}
		}

		const trace = this.getTrace(traceTail);
		if (trace.length > 0) {
			lines.push('');
			lines.push(`-- Instruction Trace Tail (${trace.length}/${this.traceTotalCount}) --`);
			for (const t of trace) {
				lines.push(
					`  @${t.cycle} [${t.mode.padEnd(5, ' ')}] ${hex(t.cs, 4)}:${hex(t.eip, 8)} [${formatBytesHex(t.opcodeBytes)}] EAX=${hex(t.eax, 8)} EBX=${hex(t.ebx, 8)} ECX=${hex(t.ecx, 8)} EDX=${hex(t.edx, 8)} ESP=${hex(t.esp, 8)} FL=${hex(t.eflags, 8)}`
				);
			}
		}

		return lines.join('\n');
	}
}
