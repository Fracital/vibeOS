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
const exp = await import('./explorerHlePatches.ts');

const RAM_SIZE = 2 * 1024 * 1024;
const HOTPATCH_PROLOGUE = Uint8Array.from([0x8b, 0xff, 0x55, 0x8b, 0xec, 0x90, 0x90, 0x90]);
const SYSCALL_STUB = Uint8Array.from([0xb8, 0x12, 0x01, 0x00, 0x00, 0xba, 0x00, 0x03, 0xfe, 0x7f]);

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

function buildPe32(name, exportsMap) {
	const size = 0x5000;
	const img = new Uint8Array(size);
	img[0] = 0x4d;
	img[1] = 0x5a;
	w32(img, 0x3c, 0x80);
	w32(img, 0x80, 0x00004550);
	w16(img, 0x84, 0x14c);
	w16(img, 0x86, 2);
	w16(img, 0x94, 0xe0);
	const opt = 0x98;
	w16(img, opt, 0x10b);
	w32(img, opt + 56, size);
	w32(img, opt + 92, 16);
	const dd = opt + 96;
	const sec = opt + 0xe0;
	const sections = [
		['.text', 0x1000, 0x1000, 0x60000020],
		['.rdata', 0x2000, 0x3000, 0x40000040],
	];
	sections.forEach(([n, rva, sz, ch], i) => {
		writeAscii(img, sec + i * 40, n);
		w32(img, sec + i * 40 + 8, sz);
		w32(img, sec + i * 40 + 12, rva);
		w32(img, sec + i * 40 + 36, ch);
	});
	const names = Object.keys(exportsMap).sort();
	const ed = 0x2000;
	const funcs = ed + 0x40;
	const namePtrs = funcs + names.length * 4;
	const ords = namePtrs + names.length * 4;
	let strs = ords + names.length * 2 + 0x10;
	w32(img, dd, ed);
	w32(img, dd + 4, 0x1000);
	writeAscii(img, strs, name);
	w32(img, ed + 12, strs);
	strs += name.length + 1;
	w32(img, ed + 16, 1);
	w32(img, ed + 20, names.length);
	w32(img, ed + 24, names.length);
	w32(img, ed + 28, funcs);
	w32(img, ed + 32, namePtrs);
	w32(img, ed + 36, ords);
	names.forEach((n, i) => {
		writeAscii(img, strs, n);
		w32(img, namePtrs + i * 4, strs);
		strs += n.length + 1;
		w16(img, ords + i * 2, i);
		w32(img, funcs + i * 4, exportsMap[n].rva);
		img.set(exportsMap[n].bytes, exportsMap[n].rva);
	});
	return img;
}

function makeHarness() {
	const ram = new Uint8Array(RAM_SIZE);
	const callbacks = new Map();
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
		registerCallback: (id, fn) => {
			callbacks.set(id, fn);
		},
	};
	const traps = new hle.GuestTrapManager(host);
	const explorer = new exp.ExplorerHlePatches(traps, host);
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
			ebp: regs[hle.REG_EBP] >>> 0,
			eip: eip >>> 0,
			returned: (eip >>> 0) === RETURN_ADDR,
		};
	}

	function installExport(modName, exportName, va, bytes = HOTPATCH_PROLOGUE) {
		ram.set(bytes, va);
		const spec = explorer.specFor(modName, exportName);
		assert.ok(spec, `specFor(${modName}, ${exportName}) must exist`);
		const trap = traps.installTrap(space, BigInt(va), spec);
		assert.ok(trap, `installTrap(${modName}!${exportName}) must succeed`);
		return trap;
	}

	return { ram, host, traps, explorer, space, cpu, callTrap, installExport };
}

test('Shell_NotifyIconW short-circuits pure balloon NIM_MODIFY and strips mixed NIF_INFO', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const fnVa = 0x20000;
	installExport('shell32.dll', 'Shell_NotifyIconW', fnVa);

	// 1. Pure balloon notification: NIM_MODIFY with only NIF_INFO | NIF_REALTIME
	const nidPure = 0x50000;
	w32(ram, nidPure + exp.NID_CBSIZE, exp.NID_W_V2_SIZE);
	w32(ram, nidPure + exp.NID_UFLAGS, exp.NIF_INFO | exp.NIF_REALTIME);
	writeUtf16(ram, nidPure + exp.NID_W_SZINFO, 'Your computer might be at risk');
	writeUtf16(ram, nidPure + exp.NID_W_SZINFOTITLE, 'Windows Security Alerts');

	const r1 = callTrap(fnVa, [exp.NIM_MODIFY, nidPure]);
	assert.equal(r1.returned, true);
	assert.equal(r1.eax, 1);
	assert.equal(r1.esp, 0x40000 + 12);
	assert.equal(explorer.telemetry.balloonsBlocked, 1);

	// 2. Mixed NIM_ADD with NIF_ICON | NIF_TIP | NIF_INFO: strips NIF_INFO, zeros szInfo/szInfoTitle, declines
	const nidMixed = 0x51000;
	w32(ram, nidMixed + exp.NID_CBSIZE, exp.NID_W_V2_SIZE);
	w32(ram, nidMixed + exp.NID_UFLAGS, exp.NIF_ICON | exp.NIF_TIP | exp.NIF_INFO);
	writeUtf16(ram, nidMixed + exp.NID_W_SZINFO, 'New hardware found');
	writeUtf16(ram, nidMixed + exp.NID_W_SZINFOTITLE, 'Found New Hardware');
	w32(ram, nidMixed + exp.NID_W_DWINFOFLAGS, 1);

	const r2 = callTrap(fnVa, [exp.NIM_ADD, nidMixed]);
	assert.equal(r2.returned, false);
	assert.equal(r2.eip, fnVa + 3); // 8B FF 55 emulated
	assert.equal(r32(ram, nidMixed + exp.NID_UFLAGS), exp.NIF_ICON | exp.NIF_TIP);
	assert.equal(r32(ram, nidMixed + exp.NID_W_SZINFO), 0);
	assert.equal(r32(ram, nidMixed + exp.NID_W_SZINFOTITLE), 0);
	assert.equal(r32(ram, nidMixed + exp.NID_W_DWINFOFLAGS), 0);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);

	// 3. Normal icon update without NIF_INFO: declines untouched
	const nidNormal = 0x52000;
	w32(ram, nidNormal + exp.NID_CBSIZE, exp.NID_W_V2_SIZE);
	w32(ram, nidNormal + exp.NID_UFLAGS, exp.NIF_ICON | exp.NIF_TIP);
	const r3 = callTrap(fnVa, [exp.NIM_MODIFY, nidNormal]);
	assert.equal(r3.returned, false);
	assert.equal(r32(ram, nidNormal + exp.NID_UFLAGS), exp.NIF_ICON | exp.NIF_TIP);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);
});

test('Shell_NotifyIconA strips ANSI szInfo and short-circuits pure balloons', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const fnVa = 0x20100;
	installExport('shell32.dll', 'Shell_NotifyIconA', fnVa);

	const nidA = 0x53000;
	w32(ram, nidA + exp.NID_CBSIZE, exp.NID_A_V2_SIZE);
	w32(ram, nidA + exp.NID_UFLAGS, exp.NIF_TIP | exp.NIF_INFO);
	writeAscii(ram, nidA + exp.NID_A_SZINFO, 'Take a tour of Windows XP');
	writeAscii(ram, nidA + exp.NID_A_SZINFOTITLE, 'Tour');
	w32(ram, nidA + exp.NID_A_DWINFOFLAGS, 2);

	const r1 = callTrap(fnVa, [exp.NIM_MODIFY, nidA]);
	assert.equal(r1.returned, false);
	assert.equal(r32(ram, nidA + exp.NID_UFLAGS), exp.NIF_TIP);
	assert.equal(ram[nidA + exp.NID_A_SZINFO], 0);
	assert.equal(ram[nidA + exp.NID_A_SZINFOTITLE], 0);
	assert.equal(r32(ram, nidA + exp.NID_A_DWINFOFLAGS), 0);
	assert.equal(explorer.telemetry.balloonsBlocked, 1);

	w32(ram, nidA + exp.NID_UFLAGS, exp.NIF_INFO);
	const r2 = callTrap(fnVa, [exp.NIM_MODIFY, nidA]);
	assert.equal(r2.returned, true);
	assert.equal(r2.eax, 1);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);
});

test('SendMessageTimeoutW and SendMessageW strip NIF_INFO in WM_COPYDATA SHELLTRAYDATA', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const smtVa = 0x20200;
	const smVa = 0x20300;
	installExport('user32.dll', 'SendMessageTimeoutW', smtVa);
	installExport('user32.dll', 'SendMessageW', smVa);

	// Mixed SHELLTRAYDATA with signature 0x34753423
	const cds = 0x54000;
	const trayData = 0x55000;
	const resultPtr = 0x56000;
	const totalSize = 8 + exp.NID_W_V2_SIZE;
	w32(ram, cds + 0, exp.SHELLTRAYDATA_DWDATA);
	w32(ram, cds + 4, totalSize);
	w32(ram, cds + 8, trayData);

	w32(ram, trayData + 0, exp.SHELLTRAYDATA_SIGNATURE);
	w32(ram, trayData + 4, exp.NIM_ADD);
	const nid = trayData + 8;
	w32(ram, nid + exp.NID_CBSIZE, exp.NID_W_V2_SIZE);
	w32(ram, nid + exp.NID_UFLAGS, exp.NIF_ICON | exp.NIF_INFO);
	writeUtf16(ram, nid + exp.NID_W_SZINFO, 'Automatic Updates are turned off');
	writeUtf16(ram, nid + exp.NID_W_SZINFOTITLE, 'Security Center');

	const r1 = callTrap(smtVa, [0x1234, exp.WM_COPYDATA, 0, cds, 0, 5000, resultPtr]);
	assert.equal(r1.returned, false);
	assert.equal(r32(ram, nid + exp.NID_UFLAGS), exp.NIF_ICON);
	assert.equal(r32(ram, nid + exp.NID_W_SZINFO), 0);
	assert.equal(r32(ram, nid + exp.NID_W_SZINFOTITLE), 0);
	assert.equal(explorer.telemetry.balloonsBlocked, 1);

	// Pure balloon NIM_MODIFY via SendMessageTimeoutW: short-circuits and sets *lpdwResult = 1
	w32(ram, trayData + 4, exp.NIM_MODIFY);
	w32(ram, nid + exp.NID_UFLAGS, exp.NIF_INFO);
	w32(ram, resultPtr, 0);
	const r2 = callTrap(smtVa, [0x1234, exp.WM_COPYDATA, 0, cds, 0, 5000, resultPtr]);
	assert.equal(r2.returned, true);
	assert.equal(r2.eax, 1);
	assert.equal(r32(ram, resultPtr), 1);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);

	// Pure balloon NIM_MODIFY via SendMessageW: short-circuits and returns 1
	const r3 = callTrap(smVa, [0x1234, exp.WM_COPYDATA, 0, cds]);
	assert.equal(r3.returned, true);
	assert.equal(r3.eax, 1);
	assert.equal(explorer.telemetry.balloonsBlocked, 3);

	// Non-tray WM_COPYDATA (dwData = 2) declines untouched
	w32(ram, cds + 0, 2);
	const r4 = callTrap(smVa, [0x1234, exp.WM_COPYDATA, 0, cds]);
	assert.equal(r4.returned, false);
	assert.equal(explorer.telemetry.balloonsBlocked, 3);
});

test('TTS_BALLOON CreateWindowExW/A and TTM_TRACKACTIVATE are suppressed', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const cwW = 0x20400;
	const cwA = 0x20500;
	const smW = 0x20600;
	installExport('user32.dll', 'CreateWindowExW', cwW);
	installExport('user32.dll', 'CreateWindowExA', cwA);
	installExport('user32.dll', 'SendMessageW', smW);

	const clsW = 0x57000;
	writeUtf16(ram, clsW, 'Tooltips_Class32');
	const r1 = callTrap(cwW, [0, clsW, 0, 0x80000000 | exp.TTS_BALLOON, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(r1.returned, true);
	assert.equal(r1.eax, 0);
	assert.equal(r1.esp, 0x40000 + 52);
	assert.equal(explorer.telemetry.balloonsBlocked, 1);

	// Same class without TTS_BALLOON declines (normal hover tooltips keep working)
	const r2 = callTrap(cwW, [0, clsW, 0, 0x80000000, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(r2.returned, false);
	assert.equal(explorer.telemetry.balloonsBlocked, 1);

	// ANSI tooltips_class32 with TTS_BALLOON is suppressed
	const clsA = 0x57100;
	writeAscii(ram, clsA, 'tooltips_class32');
	const r3 = callTrap(cwA, [0, clsA, 0, exp.TTS_BALLOON, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(r3.returned, true);
	assert.equal(r3.eax, 0);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);

	// Non-tooltip window with 0x40 style bit declines
	const btnW = 0x57200;
	writeUtf16(ram, btnW, 'Button');
	const r4 = callTrap(cwW, [0, btnW, 0, 0x40, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(r4.returned, false);
	assert.equal(explorer.telemetry.balloonsBlocked, 2);

	// TTM_TRACKACTIVATE with bActivate = 1 is suppressed; bActivate = 0 declines so dismissal still works
	const r5 = callTrap(smW, [0x9999, exp.TTM_TRACKACTIVATE, 1, 0x58000]);
	assert.equal(r5.returned, true);
	assert.equal(r5.eax, 0);
	assert.equal(explorer.telemetry.balloonsBlocked, 3);

	const r6 = callTrap(smW, [0x9999, exp.TTM_TRACKACTIVATE, 0, 0x58000]);
	assert.equal(r6.returned, false);
	assert.equal(explorer.telemetry.balloonsBlocked, 3);
});

test('AnimateWindow skips fade/slide loop and returns TRUE immediately', () => {
	const { explorer, callTrap, installExport } = makeHarness();
	const fnVa = 0x20700;
	installExport('user32.dll', 'AnimateWindow', fnVa);

	const r1 = callTrap(fnVa, [0x1122, 200, 0x80000]);
	assert.equal(r1.returned, true);
	assert.equal(r1.eax, 1);
	assert.equal(r1.esp, 0x40000 + 16);
	assert.equal(explorer.telemetry.animateWindowSkipped, 1);

	const r2 = callTrap(fnVa, [0, 200, 0x80000]);
	assert.equal(r2.returned, true);
	assert.equal(r2.eax, 0);
	assert.equal(explorer.telemetry.animateWindowSkipped, 1);
});

test('SystemParametersInfoW/A forces all fast-UI animation queries to FALSE', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const fnVa = 0x20800;
	installExport('user32.dll', 'SystemParametersInfoW', fnVa);

	const outPtr = 0x59000;
	for (const action of exp.SPI_FAST_UI_FALSE_ACTIONS) {
		w32(ram, outPtr, 1);
		const r = callTrap(fnVa, [action, 0, outPtr, 0]);
		assert.equal(r.returned, true, `SPI 0x${action.toString(16)} should short-circuit`);
		assert.equal(r.eax, 1);
		assert.equal(r32(ram, outPtr), 0, `SPI 0x${action.toString(16)} should write FALSE`);
	}
	assert.equal(explorer.telemetry.spiAnimationsDisabled, exp.SPI_FAST_UI_FALSE_ACTIONS.size);

	// Unrelated SPI_GETWORKAREA (0x0030) declines untouched
	w32(ram, outPtr, 0xdeadbeef);
	const rOther = callTrap(fnVa, [0x0030, 0, outPtr, 0]);
	assert.equal(rOther.returned, false);
	assert.equal(r32(ram, outPtr), 0xdeadbeef);
	assert.equal(explorer.telemetry.spiAnimationsDisabled, exp.SPI_FAST_UI_FALSE_ACTIONS.size);
});

test('SetLayeredWindowAttributes snaps intermediate LWA_ALPHA fade values to 255 on syscall stubs', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const fnVa = 0x20900;
	// XP user32!SetLayeredWindowAttributes starts with "mov eax, <syscall_id>"
	installExport('user32.dll', 'SetLayeredWindowAttributes', fnVa, SYSCALL_STUB);

	// Intermediate alpha (128) with LWA_ALPHA snaps stack arg 2 to 255 and emulates mov eax, 0x112
	const sp = 0x40000;
	const r1 = callTrap(fnVa, [0x3344, 0, 128, exp.LWA_ALPHA], sp);
	assert.equal(r1.returned, false);
	assert.equal(r1.eip, fnVa + 5);
	assert.equal(r1.eax, 0x112);
	assert.equal(r32(ram, sp + 12), 255);
	assert.equal(explorer.telemetry.layeredFadeSnapped, 1);

	// Already opaque (255) or transparent (0) or LWA_COLORKEY only: not snapped
	callTrap(fnVa, [0x3344, 0, 255, exp.LWA_ALPHA], sp);
	callTrap(fnVa, [0x3344, 0, 0, exp.LWA_ALPHA], sp);
	callTrap(fnVa, [0x3344, 0xff00ff, 128, exp.LWA_COLORKEY], sp);
	assert.equal(explorer.telemetry.layeredFadeSnapped, 1);
});

test('msimg32 GradientFill, AlphaBlend and TransparentBlt track telemetry and support host hooks', () => {
	const { traps, host, ram, space, callTrap } = makeHarness();
	let hostAlphaHits = 0;
	const explorer = new exp.ExplorerHlePatches(traps, host, {
		onAlphaBlend: () => {
			hostAlphaHits++;
			return true;
		},
	});
	const gfVa = 0x20a00;
	const abVa = 0x20b00;
	const tbVa = 0x20c00;
	for (const [name, va] of [
		['GradientFill', gfVa],
		['AlphaBlend', abVa],
		['TransparentBlt', tbVa],
	]) {
		ram.set(HOTPATCH_PROLOGUE, va);
		traps.installTrap(space, BigInt(va), explorer.specFor('msimg32.dll', name));
	}

	// Zero-mesh GradientFill fast-returns 1; non-zero declines
	assert.equal(callTrap(gfVa, [1, 0x60000, 2, 0x60100, 0, 0]).returned, true);
	assert.equal(callTrap(gfVa, [1, 0x60000, 2, 0x60100, 1, 0]).returned, false);
	assert.equal(explorer.telemetry.msimgGradientFillCalls, 2);

	// AlphaBlend with host accelerator returns 1 immediately
	const blendOpaque = (255 << 16) >>> 0;
	const rAb = callTrap(abVa, [1, 0, 0, 32, 32, 2, 0, 0, 32, 32, blendOpaque]);
	assert.equal(rAb.returned, true);
	assert.equal(rAb.eax, 1);
	assert.equal(hostAlphaHits, 1);
	assert.equal(explorer.telemetry.msimgAlphaBlendCalls, 1);

	// Zero-width TransparentBlt fast-returns 1; non-zero declines
	assert.equal(callTrap(tbVa, [1, 0, 0, 0, 32, 2, 0, 0, 32, 32, 0]).returned, true);
	assert.equal(callTrap(tbVa, [1, 0, 0, 32, 32, 2, 0, 0, 32, 32, 0]).returned, false);
	assert.equal(explorer.telemetry.msimgTransparentBltCalls, 2);
});

test('dwmapi.dll 32-bit HLE handlers provide 1:1 Win32 semantics and telemetry', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const isCompVa = 0x21000;
	const extendVa = 0x21100;
	const blurVa = 0x21200;
	const setAttrVa = 0x21300;
	const getAttrVa = 0x21400;
	const defProcVa = 0x21500;
	const colorVa = 0x21600;
	const flushVa = 0x21700;

	installExport('dwmapi.dll', 'DwmIsCompositionEnabled', isCompVa);
	installExport('dwmapi.dll', 'DwmExtendFrameIntoClientArea', extendVa);
	installExport('dwmapi.dll', 'DwmEnableBlurBehindWindow', blurVa);
	installExport('dwmapi.dll', 'DwmSetWindowAttribute', setAttrVa);
	installExport('dwmapi.dll', 'DwmGetWindowAttribute', getAttrVa);
	installExport('dwmapi.dll', 'DwmDefWindowProc', defProcVa);
	installExport('dwmapi.dll', 'DwmGetColorizationColor', colorVa);
	installExport('dwmapi.dll', 'DwmFlush', flushVa);

	// 1. DwmIsCompositionEnabled writes FALSE (0) and returns S_OK; NULL returns E_INVALIDARG
	const enabledPtr = 0x5a000;
	w32(ram, enabledPtr, 1);
	const rComp = callTrap(isCompVa, [enabledPtr]);
	assert.equal(rComp.returned, true);
	assert.equal(rComp.eax, exp.S_OK);
	assert.equal(rComp.esp, 0x40000 + 8);
	assert.equal(r32(ram, enabledPtr), 0);
	assert.equal(callTrap(isCompVa, [0]).eax, exp.E_INVALIDARG);

	// 2. DwmExtendFrameIntoClientArea & DwmEnableBlurBehindWindow
	const marginsPtr = 0x5a020;
	assert.equal(callTrap(extendVa, [0x1010, marginsPtr]).eax, exp.S_OK);
	assert.equal(callTrap(extendVa, [0, marginsPtr]).eax, exp.E_INVALIDARG);
	assert.equal(callTrap(blurVa, [0x1010, marginsPtr]).eax, exp.S_OK);
	assert.equal(callTrap(blurVa, [0x1010, 0]).eax, exp.E_INVALIDARG);

	// 3. DwmSetWindowAttribute -> DwmGetWindowAttribute round-trip
	const inAttrPtr = 0x5a040;
	const outAttrPtr = 0x5a060;
	w32(ram, inAttrPtr, 1);
	assert.equal(callTrap(setAttrVa, [0x2020, exp.DWMWA_USE_IMMERSIVE_DARK_MODE, inAttrPtr, 4]).eax, exp.S_OK);
	w32(ram, outAttrPtr, 0);
	const rGet = callTrap(getAttrVa, [0x2020, exp.DWMWA_USE_IMMERSIVE_DARK_MODE, outAttrPtr, 4]);
	assert.equal(rGet.returned, true);
	assert.equal(rGet.eax, exp.S_OK);
	assert.equal(rGet.esp, 0x40000 + 20);
	assert.equal(r32(ram, outAttrPtr), 1);

	// Uncached DWMWA_NCRENDERING_ENABLED returns FALSE (0)
	w32(ram, outAttrPtr, 0xdeadbeef);
	assert.equal(callTrap(getAttrVa, [0x2020, exp.DWMWA_NCRENDERING_ENABLED, outAttrPtr, 4]).eax, exp.S_OK);
	assert.equal(r32(ram, outAttrPtr), 0);

	// 4. DwmDefWindowProc returns FALSE (0) and pops 5 args
	const lresPtr = 0x5a080;
	const rDef = callTrap(defProcVa, [0x2020, 0x0084, 0, 0, lresPtr]);
	assert.equal(rDef.returned, true);
	assert.equal(rDef.eax, 0);
	assert.equal(rDef.esp, 0x40000 + 24);

	// 5. DwmGetColorizationColor writes accent color and opaque flag
	const crPtr = 0x5a0a0;
	const opqPtr = 0x5a0a4;
	const rCol = callTrap(colorVa, [crPtr, opqPtr]);
	assert.equal(rCol.returned, true);
	assert.equal(rCol.eax, exp.S_OK);
	assert.equal(r32(ram, crPtr), exp.DWM_DEFAULT_COLORIZATION_COLOR);
	assert.equal(r32(ram, opqPtr), 1);
	assert.equal(callTrap(colorVa, [crPtr, 0]).eax, exp.E_INVALIDARG);

	// 6. DwmFlush (0 args) returns S_OK immediately
	const rFlush = callTrap(flushVa, []);
	assert.equal(rFlush.returned, true);
	assert.equal(rFlush.eax, exp.S_OK);
	assert.equal(rFlush.esp, 0x40000 + 4);

	assert.equal(explorer.telemetry.dwmCompositionQueries, 1);
	assert.equal(explorer.telemetry.dwmFrameExtends, 1);
	assert.equal(explorer.telemetry.dwmBlurBehindCalls, 1);
	assert.equal(explorer.telemetry.dwmWindowAttrSets, 1);
	assert.equal(explorer.telemetry.dwmWindowAttrGets, 2);
	assert.equal(explorer.telemetry.dwmDefWindowProcCalls, 1);
	assert.equal(explorer.telemetry.dwmColorizationQueries, 1);
	assert.equal(explorer.telemetry.dwmFlushes, 1);
});

test('SHAppBarMessage and user32 shell registration handlers maintain 1:1 taskbar state', () => {
	const { ram, explorer, callTrap, installExport } = makeHarness();
	const appBarVa = 0x22000;
	const hookVa = 0x22100;
	const taskmanVa = 0x22200;
	const progmanVa = 0x22300;

	installExport('shell32.dll', 'SHAppBarMessage', appBarVa);
	installExport('user32.dll', 'RegisterShellHookWindow', hookVa);
	installExport('user32.dll', 'SetTaskmanWindow', taskmanVa);
	installExport('user32.dll', 'SetProgmanWindow', progmanVa);

	const abd = 0x5b000;
	w32(ram, abd + exp.ABD32_CBSIZE, exp.ABD32_SIZE);
	w32(ram, abd + exp.ABD32_HWND, 0x7777);

	// Default taskbar state is ABS_ALWAYSONTOP
	const rState1 = callTrap(appBarVa, [exp.ABM_GETSTATE, abd]);
	assert.equal(rState1.returned, true);
	assert.equal(rState1.eax, exp.ABS_ALWAYSONTOP);

	// ABM_SETSTATE updates state
	w32(ram, abd + exp.ABD32_LPARAM, exp.ABS_AUTOHIDE | exp.ABS_ALWAYSONTOP);
	assert.equal(callTrap(appBarVa, [exp.ABM_SETSTATE, abd]).eax, 1);
	assert.equal(callTrap(appBarVa, [exp.ABM_GETSTATE, abd]).eax, exp.ABS_AUTOHIDE | exp.ABS_ALWAYSONTOP);

	// ABM_SETPOS updates edge and rect, ABM_GETTASKBARPOS reads them back
	w32(ram, abd + exp.ABD32_UEDGE, exp.ABE_TOP);
	w32(ram, abd + exp.ABD32_RC + 0, 0);
	w32(ram, abd + exp.ABD32_RC + 4, 0);
	w32(ram, abd + exp.ABD32_RC + 8, 1280);
	w32(ram, abd + exp.ABD32_RC + 12, 40);
	assert.equal(callTrap(appBarVa, [exp.ABM_SETPOS, abd]).eax, 1);

	const abdOut = 0x5b100;
	w32(ram, abdOut + exp.ABD32_CBSIZE, exp.ABD32_SIZE);
	assert.equal(callTrap(appBarVa, [exp.ABM_GETTASKBARPOS, abdOut]).eax, 1);
	assert.equal(r32(ram, abdOut + exp.ABD32_UEDGE), exp.ABE_TOP);
	assert.equal(r32(ram, abdOut + exp.ABD32_RC + 8), 1280);
	assert.equal(r32(ram, abdOut + exp.ABD32_RC + 12), 40);

	// ABM_GETAUTOHIDEBAR returns 0 (NULL) and ABM_NEW returns 1 (TRUE)
	assert.equal(callTrap(appBarVa, [exp.ABM_GETAUTOHIDEBAR, abd]).eax, 0);
	assert.equal(callTrap(appBarVa, [exp.ABM_NEW, abd]).eax, 1);
	assert.equal(callTrap(appBarVa, [exp.ABM_GETSTATE, 0]).eax, 0);
	assert.equal(explorer.telemetry.shAppBarCalls, 8);

	// RegisterShellHookWindow, SetTaskmanWindow, SetProgmanWindow
	assert.equal(callTrap(hookVa, [0x4001]).eax, 1);
	assert.equal(callTrap(hookVa, [0]).eax, 0);
	assert.equal(explorer.shellHookWindows.has(0x4001), true);
	assert.equal(explorer.telemetry.shellHookRegistrations, 1);

	assert.equal(callTrap(taskmanVa, [0x4002]).eax, 1);
	assert.equal(explorer.taskmanWindow, 0x4002);
	assert.equal(explorer.telemetry.taskmanWindowSets, 1);

	assert.equal(callTrap(progmanVa, [0x4003]).eax, 1);
	assert.equal(explorer.progmanWindow, 0x4003);
	assert.equal(explorer.telemetry.progmanWindowSets, 1);
});

test('installForModules discovers and arms shell32, user32, dwmapi and msimg32 PE exports', () => {
	const { ram, explorer, space } = makeHarness();

	const shellImg = buildPe32('shell32.dll', {
		Shell_NotifyIconW: { rva: 0x1000, bytes: HOTPATCH_PROLOGUE },
		Shell_NotifyIconA: { rva: 0x1040, bytes: HOTPATCH_PROLOGUE },
		SHAppBarMessage: { rva: 0x1080, bytes: HOTPATCH_PROLOGUE },
	});
	const userImg = buildPe32('user32.dll', {
		SendMessageTimeoutW: { rva: 0x1000, bytes: HOTPATCH_PROLOGUE },
		SendMessageW: { rva: 0x1040, bytes: HOTPATCH_PROLOGUE },
		CreateWindowExW: { rva: 0x1080, bytes: HOTPATCH_PROLOGUE },
		AnimateWindow: { rva: 0x10c0, bytes: HOTPATCH_PROLOGUE },
		SystemParametersInfoW: { rva: 0x1100, bytes: HOTPATCH_PROLOGUE },
		SetLayeredWindowAttributes: { rva: 0x1140, bytes: SYSCALL_STUB },
		RegisterShellHookWindow: { rva: 0x1180, bytes: HOTPATCH_PROLOGUE },
		SetTaskmanWindow: { rva: 0x11c0, bytes: HOTPATCH_PROLOGUE },
		SetProgmanWindow: { rva: 0x1200, bytes: HOTPATCH_PROLOGUE },
	});
	const dwmImg = buildPe32('dwmapi.dll', {
		DwmIsCompositionEnabled: { rva: 0x1000, bytes: HOTPATCH_PROLOGUE },
		DwmExtendFrameIntoClientArea: { rva: 0x1040, bytes: HOTPATCH_PROLOGUE },
		DwmEnableBlurBehindWindow: { rva: 0x1080, bytes: HOTPATCH_PROLOGUE },
		DwmGetWindowAttribute: { rva: 0x10c0, bytes: HOTPATCH_PROLOGUE },
		DwmSetWindowAttribute: { rva: 0x1100, bytes: HOTPATCH_PROLOGUE },
		DwmDefWindowProc: { rva: 0x1140, bytes: HOTPATCH_PROLOGUE },
		DwmGetColorizationColor: { rva: 0x1180, bytes: HOTPATCH_PROLOGUE },
		DwmFlush: { rva: 0x11c0, bytes: HOTPATCH_PROLOGUE },
	});
	const msimgImg = buildPe32('msimg32.dll', {
		GradientFill: { rva: 0x1000, bytes: HOTPATCH_PROLOGUE },
		AlphaBlend: { rva: 0x1040, bytes: HOTPATCH_PROLOGUE },
		TransparentBlt: { rva: 0x1080, bytes: HOTPATCH_PROLOGUE },
	});

	const shellBase = 0x70000n;
	const userBase = 0x80000n;
	const dwmBase = 0x90000n;
	const msimgBase = 0xa0000n;
	ram.set(shellImg, Number(shellBase));
	ram.set(userImg, Number(userBase));
	ram.set(dwmImg, Number(dwmBase));
	ram.set(msimgImg, Number(msimgBase));

	const mods = [
		pe.loadModuleAt(space, shellBase, 'shell32.dll'),
		pe.loadModuleAt(space, userBase, 'user32.dll'),
		pe.loadModuleAt(space, dwmBase, 'dwmapi.dll'),
		pe.loadModuleAt(space, msimgBase, 'msimg32.dll'),
	];
	assert.ok(mods.every((m) => m !== null));

	const res = explorer.installForModules(space, mods);
	assert.equal(res.pending.length, 0);
	assert.equal(res.installed.length, 23);
	assert.match(explorer.summary(), /explorer traps=23/);

	explorer.dropTraps();
	assert.match(explorer.summary(), /explorer traps=0/);
});
