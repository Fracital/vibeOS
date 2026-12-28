/*
 * NT 5.1 (Windows XP SP1) Event Log service and client core ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/winnt.h:
 *       EVENTLOGRECORD (56-byte fixed header + mirrored trailing Length),
 *       EVENTLOG_SEQUENTIAL_READ, EVENTLOG_SEEK_READ,
 *       EVENTLOG_FORWARDS_READ, EVENTLOG_BACKWARDS_READ,
 *       EVENTLOG_SUCCESS/ERROR_TYPE/WARNING_TYPE/INFORMATION_TYPE/
 *       AUDIT_SUCCESS/AUDIT_FAILURE, paired event flags.
 *   - base/eventlog/elfcommn.h:
 *       ELF_VERSION_MAJOR (1), ELF_VERSION_MINOR (1),
 *       default module names ("System", "Application", "Security"),
 *       ELF_LOG_HANDLE_* context handle flags.
 *   - base/eventlog/event.h:
 *       Common RPC/NT event structures referenced by client/server.
 *   - base/eventlog/server/elfdef.h:
 *       ELF_LOGFILE_HEADER (48 bytes), ELF_LOG_FILE_SIGNATURE (0x654C664C),
 *       ELF_RECORD_SIGNATURE (0x654C6652), ELF_EOF_RECORD (40 bytes),
 *       ELFEOFUNIQUEPART (20), ELF_SKIP_DWORD (39),
 *       ELF_LOGFILE_HEADER_* flags, ELF_LOGFILE_* access flags,
 *       ELF_FORCE_OVERWRITE, ELF_DEFAULT_LOG_SIZE (65536),
 *       ELF_CONTEXTHANDLE_SIGN (0x654C6648).
 *   - base/eventlog/server/elfdata.c:
 *       EOFRecord constant sentinel words (0x11111111..0x44444444).
 *   - base/eventlog/server/file.c:
 *       IS_EOF record detection and log header initialization.
 *   - base/eventlog/server/operate.c:
 *       IsPositionWithinRange, ValidFilePos, NextRecordPosition,
 *       WriteToLog, ReadFromLog, SeekToStartingRecord,
 *       PerformWriteRequest (retention/overwrite policy),
 *       PerformClearRequest, ELF_SKIP_DWORD tail padding.
 *   - base/eventlog/server/elfapi.c:
 *       OpenEventLog/CloseEventLog/ClearEventLog/GetNumberOfEventLogRecords/
 *       GetOldestEventLogRecord/ReportEvent/ReadEventLog/
 *       GetEventLogInformation semantics and error status mapping.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef uint16_t      WORD;
typedef uint16_t      WCHAR;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef uint32_t      ULONG;
typedef int32_t       NTSTATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_EVENTLOG_FILE_CORRUPT  ((NTSTATUS)0xC000018E)
#define STATUS_LOG_FILE_FULL          ((NTSTATUS)0xC0000188)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_END_OF_FILE            ((NTSTATUS)0xC0000011)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_EVENTLOG_FILE_CHANGED  ((NTSTATUS)0xC0000197)

/* ---- Win32 eventlog flags (public/sdk/inc/winnt.h) ---- */

#define EVENTLOG_SEQUENTIAL_READ        0x0001U
#define EVENTLOG_SEEK_READ              0x0002U
#define EVENTLOG_FORWARDS_READ          0x0004U
#define EVENTLOG_BACKWARDS_READ         0x0008U

#define EVENTLOG_SUCCESS                0x0000U
#define EVENTLOG_ERROR_TYPE             0x0001U
#define EVENTLOG_WARNING_TYPE           0x0002U
#define EVENTLOG_INFORMATION_TYPE       0x0004U
#define EVENTLOG_AUDIT_SUCCESS          0x0008U
#define EVENTLOG_AUDIT_FAILURE          0x0010U

#define EVENTLOG_START_PAIRED_EVENT     0x0001U
#define EVENTLOG_END_PAIRED_EVENT       0x0002U
#define EVENTLOG_END_ALL_PAIRED_EVENTS  0x0004U
#define EVENTLOG_PAIRED_EVENT_ACTIVE    0x0008U
#define EVENTLOG_PAIRED_EVENT_INACTIVE  0x0010U

/* ---- Event Log service constants (elfcommn.h, elfdef.h, operate.c) ---- */

#define ELF_VERSION_MAJOR               0x0001U
#define ELF_VERSION_MINOR               0x0001U

#define ELF_LOG_FILE_SIGNATURE          0x654C664CU /* ASCII "eLfL" */
#define ELF_RECORD_SIGNATURE            0x654C6652U /* ASCII "eLfR" */
#define ELF_CONTEXTHANDLE_SIGN          0x654C6648U /* ASCII "eLfH" */

#define ELF_LOGFILE_HEADER_DIRTY        0x0001U
#define ELF_LOGFILE_HEADER_WRAP         0x0002U
#define ELF_LOGFILE_LOGFULL_WRITTEN     0x0004U
#define ELF_LOGFILE_ARCHIVE_SET         0x0008U

#define ELF_LOGFILE_READ                0x0001U
#define ELF_LOGFILE_WRITE               0x0002U
#define ELF_LOGFILE_CLEAR               0x0004U
#define ELF_LOGFILE_START               0x0008U
#define ELF_LOGFILE_STOP                0x000CU
#define ELF_LOGFILE_CONFIGURE           0x0010U
#define ELF_LOGFILE_BACKUP              0x0020U
#define ELF_LOGFILE_DEFAULT_ACCESS      (ELF_LOGFILE_READ | ELF_LOGFILE_WRITE | ELF_LOGFILE_CLEAR)

#define ELF_LOG_HANDLE_INVALID_FOR_READ   0x0001U
#define ELF_LOG_HANDLE_BACKUP_LOG         0x0002U
#define ELF_LOG_HANDLE_REMOTE_HANDLE      0x0004U
#define ELF_LOG_HANDLE_LAST_READ_FORWARD  0x0008U
#define ELF_LOG_HANDLE_GENERATE_ON_CLOSE  0x0010U

#define ELF_FORCE_OVERWRITE             0x0001U
#define OVERWRITE_AS_NEEDED             0x00000000U
#define NEVER_OVERWRITE                 0xFFFFFFFFU

#define ELF_DEFAULT_LOG_SIZE            65536U
#define ELF_MIN_LOG_SIZE                4096U
#define ELF_MAX_LOG_FILES               8U
#define ELF_MAX_HANDLES                 32U
#define ELF_MAX_NAME_LEN                64U
#define ELF_SCRATCH_SIZE                8192U

#define ELF_EOF_ONE                     0x11111111U
#define ELF_EOF_TWO                     0x22222222U
#define ELF_EOF_THREE                   0x33333333U
#define ELF_EOF_FOUR                    0x44444444U

/* ---- On-disk / wire structures (little-endian packed via explicit layout) ---- */

typedef struct _ELF_LOGFILE_HEADER {
    ULONG HeaderSize;
    ULONG Signature;
    ULONG MajorVersion;
    ULONG MinorVersion;
    ULONG StartOffset;
    ULONG EndOffset;
    ULONG CurrentRecordNumber;
    ULONG OldestRecordNumber;
    ULONG MaxSize;
    ULONG Flags;
    ULONG Retention;
    ULONG EndHeaderSize;
} ELF_LOGFILE_HEADER;

typedef struct _ELF_EOF_RECORD {
    ULONG RecordSizeBeginning;
    ULONG One;
    ULONG Two;
    ULONG Three;
    ULONG Four;
    ULONG BeginRecord;
    ULONG EndRecord;
    ULONG CurrentRecordNumber;
    ULONG OldestRecordNumber;
    ULONG RecordSizeEnd;
} ELF_EOF_RECORD;

typedef struct _EVENTLOGRECORD {
    DWORD Length;
    DWORD Reserved;
    DWORD RecordNumber;
    DWORD TimeGenerated;
    DWORD TimeWritten;
    DWORD EventID;
    WORD  EventType;
    WORD  NumStrings;
    WORD  EventCategory;
    WORD  ReservedFlags;
    DWORD ClosingRecordNumber;
    DWORD StringOffset;
    DWORD UserSidLength;
    DWORD UserSidOffset;
    DWORD DataLength;
    DWORD DataOffset;
} EVENTLOGRECORD;

#define FILEHEADERBUFSIZE   ((DWORD)sizeof(ELF_LOGFILE_HEADER))
#define ELFEOFRECORDSIZE    ((DWORD)sizeof(ELF_EOF_RECORD))
#define ELFEOFUNIQUEPART    ((DWORD)(5U * sizeof(ULONG)))
#define ELF_SKIP_DWORD      ((DWORD)(ELFEOFRECORDSIZE - 1U))
#define EVENTLOGRECORDSIZE  ((DWORD)sizeof(EVENTLOGRECORD))

_Static_assert(sizeof(ELF_LOGFILE_HEADER) == 48U, "ELF_LOGFILE_HEADER must be 48 bytes");
_Static_assert(sizeof(ELF_EOF_RECORD) == 40U, "ELF_EOF_RECORD must be 40 bytes");
_Static_assert(sizeof(EVENTLOGRECORD) == 56U, "EVENTLOGRECORD must be 56 bytes");

/* ---- Static state ---- */

typedef struct _ELF_LOGFILE_STATE {
    BOOL  in_use;
    char  name[ELF_MAX_NAME_LEN];
    DWORD flags;
    DWORD config_max_size;
    DWORD actual_max_size;
    DWORD current_record_number;
    DWORD oldest_record_number;
    DWORD retention;
    DWORD begin_record;
    DWORD end_record;
    DWORD generation; /* Incremented on clear to invalidate active reader cursors */
    BYTE  buffer[ELF_DEFAULT_LOG_SIZE];
} ELF_LOGFILE_STATE;

typedef struct _ELF_HANDLE_STATE {
    BOOL  in_use;
    DWORD signature;
    DWORD handle_id;
    DWORD log_index;
    DWORD granted_access;
    DWORD flags;
    DWORD last_seek_pos;
    DWORD last_seek_record;
    DWORD generation;
    char  source_name[ELF_MAX_NAME_LEN];
} ELF_HANDLE_STATE;

static const ELF_EOF_RECORD g_eof_template = {
    ELFEOFRECORDSIZE,
    ELF_EOF_ONE,
    ELF_EOF_TWO,
    ELF_EOF_THREE,
    ELF_EOF_FOUR,
    FILEHEADERBUFSIZE,
    FILEHEADERBUFSIZE,
    1U,
    0U,
    ELFEOFRECORDSIZE
};

static ELF_LOGFILE_STATE g_logs[ELF_MAX_LOG_FILES];
static ELF_HANDLE_STATE  g_handles[ELF_MAX_HANDLES];
static BYTE              g_scratch[ELF_SCRATCH_SIZE];
static DWORD             g_next_handle_id = 1U;
static BOOL              g_initialized = FALSE;
static DWORD             g_last_min_bytes_needed = 0U;
static DWORD             g_last_bytes_read = 0U;
static DWORD             g_last_records_read = 0U;
static DWORD             g_last_error = 0U;
static char              g_default_computer[ELF_MAX_NAME_LEN] = "VIBEOS";

/* ---- Freestanding memory and string helpers ---- */

static void elf_memcpy(void *dst, const void *src, DWORD n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void elf_memset(void *dst, BYTE val, DWORD n)
{
    BYTE *d = (BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
}

static INT elf_memcmp(const void *a, const void *b, DWORD n)
{
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    DWORD i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (INT)pa[i] - (INT)pb[i];
        }
    }
    return 0;
}

static DWORD elf_strlen(const char *s)
{
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0' && n < 65536U) {
        n++;
    }
    return n;
}

static void elf_strncpy_z(char *dst, const char *src, DWORD max_len)
{
    DWORD i = 0;
    if (max_len == 0) {
        return;
    }
    if (src) {
        while (i + 1U < max_len && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static BYTE elf_ascii_lower(BYTE c)
{
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32U);
    }
    return c;
}

static BOOL elf_stricmp(const char *a, const char *b)
{
    DWORD i = 0;
    if (!a || !b) {
        return FALSE;
    }
    while (a[i] != '\0' && b[i] != '\0') {
        if (elf_ascii_lower((BYTE)a[i]) != elf_ascii_lower((BYTE)b[i])) {
            return FALSE;
        }
        i++;
    }
    return (a[i] == '\0' && b[i] == '\0') ? TRUE : FALSE;
}

static DWORD align4(DWORD v)
{
    return (v + 3U) & ~3U;
}

static DWORD read_u32_le(const BYTE *p)
{
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

static WORD read_u16_le(const BYTE *p)
{
    return (WORD)(((DWORD)p[0]) | ((DWORD)p[1] << 8));
}

static void write_u32_le(BYTE *p, DWORD v)
{
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static void write_u16_le(BYTE *p, WORD v)
{
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

/* ---- Ring buffer byte-level helpers (handles wrap at actual_max_size -> FILEHEADERBUFSIZE) ---- */

static DWORD ring_wrap_offset(const ELF_LOGFILE_STATE *log, DWORD offset)
{
    DWORD data_len = log->actual_max_size - FILEHEADERBUFSIZE;
    if (offset < FILEHEADERBUFSIZE) {
        return offset;
    }
    if (offset >= log->actual_max_size) {
        return FILEHEADERBUFSIZE + ((offset - FILEHEADERBUFSIZE) % data_len);
    }
    return offset;
}

static void ring_write_bytes(ELF_LOGFILE_STATE *log, DWORD offset, const BYTE *src, DWORD len)
{
    DWORD pos = ring_wrap_offset(log, offset);
    DWORD first = log->actual_max_size - pos;
    if (first >= len) {
        elf_memcpy(log->buffer + pos, src, len);
    } else {
        elf_memcpy(log->buffer + pos, src, first);
        elf_memcpy(log->buffer + FILEHEADERBUFSIZE, src + first, len - first);
    }
}

static void ring_read_bytes(const ELF_LOGFILE_STATE *log, DWORD offset, BYTE *dst, DWORD len)
{
    DWORD pos = ring_wrap_offset(log, offset);
    DWORD first = log->actual_max_size - pos;
    if (first >= len) {
        elf_memcpy(dst, log->buffer + pos, len);
    } else {
        elf_memcpy(dst, log->buffer + pos, first);
        elf_memcpy(dst + first, log->buffer + FILEHEADERBUFSIZE, len - first);
    }
}

static DWORD ring_read_u32(const ELF_LOGFILE_STATE *log, DWORD offset)
{
    BYTE tmp[4];
    ring_read_bytes(log, offset, tmp, 4U);
    return read_u32_le(tmp);
}

static void ring_write_u32(ELF_LOGFILE_STATE *log, DWORD offset, DWORD v)
{
    BYTE tmp[4];
    write_u32_le(tmp, v);
    ring_write_bytes(log, offset, tmp, 4U);
}

/* ---- CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320) ---- */

WASM_EXPORT
DWORD ElfComputeCrc32(const BYTE *data, DWORD len)
{
    DWORD crc = 0xFFFFFFFFU;
    DWORD i;
    DWORD bit;
    if (!data && len > 0U) {
        return 0U;
    }
    for (i = 0; i < len; i++) {
        crc ^= (DWORD)data[i];
        for (bit = 0; bit < 8U; bit++) {
            if (crc & 1U) {
                crc = (crc >> 1) ^ 0xEDB88320U;
            } else {
                crc >>= 1;
            }
        }
    }
    return crc ^ 0xFFFFFFFFU;
}

/* ---- Header and EOF record serialization ---- */

static void sync_log_header(ELF_LOGFILE_STATE *log)
{
    ELF_LOGFILE_HEADER hdr;
    hdr.HeaderSize = FILEHEADERBUFSIZE;
    hdr.Signature = ELF_LOG_FILE_SIGNATURE;
    hdr.MajorVersion = ELF_VERSION_MAJOR;
    hdr.MinorVersion = ELF_VERSION_MINOR;
    hdr.StartOffset = log->begin_record;
    hdr.EndOffset = log->end_record;
    hdr.CurrentRecordNumber = log->current_record_number;
    hdr.OldestRecordNumber = log->oldest_record_number;
    hdr.MaxSize = log->actual_max_size;
    hdr.Flags = log->flags;
    hdr.Retention = log->retention;
    hdr.EndHeaderSize = FILEHEADERBUFSIZE;
    elf_memcpy(log->buffer, &hdr, FILEHEADERBUFSIZE);
}

static void write_eof_record(ELF_LOGFILE_STATE *log)
{
    ELF_EOF_RECORD eof = g_eof_template;
    eof.BeginRecord = log->begin_record;
    eof.EndRecord = log->end_record;
    eof.CurrentRecordNumber = log->current_record_number;
    eof.OldestRecordNumber = log->oldest_record_number;
    ring_write_bytes(log, log->end_record, (const BYTE *)&eof, ELFEOFRECORDSIZE);
}

static void init_empty_log(ELF_LOGFILE_STATE *log, const char *name, DWORD max_size, DWORD retention)
{
    DWORD clamped = max_size;
    if (clamped < ELF_MIN_LOG_SIZE) {
        clamped = ELF_DEFAULT_LOG_SIZE;
    }
    if (clamped > ELF_DEFAULT_LOG_SIZE) {
        clamped = ELF_DEFAULT_LOG_SIZE;
    }
    clamped &= ~3U;

    elf_memset(log->buffer, 0, ELF_DEFAULT_LOG_SIZE);
    log->in_use = TRUE;
    elf_strncpy_z(log->name, name, ELF_MAX_NAME_LEN);
    log->flags = 0U;
    log->config_max_size = clamped;
    log->actual_max_size = clamped;
    log->current_record_number = 1U;
    log->oldest_record_number = 0U;
    log->retention = retention;
    log->begin_record = FILEHEADERBUFSIZE;
    log->end_record = FILEHEADERBUFSIZE;
    log->generation++;

    sync_log_header(log);
    write_eof_record(log);
}

/* ---- Initialization ---- */

static void ensure_init(void)
{
    if (g_initialized) {
        return;
    }
    elf_memset(g_logs, 0, (DWORD)sizeof(g_logs));
    elf_memset(g_handles, 0, (DWORD)sizeof(g_handles));
    elf_memset(g_scratch, 0, (DWORD)sizeof(g_scratch));

    /* NT 5.1 default logs from elfcommn.h */
    init_empty_log(&g_logs[0], "System", ELF_DEFAULT_LOG_SIZE, OVERWRITE_AS_NEEDED);
    init_empty_log(&g_logs[1], "Application", ELF_DEFAULT_LOG_SIZE, OVERWRITE_AS_NEEDED);
    init_empty_log(&g_logs[2], "Security", ELF_DEFAULT_LOG_SIZE, NEVER_OVERWRITE);

    g_next_handle_id = 1U;
    g_last_min_bytes_needed = 0U;
    g_last_bytes_read = 0U;
    g_last_records_read = 0U;
    g_last_error = STATUS_SUCCESS;
    g_initialized = TRUE;
}

/* ---- Header & Record validation (from file.c and operate.c) ---- */

WASM_EXPORT
BOOL ElfValidateLogHeader(const BYTE *buf, DWORD len)
{
    DWORD hdr_size;
    DWORD sig;
    DWORD major;
    DWORD minor;
    DWORD start_off;
    DWORD end_off;
    DWORD max_size;
    DWORD end_hdr_size;

    if (!buf || len < FILEHEADERBUFSIZE) {
        return FALSE;
    }
    hdr_size     = read_u32_le(buf + 0);
    sig          = read_u32_le(buf + 4);
    major        = read_u32_le(buf + 8);
    minor        = read_u32_le(buf + 12);
    start_off    = read_u32_le(buf + 16);
    end_off      = read_u32_le(buf + 20);
    max_size     = read_u32_le(buf + 32);
    end_hdr_size = read_u32_le(buf + 44);

    if (hdr_size != FILEHEADERBUFSIZE || end_hdr_size != FILEHEADERBUFSIZE) {
        return FALSE;
    }
    if (sig != ELF_LOG_FILE_SIGNATURE) {
        return FALSE;
    }
    if (major != ELF_VERSION_MAJOR || minor != ELF_VERSION_MINOR) {
        return FALSE;
    }
    if (max_size < FILEHEADERBUFSIZE + ELFEOFRECORDSIZE || (max_size & 3U) != 0U) {
        return FALSE;
    }
    if (len < max_size) {
        return FALSE;
    }
    if (start_off < FILEHEADERBUFSIZE || start_off >= max_size || (start_off & 3U) != 0U) {
        return FALSE;
    }
    if (end_off < FILEHEADERBUFSIZE || end_off >= max_size || (end_off & 3U) != 0U) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
BOOL ElfValidateEofRecord(const BYTE *buf, DWORD len)
{
    DWORD rec_beg;
    DWORD rec_end;

    if (!buf || len < ELFEOFRECORDSIZE) {
        return FALSE;
    }
    rec_beg = read_u32_le(buf + 0);
    rec_end = read_u32_le(buf + 36);
    if (rec_beg != ELFEOFRECORDSIZE || rec_end != ELFEOFRECORDSIZE) {
        return FALSE;
    }
    if (elf_memcmp(buf, &g_eof_template, ELFEOFUNIQUEPART) != 0) {
        return FALSE;
    }
    return TRUE;
}

/*
 * Validates a standalone packed EVENTLOGRECORD buffer:
 *  - Length >= 60 (56 fixed header + 4 trailing mirrored Length)
 *  - Length multiple of 4 and <= buf_len
 *  - Reserved == ELF_LOG_FILE_SIGNATURE (0x654C664C)
 *  - Trailing mirrored Length == leading Length
 *  - StringOffset, UserSidOffset, DataOffset within bounds
 */
WASM_EXPORT
BOOL ElfValidateRecord(const BYTE *buf, DWORD buf_len)
{
    DWORD rec_len;
    DWORD reserved;
    DWORD end_len;
    DWORD str_off;
    DWORD sid_len;
    DWORD sid_off;
    DWORD data_len;
    DWORD data_off;

    if (!buf || buf_len < (EVENTLOGRECORDSIZE + 4U)) {
        return FALSE;
    }
    rec_len = read_u32_le(buf + 0);
    if (rec_len < (EVENTLOGRECORDSIZE + 4U) || (rec_len & 3U) != 0U || rec_len > buf_len) {
        return FALSE;
    }
    reserved = read_u32_le(buf + 4);
    if (reserved != ELF_LOG_FILE_SIGNATURE) {
        return FALSE;
    }
    end_len = read_u32_le(buf + rec_len - 4U);
    if (end_len != rec_len) {
        return FALSE;
    }
    str_off  = read_u32_le(buf + 36);
    sid_len  = read_u32_le(buf + 40);
    sid_off  = read_u32_le(buf + 44);
    data_len = read_u32_le(buf + 48);
    data_off = read_u32_le(buf + 52);

    if (str_off < EVENTLOGRECORDSIZE || str_off > rec_len - 4U) {
        return FALSE;
    }
    if (sid_off < EVENTLOGRECORDSIZE || sid_off > rec_len - 4U || sid_len > (rec_len - 4U - sid_off)) {
        return FALSE;
    }
    if (data_off < EVENTLOGRECORDSIZE || data_off > rec_len - 4U || data_len > (rec_len - 4U - data_off)) {
        return FALSE;
    }
    return TRUE;
}

/*
 * Validates a record position inside a log's ring buffer, matching NT 5.1
 * operate.c:IsPositionWithinRange + ValidFilePos.
 */
static BOOL is_position_within_range(const ELF_LOGFILE_STATE *log, DWORD pos)
{
    if (pos < FILEHEADERBUFSIZE || pos >= log->actual_max_size) {
        return FALSE;
    }
    if (log->begin_record < log->end_record) {
        return (pos >= log->begin_record && pos <= log->end_record) ? TRUE : FALSE;
    }
    if (log->begin_record > log->end_record) {
        return (pos >= log->begin_record || pos <= log->end_record) ? TRUE : FALSE;
    }
    /* Empty log: only EOF offset is valid */
    return (pos == log->begin_record) ? TRUE : FALSE;
}

static BOOL valid_file_pos(const ELF_LOGFILE_STATE *log, DWORD pos, BOOL check_range)
{
    DWORD rec_len;
    DWORD end_off;
    DWORD end_len;
    DWORD reserved;
    BYTE  hdr_bytes[ELFEOFUNIQUEPART];

    if (check_range && !is_position_within_range(log, pos)) {
        return FALSE;
    }
    if (pos < FILEHEADERBUFSIZE || pos >= log->actual_max_size || (pos & 3U) != 0U) {
        return FALSE;
    }
    rec_len = ring_read_u32(log, pos);
    if ((rec_len & 3U) != 0U) {
        return FALSE;
    }
    if (rec_len == ELFEOFRECORDSIZE) {
        ring_read_bytes(log, pos, hdr_bytes, ELFEOFUNIQUEPART);
        end_off = ring_wrap_offset(log, pos + rec_len - 4U);
        end_len = ring_read_u32(log, end_off);
        if (end_len == ELFEOFRECORDSIZE && elf_memcmp(hdr_bytes, &g_eof_template, ELFEOFUNIQUEPART) == 0) {
            return TRUE;
        }
        return FALSE;
    }
    if (rec_len < EVENTLOGRECORDSIZE + 4U || rec_len > (log->actual_max_size - FILEHEADERBUFSIZE)) {
        return FALSE;
    }
    reserved = ring_read_u32(log, ring_wrap_offset(log, pos + 4U));
    if (reserved != ELF_LOG_FILE_SIGNATURE) {
        return FALSE;
    }
    end_off = ring_wrap_offset(log, pos + rec_len - 4U);
    end_len = ring_read_u32(log, end_off);
    return (end_len == rec_len) ? TRUE : FALSE;
}

/*
 * Computes free bytes available between end_record and begin_record.
 * Mirrors NT 5.1 operate.c:PerformWriteRequest free-space calculation.
 */
static DWORD get_space_avail(const ELF_LOGFILE_STATE *log)
{
    DWORD data_size = log->actual_max_size - FILEHEADERBUFSIZE;
    if (log->oldest_record_number == 0U) {
        return data_size;
    }
    if (log->end_record >= log->begin_record) {
        return data_size - (log->end_record - log->begin_record);
    }
    return log->begin_record - log->end_record;
}

/*
 * Advances curr_pos forwards or backwards in the ring buffer.
 * Mirrors NT 5.1 operate.c:NextRecordPosition, handling EOF wrapping
 * and ELF_SKIP_DWORD tail padding.
 */
static DWORD next_record_position(const ELF_LOGFILE_STATE *log, DWORD curr_pos, DWORD curr_len, DWORD read_flags)
{
    DWORD new_pos;
    DWORD len;

    if (read_flags & EVENTLOG_FORWARDS_READ) {
        if (curr_len == ELFEOFRECORDSIZE) {
            return log->begin_record;
        }
        new_pos = ring_wrap_offset(log, curr_pos + curr_len);
        if (ring_read_u32(log, new_pos) == ELF_SKIP_DWORD) {
            new_pos = FILEHEADERBUFSIZE;
        }
        return new_pos;
    } else {
        if (curr_pos == log->begin_record) {
            return log->end_record;
        }
        if (curr_pos == FILEHEADERBUFSIZE) {
            DWORD scan = log->actual_max_size - 4U;
            while (scan >= FILEHEADERBUFSIZE && ring_read_u32(log, scan) == ELF_SKIP_DWORD) {
                scan -= 4U;
            }
            if (scan < FILEHEADERBUFSIZE) {
                return 0U;
            }
            curr_pos = scan + 4U;
        }
        len = ring_read_u32(log, curr_pos - 4U);
        if (len < ELFEOFRECORDSIZE || (len & 3U) != 0U || len > (log->actual_max_size - FILEHEADERBUFSIZE)) {
            return 0U;
        }
        if (curr_pos >= FILEHEADERBUFSIZE + len) {
            new_pos = curr_pos - len;
        } else {
            new_pos = log->actual_max_size - ((FILEHEADERBUFSIZE + len) - curr_pos);
        }
        return new_pos;
    }
}

/* ---- Record packing & unpacking ---- */

/*
 * Packs an EVENTLOGRECORD into dst (little-endian) with exact NT 5.1 layout:
 *   [EVENTLOGRECORD (56 bytes)]
 *   [SourceName UTF-16LE + NUL]
 *   [ComputerName UTF-16LE + NUL]
 *   [UserSid (if user_sid_len > 0)]
 *   [Strings (concatenated UTF-16LE + NUL, num_strings entries separated by '\0')]
 *   [Data (data_len bytes)]
 *   [0..3 pad bytes for DWORD alignment]
 *   [Trailing mirrored Length (4 bytes)]
 *
 * Returns total packed byte length, or 0 if dst_cap is insufficient.
 */
WASM_EXPORT
DWORD ElfPackRecord(
    BYTE *dst,
    DWORD dst_cap,
    DWORD record_number,
    DWORD time_generated,
    DWORD time_written,
    DWORD event_id,
    WORD  event_type,
    WORD  event_category,
    WORD  reserved_flags,
    DWORD closing_record_number,
    const char *source_name,
    const char *computer_name,
    const BYTE *user_sid,
    DWORD user_sid_len,
    const char *strings_ascii,
    WORD  num_strings,
    const BYTE *data,
    DWORD data_len
)
{
    DWORD src_len = elf_strlen(source_name);
    DWORD comp_len = elf_strlen(computer_name);
    DWORD src_bytes = (src_len + 1U) * 2U;
    DWORD comp_bytes = (comp_len + 1U) * 2U;
    DWORD str_bytes = 0U;
    DWORD off;
    DWORD sid_off;
    DWORD str_off;
    DWORD data_off;
    DWORD total_len;
    DWORD i;
    WORD  s_idx;
    const char *sp;

    if (!dst) {
        return 0U;
    }

    /* Measure concatenated NUL-terminated ANSI strings widened to UTF-16LE */
    if (num_strings > 0U && strings_ascii) {
        sp = strings_ascii;
        for (s_idx = 0; s_idx < num_strings; s_idx++) {
            DWORD sl = elf_strlen(sp);
            str_bytes += (sl + 1U) * 2U;
            sp += sl + 1U;
        }
    }

    off = EVENTLOGRECORDSIZE + src_bytes + comp_bytes;
    sid_off = off;
    off += user_sid_len;
    str_off = off;
    off += str_bytes;
    data_off = off;
    off += data_len;
    total_len = align4(off + 4U);

    if (total_len > dst_cap) {
        return 0U;
    }

    elf_memset(dst, 0, total_len);

    /* Write fixed 56-byte header */
    write_u32_le(dst + 0,  total_len);
    write_u32_le(dst + 4,  ELF_LOG_FILE_SIGNATURE);
    write_u32_le(dst + 8,  record_number);
    write_u32_le(dst + 12, time_generated);
    write_u32_le(dst + 16, time_written);
    write_u32_le(dst + 20, event_id);
    write_u16_le(dst + 24, event_type);
    write_u16_le(dst + 26, num_strings);
    write_u16_le(dst + 28, event_category);
    write_u16_le(dst + 30, reserved_flags);
    write_u32_le(dst + 32, closing_record_number);
    write_u32_le(dst + 36, str_off);
    write_u32_le(dst + 40, user_sid_len);
    write_u32_le(dst + 44, sid_off);
    write_u32_le(dst + 48, data_len);
    write_u32_le(dst + 52, data_off);

    off = EVENTLOGRECORDSIZE;
    for (i = 0; i < src_len; i++) {
        write_u16_le(dst + off, (WORD)(BYTE)source_name[i]);
        off += 2U;
    }
    write_u16_le(dst + off, 0U);
    off += 2U;

    for (i = 0; i < comp_len; i++) {
        write_u16_le(dst + off, (WORD)(BYTE)computer_name[i]);
        off += 2U;
    }
    write_u16_le(dst + off, 0U);
    off += 2U;

    if (user_sid_len > 0U && user_sid) {
        elf_memcpy(dst + sid_off, user_sid, user_sid_len);
    }

    if (num_strings > 0U && strings_ascii) {
        DWORD wpos = str_off;
        sp = strings_ascii;
        for (s_idx = 0; s_idx < num_strings; s_idx++) {
            DWORD sl = elf_strlen(sp);
            for (i = 0; i < sl; i++) {
                write_u16_le(dst + wpos, (WORD)(BYTE)sp[i]);
                wpos += 2U;
            }
            write_u16_le(dst + wpos, 0U);
            wpos += 2U;
            sp += sl + 1U;
        }
    }

    if (data_len > 0U && data) {
        elf_memcpy(dst + data_off, data, data_len);
    }

    /* Trailing mirrored Length */
    write_u32_le(dst + total_len - 4U, total_len);
    return total_len;
}

/*
 * Unpacks the fixed header fields of a validated EVENTLOGRECORD into
 * caller-provided u32 array (16 elements matching EVENTLOGRECORD fields).
 * Returns TRUE if valid, FALSE otherwise.
 */
WASM_EXPORT
BOOL ElfUnpackRecordHeader(const BYTE *buf, DWORD buf_len, DWORD *out_fields16)
{
    if (!out_fields16 || !ElfValidateRecord(buf, buf_len)) {
        return FALSE;
    }
    out_fields16[0]  = read_u32_le(buf + 0);   /* Length */
    out_fields16[1]  = read_u32_le(buf + 4);   /* Reserved */
    out_fields16[2]  = read_u32_le(buf + 8);   /* RecordNumber */
    out_fields16[3]  = read_u32_le(buf + 12);  /* TimeGenerated */
    out_fields16[4]  = read_u32_le(buf + 16);  /* TimeWritten */
    out_fields16[5]  = read_u32_le(buf + 20);  /* EventID */
    out_fields16[6]  = read_u16_le(buf + 24);  /* EventType */
    out_fields16[7]  = read_u16_le(buf + 26);  /* NumStrings */
    out_fields16[8]  = read_u16_le(buf + 28);  /* EventCategory */
    out_fields16[9]  = read_u16_le(buf + 30);  /* ReservedFlags */
    out_fields16[10] = read_u32_le(buf + 32);  /* ClosingRecordNumber */
    out_fields16[11] = read_u32_le(buf + 36);  /* StringOffset */
    out_fields16[12] = read_u32_le(buf + 40);  /* UserSidLength */
    out_fields16[13] = read_u32_le(buf + 44);  /* UserSidOffset */
    out_fields16[14] = read_u32_le(buf + 48);  /* DataLength */
    out_fields16[15] = read_u32_le(buf + 52);  /* DataOffset */
    return TRUE;
}

/* ---- Handle helpers ---- */

static INT find_or_create_log(const char *name, BOOL create_if_missing)
{
    DWORD i;
    if (!name || name[0] == '\0') {
        return 1; /* Default to Application log, matching NT 5.1 behavior */
    }
    for (i = 0; i < ELF_MAX_LOG_FILES; i++) {
        if (g_logs[i].in_use && elf_stricmp(g_logs[i].name, name)) {
            return (INT)i;
        }
    }
    if (!create_if_missing) {
        return -1;
    }
    for (i = 0; i < ELF_MAX_LOG_FILES; i++) {
        if (!g_logs[i].in_use) {
            init_empty_log(&g_logs[i], name, ELF_DEFAULT_LOG_SIZE, OVERWRITE_AS_NEEDED);
            return (INT)i;
        }
    }
    return -1;
}

static ELF_HANDLE_STATE *lookup_handle(DWORD handle)
{
    DWORD i;
    if (handle == 0U) {
        return NULL;
    }
    for (i = 0; i < ELF_MAX_HANDLES; i++) {
        if (g_handles[i].in_use &&
            g_handles[i].signature == ELF_CONTEXTHANDLE_SIGN &&
            g_handles[i].handle_id == handle) {
            return &g_handles[i];
        }
    }
    return NULL;
}

/* ---- Core Event Log Service API ---- */

WASM_EXPORT
DWORD OpenEventLog(const char *log_name)
{
    INT log_idx;
    DWORD i;
    DWORD access;

    ensure_init();
    log_idx = find_or_create_log(log_name, TRUE);
    if (log_idx < 0) {
        g_last_error = (DWORD)STATUS_INSUFFICIENT_RESOURCES;
        return 0U;
    }
    access = ELF_LOGFILE_DEFAULT_ACCESS;

    for (i = 0; i < ELF_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            DWORD id = g_next_handle_id++;
            if (id == 0U) {
                id = g_next_handle_id++;
            }
            g_handles[i].in_use = TRUE;
            g_handles[i].signature = ELF_CONTEXTHANDLE_SIGN;
            g_handles[i].handle_id = id;
            g_handles[i].log_index = (DWORD)log_idx;
            g_handles[i].granted_access = access;
            g_handles[i].flags = 0U;
            g_handles[i].last_seek_pos = 0U;
            g_handles[i].last_seek_record = 0U;
            g_handles[i].generation = g_logs[log_idx].generation;
            elf_strncpy_z(g_handles[i].source_name, g_logs[log_idx].name, ELF_MAX_NAME_LEN);
            g_last_error = STATUS_SUCCESS;
            return id;
        }
    }
    g_last_error = (DWORD)STATUS_INSUFFICIENT_RESOURCES;
    return 0U;
}

WASM_EXPORT
DWORD RegisterEventSource(const char *log_name, const char *source_name)
{
    DWORD h = OpenEventLog(log_name);
    ELF_HANDLE_STATE *hs;
    if (h == 0U) {
        return 0U;
    }
    hs = lookup_handle(h);
    if (hs && source_name && source_name[0] != '\0') {
        elf_strncpy_z(hs->source_name, source_name, ELF_MAX_NAME_LEN);
    }
    return h;
}

WASM_EXPORT
BOOL CloseEventLog(DWORD handle)
{
    ELF_HANDLE_STATE *hs;
    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    elf_memset(hs, 0, (DWORD)sizeof(*hs));
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL ClearEventLog(DWORD handle)
{
    ELF_HANDLE_STATE *hs;
    ELF_LOGFILE_STATE *log;

    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    if (!(hs->granted_access & ELF_LOGFILE_CLEAR)) {
        g_last_error = (DWORD)STATUS_ACCESS_DENIED;
        return FALSE;
    }
    log = &g_logs[hs->log_index];
    init_empty_log(log, log->name, log->config_max_size, log->retention);
    hs->last_seek_pos = 0U;
    hs->last_seek_record = 0U;
    hs->generation = log->generation;
    hs->flags &= ~ELF_LOG_HANDLE_INVALID_FOR_READ;
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL GetNumberOfEventLogRecords(DWORD handle, DWORD *out_count)
{
    ELF_HANDLE_STATE *hs;
    ELF_LOGFILE_STATE *log;

    ensure_init();
    if (!out_count) {
        g_last_error = (DWORD)STATUS_INVALID_PARAMETER;
        return FALSE;
    }
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    if (!(hs->granted_access & ELF_LOGFILE_READ)) {
        g_last_error = (DWORD)STATUS_ACCESS_DENIED;
        return FALSE;
    }
    log = &g_logs[hs->log_index];
    if (log->oldest_record_number == 0U) {
        *out_count = 0U;
    } else {
        *out_count = log->current_record_number - log->oldest_record_number;
    }
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL GetOldestEventLogRecord(DWORD handle, DWORD *out_oldest)
{
    ELF_HANDLE_STATE *hs;
    ELF_LOGFILE_STATE *log;

    ensure_init();
    if (!out_oldest) {
        g_last_error = (DWORD)STATUS_INVALID_PARAMETER;
        return FALSE;
    }
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    if (!(hs->granted_access & ELF_LOGFILE_READ)) {
        g_last_error = (DWORD)STATUS_ACCESS_DENIED;
        return FALSE;
    }
    log = &g_logs[hs->log_index];
    *out_oldest = log->oldest_record_number;
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL ElfConfigureLog(DWORD handle, DWORD max_size, DWORD retention)
{
    ELF_HANDLE_STATE *hs;
    ELF_LOGFILE_STATE *log;

    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    log = &g_logs[hs->log_index];
    log->retention = retention;
    if (max_size >= ELF_MIN_LOG_SIZE && max_size <= ELF_DEFAULT_LOG_SIZE) {
        DWORD aligned = max_size & ~3U;
        log->config_max_size = aligned;
        if (log->oldest_record_number == 0U) {
            init_empty_log(log, log->name, aligned, retention);
            hs->generation = log->generation;
        }
    }
    sync_log_header(log);
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

/*
 * Writes a pre-packed record into a log's ring buffer following NT 5.1
 * operate.c:PerformWriteRequest overwrite and wrap rules.
 */
static NTSTATUS write_record_internal(
    ELF_LOGFILE_STATE *log,
    const BYTE *record_buf,
    DWORD rec_len,
    DWORD now_time,
    DWORD request_flags
)
{
    DWORD space_needed = rec_len + ELFEOFRECORDSIZE;
    DWORD data_size = log->actual_max_size - FILEHEADERBUFSIZE;
    DWORD space_avail;
    DWORD earliest_time;

    if (space_needed > data_size) {
        return STATUS_INVALID_PARAMETER;
    }

    if (log->retention == OVERWRITE_AS_NEEDED || log->retention == NEVER_OVERWRITE) {
        earliest_time = 0U;
    } else {
        earliest_time = (now_time > log->retention) ? (now_time - log->retention) : 0U;
    }

    space_avail = get_space_avail(log);

    /* Ensure space by overwriting oldest records if retention policy allows */
    while (space_needed > space_avail && log->oldest_record_number != 0U) {
        DWORD oldest_len;
        DWORD oldest_time;
        BOOL can_overwrite = FALSE;

        oldest_len = ring_read_u32(log, log->begin_record);
        oldest_time = ring_read_u32(log, ring_wrap_offset(log, log->begin_record + 16U));

        if (log->retention == OVERWRITE_AS_NEEDED) {
            can_overwrite = TRUE;
        } else if (log->retention != NEVER_OVERWRITE) {
            if (oldest_time < earliest_time || (request_flags & ELF_FORCE_OVERWRITE)) {
                can_overwrite = TRUE;
            }
        } else if (request_flags & ELF_FORCE_OVERWRITE) {
            can_overwrite = TRUE;
        }

        if (!can_overwrite) {
            log->flags |= ELF_LOGFILE_LOGFULL_WRITTEN;
            sync_log_header(log);
            return STATUS_LOG_FILE_FULL;
        }

        if (oldest_len < EVENTLOGRECORDSIZE + 4U || (oldest_len & 3U) != 0U) {
            return STATUS_EVENTLOG_FILE_CORRUPT;
        }

        log->begin_record = ring_wrap_offset(log, log->begin_record + oldest_len);
        /* Skip any ELF_SKIP_DWORD fill left at tail when a previous write wrapped */
        if (ring_read_u32(log, log->begin_record) == ELF_SKIP_DWORD) {
            log->begin_record = FILEHEADERBUFSIZE;
        }
        log->oldest_record_number++;
        if (log->oldest_record_number >= log->current_record_number) {
            log->oldest_record_number = 0U;
            log->begin_record = log->end_record;
        }
        log->flags |= ELF_LOGFILE_HEADER_WRAP;
        space_avail = get_space_avail(log);
    }

    if (space_needed > space_avail) {
        log->flags |= ELF_LOGFILE_LOGFULL_WRITTEN;
        sync_log_header(log);
        return STATUS_LOG_FILE_FULL;
    }

    /* Check if tail before physical EOF is too small to hold record cleanly */
    if (log->end_record >= log->begin_record &&
        (log->actual_max_size - log->end_record) < ELFEOFRECORDSIZE) {
        DWORD fill_off = log->end_record;
        while (fill_off + 4U <= log->actual_max_size) {
            ring_write_u32(log, fill_off, ELF_SKIP_DWORD);
            fill_off += 4U;
        }
        log->end_record = FILEHEADERBUFSIZE;
        log->flags |= ELF_LOGFILE_HEADER_WRAP;
    }

    /* Write record bytes into ring buffer (wraps seamlessly at actual_max_size) */
    if (log->end_record + rec_len > log->actual_max_size) {
        log->flags |= ELF_LOGFILE_HEADER_WRAP;
    }
    ring_write_bytes(log, log->end_record, record_buf, rec_len);
    log->end_record = ring_wrap_offset(log, log->end_record + rec_len);

    /* Commit record numbering and EOF sentinel */
    if (log->oldest_record_number == 0U) {
        log->oldest_record_number = log->current_record_number;
    }
    log->current_record_number++;
    log->flags |= ELF_LOGFILE_HEADER_DIRTY;

    write_eof_record(log);
    sync_log_header(log);
    return STATUS_SUCCESS;
}

WASM_EXPORT
BOOL ReportEvent(
    DWORD handle,
    WORD  event_type,
    WORD  event_category,
    DWORD event_id,
    DWORD timestamp,
    const char *source_name,
    const char *strings_ascii,
    WORD  num_strings,
    const BYTE *data,
    DWORD data_len,
    DWORD request_flags
)
{
    ELF_HANDLE_STATE *hs;
    ELF_LOGFILE_STATE *log;
    BYTE rec_buf[4096];
    DWORD rec_len;
    const char *src;
    NTSTATUS st;

    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    if (!(hs->granted_access & ELF_LOGFILE_WRITE)) {
        g_last_error = (DWORD)STATUS_ACCESS_DENIED;
        return FALSE;
    }
    log = &g_logs[hs->log_index];
    src = (source_name && source_name[0] != '\0') ? source_name : hs->source_name;

    rec_len = ElfPackRecord(
        rec_buf,
        (DWORD)sizeof(rec_buf),
        log->current_record_number,
        timestamp,
        timestamp,
        event_id,
        event_type,
        event_category,
        0U,
        0U,
        src,
        g_default_computer,
        NULL,
        0U,
        strings_ascii,
        num_strings,
        data,
        data_len
    );
    if (rec_len == 0U) {
        g_last_error = (DWORD)STATUS_BUFFER_TOO_SMALL;
        return FALSE;
    }

    st = write_record_internal(log, rec_buf, rec_len, timestamp, request_flags);
    g_last_error = (DWORD)st;
    return (st == STATUS_SUCCESS) ? TRUE : FALSE;
}

/*
 * Seeks to a specific record number within the log ring buffer.
 * Matches NT 5.1 operate.c:SeekToStartingRecord (forwards or backwards scan).
 */
static BOOL seek_to_record(const ELF_LOGFILE_STATE *log, DWORD target_rec, DWORD *out_pos)
{
    DWORD pos;
    DWORD steps;
    DWORD total;

    if (log->oldest_record_number == 0U) {
        return FALSE;
    }
    if (target_rec < log->oldest_record_number || target_rec >= log->current_record_number) {
        return FALSE;
    }
    total = log->current_record_number - log->oldest_record_number;
    pos = log->begin_record;
    for (steps = 0; steps < total; steps++) {
        DWORD rec_len;
        DWORD rec_num;
        if (!valid_file_pos(log, pos, TRUE)) {
            return FALSE;
        }
        rec_len = ring_read_u32(log, pos);
        if (rec_len == ELFEOFRECORDSIZE) {
            return FALSE;
        }
        rec_num = ring_read_u32(log, ring_wrap_offset(log, pos + 8U));
        if (rec_num == target_rec) {
            *out_pos = pos;
            return TRUE;
        }
        pos = next_record_position(log, pos, rec_len, EVENTLOG_FORWARDS_READ);
        if (pos == 0U) {
            return FALSE;
        }
    }
    return FALSE;
}

WASM_EXPORT
BOOL ReadEventLog(
    DWORD handle,
    DWORD read_flags,
    DWORD record_offset,
    BYTE *out_buf,
    DWORD out_buf_size,
    DWORD *out_bytes_read,
    DWORD *out_min_bytes_needed
)
{
    ELF_HANDLE_STATE *hs;
    ELF_LOGFILE_STATE *log;
    BOOL is_seek;
    BOOL is_seq;
    BOOL is_fwd;
    BOOL is_bwd;
    DWORD read_pos;
    DWORD bytes_written = 0U;
    DWORD records_read = 0U;
    DWORD last_rec_num = 0U;
    DWORD min_needed = 0U;

    ensure_init();
    g_last_bytes_read = 0U;
    g_last_records_read = 0U;
    g_last_min_bytes_needed = 0U;

    if (out_bytes_read) {
        *out_bytes_read = 0U;
    }
    if (out_min_bytes_needed) {
        *out_min_bytes_needed = 0U;
    }
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    if (!(hs->granted_access & ELF_LOGFILE_READ)) {
        g_last_error = (DWORD)STATUS_ACCESS_DENIED;
        return FALSE;
    }
    if (!out_buf && out_buf_size > 0U) {
        g_last_error = (DWORD)STATUS_INVALID_PARAMETER;
        return FALSE;
    }

    is_seek = (read_flags & EVENTLOG_SEEK_READ) != 0U;
    is_seq  = (read_flags & EVENTLOG_SEQUENTIAL_READ) != 0U;
    is_fwd  = (read_flags & EVENTLOG_FORWARDS_READ) != 0U;
    is_bwd  = (read_flags & EVENTLOG_BACKWARDS_READ) != 0U;

    if (is_seek == is_seq || is_fwd == is_bwd) {
        g_last_error = (DWORD)STATUS_INVALID_PARAMETER;
        return FALSE;
    }

    log = &g_logs[hs->log_index];
    if (hs->generation != log->generation) {
        g_last_error = (DWORD)STATUS_EVENTLOG_FILE_CHANGED;
        return FALSE;
    }
    if (log->oldest_record_number == 0U) {
        g_last_error = (DWORD)STATUS_END_OF_FILE;
        return FALSE;
    }

    /* Determine starting record position */
    if (is_seek) {
        if (!seek_to_record(log, record_offset, &read_pos)) {
            g_last_error = (DWORD)STATUS_INVALID_PARAMETER;
            return FALSE;
        }
    } else {
        if (hs->last_seek_record == 0U) {
            if (is_fwd) {
                read_pos = log->begin_record;
            } else {
                read_pos = next_record_position(log, log->end_record, ELFEOFRECORDSIZE, EVENTLOG_BACKWARDS_READ);
            }
        } else {
            /* If direction changed or previous record was overwritten, resync cleanly */
            DWORD prev_pos;
            if (!seek_to_record(log, hs->last_seek_record, &prev_pos)) {
                if (is_fwd) {
                    read_pos = log->begin_record;
                } else {
                    read_pos = next_record_position(log, log->end_record, ELFEOFRECORDSIZE, EVENTLOG_BACKWARDS_READ);
                }
            } else {
                DWORD prev_len = ring_read_u32(log, prev_pos);
                if (is_fwd) {
                    read_pos = next_record_position(log, prev_pos, prev_len, EVENTLOG_FORWARDS_READ);
                    if (read_pos == log->end_record) {
                        g_last_error = (DWORD)STATUS_END_OF_FILE;
                        return FALSE;
                    }
                } else {
                    if (prev_pos == log->begin_record) {
                        g_last_error = (DWORD)STATUS_END_OF_FILE;
                        return FALSE;
                    }
                    read_pos = next_record_position(log, prev_pos, prev_len, EVENTLOG_BACKWARDS_READ);
                }
            }
        }
    }

    /* Copy records into caller buffer until full or end-of-log reached */
    while (read_pos != 0U) {
        DWORD rec_len;
        DWORD rec_num;

        if (!valid_file_pos(log, read_pos, TRUE)) {
            if (records_read == 0U) {
                g_last_error = (DWORD)STATUS_EVENTLOG_FILE_CORRUPT;
                return FALSE;
            }
            break;
        }
        rec_len = ring_read_u32(log, read_pos);
        if (rec_len == ELFEOFRECORDSIZE) {
            break;
        }
        if (bytes_written + rec_len > out_buf_size) {
            if (records_read == 0U) {
                min_needed = rec_len;
                g_last_min_bytes_needed = min_needed;
                if (out_min_bytes_needed) {
                    *out_min_bytes_needed = min_needed;
                }
                g_last_error = (DWORD)STATUS_BUFFER_TOO_SMALL;
                return FALSE;
            }
            break;
        }

        ring_read_bytes(log, read_pos, out_buf + bytes_written, rec_len);
        rec_num = read_u32_le(out_buf + bytes_written + 8U);
        bytes_written += rec_len;
        records_read++;
        last_rec_num = rec_num;

        hs->last_seek_pos = read_pos;
        hs->last_seek_record = rec_num;
        if (is_fwd) {
            hs->flags |= ELF_LOG_HANDLE_LAST_READ_FORWARD;
        } else {
            hs->flags &= ~ELF_LOG_HANDLE_LAST_READ_FORWARD;
        }

        /* Stop at logical boundary */
        if (is_fwd) {
            DWORD next_pos = next_record_position(log, read_pos, rec_len, EVENTLOG_FORWARDS_READ);
            if (next_pos == log->end_record || next_pos == 0U) {
                break;
            }
            read_pos = next_pos;
        } else {
            if (read_pos == log->begin_record) {
                break;
            }
            read_pos = next_record_position(log, read_pos, rec_len, EVENTLOG_BACKWARDS_READ);
        }
    }

    (void)last_rec_num;
    g_last_bytes_read = bytes_written;
    g_last_records_read = records_read;
    if (out_bytes_read) {
        *out_bytes_read = bytes_written;
    }
    if (records_read == 0U) {
        g_last_error = (DWORD)STATUS_END_OF_FILE;
        return FALSE;
    }
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

/* ---- Inspection & buffer accessors for freestanding WASM callers ---- */

WASM_EXPORT
DWORD ElfGetLastError(void)
{
    return g_last_error;
}

WASM_EXPORT
DWORD ElfGetLastBytesRead(void)
{
    return g_last_bytes_read;
}

WASM_EXPORT
DWORD ElfGetLastRecordsRead(void)
{
    return g_last_records_read;
}

WASM_EXPORT
DWORD ElfGetLastMinBytesNeeded(void)
{
    return g_last_min_bytes_needed;
}

WASM_EXPORT
BYTE *ElfGetScratchPtr(void)
{
    ensure_init();
    return g_scratch;
}

WASM_EXPORT
DWORD ElfGetScratchSize(void)
{
    return ELF_SCRATCH_SIZE;
}

WASM_EXPORT
BYTE *ElfGetLogBufferPtr(DWORD handle)
{
    ELF_HANDLE_STATE *hs;
    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        return NULL;
    }
    return g_logs[hs->log_index].buffer;
}

WASM_EXPORT
DWORD ElfGetLogBufferSize(DWORD handle)
{
    ELF_HANDLE_STATE *hs;
    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        return 0U;
    }
    return g_logs[hs->log_index].actual_max_size;
}

WASM_EXPORT
DWORD ElfGetLogFlags(DWORD handle)
{
    ELF_HANDLE_STATE *hs;
    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        return 0U;
    }
    return g_logs[hs->log_index].flags;
}

WASM_EXPORT
BOOL ElfResetHandleCursor(DWORD handle)
{
    ELF_HANDLE_STATE *hs;
    ensure_init();
    hs = lookup_handle(handle);
    if (!hs) {
        g_last_error = (DWORD)STATUS_INVALID_HANDLE;
        return FALSE;
    }
    hs->last_seek_pos = 0U;
    hs->last_seek_record = 0U;
    g_last_error = STATUS_SUCCESS;
    return TRUE;
}

WASM_EXPORT
DWORD ElfGetSignature(void)
{
    return ELF_LOG_FILE_SIGNATURE;
}

WASM_EXPORT
DWORD ElfGetRecordSignature(void)
{
    return ELF_RECORD_SIGNATURE;
}

WASM_EXPORT
DWORD ElfGetHeaderSize(void)
{
    return FILEHEADERBUFSIZE;
}

WASM_EXPORT
DWORD ElfGetEofRecordSize(void)
{
    return ELFEOFRECORDSIZE;
}

WASM_EXPORT
DWORD ElfGetFixedRecordSize(void)
{
    return EVENTLOGRECORDSIZE;
}
