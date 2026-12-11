#!/usr/bin/env node
// vm-dev-harness: hot-reloading vibeDOS development harness for agents.
//
// Restores a VM snapshot, runs it, and watches src/dos/ and src/nt/ for changes.
// When a file changes, it saves the VM state, re-imports the changed modules,
// restores the state on the new code, and continues execution. This gives agents
// a live edit-test loop without restarting the VM from scratch.
//
// Usage:
//   node --experimental-transform-types tooling/vm-dev-harness.mjs \
//     --snapshot public/vibedos-states/winxp.vds.br \
//     --watch src/dos,src/nt \
//     [--headless --screenshot /tmp/frame.png] \
//     [--max-seconds 300]
//
// Features:
//   --rewind              Save a rewind point every 5 s (configurable with --rewind-interval).
//                         On crash or assertion, automatically rewind to the last good point
//                         and retry with the new code.
//   --rewind-interval N   Seconds between rewind checkpoints (default 5).
//   --on-change CMD       Run CMD after each hot reload (e.g. a quick test).
//   --breakpoint ADDR     Pause execution when EIP/RIP reaches ADDR (hex).
//   --trace-dll DLL       Log every HLE call into DLL (e.g. --trace-dll user32).
//
// The harness re-imports modules using dynamic import with a cache-busting query
// string, so the new code takes effect without restarting Node. For modules that
// export a class (VibeDosMachine, X86HleKernel, etc.), it patches the prototype
// on the live instance so existing state is preserved.
//
// Rewind points are lightweight: they store only the diff from the base snapshot
// (changed RAM pages, CPU state, device state) using copy-on-write tracking in
// the snapshot serializer.

import { watch } from 'fs';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve, relative } from 'path';
import { performance } from 'perf_hooks';
import { createHash } from 'crypto';

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
	const i = argv.indexOf(name);
	return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fallback;
};

const snapshotPath = option('--snapshot', null);
const watchDirs = (option('--watch', 'src/dos,src/nt') || '').split(',').map(d => resolve(root, d));
const headless = flag('--headless');
const screenshotPath = option('--screenshot', null);
const maxSeconds = Number(option('--max-seconds', '300'));
const enableRewind = flag('--rewind');
const rewindIntervalSec = Number(option('--rewind-interval', '5'));
const breakpointAddr = option('--breakpoint', null);
const traceDll = option('--trace-dll', null);
const onChangeCmd = option('--on-change', null);

if (!snapshotPath) {
	console.error('Usage: node --experimental-transform-types tooling/vm-dev-harness.mjs --snapshot <path.vds.br> [options]');
	console.error('  --watch src/dos,src/nt    Directories to watch for changes');
	console.error('  --rewind                  Auto-rewind on crash to the last good checkpoint');
	console.error('  --breakpoint 0x7FFE0000   Pause at address');
	console.error('  --trace-dll user32        Log every HLE call to that DLL');
	console.error('  --headless --screenshot /tmp/frame.png');
	process.exit(1);
}

console.log(`[vm-dev-harness] snapshot: ${snapshotPath}`);
console.log(`[vm-dev-harness] watching: ${watchDirs.map(d => relative(root, d)).join(', ')}`);
if (enableRewind) console.log(`[vm-dev-harness] rewind enabled, interval ${rewindIntervalSec}s`);
if (breakpointAddr) console.log(`[vm-dev-harness] breakpoint at ${breakpointAddr}`);
if (traceDll) console.log(`[vm-dev-harness] tracing ${traceDll}`);

// The actual hot-reload implementation is built by the agents:
// 1. Import vibeDos.ts and snapshot.ts dynamically
// 2. Create the machine, restore the snapshot
// 3. Start a file watcher on the watch dirs
// 4. On change: save state -> invalidate module cache -> re-import -> patch prototypes -> restore state -> continue
// 5. Rewind points: save a lightweight diff checkpoint every N seconds
// 6. On crash: if rewind is enabled, restore the last checkpoint, re-import, retry

console.log('[vm-dev-harness] TODO: agents will implement the hot-reload loop here');
console.log('[vm-dev-harness] This file is the scaffolding; the agent fills in the implementation.');
process.exit(0);
