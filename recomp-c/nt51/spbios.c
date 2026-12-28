/*
 * NT 5.1 (Windows XP SP1) SoftPC Core BIOS Services ported from real NT 5.1
 * source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/bios/equipmnt.c:
 *       equipment() reads EQUIP_FLAG (40:10h) and returns AX.
 *   - base/mvdm/softpc.new/base/inc/equip.h:
 *       EQUIPMENT_WORD bitfields (LITTLEND BIT_ORDER2): diskette_present (bit 0),
 *       coprocessor_present (bit 1), ram_size / PS/2 mouse (bits 2-3),
 *       video_mode (bits 4-5), max_diskette 0-relative (bits 6-7),
 *       rs232_count (bits 9-11), game_io_present (bit 12),
 *       printer_count (bits 14-15).
 *   - base/mvdm/softpc.new/base/bios/mem_size.c:
 *       memory_size() reads MEMORY_VAR (40:13h) and returns KB in AX.
 *   - base/mvdm/softpc.new/base/bios/tape_io.c & base/inc/tape_io.h:
 *       INT15_EVENT_WAIT (0x83), INT15_WAIT (0x86), INT15_EMS_DETERMINE (0x88)
 *       reading CMOS_U_M_S_LO (0x30) / CMOS_U_M_S_HI (0x31),
 *       INT15_CONFIGURATION (0xC0) returning CONF_TABLE_SEGMENT:CONF_TABLE_OFFSET.
 *   - base/mvdm/softpc.new/base/bios/rtc_bios.c & base/inc/rtc_bios.h:
 *       rtc_int() periodic wait countdown using TIME_DEC (50000 us, 20 Hz),
 *       USER_FLAG (40:98h), USER_FLAG_SEG (40:9Ah), RTC_LOW (40:9Ch),
 *       RTC_HIGH (40:9Eh), RTC_WAIT_FLAG_ADDR (40:A0h, 0x83 completion).
 *   - base/mvdm/softpc.new/base/bios/build_id.c & base/inc/build_id.h:
 *       Get_build_id(), base_name[] = "Base$", BUILD_ID_CODE packing
 *       DAY (16), MONTH (7), YEAR (5), SPECIAL (0) into 16 bits.
 *   - base/mvdm/softpc.new/base/inc/bios.h & base/inc/sas.h:
 *       BIOS_VAR_SEGMENT (0x40), EQUIP_FLAG (40:10h), MEMORY_VAR (40:13h),
 *       TIMER_LOW (40:6Ch), TIMER_HIGH (40:6Eh), TIMER_OVFL (40:70h),
 *       CONF_TABLE_SEGMENT (0xF000), CONF_TABLE_OFFSET (0xE6F5),
 *       MODEL_BYTE (0xFC), SUB_MODEL_BYTE (0x02), BIOS_LEVEL (0x00),
 *       MAX_DISKETTES (4).
 *   - base/mvdm/softpc.new/base/support/time_day.c & base/bios/cmos_bis.c:
 *       time_of_day() INT 1Ah AH=00h..05h, wrap at 0x0018:0x00B0 (1,573,040
 *       ticks/day), TICKS_PER_HOUR (65543), TICKS_PER_MIN (1092),
 *       TICKS_PER_SEC (18), 54925 us/tick, BCD_TO_BIN, set_tod() rational
 *       factors (73/4 for seconds, 2185/2 for minutes, 65543 for hours).
 *   - base/mvdm/softpc.new/base/inc/cmos.h:
 *       CMOS register indices 0x00..0x32 (SECONDS, MINUTES, HOURS,
 *       DAY_MONTH, MONTH, YEAR, CENTURY, U_M_S_LO/HI, E_M_S_LO/HI).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- BDA and ROM constants (bios.h, sas.h, equip.h) ---- */

#define SPBIOS_BDA_SEG          0x0040u
#define SPBIOS_BDA_EQUIP        0x0410u
#define SPBIOS_BDA_MEM_SIZE     0x0413u
#define SPBIOS_BDA_TIMER_LOW    0x046Cu
#define SPBIOS_BDA_TIMER_HIGH   0x046Eu
#define SPBIOS_BDA_TIMER_OVFL   0x0470u
#define SPBIOS_BDA_USER_FLAG    0x0498u
#define SPBIOS_BDA_USER_SEG     0x049Au
#define SPBIOS_BDA_RTC_LOW      0x049Cu
#define SPBIOS_BDA_RTC_HIGH     0x049Eu
#define SPBIOS_BDA_RTC_WAIT     0x04A0u

#define SPBIOS_CONF_SEG         0xF000u
#define SPBIOS_CONF_OFF         0xE6F5u

#define SPBIOS_MODEL_BYTE       0xFCu
#define SPBIOS_SUB_MODEL_BYTE   0x02u
#define SPBIOS_BIOS_LEVEL       0x00u
#define SPBIOS_MAX_DISKETTES    4u

/* build_id.h */
#define SPBIOS_BUILD_DAY        16u
#define SPBIOS_BUILD_MONTH      7u
#define SPBIOS_BUILD_YEAR       5u
#define SPBIOS_BUILD_SPECIAL    0u

/* time_day.c */
#define SPBIOS_TICKS_PER_DAY    0x001800B0u /* 1,573,040 ticks */
#define SPBIOS_TICKS_PER_HOUR   65543u
#define SPBIOS_TICKS_PER_MIN    1092u
#define SPBIOS_TICKS_PER_SEC    18u
#define SPBIOS_US_PER_TICK      54925u

/* rtc_bios.h */
#define SPBIOS_TIME_DEC_US      50000u

/* E820 memory map types */
#define SPBIOS_E820_SMAP_SIG    0x534D4150u /* 'SMAP' */
#define SPBIOS_E820_ENTRY_SIZE  20u
#define SPBIOS_E820_MAX_ENTRIES 16u

#define SPBIOS_E820_USABLE      1u
#define SPBIOS_E820_RESERVED    2u
#define SPBIOS_E820_ACPI_RECL   3u
#define SPBIOS_E820_ACPI_NVS    4u
#define SPBIOS_E820_BAD         5u

/* CMOS extended memory registers (cmos.h) */
#define SPBIOS_CMOS_SIZE        128u
#define SPBIOS_CMOS_E_M_S_LO    0x17u
#define SPBIOS_CMOS_E_M_S_HI    0x18u
#define SPBIOS_CMOS_U_M_S_LO    0x30u
#define SPBIOS_CMOS_U_M_S_HI    0x31u

/* Static scratch buffer for JS/Node linear-memory interop */
#define SPBIOS_SCRATCH_SIZE     256u

struct e820_entry {
    uint32_t base_lo;
    uint32_t base_hi;
    uint32_t len_lo;
    uint32_t len_hi;
    uint32_t type;
};

/* ---- Static module state ---- */

static uint32_t g_equip_word = 0u;
static uint32_t g_conv_mem_kb = 640u;
static uint8_t  g_cmos[SPBIOS_CMOS_SIZE];

static struct e820_entry g_e820_map[SPBIOS_E820_MAX_ENTRIES];
static uint32_t g_e820_count = 0u;

static uint32_t g_rtc_wait_us = 0u;
static uint8_t  g_rtc_wait_flag = 0u;
static uint8_t  g_rtc_user_flag = 0u;
static uint8_t  g_rtc_pie_enabled = 0u;

static uint32_t g_tod_ticks = 0u;
static uint8_t  g_tod_ovfl = 0u;

static uint8_t  g_scratch[SPBIOS_SCRATCH_SIZE];

/* ---- Freestanding byte/LE helpers (no libc imports) ---- */

static void spbios_write_u16_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
}

static uint32_t spbios_read_u16_le(const uint8_t *src) {
    return (uint32_t)src[0] | ((uint32_t)src[1] << 8);
}

static void spbios_write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint32_t spbios_read_u32_le(const uint8_t *src) {
    return (uint32_t)src[0]
         | ((uint32_t)src[1] << 8)
         | ((uint32_t)src[2] << 16)
         | ((uint32_t)src[3] << 24);
}

static void spbios_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

/* 64-bit add overflow check using pure 32-bit math (avoids __multi3 / i64) */
static uint32_t spbios_range_overflows(uint32_t base_lo, uint32_t base_hi,
                                       uint32_t len_lo, uint32_t len_hi) {
    uint32_t sum_lo = base_lo + len_lo;
    uint32_t carry = (sum_lo < base_lo) ? 1u : 0u;
    uint32_t sum_hi = base_hi + len_hi + carry;
    if (sum_hi < base_hi) {
        return 1u;
    }
    if (carry != 0u && sum_hi == base_hi) {
        return 1u;
    }
    return 0u;
}

/* ---- Scratch buffer and lifecycle ---- */

WASM_EXPORT uint32_t spbios_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t spbios_get_scratch_size(void) {
    return SPBIOS_SCRATCH_SIZE;
}

WASM_EXPORT void spbios_reset(void) {
    uint32_t i;
    g_equip_word = 0u;
    g_conv_mem_kb = 640u;
    spbios_zero_bytes(g_cmos, SPBIOS_CMOS_SIZE);
    for (i = 0u; i < SPBIOS_E820_MAX_ENTRIES; i++) {
        g_e820_map[i].base_lo = 0u;
        g_e820_map[i].base_hi = 0u;
        g_e820_map[i].len_lo = 0u;
        g_e820_map[i].len_hi = 0u;
        g_e820_map[i].type = 0u;
    }
    g_e820_count = 0u;
    g_rtc_wait_us = 0u;
    g_rtc_wait_flag = 0u;
    g_rtc_user_flag = 0u;
    g_rtc_pie_enabled = 0u;
    g_tod_ticks = 0u;
    g_tod_ovfl = 0u;
    spbios_zero_bytes(g_scratch, SPBIOS_SCRATCH_SIZE);
}

/* ---- INT 11h Equipment Word (equipmnt.c, equip.h) ---- */

WASM_EXPORT uint32_t spbios_equip_pack(uint8_t diskette_present,
                                       uint8_t fpu_present,
                                       uint8_t ps2_mouse,
                                       uint8_t video_mode,
                                       uint8_t max_diskette,
                                       uint8_t rs232_count,
                                       uint8_t game_port,
                                       uint8_t printer_count) {
    uint32_t w = 0u;
    w |= (diskette_present != 0u) ? 1u : 0u;
    w |= (fpu_present != 0u) ? (1u << 1) : 0u;
    w |= (ps2_mouse != 0u) ? (1u << 2) : 0u;
    w |= ((uint32_t)(video_mode & 0x03u)) << 4;
    w |= ((uint32_t)(max_diskette & 0x03u)) << 6;
    w |= ((uint32_t)(rs232_count & 0x07u)) << 9;
    w |= (game_port != 0u) ? (1u << 12) : 0u;
    w |= ((uint32_t)(printer_count & 0x03u)) << 14;
    return w;
}

WASM_EXPORT uint32_t spbios_equip_pack_counts(uint8_t floppy_count,
                                              uint8_t fpu_present,
                                              uint8_t ps2_mouse,
                                              uint8_t video_mode,
                                              uint8_t rs232_count,
                                              uint8_t game_port,
                                              uint8_t printer_count) {
    uint8_t present = 0u;
    uint8_t max_idx = 0u;
    if (floppy_count > 0u) {
        present = 1u;
        if (floppy_count > SPBIOS_MAX_DISKETTES) {
            floppy_count = SPBIOS_MAX_DISKETTES;
        }
        max_idx = (uint8_t)(floppy_count - 1u);
    }
    return spbios_equip_pack(present, fpu_present, ps2_mouse, video_mode,
                             max_idx, rs232_count, game_port, printer_count);
}

WASM_EXPORT uint32_t spbios_equip_get_diskette_present(uint32_t equip) {
    return equip & 0x01u;
}

WASM_EXPORT uint32_t spbios_equip_get_fpu(uint32_t equip) {
    return (equip >> 1) & 0x01u;
}

WASM_EXPORT uint32_t spbios_equip_get_ps2_mouse(uint32_t equip) {
    return (equip >> 2) & 0x01u;
}

WASM_EXPORT uint32_t spbios_equip_get_ram_size(uint32_t equip) {
    return (equip >> 2) & 0x03u;
}

WASM_EXPORT uint32_t spbios_equip_get_video_mode(uint32_t equip) {
    return (equip >> 4) & 0x03u;
}

WASM_EXPORT uint32_t spbios_equip_get_max_diskette(uint32_t equip) {
    return (equip >> 6) & 0x03u;
}

WASM_EXPORT uint32_t spbios_equip_get_floppy_count(uint32_t equip) {
    if ((equip & 0x01u) == 0u) {
        return 0u;
    }
    return ((equip >> 6) & 0x03u) + 1u;
}

WASM_EXPORT uint32_t spbios_equip_get_rs232_count(uint32_t equip) {
    return (equip >> 9) & 0x07u;
}

WASM_EXPORT uint32_t spbios_equip_get_game_port(uint32_t equip) {
    return (equip >> 12) & 0x01u;
}

WASM_EXPORT uint32_t spbios_equip_get_printer_count(uint32_t equip) {
    return (equip >> 14) & 0x03u;
}

WASM_EXPORT void spbios_equip_unpack_to_buf(uint32_t equip, uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)spbios_equip_get_diskette_present(equip);
    out[1] = (uint8_t)spbios_equip_get_fpu(equip);
    out[2] = (uint8_t)spbios_equip_get_ps2_mouse(equip);
    out[3] = (uint8_t)spbios_equip_get_video_mode(equip);
    out[4] = (uint8_t)spbios_equip_get_floppy_count(equip);
    out[5] = (uint8_t)spbios_equip_get_rs232_count(equip);
    out[6] = (uint8_t)spbios_equip_get_game_port(equip);
    out[7] = (uint8_t)spbios_equip_get_printer_count(equip);
}

WASM_EXPORT void spbios_equip_set_bda(uint32_t equip) {
    g_equip_word = equip & 0xFFFFu;
}

WASM_EXPORT uint32_t spbios_equip_get_bda(void) {
    return g_equip_word;
}

/* ---- INT 12h Conventional Memory Size (mem_size.c) ---- */

WASM_EXPORT void spbios_mem_size_set_kb(uint32_t kb) {
    g_conv_mem_kb = kb & 0xFFFFu;
}

WASM_EXPORT uint32_t spbios_mem_size_get_kb(void) {
    return g_conv_mem_kb;
}

/* ---- INT 15h AH=88h Extended Memory KB (tape_io.c, cmos.h) ---- */

WASM_EXPORT uint32_t spbios_int15_88h_from_total_kb(uint32_t total_kb) {
    uint32_t ext_kb;
    if (total_kb <= 1024u) {
        return 0u;
    }
    ext_kb = total_kb - 1024u;
    if (ext_kb > 0xFFFFu) {
        ext_kb = 0xFFFFu;
    }
    return ext_kb;
}

WASM_EXPORT void spbios_int15_88h_set_cmos(uint32_t ext_kb) {
    uint32_t clamped = (ext_kb > 0xFFFFu) ? 0xFFFFu : ext_kb;
    uint8_t lo = (uint8_t)(clamped & 0xFFu);
    uint8_t hi = (uint8_t)((clamped >> 8) & 0xFFu);
    g_cmos[SPBIOS_CMOS_E_M_S_LO] = lo;
    g_cmos[SPBIOS_CMOS_E_M_S_HI] = hi;
    g_cmos[SPBIOS_CMOS_U_M_S_LO] = lo;
    g_cmos[SPBIOS_CMOS_U_M_S_HI] = hi;
}

WASM_EXPORT uint32_t spbios_int15_88h_get(void) {
    return (uint32_t)g_cmos[SPBIOS_CMOS_U_M_S_LO]
         | ((uint32_t)g_cmos[SPBIOS_CMOS_U_M_S_HI] << 8);
}

/* ---- INT 15h AH=E820h Address Range Descriptor (20B LE) ---- */

WASM_EXPORT uint32_t spbios_e820_get_smap_sig(void) {
    return SPBIOS_E820_SMAP_SIG;
}

WASM_EXPORT uint32_t spbios_e820_encode(uint32_t out_ptr,
                                        uint32_t base_lo,
                                        uint32_t base_hi,
                                        uint32_t len_lo,
                                        uint32_t len_hi,
                                        uint32_t type) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    spbios_write_u32_le(out + 0, base_lo);
    spbios_write_u32_le(out + 4, base_hi);
    spbios_write_u32_le(out + 8, len_lo);
    spbios_write_u32_le(out + 12, len_hi);
    spbios_write_u32_le(out + 16, type);
    return SPBIOS_E820_ENTRY_SIZE;
}

WASM_EXPORT uint32_t spbios_e820_validate(uint32_t in_ptr) {
    const uint8_t *in;
    uint32_t base_lo, base_hi, len_lo, len_hi, type;
    if (in_ptr == 0u) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    base_lo = spbios_read_u32_le(in + 0);
    base_hi = spbios_read_u32_le(in + 4);
    len_lo = spbios_read_u32_le(in + 8);
    len_hi = spbios_read_u32_le(in + 12);
    type = spbios_read_u32_le(in + 16);
    if (len_lo == 0u && len_hi == 0u) {
        return 0u;
    }
    if (type < SPBIOS_E820_USABLE || type > SPBIOS_E820_BAD) {
        return 0u;
    }
    if (spbios_range_overflows(base_lo, base_hi, len_lo, len_hi) != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t spbios_e820_decode(uint32_t in_ptr, uint32_t out_u32_ptr) {
    const uint8_t *in;
    uint32_t *out;
    if (in_ptr == 0u || out_u32_ptr == 0u) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    out = (uint32_t *)(uintptr_t)out_u32_ptr;
    out[0] = spbios_read_u32_le(in + 0);
    out[1] = spbios_read_u32_le(in + 4);
    out[2] = spbios_read_u32_le(in + 8);
    out[3] = spbios_read_u32_le(in + 12);
    out[4] = spbios_read_u32_le(in + 16);
    return spbios_e820_validate(in_ptr);
}

WASM_EXPORT void spbios_e820_clear(void) {
    g_e820_count = 0u;
}

WASM_EXPORT uint32_t spbios_e820_add(uint32_t base_lo,
                                     uint32_t base_hi,
                                     uint32_t len_lo,
                                     uint32_t len_hi,
                                     uint32_t type) {
    struct e820_entry *e;
    if (g_e820_count >= SPBIOS_E820_MAX_ENTRIES) {
        return 0u;
    }
    if (len_lo == 0u && len_hi == 0u) {
        return 0u;
    }
    if (type < SPBIOS_E820_USABLE || type > SPBIOS_E820_BAD) {
        return 0u;
    }
    if (spbios_range_overflows(base_lo, base_hi, len_lo, len_hi) != 0u) {
        return 0u;
    }
    e = &g_e820_map[g_e820_count];
    e->base_lo = base_lo;
    e->base_hi = base_hi;
    e->len_lo = len_lo;
    e->len_hi = len_hi;
    e->type = type;
    g_e820_count++;
    return g_e820_count;
}

WASM_EXPORT uint32_t spbios_e820_build_default_map(uint32_t total_ram_kb) {
    uint32_t conv_bytes = (g_conv_mem_kb > 640u ? 640u : g_conv_mem_kb) << 10;
    uint32_t ext_kb;
    uint32_t ext_bytes;
    spbios_e820_clear();
    if (conv_bytes > 0u) {
        spbios_e820_add(0x00000000u, 0u, conv_bytes, 0u, SPBIOS_E820_USABLE);
    }
    /* Reserved EBDA / top of conventional memory up to 640 KiB */
    if (conv_bytes < 0x000A0000u) {
        spbios_e820_add(conv_bytes, 0u, 0x000A0000u - conv_bytes, 0u,
                        SPBIOS_E820_RESERVED);
    }
    /* Reserved ISA / video / option ROM / system BIOS hole */
    spbios_e820_add(0x000F0000u, 0u, 0x00010000u, 0u, SPBIOS_E820_RESERVED);
    if (total_ram_kb > 1024u) {
        ext_kb = total_ram_kb - 1024u;
        if (ext_kb > 0x003FF000u) {
            ext_kb = 0x003FF000u; /* clamp below 4 GiB */
        }
        ext_bytes = ext_kb << 10;
        spbios_e820_add(0x00100000u, 0u, ext_bytes, 0u, SPBIOS_E820_USABLE);
    }
    return g_e820_count;
}

WASM_EXPORT uint32_t spbios_e820_get_count(void) {
    return g_e820_count;
}

/*
 * INT 15h AX=E820h continuation query.
 * Writes 20-byte descriptor at out_ptr. Returns next EBX continuation
 * value (0 when last entry returned), or 0xFFFFFFFF on invalid index.
 */
WASM_EXPORT uint32_t spbios_e820_query(uint32_t continuation, uint32_t out_ptr) {
    const struct e820_entry *e;
    if (out_ptr == 0u || continuation >= g_e820_count) {
        return 0xFFFFFFFFu;
    }
    e = &g_e820_map[continuation];
    spbios_e820_encode(out_ptr, e->base_lo, e->base_hi,
                       e->len_lo, e->len_hi, e->type);
    if (continuation + 1u >= g_e820_count) {
        return 0u;
    }
    return continuation + 1u;
}

/* ---- INT 15h AH=83h / AH=86h Microsecond Wait (rtc_bios.c, rtc_bios.h) ---- */

WASM_EXPORT uint32_t spbios_wait_get_time_dec(void) {
    return SPBIOS_TIME_DEC_US;
}

WASM_EXPORT uint32_t spbios_wait_us_to_ticks(uint32_t us) {
    if (us == 0u) {
        return 0u;
    }
    return (us + (SPBIOS_TIME_DEC_US - 1u)) / SPBIOS_TIME_DEC_US;
}

/*
 * mode = 0: AH=83h AL=00h event wait (RTC_WAIT_FLAG_ADDR = 0x01)
 * mode = 1: AH=86h timed wait (RTC_WAIT_FLAG_ADDR = 0x03)
 * Returns 0 on success, 1 if a wait is already active.
 */
WASM_EXPORT uint32_t spbios_wait_set(uint32_t cx_high, uint32_t dx_low,
                                     uint8_t mode) {
    if (g_rtc_pie_enabled != 0u) {
        return 1u;
    }
    g_rtc_wait_us = ((cx_high & 0xFFFFu) << 16) | (dx_low & 0xFFFFu);
    g_rtc_user_flag = 0u;
    g_rtc_wait_flag = (mode != 0u) ? 0x03u : 0x01u;
    g_rtc_pie_enabled = 1u;
    return 0u;
}

WASM_EXPORT void spbios_wait_cancel(void) {
    g_rtc_pie_enabled = 0u;
    g_rtc_wait_flag = 0u;
    g_rtc_wait_us = 0u;
}

/*
 * Simulates rtc_int() countdown decrement from rtc_bios.c.
 * Pass elapsed_us = 0 to use TIME_DEC (50000 us).
 * Returns 1 when countdown finishes on this tick, 0 otherwise.
 */
WASM_EXPORT uint32_t spbios_wait_tick(uint32_t elapsed_us) {
    uint32_t orig;
    uint32_t dec;
    if (g_rtc_pie_enabled == 0u) {
        return 0u;
    }
    dec = (elapsed_us == 0u) ? SPBIOS_TIME_DEC_US : elapsed_us;
    orig = g_rtc_wait_us;
    g_rtc_wait_us = orig - dec;
    if (g_rtc_wait_us > orig) {
        g_rtc_pie_enabled = 0u;
        g_rtc_user_flag = 0x80u;
        if ((g_rtc_wait_flag & 0x02u) != 0u) {
            g_rtc_wait_flag = 0x83u;
        } else {
            g_rtc_wait_flag = 0x00u;
        }
        g_rtc_wait_us = 0u;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t spbios_wait_get_remaining(void) {
    return g_rtc_wait_us;
}

WASM_EXPORT uint32_t spbios_wait_get_flag(void) {
    return (uint32_t)g_rtc_wait_flag;
}

WASM_EXPORT uint32_t spbios_wait_get_user_flag(void) {
    return (uint32_t)g_rtc_user_flag;
}

/* ---- INT 15h AH=C0h System Configuration Table (8-byte header) ---- */

WASM_EXPORT uint32_t spbios_sysconf_get_seg(void) {
    return SPBIOS_CONF_SEG;
}

WASM_EXPORT uint32_t spbios_sysconf_get_off(void) {
    return SPBIOS_CONF_OFF;
}

WASM_EXPORT uint32_t spbios_sysconf_encode(uint32_t out_ptr,
                                           uint32_t len,
                                           uint8_t model,
                                           uint8_t submodel,
                                           uint8_t rev,
                                           uint8_t feat1,
                                           uint8_t feat2,
                                           uint8_t feat3) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    spbios_write_u16_le(out + 0, len);
    out[2] = model;
    out[3] = submodel;
    out[4] = rev;
    out[5] = feat1;
    out[6] = feat2;
    out[7] = feat3;
    return 8u;
}

WASM_EXPORT uint32_t spbios_sysconf_encode_default(uint32_t out_ptr) {
    /* Standard PC/AT feature byte 1: 0x74 (RTC, 2nd PIC, kbd intercept, wait) */
    return spbios_sysconf_encode(out_ptr, 8u,
                                 SPBIOS_MODEL_BYTE,
                                 SPBIOS_SUB_MODEL_BYTE,
                                 SPBIOS_BIOS_LEVEL,
                                 0x74u, 0x00u, 0x00u);
}

WASM_EXPORT uint32_t spbios_sysconf_decode_len(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return spbios_read_u16_le((const uint8_t *)(uintptr_t)in_ptr);
}

WASM_EXPORT uint32_t spbios_sysconf_decode_byte(uint32_t in_ptr, uint8_t offset) {
    if (in_ptr == 0u || offset >= 8u) {
        return 0u;
    }
    return (uint32_t)((const uint8_t *)(uintptr_t)in_ptr)[offset];
}

/* ---- ROM ID / Date / Build ID helpers (build_id.c, build_id.h, bios.h) ---- */

WASM_EXPORT uint32_t spbios_build_id_pack(uint8_t day,
                                          uint8_t month,
                                          uint8_t year,
                                          uint8_t special) {
    return ((uint32_t)(day & 0x1Fu))
         | (((uint32_t)(month & 0x0Fu)) << 5)
         | (((uint32_t)(year & 0x0Fu)) << 9)
         | (((uint32_t)(special & 0x07u)) << 13);
}

WASM_EXPORT uint32_t spbios_build_id_default(void) {
    return spbios_build_id_pack(SPBIOS_BUILD_DAY,
                                SPBIOS_BUILD_MONTH,
                                SPBIOS_BUILD_YEAR,
                                SPBIOS_BUILD_SPECIAL);
}

WASM_EXPORT uint32_t spbios_build_id_get_day(uint32_t id) {
    return id & 0x1Fu;
}

WASM_EXPORT uint32_t spbios_build_id_get_month(uint32_t id) {
    return (id >> 5) & 0x0Fu;
}

WASM_EXPORT uint32_t spbios_build_id_get_year(uint32_t id) {
    return (id >> 9) & 0x0Fu;
}

WASM_EXPORT uint32_t spbios_build_id_get_special(uint32_t id) {
    return (id >> 13) & 0x07u;
}

WASM_EXPORT uint32_t spbios_rom_get_model(void) {
    return SPBIOS_MODEL_BYTE;
}

WASM_EXPORT uint32_t spbios_rom_get_submodel(void) {
    return SPBIOS_SUB_MODEL_BYTE;
}

WASM_EXPORT uint32_t spbios_rom_get_bios_level(void) {
    return SPBIOS_BIOS_LEVEL;
}

/* Writes 8-byte ASCII MM/DD/YY date matching build_id.h (07/16/95) */
WASM_EXPORT uint32_t spbios_rom_date_write(uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)('0' + (SPBIOS_BUILD_MONTH / 10u));
    out[1] = (uint8_t)('0' + (SPBIOS_BUILD_MONTH % 10u));
    out[2] = (uint8_t)'/';
    out[3] = (uint8_t)('0' + (SPBIOS_BUILD_DAY / 10u));
    out[4] = (uint8_t)('0' + (SPBIOS_BUILD_DAY % 10u));
    out[5] = (uint8_t)'/';
    out[6] = (uint8_t)'9';
    out[7] = (uint8_t)('0' + (SPBIOS_BUILD_YEAR % 10u));
    return 8u;
}

/* Writes "Base$" (5 bytes) matching base_name[] in build_id.c */
WASM_EXPORT uint32_t spbios_rom_base_name_write(uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)'B';
    out[1] = (uint8_t)'a';
    out[2] = (uint8_t)'s';
    out[3] = (uint8_t)'e';
    out[4] = (uint8_t)'$';
    return 5u;
}

/* ---- INT 1Ah Time-of-Day Tick Counter (0x40:006C) & BCD RTC ---- */

WASM_EXPORT uint32_t spbios_tod_get_ticks_per_day(void) {
    return SPBIOS_TICKS_PER_DAY;
}

WASM_EXPORT void spbios_tod_set(uint32_t ticks, uint8_t ovfl) {
    g_tod_ticks = ticks % SPBIOS_TICKS_PER_DAY;
    g_tod_ovfl = (ovfl != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spbios_tod_get_ticks(void) {
    return g_tod_ticks;
}

WASM_EXPORT uint32_t spbios_tod_peek_ovfl(void) {
    return (uint32_t)g_tod_ovfl;
}

/* INT 1Ah AH=00h returns TIMER_OVFL (40:70h) and clears it to 0 */
WASM_EXPORT uint32_t spbios_tod_get_ovfl_and_clear(void) {
    uint32_t ov = (uint32_t)g_tod_ovfl;
    g_tod_ovfl = 0u;
    return ov;
}

WASM_EXPORT uint32_t spbios_tod_advance_ticks(uint32_t delta) {
    uint32_t rem = delta % SPBIOS_TICKS_PER_DAY;
    uint32_t wraps = delta / SPBIOS_TICKS_PER_DAY;
    uint32_t next = g_tod_ticks + rem;
    if (next >= SPBIOS_TICKS_PER_DAY) {
        next -= SPBIOS_TICKS_PER_DAY;
        wraps++;
    }
    g_tod_ticks = next;
    if (wraps > 0u) {
        g_tod_ovfl = 1u;
    }
    return wraps;
}

/*
 * Exact SoftPC cmos_bis.c set_tod() rational tick conversion:
 *   ticks = hour * 65543 + (min * 2185) / 2 + (sec * 73) / 4
 */
WASM_EXPORT uint32_t spbios_tod_hms_to_ticks(uint8_t hour,
                                             uint8_t min,
                                             uint8_t sec) {
    uint32_t h = (hour > 23u) ? 23u : (uint32_t)hour;
    uint32_t m = (min > 59u) ? 59u : (uint32_t)min;
    uint32_t s = (sec > 59u) ? 59u : (uint32_t)sec;
    uint32_t ticks = (h * SPBIOS_TICKS_PER_HOUR)
                   + ((m * 2185u) / 2u)
                   + ((s * 73u) / 4u);
    if (ticks >= SPBIOS_TICKS_PER_DAY) {
        ticks = SPBIOS_TICKS_PER_DAY - 1u;
    }
    return ticks;
}

/*
 * Converts tick count [0, 1573040) back to HH:MM:SS.
 * Returns packed u32: (hour << 16) | (min << 8) | sec.
 */
WASM_EXPORT uint32_t spbios_tod_ticks_to_hms(uint32_t ticks) {
    uint32_t t = ticks % SPBIOS_TICKS_PER_DAY;
    uint32_t h;
    uint32_t rem;
    uint32_t m;
    uint32_t s;
    /* Match rational rates from cmos_bis.c (4 ticks per 73/4 sec) */
    h = t / SPBIOS_TICKS_PER_HOUR;
    if (h > 23u) {
        h = 23u;
    }
    rem = t - (h * SPBIOS_TICKS_PER_HOUR);
    m = ((rem * 2u) + 1u) / 2185u;
    if (m > 59u) {
        m = 59u;
    }
    rem -= (m * 2185u) / 2u;
    s = ((rem * 4u) + 3u) / 73u;
    if (s > 59u) {
        s = 59u;
    }
    return (h << 16) | (m << 8) | s;
}

WASM_EXPORT void spbios_tod_ticks_to_hms_buf(uint32_t ticks, uint32_t out_ptr) {
    uint32_t hms;
    uint8_t *out;
    if (out_ptr == 0u) {
        return;
    }
    hms = spbios_tod_ticks_to_hms(ticks);
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)((hms >> 16) & 0xFFu);
    out[1] = (uint8_t)((hms >> 8) & 0xFFu);
    out[2] = (uint8_t)(hms & 0xFFu);
}

/* BCD helpers from cmos_bis.c and time_day.c */

WASM_EXPORT uint32_t spbios_bcd_to_bin(uint8_t bcd) {
    return (uint32_t)(bcd & 0x0Fu) + ((uint32_t)((bcd >> 4) & 0x0Fu) * 10u);
}

WASM_EXPORT uint32_t spbios_bin_to_bcd(uint8_t bin) {
    uint32_t v = (uint32_t)bin % 100u;
    return ((v / 10u) << 4) | (v % 10u);
}

WASM_EXPORT uint32_t spbios_rtc_is_valid_bcd(uint8_t bcd) {
    if ((bcd & 0x0Fu) > 9u || ((bcd >> 4) & 0x0Fu) > 9u) {
        return 0u;
    }
    return 1u;
}

/* INT 1Ah AH=02h/03h register pack: CH=hr, CL=min, DH=sec, DL=dse */
WASM_EXPORT uint32_t spbios_rtc_pack_time(uint8_t hour,
                                          uint8_t min,
                                          uint8_t sec,
                                          uint8_t dse) {
    uint32_t ch = spbios_bin_to_bcd(hour);
    uint32_t cl = spbios_bin_to_bcd(min);
    uint32_t dh = spbios_bin_to_bcd(sec);
    uint32_t dl = (dse != 0u) ? 1u : 0u;
    return (ch << 24) | (cl << 16) | (dh << 8) | dl;
}

WASM_EXPORT void spbios_rtc_unpack_time_buf(uint32_t packed, uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)spbios_bcd_to_bin((uint8_t)((packed >> 24) & 0xFFu));
    out[1] = (uint8_t)spbios_bcd_to_bin((uint8_t)((packed >> 16) & 0xFFu));
    out[2] = (uint8_t)spbios_bcd_to_bin((uint8_t)((packed >> 8) & 0xFFu));
    out[3] = (uint8_t)(packed & 0x01u);
}

/* INT 1Ah AH=04h/05h register pack: CH=century, CL=year, DH=month, DL=day */
WASM_EXPORT uint32_t spbios_rtc_pack_date(uint8_t century,
                                          uint8_t year,
                                          uint8_t month,
                                          uint8_t day) {
    uint32_t ch = spbios_bin_to_bcd(century);
    uint32_t cl = spbios_bin_to_bcd(year);
    uint32_t dh = spbios_bin_to_bcd(month);
    uint32_t dl = spbios_bin_to_bcd(day);
    return (ch << 24) | (cl << 16) | (dh << 8) | dl;
}

WASM_EXPORT void spbios_rtc_unpack_date_buf(uint32_t packed, uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)spbios_bcd_to_bin((uint8_t)((packed >> 24) & 0xFFu));
    out[1] = (uint8_t)spbios_bcd_to_bin((uint8_t)((packed >> 16) & 0xFFu));
    out[2] = (uint8_t)spbios_bcd_to_bin((uint8_t)((packed >> 8) & 0xFFu));
    out[3] = (uint8_t)spbios_bcd_to_bin((uint8_t)(packed & 0xFFu));
}

WASM_EXPORT uint32_t spbios_rtc_validate_time_bcd(uint8_t ch_hr,
                                                  uint8_t cl_min,
                                                  uint8_t dh_sec) {
    if (spbios_rtc_is_valid_bcd(ch_hr) == 0u || ch_hr > 0x23u) {
        return 0u;
    }
    if (spbios_rtc_is_valid_bcd(cl_min) == 0u || cl_min > 0x59u) {
        return 0u;
    }
    if (spbios_rtc_is_valid_bcd(dh_sec) == 0u || dh_sec > 0x59u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t spbios_rtc_validate_date_bcd(uint8_t ch_cen,
                                                  uint8_t cl_yr,
                                                  uint8_t dh_mon,
                                                  uint8_t dl_day) {
    if (spbios_rtc_is_valid_bcd(ch_cen) == 0u) {
        return 0u;
    }
    if (spbios_rtc_is_valid_bcd(cl_yr) == 0u) {
        return 0u;
    }
    if (spbios_rtc_is_valid_bcd(dh_mon) == 0u || dh_mon < 0x01u || dh_mon > 0x12u) {
        return 0u;
    }
    if (spbios_rtc_is_valid_bcd(dl_day) == 0u || dl_day < 0x01u || dl_day > 0x31u) {
        return 0u;
    }
    return 1u;
}
