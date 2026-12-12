#!/usr/bin/env node
// Headless check and profile of the real explorer.exe desktop sessions (the
// Win32 HLE running the catalog explorer.exe, as openRealExplorerDesktop in
// src/dom/win32Runner.ts does) for every Windows era in the applications menu.
//
// Each profile boots in its own Node process, the same way the browser does it:
// provisionWindowsPrefix, an NtKernel on the prefix shadow fs with the prefix
// hives, explorer.exe from the OS catalog, X86HleKernel.loadBundle, then
// runFrame ticks like stepLoop. It reports:
//   - boot phases (prefix, ntkernel, exe, bundle) and time to first window and to idle
//   - the HLE functions with the most self time before idle (startup blockers)
//   - a steady state window after idle: wall ms per tick, guest instructions per
//     tick, share of ticks that end blocked in the message loop, window tree and
//     framebuffer callbacks per tick, and the HLE calls made while idle
//   - crashes, message boxes and [win32-fallback] lines
//   - shell layout checks: Shell_TrayWnd flush with the bottom edge, the task
//     switcher parented inside the tray
//
// Usage:
//   node tooling/smoke-hle-desktop.mjs [--profiles=winxp,win7] [--budget-ms=20000]
//     [--idle-ms=3000] [--hle-opts='{"enableJit":false}'] [--json=out.json] [--strict]
// --strict exits 1 when any profile crashes, logs a fallback line, misses its
// layout checks or never reaches an idle message loop.

import { fork } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const ALL_PROFILES = ['win95', 'winnt4', 'win98', 'winme', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'];
const profiles = argValue('profiles', ALL_PROFILES.join(',')).split(',').filter(Boolean);
const budgetMs = Number(argValue('budget-ms', '20000'));
const idleMs = Number(argValue('idle-ms', '3000'));
const hleOptions = JSON.parse(argValue('hle-opts', '{}'));
const strict = args.includes('--strict');

// --- child: one profile ---------------------------------------------------------

function createMemoryFs() {
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, typeof d === 'string' ? enc.encode(d) : new Uint8Array(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== p && d.startsWith(prefix)) {
					const s = d.slice(prefix.length).split('/')[0];
					if (s) names.add(s);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const s = f.slice(prefix.length).split('/')[0];
					if (s) names.add(s);
				}
			}
			return [...names];
		},
		async mkdir(p, opts) {
			if (opts?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async unlink(p) {
			files.delete(p);
		},
		async rename(a, b) {
			const v = files.get(a);
			if (v) {
				files.delete(a);
				ensureParents(b);
				files.set(b, v);
			}
		},
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtimeMs: 0 };
			throw enoent(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
	};
}

function installLocalFetch() {
	const realFetch = globalThis.fetch.bind(globalThis);
	globalThis.fetch = async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (url.startsWith('/')) {
			const local = join(repoRoot, 'public', decodeURIComponent(url.split('?')[0]));
			if (existsSync(local)) return new Response(readFileSync(local), { status: 200 });
			return new Response(null, { status: 404 });
		}
		return realFetch(input, init);
	};
}

// self time per DLL!function, split into the boot phase and the idle phase
class CallProfiler {
	constructor(hle, resolveApiSetDll) {
		this.hle = hle;
		this.resolveApiSetDll = resolveApiSetDll;
		this.names = new Map();
		this.stack = [];
		this.last = [];
		this.phase = new Map();
		this.boot = this.phase;
		this.hleMs = 0;
		const w = hle.win32;
		const origSync = w.tryDispatchSync.bind(w);
		const origDispatch = w.dispatch.bind(w);
		w.tryDispatchSync = (cpu, thunk) => {
			this.enter(thunk);
			let ok = false;
			try {
				ok = origSync(cpu, thunk);
				return ok;
			} finally {
				if (ok) this.leave();
				else this.stack.pop();
			}
		};
		w.dispatch = (cpu, thunk) => {
			this.enter(thunk);
			let pending;
			try {
				pending = origDispatch(cpu, thunk);
			} catch (err) {
				this.leave();
				throw err;
			}
			if (pending && typeof pending.then === 'function') {
				return pending.then(
					() => this.leave(),
					(err) => {
						this.leave();
						throw err;
					},
				);
			}
			this.leave();
			return pending;
		};
	}

	nameFor(thunk) {
		let name = this.names.get(thunk);
		if (name) return name;
		const imports = this.hle.win32.imports;
		const entry = imports.resolve(thunk) ?? ((thunk & 3) !== 0 ? imports.resolve((thunk & ~3) >>> 0) : undefined);
		name = entry
			? `${this.resolveApiSetDll(entry.dllName.replace(/^.*[/\\]/, '')).toLowerCase()}!${entry.funcName}`
			: `?!0x${(thunk >>> 0).toString(16)}`;
		this.names.set(thunk, name);
		return name;
	}

	enter(thunk) {
		const name = this.nameFor(thunk);
		this.stack.push({ name, t0: performance.now(), child: 0 });
		this.last.push(name);
		if (this.last.length > 40) this.last.shift();
	}

	leave() {
		const f = this.stack.pop();
		if (!f) return;
		const total = performance.now() - f.t0;
		const parent = this.stack[this.stack.length - 1];
		if (parent) parent.child += total;
		else this.hleMs += total;
		let s = this.phase.get(f.name);
		if (!s) this.phase.set(f.name, (s = { calls: 0, ms: 0 }));
		s.calls++;
		s.ms += Math.max(0, total - f.child);
	}

	startIdlePhase() {
		this.idle = new Map();
		this.phase = this.idle;
		this.hleMs = 0;
	}

	top(map, n) {
		return [...(map ?? new Map()).entries()]
			.map(([fn, s]) => [fn, s.calls, +s.ms.toFixed(1)])
			.sort((a, b) => b[2] - a[2] || b[1] - a[1])
			.slice(0, n);
	}
}

async function runProfile(profile) {
	const { registerHooks } = await import('node:module');
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
			return next(specifier, context);
		},
	});
	installLocalFetch();
	const fallbacks = new Map();
	const errors = [];
	console.warn = (...a) => {
		if (typeof a[0] === 'string' && a[0].startsWith('[win32-fallback]')) {
			const line = a.map(String).join(' ').slice(0, 200);
			fallbacks.set(line, (fallbacks.get(line) ?? 0) + 1);
		}
	};
	console.error = (...a) => {
		if (errors.length < 40) errors.push(a.map(String).join(' ').slice(0, 300));
	};
	console.log = () => {};
	console.info = () => {};
	console.debug = () => {};

	const out = { profile, phases: {} };
	const t0 = performance.now();
	const lap = (name, since) => {
		out.phases[name] = +(performance.now() - since).toFixed(1);
	};
	const { NtKernel } = await import(join(repoRoot, 'src/nt/ntoskrnl.ts'));
	const pm = await import(join(repoRoot, 'src/nt/prefixManager.ts'));
	const { X86HleKernel } = await import(join(repoRoot, 'src/nt/x86hle/runner.ts'));
	const { resolveApiSetDll } = await import(join(repoRoot, 'src/nt/x86hle/modernWin32Dlls.ts'));
	lap('modules', t0);

	const tBoot = performance.now();
	const fs = createMemoryFs();
	let t = performance.now();
	await pm.provisionWindowsPrefix(profile, fs).catch((e) => errors.push(`provision: ${e?.message ?? e}`));
	lap('prefix', t);
	t = performance.now();
	const prov = pm.getDefaultPrefixManager().getProvisioned(profile);
	const nk = new NtKernel(prov ? prov.shadowFs : fs, prov?.prefixPath);
	await nk.init();
	await pm.loadPrefixHivesIntoRegistry(profile, nk.registry, fs).catch(() => {});
	lap('ntkernel', t);
	t = performance.now();
	const bin = await pm.ensureCatalogBinary(profile, 'explorer.exe', fs, { preferArch: 'x86' }).catch(() => null);
	lap('exe', t);
	if (!bin) {
		out.status = 'no-explorer';
		return out;
	}
	const W = 1080;
	const H = 670;
	let treeUpdates = 0;
	let fbUpdates = 0;
	const msgBoxes = [];
	const shellExecs = [];
	const windowsDir = profile === 'winnt4' || profile === 'win2k' ? 'C:\\WINNT' : 'C:\\WINDOWS';
	const hle = new X86HleKernel({
		kernel: nk,
		commandLine: `${windowsDir}\\explorer.exe`,
		compatProfile: profile,
		screenWidth: W,
		screenHeight: H,
		...hleOptions,
		callbacks: {
			onWindowTreeUpdate: () => {
				treeUpdates++;
			},
			onFramebufferUpdate: () => {
				fbUpdates++;
			},
			onMessageBox: (ev) => {
				msgBoxes.push(String(ev?.text ?? '').slice(0, 160));
				return 1;
			},
			onShellExecute: (req) => {
				shellExecs.push(JSON.stringify(req).slice(0, 160));
				return true;
			},
		},
	});
	const prof = new CallProfiler(hle, resolveApiSetDll);
	t = performance.now();
	try {
		await hle.loadBundle({ exeName: 'explorer.exe', files: { 'explorer.exe': bin.bytes }, cwd: windowsDir });
	} catch (err) {
		lap('bundle', t);
		out.status = 'load-fail';
		out.error = String(err?.stack ?? err).slice(0, 600);
		return out;
	}
	lap('bundle', t);

	const visibleTop = () => hle.win32.getAllWindows().some((w) => w.visible && w.parentHwnd === 0);
	const tRun = performance.now();
	let firstWindow = null;
	let idleAt = null;
	let crash = null;
	let exited = null;
	// boot ticks run back to back, as stepLoop does while the guest has work
	while (performance.now() - tRun < budgetMs) {
		try {
			const r = await hle.runFrame(4_000_000, 12);
			if (firstWindow === null && visibleTop()) firstWindow = performance.now() - tBoot;
			if (firstWindow !== null && hle.win32.waitingForMessage) {
				idleAt = performance.now() - tBoot;
				break;
			}
			if (r.exited || r.halted) {
				exited = r.exitCode;
				break;
			}
		} catch (err) {
			crash = String(err?.stack ?? err).slice(0, 800);
			break;
		}
	}
	out.firstWindowMs = firstWindow && +firstWindow.toFixed(0);
	out.idleMs = idleAt && +idleAt.toFixed(0);
	out.bootInsns = hle.cpu?.instructionCount ?? 0;
	out.bootTop = prof.top(prof.boot, 25);
	out.bootTreeUpdates = treeUpdates;

	// steady state: one tick per 16 ms frame, the stepLoop cadence
	if (!crash && exited === null) {
		prof.startIdlePhase();
		const insns0 = hle.cpu?.instructionCount ?? 0;
		const tree0 = treeUpdates;
		const fb0 = fbUpdates;
		const tIdle = performance.now();
		let ticks = 0;
		let blocked = 0;
		let busyMs = 0;
		let worstMs = 0;
		while (performance.now() - tIdle < idleMs) {
			const tt = performance.now();
			try {
				const r = await hle.runFrame(4_000_000, 12);
				if (r.exited || r.halted) {
					exited = r.exitCode;
					break;
				}
			} catch (err) {
				crash = String(err?.stack ?? err).slice(0, 800);
				break;
			}
			const dt = performance.now() - tt;
			busyMs += dt;
			worstMs = Math.max(worstMs, dt);
			ticks++;
			if (hle.win32.waitingForMessage) blocked++;
			await new Promise((r) => setTimeout(r, Math.max(0, 16 - dt)));
		}
		out.steady = {
			ticks,
			msPerTick: ticks ? +(busyMs / ticks).toFixed(2) : null,
			worstTickMs: +worstMs.toFixed(1),
			insnsPerTick: ticks ? Math.round(((hle.cpu?.instructionCount ?? 0) - insns0) / ticks) : null,
			blockedShare: ticks ? +(blocked / ticks).toFixed(2) : null,
			treeUpdatesPerTick: ticks ? +((treeUpdates - tree0) / ticks).toFixed(2) : null,
			fbUpdatesPerTick: ticks ? +((fbUpdates - fb0) / ticks).toFixed(2) : null,
			hleMsPerTick: ticks ? +(prof.hleMs / ticks).toFixed(2) : null,
			top: prof.top(prof.idle, 15),
		};
	}

	const wins = hle.win32.getAllWindows();
	const byHwnd = new Map(wins.map((w) => [w.hwnd, w]));
	const tray = wins.find((w) => w.className === 'Shell_TrayWnd');
	const taskSw = wins.find((w) => w.className === 'MSTaskSwWClass');
	const checks = {};
	checks.tray = Boolean(tray && tray.visible);
	// classic shells (95/98/ME/2000) extend the taskbar 2 px past the left, right and bottom edges so its 3D border sits off-screen
	if (tray) checks.trayFlush = tray.y + tray.height >= H && tray.y + tray.height <= H + 4 && tray.x <= 0 && tray.x + tray.width >= W;
	if (taskSw) {
		let p = byHwnd.get(taskSw.parentHwnd);
		while (p && p !== tray) p = byHwnd.get(p.parentHwnd);
		checks.taskSwitcherInTray = p === tray;
	}
	out.checks = checks;
	out.windows = wins
		.filter((w) => w.visible)
		.slice(0, 40)
		.map((w) => `${w.hwnd.toString(16)} ${w.className} "${String(w.title ?? '').slice(0, 24)}" p=${w.parentHwnd.toString(16)} ${w.x},${w.y} ${w.width}x${w.height}`);
	try {
		const cj = hle.cpu?.jitStats;
		const wj = hle.jit?.getStats?.();
		out.exec = {
			aot: cj?.aotInsns ?? 0,
			jsJit: Math.max(0, (cj?.jitInsns ?? 0) - (cj?.aotInsns ?? 0)),
			wasmJit: wj?.jitInstructionsExecuted ?? 0,
			interp: cj?.interpInsns ?? 0,
		};
	} catch {
		out.exec = null;
	}
	out.crash = crash;
	if (crash || firstWindow === null) {
		out.lastCalls = prof.last.slice();
		out.eip = `0x${((hle.cpu?.eip ?? 0) >>> 0).toString(16)}`;
	}
	out.exited = exited;
	out.errors = errors;
	out.msgBoxes = msgBoxes;
	out.shellExecs = shellExecs;
	out.fallbacks = [...fallbacks.entries()].map(([line, n]) => `${n}x ${line}`);
	out.status = crash
		? 'crash'
		: exited !== null
			? 'exited'
			: idleAt === null
				? firstWindow === null
					? 'no-window'
					: 'never-idle'
				: 'idle';
	return out;
}

// --- parent ----------------------------------------------------------------------

function failures(r) {
	const f = [];
	if (r.status !== 'idle') f.push(r.status);
	if (r.fallbacks?.length) f.push(`${r.fallbacks.length} fallback lines`);
	if (r.msgBoxes?.length) f.push(`message box: ${r.msgBoxes[0]}`);
	for (const [k, v] of Object.entries(r.checks ?? {})) if (v === false) f.push(`check ${k}`);
	return f;
}

if (process.env.SMOKE_HLE_DESKTOP_CHILD) {
	const profile = process.env.SMOKE_HLE_DESKTOP_CHILD;
	let result;
	try {
		result = await runProfile(profile);
	} catch (err) {
		result = { profile, status: 'harness-error', error: String(err?.stack ?? err).slice(0, 800) };
	}
	process.send(result, () => process.exit(0));
} else {
	const results = [];
	const load = loadavg()[0].toFixed(1);
	for (const profile of profiles) {
		const r = await new Promise((done) => {
			const child = fork(import.meta.filename, args, {
				env: { ...process.env, SMOKE_HLE_DESKTOP_CHILD: profile },
				execArgv: ['--max-old-space-size=6144', '--experimental-transform-types'],
				stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
			});
			let got = null;
			const timer = setTimeout(() => child.kill('SIGKILL'), budgetMs + idleMs + 120_000);
			child.on('message', (m) => (got = m));
			child.on('exit', (code, sig) => {
				clearTimeout(timer);
				done(got ?? { profile, status: 'died', error: `exit ${code} ${sig ?? ''}` });
			});
		});
		results.push(r);
		const s = r.steady;
		console.log(
			`${profile.padEnd(7)} ${String(r.status).padEnd(11)} prefix ${r.phases?.prefix ?? '-'} ntk ${r.phases?.ntkernel ?? '-'} exe ${r.phases?.exe ?? '-'} bundle ${r.phases?.bundle ?? '-'} | window ${r.firstWindowMs ?? '-'} idle ${r.idleMs ?? '-'} ms` +
				(s ? ` | tick ${s.msPerTick} ms (worst ${s.worstTickMs}) ${s.insnsPerTick} insns blocked ${s.blockedShare} tree/tick ${s.treeUpdatesPerTick} fb/tick ${s.fbUpdatesPerTick}` : '') +
				` | fallbacks ${r.fallbacks?.length ?? 0}`,
		);
		const f = failures(r);
		if (f.length) console.log(`        FAIL: ${f.join('; ')}`);
	}
	console.log(`load average at start: ${load}`);
	const jsonPath = argValue('json', '');
	if (jsonPath) writeFileSync(jsonPath, JSON.stringify(results, null, 1));
	if (strict && results.some((r) => failures(r).length > 0)) process.exit(1);
}
