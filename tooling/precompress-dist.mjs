#!/usr/bin/env node
// Precompress large static WASM, JS, and CSS assets in dist/ into .br (and .zst when
// zstd is available) sidecars so holyWisp site.c serves them directly via its automatic
// .zst -> .br -> .gz negotiation.
//
// Usage:
//   node tooling/precompress-dist.mjs [dir=dist] [--dry-run] [--br-only]
//
// Only compresses files > 16 KiB under vibedos-wasm/, native/session/, and _astro/,
// skipping any sidecar that is already newer than its source file.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const brOnly = argv.includes('--br-only');
const dirFlagIdx = argv.indexOf('--dir');
const dirFlagVal = dirFlagIdx !== -1 && argv[dirFlagIdx + 1] ? argv[dirFlagIdx + 1] : null;
const positional = argv.filter((a, i) => !a.startsWith('--') && i !== dirFlagIdx + 1);
const targetDir = resolve(dirFlagVal || positional[0] || 'dist');

const MIN_BYTES = 16 * 1024;
const TARGET_SUBDIRS = ['vibedos-wasm', 'native/session', '_astro'];
const ALLOWED_EXTS = new Set(['.wasm', '.js', '.mjs', '.css']);
const brQuality = Math.max(1, Math.min(11, Number(process.env.VIBEOS_BROTLI_QUALITY || 5)));

const hasZstd = !brOnly && spawnSync('which', ['zstd'], { stdio: 'ignore' }).status === 0;

function collectFiles(rootDir) {
	const out = [];
	const walk = (cur) => {
		if (!existsSync(cur)) return;
		for (const entry of readdirSync(cur, { withFileTypes: true })) {
			const full = join(cur, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && ALLOWED_EXTS.has(extname(entry.name).toLowerCase())) {
				out.push(full);
			}
		}
	};
	for (const sub of TARGET_SUBDIRS) {
		walk(join(rootDir, sub));
	}
	return out;
}

if (!existsSync(targetDir)) {
	console.error(`precompress-dist: directory not found: ${targetDir}`);
	process.exit(1);
}

const started = Date.now();
const files = collectFiles(targetDir);
let brCount = 0;
let zstCount = 0;
let skipped = 0;
let rawBytes = 0;
let brBytes = 0;
let zstBytes = 0;

for (const file of files) {
	const st = statSync(file);
	if (st.size < MIN_BYTES) {
		skipped++;
		continue;
	}
	const brPath = `${file}.br`;
	const zstPath = `${file}.zst`;
	const needBr = !existsSync(brPath) || statSync(brPath).mtimeMs < st.mtimeMs;
	const needZst = hasZstd && (!existsSync(zstPath) || statSync(zstPath).mtimeMs < st.mtimeMs);
	if (!needBr && !needZst) {
		skipped++;
		continue;
	}

	rawBytes += st.size;
	if (needBr) {
		if (!dryRun) {
			const src = readFileSync(file);
			const compressed = brotliCompressSync(src, {
				params: {
					[zlibConstants.BROTLI_PARAM_QUALITY]: brQuality,
				},
			});
			if (compressed.byteLength < src.byteLength) {
				writeFileSync(brPath, compressed);
				brBytes += compressed.byteLength;
				brCount++;
			}
		} else {
			brCount++;
		}
	}
	if (needZst) {
		if (!dryRun) {
			const res = spawnSync('zstd', ['-q', '-f', '-T0', '-6', '-o', zstPath, file], {
				stdio: 'ignore',
			});
			if (res.status === 0 && existsSync(zstPath)) {
				zstBytes += statSync(zstPath).size;
				zstCount++;
			}
		} else {
			zstCount++;
		}
	}
}

const elapsed = ((Date.now() - started) / 1000).toFixed(2);
const fmtMb = (b) => (b / (1024 * 1024)).toFixed(2);
console.log(
	`precompress-dist: ${dryRun ? 'dry-run ' : ''}${files.length} scanned, br=${brCount} (${fmtMb(brBytes)} MiB), zst=${zstCount} (${fmtMb(zstBytes)} MiB), raw=${fmtMb(rawBytes)} MiB, skipped=${skipped}, zstd=${hasZstd ? 'on' : 'off'}, ${elapsed}s`
);
