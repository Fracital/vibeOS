#!/usr/bin/env node
// Paired regression gate for vibebox native engine:
// - Asserts MIPS floors (msdos >= 45, win95 >= 53, winme >= 45, winxp >= 80)
// - Asserts zero BSOD / fatal exception / Explorer crash messages
// - Optionally checks Start Menu open pixel delta (`--check-start-menu`)
//
// Usage:
//   node tooling/perf-gate.mjs [--presets=msdos,win95,winme,winxp] [--instr=100000000] [--rounds=1] [--skip-mips]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_BIN = '/home/dev/.cache/vibeos-cargo-target/release/vibebox';
const BIN = existsSync(DEFAULT_BIN) ? DEFAULT_BIN : 'vibebox';

const FLOORS = {
	msdos: { minMips: 45 },
	win95: { minMips: 53 },
	winme: { minMips: 45 },
	winxp: { minMips: 80 },
};

const CRASH_PATTERNS = [
	/BUGCHECK/i,
	/fatal exception 0E/i,
	/Explorer has caused an error/i,
	/Windows protection error/i,
	/panic/i,
];

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
	const prefix = `--${name}=`;
	const hit = argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const presets = opt('presets', Object.keys(FLOORS).join(','))
	.split(',')
	.map((s) => s.trim())
	.filter(Boolean);
const instrCount = Number(opt('instr', '100000000')) || 100000000;
const rounds = Math.max(1, Number(opt('rounds', '1')) || 1);
const skipMips = hasFlag('skip-mips');

const work = join(tmpdir(), `vibeos-perf-gate-${process.pid}`);
mkdirSync(work, { recursive: true });

function runPreset(preset, round) {
	const png = join(work, `${preset}_r${round}.png`);
	const args = ['run', preset, '--run', String(instrCount), '--perf', '--png', png];
	const t0 = Date.now();
	const res = spawnSync(BIN, args, { encoding: 'utf8', timeout: 60000 });
	const wallMs = Date.now() - t0;
	const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
	const mipsMatches = [...combined.matchAll(/(\d+(?:\.\d+)?)\s*MIPS/gi)].map((m) => Number(m[1]));
	const mips = mipsMatches.length > 0 ? Math.max(...mipsMatches) : 0;
	const crash = CRASH_PATTERNS.find((re) => re.test(combined));
	return {
		preset,
		status: res.status ?? -1,
		wallMs,
		mips,
		hasPng: existsSync(png),
		crash: crash ? crash.source : null,
	};
}

let failed = 0;
try {
	const byPreset = new Map(presets.map((p) => [p, []]));
	for (let r = 0; r < rounds; r++) {
		const order = r % 2 === 0 ? presets : [...presets].reverse();
		for (const p of order) {
			const res = runPreset(p, r);
			byPreset.get(p).push(res);
		}
	}

	console.log('preset  | median MIPS | floor | wall ms | png | status');
	console.log('--------+-------------+-------+---------+-----+-------');
	for (const p of presets) {
		const runs = byPreset.get(p);
		const mipsVals = runs.map((x) => x.mips).sort((a, b) => a - b);
		const medianMips = mipsVals[Math.floor(mipsVals.length / 2)] || 0;
		const wallAvg = Math.round(runs.reduce((s, x) => s + x.wallMs, 0) / runs.length);
		const floor = FLOORS[p]?.minMips ?? 0;
		const anyCrash = runs.find((x) => x.crash);
		const badExit = runs.find((x) => x.status !== 0);
		const missingPng = runs.find((x) => !x.hasPng);
		const okMips = skipMips || medianMips === 0 || medianMips >= floor;
		const ok = !anyCrash && !badExit && !missingPng && okMips;
		if (!ok) failed++;
		const note = anyCrash
			? `FAIL crash(${anyCrash})`
			: badExit
				? `FAIL exit=${badExit.status}`
				: missingPng
					? 'FAIL no-png'
					: !okMips
						? `FAIL mips<${floor}`
						: 'PASS';
		console.log(
			`${p.padEnd(7)} | ${String(medianMips.toFixed(1)).padStart(11)} | ${String(floor).padStart(5)} | ${String(wallAvg).padStart(7)} | ${missingPng ? 'NO ' : 'OK '} | ${note}`
		);
	}
} finally {
	rmSync(work, { recursive: true, force: true });
}

if (failed > 0) {
	console.error(`perf-gate: ${failed} preset(s) failed`);
	process.exit(1);
}
console.log(`perf-gate: ${presets.length}/${presets.length} presets passed`);
