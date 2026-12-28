/*
 * NT 5.1 EventLog Service (eventlog/server) standalone freestanding C port.
 *
 * Source references in NT 5.1 XPSP1 tree:
 *   base/eventlog/elfcommn.h           (version numbers, module limits, handle flags)
 *   base/eventlog/server/elfcfg.h      (default max size, retention, guest access)
 *   base/eventlog/server/elfdef.h      (ELF_LOGFILE_HEADER, ELF_EOF_RECORD, ELFFILESIZE)
 *   base/eventlog/server/elfdata.c     (EOFRecord magic pattern)
 *   base/eventlog/server/config.c      (ProcessChange grow/shrink policy)
 *   base/eventlog/server/file.c        (ElfpOpenLogFile header validation)
 *   base/eventlog/server/operate.c     (ValidFilePos, IsPositionWithinRange,
 *                                       NextRecordPosition, ElfExtendFile,
 *                                       PerformWriteRequest retention/wrap math)
 *   base/eventlog/elfclnt/apistub.c    (ReadFlags validation)
 *   public/sdk/inc/ntelfapi.h          (EVENTLOGRECORD, EVENTLOG_* flags)
 *
 * ABI rules:
 *   - Exported functions use uint32_t / uint8_t only (no signext i8, no 64-bit ops).
 *   - No libc dependencies; all memory reads/writes use explicit little-endian byte ops.
 *   - Large scratch storage is static (keeps wasm stack usage tiny).
 */

#include <stdint.h>

/* base/eventlog/elfcommn.h */
#define ELF_VERSION_MAJOR               0x0001u
#define ELF_VERSION_MINOR               0x0001u
#define ELF_MAX_LOG_MODULES             256u

#define ELF_LOG_HANDLE_INVALID_FOR_READ 0x0001u
#define ELF_LOG_HANDLE_BACKUP_LOG       0x0002u
#define ELF_LOG_HANDLE_REMOTE_HANDLE    0x0004u
#define ELF_LOG_HANDLE_LAST_READ_FWD    0x0008u
#define ELF_LOG_HANDLE_GEN_ON_CLOSE     0x0010u

/* base/eventlog/server/elfcfg.h */
#define ELF_DEFAULT_MAX_FILE_SIZE       (512u * 1024u)
#define ELF_DEFAULT_RETENTION_PERIOD    (1u * 24u * 3600u)
#define ELF_DEFAULT_AUTOBACKUP          0u
#define ELF_GUEST_ACCESS_UNRESTRICTED   0u
#define ELF_GUEST_ACCESS_RESTRICTED     1u
#define ELF_MAX_REG_KEY_INFO_SIZE       200u

/* base/eventlog/server/elfdef.h */
#define ELF_LOG_FILE_SIGNATURE          0x654c664cu /* ASCII "eLfL" */
#define ELF_RECORD_SIGNATURE            0x654c6652u /* ASCII "eLfR" */
#define ELF_CONTEXTHANDLE_SIGN          0x654c6648u /* ASCII "eLfH" */
#define ELF_DEFAULT_LOG_SIZE            65536u      /* 64 KiB growth unit */

#define FILEHEADERBUFSIZE               48u         /* sizeof(ELF_LOGFILE_HEADER) */
#define ELFEOFRECORDSIZE                40u         /* sizeof(ELF_EOF_RECORD) */
#define ELFEOFUNIQUEPART                20u         /* 5 * sizeof(ULONG) */
#define ELF_SKIP_DWORD                  (ELFEOFRECORDSIZE - 1u)
#define ELF_EVENTLOGRECORD_SIZE         56u         /* sizeof(EVENTLOGRECORD) */

#define ELF_LOGFILE_HEADER_DIRTY        0x0001u
#define ELF_LOGFILE_HEADER_WRAP         0x0002u
#define ELF_LOGFILE_LOGFULL_WRITTEN     0x0004u
#define ELF_LOGFILE_ARCHIVE_SET         0x0008u

#define ELF_LOGFILE_SECURITY            0x0000u
#define ELF_LOGFILE_SYSTEM              0x0001u
#define ELF_LOGFILE_APPLICATION         0x0002u

#define ELF_LOGFILE_READ                0x0001u
#define ELF_LOGFILE_WRITE               0x0002u
#define ELF_LOGFILE_CLEAR               0x0004u
#define ELF_LOGFILE_START               0x0008u
#define ELF_LOGFILE_STOP                0x000cu
#define ELF_LOGFILE_CONFIGURE           0x0010u
#define ELF_LOGFILE_BACKUP              0x0020u

#define ELF_FORCE_OVERWRITE             0x01u

/* base/eventlog/server/elfdata.c: EOFRecord magic fields */
#define ELF_EOF_ONE                     0x11111111u
#define ELF_EOF_TWO                     0x22222222u
#define ELF_EOF_THREE                   0x33333333u
#define ELF_EOF_FOUR                    0x44444444u

/* base/eventlog/server/operate.c */
#define OVERWRITE_AS_NEEDED             0x00000000u
#define NEVER_OVERWRITE                 0xffffffffu

/* public/sdk/inc/ntelfapi.h */
#define EVENTLOG_SEQUENTIAL_READ        0x0001u
#define EVENTLOG_SEEK_READ              0x0002u
#define EVENTLOG_FORWARDS_READ          0x0004u
#define EVENTLOG_BACKWARDS_READ         0x0008u

#define EVENTLOG_SUCCESS                0x0000u
#define EVENTLOG_ERROR_TYPE             0x0001u
#define EVENTLOG_WARNING_TYPE           0x0002u
#define EVENTLOG_INFORMATION_TYPE       0x0004u
#define EVENTLOG_AUDIT_SUCCESS          0x0008u
#define EVENTLOG_AUDIT_FAILURE          0x0010u

/* Header validation return codes (evtsvc_validate_header) */
#define EVTSVC_HDR_OK                   0u
#define EVTSVC_HDR_BAD_SIZE             1u
#define EVTSVC_HDR_BAD_SIGNATURE        2u
#define EVTSVC_HDR_BAD_VERSION          3u
#define EVTSVC_HDR_BAD_OFFSETS          4u
#define EVTSVC_HDR_BAD_ALIGN            5u
#define EVTSVC_HDR_NULL_PTR             6u

/* Config resize actions (evtsvc_eval_config_resize) */
#define EVTSVC_RESIZE_NONE              0u
#define EVTSVC_RESIZE_GROW              1u
#define EVTSVC_RESIZE_SHRINK_DEFERRED   2u

/* Static scratch buffer in linear memory (avoids stack pressure). */
#define EVTSVC_SCRATCH_SIZE             4096u
static uint8_t g_scratch[EVTSVC_SCRATCH_SIZE];

/* Export visibility helper for wasm-ld --export-dynamic. */
#define EVTSVC_EXPORT __attribute__((visibility("default")))

static uint32_t read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
}

static void zero_bytes(uint8_t *p, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static uint32_t get_eof_unique_byte(uint32_t idx) {
    uint32_t word_idx = idx >> 2;
    uint32_t shift = (idx & 3u) << 3;
    uint32_t word = 0u;
    if (word_idx == 0u) {
        word = ELFEOFRECORDSIZE;
    } else if (word_idx == 1u) {
        word = ELF_EOF_ONE;
    } else if (word_idx == 2u) {
        word = ELF_EOF_TWO;
    } else if (word_idx == 3u) {
        word = ELF_EOF_THREE;
    } else if (word_idx == 4u) {
        word = ELF_EOF_FOUR;
    }
    return (word >> shift) & 0xffu;
}

EVTSVC_EXPORT uint32_t evtsvc_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

EVTSVC_EXPORT uint32_t evtsvc_get_scratch_size(void) {
    return EVTSVC_SCRATCH_SIZE;
}

EVTSVC_EXPORT uint32_t evtsvc_get_default_max_size(void) {
    return ELF_DEFAULT_MAX_FILE_SIZE;
}

EVTSVC_EXPORT uint32_t evtsvc_get_default_retention(void) {
    return ELF_DEFAULT_RETENTION_PERIOD;
}

EVTSVC_EXPORT uint32_t evtsvc_get_header_size(void) {
    return FILEHEADERBUFSIZE;
}

EVTSVC_EXPORT uint32_t evtsvc_get_eof_size(void) {
    return ELFEOFRECORDSIZE;
}

EVTSVC_EXPORT uint32_t evtsvc_get_record_header_size(void) {
    return ELF_EVENTLOGRECORD_SIZE;
}

EVTSVC_EXPORT uint32_t evtsvc_get_file_signature(void) {
    return ELF_LOG_FILE_SIGNATURE;
}

/* ELFFILESIZE(x) from base/eventlog/server/elfdef.h */
EVTSVC_EXPORT uint32_t evtsvc_align_file_size(uint32_t requested) {
    uint32_t aligned = requested & 0xffff0000u;
    return aligned ? aligned : ELF_DEFAULT_LOG_SIZE;
}

/*
 * ElfExtendFile chunk calculation from base/eventlog/server/operate.c.
 * Returns how many bytes (granular to 64 KiB, capped at config_max) to grow.
 */
EVTSVC_EXPORT uint32_t evtsvc_calc_extend_size(
    uint32_t actual_max,
    uint32_t config_max,
    uint32_t space_needed,
    uint32_t space_avail
) {
    uint32_t delta;
    uint32_t grow;
    uint32_t headroom;

    if (config_max <= actual_max) {
        return 0u;
    }
    if (space_needed <= space_avail) {
        return 0u;
    }

    delta = space_needed - space_avail;
    grow = (delta & 0xffff0000u) + ELF_DEFAULT_LOG_SIZE;
    headroom = config_max - actual_max;
    if (grow > headroom) {
        grow = headroom;
    }
    return grow;
}

/*
 * ProcessChange grow/shrink policy from base/eventlog/server/config.c.
 * Logs can grow dynamically, while shrinking is deferred until next clear.
 */
EVTSVC_EXPORT uint32_t evtsvc_eval_config_resize(
    uint32_t curr_config_max,
    uint32_t requested_max
) {
    uint32_t target = evtsvc_align_file_size(requested_max);
    if (curr_config_max < target) {
        return EVTSVC_RESIZE_GROW;
    }
    if (curr_config_max > target) {
        return EVTSVC_RESIZE_SHRINK_DEFERRED;
    }
    return EVTSVC_RESIZE_NONE;
}

/*
 * Build a 48-byte ELF_LOGFILE_HEADER (base/eventlog/server/elfdef.h & file.c).
 */
EVTSVC_EXPORT uint32_t evtsvc_build_header(
    uint32_t out_ptr,
    uint32_t start_off,
    uint32_t end_off,
    uint32_t curr_rec,
    uint32_t oldest_rec,
    uint32_t max_size,
    uint32_t flags,
    uint32_t retention
) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    if (!p) {
        return 0u;
    }

    write_le32(p + 0u,  FILEHEADERBUFSIZE);      /* HeaderSize */
    write_le32(p + 4u,  ELF_LOG_FILE_SIGNATURE); /* Signature ("eLfL") */
    write_le32(p + 8u,  ELF_VERSION_MAJOR);      /* MajorVersion */
    write_le32(p + 12u, ELF_VERSION_MINOR);      /* MinorVersion */
    write_le32(p + 16u, start_off);              /* StartOffset */
    write_le32(p + 20u, end_off);                /* EndOffset */
    write_le32(p + 24u, curr_rec);               /* CurrentRecordNumber */
    write_le32(p + 28u, oldest_rec);             /* OldestRecordNumber */
    write_le32(p + 32u, max_size);               /* MaxSize */
    write_le32(p + 36u, flags);                  /* Flags */
    write_le32(p + 40u, retention);              /* Retention */
    write_le32(p + 44u, FILEHEADERBUFSIZE);      /* EndHeaderSize */
    return FILEHEADERBUFSIZE;
}

/*
 * Validate an ELF_LOGFILE_HEADER (base/eventlog/server/file.c).
 * If file_size is non-zero, also verifies StartOffset/EndOffset bounds and alignment.
 */
EVTSVC_EXPORT uint32_t evtsvc_validate_header(uint32_t hdr_ptr, uint32_t file_size) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)hdr_ptr;
    uint32_t hdr_size;
    uint32_t end_hdr_size;
    uint32_t sig;
    uint32_t maj;
    uint32_t min;
    uint32_t start_off;
    uint32_t end_off;

    if (!p) {
        return EVTSVC_HDR_NULL_PTR;
    }

    hdr_size = read_le32(p + 0u);
    sig = read_le32(p + 4u);
    maj = read_le32(p + 8u);
    min = read_le32(p + 12u);
    start_off = read_le32(p + 16u);
    end_off = read_le32(p + 20u);
    end_hdr_size = read_le32(p + 44u);

    if (hdr_size != FILEHEADERBUFSIZE || end_hdr_size != FILEHEADERBUFSIZE) {
        return EVTSVC_HDR_BAD_SIZE;
    }
    if (sig != ELF_LOG_FILE_SIGNATURE) {
        return EVTSVC_HDR_BAD_SIGNATURE;
    }
    if (maj != ELF_VERSION_MAJOR || min != ELF_VERSION_MINOR) {
        return EVTSVC_HDR_BAD_VERSION;
    }
    if ((start_off & 3u) != 0u || (end_off & 3u) != 0u) {
        return EVTSVC_HDR_BAD_ALIGN;
    }
    if (file_size != 0u) {
        if (file_size < FILEHEADERBUFSIZE + ELFEOFRECORDSIZE) {
            return EVTSVC_HDR_BAD_OFFSETS;
        }
        if (start_off < FILEHEADERBUFSIZE || start_off >= file_size) {
            return EVTSVC_HDR_BAD_OFFSETS;
        }
        if (end_off < FILEHEADERBUFSIZE || end_off >= file_size) {
            return EVTSVC_HDR_BAD_OFFSETS;
        }
    }

    return EVTSVC_HDR_OK;
}

EVTSVC_EXPORT uint32_t evtsvc_header_is_dirty(uint32_t hdr_ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)hdr_ptr;
    if (!p) {
        return 0u;
    }
    return (read_le32(p + 36u) & ELF_LOGFILE_HEADER_DIRTY) ? 1u : 0u;
}

EVTSVC_EXPORT uint32_t evtsvc_header_is_wrapped(uint32_t hdr_ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)hdr_ptr;
    if (!p) {
        return 0u;
    }
    return (read_le32(p + 36u) & ELF_LOGFILE_HEADER_WRAP) ? 1u : 0u;
}

/*
 * Build a 40-byte ELF_EOF_RECORD (base/eventlog/server/elfdata.c & elfdef.h).
 */
EVTSVC_EXPORT uint32_t evtsvc_build_eof_record(
    uint32_t out_ptr,
    uint32_t begin_rec,
    uint32_t end_rec,
    uint32_t curr_rec,
    uint32_t oldest_rec
) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    if (!p) {
        return 0u;
    }

    write_le32(p + 0u,  ELFEOFRECORDSIZE); /* RecordSizeBeginning */
    write_le32(p + 4u,  ELF_EOF_ONE);
    write_le32(p + 8u,  ELF_EOF_TWO);
    write_le32(p + 12u, ELF_EOF_THREE);
    write_le32(p + 16u, ELF_EOF_FOUR);
    write_le32(p + 20u, begin_rec);        /* BeginRecord */
    write_le32(p + 24u, end_rec);          /* EndRecord */
    write_le32(p + 28u, curr_rec);         /* CurrentRecordNumber */
    write_le32(p + 32u, oldest_rec);       /* OldestRecordNumber */
    write_le32(p + 36u, ELFEOFRECORDSIZE); /* RecordSizeEnd */
    return ELFEOFRECORDSIZE;
}

/*
 * Validate an unwrapped ELF_EOF_RECORD buffer.
 */
EVTSVC_EXPORT uint32_t evtsvc_validate_eof_record(uint32_t eof_ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)eof_ptr;
    if (!p) {
        return 0u;
    }
    if (read_le32(p + 0u) != ELFEOFRECORDSIZE ||
        read_le32(p + 4u) != ELF_EOF_ONE ||
        read_le32(p + 8u) != ELF_EOF_TWO ||
        read_le32(p + 12u) != ELF_EOF_THREE ||
        read_le32(p + 16u) != ELF_EOF_FOUR ||
        read_le32(p + 36u) != ELFEOFRECORDSIZE) {
        return 0u;
    }
    return 1u;
}

/*
 * Compare the 20-byte ELFEOFUNIQUEPART starting at pos_off inside a circular
 * log buffer of length file_size (wrapping at FILEHEADERBUFSIZE).
 * Matches ValidFilePos EOF check in base/eventlog/server/operate.c.
 */
EVTSVC_EXPORT uint32_t evtsvc_eof_matches_wrapped(
    uint32_t base_ptr,
    uint32_t file_size,
    uint32_t pos_off
) {
    const uint8_t *base = (const uint8_t *)(uintptr_t)base_ptr;
    uint32_t i;
    uint32_t cur;

    if (!base || file_size <= FILEHEADERBUFSIZE || pos_off < FILEHEADERBUFSIZE || pos_off >= file_size) {
        return 0u;
    }

    cur = pos_off;
    for (i = 0u; i < ELFEOFUNIQUEPART; i++) {
        if (base[cur] != (uint8_t)get_eof_unique_byte(i)) {
            return 0u;
        }
        cur++;
        if (cur >= file_size) {
            cur = FILEHEADERBUFSIZE;
        }
    }
    return 1u;
}

/*
 * Build a minimal valid EVENTLOGRECORD (public/sdk/inc/ntelfapi.h) with
 * DWORD-aligned total length, Reserved = ELF_LOG_FILE_SIGNATURE, and trailing
 * Length field. Returns total byte length (0 on invalid input).
 */
EVTSVC_EXPORT uint32_t evtsvc_build_event_record(
    uint32_t out_ptr,
    uint32_t rec_num,
    uint32_t time_gen,
    uint32_t time_written,
    uint32_t event_id,
    uint32_t event_type,
    uint32_t category,
    uint32_t payload_len
) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t raw_len;
    uint32_t total_len;

    if (!p) {
        return 0u;
    }
    /* Guard against 32-bit overflow when adding fixed header + trailing length + pad. */
    if (payload_len > (0xffff0000u - ELF_EVENTLOGRECORD_SIZE - 8u)) {
        return 0u;
    }

    raw_len = ELF_EVENTLOGRECORD_SIZE + payload_len + 4u;
    total_len = (raw_len + 3u) & ~3u;
    /* Ensure normal event records never share exact size with ELF_EOF_RECORD (40). */
    if (total_len < ELF_EVENTLOGRECORD_SIZE + 4u) {
        total_len = ELF_EVENTLOGRECORD_SIZE + 4u;
    }

    zero_bytes(p, total_len);
    write_le32(p + 0u,  total_len);              /* Length */
    write_le32(p + 4u,  ELF_LOG_FILE_SIGNATURE); /* Reserved */
    write_le32(p + 8u,  rec_num);                /* RecordNumber */
    write_le32(p + 12u, time_gen);               /* TimeGenerated */
    write_le32(p + 16u, time_written);           /* TimeWritten */
    write_le32(p + 20u, event_id);               /* EventID */
    write_le16(p + 24u, event_type);             /* EventType */
    write_le16(p + 26u, 0u);                     /* NumStrings */
    write_le16(p + 28u, category);               /* EventCategory */
    write_le16(p + 30u, 0u);                     /* ReservedFlags */
    write_le32(p + 32u, 0u);                     /* ClosingRecordNumber */
    write_le32(p + 36u, ELF_EVENTLOGRECORD_SIZE);/* StringOffset */
    write_le32(p + 40u, 0u);                     /* UserSidLength */
    write_le32(p + 44u, ELF_EVENTLOGRECORD_SIZE);/* UserSidOffset */
    write_le32(p + 48u, payload_len);            /* DataLength */
    write_le32(p + 52u, ELF_EVENTLOGRECORD_SIZE);/* DataOffset */
    write_le32(p + total_len - 4u, total_len);   /* Trailing Length */
    return total_len;
}

/*
 * IsPositionWithinRange from base/eventlog/server/operate.c.
 * Operates on byte offsets relative to BaseAddress.
 */
EVTSVC_EXPORT uint32_t evtsvc_is_pos_in_range(
    uint32_t pos_off,
    uint32_t begin_off,
    uint32_t end_off,
    uint32_t file_size
) {
    if (pos_off > file_size) {
        return 0u;
    }
    if (end_off > begin_off) {
        return (pos_off >= begin_off && pos_off <= end_off) ? 1u : 0u;
    }
    if (end_off < begin_off) {
        return (pos_off >= begin_off || pos_off <= end_off) ? 1u : 0u;
    }
    return 0u;
}

/*
 * ValidFilePos from base/eventlog/server/operate.c (offset-based, bounds-safe).
 * Returns 1 if pos_off points to a valid EVENTLOGRECORD or ELF_EOF_RECORD.
 */
EVTSVC_EXPORT uint32_t evtsvc_validate_record_pos(
    uint32_t base_ptr,
    uint32_t file_size,
    uint32_t pos_off,
    uint32_t begin_off,
    uint32_t end_off,
    uint32_t check_range
) {
    const uint8_t *base = (const uint8_t *)(uintptr_t)base_ptr;
    uint32_t rec_len;
    uint32_t reserved;
    uint32_t end_len_off;
    uint32_t end_len;
    uint32_t data_span;

    if (!base || file_size <= FILEHEADERBUFSIZE + 4u) {
        return 0u;
    }
    if (pos_off < FILEHEADERBUFSIZE || pos_off + 4u > file_size) {
        return 0u;
    }
    if (check_range && !evtsvc_is_pos_in_range(pos_off, begin_off, end_off, file_size)) {
        return 0u;
    }

    rec_len = read_le32(base + pos_off);
    if ((rec_len & 3u) != 0u || rec_len < ELFEOFRECORDSIZE) {
        return 0u;
    }

    data_span = file_size - FILEHEADERBUFSIZE;
    if (rec_len > data_span) {
        return 0u;
    }

    /* Compute offset of trailing Length DWORD, wrapping past file_size to header end. */
    end_len_off = pos_off + rec_len - 4u;
    if (end_len_off >= file_size) {
        end_len_off = FILEHEADERBUFSIZE + (end_len_off - file_size);
    }
    if (end_len_off + 4u > file_size) {
        return 0u;
    }

    end_len = read_le32(base + end_len_off);
    if (rec_len == end_len && rec_len == ELFEOFRECORDSIZE) {
        return evtsvc_eof_matches_wrapped(base_ptr, file_size, pos_off);
    }

    if (rec_len < ELF_EVENTLOGRECORD_SIZE || rec_len != end_len) {
        return 0u;
    }
    if (pos_off + 8u > file_size) {
        return 0u;
    }
    reserved = read_le32(base + pos_off + 4u);
    if (reserved != ELF_LOG_FILE_SIGNATURE) {
        return 0u;
    }

    return 1u;
}

/*
 * NextRecordPosition from base/eventlog/server/operate.c (offset-based).
 * Returns next byte offset, or 0xffffffff on invalid record length/bounds.
 */
EVTSVC_EXPORT uint32_t evtsvc_next_record_pos(
    uint32_t base_ptr,
    uint32_t file_size,
    uint32_t read_flags,
    uint32_t curr_off,
    uint32_t curr_len,
    uint32_t begin_off,
    uint32_t end_off
) {
    const uint8_t *base = (const uint8_t *)(uintptr_t)base_ptr;
    uint32_t new_off;
    uint32_t back_off;
    uint32_t len;

    if (!base || file_size <= FILEHEADERBUFSIZE + 4u) {
        return 0xffffffffu;
    }

    if (read_flags & EVENTLOG_FORWARDS_READ) {
        if (curr_len == ELFEOFRECORDSIZE) {
            return begin_off;
        }
        if (curr_len > file_size) {
            return 0xffffffffu;
        }
        new_off = curr_off + curr_len;
        if (new_off >= file_size) {
            new_off = FILEHEADERBUFSIZE + (new_off - file_size);
        }
        if (new_off + 4u > file_size) {
            return 0xffffffffu;
        }
        if (read_le32(base + new_off) == ELF_SKIP_DWORD) {
            new_off = FILEHEADERBUFSIZE;
        }
        return new_off;
    }

    if (!(read_flags & EVENTLOG_BACKWARDS_READ)) {
        return 0xffffffffu;
    }

    if (curr_off == begin_off) {
        return end_off;
    }

    back_off = curr_off;
    if (back_off == FILEHEADERBUFSIZE) {
        back_off = file_size;
        while (back_off >= FILEHEADERBUFSIZE + 4u) {
            back_off -= 4u;
            if (read_le32(base + back_off) != ELF_SKIP_DWORD) {
                back_off += 4u;
                break;
            }
        }
    }

    if (back_off < FILEHEADERBUFSIZE + 4u || back_off > file_size) {
        return 0xffffffffu;
    }

    len = read_le32(base + back_off - 4u);
    if (len < ELFEOFRECORDSIZE || len > (file_size - FILEHEADERBUFSIZE)) {
        return 0xffffffffu;
    }

    if (back_off - FILEHEADERBUFSIZE >= len) {
        new_off = back_off - len;
    } else {
        new_off = file_size - (len - (back_off - FILEHEADERBUFSIZE));
    }
    return new_off;
}

/*
 * Retention / overwrite decision from PerformWriteRequest in operate.c.
 * Returns 1 if the oldest record may be overwritten, 0 if log-full applies.
 */
EVTSVC_EXPORT uint32_t evtsvc_can_overwrite(
    uint32_t retention,
    uint32_t record_time_written,
    uint32_t earliest_time,
    uint32_t force_overwrite
) {
    if (retention == OVERWRITE_AS_NEEDED) {
        return 1u;
    }
    if (retention != NEVER_OVERWRITE &&
        (record_time_written < earliest_time || (force_overwrite & ELF_FORCE_OVERWRITE) != 0u)) {
        return 1u;
    }
    return 0u;
}

/*
 * Calculate available space in the circular log buffer before wrapping or
 * colliding with BeginRecord. Mirrors PerformWriteRequest in operate.c.
 */
EVTSVC_EXPORT uint32_t evtsvc_calc_space_avail(
    uint32_t begin_off,
    uint32_t end_off,
    uint32_t actual_max_size,
    uint32_t flags
) {
    if (actual_max_size <= FILEHEADERBUFSIZE) {
        return 0u;
    }
    if (flags & ELF_LOGFILE_HEADER_WRAP) {
        if (begin_off >= end_off) {
            return begin_off - end_off;
        }
        return (actual_max_size - end_off) + (begin_off - FILEHEADERBUFSIZE);
    }
    if (actual_max_size >= end_off) {
        return actual_max_size - end_off;
    }
    return 0u;
}

/*
 * Validate ElfReadEventLog ReadFlags (base/eventlog/elfclnt/apistub.c).
 * Exactly one of SEQUENTIAL/SEEK and one of FORWARDS/BACKWARDS must be set.
 * Returns 1 if valid, 0 if invalid.
 */
EVTSVC_EXPORT uint32_t evtsvc_validate_read_flags(uint32_t read_flags) {
    uint32_t mode = read_flags & (EVENTLOG_SEQUENTIAL_READ | EVENTLOG_SEEK_READ);
    uint32_t dir = read_flags & (EVENTLOG_FORWARDS_READ | EVENTLOG_BACKWARDS_READ);

    if (mode != EVENTLOG_SEQUENTIAL_READ && mode != EVENTLOG_SEEK_READ) {
        return 0u;
    }
    if (dir != EVENTLOG_FORWARDS_READ && dir != EVENTLOG_BACKWARDS_READ) {
        return 0u;
    }
    return 1u;
}

/*
 * Active record count using NT 5.1 convention (oldest_rec == 0 means empty).
 */
EVTSVC_EXPORT uint32_t evtsvc_get_stats_record_count(uint32_t curr_rec, uint32_t oldest_rec) {
    if (oldest_rec == 0u || curr_rec <= oldest_rec) {
        return 0u;
    }
    return curr_rec - oldest_rec;
}
