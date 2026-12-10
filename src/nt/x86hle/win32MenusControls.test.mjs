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

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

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
		cpu.push32(0x0040_9999); // synthetic return address
		await hle.dispatch(cpu, entry.thunkAddr);
		return cpu.eax >>> 0;
	}

	function allocWStr(str) {
		const ptr = mem.heapAlloc((str.length + 1) * 2, true);
		mem.writeWString(ptr, str);
		return ptr;
	}

	function allocAStr(str) {
		const ptr = mem.heapAlloc(str.length + 1, true);
		mem.writeCString(ptr, str);
		return ptr;
	}

	return { kernel, mem, cpu, hle, callApi, allocWStr, allocAStr };
}

test('Edit & RichEdit: EM_REPLACESEL, EM_GETSEL, EM_SETSEL, EM_GETLINECOUNT, EM_UNDO, EM_FINDTEXTW', async () => {
	const { mem, hle, callApi, allocWStr } = createHarness();
	const clsPtr = allocWStr('EDIT');
	const txtPtr = allocWStr('Hello\r\nWorld');
	const hwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, clsPtr, txtPtr, 0x5000_0004, 0, 0, 200, 100, 0, 0, 0, 0,
	]);
	assert.ok(hwnd > 0);

	// Line count
	const lineCount = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x00ba /* EM_GETLINECOUNT */, 0, 0]);
	assert.equal(lineCount, 2);

	// Select "World" (indices 7..12) and replace with "vibeOS"
	await callApi('user32.dll', 'SendMessageW', [hwnd, 0x00b1 /* EM_SETSEL */, 7, 12]);
	const pStart = mem.heapAlloc(4, true);
	const pEnd = mem.heapAlloc(4, true);
	await callApi('user32.dll', 'SendMessageW', [hwnd, 0x00b0 /* EM_GETSEL */, pStart, pEnd]);
	assert.equal(mem.readU32(pStart), 7);
	assert.equal(mem.readU32(pEnd), 12);

	const repPtr = allocWStr('vibeOS');
	await callApi('user32.dll', 'SendMessageW', [hwnd, 0x00c2 /* EM_REPLACESEL */, 1, repPtr]);
	assert.equal(hle.getWindow(hwnd).text, 'Hello\r\nvibeOS');
	assert.equal(hle.getWindow(hwnd).selStart, 13);
	assert.equal(hle.getWindow(hwnd).selEnd, 13);

	// Undo restores previous text
	assert.equal(await callApi('user32.dll', 'SendMessageW', [hwnd, 0x00c6 /* EM_CANUNDO */, 0, 0]), 1);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [hwnd, 0x00c7 /* EM_UNDO */, 0, 0]), 1);
	assert.equal(hle.getWindow(hwnd).text, 'Hello\r\nWorld');

	// RichEdit EM_FINDTEXTW
	const ftPtr = mem.heapAlloc(12, true);
	mem.writeU32(ftPtr + 0, 0);
	mem.writeU32(ftPtr + 4, 0xffff_ffff);
	mem.writeU32(ftPtr + 8, allocWStr('World'));
	const pos = await callApi('user32.dll', 'SendMessageW', [hwnd, 0x047b /* EM_FINDTEXTW */, 1 /* FR_DOWN */, ftPtr]);
	assert.equal(pos, 7);
});

test('GetDateFormatW custom lpFormat, GetTimeFormatW flags, GetLocaleInfoW LOCALE_RETURN_NUMBER', async () => {
	const { mem, callApi, allocWStr } = createHarness();
	// SYSTEMTIME: 2026-12-10 14:05:09
	const st = mem.heapAlloc(16, true);
	mem.writeU16(st + 0, 2026);
	mem.writeU16(st + 2, 12);
	mem.writeU16(st + 4, 4);
	mem.writeU16(st + 6, 10);
	mem.writeU16(st + 8, 14);
	mem.writeU16(st + 10, 5);
	mem.writeU16(st + 12, 9);

	const outBuf = mem.heapAlloc(256, true);
	const fmtPtr = allocWStr("dddd, MMM dd, yyyy 'CE'");
	const dateLen = await callApi('kernel32.dll', 'GetDateFormatW', [0x0409, 0, st, fmtPtr, outBuf, 128]);
	assert.ok(dateLen > 1);
	assert.equal(mem.readWString(outBuf), 'Thursday, Dec 10, 2026 CE');

	// GetTimeFormatW with TIME_NOSECONDS | TIME_FORCE24HOURFORMAT
	await callApi('kernel32.dll', 'GetTimeFormatW', [0x0409, 0x000a, st, 0, outBuf, 128]);
	assert.equal(mem.readWString(outBuf), '14:05');

	// GetLocaleInfoW with LOCALE_RETURN_NUMBER (0x20000000) | LOCALE_IDEFAULTANSICODEPAGE (0x1004)
	const numBuf = mem.heapAlloc(8, true);
	const ret = await callApi('kernel32.dll', 'GetLocaleInfoW', [0x0409, 0x2000_1004, numBuf, 2]);
	assert.equal(ret, 2);
	assert.equal(mem.readU32(numBuf), 1252);
});

test('SetMenuItemInfoW MIIM_STATE & GetMenuItemInfoW across submenus', async () => {
	const { mem, callApi, allocWStr } = createHarness();
	const rootMenu = await callApi('user32.dll', 'CreateMenu', []);
	const subMenu = await callApi('user32.dll', 'CreatePopupMenu', []);
	await callApi('user32.dll', 'AppendMenuW', [subMenu, 0, 4001, allocWStr('&Word Wrap')]);
	await callApi('user32.dll', 'AppendMenuW', [rootMenu, 0x0010 /* MF_POPUP */, subMenu, allocWStr('F&ormat')]);

	// Set MF_CHECKED (0x08) on item 4001 via rootMenu (must traverse into subMenu)
	const mii = mem.heapAlloc(48, true);
	mem.writeU32(mii + 0, 48);
	mem.writeU32(mii + 4, 0x0001); // MIIM_STATE
	mem.writeU32(mii + 12, 0x0008); // MFS_CHECKED
	assert.equal(await callApi('user32.dll', 'SetMenuItemInfoW', [rootMenu, 4001, 0, mii]), 1);

	// Read back state via GetMenuItemInfoW
	mem.writeU32(mii + 12, 0);
	assert.equal(await callApi('user32.dll', 'GetMenuItemInfoW', [rootMenu, 4001, 0, mii]), 1);
	assert.equal(mem.readU32(mii + 12) & 0x0008, 0x0008);
});

test('SysListView32: LVM_GETNEXTITEM (LVNI_SELECTED/FOCUSED), LVM_SETITEMSTATE, LVM_GETITEMW', async () => {
	const { mem, callApi, allocWStr } = createHarness();
	const lv = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('SysListView32'), 0, 0x5000_0001, 0, 0, 300, 200, 0, 0, 0, 0,
	]);

	const lvi = mem.heapAlloc(48, true);
	for (let i = 0; i < 3; i++) {
		mem.zero(lvi, 48);
		mem.writeU32(lvi + 0, 0x0005); // LVIF_TEXT | LVIF_PARAM
		mem.writeU32(lvi + 4, i);
		mem.writeU32(lvi + 20, allocWStr(`Row ${i}`));
		mem.writeU32(lvi + 32, 100 + i);
		await callApi('user32.dll', 'SendMessageW', [lv, 0x104d /* LVM_INSERTITEMW */, 0, lvi]);
	}

	// Select row 1 via LVM_SETITEMSTATE
	mem.zero(lvi, 48);
	mem.writeU32(lvi + 12, 0x0003); // LVIS_FOCUSED | LVIS_SELECTED
	mem.writeU32(lvi + 16, 0x0003);
	await callApi('user32.dll', 'SendMessageW', [lv, 0x102b /* LVM_SETITEMSTATE */, 1, lvi]);

	assert.equal(await callApi('user32.dll', 'SendMessageW', [lv, 0x100c /* LVM_GETNEXTITEM */, 0xffff_ffff, 0x0002 /* LVNI_SELECTED */]), 1);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lv, 0x100c /* LVM_GETNEXTITEM */, 1, 0x0002]), 0xffff_ffff);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lv, 0x1032 /* LVM_GETSELECTEDCOUNT */, 0, 0]), 1);

	// Read back text and lParam via LVM_GETITEMW
	const textBuf = mem.heapAlloc(64, true);
	mem.zero(lvi, 48);
	mem.writeU32(lvi + 0, 0x0005); // LVIF_TEXT | LVIF_PARAM
	mem.writeU32(lvi + 4, 1);
	mem.writeU32(lvi + 20, textBuf);
	mem.writeU32(lvi + 24, 32);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lv, 0x104b /* LVM_GETITEMW */, 0, lvi]), 1);
	assert.equal(mem.readWString(textBuf), 'Row 1');
	assert.equal(mem.readU32(lvi + 32), 101);
});

test('LISTBOX: LB_GETTEXT, LB_GETTEXTLEN, LB_FINDSTRING, LB_FINDSTRINGEXACT, LB_SELECTSTRING', async () => {
	const { mem, callApi, allocWStr } = createHarness();
	const lb = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('LISTBOX'), 0, 0x5000_0000, 0, 0, 150, 100, 0, 0, 0, 0,
	]);
	await callApi('user32.dll', 'SendMessageW', [lb, 0x0180 /* LB_ADDSTRING */, 0, allocWStr('Alpha')]);
	await callApi('user32.dll', 'SendMessageW', [lb, 0x0180 /* LB_ADDSTRING */, 0, allocWStr('Beta')]);
	await callApi('user32.dll', 'SendMessageW', [lb, 0x0180 /* LB_ADDSTRING */, 0, allocWStr('Betamax')]);

	assert.equal(await callApi('user32.dll', 'SendMessageW', [lb, 0x018a /* LB_GETTEXTLEN */, 1, 0]), 4);
	const out = mem.heapAlloc(64, true);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lb, 0x0189 /* LB_GETTEXT */, 1, out]), 4);
	assert.equal(mem.readWString(out), 'Beta');

	assert.equal(await callApi('user32.dll', 'SendMessageW', [lb, 0x018f /* LB_FINDSTRING */, 0xffff_ffff, allocWStr('bet')]), 1);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lb, 0x01a2 /* LB_FINDSTRINGEXACT */, 0xffff_ffff, allocWStr('betamax')]), 2);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lb, 0x018c /* LB_SELECTSTRING */, 0xffff_ffff, allocWStr('alp')]), 0);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [lb, 0x0188 /* LB_GETCURSEL */, 0, 0]), 0);
});

test('Clipboard CF_TEXT <-> CF_UNICODETEXT synthesis', async () => {
	const { mem, callApi, allocWStr, allocAStr } = createHarness();
	await callApi('user32.dll', 'OpenClipboard', [0]);
	await callApi('user32.dll', 'EmptyClipboard', []);
	await callApi('user32.dll', 'SetClipboardData', [13 /* CF_UNICODETEXT */, allocWStr('Clipboard Wide')]);
	assert.equal(await callApi('user32.dll', 'IsClipboardFormatAvailable', [1 /* CF_TEXT */]), 1);
	const ansiPtr = await callApi('user32.dll', 'GetClipboardData', [1 /* CF_TEXT */]);
	assert.equal(mem.readCString(ansiPtr), 'Clipboard Wide');

	await callApi('user32.dll', 'EmptyClipboard', []);
	await callApi('user32.dll', 'SetClipboardData', [1 /* CF_TEXT */, allocAStr('Clipboard ANSI')]);
	assert.equal(await callApi('user32.dll', 'IsClipboardFormatAvailable', [13 /* CF_UNICODETEXT */]), 1);
	const widePtr = await callApi('user32.dll', 'GetClipboardData', [13 /* CF_UNICODETEXT */]);
	assert.equal(mem.readWString(widePtr), 'Clipboard ANSI');
	await callApi('user32.dll', 'CloseClipboard', []);
});

test('kernel32: IsDBCSLeadByteEx, ProcessIdToSessionId, EncodePointer/DecodePointer, GetTickCount64', async () => {
	const { mem, cpu, callApi } = createHarness();
	assert.equal(await callApi('kernel32.dll', 'IsDBCSLeadByteEx', [1252, 0x41]), 0);

	const pSess = mem.heapAlloc(4, true);
	assert.equal(await callApi('kernel32.dll', 'ProcessIdToSessionId', [4, pSess]), 1);
	assert.equal(mem.readU32(pSess), 0);
	assert.equal(await callApi('kernel32.dll', 'ProcessIdToSessionId', [1234, pSess]), 1);
	assert.equal(mem.readU32(pSess), 1);

	assert.equal(await callApi('kernel32.dll', 'WTSGetActiveConsoleSessionId', []), 1);

	const encoded = await callApi('kernel32.dll', 'EncodePointer', [0x1234_5678]);
	assert.notEqual(encoded, 0x1234_5678);
	assert.equal(await callApi('kernel32.dll', 'DecodePointer', [encoded]), 0x1234_5678);

	await callApi('kernel32.dll', 'GetTickCount64', []);
	assert.equal(cpu.edx, 0);
});

test('GetDIBits & SetDIBits 32-bpp round-trip and blocking MessageBoxW Promise', async () => {
	const { mem, callApi, allocWStr } = createHarness({
		onMessageBox: async () => 6, // IDYES
	});

	const hdc = await callApi('gdi32.dll', 'CreateCompatibleDC', [0]);
	const hbm = await callApi('gdi32.dll', 'CreateCompatibleBitmap', [hdc, 2, 2]);
	const bmi = mem.heapAlloc(40, true);
	mem.writeU32(bmi + 0, 40);
	assert.equal(await callApi('gdi32.dll', 'GetDIBits', [hdc, hbm, 0, 0, 0, bmi, 0]), 1);
	assert.equal(mem.readI32(bmi + 4), 2);
	assert.equal(mem.readI32(bmi + 8), 2);
	assert.equal(mem.readU16(bmi + 14), 32);

	const srcBits = mem.heapAlloc(16, true);
	// BGRA pixel (B=0x11, G=0x22, R=0x33, A=0xFF)
	mem.writeBytes(srcBits, new Uint8Array([0x11, 0x22, 0x33, 0xff, 0, 0, 0, 0xff, 0, 0, 0, 0xff, 0, 0, 0, 0xff]));
	assert.equal(await callApi('gdi32.dll', 'SetDIBits', [hdc, hbm, 0, 2, srcBits, bmi, 0]), 2);

	const dstBits = mem.heapAlloc(16, true);
	assert.equal(await callApi('gdi32.dll', 'GetDIBits', [hdc, hbm, 0, 2, dstBits, bmi, 0]), 2);
	const outBytes = mem.readBytes(dstBits, 4);
	assert.deepEqual([...outBytes], [0x11, 0x22, 0x33, 0xff]);

	const mbRes = await callApi('user32.dll', 'MessageBoxW', [0, allocWStr('Save?'), allocWStr('Notepad'), 4 /* MB_YESNO */]);
	assert.equal(mbRes, 6);
});
