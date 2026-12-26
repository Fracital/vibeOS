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

const {
	NeParseError,
	NeRelocSourceType,
	NeRelocTargetType,
	NeResourceTypeId,
	NeSegmentFlag,
	NeTargetOs,
	findNeResource,
	isNeBinary,
	loadNeImage,
	loadNeStringResource,
	parseNeAcceleratorResource,
	parseNeDialogResource,
	parseNeImage,
	parseNeMenuResource,
} = await import('./neLoader.ts');

const { resolveWin16OrdinalName } = await import('./win16Hle.ts');
const { Win16NeRunner } = await import('./win16Runner.ts');

const {
	DisplayOutputStyle,
	MouseEventFlag,
	Win16Kernel,
	Win16Msg,
	Win16StockObject,
} = await import('./win16UserDisplay.ts');

function writeLenString(buf, offset, text) {
	buf[offset] = text.length;
	for (let i = 0; i < text.length; i++) {
		buf[offset + 1 + i] = text.charCodeAt(i);
	}
	return offset + 1 + text.length;
}

// Builds a valid synthetic Windows 3.1 NE executable with:
// - 2 segments: seg 1 (CODE, with 3 relocations: internal ref, import ordinal, import name), seg 2 (DATA)
// - Resource table: RT_BITMAP (id=101) and RT_STRING (id=1)
// - Resident name table: module name "HELLO16" + export "WNDPROC" @ ordinal 1
// - Non-resident name table: description "vibeOS Win16 Test App"
// - Module refs: KERNEL, USER, GDI
// - Entry table: fixed ordinal 1 (seg 1:0x0020) and movable ordinal 2 (seg 1:0x0040)
function buildSyntheticNeBinary() {
	// alignShift = 4 (16-byte sectors) so test binary stays compact.
	const alignShift = 4;
	const sectorSize = 1 << alignShift;
	const buf = new Uint8Array(1024);
	const view = new DataView(buf.buffer);

	// MZ header at 0x0000.
	view.setUint16(0x00, 0x5a4d, true); // 'MZ'
	const neOffset = 0x0080;
	view.setUint32(0x3c, neOffset, true);

	// Layout inside NE header region (relative to neOffset = 0x80):
	const segTableOff = 0x40; // 2 * 8 = 16 bytes -> 0x50
	const resTableOff = 0x50; // 2 + (8 + 12) + (8 + 12) + 2 = 44 bytes -> 0x7c
	const resNameOff = 0x80; // HELLO16 (10) + WNDPROC (10) + 1 = 21 bytes -> 0x95
	const modRefOff = 0x98; // 3 * 2 = 6 bytes -> 0x9e
	const impNamesOff = 0xa0; // \0 + KERNEL + USER + GDI + MessageBox
	const entryTableOff = 0xc8; // bundles -> ~0xe0

	// NE header (64 bytes at 0x80).
	view.setUint16(neOffset + 0x00, 0x454e, true); // 'NE'
	buf[neOffset + 0x02] = 5; // linker version
	buf[neOffset + 0x03] = 10; // linker revision
	view.setUint16(neOffset + 0x04, entryTableOff, true);
	view.setUint16(neOffset + 0x06, 16, true); // entry table length
	view.setUint8(neOffset + 0x0c, 0x02); // DGROUP = multiple
	view.setUint8(neOffset + 0x0d, 0x02); // Windows API app (not DLL)
	view.setUint16(neOffset + 0x0e, 2, true); // autoDataSegment = 2
	view.setUint16(neOffset + 0x10, 0x0400, true); // heap
	view.setUint16(neOffset + 0x12, 0x0800, true); // stack
	view.setUint16(neOffset + 0x14, 0x0000, true); // initial IP
	view.setUint16(neOffset + 0x16, 1, true); // initial CS = seg 1
	view.setUint16(neOffset + 0x18, 0x0800, true); // initial SP
	view.setUint16(neOffset + 0x1a, 2, true); // initial SS = seg 2
	view.setUint16(neOffset + 0x1c, 2, true); // segmentCount = 2
	view.setUint16(neOffset + 0x1e, 3, true); // moduleRefCount = 3
	view.setUint16(neOffset + 0x20, 26, true); // nonResidentNameTableSize
	view.setUint16(neOffset + 0x22, segTableOff, true);
	view.setUint16(neOffset + 0x24, resTableOff, true);
	view.setUint16(neOffset + 0x26, resNameOff, true);
	view.setUint16(neOffset + 0x28, modRefOff, true);
	view.setUint16(neOffset + 0x2a, impNamesOff, true);
	const nonResFileOff = 0x170;
	view.setUint32(neOffset + 0x2c, nonResFileOff, true);
	view.setUint16(neOffset + 0x30, 1, true); // movableEntryCount
	view.setUint16(neOffset + 0x32, alignShift, true);
	view.setUint16(neOffset + 0x34, 2, true); // resourceSegmentCount
	buf[neOffset + 0x36] = NeTargetOs.WINDOWS;
	buf[neOffset + 0x3e] = 10; // expected Win minor (.10)
	buf[neOffset + 0x3f] = 3; // expected Win major (3.)

	// Segment 1 (CODE) at file offset 0x200 (sector 0x20), len 0x20, with relocations at 0x220.
	const seg1Sector = 0x20;
	const seg1FileOff = seg1Sector * sectorSize;
	const seg1Len = 0x20;
	view.setUint16(neOffset + segTableOff + 0, seg1Sector, true);
	view.setUint16(neOffset + segTableOff + 2, seg1Len, true);
	view.setUint16(neOffset + segTableOff + 4, NeSegmentFlag.PRELOAD | NeSegmentFlag.RELOCINFO, true);
	view.setUint16(neOffset + segTableOff + 6, 0x40, true);

	// Segment 2 (DATA) at file offset 0x280 (sector 0x28), len 0x10, minAlloc 0x100.
	const seg2Sector = 0x28;
	const seg2FileOff = seg2Sector * sectorSize;
	view.setUint16(neOffset + segTableOff + 8, seg2Sector, true);
	view.setUint16(neOffset + segTableOff + 10, 0x10, true);
	view.setUint16(neOffset + segTableOff + 12, NeSegmentFlag.DATA | NeSegmentFlag.PRELOAD, true);
	view.setUint16(neOffset + segTableOff + 14, 0x100, true);

	// Resource table at neOffset + resTableOff.
	let rp = neOffset + resTableOff;
	view.setUint16(rp, alignShift, true);
	rp += 2;
	// Group 1: RT_BITMAP (2), 1 entry (id=101, at sector 0x30, len 1 sector = 16 bytes)
	view.setUint16(rp, 0x8000 | NeResourceTypeId.RT_BITMAP, true);
	view.setUint16(rp + 2, 1, true);
	rp += 8;
	view.setUint16(rp, 0x30, true); // rnOffset
	view.setUint16(rp + 2, 1, true); // rnLength (1 sector)
	view.setUint16(rp + 4, 0x0010, true); // flags
	view.setUint16(rp + 6, 0x8000 | 101, true); // id = 101
	rp += 12;
	// Group 2: RT_STRING (6), 1 entry (id=1, at sector 0x31, len 1 sector = 16 bytes)
	view.setUint16(rp, 0x8000 | NeResourceTypeId.RT_STRING, true);
	view.setUint16(rp + 2, 1, true);
	rp += 8;
	view.setUint16(rp, 0x31, true);
	view.setUint16(rp + 2, 1, true);
	view.setUint16(rp + 4, 0x0010, true);
	view.setUint16(rp + 6, 0x8000 | 1, true);
	rp += 12;
	view.setUint16(rp, 0, true); // terminator

	// Resource payloads.
	buf.set([0x42, 0x4d, 0x10, 0x00], 0x30 * sectorSize); // bitmap bytes
	writeLenString(buf, 0x31 * sectorSize, 'Hello Win16!');

	// Resident name table.
	let np = neOffset + resNameOff;
	np = writeLenString(buf, np, 'HELLO16');
	view.setUint16(np, 0, true);
	np += 2;
	np = writeLenString(buf, np, 'WNDPROC');
	view.setUint16(np, 1, true);
	np += 2;
	buf[np] = 0;

	// Non-resident name table.
	let nrp = nonResFileOff;
	nrp = writeLenString(buf, nrp, 'vibeOS Win16 Test App');
	view.setUint16(nrp, 0, true);
	nrp += 2;
	buf[nrp] = 0;

	// Imported names table.
	const impBase = neOffset + impNamesOff;
	buf[impBase] = 0;
	const offKernel = 1;
	const offUser = writeLenString(buf, impBase + offKernel, 'KERNEL') - impBase;
	const offGdi = writeLenString(buf, impBase + offUser, 'GDI') - impBase;
	const offMsgBox = writeLenString(buf, impBase + offGdi, 'USER') - impBase;
	writeLenString(buf, impBase + offMsgBox, 'MessageBox');

	// Module reference table (1=KERNEL, 2=GDI, 3=USER).
	view.setUint16(neOffset + modRefOff + 0, offKernel, true);
	view.setUint16(neOffset + modRefOff + 2, offGdi, true);
	view.setUint16(neOffset + modRefOff + 4, offMsgBox - 5, true); // USER is at offGdi + 4
	// Correct offsets cleanly:
	const impKernel = 1;
	const p1 = writeLenString(buf, impBase + impKernel, 'KERNEL');
	const impUser = p1 - impBase;
	const p2 = writeLenString(buf, p1, 'USER');
	const impGdi = p2 - impBase;
	const p3 = writeLenString(buf, p2, 'GDI');
	const impProcMsgBox = p3 - impBase;
	writeLenString(buf, p3, 'MessageBox');
	view.setUint16(neOffset + modRefOff + 0, impKernel, true);
	view.setUint16(neOffset + modRefOff + 2, impUser, true);
	view.setUint16(neOffset + modRefOff + 4, impGdi, true);

	// Entry table: 1 fixed entry in seg 1 @ 0x0010, then 1 movable entry in seg 1 @ 0x0018.
	let ep = neOffset + entryTableOff;
	buf[ep++] = 1; // count = 1
	buf[ep++] = 1; // fixed seg 1
	buf[ep++] = 0x03; // exported + shared data
	view.setUint16(ep, 0x0010, true);
	ep += 2;
	buf[ep++] = 1; // count = 1
	buf[ep++] = 0xff; // movable
	buf[ep++] = 0x03;
	buf[ep++] = 0xcd;
	buf[ep++] = 0x3f;
	buf[ep++] = 1; // seg 1
	view.setUint16(ep, 0x0018, true);
	ep += 2;
	buf[ep++] = 0; // end

	// Segment 1 raw code bytes: put 0xffff chain terminators at offsets 0x00, 0x08, 0x10.
	view.setUint16(seg1FileOff + 0x00, 0xffff, true);
	view.setUint16(seg1FileOff + 0x08, 0xffff, true);
	view.setUint16(seg1FileOff + 0x10, 0xffff, true);

	// Segment 1 relocations immediately after seg1Len (at 0x220).
	let relPos = seg1FileOff + seg1Len;
	view.setUint16(relPos, 3, true); // 3 relocations
	relPos += 2;
	// Reloc 0: INTERNALREF POINTER32 to seg 2 offset 0x0004, patch at offset 0x00.
	buf[relPos] = NeRelocSourceType.POINTER32;
	buf[relPos + 1] = NeRelocTargetType.INTERNALREF;
	view.setUint16(relPos + 2, 0x0000, true);
	view.setUint16(relPos + 4, 2, true); // seg 2
	view.setUint16(relPos + 6, 0x0004, true);
	relPos += 8;
	// Reloc 1: IMPORTORDINAL POINTER32 to KERNEL!#135 (GetVersion), patch at offset 0x08.
	buf[relPos] = NeRelocSourceType.POINTER32;
	buf[relPos + 1] = NeRelocTargetType.IMPORTORDINAL;
	view.setUint16(relPos + 2, 0x0008, true);
	view.setUint16(relPos + 4, 1, true); // module 1 = KERNEL
	view.setUint16(relPos + 6, 135, true); // GetVersion
	relPos += 8;
	// Reloc 2: IMPORTNAME POINTER32 to USER!MessageBox, patch at offset 0x10.
	buf[relPos] = NeRelocSourceType.POINTER32;
	buf[relPos + 1] = NeRelocTargetType.IMPORTNAME;
	view.setUint16(relPos + 2, 0x0010, true);
	view.setUint16(relPos + 4, 2, true); // module 2 = USER
	view.setUint16(relPos + 6, impProcMsgBox, true);

	// Segment 2 data payload.
	buf.set([0xde, 0xad, 0xbe, 0xef], seg2FileOff + 4);

	return buf;
}

test('neLoader parses synthetic 16-bit NE executable (segments, relocations, entries, names, resources)', () => {
	const raw = buildSyntheticNeBinary();
	assert.equal(isNeBinary(raw), true);
	assert.equal(isNeBinary(new Uint8Array(16)), false);

	const img = parseNeImage(raw);
	assert.equal(img.moduleName, 'HELLO16');
	assert.equal(img.description, 'vibeOS Win16 Test App');
	assert.equal(img.header.isDll, false);
	assert.equal(img.header.targetOs, NeTargetOs.WINDOWS);
	assert.equal(img.header.expectedWindowsVersionMajor, 3);
	assert.equal(img.header.expectedWindowsVersionMinor, 10);
	assert.deepEqual(img.moduleRefs, ['KERNEL', 'USER', 'GDI']);

	assert.equal(img.segments.length, 2);
	assert.equal(img.segments[0].isData, false);
	assert.equal(img.segments[0].relocations.length, 3);
	assert.equal(img.segments[0].relocations[0].targetType, NeRelocTargetType.INTERNALREF);
	assert.equal(img.segments[0].relocations[1].moduleName, 'KERNEL');
	assert.equal(img.segments[0].relocations[1].ordinal, 135);
	assert.equal(img.segments[0].relocations[2].moduleName, 'USER');
	assert.equal(img.segments[0].relocations[2].procName, 'MessageBox');

	assert.equal(img.entries.length, 2);
	assert.equal(img.entries[0].kind, 'fixed');
	assert.equal(img.entries[0].ordinal, 1);
	assert.equal(img.entries[1].kind, 'movable');
	assert.equal(img.entries[1].ordinal, 2);

	assert.equal(img.resources.length, 2);
	assert.equal(img.resources[0].typeName, 'RT_BITMAP');
	assert.equal(img.resources[0].entries[0].id, 101);
	assert.equal(img.resources[0].entries[0].data[0], 0x42);
	assert.equal(img.resources[1].typeName, 'RT_STRING');
	assert.equal(img.resources[1].entries[0].id, 1);

	assert.throws(() => parseNeImage(new Uint8Array(32)), NeParseError);
});

test('loadNeImage resolves imports into Win16Kernel thunks and dispatches them natively', () => {
	const raw = buildSyntheticNeBinary();
	const img = parseNeImage(raw);
	const kernel = new Win16Kernel({ width: 640, height: 480 });

	const loaded = loadNeImage(img, kernel.createImportResolver());
	assert.equal(loaded.unresolvedImports.length, 0);
	assert.equal(loaded.appliedRelocations, 3);
	assert.equal(loaded.segments.length, 2);

	const codeView = new DataView(loaded.segments[0].memory.buffer);
	// Offset 0x00 was patched with internal far pointer to seg 2:0x0004.
	assert.equal(codeView.getUint16(0x00, true), 0x0004);
	assert.equal(codeView.getUint16(0x02, true), loaded.segments[1].selector);

	// Offset 0x08 was patched with KERNEL!#135 (GetVersion) thunk.
	const verOff = codeView.getUint16(0x08, true);
	const verSel = codeView.getUint16(0x0a, true);
	const verRes = kernel.dispatchThunk(verSel, verOff);
	assert.equal(verRes.handled, true);
	assert.equal(verRes.procName, 'GetVersion');
	assert.equal(verRes.returnValue, 0x0a03);

	// Offset 0x10 was patched with USER!MessageBox thunk.
	const mbOff = codeView.getUint16(0x10, true);
	const mbSel = codeView.getUint16(0x12, true);
	const mbRes = kernel.dispatchThunk(mbSel, mbOff, [0, 'Hello from NE!', 'Test', 0]);
	assert.equal(mbRes.handled, true);
	assert.equal(mbRes.procName, 'MessageBox');
	assert.equal(mbRes.returnValue, 1);
	assert.equal(kernel.messageBoxes.length, 1);
	assert.equal(kernel.messageBoxes[0].text, 'Hello from NE!');
});

test('Win16 USER, GDI, DISPLAY, MOUSE, KEYBOARD, and SYSTEM HLE ordinal dispatch', () => {
	const cursorMoves = [];
	const mouseCallbacks = [];
	const kernel = new Win16Kernel({
		width: 320,
		height: 200,
		onCursorMove: (x, y) => cursorMoves.push([x, y]),
		onMouseEventProc: (flags, x, y, buttons) => mouseCallbacks.push({ flags, x, y, buttons }),
	});

	// DISPLAY!Enable + Inquire + SetCursor + MoveCursor.
	const dispInfo = kernel.dispatchOrdinal('DISPLAY', 5).returnValue;
	assert.equal(dispInfo.dpHorzRes, 320);
	assert.equal(dispInfo.dpVertRes, 200);
	assert.equal(kernel.displayEnabled, true);
	assert.deepEqual(kernel.dispatchOrdinal('DISPLAY', 101).returnValue, { dpXRate: 1, dpYRate: 1 });
	kernel.dispatchOrdinal('DISPLAY', 102, [7]);
	assert.equal(kernel.currentCursor, 7);
	kernel.dispatchOrdinal('DISPLAY', 103, [120, 80]);
	assert.deepEqual(kernel.dispatchOrdinal('USER', 17).returnValue, { x: 120, y: 80 });

	// MOUSE!Inquire (relative=0 for 1:1 host pointer) + Enable + MouseGetIntVect.
	const mouseInfo = kernel.dispatchOrdinal('MOUSE', 1).returnValue;
	assert.equal(mouseInfo.msExist, 1);
	assert.equal(mouseInfo.msRelative, 0);
	kernel.dispatchOrdinal('MOUSE', 2, [0x1234]);
	assert.equal(kernel.dispatchOrdinal('MOUSE', 4).returnValue, 0xffff);

	// RegisterClass + CreateWindow + ShowWindow + UpdateWindow.
	assert.equal(kernel.dispatchOrdinal('USER', 57, [{ className: 'Demo16', wndProc: 0x1000 }]).returnValue, 1);
	const hwnd = kernel.dispatchOrdinal('USER', 41, ['Demo16', 'Win16 Window', 0x10000000, 10, 10, 100, 80, 0]).returnValue;
	assert.ok(hwnd > 0);
	kernel.dispatchOrdinal('USER', 42, [hwnd, 1]);
	kernel.dispatchOrdinal('USER', 124, [hwnd]);

	// Inject 1:1 host pointer event via USER!mouse_event.
	kernel.dispatchOrdinal('USER', 299, [MouseEventFlag.MOUSEEVENTF_MOVE | MouseEventFlag.MOUSEEVENTF_ABSOLUTE, 50, 40, 1]);
	assert.deepEqual(kernel.dispatchOrdinal('USER', 17).returnValue, { x: 50, y: 40 });
	assert.equal(mouseCallbacks.length, 1);
	assert.ok(cursorMoves.length >= 2);

	// Paint via BeginPaint + GDI Rectangle/MoveTo/LineTo/TextOut/BitBlt + DISPLAY!Output.
	const ps = kernel.dispatchOrdinal('USER', 39, [hwnd]).returnValue;
	assert.ok(ps && ps.hdc > 0);
	const redBrush = kernel.dispatchOrdinal('GDI', 66, [0x000000ff]).returnValue;
	const greenPen = kernel.dispatchOrdinal('GDI', 61, [0, 1, 0x0000ff00]).returnValue;
	kernel.dispatchOrdinal('GDI', 45, [ps.hdc, redBrush]);
	kernel.dispatchOrdinal('GDI', 45, [ps.hdc, greenPen]);
	kernel.dispatchOrdinal('GDI', 27, [ps.hdc, 0, 0, 20, 20]); // Rectangle at window (10..30, 10..30)
	assert.equal(kernel.getPixel(15, 15), 0x000000ff);
	assert.equal(kernel.getPixel(10, 10), 0x0000ff00);

	kernel.dispatchOrdinal('GDI', 20, [ps.hdc, 0, 25]); // MoveTo
	kernel.dispatchOrdinal('GDI', 19, [ps.hdc, 10, 25]); // LineTo
	assert.equal(kernel.getPixel(15, 35), 0x0000ff00);

	kernel.dispatchOrdinal('GDI', 33, [ps.hdc, 5, 40, 'Win16 GDI']); // TextOut
	assert.equal(kernel.textLog[0].text, 'Win16 GDI');

	// DISPLAY!Output rectangle directly onto framebuffer.
	kernel.dispatchOrdinal('DISPLAY', 8, [
		DisplayOutputStyle.OS_RECTANGLE,
		[{ x: 200, y: 100 }, { x: 220, y: 120 }],
		0x00ff0000,
	]);
	assert.equal(kernel.getPixel(210, 110), 0x00ff0000);

	// DISPLAY!BitBlt copies blue square to (240, 100).
	kernel.dispatchOrdinal('DISPLAY', 1, [240, 100, 20, 20, 200, 100]);
	assert.equal(kernel.getPixel(250, 110), 0x00ff0000);

	// Stock object + EndPaint + Message loop (TranslateMessage -> WM_CHAR).
	assert.ok(kernel.dispatchOrdinal('GDI', 87, [Win16StockObject.WHITE_BRUSH]).returnValue > 0);
	kernel.dispatchOrdinal('USER', 40, [hwnd]);

	kernel.dispatchOrdinal('USER', 110, [hwnd, Win16Msg.WM_KEYDOWN, 0x41, 1]);
	const keyMsg = { hwnd, message: Win16Msg.WM_KEYDOWN, wParam: 0x41, lParam: 1, time: 0, pt: { x: 0, y: 0 } };
	assert.equal(kernel.dispatchOrdinal('USER', 113, [keyMsg]).returnValue, 1);

	// KEYBOARD + SYSTEM ordinals.
	assert.equal(kernel.dispatchOrdinal('KEYBOARD', 130, [0]).returnValue, 4);
	assert.equal(kernel.dispatchOrdinal('KEYBOARD', 4, [0x42]).returnValue, 'B');
	const timerId = kernel.dispatchOrdinal('SYSTEM', 2, [55, 0x2000]).returnValue;
	assert.ok(timerId > 0);
	assert.equal(kernel.dispatchOrdinal('SYSTEM', 3, [timerId]).returnValue, 0);
});

test('neLoader resource parsers decode strings, menus, dialogs, and accelerators', () => {
	const raw = buildSyntheticNeBinary();
	const img = parseNeImage(raw);
	assert.equal(loadNeStringResource(img, 0), 'Hello Win16!');
	assert.ok(findNeResource(img, NeResourceTypeId.RT_BITMAP, 101));

	// Synthetic 16-bit RT_MENU: popup "&File" with item "E&xit" (id=100).
	const menuBytes = new Uint8Array([
		0x00, 0x00, 0x00, 0x00, // version=0, headerSize=0
		0x90, 0x00, // MF_POPUP | MF_END
		0x26, 0x46, 0x69, 0x6c, 0x65, 0x00, // "&File\0"
		0x80, 0x00, // MF_END
		0x64, 0x00, // id=100
		0x45, 0x26, 0x78, 0x69, 0x74, 0x00, // "E&xit\0"
	]);
	const menu = parseNeMenuResource(menuBytes);
	assert.equal(menu.length, 1);
	assert.equal(menu[0].text, '&File');
	assert.equal(menu[0].children?.length, 1);
	assert.equal(menu[0].children?.[0].id, 100);
	assert.equal(menu[0].children?.[0].text, 'E&xit');

	// Synthetic 16-bit RT_DIALOG with 1 BUTTON child.
	const dlg = new Uint8Array(64);
	const dv = new DataView(dlg.buffer);
	dv.setUint32(0, 0x10c80000, true); // style
	dlg[4] = 1; // 1 item
	dv.setInt16(5, 10, true);
	dv.setInt16(7, 10, true);
	dv.setInt16(9, 100, true);
	dv.setInt16(11, 50, true);
	dlg[13] = 0; // no menu
	dlg[14] = 0; // default class
	dlg.set([0x54, 0x65, 0x73, 0x74, 0x00], 15); // "Test\0"
	let p = 20;
	dv.setInt16(p + 0, 5, true);
	dv.setInt16(p + 2, 5, true);
	dv.setInt16(p + 4, 40, true);
	dv.setInt16(p + 6, 14, true);
	dv.setUint16(p + 8, 1, true); // IDOK
	dv.setUint32(p + 10, 0x50010001, true);
	p += 14;
	dlg[p++] = 0x80; // BUTTON
	dlg.set([0x4f, 0x4b, 0x00], p); // "OK\0"
	p += 3;
	dlg[p++] = 0; // extraLen
	const parsedDlg = parseNeDialogResource(dlg.slice(0, p));
	assert.ok(parsedDlg);
	assert.equal(parsedDlg.caption, 'Test');
	assert.equal(parsedDlg.items.length, 1);
	assert.equal(parsedDlg.items[0].className, 'BUTTON');
	assert.equal(parsedDlg.items[0].text, 'OK');

	// Synthetic 16-bit RT_ACCELERATOR.
	const acc = parseNeAcceleratorResource(new Uint8Array([0x81, 0x41, 0x00, 0x0a, 0x00]));
	assert.equal(acc.length, 1);
	assert.equal(acc[0].key, 0x41);
	assert.equal(acc[0].cmd, 10);
});

test('Win16 ordinal tables map standard KERNEL, USER, GDI, KEYBOARD, SHELL, and COMMDLG ordinals', () => {
	assert.equal(resolveWin16OrdinalName('KERNEL', 91), 'InitTask');
	assert.equal(resolveWin16OrdinalName('KERNEL', 30), 'WaitEvent');
	assert.equal(resolveWin16OrdinalName('KERNEL', 88), 'lstrcpy');
	assert.equal(resolveWin16OrdinalName('KERNEL', 90), 'lstrlen');
	assert.equal(resolveWin16OrdinalName('KERNEL', 102), 'Dos3Call');
	assert.equal(resolveWin16OrdinalName('USER', 5), 'InitApp');
	assert.equal(resolveWin16OrdinalName('USER', 41), 'CreateWindow');
	assert.equal(resolveWin16OrdinalName('USER', 57), 'RegisterClass');
	assert.equal(resolveWin16OrdinalName('USER', 64), 'SetScrollRange');
	assert.equal(resolveWin16OrdinalName('USER', 108), 'GetMessage');
	assert.equal(resolveWin16OrdinalName('USER', 420), '_wsprintf');
	assert.equal(resolveWin16OrdinalName('GDI', 33), 'TextOut');
	assert.equal(resolveWin16OrdinalName('GDI', 80), 'GetDeviceCaps');
	assert.equal(resolveWin16OrdinalName('GDI', 128), 'MulDiv');
	assert.equal(resolveWin16OrdinalName('KEYBOARD', 5), 'AnsiToOem');
	assert.equal(resolveWin16OrdinalName('SHELL', 22), 'ShellAbout');
	assert.equal(resolveWin16OrdinalName('COMMDLG', 1), 'GetOpenFileName');
});

test('Win16NeRunner executes a 16-bit NE app in protected mode, creates a window, paints GDI pixels, and exits cleanly', () => {
	// Build a minimal real 16-bit x86 NE binary that:
	// 1. Calls KERNEL!InitTask (#91), USER!InitApp (#5)
	// 2. Registers a window class with a 16-bit WndProc (at seg1:0x0080)
	// 3. Calls USER!CreateWindow (#41), ShowWindow (#42), UpdateWindow (#124)
	// 4. Enters USER!GetMessage (#108) -> DispatchMessage (#114) loop
	// 5. WndProc handles WM_PAINT (0x000F) with BeginPaint + GDI!Rectangle + EndPaint,
	//    and WM_CLOSE (0x0010) with PostQuitMessage(0), else DefWindowProc.
	const alignShift = 4;
	const sectorSize = 1 << alignShift;
	const buf = new Uint8Array(2048);
	const view = new DataView(buf.buffer);

	// MZ header
	view.setUint16(0x00, 0x5a4d, true);
	const neOffset = 0x0080;
	view.setUint32(0x3c, neOffset, true);

	const segTableOff = 0x40;
	const resTableOff = 0x50;
	const resNameOff = 0x52;
	const modRefOff = 0x64;
	const impNamesOff = 0x6c;
	const entryTableOff = 0x88;

	// NE header
	view.setUint16(neOffset + 0x00, 0x454e, true);
	buf[neOffset + 0x0c] = 0x02;
	buf[neOffset + 0x0d] = 0x02;
	view.setUint16(neOffset + 0x0e, 2, true); // DGROUP = seg 2
	view.setUint16(neOffset + 0x10, 0x0400, true); // heap
	view.setUint16(neOffset + 0x12, 0x0800, true); // stack
	view.setUint16(neOffset + 0x14, 0x0000, true); // IP = 0
	view.setUint16(neOffset + 0x16, 1, true); // CS = seg 1
	view.setUint16(neOffset + 0x18, 0x0000, true); // SP = 0 (auto in DGROUP)
	view.setUint16(neOffset + 0x1a, 2, true); // SS = seg 2
	view.setUint16(neOffset + 0x1c, 2, true); // 2 segments
	view.setUint16(neOffset + 0x1e, 3, true); // 3 module refs
	view.setUint16(neOffset + 0x22, segTableOff, true);
	view.setUint16(neOffset + 0x24, resTableOff, true);
	view.setUint16(neOffset + 0x26, resNameOff, true);
	view.setUint16(neOffset + 0x28, modRefOff, true);
	view.setUint16(neOffset + 0x2a, impNamesOff, true);
	view.setUint16(neOffset + 0x32, alignShift, true);
	buf[neOffset + 0x36] = NeTargetOs.WINDOWS;
	buf[neOffset + 0x3e] = 10;
	buf[neOffset + 0x3f] = 3;

	// Resident name table
	let np = neOffset + resNameOff;
	np = writeLenString(buf, np, 'MINI16');
	view.setUint16(np, 0, true);
	buf[np + 2] = 0;

	// Imported names: 1=KERNEL, 2=USER, 3=GDI
	const impBase = neOffset + impNamesOff;
	buf[impBase] = 0;
	const offK = 1;
	const p1 = writeLenString(buf, impBase + offK, 'KERNEL');
	const offU = p1 - impBase;
	const p2 = writeLenString(buf, p1, 'USER');
	const offG = p2 - impBase;
	writeLenString(buf, p2, 'GDI');
	view.setUint16(neOffset + modRefOff + 0, offK, true);
	view.setUint16(neOffset + modRefOff + 2, offU, true);
	view.setUint16(neOffset + modRefOff + 4, offG, true);

	// Build segment 1 (CODE) + relocations
	const code = [];
	const relocs = [];
	const emit = (...bytes) => {
		for (const b of bytes) code.push(b & 0xff);
	};
	const emit16 = (v) => emit(v & 0xff, (v >>> 8) & 0xff);
	const emitFarCallImport = (modIdx, ord) => {
		emit(0x9a); // CALL FAR ptr16:16
		const patchOff = code.length;
		emit16(0xffff);
		emit16(0x0000);
		relocs.push({
			sourceType: NeRelocSourceType.POINTER32,
			flags: NeRelocTargetType.IMPORTORDINAL,
			offset: patchOff,
			field1: modIdx,
			field2: ord,
		});
	};

	// --- Entry point at 0x0000 ---
	// CALL KERNEL!InitTask (#91) -> DI = hInstance
	emitFarCallImport(1, 91);
	// PUSH DI; CALL USER!InitApp (#5)
	emit(0x57);
	emitFarCallImport(2, 5);

	// Fill WNDCLASS at DS:0x0020 (26 bytes):
	// [0x22..0x25] = lpfnWndProc (seg1 : 0x0090)
	emit(0xc7, 0x06); emit16(0x0022); emit16(0x0090); // mov word [0x22], 0x0090
	emit(0x8c, 0x0e); emit16(0x0024); // mov [0x24], cs
	// [0x2a] = hInstance (di)
	emit(0x89, 0x3e); emit16(0x002a);
	// [0x36..0x39] = lpszClassName = DS:0x0060 ("Mini16")
	emit(0xc7, 0x06); emit16(0x0036); emit16(0x0060);
	emit(0x8c, 0x1e); emit16(0x0038); // mov [0x38], ds
	// RegisterClass(DS:0x0020)
	emit(0x1e); // push ds
	emit(0x68); emit16(0x0020); // push 0x0020
	emitFarCallImport(2, 57);

	// CreateWindow("Mini16", "Win16 Native", WS_OVERLAPPEDWINDOW|WS_VISIBLE, 10, 10, 200, 140, 0, 0, hInst, 0)
	emit(0x1e, 0x68); emit16(0x0060); // lpClassName = DS:0x0060
	emit(0x1e, 0x68); emit16(0x0070); // lpWindowName = DS:0x0070
	emit(0x68); emit16(0x10cf); emit(0x68); emit16(0x0000); // dwStyle = 0x10CF0000
	emit(0x6a, 10, 0x6a, 10); // x=10, y=10
	emit(0x68); emit16(200); emit(0x68); emit16(140); // w=200, h=140
	emit(0x6a, 0, 0x6a, 0, 0x57, 0x6a, 0, 0x6a, 0); // parent=0, menu=0, hInst=DI, lpParam=0
	emitFarCallImport(2, 41);
	emit(0x89, 0xc6); // mov si, ax (hwnd)

	// ShowWindow(hwnd, 1)
	emit(0x56, 0x6a, 1);
	emitFarCallImport(2, 42);
	// UpdateWindow(hwnd)
	emit(0x56);
	emitFarCallImport(2, 124);

	// Message loop: while (GetMessage(DS:0x0090, 0, 0, 0)) DispatchMessage(DS:0x0090)
	const loopTop = code.length;
	emit(0x1e, 0x68); emit16(0x0090); // lpMsg = DS:0x0090
	emit(0x6a, 0, 0x6a, 0, 0x6a, 0);
	emitFarCallImport(2, 108); // GetMessage
	emit(0x09, 0xc0); // or ax, ax
	const jzExitPos = code.length;
	emit(0x74, 0x00); // jz exit
	emit(0x1e, 0x68); emit16(0x0090);
	emitFarCallImport(2, 114); // DispatchMessage
	const jmpBackRel = loopTop - (code.length + 2);
	emit(0xeb, jmpBackRel & 0xff);
	const exitLabel = code.length;
	code[jzExitPos + 1] = (exitLabel - (jzExitPos + 2)) & 0xff;
	// INT 21h AH=4Ch (exit)
	emit(0xb8); emit16(0x4c00);
	emit(0xcd, 0x21);

	// Pad up to WndProc at 0x0090
	while (code.length < 0x0090) emit(0x90);

	// --- WndProc(hwnd [bp+14], msg [bp+12], wParam [bp+10], lParam [bp+6]) ---
	emit(0x55, 0x89, 0xe5); // push bp; mov bp, sp
	// cmp word [bp+12], 0x000F (WM_PAINT)
	emit(0x83, 0x7e, 12, 0x0f);
	const jneClosePos = code.length;
	emit(0x75, 0x00); // jne check_close
	// BeginPaint(hwnd, DS:0x00B0)
	emit(0xff, 0x76, 14);
	emit(0x1e, 0x68); emit16(0x00b0);
	emitFarCallImport(2, 39);
	// GDI!Rectangle(hdc=ax, 10, 10, 90, 60)
	emit(0x50, 0x6a, 10, 0x6a, 10, 0x6a, 90, 0x6a, 60);
	emitFarCallImport(3, 27);
	// EndPaint(hwnd, DS:0x00B0)
	emit(0xff, 0x76, 14);
	emit(0x1e, 0x68); emit16(0x00b0);
	emitFarCallImport(2, 40);
	emit(0x31, 0xc0, 0x31, 0xd2); // xor ax, ax; xor dx, dx
	emit(0x5d, 0xca); emit16(10); // pop bp; retf 10

	// check_close:
	const checkClose = code.length;
	code[jneClosePos + 1] = (checkClose - (jneClosePos + 2)) & 0xff;
	emit(0x83, 0x7e, 12, 0x10); // cmp word [bp+12], 0x0010 (WM_CLOSE)
	const jneDefPos = code.length;
	emit(0x75, 0x00);
	emit(0x6a, 0);
	emitFarCallImport(2, 6); // PostQuitMessage(0)
	emit(0x31, 0xc0, 0x31, 0xd2);
	emit(0x5d, 0xca); emit16(10);

	// default: DefWindowProc(hwnd, msg, wParam, lParam)
	const defLabel = code.length;
	code[jneDefPos + 1] = (defLabel - (jneDefPos + 2)) & 0xff;
	emit(0xff, 0x76, 14); // hwnd
	emit(0xff, 0x76, 12); // msg
	emit(0xff, 0x76, 10); // wParam
	emit(0xff, 0x76, 8); // hi(lParam)
	emit(0xff, 0x76, 6); // lo(lParam)
	emitFarCallImport(2, 107);
	emit(0x5d, 0xca); emit16(10);

	const seg1Sector = 0x20;
	const seg1FileOff = seg1Sector * sectorSize;
	const seg1Len = code.length;
	buf.set(code, seg1FileOff);

	// Write relocations immediately after seg1 data
	let rpos = seg1FileOff + seg1Len;
	view.setUint16(rpos, relocs.length, true);
	rpos += 2;
	for (const r of relocs) {
		buf[rpos + 0] = r.sourceType;
		buf[rpos + 1] = r.flags;
		view.setUint16(rpos + 2, r.offset, true);
		view.setUint16(rpos + 4, r.field1, true);
		view.setUint16(rpos + 6, r.field2, true);
		rpos += 8;
	}

	// Segment 2 (DATA) at sector 0x50
	const seg2Sector = 0x50;
	const seg2FileOff = seg2Sector * sectorSize;
	const writeC = (off, str) => {
		for (let i = 0; i < str.length; i++) buf[seg2FileOff + off + i] = str.charCodeAt(i);
		buf[seg2FileOff + off + str.length] = 0;
	};
	writeC(0x0060, 'Mini16');
	writeC(0x0070, 'Win16 Native');

	// Segment table entries
	view.setUint16(neOffset + segTableOff + 0, seg1Sector, true);
	view.setUint16(neOffset + segTableOff + 2, seg1Len, true);
	view.setUint16(neOffset + segTableOff + 4, NeSegmentFlag.PRELOAD | NeSegmentFlag.RELOCINFO, true);
	view.setUint16(neOffset + segTableOff + 6, Math.max(seg1Len, 0x200), true);

	view.setUint16(neOffset + segTableOff + 8, seg2Sector, true);
	view.setUint16(neOffset + segTableOff + 10, 0x0100, true);
	view.setUint16(neOffset + segTableOff + 12, NeSegmentFlag.DATA | NeSegmentFlag.PRELOAD, true);
	view.setUint16(neOffset + segTableOff + 14, 0x0200, true);

	// Run in Win16NeRunner!
	let paintedPixels = 0;
	let treeEvents = 0;
	const runner = new Win16NeRunner(buf, {
		exeName: 'MINI16.EXE',
		onWorkerMessage: (msg) => {
			if (msg.type === 'window-tree') treeEvents++;
			if (msg.type === 'framebuffer') {
				const u8 = new Uint8Array(msg.rgba);
				for (let i = 0; i < u8.length; i += 4) {
					if (u8[i] !== 255 || u8[i + 1] !== 255 || u8[i + 2] !== 255) paintedPixels++;
				}
			}
		},
	});

	const step1 = runner.stepFrame(50_000);
	assert.equal(step1.exited, false);
	assert.equal(step1.waitingForMessage, true);
	assert.ok(treeEvents >= 1);
	assert.ok(paintedPixels > 0, `expected GDI Rectangle to paint non-white pixels, got ${paintedPixels}`);

	const tree = runner.getWindowTreeSnapshot();
	assert.equal(tree.windows.length, 1);
	assert.equal(tree.windows[0].className, 'Mini16');
	assert.equal(tree.windows[0].text, 'Win16 Native');
	assert.equal(tree.windows[0].visible, true);

	// Send close-window and verify clean exit!
	runner.handleHostMessage({ type: 'close-window', hwnd: tree.windows[0].hwnd });
	const step2 = runner.stepFrame(50_000);
	assert.equal(step2.exited, true);
	assert.equal(step2.exitCode, 0);
});

test('parseNeMenuResource decodes Windows 2.0 headerless 8-bit-flag menu resources', () => {
	// Windows 2.0 RT_MENU format: no 4-byte header, 1-byte item flags, 2-byte id for non-popups.
	const bytes = [];
	const pushStr = (s) => {
		for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
		bytes.push(0);
	};
	// Popup "&File" (0x10 = MF_POPUP)
	bytes.push(0x10);
	pushStr('&File');
	// Item "&New" id=0x1001
	bytes.push(0x00, 0x01, 0x10);
	pushStr('&New');
	// Separator (flags=0, id=0, text="")
	bytes.push(0x00, 0x00, 0x00, 0x00);
	// Last item "E&xit" id=0x1008 (0x80 = MF_END)
	bytes.push(0x80, 0x08, 0x10);
	pushStr('E&xit');
	// Last top-level popup "&Edit" (0x90 = MF_POPUP | MF_END)
	bytes.push(0x90);
	pushStr('&Edit');
	// Single item "&Undo" id=0x2001 (0x80 = MF_END)
	bytes.push(0x80, 0x01, 0x20);
	pushStr('&Undo');

	const items = parseNeMenuResource(new Uint8Array(bytes));
	assert.equal(items.length, 2);
	assert.equal(items[0].text, '&File');
	assert.equal(items[0].children?.length, 3);
	assert.equal(items[0].children[0].id, 0x1001);
	assert.equal(items[0].children[0].text, '&New');
	assert.equal((items[0].children[1].flags & 0x0800) !== 0, true);
	assert.equal(items[0].children[2].id, 0x1008);
	assert.equal(items[0].children[2].text, 'E&xit');
	assert.equal(items[1].text, '&Edit');
	assert.equal(items[1].children?.length, 1);
	assert.equal(items[1].children[0].id, 0x2001);
});

test('Win16 HLE supports Win 2.0 WRITE.EXE primitives: indirect LMEM_MOVEABLE handles, temp files, EnumFonts, and ordinals', () => {
	// Verify newly added Win 2.0 / 3.1 ordinal mappings
	assert.equal(resolveWin16OrdinalName('KERNEL', 55), 'Catch');
	assert.equal(resolveWin16OrdinalName('KERNEL', 56), 'Throw');
	assert.equal(resolveWin16OrdinalName('KERNEL', 310), 'LocalHandleDelta');
	assert.equal(resolveWin16OrdinalName('USER', 17), 'GetCursorPos');
	assert.equal(resolveWin16OrdinalName('USER', 147), 'SetClipboardViewer');
	assert.equal(resolveWin16OrdinalName('USER', 169), 'GetCaretBlinkTime');
	assert.equal(resolveWin16OrdinalName('GDI', 70), 'EnumFonts');
	assert.equal(resolveWin16OrdinalName('GDI', 79), 'GetDCOrg');
	assert.equal(resolveWin16OrdinalName('GDI', 350), 'GetCharWidth');
	assert.equal(resolveWin16OrdinalName('GDI', 442), 'CreateDIBitmap');

	// Build a minimal NE image and exercise LocalAlloc(LMEM_MOVEABLE), LocalReAlloc,
	// GetTempFileName + OpenFile + _lwrite/_lread, and GetModuleHandle/GetProcAddress.
	const neBuf = buildSyntheticNeBinary();
	const runner = new Win16NeRunner(neBuf, { exeName: 'WRITE.EXE' });
	const hle = runner.hle;
	const ss = runner.cpu.ss;
	const dgroup = hle.dgroupSelector;

	const callApi = (mod, name, argsWords) => {
		const totalBytes = argsWords.length * 2;
		const argBase = (runner.cpu.sp - totalBytes - 0x40) & 0xffff;
		for (let i = 0; i < argsWords.length; i++) {
			// Push Pascal order: first arg at highest offset
			hle.mem.writeU16(ss, (argBase + totalBytes - (i + 1) * 2) & 0xffff, argsWords[i] & 0xffff);
		}
		return hle.dispatchApi(mod, name, ss, argBase, runner.cpu.cs, runner.cpu.eip, (argBase - 4) & 0xffff);
	};

	// 1. LMEM_MOVEABLE indirect handle: *(WORD*)hMem == dataOff and (hMem & 2) != 0
	const allocRes = callApi('KERNEL', 'LocalAlloc', [0x0042, 32]);
	const hMem = allocRes.retVal;
	assert.ok(hMem !== 0);
	assert.equal(hMem & 2, 2, 'LMEM_MOVEABLE handle must have bit 1 set');
	const dataOff = hle.mem.readU16(dgroup, hMem);
	assert.ok(dataOff > 0 && (dataOff & 3) === 0, 'indirect pointer *(WORD*)hMem must point to 4-byte-aligned block');
	assert.equal(callApi('KERNEL', 'LocalLock', [hMem]).retVal, dataOff);

	// Write sentinel bytes through indirect pointer, then allocate another block and LocalReAlloc hMem
	hle.mem.writeU16(dgroup, dataOff, 0x1234);
	callApi('KERNEL', 'LocalAlloc', [0x0040, 16]); // force hMem to move on realloc
	const reallocRes = callApi('KERNEL', 'LocalReAlloc', [hMem, 128, 0x0042]);
	assert.equal(reallocRes.retVal, hMem, 'LocalReAlloc on LMEM_MOVEABLE must preserve handle');
	const newDataOff = hle.mem.readU16(dgroup, hMem);
	assert.notEqual(newDataOff, dataOff);
	assert.equal(hle.mem.readU16(dgroup, newDataOff), 0x1234, 'data must be preserved across LocalReAlloc');

	// 2. GetTempFileName + OpenFile(OF_READWRITE) + _lwrite + _llseek + _lread
	const scratch = hle.mem.allocBlock(512, false).selector;
	hle.mem.writeCString(scratch, 0x0000, 'WRI', 16);
	const tmpRes = callApi('KERNEL', 'GetTempFileName', [0x0043, scratch, 0x0000, 0, scratch, 0x0020]);
	assert.ok(tmpRes.retVal >= 1);
	const tmpPath = hle.mem.readCString(scratch, 0x0020);
	assert.ok(tmpPath.includes('~WRI') && tmpPath.endsWith('.TMP'));

	const openRes = callApi('KERNEL', 'OpenFile', [scratch, 0x0020, scratch, 0x0080, 0x0002]);
	const fd = openRes.retVal;
	assert.notEqual(fd, 0xffff, 'OpenFile on newly created temp file must succeed');
	hle.mem.writeCString(scratch, 0x0140, 'WriteOK', 16);
	assert.equal(callApi('KERNEL', '_lwrite', [fd, scratch, 0x0140, 7]).retVal, 7);
	assert.equal(callApi('KERNEL', '_llseek', [fd, 0, 0, 0]).retVal, 0);
	assert.equal(callApi('KERNEL', '_lread', [fd, scratch, 0x0160, 7]).retVal, 7);
	assert.equal(hle.mem.readFixedString(scratch, 0x0160, 7), 'WriteOK');
	assert.equal(callApi('KERNEL', '_lclose', [fd]).retVal, 0);

	// 3. GetModuleHandle("KERNEL") + GetProcAddress(hKernel, #310) -> non-zero thunk for LocalHandleDelta
	hle.mem.writeCString(scratch, 0x0180, 'KERNEL', 16);
	const hKernel = callApi('KERNEL', 'GetModuleHandle', [scratch, 0x0180]).retVal;
	assert.ok(hKernel !== 0);
	const procAddr = callApi('KERNEL', 'GetProcAddress', [hKernel, 0, 310]);
	assert.ok(procAddr.retVal !== 0, 'GetProcAddress(KERNEL, #310) must resolve to LocalHandleDelta thunk');
});

test('WASM-accelerated Win16 HLE paths match TS fallbacks bit-for-bit', async () => {
	const { readFileSync } = await import('node:fs');
	const { resolve, dirname } = await import('node:path');
	const { fileURLToPath } = await import('node:url');

	const here = dirname(fileURLToPath(import.meta.url));
	const wasmDir = resolve(here, '..', '..', '..', 'public', 'vibedos-wasm');

	const win16Loader = await import('./wasmWin16Loader.ts');
	const win31Loader = await import('../win31/wasmWin31Loader.ts');
	const win31AppsLoader = await import('../win31/wasmWin31AppsLoader.ts');
	const win31DriversLoader = await import('../win31/wasmWin31DriversLoader.ts');

	const apiTable = await import('./win16ApiTable.ts');
	const hlpFile = await import('./hlpFile.ts');
	const win16Hle = await import('./win16Hle.ts');

	// Reset loaders to test TS fallback first
	win16Loader.resetWin16WasmForTest();
	win31Loader.resetWin31WasmForTest();
	win31AppsLoader.resetWin31AppsWasmForTest();
	win31DriversLoader.resetWin31DriversWasmForTest();

	// 1. win16ApiTable ordinal resolution: TS vs vibe-win16.wasm
	const samples = [
		['KERNEL', 3],
		['KERNEL', 15],
		['KERNEL', 58],
		['KERNEL', 128],
		['USER', 1],
		['USER', 41],
		['USER', 179],
		['GDI', 33],
		['GDI', 66],
		['KEYBOARD', 5],
		['SHELL', 22],
		['COMMDLG', 1],
		['SOUND', 1],
		['SYSTEM', 6],
	];
	const tsSigs = samples.map(([m, o]) => apiTable.win16ApiByOrdinal(m, o));
	assert.equal(apiTable.win16WasmResolveOrdinalName('KERNEL', 3), null);

	await win16Loader.initWin16WasmFromBytes(readFileSync(resolve(wasmDir, 'vibe-win16.wasm')));
	for (let i = 0; i < samples.length; i++) {
		const [m, o] = samples[i];
		assert.deepEqual(apiTable.win16ApiByOrdinal(m, o), tsSigs[i], `${m}!#${o} signature parity`);
		assert.equal(
			apiTable.win16WasmResolveOrdinalName(m, o)?.toUpperCase(),
			tsSigs[i].name.toUpperCase(),
			`${m}!#${o} WASM name parity`,
		);
	}
	assert.equal(apiTable.win16WasmResolveOrdinalName('DDEML', 1), 'WEP');
	assert.equal(apiTable.win16WasmResolveOrdinalName('DDEML', 2)?.toUpperCase(), 'DDEINITIALIZE');

	// 2. GetSystemMetrics + INI read/write: TS fallback vs vibe-win31.wasm
	const neBuf = buildSyntheticNeBinary();
	const runner = new Win16NeRunner(neBuf, { exeName: 'WIN31TEST.EXE' });
	const hle = runner.hle;
	const ss = runner.cpu.ss;
	const scratch = hle.mem.allocBlock(512, false).selector;
	const callApi = (mod, name, argsWords) => {
		const totalBytes = argsWords.length * 2;
		const argBase = (runner.cpu.sp - totalBytes - 0x40) & 0xffff;
		for (let i = 0; i < argsWords.length; i++) {
			hle.mem.writeU16(ss, (argBase + totalBytes - (i + 1) * 2) & 0xffff, argsWords[i] & 0xffff);
		}
		return hle.dispatchApi(mod, name, ss, argBase, runner.cpu.cs, runner.cpu.eip, (argBase - 4) & 0xffff);
	};

	const metricIndices = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 19, 20, 21, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 999];
	const tsMetrics = metricIndices.map((idx) => callApi('USER', 'GetSystemMetrics', [idx]).retVal);

	hle.mem.writeCString(scratch, 0x00, 'intl', 32);
	hle.mem.writeCString(scratch, 0x20, 'sdecimal', 32);
	hle.mem.writeCString(scratch, 0x40, '?', 32);
	const tsProfileLen = callApi('KERNEL', 'GetProfileString', [scratch, 0x00, scratch, 0x20, scratch, 0x40, scratch, 0x80, 64]).retVal;
	const tsProfileVal = hle.mem.readCString(scratch, 0x80);

	await win31Loader.initWin31WasmFromBytes(readFileSync(resolve(wasmDir, 'vibe-win31.wasm')));
	for (let i = 0; i < metricIndices.length; i++) {
		const idx = metricIndices[i];
		assert.equal(
			callApi('USER', 'GetSystemMetrics', [idx]).retVal,
			tsMetrics[i],
			`GetSystemMetrics(${idx}) WASM vs TS parity`,
		);
	}
	const wasmProfileLen = callApi('KERNEL', 'GetProfileString', [scratch, 0x00, scratch, 0x20, scratch, 0x40, scratch, 0x80, 64]).retVal;
	assert.equal(wasmProfileLen, tsProfileLen);
	assert.equal(hle.mem.readCString(scratch, 0x80), tsProfileVal);

	// Private profile write -> read -> delete roundtrip under WASM
	hle.mem.writeCString(scratch, 0x00, 'App', 32);
	hle.mem.writeCString(scratch, 0x20, 'Theme', 32);
	hle.mem.writeCString(scratch, 0x40, 'Classic', 32);
	hle.mem.writeCString(scratch, 0x60, 'TEST.INI', 32);
	assert.equal(callApi('KERNEL', 'WritePrivateProfileString', [scratch, 0x00, scratch, 0x20, scratch, 0x40, scratch, 0x60]).retVal, 1);
	hle.mem.writeCString(scratch, 0xc0, 'fallback', 32);
	assert.equal(callApi('KERNEL', 'GetPrivateProfileString', [scratch, 0x00, scratch, 0x20, scratch, 0xc0, scratch, 0x80, 64, scratch, 0x60]).retVal, 7);
	assert.equal(hle.mem.readCString(scratch, 0x80), 'Classic');
	assert.equal(callApi('KERNEL', 'WritePrivateProfileString', [scratch, 0x00, scratch, 0x20, 0, 0, scratch, 0x60]).retVal, 1);
	assert.equal(callApi('KERNEL', 'GetPrivateProfileString', [scratch, 0x00, scratch, 0x20, scratch, 0xc0, scratch, 0x80, 64, scratch, 0x60]).retVal, 8);
	assert.equal(hle.mem.readCString(scratch, 0x80), 'fallback');

	// 3. SZDD decompression: TS vs vibe-win31-drivers.wasm vs vibe-win16.wasm
	const szdd = new Uint8Array([
		0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33,
		0x41, 0x65, 6, 0, 0, 0,
		0b0000_0111, 0x41, 0x42, 0x43, 0xf0, 0xf0,
	]);
	const tsSzdd = win16Hle.win16DecompressSzddTs(szdd);
	assert.deepEqual(Array.from(tsSzdd), [0x41, 0x42, 0x43, 0x41, 0x42, 0x43]);
	// vibe-win16.wasm path
	win31DriversLoader.resetWin31DriversWasmForTest();
	assert.deepEqual(Array.from(win16Hle.win16DecompressSzdd(szdd)), Array.from(tsSzdd));
	// vibe-win31-drivers.wasm path
	await win31DriversLoader.initWin31DriversWasmFromBytes(readFileSync(resolve(wasmDir, 'vibe-win31-drivers.wasm')));
	assert.deepEqual(Array.from(win16Hle.win16DecompressSzdd(szdd)), Array.from(tsSzdd));

	// 4. WinHelp Zeck LZ77: TS vs vibe-win31-apps.wasm
	const zeck = new Uint8Array([0x03, 0x41, 0x42, 0xee, 0xf0]);
	const tsZeck = hlpFile.hlpZeckDecompressTs(zeck, 32);
	assert.deepEqual(Array.from(tsZeck), [0x41, 0x42, 0x41, 0x42, 0x41]);
	assert.deepEqual(Array.from(hlpFile.hlpZeckDecompress(zeck, 32)), Array.from(tsZeck));
	await win31AppsLoader.initWin31AppsWasmFromBytes(readFileSync(resolve(wasmDir, 'vibe-win31-apps.wasm')));
	assert.deepEqual(Array.from(hlpFile.hlpZeckDecompress(zeck, 32)), Array.from(tsZeck));
});


