// Unit test for the staged Dusk patches behind `npm i` failing with
// "'#' not followed by identifier" (Firefox) or "Invalid or unexpected
// token" (Chromium): a plain host binary run through ProcessManager.spawn,
// and a BOM or hashbang at the start of a file each Dusk loader evaluates.
// It runs the exact patched fragments, not copies of them.
//   node --max-old-space-size=2048 tooling/test-dusk-hashbang.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { patchDuskBackend } from './patch-dusk-backend.mjs';
import { WORLD_CHUNK, patchDuskPath } from './patch-dusk-path.mjs';
import { NODE_ENTRY_CHUNK, patchDuskNodeEntry } from './patch-dusk-node-entry.mjs';

const lib = new URL('../node_modules/@nightnetwork/dusk/lib/', import.meta.url);
const main = patchDuskBackend(readFileSync(new URL('duskjs.js', lib), 'utf8')).patched;
const guest = (patched, prefix, trailer) => runInNewContext(patched.slice(prefix.length, patched.indexOf(trailer)));
const world = guest(patchDuskPath(readFileSync(new URL('chunks/' + WORLD_CHUNK, lib), 'utf8')).patched, 'const world = ', ';\nexport {\n  world as default\n};');
const nodeEntry = guest(patchDuskNodeEntry(readFileSync(new URL('chunks/' + NODE_ENTRY_CHUNK, lib), 'utf8')).patched, 'const binaryEntry = ', ';\nexport {\n  binaryEntry as default\n};');

let cases = 0;
const test = async (name, body) => {
	await body();
	cases++;
	console.log('HASHBANG_CASE ' + JSON.stringify({ name, pass: true }));
};
// A slice of source from `from` through the first `end` after it.
const fragment = (text, from, end) => {
	const at = text.indexOf(from);
	assert.ok(at >= 0, 'missing ' + from);
	assert.equal(text.indexOf(from, at + 1), -1, 'duplicated ' + from);
	return text.slice(at, text.indexOf(end, at + from.length) + end.length);
};
const BOM = '\uFEFF';
const files = {
	'hashbang': '#!/usr/bin/env node\nmodule.exports = 42;\n',
	'BOM then hashbang': BOM + '#!/usr/bin/env node\nmodule.exports = 42;\n',
	'BOM only': BOM + 'module.exports = 42;\n',
	'plain': 'module.exports = 42;\n',
};
// The CommonJS wrapper both loaders build around the stripped source.
const wrap = (source) => {
	const module = { exports: {} };
	(0, eval)('(function(exports, require, module, __filename, __dirname){' + source + '\n})')(module.exports, null, module, '/f.js', '/');
	return module.exports;
};

await test('spawn falls back to a plain host binary as a stream', async () => {
	assert.ok(main.includes('const streamingHostBinary = this.streamingHostBinaries.get(cmd) ?? this.hostBinaryStream(cmd, stdinBytes);'));
	const method = fragment(main, '  hostBinaryStream(cmd, stdinBytes) {', '\n  }\n');
	const Manager = new Function('return class {' + method + '}')();
	const pm = new Manager();
	pm.hostBinaries = new Map([['/bin/npm', async (context) => ({ stdout: 'out:' + context.args.join(' ') + ':' + context.cwd, stderr: new Uint8Array([69]), status: 3, stdin: context.stdin })]]);
	assert.equal(pm.hostBinaryStream('/bin/missing'), undefined);
	const written = [];
	const stream = pm.hostBinaryStream('/bin/npm', new Uint8Array([7]));
	const run = stream({ args: ['npm', 'i'], cwd: '/home/user', env: {}, stdout: async (b) => written.push(['out', new TextDecoder().decode(b)]), stderr: async (b) => written.push(['err', Array.from(b)]) });
	assert.equal(typeof run.kill, 'function');
	assert.equal(await run.exit, 3);
	assert.deepEqual(written, [['out', 'out:npm i:/home/user'], ['err', [69]]]);
});

await test('a host binary with no output and no status exits 0', async () => {
	const Manager = new Function('return class {' + fragment(main, '  hostBinaryStream(cmd, stdinBytes) {', '\n  }\n') + '}')();
	const pm = new Manager();
	let seen;
	pm.hostBinaries = new Map([['/bin/dpm', async (context) => ((seen = context), {})]]);
	let writes = 0;
	const run = pm.hostBinaryStream('/bin/dpm', undefined)({ args: [], cwd: '/', env: { A: '1' }, stdout: async () => writes++, stderr: async () => writes++ });
	assert.equal(await run.exit, 0);
	assert.equal(writes, 0);
	assert.ok(!('stdin' in seen));
});

await test('the entry body fallback strips a BOM and hashbang before new Function', () => {
	const literal = fragment(main, '      body = `(new Function(__fs.readFile(${JSON.stringify(cmd)})', ';`;');
	const make = new Function('cmd', 'return ' + literal.slice('      body = '.length, -1));
	const body = make('/home/user/x.js');
	const regex = (0, eval)(body.slice(body.indexOf('.replace(') + 9, body.indexOf(', "")')));
	for (const [name, text] of Object.entries(files)) {
		const stripped = text.replace(regex, '');
		assert.equal(new Function('module', stripped.replace('module.exports = 42;', 'return 42;'))(), 42, name);
		assert.equal(stripped.split('\n').length, text.split('\n').length, name + ' keeps its lines');
	}
});

for (const [label, source, from] of [
	['world require()', world, 'if(source.charCodeAt(0)===65279'],
	['node FILE', nodeEntry, 'if(source.charCodeAt(0)===65279'],
]) {
	const check = fragment(source, from, '}');
	for (const [name, text] of Object.entries(files))
		await test(label + ': ' + name, () => {
			const stripped = new Function('source', check + ';return source')(text);
			assert.equal(wrap(stripped), 42);
		});
}

for (const [name, text] of Object.entries(files))
	await test('world import: ' + name, () => {
		const check = fragment(world, 'source.charCodeAt(0)===65279&&(source=source.slice(1)),source.startsWith("#!")&&', ';');
		const stripped = new Function('source', check + 'return source')(text.replace('module.exports = 42;', 'globalThis.__hashbangValue = 42;'));
		assert.ok(!stripped.startsWith(BOM) && !stripped.startsWith('#!'));
		(0, eval)('var __unused;' + stripped);
		assert.equal(globalThis.__hashbangValue, 42);
		delete globalThis.__hashbangValue;
	});

console.log('HASHBANG_SUMMARY ' + JSON.stringify({ cases, failures: 0 }));
