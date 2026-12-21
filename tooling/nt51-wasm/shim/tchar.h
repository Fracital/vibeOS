#ifndef VIBEOS_NT51_WASM_TCHAR_H
#define VIBEOS_NT51_WASM_TCHAR_H

#include <windows.h>
#include <string.h>
#include <stdlib.h>

#define _tcslen wcslen
#define _tcscpy wcscpy
#define _tcsncpy wcsncpy
#define _tcscat wcscat
#define _tcscmp wcscmp
#define _tcschr wcschr
#define _tcsrchr wcsrchr
#define _tcsrev _wcsrev
#define _ltot _ltow
#define _ttol(s) wcstol((s), NULL, 10)
#define _stprintf swprintf

uint16_t *_wcsrev(uint16_t *s);

#endif
