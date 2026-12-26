#ifndef _VIBE_WINCE_CORECRT_H_
#define _VIBE_WINCE_CORECRT_H_

#include <stddef.h>
#include <stdint.h>
#include <stdarg.h>
#include <limits.h>

#ifndef __cdecl
#define __cdecl
#endif
#ifndef __stdcall
#define __stdcall
#endif
#ifndef __fastcall
#define __fastcall
#endif
#ifndef __forceinline
#define __forceinline inline
#endif
#ifndef _CRTIMP
#define _CRTIMP
#endif
#ifndef _CRTAPI1
#define _CRTAPI1
#endif
#ifndef _CRTAPI2
#define _CRTAPI2
#endif
#ifndef _CRTAPI3
#define _CRTAPI3
#endif
#ifndef _CRTIMP1
#define _CRTIMP1
#endif
#ifndef _CRTIMP2
#define _CRTIMP2
#endif
#ifndef _CRTIMP_PURE
#define _CRTIMP_PURE
#endif
#ifndef _CRTIMP_NOIA64
#define _CRTIMP_NOIA64
#endif
#ifndef _CRT_NONSTDC_DEPRECATE
#define _CRT_NONSTDC_DEPRECATE(x)
#endif
#ifndef _CRT_INSECURE_DEPRECATE
#define _CRT_INSECURE_DEPRECATE(x)
#endif
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef _CRT_SECURE_CPP_OVERLOAD_STANDARD_NAMES
#define _CRT_SECURE_CPP_OVERLOAD_STANDARD_NAMES 0
#endif

#ifndef _WCHAR_T_DEFINED
#define _WCHAR_T_DEFINED
#ifndef __cplusplus
typedef __WCHAR_TYPE__ wchar_t;
#endif
#endif

#ifndef _WINT_T_DEFINED
#define _WINT_T_DEFINED
typedef unsigned int wint_t;
typedef unsigned short wctype_t;
#endif

#ifndef _SIZE_T_DEFINED
#define _SIZE_T_DEFINED
#endif

#ifndef _PTRDIFF_T_DEFINED
#define _PTRDIFF_T_DEFINED
#endif

#ifndef _INTPTR_T_DEFINED
#define _INTPTR_T_DEFINED
#endif

#ifndef _ERRNO_T_DEFINED
#define _ERRNO_T_DEFINED
typedef int errno_t;
#endif

#ifndef _RSIZE_T_DEFINED
#define _RSIZE_T_DEFINED
typedef size_t rsize_t;
#endif

#ifndef __int8
#define __int8 signed char
#endif
#ifndef __int16
#define __int16 short
#endif
#ifndef __int32
#define __int32 int
#endif
#ifndef __int64
#define __int64 long long
#endif

#ifndef _UINTPTR_T_DEFINED
#define _UINTPTR_T_DEFINED
#endif

#ifndef _CONST_RETURN
#define _CONST_RETURN
#endif
#ifndef _WConst_return
#define _WConst_return
#endif

#ifndef _In_
#define _In_
#endif
#ifndef _In_z_
#define _In_z_
#endif
#ifndef _In_opt_
#define _In_opt_
#endif
#ifndef _In_opt_z_
#define _In_opt_z_
#endif
#ifndef _In_count_
#define _In_count_(x)
#endif
#ifndef _In_bytecount_
#define _In_bytecount_(x)
#endif
#ifndef _In_reads_
#define _In_reads_(x)
#endif
#ifndef _In_reads_z_
#define _In_reads_z_(x)
#endif
#ifndef _In_reads_bytes_
#define _In_reads_bytes_(x)
#endif
#ifndef _Out_
#define _Out_
#endif
#ifndef _Out_opt_
#define _Out_opt_
#endif
#ifndef _Out_z_cap_
#define _Out_z_cap_(x)
#endif
#ifndef _Out_cap_
#define _Out_cap_(x)
#endif
#ifndef _Out_writes_
#define _Out_writes_(x)
#endif
#ifndef _Out_writes_z_
#define _Out_writes_z_(x)
#endif
#ifndef _Out_writes_bytes_
#define _Out_writes_bytes_(x)
#endif
#ifndef _Out_writes_opt_
#define _Out_writes_opt_(x)
#endif
#ifndef _Inout_
#define _Inout_
#endif
#ifndef _Inout_z_
#define _Inout_z_
#endif
#ifndef _Inout_opt_
#define _Inout_opt_
#endif
#ifndef _Inout_opt_z_
#define _Inout_opt_z_
#endif
#ifndef _Inout_updates_
#define _Inout_updates_(x)
#endif
#ifndef _Inout_updates_z_
#define _Inout_updates_z_(x)
#endif
#ifndef _Inout_cap_
#define _Inout_cap_(x)
#endif
#ifndef _Ret_z_
#define _Ret_z_
#endif
#ifndef _Ret_opt_z_
#define _Ret_opt_z_
#endif
#ifndef _Ret_maybenull_
#define _Ret_maybenull_
#endif
#ifndef _Ret_maybenull_z_
#define _Ret_maybenull_z_
#endif
#ifndef _Ret_notnull_
#define _Ret_notnull_
#endif
#ifndef _Check_return_
#define _Check_return_
#endif
#ifndef _Check_return_opt_
#define _Check_return_opt_
#endif
#ifndef _Post_writable_byte_size_
#define _Post_writable_byte_size_(x)
#endif
#ifndef _Pre_notnull_
#define _Pre_notnull_
#endif
#ifndef _Pre_z_
#define _Pre_z_
#endif
#ifndef _Pre_maybenull_
#define _Pre_maybenull_
#endif
#ifndef _Post_z_
#define _Post_z_
#endif
#ifndef _Success_
#define _Success_(x)
#endif
#ifndef _Must_inspect_result_
#define _Must_inspect_result_
#endif
#ifndef _SAL_VERSION
#define _SAL_VERSION 0
#endif

#ifndef _CRT_UNALIGNED
#define _CRT_UNALIGNED
#endif
#ifndef __unaligned
#define __unaligned
#endif
#ifndef UNALIGNED
#define UNALIGNED
#endif

#ifndef _CRT_ALIGNOF
#define _CRT_ALIGNOF(x) __alignof__(x)
#endif

#ifndef _TRUNCATE
#define _TRUNCATE ((size_t)-1)
#endif

#ifndef _VALIDATE_RETURN
#define _VALIDATE_RETURN(expr, errorcode, retexpr) \
    do { if (!(expr)) { return (retexpr); } } while (0)
#endif
#ifndef _VALIDATE_RETURN_ERRCODE
#define _VALIDATE_RETURN_ERRCODE(expr, errorcode) \
    do { if (!(expr)) { return (errorcode); } } while (0)
#endif
#ifndef _VALIDATE_RETURN_VOID
#define _VALIDATE_RETURN_VOID(expr, errorcode) \
    do { if (!(expr)) { return; } } while (0)
#endif
#ifndef _VALIDATE_RETURN_NOEXC
#define _VALIDATE_RETURN_NOEXC(expr, errorcode, retexpr) \
    do { if (!(expr)) { return (retexpr); } } while (0)
#endif
#ifndef _VALIDATE_CLEAR_OSSERR_RETURN
#define _VALIDATE_CLEAR_OSSERR_RETURN(expr, errorcode, retexpr) \
    do { if (!(expr)) { return (retexpr); } } while (0)
#endif

#ifndef _ERRCHECK
#define _ERRCHECK(e) (e)
#endif
#ifndef _FILL_STRING
#define _FILL_STRING(s, n, o) ((void)0)
#endif
#ifndef _RESET_STRING
#define _RESET_STRING(s, n) do { if ((s) && (n) > 0) (s)[0] = 0; } while (0)
#endif
#ifndef _RETURN_BUFFER_TOO_SMALL
#define _RETURN_BUFFER_TOO_SMALL(s, n) return ERANGE
#endif
#ifndef _RETURN_DEST_NOT_NULL_TERMINATED
#define _RETURN_DEST_NOT_NULL_TERMINATED(s, n) return EINVAL
#endif
#ifndef _RETURN_NO_ERROR
#define _RETURN_NO_ERROR return 0
#endif
#ifndef _RETURN_TRUNCATE
#define _RETURN_TRUNCATE return STRUNCATE
#endif
#ifndef _RETURN_EINVAL
#define _RETURN_EINVAL return EINVAL
#endif
#ifndef _RETURN_ERROR
#define _RETURN_ERROR(s, e) return (e)
#endif
#ifndef _VALIDATE_POINTER_ERROR_RETURN
#define _VALIDATE_POINTER_ERROR_RETURN(p, e, r) \
    do { if (!(p)) { return (r); } } while (0)
#endif
#ifndef _VALIDATE_CONDITION_ERROR_RETURN
#define _VALIDATE_CONDITION_ERROR_RETURN(expr, e, r) \
    do { if (!(expr)) { return (r); } } while (0)
#endif
#ifndef _VALIDATE_STRING
#define _VALIDATE_STRING(s, n) \
    do { if (!(s) || (n) == 0) { return EINVAL; } } while (0)
#endif
#ifndef _VALIDATE_POINTER_RESET_STRING
#define _VALIDATE_POINTER_RESET_STRING(p, s, n) \
    do { if (!(p)) { if ((s) && (n) > 0) (s)[0] = 0; return EINVAL; } } while (0)
#endif
#ifndef _VALIDATE_STRING_ERROR
#define _VALIDATE_STRING_ERROR(s, n, r) \
    do { if (!(s) || (n) == 0) { return (r); } } while (0)
#endif

#ifndef _CRT_INTERNAL_LOCAL_SCANF_OPTIONS
#define _CRT_INTERNAL_LOCAL_SCANF_OPTIONS 0
#endif

#ifndef _NLSCMPERROR
#define _NLSCMPERROR 2147483647
#endif

#ifndef _MT
#define _MT 1
#endif

#ifndef _countof
#define _countof(a) (sizeof(a) / sizeof((a)[0]))
#endif

#ifndef __min
#define __min(a, b) (((a) < (b)) ? (a) : (b))
#endif
#ifndef __max
#define __max(a, b) (((a) > (b)) ? (a) : (b))
#endif

#ifndef _abs64
#define _abs64(x) (((long long)(x) < 0) ? -(long long)(x) : (long long)(x))
#endif

#ifndef _T
#define _T(x) L##x
#endif

#ifndef _ERRNO
#define _ERRNO 1
#endif
#ifndef EINVAL
#define EINVAL 22
#endif
#ifndef ERANGE
#define ERANGE 34
#endif
#ifndef ENOMEM
#define ENOMEM 12
#endif
#ifndef STRUNCATE
#define STRUNCATE 80
#endif

#ifndef WEOF
#define WEOF ((wint_t)0xFFFF)
#endif
#ifndef EOF
#define EOF (-1)
#endif

#ifndef __BEGIN_SECURE_CRT_DEPRECATION_DISABLE
#define __BEGIN_SECURE_CRT_DEPRECATION_DISABLE
#endif
#ifndef __END_SECURE_CRT_DEPRECATION_DISABLE
#define __END_SECURE_CRT_DEPRECATION_DISABLE
#endif

#ifndef _CRT_INLINE
#define _CRT_INLINE inline
#endif

#ifndef _CRT_PACKING
#define _CRT_PACKING 8
#endif

#ifndef _WCHART_DEFINED
#define _WCHART_DEFINED
#endif

#ifndef _SWAB_DEFINED
#define _SWAB_DEFINED
#endif

#ifndef _DIV_T_DEFINED
#define _DIV_T_DEFINED
typedef struct _div_t {
    int quot;
    int rem;
} div_t;
typedef struct _ldiv_t {
    long quot;
    long rem;
} ldiv_t;
typedef struct _lldiv_t {
    long long quot;
    long long rem;
} lldiv_t;
#endif

#ifndef _LCONV_DEFINED
#define _LCONV_DEFINED
#endif

#ifndef _LOCALE_T_DEFINED
#define _LOCALE_T_DEFINED
typedef void* _locale_t;
#endif

#ifndef _Check_return_wat_
#define _Check_return_wat_
#endif

#ifndef _CRT_ABS_DEFINED
#define _CRT_ABS_DEFINED
#endif

#ifndef _DEBUG
#define _ASSERTE(x) ((void)0)
#define _ASSERT(x) ((void)0)
#define _ASSERT_EXPR(x, m) ((void)0)
#define _RPT0(t, m) ((void)0)
#define _CrtGetCheckCount() (0)
#endif

#ifndef __CLR_OR_THIS_CALL
#define __CLR_OR_THIS_CALL
#endif

#ifndef _M_CEE_PURE
#endif

#ifndef _CRT_SECURITYCRITICAL_ATTRIBUTE
#define _CRT_SECURITYCRITICAL_ATTRIBUTE
#endif
#ifndef SECURITYSAFECRITICAL_ATTRIBUTE
#define SECURITYSAFECRITICAL_ATTRIBUTE
#endif
#ifndef __checkReturn
#define __checkReturn
#endif
#ifndef __in
#define __in
#endif
#ifndef __out
#define __out
#endif
#ifndef __inout
#define __inout
#endif
#ifndef __in_opt
#define __in_opt
#endif
#ifndef __in_z
#define __in_z
#endif
#ifndef __in_z_opt
#define __in_z_opt
#endif
#ifndef __out_z
#define __out_z
#endif
#ifndef __inout_z
#define __inout_z
#endif
#ifndef __in_ecount_z
#define __in_ecount_z(x)
#endif
#ifndef __out_opt
#define __out_opt
#endif
#ifndef __inout_opt
#define __inout_opt
#endif
#ifndef __in_ecount
#define __in_ecount(x)
#endif
#ifndef __in_ecount_opt
#define __in_ecount_opt(x)
#endif
#ifndef __out_ecount
#define __out_ecount(x)
#endif
#ifndef __out_ecount_z
#define __out_ecount_z(x)
#endif
#ifndef __out_ecount_opt
#define __out_ecount_opt(x)
#endif
#ifndef __inout_ecount
#define __inout_ecount(x)
#endif
#ifndef __inout_ecount_z
#define __inout_ecount_z(x)
#endif
#ifndef __inout_ecount_opt
#define __inout_ecount_opt(x)
#endif
#ifndef __in_bcount
#define __in_bcount(x)
#endif
#ifndef __out_bcount
#define __out_bcount(x)
#endif
#ifndef __inout_bcount
#define __inout_bcount(x)
#endif
#ifndef _CRT_USE_WINAPI_FAMILY_DESKTOP_APP
#define _CRT_USE_WINAPI_FAMILY_DESKTOP_APP 0
#endif

#ifndef _CRT_SECURE_CPP_OVERLOAD_STANDARD_NAMES_COUNT
#define _CRT_SECURE_CPP_OVERLOAD_STANDARD_NAMES_COUNT 0
#endif

#ifndef _CRT_MANAGED_HEAP_NO_WARNINGS
#define _CRT_MANAGED_HEAP_NO_WARNINGS
#endif

#ifndef _INTERLOCKED_H_
#endif

#ifndef _ISDIGIT
#define _ISDIGIT(c) ((c) >= '0' && (c) <= '9')
#endif

#ifndef __STDC_WANT_SECURE_LIB__
#define __STDC_WANT_SECURE_LIB__ 1
#endif

#ifndef _SECURECRT_FILL_BUFFER_PATTERN
#define _SECURECRT_FILL_BUFFER_PATTERN 0xFD
#endif

#ifndef _STR2WC_H
#endif

#ifndef _WIN32_WCE
#define _WIN32_WCE 0x0600
#endif

/* Minimal CRT errno helper implemented in wince_rt.c */
extern int *__cdecl _errno(void);
#ifndef errno
#define errno (*_errno())
#endif

#endif
