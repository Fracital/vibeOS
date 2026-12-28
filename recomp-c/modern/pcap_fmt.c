/*
 * Standalone freestanding wasm32 libpcap / pcapng packet capture reader,
 * writer, and L2/L3/L4 header decoder.
 *
 * Backing subsystems:
 *   - Network packet capture parsing, generation, and header dissection
 *   - Endian-aware libpcap global header & packet record I/O (us and ns)
 *   - pcapng SHB / IDB / EPB / SPB block walker and writer with 4-byte padding
 *   - L2/L3/L4 dissectors: Ethernet II (802.1Q / 802.1ad VLAN), Linux SLL/SLL2,
 *     BSD loopback, IPv4, IPv6 (with extension header skip), ARP, TCP, UDP,
 *     ICMP, and ICMPv6
 *
 * Specification origins:
 *   - libpcap Savefile Format (magic 0xA1B2C3D4 us, 0xA1B23C4D ns)
 *   - pcapng Capture File Format (IETF draft-tuexen-opsawg-pcapng,
 *     SHB 0x0A0D0D0A, byte-order magic 0x1A2B3C4D, IDB 0x1, SPB 0x3, EPB 0x6)
 *   - IEEE 802.3 Ethernet II, IEEE 802.1Q VLAN, IEEE 802.1ad QinQ
 *   - IETF RFC 791 (IPv4), RFC 8200 (IPv6), RFC 826 (ARP)
 *   - IETF RFC 793 / RFC 9293 (TCP), RFC 768 (UDP)
 *   - IETF RFC 792 (ICMP), RFC 4443 (ICMPv6)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters and buffers use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (unsigned BYTE for 8-bit JS wasm ABI safety) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;
typedef int64_t  INT64;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static buffers ---- */

#define PCAP_MODULE_VERSION         0x00010000u

#define PCAP_IN_BUF_CAP             (1024u * 1024u)
#define PCAP_OUT_BUF_CAP            (1024u * 1024u)
#define PCAP_MAX_VLAN_TAGS          4u
#define PCAP_MAX_IPV6_EXT_HOPS      8u
#define PCAP_MAX_INTERFACES         32u
#define PCAP_MAX_BLOCK_OPTS         64u

/* ---- Status / error codes ---- */

#define PCAP_OK                      0
#define PCAP_EOF                     1
#define PCAP_ERR_INVALID            -1
#define PCAP_ERR_BAD_MAGIC          -2
#define PCAP_ERR_TRUNCATED          -3
#define PCAP_ERR_BUFFER_SMALL       -4
#define PCAP_ERR_BAD_BLOCK_LEN      -5
#define PCAP_ERR_LEN_MISMATCH       -6
#define PCAP_ERR_UNSUPPORTED        -7
#define PCAP_ERR_BAD_HEADER         -8
#define PCAP_ERR_OVERFLOW           -9
#define PCAP_ERR_NOT_FOUND          -10
#define PCAP_ERR_BAD_VERSION        -11

/* ---- libpcap magic numbers & sizes ---- */

#define PCAP_MAGIC_US_LE            0xA1B2C3D4u
#define PCAP_MAGIC_US_BE            0xD4C3B2A1u
#define PCAP_MAGIC_NS_LE            0xA1B23C4Du
#define PCAP_MAGIC_NS_BE            0x4D3CB2A1u

#define PCAP_GLOBAL_HDR_SIZE        24u
#define PCAP_PKT_HDR_SIZE           16u

/* ---- pcapng block types, magic & sizes ---- */

#define PCAPNG_BYTE_ORDER_MAGIC     0x1A2B3C4Du
#define PCAPNG_BYTE_ORDER_SWAPPED   0x4D3C2B1Au

#define PCAPNG_BT_SHB               0x0A0D0D0Au
#define PCAPNG_BT_IDB               0x00000001u
#define PCAPNG_BT_PB                0x00000002u
#define PCAPNG_BT_SPB               0x00000003u
#define PCAPNG_BT_NRB               0x00000004u
#define PCAPNG_BT_ISB               0x00000005u
#define PCAPNG_BT_EPB               0x00000006u

#define PCAPNG_MIN_BLOCK_SIZE       12u
#define PCAPNG_SHB_MIN_SIZE         28u
#define PCAPNG_IDB_MIN_SIZE         20u
#define PCAPNG_SPB_MIN_SIZE         16u
#define PCAPNG_EPB_MIN_SIZE         32u

#define PCAPNG_OPT_ENDOFOPT         0u
#define PCAPNG_OPT_COMMENT          1u
#define PCAPNG_OPT_IF_NAME          2u
#define PCAPNG_OPT_IF_DESCRIPTION   3u
#define PCAPNG_OPT_IF_TSRESOL       9u
#define PCAPNG_OPT_SHB_HARDWARE     2u
#define PCAPNG_OPT_SHB_OS           3u
#define PCAPNG_OPT_SHB_USERAPPL     4u

/* ---- Format detection kinds ---- */

#define PCAP_FMT_UNKNOWN            0u
#define PCAP_FMT_LIBPCAP_US         1u
#define PCAP_FMT_LIBPCAP_NS         2u
#define PCAP_FMT_PCAPNG             3u

/* ---- Common LINKTYPE constants ---- */

#define LINKTYPE_NULL               0u
#define LINKTYPE_ETHERNET           1u
#define LINKTYPE_RAW                101u
#define LINKTYPE_LINUX_SLL          113u
#define LINKTYPE_LINUX_SLL2         276u

/* ---- EtherTypes ---- */

#define ETHERTYPE_IPV4              0x0800u
#define ETHERTYPE_ARP               0x0806u
#define ETHERTYPE_VLAN_8021Q        0x8100u
#define ETHERTYPE_IPV6              0x86DDu
#define ETHERTYPE_VLAN_8021AD       0x88A8u

/* ---- IP protocol numbers ---- */

#define IPPROTO_HOPOPT              0u
#define IPPROTO_ICMP                1u
#define IPPROTO_IGMP                2u
#define IPPROTO_TCP                 6u
#define IPPROTO_UDP                 17u
#define IPPROTO_IPV6                41u
#define IPPROTO_ROUTING             43u
#define IPPROTO_FRAGMENT            44u
#define IPPROTO_ICMPV6              58u
#define IPPROTO_NONE                59u
#define IPPROTO_DSTOPTS             60u

/* ---- TCP flags ---- */

#define TCP_FLAG_FIN                0x01u
#define TCP_FLAG_SYN                0x02u
#define TCP_FLAG_RST                0x04u
#define TCP_FLAG_PSH                0x08u
#define TCP_FLAG_ACK                0x10u
#define TCP_FLAG_URG                0x20u
#define TCP_FLAG_ECE                0x40u
#define TCP_FLAG_CWR                0x80u
#define TCP_FLAG_NS                 0x100u

/* ---- Header lengths ---- */

#define ETH_HDR_SIZE                14u
#define VLAN_TAG_SIZE               4u
#define LINUX_SLL_HDR_SIZE          16u
#define LINUX_SLL2_HDR_SIZE         20u
#define BSD_NULL_HDR_SIZE           4u
#define IPV4_MIN_HDR_SIZE           20u
#define IPV6_HDR_SIZE               40u
#define ARP_MIN_HDR_SIZE            8u
#define ARP_IPV4_ETH_SIZE           28u
#define TCP_MIN_HDR_SIZE            20u
#define UDP_HDR_SIZE                8u
#define ICMP_MIN_HDR_SIZE           8u

/* ---- Dissected structure definitions (plain POD, natural alignment) ---- */

typedef struct {
    DWORD magic;
    WORD  version_major;
    WORD  version_minor;
    INT32 thiszone;
    DWORD sigfigs;
    DWORD snaplen;
    DWORD linktype;
    DWORD is_big_endian;
    DWORD is_nanosec;
} PcapGlobalHdr;

typedef struct {
    DWORD ts_sec;
    DWORD ts_subsec;
    DWORD incl_len;
    DWORD orig_len;
    DWORD data_offset;
    DWORD next_offset;
} PcapPktRec;

typedef struct {
    DWORD block_type;
    DWORD total_len;
    DWORD body_offset;
    DWORD body_len;
    DWORD next_offset;
    /* SHB fields (valid when block_type == PCAPNG_BT_SHB) */
    DWORD byte_order_magic;
    DWORD is_big_endian;
    WORD  major_version;
    WORD  minor_version;
    INT64 section_length;
    /* IDB fields (valid when block_type == PCAPNG_BT_IDB) */
    DWORD linktype;
    DWORD snaplen;
    /* EPB / SPB fields */
    DWORD interface_id;
    DWORD ts_high;
    DWORD ts_low;
    DWORD incl_len;
    DWORD orig_len;
    DWORD pkt_offset;
    /* Option summary */
    DWORD opts_offset;
    DWORD opts_len;
} PcapngBlock;

typedef struct {
    DWORD has_l2;
    DWORD linktype;
    BYTE  dst_mac[6];
    BYTE  src_mac[6];
    WORD  ethertype;
    WORD  vlan_count;
    WORD  vlan_tpid[PCAP_MAX_VLAN_TAGS];
    WORD  vlan_tci[PCAP_MAX_VLAN_TAGS];
    WORD  vlan_id[PCAP_MAX_VLAN_TAGS];
    DWORD l3_offset;
} PcapL2Info;

typedef struct {
    DWORD present;
    DWORD is_ipv6;
    DWORD is_arp;
    BYTE  version;
    BYTE  ihl_bytes;
    BYTE  tos_or_tc;
    BYTE  ttl_or_hop;
    BYTE  protocol;
    BYTE  flags;
    WORD  total_or_payload_len;
    DWORD identification_or_flow;
    WORD  frag_offset;
    WORD  checksum;
    DWORD checksum_valid;
    BYTE  src_ip[16];
    BYTE  dst_ip[16];
    /* ARP fields (valid when is_arp != 0) */
    WORD  arp_htype;
    WORD  arp_ptype;
    BYTE  arp_hlen;
    BYTE  arp_plen;
    WORD  arp_oper;
    BYTE  arp_sha[6];
    BYTE  arp_spa[4];
    BYTE  arp_tha[6];
    BYTE  arp_tpa[4];
    DWORD l4_offset;
    DWORD l4_len;
} PcapL3Info;

typedef struct {
    DWORD present;
    BYTE  protocol;
    BYTE  data_offset;
    WORD  src_port;
    WORD  dst_port;
    DWORD seq;
    DWORD ack;
    WORD  tcp_flags;
    WORD  window;
    WORD  checksum;
    WORD  urgent_ptr;
    WORD  udp_len;
    BYTE  icmp_type;
    BYTE  icmp_code;
    WORD  icmp_pad;
    DWORD icmp_rest;
    WORD  icmp_echo_id;
    WORD  icmp_echo_seq;
    DWORD payload_offset;
    DWORD payload_len;
} PcapL4Info;

typedef struct {
    DWORD linktype;
    DWORD pkt_len;
    DWORD parse_status;
    PcapL2Info l2;
    PcapL3Info l3;
    PcapL4Info l4;
} PcapDissectResult;

/* ---- Static state & buffers (no large stack allocations) ---- */

static BYTE g_in_buf[PCAP_IN_BUF_CAP];
static BYTE g_out_buf[PCAP_OUT_BUF_CAP];
static PcapGlobalHdr g_global_hdr;
static PcapPktRec g_pkt_rec;
static PcapngBlock g_ng_block;
static PcapDissectResult g_dissect;
static DWORD g_ng_is_be = 0u;
static DWORD g_ng_iface_count = 0u;
static DWORD g_ng_iface_linktype[PCAP_MAX_INTERFACES];
static DWORD g_ng_iface_snaplen[PCAP_MAX_INTERFACES];
static BYTE g_ng_iface_tsresol[PCAP_MAX_INTERFACES];

/* ---- Volatile memory helpers (prevent clang emitting memcpy/memset) ---- */

INTERNAL void pcap_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void pcap_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    size_t i;
    if (d == s || n == 0u) {
        return;
    }
    if (d < s) {
        for (i = 0u; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            d[i - 1u] = s[i - 1u];
        }
    }
}

/* ---- Endian helpers ---- */

INTERNAL WORD read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL WORD read_u16_be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_u32_le(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL DWORD read_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           (DWORD)p[3];
}

INTERNAL QWORD read_u64_le(const BYTE *p) {
    return (QWORD)read_u32_le(p) | ((QWORD)read_u32_le(p + 4) << 32);
}

INTERNAL QWORD read_u64_be(const BYTE *p) {
    return ((QWORD)read_u32_be(p) << 32) | (QWORD)read_u32_be(p + 4);
}

INTERNAL WORD read_u16_e(const BYTE *p, DWORD is_be) {
    return is_be ? read_u16_be(p) : read_u16_le(p);
}

INTERNAL DWORD read_u32_e(const BYTE *p, DWORD is_be) {
    return is_be ? read_u32_be(p) : read_u32_le(p);
}

INTERNAL QWORD read_u64_e(const BYTE *p, DWORD is_be) {
    return is_be ? read_u64_be(p) : read_u64_le(p);
}

INTERNAL void write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_u16_be(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_u32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_u64_e(BYTE *p, QWORD v, DWORD is_be) {
    if (is_be) {
        write_u32_be(p, (DWORD)(v >> 32));
        write_u32_be(p + 4, (DWORD)(v & 0xFFFFFFFFu));
    } else {
        write_u32_le(p, (DWORD)(v & 0xFFFFFFFFu));
        write_u32_le(p + 4, (DWORD)(v >> 32));
    }
}

INTERNAL void write_u16_e(BYTE *p, WORD v, DWORD is_be) {
    if (is_be) {
        write_u16_be(p, v);
    } else {
        write_u16_le(p, v);
    }
}

INTERNAL void write_u32_e(BYTE *p, DWORD v, DWORD is_be) {
    if (is_be) {
        write_u32_be(p, v);
    } else {
        write_u32_le(p, v);
    }
}

INTERNAL DWORD pad4(DWORD len) {
    return (len + 3u) & ~3u;
}

/* ---- Internet ones-complement checksum (RFC 1071) ---- */

INTERNAL WORD inet_checksum_compute(const BYTE *buf, DWORD len) {
    DWORD sum = 0u;
    DWORD i = 0u;
    while (i + 1u < len) {
        sum += (DWORD)read_u16_be(buf + i);
        i += 2u;
    }
    if (i < len) {
        sum += ((DWORD)buf[i] << 8);
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (WORD)(~sum & 0xFFFFu);
}

/* ---- Static buffer & version exports ---- */

WASM_EXPORT DWORD pcap_get_version(void) {
    return PCAP_MODULE_VERSION;
}

WASM_EXPORT BYTE *pcap_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD pcap_get_in_cap(void) {
    return PCAP_IN_BUF_CAP;
}

WASM_EXPORT BYTE *pcap_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD pcap_get_out_cap(void) {
    return PCAP_OUT_BUF_CAP;
}

WASM_EXPORT const PcapGlobalHdr *pcap_get_global_hdr(void) {
    return &g_global_hdr;
}

WASM_EXPORT const PcapPktRec *pcap_get_pkt_rec(void) {
    return &g_pkt_rec;
}

WASM_EXPORT const PcapngBlock *pcap_get_ng_block(void) {
    return &g_ng_block;
}

WASM_EXPORT const PcapDissectResult *pcap_get_dissect_result(void) {
    return &g_dissect;
}

WASM_EXPORT DWORD pcap_get_ng_iface_count(void) {
    return g_ng_iface_count;
}

WASM_EXPORT DWORD pcap_get_ng_iface_linktype(DWORD iface_id) {
    if (iface_id >= g_ng_iface_count) {
        return 0xFFFFFFFFu;
    }
    return g_ng_iface_linktype[iface_id];
}

WASM_EXPORT DWORD pcap_get_ng_iface_snaplen(DWORD iface_id) {
    if (iface_id >= g_ng_iface_count) {
        return 0u;
    }
    return g_ng_iface_snaplen[iface_id];
}

WASM_EXPORT DWORD pcap_get_ng_iface_tsresol(DWORD iface_id) {
    if (iface_id >= g_ng_iface_count) {
        return 6u;
    }
    return (DWORD)g_ng_iface_tsresol[iface_id];
}

WASM_EXPORT void pcap_reset_state(void) {
    pcap_zero(&g_global_hdr, sizeof(g_global_hdr));
    pcap_zero(&g_pkt_rec, sizeof(g_pkt_rec));
    pcap_zero(&g_ng_block, sizeof(g_ng_block));
    pcap_zero(&g_dissect, sizeof(g_dissect));
    pcap_zero(g_ng_iface_linktype, sizeof(g_ng_iface_linktype));
    pcap_zero(g_ng_iface_snaplen, sizeof(g_ng_iface_snaplen));
    pcap_zero(g_ng_iface_tsresol, sizeof(g_ng_iface_tsresol));
    g_ng_is_be = 0u;
    g_ng_iface_count = 0u;
}

/* ---- Format detection ---- */

WASM_EXPORT DWORD pcap_detect_format(const BYTE *buf, DWORD len) {
    DWORD m;
    if (buf == NULL || len < 4u) {
        return PCAP_FMT_UNKNOWN;
    }
    m = read_u32_le(buf);
    if (m == PCAP_MAGIC_US_LE || m == PCAP_MAGIC_US_BE) {
        return PCAP_FMT_LIBPCAP_US;
    }
    if (m == PCAP_MAGIC_NS_LE || m == PCAP_MAGIC_NS_BE) {
        return PCAP_FMT_LIBPCAP_NS;
    }
    if (m == PCAPNG_BT_SHB) {
        if (len >= 12u) {
            DWORD bom = read_u32_le(buf + 8);
            if (bom == PCAPNG_BYTE_ORDER_MAGIC || bom == PCAPNG_BYTE_ORDER_SWAPPED) {
                return PCAP_FMT_PCAPNG;
            }
        }
        return PCAP_FMT_PCAPNG;
    }
    return PCAP_FMT_UNKNOWN;
}

/* ---- libpcap global header parse & write ---- */

WASM_EXPORT INT32 pcap_parse_global_hdr(const BYTE *buf, DWORD len, PcapGlobalHdr *out) {
    DWORD m_le;
    DWORD is_be = 0u;
    DWORD is_ns = 0u;
    PcapGlobalHdr *hdr = (out != NULL) ? out : &g_global_hdr;

    if (buf == NULL) {
        return PCAP_ERR_INVALID;
    }
    if (len < PCAP_GLOBAL_HDR_SIZE) {
        return PCAP_ERR_TRUNCATED;
    }

    m_le = read_u32_le(buf);
    if (m_le == PCAP_MAGIC_US_LE) {
        is_be = 0u;
        is_ns = 0u;
    } else if (m_le == PCAP_MAGIC_US_BE) {
        is_be = 1u;
        is_ns = 0u;
    } else if (m_le == PCAP_MAGIC_NS_LE) {
        is_be = 0u;
        is_ns = 1u;
    } else if (m_le == PCAP_MAGIC_NS_BE) {
        is_be = 1u;
        is_ns = 1u;
    } else {
        return PCAP_ERR_BAD_MAGIC;
    }

    hdr->magic = is_ns ? PCAP_MAGIC_NS_LE : PCAP_MAGIC_US_LE;
    hdr->version_major = read_u16_e(buf + 4, is_be);
    hdr->version_minor = read_u16_e(buf + 6, is_be);
    hdr->thiszone = (INT32)read_u32_e(buf + 8, is_be);
    hdr->sigfigs = read_u32_e(buf + 12, is_be);
    hdr->snaplen = read_u32_e(buf + 16, is_be);
    hdr->linktype = read_u32_e(buf + 20, is_be);
    hdr->is_big_endian = is_be;
    hdr->is_nanosec = is_ns;

    if (out != NULL && out != &g_global_hdr) {
        pcap_copy(&g_global_hdr, hdr, sizeof(*hdr));
    }

    return PCAP_OK;
}

WASM_EXPORT INT32 pcap_write_global_hdr(
    BYTE *out,
    DWORD out_cap,
    DWORD snaplen,
    DWORD linktype,
    DWORD is_big_endian,
    DWORD is_nanosec,
    INT32 thiszone,
    DWORD sigfigs
) {
    DWORD magic;
    if (out == NULL) {
        return PCAP_ERR_INVALID;
    }
    if (out_cap < PCAP_GLOBAL_HDR_SIZE) {
        return PCAP_ERR_BUFFER_SMALL;
    }
    magic = is_nanosec ? PCAP_MAGIC_NS_LE : PCAP_MAGIC_US_LE;
    write_u32_e(out + 0, magic, is_big_endian);
    write_u16_e(out + 4, 2u, is_big_endian);
    write_u16_e(out + 6, 4u, is_big_endian);
    write_u32_e(out + 8, (DWORD)thiszone, is_big_endian);
    write_u32_e(out + 12, sigfigs, is_big_endian);
    write_u32_e(out + 16, snaplen, is_big_endian);
    write_u32_e(out + 20, linktype, is_big_endian);
    return (INT32)PCAP_GLOBAL_HDR_SIZE;
}

/* ---- libpcap packet record walker & writer ---- */

WASM_EXPORT INT32 pcap_next_packet(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD is_big_endian,
    PcapPktRec *out
) {
    DWORD incl_len;
    DWORD orig_len;
    DWORD data_off;
    PcapPktRec *rec = (out != NULL) ? out : &g_pkt_rec;

    if (buf == NULL) {
        return PCAP_ERR_INVALID;
    }
    if (offset >= len) {
        return PCAP_EOF;
    }
    if (len - offset < PCAP_PKT_HDR_SIZE) {
        return PCAP_ERR_TRUNCATED;
    }

    rec->ts_sec = read_u32_e(buf + offset + 0, is_big_endian);
    rec->ts_subsec = read_u32_e(buf + offset + 4, is_big_endian);
    incl_len = read_u32_e(buf + offset + 8, is_big_endian);
    orig_len = read_u32_e(buf + offset + 12, is_big_endian);

    data_off = offset + PCAP_PKT_HDR_SIZE;
    if (incl_len > len - data_off) {
        return PCAP_ERR_TRUNCATED;
    }

    rec->incl_len = incl_len;
    rec->orig_len = orig_len;
    rec->data_offset = data_off;
    rec->next_offset = data_off + incl_len;

    if (out != NULL && out != &g_pkt_rec) {
        pcap_copy(&g_pkt_rec, rec, sizeof(*rec));
    }

    return PCAP_OK;
}

WASM_EXPORT INT32 pcap_write_packet(
    BYTE *out,
    DWORD out_cap,
    DWORD offset,
    DWORD ts_sec,
    DWORD ts_subsec,
    const BYTE *pkt_data,
    DWORD incl_len,
    DWORD orig_len,
    DWORD is_big_endian
) {
    DWORD total;
    if (out == NULL || (pkt_data == NULL && incl_len > 0u)) {
        return PCAP_ERR_INVALID;
    }
    if (offset > out_cap || incl_len > 0xFFFFFFFFu - PCAP_PKT_HDR_SIZE) {
        return PCAP_ERR_OVERFLOW;
    }
    total = PCAP_PKT_HDR_SIZE + incl_len;
    if (total > out_cap - offset) {
        return PCAP_ERR_BUFFER_SMALL;
    }

    write_u32_e(out + offset + 0, ts_sec, is_big_endian);
    write_u32_e(out + offset + 4, ts_subsec, is_big_endian);
    write_u32_e(out + offset + 8, incl_len, is_big_endian);
    write_u32_e(out + offset + 12, orig_len, is_big_endian);
    if (incl_len > 0u) {
        pcap_copy(out + offset + PCAP_PKT_HDR_SIZE, pkt_data, incl_len);
    }
    return (INT32)(offset + total);
}

WASM_EXPORT INT32 pcap_count_packets(const BYTE *buf, DWORD len) {
    PcapGlobalHdr hdr;
    PcapPktRec rec;
    DWORD off;
    DWORD count = 0u;
    INT32 rc;

    rc = pcap_parse_global_hdr(buf, len, &hdr);
    if (rc != PCAP_OK) {
        return rc;
    }

    off = PCAP_GLOBAL_HDR_SIZE;
    for (;;) {
        rc = pcap_next_packet(buf, len, off, hdr.is_big_endian, &rec);
        if (rc == PCAP_EOF) {
            break;
        }
        if (rc != PCAP_OK) {
            return rc;
        }
        off = rec.next_offset;
        count++;
    }
    return (INT32)count;
}

/* ---- pcapng option helper ---- */

INTERNAL void pcapng_parse_idb_opts(const BYTE *buf, DWORD opts_off, DWORD opts_len, DWORD is_be, DWORD iface_id) {
    DWORD pos = 0u;
    if (iface_id >= PCAP_MAX_INTERFACES) {
        return;
    }
    g_ng_iface_tsresol[iface_id] = 6u; /* Default: microseconds (10^-6) */
    while (pos + 4u <= opts_len) {
        WORD code = read_u16_e(buf + opts_off + pos, is_be);
        WORD olen = read_u16_e(buf + opts_off + pos + 2u, is_be);
        DWORD padded = pad4((DWORD)olen);
        pos += 4u;
        if (code == PCAPNG_OPT_ENDOFOPT) {
            break;
        }
        if (padded > opts_len - pos) {
            break;
        }
        if (code == PCAPNG_OPT_IF_TSRESOL && olen >= 1u) {
            g_ng_iface_tsresol[iface_id] = buf[opts_off + pos];
        }
        pos += padded;
    }
}

/* ---- pcapng SHB / IDB / EPB / SPB block walker ---- */

WASM_EXPORT INT32 pcapng_next_block(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    PcapngBlock *out
) {
    DWORD bt;
    DWORD total_len;
    DWORD tail_len;
    DWORD is_be;
    PcapngBlock *blk = (out != NULL) ? out : &g_ng_block;

    if (buf == NULL) {
        return PCAP_ERR_INVALID;
    }
    if (offset >= len) {
        return PCAP_EOF;
    }
    if (len - offset < PCAPNG_MIN_BLOCK_SIZE) {
        return PCAP_ERR_TRUNCATED;
    }

    pcap_zero(blk, sizeof(*blk));

    bt = read_u32_le(buf + offset);
    if (bt == PCAPNG_BT_SHB) {
        DWORD bom_le;
        if (len - offset < PCAPNG_SHB_MIN_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        bom_le = read_u32_le(buf + offset + 8u);
        if (bom_le == PCAPNG_BYTE_ORDER_MAGIC) {
            is_be = 0u;
        } else if (bom_le == PCAPNG_BYTE_ORDER_SWAPPED) {
            is_be = 1u;
        } else {
            return PCAP_ERR_BAD_MAGIC;
        }
        g_ng_is_be = is_be;
        g_ng_iface_count = 0u;
        pcap_zero(g_ng_iface_linktype, sizeof(g_ng_iface_linktype));
        pcap_zero(g_ng_iface_snaplen, sizeof(g_ng_iface_snaplen));
        pcap_zero(g_ng_iface_tsresol, sizeof(g_ng_iface_tsresol));
        blk->byte_order_magic = PCAPNG_BYTE_ORDER_MAGIC;
    } else {
        is_be = g_ng_is_be;
        bt = read_u32_e(buf + offset, is_be);
    }

    total_len = read_u32_e(buf + offset + 4u, is_be);
    if (total_len < PCAPNG_MIN_BLOCK_SIZE || (total_len & 3u) != 0u) {
        return PCAP_ERR_BAD_BLOCK_LEN;
    }
    if (total_len > len - offset) {
        return PCAP_ERR_TRUNCATED;
    }

    tail_len = read_u32_e(buf + offset + total_len - 4u, is_be);
    if (tail_len != total_len) {
        return PCAP_ERR_LEN_MISMATCH;
    }

    blk->block_type = bt;
    blk->total_len = total_len;
    blk->body_offset = offset + 8u;
    blk->body_len = total_len - PCAPNG_MIN_BLOCK_SIZE;
    blk->next_offset = offset + total_len;
    blk->is_big_endian = is_be;

    if (bt == PCAPNG_BT_SHB) {
        if (total_len < PCAPNG_SHB_MIN_SIZE) {
            return PCAP_ERR_BAD_BLOCK_LEN;
        }
        blk->major_version = read_u16_e(buf + offset + 12u, is_be);
        blk->minor_version = read_u16_e(buf + offset + 14u, is_be);
        blk->section_length = (INT64)read_u64_e(buf + offset + 16u, is_be);
        if (total_len > PCAPNG_SHB_MIN_SIZE) {
            blk->opts_offset = offset + 24u;
            blk->opts_len = total_len - PCAPNG_SHB_MIN_SIZE;
        }
    } else if (bt == PCAPNG_BT_IDB) {
        DWORD id;
        if (total_len < PCAPNG_IDB_MIN_SIZE) {
            return PCAP_ERR_BAD_BLOCK_LEN;
        }
        blk->linktype = (DWORD)read_u16_e(buf + offset + 8u, is_be);
        blk->snaplen = read_u32_e(buf + offset + 12u, is_be);
        if (total_len > PCAPNG_IDB_MIN_SIZE) {
            blk->opts_offset = offset + 16u;
            blk->opts_len = total_len - PCAPNG_IDB_MIN_SIZE;
        }
        id = g_ng_iface_count;
        if (id < PCAP_MAX_INTERFACES) {
            g_ng_iface_linktype[id] = blk->linktype;
            g_ng_iface_snaplen[id] = blk->snaplen;
            g_ng_iface_tsresol[id] = 6u;
            if (blk->opts_len > 0u) {
                pcapng_parse_idb_opts(buf, blk->opts_offset, blk->opts_len, is_be, id);
            }
            g_ng_iface_count++;
        }
        blk->interface_id = id;
    } else if (bt == PCAPNG_BT_EPB) {
        DWORD cap_len;
        DWORD padded;
        DWORD fixed_sz = 28u; /* type(4)+len(4)+ifid(4)+ts_h(4)+ts_l(4)+caplen(4)+origlen(4) */
        if (total_len < PCAPNG_EPB_MIN_SIZE) {
            return PCAP_ERR_BAD_BLOCK_LEN;
        }
        blk->interface_id = read_u32_e(buf + offset + 8u, is_be);
        blk->ts_high = read_u32_e(buf + offset + 12u, is_be);
        blk->ts_low = read_u32_e(buf + offset + 16u, is_be);
        cap_len = read_u32_e(buf + offset + 20u, is_be);
        blk->incl_len = cap_len;
        blk->orig_len = read_u32_e(buf + offset + 24u, is_be);
        padded = pad4(cap_len);
        if (padded < cap_len || padded > total_len - PCAPNG_EPB_MIN_SIZE) {
            return PCAP_ERR_BAD_BLOCK_LEN;
        }
        blk->pkt_offset = offset + fixed_sz;
        if (blk->interface_id < g_ng_iface_count) {
            blk->linktype = g_ng_iface_linktype[blk->interface_id];
        } else {
            blk->linktype = LINKTYPE_ETHERNET;
        }
        if (total_len > PCAPNG_EPB_MIN_SIZE + padded) {
            blk->opts_offset = offset + fixed_sz + padded;
            blk->opts_len = total_len - PCAPNG_EPB_MIN_SIZE - padded;
        }
    } else if (bt == PCAPNG_BT_SPB) {
        DWORD avail;
        DWORD snap;
        if (total_len < PCAPNG_SPB_MIN_SIZE) {
            return PCAP_ERR_BAD_BLOCK_LEN;
        }
        blk->interface_id = 0u;
        blk->orig_len = read_u32_e(buf + offset + 8u, is_be);
        avail = total_len - PCAPNG_SPB_MIN_SIZE;
        snap = blk->orig_len;
        if (g_ng_iface_count > 0u && g_ng_iface_snaplen[0] > 0u && snap > g_ng_iface_snaplen[0]) {
            snap = g_ng_iface_snaplen[0];
        }
        if (snap > avail) {
            snap = avail;
        }
        blk->incl_len = snap;
        blk->pkt_offset = offset + 12u;
        blk->linktype = (g_ng_iface_count > 0u) ? g_ng_iface_linktype[0] : LINKTYPE_ETHERNET;
    }

    if (out != NULL && out != &g_ng_block) {
        pcap_copy(&g_ng_block, blk, sizeof(*blk));
    }

    return PCAP_OK;
}

/* ---- pcapng SHB / IDB / EPB writers ---- */

WASM_EXPORT INT32 pcapng_write_shb(
    BYTE *out,
    DWORD out_cap,
    DWORD offset,
    DWORD is_big_endian
) {
    DWORD total = PCAPNG_SHB_MIN_SIZE;
    if (out == NULL) {
        return PCAP_ERR_INVALID;
    }
    if (offset > out_cap || total > out_cap - offset) {
        return PCAP_ERR_BUFFER_SMALL;
    }
    write_u32_e(out + offset + 0u, PCAPNG_BT_SHB, is_big_endian);
    write_u32_e(out + offset + 4u, total, is_big_endian);
    write_u32_e(out + offset + 8u, PCAPNG_BYTE_ORDER_MAGIC, is_big_endian);
    write_u16_e(out + offset + 12u, 1u, is_big_endian);
    write_u16_e(out + offset + 14u, 0u, is_big_endian);
    write_u64_e(out + offset + 16u, (QWORD)0xFFFFFFFFFFFFFFFFULL, is_big_endian);
    write_u32_e(out + offset + 24u, total, is_big_endian);
    return (INT32)(offset + total);
}

WASM_EXPORT INT32 pcapng_write_idb(
    BYTE *out,
    DWORD out_cap,
    DWORD offset,
    DWORD linktype,
    DWORD snaplen,
    DWORD is_big_endian
) {
    DWORD total = PCAPNG_IDB_MIN_SIZE;
    if (out == NULL) {
        return PCAP_ERR_INVALID;
    }
    if (offset > out_cap || total > out_cap - offset) {
        return PCAP_ERR_BUFFER_SMALL;
    }
    write_u32_e(out + offset + 0u, PCAPNG_BT_IDB, is_big_endian);
    write_u32_e(out + offset + 4u, total, is_big_endian);
    write_u16_e(out + offset + 8u, (WORD)(linktype & 0xFFFFu), is_big_endian);
    write_u16_e(out + offset + 10u, 0u, is_big_endian);
    write_u32_e(out + offset + 12u, snaplen, is_big_endian);
    write_u32_e(out + offset + 16u, total, is_big_endian);
    return (INT32)(offset + total);
}

WASM_EXPORT INT32 pcapng_write_epb(
    BYTE *out,
    DWORD out_cap,
    DWORD offset,
    DWORD interface_id,
    DWORD ts_high,
    DWORD ts_low,
    const BYTE *pkt_data,
    DWORD incl_len,
    DWORD orig_len,
    DWORD is_big_endian
) {
    DWORD padded;
    DWORD total;
    DWORD pad_bytes;
    DWORD i;
    if (out == NULL || (pkt_data == NULL && incl_len > 0u)) {
        return PCAP_ERR_INVALID;
    }
    padded = pad4(incl_len);
    if (padded < incl_len || padded > 0xFFFFFFFFu - PCAPNG_EPB_MIN_SIZE) {
        return PCAP_ERR_OVERFLOW;
    }
    total = PCAPNG_EPB_MIN_SIZE + padded;
    if (offset > out_cap || total > out_cap - offset) {
        return PCAP_ERR_BUFFER_SMALL;
    }
    write_u32_e(out + offset + 0u, PCAPNG_BT_EPB, is_big_endian);
    write_u32_e(out + offset + 4u, total, is_big_endian);
    write_u32_e(out + offset + 8u, interface_id, is_big_endian);
    write_u32_e(out + offset + 12u, ts_high, is_big_endian);
    write_u32_e(out + offset + 16u, ts_low, is_big_endian);
    write_u32_e(out + offset + 20u, incl_len, is_big_endian);
    write_u32_e(out + offset + 24u, orig_len, is_big_endian);
    if (incl_len > 0u) {
        pcap_copy(out + offset + 28u, pkt_data, incl_len);
    }
    pad_bytes = padded - incl_len;
    for (i = 0u; i < pad_bytes; i++) {
        out[offset + 28u + incl_len + i] = 0u;
    }
    write_u32_e(out + offset + total - 4u, total, is_big_endian);
    return (INT32)(offset + total);
}

WASM_EXPORT INT32 pcapng_count_epb(const BYTE *buf, DWORD len) {
    PcapngBlock blk;
    DWORD off = 0u;
    DWORD count = 0u;
    INT32 rc;

    if (buf == NULL) {
        return PCAP_ERR_INVALID;
    }
    for (;;) {
        rc = pcapng_next_block(buf, len, off, &blk);
        if (rc == PCAP_EOF) {
            break;
        }
        if (rc != PCAP_OK) {
            return rc;
        }
        if (blk.block_type == PCAPNG_BT_EPB || blk.block_type == PCAPNG_BT_SPB) {
            count++;
        }
        off = blk.next_offset;
    }
    return (INT32)count;
}

/* ---- L2 Dissector (Ethernet II + 802.1Q / 802.1ad, Linux SLL/SLL2, BSD null, Raw) ---- */

WASM_EXPORT INT32 pcap_dissect_l2(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD linktype,
    PcapL2Info *out
) {
    DWORD off = 0u;
    WORD etype = 0u;
    PcapL2Info *l2 = (out != NULL) ? out : &g_dissect.l2;

    if (pkt == NULL) {
        return PCAP_ERR_INVALID;
    }
    pcap_zero(l2, sizeof(*l2));
    l2->linktype = linktype;

    if (linktype == LINKTYPE_ETHERNET) {
        if (pkt_len < ETH_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        l2->has_l2 = 1u;
        pcap_copy(l2->dst_mac, pkt + 0u, 6u);
        pcap_copy(l2->src_mac, pkt + 6u, 6u);
        etype = read_u16_be(pkt + 12u);
        off = ETH_HDR_SIZE;

        while ((etype == ETHERTYPE_VLAN_8021Q || etype == ETHERTYPE_VLAN_8021AD) &&
               l2->vlan_count < PCAP_MAX_VLAN_TAGS) {
            WORD tci;
            if (pkt_len - off < VLAN_TAG_SIZE) {
                return PCAP_ERR_TRUNCATED;
            }
            tci = read_u16_be(pkt + off);
            l2->vlan_tpid[l2->vlan_count] = etype;
            l2->vlan_tci[l2->vlan_count] = tci;
            l2->vlan_id[l2->vlan_count] = (WORD)(tci & 0x0FFFu);
            l2->vlan_count++;
            etype = read_u16_be(pkt + off + 2u);
            off += VLAN_TAG_SIZE;
        }
    } else if (linktype == LINKTYPE_LINUX_SLL) {
        if (pkt_len < LINUX_SLL_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        l2->has_l2 = 1u;
        pcap_copy(l2->src_mac, pkt + 6u, 6u);
        etype = read_u16_be(pkt + 14u);
        off = LINUX_SLL_HDR_SIZE;
    } else if (linktype == LINKTYPE_LINUX_SLL2) {
        if (pkt_len < LINUX_SLL2_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        l2->has_l2 = 1u;
        etype = read_u16_be(pkt + 0u);
        pcap_copy(l2->src_mac, pkt + 12u, 6u);
        off = LINUX_SLL2_HDR_SIZE;
    } else if (linktype == LINKTYPE_NULL) {
        DWORD af;
        if (pkt_len < BSD_NULL_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        l2->has_l2 = 1u;
        af = read_u32_le(pkt);
        if (af == 2u) {
            etype = ETHERTYPE_IPV4;
        } else if (af == 24u || af == 28u || af == 30u || af == 10u) {
            etype = ETHERTYPE_IPV6;
        } else {
            etype = 0u;
        }
        off = BSD_NULL_HDR_SIZE;
    } else if (linktype == LINKTYPE_RAW) {
        BYTE ver;
        if (pkt_len < 1u) {
            return PCAP_ERR_TRUNCATED;
        }
        ver = (BYTE)((pkt[0] >> 4) & 0x0Fu);
        if (ver == 4u) {
            etype = ETHERTYPE_IPV4;
        } else if (ver == 6u) {
            etype = ETHERTYPE_IPV6;
        } else {
            return PCAP_ERR_UNSUPPORTED;
        }
        off = 0u;
    } else {
        return PCAP_ERR_UNSUPPORTED;
    }

    l2->ethertype = etype;
    l2->l3_offset = off;
    return PCAP_OK;
}

/* ---- L3 Dissector (IPv4, IPv6 + extension skip, ARP) ---- */

WASM_EXPORT INT32 pcap_dissect_l3(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD l3_offset,
    WORD ethertype,
    PcapL3Info *out
) {
    const BYTE *p;
    DWORD rem;
    PcapL3Info *l3 = (out != NULL) ? out : &g_dissect.l3;

    if (pkt == NULL || l3_offset > pkt_len) {
        return PCAP_ERR_INVALID;
    }
    pcap_zero(l3, sizeof(*l3));
    p = pkt + l3_offset;
    rem = pkt_len - l3_offset;

    if (ethertype == ETHERTYPE_IPV4) {
        BYTE ver;
        BYTE ihl_bytes;
        WORD tot_len;
        WORD frag_field;
        DWORD payload_avail;
        if (rem < IPV4_MIN_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        ver = (BYTE)((p[0] >> 4) & 0x0Fu);
        ihl_bytes = (BYTE)((p[0] & 0x0Fu) * 4u);
        if (ver != 4u || ihl_bytes < IPV4_MIN_HDR_SIZE || ihl_bytes > rem) {
            return PCAP_ERR_BAD_HEADER;
        }
        tot_len = read_u16_be(p + 2u);
        frag_field = read_u16_be(p + 6u);

        l3->present = 1u;
        l3->is_ipv6 = 0u;
        l3->is_arp = 0u;
        l3->version = ver;
        l3->ihl_bytes = ihl_bytes;
        l3->tos_or_tc = p[1];
        l3->total_or_payload_len = tot_len;
        l3->identification_or_flow = (DWORD)read_u16_be(p + 4u);
        l3->flags = (BYTE)((frag_field >> 13) & 0x07u);
        l3->frag_offset = (WORD)((frag_field & 0x1FFFu) * 8u);
        l3->ttl_or_hop = p[8];
        l3->protocol = p[9];
        l3->checksum = read_u16_be(p + 10u);
        l3->checksum_valid = (inet_checksum_compute(p, (DWORD)ihl_bytes) == 0u) ? 1u : 0u;
        pcap_copy(l3->src_ip, p + 12u, 4u);
        pcap_copy(l3->dst_ip, p + 16u, 4u);

        l3->l4_offset = l3_offset + (DWORD)ihl_bytes;
        payload_avail = pkt_len - l3->l4_offset;
        if (tot_len >= (WORD)ihl_bytes && (DWORD)(tot_len - ihl_bytes) < payload_avail) {
            l3->l4_len = (DWORD)(tot_len - ihl_bytes);
        } else {
            l3->l4_len = payload_avail;
        }
        return PCAP_OK;
    }

    if (ethertype == ETHERTYPE_IPV6) {
        DWORD vtcfl;
        WORD plen;
        BYTE nh;
        DWORD ext_off;
        DWORD hops = 0u;
        DWORD avail;
        if (rem < IPV6_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        vtcfl = read_u32_be(p);
        if (((vtcfl >> 28) & 0x0Fu) != 6u) {
            return PCAP_ERR_BAD_HEADER;
        }
        plen = read_u16_be(p + 4u);
        nh = p[6];

        l3->present = 1u;
        l3->is_ipv6 = 1u;
        l3->is_arp = 0u;
        l3->version = 6u;
        l3->ihl_bytes = IPV6_HDR_SIZE;
        l3->tos_or_tc = (BYTE)((vtcfl >> 20) & 0xFFu);
        l3->identification_or_flow = vtcfl & 0x000FFFFFu;
        l3->total_or_payload_len = plen;
        l3->ttl_or_hop = p[7];
        pcap_copy(l3->src_ip, p + 8u, 16u);
        pcap_copy(l3->dst_ip, p + 24u, 16u);

        ext_off = l3_offset + IPV6_HDR_SIZE;
        while (hops < PCAP_MAX_IPV6_EXT_HOPS &&
               (nh == IPPROTO_HOPOPT || nh == IPPROTO_ROUTING ||
                nh == IPPROTO_FRAGMENT || nh == IPPROTO_DSTOPTS)) {
            DWORD ext_len;
            if (pkt_len - ext_off < 8u) {
                break;
            }
            if (nh == IPPROTO_FRAGMENT) {
                nh = pkt[ext_off];
                ext_off += 8u;
            } else {
                nh = pkt[ext_off];
                ext_len = ((DWORD)pkt[ext_off + 1u] + 1u) * 8u;
                if (ext_len > pkt_len - ext_off) {
                    break;
                }
                ext_off += ext_len;
            }
            hops++;
        }

        l3->protocol = nh;
        l3->l4_offset = ext_off;
        avail = pkt_len - ext_off;
        if (plen > 0u) {
            DWORD ext_consumed = ext_off - (l3_offset + IPV6_HDR_SIZE);
            if (ext_consumed <= (DWORD)plen) {
                DWORD rem_plen = (DWORD)plen - ext_consumed;
                l3->l4_len = (rem_plen < avail) ? rem_plen : avail;
            } else {
                l3->l4_len = avail;
            }
        } else {
            l3->l4_len = avail;
        }
        return PCAP_OK;
    }

    if (ethertype == ETHERTYPE_ARP) {
        if (rem < ARP_MIN_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        l3->present = 1u;
        l3->is_ipv6 = 0u;
        l3->is_arp = 1u;
        l3->arp_htype = read_u16_be(p + 0u);
        l3->arp_ptype = read_u16_be(p + 2u);
        l3->arp_hlen = p[4];
        l3->arp_plen = p[5];
        l3->arp_oper = read_u16_be(p + 6u);
        if (l3->arp_hlen == 6u && l3->arp_plen == 4u && rem >= ARP_IPV4_ETH_SIZE) {
            pcap_copy(l3->arp_sha, p + 8u, 6u);
            pcap_copy(l3->arp_spa, p + 14u, 4u);
            pcap_copy(l3->arp_tha, p + 18u, 6u);
            pcap_copy(l3->arp_tpa, p + 24u, 4u);
            l3->l4_offset = l3_offset + ARP_IPV4_ETH_SIZE;
        } else {
            DWORD need = ARP_MIN_HDR_SIZE + 2u * ((DWORD)l3->arp_hlen + (DWORD)l3->arp_plen);
            l3->l4_offset = l3_offset + ((need <= rem) ? need : rem);
        }
        l3->l4_len = 0u;
        return PCAP_OK;
    }

    return PCAP_ERR_UNSUPPORTED;
}

/* ---- L4 Dissector (TCP, UDP, ICMP, ICMPv6) ---- */

WASM_EXPORT INT32 pcap_dissect_l4(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD l4_offset,
    DWORD l4_len,
    BYTE protocol,
    PcapL4Info *out
) {
    const BYTE *p;
    DWORD rem;
    PcapL4Info *l4 = (out != NULL) ? out : &g_dissect.l4;

    if (pkt == NULL || l4_offset > pkt_len) {
        return PCAP_ERR_INVALID;
    }
    pcap_zero(l4, sizeof(*l4));
    p = pkt + l4_offset;
    rem = pkt_len - l4_offset;
    if (l4_len > 0u && l4_len < rem) {
        rem = l4_len;
    }
    l4->protocol = protocol;

    if (protocol == IPPROTO_TCP) {
        BYTE hdr_len;
        WORD flags_byte;
        if (rem < TCP_MIN_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        hdr_len = (BYTE)(((p[12] >> 4) & 0x0Fu) * 4u);
        if (hdr_len < TCP_MIN_HDR_SIZE || hdr_len > rem) {
            return PCAP_ERR_BAD_HEADER;
        }
        flags_byte = (WORD)p[13];
        if (p[12] & 0x01u) {
            flags_byte |= (WORD)TCP_FLAG_NS;
        }
        l4->present = 1u;
        l4->data_offset = hdr_len;
        l4->src_port = read_u16_be(p + 0u);
        l4->dst_port = read_u16_be(p + 2u);
        l4->seq = read_u32_be(p + 4u);
        l4->ack = read_u32_be(p + 8u);
        l4->tcp_flags = flags_byte;
        l4->window = read_u16_be(p + 14u);
        l4->checksum = read_u16_be(p + 16u);
        l4->urgent_ptr = read_u16_be(p + 18u);
        l4->payload_offset = l4_offset + (DWORD)hdr_len;
        l4->payload_len = rem - (DWORD)hdr_len;
        return PCAP_OK;
    }

    if (protocol == IPPROTO_UDP) {
        WORD ulen;
        if (rem < UDP_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        ulen = read_u16_be(p + 4u);
        l4->present = 1u;
        l4->data_offset = UDP_HDR_SIZE;
        l4->src_port = read_u16_be(p + 0u);
        l4->dst_port = read_u16_be(p + 2u);
        l4->udp_len = ulen;
        l4->checksum = read_u16_be(p + 6u);
        l4->payload_offset = l4_offset + UDP_HDR_SIZE;
        if (ulen >= UDP_HDR_SIZE && (DWORD)(ulen - UDP_HDR_SIZE) <= rem - UDP_HDR_SIZE) {
            l4->payload_len = (DWORD)(ulen - UDP_HDR_SIZE);
        } else {
            l4->payload_len = rem - UDP_HDR_SIZE;
        }
        return PCAP_OK;
    }

    if (protocol == IPPROTO_ICMP || protocol == IPPROTO_ICMPV6) {
        if (rem < ICMP_MIN_HDR_SIZE) {
            return PCAP_ERR_TRUNCATED;
        }
        l4->present = 1u;
        l4->data_offset = ICMP_MIN_HDR_SIZE;
        l4->icmp_type = p[0];
        l4->icmp_code = p[1];
        l4->checksum = read_u16_be(p + 2u);
        l4->icmp_rest = read_u32_be(p + 4u);
        l4->icmp_echo_id = read_u16_be(p + 4u);
        l4->icmp_echo_seq = read_u16_be(p + 6u);
        l4->payload_offset = l4_offset + ICMP_MIN_HDR_SIZE;
        l4->payload_len = rem - ICMP_MIN_HDR_SIZE;
        return PCAP_OK;
    }

    return PCAP_ERR_UNSUPPORTED;
}

/* ---- Full L2 -> L3 -> L4 packet dissector ---- */

WASM_EXPORT INT32 pcap_dissect_packet(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD linktype,
    PcapDissectResult *out
) {
    INT32 rc;
    PcapDissectResult *res = (out != NULL) ? out : &g_dissect;

    if (pkt == NULL) {
        return PCAP_ERR_INVALID;
    }
    pcap_zero(res, sizeof(*res));
    res->linktype = linktype;
    res->pkt_len = pkt_len;

    rc = pcap_dissect_l2(pkt, pkt_len, linktype, &res->l2);
    if (rc != PCAP_OK) {
        res->parse_status = (DWORD)rc;
        return rc;
    }

    rc = pcap_dissect_l3(pkt, pkt_len, res->l2.l3_offset, res->l2.ethertype, &res->l3);
    if (rc != PCAP_OK) {
        res->parse_status = (DWORD)rc;
        return (rc == PCAP_ERR_UNSUPPORTED) ? PCAP_OK : rc;
    }

    if (!res->l3.is_arp && res->l3.l4_offset <= pkt_len) {
        rc = pcap_dissect_l4(
            pkt,
            pkt_len,
            res->l3.l4_offset,
            res->l3.l4_len,
            res->l3.protocol,
            &res->l4
        );
        if (rc != PCAP_OK && rc != PCAP_ERR_UNSUPPORTED) {
            res->parse_status = (DWORD)rc;
            return rc;
        }
    }

    res->parse_status = PCAP_OK;
    return PCAP_OK;
}
