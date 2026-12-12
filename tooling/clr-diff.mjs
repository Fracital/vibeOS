// Differential test: run the same managed executables on the TS CLR (src/nt/clr) and on the
// Rust vibe-clr binary, then compare stdout, stderr and the exit code line by line and
// report instruction counts and timings.
//
//   node tooling/clr-diff.mjs --bin <target>/release/vibe-clr --out <dir> [--runs N] [--exe a.exe ...] [Program...]
//
// Programs come from tooling/clr-programs.mjs; --exe adds existing assemblies (private
// DLLs are looked up next to them). Exit code 1 when any program differs.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { basename, dirname, join } from 'node:path';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context);
		return next(specifier, context);
	},
});

const { ClrRuntime } = await import('../src/nt/clr/runtime.ts');
const { imageFromFile } = await import('../src/nt/clr/metadata.ts');
const { ClrExit } = await import('../src/nt/clr/interp.ts');
const { ManagedException } = await import('../src/nt/clr/values.ts');
const { coreTypes } = await import('../src/nt/clr/bcl/core.ts');
const { textTypes } = await import('../src/nt/clr/bcl/text.ts');
const { collectionTypes } = await import('../src/nt/clr/bcl/collections.ts');
const { CLR_UNHANDLED_EXIT } = await import('../src/nt/clr/host.ts');
const { PROGRAMS } = await import('./clr-programs.mjs');

const argv = process.argv.slice(2);
const opt = (k, d) => {
	const i = argv.indexOf(k);
	if (i < 0) return d;
	const v = argv[i + 1];
	argv.splice(i, 2);
	return v;
};
const exes = [];
for (;;) {
	const e = opt('--exe', null);
	if (e === null) break;
	exes.push(e);
}
const bin = opt('--bin', 'vibe-clr');
const outDir = opt('--out', '/tmp/clr-diff');
const runs = Number(opt('--runs', '1'));
const names = argv.length ? argv : exes.length ? [] : Object.keys(PROGRAMS);
mkdirSync(outDir, { recursive: true });

function toLines(text) {
	const lines = text.replace(/\r/g, '').split('\n');
	if (lines.at(-1) === '') lines.pop();
	return lines;
}

// the TS path of src/nt/clr/host.ts runManagedProcess, keeping the runtime for its counters
async function runTs(bytes, file) {
	let out = '';
	let err = '';
	const rt = new ClrRuntime({ write: (s, t) => (s === 1 ? (out += t) : (err += t)), log: () => {} });
	rt.registerNatives([...coreTypes(), ...textTypes(), ...collectionTypes()]);
	const name = basename(file);
	rt.baseDirectory = 'C:\\apps\\';
	rt.commandLineArgs = [`C:\\apps\\${name}`];
	rt.assemblyResolver = (asm) => {
		for (const ext of ['.dll', '.exe']) {
			const p = join(dirname(file), asm + ext);
			if (existsSync(p)) return new Uint8Array(readFileSync(p));
		}
		return null;
	};
	const t0 = performance.now();
	let exit = 0;
	try {
		const asm = rt.loadAssembly(imageFromFile(bytes), `C:\\apps\\${name}`);
		const main = rt.resolveMethodToken(asm, asm.entryPoint, { typeArgs: [], methodArgs: [] });
		const args = main.paramCount > 0 ? [rt.arrayFrom(rt.tString, [])] : [];
		const ret = await rt.invoke(main, args);
		exit = typeof ret === 'number' ? ret | 0 : rt.exitCode | 0;
	} catch (e) {
		if (e instanceof ClrExit) exit = e.code | 0;
		else if (e instanceof ManagedException) {
			const type = rt.typeOf(e.obj)?.fullName ?? 'System.Exception';
			err += `\r\nUnhandled Exception: ${type}: ${rt.exceptionMessage(e.obj)}\r\n`;
			exit = CLR_UNHANDLED_EXIT;
		} else {
			err += `<ts internal error ${e?.message ?? e}>`;
			exit = -1;
		}
	}
	const ms = performance.now() - t0;
	const lines = [...toLines(out), ...toLines(err).map((l) => `<stderr> ${l}`), `<exit ${exit}>`];
	return { lines, ms, insns: rt.interp.instructions };
}

function runRust(file) {
	const t0 = performance.now();
	const r = spawnSync(bin, ['--stats', file], { encoding: 'utf8', maxBuffer: 64 << 20 });
	const wall = performance.now() - t0;
	const errLines = toLines(r.stderr ?? '').filter((l) => !l.startsWith('[vibe-clr] '));
	const st = (r.stderr ?? '').match(/insns=(\d+) run=([\d.]+)ms/);
	const ex = (r.stderr ?? "").match(/ exit=(-?\d+)/);
	const code = ex ? Number(ex[1]) : r.status === null ? `signal ${r.signal}` : r.status | 0;
	const lines = [...toLines(r.stdout ?? ""), ...errLines.map((l) => `<stderr> ${l}`), `<exit ${code}>`];
	return { lines, wall, runMs: st ? Number(st[2]) : NaN, insns: st ? Number(st[1]) : NaN, stderr: r.stderr };
}

const items = [
	...names.map((n) => {
		if (!PROGRAMS[n]) throw new Error(`unknown program ${n}`);
		const bytes = PROGRAMS[n]();
		const f = join(outDir, `${n}.exe`);
		writeFileSync(f, bytes);
		return { name: n, file: f };
	}),
	...exes.map((f) => ({ name: basename(f).replace(/\.(exe|dll)$/i, ''), file: f })),
];

let failed = 0;
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
for (const { name, file } of items) {
	const bytes = new Uint8Array(readFileSync(file));
	let ts;
	let rs;
	const tsTimes = [];
	const rsTimes = [];
	for (let i = 0; i < runs; i++) {
		ts = await runTs(bytes, file);
		rs = runRust(file);
		tsTimes.push(ts.ms);
		rsTimes.push(rs.runMs);
	}
	const same = ts.lines.length === rs.lines.length && ts.lines.every((l, i) => l === rs.lines[i]);
	const tsMs = med(tsTimes);
	const rsMs = med(rsTimes);
	const mips = (n, ms) => (n / ms / 1e3).toFixed(2);
	console.log(
		`${same ? 'MATCH' : 'DIFF '} ${name.padEnd(12)} lines=${ts.lines.length}/${rs.lines.length} ts=${tsMs.toFixed(1)}ms (${mips(ts.insns, tsMs)} MIPS) rust=${rsMs.toFixed(2)}ms (${mips(rs.insns, rsMs)} MIPS) speedup=${(tsMs / rsMs).toFixed(1)}x insns ts=${ts.insns} rust=${rs.insns}`,
	);
	if (!same) {
		failed++;
		const n = Math.max(ts.lines.length, rs.lines.length);
		let shown = 0;
		for (let i = 0; i < n && shown < 40; i++) {
			if (ts.lines[i] !== rs.lines[i]) {
				console.log(`   #${i} ts:   ${JSON.stringify(ts.lines[i])}\n   #${i} rust: ${JSON.stringify(rs.lines[i])}`);
				shown++;
			}
		}
	}
}
process.exit(failed ? 1 : 0);
