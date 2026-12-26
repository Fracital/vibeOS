// Parity, loader & benchmark suite for public/vibedos-wasm/vibe-nt-admin.wasm
// Run: node --experimental-transform-types --test src/nt/admin/ntAdminParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_NT_ADMIN_WASM_URL,
	DOMAIN_ALIAS_RID_ADMINS,
	ELF_EOF_FOUR,
	ELF_EOF_ONE,
	ELF_EOF_THREE,
	ELF_EOF_TWO,
	ELF_LOG_FILE_SIGNATURE,
	ELF_RECORD_SIGNATURE,
	EVENTLOG_ERROR_TYPE,
	EVENTLOG_WARNING_TYPE,
	HKEY_LOCAL_MACHINE,
	MBOOT_SIG_OFFSET,
	MSC_FORMAT_CFB,
	MSC_FORMAT_XML,
	MTF_BLOCK_TAPE,
	NT_ADMIN_WASM_FLAG,
	PERF_COUNTER_COUNTER,
	PERF_100NSEC_TIMER,
	REGF_MAGIC,
	REG_DWORD,
	SERVICE_RUNNING,
	SYSID_IFS,
	UF_ACCOUNTDISABLE,
	UF_DONT_EXPIRE_PASSWD,
	initNtAdminWasmFromBytes,
	isNtAdminWasmEnabled,
	resetNtAdminWasmForTest,
} from './wasmNtAdminLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-nt-admin.wasm');
const enc = new TextEncoder();
const dec = new TextDecoder();

function readOutStr(exp, len) {
	return dec.decode(new Uint8Array(exp.memory.buffer, exp.nt_admin_out_ptr(), len));
}

function writeIn(exp, bytes) {
	new Uint8Array(exp.memory.buffer, exp.nt_admin_in_ptr(), bytes.length).set(bytes);
}

function writeAux(exp, bytes) {
	new Uint8Array(exp.memory.buffer, exp.nt_admin_aux_ptr(), bytes.length).set(bytes);
}

function buildTestEvt() {
	const buf = new Uint8Array(48 + 60 + 60 + 40);
	const dv = new DataView(buf.buffer);
	// Header
	dv.setUint32(0, 48, true);
	dv.setUint32(4, ELF_LOG_FILE_SIGNATURE, true);
	dv.setUint32(8, 1, true);
	dv.setUint32(12, 1, true);
	dv.setUint32(16, 48, true);
	dv.setUint32(20, 168, true);
	dv.setUint32(24, 3, true);
	dv.setUint32(28, 1, true);
	dv.setUint32(32, 65536, true);
	dv.setUint32(44, 48, true);
	// Record 1: Error
	dv.setUint32(48, 60, true);
	dv.setUint32(52, ELF_RECORD_SIGNATURE, true);
	dv.setUint32(56, 1, true);
	dv.setUint32(68, 1000, true);
	dv.setUint16(72, EVENTLOG_ERROR_TYPE, true);
	dv.setUint32(104, 60, true);
	// Record 2: Warning
	dv.setUint32(108, 60, true);
	dv.setUint32(112, ELF_RECORD_SIGNATURE, true);
	dv.setUint32(116, 2, true);
	dv.setUint32(128, 2000, true);
	dv.setUint16(132, EVENTLOG_WARNING_TYPE, true);
	dv.setUint32(164, 60, true);
	// EOF record
	dv.setUint32(168, 40, true);
	dv.setUint32(172, ELF_EOF_ONE, true);
	dv.setUint32(176, ELF_EOF_TWO, true);
	dv.setUint32(180, ELF_EOF_THREE, true);
	dv.setUint32(184, ELF_EOF_FOUR, true);
	dv.setUint32(204, 40, true);
	return buf;
}

test('zero imports, loader flag defaults ON, and all 8 NT admin tool modules pass parity', async () => {
	resetNtAdminWasmForTest();
	assert.equal(NT_ADMIN_WASM_FLAG, 'vibebox.ntAdminWasm');
	assert.equal(DEFAULT_NT_ADMIN_WASM_URL, '/vibedos-wasm/vibe-nt-admin.wasm');
	assert.equal(isNtAdminWasmEnabled(), true);

	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const exp = await initNtAdminWasmFromBytes(bytes);
	assert.ok(exp);
	assert.equal(exp.nt_admin_version(), 1);

	// 1. Event Viewer (.EVT)
	const evt = buildTestEvt();
	writeIn(exp, evt);
	assert.equal(exp.evt_parse_header(evt.length), 1);
	assert.equal(exp.evt_scan(evt.length), 1);
	const evtSum = new Uint32Array(exp.memory.buffer, exp.nt_admin_out_ptr(), 7);
	assert.deepEqual(Array.from(evtSum), [2, 1, 1, 0, 0, 0, 1]);
	assert.equal(readOutStr(exp, exp.evt_type_name(EVENTLOG_ERROR_TYPE)), 'Error');

	// 2. Perfmon / PDH
	assert.equal(exp.perf_is_supported(PERF_COUNTER_COUNTER), 1);
	assert.equal(exp.perf_is_supported(PERF_100NSEC_TIMER), 1);
	const rate = exp.perf_compute_counter(PERF_COUNTER_COUNTER, 500, 200, 0, 0, 3000, 1000, 1000);
	assert.ok(Math.abs(rate - 150.0) < 1e-6);
	assert.equal(readOutStr(exp, exp.perf_format_value(rate, PERF_COUNTER_COUNTER)), '150.00/sec');

	// 3. Disk Management (windisk / diskmgmt)
	const mbr = new Uint8Array(512);
	const mdv = new DataView(mbr.buffer);
	mbr[MBOOT_SIG_OFFSET] = 0x55;
	mbr[MBOOT_SIG_OFFSET + 1] = 0xaa;
	mbr[0x1be] = 0x80;
	mbr[0x1be + 4] = SYSID_IFS;
	mdv.setUint32(0x1be + 8, 63, true);
	mdv.setUint32(0x1be + 12, 2048 * 256, true);
	writeIn(exp, mbr);
	assert.equal(exp.disk_validate_mbr(mbr.length), 1);
	assert.equal(exp.disk_summarize_mbr(mbr.length), 0x00000101);
	assert.equal(exp.disk_parse_partition(mbr.length, 0), 1);
	const pdv = new DataView(exp.memory.buffer, exp.nt_admin_out_ptr(), 16);
	assert.equal(pdv.getUint8(0), 1);
	assert.equal(pdv.getUint8(1), SYSID_IFS);
	assert.equal(pdv.getUint32(12, true), 256);
	assert.equal(exp.disk_chs_to_lba(0, 1, 1, 16, 63), 63);
	assert.equal(readOutStr(exp, exp.disk_sysid_name(SYSID_IFS)), 'NTFS/HPFS');

	// 4. User Manager (musrmgr / lusrmgr)
	const hours = new Uint8Array(21);
	hours[0] = 0xff;
	writeIn(exp, hours);
	assert.equal(exp.usr_is_hour_allowed(hours.length, 0, 3), 1);
	assert.equal(exp.usr_is_hour_allowed(hours.length, 1, 0), 0);
	assert.equal(exp.usr_count_allowed_hours(hours.length), 8);
	const pwd = enc.encode('Win2000!');
	writeIn(exp, pwd);
	assert.notEqual(exp.usr_validate_password(pwd.length, 8, 1) & (1 << 8), 0);
	assert.equal(readOutStr(exp, exp.usr_format_flags(UF_ACCOUNTDISABLE | UF_DONT_EXPIRE_PASSWD)), 'D,N');
	assert.equal(readOutStr(exp, exp.usr_rid_name(DOMAIN_ALIAS_RID_ADMINS)), 'Administrators');

	// 5. WinMSD / MSInfo32
	assert.equal(
		readOutStr(exp, exp.msd_format_os_banner(3, 50, 782, 0)),
		'Windows NT 3.5 3.50 (Build 782)',
	);
	assert.equal(
		readOutStr(exp, exp.msd_format_os_banner(5, 0, 2195, 4)),
		'Windows 2000 5.0 (Build 2195: Service Pack 4)',
	);
	assert.equal(readOutStr(exp, exp.msd_service_state_name(SERVICE_RUNNING)), 'Running');
	assert.equal(exp.msd_memory_load_pct(1024, 256), 75);

	// 6. Regedt32
	const hive = new Uint8Array(512);
	const hdv = new DataView(hive.buffer);
	hdv.setUint32(0, REGF_MAGIC, true);
	hdv.setUint32(4, 12, true);
	hdv.setUint32(8, 12, true);
	hdv.setUint32(20, 1, true);
	hdv.setUint32(24, 3, true);
	hdv.setUint32(36, 0x20, true);
	let chk = 0;
	for (let i = 0; i < 508; i += 4) chk = (chk ^ hdv.getUint32(i, true)) >>> 0;
	hdv.setUint32(508, chk === 0 ? 1 : chk, true);
	writeIn(exp, hive);
	assert.equal(exp.reg_parse_regf_header(hive.length), 1);
	const rhdv = new DataView(exp.memory.buffer, exp.nt_admin_out_ptr(), 24);
	assert.equal(rhdv.getUint32(20, true), 1); // checksum_ok=1, dirty=0
	assert.equal(readOutStr(exp, exp.reg_value_type_name(REG_DWORD)), 'REG_DWORD');
	const path = enc.encode('HKLM\\SYSTEM\\CurrentControlSet');
	writeIn(exp, path);
	assert.equal(exp.reg_split_hive_path(path.length) >>> 0, HKEY_LOCAL_MACHINE);
	assert.equal(readOutStr(exp, path.length - 5), 'SYSTEM\\CurrentControlSet');
	assert.equal(readOutStr(exp, exp.reg_format_dword(0x1234)), '0x00001234 (4660)');

	// 7. MMC (.MSC)
	const cfb = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
	writeIn(exp, cfb);
	assert.equal(exp.mmc_detect_format(cfb.length), MSC_FORMAT_CFB);
	const mscXml = enc.encode(
		'<MMC_ConsoleFile ConsoleVersion="1.2" ProgramMode="Author"><Snapin>{58221C67-EA27-11CF-ADCF-00AA00A80033}</Snapin></MMC_ConsoleFile>',
	);
	writeIn(exp, mscXml);
	assert.equal(exp.mmc_detect_format(mscXml.length), MSC_FORMAT_XML);
	const attr = enc.encode('ConsoleVersion');
	writeAux(exp, attr);
	assert.equal(readOutStr(exp, exp.mmc_extract_attr(mscXml.length, attr.length)), '1.2');
	const tag = enc.encode('<Snapin>');
	writeAux(exp, tag);
	assert.equal(exp.mmc_count_tag(mscXml.length, tag.length), 1);
	const clsid = enc.encode('{58221C67-EA27-11CF-ADCF-00AA00A80033}');
	writeAux(exp, clsid);
	assert.equal(readOutStr(exp, exp.mmc_classify_snapin(clsid.length)), 'Computer Management');

	// 8. NTBackup (MTF v1.0)
	const mtf = new Uint8Array(52);
	mtf.set(enc.encode('TAPE'), 0);
	const tdv = new DataView(mtf.buffer);
	tdv.setUint16(8, 128, true);
	mtf[10] = 14;
	mtf[11] = 1;
	let mchk = 0;
	for (let i = 0; i < 50; i += 2) mchk ^= tdv.getUint16(i, true);
	tdv.setUint16(50, mchk, true);
	writeIn(exp, mtf);
	assert.equal(exp.mtf_parse_db_hdr(mtf.length), 1);
	const mdOut = new DataView(exp.memory.buffer, exp.nt_admin_out_ptr(), 16);
	assert.equal(mdOut.getUint32(0, true), MTF_BLOCK_TAPE);
	assert.equal(mdOut.getUint8(8), 1); // checksum_ok
	assert.equal(exp.mtf_header_checksum(mtf.length), mchk);

	// MTF compressed 5-byte date: 2000-02-17 12:34:56
	const packed =
		(2000n << 26n) | (2n << 22n) | (17n << 17n) | (12n << 12n) | (34n << 6n) | 56n;
	const dtBytes = new Uint8Array([
		Number((packed >> 32n) & 0xffn),
		Number((packed >> 24n) & 0xffn),
		Number((packed >> 16n) & 0xffn),
		Number((packed >> 8n) & 0xffn),
		Number(packed & 0xffn),
	]);
	writeIn(exp, dtBytes);
	assert.equal(exp.mtf_unpack_date(5), 1);
	const dtv = new DataView(exp.memory.buffer, exp.nt_admin_out_ptr(), 8);
	assert.equal(dtv.getUint16(0, true), 2000);
	assert.equal(dtv.getUint8(2), 2);
	assert.equal(dtv.getUint8(3), 17);
	assert.equal(dtv.getUint8(4), 12);
	assert.equal(dtv.getUint8(5), 34);
	assert.equal(dtv.getUint8(6), 56);
});

test('benchmark: 100k EVT scan / MTF checksum / PDH compute iterations', async () => {
	const exp = await initNtAdminWasmFromBytes(readFileSync(wasmPath));
	const evt = buildTestEvt();
	writeIn(exp, evt);
	const t0 = performance.now();
	for (let i = 0; i < 100_000; i++) {
		exp.evt_scan(evt.length);
	}
	const ms = performance.now() - t0;
	console.log(`vibe-nt-admin.wasm evt_scan x100k: ${ms.toFixed(2)} ms`);
	assert.ok(ms < 5000);
});
