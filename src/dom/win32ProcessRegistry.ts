import type {
	LiberNtSystemProvider,
	LiveWin32NetworkStats,
	LiveWin32ProcessInfo,
	LiveWin32StorageStats,
} from '../nt/x86hle/liberntDlls';

export interface LiveWin32ProcessRegistration {
	imageName: string;
	windowTitle: string;
	workingSetBytes?: number;
	parentPid?: number;
	terminate: () => void;
}

export interface LiveWin32ProcessHandle {
	readonly pid: number;
	updateTitle(title: string): void;
	updateStats(stats: { workingSetBytes?: number; cpuMs?: number }): void;
	unregister(): void;
}

interface LiveWin32ProcessRecord {
	pid: number;
	parentPid: number;
	sessionId: number;
	imageName: string;
	windowTitle: string;
	workingSetBytes: number;
	cpuMs: number;
	startedAt: number;
	handleCount: number;
	threadCount: number;
	basePriority: number;
	terminate: () => void;
}

const BOOT_TIME_MS = Date.now();
const EXPLORER_PID = 1024;
const DEFAULT_QUOTA_BYTES = 1024 * 1024 * 1024;

const SYSTEM_PROCESS_TEMPLATES: readonly Omit<LiveWin32ProcessInfo, 'startedAt' | 'cpuMs'>[] = [
	{
		pid: 0,
		parentPid: 0,
		sessionId: 0,
		imageName: 'System Idle Process',
		windowTitle: '',
		workingSetBytes: 28 * 1024,
		handleCount: 0,
		threadCount: 1,
		basePriority: 0,
	},
	{
		pid: 4,
		parentPid: 0,
		sessionId: 0,
		imageName: 'System',
		windowTitle: '',
		workingSetBytes: 244 * 1024,
		handleCount: 248,
		threadCount: 52,
		basePriority: 8,
	},
	{
		pid: 368,
		parentPid: 4,
		sessionId: 0,
		imageName: 'smss.exe',
		windowTitle: '',
		workingSetBytes: 384 * 1024,
		handleCount: 19,
		threadCount: 3,
		basePriority: 11,
	},
	{
		pid: 424,
		parentPid: 368,
		sessionId: 0,
		imageName: 'csrss.exe',
		windowTitle: '',
		workingSetBytes: 4_120 * 1024,
		handleCount: 380,
		threadCount: 11,
		basePriority: 13,
	},
	{
		pid: 448,
		parentPid: 368,
		sessionId: 0,
		imageName: 'winlogon.exe',
		windowTitle: '',
		workingSetBytes: 4_860 * 1024,
		handleCount: 492,
		threadCount: 18,
		basePriority: 13,
	},
	{
		pid: 492,
		parentPid: 448,
		sessionId: 0,
		imageName: 'services.exe',
		windowTitle: '',
		workingSetBytes: 3_680 * 1024,
		handleCount: 274,
		threadCount: 15,
		basePriority: 9,
	},
	{
		pid: 504,
		parentPid: 448,
		sessionId: 0,
		imageName: 'lsass.exe',
		windowTitle: '',
		workingSetBytes: 5_940 * 1024,
		handleCount: 342,
		threadCount: 21,
		basePriority: 9,
	},
	{
		pid: 664,
		parentPid: 492,
		sessionId: 0,
		imageName: 'svchost.exe',
		windowTitle: '',
		workingSetBytes: 4_820 * 1024,
		handleCount: 198,
		threadCount: 17,
		basePriority: 8,
	},
	{
		pid: 748,
		parentPid: 492,
		sessionId: 0,
		imageName: 'svchost.exe',
		windowTitle: '',
		workingSetBytes: 18_420 * 1024,
		handleCount: 1124,
		threadCount: 64,
		basePriority: 8,
	},
	{
		pid: EXPLORER_PID,
		parentPid: 448,
		sessionId: 0,
		imageName: 'explorer.exe',
		windowTitle: 'Program Manager',
		workingSetBytes: 22_640 * 1024,
		handleCount: 386,
		threadCount: 14,
		basePriority: 8,
	},
];

const liveProcesses = new Map<number, LiveWin32ProcessRecord>();
let nextPid = 1200;

let manualInOctets = 0;
let manualOutOctets = 0;
let manualInPkts = 0;
let manualOutPkts = 0;

let cachedStorageStats: LiveWin32StorageStats = {
	quotaBytes: DEFAULT_QUOTA_BYTES,
	usageBytes: 0,
};
let lastStorageRefreshMs = 0;
let storageRefreshInFlight = false;

function refreshStorageStatsIfStale(): void {
	if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.estimate !== 'function') {
		return;
	}
	const now = Date.now();
	if (storageRefreshInFlight || now - lastStorageRefreshMs < 5000) {
		return;
	}
	storageRefreshInFlight = true;
	lastStorageRefreshMs = now;
	void navigator.storage
		.estimate()
		.then((est) => {
			if (typeof est.quota === 'number' && Number.isFinite(est.quota) && est.quota > 0) {
				cachedStorageStats.quotaBytes = Math.floor(est.quota);
			}
			if (typeof est.usage === 'number' && Number.isFinite(est.usage) && est.usage >= 0) {
				cachedStorageStats.usageBytes = Math.floor(est.usage);
			}
		})
		.catch(() => {
			// keep the last cached estimate if storage quota lookup fails
		})
		.finally(() => {
			storageRefreshInFlight = false;
		});
}

function normalizeImageName(raw: string): string {
	const cleaned = raw.replace(/\\/g, '/');
	const slash = cleaned.lastIndexOf('/');
	const base = slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
	return base.trim() || 'app.exe';
}

export function registerLiveWin32Process(reg: LiveWin32ProcessRegistration): LiveWin32ProcessHandle {
	const pid = nextPid;
	nextPid += 4;
	const now = Date.now();
	const record: LiveWin32ProcessRecord = {
		pid,
		parentPid: reg.parentPid ?? EXPLORER_PID,
		sessionId: 0,
		imageName: normalizeImageName(reg.imageName),
		windowTitle: reg.windowTitle || normalizeImageName(reg.imageName),
		workingSetBytes: Math.max(512 * 1024, reg.workingSetBytes ?? 6 * 1024 * 1024),
		cpuMs: 120,
		startedAt: now,
		handleCount: 48,
		threadCount: 2,
		basePriority: 8,
		terminate: reg.terminate,
	};
	liveProcesses.set(pid, record);
	refreshStorageStatsIfStale();

	return {
		pid,
		updateTitle(title: string): void {
			const cur = liveProcesses.get(pid);
			if (cur && title.trim()) {
				cur.windowTitle = title.trim();
			}
		},
		updateStats(stats: { workingSetBytes?: number; cpuMs?: number }): void {
			const cur = liveProcesses.get(pid);
			if (!cur) return;
			if (typeof stats.workingSetBytes === 'number' && Number.isFinite(stats.workingSetBytes)) {
				cur.workingSetBytes = Math.max(512 * 1024, Math.floor(stats.workingSetBytes));
			}
			if (typeof stats.cpuMs === 'number' && Number.isFinite(stats.cpuMs)) {
				cur.cpuMs = Math.max(cur.cpuMs, Math.floor(stats.cpuMs));
			}
		},
		unregister(): void {
			liveProcesses.delete(pid);
		},
	};
}

export function recordWin32NetworkTransfer(inBytes: number, outBytes = 0): void {
	if (Number.isFinite(inBytes) && inBytes > 0) {
		manualInOctets += Math.floor(inBytes);
		manualInPkts += Math.max(1, Math.ceil(inBytes / 1460));
	}
	if (Number.isFinite(outBytes) && outBytes > 0) {
		manualOutOctets += Math.floor(outBytes);
		manualOutPkts += Math.max(1, Math.ceil(outBytes / 1460));
	}
}

export function listLiveWin32Processes(): LiveWin32ProcessInfo[] {
	const now = Date.now();
	const uptimeMs = Math.max(1000, now - BOOT_TIME_MS);
	const out: LiveWin32ProcessInfo[] = SYSTEM_PROCESS_TEMPLATES.map((tpl) => {
		const cpuMs =
			tpl.pid === 0
				? Math.floor(uptimeMs * 0.85)
				: tpl.pid === 4
					? Math.floor(uptimeMs * 0.02)
					: tpl.pid === EXPLORER_PID
						? Math.floor(uptimeMs * 0.015)
						: Math.floor(uptimeMs * 0.002);
		return {
			...tpl,
			cpuMs,
			startedAt: BOOT_TIME_MS,
		};
	});

	for (const rec of liveProcesses.values()) {
		const elapsedMs = Math.max(100, now - rec.startedAt);
		out.push({
			pid: rec.pid,
			parentPid: rec.parentPid,
			sessionId: rec.sessionId,
			imageName: rec.imageName,
			windowTitle: rec.windowTitle,
			workingSetBytes: rec.workingSetBytes,
			cpuMs: Math.max(rec.cpuMs, Math.floor(elapsedMs * 0.04)),
			startedAt: rec.startedAt,
			handleCount: rec.handleCount,
			threadCount: rec.threadCount,
			basePriority: rec.basePriority,
		});
	}

	return out;
}

export function terminateLiveWin32Process(pid: number): boolean {
	const rec = liveProcesses.get(pid);
	if (!rec) return false;
	liveProcesses.delete(pid);
	try {
		rec.terminate();
	} catch {
		// window may already be closing
	}
	return true;
}

export function getLiveWin32NetworkStats(): LiveWin32NetworkStats {
	let perfInOctets = 0;
	let perfOutOctets = 0;
	let perfInPkts = 0;
	let perfOutPkts = 0;

	if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
		const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const bytes = (e.transferSize && e.transferSize > 0 ? e.transferSize : e.encodedBodySize) || 0;
			if (bytes > 0) {
				perfInOctets += bytes;
				perfInPkts += Math.max(1, Math.ceil(bytes / 1460));
				perfOutOctets += 384 + Math.floor(bytes * 0.04);
				perfOutPkts += Math.max(1, Math.ceil(bytes / 2920));
			}
		}
	}

	return {
		inOctets: (perfInOctets + manualInOctets) >>> 0,
		outOctets: (perfOutOctets + manualOutOctets) >>> 0,
		inUcastPkts: (perfInPkts + manualInPkts) >>> 0,
		outUcastPkts: (perfOutPkts + manualOutPkts) >>> 0,
		speedBps: 100_000_000,
	};
}

export function getLiveWin32StorageStats(): LiveWin32StorageStats {
	refreshStorageStatsIfStale();
	return { ...cachedStorageStats };
}

export const win32SystemProvider: LiberNtSystemProvider = {
	listProcesses: listLiveWin32Processes,
	terminateProcess: terminateLiveWin32Process,
	getNetworkStats: getLiveWin32NetworkStats,
	getStorageStats: getLiveWin32StorageStats,
};

refreshStorageStatsIfStale();
