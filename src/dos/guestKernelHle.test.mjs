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

const pe = await import('./guestPe.ts');
const hle = await import('./guestKernelHle.ts');
const { compressLznt1 } = await import('../nt/ntdll/rtl.ts');
const { CpuException } = await import('./pmode.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');

const RAM_SIZE = 16 * 1024 * 1024;

function w16(b, o, v) {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
}
function w32(b, o, v) {
	new DataView(b.buffer, b.byteOffset).setUint32(o, v >>> 0, true);
}
function w64(b, o, v) {
	new DataView(b.buffer, b.byteOffset).setBigUint64(o, BigInt(v), true);
}
function wstr(b, o, s) {
	for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i);
	b[o + s.length] = 0;
}
function hex(s) {
	return Uint8Array.from(s.match(/../g).map((h) => parseInt(h, 16)));
}

// Synthetic PE image: .text (0x1000), INIT (0x2000, discardable), .rdata (0x3000) with the
// export directory, an import descriptor for HAL.dll and one forwarder.
function buildImage({ is64 = false, name = 'ntoskrnl.exe', exports = {}, forward = null, imports = null, size = 0x6000 } = {}) {
	const img = new Uint8Array(size);
	img[0] = 0x4d;
	img[1] = 0x5a;
	w32(img, 0x3c, 0x80);
	w32(img, 0x80, 0x00004550);
	w16(img, 0x84, is64 ? 0x8664 : 0x14c);
	w16(img, 0x86, 3);
	const optSize = is64 ? 0xf0 : 0xe0;
	w16(img, 0x94, optSize);
	const opt = 0x98;
	w16(img, opt, is64 ? 0x20b : 0x10b);
	w32(img, opt + 56, size);
	w32(img, opt + (is64 ? 108 : 92), 16);
	const dd = opt + (is64 ? 112 : 96);
	const sec = opt + optSize;
	const sections = [
		['.text', 0x1000, 0x1000, 0x60000020],
		['INIT', 0x2000, 0x1000, 0xe2000020],
		['.rdata', 0x3000, 0x3000, 0x40000040],
	];
	sections.forEach(([n, rva, sz, ch], i) => {
		wstr(img, sec + i * 40, n);
		w32(img, sec + i * 40 + 8, sz);
		w32(img, sec + i * 40 + 12, rva);
		w32(img, sec + i * 40 + 36, ch);
	});
	const names = Object.keys(exports).concat(forward ? [forward] : []).sort();
	const ed = 0x3000;
	const funcs = ed + 0x40;
	const namePtrs = funcs + names.length * 4;
	const ords = namePtrs + names.length * 4;
	let strs = ords + names.length * 2 + 0x10;
	w32(img, dd, ed);
	w32(img, dd + 4, 0x800);
	wstr(img, strs, name);
	w32(img, ed + 12, strs);
	strs += name.length + 1;
	w32(img, ed + 16, 1);
	w32(img, ed + 20, names.length);
	w32(img, ed + 24, names.length);
	w32(img, ed + 28, funcs);
	w32(img, ed + 32, namePtrs);
	w32(img, ed + 36, ords);
	names.forEach((n, i) => {
		wstr(img, strs, n);
		w32(img, namePtrs + i * 4, strs);
		strs += n.length + 1;
		w16(img, ords + i * 2, i);
		if (n === forward) {
			wstr(img, strs, 'HAL.Forwarded');
			w32(img, funcs + i * 4, strs);
			strs += 14;
		} else {
			w32(img, funcs + i * 4, exports[n].rva);
			if (exports[n].bytes) img.set(exports[n].bytes, exports[n].rva);
		}
	});
	if (imports) {
		const desc = 0x4000;
		const iat = 0x4100;
		w32(img, dd + 8, desc);
		w32(img, dd + 12, 40);
		wstr(img, 0x4200, imports.dll);
		w32(img, desc + 12, 0x4200);
		w32(img, desc + 16, iat);
		if (is64) w64(img, iat, imports.target);
		else w32(img, iat, Number(imports.target));
	}
	return img;
}

function flatSpace(ram, longMode = false) {
	return new pe.GuestAddressSpace({ ram, ramSize: ram.length }, { cr0: 0, cr3: 0n, cr4: 0, longMode });
}

test('parsePeImage reads PE32 exports, sections, forwarders and rejects junk', () => {
	const img = buildImage({
		exports: { KeBugCheckEx: { rva: 0x1100 }, RtlZeroMemory: { rva: 0x1200 }, InitOnly: { rva: 0x2010 } },
		forward: 'KeStallFwd',
	});
	const p = pe.parsePeImage((rva, len) => (rva + len <= img.length ? img.subarray(rva, rva + len) : null));
	assert.ok(p);
	assert.equal(p.is64, false);
	assert.equal(p.exportName, 'ntoskrnl.exe');
	assert.equal(p.exports.get('RtlZeroMemory').rva, 0x1200);
	assert.equal(p.exports.get('RtlZeroMemory').forwarder, false);
	assert.equal(p.exports.get('KeStallFwd').forwarder, true);
	assert.equal(pe.sectionForRva(p, 0x2010).name, 'INIT');
	assert.equal(pe.sectionForRva(p, 0x1200).name, '.text');
	const junk = new Uint8Array(0x1000);
	junk[0] = 0x4d;
	junk[1] = 0x5a;
	w32(junk, 0x3c, 0x80);
	assert.equal(pe.parsePeImage((rva, len) => junk.subarray(rva, rva + len)), null);
});

test('parsePeImage reads PE32+ images', () => {
	const img = buildImage({ is64: true, exports: { KeBugCheckEx: { rva: 0x1100 } } });
	const p = pe.parsePeImage((rva, len) => img.subarray(rva, rva + len));
	assert.equal(p.is64, true);
	assert.equal(p.exports.get('KeBugCheckEx').rva, 0x1100);
});

test('GuestAddressSpace walks 2-level, PSE, PAE and 4-level page tables without side effects', () => {
	const ram = new Uint8Array(RAM_SIZE);
	const dv = new DataView(ram.buffer);
	// 2-level: PD at 0x10000, PT at 0x11000, VA 0x80401000 -> PA 0x200000; 4 MiB page at 0xC0000000 -> 0x400000
	dv.setUint32(0x10000 + (0x80401000 >>> 22) * 4, 0x11000 | 0x3, true);
	dv.setUint32(0x11000 + ((0x80401000 >>> 12) & 0x3ff) * 4, 0x200000 | 0x1, true);
	dv.setUint32(0x10000 + (0xc0000000 >>> 22) * 4, 0x400000 | 0x81, true);
	const pg = { cr0: 0x80000001, cr3: 0x10000n, cr4: 0x10, longMode: false };
	const s = new pe.GuestAddressSpace({ ram, ramSize: RAM_SIZE }, pg);
	assert.equal(s.translate(0x80401234n), 0x200234);
	assert.equal(s.translate(0xc0123456n), 0x523456);
	assert.equal(s.translate(0x90000000n), -1);
	assert.equal(dv.getUint32(0x11000 + 1 * 4, true) & 0x20, 0, 'accessed bit untouched');
	// PAE: PDPT at 0x20000, PD at 0x21000, PT at 0x22000
	dv.setBigUint64(0x20000 + 2 * 8, 0x21001n, true);
	dv.setBigUint64(0x21000 + ((0x80401000 >>> 21) & 0x1ff) * 8, 0x22003n, true);
	dv.setBigUint64(0x22000 + ((0x80401000 >>> 12) & 0x1ff) * 8, 0x300001n, true);
	dv.setBigUint64(0x21000 + ((0x80800000 >>> 21) & 0x1ff) * 8, 0x600083n, true);
	const pae = new pe.GuestAddressSpace({ ram, ramSize: RAM_SIZE }, { cr0: 0x80000001, cr3: 0x20000n, cr4: 0x20, longMode: false });
	assert.equal(pae.translate(0x80401010n), 0x300010);
	assert.equal(pae.translate(0x80812345n), 0x612345);
	// 4-level: PML4 0x30000, PDPT 0x31000, PD 0x32000, PT 0x33000 for 0xFFFFF80000001000
	const va = 0xfffff80000001000n;
	const idx = (sh) => Number((va >> sh) & 0x1ffn);
	dv.setBigUint64(0x30000 + idx(39n) * 8, 0x31003n, true);
	dv.setBigUint64(0x31000 + idx(30n) * 8, 0x32003n, true);
	dv.setBigUint64(0x32000 + idx(21n) * 8, 0x33003n, true);
	dv.setBigUint64(0x33000 + idx(12n) * 8, 0x700003n, true);
	const lm = new pe.GuestAddressSpace({ ram, ramSize: RAM_SIZE }, { cr0: 0x80000001, cr3: 0x30000n, cr4: 0x20, longMode: true });
	assert.equal(lm.translate(va + 0x20n), 0x700020);
	assert.equal(lm.translate(0x0000800000000000n), -1, 'non-canonical');
});

test('discoverKernelModules finds ntoskrnl from the IDT and hal through the import table', () => {
	const ram = new Uint8Array(RAM_SIZE);
	const halBase = 0x300000;
	const ntBase = 0x400000;
	const hal = buildImage({ name: 'HAL.dll', exports: { KeStallExecutionProcessor: { rva: 0x1000 } } });
	const nt = buildImage({
		exports: { KeBugCheckEx: { rva: 0x1100 }, RtlZeroMemory: { rva: 0x1200 } },
		imports: { dll: 'HAL.dll', target: halBase + 0x1000 },
	});
	ram.set(hal, halBase);
	ram.set(nt, ntBase);
	// IDT at 0x1000: vector 0x0E handler inside ntoskrnl .text
	const idt = 0x1000;
	const handler = ntBase + 0x1500;
	w16(ram, idt + 0x0e * 8, handler & 0xffff);
	w16(ram, idt + 0x0e * 8 + 2, 8);
	ram[idt + 0x0e * 8 + 5] = 0x8e;
	w16(ram, idt + 0x0e * 8 + 6, handler >>> 16);
	const mods = pe.discoverKernelModules(flatSpace(ram), BigInt(idt));
	assert.deepEqual(mods.map((m) => [m.name, Number(m.base)]), [['ntoskrnl.exe', ntBase], ['hal.dll', halBase]]);
});

test('walkLoadedModuleList reads KLDR_DATA_TABLE_ENTRY chains (x86)', () => {
	const ram = new Uint8Array(RAM_SIZE);
	const head = 0x5000;
	const e1 = 0x5100;
	const base = 0x600000;
	ram.set(buildImage({ name: 'CI.dll', exports: { CiInitialize: { rva: 0x1000 } } }), base);
	w32(ram, head, e1);
	w32(ram, e1, head);
	w32(ram, e1 + 0x18, base);
	const nameBuf = 0x5200;
	const name = 'CI.dll';
	for (let i = 0; i < name.length; i++) w16(ram, nameBuf + i * 2, name.charCodeAt(i));
	w16(ram, e1 + 0x2c, name.length * 2);
	w32(ram, e1 + 0x2c + 4, nameBuf);
	const mods = pe.walkLoadedModuleList(flatSpace(ram), BigInt(head));
	assert.equal(mods.length, 1);
	assert.equal(mods[0].name, 'ci.dll');
	assert.ok(mods[0].image.exports.has('CiInitialize'));
});

test('signature matching and prologue decoding', () => {
	assert.ok(hle.matchSignature(hex('8bff558bec90'), '8bff55??ec'));
	assert.ok(!hle.matchSignature(hex('8bff56'), '8bff55'));
	assert.deepEqual(hle.decodePrologue(hex('8bff558bec')).length, 3);
	assert.deepEqual(hle.decodePrologue(hex('55668b4c2408')).length, 6);
	assert.equal(hle.decodePrologue(hex('33c00fa2')), null);
});

// Synthetic machine for handler tests: flat RAM, no paging, a register file and stack.
class FakeCpu {
	constructor(ram) {
		this.ram = ram;
		this.regs = new Uint32Array(8);
		this.eip = 0;
		this.cycles = 0;
		this.faultPages = new Set();
	}
	get is64() {
		return false;
	}
	get cpl() {
		return 0;
	}
	getReg(i) {
		return BigInt(this.regs[i]);
	}
	setReg(i, v) {
		this.regs[i] = Number(v & 0xffffffffn);
	}
	getIp() {
		return BigInt(this.eip);
	}
	setIp(v) {
		this.eip = Number(v & 0xffffffffn);
	}
	reg32(i) {
		return this.regs[i];
	}
	setReg32(i, v) {
		this.regs[i] = v >>> 0;
	}
	ip32() {
		return this.eip >>> 0;
	}
	setIp32(v) {
		this.eip = v >>> 0;
	}
	translate(va, w) {
		return this.translate32(Number(va & 0xffffffffn), w);
	}
	translate32(va, w) {
		if (this.faultPages.has(va >>> 12)) throw new CpuException(14, w ? 2 : 0, va);
		return va >>> 0;
	}
	addCycles(n) {
		this.cycles += n;
	}
	fsBase() {
		return 0n;
	}
	raiseInvalidOpcode() {
		throw new CpuException(6);
	}
}

function fakeHost(ram) {
	const callbacks = new Map();
	return {
		ram,
		ramSize: ram.length,
		wasmMemory: null,
		isShared: false,
		hasJitPages: false,
		jitCodePages: new Uint8Array(ram.length >>> 12),
		smcVersion: 0,
		onSmcWrite: null,
		readPhysFast8: (a) => ram[a],
		writePhysFast8: (a, v) => {
			ram[a] = v & 0xff;
		},
		registerCallback: (id, fn) => callbacks.set(id, fn),
		callbacks,
	};
}

const STACK_TOP = 0x90000;
const RET_ADDR = 0x7777;

// Installs `target` at `entry` with `bytes`, pushes args (stdcall order) and a return address,
// and runs the trap as Cpu16 would after executing FE 38 C0.
function setup(exportName, bytes, { entry = 0x100000 } = {}) {
	const ram = new Uint8Array(RAM_SIZE);
	ram.set(bytes, entry);
	const host = fakeHost(ram);
	const mgr = new hle.GuestTrapManager(host);
	const target = hle.KERNEL_TARGETS_X86.find((t) => t.export === exportName);
	const trap = mgr.installTrap(flatSpace(ram), BigInt(entry), target.spec);
	const cpu = new FakeCpu(ram);
	const call = (...args) => {
		let sp = STACK_TOP;
		for (let i = args.length - 1; i >= 0; i--) {
			sp -= 4;
			w32(ram, sp, args[i]);
		}
		sp -= 4;
		w32(ram, sp, RET_ADDR);
		cpu.regs[hle.REG_ESP] = sp;
		cpu.eip = entry + hle.TRAP_BYTES;
		mgr.dispatch(cpu);
		return cpu.regs[hle.REG_EAX];
	};
	return { ram, host, mgr, trap, cpu, call, entry };
}

const SIG = {
	stallXp: hex('5333c00fa25b8b4c2404e329a14cf0dffff7e18da424000000008d9b00000000eb0e'),
	stallNt4: hex('8b4c2404e31fa14cf0dffff7e12e8bc0eb0e2e8bc02e8bc02e8bc02e8bc08bc083e80175fbc20400'),
	stallVista: hex('8bff558bec83ec4ca15051458133c58945fc'),
	zero: hex('578b7c24088b4c240c33c0fc8bd183e203c1e902f3ab0bca75045fc20800f3aa5fc20800'),
	fill: hex('578b7c24088b4c240c8a4424108ae0c1e0108a4424108ae0fc8bd183e203c1e902f3ab0bca75045fc20c00'),
	fillUlong: hex('578b7c24088b4c240c8b442410c1e902f3ab5fc20c00'),
	move: hex('56578b7424108b7c240c8b4c2414fc3bf7761a8bd183e203c1e902f3a50bca75055f5ec20c00'),
	compare: hex('5657fc8b74240c8b7c24108b4c2414c1e9027404f3a775168b4c241483e1037404f3a675168b442414'),
	memset: hex('8b54240c8b4c240485d2744733c08a442408578bf983fa04722df7d983e10374082bd1'),
	memcpyXp: hex('558bec57568b750c8b4d108b7d088bc18bd103c63bfe76083bf80f8278010000f7c70300'),
	memcpyNt4: hex('558bec57568b750c8b7d088b4d103bfe760c8bc603c13bf80f828e000000f7c70300'),
	decompXp: hex('8bff558bec33c08a450825ff000000742c663d01007426a8f07407b85f0200c0eb20'),
	decompNt4: hex('55668b4c24088bec6681e1ff00742d6683f9017427f6c1f07407b85f0200c0eb20'),
};

test('installTrap patches only on a signature match and withDisarmed restores the bytes', () => {
	const ok = setup('RtlZeroMemory', SIG.zero);
	assert.ok(ok.trap);
	assert.deepEqual([...ok.ram.subarray(ok.entry, ok.entry + 3)], [0xfe, 0x38, hle.CB_GUEST_HLE]);
	ok.mgr.withDisarmed(() => assert.deepEqual([...ok.ram.subarray(ok.entry, ok.entry + 3)], [0x57, 0x8b, 0x7c]));
	assert.equal(ok.ram[ok.entry], 0xfe);
	ok.mgr.disarmAll();
	assert.equal(ok.ram[ok.entry], 0x57);
	const bad = setup('RtlZeroMemory', SIG.fill);
	assert.equal(bad.trap, null);
	assert.equal(bad.ram[bad.entry], 0x57, 'mismatched function left untouched');
});

test('KeStallExecutionProcessor advances guest time by the stall loop cost (XP, NT 4.0) or 100 cycles/us', () => {
	for (const sig of [SIG.stallXp, SIG.stallNt4]) {
		const t = setup('KeStallExecutionProcessor', sig);
		assert.ok(t.trap);
		// StallScaleFactor at 0xFFDFF04C is not RAM here: map the read through a fault-free page
		t.cpu.translate32 = (va) => (va >>> 0 === 0xffdff04c ? 0x200000 : va >>> 0);
		w32(t.ram, 0x200000, 25);
		const ret = t.call(40);
		assert.equal(ret, 0);
		assert.equal(t.cpu.eip, RET_ADDR);
		assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP, 'ret 4 popped the argument');
		assert.equal(t.cpu.cycles, 25 * 40 * 2 + 8);
		assert.equal(t.mgr.takeCycles(), 25 * 40 * 2 + 8);
		assert.equal(t.mgr.takeCycles(), 0);
	}
	const v = setup('KeStallExecutionProcessor', SIG.stallVista);
	v.call(7);
	assert.equal(v.cpu.cycles, 700);
});

test('RtlZeroMemory, RtlFillMemory and memset write across pages', () => {
	const z = setup('RtlZeroMemory', SIG.zero);
	z.ram.fill(0xaa, 0x300ff0, 0x302010);
	z.call(0x300ff8, 0x1010);
	assert.equal(z.ram[0x300ff7], 0xaa);
	assert.ok(z.ram.subarray(0x300ff8, 0x302008).every((b) => b === 0));
	assert.equal(z.ram[0x302008], 0xaa);
	assert.equal(z.cpu.regs[hle.REG_ESP], STACK_TOP);
	const f = setup('RtlFillMemory', SIG.fill);
	f.call(0x301000, 5, 0x1234);
	assert.deepEqual([...f.ram.subarray(0x301000, 0x301006)], [0x34, 0x34, 0x34, 0x34, 0x34, 0]);
	const m = setup('memset', SIG.memset);
	const r = m.call(0x301003, 0x41, 9);
	assert.equal(r, 0x301003);
	assert.equal(m.cpu.regs[hle.REG_ESP], STACK_TOP - 12, 'cdecl leaves the arguments');
	assert.ok(m.ram.subarray(0x301003, 0x30100c).every((b) => b === 0x41));
});

test('RtlFillMemoryUlong repeats the pattern over whole dwords only', () => {
	const t = setup('RtlFillMemoryUlong', SIG.fillUlong);
	t.ram.fill(0xee, 0x300f00, 0x301300);
	t.call(0x300ff8, 0x20b, 0x11223344);
	for (let i = 0; i < 0x208; i++) assert.equal(t.ram[0x300ff8 + i], [0x44, 0x33, 0x22, 0x11][i & 3], `byte ${i}`);
	assert.equal(t.ram[0x300ff8 + 0x208], 0xee);
});

test('RtlMoveMemory and memcpy handle forward and backward overlap across page splits', () => {
	for (const [name, sig, stdcall] of [['RtlMoveMemory', SIG.move, true], ['memcpy', SIG.memcpyXp, false], ['memmove', SIG.memcpyNt4, false]]) {
		for (const [src, dst, len] of [[0x300f80, 0x300fc0, 0x200], [0x300fc0, 0x300f80, 0x200], [0x300100, 0x305ff0, 0x2100], [0x300ffe, 0x300fff, 3]]) {
			const t = setup(name, sig);
			for (let i = 0; i < 0x8000; i++) t.ram[0x300000 + i] = (i * 7 + 3) & 0xff;
			const expect = t.ram.slice(0x300000, 0x308000);
			expect.copyWithin(dst - 0x300000, src - 0x300000, src - 0x300000 + len);
			const r = t.call(dst, src, len);
			assert.deepEqual(t.ram.subarray(0x300000, 0x308000), expect, `${name} ${src.toString(16)}->${dst.toString(16)}`);
			if (!stdcall) assert.equal(r, dst);
			assert.equal(t.cpu.regs[hle.REG_ESP], stdcall ? STACK_TOP : STACK_TOP - 12);
		}
	}
});

test('RtlCompareMemory counts equal leading bytes', () => {
	const t = setup('RtlCompareMemory', SIG.compare);
	t.ram.set([1, 2, 3, 4, 5], 0x300000);
	t.ram.set([1, 2, 3, 9, 5], 0x300ffe);
	assert.equal(t.call(0x300000, 0x300ffe, 5), 3);
	assert.equal(t.call(0x300000, 0x300000, 5), 5);
});

test('a not-present page faults before any guest state changes and the call restarts', () => {
	const t = setup('RtlMoveMemory', SIG.move);
	t.ram.fill(0x55, 0x300000, 0x302000);
	t.cpu.faultPages.add(0x302);
	let sp = STACK_TOP - 16;
	w32(t.ram, sp, RET_ADDR);
	w32(t.ram, sp + 4, 0x301800);
	w32(t.ram, sp + 8, 0x300000);
	w32(t.ram, sp + 12, 0x1000);
	t.cpu.regs[hle.REG_ESP] = sp;
	t.cpu.eip = t.entry + 3;
	assert.throws(() => t.mgr.dispatch(t.cpu), (e) => e instanceof CpuException && e.vector === 14);
	assert.equal(t.cpu.regs[hle.REG_ESP], sp);
	assert.ok(t.ram.subarray(0x301800, 0x302000).every((b) => b === 0x55));
	t.ram.fill(0x66, 0x300000, 0x301000);
	t.cpu.faultPages.clear();
	t.cpu.eip = t.entry + 3;
	t.mgr.dispatch(t.cpu);
	assert.ok(t.ram.subarray(0x301800, 0x302800).every((b) => b === 0x66));
	assert.equal(t.cpu.eip, RET_ADDR);
});

test('RtlDecompressBuffer decompresses LZNT1 on the host and declines everything else', () => {
	const plain = new Uint8Array(10000);
	for (let i = 0; i < plain.length; i++) plain[i] = (i % 97) ^ (i >> 9);
	const comp = compressLznt1(plain);
	for (const sig of [SIG.decompXp, SIG.decompNt4]) {
		const t = setup('RtlDecompressBuffer', sig);
		assert.ok(t.trap);
		t.ram.set(comp, 0x400000);
		const st = t.call(2, 0x500000, 0x4000, 0x400000, comp.length, 0x600000);
		assert.equal(st, 0);
		assert.deepEqual(t.ram.subarray(0x500000, 0x500000 + plain.length), plain);
		assert.equal(new DataView(t.ram.buffer).getUint32(0x600000, true), plain.length);
		assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP, 'stdcall popped 6 args');
	}
	// Xpress (format 3) declines: XP prologue emulation pushes EBP and resumes at mov ebp,esp
	const x = setup('RtlDecompressBuffer', SIG.decompXp);
	x.cpu.regs[hle.REG_EBP] = 0xdeadbeef;
	x.call(3, 0x500000, 0x4000, 0x400000, 16, 0x600000);
	assert.equal(x.cpu.eip, x.entry + 3);
	assert.equal(x.cpu.regs[hle.REG_ESP], STACK_TOP - 28 - 4);
	assert.equal(new DataView(x.ram.buffer).getUint32(STACK_TOP - 32, true), 0xdeadbeef);
	assert.equal(x.trap.stats.declines, 1);
	// NT 4.0 prologue: push ebp; mov cx,[esp+8] (the format argument)
	const n = setup('RtlDecompressBuffer', SIG.decompNt4);
	n.cpu.regs[hle.REG_ECX] = 0xabcd0000;
	n.call(0x0103, 0x500000, 0x4000, 0x400000, 16, 0x600000);
	assert.equal(n.cpu.eip, n.entry + 6);
	assert.equal(n.cpu.regs[hle.REG_ECX], 0xabcd0103);
	// output buffer too small declines as well
	const s = setup('RtlDecompressBuffer', SIG.decompXp);
	s.ram.set(comp, 0x400000);
	s.call(2, 0x500000, 0x1000, 0x400000, comp.length, 0x600000);
	assert.equal(s.trap.stats.declines, 1);
	assert.equal(s.ram[0x500000], 0, 'nothing written on decline');
});

test('decompressLznt1Exact rejects short non-final chunks', () => {
	const a = compressLznt1(new Uint8Array(100).fill(1));
	const b = compressLznt1(new Uint8Array(100).fill(2));
	const joined = new Uint8Array(a.length + b.length);
	joined.set(a);
	joined.set(b, a.length);
	assert.equal(hle.decompressLznt1Exact(joined, 1 << 20), null);
	assert.equal(hle.decompressLznt1Exact(b, 1 << 20).length, 100);
});

test('a stale trap byte sequence raises #UD', () => {
	const t = setup('RtlZeroMemory', SIG.zero);
	t.cpu.eip = 0x200003;
	assert.throws(() => t.mgr.dispatch(t.cpu), (e) => e instanceof CpuException && e.vector === 6);
	assert.equal(t.cpu.eip, 0x200000);
});

test('Cpu16 executes a trapped RtlZeroMemory through the 0xFE 0x38 callback', () => {
	const vm = new VibeDosMachine({ memoryMb: 16, guestKernelHle: true });
	const kh = vm.guestKernelHle;
	const ram = vm.memory.ram;
	const entry = 0x8000;
	ram.set(SIG.zero, entry);
	const target = hle.KERNEL_TARGETS_X86.find((t) => t.export === 'RtlZeroMemory');
	const space = flatSpace(ram);
	assert.ok(kh.traps.installTrap(space, BigInt(entry), target.spec));
	// real mode, CS=SS=0: push dword 0x20; push dword 0x9000; call dword 0x8000; hlt
	const code = [0x66, 0x6a, 0x20, 0x66, 0x68, 0x00, 0x90, 0x00, 0x00, 0x66, 0xe8];
	const at = 0x7000;
	ram.set(code, at);
	const rel = entry - (at + code.length + 4);
	w32(ram, at + code.length, rel);
	ram[at + code.length + 4] = 0xf4;
	ram.fill(0xcc, 0x9000, 0x9040);
	const cpu = vm.cpu;
	cpu.cs = 0;
	cpu.ss = 0;
	cpu.eip = at;
	cpu.regs[hle.REG_ESP] = 0x6000;
	cpu.jit.enabled = false;
	for (let i = 0; i < 5 && !cpu.halted; i++) cpu.step();
	assert.ok(ram.subarray(0x9000, 0x9020).every((b) => b === 0));
	assert.equal(ram[0x9020], 0xcc);
	assert.equal(cpu.regs[hle.REG_ESP], 0x6000);
	assert.equal(cpu.eip, at + code.length + 5);
	assert.equal(kh.traps.installed[0].stats.calls, 1);
	// snapshots never carry the trap
	const saved = vm.saveState();
	assert.ok(saved.length > 0);
	assert.equal(ram[entry], 0xfe, 're-armed after saveState');
	kh.setEnabled(false);
	assert.equal(ram[entry], 0x57);
});

function kernelMachine(options) {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const kh = new hle.GuestKernelHle(vm.memory, options);
	const ram = vm.memory.ram;
	const halBase = 0x300000;
	const ntBase = 0x400000;
	ram.set(buildImage({ name: 'HAL.dll', exports: { KeStallExecutionProcessor: { rva: 0x1000, bytes: SIG.stallNt4 } } }), halBase);
	ram.set(
		buildImage({
			exports: { KeBugCheckEx: { rva: 0x1100 }, RtlZeroMemory: { rva: 0x1200, bytes: SIG.zero } },
			imports: { dll: 'HAL.dll', target: halBase + 0x1000 },
		}),
		ntBase,
	);
	// identity map 0..16 MiB with 4 MiB pages
	for (let i = 0; i < 4; i++) w32(ram, 0x1000 + i * 4, (i << 22) | 0x83);
	const idt = 0x2000;
	const handler = ntBase + 0x1500;
	w16(ram, idt + 0x0e * 8, handler & 0xffff);
	ram[idt + 0x0e * 8 + 5] = 0x8e;
	w16(ram, idt + 0x0e * 8 + 6, handler >>> 16);
	const cpu = vm.cpu;
	cpu.mmu.setCr4(0x10);
	cpu.mmu.setCr3(0x1000);
	cpu.mmu.setCr0(0x80000011);
	cpu.idtr.base = idt;
	kh.poll(cpu, 50_000_000);
	return { kh, ram, halBase, ntBase };
}

test('GuestKernelHle.poll traps the default targets after the kernel loads', () => {
	const d = kernelMachine();
	assert.deepEqual(d.kh.traps.installed.map((t) => t.spec.name), ['hal.dll!KeStallExecutionProcessor']);
	assert.equal(d.ram[d.halBase + 0x1000], 0xfe);
	assert.equal(d.ram[d.ntBase + 0x1200], 0x57, 'memory routines are opt-in');
	const all = kernelMachine({ targets: ['RtlZeroMemory', 'KeStallExecutionProcessor'] });
	assert.deepEqual(all.kh.traps.installed.map((t) => t.spec.name).sort(), ['hal.dll!KeStallExecutionProcessor', 'ntoskrnl.exe!RtlZeroMemory']);
	all.kh.setEnabled(false);
	assert.equal(all.ram[all.ntBase + 0x1200], 0x57);
	assert.equal(all.ram[all.halBase + 0x1000], 0x8b);
	const off = kernelMachine({ enabled: false });
	assert.equal(off.kh.traps.installed.length, 0);
});
