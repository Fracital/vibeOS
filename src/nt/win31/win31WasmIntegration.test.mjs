// Unified integration, zero-import invariant, and throughput test suite for all Win3.1 WASM modules:
//   - vibe-win31.wasm
//   - vibe-win31-apps.wasm
//   - vibe-win31-drivers.wasm
//   - vibe-win16.wasm
//   - vibe-ne.wasm
//
// Run: node --experimental-transform-types --test src/nt/win31/win31WasmIntegration.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const win31Loader = await import('./wasmWin31Loader.ts');
const appsLoader = await import('./wasmWin31AppsLoader.ts');
const driversLoader = await import('./wasmWin31DriversLoader.ts');
const win16Loader = await import('../win16/wasmWin16Loader.ts');
const neLoader = await import('../win16/neWasm.ts');

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmDir = resolve(repoRoot, 'public', 'vibedos-wasm');
const enc = new TextEncoder();
const dec = new TextDecoder('ascii');

function loadBytes(name) {
	return readFileSync(resolve(wasmDir, name));
}

function makeFakeLocalStorage(initial = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => map.set(k, String(v)),
		removeItem: (k) => map.delete(k),
	};
}

function writeBuf(mem, ptr, data) {
	new Uint8Array(mem.buffer, ptr >>> 0, data.length).set(data);
	return data.length;
}

function readAscii(mem, ptr, len) {
	return dec.decode(new Uint8Array(mem.buffer, ptr >>> 0, len));
}

test('zero-import invariants and default-ON localStorage opt-out across all 5 Win3.1 WASM modules', async () => {
	const modules = [
		'vibe-win31.wasm',
		'vibe-win31-apps.wasm',
		'vibe-win31-drivers.wasm',
		'vibe-win16.wasm',
		'vibe-ne.wasm',
	];
	for (const name of modules) {
		const bytes = loadBytes(name);
		const mod = await WebAssembly.compile(bytes);
		assert.equal(WebAssembly.Module.imports(mod).length, 0, `${name} must have zero imports`);
		assert.ok(WebAssembly.Module.exports(mod).length > 0, `${name} must export symbols`);
	}

	const prevLS = globalThis.localStorage;
	try {
		delete globalThis.localStorage;
		assert.equal(win31Loader.isWin31WasmEnabled(), true);
		assert.equal(appsLoader.isWin31AppsWasmEnabled(), true);
		assert.equal(driversLoader.isWin31DriversWasmEnabled(), true);
		assert.equal(win16Loader.isWin16WasmEnabled(), true);
		assert.equal(neLoader.isNeWasmEnabled(), true);

		globalThis.localStorage = makeFakeLocalStorage({
			[win31Loader.WIN31_WASM_FLAG]: '0',
			[appsLoader.WIN31_APPS_WASM_FLAG]: '0',
			[driversLoader.WIN31_DRIVERS_WASM_FLAG]: '0',
			[win16Loader.WIN16_WASM_FLAG]: '0',
			[neLoader.NE_WASM_FLAG]: '0',
		});
		assert.equal(win31Loader.isWin31WasmEnabled(), false);
		assert.equal(appsLoader.isWin31AppsWasmEnabled(), false);
		assert.equal(driversLoader.isWin31DriversWasmEnabled(), false);
		assert.equal(win16Loader.isWin16WasmEnabled(), false);
		assert.equal(neLoader.isNeWasmEnabled(), false);

		appsLoader.resetWin31AppsWasmForTest();
		driversLoader.resetWin31DriversWasmForTest();
		assert.equal(await appsLoader.initWin31AppsWasmFromBytes(loadBytes('vibe-win31-apps.wasm')), null);
		assert.equal(await driversLoader.initWin31DriversWasmFromBytes(loadBytes('vibe-win31-drivers.wasm')), null);
	} finally {
		if (prevLS === undefined) delete globalThis.localStorage;
		else globalThis.localStorage = prevLS;
	}
});

test('vibe-win31.wasm functional integration (INI, MDI, metrics, chrome)', async () => {
	win31Loader.resetWin31WasmForTest();
	const exp = await win31Loader.initWin31WasmFromBytes(loadBytes('vibe-win31.wasm'));
	assert.ok(exp);
	assert.equal(exp.win31_version(), 2);

	const ini = enc.encode('[windows]\r\nBorderWidth=3\r\nNullPort=None\r\n');
	const sec = enc.encode('windows');
	const key = enc.encode('BorderWidth');
	const inPtr = exp.win31_in_ptr() >>> 0;
	const metaPtr = exp.win31_meta_ptr() >>> 0;
	writeBuf(exp.memory, inPtr, ini);
	writeBuf(exp.memory, metaPtr, sec);
	writeBuf(exp.memory, metaPtr + sec.length, key);
	assert.equal(exp.win31_ini_get_int(ini.length, sec.length, key.length, -1), 3);

	exp.win31_mdi_reset();
	exp.win31_mdi_add(1, 0, 0, 120, 80);
	exp.win31_mdi_add(2, 0, 0, 120, 80);
	assert.equal(exp.win31_mdi_count(), 2);
	assert.equal(exp.win31_mdi_cascade_win31(640, 480, 0), 2);
	assert.equal(exp.win31_get_system_metric(0), 640); // SM_CXSCREEN
	assert.equal(exp.win31_render_window(120, 80, 1), 120 * 80);
});

test('vibe-win31-apps.wasm functional integration (all 10 Win3.1 accessory cores)', async () => {
	appsLoader.resetWin31AppsWasmForTest();
	const exp = await appsLoader.initWin31AppsWasmFromBytes(loadBytes('vibe-win31-apps.wasm'));
	assert.ok(exp);
	assert.equal(exp.win31_apps_version(), 1);
	const inPtr = exp.win31_apps_in_ptr() >>> 0;
	const outPtr = exp.win31_apps_out_ptr() >>> 0;
	const auxPtr = exp.win31_apps_aux_ptr() >>> 0;

	// Calendar: 1992-04-06 (yearOff=12, month0=3, day0=5)
	const dt = exp.cal_d3_to_dt(12, 3, 5);
	assert.equal(dt, 4479);
	assert.equal(exp.cal_dt_to_d3(dt), (12 << 16) | (3 << 8) | 5);

	// Cardfile: RRG header + case-insensitive find
	const rrg = new Uint8Array([0x52, 0x52, 0x47, 0, 0, 0, 0, 42, 0]);
	writeBuf(exp.memory, inPtr, rrg);
	assert.equal(exp.crd_parse_header(rrg.length), (appsLoader.CRD_FORMAT_RRG << 16) | 42);
	const hay = enc.encode('Hello Windows 3.1');
	const nd = enc.encode('windows');
	writeBuf(exp.memory, inPtr, hay);
	writeBuf(exp.memory, auxPtr, nd);
	assert.equal(exp.crd_find_text(hay.length, nd.length, 0, 0), 6);

	// Clock: analog + digital
	assert.equal(exp.clk_hour_hand_pos(3, 0), 15);
	const timeLen = exp.clk_format_digital_time(15, 5, 9, 0, 1, 0, 0x3a);
	assert.equal(readAscii(exp.memory, outPtr, timeLen), '3:05:09 PM');

	// PIFEdit: checksum + extension chain
	const pif = new Uint8Array(appsLoader.PIF_SIZE + appsLoader.PIF_EXT_HEADER_SIZE);
	pif[2] = 0x12;
	pif[3] = 0x34;
	writeBuf(exp.memory, inPtr, pif);
	pif[1] = exp.pif_checksum(pif.length);
	pif.set(enc.encode('MICROSOFT PIFEX\0'), appsLoader.PIF_SIZE);
	pif[appsLoader.PIF_SIZE + 16] = 0xff;
	pif[appsLoader.PIF_SIZE + 17] = 0xff;
	writeBuf(exp.memory, inPtr, pif);
	assert.equal(exp.pif_validate(pif.length), 0b0011);

	// Write: FIB magic + fcMac
	const wri = new Uint8Array(appsLoader.WRI_SECTOR_SIZE);
	const wriDv = new DataView(wri.buffer);
	wriDv.setUint16(0, appsLoader.WRI_MAGIC, true);
	wriDv.setUint32(14, 1024, true);
	writeBuf(exp.memory, inPtr, wri);
	assert.equal(exp.wri_parse_fib_fcmac(wri.length), 1024);

	// WinHelp: magic + Zeck LZ77 decompress
	const hlpMagic = new Uint8Array([0x3f, 0x5f, 0x03, 0x00]);
	writeBuf(exp.memory, inPtr, hlpMagic);
	assert.equal(exp.hlp_validate_magic(hlpMagic.length), 1);
	const zeck = new Uint8Array([0x03, 0x41, 0x42, 0xee, 0xf0]);
	writeBuf(exp.memory, inPtr, zeck);
	const zLen = exp.hlp_zeck_decompress(zeck.length, 32);
	assert.equal(readAscii(exp.memory, outPtr, zLen), 'ABABA');

	// Recorder: header version + macro count
	const rec = new Uint8Array([0x06, 0x00, 0x03, 0x00]);
	writeBuf(exp.memory, inPtr, rec);
	assert.equal(exp.rec_validate_header(rec.length), 3);

	// Terminal: Kermit packet + XMODEM checksum
	const kData = enc.encode('OK');
	writeBuf(exp.memory, inPtr, kData);
	const pktLen = exp.term_kermit_build_packet(1, 0x53, kData.length);
	assert.equal(pktLen, 8);
	const pkt = new Uint8Array(exp.memory.buffer, outPtr, pktLen);
	assert.equal(pkt[0], appsLoader.TERM_CH_SOH);
	assert.equal(pkt[7], appsLoader.TERM_CH_CR);
	writeBuf(exp.memory, inPtr, new Uint8Array([1, 2, 3, 4]));
	assert.equal(exp.term_xmodem_checksum(4), 10);

	// WinFile: DOS date + attrs + wildcard
	assert.equal(exp.wf_unpack_dos_date((12 << 9) | (4 << 5) | 6), (1992 << 16) | (4 << 8) | 6);
	const attrBytes = new Uint8Array(4);
	new DataView(attrBytes.buffer).setUint32(
		0,
		exp.wf_format_attrs(appsLoader.WF_ATTR_READONLY | appsLoader.WF_ATTR_ARCHIVE),
		true,
	);
	assert.equal(dec.decode(attrBytes), 'R--A');
	const pat = enc.encode('*.INI');
	const fname = enc.encode('win.ini');
	writeBuf(exp.memory, auxPtr, pat);
	writeBuf(exp.memory, inPtr, fname);
	assert.equal(exp.wf_wildcard_match(pat.length, fname.length), 1);

	// SysEdit: backward case-sensitive find
	const syHay = enc.encode('abc ABC abc');
	const syNd = enc.encode('ABC');
	writeBuf(exp.memory, inPtr, syHay);
	writeBuf(exp.memory, auxPtr, syNd);
	assert.equal(exp.sysedit_find_text(syHay.length, syNd.length, 10, 0, 1), 4);
});

test('vibe-win31-drivers.wasm functional integration (LZ, audio, cursor, keyboard, SDK)', async () => {
	driversLoader.resetWin31DriversWasmForTest();
	const exp = await driversLoader.initWin31DriversWasmFromBytes(loadBytes('vibe-win31-drivers.wasm'));
	assert.ok(exp);
	assert.equal(exp.win31_drivers_version(), 1);
	const inPtr = exp.win31_drivers_in_ptr() >>> 0;
	const outPtr = exp.win31_drivers_out_ptr() >>> 0;
	const auxPtr = exp.win31_drivers_aux_ptr() >>> 0;

	// CORE/LZ SZDD
	const szdd = new Uint8Array([
		0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33,
		0x41, 0x65, 6, 0, 0, 0,
		0b0000_0111, 0x41, 0x42, 0x43, 0xf0, 0xf0,
	]);
	writeBuf(exp.memory, inPtr, szdd);
	assert.equal(exp.lz_is_szdd(szdd.length), 1);
	assert.equal(exp.lz_szdd_uncomp_size(szdd.length), 6);
	assert.equal(exp.lz_szdd_missing_char(szdd.length), 0x65);
	const szLen = exp.lz_szdd_decompress(szdd.length);
	assert.equal(szLen, 6);
	assert.equal(readAscii(exp.memory, outPtr, szLen), 'ABCABC');

	// CORE/LZ KWAJ
	const kwaj = new Uint8Array([
		0x4b, 0x57, 0x41, 0x4a, 0x88, 0xf0, 0x27, 0xd1,
		0, 0, 14, 0, 0, 0,
		0x57, 0x49, 0x4e, 0x21,
	]);
	writeBuf(exp.memory, inPtr, kwaj);
	assert.equal(exp.lz_is_kwaj(kwaj.length), 1);
	assert.equal(exp.lz_kwaj_header_size(kwaj.length), 14);
	assert.equal(exp.lz_kwaj_decompress(kwaj.length), 4);
	assert.equal(readAscii(exp.memory, outPtr, 4), 'WIN!');

	// SONIC/MMSYSTEM WAV + PCM + SNDBLST2 DSP
	const wav = new Uint8Array(48);
	const wDv = new DataView(wav.buffer);
	wav.set(enc.encode('RIFF'), 0);
	wDv.setUint32(4, 40, true);
	wav.set(enc.encode('WAVE'), 8);
	wav.set(enc.encode('fmt '), 12);
	wDv.setUint32(16, 16, true);
	wDv.setUint16(20, 1, true);
	wDv.setUint16(22, 1, true);
	wDv.setUint32(24, 11025, true);
	wDv.setUint32(28, 11025, true);
	wDv.setUint16(32, 1, true);
	wDv.setUint16(34, 8, true);
	wav.set(enc.encode('data'), 36);
	wDv.setUint32(40, 4, true);
	wav.set([0x00, 0x80, 0xff, 0x80], 44);
	writeBuf(exp.memory, inPtr, wav);
	assert.equal(exp.wav_parse_header(wav.length), 1);
	assert.equal(exp.wav_sample_rate(), 11025);
	assert.equal(exp.wav_channels(), 1);
	assert.equal(exp.wav_bits_per_sample(), 8);
	assert.equal(exp.wav_data_offset(), 44);
	assert.equal(exp.wav_data_len(), 4);

	writeBuf(exp.memory, inPtr, wav.subarray(44, 48));
	assert.equal(exp.pcm_u8_to_s16(4), 8);
	const s16 = new Uint8Array(exp.memory.buffer, outPtr, 8).slice();
	writeBuf(exp.memory, inPtr, s16);
	assert.equal(exp.pcm_mono_to_stereo_s16(8), 16);

	exp.sb_dsp_reset();
	assert.equal(exp.sb_dsp_read(), driversLoader.SB_DSP_RESET_READY);
	exp.sb_dsp_write(0xe1);
	assert.equal(exp.sb_dsp_read(), 0x02);
	assert.equal(exp.sb_dsp_read(), 0x00);

	// DRIVERS/DISPLAY + DRIVERS/MOUSE cursor decode, clip, suppression
	const mask = new Uint8Array(driversLoader.CUR_MASK_BYTES);
	mask.fill(0xff, 0, driversLoader.CUR_PLANE_BYTES);
	mask[0] = 0x7f; // (0, 0) opaque black
	writeBuf(exp.memory, inPtr, mask);
	assert.equal(exp.cursor_decode_1bpp(mask.length), driversLoader.CUR_RGBA_BYTES);
	const rgba = new Uint8Array(exp.memory.buffer, outPtr, 4);
	assert.deepEqual([...rgba], [0, 0, 0, 255]);

	const clip = exp.cursor_clip_rect(5, 5, 10, 10, 640, 480);
	assert.equal(clip & 0xffff, 27);
	assert.equal((clip >>> 16) & 0xffff, 27);

	exp.cursor_set_guest_visible(1);
	exp.cursor_set_suppressed(0);
	assert.equal(exp.cursor_should_draw_guest(), 1);
	exp.cursor_set_suppressed(1);
	assert.equal(exp.cursor_is_suppressed(), 1);
	assert.equal(exp.cursor_should_draw_guest(), 0);

	// DRIVERS/KEYBOARD scancode -> VK
	exp.kbd_reset();
	assert.equal(exp.kbd_process_scancode(0x2a) & 0xff, driversLoader.VK_SHIFT);
	assert.ok((exp.kbd_modifiers() & driversLoader.KBD_MOD_SHIFT) !== 0);
	assert.equal(exp.kbd_process_scancode(0x1e) & 0xff, 0x41);
	assert.equal(exp.kbd_scancode_to_vk(0x48, 1), driversLoader.VK_UP);

	// SDK/VER + SDK/COMMDLG
	const ver = new Uint8Array(64);
	const vDv = new DataView(ver.buffer);
	vDv.setUint32(8, driversLoader.VS_FFI_SIGNATURE, true);
	vDv.setUint32(12, 0x0001_0000, true);
	vDv.setUint32(16, 0x0003_000a, true);
	writeBuf(exp.memory, inPtr, ver);
	const off = exp.ver_find_fixed_file_info(ver.length);
	assert.equal(off, 8);
	assert.equal(exp.ver_parse_fixed_file_info(off, ver.length), 1);
	const parsedVer = new DataView(exp.memory.buffer, outPtr, driversLoader.VS_FIXEDFILEINFO_LEN);
	assert.equal(parsedVer.getUint32(8, true), 0x0003_000a);

	const filter = enc.encode('*.TXT;*.INI;*.BAT');
	const target = enc.encode('SYSTEM.INI');
	writeBuf(exp.memory, auxPtr, filter);
	writeBuf(exp.memory, inPtr, target);
	assert.equal(exp.commdlg_match_filter_list(filter.length, target.length), 1);
});

test('vibe-win16.wasm & vibe-ne.wasm functional integration', async () => {
	win16Loader.resetWin16WasmForTest();
	const w16 = await win16Loader.initWin16WasmFromBytes(loadBytes('vibe-win16.wasm'));
	assert.ok(w16);
	assert.equal(w16.win16_version(), 1);
	assert.equal(w16.win16_abi_version(), 2);
	w16.win16_reset();

	const sel = w16.win16_global_alloc(128, 0x02);
	assert.ok(sel !== 0);
	assert.equal(w16.win16_far_to_linear(sel, 8) >>> 0, ((w16.win16_selector_base(sel) >>> 0) + 8) >>> 0);
	assert.equal(w16.win16_free_selector(sel), 1);

	const strPtr = w16.win16_str_buf_ptr() >>> 0;
	const checkCount = (modName, expected) => {
		const b = enc.encode(modName);
		writeBuf(w16.memory, strPtr, b);
		const id = w16.win16_module_id_from_buf(b.length);
		assert.equal(w16.win16_module_export_count(id), expected, `${modName} export count`);
	};
	checkCount('KERNEL', 233);
	checkCount('USER', 412);
	checkCount('GDI', 282);

	neLoader.resetNeWasmForTest();
	const neExp = await neLoader.initNeWasmFromBytes(loadBytes('vibe-ne.wasm'));
	assert.ok(neExp);
	assert.equal(neExp.ne_get_version(), 1);

	// Minimal valid MZ + NE header
	const ne = new Uint8Array(256);
	const dv = new DataView(ne.buffer);
	ne[0] = 0x4d;
	ne[1] = 0x5a;
	dv.setUint32(0x3c, 0x40, true);
	ne[0x40] = 0x4e;
	ne[0x41] = 0x45;
	dv.setUint16(0x40 + 0x22, 0x40, true); // segTableOff
	dv.setUint16(0x40 + 0x24, 0x40, true); // resTableOff
	dv.setUint16(0x40 + 0x26, 0x40, true); // residentNameOff
	dv.setUint16(0x40 + 0x28, 0x40, true); // moduleRefOff
	dv.setUint16(0x40 + 0x2a, 0x40, true); // importedNameOff
	dv.setUint16(0x40 + 0x04, 0x40, true); // entryTableOff
	dv.setUint16(0x40 + 0x32, 4, true); // alignShift
	writeBuf(neExp.memory, neExp.ne_buf_ptr(), ne);
	assert.equal(neExp.ne_is_ne_binary(ne.length), 1);
	assert.equal(neExp.ne_parse_image(ne.length), 0);
});

test('unified throughput benchmarks across all 5 Win3.1 WASM modules', async () => {
	const w31 = await win31Loader.initWin31WasmFromBytes(loadBytes('vibe-win31.wasm'));
	const apps = await appsLoader.initWin31AppsWasmFromBytes(loadBytes('vibe-win31-apps.wasm'));
	const drv = await driversLoader.initWin31DriversWasmFromBytes(loadBytes('vibe-win31-drivers.wasm'));
	const w16 = await win16Loader.initWin16WasmFromBytes(loadBytes('vibe-win16.wasm'));
	const ne = await neLoader.initNeWasmFromBytes(loadBytes('vibe-ne.wasm'));

	const tWin31 = performance.now();
	for (let i = 0; i < 200; i++) w31.win31_render_window(320, 200, i & 1);
	const win31Ms = performance.now() - tWin31;

	const tApps = performance.now();
	let calAcc = 0;
	for (let i = 0; i < 100_000; i++) calAcc += apps.cal_d3_to_dt(12 + (i % 80), i % 12, i % 28);
	const appsMs = performance.now() - tApps;
	assert.ok(calAcc > 0);

	const mask = new Uint8Array(driversLoader.CUR_MASK_BYTES).fill(0xaa);
	writeBuf(drv.memory, drv.win31_drivers_in_ptr(), mask);
	const tDrv = performance.now();
	let curAcc = 0;
	for (let i = 0; i < 10_000; i++) curAcc += drv.cursor_decode_1bpp(mask.length);
	const drvMs = performance.now() - tDrv;
	assert.equal(curAcc, 10_000 * driversLoader.CUR_RGBA_BYTES);

	w16.win16_reset();
	const sel = w16.win16_global_alloc(4096, 0x02);
	const tW16 = performance.now();
	let ptrAcc = 0;
	for (let i = 0; i < 250_000; i++) ptrAcc += w16.win16_far_to_linear(sel, i & 4095);
	const w16Ms = performance.now() - tW16;
	assert.ok(ptrAcc > 0);

	const neBuf = new Uint8Array(256);
	const dv = new DataView(neBuf.buffer);
	neBuf[0] = 0x4d;
	neBuf[1] = 0x5a;
	dv.setUint32(0x3c, 0x40, true);
	neBuf[0x40] = 0x4e;
	neBuf[0x41] = 0x45;
	dv.setUint16(0x40 + 0x22, 0x40, true);
	dv.setUint16(0x40 + 0x24, 0x40, true);
	dv.setUint16(0x40 + 0x26, 0x40, true);
	dv.setUint16(0x40 + 0x28, 0x40, true);
	dv.setUint16(0x40 + 0x2a, 0x40, true);
	dv.setUint16(0x40 + 0x04, 0x40, true);
	dv.setUint16(0x40 + 0x32, 4, true);
	writeBuf(ne.memory, ne.ne_buf_ptr(), neBuf);
	const tNe = performance.now();
	let neAcc = 0;
	for (let i = 0; i < 20_000; i++) neAcc += ne.ne_parse_image(neBuf.length);
	const neMs = performance.now() - tNe;
	assert.equal(neAcc, 0);

	console.log(`[bench win31] 200x render_window(320x200): ${win31Ms.toFixed(2)} ms`);
	console.log(`[bench win31-apps] 100k cal_d3_to_dt: ${appsMs.toFixed(2)} ms`);
	console.log(`[bench win31-drivers] 10k cursor_decode_1bpp: ${drvMs.toFixed(2)} ms`);
	console.log(`[bench win16] 250k far_to_linear: ${w16Ms.toFixed(2)} ms`);
	console.log(`[bench ne] 20k ne_parse_image: ${neMs.toFixed(2)} ms`);
});
