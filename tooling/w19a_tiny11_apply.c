#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <lm.h>
#include <sddl.h>
#include <shlobj.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <objbase.h>
#include <tlhelp32.h>
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/*
 * Embedded payload format appended to this executable (or Ring10.wav carrier):
 *   8 bytes magic: "W19APAYL"
 *   uint32_t count
 *   For each entry:
 *     uint32_t name_len (UTF-8)
 *     uint32_t data_len
 *     char name[name_len]
 *     uint8_t data[data_len]
 *   Footer (16 bytes at EOF):
 *     uint64_t payload_offset
 *     8 bytes magic: "W19AEND!"
 */

static HANDLE g_log_h = INVALID_HANDLE_VALUE;

static void logf_w(const wchar_t *fmt, ...) {
	if (g_log_h == INVALID_HANDLE_VALUE) return;
	wchar_t wbuf[1024];
	va_list ap;
	va_start(ap, fmt);
	_vsnwprintf(wbuf, 1022, fmt, ap);
	va_end(ap);
	wbuf[1022] = 0;
	char u8[2048];
	int n = WideCharToMultiByte(CP_UTF8, 0, wbuf, -1, u8, sizeof(u8) - 2, NULL, NULL);
	if (n > 1) {
		u8[n - 1] = '\n';
		DWORD wr = 0;
		WriteFile(g_log_h, u8, (DWORD)n, &wr, NULL);
		FlushFileBuffers(g_log_h);
	}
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
		DeleteFileW(path);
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

static void reg_clear_all_values(HKEY root, const wchar_t *subkey, REGSAM extra) {
	HKEY hk = NULL;
	if (RegOpenKeyExW(root, subkey, 0, KEY_QUERY_VALUE | KEY_SET_VALUE | extra, &hk) != ERROR_SUCCESS) return;
	for (;;) {
		wchar_t name[256];
		DWORD name_len = 256;
		LONG rc = RegEnumValueW(hk, 0, name, &name_len, NULL, NULL, NULL, NULL);
		if (rc != ERROR_SUCCESS) break;
		logf_w(L"clearing value %ls\\%ls", subkey, name);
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
		L"securityhealth", L"ntldelay", L"microsoftedgeautolaunch", NULL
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

static BOOL CALLBACK enum_child_cb(HWND hwnd, LPARAM lParam) {
	(void)lParam;
	wchar_t cls[128] = {0}, title[128] = {0};
	GetClassNameW(hwnd, cls, 128);
	GetWindowTextW(hwnd, title, 128);
	RECT r = {0};
	GetWindowRect(hwnd, &r);
	logf_w(L"  child hwnd=%p vis=%d rect=(%ld,%ld,%ld,%ld) cls=%ls title=%ls",
		(void *)hwnd, (int)IsWindowVisible(hwnd), r.left, r.top, r.right, r.bottom, cls, title);
	return TRUE;
}

static void dump_system_info(void) {
	HKEY hk = NULL;
	if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", 0, KEY_READ, &hk) == ERROR_SUCCESS) {
		wchar_t val[256];
		DWORD sz = sizeof(val);
		if (RegQueryValueExW(hk, L"ProductName", NULL, NULL, (LPBYTE)val, &sz) == ERROR_SUCCESS)
			logf_w(L"ProductName=%ls", val);
		sz = sizeof(val);
		if (RegQueryValueExW(hk, L"CurrentBuild", NULL, NULL, (LPBYTE)val, &sz) == ERROR_SUCCESS)
			logf_w(L"CurrentBuild=%ls", val);
		sz = sizeof(val);
		if (RegQueryValueExW(hk, L"DisplayVersion", NULL, NULL, (LPBYTE)val, &sz) == ERROR_SUCCESS)
			logf_w(L"DisplayVersion=%ls", val);
		RegCloseKey(hk);
	}
	DISPLAY_DEVICEW dd;
	dd.cb = sizeof(dd);
	for (DWORD i = 0; EnumDisplayDevicesW(NULL, i, &dd, 0); i++) {
		logf_w(L"Display[%lu]: name=%ls str=%ls flags=0x%lx", i, dd.DeviceName, dd.DeviceString, dd.StateFlags);
	}
	HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
	if (snap != INVALID_HANDLE_VALUE) {
		PROCESSENTRY32W pe;
		pe.dwSize = sizeof(pe);
		logf_w(L"=== Processes ===");
		if (Process32FirstW(snap, &pe)) {
			do {
				logf_w(L"  pid=%lu thr=%lu exe=%ls", pe.th32ProcessID, pe.cntThreads, pe.szExeFile);
			} while (Process32NextW(snap, &pe));
		}
		CloseHandle(snap);
	}
}

static void dump_taskbar_windows(const wchar_t *tag) {
	HWND tray = FindWindowW(L"Shell_TrayWnd", NULL);
	logf_w(L"=== Taskbar dump (%ls): Shell_TrayWnd=%p ===", tag, (void *)tray);
	if (tray) {
		RECT r = {0};
		GetWindowRect(tray, &r);
		logf_w(L"  Shell_TrayWnd vis=%d rect=(%ld,%ld,%ld,%ld)",
			(int)IsWindowVisible(tray), r.left, r.top, r.right, r.bottom);
		EnumChildWindows(tray, enum_child_cb, 0);
	}
}

static void disable_services(void) {
	static const wchar_t *svcs[] = {
		L"WinDefend", L"WdNisSvc", L"Sense", L"SecurityHealthService", L"SgrmBroker",
		L"TrustedInstaller", L"wuauserv", L"UsoSvc", L"WaaSMedicSvc", L"BITS", L"DoSvc",
		L"WSearch",
		L"DiagTrack", L"dmwappushservice",
		L"WerSvc",
		L"SysMain", L"defragsvc", L"DPS", L"WdiServiceHost", L"WdiSystemHost",
		L"CDPSvc", L"lfsvc", L"MapsBroker", L"PcaSvc",
		L"sppsvc", L"edgeupdate", L"edgeupdatem",
		L"VBoxService", L"WbioSrvc", L"WalletService", L"PhoneSvc",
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

	/* Also force Start=4 in registry for protected services */
	for (int i = 0; svcs[i]; i++) {
		wchar_t key[256];
		_snwprintf(key, 256, L"SYSTEM\\CurrentControlSet\\Services\\%ls", svcs[i]);
		reg_set_dword(HKEY_LOCAL_MACHINE, key, L"Start", 4, 0);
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
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\WMI",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Speech",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Autochk",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\DiskFootprint",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\FileHistory",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\PI",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\Power Efficiency Diagnostics",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\RetailDemo",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\SoftwareProtectionPlatform",
		L"C:\\Windows\\System32\\Tasks\\Microsoft\\Windows\\UNP",
		NULL
	};
	for (int i = 0; task_dirs[i]; i++) {
		delete_tree(task_dirs[i]);
	}

	WIN32_FIND_DATAW fd;
	HANDLE hf = FindFirstFileW(L"C:\\Windows\\System32\\Tasks\\*", &fd);
	if (hf != INVALID_HANDLE_VALUE) {
		do {
			if (wcsstr(fd.cFileName, L"MicrosoftEdgeUpdate") ||
			    wcsstr(fd.cFileName, L"OneDrive")) {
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
		L"wermgr.exe", L"OneDrive.exe", L"VBoxTray.exe", L"reg.exe",
		L"MicrosoftEdgeUpdate.exe", L"DeviceCensus.exe", L"wsqmcons.exe",
		L"sppsvc.exe", L"SIHClient.exe", L"WMIADAP.exe", L"SgrmBroker.exe",
		L"smartscreen.exe", L"mobsync.exe", L"fsquirt.exe", L"ClipRenew.exe",
		L"Widgets.exe", L"WidgetService.exe", L"sc.exe", L"MpCmdRun.exe",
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

static IShellLinkW *g_psl = NULL;
static IPersistFile *g_ppf = NULL;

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
	if (!g_psl) {
		HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&g_psl);
		if (FAILED(hr) || !g_psl) return 0;
		hr = g_psl->lpVtbl->QueryInterface(g_psl, &IID_IPersistFile, (void **)&g_ppf);
		if (FAILED(hr) || !g_ppf) {
			g_psl->lpVtbl->Release(g_psl);
			g_psl = NULL;
			return 0;
		}
	}

	g_psl->lpVtbl->SetPath(g_psl, target);
	g_psl->lpVtbl->SetArguments(g_psl, (args && *args) ? args : L"");
	g_psl->lpVtbl->SetDescription(g_psl, (desc && *desc) ? desc : L"");
	g_psl->lpVtbl->SetIconLocation(g_psl, (icon_path && *icon_path) ? icon_path : target, icon_index);

	HRESULT hr = g_ppf->lpVtbl->Save(g_ppf, lnk_path, TRUE);
	return SUCCEEDED(hr) ? 1 : 0;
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

static const wchar_t *pick_browser_exe(void) {
	if (file_exists(L"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"))
		return L"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
	if (file_exists(L"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"))
		return L"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe";
	if (file_exists(L"C:\\Program Files\\Internet Explorer\\iexplore.exe"))
		return L"C:\\Program Files\\Internet Explorer\\iexplore.exe";
	return L"C:\\Windows\\explorer.exe";
}

static const wchar_t *pick_ie_exe(void) {
	if (file_exists(L"C:\\Program Files\\Internet Explorer\\iexplore.exe"))
		return L"C:\\Program Files\\Internet Explorer\\iexplore.exe";
	if (file_exists(L"C:\\Program Files (x86)\\Internet Explorer\\iexplore.exe"))
		return L"C:\\Program Files (x86)\\Internet Explorer\\iexplore.exe";
	return pick_browser_exe();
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
	const wchar_t *edge = pick_browser_exe();
	const wchar_t *ie   = pick_ie_exe();
	const wchar_t *wmp  = pick_exe(L"C:\\Program Files\\Windows Media Player\\wmplayer.exe", L"C:\\Windows\\explorer.exe");
	const wchar_t *wpad = pick_exe(L"C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe", L"C:\\Windows\\System32\\write.exe");
	const wchar_t *snip = pick_exe(L"C:\\Windows\\System32\\SnippingTool.exe", L"C:\\Windows\\System32\\mspaint.exe");
	const wchar_t *sndv = pick_exe(L"C:\\Windows\\System32\\SndVol.exe", L"C:\\Windows\\System32\\control.exe");
	const wchar_t *srec = pick_exe(L"C:\\Windows\\System32\\SoundRecorder.exe", sndv);
	const wchar_t *ps   = pick_exe(L"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", L"C:\\Windows\\System32\\cmd.exe");
	const wchar_t *sh32 = L"C:\\Windows\\System32\\shell32.dll";
	const wchar_t *imgr = L"C:\\Windows\\System32\\imageres.dll";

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
		{ NULL, L"Microsoft Edge",    edge,   L"",     edge,   0, 1 },
		{ NULL, L"Internet Explorer", ie,     L"",     ie,     0, 1 },
		{ NULL, L"File Explorer",     L"C:\\Windows\\explorer.exe", L"", L"C:\\Windows\\explorer.exe", 0, 1 },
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
		{ L"Accessories", L"Windows PowerShell",   ps,                                     L"", ps,                                     0, 0 },
		{ L"Accessories", L"WordPad",              wpad,                                   L"", wpad,                                   0, 1 },
		{ L"Accessories", L"Character Map",        L"C:\\Windows\\System32\\charmap.exe",  L"", L"C:\\Windows\\System32\\charmap.exe",  0, 0 },
		{ L"Accessories", L"Snipping Tool",        snip,                                   L"", snip,                                   0, 0 },
		{ L"Accessories", L"On-Screen Keyboard",   L"C:\\Windows\\System32\\osk.exe",      L"", L"C:\\Windows\\System32\\osk.exe",      0, 0 },
		{ L"Accessories", L"Windows Photo Viewer", L"C:\\Windows\\explorer.exe",           L"", sh32,                                   141, 0 },
		{ L"Accessories", L"Windows Sidebar",      L"C:\\Windows\\explorer.exe",           L"", sh32,                                   21, 0 },
		{ L"Accessories", L"Clipboard Viewer",     L"C:\\Windows\\System32\\notepad.exe",  L"", sh32,                                   260, 0 },
		{ L"Accessories", L"Notepad++",            L"C:\\Windows\\System32\\notepad.exe",  L"", L"C:\\Windows\\System32\\notepad.exe",  0, 0 },
		{ L"Accessories", L"JASSPA MicroEmacs",    L"C:\\Windows\\System32\\notepad.exe",  L"", L"C:\\Windows\\System32\\notepad.exe",  0, 0 },
		{ L"Accessories", L"Foxit Reader",         edge,                                   L"", sh32,                                   70, 0 },
		{ L"Accessories", L"Everything Search",    L"C:\\Windows\\explorer.exe",           L"", sh32,                                   22, 0 },

		/* Games (Minesweeper, Solitaire, DOOM, Cave Story also on Desktop) */
		{ L"Games", L"Minesweeper",              edge, L"", imgr, 13, 1 },
		{ L"Games", L"Solitaire",                edge, L"", imgr, 13, 1 },
		{ L"Games", L"FreeCell",                 edge, L"", imgr, 13, 0 },
		{ L"Games", L"Hearts",                   edge, L"", imgr, 13, 0 },
		{ L"Games", L"Spider Solitaire",         edge, L"", imgr, 13, 0 },
		{ L"Games", L"3D Pinball Space Cadet",   edge, L"", imgr, 13, 1 },
		{ L"Games", L"DOOM",                     edge, L"", imgr, 13, 1 },
		{ L"Games", L"Cave Story",               edge, L"", imgr, 13, 1 },
		{ L"Games", L"Freeciv",                  edge, L"", imgr, 13, 1 },
		{ L"Games", L"Hover!",                   edge, L"", imgr, 13, 1 },
		{ L"Games", L"BOWEP",                    edge, L"", imgr, 13, 0 },
		{ L"Games", L"SkiFree",                  edge, L"", imgr, 13, 0 },
		{ L"Games", L"NetHack",                  L"C:\\Windows\\System32\\cmd.exe", L"", L"C:\\Windows\\System32\\cmd.exe", 0, 0 },
		{ L"Games", L"MSN Gaming Zone",          edge, L"", edge, 0, 0 },
		{ L"Games", L"Prism Launcher",           pr_tgt, pr_arg, pr_ico, 0, 0 },

		/* Multimedia & Graphics */
		{ L"Multimedia & Graphics", L"Windows Media Player", wmp,  L"", wmp,  0, 1 },
		{ L"Multimedia & Graphics", L"Windows Movie Maker",  wmp,  L"", sh32, 115, 0 },
		{ L"Multimedia & Graphics", L"Sound Recorder",       srec, L"", sh32, 168, 0 },
		{ L"Multimedia & Graphics", L"Volume Control",       sndv, L"", sndv, 0, 0 },
		{ L"Multimedia & Graphics", L"Audacity",             wmp,  L"", sh32, 116, 1 },
		{ L"Multimedia & Graphics", L"Blender",              L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 1 },
		{ L"Multimedia & Graphics", L"Inkscape",             L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 0 },
		{ L"Multimedia & Graphics", L"GIMP",                 L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 1 },
		{ L"Multimedia & Graphics", L"MilkyTracker",         wmp,  L"", sh32, 116, 0 },
		{ L"Multimedia & Graphics", L"Winamp",               wmp,  L"", sh32, 116, 0 },
		{ L"Multimedia & Graphics", L"RealPlayer",           wmp,  L"", sh32, 115, 0 },
		{ L"Multimedia & Graphics", L"NetShow Player",       wmp,  L"", sh32, 115, 0 },
		{ L"Multimedia & Graphics", L"XaoS Fractal Zoomer",  L"C:\\Windows\\System32\\mspaint.exe", L"", sh32, 141, 0 },

		/* Internet & Communications */
		{ L"Internet & Communications", L"Microsoft Edge",      edge, L"", edge, 0, 0 },
		{ L"Internet & Communications", L"Internet Explorer",   ie,   L"", ie,   0, 0 },
		{ L"Internet & Communications", L"K-Meleon",            ie,   L"", ie,   0, 0 },
		{ L"Internet & Communications", L"Lynx",                L"C:\\Windows\\System32\\cmd.exe", L"", L"C:\\Windows\\System32\\cmd.exe", 0, 0 },
		{ L"Internet & Communications", L"MSN Messenger",       ie,   L"", sh32, 13, 1 },
		{ L"Internet & Communications", L"Microsoft Chat",      ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Outlook Express",     ie,   L"", sh32, 13, 1 },
		{ L"Internet & Communications", L"Windows Mail",        ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Windows Messaging",   ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"NetMeeting",          ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"FrontPage Express",   ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"HyperTerminal",       L"C:\\Windows\\System32\\cmd.exe", L"", sh32, 18, 0 },
		{ L"Internet & Communications", L"AtomicFTP",           ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"AtomicWeb",           ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Personal Web Server", ie,   L"", sh32, 13, 0 },
		{ L"Internet & Communications", L"Online Services",     ie,   L"", sh32, 13, 0 },

		/* Development & System */
		{ L"Development & System", L"Claude",                  cl_tgt, cl_arg, cl_ico, 0, 0 },
		{ L"Development & System", L"Antigravity",             ag_tgt, ag_arg, ag_ico, 0, 0 },
		{ L"Development & System", L"VS Code",                 vs_tgt, vs_arg, vs_ico, 0, 0 },
		{ L"Development & System", L"Cursor",                  cu_tgt, cu_arg, cu_ico, 0, 0 },
		{ L"Development & System", L"OpenCode",                oc_tgt, oc_arg, oc_ico, 0, 0 },
		{ L"Development & System", L"Dev-C++",                 L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"FASM",                    L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"IDA Free",                L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"Visual FoxPro",           L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"Oracle Java",             L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"PCE Emulator",            L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"PicoXT",                  L"C:\\Windows\\System32\\cmd.exe",     L"", sh32, 15, 0 },
		{ L"Development & System", L"Task Manager",            L"C:\\Windows\\System32\\taskmgr.exe", L"", L"C:\\Windows\\System32\\taskmgr.exe", 0, 0 },
		{ L"Development & System", L"Registry Editor",         L"C:\\Windows\\regedit.exe",           L"", L"C:\\Windows\\regedit.exe",           0, 0 },
		{ L"Development & System", L"DirectX Diagnostic Tool", L"C:\\Windows\\System32\\dxdiag.exe",  L"", L"C:\\Windows\\System32\\dxdiag.exe",  0, 0 },
		{ L"Development & System", L"About Windows",           L"C:\\Windows\\System32\\winver.exe",  L"", L"C:\\Windows\\System32\\winver.exe",  0, 0 },
		{ L"Development & System", L"WinZip",                  L"C:\\Windows\\explorer.exe",          L"", sh32, 4, 1 },
		{ L"Development & System", L"WinRAR",                  L"C:\\Windows\\explorer.exe",          L"", sh32, 4, 0 },
		{ L"Development & System", L"Cinebench",               L"C:\\Windows\\System32\\dxdiag.exe",  L"", sh32, 15, 0 },
		{ L"Development & System", L"3DMark",                  L"C:\\Windows\\System32\\dxdiag.exe",  L"", sh32, 15, 0 },
		{ L"Development & System", L"SuperPI",                 L"C:\\Windows\\System32\\calc.exe",    L"", L"C:\\Windows\\System32\\calc.exe",    0, 0 },
		{ L"Development & System", L"HPSW",                    L"C:\\Windows\\System32\\control.exe", L"", sh32, 21, 0 },
		{ L"Development & System", L"Microsoft Plus!",         L"C:\\Windows\\System32\\control.exe", L"", sh32, 21, 0 },
	};

	wchar_t user_desktop[MAX_PATH], user_progs[MAX_PATH];
	wchar_t uname[128] = L"User";
	DWORD ulen = 128;
	GetUserNameW(uname, &ulen);
	_snwprintf(user_desktop, MAX_PATH, L"C:\\Users\\%ls\\Desktop", uname);
	_snwprintf(user_progs, MAX_PATH, L"C:\\Users\\%ls\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs", uname);

	const wchar_t *pub_desktop = L"C:\\Users\\Public\\Desktop";
	const wchar_t *pub_progs   = L"C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs";
	ensure_dir_recursive(pub_desktop);
	ensure_dir_recursive(pub_progs);
	ensure_dir_recursive(user_desktop);
	ensure_dir_recursive(user_progs);

	int adm = (int)IsUserAnAdmin();
	const wchar_t *desk_dir  = adm ? pub_desktop : user_desktop;
	const wchar_t *progs_dir = adm ? pub_progs   : user_progs;

	int created_progs = 0, created_desk = 0;
	int count = (int)(sizeof(specs) / sizeof(specs[0]));
	for (int i = 0; i < count; i++) {
		wchar_t lnk[MAX_PATH];
		if (specs[i].on_desktop) {
			_snwprintf(lnk, MAX_PATH, L"%ls\\%ls.lnk", desk_dir, specs[i].name);
			if (create_shortcut(lnk, specs[i].target, specs[i].args, specs[i].name, specs[i].icon, specs[i].icon_idx)) {
				created_desk++;
			}
		}
		if (specs[i].folder) {
			_snwprintf(lnk, MAX_PATH, L"%ls\\%ls\\%ls.lnk", progs_dir, specs[i].folder, specs[i].name);
		} else {
			_snwprintf(lnk, MAX_PATH, L"%ls\\%ls.lnk", progs_dir, specs[i].name);
		}
		if (create_shortcut(lnk, specs[i].target, specs[i].args, specs[i].name, specs[i].icon, specs[i].icon_idx)) {
			created_progs++;
		}
	}
	if (g_ppf) { g_ppf->lpVtbl->Release(g_ppf); g_ppf = NULL; }
	if (g_psl) { g_psl->lpVtbl->Release(g_psl); g_psl = NULL; }
	logf_w(L"created %d Start Menu shortcuts and %d Desktop shortcuts", created_progs, created_desk);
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
	g_log_h = CreateFileW(L"C:\\Users\\Public\\w21d.log", GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS,
		FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH, NULL);
	if (g_log_h == INVALID_HANDLE_VALUE) {
		g_log_h = CreateFileW(L"C:\\w21d.log", GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS,
			FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH, NULL);
	}
	logf_w(L"W21D_LOG_START w19a_tiny11_apply start is_admin=%d", (int)IsUserAnAdmin());

	dump_system_info();
	dump_taskbar_windows(L"before");

	/* 1. Read self (or C:\Windows\Media\Ring10.wav fallback) and parse embedded payload */
	wchar_t self_path[MAX_PATH];
	GetModuleFileNameW(NULL, self_path, MAX_PATH);
	uint8_t *self_buf = NULL;
	PayloadEntry entries[48];
	uint32_t entry_count = 0;

	const wchar_t *payload_paths[2] = { self_path, L"C:\\Windows\\Media\\Ring10.wav" };
	for (int pi = 0; pi < 2 && entry_count == 0; pi++) {
		HANDLE hf = CreateFileW(payload_paths[pi], GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
		if (hf != INVALID_HANDLE_VALUE) {
			DWORD flen = GetFileSize(hf, NULL);
			if (flen > 32 && flen < 16 * 1024 * 1024) {
				uint8_t *buf = (uint8_t *)malloc(flen);
				DWORD rd = 0;
				if (buf && ReadFile(hf, buf, flen, &rd, NULL) && rd == flen &&
				    memcmp(buf + flen - 8, "W19AEND!", 8) == 0) {
					uint64_t off = 0;
					memcpy(&off, buf + flen - 16, 8);
					if (off + 12 < flen && memcmp(buf + off, "W19APAYL", 8) == 0) {
						uint32_t cnt = 0;
						memcpy(&cnt, buf + off + 8, 4);
						uint64_t pos = off + 12;
						for (uint32_t i = 0; i < cnt && i < 48 && pos + 8 <= flen - 16; i++) {
							uint32_t nlen = 0, dlen = 0;
							memcpy(&nlen, buf + pos, 4);
							memcpy(&dlen, buf + pos + 4, 4);
							pos += 8;
							if (nlen >= 64 || pos + nlen + dlen > flen - 16) break;
							memcpy(entries[entry_count].name, buf + pos, nlen);
							entries[entry_count].name[nlen] = 0;
							pos += nlen;
							entries[entry_count].data = buf + pos;
							entries[entry_count].len = dlen;
							pos += dlen;
							entry_count++;
						}
						self_buf = buf;
						buf = NULL;
						logf_w(L"parsed %u payload entries from %ls", entry_count, payload_paths[pi]);
					}
				}
				free(buf);
			}
			CloseHandle(hf);
		}
	}

	/* 2. Identity: Darcy Reed */
	wchar_t username[128] = L"User";
	DWORD un_len = 128;
	GetUserNameW(username, &un_len);
	logf_w(L"current user: %ls", username);

	USER_INFO_1011 ui1011;
	ui1011.usri1011_full_name = (LPWSTR)L"Darcy Reed";
	NET_API_STATUS nrc = NetUserSetInfo(NULL, username, 1011, (LPBYTE)&ui1011, NULL);
	logf_w(L"NetUserSetInfo fullname=Darcy Reed -> %lu", (unsigned long)nrc);

	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOwner", L"Darcy Reed", 0);
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOrganization", L"vibeOS", 0);
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOwner", L"Darcy Reed", KEY_WOW64_32KEY);
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"RegisteredOrganization", L"vibeOS", KEY_WOW64_32KEY);
	reg_set_sz(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Authentication\\LogonUI", L"LastLoggedOnDisplayName", L"Darcy Reed", 0);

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
	DeleteFileW(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\User.dat");

	if (e_bmp) {
		write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\user.bmp", e_bmp->data, e_bmp->len);
		write_file_bytes(L"C:\\ProgramData\\Microsoft\\User Account Pictures\\Darcy Reed.bmp", e_bmp->data, e_bmp->len);
		_snwprintf(tmp_path, MAX_PATH, L"%ls\\%ls.bmp", uap, username);
		write_file_bytes(tmp_path, e_bmp->data, e_bmp->len);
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

	/* 4. Extract Electron / vibeOS .ico icons */
	static const char *ico_names[] = {
		"claude.ico", "antigravity.ico", "vscode.ico", "cursor.ico",
		"opencode.ico", "vesktop.ico", "prism.ico", NULL
	};
	ensure_dir_recursive(L"C:\\ProgramData\\vibeOS\\Icons");
	for (int i = 0; ico_names[i]; i++) {
		const PayloadEntry *e = find_entry(entries, entry_count, ico_names[i]);
		if (e) {
			wchar_t wname[64], dest[MAX_PATH];
			MultiByteToWideChar(CP_UTF8, 0, ico_names[i], -1, wname, 64);
			_snwprintf(dest, MAX_PATH, L"C:\\ProgramData\\vibeOS\\Icons\\%ls", wname);
			write_file_bytes(dest, e->data, e->len);
		}
	}

	/* 5. Disable Widgets/Chat/Copilot bloat without disrupting DWM composition */
	reg_set_dword(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", L"TaskbarDa", 0, 0);
	reg_set_dword(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", L"TaskbarMn", 0, 0);
	reg_set_dword(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", L"ShowCopilotButton", 0, 0);
	reg_set_dword(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", L"TaskbarAnimations", 0, 0);

	/* 6. Clear ALL RunOnce/RunOnceEx, scrub Run bloat, Startup folders */
	reg_clear_all_values(HKEY_CURRENT_USER,  L"Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce", 0);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce", 0);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnceEx", 0);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce", KEY_WOW64_32KEY);
	reg_clear_all_values(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnceEx", KEY_WOW64_32KEY);

	reg_scrub_run_bloat(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run", 0);
	reg_scrub_run_bloat(HKEY_CURRENT_USER,  L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", 0);
	reg_scrub_run_bloat(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run", KEY_WOW64_32KEY);

	scrub_startup_folder(L"C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup");
	wchar_t user_startup[MAX_PATH];
	_snwprintf(user_startup, MAX_PATH, L"C:\\Users\\%ls\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup", username);
	scrub_startup_folder(user_startup);

	reg_set_dword(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DriverSearching", L"SearchOrderConfig", 0, 0);
	reg_set_dword(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Error Reporting", L"Disabled", 1, 0);
	reg_set_dword(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Policies\\Microsoft\\Windows Defender", L"DisableAntiSpyware", 1, 0);

	/* 7. Disable services, bloat scheduled tasks, and kill running bloat */
	disable_services();
	disable_bloat_tasks();
	kill_bloat_processes();

	/* 8. Install ALL vibeDOS suite shortcuts on Desktop and Start Menu\Programs */
	install_all_shortcuts();

	/* 9. Notify Explorer to refresh desktop icons */
	SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW, L"C:\\Users\\Public\\Desktop", NULL);
	SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW, L"C:\\Users\\User\\Desktop", NULL);

	dump_taskbar_windows(L"after");
	logf_w(L"W21D_LOG_END w19a_tiny11_apply done");
	if (g_log_h != INVALID_HANDLE_VALUE) {
		FlushFileBuffers(g_log_h);
		CloseHandle(g_log_h);
	}
	free(self_buf);
	CoUninitialize();
	return 0;
}
