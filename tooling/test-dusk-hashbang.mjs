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

await test('a host binary that throws reports the error on stderr and exits 1', async () => {
	const Manager = new Function('return class {' + fragment(main, '  hostBinaryStream(cmd, stdinBytes) {', '\n  }\n') + '}')();
	const pm = new Manager();
	pm.hostBinaries = new Map([['/bin/npm', async () => { throw Error('Failed to fetch dynamically imported module'); }]]);
	let err = '';
	const run = pm.hostBinaryStream('/bin/npm')({ args: [], cwd: '/', env: {}, stdout: async () => {}, stderr: async (b) => (err += new TextDecoder().decode(b)) });
	assert.equal(await run.exit, 1);
	assert.equal(err, 'npm: Failed to fetch dynamically imported module\n');
});

await test('dpm loads from the staged module, not a bare specifier', () => {
	assert.ok(!main.includes('import("@nightnetwork/dpm")'));
	assert.ok(main.includes('createDpmWasmCommandLoader(() => import("./dpm/dpm_wasm.js"), dpmWasmUrl);'));
	const staged = new URL('../public/dusk/', import.meta.url);
	const stage = readFileSync(new URL('stage-dusk.mjs', import.meta.url), 'utf8');
	assert.ok(stage.includes("cpSync(join(dpm, 'dist/dpm_wasm.js'), join(target, 'dpm', 'dpm_wasm.js'));"), String(staged));
});

await test('npm installs package.json dependencies for a bare install and reports its version', async () => {
	const frag = fragment(main, '    const npmCli = async (context, args) => {', '\n    };\n');
	const calls = [];
	const runDpm = async (context) => (calls.push(context.args), { status: 0, stdout: 'dpm ' + context.args.join(' '), stderr: '' });
	const files = new Map([['/p/package.json', JSON.stringify({ dependencies: { 'left-pad': '^1.3.0' }, devDependencies: { 'is-number': '7.0.0' } })], ['/bad/package.json', '{']]);
	const fs = { exists: async (p) => files.has(p), readFile: async (p) => files.get(p) };
	const npmCli = new Function('runDpm', 'return function () {' + frag + 'return npmCli; }')(runDpm).call({ fs });
	assert.deepEqual(await npmCli({ cwd: '/p' }, ['--version']), { status: 0, stdout: '1.0.0\n', stderr: '' });
	assert.equal((await npmCli({ cwd: '/empty' }, ['i'])).stdout, 'up to date, no dependencies to install\n');
	assert.equal((await npmCli({ cwd: '/empty/' }, ['install'])).status, 0);
	assert.equal((await npmCli({ cwd: '/bad' }, ['i'])).status, 1);
	await npmCli({ cwd: '/p/' }, ['i']);
	await npmCli({ cwd: '/p' }, ['install', '-D', 'left-pad']);
	await npmCli({ cwd: '/p' }, ['exec', 'tsc']);
	assert.deepEqual(calls, [['npm', 'install', 'left-pad@^1.3.0', 'is-number@7.0.0'], ['npm', 'install', 'left-pad'], ['npm', 'exec', 'tsc']]);
	assert.ok(main.includes('this.registerHostBinary("/bin/npx", (context) => context.args[0] === "--version" || context.args[0] === "-v" ? npmCli(context, ["--version"])'));
});

// The node entry and world fragments with a stand-in process and path module.
const pathModule = { resolve: (from, p) => (p.startsWith('/') ? p : (from.replace(/\/+$/, '') + '/' + p).replace(/\/\.\//g, '/')) };
await test('node FILE resolves a relative script from the working directory', () => {
	const head = fragment(nodeEntry, 'runScript=async path=>{path=', ';');
	const resolve = new Function('globalThis', 'path', head.slice('runScript=async path=>{'.length) + 'return path');
	const g = { process: { cwd: () => '/home/user/app' }, require: (name) => (assert.equal(name, 'path'), pathModule) };
	assert.equal(resolve(g, 'bom.js'), '/home/user/app/bom.js');
	assert.equal(resolve(g, './bom.js'), '/home/user/app/bom.js');
	assert.equal(resolve(g, '/tmp/x.js'), '/tmp/x.js');
});

await test('node FILE gives the script a require from its own directory', () => {
	const line = fragment(nodeEntry, 'let dir=path.split("/").slice(0,-1).join("/")||"/",req=', ';');
	const pick = new Function('globalThis', 'path', line + 'return [dir,req]');
	const g = { require: 'root', __duskRequireFrom: (dir) => 'from:' + dir };
	assert.deepEqual(pick(g, '/home/user/app/bom.js'), ['/home/user/app', 'from:/home/user/app']);
});

await test('node -e requires from the working directory', () => {
	const head = fragment(nodeEntry, 'try{globalThis.__duskRequireFrom&&(globalThis.require=', ';');
	const g = { process: { cwd: () => '/home/user/app' }, require: 'root', __duskRequireFrom: (dir) => 'from:' + dir };
	new Function('globalThis', head.slice(4))(g);
	assert.equal(g.require, 'from:/home/user/app');
});

await test('a top-level import() resolves from the working directory', () => {
	const line = fragment(world, 'globalThis.__import__=request2=>loader.import(request2,', '[eval]")');
	for (const [cwd, parent] of [['/home/user/app', '/home/user/app/[eval]'], ['/home/user/app/', '/home/user/app/[eval]'], ['/', '/[eval]'], [null, '/[eval]']]) {
		const g = cwd === null ? {} : { process: { cwd: () => cwd } };
		const loader = { import: (request, from) => [request, from] };
		new Function('globalThis', 'loader', line)(g, loader);
		assert.deepEqual(g.__import__('./hb.mjs'), ['./hb.mjs', parent]);
		// The loader resolves from dirOf2(parent), which is the cwd.
		assert.equal(parent.split('/').slice(0, -1).join('/') || '/', (cwd ?? '/').replace(/(.)\/+$/, '$1'));
	}
});

console.log('HASHBANG_SUMMARY ' + JSON.stringify({ cases, failures: 0 }));
