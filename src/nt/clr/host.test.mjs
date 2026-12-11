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

const { AssemblyBuilder, T } = await import('./peBuilder.ts');
const { imageFromFile } = await import('./metadata.ts');
const { runManagedProcess, CLR_UNHANDLED_EXIT } = await import('./host.ts');

function buildLib() {
	const ab = new AssemblyBuilder('Lib');
	const util = ab.typeDef({ ns: 'Lib', name: 'Util', flags: 0x00100181, extends: ab.ref('System.Object') });
	util.method({
		name: 'Twice',
		sig: { ret: T.i4, params: [T.i4] },
		body: (il) => il.op('ldarg.0').op('ldarg.0').op('add').op('ret'),
	});
	return ab.build({ dll: true });
}

// static int Main(string[] args): prints a greeting, Math.Max(3, 4), Lib.Util.Twice(21) and
// args.Length, then returns 7 or calls Environment.Exit / throws depending on `tail`
function buildApp(tail) {
	const ab = new AssemblyBuilder('App');
	const con = ab.ref('System.Console');
	const wlS = ab.memberRef(con, 'WriteLine', { ret: T.void, params: [T.string] });
	const wlI = ab.memberRef(con, 'WriteLine', { ret: T.void, params: [T.i4] });
	const max = ab.memberRef(ab.ref('System.Math'), 'Max', { ret: T.i4, params: [T.i4, T.i4] });
	const twice = ab.memberRef(ab.ref('[Lib]Lib.Util'), 'Twice', { ret: T.i4, params: [T.i4] });
	const exit = ab.memberRef(ab.ref('System.Environment'), 'Exit', { ret: T.void, params: [T.i4] });
	const ioeCtor = ab.memberRef(ab.ref('System.InvalidOperationException'), '.ctor', {
		instance: true,
		ret: T.void,
		params: [T.string],
	});
	const prog = ab.typeDef({ name: 'Program', extends: ab.ref('System.Object') });
	const main = prog.method({
		name: 'Main',
		sig: { ret: T.i4, params: [T.arr(T.string)] },
		body: (il) => {
			il.ldstr('Hello from IL').op('call', wlS);
			il.ldc(3).ldc(4).op('call', max).op('call', wlI);
			il.ldc(21).op('call', twice).op('call', wlI);
			il.op('ldarg.0').op('ldlen').op('conv.i4').op('call', wlI);
			if (tail === 'exit') il.ldc(42).op('call', exit);
			if (tail === 'throw') il.ldstr('boom').op('newobj', ioeCtor).op('throw');
			il.ldc(7).op('ret');
		},
	});
	ab.setEntryPoint(main);
	return ab.build();
}

async function run(tail) {
	const lib = buildLib();
	let out = '';
	let err = '';
	const asked = [];
	const res = await runManagedProcess(imageFromFile(buildApp(tail)), {
		path: 'C:\\apps\\App.exe',
		args: ['a', 'b'],
		write: (stream, text) => {
			if (stream === 1) out += text;
			else err += text;
		},
		readAssembly: async (name, dir) => {
			asked.push(`${dir}${name}`);
			return name === 'Lib' ? lib : null;
		},
	});
	return { res, out, err, asked };
}

test('runManagedProcess runs Main with arguments and a private assembly', async () => {
	const { res, out, asked } = await run('return');
	assert.equal(out, 'Hello from IL\r\n4\r\n42\r\n2\r\n');
	assert.equal(res.exitCode, 7);
	assert.deepEqual(asked, ['C:\\apps\\Lib']);
});

test('Environment.Exit ends the process with its code', async () => {
	const { res } = await run('exit');
	assert.equal(res.exitCode, 42);
});

test('an unhandled exception prints the CLR banner and exits with 0xE0434352', async () => {
	const { res, err } = await run('throw');
	assert.equal(res.exitCode, CLR_UNHANDLED_EXIT);
	assert.match(err, /Unhandled Exception: System\.InvalidOperationException: boom/);
});
