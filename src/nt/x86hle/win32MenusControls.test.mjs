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

test('ToolbarWindow32 slices PE RT_BITMAP strips, supports TB_ADDBITMAP/TB_SETIMAGELIST/TB_AUTOSIZE', async () => {
	const { hle, mem, callApi, allocWStr } = createHarness();

	// Build a minimal 32x15 24-bpp bottom-up DIB strip (2 icons of 16x15):
	// icon 0 = red center on RGB(192,192,192) background, icon 1 = blue center on RGB(192,192,192).
	const stripW = 32;
	const stripH = 15;
	const rowBytes = stripW * 3; // 96, already 4-byte aligned
	const dib = new Uint8Array(40 + rowBytes * stripH);
	const dv = new DataView(dib.buffer);
	dv.setUint32(0, 40, true); // biSize
	dv.setInt32(4, stripW, true);
	dv.setInt32(8, stripH, true);
	dv.setUint16(12, 1, true); // biPlanes
	dv.setUint16(14, 24, true); // biBitCount
	for (let y = 0; y < stripH; y++) {
		for (let x = 0; x < stripW; x++) {
			const off = 40 + y * rowBytes + x * 3;
			const isCenter = x % 16 >= 4 && x % 16 <= 11 && y >= 4 && y <= 10;
			if (!isCenter) {
				dib[off + 0] = 192;
				dib[off + 1] = 192;
				dib[off + 2] = 192;
			} else if (x < 16) {
				dib[off + 0] = 0;
				dib[off + 1] = 0;
				dib[off + 2] = 255; // red (BGR)
			} else {
				dib[off + 0] = 255; // blue (BGR)
				dib[off + 1] = 0;
				dib[off + 2] = 0;
			}
		}
	}

	hle.setModuleLookup({
		findResource: (_mod, type, name) => {
			if (type === 2 /* RT_BITMAP */ && (name === 200 || name === '#200')) {
				return { data: dib };
			}
			return null;
		},
	});

	const mainHwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('ClipBookClass'), allocWStr('ClipBook Viewer'), 0x10cf_0000,
		0, 0, 640, 400, 0, 0, 0, 0,
	]);

	// Allocate 2 TBBUTTON structs (20 bytes each)
	const btnsPtr = mem.heapAlloc(40, true);
	mem.writeU32(btnsPtr + 0, 0); // iBitmap = 0
	mem.writeU32(btnsPtr + 4, 30); // idCommand = 30
	mem.writeU8(btnsPtr + 8, 0x04); // TBSTATE_ENABLED
	mem.writeU8(btnsPtr + 9, 0x00); // TBSTYLE_BUTTON
	mem.writeU32(btnsPtr + 16, 0xffff_ffff);

	mem.writeU32(btnsPtr + 20, 1); // iBitmap = 1
	mem.writeU32(btnsPtr + 24, 31); // idCommand = 31
	mem.writeU8(btnsPtr + 28, 0x04);
	mem.writeU8(btnsPtr + 29, 0x00);
	mem.writeU32(btnsPtr + 36, 0xffff_ffff);

	const tbHwnd = await callApi('comctl32.dll', 'CreateToolbarEx', [
		mainHwnd, 0x5000_0000, 100, 2, 0x0040_0000, 200, btnsPtr, 2, 24, 22, 16, 15, 20,
	]);
	assert.ok(tbHwnd !== 0);

	const snap1 = hle.getWindowTreeSnapshot();
	const tbSnap = snap1.windows[0].children.find((c) => c.hwnd === tbHwnd);
	assert.ok(tbSnap);
	assert.equal(tbSnap.toolbarButtons.length, 2);
	assert.ok(tbSnap.toolbarButtons[0].iconUrl?.startsWith('data:image/png;base64,'));
	assert.ok(tbSnap.toolbarButtons[1].iconUrl?.startsWith('data:image/png;base64,'));
	assert.notEqual(tbSnap.toolbarButtons[0].iconUrl, tbSnap.toolbarButtons[1].iconUrl);

	// TB_ADDBITMAP with HINST_COMMCTRL + IDB_STD_SMALL_COLOR appends standard icons
	const tbab = mem.heapAlloc(8, true);
	mem.writeU32(tbab + 0, 0xffff_ffff); // HINST_COMMCTRL
	mem.writeU32(tbab + 4, 0); // IDB_STD_SMALL_COLOR
	const stdStart = await callApi('user32.dll', 'SendMessageW', [tbHwnd, 0x0413 /* TB_ADDBITMAP */, 15, tbab]);
	assert.equal(stdStart, 2);

	// Add a button referencing STD_COPY (stdStart + 1)
	const stdBtn = mem.heapAlloc(20, true);
	mem.writeU32(stdBtn + 0, stdStart + 1);
	mem.writeU32(stdBtn + 4, 32);
	mem.writeU8(stdBtn + 8, 0x04);
	mem.writeU8(stdBtn + 9, 0x00);
	mem.writeU32(stdBtn + 16, 0xffff_ffff);
	await callApi('user32.dll', 'SendMessageW', [tbHwnd, 0x0444 /* TB_ADDBUTTONSW */, 1, stdBtn]);

	const snap2 = hle.getWindowTreeSnapshot();
	const tbSnap2 = snap2.windows[0].children.find((c) => c.hwnd === tbHwnd);
	assert.equal(tbSnap2.toolbarButtons[2].iconUrl, '/icons/windows-xp/edit-copy.png');

	// Resize parent window and send TB_AUTOSIZE
	hle.getWindow(mainHwnd).width = 800;
	await callApi('user32.dll', 'SendMessageW', [tbHwnd, 0x0421 /* TB_AUTOSIZE */, 0, 0]);
	assert.equal(hle.getWindow(tbHwnd).width, 800);
});

test('ntdll.dll forwards _snwprintf, _wtoi, swscanf and implements 64-bit CRT helpers', async () => {
	const { cpu, mem, callApi, allocWStr } = createHarness();

	// ntdll!_snwprintf (previously broke because dispatchNtdll skipped msvcrtStdio)
	const outBuf = mem.heapAlloc(128, true);
	const written = await callApi('ntdll.dll', '_snwprintf', [outBuf, 64, allocWStr('Track %d'), 7]);
	assert.equal(written, 7);
	assert.equal(mem.readWString(outBuf), 'Track 7');

	// ntdll!_wtoi
	const parsed = await callApi('ntdll.dll', '_wtoi', [allocWStr('42')]);
	assert.equal(parsed, 42);

	// ntdll!swscanf
	const outInt = mem.heapAlloc(4, true);
	const outWord = mem.heapAlloc(64, true);
	const scanned = await callApi('ntdll.dll', 'swscanf', [
		allocWStr('123 hello'),
		allocWStr('%d %s'),
		outInt,
		outWord,
	]);
	assert.equal(scanned, 2);
	assert.equal(mem.readU32(outInt), 123);
	assert.equal(mem.readWString(outWord), 'hello');

	// ntdll!_aulldiv & _aullrem: 10000000000 / 3 = 3333333333 rem 1
	const a = 10_000_000_000n;
	const aLo = Number(a & 0xffff_ffffn);
	const aHi = Number((a >> 32n) & 0xffff_ffffn);
	const qLo = await callApi('ntdll.dll', '_aulldiv', [aLo, aHi, 3, 0]);
	const q = (BigInt(cpu.regs[2] >>> 0) << 32n) | BigInt(qLo >>> 0);
	assert.equal(q, 3_333_333_333n);

	const rLo = await callApi('ntdll.dll', '_aullrem', [aLo, aHi, 3, 0]);
	const r = (BigInt(cpu.regs[2] >>> 0) << 32n) | BigInt(rLo >>> 0);
	assert.equal(r, 1n);
});

test('Shutdown APIs: ExitWindowsEx, InitiateSystemShutdown(Ex)A/W, NtShutdownSystem invoke onShutdown', async () => {
	const received = [];
	const { callApi } = createHarness({
		onShutdown: (flags) => received.push(flags),
	});

	assert.equal(await callApi('user32.dll', 'ExitWindowsEx', [0x0008 /* EWX_POWEROFF */, 0]), 1);
	assert.equal(await callApi('advapi32.dll', 'InitiateSystemShutdownA', [0, 0, 0, 1, 0]), 1);
	assert.equal(await callApi('advapi32.dll', 'InitiateSystemShutdownW', [0, 0, 0, 0, 1]), 1);
	assert.equal(await callApi('advapi32.dll', 'InitiateSystemShutdownExA', [0, 0, 0, 1, 1, 0]), 1);
	assert.equal(await callApi('advapi32.dll', 'InitiateSystemShutdownExW', [0, 0, 0, 0, 0, 0]), 1);
	assert.equal(await callApi('ntdll.dll', 'NtShutdownSystem', [2 /* ShutdownPowerOff */]), 0);

	assert.deepEqual(received, [0x0008, 0x0005, 0x0002, 0x0006, 0x0001, 0x0008]);
});

test('ChooseFontW, CreateFontIndirectW, WM_SETFONT, and ChooseColorW', async () => {
	let capturedFontReq = null;
	let fontReturn = {
		faceName: 'Consolas',
		pointSize: 18,
		weight: 700,
		italic: true,
		underline: true,
		strikeOut: true,
		rgbColors: 0x00ff0080,
	};
	let colorReturn = 0x00112233;
	const { mem, hle, callApi, allocWStr } = createHarness({
		onFontDialog: async (req) => {
			capturedFontReq = req;
			return fontReturn;
		},
		onColorDialog: async () => colorReturn,
	});

	// Allocate LOGFONTW (92 bytes) and CHOOSEFONTW (60 bytes)
	const lpLogFont = mem.heapAlloc(92, true);
	mem.writeU32(lpLogFont + 0, (-13) >>> 0); // ~10pt
	mem.writeU32(lpLogFont + 16, 400);
	mem.writeWString(lpLogFont + 28, 'Lucida Console');

	const lpcf = mem.heapAlloc(60, true);
	mem.writeU32(lpcf + 0, 60);
	mem.writeU32(lpcf + 12, lpLogFont);
	mem.writeU32(lpcf + 16, 100);
	mem.writeU32(lpcf + 20, 0x0141); // CF_SCREENFONTS | CF_INITTOLOGFONTSTRUCT | CF_EFFECTS
	mem.writeU32(lpcf + 24, 0x000000ff);

	const ok = await callApi('comdlg32.dll', 'ChooseFontW', [lpcf]);
	assert.equal(ok, 1);
	assert.equal(capturedFontReq.faceName, 'Lucida Console');
	assert.equal(capturedFontReq.pointSize, 10);
	assert.equal(capturedFontReq.weight, 400);
	assert.equal(mem.readI32(lpLogFont + 0), -24); // -Math.round(18 * 96 / 72)
	assert.equal(mem.readI32(lpLogFont + 16), 700);
	assert.equal(mem.readU8(lpLogFont + 20), 1);
	assert.equal(mem.readU8(lpLogFont + 21), 1);
	assert.equal(mem.readU8(lpLogFont + 22), 1);
	assert.equal(mem.readWString(lpLogFont + 28), 'Consolas');
	assert.equal(mem.readI32(lpcf + 16), 180);
	assert.equal(mem.readU32(lpcf + 24), 0x00ff0080);

	// CreateFontIndirectW + WM_SETFONT on an Edit control propagates font to snapshot
	const hFont = await callApi('gdi32.dll', 'CreateFontIndirectW', [lpLogFont]);
	assert.ok(hFont > 0);
	const editHwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('EDIT'), allocWStr('Notepad text'), 0x5000_0004, 0, 0, 300, 200, 0, 0, 0, 0,
	]);
	assert.ok(editHwnd > 0);
	await callApi('user32.dll', 'SendMessageW', [editHwnd, 0x0030 /* WM_SETFONT */, hFont, 1]);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [editHwnd, 0x0031 /* WM_GETFONT */, 0, 0]), hFont);

	const tree = hle.getWindowTreeSnapshot();
	const editSnap = tree.windows.find((w) => w.hwnd === editHwnd);
	assert.ok(editSnap && editSnap.font);
	assert.deepEqual(editSnap.font, {
		faceName: 'Consolas',
		heightPx: 24,
		weight: 700,
		italic: true,
		underline: true,
		strikeOut: true,
	});

	// Cancel returns 0 and leaves LOGFONTW intact
	fontReturn = null;
	const cancelled = await callApi('comdlg32.dll', 'ChooseFontW', [lpcf]);
	assert.equal(cancelled, 0);
	assert.equal(mem.readWString(lpLogFont + 28), 'Consolas');

	// ChooseColorW OK and Cancel
	const lpcc = mem.heapAlloc(36, true);
	mem.writeU32(lpcc + 0, 36);
	mem.writeU32(lpcc + 12, 0x00000000);
	assert.equal(await callApi('comdlg32.dll', 'ChooseColorW', [lpcc]), 1);
	assert.equal(mem.readU32(lpcc + 12), 0x00112233);

	colorReturn = null;
	assert.equal(await callApi('comdlg32.dll', 'ChooseColorW', [lpcc]), 0);
	assert.equal(mem.readU32(lpcc + 12), 0x00112233);
});

test('SCROLLBAR control notifications: position only on thumb codes, owner sets the position', async () => {
	const { hle, callApi, allocWStr } = createHarness();
	const parent = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('STATIC'), allocWStr('owner'), 0x10cf_0000, 0, 0, 300, 200, 0, 0, 0, 0,
	]);
	const sb = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('SCROLLBAR'), 0, 0x5000_0001 /* WS_CHILD | WS_VISIBLE | SBS_VERT */, 10, 10, 17, 150, parent, 0, 0, 0,
	]);
	assert.ok(sb > 0);
	await callApi('user32.dll', 'SetScrollRange', [sb, 2 /* SB_CTL */, 0, 100, 0]);
	await callApi('user32.dll', 'SetScrollPos', [sb, 2, 40, 0]);

	const posted = [];
	const realPost = hle.postMessage.bind(hle);
	hle.postMessage = (msg) => {
		if (msg.message === 0x0115) posted.push(msg);
		realPost(msg);
	};
	hle.handleScrollBarAction(sb, true, 1 /* SB_LINEDOWN */, 0, true);
	hle.handleScrollBarAction(sb, true, 5 /* SB_THUMBTRACK */, 73, true);
	hle.handleScrollBarAction(sb, true, 4 /* SB_THUMBPOSITION */, 73, true);
	hle.handleScrollBarAction(sb, true, 8 /* SB_ENDSCROLL */, 0, true);

	assert.deepEqual(
		posted.map((m) => [m.hwnd, m.wParam & 0xffff, m.wParam >>> 16, m.lParam]),
		[
			[parent, 1, 0, sb],
			[parent, 5, 73, sb],
			[parent, 4, 73, sb],
			[parent, 8, 0, sb],
		],
	);
	// nobody called SetScrollPos, so the thumb is still where the owner left it
	assert.equal(await callApi('user32.dll', 'GetScrollPos', [sb, 2]), 40);
});

test('DefWindowProc: Alt+F4 and Alt+mnemonic become WM_SYSCOMMAND, SC_KEYMENU reaches the menu loop', async () => {
	const { hle, callApi, allocWStr } = createHarness();
	const hwnd = await callApi('user32.dll', 'CreateWindowExW', [
		0, allocWStr('STATIC'), allocWStr('app'), 0x10cf_0000 /* WS_OVERLAPPEDWINDOW | WS_VISIBLE */, 0, 0, 300, 200, 0, 0, 0, 0,
	]);
	const posted = [];
	const realPost = hle.postMessage.bind(hle);
	hle.postMessage = (msg) => {
		posted.push(msg);
		realPost(msg);
	};
	const ALT = 0x2000_0000;
	await callApi('user32.dll', 'DefWindowProcW', [hwnd, 0x0104 /* WM_SYSKEYDOWN */, 0x73 /* VK_F4 */, ALT | 1]);
	await callApi('user32.dll', 'DefWindowProcW', [hwnd, 0x0106 /* WM_SYSCHAR */, 0x66 /* 'f' */, ALT | 1]);
	const sys = posted.filter((m) => m.message === 0x0112).map((m) => [m.hwnd, m.wParam, m.lParam]);
	assert.deepEqual(sys, [
		[hwnd, 0xf060, 0],
		[hwnd, 0xf100, 0x66],
	]);

	// SC_CLOSE posts WM_CLOSE; SC_KEYMENU records the request for the renderer's menu loop
	await callApi('user32.dll', 'DefWindowProcW', [hwnd, 0x0112, 0xf060, 0]);
	assert.ok(posted.some((m) => m.message === 0x0010 /* WM_CLOSE */ && m.hwnd === hwnd));
	await callApi('user32.dll', 'DefWindowProcW', [hwnd, 0x0112, 0xf100, 0x66]);
	const snap = hle.getWindowTreeSnapshot().windows.find((w) => w.hwnd === hwnd);
	assert.deepEqual(snap.keyMenu, { seq: 1, ch: 0x66 });
});

test('Non-client metrics follow the era: classic 19 px caption, Luna 26, Aero 22', async () => {
	const expect = { win98: [19, 19, 16, 4], winxp: [26, 20, 17, 4], win7: [22, 20, 17, 4], win10: [23, 20, 17, 4] };
	for (const [profile, [cyCaption, cyMenu, cxVScroll, cxFrame]] of Object.entries(expect)) {
		const kernel = new NtKernel();
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		const imports = new HleImportRegistry();
		const hle = new Win32HleSubsystem(kernel, mem, imports, { compatProfile: profile });
		const call = async (fn, args) => {
			const entry = imports.register('user32.dll', fn);
			cpu.esp = (STACK_TOP - 0x400) >>> 0;
			for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i] >>> 0);
			cpu.push32(0x0040_9999);
			await hle.dispatch(cpu, entry.thunkAddr);
			return cpu.eax | 0;
		};
		assert.equal(await call('GetSystemMetrics', [4]), cyCaption, `${profile} SM_CYCAPTION`);
		assert.equal(await call('GetSystemMetrics', [15]), cyMenu, `${profile} SM_CYMENU`);
		assert.equal(await call('GetSystemMetrics', [2]), cxVScroll, `${profile} SM_CXVSCROLL`);
		assert.equal(await call('GetSystemMetrics', [32]), cxFrame, `${profile} SM_CXFRAME`);
		// AdjustWindowRect(WS_OVERLAPPEDWINDOW, menu) grows the client rect by the same amounts
		const rc = mem.heapAlloc(16, true);
		mem.writeU32(rc + 8, 300);
		mem.writeU32(rc + 12, 200);
		await call('AdjustWindowRect', [rc, 0x00cf_0000, 1]);
		assert.equal(mem.readI32(rc + 4), -(cxFrame + cyCaption + cyMenu), `${profile} top`);
		assert.equal(mem.readI32(rc + 12), 200 + cxFrame, `${profile} bottom`);
	}
});

test('Win32HtmlRenderer: clips negative-offset dock children and grandchildren to ancestor bounds', async () => {
	const { Win32HtmlRenderer } = await import('./htmlRenderer.ts');

	const makeStyle = () => {
		const map = new Map();
		return {
			_map: map,
			setProperty(k, v) { map.set(k, String(v)); },
			getPropertyValue(k) { return map.get(k) ?? ''; },
			removeProperty(k) { map.delete(k); },
		};
	};

	const makeClassList = (el) => ({
		_set: new Set(),
		add(...cs) { cs.forEach((c) => this._set.add(c)); el.className = [...this._set].join(' '); },
		remove(...cs) { cs.forEach((c) => this._set.delete(c)); el.className = [...this._set].join(' '); },
		contains(c) { return this._set.has(c); },
		toggle(c, force) {
			const on = force === undefined ? !this._set.has(c) : Boolean(force);
			if (on) this._set.add(c);
			else this._set.delete(c);
			el.className = [...this._set].join(' ');
			return on;
		},
	});

	const makeEl = (tag, doc) => {
		const el = {
			tagName: tag.toUpperCase(),
			ownerDocument: doc,
			style: makeStyle(),
			dataset: {},
			children: [],
			parentElement: null,
			_className: '',
			classList: null,
			set className(v) {
				this._className = v;
				this.classList._set = new Set(v.split(/\s+/).filter(Boolean));
			},
			get className() { return this._className; },
			appendChild(child) {
				child.parentElement = el;
				el.children.push(child);
				return child;
			},
			remove() {
				if (el.parentElement) {
					const idx = el.parentElement.children.indexOf(el);
					if (idx >= 0) el.parentElement.children.splice(idx, 1);
					el.parentElement = null;
				}
			},
			setAttribute() {},
			removeAttribute() {},
			addEventListener() {},
			removeEventListener() {},
			querySelector() { return null; },
			querySelectorAll() { return []; },
			getContext() { return null; },
			contains() { return false; },
			closest() { return null; },
		};
		el.classList = makeClassList(el);
		return el;
	};

	const doc = {
		defaultView: null,
		head: null,
		body: null,
		createElement(tag) { return makeEl(tag, doc); },
		createTextNode(text) { return { nodeType: 3, textContent: text }; },
		getElementById() { return null; },
		addEventListener() {},
		removeEventListener() {},
	};
	doc.head = makeEl('head', doc);
	doc.body = makeEl('body', doc);

	const container = makeEl('div', doc);
	const renderer = new Win32HtmlRenderer(container, {
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
	});

	const mkWin = (hwnd, parentHwnd, rect, children = [], opts = {}) => ({
		hwnd,
		parentHwnd,
		className: opts.className ?? 'Qt5QWindowIcon',
		text: opts.text ?? '',
		style: opts.style ?? 0x5000_0000,
		exStyle: opts.exStyle ?? 0,
		visible: opts.visible ?? true,
		enabled: true,
		isStandardControl: false,
		controlId: 0,
		rect,
		clientRect: { left: 0, top: 0, right: rect.right - rect.left, bottom: rect.bottom - rect.top },
		children,
	});

	// Geometry from #1953:
	// 0x100b8 dock column (1217, 0, 223x725) inside 1440x725 client area
	//   0x100b0 Explorer (-4, -30, 227, 364) -> overflows left 4, top 30, right 4
	//     0x10024 child (0, 0, 223, 361) -> still overflows dock left 4, top 30
	//   0x100b4 Properties (-4, 333, 227, 729) -> overflows left 4, right 4, bottom 4
	//     0x10028 child (0, 0, 223, 363) -> overflows dock left 4
	//   0x100c0 normal child (10, 10, 100, 100) -> no overflow, no clip-path
	const controlsLayer = makeEl('div', doc);
	const rec = {
		isPrimaryEmbedded: true,
		isShellTaskbar: false,
		controlSyncPass: 0,
		controls: new Map(),
		controlCaches: new Map(),
		controlsLayer,
		flushedFullChildHwnds: new Set(),
	};

	const dock = mkWin(0x100b8, 0x1005c, { left: 1217, top: 0, right: 1440, bottom: 725 }, [
		mkWin(0x100b0, 0x100b8, { left: -4, top: -30, right: 227, bottom: 364 }, [
			mkWin(0x10024, 0x100b0, { left: 0, top: 0, right: 223, bottom: 361 }),
		]),
		mkWin(0x100b4, 0x100b8, { left: -4, top: 333, right: 227, bottom: 729 }, [
			mkWin(0x10028, 0x100b4, { left: 0, top: 0, right: 223, bottom: 363 }),
		]),
	]);
	const normal = mkWin(0x100c0, 0x1005c, { left: 10, top: 10, right: 110, bottom: 110 });

	renderer.syncChildControls(rec, 0x1005c, [normal, dock], 1440, 725);

	const elDock = rec.controls.get(0x100b8);
	const elExplorer = rec.controls.get(0x100b0);
	const elExplorerInner = rec.controls.get(0x10024);
	const elProps = rec.controls.get(0x100b4);
	const elPropsInner = rec.controls.get(0x10028);
	const elNormal = rec.controls.get(0x100c0);

	assert.equal(elDock.style.getPropertyValue('clip-path'), '');
	assert.equal(elExplorer.style.getPropertyValue('left'), '1213px');
	assert.equal(elExplorer.style.getPropertyValue('top'), '-30px');
	assert.equal(elExplorer.style.getPropertyValue('clip-path'), 'inset(30px 4px 0px 4px)');
	assert.equal(elExplorerInner.style.getPropertyValue('clip-path'), 'inset(30px 0px 0px 4px)');
	assert.equal(elProps.style.getPropertyValue('clip-path'), 'inset(0px 4px 4px 4px)');
	assert.equal(elPropsInner.style.getPropertyValue('clip-path'), 'inset(0px 0px 0px 4px)');
	assert.equal(elNormal.style.getPropertyValue('clip-path'), '');

	// When the child moves back inside its parent, clip-path is cleared cleanly.
	dock.children[0].rect = { left: 0, top: 0, right: 223, bottom: 364 };
	renderer.syncChildControls(rec, 0x1005c, [normal, dock], 1440, 725);
	assert.equal(elExplorer.style.getPropertyValue('clip-path'), '');
	assert.equal(elExplorerInner.style.getPropertyValue('clip-path'), '');

	renderer.destroy();
});

test('Win32HtmlRenderer: contextmenu prevention, no duplicate right-click, move coalescing, flush-before-click, and pointerleave', async () => {
	const hadPointerEvent = 'PointerEvent' in globalThis;
	const origPointerEvent = globalThis.PointerEvent;
	if (!hadPointerEvent) {
		globalThis.PointerEvent = class PointerEvent {};
	}
	try {
	const { Win32HtmlRenderer } = await import('./htmlRenderer.ts');

	const makeStyle = () => {
		const map = new Map();
		return {
			setProperty(k, v) { map.set(k, String(v)); },
			getPropertyValue(k) { return map.get(k) ?? ''; },
			removeProperty(k) { map.delete(k); },
		};
	};

	const makeClassList = (el) => ({
		_set: new Set(),
		add(...cs) { cs.forEach((c) => this._set.add(c)); el._className = [...this._set].join(' '); },
		remove(...cs) { cs.forEach((c) => this._set.delete(c)); el._className = [...this._set].join(' '); },
		contains(c) { return this._set.has(c); },
		toggle(c, force) {
			const on = force === undefined ? !this._set.has(c) : Boolean(force);
			if (on) this._set.add(c);
			else this._set.delete(c);
			el._className = [...this._set].join(' ');
			return on;
		},
	});

	const makeEl = (tag, doc) => {
		const listeners = new Map();
		const el = {
			tagName: tag.toUpperCase(),
			ownerDocument: doc,
			style: makeStyle(),
			dataset: {},
			children: [],
			parentElement: null,
			width: 400,
			height: 300,
			_className: '',
			classList: null,
			set className(v) {
				this._className = v;
				this.classList._set = new Set(v.split(/\s+/).filter(Boolean));
			},
			get className() { return this._className; },
			appendChild(child) {
				child.parentElement = el;
				el.children.push(child);
				return child;
			},
			remove() {
				if (el.parentElement) {
					const idx = el.parentElement.children.indexOf(el);
					if (idx >= 0) el.parentElement.children.splice(idx, 1);
					el.parentElement = null;
				}
			},
			setAttribute() {},
			removeAttribute() {},
			addEventListener(type, fn) {
				const list = listeners.get(type) ?? [];
				list.push(fn);
				listeners.set(type, list);
			},
			removeEventListener(type, fn) {
				const list = listeners.get(type);
				if (!list) return;
				const idx = list.indexOf(fn);
				if (idx >= 0) list.splice(idx, 1);
			},
			dispatch(type, ev = {}) {
				let stopped = false;
				let prevented = false;
				const event = {
					type,
					target: ev.target ?? el,
					clientX: ev.clientX ?? 0,
					clientY: ev.clientY ?? 0,
					button: ev.button ?? 0,
					buttons: ev.buttons ?? 0,
					pointerId: ev.pointerId ?? 1,
					deltaY: ev.deltaY ?? 0,
					defaultPrevented: false,
					preventDefault() { prevented = true; event.defaultPrevented = true; },
					stopPropagation() { stopped = true; },
					get _stopped() { return stopped; },
					get _prevented() { return prevented; },
				};
				for (const fn of listeners.get(type) ?? []) {
					fn(event);
				}
				return event;
			},
			getBoundingClientRect() {
				return { left: 10, top: 20, right: 410, bottom: 320, width: 400, height: 300 };
			},
			hasPointerCapture() { return false; },
			setPointerCapture() {},
			releasePointerCapture() {},
			focus() {},
			querySelector() { return null; },
			querySelectorAll() { return []; },
			getContext() { return null; },
			contains(node) { return node === el || el.children.includes(node); },
			closest(sel) {
				if (sel === '.w32-window[data-hwnd]') return el.classList.contains('w32-window') ? el : el.parentElement?.closest?.(sel) ?? null;
				if (sel === '.w32-ctrl[data-hwnd]') return el.classList.contains('w32-ctrl') ? el : null;
				return null;
			},
		};
		el.classList = makeClassList(el);
		return el;
	};

	const rafQueue = [];
	let nextRafId = 1;
	const win = {
		requestAnimationFrame(cb) {
			const id = nextRafId++;
			rafQueue.push({ id, cb });
			return id;
		},
		cancelAnimationFrame(id) {
			const idx = rafQueue.findIndex((r) => r.id === id);
			if (idx >= 0) rafQueue.splice(idx, 1);
		},
	};
	const flushRaf = () => {
		const batch = rafQueue.splice(0, rafQueue.length);
		for (const item of batch) item.cb(16);
	};

	const doc = {
		defaultView: win,
		head: null,
		body: null,
		createElement(tag) { return makeEl(tag, doc); },
		createTextNode(text) { return { nodeType: 3, textContent: text }; },
		getElementById() { return null; },
		addEventListener() {},
		removeEventListener() {},
	};
	doc.head = makeEl('head', doc);
	doc.body = makeEl('body', doc);

	const emitted = [];
	const container = makeEl('div', doc);
	const renderer = new Win32HtmlRenderer(container, {
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
		onHostMessage: (msg) => emitted.push(msg),
	});

	// 1. Desktop surface prevents browser context menu without emitting guest clicks.
	const deskCtxEv = renderer.desktopEl.dispatch('contextmenu');
	assert.equal(deskCtxEv.defaultPrevented, true);
	assert.equal(emitted.length, 0);

	// 2. Bind root window record + canvas and verify contextmenu + no duplicate rdown/rup.
	const root = makeEl('div', doc);
	root.className = 'w32-window';
	root.dataset.hwnd = '4096';
	const clientArea = makeEl('div', doc);
	clientArea.className = 'w32-client';
	const canvas = makeEl('canvas', doc);
	canvas.className = 'w32-gdi-canvas';
	root.appendChild(clientArea);
	clientArea.appendChild(canvas);
	const rec = {
		hwnd: 0x1000,
		isPrimaryEmbedded: true,
		isBorderlessPopup: false,
		isLayered: false,
		isShellTaskbar: false,
		externalHost: null,
		lastExternalTitle: '',
		lastExternalSizeKey: '',
		root,
		titleBar: null,
		titleText: null,
		menuBar: null,
		clientArea,
		controlsLayer: makeEl('div', doc),
		controls: new Map(),
		controlCaches: new Map(),
		controlSyncPass: 0,
		dragOffsetX: 0,
		dragOffsetY: 0,
		userMoved: false,
		menuSignature: '',
		lastMenuRef: null,
		lastWinKey: '',
		lastPureCanvas: false,
		lastSyncPass: 0,
		keyMenuSeq: 0,
		canvas,
		ctx: null,
		imageData: null,
		lastBlittedRevision: -1,
	};
	renderer.windows.set(0x1000, rec);
	renderer.bindWindowEvents(rec);

	const canvasCtxEv = canvas.dispatch('contextmenu', { clientX: 50, clientY: 60 });
	assert.equal(canvasCtxEv.defaultPrevented, true);
	assert.equal(canvasCtxEv._stopped, true);
	// Even if bubbled to root, root skips .w32-gdi-canvas so no duplicate rdown/rup fire.
	const rootBubbleEv = root.dispatch('contextmenu', { target: canvas, clientX: 50, clientY: 60 });
	assert.equal(rootBubbleEv.defaultPrevented, true);
	assert.equal(emitted.length, 0);

	// Non-canvas target on root emits a single rdown+rup pair.
	const ctrlCtxEv = root.dispatch('contextmenu', { target: clientArea, clientX: 40, clientY: 50 });
	assert.equal(ctrlCtxEv.defaultPrevented, true);
	assert.equal(ctrlCtxEv._stopped, true);
	assert.deepEqual(
		emitted.map((m) => [m.kind, m.hwnd, m.x, m.y, m.buttons]),
		[
			['rdown', 0x1000, 30, 30, 2],
			['rup', 0x1000, 30, 30, 0],
		],
	);

	// 3. Coalesce rapid pointermove events per animation frame and emit only the latest point.
	emitted.length = 0;
	canvas.dispatch('pointermove', { clientX: 20, clientY: 30 });
	canvas.dispatch('pointermove', { clientX: 30, clientY: 40 });
	canvas.dispatch('pointermove', { clientX: 45, clientY: 55 });
	assert.equal(emitted.length, 0);
	flushRaf();
	assert.deepEqual(emitted, [
		{ type: 'mouse-event', hwnd: 0x1000, kind: 'move', x: 35, y: 35, buttons: 0 },
	]);

	// 4. Flush pending pointermove immediately before pointerdown and pointerup.
	emitted.length = 0;
	canvas.dispatch('pointermove', { clientX: 100, clientY: 120 });
	canvas.dispatch('pointerdown', { clientX: 102, clientY: 122, button: 0, buttons: 1 });
	assert.deepEqual(
		emitted.map((m) => [m.kind, m.x, m.y]),
		[
			['move', 90, 100],
			['ldown', 92, 102],
		],
	);

	emitted.length = 0;
	canvas.dispatch('pointermove', { clientX: 110, clientY: 130 });
	canvas.dispatch('pointerup', { clientX: 112, clientY: 132, button: 0, buttons: 0 });
	assert.deepEqual(
		emitted.map((m) => [m.kind, m.x, m.y]),
		[
			['move', 100, 110],
			['lup', 102, 112],
		],
	);

	// 5. Child canvas contextmenu prevention and pointerleave un-highlight.
	const childCanvas = makeEl('canvas', doc);
	childCanvas.className = 'w32-child-canvas';
	renderer.bindChildCanvasMouseEvents(childCanvas, 0x2000);
	const childCtxEv = childCanvas.dispatch('contextmenu');
	assert.equal(childCtxEv.defaultPrevented, true);
	assert.equal(childCtxEv._stopped, true);

	emitted.length = 0;
	childCanvas.dispatch('pointermove', { clientX: 25, clientY: 35 });
	childCanvas.dispatch('pointerleave', { pointerId: 1 });
	flushRaf();
	assert.deepEqual(emitted, [
		{ type: 'mouse-event', hwnd: 0x2000, kind: 'move', x: -1, y: -1, buttons: 0 },
	]);

	// 6. Borderless popup does not steal activeHwnd on pointerdown.
	renderer.activeHwnd = 0x1000;
	const popupRoot = makeEl('div', doc);
	popupRoot.className = 'w32-window w32-borderless';
	popupRoot.dataset.hwnd = '12288';
	const popupCanvas = makeEl('canvas', doc);
	popupCanvas.className = 'w32-gdi-canvas';
	popupRoot.appendChild(popupCanvas);
	const popupRec = {
		...rec,
		hwnd: 0x3000,
		isPrimaryEmbedded: false,
		isBorderlessPopup: true,
		root: popupRoot,
		canvas: popupCanvas,
	};
	renderer.windows.set(0x3000, popupRec);
	renderer.bindWindowEvents(popupRec);
	popupCanvas.dispatch('pointerdown', { clientX: 20, clientY: 25, button: 0, buttons: 1 });
	assert.equal(renderer.activeHwnd, 0x1000);

	renderer.destroy();
	} finally {
		if (!hadPointerEvent) {
			delete globalThis.PointerEvent;
		} else {
			globalThis.PointerEvent = origPointerEvent;
		}
	}
});
