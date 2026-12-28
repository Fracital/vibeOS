/*
 * Standalone freestanding C -> WASM port of NT 5.1 PnP Configuration Manager
 * (cfgmgr32) devnode, hardware profile, and resource conflict list helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/pnp/cfgmgr32/cfgi.h      (signatures, priming string, internal prototypes)
 *   base/pnp/cfgmgr32/devnode.c   (CM_Create_DevNode_ExW validation)
 *   base/pnp/cfgmgr32/hwprof.c    (CM_Get/Set_HW_Prof_Flags, hwprof info & dock state)
 *   base/pnp/cfgmgr32/conflist.c  (CM_Query_Resource_Conflict_List & details mapping)
 *   base/pnp/cfgmgr32/traverse.c  (CM_Locate_DevNode_ExW flag validation)
 *   base/pnp/cfgmgr32/util.c      (INVALID_DEVINST, CopyFixedUpDeviceId)
 *   base/pnp/lib/cutil.c          (IsLegalDeviceId)
 *   base/pnp/inc/cfgmgrp.h        (CM_PRIVATE_CONFLIST_SIGNATURE, PNP_*_HWPROFFLAGS)
 *   public/sdk/inc/cfgmgr32.h     (CR_*, CM_*, ResType_*, MAX_DEVICE_ID_LEN, MAX_PROFILE_LEN)
 *   public/sdk/inc/ntpnpapi.h     (PNP_CE_*)
 *   public/sdk/inc/regstr.h       (CSCONFIGFLAG_*)
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Bounds from public/sdk/inc/cfgmgr32.h */
#define MAX_DEVICE_ID_LEN 200u
#define MAX_PROFILE_LEN   80u

/* Signatures from base/pnp/cfgmgr32/cfgi.h and base/pnp/inc/cfgmgrp.h */
#define MACHINE_HANDLE_SIGNATURE      0x484D5050u /* 'HMPP' */
#define CLIENT_CONTEXT_SIGNATURE      0x48435050u /* 'HCPP' */
#define CM_PRIVATE_CONFLIST_SIGNATURE 0x08156203u

/* Internal hwprof action flags from base/pnp/inc/cfgmgrp.h */
#define PNP_GET_HWPROFFLAGS 0x00000001u
#define PNP_SET_HWPROFFLAGS 0x00000002u

/* Resource descriptor width flags (public/sdk/inc/cfgmgr32.h) */
#define CM_RESDES_WIDTH_DEFAULT 0x00000000u
#define CM_RESDES_WIDTH_32      0x00000001u
#define CM_RESDES_WIDTH_64      0x00000002u
#define CM_RESDES_WIDTH_BITS    0x00000003u

/* Resource types (public/sdk/inc/cfgmgr32.h) */
#define ResType_All           0x00000000u
#define ResType_None          0x00000000u
#define ResType_Mem           0x00000001u
#define ResType_IO            0x00000002u
#define ResType_DMA           0x00000003u
#define ResType_IRQ           0x00000004u
#define ResType_DoNotUse      0x00000005u
#define ResType_BusNumber     0x00000006u
#define ResType_MAX           0x00000006u
#define ResType_Ignored_Bit   0x00008000u
#define ResType_DevicePrivate 0x00008001u
#define ResType_PcCardConfig  0x00008002u
#define ResType_MfCardConfig  0x00008003u
#define ResType_ClassSpecific 0x0000FFFFu

/* CM_Create_DevNode flags (public/sdk/inc/cfgmgr32.h) */
#define CM_CREATE_DEVNODE_NORMAL          0x00000000u
#define CM_CREATE_DEVNODE_NO_WAIT_INSTALL 0x00000001u
#define CM_CREATE_DEVNODE_PHANTOM         0x00000002u
#define CM_CREATE_DEVNODE_GENERATE_ID     0x00000004u
#define CM_CREATE_DEVNODE_DO_NOT_INSTALL  0x00000008u
#define CM_CREATE_DEVNODE_BITS            0x0000000Fu

/* CM_Locate_DevNode flags (public/sdk/inc/cfgmgr32.h) */
#define CM_LOCATE_DEVNODE_NORMAL       0x00000000u
#define CM_LOCATE_DEVNODE_PHANTOM      0x00000001u
#define CM_LOCATE_DEVNODE_CANCELREMOVE 0x00000002u
#define CM_LOCATE_DEVNODE_NOVALIDATION 0x00000004u
#define CM_LOCATE_DEVNODE_BITS         0x00000007u

/* Hardware profile flags (public/sdk/inc/cfgmgr32.h and regstr.h) */
#define CM_SET_HW_PROF_FLAGS_UI_NOT_OK 0x00000001u
#define CM_SET_HW_PROF_FLAGS_BITS      0x00000001u

#define CSCONFIGFLAG_DISABLED      0x00000001u
#define CSCONFIGFLAG_DO_NOT_CREATE 0x00000002u
#define CSCONFIGFLAG_DO_NOT_START  0x00000004u
#define CSCONFIGFLAG_BITS          0x00000007u

#define CM_HWPI_NOT_DOCKABLE 0x00000000u
#define CM_HWPI_UNDOCKED     0x00000001u
#define CM_HWPI_DOCKED       0x00000002u

/* Conflict details masks and flags (public/sdk/inc/cfgmgr32.h) */
#define CM_CDMASK_DEVINST     0x00000001u
#define CM_CDMASK_RESDES      0x00000002u
#define CM_CDMASK_FLAGS       0x00000004u
#define CM_CDMASK_DESCRIPTION 0x00000008u
#define CM_CDMASK_VALID       0x0000000Fu

#define CM_CDFLAGS_DRIVER     0x00000001u
#define CM_CDFLAGS_ROOT_OWNED 0x00000002u
#define CM_CDFLAGS_RESERVED   0x00000004u

/* Conflict entry device flags (public/sdk/inc/ntpnpapi.h) */
#define PNP_CE_LEGACY_DRIVER    0x00000001u
#define PNP_CE_ROOT_OWNED       0x00000002u
#define PNP_CE_TRANSLATE_FAILED 0x00000004u

/* Configuration Manager return codes (public/sdk/inc/cfgmgr32.h) */
#define CR_SUCCESS                  0x00000000u
#define CR_DEFAULT                  0x00000001u
#define CR_OUT_OF_MEMORY            0x00000002u
#define CR_INVALID_POINTER          0x00000003u
#define CR_INVALID_FLAG             0x00000004u
#define CR_INVALID_DEVNODE          0x00000005u
#define CR_INVALID_DEVINST          CR_INVALID_DEVNODE
#define CR_INVALID_RES_DES          0x00000006u
#define CR_INVALID_LOG_CONF         0x00000007u
#define CR_INVALID_ARBITRATOR       0x00000008u
#define CR_INVALID_NODELIST         0x00000009u
#define CR_DEVNODE_HAS_REQS         0x0000000Au
#define CR_INVALID_RESOURCEID       0x0000000Bu
#define CR_DLVXD_NOT_FOUND          0x0000000Cu
#define CR_NO_SUCH_DEVNODE          0x0000000Du
#define CR_NO_MORE_LOG_CONF         0x0000000Eu
#define CR_NO_MORE_RES_DES          0x0000000Fu
#define CR_ALREADY_SUCH_DEVNODE     0x00000010u
#define CR_INVALID_RANGE_LIST       0x00000011u
#define CR_INVALID_RANGE            0x00000012u
#define CR_FAILURE                  0x00000013u
#define CR_NO_SUCH_LOGICAL_DEV      0x00000014u
#define CR_CREATE_BLOCKED           0x00000015u
#define CR_NOT_SYSTEM_VM            0x00000016u
#define CR_REMOVE_VETOED            0x00000017u
#define CR_APM_VETOED               0x00000018u
#define CR_INVALID_LOAD_TYPE        0x00000019u
#define CR_BUFFER_SMALL             0x0000001Au
#define CR_NO_ARBITRATOR            0x0000001Bu
#define CR_NO_REGISTRY_HANDLE       0x0000001Cu
#define CR_REGISTRY_ERROR           0x0000001Du
#define CR_INVALID_DEVICE_ID        0x0000001Eu
#define CR_INVALID_DATA             0x0000001Fu
#define CR_INVALID_API              0x00000020u
#define CR_DEVLOADER_NOT_READY      0x00000021u
#define CR_NEED_RESTART             0x00000022u
#define CR_NO_MORE_HW_PROFILES      0x00000023u
#define CR_DEVICE_NOT_THERE         0x00000024u
#define CR_NO_SUCH_VALUE            0x00000025u
#define CR_WRONG_TYPE               0x00000026u
#define CR_INVALID_PRIORITY         0x00000027u
#define CR_NOT_DISABLEABLE          0x00000028u
#define CR_FREE_RESOURCES           0x00000029u
#define CR_QUERY_VETOED             0x0000002Au
#define CR_CANT_SHARE_IRQ           0x0000002Bu
#define CR_NO_DEPENDENT             0x0000002Cu
#define CR_SAME_RESOURCES           0x0000002Du
#define CR_NO_SUCH_REGISTRY_KEY     0x0000002Eu
#define CR_INVALID_MACHINENAME      0x0000002Fu
#define CR_REMOTE_COMM_FAILURE      0x00000030u
#define CR_MACHINE_UNAVAILABLE      0x00000031u
#define CR_NO_CM_SERVICES           0x00000032u
#define CR_ACCESS_DENIED            0x00000033u
#define CR_CALL_NOT_IMPLEMENTED     0x00000034u
#define CR_INVALID_PROPERTY         0x00000035u
#define CR_DEVICE_INTERFACE_ACTIVE  0x00000036u
#define CR_NO_SUCH_DEVICE_INTERFACE 0x00000037u
#define CR_INVALID_REFERENCE_STRING 0x00000038u
#define CR_INVALID_CONFLICT_LIST    0x00000039u
#define CR_INVALID_INDEX            0x0000003Au
#define CR_INVALID_STRUCTURE_SIZE   0x0000003Bu

/* CR_* categories returned by pnpcfg_cr_category */
#define PNPCFG_CAT_SUCCESS  0u
#define PNPCFG_CAT_INFO     1u
#define PNPCFG_CAT_INVALID  2u
#define PNPCFG_CAT_NOTFOUND 3u
#define PNPCFG_CAT_CONFLICT 4u
#define PNPCFG_CAT_RESOURCE 5u
#define PNPCFG_CAT_SYSTEM   6u
#define PNPCFG_CAT_UNKNOWN  7u

#define PNPCFG_IO_CAP      512u
#define PNPCFG_MAX_DEVNODE 32u
#define PNPCFG_MAX_HWPROF  8u
#define PNPCFG_MAX_PFLAGS  32u
#define PNPCFG_MAX_RANGES  32u
#define PNPCFG_MAX_CONFL   16u
#define PNPCFG_MAX_CLIST   4u

typedef struct {
    uint32_t used;
    uint32_t handle;
    uint32_t parent;
    uint32_t flags;
    uint32_t id_len;
    uint8_t  id[MAX_DEVICE_ID_LEN + 1u];
} devnode_slot_t;

typedef struct {
    uint32_t used;
    uint32_t profile_id;
    uint32_t dock_flags;
    uint32_t name_len;
    uint8_t  name[MAX_PROFILE_LEN + 1u];
} hwprof_slot_t;

typedef struct {
    uint32_t used;
    uint32_t dev_handle;
    uint32_t profile_id;
    uint32_t cs_flags;
} hwprof_flag_slot_t;

typedef struct {
    uint32_t used;
    uint32_t dev_handle;
    uint32_t res_type;
    uint32_t base;
    uint32_t end;
    uint32_t ce_flags;
} res_range_slot_t;

typedef struct {
    uint32_t dev_handle;
    uint32_t ce_flags;
    uint32_t cd_flags;
} confl_entry_t;

typedef struct {
    uint32_t signature;
    uint32_t active;
    uint32_t count;
    confl_entry_t entries[PNPCFG_MAX_CONFL];
} confl_list_t;

/* Static storage to stay well inside the 64 KiB wasm stack limit */
static uint8_t            g_io_buf[PNPCFG_IO_CAP];
static uint8_t            g_fixup_buf[MAX_DEVICE_ID_LEN + 1u];
static devnode_slot_t     g_devnodes[PNPCFG_MAX_DEVNODE];
static hwprof_slot_t      g_hwprofs[PNPCFG_MAX_HWPROF];
static hwprof_flag_slot_t g_hwprof_flags[PNPCFG_MAX_PFLAGS];
static res_range_slot_t   g_ranges[PNPCFG_MAX_RANGES];
static confl_list_t       g_clists[PNPCFG_MAX_CLIST];

static uint32_t g_initialized;
static uint32_t g_next_dev_handle;
static uint32_t g_gen_instance_seq;
static uint32_t g_last_devinst;
static uint32_t g_current_hwprof;
static uint32_t g_dock_present;
static uint32_t g_last_cr;
static uint32_t g_stat_calls;
static uint32_t g_stat_errors;
static uint32_t g_stat_conflicts_found;

/* Byte helpers avoid compiler emission of libc memcpy/memset imports */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t is_invalid_devid_char(uint32_t ch) {
    /* From base/pnp/cfgmgr32/util.c (INVALID_DEVINST, CopyFixedUpDeviceId) */
    return (ch <= 0x20u || ch > 0x7Fu || ch == (uint32_t)',') ? 1u : 0u;
}

static uint32_t ascii_upper(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return ch - 32u;
    }
    return ch;
}

static uint32_t bytes_equal(const uint8_t *a, uint32_t a_len,
                            const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0; i < a_len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t record_cr(uint32_t cr) {
    g_last_cr = cr;
    if (cr != CR_SUCCESS) {
        g_stat_errors++;
    }
    return cr;
}

static uint32_t fixup_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        uint32_t ch = ascii_upper((uint32_t)src[i]);
        if (is_invalid_devid_char(ch)) {
            ch = (uint32_t)'_';
        }
        dst[i] = (uint8_t)ch;
    }
    dst[len] = 0;
    return len;
}

/* Implements IsLegalDeviceId from base/pnp/lib/cutil.c */
static uint32_t is_legal_devid_bytes(const uint8_t *buf, uint32_t len, uint32_t allow_empty) {
    uint32_t i;
    uint32_t comp_len = 0u;
    uint32_t comps = 1u;

    if (len == 0u) {
        return allow_empty ? 1u : 0u;
    }
    if (len > MAX_DEVICE_ID_LEN) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint32_t ch = (uint32_t)buf[i];
        if (is_invalid_devid_char(ch)) {
            return 0u;
        }
        if (ch == (uint32_t)'\\') {
            if (comp_len == 0u) {
                return 0u;
            }
            comp_len = 0u;
            comps++;
        } else {
            comp_len++;
        }
    }
    if (comp_len == 0u) {
        return 0u;
    }
    return (comps == 3u) ? 1u : 0u;
}

static uint32_t find_devnode_by_handle(uint32_t handle) {
    uint32_t i;
    for (i = 0; i < PNPCFG_MAX_DEVNODE; i++) {
        if (g_devnodes[i].used && g_devnodes[i].handle == handle) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

static uint32_t find_devnode_by_id(const uint8_t *id, uint32_t len) {
    uint32_t i;
    for (i = 0; i < PNPCFG_MAX_DEVNODE; i++) {
        if (g_devnodes[i].used &&
            bytes_equal(g_devnodes[i].id, g_devnodes[i].id_len, id, len)) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

static uint32_t find_hwprof_by_id(uint32_t profile_id) {
    uint32_t i;
    for (i = 0; i < PNPCFG_MAX_HWPROF; i++) {
        if (g_hwprofs[i].used && g_hwprofs[i].profile_id == profile_id) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

static void init_state(void) {
    static const uint8_t root_id[] = "HTREE\\ROOT\\0";
    static const uint8_t def_prof[] = "Profile 1";
    uint32_t i;

    zero_bytes(g_io_buf, PNPCFG_IO_CAP);
    zero_bytes(g_fixup_buf, MAX_DEVICE_ID_LEN + 1u);
    for (i = 0; i < PNPCFG_MAX_DEVNODE; i++) {
        g_devnodes[i].used = 0u;
        g_devnodes[i].handle = 0u;
        g_devnodes[i].parent = 0u;
        g_devnodes[i].flags = 0u;
        g_devnodes[i].id_len = 0u;
        zero_bytes(g_devnodes[i].id, MAX_DEVICE_ID_LEN + 1u);
    }
    for (i = 0; i < PNPCFG_MAX_HWPROF; i++) {
        g_hwprofs[i].used = 0u;
        g_hwprofs[i].profile_id = 0u;
        g_hwprofs[i].dock_flags = 0u;
        g_hwprofs[i].name_len = 0u;
        zero_bytes(g_hwprofs[i].name, MAX_PROFILE_LEN + 1u);
    }
    for (i = 0; i < PNPCFG_MAX_PFLAGS; i++) {
        g_hwprof_flags[i].used = 0u;
        g_hwprof_flags[i].dev_handle = 0u;
        g_hwprof_flags[i].profile_id = 0u;
        g_hwprof_flags[i].cs_flags = 0u;
    }
    for (i = 0; i < PNPCFG_MAX_RANGES; i++) {
        g_ranges[i].used = 0u;
        g_ranges[i].dev_handle = 0u;
        g_ranges[i].res_type = 0u;
        g_ranges[i].base = 0u;
        g_ranges[i].end = 0u;
        g_ranges[i].ce_flags = 0u;
    }
    for (i = 0; i < PNPCFG_MAX_CLIST; i++) {
        g_clists[i].signature = 0u;
        g_clists[i].active = 0u;
        g_clists[i].count = 0u;
    }

    /* Seed root devnode (handle 1) */
    g_devnodes[0].used = 1u;
    g_devnodes[0].handle = 1u;
    g_devnodes[0].parent = 0u;
    g_devnodes[0].flags = CM_CREATE_DEVNODE_NORMAL;
    g_devnodes[0].id_len = 12u;
    copy_bytes(g_devnodes[0].id, root_id, 12u);
    g_devnodes[0].id[12] = 0;

    /* Seed default hardware profile 0 */
    g_hwprofs[0].used = 1u;
    g_hwprofs[0].profile_id = 0u;
    g_hwprofs[0].dock_flags = CM_HWPI_NOT_DOCKABLE;
    g_hwprofs[0].name_len = 9u;
    copy_bytes(g_hwprofs[0].name, def_prof, 9u);
    g_hwprofs[0].name[9] = 0;

    g_next_dev_handle = 2u;
    g_gen_instance_seq = 0u;
    g_last_devinst = 1u;
    g_current_hwprof = 0u;
    g_dock_present = 0u;
    g_last_cr = CR_SUCCESS;
    g_stat_calls = 0u;
    g_stat_errors = 0u;
    g_stat_conflicts_found = 0u;
    g_initialized = 1u;
}

static void ensure_init(void) {
    if (!g_initialized) {
        init_state();
    }
}

WASM_EXPORT void pnpcfg_reset(void) {
    init_state();
}

WASM_EXPORT uint32_t pnpcfg_get_buf_ptr(void) {
    ensure_init();
    return (uint32_t)(&g_io_buf[0]);
}

WASM_EXPORT uint32_t pnpcfg_get_buf_cap(void) {
    return PNPCFG_IO_CAP;
}

WASM_EXPORT uint32_t pnpcfg_invalid_devinst_char(uint32_t ch) {
    return is_invalid_devid_char(ch);
}

WASM_EXPORT uint32_t pnpcfg_fixup_device_id(uint32_t len) {
    ensure_init();
    g_stat_calls++;
    if (len >= PNPCFG_IO_CAP) {
        len = PNPCFG_IO_CAP - 1u;
    }
    return fixup_copy(g_io_buf, g_io_buf, len);
}

WASM_EXPORT uint32_t pnpcfg_is_legal_device_id(uint32_t len, uint32_t allow_empty) {
    ensure_init();
    g_stat_calls++;
    if (len >= PNPCFG_IO_CAP) {
        return 0u;
    }
    return is_legal_devid_bytes(g_io_buf, len, allow_empty);
}

/* Validation rules from base/pnp/cfgmgr32/devnode.c CM_Create_DevNode_ExW */
WASM_EXPORT uint32_t pnpcfg_validate_create_devnode_flags(uint32_t ulFlags) {
    ensure_init();
    g_stat_calls++;
    if ((ulFlags & ~CM_CREATE_DEVNODE_BITS) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    if ((ulFlags & CM_CREATE_DEVNODE_NO_WAIT_INSTALL) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    return record_cr(CR_SUCCESS);
}

/* Validation rules from base/pnp/cfgmgr32/traverse.c CM_Locate_DevNode_ExW */
WASM_EXPORT uint32_t pnpcfg_validate_locate_devnode_flags(uint32_t ulFlags) {
    ensure_init();
    g_stat_calls++;
    if ((ulFlags & ~CM_LOCATE_DEVNODE_BITS) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_create_devnode(uint32_t parent_handle,
                                           uint32_t name_len,
                                           uint32_t ulFlags) {
    static const uint8_t root_prefix[] = "ROOT\\";
    uint32_t slot = 0xFFFFFFFFu;
    uint32_t i;
    uint32_t final_len;

    ensure_init();
    g_stat_calls++;

    if (parent_handle == 0u) {
        return record_cr(CR_INVALID_DEVINST);
    }
    if (name_len == 0u || name_len >= MAX_DEVICE_ID_LEN || name_len >= PNPCFG_IO_CAP) {
        return record_cr(CR_INVALID_DEVICE_ID);
    }
    if ((ulFlags & ~CM_CREATE_DEVNODE_BITS) != 0u ||
        (ulFlags & CM_CREATE_DEVNODE_NO_WAIT_INSTALL) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    if (find_devnode_by_handle(parent_handle) == 0xFFFFFFFFu) {
        return record_cr(CR_INVALID_DEVNODE);
    }

    if ((ulFlags & CM_CREATE_DEVNODE_GENERATE_ID) != 0u) {
        /* Build ROOT\<fixed_id>\0000 style ID per devnode.c comment */
        uint32_t seq = g_gen_instance_seq;
        if (name_len + 10u >= MAX_DEVICE_ID_LEN) {
            return record_cr(CR_INVALID_DEVICE_ID);
        }
        copy_bytes(g_fixup_buf, root_prefix, 5u);
        for (i = 0; i < name_len; i++) {
            uint32_t ch = ascii_upper((uint32_t)g_io_buf[i]);
            if (is_invalid_devid_char(ch) || ch == (uint32_t)'\\') {
                ch = (uint32_t)'_';
            }
            g_fixup_buf[5u + i] = (uint8_t)ch;
        }
        final_len = 5u + name_len;
        g_fixup_buf[final_len++] = (uint8_t)'\\';
        g_fixup_buf[final_len++] = (uint8_t)('0' + ((seq / 1000u) % 10u));
        g_fixup_buf[final_len++] = (uint8_t)('0' + ((seq / 100u) % 10u));
        g_fixup_buf[final_len++] = (uint8_t)('0' + ((seq / 10u) % 10u));
        g_fixup_buf[final_len++] = (uint8_t)('0' + (seq % 10u));
        g_fixup_buf[final_len] = 0;
        g_gen_instance_seq = seq + 1u;
    } else {
        final_len = fixup_copy(g_fixup_buf, g_io_buf, name_len);
        if (!is_legal_devid_bytes(g_fixup_buf, final_len, 0u)) {
            return record_cr(CR_INVALID_DEVINST);
        }
    }

    if (find_devnode_by_id(g_fixup_buf, final_len) != 0xFFFFFFFFu) {
        return record_cr(CR_ALREADY_SUCH_DEVNODE);
    }
    for (i = 0; i < PNPCFG_MAX_DEVNODE; i++) {
        if (!g_devnodes[i].used) {
            slot = i;
            break;
        }
    }
    if (slot == 0xFFFFFFFFu) {
        return record_cr(CR_OUT_OF_MEMORY);
    }

    g_devnodes[slot].used = 1u;
    g_devnodes[slot].handle = g_next_dev_handle++;
    g_devnodes[slot].parent = parent_handle;
    g_devnodes[slot].flags = ulFlags;
    g_devnodes[slot].id_len = final_len;
    copy_bytes(g_devnodes[slot].id, g_fixup_buf, final_len + 1u);
    g_last_devinst = g_devnodes[slot].handle;
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_locate_devnode(uint32_t name_len, uint32_t ulFlags) {
    uint32_t idx;
    uint32_t final_len;

    ensure_init();
    g_stat_calls++;

    if ((ulFlags & ~CM_LOCATE_DEVNODE_BITS) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    if (name_len == 0u) {
        g_last_devinst = 1u;
        return record_cr(CR_SUCCESS);
    }
    if (name_len >= MAX_DEVICE_ID_LEN || name_len >= PNPCFG_IO_CAP) {
        return record_cr(CR_INVALID_DEVICE_ID);
    }

    final_len = fixup_copy(g_fixup_buf, g_io_buf, name_len);
    if (!is_legal_devid_bytes(g_fixup_buf, final_len, 0u)) {
        return record_cr(CR_INVALID_DEVICE_ID);
    }
    idx = find_devnode_by_id(g_fixup_buf, final_len);
    if (idx == 0xFFFFFFFFu) {
        return record_cr(CR_NO_SUCH_DEVNODE);
    }
    if (((g_devnodes[idx].flags & CM_CREATE_DEVNODE_PHANTOM) != 0u) &&
        ((ulFlags & CM_LOCATE_DEVNODE_PHANTOM) == 0u)) {
        return record_cr(CR_NO_SUCH_DEVNODE);
    }
    g_last_devinst = g_devnodes[idx].handle;
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_get_last_devinst(void) {
    ensure_init();
    return g_last_devinst;
}

WASM_EXPORT uint32_t pnpcfg_get_devnode_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    for (i = 0; i < PNPCFG_MAX_DEVNODE; i++) {
        if (g_devnodes[i].used) {
            count++;
        }
    }
    return count;
}

/* Hardware profile helpers (base/pnp/cfgmgr32/hwprof.c) */
WASM_EXPORT void pnpcfg_set_dock_present(uint32_t present) {
    ensure_init();
    g_stat_calls++;
    g_dock_present = present ? 1u : 0u;
    record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_is_dock_present(void) {
    ensure_init();
    g_stat_calls++;
    record_cr(CR_SUCCESS);
    return g_dock_present;
}

WASM_EXPORT uint32_t pnpcfg_register_hwprof(uint32_t profile_id,
                                            uint32_t dock_flags,
                                            uint32_t name_len) {
    uint32_t i;
    uint32_t idx;

    ensure_init();
    g_stat_calls++;

    if ((dock_flags & ~(CM_HWPI_UNDOCKED | CM_HWPI_DOCKED)) != 0u) {
        return record_cr(CR_INVALID_DATA);
    }
    if (name_len >= MAX_PROFILE_LEN || name_len >= PNPCFG_IO_CAP) {
        return record_cr(CR_BUFFER_SMALL);
    }

    idx = find_hwprof_by_id(profile_id);
    if (idx == 0xFFFFFFFFu) {
        for (i = 0; i < PNPCFG_MAX_HWPROF; i++) {
            if (!g_hwprofs[i].used) {
                idx = i;
                break;
            }
        }
    }
    if (idx == 0xFFFFFFFFu) {
        return record_cr(CR_NO_MORE_HW_PROFILES);
    }

    g_hwprofs[idx].used = 1u;
    g_hwprofs[idx].profile_id = profile_id;
    g_hwprofs[idx].dock_flags = dock_flags;
    g_hwprofs[idx].name_len = name_len;
    copy_bytes(g_hwprofs[idx].name, g_io_buf, name_len);
    g_hwprofs[idx].name[name_len] = 0;
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_set_current_hwprof(uint32_t profile_id, uint32_t ulFlags) {
    ensure_init();
    g_stat_calls++;
    if (ulFlags != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    if (find_hwprof_by_id(profile_id) == 0xFFFFFFFFu) {
        return record_cr(CR_NO_SUCH_VALUE);
    }
    g_current_hwprof = profile_id;
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_get_current_hwprof(void) {
    ensure_init();
    return g_current_hwprof;
}

WASM_EXPORT uint32_t pnpcfg_get_hwprof_info_flags(uint32_t index) {
    uint32_t idx;
    ensure_init();
    g_stat_calls++;
    if (index == 0xFFFFFFFFu) {
        idx = find_hwprof_by_id(g_current_hwprof);
    } else if (index < PNPCFG_MAX_HWPROF && g_hwprofs[index].used) {
        idx = index;
    } else {
        idx = 0xFFFFFFFFu;
    }
    if (idx == 0xFFFFFFFFu) {
        record_cr(CR_NO_SUCH_VALUE);
        return 0xFFFFFFFFu;
    }
    record_cr(CR_SUCCESS);
    return g_hwprofs[idx].dock_flags;
}

WASM_EXPORT uint32_t pnpcfg_set_hwprof_flags(uint32_t dev_name_len,
                                             uint32_t profile_id,
                                             uint32_t cs_flags,
                                             uint32_t ulFlags) {
    uint32_t final_len;
    uint32_t dev_idx;
    uint32_t dev_handle;
    uint32_t i;
    uint32_t slot = 0xFFFFFFFFu;

    ensure_init();
    g_stat_calls++;

    if ((ulFlags & ~CM_SET_HW_PROF_FLAGS_BITS) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    if ((cs_flags & ~CSCONFIGFLAG_BITS) != 0u) {
        return record_cr(CR_INVALID_DATA);
    }
    if (dev_name_len == 0u || dev_name_len >= MAX_DEVICE_ID_LEN || dev_name_len >= PNPCFG_IO_CAP) {
        return record_cr(CR_INVALID_DEVICE_ID);
    }
    final_len = fixup_copy(g_fixup_buf, g_io_buf, dev_name_len);
    if (!is_legal_devid_bytes(g_fixup_buf, final_len, 0u)) {
        return record_cr(CR_INVALID_DEVICE_ID);
    }

    dev_idx = find_devnode_by_id(g_fixup_buf, final_len);
    if (dev_idx == 0xFFFFFFFFu) {
        return record_cr(CR_NO_SUCH_DEVNODE);
    }
    dev_handle = g_devnodes[dev_idx].handle;
    if (profile_id == 0u) {
        profile_id = g_current_hwprof;
    }

    for (i = 0; i < PNPCFG_MAX_PFLAGS; i++) {
        if (g_hwprof_flags[i].used &&
            g_hwprof_flags[i].dev_handle == dev_handle &&
            g_hwprof_flags[i].profile_id == profile_id) {
            g_hwprof_flags[i].cs_flags = cs_flags;
            return record_cr(CR_SUCCESS);
        }
        if (!g_hwprof_flags[i].used && slot == 0xFFFFFFFFu) {
            slot = i;
        }
    }
    if (slot == 0xFFFFFFFFu) {
        return record_cr(CR_OUT_OF_MEMORY);
    }

    g_hwprof_flags[slot].used = 1u;
    g_hwprof_flags[slot].dev_handle = dev_handle;
    g_hwprof_flags[slot].profile_id = profile_id;
    g_hwprof_flags[slot].cs_flags = cs_flags;
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_get_hwprof_flags(uint32_t dev_name_len,
                                             uint32_t profile_id,
                                             uint32_t ulFlags) {
    uint32_t final_len;
    uint32_t dev_idx;
    uint32_t dev_handle;
    uint32_t i;

    ensure_init();
    g_stat_calls++;

    if (ulFlags != 0u) {
        record_cr(CR_INVALID_FLAG);
        return 0xFFFFFFFFu;
    }
    if (dev_name_len == 0u || dev_name_len >= MAX_DEVICE_ID_LEN || dev_name_len >= PNPCFG_IO_CAP) {
        record_cr(CR_INVALID_DEVICE_ID);
        return 0xFFFFFFFFu;
    }
    final_len = fixup_copy(g_fixup_buf, g_io_buf, dev_name_len);
    if (!is_legal_devid_bytes(g_fixup_buf, final_len, 0u)) {
        record_cr(CR_INVALID_DEVICE_ID);
        return 0xFFFFFFFFu;
    }

    dev_idx = find_devnode_by_id(g_fixup_buf, final_len);
    if (dev_idx == 0xFFFFFFFFu) {
        record_cr(CR_NO_SUCH_DEVNODE);
        return 0xFFFFFFFFu;
    }
    dev_handle = g_devnodes[dev_idx].handle;
    if (profile_id == 0u) {
        profile_id = g_current_hwprof;
    }

    for (i = 0; i < PNPCFG_MAX_PFLAGS; i++) {
        if (g_hwprof_flags[i].used &&
            g_hwprof_flags[i].dev_handle == dev_handle &&
            g_hwprof_flags[i].profile_id == profile_id) {
            record_cr(CR_SUCCESS);
            return g_hwprof_flags[i].cs_flags;
        }
    }
    record_cr(CR_SUCCESS);
    return 0u;
}

/* Resource conflict list helpers (base/pnp/cfgmgr32/conflist.c) */
WASM_EXPORT uint32_t pnpcfg_validate_resdes_width_flags(uint32_t ulFlags) {
    ensure_init();
    g_stat_calls++;
    if ((ulFlags & ~CM_RESDES_WIDTH_BITS) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    if (((ulFlags & CM_RESDES_WIDTH_32) != 0u) &&
        ((ulFlags & CM_RESDES_WIDTH_64) != 0u)) {
        return record_cr(CR_INVALID_FLAG);
    }
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_convert_ce_to_cd_flags(uint32_t pnp_ce_flags) {
    /* Exact mapping from CM_Get_Resource_Conflict_DetailsW in conflist.c */
    uint32_t cd_flags = 0u;
    if ((pnp_ce_flags & PNP_CE_LEGACY_DRIVER) != 0u) {
        cd_flags |= CM_CDFLAGS_DRIVER;
    }
    if ((pnp_ce_flags & PNP_CE_ROOT_OWNED) != 0u) {
        cd_flags |= CM_CDFLAGS_ROOT_OWNED;
    }
    if (((pnp_ce_flags & PNP_CE_TRANSLATE_FAILED) != 0u) ||
        ((pnp_ce_flags & PNP_CE_ROOT_OWNED) != 0u)) {
        cd_flags |= CM_CDFLAGS_RESERVED;
    }
    return cd_flags;
}

WASM_EXPORT uint32_t pnpcfg_validate_conflict_details_mask(uint32_t mask) {
    ensure_init();
    g_stat_calls++;
    if (mask == 0u || (mask & ~CM_CDMASK_VALID) != 0u) {
        return record_cr(CR_INVALID_FLAG);
    }
    return record_cr(CR_SUCCESS);
}

WASM_EXPORT uint32_t pnpcfg_add_resource_range(uint32_t dev_handle,
                                               uint32_t res_type,
                                               uint32_t base,
                                               uint32_t end,
                                               uint32_t ce_flags) {
    uint32_t i;
    ensure_init();
    g_stat_calls++;

    if (res_type == ResType_All) {
        return record_cr(CR_INVALID_RESOURCEID);
    }
    if (base > end) {
        return record_cr(CR_INVALID_RANGE);
    }
    if (((ce_flags & PNP_CE_LEGACY_DRIVER) == 0u) &&
        (find_devnode_by_handle(dev_handle) == 0xFFFFFFFFu)) {
        return record_cr(CR_INVALID_DEVINST);
    }
    for (i = 0; i < PNPCFG_MAX_RANGES; i++) {
        if (!g_ranges[i].used) {
            g_ranges[i].used = 1u;
            g_ranges[i].dev_handle = dev_handle;
            g_ranges[i].res_type = res_type;
            g_ranges[i].base = base;
            g_ranges[i].end = end;
            g_ranges[i].ce_flags = ce_flags;
            return record_cr(CR_SUCCESS);
        }
    }
    return record_cr(CR_OUT_OF_MEMORY);
}

static confl_list_t *resolve_clist_handle(uint32_t cl_handle) {
    uint32_t idx;
    if (cl_handle == 0u || cl_handle > PNPCFG_MAX_CLIST) {
        return (confl_list_t *)0;
    }
    idx = cl_handle - 1u;
    if (!g_clists[idx].active ||
        g_clists[idx].signature != CM_PRIVATE_CONFLIST_SIGNATURE) {
        return (confl_list_t *)0;
    }
    return &g_clists[idx];
}

WASM_EXPORT uint32_t pnpcfg_query_conflict_list(uint32_t dev_handle,
                                                uint32_t res_type,
                                                uint32_t base,
                                                uint32_t end,
                                                uint32_t width_flags) {
    uint32_t cl_idx = 0xFFFFFFFFu;
    uint32_t i;
    confl_list_t *cl;

    ensure_init();
    g_stat_calls++;

    if (dev_handle == 0u || find_devnode_by_handle(dev_handle) == 0xFFFFFFFFu) {
        record_cr(CR_INVALID_DEVINST);
        return 0u;
    }
    if ((width_flags & ~CM_RESDES_WIDTH_BITS) != 0u ||
        (((width_flags & CM_RESDES_WIDTH_32) != 0u) &&
         ((width_flags & CM_RESDES_WIDTH_64) != 0u))) {
        record_cr(CR_INVALID_FLAG);
        return 0u;
    }
    if (res_type == ResType_All) {
        record_cr(CR_INVALID_RESOURCEID);
        return 0u;
    }
    if (base > end) {
        record_cr(CR_INVALID_RANGE);
        return 0u;
    }

    for (i = 0; i < PNPCFG_MAX_CLIST; i++) {
        if (!g_clists[i].active) {
            cl_idx = i;
            break;
        }
    }
    if (cl_idx == 0xFFFFFFFFu) {
        record_cr(CR_OUT_OF_MEMORY);
        return 0u;
    }

    cl = &g_clists[cl_idx];
    cl->active = 1u;
    cl->signature = CM_PRIVATE_CONFLIST_SIGNATURE;
    cl->count = 0u;

    for (i = 0; i < PNPCFG_MAX_RANGES; i++) {
        if (!g_ranges[i].used || g_ranges[i].res_type != res_type) {
            continue;
        }
        if (g_ranges[i].dev_handle == dev_handle &&
            (g_ranges[i].ce_flags & (PNP_CE_ROOT_OWNED | PNP_CE_TRANSLATE_FAILED)) == 0u) {
            continue;
        }
        if (base <= g_ranges[i].end && end >= g_ranges[i].base) {
            if (cl->count < PNPCFG_MAX_CONFL) {
                cl->entries[cl->count].dev_handle =
                    ((g_ranges[i].ce_flags & PNP_CE_LEGACY_DRIVER) != 0u)
                        ? 0xFFFFFFFFu
                        : g_ranges[i].dev_handle;
                cl->entries[cl->count].ce_flags = g_ranges[i].ce_flags;
                cl->entries[cl->count].cd_flags =
                    pnpcfg_convert_ce_to_cd_flags(g_ranges[i].ce_flags);
                cl->count++;
                g_stat_conflicts_found++;
            }
        }
    }

    record_cr(CR_SUCCESS);
    return cl_idx + 1u;
}

WASM_EXPORT uint32_t pnpcfg_get_conflict_count(uint32_t cl_handle) {
    confl_list_t *cl;
    ensure_init();
    g_stat_calls++;
    cl = resolve_clist_handle(cl_handle);
    if (cl == (confl_list_t *)0) {
        record_cr(CR_INVALID_CONFLICT_LIST);
        return 0xFFFFFFFFu;
    }
    record_cr(CR_SUCCESS);
    return cl->count;
}

WASM_EXPORT uint32_t pnpcfg_get_conflict_devinst(uint32_t cl_handle, uint32_t index) {
    confl_list_t *cl;
    ensure_init();
    g_stat_calls++;
    cl = resolve_clist_handle(cl_handle);
    if (cl == (confl_list_t *)0) {
        record_cr(CR_INVALID_CONFLICT_LIST);
        return 0xFFFFFFFFu;
    }
    if (index >= cl->count) {
        record_cr(CR_INVALID_INDEX);
        return 0xFFFFFFFFu;
    }
    record_cr(CR_SUCCESS);
    return cl->entries[index].dev_handle;
}

WASM_EXPORT uint32_t pnpcfg_get_conflict_cd_flags(uint32_t cl_handle, uint32_t index) {
    confl_list_t *cl;
    ensure_init();
    g_stat_calls++;
    cl = resolve_clist_handle(cl_handle);
    if (cl == (confl_list_t *)0) {
        record_cr(CR_INVALID_CONFLICT_LIST);
        return 0xFFFFFFFFu;
    }
    if (index >= cl->count) {
        record_cr(CR_INVALID_INDEX);
        return 0xFFFFFFFFu;
    }
    record_cr(CR_SUCCESS);
    return cl->entries[index].cd_flags;
}

WASM_EXPORT uint32_t pnpcfg_free_conflict_handle(uint32_t cl_handle) {
    confl_list_t *cl;
    ensure_init();
    g_stat_calls++;
    cl = resolve_clist_handle(cl_handle);
    if (cl == (confl_list_t *)0) {
        return record_cr(CR_INVALID_CONFLICT_LIST);
    }
    cl->signature = 0u;
    cl->active = 0u;
    cl->count = 0u;
    return record_cr(CR_SUCCESS);
}

/* Diagnostics and CR_* mapping */
WASM_EXPORT uint32_t pnpcfg_get_last_cr(void) {
    ensure_init();
    return g_last_cr;
}

WASM_EXPORT uint32_t pnpcfg_cr_is_success(uint32_t cr) {
    return (cr == CR_SUCCESS) ? 1u : 0u;
}

WASM_EXPORT uint32_t pnpcfg_cr_category(uint32_t cr) {
    switch (cr) {
    case CR_SUCCESS:
        return PNPCFG_CAT_SUCCESS;
    case CR_DEFAULT:
    case CR_NEED_RESTART:
        return PNPCFG_CAT_INFO;
    case CR_INVALID_POINTER:
    case CR_INVALID_FLAG:
    case CR_INVALID_DEVNODE:
    case CR_INVALID_RES_DES:
    case CR_INVALID_LOG_CONF:
    case CR_INVALID_ARBITRATOR:
    case CR_INVALID_NODELIST:
    case CR_INVALID_RESOURCEID:
    case CR_INVALID_RANGE_LIST:
    case CR_INVALID_RANGE:
    case CR_INVALID_LOAD_TYPE:
    case CR_INVALID_DEVICE_ID:
    case CR_INVALID_DATA:
    case CR_INVALID_API:
    case CR_INVALID_PRIORITY:
    case CR_INVALID_MACHINENAME:
    case CR_INVALID_PROPERTY:
    case CR_INVALID_REFERENCE_STRING:
    case CR_INVALID_CONFLICT_LIST:
    case CR_INVALID_INDEX:
    case CR_INVALID_STRUCTURE_SIZE:
    case CR_WRONG_TYPE:
        return PNPCFG_CAT_INVALID;
    case CR_NO_SUCH_DEVNODE:
    case CR_NO_MORE_LOG_CONF:
    case CR_NO_MORE_RES_DES:
    case CR_NO_SUCH_LOGICAL_DEV:
    case CR_NO_MORE_HW_PROFILES:
    case CR_DEVICE_NOT_THERE:
    case CR_NO_SUCH_VALUE:
    case CR_NO_DEPENDENT:
    case CR_NO_SUCH_REGISTRY_KEY:
    case CR_NO_SUCH_DEVICE_INTERFACE:
    case CR_DLVXD_NOT_FOUND:
        return PNPCFG_CAT_NOTFOUND;
    case CR_ALREADY_SUCH_DEVNODE:
    case CR_REMOVE_VETOED:
    case CR_APM_VETOED:
    case CR_QUERY_VETOED:
    case CR_CANT_SHARE_IRQ:
    case CR_SAME_RESOURCES:
    case CR_CREATE_BLOCKED:
    case CR_NOT_DISABLEABLE:
    case CR_DEVICE_INTERFACE_ACTIVE:
        return PNPCFG_CAT_CONFLICT;
    case CR_OUT_OF_MEMORY:
    case CR_BUFFER_SMALL:
    case CR_FREE_RESOURCES:
    case CR_NO_ARBITRATOR:
    case CR_DEVNODE_HAS_REQS:
        return PNPCFG_CAT_RESOURCE;
    case CR_FAILURE:
    case CR_NO_REGISTRY_HANDLE:
    case CR_REGISTRY_ERROR:
    case CR_DEVLOADER_NOT_READY:
    case CR_REMOTE_COMM_FAILURE:
    case CR_MACHINE_UNAVAILABLE:
    case CR_NO_CM_SERVICES:
    case CR_ACCESS_DENIED:
    case CR_CALL_NOT_IMPLEMENTED:
    case CR_NOT_SYSTEM_VM:
        return PNPCFG_CAT_SYSTEM;
    default:
        return PNPCFG_CAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t pnpcfg_get_stat_calls(void) {
    ensure_init();
    return g_stat_calls;
}

WASM_EXPORT uint32_t pnpcfg_get_stat_errors(void) {
    ensure_init();
    return g_stat_errors;
}

WASM_EXPORT uint32_t pnpcfg_get_stat_conflicts_found(void) {
    ensure_init();
    return g_stat_conflicts_found;
}
