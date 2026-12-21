#ifndef VIBEOS_NT51_WASM_SDK_PREINC_H
#define VIBEOS_NT51_WASM_SDK_PREINC_H

#ifndef _INTEGRAL_MAX_BITS
#define _INTEGRAL_MAX_BITS 64
#endif

#ifndef _SIZE_T_DEFINED
typedef __SIZE_TYPE__ size_t;
#define _SIZE_T_DEFINED
#endif

#ifndef _WCHAR_T_DEFINED
typedef unsigned short wchar_t;
#define _WCHAR_T_DEFINED
#endif

#define __stdcall
#define __cdecl
#define __fastcall
#define _stdcall
#define _cdecl
#define _fastcall
#define __declspec(x)
#define _declspec(x)
#define __forceinline static inline
#define _inline static inline
#define __inline inline

#ifndef __cplusplus
#ifndef __try
#define __try if (1)
#endif
#ifndef __except
#define __except(x) else if (0)
#endif
#ifndef __finally
#define __finally if (1)
#endif
#ifndef __leave
#define __leave break
#endif
#endif

#ifndef WINAPI
#define WINAPI
#endif
#ifndef CALLBACK
#define CALLBACK
#endif
#ifndef APIENTRY
#define APIENTRY
#endif
#ifndef NTAPI
#define NTAPI
#endif

#endif
