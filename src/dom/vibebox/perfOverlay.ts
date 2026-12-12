// VirtualBox-styled Session Information & Profile Viewer overlay for vibeBox VM displays.
// Reads counters the runner and Win32 process registry already maintain on a single 500 ms timer
// while visible, with zero background work when hidden.

const PERF_OVERLAY_KEY = 'vibebox.view.perfOverlay';
const PERF_OVERLAY_EXPANDED_KEY = 'vibebox.view.perfOverlay.expanded';
const PERF_OVERLAY_TAB_KEY = 'vibebox.view.perfOverlay.tab';
const DEFAULT_SAMPLE_MS = 500;
const DEFAULT_HISTORY_CAPACITY = 90;
const SVG_NS = 'http://www.w3.org/2000/svg';
const GRAPH_W = 196;
const GRAPH_H = 54;

export type PerfOverlayTab = 'runtime' | 'graphs' | 'consumers';

export interface PerfProcessInfo {
	pid: number;
	parentPid?: number;
	imageName: string;
	windowTitle?: string;
	workingSetBytes: number;
	cpuMs: number;
	threadCount?: number;
	handleCount?: number;
	basePriority?: number;
	state?: 'RUN' | 'WAIT' | 'SYS' | 'IDLE';
}

export interface PerfWorkerInfo {
	id: string;
	name: string;
	kind: 'cpu' | 'gpu' | 'audio' | 'disk' | 'net' | 'hle';
	threads: number;
	activeThreads: number;
	cpuWeight: number;
	memoryMb: number;
	state: 'RUN' | 'WAIT' | 'SYS' | 'IDLE';
	detail?: string;
}

export interface PerfCounters {
	// frames the host presented per second (GPU worker or 2D fallback), when known
	hostFps: number | null;
	// cumulative framebuffer updates the guest published
	guestFrames: number;
	// cumulative guest instructions
	instructions: number;
	// guest NIC and Wisp relay counters, null until the guest has a network stack
	net?: {
		framesFromGuest: number;
		framesToGuest: number;
		bytesFromGuest: number;
		bytesToGuest: number;
		tcpActive: number;
		relayLatencyMs: number;
	} | null;
	// Optional VirtualBox Session Information & Profile Viewer telemetry
	vmName?: string;
	engineLabel?: string;
	stateLabel?: string;
	paused?: boolean;
	uptimeMs?: number;
	guestRamMb?: number;
	vramMb?: number;
	cpuCount?: number;
	renderTimeMs?: number | null;
	tilesPerFrame?: number;
	guestWindows?: number;
	gpuBackend?: string;
	diskReads?: number;
	diskWrites?: number;
	streamedBytes?: number;
	audioActive?: boolean;
	resolution?: string;
	jsHeapMb?: number | null;
	processes?: readonly PerfProcessInfo[];
	workers?: readonly PerfWorkerInfo[];
}

export interface PerfSample {
	at: number;
	cpuPct: number;
	mips: number;
	hostFps: number;
	guestFps: number;
	frameMs: number;
	guestRamMb: number;
	jsHeapMb: number;
	diskOpsPerSec: number;
	diskReadsPerSec: number;
	diskWritesPerSec: number;
	netPktsPerSec: number;
	netBytesPerSec: number;
	relayLatencyMs: number;
}

export type ThreadBlockState = 'active' | 'ready' | 'idle';

export interface ConsumerBlockItem {
	id: string;
	name: string;
	subtitle: string;
	pid: number | null;
	kind: 'exe' | 'worker';
	cpuPct: number;
	sharePct: number;
	memoryMb: number;
	threadCount: number;
	activeThreads: number;
	threadBlocks: ThreadBlockState[];
	state: 'RUN' | 'WAIT' | 'SYS' | 'IDLE';
	color: string;
}

export interface ConsumerBarSegment {
	id: string;
	label: string;
	sharePct: number;
	cpuPct: number;
	memoryMb: number;
	color: string;
}

export interface ConsumerBlockSnapshot {
	items: ConsumerBlockItem[];
	segments: ConsumerBarSegment[];
	totalThreads: number;
	activeThreads: number;
	totalExeCount: number;
	totalMemoryMb: number;
}

export interface PerfOverlayOptions {
	vmName?: string;
	engineLabel?: string;
	defaultExpanded?: boolean;
	defaultTab?: PerfOverlayTab;
	embedded?: boolean;
	sampleMs?: number;
	historyCapacity?: number;
	onTogglePause?: () => void;
	onClose?: () => void;
}

export interface PerfOverlay {
	readonly element: HTMLElement;
	setEnabled(enabled: boolean): void;
	isEnabled(): boolean;
	setExpanded(expanded: boolean): void;
	isExpanded(): boolean;
	setTab(tab: PerfOverlayTab): void;
	getTab(): PerfOverlayTab;
	getHistory(): readonly PerfSample[];
	sampleNow(): void;
	destroy(): void;
}

const CONSUMER_PALETTE = [
	'#3b82f6',
	'#10b981',
	'#f59e0b',
	'#ec4899',
	'#8b5cf6',
	'#06b6d4',
	'#f97316',
	'#84cc16',
	'#e11d48',
	'#14b8a6',
] as const;

export function consumerColorForKey(key: string): string {
	let hash = 2166136261;
	for (let i = 0; i < key.length; i++) {
		hash ^= key.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return CONSUMER_PALETTE[Math.abs(hash) % CONSUMER_PALETTE.length];
}

export function isPerfOverlayEnabled(): boolean {
	try {
		return localStorage.getItem(PERF_OVERLAY_KEY) === '1';
	} catch {
		return false;
	}
}

export function setPerfOverlayEnabled(enabled: boolean): void {
	try {
		if (enabled) localStorage.setItem(PERF_OVERLAY_KEY, '1');
		else localStorage.removeItem(PERF_OVERLAY_KEY);
	} catch {
		// private mode or quota: the toggle still applies to this window
	}
}

function readStoredExpanded(fallback: boolean): boolean {
	try {
		const raw = localStorage.getItem(PERF_OVERLAY_EXPANDED_KEY);
		if (raw === '1') return true;
		if (raw === '0') return false;
	} catch {
		// ignore storage errors
	}
	return fallback;
}

function writeStoredExpanded(expanded: boolean): void {
	try {
		localStorage.setItem(PERF_OVERLAY_EXPANDED_KEY, expanded ? '1' : '0');
	} catch {
		// ignore storage errors
	}
}

function readStoredTab(fallback: PerfOverlayTab): PerfOverlayTab {
	try {
		const raw = localStorage.getItem(PERF_OVERLAY_TAB_KEY);
		if (raw === 'runtime' || raw === 'graphs' || raw === 'consumers') return raw;
	} catch {
		// ignore storage errors
	}
	return fallback;
}

function writeStoredTab(tab: PerfOverlayTab): void {
	try {
		localStorage.setItem(PERF_OVERLAY_TAB_KEY, tab);
	} catch {
		// ignore storage errors
	}
}

export function formatRate(bytesPerSec: number): string {
	if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
	if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
	return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
}

export function formatIps(ips: number): string {
	if (!Number.isFinite(ips) || ips <= 0) return '0 IPS';
	if (ips >= 1_000_000) return `${(ips / 1_000_000).toFixed(1)} MIPS`;
	if (ips >= 1_000) return `${(ips / 1_000).toFixed(0)} KIPS`;
	return `${Math.round(ips)} IPS`;
}

function formatUptimeShort(ms: number | undefined): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '--';
	const totalSec = Math.floor(ms / 1000);
	const h = Math.floor(totalSec / 3600);
	const m = Math.floor((totalSec % 3600) / 60);
	const s = totalSec % 60;
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function readJsHeapMb(counters: PerfCounters): number {
	if (typeof counters.jsHeapMb === 'number' && Number.isFinite(counters.jsHeapMb)) {
		return Math.max(0, counters.jsHeapMb);
	}
	const perfWithMem =
		typeof performance !== 'undefined'
			? (performance as Performance & { memory?: { usedJSHeapSize?: number } })
			: null;
	const used = perfWithMem?.memory?.usedJSHeapSize;
	if (typeof used === 'number' && Number.isFinite(used) && used > 0) {
		return used / (1024 * 1024);
	}
	return 0;
}

export class PerfHistoryRing {
	readonly capacity: number;
	private buf: PerfSample[] = [];

	constructor(capacity = DEFAULT_HISTORY_CAPACITY) {
		this.capacity = Math.max(2, Math.floor(capacity));
	}

	push(sample: PerfSample): void {
		if (this.buf.length >= this.capacity) {
			this.buf.shift();
		}
		this.buf.push(sample);
	}

	values(): readonly PerfSample[] {
		return this.buf;
	}

	latest(): PerfSample | null {
		return this.buf.length > 0 ? this.buf[this.buf.length - 1] : null;
	}

	get length(): number {
		return this.buf.length;
	}

	clear(): void {
		this.buf.length = 0;
	}
}

export interface SparklinePaths {
	linePath: string;
	areaPath: string;
	maxValue: number;
}

export function buildSparklineSvgPath(
	values: readonly number[],
	width: number,
	height: number,
	fixedMax?: number
): SparklinePaths {
	const w = Math.max(1, width);
	const h = Math.max(1, height);
	if (values.length === 0) {
		return { linePath: '', areaPath: '', maxValue: fixedMax ?? 1 };
	}

	let maxVal = typeof fixedMax === 'number' && fixedMax > 0 ? fixedMax : 0;
	if (maxVal <= 0) {
		for (let i = 0; i < values.length; i++) {
			const v = values[i];
			if (Number.isFinite(v) && v > maxVal) maxVal = v;
		}
		if (maxVal <= 0) maxVal = 1;
	}

	const padTop = 3;
	const padBottom = 2;
	const usableH = Math.max(1, h - padTop - padBottom);
	const count = values.length;
	const stepX = count > 1 ? w / (count - 1) : 0;

	const pts: string[] = [];
	let firstX = 0;
	let lastX = 0;
	for (let i = 0; i < count; i++) {
		const raw = Number.isFinite(values[i]) ? Math.max(0, values[i]) : 0;
		const norm = Math.min(1, raw / maxVal);
		const x = count === 1 ? w : i * stepX;
		const y = padTop + usableH * (1 - norm);
		const sx = x.toFixed(1);
		const sy = y.toFixed(1);
		if (i === 0) firstX = x;
		lastX = x;
		pts.push(`${i === 0 ? 'M' : 'L'}${sx},${sy}`);
	}

	if (count === 1) {
		const y = pts[0].split(',')[1];
		const linePath = `M0,${y} L${w.toFixed(1)},${y}`;
		const areaPath = `${linePath} L${w.toFixed(1)},${h.toFixed(1)} L0,${h.toFixed(1)} Z`;
		return { linePath, areaPath, maxValue: maxVal };
	}

	const linePath = pts.join(' ');
	const areaPath = `${linePath} L${lastX.toFixed(1)},${h.toFixed(1)} L${firstX.toFixed(1)},${h.toFixed(1)} Z`;
	return { linePath, areaPath, maxValue: maxVal };
}

function buildThreadBlocks(totalThreads: number, activeThreads: number, maxBlocks = 8): ThreadBlockState[] {
	const count = Math.max(1, Math.min(maxBlocks, Math.round(totalThreads)));
	const activeScaled =
		totalThreads <= maxBlocks
			? Math.min(count, Math.max(0, Math.round(activeThreads)))
			: Math.min(count, Math.max(activeThreads > 0 ? 1 : 0, Math.round((activeThreads / Math.max(1, totalThreads)) * count)));
	const readyCount = Math.min(count - activeScaled, Math.max(0, Math.ceil((count - activeScaled) * 0.4)));
	const blocks: ThreadBlockState[] = [];
	for (let i = 0; i < count; i++) {
		if (i < activeScaled) blocks.push('active');
		else if (i < activeScaled + readyCount) blocks.push('ready');
		else blocks.push('idle');
	}
	return blocks;
}

export interface ConsumerBlockInput {
	counters: PerfCounters;
	sample: PerfSample;
	dtSec: number;
	prevProcessCpuMs: ReadonlyMap<number, number>;
}

export function computeConsumerBlocks(input: ConsumerBlockInput): ConsumerBlockSnapshot {
	const { counters, sample, dtSec, prevProcessCpuMs } = input;
	const items: ConsumerBlockItem[] = [];
	const safeDtMs = Math.max(50, dtSec * 1000);
	const paused = Boolean(counters.paused);

	// 1. Live engine worker / subsystem thread consumers derived from real runtime telemetry
	const workerSources: PerfWorkerInfo[] = counters.workers
		? [...counters.workers]
		: buildDefaultWorkers(counters, sample, paused);

	for (const w of workerSources) {
		const cpuPct = paused ? 0 : Math.min(100, Math.max(0, w.cpuWeight));
		items.push({
			id: `worker:${w.id}`,
			name: w.name,
			subtitle: w.detail ?? w.kind.toUpperCase(),
			pid: null,
			kind: 'worker',
			cpuPct,
			sharePct: 0,
			memoryMb: Math.max(0, w.memoryMb),
			threadCount: Math.max(1, w.threads),
			activeThreads: paused ? 0 : Math.min(w.threads, Math.max(0, w.activeThreads)),
			threadBlocks: buildThreadBlocks(w.threads, paused ? 0 : w.activeThreads),
			state: paused ? 'WAIT' : w.state,
			color: consumerColorForKey(`worker:${w.id}`),
		});
	}

	// 2. Live Win32 EXEs & guest processes
	const procs = counters.processes ?? [];
	for (const p of procs) {
		const nameLower = p.imageName.toLowerCase();
		// Skip System Idle Process from active consumers so real EXEs get proportional block visibility
		if (p.pid === 0 || nameLower === 'system idle process') continue;

		const threads = Math.max(1, p.threadCount ?? 1);
		const prevCpu = prevProcessCpuMs.get(p.pid);
		let cpuPct = 0;
		if (!paused) {
			if (typeof prevCpu === 'number' && p.cpuMs >= prevCpu) {
				const deltaCpuMs = p.cpuMs - prevCpu;
				cpuPct = Math.min(100, (deltaCpuMs / safeDtMs) * 100);
			} else {
				// First sample before a delta exists: estimate a light baseline from priority and thread count
				cpuPct = p.pid >= 1024 ? Math.min(12, 1.2 + threads * 0.25) : Math.min(4, 0.3 + threads * 0.05);
			}
		}

		const memMb = Math.max(0.1, p.workingSetBytes / (1024 * 1024));
		const activeThreads = paused
			? 0
			: Math.min(threads, Math.max(cpuPct >= 0.5 ? 1 : 0, Math.ceil((cpuPct / 15) * Math.min(threads, 6))));
		const state: 'RUN' | 'WAIT' | 'SYS' | 'IDLE' =
			p.state ??
			(paused
				? 'WAIT'
				: p.pid <= 4 || nameLower === 'smss.exe' || nameLower === 'csrss.exe' || nameLower === 'services.exe' || nameLower === 'lsass.exe'
					? cpuPct >= 1.5
						? 'RUN'
						: 'SYS'
					: cpuPct >= 0.8
						? 'RUN'
						: 'WAIT');

		items.push({
			id: `exe:${p.pid}`,
			name: p.imageName,
			subtitle: p.windowTitle ? p.windowTitle : p.pid < 1024 ? 'System Service' : 'Win32 Process',
			pid: p.pid,
			kind: 'exe',
			cpuPct,
			sharePct: 0,
			memoryMb: memMb,
			threadCount: threads,
			activeThreads,
			threadBlocks: buildThreadBlocks(threads, activeThreads),
			state,
			color: consumerColorForKey(`${p.imageName}:${p.pid}`),
		});
	}

	// Sort by active CPU usage descending, then RAM descending, then name
	items.sort((a, b) => {
		if (Math.abs(b.cpuPct - a.cpuPct) > 0.05) return b.cpuPct - a.cpuPct;
		if (Math.abs(b.memoryMb - a.memoryMb) > 0.1) return b.memoryMb - a.memoryMb;
		return a.name.localeCompare(b.name);
	});

	// Compute proportional block shares (CPU weighted with a small RAM floor so idle EXEs still show)
	let totalWeight = 0;
	const weights = items.map((item) => {
		const w = Math.max(0.25, item.cpuPct + item.memoryMb * 0.02);
		totalWeight += w;
		return w;
	});

	if (totalWeight > 0) {
		for (let i = 0; i < items.length; i++) {
			items[i].sharePct = (weights[i] / totalWeight) * 100;
		}
	}

	// Build segmented bar (top 7 consumers + aggregated "Other" tail if more)
	const maxBarItems = 7;
	const segments: ConsumerBarSegment[] = [];
	if (items.length <= maxBarItems + 1) {
		for (const item of items) {
			segments.push({
				id: item.id,
				label: item.name,
				sharePct: item.sharePct,
				cpuPct: item.cpuPct,
				memoryMb: item.memoryMb,
				color: item.color,
			});
		}
	} else {
		let otherShare = 0;
		let otherCpu = 0;
		let otherMem = 0;
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (i < maxBarItems) {
				segments.push({
					id: item.id,
					label: item.name,
					sharePct: item.sharePct,
					cpuPct: item.cpuPct,
					memoryMb: item.memoryMb,
					color: item.color,
				});
			} else {
				otherShare += item.sharePct;
				otherCpu += item.cpuPct;
				otherMem += item.memoryMb;
			}
		}
		if (otherShare > 0) {
			segments.push({
				id: 'other',
				label: `Other (${items.length - maxBarItems})`,
				sharePct: otherShare,
				cpuPct: otherCpu,
				memoryMb: otherMem,
				color: '#64748b',
			});
		}
	}

	let totalThreads = 0;
	let activeThreads = 0;
	let totalExeCount = 0;
	let totalMemoryMb = 0;
	for (const item of items) {
		totalThreads += item.threadCount;
		activeThreads += item.activeThreads;
		if (item.kind === 'exe') totalExeCount++;
		totalMemoryMb += item.memoryMb;
	}

	return {
		items,
		segments,
		totalThreads,
		activeThreads,
		totalExeCount,
		totalMemoryMb,
	};
}

function buildDefaultWorkers(counters: PerfCounters, sample: PerfSample, paused: boolean): PerfWorkerInfo[] {
	const cpuCount = Math.max(1, counters.cpuCount ?? 1);
	const cpuLoad = paused ? 0 : Math.max(1, sample.cpuPct * 0.65);
	const gpuLoad = paused
		? 0
		: Math.min(35, Math.max(0.5, (sample.hostFps / 60) * 14 + (sample.frameMs > 0 ? Math.min(12, sample.frameMs * 0.6) : 0)));
	const ioLoad = paused
		? 0
		: Math.min(25, sample.diskOpsPerSec * 0.25 + sample.netPktsPerSec * 0.12);
	const workers: PerfWorkerInfo[] = [
		{
			id: 'cpu-core',
			name:
				counters.engineLabel?.toLowerCase().includes('rust') ||
				counters.engineLabel?.toLowerCase().includes(' rs')
					? 'vibe-cpu.wasm'
					: 'x86-cpu.worker',
			kind: 'cpu',
			threads: cpuCount,
			activeThreads: paused ? 0 : Math.min(cpuCount, Math.max(1, Math.ceil((sample.cpuPct / 100) * cpuCount))),
			cpuWeight: cpuLoad,
			memoryMb: counters.guestRamMb ?? 128,
			state: paused ? 'WAIT' : 'RUN',
			detail: `${formatIps(sample.mips * 1_000_000)} (${cpuCount} vCPU)`,
		},
		{
			id: 'gpu-present',
			name: 'gpu-present',
			kind: 'gpu',
			threads: 2,
			activeThreads: paused ? 0 : sample.hostFps > 0 ? 2 : 1,
			cpuWeight: gpuLoad,
			memoryMb: counters.vramMb ?? 16,
			state: paused ? 'WAIT' : sample.hostFps > 0 ? 'RUN' : 'WAIT',
			detail: counters.gpuBackend ? `${counters.gpuBackend} ${Math.round(sample.hostFps)} fps` : `${Math.round(sample.hostFps)} fps`,
		},
	];

	if (sample.diskOpsPerSec > 0 || (counters.diskReads ?? 0) + (counters.diskWrites ?? 0) > 0) {
		workers.push({
			id: 'storage-io',
			name: 'vext-disk.io',
			kind: 'disk',
			threads: 2,
			activeThreads: paused ? 0 : sample.diskOpsPerSec > 0 ? 2 : 0,
			cpuWeight: Math.max(0.4, ioLoad * 0.6),
			memoryMb: 8,
			state: paused ? 'WAIT' : sample.diskOpsPerSec > 0 ? 'RUN' : 'SYS',
			detail: `${Math.round(sample.diskOpsPerSec)} ops/s`,
		});
	}

	if (counters.net || sample.netPktsPerSec > 0) {
		workers.push({
			id: 'wisp-net',
			name: 'wisp-net.io',
			kind: 'net',
			threads: 2,
			activeThreads: paused ? 0 : sample.netPktsPerSec > 0 ? 2 : 1,
			cpuWeight: Math.max(0.4, ioLoad * 0.4 + (counters.net?.tcpActive ?? 0) * 0.3),
			memoryMb: 4,
			state: paused ? 'WAIT' : sample.netPktsPerSec > 0 ? 'RUN' : 'SYS',
			detail: `${counters.net?.tcpActive ?? 0} conn ${formatRate(sample.netBytesPerSec)}`,
		});
	}

	if (counters.audioActive) {
		workers.push({
			id: 'audio-dsp',
			name: 'audio-dsp',
			kind: 'audio',
			threads: 1,
			activeThreads: paused ? 0 : 1,
			cpuWeight: paused ? 0 : 1.5,
			memoryMb: 2,
			state: paused ? 'WAIT' : 'RUN',
			detail: 'PCM stream',
		});
	}

	return workers;
}

interface GraphCardRefs {
	root: HTMLElement;
	currentEl: HTMLElement;
	peakEl: HTMLElement;
	primaryArea: SVGPathElement;
	primaryLine: SVGPathElement;
	secondaryLine: SVGPathElement;
	footerEl: HTMLElement;
}

function createSvgElement<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
	return document.createElementNS(SVG_NS, tag);
}

function createGraphCard(
	title: string,
	primaryColor: string,
	secondaryColor: string,
	legendText: string
): GraphCardRefs {
	const root = document.createElement('div');
	root.className = 'vb-perf-graph-card';

	const head = document.createElement('div');
	head.className = 'vb-perf-graph-head';
	const titleEl = document.createElement('span');
	titleEl.className = 'vb-perf-graph-title';
	titleEl.textContent = title;
	const currentEl = document.createElement('span');
	currentEl.className = 'vb-perf-graph-val';
	currentEl.textContent = '--';
	head.append(titleEl, currentEl);

	const svg = createSvgElement('svg');
	svg.setAttribute('class', 'vb-perf-graph-svg');
	svg.setAttribute('viewBox', `0 0 ${GRAPH_W} ${GRAPH_H}`);
	svg.setAttribute('preserveAspectRatio', 'none');

	// Horizontal reference gridlines (25%, 50%, 75%)
	for (const frac of [0.25, 0.5, 0.75]) {
		const line = createSvgElement('line');
		const y = (GRAPH_H * frac).toFixed(1);
		line.setAttribute('x1', '0');
		line.setAttribute('y1', y);
		line.setAttribute('x2', String(GRAPH_W));
		line.setAttribute('y2', y);
		line.setAttribute('class', 'vb-perf-graph-grid');
		svg.appendChild(line);
	}

	const primaryArea = createSvgElement('path');
	primaryArea.setAttribute('class', 'vb-perf-graph-area');
	primaryArea.setAttribute('fill', primaryColor);
	primaryArea.setAttribute('fill-opacity', '0.22');

	const secondaryLine = createSvgElement('path');
	secondaryLine.setAttribute('class', 'vb-perf-graph-line-sec');
	secondaryLine.setAttribute('stroke', secondaryColor);
	secondaryLine.setAttribute('fill', 'none');

	const primaryLine = createSvgElement('path');
	primaryLine.setAttribute('class', 'vb-perf-graph-line');
	primaryLine.setAttribute('stroke', primaryColor);
	primaryLine.setAttribute('fill', 'none');

	svg.append(primaryArea, secondaryLine, primaryLine);

	const foot = document.createElement('div');
	foot.className = 'vb-perf-graph-foot';
	const footerEl = document.createElement('span');
	footerEl.textContent = legendText;
	const peakEl = document.createElement('span');
	peakEl.className = 'vb-perf-graph-peak';
	peakEl.textContent = 'peak --';
	foot.append(footerEl, peakEl);

	root.append(head, svg, foot);
	return { root, currentEl, peakEl, primaryArea, primaryLine, secondaryLine, footerEl };
}

interface ConsumerCardRefs {
	root: HTMLElement;
	swatch: HTMLElement;
	nameEl: HTMLElement;
	pidEl: HTMLElement;
	stateEl: HTMLElement;
	cpuEl: HTMLElement;
	memEl: HTMLElement;
	subEl: HTMLElement;
	thrCountEl: HTMLElement;
	thrBlocksEl: HTMLElement;
}

function createConsumerCard(): ConsumerCardRefs {
	const root = document.createElement('div');
	root.className = 'vb-perf-consumer-card';

	const top = document.createElement('div');
	top.className = 'vb-perf-consumer-top';
	const left = document.createElement('div');
	left.className = 'vb-perf-consumer-id';
	const swatch = document.createElement('span');
	swatch.className = 'vb-perf-consumer-swatch';
	const nameEl = document.createElement('span');
	nameEl.className = 'vb-perf-consumer-name';
	left.append(swatch, nameEl);

	const badges = document.createElement('div');
	badges.className = 'vb-perf-consumer-badges';
	const pidEl = document.createElement('span');
	pidEl.className = 'vb-perf-consumer-pid';
	const stateEl = document.createElement('span');
	stateEl.className = 'vb-perf-consumer-state';
	badges.append(pidEl, stateEl);
	top.append(left, badges);

	const mid = document.createElement('div');
	mid.className = 'vb-perf-consumer-mid';
	const subEl = document.createElement('span');
	subEl.className = 'vb-perf-consumer-sub';
	const stats = document.createElement('span');
	stats.className = 'vb-perf-consumer-metrics';
	const cpuEl = document.createElement('span');
	cpuEl.className = 'vb-perf-consumer-cpu';
	const memEl = document.createElement('span');
	memEl.className = 'vb-perf-consumer-mem';
	stats.append(cpuEl, memEl);
	mid.append(subEl, stats);

	const thrRow = document.createElement('div');
	thrRow.className = 'vb-perf-consumer-threads';
	const thrBlocksEl = document.createElement('div');
	thrBlocksEl.className = 'vb-perf-thr-blocks';
	const thrCountEl = document.createElement('span');
	thrCountEl.className = 'vb-perf-thr-count';
	thrRow.append(thrBlocksEl, thrCountEl);

	root.append(top, mid, thrRow);
	return { root, swatch, nameEl, pidEl, stateEl, cpuEl, memEl, subEl, thrCountEl, thrBlocksEl };
}

function createToggleIconSvg(expanded: boolean): SVGSVGElement {
	const svg = createSvgElement('svg');
	svg.setAttribute('class', 'vb-perf-toggle-icon');
	svg.setAttribute('viewBox', '0 0 10 10');
	svg.setAttribute('width', '10');
	svg.setAttribute('height', '10');
	svg.setAttribute('aria-hidden', 'true');
	const hLine = createSvgElement('line');
	hLine.setAttribute('x1', '2');
	hLine.setAttribute('y1', '5');
	hLine.setAttribute('x2', '8');
	hLine.setAttribute('y2', '5');
	hLine.setAttribute('stroke', 'currentColor');
	hLine.setAttribute('stroke-width', '1.5');
	svg.appendChild(hLine);
	if (!expanded) {
		const vLine = createSvgElement('line');
		vLine.setAttribute('x1', '5');
		vLine.setAttribute('y1', '2');
		vLine.setAttribute('x2', '5');
		vLine.setAttribute('y2', '8');
		vLine.setAttribute('stroke', 'currentColor');
		vLine.setAttribute('stroke-width', '1.5');
		svg.appendChild(vLine);
	}
	return svg;
}

export function createPerfOverlay(
	host: HTMLElement,
	read: () => PerfCounters | null,
	options: PerfOverlayOptions = {}
): PerfOverlay {
	const sampleMs = Math.max(100, options.sampleMs ?? DEFAULT_SAMPLE_MS);
	const history = new PerfHistoryRing(options.historyCapacity ?? DEFAULT_HISTORY_CAPACITY);
	const embedded = Boolean(options.embedded);

	let expanded = embedded ? true : options.defaultExpanded ?? readStoredExpanded(false);
	let activeTab: PerfOverlayTab = options.defaultTab ?? readStoredTab('graphs');
	let frozen = false;
	let timer = 0;

	const el = document.createElement('div');
	el.className = embedded ? 'vb-perf-overlay vb-perf-embedded' : 'vb-perf-overlay';
	el.setAttribute('aria-live', 'off');
	el.hidden = true;
	host.appendChild(el);

	// 1. Compact Status Strip (always shown when overlay is enabled)
	const strip = document.createElement('div');
	strip.className = 'vb-perf-strip';

	const stripMetrics = document.createElement('span');
	stripMetrics.className = 'vb-perf-strip-metrics';
	stripMetrics.textContent = 'CPU --% | -- MIPS | -- fps | RAM --M';

	const stripLeds = document.createElement('span');
	stripLeds.className = 'vb-perf-strip-leds';
	const diskLed = document.createElement('span');
	diskLed.className = 'vb-perf-mini-led';
	diskLed.title = 'Disk I/O Activity';
	diskLed.textContent = 'DISK';
	const netLed = document.createElement('span');
	netLed.className = 'vb-perf-mini-led';
	netLed.title = 'Network / Wisp Activity';
	netLed.textContent = 'NET';
	stripLeds.append(diskLed, netLed);

	const stripActions = document.createElement('span');
	stripActions.className = 'vb-perf-strip-actions';

	const expandBtn = document.createElement('button');
	expandBtn.type = 'button';
	expandBtn.className = 'vb-perf-btn vb-perf-expand-btn';

	if (!embedded) {
		stripActions.append(expandBtn);
	}
	strip.append(stripMetrics, stripLeds, stripActions);

	// 2. Expanded VirtualBox Session Information & Profile Viewer Panel
	const panel = document.createElement('div');
	panel.className = 'vb-perf-panel';

	// VirtualBox Header Bar
	const header = document.createElement('div');
	header.className = 'vb-perf-header';

	const headerTitleWrap = document.createElement('div');
	headerTitleWrap.className = 'vb-perf-header-title-wrap';
	const vmTitleEl = document.createElement('span');
	vmTitleEl.className = 'vb-perf-vm-name';
	vmTitleEl.textContent = options.vmName || 'Virtual Machine';
	const engineBadgeEl = document.createElement('span');
	engineBadgeEl.className = 'vb-perf-engine-badge';
	engineBadgeEl.textContent = options.engineLabel || 'vibeBox';
	const stateBadgeEl = document.createElement('span');
	stateBadgeEl.className = 'vb-perf-state-badge';
	stateBadgeEl.textContent = 'Running';
	headerTitleWrap.append(vmTitleEl, engineBadgeEl, stateBadgeEl);

	const headerControls = document.createElement('div');
	headerControls.className = 'vb-perf-header-controls';

	const pauseVmBtn = document.createElement('button');
	pauseVmBtn.type = 'button';
	pauseVmBtn.className = 'vb-perf-btn';
	pauseVmBtn.textContent = 'Pause';
	pauseVmBtn.title = 'Pause / Resume Virtual Machine';
	pauseVmBtn.hidden = !options.onTogglePause;

	const freezeBtn = document.createElement('button');
	freezeBtn.type = 'button';
	freezeBtn.className = 'vb-perf-btn';
	freezeBtn.textContent = 'Hold';
	freezeBtn.title = 'Freeze / Resume Profile Graph Sampling';

	headerControls.append(pauseVmBtn, freezeBtn);
	header.append(headerTitleWrap, headerControls);

	// VirtualBox Tab Strip
	const tabBar = document.createElement('div');
	tabBar.className = 'vb-perf-tabs';
	const tabButtons = new Map<PerfOverlayTab, HTMLButtonElement>();
	const tabDefs: Array<{ id: PerfOverlayTab; label: string }> = [
		{ id: 'runtime', label: 'Runtime' },
		{ id: 'graphs', label: 'Graphs' },
		{ id: 'consumers', label: 'Consumers' },
	];
	for (const t of tabDefs) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'vb-perf-tab';
		btn.dataset.tab = t.id;
		btn.textContent = t.label;
		tabBar.appendChild(btn);
		tabButtons.set(t.id, btn);
	}

	// Tab Body Container
	const body = document.createElement('div');
	body.className = 'vb-perf-body';

	// --- Tab 1: Runtime (VirtualBox Session Information) ---
	const runtimePane = document.createElement('div');
	runtimePane.className = 'vb-perf-pane vb-perf-pane-runtime';
	const runtimeGrid = document.createElement('div');
	runtimeGrid.className = 'vb-perf-kv-grid';

	const runtimeFields: Array<{ key: string; label: string }> = [
		{ key: 'engine', label: 'Execution Engine' },
		{ key: 'uptime', label: 'Session Uptime' },
		{ key: 'cpu', label: 'CPU / Guest Rate' },
		{ key: 'fps', label: 'Display FPS / Paint' },
		{ key: 'resolution', label: 'Screen / GPU' },
		{ key: 'ram', label: 'Guest RAM / VRAM' },
		{ key: 'heap', label: 'Host JS Heap' },
		{ key: 'disk', label: 'Storage I/O' },
		{ key: 'net', label: 'Network / Wisp' },
		{ key: 'threads', label: 'Active Consumers' },
	];
	const runtimeValEls = new Map<string, HTMLElement>();
	for (const f of runtimeFields) {
		const row = document.createElement('div');
		row.className = 'vb-perf-kv-row';
		const k = document.createElement('span');
		k.className = 'vb-perf-kv-key';
		k.textContent = f.label;
		const v = document.createElement('span');
		v.className = 'vb-perf-kv-val';
		v.textContent = '--';
		row.append(k, v);
		runtimeGrid.appendChild(row);
		runtimeValEls.set(f.key, v);
	}

	const runtimeMiniBarWrap = document.createElement('div');
	runtimeMiniBarWrap.className = 'vb-perf-mini-bar-wrap';
	const runtimeMiniBarLabel = document.createElement('div');
	runtimeMiniBarLabel.className = 'vb-perf-section-label';
	runtimeMiniBarLabel.textContent = 'Top Consumer Blocks';
	const runtimeMiniBar = document.createElement('div');
	runtimeMiniBar.className = 'vb-perf-block-bar vb-perf-block-bar-sm';
	runtimeMiniBarWrap.append(runtimeMiniBarLabel, runtimeMiniBar);

	runtimePane.append(runtimeGrid, runtimeMiniBarWrap);

	// --- Tab 2: Graphs (4 live SVG sparkline/area charts) ---
	const graphsPane = document.createElement('div');
	graphsPane.className = 'vb-perf-pane vb-perf-pane-graphs';
	const graphsGrid = document.createElement('div');
	graphsGrid.className = 'vb-perf-graphs-grid';

	const cpuGraph = createGraphCard('CPU & MIPS', '#3b82f6', '#93c5fd', 'CPU % / MIPS');
	const fpsGraph = createGraphCard('FPS & Frame Time', '#10b981', '#fbbf24', 'FPS / Paint ms');
	const memGraph = createGraphCard('Memory (MB)', '#8b5cf6', '#c4b5fd', 'Guest RAM / Heap');
	const ioGraph = createGraphCard('I/O Activity', '#f59e0b', '#38bdf8', 'Disk ops / Net KB');

	graphsGrid.append(cpuGraph.root, fpsGraph.root, memGraph.root, ioGraph.root);
	graphsPane.appendChild(graphsGrid);

	// --- Tab 3: Consumers (Proportional Block Bar + Active EXE/Thread Cards) ---
	const consumersPane = document.createElement('div');
	consumersPane.className = 'vb-perf-pane vb-perf-pane-consumers';

	const consumersSummary = document.createElement('div');
	consumersSummary.className = 'vb-perf-consumers-summary';
	consumersSummary.textContent = '0 EXEs | 0 threads active';

	const consumerBar = document.createElement('div');
	consumerBar.className = 'vb-perf-block-bar';

	const consumerLegend = document.createElement('div');
	consumerLegend.className = 'vb-perf-bar-legend';

	const consumerGrid = document.createElement('div');
	consumerGrid.className = 'vb-perf-consumers-grid';

	consumersPane.append(consumersSummary, consumerBar, consumerLegend, consumerGrid);

	body.append(runtimePane, graphsPane, consumersPane);
	panel.append(header, tabBar, body);
	el.append(strip, panel);

	// Pre-allocated card pool to avoid DOM thrashing when consumer list updates
	const cardPool: ConsumerCardRefs[] = [];

	const syncChrome = (): void => {
		panel.hidden = !expanded;
		el.classList.toggle('vb-perf-expanded', expanded);
		expandBtn.replaceChildren(createToggleIconSvg(expanded));
		const toggleLabel = expanded ? 'Collapse Profile Viewer' : 'Expand Profile Viewer';
		expandBtn.setAttribute('aria-label', toggleLabel);
		expandBtn.title = toggleLabel;
		for (const [id, btn] of tabButtons) {
			btn.classList.toggle('vb-perf-tab-active', id === activeTab);
		}
		runtimePane.hidden = activeTab !== 'runtime';
		graphsPane.hidden = activeTab !== 'graphs';
		consumersPane.hidden = activeTab !== 'consumers';
		freezeBtn.classList.toggle('vb-perf-btn-active', frozen);
		freezeBtn.textContent = frozen ? 'Live' : 'Hold';
	};

	const setExpanded = (next: boolean): void => {
		expanded = embedded ? true : Boolean(next);
		if (!embedded) writeStoredExpanded(expanded);
		syncChrome();
		if (!el.hidden) renderLatest();
	};

	const setTab = (next: PerfOverlayTab): void => {
		activeTab = next;
		writeStoredTab(next);
		syncChrome();
		if (!el.hidden) renderLatest();
	};

	expandBtn.addEventListener('click', (ev) => {
		ev.stopPropagation();
		setExpanded(!expanded);
	});

	pauseVmBtn.addEventListener('click', (ev) => {
		ev.stopPropagation();
		options.onTogglePause?.();
	});

	freezeBtn.addEventListener('click', (ev) => {
		ev.stopPropagation();
		frozen = !frozen;
		syncChrome();
	});

	for (const [id, btn] of tabButtons) {
		btn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			setTab(id);
		});
	}

	let prevCounters: {
		at: number;
		guestFrames: number;
		instructions: number;
		packets: number;
		bytes: number;
		diskReads: number;
		diskWrites: number;
	} | null = null;
	let prevProcessCpuMs = new Map<number, number>();
	let lastCounters: PerfCounters | null = null;
	let lastConsumers: ConsumerBlockSnapshot | null = null;

	const renderBlockBar = (target: HTMLElement, segments: readonly ConsumerBarSegment[], compact: boolean): void => {
		target.replaceChildren();
		for (const seg of segments) {
			const segEl = document.createElement('div');
			segEl.className = 'vb-perf-block-seg';
			segEl.style.width = `${Math.max(2, seg.sharePct).toFixed(2)}%`;
			segEl.style.background = seg.color;
			segEl.title = `${seg.label}: ${seg.cpuPct.toFixed(1)}% CPU, ${seg.memoryMb.toFixed(1)} MB (${seg.sharePct.toFixed(0)}%)`;
			if (!compact && seg.sharePct >= 11) {
				const lbl = document.createElement('span');
				lbl.className = 'vb-perf-block-seg-lbl';
				lbl.textContent = seg.label.replace(/\.exe$/i, '');
				segEl.appendChild(lbl);
			}
			target.appendChild(segEl);
		}
	};

	const renderGraphSeries = (
		refs: GraphCardRefs,
		primary: readonly number[],
		secondary: readonly number[],
		primaryMax: number | undefined,
		secondaryMax: number | undefined,
		currentText: string,
		peakText: string,
		footerText: string
	): void => {
		const p = buildSparklineSvgPath(primary, GRAPH_W, GRAPH_H, primaryMax);
		const s = buildSparklineSvgPath(secondary, GRAPH_W, GRAPH_H, secondaryMax);
		refs.primaryArea.setAttribute('d', p.areaPath);
		refs.primaryLine.setAttribute('d', p.linePath);
		refs.secondaryLine.setAttribute('d', s.linePath);
		refs.currentEl.textContent = currentText;
		refs.peakEl.textContent = peakText;
		refs.footerEl.textContent = footerText;
	};

	const renderLatest = (): void => {
		const latest = history.latest();
		const counters = lastCounters;
		const consumers = lastConsumers;

		if (!counters || !latest) {
			stripMetrics.textContent = 'Host -- fps | Guest -- fps | -- MIPS';
			return;
		}

		const paused = Boolean(counters.paused);
		const stateText = counters.stateLabel || (paused ? 'Paused' : 'Running');
		diskLed.classList.toggle('vb-perf-mini-led-on', latest.diskOpsPerSec > 0);
		netLed.classList.toggle('vb-perf-mini-led-on', latest.netPktsPerSec > 0 || latest.netBytesPerSec > 0);

		const hostFpsStr = counters.hostFps === null ? '--' : String(Math.round(counters.hostFps));
		const ipsStr = formatIps(latest.mips * 1_000_000);
		const ramStr = latest.guestRamMb > 0 ? `${Math.round(latest.guestRamMb)}M` : `${Math.round(latest.jsHeapMb)}M`;
		const pausePrefix = paused ? 'PAUSED | ' : '';
		stripMetrics.textContent = `${pausePrefix}CPU ${Math.round(latest.cpuPct)}% | ${ipsStr} | ${hostFpsStr} fps | RAM ${ramStr}`;

		if (!expanded) return;

		vmTitleEl.textContent = counters.vmName || options.vmName || 'Virtual Machine';
		engineBadgeEl.textContent = counters.engineLabel || options.engineLabel || 'vibeBox';
		stateBadgeEl.textContent = stateText;
		stateBadgeEl.classList.toggle('vb-perf-state-paused', paused);
		pauseVmBtn.textContent = paused ? 'Resume' : 'Pause';

		if (activeTab === 'runtime') {
			const setKv = (key: string, val: string): void => {
				const node = runtimeValEls.get(key);
				if (node && node.textContent !== val) node.textContent = val;
			};
			setKv('engine', `${counters.engineLabel || options.engineLabel || 'vibeBox'} (${counters.cpuCount ?? 1} vCPU)`);
			setKv('uptime', formatUptimeShort(counters.uptimeMs));
			setKv('cpu', `${latest.cpuPct.toFixed(1)}% (${ipsStr})`);
			setKv(
				'fps',
				`Host ${hostFpsStr} / Guest ${Math.round(latest.guestFps)} fps (${latest.frameMs > 0 ? `${latest.frameMs.toFixed(1)} ms` : '--'})`
			);
			setKv('resolution', `${counters.resolution || '--'} ${counters.gpuBackend ? `(${counters.gpuBackend})` : ''}`.trim());
			setKv('ram', `${counters.guestRamMb ?? 0} MB / ${counters.vramMb ?? 0} MB VRAM`);
			setKv('heap', latest.jsHeapMb > 0 ? `${latest.jsHeapMb.toFixed(1)} MB` : 'N/A');
			setKv(
				'disk',
				`${counters.diskReads ?? 0} R / ${counters.diskWrites ?? 0} W (${Math.round(latest.diskOpsPerSec)} ops/s)`
			);
			const netText = counters.net
				? `${Math.round(latest.netPktsPerSec)} pkt/s ${formatRate(latest.netBytesPerSec)} (${counters.net.tcpActive} conn${counters.net.relayLatencyMs > 0 ? `, ${Math.round(counters.net.relayLatencyMs)} ms` : ''})`
				: 'Idle / Offline';
			setKv('net', netText);
			setKv(
				'threads',
				consumers
					? `${consumers.totalExeCount} EXEs, ${consumers.activeThreads}/${consumers.totalThreads} threads`
					: '--'
			);
			if (consumers) {
				renderBlockBar(runtimeMiniBar, consumers.segments, true);
			}
			return;
		}

		if (activeTab === 'graphs') {
			const samples = history.values();
			const cpuSeries = samples.map((s) => s.cpuPct);
			const mipsSeries = samples.map((s) => s.mips);
			const fpsSeries = samples.map((s) => s.hostFps);
			const frameMsSeries = samples.map((s) => s.frameMs);
			const ramSeries = samples.map((s) => s.guestRamMb);
			const heapSeries = samples.map((s) => s.jsHeapMb);
			const diskSeries = samples.map((s) => s.diskOpsPerSec);
			const netKbSeries = samples.map((s) => s.netBytesPerSec / 1024);

			const maxOf = (arr: readonly number[]): number => arr.reduce((m, v) => (v > m ? v : m), 0);

			renderGraphSeries(
				cpuGraph,
				cpuSeries,
				mipsSeries,
				100,
				Math.max(10, maxOf(mipsSeries)),
				`${latest.cpuPct.toFixed(0)}% / ${latest.mips.toFixed(1)} MIPS`,
				`peak ${maxOf(mipsSeries).toFixed(1)} MIPS`,
				`CPU % | ${counters.cpuCount ?? 1} vCPU`
			);

			renderGraphSeries(
				fpsGraph,
				fpsSeries,
				frameMsSeries,
				Math.max(60, maxOf(fpsSeries)),
				Math.max(33, maxOf(frameMsSeries)),
				`${Math.round(latest.hostFps)} fps / ${latest.frameMs.toFixed(1)} ms`,
				`peak ${Math.round(maxOf(fpsSeries))} fps`,
				`Guest ${Math.round(latest.guestFps)} fps`
			);

			const memMax = Math.max(64, maxOf(ramSeries), maxOf(heapSeries));
			renderGraphSeries(
				memGraph,
				ramSeries,
				heapSeries,
				memMax,
				memMax,
				`${Math.round(latest.guestRamMb)}M / ${latest.jsHeapMb.toFixed(0)}M`,
				`peak ${Math.round(maxOf(heapSeries))}M heap`,
				'Guest RAM / JS Heap'
			);

			renderGraphSeries(
				ioGraph,
				diskSeries,
				netKbSeries,
				Math.max(10, maxOf(diskSeries)),
				Math.max(16, maxOf(netKbSeries)),
				`${Math.round(latest.diskOpsPerSec)} ops / ${formatRate(latest.netBytesPerSec)}`,
				`peak ${Math.round(maxOf(diskSeries))} ops`,
				`Net ${Math.round(latest.netPktsPerSec)} pkt/s`
			);
			return;
		}

		if (activeTab === 'consumers' && consumers) {
			consumersSummary.textContent = `${consumers.totalExeCount} EXEs | ${consumers.activeThreads}/${consumers.totalThreads} threads | ${consumers.totalMemoryMb.toFixed(0)} MB`;
			renderBlockBar(consumerBar, consumers.segments, false);

			consumerLegend.replaceChildren();
			for (const seg of consumers.segments.slice(0, 6)) {
				const chip = document.createElement('span');
				chip.className = 'vb-perf-legend-chip';
				const dot = document.createElement('span');
				dot.className = 'vb-perf-legend-dot';
				dot.style.background = seg.color;
				const txt = document.createElement('span');
				txt.textContent = `${seg.label.replace(/\.exe$/i, '')} ${Math.round(seg.sharePct)}%`;
				chip.append(dot, txt);
				consumerLegend.appendChild(chip);
			}

			const visibleItems = consumers.items.slice(0, 12);
			while (cardPool.length < visibleItems.length) {
				const card = createConsumerCard();
				cardPool.push(card);
				consumerGrid.appendChild(card.root);
			}
			for (let i = 0; i < cardPool.length; i++) {
				const card = cardPool[i];
				if (i >= visibleItems.length) {
					card.root.hidden = true;
					continue;
				}
				const item = visibleItems[i];
				card.root.hidden = false;
				card.swatch.style.background = item.color;
				card.nameEl.textContent = item.name;
				card.pidEl.textContent = item.pid !== null ? `PID ${item.pid}` : 'THREAD';
				card.stateEl.textContent = item.state;
				card.stateEl.className = `vb-perf-consumer-state vb-perf-st-${item.state.toLowerCase()}`;
				card.subEl.textContent = item.subtitle;
				card.cpuEl.textContent = `${item.cpuPct.toFixed(1)}%`;
				card.memEl.textContent = `${item.memoryMb.toFixed(1)} MB`;
				card.thrCountEl.textContent = `${item.activeThreads}/${item.threadCount} thr`;

				card.thrBlocksEl.replaceChildren();
				for (const st of item.threadBlocks) {
					const blk = document.createElement('span');
					blk.className = `vb-perf-thr-blk vb-perf-thr-${st}`;
					if (st === 'active') blk.style.background = item.color;
					card.thrBlocksEl.appendChild(blk);
				}
			}
		}
	};

	const sample = (): void => {
		const counters = read();
		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		if (!counters) {
			lastCounters = null;
			prevCounters = null;
			stripMetrics.textContent = 'Host -- fps | Guest -- fps | -- MIPS';
			return;
		}
		lastCounters = counters;

		const net = counters.net ?? null;
		const packets = net ? net.framesFromGuest + net.framesToGuest : 0;
		const bytes = net ? net.bytesFromGuest + net.bytesToGuest : 0;
		const diskReads = counters.diskReads ?? 0;
		const diskWrites = counters.diskWrites ?? 0;

		const prev = prevCounters;
		prevCounters = {
			at: now,
			guestFrames: counters.guestFrames,
			instructions: counters.instructions,
			packets,
			bytes,
			diskReads,
			diskWrites,
		};

		const dt = prev && now > prev.at ? (now - prev.at) / 1000 : sampleMs / 1000;
		const hasDelta = Boolean(prev && now > prev.at);

		const guestFps = hasDelta ? Math.max(0, (counters.guestFrames - prev!.guestFrames) / dt) : 0;
		const ips = hasDelta ? Math.max(0, (counters.instructions - prev!.instructions) / dt) : 0;
		const mips = ips / 1_000_000;
		const hostFps = counters.hostFps !== null && Number.isFinite(counters.hostFps) ? Math.max(0, counters.hostFps) : guestFps;
		const frameMs =
			typeof counters.renderTimeMs === 'number' && Number.isFinite(counters.renderTimeMs)
				? Math.max(0, counters.renderTimeMs)
				: hostFps > 0
					? Math.min(100, 1000 / hostFps)
					: 0;

		const diskReadsPerSec = hasDelta ? Math.max(0, (diskReads - prev!.diskReads) / dt) : 0;
		const diskWritesPerSec = hasDelta ? Math.max(0, (diskWrites - prev!.diskWrites) / dt) : 0;
		const diskOpsPerSec = diskReadsPerSec + diskWritesPerSec;
		const netPktsPerSec = hasDelta ? Math.max(0, (packets - prev!.packets) / dt) : 0;
		const netBytesPerSec = hasDelta ? Math.max(0, (bytes - prev!.bytes) / dt) : 0;

		// Estimate CPU utilization percentage from guest MIPS (normalized to 25 MIPS per vCPU)
		const cpuCapMips = Math.max(1, counters.cpuCount ?? 1) * 25;
		const cpuPct = counters.paused
			? 0
			: mips > 0
				? Math.min(100, Math.max(1, (mips / cpuCapMips) * 100))
				: hostFps > 0
					? Math.min(35, (hostFps / 60) * 18)
					: 0;

		const entry: PerfSample = {
			at: now,
			cpuPct,
			mips,
			hostFps,
			guestFps,
			frameMs,
			guestRamMb: Math.max(0, counters.guestRamMb ?? 0),
			jsHeapMb: readJsHeapMb(counters),
			diskOpsPerSec,
			diskReadsPerSec,
			diskWritesPerSec,
			netPktsPerSec,
			netBytesPerSec,
			relayLatencyMs: net?.relayLatencyMs ?? 0,
		};

		if (!frozen) {
			history.push(entry);
			lastConsumers = computeConsumerBlocks({
				counters,
				sample: entry,
				dtSec: dt,
				prevProcessCpuMs,
			});
			const nextMap = new Map<number, number>();
			if (counters.processes) {
				for (const p of counters.processes) {
					nextMap.set(p.pid, p.cpuMs);
				}
			}
			prevProcessCpuMs = nextMap;
		}

		renderLatest();
	};

	const setEnabled = (enabled: boolean): void => {
		el.hidden = !enabled;
		if (timer) {
			globalThis.clearInterval(timer);
			timer = 0;
		}
		prevCounters = null;
		if (!enabled) return;
		syncChrome();
		sample();
		timer = globalThis.setInterval(sample, sampleMs) as unknown as number;
	};

	syncChrome();

	return {
		element: el,
		setEnabled,
		isEnabled: () => !el.hidden,
		setExpanded,
		isExpanded: () => expanded,
		setTab,
		getTab: () => activeTab,
		getHistory: () => history.values(),
		sampleNow: sample,
		destroy: () => {
			if (timer) globalThis.clearInterval(timer);
			timer = 0;
			el.remove();
		},
	};
}
