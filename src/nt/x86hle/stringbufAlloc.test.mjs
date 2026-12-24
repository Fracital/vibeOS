import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { HleImportRegistry } = await import('./peLoader.ts');

const OSTREAM_INSERT_STREAMBUF =
	'??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@@Z';

async function makeHarness() {
	const nt = new NtKernel({
		async exists() { return false; },
		async isDirectory() { return false; },
		async stat() { throw new Error('ENOENT'); },
		async mkdir() {},
		async readdir() { return []; },
		async readFileBytes() { throw new Error('ENOENT'); },
		async readFile() { throw new Error('ENOENT'); },
		async writeFileBytes() {},
		async writeFile() {},
		async unlink() {},
		async rmdir() {},
		async rename() {},
	});
	await nt.init();
	const mem = new GuestMemory(8);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(nt, mem, imports, { commandLine: 'test.exe' });

	async function callThiscall(dll, fn, ecx, args) {
		const { thunkAddr } = imports.register(dll, fn);
		cpu.esp = 0x0018_0000;
		cpu.ecx = ecx >>> 0;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		cpu.push32(0x1234_5678);
		await win32.dispatch(cpu, thunkAddr);
		return cpu.eax >>> 0;
	}

	async function callCdecl(dll, fn, args) {
		const { thunkAddr } = imports.register(dll, fn);
		cpu.esp = 0x0018_0000;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		cpu.push32(0x1234_5678);
		await win32.dispatch(cpu, thunkAddr);
		return cpu.eax >>> 0;
	}

	return { mem, cpu, win32, callThiscall, callCdecl };
}

test('basic_ostream::operator<<(basic_streambuf*) writes MSVC >= 0x1000 aligned header at boundary sizes', async () => {
	const { mem, callThiscall, callCdecl } = await makeHarness();

	for (const size of [0x0fff, 0x1000, 0x1001, 0x2000]) {
		const payload = new Uint8Array(size);
		for (let i = 0; i < size; i++) payload[i] = (i * 31 + 7) & 0xff;
		const srcData = mem.heapAlloc(size, false);
		mem.writeBytes(srcData, payload);

		// Build a minimal source basic_streambuf with _IGnext / _IGcount pointing to srcData/size.
		const srcBuf = mem.heapAlloc(0x60, true);
		mem.writeU32(srcBuf + 0x14, srcData); // _Gnext
		mem.writeU32(srcBuf + 0x1c, srcBuf + 0x14); // _IGnext
		mem.writeU32(srcBuf + 0x24, size); // _Gcount
		mem.writeU32(srcBuf + 0x2c, srcBuf + 0x24); // _IGcount

		// Build a minimal basic_ostringstream: vbptr -> offset 0x50, iosBase+0x38 -> dstBuf.
		const os = mem.heapAlloc(0xa0, true);
		const vbtable = mem.heapAlloc(8, true);
		mem.writeU32(vbtable + 4, 0x50);
		mem.writeU32(os, vbtable);
		const dstBuf = os + 8;
		mem.writeU32(os + 0x50 + 0x38, dstBuf);

		const ret = await callThiscall('msvcp140.dll', OSTREAM_INSERT_STREAMBUF, os, [srcBuf]);
		assert.equal(ret, os, `operator<< must return ostream* for size=0x${size.toString(16)}`);

		const heapBuf = mem.readU32(dstBuf + 0x08) >>> 0; // _Pfirst
		const pnext = mem.readU32(dstBuf + 0x18) >>> 0; // _Pnext
		assert.ok(heapBuf >= 0x10000, `allocated buffer for size=0x${size.toString(16)}`);
		assert.equal((pnext - heapBuf) >>> 0, size, `buffer length matches 0x${size.toString(16)}`);
		assert.deepEqual(mem.readBytes(heapBuf, size), payload, `payload intact for size=0x${size.toString(16)}`);

		if (size >= 0x1000) {
			assert.equal(heapBuf & 0x1f, 0, `size=0x${size.toString(16)} must be 32-byte aligned`);
			const rawPtr = mem.readU32((heapBuf - 4) >>> 0) >>> 0;
			const diff = ((heapBuf - rawPtr) - 4) >>> 0;
			assert.ok(
				diff <= 0x1f,
				`MSVC _Adjust_manually_vector_aligned check must pass for size=0x${size.toString(16)} (diff=0x${diff.toString(16)})`,
			);
			await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', 'free', [rawPtr]);
		} else {
			await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', 'free', [heapBuf]);
		}
	}
});
