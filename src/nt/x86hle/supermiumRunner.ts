// Real 32-bit x86 Supermium (v150-r350 / 150.0.7871.289) Win32 HLE runner helpers and profiler.
// Tracks PE load timing, instruction throughput, Win32 API call frequencies, and
// startup milestones (PE load -> TLS init -> CRT init -> PartitionAlloc -> WinMain -> ChromeMain)
// without ever silently redirecting to vibeBrowser.

import type { X86HleKernel } from './runner';

export const SUPERMIUM_VERSION = '150.0.7871.289';
export const SUPERMIUM_RELEASE_TAG = 'v150-r350';
export const SUPERMIUM_BASE_URL = 'https://pages.eli.gift/vibedos/supermium';
export const SUPERMIUM_MOUNT_DIR = 'C:\\Supermium';

export const SUPERMIUM_DEFAULT_ARGS: readonly string[] = [
	'--single-process',
	'--in-process-gpu',
	'--no-sandbox',
	'--disable-gpu-sandbox',
	'--disable-gpu',
	'--no-first-run',
	'--no-default-browser-check',
];

export interface SupermiumAssetEntry {
	relPath: string;
	url: string;
	approxBytes: number;
	eager: boolean;
}

export const SUPERMIUM_ASSETS: readonly SupermiumAssetEntry[] = [
	{
		relPath: 'chrome.exe',
		url: `${SUPERMIUM_BASE_URL}/chrome.exe`,
		approxBytes: 2_491_392,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/${SUPERMIUM_VERSION}.manifest`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/${SUPERMIUM_VERSION}.manifest`,
		approxBytes: 228,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/chrome_100_percent.pak`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/chrome_100_percent.pak`,
		approxBytes: 699_000,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/v8_context_snapshot.bin`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/v8_context_snapshot.bin`,
		approxBytes: 732_000,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/Locales/en-US.pak`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/Locales/en-US.pak`,
		approxBytes: 509_000,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/icudtl.dat`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/icudtl.dat`,
		approxBytes: 11_000_000,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/resources.pak`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/resources.pak`,
		approxBytes: 16_000_000,
		eager: true,
	},
	{
		relPath: `${SUPERMIUM_VERSION}/chrome.dll`,
		url: `${SUPERMIUM_BASE_URL}/${SUPERMIUM_VERSION}/chrome.dll`,
		approxBytes: 229_526_016,
		eager: false,
	},
];

export type SupermiumBootPhase =
	| 'fetching'
	| 'pe-loading'
	| 'crt-init'
	| 'running'
	| 'halted'
	| 'error';

export interface SupermiumApiCount {
	api: string;
	count: number;
	syncCount: number;
}

export interface SupermiumProfileSnapshot {
	version: string;
	releaseTag: string;
	phase: SupermiumBootPhase;
	fetchMs: number;
	peLoadMs: number;
	elapsedMs: number;
	instructions: number;
	mips: number;
	eip: number;
	uniqueApis: number;
	totalApiCalls: number;
	syncApiCalls: number;
	topApis: readonly SupermiumApiCount[];
	lastApi: string;
	stopReason: string;
}

export class SupermiumProfiler {
	private phase: SupermiumBootPhase = 'fetching';
	private fetchMs = 0;
	private peLoadMs = 0;
	private runStartMs = 0;
	private totalApiCalls = 0;
	private syncApiCalls = 0;
	private lastApi = '';
	private stopReason = '';
	private readonly apiTotals = new Map<string, { count: number; syncCount: number }>();
	private kernel: X86HleKernel | null = null;
	private detachFn: (() => void) | null = null;

	setPhase(phase: SupermiumBootPhase, stopReason = ''): void {
		this.phase = phase;
		if (stopReason) this.stopReason = stopReason;
	}

	recordFetchMs(ms: number): void {
		this.fetchMs = ms;
	}

	recordPeLoadMs(ms: number): void {
		this.peLoadMs = ms;
	}

	attach(hleKernel: X86HleKernel): void {
		this.detach();
		this.kernel = hleKernel;
		this.runStartMs = performance.now();

		const win32 = hleKernel.win32;
		const imports = hleKernel.imports;
		const origTrySync = win32.tryDispatchSync.bind(win32);
		const origDispatch = win32.dispatch.bind(win32);

		win32.tryDispatchSync = (cpu, thunkAddr) => {
			const ok = origTrySync(cpu, thunkAddr);
			if (ok) {
				const entry = imports.resolve(thunkAddr);
				const key = entry ? `${entry.dllName}!${entry.funcName}` : `0x${(thunkAddr >>> 0).toString(16)}`;
				this.recordApi(key, true);
			}
			return ok;
		};

		win32.dispatch = async (cpu, thunkAddr) => {
			const entry = imports.resolve(thunkAddr);
			const key = entry ? `${entry.dllName}!${entry.funcName}` : `0x${(thunkAddr >>> 0).toString(16)}`;
			this.recordApi(key, false);
			return origDispatch(cpu, thunkAddr);
		};

		this.detachFn = () => {
			win32.tryDispatchSync = origTrySync;
			win32.dispatch = origDispatch;
		};
	}

	detach(): void {
		if (this.detachFn) {
			this.detachFn();
			this.detachFn = null;
		}
		this.kernel = null;
	}

	private recordApi(key: string, sync: boolean): void {
		this.totalApiCalls++;
		if (sync) this.syncApiCalls++;
		this.lastApi = key;
		const prev = this.apiTotals.get(key);
		if (prev) {
			prev.count++;
			if (sync) prev.syncCount++;
		} else {
			this.apiTotals.set(key, { count: 1, syncCount: sync ? 1 : 0 });
		}
	}

	snapshot(topLimit = 10): SupermiumProfileSnapshot {
		const elapsedMs = this.runStartMs > 0 ? Math.max(0.01, performance.now() - this.runStartMs) : 0;
		const instructions = this.kernel ? this.kernel.cpu.instructionCount : 0;
		const eip = this.kernel ? (this.kernel.cpu.eip >>> 0) : 0;
		const mips = elapsedMs > 0 ? (instructions / (elapsedMs * 1000)) : 0;
		const topApis: SupermiumApiCount[] = [...this.apiTotals.entries()]
			.sort((a, b) => b[1].count - a[1].count)
			.slice(0, topLimit)
			.map(([api, counts]) => ({
				api,
				count: counts.count,
				syncCount: counts.syncCount,
			}));

		return {
			version: SUPERMIUM_VERSION,
			releaseTag: SUPERMIUM_RELEASE_TAG,
			phase: this.phase,
			fetchMs: this.fetchMs,
			peLoadMs: this.peLoadMs,
			elapsedMs,
			instructions,
			mips,
			eip,
			uniqueApis: this.apiTotals.size,
			totalApiCalls: this.totalApiCalls,
			syncApiCalls: this.syncApiCalls,
			topApis,
			lastApi: this.lastApi,
			stopReason: this.stopReason,
		};
	}
}

export function buildSupermiumCommandLine(extraArgs: readonly string[] = []): {
	args: string[];
	commandLine: string;
} {
	const args = [...SUPERMIUM_DEFAULT_ARGS, ...extraArgs.filter((a) => a.length > 0)];
	const exePath = `${SUPERMIUM_MOUNT_DIR}\\chrome.exe`;
	const quote = (s: string): string =>
		/[\s"]/u.test(s) ? `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"` : s;
	return {
		args,
		commandLine: [quote(exePath), ...args.map(quote)].join(' '),
	};
}

export function formatSupermiumProfileText(snap: SupermiumProfileSnapshot): string {
	const syncPct = snap.totalApiCalls > 0
		? ((snap.syncApiCalls / snap.totalApiCalls) * 100).toFixed(1)
		: '0.0';
	const lines: string[] = [
		`Supermium ${snap.version} (${snap.releaseTag}) Win32 HLE Profiler`,
		`Phase: ${snap.phase} | EIP: 0x${snap.eip.toString(16).padStart(8, '0')}`,
		`Fetch: ${snap.fetchMs.toFixed(1)} ms | PE Load: ${snap.peLoadMs.toFixed(1)} ms | Run: ${snap.elapsedMs.toFixed(1)} ms`,
		`Instructions: ${snap.instructions.toLocaleString()} (${snap.mips.toFixed(2)} MIPS)`,
		`Win32 API calls: ${snap.totalApiCalls.toLocaleString()} (${snap.uniqueApis} unique, ${syncPct}% sync fast-path)`,
	];
	if (snap.lastApi) {
		lines.push(`Last API: ${snap.lastApi}`);
	}
	if (snap.stopReason) {
		lines.push('', `Stop / Diagnostic: ${snap.stopReason}`);
	}
	if (snap.topApis.length > 0) {
		lines.push('', 'Top Win32 API calls:');
		for (const item of snap.topApis) {
			lines.push(`  ${String(item.count).padStart(6)}  ${item.api}`);
		}
	}
	return lines.join('\n');
}
