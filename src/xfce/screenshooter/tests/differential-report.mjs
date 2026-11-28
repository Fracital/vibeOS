// Compare the wasm and native runs that differential.mjs wrote.
// cli and key cases must match exactly in exit status, stdout, stderr, the
// rc file, help.rc and xfconf. Capture cases compare the same fields except
// files: the wasm build has no capture backend on Broadway and writes none,
// so the native files are checked against the live screen instead.
// Usage: node differential-report.mjs <dir with wasm.json and native.json>
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const dir = process.argv[2];
assert.ok(dir, 'usage: node differential-report.mjs <dir>');
const wasm = JSON.parse(await readFile(join(dir, 'wasm.json'), 'utf8'));
const native = JSON.parse(await readFile(join(dir, 'native.json'), 'utf8'));
const fields = ['status', 'stdout', 'stderr', 'error', 'rc', 'help', 'xfconf'];
const rows = [];
for (const w of wasm) {
	const n = native.find(x => x.name === w.name);
	if (!n) { rows.push({name: w.name, pass: false, why: 'missing native run'}); continue; }
	if (w.skipped || n.skipped) { rows.push({name: w.name, pass: null, why: w.skipped ?? n.skipped}); continue; }
	const diffs = fields.filter(f => JSON.stringify(w[f] ?? null) !== JSON.stringify(n[f] ?? null));
	if (w.kind !== 'capture' && JSON.stringify(w.files) !== JSON.stringify(n.files)) diffs.push('files');
	if (w.stepError) diffs.push('wasm steps: ' + w.stepError);
	if (n.stepError) diffs.push('native steps: ' + n.stepError);
	if (n.readback && (n.readback.error || n.readback.differing !== 0)) diffs.push('readback ' + JSON.stringify(n.readback));
	rows.push({name: w.name, kind: w.kind, pass: diffs.length === 0, diffs, ...(diffs.length ? {wasm: Object.fromEntries(diffs.filter(f => fields.includes(f)).map(f => [f, w[f]])), native: Object.fromEntries(diffs.filter(f => fields.includes(f)).map(f => [f, n[f]]))} : {}), nativeFiles: w.kind === 'capture' ? Object.keys(n.files) : undefined, wasmFiles: w.kind === 'capture' ? Object.keys(w.files) : undefined, readback: n.readback ?? undefined});
}
const passed = rows.filter(r => r.pass === true).length, failed = rows.filter(r => r.pass === false).length, skipped = rows.filter(r => r.pass === null).length;
await writeFile(join(dir, 'report.json'), JSON.stringify({passed, failed, skipped, rows}, null, 2) + '\n');
for (const r of rows) console.log((r.pass === true ? 'PASS ' : r.pass === null ? 'SKIP ' : 'FAIL ') + r.name + (r.pass === false ? ' ' + JSON.stringify(r.diffs) : ''));
console.log(passed + ' passed, ' + failed + ' failed, ' + skipped + ' skipped');
process.exitCode = failed ? 1 : 0;
