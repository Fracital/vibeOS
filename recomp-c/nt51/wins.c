/*
 * NT 5.1 (Windows XP SP1) net/wins core ported to standalone wasm32 C.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/wins/:
 *   - server/inc/wins.h:
 *       WINS_MAJOR_VERS, WINS_MINOR_VERS, WINS_MAX_NS_NETBIOS_NAME_LEN,
 *       WINS_MAX_NAME_SZ, WINS_SUCCESS / WINS_* status codes,
 *       64-bit VERS_NO_T comparison macros (LiGtr/LiGeq/LiLtr/LiLeq/LiEql).
 *   - server/inc/comm.h:
 *       COMM_DATAGRAM_SIZE (576), WINS_NBT_PORT (137), COMM_SAME_ADD /
 *       COMM_DIFF_ADD, COMM_NET_ADDRESS_M.
 *   - server/inc/nmsdb.h:
 *       NMSDB_MAX_MEMS_IN_GRP (25), NMSDB_MAX_NAM_LEN (256),
 *       NMSDB_LOCAL_OWNER_ID (0), NMSDB_ENTRY_STATE_E (ACTIVE, RELEASED,
 *       TOMBSTONE, DELETED), NMSDB_WINS_STATE_E, NMSDB_UNIQUE_ENTRY /
 *       NORM_GRP / SPEC_GRP / MULTIHOMED, flag-byte bit masks and macros,
 *       NMSDB_SUCCESS / NMSDB_CONFLICT / NMSDB_ADD_LMT_IN_GRP_REACHED /
 *       NMSDB_NO_SUCH_ROW, browser/special-group name predicates.
 *   - server/inc/nmsnmh.h:
 *       NMSNMH_VERS_NO_EQ_ZERO_M, NMSNMH_INC_VERS_NO_M, NMSNMH_DEC_VERS_NO_M.
 *   - server/inc/nmsmsgf.h & server/nms/nmsmsgf.c:
 *       NMSMSGF_ERR_CODE_E, NMSMSGF_NODE_TYP_E, NMSMSGF_NAM_REQ_TYP_E,
 *       NMSMSGF_MAX_ADDRESSES_IN_UDP_PKT (25), NMSMSGF_INSERT_IPADD_M,
 *       NMSMSGF_RETRIEVE_IPADD_M, NMSMSGF_MODIFY_NAME_IF_REQD_M,
 *       GetName, FormatName, NmsMsgfFrmNamQueryReq, NmsMsgfFrmNamRelReq,
 *       NmsMsgfFrmNamRegReq, NmsMsgfFrmWACK, response header framing.
 *   - server/inc/rpl.h & server/inc/rplmsgf.h:
 *       RPLMSGF_MSG_OPCODE_E, RPL_OPCODE_SIZE (4), RPLMSGF_SET_OPC_M,
 *       RPLMSGF_GET_OPC_FROM_MSG_M, replication TCP header framing.
 *   - server/inc/nmsscv.h & server/nms/nmsscv.c:
 *       Scavenging intervals and ACTIVE -> RELEASED -> TOMBSTONE -> DELETED
 *       state transitions.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / NT types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- WINS core constants (wins.h, comm.h, nmsdb.h, nmsmsgf.h, rpl.h) ---- */

#define WINS_MAJOR_VERS                  2u
#define WINS_MINOR_VERS                  5u
#define WINS_NBT_PORT                    137u
#define COMM_DATAGRAM_SIZE               576u
#define WINS_MAX_NS_NETBIOS_NAME_LEN     17u
#define WINS_MAX_NAME_SZ                 255u

#define NMSDB_LOCAL_OWNER_ID             0u
#define NMSDB_MAX_MEMS_IN_GRP            25u
#define NMSDB_MAX_NAM_LEN                256u
#define NMSMSGF_MAX_ADDRESSES_IN_UDP_PKT NMSDB_MAX_MEMS_IN_GRP
#define RPL_OPCODE_SIZE                  4u

/* Status codes */
#define WINS_SUCCESS                     0x00000000u
#define WINS_FAILURE                     0xE0000001u
#define WINS_OUT_OF_MEM                  0xE0000004u
#define WINS_PKT_FORMAT_ERR              0xE000000Au
#define WINS_OWNER_LIMIT_REACHED         0xE0000020u
#define WINS_BAD_RECORD                  0xE0000023u

#define NMSDB_SUCCESS                    0x0u
#define NMSDB_CONFLICT                   0x1u
#define NMSDB_ADD_LMT_IN_GRP_REACHED     0x2u
#define NMSDB_NO_SUCH_ROW                0x3u

/* Flag byte layout (nmsdb.h) */
#define NMSDB_BIT_ENT_TYP                0x03u
#define NMSDB_BIT_STATE                  0x0Cu
#define NMSDB_BIT_LOCAL                  0x10u
#define NMSDB_BIT_NODE_TYP               0x60u
#define NMSDB_BIT_STATIC                 0x80u

#define NMSDB_SHIFT_ENT_TYP              0u
#define NMSDB_SHIFT_STATE                2u
#define NMSDB_SHIFT_LOCAL                4u
#define NMSDB_SHIFT_NODE_TYP             5u
#define NMSDB_SHIFT_STATIC               7u

#define NMSDB_UNIQUE_ENTRY               0u
#define NMSDB_NORM_GRP_ENTRY             1u
#define NMSDB_SPEC_GRP_ENTRY             2u
#define NMSDB_MULTIHOMED_ENTRY           3u

/* Entry states (NMSDB_ENTRY_STATE_E) */
#define NMSDB_E_ACTIVE                   0u
#define NMSDB_E_RELEASED                 1u
#define NMSDB_E_TOMBSTONE                2u
#define NMSDB_E_DELETED                  3u

/* WINS server owner states (NMSDB_WINS_STATE_E) */
#define NMSDB_E_WINS_ACTIVE              0u
#define NMSDB_E_WINS_DOWN                1u
#define NMSDB_E_WINS_DELETED             2u
#define NMSDB_E_WINS_INCONSISTENT        3u

/* RFC 1002 Rcode values (NMSMSGF_ERR_CODE_E) */
#define NMSMSGF_E_SUCCESS                0u
#define NMSMSGF_E_FMT_ERR                1u
#define NMSMSGF_E_SRV_ERR                2u
#define NMSMSGF_E_NAM_ERR                3u
#define NMSMSGF_E_IMP_ERR                4u
#define NMSMSGF_E_RFS_ERR                5u
#define NMSMSGF_E_ACT_ERR                6u
#define NMSMSGF_E_CFT_ERR                7u

/* RFC 1002 node types (NMSMSGF_NODE_TYP_E) */
#define NMSMSGF_E_BNODE                  0u
#define NMSMSGF_E_PNODE                  1u
#define NMSMSGF_E_MNODE                  2u

/* RFC 1002 / WINS opcodes (NMSMSGF_NAM_REQ_TYP_E) */
#define NMSMSGF_E_NAM_QUERY              0u
#define NMSMSGF_E_NAM_REG                5u
#define NMSMSGF_E_NAM_REL                6u
#define NMSMSGF_E_NAM_WACK               7u
#define NMSMSGF_E_NAM_REF                8u
#define NMSMSGF_E_NAM_REF_UB             9u
#define NMSMSGF_E_INV_REQ                10u
#define NMSMSGF_E_MULTIH_REG             0x0Fu

/* RFC 1002 packet framing constants (nmsmsgf.c) */
#define NAME_HEADER_SIZE                 12u
#define NAME_FORMAT_MASK                 0xC0u
#define LENGTH_MASK                      0x3Fu
#define GROUP_BIT_MASK                   0x80u
#define NODE_TYPE_MASK                   0x60u
#define SHIFT_NODE_BITS                  5u
#define NMS_OPCODE_MASK                  0x78u
#define MAX_SIZE_INTERNAL_NAME           (255u - 16u)

#define RFC_NAM_REG_RSP_OPC              0xADu
#define RFC_NAM_REG_RSP_4THB             0x80u
#define RFC_NAM_REL_RSP_OPC              0xB4u
#define RFC_NAM_REL_RSP_4THB             0x00u
#define RFC_NAM_QUERY_RSP_OPC_NO_T       0x85u
#define RFC_NAM_QUERY_RSP_OPC_T          0x87u
#define RFC_NAM_QUERY_RSP_4THB           0x80u
#define RFC_NAM_QUERY_REQ_OPCB           0x01u
#define RFC_NAM_REG_REQ_OPCB             0x29u
#define RFC_NAM_REL_REQ_OPCB             0x30u
#define RFC_WACK_OPCB                    0xBCu

/* Replication opcodes (RPLMSGF_MSG_OPCODE_E) */
#define RPLMSGF_E_ADDVERSNO_MAP_REQ      0u
#define RPLMSGF_E_ADDVERSNO_MAP_RSP      1u
#define RPLMSGF_E_SNDENTRIES_REQ         2u
#define RPLMSGF_E_SNDENTRIES_RSP         3u
#define RPLMSGF_E_UPDATE_NTF             4u
#define RPLMSGF_E_UPDATE_NTF_PROP        5u
#define RPLMSGF_E_UPDVERSNO_REQ          6u
#define RPLMSGF_E_UPDVERSNO_RSP          7u
#define RPLMSGF_E_UPDATE_NTF_PRS         8u
#define RPLMSGF_E_UPDATE_NTF_PROP_PRS    9u

/* Static pool sizes */
#define WINS_DB_POOL_SIZE                256u
#define WINS_OWNER_POOL_SIZE             16u
#define WINS_SCRATCH_SIZE                1024u

/* ---- Internal static helpers (no libc) ---- */

static void wins_memzero(void *dst, DWORD len)
{
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

static void wins_memcpy(void *dst, const void *src, DWORD len)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static BOOL wins_name_eq(const BYTE *a, DWORD aLen, const BYTE *b, DWORD bLen)
{
    DWORD i;
    if (aLen != bLen) {
        return FALSE;
    }
    for (i = 0; i < aLen; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static void write_be16(BYTE *p, WORD v)
{
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static WORD read_be16(const BYTE *p)
{
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static void write_be32(BYTE *p, DWORD v)
{
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static DWORD read_be32(const BYTE *p)
{
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

static LONGLONG make_i64(DWORD lo, DWORD hi)
{
    return (LONGLONG)(((ULONGLONG)hi << 32) | (ULONGLONG)lo);
}

/* ---- Static state pools ---- */

typedef struct _WINS_DB_ENTRY {
    BYTE     inUse;
    BYTE     flags;
    BYTE     reserved[2];
    DWORD    hash;
    DWORD    nameLen;
    BYTE     name[NMSDB_MAX_NAM_LEN];
    DWORD    ownerId;
    LONGLONG versNo;
    DWORD    timeStamp;
    DWORD    noOfAdds;
    DWORD    adds[NMSDB_MAX_MEMS_IN_GRP];
} WINS_DB_ENTRY;

typedef struct _WINS_OWNER_ENTRY {
    BYTE     inUse;
    BYTE     state;
    BYTE     reserved[2];
    DWORD    ownerIp;
    DWORD    memberPrec;
    DWORD    uid;
    LONGLONG maxVersNo;
    LONGLONG startVersNo;
} WINS_OWNER_ENTRY;

typedef struct _WINS_IP_LIST {
    DWORD count;
    DWORD adds[NMSDB_MAX_MEMS_IN_GRP];
} WINS_IP_LIST;

static LONGLONG         g_myMaxVersNo = 0;
static WINS_DB_ENTRY    g_dbPool[WINS_DB_POOL_SIZE];
static WINS_OWNER_ENTRY g_ownerPool[WINS_OWNER_POOL_SIZE];
static WINS_IP_LIST     g_ipList;
static BYTE             g_scratch[WINS_SCRATCH_SIZE];

/* ---- Scratch buffer accessors for JS wasm callers ---- */

WASM_EXPORT BYTE *WinsGetScratchPtr(void)
{
    return g_scratch;
}

WASM_EXPORT DWORD WinsGetScratchSize(void)
{
    return WINS_SCRATCH_SIZE;
}

/* ---- Version info / constants ---- */

WASM_EXPORT DWORD WinsGetMajorVersion(void)
{
    return WINS_MAJOR_VERS;
}

WASM_EXPORT DWORD WinsGetMinorVersion(void)
{
    return WINS_MINOR_VERS;
}

WASM_EXPORT DWORD WinsGetNbtPort(void)
{
    return WINS_NBT_PORT;
}

WASM_EXPORT DWORD WinsGetDbPoolCapacity(void)
{
    return WINS_DB_POOL_SIZE;
}

WASM_EXPORT DWORD WinsGetMaxGroupMembers(void)
{
    return NMSDB_MAX_MEMS_IN_GRP;
}

/* ---- Flag byte helpers (nmsdb.h) ---- */

WASM_EXPORT BYTE WinsPackEntryFlags(BYTE entTyp, BYTE state, BYTE fLocal,
                                    BYTE nodeTyp, BYTE fStatic)
{
    BYTE flag = 0u;
    flag |= (BYTE)((entTyp & 0x03u) << NMSDB_SHIFT_ENT_TYP);
    flag |= (BYTE)((state & 0x03u) << NMSDB_SHIFT_STATE);
    if (fLocal) {
        flag |= (BYTE)NMSDB_BIT_LOCAL;
    }
    flag |= (BYTE)((nodeTyp & 0x03u) << NMSDB_SHIFT_NODE_TYP);
    if (fStatic) {
        flag |= (BYTE)NMSDB_BIT_STATIC;
    }
    return flag;
}

WASM_EXPORT BYTE WinsFlagGetType(BYTE flag)
{
    return (BYTE)((flag & NMSDB_BIT_ENT_TYP) >> NMSDB_SHIFT_ENT_TYP);
}

WASM_EXPORT BYTE WinsFlagGetState(BYTE flag)
{
    return (BYTE)((flag & NMSDB_BIT_STATE) >> NMSDB_SHIFT_STATE);
}

WASM_EXPORT BYTE WinsFlagGetNodeType(BYTE flag)
{
    return (BYTE)((flag & NMSDB_BIT_NODE_TYP) >> NMSDB_SHIFT_NODE_TYP);
}

WASM_EXPORT BOOL WinsFlagIsLocal(BYTE flag)
{
    return (flag & NMSDB_BIT_LOCAL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinsFlagIsStatic(BYTE flag)
{
    return (flag & NMSDB_BIT_STATIC) ? TRUE : FALSE;
}

WASM_EXPORT BYTE WinsFlagSetState(BYTE flag, BYTE state)
{
    flag = (BYTE)(flag & ~NMSDB_BIT_STATE);
    flag = (BYTE)(flag | ((state & 0x03u) << NMSDB_SHIFT_STATE));
    return flag;
}

/* ---- NetBIOS name predicates & browser swap (nmsdb.h, nmsmsgf.h) ---- */

WASM_EXPORT BOOL WinsIsSpecGrpName(const BYTE *pName, DWORD nameLen)
{
    if (pName == NULL || nameLen < 16u) {
        return FALSE;
    }
    return (pName[15] == 0x1Cu) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinsIsPdcName(const BYTE *pName, DWORD nameLen)
{
    if (pName == NULL || nameLen < 1u) {
        return FALSE;
    }
    return (pName[0] == 0x1Bu) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinsIsBrowserName(const BYTE *pName, DWORD nameLen)
{
    if (pName == NULL || nameLen < 16u) {
        return FALSE;
    }
    return (pName[15] == 0x1Du) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinsModifyNameIfReqd(BYTE *pName, DWORD nameLen)
{
    if (pName == NULL || nameLen < 16u) {
        return FALSE;
    }
    if (pName[15] == 0x1Bu) {
        BYTE tmp = pName[0];
        pName[0] = pName[15];
        pName[15] = tmp;
        return TRUE;
    }
    return FALSE;
}

/* ---- NetBIOS name hash (FNV-1a 32-bit over raw NetBIOS bytes) ---- */

WASM_EXPORT DWORD WinsHashName(const BYTE *pName, DWORD nameLen)
{
    DWORD hash = 2166136261u;
    DWORD i;
    if (pName == NULL) {
        return 0u;
    }
    for (i = 0; i < nameLen; i++) {
        hash ^= (DWORD)pName[i];
        hash *= 16777619u;
    }
    return hash;
}

/* ---- 64-bit monotonic version ID compare & increment (wins.h, nmsnmh.h) ---- */

WASM_EXPORT int32_t WinsVersCmp(DWORD loA, DWORD hiA, DWORD loB, DWORD hiB)
{
    LONGLONG a = make_i64(loA, hiA);
    LONGLONG b = make_i64(loB, hiB);
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

WASM_EXPORT BOOL WinsVersIsZero(DWORD lo, DWORD hi)
{
    return (make_i64(lo, hi) == 0) ? TRUE : FALSE;
}

WASM_EXPORT void WinsVersReset(void)
{
    g_myMaxVersNo = 0;
}

WASM_EXPORT void WinsVersSet(DWORD lo, DWORD hi)
{
    g_myMaxVersNo = make_i64(lo, hi);
}

WASM_EXPORT DWORD WinsVersGetLo(void)
{
    return (DWORD)((ULONGLONG)g_myMaxVersNo & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD WinsVersGetHi(void)
{
    return (DWORD)(((ULONGLONG)g_myMaxVersNo >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD WinsVersInc(void)
{
    g_myMaxVersNo += 1;
    return (DWORD)((ULONGLONG)g_myMaxVersNo & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD WinsVersDec(void)
{
    if (g_myMaxVersNo > 0) {
        g_myMaxVersNo -= 1;
    }
    return (DWORD)((ULONGLONG)g_myMaxVersNo & 0xFFFFFFFFu);
}

static LONGLONG wins_next_version(void)
{
    g_myMaxVersNo += 1;
    return g_myMaxVersNo;
}

/* ---- Big-endian IP address helpers (nmsmsgf.h) ---- */

WASM_EXPORT void WinsInsertIpBe(BYTE *pOut, DWORD ipAdd)
{
    if (pOut != NULL) {
        write_be32(pOut, ipAdd);
    }
}

WASM_EXPORT DWORD WinsRetrieveIpBe(const BYTE *pIn)
{
    if (pIn == NULL) {
        return 0u;
    }
    return read_be32(pIn);
}

/* ---- RFC 1002 NetBIOS name encode/decode (nmsmsgf.c FormatName / GetName) ---- */

WASM_EXPORT DWORD WinsEncodeNetbiosName(const BYTE *pName, DWORD nameLen,
                                        BYTE *pOut, DWORD outCap)
{
    DWORD pos = 0u;
    DWORD i = 0u;
    DWORD labelLen;
    DWORD dotPos;
    DWORD rawLen;

    if (pName == NULL || pOut == NULL || nameLen == 0u) {
        return 0u;
    }

    /* Trim optional trailing NUL for encoding calculation. */
    rawLen = nameLen;
    if (pName[rawLen - 1u] == 0u) {
        rawLen -= 1u;
    }
    if (rawLen == 0u || rawLen > WINS_MAX_NAME_SZ) {
        return 0u;
    }

    /* First label is the NetBIOS name (up to 16 bytes, or up to first dot). */
    dotPos = rawLen;
    for (i = 0; i < rawLen; i++) {
        if (pName[i] == (BYTE)'.') {
            dotPos = i;
            break;
        }
    }
    if (dotPos > 16u) {
        dotPos = 16u;
    }

    /* Encoded label length is 2 * dotPos (RFC 1002 half-ASCII 'A' + nibble). */
    labelLen = dotPos * 2u;
    if (labelLen > 63u || pos + 1u + labelLen >= outCap) {
        return 0u;
    }
    pOut[pos++] = (BYTE)labelLen;
    for (i = 0; i < dotPos; i++) {
        BYTE b = pName[i];
        pOut[pos++] = (BYTE)('A' + ((b >> 4) & 0x0Fu));
        pOut[pos++] = (BYTE)('A' + (b & 0x0Fu));
    }

    /* Optional scope labels follow dot separator, unencoded. */
    i = dotPos;
    while (i < rawLen) {
        DWORD start;
        DWORD sLen;
        if (pName[i] == (BYTE)'.') {
            i++;
            continue;
        }
        start = i;
        while (i < rawLen && pName[i] != (BYTE)'.') {
            i++;
        }
        sLen = i - start;
        if (sLen > 63u || pos + 1u + sLen >= outCap) {
            return 0u;
        }
        pOut[pos++] = (BYTE)sLen;
        wins_memcpy(pOut + pos, pName + start, sLen);
        pos += sLen;
    }

    if (pos + 1u > outCap) {
        return 0u;
    }
    pOut[pos++] = 0u;
    return pos;
}

WASM_EXPORT DWORD WinsDecodeNetbiosName(const BYTE *pIn, DWORD inLen,
                                        BYTE *pOut, DWORD outCap,
                                        DWORD *pConsumed)
{
    DWORD inPos = 0u;
    DWORD outPos = 0u;
    BYTE  hdrByte;
    DWORD labelLen;
    DWORD i;

    if (pIn == NULL || pOut == NULL || inLen == 0u || outCap == 0u) {
        return 0u;
    }

    hdrByte = pIn[inPos];
    if ((hdrByte & NAME_FORMAT_MASK) != 0u) {
        return 0u;
    }
    labelLen = (DWORD)(hdrByte & LENGTH_MASK);
    if ((labelLen & 1u) != 0u) {
        return 0u;
    }
    inPos += 1u;
    if (inPos + labelLen > inLen) {
        return 0u;
    }

    for (i = 0; i < labelLen; i += 2u) {
        BYTE hi = pIn[inPos + i];
        BYTE lo = pIn[inPos + i + 1u];
        if (hi < (BYTE)'A' || hi > (BYTE)'P' || lo < (BYTE)'A' || lo > (BYTE)'P') {
            return 0u;
        }
        if (outPos + 1u >= outCap) {
            return 0u;
        }
        pOut[outPos++] = (BYTE)(((hi - (BYTE)'A') << 4) | (lo - (BYTE)'A'));
    }
    inPos += labelLen;

    /* Scope labels */
    while (inPos < inLen) {
        BYTE slenByte = pIn[inPos++];
        if (slenByte == 0u) {
            if (outPos >= outCap) {
                return 0u;
            }
            pOut[outPos++] = 0u;
            if (pConsumed != NULL) {
                *pConsumed = inPos;
            }
            return outPos;
        }
        if ((slenByte & NAME_FORMAT_MASK) != 0u) {
            return 0u;
        }
        if (outPos > MAX_SIZE_INTERNAL_NAME) {
            return 0u;
        }
        if (inPos + slenByte > inLen) {
            return 0u;
        }
        if (outPos + 1u + slenByte >= outCap) {
            return 0u;
        }
        pOut[outPos++] = (BYTE)'.';
        wins_memcpy(pOut + outPos, pIn + inPos, slenByte);
        outPos += slenByte;
        inPos += slenByte;
    }

    return 0u;
}

/* ---- RFC 1002 Name Service Packet Framing (nmsmsgf.c) ---- */

WASM_EXPORT DWORD WinsFrmNamQueryReq(WORD transId, const BYTE *pName, DWORD nameLen,
                                     BYTE *pOut, DWORD outCap)
{
    DWORD pos = NAME_HEADER_SIZE;
    DWORD encLen;

    if (pOut == NULL || outCap < NAME_HEADER_SIZE + 8u) {
        return 0u;
    }
    wins_memzero(pOut, NAME_HEADER_SIZE);
    write_be16(pOut + 0, transId);
    pOut[2] = RFC_NAM_QUERY_REQ_OPCB;
    pOut[3] = 0x00u;
    write_be16(pOut + 4, 1u); /* QDCOUNT */

    encLen = WinsEncodeNetbiosName(pName, nameLen, pOut + pos, outCap - pos);
    if (encLen == 0u || pos + encLen + 4u > outCap) {
        return 0u;
    }
    pos += encLen;
    write_be16(pOut + pos, 0x0020u); /* QTYPE = NB */
    pos += 2u;
    write_be16(pOut + pos, 0x0001u); /* QCLASS = IN */
    pos += 2u;
    return pos;
}

static DWORD wins_frm_nam_rr_req(WORD transId, BYTE opcodeByte,
                                 const BYTE *pName, DWORD nameLen,
                                 BYTE nodeTyp, BYTE fGroup,
                                 DWORD ipAdd, DWORD ttl,
                                 BYTE *pOut, DWORD outCap)
{
    DWORD pos = NAME_HEADER_SIZE;
    DWORD encLen;
    BYTE nbFlagsHi = (BYTE)((nodeTyp & 0x03u) << SHIFT_NODE_BITS);

    if (fGroup) {
        nbFlagsHi |= (BYTE)GROUP_BIT_MASK;
    }
    if (pOut == NULL || outCap < NAME_HEADER_SIZE + 20u) {
        return 0u;
    }
    wins_memzero(pOut, NAME_HEADER_SIZE);
    write_be16(pOut + 0, transId);
    pOut[2] = opcodeByte;
    pOut[3] = 0x00u;
    write_be16(pOut + 4, 1u);  /* QDCOUNT */
    write_be16(pOut + 10, 1u); /* ARCOUNT */

    encLen = WinsEncodeNetbiosName(pName, nameLen, pOut + pos, outCap - pos);
    if (encLen == 0u || pos + encLen + 20u > outCap) {
        return 0u;
    }
    pos += encLen;
    write_be16(pOut + pos, 0x0020u); /* QTYPE = NB */
    pos += 2u;
    write_be16(pOut + pos, 0x0001u); /* QCLASS = IN */
    pos += 2u;

    /* Additional RR with compression pointer to offset 0x000C */
    write_be16(pOut + pos, 0xC00Cu);
    pos += 2u;
    write_be16(pOut + pos, 0x0020u); /* TYPE = NB */
    pos += 2u;
    write_be16(pOut + pos, 0x0001u); /* CLASS = IN */
    pos += 2u;
    write_be32(pOut + pos, ttl);
    pos += 4u;
    write_be16(pOut + pos, 6u);      /* RDLENGTH */
    pos += 2u;
    pOut[pos++] = nbFlagsHi;
    pOut[pos++] = 0x00u;
    write_be32(pOut + pos, ipAdd);
    pos += 4u;
    return pos;
}

WASM_EXPORT DWORD WinsFrmNamRegReq(WORD transId, const BYTE *pName, DWORD nameLen,
                                   BYTE nodeTyp, BYTE fGroup, DWORD ipAdd, DWORD ttl,
                                   BYTE *pOut, DWORD outCap)
{
    return wins_frm_nam_rr_req(transId, RFC_NAM_REG_REQ_OPCB,
                               pName, nameLen, nodeTyp, fGroup, ipAdd, ttl,
                               pOut, outCap);
}

WASM_EXPORT DWORD WinsFrmNamRelReq(WORD transId, const BYTE *pName, DWORD nameLen,
                                   BYTE nodeTyp, BYTE fGroup, DWORD ipAdd,
                                   BYTE *pOut, DWORD outCap)
{
    return wins_frm_nam_rr_req(transId, RFC_NAM_REL_REQ_OPCB,
                               pName, nameLen, nodeTyp, fGroup, ipAdd, 0u,
                               pOut, outCap);
}

static DWORD wins_frm_nam_rsp(WORD transId, BYTE opcodeByte, BYTE fourthByte,
                              BYTE rcode, const BYTE *pName, DWORD nameLen,
                              BYTE fGroup, BYTE nodeTyp, DWORD ipAdd, DWORD ttl,
                              BYTE *pOut, DWORD outCap)
{
    DWORD pos = NAME_HEADER_SIZE;
    DWORD encLen;
    BYTE nbFlagsHi = (BYTE)((nodeTyp & 0x03u) << SHIFT_NODE_BITS);

    if (fGroup) {
        nbFlagsHi |= (BYTE)GROUP_BIT_MASK;
    }
    if (pOut == NULL || outCap < NAME_HEADER_SIZE + 20u) {
        return 0u;
    }
    wins_memzero(pOut, NAME_HEADER_SIZE);
    write_be16(pOut + 0, transId);
    pOut[2] = opcodeByte;
    pOut[3] = (BYTE)(fourthByte | (rcode & 0x0Fu));
    write_be16(pOut + 6, 1u); /* ANCOUNT */

    encLen = WinsEncodeNetbiosName(pName, nameLen, pOut + pos, outCap - pos);
    if (encLen == 0u || pos + encLen + 16u > outCap) {
        return 0u;
    }
    pos += encLen;
    write_be16(pOut + pos, (rcode == NMSMSGF_E_SUCCESS) ? 0x0020u : 0x000Au);
    pos += 2u;
    write_be16(pOut + pos, 0x0001u);
    pos += 2u;
    write_be32(pOut + pos, ttl);
    pos += 4u;
    write_be16(pOut + pos, 6u);
    pos += 2u;
    pOut[pos++] = nbFlagsHi;
    pOut[pos++] = 0x00u;
    write_be32(pOut + pos, ipAdd);
    pos += 4u;
    return pos;
}

WASM_EXPORT DWORD WinsFrmNamQueryRsp(WORD transId, BYTE rcode,
                                     const BYTE *pName, DWORD nameLen,
                                     BYTE fGroup, BYTE nodeTyp,
                                     DWORD ipAdd, DWORD ttl,
                                     BYTE *pOut, DWORD outCap)
{
    return wins_frm_nam_rsp(transId, RFC_NAM_QUERY_RSP_OPC_NO_T,
                            RFC_NAM_QUERY_RSP_4THB, rcode,
                            pName, nameLen, fGroup, nodeTyp, ipAdd, ttl,
                            pOut, outCap);
}

WASM_EXPORT DWORD WinsFrmNamRegRsp(WORD transId, BYTE rcode,
                                   const BYTE *pName, DWORD nameLen,
                                   BYTE fGroup, BYTE nodeTyp,
                                   DWORD ipAdd, DWORD ttl,
                                   BYTE *pOut, DWORD outCap)
{
    return wins_frm_nam_rsp(transId, RFC_NAM_REG_RSP_OPC,
                            RFC_NAM_REG_RSP_4THB, rcode,
                            pName, nameLen, fGroup, nodeTyp, ipAdd, ttl,
                            pOut, outCap);
}

WASM_EXPORT DWORD WinsFrmNamRelRsp(WORD transId, BYTE rcode,
                                   const BYTE *pName, DWORD nameLen,
                                   BYTE fGroup, BYTE nodeTyp, DWORD ipAdd,
                                   BYTE *pOut, DWORD outCap)
{
    return wins_frm_nam_rsp(transId, RFC_NAM_REL_RSP_OPC,
                            RFC_NAM_REL_RSP_4THB, rcode,
                            pName, nameLen, fGroup, nodeTyp, ipAdd, 0u,
                            pOut, outCap);
}

WASM_EXPORT DWORD WinsFrmWACK(WORD transId, const BYTE *pName, DWORD nameLen,
                              DWORD ttl, BYTE origFlagsHi, BYTE origFlagsLo,
                              BYTE *pOut, DWORD outCap)
{
    DWORD pos = NAME_HEADER_SIZE;
    DWORD encLen;

    if (pOut == NULL || outCap < NAME_HEADER_SIZE + 16u) {
        return 0u;
    }
    wins_memzero(pOut, NAME_HEADER_SIZE);
    write_be16(pOut + 0, transId);
    pOut[2] = RFC_WACK_OPCB;
    pOut[3] = 0x00u;
    write_be16(pOut + 6, 1u); /* ANCOUNT */

    encLen = WinsEncodeNetbiosName(pName, nameLen, pOut + pos, outCap - pos);
    if (encLen == 0u || pos + encLen + 12u > outCap) {
        return 0u;
    }
    pos += encLen;
    write_be16(pOut + pos, 0x0020u); /* TYPE = NB */
    pos += 2u;
    write_be16(pOut + pos, 0x0001u); /* CLASS = IN */
    pos += 2u;
    write_be32(pOut + pos, ttl);
    pos += 4u;
    write_be16(pOut + pos, 2u);      /* RDLENGTH = 2 */
    pos += 2u;
    pOut[pos++] = origFlagsHi;
    pOut[pos++] = origFlagsLo;
    return pos;
}

/* Header parser returning packed fields or individual values */
WASM_EXPORT DWORD WinsParseNamPktHeader(const BYTE *pMsg, DWORD msgLen,
                                        DWORD *pTransId, DWORD *pIsRsp,
                                        DWORD *pOpcode, DWORD *pRcode,
                                        DWORD *pQdCnt, DWORD *pAnCnt,
                                        DWORD *pNsCnt, DWORD *pArCnt)
{
    if (pMsg == NULL || msgLen < NAME_HEADER_SIZE) {
        return WINS_PKT_FORMAT_ERR;
    }
    if (pTransId != NULL) {
        *pTransId = (DWORD)read_be16(pMsg + 0);
    }
    if (pIsRsp != NULL) {
        *pIsRsp = (pMsg[2] & 0x80u) ? 1u : 0u;
    }
    if (pOpcode != NULL) {
        *pOpcode = (DWORD)((pMsg[2] & NMS_OPCODE_MASK) >> 3);
    }
    if (pRcode != NULL) {
        *pRcode = (DWORD)(pMsg[3] & 0x0Fu);
    }
    if (pQdCnt != NULL) {
        *pQdCnt = (DWORD)read_be16(pMsg + 4);
    }
    if (pAnCnt != NULL) {
        *pAnCnt = (DWORD)read_be16(pMsg + 6);
    }
    if (pNsCnt != NULL) {
        *pNsCnt = (DWORD)read_be16(pMsg + 8);
    }
    if (pArCnt != NULL) {
        *pArCnt = (DWORD)read_be16(pMsg + 10);
    }
    return WINS_SUCCESS;
}

/* Convenience scalar header accessors for JS wasm callers */
WASM_EXPORT DWORD WinsPktGetTransId(const BYTE *pMsg, DWORD msgLen)
{
    if (pMsg == NULL || msgLen < NAME_HEADER_SIZE) {
        return 0u;
    }
    return (DWORD)read_be16(pMsg + 0);
}

WASM_EXPORT DWORD WinsPktGetOpcode(const BYTE *pMsg, DWORD msgLen)
{
    if (pMsg == NULL || msgLen < NAME_HEADER_SIZE) {
        return NMSMSGF_E_INV_REQ;
    }
    return (DWORD)((pMsg[2] & NMS_OPCODE_MASK) >> 3);
}

WASM_EXPORT DWORD WinsPktGetRcode(const BYTE *pMsg, DWORD msgLen)
{
    if (pMsg == NULL || msgLen < NAME_HEADER_SIZE) {
        return NMSMSGF_E_FMT_ERR;
    }
    return (DWORD)(pMsg[3] & 0x0Fu);
}

WASM_EXPORT BOOL WinsPktIsResponse(const BYTE *pMsg, DWORD msgLen)
{
    if (pMsg == NULL || msgLen < NAME_HEADER_SIZE) {
        return FALSE;
    }
    return (pMsg[2] & 0x80u) ? TRUE : FALSE;
}

/* ---- Replication packet framing (rplmsgf.h) ---- */

WASM_EXPORT DWORD WinsRplFrmOpcode(BYTE opcode, BYTE *pOut, DWORD outCap)
{
    if (pOut == NULL || outCap < RPL_OPCODE_SIZE) {
        return 0u;
    }
    pOut[0] = 0u;
    pOut[1] = 0u;
    pOut[2] = 0u;
    pOut[3] = opcode;
    return RPL_OPCODE_SIZE;
}

WASM_EXPORT DWORD WinsRplGetOpcode(const BYTE *pMsg, DWORD msgLen)
{
    if (pMsg == NULL || msgLen < RPL_OPCODE_SIZE) {
        return 0xFFFFFFFFu;
    }
    return (DWORD)pMsg[3];
}

WASM_EXPORT DWORD WinsRplFrmAddVersMapReq(BYTE *pOut, DWORD outCap)
{
    if (pOut == NULL || outCap < 8u) {
        return 0u;
    }
    write_be32(pOut + 0, 8u);
    WinsRplFrmOpcode((BYTE)RPLMSGF_E_ADDVERSNO_MAP_REQ, pOut + 4, outCap - 4u);
    return 8u;
}

WASM_EXPORT DWORD WinsRplFrmSndEntriesReq(DWORD ownerIp,
                                          DWORD minLo, DWORD minHi,
                                          DWORD maxLo, DWORD maxHi,
                                          DWORD rplType,
                                          BYTE *pOut, DWORD outCap)
{
    if (pOut == NULL || outCap < 32u) {
        return 0u;
    }
    write_be32(pOut + 0, 32u);
    WinsRplFrmOpcode((BYTE)RPLMSGF_E_SNDENTRIES_REQ, pOut + 4, outCap - 4u);
    write_be32(pOut + 8, ownerIp);
    write_be32(pOut + 12, maxHi);
    write_be32(pOut + 16, maxLo);
    write_be32(pOut + 20, minHi);
    write_be32(pOut + 24, minLo);
    write_be32(pOut + 28, rplType);
    return 32u;
}

WASM_EXPORT DWORD WinsRplFrmUpdVersNoReq(const BYTE *pName, DWORD nameLen,
                                         BYTE *pOut, DWORD outCap)
{
    DWORD totalLen = 12u + nameLen;
    if (pName == NULL || pOut == NULL || nameLen > NMSDB_MAX_NAM_LEN || outCap < totalLen) {
        return 0u;
    }
    write_be32(pOut + 0, totalLen);
    WinsRplFrmOpcode((BYTE)RPLMSGF_E_UPDVERSNO_REQ, pOut + 4, outCap - 4u);
    write_be32(pOut + 8, nameLen);
    wins_memcpy(pOut + 12, pName, nameLen);
    return totalLen;
}

WASM_EXPORT DWORD WinsRplFrmUpdVersNoRsp(BYTE rcode, BYTE *pOut, DWORD outCap)
{
    if (pOut == NULL || outCap < 9u) {
        return 0u;
    }
    write_be32(pOut + 0, 9u);
    WinsRplFrmOpcode((BYTE)RPLMSGF_E_UPDVERSNO_RSP, pOut + 4, outCap - 4u);
    pOut[8] = rcode;
    return 9u;
}

/* ---- Standalone multi-homed IP list (add/remove/dedup) ---- */

WASM_EXPORT void WinsIpListReset(void)
{
    wins_memzero(&g_ipList, sizeof(g_ipList));
}

WASM_EXPORT DWORD WinsIpListCount(void)
{
    return g_ipList.count;
}

WASM_EXPORT BOOL WinsIpListContains(DWORD ipAdd)
{
    DWORD i;
    for (i = 0; i < g_ipList.count; i++) {
        if (g_ipList.adds[i] == ipAdd) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT DWORD WinsIpListAdd(DWORD ipAdd)
{
    DWORD i;
    for (i = 0; i < g_ipList.count; i++) {
        if (g_ipList.adds[i] == ipAdd) {
            return NMSDB_SUCCESS; /* dedup */
        }
    }
    if (g_ipList.count >= NMSDB_MAX_MEMS_IN_GRP) {
        return NMSDB_ADD_LMT_IN_GRP_REACHED;
    }
    g_ipList.adds[g_ipList.count++] = ipAdd;
    return NMSDB_SUCCESS;
}

WASM_EXPORT DWORD WinsIpListRemove(DWORD ipAdd)
{
    DWORD i;
    for (i = 0; i < g_ipList.count; i++) {
        if (g_ipList.adds[i] == ipAdd) {
            DWORD j;
            for (j = i + 1u; j < g_ipList.count; j++) {
                g_ipList.adds[j - 1u] = g_ipList.adds[j];
            }
            g_ipList.count -= 1u;
            g_ipList.adds[g_ipList.count] = 0u;
            return NMSDB_SUCCESS;
        }
    }
    return NMSDB_NO_SUCH_ROW;
}

WASM_EXPORT DWORD WinsIpListGet(DWORD index)
{
    if (index >= g_ipList.count) {
        return 0u;
    }
    return g_ipList.adds[index];
}

/* ---- Replication owner table (NmsDbOwnAddTbl) ---- */

WASM_EXPORT void WinsOwnerReset(void)
{
    wins_memzero(g_ownerPool, sizeof(g_ownerPool));
}

WASM_EXPORT DWORD WinsOwnerSet(DWORD ownerId, DWORD ownerIp, BYTE state,
                               DWORD maxVersLo, DWORD maxVersHi,
                               DWORD startVersLo, DWORD startVersHi,
                               DWORD uid)
{
    WINS_OWNER_ENTRY *e;
    if (ownerId >= WINS_OWNER_POOL_SIZE) {
        return WINS_OWNER_LIMIT_REACHED;
    }
    e = &g_ownerPool[ownerId];
    e->inUse = 1u;
    e->state = state;
    e->ownerIp = ownerIp;
    e->maxVersNo = make_i64(maxVersLo, maxVersHi);
    e->startVersNo = make_i64(startVersLo, startVersHi);
    e->uid = uid;
    e->memberPrec = ownerId;
    return WINS_SUCCESS;
}

WASM_EXPORT DWORD WinsOwnerGetState(DWORD ownerId)
{
    if (ownerId >= WINS_OWNER_POOL_SIZE || !g_ownerPool[ownerId].inUse) {
        return NMSDB_E_WINS_DELETED;
    }
    return (DWORD)g_ownerPool[ownerId].state;
}

WASM_EXPORT DWORD WinsOwnerGetIp(DWORD ownerId)
{
    if (ownerId >= WINS_OWNER_POOL_SIZE || !g_ownerPool[ownerId].inUse) {
        return 0u;
    }
    return g_ownerPool[ownerId].ownerIp;
}

WASM_EXPORT DWORD WinsOwnerGetMaxVersLo(DWORD ownerId)
{
    if (ownerId >= WINS_OWNER_POOL_SIZE || !g_ownerPool[ownerId].inUse) {
        return 0u;
    }
    return (DWORD)((ULONGLONG)g_ownerPool[ownerId].maxVersNo & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD WinsOwnerGetMaxVersHi(DWORD ownerId)
{
    if (ownerId >= WINS_OWNER_POOL_SIZE || !g_ownerPool[ownerId].inUse) {
        return 0u;
    }
    return (DWORD)(((ULONGLONG)g_ownerPool[ownerId].maxVersNo >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT BOOL WinsOwnerNeedsPull(DWORD ownerId, DWORD remoteMaxLo, DWORD remoteMaxHi)
{
    LONGLONG remoteMax;
    if (ownerId >= WINS_OWNER_POOL_SIZE || !g_ownerPool[ownerId].inUse) {
        return FALSE;
    }
    if (g_ownerPool[ownerId].state != NMSDB_E_WINS_ACTIVE) {
        return FALSE;
    }
    remoteMax = make_i64(remoteMaxLo, remoteMaxHi);
    return (remoteMax > g_ownerPool[ownerId].maxVersNo) ? TRUE : FALSE;
}

WASM_EXPORT int32_t WinsOwnerFindByIp(DWORD ownerIp)
{
    DWORD i;
    for (i = 0; i < WINS_OWNER_POOL_SIZE; i++) {
        if (g_ownerPool[i].inUse && g_ownerPool[i].ownerIp == ownerIp) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD WinsOwnerCount(void)
{
    DWORD i;
    DWORD count = 0u;
    for (i = 0; i < WINS_OWNER_POOL_SIZE; i++) {
        if (g_ownerPool[i].inUse) {
            count++;
        }
    }
    return count;
}

/* ---- Static name database pool (register/refresh/release/query/scavenge) ---- */

static int32_t db_find_index(const BYTE *pName, DWORD nameLen, DWORD hash)
{
    DWORD i;
    for (i = 0; i < WINS_DB_POOL_SIZE; i++) {
        WINS_DB_ENTRY *e = &g_dbPool[i];
        if (e->inUse && e->hash == hash &&
            wins_name_eq(e->name, e->nameLen, pName, nameLen)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t db_alloc_slot(void)
{
    DWORD i;
    for (i = 0; i < WINS_DB_POOL_SIZE; i++) {
        if (!g_dbPool[i].inUse) {
            return (int32_t)i;
        }
    }
    return -1;
}

static BOOL entry_has_ip(const WINS_DB_ENTRY *e, DWORD ipAdd)
{
    DWORD i;
    for (i = 0; i < e->noOfAdds; i++) {
        if (e->adds[i] == ipAdd) {
            return TRUE;
        }
    }
    return FALSE;
}

static DWORD entry_add_ip(WINS_DB_ENTRY *e, DWORD ipAdd)
{
    if (entry_has_ip(e, ipAdd)) {
        return NMSDB_SUCCESS;
    }
    if (e->noOfAdds >= NMSDB_MAX_MEMS_IN_GRP) {
        return NMSDB_ADD_LMT_IN_GRP_REACHED;
    }
    e->adds[e->noOfAdds++] = ipAdd;
    return NMSDB_SUCCESS;
}

static DWORD entry_remove_ip(WINS_DB_ENTRY *e, DWORD ipAdd)
{
    DWORD i;
    for (i = 0; i < e->noOfAdds; i++) {
        if (e->adds[i] == ipAdd) {
            DWORD j;
            for (j = i + 1u; j < e->noOfAdds; j++) {
                e->adds[j - 1u] = e->adds[j];
            }
            e->noOfAdds -= 1u;
            e->adds[e->noOfAdds] = 0u;
            return NMSDB_SUCCESS;
        }
    }
    return NMSDB_NO_SUCH_ROW;
}

WASM_EXPORT void WinsDbReset(void)
{
    wins_memzero(g_dbPool, sizeof(g_dbPool));
    g_myMaxVersNo = 0;
}

WASM_EXPORT DWORD WinsDbRegister(const BYTE *pName, DWORD nameLen,
                                 DWORD ipAdd, BYTE entTyp, BYTE nodeTyp,
                                 BYTE fStatic, BYTE fLocal,
                                 DWORD ownerId, DWORD nowSec)
{
    DWORD hash;
    int32_t idx;
    WINS_DB_ENTRY *e;

    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return WINS_BAD_RECORD;
    }

    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);

    if (idx >= 0) {
        BYTE curType;
        BYTE curState;
        e = &g_dbPool[idx];
        curType = WinsFlagGetType(e->flags);
        curState = WinsFlagGetState(e->flags);

        if (curType == NMSDB_UNIQUE_ENTRY && entTyp == NMSDB_UNIQUE_ENTRY) {
            if (curState == NMSDB_E_ACTIVE &&
                e->noOfAdds > 0u && e->adds[0] != ipAdd) {
                return NMSDB_CONFLICT;
            }
            e->adds[0] = ipAdd;
            e->noOfAdds = 1u;
            e->flags = WinsPackEntryFlags(entTyp, (BYTE)NMSDB_E_ACTIVE,
                                          fLocal, nodeTyp, fStatic);
            e->ownerId = ownerId;
            e->timeStamp = nowSec;
            e->versNo = wins_next_version();
            return NMSDB_SUCCESS;
        }

        if ((curType == NMSDB_NORM_GRP_ENTRY ||
             curType == NMSDB_SPEC_GRP_ENTRY ||
             curType == NMSDB_MULTIHOMED_ENTRY) &&
            (entTyp == NMSDB_NORM_GRP_ENTRY ||
             entTyp == NMSDB_SPEC_GRP_ENTRY ||
             entTyp == NMSDB_MULTIHOMED_ENTRY)) {
            DWORD addRc = entry_add_ip(e, ipAdd);
            e->flags = WinsPackEntryFlags(entTyp, (BYTE)NMSDB_E_ACTIVE,
                                          fLocal, nodeTyp, fStatic);
            e->ownerId = ownerId;
            e->timeStamp = nowSec;
            e->versNo = wins_next_version();
            return addRc;
        }

        /* Unique vs group mismatch on an active record is a conflict. */
        if (curState == NMSDB_E_ACTIVE) {
            return NMSDB_CONFLICT;
        }

        /* Overwrite released/tombstoned record with new registration. */
        e->adds[0] = ipAdd;
        e->noOfAdds = 1u;
        e->flags = WinsPackEntryFlags(entTyp, (BYTE)NMSDB_E_ACTIVE,
                                      fLocal, nodeTyp, fStatic);
        e->ownerId = ownerId;
        e->timeStamp = nowSec;
        e->versNo = wins_next_version();
        return NMSDB_SUCCESS;
    }

    idx = db_alloc_slot();
    if (idx < 0) {
        return WINS_OUT_OF_MEM;
    }
    e = &g_dbPool[idx];
    wins_memzero(e, sizeof(*e));
    e->inUse = 1u;
    e->hash = hash;
    e->nameLen = nameLen;
    wins_memcpy(e->name, pName, nameLen);
    e->flags = WinsPackEntryFlags(entTyp, (BYTE)NMSDB_E_ACTIVE,
                                  fLocal, nodeTyp, fStatic);
    e->ownerId = ownerId;
    e->timeStamp = nowSec;
    e->versNo = wins_next_version();
    e->adds[0] = ipAdd;
    e->noOfAdds = 1u;
    return NMSDB_SUCCESS;
}

WASM_EXPORT DWORD WinsDbRefresh(const BYTE *pName, DWORD nameLen,
                                DWORD ipAdd, DWORD nowSec)
{
    DWORD hash;
    int32_t idx;
    WINS_DB_ENTRY *e;

    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return WINS_BAD_RECORD;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return NMSDB_NO_SUCH_ROW;
    }
    e = &g_dbPool[idx];
    if (!entry_has_ip(e, ipAdd)) {
        return NMSDB_CONFLICT;
    }
    if (WinsFlagGetState(e->flags) == NMSDB_E_TOMBSTONE) {
        e->versNo = wins_next_version();
    }
    e->flags = WinsFlagSetState(e->flags, (BYTE)NMSDB_E_ACTIVE);
    e->timeStamp = nowSec;
    return NMSDB_SUCCESS;
}

WASM_EXPORT DWORD WinsDbRelease(const BYTE *pName, DWORD nameLen,
                                DWORD ipAdd, BYTE fAdmin, DWORD nowSec)
{
    DWORD hash;
    int32_t idx;
    WINS_DB_ENTRY *e;

    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return WINS_BAD_RECORD;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return NMSDB_NO_SUCH_ROW;
    }
    e = &g_dbPool[idx];
    if (!fAdmin && !entry_has_ip(e, ipAdd)) {
        return NMSDB_CONFLICT;
    }
    if (WinsFlagGetState(e->flags) == NMSDB_E_ACTIVE) {
        e->flags = WinsFlagSetState(e->flags, (BYTE)NMSDB_E_RELEASED);
        e->timeStamp = nowSec;
        e->versNo = wins_next_version();
    }
    return NMSDB_SUCCESS;
}

WASM_EXPORT DWORD WinsDbAddIp(const BYTE *pName, DWORD nameLen, DWORD ipAdd)
{
    DWORD hash;
    int32_t idx;
    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return WINS_BAD_RECORD;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return NMSDB_NO_SUCH_ROW;
    }
    return entry_add_ip(&g_dbPool[idx], ipAdd);
}

WASM_EXPORT DWORD WinsDbRemoveIp(const BYTE *pName, DWORD nameLen, DWORD ipAdd)
{
    DWORD hash;
    int32_t idx;
    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return WINS_BAD_RECORD;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return NMSDB_NO_SUCH_ROW;
    }
    return entry_remove_ip(&g_dbPool[idx], ipAdd);
}

WASM_EXPORT DWORD WinsDbQuery(const BYTE *pName, DWORD nameLen,
                              DWORD *pOutIp, DWORD *pOutFlags,
                              DWORD *pOutVersLo, DWORD *pOutVersHi,
                              DWORD *pOutAddCount)
{
    DWORD hash;
    int32_t idx;
    WINS_DB_ENTRY *e;

    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return WINS_BAD_RECORD;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return NMSDB_NO_SUCH_ROW;
    }
    e = &g_dbPool[idx];
    if (WinsFlagGetState(e->flags) != NMSDB_E_ACTIVE) {
        return NMSDB_NO_SUCH_ROW;
    }
    if (pOutIp != NULL) {
        *pOutIp = (e->noOfAdds > 0u) ? e->adds[0] : 0u;
    }
    if (pOutFlags != NULL) {
        *pOutFlags = (DWORD)e->flags;
    }
    if (pOutVersLo != NULL) {
        *pOutVersLo = (DWORD)((ULONGLONG)e->versNo & 0xFFFFFFFFu);
    }
    if (pOutVersHi != NULL) {
        *pOutVersHi = (DWORD)(((ULONGLONG)e->versNo >> 32) & 0xFFFFFFFFu);
    }
    if (pOutAddCount != NULL) {
        *pOutAddCount = e->noOfAdds;
    }
    return NMSDB_SUCCESS;
}

WASM_EXPORT DWORD WinsDbQueryIp(const BYTE *pName, DWORD nameLen)
{
    DWORD ip = 0u;
    if (WinsDbQuery(pName, nameLen, &ip, NULL, NULL, NULL, NULL) != NMSDB_SUCCESS) {
        return 0u;
    }
    return ip;
}

WASM_EXPORT DWORD WinsDbQueryAddAt(const BYTE *pName, DWORD nameLen, DWORD index)
{
    DWORD hash;
    int32_t idx;
    WINS_DB_ENTRY *e;

    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return 0u;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return 0u;
    }
    e = &g_dbPool[idx];
    if (index >= e->noOfAdds) {
        return 0u;
    }
    return e->adds[index];
}

WASM_EXPORT DWORD WinsDbQueryAddCount(const BYTE *pName, DWORD nameLen)
{
    DWORD hash;
    int32_t idx;
    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return 0u;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return 0u;
    }
    return g_dbPool[idx].noOfAdds;
}

WASM_EXPORT DWORD WinsDbGetEntryState(const BYTE *pName, DWORD nameLen)
{
    DWORD hash;
    int32_t idx;
    if (pName == NULL || nameLen == 0u || nameLen > NMSDB_MAX_NAM_LEN) {
        return NMSDB_E_DELETED;
    }
    hash = WinsHashName(pName, nameLen);
    idx = db_find_index(pName, nameLen, hash);
    if (idx < 0) {
        return NMSDB_E_DELETED;
    }
    return (DWORD)WinsFlagGetState(g_dbPool[idx].flags);
}

WASM_EXPORT DWORD WinsDbScavenge(DWORD nowSec, DWORD refreshInterval,
                                 DWORD tombstoneInterval, DWORD tombstoneTimeout)
{
    DWORD i;
    DWORD changed = 0u;

    for (i = 0; i < WINS_DB_POOL_SIZE; i++) {
        WINS_DB_ENTRY *e = &g_dbPool[i];
        BYTE state;
        DWORD age;

        if (!e->inUse) {
            continue;
        }
        /* Static records are never scavenged out of the database. */
        if (WinsFlagIsStatic(e->flags)) {
            continue;
        }
        if (nowSec < e->timeStamp) {
            continue;
        }
        age = nowSec - e->timeStamp;
        state = WinsFlagGetState(e->flags);

        if (state == NMSDB_E_ACTIVE) {
            if (age >= refreshInterval) {
                e->flags = WinsFlagSetState(e->flags, (BYTE)NMSDB_E_RELEASED);
                e->timeStamp = nowSec;
                changed++;
            }
        } else if (state == NMSDB_E_RELEASED) {
            if (age >= tombstoneInterval) {
                e->flags = WinsFlagSetState(e->flags, (BYTE)NMSDB_E_TOMBSTONE);
                e->timeStamp = nowSec;
                e->versNo = wins_next_version();
                changed++;
            }
        } else if (state == NMSDB_E_TOMBSTONE) {
            if (age >= tombstoneTimeout) {
                wins_memzero(e, sizeof(*e));
                changed++;
            }
        }
    }
    return changed;
}

WASM_EXPORT DWORD WinsDbCountByState(BYTE state)
{
    DWORD i;
    DWORD count = 0u;
    for (i = 0; i < WINS_DB_POOL_SIZE; i++) {
        if (g_dbPool[i].inUse && WinsFlagGetState(g_dbPool[i].flags) == state) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD WinsDbGetSlotCount(void)
{
    DWORD i;
    DWORD count = 0u;
    for (i = 0; i < WINS_DB_POOL_SIZE; i++) {
        if (g_dbPool[i].inUse) {
            count++;
        }
    }
    return count;
}
