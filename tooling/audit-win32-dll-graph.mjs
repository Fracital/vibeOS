#!/usr/bin/env node
// Pure Node.js audit of Win32 DLL emulation, HLE, and recomp surfaces across:
//   - rust/crates/vibe-win/src/
//   - rust/crates/vibe-wasm/src/
//   - rust/crates/vibe-box/src/
//   - src/dos/
//
// Builds a per-DLL export and caller dependency graph for the 14 core Win32 DLLs,
// flags stubbed and missing APIs, writes /tmp/vibeos-tree-audit/dll-graph.json,
// and prints a concise summary.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const OUTPUT_DIR = '/tmp/vibeos-tree-audit';
const OUTPUT_JSON = path.join(OUTPUT_DIR, 'dll-graph.json');

const SCAN_ROOTS = [
	{ id: 'vibe-win', dir: 'rust/crates/vibe-win/src', lang: 'rust' },
	{ id: 'vibe-wasm', dir: 'rust/crates/vibe-wasm/src', lang: 'rust' },
	{ id: 'vibe-box', dir: 'rust/crates/vibe-box/src', lang: 'rust' },
	{ id: 'src-dos', dir: 'src/dos', lang: 'ts' },
];

const TARGET_DLLS = [
	'ntdll',
	'kernel32',
	'user32',
	'gdi32',
	'comctl32',
	'comdlg32',
	'shell32',
	'shlwapi',
	'advapi32',
	'uxtheme',
	'dwmapi',
	'winmm',
	'ole32',
	'wininet',
];

const TARGET_DLL_SET = new Set(TARGET_DLLS);

// Alias normalization for forwarder/umbrella DLL names.
const DLL_ALIASES = {
	kernelbase: 'kernel32',
	win32u: 'user32',
	oleaut32: 'ole32',
	combase: 'ole32',
	sechost: 'advapi32',
	shcore: 'shlwapi',
};

// Path-based ownership rules mapping source subtrees to the DLLs they implement.
const PATH_OWNERSHIP_RULES = [
	{ dll: 'ntdll', patterns: [/\/ntdll\/(?:mod|ntdll)\.rs$/, /\/pe_native_loader\//, /\/runtime\/hle\.rs$/, /^src\/dos\/guestKernelHle(?:64)?\.ts$/] },
	{ dll: 'kernel32', patterns: [/\/kernel32_hot\//, /\/ntdll\/(?:kernel32|pipes)\.rs$/, /\/console\//, /\/cmd_conhost_exact\//, /\/storage_disk_fs_dlls\//, /^src\/dos\/guestKernelHle(?:64)?\.ts$/] },
	{ dll: 'user32', patterns: [/\/user32_hot\//, /\/win32k\//, /\/nt51_win32k_gdi\//, /\/recomp\/gaps\/win32_(?:clipboard|kbd)_/, /\/recomp\/subsystems\/global_hotkeys\.rs$/, /^src\/dos\/(?:explorerHlePatches|uiShellHleLive|win32kHle)\.ts$/] },
	{ dll: 'gdi32', patterns: [/\/gdi32_hot\//, /\/gdi_full\//, /\/gdiplus_comdlg_usp\//, /\/nt51_win32k_gdi\//, /^src\/dos\/(?:uiShellHleLive|win32kHle)\.ts$/] },
	{ dll: 'comctl32', patterns: [/\/comctl32_exact\//, /\/nt51_comctl_comdlg\//, /\/recomp\/gaps\/comctl32_/, /\/controls\//, /^src\/dos\/uiShellHleLive\.ts$/] },
	{ dll: 'comdlg32', patterns: [/\/recomp\/gaps\/comdlg32_/, /\/nt51_comctl_comdlg\//, /\/gdiplus_comdlg_usp\//, /\/shell_dialogs_exact\//] },
	{ dll: 'shell32', patterns: [/\/shell32_hot\//, /\/nt51_shell32_vfs\//, /\/recomp\/shell32\//, /\/recomp\/gaps\/shell32_shlwapi_/, /\/shell\//, /\/shellinfra\//, /\/shell_ui_legacy_dlls\//, /^src\/dos\/explorerHlePatches\.ts$/] },
	{ dll: 'shlwapi', patterns: [/\/recomp\/gaps\/shell32_shlwapi_/, /\/shell32_hot\//, /^src\/dos\/uiShellHleLive\.ts$/] },
	{ dll: 'advapi32', patterns: [/\/advapi32_hot\//, /\/ntdll\/security\.rs$/, /\/recomp\/gaps\/advapi32_/, /\/auth_sec\//, /\/services\//] },
	{ dll: 'uxtheme', patterns: [/\/uxtheme_exact\//, /\/luna_exact\//, /\/recomp\/uxtheme\.rs$/, /^src\/dos\/uiShellHleLive\.ts$/] },
	{ dll: 'dwmapi', patterns: [/\/dwm_api\//, /\/dwm_exact\//, /\/recomp\/dwm\//, /^src\/dos\/explorerHlePatches\.ts$/] },
	{ dll: 'winmm', patterns: [/\/multimedia\//, /\/recomp\/gaps\/winmm_/, /\/runtime\/audio\.rs$/] },
	{ dll: 'ole32', patterns: [/\/ole32_hot\//, /\/ntdll\/com\.rs$/, /\/com_ole_rpc_dlls\//] },
	{ dll: 'wininet', patterns: [/\/wininet\//, /\/net_web_mgmt_dlls\//, /^src\/dos\/guestHttpProxy\.ts$/] },
];

// Rust module path tokens that identify imports targeting a given DLL.
const RUST_IMPORT_TOKENS = {
	ntdll: ['ntdll', 'pe_native_loader'],
	kernel32: ['kernel32_hot', 'kernel32', 'storage_disk_fs_dlls'],
	user32: ['user32_hot', 'win32k', 'win32_clipboard_multiformat', 'win32_kbd_layout_deadkey_ime'],
	gdi32: ['gdi32_hot', 'gdi_full', 'nt51_win32k_gdi'],
	comctl32: ['comctl32_exact', 'comctl32_propsheet_subclass_dsa', 'nt51_comctl_comdlg'],
	comdlg32: ['comdlg32_choose_font', 'comdlg32_choose_color_print', 'comdlg32_file_open_save', 'gdiplus_comdlg_usp'],
	shell32: ['shell32_hot', 'nt51_shell32_vfs', 'shell32_shlwapi_ordinals_dragdrop', 'recomp::shell32'],
	shlwapi: ['shell32_shlwapi_ordinals_dragdrop', 'shlwapi'],
	advapi32: ['advapi32_hot', 'advapi32_registry_acl_tokens'],
	uxtheme: ['uxtheme_exact', 'luna_exact', 'recomp::uxtheme'],
	dwmapi: ['dwm_api', 'dwm_exact', 'recomp::dwm'],
	winmm: ['winmm_sound_schemes_synth', 'multimedia', 'runtime::audio'],
	ole32: ['ole32_hot', 'com_ole_rpc_dlls'],
	wininet: ['wininet'],
};

// Curated baseline of core Win32 exports per DLL to surface missing coverage gaps.
const CORE_WIN32_APIS = {
	ntdll: [
		'NtCreateFile', 'NtOpenFile', 'NtReadFile', 'NtWriteFile', 'NtClose',
		'NtQueryInformationFile', 'NtQuerySystemInformation', 'NtQueryInformationProcess',
		'NtAllocateVirtualMemory', 'NtFreeVirtualMemory', 'NtProtectVirtualMemory',
		'NtCreateSection', 'NtMapViewOfSection', 'NtOpenKey', 'NtQueryValueKey',
		'RtlInitUnicodeString', 'RtlAllocateHeap', 'RtlFreeHeap', 'RtlGetVersion',
		'RtlNtStatusToDosError', 'RtlDecompressBuffer', 'LdrLoadDll', 'LdrGetProcedureAddress',
	],
	kernel32: [
		'CreateFileW', 'ReadFile', 'WriteFile', 'CloseHandle', 'DeleteFileW',
		'FindFirstFileW', 'FindNextFileW', 'FindClose', 'GetFileAttributesW',
		'VirtualAlloc', 'VirtualFree', 'VirtualProtect', 'HeapAlloc', 'HeapFree', 'HeapReAlloc',
		'LoadLibraryW', 'LoadLibraryExW', 'FreeLibrary', 'GetProcAddress', 'GetModuleHandleW',
		'CreateProcessW', 'CreateThread', 'ExitProcess', 'WaitForSingleObject',
		'GetLastError', 'SetLastError', 'GetTickCount', 'QueryPerformanceCounter',
		'MultiByteToWideChar', 'WideCharToMultiByte', 'GetEnvironmentVariableW',
		'InitializeCriticalSection', 'EnterCriticalSection', 'LeaveCriticalSection',
	],
	user32: [
		'RegisterClassExW', 'CreateWindowExW', 'DestroyWindow', 'ShowWindow', 'UpdateWindow',
		'GetMessageW', 'PeekMessageW', 'TranslateMessage', 'DispatchMessageW',
		'DefWindowProcW', 'SendMessageW', 'PostMessageW', 'PostQuitMessage',
		'BeginPaint', 'EndPaint', 'InvalidateRect', 'GetDC', 'ReleaseDC',
		'GetClientRect', 'GetWindowRect', 'MoveWindow', 'SetWindowPos',
		'GetSystemMetrics', 'SystemParametersInfoW', 'MessageBoxW', 'DialogBoxParamW',
		'SetTimer', 'KillTimer', 'OpenClipboard', 'GetClipboardData', 'SetClipboardData',
		'SetFocus', 'GetFocus', 'SetWindowLongW', 'GetWindowLongW', 'LoadCursorW', 'LoadIconW',
	],
	gdi32: [
		'CreateCompatibleDC', 'DeleteDC', 'CreateCompatibleBitmap', 'CreateDIBSection',
		'SelectObject', 'DeleteObject', 'BitBlt', 'StretchBlt', 'PatBlt',
		'CreateSolidBrush', 'CreatePen', 'CreateFontIndirectW', 'TextOutW', 'ExtTextOutW',
		'GetTextExtentPoint32W', 'SetTextColor', 'SetBkColor', 'SetBkMode',
		'Rectangle', 'FillRgn', 'CreateRectRgn', 'SelectClipRgn', 'GetDeviceCaps',
	],
	comctl32: [
		'InitCommonControls', 'InitCommonControlsEx', 'ImageList_Create', 'ImageList_Destroy',
		'ImageList_Add', 'ImageList_Draw', 'CreateStatusWindowW', 'CreateToolbarEx',
		'PropertySheetW', 'CreatePropertySheetPageW', 'SetWindowSubclass', 'DefSubclassProc',
		'RemoveWindowSubclass', 'TaskDialog', 'TaskDialogIndirect',
	],
	comdlg32: [
		'GetOpenFileNameW', 'GetSaveFileNameW', 'ChooseColorW', 'ChooseFontW',
		'PrintDlgW', 'PrintDlgExW', 'PageSetupDlgW', 'FindTextW', 'ReplaceTextW',
		'CommDlgExtendedError',
	],
	shell32: [
		'ShellExecuteW', 'ShellExecuteExW', 'Shell_NotifyIconW', 'SHAppBarMessage',
		'SHGetFolderPathW', 'SHGetKnownFolderPath', 'SHGetFileInfoW', 'SHFileOperationW',
		'SHBrowseForFolderW', 'SHGetSpecialFolderLocation', 'SHGetPathFromIDListW',
		'ExtractIconW', 'ExtractIconExW', 'DragAcceptFiles', 'DragQueryFileW',
		'DragFinish', 'CommandLineToArgvW', 'SHCreateDirectoryExW',
	],
	shlwapi: [
		'PathFileExistsW', 'PathCombineW', 'PathAppendW', 'PathRemoveFileSpecW',
		'PathFindFileNameW', 'PathFindExtensionW', 'PathCanonicalizeW', 'PathMatchSpecW',
		'StrCmpLogicalW', 'StrStrIW', 'StrFormatByteSizeW', 'SHGetValueW', 'SHSetValueW',
		'AssocQueryStringW', 'UrlCanonicalizeW',
	],
	advapi32: [
		'RegOpenKeyExW', 'RegCreateKeyExW', 'RegQueryValueExW', 'RegSetValueExW',
		'RegDeleteValueW', 'RegDeleteKeyW', 'RegEnumKeyExW', 'RegEnumValueW', 'RegCloseKey',
		'OpenProcessToken', 'GetTokenInformation', 'AdjustTokenPrivileges',
		'LookupPrivilegeValueW', 'GetUserNameW', 'OpenSCManagerW', 'OpenServiceW',
		'StartServiceW', 'ControlService', 'CryptAcquireContextW', 'CryptGenRandom',
	],
	uxtheme: [
		'OpenThemeData', 'CloseThemeData', 'DrawThemeBackground', 'DrawThemeBackgroundEx',
		'DrawThemeText', 'DrawThemeTextEx', 'GetThemePartSize', 'GetThemeColor',
		'GetThemeMetric', 'GetThemeBackgroundContentRect', 'IsThemeActive', 'IsAppThemed',
		'SetWindowTheme', 'EnableThemeDialogTexture', 'GetCurrentThemeName',
	],
	dwmapi: [
		'DwmIsCompositionEnabled', 'DwmExtendFrameIntoClientArea', 'DwmEnableBlurBehindWindow',
		'DwmGetWindowAttribute', 'DwmSetWindowAttribute', 'DwmDefWindowProc',
		'DwmGetColorizationColor', 'DwmFlush', 'DwmRegisterThumbnail', 'DwmUnregisterThumbnail',
		'DwmUpdateThumbnailProperties', 'DwmQueryThumbnailSourceSize',
		'DwmSetIconicThumbnail', 'DwmSetIconicLivePreviewBitmap',
	],
	winmm: [
		'timeGetTime', 'timeBeginPeriod', 'timeEndPeriod', 'timeSetEvent', 'timeKillEvent',
		'PlaySoundW', 'sndPlaySoundW', 'waveOutOpen', 'waveOutClose', 'waveOutPrepareHeader',
		'waveOutUnprepareHeader', 'waveOutWrite', 'waveOutReset', 'waveOutGetVolume',
		'waveOutSetVolume', 'mciSendStringW', 'midiOutOpen', 'midiOutShortMsg',
	],
	ole32: [
		'CoInitialize', 'CoInitializeEx', 'CoUninitialize', 'CoCreateInstance',
		'CoGetClassObject', 'CoTaskMemAlloc', 'CoTaskMemFree', 'CoTaskMemRealloc',
		'OleInitialize', 'OleUninitialize', 'RegisterDragDrop', 'RevokeDragDrop',
		'DoDragDrop', 'CreateStreamOnHGlobal', 'CLSIDFromString', 'StringFromGUID2',
		'CoCreateGuid', 'PropVariantClear',
	],
	wininet: [
		'InternetOpenW', 'InternetConnectW', 'InternetOpenUrlW', 'InternetReadFile',
		'InternetCloseHandle', 'InternetQueryOptionW', 'InternetSetOptionW',
		'HttpOpenRequestW', 'HttpSendRequestW', 'HttpQueryInfoW', 'HttpAddRequestHeadersW',
		'InternetCrackUrlW', 'InternetCombineUrlW', 'InternetGetCookieW', 'InternetSetCookieW',
		'InternetGetConnectedState',
	],
};

// Generic Rust method names that are not Win32 DLL exports.
const RUST_BOILERPLATE_FNS = new Set([
	'new', 'default', 'clone', 'fmt', 'from', 'into', 'try_from', 'try_into',
	'len', 'is_empty', 'iter', 'iter_mut', 'clear', 'reset', 'get', 'get_mut',
	'set', 'insert', 'remove', 'contains', 'contains_key', 'push', 'pop',
	'as_str', 'as_bytes', 'as_slice', 'to_string', 'to_vec', 'to_u32', 'to_u64',
	'from_u32', 'from_u64', 'from_bytes', 'to_bytes', 'drop', 'eq', 'ne',
	'cmp', 'partial_cmp', 'hash', 'deref', 'deref_mut', 'index', 'index_mut',
	'width', 'height', 'left', 'top', 'right', 'bottom', 'size', 'count',
	'succeeded', 'failed', 'is_ok', 'is_err', 'unwrap', 'build', 'tick', 'step',
	'render', 'draw', 'update', 'handle_event', 'handle_key', 'handle_mouse',
]);

function normalizeApiKey(name) {
	return name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

function normalizeDllName(raw) {
	const cleaned = raw.trim().toLowerCase().replace(/\.dll$/i, '');
	if (TARGET_DLL_SET.has(cleaned)) return cleaned;
	if (DLL_ALIASES[cleaned]) return DLL_ALIASES[cleaned];
	return null;
}

function walkFiles(dirAbs, lang, out) {
	if (!fs.existsSync(dirAbs)) return;
	const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
	for (const entry of entries) {
		const full = path.join(dirAbs, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === 'target' || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
			walkFiles(full, lang, out);
		} else if (entry.isFile()) {
			const ext = path.extname(entry.name);
			if (lang === 'rust' && ext === '.rs') {
				out.push(full);
			} else if (lang === 'ts' && (ext === '.ts' || ext === '.mts' || ext === '.js' || ext === '.mjs')) {
				if (entry.name.includes('.test.') || entry.name.endsWith('.d.ts')) continue;
				out.push(full);
			}
		}
	}
}

function lineNumberAt(text, index) {
	let line = 1;
	for (let i = 0; i < index; i++) {
		if (text.charCodeAt(i) === 10) line++;
	}
	return line;
}

function extractBalancedBody(text, openBraceIndex, maxChars = 6000) {
	if (openBraceIndex < 0 || text[openBraceIndex] !== '{') return '';
	let depth = 0;
	const limit = Math.min(text.length, openBraceIndex + maxChars);
	for (let i = openBraceIndex; i < limit; i++) {
		const ch = text[i];
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) {
				return text.slice(openBraceIndex, i + 1);
			}
		}
	}
	return text.slice(openBraceIndex, limit);
}

function classifyStubBody(body, lang) {
	if (!body) return null;
	if (lang === 'rust') {
		if (/\btodo!\s*\(/.test(body)) return { kind: 'hard_stub', reason: 'todo! macro' };
		if (/\bunimplemented!\s*\(/.test(body)) return { kind: 'hard_stub', reason: 'unimplemented! macro' };
		if (/\b(?:E_NOTIMPL|STATUS_NOT_IMPLEMENTED|ERROR_CALL_NOT_IMPLEMENTED)\b/.test(body)) {
			// Only flag when actually returned or yielded, not merely defined as a const
			if (/(?:return|=>|\bErr\s*\(|\bOk\s*\()[^;{}]*(?:E_NOTIMPL|STATUS_NOT_IMPLEMENTED|ERROR_CALL_NOT_IMPLEMENTED)|^\s*\{\s*(?:E_NOTIMPL|STATUS_NOT_IMPLEMENTED|ERROR_CALL_NOT_IMPLEMENTED)\s*\}/m.test(body)) {
				return { kind: 'hard_stub', reason: 'returns NOT_IMPLEMENTED status' };
			}
		}
		if (/\/\/[^\n]*(?:\bstub\b|\bno-?op\b|\bplaceholder\b|\bnot yet implemented\b|\bunimplemented\b)/i.test(body)) {
			return { kind: 'soft_stub', reason: 'stub/placeholder comment in implementation' };
		}
		// Detect tiny constant-only body like `{ S_OK }` or `{ 0 }` or `{ true }` with <= 1 statement and no field access
		const trimmed = body.slice(1, -1).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
		if (trimmed.length === 0) {
			return { kind: 'soft_stub', reason: 'empty function body' };
		}
	} else {
		if (/\b(?:0x80004001|0xC0000002|E_NOTIMPL|STATUS_NOT_IMPLEMENTED)\b/i.test(body)) {
			return { kind: 'hard_stub', reason: 'returns NOT_IMPLEMENTED status' };
		}
		if (/\/\/[^\n]*(?:\bstub\b|\bno-?op\b|\bplaceholder\b|\bnot yet implemented\b)/i.test(body)) {
			return { kind: 'soft_stub', reason: 'stub/placeholder comment in handler' };
		}
		const trimmed = body.slice(1, -1).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
		if (/^return\s+['"]decline['"];?$/.test(trimmed)) {
			return { kind: 'soft_stub', reason: 'always declines HLE trap' };
		}
	}
	return null;
}

function detectFileOwnedDlls(relPath, content) {
	const owned = new Set();
	for (const rule of PATH_OWNERSHIP_RULES) {
		for (const pat of rule.patterns) {
			if (pat.test(relPath)) {
				owned.add(rule.dll);
				break;
			}
		}
	}
	// Check top module header comment for explicit DLL ownership (first 40 lines)
	const head = content.split('\n', 40).join('\n');
	const headerDllRe = /`([a-z0-9_]+)\.dll`/gi;
	let m;
	while ((m = headerDllRe.exec(head)) !== null) {
		const dll = normalizeDllName(m[1]);
		if (dll && /implementation|rewrite|surface|emulat|runtime|shim|host|hot|exact|hle|bridge/i.test(head)) {
			// Only auto-attach if file lives in vibe-win/src or src/dos (not giant consumer engines)
			if (relPath.startsWith('rust/crates/vibe-win/src/') && !relPath.includes('/recomp/applets/') && !relPath.includes('/recomp/explorer/') && !relPath.includes('/recomp/notepad/') && !relPath.includes('/recomp/calc/') && !relPath.includes('/recomp/mspaint/')) {
				owned.add(dll);
			}
		}
	}
	return owned;
}

function main() {
	const t0 = performance.now();
	fs.mkdirSync(OUTPUT_DIR, { recursive: true });

	const files = [];
	for (const root of SCAN_ROOTS) {
		const absRoot = path.join(REPO_ROOT, root.dir);
		const found = [];
		walkFiles(absRoot, root.lang, found);
		found.sort();
		for (const absPath of found) {
			files.push({
				absPath,
				relPath: path.relative(REPO_ROOT, absPath).split(path.sep).join('/'),
				layer: root.id,
				lang: root.lang,
			});
		}
	}

	// Per-DLL tracking structures
	const dllData = {};
	for (const dll of TARGET_DLLS) {
		dllData[dll] = {
			dll,
			layers: { 'vibe-win': 0, 'vibe-wasm': 0, 'vibe-box': 0, 'src-dos': 0 },
			surfaceFiles: new Set(),
			// normalizedKey -> { name, source_kind, file, line, layer, status, stub_reason, locations }
			exportsMap: new Map(),
			stubbedMap: new Map(),
			// normalizedKey -> { name, files: Set }
			referencedExports: new Map(),
			// targetDll -> { weight, sampleFiles: Set }
			dependsOnDlls: new Map(),
			// sourceDll -> { weight, sampleFiles: Set }
			dependedOnByDlls: new Map(),
			// callerFile -> { layer, weight, refs: Set }
			externalCallers: new Map(),
		};
	}

	function recordExport(dll, rawName, sourceKind, relPath, line, layer, stubInfo) {
		const key = normalizeApiKey(rawName);
		if (!key || key.length < 3) return;
		const entry = dllData[dll];
		const existing = entry.exportsMap.get(key);
		if (!existing) {
			entry.exportsMap.set(key, {
				name: rawName,
				normalized: key,
				source_kind: sourceKind,
				file: relPath,
				line,
				layer,
				status: stubInfo ? stubInfo.kind : 'implemented',
				stub_reason: stubInfo ? stubInfo.reason : null,
				occurrences: 1,
			});
		} else {
			existing.occurrences++;
			// Prefer PascalCase Win32 name over snake_case Rust name when both exist
			if (/[A-Z]/.test(rawName) && !/[A-Z]/.test(existing.name)) {
				existing.name = rawName;
			}
			// If one location is implemented and another is stubbed, keep implemented unless both are stubbed
			if (existing.status !== 'implemented' && !stubInfo) {
				existing.status = 'implemented';
				existing.stub_reason = null;
			}
		}
		if (stubInfo) {
			if (!entry.stubbedMap.has(key)) {
				entry.stubbedMap.set(key, {
					name: rawName,
					kind: stubInfo.kind,
					reason: stubInfo.reason,
					file: relPath,
					line,
					layer,
				});
			}
		}
	}

	function recordDllEdge(srcDll, dstDll, relPath) {
		if (srcDll === dstDll) return;
		const src = dllData[srcDll];
		const dst = dllData[dstDll];
		if (!src.dependsOnDlls.has(dstDll)) {
			src.dependsOnDlls.set(dstDll, { weight: 0, sampleFiles: new Set() });
		}
		const outEdge = src.dependsOnDlls.get(dstDll);
		outEdge.weight++;
		if (outEdge.sampleFiles.size < 8) outEdge.sampleFiles.add(relPath);

		if (!dst.dependedOnByDlls.has(srcDll)) {
			dst.dependedOnByDlls.set(srcDll, { weight: 0, sampleFiles: new Set() });
		}
		const inEdge = dst.dependedOnByDlls.get(srcDll);
		inEdge.weight++;
		if (inEdge.sampleFiles.size < 8) inEdge.sampleFiles.add(relPath);
	}

	function recordExternalCaller(dll, relPath, layer, refLabel) {
		const entry = dllData[dll];
		if (!entry.externalCallers.has(relPath)) {
			entry.externalCallers.set(relPath, { layer, weight: 0, refs: new Set() });
		}
		const c = entry.externalCallers.get(relPath);
		c.weight++;
		if (c.refs.size < 10 && refLabel) c.refs.add(refLabel);
	}

	function recordExportRef(dll, exportName, relPath) {
		const key = normalizeApiKey(exportName);
		if (!key || key.length < 3) return;
		const entry = dllData[dll];
		if (!entry.referencedExports.has(key)) {
			entry.referencedExports.set(key, { name: exportName, files: new Set() });
		}
		const ref = entry.referencedExports.get(key);
		if (ref.files.size < 8) ref.files.add(relPath);
	}

	// Regex patterns
	const RE_DLL_BANG = /\b([a-z0-9_]+)(?:\.dll)?!([A-Za-z_][A-Za-z0-9_]*|#[0-9]+)\b/gi;
	const RE_TS_MODULE_EXPORT = /moduleName\s*:\s*['"]([a-z0-9_]+)\.dll['"]\s*,\s*exportName\s*:\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/gi;
	const RE_TS_TRAP_SPEC = /name\s*:\s*['"]([a-z0-9_]+)\.dll!([A-Za-z_][A-Za-z0-9_]*)['"]/gi;
	const RE_RUST_PUB_FN = /\bpub(?:\s*\([^)]*\))?\s+(?:const\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:<[^>]*>)?\s*\(/g;
	const RE_RUST_USE = /^\s*(?:pub\s+)?use\s+([^;]+);/gm;
	const RE_RUST_TUPLE_DISPATCH = /\(\s*"([a-z0-9_]+)(?:\.dll)?"\s*,\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)\s*=>/gi;
	const RE_TS_IMPORT = /^\s*import\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm;

	for (const file of files) {
		const content = fs.readFileSync(file.absPath, 'utf8');
		const ownedDlls = detectFileOwnedDlls(file.relPath, content);

		for (const dll of ownedDlls) {
			dllData[dll].surfaceFiles.add(file.relPath);
			dllData[dll].layers[file.layer]++;
		}

		// 1. Extract explicit `dll!Export` and `dll.dll!Export` patterns.
		RE_DLL_BANG.lastIndex = 0;
		let m;
		while ((m = RE_DLL_BANG.exec(content)) !== null) {
			const dll = normalizeDllName(m[1]);
			if (!dll) continue;
			const exportName = m[2];
			if (exportName.startsWith('#')) continue;
			const line = lineNumberAt(content, m.index);
			const lineStart = content.lastIndexOf('\n', m.index) + 1;
			const lineEnd = content.indexOf('\n', m.index);
			const lineText = content.slice(lineStart, lineEnd === -1 ? content.length : lineEnd);
			const isDocComment = /^\s*\/\/\/|^\s*\/\*\*/.test(lineText);
			const isRegularComment = /^\s*\/\//.test(lineText) && !isDocComment;

			if (isDocComment && file.lang === 'rust') {
				// Doc comment right above a Rust fn implements that export
				const after = content.slice(m.index, Math.min(content.length, m.index + 800));
				const braceIdx = after.indexOf('{');
				const body = braceIdx !== -1 ? extractBalancedBody(after, braceIdx, 4000) : '';
				const stubInfo = classifyStubBody(body, 'rust');
				recordExport(dll, exportName, 'rust_doc_export', file.relPath, line, file.layer, stubInfo);
				dllData[dll].surfaceFiles.add(file.relPath);
			} else if (!isRegularComment) {
				// Active code string literal: either trap registration / dispatch or caller reference
				const isTrapDef = /name\s*:|exportName|register|install|trap|dispatch|match|=>/i.test(lineText);
				if (isTrapDef && (file.layer === 'src-dos' || ownedDlls.has(dll))) {
					const after = content.slice(m.index, Math.min(content.length, m.index + 2500));
					const braceIdx = after.indexOf('{');
					const body = braceIdx !== -1 ? extractBalancedBody(after, braceIdx, 2500) : '';
					const stubInfo = classifyStubBody(body, file.lang);
					recordExport(dll, exportName, file.lang === 'ts' ? 'ts_hle_trap' : 'rust_dispatch', file.relPath, line, file.layer, stubInfo);
					dllData[dll].surfaceFiles.add(file.relPath);
				} else {
					recordExportRef(dll, exportName, file.relPath);
				}
			}

			// Graph edges
			if (ownedDlls.size > 0) {
				for (const srcDll of ownedDlls) {
					if (srcDll !== dll) recordDllEdge(srcDll, dll, file.relPath);
				}
			} else {
				recordExternalCaller(dll, file.relPath, file.layer, `${dll}!${exportName}`);
			}
		}

		// 2. TypeScript structured export tables (`UI_SHELL_HLE_EXPORTS`, trap specs).
		if (file.lang === 'ts') {
			RE_TS_MODULE_EXPORT.lastIndex = 0;
			while ((m = RE_TS_MODULE_EXPORT.exec(content)) !== null) {
				const dll = normalizeDllName(m[1]);
				if (!dll) continue;
				const line = lineNumberAt(content, m.index);
				recordExport(dll, m[2], 'ts_hle_table', file.relPath, line, file.layer, null);
				dllData[dll].surfaceFiles.add(file.relPath);
			}

			RE_TS_TRAP_SPEC.lastIndex = 0;
			while ((m = RE_TS_TRAP_SPEC.exec(content)) !== null) {
				const dll = normalizeDllName(m[1]);
				if (!dll) continue;
				const line = lineNumberAt(content, m.index);
				const after = content.slice(m.index, Math.min(content.length, m.index + 3000));
				const handlerIdx = after.indexOf('handler');
				const braceIdx = handlerIdx !== -1 ? after.indexOf('{', handlerIdx) : -1;
				const body = braceIdx !== -1 ? extractBalancedBody(after, braceIdx, 3000) : '';
				const stubInfo = classifyStubBody(body, 'ts');
				recordExport(dll, m[2], 'ts_hle_trap', file.relPath, line, file.layer, stubInfo);
				dllData[dll].surfaceFiles.add(file.relPath);
			}

			// Track TS imports to build edges between src/dos modules
			RE_TS_IMPORT.lastIndex = 0;
			while ((m = RE_TS_IMPORT.exec(content)) !== null) {
				const imp = m[1].toLowerCase();
				for (const dll of TARGET_DLLS) {
					const matched =
						imp.includes(dll) ||
						(dll === 'user32' && (imp.includes('win32khle') || imp.includes('uishellhle') || imp.includes('explorerhle'))) ||
						(dll === 'dwmapi' && imp.includes('dwm')) ||
						(dll === 'uxtheme' && imp.includes('uxtheme')) ||
						(dll === 'ntdll' && imp.includes('guestkernelhle'));
					if (!matched) continue;
					if (ownedDlls.size > 0) {
						for (const srcDll of ownedDlls) {
							if (srcDll !== dll) recordDllEdge(srcDll, dll, file.relPath);
						}
					} else {
						recordExternalCaller(dll, file.relPath, file.layer, imp);
					}
				}
			}
		}

		// 3. Rust tuple dispatchers and `pub fn` exports in DLL-owned files.
		if (file.lang === 'rust') {
			RE_RUST_TUPLE_DISPATCH.lastIndex = 0;
			while ((m = RE_RUST_TUPLE_DISPATCH.exec(content)) !== null) {
				const dll = normalizeDllName(m[1]);
				if (!dll) continue;
				const line = lineNumberAt(content, m.index);
				const after = content.slice(m.index, Math.min(content.length, m.index + 1200));
				const armEnd = after.indexOf('\n');
				const armSlice = after.slice(0, armEnd === -1 ? after.length : armEnd + 200);
				const stubInfo = classifyStubBody(armSlice, 'rust');
				recordExport(dll, m[2], 'rust_tuple_dispatch', file.relPath, line, file.layer, stubInfo);
				dllData[dll].surfaceFiles.add(file.relPath);
			}

			if (ownedDlls.size > 0) {
				// Avoid extracting generic helper fns from multi-DLL umbrella files unless name matches Win32 style or single-DLL file
				const primaryDll = ownedDlls.size === 1 ? [...ownedDlls][0] : null;
				RE_RUST_PUB_FN.lastIndex = 0;
				while ((m = RE_RUST_PUB_FN.exec(content)) !== null) {
					const fnName = m[1];
					if (RUST_BOILERPLATE_FNS.has(fnName)) continue;
					if (fnName.startsWith('test_') || fnName.endsWith('_test')) continue;
					const line = lineNumberAt(content, m.index);
					const braceIdx = content.indexOf('{', m.index + m[0].length);
					const semiIdx = content.indexOf(';', m.index + m[0].length);
					// Skip trait method declarations without bodies
					if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) continue;
					const body = braceIdx !== -1 ? extractBalancedBody(content, braceIdx, 4000) : '';
					const stubInfo = classifyStubBody(body, 'rust');

					if (primaryDll) {
						recordExport(primaryDll, fnName, 'rust_pub_fn', file.relPath, line, file.layer, stubInfo);
					} else {
						// Multi-DLL file: attribute only if the normalized name matches a core API of one of the owned DLLs
						const norm = normalizeApiKey(fnName);
						for (const dll of ownedDlls) {
							const coreList = CORE_WIN32_APIS[dll] || [];
							if (coreList.some((api) => normalizeApiKey(api) === norm)) {
								recordExport(dll, fnName, 'rust_pub_fn', file.relPath, line, file.layer, stubInfo);
							}
						}
					}
				}
			}

			// 4. Rust `use` statements for DLL-to-DLL and host/app-to-DLL caller edges.
			RE_RUST_USE.lastIndex = 0;
			while ((m = RE_RUST_USE.exec(content)) !== null) {
				const usePath = m[1];
				for (const dll of TARGET_DLLS) {
					const tokens = RUST_IMPORT_TOKENS[dll];
					if (!tokens) continue;
					const hitToken = tokens.find((tok) => usePath.includes(tok));
					if (!hitToken) continue;
					if (ownedDlls.size > 0) {
						for (const srcDll of ownedDlls) {
							if (srcDll !== dll) recordDllEdge(srcDll, dll, file.relPath);
						}
					} else {
						recordExternalCaller(dll, file.relPath, file.layer, `use ${hitToken}`);
					}
				}
			}
		}
	}

	// Build final report & findings
	const findings = [];
	const dllsReport = {};
	const graphNodes = [];
	const graphEdges = [];

	let totalExports = 0;
	let totalStubbed = 0;
	let totalMissingCore = 0;
	let totalUnresolvedRefs = 0;
	let totalDllEdges = 0;
	let totalCallerEdges = 0;

	for (const dll of TARGET_DLLS) {
		const d = dllData[dll];
		const exportsList = [...d.exportsMap.values()].sort((a, b) => a.name.localeCompare(b.name));
		const stubbedList = [...d.stubbedMap.values()].sort((a, b) => a.name.localeCompare(b.name));

		// Check missing core Win32 APIs against normalized export keys
		const coreList = CORE_WIN32_APIS[dll] || [];
		const missingCore = [];
		for (const api of coreList) {
			const norm = normalizeApiKey(api);
			if (!d.exportsMap.has(norm)) {
				// Also check without trailing A/W suffix (e.g., CreateFile implementing CreateFileW)
				const baseNorm = norm.endsWith('w') || norm.endsWith('a') ? norm.slice(0, -1) : null;
				if (!baseNorm || !d.exportsMap.has(baseNorm)) {
					missingCore.push(api);
					findings.push({
						severity: 'warning',
						category: 'missing_core_api',
						dll,
						api,
						detail: `Core ${dll}.dll export ${api} was not found across scanned emulation/HLE/recomp surfaces`,
					});
				}
			}
		}

		// Check unresolved dll!Export references
		const unresolvedRefs = [];
		for (const [norm, ref] of d.referencedExports.entries()) {
			if (!d.exportsMap.has(norm)) {
				unresolvedRefs.push({
					name: ref.name,
					files: [...ref.files].sort(),
				});
				findings.push({
					severity: 'error',
					category: 'unresolved_dll_ref',
					dll,
					api: ref.name,
					files: [...ref.files].sort(),
					detail: `Referenced ${dll}.dll!${ref.name} has no matching implementation in scanned surfaces`,
				});
			}
		}
		unresolvedRefs.sort((a, b) => a.name.localeCompare(b.name));

		for (const st of stubbedList) {
			findings.push({
				severity: st.kind === 'hard_stub' ? 'error' : 'info',
				category: 'stubbed_api',
				dll,
				api: st.name,
				kind: st.kind,
				reason: st.reason,
				file: st.file,
				line: st.line,
			});
		}

		const dependsOn = [...d.dependsOnDlls.entries()]
			.map(([target_dll, info]) => ({
				target_dll,
				weight: info.weight,
				sample_files: [...info.sampleFiles].sort(),
			}))
			.sort((a, b) => b.weight - a.weight || a.target_dll.localeCompare(b.target_dll));

		const dependedOnBy = [...d.dependedOnByDlls.entries()]
			.map(([source_dll, info]) => ({
				source_dll,
				weight: info.weight,
				sample_files: [...info.sampleFiles].sort(),
			}))
			.sort((a, b) => b.weight - a.weight || a.source_dll.localeCompare(b.source_dll));

		const callersByLayer = { 'vibe-win': 0, 'vibe-wasm': 0, 'vibe-box': 0, 'src-dos': 0 };
		const callerList = [...d.externalCallers.entries()]
			.map(([file, info]) => {
				callersByLayer[info.layer] = (callersByLayer[info.layer] || 0) + 1;
				return {
					file,
					layer: info.layer,
					weight: info.weight,
					sample_refs: [...info.refs].sort(),
				};
			})
			.sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));

		totalExports += exportsList.length;
		totalStubbed += stubbedList.length;
		totalMissingCore += missingCore.length;
		totalUnresolvedRefs += unresolvedRefs.length;
		totalDllEdges += dependsOn.length;
		totalCallerEdges += callerList.length;

		const coreCovered = coreList.length - missingCore.length;
		const coreCoveragePct = coreList.length > 0 ? Math.round((coreCovered / coreList.length) * 1000) / 10 : 100;

		dllsReport[dll] = {
			dll: `${dll}.dll`,
			surface_file_count: d.surfaceFiles.size,
			surface_files: [...d.surfaceFiles].sort(),
			layers: d.layers,
			export_count: exportsList.length,
			core_api_coverage: {
				covered: coreCovered,
				total: coreList.length,
				percent: coreCoveragePct,
			},
			stubbed_count: stubbedList.length,
			missing_core_count: missingCore.length,
			unresolved_ref_count: unresolvedRefs.length,
			depends_on_dlls: dependsOn,
			depended_on_by_dlls: dependedOnBy,
			external_callers: {
				count: callerList.length,
				by_layer: callersByLayer,
				top_callers: callerList.slice(0, 15),
			},
			stubbed_apis: stubbedList,
			missing_core_apis: missingCore,
			unresolved_refs: unresolvedRefs,
			exports: exportsList.map((e) => ({
				name: e.name,
				source_kind: e.source_kind,
				file: e.file,
				line: e.line,
				layer: e.layer,
				status: e.status,
				occurrences: e.occurrences,
			})),
		};

		graphNodes.push({
			id: `${dll}.dll`,
			dll,
			surface_files: d.surfaceFiles.size,
			exports: exportsList.length,
			stubbed: stubbedList.length,
			missing_core: missingCore.length,
			unresolved_refs: unresolvedRefs.length,
			in_degree_dlls: dependedOnBy.length,
			out_degree_dlls: dependsOn.length,
			external_callers: callerList.length,
		});

		for (const edge of dependsOn) {
			graphEdges.push({
				from: `${dll}.dll`,
				to: `${edge.target_dll}.dll`,
				weight: edge.weight,
				sample_files: edge.sample_files.slice(0, 3),
			});
		}
	}

	const durationMs = Math.round(performance.now() - t0);

	const report = {
		generated_at: new Date().toISOString(),
		roots_scanned: SCAN_ROOTS.map((r) => r.dir),
		target_dlls: TARGET_DLLS.map((d) => `${d}.dll`),
		stats: {
			files_scanned: files.length,
			dll_nodes: TARGET_DLLS.length,
			total_exports: totalExports,
			total_dll_edges: totalDllEdges,
			total_caller_edges: totalCallerEdges,
			total_stubbed_apis: totalStubbed,
			total_missing_core_apis: totalMissingCore,
			total_unresolved_refs: totalUnresolvedRefs,
			total_findings: findings.length,
			duration_ms: durationMs,
		},
		graph: {
			nodes: graphNodes,
			edges: graphEdges,
		},
		dlls: dllsReport,
		findings,
	};

	fs.writeFileSync(OUTPUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');

	// Print concise summary
	console.log(`Win32 DLL Graph Audit (${durationMs} ms)`);
	console.log(`Files scanned: ${files.length} | DLLs: ${TARGET_DLLS.length} | Exports: ${totalExports} | DLL edges: ${totalDllEdges} | External callers: ${totalCallerEdges}`);
	console.log(`Findings: ${findings.length} (stubbed=${totalStubbed}, missing_core=${totalMissingCore}, unresolved_refs=${totalUnresolvedRefs})`);
	console.log('');
	console.log('DLL           Files  Exports  CoreCov   Stubs  Missing  Unres  OutDeps  InDeps  Callers');
	console.log('------------  -----  -------  --------  -----  -------  -----  -------  ------  -------');
	for (const dll of TARGET_DLLS) {
		const r = dllsReport[dll];
		const cov = `${r.core_api_coverage.covered}/${r.core_api_coverage.total}`;
		console.log(
			`${r.dll.padEnd(12)}  ${String(r.surface_file_count).padStart(5)}  ${String(r.export_count).padStart(7)}  ${cov.padStart(8)}  ${String(r.stubbed_count).padStart(5)}  ${String(r.missing_core_count).padStart(7)}  ${String(r.unresolved_ref_count).padStart(5)}  ${String(r.depends_on_dlls.length).padStart(7)}  ${String(r.depended_on_by_dlls.length).padStart(6)}  ${String(r.external_callers.count).padStart(7)}`
		);
	}
	console.log('');
	console.log(`Report written to ${OUTPUT_JSON}`);
}

main();
