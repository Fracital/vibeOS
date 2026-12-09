import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createRewriterSync } from '../../scripts/stomp/rewriter.mjs';

const wasmBytes = fs.readFileSync(new URL('../../scripts/stomp/core.wasm', import.meta.url));
const sharedWasmModule = new WebAssembly.Module(wasmBytes);

const NODE_PROFILE = {
	names: { api: '__vibeApi' },
	routedGlobals: ['process', 'globalThis', 'Buffer', 'window', 'location', 'eval', 'Function'],
	passes: {
		imports: true,
		bareImports: true,
		globals: true,
		eval: true,
		postMessage: false,
		memberAccess: false,
		functionMarks: false,
		stripDebugger: false,
		cjs: true,
		importMeta: true,
		safeGlobals: true,
	},
};

const REPL_PROFILE = {
	names: { api: '__vibeRepl' },
	passes: {
		imports: true,
		bareImports: true,
		globals: false,
		eval: false,
		postMessage: false,
		memberAccess: false,
		functionMarks: false,
		stripDebugger: false,
		cjs: false,
		importMeta: true,
		safeGlobals: false,
	},
};

const nodeRewriter = createRewriterSync(sharedWasmModule, NODE_PROFILE);
const replRewriter = createRewriterSync(sharedWasmModule, REPL_PROFILE);

test('pass.cjs rewrites unshadowed require and preserves lexically shadowed require', () => {
	const source = [
		'const fs = require("node:fs");',
		'const resolved = require.resolve("./mod");',
		'const cache = require.cache;',
		'const kind = typeof require;',
		'function withParam(require) { return require("x"); }',
		'{ const require = createRequire("file:///app.js"); require("y"); }',
	].join('\n');

	const { code } = nodeRewriter.rewrite(source, { url: 'file:///app/index.cjs' });

	assert.ok(code.includes('__vibeApi.require("node:fs")'), `expected require() rewrite: ${code}`);
	assert.ok(code.includes('__vibeApi.require.resolve("./mod")'), `expected require.resolve rewrite: ${code}`);
	assert.ok(code.includes('__vibeApi.require.cache'), `expected require.cache rewrite: ${code}`);
	assert.ok(code.includes('typeof __vibeApi.require'), `expected typeof require rewrite: ${code}`);
	assert.ok(code.includes('function withParam(require) { return require("x"); }'), `expected shadowed param untouched: ${code}`);
	assert.ok(code.includes('{ const require = createRequire("file:///app.js"); require("y"); }'), `expected shadowed block binding untouched: ${code}`);
});

test('pass.importMeta routes import.meta.url, dirname, and resolve through api.meta(url)', () => {
	const url = 'file:///home/user/workspace/app.mjs';
	const source = 'export const info = [import.meta.url, import.meta.dirname, import.meta.resolve("./helper.mjs")];';

	const { code } = nodeRewriter.rewrite(source, { module: true, url });

	assert.ok(code.includes(`__vibeApi.meta("${url}").url`), `expected import.meta.url rewrite: ${code}`);
	assert.ok(code.includes(`__vibeApi.meta("${url}").dirname`), `expected import.meta.dirname rewrite: ${code}`);
	assert.ok(code.includes(`__vibeApi.meta("${url}").resolve("./helper.mjs")`), `expected import.meta.resolve rewrite: ${code}`);
	assert.ok(!code.includes('import.meta'), `expected no raw import.meta left: ${code}`);
});

test('pass.safeGlobals guards undeclared globals so Web Workers never throw ReferenceError', () => {
	const source = 'const w = typeof window; const p = process;';
	const { code } = nodeRewriter.rewrite(source, { url: 'file:///worker.js' });

	assert.ok(code.includes('typeof window < "u" ? window : void 0'), `expected safe window guard: ${code}`);
	assert.ok(code.includes('typeof process < "u" ? process : void 0'), `expected safe process guard: ${code}`);

	// Execute in a bare VM context where neither window nor process is defined.
	const seen = [];
	const sandbox = {
		__vibeApi: {
			get(value, name) {
				seen.push([name, value]);
				return name === 'process' ? { pid: 42 } : value;
			},
		},
	};
	const result = vm.runInNewContext(`${code}\n({ w, p })`, sandbox);
	assert.equal(result.w, 'undefined');
	assert.deepEqual(result.p, { pid: 42 });
	assert.deepEqual(seen, [
		['window', undefined],
		['process', undefined],
	]);
});

test('pass.bareImports routes bare specifiers through resolveImport', () => {
	const calls = [];
	const source = 'import fs from "node:fs";\nexport const read = fs.readFileSync;';
	const { code } = nodeRewriter.rewrite(source, {
		module: true,
		url: 'file:///home/user/index.mjs',
		resolveImport(specifier, context) {
			calls.push({ specifier, context });
			if (specifier === 'node:fs') return '/vibe-builtins/node-fs.mjs';
			return specifier;
		},
	});

	assert.ok(code.includes('import fs from "/vibe-builtins/node-fs.mjs"'), `expected resolved bare import: ${code}`);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].specifier, 'node:fs');
	assert.equal(calls[0].context.url, 'file:///home/user/index.mjs');
});

test('SourceMap v3 supports external maps with sources, sourceRoot, and mappings', () => {
	const source = 'const fs = require("node:fs");\nconst pid = process.pid;\n';
	const result = nodeRewriter.rewrite(source, {
		url: 'file:///home/user/app.js',
		sourceMap: 'external',
		sourceRoot: 'file:///home/user/',
		sourceFile: 'app.js',
		file: 'app.rewritten.js',
	});

	assert.ok(result.map, 'expected external map object');
	assert.equal(result.map.version, 3);
	assert.deepEqual(result.map.sources, ['app.js']);
	assert.equal(result.map.sourceRoot, 'file:///home/user/');
	assert.equal(result.map.file, 'app.rewritten.js');
	assert.equal(typeof result.map.mappings, 'string');
	assert.ok(result.map.mappings.length > 0, 'expected non-empty VLQ mappings');
	assert.deepEqual(result.map.sourcesContent, [source]);
	assert.ok(!result.code.includes('//# sourceMappingURL='), 'external mode must not append inline URL');
});

test('SourceMap v3 supports inline base64 data URLs matching map payload', () => {
	const source = 'const fs = require("node:fs");\nconsole.log(fs);\n';
	const result = nodeRewriter.rewrite(source, {
		url: 'file:///home/user/inline.js',
		sourceMap: 'inline',
		sourceRoot: 'vibeos://guest/',
		sourceFile: 'inline.js',
	});

	const prefix = '//# sourceMappingURL=data:application/json;charset=utf-8;base64,';
	const idx = result.code.lastIndexOf(prefix);
	assert.ok(idx !== -1, `expected inline sourceMappingURL comment: ${result.code}`);
	const encoded = result.code.slice(idx + prefix.length).trim();
	const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));

	assert.equal(decoded.version, 3);
	assert.deepEqual(decoded.sources, ['inline.js']);
	assert.equal(decoded.sourceRoot, 'vibeos://guest/');
	assert.equal(decoded.mappings, result.map.mappings);
	assert.deepEqual(decoded.sourcesContent, [source]);
});

test('REPL profile rewrites dynamic import and import.meta without touching CJS or strings', () => {
	const scriptOut = replRewriter.rewrite('import("node:fs"); "import(\\"nope\\")"; require("fs"); process.pid;', {
		module: false,
		url: 'repl:///session',
	});
	assert.ok(scriptOut.code.includes('__vibeRepl.import("repl:///session", "node:fs")'), scriptOut.code);
	assert.ok(scriptOut.code.includes('"import(\\"nope\\")"'), scriptOut.code);
	assert.ok(scriptOut.code.includes('require("fs")'), scriptOut.code);
	assert.ok(scriptOut.code.includes('process.pid'), scriptOut.code);
	assert.ok(!scriptOut.code.includes('__vibeRepl.require'), scriptOut.code);

	const metaOut = replRewriter.rewrite('import.meta.url', {
		module: true,
		url: 'repl:///session',
	});
	assert.ok(metaOut.code.includes('__vibeRepl.meta("repl:///session").url'), metaOut.code);
});
