/*
 * Modern Windows cfgmgr32.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Configuration Manager SDK contracts:
 *       cfgmgr32.h (DEVINST, HMACHINE, CONFIGRET, CR_*, CM_LOCATE_DEVNODE_*,
 *                   CM_GETIDLIST_FILTER_*, CM_DRP_*, CM_REENUMERATE_*,
 *                   CM_CREATE_DEVNODE_*, CM_SETUP_DEVNODE_*, CM_PROB_*,
 *                   CM_GLOBAL_STATE_*, CM_Locate_DevNodeA/W, CM_Get_Parent,
 *                   CM_Get_Child, CM_Get_Sibling, CM_Get_Depth,
 *                   CM_Get_Device_ID_Size, CM_Get_Device_IDA/W,
 *                   CM_Get_Device_ID_List_SizeA/W, CM_Get_Device_ID_ListA/W,
 *                   CM_Get_DevNode_Status, CM_Set_DevNode_Problem,
 *                   CM_Enable_DevNode, CM_Disable_DevNode,
 *                   CM_Reenumerate_DevNode, CM_Setup_DevNode,
 *                   CM_Get_DevNode_Registry_PropertyA/W,
 *                   CM_Set_DevNode_Registry_PropertyA/W,
 *                   CM_Create_DevNodeA/W, CM_Uninstall_DevNode,
 *                   CM_Get_Global_State, CM_Get_Version,
 *                   CM_Is_Version_Available, CM_MapCrToWin32Err,
 *                   CM_Connect_MachineA/W, CM_Disconnect_Machine,
 *                   CM_Get_HW_Prof_FlagsA/W, CM_Set_HW_Prof_FlagsA/W,
 *                   and _Ex variants)
 *       cfg.h      (DN_* device node status flags, CM_PROB_* problem codes)
 *       winerror.h (ERROR_SUCCESS, ERROR_NOT_ENOUGH_MEMORY,
 *                   ERROR_INVALID_USER_BUFFER, ERROR_INVALID_PARAMETER,
 *                   ERROR_INVALID_DATA, ERROR_INSUFFICIENT_BUFFER,
 *                   ERROR_ACCESS_DENIED, ERROR_NO_MORE_ITEMS,
 *                   ERROR_NOT_FOUND, ERROR_GEN_FAILURE,
 *                   ERROR_CALL_NOT_IMPLEMENTED)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/boot_runtimes/cfgmgr_propsys_urlmon.rs
 *       rust/crates/vibe-win/src/wmi_pnp_diag_dlls/pnp_setup_newdev.rs
 *       src/nt/x86hle/coverageSetupapi.ts
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / Configuration Manager types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint16_t WCHAR;
typedef uint32_t CONFIGRET;
typedef uint32_t DEVINST;
typedef uint32_t HMACHINE;
typedef uint32_t REGDISPOSITION;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Configuration Manager return codes (cfgmgr32.h) ---- */

#define CR_SUCCESS                      0x00000000u
#define CR_DEFAULT                      0x00000001u
#define CR_OUT_OF_MEMORY                0x00000002u
#define CR_INVALID_POINTER              0x00000003u
#define CR_INVALID_FLAG                 0x00000004u
#define CR_INVALID_DEVNODE              0x00000005u
#define CR_INVALID_DEVINST              CR_INVALID_DEVNODE
#define CR_INVALID_RES_DES              0x00000006u
#define CR_INVALID_LOG_CONF             0x00000007u
#define CR_NO_SUCH_DEVNODE              0x0000000Du
#define CR_NO_SUCH_DEVINST              CR_NO_SUCH_DEVNODE
#define CR_NO_MORE_LOG_CONF             0x0000000Eu
#define CR_NO_MORE_RES_DES              0x0000000Fu
#define CR_ALREADY_SUCH_DEVNODE         0x00000010u
#define CR_FAILURE                      0x00000013u
#define CR_BUFFER_SMALL                 0x0000001Au
#define CR_INVALID_DEVICE_ID            0x0000001Eu
#define CR_INVALID_DATA                 0x0000001Fu
#define CR_NO_MORE_HW_PROFILES          0x00000023u
#define CR_NO_SUCH_VALUE                0x00000025u
#define CR_NOT_DISABLEABLE              0x0000002Eu
#define CR_INVALID_MACHINENAME          0x00000030u
#define CR_MACHINE_UNAVAILABLE          0x00000031u
#define CR_ACCESS_DENIED                0x00000033u
#define CR_CALL_NOT_IMPLEMENTED         0x00000034u
#define CR_INVALID_PROPERTY             0x00000035u

/* ---- Win32 error codes for CM_MapCrToWin32Err (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_ACCESS_DENIED             5u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_DATA              13u
#define ERROR_OUTOFMEMORY               14u
#define ERROR_GEN_FAILURE               31u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_CALL_NOT_IMPLEMENTED      120u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_NO_MORE_ITEMS             259u
#define ERROR_NOT_FOUND                 1168u
#define ERROR_INVALID_USER_BUFFER       1784u

/* ---- DevNode status flags (cfg.h) ---- */

#define DN_ROOT_ENUMERATED              0x00000001u
#define DN_DRIVER_LOADED                0x00000002u
#define DN_ENUM_LOADED                  0x00000004u
#define DN_STARTED                      0x00000008u
#define DN_MANUAL                       0x00000010u
#define DN_NEED_TO_ENUM                 0x00000020u
#define DN_HAS_PROBLEM                  0x00000400u
#define DN_DISABLEABLE                  0x00002000u
#define DN_REMOVABLE                    0x00004000u
#define DN_PRIVATE_PROBLEM              0x00008000u
#define DN_NT_ENUMERATOR                0x01000000u
#define DN_NT_DRIVER                    0x02000000u

/* ---- Problem codes (cfg.h) ---- */

#define CM_PROB_NONE                    0x00000000u
#define CM_PROB_NOT_CONFIGURED          0x00000001u
#define CM_PROB_FAILED_START            0x0000000Au
#define CM_PROB_DISABLED                0x00000016u
#define CM_PROB_FAILED_INSTALL          0x0000001Cu

/* ---- Locate / Create / Reenumerate / Setup flags (cfgmgr32.h) ---- */

#define CM_LOCATE_DEVNODE_NORMAL        0x00000000u
#define CM_LOCATE_DEVNODE_PHANTOM       0x00000001u
#define CM_LOCATE_DEVNODE_CANCELREMOVE  0x00000002u
#define CM_LOCATE_DEVNODE_NOVALIDATION  0x00000004u
#define CM_LOCATE_DEVNODE_BITS          0x00000007u

#define CM_CREATE_DEVNODE_NORMAL        0x00000000u
#define CM_CREATE_DEVNODE_NO_WAIT_INSTALL 0x00000001u
#define CM_CREATE_DEVNODE_PHANTOM       0x00000002u
#define CM_CREATE_DEVNODE_GENERATE_ID   0x00000004u
#define CM_CREATE_DEVNODE_DO_NOT_INSTALL 0x00000008u
#define CM_CREATE_DEVNODE_BITS          0x0000000Fu

#define CM_REENUMERATE_NORMAL           0x00000000u
#define CM_REENUMERATE_SYNCHRONOUS      0x00000001u
#define CM_REENUMERATE_RETRY_INSTALLATION 0x00000002u
#define CM_REENUMERATE_ASYNCHRONOUS     0x00000004u
#define CM_REENUMERATE_BITS             0x00000007u

#define CM_SETUP_DEVNODE_READY          0x00000000u
#define CM_SETUP_DEVINST_READY          CM_SETUP_DEVNODE_READY
#define CM_SETUP_DOWNLOAD               0x00000001u
#define CM_SETUP_WRITE_LOG_CONFS        0x00000002u
#define CM_SETUP_PROP_CHANGE            0x00000003u
#define CM_SETUP_DEVNODE_RESET          0x00000004u
#define CM_SETUP_BITS                   0x00000007u

#define CM_DISABLE_POLITE               0x00000000u
#define CM_DISABLE_ABSOLUTE             0x00000001u
#define CM_DISABLE_HARDWARE             0x00000002u
#define CM_DISABLE_UI_NOT_OK            0x00000004u
#define CM_DISABLE_BITS                 0x00000007u

/* ---- Device ID List filter flags (cfgmgr32.h) ---- */

#define CM_GETIDLIST_FILTER_NONE        0x00000000u
#define CM_GETIDLIST_FILTER_ENUMERATOR  0x00000001u
#define CM_GETIDLIST_FILTER_SERVICE     0x00000002u
#define CM_GETIDLIST_FILTER_EJECTRELATIONS   0x00000004u
#define CM_GETIDLIST_FILTER_REMOVALRELATIONS 0x00000008u
#define CM_GETIDLIST_FILTER_POWERRELATIONS   0x00000010u
#define CM_GETIDLIST_FILTER_BUSRELATIONS     0x00000020u
#define CM_GETIDLIST_FILTER_PRESENT     0x00000100u
#define CM_GETIDLIST_FILTER_CLASS       0x00000200u
#define CM_GETIDLIST_FILTER_BITS        0x000003FFu

/* ---- Global state flags (cfgmgr32.h) ---- */

#define CM_GLOBAL_STATE_CAN_DO_UI       0x00000001u
#define CM_GLOBAL_STATE_ON_BIG_STACK    0x00000002u
#define CM_GLOBAL_STATE_SERVICES_AVAILABLE 0x00000004u
#define CM_GLOBAL_STATE_SHUTTING_DOWN   0x00000008u
#define CM_GLOBAL_STATE_DETECTION_PENDING 0x00000010u

/* ---- Registry types (winnt.h) ---- */

#define REG_NONE                        0u
#define REG_SZ                          1u
#define REG_EXPAND_SZ                   2u
#define REG_BINARY                      3u
#define REG_DWORD                       4u
#define REG_MULTI_SZ                    7u

/* ---- CM_DRP_* registry property IDs (cfgmgr32.h: SPDRP_* + 1) ---- */

#define CM_DRP_DEVICEDESC               0x00000001u
#define CM_DRP_HARDWAREID               0x00000002u
#define CM_DRP_COMPATIBLEIDS            0x00000003u
#define CM_DRP_UNUSED0                  0x00000004u
#define CM_DRP_SERVICE                  0x00000005u
#define CM_DRP_UNUSED1                  0x00000006u
#define CM_DRP_UNUSED2                  0x00000007u
#define CM_DRP_CLASS                    0x00000008u
#define CM_DRP_CLASSGUID                0x00000009u
#define CM_DRP_DRIVER                   0x0000000Au
#define CM_DRP_CONFIGFLAGS              0x0000000Bu
#define CM_DRP_MFG                      0x0000000Cu
#define CM_DRP_FRIENDLYNAME             0x0000000Du
#define CM_DRP_LOCATION_INFORMATION     0x0000000Eu
#define CM_DRP_PHYSICAL_DEVICE_OBJECT_NAME 0x0000000Fu
#define CM_DRP_CAPABILITIES             0x00000010u
#define CM_DRP_ENUMERATOR_NAME          0x00000017u
#define CM_DRP_MAX                      0x00000024u

/* ---- Version & capacities ---- */

#define CM_API_VERSION                  0x0400u
#define MAX_DEVICE_ID_LEN               200u
#define MAX_DEVNODES                    64u
#define MAX_ENUMERATOR_LEN              32u
#define MAX_CLASS_GUID_LEN              40u
#define MAX_CUSTOM_PROPS                12u
#define MAX_PROP_VALUE_BYTES            256u
#define MAX_HW_PROF_ENTRIES             32u
#define SCRATCH_SIZE                    8192u

/* ---- Data structures ---- */

typedef struct {
    DWORD prop_id;
    DWORD reg_type;
    DWORD len;
    BYTE  data[MAX_PROP_VALUE_BYTES];
    BOOL  used;
} CM_PROP_ENTRY;

typedef struct {
    BOOL  used;
    BOOL  present;
    BOOL  is_root;
    DEVINST handle;
    DEVINST parent;
    DEVINST first_child;
    DEVINST next_sibling;
    DWORD status;
    DWORD problem;
    DWORD reenum_count;
    char  instance_id[MAX_DEVICE_ID_LEN];
    char  enumerator[MAX_ENUMERATOR_LEN];
    char  class_guid[MAX_CLASS_GUID_LEN];
    CM_PROP_ENTRY props[MAX_CUSTOM_PROPS];
} CM_DEVNODE;

typedef struct {
    BOOL  used;
    DWORD profile_id;
    DWORD flags;
    char  device_id[MAX_DEVICE_ID_LEN];
} CM_HW_PROF_ENTRY;

/* ---- Static pools ---- */

static BOOL g_initialized = FALSE;
static CM_DEVNODE g_nodes[MAX_DEVNODES];
static DEVINST g_root_handle = 1u;
static DWORD g_next_handle = 1u;
static DWORD g_next_gen_id = 1u;
static HMACHINE g_local_machine = 0x434D4C31u; /* 'CML1' */
static CM_HW_PROF_ENTRY g_hw_prof[MAX_HW_PROF_ENTRIES];
static BYTE g_scratch[SCRATCH_SIZE];

/* ---- Freestanding helpers ---- */

static void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0) {
        *p++ = 0;
        n--;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0) {
        *d++ = *s++;
        n--;
    }
}

static size_t cstr_len(const char *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static BYTE ascii_upper(BYTE c) {
    if (c >= 'a' && c <= 'z') return (BYTE)(c - ('a' - 'A'));
    return c;
}

static BOOL cstr_eq_ci(const char *a, const char *b) {
    if (!a || !b) return FALSE;
    while (*a && *b) {
        if (ascii_upper((BYTE)*a) != ascii_upper((BYTE)*b)) return FALSE;
        a++;
        b++;
    }
    return (*a == '\0' && *b == '\0');
}

static void cstr_copy_cap(char *dst, size_t cap, const char *src) {
    size_t i = 0;
    if (!dst || cap == 0) return;
    if (src) {
        while (i + 1u < cap && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static BOOL wstr_to_ascii(const WCHAR *src, char *dst, size_t cap) {
    size_t i = 0;
    if (!dst || cap == 0) return FALSE;
    if (!src) {
        dst[0] = '\0';
        return TRUE;
    }
    while (src[i] != 0) {
        if (i + 1u >= cap) {
            dst[i] = '\0';
            return FALSE;
        }
        dst[i] = (src[i] < 0x80u) ? (char)src[i] : '?';
        i++;
    }
    dst[i] = '\0';
    return TRUE;
}

static void ascii_to_wstr(const char *src, WCHAR *dst, size_t max_chars) {
    size_t i = 0;
    if (!dst || max_chars == 0) return;
    if (src) {
        while (i + 1u < max_chars && src[i] != '\0') {
            dst[i] = (WCHAR)(BYTE)src[i];
            i++;
        }
    }
    dst[i] = 0;
}

static DWORD multi_sz_bytes_a(const BYTE *buf, DWORD max_len) {
    DWORD i = 0;
    if (!buf || max_len == 0) return 0;
    while (i < max_len) {
        if (buf[i] == 0) {
            if (i == 0) return (max_len >= 2u && buf[1] == 0) ? 2u : 1u;
            if (i + 1u < max_len && buf[i + 1u] == 0) return i + 2u;
        }
        i++;
    }
    return max_len;
}

static DWORD write_u32_bytes(BYTE *dst, DWORD val) {
    dst[0] = (BYTE)(val & 0xFFu);
    dst[1] = (BYTE)((val >> 8) & 0xFFu);
    dst[2] = (BYTE)((val >> 16) & 0xFFu);
    dst[3] = (BYTE)((val >> 24) & 0xFFu);
    return 4u;
}

static BOOL is_valid_instance_id(const char *id) {
    size_t len;
    size_t i;
    if (!id) return FALSE;
    len = cstr_len(id);
    if (len == 0 || len >= MAX_DEVICE_ID_LEN) return FALSE;
    for (i = 0; i < len; i++) {
        BYTE c = (BYTE)id[i];
        if (c < 0x20u || c == 0x7Fu) return FALSE;
    }
    return TRUE;
}

static void extract_enumerator(const char *instance_id, char *out, size_t cap) {
    size_t i = 0;
    if (!out || cap == 0) return;
    if (!instance_id) {
        out[0] = '\0';
        return;
    }
    while (i + 1u < cap && instance_id[i] != '\0' && instance_id[i] != '\\') {
        out[i] = (char)ascii_upper((BYTE)instance_id[i]);
        i++;
    }
    out[i] = '\0';
}

/* ---- Internal node lookup & property helpers ---- */

static CM_DEVNODE *find_node(DEVINST dn) {
    DWORD i;
    if (dn == 0) return NULL;
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (g_nodes[i].used && g_nodes[i].handle == dn) {
            return &g_nodes[i];
        }
    }
    return NULL;
}

static CM_DEVNODE *find_node_by_id(const char *id) {
    DWORD i;
    if (!id) return NULL;
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (g_nodes[i].used && cstr_eq_ci(g_nodes[i].instance_id, id)) {
            return &g_nodes[i];
        }
    }
    return NULL;
}

static CM_PROP_ENTRY *find_prop(CM_DEVNODE *node, DWORD prop_id) {
    DWORD i;
    if (!node) return NULL;
    for (i = 0; i < MAX_CUSTOM_PROPS; i++) {
        if (node->props[i].used && node->props[i].prop_id == prop_id) {
            return &node->props[i];
        }
    }
    return NULL;
}

static BOOL set_node_prop_raw(CM_DEVNODE *node, DWORD prop_id, DWORD reg_type,
                              const void *data, DWORD len) {
    CM_PROP_ENTRY *slot = find_prop(node, prop_id);
    DWORD i;
    if (!node) return FALSE;
    if (!data || len == 0) {
        if (slot) mem_zero(slot, sizeof(*slot));
        return TRUE;
    }
    if (len > MAX_PROP_VALUE_BYTES) return FALSE;
    if (!slot) {
        for (i = 0; i < MAX_CUSTOM_PROPS; i++) {
            if (!node->props[i].used) {
                slot = &node->props[i];
                break;
            }
        }
    }
    if (!slot) return FALSE;
    slot->used = TRUE;
    slot->prop_id = prop_id;
    slot->reg_type = reg_type;
    slot->len = len;
    mem_copy(slot->data, data, len);
    return TRUE;
}

static void set_node_prop_sz(CM_DEVNODE *node, DWORD prop_id, const char *s) {
    DWORD len;
    if (!node || !s) return;
    len = (DWORD)cstr_len(s) + 1u;
    set_node_prop_raw(node, prop_id, REG_SZ, s, len);
}

static void set_node_prop_multisz_1(CM_DEVNODE *node, DWORD prop_id, const char *s1) {
    BYTE tmp[MAX_PROP_VALUE_BYTES];
    size_t l1 = cstr_len(s1);
    if (l1 + 2u > MAX_PROP_VALUE_BYTES) return;
    mem_copy(tmp, s1, l1);
    tmp[l1] = 0;
    tmp[l1 + 1u] = 0;
    set_node_prop_raw(node, prop_id, REG_MULTI_SZ, tmp, (DWORD)(l1 + 2u));
}

static void set_node_prop_multisz_2(CM_DEVNODE *node, DWORD prop_id,
                                    const char *s1, const char *s2) {
    BYTE tmp[MAX_PROP_VALUE_BYTES];
    size_t l1 = cstr_len(s1);
    size_t l2 = cstr_len(s2);
    if (l1 + l2 + 3u > MAX_PROP_VALUE_BYTES) return;
    mem_copy(tmp, s1, l1);
    tmp[l1] = 0;
    mem_copy(tmp + l1 + 1u, s2, l2);
    tmp[l1 + 1u + l2] = 0;
    tmp[l1 + 2u + l2] = 0;
    set_node_prop_raw(node, prop_id, REG_MULTI_SZ, tmp, (DWORD)(l1 + l2 + 3u));
}

static void set_node_prop_dword(CM_DEVNODE *node, DWORD prop_id, DWORD val) {
    BYTE tmp[4];
    write_u32_bytes(tmp, val);
    set_node_prop_raw(node, prop_id, REG_DWORD, tmp, 4u);
}

static CM_DEVNODE *alloc_node(DEVINST parent_handle, const char *instance_id,
                              const char *enumerator, const char *desc,
                              const char *class_name, const char *class_guid,
                              const char *service, const char *mfg,
                              const char *hw1, const char *hw2,
                              DWORD status, BOOL is_root) {
    DWORD i;
    CM_DEVNODE *node = NULL;
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (!g_nodes[i].used) {
            node = &g_nodes[i];
            break;
        }
    }
    if (!node) return NULL;
    mem_zero(node, sizeof(*node));
    node->used = TRUE;
    node->present = TRUE;
    node->is_root = is_root;
    node->handle = g_next_handle++;
    node->parent = parent_handle;
    node->status = status;
    node->problem = CM_PROB_NONE;
    cstr_copy_cap(node->instance_id, MAX_DEVICE_ID_LEN, instance_id);
    if (enumerator && enumerator[0] != '\0') {
        cstr_copy_cap(node->enumerator, MAX_ENUMERATOR_LEN, enumerator);
    } else {
        extract_enumerator(instance_id, node->enumerator, MAX_ENUMERATOR_LEN);
    }
    cstr_copy_cap(node->class_guid, MAX_CLASS_GUID_LEN, class_guid ? class_guid : "");

    if (parent_handle != 0) {
        CM_DEVNODE *p = find_node(parent_handle);
        if (p) {
            if (p->first_child == 0) {
                p->first_child = node->handle;
            } else {
                CM_DEVNODE *sib = find_node(p->first_child);
                while (sib && sib->next_sibling != 0) {
                    sib = find_node(sib->next_sibling);
                }
                if (sib) sib->next_sibling = node->handle;
            }
        }
    }

    if (desc && desc[0] != '\0') {
        set_node_prop_sz(node, CM_DRP_DEVICEDESC, desc);
        set_node_prop_sz(node, CM_DRP_FRIENDLYNAME, desc);
    }
    if (hw1 && hw1[0] != '\0') {
        if (hw2 && hw2[0] != '\0') {
            set_node_prop_multisz_2(node, CM_DRP_HARDWAREID, hw1, hw2);
        } else {
            set_node_prop_multisz_1(node, CM_DRP_HARDWAREID, hw1);
        }
    }
    if (service && service[0] != '\0') {
        set_node_prop_sz(node, CM_DRP_SERVICE, service);
    }
    if (class_name && class_name[0] != '\0') {
        set_node_prop_sz(node, CM_DRP_CLASS, class_name);
    }
    if (class_guid && class_guid[0] != '\0') {
        set_node_prop_sz(node, CM_DRP_CLASSGUID, class_guid);
    }
    if (mfg && mfg[0] != '\0') {
        set_node_prop_sz(node, CM_DRP_MFG, mfg);
    }
    if (node->enumerator[0] != '\0') {
        set_node_prop_sz(node, CM_DRP_ENUMERATOR_NAME, node->enumerator);
    }
    set_node_prop_dword(node, CM_DRP_CONFIGFLAGS, 0u);
    return node;
}

static void init_default_tree(void) {
    CM_DEVNODE *root;
    CM_DEVNODE *acpi_hal;
    DWORD started = DN_DRIVER_LOADED | DN_STARTED | DN_NT_ENUMERATOR |
                    DN_NT_DRIVER | DN_DISABLEABLE;

    mem_zero(g_nodes, sizeof(g_nodes));
    mem_zero(g_hw_prof, sizeof(g_hw_prof));
    g_next_handle = 1u;
    g_next_gen_id = 1u;

    root = alloc_node(
        0u,
        "HTREE\\ROOT\\0",
        "HTREE",
        "Root Device",
        "System",
        "{4D36E97D-E325-11CE-BFC1-08002BE10318}",
        "",
        "Microsoft",
        "HTREE\\ROOT\\0",
        NULL,
        DN_ROOT_ENUMERATED | DN_STARTED | DN_NT_ENUMERATOR,
        TRUE
    );
    g_root_handle = root ? root->handle : 1u;

    acpi_hal = alloc_node(
        g_root_handle,
        "ROOT\\ACPI_HAL\\0000",
        "ACPI_HAL",
        "ACPI x64-based PC",
        "Computer",
        "{4D36E97D-E325-11CE-BFC1-08002BE10318}",
        "acpi",
        "(Standard computers)",
        "acpiapic",
        "ROOT\\ACPI_HAL",
        DN_ROOT_ENUMERATED | DN_DRIVER_LOADED | DN_ENUM_LOADED | DN_STARTED | DN_NT_DRIVER,
        FALSE
    );

    if (acpi_hal) {
        alloc_node(
            acpi_hal->handle,
            "PCI\\VEN_80EE&DEV_BEEF\\0",
            "PCI",
            "VirtualBox Graphics Adapter (WDDM)",
            "Display",
            "{4D36E968-E325-11CE-BFC1-08002BE10318}",
            "VBoxWddm",
            "Oracle Corporation",
            "PCI\\VEN_80EE&DEV_BEEF&SUBSYS_00000000&REV_00",
            "PCI\\VEN_80EE&DEV_BEEF",
            started,
            FALSE
        );
        alloc_node(
            acpi_hal->handle,
            "PCI\\VEN_80EE&DEV_CAFE\\0",
            "PCI",
            "VirtualBox Device (VMMDev)",
            "System",
            "{4D36E97D-E325-11CE-BFC1-08002BE10318}",
            "VBoxGuest",
            "Oracle Corporation",
            "PCI\\VEN_80EE&DEV_CAFE&SUBSYS_00000000&REV_00",
            "PCI\\VEN_80EE&DEV_CAFE",
            started,
            FALSE
        );
        alloc_node(
            acpi_hal->handle,
            "PCI\\VEN_8086&DEV_7111\\0",
            "PCI",
            "Intel(R) 82371AB/EB PCI Bus Master IDE Controller",
            "hdc",
            "{4D36E96A-E325-11CE-BFC1-08002BE10318}",
            "intelide",
            "Intel",
            "PCI\\VEN_8086&DEV_7111&SUBSYS_00000000&REV_01",
            "PCI\\VEN_8086&DEV_7111",
            started,
            FALSE
        );
        alloc_node(
            acpi_hal->handle,
            "USB\\VID_0627&PID_0001\\0",
            "USB",
            "USB Input Device (QEMU/vibeOS Tablet)",
            "HIDClass",
            "{745A17A0-74D3-11D0-B6FE-00A0C90F57DA}",
            "HidUsb",
            "(Standard system devices)",
            "USB\\VID_0627&PID_0001&REV_0000",
            "USB\\VID_0627&PID_0001",
            started,
            FALSE
        );
        alloc_node(
            acpi_hal->handle,
            "ACPI\\PNP0303\\0",
            "ACPI",
            "Standard PS/2 Keyboard",
            "Keyboard",
            "{4D36E96B-E325-11CE-BFC1-08002BE10318}",
            "i8042prt",
            "(Standard keyboards)",
            "ACPI\\PNP0303",
            "*PNP0303",
            started,
            FALSE
        );
        alloc_node(
            acpi_hal->handle,
            "ACPI\\PNP0F13\\0",
            "ACPI",
            "PS/2 Compatible Mouse",
            "Mouse",
            "{4D36E96F-E325-11CE-BFC1-08002BE10318}",
            "i8042prt",
            "Microsoft",
            "ACPI\\PNP0F13",
            "*PNP0F13",
            started,
            FALSE
        );
    }

    g_initialized = TRUE;
}

static void ensure_init(void) {
    if (!g_initialized) {
        init_default_tree();
    }
}

static BOOL check_machine(HMACHINE hMachine) {
    return (hMachine == 0u || hMachine == g_local_machine);
}

static BOOL is_text_reg_type(DWORD reg_type) {
    return (reg_type == REG_SZ || reg_type == REG_EXPAND_SZ || reg_type == REG_MULTI_SZ);
}

static BOOL prop_matches_service(const CM_DEVNODE *node, const char *service) {
    DWORD i;
    if (!node || !service || service[0] == '\0') return FALSE;
    for (i = 0; i < MAX_CUSTOM_PROPS; i++) {
        if (node->props[i].used && node->props[i].prop_id == CM_DRP_SERVICE) {
            return cstr_eq_ci((const char *)node->props[i].data, service);
        }
    }
    return FALSE;
}

static BOOL node_matches_idlist_filter(const CM_DEVNODE *node, const char *filter, DWORD flags) {
    if (!node || !node->used) return FALSE;
    if ((flags & CM_GETIDLIST_FILTER_PRESENT) != 0 && !node->present) return FALSE;
    if ((flags & CM_GETIDLIST_FILTER_ENUMERATOR) != 0) {
        if (filter && filter[0] != '\0') {
            if (!cstr_eq_ci(node->enumerator, filter)) return FALSE;
        }
    }
    if ((flags & CM_GETIDLIST_FILTER_SERVICE) != 0) {
        if (!filter || filter[0] == '\0') return FALSE;
        if (!prop_matches_service(node, filter)) return FALSE;
    }
    if ((flags & CM_GETIDLIST_FILTER_CLASS) != 0) {
        if (!filter || filter[0] == '\0') return FALSE;
        if (!cstr_eq_ci(node->class_guid, filter)) return FALSE;
    }
    if ((flags & CM_GETIDLIST_FILTER_BUSRELATIONS) != 0) {
        if (!filter || filter[0] == '\0') return FALSE;
        CM_DEVNODE *parent = find_node_by_id(filter);
        if (!parent) return FALSE;
        if (node->parent != parent->handle) return FALSE;
    }
    if ((flags & (CM_GETIDLIST_FILTER_EJECTRELATIONS |
                  CM_GETIDLIST_FILTER_REMOVALRELATIONS |
                  CM_GETIDLIST_FILTER_POWERRELATIONS)) != 0) {
        return FALSE;
    }
    return TRUE;
}

static void append_u32_dec(char *dst, size_t cap, size_t *pos, DWORD val) {
    char rev[12];
    size_t n = 0;
    if (val == 0) {
        if (*pos + 1u < cap) dst[(*pos)++] = '0';
        return;
    }
    while (val > 0 && n < sizeof(rev)) {
        rev[n++] = (char)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0 && *pos + 1u < cap) {
        dst[(*pos)++] = rev[--n];
    }
}

/* ---- Utility exports ---- */

WASM_EXPORT BYTE *CM_ScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD CM_ScratchSize(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT void CM_Reset_Tree(void) {
    init_default_tree();
}

WASM_EXPORT WORD CM_Get_Version(void) {
    ensure_init();
    return (WORD)CM_API_VERSION;
}

WASM_EXPORT DWORD CM_Get_Node_Count(void) {
    DWORD i;
    DWORD count = 0;
    ensure_init();
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (g_nodes[i].used) count++;
    }
    return count;
}

WASM_EXPORT BOOL CM_Is_Version_Available_Ex(WORD wVersion, HMACHINE hMachine) {
    ensure_init();
    if (!check_machine(hMachine)) return FALSE;
    return (wVersion <= (WORD)CM_API_VERSION) ? TRUE : FALSE;
}

WASM_EXPORT BOOL CM_Is_Version_Available(WORD wVersion) {
    return CM_Is_Version_Available_Ex(wVersion, 0u);
}

WASM_EXPORT DWORD CM_MapCrToWin32Err(CONFIGRET CmReturnCode, DWORD DefaultErr) {
    switch (CmReturnCode) {
        case CR_SUCCESS:              return ERROR_SUCCESS;
        case CR_OUT_OF_MEMORY:        return ERROR_NOT_ENOUGH_MEMORY;
        case CR_INVALID_POINTER:      return ERROR_INVALID_USER_BUFFER;
        case CR_INVALID_FLAG:         return ERROR_INVALID_PARAMETER;
        case CR_INVALID_DEVNODE:      return ERROR_INVALID_PARAMETER;
        case CR_NO_SUCH_DEVNODE:      return ERROR_NOT_FOUND;
        case CR_NO_MORE_LOG_CONF:     return ERROR_NO_MORE_ITEMS;
        case CR_NO_MORE_RES_DES:      return ERROR_NO_MORE_ITEMS;
        case CR_BUFFER_SMALL:         return ERROR_INSUFFICIENT_BUFFER;
        case CR_INVALID_DEVICE_ID:    return ERROR_INVALID_DATA;
        case CR_INVALID_DATA:         return ERROR_INVALID_DATA;
        case CR_NO_MORE_HW_PROFILES:  return ERROR_NO_MORE_ITEMS;
        case CR_NO_SUCH_VALUE:        return ERROR_NOT_FOUND;
        case CR_ACCESS_DENIED:        return ERROR_ACCESS_DENIED;
        case CR_CALL_NOT_IMPLEMENTED: return ERROR_CALL_NOT_IMPLEMENTED;
        case CR_INVALID_PROPERTY:     return ERROR_INVALID_PARAMETER;
        case CR_FAILURE:              return ERROR_GEN_FAILURE;
        default:                      return DefaultErr;
    }
}

WASM_EXPORT CONFIGRET CM_Get_Global_State_Ex(ULONG *pulState, ULONG ulFlags, HMACHINE hMachine) {
    ensure_init();
    if (!pulState) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    *pulState = CM_GLOBAL_STATE_SERVICES_AVAILABLE;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Global_State(ULONG *pulState, ULONG ulFlags) {
    return CM_Get_Global_State_Ex(pulState, ulFlags, 0u);
}

/* ---- Machine connection ---- */

WASM_EXPORT CONFIGRET CM_Connect_MachineA(const char *UNCServerName, HMACHINE *phMachine) {
    const char *name = UNCServerName;
    ensure_init();
    if (!phMachine) return CR_INVALID_POINTER;
    if (!name || name[0] == '\0') {
        *phMachine = g_local_machine;
        return CR_SUCCESS;
    }
    if (name[0] == '\\' && name[1] == '\\') name += 2;
    if (name[0] == '\0' || (name[0] == '.' && name[1] == '\0') || cstr_eq_ci(name, "LOCALHOST")) {
        *phMachine = g_local_machine;
        return CR_SUCCESS;
    }
    *phMachine = 0u;
    return CR_MACHINE_UNAVAILABLE;
}

WASM_EXPORT CONFIGRET CM_Connect_MachineW(const WCHAR *UNCServerName, HMACHINE *phMachine) {
    char buf[MAX_DEVICE_ID_LEN];
    if (!phMachine) return CR_INVALID_POINTER;
    if (!UNCServerName) {
        return CM_Connect_MachineA(NULL, phMachine);
    }
    if (!wstr_to_ascii(UNCServerName, buf, sizeof(buf))) {
        *phMachine = 0u;
        return CR_INVALID_MACHINENAME;
    }
    return CM_Connect_MachineA(buf, phMachine);
}

WASM_EXPORT CONFIGRET CM_Disconnect_Machine(HMACHINE hMachine) {
    ensure_init();
    if (!check_machine(hMachine)) return CR_INVALID_MACHINENAME;
    return CR_SUCCESS;
}

/* ---- Device node location and tree navigation ---- */

WASM_EXPORT CONFIGRET CM_Locate_DevNode_ExA(DEVINST *pdnDevInst, const char *pDeviceID,
                                            ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (!pdnDevInst) return CR_INVALID_POINTER;
    *pdnDevInst = 0u;
    if ((ulFlags & ~CM_LOCATE_DEVNODE_BITS) != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;

    if (!pDeviceID || pDeviceID[0] == '\0') {
        *pdnDevInst = g_root_handle;
        return CR_SUCCESS;
    }
    if (!is_valid_instance_id(pDeviceID)) return CR_INVALID_DEVICE_ID;
    node = find_node_by_id(pDeviceID);
    if (!node) return CR_NO_SUCH_DEVNODE;
    if (!node->present && (ulFlags & CM_LOCATE_DEVNODE_PHANTOM) == 0u) {
        return CR_NO_SUCH_DEVNODE;
    }
    *pdnDevInst = node->handle;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Locate_DevNodeA(DEVINST *pdnDevInst, const char *pDeviceID,
                                         ULONG ulFlags) {
    return CM_Locate_DevNode_ExA(pdnDevInst, pDeviceID, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Locate_DevNode_ExW(DEVINST *pdnDevInst, const WCHAR *pDeviceID,
                                            ULONG ulFlags, HMACHINE hMachine) {
    char id[MAX_DEVICE_ID_LEN];
    if (!pDeviceID) {
        return CM_Locate_DevNode_ExA(pdnDevInst, NULL, ulFlags, hMachine);
    }
    if (!wstr_to_ascii(pDeviceID, id, sizeof(id))) {
        if (pdnDevInst) *pdnDevInst = 0u;
        return CR_INVALID_DEVICE_ID;
    }
    return CM_Locate_DevNode_ExA(pdnDevInst, id, ulFlags, hMachine);
}

WASM_EXPORT CONFIGRET CM_Locate_DevNodeW(DEVINST *pdnDevInst, const WCHAR *pDeviceID,
                                         ULONG ulFlags) {
    return CM_Locate_DevNode_ExW(pdnDevInst, pDeviceID, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Parent_Ex(DEVINST *pdnDevInst, DEVINST dnDevInst,
                                       ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (!pdnDevInst) return CR_INVALID_POINTER;
    *pdnDevInst = 0u;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (node->parent == 0u) return CR_NO_SUCH_DEVNODE;
    *pdnDevInst = node->parent;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Parent(DEVINST *pdnDevInst, DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Get_Parent_Ex(pdnDevInst, dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Child_Ex(DEVINST *pdnDevInst, DEVINST dnDevInst,
                                      ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (!pdnDevInst) return CR_INVALID_POINTER;
    *pdnDevInst = 0u;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (node->first_child == 0u) return CR_NO_SUCH_DEVNODE;
    *pdnDevInst = node->first_child;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Child(DEVINST *pdnDevInst, DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Get_Child_Ex(pdnDevInst, dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Sibling_Ex(DEVINST *pdnDevInst, DEVINST dnDevInst,
                                        ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (!pdnDevInst) return CR_INVALID_POINTER;
    *pdnDevInst = 0u;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (node->next_sibling == 0u) return CR_NO_SUCH_DEVNODE;
    *pdnDevInst = node->next_sibling;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Sibling(DEVINST *pdnDevInst, DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Get_Sibling_Ex(pdnDevInst, dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Depth_Ex(ULONG *pulDepth, DEVINST dnDevInst,
                                      ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ULONG depth = 0u;
    ensure_init();
    if (!pulDepth) return CR_INVALID_POINTER;
    *pulDepth = 0u;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    while (node && node->parent != 0u && depth < MAX_DEVNODES) {
        depth++;
        node = find_node(node->parent);
    }
    *pulDepth = depth;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Depth(ULONG *pulDepth, DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Get_Depth_Ex(pulDepth, dnDevInst, ulFlags, 0u);
}

/* ---- Device ID queries ---- */

WASM_EXPORT CONFIGRET CM_Get_Device_ID_Size_Ex(ULONG *pulLen, DEVINST dnDevInst,
                                               ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (!pulLen) return CR_INVALID_POINTER;
    *pulLen = 0u;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    *pulLen = (ULONG)cstr_len(node->instance_id);
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_Size(ULONG *pulLen, DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Get_Device_ID_Size_Ex(pulLen, dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_ExA(DEVINST dnDevInst, char *Buffer,
                                           ULONG BufferLen, ULONG ulFlags,
                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    size_t len;
    ensure_init();
    if (!Buffer) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    len = cstr_len(node->instance_id);
    if (BufferLen < (ULONG)(len + 1u)) {
        if (BufferLen > 0u) {
            mem_copy(Buffer, node->instance_id, BufferLen - 1u);
            Buffer[BufferLen - 1u] = '\0';
        }
        return CR_BUFFER_SMALL;
    }
    mem_copy(Buffer, node->instance_id, len + 1u);
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Device_IDA(DEVINST dnDevInst, char *Buffer,
                                        ULONG BufferLen, ULONG ulFlags) {
    return CM_Get_Device_ID_ExA(dnDevInst, Buffer, BufferLen, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_ExW(DEVINST dnDevInst, WCHAR *Buffer,
                                           ULONG BufferLen, ULONG ulFlags,
                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    size_t len;
    ensure_init();
    if (!Buffer) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    len = cstr_len(node->instance_id);
    if (BufferLen < (ULONG)(len + 1u)) {
        if (BufferLen > 0u) {
            ascii_to_wstr(node->instance_id, Buffer, BufferLen);
        }
        return CR_BUFFER_SMALL;
    }
    ascii_to_wstr(node->instance_id, Buffer, BufferLen);
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Device_IDW(DEVINST dnDevInst, WCHAR *Buffer,
                                        ULONG BufferLen, ULONG ulFlags) {
    return CM_Get_Device_ID_ExW(dnDevInst, Buffer, BufferLen, ulFlags, 0u);
}

/* ---- Status, problem, enable/disable, reenumerate, setup ---- */

WASM_EXPORT CONFIGRET CM_Get_DevNode_Status_Ex(ULONG *pulStatus, ULONG *pulProblemNumber,
                                               DEVINST dnDevInst, ULONG ulFlags,
                                               HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (!pulStatus || !pulProblemNumber) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    *pulStatus = node->status;
    *pulProblemNumber = node->problem;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_DevNode_Status(ULONG *pulStatus, ULONG *pulProblemNumber,
                                            DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Get_DevNode_Status_Ex(pulStatus, pulProblemNumber, dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Set_DevNode_Problem_Ex(DEVINST dnDevInst, ULONG ulProblem,
                                                ULONG ulFlags, HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    node->problem = ulProblem;
    if (ulProblem != CM_PROB_NONE) {
        node->status |= DN_HAS_PROBLEM;
    } else {
        node->status &= ~DN_HAS_PROBLEM;
    }
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Set_DevNode_Problem(DEVINST dnDevInst, ULONG ulProblem,
                                             ULONG ulFlags) {
    return CM_Set_DevNode_Problem_Ex(dnDevInst, ulProblem, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Enable_DevNode_Ex(DEVINST dnDevInst, ULONG ulFlags,
                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (node->problem == CM_PROB_DISABLED) {
        node->problem = CM_PROB_NONE;
        node->status &= ~DN_HAS_PROBLEM;
    }
    node->status |= (DN_DRIVER_LOADED | DN_STARTED);
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Enable_DevNode(DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Enable_DevNode_Ex(dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Disable_DevNode_Ex(DEVINST dnDevInst, ULONG ulFlags,
                                            HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if ((ulFlags & ~CM_DISABLE_BITS) != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (node->is_root || (node->status & DN_DISABLEABLE) == 0u) {
        return CR_NOT_DISABLEABLE;
    }
    node->status &= ~DN_STARTED;
    node->status |= DN_HAS_PROBLEM;
    node->problem = CM_PROB_DISABLED;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Disable_DevNode(DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Disable_DevNode_Ex(dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Reenumerate_DevNode_Ex(DEVINST dnDevInst, ULONG ulFlags,
                                                HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if ((ulFlags & ~CM_REENUMERATE_BITS) != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    node->reenum_count++;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Reenumerate_DevNode(DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Reenumerate_DevNode_Ex(dnDevInst, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Setup_DevNode_Ex(DEVINST dnDevInst, ULONG ulFlags,
                                          HMACHINE hMachine) {
    CM_DEVNODE *node;
    ensure_init();
    if ((ulFlags & ~CM_SETUP_BITS) != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (ulFlags == CM_SETUP_DEVNODE_READY || ulFlags == CM_SETUP_DEVNODE_RESET) {
        node->problem = CM_PROB_NONE;
        node->status &= ~DN_HAS_PROBLEM;
        node->status |= (DN_DRIVER_LOADED | DN_STARTED);
    }
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Setup_DevNode(DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Setup_DevNode_Ex(dnDevInst, ulFlags, 0u);
}

/* ---- Device registry properties ---- */

WASM_EXPORT CONFIGRET CM_Get_DevNode_Registry_Property_ExA(DEVINST dnDevInst,
                                                           ULONG ulProperty,
                                                           ULONG *pulRegDataType,
                                                           void *Buffer,
                                                           ULONG *pulLength,
                                                           ULONG ulFlags,
                                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    CM_PROP_ENTRY *prop;
    ULONG room;
    ensure_init();
    if (!pulLength) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (ulProperty == 0u || ulProperty > CM_DRP_MAX) return CR_INVALID_PROPERTY;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    prop = find_prop(node, ulProperty);
    if (!prop) {
        *pulLength = 0u;
        return CR_NO_SUCH_VALUE;
    }
    room = *pulLength;
    *pulLength = prop->len;
    if (pulRegDataType) *pulRegDataType = prop->reg_type;
    if (!Buffer || room < prop->len) return CR_BUFFER_SMALL;
    mem_copy(Buffer, prop->data, prop->len);
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_DevNode_Registry_PropertyA(DEVINST dnDevInst,
                                                        ULONG ulProperty,
                                                        ULONG *pulRegDataType,
                                                        void *Buffer,
                                                        ULONG *pulLength,
                                                        ULONG ulFlags) {
    return CM_Get_DevNode_Registry_Property_ExA(dnDevInst, ulProperty, pulRegDataType,
                                                Buffer, pulLength, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_DevNode_Registry_Property_ExW(DEVINST dnDevInst,
                                                           ULONG ulProperty,
                                                           ULONG *pulRegDataType,
                                                           void *Buffer,
                                                           ULONG *pulLength,
                                                           ULONG ulFlags,
                                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    CM_PROP_ENTRY *prop;
    ULONG room;
    ULONG need_bytes;
    ULONG i;
    ensure_init();
    if (!pulLength) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (ulProperty == 0u || ulProperty > CM_DRP_MAX) return CR_INVALID_PROPERTY;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    prop = find_prop(node, ulProperty);
    if (!prop) {
        *pulLength = 0u;
        return CR_NO_SUCH_VALUE;
    }
    if (!is_text_reg_type(prop->reg_type)) {
        room = *pulLength;
        *pulLength = prop->len;
        if (pulRegDataType) *pulRegDataType = prop->reg_type;
        if (!Buffer || room < prop->len) return CR_BUFFER_SMALL;
        mem_copy(Buffer, prop->data, prop->len);
        return CR_SUCCESS;
    }
    need_bytes = prop->len * 2u;
    room = *pulLength;
    *pulLength = need_bytes;
    if (pulRegDataType) *pulRegDataType = prop->reg_type;
    if (!Buffer || room < need_bytes) return CR_BUFFER_SMALL;
    {
        WCHAR *wbuf = (WCHAR *)Buffer;
        for (i = 0; i < prop->len; i++) {
            wbuf[i] = (WCHAR)prop->data[i];
        }
    }
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_DevNode_Registry_PropertyW(DEVINST dnDevInst,
                                                        ULONG ulProperty,
                                                        ULONG *pulRegDataType,
                                                        void *Buffer,
                                                        ULONG *pulLength,
                                                        ULONG ulFlags) {
    return CM_Get_DevNode_Registry_Property_ExW(dnDevInst, ulProperty, pulRegDataType,
                                                Buffer, pulLength, ulFlags, 0u);
}

static DWORD default_reg_type_for_prop(DWORD prop_id) {
    if (prop_id == CM_DRP_CONFIGFLAGS || prop_id == CM_DRP_CAPABILITIES) return REG_DWORD;
    if (prop_id == CM_DRP_HARDWAREID || prop_id == CM_DRP_COMPATIBLEIDS) return REG_MULTI_SZ;
    return REG_SZ;
}

WASM_EXPORT CONFIGRET CM_Set_DevNode_Registry_Property_ExA(DEVINST dnDevInst,
                                                           ULONG ulProperty,
                                                           const void *Buffer,
                                                           ULONG ulLength,
                                                           ULONG ulFlags,
                                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    DWORD reg_type;
    DWORD len = ulLength;
    ensure_init();
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (ulProperty == 0u || ulProperty > CM_DRP_MAX) return CR_INVALID_PROPERTY;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (!Buffer || len == 0u) {
        set_node_prop_raw(node, ulProperty, REG_NONE, NULL, 0u);
        return CR_SUCCESS;
    }
    reg_type = default_reg_type_for_prop(ulProperty);
    if (reg_type == REG_MULTI_SZ) {
        len = multi_sz_bytes_a((const BYTE *)Buffer, ulLength);
    }
    if (!set_node_prop_raw(node, ulProperty, reg_type, Buffer, len)) {
        return CR_OUT_OF_MEMORY;
    }
    if (ulProperty == CM_DRP_CLASSGUID) {
        cstr_copy_cap(node->class_guid, MAX_CLASS_GUID_LEN, (const char *)Buffer);
    }
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Set_DevNode_Registry_PropertyA(DEVINST dnDevInst,
                                                        ULONG ulProperty,
                                                        const void *Buffer,
                                                        ULONG ulLength,
                                                        ULONG ulFlags) {
    return CM_Set_DevNode_Registry_Property_ExA(dnDevInst, ulProperty, Buffer,
                                                ulLength, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Set_DevNode_Registry_Property_ExW(DEVINST dnDevInst,
                                                           ULONG ulProperty,
                                                           const void *Buffer,
                                                           ULONG ulLength,
                                                           ULONG ulFlags,
                                                           HMACHINE hMachine) {
    CM_DEVNODE *node;
    DWORD reg_type;
    BYTE tmp[MAX_PROP_VALUE_BYTES];
    DWORD i;
    DWORD chars;
    ensure_init();
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (ulProperty == 0u || ulProperty > CM_DRP_MAX) return CR_INVALID_PROPERTY;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (!Buffer || ulLength == 0u) {
        set_node_prop_raw(node, ulProperty, REG_NONE, NULL, 0u);
        return CR_SUCCESS;
    }
    reg_type = default_reg_type_for_prop(ulProperty);
    if (!is_text_reg_type(reg_type)) {
        if (!set_node_prop_raw(node, ulProperty, reg_type, Buffer, ulLength)) {
            return CR_OUT_OF_MEMORY;
        }
        return CR_SUCCESS;
    }
    chars = ulLength / 2u;
    if (chars == 0u || chars > MAX_PROP_VALUE_BYTES) return CR_INVALID_DATA;
    {
        const WCHAR *wbuf = (const WCHAR *)Buffer;
        for (i = 0; i < chars; i++) {
            tmp[i] = (wbuf[i] < 0x80u) ? (BYTE)wbuf[i] : (BYTE)'?';
        }
    }
    if (!set_node_prop_raw(node, ulProperty, reg_type, tmp, chars)) {
        return CR_OUT_OF_MEMORY;
    }
    if (ulProperty == CM_DRP_CLASSGUID) {
        cstr_copy_cap(node->class_guid, MAX_CLASS_GUID_LEN, (const char *)tmp);
    }
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Set_DevNode_Registry_PropertyW(DEVINST dnDevInst,
                                                        ULONG ulProperty,
                                                        const void *Buffer,
                                                        ULONG ulLength,
                                                        ULONG ulFlags) {
    return CM_Set_DevNode_Registry_Property_ExW(dnDevInst, ulProperty, Buffer,
                                                ulLength, ulFlags, 0u);
}

/* ---- Device ID list enumeration (MULTI_SZ) ---- */

WASM_EXPORT CONFIGRET CM_Get_Device_ID_List_Size_ExA(ULONG *pulLen,
                                                     const char *pszFilter,
                                                     ULONG ulFlags,
                                                     HMACHINE hMachine) {
    DWORD i;
    ULONG total = 0u;
    ensure_init();
    if (!pulLen) return CR_INVALID_POINTER;
    *pulLen = 0u;
    if ((ulFlags & ~CM_GETIDLIST_FILTER_BITS) != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (node_matches_idlist_filter(&g_nodes[i], pszFilter, ulFlags)) {
            total += (ULONG)cstr_len(g_nodes[i].instance_id) + 1u;
        }
    }
    *pulLen = total + 1u; /* terminating NUL for MULTI_SZ */
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_List_SizeA(ULONG *pulLen,
                                                  const char *pszFilter,
                                                  ULONG ulFlags) {
    return CM_Get_Device_ID_List_Size_ExA(pulLen, pszFilter, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_List_Size_ExW(ULONG *pulLen,
                                                     const WCHAR *pszFilter,
                                                     ULONG ulFlags,
                                                     HMACHINE hMachine) {
    char filter[MAX_DEVICE_ID_LEN];
    if (!pszFilter) {
        return CM_Get_Device_ID_List_Size_ExA(pulLen, NULL, ulFlags, hMachine);
    }
    if (!wstr_to_ascii(pszFilter, filter, sizeof(filter))) {
        return CR_INVALID_DATA;
    }
    return CM_Get_Device_ID_List_Size_ExA(pulLen, filter, ulFlags, hMachine);
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_List_SizeW(ULONG *pulLen,
                                                  const WCHAR *pszFilter,
                                                  ULONG ulFlags) {
    return CM_Get_Device_ID_List_Size_ExW(pulLen, pszFilter, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_List_ExA(const char *pszFilter,
                                                char *Buffer,
                                                ULONG BufferLen,
                                                ULONG ulFlags,
                                                HMACHINE hMachine) {
    DWORD i;
    ULONG need = 0u;
    ULONG pos = 0u;
    CONFIGRET cr;
    ensure_init();
    if (!Buffer) return CR_INVALID_POINTER;
    cr = CM_Get_Device_ID_List_Size_ExA(&need, pszFilter, ulFlags, hMachine);
    if (cr != CR_SUCCESS) return cr;
    if (BufferLen < need) return CR_BUFFER_SMALL;
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (node_matches_idlist_filter(&g_nodes[i], pszFilter, ulFlags)) {
            size_t len = cstr_len(g_nodes[i].instance_id);
            mem_copy(Buffer + pos, g_nodes[i].instance_id, len + 1u);
            pos += (ULONG)(len + 1u);
        }
    }
    Buffer[pos] = '\0';
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_ListA(const char *pszFilter,
                                             char *Buffer,
                                             ULONG BufferLen,
                                             ULONG ulFlags) {
    return CM_Get_Device_ID_List_ExA(pszFilter, Buffer, BufferLen, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_List_ExW(const WCHAR *pszFilter,
                                                WCHAR *Buffer,
                                                ULONG BufferLen,
                                                ULONG ulFlags,
                                                HMACHINE hMachine) {
    char filter[MAX_DEVICE_ID_LEN];
    const char *f = NULL;
    DWORD i;
    ULONG need = 0u;
    ULONG pos = 0u;
    CONFIGRET cr;
    ensure_init();
    if (!Buffer) return CR_INVALID_POINTER;
    if (pszFilter) {
        if (!wstr_to_ascii(pszFilter, filter, sizeof(filter))) return CR_INVALID_DATA;
        f = filter;
    }
    cr = CM_Get_Device_ID_List_Size_ExA(&need, f, ulFlags, hMachine);
    if (cr != CR_SUCCESS) return cr;
    if (BufferLen < need) return CR_BUFFER_SMALL;
    for (i = 0; i < MAX_DEVNODES; i++) {
        if (node_matches_idlist_filter(&g_nodes[i], f, ulFlags)) {
            size_t k = 0;
            while (g_nodes[i].instance_id[k] != '\0') {
                Buffer[pos++] = (WCHAR)(BYTE)g_nodes[i].instance_id[k++];
            }
            Buffer[pos++] = 0;
        }
    }
    Buffer[pos] = 0;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_Device_ID_ListW(const WCHAR *pszFilter,
                                             WCHAR *Buffer,
                                             ULONG BufferLen,
                                             ULONG ulFlags) {
    return CM_Get_Device_ID_List_ExW(pszFilter, Buffer, BufferLen, ulFlags, 0u);
}

/* ---- Dynamic device node creation and removal ---- */

WASM_EXPORT CONFIGRET CM_Create_DevNode_ExA(DEVINST *pdnDevInst,
                                            const char *pDeviceID,
                                            DEVINST dnParent,
                                            ULONG ulFlags,
                                            HMACHINE hMachine) {
    char gen_id[MAX_DEVICE_ID_LEN];
    const char *use_id = pDeviceID;
    CM_DEVNODE *node;
    DWORD status;
    ensure_init();
    if (!pdnDevInst) return CR_INVALID_POINTER;
    *pdnDevInst = 0u;
    if ((ulFlags & ~CM_CREATE_DEVNODE_BITS) != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    if (!find_node(dnParent)) return CR_INVALID_DEVNODE;

    if ((ulFlags & CM_CREATE_DEVNODE_GENERATE_ID) != 0u) {
        size_t pos = 0;
        const char *prefix = "ROOT\\GENERATED\\";
        while (prefix[pos] != '\0' && pos + 1u < sizeof(gen_id)) {
            gen_id[pos] = prefix[pos];
            pos++;
        }
        append_u32_dec(gen_id, sizeof(gen_id), &pos, g_next_gen_id++);
        gen_id[pos] = '\0';
        use_id = gen_id;
    } else {
        if (!is_valid_instance_id(use_id)) return CR_INVALID_DEVICE_ID;
        if (find_node_by_id(use_id)) return CR_ALREADY_SUCH_DEVNODE;
    }

    status = DN_ROOT_ENUMERATED | DN_NT_ENUMERATOR;
    if ((ulFlags & CM_CREATE_DEVNODE_PHANTOM) == 0u) {
        status |= DN_STARTED | DN_DRIVER_LOADED | DN_NT_DRIVER | DN_DISABLEABLE;
    }
    node = alloc_node(dnParent, use_id, NULL, use_id, "System",
                      "{4D36E97D-E325-11CE-BFC1-08002BE10318}", "", "vibeOS",
                      use_id, NULL, status, FALSE);
    if (!node) return CR_OUT_OF_MEMORY;
    if ((ulFlags & CM_CREATE_DEVNODE_PHANTOM) != 0u) {
        node->present = FALSE;
    }
    *pdnDevInst = node->handle;
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Create_DevNodeA(DEVINST *pdnDevInst,
                                         const char *pDeviceID,
                                         DEVINST dnParent,
                                         ULONG ulFlags) {
    return CM_Create_DevNode_ExA(pdnDevInst, pDeviceID, dnParent, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Create_DevNode_ExW(DEVINST *pdnDevInst,
                                            const WCHAR *pDeviceID,
                                            DEVINST dnParent,
                                            ULONG ulFlags,
                                            HMACHINE hMachine) {
    char id[MAX_DEVICE_ID_LEN];
    if (!pDeviceID) {
        return CM_Create_DevNode_ExA(pdnDevInst, NULL, dnParent, ulFlags, hMachine);
    }
    if (!wstr_to_ascii(pDeviceID, id, sizeof(id))) {
        if (pdnDevInst) *pdnDevInst = 0u;
        return CR_INVALID_DEVICE_ID;
    }
    return CM_Create_DevNode_ExA(pdnDevInst, id, dnParent, ulFlags, hMachine);
}

WASM_EXPORT CONFIGRET CM_Create_DevNodeW(DEVINST *pdnDevInst,
                                         const WCHAR *pDeviceID,
                                         DEVINST dnParent,
                                         ULONG ulFlags) {
    return CM_Create_DevNode_ExW(pdnDevInst, pDeviceID, dnParent, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Uninstall_DevNode_Ex(DEVINST dnDevInst, ULONG ulFlags,
                                              HMACHINE hMachine) {
    CM_DEVNODE *node;
    CM_DEVNODE *parent;
    ensure_init();
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    node = find_node(dnDevInst);
    if (!node) return CR_INVALID_DEVNODE;
    if (node->is_root) return CR_ACCESS_DENIED;
    if (node->first_child != 0u) return CR_FAILURE;

    parent = find_node(node->parent);
    if (parent) {
        if (parent->first_child == node->handle) {
            parent->first_child = node->next_sibling;
        } else {
            CM_DEVNODE *cur = find_node(parent->first_child);
            while (cur && cur->next_sibling != 0u) {
                if (cur->next_sibling == node->handle) {
                    cur->next_sibling = node->next_sibling;
                    break;
                }
                cur = find_node(cur->next_sibling);
            }
        }
    }
    mem_zero(node, sizeof(*node));
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Uninstall_DevNode(DEVINST dnDevInst, ULONG ulFlags) {
    return CM_Uninstall_DevNode_Ex(dnDevInst, ulFlags, 0u);
}

/* ---- Hardware profile flags ---- */

WASM_EXPORT CONFIGRET CM_Get_HW_Prof_Flags_ExA(const char *pDeviceID,
                                               ULONG ulHardwareProfile,
                                               ULONG *pulValue,
                                               ULONG ulFlags,
                                               HMACHINE hMachine) {
    DWORD i;
    DWORD prof = ulHardwareProfile ? ulHardwareProfile : 1u;
    ensure_init();
    if (!pDeviceID || !pulValue) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    if (!find_node_by_id(pDeviceID)) return CR_NO_SUCH_DEVNODE;
    *pulValue = 0u;
    for (i = 0; i < MAX_HW_PROF_ENTRIES; i++) {
        if (g_hw_prof[i].used && g_hw_prof[i].profile_id == prof &&
            cstr_eq_ci(g_hw_prof[i].device_id, pDeviceID)) {
            *pulValue = g_hw_prof[i].flags;
            break;
        }
    }
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Get_HW_Prof_FlagsA(const char *pDeviceID,
                                            ULONG ulHardwareProfile,
                                            ULONG *pulValue,
                                            ULONG ulFlags) {
    return CM_Get_HW_Prof_Flags_ExA(pDeviceID, ulHardwareProfile, pulValue, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Get_HW_Prof_Flags_ExW(const WCHAR *pDeviceID,
                                               ULONG ulHardwareProfile,
                                               ULONG *pulValue,
                                               ULONG ulFlags,
                                               HMACHINE hMachine) {
    char id[MAX_DEVICE_ID_LEN];
    if (!pDeviceID) return CR_INVALID_POINTER;
    if (!wstr_to_ascii(pDeviceID, id, sizeof(id))) return CR_INVALID_DEVICE_ID;
    return CM_Get_HW_Prof_Flags_ExA(id, ulHardwareProfile, pulValue, ulFlags, hMachine);
}

WASM_EXPORT CONFIGRET CM_Get_HW_Prof_FlagsW(const WCHAR *pDeviceID,
                                            ULONG ulHardwareProfile,
                                            ULONG *pulValue,
                                            ULONG ulFlags) {
    return CM_Get_HW_Prof_Flags_ExW(pDeviceID, ulHardwareProfile, pulValue, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Set_HW_Prof_Flags_ExA(const char *pDeviceID,
                                               ULONG ulConfig,
                                               ULONG ulValue,
                                               ULONG ulFlags,
                                               HMACHINE hMachine) {
    DWORD i;
    DWORD prof = ulConfig ? ulConfig : 1u;
    CM_HW_PROF_ENTRY *slot = NULL;
    ensure_init();
    if (!pDeviceID) return CR_INVALID_POINTER;
    if (ulFlags != 0u) return CR_INVALID_FLAG;
    if (!check_machine(hMachine)) return CR_MACHINE_UNAVAILABLE;
    if (!find_node_by_id(pDeviceID)) return CR_NO_SUCH_DEVNODE;
    for (i = 0; i < MAX_HW_PROF_ENTRIES; i++) {
        if (g_hw_prof[i].used && g_hw_prof[i].profile_id == prof &&
            cstr_eq_ci(g_hw_prof[i].device_id, pDeviceID)) {
            slot = &g_hw_prof[i];
            break;
        }
        if (!g_hw_prof[i].used && !slot) {
            slot = &g_hw_prof[i];
        }
    }
    if (!slot) return CR_OUT_OF_MEMORY;
    slot->used = TRUE;
    slot->profile_id = prof;
    slot->flags = ulValue;
    cstr_copy_cap(slot->device_id, MAX_DEVICE_ID_LEN, pDeviceID);
    return CR_SUCCESS;
}

WASM_EXPORT CONFIGRET CM_Set_HW_Prof_FlagsA(const char *pDeviceID,
                                            ULONG ulConfig,
                                            ULONG ulValue,
                                            ULONG ulFlags) {
    return CM_Set_HW_Prof_Flags_ExA(pDeviceID, ulConfig, ulValue, ulFlags, 0u);
}

WASM_EXPORT CONFIGRET CM_Set_HW_Prof_Flags_ExW(const WCHAR *pDeviceID,
                                               ULONG ulConfig,
                                               ULONG ulValue,
                                               ULONG ulFlags,
                                               HMACHINE hMachine) {
    char id[MAX_DEVICE_ID_LEN];
    if (!pDeviceID) return CR_INVALID_POINTER;
    if (!wstr_to_ascii(pDeviceID, id, sizeof(id))) return CR_INVALID_DEVICE_ID;
    return CM_Set_HW_Prof_Flags_ExA(id, ulConfig, ulValue, ulFlags, hMachine);
}

WASM_EXPORT CONFIGRET CM_Set_HW_Prof_FlagsW(const WCHAR *pDeviceID,
                                            ULONG ulConfig,
                                            ULONG ulValue,
                                            ULONG ulFlags) {
    return CM_Set_HW_Prof_Flags_ExW(pDeviceID, ulConfig, ulValue, ulFlags, 0u);
}
