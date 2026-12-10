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
	isNeBinary,
	loadNeImage,
	parseNeImage,
} = await import('./neLoader.ts');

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
