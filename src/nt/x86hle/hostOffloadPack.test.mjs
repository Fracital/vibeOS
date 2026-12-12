import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-hot.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

const { initVibeHotFromBytes, isVibeHotReady } = await import('../../dos/vibeHot.ts');
const {
	HostAmbientOffload,
	HostCryptoZipOffload,
	HostCursorOffload,
	HostOffloadManager,
	HostScrollOffload,
	HostThumbnailCache,
	IDC_CURSOR,
	SB_BOTTOM,
	SB_HORZ,
	SB_LINEDOWN,
	SB_PAGEDOWN,
	SB_THUMBTRACK,
	SB_TOP,
	SB_VERT,
	SIF_ALL,
	WM_HSCROLL,
	WM_VSCROLL,
} = await import('./hostOffloadPack.ts');

const wasmExports = await initVibeHotFromBytes(wasmBytes);
assert.ok(wasmExports, 'vibe-hot.wasm should load cleanly');
assert.equal(isVibeHotReady(), true);

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------------------------------------------------------------------------
// 1. HostCursorOffload tests
// ---------------------------------------------------------------------------

test('HostCursorOffload: era-accurate CSS cursor rules, @keyframes animations, 0 guest timer ticks', () => {
	const eras = ['win31', 'classic', 'luna', 'aero', 'metro', 'fluent', 'mica'];
	const cursors = new HostCursorOffload('aero');

	for (const era of eras) {
		cursors.setEra(era);
		const waitRule = cursors.getCursorCssRule(IDC_CURSOR.WAIT, era);
		assert.equal(waitRule.animated, true);
		assert.equal(waitRule.guestTimerTicks, 0);
		assert.ok(waitRule.keyframesCss.includes(`@keyframes vibe-cur-${era}-wait`));
		assert.ok(waitRule.cursorValue.includes('data:image/svg+xml;utf8,'));
		assert.ok(waitRule.frameCount >= 8);

		const appStartRule = cursors.getCursorCssRule('appstarting', era);
		assert.equal(appStartRule.animated, true);
		assert.equal(appStartRule.guestTimerTicks, 0);
		assert.ok(appStartRule.keyframesCss.includes(`@keyframes vibe-cur-${era}-appstarting`));

		const sheet = cursors.generateEraStylesheet(era);
		assert.ok(sheet.includes(`[data-vibe-era="${era}"][data-vibe-cursor="ibeam"]`));
		assert.ok(sheet.includes(`[data-vibe-era="${era}"][data-vibe-cursor="hand"]`));
		assert.ok(sheet.includes(`[data-vibe-era="${era}"][data-vibe-cursor="sizewe"]`));
		assert.ok(sheet.includes(`[data-vibe-era="${era}"][data-vibe-cursor="sizens"]`));
	}

	// Verify hourglass vs spinning-ring distinction between classic/luna and aero/mica
	const lunaWait = cursors.getCursorCssRule('wait', 'luna');
	const micaWait = cursors.getCursorCssRule('wait', 'mica');
	assert.notEqual(lunaWait.cursorValue, micaWait.cursorValue);

	// Register custom .ani cursor and apply to mock DOM target
	cursors.setEra('fluent');
	cursors.registerAniCursor({
		id: 'custom-spinner',
		frames: [
			'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
			'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="4"/></svg>',
		],
		frameDurationMs: 120,
		hotspotX: 8,
		hotspotY: 8,
		fallback: 'wait',
	});

	const attrs = new Map();
	const mockEl = {
		style: { cursor: '' },
		setAttribute(k, v) {
			attrs.set(k, v);
		},
	};

	cursors.setCursor(IDC_CURSOR.WAIT, mockEl);
	assert.ok(mockEl.style.cursor.includes('data:image/svg+xml'));
	assert.equal(attrs.get('data-vibe-era'), 'fluent');
	assert.equal(attrs.get('data-vibe-cursor'), 'wait');

	cursors.setCursor('custom-spinner', mockEl);
	assert.equal(attrs.get('data-vibe-cursor'), 'custom-spinner');

	const telem = cursors.getTelemetry();
	assert.equal(telem.guestCursorBlitsAvoided, 2);
	assert.equal(telem.guestTimerWakeupsAvoided, 2);
	assert.equal(telem.guestTimerTicks, 0);
	assert.equal(telem.registeredAniCursors, 1);
});

// ---------------------------------------------------------------------------
// 2. HostScrollOffload tests
// ---------------------------------------------------------------------------

test('HostScrollOffload: ScrollWindowEx, WM_VSCROLL, WM_HSCROLL, SetScrollInfo mutate DOM with 0 guest blits', () => {
	const scroller = new HostScrollOffload();

	const makeEl = (scrollHeight = 1000, clientHeight = 200, scrollWidth = 600, clientWidth = 200) => ({
		scrollTop: 0,
		scrollLeft: 0,
		scrollHeight,
		clientHeight,
		scrollWidth,
		clientWidth,
		style: {},
	});

	const listEl = makeEl();
	const editEl = makeEl();
	const listViewEl = makeEl();
	const treeViewEl = makeEl();
	const buttonEl = makeEl();

	assert.equal(scroller.registerScrollableHwnd(0x1001, 'LISTBOX', listEl), true);
	assert.equal(scroller.registerScrollableHwnd(0x1002, 'EDIT', editEl), true);
	assert.equal(scroller.registerScrollableHwnd(0x1003, 'SysListView32', listViewEl), true);
	assert.equal(scroller.registerScrollableHwnd(0x1004, 'SysTreeView32', treeViewEl), true);
	assert.equal(scroller.registerScrollableHwnd(0x1005, 'BUTTON', buttonEl), false);

	assert.equal(listEl.style.overflow, 'auto');
	assert.equal(listEl.style.overscrollBehavior, 'contain');

	// ScrollWindowEx(hwnd, 0, -120) -> scrollTop increases by 120 with 0 guest BitBlts/WM_PAINTs
	const r1 = scroller.scrollWindowEx(0x1001, 0, -120);
	assert.equal(r1.handled, true);
	assert.equal(r1.scrollTop, 120);
	assert.equal(r1.guestBitBlts, 0);
	assert.equal(r1.guestWmPaints, 0);
	assert.equal(listEl.scrollTop, 120);

	// Scroll back up 40px
	const r2 = scroller.scrollWindowEx(0x1001, -30, 40);
	assert.equal(r2.scrollTop, 80);
	assert.equal(r2.scrollLeft, 30);
	assert.equal(listEl.scrollTop, 80);
	assert.equal(listEl.scrollLeft, 30);

	// SetScrollInfo + WM_VSCROLL / WM_HSCROLL on SysListView32
	const pos = scroller.setScrollInfo(0x1003, SB_VERT, {
		fMask: SIF_ALL,
		nMin: 0,
		nMax: 1000,
		nPage: 200,
		nPos: 150,
	});
	assert.equal(pos, 150);
	assert.equal(listViewEl.scrollTop, 150);

	const vLine = scroller.handleScrollMessage(0x1003, WM_VSCROLL, SB_LINEDOWN);
	assert.equal(vLine.handled, true);
	assert.equal(vLine.scrollTop, 170);
	assert.equal(vLine.guestBitBlts, 0);
	assert.equal(vLine.guestWmPaints, 0);

	const vPage = scroller.handleScrollMessage(0x1003, WM_VSCROLL, SB_PAGEDOWN);
	assert.equal(vPage.scrollTop, 370);

	const vThumb = scroller.handleScrollMessage(0x1003, WM_VSCROLL, (420 << 16) | SB_THUMBTRACK);
	assert.equal(vThumb.scrollTop, 420);

	const vTop = scroller.handleScrollMessage(0x1003, WM_VSCROLL, SB_TOP);
	assert.equal(vTop.scrollTop, 0);

	const hBottom = scroller.handleScrollMessage(0x1003, WM_HSCROLL, SB_BOTTOM);
	assert.equal(hBottom.scrollLeft, 400);

	const info = scroller.getScrollInfo(0x1003, SB_HORZ);
	assert.ok(info);
	assert.equal(info.nPos, 400);

	const telem = scroller.getTelemetry();
	assert.equal(telem.registeredHwnds, 4);
	assert.equal(telem.scrollBlitsAvoided, 7);
	assert.equal(telem.guestPaintsAvoided, 8);
	assert.equal(telem.scrollInfoUpdates, 1);
	assert.equal(telem.guestBitBlts, 0);
	assert.equal(telem.guestWmPaints, 0);
});

// ---------------------------------------------------------------------------
// 3. HostCryptoZipOffload tests (live vibe-hot.wasm + pure-JS fallback)
// ---------------------------------------------------------------------------

test('HostCryptoZipOffload: live vibe-hot.wasm SHA-256, HMAC, AES-256-CBC, DPAPI, LZNT1 + JS fallback parity', () => {
	const wasmOffload = new HostCryptoZipOffload({ forceFallback: false });
	const jsOffload = new HostCryptoZipOffload({ forceFallback: true });

	// SHA-256 NIST vector "abc"
	const shaWasm = wasmOffload.sha256(enc.encode('abc'));
	const shaJs = jsOffload.sha256(enc.encode('abc'));
	const expectedSha = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
	assert.equal(Buffer.from(shaWasm).toString('hex'), expectedSha);
	assert.equal(Buffer.from(shaJs).toString('hex'), expectedSha);
	assert.equal(wasmOffload.getTelemetry().lastBackend, 'wasm');
	assert.equal(jsOffload.getTelemetry().lastBackend, 'js-fallback');

	// HMAC-SHA256 verified against node:crypto
	const hmacKey = enc.encode('host-offload-hmac-key');
	const hmacMsg = enc.encode('vibeOS Wave 53 crypto offload payload');
	const expectedHmac = crypto.createHmac('sha256', hmacKey).update(hmacMsg).digest('hex');
	assert.equal(Buffer.from(wasmOffload.hmacSha256(hmacKey, hmacMsg)).toString('hex'), expectedHmac);
	assert.equal(Buffer.from(jsOffload.hmacSha256(hmacKey, hmacMsg)).toString('hex'), expectedHmac);

	// AES-256-CBC round-trip verified across both WASM and pure-JS fallback
	const aesKey = new Uint8Array(32).map((_, i) => (i * 13 + 7) & 0xff);
	const aesIv = new Uint8Array(16).map((_, i) => (i * 5 + 1) & 0xff);
	const pt = enc.encode('Host-offloaded AES-256-CBC multi-block secret message 1234567890!');
	const ctWasm = wasmOffload.aes256CbcEncrypt(aesKey, aesIv, pt);
	const ctJs = jsOffload.aes256CbcEncrypt(aesKey, aesIv, pt);
	assert.ok(ctWasm && ctJs);
	assert.equal(Buffer.from(ctWasm).toString('hex'), Buffer.from(ctJs).toString('hex'));
	const ptWasm = wasmOffload.aes256CbcDecrypt(aesKey, aesIv, ctWasm);
	const ptJs = jsOffload.aes256CbcDecrypt(aesKey, aesIv, ctJs);
	assert.ok(ptWasm && ptJs);
	assert.equal(dec.decode(ptWasm), dec.decode(pt));
	assert.equal(dec.decode(ptJs), dec.decode(pt));

	// DPAPI protect/unprotect (live WASM + JS fallback)
	const secret = enc.encode('dpapi-session-token-999');
	const entropy = enc.encode('wave53-entropy');
	const blobWasm = wasmOffload.dpapiProtect(secret, 'Host Offload Key', entropy, 0x04);
	assert.ok(blobWasm);
	const unpWasm = wasmOffload.dpapiUnprotect(blobWasm, entropy, 0);
	assert.ok(unpWasm);
	assert.equal(dec.decode(unpWasm.data), dec.decode(secret));
	assert.equal(unpWasm.description, 'Host Offload Key');
	assert.equal(unpWasm.flags, 0x04);
	assert.equal(wasmOffload.dpapiUnprotect(blobWasm, enc.encode('bad-entropy'), 0), null);

	const blobJs = jsOffload.dpapiProtect(secret, 'JS Fallback Key', entropy, 0x04);
	assert.ok(blobJs);
	const unpJs = jsOffload.dpapiUnprotect(blobJs, entropy, 0);
	assert.ok(unpJs);
	assert.equal(dec.decode(unpJs.data), dec.decode(secret));
	assert.equal(unpJs.description, 'JS Fallback Key');
	assert.equal(jsOffload.dpapiUnprotect(blobJs, enc.encode('bad-entropy'), 0), null);

	// NTFS LZNT1 uncompressed chunk
	const rawText = enc.encode('hello ntfs lznt1 offload');
	const lznt1Uncomp = new Uint8Array(2 + rawText.length + 2);
	new DataView(lznt1Uncomp.buffer).setUint16(0, 0x3000 | (rawText.length - 1), true);
	lznt1Uncomp.set(rawText, 2);

	const decompWasm = wasmOffload.lznt1Decompress(lznt1Uncomp);
	const decompJs = jsOffload.lznt1Decompress(lznt1Uncomp);
	assert.ok(decompWasm && decompJs);
	assert.equal(dec.decode(decompWasm), 'hello ntfs lznt1 offload');
	assert.equal(dec.decode(decompJs), 'hello ntfs lznt1 offload');

	// NTFS LZNT1 compressed chunk: "ABCABCABC" = 3 literals ('A','B','C') + 1 backreference (disp=3, len=6)
	// Flag byte: 0b0000_1000 = 0x08 (bits 0..2 literals, bit 3 token)
	// Written=3 (< 0x10) => shift=12, lenMask=0x0fff => token = ((disp-1) << 12) | (len-3) = (2 << 12) | 3 = 0x2003
	const compBody = new Uint8Array([0x08, 0x41, 0x42, 0x43, 0x03, 0x20]);
	const lznt1Comp = new Uint8Array(2 + compBody.length + 2);
	new DataView(lznt1Comp.buffer).setUint16(0, 0xb000 | (compBody.length - 1), true);
	lznt1Comp.set(compBody, 2);

	const compDecompWasm = wasmOffload.lznt1Decompress(lznt1Comp);
	const compDecompJs = jsOffload.lznt1Decompress(lznt1Comp);
	assert.ok(compDecompWasm && compDecompJs);
	assert.equal(dec.decode(compDecompWasm), 'ABCABCABC');
	assert.equal(dec.decode(compDecompJs), 'ABCABCABC');

	const wasmTelem = wasmOffload.getTelemetry();
	assert.equal(wasmTelem.wasmOps, 8);
	assert.equal(wasmTelem.fallbackOps, 0);
	assert.equal(wasmTelem.offloadedOps, 8);
	assert.ok(wasmTelem.offloadedBytes > 200);

	const jsTelem = jsOffload.getTelemetry();
	assert.equal(jsTelem.wasmOps, 0);
	assert.equal(jsTelem.fallbackOps, 8);
});

// ---------------------------------------------------------------------------
// 4. HostThumbnailCache tests
// ---------------------------------------------------------------------------

test('HostThumbnailCache: LRU hit, recency refresh, eviction, and path invalidation', () => {
	const cache = new HostThumbnailCache({ maxEntries: 2, maxBytes: 1024 * 1024 });

	const kA = { path: 'C:/Windows/System32/notepad.exe', width: 32, height: 32, mtime: 1000 };
	const kB = { path: 'C:\\Windows\\System32\\calc.exe', width: 32, height: 32, mtime: 2000 };
	const kC = { path: 'C:\\Windows\\explorer.exe', width: 48, height: 48, mtime: 3000 };

	let decodes = 0;
	const decodeA = () => {
		decodes++;
		return { rgba: new Uint8Array(32 * 32 * 4) };
	};

	// First lookup misses and decodes
	const entryA1 = cache.getOrDecode(kA, decodeA);
	assert.equal(decodes, 1);
	assert.equal(entryA1.byteLength, 4096);

	// Second lookup with different slash/case hits without re-decoding
	const entryA2 = cache.getOrDecode(
		{ path: 'c:\\windows\\system32\\NOTEPAD.EXE', width: 32, height: 32, mtime: 1000 },
		decodeA,
	);
	assert.equal(decodes, 1);
	assert.equal(entryA2, entryA1);

	// Insert B, then touch A so B becomes least-recently-used
	cache.set(kB, { dataUrl: 'data:image/png;base64,BBBB' });
	assert.ok(cache.get(kA));

	// Insert C -> evicts B, keeps A and C
	cache.set(kC, { dataUrl: 'data:image/png;base64,CCCC' });
	assert.equal(cache.size, 2);
	assert.equal(cache.get(kB), null);
	assert.ok(cache.get(kA));
	assert.ok(cache.get(kC));

	// Different mtime misses
	assert.equal(cache.get({ ...kA, mtime: 1001 }), null);

	// Invalidate removes A
	assert.equal(cache.invalidatePath('C:\\Windows\\System32\\notepad.exe'), 1);
	assert.equal(cache.size, 1);

	const telem = cache.getTelemetry();
	assert.equal(telem.cacheHits, 4);
	assert.equal(telem.cacheMisses, 3);
	assert.equal(telem.evictions, 1);
	assert.ok(telem.hitRate > 0.5);
});

// ---------------------------------------------------------------------------
// 5. HostAmbientOffload & unified HostOffloadManager tests
// ---------------------------------------------------------------------------

test('HostAmbientOffload & HostOffloadManager: tray clock, power, audio, network, and unified telemetry', () => {
	const manager = new HostOffloadManager({
		era: 'mica',
		thumbnails: { maxEntries: 16 },
	});

	// Tray clock formatting (12h and 24h)
	const fixedDate = new Date(2026, 11, 12, 15, 7, 9);
	const clock12 = manager.ambient.formatTrayClock(fixedDate);
	assert.equal(clock12.timeText, '3:07 PM');
	assert.equal(clock12.dateText, '12/12/2026');
	assert.equal(clock12.fullText, '3:07 PM\n12/12/2026');
	assert.equal(clock12.minuteKey, '2026-12-12T15:07');

	const clock24 = manager.ambient.formatTrayClock(fixedDate, { use24Hour: true, showSeconds: true, includeDate: false });
	assert.equal(clock24.timeText, '15:07:09');
	assert.equal(clock24.fullText, '15:07:09');

	// Push notifications on ambient changes
	let notifications = 0;
	const unsub = manager.ambient.subscribe(() => {
		notifications++;
	});
	manager.ambient.setPowerStatus({ acLineStatus: 0, batteryLifePercent: 68, charging: false });
	manager.ambient.setAudioStatus({ volume: 42, muted: true });
	manager.ambient.setNetworkStatus({ connected: true, kind: 'wifi', signalStrength: 88, ssid: 'vibeNet' });
	unsub();
	manager.ambient.setAudioStatus({ muted: false });
	assert.equal(notifications, 3);

	assert.equal(manager.ambient.getPowerStatus().batteryLifePercent, 68);
	assert.equal(manager.ambient.getAudioStatus().volume, 42);
	assert.equal(manager.ambient.getAudioStatus().muted, false);
	assert.equal(manager.ambient.getNetworkStatus().ssid, 'vibeNet');

	// Suppressed guest tray wakeups
	manager.ambient.recordSuppressedPoll('explorer.clock', 60);
	manager.ambient.recordSuppressedPoll('systray.battery', 12);
	manager.ambient.recordSuppressedPoll('stobject.volume', 6);

	// Exercise other controllers through unified manager
	manager.cursor.setCursor(IDC_CURSOR.WAIT);
	const el = { scrollTop: 0, scrollLeft: 0, scrollHeight: 500, clientHeight: 100, style: {} };
	manager.scroll.registerScrollableHwnd(0x2001, 'EDIT', el);
	manager.scroll.scrollWindowEx(0x2001, 0, -50);
	manager.cryptoZip.sha256(enc.encode('telemetry-check'));
	const thumbKey = { path: 'C:\\a.ico', width: 16, height: 16, mtime: 1 };
	manager.thumbnails.set(thumbKey, { dataUrl: 'data:image/png;base64,AA==' });
	manager.thumbnails.get(thumbKey);

	const unified = manager.getTelemetry();
	assert.equal(unified.cursor.era, 'mica');
	assert.equal(unified.totals.guestCursorBlitsAvoided, 1);
	assert.equal(unified.totals.scrollBlitsAvoided, 1);
	assert.equal(unified.totals.offloadedCryptoOps, 1);
	assert.ok(unified.totals.offloadedCryptoBytes >= 32);
	assert.equal(unified.totals.thumbnailCacheHits, 1);
	assert.equal(unified.totals.idleWakeupsAvoided, 78);
	assert.equal(unified.ambient.guestTrayPollTimersActive, 0);
	assert.ok(unified.totals.totalGuestOpsAvoided >= 83);

	manager.resetTelemetry();
	const reset = manager.getTelemetry();
	assert.equal(reset.totals.totalGuestOpsAvoided, 0);
	assert.equal(reset.totals.idleWakeupsAvoided, 0);
});
