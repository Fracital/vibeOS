#!/usr/bin/env node
// Bundles a vibeOS TypeScript entry into one classic script for a vibeNative isolate
// (rust/crates/vibe-box/src/native). CSS imports are collected into <out>.css in import order
// (the app's document links it), `?raw` and `?url` imports become strings, and modules can be
// swapped for native shims. Rolldown comes from the repository's node_modules (vite depends on it).
//
//   node bundle.mjs <entry.ts> <out.js> [--alias module=replacement.ts]... [--define NAME=json]...
//
// Writes <out.js>, <out.css> and <out.inputs.txt> (one absolute source path per line, for
// staleness checks).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { rolldown } from 'rolldown';

const args = process.argv.slice(2);
const entry = resolve(args[0]);
const out = resolve(args[1]);
const repo = resolve(dirname(new URL(import.meta.url).pathname), '../../../..');
const aliases = new Map();
const define = {};
for (let i = 2; i < args.length; i++) {
	if (args[i] === '--alias') {
		const [k, v] = args[++i].split('=');
		aliases.set(k, resolve(v));
	} else if (args[i] === '--define') {
		const [k, ...v] = args[++i].split('=');
		define[k] = v.join('=');
	}
}

const css = [];
const plugin = {
	name: 'vibenative',
	resolveId(id, importer) {
		const bare = id.split('?')[0];
		for (const [k, v] of aliases) {
			if (bare === k || bare.endsWith('/' + k) || bare.endsWith('/' + k + '.ts')) return v;
		}
		if (id.includes('?')) {
			const p = resolve(importer ? dirname(importer) : repo, bare.startsWith('/') ? repo + bare : bare);
			return '\0vn:' + p + '?' + id.split('?')[1];
		}
		return null;
	},
	load(id) {
		if (id.startsWith('\0vn:')) {
			const [p, q] = id.slice(4).split('?');
			if (q.startsWith('raw')) return 'export default ' + JSON.stringify(readFileSync(p, 'utf8')) + ';';
			if (q.startsWith('url')) return 'export default ' + JSON.stringify('/' + relative(resolve(repo, 'public'), p)) + ';';
			if (q.startsWith('worker')) return 'export default class { constructor() { throw new Error("Worker is not available in vibeNative"); } };';
			return 'export default ' + JSON.stringify(readFileSync(p, 'utf8')) + ';';
		}
		if (id.endsWith('.css')) {
			css.push({ id, text: readFileSync(id, 'utf8') });
			return { code: 'export default undefined;', moduleType: 'js' };
		}
		return null;
	},
};

const buildTimeMs = Number(process.env.VIBEOS_BUILD_TIME_MS) || Date.now();
const t0 = performance.now();
const bundle = await rolldown({
	input: entry,
	platform: 'browser',
	logLevel: 'warn',
	treeshake: true,
	plugins: [plugin],
	transform: { define: { '__VIBEOS_BUILD_TIME__': String(buildTimeMs), 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.SSR': 'false', 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.MODE': '"production"', 'import.meta.hot': 'undefined', ...define } },
});
const { output } = await bundle.generate({ format: 'iife', codeSplitting: false, sourcemap: false, minify: true });
await bundle.close();
const chunk = output.find((o) => o.type === 'chunk' && o.isEntry);
if (!chunk) throw new Error('rolldown produced no entry chunk');
mkdirSync(dirname(out), { recursive: true });
const write = (p, text) => {
	const tmp = p + '.' + process.pid;
	writeFileSync(tmp, text);
	renameSync(tmp, p);
};
write(out, chunk.code);
// url()s in the collected sheets are rewritten to root paths: the sheet lives next to the bundle,
// not next to its sources
const pub = resolve(repo, 'public');
const cssText = css.map(({ id, text }) => `/* ${relative(repo, id)} */\n` + text.replace(/url\((['"]?)(?!data:|https?:|\/|#)([^'")]+)\1\)/g, (m, q, u) => {
	const abs = resolve(dirname(id), u);
	return abs.startsWith(pub) ? `url(${q}/${relative(pub, abs)}${q})` : m;
})).join('\n');
write(out.replace(/\.js$/, '') + '.css', cssText);
const inputs = [...chunk.moduleIds.filter((id) => id.startsWith('/')), ...css.map((c) => c.id)].sort();
write(out.replace(/\.js$/, '') + '.inputs.txt', inputs.join('\n') + '\n');
console.log(`bundled ${inputs.length} modules, ${(chunk.code.length / 1e6).toFixed(2)} MB JS, ${(cssText.length / 1e3).toFixed(0)} kB CSS in ${(performance.now() - t0).toFixed(0)} ms`);
