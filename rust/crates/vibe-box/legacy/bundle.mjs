#!/usr/bin/env node
// Bundles legacy/engine.ts and the TypeScript vibeDOS engine it imports (src/dos) into one ES
// module for the V8 isolate inside vibebox (--engine=legacy). Rolldown comes from the repository's
// own node_modules (vite depends on it), so this adds no dependency.
//
//   node bundle.mjs <out-dir>
//
// Writes <out-dir>/vibedos.mjs and <out-dir>/inputs.txt, one absolute source path per line.
// vibebox compares the inputs' mtimes against the bundle to decide when to rebuild, and polls
// the same list for hot reload.

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(homedir(), '.cache/vibebox/legacy'));
mkdirSync(out, { recursive: true });

const t0 = performance.now();
const bundle = await rolldown({
	input: join(here, 'engine.ts'),
	platform: 'neutral',
	logLevel: 'warn',
	treeshake: true,
});
const { output } = await bundle.generate({ format: 'esm', codeSplitting: false, sourcemap: false });
await bundle.close();
const chunk = output.find((o) => o.type === 'chunk' && o.isEntry);
if (!chunk) throw new Error('rolldown produced no entry chunk');

// write then rename, so a vibebox reading the bundle mid-rebuild never sees half a file
const tmp = join(out, `vibedos.mjs.${process.pid}`);
writeFileSync(tmp, chunk.code);
renameSync(tmp, join(out, 'vibedos.mjs'));
const inputs = chunk.moduleIds.filter((id) => id.startsWith('/')).sort();
writeFileSync(join(out, 'inputs.txt'), inputs.join('\n') + '\n');
console.log(`bundled ${inputs.length} modules, ${(chunk.code.length / 1e6).toFixed(2)} MB in ${(performance.now() - t0).toFixed(0)} ms`);
