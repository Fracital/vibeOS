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
const sha = await import('./shaBlocks.ts');
const { createHash, randomBytes } = await import('node:crypto');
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
		this.ie = false;
	}
	interruptsEnabled() {
		return this.ie;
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
		jitInlineCallbacks: new Uint8Array(256),
		// 8254 channel 0 as the HAL sees it: a latch command, then low and high byte
		pit: { count: 0, latched: 0, high: false, latches: 0 },
		out8(port, v) {
			if (port === 0x43 && v === 0) {
				this.pit.latched = this.pit.count;
				this.pit.high = false;
				this.pit.latches++;
			}
		},
		in8(port) {
			if (port !== 0x40) return 0xff;
			const v = this.pit.high ? this.pit.latched >>> 8 : this.pit.latched & 0xff;
			this.pit.high = !this.pit.high;
			return v;
		},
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

// Fills the ?? bytes of a signature with zeros and then patches little-endian dwords.
function fromSig(sig, dwords = {}) {
	const b = hex(sig.replace(/\s+/g, '').replace(/\?\?/g, '00'));
	for (const [off, v] of Object.entries(dwords)) w32(b, Number(off), v);
	return b;
}

function target(name) {
	return hle.KERNEL_TARGETS_X86.find((t) => t.export === name);
}

test('GuestTrapManager enables inline JIT dispatch of its callback id', () => {
	const t = setup('RtlZeroMemory', SIG.zero);
	assert.equal(t.host.jitInlineCallbacks[hle.CB_GUEST_HLE], 1);
	t.mgr.setJitInline(false);
	assert.equal(t.host.jitInlineCallbacks[hle.CB_GUEST_HLE], 0);
});

test('a trap reached from JIT-compiled code runs inside the burst with the same result', () => {
	const results = [];
	for (const inline of [true, false]) {
		const vm = new VibeDosMachine({ memoryMb: 16, guestKernelHle: true });
		const kh = vm.guestKernelHle;
		kh.traps.setJitInline(inline);
		const ram = vm.memory.ram;
		const entry = 0x10000;
		ram.set(SIG.zero, entry);
		assert.ok(kh.traps.installTrap(flatSpace(ram), BigInt(entry), target('RtlZeroMemory').spec));
		// flat 32-bit: mov ebp,N; L: mov byte [0x9000+ebp],0xcc; push 0x20; push 0x9000; call entry; dec ebp; jnz L; hlt
		const iters = 3000;
		const at = 0x20000;
		const code = [0xbd, ...[iters & 0xff, (iters >>> 8) & 0xff, 0, 0]];
		const loop = code.length;
		code.push(0xc6, 0x85, 0x00, 0x90, 0x00, 0x00, 0xcc);
		code.push(0x6a, 0x20, 0x68, 0x00, 0x90, 0x00, 0x00);
		const callAt = at + code.length;
		const rel = entry - (callAt + 5);
		code.push(0xe8, rel & 0xff, (rel >>> 8) & 0xff, (rel >>> 16) & 0xff, (rel >>> 24) & 0xff);
		code.push(0x4d, 0x0f, 0x85);
		const back = loop - (code.length + 4);
		code.push(back & 0xff, (back >>> 8) & 0xff, (back >>> 16) & 0xff, (back >>> 24) & 0xff);
		code.push(0xf4);
		ram.set(code, at);
		ram.fill(0xcc, 0x9000, 0x9040);
		const cpu = vm.cpu;
		cpu.mmu.setCr0(cpu.mmu.cr0 | 1);
		for (const i of [0, 1, 2, 3, 4, 5]) Object.assign(cpu.segCache[i], { base: 0, limit: 0xffffffff, is32: true, present: true });
		cpu.eip = at;
		cpu.regs[hle.REG_ESP] = 0x80000;
		cpu.eflags &= ~0x200;
		let n = 0;
		while (!cpu.halted && n < 1e7) n += cpu.run(100_000);
		assert.ok(cpu.halted);
		assert.equal(kh.traps.installed[0].stats.calls, iters);
		assert.ok(ram.subarray(0x9000, 0x9020).every((b) => b === 0));
		assert.equal(ram[0x9020], 0xcc);
		assert.equal(cpu.regs[hle.REG_ESP], 0x80000);
		assert.ok(cpu.jit.stats.jitInstructions > 0, 'the loop ran compiled');
		results.push([n, cpu.cycles]);
	}
	assert.deepEqual(results[0], results[1], 'same instruction and cycle counts either way');
});

test('shaBlocks compresses like SHA-1 and SHA-256 over padded messages', () => {
	for (const len of [0, 3, 55, 56, 64, 1000, 4097]) {
		const msg = randomBytes(len);
		const padded = new Uint8Array(Math.ceil((len + 9) / 64) * 64);
		padded.set(msg);
		padded[len] = 0x80;
		new DataView(padded.buffer).setUint32(padded.length - 4, len * 8, false);
		const h1 = Uint32Array.from(sha.SHA1_INIT);
		sha.sha1Blocks(h1, padded, 0, padded.length / 64);
		const h2 = Uint32Array.from(sha.SHA256_INIT);
		sha.sha256Blocks(h2, padded, 0, padded.length / 64);
		const hx = (h) => [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
		assert.equal(hx(h1), createHash('sha1').update(msg).digest('hex'), `sha1 ${len}`);
		assert.equal(hx(h2), createHash('sha256').update(msg).digest('hex'), `sha256 ${len}`);
	}
});

const SHA256_DISPATCH = '8bff558bec83e4f8f605????????62ff750cff750875??e8????????eb??e8????????8be55dc20800';
const SHA1_BLOCKS = '8bff558bec83e4f881ecc0000000a1????????33c4898424bc0000008bc18b4d0c56894c2464578b088b78088b7004';

// ci.dll stand-in: the SHA-256 dispatcher at .text+0x100 calls two variants, one of which holds
// the first round constant; the SHA-1 routine at .text+0x400 carries its constant at +0xa2.
function ciImage({ withConstants = true, duplicate = false } = {}) {
	const img = buildImage({ name: 'CI.dll', exports: { CiInitialize: { rva: 0x1000 } } });
	const disp = fromSig(SHA256_DISPATCH);
	// call rel32 at +23 -> .text+0x300, call rel32 at +30 -> .text+0x340
	w32(disp, 24, 0x1300 - (0x1100 + 28));
	w32(disp, 31, 0x1340 - (0x1100 + 35));
	img.set(disp, 0x1100);
	if (duplicate) img.set(disp, 0x1600);
	if (withConstants) img.set(hex('81c6982f8a42'), 0x1350);
	const s1 = fromSig(SHA1_BLOCKS);
	img.set(s1, 0x1400);
	if (withConstants) img.set(hex('81c19979825a'), 0x1400 + 0xa2);
	return img;
}

test('scanned SymCrypt targets are found once, verified and trapped', () => {
	const ram = new Uint8Array(RAM_SIZE);
	const base = 0x600000;
	ram.set(ciImage(), base);
	const space = flatSpace(ram);
	const mod = pe.loadModuleAt(space, BigInt(base), 'ci.dll');
	assert.deepEqual(hle.scanModuleForSignature(space, mod, SHA256_DISPATCH), [BigInt(base + 0x1100)]);
	const mgr = new hle.GuestTrapManager(fakeHost(ram));
	const targets = hle.KERNEL_TARGETS_X86.filter((t) => t.module === 'ci.dll');
	const got = hle.installScannedTraps(mgr, space, mod, targets);
	assert.deepEqual(got.map((t) => [t.spec.name, Number(t.va)]), [
		['ci.dll!SymCryptSha256AppendBlocks', base + 0x1100],
		['ci.dll!SymCryptSha1AppendBlocks', base + 0x1400],
	]);
	// no round constant in a callee, or two matches: nothing is trapped
	for (const opts of [{ withConstants: false }, { duplicate: true }]) {
		const r = new Uint8Array(RAM_SIZE);
		r.set(ciImage(opts), base);
		const sp = flatSpace(r);
		const m = pe.loadModuleAt(sp, BigInt(base), 'ci.dll');
		const t = hle.installScannedTraps(new hle.GuestTrapManager(fakeHost(r)), sp, m, targets.slice(0, 1));
		assert.equal(t.length, 0, JSON.stringify(opts));
		assert.equal(r[base + 0x1100], 0x8b);
	}
});

function shaCall(name, bytes) {
	const t = setup(name, bytes);
	assert.ok(t.trap, name);
	const words = name === 'SymCryptSha1AppendBlocks' ? 5 : 8;
	const CHAIN = 0x200000;
	const REM = 0x200100;
	const run = (init, data, cb) => {
		init.forEach((v, i) => w32(t.ram, CHAIN + i * 4, v));
		w32(t.ram, REM, 0xdeadbeef);
		t.cpu.regs[hle.REG_ECX] = CHAIN;
		t.cpu.regs[hle.REG_EDX] = data;
		return t.call(cb, REM);
	};
	const chain = () => [...Array(words)].map((_, i) => new DataView(t.ram.buffer).getUint32(CHAIN + i * 4, true));
	return { ...t, run, chain, CHAIN, REM };
}

test('SymCrypt AppendBlocks traps compress whole blocks and report the remainder', () => {
	for (const [name, sig, init, compress] of [
		['SymCryptSha256AppendBlocks', fromSig(SHA256_DISPATCH), sha.SHA256_INIT, sha.sha256Blocks],
		['SymCryptSha1AppendBlocks', fromSig(SHA1_BLOCKS), sha.SHA1_INIT, sha.sha1Blocks],
	]) {
		for (const cb of [0, 63, 64, 200, 0x2345]) {
			const t = shaCall(name, sig);
			const data = randomBytes(cb);
			t.ram.set(data, 0x300ff0);
			t.run([...init], 0x300ff0, cb);
			const expect = Uint32Array.from(init);
			compress(expect, data, 0, Math.floor(cb / 64));
			assert.deepEqual(t.chain(), [...expect], `${name} ${cb}`);
			assert.equal(new DataView(t.ram.buffer).getUint32(t.REM, true), cb % 64);
			assert.equal(t.cpu.eip, RET_ADDR);
			assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP, 'fastcall pops the two stack arguments');
		}
	}
});

test('a SymCrypt call that hits a not-present page commits the blocks before it and resumes', () => {
	const t = shaCall('SymCryptSha256AppendBlocks', fromSig(SHA256_DISPATCH));
	const data = randomBytes(0x3000);
	const src = 0x300f00;
	t.ram.set(data, src);
	// the page at 0x302000 is paged out: 0x1100 bytes before it, 0x1100 - 0x1100 % 64 = 0x1100
	t.cpu.faultPages.add(0x302);
	assert.throws(() => t.run([...sha.SHA256_INIT], src, 0x3000), (e) => e instanceof CpuException && e.vector === 14);
	const part = Uint32Array.from(sha.SHA256_INIT);
	sha.sha256Blocks(part, data, 0, 0x1100 / 64);
	assert.deepEqual(t.chain(), [...part]);
	assert.equal(t.cpu.regs[hle.REG_EDX], src + 0x1100);
	assert.equal(new DataView(t.ram.buffer).getUint32(t.cpu.regs[hle.REG_ESP] + 4, true), 0x3000 - 0x1100);
	assert.equal(new DataView(t.ram.buffer).getUint32(t.REM, true), 0xdeadbeef, 'remainder written only at the end');
	// the guest pages the data in and executes the trap again with the updated arguments
	t.cpu.faultPages.clear();
	t.cpu.eip = t.entry + hle.TRAP_BYTES;
	t.mgr.dispatch(t.cpu);
	const full = Uint32Array.from(sha.SHA256_INIT);
	sha.sha256Blocks(full, data, 0, 0x3000 / 64);
	assert.deepEqual(t.chain(), [...full]);
	assert.equal(new DataView(t.ram.buffer).getUint32(t.REM, true), 0);
	assert.equal(t.cpu.eip, RET_ADDR);
	assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP);
});

const QPC_SIG = target('KeQueryPerformanceCounter').spec.signatures[0];
const QPC = { rollover: 0x80001100, low: 0x80001104, high: 0x80001108, lastLo: 0x8000110c, lastHi: 0x80001110 };

function qpcSetup() {
	const bytes = fromSig(QPC_SIG, {
		2: QPC.rollover,
		75: QPC.rollover,
		19: QPC.low,
		53: QPC.low,
		25: QPC.high,
		59: QPC.high,
		88: QPC.lastHi,
		111: QPC.lastHi,
		98: QPC.lastLo,
		105: QPC.lastLo,
		129: 1193182,
	});
	const t = setup('KeQueryPerformanceCounter', bytes);
	assert.ok(t.trap);
	// the HAL variables live at 0x80001100: back them with RAM at 0x201100
	const tr = t.cpu.translate32.bind(t.cpu);
	t.cpu.translate32 = (va, wr) => ((va >>> 0) >= 0x80000000 ? (va - 0x80000000 + 0x200000) >>> 0 : tr(va, wr));
	const set = (k, v) => w32(t.ram, QPC[k] - 0x80000000 + 0x200000, v);
	const get = (k) => new DataView(t.ram.buffer).getUint32(QPC[k] - 0x80000000 + 0x200000, true);
	const value = () => t.cpu.regs[hle.REG_EDX] * 0x100000000 + t.cpu.regs[hle.REG_EAX];
	return { ...t, set, get, value };
}

test('KeQueryPerformanceCounter computes the halx86 PIT counter exactly', () => {
	const t = qpcSetup();
	// timer not set up yet: zero, Frequency untouched
	w32(t.ram, 0x301000, 0x55);
	t.call(0x301000);
	assert.equal(t.value(), 0);
	assert.equal(t.ram[0x301000], 0x55);
	assert.equal(t.host.pit.latches, 0);
	// base 0x1_00000100, 932 counts into the 11932-count period
	t.set('rollover', 11932);
	t.set('low', 0x100);
	t.set('high', 1);
	t.host.pit.count = 11000;
	t.call(0x301000);
	assert.equal(t.value(), 0x100000100 + 932);
	assert.equal(t.get('lastLo'), 0x100 + 932);
	assert.equal(t.get('lastHi'), 1);
	assert.equal(new DataView(t.ram.buffer).getUint32(0x301000, true), 1193182);
	assert.equal(new DataView(t.ram.buffer).getUint32(0x301004, true), 0);
	assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP, 'ret 4');
	assert.equal(t.host.pit.latches, 1);
	// NULL Frequency, low dword carry into the high dword
	t.set('low', 0xfffffff0);
	t.set('high', 2);
	t.call(0);
	assert.equal(t.value(), 2 * 0x100000000 + 0xfffffff0 + 932);
});

test('KeQueryPerformanceCounter keeps the HAL monotonic clamp and retries like the HAL', () => {
	const t = qpcSetup();
	t.set('rollover', 11932);
	t.set('low', 0x10000);
	t.set('high', 0);
	t.host.pit.count = 11000;
	const val = 0x10000 + 932;
	// 100 counts backwards with interrupts off: the HAL returns val - (last - val)
	t.set('lastLo', val + 100);
	t.call(0);
	assert.equal(t.value(), val - 100);
	assert.equal(t.get('lastLo'), val - 100);
	// with interrupts on it waits for the tick instead: back to the entry, nothing changed
	t.set('lastLo', val + 100);
	t.cpu.ie = true;
	t.cpu.regs[hle.REG_EAX] = 0x1234;
	t.call(0);
	assert.equal(t.cpu.eip, t.entry);
	assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP - 8, 'argument and return address still on the stack');
	assert.equal(t.cpu.regs[hle.REG_EAX], 0x1234);
	assert.equal(t.get('lastLo'), val + 100);
	assert.equal(t.trap.stats.retries, 1);
	// more than a period backwards: the last value is dropped and the counter read again
	t.cpu.ie = false;
	t.set('lastLo', val + 20000);
	const latches = t.host.pit.latches;
	t.call(0);
	assert.equal(t.value(), val);
	assert.equal(t.host.pit.latches, latches + 2);
	// counter reloaded before the tick: a full period without interrupts, a retry with them
	t.set('lastLo', 0);
	t.host.pit.count = 0;
	t.call(0);
	assert.equal(t.value(), 0x10000 + 11932);
	t.cpu.ie = true;
	t.call(0);
	assert.equal(t.cpu.eip, t.entry);
});

test('KiXMMIZeroPageNoSave zeroes the page and leaves the registers the routine leaves', () => {
	const t = setup('KiXMMIZeroPageNoSave', fromSig(target('KiXMMIZeroPageNoSave').spec.signatures[0]));
	assert.ok(t.trap);
	t.ram.fill(0xab, 0x300000, 0x302000);
	t.cpu.regs[hle.REG_ECX] = 0x301000;
	w32(t.ram, STACK_TOP - 8, 0x13579bdf);
	t.call();
	assert.ok(t.ram.subarray(0x301000, 0x302000).every((b) => b === 0));
	assert.equal(t.ram[0x300fff], 0xab);
	assert.equal(t.cpu.regs[hle.REG_ECX], 0x302000);
	assert.equal(t.cpu.regs[hle.REG_EAX], 0x13579bdf, 'xchg eax,[esp-4]');
	assert.equal(new DataView(t.ram.buffer).getUint32(STACK_TOP - 8, true), 0);
	assert.equal(t.cpu.regs[hle.REG_ESP], STACK_TOP);
	t.cpu.regs[hle.REG_ECX] = 0x301008;
	assert.throws(() => t.call(), (e) => e instanceof CpuException && e.vector === 13);
});

test('GuestTrapManager.revalidate never orphans trap bytes when VA maps to a different frame', () => {
	const ram = new Uint8Array(64 * 1024);
	const view = new DataView(ram.buffer);
	const host = {
		ram,
		view,
		readPhys8: (pa) => ram[pa],
		writePhys8: (pa, v) => { ram[pa] = v & 0xff; },
		writePhysFast8: (pa, v) => { ram[pa] = v & 0xff; },
		noteRamWrite: () => {},
		bulk: null,
		in8: () => 0,
		out8: () => {},
		registerCallback: () => {},
	};
	const va = 0x742a1610n;
	const pa1 = 0x2000;
	const pa2 = 0x4000;
	const orig = Uint8Array.from([0x8b, 0xff, 0x55, 0x8b, 0xec]);
	ram.set(orig, pa1);
	ram.set(orig, pa2);

	const mkSpace = (cr3, targetPa) => ({
		is64: false,
		paging: { cr3, pae: false, pse: false, longMode: false },
		translate: (addr) => {
			const off = Number(addr - va);
			return off >= 0 && off < 16 ? targetPa + off : -1;
		},
		readBytes: (addr, len) => {
			const off = Number(addr - va);
			if (off < 0 || off + len > 16) return null;
			return ram.slice(targetPa + off, targetPa + off + len);
		},
	});

	let calls = 0;
	const mgr = new hle.GuestTrapManager(host);
	const trap = mgr.installTrap(mkSpace(0x1000n, pa1), va, {
		name: 'dwmapi.dll!DwmIsCompositionEnabled',
		convention: 'stdcall',
		argCount: 1,
		signatures: [''],
		userMode: true,
		processImage: true,
		handler: () => {
			calls++;
			return 'return';
		},
	});
	assert.ok(trap);
	assert.deepEqual([...ram.subarray(pa1, pa1 + 3)], [0xfe, 0x38, hle.CB_GUEST_HLE]);

	// Another process maps the same VA to a separate (COW) physical frame with clean bytes.
	mgr.revalidate(() => mkSpace(0x2000n, pa2));
	assert.equal(trap.active, true);
	assert.equal(trap.phys[0], pa1);
	assert.equal(mgr.findByPhys(pa1), trap);
	assert.equal(mgr.findByPhys(pa2), null);
	assert.deepEqual([...ram.subarray(pa1, pa1 + 3)], [0xfe, 0x38, hle.CB_GUEST_HLE]);
	assert.deepEqual([...ram.subarray(pa2, pa2 + 3)], [0x8b, 0xff, 0x55]);

	// Calling the trapped bytes on pa1 still dispatches cleanly without #UD.
	const fakeCpu = {
		is64: false,
		cpl: 3,
		eip: Number(va) + 3,
		esp: 0x8000,
		regs: new Uint32Array(8),
		getReg(i) { return BigInt(i === hle.REG_ESP ? this.esp : this.regs[i]); },
		setReg(i, v) { if (i === hle.REG_ESP) this.esp = Number(v); else this.regs[i] = Number(v); },
		getIp() { return BigInt(this.eip); },
		setIp(v) { this.eip = Number(v); },
		reg32(i) { return i === hle.REG_ESP ? this.esp : this.regs[i]; },
		setReg32(i, v) { if (i === hle.REG_ESP) this.esp = v >>> 0; else this.regs[i] = v >>> 0; },
		ip32() { return this.eip >>> 0; },
		setIp32(v) { this.eip = v >>> 0; },
		translate: (a) => pa1 + Number(a - va),
		translate32: (a) => pa1 + ((a >>> 0) - Number(va)),
		addCycles: () => {},
		fsBase: () => 0n,
		interruptsEnabled: () => true,
		raiseInvalidOpcode: () => { throw new CpuException(6); },
	};
	w32(ram, 0x8000, 0x12345678);
	mgr.dispatch(fakeCpu);
	assert.equal(calls, 1);

	// Once pa1 no longer contains the trap bytes (frame discarded/reused), revalidate re-arms on pa2.
	ram.fill(0x00, pa1, pa1 + 3);
	mgr.revalidate(() => mkSpace(0x1000n, pa2));
	assert.equal(trap.active, true);
	assert.equal(trap.phys[0], pa2);
	assert.equal(mgr.findByPhys(pa1), null);
	assert.equal(mgr.findByPhys(pa2), trap);
	assert.deepEqual([...ram.subarray(pa2, pa2 + 3)], [0xfe, 0x38, hle.CB_GUEST_HLE]);
});
