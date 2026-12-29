#!/usr/bin/env node
// Read-only verification suite for vibeOS WASM artifacts, ABI contracts,
// manifest integrity, vibebox app smoke-test, and multi-edition compatibility.
// Zero external dependencies (Node built-ins only).
//
// Usage:
//   node tooling/verify-wasm-kernel-compat.mjs [options]
//
// Options:
//   --json          Emit structured JSON report to stdout
//   --skip-smoke    Skip `vibebox app smoke-test` (WASM + ABI + edition matrix only)
//   --keep-pngs     Keep ephemeral PNG screenshots written by `vibebox app smoke-test`
//   --apps LIST     Comma-separated app IDs or 'all' (default: 'all')
//   --help          Show this help text

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	unlinkSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const WASM_ROOT = join(REPO_ROOT, 'public', 'vibedos-wasm');
const MANIFEST_PATH = join(WASM_ROOT, 'manifest.json');
const MAX_WASM_BYTES = 25 * 1024 * 1024; // Cloudflare Pages 25 MiB single-file limit
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const WASM_VERSION = [0x01, 0x00, 0x00, 0x00];

const EDITION_SPECS = [
	{
		id: 'DOS',
		label: 'DOS (MS-DOS 3.30 / 4.0 / 6.00 / utils)',
		requiredFiles: [
			'msdos-wasm-asm.wasm',
			'vibe-dos330.wasm',
			'vibe-dos60.wasm',
			'vibe-dos-utils.wasm',
		],
		optionalGlobs: ['msdos-*.wasm'],
		abiHints: ['dos', 'msdos', 'memory'],
	},
	{
		id: 'Win1.01',
		label: 'Windows 1.01',
		requiredDirs: ['win101'],
		requiredFiles: ['vibe-ne.wasm', 'vibe-win16.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win3.0',
		label: 'Windows 3.0',
		requiredDirs: ['win30'],
		requiredFiles: ['vibe-ne.wasm', 'vibe-win16.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win3.1',
		label: 'Windows 3.1',
		requiredFiles: [
			'vibe-win31.wasm',
			'vibe-win31-apps.wasm',
			'vibe-win31-drivers.wasm',
			'vibe-ne.wasm',
			'vibe-win16.wasm',
		],
		abiHints: ['memory'],
	},
	{
		id: 'Win9x',
		label: 'Windows 9x (95 / 98 / Me)',
		requiredDirs: ['legacy/win95', 'legacy/win98', 'legacy/winme'],
		requiredFiles: ['vibe-win95-shell.wasm', 'vibe-creg.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'NT3.1',
		label: 'Windows NT 3.1',
		requiredDirs: ['legacy/winnt31'],
		requiredFiles: ['vibe-ntobj.wasm', 'vibe-regf.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'NT3.5',
		label: 'Windows NT 3.5 / 3.51',
		requiredFiles: ['vibe-nt35.wasm', 'vibe-nt-admin.wasm', 'vibe-ntobj.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'NT4.0',
		label: 'Windows NT 4.0',
		requiredDirs: ['legacy/winnt4'],
		requiredFiles: ['vibe-ntobj.wasm', 'vibe-regf.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win2k',
		label: 'Windows 2000 (NT 5.0)',
		requiredFiles: ['vibe-win2k.wasm', 'vibe-nt-admin.wasm', 'vibe-regf.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'WinXP',
		label: 'Windows XP (NT 5.1)',
		requiredFiles: ['nt51-explorer.wasm', 'nt51-cmd.wasm', 'nt51-notepad.wasm', 'nt51-calc.wasm'],
		optionalGlobs: ['nt51-*.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Vista',
		label: 'Windows Vista (NT 6.0)',
		requiredDirs: ['vista', 'vista-programs'],
		requiredFiles: ['vibe-dwm.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win7',
		label: 'Windows 7 (NT 6.1)',
		requiredDirs: ['win7'],
		requiredFiles: ['vibe-dwm.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win8.1',
		label: 'Windows 8.1 (NT 6.3)',
		requiredDirs: ['win81'],
		requiredFiles: ['vibe-dwm.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win10',
		label: 'Windows 10 (NT 10.0)',
		requiredDirs: ['win10'],
		requiredFiles: ['vibe-win10.wasm', 'vibe-edge.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'Win11',
		label: 'Windows 11 (NT 10.0 22xxx)',
		requiredDirs: ['win11'],
		requiredFiles: ['vibe-win10.wasm', 'vibe-edge.wasm'],
		abiHints: ['memory'],
	},
	{
		id: 'WinCE 1..8',
		label: 'Windows CE 1.0..8.0',
		requiredDirs: [
			'wince/ce100',
			'wince/ce200',
			'wince/ce211',
			'wince/ce300',
			'wince/ce420',
			'wince/ce500',
			'wince/ce600',
			'wince/ce700',
			'wince/ce800',
		],
		requiredFiles: [
			'vibe-wince.wasm',
			'vibe-wince-apps.wasm',
			'vibe-wince100.wasm',
			'vibe-wince200.wasm',
			'vibe-wince211.wasm',
			'vibe-wince3.wasm',
			'vibe-wince420.wasm',
			'vibe-wince500.wasm',
			'vibe-wince600.wasm',
			'vibe-wince700.wasm',
			'vibe-wince800.wasm',
		],
		abiHints: ['wince', 'memory'],
	},
];

const CORE_ENGINE_CONTRACTS = [
	{
		file: 'vibe-core.wasm',
		requiredExports: ['memory', 'vibe_alloc', 'vibe_attach_disk', 'vibe_cpu_reg'],
		requiredImports: ['env.vibe_host_disk_read', 'env.vibe_host_wall_ms', 'env.vibe_host_now_ms'],
	},
	{
		file: 'vibe-core-mt.wasm',
		requiredExports: ['__stack_pointer', '__tls_size', '__tls_align', '__wasm_init_tls', 'vibe_alloc'],
		requiredImports: ['env.memory', 'env.vibe_spawn_worker', 'env.vibe_host_disk_read'],
	},
	{
		file: 'vibe-hle.wasm',
		requiredExports: ['memory', 'hle_create', 'hle_alloc'],
		requiredImports: [],
	},
	{
		file: 'vibe-hot.wasm',
		requiredExports: ['memory', 'hot_boot_pipeline_run'],
		requiredImports: [],
	},
	{
		file: 'vibe-native-win.wasm',
		requiredExports: ['memory', 'vibe_alloc', 'vibe_attach_disk', 'vibe_cpu_reg'],
		requiredImports: ['env.vibe_host_disk_read', 'env.vibe_host_wall_ms', 'env.vibe_host_now_ms'],
	},
	{
		file: 'vibe-edge.wasm',
		requiredExports: ['memory', 'edge_alloc', 'edge_dispatch', 'edge_free', 'edge_init'],
		requiredImports: [],
	},
];

function parseArgs(argv) {
	const opts = {
		json: false,
		skipSmoke: false,
		keepPngs: false,
		apps: 'all',
		help: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--help' || a === '-h') opts.help = true;
		else if (a === '--json') opts.json = true;
		else if (a === '--skip-smoke') opts.skipSmoke = true;
		else if (a === '--keep-pngs') opts.keepPngs = true;
		else if (a === '--apps') opts.apps = argv[++i] ?? 'all';
		else if (a.startsWith('--apps=')) opts.apps = a.slice(7);
		else throw new Error(`Unknown option: ${a}`);
	}
	return opts;
}

function sha12(buf) {
	return createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

function walkWasmFiles(dir, out = []) {
	if (!existsSync(dir)) return out;
	const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkWasmFiles(full, out);
		else if (entry.isFile() && entry.name.endsWith('.wasm')) out.push(full);
	}
	return out;
}

function toUrlKey(absPath) {
	return '/vibedos-wasm/' + relative(WASM_ROOT, absPath).split(sep).join('/');
}

function toRelPath(absPath) {
	return relative(WASM_ROOT, absPath).split(sep).join('/');
}

function classifyRole(relPath) {
	if (relPath.startsWith('legacy/')) return 'legacy-recomp';
	if (/^(win101|win30|vista|vista-programs|win7|win81|win10|win11)\//.test(relPath)) return 'edition-recomp';
	if (relPath.startsWith('msdos-')) return 'msdos-module';
	if (relPath.startsWith('nt51-')) return 'nt51-module';
	if (CORE_ENGINE_CONTRACTS.some((c) => c.file === relPath)) return 'core-engine';
	return 'os-module';
}

function hasHeader(buf, expected, offset) {
	if (buf.length < offset + expected.length) return false;
	for (let i = 0; i < expected.length; i++) {
		if (buf[offset + i] !== expected[i]) return false;
	}
	return true;
}

function resolveVibeboxBin() {
	const candidates = [
		process.env.VIBEBOX_BIN,
		'/home/dev/.cache/vibeos-cargo-target/release/vibebox',
		'/home/dev/.local/bin/vibebox',
		'vibebox',
	].filter(Boolean);
	for (const c of candidates) {
		if (c === 'vibebox') {
			const res = spawnSync('which', ['vibebox'], { encoding: 'utf8' });
			if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
		} else if (existsSync(c)) {
			return c;
		}
	}
	return null;
}

function auditAllWasmFiles(manifest) {
	const files = walkWasmFiles(WASM_ROOT);
	const results = [];
	const byRel = new Map();
	const manifestIssues = [];
	const seenUrlKeys = new Set();

	for (const absPath of files) {
		const relPath = toRelPath(absPath);
		const urlKey = toUrlKey(absPath);
		seenUrlKeys.add(urlKey);

		const st = statSync(absPath);
		const buf = readFileSync(absPath);
		const hash = sha12(buf);
		const sizeOk = st.size > 0 && st.size < MAX_WASM_BYTES;
		const magicOk = hasHeader(buf, WASM_MAGIC, 0);
		const versionOk = hasHeader(buf, WASM_VERSION, 4);
		const valid = WebAssembly.validate(buf);

		let compileOk = false;
		let compileError = null;
		let exportsList = [];
		let importsList = [];
		let instantiateOk = null;
		let instantiateError = null;

		if (valid) {
			try {
				const mod = new WebAssembly.Module(buf);
				compileOk = true;
				exportsList = WebAssembly.Module.exports(mod);
				importsList = WebAssembly.Module.imports(mod);

				// Attempt real instantiation for self-contained zero-import modules
				if (importsList.length === 0) {
					try {
						new WebAssembly.Instance(mod, {});
						instantiateOk = true;
					} catch (err) {
						instantiateOk = false;
						instantiateError = err instanceof Error ? err.message : String(err);
					}
				}
			} catch (err) {
				compileError = err instanceof Error ? err.message : String(err);
			}
		}

		const hasMemoryExport = exportsList.some((e) => e.kind === 'memory');
		const hasMemoryImport = importsList.some((i) => i.kind === 'memory');
		const manifestHash = manifest ? manifest[urlKey] : undefined;
		let manifestStatus = 'unchecked';
		if (manifest) {
			if (manifestHash === undefined) {
				manifestStatus = 'missing';
				manifestIssues.push({ type: 'missing', urlKey, actual: hash });
			} else if (manifestHash !== hash) {
				manifestStatus = 'stale';
				manifestIssues.push({ type: 'stale', urlKey, expected: manifestHash, actual: hash });
			} else {
				manifestStatus = 'ok';
			}
		}

		const entry = {
			relPath,
			urlKey,
			role: classifyRole(relPath),
			bytes: st.size,
			hash,
			sizeOk,
			magicOk,
			versionOk,
			valid,
			compileOk,
			compileError,
			instantiateOk,
			instantiateError,
			exportCount: exportsList.length,
			importCount: importsList.length,
			exports: exportsList.map((e) => `${e.name}:${e.kind}`),
			imports: importsList.map((i) => `${i.module}.${i.name}:${i.kind}`),
			hasMemoryExport,
			hasMemoryImport,
			manifestStatus,
			ok: sizeOk && magicOk && versionOk && valid && compileOk && instantiateOk !== false,
		};
		results.push(entry);
		byRel.set(relPath, entry);
	}

	if (manifest) {
		for (const key of Object.keys(manifest)) {
			if (!seenUrlKeys.has(key)) {
				manifestIssues.push({ type: 'orphan', urlKey: key, expected: manifest[key] });
			}
		}
	}

	return { results, byRel, manifestIssues };
}

function auditCoreContracts(byRel) {
	return CORE_ENGINE_CONTRACTS.map((contract) => {
		const entry = byRel.get(contract.file);
		if (!entry) {
			return { file: contract.file, ok: false, error: 'missing file', missingExports: contract.requiredExports, missingImports: contract.requiredImports };
		}
		const expNames = new Set(entry.exports.map((e) => e.split(':')[0]));
		const impNames = new Set(entry.imports.map((i) => i.split(':')[0]));
		const missingExports = contract.requiredExports.filter((e) => !expNames.has(e));
		const missingImports = contract.requiredImports.filter((i) => !impNames.has(i));
		return {
			file: contract.file,
			bytes: entry.bytes,
			exports: entry.exportCount,
			imports: entry.importCount,
			missingExports,
			missingImports,
			ok: entry.ok && missingExports.length === 0 && missingImports.length === 0,
		};
	});
}

function buildEditionMatrix(results, byRel) {
	return EDITION_SPECS.map((spec) => {
		const matched = new Map();
		const missingRequired = [];

		for (const reqFile of spec.requiredFiles ?? []) {
			const e = byRel.get(reqFile);
			if (!e) missingRequired.push(reqFile);
			else matched.set(e.relPath, e);
		}

		for (const reqDir of spec.requiredDirs ?? []) {
			const prefix = `${reqDir}/`;
			const dirEntries = results.filter((r) => r.relPath.startsWith(prefix));
			if (dirEntries.length === 0) missingRequired.push(`${reqDir}/*.wasm`);
			else for (const e of dirEntries) matched.set(e.relPath, e);
		}

		for (const glob of spec.optionalGlobs ?? []) {
			const prefix = glob.replace(/\*\.wasm$/, '');
			for (const e of results) {
				if (!e.relPath.includes('/') && e.relPath.startsWith(prefix)) matched.set(e.relPath, e);
			}
		}

		const items = Array.from(matched.values());
		const invalid = items.filter((i) => !i.ok).map((i) => i.relPath);
		const staleManifest = items.filter((i) => i.manifestStatus === 'stale' || i.manifestStatus === 'missing').map((i) => i.relPath);
		const instantiated = items.filter((i) => i.instantiateOk === true).length;
		const instantiateFailed = items.filter((i) => i.instantiateOk === false).map((i) => i.relPath);
		const ok = missingRequired.length === 0 && invalid.length === 0;

		return {
			id: spec.id,
			label: spec.label,
			wasmCount: items.length,
			validCount: items.filter((i) => i.valid && i.compileOk).length,
			zeroImportInstantiated: instantiated,
			missingRequired,
			invalid,
			instantiateFailed,
			staleManifest,
			totalBytes: items.reduce((s, i) => s + i.bytes, 0),
			status: ok ? (staleManifest.length > 0 ? 'WARN' : 'PASS') : 'FAIL',
		};
	});
}

function runSmokeTest(vibeboxBin, appsArg, keepPngs) {
	if (!vibeboxBin) {
		return { ok: false, skipped: false, error: 'vibebox binary not found', menu: null, results: [], cleanedPngs: 0 };
	}
	const proc = spawnSync(vibeboxBin, ['app', 'smoke-test', '--apps', appsArg], {
		encoding: 'utf8',
		cwd: REPO_ROOT,
		timeout: 180_000,
		maxBuffer: 32 * 1024 * 1024,
	});
	if (proc.error) {
		return { ok: false, skipped: false, error: proc.error.message, menu: null, results: [], cleanedPngs: 0 };
	}
	let data;
	try {
		data = JSON.parse(proc.stdout);
	} catch (err) {
		return {
			ok: false,
			skipped: false,
			error: `Failed to parse vibebox app smoke-test JSON (rc=${proc.status}): ${err.message}`,
			stderr: (proc.stderr || '').slice(0, 1000),
			menu: null,
			results: [],
			cleanedPngs: 0,
		};
	}

	let cleanedPngs = 0;
	const appResults = Array.isArray(data.results) ? data.results : [];
	if (!keepPngs) {
		for (const r of appResults) {
			if (r.screenshot_path && typeof r.screenshot_path === 'string' && existsSync(r.screenshot_path)) {
				try {
					unlinkSync(r.screenshot_path);
					cleanedPngs++;
				} catch {
					// Ignore cleanup errors for files already removed
				}
			}
		}
	}

	const summaryApps = appResults.map((r) => ({
		app_id: r.app_id,
		ok: Boolean(r.ok),
		error: r.error ?? null,
		instructions: r.instructions ?? 0,
		mips: r.mips ?? 0,
		elapsed_ms: r.elapsed_ms ?? 0,
		import_stats: r.import_stats ?? {},
		windows_count: Array.isArray(r.windows) ? r.windows.length : 0,
		framebuffer: r.framebuffer ?? null,
	}));

	const menu = data.menu ?? {};
	const ok = proc.status === 0 && Boolean(menu.ok) && summaryApps.every((a) => a.ok);
	return {
		ok,
		skipped: false,
		exitCode: proc.status,
		menu: {
			ok: Boolean(menu.ok),
			total_games: menu.total_games ?? 0,
			unique_icons: menu.unique_icons ?? 0,
			missing_icons: Array.isArray(menu.missing_icons) ? menu.missing_icons : [],
			duplicate_icons: Array.isArray(menu.duplicate_icons) ? menu.duplicate_icons : [],
		},
		results: summaryApps,
		cleanedPngs,
	};
}

function fmtBytes(n) {
	if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
	if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
	return `${n} B`;
}

function pad(s, w) {
	const str = String(s);
	return str.length >= w ? str : str + ' '.repeat(w - str.length);
}

function printReport(report) {
	console.log('=== vibeOS WASM & Kernel Compatibility Verification ===');
	console.log(`WASM root: ${report.wasmRoot}`);
	console.log(`Total .wasm files: ${report.summary.totalWasm}`);
	console.log(`Valid / compiled: ${report.summary.validWasm}/${report.summary.totalWasm}`);
	console.log(`Zero-import instantiated: ${report.summary.zeroImportInstantiated}/${report.summary.zeroImportTotal}`);
	console.log(`Size limit (< 25 MiB): ${report.summary.oversizedWasm === 0 ? 'PASS' : 'FAIL'} (largest: ${report.summary.largestFile} at ${fmtBytes(report.summary.largestBytes)})`);
	console.log(`Total WASM payload: ${fmtBytes(report.summary.totalBytes)}`);
	console.log(`Manifest integrity: ${report.manifest.issues.length === 0 ? 'PASS' : `WARN/FAIL (${report.manifest.issues.length} issue(s))`}`);
	if (report.manifest.issues.length > 0) {
		for (const issue of report.manifest.issues) {
			if (issue.type === 'stale') {
				console.log(`  - STALE: ${issue.urlKey} (manifest=${issue.expected}, disk=${issue.actual})`);
			} else if (issue.type === 'missing') {
				console.log(`  - MISSING_IN_MANIFEST: ${issue.urlKey} (disk=${issue.actual})`);
			} else {
				console.log(`  - ORPHAN_IN_MANIFEST: ${issue.urlKey} (manifest=${issue.expected})`);
			}
		}
	}

	console.log('\n--- Core Engine ABI Audit ---');
	console.log(`${pad('FILE', 24)} ${pad('STATUS', 8)} ${pad('SIZE', 11)} ${pad('EXP', 5)} ${pad('IMP', 5)} NOTES`);
	for (const c of report.coreContracts) {
		const notes = c.ok
			? 'OK'
			: [
				c.error ? c.error : '',
				c.missingExports?.length ? `missing exports: ${c.missingExports.join(',')}` : '',
				c.missingImports?.length ? `missing imports: ${c.missingImports.join(',')}` : '',
			].filter(Boolean).join('; ');
		console.log(`${pad(c.file, 24)} ${pad(c.ok ? 'PASS' : 'FAIL', 8)} ${pad(fmtBytes(c.bytes ?? 0), 11)} ${pad(c.exports ?? 0, 5)} ${pad(c.imports ?? 0, 5)} ${notes}`);
	}

	console.log('\n--- Edition Compatibility Matrix ---');
	console.log(`${pad('EDITION', 12)} ${pad('STATUS', 8)} ${pad('WASM', 6)} ${pad('VALID', 6)} ${pad('INST0', 6)} ${pad('SIZE', 11)} NOTES`);
	for (const row of report.editions) {
		const notes = [];
		if (row.missingRequired.length > 0) notes.push(`missing=${row.missingRequired.join(',')}`);
		if (row.invalid.length > 0) notes.push(`invalid=${row.invalid.join(',')}`);
		if (row.staleManifest.length > 0) notes.push(`stale_manifest=${row.staleManifest.length}`);
		console.log(
			`${pad(row.id, 12)} ${pad(row.status, 8)} ${pad(row.wasmCount, 6)} ${pad(row.validCount, 6)} ${pad(row.zeroImportInstantiated, 6)} ${pad(fmtBytes(row.totalBytes), 11)} ${notes.join('; ') || 'OK'}`,
		);
	}

	console.log('\n--- Real App Smoke-Test (X86HleKernel) ---');
	if (report.smoke.skipped) {
		console.log('SKIPPED (--skip-smoke)');
	} else if (report.smoke.error) {
		console.log(`FAIL: ${report.smoke.error}`);
	} else {
		const m = report.smoke.menu;
		console.log(`verify-menu: ${m.ok ? 'PASS' : 'FAIL'} (games=${m.total_games}, unique_icons=${m.unique_icons}, missing=${m.missing_icons.length}, dup=${m.duplicate_icons.length})`);
		console.log(`${pad('APP ID', 18)} ${pad('STATUS', 8)} ${pad('INSNS', 12)} ${pad('MIPS', 7)} ${pad('WIN', 4)} ${pad('FB', 10)} IMPORT(G/M/H/S/U)`);
		for (const a of report.smoke.results) {
			const imp = a.import_stats ?? {};
			const impStr = `${imp.guest ?? 0}/${imp.guestMissing ?? 0}/${imp.hle ?? 0}/${imp.stub ?? 0}/${imp.unknownDll ?? 0}`;
			const fb = a.framebuffer ? `${a.framebuffer.width}x${a.framebuffer.height}` : '-';
			console.log(`${pad(a.app_id, 18)} ${pad(a.ok ? 'PASS' : 'FAIL', 8)} ${pad(a.instructions, 12)} ${pad(a.mips, 7)} ${pad(a.windows_count, 4)} ${pad(fb, 10)} ${impStr}${a.error ? ` err=${a.error}` : ''}`);
		}
		if (report.smoke.cleanedPngs > 0) {
			console.log(`Cleaned ${report.smoke.cleanedPngs} ephemeral screenshot(s).`);
		}
	}

	const failures = report.wasmFailures;
	if (failures.length > 0) {
		console.log('\n--- Failed WASM Modules ---');
		for (const f of failures) {
			console.log(`  - ${f.relPath}: sizeOk=${f.sizeOk} magicOk=${f.magicOk} versionOk=${f.versionOk} valid=${f.valid} compileOk=${f.compileOk} instantiateOk=${f.instantiateOk} ${f.compileError ?? f.instantiateError ?? ''}`);
		}
	}

	console.log(`\nOVERALL: ${report.overallOk ? 'PASS' : 'FAIL'}`);
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		console.log('Usage: node tooling/verify-wasm-kernel-compat.mjs [--json] [--skip-smoke] [--keep-pngs] [--apps A,B|all]');
		return;
	}

	const manifest = existsSync(MANIFEST_PATH)
		? JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
		: null;

	const { results, byRel, manifestIssues } = auditAllWasmFiles(manifest);
	const coreContracts = auditCoreContracts(byRel);
	const editions = buildEditionMatrix(results, byRel);

	const vibeboxBin = opts.skipSmoke ? null : resolveVibeboxBin();
	const smoke = opts.skipSmoke
		? { ok: true, skipped: true, menu: null, results: [], cleanedPngs: 0 }
		: runSmokeTest(vibeboxBin, opts.apps, opts.keepPngs);

	const wasmFailures = results.filter((r) => !r.ok);
	const zeroImportItems = results.filter((r) => r.importCount === 0);
	const largest = results.reduce((best, r) => (r.bytes > (best?.bytes ?? -1) ? r : best), null);
	const oversized = results.filter((r) => !r.sizeOk).length;
	const coreOk = coreContracts.every((c) => c.ok);
	const editionsOk = editions.every((e) => e.status !== 'FAIL');
	const overallOk = wasmFailures.length === 0 && oversized === 0 && coreOk && editionsOk && smoke.ok;

	const report = {
		wasmRoot: relative(REPO_ROOT, WASM_ROOT),
		summary: {
			totalWasm: results.length,
			validWasm: results.filter((r) => r.valid && r.compileOk).length,
			invalidWasm: wasmFailures.length,
			oversizedWasm: oversized,
			zeroImportTotal: zeroImportItems.length,
			zeroImportInstantiated: zeroImportItems.filter((r) => r.instantiateOk === true).length,
			largestFile: largest?.relPath ?? null,
			largestBytes: largest?.bytes ?? 0,
			totalBytes: results.reduce((s, r) => s + r.bytes, 0),
		},
		manifest: {
			present: manifest !== null,
			entries: manifest ? Object.keys(manifest).length : 0,
			issues: manifestIssues,
		},
		coreContracts,
		editions,
		smoke,
		wasmFailures: wasmFailures.map(({ exports: _e, imports: _i, ...rest }) => rest),
		overallOk,
	};

	if (opts.json) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		printReport(report);
	}

	if (!overallOk) process.exitCode = 1;
}

main();
