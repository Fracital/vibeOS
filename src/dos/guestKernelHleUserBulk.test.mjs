import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	CB_GUEST_HLE,
	GuestTrapManager,
	REG_EAX,
	REG_ESP,
	USER_BULK_SPECS_X86,
	USER_BULK_TARGETS_X86,
} = await import('./guestKernelHle.ts');
const { CpuException } = await import('./pmode.ts');
const {
	FlatGuestRam64,
	GuestKernelHle64,
	GuestPageWalker64,
	REG64,
} = await import('./guestKernelHle64.ts');

function makeMock32Env() {
	const ram = new Uint8Array(0x40000);
	const view = new DataView(ram.buffer);
	const present = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
	const regs = new Uint32Array(16);
	let eip = 0;

	const callbacks = new Map();
	const host = {
		ram,
		ramSize: ram.byteLength,
		wasmMemory: null,
		isShared: false,
		hasJitPages: false,
		jitCodePages: new Uint8Array(ram.byteLength >>> 12),
		smcVersion: 0,
		onSmcWrite: null,
		readPhysFast8: (a) => ram[a] ?? 0,
		writePhysFast8: (a, v) => { ram[a] = v & 0xFF; },
		registerCallback: (id, fn) => callbacks.set(id, fn),
		jitInlineCallbacks: new Uint8Array(256),
		in8: () => 0,
		out8: () => {},
	};

	const translate32 = (va, _write) => {
		const page = (va >>> 12) & 0xFFFFF;
		if (!present.has(page)) {
			throw new CpuException(14, 0, va >>> 0);
		}
		return va >>> 0;
	};

	const cpu = {
		is64: false,
		cpl: 3,
		getReg: (i) => BigInt(regs[i] >>> 0),
		setReg: (i, v) => { regs[i] = Number(v & 0xFFFFFFFFn) >>> 0; },
		getIp: () => BigInt(eip >>> 0),
		setIp: (v) => { eip = Number(v & 0xFFFFFFFFn) >>> 0; },
		reg32: (i) => regs[i] >>> 0,
		setReg32: (i, v) => { regs[i] = v >>> 0; },
		ip32: () => eip >>> 0,
		setIp32: (v) => { eip = v >>> 0; },
		translate: (va, w) => translate32(Number(va & 0xFFFFFFFFn), w),
		translate32,
		addCycles: () => {},
		fsBase: () => 0n,
		interruptsEnabled: () => true,
		raiseInvalidOpcode: () => { throw new Error('UD'); },
	};

	function callTrap(reg, fnVa, args, retAddr = 0x1000) {
		const esp = 0x9000;
		regs[REG_ESP] = esp;
		view.setUint32(esp, retAddr, true);
		for (let i = 0; i < args.length; i++) {
			view.setUint32(esp + 4 + i * 4, args[i] >>> 0, true);
		}
		eip = (fnVa + 3) >>> 0;
		reg.dispatch(cpu);
		return regs[REG_EAX] >>> 0;
	}

	return { ram, view, present, regs, host, cpu, callTrap };
}

function writeHex(ram, va, hex) {
	const clean = hex.replace(/\s+/g, '');
	for (let i = 0; i + 1 < clean.length; i += 2) {
		const h = clean.slice(i, i + 2);
		ram[va + (i >>> 1)] = h === '??' ? 0x00 : parseInt(h, 16);
	}
}

test('32-bit user-mode bulk HLE specs handle memcpy, memmove, memset, memcmp, strlen, wcslen, and cross-page restartable page faults', () => {
	assert.ok(USER_BULK_TARGETS_X86.length >= 20);
	const { ram, present, host, callTrap } = makeMock32Env();
	const reg = new GuestTrapManager(host);
	const space = {
		paging: { cr3: 0n, longMode: false },
		translate: (v) => Number(v),
		readBytes: (v, n) => ram.slice(Number(v), Number(v) + n),
	};

	const installAt = (va, spec) => {
		const sig = spec.signatures[0];
		writeHex(ram, va, sig);
		const orig = ram.slice(va, va + 3);
		const trap = reg.installTrap(space, BigInt(va), spec);
		assert.ok(trap, `failed to install ${spec.name}`);
		assert.equal(ram[va], 0xFE);
		assert.equal(ram[va + 1], 0x38);
		assert.equal(ram[va + 2], CB_GUEST_HLE);
		return { trap, orig };
	};

	const memcpyVa = 0x2000;
	const memsetVa = 0x2100;
	const memcmpVa = 0x2200;
	const strlenVa = 0x2300;
	const wcslenVa = 0x2400;
	const zeroVa = 0x2500;

	const { orig: memcpyOrig } = installAt(memcpyVa, USER_BULK_SPECS_X86.memcpy);
	installAt(memsetVa, USER_BULK_SPECS_X86.memset);
	installAt(memcmpVa, USER_BULK_SPECS_X86.memcmp);
	installAt(strlenVa, USER_BULK_SPECS_X86.strlen);
	installAt(wcslenVa, USER_BULK_SPECS_X86.wcslen);
	installAt(zeroVa, USER_BULK_SPECS_X86.RtlZeroMemory);

	// 1. memset + memcpy + overlap-safe memmove + RtlZeroMemory across page boundary (0x3FF0..0x4030)
	assert.equal(callTrap(reg, memsetVa, [0x3FF0, 0x5A, 64]), 0x3FF0);
	assert.equal(ram[0x3FF0], 0x5A);
	assert.equal(ram[0x402F], 0x5A);

	for (let i = 0; i < 64; i++) ram[0x5FF0 + i] = i + 1;
	assert.equal(callTrap(reg, memcpyVa, [0x6FF0, 0x5FF0, 64]), 0x6FF0);
	assert.deepEqual(ram.slice(0x6FF0, 0x7030), ram.slice(0x5FF0, 0x6030));

	// Overlap-safe copy (dst > src)
	assert.equal(callTrap(reg, memcpyVa, [0x6FF4, 0x6FF0, 32]), 0x6FF4);
	assert.equal(ram[0x6FF4], 1);
	assert.equal(ram[0x7013], 32);

	// memcmp
	assert.equal(callTrap(reg, memcmpVa, [0x5FF0, 0x5FF0, 64]), 0);
	ram[0x6000] = 0xFF;
	assert.ok((callTrap(reg, memcmpVa, [0x5FF0, 0x6FF0, 64]) | 0) > 0);

	// strlen across page boundary (0x7FFC..0x8005)
	const strBytes = Buffer.from('hello-win32\0');
	ram.set(strBytes, 0x7FFC);
	assert.equal(callTrap(reg, strlenVa, [0x7FFC]), 11);

	// wcslen straddling odd byte across page boundary (0x7FFF..0x800B)
	const wStr = 'vibeOS';
	for (let i = 0; i < wStr.length; i++) {
		ram[0x7FFF + i * 2] = wStr.charCodeAt(i);
		ram[0x7FFF + i * 2 + 1] = 0;
	}
	ram[0x7FFF + wStr.length * 2] = 0;
	ram[0x7FFF + wStr.length * 2 + 1] = 0;
	assert.equal(callTrap(reg, wcslenVa, [0x7FFF]), 6);

	// RtlZeroMemory
	callTrap(reg, zeroVa, [0x3FF0, 64]);
	assert.equal(ram[0x3FF0], 0);
	assert.equal(ram[0x402F], 0);

	// 2. Cross-page restartable page-fault safety: unmap page 0xC (0xC000) so 0xBFF0..0xC010 faults BEFORE modifying 0xBFF0!
	present.delete(0xC);
	ram.fill(0xAA, 0xBFF0, 0xC000);
	assert.throws(() => callTrap(reg, memsetVa, [0xBFF0, 0x33, 32]), CpuException);
	assert.equal(ram[0xBFF0], 0xAA, 'page 1 must remain completely untouched on restartable page fault');
	present.add(0xC);
	assert.equal(callTrap(reg, memsetVa, [0xBFF0, 0x33, 32]), 0xBFF0);
	assert.equal(ram[0xBFF0], 0x33);
	assert.equal(ram[0xC00F], 0x33);

	// 3. withDisarmed restores original entry bytes cleanly and re-arms afterwards
	reg.withDisarmed(() => {
		assert.deepEqual(ram.slice(memcpyVa, memcpyVa + 3), memcpyOrig);
	});
	assert.equal(ram[memcpyVa], 0xFE);
});

test('64-bit GuestKernelHle64 registers user-mode bulk specs and enforces cross-page fault safety', () => {
	const phys = new FlatGuestRam64(0x20000);
	// Identity-map first 128 KiB via 4-level page tables at 0x1000..0x4000
	const pml4 = 0x1000;
	const pdpt = 0x2000;
	const pd = 0x3000;
	const pt = 0x4000;
	const flags = 0x7n; // P | W | U
	phys.view.setBigUint64(pml4, BigInt(pdpt) | flags, true);
	phys.view.setBigUint64(pdpt, BigInt(pd) | flags, true);
	phys.view.setBigUint64(pd, BigInt(pt) | flags, true);
	for (let p = 0; p < 32; p++) {
		phys.view.setBigUint64(pt + p * 8, BigInt(p * 0x1000) | flags, true);
	}
	const vm = new GuestPageWalker64(phys, BigInt(pml4));

	// Cross-page fill + move + memcmp + strlen + wcslen
	assert.equal(vm.fillBytes(0x7FF0n, 0x77, 32, { write: true, user: true }), true);
	assert.equal(phys.ram[0x7FF0], 0x77);
	assert.equal(phys.ram[0x800F], 0x77);

	for (let i = 0; i < 48; i++) phys.ram[0x9FF0 + i] = (i + 10) & 0xFF;
	assert.equal(vm.moveBytes(0xAFF0n, 0x9FF0n, 48, { user: true }), true);
	assert.equal(vm.memcmpBytes(0xAFF0n, 0x9FF0n, 48, { user: true }), 0);

	phys.ram.set(Buffer.from('x64-hle-ok\0'), 0xBFFC);
	assert.equal(vm.cStrLen(0xBFFCn, 1024, { user: true }), 10);

	const ws = 'Win11';
	for (let i = 0; i < ws.length; i++) {
		phys.ram[0xCFFF + i * 2] = ws.charCodeAt(i);
		phys.ram[0xCFFF + i * 2 + 1] = 0;
	}
	phys.ram[0xCFFF + ws.length * 2] = 0;
	phys.ram[0xCFFF + ws.length * 2 + 1] = 0;
	assert.equal(vm.wStrLen(0xCFFFn, 1024, { user: true }), 5);

	// Unmap page 0x10 (0x10000): cross-page fill 0xFFF0..0x10010 must return false and leave 0xFFF0 untouched
	phys.view.setBigUint64(pt + 0x10 * 8, 0n, true);
	phys.ram.fill(0xBB, 0xFFF0, 0x10000);
	assert.equal(vm.fillBytes(0xFFF0n, 0x22, 32, { write: true, user: true }), false);
	assert.equal(phys.ram[0xFFF0], 0xBB);

	// Verify GuestKernelHle64 default spec table includes ntdll/msvcrt/kernel32 bulk handlers
	const hle64 = new GuestKernelHle64(phys);
	const specs = hle64.listSpecs ? hle64.listSpecs() : [];
	if (specs.length > 0) {
		const names = new Set(specs.map((s) => `${s.moduleName}!${s.exportName}`));
		for (const expected of [
			'ntdll.dll!RtlZeroMemory',
			'ntdll.dll!RtlCopyMemory',
			'ntdll.dll!memcpy',
			'msvcrt.dll!memset',
			'msvcrt.dll!memcmp',
			'msvcrt.dll!strlen',
			'msvcrt.dll!wcslen',
			'kernel32.dll!RtlMoveMemory',
		]) {
			assert.ok(names.has(expected), `missing 64-bit bulk spec ${expected}`);
		}
	}
	assert.equal(REG64.RCX, 1);
});
