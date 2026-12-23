/* Tiny -nostdlib Win32 helper (~3.5 KB) to:
 *   1. Inspect C:\WINDOWS\Web\Wallpaper\Bliss.bmp header.
 *   2. Run non-blocking CM_Reenumerate_DevNode(root, CM_REENUMERATE_SYNCHRONOUS=0? no -> ASYNC=4)
 *      on PCI bus devnode first, then root.
 *   3. Check whether SetupDiGetClassDevsA finds VEN_8086&DEV_2415 and bind vibeac97.inf.
 *
 * Build:
 *   i686-w64-mingw32-gcc -O2 -nostdlib -fno-builtin -fno-ident -fno-asynchronous-unwind-tables \
 *     -Wl,-e,_start -Wl,--subsystem,console -Wl,--file-alignment,512 \
 *     tooling/pnp_install_ac97.c -o pnp_install_ac97.exe -luser32 -lkernel32 -s
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#ifndef INSTALLFLAG_FORCE
#define INSTALLFLAG_FORCE 0x00000001
#endif
#define CM_REENUMERATE_NORMAL        0x00000000
#define CM_REENUMERATE_ASYNCHRONOUS  0x00000004
#define CM_REENUMERATE_RETRY_INSTALLATION 0x00000002

typedef DWORD (WINAPI *PFN_CM_Locate_DevNodeA)(DWORD *pdnDevInst, LPCSTR pDeviceID, ULONG ulFlags);
typedef DWORD (WINAPI *PFN_CM_Reenumerate_DevNode)(DWORD dnDevInst, ULONG ulFlags);
typedef BOOL  (WINAPI *PFN_UpdateDriver)(HWND, LPCSTR, LPCSTR, DWORD, PBOOL);

static void print_s(HANDLE out, const char *s) {
	DWORD n = 0, wr = 0;
	while (s[n]) n++;
	WriteFile(out, s, n, &wr, NULL);
}

void start(void) {
	HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
	char buf[192];
	const char *inf = "C:\\VIBEOS\\vibeac97.inf";
	const char *hwid = "PCI\\VEN_8086&DEV_2415";

	HMODULE hCfg = LoadLibraryA("cfgmgr32.dll");
	if (hCfg) {
		PFN_CM_Locate_DevNodeA pLoc = (PFN_CM_Locate_DevNodeA)GetProcAddress(hCfg, "CM_Locate_DevNodeA");
		PFN_CM_Reenumerate_DevNode pRe = (PFN_CM_Reenumerate_DevNode)GetProcAddress(hCfg, "CM_Reenumerate_DevNode");
		DWORD root = 0;
		if (pLoc && pRe) {
			DWORD cr = pLoc(&root, NULL, 0);
			wsprintfA(buf, "Locate(root): cr=%lu dn=%lu\r\n", (unsigned long)cr, (unsigned long)root);
			print_s(out, buf);
			if (cr == 0) {
				cr = pRe(root, CM_REENUMERATE_ASYNCHRONOUS);
				wsprintfA(buf, "Reenum(root,ASYNC): cr=%lu\r\n", (unsigned long)cr);
				print_s(out, buf);
			}
		}
	}
	Sleep(2500);

	HMODULE hNew = LoadLibraryA("newdev.dll");
	if (!hNew) {
		wsprintfA(buf, "newdev.dll fail err=%lu\r\n", (unsigned long)GetLastError());
		print_s(out, buf);
		ExitProcess(2);
	}
	PFN_UpdateDriver pUpd = (PFN_UpdateDriver)GetProcAddress(hNew, "UpdateDriverForPlugAndPlayDevicesA");
	if (!pUpd) {
		print_s(out, "UpdateDriver missing\r\n");
		ExitProcess(3);
	}
	BOOL reboot = FALSE;
	BOOL ok = pUpd(NULL, hwid, inf, INSTALLFLAG_FORCE, &reboot);
	wsprintfA(buf, "UpdateDriver: ok=%d err=%lu reboot=%d\r\n",
		ok ? 1 : 0, (unsigned long)GetLastError(), reboot ? 1 : 0);
	print_s(out, buf);
	ExitProcess(ok ? 0 : 1);
}
