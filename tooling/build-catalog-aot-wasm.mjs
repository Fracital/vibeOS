#!/usr/bin/env node
// Ahead-of-time (AOT) x86-32 -> WebAssembly pre-compiler for every x86-32 EXE and DLL
// in edge:/srv/static/pages.eli.gift/vibedos/catalogs/programs/*.vpack.br.
//
// Usage:
//   node tooling/build-catalog-aot-wasm.mjs [--host edge] [--workers 12] [--keep-tmp]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { registerHooks } from 'node:module';
import os from 'node:os';

const REMOTE_HOST = getArg('--host', 'edge');
const REMOTE_CATALOG_DIR = getArg('--remote-dir', '/srv/static/pages.eli.gift/vibedos/catalogs');
const BASE_URL = getArg('--base-url', 'https://pages.eli.gift/vibedos/catalogs/aot').replace(/\/+$/, '');
const KEEP_TMP = process.argv.includes('--keep-tmp');
const WORKER_COUNT = Math.max(1, Math.min(16, Number(getArg('--workers', String(Math.min(12, os.cpus().length)))) || 8));
const LOCAL_INDEX_OUT = resolve('/home/dev/src/vibeos/public/catalogs/aot-index.json.br');

function getArg(flag, fallback) {
	const idx = process.argv.indexOf(flag);
	return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

if (!isMainThread) {
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
				return next(specifier + '.ts', context);
			}
			return next(specifier, context);
		},
	});

	const { compilePeToAotWasm } = await import('../src/nt/x86hle/aotWasmCompiler.ts');
	const { tasks, programsDir, outDir, baseUrl } = workerData;

	const results = [];
	for (const pack of tasks) {
		const packPath = join(programsDir, `${pack.id}.vpack.br`);
		if (!existsSync(packPath)) continue;
		const packBuf = brotliDecompressSync(readFileSync(packPath));

		for (const v of pack.versions) {
			const peBytes = packBuf.subarray(v.packOffset, v.packOffset + v.size);
			let compiled = null;
			try {
				compiled = compilePeToAotWasm(peBytes);
			} catch (err) {
				results.push({
					kind: 'error',
					programId: pack.id,
					name: pack.name,
					sha256: v.sha256,
					error: err instanceof Error ? err.message : String(err),
				});
				continue;
			}
			if (!compiled) {
				results.push({
					kind: 'skipped',
					programId: pack.id,
					name: pack.name,
					sha256: v.sha256,
					arch: v.arch,
				});
				continue;
			}

			const valid = WebAssembly.validate(compiled.wasmBytes);
			if (!valid) {
				results.push({
					kind: 'invalid',
					programId: pack.id,
					name: pack.name,
					sha256: v.sha256,
					blockCount: compiled.blockCount,
				});
				continue;
			}

			const compressed = brotliCompressSync(compiled.wasmBytes, {
				params: {
					[zlibConstants.BROTLI_PARAM_QUALITY]: 9,
					[zlibConstants.BROTLI_PARAM_LGWIN]: 22,
				},
			});
			const fileName = `${v.sha256}.wasm.br`;
			writeFileSync(join(outDir, fileName), compressed);

			results.push({
				kind: 'ok',
				entry: {
					sha256: v.sha256,
					programId: pack.id,
					name: pack.name,
					url: `${baseUrl}/${fileName}`,
					blockCount: compiled.blockCount,
					totalInsns: compiled.totalInsns,
					wasmBytes: compiled.wasmBytes.byteLength,
					compressedBytes: compressed.byteLength,
					preferredImageBase: compiled.preferredImageBase,
					hasRelocs: compiled.hasRelocs,
				},
			});
		}
	}

	parentPort.postMessage(results);
	process.exit(0);
}

// --- Main thread ---

const tStart = performance.now();
const tmpRoot = `/tmp/vibeos-aot-build-${process.pid}`;
const programsDir = join(tmpRoot, 'programs');
const outDir = join(tmpRoot, 'aot');
mkdirSync(programsDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

try {
	console.log(`[aot-build] Syncing catalog index and .vpack.br packs from ${REMOTE_HOST}:${REMOTE_CATALOG_DIR}...`);
	execFileSync('rsync', [
		'-az',
		`${REMOTE_HOST}:${REMOTE_CATALOG_DIR}/index.json`,
		join(tmpRoot, 'index.json'),
	], { stdio: 'inherit' });
	execFileSync('rsync', [
		'-az',
		`${REMOTE_HOST}:${REMOTE_CATALOG_DIR}/programs/`,
		`${programsDir}/`,
	], { stdio: 'inherit' });

	const catalog = JSON.parse(readFileSync(join(tmpRoot, 'index.json'), 'utf8'));
	const programs = Object.values(catalog.programs || {});

	// Deduplicate versions by sha256 across all packs; keep only x86 candidates (plus verify PE header inside compiler)
	const seenSha = new Set();
	const packTasks = [];
	let totalVersions = 0;
	let skippedNonX86 = 0;

	for (const pack of programs) {
		const versions = [];
		for (const v of pack.versions || []) {
			totalVersions++;
			if (!v.sha256 || seenSha.has(v.sha256)) continue;
			if (v.arch && v.arch !== 'x86') {
				skippedNonX86++;
				continue;
			}
			seenSha.add(v.sha256);
			versions.push(v);
		}
		if (versions.length > 0) {
			packTasks.push({ id: pack.id, name: pack.name, versions });
		}
	}

	// Sort largest packs first for even worker load balancing
	packTasks.sort((a, b) => {
		const sa = a.versions.reduce((acc, v) => acc + (v.size || 0), 0);
		const sb = b.versions.reduce((acc, v) => acc + (v.size || 0), 0);
		return sb - sa;
	});

	console.log(
		`[aot-build] Compiling ${seenSha.size} unique x86-32 binaries across ${packTasks.length}/${programs.length} packs ` +
		`(skipped ${skippedNonX86} non-x86 versions) using ${WORKER_COUNT} workers...`,
	);

	// Round-robin distribute packs across workers
	const buckets = Array.from({ length: WORKER_COUNT }, () => []);
	for (let i = 0; i < packTasks.length; i++) {
		buckets[i % WORKER_COUNT].push(packTasks[i]);
	}

	const workerPromises = buckets
		.filter((b) => b.length > 0)
		.map((tasks) => new Promise((resolvePromise, rejectPromise) => {
			const w = new Worker(new URL(import.meta.url), {
				workerData: { tasks, programsDir, outDir, baseUrl: BASE_URL },
			});
			let msg = [];
			w.on('message', (data) => { msg = data; });
			w.on('error', rejectPromise);
			w.on('exit', (code) => {
				if (code !== 0) rejectPromise(new Error(`Worker exited with code ${code}`));
				else resolvePromise(msg);
			});
		}));

	const allResults = (await Promise.all(workerPromises)).flat();

	const modules = {};
	const compiledPrograms = new Set();
	let totalBlocks = 0;
	let totalInsns = 0;
	let totalWasmBytes = 0;
	let totalCompressedBytes = 0;
	let invalidCount = 0;
	let errorCount = 0;
	let skippedEmpty = 0;

	for (const r of allResults) {
		if (r.kind === 'ok') {
			const e = r.entry;
			modules[e.sha256] = e;
			compiledPrograms.add(e.programId);
			totalBlocks += e.blockCount;
			totalInsns += e.totalInsns;
			totalWasmBytes += e.wasmBytes;
			totalCompressedBytes += e.compressedBytes;
		} else if (r.kind === 'invalid') {
			invalidCount++;
			console.error(`[aot-build] INVALID WASM: ${r.programId} (${r.name}) ${r.sha256}`);
		} else if (r.kind === 'error') {
			errorCount++;
			console.error(`[aot-build] ERROR: ${r.programId} (${r.name}) ${r.sha256}: ${r.error}`);
		} else if (r.kind === 'skipped') {
			skippedEmpty++;
		}
	}

	const moduleCount = Object.keys(modules).length;
	const validPct = moduleCount + invalidCount > 0
		? ((moduleCount / (moduleCount + invalidCount)) * 100).toFixed(2)
		: '0.00';

	const aotIndex = {
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		baseUrl: BASE_URL,
		summary: {
			totalModules: moduleCount,
			totalPrograms: compiledPrograms.size,
			totalBlocks,
			totalInsns,
			totalWasmBytes,
			totalCompressedBytes,
		},
		modules,
	};

	const indexJsonStr = JSON.stringify(aotIndex);
	const indexBr = brotliCompressSync(Buffer.from(indexJsonStr, 'utf8'), {
		params: {
			[zlibConstants.BROTLI_PARAM_QUALITY]: 9,
			[zlibConstants.BROTLI_PARAM_LGWIN]: 22,
		},
	});

	writeFileSync(join(outDir, 'index.json'), indexJsonStr);
	writeFileSync(join(outDir, 'index.json.br'), indexBr);

	if (indexBr.byteLength < 200 * 1024) {
		mkdirSync(resolve('/home/dev/src/vibeos/public/catalogs'), { recursive: true });
		writeFileSync(LOCAL_INDEX_OUT, indexBr);
		console.log(`[aot-build] Wrote compact local index ${LOCAL_INDEX_OUT} (${indexBr.byteLength} bytes)`);
	} else {
		console.log(`[aot-build] Index .br is ${indexBr.byteLength} bytes (>= 200 KB), skipping local public copy`);
	}

	console.log(`[aot-build] Uploading ${moduleCount} .wasm.br modules + index to ${REMOTE_HOST}:${REMOTE_CATALOG_DIR}/aot/...`);
	execFileSync('ssh', [REMOTE_HOST, `mkdir -p ${REMOTE_CATALOG_DIR}/aot`], { stdio: 'inherit' });
	execFileSync('rsync', [
		'-az',
		'--delete',
		`${outDir}/`,
		`${REMOTE_HOST}:${REMOTE_CATALOG_DIR}/aot/`,
	], { stdio: 'inherit' });
	execFileSync('ssh', [REMOTE_HOST, `chmod -R a+rX ${REMOTE_CATALOG_DIR}/aot`], { stdio: 'inherit' });

	// Verify live HTTP 200 + CORS
	console.log(`[aot-build] Verifying live HTTP 200 + CORS on ${BASE_URL}/index.json...`);
	const idxRes = await fetch(`${BASE_URL}/index.json`);
	if (idxRes.status !== 200) {
		throw new Error(`Expected HTTP 200 on ${BASE_URL}/index.json, got ${idxRes.status}`);
	}
	const corsHeader = idxRes.headers.get('access-control-allow-origin') || '(none)';
	const sampleEntry = Object.values(modules).find((m) => m.programId === 'calc' || m.programId === 'notepad') || Object.values(modules)[0];
	let sampleStatus = 'n/a';
	if (sampleEntry) {
		const sRes = await fetch(sampleEntry.url, { method: 'HEAD' });
		sampleStatus = `${sRes.status} (${sampleEntry.programId})`;
	}

	const elapsedSec = ((performance.now() - tStart) / 1000).toFixed(2);
	console.log('\n=== AOT WASM CATALOG BUILD SUMMARY ===');
	console.log(`Elapsed:               ${elapsedSec} s`);
	console.log(`Total catalog packs:   ${programs.length} (total versions: ${totalVersions})`);
	console.log(`Compiled x86-32 packs: ${compiledPrograms.size}`);
	console.log(`Compiled AOT modules:  ${moduleCount}`);
	console.log(`Skipped non-x86:       ${skippedNonX86}`);
	console.log(`Skipped empty/non-PE:  ${skippedEmpty}`);
	console.log(`Validation failures:   ${invalidCount}`);
	console.log(`Compile errors:        ${errorCount}`);
	console.log(`Valid WASM %:          ${validPct}%`);
	console.log(`Total basic blocks:    ${totalBlocks.toLocaleString()}`);
	console.log(`Total x86 insns:       ${totalInsns.toLocaleString()}`);
	console.log(`Total raw .wasm:       ${(totalWasmBytes / (1024 * 1024)).toFixed(2)} MiB`);
	console.log(`Total .wasm.br (q=9):  ${(totalCompressedBytes / (1024 * 1024)).toFixed(2)} MiB (${(totalWasmBytes / Math.max(1, totalCompressedBytes)).toFixed(2)}x ratio)`);
	console.log(`index.json / .br:      ${indexJsonStr.length} B / ${indexBr.byteLength} B`);
	console.log(`Live HTTP index.json:  ${idxRes.status} | CORS: ${corsHeader}`);
	console.log(`Live HTTP sample:      ${sampleStatus}`);

	if (invalidCount > 0) {
		process.exitCode = 1;
	}
} finally {
	if (!KEEP_TMP) {
		rmSync(tmpRoot, { recursive: true, force: true });
	}
}
