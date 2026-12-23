/* Tiny -nostdlib Win32 helper (~2 KB) to apply classic green-hills XP Bliss.bmp
 * and update Themes\LastTheme\Wallpaper so it persists across redraws.
 *
 * Build:
 *   i686-w64-mingw32-gcc -O2 -nostdlib -fno-ident -fno-asynchronous-unwind-tables \
 *     -Wl,-e,_start -Wl,--subsystem,windows -Wl,--file-alignment,512 \
 *     tooling/set_bliss_win32.c -o SETBLISS.EXE -luser32 -ladvapi32 -lkernel32 -s
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static DWORD cstr_len(const char *s) {
	DWORD n = 0;
	while (s[n]) n++;
	return n;
}

void start(void) {
	const char *wallpaper = "C:\\WINDOWS\\Web\\Wallpaper\\Bliss.bmp";
	const char *desktop_key = "Control Panel\\Desktop";
	const char *theme_key = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\LastTheme";
	const char *stretch = "2";
	const char *no_tile = "0";
	DWORD wp_len = cstr_len(wallpaper) + 1;
	HKEY hk = NULL;

	if (RegCreateKeyExA(HKEY_CURRENT_USER, desktop_key, 0, NULL, 0, KEY_SET_VALUE, NULL, &hk, NULL) == ERROR_SUCCESS) {
		RegSetValueExA(hk, "Wallpaper", 0, REG_SZ, (const BYTE *)wallpaper, wp_len);
		RegSetValueExA(hk, "ConvertedWallpaper", 0, REG_SZ, (const BYTE *)wallpaper, wp_len);
		RegSetValueExA(hk, "OriginalWallpaper", 0, REG_SZ, (const BYTE *)wallpaper, wp_len);
		RegSetValueExA(hk, "WallpaperStyle", 0, REG_SZ, (const BYTE *)stretch, 2);
		RegSetValueExA(hk, "TileWallpaper", 0, REG_SZ, (const BYTE *)no_tile, 2);
		RegCloseKey(hk);
	}
	if (RegCreateKeyExA(HKEY_CURRENT_USER, theme_key, 0, NULL, 0, KEY_SET_VALUE, NULL, &hk, NULL) == ERROR_SUCCESS) {
		RegSetValueExA(hk, "Wallpaper", 0, REG_EXPAND_SZ, (const BYTE *)wallpaper, wp_len);
		RegCloseKey(hk);
	}

	SystemParametersInfoA(
		SPI_SETDESKWALLPAPER,
		0,
		(PVOID)wallpaper,
		SPIF_UPDATEINIFILE | SPIF_SENDWININICHANGE
	);
	ExitProcess(0);
}
