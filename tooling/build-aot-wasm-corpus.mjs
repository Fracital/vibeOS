#!/usr/bin/env node
// Full-reachability AOT build: compiles every x86-32 PE (.exe, .dll and the other code
// extensions) that the vibeOS catalogs ship (portable apps, program packs and bundled games)
// into the same "vibeos.aot.v1" WebAssembly modules tooling/build-catalog-aot-wasm.mjs makes,
// with relocation-seeded discovery on (compilePeToAotWasm relocSeeds) and a block cap high
// enough for the largest DLLs, so blocks reached only through vtables and callbacks are
// compiled too. Input is the census corpus (~/.cache/vibeos-census/corpus, made by
// tooling/census/build-corpus.mjs); nothing is uploaded: modules and index.json land in --out,
// keyed by binary SHA-256 like the edge catalog, for measurement before the coordinator ships.
//
// Binaries with more than --part-blocks blocks are split into several modules over contiguous
// RVA ranges, named <sha256>.<n>.wasm.br; smaller ones stay <sha256>.wasm.br. Besides the full
// index.json, the build writes shards/<first two hex digits>.json.br (the per-binary lookup the
// loader fetches, see src/nt/x86hle/aotWasmLoader.ts) with each module's parts and RVA ranges.
// With --only, entries for the other binaries are kept from the existing index.json.
//
// Usage:
//   node tooling/build-aot-wasm-corpus.mjs [--corpus=~/.cache/vibeos-census/corpus]
//     [--out=~/.cache/vibeos-aot-full] [--workers=12] [--max-blocks=1048576]
//     [--part-blocks=65536] [--limit=N] [--only=sha,sha] [--no-reloc-seeds]
//   node tooling/build-aot-wasm-corpus.mjs --shards-only     rewrite shards/ from index.json
//   node tooling/build-aot-wasm-corpus.mjs --missing         print shas not yet in index.json
//   node tooling/build-aot-wasm-corpus.mjs --upload [--host=edge] [--dry-run]
//       rsync modules and shards to the edge catalog (no --delete: the 629 modules built by
//       tooling/build-catalog-aot-wasm.mjs stay), shards after modules and shards-manifest.json
//       last, so no shard names a missing file and no client asks for a shard before all exist

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { registerHooks } from 'node:module';
import { brotliCompressSync, constants as zc } from 'node:zlib';

const arg = (name, fallback) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const expandHome = (p) => p.replace(/^~/, homedir());
const CATALOG_SOURCES = new Set(['apps', 'programs', 'games']);
const CODE_EXT = /\.(exe|dll|ocx|cpl|drv|scr|ax|acm|bpl|tsp|ime|flt|cnv|ds|tlb)$/i;

if (!isMainThread) {
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
			return next(specifier, context);
		},
	});
	const { compilePeToAotWasm } = await import('../src/nt/x86hle/aotWasmCompiler.ts');
	const { tasks, corpus, outDir, maxBlocks, relocSeeds, partBlocks } = workerData;
	for (const t of tasks) {
		const blob = join(corpus, 'blobs', t.sha256.slice(0, 2), `${t.sha256}.zst`);
		let res;
		try {
			const pe = new Uint8Array(execFileSync('zstd', ['-dcq', blob], { maxBuffer: 1 << 30 }));
			const t0 = performance.now();
			const compiled = compilePeToAotWasm(pe, { maxBlocks, relocSeeds, partBlocks });
			const ms = performance.now() - t0;
			const pieces = compiled?.parts ?? (compiled ? [compiled] : []);
			if (!compiled) {
				res = { kind: 'skipped', ...t };
			} else if (!pieces.every((p) => WebAssembly.validate(p.wasmBytes))) {
				res = { kind: 'invalid', ...t, blockCount: compiled.blockCount };
			} else {
				const parts = pieces.map((p, n) => {
					const url = compiled.parts ? `${t.sha256}.${n}.wasm.br` : `${t.sha256}.wasm.br`;
					const br = brotliCompressSync(p.wasmBytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 9, [zc.BROTLI_PARAM_LGWIN]: 22 } });
					writeFileSync(join(outDir, url), br);
					return { part: n, url, rvaStart: p.codeRvaStart, rvaEnd: p.codeRvaEnd, blocks: p.blockCount, insns: p.totalInsns, wasmBytes: p.wasmBytes.byteLength, compressedBytes: br.byteLength };
				});
				// a binary that used to be one module leaves no stale <sha>.wasm.br behind, and
				// the other way round
				for (const f of readdirSync(outDir)) {
					if (f.startsWith(t.sha256) && f.endsWith('.wasm.br') && !parts.some((p) => p.url === f)) rmSync(join(outDir, f));
				}
				res = {
					kind: 'ok',
					entry: {
						sha256: t.sha256,
						programId: t.programId,
						name: t.name,
						url: parts[0].url,
						parts,
						blockCount: compiled.blockCount,
						totalInsns: compiled.totalInsns,
						wasmBytes: parts.reduce((a, p) => a + p.wasmBytes, 0),
						compressedBytes: parts.reduce((a, p) => a + p.compressedBytes, 0),
						preferredImageBase: compiled.preferredImageBase,
						hasRelocs: compiled.hasRelocs,
						relocCandidates: compiled.relocCandidates,
						relocCandidatesKept: compiled.relocCandidatesKept,
						compileMs: Math.round(ms),
					},
				};
			}
		} catch (err) {
			res = { kind: 'error', ...t, error: String(err?.message ?? err).slice(0, 200) };
		}
		parentPort.postMessage(res);
	}
	process.exit(0);
}

const corpus = resolve(expandHome(arg('corpus', '~/.cache/vibeos-census/corpus')));
const outDir = resolve(expandHome(arg('out', '~/.cache/vibeos-aot-full')));
const workers = Math.max(1, Number(arg('workers', String(Math.min(12, cpus().length)))));
const maxBlocks = Number(arg('max-blocks', '1048576'));
const partBlocks = Number(arg('part-blocks', '65536'));

// Shards: one small file per first byte of the sha256, so the loader fetches only the entries
// of binaries it maps instead of the whole index (index.json is several MB for 2,587 modules).
function writeShards(index) {
	const dir = join(outDir, 'shards');
	mkdirSync(dir, { recursive: true });
	const byPrefix = new Map();
	for (const e of Object.values(index.modules)) {
		const k = e.sha256.slice(0, 2);
		if (!byPrefix.has(k)) byPrefix.set(k, {});
		const parts = e.parts ?? [{ part: 0, url: e.url, rvaStart: 0, rvaEnd: 0xffffffff, blocks: e.blockCount, insns: e.totalInsns, wasmBytes: e.wasmBytes, compressedBytes: e.compressedBytes }];
		byPrefix.get(k)[e.sha256] = { name: e.name, programId: e.programId, blockCount: e.blockCount, preferredImageBase: e.preferredImageBase, hasRelocs: e.hasRelocs, parts };
	}
	let bytes = 0;
	for (const f of readdirSync(dir)) rmSync(join(dir, f));
	for (const [k, modules] of byPrefix) {
		const br = brotliCompressSync(Buffer.from(JSON.stringify({ schemaVersion: 2, modules })), { params: { [zc.BROTLI_PARAM_QUALITY]: 11 } });
		writeFileSync(join(dir, `${k}.json.br`), br);
		bytes += br.byteLength;
	}
	// uploaded last: the loader requests no shard until this exists, and the stamp versions the
	// shard URLs in its cache
	writeFileSync(join(outDir, 'shards-manifest.json'), JSON.stringify({ stamp: new Date().toISOString(), prefixes: [...byPrefix.keys()].sort() }));
	console.log(`[aot-corpus] ${byPrefix.size} shards, ${(bytes / 1024).toFixed(0)} KiB, largest prefix ${Math.max(...[...byPrefix.values()].map((m) => Object.keys(m).length))} binaries`);
}

if (process.argv.includes('--shards-only')) {
	writeShards(JSON.parse(readFileSync(join(outDir, 'index.json'), 'utf8')));
	process.exit(0);
}

if (process.argv.includes('--upload')) {
	const host = arg('host', 'edge');
	const dest = `${host}:/srv/static/pages.eli.gift/vibedos/catalogs/aot/`;
	const dry = process.argv.includes('--dry-run') ? ['--dry-run'] : [];
	// modules first, then shards and index.json, so a client never reads a shard naming a
	// module that is not on the edge yet; never --delete (other builds share the directory)
	const steps = [
		['-a', '--info=stats1', ...dry, '--include=*.wasm.br', '--exclude=*', `${outDir}/`, dest],
		['-a', '--info=stats1', ...dry, `${outDir}/shards`, dest],
		['-a', '--info=stats1', ...dry, `${outDir}/index.json`, `${dest}index-full.json`],
		['-a', '--info=stats1', ...dry, `${outDir}/shards-manifest.json`, dest],
	];
	for (const a of steps) {
		console.log(`rsync ${a.join(' ')}`);
		const r = spawnSync('rsync', a, { stdio: 'inherit' });
		if (r.status !== 0) process.exit(r.status ?? 1);
	}
	process.exit(0);
}
const limit = Number(arg('limit', '0'));
const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;
const relocSeeds = !process.argv.includes('--no-reloc-seeds');
mkdirSync(outDir, { recursive: true });

// one task per distinct binary, named after its first catalog origin
const tasks = new Map();
const manifest = readFileSync(join(corpus, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
for (const r of manifest) {
	if (!CATALOG_SOURCES.has(r.source) || !CODE_EXT.test(r.path) || tasks.has(r.sha256)) continue;
	const name = r.path.split('/').pop();
	tasks.set(r.sha256, { sha256: r.sha256, size: r.size, programId: r.app ?? r.program ?? r.source, name, path: r.path, os: r.os });
}

// Catalog packages ship only an app's private DLLs; the HLE loader fetches the real system
// DLLs it does not implement (MFC42, ATL, riched32, ...) from the session OS's catalog and
// runs them as guest code (src/nt/x86hle/importPrefetch.ts wantsRealImportDll). WordPad runs
// 99% of its start-up in MFC42.DLL. So the build adds, per OS, the disk-image copy of every
// real-import DLL in the static import closure of the catalog binaries.
{
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
			return next(specifier, context);
		},
	});
	const { parsePeImage } = await import('../src/nt/pe.ts');
	const { wantsRealImportDll } = await import('../src/nt/x86hle/importPrefetch.ts');
	const diskByOsName = new Map();
	for (const r of manifest) {
		if (!r.source.startsWith('disk:') || !CODE_EXT.test(r.path)) continue;
		const key = `${r.os}|${r.path.split('/').pop().toLowerCase()}`;
		if (!diskByOsName.has(key)) diskByOsName.set(key, r);
	}
	const importsOf = (sha) => {
		try {
			const pe = new Uint8Array(execFileSync('zstd', ['-dcq', join(corpus, 'blobs', sha.slice(0, 2), `${sha}.zst`)], { maxBuffer: 1 << 30 }));
			return parsePeImage(pe).imports.map((i) => i.dllName.toLowerCase());
		} catch {
			return [];
		}
	};
	let queue = [...tasks.values()].filter((t) => t.os);
	let added = 0;
	const seen = new Set();
	while (queue.length > 0) {
		const next = [];
		for (const t of queue) {
			for (const dll of importsOf(t.sha256)) {
				if (!wantsRealImportDll(dll)) continue;
				const file = dll.includes('.') ? dll : `${dll}.dll`;
				const key = `${t.os}|${file}`;
				if (seen.has(key)) continue;
				seen.add(key);
				const r = diskByOsName.get(key);
				if (!r || tasks.has(r.sha256)) continue;
				const task = { sha256: r.sha256, size: r.size, programId: `os-${r.os}`, name: r.path.split('/').pop(), path: r.path, os: r.os };
				tasks.set(r.sha256, task);
				next.push(task);
				added++;
			}
		}
		queue = next;
	}
	console.log(`[aot-corpus] import closure: ${added} real system DLLs from the OS images`);
}
if (only) for (const sha of [...tasks.keys()]) if (!only.has(sha)) tasks.delete(sha);
if (process.argv.includes('--missing')) {
	// shas the import closure added that the current index does not have yet
	const have = existsSync(join(outDir, 'index.json')) ? JSON.parse(readFileSync(join(outDir, 'index.json'), 'utf8')).modules : {};
	console.log([...tasks.keys()].filter((k) => !have[k]).join(','));
	process.exit(0);
}
let list = [...tasks.values()].sort((a, b) => b.size - a.size);
if (limit > 0) list = list.slice(0, limit);
console.log(`[aot-corpus] ${list.length} catalog code files, ${workers} workers, max ${maxBlocks} blocks, parts of ${partBlocks}, reloc seeds ${relocSeeds ? 'on' : 'off'} -> ${outDir}`);

const t0 = performance.now();
const buckets = Array.from({ length: workers }, () => []);
list.forEach((t, i) => buckets[i % workers].push(t));
const results = [];
let done = 0;
await Promise.all(
	buckets
		.filter((b) => b.length)
		.map(
			(b) =>
				new Promise((res, rej) => {
					// a large DLL's block table and wasm image need a few hundred MB per worker
					const w = new Worker(new URL(import.meta.url), {
						workerData: { tasks: b, corpus, outDir, maxBlocks, relocSeeds, partBlocks },
						resourceLimits: { maxOldGenerationSizeMb: 3072 },
					});
					w.on('message', (m) => {
						results.push(m);
						if (++done % 200 === 0) console.log(`  ${done}/${list.length} in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
					});
					w.on('error', rej);
					w.on('exit', (code) => (code === 0 ? res() : rej(new Error(`worker exit ${code}`))));
				}),
		),
);

// --only rebuilds a few binaries and keeps everyone else's entries
const modules = only && existsSync(join(outDir, 'index.json')) ? JSON.parse(readFileSync(join(outDir, 'index.json'), 'utf8')).modules : {};
const counts = { ok: 0, skipped: 0, invalid: 0, error: 0 };
const sum = { blocks: 0, insns: 0, wasm: 0, br: 0, candidates: 0, kept: 0 };
for (const r of results) {
	counts[r.kind]++;
	if (r.kind === 'ok') {
		modules[r.entry.sha256] = r.entry;
	} else if (r.kind !== 'skipped') {
		console.error(`[aot-corpus] ${r.kind}: ${r.path} ${r.sha256} ${r.error ?? ''}`);
	}
}
for (const e of Object.values(modules)) {
	sum.blocks += e.blockCount;
	sum.insns += e.totalInsns;
	sum.wasm += e.wasmBytes;
	sum.br += e.compressedBytes;
	sum.candidates += e.relocCandidates ?? 0;
	sum.kept += e.relocCandidatesKept ?? 0;
}
const index = {
	schemaVersion: 1,
	generatedAt: new Date().toISOString(),
	baseUrl: outDir,
	summary: {
		totalModules: Object.keys(modules).length,
		totalParts: Object.values(modules).reduce((a, m) => a + (m.parts?.length ?? 1), 0),
		totalPrograms: new Set(Object.values(modules).map((m) => m.programId)).size,
		totalBlocks: sum.blocks,
		totalInsns: sum.insns,
		totalWasmBytes: sum.wasm,
		totalCompressedBytes: sum.br,
	},
	modules,
};
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index));
writeShards(index);
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(
	`[aot-corpus] ${counts.ok} modules (${counts.skipped} not x86-32 PE, ${counts.invalid} invalid, ${counts.error} errors) in ${secs} s; ` +
		`${sum.blocks.toLocaleString()} blocks, ${sum.insns.toLocaleString()} insns, wasm ${(sum.wasm / 1048576).toFixed(1)} MiB, ` +
		`.wasm.br ${(sum.br / 1048576).toFixed(1)} MiB; reloc candidates ${sum.candidates.toLocaleString()}, kept ${sum.kept.toLocaleString()}`,
);
if (!existsSync(join(outDir, 'index.json'))) process.exitCode = 1;
