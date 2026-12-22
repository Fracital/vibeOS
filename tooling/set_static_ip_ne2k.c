/* Tiny -nostdlib Win32 helper (~3.5 KB) to set static IP 10.0.2.15/24 gw 10.0.2.2
 * dns 10.0.2.3 on the first Tcpip interface and bounce PCI\VEN_10EC&DEV_8029 via
 * cfgmgr32 so tcpip.sys binds 10.0.2.15 without running `net stop tcpip`.
 *
 * Build:
 *   i686-w64-mingw32-gcc -O2 -nostdlib -fno-builtin -fno-ident -fno-asynchronous-unwind-tables \
 *     -Wl,-e,_start -Wl,--subsystem,console -Wl,--file-alignment,512 \
 *     tooling/set_static_ip_ne2k.c -o SETIP.EXE -ladvapi32 -luser32 -lkernel32 -s
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

typedef DWORD (WINAPI *PFN_CM_Get_Device_ID_ListA)(LPCSTR pszFilter, LPSTR Buffer, ULONG BufferLen, ULONG ulFlags);
typedef DWORD (WINAPI *PFN_CM_Locate_DevNodeA)(DWORD *pdnDevInst, LPCSTR pDeviceID, ULONG ulFlags);
typedef DWORD (WINAPI *PFN_CM_Disable_DevNode)(DWORD dnDevInst, ULONG ulFlags);
typedef DWORD (WINAPI *PFN_CM_Enable_DevNode)(DWORD dnDevInst, ULONG ulFlags);
typedef DWORD (WINAPI *PFN_DhcpNotifyConfigChange)(
	LPCWSTR lpwszServerName,
	LPCWSTR lpwszAdapterName,
	BOOL bNewIpAddress,
	DWORD dwIpIndex,
	DWORD dwIpAddress,
	DWORD dwSubnetMask,
	int nDhcpAction
);

static void print_s(HANDLE out, const char *s) {
	DWORD n = 0, wr = 0;
	while (s[n]) n++;
	WriteFile(out, s, n, &wr, NULL);
}

static int str_eq_prefix(const char *s, const char *pfx) {
	while (*pfx) {
		char a = *s++;
		char b = *pfx++;
		if (a >= 'a' && a <= 'z') a -= 32;
		if (b >= 'a' && b <= 'z') b -= 32;
		if (a != b) return 0;
	}
	return 1;
}

static void ascii_to_wide(const char *src, WCHAR *dst, int cap) {
	int i = 0;
	while (src[i] && i + 1 < cap) {
		dst[i] = (WCHAR)(unsigned char)src[i];
		i++;
	}
	dst[i] = 0;
}

static int write_interface_ip(HANDLE out, const char *subkey_name) {
	char full[256];
	wsprintfA(full, "SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces\\%s", subkey_name);
	HKEY hk = NULL;
	LONG rc = RegOpenKeyExA(HKEY_LOCAL_MACHINE, full, 0, KEY_SET_VALUE, &hk);
	if (rc != ERROR_SUCCESS) {
		char msg[256];
		wsprintfA(msg, "RegOpen(%s) rc=%ld\r\n", subkey_name, (long)rc);
		print_s(out, msg);
		return 0;
	}
	DWORD zero = 0;
	const char ip[] = "10.0.2.15\0";
	const char mask[] = "255.255.255.0\0";
	const char gw[] = "10.0.2.2\0";
	const char dns[] = "10.0.2.3";
	LONG r1 = RegSetValueExA(hk, "EnableDHCP", 0, REG_DWORD, (const BYTE *)&zero, sizeof(zero));
	LONG r2 = RegSetValueExA(hk, "IPAddress", 0, REG_MULTI_SZ, (const BYTE *)ip, sizeof(ip));
	LONG r3 = RegSetValueExA(hk, "SubnetMask", 0, REG_MULTI_SZ, (const BYTE *)mask, sizeof(mask));
	LONG r4 = RegSetValueExA(hk, "DefaultGateway", 0, REG_MULTI_SZ, (const BYTE *)gw, sizeof(gw));
	LONG r5 = RegSetValueExA(hk, "NameServer", 0, REG_SZ, (const BYTE *)dns, sizeof(dns));
	RegCloseKey(hk);
	char msg[256];
	wsprintfA(msg, "RegSet(%s): dhcp=%ld ip=%ld mask=%ld gw=%ld dns=%ld\r\n",
		subkey_name, (long)r1, (long)r2, (long)r3, (long)r4, (long)r5);
	print_s(out, msg);
	return (r1 == 0 && r2 == 0 && r3 == 0 && r4 == 0);
}

void start(void) {
	HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
	const char *base_key = "SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces";
	HKEY hIf = NULL;
	char iface_name[128];
	iface_name[0] = 0;
	int ok_any = 0;

	if (RegOpenKeyExA(HKEY_LOCAL_MACHINE, base_key, 0, KEY_READ, &hIf) == ERROR_SUCCESS) {
		DWORD idx = 0;
		for (;;) {
			char name[128];
			DWORD nlen = sizeof(name);
			LONG rc = RegEnumKeyExA(hIf, idx++, name, &nlen, NULL, NULL, NULL, NULL);
			if (rc != ERROR_SUCCESS) break;
			if (write_interface_ip(out, name)) {
				ok_any = 1;
				if (!iface_name[0]) lstrcpynA(iface_name, name, sizeof(iface_name));
			}
		}
		RegCloseKey(hIf);
	} else {
		print_s(out, "RegOpen(Interfaces) failed\r\n");
	}

	if (iface_name[0]) {
		HMODULE hDhcp = LoadLibraryA("dhcpcsvc.dll");
		if (hDhcp) {
			PFN_DhcpNotifyConfigChange pNotify = (PFN_DhcpNotifyConfigChange)GetProcAddress(hDhcp, "DhcpNotifyConfigChange");
			if (pNotify) {
				WCHAR wname[128];
				ascii_to_wide(iface_name, wname, 128);
				DWORD ip_val = (10u) | (0u << 8) | (2u << 16) | (15u << 24);
				DWORD mask_val = (255u) | (255u << 8) | (255u << 16) | (0u << 24);
				DWORD nrc = pNotify(NULL, wname, TRUE, 0, ip_val, mask_val, 2);
				char msg[128];
				wsprintfA(msg, "DhcpNotifyConfigChange(%s): rc=%lu\r\n", iface_name, (unsigned long)nrc);
				print_s(out, msg);
			}
		}
	}

	HMODULE hCfg = LoadLibraryA("cfgmgr32.dll");
	if (hCfg) {
		PFN_CM_Get_Device_ID_ListA pList = (PFN_CM_Get_Device_ID_ListA)GetProcAddress(hCfg, "CM_Get_Device_ID_ListA");
		PFN_CM_Locate_DevNodeA pLoc = (PFN_CM_Locate_DevNodeA)GetProcAddress(hCfg, "CM_Locate_DevNodeA");
		PFN_CM_Disable_DevNode pDis = (PFN_CM_Disable_DevNode)GetProcAddress(hCfg, "CM_Disable_DevNode");
		PFN_CM_Enable_DevNode pEn = (PFN_CM_Enable_DevNode)GetProcAddress(hCfg, "CM_Enable_DevNode");
		if (pList && pLoc && pDis && pEn) {
			static char ids[4096];
			DWORD cr = pList(NULL, ids, sizeof(ids) - 2, 0);
			if (cr == 0) {
				const char *p = ids;
				while (*p) {
					if (str_eq_prefix(p, "PCI\\VEN_10EC&DEV_8029")) {
						DWORD dn = 0;
						DWORD lr = pLoc(&dn, p, 0);
						char msg[256];
						wsprintfA(msg, "Found %s locate=%lu dn=%lu\r\n", p, (unsigned long)lr, (unsigned long)dn);
						print_s(out, msg);
						if (lr == 0) {
							DWORD dr = pDis(dn, 0);
							Sleep(1000);
							DWORD er = pEn(dn, 0);
							Sleep(1500);
							wsprintfA(msg, "Bounce: disable=%lu enable=%lu\r\n", (unsigned long)dr, (unsigned long)er);
							print_s(out, msg);
						}
					}
					while (*p) p++;
					p++;
				}
			} else {
				char msg[96];
				wsprintfA(msg, "CM_Get_Device_ID_ListA cr=%lu\r\n", (unsigned long)cr);
				print_s(out, msg);
			}
		}
	}

	ExitProcess(ok_any ? 0 : 1);
}
