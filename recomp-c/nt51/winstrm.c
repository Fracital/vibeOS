/*
 * winstrm.c - Windows XP SP1 Win32 STREAMS library (winstrm.dll)
 * Freestanding C->WASM port of core STREAMS validation, marshalling
 * sizing, ioctl classification, poll evaluation, and NTSTATUS->POSIX
 * error mapping helpers.
 *
 * Source references in NT 5.1 (XPSP1):
 *   net/streams/winstrm/common.h
 *   net/streams/winstrm/s_getmsg.c
 *   net/streams/winstrm/s_putmsg.c
 *   net/streams/winstrm/s_ioctl.c
 *   net/streams/winstrm/s_poll.c
 *   net/streams/winstrm/status.c
 *   net/streams/winstrm/openstrm.c
 *   net/inc/stropts.h
 *   net/inc/poll.h
 *   public/sdk/inc/ntddstrm.h
 *   public/internal/net/inc/sock_err.h
 *   public/sdk/inc/crt/errno.h
 *
 * ABI notes:
 *   All exported parameters and return values use uint32_t to avoid
 *   wasm signext i8 issues and 64-bit helper imports (__multi3).
 *   Large state lives in static arrays; explicit loops avoid emitting
 *   memcpy/memset imports.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * NTSTATUS codes referenced by net/streams/winstrm/status.c
 * (from public/sdk/inc/ntstatus.h)
 * ---------------------------------------------------------------------- */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_PENDING                  0x00000103u
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_NO_SUCH_DEVICE           0xC000000Eu
#define STATUS_ACCESS_DENIED            0xC0000022u
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009Au
#define STATUS_NETWORK_BUSY             0xC00000BFu
#define STATUS_INVALID_NETWORK_RESPONSE 0xC00000C3u

/* -------------------------------------------------------------------------
 * CRT errno codes (public/sdk/inc/crt/errno.h)
 * ---------------------------------------------------------------------- */
#define ERR_ENXIO                       6u
#define ERR_EAGAIN                      11u
#define ERR_EACCES                      13u
#define ERR_EBUSY                       16u
#define ERR_EINVAL                      22u
#define ERR_ENOSPC                      28u
#define ERR_ERANGE                      34u

/* -------------------------------------------------------------------------
 * STREAMS and socket errno codes (public/internal/net/inc/sock_err.h)
 * ---------------------------------------------------------------------- */
#define ERR_ENOMSG                      56u
#define ERR_ENOSTR                      74u
#define ERR_ENODATA                     75u
#define ERR_ETIME                       76u
#define ERR_ENOSR                       77u
#define ERR_EBADMSG                     89u
#define ERR_ENETDOWN                    113u
#define ERR_EBADIOCTL                   120u
#define ERR_ERESOURCE                   121u

/* -------------------------------------------------------------------------
 * Device IOCTL definitions (public/sdk/inc/ntddstrm.h, devioctl.h)
 * CTL_CODE(DeviceType, Function, Method, Access) =
 *   ((DeviceType) << 16) | ((Access) << 14) | ((Function) << 2) | (Method)
 * ---------------------------------------------------------------------- */
#define FILE_DEVICE_STREAMS             0x0000001Eu
#define METHOD_BUFFERED                 0u
#define FILE_ANY_ACCESS                 0u
#define FILE_READ_ACCESS                1u
#define FILE_WRITE_ACCESS               2u

#define STRM_CTL_CODE(fn, method, access) \
    (((FILE_DEVICE_STREAMS) << 16) | ((access) << 14) | ((fn) << 2) | (method))

#define IOCTL_STREAMS_GETMSG            STRM_CTL_CODE(0u,  METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_STREAMS_IOCTL             STRM_CTL_CODE(1u,  METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_STREAMS_POLL              STRM_CTL_CODE(2u,  METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_STREAMS_PUTMSG            STRM_CTL_CODE(3u,  METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_STREAMS_TDI_TEST          STRM_CTL_CODE(32u, METHOD_BUFFERED, FILE_ANY_ACCESS)

/* -------------------------------------------------------------------------
 * Read and protocol read options (net/inc/stropts.h)
 * ---------------------------------------------------------------------- */
#define RNORM                           0x00u
#define RMSGD                           0x01u
#define RMSGN                           0x02u
#define RMASK                           0x0Fu

#define RPROTNORM                       0x00u
#define RPROTDIS                        0x10u
#define RPROTDAT                        0x20u
#define RPROTMASK                       0xF0u

/* -------------------------------------------------------------------------
 * STREAMS ioctl command codes (net/inc/stropts.h)
 * ---------------------------------------------------------------------- */
#define STR_PREFIX                      (('S') << 8)
#define I_NREAD                         (STR_PREFIX | 1u)
#define I_PUSH                          (STR_PREFIX | 2u)
#define I_POP                           (STR_PREFIX | 3u)
#define I_LOOK                          (STR_PREFIX | 4u)
#define I_FLUSH                         (STR_PREFIX | 5u)
#define I_SRDOPT                        (STR_PREFIX | 6u)
#define I_GRDOPT                        (STR_PREFIX | 7u)
#define I_STR                           (STR_PREFIX | 8u)
#define I_SETSIG                        (STR_PREFIX | 9u)
#define I_GETSIG                        (STR_PREFIX | 10u)
#define I_FIND                          (STR_PREFIX | 11u)
#define I_LINK                          (STR_PREFIX | 12u)
#define I_UNLINK                        (STR_PREFIX | 13u)
#define I_PEEK                          (STR_PREFIX | 15u)
#define I_FDINSERT                      (STR_PREFIX | 16u)
#define I_SENDFD                        (STR_PREFIX | 17u)
#define I_RECVFD                        (STR_PREFIX | 18u)
#define I_SWROPT                        (STR_PREFIX | 23u)
#define I_GWROPT                        (STR_PREFIX | 24u)
#define I_LIST                          (STR_PREFIX | 25u)
#define I_ATMARK                        (STR_PREFIX | 26u)
#define I_SETCLTIME                     (STR_PREFIX | 27u)
#define I_GETCLTIME                     (STR_PREFIX | 28u)
#define I_PLINK                         (STR_PREFIX | 29u)
#define I_PUNLINK                       (STR_PREFIX | 30u)
#define I_DEBUG                         (STR_PREFIX | 31u)
#define I_CLOSE                         (STR_PREFIX | 32u)

/* Max data amount for I_STR in net/streams/winstrm/s_ioctl.c */
#define MAX_DATA_AMOUNT                 0x1000u

/* I_DEBUG trace mask from stropts.h (str_trace_options) */
#define STR_TRACE_VALID_MASK            0x0000FFFFu

/* I_FLUSH flags from stropts.h */
#define FLUSHW                          0x01u
#define FLUSHR                          0x02u
#define FLUSHRW                         (FLUSHR | FLUSHW)

/* getmsg/putmsg flags and return bits from stropts.h */
#define RS_HIPRI                        0x01u
#define MORECTL                         0x01u
#define MOREDATA                        0x02u

/* -------------------------------------------------------------------------
 * poll definitions (net/inc/poll.h, net/streams/winstrm/s_poll.c)
 * Octal constants from poll.h converted to explicit hex.
 * ---------------------------------------------------------------------- */
#define POLLIN                          0x01u  /* 01 */
#define POLLPRI                         0x02u  /* 02 */
#define POLLOUT                         0x04u  /* 04 */
#define POLLERR                         0x08u  /* 010 */
#define POLLHUP                         0x10u  /* 020 */
#define POLLNVAL                        0x20u  /* 040 */
#define POLLMSG                         0x40u  /* 0100 */

#define POLL_TESTABLE_MASK              (POLLIN | POLLPRI | POLLOUT | POLLMSG)
#define POLL_NONTESTABLE_MASK           (POLLERR | POLLHUP | POLLNVAL)

#define NPOLLFILE                       20u
#define INVALID_HANDLE_VAL              0xFFFFFFFFu

/* -------------------------------------------------------------------------
 * 32-bit NT layout sizes for marshalling chunks (s_getmsg.c, s_putmsg.c,
 * s_ioctl.c, s_poll.c, ntddstrm.h)
 *   sizeof(struct strbuf)   = 12 (maxlen, len, buf*)
 *   sizeof(struct strioctl) = 16 (ic_cmd, ic_timout, ic_len, ic_dp*)
 *   sizeof(struct pollfd)   = 8  (fd, short events, short revents)
 *   sizeof(GETMSG_ARGS_INOUT) = 4 + 4 + 12 + 12 + 1 = 33 (minus trailing 1 = 32)
 *   sizeof(PUTMSG_ARGS_IN)    = 4 + 4 + 12 + 12 + 4 + 4 + 1 = 41 (minus trailing 1 = 40)
 *   sizeof(ISTR_ARGS_INOUT)   = 4 + 16 + 8 + 1 = 29 (padded to 32 on 4-byte align)
 * ---------------------------------------------------------------------- */
#define SIZEOF_STRBUF_32                12u
#define SIZEOF_STRIOCTL_32              16u
#define SIZEOF_POLLFD_32                8u
#define GETMSG_HDR_BYTES_32             32u
#define PUTMSG_HDR_BYTES_32             40u
#define ISTR_ARGS_SIZEOF_32             32u
#define POLL_HDR_BYTES_32               8u

/* Return codes for winstrm_ioctl_classify */
#define IOCTL_CLS_UNKNOWN               0u
#define IOCTL_CLS_STR                   1u
#define IOCTL_CLS_DEBUG                 2u
#define IOCTL_CLS_FDINSERT              3u
#define IOCTL_CLS_PUSH                  4u
#define IOCTL_CLS_LINK                  5u
#define IOCTL_CLS_UNLINK                6u
#define IOCTL_CLS_KNOWN_UNSUPPORTED     7u

/* Return codes for winstrm_getmsg_retval_classify */
#define GETMSG_RET_OK                   0u
#define GETMSG_RET_MORECTL              1u
#define GETMSG_RET_MOREDATA             2u
#define GETMSG_RET_MORE_BOTH            3u
#define GETMSG_RET_ERROR                4u
#define GETMSG_RET_INVALID              5u

/* Statistics indices */
#define STAT_STATUS_MAPS                0u
#define STAT_IOCTL_CLASSIFIES           1u
#define STAT_STRBUF_VALIDATES           2u
#define STAT_GETMSG_CALLS               3u
#define STAT_PUTMSG_CALLS               4u
#define STAT_POLL_EVALS                 5u
#define STAT_ERRORS                     6u
#define STAT_COUNT                      7u

/* Static poll table (avoids stack pressure and dynamic allocation) */
static uint32_t g_poll_fd[NPOLLFILE];
static uint32_t g_poll_events[NPOLLFILE];
static uint32_t g_poll_revents[NPOLLFILE];
static uint32_t g_poll_ready[NPOLLFILE];

static uint32_t g_last_error;
static uint32_t g_stats[STAT_COUNT];

static void clear_u32_array(uint32_t *arr, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        arr[i] = 0u;
    }
}

static void set_error(uint32_t err) {
    g_last_error = err;
    g_stats[STAT_ERRORS]++;
}

/* -------------------------------------------------------------------------
 * Exported API
 * ---------------------------------------------------------------------- */

WASM_EXPORT void winstrm_reset(void) {
    clear_u32_array(g_poll_fd, NPOLLFILE);
    clear_u32_array(g_poll_events, NPOLLFILE);
    clear_u32_array(g_poll_revents, NPOLLFILE);
    clear_u32_array(g_poll_ready, NPOLLFILE);
    clear_u32_array(g_stats, STAT_COUNT);
    g_last_error = 0u;
}

WASM_EXPORT uint32_t winstrm_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t winstrm_stat_get(uint32_t index) {
    if (index >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[index];
}

/*
 * Exact port of MapNtToPosixStatus() from net/streams/winstrm/status.c.
 */
WASM_EXPORT uint32_t winstrm_map_nt_status(uint32_t status) {
    g_stats[STAT_STATUS_MAPS]++;
    switch (status) {
        case STATUS_INSUFFICIENT_RESOURCES:
            return ERR_ENOSR;
        case STATUS_INVALID_PARAMETER:
            return ERR_EINVAL;
        case STATUS_NO_SUCH_DEVICE:
            return ERR_ENXIO;
        case STATUS_INVALID_NETWORK_RESPONSE:
            return ERR_ENETDOWN;
        case STATUS_NETWORK_BUSY:
            return ERR_EBUSY;
        case STATUS_ACCESS_DENIED:
            return ERR_EACCES;
        default:
            return ERR_EINVAL;
    }
}

/*
 * Returns 1 if err is a STREAMS-specific error from sock_err.h.
 */
WASM_EXPORT uint32_t winstrm_errno_is_streams(uint32_t err) {
    if (err == ERR_ENOSTR || err == ERR_ENODATA || err == ERR_ETIME ||
        err == ERR_ENOSR || err == ERR_EBADMSG || err == ERR_EBADIOCTL ||
        err == ERR_ERESOURCE || err == ERR_ENOMSG) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns NT DeviceIoControl codes from public/sdk/inc/ntddstrm.h:
 *   0 = IOCTL_STREAMS_GETMSG
 *   1 = IOCTL_STREAMS_IOCTL
 *   2 = IOCTL_STREAMS_POLL
 *   3 = IOCTL_STREAMS_PUTMSG
 *   4 = IOCTL_STREAMS_TDI_TEST
 */
WASM_EXPORT uint32_t winstrm_get_ioctl_code(uint32_t which) {
    switch (which) {
        case 0u: return IOCTL_STREAMS_GETMSG;
        case 1u: return IOCTL_STREAMS_IOCTL;
        case 2u: return IOCTL_STREAMS_POLL;
        case 3u: return IOCTL_STREAMS_PUTMSG;
        case 4u: return IOCTL_STREAMS_TDI_TEST;
        default: return 0u;
    }
}

/*
 * Classifies STREAMS ioctl command codes from s_ioctl.c and stropts.h.
 */
WASM_EXPORT uint32_t winstrm_ioctl_classify(uint32_t cmd) {
    g_stats[STAT_IOCTL_CLASSIFIES]++;
    switch (cmd) {
        case I_STR:      return IOCTL_CLS_STR;
        case I_DEBUG:    return IOCTL_CLS_DEBUG;
        case I_FDINSERT: return IOCTL_CLS_FDINSERT;
        case I_PUSH:     return IOCTL_CLS_PUSH;
        case I_LINK:     return IOCTL_CLS_LINK;
        case I_UNLINK:   return IOCTL_CLS_UNLINK;
        case I_NREAD:
        case I_POP:
        case I_LOOK:
        case I_FLUSH:
        case I_SRDOPT:
        case I_GRDOPT:
        case I_SETSIG:
        case I_GETSIG:
        case I_FIND:
        case I_PEEK:
        case I_SENDFD:
        case I_RECVFD:
        case I_SWROPT:
        case I_GWROPT:
        case I_LIST:
        case I_ATMARK:
        case I_SETCLTIME:
        case I_GETCLTIME:
        case I_PLINK:
        case I_PUNLINK:
        case I_CLOSE:
            return IOCTL_CLS_KNOWN_UNSUPPORTED;
        default:
            return IOCTL_CLS_UNKNOWN;
    }
}

/*
 * Returns 1 if cmd is handled in s_ioctl() switch (net/streams/winstrm/s_ioctl.c).
 */
WASM_EXPORT uint32_t winstrm_ioctl_is_supported(uint32_t cmd) {
    uint32_t cls = winstrm_ioctl_classify(cmd);
    if (cls >= IOCTL_CLS_STR && cls <= IOCTL_CLS_UNLINK) {
        return 1u;
    }
    set_error(ERR_EINVAL);
    return 0u;
}

/*
 * Validates a struct strbuf (maxlen, len, buf != NULL) for getmsg or putmsg.
 * Returns 1 if valid, 0 if invalid (sets last error).
 * Note: maxlen and len are interpreted as signed 32-bit values matching
 * int fields in ntddstrm.h struct strbuf.
 */
WASM_EXPORT uint32_t winstrm_strbuf_validate(
    uint32_t maxlen,
    uint32_t len,
    uint32_t is_getmsg,
    uint32_t has_buf
) {
    int32_t s_maxlen = (int32_t)maxlen;
    int32_t s_len = (int32_t)len;

    g_stats[STAT_STRBUF_VALIDATES]++;
    if (is_getmsg != 0u) {
        /* s_getmsg.c: maxlen > 0 requires a buffer; maxlen < -1 is invalid. */
        if (s_maxlen < -1) {
            set_error(ERR_EINVAL);
            return 0u;
        }
        if (s_maxlen > 0 && has_buf == 0u) {
            set_error(ERR_EINVAL);
            return 0u;
        }
        return 1u;
    }

    /* s_putmsg.c: len < -1 invalid; len >= 0 requires buffer pointer. */
    if (s_len < -1) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    if (s_len >= 0 && has_buf == 0u) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    return 1u;
}

/*
 * Computes GETMSG_ARGS_INOUT marshalling chunk size (s_getmsg.c).
 * Returns 0 on signed overflow.
 */
WASM_EXPORT uint32_t winstrm_getmsg_chunk_size(
    uint32_t ctl_maxlen,
    uint32_t data_maxlen,
    uint32_t has_ctl,
    uint32_t has_data
) {
    uint32_t total = GETMSG_HDR_BYTES_32;
    uint32_t add;

    g_stats[STAT_GETMSG_CALLS]++;
    if (has_ctl != 0u && (int32_t)ctl_maxlen > 0) {
        add = ctl_maxlen;
        if (total > 0x7FFFFFFFu - add) {
            set_error(ERR_ENOSPC);
            return 0u;
        }
        total += add;
    }
    if (has_data != 0u && (int32_t)data_maxlen > 0) {
        add = data_maxlen;
        if (total > 0x7FFFFFFFu - add) {
            set_error(ERR_ENOSPC);
            return 0u;
        }
        total += add;
    }
    return total;
}

/*
 * Computes PUTMSG_ARGS_IN marshalling chunk size (s_putmsg.c).
 * Returns 0 on signed overflow.
 */
WASM_EXPORT uint32_t winstrm_putmsg_chunk_size(
    uint32_t ctl_len,
    uint32_t data_len,
    uint32_t has_ctl,
    uint32_t has_data
) {
    uint32_t total = PUTMSG_HDR_BYTES_32;
    uint32_t add;

    g_stats[STAT_PUTMSG_CALLS]++;
    if (has_ctl != 0u && (int32_t)ctl_len > 0) {
        add = ctl_len;
        if (total > 0x7FFFFFFFu - add) {
            set_error(ERR_ENOSPC);
            return 0u;
        }
        total += add;
    }
    if (has_data != 0u && (int32_t)data_len > 0) {
        add = data_len;
        if (total > 0x7FFFFFFFu - add) {
            set_error(ERR_ENOSPC);
            return 0u;
        }
        total += add;
    }
    return total;
}

/*
 * Validates getmsg/putmsg input flags (0 or RS_HIPRI).
 */
WASM_EXPORT uint32_t winstrm_getmsg_flags_valid(uint32_t flags) {
    if (flags == 0u || flags == RS_HIPRI) {
        return 1u;
    }
    set_error(ERR_EINVAL);
    return 0u;
}

/*
 * Classifies getmsg() return value per s_getmsg.c and stropts.h.
 */
WASM_EXPORT uint32_t winstrm_getmsg_retval_classify(uint32_t retval) {
    if (retval == 0xFFFFFFFFu) {
        return GETMSG_RET_ERROR;
    }
    switch (retval) {
        case 0u:                   return GETMSG_RET_OK;
        case MORECTL:              return GETMSG_RET_MORECTL;
        case MOREDATA:             return GETMSG_RET_MOREDATA;
        case (MORECTL | MOREDATA): return GETMSG_RET_MORE_BOTH;
        default:                   return GETMSG_RET_INVALID;
    }
}

/*
 * Validates I_FDINSERT parameters per s_fdinsert() in s_ioctl.c.
 * Returns computed chunk size on success, or 0 on failure (sets last error).
 */
WASM_EXPORT uint32_t winstrm_fdinsert_validate(
    uint32_t ctl_len,
    uint32_t data_len,
    uint32_t flags,
    uint32_t offset
) {
    int32_t s_ctl = (int32_t)ctl_len;
    int32_t s_data = (int32_t)data_len;
    uint32_t total = PUTMSG_HDR_BYTES_32;

    if (s_ctl <= 0) {
        set_error(ERR_ERANGE);
        return 0u;
    }
    if (flags != 0u && flags != RS_HIPRI) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    if ((int32_t)offset < 0 || offset >= (uint32_t)s_ctl) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    if (total > 0x7FFFFFFFu - (uint32_t)s_ctl) {
        set_error(ERR_ENOSPC);
        return 0u;
    }
    total += (uint32_t)s_ctl;
    if (s_data > 0) {
        if (total > 0x7FFFFFFFu - (uint32_t)s_data) {
            set_error(ERR_ENOSPC);
            return 0u;
        }
        total += (uint32_t)s_data;
    }
    return total;
}

/*
 * Computes I_STR marshalling chunk size per s_sioctl() in s_ioctl.c:
 *   sizeof(ISTR_ARGS_INOUT) + max(ic_len, MAX_DATA_AMOUNT)
 * Returns 0 on invalid ic_len (< 0) or overflow.
 */
WASM_EXPORT uint32_t winstrm_sioctl_chunk_size(uint32_t ic_len) {
    int32_t s_len = (int32_t)ic_len;
    uint32_t payload;

    if (s_len < 0) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    payload = ((uint32_t)s_len > MAX_DATA_AMOUNT) ? (uint32_t)s_len : MAX_DATA_AMOUNT;
    if (ISTR_ARGS_SIZEOF_32 > 0x7FFFFFFFu - payload) {
        set_error(ERR_ENOSPC);
        return 0u;
    }
    return ISTR_ARGS_SIZEOF_32 + payload;
}

/*
 * Validates read option mode from stropts.h (RMASK | RPROTMASK).
 */
WASM_EXPORT uint32_t winstrm_read_opt_validate(uint32_t mode) {
    uint32_t rmode = mode & RMASK;
    uint32_t pmode = mode & RPROTMASK;

    if ((mode & ~(RMASK | RPROTMASK)) != 0u) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    if (rmode != RNORM && rmode != RMSGD && rmode != RMSGN) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    if (pmode != RPROTNORM && pmode != RPROTDIS && pmode != RPROTDAT) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    return 1u;
}

/*
 * Validates I_FLUSH flags (FLUSHR, FLUSHW, FLUSHRW) from stropts.h.
 */
WASM_EXPORT uint32_t winstrm_flush_flags_valid(uint32_t flags) {
    if (flags == FLUSHR || flags == FLUSHW || flags == FLUSHRW) {
        return 1u;
    }
    set_error(ERR_EINVAL);
    return 0u;
}

/*
 * Validates str_trace_options bitmask for I_DEBUG from stropts.h.
 */
WASM_EXPORT uint32_t winstrm_debug_trace_mask_valid(uint32_t mask) {
    if ((mask & ~STR_TRACE_VALID_MASK) != 0u) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    return 1u;
}

/*
 * Validates poll() arguments per net/streams/winstrm/s_poll.c.
 * Returns 1 if valid, 0 otherwise (sets EINVAL).
 */
WASM_EXPORT uint32_t winstrm_poll_validate(uint32_t nfds, uint32_t timeout, uint32_t has_fds) {
    int32_t s_timeout = (int32_t)timeout;

    if (has_fds == 0u || nfds == 0u || nfds > NPOLLFILE) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    /* timeout is 0, INFTIM (-1), or positive ms per s_poll.c */
    if (s_timeout < -1) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    return 1u;
}

/*
 * Computes poll() marshalling chunk size per s_poll.c:
 *   sizeof(nfds) + nfds * sizeof(struct pollfd) + sizeof(timeout)
 */
WASM_EXPORT uint32_t winstrm_poll_chunk_size(uint32_t nfds) {
    if (nfds == 0u || nfds > NPOLLFILE) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    return POLL_HDR_BYTES_32 + (nfds * SIZEOF_POLLFD_32);
}

/*
 * Evaluates a single pollfd entry's revents mask against ready_mask.
 * Per net/inc/poll.h:
 *   - Testable events (POLLIN, POLLPRI, POLLOUT, POLLMSG) must be requested.
 *   - Non-testable events (POLLERR, POLLHUP, POLLNVAL) are always reported.
 *   - INVALID_HANDLE_VALUE entries are ignored (returns 0).
 */
WASM_EXPORT uint32_t winstrm_poll_eval_entry(
    uint32_t fd,
    uint32_t events,
    uint32_t ready_mask
) {
    uint32_t testable;
    uint32_t nontestable;

    if (fd == INVALID_HANDLE_VAL) {
        return 0u;
    }
    testable = (events & POLL_TESTABLE_MASK) & (ready_mask & POLL_TESTABLE_MASK);
    nontestable = ready_mask & POLL_NONTESTABLE_MASK;
    return testable | nontestable;
}

WASM_EXPORT uint32_t winstrm_poll_set_entry(uint32_t idx, uint32_t fd, uint32_t events) {
    if (idx >= NPOLLFILE) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    g_poll_fd[idx] = fd;
    g_poll_events[idx] = events;
    g_poll_revents[idx] = 0u;
    return 1u;
}

WASM_EXPORT uint32_t winstrm_poll_set_ready(uint32_t idx, uint32_t ready_mask) {
    if (idx >= NPOLLFILE) {
        set_error(ERR_EINVAL);
        return 0u;
    }
    g_poll_ready[idx] = ready_mask;
    return 1u;
}

WASM_EXPORT uint32_t winstrm_poll_get_revents(uint32_t idx) {
    if (idx >= NPOLLFILE) {
        return 0u;
    }
    return g_poll_revents[idx];
}

/*
 * Evaluates entries 0..nfds-1 in the static poll table.
 * Matches s_poll.c hijack-handle rule: if every entry has
 * fd == INVALID_HANDLE_VALUE, sets EINVAL and returns 0xFFFFFFFF (-1).
 * Otherwise returns the count of descriptors with non-zero revents.
 */
WASM_EXPORT uint32_t winstrm_poll_eval_table(uint32_t nfds) {
    uint32_t i;
    uint32_t has_valid_handle = 0u;
    uint32_t selected = 0u;

    g_stats[STAT_POLL_EVALS]++;
    if (nfds == 0u || nfds > NPOLLFILE) {
        set_error(ERR_EINVAL);
        return 0xFFFFFFFFu;
    }

    for (i = 0u; i < nfds; i++) {
        if (g_poll_fd[i] != INVALID_HANDLE_VAL) {
            has_valid_handle = 1u;
            break;
        }
    }
    if (has_valid_handle == 0u) {
        set_error(ERR_EINVAL);
        return 0xFFFFFFFFu;
    }

    for (i = 0u; i < nfds; i++) {
        uint32_t rev = winstrm_poll_eval_entry(g_poll_fd[i], g_poll_events[i], g_poll_ready[i]);
        g_poll_revents[i] = rev;
        if (rev != 0u) {
            selected++;
        }
    }
    return selected;
}
