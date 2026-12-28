/*
 * NT 5.1 (Windows XP SP1) Digital CD Audio Filter Driver (redbook.sys /
 * drivers/storage/redbook) core CD-DA framing, playback state machine,
 * stereo volume attenuation, pre-fetch ring window tracker, and jitter
 * overlap/silence/CRC helpers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/redbook/redbook.h:
 *       CD_STOPPED (0x01), CD_PAUSED (0x02), CD_PLAYING (0x04),
 *       CD_STOPPING (0x10), CD_PAUSING (0x20), CD_MASK_TEMP (0x30),
 *       CD_MASK_STATE (0x07), CD_MASK_ALL (0x37),
 *       REDBOOK_MAX_CONSECUTIVE_ERRORS (10),
 *       REDBOOK_WMI_BUFFERS_MIN (4), REDBOOK_WMI_BUFFERS_MAX (30),
 *       REDBOOK_WMI_SECTORS_MIN (1), REDBOOK_WMI_SECTORS_MAX (27),
 *       RAW_SECTOR_SIZE (2352), COOKED_SECTOR_SIZE (2048),
 *       LBA_TO_RELATIVE_MSF, LBA_TO_MSF, MSF_TO_LBA.
 *   - drivers/storage/redbook/ioctl.c:
 *       RedBookDCPlay, RedBookDCPause, RedBookDCResume, RedBookDCStop,
 *       RedBookDCSeek, RedBookDCSetVolume, RedBookDCGetVolume.
 *   - drivers/storage/redbook/thread.c:
 *       GetCdromState, SetCdromState (CD_PAUSING/CD_STOPPING require
 *       CD_PLAYING bit set).
 *   - drivers/storage/redbook/sysaudio.c:
 *       AttenuationTable[256] (1/65536 dB: 20 * log10(Level / 256) * 65536),
 *       DA_CHANNEL_LEFT (0), DA_CHANNEL_RIGHT (1), DA_CHANNEL_MAX (2).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 CD-DA constants (redbook.h) ---- */

#define RAW_SECTOR_SIZE            2352U
#define COOKED_SECTOR_SIZE         2048U
#define CDDA_CHANNELS              2U
#define CDDA_BYTES_PER_SAMPLE      2U
#define CDDA_BYTES_PER_FRAME       4U    /* 2 channels * 16-bit */
#define CDDA_FRAMES_PER_SECTOR     588U  /* 2352 / 4 */
#define CDDA_SAMPLE_RATE           44100U
#define CDDA_SECTORS_PER_SECOND    75U
#define CDDA_SECONDS_PER_MINUTE    60U
#define CDDA_SECTORS_PER_MINUTE    4500U /* 60 * 75 */
#define CDDA_LEADIN_SECTORS        150U

/* ---- NT 5.1 CD state bits (redbook.h) ---- */

#define CD_NO_MEDIA                0x00000000U
#define CD_STOPPED                 0x00000001U
#define CD_PAUSED                  0x00000002U
#define CD_PLAYING                 0x00000004U
#define CD_STOPPING                0x00000010U
#define CD_PAUSING                 0x00000020U

#define CD_MASK_TEMP               0x00000030U
#define CD_MASK_STATE              0x00000007U
#define CD_MASK_ALL                0x00000037U

/* ---- NT 5.1 limits (redbook.h) ---- */

#define REDBOOK_MAX_CONSECUTIVE_ERRORS 10U
#define REDBOOK_WMI_BUFFERS_MIN        4U
#define REDBOOK_WMI_BUFFERS_MAX        30U
#define REDBOOK_WMI_SECTORS_MIN        1U
#define REDBOOK_WMI_SECTORS_MAX        27U

/* ---- NT 5.1 channel indices (sysaudio.c) ---- */

#define DA_CHANNEL_LEFT            0U
#define DA_CHANNEL_RIGHT           1U
#define DA_CHANNEL_MAX             2U

/* ---- NTSTATUS return values ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_UNSUCCESSFUL           0xC0000001U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010U
#define STATUS_NO_MEDIA_IN_DEVICE     0xC0000013U

#define OVERLAP_NOT_FOUND             0xFFFFFFFFU

/* ---- Real NT 5.1 AttenuationTable[256] (sysaudio.c:773-838) ---- */
/* Values in 1/65536 dB: 20 * log10(Level / 256) * 65536. */

static const int32_t g_attenuation_table[256] = {
    (int32_t)0x7fffffff, (int32_t)0xffcfd5d0, (int32_t)0xffd5db16, (int32_t)0xffd960ad,
    (int32_t)0xffdbe05c, (int32_t)0xffddd08a, (int32_t)0xffdf65f3, (int32_t)0xffe0bcb7,
    (int32_t)0xffe1e5a2, (int32_t)0xffe2eb89, (int32_t)0xffe3d5d0, (int32_t)0xffe4a9be,
    (int32_t)0xffe56b39, (int32_t)0xffe61d34, (int32_t)0xffe6c1fd, (int32_t)0xffe75b67,
    (int32_t)0xffe7eae8, (int32_t)0xffe871b6, (int32_t)0xffe8f0cf, (int32_t)0xffe96908,
    (int32_t)0xffe9db16, (int32_t)0xffea4793, (int32_t)0xffeaaf04, (int32_t)0xffeb11dc,
    (int32_t)0xffeb707f, (int32_t)0xffebcb44, (int32_t)0xffec227a, (int32_t)0xffec7665,
    (int32_t)0xffecc743, (int32_t)0xffed154b, (int32_t)0xffed60ad, (int32_t)0xffeda996,
    (int32_t)0xffedf02e, (int32_t)0xffee349b, (int32_t)0xffee76fc, (int32_t)0xffeeb771,
    (int32_t)0xffeef615, (int32_t)0xffef3302, (int32_t)0xffef6e4e, (int32_t)0xffefa810,
    (int32_t)0xffefe05c, (int32_t)0xfff01744, (int32_t)0xfff04cda, (int32_t)0xfff0812c,
    (int32_t)0xfff0b44b, (int32_t)0xfff0e643, (int32_t)0xfff11722, (int32_t)0xfff146f4,
    (int32_t)0xfff175c5, (int32_t)0xfff1a39e, (int32_t)0xfff1d08a, (int32_t)0xfff1fc93,
    (int32_t)0xfff227c0, (int32_t)0xfff2521b, (int32_t)0xfff27bab, (int32_t)0xfff2a478,
    (int32_t)0xfff2cc89, (int32_t)0xfff2f3e5, (int32_t)0xfff31a91, (int32_t)0xfff34093,
    (int32_t)0xfff365f3, (int32_t)0xfff38ab4, (int32_t)0xfff3aedc, (int32_t)0xfff3d270,
    (int32_t)0xfff3f574, (int32_t)0xfff417ee, (int32_t)0xfff439e1, (int32_t)0xfff45b51,
    (int32_t)0xfff47c42, (int32_t)0xfff49cb8, (int32_t)0xfff4bcb7, (int32_t)0xfff4dc42,
    (int32_t)0xfff4fb5b, (int32_t)0xfff51a07, (int32_t)0xfff53848, (int32_t)0xfff55621,
    (int32_t)0xfff57394, (int32_t)0xfff590a5, (int32_t)0xfff5ad56, (int32_t)0xfff5c9aa,
    (int32_t)0xfff5e5a2, (int32_t)0xfff60142, (int32_t)0xfff61c8a, (int32_t)0xfff6377e,
    (int32_t)0xfff65220, (int32_t)0xfff66c70, (int32_t)0xfff68672, (int32_t)0xfff6a027,
    (int32_t)0xfff6b991, (int32_t)0xfff6d2b1, (int32_t)0xfff6eb89, (int32_t)0xfff7041b,
    (int32_t)0xfff71c68, (int32_t)0xfff73472, (int32_t)0xfff74c3a, (int32_t)0xfff763c2,
    (int32_t)0xfff77b0b, (int32_t)0xfff79216, (int32_t)0xfff7a8e4, (int32_t)0xfff7bf77,
    (int32_t)0xfff7d5d0, (int32_t)0xfff7ebf0, (int32_t)0xfff801d9, (int32_t)0xfff8178a,
    (int32_t)0xfff82d06, (int32_t)0xfff8424d, (int32_t)0xfff85761, (int32_t)0xfff86c42,
    (int32_t)0xfff880f1, (int32_t)0xfff89570, (int32_t)0xfff8a9be, (int32_t)0xfff8bdde,
    (int32_t)0xfff8d1cf, (int32_t)0xfff8e593, (int32_t)0xfff8f92b, (int32_t)0xfff90c96,
    (int32_t)0xfff91fd7, (int32_t)0xfff932ed, (int32_t)0xfff945d9, (int32_t)0xfff9589d,
    (int32_t)0xfff96b39, (int32_t)0xfff97dad, (int32_t)0xfff98ffa, (int32_t)0xfff9a221,
    (int32_t)0xfff9b422, (int32_t)0xfff9c5fe, (int32_t)0xfff9d7b6, (int32_t)0xfff9e94a,
    (int32_t)0xfff9faba, (int32_t)0xfffa0c08, (int32_t)0xfffa1d34, (int32_t)0xfffa2e3e,
    (int32_t)0xfffa3f27, (int32_t)0xfffa4fef, (int32_t)0xfffa6097, (int32_t)0xfffa711f,
    (int32_t)0xfffa8188, (int32_t)0xfffa91d3, (int32_t)0xfffaa1ff, (int32_t)0xfffab20d,
    (int32_t)0xfffac1fd, (int32_t)0xfffad1d1, (int32_t)0xfffae188, (int32_t)0xfffaf122,
    (int32_t)0xfffb00a1, (int32_t)0xfffb1004, (int32_t)0xfffb1f4d, (int32_t)0xfffb2e7a,
    (int32_t)0xfffb3d8e, (int32_t)0xfffb4c87, (int32_t)0xfffb5b67, (int32_t)0xfffb6a2d,
    (int32_t)0xfffb78da, (int32_t)0xfffb876f, (int32_t)0xfffb95eb, (int32_t)0xfffba450,
    (int32_t)0xfffbb29c, (int32_t)0xfffbc0d2, (int32_t)0xfffbcef0, (int32_t)0xfffbdcf7,
    (int32_t)0xfffbeae8, (int32_t)0xfffbf8c3, (int32_t)0xfffc0688, (int32_t)0xfffc1437,
    (int32_t)0xfffc21d0, (int32_t)0xfffc2f55, (int32_t)0xfffc3cc4, (int32_t)0xfffc4a1f,
    (int32_t)0xfffc5766, (int32_t)0xfffc6498, (int32_t)0xfffc71b6, (int32_t)0xfffc7ec1,
    (int32_t)0xfffc8bb8, (int32_t)0xfffc989c, (int32_t)0xfffca56d, (int32_t)0xfffcb22b,
    (int32_t)0xfffcbed7, (int32_t)0xfffccb70, (int32_t)0xfffcd7f7, (int32_t)0xfffce46c,
    (int32_t)0xfffcf0cf, (int32_t)0xfffcfd21, (int32_t)0xfffd0961, (int32_t)0xfffd1590,
    (int32_t)0xfffd21ae, (int32_t)0xfffd2dbc, (int32_t)0xfffd39b8, (int32_t)0xfffd45a4,
    (int32_t)0xfffd5180, (int32_t)0xfffd5d4c, (int32_t)0xfffd6908, (int32_t)0xfffd74b4,
    (int32_t)0xfffd8051, (int32_t)0xfffd8bde, (int32_t)0xfffd975c, (int32_t)0xfffda2ca,
    (int32_t)0xfffdae2a, (int32_t)0xfffdb97b, (int32_t)0xfffdc4bd, (int32_t)0xfffdcff1,
    (int32_t)0xfffddb16, (int32_t)0xfffde62d, (int32_t)0xfffdf136, (int32_t)0xfffdfc31,
    (int32_t)0xfffe071f, (int32_t)0xfffe11fe, (int32_t)0xfffe1cd0, (int32_t)0xfffe2795,
    (int32_t)0xfffe324c, (int32_t)0xfffe3cf6, (int32_t)0xfffe4793, (int32_t)0xfffe5224,
    (int32_t)0xfffe5ca7, (int32_t)0xfffe671e, (int32_t)0xfffe7188, (int32_t)0xfffe7be6,
    (int32_t)0xfffe8637, (int32_t)0xfffe907d, (int32_t)0xfffe9ab6, (int32_t)0xfffea4e3,
    (int32_t)0xfffeaf04, (int32_t)0xfffeb91a, (int32_t)0xfffec324, (int32_t)0xfffecd22,
    (int32_t)0xfffed715, (int32_t)0xfffee0fd, (int32_t)0xfffeead9, (int32_t)0xfffef4aa,
    (int32_t)0xfffefe71, (int32_t)0xffff082c, (int32_t)0xffff11dc, (int32_t)0xffff1b82,
    (int32_t)0xffff251d, (int32_t)0xffff2ead, (int32_t)0xffff3833, (int32_t)0xffff41ae,
    (int32_t)0xffff4b1f, (int32_t)0xffff5486, (int32_t)0xffff5de3, (int32_t)0xffff6736,
    (int32_t)0xffff707f, (int32_t)0xffff79be, (int32_t)0xffff82f3, (int32_t)0xffff8c1e,
    (int32_t)0xffff9540, (int32_t)0xffff9e58, (int32_t)0xffffa767, (int32_t)0xffffb06c,
    (int32_t)0xffffb968, (int32_t)0xffffc25b, (int32_t)0xffffcb44, (int32_t)0xffffd425,
    (int32_t)0xffffdcfc, (int32_t)0xffffe5ca, (int32_t)0xffffee90, (int32_t)0x00000000
};

/* ---- Static state & sector scratch buffers (off 64 KiB wasm32 stack) ---- */

static uint32_t g_state = CD_STOPPED;
static uint32_t g_read_errors = 0U;
static uint32_t g_stream_errors = 0U;
static uint8_t  g_volume[DA_CHANNEL_MAX] = { 255U, 255U };

/* Pre-fetch / read-buffer ring window tracker (REDBOOK_BUFFER_DATA / CDRom) */
static uint32_t g_ring_capacity = REDBOOK_WMI_BUFFERS_MIN;
static uint32_t g_ring_sectors_per_read = REDBOOK_WMI_SECTORS_MAX;
static uint32_t g_ring_head = 0U;
static uint32_t g_ring_tail = 0U;
static uint32_t g_ring_count = 0U;
static uint32_t g_ring_start_lba = 0U;
static uint32_t g_ring_current_lba = 0U;
static uint32_t g_ring_end_lba = 0U;

/* Raw 2352-byte CD-DA sector buffers for in-place volume & overlap checks */
static uint8_t g_sector_buf[RAW_SECTOR_SIZE];
static uint8_t g_prev_buf[RAW_SECTOR_SIZE];

/* ---- Internal helpers (no libc imports) ---- */

static uint32_t count_bits(uint32_t x) {
    uint32_t n = 0U;
    while (x != 0U) {
        x &= (x - 1U);
        n++;
    }
    return n;
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static int16_t read_s16le(const uint8_t *p) {
    uint32_t v = (uint32_t)p[0] | ((uint32_t)p[1] << 8);
    return (int16_t)(uint16_t)v;
}

static void write_s16le(uint8_t *p, int16_t sample) {
    uint32_t v = (uint32_t)(uint16_t)sample;
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static int32_t abs_s32(int32_t x) {
    return (x < 0) ? -x : x;
}

/* ---- 1. CD-DA raw sector framing and MSF/ms conversions ---- */

WASM_EXPORT uint32_t redbook_raw_sector_size(void) {
    return RAW_SECTOR_SIZE;
}

WASM_EXPORT uint32_t redbook_cooked_sector_size(void) {
    return COOKED_SECTOR_SIZE;
}

WASM_EXPORT uint32_t redbook_frames_per_sector(void) {
    return CDDA_FRAMES_PER_SECTOR;
}

WASM_EXPORT uint32_t redbook_sectors_to_bytes(uint32_t sectors) {
    if (sectors > (0xFFFFFFFFU / RAW_SECTOR_SIZE)) {
        return 0xFFFFFFFFU;
    }
    return sectors * RAW_SECTOR_SIZE;
}

WASM_EXPORT uint32_t redbook_bytes_to_sectors(uint32_t bytes) {
    return bytes / RAW_SECTOR_SIZE;
}

WASM_EXPORT uint32_t redbook_sectors_to_frames(uint32_t sectors) {
    if (sectors > (0xFFFFFFFFU / CDDA_FRAMES_PER_SECTOR)) {
        return 0xFFFFFFFFU;
    }
    return sectors * CDDA_FRAMES_PER_SECTOR;
}

WASM_EXPORT uint32_t redbook_frames_to_sectors(uint32_t frames) {
    return frames / CDDA_FRAMES_PER_SECTOR;
}

WASM_EXPORT uint32_t redbook_frames_to_bytes(uint32_t frames) {
    if (frames > (0xFFFFFFFFU / CDDA_BYTES_PER_FRAME)) {
        return 0xFFFFFFFFU;
    }
    return frames * CDDA_BYTES_PER_FRAME;
}

WASM_EXPORT uint32_t redbook_bytes_to_frames(uint32_t bytes) {
    return bytes / CDDA_BYTES_PER_FRAME;
}

/* LBA_TO_MSF (redbook.h): returns packed (M << 16) | (S << 8) | F. */
WASM_EXPORT uint32_t redbook_lba_to_msf(uint32_t lba) {
    uint32_t total = lba + CDDA_LEADIN_SECTORS;
    uint32_t m = total / CDDA_SECTORS_PER_MINUTE;
    uint32_t rem = total % CDDA_SECTORS_PER_MINUTE;
    uint32_t s = rem / CDDA_SECTORS_PER_SECOND;
    uint32_t f = rem % CDDA_SECTORS_PER_SECOND;
    if (m > 255U) {
        m = 255U;
    }
    return (m << 16) | (s << 8) | f;
}

/* LBA_TO_RELATIVE_MSF (redbook.h): returns packed (M << 16) | (S << 8) | F. */
WASM_EXPORT uint32_t redbook_lba_to_rel_msf(uint32_t lba) {
    uint32_t m = lba / CDDA_SECTORS_PER_MINUTE;
    uint32_t rem = lba % CDDA_SECTORS_PER_MINUTE;
    uint32_t s = rem / CDDA_SECTORS_PER_SECOND;
    uint32_t f = rem % CDDA_SECTORS_PER_SECOND;
    if (m > 255U) {
        m = 255U;
    }
    return (m << 16) | (s << 8) | f;
}

/* MSF_TO_LBA (redbook.h): clamps to 0 if before 00:02:00 lead-in. */
WASM_EXPORT uint32_t redbook_msf_to_lba(uint8_t minutes, uint8_t seconds, uint8_t frames) {
    uint32_t total = ((uint32_t)minutes * CDDA_SECTORS_PER_MINUTE) +
                     ((uint32_t)seconds * CDDA_SECTORS_PER_SECOND) +
                     (uint32_t)frames;
    if (total < CDDA_LEADIN_SECTORS) {
        return 0U;
    }
    return total - CDDA_LEADIN_SECTORS;
}

/* 1000 / 75 == 40 / 3; split quotient and remainder to avoid 32-bit overflow. */
WASM_EXPORT uint32_t redbook_sectors_to_ms(uint32_t sectors) {
    uint32_t q = sectors / 3U;
    uint32_t r = sectors % 3U;
    if (q > (0xFFFFFFFFU / 40U)) {
        return 0xFFFFFFFFU;
    }
    return (q * 40U) + ((r * 40U) / 3U);
}

/* 75 / 1000 == 3 / 40; split quotient and remainder to avoid 32-bit overflow. */
WASM_EXPORT uint32_t redbook_ms_to_sectors(uint32_t ms) {
    uint32_t q = ms / 40U;
    uint32_t r = ms % 40U;
    if (q > (0xFFFFFFFFU / 3U)) {
        return 0xFFFFFFFFU;
    }
    return (q * 3U) + ((r * 3U) / 40U);
}

/* 1000 / 44100 == 10 / 441. */
WASM_EXPORT uint32_t redbook_frames_to_ms(uint32_t frames) {
    uint32_t q = frames / 441U;
    uint32_t r = frames % 441U;
    if (q > (0xFFFFFFFFU / 10U)) {
        return 0xFFFFFFFFU;
    }
    return (q * 10U) + ((r * 10U) / 441U);
}

/* 44100 / 1000 == 441 / 10. */
WASM_EXPORT uint32_t redbook_ms_to_frames(uint32_t ms) {
    uint32_t q = ms / 10U;
    uint32_t r = ms % 10U;
    if (q > (0xFFFFFFFFU / 441U)) {
        return 0xFFFFFFFFU;
    }
    return (q * 441U) + ((r * 441U) / 10U);
}

/* ---- 2. Playback state machine (redbook.h, ioctl.c, thread.c) ---- */

WASM_EXPORT uint32_t redbook_state_validate(uint32_t state) {
    if (state == CD_NO_MEDIA) {
        return 1U;
    }
    if ((state & ~CD_MASK_ALL) != 0U) {
        return 0U;
    }
    if (count_bits(state & CD_MASK_STATE) != 1U) {
        return 0U;
    }
    if (count_bits(state & CD_MASK_TEMP) > 1U) {
        return 0U;
    }
    /* Per thread.c SetCdromState: CD_PAUSING and CD_STOPPING require CD_PLAYING. */
    if (((state & CD_MASK_TEMP) != 0U) && ((state & CD_PLAYING) == 0U)) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t redbook_state_get(void) {
    return g_state;
}

WASM_EXPORT void redbook_state_reset(uint32_t has_media) {
    g_state = (has_media != 0U) ? CD_STOPPED : CD_NO_MEDIA;
    g_read_errors = 0U;
    g_stream_errors = 0U;
    g_volume[DA_CHANNEL_LEFT] = 255U;
    g_volume[DA_CHANNEL_RIGHT] = 255U;
    g_ring_head = 0U;
    g_ring_tail = 0U;
    g_ring_count = 0U;
    g_ring_start_lba = 0U;
    g_ring_current_lba = 0U;
    g_ring_end_lba = 0U;
    zero_bytes(g_sector_buf, RAW_SECTOR_SIZE);
    zero_bytes(g_prev_buf, RAW_SECTOR_SIZE);
}

WASM_EXPORT uint32_t redbook_state_set_media(uint32_t present) {
    if (present == 0U) {
        g_state = CD_NO_MEDIA;
        g_ring_head = 0U;
        g_ring_tail = 0U;
        g_ring_count = 0U;
        g_ring_start_lba = 0U;
        g_ring_current_lba = 0U;
        g_ring_end_lba = 0U;
        g_read_errors = 0U;
        g_stream_errors = 0U;
    } else if (g_state == CD_NO_MEDIA) {
        g_state = CD_STOPPED;
    }
    return g_state;
}

/* RedBookDCPlay (ioctl.c:845) */
WASM_EXPORT uint32_t redbook_play(uint32_t start_lba, uint32_t end_lba) {
    if (g_state == CD_NO_MEDIA) {
        return STATUS_NO_MEDIA_IN_DEVICE;
    }
    if (end_lba <= start_lba) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    g_ring_start_lba = start_lba;
    g_ring_current_lba = start_lba;
    g_ring_end_lba = end_lba;
    g_ring_head = 0U;
    g_ring_tail = 0U;
    g_ring_count = 0U;
    g_read_errors = 0U;
    g_stream_errors = 0U;
    g_state = CD_PLAYING;
    return STATUS_SUCCESS;
}

/* RedBookDCPause (ioctl.c:783): sets CD_PLAYING | CD_PAUSING when playing. */
WASM_EXPORT uint32_t redbook_pause(void) {
    if (g_state == CD_NO_MEDIA) {
        return STATUS_NO_MEDIA_IN_DEVICE;
    }
    if ((g_state & CD_PAUSED) != 0U) {
        return STATUS_SUCCESS;
    }
    if ((g_state & CD_PLAYING) == 0U) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    if ((g_state & CD_PAUSING) == 0U) {
        g_state = CD_PLAYING | CD_PAUSING;
    }
    return STATUS_SUCCESS;
}

/* RedBookDCResume (ioctl.c:1208) */
WASM_EXPORT uint32_t redbook_resume(void) {
    if (g_state == CD_NO_MEDIA) {
        return STATUS_NO_MEDIA_IN_DEVICE;
    }
    if ((g_state & CD_PAUSED) != 0U) {
        g_state = CD_PLAYING;
        return STATUS_SUCCESS;
    }
    if ((g_state & CD_PLAYING) != 0U) {
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_DEVICE_REQUEST;
}

/* RedBookDCStop (ioctl.c:1405): sets CD_PLAYING | CD_STOPPING when playing. */
WASM_EXPORT uint32_t redbook_stop(void) {
    if (g_state == CD_NO_MEDIA) {
        return STATUS_SUCCESS;
    }
    if ((g_state & CD_STOPPED) != 0U) {
        return STATUS_SUCCESS;
    }
    if ((g_state & CD_PAUSED) != 0U) {
        g_state = CD_STOPPED;
        g_ring_head = 0U;
        g_ring_tail = 0U;
        g_ring_count = 0U;
        return STATUS_SUCCESS;
    }
    g_state = CD_PLAYING | CD_STOPPING;
    return STATUS_SUCCESS;
}

/* RedBookDCSeek (ioctl.c:1275): stops active playback and repositions LBA. */
WASM_EXPORT uint32_t redbook_seek(uint32_t target_lba) {
    if (g_state == CD_NO_MEDIA) {
        return STATUS_NO_MEDIA_IN_DEVICE;
    }
    g_ring_current_lba = target_lba;
    if (g_ring_end_lba < target_lba) {
        g_ring_end_lba = target_lba;
    }
    g_ring_head = 0U;
    g_ring_tail = 0U;
    g_ring_count = 0U;
    if ((g_state & CD_STOPPED) != 0U) {
        return STATUS_SUCCESS;
    }
    if ((g_state & CD_PAUSED) != 0U) {
        g_state = CD_STOPPED;
        return STATUS_SUCCESS;
    }
    g_state = CD_PLAYING | CD_STOPPING;
    return STATUS_SUCCESS;
}

/* Completes temp state transitions (CD_PAUSING -> CD_PAUSED, CD_STOPPING -> CD_STOPPED). */
WASM_EXPORT uint32_t redbook_complete_transition(void) {
    if ((g_state & CD_STOPPING) != 0U) {
        g_state = CD_STOPPED;
        g_ring_head = 0U;
        g_ring_tail = 0U;
        g_ring_count = 0U;
    } else if ((g_state & CD_PAUSING) != 0U) {
        g_state = CD_PAUSED;
    }
    return g_state;
}

WASM_EXPORT uint32_t redbook_record_read_error(void) {
    if (g_state == CD_PLAYING) {
        g_read_errors++;
        if (g_read_errors >= REDBOOK_MAX_CONSECUTIVE_ERRORS) {
            g_state = CD_PLAYING | CD_STOPPING;
        }
    }
    return g_read_errors;
}

WASM_EXPORT void redbook_reset_read_errors(void) {
    g_read_errors = 0U;
}

WASM_EXPORT uint32_t redbook_get_read_errors(void) {
    return g_read_errors;
}

WASM_EXPORT uint32_t redbook_get_stream_errors(void) {
    return g_stream_errors;
}

/* ---- 3. Stereo volume attenuation & in-place 2352-byte scaling ---- */

/* Exact NT 5.1 AttenuationTable[level] in 1/65536 dB (sysaudio.c). */
WASM_EXPORT int32_t redbook_attenuation_db_q16(uint8_t level) {
    return g_attenuation_table[level];
}

/* Linear Q15 multiplier (0..32767) derived from 0..255 channel volume. */
WASM_EXPORT uint32_t redbook_volume_to_q15(uint8_t level) {
    if (level == 0U) {
        return 0U;
    }
    if (level == 255U) {
        return 32767U;
    }
    return (((uint32_t)level * 32767U) + 127U) / 255U;
}

WASM_EXPORT void redbook_set_volume(uint8_t left, uint8_t right) {
    g_volume[DA_CHANNEL_LEFT] = left;
    g_volume[DA_CHANNEL_RIGHT] = right;
}

WASM_EXPORT uint32_t redbook_get_volume_left(void) {
    return (uint32_t)g_volume[DA_CHANNEL_LEFT];
}

WASM_EXPORT uint32_t redbook_get_volume_right(void) {
    return (uint32_t)g_volume[DA_CHANNEL_RIGHT];
}

WASM_EXPORT uint32_t redbook_get_sector_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_sector_buf;
}

WASM_EXPORT uint32_t redbook_get_prev_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_prev_buf;
}

/*
 * Applies in-place Q15 stereo L/R scaling to the 2352-byte (588 stereo 16-bit LE
 * frames) CD-DA buffer at g_sector_buf with hard clamping to [-32768, 32767].
 */
WASM_EXPORT void redbook_apply_volume_sector(uint8_t left, uint8_t right) {
    int32_t gl = (int32_t)redbook_volume_to_q15(left);
    int32_t gr = (int32_t)redbook_volume_to_q15(right);
    uint32_t i;

    for (i = 0U; i < CDDA_FRAMES_PER_SECTOR; i++) {
        uint32_t off = i * CDDA_BYTES_PER_FRAME;
        int32_t sl = (int32_t)read_s16le(&g_sector_buf[off]);
        int32_t sr = (int32_t)read_s16le(&g_sector_buf[off + 2U]);
        int32_t out_l = (sl * gl) >> 15;
        int32_t out_r = (sr * gr) >> 15;

        if (out_l > 32767) {
            out_l = 32767;
        } else if (out_l < -32768) {
            out_l = -32768;
        }
        if (out_r > 32767) {
            out_r = 32767;
        } else if (out_r < -32768) {
            out_r = -32768;
        }

        write_s16le(&g_sector_buf[off], (int16_t)out_l);
        write_s16le(&g_sector_buf[off + 2U], (int16_t)out_r);
    }
}

/* ---- 4. Read-buffer ring / pre-fetch sector window tracker ---- */

WASM_EXPORT void redbook_ring_init(
    uint32_t capacity,
    uint32_t sectors_per_read,
    uint32_t start_lba,
    uint32_t end_lba
) {
    if (capacity < REDBOOK_WMI_BUFFERS_MIN) {
        capacity = REDBOOK_WMI_BUFFERS_MIN;
    } else if (capacity > REDBOOK_WMI_BUFFERS_MAX) {
        capacity = REDBOOK_WMI_BUFFERS_MAX;
    }
    if (sectors_per_read < REDBOOK_WMI_SECTORS_MIN) {
        sectors_per_read = REDBOOK_WMI_SECTORS_MIN;
    } else if (sectors_per_read > REDBOOK_WMI_SECTORS_MAX) {
        sectors_per_read = REDBOOK_WMI_SECTORS_MAX;
    }

    g_ring_capacity = capacity;
    g_ring_sectors_per_read = sectors_per_read;
    g_ring_head = 0U;
    g_ring_tail = 0U;
    g_ring_count = 0U;
    g_ring_start_lba = start_lba;
    g_ring_current_lba = start_lba;
    g_ring_end_lba = (end_lba >= start_lba) ? end_lba : start_lba;
}

WASM_EXPORT uint32_t redbook_ring_sectors_remaining(void) {
    if (g_ring_end_lba <= g_ring_current_lba) {
        return 0U;
    }
    return g_ring_end_lba - g_ring_current_lba;
}

WASM_EXPORT uint32_t redbook_ring_is_eof(void) {
    return (g_ring_current_lba >= g_ring_end_lba) ? 1U : 0U;
}

/*
 * Pushes one pre-fetch chunk into the ring buffer, clamping to available slots,
 * configured sectors_per_read, and remaining sectors before end_lba.
 * Returns the number of sectors queued.
 */
WASM_EXPORT uint32_t redbook_ring_push_read(uint32_t sector_count) {
    uint32_t rem = redbook_ring_sectors_remaining();
    uint32_t avail;
    if (g_ring_count >= g_ring_capacity || rem == 0U || sector_count == 0U) {
        return 0U;
    }
    avail = g_ring_capacity - g_ring_count;
    if (sector_count > g_ring_sectors_per_read) {
        sector_count = g_ring_sectors_per_read;
    }
    if (sector_count > rem) {
        sector_count = rem;
    }
    if (sector_count > avail) {
        sector_count = avail;
    }
    g_ring_head = (g_ring_head + sector_count) % g_ring_capacity;
    g_ring_count += sector_count;
    g_ring_current_lba += sector_count;
    return sector_count;
}

/* Consumes buffered sectors from the ring tail toward KS streaming. */
WASM_EXPORT uint32_t redbook_ring_pop_stream(uint32_t sector_count) {
    if (g_ring_count == 0U || sector_count == 0U) {
        return 0U;
    }
    if (sector_count > g_ring_count) {
        sector_count = g_ring_count;
    }
    g_ring_tail = (g_ring_tail + sector_count) % g_ring_capacity;
    g_ring_count -= sector_count;
    return sector_count;
}

WASM_EXPORT uint32_t redbook_ring_get_head(void) {
    return g_ring_head;
}

WASM_EXPORT uint32_t redbook_ring_get_tail(void) {
    return g_ring_tail;
}

WASM_EXPORT uint32_t redbook_ring_get_count(void) {
    return g_ring_count;
}

WASM_EXPORT uint32_t redbook_ring_get_capacity(void) {
    return g_ring_capacity;
}

WASM_EXPORT uint32_t redbook_ring_get_current_lba(void) {
    return g_ring_current_lba;
}

WASM_EXPORT uint32_t redbook_ring_get_start_lba(void) {
    return g_ring_start_lba;
}

WASM_EXPORT uint32_t redbook_ring_get_end_lba(void) {
    return g_ring_end_lba;
}

/* ---- 5. Silence, CRC-32, and jitter-overlap stitching checks ---- */

WASM_EXPORT uint32_t redbook_sector_is_silent(uint32_t threshold) {
    uint32_t i;
    int32_t limit = (threshold > 32767U) ? 32767 : (int32_t)threshold;
    for (i = 0U; i < CDDA_FRAMES_PER_SECTOR; i++) {
        uint32_t off = i * CDDA_BYTES_PER_FRAME;
        int32_t sl = (int32_t)read_s16le(&g_sector_buf[off]);
        int32_t sr = (int32_t)read_s16le(&g_sector_buf[off + 2U]);
        if (abs_s32(sl) > limit || abs_s32(sr) > limit) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t redbook_sector_crc32(void) {
    uint32_t crc = 0xFFFFFFFFU;
    uint32_t i;
    uint32_t bit;
    for (i = 0U; i < RAW_SECTOR_SIZE; i++) {
        crc ^= (uint32_t)g_sector_buf[i];
        for (bit = 0U; bit < 8U; bit++) {
            if ((crc & 1U) != 0U) {
                crc = (crc >> 1) ^ 0xEDB88320U;
            } else {
                crc >>= 1;
            }
        }
    }
    return crc ^ 0xFFFFFFFFU;
}

/*
 * Compares the last `match_frames` stereo 16-bit samples of g_prev_buf against
 * g_sector_buf starting at frame offset `shift` in [0, max_shift].
 * Returns the first shift where every compared stereo sample matches exactly,
 * or OVERLAP_NOT_FOUND (0xFFFFFFFF) if no overlap is found.
 */
WASM_EXPORT uint32_t redbook_jitter_find_overlap(uint32_t match_frames, uint32_t max_shift) {
    uint32_t shift;
    uint32_t i;
    uint32_t prev_start;

    if (match_frames == 0U || match_frames > CDDA_FRAMES_PER_SECTOR) {
        return OVERLAP_NOT_FOUND;
    }
    if (max_shift > (CDDA_FRAMES_PER_SECTOR - match_frames)) {
        max_shift = CDDA_FRAMES_PER_SECTOR - match_frames;
    }
    prev_start = CDDA_FRAMES_PER_SECTOR - match_frames;

    for (shift = 0U; shift <= max_shift; shift++) {
        uint32_t matched = 1U;
        for (i = 0U; i < match_frames; i++) {
            uint32_t p_off = (prev_start + i) * CDDA_BYTES_PER_FRAME;
            uint32_t c_off = (shift + i) * CDDA_BYTES_PER_FRAME;
            if (g_prev_buf[p_off] != g_sector_buf[c_off] ||
                g_prev_buf[p_off + 1U] != g_sector_buf[c_off + 1U] ||
                g_prev_buf[p_off + 2U] != g_sector_buf[c_off + 2U] ||
                g_prev_buf[p_off + 3U] != g_sector_buf[c_off + 3U]) {
                matched = 0U;
                break;
            }
        }
        if (matched != 0U) {
            return shift;
        }
    }
    return OVERLAP_NOT_FOUND;
}
