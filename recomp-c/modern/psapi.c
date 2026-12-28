/*
 * Modern Windows psapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       psapi.h    (MODULEINFO, PROCESS_MEMORY_COUNTERS,
 *                   PROCESS_MEMORY_COUNTERS_EX, PROCESS_MEMORY_COUNTERS_EX2,
 *                   PERFORMANCE_INFORMATION, PSAPI_WORKING_SET_BLOCK,
 *                   PSAPI_WORKING_SET_INFORMATION,
 *                   PSAPI_WORKING_SET_EX_BLOCK,
 *                   PSAPI_WORKING_SET_EX_INFORMATION,
 *                   PSAPI_WS_WATCH_INFORMATION, ENUM_PAGE_FILE_INFORMATION,
 *                   LIST_MODULES_*, EnumProcesses, EnumProcessModules,
 *                   EnumProcessModulesEx, GetModuleInformation,
 *                   GetModuleBaseNameA/W, GetModuleFileNameExA/W,
 *                   GetProcessImageFileNameA/W, GetProcessMemoryInfo,
 *                   GetPerformanceInfo, EnumDeviceDrivers,
 *                   GetDeviceDriverBaseNameA/W, GetDeviceDriverFileNameA/W,
 *                   GetMappedFileNameA/W, QueryWorkingSet,
 *                   QueryWorkingSetEx, EmptyWorkingSet,
 *                   InitializeProcessForWsWatch, GetWsChanges)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE,
 *                   ERROR_NOT_ENOUGH_MEMORY, ERROR_BAD_LENGTH,
 *                   ERROR_INVALID_PARAMETER, ERROR_INSUFFICIENT_BUFFER,
 *                   ERROR_MOD_NOT_FOUND, ERROR_NO_MORE_ITEMS)
 *   - Repo overlapping contracts:
 *       src/nt/x86hle/liberntDlls.ts
 *         (EnumProcesses, EnumProcessModules, GetModuleBaseNameA/W,
 *          GetModuleFileNameExA/W, GetProcessMemoryInfo,
 *          GetModuleInformation, QueryFullProcessImageNameA/W)
 *       rust/crates/vibe-win/src/win11_compat/sys_dlls.rs
 *         (PsApi default seeded PID 4 System / PID 1024 explorer.exe,
 *          ProcessMemoryCountersEx, ProcessModuleInfo)
 *       rust/crates/vibe-win/src/sys_ops_extra/process_ipc_console.rs
 *         (EnumProcesses, GetProcessMemoryInfo error code 6)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t SIZE_T;
typedef uint32_t ULONG_PTR;
typedef uint64_t ULONG64;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS             0u
#define ERROR_INVALID_HANDLE      6u
#define ERROR_NOT_ENOUGH_MEMORY   8u
#define ERROR_BAD_LENGTH          24u
#define ERROR_INVALID_PARAMETER   87u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_MOD_NOT_FOUND       126u
#define ERROR_NO_MORE_ITEMS       259u

/* ---- PSAPI constants (psapi.h) ---- */

#define LIST_MODULES_DEFAULT      0x00u
#define LIST_MODULES_32BIT        0x01u
#define LIST_MODULES_64BIT        0x02u
#define LIST_MODULES_ALL          0x03u

#define PSAPI_PAGE_SIZE           4096u
#define PSAPI_CURRENT_PROC_HANDLE 0xFFFFFFFFu

#define PSAPI_MAX_PATH            260u
#define PSAPI_MAX_NAME            64u
#define PSAPI_MAX_PROCESSES       64u
#define PSAPI_MAX_MODULES         32u
#define PSAPI_MAX_DRIVERS         32u
#define PSAPI_MAX_MAPPINGS        16u
#define PSAPI_MAX_WS_PAGES        64u
#define PSAPI_MAX_WS_WATCH        32u
#define PSAPI_MAX_PAGEFILES       4u
#define PSAPI_SCRATCH_SIZE        16384u

/* ---- Public Win32 structures (wasm32 ILP32 layout) ---- */

typedef struct {
    DWORD lpBaseOfDll;
    DWORD SizeOfImage;
    DWORD EntryPoint;
} MODULEINFO;

typedef struct {
    DWORD cb;
    DWORD PageFaultCount;
    SIZE_T PeakWorkingSetSize;
    SIZE_T WorkingSetSize;
    SIZE_T QuotaPeakPagedPoolUsage;
    SIZE_T QuotaPagedPoolUsage;
    SIZE_T QuotaPeakNonPagedPoolUsage;
    SIZE_T QuotaNonPagedPoolUsage;
    SIZE_T PagefileUsage;
    SIZE_T PeakPagefileUsage;
} PROCESS_MEMORY_COUNTERS;

typedef struct {
    DWORD cb;
    DWORD PageFaultCount;
    SIZE_T PeakWorkingSetSize;
    SIZE_T WorkingSetSize;
    SIZE_T QuotaPeakPagedPoolUsage;
    SIZE_T QuotaPagedPoolUsage;
    SIZE_T QuotaPeakNonPagedPoolUsage;
    SIZE_T QuotaNonPagedPoolUsage;
    SIZE_T PagefileUsage;
    SIZE_T PeakPagefileUsage;
    SIZE_T PrivateUsage;
} PROCESS_MEMORY_COUNTERS_EX;

typedef struct {
    DWORD cb;
    DWORD PageFaultCount;
    SIZE_T PeakWorkingSetSize;
    SIZE_T WorkingSetSize;
    SIZE_T QuotaPeakPagedPoolUsage;
    SIZE_T QuotaPagedPoolUsage;
    SIZE_T QuotaPeakNonPagedPoolUsage;
    SIZE_T QuotaNonPagedPoolUsage;
    SIZE_T PagefileUsage;
    SIZE_T PeakPagefileUsage;
    SIZE_T PrivateUsage;
    SIZE_T PrivateWorkingSetSize;
    ULONG64 SharedCommitUsage;
} PROCESS_MEMORY_COUNTERS_EX2;

typedef struct {
    DWORD cb;
    SIZE_T CommitTotal;
    SIZE_T CommitLimit;
    SIZE_T CommitPeak;
    SIZE_T PhysicalTotal;
    SIZE_T PhysicalAvailable;
    SIZE_T SystemCache;
    SIZE_T KernelTotal;
    SIZE_T KernelPaged;
    SIZE_T KernelNonpaged;
    SIZE_T PageSize;
    DWORD HandleCount;
    DWORD ProcessCount;
    DWORD ThreadCount;
} PERFORMANCE_INFORMATION;

typedef struct {
    ULONG_PTR Flags;
} PSAPI_WORKING_SET_BLOCK;

typedef struct {
    ULONG_PTR NumberOfEntries;
    PSAPI_WORKING_SET_BLOCK WorkingSetInfo[1];
} PSAPI_WORKING_SET_INFORMATION;

typedef struct {
    ULONG_PTR VirtualAddress;
    ULONG_PTR VirtualAttributes;
} PSAPI_WORKING_SET_EX_INFORMATION;

typedef struct {
    DWORD FaultingPc;
    DWORD FaultingVa;
} PSAPI_WS_WATCH_INFORMATION;

typedef struct {
    DWORD cb;
    DWORD Reserved;
    SIZE_T TotalSize;
    SIZE_T TotalInUse;
    SIZE_T PeakUsage;
} ENUM_PAGE_FILE_INFORMATION;

_Static_assert(sizeof(MODULEINFO) == 12, "MODULEINFO must be 12 bytes");
_Static_assert(sizeof(PROCESS_MEMORY_COUNTERS) == 40, "PROCESS_MEMORY_COUNTERS must be 40 bytes");
_Static_assert(sizeof(PROCESS_MEMORY_COUNTERS_EX) == 44, "PROCESS_MEMORY_COUNTERS_EX must be 44 bytes");
_Static_assert(sizeof(PROCESS_MEMORY_COUNTERS_EX2) == 56, "PROCESS_MEMORY_COUNTERS_EX2 must be 56 bytes");
_Static_assert(sizeof(PERFORMANCE_INFORMATION) == 56, "PERFORMANCE_INFORMATION must be 56 bytes");
_Static_assert(sizeof(PSAPI_WORKING_SET_BLOCK) == 4, "PSAPI_WORKING_SET_BLOCK must be 4 bytes");
_Static_assert(sizeof(PSAPI_WORKING_SET_EX_INFORMATION) == 8, "PSAPI_WORKING_SET_EX_INFORMATION must be 8 bytes");
_Static_assert(sizeof(PSAPI_WS_WATCH_INFORMATION) == 8, "PSAPI_WS_WATCH_INFORMATION must be 8 bytes");
_Static_assert(sizeof(ENUM_PAGE_FILE_INFORMATION) == 20, "ENUM_PAGE_FILE_INFORMATION must be 20 bytes");

/* ---- Internal static registry types ---- */

typedef struct {
    BYTE in_use;
    BYTE is_64bit;
    DWORD base_addr;
    DWORD size_of_image;
    DWORD entry_point;
    char base_name[PSAPI_MAX_NAME];
    char full_path[PSAPI_MAX_PATH];
} PsModuleEntry;

typedef struct {
    BYTE in_use;
    DWORD base_addr;
    DWORD size;
    char device_path[PSAPI_MAX_PATH];
} PsMappingEntry;

typedef struct {
    BYTE in_use;
    DWORD pid;
    DWORD handle;
    DWORD thread_count;
    DWORD handle_count;
    BYTE ws_watch_enabled;
    PROCESS_MEMORY_COUNTERS_EX2 mem;
    DWORD module_count;
    PsModuleEntry modules[PSAPI_MAX_MODULES];
    DWORD mapping_count;
    PsMappingEntry mappings[PSAPI_MAX_MAPPINGS];
    DWORD ws_count;
    PSAPI_WORKING_SET_BLOCK ws_blocks[PSAPI_MAX_WS_PAGES];
    DWORD ws_watch_count;
    PSAPI_WS_WATCH_INFORMATION ws_watch[PSAPI_MAX_WS_WATCH];
} PsProcessEntry;

typedef struct {
    BYTE in_use;
    DWORD base_addr;
    char base_name[PSAPI_MAX_NAME];
    char file_name[PSAPI_MAX_PATH];
} PsDriverEntry;

typedef struct {
    BYTE in_use;
    DWORD total_size_pages;
    DWORD total_in_use_pages;
    DWORD peak_usage_pages;
    char file_name[PSAPI_MAX_PATH];
} PsPageFileEntry;

typedef struct {
    DWORD initialized;
    DWORD last_error;
    DWORD current_pid;
    DWORD phys_total_pages;
    DWORD phys_avail_pages;
    DWORD system_cache_pages;
    DWORD kernel_paged_pages;
    DWORD kernel_nonpaged_pages;
    DWORD commit_limit_pages;
    DWORD commit_peak_pages;
    PsProcessEntry procs[PSAPI_MAX_PROCESSES];
    PsDriverEntry drivers[PSAPI_MAX_DRIVERS];
    PsPageFileEntry pagefiles[PSAPI_MAX_PAGEFILES];
    BYTE scratch[PSAPI_SCRATCH_SIZE];
    DWORD scratch_used;
} PsApiState;

static PsApiState g_state;

/* ---- Minimal freestanding helpers ---- */

static void ps_memset(void *dst, BYTE val, DWORD n) {
    BYTE *p = (BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        p[i] = val;
    }
}

static void ps_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (DWORD i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static DWORD ps_strlen(const char *s) {
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void ps_store_str(char *dst, DWORD cap, const char *src) {
    if (!dst || cap == 0) {
        return;
    }
    if (!src) {
        dst[0] = '\0';
        return;
    }
    DWORD i = 0;
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

/* Copy ASCII string into caller buffer; returns chars copied excluding null. */
static DWORD ps_write_ansi(LPSTR dst, DWORD nSize, const char *src) {
    if (!dst || nSize == 0) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        g_state.last_error = ERROR_SUCCESS;
        return 0;
    }
    DWORD len = ps_strlen(src);
    DWORD max_copy = nSize - 1u;
    DWORD copy_len = (len < max_copy) ? len : max_copy;
    for (DWORD i = 0; i < copy_len; i++) {
        dst[i] = src[i];
    }
    dst[copy_len] = '\0';
    g_state.last_error = (len >= nSize) ? ERROR_INSUFFICIENT_BUFFER : ERROR_SUCCESS;
    return copy_len;
}

/* Copy ASCII string into UTF-16LE caller buffer; returns WCHARs copied excluding null. */
static DWORD ps_write_wide(LPWSTR dst, DWORD nSize, const char *src) {
    if (!dst || nSize == 0) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (!src) {
        dst[0] = 0;
        g_state.last_error = ERROR_SUCCESS;
        return 0;
    }
    DWORD len = ps_strlen(src);
    DWORD max_copy = nSize - 1u;
    DWORD copy_len = (len < max_copy) ? len : max_copy;
    for (DWORD i = 0; i < copy_len; i++) {
        dst[i] = (WCHAR)(BYTE)src[i];
    }
    dst[copy_len] = 0;
    g_state.last_error = (len >= nSize) ? ERROR_INSUFFICIENT_BUFFER : ERROR_SUCCESS;
    return copy_len;
}

static DWORD ps_make_ws_block(DWORD virtual_page, DWORD protection, DWORD share_count, BYTE shared) {
    DWORD val = 0;
    val |= (protection & 0x1Fu);
    val |= ((share_count & 0x07u) << 5);
    val |= ((shared ? 1u : 0u) << 8);
    val |= ((virtual_page & 0x000FFFFFu) << 12);
    return val;
}

static DWORD ps_make_ws_ex_attr(DWORD ws_block_flags) {
    DWORD prot = ws_block_flags & 0x1Fu;
    DWORD share_count = (ws_block_flags >> 5) & 0x07u;
    DWORD shared = (ws_block_flags >> 8) & 0x01u;
    DWORD attr = 0;
    attr |= 1u;                         /* Valid = 1 */
    attr |= (share_count & 0x07u) << 1; /* ShareCount */
    attr |= (prot & 0x7FFu) << 4;       /* Win32Protection */
    attr |= (shared & 0x01u) << 15;     /* Shared */
    return attr;
}

static PsProcessEntry *ps_find_proc_by_pid(DWORD pid) {
    if (pid == 0) {
        return NULL;
    }
    for (DWORD i = 0; i < PSAPI_MAX_PROCESSES; i++) {
        if (g_state.procs[i].in_use && g_state.procs[i].pid == pid) {
            return &g_state.procs[i];
        }
    }
    return NULL;
}

static PsProcessEntry *ps_resolve_proc(DWORD hProcess) {
    if (hProcess == 0) {
        return NULL;
    }
    DWORD target = hProcess;
    if (target == PSAPI_CURRENT_PROC_HANDLE) {
        target = g_state.current_pid;
    }
    for (DWORD i = 0; i < PSAPI_MAX_PROCESSES; i++) {
        if (g_state.procs[i].in_use &&
            (g_state.procs[i].handle == target || g_state.procs[i].pid == target)) {
            return &g_state.procs[i];
        }
    }
    return NULL;
}

static PsModuleEntry *ps_find_module(PsProcessEntry *proc, DWORD hModule) {
    if (!proc) {
        return NULL;
    }
    if (hModule == 0) {
        for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
            if (proc->modules[i].in_use) {
                return &proc->modules[i];
            }
        }
        return NULL;
    }
    for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
        if (proc->modules[i].in_use && proc->modules[i].base_addr == hModule) {
            return &proc->modules[i];
        }
    }
    return NULL;
}

static PsDriverEntry *ps_find_driver(DWORD image_base) {
    if (image_base == 0) {
        return NULL;
    }
    for (DWORD i = 0; i < PSAPI_MAX_DRIVERS; i++) {
        if (g_state.drivers[i].in_use && g_state.drivers[i].base_addr == image_base) {
            return &g_state.drivers[i];
        }
    }
    return NULL;
}

static void ps_seed_module(PsProcessEntry *proc,
                           DWORD base_addr,
                           DWORD size_of_image,
                           DWORD entry_point,
                           BYTE is_64bit,
                           const char *base_name,
                           const char *full_path) {
    if (!proc || proc->module_count >= PSAPI_MAX_MODULES) {
        return;
    }
    for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
        if (!proc->modules[i].in_use) {
            PsModuleEntry *m = &proc->modules[i];
            m->in_use = 1;
            m->is_64bit = is_64bit ? 1 : 0;
            m->base_addr = base_addr;
            m->size_of_image = size_of_image;
            m->entry_point = entry_point;
            ps_store_str(m->base_name, PSAPI_MAX_NAME, base_name);
            ps_store_str(m->full_path, PSAPI_MAX_PATH, full_path);
            proc->module_count++;
            break;
        }
    }
}

static void ps_seed_ws(PsProcessEntry *proc, DWORD base_page, DWORD count, DWORD prot, BYTE shared) {
    for (DWORD i = 0; i < count && proc->ws_count < PSAPI_MAX_WS_PAGES; i++) {
        proc->ws_blocks[proc->ws_count].Flags =
            ps_make_ws_block(base_page + i, prot, shared ? 2u : 1u, shared);
        proc->ws_count++;
    }
}

static void ps_seed_driver(DWORD base_addr, const char *base_name, const char *file_name) {
    for (DWORD i = 0; i < PSAPI_MAX_DRIVERS; i++) {
        if (!g_state.drivers[i].in_use) {
            PsDriverEntry *d = &g_state.drivers[i];
            d->in_use = 1;
            d->base_addr = base_addr;
            ps_store_str(d->base_name, PSAPI_MAX_NAME, base_name);
            ps_store_str(d->file_name, PSAPI_MAX_PATH, file_name);
            break;
        }
    }
}

static void ps_init_defaults(void) {
    ps_memset(&g_state, 0, (DWORD)sizeof(g_state));
    g_state.initialized = 1;
    g_state.last_error = ERROR_SUCCESS;
    g_state.current_pid = 1024u;

    /* 1 GiB physical memory (262144 x 4 KiB pages) */
    g_state.phys_total_pages = 262144u;
    g_state.phys_avail_pages = 196608u;
    g_state.system_cache_pages = 24576u;
    g_state.kernel_paged_pages = 8192u;
    g_state.kernel_nonpaged_pages = 4096u;
    g_state.commit_limit_pages = 524288u;
    g_state.commit_peak_pages = 20480u;

    /* Seed PID 4 (System) matching vibe-win/src/win11_compat/sys_dlls.rs */
    PsProcessEntry *sys = &g_state.procs[0];
    sys->in_use = 1;
    sys->pid = 4u;
    sys->handle = 0x80000004u;
    sys->thread_count = 48u;
    sys->handle_count = 512u;
    sys->mem.cb = sizeof(PROCESS_MEMORY_COUNTERS_EX2);
    sys->mem.PageFaultCount = 128u;
    sys->mem.PeakWorkingSetSize = 8u * 1024u * 1024u;
    sys->mem.WorkingSetSize = 4u * 1024u * 1024u;
    sys->mem.QuotaPeakPagedPoolUsage = 512u * 1024u;
    sys->mem.QuotaPagedPoolUsage = 256u * 1024u;
    sys->mem.QuotaPeakNonPagedPoolUsage = 256u * 1024u;
    sys->mem.QuotaNonPagedPoolUsage = 128u * 1024u;
    sys->mem.PagefileUsage = 2u * 1024u * 1024u;
    sys->mem.PeakPagefileUsage = 4u * 1024u * 1024u;
    sys->mem.PrivateUsage = 2u * 1024u * 1024u;
    sys->mem.PrivateWorkingSetSize = 2u * 1024u * 1024u;
    sys->mem.SharedCommitUsage = 2u * 1024u * 1024u;
    ps_seed_module(sys, 0x80400000u, 0x00A00000u, 0x80410000u, 0,
                   "ntoskrnl.exe", "C:\\Windows\\System32\\ntoskrnl.exe");
    ps_seed_ws(sys, 0x80400u, 4u, 0x03u, 0);

    /* Seed PID 1024 (explorer.exe) matching sys_dlls.rs */
    PsProcessEntry *exp = &g_state.procs[1];
    exp->in_use = 1;
    exp->pid = 1024u;
    exp->handle = 0x80000400u;
    exp->thread_count = 24u;
    exp->handle_count = 860u;
    exp->mem.cb = sizeof(PROCESS_MEMORY_COUNTERS_EX2);
    exp->mem.PageFaultCount = 18420u;
    exp->mem.PeakWorkingSetSize = 96u * 1024u * 1024u;
    exp->mem.WorkingSetSize = 64u * 1024u * 1024u;
    exp->mem.QuotaPeakPagedPoolUsage = 2u * 1024u * 1024u;
    exp->mem.QuotaPagedPoolUsage = 1u * 1024u * 1024u;
    exp->mem.QuotaPeakNonPagedPoolUsage = 512u * 1024u;
    exp->mem.QuotaNonPagedPoolUsage = 256u * 1024u;
    exp->mem.PagefileUsage = 48u * 1024u * 1024u;
    exp->mem.PeakPagefileUsage = 64u * 1024u * 1024u;
    exp->mem.PrivateUsage = 48u * 1024u * 1024u;
    exp->mem.PrivateWorkingSetSize = 40u * 1024u * 1024u;
    exp->mem.SharedCommitUsage = 8u * 1024u * 1024u;
    ps_seed_module(exp, 0x00400000u, 0x00450000u, 0x00401000u, 0,
                   "explorer.exe", "C:\\Windows\\explorer.exe");
    ps_seed_module(exp, 0x77900000u, 0x00210000u, 0x77900000u, 0,
                   "ntdll.dll", "C:\\Windows\\System32\\ntdll.dll");
    ps_seed_module(exp, 0x77000000u, 0x000C0000u, 0x77012000u, 0,
                   "kernel32.dll", "C:\\Windows\\System32\\kernel32.dll");
    ps_seed_module(exp, 0x76BF0000u, 0x0000B000u, 0x76BF1000u, 0,
                   "psapi.dll", "C:\\Windows\\System32\\psapi.dll");
    ps_seed_ws(exp, 0x00400u, 4u, 0x05u, 1);
    ps_seed_ws(exp, 0x77900u, 2u, 0x03u, 1);
    ps_seed_ws(exp, 0x77000u, 2u, 0x03u, 1);

    /* Default kernel device drivers */
    ps_seed_driver(0x80400000u, "ntoskrnl.exe", "C:\\Windows\\System32\\ntoskrnl.exe");
    ps_seed_driver(0x80E00000u, "hal.dll", "C:\\Windows\\System32\\hal.dll");
    ps_seed_driver(0x81000000u, "acpi.sys", "C:\\Windows\\System32\\drivers\\acpi.sys");

    /* Default pagefile */
    g_state.pagefiles[0].in_use = 1;
    g_state.pagefiles[0].total_size_pages = 262144u;
    g_state.pagefiles[0].total_in_use_pages = 12800u;
    g_state.pagefiles[0].peak_usage_pages = 20480u;
    ps_store_str(g_state.pagefiles[0].file_name, PSAPI_MAX_PATH, "\\??\\C:\\pagefile.sys");
}

static void ps_ensure_init(void) {
    if (!g_state.initialized) {
        ps_init_defaults();
    }
}

static void ps_format_nt_device_path(const char *win_path, char *out, DWORD out_cap) {
    if (!win_path || !out || out_cap == 0) {
        return;
    }
    /* Convert "C:\..." -> "\Device\HarddiskVolume1\..." */
    if ((win_path[0] == 'C' || win_path[0] == 'c') &&
        win_path[1] == ':' && win_path[2] == '\\') {
        static const char prefix[] = "\\Device\\HarddiskVolume1";
        DWORD p_len = ps_strlen(prefix);
        DWORD i = 0;
        while (i < p_len && i + 1u < out_cap) {
            out[i] = prefix[i];
            i++;
        }
        DWORD j = 2u; /* keep leading backslash */
        while (win_path[j] != '\0' && i + 1u < out_cap) {
            out[i++] = win_path[j++];
        }
        out[i] = '\0';
        return;
    }
    ps_store_str(out, out_cap, win_path);
}

/* ---- Pool / state management exports ---- */

WASM_EXPORT void psapi_reset(void) {
    ps_init_defaults();
}

WASM_EXPORT void *psapi_alloc(DWORD size) {
    ps_ensure_init();
    if (size == 0) {
        return NULL;
    }
    DWORD aligned = (size + 7u) & ~7u;
    if (aligned < size || aligned > PSAPI_SCRATCH_SIZE - g_state.scratch_used) {
        g_state.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return NULL;
    }
    void *ptr = &g_state.scratch[g_state.scratch_used];
    ps_memset(ptr, 0, aligned);
    g_state.scratch_used += aligned;
    return ptr;
}

WASM_EXPORT void psapi_reset_scratch(void) {
    ps_ensure_init();
    g_state.scratch_used = 0;
}

WASM_EXPORT DWORD psapi_get_last_error(void) {
    ps_ensure_init();
    return g_state.last_error;
}

WASM_EXPORT void psapi_set_last_error(DWORD err) {
    ps_ensure_init();
    g_state.last_error = err;
}

WASM_EXPORT void psapi_set_current_pid(DWORD pid) {
    ps_ensure_init();
    g_state.current_pid = pid;
}

WASM_EXPORT DWORD psapi_get_current_pid(void) {
    ps_ensure_init();
    return g_state.current_pid;
}

WASM_EXPORT BOOL psapi_register_process(DWORD pid, DWORD hProcess, DWORD threadCount, DWORD handleCount) {
    ps_ensure_init();
    if (pid == 0) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsProcessEntry *slot = ps_find_proc_by_pid(pid);
    if (!slot) {
        for (DWORD i = 0; i < PSAPI_MAX_PROCESSES; i++) {
            if (!g_state.procs[i].in_use) {
                slot = &g_state.procs[i];
                ps_memset(slot, 0, (DWORD)sizeof(*slot));
                break;
            }
        }
    }
    if (!slot) {
        g_state.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    slot->in_use = 1;
    slot->pid = pid;
    slot->handle = (hProcess != 0) ? hProcess : (0x80000000u | pid);
    slot->thread_count = threadCount;
    slot->handle_count = handleCount;
    slot->mem.cb = sizeof(PROCESS_MEMORY_COUNTERS_EX2);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL psapi_unregister_process(DWORD pid) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_find_proc_by_pid(pid);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    ps_memset(proc, 0, (DWORD)sizeof(*proc));
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL psapi_register_module(DWORD pid,
                                       DWORD baseAddr,
                                       DWORD sizeOfImage,
                                       DWORD entryPoint,
                                       BYTE is64Bit,
                                       LPCSTR baseName,
                                       LPCSTR fullPath) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_find_proc_by_pid(pid);
    if (!proc || baseAddr == 0 || !baseName) {
        g_state.last_error = proc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return FALSE;
    }
    PsModuleEntry *slot = NULL;
    for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
        if (proc->modules[i].in_use && proc->modules[i].base_addr == baseAddr) {
            slot = &proc->modules[i];
            break;
        }
    }
    if (!slot) {
        for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
            if (!proc->modules[i].in_use) {
                slot = &proc->modules[i];
                proc->module_count++;
                break;
            }
        }
    }
    if (!slot) {
        g_state.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    slot->in_use = 1;
    slot->is_64bit = is64Bit ? 1 : 0;
    slot->base_addr = baseAddr;
    slot->size_of_image = sizeOfImage;
    slot->entry_point = entryPoint;
    ps_store_str(slot->base_name, PSAPI_MAX_NAME, baseName);
    ps_store_str(slot->full_path, PSAPI_MAX_PATH, fullPath ? fullPath : baseName);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL psapi_set_process_memory(DWORD pid, const PROCESS_MEMORY_COUNTERS_EX *pmc) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_find_proc_by_pid(pid);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!pmc) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    ps_memcpy(&proc->mem, pmc, (DWORD)sizeof(PROCESS_MEMORY_COUNTERS_EX));
    proc->mem.cb = sizeof(PROCESS_MEMORY_COUNTERS_EX2);
    if (proc->mem.PrivateWorkingSetSize == 0) {
        proc->mem.PrivateWorkingSetSize = pmc->PrivateUsage;
    }
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL psapi_register_driver(DWORD baseAddr, LPCSTR baseName, LPCSTR fileName) {
    ps_ensure_init();
    if (baseAddr == 0 || !baseName) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsDriverEntry *slot = ps_find_driver(baseAddr);
    if (!slot) {
        for (DWORD i = 0; i < PSAPI_MAX_DRIVERS; i++) {
            if (!g_state.drivers[i].in_use) {
                slot = &g_state.drivers[i];
                break;
            }
        }
    }
    if (!slot) {
        g_state.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    slot->in_use = 1;
    slot->base_addr = baseAddr;
    ps_store_str(slot->base_name, PSAPI_MAX_NAME, baseName);
    ps_store_str(slot->file_name, PSAPI_MAX_PATH, fileName ? fileName : baseName);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL psapi_register_mapping(DWORD pid, DWORD baseAddr, DWORD size, LPCSTR devicePath) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_find_proc_by_pid(pid);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (size == 0 || !devicePath) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsMappingEntry *slot = NULL;
    for (DWORD i = 0; i < PSAPI_MAX_MAPPINGS; i++) {
        if (proc->mappings[i].in_use && proc->mappings[i].base_addr == baseAddr) {
            slot = &proc->mappings[i];
            break;
        }
    }
    if (!slot) {
        for (DWORD i = 0; i < PSAPI_MAX_MAPPINGS; i++) {
            if (!proc->mappings[i].in_use) {
                slot = &proc->mappings[i];
                proc->mapping_count++;
                break;
            }
        }
    }
    if (!slot) {
        g_state.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    slot->in_use = 1;
    slot->base_addr = baseAddr;
    slot->size = size;
    ps_store_str(slot->device_path, PSAPI_MAX_PATH, devicePath);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL psapi_add_ws_block(DWORD pid,
                                    DWORD virtualPage,
                                    DWORD protection,
                                    DWORD shareCount,
                                    BYTE shared) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_find_proc_by_pid(pid);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (proc->ws_count >= PSAPI_MAX_WS_PAGES) {
        g_state.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    proc->ws_blocks[proc->ws_count].Flags =
        ps_make_ws_block(virtualPage, protection, shareCount, shared);
    proc->ws_count++;
    if (proc->ws_watch_enabled && proc->ws_watch_count < PSAPI_MAX_WS_WATCH) {
        proc->ws_watch[proc->ws_watch_count].FaultingPc = virtualPage << 12;
        proc->ws_watch[proc->ws_watch_count].FaultingVa = virtualPage << 12;
        proc->ws_watch_count++;
    }
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT void psapi_set_system_memory(DWORD physicalTotalPages,
                                         DWORD physicalAvailPages,
                                         DWORD systemCachePages,
                                         DWORD kernelPagedPages,
                                         DWORD kernelNonpagedPages,
                                         DWORD commitLimitPages) {
    ps_ensure_init();
    g_state.phys_total_pages = physicalTotalPages;
    g_state.phys_avail_pages = physicalAvailPages;
    g_state.system_cache_pages = systemCachePages;
    g_state.kernel_paged_pages = kernelPagedPages;
    g_state.kernel_nonpaged_pages = kernelNonpagedPages;
    g_state.commit_limit_pages = commitLimitPages;
    g_state.last_error = ERROR_SUCCESS;
}

/* ---- Standard psapi.dll exports ---- */

WASM_EXPORT BOOL EnumProcesses(DWORD *lpidProcess, DWORD cb, DWORD *lpcbNeeded) {
    ps_ensure_init();
    if (!lpidProcess || !lpcbNeeded) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD max_entries = cb / (DWORD)sizeof(DWORD);
    DWORD written = 0;
    for (DWORD i = 0; i < PSAPI_MAX_PROCESSES && written < max_entries; i++) {
        if (g_state.procs[i].in_use) {
            lpidProcess[written++] = g_state.procs[i].pid;
        }
    }
    /* Per MSDN, EnumProcesses writes bytes returned in lpidProcess. */
    *lpcbNeeded = written * (DWORD)sizeof(DWORD);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL EnumProcessModulesEx(DWORD hProcess,
                                      DWORD *lphModule,
                                      DWORD cb,
                                      DWORD *lpcbNeeded,
                                      DWORD dwFilterFlag) {
    ps_ensure_init();
    if (!lpcbNeeded) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFilterFlag & ~LIST_MODULES_ALL) != 0) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    DWORD max_entries = lphModule ? (cb / (DWORD)sizeof(DWORD)) : 0;
    DWORD total_matching = 0;
    DWORD written = 0;
    for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
        PsModuleEntry *m = &proc->modules[i];
        if (!m->in_use) {
            continue;
        }
        BYTE match = 0;
        if (dwFilterFlag == LIST_MODULES_DEFAULT || dwFilterFlag == LIST_MODULES_ALL) {
            match = 1;
        } else if (dwFilterFlag == LIST_MODULES_32BIT) {
            match = (m->is_64bit == 0) ? 1 : 0;
        } else if (dwFilterFlag == LIST_MODULES_64BIT) {
            match = (m->is_64bit != 0) ? 1 : 0;
        }
        if (!match) {
            continue;
        }
        if (lphModule && written < max_entries) {
            lphModule[written++] = m->base_addr;
        }
        total_matching++;
    }
    /* Per MSDN, EnumProcessModules[Ex] writes total bytes required. */
    *lpcbNeeded = total_matching * (DWORD)sizeof(DWORD);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL EnumProcessModules(DWORD hProcess,
                                    DWORD *lphModule,
                                    DWORD cb,
                                    DWORD *lpcbNeeded) {
    return EnumProcessModulesEx(hProcess, lphModule, cb, lpcbNeeded, LIST_MODULES_DEFAULT);
}

WASM_EXPORT BOOL GetModuleInformation(DWORD hProcess,
                                      DWORD hModule,
                                      MODULEINFO *lpmodinfo,
                                      DWORD cb) {
    ps_ensure_init();
    if (!lpmodinfo) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (cb < (DWORD)sizeof(MODULEINFO)) {
        g_state.last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    PsModuleEntry *mod = ps_find_module(proc, hModule);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return FALSE;
    }
    lpmodinfo->lpBaseOfDll = mod->base_addr;
    lpmodinfo->SizeOfImage = mod->size_of_image;
    lpmodinfo->EntryPoint = mod->entry_point;
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD GetModuleBaseNameA(DWORD hProcess,
                                     DWORD hModule,
                                     LPSTR lpBaseName,
                                     DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    PsModuleEntry *mod = ps_find_module(proc, hModule);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    return ps_write_ansi(lpBaseName, nSize, mod->base_name);
}

WASM_EXPORT DWORD GetModuleBaseNameW(DWORD hProcess,
                                     DWORD hModule,
                                     LPWSTR lpBaseName,
                                     DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    PsModuleEntry *mod = ps_find_module(proc, hModule);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    return ps_write_wide(lpBaseName, nSize, mod->base_name);
}

WASM_EXPORT DWORD GetModuleFileNameExA(DWORD hProcess,
                                       DWORD hModule,
                                       LPSTR lpFilename,
                                       DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    PsModuleEntry *mod = ps_find_module(proc, hModule);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    return ps_write_ansi(lpFilename, nSize, mod->full_path);
}

WASM_EXPORT DWORD GetModuleFileNameExW(DWORD hProcess,
                                       DWORD hModule,
                                       LPWSTR lpFilename,
                                       DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    PsModuleEntry *mod = ps_find_module(proc, hModule);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    return ps_write_wide(lpFilename, nSize, mod->full_path);
}

WASM_EXPORT DWORD GetProcessImageFileNameA(DWORD hProcess,
                                           LPSTR lpImageFileName,
                                           DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    PsModuleEntry *mod = ps_find_module(proc, 0);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    char nt_path[PSAPI_MAX_PATH];
    ps_format_nt_device_path(mod->full_path, nt_path, PSAPI_MAX_PATH);
    return ps_write_ansi(lpImageFileName, nSize, nt_path);
}

WASM_EXPORT DWORD GetProcessImageFileNameW(DWORD hProcess,
                                           LPWSTR lpImageFileName,
                                           DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    PsModuleEntry *mod = ps_find_module(proc, 0);
    if (!mod) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    char nt_path[PSAPI_MAX_PATH];
    ps_format_nt_device_path(mod->full_path, nt_path, PSAPI_MAX_PATH);
    return ps_write_wide(lpImageFileName, nSize, nt_path);
}

WASM_EXPORT BOOL GetProcessMemoryInfo(DWORD hProcess,
                                      PROCESS_MEMORY_COUNTERS *ppsmemCounters,
                                      DWORD cb) {
    ps_ensure_init();
    if (!ppsmemCounters) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (cb < (DWORD)sizeof(PROCESS_MEMORY_COUNTERS)) {
        g_state.last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    DWORD copy_cb = (DWORD)sizeof(PROCESS_MEMORY_COUNTERS);
    if (cb >= (DWORD)sizeof(PROCESS_MEMORY_COUNTERS_EX2)) {
        copy_cb = (DWORD)sizeof(PROCESS_MEMORY_COUNTERS_EX2);
    } else if (cb >= (DWORD)sizeof(PROCESS_MEMORY_COUNTERS_EX)) {
        copy_cb = (DWORD)sizeof(PROCESS_MEMORY_COUNTERS_EX);
    }
    ps_memcpy(ppsmemCounters, &proc->mem, copy_cb);
    ppsmemCounters->cb = copy_cb;
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL GetPerformanceInfo(PERFORMANCE_INFORMATION *pPerformanceInformation,
                                    DWORD cb) {
    ps_ensure_init();
    if (!pPerformanceInformation) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (cb < (DWORD)sizeof(PERFORMANCE_INFORMATION)) {
        g_state.last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    DWORD proc_count = 0;
    DWORD thread_count = 0;
    DWORD handle_count = 0;
    DWORD commit_bytes = 0;
    for (DWORD i = 0; i < PSAPI_MAX_PROCESSES; i++) {
        if (g_state.procs[i].in_use) {
            proc_count++;
            thread_count += g_state.procs[i].thread_count;
            handle_count += g_state.procs[i].handle_count;
            commit_bytes += g_state.procs[i].mem.PrivateUsage;
        }
    }
    DWORD commit_total_pages = (commit_bytes + (PSAPI_PAGE_SIZE - 1u)) / PSAPI_PAGE_SIZE;
    if (commit_total_pages > g_state.commit_peak_pages) {
        g_state.commit_peak_pages = commit_total_pages;
    }
    pPerformanceInformation->cb = (DWORD)sizeof(PERFORMANCE_INFORMATION);
    pPerformanceInformation->CommitTotal = commit_total_pages;
    pPerformanceInformation->CommitLimit = g_state.commit_limit_pages;
    pPerformanceInformation->CommitPeak = g_state.commit_peak_pages;
    pPerformanceInformation->PhysicalTotal = g_state.phys_total_pages;
    pPerformanceInformation->PhysicalAvailable = g_state.phys_avail_pages;
    pPerformanceInformation->SystemCache = g_state.system_cache_pages;
    pPerformanceInformation->KernelTotal = g_state.kernel_paged_pages + g_state.kernel_nonpaged_pages;
    pPerformanceInformation->KernelPaged = g_state.kernel_paged_pages;
    pPerformanceInformation->KernelNonpaged = g_state.kernel_nonpaged_pages;
    pPerformanceInformation->PageSize = PSAPI_PAGE_SIZE;
    pPerformanceInformation->HandleCount = handle_count;
    pPerformanceInformation->ProcessCount = proc_count;
    pPerformanceInformation->ThreadCount = thread_count;
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL EnumDeviceDrivers(DWORD *lpImageBase, DWORD cb, DWORD *lpcbNeeded) {
    ps_ensure_init();
    if (!lpcbNeeded) {
        g_state.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD max_entries = lpImageBase ? (cb / (DWORD)sizeof(DWORD)) : 0;
    DWORD total = 0;
    DWORD written = 0;
    for (DWORD i = 0; i < PSAPI_MAX_DRIVERS; i++) {
        if (!g_state.drivers[i].in_use) {
            continue;
        }
        if (lpImageBase && written < max_entries) {
            lpImageBase[written++] = g_state.drivers[i].base_addr;
        }
        total++;
    }
    *lpcbNeeded = total * (DWORD)sizeof(DWORD);
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD GetDeviceDriverBaseNameA(DWORD ImageBase, LPSTR lpFilename, DWORD nSize) {
    ps_ensure_init();
    PsDriverEntry *drv = ps_find_driver(ImageBase);
    if (!drv) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    return ps_write_ansi(lpFilename, nSize, drv->base_name);
}

WASM_EXPORT DWORD GetDeviceDriverBaseNameW(DWORD ImageBase, LPWSTR lpFilename, DWORD nSize) {
    ps_ensure_init();
    PsDriverEntry *drv = ps_find_driver(ImageBase);
    if (!drv) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    return ps_write_wide(lpFilename, nSize, drv->base_name);
}

WASM_EXPORT DWORD GetDeviceDriverFileNameA(DWORD ImageBase, LPSTR lpFilename, DWORD nSize) {
    ps_ensure_init();
    PsDriverEntry *drv = ps_find_driver(ImageBase);
    if (!drv) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    return ps_write_ansi(lpFilename, nSize, drv->file_name);
}

WASM_EXPORT DWORD GetDeviceDriverFileNameW(DWORD ImageBase, LPWSTR lpFilename, DWORD nSize) {
    ps_ensure_init();
    PsDriverEntry *drv = ps_find_driver(ImageBase);
    if (!drv) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    return ps_write_wide(lpFilename, nSize, drv->file_name);
}

static BOOL ps_lookup_mapped_path(PsProcessEntry *proc, DWORD lpv, char *out, DWORD out_cap) {
    for (DWORD i = 0; i < PSAPI_MAX_MAPPINGS; i++) {
        PsMappingEntry *mp = &proc->mappings[i];
        if (!mp->in_use) {
            continue;
        }
        if (lpv >= mp->base_addr && (lpv - mp->base_addr) < mp->size) {
            ps_store_str(out, out_cap, mp->device_path);
            return TRUE;
        }
    }
    for (DWORD i = 0; i < PSAPI_MAX_MODULES; i++) {
        PsModuleEntry *m = &proc->modules[i];
        if (!m->in_use) {
            continue;
        }
        if (lpv >= m->base_addr && (lpv - m->base_addr) < m->size_of_image) {
            ps_format_nt_device_path(m->full_path, out, out_cap);
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT DWORD GetMappedFileNameA(DWORD hProcess,
                                     DWORD lpv,
                                     LPSTR lpFilename,
                                     DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    char path[PSAPI_MAX_PATH];
    if (!ps_lookup_mapped_path(proc, lpv, path, PSAPI_MAX_PATH)) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    return ps_write_ansi(lpFilename, nSize, path);
}

WASM_EXPORT DWORD GetMappedFileNameW(DWORD hProcess,
                                     DWORD lpv,
                                     LPWSTR lpFilename,
                                     DWORD nSize) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    char path[PSAPI_MAX_PATH];
    if (!ps_lookup_mapped_path(proc, lpv, path, PSAPI_MAX_PATH)) {
        g_state.last_error = ERROR_MOD_NOT_FOUND;
        return 0;
    }
    return ps_write_wide(lpFilename, nSize, path);
}

WASM_EXPORT BOOL QueryWorkingSet(DWORD hProcess, void *pv, DWORD cb) {
    ps_ensure_init();
    if (!pv || cb < (DWORD)sizeof(ULONG_PTR)) {
        g_state.last_error = pv ? ERROR_BAD_LENGTH : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    PSAPI_WORKING_SET_INFORMATION *info = (PSAPI_WORKING_SET_INFORMATION *)pv;
    DWORD needed = (DWORD)sizeof(ULONG_PTR) + proc->ws_count * (DWORD)sizeof(PSAPI_WORKING_SET_BLOCK);
    DWORD max_blocks = (cb - (DWORD)sizeof(ULONG_PTR)) / (DWORD)sizeof(PSAPI_WORKING_SET_BLOCK);
    DWORD copy_count = (proc->ws_count < max_blocks) ? proc->ws_count : max_blocks;
    info->NumberOfEntries = proc->ws_count;
    for (DWORD i = 0; i < copy_count; i++) {
        info->WorkingSetInfo[i] = proc->ws_blocks[i];
    }
    if (cb < needed) {
        g_state.last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL QueryWorkingSetEx(DWORD hProcess, void *pv, DWORD cb) {
    ps_ensure_init();
    if (!pv || cb < (DWORD)sizeof(PSAPI_WORKING_SET_EX_INFORMATION)) {
        g_state.last_error = pv ? ERROR_BAD_LENGTH : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    DWORD count = cb / (DWORD)sizeof(PSAPI_WORKING_SET_EX_INFORMATION);
    PSAPI_WORKING_SET_EX_INFORMATION *arr = (PSAPI_WORKING_SET_EX_INFORMATION *)pv;
    for (DWORD i = 0; i < count; i++) {
        DWORD page = arr[i].VirtualAddress >> 12;
        DWORD attr = 0;
        for (DWORD j = 0; j < proc->ws_count; j++) {
            DWORD b_page = (proc->ws_blocks[j].Flags >> 12) & 0x000FFFFFu;
            if (b_page == page) {
                attr = ps_make_ws_ex_attr(proc->ws_blocks[j].Flags);
                break;
            }
        }
        arr[i].VirtualAttributes = attr;
    }
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL EmptyWorkingSet(DWORD hProcess) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    proc->ws_count = 0;
    proc->mem.WorkingSetSize = 0;
    proc->mem.PrivateWorkingSetSize = 0;
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL InitializeProcessForWsWatch(DWORD hProcess) {
    ps_ensure_init();
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    proc->ws_watch_enabled = 1;
    proc->ws_watch_count = 0;
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL GetWsChanges(DWORD hProcess,
                              PSAPI_WS_WATCH_INFORMATION *lpWatchInfo,
                              DWORD cb) {
    ps_ensure_init();
    if (!lpWatchInfo || cb < (DWORD)sizeof(PSAPI_WS_WATCH_INFORMATION)) {
        g_state.last_error = lpWatchInfo ? ERROR_INSUFFICIENT_BUFFER : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    PsProcessEntry *proc = ps_resolve_proc(hProcess);
    if (!proc) {
        g_state.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (proc->ws_watch_count == 0) {
        g_state.last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    DWORD max_entries = cb / (DWORD)sizeof(PSAPI_WS_WATCH_INFORMATION);
    DWORD copy_count = (proc->ws_watch_count < max_entries) ? proc->ws_watch_count : max_entries;
    for (DWORD i = 0; i < copy_count; i++) {
        lpWatchInfo[i] = proc->ws_watch[i];
    }
    if (copy_count < max_entries) {
        lpWatchInfo[copy_count].FaultingPc = 0;
        lpWatchInfo[copy_count].FaultingVa = 0;
    }
    proc->ws_watch_count = 0;
    g_state.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD psapi_enum_page_files_count(void) {
    ps_ensure_init();
    DWORD count = 0;
    for (DWORD i = 0; i < PSAPI_MAX_PAGEFILES; i++) {
        if (g_state.pagefiles[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT BOOL psapi_get_page_file_info_a(DWORD index,
                                            ENUM_PAGE_FILE_INFORMATION *out,
                                            LPSTR nameBuf,
                                            DWORD nameCap) {
    ps_ensure_init();
    DWORD seen = 0;
    for (DWORD i = 0; i < PSAPI_MAX_PAGEFILES; i++) {
        if (!g_state.pagefiles[i].in_use) {
            continue;
        }
        if (seen == index) {
            if (out) {
                out->cb = (DWORD)sizeof(ENUM_PAGE_FILE_INFORMATION);
                out->Reserved = 0;
                out->TotalSize = g_state.pagefiles[i].total_size_pages;
                out->TotalInUse = g_state.pagefiles[i].total_in_use_pages;
                out->PeakUsage = g_state.pagefiles[i].peak_usage_pages;
            }
            if (nameBuf && nameCap > 0) {
                ps_write_ansi(nameBuf, nameCap, g_state.pagefiles[i].file_name);
            }
            g_state.last_error = ERROR_SUCCESS;
            return TRUE;
        }
        seen++;
    }
    g_state.last_error = ERROR_NO_MORE_ITEMS;
    return FALSE;
}

WASM_EXPORT BOOL psapi_get_page_file_info_w(DWORD index,
                                            ENUM_PAGE_FILE_INFORMATION *out,
                                            LPWSTR nameBuf,
                                            DWORD nameCap) {
    ps_ensure_init();
    DWORD seen = 0;
    for (DWORD i = 0; i < PSAPI_MAX_PAGEFILES; i++) {
        if (!g_state.pagefiles[i].in_use) {
            continue;
        }
        if (seen == index) {
            if (out) {
                out->cb = (DWORD)sizeof(ENUM_PAGE_FILE_INFORMATION);
                out->Reserved = 0;
                out->TotalSize = g_state.pagefiles[i].total_size_pages;
                out->TotalInUse = g_state.pagefiles[i].total_in_use_pages;
                out->PeakUsage = g_state.pagefiles[i].peak_usage_pages;
            }
            if (nameBuf && nameCap > 0) {
                ps_write_wide(nameBuf, nameCap, g_state.pagefiles[i].file_name);
            }
            g_state.last_error = ERROR_SUCCESS;
            return TRUE;
        }
        seen++;
    }
    g_state.last_error = ERROR_NO_MORE_ITEMS;
    return FALSE;
}
