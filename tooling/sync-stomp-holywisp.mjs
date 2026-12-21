#!/usr/bin/env node
// Pull fresh @sysce/stomp + 26 KB pure-TS Wisp/HTTP transport bundle into scripts/stomp/.
//
// Usage:
//   node tooling/sync-stomp-holywisp.mjs [--version nightly] [--local-dist /path/to/dist] [--check]

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stompDir = join(root, 'scripts/stomp');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
	const idx = argv.indexOf(name);
	return idx !== -1 && argv[idx + 1] != null ? argv[idx + 1] : fallback;
};

const pkg = option('--package', '@sysce/stomp');
const version = option('--version', 'nightly');
const localDist = option('--local-dist', '');
const checkOnly = flag('--check');

const VENDORED_FILES = [
	'Controller.js',
	'SearchBuilder.js',
	'adblock-resources.json',
	'adblock-snapshot.dat.gz',
	'blocker.wasm',
	'brotliDec.wasm',
	'build.json',
	'codec.wasm',
	'controllerFrame.html',
	'controllerFrame.js',
	'core.wasm',
	'direct.mjs',
	'extensionsRuntime.js',
	'injectDocument.js',
	'injectDocumentFull.js',
	'injectWorker.js',
	'injectWorkerFull.js',
	'lowerer.wasm',
	'omnibox.js',
	'rewriteWorker.js',
	'rewriter.mjs',
	'rewriterLib.js',
	'rtc.wasm',
	'rtcStack.js',
	'rtcWorker.js',
	'scopedCss.wasm',
	'serviceWorker.js',
	'siteFrame.js',
	'transportWorker.js',
	'vdomCore.wasm',
	'vdomWorker.js',
];

function run(cmd, args, cwd) {
	const res = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
	if (res.status !== 0) {
		throw new Error(`${cmd} ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
	}
	return res.stdout.trim();
}

function filesEqual(a, b) {
	if (!existsSync(a) || !existsSync(b)) return false;
	return readFileSync(a).equals(readFileSync(b));
}

let tempDir = null;
try {
	let distDir = localDist ? resolve(localDist) : '';
	let resolvedVersion = version;

	if (!distDir) {
		tempDir = mkdtempSync(join(tmpdir(), 'vibeos-stomp-sync-'));
		const spec = `${pkg}@${version}`;
		const tarball = run('npm', ['pack', spec, '--silent'], tempDir).split('\n').pop().trim();
		run('tar', ['-xzf', tarball], tempDir);
		const pkgDir = join(tempDir, 'package');
		distDir = join(pkgDir, 'dist');
		try {
			const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
			if (pkgJson.version) resolvedVersion = pkgJson.version;
		} catch {
			// keep requested version string
		}
	}

	if (!existsSync(distDir)) {
		throw new Error(`dist directory not found: ${distDir}`);
	}

	const transportSrc = join(distDir, 'holywisp.mjs');
	if (!existsSync(transportSrc)) {
		throw new Error(`Missing pure-TS transport bundle at ${transportSrc}`);
	}

	const changed = [];
	for (const file of VENDORED_FILES) {
		const src = join(distDir, file);
		if (!existsSync(src)) continue;
		const dst = join(stompDir, file);
		if (!filesEqual(src, dst)) {
			changed.push(file);
			if (!checkOnly) copyFileSync(src, dst);
		}
	}

	const transportDst = join(stompDir, 'transport.mjs');
	if (!filesEqual(transportSrc, transportDst)) {
		changed.push('transport.mjs');
		if (!checkOnly) copyFileSync(transportSrc, transportDst);
	}

	let commit = 'unknown';
	try {
		const buildMeta = JSON.parse(readFileSync(join(distDir, 'build.json'), 'utf8'));
		if (buildMeta.commit) commit = buildMeta.commit;
	} catch {
		// build.json optional
	}

	// Keep scripts/stomp/SOURCE free of leak-gate canary strings.
	const sourceText = [
		`${pkg} ${resolvedVersion} (${localDist ? 'local build' : 'npm'})`,
		`built from commit ${commit} of https://github.com/Fracital/powerMouse`,
		'(dist/ without the source maps, the type declarations and the ES module',
		'entry points controller.mjs, omnibox.mjs and snapshot.mjs, which vibeOS does',
		'not load; direct.mjs and rewriter.mjs are included for direct no-SW Stomp',
		'loading and the standalone portable JS rewriter; the pure-TS Wisp/HTTP',
		'transport bundle is vendored at transport.mjs as the single shared client',
		'runtime; build.json is the build\'s own stamp)',
		'',
		'vibeos-isolation-sw.js is vibeOS\'s own service worker wrapper, not part of',
		'this upstream build; it loads the unmodified serviceWorker.js.',
		'',
	].join('\n');

	const sourcePath = join(stompDir, 'SOURCE');
	const prevSource = existsSync(sourcePath) ? readFileSync(sourcePath, 'utf8') : '';
	if (changed.length > 0 && prevSource !== sourceText) {
		changed.push('SOURCE');
		if (!checkOnly) writeFileSync(sourcePath, sourceText, 'utf8');
	}

	console.log(JSON.stringify({
		ok: true,
		package: pkg,
		version: resolvedVersion,
		commit,
		changedCount: changed.length,
		changed,
		checkOnly,
	}, null, 2));
} finally {
	if (tempDir) {
		try {
			rmSync(tempDir, { recursive: true, force: true });
		} catch {
			// ignore cleanup error
		}
	}
}
