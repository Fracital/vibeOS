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
// Usage:
//   node tooling/build-aot-wasm-corpus.mjs [--corpus=~/.cache/vibeos-census/corpus]
//     [--out=~/.cache/vibeos-aot-full] [--workers=12] [--max-blocks=262144] [--limit=N]
//     [--only=sha,sha] [--no-reloc-seeds]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
	const { tasks, corpus, outDir, maxBlocks, relocSeeds } = workerData;
	for (const t of tasks) {
		const blob = join(corpus, 'blobs', t.sha256.slice(0, 2), `${t.sha256}.zst`);
		let res;
		try {
			const pe = new Uint8Array(execFileSync('zstd', ['-dcq', blob], { maxBuffer: 1 << 30 }));
			const t0 = performance.now();
			const compiled = compilePeToAotWasm(pe, { maxBlocks, relocSeeds });
			const ms = performance.now() - t0;
			if (!compiled) {
				res = { kind: 'skipped', ...t };
			} else if (!WebAssembly.validate(compiled.wasmBytes)) {
				res = { kind: 'invalid', ...t, blockCount: compiled.blockCount };
			} else {
				const br = brotliCompressSync(compiled.wasmBytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 9, [zc.BROTLI_PARAM_LGWIN]: 22 } });
				writeFileSync(join(outDir, `${t.sha256}.wasm.br`), br);
				res = {
					kind: 'ok',
					entry: {
						sha256: t.sha256,
						programId: t.programId,
						name: t.name,
						url: `${t.sha256}.wasm.br`,
						blockCount: compiled.blockCount,
						totalInsns: compiled.totalInsns,
						wasmBytes: compiled.wasmBytes.byteLength,
						compressedBytes: br.byteLength,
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
const maxBlocks = Number(arg('max-blocks', '262144'));
const limit = Number(arg('limit', '0'));
const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;
const relocSeeds = !process.argv.includes('--no-reloc-seeds');
mkdirSync(outDir, { recursive: true });

// one task per distinct binary, named after its first catalog origin
const tasks = new Map();
for (const line of readFileSync(join(corpus, 'manifest.jsonl'), 'utf8').split('\n')) {
	if (!line) continue;
	const r = JSON.parse(line);
	if (!CATALOG_SOURCES.has(r.source) || !CODE_EXT.test(r.path) || tasks.has(r.sha256)) continue;
	if (only && !only.has(r.sha256)) continue;
	const name = r.path.split('/').pop();
	tasks.set(r.sha256, { sha256: r.sha256, size: r.size, programId: r.app ?? r.program ?? r.source, name, path: r.path });
}
let list = [...tasks.values()].sort((a, b) => b.size - a.size);
if (limit > 0) list = list.slice(0, limit);
console.log(`[aot-corpus] ${list.length} catalog code files, ${workers} workers, max ${maxBlocks} blocks, reloc seeds ${relocSeeds ? 'on' : 'off'} -> ${outDir}`);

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
						workerData: { tasks: b, corpus, outDir, maxBlocks, relocSeeds },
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

const modules = {};
const counts = { ok: 0, skipped: 0, invalid: 0, error: 0 };
const sum = { blocks: 0, insns: 0, wasm: 0, br: 0, candidates: 0, kept: 0 };
for (const r of results) {
	counts[r.kind]++;
	if (r.kind === 'ok') {
		const e = r.entry;
		modules[e.sha256] = e;
		sum.blocks += e.blockCount;
		sum.insns += e.totalInsns;
		sum.wasm += e.wasmBytes;
		sum.br += e.compressedBytes;
		sum.candidates += e.relocCandidates;
		sum.kept += e.relocCandidatesKept;
	} else if (r.kind !== 'skipped') {
		console.error(`[aot-corpus] ${r.kind}: ${r.path} ${r.sha256} ${r.error ?? ''}`);
	}
}
const index = {
	schemaVersion: 1,
	generatedAt: new Date().toISOString(),
	baseUrl: outDir,
	summary: {
		totalModules: counts.ok,
		totalPrograms: new Set(Object.values(modules).map((m) => m.programId)).size,
		totalBlocks: sum.blocks,
		totalInsns: sum.insns,
		totalWasmBytes: sum.wasm,
		totalCompressedBytes: sum.br,
	},
	modules,
};
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index));
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(
	`[aot-corpus] ${counts.ok} modules (${counts.skipped} not x86-32 PE, ${counts.invalid} invalid, ${counts.error} errors) in ${secs} s; ` +
		`${sum.blocks.toLocaleString()} blocks, ${sum.insns.toLocaleString()} insns, wasm ${(sum.wasm / 1048576).toFixed(1)} MiB, ` +
		`.wasm.br ${(sum.br / 1048576).toFixed(1)} MiB; reloc candidates ${sum.candidates.toLocaleString()}, kept ${sum.kept.toLocaleString()}`,
);
if (!existsSync(join(outDir, 'index.json'))) process.exitCode = 1;
