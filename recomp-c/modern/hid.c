/*
 * Modern Windows hid.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows HID SDK contracts:
 *       hidsdi.h   (HidD_GetHidGuid, HIDD_ATTRIBUTES)
 *       hidpi.h    (HIDP_STATUS_*, HIDP_REPORT_TYPE, HIDP_CAPS,
 *                   HIDP_BUTTON_CAPS, HIDP_VALUE_CAPS,
 *                   HIDP_LINK_COLLECTION_NODE, HIDP_DATA,
 *                   HidP_GetCaps, HidP_GetButtonCaps,
 *                   HidP_GetSpecificButtonCaps, HidP_GetValueCaps,
 *                   HidP_GetSpecificValueCaps, HidP_GetLinkCollectionNodes,
 *                   HidP_MaxUsageListLength, HidP_MaxDataListLength,
 *                   HidP_GetUsages, HidP_SetUsages,
 *                   HidP_GetUsageValue, HidP_SetUsageValue,
 *                   HidP_GetScaledUsageValue, HidP_InitializeReportForID)
 *       hidusage.h (HID_USAGE_PAGE_*, generic desktop / keyboard / button)
 *   - USB Device Class Definition for Human Interface Devices (HID) 1.11:
 *       Section 6.2.2 (Report Descriptor short and long item format,
 *       Main/Global/Local tags, Push/Pop state stack, signed/unsigned
 *       little-endian data encoding, bit-order report layout)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/input_io/hid_rawinput.rs
 *       rust/crates/vibe-kernel/src/nt/ext_sys_drivers/bus_hid_input.rs
 *       src/nt/x86hle/modernWin32Dlls.ts
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / HID types (wasm32 ILP32 ABI matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USAGE;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint32_t DWORD;

/* ---- HIDP status codes (hidpi.h, FACILITY_HID_ERROR_CODE = 0x11) ---- */

#define HIDP_STATUS_SUCCESS                 ((NTSTATUS)0x00110000)
#define HIDP_STATUS_NULL                    ((NTSTATUS)0x80110001)
#define HIDP_STATUS_INVALID_PREPARSED_DATA  ((NTSTATUS)0xC0110001)
#define HIDP_STATUS_INVALID_REPORT_TYPE     ((NTSTATUS)0xC0110002)
#define HIDP_STATUS_INVALID_REPORT_LENGTH   ((NTSTATUS)0xC0110003)
#define HIDP_STATUS_USAGE_NOT_FOUND         ((NTSTATUS)0xC0110004)
#define HIDP_STATUS_VALUE_OUT_OF_RANGE      ((NTSTATUS)0xC0110005)
#define HIDP_STATUS_BAD_LOG_PHY_VALUES      ((NTSTATUS)0xC0110006)
#define HIDP_STATUS_BUFFER_TOO_SMALL        ((NTSTATUS)0xC0110007)
#define HIDP_STATUS_INTERNAL_ERROR          ((NTSTATUS)0xC0110008)
#define HIDP_STATUS_I8042_TRANS_UNKNOWN     ((NTSTATUS)0xC0110009)
#define HIDP_STATUS_INCOMPATIBLE_REPORT_ID  ((NTSTATUS)0xC011000A)
#define HIDP_STATUS_NOT_VALUE_ARRAY         ((NTSTATUS)0xC011000B)
#define HIDP_STATUS_IS_VALUE_ARRAY          ((NTSTATUS)0xC011000C)
#define HIDP_STATUS_DATA_INDEX_NOT_FOUND    ((NTSTATUS)0xC011000D)
#define HIDP_STATUS_DATA_INDEX_OUT_OF_RANGE ((NTSTATUS)0xC011000E)
#define HIDP_STATUS_BUTTON_NOT_PRESSED      ((NTSTATUS)0xC011000F)
#define HIDP_STATUS_REPORT_DOES_NOT_EXIST   ((NTSTATUS)0xC0110010)
#define HIDP_STATUS_NOT_IMPLEMENTED         ((NTSTATUS)0xC0110020)

/* ---- HIDP_REPORT_TYPE ---- */

#define HidP_Input   0
#define HidP_Output  1
#define HidP_Feature 2

/* ---- USB HID 1.11 item types ---- */

#define HID_ITEM_TYPE_MAIN     0
#define HID_ITEM_TYPE_GLOBAL   1
#define HID_ITEM_TYPE_LOCAL    2
#define HID_ITEM_TYPE_RESERVED 3

/* Main item tags */
#define HID_MAIN_INPUT          8
#define HID_MAIN_OUTPUT         9
#define HID_MAIN_COLLECTION     10
#define HID_MAIN_FEATURE        11
#define HID_MAIN_END_COLLECTION 12

/* Main item bitfield flags (USB HID 1.11 section 6.2.2.5) */
#define HID_MAIN_FLAG_CONSTANT   0x0001u
#define HID_MAIN_FLAG_VARIABLE   0x0002u
#define HID_MAIN_FLAG_RELATIVE   0x0004u
#define HID_MAIN_FLAG_WRAP       0x0008u
#define HID_MAIN_FLAG_NONLINEAR  0x0010u
#define HID_MAIN_FLAG_NOPREF     0x0020u
#define HID_MAIN_FLAG_NULLSTATE  0x0040u
#define HID_MAIN_FLAG_VOLATILE   0x0080u
#define HID_MAIN_FLAG_BUFFERED   0x0100u

/* Global item tags */
#define HID_GLOBAL_USAGE_PAGE    0
#define HID_GLOBAL_LOGICAL_MIN   1
#define HID_GLOBAL_LOGICAL_MAX   2
#define HID_GLOBAL_PHYSICAL_MIN  3
#define HID_GLOBAL_PHYSICAL_MAX  4
#define HID_GLOBAL_UNIT_EXP      5
#define HID_GLOBAL_UNIT          6
#define HID_GLOBAL_REPORT_SIZE   7
#define HID_GLOBAL_REPORT_ID     8
#define HID_GLOBAL_REPORT_COUNT  9
#define HID_GLOBAL_PUSH          10
#define HID_GLOBAL_POP           11

/* Local item tags */
#define HID_LOCAL_USAGE            0
#define HID_LOCAL_USAGE_MIN        1
#define HID_LOCAL_USAGE_MAX        2
#define HID_LOCAL_DESIGNATOR_INDEX 3
#define HID_LOCAL_DESIGNATOR_MIN   4
#define HID_LOCAL_DESIGNATOR_MAX   5
#define HID_LOCAL_STRING_INDEX     7
#define HID_LOCAL_STRING_MIN       8
#define HID_LOCAL_STRING_MAX       9
#define HID_LOCAL_DELIMITER        10

/* ---- Windows HIDP structures (exact ILP32 hidpi.h layouts) ---- */

typedef struct {
    DWORD  Data1;
    USHORT Data2;
    USHORT Data3;
    BYTE   Data4[8];
} HID_GUID;

typedef struct {
    ULONG  Size;
    USHORT VendorID;
    USHORT ProductID;
    USHORT VersionNumber;
    USHORT Reserved;
} HIDD_ATTRIBUTES;

typedef struct {
    USAGE  Usage;
    USAGE  UsagePage;
    USHORT InputReportByteLength;
    USHORT OutputReportByteLength;
    USHORT FeatureReportByteLength;
    USHORT Reserved[17];
    USHORT NumberLinkCollectionNodes;
    USHORT NumberInputButtonCaps;
    USHORT NumberInputValueCaps;
    USHORT NumberInputDataIndices;
    USHORT NumberOutputButtonCaps;
    USHORT NumberOutputValueCaps;
    USHORT NumberOutputDataIndices;
    USHORT NumberFeatureButtonCaps;
    USHORT NumberFeatureValueCaps;
    USHORT NumberFeatureDataIndices;
} HIDP_CAPS;

typedef struct {
    USAGE  UsageMin;
    USAGE  UsageMax;
    USHORT StringMin;
    USHORT StringMax;
    USHORT DesignatorMin;
    USHORT DesignatorMax;
    USHORT DataIndexMin;
    USHORT DataIndexMax;
} HIDP_RANGE;

typedef struct {
    USAGE  Usage;
    USAGE  Reserved1;
    USHORT StringIndex;
    USHORT Reserved2;
    USHORT DesignatorIndex;
    USHORT Reserved3;
    USHORT DataIndex;
    USHORT Reserved4;
} HIDP_NOT_RANGE;

typedef struct {
    USAGE   UsagePage;
    BYTE    ReportID;
    BOOLEAN IsAlias;
    USHORT  BitField;
    USHORT  LinkCollection;
    USAGE   LinkUsage;
    USAGE   LinkUsagePage;
    BOOLEAN IsRange;
    BOOLEAN IsStringRange;
    BOOLEAN IsDesignatorRange;
    BOOLEAN IsAbsolute;
    ULONG   Reserved[10];
    union {
        HIDP_RANGE     Range;
        HIDP_NOT_RANGE NotRange;
    };
} HIDP_BUTTON_CAPS;

typedef struct {
    USAGE   UsagePage;
    BYTE    ReportID;
    BOOLEAN IsAlias;
    USHORT  BitField;
    USHORT  LinkCollection;
    USAGE   LinkUsage;
    USAGE   LinkUsagePage;
    BOOLEAN IsRange;
    BOOLEAN IsStringRange;
    BOOLEAN IsDesignatorRange;
    BOOLEAN IsAbsolute;
    BOOLEAN HasNull;
    BYTE    Reserved;
    USHORT  BitSize;
    USHORT  ReportCount;
    USHORT  Reserved2[5];
    ULONG   UnitsExp;
    ULONG   Units;
    LONG    LogicalMin;
    LONG    LogicalMax;
    LONG    PhysicalMin;
    LONG    PhysicalMax;
    union {
        HIDP_RANGE     Range;
        HIDP_NOT_RANGE NotRange;
    };
} HIDP_VALUE_CAPS;

typedef struct {
    USAGE  LinkUsage;
    USAGE  LinkUsagePage;
    USHORT Parent;
    USHORT NumberOfChildren;
    USHORT NextSibling;
    USHORT FirstChild;
    ULONG  Flags; /* bits 0..7 CollectionType, bit 8 IsAlias */
} HIDP_LINK_COLLECTION_NODE;

typedef struct {
    USHORT DataIndex;
    USHORT Reserved;
    union {
        ULONG   RawValue;
        BOOLEAN On;
    };
} HIDP_DATA;

typedef struct {
    BYTE   Prefix;
    BYTE   Type;
    BYTE   Tag;
    BYTE   Size;
    BYTE   IsLong;
    BYTE   LongTag;
    USHORT Reserved;
    ULONG  UnsignedData;
    LONG   SignedData;
    ULONG  ItemLength;
} HID_ITEM_INFO;

_Static_assert(sizeof(HIDP_CAPS) == 64, "HIDP_CAPS must be 64 bytes");
_Static_assert(sizeof(HIDP_BUTTON_CAPS) == 72, "HIDP_BUTTON_CAPS must be 72 bytes");
_Static_assert(sizeof(HIDP_VALUE_CAPS) == 72, "HIDP_VALUE_CAPS must be 72 bytes");
_Static_assert(sizeof(HIDP_LINK_COLLECTION_NODE) == 16, "HIDP_LINK_COLLECTION_NODE must be 16 bytes");
_Static_assert(sizeof(HIDP_DATA) == 8, "HIDP_DATA must be 8 bytes");
_Static_assert(sizeof(HIDD_ATTRIBUTES) == 12, "HIDD_ATTRIBUTES must be 12 bytes");

/* ---- Static pool configuration ---- */

#define HID_MAX_SLOTS        16
#define HID_MAX_STACK        16
#define HID_MAX_COLLECTIONS  32
#define HID_MAX_CAPS         64
#define HID_MAX_REPORT_IDS   16
#define HID_MAX_LOCAL_USAGES 32
#define HID_SCRATCH_SIZE     8192

#define HID_LINK_COLLECTION_ROOT 0u

/* Internal placement record so GetUsages/GetUsageValue know exact bit offsets. */
typedef struct {
    BYTE   report_type;
    BYTE   report_id;
    BYTE   is_button;
    BYTE   is_array;
    BYTE   is_signed;
    BYTE   reserved;
    USHORT cap_index;
    USHORT bit_offset; /* relative to report payload (after optional ReportID byte) */
    USHORT bit_size;
    USHORT report_count;
} HID_FIELD_LOC;

typedef struct {
    USAGE usage_page;
    LONG  logical_min;
    LONG  logical_max;
    LONG  physical_min;
    LONG  physical_max;
    ULONG unit_exp;
    ULONG unit;
    ULONG report_size;
    BYTE  report_id;
    BYTE  pad[3];
    ULONG report_count;
} HID_GLOBAL_STATE;

typedef struct {
    ULONG  usages[HID_MAX_LOCAL_USAGES];
    BYTE   usage_has_page[HID_MAX_LOCAL_USAGES];
    ULONG  usage_count;
    ULONG  usage_min;
    ULONG  usage_max;
    BYTE   has_usage_min;
    BYTE   has_usage_max;
    BYTE   usage_min_has_page;
    BYTE   usage_max_has_page;
    USHORT designator_index;
    USHORT designator_min;
    USHORT designator_max;
    BYTE   has_designator_index;
    BYTE   has_designator_range;
    USHORT string_index;
    USHORT string_min;
    USHORT string_max;
    BYTE   has_string_index;
    BYTE   has_string_range;
    ULONG  delimiter_depth;
} HID_LOCAL_STATE;

typedef struct {
    BYTE  used;
    BYTE  report_id;
    USHORT pad;
    ULONG bits[3]; /* Input, Output, Feature */
} HID_REPORT_BITS;

typedef struct {
    BYTE in_use;
    BYTE uses_report_ids;
    USHORT collection_count;
    USHORT btn_count[3];
    USHORT val_count[3];
    USHORT data_index_count[3];
    USHORT field_count[3];
    HIDP_LINK_COLLECTION_NODE collections[HID_MAX_COLLECTIONS];
    HIDP_BUTTON_CAPS btn_caps[3][HID_MAX_CAPS];
    HIDP_VALUE_CAPS  val_caps[3][HID_MAX_CAPS];
    HID_FIELD_LOC    fields[3][HID_MAX_CAPS];
    HID_REPORT_BITS  report_bits[HID_MAX_REPORT_IDS];
    BYTE             report_bit_count;
} HID_PREPARSED_SLOT;

static HID_PREPARSED_SLOT g_slots[HID_MAX_SLOTS];
static BYTE g_scratch[HID_SCRATCH_SIZE];

/* ---- Freestanding memory helpers ---- */

INTERNAL void hid_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void hid_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void *memcpy(void *dst, const void *src, size_t n) {
    hid_copy(dst, src, n);
    return dst;
}

INTERNAL void *memset(void *dst, int c, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = (BYTE)c;
    }
    return dst;
}

INTERNAL HID_PREPARSED_SLOT *hid_slot_from_handle(ULONG handle) {
    if (handle == 0) {
        return (HID_PREPARSED_SLOT *)0;
    }
    uintptr_t base = (uintptr_t)&g_slots[0];
    uintptr_t end  = base + sizeof(g_slots);
    uintptr_t ptr  = (uintptr_t)handle;
    if (ptr < base || ptr >= end) {
        return (HID_PREPARSED_SLOT *)0;
    }
    size_t off = (size_t)(ptr - base);
    if ((off % sizeof(HID_PREPARSED_SLOT)) != 0) {
        return (HID_PREPARSED_SLOT *)0;
    }
    HID_PREPARSED_SLOT *slot = &g_slots[off / sizeof(HID_PREPARSED_SLOT)];
    if (!slot->in_use) {
        return (HID_PREPARSED_SLOT *)0;
    }
    return slot;
}

INTERNAL ULONG decode_unsigned(const BYTE *data, BYTE size) {
    ULONG v = 0;
    for (BYTE i = 0; i < size && i < 4; i++) {
        v |= ((ULONG)data[i]) << (i * 8u);
    }
    return v;
}

INTERNAL LONG decode_signed(const BYTE *data, BYTE size) {
    if (size == 0) {
        return 0;
    }
    ULONG v = decode_unsigned(data, size);
    if (size < 4) {
        ULONG bits = (ULONG)size * 8u;
        ULONG sign_bit = 1u << (bits - 1u);
        if ((v & sign_bit) != 0) {
            v |= ~((1u << bits) - 1u);
        }
    }
    return (LONG)v;
}

INTERNAL LONG sign_extend_bits(ULONG raw, ULONG bits) {
    if (bits == 0 || bits > 32) {
        return 0;
    }
    if (bits < 32) {
        ULONG sign_bit = 1u << (bits - 1u);
        if ((raw & sign_bit) != 0) {
            raw |= ~((1u << bits) - 1u);
        }
    }
    return (LONG)raw;
}

INTERNAL ULONG extract_bits(const BYTE *data, ULONG data_len, ULONG bit_offset, ULONG bit_size) {
    if (bit_size == 0 || bit_size > 32) {
        return 0;
    }
    ULONG raw = 0;
    for (ULONG b = 0; b < bit_size; b++) {
        ULONG abs_bit = bit_offset + b;
        ULONG byte_idx = abs_bit >> 3u;
        ULONG bit_in_byte = abs_bit & 7u;
        if (byte_idx < data_len && ((data[byte_idx] >> bit_in_byte) & 1u) != 0) {
            raw |= 1u << b;
        }
    }
    return raw;
}

INTERNAL void insert_bits(BYTE *data, ULONG data_len, ULONG bit_offset, ULONG bit_size, ULONG value) {
    if (bit_size == 0 || bit_size > 32) {
        return;
    }
    for (ULONG b = 0; b < bit_size; b++) {
        ULONG abs_bit = bit_offset + b;
        ULONG byte_idx = abs_bit >> 3u;
        ULONG bit_in_byte = abs_bit & 7u;
        if (byte_idx >= data_len) {
            break;
        }
        BYTE mask = (BYTE)(1u << bit_in_byte);
        if (((value >> b) & 1u) != 0) {
            data[byte_idx] |= mask;
        } else {
            data[byte_idx] &= (BYTE)(~mask);
        }
    }
}

INTERNAL HID_REPORT_BITS *find_or_add_report_bits(HID_PREPARSED_SLOT *slot, BYTE report_id) {
    for (BYTE i = 0; i < slot->report_bit_count; i++) {
        if (slot->report_bits[i].used && slot->report_bits[i].report_id == report_id) {
            return &slot->report_bits[i];
        }
    }
    if (slot->report_bit_count >= HID_MAX_REPORT_IDS) {
        return (HID_REPORT_BITS *)0;
    }
    HID_REPORT_BITS *rb = &slot->report_bits[slot->report_bit_count++];
    hid_zero(rb, sizeof(*rb));
    rb->used = 1;
    rb->report_id = report_id;
    return rb;
}

INTERNAL USHORT max_report_byte_length(const HID_PREPARSED_SLOT *slot, ULONG report_type) {
    ULONG max_bits = 0;
    for (BYTE i = 0; i < slot->report_bit_count; i++) {
        if (!slot->report_bits[i].used) {
            continue;
        }
        ULONG b = slot->report_bits[i].bits[report_type];
        if (b > max_bits) {
            max_bits = b;
        }
    }
    if (max_bits == 0) {
        return 0;
    }
    ULONG bytes = (max_bits + 7u) >> 3u;
    if (slot->uses_report_ids) {
        bytes += 1u;
    }
    return (bytes > 0xFFFFu) ? 0xFFFFu : (USHORT)bytes;
}

INTERNAL USHORT exact_report_byte_length(const HID_PREPARSED_SLOT *slot, ULONG report_type, BYTE report_id) {
    for (BYTE i = 0; i < slot->report_bit_count; i++) {
        if (slot->report_bits[i].used && slot->report_bits[i].report_id == report_id) {
            ULONG b = slot->report_bits[i].bits[report_type];
            if (b == 0) {
                return 0;
            }
            ULONG bytes = (b + 7u) >> 3u;
            if (slot->uses_report_ids) {
                bytes += 1u;
            }
            return (bytes > 0xFFFFu) ? 0xFFFFu : (USHORT)bytes;
        }
    }
    return 0;
}

INTERNAL void reset_local(HID_LOCAL_STATE *local) {
    hid_zero(local, sizeof(*local));
}

INTERNAL void resolve_usage(const HID_GLOBAL_STATE *global, ULONG raw, BYTE has_page, USAGE *out_page, USAGE *out_usage) {
    if (has_page) {
        *out_page = (USAGE)((raw >> 16u) & 0xFFFFu);
        *out_usage = (USAGE)(raw & 0xFFFFu);
    } else {
        *out_page = global->usage_page;
        *out_usage = (USAGE)(raw & 0xFFFFu);
    }
}

INTERNAL void fill_common_btn_cap(
    HIDP_BUTTON_CAPS *cap,
    USAGE usage_page,
    BYTE report_id,
    USHORT bit_field,
    USHORT link_idx,
    const HIDP_LINK_COLLECTION_NODE *link_node,
    const HID_LOCAL_STATE *local
) {
    hid_zero(cap, sizeof(*cap));
    cap->UsagePage = usage_page;
    cap->ReportID = report_id;
    cap->IsAlias = 0;
    cap->BitField = bit_field;
    cap->LinkCollection = link_idx;
    cap->LinkUsage = link_node ? link_node->LinkUsage : 0;
    cap->LinkUsagePage = link_node ? link_node->LinkUsagePage : 0;
    cap->IsAbsolute = ((bit_field & HID_MAIN_FLAG_RELATIVE) == 0) ? 1 : 0;
    if (local->has_string_range) {
        cap->IsStringRange = 1;
    }
    if (local->has_designator_range) {
        cap->IsDesignatorRange = 1;
    }
}

INTERNAL void fill_common_val_cap(
    HIDP_VALUE_CAPS *cap,
    USAGE usage_page,
    BYTE report_id,
    USHORT bit_field,
    USHORT link_idx,
    const HIDP_LINK_COLLECTION_NODE *link_node,
    const HID_GLOBAL_STATE *global,
    const HID_LOCAL_STATE *local
) {
    hid_zero(cap, sizeof(*cap));
    cap->UsagePage = usage_page;
    cap->ReportID = report_id;
    cap->IsAlias = 0;
    cap->BitField = bit_field;
    cap->LinkCollection = link_idx;
    cap->LinkUsage = link_node ? link_node->LinkUsage : 0;
    cap->LinkUsagePage = link_node ? link_node->LinkUsagePage : 0;
    cap->IsAbsolute = ((bit_field & HID_MAIN_FLAG_RELATIVE) == 0) ? 1 : 0;
    cap->HasNull = ((bit_field & HID_MAIN_FLAG_NULLSTATE) != 0) ? 1 : 0;
    cap->BitSize = (USHORT)global->report_size;
    cap->UnitsExp = global->unit_exp;
    cap->Units = global->unit;
    cap->LogicalMin = global->logical_min;
    cap->LogicalMax = global->logical_max;
    cap->PhysicalMin = global->physical_min;
    cap->PhysicalMax = global->physical_max;
    if (local->has_string_range) {
        cap->IsStringRange = 1;
    }
    if (local->has_designator_range) {
        cap->IsDesignatorRange = 1;
    }
}

INTERNAL void emit_main_data_item(
    HID_PREPARSED_SLOT *slot,
    ULONG report_type,
    USHORT bit_field,
    const HID_GLOBAL_STATE *global,
    const HID_LOCAL_STATE *local,
    USHORT link_idx
) {
    HID_REPORT_BITS *rb = find_or_add_report_bits(slot, global->report_id);
    if (!rb) {
        return;
    }
    ULONG bit_offset = rb->bits[report_type];
    ULONG total_bits = global->report_size * global->report_count;
    rb->bits[report_type] += total_bits;

    if ((bit_field & HID_MAIN_FLAG_CONSTANT) != 0) {
        return;
    }
    if (global->report_size == 0 || global->report_count == 0) {
        return;
    }

    const HIDP_LINK_COLLECTION_NODE *link_node =
        (link_idx < slot->collection_count) ? &slot->collections[link_idx] : (const HIDP_LINK_COLLECTION_NODE *)0;

    BYTE is_variable = ((bit_field & HID_MAIN_FLAG_VARIABLE) != 0) ? 1 : 0;
    BYTE is_button = 0;
    if (!is_variable) {
        /* Array items represent selectable button usages (e.g. keyboard scan codes). */
        is_button = 1;
    } else if (global->report_size == 1 && global->logical_min == 0 && global->logical_max <= 1) {
        is_button = 1;
    }

    BYTE is_signed = (global->logical_min < 0) ? 1 : 0;

    if (is_button) {
        if (slot->btn_count[report_type] >= HID_MAX_CAPS || slot->field_count[report_type] >= HID_MAX_CAPS) {
            return;
        }
        USHORT cap_idx = slot->btn_count[report_type];
        HIDP_BUTTON_CAPS *cap = &slot->btn_caps[report_type][cap_idx];
        USAGE up = global->usage_page;
        USAGE umin = 0, umax = 0;
        BYTE is_range = 0;
        USHORT data_count = 1;

        if (local->has_usage_min && local->has_usage_max) {
            USAGE up_max = global->usage_page;
            resolve_usage(global, local->usage_min, local->usage_min_has_page, &up, &umin);
            resolve_usage(global, local->usage_max, local->usage_max_has_page, &up_max, &umax);
            is_range = 1;
            data_count = (umax >= umin) ? (USHORT)(umax - umin + 1u) : 1u;
        } else if (local->usage_count > 1) {
            /* Emit one non-range button cap per explicit usage when Variable. */
            if (is_variable) {
                ULONG per_bits = global->report_size;
                for (ULONG i = 0; i < global->report_count && i < local->usage_count; i++) {
                    if (slot->btn_count[report_type] >= HID_MAX_CAPS || slot->field_count[report_type] >= HID_MAX_CAPS) {
                        break;
                    }
                    USHORT ci = slot->btn_count[report_type]++;
                    HIDP_BUTTON_CAPS *c = &slot->btn_caps[report_type][ci];
                    USAGE u_page = global->usage_page;
                    USAGE u_val = 0;
                    resolve_usage(global, local->usages[i], local->usage_has_page[i], &u_page, &u_val);
                    fill_common_btn_cap(c, u_page, global->report_id, bit_field, link_idx, link_node, local);
                    c->IsRange = 0;
                    c->NotRange.Usage = u_val;
                    c->NotRange.StringIndex = local->string_index;
                    c->NotRange.DesignatorIndex = local->designator_index;
                    c->NotRange.DataIndex = slot->data_index_count[report_type]++;

                    HID_FIELD_LOC *fl = &slot->fields[report_type][slot->field_count[report_type]++];
                    fl->report_type = (BYTE)report_type;
                    fl->report_id = global->report_id;
                    fl->is_button = 1;
                    fl->is_array = 0;
                    fl->is_signed = 0;
                    fl->reserved = 0;
                    fl->cap_index = ci;
                    fl->bit_offset = (USHORT)(bit_offset + i * per_bits);
                    fl->bit_size = (USHORT)per_bits;
                    fl->report_count = 1;
                }
                return;
            }
            resolve_usage(global, local->usages[0], local->usage_has_page[0], &up, &umin);
            umax = (USAGE)(local->usages[local->usage_count - 1] & 0xFFFFu);
            is_range = 1;
            data_count = (USHORT)local->usage_count;
        } else if (local->usage_count == 1) {
            resolve_usage(global, local->usages[0], local->usage_has_page[0], &up, &umin);
            umax = umin;
            is_range = 0;
            data_count = 1;
        }

        fill_common_btn_cap(cap, up, global->report_id, bit_field, link_idx, link_node, local);
        cap->IsRange = is_range;
        if (is_range) {
            cap->Range.UsageMin = umin;
            cap->Range.UsageMax = umax;
            cap->Range.StringMin = local->string_min;
            cap->Range.StringMax = local->string_max;
            cap->Range.DesignatorMin = local->designator_min;
            cap->Range.DesignatorMax = local->designator_max;
            cap->Range.DataIndexMin = slot->data_index_count[report_type];
            cap->Range.DataIndexMax = (USHORT)(slot->data_index_count[report_type] + data_count - 1u);
        } else {
            cap->NotRange.Usage = umin;
            cap->NotRange.StringIndex = local->string_index;
            cap->NotRange.DesignatorIndex = local->designator_index;
            cap->NotRange.DataIndex = slot->data_index_count[report_type];
        }
        slot->data_index_count[report_type] = (USHORT)(slot->data_index_count[report_type] + data_count);
        slot->btn_count[report_type]++;

        HID_FIELD_LOC *fl = &slot->fields[report_type][slot->field_count[report_type]++];
        fl->report_type = (BYTE)report_type;
        fl->report_id = global->report_id;
        fl->is_button = 1;
        fl->is_array = is_variable ? 0 : 1;
        fl->is_signed = 0;
        fl->reserved = 0;
        fl->cap_index = cap_idx;
        fl->bit_offset = (USHORT)bit_offset;
        fl->bit_size = (USHORT)global->report_size;
        fl->report_count = (USHORT)global->report_count;
        return;
    }

    /* Value items (variable, report_size > 1 or non-boolean range). */
    if (local->usage_count > 1 && local->usage_count <= global->report_count) {
        ULONG per_bits = global->report_size;
        for (ULONG i = 0; i < local->usage_count; i++) {
            if (slot->val_count[report_type] >= HID_MAX_CAPS || slot->field_count[report_type] >= HID_MAX_CAPS) {
                break;
            }
            USHORT ci = slot->val_count[report_type]++;
            HIDP_VALUE_CAPS *vc = &slot->val_caps[report_type][ci];
            USAGE up = global->usage_page;
            USAGE u_val = 0;
            resolve_usage(global, local->usages[i], local->usage_has_page[i], &up, &u_val);
            fill_common_val_cap(vc, up, global->report_id, bit_field, link_idx, link_node, global, local);
            vc->ReportCount = 1;
            vc->IsRange = 0;
            vc->NotRange.Usage = u_val;
            vc->NotRange.StringIndex = local->string_index;
            vc->NotRange.DesignatorIndex = local->designator_index;
            vc->NotRange.DataIndex = slot->data_index_count[report_type]++;

            HID_FIELD_LOC *fl = &slot->fields[report_type][slot->field_count[report_type]++];
            fl->report_type = (BYTE)report_type;
            fl->report_id = global->report_id;
            fl->is_button = 0;
            fl->is_array = 0;
            fl->is_signed = is_signed;
            fl->reserved = 0;
            fl->cap_index = ci;
            fl->bit_offset = (USHORT)(bit_offset + i * per_bits);
            fl->bit_size = (USHORT)per_bits;
            fl->report_count = 1;
        }
        return;
    }

    if (slot->val_count[report_type] >= HID_MAX_CAPS || slot->field_count[report_type] >= HID_MAX_CAPS) {
        return;
    }
    USHORT cap_idx = slot->val_count[report_type]++;
    HIDP_VALUE_CAPS *vc = &slot->val_caps[report_type][cap_idx];
    USAGE up = global->usage_page;
    USAGE umin = 0, umax = 0;
    BYTE is_range = 0;
    USHORT data_count = 1;

    if (local->has_usage_min && local->has_usage_max) {
        USAGE up_max = global->usage_page;
        resolve_usage(global, local->usage_min, local->usage_min_has_page, &up, &umin);
        resolve_usage(global, local->usage_max, local->usage_max_has_page, &up_max, &umax);
        is_range = 1;
        data_count = (umax >= umin) ? (USHORT)(umax - umin + 1u) : 1u;
    } else if (local->usage_count >= 1) {
        resolve_usage(global, local->usages[0], local->usage_has_page[0], &up, &umin);
        umax = umin;
        is_range = 0;
        data_count = (USHORT)global->report_count;
    }

    fill_common_val_cap(vc, up, global->report_id, bit_field, link_idx, link_node, global, local);
    vc->ReportCount = (USHORT)global->report_count;
    vc->IsRange = is_range;
    if (is_range) {
        vc->Range.UsageMin = umin;
        vc->Range.UsageMax = umax;
        vc->Range.StringMin = local->string_min;
        vc->Range.StringMax = local->string_max;
        vc->Range.DesignatorMin = local->designator_min;
        vc->Range.DesignatorMax = local->designator_max;
        vc->Range.DataIndexMin = slot->data_index_count[report_type];
        vc->Range.DataIndexMax = (USHORT)(slot->data_index_count[report_type] + data_count - 1u);
    } else {
        vc->NotRange.Usage = umin;
        vc->NotRange.StringIndex = local->string_index;
        vc->NotRange.DesignatorIndex = local->designator_index;
        vc->NotRange.DataIndex = slot->data_index_count[report_type];
    }
    slot->data_index_count[report_type] = (USHORT)(slot->data_index_count[report_type] + data_count);

    HID_FIELD_LOC *fl = &slot->fields[report_type][slot->field_count[report_type]++];
    fl->report_type = (BYTE)report_type;
    fl->report_id = global->report_id;
    fl->is_button = 0;
    fl->is_array = 0;
    fl->is_signed = is_signed;
    fl->reserved = 0;
    fl->cap_index = cap_idx;
    fl->bit_offset = (USHORT)bit_offset;
    fl->bit_size = (USHORT)global->report_size;
    fl->report_count = (USHORT)global->report_count;
}

INTERNAL int report_type_valid(ULONG report_type) {
    return (report_type == HidP_Input || report_type == HidP_Output || report_type == HidP_Feature);
}

/* ---- Exported scratch buffer helpers for JS wasm callers ---- */

WASM_EXPORT BYTE *hid_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT ULONG hid_scratch_size(void) {
    return (ULONG)sizeof(g_scratch);
}

WASM_EXPORT void HidP_ResetPool(void) {
    hid_zero(g_slots, sizeof(g_slots));
}

/* ---- Exported low-level helpers ---- */

WASM_EXPORT LONG HidP_SignExtend(ULONG raw, ULONG bit_size) {
    return sign_extend_bits(raw, bit_size);
}

WASM_EXPORT ULONG HidP_ExtractItem(const BYTE *desc, ULONG desc_len, ULONG offset, HID_ITEM_INFO *out) {
    if (!desc || !out || offset >= desc_len) {
        return 0;
    }
    hid_zero(out, sizeof(*out));
    BYTE prefix = desc[offset];
    out->Prefix = prefix;

    if (prefix == 0xFE) {
        /* USB HID 1.11 long item: 0xFE, bDataSize, bLongItemTag, data... */
        if (offset + 3u > desc_len) {
            return 0;
        }
        BYTE data_size = desc[offset + 1u];
        BYTE long_tag = desc[offset + 2u];
        ULONG item_len = 3u + (ULONG)data_size;
        if (offset + item_len > desc_len) {
            return 0;
        }
        out->IsLong = 1;
        out->Type = HID_ITEM_TYPE_RESERVED;
        out->Tag = 15;
        out->Size = data_size;
        out->LongTag = long_tag;
        out->ItemLength = item_len;
        return item_len;
    }

    BYTE size_code = (BYTE)(prefix & 0x03u);
    BYTE data_size = (size_code == 3u) ? 4u : size_code;
    ULONG item_len = 1u + (ULONG)data_size;
    if (offset + item_len > desc_len) {
        return 0;
    }
    out->IsLong = 0;
    out->Type = (BYTE)((prefix >> 2u) & 0x03u);
    out->Tag = (BYTE)((prefix >> 4u) & 0x0Fu);
    out->Size = data_size;
    out->UnsignedData = decode_unsigned(desc + offset + 1u, data_size);
    out->SignedData = decode_signed(desc + offset + 1u, data_size);
    out->ItemLength = item_len;
    return item_len;
}

/* ---- Exported hidsdi.h helper ---- */

WASM_EXPORT void HidD_GetHidGuid(HID_GUID *guid) {
    if (!guid) {
        return;
    }
    /* {4D1E55B2-F16F-11CF-88CB-001111000030} */
    guid->Data1 = 0x4D1E55B2u;
    guid->Data2 = 0xF16Fu;
    guid->Data3 = 0x11CFu;
    guid->Data4[0] = 0x88u;
    guid->Data4[1] = 0xCBu;
    guid->Data4[2] = 0x00u;
    guid->Data4[3] = 0x11u;
    guid->Data4[4] = 0x11u;
    guid->Data4[5] = 0x00u;
    guid->Data4[6] = 0x00u;
    guid->Data4[7] = 0x30u;
}

/* ---- Exported Report Descriptor parser (hidparse.sys / hid.dll model) ---- */

WASM_EXPORT ULONG HidP_ParseReportDescriptor(const BYTE *desc, ULONG desc_len) {
    if (!desc || desc_len == 0) {
        return 0;
    }

    HID_PREPARSED_SLOT *slot = (HID_PREPARSED_SLOT *)0;
    for (int i = 0; i < HID_MAX_SLOTS; i++) {
        if (!g_slots[i].in_use) {
            slot = &g_slots[i];
            break;
        }
    }
    if (!slot) {
        return 0;
    }
    hid_zero(slot, sizeof(*slot));
    slot->in_use = 1;

    HID_GLOBAL_STATE global;
    hid_zero(&global, sizeof(global));

    HID_GLOBAL_STATE stack[HID_MAX_STACK];
    int stack_top = 0;

    HID_LOCAL_STATE local;
    reset_local(&local);

    USHORT coll_stack[HID_MAX_COLLECTIONS];
    int coll_top = 0;

    ULONG offset = 0;
    HID_ITEM_INFO item;

    while (offset < desc_len) {
        ULONG step = HidP_ExtractItem(desc, desc_len, offset, &item);
        if (step == 0) {
            break;
        }
        offset += step;

        if (item.IsLong) {
            continue;
        }

        if (item.Type == HID_ITEM_TYPE_GLOBAL) {
            switch (item.Tag) {
                case HID_GLOBAL_USAGE_PAGE:
                    global.usage_page = (USAGE)(item.UnsignedData & 0xFFFFu);
                    break;
                case HID_GLOBAL_LOGICAL_MIN:
                    global.logical_min = item.SignedData;
                    break;
                case HID_GLOBAL_LOGICAL_MAX:
                    global.logical_max = item.SignedData;
                    break;
                case HID_GLOBAL_PHYSICAL_MIN:
                    global.physical_min = item.SignedData;
                    break;
                case HID_GLOBAL_PHYSICAL_MAX:
                    global.physical_max = item.SignedData;
                    break;
                case HID_GLOBAL_UNIT_EXP:
                    global.unit_exp = item.UnsignedData;
                    break;
                case HID_GLOBAL_UNIT:
                    global.unit = item.UnsignedData;
                    break;
                case HID_GLOBAL_REPORT_SIZE:
                    global.report_size = item.UnsignedData;
                    break;
                case HID_GLOBAL_REPORT_ID:
                    global.report_id = (BYTE)(item.UnsignedData & 0xFFu);
                    slot->uses_report_ids = 1;
                    break;
                case HID_GLOBAL_REPORT_COUNT:
                    global.report_count = item.UnsignedData;
                    break;
                case HID_GLOBAL_PUSH:
                    if (stack_top < HID_MAX_STACK) {
                        stack[stack_top++] = global;
                    }
                    break;
                case HID_GLOBAL_POP:
                    if (stack_top > 0) {
                        global = stack[--stack_top];
                    }
                    break;
                default:
                    break;
            }
        } else if (item.Type == HID_ITEM_TYPE_LOCAL) {
            switch (item.Tag) {
                case HID_LOCAL_USAGE:
                    if (local.usage_count < HID_MAX_LOCAL_USAGES) {
                        local.usages[local.usage_count] = item.UnsignedData;
                        local.usage_has_page[local.usage_count] = (item.Size == 4) ? 1 : 0;
                        local.usage_count++;
                    }
                    break;
                case HID_LOCAL_USAGE_MIN:
                    local.usage_min = item.UnsignedData;
                    local.usage_min_has_page = (item.Size == 4) ? 1 : 0;
                    local.has_usage_min = 1;
                    break;
                case HID_LOCAL_USAGE_MAX:
                    local.usage_max = item.UnsignedData;
                    local.usage_max_has_page = (item.Size == 4) ? 1 : 0;
                    local.has_usage_max = 1;
                    break;
                case HID_LOCAL_DESIGNATOR_INDEX:
                    local.designator_index = (USHORT)(item.UnsignedData & 0xFFFFu);
                    local.has_designator_index = 1;
                    break;
                case HID_LOCAL_DESIGNATOR_MIN:
                    local.designator_min = (USHORT)(item.UnsignedData & 0xFFFFu);
                    local.has_designator_range = 1;
                    break;
                case HID_LOCAL_DESIGNATOR_MAX:
                    local.designator_max = (USHORT)(item.UnsignedData & 0xFFFFu);
                    local.has_designator_range = 1;
                    break;
                case HID_LOCAL_STRING_INDEX:
                    local.string_index = (USHORT)(item.UnsignedData & 0xFFFFu);
                    local.has_string_index = 1;
                    break;
                case HID_LOCAL_STRING_MIN:
                    local.string_min = (USHORT)(item.UnsignedData & 0xFFFFu);
                    local.has_string_range = 1;
                    break;
                case HID_LOCAL_STRING_MAX:
                    local.string_max = (USHORT)(item.UnsignedData & 0xFFFFu);
                    local.has_string_range = 1;
                    break;
                case HID_LOCAL_DELIMITER:
                    if (item.UnsignedData == 1u) {
                        local.delimiter_depth++;
                    } else if (item.UnsignedData == 0u && local.delimiter_depth > 0) {
                        local.delimiter_depth--;
                    }
                    break;
                default:
                    break;
            }
        } else if (item.Type == HID_ITEM_TYPE_MAIN) {
            USHORT current_link = (coll_top > 0) ? coll_stack[coll_top - 1] : HID_LINK_COLLECTION_ROOT;
            switch (item.Tag) {
                case HID_MAIN_COLLECTION:
                    if (slot->collection_count < HID_MAX_COLLECTIONS && coll_top < HID_MAX_COLLECTIONS) {
                        USHORT idx = slot->collection_count++;
                        HIDP_LINK_COLLECTION_NODE *node = &slot->collections[idx];
                        hid_zero(node, sizeof(*node));
                        USAGE c_page = global.usage_page;
                        USAGE c_usage = 0;
                        if (local.usage_count > 0) {
                            resolve_usage(&global, local.usages[0], local.usage_has_page[0], &c_page, &c_usage);
                        }
                        node->LinkUsage = c_usage;
                        node->LinkUsagePage = c_page;
                        node->Flags = item.UnsignedData & 0xFFu;
                        if (coll_top > 0) {
                            USHORT parent = coll_stack[coll_top - 1];
                            node->Parent = parent;
                            HIDP_LINK_COLLECTION_NODE *pnode = &slot->collections[parent];
                            if (pnode->FirstChild == 0 && pnode->NumberOfChildren == 0) {
                                pnode->FirstChild = idx;
                            } else {
                                USHORT sib = pnode->FirstChild;
                                while (slot->collections[sib].NextSibling != 0) {
                                    sib = slot->collections[sib].NextSibling;
                                }
                                slot->collections[sib].NextSibling = idx;
                            }
                            pnode->NumberOfChildren++;
                        } else {
                            node->Parent = 0;
                        }
                        coll_stack[coll_top++] = idx;
                    }
                    break;
                case HID_MAIN_END_COLLECTION:
                    if (coll_top > 0) {
                        coll_top--;
                    }
                    break;
                case HID_MAIN_INPUT:
                    emit_main_data_item(slot, HidP_Input, (USHORT)(item.UnsignedData & 0xFFFFu), &global, &local, current_link);
                    break;
                case HID_MAIN_OUTPUT:
                    emit_main_data_item(slot, HidP_Output, (USHORT)(item.UnsignedData & 0xFFFFu), &global, &local, current_link);
                    break;
                case HID_MAIN_FEATURE:
                    emit_main_data_item(slot, HidP_Feature, (USHORT)(item.UnsignedData & 0xFFFFu), &global, &local, current_link);
                    break;
                default:
                    break;
            }
            reset_local(&local);
        }
    }

    return (ULONG)(uintptr_t)slot;
}

WASM_EXPORT BOOLEAN HidP_FreePreparsedData(ULONG preparsed_data) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return 0;
    }
    hid_zero(slot, sizeof(*slot));
    return 1;
}

/* ---- Exported hidpi.h capability query APIs ---- */

WASM_EXPORT NTSTATUS HidP_GetCaps(ULONG preparsed_data, HIDP_CAPS *caps) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!caps) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    hid_zero(caps, sizeof(*caps));
    if (slot->collection_count > 0) {
        caps->Usage = slot->collections[0].LinkUsage;
        caps->UsagePage = slot->collections[0].LinkUsagePage;
    }
    caps->InputReportByteLength = max_report_byte_length(slot, HidP_Input);
    caps->OutputReportByteLength = max_report_byte_length(slot, HidP_Output);
    caps->FeatureReportByteLength = max_report_byte_length(slot, HidP_Feature);
    caps->NumberLinkCollectionNodes = slot->collection_count;
    caps->NumberInputButtonCaps = slot->btn_count[HidP_Input];
    caps->NumberInputValueCaps = slot->val_count[HidP_Input];
    caps->NumberInputDataIndices = slot->data_index_count[HidP_Input];
    caps->NumberOutputButtonCaps = slot->btn_count[HidP_Output];
    caps->NumberOutputValueCaps = slot->val_count[HidP_Output];
    caps->NumberOutputDataIndices = slot->data_index_count[HidP_Output];
    caps->NumberFeatureButtonCaps = slot->btn_count[HidP_Feature];
    caps->NumberFeatureValueCaps = slot->val_count[HidP_Feature];
    caps->NumberFeatureDataIndices = slot->data_index_count[HidP_Feature];
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS HidP_GetButtonCaps(
    ULONG report_type,
    HIDP_BUTTON_CAPS *button_caps,
    USHORT *button_caps_length,
    ULONG preparsed_data
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!button_caps_length) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    USHORT total = slot->btn_count[report_type];
    USHORT avail = *button_caps_length;
    if (total == 0) {
        *button_caps_length = 0;
        return HIDP_STATUS_USAGE_NOT_FOUND;
    }
    if (!button_caps || avail < total) {
        *button_caps_length = total;
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    hid_copy(button_caps, slot->btn_caps[report_type], (size_t)total * sizeof(HIDP_BUTTON_CAPS));
    *button_caps_length = total;
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS HidP_GetSpecificButtonCaps(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    USAGE usage,
    HIDP_BUTTON_CAPS *button_caps,
    USHORT *button_caps_length,
    ULONG preparsed_data
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!button_caps_length) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    USHORT max_out = *button_caps_length;
    USHORT matched = 0;
    USHORT written = 0;
    for (USHORT i = 0; i < slot->btn_count[report_type]; i++) {
        const HIDP_BUTTON_CAPS *c = &slot->btn_caps[report_type][i];
        if (usage_page != 0 && c->UsagePage != usage_page) {
            continue;
        }
        if (link_collection != 0 && c->LinkCollection != link_collection) {
            continue;
        }
        if (usage != 0) {
            if (c->IsRange) {
                if (usage < c->Range.UsageMin || usage > c->Range.UsageMax) {
                    continue;
                }
            } else if (c->NotRange.Usage != usage) {
                continue;
            }
        }
        if (button_caps && written < max_out) {
            button_caps[written++] = *c;
        }
        matched++;
    }
    if (matched == 0) {
        *button_caps_length = 0;
        return HIDP_STATUS_USAGE_NOT_FOUND;
    }
    *button_caps_length = matched;
    if (!button_caps || max_out < matched) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS HidP_GetValueCaps(
    ULONG report_type,
    HIDP_VALUE_CAPS *value_caps,
    USHORT *value_caps_length,
    ULONG preparsed_data
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!value_caps_length) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    USHORT total = slot->val_count[report_type];
    USHORT avail = *value_caps_length;
    if (total == 0) {
        *value_caps_length = 0;
        return HIDP_STATUS_USAGE_NOT_FOUND;
    }
    if (!value_caps || avail < total) {
        *value_caps_length = total;
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    hid_copy(value_caps, slot->val_caps[report_type], (size_t)total * sizeof(HIDP_VALUE_CAPS));
    *value_caps_length = total;
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS HidP_GetSpecificValueCaps(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    USAGE usage,
    HIDP_VALUE_CAPS *value_caps,
    USHORT *value_caps_length,
    ULONG preparsed_data
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!value_caps_length) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    USHORT max_out = *value_caps_length;
    USHORT matched = 0;
    USHORT written = 0;
    for (USHORT i = 0; i < slot->val_count[report_type]; i++) {
        const HIDP_VALUE_CAPS *c = &slot->val_caps[report_type][i];
        if (usage_page != 0 && c->UsagePage != usage_page) {
            continue;
        }
        if (link_collection != 0 && c->LinkCollection != link_collection) {
            continue;
        }
        if (usage != 0) {
            if (c->IsRange) {
                if (usage < c->Range.UsageMin || usage > c->Range.UsageMax) {
                    continue;
                }
            } else if (c->NotRange.Usage != usage) {
                continue;
            }
        }
        if (value_caps && written < max_out) {
            value_caps[written++] = *c;
        }
        matched++;
    }
    if (matched == 0) {
        *value_caps_length = 0;
        return HIDP_STATUS_USAGE_NOT_FOUND;
    }
    *value_caps_length = matched;
    if (!value_caps || max_out < matched) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS HidP_GetLinkCollectionNodes(
    HIDP_LINK_COLLECTION_NODE *nodes,
    ULONG *nodes_length,
    ULONG preparsed_data
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!nodes_length) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    ULONG total = (ULONG)slot->collection_count;
    if (!nodes || *nodes_length < total) {
        *nodes_length = total;
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    hid_copy(nodes, slot->collections, (size_t)total * sizeof(HIDP_LINK_COLLECTION_NODE));
    *nodes_length = total;
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT ULONG HidP_MaxUsageListLength(
    ULONG report_type,
    USAGE usage_page,
    ULONG preparsed_data
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot || !report_type_valid(report_type)) {
        return 0;
    }
    ULONG total = 0;
    for (USHORT i = 0; i < slot->field_count[report_type]; i++) {
        const HID_FIELD_LOC *fl = &slot->fields[report_type][i];
        if (!fl->is_button) {
            continue;
        }
        const HIDP_BUTTON_CAPS *cap = &slot->btn_caps[report_type][fl->cap_index];
        if (usage_page != 0 && cap->UsagePage != usage_page) {
            continue;
        }
        if (fl->is_array) {
            total += fl->report_count;
        } else if (cap->IsRange && cap->Range.UsageMax >= cap->Range.UsageMin) {
            total += (ULONG)(cap->Range.UsageMax - cap->Range.UsageMin + 1u);
        } else {
            total += 1u;
        }
    }
    return total;
}

WASM_EXPORT ULONG HidP_MaxDataListLength(ULONG report_type, ULONG preparsed_data) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot || !report_type_valid(report_type)) {
        return 0;
    }
    return (ULONG)slot->data_index_count[report_type];
}

WASM_EXPORT NTSTATUS HidP_InitializeReportForID(
    ULONG report_type,
    BYTE report_id,
    ULONG preparsed_data,
    BYTE *report,
    ULONG report_length
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    USHORT expected = exact_report_byte_length(slot, report_type, report_id);
    if (expected == 0) {
        return HIDP_STATUS_REPORT_DOES_NOT_EXIST;
    }
    if (!report || report_length < expected) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    hid_zero(report, expected);
    if (slot->uses_report_ids) {
        report[0] = report_id;
    }
    return HIDP_STATUS_SUCCESS;
}

/* ---- Exported report buffer extraction & packing APIs ---- */

WASM_EXPORT NTSTATUS HidP_GetUsages(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    USAGE *usage_list,
    ULONG *usage_length,
    ULONG preparsed_data,
    const BYTE *report,
    ULONG report_length
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!usage_length || !report || report_length == 0) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    BYTE report_id = slot->uses_report_ids ? report[0] : 0;
    const BYTE *payload = slot->uses_report_ids ? (report + 1) : report;
    ULONG payload_len = slot->uses_report_ids ? (report_length - 1u) : report_length;

    ULONG capacity = *usage_length;
    ULONG count = 0;
    BYTE found_page = 0;
    BYTE found_report = 0;

    for (USHORT i = 0; i < slot->field_count[report_type]; i++) {
        const HID_FIELD_LOC *fl = &slot->fields[report_type][i];
        if (!fl->is_button || fl->report_id != report_id) {
            continue;
        }
        found_report = 1;
        const HIDP_BUTTON_CAPS *cap = &slot->btn_caps[report_type][fl->cap_index];
        if (cap->UsagePage != usage_page) {
            continue;
        }
        if (link_collection != 0 && cap->LinkCollection != link_collection) {
            continue;
        }
        found_page = 1;

        if (fl->is_array) {
            for (USHORT r = 0; r < fl->report_count; r++) {
                ULONG raw = extract_bits(payload, payload_len, (ULONG)fl->bit_offset + (ULONG)r * fl->bit_size, fl->bit_size);
                if (raw == 0) {
                    continue;
                }
                USAGE u = (USAGE)(raw & 0xFFFFu);
                if (cap->IsRange && u >= cap->Range.UsageMin && u <= cap->Range.UsageMax) {
                    if (usage_list && count < capacity) {
                        usage_list[count] = u;
                    }
                    count++;
                } else if (!cap->IsRange && u != 0) {
                    if (usage_list && count < capacity) {
                        usage_list[count] = u;
                    }
                    count++;
                }
            }
        } else if (cap->IsRange) {
            USHORT umin = cap->Range.UsageMin;
            USHORT umax = cap->Range.UsageMax;
            USHORT n = (umax >= umin) ? (USHORT)(umax - umin + 1u) : 0;
            for (USHORT b = 0; b < n && b < fl->report_count; b++) {
                ULONG raw = extract_bits(payload, payload_len, (ULONG)fl->bit_offset + (ULONG)b * fl->bit_size, fl->bit_size);
                if (raw != 0) {
                    if (usage_list && count < capacity) {
                        usage_list[count] = (USAGE)(umin + b);
                    }
                    count++;
                }
            }
        } else {
            ULONG raw = extract_bits(payload, payload_len, fl->bit_offset, fl->bit_size);
            if (raw != 0) {
                if (usage_list && count < capacity) {
                    usage_list[count] = cap->NotRange.Usage;
                }
                count++;
            }
        }
    }

    if (!found_report) {
        *usage_length = 0;
        return HIDP_STATUS_INCOMPATIBLE_REPORT_ID;
    }
    if (!found_page) {
        *usage_length = 0;
        return HIDP_STATUS_USAGE_NOT_FOUND;
    }
    *usage_length = count;
    if (!usage_list || count > capacity) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    return HIDP_STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS HidP_SetUsages(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    const USAGE *usage_list,
    ULONG *usage_length,
    ULONG preparsed_data,
    BYTE *report,
    ULONG report_length
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!usage_list || !usage_length || !report || report_length == 0) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    BYTE report_id = slot->uses_report_ids ? report[0] : 0;
    BYTE *payload = slot->uses_report_ids ? (report + 1) : report;
    ULONG payload_len = slot->uses_report_ids ? (report_length - 1u) : report_length;

    ULONG req = *usage_length;
    ULONG set_count = 0;

    for (ULONG ui = 0; ui < req; ui++) {
        USAGE target = usage_list[ui];
        for (USHORT i = 0; i < slot->field_count[report_type]; i++) {
            const HID_FIELD_LOC *fl = &slot->fields[report_type][i];
            if (!fl->is_button || fl->report_id != report_id) {
                continue;
            }
            const HIDP_BUTTON_CAPS *cap = &slot->btn_caps[report_type][fl->cap_index];
            if (cap->UsagePage != usage_page) {
                continue;
            }
            if (link_collection != 0 && cap->LinkCollection != link_collection) {
                continue;
            }
            if (fl->is_array) {
                if (cap->IsRange && target >= cap->Range.UsageMin && target <= cap->Range.UsageMax) {
                    for (USHORT r = 0; r < fl->report_count; r++) {
                        ULONG off = (ULONG)fl->bit_offset + (ULONG)r * fl->bit_size;
                        if (extract_bits(payload, payload_len, off, fl->bit_size) == 0) {
                            insert_bits(payload, payload_len, off, fl->bit_size, target);
                            set_count++;
                            break;
                        }
                    }
                    break;
                }
            } else if (cap->IsRange && target >= cap->Range.UsageMin && target <= cap->Range.UsageMax) {
                USHORT b = (USHORT)(target - cap->Range.UsageMin);
                if (b < fl->report_count) {
                    insert_bits(payload, payload_len, (ULONG)fl->bit_offset + (ULONG)b * fl->bit_size, fl->bit_size, 1u);
                    set_count++;
                    break;
                }
            } else if (!cap->IsRange && target == cap->NotRange.Usage) {
                insert_bits(payload, payload_len, fl->bit_offset, fl->bit_size, 1u);
                set_count++;
                break;
            }
        }
    }

    *usage_length = set_count;
    return (set_count == req) ? HIDP_STATUS_SUCCESS : HIDP_STATUS_USAGE_NOT_FOUND;
}

WASM_EXPORT NTSTATUS HidP_GetUsageValue(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    USAGE usage,
    ULONG *usage_value,
    ULONG preparsed_data,
    const BYTE *report,
    ULONG report_length
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!usage_value || !report || report_length == 0) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    BYTE report_id = slot->uses_report_ids ? report[0] : 0;
    const BYTE *payload = slot->uses_report_ids ? (report + 1) : report;
    ULONG payload_len = slot->uses_report_ids ? (report_length - 1u) : report_length;

    for (USHORT i = 0; i < slot->field_count[report_type]; i++) {
        const HID_FIELD_LOC *fl = &slot->fields[report_type][i];
        if (fl->is_button || fl->report_id != report_id) {
            continue;
        }
        const HIDP_VALUE_CAPS *cap = &slot->val_caps[report_type][fl->cap_index];
        if (cap->UsagePage != usage_page) {
            continue;
        }
        if (link_collection != 0 && cap->LinkCollection != link_collection) {
            continue;
        }
        if (cap->IsRange) {
            if (usage >= cap->Range.UsageMin && usage <= cap->Range.UsageMax) {
                USHORT idx = (USHORT)(usage - cap->Range.UsageMin);
                ULONG off = (ULONG)fl->bit_offset + (ULONG)idx * fl->bit_size;
                *usage_value = extract_bits(payload, payload_len, off, fl->bit_size);
                return HIDP_STATUS_SUCCESS;
            }
        } else if (cap->NotRange.Usage == usage) {
            *usage_value = extract_bits(payload, payload_len, fl->bit_offset, fl->bit_size);
            return HIDP_STATUS_SUCCESS;
        }
    }
    return HIDP_STATUS_USAGE_NOT_FOUND;
}

WASM_EXPORT NTSTATUS HidP_GetScaledUsageValue(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    USAGE usage,
    LONG *usage_value,
    ULONG preparsed_data,
    const BYTE *report,
    ULONG report_length
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!usage_value || !report || report_length == 0) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    BYTE report_id = slot->uses_report_ids ? report[0] : 0;
    const BYTE *payload = slot->uses_report_ids ? (report + 1) : report;
    ULONG payload_len = slot->uses_report_ids ? (report_length - 1u) : report_length;

    for (USHORT i = 0; i < slot->field_count[report_type]; i++) {
        const HID_FIELD_LOC *fl = &slot->fields[report_type][i];
        if (fl->is_button || fl->report_id != report_id) {
            continue;
        }
        const HIDP_VALUE_CAPS *cap = &slot->val_caps[report_type][fl->cap_index];
        if (cap->UsagePage != usage_page) {
            continue;
        }
        if (link_collection != 0 && cap->LinkCollection != link_collection) {
            continue;
        }
        USHORT idx = 0;
        if (cap->IsRange) {
            if (usage < cap->Range.UsageMin || usage > cap->Range.UsageMax) {
                continue;
            }
            idx = (USHORT)(usage - cap->Range.UsageMin);
        } else if (cap->NotRange.Usage != usage) {
            continue;
        }
        ULONG off = (ULONG)fl->bit_offset + (ULONG)idx * fl->bit_size;
        ULONG raw = extract_bits(payload, payload_len, off, fl->bit_size);
        LONG logical = fl->is_signed ? sign_extend_bits(raw, fl->bit_size) : (LONG)raw;
        if (logical < cap->LogicalMin || logical > cap->LogicalMax) {
            return HIDP_STATUS_VALUE_OUT_OF_RANGE;
        }
        if (cap->PhysicalMin == 0 && cap->PhysicalMax == 0) {
            *usage_value = logical;
            return HIDP_STATUS_SUCCESS;
        }
        if (cap->LogicalMax == cap->LogicalMin) {
            return HIDP_STATUS_BAD_LOG_PHY_VALUES;
        }
        int64_t l_span = (int64_t)cap->LogicalMax - (int64_t)cap->LogicalMin;
        int64_t p_span = (int64_t)cap->PhysicalMax - (int64_t)cap->PhysicalMin;
        int64_t scaled = (int64_t)cap->PhysicalMin +
            (((int64_t)logical - (int64_t)cap->LogicalMin) * p_span) / l_span;
        *usage_value = (LONG)scaled;
        return HIDP_STATUS_SUCCESS;
    }
    return HIDP_STATUS_USAGE_NOT_FOUND;
}

WASM_EXPORT NTSTATUS HidP_SetUsageValue(
    ULONG report_type,
    USAGE usage_page,
    USHORT link_collection,
    USAGE usage,
    ULONG usage_value,
    ULONG preparsed_data,
    BYTE *report,
    ULONG report_length
) {
    HID_PREPARSED_SLOT *slot = hid_slot_from_handle(preparsed_data);
    if (!slot) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (!report_type_valid(report_type)) {
        return HIDP_STATUS_INVALID_REPORT_TYPE;
    }
    if (!report || report_length == 0) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    BYTE report_id = slot->uses_report_ids ? report[0] : 0;
    BYTE *payload = slot->uses_report_ids ? (report + 1) : report;
    ULONG payload_len = slot->uses_report_ids ? (report_length - 1u) : report_length;

    for (USHORT i = 0; i < slot->field_count[report_type]; i++) {
        const HID_FIELD_LOC *fl = &slot->fields[report_type][i];
        if (fl->is_button || fl->report_id != report_id) {
            continue;
        }
        const HIDP_VALUE_CAPS *cap = &slot->val_caps[report_type][fl->cap_index];
        if (cap->UsagePage != usage_page) {
            continue;
        }
        if (link_collection != 0 && cap->LinkCollection != link_collection) {
            continue;
        }
        USHORT idx = 0;
        if (cap->IsRange) {
            if (usage < cap->Range.UsageMin || usage > cap->Range.UsageMax) {
                continue;
            }
            idx = (USHORT)(usage - cap->Range.UsageMin);
        } else if (cap->NotRange.Usage != usage) {
            continue;
        }
        ULONG off = (ULONG)fl->bit_offset + (ULONG)idx * fl->bit_size;
        insert_bits(payload, payload_len, off, fl->bit_size, usage_value);
        return HIDP_STATUS_SUCCESS;
    }
    return HIDP_STATUS_USAGE_NOT_FOUND;
}
