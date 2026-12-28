/*
 * USB 2.0 / 3.2 descriptor parser, 8-byte control SETUP packet codec,
 * and HID Report Descriptor short-item walker (backing winusb.dll / hid.dll).
 * Standalone C for wasm32-freestanding.
 *
 * Origins & specifications:
 *   - Universal Serial Bus Specification Revision 2.0:
 *       Section 9.3   USB Device Requests (8-byte SETUP packet)
 *       Section 9.6   Standard USB Descriptor Definitions
 *                     (Device 18 B, Configuration 9 B, Interface 9 B,
 *                      Endpoint 7 B, String UTF-16LE)
 *   - Universal Serial Bus 3.2 Specification:
 *       Section 9.6.7 SuperSpeed Endpoint Companion descriptor (0x30, 6 B)
 *   - Device Class Definition for Human Interface Devices (HID) 1.11:
 *       Section 6.2.1 HID Descriptor (0x21)
 *       Section 6.2.2 Report Descriptor short-item and long-item format
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / BYTE only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define USB_DESC_ABI_VERSION     0x00010000u
#define USB_SCRATCH_SIZE         8192u
#define USB_OUT_SIZE             4096u
#define USB_UTF8_SIZE            1024u
#define USB_HID_MAX_CLASS_DESCS  32u
#define USB_MAX_LANGIDS          64u

static BYTE g_usb_scratch[USB_SCRATCH_SIZE];
static BYTE g_usb_out[USB_OUT_SIZE];
static BYTE g_usb_utf8[USB_UTF8_SIZE];

/* ---- Status / error codes ---- */

#define USB_OK                   0
#define USB_ERR_INVALID         -1
#define USB_ERR_TRUNCATED       -2
#define USB_ERR_BAD_TYPE        -3
#define USB_ERR_BAD_LENGTH      -4
#define USB_ERR_BUF_SMALL       -5
#define USB_ERR_OVERFLOW        -6
#define USB_ERR_END             -7
#define USB_ERR_BAD_ITEM        -8
#define USB_ERR_BAD_INDEX       -9
#define USB_ERR_NOT_FOUND       -10
#define USB_ERR_UNBALANCED      -11

/* ---- USB descriptor type codes ---- */

#define USB_DESC_DEVICE               0x01u
#define USB_DESC_CONFIGURATION        0x02u
#define USB_DESC_STRING               0x03u
#define USB_DESC_INTERFACE            0x04u
#define USB_DESC_ENDPOINT             0x05u
#define USB_DESC_DEVICE_QUALIFIER     0x06u
#define USB_DESC_OTHER_SPEED_CFG      0x07u
#define USB_DESC_INTERFACE_POWER      0x08u
#define USB_DESC_INTERFACE_ASSOC      0x0Bu
#define USB_DESC_BOS                  0x0Fu
#define USB_DESC_DEVICE_CAPABILITY    0x10u
#define USB_DESC_HID                  0x21u
#define USB_DESC_HID_REPORT           0x22u
#define USB_DESC_HID_PHYSICAL         0x23u
#define USB_DESC_SS_EP_COMPANION      0x30u
#define USB_DESC_SSP_ISOC_EP_COMP     0x31u

/* ---- Standard descriptor lengths ---- */

#define USB_LEN_SETUP                 8u
#define USB_LEN_DEVICE                18u
#define USB_LEN_CONFIG                9u
#define USB_LEN_INTERFACE             9u
#define USB_LEN_ENDPOINT              7u
#define USB_LEN_SS_EP_COMP            6u
#define USB_LEN_HID_HDR               6u
#define USB_LEN_HID_CLASS_ENTRY       3u
#define USB_LEN_HID_MIN               9u

/* ---- USB SETUP request constants ---- */

#define USB_DIR_OUT                   0u
#define USB_DIR_IN                    1u

#define USB_REQ_TYPE_STANDARD         0u
#define USB_REQ_TYPE_CLASS            1u
#define USB_REQ_TYPE_VENDOR           2u
#define USB_REQ_TYPE_RESERVED         3u

#define USB_RECIP_DEVICE              0u
#define USB_RECIP_INTERFACE           1u
#define USB_RECIP_ENDPOINT            2u
#define USB_RECIP_OTHER               3u

#define USB_REQ_GET_DESCRIPTOR        0x06u

/* ---- HID Report item constants ---- */

#define HID_ITEM_TYPE_MAIN            0u
#define HID_ITEM_TYPE_GLOBAL          1u
#define HID_ITEM_TYPE_LOCAL           2u
#define HID_ITEM_TYPE_RESERVED        3u

#define HID_MAIN_TAG_INPUT            0x08u
#define HID_MAIN_TAG_OUTPUT           0x09u
#define HID_MAIN_TAG_COLLECTION       0x0Au
#define HID_MAIN_TAG_FEATURE          0x0Bu
#define HID_MAIN_TAG_END_COLLECTION   0x0Cu

#define HID_GLOBAL_TAG_USAGE_PAGE     0x00u
#define HID_GLOBAL_TAG_REPORT_ID      0x08u

#define HID_LONG_ITEM_PREFIX          0xFEu

/* ---- Internal freestanding helpers ---- */

INTERNAL void usb_zero(BYTE *dst, DWORD len) {
    volatile BYTE *v = dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        v[i] = 0u;
    }
}

INTERNAL WORD rd_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wr_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

/* ---- Parsed state structs (all static, never on wasm32 stack) ---- */

typedef struct {
    BYTE bm_request_type;
    BYTE dir;
    BYTE req_type;
    BYTE recipient;
    BYTE b_request;
    WORD w_value;
    WORD w_index;
    WORD w_length;
} usb_setup_t;

typedef struct {
    const BYTE *base;
    DWORD len;
    DWORD pos;
    DWORD cur_off;
    DWORD cur_len;
    BYTE  cur_type;
    DWORD count;
    BYTE  active;
} usb_walker_t;

typedef struct {
    BYTE b_length;
    BYTE b_descriptor_type;
    WORD bcd_usb;
    BYTE b_device_class;
    BYTE b_device_subclass;
    BYTE b_device_protocol;
    BYTE b_max_packet_size0;
    WORD id_vendor;
    WORD id_product;
    WORD bcd_device;
    BYTE i_manufacturer;
    BYTE i_product;
    BYTE i_serial_number;
    BYTE b_num_configurations;
} usb_device_t;

typedef struct {
    BYTE b_length;
    BYTE b_descriptor_type;
    WORD w_total_length;
    BYTE b_num_interfaces;
    BYTE b_configuration_value;
    BYTE i_configuration;
    BYTE bm_attributes;
    BYTE b_max_power;
} usb_config_t;

typedef struct {
    DWORD interfaces;
    DWORD endpoints;
    DWORD hid_descs;
    DWORD ss_companions;
    DWORD total_descs;
} usb_chain_stats_t;

typedef struct {
    BYTE b_length;
    BYTE b_descriptor_type;
    BYTE b_interface_number;
    BYTE b_alternate_setting;
    BYTE b_num_endpoints;
    BYTE b_interface_class;
    BYTE b_interface_subclass;
    BYTE b_interface_protocol;
    BYTE i_interface;
} usb_interface_t;

typedef struct {
    BYTE b_length;
    BYTE b_descriptor_type;
    BYTE b_endpoint_address;
    BYTE ep_number;
    BYTE ep_dir;
    BYTE bm_attributes;
    BYTE transfer_type;
    BYTE sync_type;
    BYTE usage_type;
    WORD w_max_packet_size;
    WORD max_packet_size;
    BYTE additional_tx;
    BYTE b_interval;
} usb_endpoint_t;

typedef struct {
    BYTE  b_length;
    BYTE  b_descriptor_type;
    BYTE  b_max_burst;
    BYTE  bm_attributes;
    WORD  w_bytes_per_interval;
} usb_ss_ep_comp_t;

typedef struct {
    BYTE b_length;
    BYTE b_descriptor_type;
    WORD bcd_hid;
    BYTE b_country_code;
    BYTE b_num_descriptors;
    BYTE class_desc_type[USB_HID_MAX_CLASS_DESCS];
    WORD class_desc_len[USB_HID_MAX_CLASS_DESCS];
} usb_hid_desc_t;

typedef struct {
    const BYTE *base;
    DWORD len;
    DWORD pos;
    DWORD item_off;
    DWORD item_total_len;
    const BYTE *item_data_ptr;
    DWORD item_data_size;
    BYTE  item_prefix;
    BYTE  item_is_long;
    BYTE  item_type;
    BYTE  item_tag;
    DWORD item_uvalue;
    LONG  item_svalue;
    DWORD item_count;
    BYTE  active;
} hid_rpt_walker_t;

typedef struct {
    DWORD items;
    DWORD main_items;
    DWORD global_items;
    DWORD local_items;
    DWORD inputs;
    DWORD outputs;
    DWORD features;
    DWORD collections;
    DWORD max_depth;
    BYTE  has_report_id;
    DWORD first_usage_page;
} hid_rpt_stats_t;

static usb_setup_t       g_setup;
static usb_walker_t      g_walk;
static usb_device_t      g_dev;
static usb_config_t      g_cfg;
static usb_chain_stats_t g_chain;
static usb_interface_t   g_if;
static usb_endpoint_t    g_ep;
static usb_ss_ep_comp_t  g_ssep;
static usb_hid_desc_t    g_hid;
static hid_rpt_walker_t  g_hid_walk;
static hid_rpt_stats_t   g_hid_stats;

/* ---- ABI & scratch buffer exports ---- */

WASM_EXPORT DWORD usb_desc_abi_version(void) {
    return USB_DESC_ABI_VERSION;
}

WASM_EXPORT BYTE *usb_desc_scratch_ptr(void) {
    return g_usb_scratch;
}

WASM_EXPORT DWORD usb_desc_scratch_size(void) {
    return USB_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *usb_desc_out_ptr(void) {
    return g_usb_out;
}

WASM_EXPORT DWORD usb_desc_out_size(void) {
    return USB_OUT_SIZE;
}

WASM_EXPORT BYTE *usb_desc_utf8_ptr(void) {
    return g_usb_utf8;
}

WASM_EXPORT DWORD usb_desc_utf8_size(void) {
    return USB_UTF8_SIZE;
}

WASM_EXPORT void usb_desc_reset(void) {
    usb_zero(g_usb_scratch, USB_SCRATCH_SIZE);
    usb_zero(g_usb_out, USB_OUT_SIZE);
    usb_zero(g_usb_utf8, USB_UTF8_SIZE);
    usb_zero((BYTE *)&g_setup, (DWORD)sizeof(g_setup));
    usb_zero((BYTE *)&g_walk, (DWORD)sizeof(g_walk));
    usb_zero((BYTE *)&g_dev, (DWORD)sizeof(g_dev));
    usb_zero((BYTE *)&g_cfg, (DWORD)sizeof(g_cfg));
    usb_zero((BYTE *)&g_chain, (DWORD)sizeof(g_chain));
    usb_zero((BYTE *)&g_if, (DWORD)sizeof(g_if));
    usb_zero((BYTE *)&g_ep, (DWORD)sizeof(g_ep));
    usb_zero((BYTE *)&g_ssep, (DWORD)sizeof(g_ssep));
    usb_zero((BYTE *)&g_hid, (DWORD)sizeof(g_hid));
    usb_zero((BYTE *)&g_hid_walk, (DWORD)sizeof(g_hid_walk));
    usb_zero((BYTE *)&g_hid_stats, (DWORD)sizeof(g_hid_stats));
}

/* ---- 8-byte USB control SETUP packet codec ---- */

WASM_EXPORT BYTE usb_setup_make_bm_request_type(BYTE dir, BYTE req_type, BYTE recipient) {
    return (BYTE)(((dir & 0x01u) << 7)
                | ((req_type & 0x03u) << 5)
                | (recipient & 0x1Fu));
}

WASM_EXPORT LONG usb_setup_encode(
    BYTE *out,
    DWORD out_len,
    BYTE bm_request_type,
    BYTE b_request,
    WORD w_value,
    WORD w_index,
    WORD w_length
) {
    if (out == NULL) {
        return USB_ERR_INVALID;
    }
    if (out_len < USB_LEN_SETUP) {
        return USB_ERR_BUF_SMALL;
    }
    out[0] = bm_request_type;
    out[1] = b_request;
    wr_le16(out + 2, w_value);
    wr_le16(out + 4, w_index);
    wr_le16(out + 6, w_length);
    return (LONG)USB_LEN_SETUP;
}

WASM_EXPORT LONG usb_setup_encode_fields(
    BYTE *out,
    DWORD out_len,
    BYTE dir,
    BYTE req_type,
    BYTE recipient,
    BYTE b_request,
    WORD w_value,
    WORD w_index,
    WORD w_length
) {
    BYTE bm = usb_setup_make_bm_request_type(dir, req_type, recipient);
    return usb_setup_encode(out, out_len, bm, b_request, w_value, w_index, w_length);
}

WASM_EXPORT LONG usb_setup_decode(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_SETUP) {
        return USB_ERR_TRUNCATED;
    }
    g_setup.bm_request_type = buf[0];
    g_setup.dir             = (BYTE)((buf[0] >> 7) & 0x01u);
    g_setup.req_type        = (BYTE)((buf[0] >> 5) & 0x03u);
    g_setup.recipient       = (BYTE)(buf[0] & 0x1Fu);
    g_setup.b_request       = buf[1];
    g_setup.w_value         = rd_le16(buf + 2);
    g_setup.w_index         = rd_le16(buf + 4);
    g_setup.w_length        = rd_le16(buf + 6);
    return USB_OK;
}

WASM_EXPORT BYTE usb_setup_bm_request_type(void) { return g_setup.bm_request_type; }
WASM_EXPORT BYTE usb_setup_dir(void)             { return g_setup.dir; }
WASM_EXPORT BYTE usb_setup_type(void)            { return g_setup.req_type; }
WASM_EXPORT BYTE usb_setup_recipient(void)       { return g_setup.recipient; }
WASM_EXPORT BYTE usb_setup_b_request(void)       { return g_setup.b_request; }
WASM_EXPORT WORD usb_setup_w_value(void)         { return g_setup.w_value; }
WASM_EXPORT BYTE usb_setup_w_value_hi(void)      { return (BYTE)((g_setup.w_value >> 8) & 0xFFu); }
WASM_EXPORT BYTE usb_setup_w_value_lo(void)      { return (BYTE)(g_setup.w_value & 0xFFu); }
WASM_EXPORT WORD usb_setup_w_index(void)         { return g_setup.w_index; }
WASM_EXPORT WORD usb_setup_w_length(void)        { return g_setup.w_length; }

WASM_EXPORT BYTE usb_setup_is_std_get_desc(void) {
    if (g_setup.dir == USB_DIR_IN
        && g_setup.req_type == USB_REQ_TYPE_STANDARD
        && (g_setup.recipient == USB_RECIP_DEVICE || g_setup.recipient == USB_RECIP_INTERFACE)
        && g_setup.b_request == USB_REQ_GET_DESCRIPTOR) {
        return 1u;
    }
    return 0u;
}

/* ---- Descriptor stream walker ---- */

WASM_EXPORT LONG usb_desc_walk_init(const BYTE *buf, DWORD len) {
    if (buf == NULL && len != 0u) {
        return USB_ERR_INVALID;
    }
    g_walk.base     = buf;
    g_walk.len      = len;
    g_walk.pos      = 0u;
    g_walk.cur_off  = 0u;
    g_walk.cur_len  = 0u;
    g_walk.cur_type = 0u;
    g_walk.count    = 0u;
    g_walk.active   = 1u;
    return USB_OK;
}

WASM_EXPORT void usb_desc_walk_reset(void) {
    g_walk.pos      = 0u;
    g_walk.cur_off  = 0u;
    g_walk.cur_len  = 0u;
    g_walk.cur_type = 0u;
    g_walk.count    = 0u;
}

WASM_EXPORT LONG usb_desc_walk_next(void) {
    DWORD dlen;
    BYTE dtype;
    if (!g_walk.active || g_walk.base == NULL) {
        return USB_ERR_INVALID;
    }
    if (g_walk.pos >= g_walk.len) {
        return USB_ERR_END;
    }
    if (g_walk.len - g_walk.pos < 2u) {
        return USB_ERR_TRUNCATED;
    }
    dlen  = (DWORD)g_walk.base[g_walk.pos];
    dtype = g_walk.base[g_walk.pos + 1u];
    if (dlen < 2u) {
        return USB_ERR_BAD_LENGTH;
    }
    if (dlen > g_walk.len - g_walk.pos) {
        return USB_ERR_TRUNCATED;
    }
    g_walk.cur_off  = g_walk.pos;
    g_walk.cur_len  = dlen;
    g_walk.cur_type = dtype;
    g_walk.pos     += dlen;
    g_walk.count   += 1u;
    return (LONG)dtype;
}

WASM_EXPORT LONG usb_desc_find_next(BYTE target_type) {
    LONG rc;
    for (;;) {
        rc = usb_desc_walk_next();
        if (rc < 0) {
            return rc;
        }
        if ((BYTE)rc == target_type) {
            return rc;
        }
    }
}

WASM_EXPORT LONG usb_desc_count_type(const BYTE *buf, DWORD len, BYTE target_type) {
    DWORD pos = 0u;
    DWORD hits = 0u;
    if (buf == NULL && len != 0u) {
        return USB_ERR_INVALID;
    }
    while (pos < len) {
        DWORD dlen;
        if (len - pos < 2u) {
            return USB_ERR_TRUNCATED;
        }
        dlen = (DWORD)buf[pos];
        if (dlen < 2u) {
            return USB_ERR_BAD_LENGTH;
        }
        if (dlen > len - pos) {
            return USB_ERR_TRUNCATED;
        }
        if (buf[pos + 1u] == target_type) {
            hits += 1u;
        }
        pos += dlen;
    }
    return (LONG)hits;
}

WASM_EXPORT DWORD usb_desc_walk_pos(void)        { return g_walk.pos; }
WASM_EXPORT DWORD usb_desc_walk_remaining(void)  { return (g_walk.pos <= g_walk.len) ? (g_walk.len - g_walk.pos) : 0u; }
WASM_EXPORT DWORD usb_desc_walk_count(void)      { return g_walk.count; }
WASM_EXPORT DWORD usb_desc_walk_cur_offset(void) { return g_walk.cur_off; }
WASM_EXPORT DWORD usb_desc_walk_cur_len(void)    { return g_walk.cur_len; }
WASM_EXPORT BYTE  usb_desc_walk_cur_type(void)   { return g_walk.cur_type; }

WASM_EXPORT const BYTE *usb_desc_walk_cur_ptr(void) {
    if (!g_walk.active || g_walk.base == NULL || g_walk.cur_len == 0u) {
        return NULL;
    }
    return g_walk.base + g_walk.cur_off;
}

/* ---- Device descriptor (18 B, type 0x01) ---- */

WASM_EXPORT LONG usb_parse_device(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_DEVICE) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[0] < USB_LEN_DEVICE) {
        return USB_ERR_BAD_LENGTH;
    }
    if (buf[0] > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_DEVICE) {
        return USB_ERR_BAD_TYPE;
    }
    g_dev.b_length             = buf[0];
    g_dev.b_descriptor_type    = buf[1];
    g_dev.bcd_usb              = rd_le16(buf + 2);
    g_dev.b_device_class       = buf[4];
    g_dev.b_device_subclass    = buf[5];
    g_dev.b_device_protocol    = buf[6];
    g_dev.b_max_packet_size0   = buf[7];
    g_dev.id_vendor            = rd_le16(buf + 8);
    g_dev.id_product           = rd_le16(buf + 10);
    g_dev.bcd_device           = rd_le16(buf + 12);
    g_dev.i_manufacturer       = buf[14];
    g_dev.i_product            = buf[15];
    g_dev.i_serial_number      = buf[16];
    g_dev.b_num_configurations = buf[17];
    return USB_OK;
}

WASM_EXPORT LONG usb_encode_device(
    BYTE *out,
    DWORD out_len,
    WORD bcd_usb,
    BYTE dev_class,
    BYTE dev_subclass,
    BYTE dev_protocol,
    BYTE max_pkt0,
    WORD vendor_id,
    WORD product_id,
    WORD bcd_device,
    BYTE i_mfg,
    BYTE i_prod,
    BYTE i_serial,
    BYTE num_cfgs
) {
    if (out == NULL) {
        return USB_ERR_INVALID;
    }
    if (out_len < USB_LEN_DEVICE) {
        return USB_ERR_BUF_SMALL;
    }
    out[0] = (BYTE)USB_LEN_DEVICE;
    out[1] = (BYTE)USB_DESC_DEVICE;
    wr_le16(out + 2, bcd_usb);
    out[4] = dev_class;
    out[5] = dev_subclass;
    out[6] = dev_protocol;
    out[7] = max_pkt0;
    wr_le16(out + 8, vendor_id);
    wr_le16(out + 10, product_id);
    wr_le16(out + 12, bcd_device);
    out[14] = i_mfg;
    out[15] = i_prod;
    out[16] = i_serial;
    out[17] = num_cfgs;
    return (LONG)USB_LEN_DEVICE;
}

WASM_EXPORT BYTE usb_dev_length(void)             { return g_dev.b_length; }
WASM_EXPORT BYTE usb_dev_type(void)               { return g_dev.b_descriptor_type; }
WASM_EXPORT WORD usb_dev_bcd_usb(void)            { return g_dev.bcd_usb; }
WASM_EXPORT BYTE usb_dev_class(void)              { return g_dev.b_device_class; }
WASM_EXPORT BYTE usb_dev_subclass(void)           { return g_dev.b_device_subclass; }
WASM_EXPORT BYTE usb_dev_protocol(void)           { return g_dev.b_device_protocol; }
WASM_EXPORT BYTE usb_dev_max_packet_size0(void)   { return g_dev.b_max_packet_size0; }
WASM_EXPORT WORD usb_dev_vendor_id(void)          { return g_dev.id_vendor; }
WASM_EXPORT WORD usb_dev_product_id(void)         { return g_dev.id_product; }
WASM_EXPORT WORD usb_dev_bcd_device(void)         { return g_dev.bcd_device; }
WASM_EXPORT BYTE usb_dev_i_manufacturer(void)     { return g_dev.i_manufacturer; }
WASM_EXPORT BYTE usb_dev_i_product(void)          { return g_dev.i_product; }
WASM_EXPORT BYTE usb_dev_i_serial_number(void)    { return g_dev.i_serial_number; }
WASM_EXPORT BYTE usb_dev_num_configurations(void) { return g_dev.b_num_configurations; }

/* ---- Configuration descriptor (9 B, type 0x02) ---- */

WASM_EXPORT LONG usb_parse_config(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_CONFIG) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[0] < USB_LEN_CONFIG) {
        return USB_ERR_BAD_LENGTH;
    }
    if (buf[0] > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_CONFIGURATION && buf[1] != USB_DESC_OTHER_SPEED_CFG) {
        return USB_ERR_BAD_TYPE;
    }
    g_cfg.b_length              = buf[0];
    g_cfg.b_descriptor_type     = buf[1];
    g_cfg.w_total_length        = rd_le16(buf + 2);
    g_cfg.b_num_interfaces      = buf[4];
    g_cfg.b_configuration_value = buf[5];
    g_cfg.i_configuration       = buf[6];
    g_cfg.bm_attributes         = buf[7];
    g_cfg.b_max_power           = buf[8];
    return USB_OK;
}

WASM_EXPORT BYTE  usb_cfg_length(void)           { return g_cfg.b_length; }
WASM_EXPORT BYTE  usb_cfg_type(void)             { return g_cfg.b_descriptor_type; }
WASM_EXPORT WORD  usb_cfg_total_length(void)     { return g_cfg.w_total_length; }
WASM_EXPORT BYTE  usb_cfg_num_interfaces(void)   { return g_cfg.b_num_interfaces; }
WASM_EXPORT BYTE  usb_cfg_value(void)            { return g_cfg.b_configuration_value; }
WASM_EXPORT BYTE  usb_cfg_i_configuration(void)  { return g_cfg.i_configuration; }
WASM_EXPORT BYTE  usb_cfg_attributes(void)       { return g_cfg.bm_attributes; }
WASM_EXPORT BYTE  usb_cfg_is_self_powered(void)  { return (BYTE)((g_cfg.bm_attributes >> 6) & 0x01u); }
WASM_EXPORT BYTE  usb_cfg_remote_wakeup(void)    { return (BYTE)((g_cfg.bm_attributes >> 5) & 0x01u); }
WASM_EXPORT BYTE  usb_cfg_max_power_raw(void)    { return g_cfg.b_max_power; }
WASM_EXPORT DWORD usb_cfg_max_power_ma(void)     { return (DWORD)g_cfg.b_max_power * 2u; }
WASM_EXPORT DWORD usb_cfg_max_power_ma_ss(void)  { return (DWORD)g_cfg.b_max_power * 8u; }

WASM_EXPORT LONG usb_cfg_validate_chain(const BYTE *buf, DWORD len) {
    LONG rc;
    DWORD total;
    DWORD pos = 0u;
    usb_zero((BYTE *)&g_chain, (DWORD)sizeof(g_chain));
    rc = usb_parse_config(buf, len);
    if (rc != USB_OK) {
        return rc;
    }
    total = (DWORD)g_cfg.w_total_length;
    if (total < (DWORD)g_cfg.b_length) {
        return USB_ERR_BAD_LENGTH;
    }
    if (total > len) {
        return USB_ERR_TRUNCATED;
    }
    while (pos < total) {
        DWORD dlen;
        BYTE dtype;
        if (total - pos < 2u) {
            return USB_ERR_TRUNCATED;
        }
        dlen  = (DWORD)buf[pos];
        dtype = buf[pos + 1u];
        if (dlen < 2u) {
            return USB_ERR_BAD_LENGTH;
        }
        if (dlen > total - pos) {
            return USB_ERR_TRUNCATED;
        }
        if (dtype == USB_DESC_INTERFACE) {
            if (dlen < USB_LEN_INTERFACE) {
                return USB_ERR_BAD_LENGTH;
            }
            g_chain.interfaces += 1u;
        } else if (dtype == USB_DESC_ENDPOINT) {
            if (dlen < USB_LEN_ENDPOINT) {
                return USB_ERR_BAD_LENGTH;
            }
            g_chain.endpoints += 1u;
        } else if (dtype == USB_DESC_HID) {
            if (dlen < USB_LEN_HID_MIN) {
                return USB_ERR_BAD_LENGTH;
            }
            g_chain.hid_descs += 1u;
        } else if (dtype == USB_DESC_SS_EP_COMPANION) {
            if (dlen < USB_LEN_SS_EP_COMP) {
                return USB_ERR_BAD_LENGTH;
            }
            g_chain.ss_companions += 1u;
        }
        g_chain.total_descs += 1u;
        pos += dlen;
    }
    return (LONG)g_chain.total_descs;
}

WASM_EXPORT DWORD usb_cfg_chain_interfaces(void)    { return g_chain.interfaces; }
WASM_EXPORT DWORD usb_cfg_chain_endpoints(void)     { return g_chain.endpoints; }
WASM_EXPORT DWORD usb_cfg_chain_hid_descs(void)     { return g_chain.hid_descs; }
WASM_EXPORT DWORD usb_cfg_chain_ss_companions(void) { return g_chain.ss_companions; }
WASM_EXPORT DWORD usb_cfg_chain_total_descs(void)   { return g_chain.total_descs; }

/* ---- Interface descriptor (9 B, type 0x04) ---- */

WASM_EXPORT LONG usb_parse_interface(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_INTERFACE) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[0] < USB_LEN_INTERFACE) {
        return USB_ERR_BAD_LENGTH;
    }
    if (buf[0] > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_INTERFACE) {
        return USB_ERR_BAD_TYPE;
    }
    g_if.b_length             = buf[0];
    g_if.b_descriptor_type    = buf[1];
    g_if.b_interface_number   = buf[2];
    g_if.b_alternate_setting  = buf[3];
    g_if.b_num_endpoints      = buf[4];
    g_if.b_interface_class    = buf[5];
    g_if.b_interface_subclass = buf[6];
    g_if.b_interface_protocol = buf[7];
    g_if.i_interface          = buf[8];
    return USB_OK;
}

WASM_EXPORT BYTE usb_if_length(void)            { return g_if.b_length; }
WASM_EXPORT BYTE usb_if_type(void)              { return g_if.b_descriptor_type; }
WASM_EXPORT BYTE usb_if_number(void)            { return g_if.b_interface_number; }
WASM_EXPORT BYTE usb_if_alternate_setting(void) { return g_if.b_alternate_setting; }
WASM_EXPORT BYTE usb_if_num_endpoints(void)     { return g_if.b_num_endpoints; }
WASM_EXPORT BYTE usb_if_class(void)             { return g_if.b_interface_class; }
WASM_EXPORT BYTE usb_if_subclass(void)          { return g_if.b_interface_subclass; }
WASM_EXPORT BYTE usb_if_protocol(void)          { return g_if.b_interface_protocol; }
WASM_EXPORT BYTE usb_if_i_interface(void)       { return g_if.i_interface; }

/* ---- Endpoint descriptor (7 B, type 0x05) ---- */

WASM_EXPORT LONG usb_parse_endpoint(const BYTE *buf, DWORD len) {
    WORD w_max;
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_ENDPOINT) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[0] < USB_LEN_ENDPOINT) {
        return USB_ERR_BAD_LENGTH;
    }
    if (buf[0] > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_ENDPOINT) {
        return USB_ERR_BAD_TYPE;
    }
    w_max = rd_le16(buf + 4);
    g_ep.b_length           = buf[0];
    g_ep.b_descriptor_type  = buf[1];
    g_ep.b_endpoint_address = buf[2];
    g_ep.ep_number          = (BYTE)(buf[2] & 0x0Fu);
    g_ep.ep_dir             = (BYTE)((buf[2] >> 7) & 0x01u);
    g_ep.bm_attributes      = buf[3];
    g_ep.transfer_type      = (BYTE)(buf[3] & 0x03u);
    g_ep.sync_type          = (BYTE)((buf[3] >> 2) & 0x03u);
    g_ep.usage_type         = (BYTE)((buf[3] >> 4) & 0x03u);
    g_ep.w_max_packet_size  = w_max;
    g_ep.max_packet_size    = (WORD)(w_max & 0x07FFu);
    g_ep.additional_tx      = (BYTE)((w_max >> 11) & 0x03u);
    g_ep.b_interval         = buf[6];
    return USB_OK;
}

WASM_EXPORT BYTE usb_ep_length(void)              { return g_ep.b_length; }
WASM_EXPORT BYTE usb_ep_type(void)                { return g_ep.b_descriptor_type; }
WASM_EXPORT BYTE usb_ep_address(void)             { return g_ep.b_endpoint_address; }
WASM_EXPORT BYTE usb_ep_number(void)              { return g_ep.ep_number; }
WASM_EXPORT BYTE usb_ep_dir(void)                 { return g_ep.ep_dir; }
WASM_EXPORT BYTE usb_ep_is_in(void)               { return g_ep.ep_dir; }
WASM_EXPORT BYTE usb_ep_attributes(void)          { return g_ep.bm_attributes; }
WASM_EXPORT BYTE usb_ep_transfer_type(void)       { return g_ep.transfer_type; }
WASM_EXPORT BYTE usb_ep_sync_type(void)           { return g_ep.sync_type; }
WASM_EXPORT BYTE usb_ep_usage_type(void)          { return g_ep.usage_type; }
WASM_EXPORT WORD usb_ep_max_packet_size_raw(void) { return g_ep.w_max_packet_size; }
WASM_EXPORT WORD usb_ep_max_packet_size(void)     { return g_ep.max_packet_size; }
WASM_EXPORT BYTE usb_ep_additional_tx(void)       { return g_ep.additional_tx; }
WASM_EXPORT BYTE usb_ep_interval(void)            { return g_ep.b_interval; }

/* ---- SuperSpeed Endpoint Companion descriptor (6 B, type 0x30) ---- */

WASM_EXPORT LONG usb_parse_ss_ep_companion(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_SS_EP_COMP) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[0] < USB_LEN_SS_EP_COMP) {
        return USB_ERR_BAD_LENGTH;
    }
    if (buf[0] > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_SS_EP_COMPANION) {
        return USB_ERR_BAD_TYPE;
    }
    g_ssep.b_length             = buf[0];
    g_ssep.b_descriptor_type    = buf[1];
    g_ssep.b_max_burst          = buf[2];
    g_ssep.bm_attributes        = buf[3];
    g_ssep.w_bytes_per_interval = rd_le16(buf + 4);
    return USB_OK;
}

WASM_EXPORT BYTE  usb_ssep_length(void)             { return g_ssep.b_length; }
WASM_EXPORT BYTE  usb_ssep_type(void)               { return g_ssep.b_descriptor_type; }
WASM_EXPORT BYTE  usb_ssep_max_burst(void)          { return g_ssep.b_max_burst; }
WASM_EXPORT BYTE  usb_ssep_attributes(void)         { return g_ssep.bm_attributes; }
WASM_EXPORT DWORD usb_ssep_max_streams(void) {
    DWORD exp = (DWORD)(g_ssep.bm_attributes & 0x1Fu);
    if (exp == 0u) {
        return 0u;
    }
    return 1u << exp;
}
WASM_EXPORT BYTE  usb_ssep_mult(void)               { return (BYTE)(g_ssep.bm_attributes & 0x03u); }
WASM_EXPORT BYTE  usb_ssep_ssp_iso_companion(void)  { return (BYTE)((g_ssep.bm_attributes >> 7) & 0x01u); }
WASM_EXPORT WORD  usb_ssep_bytes_per_interval(void) { return g_ssep.w_bytes_per_interval; }

/* ---- String descriptor (type 0x03, UTF-16LE -> UTF-8) ---- */

WASM_EXPORT LONG usb_utf16le_to_utf8(
    const BYTE *src,
    DWORD byte_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD in_pos = 0u;
    DWORD out_pos = 0u;
    if ((src == NULL && byte_len != 0u) || (out == NULL && out_cap != 0u)) {
        return USB_ERR_INVALID;
    }
    if ((byte_len & 1u) != 0u) {
        return USB_ERR_BAD_LENGTH;
    }
    while (in_pos < byte_len) {
        DWORD cp;
        WORD w1 = rd_le16(src + in_pos);
        in_pos += 2u;

        if (w1 >= 0xD800u && w1 <= 0xDBFFu) {
            /* High surrogate: pair with following low surrogate if valid. */
            if (in_pos + 2u <= byte_len) {
                WORD w2 = rd_le16(src + in_pos);
                if (w2 >= 0xDC00u && w2 <= 0xDFFFu) {
                    in_pos += 2u;
                    cp = 0x10000u
                       + (((DWORD)(w1 - 0xD800u)) << 10)
                       + (DWORD)(w2 - 0xDC00u);
                } else {
                    cp = 0xFFFDu;
                }
            } else {
                cp = 0xFFFDu;
            }
        } else if (w1 >= 0xDC00u && w1 <= 0xDFFFu) {
            /* Unpaired low surrogate. */
            cp = 0xFFFDu;
        } else {
            cp = (DWORD)w1;
        }

        if (cp <= 0x7Fu) {
            if (out_pos + 1u > out_cap) {
                return USB_ERR_BUF_SMALL;
            }
            out[out_pos++] = (BYTE)cp;
        } else if (cp <= 0x7FFu) {
            if (out_pos + 2u > out_cap) {
                return USB_ERR_BUF_SMALL;
            }
            out[out_pos++] = (BYTE)(0xC0u | (cp >> 6));
            out[out_pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else if (cp <= 0xFFFFu) {
            if (out_pos + 3u > out_cap) {
                return USB_ERR_BUF_SMALL;
            }
            out[out_pos++] = (BYTE)(0xE0u | (cp >> 12));
            out[out_pos++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            out[out_pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else {
            if (out_pos + 4u > out_cap) {
                return USB_ERR_BUF_SMALL;
            }
            out[out_pos++] = (BYTE)(0xF0u | (cp >> 18));
            out[out_pos++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
            out[out_pos++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            out[out_pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
    }
    if (out_pos < out_cap) {
        out[out_pos] = 0u;
    }
    return (LONG)out_pos;
}

WASM_EXPORT LONG usb_parse_string_utf8(
    const BYTE *buf,
    DWORD len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD dlen;
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < 2u) {
        return USB_ERR_TRUNCATED;
    }
    dlen = (DWORD)buf[0];
    if (dlen < 2u || (dlen & 1u) != 0u) {
        return USB_ERR_BAD_LENGTH;
    }
    if (dlen > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_STRING) {
        return USB_ERR_BAD_TYPE;
    }
    return usb_utf16le_to_utf8(buf + 2, dlen - 2u, out, out_cap);
}

WASM_EXPORT LONG usb_parse_langids(
    const BYTE *buf,
    DWORD len,
    WORD *out_ids,
    DWORD max_ids
) {
    DWORD dlen;
    DWORD count;
    DWORD i;
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < 2u) {
        return USB_ERR_TRUNCATED;
    }
    dlen = (DWORD)buf[0];
    if (dlen < 2u || (dlen & 1u) != 0u) {
        return USB_ERR_BAD_LENGTH;
    }
    if (dlen > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_STRING) {
        return USB_ERR_BAD_TYPE;
    }
    count = (dlen - 2u) / 2u;
    if (out_ids != NULL) {
        DWORD limit = (count < max_ids) ? count : max_ids;
        for (i = 0u; i < limit; i++) {
            out_ids[i] = rd_le16(buf + 2u + i * 2u);
        }
    }
    return (LONG)count;
}

/* ---- HID Descriptor (type 0x21) ---- */

WASM_EXPORT LONG usb_parse_hid(const BYTE *buf, DWORD len) {
    DWORD dlen;
    DWORD num_descs;
    DWORD need;
    DWORD i;
    if (buf == NULL) {
        return USB_ERR_INVALID;
    }
    if (len < USB_LEN_HID_HDR) {
        return USB_ERR_TRUNCATED;
    }
    dlen = (DWORD)buf[0];
    if (dlen < USB_LEN_HID_MIN) {
        return USB_ERR_BAD_LENGTH;
    }
    if (dlen > len) {
        return USB_ERR_TRUNCATED;
    }
    if (buf[1] != USB_DESC_HID) {
        return USB_ERR_BAD_TYPE;
    }
    num_descs = (DWORD)buf[5];
    if (num_descs == 0u) {
        return USB_ERR_BAD_LENGTH;
    }
    need = USB_LEN_HID_HDR + num_descs * USB_LEN_HID_CLASS_ENTRY;
    if (need > dlen) {
        return USB_ERR_TRUNCATED;
    }
    usb_zero((BYTE *)&g_hid, (DWORD)sizeof(g_hid));
    g_hid.b_length          = buf[0];
    g_hid.b_descriptor_type = buf[1];
    g_hid.bcd_hid           = rd_le16(buf + 2);
    g_hid.b_country_code    = buf[4];
    g_hid.b_num_descriptors = buf[5];
    if (num_descs > USB_HID_MAX_CLASS_DESCS) {
        num_descs = USB_HID_MAX_CLASS_DESCS;
    }
    for (i = 0u; i < num_descs; i++) {
        DWORD off = USB_LEN_HID_HDR + i * USB_LEN_HID_CLASS_ENTRY;
        g_hid.class_desc_type[i] = buf[off];
        g_hid.class_desc_len[i]  = rd_le16(buf + off + 1u);
    }
    return USB_OK;
}

WASM_EXPORT BYTE usb_hid_length(void)          { return g_hid.b_length; }
WASM_EXPORT BYTE usb_hid_type(void)            { return g_hid.b_descriptor_type; }
WASM_EXPORT WORD usb_hid_bcd_hid(void)         { return g_hid.bcd_hid; }
WASM_EXPORT BYTE usb_hid_country_code(void)    { return g_hid.b_country_code; }
WASM_EXPORT BYTE usb_hid_num_descriptors(void) { return g_hid.b_num_descriptors; }

WASM_EXPORT LONG usb_hid_class_desc_type(DWORD idx) {
    if (idx >= (DWORD)g_hid.b_num_descriptors || idx >= USB_HID_MAX_CLASS_DESCS) {
        return USB_ERR_BAD_INDEX;
    }
    return (LONG)g_hid.class_desc_type[idx];
}

WASM_EXPORT LONG usb_hid_class_desc_length(DWORD idx) {
    if (idx >= (DWORD)g_hid.b_num_descriptors || idx >= USB_HID_MAX_CLASS_DESCS) {
        return USB_ERR_BAD_INDEX;
    }
    return (LONG)g_hid.class_desc_len[idx];
}

WASM_EXPORT LONG usb_hid_report_desc_length(void) {
    DWORD i;
    DWORD count = (DWORD)g_hid.b_num_descriptors;
    if (count > USB_HID_MAX_CLASS_DESCS) {
        count = USB_HID_MAX_CLASS_DESCS;
    }
    for (i = 0u; i < count; i++) {
        if (g_hid.class_desc_type[i] == USB_DESC_HID_REPORT) {
            return (LONG)g_hid.class_desc_len[i];
        }
    }
    return USB_ERR_NOT_FOUND;
}

/* ---- HID Report Descriptor short-item (and long-item skip) walker ---- */

WASM_EXPORT LONG hid_rpt_walk_init(const BYTE *buf, DWORD len) {
    if (buf == NULL && len != 0u) {
        return USB_ERR_INVALID;
    }
    usb_zero((BYTE *)&g_hid_walk, (DWORD)sizeof(g_hid_walk));
    g_hid_walk.base   = buf;
    g_hid_walk.len    = len;
    g_hid_walk.active = 1u;
    return USB_OK;
}

WASM_EXPORT void hid_rpt_walk_reset(void) {
    g_hid_walk.pos            = 0u;
    g_hid_walk.item_off       = 0u;
    g_hid_walk.item_total_len = 0u;
    g_hid_walk.item_data_ptr  = NULL;
    g_hid_walk.item_data_size = 0u;
    g_hid_walk.item_prefix    = 0u;
    g_hid_walk.item_is_long   = 0u;
    g_hid_walk.item_type      = 0u;
    g_hid_walk.item_tag       = 0u;
    g_hid_walk.item_uvalue    = 0u;
    g_hid_walk.item_svalue    = 0;
    g_hid_walk.item_count     = 0u;
}

WASM_EXPORT LONG hid_rpt_walk_next(void) {
    BYTE prefix;
    DWORD off;
    DWORD rem;
    if (!g_hid_walk.active || g_hid_walk.base == NULL) {
        return USB_ERR_INVALID;
    }
    if (g_hid_walk.pos >= g_hid_walk.len) {
        return USB_ERR_END;
    }
    off = g_hid_walk.pos;
    rem = g_hid_walk.len - off;
    prefix = g_hid_walk.base[off];

    if (prefix == HID_LONG_ITEM_PREFIX) {
        DWORD dsz;
        DWORD total;
        if (rem < 3u) {
            return USB_ERR_TRUNCATED;
        }
        dsz = (DWORD)g_hid_walk.base[off + 1u];
        total = 3u + dsz;
        if (total > rem) {
            return USB_ERR_TRUNCATED;
        }
        g_hid_walk.item_off       = off;
        g_hid_walk.item_total_len = total;
        g_hid_walk.item_data_ptr  = g_hid_walk.base + off + 3u;
        g_hid_walk.item_data_size = dsz;
        g_hid_walk.item_prefix    = prefix;
        g_hid_walk.item_is_long   = 1u;
        g_hid_walk.item_type      = HID_ITEM_TYPE_RESERVED;
        g_hid_walk.item_tag       = g_hid_walk.base[off + 2u];
        g_hid_walk.item_uvalue    = 0u;
        g_hid_walk.item_svalue    = 0;
        g_hid_walk.pos           += total;
        g_hid_walk.item_count    += 1u;
        return USB_OK;
    }

    {
        BYTE size_code = (BYTE)(prefix & 0x03u);
        DWORD dsz = (size_code == 3u) ? 4u : (DWORD)size_code;
        DWORD total = 1u + dsz;
        DWORD uval = 0u;
        LONG sval = 0;
        const BYTE *dp;
        if (total > rem) {
            return USB_ERR_TRUNCATED;
        }
        dp = g_hid_walk.base + off + 1u;
        if (dsz == 1u) {
            uval = (DWORD)dp[0];
            sval = (LONG)(int8_t)dp[0];
        } else if (dsz == 2u) {
            WORD w = rd_le16(dp);
            uval = (DWORD)w;
            sval = (LONG)(int16_t)w;
        } else if (dsz == 4u) {
            uval = rd_le32(dp);
            sval = (LONG)uval;
        }
        g_hid_walk.item_off       = off;
        g_hid_walk.item_total_len = total;
        g_hid_walk.item_data_ptr  = (dsz > 0u) ? dp : NULL;
        g_hid_walk.item_data_size = dsz;
        g_hid_walk.item_prefix    = prefix;
        g_hid_walk.item_is_long   = 0u;
        g_hid_walk.item_type      = (BYTE)((prefix >> 2) & 0x03u);
        g_hid_walk.item_tag       = (BYTE)((prefix >> 4) & 0x0Fu);
        g_hid_walk.item_uvalue    = uval;
        g_hid_walk.item_svalue    = sval;
        g_hid_walk.pos           += total;
        g_hid_walk.item_count    += 1u;
        return USB_OK;
    }
}

WASM_EXPORT DWORD hid_rpt_item_offset(void)    { return g_hid_walk.item_off; }
WASM_EXPORT DWORD hid_rpt_item_total_len(void) { return g_hid_walk.item_total_len; }
WASM_EXPORT BYTE  hid_rpt_item_is_long(void)   { return g_hid_walk.item_is_long; }
WASM_EXPORT BYTE  hid_rpt_item_prefix(void)    { return g_hid_walk.item_prefix; }
WASM_EXPORT DWORD hid_rpt_item_data_size(void) { return g_hid_walk.item_data_size; }
WASM_EXPORT BYTE  hid_rpt_item_type(void)      { return g_hid_walk.item_type; }
WASM_EXPORT BYTE  hid_rpt_item_tag(void)       { return g_hid_walk.item_tag; }
WASM_EXPORT DWORD hid_rpt_item_uvalue(void)    { return g_hid_walk.item_uvalue; }
WASM_EXPORT LONG  hid_rpt_item_svalue(void)    { return g_hid_walk.item_svalue; }
WASM_EXPORT DWORD hid_rpt_item_count(void)     { return g_hid_walk.item_count; }

WASM_EXPORT const BYTE *hid_rpt_item_data_ptr(void) {
    return g_hid_walk.item_data_ptr;
}

WASM_EXPORT LONG hid_rpt_analyze(const BYTE *buf, DWORD len) {
    DWORD pos = 0u;
    DWORD depth = 0u;
    BYTE saw_usage_page = 0u;
    if (buf == NULL && len != 0u) {
        return USB_ERR_INVALID;
    }
    usb_zero((BYTE *)&g_hid_stats, (DWORD)sizeof(g_hid_stats));

    while (pos < len) {
        BYTE prefix = buf[pos];
        DWORD rem = len - pos;
        if (prefix == HID_LONG_ITEM_PREFIX) {
            DWORD total;
            if (rem < 3u) {
                return USB_ERR_TRUNCATED;
            }
            total = 3u + (DWORD)buf[pos + 1u];
            if (total > rem) {
                return USB_ERR_TRUNCATED;
            }
            g_hid_stats.items += 1u;
            pos += total;
            continue;
        }
        {
            BYTE size_code = (BYTE)(prefix & 0x03u);
            DWORD dsz = (size_code == 3u) ? 4u : (DWORD)size_code;
            DWORD total = 1u + dsz;
            BYTE itype = (BYTE)((prefix >> 2) & 0x03u);
            BYTE itag = (BYTE)((prefix >> 4) & 0x0Fu);
            DWORD uval = 0u;
            if (total > rem) {
                return USB_ERR_TRUNCATED;
            }
            if (dsz == 1u) {
                uval = (DWORD)buf[pos + 1u];
            } else if (dsz == 2u) {
                uval = (DWORD)rd_le16(buf + pos + 1u);
            } else if (dsz == 4u) {
                uval = rd_le32(buf + pos + 1u);
            }
            g_hid_stats.items += 1u;
            if (itype == HID_ITEM_TYPE_MAIN) {
                g_hid_stats.main_items += 1u;
                if (itag == HID_MAIN_TAG_INPUT) {
                    g_hid_stats.inputs += 1u;
                } else if (itag == HID_MAIN_TAG_OUTPUT) {
                    g_hid_stats.outputs += 1u;
                } else if (itag == HID_MAIN_TAG_FEATURE) {
                    g_hid_stats.features += 1u;
                } else if (itag == HID_MAIN_TAG_COLLECTION) {
                    g_hid_stats.collections += 1u;
                    depth += 1u;
                    if (depth > g_hid_stats.max_depth) {
                        g_hid_stats.max_depth = depth;
                    }
                } else if (itag == HID_MAIN_TAG_END_COLLECTION) {
                    if (depth == 0u) {
                        return USB_ERR_UNBALANCED;
                    }
                    depth -= 1u;
                }
            } else if (itype == HID_ITEM_TYPE_GLOBAL) {
                g_hid_stats.global_items += 1u;
                if (itag == HID_GLOBAL_TAG_USAGE_PAGE && !saw_usage_page) {
                    g_hid_stats.first_usage_page = uval;
                    saw_usage_page = 1u;
                } else if (itag == HID_GLOBAL_TAG_REPORT_ID) {
                    g_hid_stats.has_report_id = 1u;
                }
            } else if (itype == HID_ITEM_TYPE_LOCAL) {
                g_hid_stats.local_items += 1u;
            }
            pos += total;
        }
    }
    if (depth != 0u) {
        return USB_ERR_UNBALANCED;
    }
    return USB_OK;
}

WASM_EXPORT DWORD hid_rpt_stat_items(void)            { return g_hid_stats.items; }
WASM_EXPORT DWORD hid_rpt_stat_main(void)             { return g_hid_stats.main_items; }
WASM_EXPORT DWORD hid_rpt_stat_global(void)           { return g_hid_stats.global_items; }
WASM_EXPORT DWORD hid_rpt_stat_local(void)            { return g_hid_stats.local_items; }
WASM_EXPORT DWORD hid_rpt_stat_inputs(void)           { return g_hid_stats.inputs; }
WASM_EXPORT DWORD hid_rpt_stat_outputs(void)          { return g_hid_stats.outputs; }
WASM_EXPORT DWORD hid_rpt_stat_features(void)         { return g_hid_stats.features; }
WASM_EXPORT DWORD hid_rpt_stat_collections(void)      { return g_hid_stats.collections; }
WASM_EXPORT DWORD hid_rpt_stat_max_depth(void)        { return g_hid_stats.max_depth; }
WASM_EXPORT BYTE  hid_rpt_stat_has_report_id(void)    { return g_hid_stats.has_report_id; }
WASM_EXPORT DWORD hid_rpt_stat_first_usage_page(void) { return g_hid_stats.first_usage_page; }
