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

const {
	GdiEngine,
	createSurface,
	rgbToColorRef,
	TA_LEFT,
	TA_RIGHT,
	TA_CENTER,
	TA_TOP,
	TA_BOTTOM,
	TA_BASELINE,
	TA_UPDATECP,
	DT_RIGHT,
	DT_BOTTOM,
	DT_SINGLELINE,
	TRANSPARENT,
	DEFAULT_GUI_FONT,
} = await import('./gdi.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

function findLitPixelBounds(surface, bgR, bgG, bgB) {
	let minX = surface.width;
	let minY = surface.height;
	let maxX = -1;
	let maxY = -1;
	let count = 0;
	for (let y = 0; y < surface.height; y++) {
		for (let x = 0; x < surface.width; x++) {
			const off = (y * surface.width + x) * 4;
			if (
				surface.rgba[off] !== bgR ||
				surface.rgba[off + 1] !== bgG ||
				surface.rgba[off + 2] !== bgB
			) {
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
				count++;
			}
		}
	}
	return { minX, minY, maxX, maxY, count };
}

function createHarness(callbacks = {}) {
	const kernel = new NtKernel();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const hle = new Win32HleSubsystem(kernel, mem, imports, { callbacks });

	async function callApi(dll, fn, args = []) {
		const entry = imports.register(dll, fn);
		cpu.esp = (STACK_TOP - 0x400) >>> 0;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		cpu.push32(0x0040_9999);
		await hle.dispatch(cpu, entry.thunkAddr);
		return cpu.eax >>> 0;
	}

	function allocWStr(str) {
		const ptr = mem.heapAlloc((str.length + 1) * 2, true);
		mem.writeWString(ptr, str);
		return ptr;
	}

	return { kernel, mem, cpu, hle, callApi, allocWStr };
}

test('GDI TA_BOTTOM, TA_BASELINE, and DT_BOTTOM keep all lit pixels strictly inside clip rect', () => {
	const gdi = new GdiEngine();
	const clipBottom = 40;
	const clipRight = 100;
	const clipRect = { left: 4, top: 4, right: clipRight, bottom: clipBottom };

	// 1. ExtTextOut with TA_RIGHT | TA_BOTTOM at (clipRight, clipBottom)
	{
		const surface = createSurface(120, 60, rgbToColorRef(0, 0, 0));
		const hdc = gdi.createWindowDc(1, surface);
		const dc = gdi.getDc(hdc);
		dc.bkMode = TRANSPARENT;
		dc.textColor = rgbToColorRef(255, 255, 0);
		dc.textAlign = TA_RIGHT | TA_BOTTOM;
		gdi.selectObject(hdc, (0x8000_0000 | DEFAULT_GUI_FONT) >>> 0);

		const ETO_CLIPPED = 0x0004;
		assert.equal(gdi.extTextOut(hdc, clipRight, clipBottom, ETO_CLIPPED, clipRect, '0%'), true);
		const bounds = findLitPixelBounds(surface, 0, 0, 0);
		assert.ok(bounds.count > 0, 'TA_BOTTOM text should render visible pixels');
		assert.ok(bounds.minY >= clipRect.top, `minY ${bounds.minY} must be >= ${clipRect.top}`);
		assert.ok(bounds.maxY < clipRect.bottom, `maxY ${bounds.maxY} must be < ${clipRect.bottom}`);
		assert.ok(bounds.minX >= clipRect.left, `minX ${bounds.minX} must be >= ${clipRect.left}`);
		assert.ok(bounds.maxX < clipRect.right, `maxX ${bounds.maxX} must be < ${clipRect.right}`);
	}

	// 2. TextOut with TA_RIGHT | TA_BASELINE at (clipRight, clipBottom)
	{
		const surface = createSurface(120, 60, rgbToColorRef(0, 0, 0));
		const hdc = gdi.createWindowDc(2, surface);
		const dc = gdi.getDc(hdc);
		dc.bkMode = TRANSPARENT;
		dc.textColor = rgbToColorRef(255, 255, 0);
		dc.textAlign = TA_RIGHT | TA_BASELINE;
		gdi.selectObject(hdc, (0x8000_0000 | DEFAULT_GUI_FONT) >>> 0);

		assert.equal(gdi.textOut(hdc, clipRight, clipBottom, '0%'), true);
		const bounds = findLitPixelBounds(surface, 0, 0, 0);
		assert.ok(bounds.count > 0, 'TA_BASELINE text should render visible pixels');
		assert.ok(bounds.maxY < clipBottom, `TA_BASELINE maxY ${bounds.maxY} must be < ${clipBottom}`);
		assert.ok(bounds.maxX < clipRight, `TA_BASELINE maxX ${bounds.maxX} must be < ${clipRight}`);
	}

	// 3. DrawText with DT_RIGHT | DT_BOTTOM | DT_SINGLELINE and without DT_SINGLELINE
	for (const flags of [DT_RIGHT | DT_BOTTOM | DT_SINGLELINE, DT_RIGHT | DT_BOTTOM]) {
		const surface = createSurface(120, 60, rgbToColorRef(0, 0, 0));
		const hdc = gdi.createWindowDc(3, surface);
		const dc = gdi.getDc(hdc);
		dc.bkMode = TRANSPARENT;
		dc.textColor = rgbToColorRef(255, 255, 0);
		gdi.selectObject(hdc, (0x8000_0000 | DEFAULT_GUI_FONT) >>> 0);

		const h = gdi.drawText(hdc, '0%', { ...clipRect }, flags);
		assert.ok(h > 0);
		const bounds = findLitPixelBounds(surface, 0, 0, 0);
		assert.ok(bounds.count > 0, `DT_BOTTOM (flags=0x${flags.toString(16)}) should render visible pixels`);
		assert.ok(bounds.minY >= clipRect.top, `DT_BOTTOM minY ${bounds.minY} must be >= ${clipRect.top}`);
		assert.ok(bounds.maxY < clipRect.bottom, `DT_BOTTOM maxY ${bounds.maxY} must be < ${clipRect.bottom}`);
		assert.ok(bounds.minY > clipRect.top + 10, `DT_BOTTOM should align near bottom, got minY=${bounds.minY}`);
	}
});

test('GDI TA_UPDATECP uses and advances current position for TextOut and ExtTextOut', () => {
	const gdi = new GdiEngine();
	const surface = createSurface(160, 40, rgbToColorRef(0, 0, 0));
	const hdc = gdi.createWindowDc(10, surface);
	const dc = gdi.getDc(hdc);
	dc.textColor = rgbToColorRef(255, 255, 255);
	dc.textAlign = TA_UPDATECP | TA_LEFT | TA_TOP;

	gdi.moveToEx(hdc, 10, 8);
	const extA = gdi.getTextExtent(hdc, 'CPU');
	assert.equal(gdi.textOut(hdc, 999, 999, 'CPU'), true);
	assert.equal(dc.curX, 10 + extA.cx);

	const extB = gdi.getTextExtent(hdc, ' 13%');
	assert.equal(gdi.extTextOut(hdc, 999, 999, 0, null, ' 13%'), true);
	assert.equal(dc.curX, 10 + extA.cx + extB.cx);
});

test('GDI GetTextExtentPoint32 matches or exceeds rendered pixel width for 8pt Tahoma', () => {
	const gdi = new GdiEngine();
	const surface = createSurface(320, 40, rgbToColorRef(0, 0, 0));
	const hdc = gdi.createWindowDc(11, surface);
	const font = gdi.createFont(-11, 0, 400, false, false, 'Tahoma');
	gdi.selectObject(hdc, font);

	const tm = gdi.getTextMetrics(hdc);
	assert.ok(tm.tmHeight >= tm.tmAscent + tm.tmDescent, 'tmHeight must cover tmAscent + tmDescent');
	assert.ok(tm.tmAveCharWidth >= 4, 'tmAveCharWidth must be positive');

	for (const sample of ['0%', 'Commit Charge: 71280', 'Network Utilization']) {
		const testSurf = createSurface(320, 40, rgbToColorRef(0, 0, 0));
		const testDc = gdi.createWindowDc(12, testSurf);
		gdi.selectObject(testDc, font);
		const dcObj = gdi.getDc(testDc);
		dcObj.bkMode = TRANSPARENT;
		dcObj.textColor = rgbToColorRef(255, 255, 255);
		dcObj.textAlign = TA_LEFT | TA_TOP;

		const ext = gdi.getTextExtent(testDc, sample);
		assert.equal(gdi.textOut(testDc, 10, 8, sample), true);
		const bounds = findLitPixelBounds(testSurf, 0, 0, 0);
		assert.ok(bounds.count > 0);
		const renderedW = bounds.maxX - 10 + 1;
		assert.ok(
			ext.cx >= renderedW,
			`GetTextExtent("${sample}").cx=${ext.cx} must cover rendered width ${renderedW}`,
		);
		const renderedH = bounds.maxY - 8 + 1;
		assert.ok(
			ext.cy >= renderedH,
			`GetTextExtent("${sample}").cy=${ext.cy} must cover rendered height ${renderedH}`,
		);
	}
});

test('StatusBar SB_SETPARTS, SB_GETPARTS, and SB_GETRECT preserve part right-edge widths', async () => {
	const { mem, hle, callApi, allocWStr } = createHarness();
	const parentClsPtr = allocWStr('STATIC');
	const parentHwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, parentClsPtr, 0, 0x10cf_0000 /* WS_OVERLAPPEDWINDOW | WS_VISIBLE */, 0, 0, 420, 300, 0, 0, 0, 0,
	]);
	assert.ok(parentHwnd > 0);
	const clsPtr = allocWStr('msctls_statusbar32');
	const hwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, clsPtr, 0, 0x5000_0000 /* WS_CHILD | WS_VISIBLE */, 0, 278, 420, 22, parentHwnd, 0, 0, 0,
	]);
	assert.ok(hwnd > 0);

	// Set 3 parts matching taskmgr.exe: [110, 230, -1]
	const inWidthsPtr = mem.heapAlloc(3 * 4, true);
	mem.writeU32(inWidthsPtr + 0, 110);
	mem.writeU32(inWidthsPtr + 4, 230);
	mem.writeU32(inWidthsPtr + 8, 0xffff_ffff); // -1 extends to right border

	const setOk = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x0404 /* SB_SETPARTS */, 3, inWidthsPtr]);
	assert.equal(setOk, 1);

	const outWidthsPtr = mem.heapAlloc(3 * 4, true);
	const partCount = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x0406 /* SB_GETPARTS */, 3, outWidthsPtr]);
	assert.equal(partCount, 3);
	assert.equal(mem.readI32(outWidthsPtr + 0), 110);
	assert.equal(mem.readI32(outWidthsPtr + 4), 230);
	assert.equal(mem.readI32(outWidthsPtr + 8), -1);

	// Verify SB_GETRECT uses stored right-edge coordinates
	const rcPtr = mem.heapAlloc(16, true);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [hwnd, 0x040a /* SB_GETRECT */, 0, rcPtr]), 1);
	assert.equal(mem.readI32(rcPtr + 0), 0);
	assert.equal(mem.readI32(rcPtr + 8), 110);

	assert.equal(await callApi('user32.dll', 'SendMessageW', [hwnd, 0x040a /* SB_GETRECT */, 1, rcPtr]), 1);
	assert.equal(mem.readI32(rcPtr + 0), 110);
	assert.equal(mem.readI32(rcPtr + 8), 230);

	assert.equal(await callApi('user32.dll', 'SendMessageW', [hwnd, 0x040a /* SB_GETRECT */, 2, rcPtr]), 1);
	assert.equal(mem.readI32(rcPtr + 0), 230);
	assert.equal(mem.readI32(rcPtr + 8), 420);

	// Out-of-range part returns 0
	assert.equal(await callApi('user32.dll', 'SendMessageW', [hwnd, 0x040a /* SB_GETRECT */, 3, rcPtr]), 0);

	// Verify snapshot exposes statusPartWidths
	const snap = hle.getWindowTreeSnapshot();
	const findWin = (node) => {
		if (!node) return null;
		if (Array.isArray(node)) {
			for (const w of node) {
				const found = findWin(w);
				if (found) return found;
			}
			return null;
		}
		if (node.hwnd === hwnd) return node;
		return findWin(node.children);
	};
	const sbSnap = findWin(snap.windows);
	assert.ok(sbSnap);
	assert.deepEqual(sbSnap.statusPartWidths, [110, 230, -1]);
});

test('ListView LVM_SETCOLUMNWIDTH supports LVSCW_AUTOSIZE (-1) and LVSCW_AUTOSIZE_USEHEADER (-2)', async () => {
	const { mem, callApi, allocWStr } = createHarness();
	const clsPtr = allocWStr('SysListView32');
	const hwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, clsPtr, 0, 0x5000_0001, 0, 0, 480, 160, 0, 0, 0, 0,
	]);
	assert.ok(hwnd > 0);

	const colTitlePtr = allocWStr('Network Utilization');
	const lvcPtr = mem.heapAlloc(44, true);
	mem.writeU32(lvcPtr + 0, 0x0006); // LVCF_WIDTH | LVCF_TEXT
	mem.writeU32(lvcPtr + 8, 40); // deliberately too narrow initially
	mem.writeU32(lvcPtr + 12, colTitlePtr);
	const colIdx = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x1061 /* LVM_INSERTCOLUMNW */, 0, lvcPtr]);
	assert.equal(colIdx, 0);

	const beforeW = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x101d /* LVM_GETCOLUMNWIDTH */, 0, 0]);
	assert.equal(beforeW, 40);

	const ok = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x101e /* LVM_SETCOLUMNWIDTH */, 0, 0xffff_fffe /* -2 */]);
	assert.equal(ok, 1);

	const afterW = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x101d /* LVM_GETCOLUMNWIDTH */, 0, 0]);
	assert.ok(afterW > 100, `LVSCW_AUTOSIZE_USEHEADER should widen column past 100px, got ${afterW}`);
});
