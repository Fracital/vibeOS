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

test('CreateDialogIndirectParamW respects WS_VISIBLE on child tab pages, TCM_ADJUSTRECT, and LVN_GETDISPINFOW', async () => {
	const dispInfoCalls = [];
	const { mem, hle, callApi, allocWStr } = createHarness({
		onInvokeWndProc: async (proc, hwnd, msg, _wParam, lParam) => {
			if (proc === 0x0040_2222 && msg === 0x004e /* WM_NOTIFY */ && lParam !== 0) {
				const code = mem.readU32(lParam + 8);
				if (code === 0xffff_ff4f /* LVN_GETDISPINFOW */) {
					const row = mem.readI32(lParam + 16);
					const col = mem.readI32(lParam + 20);
					const psz = mem.readU32(lParam + 32);
					dispInfoCalls.push([row, col]);
					const label = col === 0 ? 'taskmgr.exe' : '1024';
					for (let i = 0; i < label.length; i++) mem.writeU16(psz + i * 2, label.charCodeAt(i));
					mem.writeU16(psz + label.length * 2, 0);
					return 1;
				}
			}
			return 0;
		},
	});

	// Build a minimal DLGTEMPLATE (18 bytes header + 3 zero u16s = 24 bytes) for a child page WITHOUT WS_VISIBLE
	const buildChildDlgTemplate = (style) => {
		const ptr = mem.heapAlloc(32, true);
		mem.writeU32(ptr + 0, style >>> 0); // style
		mem.writeU32(ptr + 4, 0); // dwExtendedStyle
		mem.writeU16(ptr + 8, 0); // cdit
		mem.writeU16(ptr + 10, 0); // x
		mem.writeU16(ptr + 12, 0); // y
		mem.writeU16(ptr + 14, 200); // cx
		mem.writeU16(ptr + 16, 150); // cy
		return ptr;
	};

	const hMain = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('STATIC'), allocWStr('Windows Task Manager'), 0x10cf_0000,
		10, 10, 420, 380, 0, 0, 0, 0,
	]);
	const hTab = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('SysTabControl32'), allocWStr(''), 0x5000_0000,
		4, 4, 400, 340, hMain, 1001, 0, 0,
	]);

	// Insert 2 tabs and verify TCM_GETROWCOUNT & TCM_ADJUSTRECT
	const tci = mem.heapAlloc(28, true);
	mem.writeU32(tci + 0, 1); // TCIF_TEXT
	mem.writeU32(tci + 12, allocWStr('Applications'));
	await callApi('user32.dll', 'SendMessageW', [hTab, 0x133e /* TCM_INSERTITEMW */, 0, tci]);
	mem.writeU32(tci + 12, allocWStr('Networking'));
	await callApi('user32.dll', 'SendMessageW', [hTab, 0x133e /* TCM_INSERTITEMW */, 1, tci]);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [hTab, 0x132c /* TCM_GETROWCOUNT */, 0, 0]), 1);

	const rc = mem.heapAlloc(16, true);
	mem.writeU32(rc + 0, 4);
	mem.writeU32(rc + 4, 4);
	mem.writeU32(rc + 8, 404);
	mem.writeU32(rc + 12, 344);
	await callApi('user32.dll', 'SendMessageW', [hTab, 0x1328 /* TCM_ADJUSTRECT */, 0, rc]);
	assert.equal(mem.readI32(rc + 0), 8);
	assert.equal(mem.readI32(rc + 4), 28);
	assert.equal(mem.readI32(rc + 8), 400);
	assert.equal(mem.readI32(rc + 12), 340);

	// Hidden child page (WS_CHILD without WS_VISIBLE) must stay hidden after CreateDialogIndirectParamW
	const hiddenTpl = buildChildDlgTemplate(0x4000_0000 /* WS_CHILD */);
	const hNetPage = await callApi('user32.dll', 'CreateDialogIndirectParamW', [0, hiddenTpl, hMain, 0x0040_2222, 0]);
	assert.equal(hle.getWindow(hNetPage)?.visible, false);
	assert.equal(await callApi('user32.dll', 'IsWindowVisible', [hNetPage]), 0);

	// A visible child ListView inside the hidden page must report IsWindowVisible === 0
	const hNetLv = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('SysListView32'), allocWStr(''), 0x5000_0001 /* WS_CHILD | WS_VISIBLE | LVS_REPORT */,
		0, 0, 380, 200, hNetPage, 2001, 0, 0,
	]);
	assert.equal(await callApi('user32.dll', 'IsWindowVisible', [hNetLv]), 0);

	// Showing the page makes both the page and its child visible
	await callApi('user32.dll', 'ShowWindow', [hNetPage, 5 /* SW_SHOW */]);
	assert.equal(await callApi('user32.dll', 'IsWindowVisible', [hNetPage]), 1);
	assert.equal(await callApi('user32.dll', 'IsWindowVisible', [hNetLv]), 1);

	// Add 2 columns and insert a callback item (LPSTR_TEXTCALLBACK = 0xFFFFFFFF)
	const col = mem.heapAlloc(32, true);
	mem.writeU32(col + 0, 0x06); // LVCF_WIDTH | LVCF_TEXT
	mem.writeU32(col + 8, 120);
	mem.writeU32(col + 12, allocWStr('Image Name'));
	await callApi('user32.dll', 'SendMessageW', [hNetLv, 0x1061 /* LVM_INSERTCOLUMNW */, 0, col]);
	mem.writeU32(col + 12, allocWStr('PID'));
	await callApi('user32.dll', 'SendMessageW', [hNetLv, 0x1061 /* LVM_INSERTCOLUMNW */, 1, col]);

	const lvi = mem.heapAlloc(48, true);
	mem.writeU32(lvi + 0, 0x01); // LVIF_TEXT
	mem.writeU32(lvi + 4, 0); // iItem
	mem.writeU32(lvi + 20, 0xffff_ffff); // LPSTR_TEXTCALLBACK
	await callApi('user32.dll', 'SendMessageW', [hNetLv, 0x104d /* LVM_INSERTITEMW */, 0, lvi]);
	assert.deepEqual(hle.getWindow(hNetLv)?.listView?.rows, [['taskmgr.exe', '1024']]);
	assert.deepEqual(dispInfoCalls, [[0, 0], [0, 1]]);
});

test('Registry: RegEnumValueW size query (lpData=NULL), ERROR_MORE_DATA, RegQueryInfoKeyW maxValueLen, FormatMessageW va_list*', async () => {
	const { mem, kernel, callApi, allocWStr } = createHarness();
	const phKey = mem.heapAlloc(4, true);
	const subKey = allocWStr('System\\CurrentControlSet\\Control\\Session Manager\\Environment');
	assert.equal(
		await callApi('advapi32.dll', 'RegOpenKeyExW', [0x8000_0002 /* HKLM */, subKey, 0, 0x20019, phKey]),
		0,
	);
	const hKey = mem.readU32(phKey);
	assert.ok(hKey !== 0);

	// 1. RegEnumValueW with lpData=0 must still write required byte length into *lpcbData
	const nameBuf = mem.heapAlloc(512, true);
	const pCch = mem.heapAlloc(4, true);
	const pType = mem.heapAlloc(4, true);
	const pCb = mem.heapAlloc(4, true);
	mem.writeU32(pCch, 256);
	mem.writeU32(pCb, 0);
	assert.equal(await callApi('advapi32.dll', 'RegEnumValueW', [hKey, 0, nameBuf, pCch, 0, pType, 0, pCb]), 0);
	const valName = mem.readWString(nameBuf);
	const neededBytes = mem.readU32(pCb);
	assert.ok(valName.length > 0);
	assert.ok(neededBytes >= 4, `Expected non-zero lpcbData when lpData=NULL, got ${neededBytes}`);

	// 2. RegEnumValueW with too-small lpData buffer must return ERROR_MORE_DATA (234) and report needed size
	const tinyBuf = mem.heapAlloc(2, true);
	mem.writeU32(pCch, 256);
	mem.writeU32(pCb, 2);
	assert.equal(await callApi('advapi32.dll', 'RegEnumValueW', [hKey, 0, nameBuf, pCch, 0, pType, tinyBuf, pCb]), 234);
	assert.equal(mem.readU32(pCb), neededBytes);

	// 3. RegQueryValueExW with the reported size succeeds
	const dataBuf = mem.heapAlloc(neededBytes, true);
	mem.writeU32(pCb, neededBytes);
	assert.equal(await callApi('advapi32.dll', 'RegQueryValueExW', [hKey, allocWStr(valName), 0, pType, dataBuf, pCb]), 0);
	assert.equal(mem.readU32(pCb), neededBytes);

	// 4. RegQueryInfoKeyW reports exact max value byte length (not hardcoded 256)
	const longStr = 'A'.repeat(200); // 402 bytes in UTF-16LE including NUL
	kernel.registry.setValue('HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Environment', 'LongTestVal', {
		type: 1,
		data: longStr,
	});
	const pMaxValLen = mem.heapAlloc(4, true);
	assert.equal(
		await callApi('advapi32.dll', 'RegQueryInfoKeyW', [hKey, 0, 0, 0, 0, 0, 0, 0, 0, pMaxValLen, 0, 0]),
		0,
	);
	assert.equal(mem.readU32(pMaxValLen), (longStr.length + 1) * 2);

	// 5. FormatMessageW with va_list* (without FORMAT_MESSAGE_ARGUMENT_ARRAY) vs FORMAT_MESSAGE_ARGUMENT_ARRAY
	const fmtStr = allocWStr('Cannot display %1: failed');
	const argStr = allocWStr('ComSpec');
	const argArray = mem.heapAlloc(8, true);
	mem.writeU32(argArray, argStr);
	const vaListPtr = mem.heapAlloc(4, true);
	mem.writeU32(vaListPtr, argArray);
	const outBuf = mem.heapAlloc(256, true);
	// Without 0x2000: Arguments is va_list*
	await callApi('kernel32.dll', 'FormatMessageW', [0x0400 /* FROM_STRING */, fmtStr, 0, 0, outBuf, 128, vaListPtr]);
	assert.equal(mem.readWString(outBuf), 'Cannot display ComSpec: failed');
	// With 0x2000: Arguments is DWORD_PTR[]
	await callApi('kernel32.dll', 'FormatMessageW', [0x2400 /* FROM_STRING | ARGUMENT_ARRAY */, fmtStr, 0, 0, outBuf, 128, argArray]);
	assert.equal(mem.readWString(outBuf), 'Cannot display ComSpec: failed');
});

test('SysTreeView32 & SysListView32 double-click notifications and expand toggle', async () => {
	const notifyCodes = [];
	const { mem, hle, callApi, allocWStr } = createHarness({
		onInvokeWndProc: async (_wndProc, _hwnd, msg, _wParam, lParam) => {
			if (msg === 0x004e /* WM_NOTIFY */ && lParam !== 0) {
				notifyCodes.push(mem.readU32(lParam + 8) | 0);
			}
			return 0;
		},
	});

	const mainHwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('RegEdit_RegEdit'), allocWStr('Registry Editor'), 0x10cf_0000,
		0, 0, 640, 480, 0, 0, 0, 0,
	]);
	hle.getWindow(mainHwnd).wndProc = 0x0040_1234;

	const tvHwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('SysTreeView32'), allocWStr(''), 0x5000_0000,
		0, 0, 200, 400, mainHwnd, 100, 0, 0,
	]);
	const tvis = mem.heapAlloc(48, true);
	mem.writeU32(tvis + 0, 0); // hParent = TVI_ROOT
	mem.writeU32(tvis + 4, 0xffff_0002); // hInsertAfter = TVI_LAST
	mem.writeU32(tvis + 8, 0x0041); // TVIF_TEXT | TVIF_CHILDREN
	mem.writeU32(tvis + 24, allocWStr('HKEY_LOCAL_MACHINE'));
	mem.writeU32(tvis + 40, 1); // cChildren = 1
	const hRoot = await callApi('user32.dll', 'SendMessageW', [tvHwnd, 0x1132 /* TVM_INSERTITEMW */, 0, tvis]);
	assert.ok(hRoot !== 0);
	const initialExpanded = hle.getWindow(tvHwnd).treeView.nodes[0].expanded;

	// Double-click toggles expand/collapse and dispatches NM_DBLCLK + TVN_ITEMEXPANDING/EXPANDED
	notifyCodes.length = 0;
	await hle.handleTreeViewAction(tvHwnd, 'dblclick', hRoot);
	assert.equal(hle.getWindow(tvHwnd).treeView.nodes[0].expanded, !initialExpanded);
	assert.ok(notifyCodes.includes(-3), 'Expected NM_DBLCLK (-3)');
	assert.ok(notifyCodes.includes(-454), 'Expected TVN_ITEMEXPANDINGW (-454)');
	assert.ok(notifyCodes.includes(-455), 'Expected TVN_ITEMEXPANDEDW (-455)');

	// Second double-click toggles back
	await hle.handleTreeViewAction(tvHwnd, 'dblclick', hRoot);
	assert.equal(hle.getWindow(tvHwnd).treeView.nodes[0].expanded, initialExpanded);

	// Double-clicking a ListView row selects it and dispatches NM_DBLCLK (-3) and LVN_ITEMACTIVATE (-114)
	const lvHwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('SysListView32'), allocWStr(''), 0x5000_0001,
		200, 0, 400, 400, mainHwnd, 101, 0, 0,
	]);
	const lvi = mem.heapAlloc(48, true);
	mem.writeU32(lvi + 0, 0x01); // LVIF_TEXT
	mem.writeU32(lvi + 4, 0);
	mem.writeU32(lvi + 20, allocWStr('ComSpec'));
	await callApi('user32.dll', 'SendMessageW', [lvHwnd, 0x104d /* LVM_INSERTITEMW */, 0, lvi]);

	notifyCodes.length = 0;
	await hle.handleListViewAction(lvHwnd, 'dblclick', 0);
	assert.equal(hle.getWindow(lvHwnd).listView.selectedIndex, 0);
	assert.ok(notifyCodes.includes(-3), 'Expected NM_DBLCLK (-3)');
	assert.ok(notifyCodes.includes(-114), 'Expected LVN_ITEMACTIVATE (-114)');
});
