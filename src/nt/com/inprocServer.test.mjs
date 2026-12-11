import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('../x86hle/memory.ts');
const { InprocServerActivator, formatClsid, REGDB_E_CLASSNOTREG, CO_E_DLLNOTFOUND, S_OK } = await import('./inprocServer.ts');

const CLSID = '{2179C5D3-EBFF-11CF-B6FD-00AA00B4E220}';
const ALIAS = '{11111111-2222-3333-4444-555555555555}';

function writeGuid(mem, p, text) {
	const m = /\{(\w{8})-(\w{4})-(\w{4})-(\w{4})-(\w{12})\}/.exec(text);
	mem.writeU32(p, parseInt(m[1], 16) >>> 0);
	mem.writeU16(p + 4, parseInt(m[2], 16));
	mem.writeU16(p + 6, parseInt(m[3], 16));
	const tail = m[4] + m[5];
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(tail.slice(i * 2, i * 2 + 2), 16));
}

// a guest-side server: DllGetClassObject hands out a factory whose CreateInstance writes a
// fixed object pointer; the "functions" are addresses the fake invokeStdcall switches on
function setup(registry) {
	const mem = new GuestMemory(16, 16);
	const factory = mem.heapAlloc(64, true);
	const vtable = mem.heapAlloc(64, true);
	const FN_GETCLASSOBJECT = 0x1000;
	const FN_QI = 0x2000;
	const FN_CREATE = 0x2003;
	mem.writeU32(factory, vtable);
	mem.writeU32(vtable, FN_QI);
	mem.writeU32(vtable + 12, FN_CREATE);
	const calls = [];
	const loads = [];
	const activator = new InprocServerActivator({
		mem,
		queryString: (path, name) => (name === '' ? registry[path.toUpperCase()] ?? null : null),
		expandEnv: (t) => t.replace('%SystemRoot%', 'C:\\WINDOWS'),
		loadLibrary: async (path) => {
			loads.push(path);
			return path.endsWith('nsplay.ocx') ? 0x1000_0000 : 0;
		},
		realProcAddress: (h, name) => (h === 0x1000_0000 && name === 'DllGetClassObject' ? FN_GETCLASSOBJECT : 0),
		invokeStdcall: async (fn, args) => {
			calls.push([fn, formatClsid(mem, args[0])]);
			if (fn === FN_GETCLASSOBJECT) {
				mem.writeU32(args[2], factory);
				return 0;
			}
			if (fn === FN_CREATE) {
				mem.writeU32(args[3], 0xabcd0);
				return 0;
			}
			if (fn === FN_QI) {
				mem.writeU32(args[2], factory);
				return 0;
			}
			return 0x80004005;
		},
	});
	return { mem, activator, calls, loads, factory };
}

test('CoCreateInstance activates the InprocServer32 of HKCR\\CLSID once and caches the factory', async () => {
	const { mem, activator, calls, loads } = setup({
		[`HKCR\\CLSID\\${CLSID}\\INPROCSERVER32`]: '"%SystemRoot%\\system32\\nsplay.ocx"',
	});
	const rclsid = mem.heapAlloc(16, true);
	const ppv = mem.heapAlloc(4, true);
	writeGuid(mem, rclsid, CLSID);
	assert.equal(await activator.createInstance(rclsid, 0, 0, ppv), S_OK);
	assert.equal(mem.readU32(ppv), 0xabcd0);
	assert.equal(await activator.createInstance(rclsid, 0, 0, ppv), S_OK);
	assert.deepEqual(loads, ['C:\\WINDOWS\\system32\\nsplay.ocx']);
	assert.equal(calls.filter((c) => c[0] === 0x1000).length, 1);
});

test('TreatAs redirects to the emulating class', async () => {
	const { mem, activator, calls } = setup({
		[`HKCR\\CLSID\\${ALIAS}\\TREATAS`]: CLSID,
		[`HKCR\\CLSID\\${CLSID}\\INPROCSERVER32`]: 'nsplay.ocx',
	});
	const rclsid = mem.heapAlloc(16, true);
	const ppv = mem.heapAlloc(4, true);
	writeGuid(mem, rclsid, ALIAS);
	assert.equal(await activator.getClassObject(rclsid, 0, ppv), S_OK);
	assert.equal(calls[0][1], CLSID);
});

test('unregistered and unloadable servers fail with the ole32 HRESULTs and clear *ppv', async () => {
	const { mem, activator } = setup({ [`HKCR\\CLSID\\${ALIAS}\\INPROCSERVER32`]: 'missing.dll' });
	const rclsid = mem.heapAlloc(16, true);
	const ppv = mem.heapAlloc(4, true);
	mem.writeU32(ppv, 0xdead);
	writeGuid(mem, rclsid, CLSID);
	assert.equal(await activator.createInstance(rclsid, 0, 0, ppv), REGDB_E_CLASSNOTREG);
	assert.equal(mem.readU32(ppv), 0);
	writeGuid(mem, rclsid, ALIAS);
	assert.equal(await activator.createInstance(rclsid, 0, 0, ppv), CO_E_DLLNOTFOUND);
});
