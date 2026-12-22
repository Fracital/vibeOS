import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const wasmDir = new URL('../../public/vibedos-wasm/', import.meta.url);

function makeStubImports(mod) {
	const imports = {};
	for (const imp of WebAssembly.Module.imports(mod)) {
		if (!imports[imp.module]) imports[imp.module] = {};
		if (imp.kind === 'function') {
			imports[imp.module][imp.name] = () => 0;
		} else if (imp.kind === 'memory') {
			imports[imp.module][imp.name] = new WebAssembly.Memory({ initial: 16 });
		} else if (imp.kind === 'global') {
			imports[imp.module][imp.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
		}
	}
	return imports;
}

function writeCStr(mem, addr, str) {
	const bytes = new Uint8Array(mem.buffer);
	for (let i = 0; i < str.length; i++) bytes[addr + i] = str.charCodeAt(i);
	bytes[addr + str.length] = 0;
	return addr;
}

const EXPECTED_BINARIES = [
	'msdos-wasm-asm.wasm',
	'msdos-inc-lib.wasm',
	'msdos-kstring.wasm',
	'msdos-fc.wasm',
	'msdos-join.wasm',
	'msdos-subst.wasm',
	'msdos-mem.wasm',
	'msdos-replace.wasm',
	'msdos-filesys.wasm',
	'msdos-backup.wasm',
	'msdos-emm.wasm',
	'msdos-mapdma.wasm',
	'msdos-smartdrv.wasm',
];

test('public/vibedos-wasm/msdos-wasm-asm.wasm executes all native wasm32 asm helpers with 0 imports', async () => {
	const bytes = fs.readFileSync(new URL('msdos-wasm-asm.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const { instance } = await WebAssembly.instantiate(bytes, {});
	const ex = instance.exports;

	assert.equal(ex.__msdos_mk_fp(0x1000, 0x0020), 0x10020);
	assert.equal(ex.__msdos_fp_seg(0x10025), 0x1002);
	assert.equal(ex.__msdos_fp_off(0x10025), 0x05);
	assert.equal(ex.__msdos_pack_far(0x1234, 0x5678) >>> 0, 0x12345678);

	assert.equal(ex.__msdos_get_irq_enabled(), 1);
	ex._disable();
	assert.equal(ex.__msdos_get_irq_enabled(), 0);
	ex._enable();
	assert.equal(ex.__msdos_get_irq_enabled(), 1);

	ex.__msdos_set_regs_ds(0x2345);
	ex.__msdos_set_regs_es(0x6789);
	assert.equal(ex.__msdos_get_regs_ds(), 0x2345);
	assert.equal(ex.__msdos_get_regs_es(), 0x6789);

	assert.equal(ex.outp(0x60, 0xab), 0xab);
	assert.equal(ex.inp(0x60), 0xab);
	assert.equal(ex.__msdos_ror8(0x81, 1), 0xc0);
	assert.equal(ex.__msdos_rol8(0x81, 1), 0x03);

	ex.__msdos_pokeb(64, 0x5a);
	assert.equal(ex.__msdos_peekb(64), 0x5a);

	assert.equal(ex.__msdos_get_version(), 0x0004);
	assert.equal(ex.__msdos_muldiv16(100, 50, 25), 200);
	assert.equal(ex.__msdos_muldiv16(100, 50, 0), 0);
});

for (const file of EXPECTED_BINARIES.slice(1)) {
	test(`public/vibedos-wasm/${file} parses, instantiates, and runs CRT/DOS version check`, async () => {
		const bytes = fs.readFileSync(new URL(file, wasmDir));
		assert.ok(bytes.length > 10_000, `expected real binary > 10 KB, got ${bytes.length}`);
		const mod = new WebAssembly.Module(bytes);
		const imports = makeStubImports(mod);
		const instance = await WebAssembly.instantiate(mod, imports);
		const ex = instance.exports;
		assert.equal(typeof ex.__msdos_get_version, 'function');
		assert.equal(ex.__msdos_get_version(), 0x0004);

		// Verify real intdos AH=30h returns MS-DOS 4.00
		const mem = ex.memory;
		const regsPtr = ex.malloc(32);
		const dv = new DataView(mem.buffer);
		dv.setUint8(regsPtr + 1, 0x30); // AH = 0x30
		ex.intdos(regsPtr, regsPtr);
		assert.equal(dv.getUint8(regsPtr + 0), 4, 'AL major version should be 4');
		assert.equal(dv.getUint8(regsPtr + 1), 0, 'AH minor version should be 0');
		ex.free(regsPtr);
	});
}

test('public/vibedos-wasm/msdos-fc.wasm executes real MS-DOS v4.0 FC ntoi() and strcmpi()', async () => {
	const bytes = fs.readFileSync(new URL('msdos-fc.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const instance = await WebAssembly.instantiate(mod, makeStubImports(mod));
	const ex = instance.exports;

	const buf = ex.malloc(64);
	writeCStr(ex.memory, buf, '255');
	assert.equal(ex.ntoi(buf, 10), 255);
	writeCStr(ex.memory, buf, 'ff');
	assert.equal(ex.ntoi(buf, 16), 255);
	writeCStr(ex.memory, buf, '377');
	assert.equal(ex.ntoi(buf, 8), 255);

	const a = ex.malloc(32);
	const b = ex.malloc(32);
	writeCStr(ex.memory, a, 'MSDOS');
	writeCStr(ex.memory, b, 'msdos');
	assert.equal(ex.strcmpi(a, b), 0);
	ex.free(buf);
	ex.free(a);
	ex.free(b);
});

test('public/vibedos-wasm/msdos-inc-lib.wasm exports and executes real MS-DOS v4.0 INC helpers', async () => {
	const bytes = fs.readFileSync(new URL('msdos-inc-lib.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const instance = await WebAssembly.instantiate(mod, makeStubImports(mod));
	const ex = instance.exports;

	for (const sym of ['fGetCDS', 'fPutCDS', 'GetDPB', 'GetVars', 'PutVars', 'fPathErr', 'testkanj']) {
		assert.equal(typeof ex[sym], 'function', `missing export ${sym}`);
	}
	const out = ex.malloc(128);
	// With default zeroed SysVars.cCDS, out-of-range drive returns FALSE (0)
	assert.equal(ex.fGetCDS(99, out), 0);
	ex.free(out);
});
