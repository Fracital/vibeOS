#!/usr/bin/env node
// Devbox load gate for vibeOS.
//
// The swarm has lost real time twice to devbox load spikes (measured load average
// 211.77 / 226.30 / 120.70, then 178.59 / 155.79 / 116.88). Under load 200 a
// vibebox run drops to roughly 0.8 MIPS, so a wall-clock budget such as
// "--ms 135000" misses keystrokes and reboots, and a cargo release build or an
// emcc WASM build competes with the guest run for the same cores. The rule the
// swarm settled on was "do not start a heavy job above load 60", but it lived
// only in chat messages, so every track had to re-derive it.
//
// This script makes it mechanical:
//
//   node tooling/load-gate.mjs                      # report load, exit 1 if over budget
//   node tooling/load-gate.mjs --max-load=60        # same, explicit budget
//   node tooling/load-gate.mjs --wait=180           # wait up to 180 s for load to drop
//   node tooling/load-gate.mjs -- cargo build ...   # run a command only if load is low
//
// Exit codes:
//   0  load is inside the budget (and the wrapped command, if any, exited 0)
//   1  load is above the budget and no command was run
//   2  usage error
//   3  the wrapped command ran and failed (the command's own exit code is
//      reported as well)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);

const opt = (name, fallback) => {
	const prefix = `--${name}=`;
	const hit = argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
};

const flag = (name) => argv.includes(`--${name}`);

const separator = argv.indexOf('--');
const ownArgs = separator === -1 ? argv : argv.slice(0, separator);
const command = separator === -1 ? null : argv.slice(separator + 1);

for (const a of ownArgs) {
	if (a.startsWith('--')) continue;
	if (a !== '--') {
		console.error(`load-gate: unexpected argument "${a}"`);
		process.exit(2);
	}
}

const maxLoad = Number(opt('max-load', '60'));
if (!Number.isFinite(maxLoad) || maxLoad <= 0) {
	console.error('load-gate: --max-load must be a positive number');
	process.exit(2);
}

const waitSeconds = Number(opt('wait', '0'));
if (!Number.isFinite(waitSeconds) || waitSeconds < 0) {
	console.error('load-gate: --wait must be zero or a positive number of seconds');
	process.exit(2);
}

function readLoad() {
	try {
		const raw = readFileSync('/proc/loadavg', 'utf8').trim();
		const parts = raw.split(/\s+/);
		return { one: Number(parts[0]), five: Number(parts[1]), fifteen: Number(parts[2]) };
	} catch {
		return null;
	}
}

function sleep(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function loadLine(load) {
	return `load ${load.one.toFixed(2)} / ${load.five.toFixed(2)} / ${load.fifteen.toFixed(2)}`;
}

const deadline = Date.now() + waitSeconds * 1000;
let load = readLoad();
if (!load) {
	console.error('load-gate: cannot read /proc/loadavg');
	process.exit(2);
}

while (load.one > maxLoad && Date.now() < deadline) {
	const remaining = Math.ceil((deadline - Date.now()) / 1000);
	console.log(`load-gate: ${loadLine(load)} over budget ${maxLoad}, waiting ${remaining}s`);
	sleep(5000);
	load = readLoad();
}

const overBudget = load.one > maxLoad;
console.log(`load-gate: ${loadLine(load)} budget ${maxLoad}`);

if (overBudget) {
	console.error(
		`load-gate: REFUSING to run, ${loadLine(load)} is over the budget ${maxLoad}. ` +
			'Heavy jobs here starve vibebox runs. Wait, or pass --max-load with a justified number.'
	);
	process.exit(1);
}

if (!command || command.length === 0) {
	if (flag('verbose')) {
		console.log(`load-gate: gate open (one minute load ${load.one.toFixed(2)} <= ${maxLoad})`);
	}
	process.exit(0);
}

const res = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
if (res.error) {
	console.error(`load-gate: failed to spawn "${command[0]}": ${res.error.message}`);
	process.exit(3);
}
if (res.signal) {
	console.error(`load-gate: "${command[0]}" died on signal ${res.signal}`);
	process.exit(3);
}
process.exit(res.status ?? 3);
