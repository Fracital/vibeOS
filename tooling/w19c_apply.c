#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <lm.h>
#include <sddl.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <objbase.h>
#include <tlhelp32.h>
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/*
 * Embedded payload format appended to this executable:
 *   8 bytes magic: "W19CPAYL"
 *   uint32_t count
 *   For each entry:
 *     uint32_t name_len (UTF-8)
 *     uint32_t data_len
 *     char name[name_len]
 *     uint8_t data[data_len]
 *   Footer (16 bytes at EOF):
 *     uint64_t payload_offset
 *     8 bytes magic: "W19CEND!"
 */

static FILE *g_log = NULL;

static void logf_w(const wchar_t *fmt, ...) {
	if (!g_log) return;
	va_list ap;
	va_start(ap, fmt);
	vfwprintf(g_log, fmt, ap);
	va_end(ap);
	fputwc(L'\n', g_log);
	fflush(g_log);
}

static void ensure_dir_recursive(const wchar_t *path) {
	wchar_t tmp[MAX_PATH];
	wcsncpy(tmp, path, MAX_PATH - 1);
	tmp[MAX_PATH - 1] = 0;
	for (wchar_t *p = tmp + 3; *p; p++) {
		if (*p == L'\\' || *p == L'/') {
			wchar_t ch = *p;
			*p = 0;
			CreateDirectoryW(tmp, NULL);
			*p = ch;
		}
	}
	CreateDirectoryW(tmp, NULL);
}

static int file_exists(const wchar_t *path) {
	DWORD attr = GetFileAttributesW(path);
	return (attr != INVALID_FILE_ATTRIBUTES) && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

static int write_file_bytes(const wchar_t *path, const uint8_t *data, uint32_t len) {
	wchar_t dir[MAX_PATH];
	wcsncpy(dir, path, MAX_PATH - 1);
	dir[MAX_PATH - 1] = 0;
	wchar_t *slash = wcsrchr(dir, L'\\');
	if (slash) {
		*slash = 0;
		ensure_dir_recursive(dir);
	}
	SetFileAttributesW(path, FILE_ATTRIBUTE_NORMAL);
	HANDLE h = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
	if (h == INVALID_HANDLE_VALUE) {
		logf_w(L"write_file failed (%lu): %ls", GetLastError(), path);
		return 0;
	}
	DWORD written = 0;
	BOOL ok = WriteFile(h, data, len, &written, NULL);
	CloseHandle(h);
	if (!ok || written != len) {
		logf_w(L"WriteFile short (%lu): %ls", GetLastError(), path);
		return 0;
	}
	logf_w(L"wrote %u bytes -> %ls", len, path);
	return 1;
}

static void delete_tree(const wchar_t *path) {
	DWORD attr = GetFileAttributesW(path);
	if (attr == INVALID_FILE_ATTRIBUTES) return;
	SetFileAttributesW(path, FILE_ATTRIBUTE_NORMAL);
	if (!(attr & FILE_ATTRIBUTE_DIRECTORY)) {
		if (DeleteFileW(path)) {
			logf_w(L"deleted file: %ls", path);
		}
		return;
	}
	wchar_t pattern[MAX_PATH];
	_snwprintf(pattern, MAX_PATH, L"%ls\\*", path);
	WIN32_FIND_DATAW fd;
	HANDLE hf = FindFirstFileW(pattern, &fd);
	if (hf != INVALID_HANDLE_VALUE) {
		do {
			if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
			wchar_t child[MAX_PATH];
			_snwprintf(child, MAX_PATH, L"%ls\\%ls", path, fd.cFileName);
			delete_tree(child);
		} while (FindNextFileW(hf, &fd));
		FindClose(hf);
	}
	RemoveDirectoryW(path);
	logf_w(L"removed dir: %ls", path);
}

static void reg_set_sz(HKEY root, const wchar_t *subkey, const wchar_t *name, const wchar_t *val, REGSAM extra) {
	HKEY hk = NULL;
	if (RegCreateKeyExW(root, subkey, 0, NULL, 0, KEY_SET_VALUE | extra, NULL, &hk, NULL) == ERROR_SUCCESS) {
		RegSetValueExW(hk, name, 0, REG_SZ, (const BYTE *)val, (DWORD)((wcslen(val) + 1) * sizeof(wchar_t)));
		RegCloseKey(hk);
	}
}

static void reg_set_dword(HKEY root, const wchar_t *subkey, const wchar_t *name, DWORD val, REGSAM extra) {
	HKEY hk = NULL;
	if (RegCreateKeyExW(root, subkey, 0, NULL, 0, KEY_SET_VALUE | extra, NULL, &hk, NULL) == ERROR_SUCCESS) {
		RegSetValueExW(hk, name, 0, REG_DWORD, (const BYTE *)&val, sizeof(DWORD));
		RegCloseKey(hk);
	}
}

static void reg_delete_value(HKEY root, const wchar_t *subkey, const wchar_t *name, REGSAM extra) {
	HKEY hk = NULL;
	if (RegOpenKeyExW(root, subkey, 0, KEY_SET_VALUE | extra, &hk) == ERROR_SUCCESS) {
		if (RegDeleteValueW(hk, name) == ERROR_SUCCESS) {
			logf_w(L"deleted reg value %ls\\%ls", subkey, name);
		}
		RegCloseKey(hk);
	}
}

static void reg_clear_all_values(HKEY root, const wchar_t *subkey, REGSAM extra) {
	HKEY hk = NULL;
	if (RegOpenKeyExW(root, subkey, 0, KEY_QUERY_VALUE | KEY_SET_VALUE | extra, &hk) != ERROR_SUCCESS) return;
	for (;;) {
		wchar_t name[256];
		DWORD name_len = 256;
		LONG rc = RegEnumValueW(hk, 0, name, &name_len, NULL, NULL, NULL, NULL);
		if (rc != ERROR_SUCCESS) break;
		logf_w(L"clearing RunOnce value %ls\\%ls", subkey, name);
		if (RegDeleteValueW(hk, name) != ERROR_SUCCESS) break;
	}
	RegCloseKey(hk);
}

static int wcsistr_hit(const wchar_t *haystack, const wchar_t *needle) {
	if (!haystack || !needle || !*needle) return 0;
	size_t nlen = wcslen(needle);
	for (const wchar_t *p = haystack; *p; p++) {
		if (_wcsnicmp(p, needle, nlen) == 0) return 1;
	}
	return 0;
}

static void reg_scrub_run_bloat(HKEY root, const wchar_t *subkey, REGSAM extra) {
	HKEY hk = NULL;
	if (RegOpenKeyExW(root, subkey, 0, KEY_QUERY_VALUE | KEY_SET_VALUE | extra, &hk) != ERROR_SUCCESS) return;
	static const wchar_t *bad_patterns[] = {
		L"cmd.exe", L"reg.exe", L"powershell", L"cscript", L"wscript",
		L"everything", L"ptipbmf", L"vboxtray", L"onedrive", L"edgeupdate",
		L"securityhealth", L"ntldelay", NULL
	};
	wchar_t del_names[64][256];
	int del_count = 0;
	for (DWORD idx = 0; ; idx++) {
		wchar_t name[256];
		DWORD name_len = 256;
		BYTE data[1024];
		DWORD data_len = sizeof(data) - 2;
		DWORD type = 0;
		LONG rc = RegEnumValueW(hk, idx, name, &name_len, NULL, &type, data, &data_len);
		if (rc != ERROR_SUCCESS) break;
		data[data_len] = 0;
		data[data_len + 1] = 0;
		const wchar_t *val = (type == REG_SZ || type == REG_EXPAND_SZ) ? (const wchar_t *)data : L"";
		int kill = 0;
		for (int i = 0; bad_patterns[i]; i++) {
			if (wcsistr_hit(name, bad_patterns[i]) || wcsistr_hit(val, bad_patterns[i])) {
				kill = 1;
				break;
			}
		}
		if (kill && del_count < 64) {
			wcsncpy(del_names[del_count], name, 255);
			del_names[del_count][255] = 0;
			del_count++;
		}
	}
	for (int i = 0; i < del_count; i++) {
		if (RegDeleteValueW(hk, del_names[i]) == ERROR_SUCCESS) {
			logf_w(L"scrubbed Run value %ls\\%ls", subkey, del_names[i]);
		}
	}
	RegCloseKey(hk);
}

static void scrub_startup_folder(const wchar_t *dir) {
	wchar_t pattern[MAX_PATH];
	_snwprintf(pattern, MAX_PATH, L"%ls\\*", dir);
	WIN32_FIND_DATAW fd;
	HANDLE hf = FindFirstFileW(pattern, &fd);
	if (hf == INVALID_HANDLE_VALUE) return;
	do {
		if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
		if (wcsistr_hit(fd.cFileName, L".bat") || wcsistr_hit(fd.cFileName, L".cmd") ||
		    wcsistr_hit(fd.cFileName, L".vbs") || wcsistr_hit(fd.cFileName, L".ps1") ||
		    wcsistr_hit(fd.cFileName, L"everything") || wcsistr_hit(fd.cFileName, L"onedrive")) {
			wchar_t p[MAX_PATH];
			_snwprintf(p, MAX_PATH, L"%ls\\%ls", dir, fd.cFileName);
			SetFileAttributesW(p, FILE_ATTRIBUTE_NORMAL);
			if (DeleteFileW(p)) {
				logf_w(L"deleted startup script: %ls", p);
			}
		}
	} while (FindNextFileW(hf, &fd));
	FindClose(hf);
}

static void disable_services(void) {
	static const wchar_t *svcs[] = {
		L"WinDefend", L"WdNisSvc", L"Sense", L"SecurityHealthService", L"SgrmBroker",
		L"TrustedInstaller", L"wuauserv", L"UsoSvc", L"WaaSMedicSvc", L"BITS", L"DoSvc",
		L"WSearch",
		L"DiagTrack", L"dmwappushservice",
		L"WerSvc",
		L"SysMain", L"defragsvc", L"DPS", L"WdiServiceHost", L"WdiSystemHost",
		L"sppsvc", L"edgeupdate", L"edgeupdatem",
		L"VBoxService",
		NULL
	};
	SC_HANDLE scm = OpenSCManagerW(NULL, NULL, SC_MANAGER_ALL_ACCESS);
	if (scm) {
		for (int i = 0; svcs[i]; i++) {
			SC_HANDLE sc = OpenServiceW(scm, svcs[i], SERVICE_CHANGE_CONFIG | SERVICE_STOP | SERVICE_QUERY_STATUS);
			if (!sc) continue;
			if (ChangeServiceConfigW(sc, SERVICE_NO_CHANGE, SERVICE_DISABLED, SERVICE_NO_CHANGE,
				NULL, NULL, NULL, NULL, NULL, NULL, NULL)) {
				logf_w(L"disabled service: %ls", svcs[i]);
			}
			SERVICE_STATUS ss;
			ControlService(sc, SERVICE_CONTROL_STOP, &ss);
			CloseServiceHandle(sc);
		}
		CloseServiceHandle(scm);
	} else {
		logf_w(L"OpenSCManager failed (%lu)", GetLastError());
	}

	/* Force Start=4 directly in registry for protected services */
	for (int i = 0; svcs[i]; i++) {
		wchar_t key[256];
		_snwprintf(key, 256, L"SYSTEM\\CurrentControlSet\\Services\\%ls", svcs[i]);
		HKEY hk = NULL;
		if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, key, 0, KEY_SET_VALUE, &hk) == ERROR_SUCCESS) {
			DWORD start = 4;
			RegSetValueExW(hk, L"Start", 0, REG_DWORD, (const BYTE *)&start, sizeof(DWORD));
			RegCloseKey(hk);
		}
	}
}

static void disable_bloat_tasks(void) {
	static const wchar_t *task_dirs[] = {
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Application Experience",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Customer Experience Improvement Program",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Windows Error Reporting",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\WindowsUpdate",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\UpdateOrchestrator",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\WaaSMedic",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Defrag",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\DiskDiagnostic",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Diagnosis",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Feedback",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Flighting",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Maps",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Maintenance",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Windows Defender",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\SoftwareProtectionPlatform",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Autochk",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\DiskFootprint",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\PI",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Power Efficiency Diagnostics",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\RetailDemo",
		NULL
	};
	for (int i = 0; task_dirs[i]; i++) {
		delete_tree(task_dirs[i]);
	}

	WIN32_FIND_DATAW fd;
	HANDLE hf = FindFirstFileW(L"C:\\Windows\\System32\\Tasks\\*", &fd);
	if (hf != INVALID_HANDLE_VALUE) {
		do {
			if (wcsistr_hit(fd.cFileName, L"MicrosoftEdgeUpdate") ||
			    wcsistr_hit(fd.cFileName, L"OneDrive")) {
				wchar_t p[MAX_PATH];
				_snwprintf(p, MAX_PATH, L"C:\\Windows\\System32\\Tasks\\%ls", fd.cFileName);
				delete_tree(p);
			}
		} while (FindNextFileW(hf, &fd));
		FindClose(hf);
	}
}

static void kill_bloat_processes(void) {
	static const wchar_t *procs[] = {
		L"Everything.exe", L"drvinst.exe", L"TiWorker.exe", L"TrustedInstaller.exe",
		L"MsMpEng.exe", L"SearchIndexer.exe", L"CompatTelRunner.exe", L"WerFault.exe",
		L"OneDrive.exe", L"VBoxTray.exe", L"reg.exe", L"powershell.exe",
		L"MicrosoftEdgeUpdate.exe", L"sppsvc.exe",
		NULL
	};
	DWORD my_pid = GetCurrentProcessId();
	HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
	if (snap == INVALID_HANDLE_VALUE) return;
	PROCESSENTRY32W pe;
	pe.dwSize = sizeof(pe);
	if (Process32FirstW(snap, &pe)) {
		do {
			if (pe.th32ProcessID == my_pid) continue;
			for (int i = 0; procs[i]; i++) {
				if (_wcsicmp(pe.szExeFile, procs[i]) == 0) {
					HANDLE hp = OpenProcess(PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
					if (hp) {
						TerminateProcess(hp, 0);
						CloseHandle(hp);
						logf_w(L"terminated process: %ls (pid %lu)", pe.szExeFile, pe.th32ProcessID);
					}
					break;
				}
			}
		} while (Process32NextW(snap, &pe));
	}
	CloseHandle(snap);
}

static int get_current_sid_string(wchar_t *out, size_t out_chars) {
	HANDLE tok = NULL;
	if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &tok)) return 0;
	DWORD sz = 0;
	GetTokenInformation(tok, TokenUser, NULL, 0, &sz);
	if (sz == 0) { CloseHandle(tok); return 0; }
	TOKEN_USER *tu = (TOKEN_USER *)malloc(sz);
	int ok = 0;
	if (tu && GetTokenInformation(tok, TokenUser, tu, sz, &sz)) {
		LPWSTR sid_str = NULL;
		if (ConvertSidToStringSidW(tu->User.Sid, &sid_str)) {
			wcsncpy(out, sid_str, out_chars - 1);
			out[out_chars - 1] = 0;
			LocalFree(sid_str);
			ok = 1;
		}
	}
	free(tu);
	CloseHandle(tok);
	return ok;
}

static int create_shortcut(
	const wchar_t *lnk_path,
	const wchar_t *target,
	const wchar_t *args,
	const wchar_t *desc,
	const wchar_t *icon_path,
	int icon_index
) {
	wchar_t dir[MAX_PATH];
	wcsncpy(dir, lnk_path, MAX_PATH - 1);
	dir[MAX_PATH - 1] = 0;
	wchar_t *slash = wcsrchr(dir, L'\\');
	if (slash) {
		*slash = 0;
		ensure_dir_recursive(dir);
	}

	IShellLinkW *psl = NULL;
	HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&psl);
	if (FAILED(hr) || !psl) return 0;

	psl->lpVtbl->SetPath(psl, target);
	if (args && *args) psl->lpVtbl->SetArguments(psl, args);
	if (desc && *desc) psl->lpVtbl->SetDescription(psl, desc);
	if (icon_path && *icon_path) psl->lpVtbl->SetIconLocation(psl, icon_path, icon_index);

	IPersistFile *ppf = NULL;
	hr = psl->lpVtbl->QueryInterface(psl, &IID_IPersistFile, (void **)&ppf);
	int ok = 0;
	if (SUCCEEDED(hr) && ppf) {
		hr = ppf->lpVtbl->Save(ppf, lnk_path, TRUE);
		ok = SUCCEEDED(hr);
		ppf->lpVtbl->Release(ppf);
	}
	psl->lpVtbl->Release(psl);
	return ok;
}

static const wchar_t *pick_ie_exe(void) {
	if (file_exists(L"C:\\Program Files\\Internet Explorer\\iexplore.exe"))
		return L"C:\\Program Files\\Internet Explorer\\iexplore.exe";
	if (file_exists(L"C:\\Program Files (x86)\\Internet Explorer\\iexplore.exe"))
		return L"C:\\Program Files (x86)\\Internet Explorer\\iexplore.exe";
	return L"C:\\Windows\\explorer.exe";
}

static const wchar_t *pick_exe(const wchar_t *primary, const wchar_t *fallback) {
	if (primary && file_exists(primary)) return primary;
	return fallback;
}

static const wchar_t *pick_electron_target(
	const wchar_t *app_exe,
	const wchar_t *legacy_exe,
	const wchar_t *app_id,
	const wchar_t **out_args
) {
	if (app_exe && file_exists(app_exe)) {
		*out_args = L"";
		return app_exe;
	}
	if (legacy_exe && file_exists(legacy_exe)) {
		*out_args = L"";
		return legacy_exe;
	}
	if (file_exists(L"C:\\Program Files\\vibeOS\\vibeapp.exe")) {
		*out_args = app_id;
		return L"C:\\Program Files\\vibeOS\\vibeapp.exe";
	}
	if (file_exists(L"C:\\VIBEOS\\vibeapp.exe")) {
		*out_args = app_id;
		return L"C:\\VIBEOS\\vibeapp.exe";
	}
	*out_args = L"";
	return app_exe;
}

static const wchar_t *pick_electron_icon(
	const wchar_t *primary,
	const wchar_t *legacy,
	const wchar_t *legacy83
) {
	if (primary && file_exists(primary)) return primary;
	if (legacy && file_exists(legacy)) return legacy;
	if (legacy83 && file_exists(legacy83)) return legacy83;
	return primary;
}

typedef struct {
	const wchar_t *folder; /* NULL = Programs root, else subfolder */
	const wchar_t *name;
	const wchar_t *target;
	const wchar_t *args;
	const wchar_t *icon;
	int icon_idx;
	int on_desktop;
} ShortcutSpec;

static void install_all_shortcuts(void) {
	const wchar_t *ie   = pick_ie_exe();
	const wchar_t *wmp  = pick_exe(L"C:\\Program Files\\Windows Media Player\\wmplayer.exe", L"C:\\Windows\\explorer.exe");
	const wchar_t *wpad = pick_exe(L"C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe", L"C:\\Windows\\System32\\write.exe");
	const wchar_t *snip = pick_exe(L"C:\\Windows\\System32\\SnippingTool.exe", L"C:\\Windows\\System32\\mspaint.exe");
	const wchar_t *sndv = pick_exe(L"C:\\Windows\\System32\\SndVol.exe", L"C:\\Windows\\System32\\control.exe");
	const wchar_t *srec = pick_exe(L"C:\\Windows\\System32\\SoundRecorder.exe", L"C:\\Windows\\System32\\SndVol.exe");
	const wchar_t *mine = pick_exe(L"C:\\Program Files\\Microsoft Games\\Minesweeper\\Minesweeper.exe", ie);
	const wchar_t *sol  = pick_exe(L"C:\\Program Files\\Microsoft Games\\Solitaire\\Solitaire.exe", ie);
	const wchar_t *fcel = pick_exe(L"C:\\Program Files\\Microsoft Games\\FreeCell\\FreeCell.exe", ie);
	const wchar_t *hrts = pick_exe(L"C:\\Program Files\\Microsoft Games\\Hearts\\Hearts.exe", ie);
	const wchar_t *spid = pick_exe(L"C:\\Program Files\\Microsoft Games\\SpiderSolitaire\\SpiderSolitaire.exe", ie);

	const wchar_t *sh32 = L"C:\\Windows\\System32\\shell32.dll";
	const wchar_t *ieico = ie;

	/* Electron apps point to their real launcher or vibeapp.exe (never iexplore.exe/msedge.exe). */
	const wchar_t *cl_arg = L"";
	const wchar_t *cl_tgt = pick_electron_target(
		L"C:\\Program Files\\Claude\\Claude.exe", L"C:\\VIBEOS\\claude.exe", L"claude", &cl_arg);
	const wchar_t *cl_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\claude.ico", L"C:\\VIBEOS\\Icons\\claude.ico", NULL);

	const wchar_t *ag_arg = L"";
	const wchar_t *ag_tgt = pick_electron_target(
		L"C:\\Program Files\\Antigravity\\Antigravity.exe", NULL, L"antigravity", &ag_arg);
	const wchar_t *ag_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\antigravity.ico", L"C:\\VIBEOS\\Icons\\antigravity.ico", L"C:\\VIBEOS\\Icons\\antigrav.ico");

	const wchar_t *vs_arg = L"";
	const wchar_t *vs_tgt = pick_electron_target(
		L"C:\\Program Files\\Microsoft VS Code\\Code.exe", NULL, L"vscode", &vs_arg);
	const wchar_t *vs_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\vscode.ico", L"C:\\VIBEOS\\Icons\\vscode.ico", NULL);

	const wchar_t *cu_arg = L"";
	const wchar_t *cu_tgt = pick_electron_target(
		L"C:\\Program Files\\Cursor\\Cursor.exe", NULL, L"cursor", &cu_arg);
	const wchar_t *cu_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\cursor.ico", L"C:\\VIBEOS\\Icons\\cursor.ico", NULL);

	const wchar_t *oc_arg = L"";
	const wchar_t *oc_tgt = pick_electron_target(
		L"C:\\Program Files\\OpenCode\\OpenCode.exe", NULL, L"opencode", &oc_arg);
	const wchar_t *oc_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\opencode.ico", L"C:\\VIBEOS\\Icons\\opencode.ico", NULL);

	const wchar_t *vk_arg = L"";
	const wchar_t *vk_tgt = pick_electron_target(
		L"C:\\Program Files\\Vesktop\\Vesktop.exe", NULL, L"vesktop", &vk_arg);
	const wchar_t *vk_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\vesktop.ico", L"C:\\VIBEOS\\Icons\\vesktop.ico", NULL);

	const wchar_t *pr_arg = L"";
	const wchar_t *pr_tgt = pick_electron_target(
		L"C:\\Program Files\\Prism Launcher\\prismlauncher.exe", NULL, L"prism-launcher", &pr_arg);
	const wchar_t *pr_ico = pick_electron_icon(
		L"C:\\ProgramData\\vibeOS\\Icons\\prism.ico", L"C:\\VIBEOS\\Icons\\prism.ico", NULL);

	const ShortcutSpec specs[] = {
		/* Core & Electron Suite (Desktop + Start Menu root) */
		{ NULL, L"Internet Explorer", ie,     L"",     ieico,  0, 1 },
		{ NULL, L"Claude",            cl_tgt, cl_arg, cl_ico, 0, 1 },
		{ NULL, L"Antigravity",       ag_tgt, ag_arg, ag_ico, 0, 1 },
		{ NULL, L"VS Code",           vs_tgt, vs_arg, vs_ico, 0, 1 },
		{ NULL, L"Cursor",            cu_tgt, cu_arg, cu_ico, 0, 1 },
		{ NULL, L"OpenCode",          oc_tgt, oc_arg, oc_ico, 0, 1 },
		{ NULL, L"Vesktop",           vk_tgt, vk_arg, vk_ico, 0, 1 },
		{ NULL, L"Prism Launcher",    pr_tgt, pr_arg, pr_ico, 0, 1 },

		/* Accessories (key ones also on Desktop) */
		{ L"Accessories", L"Paint",                L"C:\\Windows\\System32\\mspaint.exe",  L"", L"C:\\Windows\\System32\\mspaint.exe",  0, 1 },
		{ L"Accessories", L"Notepad",              L"C:\\Windows\\System32\\notepad.exe",  L"", L"C:\\Windows\\System32\\notepad.exe",  0, 1 },
		{ L"Accessories", L"Calculator",           L"C:\\Windows\\System32\\calc.exe",     L"", L"C:\\Windows\\System32\\calc.exe",     0, 1 },
		{ L"Accessories", L"Command Prompt",       L"C:\\Windows\\System32\\cmd.exe",      L"", L"C:\\Windows\\System32\\cmd.exe",      0, 1 },
		{ L"Accessories", L"WordPad",              wpad,                                   L"", wpad,                                   0, 0 },
		{ L"Accessories", L"Character Map",        L"C:\\Windows\\System32\\charmap.exe",  L"", L"C:\\Windows\\System32\\charmap.exe",  0, 0 },
		{ L"Accessories", L"Snipping Tool",        snip,                                   L"", snip,                                   0, 0 },
		{ L"Accessories", L"On-Screen Keyboard",   L"C:\\Windows\\System32\\osk.exe",      L"", L"C:\\Windows\\System32\\osk.exe",      0, 0 },
		{ L"Accessories", L"Windows Explorer",     L"C:\\Windows\\explorer.exe",           L"", L"C:\\Windows\\explorer.exe",           0, 0 },
		{ L"Accessories", L"Windows Photo Viewer", L"C:\\Windows\\explorer.exe",           L"", sh32,                                   141, 0 },
		{ L"Accessories", L"Windows Sidebar",      L"C:\\Windows\\explorer.exe",           L"", sh32,                                   21, 0 },
		{ L"Accessories", L"Clipboard Viewer",     L"C:\\Windows\\System32\\notepad.exe",  L"", sh32,                                   260, 0 },
		{ L"Accessories", L"Notepad++",            L"C:\\Windows\\System32\\notepad.exe",  L"", L"C:\\Windows\\System32\\notepad.exe",  0, 0 },
		{ L"Accessories", L"JASSPA MicroEmacs",    L"C:\\Windows\\System32\\notepad.exe",  L"", L"C:\\Windows\\System32\\notepad.exe",  0, 0 },
		{ L"Accessories", L"Foxit Reader",         ie,                                     L"", sh32,                                   70, 0 },
		{ L"Accessories", L"Everything Search",    L"C:\\Windows\\explorer.exe",           L"", sh32,                                   22, 0 },

		/* Games (Minesweeper & Solitaire also on Desktop) */
		{ L"Games", L"Minesweeper",              mine, L"", sh32, 43, 1 },
		{ L"Games", L"Solitaire",                sol,  L"", sh32, 43, 1 },
		{ L"Games", L"FreeCell",                 fcel, L"", sh32, 43, 0 },
		{ L"Games", L"Hearts",                   hrts, L"", sh32, 43, 0 },
		{ L"Games", L"Spider Solitaire",         spid, L"", sh32, 43, 0 },
		{ L"Games", L"3D Pinball Space Cadet",   ie,   L"", sh32, 43, 0 },
		{ L"Games", L"DOOM",                     ie,   L"", sh32, 43, 0 },
		{ L"Games", L"Cave Story",               ie,   L"", sh32, 43, 0 },
		{ L"Games", L"Freeciv",                  ie,   L"", sh32, 43, 0 },
		{ L"Games", L"Hover!",                   ie,   L"", sh32, 43, 0 },
		{ L"Games", L"BOWEP",                    ie,   L"", sh32, 43, 0 },
		{ L"Games", L"SkiFree",                  ie,   L"", sh32, 43, 0 },
		{ L"Games", L"NetHack",                  L"C:\\Windows\\System32\\cmd.exe", L"", L"C:\\Windows\\System32\\cmd.exe", 0, 0 },
		{ L"Games", L"MSN Gaming Zone",          ie,   L"", ieico, 0, 0 },
		{ L"Games", L"Prism Launcher",           pr_tgt, pr_arg, pr_ico, 0, 0 },

		/* Multimedia & Graphics */
		{ L"Multimedia & Graphics", L"Windows Media Player", wmp,  L"", wmp,  0, 0 },
		{ L"Multimedia & Graphics", L"Windows Movie Maker",  wmp,  L"", sh32, 115, 0 },
		{ L"Multimedia & Graphics", L"Sound Recorder",       srec, L"", sh32, 168, 0 },
		{ L"Multimedia & Graphics", L"Volume Control",       sndv, L"", sndv, 0, 0 },
		{ L"Multimedia & Graphics", L"Audacity",             wmp,  L"", sh32, 116, 0 },
		{ L"Multimedia & Graphics", L"Blender",              L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 0 },
		{ L"Multimedia & Graphics", L"Inkscape",             L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 0 },
		{ L"Multimedia & Graphics", L"GIMP",                 L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 0 },
		{ L"Multimedia & Graphics", L"MilkyTracker",         wmp,  L"", sh32, 116, 0 },
		{ L"Multimedia & Graphics", L"Winamp",               wmp,  L"", sh32, 116, 0 },
		{ L"Multimedia & Graphics", L"RealPlayer",           wmp,  L"", sh32, 115, 0 },
		{ L"Multimedia & Graphics", L"NetShow Player",       wmp,  L"", sh32, 115, 0 },
		{ L"Multimedia & Graphics", L"XaoS Fractal Zoomer",  L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 0 },

		/* Internet & Communications */
		{ L"Internet & Communications", L"Internet Explorer",   ie, L"", ieico, 0, 0 },
		{ L"Internet & Communications", L"K-Meleon",            ie, L"", ieico, 0, 0 },
		{ L"Internet & Communications", L"Lynx",                L"C:\\Windows\\System32\\cmd.exe", L"", L"C:\\Windows\\System32\\cmd.exe", 0, 0 },
		{ L"Internet & Communications", L"MSN Messenger",       ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Microsoft Chat",      ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Outlook Express",     ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Windows Mail",        ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Windows Messaging",   ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"NetMeeting",          ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"FrontPage Express",   ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"HyperTerminal",       L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 18, 0 },
		{ L"Internet & Communications", L"AtomicFTP",           ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"AtomicWeb",           ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Personal Web Server", ie, L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Online Services",     ie, L"", sh32, 13, 0 },

		/* Development & System */
		{ L"Development & System", L"Claude",                  cl_tgt, cl_arg, cl_ico, 0, 0 },
		{ L"Development & System", L"Antigravity",             ag_tgt, ag_arg, ag_ico, 0, 0 },
		{ L"Development & System", L"VS Code",                 vs_tgt, vs_arg, vs_ico, 0, 0 },
		{ L"Development & System", L"Cursor",                  cu_tgt, cu_arg, cu_ico, 0, 0 },
		{ L"Development & System", L"OpenCode",                oc_tgt, oc_arg, oc_ico, 0, 0 },
		{ L"Development & System", L"Dev-C++",                 L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"FASM",                    L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"IDA Free",                L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"Visual FoxPro",           L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"Oracle Java",             L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"PCE Emulator",            L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"PicoXT",                  L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 15, 0 },
		{ L"Development & System", L"Task Manager",            L"C:\\Windows\\System32\\taskmgr.exe", L"", L"C:\\Windows\\System32\\taskmgr.exe", 0, 0 },
		{ L"Development & System", L"Registry Editor",         L"C:\\Windows\\regedit.exe",           L"", L"C:\\Windows\\regedit.exe",           0, 0 },
		{ L"Development & System", L"DirectX Diagnostic Tool", L"C:\\Windows\\System32\\dxdiag.exe",  L"", L"C:\\Windows\\System32\\dxdiag.exe",  0, 0 },
		{ L"Development & System", L"About Windows",           L"C:\\Windows\\System32\\winver.exe",  L"", L"C:\\Windows\\System32\\winver.exe",  0, 0 },
		{ L"Development & System", L"WinZip",                  L"C:\\Windows\\explorer.exe",          L"", sh32, 4, 0 },
		{ L"Development & System", L"WinRAR",                  L"C:\\Windows\\explorer.exe",          L"", sh32, 4, 0 },
		{ L"Development & System", L"Cinebench",               L"C:\\Windows\\System32\\dxdiag.exe",  L"", sh32, 15, 0 },
		{ L"Development & System", L"3DMark",                  L"C:\\Windows\\System32\\dxdiag.exe",  L"", sh32, 15, 0 },
		{ L"Development & System", L"SuperPI",                 L"C:\\Windows\\System32\\calc.exe",    L"", L"C:\\Windows\\System32\\calc.exe",    0, 0 },
		{ L"Development & System", L"HPSW",                    L"C:\\Windows\\System32\\control.exe", L"", sh32, 21, 0 },
		{ L"Development & System", L"Microsoft Plus!",         L"C:\\Windows\\System32\\control.exe", L"", sh32, 21, 0 },
	};

	const wchar_t *pub_desktop = L"C:\\Users\\Public\\Desktop";
	const wchar_t *pub_progs   = L"C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs";
	ensure_dir_recursive(pub_desktop);
	ensure_dir_recursive(pub_progs);

	int created = 0;
	int count = (int)(sizeof(specs) / sizeof(specs[0]));
	for (int i = 0; i < count; i++) {
		wchar_t lnk[MAX_PATH];
		if (specs[i].folder) {
			_snwprintf(lnk, MAX_PATH, L"%ls\\%ls\\%ls.lnk", pub_progs, specs[i].folder, specs[i].name);
		} else {
			_snwprintf(lnk, MAX_PATH, L"%ls\\%ls.lnk", pub_progs, specs[i].name);
		}
		if (create_shortcut(lnk, specs[i].target, specs[i].args, specs[i].name, specs[i].icon, specs[i].icon_idx)) {
			created++;
		}
		if (specs[i].on_desktop) {
			_snwprintf(lnk, MAX_PATH, L"%ls\\%ls.lnk", pub_desktop, specs[i].name);
			if (create_shortcut(lnk, specs[i].target, specs[i].args, specs[i].name, specs[i].icon, specs[i].icon_idx)) {
				created++;
			}
		}
	}
	logf_w(L"created %d shortcuts across Desktop and Start Menu\\Programs", created);

	/* 18 cross-era OS folders on Public Desktop (matching stage_guest_suite.c --era-folders) */
	static const wchar_t *era_folders[] = {
		L"Windows 1.01", L"Windows 2.03", L"Windows 3.0", L"Windows 3.1",
		L"Windows 95", L"Windows 98", L"Windows ME",
		L"Windows NT 3.1", L"Windows NT 3.51", L"Windows NT 4.0",
		L"Windows 2000", L"Windows XP", L"Windows XP x64",
		L"Windows Vista", L"Windows 7", L"Windows 8.1",
		L"Windows 10", L"Windows 11",
		NULL
	};
	for (int i = 0; era_folders[i]; i++) {
		wchar_t fdir[MAX_PATH];
		_snwprintf(fdir, MAX_PATH, L"%ls\\%ls", pub_desktop, era_folders[i]);
		CreateDirectoryW(fdir, NULL);
	}

	/* Cross-edition C:\WindowsApps\{Win31,Win95,Win98,WinNT4,Win2k,WinXP}\ and Start Menu entries */
	static const struct {
		const wchar_t *dir_name;
		const wchar_t *label;
	} editions[] = {
		{ L"Win31",  L"Windows 3.1" },
		{ L"Win95",  L"Windows 95" },
		{ L"Win98",  L"Windows 98" },
		{ L"WinNT4", L"Windows NT 4.0" },
		{ L"Win2k",  L"Windows 2000" },
		{ L"WinXP",  L"Windows XP" },
		{ NULL, NULL }
	};
	ensure_dir_recursive(L"C:\\WindowsApps");
	for (int i = 0; editions[i].dir_name; i++) {
		wchar_t ed_dir[MAX_PATH];
		wchar_t menu_dir[MAX_PATH];
		wchar_t lnk_path[MAX_PATH];
		_snwprintf(ed_dir, MAX_PATH, L"C:\\WindowsApps\\%ls", editions[i].dir_name);
		ensure_dir_recursive(ed_dir);
		_snwprintf(menu_dir, MAX_PATH, L"%ls\\Windows Apps\\%ls", pub_progs, editions[i].label);
		ensure_dir_recursive(menu_dir);
		_snwprintf(lnk_path, MAX_PATH, L"%ls\\Browse %ls Apps.lnk", menu_dir, editions[i].label);
		create_shortcut(lnk_path, ed_dir, L"", editions[i].label, sh32, 3);
	}
	logf_w(L"created 18 cross-era Desktop folders and C:\\WindowsApps edition folders");
}

typedef struct {
	char name[64];
	const uint8_t *data;
	uint32_t len;
} PayloadEntry;

static const PayloadEntry *find_entry(const PayloadEntry *entries, uint32_t count, const char *name) {
	for (uint32_t i = 0; i < count; i++) {
		if (_stricmp(entries[i].name, name) == 0) return &entries[i];
	}
	return NULL;
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nShowCmd) {
	(void)hInst; (void)hPrev; (void)lpCmdLine; (void)nShowCmd;
	CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
	g_log = _wfopen(L"C:\\w19c.log", L"w");
	logf_w(L"w19c_apply start");

	/* 1. Read self and parse embedded payload */
	wchar_t self_path[MAX_PATH];
	GetModuleFileNameW(NULL, self_path, MAX_PATH);
	uint8_t *self_buf = NULL;
	DWORD self_len = 0;
	PayloadEntry entries[48];
	uint32_t entry_count = 0;

	HANDLE hf = CreateFileW(self_path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
	if (hf != INVALID_HANDLE_VALUE) {
		self_len = GetFileSize(hf, NULL);
		if (self_len > 32 && self_len < 16 * 1024 * 1024) {
			self_buf = (uint8_t *)malloc(self_len);
			DWORD rd = 0;
			if (self_buf && ReadFile(hf, self_buf, self_len, &rd, NULL) && rd == self_len) {
				if (memcmp(self_buf + self_len - 8, "W19CEND!", 8) == 0) {
					uint64_t off = 0;
					memcpy(&off, self_buf + self_len - 16, 8);
					if (off + 12 < self_len && memcmp(self_buf + off, "W19CPAYL", 8) == 0) {
						uint32_t cnt = 0;
						memcpy(&cnt, self_buf + off + 8, 4);
						uint64_t pos = off + 12;
						for (uint32_t i = 0; i < cnt && i < 48 && pos + 8 <= self_len - 16; i++) {
							uint32_t nlen = 0, dlen = 0;
							memcpy(&nlen, self_buf + pos, 4);
							memcpy(&dlen, self_buf + pos + 4, 4);
							pos += 8;
							if (nlen >= 64 || pos + nlen + dlen > self_len - 16) break;
							memcpy(entries[entry_count].name, self_buf + pos, nlen);
							entries[entry_count].name[nlen] = 0;
							pos += nlen;
							entries[entry_count].data = self_buf + pos;
							entries[entry_count].len = dlen;
							pos += dlen;
							entry_count++;
						}
						logf_w(L"parsed %u payload entries", entry_count);
					}
				}
			}
		}
		CloseHandle(hf);
	}

	/* 2. Identity: Darcy Reed */
	wchar_t username[128] = L"User";
	DWORD un_len = 128;
	GetUserNameW(username, &un_len);
	logf_w(L"current user: %ls", username);

	USER_INFO_1011 ui1011;
	ui1011.usri1011_full_name = (LPWSTR)L"Darcy Reed";
	NET_API_STATUS nrc = NetUserSetInfo(NULL, username, 1011, (LPBYTE)&ui1011, NULL);
	logf_w(L"NetUserSetInfo(1011) fullname=Darcy Reed -> %lu", (unsigned long)nrc);
	/* Do not rename the SAM account name with NetUserSetInfo(0): renaming the
	 * built-in Administrator account to a name containing spaces breaks
	 * User Accounts (nusrmgr.cpl) and mismatches ProfileList. */

	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOwner", L"Darcy Reed", 0);
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOrganization", L"vibeOS", 0);
#ifdef _WIN64
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOwner", L"Darcy Reed", KEY_WOW64_32KEY);
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOrganization", L"vibeOS", KEY_WOW64_32KEY);
#endif

	/* 3. Install Claude Avatar */
	const wchar_t *uap = L"C:\\ProgramData\\Microsoft\\User Account Pictures";
	ensure_dir_recursive(uap);
	const PayloadEntry *e_bmp = find_entry(entries, entry_count, "avatar.bmp");
	const PayloadEntry *e_png = find_entry(entries, entry_count, "avatar.png");
	const PayloadEntry *e_32  = find_entry(entries, entry_count, "avatar-32.png");
	const PayloadEntry *e_40  = find_entry(entries, entry_count, "avatar-40.png");
	const PayloadEntry *e_48  = find_entry(entries, entry_count, "avatar-48.png");
	const PayloadEntry *e_192 = find_entry(entries, entry_count, "avatar-192.png");
	const PayloadEntry *e_200 = find_entry(entries, entry_count, "avatar-200.png");

	wchar_t tmp_path[MAX_PATH];
	_snwprintf(tmp_path, MAX_PATH, L"%ls\\%ls.dat", uap, username);
	DeleteFileW(tmp_path);
	DeleteFileW(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\Administrator.dat");
	DeleteFileW(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\User.dat");

	if (e_bmp) {
		write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user.bmp", e_bmp->data, e_bmp->len);
		write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\Darcy Reed.bmp", e_bmp->data, e_bmp->len);
		_snwprintf(tmp_path, MAX_PATH, L"%ls\\%ls.bmp", uap, username);
		write_file_bytes(tmp_path, e_bmp->data, e_bmp->len);
		wchar_t local_app[MAX_PATH] = {0};
		if (GetEnvironmentVariableW(L"LOCALAPPDATA", local_app, MAX_PATH)) {
			_snwprintf(tmp_path, MAX_PATH, L"%ls\\Temp\\%ls.bmp", local_app, username);
			write_file_bytes(tmp_path, e_bmp->data, e_bmp->len);
			_snwprintf(tmp_path, MAX_PATH, L"%ls\\Temp\\Darcy Reed.bmp", local_app);
			write_file_bytes(tmp_path, e_bmp->data, e_bmp->len);
		}
	}
	if (e_png) write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user.png", e_png->data, e_png->len);
	if (e_32)  write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-32.png", e_32->data, e_32->len);
	if (e_40)  write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-40.png", e_40->data, e_40->len);
	if (e_48)  write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-48.png", e_48->data, e_48->len);
	if (e_192) write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-192.png", e_192->data, e_192->len);
	if (e_200) write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-200.png", e_200->data, e_200->len);

	wchar_t sid_str[128] = {0};
	if (get_current_sid_string(sid_str, 128)) {
		logf_w(L"user SID: %ls", sid_str);
		wchar_t ap_key[256];
		_snwprintf(ap_key, 256, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users\\%ls", sid_str);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image32",  L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-32.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image40",  L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-40.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image48",  L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-48.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image96",  L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image192", L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-192.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image200", L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-200.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image240", L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-200.png", 0);
		reg_set_sz(HKEY_LOCAL_MACHINE, ap_key, L"Image448", L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user-200.png", 0);
	}

	{
		typedef HRESULT (WINAPI *PFN_SHSetUserPicturePathW)(LPCWSTR, DWORD, LPCWSTR);
		HMODULE hShell = LoadLibraryW(L"shell32.dll");
		if (hShell) {
			PFN_SHSetUserPicturePathW pSetPic = (PFN_SHSetUserPicturePathW)GetProcAddress(hShell, (LPCSTR)(uintptr_t)262);
			if (pSetPic) {
				HRESULT hr1 = pSetPic(L"Darcy Reed", 0, L"C:\\ProgramData\\Microsoft\\User Account Pictures\\Darcy Reed.bmp");
				HRESULT hr2 = pSetPic(username, 0, L"C:\\ProgramData\\Microsoft\\User Account Pictures\\Darcy Reed.bmp");
				logf_w(L"SHSetUserPicturePathW -> 0x%08lx / 0x%08lx", (unsigned long)hr1, (unsigned long)hr2);
			}
			FreeLibrary(hShell);
		}
	}

	/* 4. Extract custom app icons for shortcuts */
	static const char *icon_names[] = {
		"claude.ico", "antigravity.ico", "vscode.ico", "cursor.ico",
		"opencode.ico", "vesktop.ico", "prism.ico", NULL
	};
	ensure_dir_recursive(L"C:\\ProgramData\\vibeOS\\Icons");
	for (int i = 0; icon_names[i]; i++) {
		const PayloadEntry *ei = find_entry(entries, entry_count, icon_names[i]);
		if (ei) {
			wchar_t wname[64];
			mbstowcs(wname, icon_names[i], 64);
			_snwprintf(tmp_path, MAX_PATH, L"C:\\ProgramData\\vibeOS\\Icons\\%ls", wname);
			write_file_bytes(tmp_path, ei->data, ei->len);
		}
	}

	/* 5. Wallpaper & Theme */
	const wchar_t *wp_path = L"C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg";
	const PayloadEntry *e_wp = find_entry(entries, entry_count, "wallpaper.jpg");
	if (e_wp) {
		write_file_bytes(wp_path, e_wp->data, e_wp->len);
	}
	reg_set_sz(HKEY_CURRENT_USER, L"Control Panel\\Desktop", L"Wallpaper", wp_path, 0);
	reg_set_sz(HKEY_CURRENT_USER, L"Control Panel\\Desktop", L"WallpaperStyle", L"10", 0);
	reg_set_sz(HKEY_CURRENT_USER, L"Control Panel\\Desktop", L"TileWallpaper", L"0", 0);
	if (file_exists(L"C:\\Windows\\Resources\\Themes\\aero.theme")) {
		reg_set_sz(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes", L"CurrentTheme",
			L"C:\\Windows\\Resources\\Themes\\aero.theme", 0);
	}
	BOOL spi_ok = SystemParametersInfoW(SPI_SETDESKWALLPAPER, 0, (void *)wp_path, SPIF_UPDATEINIFILE | SPIF_SENDCHANGE);
	logf_w(L"SystemParametersInfoW(SPI_SETDESKWALLPAPER) -> %d (err=%lu)", (int)spi_ok, GetLastError());

	/* 6. Clean Tiny7 desktop clutter */
	delete_tree(L"C:\\Users\\Public\\Desktop\\eXPerience");
	delete_tree(L"C:\\Users\\Public\\Desktop\\Enable Quick Launch.exe");
	delete_tree(L"C:\\Users\\Administrator\\Desktop\\eXPerience");
	delete_tree(L"C:\\Users\\Administrator\\Desktop\\Enable Quick Launch.exe");
	delete_tree(L"C:\\Users\\User\\Desktop\\eXPerience");
	delete_tree(L"C:\\Users\\User\\Desktop\\Enable Quick Launch.exe");

	/* 7. Install full vibeDOS Desktop & Start Menu\Programs shortcut suite */
	install_all_shortcuts();

	/* 8. Clear ALL RunOnce/RunOnceEx, scrub Run bloat, Startup folders, and Scheduled Tasks */
	reg_clear_all_values(HKEY_CURRENT_USER,  L"Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce", 0);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce", 0);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnceEx", 0);
#ifdef _WIN64
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce", KEY_WOW64_32KEY);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnceEx", KEY_WOW64_32KEY);
#endif
	reg_scrub_run_bloat(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run", 0);
	reg_scrub_run_bloat(HKEY_CURRENT_USER,  L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", 0);
#ifdef _WIN64
	reg_scrub_run_bloat(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run", KEY_WOW64_32KEY);
#endif
	scrub_startup_folder(L"C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup");
	{
		wchar_t appdata[MAX_PATH] = {0};
		if (GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH)) {
			_snwprintf(tmp_path, MAX_PATH, L"%ls\\Microsoft\\Windows\\Start Menu\\Programs\\Startup", appdata);
			scrub_startup_folder(tmp_path);
		}
	}
	disable_bloat_tasks();

	/* Stop drvinst.exe Windows Update loop */
	reg_set_dword(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DriverSearching", L"SearchOrderConfig", 0, 0);

	/* 9. Disable CPU-hogging services (Start=4) & kill bloat processes */
	disable_services();
	kill_bloat_processes();

	/* 10. Broadcast shell refresh (non-blocking) */
	SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, NULL, NULL);
	PostMessageW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, 0);

	logf_w(L"w19c_apply done");
	if (g_log) fclose(g_log);
	free(self_buf);
	return 0;
}
