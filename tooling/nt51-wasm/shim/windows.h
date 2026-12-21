#ifndef VIBEOS_NT51_WASM_WINDOWS_H
#define VIBEOS_NT51_WASM_WINDOWS_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

typedef int BOOL;
typedef unsigned char BYTE;
typedef unsigned short WORD;
typedef unsigned long DWORD;
typedef long LONG;
typedef unsigned long ULONG;
typedef long long LONGLONG;
typedef unsigned long long ULONGLONG;
typedef unsigned long long DWORDLONG;
typedef uint16_t WCHAR;
typedef char CHAR;
typedef WCHAR TCHAR;
typedef const WCHAR *LPCWSTR, *LPCTSTR;
typedef WCHAR *LPWSTR, *LPTSTR;
typedef const CHAR *LPCSTR;
typedef CHAR *LPSTR;
typedef void *LPVOID;
typedef void *HANDLE;
typedef void *HLOCAL;
typedef unsigned int UINT;
typedef uintptr_t UINT_PTR;
typedef intptr_t INT_PTR;

#ifndef TRUE
#define TRUE 1
#endif
#ifndef FALSE
#define FALSE 0
#endif
#ifndef NULL
#define NULL ((void *)0)
#endif

#ifndef __int64
#define __int64 long long
#endif

#ifndef __cdecl
#define __cdecl
#endif
#ifndef __stdcall
#define __stdcall
#endif
#ifndef IN
#define IN
#endif
#ifndef OUT
#define OUT
#endif
#ifndef OPTIONAL
#define OPTIONAL
#endif
#ifndef UNREFERENCED_PARAMETER
#define UNREFERENCED_PARAMETER(P) (void)(P)
#endif

#ifndef WINAPI
#define WINAPI
#endif
#ifndef APIENTRY
#define APIENTRY
#endif

#define TEXT(x) L##x
#define _T(x) L##x
#define __TEXT(x) L##x

#define LMEM_FIXED 0x0000
#define LMEM_ZEROINIT 0x0040
#define LPTR (LMEM_FIXED | LMEM_ZEROINIT)

void *LocalAlloc(UINT flags, size_t bytes);
void *LocalFree(void *ptr);
void *LocalReAlloc(void *ptr, size_t bytes, UINT flags);
void ZeroMemory(void *ptr, size_t bytes);
void CopyMemory(void *dst, const void *src, size_t bytes);
void MoveMemory(void *dst, const void *src, size_t bytes);
int lstrlenW(const WCHAR *s);
WCHAR *lstrcpyW(WCHAR *dst, const WCHAR *src);
WCHAR *lstrcatW(WCHAR *dst, const WCHAR *src);
int lstrcmpW(const WCHAR *a, const WCHAR *b);
DWORD GetLastError(void);
void SetLastError(DWORD err);
void throw(DWORD err);
int toupper(int c);

#ifndef min
#define min(a, b) ((a) < (b) ? (a) : (b))
#endif
#ifndef max
#define max(a, b) ((a) > (b) ? (a) : (b))
#endif

#endif
