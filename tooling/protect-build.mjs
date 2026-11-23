// Protect a fresh production build in place with estrogen, then run the leak
// gate (tooling/leak-gate.mjs). The last step of `npm run build` (dist/) and
// `npm run build:lite` (dist-lite/); docs/BUILD_VARIANTS.md describes both.
//
//   node tooling/protect-build.mjs <dir>
//
// estrogen (npm @sysce/estrogen, or ESTROGEN_BINARY) compiles every served script
// to its bytecode VM, minifies HTML, CSS and SVG, and fails closed on any
// canary from estrogen.canaries.json. It must run on fresh Astro output: a
// second run skips files that carry its header.
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estrogenBinary, estrogenVersion, runGate } from './leak-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dirArg = process.argv[2];
if(!dirArg || process.argv.length > 3){
	console.error('usage: node tooling/protect-build.mjs <dir>');
	process.exit(2);
}
const dir = resolve(dirArg);
const version = estrogenVersion();
const started = Date.now();
const run = spawnSync(estrogenBinary(), ['-c', join(root, 'estrogen.toml'), '--canary', join(root, 'estrogen.canaries.json'), dir], {stdio: 'inherit'});
if(run.status !== 0){
	console.error(`protect-build: estrogen ${version.text} exited ${run.status ?? run.signal} on ${relative(root, dir)}; the build is not protected`);
	process.exit(1);
}
console.log(`protect-build: estrogen ${version.text} protected ${relative(root, dir)} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
const result = await runGate(dir);
process.exit(result.failures.length ? 1 : 0);
