import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('../x86hle/runner.ts');
const { AssemblyBuilder, T } = await import('./peBuilder.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

// in-memory NtFsLike, enough for kernel.init()
function memoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const parents = (p) => {
		let cur = '';
		for (const part of p.split('/').filter(Boolean).slice(0, -1)) dirs.add((cur += '/' + part));
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			if (!files.has(p)) throw enoent(p);
			return dec.decode(files.get(p));
		},
		async writeFile(p, d) {
			parents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			if (!files.has(p)) throw enoent(p);
			return new Uint8Array(files.get(p));
		},
		async writeFileBytes(p, d) {
			parents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const k of [...dirs, ...files.keys()]) {
				if (k !== p && k.startsWith(prefix)) names.add(k.slice(prefix.length).split('/')[0]);
			}
			return [...names];
		},
		async mkdir(p) {
			parents(p + '/x');
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			if (files.has(p)) return { isDirectory: false, size: files.get(p).length, mtimeMs: 0 };
			throw enoent(p);
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

test('a managed exe runs through mscoree.dll!_CorExeMain on the Win32 HLE', async () => {
	const ab = new AssemblyBuilder('Hello');
	const con = ab.ref('System.Console');
	const wlS = ab.memberRef(con, 'WriteLine', { ret: T.void, params: [T.string] });
	const wlI = ab.memberRef(con, 'WriteLine', { ret: T.void, params: [T.i4] });
	const prog = ab.typeDef({ name: 'Program', extends: ab.ref('System.Object') });
	const main = prog.method({
		name: 'Main',
		sig: { ret: T.i4, params: [] },
		body: (il) => il.ldstr('Hello, .NET').op('call', wlS).ldc(6).ldc(7).op('mul').op('call', wlI).ldc(3).op('ret'),
	});
	ab.setEntryPoint(main);
	const kernel = new NtKernel(memoryFs());
	await kernel.init();
	const res = await new X86HleKernel({ kernel }).runPe(ab.build({ subsystem: 3 }));
	assert.equal(res.exited, true);
	assert.equal(res.stdout.replace(/\r/g, ''), 'Hello, .NET\n42\n');
	assert.equal(res.exitCode, 3);
});
