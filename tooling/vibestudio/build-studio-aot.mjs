#!/usr/bin/env node
// AOT PE32-to-WebAssembly compiler for the real staged Roblox Studio binaries.
// Compiles RobloxStudioBeta.exe and the hottest Studio/Qt5 DLLs from the local
// staging directory into "vibeos.aot.v1" .wasm.br modules + aot-index.json under
// /home/dev/.cache/vibeos-roblox-studio/aot/.
//
// Usage:
//   node tooling/vibestudio/build-studio-aot.mjs
//     [--stage=~/.cache/vibeos-roblox-studio/stage]
//     [--out=~/.cache/vibeos-roblox-studio/aot]
//     [--workers=9] [--max-blocks=1048576] [--part-blocks=65536]
//     [--brotli-quality=9] [--only=Qt5Core.dll,Qt5Gui.dll] [--no-reloc-seeds]
//     [--write-raw]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { registerHooks } from 'node:module';
import { brotliCompressSync, constants as zc } from 'node:zlib';

const DEFAULT_STAGE_DIR = '~/.cache/vibeos-roblox-studio/stage';
const DEFAULT_OUT_DIR = '~/.cache/vibeos-roblox-studio/aot';
const PROGRAM_ID = 'roblox-studio';

const TARGET_FILES = [
	'RobloxStudioBeta.exe',
	'Qt5Core.dll',
	'Qt5Gui.dll',
	'Qt5Widgets.dll',
	'Qt5Quick.dll',
	'Qt5Qml.dll',
	'QtitanRibbon.dll',
	'QtitanBase.dll',
	'Plugins/Qt5/platforms/qwindows.dll',
];

const arg = (name, fallback) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const expandHome = (p) => p.replace(/^~/, homedir());

if (!isMainThread) {
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
				return next(specifier + '.ts', context);
			}
			return next(specifier, context);
		},
	});
	const { compilePeToAotWasm } = await import('../../src/nt/x86hle/aotWasmCompiler.ts');
	const { tasks, outDir, maxBlocks, relocSeeds, partBlocks, brotliQuality, writeRaw } = workerData;
	for (const t of tasks) {
		const t0 = performance.now();
		let res;
		try {
			const peBuf = readFileSync(t.fullPath);
			const sha256 = createHash('sha256').update(peBuf).digest('hex');
			const pe = new Uint8Array(peBuf.buffer, peBuf.byteOffset, peBuf.byteLength);
			const compiled = compilePeToAotWasm(pe, { maxBlocks, relocSeeds, partBlocks });
			const compileMs = Math.round(performance.now() - t0);
			if (!compiled) {
				res = { kind: 'skipped', ...t, sha256, compileMs, reason: 'compilePeToAotWasm returned null' };
			} else {
				const pieces = compiled.parts ?? [compiled];
				const invalidIdx = pieces.findIndex((p) => !WebAssembly.validate(p.wasmBytes));
				if (invalidIdx !== -1) {
					res = {
						kind: 'invalid',
						...t,
						sha256,
						compileMs,
						blockCount: compiled.blockCount,
						error: `WebAssembly.validate failed for part ${invalidIdx}`,
					};
				} else {
					const parts = pieces.map((p, n) => {
						const rawName = compiled.parts ? `${sha256}.${n}.wasm` : `${sha256}.wasm`;
						const url = `${rawName}.br`;
						if (writeRaw) {
							writeFileSync(join(outDir, rawName), p.wasmBytes);
						}
						const br = brotliCompressSync(p.wasmBytes, {
							params: {
								[zc.BROTLI_PARAM_QUALITY]: brotliQuality,
								[zc.BROTLI_PARAM_LGWIN]: 22,
							},
						});
						writeFileSync(join(outDir, url), br);
						return {
							part: n,
							url,
							rvaStart: p.codeRvaStart,
							rvaEnd: p.codeRvaEnd,
							blocks: p.blockCount,
							insns: p.totalInsns,
							wasmBytes: p.wasmBytes.byteLength,
							compressedBytes: br.byteLength,
						};
					});
					const expectedUrls = new Set(parts.map((p) => p.url));
					for (const f of readdirSync(outDir)) {
						if (f.startsWith(sha256) && f.endsWith('.wasm.br') && !expectedUrls.has(f)) {
							rmSync(join(outDir, f));
						}
					}
					let timeDateStamp = 0;
					let sizeOfImage = 0;
					if (peBytes.byteLength >= 0x40 && peBytes[0] === 0x4d && peBytes[1] === 0x5a) {
						const dv = new DataView(peBytes.buffer, peBytes.byteOffset, peBytes.byteLength);
						const eLfanew = dv.getUint32(0x3c, true);
						if (eLfanew + 0x58 <= peBytes.byteLength && dv.getUint32(eLfanew, true) === 0x0000_4550) {
							timeDateStamp = dv.getUint32(eLfanew + 4 + 4, true) >>> 0;
							sizeOfImage = dv.getUint32(eLfanew + 24 + 56, true) >>> 0;
						}
					}
					res = {
						kind: 'ok',
						entry: {
							sha256,
							programId: PROGRAM_ID,
							name: t.name,
							relPath: t.relPath,
							url: parts[0].url,
							parts,
							blockCount: compiled.blockCount,
							totalInsns: compiled.totalInsns,
							wasmBytes: parts.reduce((a, p) => a + p.wasmBytes, 0),
							compressedBytes: parts.reduce((a, p) => a + p.compressedBytes, 0),
							preferredImageBase: compiled.preferredImageBase,
							timeDateStamp,
							sizeOfImage,
							hasRelocs: compiled.hasRelocs,
							relocCandidates: compiled.relocCandidates,
							relocCandidatesKept: compiled.relocCandidatesKept,
							peBytes: peBuf.byteLength,
							compileMs,
							truncated: compiled.blockCount >= maxBlocks,
						},
					};
				}
			}
		} catch (err) {
			const compileMs = Math.round(performance.now() - t0);
			res = {
				kind: 'error',
				...t,
				compileMs,
				error: String(err?.stack ?? err?.message ?? err).slice(0, 600),
			};
		}
		parentPort.postMessage(res);
	}
	process.exit(0);
}

const stageDir = resolve(expandHome(arg('stage', DEFAULT_STAGE_DIR)));
const outDir = resolve(expandHome(arg('out', DEFAULT_OUT_DIR)));
const maxBlocks = Number(arg('max-blocks', '1048576'));
const partBlocks = Number(arg('part-blocks', '65536'));
const brotliQuality = Math.max(0, Math.min(11, Number(arg('brotli-quality', '9'))));
const relocSeeds = !process.argv.includes('--no-reloc-seeds');
const writeRaw = process.argv.includes('--write-raw');
const onlyArg = arg('only', '');
const onlySet = onlyArg
	? new Set(onlyArg.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
	: null;

mkdirSync(outDir, { recursive: true });

const tasks = [];
for (const relPath of TARGET_FILES) {
	const name = basename(relPath);
	if (onlySet && !onlySet.has(name.toLowerCase()) && !onlySet.has(relPath.toLowerCase())) {
		continue;
	}
	const fullPath = join(stageDir, relPath);
	if (!existsSync(fullPath)) {
		console.error(`[studio-aot] missing staged file: ${fullPath}`);
		process.exitCode = 1;
		continue;
	}
	tasks.push({ relPath, name, fullPath });
}

if (tasks.length === 0) {
	console.error('[studio-aot] no target files to compile');
	process.exit(1);
}

const requestedWorkers = Number(arg('workers', String(Math.min(tasks.length, cpus().length))));
const workerCount = Math.max(1, Math.min(requestedWorkers, tasks.length));

console.log(
	`[studio-aot] compiling ${tasks.length} PE32 binaries, workers=${workerCount}, ` +
		`maxBlocks=${maxBlocks}, partBlocks=${partBlocks}, relocSeeds=${relocSeeds ? 'on' : 'off'}, ` +
		`brotliQ=${brotliQuality} -> ${outDir}`,
);

const t0 = performance.now();
const buckets = Array.from({ length: workerCount }, () => []);
tasks.forEach((t, i) => buckets[i % workerCount].push(t));

const results = [];
await Promise.all(
	buckets
		.filter((b) => b.length > 0)
		.map(
			(b) =>
				new Promise((res, rej) => {
					const w = new Worker(new URL(import.meta.url), {
						workerData: {
							tasks: b,
							outDir,
							maxBlocks,
							relocSeeds,
							partBlocks,
							brotliQuality,
							writeRaw,
						},
						resourceLimits: { maxOldGenerationSizeMb: 4096 },
					});
					w.on('message', (m) => {
						results.push(m);
						if (m.kind === 'ok') {
							const e = m.entry;
							console.log(
								`  [ok] ${e.name}: ${e.blockCount} blocks, ${e.totalInsns} insns, ` +
									`${e.parts.length} part(s), raw ${(e.wasmBytes / 1048576).toFixed(2)} MiB, ` +
									`br ${(e.compressedBytes / 1048576).toFixed(2)} MiB, ${e.compileMs} ms` +
									`${e.truncated ? ' [CAPPED]' : ''}`,
							);
						} else {
							console.error(
								`  [${m.kind}] ${m.name}: ${m.error ?? m.reason ?? ''} (${m.compileMs ?? 0} ms)`,
							);
						}
					});
					w.on('error', rej);
					w.on('exit', (code) => {
						if (code === 0) res();
						else rej(new Error(`worker exit ${code}`));
					});
				}),
		),
);

const indexPath = join(outDir, 'aot-index.json');
const existingModules =
	onlySet && existsSync(indexPath)
		? JSON.parse(readFileSync(indexPath, 'utf8')).modules ?? {}
		: {};
const modules = { ...existingModules };

let okCount = 0;
let failCount = 0;
for (const r of results) {
	if (r.kind === 'ok') {
		modules[r.entry.sha256] = r.entry;
		okCount++;
	} else {
		failCount++;
	}
}

let totalBlocks = 0;
let totalInsns = 0;
let totalWasmBytes = 0;
let totalCompressedBytes = 0;
let totalParts = 0;
for (const e of Object.values(modules)) {
	totalBlocks += e.blockCount;
	totalInsns += e.totalInsns;
	totalWasmBytes += e.wasmBytes;
	totalCompressedBytes += e.compressedBytes;
	totalParts += e.parts?.length ?? 1;
}

const index = {
	schemaVersion: 1,
	generatedAt: new Date().toISOString(),
	baseUrl: '/roblox-studio/aot',
	summary: {
		totalModules: Object.keys(modules).length,
		totalParts,
		totalPrograms: 1,
		totalBlocks,
		totalInsns,
		totalWasmBytes,
		totalCompressedBytes,
	},
	modules,
};

writeFileSync(indexPath, JSON.stringify(index, null, 2));
const totalMs = Math.round(performance.now() - t0);
console.log(
	`[studio-aot] done in ${totalMs} ms: ${okCount} ok, ${failCount} failed; ` +
		`${totalBlocks} blocks, ${totalInsns} insns, ${totalParts} parts, ` +
		`raw ${(totalWasmBytes / 1048576).toFixed(2)} MiB, br ${(totalCompressedBytes / 1048576).toFixed(2)} MiB`,
);

if (failCount > 0) {
	process.exitCode = 1;
}
