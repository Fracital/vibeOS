/*
 * Cisco NetFlow v5 / NetFlow v9 (RFC 3954) / IPFIX v10 (RFC 7011)
 * flow export packet parser, encoder, static template cache, and
 * standard Information Element (IE) name lookup.
 *
 * Standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - Cisco NetFlow Version 5 Datagram Format:
 *       24-byte header + N x 48-byte flow records (big-endian)
 *   - IETF RFC 3954 (Cisco Systems NetFlow Services Export Version 9):
 *       20-byte header + FlowSets:
 *         FlowSet ID 0     = Template FlowSet
 *         FlowSet ID 1     = Options Template FlowSet
 *         FlowSet ID >=256 = Data FlowSet
 *   - IETF RFC 7011 (Specification of the IP Flow Information Export
 *     (IPFIX) Protocol for the Exchange of Flow Information):
 *       16-byte header + Sets:
 *         Set ID 2     = Template Set (count 0 = template withdrawal)
 *         Set ID 3     = Options Template Set (count 0 = withdrawal)
 *         Set ID >=256 = Data Set
 *       Enterprise bit (0x8000) in IE ID indicates 32-bit PEN follows length
 *       Field length 0xFFFF indicates variable-length Information Element
 *   - IANA IPFIX Information Elements registry (common IDs)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and static buffer sizes ---- */

#define NF_ABI_VERSION          0x00010000u
#define NF_SCRATCH_SIZE         8192u
#define NF_BUILD_BUF_SIZE       4096u
#define NF_STR_BUF_SIZE         128u

static BYTE g_nf_scratch[NF_SCRATCH_SIZE];
static BYTE g_nf_build_buf[NF_BUILD_BUF_SIZE];
static BYTE g_nf_str_buf[NF_STR_BUF_SIZE];

/* ---- Protocol versions and header sizes ---- */

#define NF_VERSION_5            5u
#define NF_VERSION_9            9u
#define NF_VERSION_IPFIX        10u

#define NF_V5_HEADER_LEN        24u
#define NF_V5_RECORD_LEN        48u
#define NF_V5_MAX_RECORDS       30u
#define NF_V5_MAX_PACKET_LEN    (NF_V5_HEADER_LEN + NF_V5_MAX_RECORDS * NF_V5_RECORD_LEN)

#define NF_V9_HEADER_LEN        20u
#define NF_V9_FLOWSET_HDR_LEN   4u
#define NF_V9_FS_TEMPLATE       0u
#define NF_V9_FS_OPTIONS_TMPL   1u
#define NF_V9_FS_DATA_MIN       256u

#define IPFIX_HEADER_LEN        16u
#define IPFIX_SET_HDR_LEN       4u
#define IPFIX_SET_TEMPLATE      2u
#define IPFIX_SET_OPTIONS_TMPL  3u
#define IPFIX_SET_DATA_MIN      256u

#define IPFIX_ENTERPRISE_BIT    0x8000u
#define IPFIX_IE_ID_MASK        0x7FFFu
#define IPFIX_VARLEN_MARKER     0xFFFFu

/* ---- Template cache sizing ---- */

#define NF_MAX_TEMPLATES        64u
#define NF_MAX_TEMPLATE_FIELDS  48u
#define NF_OFFSET_VARIABLE      0xFFFFu

/* ---- Status / error codes ---- */

#define NF_OK                    0
#define NF_MORE                  1
#define NF_DONE                  2
#define NF_ERR_INVALID          -1
#define NF_ERR_BUFFER_SMALL     -2
#define NF_ERR_TRUNCATED        -3
#define NF_ERR_BAD_VERSION      -4
#define NF_ERR_BAD_COUNT        -5
#define NF_ERR_BAD_LENGTH       -6
#define NF_ERR_BAD_FLOWSET_ID   -7
#define NF_ERR_BAD_TEMPLATE_ID  -8
#define NF_ERR_BAD_FIELD_COUNT  -9
#define NF_ERR_BAD_SCOPE        -10
#define NF_ERR_NOT_FOUND        -11
#define NF_ERR_CACHE_FULL       -12
#define NF_ERR_OVERFLOW         -13
#define NF_ERR_VARLEN_UNSUP     -14

/* ---- Data structures ---- */

typedef struct {
    WORD  version;
    WORD  count;
    DWORD sys_uptime;
    DWORD unix_secs;
    DWORD unix_nsecs;
    DWORD flow_sequence;
    BYTE  engine_type;
    BYTE  engine_id;
    WORD  sampling_interval;
} NF_V5_HEADER;

typedef struct {
    DWORD srcaddr;
    DWORD dstaddr;
    DWORD nexthop;
    WORD  input;
    WORD  output;
    DWORD packets;
    DWORD octets;
    DWORD first;
    DWORD last;
    WORD  srcport;
    WORD  dstport;
    BYTE  pad1;
    BYTE  tcp_flags;
    BYTE  proto;
    BYTE  tos;
    WORD  src_as;
    WORD  dst_as;
    BYTE  src_mask;
    BYTE  dst_mask;
    WORD  pad2;
} NF_V5_RECORD;

typedef struct {
    WORD  version;
    WORD  count;
    DWORD sys_uptime;
    DWORD unix_secs;
    DWORD sequence_number;
    DWORD source_id;
} NF_V9_HEADER;

typedef struct {
    WORD  version;
    WORD  length;
    DWORD export_time;
    DWORD sequence_number;
    DWORD observation_domain_id;
} IPFIX_HEADER;

typedef struct {
    WORD  id;
    WORD  length;
    DWORD data_offset;
    DWORD data_len;
} NF_SET_INFO;

typedef struct {
    WORD  ie_id;
    WORD  length;
    DWORD enterprise_id;
    WORD  offset;
    BYTE  is_enterprise;
    BYTE  is_scope;
} NF_TEMPLATE_FIELD;

typedef struct {
    BYTE  in_use;
    BYTE  is_options;
    BYTE  has_varlen;
    BYTE  reserved;
    WORD  version;
    WORD  template_id;
    DWORD domain_id;
    WORD  field_count;
    WORD  scope_count;
    DWORD total_len;
    DWORD last_seen;
    DWORD hit_count;
    NF_TEMPLATE_FIELD fields[NF_MAX_TEMPLATE_FIELDS];
} NF_TEMPLATE_ENTRY;

typedef struct {
    DWORD templates_added;
    DWORD templates_updated;
    DWORD templates_withdrawn;
    DWORD options_templates;
    DWORD data_sets;
    DWORD data_records;
    DWORD unknown_templates;
    DWORD padding_bytes;
} NF_INGEST_STATS;

typedef struct {
    DWORD off;
    DWORD count;
    DWORD sys_uptime;
    DWORD unix_secs;
    DWORD unix_nsecs;
    DWORD flow_sequence;
    BYTE  engine_type;
    BYTE  engine_id;
    WORD  sampling_interval;
    BYTE  active;
} NF_V5_BUILDER;

static NF_TEMPLATE_ENTRY g_nf_cache[NF_MAX_TEMPLATES];
static DWORD g_nf_cache_clock = 1u;
static NF_INGEST_STATS g_nf_last_stats;
static NF_V5_BUILDER g_nf_v5_builder;

/* ---- Standard IE lookup table ---- */

typedef struct {
    WORD ie_id;
    WORD std_len;
    const char *name;
} NF_IE_DESC;

static const NF_IE_DESC g_nf_ie_table[] = {
    {   1u, 4u, "octetDeltaCount" },
    {   2u, 4u, "packetDeltaCount" },
    {   3u, 4u, "deltaFlowCount" },
    {   4u, 1u, "protocolIdentifier" },
    {   5u, 1u, "ipClassOfService" },
    {   6u, 2u, "tcpControlBits" },
    {   7u, 2u, "sourceTransportPort" },
    {   8u, 4u, "sourceIPv4Address" },
    {   9u, 1u, "sourceIPv4PrefixLength" },
    {  10u, 4u, "ingressInterface" },
    {  11u, 2u, "destinationTransportPort" },
    {  12u, 4u, "destinationIPv4Address" },
    {  13u, 1u, "destinationIPv4PrefixLength" },
    {  14u, 4u, "egressInterface" },
    {  15u, 4u, "ipNextHopIPv4Address" },
    {  16u, 4u, "bgpSourceAsNumber" },
    {  17u, 4u, "bgpDestinationAsNumber" },
    {  18u, 4u, "bgpNexthopIPv4Address" },
    {  19u, 8u, "postMCastPacketDeltaCount" },
    {  20u, 8u, "postMCastOctetDeltaCount" },
    {  21u, 4u, "flowEndSysUpTime" },
    {  22u, 4u, "flowStartSysUpTime" },
    {  23u, 8u, "postOctetDeltaCount" },
    {  24u, 8u, "postPacketDeltaCount" },
    {  25u, 8u, "minimumIpTotalLength" },
    {  26u, 8u, "maximumIpTotalLength" },
    {  27u, 16u, "sourceIPv6Address" },
    {  28u, 16u, "destinationIPv6Address" },
    {  29u, 1u, "sourceIPv6PrefixLength" },
    {  30u, 1u, "destinationIPv6PrefixLength" },
    {  31u, 4u, "flowLabelIPv6" },
    {  32u, 2u, "icmpTypeCodeIPv4" },
    {  33u, 1u, "igmpType" },
    {  34u, 4u, "samplingInterval" },
    {  35u, 1u, "samplingAlgorithm" },
    {  36u, 2u, "flowActiveTimeout" },
    {  37u, 2u, "flowIdleTimeout" },
    {  38u, 1u, "engineType" },
    {  39u, 1u, "engineId" },
    {  40u, 8u, "exportedOctetTotalCount" },
    {  41u, 8u, "exportedMessageTotalCount" },
    {  42u, 8u, "exportedFlowRecordTotalCount" },
    {  44u, 4u, "sourceIPv4Prefix" },
    {  45u, 4u, "destinationIPv4Prefix" },
    {  46u, 1u, "mplsTopLabelType" },
    {  47u, 4u, "mplsTopLabelIPv4Address" },
    {  48u, 4u, "samplerId" },
    {  49u, 1u, "samplerMode" },
    {  50u, 4u, "samplerRandomInterval" },
    {  52u, 1u, "minimumTTL" },
    {  53u, 1u, "maximumTTL" },
    {  54u, 4u, "fragmentIdentification" },
    {  55u, 1u, "postIpClassOfService" },
    {  56u, 6u, "sourceMacAddress" },
    {  57u, 6u, "postDestinationMacAddress" },
    {  58u, 2u, "vlanId" },
    {  59u, 2u, "postVlanId" },
    {  60u, 1u, "ipVersion" },
    {  61u, 1u, "flowDirection" },
    {  62u, 16u, "ipNextHopIPv6Address" },
    {  63u, 16u, "bgpNexthopIPv6Address" },
    {  64u, 4u, "ipv6ExtensionHeaders" },
    {  70u, 3u, "mplsTopLabelStackSection" },
    {  71u, 3u, "mplsLabelStackSection2" },
    {  72u, 3u, "mplsLabelStackSection3" },
    {  73u, 3u, "mplsLabelStackSection4" },
    {  74u, 3u, "mplsLabelStackSection5" },
    {  75u, 3u, "mplsLabelStackSection6" },
    {  76u, 3u, "mplsLabelStackSection7" },
    {  77u, 3u, "mplsLabelStackSection8" },
    {  78u, 3u, "mplsLabelStackSection9" },
    {  79u, 3u, "mplsLabelStackSection10" },
    {  80u, 6u, "destinationMacAddress" },
    {  81u, 6u, "postSourceMacAddress" },
    {  82u, 0xFFFFu, "interfaceName" },
    {  83u, 0xFFFFu, "interfaceDescription" },
    {  84u, 0xFFFFu, "samplerName" },
    {  85u, 8u, "octetTotalCount" },
    {  86u, 8u, "packetTotalCount" },
    {  88u, 2u, "fragmentOffset" },
    {  89u, 1u, "forwardingStatus" },
    {  90u, 8u, "mplsVpnRouteDistinguisher" },
    {  91u, 1u, "mplsTopLabelPrefixLength" },
    {  92u, 4u, "srcTrafficIndex" },
    {  93u, 4u, "dstTrafficIndex" },
    {  94u, 0xFFFFu, "applicationDescription" },
    {  95u, 0xFFFFu, "applicationId" },
    {  96u, 0xFFFFu, "applicationName" },
    {  98u, 1u, "postIpDiffServCodePoint" },
    {  99u, 4u, "multicastReplicationFactor" },
    { 128u, 4u, "bgpNextAdjacentAsNumber" },
    { 129u, 4u, "bgpPrevAdjacentAsNumber" },
    { 130u, 4u, "exporterIPv4Address" },
    { 131u, 16u, "exporterIPv6Address" },
    { 132u, 8u, "droppedOctetDeltaCount" },
    { 133u, 8u, "droppedPacketDeltaCount" },
    { 134u, 8u, "droppedOctetTotalCount" },
    { 135u, 8u, "droppedPacketTotalCount" },
    { 136u, 1u, "flowEndReason" },
    { 137u, 8u, "commonPropertiesId" },
    { 138u, 8u, "observationPointId" },
    { 139u, 2u, "icmpTypeCodeIPv6" },
    { 140u, 16u, "mplsTopLabelIPv6Address" },
    { 141u, 4u, "lineCardId" },
    { 142u, 4u, "portId" },
    { 143u, 4u, "meteringProcessId" },
    { 144u, 4u, "exportingProcessId" },
    { 145u, 2u, "templateId" },
    { 146u, 1u, "wlanChannelId" },
    { 147u, 0xFFFFu, "wlanSSID" },
    { 148u, 8u, "flowId" },
    { 149u, 4u, "observationDomainId" },
    { 150u, 4u, "flowStartSeconds" },
    { 151u, 4u, "flowEndSeconds" },
    { 152u, 8u, "flowStartMilliseconds" },
    { 153u, 8u, "flowEndMilliseconds" },
    { 154u, 8u, "flowStartMicroseconds" },
    { 155u, 8u, "flowEndMicroseconds" },
    { 156u, 8u, "flowStartNanoseconds" },
    { 157u, 8u, "flowEndNanoseconds" },
    { 158u, 4u, "flowStartDeltaMicroseconds" },
    { 159u, 4u, "flowEndDeltaMicroseconds" },
    { 160u, 8u, "systemInitTimeMilliseconds" },
    { 161u, 4u, "flowDurationMilliseconds" },
    { 162u, 4u, "flowDurationMicroseconds" },
    { 163u, 8u, "observedFlowTotalCount" },
    { 164u, 8u, "ignoredPacketTotalCount" },
    { 165u, 8u, "ignoredOctetTotalCount" },
    { 166u, 8u, "notSentFlowTotalCount" },
    { 167u, 8u, "notSentPacketTotalCount" },
    { 168u, 8u, "notSentOctetTotalCount" },
    { 169u, 16u, "destinationIPv6Prefix" },
    { 170u, 16u, "sourceIPv6Prefix" },
    { 171u, 8u, "postOctetTotalCount" },
    { 172u, 8u, "postPacketTotalCount" },
    { 173u, 8u, "flowKeyIndicator" },
    { 174u, 8u, "postMCastPacketTotalCount" },
    { 175u, 8u, "postMCastOctetTotalCount" },
    { 176u, 1u, "icmpTypeIPv4" },
    { 177u, 1u, "icmpCodeIPv4" },
    { 178u, 1u, "icmpTypeIPv6" },
    { 179u, 1u, "icmpCodeIPv6" },
    { 180u, 2u, "udpSourcePort" },
    { 181u, 2u, "udpDestinationPort" },
    { 182u, 2u, "tcpSourcePort" },
    { 183u, 2u, "tcpDestinationPort" },
    { 184u, 4u, "tcpSequenceNumber" },
    { 185u, 4u, "tcpAcknowledgementNumber" },
    { 186u, 2u, "tcpWindowSize" },
    { 187u, 2u, "tcpUrgentPointer" },
    { 188u, 1u, "tcpHeaderLength" },
    { 189u, 1u, "ipHeaderLength" },
    { 190u, 2u, "totalLengthIPv4" },
    { 191u, 2u, "payloadLengthIPv6" },
    { 192u, 1u, "ipTTL" },
    { 193u, 1u, "nextHeaderIPv6" },
    { 194u, 4u, "mplsPayloadLength" },
    { 195u, 1u, "ipDiffServCodePoint" },
    { 196u, 1u, "ipPrecedence" },
    { 197u, 1u, "fragmentFlags" },
    { 205u, 2u, "udpMessageLength" },
    { 206u, 1u, "isMulticast" },
    { 210u, 3u, "paddingOctets" },
    { 225u, 4u, "postNATSourceIPv4Address" },
    { 226u, 4u, "postNATDestinationIPv4Address" },
    { 227u, 2u, "postNAPTSourceTransportPort" },
    { 228u, 2u, "postNAPTDestinationTransportPort" },
    { 229u, 1u, "natOriginatingAddressRealm" },
    { 230u, 1u, "natEvent" },
    { 234u, 4u, "ingressVRFID" },
    { 235u, 4u, "egressVRFID" },
    { 243u, 2u, "dot1qVlanId" },
    { 244u, 1u, "dot1qPriority" },
    { 245u, 2u, "dot1qCustomerVlanId" },
    { 246u, 1u, "dot1qCustomerPriority" },
    { 253u, 2u, "dot1qDEI" },
    { 256u, 2u, "ethernetType" },
    { 281u, 16u, "postNATSourceIPv6Address" },
    { 282u, 16u, "postNATDestinationIPv6Address" },
    { 298u, 8u, "initiatorPackets" },
    { 299u, 8u, "responderPackets" },
    { 305u, 4u, "samplingSize" },
    { 306u, 4u, "samplingPopulation" },
    { 309u, 4u, "samplingPacketInterval" },
    { 310u, 4u, "samplingPacketSpace" },
    { 312u, 4u, "samplingTimeInterval" },
    { 313u, 4u, "samplingTimeSpace" },
    { 314u, 4u, "samplingProbability" },
    { 318u, 0xFFFFu, "dataLinkFrameSection" },
    { 322u, 8u, "observationTimeSeconds" },
    { 323u, 8u, "observationTimeMilliseconds" },
    { 324u, 8u, "observationTimeMicroseconds" },
    { 325u, 8u, "observationTimeNanoseconds" },
};

#define NF_IE_TABLE_LEN ((DWORD)(sizeof(g_nf_ie_table) / sizeof(g_nf_ie_table[0])))

/* ---- Freestanding byte/string helpers (no libc calls) ---- */

INTERNAL __attribute__((noinline)) void nf_zero(void *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL __attribute__((noinline)) void nf_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD nf_cstr_len(const char *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL DWORD nf_copy_cstr(BYTE *out, DWORD out_cap, const char *s) {
    DWORD n = 0u;
    if (out == NULL || out_cap == 0u || s == NULL) {
        return 0u;
    }
    while (s[n] != '\0' && n + 1u < out_cap) {
        out[n] = (BYTE)s[n];
        n++;
    }
    out[n] = 0u;
    return n;
}

INTERNAL BYTE nf_ascii_lower(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

INTERNAL int nf_str_ieq_n(const char *cstr, const BYTE *b, DWORD blen) {
    DWORD i = 0u;
    while (i < blen && cstr[i] != '\0') {
        if (nf_ascii_lower((BYTE)cstr[i]) != nf_ascii_lower(b[i])) {
            return 0;
        }
        i++;
    }
    return (i == blen && cstr[i] == '\0') ? 1 : 0;
}

INTERNAL DWORD nf_write_u32_dec(BYTE *out, DWORD out_cap, DWORD val) {
    BYTE tmp[12];
    DWORD t = 0u;
    DWORD i = 0u;
    if (out == NULL || out_cap == 0u) {
        return 0u;
    }
    if (val == 0u) {
        out[0] = (BYTE)'0';
        return 1u;
    }
    while (val > 0u && t < 12u) {
        tmp[t++] = (BYTE)('0' + (val % 10u));
        val /= 10u;
    }
    while (t > 0u && i < out_cap) {
        out[i++] = tmp[--t];
    }
    return i;
}

/* ---- Big-endian wire helpers ---- */

INTERNAL WORD nf_rd16_be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD nf_rd32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |  (DWORD)p[3];
}

INTERNAL QWORD nf_rd_uint_be(const BYTE *p, DWORD len) {
    QWORD v = 0u;
    DWORD i;
    for (i = 0u; i < len; i++) {
        v = (v << 8) | (QWORD)p[i];
    }
    return v;
}

INTERNAL void nf_wr16_be(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void nf_wr32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Module metadata & scratch ABI ---- */

WASM_EXPORT DWORD nf_abi_version(void) {
    return NF_ABI_VERSION;
}

WASM_EXPORT BYTE *nf_scratch_ptr(void) {
    return g_nf_scratch;
}

WASM_EXPORT DWORD nf_scratch_size(void) {
    return NF_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *nf_build_buf_ptr(void) {
    return g_nf_build_buf;
}

WASM_EXPORT DWORD nf_build_buf_size(void) {
    return NF_BUILD_BUF_SIZE;
}

WASM_EXPORT const BYTE *nf_err_string(LONG err) {
    const char *msg = "unknown error";
    switch (err) {
        case NF_OK:                  msg = "ok"; break;
        case NF_MORE:                msg = "more data"; break;
        case NF_DONE:                msg = "done"; break;
        case NF_ERR_INVALID:         msg = "invalid argument"; break;
        case NF_ERR_BUFFER_SMALL:    msg = "buffer too small"; break;
        case NF_ERR_TRUNCATED:       msg = "truncated packet"; break;
        case NF_ERR_BAD_VERSION:     msg = "unsupported version"; break;
        case NF_ERR_BAD_COUNT:       msg = "invalid record count"; break;
        case NF_ERR_BAD_LENGTH:      msg = "invalid length"; break;
        case NF_ERR_BAD_FLOWSET_ID:  msg = "invalid flowset or set id"; break;
        case NF_ERR_BAD_TEMPLATE_ID: msg = "invalid template id"; break;
        case NF_ERR_BAD_FIELD_COUNT: msg = "invalid field count"; break;
        case NF_ERR_BAD_SCOPE:       msg = "invalid scope field count"; break;
        case NF_ERR_NOT_FOUND:       msg = "not found"; break;
        case NF_ERR_CACHE_FULL:      msg = "template cache full"; break;
        case NF_ERR_OVERFLOW:        msg = "overflow"; break;
        case NF_ERR_VARLEN_UNSUP:    msg = "variable length unsupported"; break;
        default: break;
    }
    nf_copy_cstr(g_nf_str_buf, NF_STR_BUF_SIZE, msg);
    return g_nf_str_buf;
}

WASM_EXPORT WORD nf_peek_version(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < 2u) {
        return 0u;
    }
    return nf_rd16_be(buf);
}

/* ---- Formatting & protocol helpers ---- */

WASM_EXPORT LONG nf_ipv4_format(DWORD ip_host, BYTE *out, DWORD out_cap) {
    DWORD pos = 0u;
    DWORD i;
    if (out == NULL || out_cap < 16u) {
        return NF_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < 4u; i++) {
        DWORD oct = (ip_host >> (24u - i * 8u)) & 0xFFu;
        pos += nf_write_u32_dec(out + pos, out_cap - pos - 1u, oct);
        if (i < 3u) {
            if (pos + 1u >= out_cap) {
                return NF_ERR_BUFFER_SMALL;
            }
            out[pos++] = (BYTE)'.';
        }
    }
    out[pos] = 0u;
    return (LONG)pos;
}

WASM_EXPORT const BYTE *nf_proto_name(DWORD proto) {
    const char *s = "UNKNOWN";
    switch (proto & 0xFFu) {
        case 1u:   s = "ICMP"; break;
        case 2u:   s = "IGMP"; break;
        case 6u:   s = "TCP"; break;
        case 17u:  s = "UDP"; break;
        case 41u:  s = "IPv6"; break;
        case 47u:  s = "GRE"; break;
        case 50u:  s = "ESP"; break;
        case 51u:  s = "AH"; break;
        case 58u:  s = "ICMPv6"; break;
        case 89u:  s = "OSPF"; break;
        case 132u: s = "SCTP"; break;
        default: break;
    }
    nf_copy_cstr(g_nf_str_buf, NF_STR_BUF_SIZE, s);
    return g_nf_str_buf;
}

WASM_EXPORT LONG nf_tcp_flags_format(DWORD flags, BYTE *out, DWORD out_cap) {
    static const char bits[6] = { 'U', 'A', 'P', 'R', 'S', 'F' };
    static const BYTE masks[6] = { 0x20u, 0x10u, 0x08u, 0x04u, 0x02u, 0x01u };
    DWORD i;
    DWORD pos = 0u;
    if (out == NULL || out_cap < 7u) {
        return NF_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < 6u; i++) {
        out[pos++] = ((flags & masks[i]) != 0u) ? (BYTE)bits[i] : (BYTE)'.';
    }
    out[pos] = 0u;
    return (LONG)pos;
}

/* ---- Standard IE name lookup ---- */

INTERNAL const NF_IE_DESC *nf_find_ie_desc(DWORD ie_id) {
    DWORD lo = 0u;
    DWORD hi = NF_IE_TABLE_LEN;
    WORD target = (WORD)(ie_id & IPFIX_IE_ID_MASK);
    while (lo < hi) {
        DWORD mid = lo + ((hi - lo) >> 1);
        WORD cur = g_nf_ie_table[mid].ie_id;
        if (cur == target) {
            return &g_nf_ie_table[mid];
        }
        if (cur < target) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }
    return NULL;
}

WASM_EXPORT DWORD nf_ie_table_count(void) {
    return NF_IE_TABLE_LEN;
}

WASM_EXPORT const BYTE *nf_ie_name(DWORD ie_id) {
    const NF_IE_DESC *d = nf_find_ie_desc(ie_id);
    if (d == NULL) {
        return NULL;
    }
    return (const BYTE *)d->name;
}

WASM_EXPORT LONG nf_ie_name_copy(DWORD ie_id, BYTE *out, DWORD out_cap) {
    const NF_IE_DESC *d;
    if (out == NULL || out_cap == 0u) {
        return NF_ERR_BUFFER_SMALL;
    }
    d = nf_find_ie_desc(ie_id);
    if (d == NULL) {
        out[0] = 0u;
        return NF_ERR_NOT_FOUND;
    }
    return (LONG)nf_copy_cstr(out, out_cap, d->name);
}

WASM_EXPORT DWORD nf_ie_std_length(DWORD ie_id) {
    const NF_IE_DESC *d = nf_find_ie_desc(ie_id);
    if (d == NULL) {
        return 0u;
    }
    return (DWORD)d->std_len;
}

WASM_EXPORT LONG nf_ie_lookup_by_name(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (name == NULL || name_len == 0u) {
        return NF_ERR_INVALID;
    }
    for (i = 0u; i < NF_IE_TABLE_LEN; i++) {
        if (nf_str_ieq_n(g_nf_ie_table[i].name, name, name_len)) {
            return (LONG)g_nf_ie_table[i].ie_id;
        }
    }
    return NF_ERR_NOT_FOUND;
}

/* ---- Static template cache ---- */

INTERNAL DWORD nf_cache_next_tick(void) {
    g_nf_cache_clock++;
    if (g_nf_cache_clock == 0u) {
        g_nf_cache_clock = 1u;
    }
    return g_nf_cache_clock;
}

INTERNAL LONG nf_cache_find_slot(WORD version, DWORD domain_id, WORD template_id) {
    DWORD i;
    for (i = 0u; i < NF_MAX_TEMPLATES; i++) {
        if (g_nf_cache[i].in_use != 0u &&
            g_nf_cache[i].version == version &&
            g_nf_cache[i].domain_id == domain_id &&
            g_nf_cache[i].template_id == template_id) {
            return (LONG)i;
        }
    }
    return NF_ERR_NOT_FOUND;
}

INTERNAL DWORD nf_cache_alloc_slot(WORD version, DWORD domain_id, WORD template_id, BYTE *was_update) {
    DWORD i;
    LONG existing = nf_cache_find_slot(version, domain_id, template_id);
    if (existing >= 0) {
        if (was_update != NULL) {
            *was_update = 1u;
        }
        return (DWORD)existing;
    }
    if (was_update != NULL) {
        *was_update = 0u;
    }
    for (i = 0u; i < NF_MAX_TEMPLATES; i++) {
        if (g_nf_cache[i].in_use == 0u) {
            return i;
        }
    }
    /* Replace oldest entry (LRU by last_seen tick). */
    {
        DWORD oldest_idx = 0u;
        DWORD oldest_tick = g_nf_cache[0].last_seen;
        for (i = 1u; i < NF_MAX_TEMPLATES; i++) {
            if (g_nf_cache[i].last_seen < oldest_tick) {
                oldest_tick = g_nf_cache[i].last_seen;
                oldest_idx = i;
            }
        }
        return oldest_idx;
    }
}

INTERNAL void nf_template_recompute_offsets(NF_TEMPLATE_ENTRY *t) {
    DWORD i;
    DWORD cur = 0u;
    BYTE var = 0u;
    for (i = 0u; i < (DWORD)t->field_count; i++) {
        if (var != 0u || t->fields[i].length == IPFIX_VARLEN_MARKER) {
            t->fields[i].offset = NF_OFFSET_VARIABLE;
            var = 1u;
        } else {
            t->fields[i].offset = (WORD)cur;
            cur += (DWORD)t->fields[i].length;
        }
    }
    t->has_varlen = var;
    t->total_len = (var != 0u) ? 0u : cur;
}

WASM_EXPORT void nf_cache_reset(void) {
    nf_zero(g_nf_cache, (DWORD)sizeof(g_nf_cache));
    nf_zero(&g_nf_last_stats, (DWORD)sizeof(g_nf_last_stats));
    g_nf_cache_clock = 1u;
}

WASM_EXPORT DWORD nf_cache_capacity(void) {
    return NF_MAX_TEMPLATES;
}

WASM_EXPORT DWORD nf_cache_max_fields(void) {
    return NF_MAX_TEMPLATE_FIELDS;
}

WASM_EXPORT DWORD nf_cache_count(void) {
    DWORD i;
    DWORD n = 0u;
    for (i = 0u; i < NF_MAX_TEMPLATES; i++) {
        if (g_nf_cache[i].in_use != 0u) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT LONG nf_cache_find(DWORD version, DWORD domain_id, DWORD template_id) {
    LONG slot;
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    slot = nf_cache_find_slot((WORD)version, domain_id, (WORD)template_id);
    if (slot >= 0) {
        g_nf_cache[slot].last_seen = nf_cache_next_tick();
    }
    return slot;
}

WASM_EXPORT LONG nf_cache_remove(DWORD version, DWORD domain_id, DWORD template_id) {
    LONG slot = nf_cache_find_slot((WORD)version, domain_id, (WORD)template_id);
    if (slot < 0) {
        return NF_ERR_NOT_FOUND;
    }
    nf_zero(&g_nf_cache[slot], (DWORD)sizeof(NF_TEMPLATE_ENTRY));
    return NF_OK;
}

WASM_EXPORT LONG nf_cache_put_template(
    DWORD version,
    DWORD domain_id,
    DWORD template_id,
    DWORD is_options,
    DWORD scope_count,
    const NF_TEMPLATE_FIELD *fields,
    DWORD field_count
) {
    BYTE was_update = 0u;
    DWORD slot;
    DWORD i;
    NF_TEMPLATE_ENTRY *t;

    if (version != NF_VERSION_9 && version != NF_VERSION_IPFIX) {
        return NF_ERR_BAD_VERSION;
    }
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    if (field_count == 0u || field_count > NF_MAX_TEMPLATE_FIELDS || fields == NULL) {
        return NF_ERR_BAD_FIELD_COUNT;
    }
    if (is_options != 0u && scope_count > field_count) {
        return NF_ERR_BAD_SCOPE;
    }

    slot = nf_cache_alloc_slot((WORD)version, domain_id, (WORD)template_id, &was_update);
    t = &g_nf_cache[slot];
    nf_zero(t, (DWORD)sizeof(NF_TEMPLATE_ENTRY));

    t->in_use = 1u;
    t->is_options = (is_options != 0u) ? 1u : 0u;
    t->version = (WORD)version;
    t->template_id = (WORD)template_id;
    t->domain_id = domain_id;
    t->field_count = (WORD)field_count;
    t->scope_count = (is_options != 0u) ? (WORD)scope_count : 0u;
    t->last_seen = nf_cache_next_tick();
    t->hit_count = 0u;

    for (i = 0u; i < field_count; i++) {
        t->fields[i].ie_id = fields[i].ie_id;
        t->fields[i].length = fields[i].length;
        t->fields[i].enterprise_id = fields[i].enterprise_id;
        t->fields[i].is_enterprise = fields[i].is_enterprise;
        t->fields[i].is_scope = (is_options != 0u && i < scope_count) ? 1u : 0u;
    }
    nf_template_recompute_offsets(t);

    return (LONG)slot;
}

WASM_EXPORT LONG nf_cache_get_info(DWORD slot, NF_TEMPLATE_ENTRY *out_hdr_only) {
    NF_TEMPLATE_ENTRY *t;
    if (slot >= NF_MAX_TEMPLATES || out_hdr_only == NULL) {
        return NF_ERR_INVALID;
    }
    t = &g_nf_cache[slot];
    if (t->in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    out_hdr_only->in_use = t->in_use;
    out_hdr_only->is_options = t->is_options;
    out_hdr_only->has_varlen = t->has_varlen;
    out_hdr_only->reserved = 0u;
    out_hdr_only->version = t->version;
    out_hdr_only->template_id = t->template_id;
    out_hdr_only->domain_id = t->domain_id;
    out_hdr_only->field_count = t->field_count;
    out_hdr_only->scope_count = t->scope_count;
    out_hdr_only->total_len = t->total_len;
    out_hdr_only->last_seen = t->last_seen;
    out_hdr_only->hit_count = t->hit_count;
    return NF_OK;
}

WASM_EXPORT LONG nf_cache_get_field_count(DWORD slot) {
    if (slot >= NF_MAX_TEMPLATES) {
        return NF_ERR_INVALID;
    }
    if (g_nf_cache[slot].in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    return (LONG)g_nf_cache[slot].field_count;
}

WASM_EXPORT LONG nf_cache_get_total_len(DWORD slot) {
    if (slot >= NF_MAX_TEMPLATES) {
        return NF_ERR_INVALID;
    }
    if (g_nf_cache[slot].in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    if (g_nf_cache[slot].has_varlen != 0u) {
        return NF_ERR_VARLEN_UNSUP;
    }
    return (LONG)g_nf_cache[slot].total_len;
}

WASM_EXPORT LONG nf_cache_get_field(DWORD slot, DWORD field_idx, NF_TEMPLATE_FIELD *out) {
    NF_TEMPLATE_ENTRY *t;
    if (slot >= NF_MAX_TEMPLATES || out == NULL) {
        return NF_ERR_INVALID;
    }
    t = &g_nf_cache[slot];
    if (t->in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    if (field_idx >= (DWORD)t->field_count) {
        return NF_ERR_INVALID;
    }
    out->ie_id = t->fields[field_idx].ie_id;
    out->length = t->fields[field_idx].length;
    out->enterprise_id = t->fields[field_idx].enterprise_id;
    out->offset = t->fields[field_idx].offset;
    out->is_enterprise = t->fields[field_idx].is_enterprise;
    out->is_scope = t->fields[field_idx].is_scope;
    return NF_OK;
}

WASM_EXPORT LONG nf_cache_get_stats(NF_INGEST_STATS *out) {
    if (out == NULL) {
        return NF_ERR_INVALID;
    }
    out->templates_added = g_nf_last_stats.templates_added;
    out->templates_updated = g_nf_last_stats.templates_updated;
    out->templates_withdrawn = g_nf_last_stats.templates_withdrawn;
    out->options_templates = g_nf_last_stats.options_templates;
    out->data_sets = g_nf_last_stats.data_sets;
    out->data_records = g_nf_last_stats.data_records;
    out->unknown_templates = g_nf_last_stats.unknown_templates;
    out->padding_bytes = g_nf_last_stats.padding_bytes;
    return NF_OK;
}

/* ---- IPFIX variable-length encoding helpers (RFC 7011 Section 7) ---- */

WASM_EXPORT LONG ipfix_decode_varlen(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *out_val_offset,
    DWORD *out_val_len
) {
    DWORD vlen;
    DWORD hdr_len;
    if (buf == NULL || out_val_offset == NULL || out_val_len == NULL) {
        return NF_ERR_INVALID;
    }
    if (buf_len < 1u) {
        return NF_ERR_TRUNCATED;
    }
    if (buf[0] < 255u) {
        vlen = (DWORD)buf[0];
        hdr_len = 1u;
    } else {
        if (buf_len < 3u) {
            return NF_ERR_TRUNCATED;
        }
        vlen = (DWORD)nf_rd16_be(buf + 1u);
        hdr_len = 3u;
    }
    if (hdr_len + vlen > buf_len) {
        return NF_ERR_TRUNCATED;
    }
    *out_val_offset = hdr_len;
    *out_val_len = vlen;
    return (LONG)(hdr_len + vlen);
}

WASM_EXPORT LONG ipfix_encode_varlen_hdr(DWORD value_len, BYTE *out, DWORD out_cap) {
    if (out == NULL) {
        return NF_ERR_INVALID;
    }
    if (value_len < 255u) {
        if (out_cap < 1u) {
            return NF_ERR_BUFFER_SMALL;
        }
        out[0] = (BYTE)value_len;
        return 1;
    }
    if (value_len > 65535u) {
        return NF_ERR_OVERFLOW;
    }
    if (out_cap < 3u) {
        return NF_ERR_BUFFER_SMALL;
    }
    out[0] = 0xFFu;
    nf_wr16_be(out + 1u, (WORD)value_len);
    return 3;
}

/* ---- Data record decoder against cached template ---- */

WASM_EXPORT LONG nf_record_measure(DWORD slot, const BYTE *rec, DWORD rec_max_len) {
    NF_TEMPLATE_ENTRY *t;
    DWORD i;
    DWORD pos = 0u;
    if (slot >= NF_MAX_TEMPLATES || rec == NULL) {
        return NF_ERR_INVALID;
    }
    t = &g_nf_cache[slot];
    if (t->in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    if (t->has_varlen == 0u) {
        if (t->total_len > rec_max_len) {
            return NF_ERR_TRUNCATED;
        }
        return (LONG)t->total_len;
    }
    for (i = 0u; i < (DWORD)t->field_count; i++) {
        WORD flen = t->fields[i].length;
        if (flen == IPFIX_VARLEN_MARKER) {
            DWORD voff = 0u;
            DWORD vlen = 0u;
            LONG adv = ipfix_decode_varlen(rec + pos, rec_max_len - pos, &voff, &vlen);
            if (adv < 0) {
                return adv;
            }
            pos += (DWORD)adv;
        } else {
            if (pos + (DWORD)flen > rec_max_len) {
                return NF_ERR_TRUNCATED;
            }
            pos += (DWORD)flen;
        }
    }
    return (LONG)pos;
}

WASM_EXPORT LONG nf_decode_field_by_index(
    DWORD slot,
    const BYTE *rec,
    DWORD rec_len,
    DWORD field_idx,
    DWORD *out_offset,
    DWORD *out_len
) {
    NF_TEMPLATE_ENTRY *t;
    DWORD i;
    DWORD pos = 0u;
    if (slot >= NF_MAX_TEMPLATES || rec == NULL || out_offset == NULL || out_len == NULL) {
        return NF_ERR_INVALID;
    }
    t = &g_nf_cache[slot];
    if (t->in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    if (field_idx >= (DWORD)t->field_count) {
        return NF_ERR_INVALID;
    }
    for (i = 0u; i < (DWORD)t->field_count; i++) {
        WORD flen = t->fields[i].length;
        DWORD voff = 0u;
        DWORD vlen = 0u;
        DWORD adv = 0u;
        if (flen == IPFIX_VARLEN_MARKER) {
            LONG rc = ipfix_decode_varlen(rec + pos, rec_len - pos, &voff, &vlen);
            if (rc < 0) {
                return rc;
            }
            adv = (DWORD)rc;
        } else {
            if (pos + (DWORD)flen > rec_len) {
                return NF_ERR_TRUNCATED;
            }
            voff = 0u;
            vlen = (DWORD)flen;
            adv = (DWORD)flen;
        }
        if (i == field_idx) {
            *out_offset = pos + voff;
            *out_len = vlen;
            return NF_OK;
        }
        pos += adv;
    }
    return NF_ERR_NOT_FOUND;
}

WASM_EXPORT LONG nf_decode_field_by_ie(
    DWORD slot,
    const BYTE *rec,
    DWORD rec_len,
    DWORD ie_id,
    DWORD enterprise_id,
    DWORD *out_offset,
    DWORD *out_len
) {
    NF_TEMPLATE_ENTRY *t;
    DWORD i;
    if (slot >= NF_MAX_TEMPLATES || rec == NULL || out_offset == NULL || out_len == NULL) {
        return NF_ERR_INVALID;
    }
    t = &g_nf_cache[slot];
    if (t->in_use == 0u) {
        return NF_ERR_NOT_FOUND;
    }
    for (i = 0u; i < (DWORD)t->field_count; i++) {
        if (t->fields[i].ie_id == (WORD)(ie_id & IPFIX_IE_ID_MASK) &&
            t->fields[i].enterprise_id == enterprise_id) {
            return nf_decode_field_by_index(slot, rec, rec_len, i, out_offset, out_len);
        }
    }
    return NF_ERR_NOT_FOUND;
}

WASM_EXPORT LONG nf_decode_field_u64(
    DWORD slot,
    const BYTE *rec,
    DWORD rec_len,
    DWORD ie_id,
    DWORD enterprise_id,
    QWORD *out_val
) {
    DWORD off = 0u;
    DWORD flen = 0u;
    LONG rc;
    if (out_val == NULL) {
        return NF_ERR_INVALID;
    }
    rc = nf_decode_field_by_ie(slot, rec, rec_len, ie_id, enterprise_id, &off, &flen);
    if (rc < 0) {
        return rc;
    }
    if (flen == 0u || flen > 8u) {
        return NF_ERR_BAD_LENGTH;
    }
    *out_val = nf_rd_uint_be(rec + off, flen);
    return NF_OK;
}

/* ---- NetFlow v5 parser and encoder ---- */

WASM_EXPORT DWORD nf_v5_sampling_mode(DWORD sampling_field) {
    return (sampling_field >> 14) & 0x3u;
}

WASM_EXPORT DWORD nf_v5_sampling_value(DWORD sampling_field) {
    return sampling_field & 0x3FFFu;
}

WASM_EXPORT WORD nf_v5_pack_sampling(DWORD mode, DWORD interval) {
    return (WORD)(((mode & 0x3u) << 14) | (interval & 0x3FFFu));
}

WASM_EXPORT LONG nf_v5_parse_header(const BYTE *buf, DWORD len, NF_V5_HEADER *out) {
    WORD version;
    WORD count;
    if (buf == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (len < NF_V5_HEADER_LEN) {
        return NF_ERR_TRUNCATED;
    }
    version = nf_rd16_be(buf + 0u);
    if (version != NF_VERSION_5) {
        return NF_ERR_BAD_VERSION;
    }
    count = nf_rd16_be(buf + 2u);
    if (count == 0u || count > NF_V5_MAX_RECORDS) {
        return NF_ERR_BAD_COUNT;
    }
    out->version = version;
    out->count = count;
    out->sys_uptime = nf_rd32_be(buf + 4u);
    out->unix_secs = nf_rd32_be(buf + 8u);
    out->unix_nsecs = nf_rd32_be(buf + 12u);
    out->flow_sequence = nf_rd32_be(buf + 16u);
    out->engine_type = buf[20u];
    out->engine_id = buf[21u];
    out->sampling_interval = nf_rd16_be(buf + 22u);
    return NF_OK;
}

WASM_EXPORT LONG nf_v5_validate_packet(const BYTE *buf, DWORD len) {
    NF_V5_HEADER hdr;
    DWORD expected;
    LONG rc = nf_v5_parse_header(buf, len, &hdr);
    if (rc < 0) {
        return rc;
    }
    expected = NF_V5_HEADER_LEN + (DWORD)hdr.count * NF_V5_RECORD_LEN;
    if (len < expected) {
        return NF_ERR_TRUNCATED;
    }
    return (LONG)hdr.count;
}

WASM_EXPORT LONG nf_v5_parse_record(const BYTE *buf, DWORD len, DWORD index, NF_V5_RECORD *out) {
    DWORD off;
    const BYTE *p;
    if (buf == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (index >= NF_V5_MAX_RECORDS) {
        return NF_ERR_BAD_COUNT;
    }
    off = NF_V5_HEADER_LEN + index * NF_V5_RECORD_LEN;
    if (off + NF_V5_RECORD_LEN > len) {
        return NF_ERR_TRUNCATED;
    }
    p = buf + off;
    out->srcaddr = nf_rd32_be(p + 0u);
    out->dstaddr = nf_rd32_be(p + 4u);
    out->nexthop = nf_rd32_be(p + 8u);
    out->input = nf_rd16_be(p + 12u);
    out->output = nf_rd16_be(p + 14u);
    out->packets = nf_rd32_be(p + 16u);
    out->octets = nf_rd32_be(p + 20u);
    out->first = nf_rd32_be(p + 24u);
    out->last = nf_rd32_be(p + 28u);
    out->srcport = nf_rd16_be(p + 32u);
    out->dstport = nf_rd16_be(p + 34u);
    out->pad1 = p[36u];
    out->tcp_flags = p[37u];
    out->proto = p[38u];
    out->tos = p[39u];
    out->src_as = nf_rd16_be(p + 40u);
    out->dst_as = nf_rd16_be(p + 42u);
    out->src_mask = p[44u];
    out->dst_mask = p[45u];
    out->pad2 = nf_rd16_be(p + 46u);
    return NF_OK;
}

WASM_EXPORT LONG nf_v5_encode_header(const NF_V5_HEADER *hdr, BYTE *out, DWORD out_cap) {
    if (hdr == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (out_cap < NF_V5_HEADER_LEN) {
        return NF_ERR_BUFFER_SMALL;
    }
    if (hdr->count > NF_V5_MAX_RECORDS) {
        return NF_ERR_BAD_COUNT;
    }
    nf_wr16_be(out + 0u, NF_VERSION_5);
    nf_wr16_be(out + 2u, hdr->count);
    nf_wr32_be(out + 4u, hdr->sys_uptime);
    nf_wr32_be(out + 8u, hdr->unix_secs);
    nf_wr32_be(out + 12u, hdr->unix_nsecs);
    nf_wr32_be(out + 16u, hdr->flow_sequence);
    out[20u] = hdr->engine_type;
    out[21u] = hdr->engine_id;
    nf_wr16_be(out + 22u, hdr->sampling_interval);
    return (LONG)NF_V5_HEADER_LEN;
}

WASM_EXPORT LONG nf_v5_encode_record(const NF_V5_RECORD *rec, BYTE *out, DWORD out_cap) {
    if (rec == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (out_cap < NF_V5_RECORD_LEN) {
        return NF_ERR_BUFFER_SMALL;
    }
    nf_wr32_be(out + 0u, rec->srcaddr);
    nf_wr32_be(out + 4u, rec->dstaddr);
    nf_wr32_be(out + 8u, rec->nexthop);
    nf_wr16_be(out + 12u, rec->input);
    nf_wr16_be(out + 14u, rec->output);
    nf_wr32_be(out + 16u, rec->packets);
    nf_wr32_be(out + 20u, rec->octets);
    nf_wr32_be(out + 24u, rec->first);
    nf_wr32_be(out + 28u, rec->last);
    nf_wr16_be(out + 32u, rec->srcport);
    nf_wr16_be(out + 34u, rec->dstport);
    out[36u] = 0u;
    out[37u] = rec->tcp_flags;
    out[38u] = rec->proto;
    out[39u] = rec->tos;
    nf_wr16_be(out + 40u, rec->src_as);
    nf_wr16_be(out + 42u, rec->dst_as);
    out[44u] = rec->src_mask;
    out[45u] = rec->dst_mask;
    nf_wr16_be(out + 46u, 0u);
    return (LONG)NF_V5_RECORD_LEN;
}

/* Convenience NetFlow v5 packet builder writing into g_nf_build_buf */

WASM_EXPORT LONG nf_v5_build_start(
    DWORD sys_uptime,
    DWORD unix_secs,
    DWORD unix_nsecs,
    DWORD flow_sequence,
    DWORD engine_type,
    DWORD engine_id,
    DWORD sampling_interval
) {
    g_nf_v5_builder.off = NF_V5_HEADER_LEN;
    g_nf_v5_builder.count = 0u;
    g_nf_v5_builder.sys_uptime = sys_uptime;
    g_nf_v5_builder.unix_secs = unix_secs;
    g_nf_v5_builder.unix_nsecs = unix_nsecs;
    g_nf_v5_builder.flow_sequence = flow_sequence;
    g_nf_v5_builder.engine_type = (BYTE)(engine_type & 0xFFu);
    g_nf_v5_builder.engine_id = (BYTE)(engine_id & 0xFFu);
    g_nf_v5_builder.sampling_interval = (WORD)(sampling_interval & 0xFFFFu);
    g_nf_v5_builder.active = 1u;
    return NF_OK;
}

WASM_EXPORT LONG nf_v5_build_add_record(const NF_V5_RECORD *rec) {
    LONG rc;
    if (g_nf_v5_builder.active == 0u || rec == NULL) {
        return NF_ERR_INVALID;
    }
    if (g_nf_v5_builder.count >= NF_V5_MAX_RECORDS) {
        return NF_ERR_BAD_COUNT;
    }
    if (g_nf_v5_builder.off + NF_V5_RECORD_LEN > NF_BUILD_BUF_SIZE) {
        return NF_ERR_BUFFER_SMALL;
    }
    rc = nf_v5_encode_record(
        rec,
        g_nf_build_buf + g_nf_v5_builder.off,
        NF_BUILD_BUF_SIZE - g_nf_v5_builder.off
    );
    if (rc < 0) {
        return rc;
    }
    g_nf_v5_builder.off += (DWORD)rc;
    g_nf_v5_builder.count++;
    return (LONG)g_nf_v5_builder.count;
}

WASM_EXPORT LONG nf_v5_build_finish(void) {
    NF_V5_HEADER hdr;
    LONG rc;
    if (g_nf_v5_builder.active == 0u) {
        return NF_ERR_INVALID;
    }
    if (g_nf_v5_builder.count == 0u) {
        return NF_ERR_BAD_COUNT;
    }
    hdr.version = NF_VERSION_5;
    hdr.count = (WORD)g_nf_v5_builder.count;
    hdr.sys_uptime = g_nf_v5_builder.sys_uptime;
    hdr.unix_secs = g_nf_v5_builder.unix_secs;
    hdr.unix_nsecs = g_nf_v5_builder.unix_nsecs;
    hdr.flow_sequence = g_nf_v5_builder.flow_sequence;
    hdr.engine_type = g_nf_v5_builder.engine_type;
    hdr.engine_id = g_nf_v5_builder.engine_id;
    hdr.sampling_interval = g_nf_v5_builder.sampling_interval;
    rc = nf_v5_encode_header(&hdr, g_nf_build_buf, NF_BUILD_BUF_SIZE);
    if (rc < 0) {
        return rc;
    }
    g_nf_v5_builder.active = 0u;
    return (LONG)g_nf_v5_builder.off;
}

/* ---- NetFlow v9 parser, FlowSet walker, and encoder (RFC 3954) ---- */

WASM_EXPORT LONG nf_v9_parse_header(const BYTE *buf, DWORD len, NF_V9_HEADER *out) {
    WORD version;
    if (buf == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (len < NF_V9_HEADER_LEN) {
        return NF_ERR_TRUNCATED;
    }
    version = nf_rd16_be(buf + 0u);
    if (version != NF_VERSION_9) {
        return NF_ERR_BAD_VERSION;
    }
    out->version = version;
    out->count = nf_rd16_be(buf + 2u);
    out->sys_uptime = nf_rd32_be(buf + 4u);
    out->unix_secs = nf_rd32_be(buf + 8u);
    out->sequence_number = nf_rd32_be(buf + 12u);
    out->source_id = nf_rd32_be(buf + 16u);
    return NF_OK;
}

WASM_EXPORT LONG nf_v9_encode_header(const NF_V9_HEADER *hdr, BYTE *out, DWORD out_cap) {
    if (hdr == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (out_cap < NF_V9_HEADER_LEN) {
        return NF_ERR_BUFFER_SMALL;
    }
    nf_wr16_be(out + 0u, NF_VERSION_9);
    nf_wr16_be(out + 2u, hdr->count);
    nf_wr32_be(out + 4u, hdr->sys_uptime);
    nf_wr32_be(out + 8u, hdr->unix_secs);
    nf_wr32_be(out + 12u, hdr->sequence_number);
    nf_wr32_be(out + 16u, hdr->source_id);
    return (LONG)NF_V9_HEADER_LEN;
}

WASM_EXPORT LONG nf_v9_next_flowset(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *cursor,
    NF_SET_INFO *out
) {
    DWORD off;
    WORD fsid;
    WORD fslen;
    if (pkt == NULL || cursor == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    off = *cursor;
    if (off == pkt_len) {
        return NF_DONE;
    }
    if (off > pkt_len || off + NF_V9_FLOWSET_HDR_LEN > pkt_len) {
        return NF_ERR_TRUNCATED;
    }
    fsid = nf_rd16_be(pkt + off);
    fslen = nf_rd16_be(pkt + off + 2u);
    if (fslen < NF_V9_FLOWSET_HDR_LEN) {
        return NF_ERR_BAD_LENGTH;
    }
    if (off + (DWORD)fslen > pkt_len) {
        return NF_ERR_TRUNCATED;
    }
    out->id = fsid;
    out->length = fslen;
    out->data_offset = off + NF_V9_FLOWSET_HDR_LEN;
    out->data_len = (DWORD)fslen - NF_V9_FLOWSET_HDR_LEN;
    *cursor = off + (DWORD)fslen;
    return NF_MORE;
}

INTERNAL LONG nf_v9_ingest_template_flowset(DWORD source_id, const BYTE *data, DWORD len) {
    static NF_TEMPLATE_FIELD tmp_fields[NF_MAX_TEMPLATE_FIELDS];
    DWORD pos = 0u;
    DWORD parsed = 0u;
    while (pos + 4u <= len) {
        WORD tid = nf_rd16_be(data + pos);
        WORD fcount = nf_rd16_be(data + pos + 2u);
        DWORD i;
        BYTE was_update = 0u;
        LONG slot;
        pos += 4u;
        if (tid < 256u) {
            return NF_ERR_BAD_TEMPLATE_ID;
        }
        if (fcount == 0u || fcount > NF_MAX_TEMPLATE_FIELDS) {
            return NF_ERR_BAD_FIELD_COUNT;
        }
        if (pos + (DWORD)fcount * 4u > len) {
            return NF_ERR_TRUNCATED;
        }
        for (i = 0u; i < (DWORD)fcount; i++) {
            tmp_fields[i].ie_id = nf_rd16_be(data + pos);
            tmp_fields[i].length = nf_rd16_be(data + pos + 2u);
            tmp_fields[i].enterprise_id = 0u;
            tmp_fields[i].offset = 0u;
            tmp_fields[i].is_enterprise = 0u;
            tmp_fields[i].is_scope = 0u;
            pos += 4u;
        }
        was_update = (nf_cache_find_slot(NF_VERSION_9, source_id, tid) >= 0) ? 1u : 0u;
        slot = nf_cache_put_template(NF_VERSION_9, source_id, tid, 0u, 0u, tmp_fields, fcount);
        if (slot < 0) {
            return slot;
        }
        if (was_update != 0u) {
            g_nf_last_stats.templates_updated++;
        } else {
            g_nf_last_stats.templates_added++;
        }
        parsed++;
    }
    if (len > pos) {
        g_nf_last_stats.padding_bytes += (len - pos);
    }
    return (LONG)parsed;
}

INTERNAL LONG nf_v9_ingest_options_flowset(DWORD source_id, const BYTE *data, DWORD len) {
    static NF_TEMPLATE_FIELD tmp_fields[NF_MAX_TEMPLATE_FIELDS];
    DWORD pos = 0u;
    DWORD parsed = 0u;
    while (pos + 6u <= len) {
        WORD tid = nf_rd16_be(data + pos);
        WORD scope_len = nf_rd16_be(data + pos + 2u);
        WORD opt_len = nf_rd16_be(data + pos + 4u);
        DWORD scope_cnt;
        DWORD opt_cnt;
        DWORD total_cnt;
        DWORD i;
        BYTE was_update;
        LONG slot;
        pos += 6u;
        if (tid < 256u) {
            return NF_ERR_BAD_TEMPLATE_ID;
        }
        if ((scope_len % 4u) != 0u || (opt_len % 4u) != 0u) {
            return NF_ERR_BAD_LENGTH;
        }
        scope_cnt = (DWORD)scope_len / 4u;
        opt_cnt = (DWORD)opt_len / 4u;
        total_cnt = scope_cnt + opt_cnt;
        if (total_cnt == 0u || total_cnt > NF_MAX_TEMPLATE_FIELDS) {
            return NF_ERR_BAD_FIELD_COUNT;
        }
        if (pos + (DWORD)scope_len + (DWORD)opt_len > len) {
            return NF_ERR_TRUNCATED;
        }
        for (i = 0u; i < total_cnt; i++) {
            tmp_fields[i].ie_id = nf_rd16_be(data + pos);
            tmp_fields[i].length = nf_rd16_be(data + pos + 2u);
            tmp_fields[i].enterprise_id = 0u;
            tmp_fields[i].offset = 0u;
            tmp_fields[i].is_enterprise = 0u;
            tmp_fields[i].is_scope = (i < scope_cnt) ? 1u : 0u;
            pos += 4u;
        }
        was_update = (nf_cache_find_slot(NF_VERSION_9, source_id, tid) >= 0) ? 1u : 0u;
        slot = nf_cache_put_template(NF_VERSION_9, source_id, tid, 1u, scope_cnt, tmp_fields, total_cnt);
        if (slot < 0) {
            return slot;
        }
        if (was_update != 0u) {
            g_nf_last_stats.templates_updated++;
        } else {
            g_nf_last_stats.templates_added++;
        }
        g_nf_last_stats.options_templates++;
        parsed++;
    }
    if (len > pos) {
        g_nf_last_stats.padding_bytes += (len - pos);
    }
    return (LONG)parsed;
}

WASM_EXPORT LONG nf_v9_ingest_packet(const BYTE *pkt, DWORD pkt_len) {
    NF_V9_HEADER hdr;
    NF_SET_INFO fs;
    DWORD cursor = NF_V9_HEADER_LEN;
    LONG rc;

    nf_zero(&g_nf_last_stats, (DWORD)sizeof(g_nf_last_stats));
    rc = nf_v9_parse_header(pkt, pkt_len, &hdr);
    if (rc < 0) {
        return rc;
    }
    while ((rc = nf_v9_next_flowset(pkt, pkt_len, &cursor, &fs)) == NF_MORE) {
        const BYTE *fdata = pkt + fs.data_offset;
        if (fs.id == NF_V9_FS_TEMPLATE) {
            rc = nf_v9_ingest_template_flowset(hdr.source_id, fdata, fs.data_len);
            if (rc < 0) {
                return rc;
            }
        } else if (fs.id == NF_V9_FS_OPTIONS_TMPL) {
            rc = nf_v9_ingest_options_flowset(hdr.source_id, fdata, fs.data_len);
            if (rc < 0) {
                return rc;
            }
        } else if (fs.id >= NF_V9_FS_DATA_MIN) {
            LONG slot = nf_cache_find_slot(NF_VERSION_9, hdr.source_id, fs.id);
            g_nf_last_stats.data_sets++;
            if (slot < 0) {
                g_nf_last_stats.unknown_templates++;
            } else {
                NF_TEMPLATE_ENTRY *t = &g_nf_cache[slot];
                t->last_seen = nf_cache_next_tick();
                t->hit_count++;
                if (t->total_len > 0u) {
                    DWORD nrec = fs.data_len / t->total_len;
                    DWORD pad = fs.data_len % t->total_len;
                    g_nf_last_stats.data_records += nrec;
                    g_nf_last_stats.padding_bytes += pad;
                }
            }
        } else {
            return NF_ERR_BAD_FLOWSET_ID;
        }
    }
    if (rc < 0) {
        return rc;
    }
    return (LONG)g_nf_last_stats.data_records;
}

WASM_EXPORT LONG nf_v9_encode_template_flowset(
    DWORD template_id,
    const NF_TEMPLATE_FIELD *fields,
    DWORD field_count,
    BYTE *out,
    DWORD out_cap
) {
    DWORD raw_len;
    DWORD padded_len;
    DWORD pos = 0u;
    DWORD i;
    if (out == NULL || fields == NULL) {
        return NF_ERR_INVALID;
    }
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    if (field_count == 0u || field_count > NF_MAX_TEMPLATE_FIELDS) {
        return NF_ERR_BAD_FIELD_COUNT;
    }
    raw_len = 4u + 4u + field_count * 4u;
    padded_len = (raw_len + 3u) & ~3u;
    if (padded_len > out_cap) {
        return NF_ERR_BUFFER_SMALL;
    }
    nf_wr16_be(out + 0u, NF_V9_FS_TEMPLATE);
    nf_wr16_be(out + 2u, (WORD)padded_len);
    nf_wr16_be(out + 4u, (WORD)template_id);
    nf_wr16_be(out + 6u, (WORD)field_count);
    pos = 8u;
    for (i = 0u; i < field_count; i++) {
        nf_wr16_be(out + pos, fields[i].ie_id);
        nf_wr16_be(out + pos + 2u, fields[i].length);
        pos += 4u;
    }
    while (pos < padded_len) {
        out[pos++] = 0u;
    }
    return (LONG)padded_len;
}

WASM_EXPORT LONG nf_v9_encode_options_flowset(
    DWORD template_id,
    const NF_TEMPLATE_FIELD *fields,
    DWORD scope_count,
    DWORD field_count,
    BYTE *out,
    DWORD out_cap
) {
    DWORD raw_len;
    DWORD padded_len;
    DWORD pos = 0u;
    DWORD i;
    DWORD opt_count;
    if (out == NULL || fields == NULL) {
        return NF_ERR_INVALID;
    }
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    if (field_count == 0u || field_count > NF_MAX_TEMPLATE_FIELDS) {
        return NF_ERR_BAD_FIELD_COUNT;
    }
    if (scope_count > field_count) {
        return NF_ERR_BAD_SCOPE;
    }
    opt_count = field_count - scope_count;
    raw_len = 4u + 6u + field_count * 4u;
    padded_len = (raw_len + 3u) & ~3u;
    if (padded_len > out_cap) {
        return NF_ERR_BUFFER_SMALL;
    }
    nf_wr16_be(out + 0u, NF_V9_FS_OPTIONS_TMPL);
    nf_wr16_be(out + 2u, (WORD)padded_len);
    nf_wr16_be(out + 4u, (WORD)template_id);
    nf_wr16_be(out + 6u, (WORD)(scope_count * 4u));
    nf_wr16_be(out + 8u, (WORD)(opt_count * 4u));
    pos = 10u;
    for (i = 0u; i < field_count; i++) {
        nf_wr16_be(out + pos, fields[i].ie_id);
        nf_wr16_be(out + pos + 2u, fields[i].length);
        pos += 4u;
    }
    while (pos < padded_len) {
        out[pos++] = 0u;
    }
    return (LONG)padded_len;
}

WASM_EXPORT LONG nf_v9_encode_data_flowset(
    DWORD template_id,
    const BYTE *payload,
    DWORD payload_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD raw_len;
    DWORD padded_len;
    DWORD pos;
    if (out == NULL || (payload == NULL && payload_len > 0u)) {
        return NF_ERR_INVALID;
    }
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    raw_len = 4u + payload_len;
    padded_len = (raw_len + 3u) & ~3u;
    if (padded_len > 0xFFFFu) {
        return NF_ERR_OVERFLOW;
    }
    if (padded_len > out_cap) {
        return NF_ERR_BUFFER_SMALL;
    }
    nf_wr16_be(out + 0u, (WORD)template_id);
    nf_wr16_be(out + 2u, (WORD)padded_len);
    if (payload_len > 0u) {
        nf_copy(out + 4u, payload, payload_len);
    }
    pos = raw_len;
    while (pos < padded_len) {
        out[pos++] = 0u;
    }
    return (LONG)padded_len;
}

/* ---- IPFIX v10 parser, Set walker, and encoder (RFC 7011) ---- */

WASM_EXPORT LONG ipfix_parse_header(const BYTE *buf, DWORD len, IPFIX_HEADER *out) {
    WORD version;
    WORD msg_len;
    if (buf == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (len < IPFIX_HEADER_LEN) {
        return NF_ERR_TRUNCATED;
    }
    version = nf_rd16_be(buf + 0u);
    if (version != NF_VERSION_IPFIX) {
        return NF_ERR_BAD_VERSION;
    }
    msg_len = nf_rd16_be(buf + 2u);
    if (msg_len < IPFIX_HEADER_LEN || (DWORD)msg_len > len) {
        return NF_ERR_BAD_LENGTH;
    }
    out->version = version;
    out->length = msg_len;
    out->export_time = nf_rd32_be(buf + 4u);
    out->sequence_number = nf_rd32_be(buf + 8u);
    out->observation_domain_id = nf_rd32_be(buf + 12u);
    return NF_OK;
}

WASM_EXPORT LONG ipfix_encode_header(const IPFIX_HEADER *hdr, BYTE *out, DWORD out_cap) {
    if (hdr == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    if (out_cap < IPFIX_HEADER_LEN) {
        return NF_ERR_BUFFER_SMALL;
    }
    if (hdr->length < IPFIX_HEADER_LEN) {
        return NF_ERR_BAD_LENGTH;
    }
    nf_wr16_be(out + 0u, NF_VERSION_IPFIX);
    nf_wr16_be(out + 2u, hdr->length);
    nf_wr32_be(out + 4u, hdr->export_time);
    nf_wr32_be(out + 8u, hdr->sequence_number);
    nf_wr32_be(out + 12u, hdr->observation_domain_id);
    return (LONG)IPFIX_HEADER_LEN;
}

WASM_EXPORT LONG ipfix_next_set(
    const BYTE *msg,
    DWORD msg_len,
    DWORD *cursor,
    NF_SET_INFO *out
) {
    DWORD off;
    WORD sid;
    WORD slen;
    if (msg == NULL || cursor == NULL || out == NULL) {
        return NF_ERR_INVALID;
    }
    off = *cursor;
    if (off == msg_len) {
        return NF_DONE;
    }
    if (off > msg_len || off + IPFIX_SET_HDR_LEN > msg_len) {
        return NF_ERR_TRUNCATED;
    }
    sid = nf_rd16_be(msg + off);
    slen = nf_rd16_be(msg + off + 2u);
    if (slen < IPFIX_SET_HDR_LEN) {
        return NF_ERR_BAD_LENGTH;
    }
    if (off + (DWORD)slen > msg_len) {
        return NF_ERR_TRUNCATED;
    }
    out->id = sid;
    out->length = slen;
    out->data_offset = off + IPFIX_SET_HDR_LEN;
    out->data_len = (DWORD)slen - IPFIX_SET_HDR_LEN;
    *cursor = off + (DWORD)slen;
    return NF_MORE;
}

INTERNAL LONG ipfix_parse_field_specs(
    const BYTE *data,
    DWORD len,
    DWORD *pos,
    NF_TEMPLATE_FIELD *fields,
    DWORD field_count,
    DWORD scope_count
) {
    DWORD i;
    DWORD p = *pos;
    for (i = 0u; i < field_count; i++) {
        WORD raw_ie;
        WORD flen;
        BYTE is_ent;
        DWORD pen = 0u;
        if (p + 4u > len) {
            return NF_ERR_TRUNCATED;
        }
        raw_ie = nf_rd16_be(data + p);
        flen = nf_rd16_be(data + p + 2u);
        p += 4u;
        is_ent = ((raw_ie & IPFIX_ENTERPRISE_BIT) != 0u) ? 1u : 0u;
        if (is_ent != 0u) {
            if (p + 4u > len) {
                return NF_ERR_TRUNCATED;
            }
            pen = nf_rd32_be(data + p);
            p += 4u;
        }
        fields[i].ie_id = (WORD)(raw_ie & IPFIX_IE_ID_MASK);
        fields[i].length = flen;
        fields[i].enterprise_id = pen;
        fields[i].offset = 0u;
        fields[i].is_enterprise = is_ent;
        fields[i].is_scope = (i < scope_count) ? 1u : 0u;
    }
    *pos = p;
    return NF_OK;
}

INTERNAL LONG ipfix_ingest_template_set(DWORD domain_id, const BYTE *data, DWORD len) {
    static NF_TEMPLATE_FIELD tmp_fields[NF_MAX_TEMPLATE_FIELDS];
    DWORD pos = 0u;
    DWORD parsed = 0u;
    while (pos + 4u <= len) {
        WORD tid = nf_rd16_be(data + pos);
        WORD fcount = nf_rd16_be(data + pos + 2u);
        BYTE was_update;
        LONG rc;
        pos += 4u;
        if (fcount == 0u) {
            /* RFC 7011 Section 8.1: template withdrawal. */
            if (tid >= 256u) {
                if (nf_cache_remove(NF_VERSION_IPFIX, domain_id, tid) == NF_OK) {
                    g_nf_last_stats.templates_withdrawn++;
                }
            } else {
                /* Withdraw all IPFIX templates for this domain_id. */
                DWORD i;
                for (i = 0u; i < NF_MAX_TEMPLATES; i++) {
                    if (g_nf_cache[i].in_use != 0u &&
                        g_nf_cache[i].version == NF_VERSION_IPFIX &&
                        g_nf_cache[i].domain_id == domain_id) {
                        nf_zero(&g_nf_cache[i], (DWORD)sizeof(NF_TEMPLATE_ENTRY));
                        g_nf_last_stats.templates_withdrawn++;
                    }
                }
            }
            parsed++;
            continue;
        }
        if (tid < 256u) {
            return NF_ERR_BAD_TEMPLATE_ID;
        }
        if (fcount > NF_MAX_TEMPLATE_FIELDS) {
            return NF_ERR_BAD_FIELD_COUNT;
        }
        rc = ipfix_parse_field_specs(data, len, &pos, tmp_fields, fcount, 0u);
        if (rc < 0) {
            return rc;
        }
        was_update = (nf_cache_find_slot(NF_VERSION_IPFIX, domain_id, tid) >= 0) ? 1u : 0u;
        rc = nf_cache_put_template(NF_VERSION_IPFIX, domain_id, tid, 0u, 0u, tmp_fields, fcount);
        if (rc < 0) {
            return rc;
        }
        if (was_update != 0u) {
            g_nf_last_stats.templates_updated++;
        } else {
            g_nf_last_stats.templates_added++;
        }
        parsed++;
    }
    if (len > pos) {
        g_nf_last_stats.padding_bytes += (len - pos);
    }
    return (LONG)parsed;
}

INTERNAL LONG ipfix_ingest_options_set(DWORD domain_id, const BYTE *data, DWORD len) {
    static NF_TEMPLATE_FIELD tmp_fields[NF_MAX_TEMPLATE_FIELDS];
    DWORD pos = 0u;
    DWORD parsed = 0u;
    while (pos + 4u <= len) {
        WORD tid = nf_rd16_be(data + pos);
        WORD fcount = nf_rd16_be(data + pos + 2u);
        WORD scount;
        BYTE was_update;
        LONG rc;
        pos += 4u;
        if (fcount == 0u) {
            if (tid >= 256u) {
                if (nf_cache_remove(NF_VERSION_IPFIX, domain_id, tid) == NF_OK) {
                    g_nf_last_stats.templates_withdrawn++;
                }
            }
            parsed++;
            continue;
        }
        if (pos + 2u > len) {
            return NF_ERR_TRUNCATED;
        }
        scount = nf_rd16_be(data + pos);
        pos += 2u;
        if (tid < 256u) {
            return NF_ERR_BAD_TEMPLATE_ID;
        }
        if (scount == 0u || scount > fcount) {
            return NF_ERR_BAD_SCOPE;
        }
        if (fcount > NF_MAX_TEMPLATE_FIELDS) {
            return NF_ERR_BAD_FIELD_COUNT;
        }
        rc = ipfix_parse_field_specs(data, len, &pos, tmp_fields, fcount, scount);
        if (rc < 0) {
            return rc;
        }
        was_update = (nf_cache_find_slot(NF_VERSION_IPFIX, domain_id, tid) >= 0) ? 1u : 0u;
        rc = nf_cache_put_template(NF_VERSION_IPFIX, domain_id, tid, 1u, scount, tmp_fields, fcount);
        if (rc < 0) {
            return rc;
        }
        if (was_update != 0u) {
            g_nf_last_stats.templates_updated++;
        } else {
            g_nf_last_stats.templates_added++;
        }
        g_nf_last_stats.options_templates++;
        parsed++;
    }
    if (len > pos) {
        g_nf_last_stats.padding_bytes += (len - pos);
    }
    return (LONG)parsed;
}

WASM_EXPORT LONG ipfix_ingest_packet(const BYTE *msg, DWORD msg_len) {
    IPFIX_HEADER hdr;
    NF_SET_INFO s;
    DWORD cursor = IPFIX_HEADER_LEN;
    DWORD effective_len;
    LONG rc;

    nf_zero(&g_nf_last_stats, (DWORD)sizeof(g_nf_last_stats));
    rc = ipfix_parse_header(msg, msg_len, &hdr);
    if (rc < 0) {
        return rc;
    }
    effective_len = (DWORD)hdr.length;
    while ((rc = ipfix_next_set(msg, effective_len, &cursor, &s)) == NF_MORE) {
        const BYTE *sdata = msg + s.data_offset;
        if (s.id == IPFIX_SET_TEMPLATE) {
            rc = ipfix_ingest_template_set(hdr.observation_domain_id, sdata, s.data_len);
            if (rc < 0) {
                return rc;
            }
        } else if (s.id == IPFIX_SET_OPTIONS_TMPL) {
            rc = ipfix_ingest_options_set(hdr.observation_domain_id, sdata, s.data_len);
            if (rc < 0) {
                return rc;
            }
        } else if (s.id >= IPFIX_SET_DATA_MIN) {
            LONG slot = nf_cache_find_slot(NF_VERSION_IPFIX, hdr.observation_domain_id, s.id);
            g_nf_last_stats.data_sets++;
            if (slot < 0) {
                g_nf_last_stats.unknown_templates++;
            } else {
                NF_TEMPLATE_ENTRY *t = &g_nf_cache[slot];
                t->last_seen = nf_cache_next_tick();
                t->hit_count++;
                if (t->has_varlen == 0u && t->total_len > 0u) {
                    DWORD nrec = s.data_len / t->total_len;
                    DWORD pad = s.data_len % t->total_len;
                    g_nf_last_stats.data_records += nrec;
                    g_nf_last_stats.padding_bytes += pad;
                } else if (t->has_varlen != 0u) {
                    DWORD pos = 0u;
                    while (pos < s.data_len) {
                        LONG rlen = nf_record_measure((DWORD)slot, sdata + pos, s.data_len - pos);
                        if (rlen <= 0) {
                            /* Trailing zero padding at end of Set. */
                            g_nf_last_stats.padding_bytes += (s.data_len - pos);
                            break;
                        }
                        g_nf_last_stats.data_records++;
                        pos += (DWORD)rlen;
                    }
                }
            }
        } else {
            return NF_ERR_BAD_FLOWSET_ID;
        }
    }
    if (rc < 0) {
        return rc;
    }
    return (LONG)g_nf_last_stats.data_records;
}

WASM_EXPORT LONG ipfix_encode_template_set(
    DWORD template_id,
    const NF_TEMPLATE_FIELD *fields,
    DWORD field_count,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 8u;
    DWORD i;
    if (out == NULL || (fields == NULL && field_count > 0u)) {
        return NF_ERR_INVALID;
    }
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    if (field_count > NF_MAX_TEMPLATE_FIELDS) {
        return NF_ERR_BAD_FIELD_COUNT;
    }
    if (out_cap < 8u) {
        return NF_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < field_count; i++) {
        DWORD need = (fields[i].is_enterprise != 0u) ? 8u : 4u;
        WORD ie_wire = (WORD)(fields[i].ie_id & IPFIX_IE_ID_MASK);
        if (pos + need > out_cap) {
            return NF_ERR_BUFFER_SMALL;
        }
        if (fields[i].is_enterprise != 0u) {
            ie_wire |= IPFIX_ENTERPRISE_BIT;
        }
        nf_wr16_be(out + pos, ie_wire);
        nf_wr16_be(out + pos + 2u, fields[i].length);
        pos += 4u;
        if (fields[i].is_enterprise != 0u) {
            nf_wr32_be(out + pos, fields[i].enterprise_id);
            pos += 4u;
        }
    }
    if (pos > 0xFFFFu) {
        return NF_ERR_OVERFLOW;
    }
    nf_wr16_be(out + 0u, IPFIX_SET_TEMPLATE);
    nf_wr16_be(out + 2u, (WORD)pos);
    nf_wr16_be(out + 4u, (WORD)template_id);
    nf_wr16_be(out + 6u, (WORD)field_count);
    return (LONG)pos;
}

WASM_EXPORT LONG ipfix_encode_options_set(
    DWORD template_id,
    const NF_TEMPLATE_FIELD *fields,
    DWORD scope_count,
    DWORD field_count,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 10u;
    DWORD i;
    if (out == NULL || fields == NULL) {
        return NF_ERR_INVALID;
    }
    if (template_id < 256u || template_id > 0xFFFFu) {
        return NF_ERR_BAD_TEMPLATE_ID;
    }
    if (field_count == 0u || field_count > NF_MAX_TEMPLATE_FIELDS) {
        return NF_ERR_BAD_FIELD_COUNT;
    }
    if (scope_count == 0u || scope_count > field_count) {
        return NF_ERR_BAD_SCOPE;
    }
    if (out_cap < 10u) {
        return NF_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < field_count; i++) {
        DWORD need = (fields[i].is_enterprise != 0u) ? 8u : 4u;
        WORD ie_wire = (WORD)(fields[i].ie_id & IPFIX_IE_ID_MASK);
        if (pos + need > out_cap) {
            return NF_ERR_BUFFER_SMALL;
        }
        if (fields[i].is_enterprise != 0u) {
            ie_wire |= IPFIX_ENTERPRISE_BIT;
        }
        nf_wr16_be(out + pos, ie_wire);
        nf_wr16_be(out + pos + 2u, fields[i].length);
        pos += 4u;
        if (fields[i].is_enterprise != 0u) {
            nf_wr32_be(out + pos, fields[i].enterprise_id);
            pos += 4u;
        }
    }
    if (pos > 0xFFFFu) {
        return NF_ERR_OVERFLOW;
    }
    nf_wr16_be(out + 0u, IPFIX_SET_OPTIONS_TMPL);
    nf_wr16_be(out + 2u, (WORD)pos);
    nf_wr16_be(out + 4u, (WORD)template_id);
    nf_wr16_be(out + 6u, (WORD)field_count);
    nf_wr16_be(out + 8u, (WORD)scope_count);
    return (LONG)pos;
}

WASM_EXPORT LONG ipfix_encode_data_set(
    DWORD set_id,
    const BYTE *payload,
    DWORD payload_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD total;
    if (out == NULL || (payload == NULL && payload_len > 0u)) {
        return NF_ERR_INVALID;
    }
    if (set_id < IPFIX_SET_DATA_MIN || set_id > 0xFFFFu) {
        return NF_ERR_BAD_FLOWSET_ID;
    }
    total = IPFIX_SET_HDR_LEN + payload_len;
    if (total > 0xFFFFu) {
        return NF_ERR_OVERFLOW;
    }
    if (total > out_cap) {
        return NF_ERR_BUFFER_SMALL;
    }
    nf_wr16_be(out + 0u, (WORD)set_id);
    nf_wr16_be(out + 2u, (WORD)total);
    if (payload_len > 0u) {
        nf_copy(out + IPFIX_SET_HDR_LEN, payload, payload_len);
    }
    return (LONG)total;
}

/* ---- Unified packet summary helper ---- */

WASM_EXPORT LONG nf_ingest_auto(const BYTE *pkt, DWORD pkt_len) {
    WORD ver;
    if (pkt == NULL || pkt_len < 2u) {
        return NF_ERR_TRUNCATED;
    }
    ver = nf_rd16_be(pkt);
    if (ver == NF_VERSION_5) {
        return nf_v5_validate_packet(pkt, pkt_len);
    }
    if (ver == NF_VERSION_9) {
        return nf_v9_ingest_packet(pkt, pkt_len);
    }
    if (ver == NF_VERSION_IPFIX) {
        return ipfix_ingest_packet(pkt, pkt_len);
    }
    return NF_ERR_BAD_VERSION;
}
