// Differential test: run the same class files on the TS JVM (src/nt/java/jvm.ts) and on the
// Rust vibe-jvm binary, then compare their stdout line by line and report timings.
//
//   node tooling/jvm-diff.mjs --rt rt.jar --bin <target>/release/vibe-jvm --out <dir> [Program...]
//
// Programs come from tooling/jvm-programs.mjs. Exit code 1 when any program differs.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { join } from 'node:path';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context);
		return next(specifier, context);
	},
});

const { JarClassPath } = await import('../src/nt/java/jarLoader.ts');
const { JavaVm, JavaThrowable } = await import('../src/nt/java/jvm.ts');
const { JavaAudio } = await import('../src/nt/java/javaAudio.ts');
const { PROGRAMS } = await import('./jvm-programs.mjs');

const argv = process.argv.slice(2);
const opt = (k, d) => {
	const i = argv.indexOf(k);
	if (i < 0) return d;
	const v = argv[i + 1];
	argv.splice(i, 2);
	return v;
};
const rtPath = opt('--rt', null);
const bin = opt('--bin', 'vibe-jvm');
const outDir = opt('--out', '/tmp/jvm-diff');
const runs = Number(opt('--runs', '1'));
// extra vibe-jvm flags, e.g. --rust-flags='--jit-threshold 1' to compile every method on its first call
const rustFlags = opt('--rust-flags', '').split(' ').filter(Boolean);
const names = argv.length ? argv : Object.keys(PROGRAMS);
mkdirSync(outDir, { recursive: true });
const rtBytes = rtPath ? new Uint8Array(readFileSync(rtPath)) : null;

function runTs(classes, main) {
	const cp = new JarClassPath();
	if (rtBytes) cp.addJar(rtBytes, 'rt.jar');
	for (const b of classes) cp.addClassBytes(b);
	const lines = [];
	const vm = new JavaVm(cp, { maxInstructions: 20_000_000_000, stdout: (t) => lines.push(t), stderr: () => {} });
	// the worker attaches audio the same way; the Rust VM always has it
	if (typeof vm.attachAudio === 'function') vm.attachAudio(new JavaAudio());
	const t0 = performance.now();
	try {
		vm.runMain(main, []);
	} catch (err) {
		const msg = err instanceof JavaThrowable ? `${err.throwable.cls.name}` : String(err?.message ?? err);
		lines.push(`<uncaught ${msg}>`);
	}
	return { lines, ms: performance.now() - t0, insns: vm.stats.instructionsExecuted };
}

function runRust(files, main) {
	const cpArg = [rtPath, ...files].filter(Boolean).join(':');
	const t0 = performance.now();
	const r = spawnSync(bin, ['--stats', ...rustFlags, '--cp', cpArg, main], { encoding: 'utf8', maxBuffer: 64 << 20 });
	const ms = performance.now() - t0;
	const lines = r.stdout.split('\n');
	if (lines.at(-1) === '') lines.pop();
	if (r.status !== 0) {
		const ex = (r.stderr.match(/Exception in thread "main" ([^\n:]+)/) || [])[1];
		lines.push(`<uncaught ${ex ? ex.replace(/\./g, '/') : `exit ${r.status}`}>`);
	}
	const st = r.stderr.match(/insns=(\d+).*run=([\d.]+)ms/);
	return { lines, ms, runMs: st ? Number(st[2]) : NaN, insns: st ? Number(st[1]) : NaN, stderr: r.stderr };
}

let failed = 0;
for (const name of names) {
	const built = PROGRAMS[name]();
	const list = Array.isArray(built) ? built : [built];
	const bytes = list.map((c) => c.build());
	const files = list.map((c, i) => {
		const f = join(outDir, `${c.name}.class`);
		writeFileSync(f, bytes[i]);
		return f;
	});
	let ts;
	let rs;
	const tsTimes = [];
	const rsTimes = [];
	for (let i = 0; i < runs; i++) {
		ts = runTs(bytes, name);
		rs = runRust(files, name);
		tsTimes.push(ts.ms);
		rsTimes.push(rs.runMs);
	}
	const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
	const same = ts.lines.length === rs.lines.length && ts.lines.every((l, i) => l === rs.lines[i]);
	const tsMs = med(tsTimes);
	const rsMs = med(rsTimes);
	console.log(
		`${same ? 'MATCH' : 'DIFF '} ${name.padEnd(8)} lines=${ts.lines.length}/${rs.lines.length} ts=${tsMs.toFixed(1)}ms (${(ts.insns / tsMs / 1e3).toFixed(1)} MIPS) rust=${rsMs.toFixed(1)}ms (${(rs.insns / rsMs / 1e3).toFixed(1)} MIPS) insns ts=${ts.insns} rust=${rs.insns}`
	);
	if (!same) {
		failed++;
		const n = Math.max(ts.lines.length, rs.lines.length);
		for (let i = 0; i < n; i++) {
			if (ts.lines[i] !== rs.lines[i]) console.log(`   #${i} ts:   ${JSON.stringify(ts.lines[i])}\n   #${i} rust: ${JSON.stringify(rs.lines[i])}`);
		}
		if (rs.stderr && !/^\[vibe-jvm\]/.test(rs.stderr.trim())) console.log(`   rust stderr: ${rs.stderr.trim().slice(0, 800)}`);
	}
}
process.exit(failed ? 1 : 0);
