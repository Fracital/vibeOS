/*
 * NT 5.1 (Windows XP) kernel32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/win32/client/error.c:    GetLastError, SetLastError, GetErrorMode,
 *                                   SetErrorMode, BaseSetLastNTError
 *   - base/win32/client/datetime.c: CompareFileTime, FileTimeToSystemTime,
 *                                   SystemTimeToFileTime, FileTimeToDosDateTime,
 *                                   DosDateTimeToFileTime
 *   - base/ntos/rtl/time.c:         LeapYearDayToMonth, NormalYearDayToMonth,
 *                                   LeapYearDaysPrecedingMonth,
 *                                   NormalYearDaysPrecedingMonth,
 *                                   ElapsedDaysToYears, RtlTimeToTimeFields,
 *                                   RtlTimeFieldsToTime
 *   - base/win32/client/lcompat.c:  MulDiv, lstrlenA, lstrlenW, lstrcpyA,
 *                                   lstrcpyW, lstrcpynA, lstrcpynW, lstrcatA,
 *                                   lstrcatW, lstrcmpA, lstrcmpW, lstrcmpiA,
 *                                   lstrcmpiW
 *   - base/win32/client/alignstr.c: uaw_wcschr, uaw_wcscpy, uaw_wcslen,
 *                                   uaw_wcsrchr, uaw_lstrlenW, uaw_lstrcmpW,
 *                                   uaw_lstrcmpiW
 *   - base/win32/client/fileopcr.c: BasepOfShareToWin32Share
 *   - base/win32/client/dllatom.c:  InitAtomTable, AddAtomA, FindAtomA,
 *                                   DeleteAtom, GetAtomNameA, GlobalAddAtomA,
 *                                   GlobalFindAtomA, GlobalDeleteAtom,
 *                                   GlobalGetAtomNameA
 *   - base/win32/client/pathmisc.c: CheckNameLegalDOS8Dot3A
 *
 * Export names verified against base/win32/client/kernel32.src.
 * No UI stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef int16_t  CSHORT;
typedef uint16_t WCHAR;
typedef uint16_t ATOM;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint64_t ULONGLONG;
typedef int64_t  LONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes and status codes ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022)
#define STATUS_NO_MEMORY              ((NTSTATUS)0xC0000017)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_OBJECT_NAME_INVALID    ((NTSTATUS)0xC0000033)

#define ERROR_SUCCESS                 0u
#define ERROR_FILE_NOT_FOUND          2u
#define ERROR_ACCESS_DENIED           5u
#define ERROR_NOT_ENOUGH_MEMORY       8u
#define ERROR_INVALID_PARAMETER       87u
#define ERROR_INSUFFICIENT_BUFFER     122u
#define ERROR_INVALID_NAME            123u
#define ERROR_INVALID_HANDLE          6u
#define ERROR_MR_MID_NOT_FOUND        317u

/* ErrorMode flags (winbase.h) */
#define SEM_FAILCRITICALERRORS        0x0001u
#define SEM_NOGPFAULTERRORBOX         0x0002u
#define SEM_NOALIGNMENTFAULTEXCEPT    0x0004u
#define SEM_NOOPENFILEERRORBOX        0x8000u

/* ---- Share mode flags (base/win32/client/fileopcr.c) ---- */

#define BASE_OF_SHARE_MASK            0x00000070u
#define OF_SHARE_EXCLUSIVE            0x00000010u
#define OF_SHARE_DENY_WRITE           0x00000020u
#define OF_SHARE_DENY_READ            0x00000030u
#define OF_SHARE_DENY_NONE            0x00000040u

#define FILE_SHARE_READ               0x00000001u
#define FILE_SHARE_WRITE              0x00000002u

/* ---- Atom constants (base/win32/client/dllatom.c) ---- */

#define MAXINTATOM                    ((ATOM)0xC000u)
#define INVALID_ATOM                  ((ATOM)0u)
#define MAX_ATOM_STRING_LEN           255u
#define MAX_ATOM_ENTRIES              256u

/* ---- Time structures (winbase.h / ntrtl.h) ---- */

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} FILETIME;

typedef struct {
    WORD wYear;
    WORD wMonth;
    WORD wDayOfWeek;
    WORD wDay;
    WORD wHour;
    WORD wMinute;
    WORD wSecond;
    WORD wMilliseconds;
} SYSTEMTIME;

typedef struct {
    CSHORT Year;
    CSHORT Month;
    CSHORT Day;
    CSHORT Hour;
    CSHORT Minute;
    CSHORT Second;
    CSHORT Milliseconds;
    CSHORT Weekday;
} TIME_FIELDS;

/* base/win32/client/datetime.c line 652 */
#define AlmostTwoSeconds (2LL * 1000LL * 1000LL * 10LL - 1LL)

/* base/ntos/rtl/time.c line 154 */
#define WEEKDAY_OF_1601 1u

/* ============================================================================
 * 1. Error management (base/win32/client/error.c)
 * ============================================================================ */

static DWORD g_last_error = ERROR_SUCCESS;
static UINT  g_hard_error_mode = 1u; /* bit 0 set means fail critical errors off */

WASM_EXPORT DWORD GetLastError(void)
{
    return g_last_error;
}

WASM_EXPORT void SetLastError(DWORD dwErrCode)
{
    if (g_last_error != dwErrCode) {
        g_last_error = dwErrCode;
    }
}

/* Matches base/win32/client/error.c GetErrorMode bit inversion for bit 0 */
WASM_EXPORT UINT GetErrorMode(void)
{
    UINT previous = g_hard_error_mode;
    if (previous & 1u) {
        previous &= ~SEM_FAILCRITICALERRORS;
    } else {
        previous |= SEM_FAILCRITICALERRORS;
    }
    return previous;
}

/* Matches base/win32/client/error.c SetErrorMode: sticky SEM_NOALIGNMENTFAULTEXCEPT */
WASM_EXPORT UINT SetErrorMode(UINT uMode)
{
    UINT previous = GetErrorMode();
    UINT next = uMode;

    if (next & SEM_FAILCRITICALERRORS) {
        next &= ~SEM_FAILCRITICALERRORS;
    } else {
        next |= SEM_FAILCRITICALERRORS;
    }

    next |= (previous & SEM_NOALIGNMENTFAULTEXCEPT);
    g_hard_error_mode = next;
    return previous;
}

static DWORD k32_ntstatus_to_dos_error(NTSTATUS status)
{
    switch (status) {
        case STATUS_SUCCESS:               return ERROR_SUCCESS;
        case STATUS_INVALID_PARAMETER:     return ERROR_INVALID_PARAMETER;
        case STATUS_OBJECT_NAME_NOT_FOUND: return ERROR_FILE_NOT_FOUND;
        case STATUS_ACCESS_DENIED:         return ERROR_ACCESS_DENIED;
        case STATUS_NO_MEMORY:             return ERROR_NOT_ENOUGH_MEMORY;
        case STATUS_BUFFER_TOO_SMALL:      return ERROR_INSUFFICIENT_BUFFER;
        case STATUS_OBJECT_NAME_INVALID:   return ERROR_INVALID_NAME;
        default:                           return ERROR_MR_MID_NOT_FOUND;
    }
}

WASM_EXPORT ULONG BaseSetLastNTError(NTSTATUS Status)
{
    ULONG err = k32_ntstatus_to_dos_error(Status);
    SetLastError(err);
    return err;
}

/* ============================================================================
 * 2. Share mode translation (base/win32/client/fileopcr.c)
 * ============================================================================ */

WASM_EXPORT ULONG BasepOfShareToWin32Share(ULONG OfShare)
{
    DWORD share_mode;
    ULONG masked = OfShare & BASE_OF_SHARE_MASK;

    if (masked == OF_SHARE_DENY_READ) {
        share_mode = FILE_SHARE_WRITE;
    } else if (masked == OF_SHARE_DENY_WRITE) {
        share_mode = FILE_SHARE_READ;
    } else if (masked == OF_SHARE_DENY_NONE) {
        share_mode = FILE_SHARE_READ | FILE_SHARE_WRITE;
    } else if (masked == OF_SHARE_EXCLUSIVE) {
        share_mode = 0u;
    } else {
        share_mode = FILE_SHARE_READ | FILE_SHARE_WRITE;
    }
    return share_mode;
}

/* ============================================================================
 * 3. Time conversion routines (base/win32/client/datetime.c + base/ntos/rtl/time.c)
 * ============================================================================ */

static const UCHAR LeapYearDayToMonth[366] = {
     0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
     1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
     2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
     3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
     4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
     5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
     6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
     7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
     8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
     9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
    10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,
    11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11
};

static const UCHAR NormalYearDayToMonth[365] = {
     0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
     1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
     2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
     3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
     4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
     5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
     6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
     7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
     8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
     9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
    10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,
    11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11
};

static const CSHORT LeapYearDaysPrecedingMonth[13] = {
    0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366
};

static const CSHORT NormalYearDaysPrecedingMonth[13] = {
    0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365
};

#define NumberOfLeapYears(YEARS) \
    (((YEARS) / 4u) - ((YEARS) / 100u) + ((YEARS) / 400u))

#define ElapsedYearsToDays(YEARS) \
    (((YEARS) * 365u) + NumberOfLeapYears(YEARS))

#define IsLeapYear(YEARS) \
    ((((YEARS) % 400u == 0u) || (((YEARS) % 100u != 0u) && ((YEARS) % 4u == 0u))) ? 1 : 0)

#define MaxDaysInMonth(YEAR, MONTH) \
    (IsLeapYear(YEAR) \
        ? (LeapYearDaysPrecedingMonth[(MONTH) + 1] - LeapYearDaysPrecedingMonth[(MONTH)]) \
        : (NormalYearDaysPrecedingMonth[(MONTH) + 1] - NormalYearDaysPrecedingMonth[(MONTH)]))

WASM_EXPORT ULONG ElapsedDaysToYears(ULONG ElapsedDays)
{
    ULONG num400 = ElapsedDays / 146097u;
    ElapsedDays -= num400 * 146097u;

    ULONG num100 = (ElapsedDays * 100u + 75u) / 3652425u;
    ElapsedDays -= num100 * 36524u;

    ULONG num4 = ElapsedDays / 1461u;
    ElapsedDays -= num4 * 1461u;

    return (num400 * 400u) +
           (num100 * 100u) +
           (num4 * 4u) +
           (ElapsedDays * 100u + 75u) / 36525u;
}

static void k32_time_to_days_and_fraction(LONGLONG t, ULONG *elapsed_days, ULONG *ms)
{
    ULONGLONG total_ms = (ULONGLONG)t / 10000ULL;
    ULONGLONG days = total_ms / 86400000ULL;
    ULONGLONG rem_ms = total_ms - (days * 86400000ULL);
    *elapsed_days = (ULONG)days;
    *ms = (ULONG)rem_ms;
}

static LONGLONG k32_days_and_fraction_to_time(ULONG elapsed_days, ULONG ms)
{
    ULONGLONG total_ms = ((ULONGLONG)elapsed_days * 86400000ULL) + (ULONGLONG)ms;
    return (LONGLONG)(total_ms * 10000ULL);
}

static void k32_rtl_time_to_time_fields(LONGLONG time_val, TIME_FIELDS *tf)
{
    ULONG days, ms;
    k32_time_to_days_and_fraction(time_val, &days, &ms);

    tf->Weekday = (CSHORT)((days + WEEKDAY_OF_1601) % 7u);

    ULONG years = ElapsedDaysToYears(days);
    days -= ElapsedYearsToDays(years);

    ULONG month;
    if (IsLeapYear(years + 1u)) {
        month = LeapYearDayToMonth[days];
        days -= (ULONG)LeapYearDaysPrecedingMonth[month];
    } else {
        month = NormalYearDayToMonth[days];
        days -= (ULONG)NormalYearDaysPrecedingMonth[month];
    }

    ULONG seconds = ms / 1000u;
    ms %= 1000u;

    ULONG minutes = seconds / 60u;
    seconds %= 60u;

    ULONG hours = minutes / 60u;
    minutes %= 60u;

    tf->Year         = (CSHORT)(years + 1601u);
    tf->Month        = (CSHORT)(month + 1u);
    tf->Day          = (CSHORT)(days + 1u);
    tf->Hour         = (CSHORT)hours;
    tf->Minute       = (CSHORT)minutes;
    tf->Second       = (CSHORT)seconds;
    tf->Milliseconds = (CSHORT)ms;
}

static BOOL k32_rtl_time_fields_to_time(const TIME_FIELDS *tf, LONGLONG *out_time)
{
    ULONG year  = (ULONG)(USHORT)tf->Year;
    ULONG month = (ULONG)(USHORT)tf->Month - 1u;
    ULONG day   = (ULONG)(USHORT)tf->Day - 1u;
    ULONG hour  = (ULONG)(USHORT)tf->Hour;
    ULONG min   = (ULONG)(USHORT)tf->Minute;
    ULONG sec   = (ULONG)(USHORT)tf->Second;
    ULONG ms    = (ULONG)(USHORT)tf->Milliseconds;

    if ((tf->Month < 1) ||
        (tf->Day < 1) ||
        (year < 1601u) ||
        (year > 30827u) ||
        (month > 11u) ||
        ((CSHORT)day >= MaxDaysInMonth(year, month)) ||
        (hour > 23u) ||
        (min > 59u) ||
        (sec > 59u) ||
        (ms > 999u)) {
        return FALSE;
    }

    ULONG elapsed_days = ElapsedYearsToDays(year - 1601u);
    if (IsLeapYear(year - 1600u)) {
        elapsed_days += (ULONG)LeapYearDaysPrecedingMonth[month];
    } else {
        elapsed_days += (ULONG)NormalYearDaysPrecedingMonth[month];
    }
    elapsed_days += day;

    ULONG elapsed_ms = (((hour * 60u) + min) * 60u + sec) * 1000u + ms;
    *out_time = k32_days_and_fraction_to_time(elapsed_days, elapsed_ms);
    return TRUE;
}

WASM_EXPORT LONG CompareFileTime(const FILETIME *lpFileTime1, const FILETIME *lpFileTime2)
{
    ULONGLONG t1 = ((ULONGLONG)lpFileTime1->dwHighDateTime << 32) | (ULONGLONG)lpFileTime1->dwLowDateTime;
    ULONGLONG t2 = ((ULONGLONG)lpFileTime2->dwHighDateTime << 32) | (ULONGLONG)lpFileTime2->dwLowDateTime;

    if (t1 < t2) return -1;
    if (t1 > t2) return 1;
    return 0;
}

WASM_EXPORT BOOL FileTimeToSystemTime(const FILETIME *lpFileTime, SYSTEMTIME *lpSystemTime)
{
    LONGLONG ft = (LONGLONG)(((ULONGLONG)lpFileTime->dwHighDateTime << 32) | (ULONGLONG)lpFileTime->dwLowDateTime);
    TIME_FIELDS tf;

    if (ft < 0) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    k32_rtl_time_to_time_fields(ft, &tf);
    lpSystemTime->wYear         = (WORD)tf.Year;
    lpSystemTime->wMonth        = (WORD)tf.Month;
    lpSystemTime->wDay          = (WORD)tf.Day;
    lpSystemTime->wDayOfWeek    = (WORD)tf.Weekday;
    lpSystemTime->wHour         = (WORD)tf.Hour;
    lpSystemTime->wMinute       = (WORD)tf.Minute;
    lpSystemTime->wSecond       = (WORD)tf.Second;
    lpSystemTime->wMilliseconds = (WORD)tf.Milliseconds;
    return TRUE;
}

WASM_EXPORT BOOL SystemTimeToFileTime(const SYSTEMTIME *lpSystemTime, FILETIME *lpFileTime)
{
    TIME_FIELDS tf;
    LONGLONG ft;

    tf.Year         = (CSHORT)lpSystemTime->wYear;
    tf.Month        = (CSHORT)lpSystemTime->wMonth;
    tf.Day          = (CSHORT)lpSystemTime->wDay;
    tf.Hour         = (CSHORT)lpSystemTime->wHour;
    tf.Minute       = (CSHORT)lpSystemTime->wMinute;
    tf.Second       = (CSHORT)lpSystemTime->wSecond;
    tf.Milliseconds = (CSHORT)lpSystemTime->wMilliseconds;
    tf.Weekday      = 0;

    if (!k32_rtl_time_fields_to_time(&tf, &ft)) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return FALSE;
    }

    lpFileTime->dwLowDateTime  = (DWORD)(ft & 0xFFFFFFFFULL);
    lpFileTime->dwHighDateTime = (DWORD)((ULONGLONG)ft >> 32);
    return TRUE;
}

WASM_EXPORT BOOL FileTimeToDosDateTime(const FILETIME *lpFileTime, WORD *lpFatDate, WORD *lpFatTime)
{
    LONGLONG ft = (LONGLONG)(((ULONGLONG)lpFileTime->dwHighDateTime << 32) | (ULONGLONG)lpFileTime->dwLowDateTime);
    TIME_FIELDS tf;

    ft += AlmostTwoSeconds;
    if (ft < 0) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    k32_rtl_time_to_time_fields(ft, &tf);
    if (tf.Year < 1980 || tf.Year > 2107) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return FALSE;
    }

    *lpFatDate = (WORD)(((USHORT)(tf.Year - 1980) << 9) |
                        ((USHORT)tf.Month << 5) |
                        (USHORT)tf.Day);
    *lpFatTime = (WORD)(((USHORT)tf.Hour << 11) |
                        ((USHORT)tf.Minute << 5) |
                        ((USHORT)tf.Second >> 1));
    return TRUE;
}

WASM_EXPORT BOOL DosDateTimeToFileTime(WORD wFatDate, WORD wFatTime, FILETIME *lpFileTime)
{
    TIME_FIELDS tf;
    LONGLONG ft;

    tf.Year         = (CSHORT)(((wFatDate & 0xFE00u) >> 9) + 1980u);
    tf.Month        = (CSHORT)((wFatDate & 0x01E0u) >> 5);
    tf.Day          = (CSHORT)(wFatDate & 0x001Fu);
    tf.Hour         = (CSHORT)((wFatTime & 0xF800u) >> 11);
    tf.Minute       = (CSHORT)((wFatTime & 0x07E0u) >> 5);
    tf.Second       = (CSHORT)((wFatTime & 0x001Fu) << 1);
    tf.Milliseconds = 0;
    tf.Weekday      = 0;

    if (!k32_rtl_time_fields_to_time(&tf, &ft)) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return FALSE;
    }

    lpFileTime->dwLowDateTime  = (DWORD)(ft & 0xFFFFFFFFULL);
    lpFileTime->dwHighDateTime = (DWORD)((ULONGLONG)ft >> 32);
    return TRUE;
}

/* ============================================================================
 * 4. MulDiv and string compatibility routines (base/win32/client/lcompat.c)
 * ============================================================================ */

WASM_EXPORT int MulDiv(int nNumber, int nNumerator, int nDenominator)
{
    int32_t negate = nNumber ^ nNumerator ^ nDenominator;
    uint32_t a, b, d;

    if (nDenominator == 0) {
        return -1;
    }

    a = (nNumber < 0) ? (uint32_t)(-(int64_t)nNumber) : (uint32_t)nNumber;
    b = (nNumerator < 0) ? (uint32_t)(-(int64_t)nNumerator) : (uint32_t)nNumerator;
    d = (nDenominator < 0) ? (uint32_t)(-(int64_t)nDenominator) : (uint32_t)nDenominator;

    uint64_t product = (uint64_t)a * (uint64_t)b + (uint64_t)(d / 2u);
    uint32_t high = (uint32_t)(product >> 32);

    if (d > high) {
        uint64_t quotient = product / (uint64_t)d;
        if (quotient <= 0x7FFFFFFFULL) {
            return (negate >= 0) ? (int)quotient : -(int)quotient;
        }
        /* Match NT 5.1 edge: INT_MIN when negate < 0 and quotient == 0x80000000 */
        if (negate < 0 && quotient == 0x80000000ULL) {
            return (int)0x80000000u;
        }
    }

    return -1;
}

static unsigned char k32_ascii_lower(unsigned char c)
{
    return (c >= 'A' && c <= 'Z') ? (unsigned char)(c + ('a' - 'A')) : c;
}

static WCHAR k32_wchar_lower(WCHAR c)
{
    return (c >= (WCHAR)'A' && c <= (WCHAR)'Z') ? (WCHAR)(c + ('a' - 'A')) : c;
}

WASM_EXPORT int lstrlenA(const char *lpString)
{
    const char *p;
    if (!lpString) return 0;
    p = lpString;
    while (*p != '\0') p++;
    return (int)(p - lpString);
}

WASM_EXPORT int lstrlenW(const WCHAR *lpString)
{
    const WCHAR *p;
    if (!lpString) return 0;
    p = lpString;
    while (*p != 0) p++;
    return (int)(p - lpString);
}

WASM_EXPORT char *lstrcpyA(char *lpString1, const char *lpString2)
{
    char *dst = lpString1;
    if (!lpString1 || !lpString2) return NULL;
    while ((*dst++ = *lpString2++) != '\0') {}
    return lpString1;
}

WASM_EXPORT WCHAR *lstrcpyW(WCHAR *lpString1, const WCHAR *lpString2)
{
    WCHAR *dst = lpString1;
    if (!lpString1 || !lpString2) return NULL;
    while ((*dst++ = *lpString2++) != 0) {}
    return lpString1;
}

WASM_EXPORT char *lstrcpynA(char *lpString1, const char *lpString2, int iMaxLength)
{
    char *dst = lpString1;
    const char *src = lpString2;

    if (!lpString1 || !lpString2) return NULL;
    if (iMaxLength > 0) {
        while (iMaxLength && *src) {
            *dst++ = *src++;
            iMaxLength--;
        }
        if (iMaxLength) {
            *dst = '\0';
        } else {
            dst--;
            *dst = '\0';
        }
    }
    return lpString1;
}

WASM_EXPORT WCHAR *lstrcpynW(WCHAR *lpString1, const WCHAR *lpString2, int iMaxLength)
{
    WCHAR *dst = lpString1;
    const WCHAR *src = lpString2;

    if (!lpString1 || !lpString2) return NULL;
    if (iMaxLength > 0) {
        while (iMaxLength && *src) {
            *dst++ = *src++;
            iMaxLength--;
        }
        if (iMaxLength) {
            *dst = 0;
        } else {
            dst--;
            *dst = 0;
        }
    }
    return lpString1;
}

WASM_EXPORT char *lstrcatA(char *lpString1, const char *lpString2)
{
    char *dst = lpString1;
    if (!lpString1 || !lpString2) return NULL;
    while (*dst != '\0') dst++;
    while ((*dst++ = *lpString2++) != '\0') {}
    return lpString1;
}

WASM_EXPORT WCHAR *lstrcatW(WCHAR *lpString1, const WCHAR *lpString2)
{
    WCHAR *dst = lpString1;
    if (!lpString1 || !lpString2) return NULL;
    while (*dst != 0) dst++;
    while ((*dst++ = *lpString2++) != 0) {}
    return lpString1;
}

WASM_EXPORT int lstrcmpA(const char *lpString1, const char *lpString2)
{
    if (!lpString1 && !lpString2) return 0;
    if (!lpString1) return -1;
    if (!lpString2) return 1;

    while (*lpString1 && (*lpString1 == *lpString2)) {
        lpString1++;
        lpString2++;
    }
    return (int)(unsigned char)*lpString1 - (int)(unsigned char)*lpString2;
}

WASM_EXPORT int lstrcmpiA(const char *lpString1, const char *lpString2)
{
    unsigned char c1, c2;
    if (!lpString1 && !lpString2) return 0;
    if (!lpString1) return -1;
    if (!lpString2) return 1;

    do {
        c1 = k32_ascii_lower((unsigned char)*lpString1++);
        c2 = k32_ascii_lower((unsigned char)*lpString2++);
    } while (c1 && c1 == c2);

    return (int)c1 - (int)c2;
}

WASM_EXPORT int lstrcmpW(const WCHAR *lpString1, const WCHAR *lpString2)
{
    if (!lpString1 && !lpString2) return 0;
    if (!lpString1) return -1;
    if (!lpString2) return 1;

    while (*lpString1 && (*lpString1 == *lpString2)) {
        lpString1++;
        lpString2++;
    }
    return (int)*lpString1 - (int)*lpString2;
}

WASM_EXPORT int lstrcmpiW(const WCHAR *lpString1, const WCHAR *lpString2)
{
    WCHAR c1, c2;
    if (!lpString1 && !lpString2) return 0;
    if (!lpString1) return -1;
    if (!lpString2) return 1;

    do {
        c1 = k32_wchar_lower(*lpString1++);
        c2 = k32_wchar_lower(*lpString2++);
    } while (c1 && c1 == c2);

    return (int)c1 - (int)c2;
}

/* ============================================================================
 * 5. Unaligned Unicode string helpers (base/win32/client/alignstr.c)
 * ============================================================================ */

WASM_EXPORT WCHAR *uaw_wcschr(const WCHAR *String, WCHAR Character)
{
    WCHAR *pch = (WCHAR *)String;
    while (1) {
        if (*pch == Character) return pch;
        if (*pch == 0) return NULL;
        pch++;
    }
}

WASM_EXPORT WCHAR *uaw_wcscpy(WCHAR *Destination, const WCHAR *Source)
{
    const WCHAR *src = Source;
    WCHAR *dst = Destination;
    while (1) {
        *dst = *src;
        if (*src == 0) return Destination;
        dst++;
        src++;
    }
}

WASM_EXPORT uint32_t uaw_wcslen(const WCHAR *String)
{
    const WCHAR *pch = String;
    while (*pch != 0) pch++;
    return (uint32_t)(pch - String);
}

WASM_EXPORT WCHAR *uaw_wcsrchr(const WCHAR *String, WCHAR Character)
{
    const WCHAR *pch = String;
    WCHAR *last_match = NULL;
    while (1) {
        if (*pch == Character) last_match = (WCHAR *)pch;
        if (*pch == 0) return last_match;
        pch++;
    }
}

WASM_EXPORT int uaw_lstrlenW(const WCHAR *lpString)
{
    if (!lpString) return 0;
    return (int)uaw_wcslen(lpString);
}

WASM_EXPORT int uaw_lstrcmpW(const WCHAR *String1, const WCHAR *String2)
{
    return lstrcmpW(String1, String2);
}

WASM_EXPORT int uaw_lstrcmpiW(const WCHAR *String1, const WCHAR *String2)
{
    return lstrcmpiW(String1, String2);
}

/* ============================================================================
 * 6. Atom table APIs (base/win32/client/dllatom.c)
 * ============================================================================ */

typedef struct {
    BOOL in_use;
    ATOM atom;
    ULONG ref_count;
    USHORT length;
    char name[MAX_ATOM_STRING_LEN + 1u];
} K32_ATOM_ENTRY;

typedef struct {
    BOOL initialized;
    DWORD bucket_count;
    K32_ATOM_ENTRY entries[MAX_ATOM_ENTRIES];
} K32_ATOM_TABLE;

static K32_ATOM_TABLE g_local_atoms;
static K32_ATOM_TABLE g_global_atoms;

static BOOL k32_parse_int_atom_a(const char *s, ATOM *out_atom)
{
    uintptr_t val = (uintptr_t)s;
    if (val <= 0xFFFFu) {
        ATOM a = (ATOM)val;
        if (a == 0u || a >= MAXINTATOM) {
            BaseSetLastNTError(STATUS_INVALID_PARAMETER);
            return FALSE;
        }
        *out_atom = a;
        return TRUE;
    }

    if (s[0] == '#') {
        ULONG num = 0u;
        const char *p = s + 1;
        if (*p == '\0') return FALSE;
        while (*p != '\0') {
            if (*p < '0' || *p > '9') return FALSE;
            num = num * 10u + (ULONG)(*p - '0');
            if (num >= MAXINTATOM) return FALSE;
            p++;
        }
        if (num == 0u) return FALSE;
        *out_atom = (ATOM)num;
        return TRUE;
    }
    return FALSE;
}

static K32_ATOM_TABLE *k32_get_atom_table(BOOL use_local)
{
    K32_ATOM_TABLE *tbl = use_local ? &g_local_atoms : &g_global_atoms;
    if (!tbl->initialized) {
        tbl->initialized = TRUE;
        tbl->bucket_count = 37u;
    }
    return tbl;
}

static int k32_find_atom_slot(K32_ATOM_TABLE *tbl, const char *name)
{
    for (ULONG i = 0; i < MAX_ATOM_ENTRIES; i++) {
        if (tbl->entries[i].in_use && lstrcmpiA(tbl->entries[i].name, name) == 0) {
            return (int)i;
        }
    }
    return -1;
}

static ATOM k32_internal_add_atom_a(BOOL use_local, const char *name)
{
    ATOM atom = 0u;
    K32_ATOM_TABLE *tbl;

    if (!name) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return INVALID_ATOM;
    }

    if ((uintptr_t)name <= 0xFFFFu || name[0] == '#') {
        if (k32_parse_int_atom_a(name, &atom)) {
            return atom;
        }
        if ((uintptr_t)name <= 0xFFFFu) {
            return INVALID_ATOM;
        }
    }

    int len = lstrlenA(name);
    if (len == 0 || (ULONG)len > MAX_ATOM_STRING_LEN) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return INVALID_ATOM;
    }

    tbl = k32_get_atom_table(use_local);
    int existing = k32_find_atom_slot(tbl, name);
    if (existing >= 0) {
        tbl->entries[existing].ref_count++;
        return tbl->entries[existing].atom;
    }

    for (ULONG i = 0; i < MAX_ATOM_ENTRIES; i++) {
        if (!tbl->entries[i].in_use) {
            tbl->entries[i].in_use = TRUE;
            tbl->entries[i].atom = (ATOM)(MAXINTATOM + i);
            tbl->entries[i].ref_count = 1u;
            tbl->entries[i].length = (USHORT)len;
            for (int j = 0; j <= len; j++) {
                tbl->entries[i].name[j] = name[j];
            }
            return tbl->entries[i].atom;
        }
    }

    BaseSetLastNTError(STATUS_NO_MEMORY);
    return INVALID_ATOM;
}

static ATOM k32_internal_find_atom_a(BOOL use_local, const char *name)
{
    ATOM atom = 0u;
    K32_ATOM_TABLE *tbl;

    if (!name) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return INVALID_ATOM;
    }

    if ((uintptr_t)name <= 0xFFFFu || name[0] == '#') {
        if (k32_parse_int_atom_a(name, &atom)) {
            return atom;
        }
        if ((uintptr_t)name <= 0xFFFFu) {
            return INVALID_ATOM;
        }
    }

    tbl = k32_get_atom_table(use_local);
    int slot = k32_find_atom_slot(tbl, name);
    if (slot >= 0) {
        return tbl->entries[slot].atom;
    }

    BaseSetLastNTError(STATUS_OBJECT_NAME_NOT_FOUND);
    return INVALID_ATOM;
}

static ATOM k32_internal_delete_atom(BOOL use_local, ATOM nAtom)
{
    if (nAtom < MAXINTATOM) {
        return 0u;
    }

    ULONG idx = (ULONG)(nAtom - MAXINTATOM);
    K32_ATOM_TABLE *tbl = k32_get_atom_table(use_local);
    if (idx < MAX_ATOM_ENTRIES && tbl->entries[idx].in_use) {
        if (tbl->entries[idx].ref_count > 1u) {
            tbl->entries[idx].ref_count--;
        } else {
            tbl->entries[idx].in_use = FALSE;
            tbl->entries[idx].ref_count = 0u;
            tbl->entries[idx].length = 0u;
            tbl->entries[idx].name[0] = '\0';
        }
        return 0u;
    }

    BaseSetLastNTError(STATUS_INVALID_PARAMETER);
    return nAtom;
}

static UINT k32_internal_get_atom_name_a(BOOL use_local, ATOM nAtom, char *buf, DWORD size)
{
    if (!buf || size == 0u) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return 0u;
    }

    if (nAtom == 0u) {
        BaseSetLastNTError(STATUS_INVALID_PARAMETER);
        return 0u;
    }

    if (nAtom < MAXINTATOM) {
        char tmp[16];
        ULONG pos = 0u;
        ULONG v = (ULONG)nAtom;
        char rev[16];
        ULONG rpos = 0u;
        tmp[pos++] = '#';
        while (v > 0u) {
            rev[rpos++] = (char)('0' + (v % 10u));
            v /= 10u;
        }
        while (rpos > 0u) {
            tmp[pos++] = rev[--rpos];
        }
        if (pos + 1u > size) {
            BaseSetLastNTError(STATUS_BUFFER_TOO_SMALL);
            return 0u;
        }
        for (ULONG i = 0u; i < pos; i++) buf[i] = tmp[i];
        buf[pos] = '\0';
        return pos;
    }

    ULONG idx = (ULONG)(nAtom - MAXINTATOM);
    K32_ATOM_TABLE *tbl = k32_get_atom_table(use_local);
    if (idx < MAX_ATOM_ENTRIES && tbl->entries[idx].in_use) {
        ULONG copy_len = tbl->entries[idx].length;
        if (copy_len >= size) {
            copy_len = size - 1u;
        }
        for (ULONG i = 0u; i < copy_len; i++) {
            buf[i] = tbl->entries[idx].name[i];
        }
        buf[copy_len] = '\0';
        return copy_len;
    }

    BaseSetLastNTError(STATUS_OBJECT_NAME_NOT_FOUND);
    return 0u;
}

/* Matches base/win32/client/dllatom.c InitAtomTable size clamping [4..511] -> 37 */
WASM_EXPORT BOOL InitAtomTable(DWORD nSize)
{
    if (nSize < 4u || nSize > 511u) {
        nSize = 37u;
    }
    g_local_atoms.initialized = TRUE;
    g_local_atoms.bucket_count = nSize;
    return TRUE;
}

WASM_EXPORT ATOM AddAtomA(const char *lpString)       { return k32_internal_add_atom_a(TRUE, lpString); }
WASM_EXPORT ATOM FindAtomA(const char *lpString)      { return k32_internal_find_atom_a(TRUE, lpString); }
WASM_EXPORT ATOM DeleteAtom(ATOM nAtom)               { return k32_internal_delete_atom(TRUE, nAtom); }
WASM_EXPORT UINT GetAtomNameA(ATOM nAtom, char *lpBuffer, int nSize)
{
    return (nSize > 0) ? k32_internal_get_atom_name_a(TRUE, nAtom, lpBuffer, (DWORD)nSize) : 0u;
}

WASM_EXPORT ATOM GlobalAddAtomA(const char *lpString) { return k32_internal_add_atom_a(FALSE, lpString); }
WASM_EXPORT ATOM GlobalFindAtomA(const char *lpString){ return k32_internal_find_atom_a(FALSE, lpString); }
WASM_EXPORT ATOM GlobalDeleteAtom(ATOM nAtom)         { return k32_internal_delete_atom(FALSE, nAtom); }
WASM_EXPORT UINT GlobalGetAtomNameA(ATOM nAtom, char *lpBuffer, int nSize)
{
    return (nSize > 0) ? k32_internal_get_atom_name_a(FALSE, nAtom, lpBuffer, (DWORD)nSize) : 0u;
}

/* ============================================================================
 * 7. DOS 8.3 filename legality check (base/win32/client/pathmisc.c)
 * ============================================================================ */

static BOOL k32_is_illegal_fat_char(unsigned char c)
{
    if (c < 0x20u) return TRUE;
    switch (c) {
        case '"':
        case '*':
        case '+':
        case ',':
        case '/':
        case ':':
        case ';':
        case '<':
        case '=':
        case '>':
        case '?':
        case '[':
        case '\\':
        case ']':
        case '|':
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL CheckNameLegalDOS8Dot3A(
    const char *lpName,
    char *lpOemName,
    DWORD OemNameSize,
    BOOL *pbNameContainsSpaces,
    BOOL *pbNameLegal)
{
    BOOL has_spaces = FALSE;
    BOOL legal = TRUE;
    int dot_pos = -1;
    int len;

    if (!lpName || !pbNameLegal || (!lpOemName && OemNameSize != 0u) || OemNameSize > 0xFFFFu) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    len = lstrlenA(lpName);
    if (len == 0 || len > 12) {
        legal = FALSE;
    } else if (lpName[0] == '.' || lpName[len - 1] == '.' || lpName[len - 1] == ' ') {
        legal = FALSE;
    } else {
        for (int i = 0; i < len; i++) {
            unsigned char c = (unsigned char)lpName[i];
            if (k32_is_illegal_fat_char(c)) {
                legal = FALSE;
                break;
            }
            if (c == ' ') {
                has_spaces = TRUE;
            } else if (c == '.') {
                if (dot_pos >= 0) {
                    legal = FALSE;
                    break;
                }
                dot_pos = i;
            }
        }
        if (legal) {
            int base_len = (dot_pos >= 0) ? dot_pos : len;
            int ext_len  = (dot_pos >= 0) ? (len - dot_pos - 1) : 0;
            if (base_len == 0 || base_len > 8 || ext_len > 3) {
                legal = FALSE;
            }
        }
    }

    if (pbNameContainsSpaces) {
        *pbNameContainsSpaces = legal ? has_spaces : FALSE;
    }
    *pbNameLegal = legal;

    if (legal && lpOemName) {
        if (OemNameSize < (DWORD)(len + 1)) {
            SetLastError(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        for (int i = 0; i < len; i++) {
            unsigned char c = (unsigned char)lpName[i];
            lpOemName[i] = (c >= 'a' && c <= 'z') ? (char)(c - ('a' - 'A')) : (char)c;
        }
        lpOemName[len] = '\0';
    }

    return TRUE;
}
