import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const wasmPath = fileURLToPath(new URL('../../public/vibedos-wasm/vibe-hot.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

const { initVibeHotFromBytes, isVibeHotReady, setVibeHotEnabled } = await import('./vibeHot.ts');
const pe = await import('./guestPe.ts');
const hle = await import('./guestKernelHle.ts');
const exp = await import('./explorerHlePatches.ts');
const hle64Mod = await import('./guestKernelHle64.ts');

const RAM_SIZE = 2 * 1024 * 1024;
const HOTPATCH_PROLOGUE = Uint8Array.from([0x8b, 0xff, 0x55, 0x8b, 0xec, 0x90, 0x90, 0x90]);
const WM_NCHITTEST = 0x0084;
const HTCLOSE = 20;

function makeLparam(x, y) {
	return (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0;
}

function w16(b, o, v) {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
}

function w32(b, o, v) {
	new DataView(b.buffer, b.byteOffset).setUint32(o, v >>> 0, true);
}

function r32(b, o) {
	return new DataView(b.buffer, b.byteOffset).getUint32(o, true);
}

function writeAscii(b, o, s) {
	for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i) & 0xff;
	b[o + s.length] = 0;
}

function writeUtf16(b, o, s) {
	for (let i = 0; i < s.length; i++) w16(b, o + i * 2, s.charCodeAt(i));
	w16(b, o + s.length * 2, 0);
}

function make32Harness(options = {}) {
	const ram = new Uint8Array(RAM_SIZE);
	const host = {
		ram,
		ramSize: RAM_SIZE,
		wasmMemory: null,
		isShared: false,
		hasJitPages: false,
		jitCodePages: new Uint8Array(RAM_SIZE >>> 12),
		smcVersion: 0,
		onSmcWrite: null,
		readPhysFast8: (a) => ram[a],
		writePhysFast8: (a, v) => {
			ram[a] = v & 0xff;
		},
		registerCallback: () => {},
	};
	const traps = new hle.GuestTrapManager(host);
	const explorer = new exp.ExplorerHlePatches(traps, host, options);
	const space = new pe.GuestAddressSpace({ ram, ramSize: RAM_SIZE }, { cr0: 0, cr3: 0n, cr4: 0, longMode: false });

	const regs = new Uint32Array(8);
	let eip = 0;
	const cpu = {
		is64: false,
		cpl: 3,
		getReg: (i) => BigInt(regs[i & 7] >>> 0),
		setReg: (i, v) => {
			regs[i & 7] = Number(v & 0xffffffffn);
		},
		getIp: () => BigInt(eip >>> 0),
		setIp: (v) => {
			eip = Number(v & 0xffffffffn);
		},
		reg32: (i) => regs[i & 7] >>> 0,
		setReg32: (i, v) => {
			regs[i & 7] = v >>> 0;
		},
		ip32: () => eip >>> 0,
		setIp32: (v) => {
			eip = v >>> 0;
		},
		translate: (va) => Number(va & 0xffffffffn),
		translate32: (va) => va >>> 0,
		addCycles: () => {},
		fsBase: () => 0n,
		interruptsEnabled: () => true,
		raiseInvalidOpcode: () => {
			throw new Error('UD');
		},
	};

	const RETURN_ADDR = 0x10000;
	function callTrap(entryVa, args, sp = 0x40000) {
		regs.fill(0);
		regs[hle.REG_ESP] = sp >>> 0;
		regs[hle.REG_EBP] = 0x41000;
		w32(ram, sp, RETURN_ADDR);
		for (let i = 0; i < args.length; i++) w32(ram, sp + 4 * (i + 1), args[i] >>> 0);
		eip = (entryVa + hle.TRAP_BYTES) >>> 0;
		traps.dispatch(cpu);
		return {
			eax: regs[hle.REG_EAX] >>> 0,
			esp: regs[hle.REG_ESP] >>> 0,
			eip: eip >>> 0,
			returned: (eip >>> 0) === RETURN_ADDR,
		};
	}

	function installExport(modName, exportName, va) {
		ram.set(HOTPATCH_PROLOGUE, va);
		const spec = explorer.specFor(modName, exportName);
		assert.ok(spec, `specFor(${modName}, ${exportName}) must exist`);
		const trap = traps.installTrap(space, BigInt(va), spec);
		assert.ok(trap, `installTrap(${modName}!${exportName}) must succeed`);
		return trap;
	}

	return { ram, explorer, callTrap, installExport };
}

const PTE_P = 0x1n;
const PTE_RW = 0x2n;
const PTE_US = 0x4n;

class PageTableBuilder64 {
	constructor(ram, cr3 = 0x1000n) {
		this.ram = ram;
		this.cr3 = cr3;
		this.nextTablePa = cr3 + 0x1000n;
	}

	allocTable() {
		const pa = this.nextTablePa;
		this.nextTablePa += 0x1000n;
		return pa;
	}

	ensureEntry(tablePa, index, flags) {
		const entryPa = tablePa + index * 8n;
		const existing = this.ram.view.getBigUint64(Number(entryPa), true);
		if ((existing & PTE_P) !== 0n) {
			return existing & 0x000ffffffffff000n;
		}
		const child = this.allocTable();
		this.ram.view.setBigUint64(Number(entryPa), child | flags, true);
		return child;
	}

	map4K(va, pa, flags = PTE_P | PTE_RW | PTE_US) {
		const pdpt = this.ensureEntry(this.cr3, (va >> 39n) & 0x1ffn, PTE_P | PTE_RW | PTE_US);
		const pd = this.ensureEntry(pdpt, (va >> 30n) & 0x1ffn, PTE_P | PTE_RW | PTE_US);
		const pt = this.ensureEntry(pd, (va >> 21n) & 0x1ffn, PTE_P | PTE_RW | PTE_US);
		this.ram.view.setBigUint64(Number(pt + ((va >> 12n) & 0x1ffn) * 8n), (pa & 0x000ffffffffff000n) | flags, true);
	}
}

function setupCall64(cpu, walker, fnVa, retRip, rsp, args) {
	cpu.setRip(fnVa);
	cpu.setReg(hle64Mod.REG64.RSP, rsp);
	assert.equal(walker.writeU64(rsp, retRip), true);
	if (args.length > 0) cpu.setReg(hle64Mod.REG64.RCX, args[0]);
	if (args.length > 1) cpu.setReg(hle64Mod.REG64.RDX, args[1]);
	if (args.length > 2) cpu.setReg(hle64Mod.REG64.R8, args[2]);
	if (args.length > 3) cpu.setReg(hle64Mod.REG64.R9, args[3]);
	for (let i = 4; i < args.length; i++) {
		assert.equal(walker.writeU64(rsp + 0x28n + BigInt((i - 4) * 8), args[i]), true);
	}
}

test('loads real vibe-hot.wasm and routes 32-bit x86 stdcall dwmapi.dll + shell32.dll traps through Rust WASM', async () => {
	const exportsObj = await initVibeHotFromBytes(wasmBytes);
	assert.ok(exportsObj, 'vibe-hot.wasm must instantiate');
	assert.equal(isVibeHotReady(), true);

	const { ram, explorer, callTrap, installExport } = make32Harness({ dwmCompositionEnabled: true });

	const isCompVa = 0x21000;
	const extendVa = 0x21100;
	const setAttrVa = 0x21200;
	const getAttrVa = 0x21300;
	const defProcVa = 0x21400;
	const appBarVa = 0x21500;
	const notifyWVa = 0x21600;
	const notifyAVa = 0x21700;

	installExport('dwmapi.dll', 'DwmIsCompositionEnabled', isCompVa);
	installExport('dwmapi.dll', 'DwmExtendFrameIntoClientArea', extendVa);
	installExport('dwmapi.dll', 'DwmSetWindowAttribute', setAttrVa);
	installExport('dwmapi.dll', 'DwmGetWindowAttribute', getAttrVa);
	installExport('dwmapi.dll', 'DwmDefWindowProc', defProcVa);
	installExport('shell32.dll', 'SHAppBarMessage', appBarVa);
	installExport('shell32.dll', 'Shell_NotifyIconW', notifyWVa);
	installExport('shell32.dll', 'Shell_NotifyIconA', notifyAVa);

	// 1. DwmIsCompositionEnabled -> TRUE (1) via Rust HotDwmDesktopManager
	const enabledPtr = 0x50000;
	w32(ram, enabledPtr, 0);
	const rComp = callTrap(isCompVa, [enabledPtr]);
	assert.equal(rComp.returned, true);
	assert.equal(rComp.eax, exp.S_OK);
	assert.equal(r32(ram, enabledPtr), 1);

	// 2. DwmExtendFrameIntoClientArea with sheet-of-glass MARGINS(-1, -1, -1, -1)
	const marginsPtr = 0x50010;
	w32(ram, marginsPtr + 0, 0xffffffff);
	w32(ram, marginsPtr + 4, 0xffffffff);
	w32(ram, marginsPtr + 8, 0xffffffff);
	w32(ram, marginsPtr + 12, 0xffffffff);
	assert.equal(callTrap(extendVa, [0x1001, marginsPtr]).eax, exp.S_OK);

	// 3. DwmSetWindowAttribute -> DwmGetWindowAttribute round-trip + DWMWA_EXTENDED_FRAME_BOUNDS
	const inAttrPtr = 0x50030;
	const outAttrPtr = 0x50040;
	w32(ram, inAttrPtr, 1);
	assert.equal(callTrap(setAttrVa, [0x1001, exp.DWMWA_USE_IMMERSIVE_DARK_MODE, inAttrPtr, 4]).eax, exp.S_OK);
	w32(ram, outAttrPtr, 0);
	assert.equal(callTrap(getAttrVa, [0x1001, exp.DWMWA_USE_IMMERSIVE_DARK_MODE, outAttrPtr, 4]).eax, exp.S_OK);
	assert.equal(r32(ram, outAttrPtr), 1);

	const rectPtr = 0x50060;
	assert.equal(callTrap(getAttrVa, [0x1001, exp.DWMWA_EXTENDED_FRAME_BOUNDS, rectPtr, 16]).eax, exp.S_OK);
	assert.equal(r32(ram, rectPtr + 0), 0);
	assert.equal(r32(ram, rectPtr + 4), 0);
	assert.equal(r32(ram, rectPtr + 8), 800);
	assert.equal(r32(ram, rectPtr + 12), 600);

	// 4. DwmDefWindowProc hit-tests Win7 close button on default (0,0,800,600) frame -> HTCLOSE (20)
	const lresPtr = 0x50080;
	w32(ram, lresPtr, 0);
	const rDefHit = callTrap(defProcVa, [0x1001, WM_NCHITTEST, 0, makeLparam(760, 10), lresPtr]);
	assert.equal(rDefHit.returned, true);
	assert.equal(rDefHit.eax, 1);
	assert.equal(r32(ram, lresPtr), HTCLOSE);

	const rDefMiss = callTrap(defProcVa, [0x1001, WM_NCHITTEST, 0, makeLparam(200, 200), lresPtr]);
	assert.equal(rDefMiss.returned, true);
	assert.equal(rDefMiss.eax, 0);

	// 5. SHAppBarMessage via Rust HotExplorerShell
	const abd = 0x51000;
	w32(ram, abd + exp.ABD32_CBSIZE, exp.ABD32_SIZE);
	w32(ram, abd + exp.ABD32_HWND, 0x3333);
	assert.equal(callTrap(appBarVa, [exp.ABM_GETTASKBARPOS, abd]).eax, 1);
	assert.equal(r32(ram, abd + exp.ABD32_UEDGE), exp.ABE_BOTTOM);
	assert.equal(r32(ram, abd + exp.ABD32_RC + 8), 1024);
	assert.equal(r32(ram, abd + exp.ABD32_RC + 12), 768);

	w32(ram, abd + exp.ABD32_LPARAM, exp.ABS_AUTOHIDE | exp.ABS_ALWAYSONTOP);
	assert.equal(callTrap(appBarVa, [exp.ABM_SETSTATE, abd]).eax, 1);
	assert.equal(callTrap(appBarVa, [exp.ABM_GETSTATE, abd]).eax, exp.ABS_AUTOHIDE | exp.ABS_ALWAYSONTOP);

	// Register and dock a right-edge AppBar via Rust AppBarManager
	w32(ram, abd + exp.ABD32_UEDGE, exp.ABE_RIGHT);
	w32(ram, abd + exp.ABD32_RC + 0, 960);
	w32(ram, abd + exp.ABD32_RC + 4, 0);
	w32(ram, abd + exp.ABD32_RC + 8, 1024);
	w32(ram, abd + exp.ABD32_RC + 12, 768);
	assert.equal(callTrap(appBarVa, [exp.ABM_NEW, abd]).eax, 1);
	assert.equal(callTrap(appBarVa, [exp.ABM_SETPOS, abd]).eax, 1);

	// 6. Shell_NotifyIconW pure balloon suppression + Shell_NotifyIconA mixed NIF_INFO stripping
	const nidW = 0x52000;
	w32(ram, nidW + exp.NID_CBSIZE, exp.NID_W_V2_SIZE);
	w32(ram, nidW + exp.NID_HWND, 0x4444);
	w32(ram, nidW + exp.NID_UID, 1);
	w32(ram, nidW + exp.NID_UFLAGS, exp.NIF_INFO | exp.NIF_REALTIME);
	writeUtf16(ram, nidW + exp.NID_W_SZINFO, 'Rust WASM balloon kill');
	writeUtf16(ram, nidW + exp.NID_W_SZINFOTITLE, 'Security');

	const rBalloonW = callTrap(notifyWVa, [exp.NIM_MODIFY, nidW]);
	assert.equal(rBalloonW.returned, true);
	assert.equal(rBalloonW.eax, 1);
	assert.equal(explorer.telemetry.balloonsBlocked, 1);

	const nidA = 0x53000;
	w32(ram, nidA + exp.NID_CBSIZE, exp.NID_A_V2_SIZE);
	w32(ram, nidA + exp.NID_HWND, 0x4444);
	w32(ram, nidA + exp.NID_UID, 2);
	w32(ram, nidA + exp.NID_UFLAGS, exp.NIF_ICON | exp.NIF_TIP | exp.NIF_INFO);
	writeAscii(ram, nidA + exp.NID_A_SZINFO, 'Mixed ANSI balloon');
	writeAscii(ram, nidA + exp.NID_A_SZINFOTITLE, 'Alert');
	w32(ram, nidA + exp.NID_A_DWINFOFLAGS, 1);

	const rMixedA = callTrap(notifyAVa, [exp.NIM_ADD, nidA]);
	assert.equal(rMixedA.returned, false);
	assert.equal(r32(ram, nidA + exp.NID_UFLAGS), exp.NIF_ICON | exp.NIF_TIP);
	assert.equal(ram[nidA + exp.NID_A_SZINFO], 0);
	assert.equal(ram[nidA + exp.NID_A_SZINFOTITLE], 0);
	assert.equal(r32(ram, nidA + exp.NID_A_DWINFOFLAGS), 0);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);

	assert.ok(
		explorer.telemetry.rustWasmHits >= 14,
		`expected >= 14 rustWasmHits on 32-bit traps, got ${explorer.telemetry.rustWasmHits}`,
	);
	explorer.reset();
});

test('routes 64-bit Microsoft x64 ABI dwmapi.dll + shell32.dll traps through Rust WASM and tracks rustWasmHits in getStats()', () => {
	assert.equal(isVibeHotReady(), true);

	const ram = new hle64Mod.FlatGuestRam64(0x400000);
	const pt = new PageTableBuilder64(ram, 0x1000n);
	const cr3 = pt.cr3;

	const stackBase = 0x0000000000100000n;
	const dataBase = 0x0000000000200000n;
	const codeBase = 0x00007ff920000000n;
	pt.map4K(stackBase, 0x80000n);
	pt.map4K(dataBase, 0x81000n);
	pt.map4K(dataBase + 0x1000n, 0x82000n);
	pt.map4K(codeBase, 0x90000n);

	const walker = new hle64Mod.GuestPageWalker64(ram, cr3);
	const hle64 = new hle64Mod.GuestKernelHle64(ram, { dwmCompositionEnabled: true });

	const install64 = (mod, expName, offset) => {
		const va = codeBase + BigInt(offset);
		assert.equal(walker.writeBytes(va, Uint8Array.from([0x48, 0x83, 0xec, 0x28, 0xc3])), true);
		const spec = hle64.getSpec(mod, expName);
		assert.ok(spec, `missing 64-bit spec ${mod}!${expName}`);
		const trap = hle64.installTrapAtVa(va, cr3, spec);
		assert.ok(trap);
		return va;
	};

	const isCompVa = install64('dwmapi.dll', 'DwmIsCompositionEnabled', 0x000);
	const extendVa = install64('dwmapi.dll', 'DwmExtendFrameIntoClientArea', 0x040);
	const setAttrVa = install64('dwmapi.dll', 'DwmSetWindowAttribute', 0x080);
	const getAttrVa = install64('dwmapi.dll', 'DwmGetWindowAttribute', 0x0c0);
	const defProcVa = install64('dwmapi.dll', 'DwmDefWindowProc', 0x100);
	const appBarVa = install64('shell32.dll', 'SHAppBarMessage', 0x140);
	const notifyWVa = install64('shell32.dll', 'Shell_NotifyIconW', 0x180);
	const notifyAVa = install64('shell32.dll', 'Shell_NotifyIconA', 0x1c0);

	const cpu = new hle64Mod.MockCpu64();
	cpu.cr3 = cr3;
	cpu.cpl = 3;
	const rsp = stackBase + 0x800n;
	const retRip = 0x00007ff700010000n;

	// 1. DwmIsCompositionEnabled
	const enabledVa = dataBase + 0x10n;
	assert.equal(walker.writeU32(enabledVa, 0), true);
	setupCall64(cpu, walker, isCompVa, retRip, rsp, [enabledVa]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), hle64Mod.S_OK_64);
	assert.equal(walker.readU32(enabledVa), 1);

	// 2. DwmExtendFrameIntoClientArea
	const marginsVa = dataBase + 0x20n;
	assert.equal(walker.writeU32(marginsVa + 0n, 0xffffffff), true);
	assert.equal(walker.writeU32(marginsVa + 4n, 0xffffffff), true);
	assert.equal(walker.writeU32(marginsVa + 8n, 0xffffffff), true);
	assert.equal(walker.writeU32(marginsVa + 12n, 0xffffffff), true);
	setupCall64(cpu, walker, extendVa, retRip, rsp, [0x20001n, marginsVa]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), hle64Mod.S_OK_64);

	// 3. DwmSetWindowAttribute -> DwmGetWindowAttribute + DWMWA64_EXTENDED_FRAME_BOUNDS
	const inAttrVa = dataBase + 0x40n;
	const outAttrVa = dataBase + 0x50n;
	assert.equal(walker.writeU32(inAttrVa, 1), true);
	setupCall64(cpu, walker, setAttrVa, retRip, rsp, [
		0x20001n,
		BigInt(hle64Mod.DWMWA64_USE_IMMERSIVE_DARK_MODE),
		inAttrVa,
		4n,
	]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), hle64Mod.S_OK_64);

	setupCall64(cpu, walker, getAttrVa, retRip, rsp, [
		0x20001n,
		BigInt(hle64Mod.DWMWA64_USE_IMMERSIVE_DARK_MODE),
		outAttrVa,
		4n,
	]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), hle64Mod.S_OK_64);
	assert.equal(walker.readU32(outAttrVa), 1);

	const rectVa = dataBase + 0x60n;
	setupCall64(cpu, walker, getAttrVa, retRip, rsp, [
		0x20001n,
		BigInt(hle64Mod.DWMWA64_EXTENDED_FRAME_BOUNDS),
		rectVa,
		16n,
	]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), hle64Mod.S_OK_64);
	assert.equal(walker.readU32(rectVa + 8n), 800);
	assert.equal(walker.readU32(rectVa + 12n), 600);

	// 4. DwmDefWindowProc hit-tests close button -> returns 1n and writes HTCLOSE (20n) to *plResult
	const lresVa = dataBase + 0x80n;
	assert.equal(walker.writeU64(lresVa, 0n), true);
	setupCall64(cpu, walker, defProcVa, retRip, rsp, [
		0x20001n,
		BigInt(WM_NCHITTEST),
		0n,
		BigInt(makeLparam(760, 10)),
		lresVa,
	]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), 1n);
	assert.equal(walker.readU64(lresVa), BigInt(HTCLOSE));

	// 5. SHAppBarMessage (x64 APPBARDATA) via Rust HotExplorerShell
	const abdVa = dataBase + 0x100n;
	assert.equal(walker.writeU32(abdVa + BigInt(hle64Mod.ABD64_CBSIZE), hle64Mod.ABD64_SIZE), true);
	assert.equal(walker.writeU64(abdVa + BigInt(hle64Mod.ABD64_HWND), 0x8888n), true);
	setupCall64(cpu, walker, appBarVa, retRip, rsp, [BigInt(hle64Mod.ABM64_GETTASKBARPOS), abdVa]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), 1n);
	assert.equal(walker.readU32(abdVa + BigInt(hle64Mod.ABD64_RC + 8)), 1920);
	assert.equal(walker.readU32(abdVa + BigInt(hle64Mod.ABD64_RC + 12)), 1080);

	assert.equal(
		walker.writeU64(abdVa + BigInt(hle64Mod.ABD64_LPARAM), BigInt(hle64Mod.ABS64_AUTOHIDE | hle64Mod.ABS64_ALWAYSONTOP)),
		true,
	);
	setupCall64(cpu, walker, appBarVa, retRip, rsp, [BigInt(hle64Mod.ABM64_SETSTATE), abdVa]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), 1n);

	setupCall64(cpu, walker, appBarVa, retRip, rsp, [BigInt(hle64Mod.ABM64_GETSTATE), abdVa]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), BigInt(hle64Mod.ABS64_AUTOHIDE | hle64Mod.ABS64_ALWAYSONTOP));

	// 6. Shell_NotifyIconW pure balloon suppression + Shell_NotifyIconA mixed strip
	const nidWVa = dataBase + 0x400n;
	assert.equal(walker.writeU32(nidWVa + BigInt(hle64Mod.NID64_CBSIZE), hle64Mod.NID64_W_V2_SIZE), true);
	assert.equal(walker.writeU64(nidWVa + BigInt(hle64Mod.NID64_HWND), 0x9999n), true);
	assert.equal(walker.writeU32(nidWVa + BigInt(hle64Mod.NID64_UID), 1), true);
	assert.equal(walker.writeU32(nidWVa + BigInt(hle64Mod.NID64_UFLAGS), hle64Mod.NIF64_INFO | hle64Mod.NIF64_REALTIME), true);
	setupCall64(cpu, walker, notifyWVa, retRip, rsp, [BigInt(hle64Mod.NIM64_MODIFY), nidWVa]);
	assert.equal(hle64.handleTrap(cpu), true);
	assert.equal(cpu.getReg(hle64Mod.REG64.RAX), 1n);
	assert.equal(hle64.getBalloonsBlocked(), 1);

	const nidAVa = dataBase + 0x1000n;
	assert.equal(walker.writeU32(nidAVa + BigInt(hle64Mod.NID64_CBSIZE), hle64Mod.NID64_A_V2_SIZE), true);
	assert.equal(walker.writeU64(nidAVa + BigInt(hle64Mod.NID64_HWND), 0x9999n), true);
	assert.equal(walker.writeU32(nidAVa + BigInt(hle64Mod.NID64_UID), 2), true);
	assert.equal(
		walker.writeU32(nidAVa + BigInt(hle64Mod.NID64_UFLAGS), hle64Mod.NIF64_ICON | hle64Mod.NIF64_TIP | hle64Mod.NIF64_INFO),
		true,
	);
	assert.equal(walker.writeU32(nidAVa + BigInt(hle64Mod.NID64_A_SZINFO), 0x41424344), true);
	assert.equal(walker.writeU32(nidAVa + BigInt(hle64Mod.NID64_A_SZINFOTITLE), 0x45464748), true);
	assert.equal(walker.writeU32(nidAVa + BigInt(hle64Mod.NID64_A_DWINFOFLAGS), 2), true);
	setupCall64(cpu, walker, notifyAVa, retRip, rsp, [BigInt(hle64Mod.NIM64_ADD), nidAVa]);
	assert.equal(hle64.handleTrap(cpu), false);
	assert.equal(walker.readU32(nidAVa + BigInt(hle64Mod.NID64_UFLAGS)), hle64Mod.NIF64_ICON | hle64Mod.NIF64_TIP);
	assert.equal(walker.readU32(nidAVa + BigInt(hle64Mod.NID64_A_SZINFO)), 0);
	assert.equal(walker.readU32(nidAVa + BigInt(hle64Mod.NID64_A_SZINFOTITLE)), 0);
	assert.equal(walker.readU32(nidAVa + BigInt(hle64Mod.NID64_A_DWINFOFLAGS)), 0);
	assert.equal(hle64.getBalloonsBlocked(), 2);

	const stats = hle64.getStats();
	assert.ok(stats.rustWasmHits >= 11, `expected >= 11 rustWasmHits on 64-bit traps, got ${stats.rustWasmHits}`);
	assert.equal(stats.rustWasmHits, hle64.getTelemetry().rustWasmHits);

	hle64.onReset();
});

test('falls back cleanly to JS state with zero crashes when vibe-hot WASM is disabled', () => {
	setVibeHotEnabled(false);
	try {
		const { ram, explorer, callTrap, installExport } = make32Harness();
		const isCompVa = 0x22000;
		installExport('dwmapi.dll', 'DwmIsCompositionEnabled', isCompVa);
		const enabledPtr = 0x54000;
		w32(ram, enabledPtr, 1);
		const r = callTrap(isCompVa, [enabledPtr]);
		assert.equal(r.returned, true);
		assert.equal(r.eax, exp.S_OK);
		assert.equal(r32(ram, enabledPtr), 0);
		assert.equal(explorer.telemetry.rustWasmHits, 0);
	} finally {
		setVibeHotEnabled(true);
	}
});
