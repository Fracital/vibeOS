// unkernel SMP Linux VM bridge for vibeBox (https://github.com/pithings/unkernel, MIT / GPL-2.0-only).
// Dynamically loads the vendored browser ESM runtime from public/unkernel/ and implements VmSession.
import { assetUrl } from '../types';
import { stompFetch } from '../browser';
import { DEFAULT_WISP_RELAY, vibeBoxStore } from './model';
import type { UnkernelDistro, VmConfig } from './model';
import type { NetworkTelemetry } from './network';
import { activeVmSessions } from './session';
import type { VmSession, VmSessionCallbacks, VmSessionStats } from './session';

// Vendored unkernel release tag matching public/unkernel/unkernel.wasm
const UNKERNEL_VERSION = '0.3.0-261208-e33fa0c';
const UNKERNEL_RELEASE_BASE = `https://github.com/pithings/unkernel/releases/download/v${UNKERNEL_VERSION}/`;

const DISTRO_ASSETS: Record<UnkernelDistro, { url: string; sameOrigin: boolean; label: string }> = {
	alpine: {
		url: '/unkernel/alpine.erofs',
		sameOrigin: true,
		label: 'Alpine Linux 3.24 (aarch64)',
	},
	debian: {
		url: `${UNKERNEL_RELEASE_BASE}debian.erofs`,
		sameOrigin: false,
		label: 'Debian 13 (aarch64)',
	},
	ubuntu: {
		// unkernel v0.3.0-261208-e33fa0c publishes alpine.erofs and debian.erofs; fall back to Debian if no custom image URL is configured.
		url: `${UNKERNEL_RELEASE_BASE}debian.erofs`,
		sameOrigin: false,
		label: 'Ubuntu / Debian (aarch64)',
	},
};

// Minimal structural types for the dynamically imported public/unkernel/web.mjs module.
interface UnkernelDisplayMode {
	width: number;
	height: number;
	stride: number;
	format: number;
}

interface UnkernelDisplayFrame {
	width: number;
	height: number;
	data: Uint8ClampedArray;
}

interface UnkernelInputState {
	keyboard: boolean;
	mouse: boolean;
	tablet: boolean;
}

interface UnkernelEvdev {
	readonly keyboardOpen: boolean;
	readonly mouseOpen: boolean;
	readonly tabletOpen: boolean;
	readonly state: UnkernelInputState;
	key(code: number, down: boolean): boolean;
	button(code: number, down: boolean): boolean;
	move(dx: number, dy: number): boolean;
	wheel(clicks: number): boolean;
	moveTo(x: number, y: number): boolean;
	tabletButton(code: number, down: boolean): boolean;
	tabletWheel(clicks: number): boolean;
	releaseAll(): void;
}

interface UnkernelBlockStats {
	reads: number;
	writes: number;
	bytesRead: number;
	bytesWritten: number;
}

interface UnkernelNetStats {
	rx: number;
	tx: number;
	tcpOpened: number;
	udpOpened: number;
	dns: number;
}

interface UnkernelInstanceStats {
	uptimeMs: number;
	cpus: number;
	cpuLimit?: { requested: number; reason: string; message?: string };
	block: UnkernelBlockStats;
	net?: UnkernelNetStats;
}

type UnkernelBootProgress =
	| { stage: 'worker'; jspi: boolean }
	| { stage: 'download'; what: 'kernel' | 'initrd'; url: string; loaded: number; total: number; done: boolean }
	| { stage: 'compile' }
	| { stage: 'compiled'; ms: number; memory64: boolean }
	| { stage: 'memory'; [key: string]: unknown }
	| { stage: 'instantiate' }
	| { stage: 'start'; cmdline: string };

interface UnkernelDiskBase {
	size: number;
	identity?: string;
	read(off: number, len: number): Uint8Array | Promise<Uint8Array>;
}

interface UnkernelAudioOut {
	muted: boolean;
	resume(): void;
	close(): Promise<void>;
}

interface UnkernelKernelHandle {
	readonly cmdline: string;
	readonly exited: Promise<{ code: number; kind?: string; reason?: string }>;
	readonly memoryMiB: number;
	readonly display: { readonly mode: UnkernelDisplayMode | null } | undefined;
	readonly evdev: UnkernelEvdev | undefined;
	onOutput(listener: (bytes: Uint8Array) => void): () => void;
	write(data: Uint8Array | string): void;
	resize(cols: number, rows: number): void;
	sync(opts?: { timeout?: number }): Promise<boolean>;
	stop(res?: { code?: number; reason?: string }): Promise<{ code: number }>;
	snapshot(opts?: Record<string, unknown>): Promise<unknown>;
	stats(): UnkernelInstanceStats;
	frame(out?: Uint8ClampedArray): UnkernelDisplayFrame | null;
	readFrame(out?: Uint8ClampedArray): Promise<UnkernelDisplayFrame | null>;
	updateDisplaySize(size?: { width: number; height: number }): void;
}

interface UnkernelSdk {
	createKernel(opts: Record<string, unknown>): Promise<UnkernelKernelHandle>;
	createAudioOut(opts?: { muted?: boolean; log?: (msg: string) => void }): UnkernelAudioOut;
	encodeSnapshot(snapshot: unknown): Uint8Array;
	decodeSnapshot(bytes: Uint8Array): unknown;
	BaseDisk: new (base: UnkernelDiskBase) => unknown;
	domCodeToLinux(code: string): number | undefined;
	domButtonToLinux(button: number): number | undefined;
	webCpuBlocker(opts?: { worker?: boolean }): string | undefined;
}

let cachedSdkPromise: Promise<UnkernelSdk> | null = null;

async function loadUnkernelSdk(): Promise<UnkernelSdk> {
	if (!cachedSdkPromise) {
		const sdkUrl = assetUrl('/unkernel/web.mjs');
		cachedSdkPromise = (import(/* @vite-ignore */ sdkUrl) as Promise<UnkernelSdk>).catch((err: unknown) => {
			cachedSdkPromise = null;
			throw err;
		});
	}
	return cachedSdkPromise;
}

// HTTP Range DiskBase backed by stompFetch for cross-origin distro images without CORS headers.
class StompHttpDiskBase implements UnkernelDiskBase {
	readonly url: string;
	readonly size: number;
	readonly identity: string;
	private readonly chunkSize = 262144; // 256 KiB
	private readonly maxChunks = 256; // 64 MiB cache
	private readonly chunks = new Map<number, Uint8Array>();
	private readonly pending = new Map<number, Promise<Uint8Array>>();
	private readonly onRead?: () => void;

	private constructor(url: string, size: number, firstChunk: Uint8Array, onRead?: () => void) {
		this.url = url;
		this.size = size;
		this.identity = `stomp:${url}:${size}`;
		this.onRead = onRead;
		this.chunks.set(0, firstChunk);
	}

	static async open(url: string, onRead?: () => void, signal?: AbortSignal): Promise<StompHttpDiskBase> {
		const chunkSize = 262144;
		const res = await stompFetch(url, {
			method: 'GET',
			headers: { Range: `bytes=0-${chunkSize - 1}` },
			signal,
		});
		if (!res.ok && res.status !== 206) {
			throw new Error(`Failed to open remote distro image ${url}: HTTP ${res.status}`);
		}
		const buf = new Uint8Array(await res.arrayBuffer());
		let totalSize = buf.byteLength;
		const cr = res.headers.get('content-range');
		if (cr) {
			const match = /\/(\d+)$/.exec(cr);
			if (match) totalSize = Number(match[1]);
		} else {
			const cl = res.headers.get('content-length');
			if (cl) totalSize = Number(cl);
		}
		onRead?.();
		return new StompHttpDiskBase(url, totalSize, buf, onRead);
	}

	private async fetchChunk(index: number): Promise<Uint8Array> {
		const cached = this.chunks.get(index);
		if (cached) {
			// Refresh LRU position
			this.chunks.delete(index);
			this.chunks.set(index, cached);
			return cached;
		}
		const inflight = this.pending.get(index);
		if (inflight) return inflight;

		const start = index * this.chunkSize;
		const end = Math.min(this.size - 1, start + this.chunkSize - 1);
		const promise = (async () => {
			const res = await stompFetch(this.url, {
				method: 'GET',
				headers: { Range: `bytes=${start}-${end}` },
			});
			if (!res.ok && res.status !== 206) {
				throw new Error(`Range read failed at ${start}-${end}: HTTP ${res.status}`);
			}
			const data = new Uint8Array(await res.arrayBuffer());
			this.onRead?.();
			if (this.chunks.size >= this.maxChunks) {
				const oldest = this.chunks.keys().next().value;
				if (oldest !== undefined) this.chunks.delete(oldest);
			}
			this.chunks.set(index, data);
			return data;
		})();

		this.pending.set(index, promise);
		try {
			return await promise;
		} finally {
			this.pending.delete(index);
		}
	}

	async read(off: number, len: number): Promise<Uint8Array> {
		if (len <= 0 || off >= this.size) return new Uint8Array(0);
		const actualLen = Math.min(len, this.size - off);
		const firstChunk = Math.floor(off / this.chunkSize);
		const lastChunk = Math.floor((off + actualLen - 1) / this.chunkSize);

		if (firstChunk === lastChunk) {
			const chunk = await this.fetchChunk(firstChunk);
			const rel = off - firstChunk * this.chunkSize;
			return chunk.subarray(rel, rel + actualLen);
		}

		const out = new Uint8Array(actualLen);
		let dst = 0;
		for (let idx = firstChunk; idx <= lastChunk; idx++) {
			const chunk = await this.fetchChunk(idx);
			const chunkStart = idx * this.chunkSize;
			const srcStart = Math.max(0, off - chunkStart);
			const copyLen = Math.min(chunk.byteLength - srcStart, actualLen - dst);
			if (copyLen > 0) {
				out.set(chunk.subarray(srcStart, srcStart + copyLen), dst);
				dst += copyLen;
			}
		}
		return out;
	}
}

// Standard 16-color ANSI palette plus 256-color table helper.
const ANSI_16 = [
	'#101419', '#cc3e44', '#69b555', '#d9a54a', '#4a90d9', '#a66cc2', '#4db8b8', '#c8cfd8',
	'#586472', '#f26d74', '#8ce072', '#f5cb6e', '#74b6f7', '#cb92e6', '#72e0e0', '#f4f7fa',
];

function color256(n: number): string {
	if (n < 16) return ANSI_16[n] ?? '#c8cfd8';
	if (n < 232) {
		const idx = n - 16;
		const r = Math.floor(idx / 36);
		const g = Math.floor((idx % 36) / 6);
		const b = idx % 6;
		const lv = (v: number) => (v === 0 ? 0 : 55 + v * 40);
		return `rgb(${lv(r)},${lv(g)},${lv(b)})`;
	}
	const gray = 8 + (n - 232) * 10;
	return `rgb(${gray},${gray},${gray})`;
}

interface TermCell {
	ch: string;
	fg: string;
	bg: string;
	bold: boolean;
	underline: boolean;
}

const DEFAULT_FG = '#d4dce6';
const DEFAULT_BG = '#0d1117';

// Compact VT100/ANSI terminal emulator rendered directly to a crisp HiDPI canvas.
class AnsiTerminalCanvas {
	readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D;
	private cols = 80;
	private rows = 25;
	private cellW = 8;
	private cellH = 16;
	private fontSize = 13;
	private grid: TermCell[][] = [];
	private altGrid: TermCell[][] | null = null;
	private savedCursor: { r: number; c: number } = { r: 0, c: 0 };
	private savedMainCursor: { r: number; c: number } = { r: 0, c: 0 };
	private curRow = 0;
	private curCol = 0;
	private scrollTop = 0;
	private scrollBottom = 24;
	private cursorVisible = true;
	private fg = DEFAULT_FG;
	private bg = DEFAULT_BG;
	private bold = false;
	private inverse = false;
	private underline = false;
	private decoder = new TextDecoder('utf-8');
	private escState: 'normal' | 'esc' | 'csi' | 'osc' | 'osc_esc' | 'charset' = 'normal';
	private escBuf = '';
	private dirty = true;
	private rafId: number | null = null;
	private blinkTimer: number | null = null;
	private blinkOn = true;
	private destroyed = false;

	constructor(cols = 80, rows = 25) {
		this.cols = cols;
		this.rows = rows;
		this.scrollBottom = rows - 1;
		this.canvas = document.createElement('canvas');
		this.canvas.className = 'vibebox-unkernel-term';
		this.canvas.style.display = 'block';
		this.canvas.style.background = DEFAULT_BG;
		this.canvas.style.imageRendering = 'pixelated';
		const ctx = this.canvas.getContext('2d');
		if (!ctx) throw new Error('Failed to create 2D context for unkernel terminal');
		this.ctx = ctx;

		this.measureFont();
		this.grid = this.createGrid(this.cols, this.rows);
		this.resizeCanvas();

		this.blinkTimer = window.setInterval(() => {
			if (this.destroyed) return;
			this.blinkOn = !this.blinkOn;
			this.scheduleDraw();
		}, 550);
		this.scheduleDraw();
	}

	private measureFont(): void {
		this.ctx.font = `${this.fontSize}px ui-monospace, "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace`;
		const m = this.ctx.measureText('W');
		this.cellW = Math.max(7, Math.ceil(m.width));
		this.cellH = Math.max(14, Math.ceil(this.fontSize * 1.32));
	}

	private emptyCell(): TermCell {
		return { ch: ' ', fg: DEFAULT_FG, bg: DEFAULT_BG, bold: false, underline: false };
	}

	private createRow(cols: number): TermCell[] {
		const row: TermCell[] = new Array(cols);
		for (let i = 0; i < cols; i++) row[i] = this.emptyCell();
		return row;
	}

	private createGrid(cols: number, rows: number): TermCell[][] {
		const g: TermCell[][] = new Array(rows);
		for (let r = 0; r < rows; r++) g[r] = this.createRow(cols);
		return g;
	}

	getSize(): { cols: number; rows: number; width: number; height: number } {
		return {
			cols: this.cols,
			rows: this.rows,
			width: this.cols * this.cellW,
			height: this.rows * this.cellH,
		};
	}

	resizeGrid(cols: number, rows: number): boolean {
		const nextCols = Math.max(40, Math.min(200, Math.floor(cols)));
		const nextRows = Math.max(12, Math.min(80, Math.floor(rows)));
		if (nextCols === this.cols && nextRows === this.rows) return false;

		const nextGrid = this.createGrid(nextCols, nextRows);
		const copyRows = Math.min(this.rows, nextRows);
		const copyCols = Math.min(this.cols, nextCols);
		for (let r = 0; r < copyRows; r++) {
			for (let c = 0; c < copyCols; c++) {
				nextGrid[r][c] = this.grid[r][c];
			}
		}
		this.grid = nextGrid;
		this.cols = nextCols;
		this.rows = nextRows;
		this.scrollTop = 0;
		this.scrollBottom = nextRows - 1;
		this.curRow = Math.min(this.curRow, nextRows - 1);
		this.curCol = Math.min(this.curCol, nextCols - 1);
		this.resizeCanvas();
		this.scheduleDraw();
		return true;
	}

	fitToPixels(pxW: number, pxH: number): { cols: number; rows: number; changed: boolean } {
		const cols = Math.floor(pxW / this.cellW);
		const rows = Math.floor(pxH / this.cellH);
		const changed = this.resizeGrid(cols, rows);
		return { cols: this.cols, rows: this.rows, changed };
	}

	private resizeCanvas(): void {
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const cssW = this.cols * this.cellW;
		const cssH = this.rows * this.cellH;
		this.canvas.width = Math.round(cssW * dpr);
		this.canvas.height = Math.round(cssH * dpr);
		this.canvas.style.width = `${cssW}px`;
		this.canvas.style.height = `${cssH}px`;
		this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	}

	writeBytes(bytes: Uint8Array): void {
		const text = this.decoder.decode(bytes, { stream: true });
		this.writeText(text);
	}

	writeText(text: string): void {
		for (let i = 0; i < text.length; i++) {
			this.processChar(text[i]);
		}
		this.scheduleDraw();
	}

	clear(): void {
		this.grid = this.createGrid(this.cols, this.rows);
		this.curRow = 0;
		this.curCol = 0;
		this.scrollTop = 0;
		this.scrollBottom = this.rows - 1;
		this.scheduleDraw();
	}

	private processChar(ch: string): void {
		const code = ch.charCodeAt(0);
		if (this.escState === 'osc') {
			if (code === 0x07) {
				this.escState = 'normal';
			} else if (code === 0x1b) {
				this.escState = 'osc_esc';
			}
			return;
		}
		if (this.escState === 'osc_esc') {
			this.escState = 'normal';
			return;
		}
		if (this.escState === 'charset') {
			this.escState = 'normal';
			return;
		}
		if (this.escState === 'esc') {
			if (ch === '[') {
				this.escState = 'csi';
				this.escBuf = '';
			} else if (ch === ']') {
				this.escState = 'osc';
				this.escBuf = '';
			} else if (ch === '(' || ch === ')' || ch === '*' || ch === '+') {
				this.escState = 'charset';
			} else {
				this.handleEsc(ch);
				this.escState = 'normal';
			}
			return;
		}
		if (this.escState === 'csi') {
			if (code >= 0x40 && code <= 0x7e) {
				this.handleCsi(this.escBuf, ch);
				this.escState = 'normal';
				this.escBuf = '';
			} else {
				this.escBuf += ch;
			}
			return;
		}

		// Normal mode
		if (code === 0x1b) {
			this.escState = 'esc';
			return;
		}
		if (code === 0x0d) {
			this.curCol = 0;
			return;
		}
		if (code === 0x0a || code === 0x0b || code === 0x0c) {
			this.lineFeed();
			return;
		}
		if (code === 0x08) {
			if (this.curCol > 0) this.curCol--;
			return;
		}
		if (code === 0x09) {
			this.curCol = Math.min(this.cols - 1, (Math.floor(this.curCol / 8) + 1) * 8);
			return;
		}
		if (code < 0x20 || code === 0x7f) {
			return;
		}

		if (this.curCol >= this.cols) {
			this.curCol = 0;
			this.lineFeed();
		}
		const fg = this.inverse ? this.bg : this.fg;
		const bg = this.inverse ? this.fg : this.bg;
		this.grid[this.curRow][this.curCol] = {
			ch,
			fg,
			bg,
			bold: this.bold,
			underline: this.underline,
		};
		this.curCol++;
	}

	private lineFeed(): void {
		if (this.curRow >= this.scrollBottom) {
			this.scrollUp(1);
		} else if (this.curRow < this.rows - 1) {
			this.curRow++;
		}
	}

	private scrollUp(count: number): void {
		const n = Math.max(1, Math.min(count, this.scrollBottom - this.scrollTop + 1));
		for (let i = 0; i < n; i++) {
			this.grid.splice(this.scrollTop, 1);
			this.grid.splice(this.scrollBottom, 0, this.createRow(this.cols));
		}
	}

	private scrollDown(count: number): void {
		const n = Math.max(1, Math.min(count, this.scrollBottom - this.scrollTop + 1));
		for (let i = 0; i < n; i++) {
			this.grid.splice(this.scrollBottom, 1);
			this.grid.splice(this.scrollTop, 0, this.createRow(this.cols));
		}
	}

	private handleEsc(ch: string): void {
		if (ch === '7') {
			this.savedCursor = { r: this.curRow, c: this.curCol };
		} else if (ch === '8') {
			this.curRow = Math.min(this.rows - 1, this.savedCursor.r);
			this.curCol = Math.min(this.cols - 1, this.savedCursor.c);
		} else if (ch === 'M') {
			if (this.curRow <= this.scrollTop) {
				this.scrollDown(1);
			} else {
				this.curRow--;
			}
		} else if (ch === 'D') {
			this.lineFeed();
		} else if (ch === 'E') {
			this.curCol = 0;
			this.lineFeed();
		} else if (ch === 'c') {
			this.resetSgr();
			this.clear();
		}
	}

	private handleCsi(rawParams: string, cmd: string): void {
		const isPrivate = rawParams.startsWith('?');
		const clean = isPrivate ? rawParams.slice(1) : rawParams;
		const parts = clean.length === 0 ? [] : clean.split(';').map((s) => (s === '' ? 0 : parseInt(s, 10) || 0));
		const p = (idx: number, def: number): number => (parts[idx] && parts[idx] > 0 ? parts[idx] : def);

		if (isPrivate) {
			if (cmd === 'h' || cmd === 'l') {
				const enable = cmd === 'h';
				for (const mode of parts) {
					if (mode === 25) {
						this.cursorVisible = enable;
					} else if (mode === 1049 || mode === 1047 || mode === 47) {
						if (enable && !this.altGrid) {
							this.altGrid = this.grid;
							this.savedMainCursor = { r: this.curRow, c: this.curCol };
							this.grid = this.createGrid(this.cols, this.rows);
							this.curRow = 0;
							this.curCol = 0;
						} else if (!enable && this.altGrid) {
							this.grid = this.altGrid;
							this.altGrid = null;
							this.curRow = Math.min(this.rows - 1, this.savedMainCursor.r);
							this.curCol = Math.min(this.cols - 1, this.savedMainCursor.c);
						}
					}
				}
			}
			return;
		}

		switch (cmd) {
			case 'A':
				this.curRow = Math.max(0, this.curRow - p(0, 1));
				break;
			case 'B':
				this.curRow = Math.min(this.rows - 1, this.curRow + p(0, 1));
				break;
			case 'C':
				this.curCol = Math.min(this.cols - 1, this.curCol + p(0, 1));
				break;
			case 'D':
				this.curCol = Math.max(0, this.curCol - p(0, 1));
				break;
			case 'E':
				this.curRow = Math.min(this.rows - 1, this.curRow + p(0, 1));
				this.curCol = 0;
				break;
			case 'F':
				this.curRow = Math.max(0, this.curRow - p(0, 1));
				this.curCol = 0;
				break;
			case 'G':
				this.curCol = Math.max(0, Math.min(this.cols - 1, p(0, 1) - 1));
				break;
			case 'd':
				this.curRow = Math.max(0, Math.min(this.rows - 1, p(0, 1) - 1));
				break;
			case 'H':
			case 'f':
				this.curRow = Math.max(0, Math.min(this.rows - 1, p(0, 1) - 1));
				this.curCol = Math.max(0, Math.min(this.cols - 1, p(1, 1) - 1));
				break;
			case 'J': {
				const mode = parts[0] ?? 0;
				if (mode === 2 || mode === 3) {
					this.grid = this.createGrid(this.cols, this.rows);
				} else if (mode === 0) {
					for (let c = this.curCol; c < this.cols; c++) this.grid[this.curRow][c] = this.emptyCell();
					for (let r = this.curRow + 1; r < this.rows; r++) this.grid[r] = this.createRow(this.cols);
				} else if (mode === 1) {
					for (let r = 0; r < this.curRow; r++) this.grid[r] = this.createRow(this.cols);
					for (let c = 0; c <= this.curCol && c < this.cols; c++) this.grid[this.curRow][c] = this.emptyCell();
				}
				break;
			}
			case 'K': {
				const mode = parts[0] ?? 0;
				if (mode === 0) {
					for (let c = this.curCol; c < this.cols; c++) this.grid[this.curRow][c] = this.emptyCell();
				} else if (mode === 1) {
					for (let c = 0; c <= this.curCol && c < this.cols; c++) this.grid[this.curRow][c] = this.emptyCell();
				} else if (mode === 2) {
					this.grid[this.curRow] = this.createRow(this.cols);
				}
				break;
			}
			case 'L': {
				const n = p(0, 1);
				for (let i = 0; i < n; i++) {
					this.grid.splice(this.scrollBottom, 1);
					this.grid.splice(this.curRow, 0, this.createRow(this.cols));
				}
				break;
			}
			case 'M': {
				const n = p(0, 1);
				for (let i = 0; i < n; i++) {
					this.grid.splice(this.curRow, 1);
					this.grid.splice(this.scrollBottom, 0, this.createRow(this.cols));
				}
				break;
			}
			case 'P': {
				const n = p(0, 1);
				const row = this.grid[this.curRow];
				row.splice(this.curCol, n);
				while (row.length < this.cols) row.push(this.emptyCell());
				break;
			}
			case '@': {
				const n = p(0, 1);
				const row = this.grid[this.curRow];
				for (let i = 0; i < n; i++) row.splice(this.curCol, 0, this.emptyCell());
				row.length = this.cols;
				break;
			}
			case 'X': {
				const n = p(0, 1);
				const row = this.grid[this.curRow];
				for (let c = this.curCol; c < Math.min(this.cols, this.curCol + n); c++) {
					row[c] = this.emptyCell();
				}
				break;
			}
			case 'S':
				this.scrollUp(p(0, 1));
				break;
			case 'T':
				this.scrollDown(p(0, 1));
				break;
			case 'r': {
				const top = Math.max(0, Math.min(this.rows - 1, p(0, 1) - 1));
				const bottom = Math.max(top, Math.min(this.rows - 1, p(1, this.rows) - 1));
				this.scrollTop = top;
				this.scrollBottom = bottom;
				this.curRow = 0;
				this.curCol = 0;
				break;
			}
			case 's':
				this.savedCursor = { r: this.curRow, c: this.curCol };
				break;
			case 'u':
				this.curRow = Math.min(this.rows - 1, this.savedCursor.r);
				this.curCol = Math.min(this.cols - 1, this.savedCursor.c);
				break;
			case 'm':
				this.handleSgr(parts.length === 0 ? [0] : parts);
				break;
			default:
				break;
		}
	}

	private resetSgr(): void {
		this.fg = DEFAULT_FG;
		this.bg = DEFAULT_BG;
		this.bold = false;
		this.inverse = false;
		this.underline = false;
	}

	private handleSgr(codes: number[]): void {
		for (let i = 0; i < codes.length; i++) {
			const c = codes[i];
			if (c === 0) {
				this.resetSgr();
			} else if (c === 1) {
				this.bold = true;
			} else if (c === 4) {
				this.underline = true;
			} else if (c === 7) {
				this.inverse = true;
			} else if (c === 22) {
				this.bold = false;
			} else if (c === 24) {
				this.underline = false;
			} else if (c === 27) {
				this.inverse = false;
			} else if (c >= 30 && c <= 37) {
				this.fg = ANSI_16[c - 30 + (this.bold ? 8 : 0)];
			} else if (c === 39) {
				this.fg = DEFAULT_FG;
			} else if (c >= 40 && c <= 47) {
				this.bg = ANSI_16[c - 40];
			} else if (c === 49) {
				this.bg = DEFAULT_BG;
			} else if (c >= 90 && c <= 97) {
				this.fg = ANSI_16[c - 90 + 8];
			} else if (c >= 100 && c <= 107) {
				this.bg = ANSI_16[c - 100 + 8];
			} else if (c === 38 || c === 48) {
				const isFg = c === 38;
				const mode = codes[i + 1];
				if (mode === 5 && i + 2 < codes.length) {
					const col = color256(codes[i + 2]);
					if (isFg) this.fg = col;
					else this.bg = col;
					i += 2;
				} else if (mode === 2 && i + 4 < codes.length) {
					const col = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
					if (isFg) this.fg = col;
					else this.bg = col;
					i += 4;
				}
			}
		}
	}

	private scheduleDraw(): void {
		this.dirty = true;
		if (this.rafId !== null || this.destroyed) return;
		this.rafId = requestAnimationFrame(() => {
			this.rafId = null;
			if (this.destroyed || !this.dirty) return;
			this.dirty = false;
			this.draw();
		});
	}

	private draw(): void {
		const ctx = this.ctx;
		const cw = this.cellW;
		const ch = this.cellH;
		const w = this.cols * cw;
		const h = this.rows * ch;

		ctx.fillStyle = DEFAULT_BG;
		ctx.fillRect(0, 0, w, h);
		ctx.textBaseline = 'top';

		const regularFont = `${this.fontSize}px ui-monospace, "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace`;
		const boldFont = `bold ${regularFont}`;
		let currentFont = regularFont;
		ctx.font = currentFont;

		for (let r = 0; r < this.rows; r++) {
			const row = this.grid[r];
			const y = r * ch;
			for (let c = 0; c < this.cols; c++) {
				const cell = row[c];
				const x = c * cw;
				if (cell.bg !== DEFAULT_BG) {
					ctx.fillStyle = cell.bg;
					ctx.fillRect(x, y, cw, ch);
				}
				if (cell.ch !== ' ') {
					const wantFont = cell.bold ? boldFont : regularFont;
					if (wantFont !== currentFont) {
						currentFont = wantFont;
						ctx.font = currentFont;
					}
					ctx.fillStyle = cell.fg;
					ctx.fillText(cell.ch, x, y + 1);
				}
				if (cell.underline) {
					ctx.fillStyle = cell.fg;
					ctx.fillRect(x, y + ch - 2, cw, 1);
				}
			}
		}

		if (this.cursorVisible && this.blinkOn && this.curRow < this.rows && this.curCol < this.cols) {
			ctx.fillStyle = 'rgba(212, 220, 230, 0.85)';
			ctx.fillRect(this.curCol * cw, this.curRow * ch, cw, ch);
			const under = this.grid[this.curRow][this.curCol];
			if (under.ch !== ' ') {
				ctx.fillStyle = DEFAULT_BG;
				ctx.fillText(under.ch, this.curCol * cw, this.curRow * ch + 1);
			}
		}
	}

	toDataURL(): string | null {
		try {
			return this.canvas.toDataURL('image/png');
		} catch {
			return null;
		}
	}

	destroy(): void {
		this.destroyed = true;
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
		if (this.blinkTimer !== null) {
			clearInterval(this.blinkTimer);
			this.blinkTimer = null;
		}
	}
}

function keyEventToTerminalSequence(e: KeyboardEvent): string | null {
	if (e.metaKey) return null;

	// Ctrl+A through Ctrl+Z
	if (e.ctrlKey && !e.altKey && e.key.length === 1) {
		const upper = e.key.toUpperCase();
		const code = upper.charCodeAt(0);
		if (code >= 65 && code <= 90) {
			return String.fromCharCode(code - 64);
		}
		if (e.key === '[') return '\x1b';
		if (e.key === '\\') return '\x1c';
		if (e.key === ']') return '\x1d';
	}

	switch (e.key) {
		case 'Enter':
			return '\r';
		case 'Backspace':
			return '\x7f';
		case 'Tab':
			return e.shiftKey ? '\x1b[Z' : '\t';
		case 'Escape':
			return '\x1b';
		case 'ArrowUp':
			return '\x1b[A';
		case 'ArrowDown':
			return '\x1b[B';
		case 'ArrowRight':
			return '\x1b[C';
		case 'ArrowLeft':
			return '\x1b[D';
		case 'Home':
			return '\x1b[H';
		case 'End':
			return '\x1b[F';
		case 'Insert':
			return '\x1b[2~';
		case 'Delete':
			return '\x1b[3~';
		case 'PageUp':
			return '\x1b[5~';
		case 'PageDown':
			return '\x1b[6~';
		case 'F1':
			return '\x1bOP';
		case 'F2':
			return '\x1bOQ';
		case 'F3':
			return '\x1bOR';
		case 'F4':
			return '\x1bOS';
		case 'F5':
			return '\x1b[15~';
		case 'F6':
			return '\x1b[17~';
		case 'F7':
			return '\x1b[18~';
		case 'F8':
			return '\x1b[19~';
		case 'F9':
			return '\x1b[20~';
		case 'F10':
			return '\x1b[21~';
		case 'F11':
			return '\x1b[23~';
		case 'F12':
			return '\x1b[24~';
		default:
			break;
	}

	if (e.key.length === 1) {
		return e.altKey ? `\x1b${e.key}` : e.key;
	}
	return null;
}

// Minimal PS/2 Set 1 make-code to ASCII map for sendScancodes() compatibility.
const SCANCODE_TO_CHAR: Record<number, string> = {
	0x01: '\x1b', 0x02: '1', 0x03: '2', 0x04: '3', 0x05: '4', 0x06: '5', 0x07: '6', 0x08: '7',
	0x09: '8', 0x0a: '9', 0x0b: '0', 0x0c: '-', 0x0d: '=', 0x0e: '\x7f', 0x0f: '\t',
	0x10: 'q', 0x11: 'w', 0x12: 'e', 0x13: 'r', 0x14: 't', 0x15: 'y', 0x16: 'u', 0x17: 'i',
	0x18: 'o', 0x19: 'p', 0x1a: '[', 0x1b: ']', 0x1c: '\r',
	0x1e: 'a', 0x1f: 's', 0x20: 'd', 0x21: 'f', 0x22: 'g', 0x23: 'h', 0x24: 'j', 0x25: 'k',
	0x26: 'l', 0x27: ';', 0x28: "'", 0x29: '`', 0x2b: '\\',
	0x2c: 'z', 0x2d: 'x', 0x2e: 'c', 0x2f: 'v', 0x30: 'b', 0x31: 'n', 0x32: 'm', 0x33: ',',
	0x34: '.', 0x35: '/', 0x39: ' ',
};

export class UnkernelSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'unkernel' as const;

	private sdk: UnkernelSdk | null = null;
	private handle: UnkernelKernelHandle | null = null;
	private audioOut: UnkernelAudioOut | null = null;
	private screenContainer: HTMLElement | null = null;
	private wrapperEl: HTMLDivElement | null = null;
	private terminal: AnsiTerminalCanvas | null = null;
	private fbCanvas: HTMLCanvasElement | null = null;
	private fbCtx: CanvasRenderingContext2D | null = null;
	private fbBuffer: Uint8ClampedArray | null = null;
	private fbImageData: ImageData | null = null;
	private fbRafId: number | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private statsTimer: number | null = null;
	private unsubOutput: (() => void) | null = null;
	private abortController: AbortController | null = null;

	private callbacks: VmSessionCallbacks = {};
	private running = false;
	private paused = false;
	private destroyed = false;
	private pausedSnapshot: unknown = null;
	private startedAt: number | null = null;
	private activeCpuCount = 1;
	private isGraphical = false;
	private nativeWidth = 640;
	private nativeHeight = 400;
	private inputState: UnkernelInputState = { keyboard: false, mouse: false, tablet: false };

	private keyboardEnabled = true;
	private mouseEnabled = true;
	private audioMuted = false;
	private cableConnected = true;
	private scaleMode: 'fit' | 'fixed' = 'fit';
	private fixedScale = 1;
	private visible = true;

	private diskReads = 0;
	private diskWrites = 0;
	private netStats: NetworkTelemetry = { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 };

	private domCleanup: Array<() => void> = [];

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
		this.audioMuted = !config.audioEnabled;
		const primaryNet = config.adapters.find((a) => a.enabled && a.attachment !== 'none');
		this.cableConnected = primaryNet ? primaryNet.cableConnected : false;
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: VmSessionCallbacks = {},
		options?: { cold?: boolean }
	): Promise<void> {
		this.callbacks = callbacks;
		this.screenContainer = screenContainer;
		this.destroyed = false;
		this.paused = false;
		this.pausedSnapshot = null;

		activeVmSessions.set(this.vmId, this);
		this.setupDisplayDom(screenContainer);
		this.bootInternal(undefined, options?.cold ?? false).catch((err: unknown) => {
			if (this.destroyed) return;
			const msg = err instanceof Error ? err.message : String(err);
			this.terminal?.writeText(`\r\n\x1b[31m[unkernel error] ${msg}\x1b[0m\r\n`);
			vibeBoxStore.setState(this.vmId, 'aborted');
			this.callbacks.onError?.(msg);
		});
	}

	private computeDesiredCpus(workerMode: boolean, sdk: UnkernelSdk): number {
		if (!workerMode || !self.crossOriginIsolated) return 1;
		if (sdk.webCpuBlocker?.({ worker: true })) return 1;
		const defaultCpus = Math.min(4, Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
		const requested = this.config.cpuCount ?? defaultCpus;
		return Math.max(1, Math.min(16, Math.floor(requested)));
	}

	private resolveDistro(): { url: string; sameOrigin: boolean; label: string } {
		const customUrl = this.config.storage.hda?.url;
		if (customUrl) {
			const sameOrigin =
				customUrl.startsWith('/') ||
				(typeof location !== 'undefined' && customUrl.startsWith(location.origin));
			return {
				url: sameOrigin && customUrl.startsWith('/') ? assetUrl(customUrl) : customUrl,
				sameOrigin,
				label: this.config.storage.hda?.label ?? customUrl,
			};
		}
		const distroKey: UnkernelDistro = this.config.unkernelDistro ?? 'alpine';
		const entry = DISTRO_ASSETS[distroKey] ?? DISTRO_ASSETS.alpine;
		return {
			url: entry.sameOrigin ? assetUrl(entry.url) : entry.url,
			sameOrigin: entry.sameOrigin,
			label: entry.label,
		};
	}

	private buildNetSpec(): Record<string, unknown> | undefined {
		if (!this.cableConnected) return undefined;
		const adapter = this.config.adapters.find((a) => a.enabled && a.attachment !== 'none');
		if (!adapter) return undefined;
		const relayUrl = adapter.relayUrl || DEFAULT_WISP_RELAY;
		return {
			kind: 'net',
			backend: {
				kind: 'wisp',
				servers: relayUrl,
			},
			mac: adapter.mac,
		};
	}

	private async bootInternal(restoreSnapshot?: unknown, _cold = false): Promise<void> {
		this.abortController?.abort();
		const abort = new AbortController();
		this.abortController = abort;

		this.callbacks.onProgress?.('Loading unkernel SDK...', 0.05);
		const sdk = await loadUnkernelSdk();
		this.sdk = sdk;
		if (this.destroyed || abort.signal.aborted) return;

		const distroInfo = this.resolveDistro();
		// Same-origin distros run in Web Worker mode (enabling multi-core SMP Web Workers when crossOriginIsolated).
		// Cross-origin distros without CORS headers (e.g. GitHub release assets) stream via stompFetch in inline mode.
		let useWorker = distroInfo.sameOrigin;
		let distroArg: unknown = distroInfo.url;

		if (!distroInfo.sameOrigin) {
			this.callbacks.onProgress?.(`Opening ${distroInfo.label} via Wisp relay...`, 0.12);
			const stompBase = await StompHttpDiskBase.open(
				distroInfo.url,
				() => {
					this.diskReads++;
					this.callbacks.onDiskActivity?.('hd', 'read');
				},
				abort.signal
			);
			distroArg = new sdk.BaseDisk(stompBase);
			useWorker = false;
		}

		if (this.destroyed || abort.signal.aborted) return;

		const cpus = this.computeDesiredCpus(useWorker, sdk);
		this.activeCpuCount = cpus;

		if (!this.audioOut) {
			try {
				this.audioOut = sdk.createAudioOut({ muted: this.audioMuted });
			} catch {
				this.audioOut = null;
			}
		}

		const termSize = this.terminal?.getSize() ?? { cols: 80, rows: 25, width: 640, height: 400 };
		const memoryMiB = Math.max(64, Math.min(2048, this.config.memoryMb || 512));
		const netSpec = this.buildNetSpec();

		const createOpts: Record<string, unknown> = {
			worker: useWorker,
			cpus,
			memoryMiB,
			distro: distroArg,
			jit: true,
			vsock: true,
			display: { width: 640, height: 480 },
			gpu: true,
			gl: typeof WebGL2RenderingContext !== 'undefined',
			sound: this.audioOut ?? false,
			consoleSize: { cols: termSize.cols, rows: termSize.rows },
			signal: abort.signal,
			onOutput: (bytes: Uint8Array) => {
				this.terminal?.writeBytes(bytes);
				if (this.callbacks.onSerialChar) {
					for (let i = 0; i < bytes.length; i++) {
						this.callbacks.onSerialChar(0, bytes[i]);
					}
				}
			},
			onDisplay: (mode: UnkernelDisplayMode | null) => {
				this.handleDisplayModeChange(mode);
			},
			onInput: (state: UnkernelInputState) => {
				this.inputState = state;
				this.callbacks.onMouseIntegration?.(state.tablet || state.mouse);
			},
			onProgress: (p: UnkernelBootProgress) => {
				if (p.stage === 'download') {
					const frac = p.total > 0 ? 0.15 + 0.5 * Math.min(1, p.loaded / p.total) : 0.35;
					this.callbacks.onProgress?.(`Downloading ${p.what}...`, frac);
				} else if (p.stage === 'compile') {
					this.callbacks.onProgress?.('Compiling Linux WebAssembly kernel...', 0.72);
				} else if (p.stage === 'compiled') {
					this.callbacks.onProgress?.('Allocating guest memory...', 0.85);
				} else if (p.stage === 'instantiate') {
					this.callbacks.onProgress?.(`Starting ${cpus} CPU${cpus > 1 ? 's' : ''}...`, 0.92);
				} else if (p.stage === 'start') {
					this.callbacks.onProgress?.('Booting Linux kernel...', 0.98);
				}
			},
			log: () => {
				// Keep console clean unless errors propagate to onError.
			},
		};

		if (netSpec) {
			createOpts.net = netSpec;
		}
		if (restoreSnapshot !== undefined) {
			createOpts.restore = restoreSnapshot;
		}

		this.terminal?.writeText(
			`\x1b[36m[vibeBox/unkernel]\x1b[0m Booting ${distroInfo.label} (${cpus} vCPU${cpus > 1 ? 's' : ''}, ${memoryMiB} MiB RAM${useWorker ? ', SMP Web Workers' : ', inline'})...\r\n`
		);

		const handle = await sdk.createKernel(createOpts);
		if (this.destroyed || abort.signal.aborted) {
			await handle.stop().catch(() => {});
			return;
		}

		this.handle = handle;
		const liveStats = handle.stats();
		this.activeCpuCount = liveStats.cpus || cpus;
		this.running = true;
		this.paused = false;
		this.startedAt = Date.now();
		vibeBoxStore.setState(this.vmId, 'running');
		this.callbacks.onProgress?.('Running', 1);
		this.callbacks.onReady?.();

		this.startStatsPolling();

		handle.exited
			.then(() => {
				if (this.handle !== handle) return;
				this.running = false;
				this.stopStatsPolling();
				this.stopFbLoop();
				if (!this.paused && !this.destroyed) {
					vibeBoxStore.setState(this.vmId, 'powered-off');
					this.terminal?.writeText('\r\n\x1b[33m[unkernel] Guest powered off.\x1b[0m\r\n');
					this.callbacks.onStopped?.();
				}
			})
			.catch(() => {});
	}

	private setupDisplayDom(container: HTMLElement): void {
		this.teardownDisplayDom();

		container.innerHTML = '';
		const wrapper = document.createElement('div');
		wrapper.className = 'vibebox-unkernel-screen';
		wrapper.tabIndex = 0;
		wrapper.style.position = 'relative';
		wrapper.style.width = '100%';
		wrapper.style.height = '100%';
		wrapper.style.display = 'flex';
		wrapper.style.alignItems = 'center';
		wrapper.style.justifyContent = 'center';
		wrapper.style.background = DEFAULT_BG;
		wrapper.style.outline = 'none';
		wrapper.style.overflow = 'hidden';

		const terminal = new AnsiTerminalCanvas(80, 25);
		const fbCanvas = document.createElement('canvas');
		fbCanvas.className = 'vibebox-unkernel-fb';
		fbCanvas.style.display = 'none';
		fbCanvas.style.background = '#000';
		fbCanvas.width = 640;
		fbCanvas.height = 480;

		wrapper.appendChild(terminal.canvas);
		wrapper.appendChild(fbCanvas);
		container.appendChild(wrapper);

		this.wrapperEl = wrapper;
		this.terminal = terminal;
		this.fbCanvas = fbCanvas;
		this.fbCtx = fbCanvas.getContext('2d');

		const size = terminal.getSize();
		this.nativeWidth = size.width;
		this.nativeHeight = size.height;
		this.isGraphical = false;
		this.applyCanvasScale();
		this.callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, false);

		// Keyboard input
		const onKeyDown = (e: KeyboardEvent) => {
			if (!this.keyboardEnabled || !this.handle || !this.running) return;
			this.audioOut?.resume();

			// Allow browser paste (Ctrl+V / Cmd+V / Shift+Insert) to reach the paste listener.
			if ((e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') || (e.metaKey && e.key.toLowerCase() === 'v')) {
				return;
			}

			if (this.inputState.keyboard && this.handle.evdev && this.sdk) {
				const code = this.sdk.domCodeToLinux(e.code);
				if (code !== undefined) {
					e.preventDefault();
					e.stopPropagation();
					this.handle.evdev.key(code, true);
				}
				return;
			}

			const seq = keyEventToTerminalSequence(e);
			if (seq !== null) {
				e.preventDefault();
				e.stopPropagation();
				this.handle.write(seq);
			}
		};

		const onKeyUp = (e: KeyboardEvent) => {
			if (!this.keyboardEnabled || !this.handle || !this.running) return;
			if (this.inputState.keyboard && this.handle.evdev && this.sdk) {
				const code = this.sdk.domCodeToLinux(e.code);
				if (code !== undefined) {
					e.preventDefault();
					e.stopPropagation();
					this.handle.evdev.key(code, false);
				}
			}
		};

		const onPaste = (e: ClipboardEvent) => {
			if (!this.keyboardEnabled || !this.handle || !this.running) return;
			const text = e.clipboardData?.getData('text/plain');
			if (text) {
				e.preventDefault();
				this.handle.write(text);
			}
		};

		const onMouseDown = (e: MouseEvent) => {
			wrapper.focus();
			this.audioOut?.resume();
			if (!this.mouseEnabled || !this.handle?.evdev || !this.sdk) return;
			const btn = this.sdk.domButtonToLinux(e.button);
			if (btn === undefined) return;
			if (this.inputState.tablet) {
				this.sendTabletCoords(e);
				this.handle.evdev.tabletButton(btn, true);
			} else if (this.inputState.mouse) {
				this.handle.evdev.button(btn, true);
			}
		};

		const onMouseUp = (e: MouseEvent) => {
			if (!this.mouseEnabled || !this.handle?.evdev || !this.sdk) return;
			const btn = this.sdk.domButtonToLinux(e.button);
			if (btn === undefined) return;
			if (this.inputState.tablet) {
				this.handle.evdev.tabletButton(btn, false);
			} else if (this.inputState.mouse) {
				this.handle.evdev.button(btn, false);
			}
		};

		const onMouseMove = (e: MouseEvent) => {
			if (!this.mouseEnabled || !this.handle?.evdev) return;
			if (this.inputState.tablet) {
				this.sendTabletCoords(e);
			} else if (this.inputState.mouse && document.pointerLockElement === wrapper) {
				this.handle.evdev.move(e.movementX, e.movementY);
			}
		};

		const onWheel = (e: WheelEvent) => {
			if (!this.mouseEnabled || !this.handle?.evdev) return;
			if (!this.inputState.tablet && !this.inputState.mouse) return;
			const clicks = e.deltaY > 0 ? -1 : e.deltaY < 0 ? 1 : 0;
			if (clicks === 0) return;
			e.preventDefault();
			if (this.inputState.tablet) {
				this.handle.evdev.tabletWheel(clicks);
			} else {
				this.handle.evdev.wheel(clicks);
			}
		};

		wrapper.addEventListener('keydown', onKeyDown);
		wrapper.addEventListener('keyup', onKeyUp);
		wrapper.addEventListener('paste', onPaste);
		wrapper.addEventListener('mousedown', onMouseDown);
		window.addEventListener('mouseup', onMouseUp);
		wrapper.addEventListener('mousemove', onMouseMove);
		wrapper.addEventListener('wheel', onWheel, { passive: false });

		this.domCleanup.push(
			() => wrapper.removeEventListener('keydown', onKeyDown),
			() => wrapper.removeEventListener('keyup', onKeyUp),
			() => wrapper.removeEventListener('paste', onPaste),
			() => wrapper.removeEventListener('mousedown', onMouseDown),
			() => window.removeEventListener('mouseup', onMouseUp),
			() => wrapper.removeEventListener('mousemove', onMouseMove),
			() => wrapper.removeEventListener('wheel', onWheel)
		);

		if (typeof ResizeObserver !== 'undefined') {
			this.resizeObserver = new ResizeObserver(() => {
				this.handleContainerResize();
			});
			this.resizeObserver.observe(wrapper);
		}
	}

	private sendTabletCoords(e: MouseEvent): void {
		if (!this.fbCanvas || !this.handle?.evdev) return;
		const rect = this.fbCanvas.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
		const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
		this.handle.evdev.moveTo(Math.round(nx * 32767), Math.round(ny * 32767));
	}

	private handleContainerResize(): void {
		if (!this.wrapperEl || !this.terminal) return;
		const rect = this.wrapperEl.getBoundingClientRect();
		if (rect.width < 120 || rect.height < 80) return;

		if (!this.isGraphical) {
			const res = this.terminal.fitToPixels(rect.width, rect.height);
			if (res.changed) {
				const size = this.terminal.getSize();
				this.nativeWidth = size.width;
				this.nativeHeight = size.height;
				this.handle?.resize(res.cols, res.rows);
				this.callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, false);
			}
		}
		this.applyCanvasScale();
	}

	private handleDisplayModeChange(mode: UnkernelDisplayMode | null): void {
		if (!this.terminal || !this.fbCanvas) return;
		if (mode) {
			this.isGraphical = true;
			this.nativeWidth = mode.width;
			this.nativeHeight = mode.height;
			this.fbCanvas.width = mode.width;
			this.fbCanvas.height = mode.height;
			this.fbBuffer = new Uint8ClampedArray(mode.width * mode.height * 4);
			this.fbImageData = new ImageData(mode.width, mode.height);
			this.terminal.canvas.style.display = 'none';
			this.fbCanvas.style.display = 'block';
			this.applyCanvasScale();
			this.callbacks.onScreenSize?.(mode.width, mode.height, true);
			this.startFbLoop();
		} else {
			this.stopFbLoop();
			this.isGraphical = false;
			this.fbCanvas.style.display = 'none';
			this.terminal.canvas.style.display = 'block';
			const size = this.terminal.getSize();
			this.nativeWidth = size.width;
			this.nativeHeight = size.height;
			this.applyCanvasScale();
			this.callbacks.onScreenSize?.(size.width, size.height, false);
		}
	}

	private startFbLoop(): void {
		if (this.fbRafId !== null) return;
		const tick = () => {
			if (!this.isGraphical || !this.running || this.destroyed) {
				this.fbRafId = null;
				return;
			}
			if (this.visible && this.handle && this.fbCtx && this.fbImageData && this.fbBuffer) {
				const frame = this.handle.frame(this.fbBuffer);
				if (frame && frame.width === this.fbImageData.width && frame.height === this.fbImageData.height) {
					this.fbImageData.data.set(frame.data);
					this.fbCtx.putImageData(this.fbImageData, 0, 0);
				}
			}
			this.fbRafId = requestAnimationFrame(tick);
		};
		this.fbRafId = requestAnimationFrame(tick);
	}

	private stopFbLoop(): void {
		if (this.fbRafId !== null) {
			cancelAnimationFrame(this.fbRafId);
			this.fbRafId = null;
		}
	}

	private applyCanvasScale(): void {
		const target = this.isGraphical ? this.fbCanvas : this.terminal?.canvas;
		if (!target) return;
		if (this.scaleMode === 'fit') {
			target.style.maxWidth = '100%';
			target.style.maxHeight = '100%';
			target.style.width = `${this.nativeWidth}px`;
			target.style.height = `${this.nativeHeight}px`;
			target.style.objectFit = 'contain';
		} else {
			target.style.maxWidth = 'none';
			target.style.maxHeight = 'none';
			target.style.width = `${Math.round(this.nativeWidth * this.fixedScale)}px`;
			target.style.height = `${Math.round(this.nativeHeight * this.fixedScale)}px`;
		}
	}

	private startStatsPolling(): void {
		this.stopStatsPolling();
		this.statsTimer = window.setInterval(() => {
			if (!this.handle || !this.running) return;
			const st = this.handle.stats();
			if (st.cpus > 0) this.activeCpuCount = st.cpus;
			if (st.block) {
				if (st.block.reads > this.diskReads) {
					this.diskReads = st.block.reads;
					this.callbacks.onDiskActivity?.('hd', 'read');
				}
				if (st.block.writes > this.diskWrites) {
					this.diskWrites = st.block.writes;
					this.callbacks.onDiskActivity?.('hd', 'write');
				}
			}
			if (st.net) {
				if (st.net.tx > this.netStats.txPackets) {
					this.callbacks.onNetActivity?.('tx');
				}
				if (st.net.rx > this.netStats.rxPackets) {
					this.callbacks.onNetActivity?.('rx');
				}
				this.netStats = {
					txPackets: st.net.tx,
					rxPackets: st.net.rx,
					txBytes: this.netStats.txBytes,
					rxBytes: this.netStats.rxBytes,
				};
			}
		}, 500);
	}

	private stopStatsPolling(): void {
		if (this.statsTimer !== null) {
			clearInterval(this.statsTimer);
			this.statsTimer = null;
		}
	}

	private teardownDisplayDom(): void {
		this.stopFbLoop();
		for (const fn of this.domCleanup) fn();
		this.domCleanup = [];
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.terminal?.destroy();
		this.terminal = null;
		this.fbCanvas = null;
		this.fbCtx = null;
		this.fbBuffer = null;
		this.fbImageData = null;
		this.wrapperEl = null;
	}

	async stop(): Promise<void> {
		this.abortController?.abort();
		this.stopStatsPolling();
		this.stopFbLoop();
		const h = this.handle;
		this.handle = null;
		this.running = false;
		this.paused = false;
		if (h) {
			await h.stop({ code: 0, reason: 'stopped' }).catch(() => {});
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (!this.handle || !this.running || this.paused) return;
		this.paused = true;
		this.running = false;
		this.stopStatsPolling();
		this.stopFbLoop();
		try {
			this.pausedSnapshot = await this.handle.snapshot();
			const h = this.handle;
			this.handle = null;
			await h.stop({ code: 0, reason: 'paused' }).catch(() => {});
			vibeBoxStore.setState(this.vmId, 'paused');
		} catch (err) {
			this.paused = false;
			this.running = Boolean(this.handle);
			throw err;
		}
	}

	resume(): void {
		if (!this.paused || this.destroyed) return;
		const snap = this.pausedSnapshot;
		this.pausedSnapshot = null;
		this.paused = false;
		this.bootInternal(snap ?? undefined, false).catch((err: unknown) => {
			const msg = err instanceof Error ? err.message : String(err);
			this.callbacks.onError?.(msg);
		});
	}

	reset(): void {
		this.restart();
	}

	restart(): void {
		if (this.destroyed) return;
		const prev = this.handle;
		this.handle = null;
		this.running = false;
		this.paused = false;
		this.pausedSnapshot = null;
		this.stopStatsPolling();
		this.stopFbLoop();
		this.terminal?.clear();
		Promise.resolve(prev ? prev.stop({ code: 2, reason: 'restart' }).catch(() => {}) : undefined).then(() => {
			if (this.destroyed) return;
			this.bootInternal(undefined, false).catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : String(err);
				this.callbacks.onError?.(msg);
			});
		});
	}

	acpiShutdown(): void {
		if (!this.handle || !this.running) return;
		const target = this.handle;
		target.write('\x03\rpoweroff\r');
		window.setTimeout(() => {
			if (this.handle === target && this.running) {
				void this.stop();
			}
		}, 4000);
	}

	focus(): void {
		this.wrapperEl?.focus();
	}

	async sendCtrlAltDel(): Promise<void> {
		if (!this.handle || !this.running) return;
		if (this.inputState.keyboard && this.handle.evdev && this.sdk) {
			const ctrl = this.sdk.domCodeToLinux('ControlLeft');
			const alt = this.sdk.domCodeToLinux('AltLeft');
			const del = this.sdk.domCodeToLinux('Delete');
			if (ctrl !== undefined && alt !== undefined && del !== undefined) {
				this.handle.evdev.key(ctrl, true);
				this.handle.evdev.key(alt, true);
				this.handle.evdev.key(del, true);
				this.handle.evdev.key(del, false);
				this.handle.evdev.key(alt, false);
				this.handle.evdev.key(ctrl, false);
				return;
			}
		}
		this.handle.write('\x03\rreboot\r');
	}

	async sendCtrlAltBackspace(): Promise<void> {
		if (!this.handle || !this.running) return;
		this.handle.write('\x03');
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.handle || !this.running) return;
		let out = '';
		for (const code of codes) {
			if ((code & 0x80) !== 0) continue; // Ignore break codes
			const ch = SCANCODE_TO_CHAR[code];
			if (ch) out += ch;
		}
		if (out.length > 0) {
			this.handle.write(out);
		}
	}

	async sendText(text: string): Promise<void> {
		if (!this.handle || !this.running) return;
		this.handle.write(text);
	}

	setKeyboardEnabled(enabled: boolean): void {
		// Moving focus from the outer screenContainer into wrapperEl fires blur on screenContainer;
		// keep guest keyboard active when wrapperEl itself holds focus.
		if (!enabled && this.wrapperEl) {
			const active = document.activeElement;
			if (active === this.wrapperEl || (active && this.wrapperEl.contains(active))) {
				return;
			}
		}
		this.keyboardEnabled = enabled;
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	lockMouse(): void {
		if (this.wrapperEl && typeof this.wrapperEl.requestPointerLock === 'function') {
			try {
				this.wrapperEl.requestPointerLock();
			} catch {
				// Pointer lock may require a direct user gesture.
			}
		}
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		if (this.audioOut) {
			this.audioOut.muted = muted;
		}
	}

	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
	}

	setFocused(focused: boolean): void {
		if (focused) this.focus();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
	}

	setScale(mode: 'fit' | 'fill' | 'fixed', scale?: number): void {
		this.scaleMode = mode === 'fixed' ? 'fixed' : 'fit';
		if (scale !== undefined && scale > 0) {
			this.fixedScale = scale;
		}
		this.applyCanvasScale();
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return {
			width: this.nativeWidth,
			height: this.nativeHeight,
			isGraphical: this.isGraphical,
		};
	}

	getInstance(): unknown {
		return this.handle;
	}

	isRunning(): boolean {
		return this.running;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.cableConnected;
	}

	isRemote(): boolean {
		return false;
	}

	capturePreview(): string | null {
		return this.captureScreenshot();
	}

	captureScreenshot(): string | null {
		if (this.isGraphical && this.fbCanvas) {
			try {
				return this.fbCanvas.toDataURL('image/png');
			} catch {
				return null;
			}
		}
		return this.terminal?.toDataURL() ?? null;
	}

	async saveState(): Promise<ArrayBuffer> {
		if (!this.handle || !this.sdk) {
			throw new Error('unkernel VM is not running');
		}
		const snap = await this.handle.snapshot();
		const encoded = this.sdk.encodeSnapshot(snap);
		const copy = new Uint8Array(encoded.byteLength);
		copy.set(encoded);
		return copy.buffer;
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		const sdk = this.sdk ?? (await loadUnkernelSdk());
		this.sdk = sdk;
		const snap = sdk.decodeSnapshot(new Uint8Array(buf));
		const prev = this.handle;
		this.handle = null;
		this.running = false;
		this.paused = false;
		this.stopStatsPolling();
		this.stopFbLoop();
		if (prev) {
			await prev.stop({ code: 0, reason: 'restore' }).catch(() => {});
		}
		await this.bootInternal(snap, false);
	}

	getStats(): VmSessionStats {
		const live = this.handle?.stats();
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: live?.uptimeMs ?? (this.startedAt && this.running ? Date.now() - this.startedAt : 0),
			memoryMb: this.handle?.memoryMiB ?? this.config.memoryMb,
			cpuCount: live?.cpus ?? this.activeCpuCount,
			engine: 'unkernel',
			net: { ...this.netStats },
			diskReads: live?.block?.reads ?? this.diskReads,
			diskWrites: live?.block?.writes ?? this.diskWrites,
		};
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.abortController?.abort();
		this.stopStatsPolling();
		this.stopFbLoop();
		this.unsubOutput?.();
		this.unsubOutput = null;

		const h = this.handle;
		this.handle = null;
		this.running = false;
		this.paused = false;
		this.pausedSnapshot = null;

		if (h) {
			await h.stop({ code: 0, reason: 'destroyed' }).catch(() => {});
		}
		if (this.audioOut) {
			await this.audioOut.close().catch(() => {});
			this.audioOut = null;
		}
		this.teardownDisplayDom();
		if (this.screenContainer) {
			this.screenContainer.innerHTML = '';
			this.screenContainer = null;
		}
		if (activeVmSessions.get(this.vmId) === this) {
			activeVmSessions.delete(this.vmId);
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}
}
