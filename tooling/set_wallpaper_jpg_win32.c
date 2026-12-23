/* Tiny -nostdlib Win32 helper (~4 KB) to decode C:\WINDOWS\Web\Wallpaper\Bliss.jpg
 * via OleLoadPicturePath into a valid 800x600 24-bit uncompressed BMP at
 * C:\WINDOWS\Web\Wallpaper\Bliss.bmp and apply it via SystemParametersInfoA.
 *
 * Build:
 *   i686-w64-mingw32-gcc -O2 -nostdlib -fno-builtin -fno-ident -fno-asynchronous-unwind-tables \
 *     -Wl,-e,_start -Wl,--subsystem,console -Wl,--file-alignment,512 \
 *     tooling/set_wallpaper_jpg_win32.c -o set_bliss_jpg.exe \
 *     -lole32 -loleaut32 -lgdi32 -luser32 -ladvapi32 -lkernel32 -luuid -s
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <olectl.h>
#include <ole2.h>

static void zero_mem(void *p, DWORD n) {
	unsigned char *b = (unsigned char *)p;
	while (n--) *b++ = 0;
}

static void print_s(HANDLE out, const char *s) {
	DWORD n = 0, wr = 0;
	while (s[n]) n++;
	WriteFile(out, s, n, &wr, NULL);
}

static int write_bmp24(const char *path, int w, int h, const unsigned char *bits) {
	DWORD stride = ((DWORD)w * 3 + 3) & ~3u;
	DWORD img_sz = stride * (DWORD)h;
	BITMAPFILEHEADER bfh;
	BITMAPINFOHEADER bih;
	HANDLE hf;
	DWORD wr = 0;

	zero_mem(&bfh, sizeof(bfh));
	zero_mem(&bih, sizeof(bih));
	bfh.bfType = 0x4D42;
	bfh.bfOffBits = sizeof(bfh) + sizeof(bih);
	bfh.bfSize = bfh.bfOffBits + img_sz;

	bih.biSize = sizeof(bih);
	bih.biWidth = w;
	bih.biHeight = h;
	bih.biPlanes = 1;
	bih.biBitCount = 24;
	bih.biCompression = BI_RGB;
	bih.biSizeImage = img_sz;

	hf = CreateFileA(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
	if (hf == INVALID_HANDLE_VALUE) return 0;
	WriteFile(hf, &bfh, sizeof(bfh), &wr, NULL);
	WriteFile(hf, &bih, sizeof(bih), &wr, NULL);
	WriteFile(hf, bits, img_sz, &wr, NULL);
	CloseHandle(hf);
	return 1;
}

void start(void) {
	HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
	char buf[160];
	const char *src_a = "C:\\WINDOWS\\Web\\Wallpaper\\Bliss.jpg";
	const char *dst_a = "C:\\WINDOWS\\Web\\Wallpaper\\Bliss.bmp";
	WCHAR src_w[MAX_PATH];
	IPicture *pic = NULL;
	HRESULT hr;
	OLE_XSIZE_HIMETRIC hmW = 0;
	OLE_YSIZE_HIMETRIC hmH = 0;
	const int W = 800, H = 600;
	BITMAPINFO bmi;
	void *bits = NULL;
	HDC hdcScreen, hdcMem;
	HBITMAP hbm, hOld;
	HKEY hk = NULL;

	MultiByteToWideChar(CP_ACP, 0, src_a, -1, src_w, MAX_PATH);
	CoInitialize(NULL);
	hr = OleLoadPicturePath(src_w, NULL, 0, 0, &IID_IPicture, (void **)&pic);
	if (FAILED(hr) || !pic) {
		wsprintfA(buf, "OleLoadPicturePath failed hr=0x%08lx\r\n", (unsigned long)hr);
		print_s(out, buf);
		CoUninitialize();
		ExitProcess(1);
	}
	pic->lpVtbl->get_Width(pic, &hmW);
	pic->lpVtbl->get_Height(pic, &hmH);

	zero_mem(&bmi, sizeof(bmi));
	bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
	bmi.bmiHeader.biWidth = W;
	bmi.bmiHeader.biHeight = H;
	bmi.bmiHeader.biPlanes = 1;
	bmi.bmiHeader.biBitCount = 24;
	bmi.bmiHeader.biCompression = BI_RGB;

	hdcScreen = GetDC(NULL);
	hdcMem = CreateCompatibleDC(hdcScreen);
	hbm = CreateDIBSection(hdcMem, &bmi, DIB_RGB_COLORS, &bits, NULL, 0);
	hOld = (HBITMAP)SelectObject(hdcMem, hbm);

	hr = pic->lpVtbl->Render(pic, hdcMem, 0, 0, W, H, 0, hmH, hmW, -hmH, NULL);
	GdiFlush();
	wsprintfA(buf, "Render hr=0x%08lx hm=%ldx%ld\r\n", (unsigned long)hr, (long)hmW, (long)hmH);
	print_s(out, buf);

	if (bits && write_bmp24(dst_a, W, H, (const unsigned char *)bits)) {
		print_s(out, "Wrote valid 24-bit Bliss.bmp\r\n");
	} else {
		wsprintfA(buf, "write_bmp24 failed err=%lu\r\n", (unsigned long)GetLastError());
		print_s(out, buf);
	}

	SelectObject(hdcMem, hOld);
	DeleteObject(hbm);
	DeleteDC(hdcMem);
	ReleaseDC(NULL, hdcScreen);
	pic->lpVtbl->Release(pic);
	CoUninitialize();

	if (RegCreateKeyExA(HKEY_CURRENT_USER, "Control Panel\\Desktop", 0, NULL, 0, KEY_SET_VALUE, NULL, &hk, NULL) == ERROR_SUCCESS) {
		DWORD len = (DWORD)lstrlenA(dst_a) + 1;
		RegSetValueExA(hk, "Wallpaper", 0, REG_SZ, (const BYTE *)dst_a, len);
		RegSetValueExA(hk, "ConvertedWallpaper", 0, REG_SZ, (const BYTE *)dst_a, len);
		RegSetValueExA(hk, "OriginalWallpaper", 0, REG_SZ, (const BYTE *)dst_a, len);
		RegSetValueExA(hk, "WallpaperStyle", 0, REG_SZ, (const BYTE *)"2", 2);
		RegSetValueExA(hk, "TileWallpaper", 0, REG_SZ, (const BYTE *)"0", 2);
		RegCloseKey(hk);
	}
	BOOL ok = SystemParametersInfoA(SPI_SETDESKWALLPAPER, 0, (PVOID)dst_a,
		SPIF_UPDATEINIFILE | SPIF_SENDWININICHANGE);
	wsprintfA(buf, "SPI ok=%d err=%lu\r\n", ok ? 1 : 0, (unsigned long)GetLastError());
	print_s(out, buf);
	ExitProcess(ok ? 0 : 2);
}
