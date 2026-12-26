// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-nt-admin.wasm
// Default-ON, opt-out via localStorage['vibebox.ntAdminWasm'] === '0'.

export const NT_ADMIN_WASM_FLAG = 'vibebox.ntAdminWasm';
export const DEFAULT_NT_ADMIN_WASM_URL = '/vibedos-wasm/vibe-nt-admin.wasm';

export const NT_ADMIN_IN_CAP = 8192;
export const NT_ADMIN_OUT_CAP = 4096;
export const NT_ADMIN_AUX_CAP = 512;

// Event Viewer (.EVT) constants (win2k/private/eventlog/server/elfdef.h, WINNT.H)
export const ELF_LOG_FILE_SIGNATURE = 0x654c664c; // "LfLe"
export const ELF_RECORD_SIGNATURE = 0x654c6652; // "RfLe"
export const ELF_LOGFILE_HEADER_SIZE = 48;
export const ELF_EOF_RECORD_SIZE = 40;
export const ELF_EOF_ONE = 0x11111111;
export const ELF_EOF_TWO = 0x22222222;
export const ELF_EOF_THREE = 0x33333333;
export const ELF_EOF_FOUR = 0x44444444;
export const EVENTLOG_SUCCESS = 0x0000;
export const EVENTLOG_ERROR_TYPE = 0x0001;
export const EVENTLOG_WARNING_TYPE = 0x0002;
export const EVENTLOG_INFORMATION_TYPE = 0x0004;
export const EVENTLOG_AUDIT_SUCCESS = 0x0008;
export const EVENTLOG_AUDIT_FAILURE = 0x0010;

// Perfmon / PDH constants (NT-782/PUBLIC/SDK/INC/WINPERF.H)
export const PERF_COUNTER_COUNTER = 0x10410400;
export const PERF_COUNTER_TIMER = 0x20410500;
export const PERF_COUNTER_BULK_COUNT = 0x10410500;
export const PERF_COUNTER_RAWCOUNT = 0x00010000;
export const PERF_COUNTER_LARGE_RAWCOUNT = 0x00010100;
export const PERF_SAMPLE_FRACTION = 0x20c20400;
export const PERF_COUNTER_TIMER_INV = 0x21410500;
export const PERF_100NSEC_TIMER = 0x20510500;
export const PERF_100NSEC_TIMER_INV = 0x21510500;
export const PERF_AVERAGE_TIMER = 0x30020400;
export const PERF_RAW_FRACTION = 0x20020400;

// Disk Management (windisk / diskmgmt) constants (FDCONST.H / FDTYPES.H)
export const MBOOT_SIG_OFFSET = 0x1fe;
export const SYSID_UNUSED = 0x00;
export const SYSID_EXTENDED = 0x05;
export const SYSID_BIGFAT = 0x06;
export const SYSID_IFS = 0x07;
export const SYSID_FAT32 = 0x0b;
export const SYSID_FAT32_LBA = 0x0c;
export const SYSID_FT = 0x80;

// User Manager (musrmgr / lusrmgr) constants
export const UF_ACCOUNTDISABLE = 0x0002;
export const UF_LOCKOUT = 0x0010;
export const UF_PASSWD_NOTREQD = 0x0020;
export const UF_PASSWD_CANT_CHANGE = 0x0040;
export const UF_DONT_EXPIRE_PASSWD = 0x00010000;
export const UF_PASSWORD_EXPIRED = 0x00800000;
export const DOMAIN_USER_RID_ADMIN = 500;
export const DOMAIN_ALIAS_RID_ADMINS = 544;

// WinMSD service states
export const SERVICE_STOPPED = 1;
export const SERVICE_RUNNING = 4;
export const SERVICE_PAUSED = 7;

// Regedt32 constants
export const HKEY_CLASSES_ROOT = 0x80000000;
export const HKEY_CURRENT_USER = 0x80000001;
export const HKEY_LOCAL_MACHINE = 0x80000002;
export const HKEY_USERS = 0x80000003;
export const HKEY_CURRENT_CONFIG = 0x80000005;
export const REG_SZ = 1;
export const REG_BINARY = 3;
export const REG_DWORD = 4;
export const REGF_MAGIC = 0x66676572; // "regf"

// MMC (.MSC) constants
export const MSC_FORMAT_UNKNOWN = 0;
export const MSC_FORMAT_CFB = 1;
export const MSC_FORMAT_XML = 2;

// NTBackup (MTF v1.0) constants (NT-782/PRIVATE/UTILS/NTBACKUP/INC/MTF.H)
export const MTF_BLOCK_TAPE = 1;
export const MTF_BLOCK_VOLB = 2;
export const MTF_BLOCK_SSET = 3;
export const MTF_BLOCK_ESET = 4;
export const MTF_BLOCK_FILE = 7;

export interface NtAdminWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	nt_admin_version: () => number;
	nt_admin_in_ptr: () => number;
	nt_admin_out_ptr: () => number;
	nt_admin_aux_ptr: () => number;

	// Event Viewer
	evt_parse_header: (len: number) => number;
	evt_scan: (len: number) => number;
	evt_type_name: (eventType: number) => number;

	// Perfmon / PDH
	perf_is_supported: (counterType: number) => number;
	perf_compute_counter: (
		counterType: number,
		newVal: number,
		oldVal: number,
		newBase: number,
		oldBase: number,
		newTime: number,
		oldTime: number,
		timeFreq: number,
	) => number;
	perf_format_value: (value: number, counterType: number) => number;

	// Disk Management
	disk_validate_mbr: (len: number) => number;
	disk_summarize_mbr: (len: number) => number;
	disk_parse_partition: (len: number, index: number) => number;
	disk_chs_to_lba: (cyl: number, head: number, sector: number, hpc: number, spt: number) => number;
	disk_sysid_name: (sysId: number) => number;

	// User Manager
	usr_is_hour_allowed: (len: number, day: number, hour: number) => number;
	usr_count_allowed_hours: (len: number) => number;
	usr_validate_password: (len: number, minLen: number, requireComplex: number) => number;
	usr_format_flags: (uf: number) => number;
	usr_rid_name: (rid: number) => number;

	// WinMSD / MSInfo32
	msd_format_os_banner: (major: number, minor: number, build: number, spMajor: number) => number;
	msd_service_state_name: (state: number) => number;
	msd_memory_load_pct: (totalKb: number, availKb: number) => number;

	// Regedt32
	reg_parse_regf_header: (len: number) => number;
	reg_value_type_name: (regType: number) => number;
	reg_split_hive_path: (len: number) => number;
	reg_format_dword: (v: number) => number;

	// MMC
	mmc_detect_format: (len: number) => number;
	mmc_extract_attr: (xmlLen: number, attrLen: number) => number;
	mmc_count_tag: (xmlLen: number, tagLen: number) => number;
	mmc_classify_snapin: (clsidLen: number) => number;

	// NTBackup (MTF v1.0)
	mtf_parse_db_hdr: (len: number) => number;
	mtf_header_checksum: (len: number) => number;
	mtf_unpack_date: (len: number) => number;
	mtf_parse_stream_hdr: (len: number) => number;
}

let cachedExports: NtAdminWasmExports | null = null;

export function isNtAdminWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(NT_ADMIN_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetNtAdminWasmForTest(): void {
	cachedExports = null;
}

export async function initNtAdminWasmFromBytes(
	bytes: BufferSource,
): Promise<NtAdminWasmExports | null> {
	if (!isNtAdminWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-nt-admin.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as NtAdminWasmExports;
	return cachedExports;
}

export async function initNtAdminWasmFromUrl(
	url: string = DEFAULT_NT_ADMIN_WASM_URL,
): Promise<NtAdminWasmExports | null> {
	if (!isNtAdminWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initNtAdminWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getNtAdminWasmExports(): NtAdminWasmExports | null {
	return cachedExports;
}
