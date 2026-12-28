/*
 * Standalone freestanding wasm32 Intel High Definition Audio (HDA) 1.0a codec.
 *
 * Specifications & origins:
 *   - Intel High Definition Audio Specification, Revision 1.0a (June 17, 2010):
 *       Section 3.3.41  CORB (Command Output Ring Buffer) 32-bit verb format
 *       Section 3.3.42  RIRB (Response Input Ring Buffer) 64-bit entry format
 *       Section 3.6.3   Buffer Descriptor List (BDL) 16-byte entry format
 *       Section 3.7.1   Stream Descriptor Format (SD_FMT) 16-bit register
 *       Section 4.4.1   Command Verb Format (12-bit/8-bit and 4-bit/16-bit)
 *       Section 4.4.2   Response Format (solicited and unsolicited)
 *       Section 7.3.1   Control Verbs (GET_PARAM 0xF00, Amp Gain/Mute, etc.)
 *       Section 7.3.4   Parameter IDs (VendorId, RevId, SubNodeCount,
 *                       FuncGroupType, AudioWidgetCap, PinCap, AmpCaps)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static buffers ---- */

#define HDA_MODULE_VERSION              0x0001000Au /* HDA 1.0a */
#define HDA_SCRATCH_SIZE                1024u
#define HDA_OUT_SIZE                    1024u

static BYTE g_hda_scratch[HDA_SCRATCH_SIZE];
static BYTE g_hda_out[HDA_OUT_SIZE];

/* ---- Status / error codes ---- */

#define HDA_OK                          0
#define HDA_ERR_NULL                    (-1)
#define HDA_ERR_SIZE                    (-2)
#define HDA_ERR_BAD_PARAM               (-3)
#define HDA_ERR_ALIGN                   (-4)
#define HDA_ERR_NOT_FOUND               (-5)
#define HDA_ERR_OVERFLOW                (-6)

/* ---- CORB 32-bit verb layout (Section 4.4.1) ---- */

#define HDA_CORB_ENTRY_SIZE             4u
#define HDA_CORB_CAD_SHIFT              28u
#define HDA_CORB_CAD_MASK               0x0Fu
#define HDA_CORB_INDIRECT_BIT           (1u << 27)
#define HDA_CORB_NID_SHIFT              20u
#define HDA_CORB_NID_MASK               0x7Fu
#define HDA_CORB_VERB12_SHIFT           8u
#define HDA_CORB_VERB12_MASK            0x0FFFu
#define HDA_CORB_PAYLOAD8_MASK          0xFFu
#define HDA_CORB_VERB4_SHIFT            16u
#define HDA_CORB_VERB4_MASK             0x0Fu
#define HDA_CORB_PAYLOAD16_MASK         0xFFFFu

/* ---- RIRB 64-bit response entry layout (Section 4.4.2) ---- */

#define HDA_RIRB_ENTRY_SIZE             8u
#define HDA_RIRB_EX_CAD_MASK            0x0Fu
#define HDA_RIRB_EX_UNSOL_BIT           (1u << 4)
#define HDA_RIRB_EX_RESERVED_MASK       0xFFFFFFE0u
#define HDA_RIRB_UNSOL_TAG_SHIFT        26u
#define HDA_RIRB_UNSOL_TAG_MASK         0x3Fu
#define HDA_RIRB_UNSOL_SUBTAG_MASK      0x03FFFFFFu

/* ---- Stream Descriptor Format (SD_FMT, Section 3.7.1) ---- */

#define HDA_FMT_SIZE                    2u
#define HDA_FMT_TYPE_NON_PCM_BIT        (1u << 15)
#define HDA_FMT_BASE_44K1_BIT           (1u << 14)
#define HDA_FMT_MULT_SHIFT              11u
#define HDA_FMT_MULT_MASK               0x07u
#define HDA_FMT_DIV_SHIFT               8u
#define HDA_FMT_DIV_MASK                0x07u
#define HDA_FMT_RESERVED_BIT            (1u << 7)
#define HDA_FMT_BITS_SHIFT              4u
#define HDA_FMT_BITS_MASK               0x07u
#define HDA_FMT_CHAN_MASK               0x0Fu

#define HDA_FMT_BITS_8                  0u
#define HDA_FMT_BITS_16                 1u
#define HDA_FMT_BITS_20                 2u
#define HDA_FMT_BITS_24                 3u
#define HDA_FMT_BITS_32                 4u

#define HDA_BASE_RATE_48000             48000u
#define HDA_BASE_RATE_44100             44100u

/* ---- BDL entry layout (Section 3.6.3) ---- */

#define HDA_BDL_ENTRY_SIZE              16u
#define HDA_BDL_ADDR_ALIGN              128u
#define HDA_BDL_FLAG_IOC                (1u << 0)

/* ---- Standard 12-bit verb IDs (Section 7.3.1) ---- */

#define HDA_VERB_GET_PARAM              0xF00u
#define HDA_VERB_GET_CONN_SELECT        0xF01u
#define HDA_VERB_SET_CONN_SELECT        0x701u
#define HDA_VERB_GET_CONN_LIST_ENTRY    0xF02u
#define HDA_VERB_GET_PROC_STATE         0xF03u
#define HDA_VERB_SET_PROC_STATE         0x703u
#define HDA_VERB_GET_SDI_SELECT         0xF04u
#define HDA_VERB_SET_SDI_SELECT         0x704u
#define HDA_VERB_GET_POWER_STATE        0xF05u
#define HDA_VERB_SET_POWER_STATE        0x705u
#define HDA_VERB_GET_CONV_STREAM_CHAN   0xF06u
#define HDA_VERB_SET_CONV_STREAM_CHAN   0x706u
#define HDA_VERB_GET_PIN_WIDGET_CTL     0xF07u
#define HDA_VERB_SET_PIN_WIDGET_CTL     0x707u
#define HDA_VERB_GET_UNSOL_RESPONSE     0xF08u
#define HDA_VERB_SET_UNSOL_RESPONSE     0x708u
#define HDA_VERB_GET_PIN_SENSE          0xF09u
#define HDA_VERB_EXEC_PIN_SENSE         0x709u
#define HDA_VERB_GET_EAPD_BTL_ENABLE    0xF0Cu
#define HDA_VERB_SET_EAPD_BTL_ENABLE    0x70Cu
#define HDA_VERB_GET_DIGI_CVT_1         0xF0Du
#define HDA_VERB_SET_DIGI_CVT_1         0x70Du
#define HDA_VERB_SET_DIGI_CVT_2         0x70Eu
#define HDA_VERB_GET_VOLUME_KNOB_CTL    0xF0Fu
#define HDA_VERB_SET_VOLUME_KNOB_CTL    0x70Fu
#define HDA_VERB_GET_GPIO_DATA          0xF15u
#define HDA_VERB_SET_GPIO_DATA          0x715u
#define HDA_VERB_GET_GPIO_MASK          0xF16u
#define HDA_VERB_SET_GPIO_MASK          0x716u
#define HDA_VERB_GET_GPIO_DIR           0xF17u
#define HDA_VERB_SET_GPIO_DIR           0x717u
#define HDA_VERB_GET_CONFIG_DEFAULT     0xF1Cu
#define HDA_VERB_SET_CONFIG_DEFAULT_B0  0x71Cu
#define HDA_VERB_SET_CONFIG_DEFAULT_B1  0x71Du
#define HDA_VERB_SET_CONFIG_DEFAULT_B2  0x71Eu
#define HDA_VERB_SET_CONFIG_DEFAULT_B3  0x71Fu
#define HDA_VERB_GET_SUBSYSTEM_ID       0xF20u
#define HDA_VERB_SET_SUBSYSTEM_ID_B0    0x720u
#define HDA_VERB_SET_SUBSYSTEM_ID_B1    0x721u
#define HDA_VERB_SET_SUBSYSTEM_ID_B2    0x722u
#define HDA_VERB_SET_SUBSYSTEM_ID_B3    0x723u
#define HDA_VERB_GET_CONV_CHAN_COUNT    0xF2Du
#define HDA_VERB_SET_CONV_CHAN_COUNT    0x72Du
#define HDA_VERB_CODEC_RESET            0x7FFu

/* ---- Standard 4-bit verb IDs (Section 7.3.1) ---- */

#define HDA_VERB4_SET_CONV_FORMAT       0x2u
#define HDA_VERB4_SET_AMP_GAIN_MUTE     0x3u
#define HDA_VERB4_SET_COEFF_INDEX       0x4u
#define HDA_VERB4_SET_PROC_COEFF        0x5u
#define HDA_VERB4_GET_CONV_FORMAT       0xAu
#define HDA_VERB4_GET_AMP_GAIN_MUTE     0xBu
#define HDA_VERB4_GET_COEFF_INDEX       0xCu
#define HDA_VERB4_GET_PROC_COEFF        0xDu

/* ---- Parameter IDs for GET_PARAM (0xF00, Section 7.3.4) ---- */

#define HDA_PARAM_VENDOR_ID             0x00u
#define HDA_PARAM_REV_ID                0x02u
#define HDA_PARAM_SUB_NODE_COUNT        0x04u
#define HDA_PARAM_FUNC_GROUP_TYPE       0x05u
#define HDA_PARAM_AUDIO_FG_CAP          0x08u
#define HDA_PARAM_AUDIO_WIDGET_CAP      0x09u
#define HDA_PARAM_PCM_SIZE_RATE         0x0Au
#define HDA_PARAM_STREAM_FORMATS        0x0Bu
#define HDA_PARAM_PIN_CAP               0x0Cu
#define HDA_PARAM_AMP_IN_CAP            0x0Du
#define HDA_PARAM_CONN_LIST_LEN         0x0Eu
#define HDA_PARAM_POWER_STATE_CAP       0x0Fu
#define HDA_PARAM_PROC_CAP              0x10u
#define HDA_PARAM_GPIO_CAP              0x11u
#define HDA_PARAM_AMP_OUT_CAP           0x12u
#define HDA_PARAM_VOL_KNOB_CAP          0x13u

/* ---- Audio Widget Types (AUDIO_WIDGET_CAP[23:20]) ---- */

#define HDA_WTYPE_AUDIO_OUTPUT          0x0u
#define HDA_WTYPE_AUDIO_INPUT           0x1u
#define HDA_WTYPE_AUDIO_MIXER           0x2u
#define HDA_WTYPE_AUDIO_SELECTOR        0x3u
#define HDA_WTYPE_PIN_COMPLEX           0x4u
#define HDA_WTYPE_POWER_WIDGET          0x5u
#define HDA_WTYPE_VOLUME_KNOB           0x6u
#define HDA_WTYPE_BEEP_GENERATOR        0x7u
#define HDA_WTYPE_VENDOR_DEFINED        0xFu

/* ---- Internal little-endian & string helpers (no libc imports) ---- */

INTERNAL WORD rd_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wr_le16(BYTE *p, WORD v) {
    volatile BYTE *vp = (volatile BYTE *)p;
    vp[0] = (BYTE)(v & 0xFFu);
    vp[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_le32(BYTE *p, DWORD v) {
    volatile BYTE *vp = (volatile BYTE *)p;
    vp[0] = (BYTE)(v & 0xFFu);
    vp[1] = (BYTE)((v >> 8) & 0xFFu);
    vp[2] = (BYTE)((v >> 16) & 0xFFu);
    vp[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL INT32 copy_cstr(const char *src, BYTE *dst, DWORD dst_len) {
    DWORD i = 0;
    volatile BYTE *vd;
    if (dst == NULL || dst_len == 0u) {
        return HDA_ERR_SIZE;
    }
    vd = (volatile BYTE *)dst;
    while (src[i] != '\0') {
        if (i + 1u >= dst_len) {
            vd[i] = 0u;
            return HDA_ERR_SIZE;
        }
        vd[i] = (BYTE)src[i];
        i++;
    }
    vd[i] = 0u;
    return (INT32)i;
}

/* ---- Name lookup tables ---- */

typedef struct {
    WORD id;
    const char *name;
} HdaNameEntry;

static const HdaNameEntry g_hda_verb12_names[] = {
    { HDA_VERB_GET_PARAM,             "GET_PARAM" },
    { HDA_VERB_GET_CONN_SELECT,       "GET_CONN_SELECT" },
    { HDA_VERB_SET_CONN_SELECT,       "SET_CONN_SELECT" },
    { HDA_VERB_GET_CONN_LIST_ENTRY,   "GET_CONN_LIST_ENTRY" },
    { HDA_VERB_GET_PROC_STATE,        "GET_PROC_STATE" },
    { HDA_VERB_SET_PROC_STATE,        "SET_PROC_STATE" },
    { HDA_VERB_GET_SDI_SELECT,        "GET_SDI_SELECT" },
    { HDA_VERB_SET_SDI_SELECT,        "SET_SDI_SELECT" },
    { HDA_VERB_GET_POWER_STATE,       "GET_POWER_STATE" },
    { HDA_VERB_SET_POWER_STATE,       "SET_POWER_STATE" },
    { HDA_VERB_GET_CONV_STREAM_CHAN,  "GET_CONV_STREAM_CHAN" },
    { HDA_VERB_SET_CONV_STREAM_CHAN,  "SET_CONV_STREAM_CHAN" },
    { HDA_VERB_GET_PIN_WIDGET_CTL,    "GET_PIN_WIDGET_CTL" },
    { HDA_VERB_SET_PIN_WIDGET_CTL,    "SET_PIN_WIDGET_CTL" },
    { HDA_VERB_GET_UNSOL_RESPONSE,    "GET_UNSOL_RESPONSE" },
    { HDA_VERB_SET_UNSOL_RESPONSE,    "SET_UNSOL_RESPONSE" },
    { HDA_VERB_GET_PIN_SENSE,         "GET_PIN_SENSE" },
    { HDA_VERB_EXEC_PIN_SENSE,        "EXEC_PIN_SENSE" },
    { HDA_VERB_GET_EAPD_BTL_ENABLE,   "GET_EAPD_BTL_ENABLE" },
    { HDA_VERB_SET_EAPD_BTL_ENABLE,   "SET_EAPD_BTL_ENABLE" },
    { HDA_VERB_GET_DIGI_CVT_1,        "GET_DIGI_CVT_1" },
    { HDA_VERB_SET_DIGI_CVT_1,        "SET_DIGI_CVT_1" },
    { HDA_VERB_SET_DIGI_CVT_2,        "SET_DIGI_CVT_2" },
    { HDA_VERB_GET_VOLUME_KNOB_CTL,   "GET_VOLUME_KNOB_CTL" },
    { HDA_VERB_SET_VOLUME_KNOB_CTL,   "SET_VOLUME_KNOB_CTL" },
    { HDA_VERB_GET_GPIO_DATA,         "GET_GPIO_DATA" },
    { HDA_VERB_SET_GPIO_DATA,         "SET_GPIO_DATA" },
    { HDA_VERB_GET_GPIO_MASK,         "GET_GPIO_MASK" },
    { HDA_VERB_SET_GPIO_MASK,         "SET_GPIO_MASK" },
    { HDA_VERB_GET_GPIO_DIR,          "GET_GPIO_DIR" },
    { HDA_VERB_SET_GPIO_DIR,          "SET_GPIO_DIR" },
    { HDA_VERB_GET_CONFIG_DEFAULT,    "GET_CONFIG_DEFAULT" },
    { HDA_VERB_SET_CONFIG_DEFAULT_B0, "SET_CONFIG_DEFAULT_B0" },
    { HDA_VERB_SET_CONFIG_DEFAULT_B1, "SET_CONFIG_DEFAULT_B1" },
    { HDA_VERB_SET_CONFIG_DEFAULT_B2, "SET_CONFIG_DEFAULT_B2" },
    { HDA_VERB_SET_CONFIG_DEFAULT_B3, "SET_CONFIG_DEFAULT_B3" },
    { HDA_VERB_GET_SUBSYSTEM_ID,      "GET_SUBSYSTEM_ID" },
    { HDA_VERB_SET_SUBSYSTEM_ID_B0,   "SET_SUBSYSTEM_ID_B0" },
    { HDA_VERB_SET_SUBSYSTEM_ID_B1,   "SET_SUBSYSTEM_ID_B1" },
    { HDA_VERB_SET_SUBSYSTEM_ID_B2,   "SET_SUBSYSTEM_ID_B2" },
    { HDA_VERB_SET_SUBSYSTEM_ID_B3,   "SET_SUBSYSTEM_ID_B3" },
    { HDA_VERB_GET_CONV_CHAN_COUNT,   "GET_CONV_CHAN_COUNT" },
    { HDA_VERB_SET_CONV_CHAN_COUNT,   "SET_CONV_CHAN_COUNT" },
    { HDA_VERB_CODEC_RESET,           "CODEC_RESET" }
};

static const HdaNameEntry g_hda_verb4_names[] = {
    { HDA_VERB4_SET_CONV_FORMAT,      "SET_CONV_FORMAT" },
    { HDA_VERB4_SET_AMP_GAIN_MUTE,    "SET_AMP_GAIN_MUTE" },
    { HDA_VERB4_SET_COEFF_INDEX,      "SET_COEFF_INDEX" },
    { HDA_VERB4_SET_PROC_COEFF,       "SET_PROC_COEFF" },
    { HDA_VERB4_GET_CONV_FORMAT,      "GET_CONV_FORMAT" },
    { HDA_VERB4_GET_AMP_GAIN_MUTE,    "GET_AMP_GAIN_MUTE" },
    { HDA_VERB4_GET_COEFF_INDEX,      "GET_COEFF_INDEX" },
    { HDA_VERB4_GET_PROC_COEFF,       "GET_PROC_COEFF" }
};

static const HdaNameEntry g_hda_param_names[] = {
    { HDA_PARAM_VENDOR_ID,            "VENDOR_ID" },
    { HDA_PARAM_REV_ID,               "REV_ID" },
    { HDA_PARAM_SUB_NODE_COUNT,       "SUB_NODE_COUNT" },
    { HDA_PARAM_FUNC_GROUP_TYPE,      "FUNC_GROUP_TYPE" },
    { HDA_PARAM_AUDIO_FG_CAP,         "AUDIO_FG_CAP" },
    { HDA_PARAM_AUDIO_WIDGET_CAP,     "AUDIO_WIDGET_CAP" },
    { HDA_PARAM_PCM_SIZE_RATE,        "PCM_SIZE_RATE" },
    { HDA_PARAM_STREAM_FORMATS,       "STREAM_FORMATS" },
    { HDA_PARAM_PIN_CAP,              "PIN_CAP" },
    { HDA_PARAM_AMP_IN_CAP,           "AMP_IN_CAP" },
    { HDA_PARAM_CONN_LIST_LEN,        "CONN_LIST_LEN" },
    { HDA_PARAM_POWER_STATE_CAP,      "POWER_STATE_CAP" },
    { HDA_PARAM_PROC_CAP,             "PROC_CAP" },
    { HDA_PARAM_GPIO_CAP,             "GPIO_CAP" },
    { HDA_PARAM_AMP_OUT_CAP,          "AMP_OUT_CAP" },
    { HDA_PARAM_VOL_KNOB_CAP,         "VOL_KNOB_CAP" }
};

static const HdaNameEntry g_hda_wtype_names[] = {
    { HDA_WTYPE_AUDIO_OUTPUT,         "AUDIO_OUTPUT" },
    { HDA_WTYPE_AUDIO_INPUT,          "AUDIO_INPUT" },
    { HDA_WTYPE_AUDIO_MIXER,          "AUDIO_MIXER" },
    { HDA_WTYPE_AUDIO_SELECTOR,       "AUDIO_SELECTOR" },
    { HDA_WTYPE_PIN_COMPLEX,          "PIN_COMPLEX" },
    { HDA_WTYPE_POWER_WIDGET,         "POWER_WIDGET" },
    { HDA_WTYPE_VOLUME_KNOB,          "VOLUME_KNOB" },
    { HDA_WTYPE_BEEP_GENERATOR,       "BEEP_GENERATOR" },
    { HDA_WTYPE_VENDOR_DEFINED,       "VENDOR_DEFINED" }
};

INTERNAL const char *lookup_name(const HdaNameEntry *tbl, DWORD count, WORD id) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        if (tbl[i].id == id) {
            return tbl[i].name;
        }
    }
    return NULL;
}

/* ---- Module info & static buffer accessors ---- */

WASM_EXPORT DWORD hda_get_version(void) {
    return HDA_MODULE_VERSION;
}

WASM_EXPORT BYTE *hda_get_scratch_ptr(void) {
    return g_hda_scratch;
}

WASM_EXPORT DWORD hda_get_scratch_size(void) {
    return HDA_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *hda_get_out_ptr(void) {
    return g_hda_out;
}

WASM_EXPORT DWORD hda_get_out_size(void) {
    return HDA_OUT_SIZE;
}

/* ---- 1. CORB 32-bit verb pack / unpack ---- */

WASM_EXPORT DWORD hda_verb_is_4bit(DWORD verb_word) {
    DWORD top = (verb_word >> HDA_CORB_VERB4_SHIFT) & HDA_CORB_VERB4_MASK;
    switch (top) {
        case HDA_VERB4_SET_CONV_FORMAT:
        case HDA_VERB4_SET_AMP_GAIN_MUTE:
        case HDA_VERB4_SET_COEFF_INDEX:
        case HDA_VERB4_SET_PROC_COEFF:
        case HDA_VERB4_GET_CONV_FORMAT:
        case HDA_VERB4_GET_AMP_GAIN_MUTE:
        case HDA_VERB4_GET_COEFF_INDEX:
        case HDA_VERB4_GET_PROC_COEFF:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT DWORD hda_verb_pack12(BYTE cad, BYTE indirect, BYTE nid, WORD verb12, BYTE payload8) {
    DWORD w = 0u;
    w |= ((DWORD)(cad & HDA_CORB_CAD_MASK)) << HDA_CORB_CAD_SHIFT;
    if (indirect != 0u) {
        w |= HDA_CORB_INDIRECT_BIT;
    }
    w |= ((DWORD)(nid & HDA_CORB_NID_MASK)) << HDA_CORB_NID_SHIFT;
    w |= ((DWORD)(verb12 & HDA_CORB_VERB12_MASK)) << HDA_CORB_VERB12_SHIFT;
    w |= (DWORD)(payload8 & HDA_CORB_PAYLOAD8_MASK);
    return w;
}

WASM_EXPORT DWORD hda_verb_pack4(BYTE cad, BYTE indirect, BYTE nid, BYTE verb4, WORD payload16) {
    DWORD w = 0u;
    w |= ((DWORD)(cad & HDA_CORB_CAD_MASK)) << HDA_CORB_CAD_SHIFT;
    if (indirect != 0u) {
        w |= HDA_CORB_INDIRECT_BIT;
    }
    w |= ((DWORD)(nid & HDA_CORB_NID_MASK)) << HDA_CORB_NID_SHIFT;
    w |= ((DWORD)(verb4 & HDA_CORB_VERB4_MASK)) << HDA_CORB_VERB4_SHIFT;
    w |= (DWORD)(payload16 & HDA_CORB_PAYLOAD16_MASK);
    return w;
}

WASM_EXPORT BYTE hda_verb_get_cad(DWORD verb_word) {
    return (BYTE)((verb_word >> HDA_CORB_CAD_SHIFT) & HDA_CORB_CAD_MASK);
}

WASM_EXPORT BYTE hda_verb_get_indirect(DWORD verb_word) {
    return (BYTE)((verb_word & HDA_CORB_INDIRECT_BIT) ? 1u : 0u);
}

WASM_EXPORT BYTE hda_verb_get_nid(DWORD verb_word) {
    return (BYTE)((verb_word >> HDA_CORB_NID_SHIFT) & HDA_CORB_NID_MASK);
}

WASM_EXPORT WORD hda_verb_get_verb12(DWORD verb_word) {
    return (WORD)((verb_word >> HDA_CORB_VERB12_SHIFT) & HDA_CORB_VERB12_MASK);
}

WASM_EXPORT BYTE hda_verb_get_payload8(DWORD verb_word) {
    return (BYTE)(verb_word & HDA_CORB_PAYLOAD8_MASK);
}

WASM_EXPORT BYTE hda_verb_get_verb4(DWORD verb_word) {
    return (BYTE)((verb_word >> HDA_CORB_VERB4_SHIFT) & HDA_CORB_VERB4_MASK);
}

WASM_EXPORT WORD hda_verb_get_payload16(DWORD verb_word) {
    return (WORD)(verb_word & HDA_CORB_PAYLOAD16_MASK);
}

WASM_EXPORT INT32 hda_verb_unpack(
    DWORD verb_word,
    BYTE *out_cad,
    BYTE *out_indirect,
    BYTE *out_nid,
    BYTE *out_is4bit,
    WORD *out_verb,
    WORD *out_payload
) {
    DWORD is4 = hda_verb_is_4bit(verb_word);
    if (out_cad != NULL) {
        *out_cad = hda_verb_get_cad(verb_word);
    }
    if (out_indirect != NULL) {
        *out_indirect = hda_verb_get_indirect(verb_word);
    }
    if (out_nid != NULL) {
        *out_nid = hda_verb_get_nid(verb_word);
    }
    if (out_is4bit != NULL) {
        *out_is4bit = (BYTE)is4;
    }
    if (out_verb != NULL) {
        *out_verb = is4 ? (WORD)hda_verb_get_verb4(verb_word) : hda_verb_get_verb12(verb_word);
    }
    if (out_payload != NULL) {
        *out_payload = is4 ? hda_verb_get_payload16(verb_word) : (WORD)hda_verb_get_payload8(verb_word);
    }
    return HDA_OK;
}

WASM_EXPORT INT32 hda_verb_encode_bytes(DWORD verb_word, BYTE *out_buf, DWORD out_len) {
    if (out_buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (out_len < HDA_CORB_ENTRY_SIZE) {
        return HDA_ERR_SIZE;
    }
    wr_le32(out_buf, verb_word);
    return (INT32)HDA_CORB_ENTRY_SIZE;
}

WASM_EXPORT INT32 hda_verb_decode_bytes(const BYTE *in_buf, DWORD in_len, DWORD *out_verb_word) {
    if (in_buf == NULL || out_verb_word == NULL) {
        return HDA_ERR_NULL;
    }
    if (in_len < HDA_CORB_ENTRY_SIZE) {
        return HDA_ERR_SIZE;
    }
    *out_verb_word = rd_le32(in_buf);
    return HDA_OK;
}

/* ---- 2. RIRB 64-bit entry pack / unpack ---- */

WASM_EXPORT INT32 hda_rirb_pack(DWORD response, BYTE cad, BYTE unsol, DWORD *out_lo, DWORD *out_hi) {
    DWORD ex;
    if (out_lo == NULL || out_hi == NULL) {
        return HDA_ERR_NULL;
    }
    if (cad > HDA_RIRB_EX_CAD_MASK) {
        return HDA_ERR_BAD_PARAM;
    }
    ex = (DWORD)(cad & HDA_RIRB_EX_CAD_MASK);
    if (unsol != 0u) {
        ex |= HDA_RIRB_EX_UNSOL_BIT;
    }
    *out_lo = response;
    *out_hi = ex;
    return HDA_OK;
}

WASM_EXPORT INT32 hda_rirb_unpack(DWORD lo, DWORD hi, DWORD *out_response, BYTE *out_cad, BYTE *out_unsol) {
    if (out_response != NULL) {
        *out_response = lo;
    }
    if (out_cad != NULL) {
        *out_cad = (BYTE)(hi & HDA_RIRB_EX_CAD_MASK);
    }
    if (out_unsol != NULL) {
        *out_unsol = (BYTE)((hi & HDA_RIRB_EX_UNSOL_BIT) ? 1u : 0u);
    }
    return HDA_OK;
}

WASM_EXPORT QWORD hda_rirb_pack_u64(DWORD response, BYTE cad, BYTE unsol) {
    DWORD ex = (DWORD)(cad & HDA_RIRB_EX_CAD_MASK);
    if (unsol != 0u) {
        ex |= HDA_RIRB_EX_UNSOL_BIT;
    }
    return ((QWORD)ex << 32) | (QWORD)response;
}

WASM_EXPORT INT32 hda_rirb_unpack_u64(QWORD entry, DWORD *out_response, BYTE *out_cad, BYTE *out_unsol) {
    return hda_rirb_unpack(
        (DWORD)(entry & 0xFFFFFFFFu),
        (DWORD)(entry >> 32),
        out_response,
        out_cad,
        out_unsol
    );
}

WASM_EXPORT INT32 hda_rirb_encode_bytes(DWORD response, BYTE cad, BYTE unsol, BYTE *out_buf, DWORD out_len) {
    DWORD lo = 0u;
    DWORD hi = 0u;
    INT32 rc;
    if (out_buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (out_len < HDA_RIRB_ENTRY_SIZE) {
        return HDA_ERR_SIZE;
    }
    rc = hda_rirb_pack(response, cad, unsol, &lo, &hi);
    if (rc != HDA_OK) {
        return rc;
    }
    wr_le32(out_buf, lo);
    wr_le32(out_buf + 4u, hi);
    return (INT32)HDA_RIRB_ENTRY_SIZE;
}

WASM_EXPORT INT32 hda_rirb_decode_bytes(
    const BYTE *in_buf,
    DWORD in_len,
    DWORD *out_response,
    BYTE *out_cad,
    BYTE *out_unsol
) {
    DWORD lo;
    DWORD hi;
    if (in_buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (in_len < HDA_RIRB_ENTRY_SIZE) {
        return HDA_ERR_SIZE;
    }
    lo = rd_le32(in_buf);
    hi = rd_le32(in_buf + 4u);
    return hda_rirb_unpack(lo, hi, out_response, out_cad, out_unsol);
}

WASM_EXPORT BYTE hda_rirb_unsol_tag(DWORD response) {
    return (BYTE)((response >> HDA_RIRB_UNSOL_TAG_SHIFT) & HDA_RIRB_UNSOL_TAG_MASK);
}

WASM_EXPORT DWORD hda_rirb_unsol_subtag(DWORD response) {
    return response & HDA_RIRB_UNSOL_SUBTAG_MASK;
}

/* ---- 3. Stream Descriptor Format (SD_FMT) pack / unpack ---- */

INTERNAL INT32 bits_to_code(BYTE bits, BYTE *out_code) {
    switch (bits) {
        case 8u:  *out_code = HDA_FMT_BITS_8;  return HDA_OK;
        case 16u: *out_code = HDA_FMT_BITS_16; return HDA_OK;
        case 20u: *out_code = HDA_FMT_BITS_20; return HDA_OK;
        case 24u: *out_code = HDA_FMT_BITS_24; return HDA_OK;
        case 32u: *out_code = HDA_FMT_BITS_32; return HDA_OK;
        default:  return HDA_ERR_BAD_PARAM;
    }
}

INTERNAL BYTE code_to_bits(BYTE code) {
    switch (code) {
        case HDA_FMT_BITS_8:  return 8u;
        case HDA_FMT_BITS_16: return 16u;
        case HDA_FMT_BITS_20: return 20u;
        case HDA_FMT_BITS_24: return 24u;
        case HDA_FMT_BITS_32: return 32u;
        default:              return 0u;
    }
}

WASM_EXPORT BYTE hda_fmt_container_bytes(BYTE bits) {
    switch (bits) {
        case 8u:  return 1u;
        case 16u: return 2u;
        case 20u:
        case 24u:
        case 32u: return 4u;
        default:  return 0u;
    }
}

WASM_EXPORT DWORD hda_fmt_is_valid(WORD fmt) {
    BYTE mult_code = (BYTE)((fmt >> HDA_FMT_MULT_SHIFT) & HDA_FMT_MULT_MASK);
    BYTE bits_code = (BYTE)((fmt >> HDA_FMT_BITS_SHIFT) & HDA_FMT_BITS_MASK);
    if ((fmt & HDA_FMT_RESERVED_BIT) != 0u) {
        return 0u;
    }
    if (mult_code > 3u) {
        return 0u;
    }
    if (bits_code > 4u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT INT32 hda_fmt_pack(
    BYTE non_pcm,
    BYTE base_44k1,
    BYTE mult,
    BYTE div,
    BYTE bits,
    BYTE channels,
    WORD *out_fmt
) {
    BYTE bits_code = 0u;
    WORD fmt = 0u;
    if (out_fmt == NULL) {
        return HDA_ERR_NULL;
    }
    if (mult < 1u || mult > 4u) {
        return HDA_ERR_BAD_PARAM;
    }
    if (div < 1u || div > 8u) {
        return HDA_ERR_BAD_PARAM;
    }
    if (channels < 1u || channels > 16u) {
        return HDA_ERR_BAD_PARAM;
    }
    if (bits_to_code(bits, &bits_code) != HDA_OK) {
        return HDA_ERR_BAD_PARAM;
    }
    if (non_pcm != 0u) {
        fmt |= HDA_FMT_TYPE_NON_PCM_BIT;
    }
    if (base_44k1 != 0u) {
        fmt |= HDA_FMT_BASE_44K1_BIT;
    }
    fmt |= (WORD)((WORD)(mult - 1u) << HDA_FMT_MULT_SHIFT);
    fmt |= (WORD)((WORD)(div - 1u) << HDA_FMT_DIV_SHIFT);
    fmt |= (WORD)((WORD)bits_code << HDA_FMT_BITS_SHIFT);
    fmt |= (WORD)(channels - 1u);
    *out_fmt = fmt;
    return HDA_OK;
}

WASM_EXPORT INT32 hda_fmt_unpack(
    WORD fmt,
    BYTE *out_non_pcm,
    DWORD *out_base_hz,
    BYTE *out_mult,
    BYTE *out_div,
    BYTE *out_bits,
    BYTE *out_channels,
    DWORD *out_rate_hz
) {
    DWORD base_hz;
    BYTE mult_code;
    BYTE div_code;
    BYTE bits_code;
    BYTE mult;
    BYTE div;
    BYTE bits;
    BYTE channels;
    if (hda_fmt_is_valid(fmt) == 0u) {
        return HDA_ERR_BAD_PARAM;
    }
    base_hz = (fmt & HDA_FMT_BASE_44K1_BIT) ? HDA_BASE_RATE_44100 : HDA_BASE_RATE_48000;
    mult_code = (BYTE)((fmt >> HDA_FMT_MULT_SHIFT) & HDA_FMT_MULT_MASK);
    div_code = (BYTE)((fmt >> HDA_FMT_DIV_SHIFT) & HDA_FMT_DIV_MASK);
    bits_code = (BYTE)((fmt >> HDA_FMT_BITS_SHIFT) & HDA_FMT_BITS_MASK);
    mult = (BYTE)(mult_code + 1u);
    div = (BYTE)(div_code + 1u);
    bits = code_to_bits(bits_code);
    channels = (BYTE)((fmt & HDA_FMT_CHAN_MASK) + 1u);

    if (out_non_pcm != NULL) {
        *out_non_pcm = (BYTE)((fmt & HDA_FMT_TYPE_NON_PCM_BIT) ? 1u : 0u);
    }
    if (out_base_hz != NULL) {
        *out_base_hz = base_hz;
    }
    if (out_mult != NULL) {
        *out_mult = mult;
    }
    if (out_div != NULL) {
        *out_div = div;
    }
    if (out_bits != NULL) {
        *out_bits = bits;
    }
    if (out_channels != NULL) {
        *out_channels = channels;
    }
    if (out_rate_hz != NULL) {
        *out_rate_hz = (base_hz * (DWORD)mult) / (DWORD)div;
    }
    return HDA_OK;
}

WASM_EXPORT DWORD hda_fmt_sample_rate(WORD fmt) {
    DWORD rate = 0u;
    if (hda_fmt_unpack(fmt, NULL, NULL, NULL, NULL, NULL, NULL, &rate) != HDA_OK) {
        return 0u;
    }
    return rate;
}

WASM_EXPORT DWORD hda_fmt_frame_bytes(WORD fmt) {
    BYTE bits = 0u;
    BYTE channels = 0u;
    if (hda_fmt_unpack(fmt, NULL, NULL, NULL, NULL, &bits, &channels, NULL) != HDA_OK) {
        return 0u;
    }
    return (DWORD)channels * (DWORD)hda_fmt_container_bytes(bits);
}

WASM_EXPORT DWORD hda_fmt_bytes_per_sec(WORD fmt) {
    DWORD rate = 0u;
    BYTE bits = 0u;
    BYTE channels = 0u;
    if (hda_fmt_unpack(fmt, NULL, NULL, NULL, NULL, &bits, &channels, &rate) != HDA_OK) {
        return 0u;
    }
    return rate * (DWORD)channels * (DWORD)hda_fmt_container_bytes(bits);
}

WASM_EXPORT INT32 hda_fmt_encode_bytes(WORD fmt, BYTE *out_buf, DWORD out_len) {
    if (out_buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (out_len < HDA_FMT_SIZE) {
        return HDA_ERR_SIZE;
    }
    wr_le16(out_buf, fmt);
    return (INT32)HDA_FMT_SIZE;
}

WASM_EXPORT INT32 hda_fmt_decode_bytes(const BYTE *in_buf, DWORD in_len, WORD *out_fmt) {
    if (in_buf == NULL || out_fmt == NULL) {
        return HDA_ERR_NULL;
    }
    if (in_len < HDA_FMT_SIZE) {
        return HDA_ERR_SIZE;
    }
    *out_fmt = rd_le16(in_buf);
    return HDA_OK;
}

WASM_EXPORT INT32 hda_fmt_from_rate(DWORD rate_hz, BYTE bits, BYTE channels, WORD *out_fmt) {
    BYTE b;
    BYTE m;
    BYTE d;
    if (out_fmt == NULL) {
        return HDA_ERR_NULL;
    }
    if (rate_hz == 0u) {
        return HDA_ERR_BAD_PARAM;
    }
    for (b = 0u; b < 2u; b++) {
        DWORD base_hz = (b == 0u) ? HDA_BASE_RATE_48000 : HDA_BASE_RATE_44100;
        for (m = 1u; m <= 4u; m++) {
            for (d = 1u; d <= 8u; d++) {
                DWORD num = base_hz * (DWORD)m;
                if ((num % (DWORD)d) == 0u && (num / (DWORD)d) == rate_hz) {
                    return hda_fmt_pack(0u, b, m, d, bits, channels, out_fmt);
                }
            }
        }
    }
    return HDA_ERR_NOT_FOUND;
}

/* ---- 4. Buffer Descriptor List (BDL) 16-byte entry encode / decode ---- */

WASM_EXPORT INT32 hda_bdl_validate(DWORD addr_lo, DWORD addr_hi, DWORD length, BYTE ioc) {
    (void)addr_hi;
    if ((addr_lo & (HDA_BDL_ADDR_ALIGN - 1u)) != 0u) {
        return HDA_ERR_ALIGN;
    }
    if (length == 0u) {
        return HDA_ERR_BAD_PARAM;
    }
    if (ioc > 1u) {
        return HDA_ERR_BAD_PARAM;
    }
    return HDA_OK;
}

WASM_EXPORT INT32 hda_bdl_encode(
    DWORD addr_lo,
    DWORD addr_hi,
    DWORD length,
    BYTE ioc,
    BYTE *out_buf,
    DWORD out_len
) {
    DWORD flags = (ioc != 0u) ? HDA_BDL_FLAG_IOC : 0u;
    if (out_buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (out_len < HDA_BDL_ENTRY_SIZE) {
        return HDA_ERR_SIZE;
    }
    wr_le32(out_buf, addr_lo);
    wr_le32(out_buf + 4u, addr_hi);
    wr_le32(out_buf + 8u, length);
    wr_le32(out_buf + 12u, flags);
    return (INT32)HDA_BDL_ENTRY_SIZE;
}

WASM_EXPORT INT32 hda_bdl_decode(
    const BYTE *in_buf,
    DWORD in_len,
    DWORD *out_addr_lo,
    DWORD *out_addr_hi,
    DWORD *out_length,
    BYTE *out_ioc
) {
    DWORD flags;
    if (in_buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (in_len < HDA_BDL_ENTRY_SIZE) {
        return HDA_ERR_SIZE;
    }
    if (out_addr_lo != NULL) {
        *out_addr_lo = rd_le32(in_buf);
    }
    if (out_addr_hi != NULL) {
        *out_addr_hi = rd_le32(in_buf + 4u);
    }
    if (out_length != NULL) {
        *out_length = rd_le32(in_buf + 8u);
    }
    flags = rd_le32(in_buf + 12u);
    if (out_ioc != NULL) {
        *out_ioc = (BYTE)((flags & HDA_BDL_FLAG_IOC) ? 1u : 0u);
    }
    return HDA_OK;
}

WASM_EXPORT INT32 hda_bdl_encode_u64(QWORD addr, DWORD length, BYTE ioc, BYTE *out_buf, DWORD out_len) {
    return hda_bdl_encode(
        (DWORD)(addr & 0xFFFFFFFFu),
        (DWORD)(addr >> 32),
        length,
        ioc,
        out_buf,
        out_len
    );
}

WASM_EXPORT INT32 hda_bdl_decode_u64(
    const BYTE *in_buf,
    DWORD in_len,
    QWORD *out_addr,
    DWORD *out_length,
    BYTE *out_ioc
) {
    DWORD lo = 0u;
    DWORD hi = 0u;
    INT32 rc = hda_bdl_decode(in_buf, in_len, &lo, &hi, out_length, out_ioc);
    if (rc != HDA_OK) {
        return rc;
    }
    if (out_addr != NULL) {
        *out_addr = ((QWORD)hi << 32) | (QWORD)lo;
    }
    return HDA_OK;
}

WASM_EXPORT INT32 hda_bdl_total_length(
    const BYTE *buf,
    DWORD buf_len,
    DWORD entry_count,
    DWORD *out_total_lo,
    DWORD *out_total_hi,
    DWORD *out_ioc_count
) {
    QWORD total = 0u;
    DWORD ioc_count = 0u;
    DWORD i;
    if (buf == NULL) {
        return HDA_ERR_NULL;
    }
    if (entry_count > (buf_len / HDA_BDL_ENTRY_SIZE)) {
        return HDA_ERR_SIZE;
    }
    for (i = 0u; i < entry_count; i++) {
        const BYTE *e = buf + (i * HDA_BDL_ENTRY_SIZE);
        DWORD len = rd_le32(e + 8u);
        DWORD flags = rd_le32(e + 12u);
        total += (QWORD)len;
        if ((flags & HDA_BDL_FLAG_IOC) != 0u) {
            ioc_count++;
        }
    }
    if (out_total_lo != NULL) {
        *out_total_lo = (DWORD)(total & 0xFFFFFFFFu);
    }
    if (out_total_hi != NULL) {
        *out_total_hi = (DWORD)(total >> 32);
    }
    if (out_ioc_count != NULL) {
        *out_ioc_count = ioc_count;
    }
    return HDA_OK;
}

/* ---- 5. Amp Gain/Mute payload helpers (verbs 0x3 / 0xB) ---- */

WASM_EXPORT INT32 hda_amp_set_pack(
    BYTE set_output,
    BYTE set_input,
    BYTE set_left,
    BYTE set_right,
    BYTE index,
    BYTE mute,
    BYTE gain,
    WORD *out_payload
) {
    WORD p = 0u;
    if (out_payload == NULL) {
        return HDA_ERR_NULL;
    }
    if (index > 0x0Fu || gain > 0x7Fu) {
        return HDA_ERR_BAD_PARAM;
    }
    if (set_output != 0u) {
        p |= (WORD)(1u << 15);
    }
    if (set_input != 0u) {
        p |= (WORD)(1u << 14);
    }
    if (set_left != 0u) {
        p |= (WORD)(1u << 13);
    }
    if (set_right != 0u) {
        p |= (WORD)(1u << 12);
    }
    p |= (WORD)((WORD)(index & 0x0Fu) << 8);
    if (mute != 0u) {
        p |= (WORD)(1u << 7);
    }
    p |= (WORD)(gain & 0x7Fu);
    *out_payload = p;
    return HDA_OK;
}

WASM_EXPORT INT32 hda_amp_set_unpack(
    WORD payload,
    BYTE *out_set_output,
    BYTE *out_set_input,
    BYTE *out_set_left,
    BYTE *out_set_right,
    BYTE *out_index,
    BYTE *out_mute,
    BYTE *out_gain
) {
    if (out_set_output != NULL) *out_set_output = (BYTE)((payload & (1u << 15)) ? 1u : 0u);
    if (out_set_input != NULL)  *out_set_input  = (BYTE)((payload & (1u << 14)) ? 1u : 0u);
    if (out_set_left != NULL)   *out_set_left   = (BYTE)((payload & (1u << 13)) ? 1u : 0u);
    if (out_set_right != NULL)  *out_set_right  = (BYTE)((payload & (1u << 12)) ? 1u : 0u);
    if (out_index != NULL)      *out_index      = (BYTE)((payload >> 8) & 0x0Fu);
    if (out_mute != NULL)       *out_mute       = (BYTE)((payload & (1u << 7)) ? 1u : 0u);
    if (out_gain != NULL)       *out_gain       = (BYTE)(payload & 0x7Fu);
    return HDA_OK;
}

WASM_EXPORT WORD hda_amp_get_pack(BYTE is_output, BYTE is_left, BYTE index) {
    WORD p = 0u;
    if (is_output != 0u) {
        p |= (WORD)(1u << 15);
    }
    if (is_left != 0u) {
        p |= (WORD)(1u << 13);
    }
    p |= (WORD)(index & 0x0Fu);
    return p;
}

WASM_EXPORT INT32 hda_amp_get_unpack(WORD payload, BYTE *out_is_output, BYTE *out_is_left, BYTE *out_index) {
    if (out_is_output != NULL) *out_is_output = (BYTE)((payload & (1u << 15)) ? 1u : 0u);
    if (out_is_left != NULL)   *out_is_left   = (BYTE)((payload & (1u << 13)) ? 1u : 0u);
    if (out_index != NULL)     *out_index     = (BYTE)(payload & 0x0Fu);
    return HDA_OK;
}

/* ---- 6. Parameter response decoders (GET_PARAM 0xF00) ---- */

WASM_EXPORT INT32 hda_param_vendor_id(DWORD resp, WORD *out_vendor, WORD *out_device) {
    if (out_vendor != NULL) *out_vendor = (WORD)((resp >> 16) & 0xFFFFu);
    if (out_device != NULL) *out_device = (WORD)(resp & 0xFFFFu);
    return HDA_OK;
}

WASM_EXPORT INT32 hda_param_rev_id(
    DWORD resp,
    BYTE *out_maj,
    BYTE *out_min,
    BYTE *out_rev,
    BYTE *out_stepping
) {
    if (out_maj != NULL)      *out_maj      = (BYTE)((resp >> 20) & 0x0Fu);
    if (out_min != NULL)      *out_min      = (BYTE)((resp >> 16) & 0x0Fu);
    if (out_rev != NULL)      *out_rev      = (BYTE)((resp >> 8) & 0xFFu);
    if (out_stepping != NULL) *out_stepping = (BYTE)(resp & 0xFFu);
    return HDA_OK;
}

WASM_EXPORT INT32 hda_param_sub_node_count(DWORD resp, BYTE *out_start_nid, BYTE *out_count) {
    if (out_start_nid != NULL) *out_start_nid = (BYTE)((resp >> 16) & 0x7Fu);
    if (out_count != NULL)     *out_count     = (BYTE)(resp & 0xFFu);
    return HDA_OK;
}

WASM_EXPORT BYTE hda_param_func_group_type(DWORD resp) {
    return (BYTE)(resp & 0xFFu);
}

WASM_EXPORT BYTE hda_param_widget_type(DWORD widget_cap) {
    return (BYTE)((widget_cap >> 20) & 0x0Fu);
}

WASM_EXPORT BYTE hda_param_pin_has_output(DWORD pin_cap) {
    return (BYTE)((pin_cap & (1u << 4)) ? 1u : 0u);
}

WASM_EXPORT BYTE hda_param_pin_has_input(DWORD pin_cap) {
    return (BYTE)((pin_cap & (1u << 5)) ? 1u : 0u);
}

WASM_EXPORT BYTE hda_param_pin_has_hp_drive(DWORD pin_cap) {
    return (BYTE)((pin_cap & (1u << 3)) ? 1u : 0u);
}

WASM_EXPORT BYTE hda_param_pin_has_presence_detect(DWORD pin_cap) {
    return (BYTE)((pin_cap & (1u << 2)) ? 1u : 0u);
}

/* ---- 7. Name lookup exports ---- */

WASM_EXPORT INT32 hda_verb12_name(WORD verb12, BYTE *out_buf, DWORD out_len) {
    const char *name = lookup_name(
        g_hda_verb12_names,
        (DWORD)(sizeof(g_hda_verb12_names) / sizeof(g_hda_verb12_names[0])),
        verb12
    );
    if (name == NULL) {
        return HDA_ERR_NOT_FOUND;
    }
    return copy_cstr(name, out_buf, out_len);
}

WASM_EXPORT INT32 hda_verb4_name(BYTE verb4, BYTE *out_buf, DWORD out_len) {
    const char *name = lookup_name(
        g_hda_verb4_names,
        (DWORD)(sizeof(g_hda_verb4_names) / sizeof(g_hda_verb4_names[0])),
        (WORD)verb4
    );
    if (name == NULL) {
        return HDA_ERR_NOT_FOUND;
    }
    return copy_cstr(name, out_buf, out_len);
}

WASM_EXPORT INT32 hda_param_name(BYTE param_id, BYTE *out_buf, DWORD out_len) {
    const char *name = lookup_name(
        g_hda_param_names,
        (DWORD)(sizeof(g_hda_param_names) / sizeof(g_hda_param_names[0])),
        (WORD)param_id
    );
    if (name == NULL) {
        return HDA_ERR_NOT_FOUND;
    }
    return copy_cstr(name, out_buf, out_len);
}

WASM_EXPORT INT32 hda_widget_type_name(BYTE wtype, BYTE *out_buf, DWORD out_len) {
    const char *name = lookup_name(
        g_hda_wtype_names,
        (DWORD)(sizeof(g_hda_wtype_names) / sizeof(g_hda_wtype_names[0])),
        (WORD)wtype
    );
    if (name == NULL) {
        return HDA_ERR_NOT_FOUND;
    }
    return copy_cstr(name, out_buf, out_len);
}

WASM_EXPORT DWORD hda_verb12_table_count(void) {
    return (DWORD)(sizeof(g_hda_verb12_names) / sizeof(g_hda_verb12_names[0]));
}

WASM_EXPORT DWORD hda_verb4_table_count(void) {
    return (DWORD)(sizeof(g_hda_verb4_names) / sizeof(g_hda_verb4_names[0]));
}

WASM_EXPORT DWORD hda_param_table_count(void) {
    return (DWORD)(sizeof(g_hda_param_names) / sizeof(g_hda_param_names[0]));
}

WASM_EXPORT DWORD hda_widget_type_table_count(void) {
    return (DWORD)(sizeof(g_hda_wtype_names) / sizeof(g_hda_wtype_names[0]));
}
