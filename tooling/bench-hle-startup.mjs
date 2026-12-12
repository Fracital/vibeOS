#!/usr/bin/env node
// Headless Win32 HLE startup profiler for the vibeOS app catalog.
//
// Boots every x86/x64 catalog target in Node (one fresh process per target, so a
// guest that spins inside a synchronous handler cannot stall the run), then records
// per target: time to first window, guest instructions to first window, self time in
// each DLL!function HLE handler, calls that landed in stub fallbacks (bulkApiCompat
// packs or the win32ApiCatalog arity table), JS to WASM transitions, AOT vs JIT vs
// interpreter instruction share, and crashes with their cause. The parent aggregates
// a ranked blocker table across the catalog.
//
// Targets: every x86/x64/pe32 version of the 104 portable .vapp.br apps in
// public/catalogs/apps-index.json.br (system .exe per era are versions of the
// windows-* and accessory apps there), plus the bundled Win32 games under
// public/win32-games/.
//
// Usage:
//   node tooling/bench-hle-startup.mjs [--apps=a,b] [--versions=all|best]
//     [--jobs=4] [--budget-ms=12000] [--out=results.json] [--compare=before.json]
//     [--cache=~/.cache/vibeos-hle-bench] [--top=40] [--src-root=<dir>]
//   node tooling/bench-hle-startup.mjs --snapshot-src=<dir>   (freeze src/ for --src-root)
//   node --cpu-prof tooling/bench-hle-startup.mjs --inline --apps=pinball@win2k
//
// Downloads (portable packages, OS catalog blobs, AOT modules) are cached on disk
// under --cache so repeated runs measure the HLE, not the network.

import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';

const repoRoot = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
// --src-root loads the HLE modules from a frozen copy of the tree (made with
// --snapshot-src), so other agents' half-finished edits in the shared checkout
// cannot break a run partway through
const srcRoot = resolve(argValue('src-root', repoRoot));
const cacheDir = resolve(argValue('cache', join(homedir(), '.cache/vibeos-hle-bench')).replace(/^~/, homedir()));
// --aot-dir serves the AOT catalog (index.json and <sha256>.wasm.br) from a local build of
// tooling/build-aot-wasm-corpus.mjs instead of the edge copy; --aot-dir=none disables AOT
const aotDirArg = argValue('aot-dir', '');
const AOT_EDGE_BASE = 'https://pages.eli.gift/vibedos/catalogs/aot/';

// --- shared: disk-cached fetch ------------------------------------------------

function installCachedFetch() {
	const realFetch = globalThis.fetch.bind(globalThis);
	mkdirSync(join(cacheDir, 'http'), { recursive: true });
	globalThis.fetch = async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (url.startsWith('/')) {
			const local = join(repoRoot, 'public', decodeURIComponent(url.split('?')[0]));
			if (existsSync(local)) return new Response(readFileSync(local), { status: 200 });
			return new Response(null, { status: 404 });
		}
		if (!/^https?:/.test(url)) return realFetch(input, init);
		if (aotDirArg && url.startsWith(AOT_EDGE_BASE)) {
			const local = join(resolve(aotDirArg.replace(/^~/, homedir())), url.slice(AOT_EDGE_BASE.length).split('?')[0]);
			if (aotDirArg !== 'none' && existsSync(local)) return new Response(readFileSync(local), { status: 200 });
			return new Response(null, { status: 404 });
		}
		const key = createHash('sha256').update(url).digest('hex');
		const bodyPath = join(cacheDir, 'http', key);
		const missPath = `${bodyPath}.404`;
		if (existsSync(bodyPath)) return new Response(readFileSync(bodyPath), { status: 200 });
		if (existsSync(missPath)) return new Response(null, { status: 404 });
		const res = await realFetch(url, { signal: init?.signal });
		if (res.status === 404) {
			writeFileSync(missPath, '');
			return new Response(null, { status: 404 });
		}
		if (!res.ok) return res;
		const bytes = new Uint8Array(await res.arrayBuffer());
		writeFileSync(bodyPath, bytes);
		return new Response(bytes, { status: 200 });
	};
}

// --- target enumeration ------------------------------------------------------

const OS_PREFERENCE = ['win2k', 'winxp', 'win98', 'winme', 'winnt4', 'win95', 'win7', 'win81', 'win10', 'win11', 'winnt351', 'winnt31'];
const WRAPPER_ENTRYPOINTS = new Set(['write.exe', 'dw15.exe', 'logagent.exe', 'migrate.exe', 'wmlaunch.exe', 'infinst.exe']);

function isWin32Version(v) {
	return (v.arch === 'x86' || v.arch === 'pe32' || v.arch === 'x64') && !/\.(dll|cpl)$/i.test(v.entrypoint || '');
}

function rankVersion(v) {
	const base = (v.entrypoint || '').split(/[\\/]/).pop().toLowerCase();
	const wrap = WRAPPER_ENTRYPOINTS.has(base) ? 100 : 0;
	const os = OS_PREFERENCE.indexOf(v.osId);
	return wrap + (os === -1 ? 99 : os) + (v.arch === 'x64' ? 50 : 0);
}

function enumerateTargets(mode, onlyApps) {
	const index = JSON.parse(brotliDecompressSync(readFileSync(join(repoRoot, 'public/catalogs/apps-index.json.br'))).toString('utf8'));
	const targets = [];
	for (const [appId, entry] of Object.entries(index.apps)) {
		// --apps takes app ids (every version) or target ids like mspaint@winxp (that one version)
		const wholeApp = !onlyApps || onlyApps.has(appId);
		const versions = (entry.versions || []).filter(isWin32Version).filter((v) => wholeApp || onlyApps.has(`${appId}@${v.versionId}`));
		if (versions.length === 0) continue;
		const picked = mode === 'best' && wholeApp ? [...versions].sort((a, b) => rankVersion(a) - rankVersion(b)).slice(0, 1) : versions;
		for (const v of picked) {
			targets.push({
				kind: 'portable',
				id: `${appId}@${v.versionId}`,
				appId,
				versionId: v.versionId,
				osId: v.osId,
				arch: v.arch,
				entrypoint: v.entrypoint,
			});
		}
	}
	const gamesDir = join(repoRoot, 'public/win32-games');
	const bundled = [{ id: 'game-doom-win32', dir: 'doom', exe: 'doom.exe', extra: [['freedoom1.wad.gz', 'freedoom1.wad']], args: ['-iwad', 'C:\\doom\\freedoom1.wad'] }];
	for (const b of bundled) {
		if (onlyApps && !onlyApps.has(b.id)) continue;
		if (!existsSync(join(gamesDir, b.dir, b.exe))) continue;
		targets.push({ kind: 'bundled', id: b.id, appId: b.id, osId: 'win2k', arch: 'x86', dir: b.dir, exe: b.exe, extra: b.extra, args: b.args });
	}
	return targets;
}

// --- worker: boot one target and measure ---------------------------------------

// same companion store and lookup order as tryLoadCatalogBinaryForProfile in
// src/dom/win32Runner.ts, so a target that works in the browser is not counted as
// blocked here (mspaint and wordpad need mfc42u.dll from it)
const COMPANION_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/companions/';
const KNOWN_COMPANIONS = new Set(['mfc42u.dll', 'getuname.dll', 'cards.dll']);

async function loadCompanionDll(name) {
	if (!KNOWN_COMPANIONS.has(name)) return null;
	try {
		const res = await fetch(`${COMPANION_BASE_URL}${encodeURIComponent(name)}.br`);
		if (!res.ok) return null;
		const raw = new Uint8Array(brotliDecompressSync(new Uint8Array(await res.arrayBuffer())));
		return raw.byteLength >= 64 ? raw : null;
	} catch {
		return null;
	}
}

// BENCH_TRACE_TAIL=N keeps the last N HLE calls of a target that never showed a window
const TRACE_TAIL = Math.max(12, Number(process.env.BENCH_TRACE_TAIL ?? 12));

const COMPAT_PROFILES = new Set(['win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11']);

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
			files.set(p, enc.encode(d));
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
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) { const s = d.slice(prefix.length).split('/')[0]; if (s) names.add(s); }
			for (const f of files.keys()) if (f.startsWith(prefix)) { const s = f.slice(prefix.length).split('/')[0]; if (s) names.add(s); }
			return [...names];
		},
		async mkdir(p, opts) {
			if (opts?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rm(p) { files.delete(p); dirs.delete(p); },
		async unlink(p) { files.delete(p); },
		async rename(a, b) { const v = files.get(a); if (v) { files.delete(a); ensureParents(b); files.set(b, v); } },
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtimeMs: 0 };
			throw enoent(p);
		},
		async exists(p) { return files.has(p) || dirs.has(p); },
	};
}

class HleProfiler {
	constructor(hle, resolveApiSetDll) {
		this.hle = hle;
		this.resolveApiSetDll = resolveApiSetDll;
		this.fnStats = new Map();
		this.stubs = new Map();
		this.stack = [];
		this.hleMs = 0;
		this.hleCalls = 0;
		this.lastCalls = [];
		this.aotBursts = 0;
		this.nameCache = new Map();
		this.startupFns = null;
		this.libLoads = [];
		this.comClasses = [];
		this.shellExecs = 0;
		this.unresolved = new Map();
		this.install();
	}

	nameFor(thunkAddr) {
		const cached = this.nameCache.get(thunkAddr);
		if (cached) return cached;
		const imports = this.hle.win32.imports;
		const entry = imports.resolve(thunkAddr) ?? ((thunkAddr & 3) !== 0 ? imports.resolve((thunkAddr & ~3) >>> 0) : undefined);
		const name = entry
			? `${this.resolveApiSetDll(entry.dllName.replace(/^.*[/\\]/, '')).toLowerCase()}!${entry.funcName}`
			: `?!0x${(thunkAddr >>> 0).toString(16)}`;
		this.nameCache.set(thunkAddr, name);
		return name;
	}

	enter(name) {
		this.stack.push({ name, t0: performance.now(), child: 0 });
		this.lastCalls.push(name);
		if (this.lastCalls.length > TRACE_TAIL) this.lastCalls.shift();
	}

	leave() {
		const frame = this.stack.pop();
		if (!frame) return;
		const total = performance.now() - frame.t0;
		const self = Math.max(0, total - frame.child);
		const parent = this.stack[this.stack.length - 1];
		if (parent) parent.child += total;
		else this.hleMs += total;
		let s = this.fnStats.get(frame.name);
		if (!s) {
			s = { calls: 0, selfMs: 0 };
			this.fnStats.set(frame.name, s);
		}
		s.calls++;
		s.selfMs += self;
		this.hleCalls++;
	}

	install() {
		const w = this.hle.win32;
		const origSync = w.tryDispatchSync.bind(w);
		const origDispatch = w.dispatch.bind(w);
		const origFallback = w.tryCatalogFallback.bind(w);
		w.tryDispatchSync = (cpu, thunkAddr) => {
			this.enter(this.nameFor(thunkAddr));
			let ok = false;
			try {
				ok = origSync(cpu, thunkAddr);
				return ok;
			} finally {
				if (ok) this.leave();
				else this.stack.pop();
			}
		};
		w.dispatch = (cpu, thunkAddr) => {
			const name = this.nameFor(thunkAddr);
			this.enter(name);
			if (name.includes('!ShellExecute')) this.shellExecs++;
			if (name.endsWith('!CoCreateInstance') || name.endsWith('!CoCreateInstanceEx') || name.endsWith('!CoGetClassObject')) {
				try {
					const pclsid = this.hle.mem.readU32((cpu.esp + 4) >>> 0);
					if (pclsid !== 0) this.comClasses.push({ fn: name.split('!')[1], clsid: formatGuid(this.hle.mem, pclsid) });
				} catch {
					// unreadable CLSID pointer
				}
			}
			let pending;
			try {
				pending = origDispatch(cpu, thunkAddr);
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
		// newer trees end an unhandled import in unresolvedImport() (EAX 0,
		// ERROR_CALL_NOT_IMPLEMENTED) instead of throwing; count those as blockers
		if (typeof w.unresolvedImport === 'function') {
			const origUnresolved = w.unresolvedImport.bind(w);
			w.unresolvedImport = (cpu, dll, fn, cdecl) => {
				const before = this.stubs.size;
				const key = `${String(dll).toLowerCase()}!${fn}`;
				const viaCatalog = this.stubs.get(key) ?? 0;
				origUnresolved(cpu, dll, fn, cdecl);
				if ((this.stubs.get(key) ?? 0) === viaCatalog && this.stubs.size === before) {
					this.unresolved.set(key, (this.unresolved.get(key) ?? 0) + 1);
				}
			};
		}
		const look = w.moduleLookup;
		if (look && typeof look.loadModule === 'function') {
			const origLoad = look.loadModule.bind(look);
			look.loadModule = async (name) => {
				const t = performance.now();
				const r = await origLoad(name);
				this.libLoads.push([String(name).toLowerCase(), +(performance.now() - t).toFixed(1), r ? 'real' : 'none']);
				return r;
			};
		}
		w.tryCatalogFallback = (cpu, dll, fn) => {
			const handled = origFallback(cpu, dll, fn);
			if (handled) {
				const key = `${dll.toLowerCase()}!${fn}`;
				this.stubs.set(key, (this.stubs.get(key) ?? 0) + 1);
			}
			return handled;
		};
		const jit = this.hle.cpu?.jit;
		if (jit && typeof jit.attachAotModule === 'function') {
			const origAttach = jit.attachAotModule.bind(jit);
			jit.attachAotModule = (mod) => {
				const origBurst = mod.executeBurst.bind(mod);
				mod.executeBurst = (...a) => {
					this.aotBursts++;
					return origBurst(...a);
				};
				return origAttach(mod);
			};
		}
	}
}

function formatGuid(mem, p) {
	const h = (v, n) => (v >>> 0).toString(16).padStart(n, '0');
	const b = mem.readBytes(p + 8, 8);
	const tail = [...b].map((x) => h(x, 2)).join('');
	return `{${h(mem.readU32(p), 8)}-${h(mem.readU16(p + 4), 4)}-${h(mem.readU16(p + 6), 4)}-${tail.slice(0, 4)}-${tail.slice(4)}}`.toUpperCase();
}

function crashCause(message) {
	const m = /Unimplemented (?:Win32 HLE import )?([\w.-]+)!([\w@#?$]+)/.exec(message);
	if (m) return { kind: 'unimplemented', fn: `${m[1].toLowerCase()}!${m[2]}` };
	if (/Unknown HLE thunk/.test(message)) return { kind: 'bad-thunk' };
	if (/opcode|Unsupported instruction|#UD|invalid instruction/i.test(message)) return { kind: 'cpu-opcode', detail: message.slice(0, 120) };
	if (/out of bounds|memory access|page fault|access violation/i.test(message)) return { kind: 'memory-fault', detail: message.slice(0, 120) };
	return { kind: 'error', detail: message.slice(0, 160) };
}

// --hle-opts='{"enableJit":false}' merges extra X86HleKernel options, for A/B runs
const hleOptions = JSON.parse(argValue('hle-opts', '{}'));

async function runWorkerTarget(target, budgetMs) {
	const { registerHooks } = await import('node:module');
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
			return next(specifier, context);
		},
	});
	installCachedFetch();
	const quiet = () => {};
	let fallbackWarnings = 0;
	const realWarn = console.warn;
	console.warn = (...a) => {
		if (typeof a[0] === 'string' && a[0].startsWith('[win32-fallback]')) fallbackWarnings++;
	};
	console.log = quiet;
	// [com-inproc] lines (src/nt/com/inprocServer.ts) say which InprocServer32 each CLSID hit
	const comInproc = [];
	console.info = (...a) => {
		if (typeof a[0] === 'string' && a[0].startsWith('[com-inproc]') && comInproc.length < 40) comInproc.push(a[0].slice(13));
	};
	console.debug = quiet;

	const tModStart = performance.now();
	const { NtKernel } = await import(join(srcRoot, 'src/nt/ntoskrnl.ts'));
	const { installPortableAppPackage } = await import(join(srcRoot, 'src/nt/appPackageManager.ts'));
	const { ensureCatalogBinary } = await import(join(srcRoot, 'src/nt/prefixManager.ts'));
	const { X86HleKernel } = await import(join(srcRoot, 'src/nt/x86hle/runner.ts'));
	const { HLE_OVERRIDE_DLLS } = await import(join(srcRoot, 'src/nt/x86hle/peLoader.ts'));
	const { resolveApiSetDll } = await import(join(srcRoot, 'src/nt/x86hle/modernWin32Dlls.ts'));
	const moduleLoadMs = performance.now() - tModStart;

	const result = {
		id: target.id,
		appId: target.appId,
		osId: target.osId,
		arch: target.arch,
		status: 'unknown',
		moduleLoadMs: Math.round(moduleLoadMs),
	};
	const t0 = performance.now();
	const fs = createMemoryFs();
	const ntKernel = new NtKernel(fs);
	await ntKernel.init();
	result.kernelInitMs = +(performance.now() - t0).toFixed(1);

	const compatProfile = COMPAT_PROFILES.has(target.osId) ? target.osId : 'win2k';
	const bundleFiles = {};
	const dllVfsMap = new Map();
	let exeBasename;
	let cwdWin;
	let commandLine;
	let bundleArgs;
	const tInstall = performance.now();
	try {
		if (target.kind === 'portable') {
			const install = await installPortableAppPackage(target.appId, target.osId, ntKernel.fs, ntKernel.registry, {
				versionId: target.versionId,
				prefixPath: ntKernel.objectManager.prefix,
				decompressBrotli: (b) => new Uint8Array(brotliDecompressSync(b)),
			});
			const exeBytes = await ntKernel.fs.readFileBytes(install.entrypointVfsPath);
			exeBasename = install.entrypointWinPath.split('\\').pop() || `${target.appId}.exe`;
			const lastBs = install.entrypointWinPath.lastIndexOf('\\');
			cwdWin = lastBs > 2 ? install.entrypointWinPath.slice(0, lastBs) : 'C:\\';
			const cwdPosix = ntKernel.objectManager.windowsToPosix(cwdWin).replace(/\/+$/, '');
			bundleFiles[exeBasename] = exeBytes;
			for (const writtenPath of install.filesWritten) {
				if (!/\.(dll|bpl|ocx|fmt|drv|cpl|asi|flt|plg|wll|qts)$/i.test(writtenPath)) continue;
				const dllBase = writtenPath.split('/').pop().toLowerCase();
				if (HLE_OVERRIDE_DLLS.has(dllBase)) continue;
				dllVfsMap.set(dllBase, writtenPath);
				const relKey = writtenPath.startsWith(`${cwdPosix}/`) ? writtenPath.slice(cwdPosix.length + 1) : writtenPath.split('/').pop();
				bundleFiles[relKey] = await ntKernel.fs.readFileBytes(writtenPath);
			}
			commandLine = `"${install.entrypointWinPath}"`;
		} else {
			const dir = join(repoRoot, 'public/win32-games', target.dir);
			exeBasename = target.exe;
			bundleFiles[target.exe] = new Uint8Array(readFileSync(join(dir, target.exe)));
			for (const [src, name] of target.extra ?? []) {
				const raw = readFileSync(join(dir, src));
				bundleFiles[name] = new Uint8Array(src.endsWith('.gz') ? gunzipSync(raw) : raw);
			}
			cwdWin = `C:\\${target.dir}`;
			commandLine = target.exe;
			bundleArgs = target.args;
		}
	} catch (err) {
		result.status = 'install-fail';
		result.error = String(err?.message ?? err).slice(0, 200);
		return result;
	}
	result.installMs = +(performance.now() - tInstall).toFixed(1);

	const msgBoxes = [];
	const catalogDllMisses = [];
	const tCreate = performance.now();
	const hle = new X86HleKernel({
		kernel: ntKernel,
		commandLine,
		compatProfile,
		memoryMb: 64,
		maxMemoryMb: 256,
		...hleOptions,
		resolveDllBytes: async (dllName) => {
			const lower = dllName.replace(/^.*[/\\]/, '').toLowerCase();
			if (KNOWN_COMPANIONS.has(lower)) {
				const companion = await loadCompanionDll(lower);
				if (companion) return companion;
			}
			const localPath = dllVfsMap.get(lower) ?? dllVfsMap.get(`${lower}.dll`);
			if (localPath) {
				try {
					return await ntKernel.fs.readFileBytes(localPath);
				} catch {
					// fall through to the OS catalog, as win32Runner does
				}
			}
			try {
				const bin = await ensureCatalogBinary(compatProfile, dllName, ntKernel.fs, { preferArch: 'x86' });
				if (bin && bin.resolved.entry.arch === 'x86' && bin.bytes.byteLength >= 64) return bin.bytes;
			} catch {
				// counted below as a miss
			}
			const companion = await loadCompanionDll(lower);
			if (companion) return companion;
			catalogDllMisses.push(lower);
			return null;
		},
		callbacks: {
			onMessageBox: (ev) => {
				msgBoxes.push(String(ev?.text ?? '').slice(0, 120));
				return 1;
			},
		},
	});
	result.createMs = +(performance.now() - tCreate).toFixed(1);
	const prof = new HleProfiler(hle, resolveApiSetDll);

	const tLoad = performance.now();
	try {
		await hle.loadBundle({ exeName: exeBasename, files: bundleFiles, cwd: cwdWin, args: bundleArgs });
	} catch (err) {
		const msg = String(err?.message ?? err);
		result.status = /Invalid DOS magic/.test(msg) ? 'not-pe' : 'load-fail';
		result.error = msg.slice(0, 240);
		result.cause = crashCause(msg);
		result.loadMs = +(performance.now() - tLoad).toFixed(1);
		result.comInproc = comInproc;
		finishProfile(result, prof, hle, msgBoxes, catalogDllMisses, fallbackWarnings);
		return result;
	}
	result.loadMs = +(performance.now() - tLoad).toFixed(1);
	result.hleMsAtLoad = +prof.hleMs.toFixed(1);
	const isConsole = hle.loadedImage?.info?.subsystem === 3;
	result.console = isConsole;
	result.is64 = Boolean(hle.is64Bit);

	const tRun = performance.now();
	let crashed = null;
	let firstWindowAt = null;
	let firstWindowInsns = 0;
	let reachedIdle = false;
	let idleFrames = 0;
	let instructions = 0;
	let exited = false;
	const hasVisibleTop = () => {
		const ws = hle.win32.getAllWindows?.() ?? [];
		for (const w of ws) if (w.visible && w.parentHwnd === 0) return true;
		return false;
	};
	while (performance.now() - tRun < budgetMs) {
		try {
			const res = await hle.runFrame(4_000_000, 60);
			instructions = res.instructions;
			const visible = hasVisibleTop();
			const consoleReady = isConsole && (hle.win32.waitingForConsoleInput || (hle.win32.stdout?.length ?? 0) > 0);
			if (firstWindowAt === null && (visible || consoleReady)) {
				firstWindowAt = performance.now();
				firstWindowInsns = instructions;
				prof.startupFns = snapshotFns(prof);
			}
			if ((hle.win32.waitingForMessage && visible) || (isConsole && hle.win32.waitingForConsoleInput)) {
				reachedIdle = true;
				if (++idleFrames >= 3) break;
			}
			if (res.exited || res.halted) {
				exited = true;
				result.exitCode = res.exitCode;
				break;
			}
			if (firstWindowAt !== null && performance.now() - firstWindowAt > 3000) break;
		} catch (err) {
			crashed = String(err?.message ?? err);
			// first frames of the host stack, so a JS-side crash (TypeError in a handler) names its source
			result.crashStack = String(err?.stack ?? '').split('\n').slice(1, 5).map((l) => l.trim().replace(/^at /, '').replace(/\(.*[/\\]src[/\\]/, '(src/')).join(' < ');
			break;
		}
	}
	const tEnd = performance.now();
	result.runMs = +(tEnd - tRun).toFixed(1);
	result.instructions = instructions;
	if (firstWindowAt !== null) {
		result.ttfwMs = +(firstWindowAt - t0).toFixed(1);
		result.ttfwHleMs = +(firstWindowAt - tCreate).toFixed(1);
		result.insnsToWindow = firstWindowInsns;
	}
	if (crashed) {
		result.status = firstWindowAt !== null ? 'crash-after-window' : 'crash';
		result.error = crashed.slice(0, 240);
		result.cause = crashCause(crashed);
	} else if (firstWindowAt !== null) {
		result.status = isConsole ? 'console' : reachedIdle ? 'window-idle' : 'window-busy';
	} else if (exited && prof.shellExecs > 0) {
		result.status = 'delegated';
	} else if (exited) {
		result.status = 'exit-no-window';
	} else if (hle.win32.waitingForMessage) {
		result.status = 'idle-no-window';
	} else {
		result.status = 'stuck';
	}
	if (result.status === 'stuck' || result.status === 'idle-no-window' || result.status === 'exit-no-window') {
		result.lastCalls = prof.lastCalls.slice(-Math.max(8, TRACE_TAIL));
		result.eip = '0x' + ((hle.cpu?.eip ?? 0) >>> 0).toString(16);
	}
	result.comInproc = comInproc;
	finishProfile(result, prof, hle, msgBoxes, catalogDllMisses, fallbackWarnings);
	console.warn = realWarn;
	return result;
}

function snapshotFns(prof) {
	return [...prof.fnStats.entries()].map(([k, v]) => [k, v.calls, +v.selfMs.toFixed(2)]).filter((f) => f[2] >= 0.05).sort((a, b) => b[2] - a[2]).slice(0, 300);
}

function finishProfile(result, prof, hle, msgBoxes, catalogDllMisses, fallbackWarnings) {
	result.hleMs = +prof.hleMs.toFixed(1);
	result.startupFns = prof.startupFns ?? snapshotFns(prof);
	result.libLoads = prof.libLoads.slice(0, 80);
	result.comClasses = prof.comClasses.map((c) => [c.fn, c.clsid]).slice(0, 40);
	result.hleCalls = prof.hleCalls;
	const fns = [...prof.fnStats.entries()].map(([k, v]) => [k, v.calls, +v.selfMs.toFixed(2)]);
	fns.sort((a, b) => b[2] - a[2]);
	result.fns = fns.filter((f) => f[2] >= 0.05 || f[1] >= 50).slice(0, 400);
	result.stubs = [...prof.stubs.entries()].sort((a, b) => b[1] - a[1]);
	result.unresolved = [...prof.unresolved.entries()].sort((a, b) => b[1] - a[1]);
	result.fallbackWarnings = fallbackWarnings;
	result.msgBoxes = msgBoxes.slice(0, 4);
	result.catalogDllMisses = [...new Set(catalogDllMisses)];
	try {
		const cj = hle.cpu?.jitStats;
		const wj = hle.jit?.getStats?.();
		const aot = cj?.aotInsns ?? 0;
		const closureJit = Math.max(0, (cj?.jitInsns ?? 0) - aot);
		result.exec = {
			aotInsns: aot,
			jsJitInsns: closureJit,
			wasmJitInsns: wj?.jitInstructionsExecuted ?? 0,
			interpInsns: cj?.interpInsns ?? 0,
			aotModules: cj?.aotModulesLoaded ?? 0,
			jsToWasm: (wj?.jitExecutions ?? 0) + prof.aotBursts,
		};
	} catch {
		result.exec = null;
	}
}

// --- parent: schedule, aggregate, report --------------------------------------

function pct(values, p) {
	if (values.length === 0) return null;
	const s = [...values].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function median(values) {
	return pct(values, 50);
}

function aggregate(results) {
	const byFn = new Map();
	const byDll = new Map();
	const stubFns = new Map();
	const crashFns = new Map();
	const crashKinds = new Map();
	const libLoads = new Map();
	const unresolvedFns = new Map();
	const comClasses = new Map();
	const statusCounts = {};
	let hleMs = 0;
	for (const r of results) {
		statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
		hleMs += r.hleMs ?? 0;
		// rank only the work done before the first window: message pump polling
		// after it is the app idling, not a startup blocker
		for (const [name, calls, ms] of r.startupFns ?? r.fns ?? []) {
			let s = byFn.get(name);
			if (!s) byFn.set(name, (s = { calls: 0, ms: 0, apps: new Set() }));
			s.calls += calls;
			s.ms += ms;
			s.apps.add(r.id);
			const dll = name.split('!')[0];
			let d = byDll.get(dll);
			if (!d) byDll.set(dll, (d = { calls: 0, ms: 0, apps: new Set() }));
			d.calls += calls;
			d.ms += ms;
			d.apps.add(r.id);
		}
		for (const [name, calls] of r.unresolved ?? []) {
			let s = unresolvedFns.get(name);
			if (!s) unresolvedFns.set(name, (s = { calls: 0, apps: new Set() }));
			s.calls += calls;
			s.apps.add(r.id);
		}
		for (const [name, ms, kind] of r.libLoads ?? []) {
			const base = name.replace(/^.*[/\\]/, '');
			let s = libLoads.get(base);
			if (!s) libLoads.set(base, (s = { calls: 0, ms: 0, apps: new Set(), real: 0 }));
			s.calls++;
			s.ms += ms;
			s.apps.add(r.id);
			if (kind === 'real') s.real++;
		}
		for (const [fn, clsid] of r.comClasses ?? []) {
			let s = comClasses.get(clsid);
			if (!s) comClasses.set(clsid, (s = { calls: 0, apps: new Set(), fns: new Set() }));
			s.calls++;
			s.apps.add(r.id);
			s.fns.add(fn);
		}
		for (const [name, calls] of r.stubs ?? []) {
			let s = stubFns.get(name);
			if (!s) stubFns.set(name, (s = { calls: 0, apps: new Set() }));
			s.calls += calls;
			s.apps.add(r.id);
		}
		if (r.cause) {
			const k = r.cause.kind;
			crashKinds.set(k, (crashKinds.get(k) ?? 0) + 1);
			if (r.cause.fn) {
				let s = crashFns.get(r.cause.fn);
				if (!s) crashFns.set(r.cause.fn, (s = { apps: [] }));
				s.apps.push(r.id);
			}
		}
	}
	const ttfw = results.filter((r) => r.ttfwMs != null).map((r) => r.ttfwMs);
	const ttfwHle = results.filter((r) => r.ttfwHleMs != null).map((r) => r.ttfwHleMs);
	const blocked = results.filter((r) => /crash$|stuck|load-fail|no-window|died|timeout/.test(r.status)).length;
	return {
		targets: results.length,
		statusCounts,
		withWindow: ttfw.length,
		blocked,
		ttfwMedian: median(ttfw),
		ttfwP95: pct(ttfw, 95),
		ttfwHleMedian: median(ttfwHle),
		ttfwHleP95: pct(ttfwHle, 95),
		hleMsTotal: +hleMs.toFixed(0),
		byFn: [...byFn.entries()].map(([k, v]) => ({ fn: k, calls: v.calls, ms: +v.ms.toFixed(1), apps: v.apps.size })).sort((a, b) => b.ms - a.ms),
		byDll: [...byDll.entries()].map(([k, v]) => ({ dll: k, calls: v.calls, ms: +v.ms.toFixed(1), apps: v.apps.size })).sort((a, b) => b.ms - a.ms),
		stubFns: [...stubFns.entries()].map(([k, v]) => ({ fn: k, calls: v.calls, apps: v.apps.size })).sort((a, b) => b.apps - a.apps || b.calls - a.calls),
		crashFns: [...crashFns.entries()].map(([k, v]) => ({ fn: k, apps: v.apps.length, ids: v.apps })).sort((a, b) => b.apps - a.apps),
		crashKinds: Object.fromEntries(crashKinds),
		unresolvedFns: [...unresolvedFns.entries()].map(([k, v]) => ({ fn: k, calls: v.calls, apps: v.apps.size })).sort((a, b) => b.apps - a.apps || b.calls - a.calls),
		libLoads: [...libLoads.entries()].map(([k, v]) => ({ dll: k, calls: v.calls, real: v.real, ms: +v.ms.toFixed(1), apps: v.apps.size })).sort((a, b) => b.ms - a.ms),
		comClasses: [...comClasses.entries()].map(([k, v]) => ({ clsid: k, calls: v.calls, apps: v.apps.size, fns: [...v.fns].join(',') })).sort((a, b) => b.apps - a.apps),
	};
}

function printReport(results, agg, top) {
	const fmt = (v) => (v == null ? '-' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(0)) : String(v));
	console.log('\n## Per target');
	console.log('| target | os | status | ttfw ms | hle-side ms | insns to window | hle ms | stubs | exec aot/jsjit/wasm/interp | cause |');
	console.log('|---|---|---|---|---|---|---|---|---|---|');
	for (const r of [...results].sort((a, b) => (a.ttfwMs ?? 1e9) - (b.ttfwMs ?? 1e9))) {
		const e = r.exec;
		const tot = e ? e.aotInsns + e.jsJitInsns + e.wasmJitInsns + e.interpInsns : 0;
		const share = e && tot > 0
			? [e.aotInsns, e.jsJitInsns, e.wasmJitInsns, e.interpInsns].map((x) => Math.round((100 * x) / tot)).join('/')
			: '-';
		const stubCalls = (r.stubs ?? []).reduce((s, x) => s + x[1], 0);
		const cause = r.cause ? (r.cause.fn ?? `${r.cause.kind}${r.cause.detail ? ': ' + r.cause.detail.slice(0, 60) : ''}`) : r.error ? r.error.slice(0, 60) : '';
		console.log(`| ${r.id} | ${r.osId} | ${r.status} | ${fmt(r.ttfwMs)} | ${fmt(r.ttfwHleMs)} | ${fmt(r.insnsToWindow)} | ${fmt(r.hleMs)} | ${stubCalls} | ${share} | ${cause.replace(/\|/g, '/')} |`);
	}
	console.log('\n## Catalog totals');
	console.log(JSON.stringify({
		targets: agg.targets,
		withWindow: agg.withWindow,
		blocked: agg.blocked,
		ttfwMedian: agg.ttfwMedian,
		ttfwP95: agg.ttfwP95,
		ttfwHleMedian: agg.ttfwHleMedian,
		ttfwHleP95: agg.ttfwHleP95,
		hleMsTotal: agg.hleMsTotal,
		statusCounts: agg.statusCounts,
		crashKinds: agg.crashKinds,
	}, null, 1));
	console.log(`\n## Costliest HLE handlers before first window (self ms summed across catalog, top ${top})`);
	console.log('| DLL!function | self ms | calls | apps |');
	console.log('|---|---|---|---|');
	for (const f of agg.byFn.slice(0, top)) console.log(`| ${f.fn} | ${f.ms} | ${f.calls} | ${f.apps} |`);
	console.log('\n## HLE self time by DLL');
	console.log('| DLL | self ms | calls | apps |');
	console.log('|---|---|---|---|');
	for (const d of agg.byDll.slice(0, top)) console.log(`| ${d.dll} | ${d.ms} | ${d.calls} | ${d.apps} |`);
	console.log(`\n## Missing functions that crash apps (Unimplemented throws)`);
	console.log('| DLL!function | apps blocked | targets |');
	console.log('|---|---|---|');
	for (const c of agg.crashFns.slice(0, top)) console.log(`| ${c.fn} | ${c.apps} | ${c.ids.slice(0, 6).join(', ')} |`);
	console.log(`\n## Imports with no handler and no known arity (unresolvedImport, top ${top})`);
	console.log('| DLL!function | apps | calls |');
	console.log('|---|---|---|');
	for (const u of agg.unresolvedFns.slice(0, top)) console.log(`| ${u.fn} | ${u.apps} | ${u.calls} |`);
	console.log(`\n## LoadLibrary cost by DLL (top ${top})`);
	console.log('| DLL | ms | calls | loaded real image | apps |');
	console.log('|---|---|---|---|---|');
	for (const l of agg.libLoads.slice(0, top)) console.log(`| ${l.dll} | ${l.ms} | ${l.calls} | ${l.real} | ${l.apps} |`);
	console.log(`\n## COM classes requested (top ${top})`);
	console.log('| CLSID | apps | calls | via |');
	console.log('|---|---|---|---|');
	for (const c of agg.comClasses.slice(0, top)) console.log(`| ${c.clsid} | ${c.apps} | ${c.calls} | ${c.fns} |`);
	console.log(`\n## Stub fallbacks hit (bulkApiCompat packs or arity-table stubs, top ${top})`);
	console.log('| DLL!function | apps | calls |');
	console.log('|---|---|---|');
	for (const s of agg.stubFns.slice(0, top)) console.log(`| ${s.fn} | ${s.apps} | ${s.calls} |`);
}

function printCompare(before, after) {
	const prev = new Map(before.results.map((r) => [r.id, r]));
	console.log('\n## Before / after per target (changed status or ttfw moved more than 10%)');
	console.log('| target | before status | after status | before ttfw | after ttfw |');
	console.log('|---|---|---|---|---|');
	for (const r of after.results) {
		const p = prev.get(r.id);
		if (!p) continue;
		const moved = p.ttfwMs != null && r.ttfwMs != null && Math.abs(r.ttfwMs - p.ttfwMs) > 0.1 * p.ttfwMs;
		if (p.status !== r.status || moved || (p.ttfwMs == null) !== (r.ttfwMs == null)) {
			console.log(`| ${r.id} | ${p.status} | ${r.status} | ${p.ttfwMs ?? '-'} | ${r.ttfwMs ?? '-'} |`);
		}
	}
	const a = before.aggregate;
	const b = after.aggregate;
	console.log('\n## Catalog before / after');
	for (const k of ['targets', 'withWindow', 'blocked', 'ttfwMedian', 'ttfwP95', 'ttfwHleMedian', 'ttfwHleP95', 'hleMsTotal']) {
		console.log(`- ${k}: ${a[k]} -> ${b[k]}`);
	}
}

async function runParent() {
	const mode = argValue('versions', 'all');
	const jobs = Math.max(1, Number(argValue('jobs', '4')));
	const budgetMs = Number(argValue('budget-ms', '12000'));
	const top = Number(argValue('top', '40'));
	const outPath = resolve(argValue('out', join(cacheDir, `results-${Date.now()}.json`)));
	const compareArg = argValue('compare', '');
	const appsArg = argValue('apps', '');
	const heapMb = Number(argValue('heap-mb', '1800'));
	const onlyApps = appsArg ? new Set(appsArg.split(',').map((s) => s.trim()).filter(Boolean)) : null;
	const targets = enumerateTargets(mode, onlyApps);
	mkdirSync(cacheDir, { recursive: true });
	const load0 = loadavg()[0];
	process.stderr.write(`bench-hle-startup: ${targets.length} targets, ${jobs} jobs, budget ${budgetMs} ms, load ${load0.toFixed(1)}\n`);

	const results = [];
	let next = 0;
	const t0 = Date.now();
	const runOne = (target) =>
		new Promise((done) => {
			const child = fork(import.meta.filename, ['--worker', `--cache=${cacheDir}`, `--budget-ms=${budgetMs}`, `--src-root=${srcRoot}`, `--hle-opts=${JSON.stringify(hleOptions)}`, ...(aotDirArg ? [`--aot-dir=${aotDirArg}`] : [])], {
				execArgv: [`--max-old-space-size=${heapMb}`, '--no-warnings', '--stack-size=4000'],
				stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
			});
			let settled = false;
			let stderr = '';
			child.stderr.on('data', (d) => {
				if (stderr.length < 4000) stderr += d.toString();
			});
			const finish = (r) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				done(r);
			};
			const timer = setTimeout(() => {
				child.kill('SIGKILL');
				finish({ id: target.id, appId: target.appId, osId: target.osId, arch: target.arch, status: 'timeout-hard', error: `no result after ${budgetMs + 90000} ms (sync spin in a handler or loader)` });
			}, budgetMs + 90000);
			child.on('message', (msg) => finish(msg));
			child.on('exit', (code, signal) => {
				finish({ id: target.id, appId: target.appId, osId: target.osId, arch: target.arch, status: 'worker-died', error: `exit ${code} ${signal ?? ''} ${stderr.slice(-300)}`.trim() });
			});
			child.send(target);
		});
	const worker = async () => {
		while (next < targets.length) {
			const target = targets[next++];
			const r = await runOne(target);
			results.push(r);
			process.stderr.write(`[${results.length}/${targets.length}] ${r.id} ${r.status}${r.ttfwMs != null ? ` ttfw=${r.ttfwMs}ms` : ''}${r.cause?.fn ? ` ${r.cause.fn}` : r.error ? ` ${String(r.error).slice(0, 80)}` : ''}\n`);
		}
	};
	await Promise.all(Array.from({ length: jobs }, worker));
	const agg = aggregate(results);
	const out = {
		generatedAt: new Date().toISOString(),
		wallSeconds: Math.round((Date.now() - t0) / 1000),
		host: { load1Start: load0, load1End: loadavg()[0], jobs, budgetMs, mode, hleOptions },
		aggregate: agg,
		results,
	};
	writeFileSync(outPath, JSON.stringify(out));
	printReport(results, agg, top);
	if (compareArg) printCompare(JSON.parse(readFileSync(resolve(compareArg), 'utf8')), out);
	process.stderr.write(`\nwrote ${outPath} (${out.wallSeconds} s, load ${load0.toFixed(1)} -> ${out.host.load1End.toFixed(1)})\n`);
}

if (args.some((a) => a === '--snapshot-src' || a.startsWith('--snapshot-src='))) {
	const { execFileSync } = await import('node:child_process');
	const { symlinkSync } = await import('node:fs');
	const dest = resolve(argValue('snapshot-src', join(cacheDir, `src-${Date.now()}`)));
	mkdirSync(dest, { recursive: true });
	execFileSync('rsync', ['-a', '--delete', '--exclude', 'node_modules', join(repoRoot, 'src') + '/', join(dest, 'src') + '/']);
	if (!existsSync(join(dest, 'node_modules'))) symlinkSync(join(repoRoot, 'node_modules'), join(dest, 'node_modules'));
	console.log(dest);
	process.exit(0);
}

if (args.includes('--inline')) {
	// one target in this process, for node --cpu-prof
	const id = argValue('apps', '');
	const [appId, versionId] = id.split('@');
	const target = enumerateTargets('all', new Set([appId])).find((t) => !versionId || t.versionId === versionId);
	if (!target) throw new Error(`no target ${id}`);
	const result = await runWorkerTarget(target, Number(argValue('budget-ms', '12000')));
	process.stdout.write(JSON.stringify({ ...result, fns: result.fns.slice(0, 15), startupFns: result.startupFns.slice(0, 15) }, null, 1) + '\n');
	process.exit(0);
}

if (args.includes('--worker')) {
	const budgetMs = Number(argValue('budget-ms', '12000'));
	process.once('message', async (target) => {
		let result;
		try {
			result = await runWorkerTarget(target, budgetMs);
		} catch (err) {
			const msg = String(err?.stack ?? err);
			result = { id: target.id, appId: target.appId, osId: target.osId, arch: target.arch, status: 'harness-error', error: msg.slice(0, 400), cause: crashCause(msg) };
		}
		process.send(result, () => process.exit(0));
	});
} else {
	await runParent();
}
