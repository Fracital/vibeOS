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
const mod = await import('./uiShellHleLive.ts');

const {
	UiShellRustHle,
	FlatUiShellMemory32,
	FlatUiShellMemory64,
	readUtf16Le32,
	writeUtf16Le32,
	readUtf16Le64,
	writeUtf16Le64,
	HOT_THEME_ERA,
	HOT_GDI_ROP,
	HOT_GRADIENT_FILL,
	HOT_LV_VIEW,
	HOT_LVHT,
	DTBG_CLIPRECT,
	LVM_HITTEST,
	UI_S_OK,
} = mod;

function makeBlendFunction(sourceConstantAlpha, useSrcAlpha = false) {
	return (((useSrcAlpha ? 1 : 0) << 24) | ((sourceConstantAlpha & 0xff) << 16)) >>> 0;
}

function makeCpu32() {
	const regs = new Uint32Array(8);
	let eip = 0;
	return {
		regs,
		reg32: (id) => regs[id & 7] >>> 0,
		setReg32: (id, v) => {
			regs[id & 7] = v >>> 0;
		},
		ip32: () => eip >>> 0,
		setIp32: (v) => {
			eip = v >>> 0;
		},
	};
}

function call32(hle, mem, cpu, moduleName, exportName, args, sp = 0x20000, retAddr = 0x12345678) {
	cpu.regs.fill(0);
	cpu.setReg32(4, sp);
	cpu.setIp32(0x40000000);
	mem.writeU32(sp, retAddr);
	for (let i = 0; i < args.length; i++) {
		mem.writeU32(sp + 4 * (i + 1), args[i] >>> 0);
	}
	const res = hle.dispatch32(moduleName, exportName, { cpu, mem });
	return {
		...res,
		eax: cpu.reg32(0),
		eaxSigned: cpu.reg32(0) | 0,
		esp: cpu.reg32(4),
		eip: cpu.ip32(),
		expectedEsp: (sp + 4 + args.length * 4) >>> 0,
		retAddr,
	};
}

function makeCpu64() {
	const regs = new BigUint64Array(16);
	let rip = 0n;
	return {
		regs,
		getReg: (id) => regs[id & 15],
		setReg: (id, v) => {
			regs[id & 15] = v & 0xffffffffffffffffn;
		},
		getRip: () => rip,
		setRip: (v) => {
			rip = v & 0xffffffffffffffffn;
		},
	};
}

function call64(
	hle,
	mem,
	cpu,
	moduleName,
	exportName,
	args,
	rsp = 0x30000n,
	retRip = 0x00007ff711223344n,
) {
	cpu.regs.fill(0n);
	cpu.setReg(4, rsp);
	cpu.setRip(0x00007ff800001000n);
	// Write return RIP at [RSP]
	const retBuf = new Uint8Array(8);
	new DataView(retBuf.buffer).setBigUint64(0, retRip, true);
	mem.writeBytes(rsp, retBuf);

	const regOrder = [1, 2, 8, 9]; // RCX, RDX, R8, R9
	for (let i = 0; i < args.length; i++) {
		const v = typeof args[i] === 'bigint' ? args[i] : BigInt(args[i] >>> 0);
		if (i < 4) {
			cpu.setReg(regOrder[i], v);
		} else {
			const slot = rsp + 0x28n + BigInt((i - 4) * 8);
			const b = new Uint8Array(8);
			new DataView(b.buffer).setBigUint64(0, v & 0xffffffffffffffffn, true);
			mem.writeBytes(slot, b);
		}
	}

	const res = hle.dispatch64(moduleName, exportName, { cpu, mem });
	return {
		...res,
		rax: cpu.getReg(0),
		eaxSigned: Number(cpu.getReg(0) & 0xffffffffn) | 0,
		rsp: cpu.getReg(4),
		rip: cpu.getRip(),
		expectedRsp: rsp + 8n,
		retRip,
	};
}

function writeRect32(mem, addr, left, top, right, bottom) {
	mem.writeU32(addr, left >>> 0);
	mem.writeU32(addr + 4, top >>> 0);
	mem.writeU32(addr + 8, right >>> 0);
	mem.writeU32(addr + 12, bottom >>> 0);
}

function writeRect64(mem, addr, left, top, right, bottom) {
	mem.writeU32(addr, left >>> 0);
	mem.writeU32(addr + 4n, top >>> 0);
	mem.writeU32(addr + 8n, right >>> 0);
	mem.writeU32(addr + 12n, bottom >>> 0);
}

function writeTriVertex(ram, offset, x, y, r, g, b, a) {
	const dv = new DataView(ram.buffer, ram.byteOffset);
	dv.setInt32(offset, x, true);
	dv.setInt32(offset + 4, y, true);
	dv.setUint16(offset + 8, r, true);
	dv.setUint16(offset + 10, g, true);
	dv.setUint16(offset + 12, b, true);
	dv.setUint16(offset + 14, a, true);
}

test('initVibeHotFromBytes loads real public/vibedos-wasm/vibe-hot.wasm', async () => {
	const ex = await initVibeHotFromBytes(wasmBytes);
	assert.ok(ex, 'vibe-hot.wasm must instantiate');
	assert.equal(isVibeHotReady(), true);
});

test('dispatch32: all 9 UI/Shell APIs execute via live Rust WASM over 32-bit guest RAM', () => {
	const mem = new FlatUiShellMemory32(1024 * 1024);
	const cpu = makeCpu32();
	const hle = new UiShellRustHle({ defaultDpi: 96, defaultThemeEra: HOT_THEME_ERA.Win7Aero });

	// 1. user32.dll!GetSystemMetrics & GetSystemMetricsForDpi
	const sm96 = call32(hle, mem, cpu, 'user32.dll', 'GetSystemMetrics', [4]); // SM_CYCAPTION
	assert.equal(sm96.action, 'return');
	assert.equal(sm96.wasmHit, true);
	assert.equal(sm96.eaxSigned, 23);
	assert.equal(sm96.esp, sm96.expectedEsp);
	assert.equal(sm96.eip, sm96.retAddr);

	const sm192 = call32(hle, mem, cpu, 'user32.dll', 'GetSystemMetricsForDpi', [4, 192]);
	assert.equal(sm192.action, 'return');
	assert.equal(sm192.wasmHit, true);
	assert.equal(sm192.eaxSigned, 46);
	assert.equal(sm192.esp, sm192.expectedEsp);

	// 2. shlwapi.dll!StrCmpLogicalW
	const s1Addr = 0x40000;
	const s2Addr = 0x40100;
	writeUtf16Le32(mem, s1Addr, 'file2', 64);
	writeUtf16Le32(mem, s2Addr, 'file10', 64);
	const cmpRes = call32(hle, mem, cpu, 'shlwapi.dll', 'StrCmpLogicalW', [s1Addr, s2Addr]);
	assert.equal(cmpRes.action, 'return');
	assert.equal(cmpRes.wasmHit, true);
	assert.ok(cmpRes.eaxSigned < 0, `expected < 0, got ${cmpRes.eaxSigned}`);
	assert.equal(cmpRes.esp, cmpRes.expectedEsp);

	// 3. shlwapi.dll!PathMatchSpecW
	const fileAddr = 0x40200;
	const specAddr = 0x40300;
	writeUtf16Le32(mem, fileAddr, 'explorer.exe', 64);
	writeUtf16Le32(mem, specAddr, '*.exe;*.dll', 64);
	const matchRes = call32(hle, mem, cpu, 'shlwapi.dll', 'PathMatchSpecW', [fileAddr, specAddr]);
	assert.equal(matchRes.action, 'return');
	assert.equal(matchRes.wasmHit, true);
	assert.equal(matchRes.eax, 1);

	// 4. shlwapi.dll!StrFormatByteSizeW (LONGLONG 1572864 split across 2 dwords on x86)
	const fmtOutAddr = 0x40400;
	const fmtRes = call32(hle, mem, cpu, 'shlwapi.dll', 'StrFormatByteSizeW', [
		1_572_864,
		0,
		fmtOutAddr,
		64,
	]);
	assert.equal(fmtRes.action, 'return');
	assert.equal(fmtRes.wasmHit, true);
	assert.equal(fmtRes.eax, fmtOutAddr);
	assert.equal(fmtRes.esp, fmtRes.expectedEsp);
	assert.equal(readUtf16Le32(mem, fmtOutAddr, 64), '1.50 MB');

	// 5. uxtheme.dll!DrawThemeBackground & DrawThemeBackgroundEx (guest-RAM RGBA32 surface)
	const themeFbAddr = 0x50000;
	const themeW = 32;
	const themeH = 20;
	mem.ram.fill(0x40, themeFbAddr, themeFbAddr + themeW * themeH * 4);
	const hTheme = 0x1111;
	const hdcTheme = 0x2222;
	hle.registerTheme(hTheme, { era: HOT_THEME_ERA.XpLunaBlue, classList: 'BUTTON' });
	hle.registerSurface(hdcTheme, { width: themeW, height: themeH, guestAddr: themeFbAddr });
	const rcAddr = 0x40500;
	const clipAddr = 0x40520;
	writeRect32(mem, rcAddr, 2, 2, 30, 18);
	writeRect32(mem, clipAddr, 2, 2, 16, 18);
	const themeRes = call32(hle, mem, cpu, 'uxtheme.dll', 'DrawThemeBackground', [
		hTheme,
		hdcTheme,
		1, // BP_PUSHBUTTON
		1, // PBS_NORMAL
		rcAddr,
		clipAddr,
	]);
	assert.equal(themeRes.action, 'return');
	assert.equal(themeRes.wasmHit, true);
	assert.equal(themeRes.eax, UI_S_OK);
	// Pixel inside dest & clip (6, 6) changed from 0x40; pixel outside clip (24, 6) untouched 0x40
	const insideOff = themeFbAddr + (6 * themeW + 6) * 4;
	const clippedOff = themeFbAddr + (6 * themeW + 24) * 4;
	assert.notDeepEqual(Array.from(mem.ram.subarray(insideOff, insideOff + 4)), [0x40, 0x40, 0x40, 0x40]);
	assert.deepEqual(Array.from(mem.ram.subarray(clippedOff, clippedOff + 4)), [0x40, 0x40, 0x40, 0x40]);

	// Also verify DrawThemeBackgroundEx with DTBGOPTS
	const optsAddr = 0x40540;
	mem.writeU32(optsAddr, 24);
	mem.writeU32(optsAddr + 4, DTBG_CLIPRECT);
	writeRect32(mem, optsAddr + 8, 2, 2, 30, 18);
	const themeExRes = call32(hle, mem, cpu, 'uxtheme.dll', 'DrawThemeBackgroundEx', [
		hTheme,
		hdcTheme,
		1,
		2, // PBS_HOT
		rcAddr,
		optsAddr,
	]);
	assert.equal(themeExRes.action, 'return');
	assert.equal(themeExRes.wasmHit, true);
	assert.equal(themeExRes.eax, UI_S_OK);

	// 6. gdi32.dll!BitBlt (PATCOPY + SRCCOPY on guest-RAM surfaces)
	const bltDstAddr = 0x60000;
	const bltSrcAddr = 0x61000;
	mem.ram.fill(0, bltDstAddr, bltDstAddr + 8 * 8 * 4);
	mem.ram.fill(0xcc, bltSrcAddr, bltSrcAddr + 4 * 4 * 4);
	const hdcBltDst = 0x3001;
	const hdcBltSrc = 0x3002;
	hle.registerSurface(hdcBltDst, {
		width: 8,
		height: 8,
		guestAddr: bltDstAddr,
		patternRgba: 0xff112233,
	});
	hle.registerSurface(hdcBltSrc, { width: 4, height: 4, guestAddr: bltSrcAddr });

	const patRes = call32(hle, mem, cpu, 'gdi32.dll', 'BitBlt', [
		hdcBltDst,
		1,
		1,
		4,
		4,
		0,
		0,
		0,
		HOT_GDI_ROP.PATCOPY,
	]);
	assert.equal(patRes.action, 'return');
	assert.equal(patRes.wasmHit, true);
	assert.equal(patRes.eax, 1);
	const patPx = bltDstAddr + (2 * 8 + 2) * 4;
	assert.deepEqual(Array.from(mem.ram.subarray(patPx, patPx + 4)), [0x33, 0x22, 0x11, 0xff]);

	const srcRes = call32(hle, mem, cpu, 'gdi32.dll', 'BitBlt', [
		hdcBltDst,
		0,
		0,
		2,
		2,
		hdcBltSrc,
		0,
		0,
		HOT_GDI_ROP.SRCCOPY,
	]);
	assert.equal(srcRes.action, 'return');
	assert.equal(srcRes.wasmHit, true);
	assert.equal(srcRes.eax, 1);
	assert.deepEqual(Array.from(mem.ram.subarray(bltDstAddr, bltDstAddr + 4)), [0xcc, 0xcc, 0xcc, 0xcc]);

	// 7. msimg32.dll!AlphaBlend (50% constant alpha white over black)
	const abDstAddr = 0x62000;
	const abSrcAddr = 0x63000;
	mem.ram.fill(0, abDstAddr, abDstAddr + 4 * 4 * 4);
	mem.ram.fill(255, abSrcAddr, abSrcAddr + 4 * 4 * 4);
	const hdcAbDst = 0x3010;
	const hdcAbSrc = 0x3011;
	hle.registerSurface(hdcAbDst, { width: 4, height: 4, guestAddr: abDstAddr });
	hle.registerSurface(hdcAbSrc, { width: 4, height: 4, guestAddr: abSrcAddr });

	const abRes = call32(hle, mem, cpu, 'msimg32.dll', 'AlphaBlend', [
		hdcAbDst,
		0,
		0,
		4,
		4,
		hdcAbSrc,
		0,
		0,
		4,
		4,
		makeBlendFunction(128, false),
	]);
	assert.equal(abRes.action, 'return');
	assert.equal(abRes.wasmHit, true);
	assert.equal(abRes.eax, 1);
	assert.deepEqual(Array.from(mem.ram.subarray(abDstAddr, abDstAddr + 4)), [128, 128, 128, 128]);

	// 8. msimg32.dll!GradientFill (horizontal black -> white)
	const gradAddr = 0x64000;
	mem.ram.fill(0, gradAddr, gradAddr + 4 * 4 * 4);
	const hdcGrad = 0x3020;
	hle.registerSurface(hdcGrad, { width: 4, height: 4, guestAddr: gradAddr });
	const vertsAddr = 0x40600;
	const meshAddr = 0x40640;
	writeTriVertex(mem.ram, vertsAddr, 0, 0, 0x0000, 0x0000, 0x0000, 0xff00);
	writeTriVertex(mem.ram, vertsAddr + 16, 4, 4, 0xff00, 0xff00, 0xff00, 0xff00);
	mem.writeU32(meshAddr, 0);
	mem.writeU32(meshAddr + 4, 1);

	const gradRes = call32(hle, mem, cpu, 'msimg32.dll', 'GradientFill', [
		hdcGrad,
		vertsAddr,
		2,
		meshAddr,
		1,
		HOT_GRADIENT_FILL.RectH,
	]);
	assert.equal(gradRes.action, 'return');
	assert.equal(gradRes.wasmHit, true);
	assert.equal(gradRes.eax, 1);
	assert.equal(mem.ram[gradAddr], 0);
	assert.equal(mem.ram[gradAddr + 3 * 4], 255);
	assert.ok(mem.ram[gradAddr + 4] > 0 && mem.ram[gradAddr + 4] < mem.ram[gradAddr + 8]);

	// 9. comctl32.dll!ListView_HitTest (and user32.dll!SendMessageW with LVM_HITTEST)
	const hwndLv = 0x4001;
	hle.registerListView(hwndLv, {
		view: HOT_LV_VIEW.Details,
		clientWidth: 600,
		clientHeight: 422,
		itemCount: 100_000,
		rowHeight: 20,
		headerHeight: 22,
		scrollY: 85_000 * 20,
		columnWidths: [240, 100, 160],
	});
	const lvInfoAddr = 0x40700;
	mem.writeU32(lvInfoAddr, 8); // pt.x
	mem.writeU32(lvInfoAddr + 4, 22 + 5 * 20 + 4); // pt.y

	const lvRes = call32(hle, mem, cpu, 'comctl32.dll', 'ListView_HitTest', [hwndLv, lvInfoAddr]);
	assert.equal(lvRes.action, 'return');
	assert.equal(lvRes.wasmHit, true);
	assert.equal(lvRes.eaxSigned, 85_005);
	assert.equal(mem.readU32(lvInfoAddr + 8), HOT_LVHT.OnItemIcon);
	assert.equal(mem.readU32(lvInfoAddr + 12) | 0, 85_005);
	assert.equal(mem.readU32(lvInfoAddr + 16) | 0, 0);

	// Also verify SendMessageW(hwndLv, LVM_HITTEST, 0, lvInfoAddr) on column 1
	mem.writeU32(lvInfoAddr, 260);
	mem.writeU32(lvInfoAddr + 4, 22 + 5 * 20 + 4);
	const lvMsgRes = call32(hle, mem, cpu, 'user32.dll', 'SendMessageW', [
		hwndLv,
		LVM_HITTEST,
		0,
		lvInfoAddr,
	]);
	assert.equal(lvMsgRes.action, 'return');
	assert.equal(lvMsgRes.wasmHit, true);
	assert.equal(lvMsgRes.eaxSigned, 85_005);
	assert.equal(mem.readU32(lvInfoAddr + 8), HOT_LVHT.OnItemLabel);
	assert.equal(mem.readU32(lvInfoAddr + 16) | 0, 1);

	const stats = hle.getTelemetry();
	assert.ok(stats.rustWasmHits >= 9, `expected rustWasmHits >= 9, got ${stats.rustWasmHits}`);
	assert.equal(stats.dispatch32Calls, 13);
	assert.equal(stats.dispatch64Calls, 0);
	assert.equal(stats.declines, 0);
	assert.equal(stats.getSystemMetricsCalls, 1);
	assert.equal(stats.getSystemMetricsForDpiCalls, 1);
	assert.equal(stats.strCmpLogicalCalls, 1);
	assert.equal(stats.pathMatchSpecCalls, 1);
	assert.equal(stats.strFormatByteSizeCalls, 1);
	assert.equal(stats.drawThemeBackgroundCalls, 1);
	assert.equal(stats.drawThemeBackgroundExCalls, 1);
	assert.equal(stats.bitBltCalls, 2);
	assert.equal(stats.alphaBlendCalls, 1);
	assert.equal(stats.gradientFillCalls, 1);
	assert.equal(stats.listViewHitTestCalls, 2);
});

test('dispatch64: all 9 UI/Shell APIs execute via live Rust WASM over 64-bit guest RAM', () => {
	const mem = new FlatUiShellMemory64(1024 * 1024);
	const cpu = makeCpu64();
	const hle = new UiShellRustHle({ defaultDpi: 96, defaultThemeEra: HOT_THEME_ERA.Win11MicaDark });

	// 1. user32.dll!GetSystemMetrics & GetSystemMetricsForDpi
	const sm96 = call64(hle, mem, cpu, 'user32.dll', 'GetSystemMetrics', [4n]);
	assert.equal(sm96.action.kind, 'return');
	assert.equal(sm96.wasmHit, true);
	assert.equal(sm96.eaxSigned, 23);
	assert.equal(sm96.rsp, sm96.expectedRsp);
	assert.equal(sm96.rip, sm96.retRip);

	const sm144 = call64(hle, mem, cpu, 'user32.dll', 'GetSystemMetricsForDpi', [2n, 144n]); // SM_CXVSCROLL
	assert.equal(sm144.action.kind, 'return');
	assert.equal(sm144.wasmHit, true);
	assert.equal(sm144.eaxSigned, 26);

	// 2. shlwapi.dll!StrCmpLogicalW
	const s1Addr = 0x40000n;
	const s2Addr = 0x40100n;
	writeUtf16Le64(mem, s1Addr, 'file2', 64);
	writeUtf16Le64(mem, s2Addr, 'file10', 64);
	const cmpRes = call64(hle, mem, cpu, 'shlwapi.dll', 'StrCmpLogicalW', [s1Addr, s2Addr]);
	assert.equal(cmpRes.action.kind, 'return');
	assert.equal(cmpRes.wasmHit, true);
	assert.ok(cmpRes.eaxSigned < 0);

	// 3. shlwapi.dll!PathMatchSpecW
	const fileAddr = 0x40200n;
	const specAddr = 0x40300n;
	writeUtf16Le64(mem, fileAddr, 'explorer.exe', 64);
	writeUtf16Le64(mem, specAddr, '*.exe;*.dll', 64);
	const matchRes = call64(hle, mem, cpu, 'shlwapi.dll', 'PathMatchSpecW', [fileAddr, specAddr]);
	assert.equal(matchRes.action.kind, 'return');
	assert.equal(matchRes.wasmHit, true);
	assert.equal(matchRes.rax, 1n);

	// 4. shlwapi.dll!StrFormatByteSizeW (64-bit RCX = qdw, RDX = pszBuf, R8 = cchBuf)
	const fmtOutAddr = 0x40400n;
	const fmtRes = call64(hle, mem, cpu, 'shlwapi.dll', 'StrFormatByteSizeW', [
		1_572_864n,
		fmtOutAddr,
		64n,
	]);
	assert.equal(fmtRes.action.kind, 'return');
	assert.equal(fmtRes.wasmHit, true);
	assert.equal(fmtRes.rax, fmtOutAddr);
	assert.equal(readUtf16Le64(mem, fmtOutAddr, 64), '1.50 MB');

	// 5. uxtheme.dll!DrawThemeBackground
	const themeFbAddr = 0x50000n;
	const themeW = 32;
	const themeH = 20;
	mem.ram.fill(0x40, Number(themeFbAddr), Number(themeFbAddr) + themeW * themeH * 4);
	const hTheme = 0x0000000100001111n;
	const hdcTheme = 0x0000000100002222n;
	hle.registerTheme(hTheme, { era: HOT_THEME_ERA.Win7Aero, classList: 'BUTTON' });
	hle.registerSurface(hdcTheme, { width: themeW, height: themeH, guestAddr: themeFbAddr });
	const rcAddr = 0x40500n;
	writeRect64(mem, rcAddr, 2, 2, 30, 18);
	const themeRes = call64(hle, mem, cpu, 'uxtheme.dll', 'DrawThemeBackground', [
		hTheme,
		hdcTheme,
		1n,
		2n,
		rcAddr,
		0n,
	]);
	assert.equal(themeRes.action.kind, 'return');
	assert.equal(themeRes.wasmHit, true);
	assert.equal(themeRes.rax, BigInt(UI_S_OK));
	const pxOff = Number(themeFbAddr) + (6 * themeW + 6) * 4;
	assert.notDeepEqual(Array.from(mem.ram.subarray(pxOff, pxOff + 4)), [0x40, 0x40, 0x40, 0x40]);

	// 6. gdi32.dll!BitBlt
	const bltDstAddr = 0x60000n;
	const bltSrcAddr = 0x61000n;
	mem.ram.fill(0, Number(bltDstAddr), Number(bltDstAddr) + 8 * 8 * 4);
	mem.ram.fill(0xaa, Number(bltSrcAddr), Number(bltSrcAddr) + 4 * 4 * 4);
	const hdcBltDst = 0x0000000100003001n;
	const hdcBltSrc = 0x0000000100003002n;
	hle.registerSurface(hdcBltDst, { width: 8, height: 8, guestAddr: bltDstAddr });
	hle.registerSurface(hdcBltSrc, { width: 4, height: 4, guestAddr: bltSrcAddr });

	const bltRes = call64(hle, mem, cpu, 'gdi32.dll', 'BitBlt', [
		hdcBltDst,
		0n,
		0n,
		3n,
		3n,
		hdcBltSrc,
		0n,
		0n,
		BigInt(HOT_GDI_ROP.SRCCOPY),
	]);
	assert.equal(bltRes.action.kind, 'return');
	assert.equal(bltRes.wasmHit, true);
	assert.equal(bltRes.rax, 1n);
	assert.deepEqual(
		Array.from(mem.ram.subarray(Number(bltDstAddr), Number(bltDstAddr) + 4)),
		[0xaa, 0xaa, 0xaa, 0xaa],
	);

	// 7. msimg32.dll!AlphaBlend
	const abDstAddr = 0x62000n;
	const abSrcAddr = 0x63000n;
	mem.ram.fill(0, Number(abDstAddr), Number(abDstAddr) + 4 * 4 * 4);
	mem.ram.fill(255, Number(abSrcAddr), Number(abSrcAddr) + 4 * 4 * 4);
	const hdcAbDst = 0x0000000100003010n;
	const hdcAbSrc = 0x0000000100003011n;
	hle.registerSurface(hdcAbDst, { width: 4, height: 4, guestAddr: abDstAddr });
	hle.registerSurface(hdcAbSrc, { width: 4, height: 4, guestAddr: abSrcAddr });

	const abRes = call64(hle, mem, cpu, 'msimg32.dll', 'AlphaBlend', [
		hdcAbDst,
		0n,
		0n,
		4n,
		4n,
		hdcAbSrc,
		0n,
		0n,
		4n,
		4n,
		BigInt(makeBlendFunction(128, false)),
	]);
	assert.equal(abRes.action.kind, 'return');
	assert.equal(abRes.wasmHit, true);
	assert.equal(abRes.rax, 1n);
	assert.deepEqual(
		Array.from(mem.ram.subarray(Number(abDstAddr), Number(abDstAddr) + 4)),
		[128, 128, 128, 128],
	);

	// 8. msimg32.dll!GradientFill
	const gradAddr = 0x64000n;
	mem.ram.fill(0, Number(gradAddr), Number(gradAddr) + 4 * 4 * 4);
	const hdcGrad = 0x0000000100003020n;
	hle.registerSurface(hdcGrad, { width: 4, height: 4, guestAddr: gradAddr });
	const vertsAddr = 0x40600n;
	const meshAddr = 0x40640n;
	writeTriVertex(mem.ram, Number(vertsAddr), 0, 0, 0x0000, 0x0000, 0x0000, 0xff00);
	writeTriVertex(mem.ram, Number(vertsAddr) + 16, 4, 4, 0xff00, 0xff00, 0xff00, 0xff00);
	mem.writeU32(meshAddr, 0);
	mem.writeU32(meshAddr + 4n, 1);

	const gradRes = call64(hle, mem, cpu, 'msimg32.dll', 'GradientFill', [
		hdcGrad,
		vertsAddr,
		2n,
		meshAddr,
		1n,
		BigInt(HOT_GRADIENT_FILL.RectH),
	]);
	assert.equal(gradRes.action.kind, 'return');
	assert.equal(gradRes.wasmHit, true);
	assert.equal(gradRes.rax, 1n);
	assert.equal(mem.ram[Number(gradAddr)], 0);
	assert.equal(mem.ram[Number(gradAddr) + 3 * 4], 255);

	// 9. comctl32.dll!ListView_HitTest (Icon view O(1) virtual hit-test)
	const hwndLv = 0x0000000100004001n;
	hle.registerListView(hwndLv, {
		view: HOT_LV_VIEW.Icon,
		clientWidth: 600,
		clientHeight: 422,
		itemCount: 100_000,
	});
	const lvInfoAddr = 0x40700n;
	mem.writeU32(lvInfoAddr, 75 * 3 + 10);
	mem.writeU32(lvInfoAddr + 4n, 75 * 2 + 10);

	const lvRes = call64(hle, mem, cpu, 'comctl32.dll', 'ListView_HitTest', [hwndLv, lvInfoAddr]);
	assert.equal(lvRes.action.kind, 'return');
	assert.equal(lvRes.wasmHit, true);
	assert.equal(lvRes.eaxSigned, 19);
	assert.equal(mem.readU32(lvInfoAddr + 8n), HOT_LVHT.OnItemIcon);
	assert.equal(mem.readU32(lvInfoAddr + 12n), 19);

	const stats = hle.getTelemetry();
	assert.ok(stats.rustWasmHits >= 10, `expected rustWasmHits >= 10, got ${stats.rustWasmHits}`);
	assert.equal(stats.dispatch64Calls, 10);
	assert.equal(stats.declines, 0);
});

test('graceful fallback when vibe-hot.wasm is disabled', () => {
	const mem = new FlatUiShellMemory32(256 * 1024);
	const cpu = makeCpu32();
	const hle = new UiShellRustHle();

	setVibeHotEnabled(false);
	try {
		// String helpers fall back cleanly to JS with exact Win32 outputs
		writeUtf16Le32(mem, 0x10000, 'file2', 32);
		writeUtf16Le32(mem, 0x10100, 'file10', 32);
		const cmp = call32(hle, mem, cpu, 'shlwapi.dll', 'StrCmpLogicalW', [0x10000, 0x10100]);
		assert.equal(cmp.action, 'return');
		assert.equal(cmp.wasmHit, false);
		assert.ok(cmp.eaxSigned < 0);

		writeUtf16Le32(mem, 0x10200, 'explorer.exe', 32);
		writeUtf16Le32(mem, 0x10300, '*.exe;*.dll', 32);
		const match = call32(hle, mem, cpu, 'shlwapi.dll', 'PathMatchSpecW', [0x10200, 0x10300]);
		assert.equal(match.action, 'return');
		assert.equal(match.wasmHit, false);
		assert.equal(match.eax, 1);

		const fmt = call32(hle, mem, cpu, 'shlwapi.dll', 'StrFormatByteSizeW', [
			1_572_864,
			0,
			0x10400,
			32,
		]);
		assert.equal(fmt.action, 'return');
		assert.equal(fmt.wasmHit, false);
		assert.equal(readUtf16Le32(mem, 0x10400, 32), '1.50 MB');

		// WASM-backed metrics decline cleanly so guest DLL runs natively
		const sm = call32(hle, mem, cpu, 'user32.dll', 'GetSystemMetricsForDpi', [4, 96]);
		assert.equal(sm.action, 'decline');
		assert.equal(sm.wasmHit, false);

		const stats = hle.getTelemetry();
		assert.equal(stats.rustWasmHits, 0);
		assert.equal(stats.jsFallbacks, 3);
		assert.equal(stats.declines, 1);
	} finally {
		setVibeHotEnabled(true);
	}
});
