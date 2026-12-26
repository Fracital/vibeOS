// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-dos-utils.wasm
// Default-ON, opt-out via localStorage['vibebox.dosUtilsWasm'] === '0'.

export const DOS_UTILS_WASM_FLAG = 'vibebox.dosUtilsWasm';
export const DEFAULT_DOS_UTILS_WASM_URL = '/vibedos-wasm/vibe-dos-utils.wasm';

export const DOS_UTILS_IN_CAP = 16384;
export const DOS_UTILS_OUT_CAP = 16384;
export const DOS_UTILS_AUX_CAP = 1024;

// QBASIC token kinds
export const TOK_EOF = 0;
export const TOK_KEYWORD = 1;
export const TOK_IDENT = 2;
export const TOK_NUMBER = 3;
export const TOK_STRING = 4;
export const TOK_OPERATOR = 5;
export const TOK_PUNCT = 6;

// DOSSHELL directory attributes & sort keys
export const ATTR_RDONLY = 0x01;
export const ATTR_HIDDEN = 0x02;
export const ATTR_SYSTEM = 0x04;
export const ATTR_VOLID = 0x08;
export const ATTR_SUBDIR = 0x10;
export const ATTR_ARCHIVE = 0x20;

export const SORT_NAME = 0;
export const SORT_EXT = 1;
export const SORT_DATE = 2;
export const SORT_SIZE = 3;
export const SORT_DISK = 4;

// DEFRAG cluster states
export const CLUSTER_FREE = 0;
export const CLUSTER_USED_CONTIG = 1;
export const CLUSTER_USED_FRAG = 2;
export const CLUSTER_BAD = 3;
export const CLUSTER_EOF = 4;

// ANSI.SYS dimensions
export const ANSI_COLS = 80;
export const ANSI_ROWS = 25;
export const ANSI_DEFAULT_ATTR = 0x07;

// MSCDEX constants
export const ISO_SECTOR_SIZE = 2048;
export const ISO_PVD_SECTOR = 16;
export const MSCDEX_VERSION_BCD = 0x0217;
export const MSCDEX_DRIVE_CHECK_SIG = 0xadad;

export interface DosUtilsWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	dos_utils_version: () => number;
	dos_utils_in_ptr: () => number;
	dos_utils_out_ptr: () => number;
	dos_utils_aux_ptr: () => number;

	// EDIT.COM / QBASIC
	edit_reset: () => void;
	edit_load_text: (inLen: number) => number;
	edit_insert_char: (ch: number) => number;
	edit_backspace: () => number;
	edit_delete_line: () => number;
	edit_move_cursor: (dLine: number, dCol: number) => void;
	edit_num_lines: () => number;
	edit_cur_line: () => number;
	edit_cur_col: () => number;
	edit_export_text: () => number;
	qbasic_tokenize_line: (inLen: number) => number;

	// DOSSHELL
	dosshell_sort_entries: (
		inLen: number,
		sortKey: number,
		descending: number,
		dirsFirst: number,
	) => number;
	dosshell_ini_get: (iniLen: number, secLen: number, keyLen: number) => number;

	// DEFRAG
	defrag_analyze: (fatLen: number, numClusters: number, isFat16: number) => number;
	defrag_free_clusters: () => number;
	defrag_used_clusters: () => number;
	defrag_bad_clusters: () => number;
	defrag_fragmented_links: () => number;
	defrag_plan_compact: (fatLen: number, numClusters: number, isFat16: number) => number;

	// SCANDISK
	scandisk_check_fat: (
		fatLen: number,
		numClusters: number,
		isFat16: number,
		headsLen: number,
	) => number;
	scandisk_cross_linked: () => number;
	scandisk_cycles: () => number;
	scandisk_bad_links: () => number;
	scandisk_orphan_clusters: () => number;

	// ANSI.SYS
	ansi_reset: () => void;
	ansi_feed: (inLen: number) => void;
	ansi_cursor_row: () => number;
	ansi_cursor_col: () => number;
	ansi_attr: () => number;
	ansi_cell: (row: number, col: number) => number;
	ansi_dsr_requests: () => number;
	ansi_format_cpr: () => number;

	// MSCDEX ISO9660
	mscdex_parse_pvd: (inLen: number) => number;
	mscdex_pvd_root_lba: () => number;
	mscdex_pvd_root_len: () => number;
	mscdex_pvd_volume_space: () => number;
	mscdex_list_dir: (inLen: number) => number;
	mscdex_int2f: (ax: number, cx: number, driveCount: number, firstDrive: number) => number;
}

let cachedExports: DosUtilsWasmExports | null = null;

export function isDosUtilsWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(DOS_UTILS_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetDosUtilsWasmForTest(): void {
	cachedExports = null;
}

export async function initDosUtilsWasmFromBytes(
	bytes: BufferSource,
): Promise<DosUtilsWasmExports | null> {
	if (!isDosUtilsWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-dos-utils.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as DosUtilsWasmExports;
	return cachedExports;
}

export async function initDosUtilsWasmFromUrl(
	url: string = DEFAULT_DOS_UTILS_WASM_URL,
): Promise<DosUtilsWasmExports | null> {
	if (!isDosUtilsWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initDosUtilsWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}
