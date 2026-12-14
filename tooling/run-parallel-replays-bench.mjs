#!/usr/bin/env node
// Parallel Windows replay benchmark and schema verifier across devbox and ssh host-bench.
// Respects host-bench <12G RAM limit, no sudo, and no SSH agent forwarding.

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const WINDOWS_EDITIONS = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

const DEFAULT_REPLAY_DIR = '/home/dev/.cache/vibeos-replays';
const DEFAULT_OUT_PATH = '/tmp/windows-replays-verification.json';
const DEFAULT_REMOTE_HOST = 'host-bench';
const DEFAULT_REMOTE_REPO = '~/src/vibeos';
const GENERATOR_REL_PATH = 'tooling/generate-windows-replays.mjs';
const INDEX_REL_PATH = 'replays/index.json';

// host-bench has MemoryHigh=12G and MemoryMax=16G with no swap; keep total budget under 11 GiB.
const HOST_BENCH_MAX_RAM_MB = 11264;
const HOST_BENCH_PER_WORKER_RAM_MB = 768;

const EXPECTED_FILES_PER_EDITION = [
	{ name: 'boot-sequence.replay.json', kind: 'boot', format: 'json' },
	{ name: 'boot-sequence.replay.xml', kind: 'boot', format: 'xml' },
	{ name: 'interactive-session.replay.json', kind: 'interactive', format: 'json' },
	{ name: 'interactive-session.replay.xml', kind: 'interactive', format: 'xml' },
];

const REQUIRED_SCENARIOS = [
	{
		id: 'Boot',
		scope: 'boot',
		patterns: [/boot|smss|csrss|winlogon|logonui|shell_traywnd|progman|syslistview32/i],
	},
	{
		id: 'Start Menu',
		scope: 'interactive',
		patterns: [/start[\s_-]?menu|startmenu|all[\s_-]?programs|profile[\s_-]?menu|dv2controlhost/i],
	},
	{
		id: 'Explorer subviews',
		scope: 'interactive',
		// Require explorer context plus at least two subview targets (Computer/This PC, Desktop, Documents, C:\, Program Files).
		subviewPatterns: [
			/this[\s_-]?pc|my[\s_-]?computer|\bcomputer\b/i,
			/\bdesktop\b/i,
			/\bdocuments\b|my[\s_-]?documents/i,
			/c:\\\\?|local[\s_-]?disk|program[\s_-]?files/i,
		],
		patterns: [/explorer|cabinetwclass|syslistview32/i],
	},
	{
		id: 'Folder Options',
		scope: 'interactive',
		patterns: [/folder[\s_-]?options/i],
	},
	{
		id: 'Settings',
		scope: 'interactive',
		patterns: [
			/control[\s_-]?panel|windows[\s_-]?settings|personalization|display[\s_-]?settings|date[\s_-]?(&|and)[\s_-]?time|add[\/_\s-]?remove|system[\s_-]?properties|\bsettings\b/i,
		],
	},
	{
		id: 'Browser',
		scope: 'interactive',
		patterns: [/internet[\s_-]?explorer|iexplore|\bie[\s_-]?(5|6|7|8|9|10|11)\b|microsoft[\s_-]?edge|msedge|\bbrowser\b/i],
	},
	{
		id: 'Notepad',
		scope: 'interactive',
		patterns: [/\bnotepad(\.exe)?\b(?!\s*\+\+|pp|_plus)/i],
	},
	{
		id: 'Notepad++',
		scope: 'interactive',
		patterns: [/notepad\+\+|notepadpp|notepad_plus_plus|\bnpp\b/i],
	},
	{
		id: 'Calc',
		scope: 'interactive',
		patterns: [/\bcalculator\b|\bcalc(\.exe)?\b/i],
	},
	{
		id: 'Paint',
		scope: 'interactive',
		patterns: [/\bms?paint(\.exe)?\b|\bpaint\b/i],
	},
	{
		id: 'TaskMgr',
		scope: 'interactive',
		patterns: [/task[\s_-]?manager|\btaskmgr(\.exe)?\b/i],
	},
	{
		id: 'Aero Snap',
		scope: 'interactive',
		patterns: [/aero[\s_-]?snap|edge[\s_-]?snap|corner[\s_-]?snap|window[\s_-]?snap|snap[\s_-]?(left|right|top|bottom|corner|edge)/i],
	},
	{
		id: 'Tray Flyouts',
		scope: 'interactive',
		patterns: [
			/tray[\s_-]?flyout|calendar[\s_-]?flyout|volume[\s_-]?flyout|network[\s_-]?flyout|taskbar[\s_-]?hover|notification[\s_-]?flyout|systray[\s_-]?flyout|\bflyout/i,
		],
	},
];

const WIN32_API_RE =
	/\b(CreateWindowEx[AW]?|CreateWindow[AW]?|RegisterClassEx[AW]?|RegisterClass[AW]?|ShowWindow(Async)?|UpdateWindow|BeginPaint|EndPaint|DrawThemeBackground(Ex)?|DwmExtendFrameIntoClientArea|DwmSetWindowAttribute|DrawShadowText|SetWindowPos|MoveWindow|SendMessage[AW]?|PostMessage[AW]?|GetMessage[AW]?|PeekMessage[AW]?|TranslateMessage|DispatchMessage[AW]?|DefWindowProc[AW]?|DestroyWindow|InvalidateRect|ValidateRect|BitBlt|StretchBlt|FillRect|DrawText[AW]?|TextOut[AW]?|ExtTextOut[AW]?|GetDC|ReleaseDC|CreateCompatibleDC|CreateCompatibleBitmap|SelectObject|DeleteObject|DeleteDC|TrackPopupMenu(Ex)?|ShellExecute(Ex)?[AW]?|CreateProcess[AW]?|SetForegroundWindow|SetActiveWindow|SetFocus|AnimateWindow|SystemParametersInfo[AW]?|LoadImage[AW]?|LoadIcon[AW]?|LoadCursor[AW]?|SetWindowText[AW]?|GetWindowRect|GetClientRect|SHGetFolderPath[AW]?|RegOpenKeyEx[AW]?|RegQueryValueEx[AW]?|NtCreateProcess|NtCreateSection|RtlInitUnicodeString|LdrLoadDll|SetCursorPos|mouse_event|keybd_event|SendInput)\b/;

const CREATE_WINDOW_API_RE = /\bCreateWindow(Ex)?[AW]?\b/;
const DESTROY_WINDOW_API_RE = /\bDestroyWindow\b/;

function parseArgs(argv) {
	const opts = {
		editions: [...WINDOWS_EDITIONS],
		replayDir: DEFAULT_REPLAY_DIR,
		outPath: DEFAULT_OUT_PATH,
		remoteHost: DEFAULT_REMOTE_HOST,
		remoteRepo: DEFAULT_REMOTE_REPO,
		rounds: 1,
		localWorkers: Math.min(os.cpus().length, WINDOWS_EDITIONS.length),
		remoteWorkers: 6,
		validateOnly: false,
		localOnly: false,
		jsonStdout: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--editions' && argv[i + 1]) {
			opts.editions = argv[++i]
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		} else if (arg === '--replay-dir' && argv[i + 1]) {
			opts.replayDir = path.resolve(argv[++i]);
		} else if (arg === '--out' && argv[i + 1]) {
			opts.outPath = path.resolve(argv[++i]);
		} else if (arg === '--remote-host' && argv[i + 1]) {
			opts.remoteHost = argv[++i];
		} else if (arg === '--remote-repo' && argv[i + 1]) {
			opts.remoteRepo = argv[++i];
		} else if (arg === '--rounds' && argv[i + 1]) {
			opts.rounds = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
		} else if ((arg === '--workers' || arg === '--local-workers') && argv[i + 1]) {
			opts.localWorkers = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
		} else if (arg === '--remote-workers' && argv[i + 1]) {
			opts.remoteWorkers = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
		} else if (arg === '--validate-only') {
			opts.validateOnly = true;
		} else if (arg === '--local-only') {
			opts.localOnly = true;
		} else if (arg === '--json') {
			opts.jsonStdout = true;
		} else if (arg === '--help' || arg === '-h') {
			console.log(
				[
					'Usage: node tooling/run-parallel-replays-bench.mjs [options]',
					'  --editions <list>       Comma-separated Windows editions (default: all 11)',
					`  --replay-dir <dir>      Replay cache root (default: ${DEFAULT_REPLAY_DIR})`,
					`  --out <path>            Verification report JSON (default: ${DEFAULT_OUT_PATH})`,
					`  --remote-host <alias>   SSH host alias (default: ${DEFAULT_REMOTE_HOST})`,
					`  --remote-repo <path>    Remote repo checkout path (default: ${DEFAULT_REMOTE_REPO})`,
					'  --rounds <n>            Benchmark rounds (default: 1)',
					'  --local-workers <n>     Max local parallel workers on devbox',
					'  --remote-workers <n>    Max remote parallel workers on host-bench (capped by <12G RAM)',
					'  --validate-only         Skip generation and validate existing replay files',
					'  --local-only            Skip host-bench execution and run locally on devbox',
					'  --json                  Print final verification JSON to stdout',
				].join('\n'),
			);
			process.exit(0);
		}
	}

	return opts;
}

function getLocalHostInfo() {
	return {
		hostname: os.hostname(),
		nproc: os.cpus().length,
		loadavg: os.loadavg().map((n) => Number(n.toFixed(2))),
		memTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
		memFreeMb: Math.round(os.freemem() / (1024 * 1024)),
	};
}

function parseNprocAndFreeOutput(stdout) {
	const lines = stdout
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	let nproc = null;
	let memTotalMb = null;
	let memUsedMb = null;
	let memFreeMb = null;
	let memAvailableMb = null;

	for (const line of lines) {
		if (nproc === null && /^\d+$/.test(line)) {
			nproc = Number.parseInt(line, 10);
			continue;
		}
		if (/^Mem:/i.test(line)) {
			const cols = line.split(/\s+/);
			memTotalMb = Number.parseInt(cols[1], 10) || null;
			memUsedMb = Number.parseInt(cols[2], 10) || null;
			memFreeMb = Number.parseInt(cols[3], 10) || null;
			memAvailableMb = Number.parseInt(cols[6] || cols[3], 10) || null;
		}
	}

	return { nproc, memTotalMb, memUsedMb, memFreeMb, memAvailableMb };
}

async function probeHostBench(remoteHost, remoteRepo, localOnly) {
	const result = {
		host: remoteHost,
		reachable: false,
		nproc: null,
		memTotalMb: null,
		memUsedMb: null,
		memFreeMb: null,
		memAvailableMb: null,
		hasNode: false,
		nodeVersion: null,
		hasRepo: false,
		hasGenerator: false,
		remoteRepoPath: remoteRepo,
		ramLimitMb: HOST_BENCH_MAX_RAM_MB,
		effectiveRamBudgetMb: 0,
		maxSafeWorkers: 0,
		perWorkerHeapMb: HOST_BENCH_PER_WORKER_RAM_MB,
		used: false,
		fallbackReason: null,
		probeError: null,
	};

	const sshBaseArgs = [
		'-o',
		'BatchMode=yes',
		'-o',
		'ConnectTimeout=5',
		'-o',
		'ForwardAgent=no',
		remoteHost,
	];

	try {
		const { stdout } = await execFileAsync('ssh', [...sshBaseArgs, 'nproc && free -m'], {
			timeout: 10000,
			maxBuffer: 1024 * 1024,
		});
		const parsed = parseNprocAndFreeOutput(stdout);
		result.reachable = parsed.nproc !== null;
		result.nproc = parsed.nproc;
		result.memTotalMb = parsed.memTotalMb;
		result.memUsedMb = parsed.memUsedMb;
		result.memFreeMb = parsed.memFreeMb;
		result.memAvailableMb = parsed.memAvailableMb;
	} catch (err) {
		result.probeError = String(err.stderr || err.message || err).trim();
		result.fallbackReason = `${remoteHost} unreachable via ssh`;
		return result;
	}

	if (!result.reachable) {
		result.fallbackReason = `${remoteHost} probe returned unparseable nproc/free output`;
		return result;
	}

	// Compute strict <12G RAM budget for host-bench.
	const availMb = result.memAvailableMb ?? result.memFreeMb ?? HOST_BENCH_MAX_RAM_MB;
	result.effectiveRamBudgetMb = Math.min(HOST_BENCH_MAX_RAM_MB, Math.floor(availMb * 0.6));
	result.maxSafeWorkers = Math.max(
		0,
		Math.min(
			result.nproc || 1,
			Math.floor(result.effectiveRamBudgetMb / HOST_BENCH_PER_WORKER_RAM_MB),
		),
	);

	// Check node and repo checkout on host-bench without sudo or agent forwarding.
	const safeRepoExpr = remoteRepo.startsWith('~/')
		? `"$HOME/${remoteRepo.slice(2).replace(/"/g, '\\"')}"`
		: `"${remoteRepo.replace(/"/g, '\\"')}"`;
	const envCheckCmd = [
		`REPO=${safeRepoExpr}`,
		'echo "NODE=$(node -v 2>/dev/null || echo MISSING)"',
		'if [ -d "$REPO" ]; then echo "REPO=OK"; else echo "REPO=MISSING"; fi',
		`if [ -f "$REPO/${GENERATOR_REL_PATH}" ]; then echo "GEN=OK"; else echo "GEN=MISSING"; fi`,
	].join('; ');

	try {
		const { stdout } = await execFileAsync('ssh', [...sshBaseArgs, envCheckCmd], {
			timeout: 10000,
			maxBuffer: 1024 * 1024,
		});
		const lines = stdout.split(/\r?\n/);
		for (const line of lines) {
			if (line.startsWith('NODE=')) {
				const v = line.slice(5).trim();
				if (v && v !== 'MISSING') {
					result.hasNode = true;
					result.nodeVersion = v;
				}
			} else if (line.trim() === 'REPO=OK') {
				result.hasRepo = true;
			} else if (line.trim() === 'GEN=OK') {
				result.hasGenerator = true;
			}
		}
	} catch (err) {
		result.probeError = String(err.stderr || err.message || err).trim();
		result.fallbackReason = `${remoteHost} repo check failed`;
		return result;
	}

	if (localOnly) {
		result.fallbackReason = '--local-only requested by caller';
		return result;
	}
	if (!result.hasNode) {
		result.fallbackReason = `${remoteHost} lacks node`;
		return result;
	}
	if (!result.hasRepo) {
		result.fallbackReason = `${remoteHost} lacks repo checkout at ${remoteRepo}`;
		return result;
	}
	if (!result.hasGenerator) {
		result.fallbackReason = `${remoteHost} lacks ${GENERATOR_REL_PATH}`;
		return result;
	}
	if (result.maxSafeWorkers < 1) {
		result.fallbackReason = `${remoteHost} available RAM below safe worker threshold`;
		return result;
	}

	result.used = true;
	return result;
}

function shardEditions(editions, useRemote, localWorkers, remoteWorkers) {
	if (!useRemote || remoteWorkers < 1 || editions.length <= 1) {
		return {
			mode: 'local-devbox-fallback',
			devboxEditions: [...editions],
			hostBenchEditions: [],
			localWorkers: Math.min(localWorkers, Math.max(1, editions.length)),
			remoteWorkers: 0,
		};
	}

	// Interleave shards across devbox and host-bench proportional to worker capacity.
	const devboxEditions = [];
	const hostBenchEditions = [];
	const totalCap = localWorkers + remoteWorkers;
	const targetRemoteCount = Math.max(
		1,
		Math.min(editions.length - 1, Math.round((editions.length * remoteWorkers) / totalCap)),
	);

	for (let i = 0; i < editions.length; i++) {
		if (hostBenchEditions.length < targetRemoteCount && i % 2 === 1) {
			hostBenchEditions.push(editions[i]);
		} else {
			devboxEditions.push(editions[i]);
		}
	}
	while (hostBenchEditions.length < targetRemoteCount && devboxEditions.length > 1) {
		hostBenchEditions.push(devboxEditions.pop());
	}

	return {
		mode: 'hybrid-devbox-host-bench',
		devboxEditions,
		hostBenchEditions,
		localWorkers: Math.min(localWorkers, Math.max(1, devboxEditions.length)),
		remoteWorkers: Math.min(remoteWorkers, Math.max(1, hostBenchEditions.length)),
	};
}

async function runPool(items, concurrency, fn) {
	const results = [];
	let idx = 0;
	const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, items.length));
	const workers = Array.from({ length: workerCount }, async () => {
		while (idx < items.length) {
			const current = idx++;
			results[current] = await fn(items[current], current);
		}
	});
	await Promise.all(workers);
	return results;
}

async function runLocalEditionGenerator(edition, replayDir) {
	const t0 = performance.now();
	const genPath = path.join(REPO_ROOT, GENERATOR_REL_PATH);
	const args = [genPath, '--edition', edition];
	const env = { ...process.env, VIBEOS_REPLAY_DIR: replayDir };

	try {
		const { stdout, stderr } = await execFileAsync(process.execPath, args, {
			cwd: REPO_ROOT,
			env,
			timeout: 120000,
			maxBuffer: 16 * 1024 * 1024,
		});
		return {
			edition,
			host: 'devbox',
			ok: true,
			durationMs: Number((performance.now() - t0).toFixed(2)),
			stdout: stdout.trim(),
			stderr: stderr.trim(),
			error: null,
		};
	} catch (err) {
		return {
			edition,
			host: 'devbox',
			ok: false,
			durationMs: Number((performance.now() - t0).toFixed(2)),
			stdout: String(err.stdout || '').trim(),
			stderr: String(err.stderr || '').trim(),
			error: String(err.message || err),
		};
	}
}

async function pullRemoteEditionReplays(remoteHost, edition, localReplayDir) {
	await fs.mkdir(localReplayDir, { recursive: true });
	const sshArgs = [
		'-o',
		'BatchMode=yes',
		'-o',
		'ConnectTimeout=5',
		'-o',
		'ForwardAgent=no',
		remoteHost,
		`tar -C /home/dev/.cache/vibeos-replays -cf - ${edition}`,
	];

	return new Promise((resolve, reject) => {
		const sshProc = spawn('ssh', sshArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
		const tarProc = spawn('tar', ['-C', localReplayDir, '-xf', '-'], {
			stdio: ['pipe', 'ignore', 'pipe'],
		});

		let sshErr = '';
		let tarErr = '';
		sshProc.stderr.on('data', (chunk) => {
			sshErr += chunk.toString();
		});
		tarProc.stderr.on('data', (chunk) => {
			tarErr += chunk.toString();
		});

		sshProc.stdout.pipe(tarProc.stdin);

		let sshCode = null;
		let tarCode = null;
		const finishCheck = () => {
			if (sshCode === null || tarCode === null) return;
			if (sshCode === 0 && tarCode === 0) {
				resolve();
			} else {
				reject(
					new Error(
						`sync failed for ${edition} (ssh=${sshCode}, tar=${tarCode}): ${sshErr || tarErr}`.trim(),
					),
				);
			}
		};

		sshProc.on('close', (code) => {
			sshCode = code ?? 1;
			finishCheck();
		});
		tarProc.on('close', (code) => {
			tarCode = code ?? 1;
			finishCheck();
		});
		sshProc.on('error', reject);
		tarProc.on('error', reject);
	});
}

async function runRemoteEditionGenerator(edition, remoteHost, remoteRepo, perWorkerHeapMb, localReplayDir) {
	const t0 = performance.now();
	const safeRepoExpr = remoteRepo.startsWith('~/')
		? `"$HOME/${remoteRepo.slice(2).replace(/"/g, '\\"')}"`
		: `"${remoteRepo.replace(/"/g, '\\"')}"`;
	const remoteCmd = `cd ${safeRepoExpr} && NODE_OPTIONS="--max-old-space-size=${perWorkerHeapMb}" node ${GENERATOR_REL_PATH} --edition ${edition}`;

	const sshArgs = [
		'-o',
		'BatchMode=yes',
		'-o',
		'ConnectTimeout=5',
		'-o',
		'ForwardAgent=no',
		remoteHost,
		remoteCmd,
	];

	try {
		const { stdout, stderr } = await execFileAsync('ssh', sshArgs, {
			timeout: 120000,
			maxBuffer: 16 * 1024 * 1024,
		});
		await pullRemoteEditionReplays(remoteHost, edition, localReplayDir);
		return {
			edition,
			host: remoteHost,
			ok: true,
			durationMs: Number((performance.now() - t0).toFixed(2)),
			stdout: stdout.trim(),
			stderr: stderr.trim(),
			error: null,
		};
	} catch (err) {
		return {
			edition,
			host: remoteHost,
			ok: false,
			durationMs: Number((performance.now() - t0).toFixed(2)),
			stdout: String(err.stdout || '').trim(),
			stderr: String(err.stderr || '').trim(),
			error: String(err.stderr || err.message || err),
		};
	}
}

function parseHwndValue(val) {
	if (typeof val === 'number') {
		if (!Number.isFinite(val) || val < 0 || !Number.isInteger(val)) return null;
		return val;
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (/^0x[0-9a-f]+$/i.test(trimmed)) {
			const parsed = Number.parseInt(trimmed, 16);
			return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
		}
		if (/^\d+$/.test(trimmed)) {
			const parsed = Number.parseInt(trimmed, 10);
			return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
		}
	}
	return null;
}

function extractApiName(obj) {
	if (typeof obj === 'string') {
		const m = obj.match(WIN32_API_RE);
		return m ? m[0] : null;
	}
	if (!obj || typeof obj !== 'object') return null;
	const candidateKeys = ['api', 'win32Api', 'fn', 'func', 'function', 'call', 'symbol', 'method', 'name'];
	for (const k of candidateKeys) {
		if (typeof obj[k] === 'string' && WIN32_API_RE.test(obj[k])) {
			return obj[k].match(WIN32_API_RE)[0];
		}
	}
	return null;
}

function extractTimestamp(obj) {
	if (!obj || typeof obj !== 'object') return null;
	const keys = ['tMs', 't', 'ts', 'time', 'timeMs', 'timestamp', 'timestampMs', 'atMs', 'offsetMs', 'ms'];
	for (const k of keys) {
		if (typeof obj[k] === 'number' && Number.isFinite(obj[k])) return obj[k];
	}
	return null;
}

function extractHwndFromObject(obj) {
	if (!obj || typeof obj !== 'object') return null;
	const keys = ['hwnd', 'hWnd', 'windowHandle', 'retHwnd', 'returnHwnd', 'allocatedHwnd', 'handle'];
	for (const k of keys) {
		if (obj[k] !== undefined && obj[k] !== null) {
			const parsed = parseHwndValue(obj[k]);
			if (parsed !== null) return parsed;
		}
	}
	if (obj.ret !== undefined) {
		const parsed = parseHwndValue(obj.ret);
		if (parsed !== null) return parsed;
	}
	if (obj.result !== undefined) {
		const parsed = parseHwndValue(obj.result);
		if (parsed !== null) return parsed;
	}
	return null;
}

function inspectJsonReplayStructure(data, priorAllocatedHwnds = new Set()) {
	const apiCalls = [];
	const allHwnds = [];
	const allocatedHwnds = [];
	const seenAllocated = new Set(priorAllocatedHwnds);
	const invalidHwnds = [];
	const hwndOrderErrors = [];
	const timeOrderErrors = [];
	const seqOrderErrors = [];

	// Validate canonical windows table when present: strictly increasing HWND allocation order and valid parent references.
	const hasWindowsTable = Array.isArray(data?.windows) && data.windows.length > 0;
	if (hasWindowsTable) {
		let prevHwnd = 0;
		let prevOrder = 0;
		for (let i = 0; i < data.windows.length; i++) {
			const w = data.windows[i];
			const h = parseHwndValue(w?.hwnd);
			if (h === null || h <= 0) {
				invalidHwnds.push(`windows[${i}].hwnd=${String(w?.hwnd)}`);
				continue;
			}
			if (h <= prevHwnd) {
				hwndOrderErrors.push(
					`windows[${i}] HWND not strictly increasing: 0x${h.toString(16)} <= 0x${prevHwnd.toString(16)}`,
				);
			}
			if (typeof w.order === 'number') {
				if (w.order <= prevOrder) {
					hwndOrderErrors.push(`windows[${i}] order not strictly increasing: ${w.order} <= ${prevOrder}`);
				}
				prevOrder = w.order;
			}
			if (w.parentHwnd !== undefined && w.parentHwnd !== null) {
				const ph = parseHwndValue(w.parentHwnd);
				if (ph === null) {
					invalidHwnds.push(`windows[${i}].parentHwnd=${String(w.parentHwnd)}`);
				} else if (ph !== 0 && (!seenAllocated.has(ph) || ph >= h)) {
					hwndOrderErrors.push(
						`windows[${i}] parentHwnd 0x${ph.toString(16)} referenced before allocation`,
					);
				}
			}
			prevHwnd = h;
			seenAllocated.add(h);
			allocatedHwnds.push(h);
			allHwnds.push(h);
		}
	}

	// Validate canonical apiCalls array when present: non-empty, monotonic seq and tMs, valid HWND references.
	if (Array.isArray(data?.apiCalls)) {
		let prevSeq = 0;
		let prevTime = -Infinity;
		for (let i = 0; i < data.apiCalls.length; i++) {
			const call = data.apiCalls[i];
			const api = extractApiName(call) || (typeof call?.api === 'string' ? call.api : null);
			const hwnd = extractHwndFromObject(call);
			const ts = extractTimestamp(call);
			if (typeof call?.seq === 'number') {
				if (call.seq <= prevSeq) {
					seqOrderErrors.push(`apiCalls[${i}].seq not strictly increasing: ${call.seq} <= ${prevSeq}`);
				}
				prevSeq = call.seq;
			}
			if (ts !== null) {
				if (ts < prevTime) {
					timeOrderErrors.push(`apiCalls[${i}] non-monotonic timestamp: ${ts} < ${prevTime}`);
				}
				prevTime = ts;
			}
			if (call?.hwnd !== undefined && call?.hwnd !== null && call?.hwnd !== '') {
				const h = parseHwndValue(call.hwnd);
				if (h === null) {
					invalidHwnds.push(`apiCalls[${i}].hwnd=${String(call.hwnd)}`);
				} else if (h > 0) {
					allHwnds.push(h);
					if (hasWindowsTable && !seenAllocated.has(h)) {
						hwndOrderErrors.push(`apiCalls[${i}] references unknown HWND 0x${h.toString(16)}`);
					}
				}
			}
			if (api) {
				apiCalls.push({ api, hwnd, ts });
			}
		}
	}

	// Fallback generic walk when a replay does not use top-level windows/apiCalls arrays.
	if (apiCalls.length === 0) {
		const liveHwnds = new Set();
		function walk(node, keyName) {
			if (node === null || node === undefined) return;
			if (Array.isArray(node)) {
				let prevTime = -Infinity;
				for (let i = 0; i < node.length; i++) {
					const item = node[i];
					if (item && typeof item === 'object' && !Array.isArray(item)) {
						const ts = extractTimestamp(item);
						if (ts !== null) {
							if (ts < prevTime) {
								timeOrderErrors.push(
									`non-monotonic timestamp in ${keyName || 'array'}[${i}]: ${ts} < ${prevTime}`,
								);
							}
							prevTime = ts;
						}
					}
					walk(item, keyName);
				}
				return;
			}
			if (typeof node !== 'object') return;
			const api = extractApiName(node);
			const hwnd = extractHwndFromObject(node);
			const ts = extractTimestamp(node);
			if (hwnd !== null && hwnd > 0) allHwnds.push(hwnd);
			if (api) {
				apiCalls.push({ api, hwnd, ts });
				if (!hasWindowsTable && CREATE_WINDOW_API_RE.test(api) && hwnd !== null && hwnd > 0) {
					if (liveHwnds.has(hwnd)) {
						hwndOrderErrors.push(`duplicate live HWND allocation 0x${hwnd.toString(16)} on ${api}`);
					}
					if (allocatedHwnds.length > 0 && !seenAllocated.has(hwnd)) {
						const lastAlloc = allocatedHwnds[allocatedHwnds.length - 1];
						if (hwnd < lastAlloc) {
							hwndOrderErrors.push(
								`HWND allocation decreased: 0x${hwnd.toString(16)} < 0x${lastAlloc.toString(16)} on ${api}`,
							);
						}
					}
					liveHwnds.add(hwnd);
					if (!seenAllocated.has(hwnd)) {
						seenAllocated.add(hwnd);
						allocatedHwnds.push(hwnd);
					}
				} else if (DESTROY_WINDOW_API_RE.test(api) && hwnd !== null) {
					liveHwnds.delete(hwnd);
				}
			}
			for (const [k, v] of Object.entries(node)) {
				if (v && typeof v === 'object') walk(v, k);
			}
		}
		walk(data, 'root');
	}

	// Verify summary counts match actual arrays when summary is present.
	if (data?.summary && typeof data.summary === 'object') {
		if (
			typeof data.summary.apiCallCount === 'number' &&
			Array.isArray(data.apiCalls) &&
			data.summary.apiCallCount !== data.apiCalls.length
		) {
			seqOrderErrors.push(
				`summary.apiCallCount (${data.summary.apiCallCount}) != apiCalls.length (${data.apiCalls.length})`,
			);
		}
		if (
			typeof data.summary.windowCount === 'number' &&
			Array.isArray(data.windows) &&
			data.summary.windowCount !== data.windows.length
		) {
			hwndOrderErrors.push(
				`summary.windowCount (${data.summary.windowCount}) != windows.length (${data.windows.length})`,
			);
		}
	}

	return {
		apiCallCount: apiCalls.length,
		uniqueApis: Array.from(new Set(apiCalls.map((c) => c.api))),
		hwndCount: new Set(allHwnds).size,
		allocatedHwndCount: allocatedHwnds.length,
		allocatedHwnds,
		invalidHwnds,
		hwndOrderValid: invalidHwnds.length === 0 && hwndOrderErrors.length === 0 && allHwnds.length > 0,
		hwndOrderErrors,
		timeOrderValid: timeOrderErrors.length === 0 && seqOrderErrors.length === 0,
		timeOrderErrors: [...timeOrderErrors, ...seqOrderErrors],
	};
}

function validateXmlWellFormed(xmlText) {
	const errors = [];
	if (!xmlText || !xmlText.trim()) {
		return { wellFormed: false, rootTag: null, tagCount: 0, errors: ['empty XML file'] };
	}

	// Strip XML declaration, comments, CDATA, and DOCTYPE before tag stack verification.
	let cleaned = xmlText.replace(/^\uFEFF/, '');
	cleaned = cleaned.replace(/<\?xml[\s\S]*?\?>/gi, '');
	cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');
	cleaned = cleaned.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
	cleaned = cleaned.replace(/<!DOCTYPE[\s\S]*?>/gi, '');

	const tagRe = /<\s*(\/)?\s*([A-Za-z_][\w:.-]*)([^>]*?)(\/)?\s*>/g;
	const stack = [];
	let rootCount = 0;
	let rootTag = null;
	let tagCount = 0;
	let match;

	while ((match = tagRe.exec(cleaned)) !== null) {
		const isClosing = Boolean(match[1]);
		const tagName = match[2];
		const isSelfClosing = Boolean(match[4]);
		tagCount++;

		if (isClosing) {
			if (stack.length === 0) {
				errors.push(`unexpected closing tag </${tagName}>`);
				break;
			}
			const top = stack.pop();
			if (top !== tagName) {
				errors.push(`mismatched closing tag </${tagName}>, expected </${top}>`);
				break;
			}
		} else {
			if (stack.length === 0) {
				rootCount++;
				if (!rootTag) rootTag = tagName;
			}
			if (!isSelfClosing) {
				stack.push(tagName);
			}
		}
	}

	if (stack.length > 0) {
		errors.push(`unclosed XML tag(s): ${stack.slice(-3).join(', ')}`);
	}
	if (rootCount !== 1) {
		errors.push(`expected exactly 1 XML root element, found ${rootCount}`);
	}
	if (tagCount === 0) {
		errors.push('no XML elements found');
	}

	return {
		wellFormed: errors.length === 0,
		rootTag,
		tagCount,
		errors,
	};
}

function inspectXmlReplayStructure(xmlText, priorAllocatedHwnds = new Set()) {
	const wf = validateXmlWellFormed(xmlText);
	const apiMatches = xmlText.match(new RegExp(WIN32_API_RE.source, 'g')) || [];
	const hwndMatches = [];
	const hwndAttrRe = /\b(?:hwnd|hWnd|handle|windowHandle)\s*=\s*["'](0x[0-9a-f]+|\d+)["']/gi;
	const hwndTagRe = /<(?:hwnd|hWnd|handle)\b[^>]*>\s*(0x[0-9a-f]+|\d+)\s*<\/(?:hwnd|hWnd|handle)>/gi;

	let m;
	while ((m = hwndAttrRe.exec(xmlText)) !== null) {
		const parsed = parseHwndValue(m[1]);
		if (parsed !== null && parsed > 0) hwndMatches.push(parsed);
	}
	while ((m = hwndTagRe.exec(xmlText)) !== null) {
		const parsed = parseHwndValue(m[1]);
		if (parsed !== null && parsed > 0) hwndMatches.push(parsed);
	}

	// Validate canonical <window hwnd="..." order="..." parentHwnd="..." /> allocation table when present.
	const allocErrors = [];
	const windowTagRe = /<window\b([^>]*)\/?>/gi;
	const allocatedSet = new Set(priorAllocatedHwnds);
	const newlyAllocated = [];
	let prevWinHwnd = 0;
	let prevWinOrder = 0;
	let windowTagCount = 0;
	while ((m = windowTagRe.exec(xmlText)) !== null) {
		windowTagCount++;
		const attrs = m[1];
		const hm = attrs.match(/\bhwnd\s*=\s*["'](0x[0-9a-f]+|\d+)["']/i);
		const om = attrs.match(/\border\s*=\s*["'](\d+)["']/i);
		const pm = attrs.match(/\bparentHwnd\s*=\s*["'](0x[0-9a-f]+|\d+)["']/i);
		if (!hm) {
			allocErrors.push(`<window> #${windowTagCount} missing hwnd attribute`);
			continue;
		}
		const h = parseHwndValue(hm[1]);
		if (h === null || h <= 0) {
			allocErrors.push(`<window> #${windowTagCount} invalid hwnd=${hm[1]}`);
			continue;
		}
		if (h <= prevWinHwnd) {
			allocErrors.push(
				`XML <window> HWND not strictly increasing: 0x${h.toString(16)} <= 0x${prevWinHwnd.toString(16)}`,
			);
		}
		if (om) {
			const ord = Number.parseInt(om[1], 10);
			if (ord <= prevWinOrder) {
				allocErrors.push(`XML <window> order not strictly increasing: ${ord} <= ${prevWinOrder}`);
			}
			prevWinOrder = ord;
		}
		if (pm) {
			const ph = parseHwndValue(pm[1]);
			if (ph !== null && ph !== 0 && (!allocatedSet.has(ph) || ph >= h)) {
				allocErrors.push(
					`XML <window> parentHwnd 0x${ph.toString(16)} referenced before allocation`,
				);
			}
		}
		prevWinHwnd = h;
		allocatedSet.add(h);
		newlyAllocated.push(h);
	}

	// Verify <apiCall> seq and tMs ordering, and that non-zero HWNDs belong to the <window> table.
	const apiTagRe = /<apiCall\b([^>]*)>/gi;
	let prevSeq = 0;
	let prevTime = -Infinity;
	let apiTagCount = 0;
	while ((m = apiTagRe.exec(xmlText)) !== null) {
		apiTagCount++;
		const attrs = m[1];
		const sm = attrs.match(/\bseq\s*=\s*["'](\d+)["']/i);
		const tm = attrs.match(/\btMs\s*=\s*["'](-?\d+(?:\.\d+)?)["']/i);
		const hm = attrs.match(/\bhwnd\s*=\s*["'](0x[0-9a-f]+|\d+)["']/i);
		if (sm) {
			const seq = Number.parseInt(sm[1], 10);
			if (seq <= prevSeq) {
				allocErrors.push(`XML <apiCall> seq not strictly increasing: ${seq} <= ${prevSeq}`);
			}
			prevSeq = seq;
		}
		if (tm) {
			const t = Number.parseFloat(tm[1]);
			if (t < prevTime) {
				allocErrors.push(`XML <apiCall> non-monotonic tMs: ${t} < ${prevTime}`);
			}
			prevTime = t;
		}
		if (windowTagCount > 0 && hm) {
			const h = parseHwndValue(hm[1]);
			if (h !== null && h > 0 && !allocatedSet.has(h)) {
				allocErrors.push(`XML <apiCall> references unknown HWND 0x${h.toString(16)}`);
			}
		}
	}

	// Fallback if no <window> table exists: check CreateWindowEx* elements in XML.
	if (windowTagCount === 0) {
		const createLineRe = /<[^>]*CreateWindow(?:Ex)?[AW]?[^>]*>/gi;
		let lastAlloc = 0;
		const seenAlloc = new Set();
		while ((m = createLineRe.exec(xmlText)) !== null) {
			const hm = m[0].match(/\b(?:hwnd|hWnd|handle|ret|result)\s*=\s*["'](0x[0-9a-f]+|\d+)["']/i);
			if (hm) {
				const parsed = parseHwndValue(hm[1]);
				if (parsed !== null && parsed > 0 && !seenAlloc.has(parsed)) {
					if (lastAlloc > 0 && parsed < lastAlloc) {
						allocErrors.push(
							`XML HWND allocation decreased: 0x${parsed.toString(16)} < 0x${lastAlloc.toString(16)}`,
						);
					}
					seenAlloc.add(parsed);
					lastAlloc = parsed;
				}
			}
		}
	}

	return {
		xmlWellFormed: wf.wellFormed,
		rootTag: wf.rootTag,
		tagCount: wf.tagCount,
		apiCallCount: Math.max(apiTagCount, apiMatches.length),
		hwndCount: new Set(hwndMatches).size,
		allocatedHwnds: newlyAllocated,
		hwndOrderValid: hwndMatches.length > 0 && allocErrors.length === 0,
		errors: [...wf.errors, ...allocErrors],
	};
}

function checkScenarioCoverage(bootText, interactiveText) {
	const coverage = {};
	const missing = [];

	for (const scenario of REQUIRED_SCENARIOS) {
		const haystack = scenario.scope === 'boot' ? `${bootText}\n${interactiveText}` : interactiveText;
		let matched = scenario.patterns.every((re) => re.test(haystack));
		if (matched && scenario.subviewPatterns) {
			const subviewHits = scenario.subviewPatterns.filter((re) => re.test(haystack)).length;
			matched = subviewHits >= 2;
		}
		coverage[scenario.id] = matched;
		if (!matched) missing.push(scenario.id);
	}

	return { coverage, missing };
}

async function validateEdition(edition, replayDir) {
	const editionDir = path.join(replayDir, edition);
	const filesReport = {};
	const editionErrors = [];
	let totalBytes = 0;
	let filesPassed = 0;
	let filesFailed = 0;

	let bootJsonRaw = '';
	let interactiveJsonRaw = '';
	let bootXmlRaw = '';
	let interactiveXmlRaw = '';
	const bootJsonHwnds = new Set();
	const bootXmlHwnds = new Set();

	for (const spec of EXPECTED_FILES_PER_EDITION) {
		const filePath = path.join(editionDir, spec.name);
		const fileEntry = {
			path: filePath,
			exists: false,
			bytes: 0,
			valid: false,
			apiCallCount: 0,
			hwndCount: 0,
			hwndOrderValid: false,
			timeOrderValid: true,
			xmlWellFormed: spec.format === 'xml' ? false : null,
			errors: [],
		};

		try {
			const stat = await fs.stat(filePath);
			fileEntry.exists = true;
			fileEntry.bytes = stat.size;
			totalBytes += stat.size;
			if (stat.size === 0) {
				fileEntry.errors.push('file is empty');
			} else {
				const raw = await fs.readFile(filePath, 'utf8');
				if (spec.format === 'json') {
					if (spec.kind === 'boot') bootJsonRaw = raw;
					else interactiveJsonRaw = raw;

					let parsed;
					try {
						parsed = JSON.parse(raw);
					} catch (err) {
						fileEntry.errors.push(`invalid JSON: ${err.message}`);
					}

					if (parsed && typeof parsed === 'object') {
						const parsedEditionId =
							typeof parsed.edition === 'string'
								? parsed.edition
								: typeof parsed.edition?.id === 'string'
									? parsed.edition.id
									: null;
						if (parsedEditionId && parsedEditionId.toLowerCase() !== edition.toLowerCase()) {
							fileEntry.errors.push(`edition mismatch: expected ${edition}, got ${parsedEditionId}`);
						}
						const stats = inspectJsonReplayStructure(
							parsed,
							spec.kind === 'interactive' ? bootJsonHwnds : new Set(),
						);
						if (spec.kind === 'boot') {
							for (const h of stats.allocatedHwnds) bootJsonHwnds.add(h);
						}
						fileEntry.apiCallCount = stats.apiCallCount;
						fileEntry.hwndCount = stats.hwndCount;
						fileEntry.hwndOrderValid = stats.hwndOrderValid;
						fileEntry.timeOrderValid = stats.timeOrderValid;

						if (stats.apiCallCount === 0) {
							fileEntry.errors.push('empty Win32 API call order');
						}
						if (!stats.hwndOrderValid) {
							if (stats.hwndCount === 0) {
								fileEntry.errors.push('no valid HWNDs found');
							}
							for (const e of stats.invalidHwnds) fileEntry.errors.push(`invalid HWND: ${e}`);
							for (const e of stats.hwndOrderErrors) fileEntry.errors.push(e);
						}
						if (!stats.timeOrderValid) {
							for (const e of stats.timeOrderErrors.slice(0, 5)) fileEntry.errors.push(e);
						}
					} else if (fileEntry.errors.length === 0) {
						fileEntry.errors.push('JSON root must be an object');
					}
				} else {
					if (spec.kind === 'boot') bootXmlRaw = raw;
					else interactiveXmlRaw = raw;

					const xmlStats = inspectXmlReplayStructure(
						raw,
						spec.kind === 'interactive' ? bootXmlHwnds : new Set(),
					);
					if (spec.kind === 'boot') {
						for (const h of xmlStats.allocatedHwnds) bootXmlHwnds.add(h);
					}
					fileEntry.xmlWellFormed = xmlStats.xmlWellFormed;
					fileEntry.apiCallCount = xmlStats.apiCallCount;
					fileEntry.hwndCount = xmlStats.hwndCount;
					fileEntry.hwndOrderValid = xmlStats.hwndOrderValid;

					for (const e of xmlStats.errors) fileEntry.errors.push(e);
					if (xmlStats.apiCallCount === 0) {
						fileEntry.errors.push('empty Win32 API call order in XML');
					}
					if (!xmlStats.hwndOrderValid) {
						if (xmlStats.hwndCount === 0) {
							fileEntry.errors.push('no valid HWNDs found in XML');
						}
					}
				}
			}
		} catch (err) {
			fileEntry.errors.push(`missing file: ${err.code || err.message}`);
		}

		fileEntry.valid = fileEntry.exists && fileEntry.errors.length === 0;
		if (fileEntry.valid) filesPassed++;
		else {
			filesFailed++;
			editionErrors.push(`${spec.name}: ${fileEntry.errors.join('; ')}`);
		}
		filesReport[spec.name] = fileEntry;
	}

	// Verify all 13 required scenarios across JSON and XML replays.
	const jsonScenarios = checkScenarioCoverage(bootJsonRaw, interactiveJsonRaw);
	const xmlScenarios = checkScenarioCoverage(bootXmlRaw, interactiveXmlRaw);
	const combinedCoverage = {};
	const missingScenarios = [];

	for (const scenario of REQUIRED_SCENARIOS) {
		const ok = Boolean(jsonScenarios.coverage[scenario.id] && xmlScenarios.coverage[scenario.id]);
		combinedCoverage[scenario.id] = {
			json: Boolean(jsonScenarios.coverage[scenario.id]),
			xml: Boolean(xmlScenarios.coverage[scenario.id]),
			passed: ok,
		};
		if (!ok) {
			missingScenarios.push(scenario.id);
			editionErrors.push(
				`missing scenario ${scenario.id} (json=${jsonScenarios.coverage[scenario.id]}, xml=${xmlScenarios.coverage[scenario.id]})`,
			);
		}
	}

	const passed = filesFailed === 0 && missingScenarios.length === 0;

	return {
		edition,
		passed,
		totalBytes,
		filesPassed,
		filesFailed,
		files: filesReport,
		scenarios: combinedCoverage,
		missingScenarios,
		errors: editionErrors,
	};
}

async function validateIndexFile(editions) {
	const indexPath = path.join(REPO_ROOT, INDEX_REL_PATH);
	const report = {
		path: indexPath,
		exists: false,
		validJson: false,
		editionsCovered: 0,
		missingEditions: [],
		error: null,
	};

	try {
		const raw = await fs.readFile(indexPath, 'utf8');
		report.exists = true;
		const parsed = JSON.parse(raw);
		report.validJson = Boolean(parsed && typeof parsed === 'object');
		const serialized = raw.toLowerCase();
		for (const ed of editions) {
			if (serialized.includes(ed.toLowerCase())) {
				report.editionsCovered++;
			} else {
				report.missingEditions.push(ed);
			}
		}
	} catch (err) {
		report.error = err.code === 'ENOENT' ? 'replays/index.json not found' : String(err.message || err);
	}

	return report;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const devboxBefore = getLocalHostInfo();

	// Step 1: Probe host-bench cleanly with BatchMode=yes, ConnectTimeout=5, ForwardAgent=no.
	const hostBench = await probeHostBench(opts.remoteHost, opts.remoteRepo, opts.localOnly);

	const effectiveRemoteWorkers = hostBench.used
		? Math.min(opts.remoteWorkers, hostBench.maxSafeWorkers)
		: 0;
	const sharding = shardEditions(
		opts.editions,
		hostBench.used,
		opts.localWorkers,
		effectiveRemoteWorkers,
	);

	// Step 2: Run parallel replay generation benchmark across available workers (unless --validate-only).
	const generatorPath = path.join(REPO_ROOT, GENERATOR_REL_PATH);
	let generatorExists = false;
	try {
		await fs.access(generatorPath);
		generatorExists = true;
	} catch {
		generatorExists = false;
	}

	const roundReports = [];
	const perEditionMs = {};
	const generationErrors = [];
	const benchStart = performance.now();

	if (!opts.validateOnly) {
		if (!generatorExists) {
			generationErrors.push(`generator not found at ${generatorPath}`);
		} else {
			for (let r = 1; r <= opts.rounds; r++) {
				const roundStart = performance.now();
				const tasks = [];

				if (sharding.devboxEditions.length > 0) {
					tasks.push(
						runPool(sharding.devboxEditions, sharding.localWorkers, (ed) =>
							runLocalEditionGenerator(ed, opts.replayDir),
						),
					);
				}
				if (sharding.hostBenchEditions.length > 0) {
					tasks.push(
						runPool(sharding.hostBenchEditions, sharding.remoteWorkers, (ed) =>
							runRemoteEditionGenerator(
								ed,
								opts.remoteHost,
								opts.remoteRepo,
								hostBench.perWorkerHeapMb,
								opts.replayDir,
							),
						),
					);
				}

				const settled = (await Promise.all(tasks)).flat();
				const roundWallMs = Number((performance.now() - roundStart).toFixed(2));
				for (const item of settled) {
					if (!perEditionMs[item.edition]) perEditionMs[item.edition] = [];
					perEditionMs[item.edition].push({
						round: r,
						host: item.host,
						durationMs: item.durationMs,
						ok: item.ok,
					});
					if (!item.ok) {
						generationErrors.push(`[round ${r} ${item.host} ${item.edition}] ${item.error}`);
					}
				}
				roundReports.push({
					round: r,
					wallMs: roundWallMs,
					editionsRun: settled.length,
					succeeded: settled.filter((s) => s.ok).length,
					failed: settled.filter((s) => !s.ok).length,
				});
			}
		}
	}

	const totalWallMs = Number((performance.now() - benchStart).toFixed(2));

	// Step 3: Validate every generated .replay.json and .replay.xml in parallel.
	const validationResults = await runPool(
		opts.editions,
		Math.min(opts.localWorkers, opts.editions.length),
		(ed) => validateEdition(ed, opts.replayDir),
	);

	const editionsReport = {};
	let replaysValidated = 0;
	let replaysPassed = 0;
	let replaysFailed = 0;
	let editionsPassed = 0;
	let totalBytes = 0;

	for (const res of validationResults) {
		editionsReport[res.edition] = res;
		replaysValidated += res.filesPassed + res.filesFailed;
		replaysPassed += res.filesPassed;
		replaysFailed += res.filesFailed;
		totalBytes += res.totalBytes;
		if (res.passed) editionsPassed++;
	}

	const indexCheck = await validateIndexFile(opts.editions);
	const devboxAfter = getLocalHostInfo();

	const allPassed =
		generationErrors.length === 0 &&
		editionsPassed === opts.editions.length &&
		replaysFailed === 0;

	const report = {
		timestamp: new Date().toISOString(),
		status: allPassed ? 'pass' : 'fail',
		validateOnly: opts.validateOnly,
		replayDir: opts.replayDir,
		editionsExpected: opts.editions.length,
		editionsValidated: validationResults.length,
		editionsPassed,
		replaysExpected: opts.editions.length * EXPECTED_FILES_PER_EDITION.length,
		replaysValidated,
		replaysPassed,
		replaysFailed,
		devbox: {
			hostname: devboxBefore.hostname,
			nproc: devboxBefore.nproc,
			loadavgBefore: devboxBefore.loadavg,
			loadavgAfter: devboxAfter.loadavg,
			memTotalMb: devboxBefore.memTotalMb,
			memFreeMb: devboxAfter.memFreeMb,
		},
		hostBench,
		sharding,
		benchmark: {
			rounds: opts.validateOnly ? 0 : opts.rounds,
			totalWallMs,
			editionsPerSec:
				totalWallMs > 0 && !opts.validateOnly
					? Number(((opts.editions.length * opts.rounds) / (totalWallMs / 1000)).toFixed(2))
					: 0,
			totalBytes,
			roundReports,
			perEditionMs,
		},
		indexCheck,
		generationErrors,
		editions: editionsReport,
	};

	await fs.mkdir(path.dirname(opts.outPath), { recursive: true });
	await fs.writeFile(opts.outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

	if (opts.jsonStdout) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		const modeLabel = hostBench.used
			? `hybrid (devbox + ${opts.remoteHost})`
			: `local devbox fallback (${hostBench.fallbackReason || 'remote unused'})`;
		console.log(
			`[replays-bench] status=${report.status} mode="${modeLabel}" editions=${editionsPassed}/${opts.editions.length} replays=${replaysPassed}/${report.replaysExpected} wallMs=${totalWallMs} bytes=${totalBytes}`,
		);
		console.log(`[replays-bench] report written to ${opts.outPath}`);
		if (!allPassed) {
			for (const err of generationErrors) {
				console.error(`[replays-bench] gen error: ${err}`);
			}
			for (const res of validationResults) {
				if (!res.passed) {
					console.error(`[replays-bench] ${res.edition} failed: ${res.errors.join(' | ')}`);
				}
			}
		}
	}

	process.exit(allPassed ? 0 : 1);
}

main().catch((err) => {
	console.error(`[replays-bench] fatal: ${err?.stack || err}`);
	process.exit(1);
});
