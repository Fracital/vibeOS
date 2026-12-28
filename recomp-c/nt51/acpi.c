/*
 * NT 5.1 (Windows XP SP1) ACPI Bus Driver (acpi.sys / base/busdrv/acpi/driver/nt)
 * core device extension flags, power state mapping, EISA PNP ID codec,
 * thermal conversion/trip-point evaluator, and GPE register manager ported
 * to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/busdrv/acpi/driver/nt/:
 *   - amlisupp.h:
 *       STA_STATUS_PRESENT (0x01), STA_STATUS_ENABLED (0x02),
 *       STA_STATUS_USER_INTERFACE (0x04), STA_STATUS_WORKING_OK (0x08),
 *       STA_STATUS_DEFAULT (0x0F),
 *       PACKED_AC0..PACKED_AC9, PACKED_CRT, PACKED_PSV
 *   - internal.c:
 *       ACPIInternalUpdateDeviceStatus (STA bits -> DEV_PROP_DEVICE_FAILED,
 *       DEV_CAP_NO_SHOW_IN_UI, DEV_PROP_DEVICE_ENABLED, DEV_TYPE_NOT_PRESENT,
 *       IoInvalidateDeviceRelations trigger when PRESENT transitions 1 -> 0)
 *   - bus.c:
 *       STA_STATUS_USER_INTERFACE -> capabilities->NoDisplayInUI
 *   - devpower.h / devpower.c:
 *       DEVICE_POWER_MAXIMUM (4), SYSTEM_POWER_MAXIMUM (6),
 *       DevicePowerStateTranslation[], SystemPowerStateTranslation[],
 *       AcpiSystemStateTranslation[], STA_STATUS_PRESENT/WORKING_OK check
 *   - syspower.h / syspower.c:
 *       AcpiSxDMethodTable[], ACPISystemPowerProcessSxD (deepest D-state win),
 *       PowerSystemWorking..PowerSystemShutdown <-> PowerDeviceD0..PowerDeviceD3
 *   - amlisupp.c / get.c:
 *       ACPIAmliDoubleToName, ACPIGetConvertToPnpID (32-bit packed EISA PNP ID)
 *   - thermal.h / thermal.c:
 *       ACPIThermalWorker (tenths-of-Kelvin trip points _CRT, _PSV, _AC0.._AC9)
 *   - gpe.c:
 *       GpeEnable, GpeCurEnable, GpeWakeEnable, GpeIsLevel, GpePending,
 *       ACPIGpeClearRegisters, ACPIGpeEnableDisableEvents,
 *       ACPIGpeEnableWakeEvents, ACPIGpeUpdateCurrentEnable
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- 1. _STA status bits (amlisupp.h, internal.c, bus.c, devpower.c) ---- */

#define STA_STATUS_PRESENT          0x00000001U
#define STA_STATUS_ENABLED          0x00000002U
#define STA_STATUS_USER_INTERFACE   0x00000004U
#define STA_STATUS_WORKING_OK       0x00000008U
#define STA_STATUS_BATTERY          0x00000010U
#define STA_STATUS_DEFAULT          (STA_STATUS_PRESENT        | \
                                     STA_STATUS_ENABLED        | \
                                     STA_STATUS_USER_INTERFACE | \
                                     STA_STATUS_WORKING_OK)

/* Decoded DeviceExtension status summary bits */
#define ACPI_DEV_PRESENT            0x00000001U
#define ACPI_DEV_ENABLED            0x00000002U
#define ACPI_DEV_SHOW_IN_UI         0x00000004U
#define ACPI_DEV_FUNCTIONING        0x00000008U
#define ACPI_DEV_BATTERY            0x00000010U
#define ACPI_DEV_NOT_PRESENT        0x00000100U
#define ACPI_DEV_DEVICE_FAILED      0x00000200U
#define ACPI_DEV_NO_SHOW_IN_UI      0x00000400U
#define ACPI_DEV_DISABLED           0x00000800U

WASM_EXPORT uint32_t acpi_sta_default(void) {
    return STA_STATUS_DEFAULT;
}

WASM_EXPORT uint32_t acpi_sta_is_present(uint32_t sta) {
    return (sta & STA_STATUS_PRESENT) ? 1U : 0U;
}

WASM_EXPORT uint32_t acpi_sta_is_enabled(uint32_t sta) {
    return (sta & STA_STATUS_ENABLED) ? 1U : 0U;
}

WASM_EXPORT uint32_t acpi_sta_show_in_ui(uint32_t sta) {
    return (sta & STA_STATUS_USER_INTERFACE) ? 1U : 0U;
}

WASM_EXPORT uint32_t acpi_sta_is_functioning(uint32_t sta) {
    return (sta & STA_STATUS_WORKING_OK) ? 1U : 0U;
}

WASM_EXPORT uint32_t acpi_sta_has_battery(uint32_t sta) {
    return (sta & STA_STATUS_BATTERY) ? 1U : 0U;
}

/* Matches devpower.c: device must be present and functioning to enumerate */
WASM_EXPORT uint32_t acpi_sta_should_enumerate(uint32_t sta) {
    if ((sta & STA_STATUS_PRESENT) && (sta & STA_STATUS_WORKING_OK)) {
        return 1U;
    }
    return 0U;
}

/* Matches bus.c: device is shown in UI only if present and SHOW_IN_UI set */
WASM_EXPORT uint32_t acpi_sta_is_visible_in_ui(uint32_t sta) {
    if ((sta & STA_STATUS_PRESENT) && (sta & STA_STATUS_USER_INTERFACE)) {
        return 1U;
    }
    return 0U;
}

/* Matches internal.c: invalidate BusRelations when PRESENT transitions 1 -> 0 */
WASM_EXPORT uint32_t acpi_sta_needs_bus_invalidate(uint32_t old_sta, uint32_t new_sta) {
    if ((old_sta & STA_STATUS_PRESENT) && !(new_sta & STA_STATUS_PRESENT)) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t acpi_sta_to_dev_flags(uint32_t sta) {
    uint32_t flags = 0U;
    if (sta & STA_STATUS_PRESENT) {
        flags |= ACPI_DEV_PRESENT;
    } else {
        flags |= ACPI_DEV_NOT_PRESENT;
    }
    if (sta & STA_STATUS_ENABLED) {
        flags |= ACPI_DEV_ENABLED;
    } else {
        flags |= ACPI_DEV_DISABLED;
    }
    if (sta & STA_STATUS_USER_INTERFACE) {
        flags |= ACPI_DEV_SHOW_IN_UI;
    } else {
        flags |= ACPI_DEV_NO_SHOW_IN_UI;
    }
    if (sta & STA_STATUS_WORKING_OK) {
        flags |= ACPI_DEV_FUNCTIONING;
    } else {
        flags |= ACPI_DEV_DEVICE_FAILED;
    }
    if (sta & STA_STATUS_BATTERY) {
        flags |= ACPI_DEV_BATTERY;
    }
    return flags;
}

/* ---- 2. Power state mapping S0..S5 <-> D0..D3 (devpower.c, syspower.c) ---- */

#define ACPI_INVALID_STATE          0xFFFFFFFFU
#define DEVICE_POWER_MAXIMUM        4U
#define SYSTEM_POWER_MAXIMUM        6U

/* NT SYSTEM_POWER_STATE values */
#define NT_POWER_SYSTEM_UNSPECIFIED 0U
#define NT_POWER_SYSTEM_WORKING     1U
#define NT_POWER_SYSTEM_SLEEPING1   2U
#define NT_POWER_SYSTEM_SLEEPING2   3U
#define NT_POWER_SYSTEM_SLEEPING3   4U
#define NT_POWER_SYSTEM_HIBERNATE   5U
#define NT_POWER_SYSTEM_SHUTDOWN    6U
#define NT_POWER_SYSTEM_MAXIMUM     7U

/* NT DEVICE_POWER_STATE values */
#define NT_POWER_DEVICE_UNSPECIFIED 0U
#define NT_POWER_DEVICE_D0          1U
#define NT_POWER_DEVICE_D1          2U
#define NT_POWER_DEVICE_D2          3U
#define NT_POWER_DEVICE_D3          4U

/* Packed AML method signatures from syspower.c AcpiSxDMethodTable */
#define PACKED_SWD  0x4457535FU /* '_SWD' */
#define PACKED_S0D  0x4430535FU /* '_S0D' */
#define PACKED_S1D  0x4431535FU /* '_S1D' */
#define PACKED_S2D  0x4432535FU /* '_S2D' */
#define PACKED_S3D  0x4433535FU /* '_S3D' */
#define PACKED_S4D  0x4434535FU /* '_S4D' */
#define PACKED_S5D  0x4435535FU /* '_S5D' */

static const uint32_t g_sxd_methods[SYSTEM_POWER_MAXIMUM] = {
    PACKED_S0D,
    PACKED_S1D,
    PACKED_S2D,
    PACKED_S3D,
    PACKED_S4D,
    PACKED_S5D
};

/* Device state mapping indexed by ACPI S-state (0..5); 0xFFFFFFFF = unspecified */
static uint32_t g_sxd_map[SYSTEM_POWER_MAXIMUM] = {
    0U, 1U, 2U, 3U, 3U, 3U
};

/* Wake state limit (_S1W.._S4W) indexed by ACPI S-state (0..5); 0xFFFFFFFF = unset */
static uint32_t g_sxw_map[SYSTEM_POWER_MAXIMUM] = {
    0U, 3U, 3U, 3U, 3U, ACPI_INVALID_STATE
};

/* devpower.c: SystemPowerStateTranslation[0..5] */
WASM_EXPORT uint32_t acpi_s_to_nt_system_state(uint32_t s_state) {
    if (s_state >= SYSTEM_POWER_MAXIMUM) {
        return NT_POWER_SYSTEM_UNSPECIFIED;
    }
    return s_state + 1U;
}

/* devpower.c: AcpiSystemStateTranslation[0..6] */
WASM_EXPORT uint32_t acpi_nt_system_state_to_s(uint32_t nt_sys) {
    if (nt_sys < NT_POWER_SYSTEM_WORKING || nt_sys > NT_POWER_SYSTEM_SHUTDOWN) {
        return ACPI_INVALID_STATE;
    }
    return nt_sys - 1U;
}

/* devpower.c: DevicePowerStateTranslation[0..3] */
WASM_EXPORT uint32_t acpi_d_to_nt_device_state(uint32_t d_state) {
    if (d_state >= DEVICE_POWER_MAXIMUM) {
        return NT_POWER_DEVICE_UNSPECIFIED;
    }
    return d_state + 1U;
}

WASM_EXPORT uint32_t acpi_nt_device_state_to_d(uint32_t nt_dev) {
    if (nt_dev < NT_POWER_DEVICE_D0 || nt_dev > NT_POWER_DEVICE_D3) {
        return ACPI_INVALID_STATE;
    }
    return nt_dev - 1U;
}

WASM_EXPORT uint32_t acpi_power_sxd_method_sig(uint32_t s_state) {
    if (s_state >= SYSTEM_POWER_MAXIMUM) {
        return PACKED_SWD;
    }
    return g_sxd_methods[s_state];
}

WASM_EXPORT uint32_t acpi_power_default_d_for_s(uint32_t s_state) {
    switch (s_state) {
    case 0U: return 0U;
    case 1U: return 1U;
    case 2U: return 2U;
    case 3U: return 3U;
    case 4U: return 3U;
    case 5U: return 3U;
    default: return ACPI_INVALID_STATE;
    }
}

/* Clamp D-state for S-state given an _SxD constraint (deeper numeric D wins) */
WASM_EXPORT uint32_t acpi_power_map_s_to_d(uint32_t s_state, uint32_t sxd_constraint) {
    uint32_t def_d = acpi_power_default_d_for_s(s_state);
    if (def_d == ACPI_INVALID_STATE) {
        return ACPI_INVALID_STATE;
    }
    if (sxd_constraint < DEVICE_POWER_MAXIMUM && sxd_constraint > def_d) {
        return sxd_constraint;
    }
    return def_d;
}

WASM_EXPORT void acpi_power_table_reset(uint32_t supported_s_mask) {
    uint32_t s;
    for (s = 0U; s < SYSTEM_POWER_MAXIMUM; s++) {
        if (s == 0U) {
            g_sxd_map[s] = 0U;
            g_sxw_map[s] = 0U;
        } else if (s == 5U) {
            g_sxd_map[s] = 3U;
            g_sxw_map[s] = ACPI_INVALID_STATE;
        } else if ((supported_s_mask & (1U << s)) != 0U) {
            g_sxd_map[s] = acpi_power_default_d_for_s(s);
            g_sxw_map[s] = ACPI_INVALID_STATE;
        } else {
            g_sxd_map[s] = ACPI_INVALID_STATE;
            g_sxw_map[s] = ACPI_INVALID_STATE;
        }
    }
}

/* syspower.c: ACPISystemPowerProcessSxD takes deeper D-state when _SxD > current */
WASM_EXPORT uint32_t acpi_power_set_sxd(uint32_t s_state, uint32_t d_state) {
    if (s_state >= SYSTEM_POWER_MAXIMUM || d_state >= DEVICE_POWER_MAXIMUM) {
        return 0U;
    }
    if (s_state == 0U && d_state != 0U) {
        return 0U;
    }
    if (g_sxd_map[s_state] == ACPI_INVALID_STATE || d_state > g_sxd_map[s_state]) {
        g_sxd_map[s_state] = d_state;
    }
    return 1U;
}

WASM_EXPORT uint32_t acpi_power_get_sxd(uint32_t s_state) {
    if (s_state >= SYSTEM_POWER_MAXIMUM) {
        return ACPI_INVALID_STATE;
    }
    return g_sxd_map[s_state];
}

/* Set _S1W.._S4W constraint (only S1..S4 are valid sleep wake states) */
WASM_EXPORT uint32_t acpi_power_set_sxw(uint32_t s_state, uint32_t d_state) {
    if (s_state < 1U || s_state > 4U || d_state >= DEVICE_POWER_MAXIMUM) {
        return 0U;
    }
    g_sxw_map[s_state] = d_state;
    return 1U;
}

WASM_EXPORT uint32_t acpi_power_get_sxw(uint32_t s_state) {
    if (s_state >= SYSTEM_POWER_MAXIMUM) {
        return ACPI_INVALID_STATE;
    }
    return g_sxw_map[s_state];
}

/* Validate a requested wake D-state against _SxW and _SxD constraints */
WASM_EXPORT uint32_t acpi_power_validate_sxw(uint32_t s_state, uint32_t d_wake) {
    uint32_t limit;
    if (s_state < 1U || s_state > 4U || d_wake >= DEVICE_POWER_MAXIMUM) {
        return 0U;
    }
    limit = g_sxw_map[s_state];
    if (limit != ACPI_INVALID_STATE && d_wake > limit) {
        return 0U;
    }
    return 1U;
}

/*
 * Validate full mapping table for all supported S-states:
 *   - S0 must map to D0
 *   - S5 must map to D3
 *   - Supported S-states must be monotonically non-decreasing in D-state depth
 *   - Any set _SxW limit (S1..S4) must be in D0..D3
 */
WASM_EXPORT uint32_t acpi_power_validate_mapping(uint32_t supported_s_mask) {
    uint32_t s;
    uint32_t prev_d = 0U;
    if (g_sxd_map[0U] != 0U) {
        return 0U;
    }
    if (g_sxd_map[5U] != 3U) {
        return 0U;
    }
    for (s = 0U; s < SYSTEM_POWER_MAXIMUM; s++) {
        uint32_t d;
        if (s != 0U && s != 5U && ((supported_s_mask & (1U << s)) == 0U)) {
            continue;
        }
        d = g_sxd_map[s];
        if (d >= DEVICE_POWER_MAXIMUM) {
            return 0U;
        }
        if (d < prev_d) {
            return 0U;
        }
        if (s >= 1U && s <= 4U) {
            uint32_t w = g_sxw_map[s];
            if (w != ACPI_INVALID_STATE && w >= DEVICE_POWER_MAXIMUM) {
                return 0U;
            }
        }
        prev_d = d;
    }
    return 1U;
}

/* ---- 3. EISA Compressed PNP ID codec (amlisupp.c, get.c) ---- */

static uint8_t g_eisa_buf[16];

static uint8_t acpi_hex_digit(uint32_t v) {
    v &= 0x0FU;
    if (v < 10U) {
        return (uint8_t)('0' + v);
    }
    return (uint8_t)('A' + (v - 10U));
}

static uint32_t acpi_parse_hex_nibble(uint8_t c) {
    if (c >= '0' && c <= '9') {
        return (uint32_t)(c - '0');
    }
    if (c >= 'A' && c <= 'F') {
        return (uint32_t)(c - 'A' + 10U);
    }
    if (c >= 'a' && c <= 'f') {
        return (uint32_t)(c - 'a' + 10U);
    }
    return ACPI_INVALID_STATE;
}

static uint32_t acpi_alpha_code(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        c = (uint8_t)(c - ('a' - 'A'));
    }
    if (c < 'A' || c > 'Z') {
        return 0U;
    }
    return (uint32_t)(c - 'A' + 1U);
}

/*
 * Pack 3 uppercase ASCII vendor letters + 16-bit product ID into the
 * 32-bit EISA compressed PNP ID format used by ACPIAmliDoubleToName.
 * Example: PNP0A03 -> 0x030AD041U.
 */
WASM_EXPORT uint32_t acpi_eisa_encode_chars(uint8_t c0, uint8_t c1, uint8_t c2, uint32_t prod_id) {
    uint32_t v0 = acpi_alpha_code(c0);
    uint32_t v1 = acpi_alpha_code(c1);
    uint32_t v2 = acpi_alpha_code(c2);
    uint32_t lo;
    uint32_t hi;
    if (v0 == 0U || v1 == 0U || v2 == 0U) {
        return 0U;
    }
    lo = ((v0 & 0x1FU) << 2) |
         ((v1 >> 3) & 0x03U) |
         ((v1 & 0x07U) << 13) |
         ((v2 & 0x1FU) << 8);
    hi = ((prod_id & 0xFF00U) >> 8) |
         ((prod_id & 0x00FFU) << 8);
    return lo | (hi << 16);
}

WASM_EXPORT uint32_t acpi_eisa_encode_str(const uint8_t *str, uint32_t len) {
    uint32_t off = 0U;
    uint32_t prod = 0U;
    uint32_t i;
    if (str == 0 || len == 0U) {
        return 0U;
    }
    if (str[0U] == '*') {
        off = 1U;
    }
    if (len < off + 7U) {
        return 0U;
    }
    for (i = 0U; i < 4U; i++) {
        uint32_t nib = acpi_parse_hex_nibble(str[off + 3U + i]);
        if (nib == ACPI_INVALID_STATE) {
            return 0U;
        }
        prod = (prod << 4) | nib;
    }
    return acpi_eisa_encode_chars(str[off], str[off + 1U], str[off + 2U], prod);
}

WASM_EXPORT uint32_t acpi_eisa_is_valid(uint32_t dword_id) {
    uint32_t v0 = (dword_id & 0x007CU) >> 2;
    uint32_t v1 = ((dword_id & 0x0003U) << 3) | ((dword_id & 0xE000U) >> 13);
    uint32_t v2 = (dword_id >> 8) & 0x1FU;
    if (v0 < 1U || v0 > 26U) {
        return 0U;
    }
    if (v1 < 1U || v1 > 26U) {
        return 0U;
    }
    if (v2 < 1U || v2 > 26U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t acpi_eisa_get_vendor_char(uint32_t dword_id, uint32_t idx) {
    uint32_t v;
    if (idx == 0U) {
        v = (dword_id & 0x007CU) >> 2;
    } else if (idx == 1U) {
        v = ((dword_id & 0x0003U) << 3) | ((dword_id & 0xE000U) >> 13);
    } else if (idx == 2U) {
        v = (dword_id >> 8) & 0x1FU;
    } else {
        return 0U;
    }
    if (v < 1U || v > 26U) {
        return 0U;
    }
    return (uint32_t)('A' + (v - 1U));
}

WASM_EXPORT uint32_t acpi_eisa_get_product_id(uint32_t dword_id) {
    uint32_t b2 = (dword_id >> 16) & 0xFFU;
    uint32_t b3 = (dword_id >> 24) & 0xFFU;
    return (b2 << 8) | b3;
}

/* Matches amlisupp.c: ACPIAmliDoubleToName */
WASM_EXPORT uint32_t acpi_eisa_decode_to_buf(
    uint32_t dword_id,
    uint8_t *out,
    uint32_t out_cap,
    uint8_t add_star
) {
    uint32_t needed = add_star ? 9U : 8U;
    uint32_t pos = 0U;
    uint32_t prod;
    if (out == 0 || out_cap < needed || !acpi_eisa_is_valid(dword_id)) {
        return 0U;
    }
    if (add_star) {
        out[pos++] = '*';
    }
    out[pos++] = (uint8_t)acpi_eisa_get_vendor_char(dword_id, 0U);
    out[pos++] = (uint8_t)acpi_eisa_get_vendor_char(dword_id, 1U);
    out[pos++] = (uint8_t)acpi_eisa_get_vendor_char(dword_id, 2U);
    prod = acpi_eisa_get_product_id(dword_id);
    out[pos++] = acpi_hex_digit(prod >> 12);
    out[pos++] = acpi_hex_digit(prod >> 8);
    out[pos++] = acpi_hex_digit(prod >> 4);
    out[pos++] = acpi_hex_digit(prod);
    out[pos] = 0U;
    return pos;
}

WASM_EXPORT const uint8_t *acpi_eisa_decode_ptr(uint32_t dword_id, uint8_t add_star) {
    if (acpi_eisa_decode_to_buf(dword_id, g_eisa_buf, 16U, add_star) == 0U) {
        g_eisa_buf[0U] = 0U;
    }
    return g_eisa_buf;
}

/* ---- 4. Thermal conversion & trip points (thermal.h, thermal.c, amlisupp.h) ---- */

#define ACPI_KELVIN_OFFSET_DK       2732

#define ACPI_TRIP_NONE              0x00000000U
#define ACPI_TRIP_CRT               0x00000001U
#define ACPI_TRIP_HOT               0x00000002U
#define ACPI_TRIP_PSV               0x00000004U
#define ACPI_TRIP_AC_BASE_BIT       8U
#define ACPI_AC_LEVEL_COUNT         10U

/* Packed AML signatures from amlisupp.h */
#define PACKED_CRT  0x5452435FU /* '_CRT' */
#define PACKED_HOT  0x544F485FU /* '_HOT' */
#define PACKED_PSV  0x5653505FU /* '_PSV' */

static const uint32_t g_ac_method_sigs[ACPI_AC_LEVEL_COUNT] = {
    0x3043415FU, /* '_AC0' */
    0x3143415FU, /* '_AC1' */
    0x3243415FU, /* '_AC2' */
    0x3343415FU, /* '_AC3' */
    0x3443415FU, /* '_AC4' */
    0x3543415FU, /* '_AC5' */
    0x3643415FU, /* '_AC6' */
    0x3743415FU, /* '_AC7' */
    0x3843415FU, /* '_AC8' */
    0x3943415FU  /* '_AC9' */
};

static uint32_t g_trip_crt;
static uint32_t g_trip_hot;
static uint32_t g_trip_psv;
static uint32_t g_trip_ac[ACPI_AC_LEVEL_COUNT];

WASM_EXPORT int32_t acpi_thermal_dk_to_dc(uint32_t dk) {
    return (int32_t)dk - ACPI_KELVIN_OFFSET_DK;
}

WASM_EXPORT int32_t acpi_thermal_dk_to_c(uint32_t dk) {
    return ((int32_t)dk - ACPI_KELVIN_OFFSET_DK) / 10;
}

WASM_EXPORT uint32_t acpi_thermal_c_to_dk(int32_t c) {
    int32_t dk = c * 10 + ACPI_KELVIN_OFFSET_DK;
    return (dk < 0) ? 0U : (uint32_t)dk;
}

WASM_EXPORT int32_t acpi_thermal_dk_to_df(uint32_t dk) {
    int32_t dc = (int32_t)dk - ACPI_KELVIN_OFFSET_DK;
    return (dc * 9) / 5 + 320;
}

WASM_EXPORT int32_t acpi_thermal_dk_to_f(uint32_t dk) {
    return acpi_thermal_dk_to_df(dk) / 10;
}

WASM_EXPORT uint32_t acpi_thermal_f_to_dk(int32_t f) {
    int32_t dk = (((f * 10) - 320) * 5) / 9 + ACPI_KELVIN_OFFSET_DK;
    return (dk < 0) ? 0U : (uint32_t)dk;
}

WASM_EXPORT uint32_t acpi_thermal_trip_sig(uint32_t kind, uint32_t ac_level) {
    if (kind == ACPI_TRIP_CRT) {
        return PACKED_CRT;
    }
    if (kind == ACPI_TRIP_HOT) {
        return PACKED_HOT;
    }
    if (kind == ACPI_TRIP_PSV) {
        return PACKED_PSV;
    }
    if (ac_level < ACPI_AC_LEVEL_COUNT) {
        return g_ac_method_sigs[ac_level];
    }
    return 0U;
}

WASM_EXPORT void acpi_thermal_reset(void) {
    uint32_t i;
    g_trip_crt = 0U;
    g_trip_hot = 0U;
    g_trip_psv = 0U;
    for (i = 0U; i < ACPI_AC_LEVEL_COUNT; i++) {
        g_trip_ac[i] = 0U;
    }
}

WASM_EXPORT void acpi_thermal_set_crt(uint32_t dk) {
    g_trip_crt = dk;
}

WASM_EXPORT void acpi_thermal_set_hot(uint32_t dk) {
    g_trip_hot = dk;
}

WASM_EXPORT void acpi_thermal_set_psv(uint32_t dk) {
    g_trip_psv = dk;
}

WASM_EXPORT uint32_t acpi_thermal_set_ac(uint32_t level, uint32_t dk) {
    if (level >= ACPI_AC_LEVEL_COUNT) {
        return 0U;
    }
    g_trip_ac[level] = dk;
    return 1U;
}

WASM_EXPORT uint32_t acpi_thermal_eval(uint32_t temp_dk) {
    uint32_t mask = ACPI_TRIP_NONE;
    uint32_t i;
    if (g_trip_crt != 0U && temp_dk >= g_trip_crt) {
        mask |= ACPI_TRIP_CRT;
    }
    if (g_trip_hot != 0U && temp_dk >= g_trip_hot) {
        mask |= ACPI_TRIP_HOT;
    }
    if (g_trip_psv != 0U && temp_dk >= g_trip_psv) {
        mask |= ACPI_TRIP_PSV;
    }
    for (i = 0U; i < ACPI_AC_LEVEL_COUNT; i++) {
        if (g_trip_ac[i] != 0U && temp_dk >= g_trip_ac[i]) {
            mask |= (1U << (ACPI_TRIP_AC_BASE_BIT + i));
        }
    }
    return mask;
}

/* Return lowest triggered active cooling index (0 = highest fan), or 0xFFFFFFFF */
WASM_EXPORT uint32_t acpi_thermal_cooling_level(uint32_t temp_dk) {
    uint32_t i;
    for (i = 0U; i < ACPI_AC_LEVEL_COUNT; i++) {
        if (g_trip_ac[i] != 0U && temp_dk >= g_trip_ac[i]) {
            return i;
        }
    }
    return ACPI_INVALID_STATE;
}

/* ---- 5. GPE enable/status/wake bitmask manager (gpe.c, 64 events / 2 banks) ---- */

#define ACPI_GPE_BANKS              2U
#define ACPI_GPE_MAX_EVENTS         64U

static uint32_t g_gpe_status[ACPI_GPE_BANKS];
static uint32_t g_gpe_enable[ACPI_GPE_BANKS];
static uint32_t g_gpe_cur_enable[ACPI_GPE_BANKS];
static uint32_t g_gpe_wake_enable[ACPI_GPE_BANKS];
static uint32_t g_gpe_is_level[ACPI_GPE_BANKS];
static uint32_t g_gpe_pending[ACPI_GPE_BANKS];

WASM_EXPORT void acpi_gpe_reset(void) {
    uint32_t b;
    for (b = 0U; b < ACPI_GPE_BANKS; b++) {
        g_gpe_status[b] = 0U;
        g_gpe_enable[b] = 0U;
        g_gpe_cur_enable[b] = 0U;
        g_gpe_wake_enable[b] = 0U;
        g_gpe_is_level[b] = 0U;
        g_gpe_pending[b] = 0U;
    }
}

WASM_EXPORT uint32_t acpi_gpe_set_status(uint32_t idx) {
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    g_gpe_status[idx >> 5] |= (1U << (idx & 31U));
    return 1U;
}

WASM_EXPORT uint32_t acpi_gpe_clear_status(uint32_t idx) {
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    g_gpe_status[idx >> 5] &= ~(1U << (idx & 31U));
    return 1U;
}

WASM_EXPORT uint32_t acpi_gpe_get_status(uint32_t idx) {
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    return (g_gpe_status[idx >> 5] & (1U << (idx & 31U))) ? 1U : 0U;
}

WASM_EXPORT uint32_t acpi_gpe_enable(uint32_t idx, uint8_t is_level) {
    uint32_t bank;
    uint32_t bit;
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    bank = idx >> 5;
    bit = 1U << (idx & 31U);
    g_gpe_enable[bank] |= bit;
    g_gpe_cur_enable[bank] |= bit;
    if (is_level) {
        g_gpe_is_level[bank] |= bit;
    } else {
        g_gpe_is_level[bank] &= ~bit;
    }
    return 1U;
}

WASM_EXPORT uint32_t acpi_gpe_disable(uint32_t idx) {
    uint32_t bank;
    uint32_t bit;
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    bank = idx >> 5;
    bit = 1U << (idx & 31U);
    g_gpe_enable[bank] &= ~bit;
    g_gpe_cur_enable[bank] &= ~bit;
    return 1U;
}

WASM_EXPORT uint32_t acpi_gpe_is_enabled(uint32_t idx) {
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    return (g_gpe_enable[idx >> 5] & (1U << (idx & 31U))) ? 1U : 0U;
}

WASM_EXPORT uint32_t acpi_gpe_set_wake(uint32_t idx, uint8_t enable) {
    uint32_t bank;
    uint32_t bit;
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    bank = idx >> 5;
    bit = 1U << (idx & 31U);
    if (enable) {
        g_gpe_wake_enable[bank] |= bit;
    } else {
        g_gpe_wake_enable[bank] &= ~bit;
    }
    return 1U;
}

WASM_EXPORT uint32_t acpi_gpe_is_wake(uint32_t idx) {
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    return (g_gpe_wake_enable[idx >> 5] & (1U << (idx & 31U))) ? 1U : 0U;
}

/* Matches gpe.c: ACPIGpeEnableDisableEvents */
WASM_EXPORT void acpi_gpe_enable_all(uint8_t enable) {
    uint32_t b;
    for (b = 0U; b < ACPI_GPE_BANKS; b++) {
        if (enable) {
            g_gpe_cur_enable[b] = g_gpe_enable[b];
        } else {
            g_gpe_cur_enable[b] = 0U;
        }
    }
}

/* Matches gpe.c: ACPIGpeEnableWakeEvents */
WASM_EXPORT void acpi_gpe_enable_wake_only(void) {
    uint32_t b;
    for (b = 0U; b < ACPI_GPE_BANKS; b++) {
        g_gpe_cur_enable[b] = g_gpe_wake_enable[b];
    }
}

/* Matches gpe.c: ACPIGpeClearRegisters */
WASM_EXPORT void acpi_gpe_clear_active_registers(void) {
    uint32_t b;
    for (b = 0U; b < ACPI_GPE_BANKS; b++) {
        uint32_t mask = g_gpe_enable[b] | g_gpe_wake_enable[b];
        g_gpe_status[b] &= ~mask;
    }
}

/* Matches gpe.c: ACPIGpeIsEvent */
WASM_EXPORT uint32_t acpi_gpe_any_pending(void) {
    uint32_t b;
    for (b = 0U; b < ACPI_GPE_BANKS; b++) {
        if ((g_gpe_status[b] & g_gpe_cur_enable[b]) != 0U) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Dequeue the lowest-numbered active GPE (0..63):
 *   - marks GpePending
 *   - masks GpeCurEnable while in flight
 *   - clears GpeStatus immediately for edge events (level cleared on complete)
 */
WASM_EXPORT uint32_t acpi_gpe_dispatch_next(void) {
    uint32_t b;
    for (b = 0U; b < ACPI_GPE_BANKS; b++) {
        uint32_t active = g_gpe_status[b] & g_gpe_cur_enable[b];
        if (active != 0U) {
            uint32_t bit_idx = (uint32_t)__builtin_ctz(active);
            uint32_t bit = 1U << bit_idx;
            g_gpe_pending[b] |= bit;
            g_gpe_cur_enable[b] &= ~bit;
            if ((g_gpe_is_level[b] & bit) == 0U) {
                g_gpe_status[b] &= ~bit;
            }
            return (b << 5) | bit_idx;
        }
    }
    return ACPI_INVALID_STATE;
}

/* Matches gpe.c: ACPIGpeUpdateCurrentEnable */
WASM_EXPORT uint32_t acpi_gpe_complete(uint32_t idx) {
    uint32_t bank;
    uint32_t bit;
    if (idx >= ACPI_GPE_MAX_EVENTS) {
        return 0U;
    }
    bank = idx >> 5;
    bit = 1U << (idx & 31U);
    g_gpe_pending[bank] &= ~bit;
    if ((g_gpe_is_level[bank] & bit) != 0U) {
        g_gpe_status[bank] &= ~bit;
    }
    if ((g_gpe_enable[bank] | g_gpe_wake_enable[bank]) & bit) {
        g_gpe_cur_enable[bank] |= bit;
    }
    return 1U;
}

WASM_EXPORT uint32_t acpi_gpe_get_bank_status(uint32_t bank) {
    return (bank < ACPI_GPE_BANKS) ? g_gpe_status[bank] : 0U;
}

WASM_EXPORT uint32_t acpi_gpe_get_bank_enable(uint32_t bank) {
    return (bank < ACPI_GPE_BANKS) ? g_gpe_enable[bank] : 0U;
}

WASM_EXPORT uint32_t acpi_gpe_get_bank_cur_enable(uint32_t bank) {
    return (bank < ACPI_GPE_BANKS) ? g_gpe_cur_enable[bank] : 0U;
}

WASM_EXPORT uint32_t acpi_gpe_get_bank_wake(uint32_t bank) {
    return (bank < ACPI_GPE_BANKS) ? g_gpe_wake_enable[bank] : 0U;
}

WASM_EXPORT uint32_t acpi_gpe_get_bank_pending(uint32_t bank) {
    return (bank < ACPI_GPE_BANKS) ? g_gpe_pending[bank] : 0U;
}
