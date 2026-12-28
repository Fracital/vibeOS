/*
 * NT 5.1 (Windows XP SP1) CD-ROM/DVD Class Driver (cdrom.sys /
 * drivers/storage/cdrom) MSF<->LBA conversion, CDROM_TOC parser,
 * MMC GET_CONFIGURATION (0x46) profile/feature decoder, CDB builders
 * and decoders, and IOCTL_CDROM_* classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/cdrom/cdrom.h:
 *       RAW_SECTOR_SIZE (2352), COOKED_SECTOR_SIZE (2048),
 *       MSF_TO_LBA(Minutes, Seconds, Frames),
 *       LBA_TO_MSF(Lba, Minutes, Seconds, Frames),
 *       DEC_TO_BCD(x), ANY_SECTOR..FORM2_MODE2_SECTOR,
 *       CDROM_HACK_* flags, CDROM_GET_CONFIGURATION_TIMEOUT (4).
 *   - drivers/storage/cdrom/data.c:
 *       CdromHackItems[] drive quirk flag table (16 entries).
 *   - drivers/storage/cdrom/mmc.c:
 *       CdRomFindProfileInProfiles(), CdRomFindFeaturePage(),
 *       CdRompGetConfiguration() (SCSIOP_GET_CONFIGURATION 0x46 CDB).
 *   - drivers/storage/cdrom/ioctl.c:
 *       IOCTL_CDROM_* dispatch and CdRomIsPlayActive() gating on
 *       READ_TOC, READ_TOC_EX, and GET_LAST_SESSION.
 *   - drivers/storage/cdrom/cdrom.c:
 *       READ_CD (0xBE), READ_TOC (0x43), and PLAY_AUDIO_MSF (0x47)
 *       CDB construction in CdRomStartIo().
 *   - public/ddk/inc/ntddcdrm.h:
 *       IOCTL_CDROM_* control codes, MAXIMUM_NUMBER_TRACKS (100),
 *       MAXIMUM_CDROM_SIZE (804), TRACK_DATA, CDROM_TOC.
 *   - public/ddk/inc/ntddmmc.h:
 *       GET_CONFIGURATION_HEADER, FEATURE_HEADER, FEATURE_PROFILE_TYPE,
 *       FEATURE_NUMBER, FEATURE_DATA_PROFILE_LIST_EX.
 *   - public/ddk/inc/scsi.h:
 *       SCSIOP_READ_TOC (0x43), SCSIOP_GET_CONFIGURATION (0x46),
 *       SCSIOP_PLAY_AUDIO_MSF (0x47), SCSIOP_PAUSE_RESUME (0x4B),
 *       SCSIOP_STOP_PLAY_SCAN (0x4E), SCSIOP_MECHANISM_STATUS (0xBD),
 *       SCSIOP_READ_CD (0xBE), and CDB bitfield layouts.
 *   - public/ddk/inc/ntddk.h:
 *       FILE_DEVICE_CD_ROM (0x00000002).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (cdrom.h) ---- */

#define RAW_SECTOR_SIZE              2352U
#define COOKED_SECTOR_SIZE           2048U
#define CDROM_FRAMES_PER_SECOND      75U
#define CDROM_SECONDS_PER_MINUTE     60U
#define CDROM_FRAMES_PER_MINUTE      (CDROM_SECONDS_PER_MINUTE * CDROM_FRAMES_PER_SECOND)
#define CDROM_LEADIN_SECTORS         150U
#define CDROM_LEADOUT_TRACK          0xAAU

/* Sector types for READ_CD (cdrom.h) */
#define ANY_SECTOR                   0U
#define CD_DA_SECTOR                 1U
#define YELLOW_MODE1_SECTOR          2U
#define YELLOW_MODE2_SECTOR          3U
#define FORM2_MODE1_SECTOR           4U
#define FORM2_MODE2_SECTOR           5U

/* TRACK_MODE_TYPE values passed into our READ_CD builder */
#define TRACK_MODE_CDDA              0U
#define TRACK_MODE_YELLOW_MODE2      1U
#define TRACK_MODE_XA_FORM2          2U
#define TRACK_MODE_ANY               3U

/* Drive quirk flags (cdrom.h / data.c) */
#define CDROM_HACK_ITEMS_COUNT       16U

/* ---- NT 5.1 TOC constants (ntddcdrm.h) ---- */

#define MAXIMUM_NUMBER_TRACKS        100U
#define MAXIMUM_CDROM_SIZE           804U   /* 4-byte header + 100 * 8-byte TRACK_DATA */
#define CDROM_TOC_HEADER_SIZE        4U
#define CDROM_TRACK_DATA_SIZE        8U
#define CDROM_TRACK_CTL_DATA_BIT     0x04U  /* Subchannel Q Control bit 2: 1=data, 0=audio */

/* ---- NT 5.1 MMC constants (ntddmmc.h) ---- */

#define MMC_CONFIG_HEADER_SIZE       8U
#define MMC_FEATURE_HEADER_SIZE      4U
#define MMC_PROFILE_ENTRY_SIZE       4U

#define PROFILE_INVALID              0x0000U
#define PROFILE_CDROM                0x0008U
#define PROFILE_CD_RECORDABLE        0x0009U
#define PROFILE_CD_REWRITABLE        0x000AU
#define PROFILE_DVD_ROM              0x0010U
#define PROFILE_DVD_RECORDABLE       0x0011U
#define PROFILE_DVD_RAM              0x0012U
#define PROFILE_DVD_REWRITABLE       0x0013U
#define PROFILE_DVD_RW_SEQUENTIAL    0x0014U
#define PROFILE_DVD_PLUS_RW          0x001AU
/*
 * 0x001B is inside the reserved 0x001B-0x001F range in XPSP1 ntddmmc.h and
 * represents MMC-3 DVD+R in later Windows headers.
 */
#define PROFILE_DVD_PLUS_R           0x001BU

#define FEATURE_PROFILE_LIST         0x0000U

/* MMC profile classifier return values */
#define MMC_CLASS_UNKNOWN            0U
#define MMC_CLASS_CDROM              1U
#define MMC_CLASS_CDR                2U
#define MMC_CLASS_CDRW               3U
#define MMC_CLASS_DVDROM             4U
#define MMC_CLASS_DVDR               5U
#define MMC_CLASS_DVDRAM             6U
#define MMC_CLASS_DVDRW              7U
#define MMC_CLASS_DVD_PLUS_RW        8U
#define MMC_CLASS_DVD_PLUS_R         9U

/* ---- NT 5.1 SCSI opcodes (scsi.h) ---- */

#define SCSIOP_READ_TOC              0x43U
#define SCSIOP_GET_CONFIGURATION     0x46U
#define SCSIOP_PLAY_AUDIO_MSF        0x47U
#define SCSIOP_PAUSE_RESUME          0x4BU
#define SCSIOP_STOP_PLAY_SCAN        0x4EU
#define SCSIOP_MECHANISM_STATUS      0xBDU
#define SCSIOP_READ_CD               0xBEU

/* ---- NT 5.1 IOCTL_CDROM_* codes (ntddcdrm.h, ntddk.h) ---- */

#define FILE_DEVICE_CD_ROM           0x00000002U
#define METHOD_BUFFERED              0U
#define METHOD_OUT_DIRECT            2U
#define FILE_ANY_ACCESS              0U
#define FILE_READ_ACCESS             1U

#define CDROM_CTL_CODE(fn, method, access) \
    ((FILE_DEVICE_CD_ROM << 16) | ((access) << 14) | ((fn) << 2) | (method))

#define IOCTL_CDROM_READ_TOC              CDROM_CTL_CODE(0x0000U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_SEEK_AUDIO_MSF        CDROM_CTL_CODE(0x0001U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_STOP_AUDIO            CDROM_CTL_CODE(0x0002U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_PAUSE_AUDIO           CDROM_CTL_CODE(0x0003U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_RESUME_AUDIO          CDROM_CTL_CODE(0x0004U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_GET_VOLUME            CDROM_CTL_CODE(0x0005U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_PLAY_AUDIO_MSF        CDROM_CTL_CODE(0x0006U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_SET_VOLUME            CDROM_CTL_CODE(0x000AU, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_READ_Q_CHANNEL        CDROM_CTL_CODE(0x000BU, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_GET_CONTROL           CDROM_CTL_CODE(0x000DU, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_GET_LAST_SESSION      CDROM_CTL_CODE(0x000EU, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_RAW_READ              CDROM_CTL_CODE(0x000FU, METHOD_OUT_DIRECT, FILE_READ_ACCESS)
#define IOCTL_CDROM_DISK_TYPE             CDROM_CTL_CODE(0x0010U, METHOD_BUFFERED,   FILE_ANY_ACCESS)
#define IOCTL_CDROM_GET_DRIVE_GEOMETRY    CDROM_CTL_CODE(0x0013U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_GET_DRIVE_GEOMETRY_EX CDROM_CTL_CODE(0x0014U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_READ_TOC_EX           CDROM_CTL_CODE(0x0015U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_GET_CONFIGURATION     CDROM_CTL_CODE(0x0016U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_CHECK_VERIFY          CDROM_CTL_CODE(0x0200U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_MEDIA_REMOVAL         CDROM_CTL_CODE(0x0201U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_EJECT_MEDIA           CDROM_CTL_CODE(0x0202U, METHOD_BUFFERED,   FILE_READ_ACCESS)
#define IOCTL_CDROM_LOAD_MEDIA            CDROM_CTL_CODE(0x0203U, METHOD_BUFFERED,   FILE_READ_ACCESS)

/* IOCTL classifier IDs returned by cdrom_ioctl_classify() */
#define CDROM_IOCTL_ID_UNKNOWN                0U
#define CDROM_IOCTL_ID_READ_TOC               1U
#define CDROM_IOCTL_ID_READ_TOC_EX            2U
#define CDROM_IOCTL_ID_RAW_READ               3U
#define CDROM_IOCTL_ID_PLAY_AUDIO_MSF         4U
#define CDROM_IOCTL_ID_PAUSE_AUDIO            5U
#define CDROM_IOCTL_ID_RESUME_AUDIO           6U
#define CDROM_IOCTL_ID_STOP_AUDIO             7U
#define CDROM_IOCTL_ID_GET_DRIVE_GEOMETRY     8U
#define CDROM_IOCTL_ID_GET_CONFIGURATION      9U
#define CDROM_IOCTL_ID_SEEK_AUDIO_MSF         10U
#define CDROM_IOCTL_ID_GET_VOLUME             11U
#define CDROM_IOCTL_ID_SET_VOLUME             12U
#define CDROM_IOCTL_ID_READ_Q_CHANNEL         13U
#define CDROM_IOCTL_ID_GET_CONTROL            14U
#define CDROM_IOCTL_ID_GET_LAST_SESSION       15U
#define CDROM_IOCTL_ID_GET_DRIVE_GEOMETRY_EX  16U
#define CDROM_IOCTL_ID_DISK_TYPE              17U
#define CDROM_IOCTL_ID_CHECK_VERIFY           18U
#define CDROM_IOCTL_ID_MEDIA_REMOVAL          19U
#define CDROM_IOCTL_ID_EJECT_MEDIA            20U
#define CDROM_IOCTL_ID_LOAD_MEDIA             21U

/* ---- Static buffers (keep wasm32 stack small, avoid libc) ---- */

#define MMC_BUF_SIZE                 512U
#define CDB_BUF_SIZE                 16U

static uint8_t  g_toc_buf[MAXIMUM_CDROM_SIZE];
static uint32_t g_toc_len = 0;
static uint32_t g_toc_entry_count = 0;

static uint8_t  g_mmc_buf[MMC_BUF_SIZE];
static uint32_t g_mmc_len = 0;
static uint32_t g_mmc_feature_count = 0;

static uint8_t  g_cdb_buf[CDB_BUF_SIZE];
static uint32_t g_cdb_len = 0;

/* Byte-loop zeroing avoids clang emitting a memset import. */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

/* ---- Buffer accessors for JS/WASM host ---- */

WASM_EXPORT uint32_t cdrom_toc_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_toc_buf;
}

WASM_EXPORT uint32_t cdrom_toc_buf_size(void) {
    return MAXIMUM_CDROM_SIZE;
}

WASM_EXPORT uint32_t cdrom_mmc_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_mmc_buf;
}

WASM_EXPORT uint32_t cdrom_mmc_buf_size(void) {
    return MMC_BUF_SIZE;
}

WASM_EXPORT uint32_t cdrom_cdb_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_cdb_buf;
}

WASM_EXPORT uint32_t cdrom_cdb_buf_size(void) {
    return CDB_BUF_SIZE;
}

/* ---- MSF <-> LBA conversion and validation (cdrom.h) ---- */

WASM_EXPORT uint32_t cdrom_msf_is_valid(uint8_t m, uint8_t s, uint8_t f) {
    return (m <= 99U && s < CDROM_SECONDS_PER_MINUTE && f < CDROM_FRAMES_PER_SECOND) ? 1U : 0U;
}

/*
 * Matches MSF_TO_LBA macro in cdrom.h:
 *   (60 * 75 * Minutes) + (75 * Seconds) + (Frames - 150)
 */
WASM_EXPORT uint32_t cdrom_msf_to_lba(uint8_t m, uint8_t s, uint8_t f) {
    uint32_t total = (CDROM_FRAMES_PER_MINUTE * (uint32_t)m) +
                     (CDROM_FRAMES_PER_SECOND * (uint32_t)s) +
                     (uint32_t)f;
    return total - CDROM_LEADIN_SECTORS;
}

WASM_EXPORT uint32_t cdrom_msf_to_lba_checked(uint8_t m, uint8_t s, uint8_t f) {
    uint32_t total;
    if (!cdrom_msf_is_valid(m, s, f)) {
        return 0xFFFFFFFFU;
    }
    total = (CDROM_FRAMES_PER_MINUTE * (uint32_t)m) +
            (CDROM_FRAMES_PER_SECOND * (uint32_t)s) +
            (uint32_t)f;
    if (total < CDROM_LEADIN_SECTORS) {
        return 0xFFFFFFFFU;
    }
    return total - CDROM_LEADIN_SECTORS;
}

/*
 * Converts LBA to packed MSF (M << 16 | S << 8 | F) applying the 150-sector
 * lead-in offset so LBA 0 maps to 00:02:00.
 */
WASM_EXPORT uint32_t cdrom_lba_to_msf(uint32_t lba) {
    uint32_t total = lba + CDROM_LEADIN_SECTORS;
    uint32_t m = total / CDROM_FRAMES_PER_MINUTE;
    uint32_t rem = total % CDROM_FRAMES_PER_MINUTE;
    uint32_t s = rem / CDROM_FRAMES_PER_SECOND;
    uint32_t f = rem % CDROM_FRAMES_PER_SECOND;
    return ((m & 0xFFU) << 16) | ((s & 0xFFU) << 8) | (f & 0xFFU);
}

/* Matches raw LBA_TO_MSF macro in cdrom.h (no +150 offset added). */
WASM_EXPORT uint32_t cdrom_lba_to_msf_raw(uint32_t lba) {
    uint32_t m = lba / CDROM_FRAMES_PER_MINUTE;
    uint32_t rem = lba % CDROM_FRAMES_PER_MINUTE;
    uint32_t s = rem / CDROM_FRAMES_PER_SECOND;
    uint32_t f = rem % CDROM_FRAMES_PER_SECOND;
    return ((m & 0xFFU) << 16) | ((s & 0xFFU) << 8) | (f & 0xFFU);
}

/* Matches DEC_TO_BCD macro in cdrom.h. */
WASM_EXPORT uint32_t cdrom_dec_to_bcd(uint8_t x) {
    return (((uint32_t)(x / 10U)) << 4) + (uint32_t)(x % 10U);
}

WASM_EXPORT uint32_t cdrom_bcd_to_dec(uint8_t x) {
    return (((uint32_t)(x >> 4)) * 10U) + (uint32_t)(x & 0x0FU);
}

/* ---- CDROM_TOC parser (ntddcdrm.h) ---- */

WASM_EXPORT uint32_t cdrom_toc_parse(uint32_t len) {
    uint32_t data_len;
    uint32_t total_len;
    uint32_t avail_bytes;
    uint32_t entries;

    g_toc_len = 0;
    g_toc_entry_count = 0;

    if (len < CDROM_TOC_HEADER_SIZE) {
        return 0;
    }
    if (len > MAXIMUM_CDROM_SIZE) {
        len = MAXIMUM_CDROM_SIZE;
    }

    data_len = read_be16(&g_toc_buf[0]);
    if (data_len < 2U) {
        return 0;
    }

    /* Length field excludes the 2-byte Length field itself. */
    total_len = data_len + 2U;
    if (total_len > len) {
        total_len = len;
    }
    if (total_len < CDROM_TOC_HEADER_SIZE) {
        return 0;
    }

    avail_bytes = total_len - CDROM_TOC_HEADER_SIZE;
    entries = avail_bytes / CDROM_TRACK_DATA_SIZE;
    if (entries > MAXIMUM_NUMBER_TRACKS) {
        entries = MAXIMUM_NUMBER_TRACKS;
    }

    g_toc_len = total_len;
    g_toc_entry_count = entries;
    return 1;
}

WASM_EXPORT uint32_t cdrom_toc_data_length(void) {
    if (g_toc_len < CDROM_TOC_HEADER_SIZE) {
        return 0;
    }
    return read_be16(&g_toc_buf[0]);
}

WASM_EXPORT uint32_t cdrom_toc_first_track(void) {
    if (g_toc_len < CDROM_TOC_HEADER_SIZE) {
        return 0;
    }
    return g_toc_buf[2];
}

WASM_EXPORT uint32_t cdrom_toc_last_track(void) {
    if (g_toc_len < CDROM_TOC_HEADER_SIZE) {
        return 0;
    }
    return g_toc_buf[3];
}

WASM_EXPORT uint32_t cdrom_toc_track_count(void) {
    uint32_t first;
    uint32_t last;
    if (g_toc_len < CDROM_TOC_HEADER_SIZE) {
        return 0;
    }
    first = g_toc_buf[2];
    last = g_toc_buf[3];
    if (first == 0U || last < first) {
        return 0;
    }
    return (last - first) + 1U;
}

WASM_EXPORT uint32_t cdrom_toc_entry_count(void) {
    return g_toc_entry_count;
}

static const uint8_t *toc_entry_ptr(uint32_t index) {
    if (index >= g_toc_entry_count) {
        return 0;
    }
    return &g_toc_buf[CDROM_TOC_HEADER_SIZE + (index * CDROM_TRACK_DATA_SIZE)];
}

WASM_EXPORT uint32_t cdrom_toc_get_track_number(uint32_t index) {
    const uint8_t *e = toc_entry_ptr(index);
    return e ? (uint32_t)e[2] : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cdrom_toc_get_track_control(uint32_t index) {
    const uint8_t *e = toc_entry_ptr(index);
    return e ? (uint32_t)(e[1] & 0x0FU) : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cdrom_toc_get_track_adr(uint32_t index) {
    const uint8_t *e = toc_entry_ptr(index);
    return e ? (uint32_t)((e[1] >> 4) & 0x0FU) : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cdrom_toc_is_data_track(uint32_t index) {
    const uint8_t *e = toc_entry_ptr(index);
    if (!e) {
        return 0;
    }
    return (e[1] & CDROM_TRACK_CTL_DATA_BIT) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_toc_is_audio_track(uint32_t index) {
    const uint8_t *e = toc_entry_ptr(index);
    if (!e) {
        return 0;
    }
    return (e[1] & CDROM_TRACK_CTL_DATA_BIT) ? 0U : 1U;
}

WASM_EXPORT uint32_t cdrom_toc_get_track_addr_packed(uint32_t index) {
    const uint8_t *e = toc_entry_ptr(index);
    if (!e) {
        return 0xFFFFFFFFU;
    }
    return read_be32(&e[4]);
}

WASM_EXPORT uint32_t cdrom_toc_get_track_lba(uint32_t index, uint8_t is_msf) {
    const uint8_t *e = toc_entry_ptr(index);
    if (!e) {
        return 0xFFFFFFFFU;
    }
    if (is_msf) {
        return cdrom_msf_to_lba_checked(e[5], e[6], e[7]);
    }
    return read_be32(&e[4]);
}

WASM_EXPORT uint32_t cdrom_toc_find_leadout_index(void) {
    uint32_t i;
    for (i = 0; i < g_toc_entry_count; i++) {
        const uint8_t *e = &g_toc_buf[CDROM_TOC_HEADER_SIZE + (i * CDROM_TRACK_DATA_SIZE)];
        if (e[2] == CDROM_LEADOUT_TRACK) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cdrom_toc_get_leadout_lba(uint8_t is_msf) {
    uint32_t idx = cdrom_toc_find_leadout_index();
    if (idx == 0xFFFFFFFFU) {
        return 0xFFFFFFFFU;
    }
    return cdrom_toc_get_track_lba(idx, is_msf);
}

WASM_EXPORT uint32_t cdrom_toc_audio_track_count(void) {
    uint32_t i;
    uint32_t count = 0;
    for (i = 0; i < g_toc_entry_count; i++) {
        const uint8_t *e = &g_toc_buf[CDROM_TOC_HEADER_SIZE + (i * CDROM_TRACK_DATA_SIZE)];
        if (e[2] == CDROM_LEADOUT_TRACK) {
            continue;
        }
        if ((e[1] & CDROM_TRACK_CTL_DATA_BIT) == 0U) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t cdrom_toc_data_track_count(void) {
    uint32_t i;
    uint32_t count = 0;
    for (i = 0; i < g_toc_entry_count; i++) {
        const uint8_t *e = &g_toc_buf[CDROM_TOC_HEADER_SIZE + (i * CDROM_TRACK_DATA_SIZE)];
        if (e[2] == CDROM_LEADOUT_TRACK) {
            continue;
        }
        if ((e[1] & CDROM_TRACK_CTL_DATA_BIT) != 0U) {
            count++;
        }
    }
    return count;
}

/* ---- MMC GET_CONFIGURATION (0x46) decoder (mmc.c / ntddmmc.h) ---- */

WASM_EXPORT uint32_t cdrom_mmc_parse(uint32_t len) {
    uint32_t data_len;
    uint32_t limit;
    uint32_t pos;
    uint32_t count = 0;

    g_mmc_len = 0;
    g_mmc_feature_count = 0;

    if (len < MMC_CONFIG_HEADER_SIZE) {
        return 0;
    }
    if (len > MMC_BUF_SIZE) {
        len = MMC_BUF_SIZE;
    }

    data_len = read_be32(&g_mmc_buf[0]);
    if (data_len < 4U) {
        return 0;
    }

    limit = data_len + 4U;
    if (limit > len) {
        limit = len;
    }
    if (limit < MMC_CONFIG_HEADER_SIZE) {
        return 0;
    }

    /* Walk features matching CdRomFindFeaturePage() alignment and bounds checks. */
    pos = MMC_CONFIG_HEADER_SIZE;
    while (pos + MMC_FEATURE_HEADER_SIZE <= limit) {
        uint8_t add_len = g_mmc_buf[pos + 3U];
        if ((add_len & 3U) != 0U) {
            break;
        }
        if (pos + MMC_FEATURE_HEADER_SIZE + (uint32_t)add_len > limit) {
            break;
        }
        count++;
        pos += MMC_FEATURE_HEADER_SIZE + (uint32_t)add_len;
    }

    g_mmc_len = limit;
    g_mmc_feature_count = count;
    return 1;
}

WASM_EXPORT uint32_t cdrom_mmc_data_length(void) {
    if (g_mmc_len < MMC_CONFIG_HEADER_SIZE) {
        return 0;
    }
    return read_be32(&g_mmc_buf[0]);
}

WASM_EXPORT uint32_t cdrom_mmc_current_profile(void) {
    if (g_mmc_len < MMC_CONFIG_HEADER_SIZE) {
        return PROFILE_INVALID;
    }
    return read_be16(&g_mmc_buf[6]);
}

WASM_EXPORT uint32_t cdrom_mmc_profile_class(uint32_t profile) {
    switch (profile) {
        case PROFILE_CDROM:             return MMC_CLASS_CDROM;
        case PROFILE_CD_RECORDABLE:     return MMC_CLASS_CDR;
        case PROFILE_CD_REWRITABLE:     return MMC_CLASS_CDRW;
        case PROFILE_DVD_ROM:           return MMC_CLASS_DVDROM;
        case PROFILE_DVD_RECORDABLE:    return MMC_CLASS_DVDR;
        case PROFILE_DVD_RAM:           return MMC_CLASS_DVDRAM;
        case PROFILE_DVD_REWRITABLE:
        case PROFILE_DVD_RW_SEQUENTIAL: return MMC_CLASS_DVDRW;
        case PROFILE_DVD_PLUS_RW:       return MMC_CLASS_DVD_PLUS_RW;
        case PROFILE_DVD_PLUS_R:        return MMC_CLASS_DVD_PLUS_R;
        default:                        return MMC_CLASS_UNKNOWN;
    }
}

WASM_EXPORT uint32_t cdrom_mmc_is_cd_profile(uint32_t profile) {
    return (profile == PROFILE_CDROM ||
            profile == PROFILE_CD_RECORDABLE ||
            profile == PROFILE_CD_REWRITABLE) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_mmc_is_dvd_profile(uint32_t profile) {
    return (profile == PROFILE_DVD_ROM ||
            profile == PROFILE_DVD_RECORDABLE ||
            profile == PROFILE_DVD_RAM ||
            profile == PROFILE_DVD_REWRITABLE ||
            profile == PROFILE_DVD_RW_SEQUENTIAL ||
            profile == PROFILE_DVD_PLUS_RW ||
            profile == PROFILE_DVD_PLUS_R) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_mmc_is_writable_profile(uint32_t profile) {
    return (profile == PROFILE_CD_RECORDABLE ||
            profile == PROFILE_CD_REWRITABLE ||
            profile == PROFILE_DVD_RECORDABLE ||
            profile == PROFILE_DVD_RAM ||
            profile == PROFILE_DVD_REWRITABLE ||
            profile == PROFILE_DVD_RW_SEQUENTIAL ||
            profile == PROFILE_DVD_PLUS_RW ||
            profile == PROFILE_DVD_PLUS_R) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_mmc_feature_count(void) {
    return g_mmc_feature_count;
}

/* Mirrors CdRomFindFeaturePage() in mmc.c; returns byte offset or 0xFFFFFFFF. */
WASM_EXPORT uint32_t cdrom_mmc_find_feature(uint32_t feature_code) {
    uint32_t pos = MMC_CONFIG_HEADER_SIZE;
    if (g_mmc_len < MMC_CONFIG_HEADER_SIZE + MMC_FEATURE_HEADER_SIZE) {
        return 0xFFFFFFFFU;
    }
    while (pos + MMC_FEATURE_HEADER_SIZE <= g_mmc_len) {
        uint32_t this_feature = read_be16(&g_mmc_buf[pos]);
        uint8_t add_len = g_mmc_buf[pos + 3U];
        if (this_feature == feature_code) {
            if (pos + MMC_FEATURE_HEADER_SIZE + (uint32_t)add_len > g_mmc_len) {
                return 0xFFFFFFFFU;
            }
            return pos;
        }
        if ((add_len & 3U) != 0U) {
            return 0xFFFFFFFFU;
        }
        pos += MMC_FEATURE_HEADER_SIZE + (uint32_t)add_len;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cdrom_mmc_feature_is_current(uint32_t offset) {
    if (offset + MMC_FEATURE_HEADER_SIZE > g_mmc_len) {
        return 0;
    }
    return (g_mmc_buf[offset + 2U] & 0x01U) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_mmc_feature_is_persistent(uint32_t offset) {
    if (offset + MMC_FEATURE_HEADER_SIZE > g_mmc_len) {
        return 0;
    }
    return (g_mmc_buf[offset + 2U] & 0x02U) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_mmc_feature_version(uint32_t offset) {
    if (offset + MMC_FEATURE_HEADER_SIZE > g_mmc_len) {
        return 0;
    }
    return (uint32_t)((g_mmc_buf[offset + 2U] >> 2) & 0x0FU);
}

WASM_EXPORT uint32_t cdrom_mmc_feature_add_len(uint32_t offset) {
    if (offset + MMC_FEATURE_HEADER_SIZE > g_mmc_len) {
        return 0;
    }
    return (uint32_t)g_mmc_buf[offset + 3U];
}

/* Mirrors CdRomFindProfileInProfiles() in mmc.c. */
WASM_EXPORT uint32_t cdrom_mmc_has_profile(uint32_t profile_to_find) {
    uint32_t off = cdrom_mmc_find_feature(FEATURE_PROFILE_LIST);
    uint32_t add_len;
    uint32_t count;
    uint32_t i;
    if (off == 0xFFFFFFFFU) {
        return 0;
    }
    add_len = g_mmc_buf[off + 3U];
    if ((add_len & 3U) != 0U) {
        return 0;
    }
    count = add_len / MMC_PROFILE_ENTRY_SIZE;
    for (i = 0; i < count; i++) {
        uint32_t p = read_be16(&g_mmc_buf[off + MMC_FEATURE_HEADER_SIZE + (i * MMC_PROFILE_ENTRY_SIZE)]);
        if (p == profile_to_find) {
            return 1;
        }
    }
    return 0;
}

/* ---- CDB builders and decoders (cdrom.c / mmc.c / scsi.h) ---- */

/*
 * Builds 12-byte READ_CD (0xBE) CDB matching CdRomStartIo() in cdrom.c.
 * track_mode: 0=CDDA, 1=YellowMode2, 2=XAForm2, 3=Any/UserData.
 */
WASM_EXPORT uint32_t cdrom_cdb_build_read_cd(
    uint32_t lba,
    uint32_t blocks,
    uint8_t track_mode,
    uint8_t subchannel
) {
    uint8_t expected_sector = ANY_SECTOR;
    uint8_t flags = 0;

    zero_bytes(g_cdb_buf, CDB_BUF_SIZE);

    switch (track_mode) {
        case TRACK_MODE_CDDA:
            expected_sector = CD_DA_SECTOR;
            /* IncludeUserData(bit 4) | HeaderCode=3(bits 5..6) | IncludeSyncData(bit 7) */
            flags = 0xF0U;
            break;
        case TRACK_MODE_YELLOW_MODE2:
            expected_sector = YELLOW_MODE2_SECTOR;
            /* IncludeUserData(bit 4) | HeaderCode=1(bits 5..6) | IncludeSyncData(bit 7) */
            flags = 0xB0U;
            break;
        case TRACK_MODE_XA_FORM2:
            expected_sector = FORM2_MODE2_SECTOR;
            /* IncludeUserData(bit 4) | HeaderCode=3(bits 5..6) | IncludeSyncData(bit 7) */
            flags = 0xF0U;
            break;
        case TRACK_MODE_ANY:
            expected_sector = ANY_SECTOR;
            /* IncludeUserData only (bit 4) */
            flags = 0x10U;
            break;
        default:
            g_cdb_len = 0;
            return 0;
    }

    g_cdb_buf[0] = SCSIOP_READ_CD;
    g_cdb_buf[1] = (uint8_t)((expected_sector & 0x07U) << 2);
    g_cdb_buf[2] = (uint8_t)((lba >> 24) & 0xFFU);
    g_cdb_buf[3] = (uint8_t)((lba >> 16) & 0xFFU);
    g_cdb_buf[4] = (uint8_t)((lba >> 8) & 0xFFU);
    g_cdb_buf[5] = (uint8_t)(lba & 0xFFU);
    g_cdb_buf[6] = (uint8_t)((blocks >> 16) & 0xFFU);
    g_cdb_buf[7] = (uint8_t)((blocks >> 8) & 0xFFU);
    g_cdb_buf[8] = (uint8_t)(blocks & 0xFFU);
    g_cdb_buf[9] = flags;
    g_cdb_buf[10] = (uint8_t)(subchannel & 0x07U);
    g_cdb_buf[11] = 0;

    g_cdb_len = 12U;
    return 12U;
}

/* Builds 10-byte PLAY_AUDIO_MSF (0x47) CDB matching cdrom.c. */
WASM_EXPORT uint32_t cdrom_cdb_build_play_audio_msf(
    uint8_t start_m,
    uint8_t start_s,
    uint8_t start_f,
    uint8_t end_m,
    uint8_t end_s,
    uint8_t end_f
) {
    zero_bytes(g_cdb_buf, CDB_BUF_SIZE);
    g_cdb_buf[0] = SCSIOP_PLAY_AUDIO_MSF;
    g_cdb_buf[3] = start_m;
    g_cdb_buf[4] = start_s;
    g_cdb_buf[5] = start_f;
    g_cdb_buf[6] = end_m;
    g_cdb_buf[7] = end_s;
    g_cdb_buf[8] = end_f;
    g_cdb_len = 10U;
    return 10U;
}

/* Builds 10-byte READ_TOC (0x43) CDB matching cdrom.c. */
WASM_EXPORT uint32_t cdrom_cdb_build_read_toc(
    uint8_t msf,
    uint8_t format,
    uint8_t start_track,
    uint32_t alloc_len
) {
    zero_bytes(g_cdb_buf, CDB_BUF_SIZE);
    g_cdb_buf[0] = SCSIOP_READ_TOC;
    g_cdb_buf[1] = (msf ? 0x02U : 0x00U);
    g_cdb_buf[2] = (uint8_t)(format & 0x0FU);
    g_cdb_buf[6] = start_track;
    g_cdb_buf[7] = (uint8_t)((alloc_len >> 8) & 0xFFU);
    g_cdb_buf[8] = (uint8_t)(alloc_len & 0xFFU);
    g_cdb_len = 10U;
    return 10U;
}

/* Builds 12-byte MECHANISM_STATUS (0xBD) CDB matching scsi.h. */
WASM_EXPORT uint32_t cdrom_cdb_build_mechanism_status(uint32_t alloc_len) {
    zero_bytes(g_cdb_buf, CDB_BUF_SIZE);
    g_cdb_buf[0] = SCSIOP_MECHANISM_STATUS;
    g_cdb_buf[8] = (uint8_t)((alloc_len >> 8) & 0xFFU);
    g_cdb_buf[9] = (uint8_t)(alloc_len & 0xFFU);
    g_cdb_len = 12U;
    return 12U;
}

/* Builds 10-byte GET_CONFIGURATION (0x46) CDB matching mmc.c. */
WASM_EXPORT uint32_t cdrom_cdb_build_get_configuration(
    uint8_t req_type,
    uint32_t start_feature,
    uint32_t alloc_len
) {
    zero_bytes(g_cdb_buf, CDB_BUF_SIZE);
    g_cdb_buf[0] = SCSIOP_GET_CONFIGURATION;
    g_cdb_buf[1] = (uint8_t)(req_type & 0x03U);
    g_cdb_buf[2] = (uint8_t)((start_feature >> 8) & 0xFFU);
    g_cdb_buf[3] = (uint8_t)(start_feature & 0xFFU);
    g_cdb_buf[7] = (uint8_t)((alloc_len >> 8) & 0xFFU);
    g_cdb_buf[8] = (uint8_t)(alloc_len & 0xFFU);
    g_cdb_len = 10U;
    return 10U;
}

WASM_EXPORT uint32_t cdrom_cdb_get_length(void) {
    return g_cdb_len;
}

WASM_EXPORT uint32_t cdrom_cdb_get_opcode(void) {
    return (g_cdb_len > 0U) ? (uint32_t)g_cdb_buf[0] : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cdrom_cdb_decode_lba(void) {
    if (g_cdb_len < 12U || g_cdb_buf[0] != SCSIOP_READ_CD) {
        return 0xFFFFFFFFU;
    }
    return read_be32(&g_cdb_buf[2]);
}

WASM_EXPORT uint32_t cdrom_cdb_decode_blocks(void) {
    if (g_cdb_len < 12U || g_cdb_buf[0] != SCSIOP_READ_CD) {
        return 0;
    }
    return ((uint32_t)g_cdb_buf[6] << 16) |
           ((uint32_t)g_cdb_buf[7] << 8)  |
           (uint32_t)g_cdb_buf[8];
}

WASM_EXPORT uint32_t cdrom_cdb_expected_sector_type(void) {
    if (g_cdb_len < 12U || g_cdb_buf[0] != SCSIOP_READ_CD) {
        return 0xFFFFFFFFU;
    }
    return (uint32_t)((g_cdb_buf[1] >> 2) & 0x07U);
}

WASM_EXPORT uint32_t cdrom_cdb_read_cd_flags(void) {
    if (g_cdb_len < 12U || g_cdb_buf[0] != SCSIOP_READ_CD) {
        return 0;
    }
    return (uint32_t)g_cdb_buf[9];
}

WASM_EXPORT uint32_t cdrom_cdb_decode_msf_start(void) {
    if (g_cdb_len < 10U || g_cdb_buf[0] != SCSIOP_PLAY_AUDIO_MSF) {
        return 0xFFFFFFFFU;
    }
    return ((uint32_t)g_cdb_buf[3] << 16) |
           ((uint32_t)g_cdb_buf[4] << 8)  |
           (uint32_t)g_cdb_buf[5];
}

WASM_EXPORT uint32_t cdrom_cdb_decode_msf_end(void) {
    if (g_cdb_len < 10U || g_cdb_buf[0] != SCSIOP_PLAY_AUDIO_MSF) {
        return 0xFFFFFFFFU;
    }
    return ((uint32_t)g_cdb_buf[6] << 16) |
           ((uint32_t)g_cdb_buf[7] << 8)  |
           (uint32_t)g_cdb_buf[8];
}

WASM_EXPORT uint32_t cdrom_cdb_decode_alloc_len(void) {
    if (g_cdb_len >= 10U &&
        (g_cdb_buf[0] == SCSIOP_READ_TOC || g_cdb_buf[0] == SCSIOP_GET_CONFIGURATION)) {
        return read_be16(&g_cdb_buf[7]);
    }
    if (g_cdb_len >= 12U && g_cdb_buf[0] == SCSIOP_MECHANISM_STATUS) {
        return read_be16(&g_cdb_buf[8]);
    }
    return 0;
}

/* ---- IOCTL_CDROM_* classifier (ntddcdrm.h / ioctl.c) ---- */

WASM_EXPORT uint32_t cdrom_ioctl_classify(uint32_t code) {
    switch (code) {
        case IOCTL_CDROM_READ_TOC:              return CDROM_IOCTL_ID_READ_TOC;
        case IOCTL_CDROM_READ_TOC_EX:           return CDROM_IOCTL_ID_READ_TOC_EX;
        case IOCTL_CDROM_RAW_READ:              return CDROM_IOCTL_ID_RAW_READ;
        case IOCTL_CDROM_PLAY_AUDIO_MSF:        return CDROM_IOCTL_ID_PLAY_AUDIO_MSF;
        case IOCTL_CDROM_PAUSE_AUDIO:           return CDROM_IOCTL_ID_PAUSE_AUDIO;
        case IOCTL_CDROM_RESUME_AUDIO:          return CDROM_IOCTL_ID_RESUME_AUDIO;
        case IOCTL_CDROM_STOP_AUDIO:            return CDROM_IOCTL_ID_STOP_AUDIO;
        case IOCTL_CDROM_GET_DRIVE_GEOMETRY:    return CDROM_IOCTL_ID_GET_DRIVE_GEOMETRY;
        case IOCTL_CDROM_GET_CONFIGURATION:     return CDROM_IOCTL_ID_GET_CONFIGURATION;
        case IOCTL_CDROM_SEEK_AUDIO_MSF:        return CDROM_IOCTL_ID_SEEK_AUDIO_MSF;
        case IOCTL_CDROM_GET_VOLUME:            return CDROM_IOCTL_ID_GET_VOLUME;
        case IOCTL_CDROM_SET_VOLUME:            return CDROM_IOCTL_ID_SET_VOLUME;
        case IOCTL_CDROM_READ_Q_CHANNEL:        return CDROM_IOCTL_ID_READ_Q_CHANNEL;
        case IOCTL_CDROM_GET_CONTROL:           return CDROM_IOCTL_ID_GET_CONTROL;
        case IOCTL_CDROM_GET_LAST_SESSION:      return CDROM_IOCTL_ID_GET_LAST_SESSION;
        case IOCTL_CDROM_GET_DRIVE_GEOMETRY_EX: return CDROM_IOCTL_ID_GET_DRIVE_GEOMETRY_EX;
        case IOCTL_CDROM_DISK_TYPE:             return CDROM_IOCTL_ID_DISK_TYPE;
        case IOCTL_CDROM_CHECK_VERIFY:          return CDROM_IOCTL_ID_CHECK_VERIFY;
        case IOCTL_CDROM_MEDIA_REMOVAL:         return CDROM_IOCTL_ID_MEDIA_REMOVAL;
        case IOCTL_CDROM_EJECT_MEDIA:           return CDROM_IOCTL_ID_EJECT_MEDIA;
        case IOCTL_CDROM_LOAD_MEDIA:            return CDROM_IOCTL_ID_LOAD_MEDIA;
        default:                                return CDROM_IOCTL_ID_UNKNOWN;
    }
}

/* Matches ioctl.c CdRomIsPlayActive() STATUS_DEVICE_BUSY gating. */
WASM_EXPORT uint32_t cdrom_ioctl_is_blocked_during_play(uint32_t code) {
    return (code == IOCTL_CDROM_READ_TOC ||
            code == IOCTL_CDROM_READ_TOC_EX ||
            code == IOCTL_CDROM_GET_LAST_SESSION) ? 1U : 0U;
}

WASM_EXPORT uint32_t cdrom_ioctl_method(uint32_t code) {
    return code & 0x03U;
}

WASM_EXPORT uint32_t cdrom_ioctl_device_type(uint32_t code) {
    return (code >> 16) & 0xFFFFU;
}

WASM_EXPORT uint32_t cdrom_ioctl_function(uint32_t code) {
    return (code >> 2) & 0x0FFFU;
}

WASM_EXPORT uint32_t cdrom_ioctl_access(uint32_t code) {
    return (code >> 14) & 0x03U;
}

/* ---- Sector size and quirk table helpers (cdrom.h / data.c) ---- */

WASM_EXPORT uint32_t cdrom_sector_size(uint8_t is_raw) {
    return is_raw ? RAW_SECTOR_SIZE : COOKED_SECTOR_SIZE;
}

WASM_EXPORT uint32_t cdrom_hack_flags_count(void) {
    return CDROM_HACK_ITEMS_COUNT;
}
