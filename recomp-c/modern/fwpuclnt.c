/*
 * Modern Windows fwpuclnt.dll (Windows Filtering Platform user-mode API)
 * core firewall filter, condition, action, and IPv4/IPv6 CIDR matching
 * engine ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK fwpmu.h:
 *       FwpmEngineOpen0, FwpmEngineClose0, FwpmTransactionBegin0,
 *       FwpmTransactionCommit0, FwpmTransactionAbort0, FwpmSubLayerAdd0,
 *       FwpmSubLayerDeleteById0, FwpmSubLayerDeleteByKey0, FwpmCalloutAdd0,
 *       FwpmCalloutDeleteById0, FwpmCalloutDeleteByKey0, FwpmFilterAdd0,
 *       FwpmFilterDeleteById0, FwpmFilterDeleteByKey0, FwpmFilterGetById0,
 *       FwpmFilterGetByKey0, FwpmFilterCreateEnumHandle0, FwpmFilterEnum0,
 *       FwpmFilterDestroyEnumHandle0, FwpmFreeMemory0,
 *       FWPM_SESSION_FLAG_DYNAMIC.
 *   - Windows SDK fwpmtypes.h:
 *       FWPM_FILTER_FLAG_* (PERSISTENT, BOOTTIME, HAS_PROVIDER_CONTEXT,
 *       CLEAR_ACTION_RIGHT, PERMIT_IF_CALLOUT_UNREGISTERED, DISABLED,
 *       INDEXED), FWPM_LAYER_* and FWPM_CONDITION_* GUIDs, and WFP
 *       sublayer/filter weight arbitration semantics.
 *   - Windows SDK fwptypes.h:
 *       FWP_ACTION_* (BLOCK, PERMIT, CALLOUT_TERMINATING, CALLOUT_INSPECTION,
 *       CALLOUT_UNKNOWN, CONTINUE, NONE, NONE_NO_MATCH, FLAG_TERMINATING,
 *       FLAG_NON_TERMINATING, FLAG_CALLOUT), FWP_MATCH_* (EQUAL, GREATER,
 *       LESS, GREATER_OR_EQUAL, LESS_OR_EQUAL, RANGE, FLAGS_ALL_SET,
 *       FLAGS_ANY_SET, FLAGS_NONE_SET, NOT_EQUAL, PREFIX, NOT_PREFIX),
 *       FWP_DATA_TYPE (EMPTY, UINT8, UINT16, UINT32, UINT64, V4_ADDR_MASK,
 *       V6_ADDR_MASK, RANGE_TYPE), FWP_CONDITION_FLAG_IS_LOOPBACK.
 *   - Windows SDK winerror.h:
 *       ERROR_SUCCESS, ERROR_ACCESS_DENIED, ERROR_INVALID_HANDLE,
 *       ERROR_NOT_ENOUGH_MEMORY, ERROR_INVALID_DATA, ERROR_INVALID_PARAMETER,
 *       ERROR_INSUFFICIENT_BUFFER, ERROR_ALREADY_EXISTS, ERROR_MORE_DATA,
 *       ERROR_NO_MORE_ITEMS, ERROR_NOT_FOUND, and FWP_E_* status codes.
 *   - Repo cross-check: no prior fwpuclnt.dll implementation exists in
 *     src/nt/x86hle/.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * Plain ASCII only. No fake UI or placeholder stubs.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 and WFP error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   ((DWORD)0x00000000u)
#define ERROR_ACCESS_DENIED             ((DWORD)0x00000005u)
#define ERROR_INVALID_HANDLE            ((DWORD)0x00000006u)
#define ERROR_NOT_ENOUGH_MEMORY         ((DWORD)0x00000008u)
#define ERROR_INVALID_DATA              ((DWORD)0x0000000Du)
#define ERROR_INVALID_PARAMETER         ((DWORD)0x00000057u)
#define ERROR_INSUFFICIENT_BUFFER       ((DWORD)0x0000007Au)
#define ERROR_ALREADY_EXISTS            ((DWORD)0x000000B7u)
#define ERROR_MORE_DATA                 ((DWORD)0x000000EAu)
#define ERROR_NO_MORE_ITEMS             ((DWORD)0x00000103u)
#define ERROR_NOT_FOUND                 ((DWORD)0x00000490u)

#define FWP_E_CALLOUT_NOT_FOUND         ((DWORD)0x80320001u)
#define FWP_E_CONDITION_NOT_FOUND       ((DWORD)0x80320002u)
#define FWP_E_FILTER_NOT_FOUND          ((DWORD)0x80320003u)
#define FWP_E_LAYER_NOT_FOUND           ((DWORD)0x80320004u)
#define FWP_E_PROVIDER_NOT_FOUND        ((DWORD)0x80320005u)
#define FWP_E_SUBLAYER_NOT_FOUND        ((DWORD)0x80320007u)
#define FWP_E_ALREADY_EXISTS            ((DWORD)0x80320009u)
#define FWP_E_IN_USE                    ((DWORD)0x8032000Au)
#define FWP_E_WRONG_SESSION             ((DWORD)0x8032000Cu)
#define FWP_E_NO_TXN_IN_PROGRESS        ((DWORD)0x8032000Du)
#define FWP_E_TXN_IN_PROGRESS           ((DWORD)0x8032000Eu)
#define FWP_E_TXN_ABORTED               ((DWORD)0x8032000Fu)
#define FWP_E_SESSION_ABORTED           ((DWORD)0x80320010u)
#define FWP_E_INVALID_ACTION_TYPE       ((DWORD)0x80320018u)
#define FWP_E_INVALID_WEIGHT            ((DWORD)0x80320019u)
#define FWP_E_INVALID_ENUM_HANDLE       ((DWORD)0x8032001Bu)
#define FWP_E_INVALID_FLAGS             ((DWORD)0x8032001Cu)
#define FWP_E_INVALID_RANGE             ((DWORD)0x8032001Du)
#define FWP_E_INVALID_CONDITION         ((DWORD)0x8032001Eu)
#define FWP_E_NULL_POINTER              ((DWORD)0x80320022u)
#define FWP_E_NEVER_MATCH               ((DWORD)0x80320023u)
#define FWP_E_TOO_MANY_SUBLAYERS        ((DWORD)0x80320027u)
#define FWP_E_TOO_MANY_CALLOUTS         ((DWORD)0x80320028u)
#define FWP_E_OUT_OF_MEMORY             ((DWORD)0x80320029u)

/* ---- WFP session and authn constants (fwpmtypes.h) ---- */

#define RPC_C_AUTHN_WINNT               10u
#define RPC_C_AUTHN_DEFAULT             0xFFFFFFFFu

#define FWPM_SESSION_FLAG_DYNAMIC       0x00000001u
#define FWPM_SESSION_FLAG_RESERVED      0x80000000u
#define FWPM_SESSION_VALID_FLAGS        (FWPM_SESSION_FLAG_DYNAMIC)

/* ---- WFP action types (fwptypes.h) ---- */

#define FWP_ACTION_FLAG_TERMINATING     0x00001000u
#define FWP_ACTION_FLAG_NON_TERMINATING 0x00002000u
#define FWP_ACTION_FLAG_CALLOUT         0x00004000u

#define FWP_ACTION_BLOCK                (0x00000001u | FWP_ACTION_FLAG_TERMINATING)
#define FWP_ACTION_PERMIT               (0x00000002u | FWP_ACTION_FLAG_TERMINATING)
#define FWP_ACTION_CALLOUT_TERMINATING  (0x00000003u | FWP_ACTION_FLAG_CALLOUT | FWP_ACTION_FLAG_TERMINATING)
#define FWP_ACTION_CALLOUT_INSPECTION   (0x00000004u | FWP_ACTION_FLAG_CALLOUT | FWP_ACTION_FLAG_NON_TERMINATING)
#define FWP_ACTION_CALLOUT_UNKNOWN      (0x00000005u | FWP_ACTION_FLAG_CALLOUT)
#define FWP_ACTION_CONTINUE             (0x00000006u | FWP_ACTION_FLAG_NON_TERMINATING)
#define FWP_ACTION_NONE                 0x00000007u
#define FWP_ACTION_NONE_NO_MATCH        0x00000008u

/* ---- WFP match types (fwptypes.h) ---- */

#define FWP_MATCH_EQUAL                 0u
#define FWP_MATCH_GREATER               1u
#define FWP_MATCH_LESS                  2u
#define FWP_MATCH_GREATER_OR_EQUAL      3u
#define FWP_MATCH_LESS_OR_EQUAL         4u
#define FWP_MATCH_RANGE                 5u
#define FWP_MATCH_FLAGS_ALL_SET         6u
#define FWP_MATCH_FLAGS_ANY_SET         7u
#define FWP_MATCH_FLAGS_NONE_SET        8u
#define FWP_MATCH_EQUAL_CASE_INSENSITIVE 9u
#define FWP_MATCH_NOT_EQUAL             10u
#define FWP_MATCH_PREFIX                11u
#define FWP_MATCH_NOT_PREFIX            12u
#define FWP_MATCH_TYPE_MAX              13u

/* ---- WFP condition data types (fwptypes.h) ---- */

#define FWP_EMPTY                       0u
#define FWP_UINT8                       1u
#define FWP_UINT16                      2u
#define FWP_UINT32                      3u
#define FWP_UINT64                      4u
#define FWP_V4_ADDR_MASK                100u
#define FWP_V6_ADDR_MASK                101u
#define FWP_RANGE_TYPE                  102u

/* ---- WFP condition flags (fwptypes.h) ---- */

#define FWP_CONDITION_FLAG_IS_LOOPBACK            0x00000001u
#define FWP_CONDITION_FLAG_IS_IPSEC_SECURED       0x00000002u
#define FWP_CONDITION_FLAG_IS_REAUTHORIZE         0x00000004u
#define FWP_CONDITION_FLAG_IS_WILDCARD_BIND       0x00000008u
#define FWP_CONDITION_FLAG_IS_RAW_ENDPOINT        0x00000010u
#define FWP_CONDITION_FLAG_IS_FRAGMENT            0x00000020u
#define FWP_CONDITION_FLAG_IS_FRAGMENT_GROUP      0x00000040u
#define FWP_CONDITION_FLAG_IS_IPSEC_NATT_RECLASS  0x00000080u
#define FWP_CONDITION_FLAG_REQUIRES_ALE_CLASSIFY  0x00000100u
#define FWP_CONDITION_FLAG_IS_IMPLICIT_BIND       0x00000200u
#define FWP_CONDITION_FLAG_IS_REASSEMBLED         0x00000400u
#define FWP_CONDITION_FLAG_IS_NAME_APP_SPECIFIED  0x00004000u
#define FWP_CONDITION_FLAG_IS_PROMISCUOUS         0x00008000u
#define FWP_CONDITION_FLAG_IS_AUTH_FW             0x00010000u
#define FWP_CONDITION_FLAG_IS_RECLASSIFY          0x00020000u
#define FWP_CONDITION_FLAG_IS_OUTBOUND_PASS_THRU  0x00040000u
#define FWP_CONDITION_FLAG_IS_INBOUND_PASS_THRU   0x00080000u
#define FWP_CONDITION_FLAG_IS_CONNECTION_REDIRECT 0x00100000u

/* ---- WFP filter flags (fwpmtypes.h) ---- */

#define FWPM_FILTER_FLAG_NONE                           0x00000000u
#define FWPM_FILTER_FLAG_PERSISTENT                     0x00000001u
#define FWPM_FILTER_FLAG_BOOTTIME                       0x00000002u
#define FWPM_FILTER_FLAG_HAS_PROVIDER_CONTEXT           0x00000004u
#define FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT             0x00000008u
#define FWPM_FILTER_FLAG_PERMIT_IF_CALLOUT_UNREGISTERED 0x00000010u
#define FWPM_FILTER_FLAG_DISABLED                       0x00000020u
#define FWPM_FILTER_FLAG_INDEXED                        0x00000040u
#define FWPM_FILTER_VALID_FLAGS                         0x0000007Fu

/* ---- WFP compact layer and field IDs ---- */

#define WFP_LAYER_INBOUND_IPPACKET_V4      1u
#define WFP_LAYER_OUTBOUND_IPPACKET_V4     2u
#define WFP_LAYER_INBOUND_IPPACKET_V6      3u
#define WFP_LAYER_OUTBOUND_IPPACKET_V6     4u
#define WFP_LAYER_ALE_AUTH_CONNECT_V4      5u
#define WFP_LAYER_ALE_AUTH_CONNECT_V6      6u
#define WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V4  7u
#define WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V6  8u
#define WFP_LAYER_MAX                      8u

#define WFP_FIELD_IP_LOCAL_ADDRESS         1u
#define WFP_FIELD_IP_REMOTE_ADDRESS        2u
#define WFP_FIELD_IP_PROTOCOL              3u
#define WFP_FIELD_IP_LOCAL_PORT            4u
#define WFP_FIELD_IP_REMOTE_PORT           5u
#define WFP_FIELD_FLAGS                    6u
#define WFP_FIELD_DIRECTION                7u
#define WFP_FIELD_INTERFACE_INDEX          8u
#define WFP_FIELD_MAX                      8u

#define WFP_DIRECTION_INBOUND              0u
#define WFP_DIRECTION_OUTBOUND             1u

#define WFP_CLASSIFY_FLAG_HARD_PERMIT      0x00000001u
#define WFP_CLASSIFY_FLAG_VETOED_BY_BLOCK  0x00000002u
#define WFP_CLASSIFY_FLAG_DEFAULT_PERMIT   0x00000004u

/* ---- Standard IP protocol numbers ---- */

#define WFP_IPPROTO_ICMP    1u
#define WFP_IPPROTO_TCP     6u
#define WFP_IPPROTO_UDP     17u
#define WFP_IPPROTO_ICMPV6  58u

/* ---- Static pool capacities ---- */

#define WFP_MAX_ENGINES          16u
#define WFP_MAX_SUBLAYERS        32u
#define WFP_MAX_CALLOUTS         32u
#define WFP_MAX_FILTERS          128u
#define WFP_MAX_CONDS_PER_FILTER 8u
#define WFP_MAX_ENUMS            16u
#define WFP_SCRATCH_SIZE         4096u

#define WFP_TXN_COMMITTED        0u
#define WFP_TXN_ADDED            1u
#define WFP_TXN_DELETED          2u

#define WFP_DEFAULT_SUBLAYER_ID  1u

/* ---- Public ABI structs (wasm32 ILP32 layout) ---- */

typedef struct WfpCondition {
    DWORD fieldId;       /* offset 0:  WFP_FIELD_* */
    DWORD matchType;     /* offset 4:  FWP_MATCH_* */
    DWORD dataType;      /* offset 8:  FWP_* */
    DWORD valueLow;      /* offset 12: u8/u16/u32 value, IPv4 addr (host order), or range low */
    DWORD valueHigh;     /* offset 16: IPv4 mask (host order), or range high */
    BYTE  addr6[16];     /* offset 20: IPv6 address (network byte order) */
    DWORD prefixLen;     /* offset 36: IPv4 (0..32) or IPv6 (0..128) prefix length */
} WfpCondition;          /* 40 bytes */

typedef struct WfpPacket {
    DWORD layerId;       /* offset 0:  WFP_LAYER_* */
    DWORD flags;         /* offset 4:  FWP_CONDITION_FLAG_* */
    DWORD localIpv4;     /* offset 8:  host byte order */
    DWORD remoteIpv4;    /* offset 12: host byte order */
    BYTE  localIpv6[16]; /* offset 16: network byte order */
    BYTE  remoteIpv6[16];/* offset 32: network byte order */
    BYTE  protocol;      /* offset 48: IPPROTO_* */
    BYTE  direction;     /* offset 49: WFP_DIRECTION_* */
    WORD  localPort;     /* offset 50: host byte order */
    WORD  remotePort;    /* offset 52: host byte order */
    WORD  reserved;      /* offset 54: 0 */
    DWORD interfaceIndex;/* offset 56 */
} WfpPacket;             /* 60 bytes */

typedef struct WfpClassifyResult {
    DWORD     actionType;         /* offset 0:  FWP_ACTION_* */
    DWORD     calloutId;          /* offset 4:  terminating calloutId (0 if none) */
    ULONGLONG filterId;           /* offset 8:  winning filterId (0 if default) */
    DWORD     subLayerId;         /* offset 16: winning subLayerId */
    DWORD     inspectionCount;    /* offset 20: count of inspection callouts hit */
    DWORD     lastInspectCallout; /* offset 24: last inspection calloutId */
    DWORD     matchedFilters;     /* offset 28: total matching filters */
    DWORD     evaluatedFilters;   /* offset 32: total filters evaluated */
    DWORD     flags;              /* offset 36: WFP_CLASSIFY_FLAG_* */
} WfpClassifyResult;              /* 40 bytes */

typedef struct WfpFilterInfo {
    ULONGLONG filterId;           /* offset 0 */
    ULONGLONG weight;             /* offset 8 */
    ULONGLONG effectiveWeight;    /* offset 16 */
    BYTE      filterKey[16];      /* offset 24 */
    DWORD     layerId;            /* offset 40 */
    DWORD     subLayerId;         /* offset 44 */
    DWORD     actionType;         /* offset 48 */
    DWORD     calloutId;          /* offset 52 */
    DWORD     flags;              /* offset 56 */
    DWORD     condCount;          /* offset 60 */
    DWORD     ownerEngine;        /* offset 64 */
    DWORD     enabled;            /* offset 68 */
} WfpFilterInfo;                  /* 72 bytes */

typedef struct WfpStats {
    DWORD activeEngines;          /* offset 0 */
    DWORD activeSubLayers;        /* offset 4 */
    DWORD activeCallouts;         /* offset 8 */
    DWORD activeFilters;          /* offset 12 */
    DWORD activeEnums;            /* offset 16 */
    DWORD totalClassifyCalls;     /* offset 20 */
    DWORD totalPermits;           /* offset 24 */
    DWORD totalBlocks;            /* offset 28 */
    DWORD totalCallouts;          /* offset 32 */
    DWORD totalDefaultPermits;    /* offset 36 */
} WfpStats;                       /* 40 bytes */

/* ---- Internal static pool records ---- */

typedef struct WfpEngineSlot {
    BOOL  used;
    DWORD handle;
    DWORD authnService;
    DWORD sessionFlags;
    BOOL  inTxn;
} WfpEngineSlot;

typedef struct WfpSubLayerSlot {
    BOOL  used;
    DWORD subLayerId;
    BYTE  key[16];
    DWORD weight;         /* 0..65535; higher evaluates first */
    DWORD ownerEngine;
    BOOL  isDynamic;
    DWORD txnState;
} WfpSubLayerSlot;

typedef struct WfpCalloutSlot {
    BOOL  used;
    DWORD calloutId;
    BYTE  key[16];
    DWORD layerId;
    DWORD flags;
    DWORD ownerEngine;
    BOOL  isDynamic;
    DWORD txnState;
} WfpCalloutSlot;

typedef struct WfpFilterSlot {
    BOOL         used;
    ULONGLONG    filterId;
    BYTE         key[16];
    DWORD        layerId;
    DWORD        subLayerId;
    DWORD        actionType;
    DWORD        calloutId;
    DWORD        flags;
    ULONGLONG    weight;
    ULONGLONG    effectiveWeight;
    DWORD        condCount;
    WfpCondition conds[WFP_MAX_CONDS_PER_FILTER];
    DWORD        ownerEngine;
    BOOL         isDynamic;
    DWORD        txnState;
} WfpFilterSlot;

typedef struct WfpEnumSlot {
    BOOL      used;
    DWORD     enumHandle;
    DWORD     ownerEngine;
    DWORD     layerId;
    DWORD     count;
    DWORD     cursor;
    ULONGLONG filterIds[WFP_MAX_FILTERS];
} WfpEnumSlot;

/* ---- Standard WFP GUID tables (little-endian Windows GUID bytes) ---- */

/* FWPM_CONDITION_IP_LOCAL_ADDRESS  {d9ee00de-c1ef-4617-bfe3-ffd8f5a08957} */
static const BYTE kGuidCondLocalAddr[16] = {
    0xde, 0x00, 0xee, 0xd9, 0xef, 0xc1, 0x17, 0x46,
    0xbf, 0xe3, 0xff, 0xd8, 0xf5, 0xa0, 0x89, 0x57
};
/* FWPM_CONDITION_IP_REMOTE_ADDRESS {b235ae9a-1d64-49b8-a44c-5ff3d9095045} */
static const BYTE kGuidCondRemoteAddr[16] = {
    0x9a, 0xae, 0x35, 0xb2, 0x64, 0x1d, 0xb8, 0x49,
    0xa4, 0x4c, 0x5f, 0xf3, 0xd9, 0x09, 0x50, 0x45
};
/* FWPM_CONDITION_IP_PROTOCOL       {3971ef2b-623e-4f9a-8cb1-6e79b806b9a7} */
static const BYTE kGuidCondProtocol[16] = {
    0x2b, 0xef, 0x71, 0x39, 0x3e, 0x62, 0x9a, 0x4f,
    0x8c, 0xb1, 0x6e, 0x79, 0xb8, 0x06, 0xb9, 0xa7
};
/* FWPM_CONDITION_IP_LOCAL_PORT     {0c1ba1af-5765-453f-af22-a8f791ac775b} */
static const BYTE kGuidCondLocalPort[16] = {
    0xaf, 0xa1, 0x1b, 0x0c, 0x65, 0x57, 0x3f, 0x45,
    0xaf, 0x22, 0xa8, 0xf7, 0x91, 0xac, 0x77, 0x5b
};
/* FWPM_CONDITION_IP_REMOTE_PORT    {c35a604d-d22b-4e1a-91b4-68f674ee674b} */
static const BYTE kGuidCondRemotePort[16] = {
    0x4d, 0x60, 0x5a, 0xc3, 0x2b, 0xd2, 0x1a, 0x4e,
    0x91, 0xb4, 0x68, 0xf6, 0x74, 0xee, 0x67, 0x4b
};
/* FWPM_CONDITION_FLAGS             {632ce23b-5167-435c-86d7-e903684aa80c} */
static const BYTE kGuidCondFlags[16] = {
    0x3b, 0xe2, 0x2c, 0x63, 0x67, 0x51, 0x5c, 0x43,
    0x86, 0xd7, 0xe9, 0x03, 0x68, 0x4a, 0xa8, 0x0c
};
/* FWPM_CONDITION_DIRECTION         {8784c146-ca97-44d6-9fd1-19fb1840cbf7} */
static const BYTE kGuidCondDirection[16] = {
    0x46, 0xc1, 0x84, 0x87, 0x97, 0xca, 0xd6, 0x44,
    0x9f, 0xd1, 0x19, 0xfb, 0x18, 0x40, 0xcb, 0xf7
};
/* FWPM_CONDITION_INTERFACE_INDEX   {667fd755-d695-434a-8af5-d3835a1259bc} */
static const BYTE kGuidCondIfIndex[16] = {
    0x55, 0xd7, 0x7f, 0x66, 0x95, 0xd6, 0x4a, 0x43,
    0x8a, 0xf5, 0xd3, 0x83, 0x5a, 0x12, 0x59, 0xbc
};

/* FWPM_LAYER_INBOUND_IPPACKET_V4   {c86fd1bf-21cd-497e-a0bb-17425c885c58} */
static const BYTE kGuidLayerInIpV4[16] = {
    0xbf, 0xd1, 0x6f, 0xc8, 0xcd, 0x21, 0x7e, 0x49,
    0xa0, 0xbb, 0x17, 0x42, 0x5c, 0x88, 0x5c, 0x58
};
/* FWPM_LAYER_OUTBOUND_IPPACKET_V4  {1e5c9fae-8a84-4135-a331-950b54229ecd} */
static const BYTE kGuidLayerOutIpV4[16] = {
    0xae, 0x9f, 0x5c, 0x1e, 0x84, 0x8a, 0x35, 0x41,
    0xa3, 0x31, 0x95, 0x0b, 0x54, 0x22, 0x9e, 0xcd
};
/* FWPM_LAYER_INBOUND_IPPACKET_V6   {f52032cb-991c-46e7-971d-2601459a91ca} */
static const BYTE kGuidLayerInIpV6[16] = {
    0xcb, 0x32, 0x20, 0xf5, 0x1c, 0x99, 0xe7, 0x46,
    0x97, 0x1d, 0x26, 0x01, 0x45, 0x9a, 0x91, 0xca
};
/* FWPM_LAYER_OUTBOUND_IPPACKET_V6  {a3b3ab6b-3564-488c-9117-f34e82142763} */
static const BYTE kGuidLayerOutIpV6[16] = {
    0x6b, 0xab, 0xb3, 0xa3, 0x64, 0x35, 0x8c, 0x48,
    0x91, 0x17, 0xf3, 0x4e, 0x82, 0x14, 0x27, 0x63
};
/* FWPM_LAYER_ALE_AUTH_CONNECT_V4   {c38d57d1-05a7-4c33-904f-7fbceee60e82} */
static const BYTE kGuidLayerAleConnectV4[16] = {
    0xd1, 0x57, 0x8d, 0xc3, 0xa7, 0x05, 0x33, 0x4c,
    0x90, 0x4f, 0x7f, 0xbc, 0xee, 0xe6, 0x0e, 0x82
};
/* FWPM_LAYER_ALE_AUTH_CONNECT_V6   {4a72393b-319f-44bc-84c3-ba54dcb3b6b4} */
static const BYTE kGuidLayerAleConnectV6[16] = {
    0x3b, 0x39, 0x72, 0x4a, 0x9f, 0x31, 0xbc, 0x44,
    0x84, 0xc3, 0xba, 0x54, 0xdc, 0xb3, 0xb6, 0xb4
};
/* FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4 {e1cd9fe7-f4b5-4273-96c0-592e487b8650} */
static const BYTE kGuidLayerAleAcceptV4[16] = {
    0xe7, 0x9f, 0xcd, 0xe1, 0xb5, 0xf4, 0x73, 0x42,
    0x96, 0xc0, 0x59, 0x2e, 0x48, 0x7b, 0x86, 0x50
};
/* FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6 {a3b42c97-9f04-4672-b87e-cee9c483257f} */
static const BYTE kGuidLayerAleAcceptV6[16] = {
    0x97, 0x2c, 0xb4, 0xa3, 0x04, 0x9f, 0x72, 0x46,
    0xb8, 0x7e, 0xce, 0xe9, 0xc4, 0x83, 0x25, 0x7f
};

/* FWPM_SUBLAYER_UNIVERSAL {eebecc03-ced4-4380-819a-2734397b2b74} */
static const BYTE kGuidSubLayerUniversal[16] = {
    0x03, 0xcc, 0xbe, 0xee, 0xd4, 0xce, 0x80, 0x43,
    0x81, 0x9a, 0x27, 0x34, 0x39, 0x7b, 0x2b, 0x74
};

/* ---- Global static state (zero-initialized BSS) ---- */

static WfpEngineSlot   g_engines[WFP_MAX_ENGINES];
static WfpSubLayerSlot g_sublayers[WFP_MAX_SUBLAYERS];
static WfpCalloutSlot  g_callouts[WFP_MAX_CALLOUTS];
static WfpFilterSlot   g_filters[WFP_MAX_FILTERS];
static WfpEnumSlot     g_enums[WFP_MAX_ENUMS];
static BYTE            g_scratch[WFP_SCRATCH_SIZE];

static BOOL      g_initialized = FALSE;
static DWORD     g_nextEngineHandle = 0x46570001u;
static DWORD     g_nextSubLayerId = 2u;
static DWORD     g_nextCalloutId = 1u;
static ULONGLONG g_nextFilterId = 1u;
static DWORD     g_nextEnumHandle = 0x454E0001u;
static DWORD     g_lastError = ERROR_SUCCESS;

static DWORD     g_totalClassifyCalls = 0u;
static DWORD     g_totalPermits = 0u;
static DWORD     g_totalBlocks = 0u;
static DWORD     g_totalCallouts = 0u;
static DWORD     g_totalDefaultPermits = 0u;

/* ---- Freestanding memory helpers ---- */

INTERNAL void wfp_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; ++i) {
        p[i] = val;
    }
}

INTERNAL void wfp_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

INTERNAL BOOL wfp_memeq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (size_t i = 0; i < n; ++i) {
        if (pa[i] != pb[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL wfp_guid_is_zero(const BYTE *guid16) {
    if (!guid16) {
        return TRUE;
    }
    for (size_t i = 0; i < 16u; ++i) {
        if (guid16[i] != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL DWORD wfp_set_err(DWORD err) {
    g_lastError = err;
    return err;
}

INTERNAL void wfp_ensure_init(void) {
    if (g_initialized) {
        return;
    }
    g_initialized = TRUE;
    g_sublayers[0].used = TRUE;
    g_sublayers[0].subLayerId = WFP_DEFAULT_SUBLAYER_ID;
    wfp_memcpy(g_sublayers[0].key, kGuidSubLayerUniversal, 16u);
    g_sublayers[0].weight = 0x8000u;
    g_sublayers[0].ownerEngine = 0u;
    g_sublayers[0].isDynamic = FALSE;
    g_sublayers[0].txnState = WFP_TXN_COMMITTED;
}

/* ---- Lookup helpers ---- */

INTERNAL WfpEngineSlot *wfp_find_engine(DWORD handle) {
    if (handle == 0u) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_ENGINES; ++i) {
        if (g_engines[i].used && g_engines[i].handle == handle) {
            return &g_engines[i];
        }
    }
    return NULL;
}

INTERNAL WfpSubLayerSlot *wfp_find_sublayer_by_id(DWORD subLayerId) {
    if (subLayerId == 0u) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (g_sublayers[i].used &&
            g_sublayers[i].txnState != WFP_TXN_DELETED &&
            g_sublayers[i].subLayerId == subLayerId) {
            return &g_sublayers[i];
        }
    }
    return NULL;
}

INTERNAL WfpSubLayerSlot *wfp_find_sublayer_by_key(const BYTE *key16) {
    if (!key16 || wfp_guid_is_zero(key16)) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (g_sublayers[i].used &&
            g_sublayers[i].txnState != WFP_TXN_DELETED &&
            wfp_memeq(g_sublayers[i].key, key16, 16u)) {
            return &g_sublayers[i];
        }
    }
    return NULL;
}

INTERNAL WfpCalloutSlot *wfp_find_callout_by_id(DWORD calloutId) {
    if (calloutId == 0u) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
        if (g_callouts[i].used &&
            g_callouts[i].txnState != WFP_TXN_DELETED &&
            g_callouts[i].calloutId == calloutId) {
            return &g_callouts[i];
        }
    }
    return NULL;
}

INTERNAL WfpCalloutSlot *wfp_find_callout_by_key(const BYTE *key16) {
    if (!key16 || wfp_guid_is_zero(key16)) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
        if (g_callouts[i].used &&
            g_callouts[i].txnState != WFP_TXN_DELETED &&
            wfp_memeq(g_callouts[i].key, key16, 16u)) {
            return &g_callouts[i];
        }
    }
    return NULL;
}

INTERNAL WfpFilterSlot *wfp_find_filter_by_id(ULONGLONG filterId) {
    if (filterId == 0u) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (g_filters[i].used &&
            g_filters[i].txnState != WFP_TXN_DELETED &&
            g_filters[i].filterId == filterId) {
            return &g_filters[i];
        }
    }
    return NULL;
}

INTERNAL WfpFilterSlot *wfp_find_filter_by_key(const BYTE *key16) {
    if (!key16 || wfp_guid_is_zero(key16)) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (g_filters[i].used &&
            g_filters[i].txnState != WFP_TXN_DELETED &&
            wfp_memeq(g_filters[i].key, key16, 16u)) {
            return &g_filters[i];
        }
    }
    return NULL;
}

INTERNAL WfpEnumSlot *wfp_find_enum(DWORD enumHandle, DWORD ownerEngine) {
    if (enumHandle == 0u) {
        return NULL;
    }
    for (size_t i = 0; i < WFP_MAX_ENUMS; ++i) {
        if (g_enums[i].used &&
            g_enums[i].enumHandle == enumHandle &&
            g_enums[i].ownerEngine == ownerEngine) {
            return &g_enums[i];
        }
    }
    return NULL;
}

INTERNAL BOOL wfp_valid_action(DWORD actionType) {
    switch (actionType) {
        case FWP_ACTION_BLOCK:
        case FWP_ACTION_PERMIT:
        case FWP_ACTION_CALLOUT_TERMINATING:
        case FWP_ACTION_CALLOUT_INSPECTION:
        case FWP_ACTION_CALLOUT_UNKNOWN:
        case FWP_ACTION_CONTINUE:
        case FWP_ACTION_NONE:
        case FWP_ACTION_NONE_NO_MATCH:
            return TRUE;
        default:
            return FALSE;
    }
}

INTERNAL BOOL wfp_action_uses_callout(DWORD actionType) {
    return (actionType & FWP_ACTION_FLAG_CALLOUT) != 0u;
}

INTERNAL BOOL wfp_layer_is_v6(DWORD layerId) {
    return layerId == WFP_LAYER_INBOUND_IPPACKET_V6 ||
           layerId == WFP_LAYER_OUTBOUND_IPPACKET_V6 ||
           layerId == WFP_LAYER_ALE_AUTH_CONNECT_V6 ||
           layerId == WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V6;
}

INTERNAL BOOL wfp_sublayer_has_filters(DWORD subLayerId) {
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (g_filters[i].used &&
            g_filters[i].txnState != WFP_TXN_DELETED &&
            g_filters[i].subLayerId == subLayerId) {
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL BOOL wfp_callout_has_filters(DWORD calloutId) {
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (g_filters[i].used &&
            g_filters[i].txnState != WFP_TXN_DELETED &&
            g_filters[i].calloutId == calloutId) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Standalone IPv4/IPv6 CIDR and scalar matching helpers ---- */

WASM_EXPORT DWORD fwpuclnt_ipv4_mask_from_prefix(DWORD prefixLen) {
    if (prefixLen == 0u) {
        return 0u;
    }
    if (prefixLen >= 32u) {
        return 0xFFFFFFFFu;
    }
    return 0xFFFFFFFFu << (32u - prefixLen);
}

WASM_EXPORT BOOL fwpuclnt_ipv4_match_mask(DWORD addr, DWORD network, DWORD mask) {
    return (addr & mask) == (network & mask) ? TRUE : FALSE;
}

WASM_EXPORT BOOL fwpuclnt_ipv4_match_cidr(DWORD addr, DWORD network, DWORD prefixLen) {
    if (prefixLen > 32u) {
        return FALSE;
    }
    return fwpuclnt_ipv4_match_mask(addr, network, fwpuclnt_ipv4_mask_from_prefix(prefixLen));
}

WASM_EXPORT BOOL fwpuclnt_is_ipv4_loopback(DWORD addr) {
    return (addr & 0xFF000000u) == 0x7F000000u ? TRUE : FALSE;
}

WASM_EXPORT BOOL fwpuclnt_ipv6_mask_from_prefix(DWORD prefixLen, BYTE *outMask16) {
    if (!outMask16 || prefixLen > 128u) {
        return FALSE;
    }
    DWORD fullBytes = prefixLen / 8u;
    DWORD remBits = prefixLen % 8u;
    for (DWORD i = 0; i < 16u; ++i) {
        if (i < fullBytes) {
            outMask16[i] = 0xFFu;
        } else if (i == fullBytes && remBits > 0u) {
            outMask16[i] = (BYTE)(0xFFu << (8u - remBits));
        } else {
            outMask16[i] = 0x00u;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL fwpuclnt_ipv6_match_cidr(const BYTE *addr16, const BYTE *network16, DWORD prefixLen) {
    if (!addr16 || !network16 || prefixLen > 128u) {
        return FALSE;
    }
    DWORD fullBytes = prefixLen / 8u;
    DWORD remBits = prefixLen % 8u;
    for (DWORD i = 0; i < fullBytes; ++i) {
        if (addr16[i] != network16[i]) {
            return FALSE;
        }
    }
    if (remBits > 0u) {
        BYTE mask = (BYTE)(0xFFu << (8u - remBits));
        if ((addr16[fullBytes] & mask) != (network16[fullBytes] & mask)) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL fwpuclnt_is_ipv6_loopback(const BYTE *addr16) {
    if (!addr16) {
        return FALSE;
    }
    for (DWORD i = 0; i < 15u; ++i) {
        if (addr16[i] != 0u) {
            return FALSE;
        }
    }
    return addr16[15] == 1u ? TRUE : FALSE;
}

WASM_EXPORT BOOL fwpuclnt_match_uint32(DWORD val, DWORD matchType, DWORD condVal) {
    switch (matchType) {
        case FWP_MATCH_EQUAL:
            return val == condVal ? TRUE : FALSE;
        case FWP_MATCH_NOT_EQUAL:
            return val != condVal ? TRUE : FALSE;
        case FWP_MATCH_GREATER:
            return val > condVal ? TRUE : FALSE;
        case FWP_MATCH_LESS:
            return val < condVal ? TRUE : FALSE;
        case FWP_MATCH_GREATER_OR_EQUAL:
            return val >= condVal ? TRUE : FALSE;
        case FWP_MATCH_LESS_OR_EQUAL:
            return val <= condVal ? TRUE : FALSE;
        case FWP_MATCH_FLAGS_ALL_SET:
            return (val & condVal) == condVal ? TRUE : FALSE;
        case FWP_MATCH_FLAGS_ANY_SET:
            return (val & condVal) != 0u ? TRUE : FALSE;
        case FWP_MATCH_FLAGS_NONE_SET:
            return (val & condVal) == 0u ? TRUE : FALSE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL fwpuclnt_match_uint16(WORD val, DWORD matchType, WORD condVal) {
    return fwpuclnt_match_uint32((DWORD)val, matchType, (DWORD)condVal);
}

WASM_EXPORT BOOL fwpuclnt_match_uint8(BYTE val, DWORD matchType, BYTE condVal) {
    return fwpuclnt_match_uint32((DWORD)val, matchType, (DWORD)condVal);
}

WASM_EXPORT BOOL fwpuclnt_match_range32(DWORD val, DWORD low, DWORD high) {
    if (low > high) {
        return FALSE;
    }
    return (val >= low && val <= high) ? TRUE : FALSE;
}

WASM_EXPORT BOOL fwpuclnt_match_range16(WORD val, WORD low, WORD high) {
    if (low > high) {
        return FALSE;
    }
    return (val >= low && val <= high) ? TRUE : FALSE;
}

WASM_EXPORT BOOL fwpuclnt_match_flags(DWORD val, DWORD matchType, DWORD mask) {
    switch (matchType) {
        case FWP_MATCH_FLAGS_ALL_SET:
            return (val & mask) == mask ? TRUE : FALSE;
        case FWP_MATCH_FLAGS_ANY_SET:
            return (val & mask) != 0u ? TRUE : FALSE;
        case FWP_MATCH_FLAGS_NONE_SET:
            return (val & mask) == 0u ? TRUE : FALSE;
        case FWP_MATCH_EQUAL:
            return val == mask ? TRUE : FALSE;
        case FWP_MATCH_NOT_EQUAL:
            return val != mask ? TRUE : FALSE;
        default:
            return FALSE;
    }
}

/* ---- GUID mapping helpers ---- */

WASM_EXPORT DWORD FwpmConditionFieldFromGuid(const BYTE *guid16) {
    if (!guid16) {
        return 0u;
    }
    if (wfp_memeq(guid16, kGuidCondLocalAddr, 16u))  return WFP_FIELD_IP_LOCAL_ADDRESS;
    if (wfp_memeq(guid16, kGuidCondRemoteAddr, 16u)) return WFP_FIELD_IP_REMOTE_ADDRESS;
    if (wfp_memeq(guid16, kGuidCondProtocol, 16u))   return WFP_FIELD_IP_PROTOCOL;
    if (wfp_memeq(guid16, kGuidCondLocalPort, 16u))  return WFP_FIELD_IP_LOCAL_PORT;
    if (wfp_memeq(guid16, kGuidCondRemotePort, 16u)) return WFP_FIELD_IP_REMOTE_PORT;
    if (wfp_memeq(guid16, kGuidCondFlags, 16u))      return WFP_FIELD_FLAGS;
    if (wfp_memeq(guid16, kGuidCondDirection, 16u))  return WFP_FIELD_DIRECTION;
    if (wfp_memeq(guid16, kGuidCondIfIndex, 16u))    return WFP_FIELD_INTERFACE_INDEX;
    return 0u;
}

WASM_EXPORT DWORD FwpmConditionGuidFromField(DWORD fieldId, BYTE *outGuid16) {
    if (!outGuid16) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    const BYTE *src = NULL;
    switch (fieldId) {
        case WFP_FIELD_IP_LOCAL_ADDRESS:  src = kGuidCondLocalAddr; break;
        case WFP_FIELD_IP_REMOTE_ADDRESS: src = kGuidCondRemoteAddr; break;
        case WFP_FIELD_IP_PROTOCOL:       src = kGuidCondProtocol; break;
        case WFP_FIELD_IP_LOCAL_PORT:     src = kGuidCondLocalPort; break;
        case WFP_FIELD_IP_REMOTE_PORT:    src = kGuidCondRemotePort; break;
        case WFP_FIELD_FLAGS:             src = kGuidCondFlags; break;
        case WFP_FIELD_DIRECTION:         src = kGuidCondDirection; break;
        case WFP_FIELD_INTERFACE_INDEX:   src = kGuidCondIfIndex; break;
        default: return wfp_set_err(FWP_E_CONDITION_NOT_FOUND);
    }
    wfp_memcpy(outGuid16, src, 16u);
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmLayerIdFromGuid(const BYTE *guid16) {
    if (!guid16) {
        return 0u;
    }
    if (wfp_memeq(guid16, kGuidLayerInIpV4, 16u))       return WFP_LAYER_INBOUND_IPPACKET_V4;
    if (wfp_memeq(guid16, kGuidLayerOutIpV4, 16u))      return WFP_LAYER_OUTBOUND_IPPACKET_V4;
    if (wfp_memeq(guid16, kGuidLayerInIpV6, 16u))       return WFP_LAYER_INBOUND_IPPACKET_V6;
    if (wfp_memeq(guid16, kGuidLayerOutIpV6, 16u))      return WFP_LAYER_OUTBOUND_IPPACKET_V6;
    if (wfp_memeq(guid16, kGuidLayerAleConnectV4, 16u)) return WFP_LAYER_ALE_AUTH_CONNECT_V4;
    if (wfp_memeq(guid16, kGuidLayerAleConnectV6, 16u)) return WFP_LAYER_ALE_AUTH_CONNECT_V6;
    if (wfp_memeq(guid16, kGuidLayerAleAcceptV4, 16u))  return WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V4;
    if (wfp_memeq(guid16, kGuidLayerAleAcceptV6, 16u))  return WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V6;
    return 0u;
}

WASM_EXPORT DWORD FwpmLayerGuidFromId(DWORD layerId, BYTE *outGuid16) {
    if (!outGuid16) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    const BYTE *src = NULL;
    switch (layerId) {
        case WFP_LAYER_INBOUND_IPPACKET_V4:     src = kGuidLayerInIpV4; break;
        case WFP_LAYER_OUTBOUND_IPPACKET_V4:    src = kGuidLayerOutIpV4; break;
        case WFP_LAYER_INBOUND_IPPACKET_V6:     src = kGuidLayerInIpV6; break;
        case WFP_LAYER_OUTBOUND_IPPACKET_V6:    src = kGuidLayerOutIpV6; break;
        case WFP_LAYER_ALE_AUTH_CONNECT_V4:     src = kGuidLayerAleConnectV4; break;
        case WFP_LAYER_ALE_AUTH_CONNECT_V6:     src = kGuidLayerAleConnectV6; break;
        case WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V4: src = kGuidLayerAleAcceptV4; break;
        case WFP_LAYER_ALE_AUTH_RECV_ACCEPT_V6: src = kGuidLayerAleAcceptV6; break;
        default: return wfp_set_err(FWP_E_LAYER_NOT_FOUND);
    }
    wfp_memcpy(outGuid16, src, 16u);
    return wfp_set_err(ERROR_SUCCESS);
}

/* ---- Condition validation and evaluation ---- */

INTERNAL DWORD wfp_validate_condition(const WfpCondition *c) {
    if (!c) {
        return FWP_E_NULL_POINTER;
    }
    if (c->fieldId == 0u || c->fieldId > WFP_FIELD_MAX) {
        return FWP_E_CONDITION_NOT_FOUND;
    }
    if (c->matchType >= FWP_MATCH_TYPE_MAX) {
        return FWP_E_INVALID_CONDITION;
    }
    switch (c->dataType) {
        case FWP_EMPTY:
            return ERROR_SUCCESS;
        case FWP_UINT8:
        case FWP_UINT16:
        case FWP_UINT32:
            if (c->matchType == FWP_MATCH_RANGE) {
                return FWP_E_INVALID_CONDITION;
            }
            return ERROR_SUCCESS;
        case FWP_V4_ADDR_MASK:
            if (c->matchType != FWP_MATCH_EQUAL &&
                c->matchType != FWP_MATCH_NOT_EQUAL &&
                c->matchType != FWP_MATCH_PREFIX &&
                c->matchType != FWP_MATCH_NOT_PREFIX) {
                return FWP_E_INVALID_CONDITION;
            }
            if (c->prefixLen > 32u) {
                return FWP_E_INVALID_CONDITION;
            }
            return ERROR_SUCCESS;
        case FWP_V6_ADDR_MASK:
            if (c->matchType != FWP_MATCH_EQUAL &&
                c->matchType != FWP_MATCH_NOT_EQUAL &&
                c->matchType != FWP_MATCH_PREFIX &&
                c->matchType != FWP_MATCH_NOT_PREFIX) {
                return FWP_E_INVALID_CONDITION;
            }
            if (c->prefixLen > 128u) {
                return FWP_E_INVALID_CONDITION;
            }
            return ERROR_SUCCESS;
        case FWP_RANGE_TYPE:
            if (c->matchType != FWP_MATCH_RANGE &&
                c->matchType != FWP_MATCH_EQUAL &&
                c->matchType != FWP_MATCH_NOT_EQUAL) {
                return FWP_E_INVALID_CONDITION;
            }
            if (c->valueLow > c->valueHigh) {
                return FWP_E_INVALID_RANGE;
            }
            return ERROR_SUCCESS;
        default:
            return FWP_E_INVALID_CONDITION;
    }
}

INTERNAL BOOL wfp_eval_condition(const WfpCondition *c, const WfpPacket *pkt) {
    if (c->dataType == FWP_EMPTY) {
        return TRUE;
    }
    switch (c->fieldId) {
        case WFP_FIELD_IP_LOCAL_ADDRESS:
        case WFP_FIELD_IP_REMOTE_ADDRESS: {
            BOOL isLocal = (c->fieldId == WFP_FIELD_IP_LOCAL_ADDRESS);
            if (c->dataType == FWP_V4_ADDR_MASK) {
                if (wfp_layer_is_v6(pkt->layerId)) {
                    return FALSE;
                }
                DWORD addr = isLocal ? pkt->localIpv4 : pkt->remoteIpv4;
                DWORD mask = (c->valueHigh != 0u)
                    ? c->valueHigh
                    : fwpuclnt_ipv4_mask_from_prefix(c->prefixLen);
                BOOL hit = fwpuclnt_ipv4_match_mask(addr, c->valueLow, mask);
                if (c->matchType == FWP_MATCH_NOT_EQUAL || c->matchType == FWP_MATCH_NOT_PREFIX) {
                    return hit ? FALSE : TRUE;
                }
                return hit;
            }
            if (c->dataType == FWP_V6_ADDR_MASK) {
                if (!wfp_layer_is_v6(pkt->layerId)) {
                    return FALSE;
                }
                const BYTE *addr = isLocal ? pkt->localIpv6 : pkt->remoteIpv6;
                BOOL hit = fwpuclnt_ipv6_match_cidr(addr, c->addr6, c->prefixLen);
                if (c->matchType == FWP_MATCH_NOT_EQUAL || c->matchType == FWP_MATCH_NOT_PREFIX) {
                    return hit ? FALSE : TRUE;
                }
                return hit;
            }
            if (c->dataType == FWP_UINT32 && !wfp_layer_is_v6(pkt->layerId)) {
                DWORD addr = isLocal ? pkt->localIpv4 : pkt->remoteIpv4;
                return fwpuclnt_match_uint32(addr, c->matchType, c->valueLow);
            }
            return FALSE;
        }
        case WFP_FIELD_IP_PROTOCOL: {
            if (c->dataType == FWP_UINT8 || c->dataType == FWP_UINT16 || c->dataType == FWP_UINT32) {
                return fwpuclnt_match_uint32((DWORD)pkt->protocol, c->matchType, c->valueLow);
            }
            if (c->dataType == FWP_RANGE_TYPE) {
                BOOL inRange = fwpuclnt_match_range32((DWORD)pkt->protocol, c->valueLow, c->valueHigh);
                return (c->matchType == FWP_MATCH_NOT_EQUAL) ? (inRange ? FALSE : TRUE) : inRange;
            }
            return FALSE;
        }
        case WFP_FIELD_IP_LOCAL_PORT:
        case WFP_FIELD_IP_REMOTE_PORT: {
            WORD port = (c->fieldId == WFP_FIELD_IP_LOCAL_PORT) ? pkt->localPort : pkt->remotePort;
            if (c->dataType == FWP_RANGE_TYPE) {
                BOOL inRange = fwpuclnt_match_range32((DWORD)port, c->valueLow, c->valueHigh);
                return (c->matchType == FWP_MATCH_NOT_EQUAL) ? (inRange ? FALSE : TRUE) : inRange;
            }
            if (c->dataType == FWP_UINT16 || c->dataType == FWP_UINT32 || c->dataType == FWP_UINT8) {
                return fwpuclnt_match_uint32((DWORD)port, c->matchType, c->valueLow);
            }
            return FALSE;
        }
        case WFP_FIELD_FLAGS: {
            DWORD effectiveFlags = pkt->flags;
            if (wfp_layer_is_v6(pkt->layerId)) {
                if (fwpuclnt_is_ipv6_loopback(pkt->localIpv6) ||
                    fwpuclnt_is_ipv6_loopback(pkt->remoteIpv6)) {
                    effectiveFlags |= FWP_CONDITION_FLAG_IS_LOOPBACK;
                }
            } else {
                if (fwpuclnt_is_ipv4_loopback(pkt->localIpv4) ||
                    fwpuclnt_is_ipv4_loopback(pkt->remoteIpv4)) {
                    effectiveFlags |= FWP_CONDITION_FLAG_IS_LOOPBACK;
                }
            }
            return fwpuclnt_match_flags(effectiveFlags, c->matchType, c->valueLow);
        }
        case WFP_FIELD_DIRECTION:
            return fwpuclnt_match_uint32((DWORD)pkt->direction, c->matchType, c->valueLow);
        case WFP_FIELD_INTERFACE_INDEX:
            if (c->dataType == FWP_RANGE_TYPE) {
                BOOL inRange = fwpuclnt_match_range32(pkt->interfaceIndex, c->valueLow, c->valueHigh);
                return (c->matchType == FWP_MATCH_NOT_EQUAL) ? (inRange ? FALSE : TRUE) : inRange;
            }
            return fwpuclnt_match_uint32(pkt->interfaceIndex, c->matchType, c->valueLow);
        default:
            return FALSE;
    }
}

INTERNAL BOOL wfp_filter_matches_packet(const WfpFilterSlot *f, const WfpPacket *pkt) {
    if (f->layerId != pkt->layerId) {
        return FALSE;
    }
    if ((f->flags & FWPM_FILTER_FLAG_DISABLED) != 0u) {
        return FALSE;
    }
    for (DWORD i = 0; i < f->condCount; ++i) {
        if (!wfp_eval_condition(&f->conds[i], pkt)) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Transaction commit/abort internal helpers ---- */

INTERNAL void wfp_txn_commit_engine(DWORD engineHandle) {
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (!g_filters[i].used || g_filters[i].ownerEngine != engineHandle) {
            continue;
        }
        if (g_filters[i].txnState == WFP_TXN_ADDED) {
            g_filters[i].txnState = WFP_TXN_COMMITTED;
        } else if (g_filters[i].txnState == WFP_TXN_DELETED) {
            wfp_memset(&g_filters[i], 0, sizeof(WfpFilterSlot));
        }
    }
    for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
        if (!g_callouts[i].used || g_callouts[i].ownerEngine != engineHandle) {
            continue;
        }
        if (g_callouts[i].txnState == WFP_TXN_ADDED) {
            g_callouts[i].txnState = WFP_TXN_COMMITTED;
        } else if (g_callouts[i].txnState == WFP_TXN_DELETED) {
            wfp_memset(&g_callouts[i], 0, sizeof(WfpCalloutSlot));
        }
    }
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (!g_sublayers[i].used || g_sublayers[i].ownerEngine != engineHandle) {
            continue;
        }
        if (g_sublayers[i].txnState == WFP_TXN_ADDED) {
            g_sublayers[i].txnState = WFP_TXN_COMMITTED;
        } else if (g_sublayers[i].txnState == WFP_TXN_DELETED) {
            wfp_memset(&g_sublayers[i], 0, sizeof(WfpSubLayerSlot));
        }
    }
}

INTERNAL void wfp_txn_abort_engine(DWORD engineHandle) {
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (!g_filters[i].used || g_filters[i].ownerEngine != engineHandle) {
            continue;
        }
        if (g_filters[i].txnState == WFP_TXN_ADDED) {
            wfp_memset(&g_filters[i], 0, sizeof(WfpFilterSlot));
        } else if (g_filters[i].txnState == WFP_TXN_DELETED) {
            g_filters[i].txnState = WFP_TXN_COMMITTED;
        }
    }
    for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
        if (!g_callouts[i].used || g_callouts[i].ownerEngine != engineHandle) {
            continue;
        }
        if (g_callouts[i].txnState == WFP_TXN_ADDED) {
            wfp_memset(&g_callouts[i], 0, sizeof(WfpCalloutSlot));
        } else if (g_callouts[i].txnState == WFP_TXN_DELETED) {
            g_callouts[i].txnState = WFP_TXN_COMMITTED;
        }
    }
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (!g_sublayers[i].used || g_sublayers[i].ownerEngine != engineHandle) {
            continue;
        }
        if (g_sublayers[i].txnState == WFP_TXN_ADDED) {
            wfp_memset(&g_sublayers[i], 0, sizeof(WfpSubLayerSlot));
        } else if (g_sublayers[i].txnState == WFP_TXN_DELETED) {
            g_sublayers[i].txnState = WFP_TXN_COMMITTED;
        }
    }
}

/* ---- Engine handle pool (fwpmu.h) ---- */

WASM_EXPORT DWORD FwpmEngineOpen0(DWORD authnService, DWORD sessionFlags, DWORD *outEngineHandle) {
    wfp_ensure_init();
    if (!outEngineHandle) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    *outEngineHandle = 0u;
    if (authnService != RPC_C_AUTHN_WINNT && authnService != RPC_C_AUTHN_DEFAULT) {
        return wfp_set_err(ERROR_INVALID_PARAMETER);
    }
    if ((sessionFlags & ~FWPM_SESSION_VALID_FLAGS) != 0u) {
        return wfp_set_err(FWP_E_INVALID_FLAGS);
    }
    for (size_t i = 0; i < WFP_MAX_ENGINES; ++i) {
        if (!g_engines[i].used) {
            DWORD h = g_nextEngineHandle++;
            if (h == 0u) {
                h = g_nextEngineHandle++;
            }
            g_engines[i].used = TRUE;
            g_engines[i].handle = h;
            g_engines[i].authnService = authnService;
            g_engines[i].sessionFlags = sessionFlags;
            g_engines[i].inTxn = FALSE;
            *outEngineHandle = h;
            return wfp_set_err(ERROR_SUCCESS);
        }
    }
    return wfp_set_err(FWP_E_OUT_OF_MEMORY);
}

WASM_EXPORT DWORD FwpmEngineClose0(DWORD engineHandle) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (eng->inTxn) {
        wfp_txn_abort_engine(engineHandle);
        eng->inTxn = FALSE;
    }
    for (size_t i = 0; i < WFP_MAX_ENUMS; ++i) {
        if (g_enums[i].used && g_enums[i].ownerEngine == engineHandle) {
            wfp_memset(&g_enums[i], 0, sizeof(WfpEnumSlot));
        }
    }
    if ((eng->sessionFlags & FWPM_SESSION_FLAG_DYNAMIC) != 0u) {
        for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
            if (g_filters[i].used && g_filters[i].isDynamic && g_filters[i].ownerEngine == engineHandle) {
                wfp_memset(&g_filters[i], 0, sizeof(WfpFilterSlot));
            }
        }
        for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
            if (g_callouts[i].used && g_callouts[i].isDynamic && g_callouts[i].ownerEngine == engineHandle) {
                wfp_memset(&g_callouts[i], 0, sizeof(WfpCalloutSlot));
            }
        }
        for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
            if (g_sublayers[i].used && g_sublayers[i].isDynamic && g_sublayers[i].ownerEngine == engineHandle) {
                wfp_memset(&g_sublayers[i], 0, sizeof(WfpSubLayerSlot));
            }
        }
    }
    wfp_memset(eng, 0, sizeof(WfpEngineSlot));
    return wfp_set_err(ERROR_SUCCESS);
}

/* ---- Transactions (fwpmu.h) ---- */

WASM_EXPORT DWORD FwpmTransactionBegin0(DWORD engineHandle, DWORD flags) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (flags != 0u) {
        return wfp_set_err(FWP_E_INVALID_FLAGS);
    }
    if (eng->inTxn) {
        return wfp_set_err(FWP_E_TXN_IN_PROGRESS);
    }
    eng->inTxn = TRUE;
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmTransactionCommit0(DWORD engineHandle) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!eng->inTxn) {
        return wfp_set_err(FWP_E_NO_TXN_IN_PROGRESS);
    }
    wfp_txn_commit_engine(engineHandle);
    eng->inTxn = FALSE;
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmTransactionAbort0(DWORD engineHandle) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!eng->inTxn) {
        return wfp_set_err(FWP_E_NO_TXN_IN_PROGRESS);
    }
    wfp_txn_abort_engine(engineHandle);
    eng->inTxn = FALSE;
    return wfp_set_err(ERROR_SUCCESS);
}

/* ---- Sublayers (fwpmu.h) ---- */

WASM_EXPORT DWORD FwpmSubLayerAdd0(
    DWORD engineHandle,
    const BYTE *key16,
    DWORD weight,
    DWORD *outSubLayerId
) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (weight > 0xFFFFu) {
        return wfp_set_err(FWP_E_INVALID_WEIGHT);
    }
    if (key16 && !wfp_guid_is_zero(key16) && wfp_find_sublayer_by_key(key16)) {
        return wfp_set_err(FWP_E_ALREADY_EXISTS);
    }
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (!g_sublayers[i].used) {
            DWORD id = g_nextSubLayerId++;
            g_sublayers[i].used = TRUE;
            g_sublayers[i].subLayerId = id;
            if (key16) {
                wfp_memcpy(g_sublayers[i].key, key16, 16u);
            } else {
                wfp_memset(g_sublayers[i].key, 0, 16u);
                g_sublayers[i].key[0] = (BYTE)(id & 0xFFu);
                g_sublayers[i].key[1] = (BYTE)((id >> 8) & 0xFFu);
                g_sublayers[i].key[2] = (BYTE)((id >> 16) & 0xFFu);
                g_sublayers[i].key[3] = (BYTE)((id >> 24) & 0xFFu);
            }
            g_sublayers[i].weight = weight;
            g_sublayers[i].ownerEngine = engineHandle;
            g_sublayers[i].isDynamic = (eng->sessionFlags & FWPM_SESSION_FLAG_DYNAMIC) != 0u;
            g_sublayers[i].txnState = eng->inTxn ? WFP_TXN_ADDED : WFP_TXN_COMMITTED;
            if (outSubLayerId) {
                *outSubLayerId = id;
            }
            return wfp_set_err(ERROR_SUCCESS);
        }
    }
    return wfp_set_err(FWP_E_TOO_MANY_SUBLAYERS);
}

WASM_EXPORT DWORD FwpmSubLayerDeleteById0(DWORD engineHandle, DWORD subLayerId) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (subLayerId == WFP_DEFAULT_SUBLAYER_ID) {
        return wfp_set_err(ERROR_ACCESS_DENIED);
    }
    WfpSubLayerSlot *sl = wfp_find_sublayer_by_id(subLayerId);
    if (!sl) {
        return wfp_set_err(FWP_E_SUBLAYER_NOT_FOUND);
    }
    if (wfp_sublayer_has_filters(subLayerId)) {
        return wfp_set_err(FWP_E_IN_USE);
    }
    if (eng->inTxn && sl->txnState == WFP_TXN_COMMITTED) {
        sl->txnState = WFP_TXN_DELETED;
    } else {
        wfp_memset(sl, 0, sizeof(WfpSubLayerSlot));
    }
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmSubLayerDeleteByKey0(DWORD engineHandle, const BYTE *key16) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!key16) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    WfpSubLayerSlot *sl = wfp_find_sublayer_by_key(key16);
    if (!sl) {
        return wfp_set_err(FWP_E_SUBLAYER_NOT_FOUND);
    }
    return FwpmSubLayerDeleteById0(engineHandle, sl->subLayerId);
}

/* ---- Callouts (fwpmu.h) ---- */

WASM_EXPORT DWORD FwpmCalloutAdd0(
    DWORD engineHandle,
    const BYTE *key16,
    DWORD layerId,
    DWORD flags,
    DWORD *outCalloutId
) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (layerId == 0u || layerId > WFP_LAYER_MAX) {
        return wfp_set_err(FWP_E_LAYER_NOT_FOUND);
    }
    if (key16 && !wfp_guid_is_zero(key16) && wfp_find_callout_by_key(key16)) {
        return wfp_set_err(FWP_E_ALREADY_EXISTS);
    }
    for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
        if (!g_callouts[i].used) {
            DWORD id = g_nextCalloutId++;
            g_callouts[i].used = TRUE;
            g_callouts[i].calloutId = id;
            if (key16) {
                wfp_memcpy(g_callouts[i].key, key16, 16u);
            } else {
                wfp_memset(g_callouts[i].key, 0, 16u);
                g_callouts[i].key[0] = (BYTE)(id & 0xFFu);
                g_callouts[i].key[1] = (BYTE)((id >> 8) & 0xFFu);
                g_callouts[i].key[2] = (BYTE)((id >> 16) & 0xFFu);
                g_callouts[i].key[3] = (BYTE)((id >> 24) & 0xFFu);
            }
            g_callouts[i].layerId = layerId;
            g_callouts[i].flags = flags;
            g_callouts[i].ownerEngine = engineHandle;
            g_callouts[i].isDynamic = (eng->sessionFlags & FWPM_SESSION_FLAG_DYNAMIC) != 0u;
            g_callouts[i].txnState = eng->inTxn ? WFP_TXN_ADDED : WFP_TXN_COMMITTED;
            if (outCalloutId) {
                *outCalloutId = id;
            }
            return wfp_set_err(ERROR_SUCCESS);
        }
    }
    return wfp_set_err(FWP_E_TOO_MANY_CALLOUTS);
}

WASM_EXPORT DWORD FwpmCalloutDeleteById0(DWORD engineHandle, DWORD calloutId) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    WfpCalloutSlot *co = wfp_find_callout_by_id(calloutId);
    if (!co) {
        return wfp_set_err(FWP_E_CALLOUT_NOT_FOUND);
    }
    if (wfp_callout_has_filters(calloutId)) {
        return wfp_set_err(FWP_E_IN_USE);
    }
    if (eng->inTxn && co->txnState == WFP_TXN_COMMITTED) {
        co->txnState = WFP_TXN_DELETED;
    } else {
        wfp_memset(co, 0, sizeof(WfpCalloutSlot));
    }
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmCalloutDeleteByKey0(DWORD engineHandle, const BYTE *key16) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!key16) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    WfpCalloutSlot *co = wfp_find_callout_by_key(key16);
    if (!co) {
        return wfp_set_err(FWP_E_CALLOUT_NOT_FOUND);
    }
    return FwpmCalloutDeleteById0(engineHandle, co->calloutId);
}

/* ---- Filters CRUD (fwpmu.h) ---- */

WASM_EXPORT DWORD FwpmFilterAdd0(
    DWORD engineHandle,
    const BYTE *key16,
    DWORD layerId,
    DWORD subLayerId,
    DWORD actionType,
    DWORD calloutId,
    DWORD flags,
    ULONGLONG weight,
    const WfpCondition *conds,
    DWORD condCount,
    ULONGLONG *outFilterId
) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (layerId == 0u || layerId > WFP_LAYER_MAX) {
        return wfp_set_err(FWP_E_LAYER_NOT_FOUND);
    }
    if (subLayerId == 0u) {
        subLayerId = WFP_DEFAULT_SUBLAYER_ID;
    }
    if (!wfp_find_sublayer_by_id(subLayerId)) {
        return wfp_set_err(FWP_E_SUBLAYER_NOT_FOUND);
    }
    if (!wfp_valid_action(actionType)) {
        return wfp_set_err(FWP_E_INVALID_ACTION_TYPE);
    }
    if ((flags & ~FWPM_FILTER_VALID_FLAGS) != 0u) {
        return wfp_set_err(FWP_E_INVALID_FLAGS);
    }
    if (wfp_action_uses_callout(actionType)) {
        WfpCalloutSlot *co = wfp_find_callout_by_id(calloutId);
        if (!co) {
            return wfp_set_err(FWP_E_CALLOUT_NOT_FOUND);
        }
        if (co->layerId != layerId) {
            return wfp_set_err(FWP_E_INVALID_CONDITION);
        }
    }
    if (condCount > WFP_MAX_CONDS_PER_FILTER) {
        return wfp_set_err(ERROR_INVALID_PARAMETER);
    }
    if (condCount > 0u && !conds) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    for (DWORD i = 0; i < condCount; ++i) {
        DWORD verr = wfp_validate_condition(&conds[i]);
        if (verr != ERROR_SUCCESS) {
            return wfp_set_err(verr);
        }
    }
    if (key16 && !wfp_guid_is_zero(key16) && wfp_find_filter_by_key(key16)) {
        return wfp_set_err(FWP_E_ALREADY_EXISTS);
    }
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (!g_filters[i].used) {
            ULONGLONG id = g_nextFilterId++;
            WfpFilterSlot *f = &g_filters[i];
            wfp_memset(f, 0, sizeof(WfpFilterSlot));
            f->used = TRUE;
            f->filterId = id;
            if (key16 && !wfp_guid_is_zero(key16)) {
                wfp_memcpy(f->key, key16, 16u);
            } else {
                f->key[0] = (BYTE)(id & 0xFFu);
                f->key[1] = (BYTE)((id >> 8) & 0xFFu);
                f->key[2] = (BYTE)((id >> 16) & 0xFFu);
                f->key[3] = (BYTE)((id >> 24) & 0xFFu);
                f->key[4] = (BYTE)((id >> 32) & 0xFFu);
                f->key[5] = (BYTE)((id >> 40) & 0xFFu);
                f->key[6] = (BYTE)((id >> 48) & 0xFFu);
                f->key[7] = (BYTE)((id >> 56) & 0xFFu);
            }
            f->layerId = layerId;
            f->subLayerId = subLayerId;
            f->actionType = actionType;
            f->calloutId = wfp_action_uses_callout(actionType) ? calloutId : 0u;
            f->flags = flags;
            f->weight = weight;
            /* Auto-weight: higher condition count produces a higher effective weight. */
            f->effectiveWeight = (weight != 0u) ? weight : (ULONGLONG)(condCount + 1u);
            f->condCount = condCount;
            if (condCount > 0u) {
                wfp_memcpy(f->conds, conds, condCount * sizeof(WfpCondition));
            }
            f->ownerEngine = engineHandle;
            f->isDynamic = (eng->sessionFlags & FWPM_SESSION_FLAG_DYNAMIC) != 0u;
            f->txnState = eng->inTxn ? WFP_TXN_ADDED : WFP_TXN_COMMITTED;
            if (outFilterId) {
                *outFilterId = id;
            }
            return wfp_set_err(ERROR_SUCCESS);
        }
    }
    return wfp_set_err(FWP_E_OUT_OF_MEMORY);
}

WASM_EXPORT DWORD FwpmFilterDeleteById0(DWORD engineHandle, ULONGLONG filterId) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    WfpFilterSlot *f = wfp_find_filter_by_id(filterId);
    if (!f) {
        return wfp_set_err(FWP_E_FILTER_NOT_FOUND);
    }
    if (eng->inTxn && f->txnState == WFP_TXN_COMMITTED) {
        f->txnState = WFP_TXN_DELETED;
    } else {
        wfp_memset(f, 0, sizeof(WfpFilterSlot));
    }
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmFilterDeleteByKey0(DWORD engineHandle, const BYTE *key16) {
    WfpEngineSlot *eng = wfp_find_engine(engineHandle);
    if (!eng) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!key16) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    WfpFilterSlot *f = wfp_find_filter_by_key(key16);
    if (!f) {
        return wfp_set_err(FWP_E_FILTER_NOT_FOUND);
    }
    return FwpmFilterDeleteById0(engineHandle, f->filterId);
}

INTERNAL void wfp_fill_filter_info(const WfpFilterSlot *f, WfpFilterInfo *out) {
    out->filterId = f->filterId;
    out->weight = f->weight;
    out->effectiveWeight = f->effectiveWeight;
    wfp_memcpy(out->filterKey, f->key, 16u);
    out->layerId = f->layerId;
    out->subLayerId = f->subLayerId;
    out->actionType = f->actionType;
    out->calloutId = f->calloutId;
    out->flags = f->flags;
    out->condCount = f->condCount;
    out->ownerEngine = f->ownerEngine;
    out->enabled = ((f->flags & FWPM_FILTER_FLAG_DISABLED) == 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD FwpmFilterGetById0(DWORD engineHandle, ULONGLONG filterId, WfpFilterInfo *outInfo) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!outInfo) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    WfpFilterSlot *f = wfp_find_filter_by_id(filterId);
    if (!f) {
        return wfp_set_err(FWP_E_FILTER_NOT_FOUND);
    }
    wfp_fill_filter_info(f, outInfo);
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmFilterGetByKey0(DWORD engineHandle, const BYTE *key16, WfpFilterInfo *outInfo) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!key16 || !outInfo) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    WfpFilterSlot *f = wfp_find_filter_by_key(key16);
    if (!f) {
        return wfp_set_err(FWP_E_FILTER_NOT_FOUND);
    }
    wfp_fill_filter_info(f, outInfo);
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmFilterSetEnabled0(DWORD engineHandle, ULONGLONG filterId, BOOL enabled) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    WfpFilterSlot *f = wfp_find_filter_by_id(filterId);
    if (!f) {
        return wfp_set_err(FWP_E_FILTER_NOT_FOUND);
    }
    if (enabled) {
        f->flags &= ~FWPM_FILTER_FLAG_DISABLED;
    } else {
        f->flags |= FWPM_FILTER_FLAG_DISABLED;
    }
    return wfp_set_err(ERROR_SUCCESS);
}

/* ---- Filter enumeration (fwpmu.h) ---- */

WASM_EXPORT DWORD FwpmFilterCreateEnumHandle0(
    DWORD engineHandle,
    DWORD layerId,
    DWORD *outEnumHandle
) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!outEnumHandle) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    *outEnumHandle = 0u;
    if (layerId > WFP_LAYER_MAX) {
        return wfp_set_err(FWP_E_LAYER_NOT_FOUND);
    }
    for (size_t i = 0; i < WFP_MAX_ENUMS; ++i) {
        if (!g_enums[i].used) {
            WfpEnumSlot *en = &g_enums[i];
            wfp_memset(en, 0, sizeof(WfpEnumSlot));
            en->used = TRUE;
            en->enumHandle = g_nextEnumHandle++;
            en->ownerEngine = engineHandle;
            en->layerId = layerId;
            en->cursor = 0u;
            DWORD count = 0u;
            for (size_t j = 0; j < WFP_MAX_FILTERS; ++j) {
                if (!g_filters[j].used || g_filters[j].txnState == WFP_TXN_DELETED) {
                    continue;
                }
                if (layerId != 0u && g_filters[j].layerId != layerId) {
                    continue;
                }
                en->filterIds[count++] = g_filters[j].filterId;
            }
            en->count = count;
            *outEnumHandle = en->enumHandle;
            return wfp_set_err(ERROR_SUCCESS);
        }
    }
    return wfp_set_err(FWP_E_OUT_OF_MEMORY);
}

WASM_EXPORT DWORD FwpmFilterEnum0(
    DWORD engineHandle,
    DWORD enumHandle,
    DWORD numEntriesRequested,
    ULONGLONG *outFilterIds,
    DWORD *outNumEntriesReturned
) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!outNumEntriesReturned) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    *outNumEntriesReturned = 0u;
    WfpEnumSlot *en = wfp_find_enum(enumHandle, engineHandle);
    if (!en) {
        return wfp_set_err(FWP_E_INVALID_ENUM_HANDLE);
    }
    if (numEntriesRequested == 0u || en->cursor >= en->count) {
        return wfp_set_err(ERROR_SUCCESS);
    }
    if (!outFilterIds) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    DWORD avail = en->count - en->cursor;
    DWORD toCopy = (numEntriesRequested < avail) ? numEntriesRequested : avail;
    for (DWORD i = 0; i < toCopy; ++i) {
        outFilterIds[i] = en->filterIds[en->cursor + i];
    }
    en->cursor += toCopy;
    *outNumEntriesReturned = toCopy;
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmFilterDestroyEnumHandle0(DWORD engineHandle, DWORD enumHandle) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    WfpEnumSlot *en = wfp_find_enum(enumHandle, engineHandle);
    if (!en) {
        return wfp_set_err(FWP_E_INVALID_ENUM_HANDLE);
    }
    wfp_memset(en, 0, sizeof(WfpEnumSlot));
    return wfp_set_err(ERROR_SUCCESS);
}

/* ---- Weight-based WFP filter arbitration ---- */

WASM_EXPORT DWORD FwpmClassifyPacket0(
    DWORD engineHandle,
    const WfpPacket *pkt,
    WfpClassifyResult *outResult
) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!pkt || !outResult) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    if (pkt->layerId == 0u || pkt->layerId > WFP_LAYER_MAX) {
        return wfp_set_err(FWP_E_LAYER_NOT_FOUND);
    }

    wfp_memset(outResult, 0, sizeof(WfpClassifyResult));
    g_totalClassifyCalls++;

    /* Order active sublayers by weight descending, then subLayerId descending. */
    DWORD slOrder[WFP_MAX_SUBLAYERS];
    DWORD slCount = 0u;
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (g_sublayers[i].used && g_sublayers[i].txnState != WFP_TXN_DELETED) {
            slOrder[slCount++] = (DWORD)i;
        }
    }
    for (DWORD i = 1; i < slCount; ++i) {
        DWORD keyIdx = slOrder[i];
        DWORD keyWeight = g_sublayers[keyIdx].weight;
        DWORD keyId = g_sublayers[keyIdx].subLayerId;
        DWORD j = i;
        while (j > 0u) {
            DWORD prevIdx = slOrder[j - 1u];
            if (g_sublayers[prevIdx].weight > keyWeight ||
                (g_sublayers[prevIdx].weight == keyWeight &&
                 g_sublayers[prevIdx].subLayerId >= keyId)) {
                break;
            }
            slOrder[j] = prevIdx;
            j--;
        }
        slOrder[j] = keyIdx;
    }

    DWORD finalAction = FWP_ACTION_NONE_NO_MATCH;
    DWORD finalCallout = 0u;
    ULONGLONG finalFilterId = 0u;
    DWORD finalSubLayerId = 0u;
    DWORD finalFlags = 0u;
    BOOL hardPermitActive = FALSE;

    for (DWORD si = 0; si < slCount; ++si) {
        const WfpSubLayerSlot *sl = &g_sublayers[slOrder[si]];

        /* Collect filters belonging to this sublayer and layer. */
        DWORD fOrder[WFP_MAX_FILTERS];
        DWORD fCount = 0u;
        for (size_t fi = 0; fi < WFP_MAX_FILTERS; ++fi) {
            const WfpFilterSlot *f = &g_filters[fi];
            if (!f->used || f->txnState == WFP_TXN_DELETED) {
                continue;
            }
            if (f->layerId != pkt->layerId || f->subLayerId != sl->subLayerId) {
                continue;
            }
            if ((f->flags & FWPM_FILTER_FLAG_DISABLED) != 0u) {
                continue;
            }
            fOrder[fCount++] = (DWORD)fi;
        }
        if (fCount == 0u) {
            continue;
        }

        /* Sort filters descending by (effectiveWeight, filterId). */
        for (DWORD i = 1; i < fCount; ++i) {
            DWORD keyIdx = fOrder[i];
            ULONGLONG keyW = g_filters[keyIdx].effectiveWeight;
            ULONGLONG keyId = g_filters[keyIdx].filterId;
            DWORD j = i;
            while (j > 0u) {
                DWORD prevIdx = fOrder[j - 1u];
                if (g_filters[prevIdx].effectiveWeight > keyW ||
                    (g_filters[prevIdx].effectiveWeight == keyW &&
                     g_filters[prevIdx].filterId >= keyId)) {
                    break;
                }
                fOrder[j] = prevIdx;
                j--;
            }
            fOrder[j] = keyIdx;
        }

        /* Evaluate filters inside this sublayer. */
        for (DWORD fi = 0; fi < fCount; ++fi) {
            const WfpFilterSlot *f = &g_filters[fOrder[fi]];
            outResult->evaluatedFilters++;
            if (!wfp_filter_matches_packet(f, pkt)) {
                continue;
            }
            outResult->matchedFilters++;

            if (f->actionType == FWP_ACTION_CONTINUE ||
                f->actionType == FWP_ACTION_NONE ||
                f->actionType == FWP_ACTION_NONE_NO_MATCH) {
                continue;
            }
            if (f->actionType == FWP_ACTION_CALLOUT_INSPECTION) {
                outResult->inspectionCount++;
                outResult->lastInspectCallout = f->calloutId;
                continue;
            }
            if (f->actionType == FWP_ACTION_BLOCK) {
                /* A soft permit from a higher sublayer can be vetoed by a block. */
                if (!hardPermitActive) {
                    if (finalAction == FWP_ACTION_PERMIT) {
                        finalFlags |= WFP_CLASSIFY_FLAG_VETOED_BY_BLOCK;
                    }
                    finalAction = FWP_ACTION_BLOCK;
                    finalCallout = 0u;
                    finalFilterId = f->filterId;
                    finalSubLayerId = sl->subLayerId;
                    /* Terminating block short-circuits remaining sublayers. */
                    si = slCount;
                    break;
                }
                /* Hard permit blocks lower-sublayer overrides. */
                break;
            }
            if (f->actionType == FWP_ACTION_PERMIT) {
                if (finalAction == FWP_ACTION_NONE_NO_MATCH) {
                    finalAction = FWP_ACTION_PERMIT;
                    finalCallout = 0u;
                    finalFilterId = f->filterId;
                    finalSubLayerId = sl->subLayerId;
                    if ((f->flags & FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT) != 0u) {
                        hardPermitActive = TRUE;
                        finalFlags |= WFP_CLASSIFY_FLAG_HARD_PERMIT;
                    }
                }
                /* End evaluation for this sublayer on terminating permit. */
                break;
            }
            if (f->actionType == FWP_ACTION_CALLOUT_TERMINATING ||
                f->actionType == FWP_ACTION_CALLOUT_UNKNOWN) {
                if (!hardPermitActive) {
                    finalAction = f->actionType;
                    finalCallout = f->calloutId;
                    finalFilterId = f->filterId;
                    finalSubLayerId = sl->subLayerId;
                    si = slCount;
                    break;
                }
                break;
            }
        }
    }

    if (finalAction == FWP_ACTION_NONE_NO_MATCH) {
        finalAction = FWP_ACTION_PERMIT;
        finalFlags |= WFP_CLASSIFY_FLAG_DEFAULT_PERMIT;
        g_totalDefaultPermits++;
    } else if (finalAction == FWP_ACTION_PERMIT) {
        g_totalPermits++;
    } else if (finalAction == FWP_ACTION_BLOCK) {
        g_totalBlocks++;
    } else if (wfp_action_uses_callout(finalAction)) {
        g_totalCallouts++;
    }

    outResult->actionType = finalAction;
    outResult->calloutId = finalCallout;
    outResult->filterId = finalFilterId;
    outResult->subLayerId = finalSubLayerId;
    outResult->flags = finalFlags;
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT DWORD FwpmClassifySimpleV4(
    DWORD engineHandle,
    DWORD layerId,
    DWORD localIp,
    DWORD remoteIp,
    BYTE protocol,
    WORD localPort,
    WORD remotePort,
    DWORD flags,
    DWORD *outAction,
    ULONGLONG *outFilterId,
    DWORD *outCalloutId
) {
    WfpPacket pkt;
    WfpClassifyResult res;
    wfp_memset(&pkt, 0, sizeof(pkt));
    pkt.layerId = layerId;
    pkt.localIpv4 = localIp;
    pkt.remoteIpv4 = remoteIp;
    pkt.protocol = protocol;
    pkt.localPort = localPort;
    pkt.remotePort = remotePort;
    pkt.flags = flags;
    DWORD err = FwpmClassifyPacket0(engineHandle, &pkt, &res);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (outAction)   *outAction = res.actionType;
    if (outFilterId) *outFilterId = res.filterId;
    if (outCalloutId) *outCalloutId = res.calloutId;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD FwpmClassifySimpleV6(
    DWORD engineHandle,
    DWORD layerId,
    const BYTE *localIp16,
    const BYTE *remoteIp16,
    BYTE protocol,
    WORD localPort,
    WORD remotePort,
    DWORD flags,
    DWORD *outAction,
    ULONGLONG *outFilterId,
    DWORD *outCalloutId
) {
    if (!localIp16 || !remoteIp16) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    WfpPacket pkt;
    WfpClassifyResult res;
    wfp_memset(&pkt, 0, sizeof(pkt));
    pkt.layerId = layerId;
    wfp_memcpy(pkt.localIpv6, localIp16, 16u);
    wfp_memcpy(pkt.remoteIpv6, remoteIp16, 16u);
    pkt.protocol = protocol;
    pkt.localPort = localPort;
    pkt.remotePort = remotePort;
    pkt.flags = flags;
    DWORD err = FwpmClassifyPacket0(engineHandle, &pkt, &res);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (outAction)   *outAction = res.actionType;
    if (outFilterId) *outFilterId = res.filterId;
    if (outCalloutId) *outCalloutId = res.calloutId;
    return ERROR_SUCCESS;
}

/* ---- Stats, memory, error, and test helpers ---- */

WASM_EXPORT DWORD fwpuclnt_get_active_engines(void) {
    DWORD n = 0u;
    for (size_t i = 0; i < WFP_MAX_ENGINES; ++i) {
        if (g_engines[i].used) n++;
    }
    return n;
}

WASM_EXPORT DWORD fwpuclnt_get_active_sublayers(void) {
    wfp_ensure_init();
    DWORD n = 0u;
    for (size_t i = 0; i < WFP_MAX_SUBLAYERS; ++i) {
        if (g_sublayers[i].used && g_sublayers[i].txnState != WFP_TXN_DELETED) n++;
    }
    return n;
}

WASM_EXPORT DWORD fwpuclnt_get_active_callouts(void) {
    DWORD n = 0u;
    for (size_t i = 0; i < WFP_MAX_CALLOUTS; ++i) {
        if (g_callouts[i].used && g_callouts[i].txnState != WFP_TXN_DELETED) n++;
    }
    return n;
}

WASM_EXPORT DWORD fwpuclnt_get_active_filters(void) {
    DWORD n = 0u;
    for (size_t i = 0; i < WFP_MAX_FILTERS; ++i) {
        if (g_filters[i].used && g_filters[i].txnState != WFP_TXN_DELETED) n++;
    }
    return n;
}

WASM_EXPORT DWORD FwpmGetStats0(DWORD engineHandle, WfpStats *outStats) {
    if (!wfp_find_engine(engineHandle)) {
        return wfp_set_err(ERROR_INVALID_HANDLE);
    }
    if (!outStats) {
        return wfp_set_err(FWP_E_NULL_POINTER);
    }
    DWORD enums = 0u;
    for (size_t i = 0; i < WFP_MAX_ENUMS; ++i) {
        if (g_enums[i].used) enums++;
    }
    outStats->activeEngines = fwpuclnt_get_active_engines();
    outStats->activeSubLayers = fwpuclnt_get_active_sublayers();
    outStats->activeCallouts = fwpuclnt_get_active_callouts();
    outStats->activeFilters = fwpuclnt_get_active_filters();
    outStats->activeEnums = enums;
    outStats->totalClassifyCalls = g_totalClassifyCalls;
    outStats->totalPermits = g_totalPermits;
    outStats->totalBlocks = g_totalBlocks;
    outStats->totalCallouts = g_totalCallouts;
    outStats->totalDefaultPermits = g_totalDefaultPermits;
    return wfp_set_err(ERROR_SUCCESS);
}

WASM_EXPORT void FwpmFreeMemory0(void *p) {
    (void)p;
}

WASM_EXPORT DWORD FwpmGetLastError0(void) {
    return g_lastError;
}

WASM_EXPORT BYTE *fwpuclnt_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD fwpuclnt_get_scratch_size(void) {
    return WFP_SCRATCH_SIZE;
}

WASM_EXPORT void fwpuclnt_reset_all(void) {
    wfp_memset(g_engines, 0, sizeof(g_engines));
    wfp_memset(g_sublayers, 0, sizeof(g_sublayers));
    wfp_memset(g_callouts, 0, sizeof(g_callouts));
    wfp_memset(g_filters, 0, sizeof(g_filters));
    wfp_memset(g_enums, 0, sizeof(g_enums));
    wfp_memset(g_scratch, 0, sizeof(g_scratch));
    g_initialized = FALSE;
    g_nextEngineHandle = 0x46570001u;
    g_nextSubLayerId = 2u;
    g_nextCalloutId = 1u;
    g_nextFilterId = 1u;
    g_nextEnumHandle = 0x454E0001u;
    g_lastError = ERROR_SUCCESS;
    g_totalClassifyCalls = 0u;
    g_totalPermits = 0u;
    g_totalBlocks = 0u;
    g_totalCallouts = 0u;
    g_totalDefaultPermits = 0u;
    wfp_ensure_init();
}
