/**
 * VibeBin (VBIN v1) zero-copy little-endian binary wire protocol.
 *
 * Byte layout is 1:1 identical with `rust/crates/vibe-win/src/vbin_ipc.rs` for
 * hot IPC between WASM <-> JS and Worker <-> Main.
 */

export const VBIN_MAGIC = 0x4e49_4256; // "VBIN" little-endian
export const VBIN_VERSION = 1;
export const VBIN_HEADER_SIZE = 64;
export const VBIN_WINDOW_RECORD_SIZE = 24;
export const VBIN_POPUP_RECORD_SIZE = 8;

export const VBIN_MSG_TYPE = {
	FrameState: 1,
	InputBatch: 2,
	ShellCommand: 3,
	AudioEvent: 4,
	HotResumeDelta: 5,
} as const;

export type VbinMsgType = (typeof VBIN_MSG_TYPE)[keyof typeof VBIN_MSG_TYPE];

export const VBIN_FRAME_FLAGS = {
	DIRTY: 1 << 0,
	START_OPEN: 1 << 1,
	SEARCH_OPEN: 1 << 2,
	TRAY_OPEN: 1 << 3,
	MUTED: 1 << 4,
	HAS_DIRTY_RECT: 1 << 5,
} as const;

export const VBIN_WINDOW_FLAGS = {
	FOCUSED: 1 << 0,
	MINIMIZED: 1 << 1,
	MAXIMIZED: 1 << 2,
	IFRAME: 1 << 3,
	TOPMOST: 1 << 4,
} as const;

export interface VbinDirtyRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface VbinFrameHeader {
	version: number;
	msgType: VbinMsgType;
	frameSeq: number;
	flags: number;
	dirtyRect: VbinDirtyRect;
	nextHwnd: number;
	renderUs: number;
	windowCount: number;
	popupCount: number;
	editionId: number;
	cursorId: number;
	volumePct: number;
	soundEventId: number;
	stringTableOffset: number;
	stringTableBytes: number;
}

export interface VbinFrameMeta {
	msgType?: VbinMsgType;
	frameSeq: number;
	flags: number;
	dirtyRect?: VbinDirtyRect;
	nextHwnd: number;
	renderUs: number;
	editionId: number;
	cursorId: number;
	volumePct: number;
	soundEventId: number;
}

export interface VbinWindowInput {
	hwnd: number;
	x: number;
	y: number;
	w: number;
	h: number;
	zIndex: number;
	flags: number;
	appKind: number;
	title: string;
}

export interface VbinWindowRecord {
	hwnd: number;
	x: number;
	y: number;
	w: number;
	h: number;
	zIndex: number;
	flags: number;
	appKind: number;
	titleOff: number;
	titleLen: number;
	pad: number;
}

export interface VbinPopupRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface VbinTransferPort {
	postMessage(message: ArrayBuffer, transfer: Transferable[]): void;
}

const SHARED_TEXT_ENCODER = new TextEncoder();
const SHARED_TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

function isValidMsgType(value: number): value is VbinMsgType {
	return value >= 1 && value <= 5;
}

/**
 * Reusable pre-allocated VBIN v1 frame encoder.
 * Steady-state calls allocate 0 bytes on the JS heap.
 */
export class VbinFrameEncoder {
	private buf: ArrayBuffer;
	private bytes: Uint8Array<ArrayBuffer>;
	private view: DataView<ArrayBuffer>;

	constructor(initialCapacity = 16_384) {
		const cap = Math.max(VBIN_HEADER_SIZE, initialCapacity | 0);
		this.buf = new ArrayBuffer(cap);
		this.bytes = new Uint8Array(this.buf);
		this.view = new DataView(this.buf);
	}

	get capacity(): number {
		return this.buf.byteLength;
	}

	private ensureCapacity(requiredBytes: number): void {
		if (requiredBytes <= this.buf.byteLength) {
			return;
		}
		let nextCap = this.buf.byteLength;
		while (nextCap < requiredBytes) {
			nextCap *= 2;
		}
		const nextBuf = new ArrayBuffer(nextCap);
		new Uint8Array(nextBuf).set(this.bytes);
		this.buf = nextBuf;
		this.bytes = new Uint8Array(this.buf);
		this.view = new DataView(this.buf);
	}

	/**
	 * Encodes a VBIN v1 frame into the internal reusable buffer and returns a
	 * subarray view over the exact written bytes (0 heap allocations once warmed).
	 */
	encodeFrame(
		meta: VbinFrameMeta,
		windows: readonly VbinWindowInput[],
		popups: readonly VbinPopupRect[] = [],
	): Uint8Array<ArrayBuffer> {
		const winCount = windows.length;
		const popupCount = popups.length;
		if (winCount > 0xffff || popupCount > 0xffff) {
			throw new RangeError("VBIN window or popup count exceeds uint16");
		}

		const msgType = meta.msgType ?? VBIN_MSG_TYPE.FrameState;
		if (!isValidMsgType(msgType)) {
			throw new RangeError(`Invalid VBIN msgType: ${msgType}`);
		}

		const windowsBytes = winCount * VBIN_WINDOW_RECORD_SIZE;
		const popupsBytes = popupCount * VBIN_POPUP_RECORD_SIZE;
		const stringTableOffset = VBIN_HEADER_SIZE + windowsBytes + popupsBytes;

		// Worst-case UTF-8 expansion is 3 bytes per UTF-16 code unit.
		let maxStrBytes = 0;
		for (let i = 0; i < winCount; i++) {
			maxStrBytes += windows[i].title.length * 3;
		}
		this.ensureCapacity(stringTableOffset + maxStrBytes);

		const dv = this.view;
		const out = this.bytes;
		const dr = meta.dirtyRect;

		// 64-byte fixed frame header (string_table_bytes patched after encoding titles).
		dv.setUint32(0, VBIN_MAGIC, true);
		dv.setUint16(4, VBIN_VERSION, true);
		dv.setUint16(6, msgType, true);
		dv.setUint32(8, meta.frameSeq >>> 0, true);
		dv.setUint32(12, meta.flags >>> 0, true);
		dv.setUint16(16, dr ? dr.x & 0xffff : 0, true);
		dv.setUint16(18, dr ? dr.y & 0xffff : 0, true);
		dv.setUint16(20, dr ? dr.w & 0xffff : 0, true);
		dv.setUint16(22, dr ? dr.h & 0xffff : 0, true);
		dv.setUint32(24, meta.nextHwnd >>> 0, true);
		dv.setUint32(28, meta.renderUs >>> 0, true);
		dv.setUint16(32, winCount, true);
		dv.setUint16(34, popupCount, true);
		out[36] = meta.editionId & 0xff;
		out[37] = meta.cursorId & 0xff;
		out[38] = meta.volumePct & 0xff;
		out[39] = meta.soundEventId & 0xff;
		dv.setUint32(40, stringTableOffset >>> 0, true);
		// Zero reserved [48..64] via 4 aligned u32 stores.
		dv.setUint32(48, 0, true);
		dv.setUint32(52, 0, true);
		dv.setUint32(56, 0, true);
		dv.setUint32(60, 0, true);

		// 24-byte fixed window records + single-pass packed UTF-8 string table.
		let winOff = VBIN_HEADER_SIZE;
		let titleCursor = 0;
		for (let i = 0; i < winCount; i++) {
			const w = windows[i];
			const title = w.title;
			let titleLen = 0;
			if (title.length > 0) {
				if (titleCursor > 0xffff) {
					throw new RangeError("VBIN string table exceeds uint16 offset");
				}
				const res = SHARED_TEXT_ENCODER.encodeInto(
					title,
					out.subarray(stringTableOffset + titleCursor),
				);
				titleLen = res.written ?? 0;
				if (titleLen > 0xffff) {
					throw new RangeError("VBIN window title exceeds uint16 length");
				}
			}
			dv.setUint32(winOff, w.hwnd >>> 0, true);
			dv.setInt16(winOff + 4, w.x, true);
			dv.setInt16(winOff + 6, w.y, true);
			dv.setUint16(winOff + 8, w.w, true);
			dv.setUint16(winOff + 10, w.h, true);
			dv.setUint16(winOff + 12, w.zIndex, true);
			dv.setUint16(winOff + 14, w.flags, true);
			dv.setUint16(winOff + 16, w.appKind, true);
			dv.setUint16(winOff + 18, titleCursor, true);
			dv.setUint16(winOff + 20, titleLen, true);
			dv.setUint16(winOff + 22, 0, true);
			titleCursor += titleLen;
			winOff += VBIN_WINDOW_RECORD_SIZE;
		}
		dv.setUint32(44, titleCursor >>> 0, true);

		// 8-byte fixed popup rect records right after windows.
		let popupOff = VBIN_HEADER_SIZE + windowsBytes;
		for (let i = 0; i < popupCount; i++) {
			const p = popups[i];
			dv.setInt16(popupOff, p.x, true);
			dv.setInt16(popupOff + 2, p.y, true);
			dv.setUint16(popupOff + 4, p.w, true);
			dv.setUint16(popupOff + 6, p.h, true);
			popupOff += VBIN_POPUP_RECORD_SIZE;
		}

		return out.subarray(0, stringTableOffset + titleCursor);
	}

	/**
	 * Encodes a frame and returns a detached right-sized ArrayBuffer suitable
	 * for zero-copy `postMessage(buf, [buf])` transfer.
	 */
	encodeFrameToOwnedBuffer(
		meta: VbinFrameMeta,
		windows: readonly VbinWindowInput[],
		popups: readonly VbinPopupRect[] = [],
	): ArrayBuffer {
		const slice = this.encodeFrame(meta, windows, popups);
		const owned = new ArrayBuffer(slice.byteLength);
		new Uint8Array(owned).set(slice);
		return owned;
	}
}

/**
 * Zero-copy read-only view over a VBIN v1 binary frame.
 *
 * Call `bind(bytes)` on a single reused instance to decode steady-state frames
 * with 0 heap allocations and 0 string decoding unless `windowTitle(i)` is called.
 */
export class VbinFrameView {
	private bytes: Uint8Array = new Uint8Array(0);
	private dv: DataView = new DataView(new ArrayBuffer(0));
	private byteOffset = 0;
	private _windowCount = 0;
	private _popupCount = 0;
	private _popupOffset = VBIN_HEADER_SIZE;
	private _stringTableOffset = VBIN_HEADER_SIZE;
	private _stringTableBytes = 0;
	private sabDecodeScratch: Uint8Array<ArrayBuffer> | null = null;

	constructor(bytes?: Uint8Array) {
		if (bytes) {
			this.bind(bytes);
		}
	}

	static parse(bytes: Uint8Array): VbinFrameView {
		const view = new VbinFrameView();
		view.bind(bytes);
		return view;
	}

	/**
	 * Validates and binds this view to a VBIN v1 byte slice in place (0 allocations).
	 */
	bind(bytes: Uint8Array): this {
		if (bytes.byteLength < VBIN_HEADER_SIZE) {
			throw new RangeError(
				`VBIN buffer too short: expected >= ${VBIN_HEADER_SIZE}, got ${bytes.byteLength}`,
			);
		}
		// Reuse existing DataView if backed by the same underlying ArrayBuffer.
		if (
			this.dv.buffer !== bytes.buffer ||
			this.dv.byteOffset !== bytes.byteOffset ||
			this.dv.byteLength !== bytes.byteLength
		) {
			this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		}
		this.bytes = bytes;
		this.byteOffset = bytes.byteOffset;

		const magic = this.dv.getUint32(0, true);
		if (magic !== VBIN_MAGIC) {
			throw new Error(`Invalid VBIN magic: 0x${magic.toString(16)}`);
		}
		const version = this.dv.getUint16(4, true);
		if (version !== VBIN_VERSION) {
			throw new Error(`Unsupported VBIN version: ${version}`);
		}
		const msgType = this.dv.getUint16(6, true);
		if (!isValidMsgType(msgType)) {
			throw new Error(`Invalid VBIN msgType: ${msgType}`);
		}

		const windowCount = this.dv.getUint16(32, true);
		const popupCount = this.dv.getUint16(34, true);
		const stringTableOffset = this.dv.getUint32(40, true);
		const stringTableBytes = this.dv.getUint32(44, true);

		const popupOffset = VBIN_HEADER_SIZE + windowCount * VBIN_WINDOW_RECORD_SIZE;
		const popupsEnd = popupOffset + popupCount * VBIN_POPUP_RECORD_SIZE;
		if (stringTableOffset < popupsEnd) {
			throw new RangeError("VBIN string table overlaps fixed records");
		}
		const totalEnd = stringTableOffset + stringTableBytes;
		if (totalEnd > bytes.byteLength) {
			throw new RangeError(
				`VBIN buffer truncated: expected >= ${totalEnd}, got ${bytes.byteLength}`,
			);
		}

		this._windowCount = windowCount;
		this._popupCount = popupCount;
		this._popupOffset = popupOffset;
		this._stringTableOffset = stringTableOffset;
		this._stringTableBytes = stringTableBytes;
		return this;
	}

	get byteLength(): number {
		return this._stringTableOffset + this._stringTableBytes;
	}

	get version(): number {
		return this.dv.getUint16(4, true);
	}

	get msgType(): VbinMsgType {
		return this.dv.getUint16(6, true) as VbinMsgType;
	}

	get frameSeq(): number {
		return this.dv.getUint32(8, true);
	}

	get flags(): number {
		return this.dv.getUint32(12, true);
	}

	get dirtyRectX(): number {
		return this.dv.getUint16(16, true);
	}

	get dirtyRectY(): number {
		return this.dv.getUint16(18, true);
	}

	get dirtyRectW(): number {
		return this.dv.getUint16(20, true);
	}

	get dirtyRectH(): number {
		return this.dv.getUint16(22, true);
	}

	get nextHwnd(): number {
		return this.dv.getUint32(24, true);
	}

	get renderUs(): number {
		return this.dv.getUint32(28, true);
	}

	get windowCount(): number {
		return this._windowCount;
	}

	get popupCount(): number {
		return this._popupCount;
	}

	get editionId(): number {
		return this.bytes[36];
	}

	get cursorId(): number {
		return this.bytes[37];
	}

	get volumePct(): number {
		return this.bytes[38];
	}

	get soundEventId(): number {
		return this.bytes[39];
	}

	get stringTableOffset(): number {
		return this._stringTableOffset;
	}

	get stringTableBytes(): number {
		return this._stringTableBytes;
	}

	/**
	 * Reads the 64-byte header into `out` (reusable) or a newly allocated object.
	 */
	readHeader(out?: VbinFrameHeader): VbinFrameHeader {
		const dst = out ?? {
			version: 0,
			msgType: VBIN_MSG_TYPE.FrameState,
			frameSeq: 0,
			flags: 0,
			dirtyRect: { x: 0, y: 0, w: 0, h: 0 },
			nextHwnd: 0,
			renderUs: 0,
			windowCount: 0,
			popupCount: 0,
			editionId: 0,
			cursorId: 0,
			volumePct: 0,
			soundEventId: 0,
			stringTableOffset: 0,
			stringTableBytes: 0,
		};
		dst.version = this.version;
		dst.msgType = this.msgType;
		dst.frameSeq = this.frameSeq;
		dst.flags = this.flags;
		dst.dirtyRect.x = this.dirtyRectX;
		dst.dirtyRect.y = this.dirtyRectY;
		dst.dirtyRect.w = this.dirtyRectW;
		dst.dirtyRect.h = this.dirtyRectH;
		dst.nextHwnd = this.nextHwnd;
		dst.renderUs = this.renderUs;
		dst.windowCount = this._windowCount;
		dst.popupCount = this._popupCount;
		dst.editionId = this.editionId;
		dst.cursorId = this.cursorId;
		dst.volumePct = this.volumePct;
		dst.soundEventId = this.soundEventId;
		dst.stringTableOffset = this._stringTableOffset;
		dst.stringTableBytes = this._stringTableBytes;
		return dst;
	}

	/** Zero-alloc direct window scalar accessors. */
	windowHwnd(index: number): number {
		return this.dv.getUint32(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE, true);
	}

	windowX(index: number): number {
		return this.dv.getInt16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 4, true);
	}

	windowY(index: number): number {
		return this.dv.getInt16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 6, true);
	}

	windowW(index: number): number {
		return this.dv.getUint16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 8, true);
	}

	windowH(index: number): number {
		return this.dv.getUint16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 10, true);
	}

	windowZIndex(index: number): number {
		return this.dv.getUint16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 12, true);
	}

	windowFlags(index: number): number {
		return this.dv.getUint16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 14, true);
	}

	windowAppKind(index: number): number {
		return this.dv.getUint16(VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE + 16, true);
	}

	/**
	 * Reads a 24-byte fixed window record without decoding its title string.
	 */
	readWindow(index: number, out?: VbinWindowRecord): VbinWindowRecord {
		if (index < 0 || index >= this._windowCount) {
			throw new RangeError(`VBIN window index out of bounds: ${index}`);
		}
		const off = VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE;
		const dst = out ?? {
			hwnd: 0,
			x: 0,
			y: 0,
			w: 0,
			h: 0,
			zIndex: 0,
			flags: 0,
			appKind: 0,
			titleOff: 0,
			titleLen: 0,
			pad: 0,
		};
		dst.hwnd = this.dv.getUint32(off, true);
		dst.x = this.dv.getInt16(off + 4, true);
		dst.y = this.dv.getInt16(off + 6, true);
		dst.w = this.dv.getUint16(off + 8, true);
		dst.h = this.dv.getUint16(off + 10, true);
		dst.zIndex = this.dv.getUint16(off + 12, true);
		dst.flags = this.dv.getUint16(off + 14, true);
		dst.appKind = this.dv.getUint16(off + 16, true);
		dst.titleOff = this.dv.getUint16(off + 18, true);
		dst.titleLen = this.dv.getUint16(off + 20, true);
		dst.pad = this.dv.getUint16(off + 22, true);
		return dst;
	}

	/**
	 * Lazily decodes the UTF-8 title string for window `index`.
	 * Steady-state frames that never call this incur zero string decoding cost.
	 */
	windowTitle(index: number): string {
		if (index < 0 || index >= this._windowCount) {
			throw new RangeError(`VBIN window index out of bounds: ${index}`);
		}
		const off = VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE;
		const titleOff = this.dv.getUint16(off + 18, true);
		const titleLen = this.dv.getUint16(off + 20, true);
		if (titleLen === 0) {
			return "";
		}
		if (titleOff + titleLen > this._stringTableBytes) {
			throw new RangeError("VBIN window title bounds exceed string table");
		}
		const absStart = this._stringTableOffset + titleOff;
		const slice = this.bytes.subarray(absStart, absStart + titleLen);
		// TextDecoder.decode rejects SharedArrayBuffer-backed views per spec.
		if (
			typeof SharedArrayBuffer !== "undefined" &&
			this.bytes.buffer instanceof SharedArrayBuffer
		) {
			if (!this.sabDecodeScratch || this.sabDecodeScratch.byteLength < titleLen) {
				this.sabDecodeScratch = new Uint8Array(new ArrayBuffer(Math.max(256, titleLen)));
			}
			const tmp = this.sabDecodeScratch.subarray(0, titleLen);
			tmp.set(slice);
			return SHARED_TEXT_DECODER.decode(tmp);
		}
		return SHARED_TEXT_DECODER.decode(
			new Uint8Array(
				this.bytes.buffer as ArrayBuffer,
				this.byteOffset + absStart,
				titleLen,
			),
		);
	}

	/**
	 * Reads an 8-byte fixed popup rectangle record.
	 */
	readPopup(index: number, out?: VbinPopupRect): VbinPopupRect {
		if (index < 0 || index >= this._popupCount) {
			throw new RangeError(`VBIN popup index out of bounds: ${index}`);
		}
		const off = this._popupOffset + index * VBIN_POPUP_RECORD_SIZE;
		const dst = out ?? { x: 0, y: 0, w: 0, h: 0 };
		dst.x = this.dv.getInt16(off, true);
		dst.y = this.dv.getInt16(off + 2, true);
		dst.w = this.dv.getUint16(off + 4, true);
		dst.h = this.dv.getUint16(off + 6, true);
		return dst;
	}
}

// ---------------------------------------------------------------------------
// Lock-free SPSC Binary Ring Buffer Channel (SharedArrayBuffer + Transferable)
// ---------------------------------------------------------------------------

const RING_HEADER_BYTES = 64;
const CTRL_WRITE_POS = 0;
const CTRL_READ_POS = 1;
const CTRL_CAPACITY = 2;
const CTRL_DROPPED = 3;
const WRAP_SENTINEL = 0xffff_ffff;

export type VbinChannelMode = "sab" | "transfer";

/**
 * Lock-free Single-Producer Single-Consumer (SPSC) binary frame channel.
 *
 * Supports:
 * - `"sab"` mode: zero-copy `SharedArrayBuffer` ring buffer using `Atomics.load`
 *   and `Atomics.store` between Worker and Main.
 * - `"transfer"` mode: zero-copy Transferable `ArrayBuffer` (`postMessage(buf, [buf])`)
 *   fallback when COOP/COEP `SharedArrayBuffer` is unavailable.
 */
export class VbinRingChannel {
	readonly mode: VbinChannelMode;
	readonly sharedBuffer: SharedArrayBuffer | null;

	// SAB mode state
	private readonly ctrl: Int32Array | null;
	private readonly ringBytes: Uint8Array | null;
	private readonly ringView: DataView | null;
	private readonly ringCapacity: number;
	private rxScratch: Uint8Array<ArrayBuffer>;

	// Transferable fallback mode state
	private readonly port: VbinTransferPort | null;
	private readonly transferQueue: ArrayBuffer[] = [];
	private transferDropped = 0;
	private readonly maxTransferQueue: number;

	private constructor(opts: {
		mode: VbinChannelMode;
		sab?: SharedArrayBuffer;
		port?: VbinTransferPort | null;
		maxTransferQueue?: number;
	}) {
		this.mode = opts.mode;
		this.rxScratch = new Uint8Array(new ArrayBuffer(16_384));
		this.maxTransferQueue = opts.maxTransferQueue ?? 64;

		if (opts.mode === "sab") {
			if (!opts.sab) {
				throw new Error("SharedArrayBuffer required for sab mode");
			}
			this.sharedBuffer = opts.sab;
			this.ctrl = new Int32Array(opts.sab, 0, RING_HEADER_BYTES / 4);
			this.ringCapacity = Atomics.load(this.ctrl, CTRL_CAPACITY);
			this.ringBytes = new Uint8Array(opts.sab, RING_HEADER_BYTES, this.ringCapacity);
			this.ringView = new DataView(opts.sab, RING_HEADER_BYTES, this.ringCapacity);
			this.port = null;
		} else {
			this.sharedBuffer = null;
			this.ctrl = null;
			this.ringBytes = null;
			this.ringView = null;
			this.ringCapacity = 0;
			this.port = opts.port ?? null;
		}
	}

	/**
	 * Allocates a new `SharedArrayBuffer`-backed SPSC ring buffer.
	 * `capacityBytes` is rounded up to a 4-byte multiple (minimum 1024 bytes).
	 */
	static createShared(capacityBytes = 262_144): VbinRingChannel {
		if (typeof SharedArrayBuffer === "undefined") {
			throw new Error("SharedArrayBuffer is not available in this runtime");
		}
		const alignedCap = Math.max(1024, (capacityBytes + 3) & ~3);
		const sab = new SharedArrayBuffer(RING_HEADER_BYTES + alignedCap);
		const ctrl = new Int32Array(sab, 0, RING_HEADER_BYTES / 4);
		Atomics.store(ctrl, CTRL_WRITE_POS, 0);
		Atomics.store(ctrl, CTRL_READ_POS, 0);
		Atomics.store(ctrl, CTRL_CAPACITY, alignedCap);
		Atomics.store(ctrl, CTRL_DROPPED, 0);
		return new VbinRingChannel({ mode: "sab", sab });
	}

	/**
	 * Attaches to an existing `SharedArrayBuffer` created by `createShared`.
	 */
	static fromSharedBuffer(sab: SharedArrayBuffer): VbinRingChannel {
		if (sab.byteLength < RING_HEADER_BYTES + 1024) {
			throw new RangeError("SharedArrayBuffer too small for VBIN ring channel");
		}
		return new VbinRingChannel({ mode: "sab", sab });
	}

	/**
	 * Creates a Transferable `ArrayBuffer` fallback channel.
	 */
	static createTransfer(
		port?: VbinTransferPort | null,
		maxQueue = 64,
	): VbinRingChannel {
		return new VbinRingChannel({
			mode: "transfer",
			port: port ?? null,
			maxTransferQueue: maxQueue,
		});
	}

	get capacity(): number {
		return this.ringCapacity;
	}

	get droppedCount(): number {
		if (this.ctrl) {
			return Atomics.load(this.ctrl, CTRL_DROPPED);
		}
		return this.transferDropped;
	}

	/**
	 * Producer: enqueues a binary frame. Returns `false` if the ring is full.
	 * Zero heap allocations in SAB mode.
	 */
	push(frameBytes: Uint8Array): boolean {
		const len = frameBytes.byteLength;
		if (len === 0) {
			return false;
		}
		if (this.mode === "sab" && this.ctrl && this.ringBytes && this.ringView) {
			const alignedLen = (4 + len + 3) & ~3;
			const cap = this.ringCapacity;
			if (alignedLen >= cap - 4) {
				Atomics.add(this.ctrl, CTRL_DROPPED, 1);
				return false;
			}

			const write = Atomics.load(this.ctrl, CTRL_WRITE_POS);
			const read = Atomics.load(this.ctrl, CTRL_READ_POS);

			let targetPos: number;
			let nextWrite: number;

			if (write >= read) {
				const tailSpace = cap - write;
				if (tailSpace >= alignedLen && (write + alignedLen < cap || read > 0)) {
					targetPos = write;
					nextWrite = write + alignedLen;
					if (nextWrite === cap) {
						nextWrite = 0;
					}
				} else if (tailSpace >= 4 && read > alignedLen) {
					// Write wrap sentinel at current write cursor and place frame at offset 0.
					this.ringView.setUint32(write, WRAP_SENTINEL, true);
					targetPos = 0;
					nextWrite = alignedLen;
				} else {
					Atomics.add(this.ctrl, CTRL_DROPPED, 1);
					return false;
				}
			} else {
				if (write + alignedLen < read) {
					targetPos = write;
					nextWrite = write + alignedLen;
				} else {
					Atomics.add(this.ctrl, CTRL_DROPPED, 1);
					return false;
				}
			}

			this.ringView.setUint32(targetPos, len >>> 0, true);
			this.ringBytes.set(frameBytes, targetPos + 4);
			Atomics.store(this.ctrl, CTRL_WRITE_POS, nextWrite);
			return true;
		}

		// Transferable ArrayBuffer fallback mode.
		const owned = new ArrayBuffer(len);
		new Uint8Array(owned).set(frameBytes);
		return this.pushTransfer(owned);
	}

	/**
	 * Producer (transfer mode): transfers an owned `ArrayBuffer` with zero copy.
	 */
	pushTransfer(buffer: ArrayBuffer): boolean {
		if (this.port) {
			this.port.postMessage(buffer, [buffer]);
			return true;
		}
		if (this.transferQueue.length >= this.maxTransferQueue) {
			this.transferDropped += 1;
			return false;
		}
		this.transferQueue.push(buffer);
		return true;
	}

	/**
	 * Consumer (transfer mode): ingests an incoming transferred `ArrayBuffer`
	 * received from a `message` event handler.
	 */
	receiveTransfer(buffer: ArrayBuffer): boolean {
		if (this.transferQueue.length >= this.maxTransferQueue) {
			this.transferDropped += 1;
			return false;
		}
		this.transferQueue.push(buffer);
		return true;
	}

	private ensureRxScratch(requiredBytes: number): void {
		if (requiredBytes <= this.rxScratch.byteLength) {
			return;
		}
		let nextCap = this.rxScratch.byteLength;
		while (nextCap < requiredBytes) {
			nextCap *= 2;
		}
		this.rxScratch = new Uint8Array(new ArrayBuffer(nextCap));
	}

	/**
	 * Consumer: pops the next frame into `target` (or the channel's reusable
	 * scratch buffer when omitted). Returns `null` if empty.
	 */
	pop(target?: Uint8Array): Uint8Array | null {
		if (this.mode === "sab" && this.ctrl && this.ringBytes && this.ringView) {
			let read = Atomics.load(this.ctrl, CTRL_READ_POS);
			const write = Atomics.load(this.ctrl, CTRL_WRITE_POS);
			if (read === write) {
				return null;
			}

			let len = this.ringView.getUint32(read, true);
			if (len === WRAP_SENTINEL) {
				read = 0;
				len = this.ringView.getUint32(0, true);
			}

			let out: Uint8Array;
			if (target && target.byteLength >= len) {
				out = target.subarray(0, len);
			} else {
				this.ensureRxScratch(len);
				out = this.rxScratch.subarray(0, len);
			}
			out.set(this.ringBytes.subarray(read + 4, read + 4 + len));

			const alignedLen = (4 + len + 3) & ~3;
			let nextRead = read + alignedLen;
			if (nextRead === this.ringCapacity) {
				nextRead = 0;
			}
			Atomics.store(this.ctrl, CTRL_READ_POS, nextRead);
			return out;
		}

		const buf = this.transferQueue.shift();
		if (!buf) {
			return null;
		}
		if (target && target.byteLength >= buf.byteLength) {
			const out = target.subarray(0, buf.byteLength);
			out.set(new Uint8Array(buf));
			return out;
		}
		return new Uint8Array(buf);
	}

	/**
	 * Consumer: pops the next frame and binds `view` to it in place (0 allocations
	 * in SAB mode). Returns `false` if the ring is empty.
	 */
	popView(view: VbinFrameView): boolean {
		const bytes = this.pop();
		if (!bytes) {
			return false;
		}
		view.bind(bytes);
		return true;
	}

	/**
	 * Consumer: drains all queued frames, invoking `onFrame` for each.
	 */
	drain(onFrame: (frameBytes: Uint8Array) => void): number {
		let count = 0;
		while (true) {
			const frame = this.pop();
			if (!frame) {
				break;
			}
			onFrame(frame);
			count += 1;
		}
		return count;
	}
}
