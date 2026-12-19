#!/usr/bin/env node
// Cloudflare Pages static-asset limit guard for dist/ (or a custom directory arg).
// - Asserts zero files > 25 MiB (26,214,400 B)
// - Asserts total file count < 20,000
// - Warns on every file >= 20 MiB with exact remaining headroom
// - Reports any duplicate hardlink-risk tree under dist/native/v/<hash>/
//
// Usage:
//   node tooling/check-cf-limits.mjs [dir=dist]
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const targetDir = resolve(process.argv[2] || 'dist');
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const WARN_FILE_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 20000;

if (!existsSync(targetDir)) {
	console.error(`check-cf-limits: directory not found: ${targetDir}`);
	process.exit(1);
}

const files = [];
const walk = (dir) => {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walk(full);
		else if (entry.isFile()) {
			const st = statSync(full);
			files.push({ path: relative(targetDir, full), size: st.size, nlink: st.nlink });
		}
	}
};
walk(targetDir);

const totalBytes = files.reduce((s, f) => s + f.size, 0);
const overLimit = files.filter((f) => f.size > MAX_FILE_BYTES);
const nearLimit = files.filter((f) => f.size >= WARN_FILE_BYTES).sort((a, b) => b.size - a.size);
const top10 = [...files].sort((a, b) => b.size - a.size).slice(0, 10);
const fmtMiB = (b) => `${(b / (1024 * 1024)).toFixed(2)} MiB`;

console.log(`check-cf-limits: ${targetDir}`);
console.log(`files: ${files.length} / ${MAX_FILES} (${((files.length / MAX_FILES) * 100).toFixed(1)}%), total: ${fmtMiB(totalBytes)}`);

const nativeVDir = join(targetDir, 'native', 'v');
if (existsSync(nativeVDir)) {
	const versions = readdirSync(nativeVDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
	let nativeVBytes = 0;
	let linkedCount = 0;
	for (const f of files) {
		if (f.path.startsWith('native/v/')) {
			nativeVBytes += f.size;
			if (f.nlink > 1) linkedCount++;
		}
	}
	console.log(`native/v/: ${versions.length} version dir(s) [${versions.join(', ')}], ${fmtMiB(nativeVBytes)}, hardlinked files=${linkedCount}`);
}

console.log('\ntop 10 largest files:');
for (const f of top10) {
	const headroom = MAX_FILE_BYTES - f.size;
	const flag = f.size > MAX_FILE_BYTES ? 'OVER' : f.size >= WARN_FILE_BYTES ? 'WARN' : 'OK  ';
	console.log(`  ${flag} ${fmtMiB(f.size).padStart(9)} (headroom ${fmtMiB(headroom).padStart(9)})  ${f.path}`);
}

if (nearLimit.length > 0) {
	console.warn(`\ncheck-cf-limits: warning: ${nearLimit.length} file(s) >= 20 MiB`);
}

let failed = false;
if (overLimit.length > 0) {
	console.error(`check-cf-limits: FAIL: ${overLimit.length} file(s) exceed 25 MiB`);
	failed = true;
}
if (files.length >= MAX_FILES) {
	console.error(`check-cf-limits: FAIL: ${files.length} files >= ${MAX_FILES}`);
	failed = true;
}
if (failed) process.exit(1);
console.log('check-cf-limits: PASS');
