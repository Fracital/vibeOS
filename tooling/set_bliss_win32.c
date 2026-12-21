/* Tiny Win32 helper to set the classic green-hills Windows XP Bliss.bmp wallpaper
 * and update the Themes\LastTheme registry keys so it persists across redraws.
 *
 * Build: i686-w64-mingw32-gcc -O2 -Wall -Wextra -Werror -mwindows tooling/set_bliss_win32.c -o set_bliss.exe -ladvapi32 -luser32
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static void set_reg_str(HKEY root, const char *subkey, const char *value_name, DWORD type, const char *data) {
	HKEY hk = NULL;
	if (RegCreateKeyExA(root, subkey, 0, NULL, 0, KEY_SET_VALUE, NULL, &hk, NULL) == ERROR_SUCCESS) {
		RegSetValueExA(hk, value_name, 0, type, (const BYTE *)data, (DWORD)(lstrlenA(data) + 1));
		RegCloseKey(hk);
	}
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR cmdLine, int showCmd) {
	const char *wallpaper = "C:\\WINDOWS\\Web\\Wallpaper\\Bliss.bmp";
	(void)hInst;
	(void)hPrev;
	(void)cmdLine;
	(void)showCmd;

	set_reg_str(HKEY_CURRENT_USER, "Control Panel\\Desktop", "Wallpaper", REG_SZ, wallpaper);
	set_reg_str(HKEY_CURRENT_USER, "Control Panel\\Desktop", "ConvertedWallpaper", REG_SZ, wallpaper);
	set_reg_str(HKEY_CURRENT_USER, "Control Panel\\Desktop", "OriginalWallpaper", REG_SZ, wallpaper);
	set_reg_str(HKEY_CURRENT_USER, "Control Panel\\Desktop", "WallpaperStyle", REG_SZ, "2");
	set_reg_str(HKEY_CURRENT_USER, "Control Panel\\Desktop", "TileWallpaper", REG_SZ, "0");
	set_reg_str(
		HKEY_CURRENT_USER,
		"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\LastTheme",
		"Wallpaper",
		REG_EXPAND_SZ,
		wallpaper
	);

	/* Apply immediately via SystemParametersInfoA and broadcast WM_SETTINGCHANGE. */
	if (!SystemParametersInfoA(
		SPI_SETDESKWALLPAPER,
		0,
		(PVOID)wallpaper,
		SPIF_UPDATEINIFILE | SPIF_SENDWININICHANGE
	)) {
		return 1;
	}
	return 0;
}
