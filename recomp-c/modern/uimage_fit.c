/*
 * Standalone freestanding wasm32 U-Boot legacy uImage header and
 * Devicetree Specification v0.4 FDT (Flattened Device Tree / DTB) codec.
 *
 * Specifications:
 *   - U-Boot Legacy uImage format (include/image.h, 64-byte big-endian):
 *       ih_magic (0x27051956), ih_hcrc (CRC-32 IEEE over 64B header with
 *       ih_hcrc zeroed), ih_time, ih_size, ih_load, ih_ep, ih_dcrc (CRC-32
 *       over payload data), ih_os, ih_arch, ih_type, ih_comp, ih_name[32].
 *   - Devicetree Specification v0.4, Chapter 5 (big-endian):
 *       FDT Header (40 bytes, magic 0xD00DFEED),
 *       Memory Reservation Block (16-byte address/size entries, hi/lo BE32),
 *       Structure Block token walker (FDT_BEGIN_NODE=1, FDT_END_NODE=2,
 *       FDT_PROP=3, FDT_NOP=4, FDT_END=9),
 *       Node path and property lookup helpers.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - No 64-bit arithmetic patterns that emit __multi3.
 *   - uint8_t / uint32_t for exported ABI params to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define UIMAGE_FIT_ABI_VERSION 0x00010000u

/* ---- Status / error codes ---- */

#define UF_OK                  0
#define UF_ERR_NULL           (-1)
#define UF_ERR_SIZE           (-2)
#define UF_ERR_MAGIC          (-3)
#define UF_ERR_HCRC           (-4)
#define UF_ERR_DCRC           (-5)
#define UF_ERR_ALIGN          (-6)
#define UF_ERR_VERSION        (-7)
#define UF_ERR_BOUNDS         (-8)
#define UF_ERR_OVERLAP        (-9)
#define UF_ERR_BAD_TOKEN      (-10)
#define UF_ERR_NESTING        (-11)
#define UF_ERR_TRUNCATED      (-12)
#define UF_ERR_STRING         (-13)
#define UF_ERR_INDEX          (-14)
#define UF_ERR_NOT_FOUND      (-15)
#define UF_ERR_PATH           (-16)
#define UF_ERR_END            (-17)

/* ---- U-Boot legacy uImage constants ---- */

#define IH_MAGIC              0x27051956u
#define IH_HEADER_SIZE        64u
#define IH_NMLEN              32u

#define IH_OFF_MAGIC          0u
#define IH_OFF_HCRC           4u
#define IH_OFF_TIME           8u
#define IH_OFF_SIZE           12u
#define IH_OFF_LOAD           16u
#define IH_OFF_EP             20u
#define IH_OFF_DCRC           24u
#define IH_OFF_OS             28u
#define IH_OFF_ARCH           29u
#define IH_OFF_TYPE           30u
#define IH_OFF_COMP           31u
#define IH_OFF_NAME           32u

/* OS codes (common subset from U-Boot include/image.h) */
#define IH_OS_INVALID         0u
#define IH_OS_OPENBSD         1u
#define IH_OS_NETBSD          2u
#define IH_OS_FREEBSD         3u
#define IH_OS_4_4BSD          4u
#define IH_OS_LINUX           5u
#define IH_OS_SVR4            6u
#define IH_OS_ESIX            7u
#define IH_OS_SOLARIS         8u
#define IH_OS_IRIX            9u
#define IH_OS_SCO             10u
#define IH_OS_DELL            11u
#define IH_OS_NCR             12u
#define IH_OS_LYNXOS          13u
#define IH_OS_VXWORKS         14u
#define IH_OS_PSOS            15u
#define IH_OS_QNX             16u
#define IH_OS_U_BOOT          17u
#define IH_OS_RTEMS           18u
#define IH_OS_ARTOS           19u
#define IH_OS_UNITY           20u
#define IH_OS_INTEGRITY       21u
#define IH_OS_OSE             22u
#define IH_OS_PLAN9           23u
#define IH_OS_OPENRTOS        24u
#define IH_OS_ARM_TRUSTED_FW  25u
#define IH_OS_TEE             26u
#define IH_OS_OPENSBI         27u
#define IH_OS_EFI             28u

/* Architecture codes (common subset) */
#define IH_ARCH_INVALID       0u
#define IH_ARCH_ALPHA         1u
#define IH_ARCH_ARM           2u
#define IH_ARCH_I386          3u
#define IH_ARCH_IA64          4u
#define IH_ARCH_MIPS          5u
#define IH_ARCH_MIPS64        6u
#define IH_ARCH_PPC           7u
#define IH_ARCH_S390          8u
#define IH_ARCH_SH            9u
#define IH_ARCH_SPARC         10u
#define IH_ARCH_SPARC64       11u
#define IH_ARCH_M68K          12u
#define IH_ARCH_NIOS          13u
#define IH_ARCH_MICROBLAZE    14u
#define IH_ARCH_NIOS2         15u
#define IH_ARCH_BLACKFIN      16u
#define IH_ARCH_AVR32         17u
#define IH_ARCH_ST200         18u
#define IH_ARCH_SANDBOX       19u
#define IH_ARCH_NDS32         20u
#define IH_ARCH_OPENRISC      21u
#define IH_ARCH_ARM64         22u
#define IH_ARCH_ARC           23u
#define IH_ARCH_X86_64        24u
#define IH_ARCH_XTENSA        25u
#define IH_ARCH_RISCV         26u

/* Image type codes (common subset) */
#define IH_TYPE_INVALID       0u
#define IH_TYPE_STANDALONE    1u
#define IH_TYPE_KERNEL        2u
#define IH_TYPE_RAMDISK       3u
#define IH_TYPE_MULTI         4u
#define IH_TYPE_FIRMWARE      5u
#define IH_TYPE_SCRIPT        6u
#define IH_TYPE_FILESYSTEM    7u
#define IH_TYPE_FLATDT        8u
#define IH_TYPE_KWBIMAGE      9u
#define IH_TYPE_IMXIMAGE      10u
#define IH_TYPE_KERNEL_NOLOAD 14u

/* Compression codes */
#define IH_COMP_NONE          0u
#define IH_COMP_GZIP          1u
#define IH_COMP_BZIP2         2u
#define IH_COMP_LZMA          3u
#define IH_COMP_LZO           4u
#define IH_COMP_LZ4           5u
#define IH_COMP_ZSTD          6u

/* ---- Devicetree FDT constants (Spec v0.4) ---- */

#define FDT_MAGIC             0xD00DFEEDu
#define FDT_HEADER_SIZE       40u
#define FDT_RSVENT_SIZE       16u
#define FDT_MIN_VERSION       1u
#define FDT_CURRENT_VERSION   17u

#define FDT_BEGIN_NODE        1u
#define FDT_END_NODE          2u
#define FDT_PROP              3u
#define FDT_NOP               4u
#define FDT_END               9u

#define FDT_OFF_MAGIC             0u
#define FDT_OFF_TOTALSIZE         4u
#define FDT_OFF_OFF_DT_STRUCT     8u
#define FDT_OFF_OFF_DT_STRINGS    12u
#define FDT_OFF_OFF_MEM_RSVMAP    16u
#define FDT_OFF_VERSION           20u
#define FDT_OFF_LAST_COMP_VERSION 24u
#define FDT_OFF_BOOT_CPUID_PHYS   28u
#define FDT_OFF_SIZE_DT_STRINGS   32u
#define FDT_OFF_SIZE_DT_STRUCT    36u

/* Static IO scratch buffer for JS callers */
#define UF_IO_BUF_CAP         16384u

/* ---- Static state (avoids wasm32 stack pressure and malloc) ---- */

typedef struct {
    uint32_t magic;
    uint32_t hcrc;
    uint32_t time;
    uint32_t size;
    uint32_t load;
    uint32_t ep;
    uint32_t dcrc;
    uint8_t  os;
    uint8_t  arch;
    uint8_t  type;
    uint8_t  comp;
    uint8_t  name[IH_NMLEN + 1u];
    uint32_t name_len;
} UImageHeaderState;

typedef struct {
    uint32_t magic;
    uint32_t totalsize;
    uint32_t off_dt_struct;
    uint32_t off_dt_strings;
    uint32_t off_mem_rsvmap;
    uint32_t version;
    uint32_t last_comp_version;
    uint32_t boot_cpuid_phys;
    uint32_t size_dt_strings;
    uint32_t size_dt_struct;
} FdtHeaderState;

typedef struct {
    uint32_t addr_hi;
    uint32_t addr_lo;
    uint32_t size_hi;
    uint32_t size_lo;
} FdtRsvEntryState;

typedef struct {
    uint32_t node_count;
    uint32_t prop_count;
    uint32_t nop_count;
    uint32_t max_depth;
} FdtStructStats;

typedef struct {
    uint32_t offset;
    uint32_t end;
    uint32_t off_dt_strings;
    uint32_t size_dt_strings;
    uint32_t depth;
    uint32_t cur_token;
    uint32_t cur_offset;
    uint32_t cur_depth;
    uint32_t cur_name_off;
    uint32_t cur_name_len;
    uint32_t cur_val_off;
    uint32_t cur_val_len;
    uint8_t  active;
    uint8_t  done;
} FdtWalkState;

typedef struct {
    uint32_t val_off;
    uint32_t val_len;
    uint32_t name_off;
} FdtFoundProp;

static uint8_t           g_io_buf[UF_IO_BUF_CAP];
static uint8_t           g_hcrc_scratch[IH_HEADER_SIZE];
static uint32_t          g_crc32_tab[256];
static uint8_t           g_crc32_ready;

static UImageHeaderState g_uimg;
static FdtHeaderState    g_fdt;
static FdtRsvEntryState  g_rsv;
static FdtStructStats    g_fdt_stats;
static FdtWalkState      g_walk;
static FdtFoundProp      g_found;

/* ---- Freestanding low-level helpers ---- */

INTERNAL uint32_t rd_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void wr_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL void zero_bytes(uint8_t *dst, uint32_t n) {
    volatile uint8_t *p = dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    volatile uint8_t *d = dst;
    uint32_t i;
    if (dst == src || n == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < n; i++) {
            d[i] = src[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            d[i - 1u] = src[i - 1u];
        }
    }
}

INTERNAL int32_t align4_up_checked(uint32_t val, uint32_t *out) {
    if (val > 0xFFFFFFFCu) {
        return UF_ERR_BOUNDS;
    }
    *out = (val + 3u) & ~3u;
    return UF_OK;
}

INTERNAL int32_t add_u32_checked(uint32_t a, uint32_t b, uint32_t *out) {
    if (a > 0xFFFFFFFFu - b) {
        return UF_ERR_BOUNDS;
    }
    *out = a + b;
    return UF_OK;
}

INTERNAL int32_t ranges_overlap(uint32_t a_off, uint32_t a_len,
                                uint32_t b_off, uint32_t b_len) {
    uint32_t a_end;
    uint32_t b_end;
    if (a_len == 0u || b_len == 0u) {
        return 0;
    }
    a_end = a_off + a_len;
    b_end = b_off + b_len;
    return (a_off < b_end) && (b_off < a_end);
}

INTERNAL uint32_t cstr_len_bounded(const uint8_t *s, uint32_t max_len, int32_t *found_nul) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        if (s[i] == 0u) {
            if (found_nul != NULL) {
                *found_nul = 1;
            }
            return i;
        }
    }
    if (found_nul != NULL) {
        *found_nul = 0;
    }
    return max_len;
}

INTERNAL int32_t bytes_eq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- CRC-32 IEEE 802.3 (polynomial 0xEDB88320, reflected) ---- */

INTERNAL void crc32_init(void) {
    uint32_t i;
    uint32_t j;
    if (g_crc32_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (j = 0u; j < 8u; j++) {
            if ((c & 1u) != 0u) {
                c = 0xEDB88320u ^ (c >> 1);
            } else {
                c = c >> 1;
            }
        }
        g_crc32_tab[i] = c;
    }
    g_crc32_ready = 1u;
}

WASM_EXPORT uint32_t uimage_crc32_update(uint32_t crc, const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t c = crc ^ 0xFFFFFFFFu;
    if (buf == NULL || len == 0u) {
        return crc;
    }
    crc32_init();
    for (i = 0u; i < len; i++) {
        c = g_crc32_tab[(c ^ buf[i]) & 0xFFu] ^ (c >> 8);
    }
    return c ^ 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t uimage_crc32(const uint8_t *buf, uint32_t len) {
    if (buf == NULL || len == 0u) {
        return 0u;
    }
    return uimage_crc32_update(0u, buf, len);
}

/* ---- Module ABI / IO buffer exports ---- */

WASM_EXPORT uint32_t uimage_fit_abi_version(void) {
    return UIMAGE_FIT_ABI_VERSION;
}

WASM_EXPORT uint8_t *uimage_fit_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t uimage_fit_io_cap(void) {
    return UF_IO_BUF_CAP;
}

WASM_EXPORT void uimage_fit_reset(void) {
    zero_bytes((uint8_t *)&g_uimg, (uint32_t)sizeof(g_uimg));
    zero_bytes((uint8_t *)&g_fdt, (uint32_t)sizeof(g_fdt));
    zero_bytes((uint8_t *)&g_rsv, (uint32_t)sizeof(g_rsv));
    zero_bytes((uint8_t *)&g_fdt_stats, (uint32_t)sizeof(g_fdt_stats));
    zero_bytes((uint8_t *)&g_walk, (uint32_t)sizeof(g_walk));
    zero_bytes((uint8_t *)&g_found, (uint32_t)sizeof(g_found));
}

/* ---- U-Boot legacy uImage codec ---- */

WASM_EXPORT uint32_t uimage_header_size(void) {
    return IH_HEADER_SIZE;
}

INTERNAL uint32_t uimage_calc_hcrc(const uint8_t *hdr) {
    copy_bytes(g_hcrc_scratch, hdr, IH_HEADER_SIZE);
    wr_be32(g_hcrc_scratch + IH_OFF_HCRC, 0u);
    return uimage_crc32(g_hcrc_scratch, IH_HEADER_SIZE);
}

WASM_EXPORT int32_t uimage_decode(const uint8_t *buf, uint32_t buf_len) {
    uint32_t magic;
    uint32_t i;
    if (buf == NULL) {
        return UF_ERR_NULL;
    }
    if (buf_len < IH_HEADER_SIZE) {
        return UF_ERR_SIZE;
    }
    magic = rd_be32(buf + IH_OFF_MAGIC);
    if (magic != IH_MAGIC) {
        return UF_ERR_MAGIC;
    }
    g_uimg.magic = magic;
    g_uimg.hcrc  = rd_be32(buf + IH_OFF_HCRC);
    g_uimg.time  = rd_be32(buf + IH_OFF_TIME);
    g_uimg.size  = rd_be32(buf + IH_OFF_SIZE);
    g_uimg.load  = rd_be32(buf + IH_OFF_LOAD);
    g_uimg.ep    = rd_be32(buf + IH_OFF_EP);
    g_uimg.dcrc  = rd_be32(buf + IH_OFF_DCRC);
    g_uimg.os    = buf[IH_OFF_OS];
    g_uimg.arch  = buf[IH_OFF_ARCH];
    g_uimg.type  = buf[IH_OFF_TYPE];
    g_uimg.comp  = buf[IH_OFF_COMP];
    g_uimg.name_len = 0u;
    for (i = 0u; i < IH_NMLEN; i++) {
        uint8_t ch = buf[IH_OFF_NAME + i];
        g_uimg.name[i] = ch;
        if (ch == 0u && g_uimg.name_len == 0u) {
            g_uimg.name_len = i;
        }
    }
    g_uimg.name[IH_NMLEN] = 0u;
    if (g_uimg.name_len == 0u && buf[IH_OFF_NAME] != 0u) {
        g_uimg.name_len = IH_NMLEN;
    }
    return UF_OK;
}

WASM_EXPORT int32_t uimage_verify_header(const uint8_t *buf, uint32_t buf_len) {
    int32_t rc = uimage_decode(buf, buf_len);
    uint32_t expected_hcrc;
    if (rc != UF_OK) {
        return rc;
    }
    expected_hcrc = uimage_calc_hcrc(buf);
    if (expected_hcrc != g_uimg.hcrc) {
        return UF_ERR_HCRC;
    }
    return UF_OK;
}

WASM_EXPORT int32_t uimage_verify_data_split(const uint8_t *hdr, uint32_t hdr_len,
                                             const uint8_t *data, uint32_t data_len) {
    int32_t rc = uimage_verify_header(hdr, hdr_len);
    uint32_t calc_dcrc;
    if (rc != UF_OK) {
        return rc;
    }
    if (g_uimg.size > 0u && data == NULL) {
        return UF_ERR_NULL;
    }
    if (data_len < g_uimg.size) {
        return UF_ERR_SIZE;
    }
    calc_dcrc = (g_uimg.size == 0u) ? 0u : uimage_crc32(data, g_uimg.size);
    if (calc_dcrc != g_uimg.dcrc) {
        return UF_ERR_DCRC;
    }
    return UF_OK;
}

WASM_EXPORT int32_t uimage_verify_data(const uint8_t *buf, uint32_t buf_len) {
    int32_t rc = uimage_verify_header(buf, buf_len);
    uint32_t total;
    uint32_t calc_dcrc;
    if (rc != UF_OK) {
        return rc;
    }
    rc = add_u32_checked(IH_HEADER_SIZE, g_uimg.size, &total);
    if (rc != UF_OK || total > buf_len) {
        return UF_ERR_SIZE;
    }
    calc_dcrc = (g_uimg.size == 0u) ? 0u : uimage_crc32(buf + IH_HEADER_SIZE, g_uimg.size);
    if (calc_dcrc != g_uimg.dcrc) {
        return UF_ERR_DCRC;
    }
    return UF_OK;
}

WASM_EXPORT int32_t uimage_encode(uint8_t *out_hdr, uint32_t out_cap,
                                  uint32_t time, uint32_t size,
                                  uint32_t load, uint32_t ep,
                                  uint32_t dcrc,
                                  uint8_t os, uint8_t arch,
                                  uint8_t type, uint8_t comp,
                                  const uint8_t *name, uint32_t name_len) {
    uint32_t copy_len;
    uint32_t hcrc;
    if (out_hdr == NULL) {
        return UF_ERR_NULL;
    }
    if (out_cap < IH_HEADER_SIZE) {
        return UF_ERR_SIZE;
    }
    zero_bytes(out_hdr, IH_HEADER_SIZE);
    wr_be32(out_hdr + IH_OFF_MAGIC, IH_MAGIC);
    wr_be32(out_hdr + IH_OFF_HCRC,  0u);
    wr_be32(out_hdr + IH_OFF_TIME,  time);
    wr_be32(out_hdr + IH_OFF_SIZE,  size);
    wr_be32(out_hdr + IH_OFF_LOAD,  load);
    wr_be32(out_hdr + IH_OFF_EP,    ep);
    wr_be32(out_hdr + IH_OFF_DCRC,  dcrc);
    out_hdr[IH_OFF_OS]   = os;
    out_hdr[IH_OFF_ARCH] = arch;
    out_hdr[IH_OFF_TYPE] = type;
    out_hdr[IH_OFF_COMP] = comp;

    if (name != NULL && name_len > 0u) {
        copy_len = (name_len > IH_NMLEN) ? IH_NMLEN : name_len;
        copy_bytes(out_hdr + IH_OFF_NAME, name, copy_len);
    }

    hcrc = uimage_crc32(out_hdr, IH_HEADER_SIZE);
    wr_be32(out_hdr + IH_OFF_HCRC, hcrc);
    return (int32_t)IH_HEADER_SIZE;
}

WASM_EXPORT int32_t uimage_encode_with_data(uint8_t *out_buf, uint32_t out_cap,
                                            uint32_t time, uint32_t load, uint32_t ep,
                                            uint8_t os, uint8_t arch,
                                            uint8_t type, uint8_t comp,
                                            const uint8_t *name, uint32_t name_len,
                                            const uint8_t *data, uint32_t data_len) {
    uint32_t total;
    uint32_t dcrc;
    int32_t rc;
    if (out_buf == NULL) {
        return UF_ERR_NULL;
    }
    if (data_len > 0u && data == NULL) {
        return UF_ERR_NULL;
    }
    rc = add_u32_checked(IH_HEADER_SIZE, data_len, &total);
    if (rc != UF_OK || total > out_cap) {
        return UF_ERR_SIZE;
    }
    dcrc = (data_len == 0u) ? 0u : uimage_crc32(data, data_len);
    if (data_len > 0u && (out_buf + IH_HEADER_SIZE) != data) {
        copy_bytes(out_buf + IH_HEADER_SIZE, data, data_len);
    }
    rc = uimage_encode(out_buf, out_cap, time, data_len, load, ep, dcrc,
                       os, arch, type, comp, name, name_len);
    if (rc < 0) {
        return rc;
    }
    return (int32_t)total;
}

WASM_EXPORT uint32_t uimage_get_magic(void) { return g_uimg.magic; }
WASM_EXPORT uint32_t uimage_get_hcrc(void)  { return g_uimg.hcrc; }
WASM_EXPORT uint32_t uimage_get_time(void)  { return g_uimg.time; }
WASM_EXPORT uint32_t uimage_get_size(void)  { return g_uimg.size; }
WASM_EXPORT uint32_t uimage_get_load(void)  { return g_uimg.load; }
WASM_EXPORT uint32_t uimage_get_ep(void)    { return g_uimg.ep; }
WASM_EXPORT uint32_t uimage_get_dcrc(void)  { return g_uimg.dcrc; }
WASM_EXPORT uint32_t uimage_get_os(void)    { return (uint32_t)g_uimg.os; }
WASM_EXPORT uint32_t uimage_get_arch(void)  { return (uint32_t)g_uimg.arch; }
WASM_EXPORT uint32_t uimage_get_type(void)  { return (uint32_t)g_uimg.type; }
WASM_EXPORT uint32_t uimage_get_comp(void)  { return (uint32_t)g_uimg.comp; }
WASM_EXPORT const uint8_t *uimage_get_name_ptr(void) { return g_uimg.name; }
WASM_EXPORT uint32_t uimage_get_name_len(void) { return g_uimg.name_len; }

WASM_EXPORT const uint8_t *uimage_name_os(uint8_t os) {
    switch (os) {
        case IH_OS_OPENBSD:        return (const uint8_t *)"openbsd";
        case IH_OS_NETBSD:         return (const uint8_t *)"netbsd";
        case IH_OS_FREEBSD:        return (const uint8_t *)"freebsd";
        case IH_OS_4_4BSD:         return (const uint8_t *)"4_4bsd";
        case IH_OS_LINUX:          return (const uint8_t *)"linux";
        case IH_OS_VXWORKS:        return (const uint8_t *)"vxworks";
        case IH_OS_QNX:            return (const uint8_t *)"qnx";
        case IH_OS_U_BOOT:         return (const uint8_t *)"u-boot";
        case IH_OS_RTEMS:          return (const uint8_t *)"rtems";
        case IH_OS_PLAN9:          return (const uint8_t *)"plan9";
        case IH_OS_ARM_TRUSTED_FW: return (const uint8_t *)"arm-trusted-firmware";
        case IH_OS_TEE:            return (const uint8_t *)"tee";
        case IH_OS_OPENSBI:        return (const uint8_t *)"opensbi";
        case IH_OS_EFI:            return (const uint8_t *)"efi";
        default:                   return (const uint8_t *)"unknown";
    }
}

WASM_EXPORT const uint8_t *uimage_name_arch(uint8_t arch) {
    switch (arch) {
        case IH_ARCH_ALPHA:   return (const uint8_t *)"alpha";
        case IH_ARCH_ARM:     return (const uint8_t *)"arm";
        case IH_ARCH_I386:    return (const uint8_t *)"x86";
        case IH_ARCH_IA64:    return (const uint8_t *)"ia64";
        case IH_ARCH_MIPS:    return (const uint8_t *)"mips";
        case IH_ARCH_MIPS64:  return (const uint8_t *)"mips64";
        case IH_ARCH_PPC:     return (const uint8_t *)"powerpc";
        case IH_ARCH_S390:    return (const uint8_t *)"s390";
        case IH_ARCH_SH:      return (const uint8_t *)"sh";
        case IH_ARCH_SPARC:   return (const uint8_t *)"sparc";
        case IH_ARCH_SPARC64: return (const uint8_t *)"sparc64";
        case IH_ARCH_M68K:    return (const uint8_t *)"m68k";
        case IH_ARCH_ARM64:   return (const uint8_t *)"arm64";
        case IH_ARCH_X86_64:  return (const uint8_t *)"x86_64";
        case IH_ARCH_RISCV:   return (const uint8_t *)"riscv";
        default:              return (const uint8_t *)"unknown";
    }
}

WASM_EXPORT const uint8_t *uimage_name_type(uint8_t type) {
    switch (type) {
        case IH_TYPE_STANDALONE:    return (const uint8_t *)"standalone";
        case IH_TYPE_KERNEL:        return (const uint8_t *)"kernel";
        case IH_TYPE_RAMDISK:       return (const uint8_t *)"ramdisk";
        case IH_TYPE_MULTI:         return (const uint8_t *)"multi";
        case IH_TYPE_FIRMWARE:      return (const uint8_t *)"firmware";
        case IH_TYPE_SCRIPT:        return (const uint8_t *)"script";
        case IH_TYPE_FILESYSTEM:    return (const uint8_t *)"filesystem";
        case IH_TYPE_FLATDT:        return (const uint8_t *)"flat_dt";
        case IH_TYPE_KERNEL_NOLOAD: return (const uint8_t *)"kernel_noload";
        default:                    return (const uint8_t *)"unknown";
    }
}

WASM_EXPORT const uint8_t *uimage_name_comp(uint8_t comp) {
    switch (comp) {
        case IH_COMP_NONE:  return (const uint8_t *)"none";
        case IH_COMP_GZIP:  return (const uint8_t *)"gzip";
        case IH_COMP_BZIP2: return (const uint8_t *)"bzip2";
        case IH_COMP_LZMA:  return (const uint8_t *)"lzma";
        case IH_COMP_LZO:   return (const uint8_t *)"lzo";
        case IH_COMP_LZ4:   return (const uint8_t *)"lz4";
        case IH_COMP_ZSTD:  return (const uint8_t *)"zstd";
        default:            return (const uint8_t *)"unknown";
    }
}

/* ---- Devicetree FDT Header codec ---- */

WASM_EXPORT uint32_t fdt_header_size(void) {
    return FDT_HEADER_SIZE;
}

INTERNAL int32_t fdt_parse_and_check_header(const uint8_t *dtb, uint32_t dtb_len,
                                            FdtHeaderState *hdr) {
    uint32_t end_struct;
    uint32_t end_strings;
    uint32_t end_rsv_min;

    if (dtb == NULL) {
        return UF_ERR_NULL;
    }
    if (dtb_len < FDT_HEADER_SIZE) {
        return UF_ERR_SIZE;
    }
    hdr->magic = rd_be32(dtb + FDT_OFF_MAGIC);
    if (hdr->magic != FDT_MAGIC) {
        return UF_ERR_MAGIC;
    }
    hdr->totalsize         = rd_be32(dtb + FDT_OFF_TOTALSIZE);
    hdr->off_dt_struct     = rd_be32(dtb + FDT_OFF_OFF_DT_STRUCT);
    hdr->off_dt_strings    = rd_be32(dtb + FDT_OFF_OFF_DT_STRINGS);
    hdr->off_mem_rsvmap    = rd_be32(dtb + FDT_OFF_OFF_MEM_RSVMAP);
    hdr->version           = rd_be32(dtb + FDT_OFF_VERSION);
    hdr->last_comp_version = rd_be32(dtb + FDT_OFF_LAST_COMP_VERSION);
    hdr->boot_cpuid_phys   = rd_be32(dtb + FDT_OFF_BOOT_CPUID_PHYS);
    hdr->size_dt_strings   = rd_be32(dtb + FDT_OFF_SIZE_DT_STRINGS);
    hdr->size_dt_struct    = rd_be32(dtb + FDT_OFF_SIZE_DT_STRUCT);

    if (hdr->totalsize < FDT_HEADER_SIZE || hdr->totalsize > dtb_len) {
        return UF_ERR_BOUNDS;
    }
    if (hdr->version < FDT_MIN_VERSION || hdr->last_comp_version > hdr->version) {
        return UF_ERR_VERSION;
    }

    /* Alignment checks per Devicetree Spec v0.4 */
    if ((hdr->off_mem_rsvmap & 7u) != 0u) {
        return UF_ERR_ALIGN;
    }
    if ((hdr->off_dt_struct & 3u) != 0u) {
        return UF_ERR_ALIGN;
    }

    /* Block range checks (overflow-safe) */
    if (hdr->off_mem_rsvmap < FDT_HEADER_SIZE) {
        return UF_ERR_BOUNDS;
    }
    if (add_u32_checked(hdr->off_mem_rsvmap, FDT_RSVENT_SIZE, &end_rsv_min) != UF_OK ||
        end_rsv_min > hdr->totalsize) {
        return UF_ERR_BOUNDS;
    }

    if (hdr->off_dt_struct < FDT_HEADER_SIZE || hdr->size_dt_struct < 4u) {
        return UF_ERR_BOUNDS;
    }
    if (add_u32_checked(hdr->off_dt_struct, hdr->size_dt_struct, &end_struct) != UF_OK ||
        end_struct > hdr->totalsize) {
        return UF_ERR_BOUNDS;
    }

    if (hdr->off_dt_strings < FDT_HEADER_SIZE) {
        return UF_ERR_BOUNDS;
    }
    if (add_u32_checked(hdr->off_dt_strings, hdr->size_dt_strings, &end_strings) != UF_OK ||
        end_strings > hdr->totalsize) {
        return UF_ERR_BOUNDS;
    }

    if (ranges_overlap(hdr->off_dt_struct, hdr->size_dt_struct,
                       hdr->off_dt_strings, hdr->size_dt_strings) != 0) {
        return UF_ERR_OVERLAP;
    }
    if (ranges_overlap(hdr->off_mem_rsvmap, FDT_RSVENT_SIZE,
                       hdr->off_dt_struct, hdr->size_dt_struct) != 0) {
        return UF_ERR_OVERLAP;
    }
    if (ranges_overlap(hdr->off_mem_rsvmap, FDT_RSVENT_SIZE,
                       hdr->off_dt_strings, hdr->size_dt_strings) != 0) {
        return UF_ERR_OVERLAP;
    }

    return UF_OK;
}

WASM_EXPORT int32_t fdt_decode_header(const uint8_t *dtb, uint32_t dtb_len) {
    return fdt_parse_and_check_header(dtb, dtb_len, &g_fdt);
}

WASM_EXPORT int32_t fdt_validate_header(const uint8_t *dtb, uint32_t dtb_len) {
    FdtHeaderState tmp;
    return fdt_parse_and_check_header(dtb, dtb_len, &tmp);
}

WASM_EXPORT int32_t fdt_encode_header(uint8_t *out, uint32_t out_cap,
                                      uint32_t totalsize,
                                      uint32_t off_dt_struct,
                                      uint32_t off_dt_strings,
                                      uint32_t off_mem_rsvmap,
                                      uint32_t version,
                                      uint32_t last_comp_version,
                                      uint32_t boot_cpuid_phys,
                                      uint32_t size_dt_strings,
                                      uint32_t size_dt_struct) {
    if (out == NULL) {
        return UF_ERR_NULL;
    }
    if (out_cap < FDT_HEADER_SIZE) {
        return UF_ERR_SIZE;
    }
    wr_be32(out + FDT_OFF_MAGIC,             FDT_MAGIC);
    wr_be32(out + FDT_OFF_TOTALSIZE,         totalsize);
    wr_be32(out + FDT_OFF_OFF_DT_STRUCT,     off_dt_struct);
    wr_be32(out + FDT_OFF_OFF_DT_STRINGS,    off_dt_strings);
    wr_be32(out + FDT_OFF_OFF_MEM_RSVMAP,    off_mem_rsvmap);
    wr_be32(out + FDT_OFF_VERSION,           version);
    wr_be32(out + FDT_OFF_LAST_COMP_VERSION, last_comp_version);
    wr_be32(out + FDT_OFF_BOOT_CPUID_PHYS,   boot_cpuid_phys);
    wr_be32(out + FDT_OFF_SIZE_DT_STRINGS,   size_dt_strings);
    wr_be32(out + FDT_OFF_SIZE_DT_STRUCT,    size_dt_struct);
    return (int32_t)FDT_HEADER_SIZE;
}

WASM_EXPORT uint32_t fdt_get_magic(void)             { return g_fdt.magic; }
WASM_EXPORT uint32_t fdt_get_totalsize(void)         { return g_fdt.totalsize; }
WASM_EXPORT uint32_t fdt_get_off_dt_struct(void)     { return g_fdt.off_dt_struct; }
WASM_EXPORT uint32_t fdt_get_off_dt_strings(void)    { return g_fdt.off_dt_strings; }
WASM_EXPORT uint32_t fdt_get_off_mem_rsvmap(void)    { return g_fdt.off_mem_rsvmap; }
WASM_EXPORT uint32_t fdt_get_version(void)           { return g_fdt.version; }
WASM_EXPORT uint32_t fdt_get_last_comp_version(void) { return g_fdt.last_comp_version; }
WASM_EXPORT uint32_t fdt_get_boot_cpuid_phys(void)   { return g_fdt.boot_cpuid_phys; }
WASM_EXPORT uint32_t fdt_get_size_dt_strings(void)   { return g_fdt.size_dt_strings; }
WASM_EXPORT uint32_t fdt_get_size_dt_struct(void)    { return g_fdt.size_dt_struct; }

/* ---- FDT Memory Reservation Map walker (16-byte entries) ---- */

WASM_EXPORT int32_t fdt_rsvmap_count(const uint8_t *dtb, uint32_t dtb_len) {
    FdtHeaderState hdr;
    uint32_t off;
    uint32_t count = 0u;
    int32_t rc = fdt_parse_and_check_header(dtb, dtb_len, &hdr);
    if (rc != UF_OK) {
        return rc;
    }
    off = hdr.off_mem_rsvmap;
    for (;;) {
        uint32_t next;
        uint32_t addr_hi, addr_lo, size_hi, size_lo;
        if (add_u32_checked(off, FDT_RSVENT_SIZE, &next) != UF_OK || next > hdr.totalsize) {
            return UF_ERR_TRUNCATED;
        }
        if (ranges_overlap(off, FDT_RSVENT_SIZE, hdr.off_dt_struct, hdr.size_dt_struct) != 0 ||
            ranges_overlap(off, FDT_RSVENT_SIZE, hdr.off_dt_strings, hdr.size_dt_strings) != 0) {
            return UF_ERR_OVERLAP;
        }
        addr_hi = rd_be32(dtb + off);
        addr_lo = rd_be32(dtb + off + 4u);
        size_hi = rd_be32(dtb + off + 8u);
        size_lo = rd_be32(dtb + off + 12u);
        if (addr_hi == 0u && addr_lo == 0u && size_hi == 0u && size_lo == 0u) {
            break;
        }
        count++;
        off = next;
    }
    return (int32_t)count;
}

WASM_EXPORT int32_t fdt_rsvmap_get(const uint8_t *dtb, uint32_t dtb_len, uint32_t index) {
    FdtHeaderState hdr;
    uint32_t off;
    uint32_t cur = 0u;
    int32_t rc = fdt_parse_and_check_header(dtb, dtb_len, &hdr);
    if (rc != UF_OK) {
        return rc;
    }
    off = hdr.off_mem_rsvmap;
    for (;;) {
        uint32_t next;
        uint32_t addr_hi, addr_lo, size_hi, size_lo;
        if (add_u32_checked(off, FDT_RSVENT_SIZE, &next) != UF_OK || next > hdr.totalsize) {
            return UF_ERR_TRUNCATED;
        }
        addr_hi = rd_be32(dtb + off);
        addr_lo = rd_be32(dtb + off + 4u);
        size_hi = rd_be32(dtb + off + 8u);
        size_lo = rd_be32(dtb + off + 12u);
        if (addr_hi == 0u && addr_lo == 0u && size_hi == 0u && size_lo == 0u) {
            return UF_ERR_INDEX;
        }
        if (cur == index) {
            g_rsv.addr_hi = addr_hi;
            g_rsv.addr_lo = addr_lo;
            g_rsv.size_hi = size_hi;
            g_rsv.size_lo = size_lo;
            return UF_OK;
        }
        cur++;
        off = next;
    }
}

WASM_EXPORT uint32_t fdt_rsv_addr_hi(void) { return g_rsv.addr_hi; }
WASM_EXPORT uint32_t fdt_rsv_addr_lo(void) { return g_rsv.addr_lo; }
WASM_EXPORT uint32_t fdt_rsv_size_hi(void) { return g_rsv.size_hi; }
WASM_EXPORT uint32_t fdt_rsv_size_lo(void) { return g_rsv.size_lo; }

/* ---- FDT Structure block validator and walker ---- */

INTERNAL int32_t fdt_check_str_offset(const uint8_t *dtb, const FdtHeaderState *hdr,
                                      uint32_t nameoff, uint32_t *out_len) {
    int32_t found = 0;
    uint32_t max_len;
    uint32_t slen;
    if (nameoff >= hdr->size_dt_strings) {
        return UF_ERR_STRING;
    }
    max_len = hdr->size_dt_strings - nameoff;
    slen = cstr_len_bounded(dtb + hdr->off_dt_strings + nameoff, max_len, &found);
    if (found == 0) {
        return UF_ERR_STRING;
    }
    if (out_len != NULL) {
        *out_len = slen;
    }
    return UF_OK;
}

WASM_EXPORT int32_t fdt_validate_struct(const uint8_t *dtb, uint32_t dtb_len) {
    FdtHeaderState hdr;
    uint32_t off;
    uint32_t end;
    uint32_t depth = 0u;
    uint32_t max_depth = 0u;
    uint32_t node_count = 0u;
    uint32_t prop_count = 0u;
    uint32_t nop_count = 0u;
    uint8_t saw_end = 0u;
    int32_t rc = fdt_parse_and_check_header(dtb, dtb_len, &hdr);
    if (rc != UF_OK) {
        return rc;
    }

    off = hdr.off_dt_struct;
    end = hdr.off_dt_struct + hdr.size_dt_struct;

    while (off < end) {
        uint32_t token;
        uint32_t after_tok;
        if ((off & 3u) != 0u) {
            return UF_ERR_ALIGN;
        }
        if (add_u32_checked(off, 4u, &after_tok) != UF_OK || after_tok > end) {
            return UF_ERR_TRUNCATED;
        }
        token = rd_be32(dtb + off);
        off = after_tok;

        if (token == FDT_BEGIN_NODE) {
            int32_t found = 0;
            uint32_t name_len;
            uint32_t padded;
            uint32_t next_off;
            depth++;
            if (depth > max_depth) {
                max_depth = depth;
            }
            node_count++;
            name_len = cstr_len_bounded(dtb + off, end - off, &found);
            if (found == 0) {
                return UF_ERR_TRUNCATED;
            }
            if (align4_up_checked(name_len + 1u, &padded) != UF_OK ||
                add_u32_checked(off, padded, &next_off) != UF_OK ||
                next_off > end) {
                return UF_ERR_TRUNCATED;
            }
            off = next_off;
        } else if (token == FDT_END_NODE) {
            if (depth == 0u) {
                return UF_ERR_NESTING;
            }
            depth--;
        } else if (token == FDT_PROP) {
            uint32_t prop_len;
            uint32_t nameoff;
            uint32_t hdr_end;
            uint32_t padded;
            uint32_t next_off;
            if (depth == 0u) {
                return UF_ERR_NESTING;
            }
            if (add_u32_checked(off, 8u, &hdr_end) != UF_OK || hdr_end > end) {
                return UF_ERR_TRUNCATED;
            }
            prop_len = rd_be32(dtb + off);
            nameoff  = rd_be32(dtb + off + 4u);
            rc = fdt_check_str_offset(dtb, &hdr, nameoff, NULL);
            if (rc != UF_OK) {
                return rc;
            }
            if (align4_up_checked(prop_len, &padded) != UF_OK ||
                add_u32_checked(hdr_end, padded, &next_off) != UF_OK ||
                next_off > end) {
                return UF_ERR_TRUNCATED;
            }
            off = next_off;
            prop_count++;
        } else if (token == FDT_NOP) {
            nop_count++;
        } else if (token == FDT_END) {
            if (depth != 0u) {
                return UF_ERR_NESTING;
            }
            saw_end = 1u;
            break;
        } else {
            return UF_ERR_BAD_TOKEN;
        }
    }

    if (saw_end == 0u || depth != 0u) {
        return UF_ERR_TRUNCATED;
    }

    g_fdt_stats.node_count = node_count;
    g_fdt_stats.prop_count = prop_count;
    g_fdt_stats.nop_count  = nop_count;
    g_fdt_stats.max_depth  = max_depth;
    g_fdt = hdr;
    return UF_OK;
}

WASM_EXPORT uint32_t fdt_stat_node_count(void) { return g_fdt_stats.node_count; }
WASM_EXPORT uint32_t fdt_stat_prop_count(void) { return g_fdt_stats.prop_count; }
WASM_EXPORT uint32_t fdt_stat_nop_count(void)  { return g_fdt_stats.nop_count; }
WASM_EXPORT uint32_t fdt_stat_max_depth(void)  { return g_fdt_stats.max_depth; }

/* ---- Step-by-step FDT token walker ---- */

WASM_EXPORT int32_t fdt_walk_begin(const uint8_t *dtb, uint32_t dtb_len) {
    FdtHeaderState hdr;
    int32_t rc = fdt_parse_and_check_header(dtb, dtb_len, &hdr);
    if (rc != UF_OK) {
        return rc;
    }
    zero_bytes((uint8_t *)&g_walk, (uint32_t)sizeof(g_walk));
    g_walk.offset          = hdr.off_dt_struct;
    g_walk.end             = hdr.off_dt_struct + hdr.size_dt_struct;
    g_walk.off_dt_strings  = hdr.off_dt_strings;
    g_walk.size_dt_strings = hdr.size_dt_strings;
    g_walk.active          = 1u;
    g_fdt = hdr;
    return UF_OK;
}

WASM_EXPORT int32_t fdt_walk_next(const uint8_t *dtb, uint32_t dtb_len) {
    uint32_t tok_off;
    uint32_t after_tok;
    uint32_t token;
    if (dtb == NULL) {
        return UF_ERR_NULL;
    }
    if (g_walk.active == 0u) {
        return UF_ERR_BOUNDS;
    }
    if (g_walk.done != 0u) {
        return UF_ERR_END;
    }
    if (g_walk.end > dtb_len) {
        return UF_ERR_BOUNDS;
    }
    tok_off = g_walk.offset;
    if ((tok_off & 3u) != 0u) {
        return UF_ERR_ALIGN;
    }
    if (add_u32_checked(tok_off, 4u, &after_tok) != UF_OK || after_tok > g_walk.end) {
        return UF_ERR_TRUNCATED;
    }
    token = rd_be32(dtb + tok_off);
    g_walk.cur_token    = token;
    g_walk.cur_offset   = tok_off;
    g_walk.cur_name_off = 0u;
    g_walk.cur_name_len = 0u;
    g_walk.cur_val_off  = 0u;
    g_walk.cur_val_len  = 0u;

    if (token == FDT_BEGIN_NODE) {
        int32_t found = 0;
        uint32_t name_len;
        uint32_t padded;
        uint32_t next_off;
        g_walk.cur_depth = g_walk.depth;
        g_walk.depth++;
        name_len = cstr_len_bounded(dtb + after_tok, g_walk.end - after_tok, &found);
        if (found == 0) {
            return UF_ERR_TRUNCATED;
        }
        if (align4_up_checked(name_len + 1u, &padded) != UF_OK ||
            add_u32_checked(after_tok, padded, &next_off) != UF_OK ||
            next_off > g_walk.end) {
            return UF_ERR_TRUNCATED;
        }
        g_walk.cur_name_off = after_tok;
        g_walk.cur_name_len = name_len;
        g_walk.offset       = next_off;
        return (int32_t)FDT_BEGIN_NODE;
    } else if (token == FDT_END_NODE) {
        if (g_walk.depth == 0u) {
            return UF_ERR_NESTING;
        }
        g_walk.depth--;
        g_walk.cur_depth = g_walk.depth;
        g_walk.offset    = after_tok;
        return (int32_t)FDT_END_NODE;
    } else if (token == FDT_PROP) {
        uint32_t hdr_end;
        uint32_t prop_len;
        uint32_t nameoff;
        uint32_t slen = 0u;
        uint32_t padded;
        uint32_t next_off;
        int32_t rc;
        FdtHeaderState tmp_hdr;
        if (g_walk.depth == 0u) {
            return UF_ERR_NESTING;
        }
        if (add_u32_checked(after_tok, 8u, &hdr_end) != UF_OK || hdr_end > g_walk.end) {
            return UF_ERR_TRUNCATED;
        }
        prop_len = rd_be32(dtb + after_tok);
        nameoff  = rd_be32(dtb + after_tok + 4u);
        tmp_hdr.off_dt_strings  = g_walk.off_dt_strings;
        tmp_hdr.size_dt_strings = g_walk.size_dt_strings;
        if (g_walk.off_dt_strings > dtb_len ||
            g_walk.size_dt_strings > dtb_len - g_walk.off_dt_strings) {
            return UF_ERR_STRING;
        }
        rc = fdt_check_str_offset(dtb, &tmp_hdr, nameoff, &slen);
        if (rc != UF_OK) {
            return rc;
        }
        if (align4_up_checked(prop_len, &padded) != UF_OK ||
            add_u32_checked(hdr_end, padded, &next_off) != UF_OK ||
            next_off > g_walk.end) {
            return UF_ERR_TRUNCATED;
        }
        g_walk.cur_depth    = g_walk.depth;
        g_walk.cur_name_off = g_walk.off_dt_strings + nameoff;
        g_walk.cur_name_len = slen;
        g_walk.cur_val_off  = hdr_end;
        g_walk.cur_val_len  = prop_len;
        g_walk.offset       = next_off;
        return (int32_t)FDT_PROP;
    } else if (token == FDT_NOP) {
        g_walk.cur_depth = g_walk.depth;
        g_walk.offset    = after_tok;
        return (int32_t)FDT_NOP;
    } else if (token == FDT_END) {
        if (g_walk.depth != 0u) {
            return UF_ERR_NESTING;
        }
        g_walk.cur_depth = 0u;
        g_walk.offset    = after_tok;
        g_walk.done      = 1u;
        return (int32_t)FDT_END;
    }
    return UF_ERR_BAD_TOKEN;
}

WASM_EXPORT uint32_t fdt_cur_token(void)    { return g_walk.cur_token; }
WASM_EXPORT uint32_t fdt_cur_depth(void)    { return g_walk.cur_depth; }
WASM_EXPORT uint32_t fdt_cur_offset(void)   { return g_walk.cur_offset; }
WASM_EXPORT uint32_t fdt_cur_name_off(void) { return g_walk.cur_name_off; }
WASM_EXPORT uint32_t fdt_cur_name_len(void) { return g_walk.cur_name_len; }
WASM_EXPORT uint32_t fdt_cur_val_off(void)  { return g_walk.cur_val_off; }
WASM_EXPORT uint32_t fdt_cur_val_len(void)  { return g_walk.cur_val_len; }

/* ---- FDT Node path & property lookup helpers ---- */

INTERNAL int32_t fdt_skip_begin_node(const uint8_t *dtb, uint32_t off, uint32_t end,
                                     uint32_t *out_name_off, uint32_t *out_name_len,
                                     uint32_t *out_next_off) {
    uint32_t after_tok;
    int32_t found = 0;
    uint32_t name_len;
    uint32_t padded;
    uint32_t next_off;
    if ((off & 3u) != 0u) {
        return UF_ERR_ALIGN;
    }
    if (add_u32_checked(off, 4u, &after_tok) != UF_OK || after_tok > end) {
        return UF_ERR_TRUNCATED;
    }
    if (rd_be32(dtb + off) != FDT_BEGIN_NODE) {
        return UF_ERR_BAD_TOKEN;
    }
    name_len = cstr_len_bounded(dtb + after_tok, end - after_tok, &found);
    if (found == 0) {
        return UF_ERR_TRUNCATED;
    }
    if (align4_up_checked(name_len + 1u, &padded) != UF_OK ||
        add_u32_checked(after_tok, padded, &next_off) != UF_OK ||
        next_off > end) {
        return UF_ERR_TRUNCATED;
    }
    if (out_name_off != NULL) {
        *out_name_off = after_tok;
    }
    if (out_name_len != NULL) {
        *out_name_len = name_len;
    }
    *out_next_off = next_off;
    return UF_OK;
}

WASM_EXPORT int32_t fdt_find_prop_in_node(const uint8_t *dtb, uint32_t dtb_len,
                                          uint32_t node_off,
                                          const uint8_t *prop_name, uint32_t prop_name_len) {
    FdtHeaderState hdr;
    uint32_t end;
    uint32_t off;
    uint32_t sub_depth = 0u;
    int32_t rc;

    if (prop_name == NULL || prop_name_len == 0u) {
        return UF_ERR_NULL;
    }
    rc = fdt_parse_and_check_header(dtb, dtb_len, &hdr);
    if (rc != UF_OK) {
        return rc;
    }
    end = hdr.off_dt_struct + hdr.size_dt_struct;
    if (node_off < hdr.off_dt_struct || node_off >= end) {
        return UF_ERR_BOUNDS;
    }
    rc = fdt_skip_begin_node(dtb, node_off, end, NULL, NULL, &off);
    if (rc != UF_OK) {
        return rc;
    }

    while (off < end) {
        uint32_t after_tok;
        uint32_t token;
        if ((off & 3u) != 0u) {
            return UF_ERR_ALIGN;
        }
        if (add_u32_checked(off, 4u, &after_tok) != UF_OK || after_tok > end) {
            return UF_ERR_TRUNCATED;
        }
        token = rd_be32(dtb + off);
        off = after_tok;

        if (token == FDT_PROP) {
            uint32_t hdr_end;
            uint32_t prop_len;
            uint32_t nameoff;
            uint32_t slen = 0u;
            uint32_t padded;
            uint32_t next_off;
            if (add_u32_checked(off, 8u, &hdr_end) != UF_OK || hdr_end > end) {
                return UF_ERR_TRUNCATED;
            }
            prop_len = rd_be32(dtb + off);
            nameoff  = rd_be32(dtb + off + 4u);
            rc = fdt_check_str_offset(dtb, &hdr, nameoff, &slen);
            if (rc != UF_OK) {
                return rc;
            }
            if (align4_up_checked(prop_len, &padded) != UF_OK ||
                add_u32_checked(hdr_end, padded, &next_off) != UF_OK ||
                next_off > end) {
                return UF_ERR_TRUNCATED;
            }
            if (sub_depth == 0u && slen == prop_name_len &&
                bytes_eq(dtb + hdr.off_dt_strings + nameoff, prop_name, prop_name_len) != 0) {
                g_found.val_off  = hdr_end;
                g_found.val_len  = prop_len;
                g_found.name_off = nameoff;
                return UF_OK;
            }
            off = next_off;
        } else if (token == FDT_BEGIN_NODE) {
            int32_t found = 0;
            uint32_t name_len;
            uint32_t padded;
            uint32_t next_off;
            sub_depth++;
            name_len = cstr_len_bounded(dtb + off, end - off, &found);
            if (found == 0) {
                return UF_ERR_TRUNCATED;
            }
            if (align4_up_checked(name_len + 1u, &padded) != UF_OK ||
                add_u32_checked(off, padded, &next_off) != UF_OK ||
                next_off > end) {
                return UF_ERR_TRUNCATED;
            }
            off = next_off;
        } else if (token == FDT_END_NODE) {
            if (sub_depth == 0u) {
                return UF_ERR_NOT_FOUND;
            }
            sub_depth--;
        } else if (token == FDT_NOP) {
            continue;
        } else if (token == FDT_END) {
            return UF_ERR_NOT_FOUND;
        } else {
            return UF_ERR_BAD_TOKEN;
        }
    }
    return UF_ERR_TRUNCATED;
}

WASM_EXPORT int32_t fdt_find_node(const uint8_t *dtb, uint32_t dtb_len,
                                  const uint8_t *path, uint32_t path_len) {
    FdtHeaderState hdr;
    uint32_t end;
    uint32_t off;
    uint32_t ppos = 0u;
    int32_t rc;

    if (path == NULL || path_len == 0u || path[0] != (uint8_t)'/') {
        return UF_ERR_PATH;
    }
    rc = fdt_parse_and_check_header(dtb, dtb_len, &hdr);
    if (rc != UF_OK) {
        return rc;
    }
    end = hdr.off_dt_struct + hdr.size_dt_struct;
    off = hdr.off_dt_struct;

    /* Skip leading NOPs before root node */
    while (off < end) {
        uint32_t tok;
        uint32_t after;
        if ((off & 3u) != 0u) {
            return UF_ERR_ALIGN;
        }
        if (add_u32_checked(off, 4u, &after) != UF_OK || after > end) {
            return UF_ERR_TRUNCATED;
        }
        tok = rd_be32(dtb + off);
        if (tok == FDT_NOP) {
            off = after;
            continue;
        }
        break;
    }

    /* Verify root node exists */
    {
        uint32_t root_off = off;
        uint32_t root_next;
        rc = fdt_skip_begin_node(dtb, root_off, end, NULL, NULL, &root_next);
        if (rc != UF_OK) {
            return rc;
        }
        if (path_len == 1u) {
            return (int32_t)root_off;
        }
        off = root_next;
        ppos = 1u;
    }

    /* Walk path segments one level at a time */
    while (ppos < path_len) {
        uint32_t seg_start;
        uint32_t seg_len;
        uint32_t sub_depth = 0u;
        uint8_t matched = 0u;

        while (ppos < path_len && path[ppos] == (uint8_t)'/') {
            ppos++;
        }
        if (ppos >= path_len) {
            break;
        }
        seg_start = ppos;
        while (ppos < path_len && path[ppos] != (uint8_t)'/') {
            ppos++;
        }
        seg_len = ppos - seg_start;

        while (off < end) {
            uint32_t tok_off = off;
            uint32_t after_tok;
            uint32_t token;
            if ((off & 3u) != 0u) {
                return UF_ERR_ALIGN;
            }
            if (add_u32_checked(off, 4u, &after_tok) != UF_OK || after_tok > end) {
                return UF_ERR_TRUNCATED;
            }
            token = rd_be32(dtb + off);

            if (token == FDT_BEGIN_NODE) {
                uint32_t name_off = 0u;
                uint32_t name_len = 0u;
                uint32_t next_off = 0u;
                rc = fdt_skip_begin_node(dtb, tok_off, end, &name_off, &name_len, &next_off);
                if (rc != UF_OK) {
                    return rc;
                }
                if (sub_depth == 0u && name_len == seg_len &&
                    bytes_eq(dtb + name_off, path + seg_start, seg_len) != 0) {
                    if (ppos >= path_len ||
                        (ppos + 1u == path_len && path[ppos] == (uint8_t)'/')) {
                        return (int32_t)tok_off;
                    }
                    off = next_off;
                    matched = 1u;
                    break;
                }
                sub_depth++;
                off = next_off;
            } else if (token == FDT_END_NODE) {
                if (sub_depth == 0u) {
                    return UF_ERR_NOT_FOUND;
                }
                sub_depth--;
                off = after_tok;
            } else if (token == FDT_PROP) {
                uint32_t hdr_end;
                uint32_t prop_len;
                uint32_t padded;
                uint32_t next_off;
                if (add_u32_checked(after_tok, 8u, &hdr_end) != UF_OK || hdr_end > end) {
                    return UF_ERR_TRUNCATED;
                }
                prop_len = rd_be32(dtb + after_tok);
                if (align4_up_checked(prop_len, &padded) != UF_OK ||
                    add_u32_checked(hdr_end, padded, &next_off) != UF_OK ||
                    next_off > end) {
                    return UF_ERR_TRUNCATED;
                }
                off = next_off;
            } else if (token == FDT_NOP) {
                off = after_tok;
            } else if (token == FDT_END) {
                return UF_ERR_NOT_FOUND;
            } else {
                return UF_ERR_BAD_TOKEN;
            }
        }

        if (matched == 0u) {
            return UF_ERR_NOT_FOUND;
        }
    }

    return UF_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t fdt_find_prop(const uint8_t *dtb, uint32_t dtb_len,
                                  const uint8_t *node_path, uint32_t path_len,
                                  const uint8_t *prop_name, uint32_t prop_name_len) {
    int32_t node_off = fdt_find_node(dtb, dtb_len, node_path, path_len);
    if (node_off < 0) {
        return node_off;
    }
    return fdt_find_prop_in_node(dtb, dtb_len, (uint32_t)node_off, prop_name, prop_name_len);
}

WASM_EXPORT uint32_t fdt_found_val_off(void)  { return g_found.val_off; }
WASM_EXPORT uint32_t fdt_found_val_len(void)  { return g_found.val_len; }
WASM_EXPORT uint32_t fdt_found_name_off(void) { return g_found.name_off; }
