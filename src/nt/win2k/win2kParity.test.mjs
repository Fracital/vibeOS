import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
	BTN_LEFT,
	ELF_LOG_FILE_SIGNATURE,
	ELF_RECORD_SIGNATURE,
	HKEY_CURRENT_USER,
	HKEY_LOCAL_MACHINE,
	HTCAPTION,
	HTCLIENT,
	HTCLOSE,
	HTMAXBUTTON,
	HTMINBUTTON,
	HTSYSMENU,
	HTTOPLEFT,
	HTTOPRIGHT,
	MMC_SNAPIN_COMPMGMT,
	MMC_SNAPIN_EVENTVWR,
	MMC_SNAPIN_SERVICES,
	MOUSE_MOVE_ABSOLUTE,
	MOUSE_MOVE_RELATIVE,
	PIPE_TYPE_BYTE,
	PIPE_TYPE_MESSAGE,
	WIN2K_NT_BUILD,
	WIN2K_NT_MAJOR,
	WIN2K_NT_MINOR,
	WIN2K_OB_HASH_BUCKETS,
	initWin2kWasmFromBytes,
	isWin2kWasmEnabled,
	resetWin2kWasmForTest,
} from './wasmWin2kLoader.ts';

const WASM_PATH = path.resolve(process.cwd(), 'public/vibedos-wasm/vibe-win2k.wasm');
const enc = new TextEncoder();
const dec = new TextDecoder();

function writeIn(w, bytes) {
	const buf = new Uint8Array(w.memory.buffer, w.win2k_in_ptr(), bytes.length);
	buf.set(bytes);
	return bytes.length;
}

function readOut(w, len) {
	return new Uint8Array(w.memory.buffer, w.win2k_out_ptr(), len).slice();
}

test('vibe-win2k.wasm has zero imports and default-ON loader', async () => {
	resetWin2kWasmForTest();
	assert.equal(isWin2kWasmEnabled(), true);
	const bytes = fs.readFileSync(WASM_PATH);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const w = await initWin2kWasmFromBytes(bytes);
	assert.ok(w);
	assert.equal(w.win2k_wasm_version(), 1);
	assert.equal(w.win2k_nt_major(), WIN2K_NT_MAJOR);
	assert.equal(w.win2k_nt_minor(), WIN2K_NT_MINOR);
	assert.equal(w.win2k_nt_build(), WIN2K_NT_BUILD);
});

test('Object Manager hash and directory operations match NT 5.0 obdir.c', async () => {
	const w = await initWin2kWasmFromBytes(fs.readFileSync(WASM_PATH));
	assert.ok(w);
	w.win2k_ob_clear();

	const upper = writeIn(w, enc.encode('\\BaseNamedObjects\\Win2kMutex'));
	const hUpper = w.win2k_ob_hash_name(upper);
	assert.ok(hUpper < WIN2K_OB_HASH_BUCKETS);
	const lower = writeIn(w, enc.encode('\\basenamedobjects\\win2kmutex'));
	const hLower = w.win2k_ob_hash_name(lower);
	assert.equal(hUpper, hLower);

	const ins = w.win2k_ob_insert(lower, 1, 0x2195);
	assert.ok(ins >= 0);
	assert.equal(w.win2k_ob_count(), 1);

	const q = writeIn(w, enc.encode('\\BASENAMEDOBJECTS\\WIN2KMUTEX'));
	assert.equal(w.win2k_ob_lookup(q), 0x2195);
	assert.equal(w.win2k_ob_remove(q), 1);
	assert.equal(w.win2k_ob_lookup(q), 0);
	assert.equal(w.win2k_ob_count(), 0);
});

test('Named pipe byte and message modes', async () => {
	const w = await initWin2kWasmFromBytes(fs.readFileSync(WASM_PATH));
	assert.ok(w);
	w.win2k_pipe_reset();

	const hByte = w.win2k_pipe_create(PIPE_TYPE_BYTE);
	assert.ok(hByte > 0);
	const payload = enc.encode('NT5.0-PIPE');
	assert.equal(w.win2k_pipe_write(hByte, writeIn(w, payload)), payload.length);
	assert.equal(w.win2k_pipe_available(hByte), payload.length);
	assert.equal(w.win2k_pipe_read(hByte, 64), payload.length);
	assert.equal(dec.decode(readOut(w, payload.length)), 'NT5.0-PIPE');

	const hMsg = w.win2k_pipe_create(PIPE_TYPE_MESSAGE);
	assert.ok(hMsg > 0);
	const msg = enc.encode('RPCMSG');
	assert.equal(w.win2k_pipe_write(hMsg, writeIn(w, msg)), msg.length);
	assert.equal(w.win2k_pipe_read(hMsg, 64), msg.length);
	assert.equal(dec.decode(readOut(w, msg.length)), 'RPCMSG');
});

test('win32k mouclass/HID pointer absolute, relative, and duplicate-cursor suppression', async () => {
	const w = await initWin2kWasmFromBytes(fs.readFileSync(WASM_PATH));
	assert.ok(w);
	w.win2k_pointer_reset(1024, 768);

	const absPacked = w.win2k_pointer_report(MOUSE_MOVE_ABSOLUTE, 65535, 32768, BTN_LEFT, 120) >>> 0;
	assert.equal(absPacked >>> 16, 1023);
	const absY = absPacked & 0xffff;
	assert.ok(Math.abs(absY - 383) <= 1);

	const relPacked = w.win2k_pointer_report(MOUSE_MOVE_RELATIVE, -23, 17, 0, 0) >>> 0;
	assert.equal(relPacked >>> 16, 1000);
	assert.equal(relPacked & 0xffff, absY + 17);

	assert.equal(w.win2k_pointer_should_draw_guest(), 1);
	w.win2k_pointer_set_suppressed(1);
	assert.equal(w.win2k_pointer_should_draw_guest(), 0);
	assert.equal(w.win2k_pointer_clip_rect(0, 0), 0);

	w.win2k_pointer_set_suppressed(0);
	assert.equal(w.win2k_pointer_should_draw_guest(), 1);
	assert.equal(w.win2k_pointer_clip_rect(0, 0), 1);
});

test('Classic Win2k 3D-bevel gradient caption renderer and WM_NCHITTEST + benchmark', async () => {
	const w = await initWin2kWasmFromBytes(fs.readFileSync(WASM_PATH));
	assert.ok(w);

	assert.equal(w.win2k_nc_hittest(0, 0, 320, 32, 1), HTTOPLEFT);
	assert.equal(w.win2k_nc_hittest(319, 0, 320, 32, 1), HTTOPRIGHT);
	assert.equal(w.win2k_nc_hittest(10, 10, 320, 32, 1), HTSYSMENU);
	assert.equal(w.win2k_nc_hittest(100, 10, 320, 32, 1), HTCAPTION);
	assert.equal(w.win2k_nc_hittest(306, 10, 320, 32, 1), HTCLOSE);
	assert.equal(w.win2k_nc_hittest(288, 10, 320, 32, 1), HTMAXBUTTON);
	assert.equal(w.win2k_nc_hittest(272, 10, 320, 32, 1), HTMINBUTTON);
	assert.equal(w.win2k_nc_hittest(100, 26, 320, 32, 1), HTCLIENT);

	const bytesWritten = w.win2k_render_caption_chrome(320, 32, 1);
	assert.equal(bytesWritten, 320 * 32 * 4);
	const fb = new Uint8Array(w.memory.buffer, w.win2k_fb_ptr(), bytesWritten);
	const leftOff = (4 * 320 + 4) * 4;
	assert.deepEqual([...fb.slice(leftOff, leftOff + 4)], [0x0a, 0x24, 0x6a, 0xff]);

	const t0 = performance.now();
	for (let i = 0; i < 200; i++) {
		w.win2k_render_caption_chrome(320, 32, i & 1);
	}
	const elapsed = performance.now() - t0;
	console.log(`bench: 200x win2k 320x32 chrome renders in ${elapsed.toFixed(2)} ms`);
});

test('Admin helpers: mmc, regedt32, taskmgr, winmsd, eventvwr', async () => {
	const w = await initWin2kWasmFromBytes(fs.readFileSync(WASM_PATH));
	assert.ok(w);

	assert.equal(w.win2k_mmc_resolve_snapin(writeIn(w, enc.encode('eventvwr.msc'))), MMC_SNAPIN_EVENTVWR);
	assert.equal(w.win2k_mmc_resolve_snapin(writeIn(w, enc.encode('services.msc'))), MMC_SNAPIN_SERVICES);
	assert.equal(w.win2k_mmc_resolve_snapin(writeIn(w, enc.encode('compmgmt.msc'))), MMC_SNAPIN_COMPMGMT);

	assert.equal(
		w.win2k_regedt32_classify_root(writeIn(w, enc.encode('HKLM\\SYSTEM\\CurrentControlSet'))) >>> 0,
		HKEY_LOCAL_MACHINE,
	);
	assert.equal(
		w.win2k_regedt32_classify_root(writeIn(w, enc.encode('HKEY_CURRENT_USER\\Environment'))) >>> 0,
		HKEY_CURRENT_USER,
	);

	w.win2k_taskmgr_reset();
	assert.equal(w.win2k_taskmgr_sample_cpu(100n, 100n, 0n), 0);
	assert.equal(w.win2k_taskmgr_sample_cpu(125n, 150n, 50n), 75);
	assert.equal(w.win2k_taskmgr_copy_history(), 2);
	const hist = readOut(w, 2);
	assert.deepEqual([...hist], [0, 75]);

	const summaryLen = w.win2k_winmsd_format_summary(512, 4);
	assert.equal(dec.decode(readOut(w, summaryLen)), 'Windows 2000 NT 5.0.2195 CPUs=4 RAM=512MB');

	const hdr = new Uint8Array(48);
	const hdrView = new DataView(hdr.buffer);
	hdrView.setUint32(0, 48, true);
	hdrView.setUint32(4, ELF_LOG_FILE_SIGNATURE, true);
	assert.equal(w.win2k_elf_validate_header(writeIn(w, hdr)), 1);

	const rec = new Uint8Array(56);
	const recView = new DataView(rec.buffer);
	recView.setUint32(0, 56, true);
	recView.setUint32(4, ELF_RECORD_SIGNATURE, true);
	recView.setUint32(8, 7, true);
	recView.setUint32(20, 6005, true);
	recView.setUint16(24, 4, true);
	assert.equal(w.win2k_eventvwr_parse_record(writeIn(w, rec)), 1);
	const parsed = new DataView(readOut(w, 20).buffer);
	assert.equal(parsed.getUint32(4, true), 7);
	assert.equal(parsed.getUint32(12, true), 6005);
	assert.equal(parsed.getUint32(16, true), 4);
});
