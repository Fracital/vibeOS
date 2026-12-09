// Shared registry for host-managed synthetic processes (for example vibeBox
// v86 and DosWasmX virtual machines) exposed through /proc, ps, kill and
// XFCE Task Manager.

export type HostProcessState = 'R' | 'S' | 'T';

export interface HostProcessTelemetry {
	state: HostProcessState;
	/** Resident memory in bytes. */
	rssBytes: number;
	/** Virtual memory in bytes (defaults to at least rssBytes). */
	vsizeBytes?: number;
	/** Cumulative user CPU time in microseconds (10000 us = 1 jiffy at 100 Hz). */
	userMicros: number;
	/** Cumulative system CPU time in microseconds. */
	systemMicros?: number;
	/** Thread count (defaults to 1). */
	threadCount?: number;
}

export interface HostProcessSpec {
	comm: string;
	cmdline: string[];
	execPath?: string;
	ppid?: number;
	runtime?: 'js' | 'wasm';
	cwd?: string;
	nice?: number;
	startTime?: number;
	getTelemetry: () => HostProcessTelemetry;
	onSignal?: (signal: string) => boolean | void;
}

export interface HostProcessSnapshot {
	pid: number;
	ppid: number;
	pgid: number;
	comm: string;
	cmdline: string[];
	execPath: string;
	runtime: 'js' | 'wasm';
	cwd: string;
	nice: number;
	startTime: number;
	state: HostProcessState;
	rssBytes: number;
	vsizeBytes: number;
	userMicros: number;
	systemMicros: number;
	threadCount: number;
}

interface RegisteredHostProcess {
	pid: number;
	ppid: number;
	pgid: number;
	comm: string;
	cmdline: string[];
	execPath: string;
	runtime: 'js' | 'wasm';
	cwd: string;
	nice: number;
	startTime: number;
	spec: HostProcessSpec;
	lastUserMicros: number;
	lastSystemMicros: number;
}

const HOST_PID_START = 20000;
const SIGNAL_NUMBERS: Readonly<Record<string, string>> = {
	'0': 'SIG0',
	'1': 'SIGHUP',
	'2': 'SIGINT',
	'3': 'SIGQUIT',
	'9': 'SIGKILL',
	'10': 'SIGUSR1',
	'12': 'SIGUSR2',
	'13': 'SIGPIPE',
	'14': 'SIGALRM',
	'15': 'SIGTERM',
	'17': 'SIGCHLD',
	'18': 'SIGCONT',
	'19': 'SIGSTOP',
	'20': 'SIGTSTP',
	'21': 'SIGTTIN',
	'22': 'SIGTTOU',
	'28': 'SIGWINCH',
};

const entries = new Map<number, RegisteredHostProcess>();
let nextPid = HOST_PID_START;
let retiredUserMicros = 0;
let retiredSystemMicros = 0;
let everRegistered = false;

const clampNonNegative = (value: number | undefined): number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

const normalizeSignal = (signal: string | number): string => {
	const raw = String(signal).trim().toUpperCase();
	if (Object.hasOwn(SIGNAL_NUMBERS, raw)) return SIGNAL_NUMBERS[raw];
	if (raw.startsWith('SIG')) return raw;
	return 'SIG' + raw;
};

const sampleEntry = (entry: RegisteredHostProcess): HostProcessSnapshot => {
	let telemetry: HostProcessTelemetry = {
		state: 'S',
		rssBytes: 0,
		vsizeBytes: 0,
		userMicros: entry.lastUserMicros,
		systemMicros: entry.lastSystemMicros,
		threadCount: 1,
	};
	try {
		telemetry = entry.spec.getTelemetry();
	} catch {
		// Keep last known CPU counters if telemetry callback throws during teardown.
	}
	const rssBytes = Math.round(clampNonNegative(telemetry.rssBytes));
	const vsizeBytes = Math.max(rssBytes, Math.round(clampNonNegative(telemetry.vsizeBytes)));
	const userMicros = Math.max(entry.lastUserMicros, Math.round(clampNonNegative(telemetry.userMicros)));
	const systemMicros = Math.max(entry.lastSystemMicros, Math.round(clampNonNegative(telemetry.systemMicros)));
	entry.lastUserMicros = userMicros;
	entry.lastSystemMicros = systemMicros;
	const state: HostProcessState =
		telemetry.state === 'R' || telemetry.state === 'T' || telemetry.state === 'S' ? telemetry.state : 'S';
	const threadCount =
		typeof telemetry.threadCount === 'number' && Number.isFinite(telemetry.threadCount) && telemetry.threadCount >= 1
			? Math.floor(telemetry.threadCount)
			: 1;
	return {
		pid: entry.pid,
		ppid: entry.ppid,
		pgid: entry.pgid,
		comm: entry.comm,
		cmdline: [...entry.cmdline],
		execPath: entry.execPath,
		runtime: entry.runtime,
		cwd: entry.cwd,
		nice: entry.nice,
		startTime: entry.startTime,
		state,
		rssBytes,
		vsizeBytes,
		userMicros,
		systemMicros,
		threadCount,
	};
};

export function registerHostProcess(spec: HostProcessSpec): number {
	while (entries.has(nextPid)) nextPid++;
	const pid = nextPid++;
	const comm = (spec.comm || spec.cmdline[0] || 'host').slice(0, 15);
	const cmdline = spec.cmdline.length > 0 ? [...spec.cmdline] : [comm];
	const entry: RegisteredHostProcess = {
		pid,
		ppid: spec.ppid ?? 1,
		pgid: pid,
		comm,
		cmdline,
		execPath: spec.execPath || `/usr/bin/${comm}`,
		runtime: spec.runtime ?? 'wasm',
		cwd: spec.cwd ?? '/home/user',
		nice: spec.nice ?? 0,
		startTime: spec.startTime ?? Date.now(),
		spec,
		lastUserMicros: 0,
		lastSystemMicros: 0,
	};
	entries.set(pid, entry);
	everRegistered = true;
	return pid;
}

export function unregisterHostProcess(pid: number): boolean {
	const entry = entries.get(pid);
	if (!entry) return false;
	const finalSnap = sampleEntry(entry);
	retiredUserMicros += finalSnap.userMicros;
	retiredSystemMicros += finalSnap.systemMicros;
	entries.delete(pid);
	return true;
}

export function getHostProcess(pid: number): HostProcessSnapshot | undefined {
	const entry = entries.get(pid);
	return entry ? sampleEntry(entry) : undefined;
}

export function listHostProcesses(): HostProcessSnapshot[] {
	const out: HostProcessSnapshot[] = [];
	for (const entry of entries.values()) {
		out.push(sampleEntry(entry));
	}
	out.sort((a, b) => a.pid - b.pid);
	return out;
}

export function getHostProcessRssBytes(): number {
	let total = 0;
	for (const entry of entries.values()) {
		total += sampleEntry(entry).rssBytes;
	}
	return total;
}

export function getHostProcessCpuTotals(): {
	userMicros: number;
	systemMicros: number;
	runningCount: number;
	observed: boolean;
} {
	let userMicros = retiredUserMicros;
	let systemMicros = retiredSystemMicros;
	let runningCount = 0;
	for (const entry of entries.values()) {
		const snap = sampleEntry(entry);
		userMicros += snap.userMicros;
		systemMicros += snap.systemMicros;
		if (snap.state === 'R') runningCount++;
	}
	return { userMicros, systemMicros, runningCount, observed: everRegistered };
}

export function signalHostProcess(pid: number, signal: string | number): boolean {
	const entry = entries.get(pid);
	if (!entry) return false;
	const normalized = normalizeSignal(signal);
	if (normalized === 'SIG0') return true;
	const result = entry.spec.onSignal?.(normalized);
	return result !== false;
}

export function resetHostProcessRegistryForTests(): void {
	entries.clear();
	nextPid = HOST_PID_START;
	retiredUserMicros = 0;
	retiredSystemMicros = 0;
	everRegistered = false;
}
