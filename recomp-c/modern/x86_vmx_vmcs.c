/*
 * Standalone freestanding wasm32 Intel VT-x VMCS encoding, controls,
 * VM-exit qualification, interruption-info, and EPT entry codec.
 *
 * Specifications:
 *   - Intel 64 and IA-32 Architectures Software Developer's Manual, Vol. 3C:
 *       Chapter 24  Virtual Machine Control Structures (VMCS)
 *       Chapter 25  VMX Non-Root Operation
 *       Chapter 26  VM Entries
 *       Chapter 27  VM Exits
 *       Chapter 28  VMX Support for Address Translation (EPT)
 *       Appendix A  VMX Capability Reporting Facility
 *       Appendix B  Field Encoding in VMCS
 *       Appendix C  VMX Basic Exit Reasons
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Pure 32-bit halves for 64-bit values to avoid __multi3.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module metadata & static buffers ---- */

#define VMX_MODULE_VERSION              0x00030C00u /* SDM Vol. 3C */
#define VMX_SCRATCH_SIZE                4096u
#define VMX_OUT_SIZE                    4096u

static BYTE g_vmx_scratch[VMX_SCRATCH_SIZE];
static BYTE g_vmx_out[VMX_OUT_SIZE];

/* ---- Status / error codes ---- */

#define VMX_OK                          0
#define VMX_ERR_NULL                    (-1)
#define VMX_ERR_SIZE                    (-2)
#define VMX_ERR_BAD_PARAM               (-3)
#define VMX_ERR_NOT_FOUND               (-4)
#define VMX_ERR_ALIGN                   (-5)
#define VMX_ERR_INVALID_CTRL            (-6)

/* ---- Internal freestanding memory & endian helpers ---- */

INTERNAL void vmx_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL DWORD vmx_rd_le32(const BYTE *src) {
    return ((DWORD)src[0]) |
           ((DWORD)src[1] << 8) |
           ((DWORD)src[2] << 16) |
           ((DWORD)src[3] << 24);
}

INTERNAL void vmx_wr_le32(BYTE *dst, DWORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
    dst[2] = (BYTE)((v >> 16) & 0xFFu);
    dst[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL BYTE vmx_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL DWORD vmx_str_len(const char *s) {
    DWORD n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL INT32 vmx_str_ieq(const char *a, const BYTE *b, DWORD b_len) {
    DWORD i = 0;
    while (i < b_len) {
        if (a[i] == '\0') {
            return 0;
        }
        if (vmx_ascii_lower((BYTE)a[i]) != vmx_ascii_lower(b[i])) {
            return 0;
        }
        i++;
    }
    return a[i] == '\0' ? 1 : 0;
}

/* ---- Module exports for buffer access ---- */

WASM_EXPORT DWORD vmx_module_version(void) {
    return VMX_MODULE_VERSION;
}

WASM_EXPORT BYTE *vmx_get_scratch_ptr(void) {
    return g_vmx_scratch;
}

WASM_EXPORT DWORD vmx_get_scratch_size(void) {
    return VMX_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *vmx_get_out_ptr(void) {
    return g_vmx_out;
}

WASM_EXPORT DWORD vmx_get_out_size(void) {
    return VMX_OUT_SIZE;
}

/* =========================================================================
 * 1. VMCS field encoding (Intel SDM Vol. 3C Sec. 24.11.2, Table 24-17)
 *
 *   Bit  0:     Access type (0 = full, 1 = high; valid only for 64-bit)
 *   Bits 9:1:   Index (0..511)
 *   Bits 11:10: Type (0 = control, 1 = vmexit, 2 = guest, 3 = host)
 *   Bit  12:    Reserved (must be 0)
 *   Bits 14:13: Width (0 = 16-bit, 1 = 64-bit, 2 = 32-bit, 3 = natural)
 *   Bits 31:15: Reserved (must be 0)
 * ========================================================================= */

#define VMCS_ACCESS_FULL                0u
#define VMCS_ACCESS_HIGH                1u

#define VMCS_TYPE_CONTROL               0u
#define VMCS_TYPE_VMEXIT                1u
#define VMCS_TYPE_GUEST                 2u
#define VMCS_TYPE_HOST                  3u

#define VMCS_WIDTH_16                   0u
#define VMCS_WIDTH_64                   1u
#define VMCS_WIDTH_32                   2u
#define VMCS_WIDTH_NATURAL              3u

#define VMCS_ENC_RESERVED_MASK          0xFFFF9000u

WASM_EXPORT DWORD vmcs_enc_pack(DWORD width, DWORD type, DWORD index, BYTE access_high) {
    DWORD hi = (access_high != 0u) ? 1u : 0u;
    return hi |
           ((index & 0x1FFu) << 1) |
           ((type & 0x3u) << 10) |
           ((width & 0x3u) << 13);
}

WASM_EXPORT DWORD vmcs_enc_get_access(DWORD enc) {
    return enc & 0x1u;
}

WASM_EXPORT DWORD vmcs_enc_get_index(DWORD enc) {
    return (enc >> 1) & 0x1FFu;
}

WASM_EXPORT DWORD vmcs_enc_get_type(DWORD enc) {
    return (enc >> 10) & 0x3u;
}

WASM_EXPORT DWORD vmcs_enc_get_width(DWORD enc) {
    return (enc >> 13) & 0x3u;
}

WASM_EXPORT INT32 vmcs_enc_is_valid(DWORD enc) {
    if ((enc & VMCS_ENC_RESERVED_MASK) != 0u) {
        return 0;
    }
    if ((enc & 0x1u) != 0u && vmcs_enc_get_width(enc) != VMCS_WIDTH_64) {
        return 0;
    }
    return 1;
}

WASM_EXPORT DWORD vmcs_enc_byte_size(DWORD enc, BYTE is_64bit_mode) {
    DWORD w = vmcs_enc_get_width(enc);
    if (!vmcs_enc_is_valid(enc)) {
        return 0u;
    }
    switch (w) {
        case VMCS_WIDTH_16:      return 2u;
        case VMCS_WIDTH_32:      return 4u;
        case VMCS_WIDTH_64:      return (enc & 0x1u) != 0u ? 4u : 8u;
        case VMCS_WIDTH_NATURAL: return is_64bit_mode != 0u ? 8u : 4u;
        default:                 return 0u;
    }
}

WASM_EXPORT DWORD vmcs_enc_to_full(DWORD enc) {
    return enc & ~1u;
}

WASM_EXPORT DWORD vmcs_enc_to_high(DWORD enc) {
    if (vmcs_enc_get_width(enc) != VMCS_WIDTH_64) {
        return 0xFFFFFFFFu;
    }
    return enc | 1u;
}

/* ---- Well-known VMCS field encoding table (Appendix B) ---- */

typedef struct {
    DWORD enc;
    const char *name;
} VmcsFieldEntry;

static const VmcsFieldEntry g_vmcs_fields[] = {
    /* 16-bit Control */
    { 0x0000u, "VIRTUAL_PROCESSOR_ID" },
    { 0x0002u, "POSTED_INTR_NV" },
    { 0x0004u, "EPTP_INDEX" },

    /* 16-bit Guest-State */
    { 0x0800u, "GUEST_ES_SELECTOR" },
    { 0x0802u, "GUEST_CS_SELECTOR" },
    { 0x0804u, "GUEST_SS_SELECTOR" },
    { 0x0806u, "GUEST_DS_SELECTOR" },
    { 0x0808u, "GUEST_FS_SELECTOR" },
    { 0x080Au, "GUEST_GS_SELECTOR" },
    { 0x080Cu, "GUEST_LDTR_SELECTOR" },
    { 0x080Eu, "GUEST_TR_SELECTOR" },
    { 0x0810u, "GUEST_INTR_STATUS" },
    { 0x0812u, "GUEST_PML_INDEX" },

    /* 16-bit Host-State */
    { 0x0C00u, "HOST_ES_SELECTOR" },
    { 0x0C02u, "HOST_CS_SELECTOR" },
    { 0x0C04u, "HOST_SS_SELECTOR" },
    { 0x0C06u, "HOST_DS_SELECTOR" },
    { 0x0C08u, "HOST_FS_SELECTOR" },
    { 0x0C0Au, "HOST_GS_SELECTOR" },
    { 0x0C0Cu, "HOST_TR_SELECTOR" },

    /* 64-bit Control */
    { 0x2000u, "IO_BITMAP_A" },
    { 0x2002u, "IO_BITMAP_B" },
    { 0x2004u, "MSR_BITMAP" },
    { 0x2006u, "VM_EXIT_MSR_STORE_ADDR" },
    { 0x2008u, "VM_EXIT_MSR_LOAD_ADDR" },
    { 0x200Au, "VM_ENTRY_MSR_LOAD_ADDR" },
    { 0x200Cu, "EXECUTIVE_VMCS_PTR" },
    { 0x200Eu, "PML_ADDRESS" },
    { 0x2010u, "TSC_OFFSET" },
    { 0x2012u, "VIRTUAL_APIC_PAGE_ADDR" },
    { 0x2014u, "APIC_ACCESS_ADDR" },
    { 0x2016u, "POSTED_INTR_DESC_ADDR" },
    { 0x2018u, "VM_FUNCTION_CONTROL" },
    { 0x201Au, "EPT_POINTER" },
    { 0x201Cu, "EOI_EXIT_BITMAP_0" },
    { 0x201Eu, "EOI_EXIT_BITMAP_1" },
    { 0x2020u, "EOI_EXIT_BITMAP_2" },
    { 0x2022u, "EOI_EXIT_BITMAP_3" },
    { 0x2024u, "EPTP_LIST_ADDRESS" },
    { 0x2026u, "VMREAD_BITMAP" },
    { 0x2028u, "VMWRITE_BITMAP" },
    { 0x202Cu, "XSS_EXITING_BITMAP" },
    { 0x2032u, "TSC_MULTIPLIER" },

    /* 64-bit Read-Only VM-Exit */
    { 0x2400u, "GUEST_PHYSICAL_ADDRESS" },

    /* 64-bit Guest-State */
    { 0x2800u, "VMCS_LINK_POINTER" },
    { 0x2802u, "GUEST_IA32_DEBUGCTL" },
    { 0x2804u, "GUEST_IA32_PAT" },
    { 0x2806u, "GUEST_IA32_EFER" },
    { 0x2808u, "GUEST_IA32_PERF_GLOBAL_CTRL" },
    { 0x280Au, "GUEST_PDPTE0" },
    { 0x280Cu, "GUEST_PDPTE1" },
    { 0x280Eu, "GUEST_PDPTE2" },
    { 0x2810u, "GUEST_PDPTE3" },
    { 0x2812u, "GUEST_IA32_BNDCFGS" },

    /* 64-bit Host-State */
    { 0x2C00u, "HOST_IA32_PAT" },
    { 0x2C02u, "HOST_IA32_EFER" },
    { 0x2C04u, "HOST_IA32_PERF_GLOBAL_CTRL" },

    /* 32-bit Control */
    { 0x4000u, "PIN_BASED_VM_EXEC_CONTROL" },
    { 0x4002u, "CPU_BASED_VM_EXEC_CONTROL" },
    { 0x4004u, "EXCEPTION_BITMAP" },
    { 0x4006u, "PAGE_FAULT_ERROR_CODE_MASK" },
    { 0x4008u, "PAGE_FAULT_ERROR_CODE_MATCH" },
    { 0x400Au, "CR3_TARGET_COUNT" },
    { 0x400Cu, "VM_EXIT_CONTROLS" },
    { 0x400Eu, "VM_EXIT_MSR_STORE_COUNT" },
    { 0x4010u, "VM_EXIT_MSR_LOAD_COUNT" },
    { 0x4012u, "VM_ENTRY_CONTROLS" },
    { 0x4014u, "VM_ENTRY_MSR_LOAD_COUNT" },
    { 0x4016u, "VM_ENTRY_INTR_INFO_FIELD" },
    { 0x4018u, "VM_ENTRY_EXCEPTION_ERROR_CODE" },
    { 0x401Au, "VM_ENTRY_INSTRUCTION_LEN" },
    { 0x401Cu, "TPR_THRESHOLD" },
    { 0x401Eu, "SECONDARY_VM_EXEC_CONTROL" },
    { 0x4020u, "PLE_GAP" },
    { 0x4022u, "PLE_WINDOW" },

    /* 32-bit Read-Only VM-Exit */
    { 0x4400u, "VM_INSTRUCTION_ERROR" },
    { 0x4402u, "VM_EXIT_REASON" },
    { 0x4404u, "VM_EXIT_INTR_INFO" },
    { 0x4406u, "VM_EXIT_INTR_ERROR_CODE" },
    { 0x4408u, "IDT_VECTORING_INFO_FIELD" },
    { 0x440Au, "IDT_VECTORING_ERROR_CODE" },
    { 0x440Cu, "VM_EXIT_INSTRUCTION_LEN" },
    { 0x440Eu, "VMX_INSTRUCTION_INFO" },

    /* 32-bit Guest-State */
    { 0x4800u, "GUEST_ES_LIMIT" },
    { 0x4802u, "GUEST_CS_LIMIT" },
    { 0x4804u, "GUEST_SS_LIMIT" },
    { 0x4806u, "GUEST_DS_LIMIT" },
    { 0x4808u, "GUEST_FS_LIMIT" },
    { 0x480Au, "GUEST_GS_LIMIT" },
    { 0x480Cu, "GUEST_LDTR_LIMIT" },
    { 0x480Eu, "GUEST_TR_LIMIT" },
    { 0x4810u, "GUEST_GDTR_LIMIT" },
    { 0x4812u, "GUEST_IDTR_LIMIT" },
    { 0x4814u, "GUEST_ES_AR_BYTES" },
    { 0x4816u, "GUEST_CS_AR_BYTES" },
    { 0x4818u, "GUEST_SS_AR_BYTES" },
    { 0x481Au, "GUEST_DS_AR_BYTES" },
    { 0x481Cu, "GUEST_FS_AR_BYTES" },
    { 0x481Eu, "GUEST_GS_AR_BYTES" },
    { 0x4820u, "GUEST_LDTR_AR_BYTES" },
    { 0x4822u, "GUEST_TR_AR_BYTES" },
    { 0x4824u, "GUEST_INTERRUPTIBILITY_INFO" },
    { 0x4826u, "GUEST_ACTIVITY_STATE" },
    { 0x4828u, "GUEST_SMBASE" },
    { 0x482Au, "GUEST_SYSENTER_CS" },
    { 0x482Eu, "VMX_PREEMPTION_TIMER_VALUE" },

    /* 32-bit Host-State */
    { 0x4C00u, "HOST_IA32_SYSENTER_CS" },

    /* Natural-width Control */
    { 0x6000u, "CR0_GUEST_HOST_MASK" },
    { 0x6002u, "CR4_GUEST_HOST_MASK" },
    { 0x6004u, "CR0_READ_SHADOW" },
    { 0x6006u, "CR4_READ_SHADOW" },
    { 0x6008u, "CR3_TARGET_VALUE0" },
    { 0x600Au, "CR3_TARGET_VALUE1" },
    { 0x600Cu, "CR3_TARGET_VALUE2" },
    { 0x600Eu, "CR3_TARGET_VALUE3" },

    /* Natural-width Read-Only VM-Exit */
    { 0x6400u, "EXIT_QUALIFICATION" },
    { 0x6402u, "IO_RCX" },
    { 0x6404u, "IO_RSI" },
    { 0x6406u, "IO_RDI" },
    { 0x6408u, "IO_RIP" },
    { 0x640Au, "GUEST_LINEAR_ADDRESS" },

    /* Natural-width Guest-State */
    { 0x6800u, "GUEST_CR0" },
    { 0x6802u, "GUEST_CR3" },
    { 0x6804u, "GUEST_CR4" },
    { 0x6806u, "GUEST_ES_BASE" },
    { 0x6808u, "GUEST_CS_BASE" },
    { 0x680Au, "GUEST_SS_BASE" },
    { 0x680Cu, "GUEST_DS_BASE" },
    { 0x680Eu, "GUEST_FS_BASE" },
    { 0x6810u, "GUEST_GS_BASE" },
    { 0x6812u, "GUEST_LDTR_BASE" },
    { 0x6814u, "GUEST_TR_BASE" },
    { 0x6816u, "GUEST_GDTR_BASE" },
    { 0x6818u, "GUEST_IDTR_BASE" },
    { 0x681Au, "GUEST_DR7" },
    { 0x681Cu, "GUEST_RSP" },
    { 0x681Eu, "GUEST_RIP" },
    { 0x6820u, "GUEST_RFLAGS" },
    { 0x6822u, "GUEST_PENDING_DBG_EXCEPTIONS" },
    { 0x6824u, "GUEST_SYSENTER_ESP" },
    { 0x6826u, "GUEST_SYSENTER_EIP" },

    /* Natural-width Host-State */
    { 0x6C00u, "HOST_CR0" },
    { 0x6C02u, "HOST_CR3" },
    { 0x6C04u, "HOST_CR4" },
    { 0x6C06u, "HOST_FS_BASE" },
    { 0x6C08u, "HOST_GS_BASE" },
    { 0x6C0Au, "HOST_TR_BASE" },
    { 0x6C0Cu, "HOST_GDTR_BASE" },
    { 0x6C0Eu, "HOST_IDTR_BASE" },
    { 0x6C10u, "HOST_IA32_SYSENTER_ESP" },
    { 0x6C12u, "HOST_IA32_SYSENTER_EIP" },
    { 0x6C14u, "HOST_RSP" },
    { 0x6C16u, "HOST_RIP" }
};

#define VMCS_FIELD_COUNT (sizeof(g_vmcs_fields) / sizeof(g_vmcs_fields[0]))

WASM_EXPORT DWORD vmcs_field_count(void) {
    return (DWORD)VMCS_FIELD_COUNT;
}

WASM_EXPORT DWORD vmcs_field_enc_by_id(DWORD id) {
    if (id >= (DWORD)VMCS_FIELD_COUNT) {
        return 0xFFFFFFFFu;
    }
    return g_vmcs_fields[id].enc;
}

WASM_EXPORT INT32 vmcs_field_id_by_enc(DWORD enc) {
    DWORD full = enc & ~1u;
    DWORD i;
    for (i = 0; i < (DWORD)VMCS_FIELD_COUNT; i++) {
        if (g_vmcs_fields[i].enc == full) {
            if ((enc & 1u) != 0u && vmcs_enc_get_width(full) != VMCS_WIDTH_64) {
                return VMX_ERR_NOT_FOUND;
            }
            return (INT32)i;
        }
    }
    return VMX_ERR_NOT_FOUND;
}

WASM_EXPORT const char *vmcs_field_name_by_enc(DWORD enc) {
    INT32 id = vmcs_field_id_by_enc(enc);
    if (id < 0) {
        return NULL;
    }
    return g_vmcs_fields[id].name;
}

WASM_EXPORT DWORD vmcs_field_name_len(DWORD enc) {
    const char *s = vmcs_field_name_by_enc(enc);
    if (s == NULL) {
        return 0u;
    }
    return vmx_str_len(s);
}

WASM_EXPORT DWORD vmcs_field_by_name(const BYTE *name_ptr, DWORD name_len) {
    DWORD i;
    if (name_ptr == NULL || name_len == 0u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < (DWORD)VMCS_FIELD_COUNT; i++) {
        if (vmx_str_ieq(g_vmcs_fields[i].name, name_ptr, name_len)) {
            return g_vmcs_fields[i].enc;
        }
    }
    return 0xFFFFFFFFu;
}

/* =========================================================================
 * 2. 8-byte VMCS header (Intel SDM Vol. 3C Sec. 24.2, Table 24-1)
 *
 *   Bytes 0..3: [30:0] VMCS revision ID, [31] shadow-VMCS indicator
 *   Bytes 4..7: VMX-abort indicator
 * ========================================================================= */

#define VMCS_HDR_SIZE                   8u
#define VMCS_REV_ID_MASK                0x7FFFFFFFu
#define VMCS_SHADOW_BIT                 0x80000000u

WASM_EXPORT DWORD vmcs_header_pack_rev(DWORD revision_id, BYTE shadow_vmcs) {
    DWORD v = revision_id & VMCS_REV_ID_MASK;
    if (shadow_vmcs != 0u) {
        v |= VMCS_SHADOW_BIT;
    }
    return v;
}

WASM_EXPORT DWORD vmcs_header_get_rev(DWORD raw_dw0) {
    return raw_dw0 & VMCS_REV_ID_MASK;
}

WASM_EXPORT BYTE vmcs_header_is_shadow(DWORD raw_dw0) {
    return (raw_dw0 & VMCS_SHADOW_BIT) != 0u ? 1u : 0u;
}

WASM_EXPORT INT32 vmcs_header_encode(
    BYTE *out_ptr,
    DWORD out_len,
    DWORD revision_id,
    BYTE shadow_vmcs,
    DWORD abort_indicator
) {
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < VMCS_HDR_SIZE) {
        return VMX_ERR_SIZE;
    }
    if ((revision_id & VMCS_SHADOW_BIT) != 0u) {
        return VMX_ERR_BAD_PARAM;
    }
    vmx_wr_le32(out_ptr, vmcs_header_pack_rev(revision_id, shadow_vmcs));
    vmx_wr_le32(out_ptr + 4, abort_indicator);
    return (INT32)VMCS_HDR_SIZE;
}

/*
 * Decodes 8-byte VMCS header into 3 little-endian DWORDs:
 *   [0] revision_id (31-bit)
 *   [1] shadow_vmcs (0 or 1)
 *   [2] abort_indicator
 */
WASM_EXPORT INT32 vmcs_header_decode(
    const BYTE *in_ptr,
    DWORD in_len,
    BYTE *out_ptr,
    DWORD out_len
) {
    DWORD dw0;
    DWORD dw1;
    if (in_ptr == NULL || out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (in_len < VMCS_HDR_SIZE || out_len < 12u) {
        return VMX_ERR_SIZE;
    }
    dw0 = vmx_rd_le32(in_ptr);
    dw1 = vmx_rd_le32(in_ptr + 4);
    vmx_wr_le32(out_ptr, dw0 & VMCS_REV_ID_MASK);
    vmx_wr_le32(out_ptr + 4, (dw0 & VMCS_SHADOW_BIT) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 8, dw1);
    return 12;
}

WASM_EXPORT const char *vmcs_abort_name(DWORD abort_code) {
    switch (abort_code) {
        case 0u: return "NO_ABORT";
        case 1u: return "VMX_ABORT_MSR_STORE";
        case 2u: return "VMX_ABORT_HOST_PDPTE_LOAD";
        case 3u: return "VMX_ABORT_CURRENT_VMCS_CORRUPT";
        case 4u: return "VMX_ABORT_MACHINE_CHECK";
        case 5u: return "VMX_ABORT_MSR_LOAD";
        default: return "VMX_ABORT_UNKNOWN";
    }
}

/* =========================================================================
 * 3. VMX control MSR allowed-0 / allowed-1 adjustment (SDM Vol. 3C App. A)
 *
 *   msr_lo (bits 31:0): allowed 0-settings (0 = may be 0, 1 = must be 1)
 *   msr_hi (bits 63:32): allowed 1-settings (1 = may be 1, 0 = must be 0)
 * ========================================================================= */

WASM_EXPORT DWORD vmx_apply_ctls(DWORD desired, DWORD msr_lo, DWORD msr_hi) {
    return (desired | msr_lo) & msr_hi;
}

WASM_EXPORT INT32 vmx_ctls_allowed(DWORD val, DWORD msr_lo, DWORD msr_hi) {
    if ((msr_lo & ~msr_hi) != 0u) {
        return 0;
    }
    if ((val & msr_lo) != msr_lo) {
        return 0;
    }
    if ((val & ~msr_hi) != 0u) {
        return 0;
    }
    return 1;
}

WASM_EXPORT DWORD vmx_ctls_forced_1(DWORD msr_lo) {
    return msr_lo;
}

WASM_EXPORT DWORD vmx_ctls_forced_0(DWORD msr_hi) {
    return ~msr_hi;
}

WASM_EXPORT DWORD vmx_ctls_flexible(DWORD msr_lo, DWORD msr_hi) {
    return msr_hi & ~msr_lo;
}

WASM_EXPORT INT32 vmx_ctls_validate_mask(DWORD msr_lo, DWORD msr_hi) {
    return (msr_lo & ~msr_hi) == 0u ? 1 : 0;
}

/* =========================================================================
 * 4. Pin-based, Primary/Secondary Proc-based, VM-Exit, VM-Entry controls
 * ========================================================================= */

/* Pin-Based VM-Execution Controls (Table 24-5) */
#define VMX_PIN_EXT_INTR_EXITING        (1u << 0)
#define VMX_PIN_NMI_EXITING             (1u << 3)
#define VMX_PIN_VIRTUAL_NMIS            (1u << 5)
#define VMX_PIN_PREEMPTION_TIMER        (1u << 6)
#define VMX_PIN_PROCESS_POSTED_INTR     (1u << 7)
#define VMX_PIN_DEFINED_MASK            (VMX_PIN_EXT_INTR_EXITING | \
                                         VMX_PIN_NMI_EXITING | \
                                         VMX_PIN_VIRTUAL_NMIS | \
                                         VMX_PIN_PREEMPTION_TIMER | \
                                         VMX_PIN_PROCESS_POSTED_INTR)

/* Primary Processor-Based VM-Execution Controls (Table 24-6) */
#define VMX_PROC1_INTR_WINDOW_EXITING   (1u << 2)
#define VMX_PROC1_USE_TSC_OFFSETTING    (1u << 3)
#define VMX_PROC1_HLT_EXITING           (1u << 7)
#define VMX_PROC1_INVLPG_EXITING        (1u << 9)
#define VMX_PROC1_MWAIT_EXITING         (1u << 10)
#define VMX_PROC1_RDPMC_EXITING         (1u << 11)
#define VMX_PROC1_RDTSC_EXITING         (1u << 12)
#define VMX_PROC1_CR3_LOAD_EXITING      (1u << 15)
#define VMX_PROC1_CR3_STORE_EXITING     (1u << 16)
#define VMX_PROC1_CR8_LOAD_EXITING      (1u << 19)
#define VMX_PROC1_CR8_STORE_EXITING     (1u << 20)
#define VMX_PROC1_USE_TPR_SHADOW        (1u << 21)
#define VMX_PROC1_NMI_WINDOW_EXITING    (1u << 22)
#define VMX_PROC1_MOV_DR_EXITING        (1u << 23)
#define VMX_PROC1_UNCOND_IO_EXITING     (1u << 24)
#define VMX_PROC1_USE_IO_BITMAPS        (1u << 25)
#define VMX_PROC1_MONITOR_TRAP_FLAG     (1u << 27)
#define VMX_PROC1_USE_MSR_BITMAPS       (1u << 28)
#define VMX_PROC1_MONITOR_EXITING       (1u << 29)
#define VMX_PROC1_PAUSE_EXITING         (1u << 30)
#define VMX_PROC1_ACTIVATE_SEC_CTRLS    (1u << 31)

/* Secondary Processor-Based VM-Execution Controls (Table 24-7) */
#define VMX_PROC2_VIRT_APIC_ACCESSES    (1u << 0)
#define VMX_PROC2_ENABLE_EPT            (1u << 1)
#define VMX_PROC2_DESC_TABLE_EXITING    (1u << 2)
#define VMX_PROC2_ENABLE_RDTSCP         (1u << 3)
#define VMX_PROC2_VIRT_X2APIC_MODE      (1u << 4)
#define VMX_PROC2_ENABLE_VPID           (1u << 5)
#define VMX_PROC2_WBINVD_EXITING        (1u << 6)
#define VMX_PROC2_UNRESTRICTED_GUEST    (1u << 7)
#define VMX_PROC2_APIC_REG_VIRT         (1u << 8)
#define VMX_PROC2_VIRT_INTR_DELIVERY    (1u << 9)
#define VMX_PROC2_PAUSE_LOOP_EXITING    (1u << 10)
#define VMX_PROC2_RDRAND_EXITING        (1u << 11)
#define VMX_PROC2_ENABLE_INVPCID        (1u << 12)
#define VMX_PROC2_ENABLE_VM_FUNCS       (1u << 13)
#define VMX_PROC2_VMCS_SHADOWING        (1u << 14)
#define VMX_PROC2_ENCLS_EXITING         (1u << 15)
#define VMX_PROC2_RDSEED_EXITING        (1u << 16)
#define VMX_PROC2_ENABLE_PML            (1u << 17)
#define VMX_PROC2_EPT_VIOLATION_VE      (1u << 18)
#define VMX_PROC2_CONCEAL_VMX_NONROOT   (1u << 19)
#define VMX_PROC2_ENABLE_XSAVES         (1u << 20)
#define VMX_PROC2_MODE_BASED_EPT_EXEC   (1u << 22)
#define VMX_PROC2_USE_TSC_SCALING       (1u << 25)

/* VM-Exit Controls (Table 24-11) */
#define VMX_EXIT_SAVE_DBG_CTRLS         (1u << 2)
#define VMX_EXIT_HOST_ADDR_SPACE_SIZE   (1u << 9)
#define VMX_EXIT_LOAD_PERF_GLOBAL_CTRL  (1u << 12)
#define VMX_EXIT_ACK_INTR_ON_EXIT       (1u << 15)
#define VMX_EXIT_SAVE_IA32_PAT          (1u << 18)
#define VMX_EXIT_LOAD_IA32_PAT          (1u << 19)
#define VMX_EXIT_SAVE_IA32_EFER         (1u << 20)
#define VMX_EXIT_LOAD_IA32_EFER         (1u << 21)
#define VMX_EXIT_SAVE_PREEMPTION_TIMER  (1u << 22)
#define VMX_EXIT_CLEAR_IA32_BNDCFGS     (1u << 23)
#define VMX_EXIT_CONCEAL_VMX_FROM_PT    (1u << 24)

/* VM-Entry Controls (Table 24-13) */
#define VMX_ENTRY_LOAD_DBG_CTRLS        (1u << 2)
#define VMX_ENTRY_IA32E_MODE_GUEST      (1u << 9)
#define VMX_ENTRY_TO_SMM                (1u << 10)
#define VMX_ENTRY_DEACTIVATE_DUAL_MON   (1u << 11)
#define VMX_ENTRY_LOAD_PERF_GLOBAL_CTRL (1u << 13)
#define VMX_ENTRY_LOAD_IA32_PAT         (1u << 14)
#define VMX_ENTRY_LOAD_IA32_EFER        (1u << 15)
#define VMX_ENTRY_LOAD_IA32_BNDCFGS     (1u << 16)
#define VMX_ENTRY_CONCEAL_VMX_FROM_PT   (1u << 17)

/* Cross-control validation error bits */
#define VMX_CVAL_ERR_SEC_NOT_ACTIVATED      (1u << 0)
#define VMX_CVAL_ERR_UG_REQUIRES_EPT        (1u << 1)
#define VMX_CVAL_ERR_PML_REQUIRES_EPT       (1u << 2)
#define VMX_CVAL_ERR_VIRT_NMI_REQUIRES_NMI  (1u << 3)
#define VMX_CVAL_ERR_NMI_WIN_REQUIRES_VNMI  (1u << 4)
#define VMX_CVAL_ERR_POSTED_INTR_DEPS       (1u << 5)
#define VMX_CVAL_ERR_VID_REQUIRES_TPR       (1u << 6)
#define VMX_CVAL_ERR_X2APIC_DEPS            (1u << 7)
#define VMX_CVAL_ERR_XSAVES_NO_SEC          (1u << 8)
#define VMX_CVAL_ERR_SAVE_TIMER_NO_TIMER    (1u << 9)
#define VMX_CVAL_ERR_APIC_REG_NO_TPR        (1u << 10)
#define VMX_CVAL_ERR_SMM_DUAL_MON           (1u << 11)

WASM_EXPORT DWORD vmx_pin_build(
    BYTE ext_intr_exit,
    BYTE nmi_exit,
    BYTE virtual_nmis,
    BYTE preemption_timer,
    BYTE posted_intr
) {
    DWORD v = 0u;
    if (ext_intr_exit != 0u)    v |= VMX_PIN_EXT_INTR_EXITING;
    if (nmi_exit != 0u)         v |= VMX_PIN_NMI_EXITING;
    if (virtual_nmis != 0u)     v |= VMX_PIN_VIRTUAL_NMIS;
    if (preemption_timer != 0u) v |= VMX_PIN_PREEMPTION_TIMER;
    if (posted_intr != 0u)      v |= VMX_PIN_PROCESS_POSTED_INTR;
    return v;
}

WASM_EXPORT DWORD vmx_proc1_build(
    BYTE hlt_exit,
    BYTE use_io_bitmaps,
    BYTE use_msr_bitmaps,
    BYTE use_tpr_shadow,
    BYTE cr3_load_exit,
    BYTE cr3_store_exit,
    BYTE activate_sec
) {
    DWORD v = 0u;
    if (hlt_exit != 0u)        v |= VMX_PROC1_HLT_EXITING;
    if (use_io_bitmaps != 0u)  v |= VMX_PROC1_USE_IO_BITMAPS;
    if (use_msr_bitmaps != 0u) v |= VMX_PROC1_USE_MSR_BITMAPS;
    if (use_tpr_shadow != 0u)  v |= VMX_PROC1_USE_TPR_SHADOW;
    if (cr3_load_exit != 0u)   v |= VMX_PROC1_CR3_LOAD_EXITING;
    if (cr3_store_exit != 0u)  v |= VMX_PROC1_CR3_STORE_EXITING;
    if (activate_sec != 0u)    v |= VMX_PROC1_ACTIVATE_SEC_CTRLS;
    return v;
}

WASM_EXPORT DWORD vmx_proc2_build(
    BYTE enable_ept,
    BYTE enable_vpid,
    BYTE enable_rdtscp,
    BYTE unrestricted_guest,
    BYTE enable_xsaves,
    BYTE enable_invpcid,
    BYTE enable_pml
) {
    DWORD v = 0u;
    if (enable_ept != 0u)         v |= VMX_PROC2_ENABLE_EPT;
    if (enable_vpid != 0u)        v |= VMX_PROC2_ENABLE_VPID;
    if (enable_rdtscp != 0u)      v |= VMX_PROC2_ENABLE_RDTSCP;
    if (unrestricted_guest != 0u) v |= VMX_PROC2_UNRESTRICTED_GUEST;
    if (enable_xsaves != 0u)      v |= VMX_PROC2_ENABLE_XSAVES;
    if (enable_invpcid != 0u)     v |= VMX_PROC2_ENABLE_INVPCID;
    if (enable_pml != 0u)         v |= VMX_PROC2_ENABLE_PML;
    return v;
}

WASM_EXPORT DWORD vmx_exit_ctrl_build(
    BYTE host_64bit,
    BYTE ack_intr_on_exit,
    BYTE save_efer,
    BYTE load_efer,
    BYTE save_pat,
    BYTE load_pat
) {
    DWORD v = 0u;
    if (host_64bit != 0u)       v |= VMX_EXIT_HOST_ADDR_SPACE_SIZE;
    if (ack_intr_on_exit != 0u) v |= VMX_EXIT_ACK_INTR_ON_EXIT;
    if (save_efer != 0u)        v |= VMX_EXIT_SAVE_IA32_EFER;
    if (load_efer != 0u)        v |= VMX_EXIT_LOAD_IA32_EFER;
    if (save_pat != 0u)         v |= VMX_EXIT_SAVE_IA32_PAT;
    if (load_pat != 0u)         v |= VMX_EXIT_LOAD_IA32_PAT;
    return v;
}

WASM_EXPORT DWORD vmx_entry_ctrl_build(
    BYTE guest_64bit,
    BYTE load_efer,
    BYTE load_pat,
    BYTE load_dbg_ctrls,
    BYTE entry_to_smm,
    BYTE deactivate_dual_mon
) {
    DWORD v = 0u;
    if (guest_64bit != 0u)         v |= VMX_ENTRY_IA32E_MODE_GUEST;
    if (load_efer != 0u)           v |= VMX_ENTRY_LOAD_IA32_EFER;
    if (load_pat != 0u)            v |= VMX_ENTRY_LOAD_IA32_PAT;
    if (load_dbg_ctrls != 0u)      v |= VMX_ENTRY_LOAD_DBG_CTRLS;
    if (entry_to_smm != 0u)        v |= VMX_ENTRY_TO_SMM;
    if (deactivate_dual_mon != 0u) v |= VMX_ENTRY_DEACTIVATE_DUAL_MON;
    return v;
}

/*
 * Validates inter-control dependencies per Intel SDM Vol. 3C Sec. 26.2.1.1.
 * Returns 0 if valid, or a bitmask of VMX_CVAL_ERR_* flags.
 */
WASM_EXPORT DWORD vmx_validate_controls(
    DWORD pin_ctls,
    DWORD proc1_ctls,
    DWORD proc2_ctls,
    DWORD exit_ctls,
    DWORD entry_ctls
) {
    DWORD errs = 0u;
    BYTE sec_active = (proc1_ctls & VMX_PROC1_ACTIVATE_SEC_CTRLS) != 0u ? 1u : 0u;
    DWORD eff_proc2 = sec_active != 0u ? proc2_ctls : 0u;

    if (sec_active == 0u && proc2_ctls != 0u) {
        errs |= VMX_CVAL_ERR_SEC_NOT_ACTIVATED;
    }
    if ((eff_proc2 & VMX_PROC2_UNRESTRICTED_GUEST) != 0u &&
        (eff_proc2 & VMX_PROC2_ENABLE_EPT) == 0u) {
        errs |= VMX_CVAL_ERR_UG_REQUIRES_EPT;
    }
    if ((eff_proc2 & VMX_PROC2_ENABLE_PML) != 0u &&
        (eff_proc2 & VMX_PROC2_ENABLE_EPT) == 0u) {
        errs |= VMX_CVAL_ERR_PML_REQUIRES_EPT;
    }
    if ((pin_ctls & VMX_PIN_VIRTUAL_NMIS) != 0u &&
        (pin_ctls & VMX_PIN_NMI_EXITING) == 0u) {
        errs |= VMX_CVAL_ERR_VIRT_NMI_REQUIRES_NMI;
    }
    if ((proc1_ctls & VMX_PROC1_NMI_WINDOW_EXITING) != 0u &&
        (pin_ctls & VMX_PIN_VIRTUAL_NMIS) == 0u) {
        errs |= VMX_CVAL_ERR_NMI_WIN_REQUIRES_VNMI;
    }
    if ((pin_ctls & VMX_PIN_PROCESS_POSTED_INTR) != 0u) {
        if ((eff_proc2 & VMX_PROC2_VIRT_INTR_DELIVERY) == 0u ||
            (exit_ctls & VMX_EXIT_ACK_INTR_ON_EXIT) == 0u) {
            errs |= VMX_CVAL_ERR_POSTED_INTR_DEPS;
        }
    }
    if ((eff_proc2 & VMX_PROC2_VIRT_INTR_DELIVERY) != 0u &&
        (proc1_ctls & VMX_PROC1_USE_TPR_SHADOW) == 0u) {
        errs |= VMX_CVAL_ERR_VID_REQUIRES_TPR;
    }
    if ((eff_proc2 & VMX_PROC2_APIC_REG_VIRT) != 0u &&
        (proc1_ctls & VMX_PROC1_USE_TPR_SHADOW) == 0u) {
        errs |= VMX_CVAL_ERR_APIC_REG_NO_TPR;
    }
    if ((eff_proc2 & VMX_PROC2_VIRT_X2APIC_MODE) != 0u) {
        if ((eff_proc2 & VMX_PROC2_VIRT_APIC_ACCESSES) != 0u ||
            (proc1_ctls & VMX_PROC1_USE_TPR_SHADOW) == 0u) {
            errs |= VMX_CVAL_ERR_X2APIC_DEPS;
        }
    }
    if ((proc2_ctls & VMX_PROC2_ENABLE_XSAVES) != 0u && sec_active == 0u) {
        errs |= VMX_CVAL_ERR_XSAVES_NO_SEC;
    }
    if ((exit_ctls & VMX_EXIT_SAVE_PREEMPTION_TIMER) != 0u &&
        (pin_ctls & VMX_PIN_PREEMPTION_TIMER) == 0u) {
        errs |= VMX_CVAL_ERR_SAVE_TIMER_NO_TIMER;
    }
    if ((entry_ctls & VMX_ENTRY_TO_SMM) != 0u &&
        (entry_ctls & VMX_ENTRY_DEACTIVATE_DUAL_MON) != 0u) {
        errs |= VMX_CVAL_ERR_SMM_DUAL_MON;
    }
    return errs;
}

WASM_EXPORT INT32 vmx_pin_validate(DWORD pin_ctls, DWORD msr_lo, DWORD msr_hi) {
    return vmx_ctls_allowed(pin_ctls, msr_lo, msr_hi);
}

WASM_EXPORT INT32 vmx_proc1_validate(DWORD proc1_ctls, DWORD msr_lo, DWORD msr_hi) {
    return vmx_ctls_allowed(proc1_ctls, msr_lo, msr_hi);
}

WASM_EXPORT INT32 vmx_proc2_validate(DWORD proc2_ctls, DWORD msr_lo, DWORD msr_hi) {
    return vmx_ctls_allowed(proc2_ctls, msr_lo, msr_hi);
}

WASM_EXPORT INT32 vmx_exit_ctrl_validate(DWORD exit_ctls, DWORD msr_lo, DWORD msr_hi) {
    return vmx_ctls_allowed(exit_ctls, msr_lo, msr_hi);
}

WASM_EXPORT INT32 vmx_entry_ctrl_validate(DWORD entry_ctls, DWORD msr_lo, DWORD msr_hi) {
    return vmx_ctls_allowed(entry_ctls, msr_lo, msr_hi);
}

/* =========================================================================
 * 5. VM-Exit Reason & Exit Qualification decoders (SDM Vol. 3C Ch. 24/27/App C)
 * ========================================================================= */

#define VMX_EXIT_BASIC_MASK             0x0000FFFFu
#define VMX_EXIT_ENCLAVE_MODE           (1u << 27)
#define VMX_EXIT_PENDING_MTF            (1u << 28)
#define VMX_EXIT_FROM_ROOT              (1u << 29)
#define VMX_EXIT_ENTRY_FAILURE          (1u << 31)

#define VMX_MAX_BASIC_EXIT_REASON       69u

static const char * const g_vmx_exit_reason_names[70] = {
    "EXCEPTION_OR_NMI",           /*  0 */
    "EXTERNAL_INTERRUPT",         /*  1 */
    "TRIPLE_FAULT",               /*  2 */
    "INIT_SIGNAL",                /*  3 */
    "SIPI",                       /*  4 */
    "IO_SMI",                     /*  5 */
    "OTHER_SMI",                  /*  6 */
    "INTERRUPT_WINDOW",           /*  7 */
    "NMI_WINDOW",                 /*  8 */
    "TASK_SWITCH",                /*  9 */
    "CPUID",                      /* 10 */
    "GETSEC",                     /* 11 */
    "HLT",                        /* 12 */
    "INVD",                       /* 13 */
    "INVLPG",                     /* 14 */
    "RDPMC",                      /* 15 */
    "RDTSC",                      /* 16 */
    "RSM",                        /* 17 */
    "VMCALL",                     /* 18 */
    "VMCLEAR",                    /* 19 */
    "VMLAUNCH",                   /* 20 */
    "VMPTRLD",                    /* 21 */
    "VMPTRST",                    /* 22 */
    "VMREAD",                     /* 23 */
    "VMRESUME",                   /* 24 */
    "VMWRITE",                    /* 25 */
    "VMXOFF",                     /* 26 */
    "VMXON",                      /* 27 */
    "CR_ACCESS",                  /* 28 */
    "DR_ACCESS",                  /* 29 */
    "IO_INSTRUCTION",             /* 30 */
    "RDMSR",                      /* 31 */
    "WRMSR",                      /* 32 */
    "INVALID_GUEST_STATE",        /* 33 */
    "MSR_LOADING_FAILURE",        /* 34 */
    "RESERVED_35",                /* 35 */
    "MWAIT",                      /* 36 */
    "MONITOR_TRAP_FLAG",          /* 37 */
    "RESERVED_38",                /* 38 */
    "MONITOR",                    /* 39 */
    "PAUSE",                      /* 40 */
    "MACHINE_CHECK_ENTRY_FAIL",   /* 41 */
    "RESERVED_42",                /* 42 */
    "TPR_BELOW_THRESHOLD",        /* 43 */
    "APIC_ACCESS",                /* 44 */
    "VIRTUALIZED_EOI",            /* 45 */
    "GDTR_IDTR_ACCESS",           /* 46 */
    "LDTR_TR_ACCESS",             /* 47 */
    "EPT_VIOLATION",              /* 48 */
    "EPT_MISCONFIGURATION",       /* 49 */
    "INVEPT",                     /* 50 */
    "RDTSCP",                     /* 51 */
    "PREEMPTION_TIMER_EXPIRED",   /* 52 */
    "INVVPID",                    /* 53 */
    "WBINVD",                     /* 54 */
    "XSETBV",                     /* 55 */
    "APIC_WRITE",                 /* 56 */
    "RDRAND",                     /* 57 */
    "INVPCID",                    /* 58 */
    "VMFUNC",                     /* 59 */
    "ENCLS",                      /* 60 */
    "RDSEED",                     /* 61 */
    "PML_FULL",                   /* 62 */
    "XSAVES",                     /* 63 */
    "XRSTORS",                    /* 64 */
    "RESERVED_65",                /* 65 */
    "RESERVED_66",                /* 66 */
    "UMWAIT",                     /* 67 */
    "TPAUSE",                     /* 68 */
    "RESERVED_69"                 /* 69 */
};

WASM_EXPORT DWORD vmx_exit_reason_encode(
    DWORD basic_reason,
    BYTE pending_mtf,
    BYTE from_root,
    BYTE entry_failure
) {
    DWORD v = basic_reason & VMX_EXIT_BASIC_MASK;
    if (pending_mtf != 0u)   v |= VMX_EXIT_PENDING_MTF;
    if (from_root != 0u)     v |= VMX_EXIT_FROM_ROOT;
    if (entry_failure != 0u) v |= VMX_EXIT_ENTRY_FAILURE;
    return v;
}

/*
 * Decodes 32-bit VM-Exit Reason into 5 DWORDs:
 *   [0] basic_reason (0..69)
 *   [1] pending_mtf (0/1)
 *   [2] from_root (0/1)
 *   [3] entry_failure (0/1)
 *   [4] enclave_mode (0/1)
 */
WASM_EXPORT INT32 vmx_exit_reason_decode(DWORD raw, BYTE *out_ptr, DWORD out_len) {
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 20u) {
        return VMX_ERR_SIZE;
    }
    vmx_wr_le32(out_ptr + 0, raw & VMX_EXIT_BASIC_MASK);
    vmx_wr_le32(out_ptr + 4, (raw & VMX_EXIT_PENDING_MTF) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 8, (raw & VMX_EXIT_FROM_ROOT) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 12, (raw & VMX_EXIT_ENTRY_FAILURE) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 16, (raw & VMX_EXIT_ENCLAVE_MODE) != 0u ? 1u : 0u);
    return 20;
}

WASM_EXPORT const char *vmx_exit_reason_name(DWORD basic_reason) {
    if (basic_reason > VMX_MAX_BASIC_EXIT_REASON) {
        return "UNKNOWN_EXIT_REASON";
    }
    return g_vmx_exit_reason_names[basic_reason];
}

/*
 * Exit qualification: CR access (Table 27-3).
 * Writes 5 DWORDs:
 *   [0] cr_num (0, 3, 4, 8)
 *   [1] access_type (0=MOV to CR, 1=MOV from CR, 2=CLTS, 3=LMSW)
 *   [2] lmsw_operand_type (0=reg, 1=mem)
 *   [3] gpr (0=RAX .. 15=R15)
 *   [4] lmsw_source_data (bits 31:16)
 */
WASM_EXPORT INT32 vmx_qual_decode_cr(DWORD qual_lo, BYTE *out_ptr, DWORD out_len) {
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 20u) {
        return VMX_ERR_SIZE;
    }
    vmx_wr_le32(out_ptr + 0, qual_lo & 0xFu);
    vmx_wr_le32(out_ptr + 4, (qual_lo >> 4) & 0x3u);
    vmx_wr_le32(out_ptr + 8, (qual_lo >> 6) & 0x1u);
    vmx_wr_le32(out_ptr + 12, (qual_lo >> 8) & 0xFu);
    vmx_wr_le32(out_ptr + 16, (qual_lo >> 16) & 0xFFFFu);
    return 20;
}

/*
 * Exit qualification: I/O instruction (Table 27-5).
 * Writes 6 DWORDs:
 *   [0] size_bytes (1, 2, 4; 0 if invalid raw code)
 *   [1] dir_in (0=OUT, 1=IN)
 *   [2] string_op (0/1)
 *   [3] rep_prefix (0/1)
 *   [4] operand_imm (0=DX, 1=imm)
 *   [5] port (0..65535)
 */
WASM_EXPORT INT32 vmx_qual_decode_io(DWORD qual_lo, BYTE *out_ptr, DWORD out_len) {
    DWORD sz_code = qual_lo & 0x7u;
    DWORD sz_bytes = 0u;
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 24u) {
        return VMX_ERR_SIZE;
    }
    if (sz_code == 0u) sz_bytes = 1u;
    else if (sz_code == 1u) sz_bytes = 2u;
    else if (sz_code == 3u) sz_bytes = 4u;

    vmx_wr_le32(out_ptr + 0, sz_bytes);
    vmx_wr_le32(out_ptr + 4, (qual_lo >> 3) & 0x1u);
    vmx_wr_le32(out_ptr + 8, (qual_lo >> 4) & 0x1u);
    vmx_wr_le32(out_ptr + 12, (qual_lo >> 5) & 0x1u);
    vmx_wr_le32(out_ptr + 16, (qual_lo >> 6) & 0x1u);
    vmx_wr_le32(out_ptr + 20, (qual_lo >> 16) & 0xFFFFu);
    return 24;
}

/*
 * Exit qualification: EPT violation (Table 27-7).
 * Writes 10 DWORDs:
 *   [0] data_read
 *   [1] data_write
 *   [2] instr_fetch
 *   [3] ept_readable
 *   [4] ept_writable
 *   [5] ept_executable
 *   [6] ept_exec_usermode
 *   [7] gla_valid
 *   [8] caused_by_translation
 *   [9] nmi_unblocking_iret
 */
WASM_EXPORT INT32 vmx_qual_decode_ept_violation(DWORD qual_lo, BYTE *out_ptr, DWORD out_len) {
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 40u) {
        return VMX_ERR_SIZE;
    }
    vmx_wr_le32(out_ptr + 0,  (qual_lo >> 0) & 0x1u);
    vmx_wr_le32(out_ptr + 4,  (qual_lo >> 1) & 0x1u);
    vmx_wr_le32(out_ptr + 8,  (qual_lo >> 2) & 0x1u);
    vmx_wr_le32(out_ptr + 12, (qual_lo >> 3) & 0x1u);
    vmx_wr_le32(out_ptr + 16, (qual_lo >> 4) & 0x1u);
    vmx_wr_le32(out_ptr + 20, (qual_lo >> 5) & 0x1u);
    vmx_wr_le32(out_ptr + 24, (qual_lo >> 6) & 0x1u);
    vmx_wr_le32(out_ptr + 28, (qual_lo >> 7) & 0x1u);
    vmx_wr_le32(out_ptr + 32, (qual_lo >> 8) & 0x1u);
    vmx_wr_le32(out_ptr + 36, (qual_lo >> 12) & 0x1u);
    return 40;
}

/*
 * Exit qualification: APIC access (Table 27-6).
 * Writes 3 DWORDs:
 *   [0] offset (bits 11:0)
 *   [1] access_type (bits 15:12)
 *   [2] is_linear (1 if access_type <= 3, else 0)
 */
WASM_EXPORT INT32 vmx_qual_decode_apic_access(DWORD qual_lo, BYTE *out_ptr, DWORD out_len) {
    DWORD atype = (qual_lo >> 12) & 0xFu;
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 12u) {
        return VMX_ERR_SIZE;
    }
    vmx_wr_le32(out_ptr + 0, qual_lo & 0xFFFu);
    vmx_wr_le32(out_ptr + 4, atype);
    vmx_wr_le32(out_ptr + 8, atype <= 3u ? 1u : 0u);
    return 12;
}

/*
 * Classify MSR index for RDMSR (exit 31) / WRMSR (exit 32) handling.
 * Returns category code:
 *   0 = OTHER
 *   1 = IA32_VMX_CAPABILITY (0x480..0x492)
 *   2 = IA32_APIC_BASE / X2APIC (0x1B or 0x800..0x8FF)
 *   3 = SYSENTER (0x174..0x176)
 *   4 = IA32_PAT / EFER / FS_BASE / GS_BASE / KERNEL_GS_BASE
 */
WASM_EXPORT DWORD vmx_classify_msr(DWORD msr_index) {
    if (msr_index >= 0x480u && msr_index <= 0x492u) {
        return 1u;
    }
    if (msr_index == 0x1Bu || (msr_index >= 0x800u && msr_index <= 0x8FFu)) {
        return 2u;
    }
    if (msr_index >= 0x174u && msr_index <= 0x176u) {
        return 3u;
    }
    if (msr_index == 0x277u || msr_index == 0xC0000080u ||
        msr_index == 0xC0000100u || msr_index == 0xC0000101u ||
        msr_index == 0xC0000102u) {
        return 4u;
    }
    return 0u;
}

/*
 * CPUID/MSR exit info packer:
 * Writes 3 DWORDs:
 *   [0] basic_reason (10=CPUID, 31=RDMSR, 32=WRMSR)
 *   [1] reg_a (CPUID leaf or MSR index)
 *   [2] reg_c (CPUID subleaf, or MSR classification code)
 */
WASM_EXPORT INT32 vmx_qual_decode_cpuid_msr(
    DWORD basic_reason,
    DWORD reg_a,
    DWORD reg_c,
    BYTE *out_ptr,
    DWORD out_len
) {
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 12u) {
        return VMX_ERR_SIZE;
    }
    if (basic_reason != 10u && basic_reason != 31u && basic_reason != 32u) {
        return VMX_ERR_BAD_PARAM;
    }
    vmx_wr_le32(out_ptr + 0, basic_reason);
    vmx_wr_le32(out_ptr + 4, reg_a);
    if (basic_reason == 10u) {
        vmx_wr_le32(out_ptr + 8, reg_c);
    } else {
        vmx_wr_le32(out_ptr + 8, vmx_classify_msr(reg_a));
    }
    return 12;
}

/* =========================================================================
 * 6. VM-Entry / VM-Exit Interruption-Information (SDM Vol. 3C 24.8.3, 24.9.2)
 *
 *   Bits 7:0:   Vector
 *   Bits 10:8:  Interruption type (0=ext, 2=NMI, 3=hw exc, 4=sw int,
 *               5=priv sw exc, 6=sw exc, 7=other event)
 *   Bit  11:    Deliver error code / error code valid
 *   Bit  12:    NMI unblocking due to IRET (VM-exit only)
 *   Bits 30:13: Reserved (must be 0)
 *   Bit  31:    Valid
 * ========================================================================= */

#define VMX_INTR_TYPE_EXT               0u
#define VMX_INTR_TYPE_NMI               2u
#define VMX_INTR_TYPE_HW_EXC            3u
#define VMX_INTR_TYPE_SW_INT            4u
#define VMX_INTR_TYPE_PRIV_SW_EXC       5u
#define VMX_INTR_TYPE_SW_EXC            6u
#define VMX_INTR_TYPE_OTHER_EVENT       7u

#define VMX_INTR_DELIVER_ERR            (1u << 11)
#define VMX_INTR_NMI_UNBLOCK            (1u << 12)
#define VMX_INTR_VALID                  (1u << 31)
#define VMX_INTR_ENTRY_RESERVED_MASK    0x7FFFF000u

WASM_EXPORT BYTE vmx_vector_has_error_code(BYTE vector) {
    switch (vector) {
        case 8u:  /* #DF */
        case 10u: /* #TS */
        case 11u: /* #NP */
        case 12u: /* #SS */
        case 13u: /* #GP */
        case 14u: /* #PF */
        case 17u: /* #AC */
        case 21u: /* #CP */
        case 30u: /* #SX */
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT DWORD vmx_intr_info_encode(
    BYTE vector,
    BYTE intr_type,
    BYTE deliver_err,
    BYTE nmi_unblock,
    BYTE valid
) {
    DWORD v = (DWORD)vector | (((DWORD)intr_type & 0x7u) << 8);
    if (deliver_err != 0u) v |= VMX_INTR_DELIVER_ERR;
    if (nmi_unblock != 0u) v |= VMX_INTR_NMI_UNBLOCK;
    if (valid != 0u)       v |= VMX_INTR_VALID;
    return v;
}

/*
 * Decodes VM-Entry / VM-Exit Interruption-Information into 5 DWORDs:
 *   [0] vector (0..255)
 *   [1] intr_type (0..7)
 *   [2] deliver_err (0/1)
 *   [3] nmi_unblock (0/1)
 *   [4] valid (0/1)
 */
WASM_EXPORT INT32 vmx_intr_info_decode(DWORD raw, BYTE *out_ptr, DWORD out_len) {
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 20u) {
        return VMX_ERR_SIZE;
    }
    vmx_wr_le32(out_ptr + 0, raw & 0xFFu);
    vmx_wr_le32(out_ptr + 4, (raw >> 8) & 0x7u);
    vmx_wr_le32(out_ptr + 8, (raw & VMX_INTR_DELIVER_ERR) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 12, (raw & VMX_INTR_NMI_UNBLOCK) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 16, (raw & VMX_INTR_VALID) != 0u ? 1u : 0u);
    return 20;
}

WASM_EXPORT INT32 vmx_intr_info_is_valid_entry(DWORD raw) {
    DWORD vector = raw & 0xFFu;
    DWORD itype = (raw >> 8) & 0x7u;
    BYTE deliv = (raw & VMX_INTR_DELIVER_ERR) != 0u ? 1u : 0u;

    if ((raw & VMX_INTR_VALID) == 0u) {
        return 1;
    }
    if ((raw & VMX_INTR_ENTRY_RESERVED_MASK) != 0u) {
        return 0;
    }
    if (itype == 1u) {
        return 0;
    }
    if (itype == VMX_INTR_TYPE_NMI && vector != 2u) {
        return 0;
    }
    if (itype == VMX_INTR_TYPE_HW_EXC && vector > 31u) {
        return 0;
    }
    if (itype != VMX_INTR_TYPE_HW_EXC && deliv != 0u) {
        return 0;
    }
    return 1;
}

WASM_EXPORT const char *vmx_intr_type_name(BYTE intr_type) {
    switch (intr_type & 0x7u) {
        case VMX_INTR_TYPE_EXT:         return "EXTERNAL_INTERRUPT";
        case 1u:                        return "RESERVED_1";
        case VMX_INTR_TYPE_NMI:         return "NMI";
        case VMX_INTR_TYPE_HW_EXC:      return "HARDWARE_EXCEPTION";
        case VMX_INTR_TYPE_SW_INT:      return "SOFTWARE_INTERRUPT";
        case VMX_INTR_TYPE_PRIV_SW_EXC: return "PRIV_SW_EXCEPTION";
        case VMX_INTR_TYPE_SW_EXC:      return "SOFTWARE_EXCEPTION";
        case VMX_INTR_TYPE_OTHER_EVENT: return "OTHER_EVENT";
        default:                        return "UNKNOWN";
    }
}

/* =========================================================================
 * 7. EPT 8-byte entry encode / decode (SDM Vol. 3C Sec. 28.2.2)
 *
 *   Bit  0:     Read (R)
 *   Bit  1:     Write (W)
 *   Bit  2:     Execute (X)
 *   Bits 5:3:   EPT memory type (0=UC, 1=WC, 4=WT, 5=WP, 6=WB)
 *   Bit  6:     Ignore PAT (IPAT)
 *   Bit  7:     Large page (1 GiB PDPTE / 2 MiB PDE)
 *   Bit  8:     Accessed (A)
 *   Bit  9:     Dirty (D)
 *   Bit  10:    User-mode execute (XU)
 *   Bits 51:12: Physical address (4 KiB aligned; lo[31:12] + hi[19:0])
 *   Bit  63:    Suppress #VE
 * ========================================================================= */

#define EPT_READ                        (1u << 0)
#define EPT_WRITE                       (1u << 1)
#define EPT_EXEC                        (1u << 2)
#define EPT_MT_SHIFT                    3u
#define EPT_MT_MASK                     0x7u
#define EPT_IGNORE_PAT                  (1u << 6)
#define EPT_LARGE_PAGE                  (1u << 7)
#define EPT_ACCESSED                    (1u << 8)
#define EPT_DIRTY                       (1u << 9)
#define EPT_USER_EXEC                   (1u << 10)
#define EPT_PHYS_LO_MASK                0xFFFFF000u
#define EPT_PHYS_HI_MASK                0x000FFFFFu
#define EPT_SUPPRESS_VE_HI              (1u << 31) /* bit 63 */

WASM_EXPORT INT32 ept_entry_encode(
    DWORD phys_lo,
    DWORD phys_hi,
    BYTE read,
    BYTE write,
    BYTE exec,
    BYTE mem_type,
    BYTE ignore_pat,
    BYTE large_page,
    BYTE accessed,
    BYTE dirty,
    BYTE *out_ptr,
    DWORD out_len
) {
    DWORD lo;
    DWORD hi;
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 8u) {
        return VMX_ERR_SIZE;
    }
    if ((phys_lo & 0xFFFu) != 0u) {
        return VMX_ERR_ALIGN;
    }
    if ((phys_hi & ~EPT_PHYS_HI_MASK) != 0u) {
        return VMX_ERR_BAD_PARAM;
    }
    lo = phys_lo & EPT_PHYS_LO_MASK;
    hi = phys_hi & EPT_PHYS_HI_MASK;
    if (read != 0u)       lo |= EPT_READ;
    if (write != 0u)      lo |= EPT_WRITE;
    if (exec != 0u)       lo |= EPT_EXEC;
    lo |= ((DWORD)mem_type & EPT_MT_MASK) << EPT_MT_SHIFT;
    if (ignore_pat != 0u) lo |= EPT_IGNORE_PAT;
    if (large_page != 0u) lo |= EPT_LARGE_PAGE;
    if (accessed != 0u)   lo |= EPT_ACCESSED;
    if (dirty != 0u)      lo |= EPT_DIRTY;

    vmx_wr_le32(out_ptr + 0, lo);
    vmx_wr_le32(out_ptr + 4, hi);
    return 8;
}

WASM_EXPORT INT32 ept_entry_encode_ex(
    DWORD phys_lo,
    DWORD phys_hi,
    DWORD lo_flags,
    BYTE suppress_ve,
    BYTE *out_ptr,
    DWORD out_len
) {
    DWORD lo;
    DWORD hi;
    if (out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (out_len < 8u) {
        return VMX_ERR_SIZE;
    }
    if ((phys_lo & 0xFFFu) != 0u) {
        return VMX_ERR_ALIGN;
    }
    if ((phys_hi & ~EPT_PHYS_HI_MASK) != 0u) {
        return VMX_ERR_BAD_PARAM;
    }
    lo = (phys_lo & EPT_PHYS_LO_MASK) | (lo_flags & 0x7FFu);
    hi = phys_hi & EPT_PHYS_HI_MASK;
    if (suppress_ve != 0u) {
        hi |= EPT_SUPPRESS_VE_HI;
    }
    vmx_wr_le32(out_ptr + 0, lo);
    vmx_wr_le32(out_ptr + 4, hi);
    return 8;
}

/*
 * Decodes 8-byte EPT entry into 12 DWORDs:
 *   [0]  phys_lo (bits 31:12, aligned)
 *   [1]  phys_hi (bits 51:32)
 *   [2]  read
 *   [3]  write
 *   [4]  exec
 *   [5]  mem_type (0..7)
 *   [6]  ignore_pat
 *   [7]  large_page
 *   [8]  accessed
 *   [9]  dirty
 *   [10] user_exec (bit 10)
 *   [11] suppress_ve (bit 63)
 */
WASM_EXPORT INT32 ept_entry_decode(
    const BYTE *in_ptr,
    DWORD in_len,
    BYTE *out_ptr,
    DWORD out_len
) {
    DWORD lo;
    DWORD hi;
    if (in_ptr == NULL || out_ptr == NULL) {
        return VMX_ERR_NULL;
    }
    if (in_len < 8u || out_len < 48u) {
        return VMX_ERR_SIZE;
    }
    lo = vmx_rd_le32(in_ptr + 0);
    hi = vmx_rd_le32(in_ptr + 4);

    vmx_wr_le32(out_ptr + 0,  lo & EPT_PHYS_LO_MASK);
    vmx_wr_le32(out_ptr + 4,  hi & EPT_PHYS_HI_MASK);
    vmx_wr_le32(out_ptr + 8,  (lo & EPT_READ) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 12, (lo & EPT_WRITE) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 16, (lo & EPT_EXEC) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 20, (lo >> EPT_MT_SHIFT) & EPT_MT_MASK);
    vmx_wr_le32(out_ptr + 24, (lo & EPT_IGNORE_PAT) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 28, (lo & EPT_LARGE_PAGE) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 32, (lo & EPT_ACCESSED) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 36, (lo & EPT_DIRTY) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 40, (lo & EPT_USER_EXEC) != 0u ? 1u : 0u);
    vmx_wr_le32(out_ptr + 44, (hi & EPT_SUPPRESS_VE_HI) != 0u ? 1u : 0u);
    return 48;
}

WASM_EXPORT INT32 ept_entry_is_present(const BYTE *in_ptr, DWORD in_len) {
    DWORD lo;
    if (in_ptr == NULL || in_len < 8u) {
        return 0;
    }
    lo = vmx_rd_le32(in_ptr);
    return (lo & (EPT_READ | EPT_WRITE | EPT_EXEC)) != 0u ? 1 : 0;
}

/*
 * Checks EPT misconfiguration conditions (SDM Vol. 3C Sec. 28.2.3.1).
 * Returns 1 if misconfigured, 0 if valid or not-present.
 */
WASM_EXPORT INT32 ept_entry_is_misconfig(
    const BYTE *in_ptr,
    DWORD in_len,
    BYTE max_phys_bits,
    BYTE is_leaf
) {
    DWORD lo;
    DWORD hi;
    DWORD mt;
    DWORD r;
    DWORD w;
    if (in_ptr == NULL || in_len < 8u) {
        return 1;
    }
    lo = vmx_rd_le32(in_ptr + 0);
    hi = vmx_rd_le32(in_ptr + 4);
    r = (lo & EPT_READ) != 0u ? 1u : 0u;
    w = (lo & EPT_WRITE) != 0u ? 1u : 0u;

    /* Not-present entry: R=W=X=0 is not misconfigured */
    if ((lo & (EPT_READ | EPT_WRITE | EPT_EXEC)) == 0u) {
        return 0;
    }
    /* Write without read is always misconfigured */
    if (w != 0u && r == 0u) {
        return 1;
    }
    /* Check physical address bits above max_phys_bits (within bits 51:32) */
    if (max_phys_bits > 32u && max_phys_bits < 52u) {
        DWORD allowed_hi = (1u << (max_phys_bits - 32u)) - 1u;
        if ((hi & EPT_PHYS_HI_MASK & ~allowed_hi) != 0u) {
            return 1;
        }
    }
    /* Leaf entry memory type must be 0(UC), 1(WC), 4(WT), 5(WP), or 6(WB) */
    if (is_leaf != 0u) {
        mt = (lo >> EPT_MT_SHIFT) & EPT_MT_MASK;
        if (mt == 2u || mt == 3u || mt == 7u) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT const char *ept_mem_type_name(BYTE mem_type) {
    switch (mem_type & 0x7u) {
        case 0u: return "UC";
        case 1u: return "WC";
        case 4u: return "WT";
        case 5u: return "WP";
        case 6u: return "WB";
        default: return "RESERVED";
    }
}

/* Helper to clear internal scratch buffer cleanly without memset import */
WASM_EXPORT void vmx_reset_buffers(void) {
    vmx_zero(g_vmx_scratch, VMX_SCRATCH_SIZE);
    vmx_zero(g_vmx_out, VMX_OUT_SIZE);
}
