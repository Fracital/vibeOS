/*
 * Standalone freestanding wasm32 AMD-V SVM VMCB control area, state-save area,
 * VMEXIT classifier, IOIO EXITINFO1 decoder, EVENTINJ/EXITINTINFO codec, and
 * Nested Page Table (NPT) entry/fault codec.
 *
 * Specifications:
 *   - AMD64 Architecture Programmer's Manual, Volume 2: System Programming:
 *       Chapter 15  Secure Virtual Machine (SVM)
 *       Section 15.5  VMRUN Instruction
 *       Section 15.7  Intercepts
 *       Section 15.10 IOIO Intercepts
 *       Section 15.11 MSR Intercepts
 *       Section 15.15 VMCB Clean Bits
 *       Section 15.20 Event Injection
 *       Section 15.25 Nested Paging (NPT)
 *       Appendix B    Layout of VMCB
 *       Appendix C    SVM Intercept Exit Codes
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - Exported 8-bit parameters use BYTE (uint8_t) to avoid signext i8.
 *   - Pure 32-bit halves for 64-bit values to avoid __multi3 imports.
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

#define SVM_MODULE_VERSION              0x00020F00u /* AMD64 APM Vol. 2 Ch. 15 */
#define SVM_VMCB_SIZE                   4096u
#define SVM_CONTROL_AREA_SIZE           1024u       /* 0x000..0x3FF */
#define SVM_STATE_SAVE_OFFSET           0x400u      /* 0x400..0xFFF */
#define SVM_STATE_SAVE_MIN_END          0x698u      /* end of LASTEXCPTO */
#define SVM_SCRATCH_SIZE                1024u
#define SVM_OUT_SIZE                    1024u

static BYTE g_svm_vmcb[SVM_VMCB_SIZE];
static BYTE g_svm_scratch[SVM_SCRATCH_SIZE];
static BYTE g_svm_out[SVM_OUT_SIZE];

/* ---- Status / error codes ---- */

#define SVM_OK                          0
#define SVM_ERR_NULL                    (-1)
#define SVM_ERR_SIZE                    (-2)
#define SVM_ERR_BAD_PARAM               (-3)
#define SVM_ERR_ALIGN                   (-4)
#define SVM_ERR_INVALID_VMCB            (-5)
#define SVM_ERR_INVALID_EVENT           (-6)

/* ---- VMCB Control Area offsets (0x000..0x3FF) ---- */

#define SVM_CTRL_INTERCEPT_CR           0x000u /* [15:0] rd, [31:16] wr */
#define SVM_CTRL_INTERCEPT_DR           0x004u /* [15:0] rd, [31:16] wr */
#define SVM_CTRL_INTERCEPT_EXCEPTION    0x008u /* [31:0] vector 0..31 */
#define SVM_CTRL_INTERCEPT_MISC3        0x00Cu /* intercept vector 3 */
#define SVM_CTRL_INTERCEPT_MISC4        0x010u /* intercept vector 4 */
#define SVM_CTRL_INTERCEPT_MISC5        0x014u /* intercept vector 5 */
#define SVM_CTRL_PAUSE_FILTER_THRESH    0x03Cu /* 16-bit */
#define SVM_CTRL_PAUSE_FILTER_COUNT     0x03Eu /* 16-bit */
#define SVM_CTRL_IOPM_BASE_PA           0x040u /* 64-bit, 4 KiB aligned */
#define SVM_CTRL_MSRPM_BASE_PA          0x048u /* 64-bit, 4 KiB aligned */
#define SVM_CTRL_TSC_OFFSET             0x050u /* 64-bit */
#define SVM_CTRL_GUEST_ASID             0x058u /* 32-bit */
#define SVM_CTRL_TLB_CONTROL            0x05Cu /* 8-bit */
#define SVM_CTRL_V_INTR                 0x060u /* 64-bit virtual interrupt ctrl */
#define SVM_CTRL_INTERRUPT_SHADOW       0x068u /* 64-bit */
#define SVM_CTRL_EXITCODE               0x070u /* 64-bit */
#define SVM_CTRL_EXITINFO1              0x078u /* 64-bit */
#define SVM_CTRL_EXITINFO2              0x080u /* 64-bit */
#define SVM_CTRL_EXITINTINFO            0x088u /* 64-bit */
#define SVM_CTRL_NP_ENABLE              0x090u /* 64-bit */
#define SVM_CTRL_AVIC_APIC_BAR          0x098u /* 64-bit */
#define SVM_CTRL_GHCB_PA                0x0A0u /* 64-bit */
#define SVM_CTRL_EVENTINJ               0x0A8u /* 64-bit */
#define SVM_CTRL_N_CR3                  0x0B0u /* 64-bit */
#define SVM_CTRL_LBR_VIRT_ENABLE        0x0B8u /* 64-bit */
#define SVM_CTRL_CLEAN_BITS             0x0C0u /* 32-bit */
#define SVM_CTRL_NEXT_RIP               0x0C8u /* 64-bit */
#define SVM_CTRL_NUM_BYTES_FETCHED      0x0D0u /* 8-bit */
#define SVM_CTRL_GUEST_INSN_BYTES       0x0D1u /* 15 bytes */
#define SVM_CTRL_AVIC_BACKING_PAGE      0x0E0u /* 64-bit */
#define SVM_CTRL_AVIC_LOGICAL_TABLE     0x0F0u /* 64-bit */
#define SVM_CTRL_AVIC_PHYSICAL_TABLE    0x0F8u /* 64-bit */
#define SVM_CTRL_VMSA_PTR               0x108u /* 64-bit */

/* ---- Misc Intercept Vector 3 bits (0x00C) ---- */

#define SVM_INT3_INTR                   (1u << 0)
#define SVM_INT3_NMI                    (1u << 1)
#define SVM_INT3_SMI                    (1u << 2)
#define SVM_INT3_INIT                   (1u << 3)
#define SVM_INT3_VINTR                  (1u << 4)
#define SVM_INT3_CR0_SEL_WRITE          (1u << 5)
#define SVM_INT3_IDTR_READ              (1u << 6)
#define SVM_INT3_GDTR_READ              (1u << 7)
#define SVM_INT3_LDTR_READ              (1u << 8)
#define SVM_INT3_TR_READ                (1u << 9)
#define SVM_INT3_IDTR_WRITE             (1u << 10)
#define SVM_INT3_GDTR_WRITE             (1u << 11)
#define SVM_INT3_LDTR_WRITE             (1u << 12)
#define SVM_INT3_TR_WRITE               (1u << 13)
#define SVM_INT3_RDTSC                  (1u << 14)
#define SVM_INT3_RDPMC                  (1u << 15)
#define SVM_INT3_PUSHF                  (1u << 16)
#define SVM_INT3_POPF                   (1u << 17)
#define SVM_INT3_CPUID                  (1u << 18)
#define SVM_INT3_RSM                    (1u << 19)
#define SVM_INT3_IRET                   (1u << 20)
#define SVM_INT3_INTN                   (1u << 21)
#define SVM_INT3_INVD                   (1u << 22)
#define SVM_INT3_PAUSE                  (1u << 23)
#define SVM_INT3_HLT                    (1u << 24)
#define SVM_INT3_INVLPG                 (1u << 25)
#define SVM_INT3_INVLPGA                (1u << 26)
#define SVM_INT3_IOIO_PROT              (1u << 27)
#define SVM_INT3_MSR_PROT               (1u << 28)
#define SVM_INT3_TASK_SWITCH            (1u << 29)
#define SVM_INT3_FERR_FREEZE            (1u << 30)
#define SVM_INT3_SHUTDOWN               (1u << 31)

/* ---- Misc Intercept Vector 4 bits (0x010) ---- */

#define SVM_INT4_VMRUN                  (1u << 0)
#define SVM_INT4_VMMCALL                (1u << 1)
#define SVM_INT4_VMLOAD                 (1u << 2)
#define SVM_INT4_VMSAVE                 (1u << 3)
#define SVM_INT4_STGI                   (1u << 4)
#define SVM_INT4_CLGI                   (1u << 5)
#define SVM_INT4_SKINIT                 (1u << 6)
#define SVM_INT4_RDTSCP                 (1u << 7)
#define SVM_INT4_ICEBP                  (1u << 8)
#define SVM_INT4_WBINVD                 (1u << 9)
#define SVM_INT4_MONITOR                (1u << 10)
#define SVM_INT4_MWAIT                  (1u << 11)
#define SVM_INT4_MWAIT_COND             (1u << 12)
#define SVM_INT4_XSETBV                 (1u << 13)
#define SVM_INT4_RDPRU                  (1u << 14)
#define SVM_INT4_EFER_WRITE_TRAP        (1u << 15)

/* ---- Misc Intercept Vector 5 bits (0x014) ---- */

#define SVM_INT5_INVLPGB                (1u << 0)
#define SVM_INT5_INVLPGB_ILLEGAL        (1u << 1)
#define SVM_INT5_INVPCID                (1u << 2)
#define SVM_INT5_MCOMMIT                (1u << 3)
#define SVM_INT5_TLBSYNC                (1u << 4)
#define SVM_INT5_BUS_LOCK               (1u << 5)
#define SVM_INT5_IDLE_HLT               (1u << 6)

/* ---- TLB_CONTROL values (0x05C) ---- */

#define SVM_TLB_CTRL_DO_NOTHING         0u
#define SVM_TLB_CTRL_FLUSH_ALL          1u
#define SVM_TLB_CTRL_FLUSH_ASID         3u
#define SVM_TLB_CTRL_FLUSH_ASID_NONGLBL 7u

/* ---- Virtual Interrupt Control bits (0x060) ---- */

#define SVM_VINTR_TPR_MASK              0xFFu
#define SVM_VINTR_IRQ_BIT               (1u << 8)
#define SVM_VINTR_VGIF_BIT              (1u << 9)
#define SVM_VINTR_PRIO_SHIFT            16u
#define SVM_VINTR_PRIO_MASK             0x0Fu
#define SVM_VINTR_IGN_TPR_BIT           (1u << 20)
#define SVM_VINTR_MASKING_BIT           (1u << 24)
#define SVM_VINTR_VGIF_ENABLE_BIT       (1u << 25)
#define SVM_VINTR_AVIC_ENABLE_BIT       (1u << 31)

/* ---- VMCB Clean bits (0x0C0) ---- */

#define SVM_CLEAN_INTERCEPTS            (1u << 0)
#define SVM_CLEAN_IOPM                  (1u << 1)
#define SVM_CLEAN_ASID                  (1u << 2)
#define SVM_CLEAN_TPR                   (1u << 3)
#define SVM_CLEAN_NP                    (1u << 4)
#define SVM_CLEAN_CRX                   (1u << 5)
#define SVM_CLEAN_DRX                   (1u << 6)
#define SVM_CLEAN_DT                    (1u << 7)
#define SVM_CLEAN_SEG                   (1u << 8)
#define SVM_CLEAN_CR2                   (1u << 9)
#define SVM_CLEAN_LBR                   (1u << 10)
#define SVM_CLEAN_AVIC                  (1u << 11)
#define SVM_CLEAN_CET                   (1u << 12)

/* ---- VMCB State-Save Area offsets (0x400..0x697) ---- */

#define SVM_SEG_ES                      0u
#define SVM_SEG_CS                      1u
#define SVM_SEG_SS                      2u
#define SVM_SEG_DS                      3u
#define SVM_SEG_FS                      4u
#define SVM_SEG_GS                      5u
#define SVM_SEG_GDTR                    6u
#define SVM_SEG_LDTR                    7u
#define SVM_SEG_IDTR                    8u
#define SVM_SEG_TR                      9u
#define SVM_SEG_COUNT                   10u

#define SVM_SAVE_SEG_BASE               0x400u /* 10 * 16 bytes -> 0x400..0x49F */
#define SVM_SAVE_CPL                    0x4CBu /* 8-bit */
#define SVM_SAVE_EFER                   0x4D0u /* 64-bit */
#define SVM_SAVE_CR4                    0x548u /* 64-bit */
#define SVM_SAVE_CR3                    0x550u /* 64-bit */
#define SVM_SAVE_CR0                    0x558u /* 64-bit */
#define SVM_SAVE_DR7                    0x560u /* 64-bit */
#define SVM_SAVE_DR6                    0x568u /* 64-bit */
#define SVM_SAVE_RFLAGS                 0x570u /* 64-bit */
#define SVM_SAVE_RIP                    0x578u /* 64-bit */
#define SVM_SAVE_RSP                    0x5D8u /* 64-bit */
#define SVM_SAVE_RAX                    0x5F8u /* 64-bit */
#define SVM_SAVE_STAR                   0x600u /* 64-bit */
#define SVM_SAVE_LSTAR                  0x608u /* 64-bit */
#define SVM_SAVE_CSTAR                  0x610u /* 64-bit */
#define SVM_SAVE_SFMASK                 0x618u /* 64-bit */
#define SVM_SAVE_KERNEL_GS_BASE         0x620u /* 64-bit */
#define SVM_SAVE_SYSENTER_CS            0x628u /* 64-bit */
#define SVM_SAVE_SYSENTER_ESP           0x630u /* 64-bit */
#define SVM_SAVE_SYSENTER_EIP           0x638u /* 64-bit */
#define SVM_SAVE_CR2                    0x640u /* 64-bit */
#define SVM_SAVE_G_PAT                  0x668u /* 64-bit */
#define SVM_SAVE_DBGCTL                 0x670u /* 64-bit */
#define SVM_SAVE_BR_FROM                0x678u /* 64-bit */
#define SVM_SAVE_BR_TO                  0x680u /* 64-bit */
#define SVM_SAVE_LASTEXCPFROM           0x688u /* 64-bit */
#define SVM_SAVE_LASTEXCPTO             0x690u /* 64-bit */

/* ---- SVM VMEXIT codes (AMD64 APM Vol. 2 Appendix C) ---- */

#define SVM_EXIT_CR0_READ               0x000u
#define SVM_EXIT_CR0_WRITE              0x010u
#define SVM_EXIT_DR0_READ               0x020u
#define SVM_EXIT_DR0_WRITE              0x030u
#define SVM_EXIT_EXCP_BASE              0x040u
#define SVM_EXIT_INTR                   0x060u
#define SVM_EXIT_NMI                    0x061u
#define SVM_EXIT_SMI                    0x062u
#define SVM_EXIT_INIT                   0x063u
#define SVM_EXIT_VINTR                  0x064u
#define SVM_EXIT_CR0_SEL_WRITE          0x065u
#define SVM_EXIT_IDTR_READ              0x066u
#define SVM_EXIT_GDTR_READ              0x067u
#define SVM_EXIT_LDTR_READ              0x068u
#define SVM_EXIT_TR_READ                0x069u
#define SVM_EXIT_IDTR_WRITE             0x06Au
#define SVM_EXIT_GDTR_WRITE             0x06Bu
#define SVM_EXIT_LDTR_WRITE             0x06Cu
#define SVM_EXIT_TR_WRITE               0x06Du
#define SVM_EXIT_RDTSC                  0x06Eu
#define SVM_EXIT_RDPMC                  0x06Fu
#define SVM_EXIT_PUSHF                  0x070u
#define SVM_EXIT_POPF                   0x071u
#define SVM_EXIT_CPUID                  0x072u
#define SVM_EXIT_RSM                    0x073u
#define SVM_EXIT_IRET                   0x074u
#define SVM_EXIT_SWINT                  0x075u
#define SVM_EXIT_INVD                   0x076u
#define SVM_EXIT_PAUSE                  0x077u
#define SVM_EXIT_HLT                    0x078u
#define SVM_EXIT_INVLPG                 0x079u
#define SVM_EXIT_INVLPGA                0x07Au
#define SVM_EXIT_IOIO                   0x07Bu
#define SVM_EXIT_MSR                    0x07Cu
#define SVM_EXIT_TASK_SWITCH            0x07Du
#define SVM_EXIT_FERR_FREEZE            0x07Eu
#define SVM_EXIT_SHUTDOWN               0x07Fu
#define SVM_EXIT_VMRUN                  0x080u
#define SVM_EXIT_VMMCALL                0x081u
#define SVM_EXIT_VMLOAD                 0x082u
#define SVM_EXIT_VMSAVE                 0x083u
#define SVM_EXIT_STGI                   0x084u
#define SVM_EXIT_CLGI                   0x085u
#define SVM_EXIT_SKINIT                 0x086u
#define SVM_EXIT_RDTSCP                 0x087u
#define SVM_EXIT_ICEBP                  0x088u
#define SVM_EXIT_WBINVD                 0x089u
#define SVM_EXIT_MONITOR                0x08Au
#define SVM_EXIT_MWAIT                  0x08Bu
#define SVM_EXIT_MWAIT_COND             0x08Cu
#define SVM_EXIT_XSETBV                 0x08Du
#define SVM_EXIT_RDPRU                  0x08Eu
#define SVM_EXIT_EFER_WRITE_TRAP        0x08Fu
#define SVM_EXIT_CR0_WRITE_TRAP         0x090u
#define SVM_EXIT_NPF                    0x400u
#define SVM_EXIT_AVIC_INCOMPLETE_IPI    0x401u
#define SVM_EXIT_AVIC_NOACCEL           0x402u
#define SVM_EXIT_VMGEXIT                0x403u
#define SVM_EXIT_INVALID_LO             0xFFFFFFFFu
#define SVM_EXIT_INVALID_HI             0xFFFFFFFFu

/* ---- SVM VMEXIT classifier categories ---- */

#define SVM_EXIT_CLASS_UNKNOWN          0u
#define SVM_EXIT_CLASS_CR_READ          1u
#define SVM_EXIT_CLASS_CR_WRITE         2u
#define SVM_EXIT_CLASS_DR_READ          3u
#define SVM_EXIT_CLASS_DR_WRITE         4u
#define SVM_EXIT_CLASS_EXCP             5u
#define SVM_EXIT_CLASS_INTR             6u
#define SVM_EXIT_CLASS_NMI              7u
#define SVM_EXIT_CLASS_SMI              8u
#define SVM_EXIT_CLASS_INIT             9u
#define SVM_EXIT_CLASS_VINTR            10u
#define SVM_EXIT_CLASS_DESC_TABLE       11u
#define SVM_EXIT_CLASS_CPUID            12u
#define SVM_EXIT_CLASS_HLT              13u
#define SVM_EXIT_CLASS_INVD             14u
#define SVM_EXIT_CLASS_INVLPG           15u
#define SVM_EXIT_CLASS_IOIO             16u
#define SVM_EXIT_CLASS_MSR              17u
#define SVM_EXIT_CLASS_SHUTDOWN         18u
#define SVM_EXIT_CLASS_VMRUN            19u
#define SVM_EXIT_CLASS_VMMCALL          20u
#define SVM_EXIT_CLASS_SVM_INSN         21u
#define SVM_EXIT_CLASS_MISC_INSN        22u
#define SVM_EXIT_CLASS_NPF              23u
#define SVM_EXIT_CLASS_AVIC             24u
#define SVM_EXIT_CLASS_INVALID          25u
#define SVM_EXIT_CLASS_CR_WRITE_TRAP    26u
#define SVM_EXIT_CLASS_TASK_SWITCH      27u

/* ---- IOIO EXITINFO1 bits ---- */

#define SVM_IOIO_TYPE_IN                (1u << 0)
#define SVM_IOIO_STR                    (1u << 2)
#define SVM_IOIO_REP                    (1u << 3)
#define SVM_IOIO_SZ8                    (1u << 4)
#define SVM_IOIO_SZ16                   (1u << 5)
#define SVM_IOIO_SZ32                   (1u << 6)
#define SVM_IOIO_A16                    (1u << 7)
#define SVM_IOIO_A32                    (1u << 8)
#define SVM_IOIO_A64                    (1u << 9)
#define SVM_IOIO_SEG_SHIFT              10u
#define SVM_IOIO_SEG_MASK               0x07u
#define SVM_IOIO_PORT_SHIFT             16u
#define SVM_IOIO_PORT_MASK              0xFFFFu

/* ---- EVENTINJ / EXITINTINFO fields ---- */

#define SVM_EVENT_VECTOR_MASK           0xFFu
#define SVM_EVENT_TYPE_SHIFT            8u
#define SVM_EVENT_TYPE_MASK             0x07u
#define SVM_EVENT_EV_BIT                (1u << 11)
#define SVM_EVENT_VALID_BIT             (1u << 31)
#define SVM_EVENT_RESERVED_MASK         0x7FFFF000u

#define SVM_EVENT_TYPE_INTR             0u
#define SVM_EVENT_TYPE_NMI              2u
#define SVM_EVENT_TYPE_EXCP             3u
#define SVM_EVENT_TYPE_SOFTINT          4u

/* ---- NPT Entry flags ---- */

#define SVM_NPT_PRESENT                 (1u << 0)
#define SVM_NPT_RW                      (1u << 1)
#define SVM_NPT_USER                    (1u << 2)
#define SVM_NPT_PWT                     (1u << 3)
#define SVM_NPT_PCD                     (1u << 4)
#define SVM_NPT_ACCESSED                (1u << 5)
#define SVM_NPT_DIRTY                   (1u << 6)
#define SVM_NPT_PS                      (1u << 7)
#define SVM_NPT_GLOBAL                  (1u << 8)
#define SVM_NPT_NX_HI                   (1u << 31) /* bit 63 in high dword */

/* ---- NPF EXITINFO1 flags ---- */

#define SVM_NPF_PRESENT                 (1u << 0)
#define SVM_NPF_WRITE                   (1u << 1)
#define SVM_NPF_USER                    (1u << 2)
#define SVM_NPF_RSVD                    (1u << 3)
#define SVM_NPF_EXEC                    (1u << 4)
#define SVM_NPF_SHADOW_STACK            (1u << 6)
#define SVM_NPF_FINAL_TRANSLATION_HI    (1u << 0) /* bit 32 */
#define SVM_NPF_GUEST_PT_WALK_HI        (1u << 1) /* bit 33 */

/* ---- Internal freestanding memory & endian helpers ---- */

INTERNAL void svm_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void svm_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL WORD svm_rd_le16(const BYTE *src) {
    return (WORD)(((DWORD)src[0]) | ((DWORD)src[1] << 8));
}

INTERNAL void svm_wr_le16(BYTE *dst, WORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD svm_rd_le32(const BYTE *src) {
    return ((DWORD)src[0]) |
           ((DWORD)src[1] << 8) |
           ((DWORD)src[2] << 16) |
           ((DWORD)src[3] << 24);
}

INTERNAL void svm_wr_le32(BYTE *dst, DWORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
    dst[2] = (BYTE)((v >> 16) & 0xFFu);
    dst[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD svm_str_len(const char *s) {
    DWORD n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL INT32 svm_write_cstr(BYTE *dst, DWORD dst_cap, const char *s) {
    DWORD len = svm_str_len(s);
    DWORD i;
    if (dst == NULL || dst_cap == 0u) {
        return SVM_ERR_NULL;
    }
    if (len >= dst_cap) {
        len = dst_cap - 1u;
    }
    for (i = 0; i < len; i++) {
        dst[i] = (BYTE)s[i];
    }
    dst[len] = 0u;
    return (INT32)len;
}

INTERNAL INT32 svm_check_vmcb_range(const BYTE *vmcb, DWORD vmcb_len, DWORD off, DWORD need) {
    if (vmcb == NULL) {
        return SVM_ERR_NULL;
    }
    if (off > vmcb_len || need > vmcb_len - off) {
        return SVM_ERR_SIZE;
    }
    return SVM_OK;
}

INTERNAL INT32 svm_get_state_offset(DWORD field_id, DWORD *out_off) {
    DWORD off = 0;
    switch (field_id) {
        case 0u:  off = SVM_SAVE_EFER; break;
        case 1u:  off = SVM_SAVE_CR4; break;
        case 2u:  off = SVM_SAVE_CR3; break;
        case 3u:  off = SVM_SAVE_CR0; break;
        case 4u:  off = SVM_SAVE_DR7; break;
        case 5u:  off = SVM_SAVE_DR6; break;
        case 6u:  off = SVM_SAVE_RFLAGS; break;
        case 7u:  off = SVM_SAVE_RIP; break;
        case 8u:  off = SVM_SAVE_RSP; break;
        case 9u:  off = SVM_SAVE_RAX; break;
        case 10u: off = SVM_SAVE_STAR; break;
        case 11u: off = SVM_SAVE_LSTAR; break;
        case 12u: off = SVM_SAVE_CSTAR; break;
        case 13u: off = SVM_SAVE_SFMASK; break;
        case 14u: off = SVM_SAVE_KERNEL_GS_BASE; break;
        case 15u: off = SVM_SAVE_SYSENTER_CS; break;
        case 16u: off = SVM_SAVE_SYSENTER_ESP; break;
        case 17u: off = SVM_SAVE_SYSENTER_EIP; break;
        case 18u: off = SVM_SAVE_CR2; break;
        case 19u: off = SVM_SAVE_G_PAT; break;
        case 20u: off = SVM_SAVE_DBGCTL; break;
        case 21u: off = SVM_SAVE_BR_FROM; break;
        case 22u: off = SVM_SAVE_BR_TO; break;
        case 23u: off = SVM_SAVE_LASTEXCPFROM; break;
        case 24u: off = SVM_SAVE_LASTEXCPTO; break;
        default:  return SVM_ERR_BAD_PARAM;
    }
    *out_off = off;
    return SVM_OK;
}

/* ---- Module exports for buffer access ---- */

WASM_EXPORT DWORD svm_module_version(void) {
    return SVM_MODULE_VERSION;
}

WASM_EXPORT BYTE *svm_get_vmcb_ptr(void) {
    return g_svm_vmcb;
}

WASM_EXPORT DWORD svm_get_vmcb_size(void) {
    return SVM_VMCB_SIZE;
}

WASM_EXPORT BYTE *svm_get_scratch_ptr(void) {
    return g_svm_scratch;
}

WASM_EXPORT BYTE *svm_get_out_ptr(void) {
    return g_svm_out;
}

WASM_EXPORT void svm_reset_vmcb(void) {
    svm_zero(g_svm_vmcb, SVM_VMCB_SIZE);
}

/* ---- Generic VMCB field read/write helpers ---- */

WASM_EXPORT INT32 svm_vmcb_read_u8(const BYTE *vmcb, DWORD vmcb_len, DWORD off, BYTE *out_val) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 1u);
    if (rc != SVM_OK) {
        return rc;
    }
    if (out_val == NULL) {
        return SVM_ERR_NULL;
    }
    *out_val = vmcb[off];
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_write_u8(BYTE *vmcb, DWORD vmcb_len, DWORD off, BYTE val) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 1u);
    if (rc != SVM_OK) {
        return rc;
    }
    vmcb[off] = val;
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_read_u16(const BYTE *vmcb, DWORD vmcb_len, DWORD off, WORD *out_val) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 2u);
    if (rc != SVM_OK) {
        return rc;
    }
    if (out_val == NULL) {
        return SVM_ERR_NULL;
    }
    *out_val = svm_rd_le16(vmcb + off);
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_write_u16(BYTE *vmcb, DWORD vmcb_len, DWORD off, DWORD val) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 2u);
    if (rc != SVM_OK) {
        return rc;
    }
    svm_wr_le16(vmcb + off, (WORD)(val & 0xFFFFu));
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_read_u32(const BYTE *vmcb, DWORD vmcb_len, DWORD off, DWORD *out_val) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 4u);
    if (rc != SVM_OK) {
        return rc;
    }
    if (out_val == NULL) {
        return SVM_ERR_NULL;
    }
    *out_val = svm_rd_le32(vmcb + off);
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_write_u32(BYTE *vmcb, DWORD vmcb_len, DWORD off, DWORD val) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 4u);
    if (rc != SVM_OK) {
        return rc;
    }
    svm_wr_le32(vmcb + off, val);
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_read_u64(
    const BYTE *vmcb,
    DWORD vmcb_len,
    DWORD off,
    DWORD *out_lo,
    DWORD *out_hi
) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 8u);
    if (rc != SVM_OK) {
        return rc;
    }
    if (out_lo == NULL || out_hi == NULL) {
        return SVM_ERR_NULL;
    }
    *out_lo = svm_rd_le32(vmcb + off);
    *out_hi = svm_rd_le32(vmcb + off + 4u);
    return SVM_OK;
}

WASM_EXPORT INT32 svm_vmcb_write_u64(
    BYTE *vmcb,
    DWORD vmcb_len,
    DWORD off,
    DWORD lo,
    DWORD hi
) {
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 8u);
    if (rc != SVM_OK) {
        return rc;
    }
    svm_wr_le32(vmcb + off, lo);
    svm_wr_le32(vmcb + off + 4u, hi);
    return SVM_OK;
}

/* ---- Control Area helpers (0x000..0x3FF) ---- */

WASM_EXPORT INT32 svm_ctrl_set_cr_intercepts(BYTE *vmcb, DWORD vmcb_len, DWORD rd_mask, DWORD wr_mask) {
    DWORD packed = (rd_mask & 0xFFFFu) | ((wr_mask & 0xFFFFu) << 16);
    return svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_CR, packed);
}

WASM_EXPORT INT32 svm_ctrl_get_cr_intercept(const BYTE *vmcb, DWORD vmcb_len, BYTE cr_num, BYTE is_write) {
    DWORD packed;
    if (cr_num > 15u) {
        return SVM_ERR_BAD_PARAM;
    }
    if (svm_vmcb_read_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_CR, &packed) != SVM_OK) {
        return SVM_ERR_SIZE;
    }
    if (is_write != 0u) {
        return (INT32)((packed >> (16u + (DWORD)cr_num)) & 1u);
    }
    return (INT32)((packed >> (DWORD)cr_num) & 1u);
}

WASM_EXPORT INT32 svm_ctrl_set_dr_intercepts(BYTE *vmcb, DWORD vmcb_len, DWORD rd_mask, DWORD wr_mask) {
    DWORD packed = (rd_mask & 0xFFFFu) | ((wr_mask & 0xFFFFu) << 16);
    return svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_DR, packed);
}

WASM_EXPORT INT32 svm_ctrl_get_dr_intercept(const BYTE *vmcb, DWORD vmcb_len, BYTE dr_num, BYTE is_write) {
    DWORD packed;
    if (dr_num > 15u) {
        return SVM_ERR_BAD_PARAM;
    }
    if (svm_vmcb_read_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_DR, &packed) != SVM_OK) {
        return SVM_ERR_SIZE;
    }
    if (is_write != 0u) {
        return (INT32)((packed >> (16u + (DWORD)dr_num)) & 1u);
    }
    return (INT32)((packed >> (DWORD)dr_num) & 1u);
}

WASM_EXPORT INT32 svm_ctrl_set_exception_intercepts(BYTE *vmcb, DWORD vmcb_len, DWORD mask) {
    return svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_EXCEPTION, mask);
}

WASM_EXPORT INT32 svm_ctrl_set_misc_intercepts(
    BYTE *vmcb,
    DWORD vmcb_len,
    DWORD vec3,
    DWORD vec4,
    DWORD vec5
) {
    INT32 rc = svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_MISC3, vec3);
    if (rc != SVM_OK) {
        return rc;
    }
    rc = svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_MISC4, vec4);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_INTERCEPT_MISC5, vec5);
}

WASM_EXPORT INT32 svm_ctrl_set_pause_filter(BYTE *vmcb, DWORD vmcb_len, DWORD threshold, DWORD count) {
    INT32 rc = svm_vmcb_write_u16(vmcb, vmcb_len, SVM_CTRL_PAUSE_FILTER_THRESH, threshold);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u16(vmcb, vmcb_len, SVM_CTRL_PAUSE_FILTER_COUNT, count);
}

WASM_EXPORT INT32 svm_ctrl_set_iopm_msrpm(
    BYTE *vmcb,
    DWORD vmcb_len,
    DWORD iopm_lo,
    DWORD iopm_hi,
    DWORD msrpm_lo,
    DWORD msrpm_hi
) {
    INT32 rc;
    if ((iopm_lo & 0xFFFu) != 0u || (msrpm_lo & 0xFFFu) != 0u) {
        return SVM_ERR_ALIGN;
    }
    rc = svm_vmcb_write_u64(vmcb, vmcb_len, SVM_CTRL_IOPM_BASE_PA, iopm_lo, iopm_hi);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u64(vmcb, vmcb_len, SVM_CTRL_MSRPM_BASE_PA, msrpm_lo, msrpm_hi);
}

WASM_EXPORT INT32 svm_ctrl_set_asid_tlb(BYTE *vmcb, DWORD vmcb_len, DWORD asid, BYTE tlb_ctrl) {
    INT32 rc;
    if (asid == 0u) {
        return SVM_ERR_BAD_PARAM;
    }
    rc = svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_GUEST_ASID, asid);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_TLB_CONTROL, (DWORD)tlb_ctrl);
}

WASM_EXPORT INT32 svm_ctrl_encode_vintr(
    BYTE v_tpr,
    BYTE v_irq,
    BYTE v_intr_prio,
    BYTE v_ign_tpr,
    BYTE v_intr_masking,
    BYTE v_intr_vector,
    DWORD *out_lo,
    DWORD *out_hi
) {
    DWORD lo = 0u;
    if (out_lo == NULL || out_hi == NULL) {
        return SVM_ERR_NULL;
    }
    lo |= (DWORD)v_tpr & SVM_VINTR_TPR_MASK;
    if (v_irq != 0u) {
        lo |= SVM_VINTR_IRQ_BIT;
    }
    lo |= ((DWORD)v_intr_prio & SVM_VINTR_PRIO_MASK) << SVM_VINTR_PRIO_SHIFT;
    if (v_ign_tpr != 0u) {
        lo |= SVM_VINTR_IGN_TPR_BIT;
    }
    if (v_intr_masking != 0u) {
        lo |= SVM_VINTR_MASKING_BIT;
    }
    *out_lo = lo;
    *out_hi = (DWORD)v_intr_vector;
    return SVM_OK;
}

WASM_EXPORT INT32 svm_ctrl_decode_vintr(DWORD lo, DWORD hi, DWORD *out_fields) {
    if (out_fields == NULL) {
        return SVM_ERR_NULL;
    }
    out_fields[0] = lo & SVM_VINTR_TPR_MASK;                       /* v_tpr */
    out_fields[1] = (lo & SVM_VINTR_IRQ_BIT) ? 1u : 0u;            /* v_irq */
    out_fields[2] = (lo >> SVM_VINTR_PRIO_SHIFT) & SVM_VINTR_PRIO_MASK; /* v_intr_prio */
    out_fields[3] = (lo & SVM_VINTR_IGN_TPR_BIT) ? 1u : 0u;        /* v_ign_tpr */
    out_fields[4] = (lo & SVM_VINTR_MASKING_BIT) ? 1u : 0u;        /* v_intr_masking */
    out_fields[5] = hi & 0xFFu;                                    /* v_intr_vector */
    out_fields[6] = (lo & SVM_VINTR_VGIF_BIT) ? 1u : 0u;           /* v_gif */
    out_fields[7] = (lo & SVM_VINTR_VGIF_ENABLE_BIT) ? 1u : 0u;    /* v_gif_enable */
    out_fields[8] = (lo & SVM_VINTR_AVIC_ENABLE_BIT) ? 1u : 0u;    /* avic_enable */
    return SVM_OK;
}

WASM_EXPORT INT32 svm_ctrl_set_vintr(
    BYTE *vmcb,
    DWORD vmcb_len,
    BYTE v_tpr,
    BYTE v_irq,
    BYTE v_intr_prio,
    BYTE v_ign_tpr,
    BYTE v_intr_masking,
    BYTE v_intr_vector
) {
    DWORD lo = 0u;
    DWORD hi = 0u;
    INT32 rc = svm_ctrl_encode_vintr(
        v_tpr, v_irq, v_intr_prio, v_ign_tpr, v_intr_masking, v_intr_vector, &lo, &hi
    );
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u64(vmcb, vmcb_len, SVM_CTRL_V_INTR, lo, hi);
}

WASM_EXPORT INT32 svm_ctrl_set_npt(
    BYTE *vmcb,
    DWORD vmcb_len,
    BYTE enable,
    DWORD n_cr3_lo,
    DWORD n_cr3_hi
) {
    INT32 rc;
    if (enable != 0u && (n_cr3_lo & 0xFFFu) != 0u) {
        return SVM_ERR_ALIGN;
    }
    rc = svm_vmcb_write_u64(vmcb, vmcb_len, SVM_CTRL_NP_ENABLE, enable ? 1u : 0u, 0u);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u64(vmcb, vmcb_len, SVM_CTRL_N_CR3, n_cr3_lo, n_cr3_hi);
}

WASM_EXPORT INT32 svm_ctrl_set_clean_bits(BYTE *vmcb, DWORD vmcb_len, DWORD clean_bits) {
    return svm_vmcb_write_u32(vmcb, vmcb_len, SVM_CTRL_CLEAN_BITS, clean_bits);
}

WASM_EXPORT INT32 svm_ctrl_set_guest_insn_bytes(
    BYTE *vmcb,
    DWORD vmcb_len,
    const BYTE *insn,
    DWORD count
) {
    INT32 rc;
    if (insn == NULL) {
        return SVM_ERR_NULL;
    }
    if (count > 15u) {
        return SVM_ERR_BAD_PARAM;
    }
    rc = svm_check_vmcb_range(vmcb, vmcb_len, SVM_CTRL_NUM_BYTES_FETCHED, 16u);
    if (rc != SVM_OK) {
        return rc;
    }
    vmcb[SVM_CTRL_NUM_BYTES_FETCHED] = (BYTE)count;
    svm_zero(vmcb + SVM_CTRL_GUEST_INSN_BYTES, 15u);
    if (count > 0u) {
        svm_copy(vmcb + SVM_CTRL_GUEST_INSN_BYTES, insn, count);
    }
    return SVM_OK;
}

WASM_EXPORT INT32 svm_validate_vmcb_control(const BYTE *vmcb, DWORD vmcb_len, DWORD *out_flags) {
    DWORD flags = 0u;
    DWORD misc3 = 0u;
    DWORD misc4 = 0u;
    DWORD asid = 0u;
    DWORD iopm_lo = 0u;
    DWORD msrpm_lo = 0u;
    DWORD np_lo = 0u;
    DWORD n_cr3_lo = 0u;
    DWORD ev_lo = 0u;
    DWORD ev_hi = 0u;
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, 0u, SVM_CONTROL_AREA_SIZE);
    if (rc != SVM_OK) {
        return rc;
    }
    misc3 = svm_rd_le32(vmcb + SVM_CTRL_INTERCEPT_MISC3);
    misc4 = svm_rd_le32(vmcb + SVM_CTRL_INTERCEPT_MISC4);
    asid = svm_rd_le32(vmcb + SVM_CTRL_GUEST_ASID);
    iopm_lo = svm_rd_le32(vmcb + SVM_CTRL_IOPM_BASE_PA);
    msrpm_lo = svm_rd_le32(vmcb + SVM_CTRL_MSRPM_BASE_PA);
    np_lo = svm_rd_le32(vmcb + SVM_CTRL_NP_ENABLE);
    n_cr3_lo = svm_rd_le32(vmcb + SVM_CTRL_N_CR3);
    ev_lo = svm_rd_le32(vmcb + SVM_CTRL_EVENTINJ);
    ev_hi = svm_rd_le32(vmcb + SVM_CTRL_EVENTINJ + 4u);

    /* Bit 0: VMRUN intercept must be set (AMD64 APM Vol. 2 Sec. 15.5.1) */
    if ((misc4 & SVM_INT4_VMRUN) == 0u) {
        flags |= (1u << 0);
    }
    /* Bit 1: Guest ASID must be non-zero */
    if (asid == 0u) {
        flags |= (1u << 1);
    }
    /* Bit 2: IOPM_BASE_PA must be 4 KiB aligned if IOIO_PROT enabled */
    if ((misc3 & SVM_INT3_IOIO_PROT) != 0u && (iopm_lo & 0xFFFu) != 0u) {
        flags |= (1u << 2);
    }
    /* Bit 3: MSRPM_BASE_PA must be 4 KiB aligned if MSR_PROT enabled */
    if ((misc3 & SVM_INT3_MSR_PROT) != 0u && (msrpm_lo & 0xFFFu) != 0u) {
        flags |= (1u << 3);
    }
    /* Bit 4: N_CR3 must be 4 KiB aligned when NP_ENABLE is set */
    if ((np_lo & 1u) != 0u && (n_cr3_lo & 0xFFFu) != 0u) {
        flags |= (1u << 4);
    }
    /* Bit 5: EVENTINJ reserved bits or invalid type when V=1 */
    if ((ev_lo & SVM_EVENT_VALID_BIT) != 0u) {
        DWORD ev_type = (ev_lo >> SVM_EVENT_TYPE_SHIFT) & SVM_EVENT_TYPE_MASK;
        if ((ev_lo & SVM_EVENT_RESERVED_MASK) != 0u) {
            flags |= (1u << 5);
        } else if (ev_type != SVM_EVENT_TYPE_INTR &&
                   ev_type != SVM_EVENT_TYPE_NMI &&
                   ev_type != SVM_EVENT_TYPE_EXCP &&
                   ev_type != SVM_EVENT_TYPE_SOFTINT) {
            flags |= (1u << 5);
        } else if (ev_type == SVM_EVENT_TYPE_EXCP && (ev_lo & SVM_EVENT_VECTOR_MASK) >= 32u) {
            flags |= (1u << 5);
        }
        (void)ev_hi;
    }

    if (out_flags != NULL) {
        *out_flags = flags;
    }
    return (flags == 0u) ? SVM_OK : SVM_ERR_INVALID_VMCB;
}

/* ---- State-Save Area helpers (0x400..0x697) ---- */

WASM_EXPORT INT32 svm_seg_encode(
    BYTE *vmcb,
    DWORD vmcb_len,
    BYTE seg_id,
    DWORD selector,
    DWORD attrib,
    DWORD limit,
    DWORD base_lo,
    DWORD base_hi
) {
    DWORD off;
    INT32 rc;
    if (seg_id >= SVM_SEG_COUNT) {
        return SVM_ERR_BAD_PARAM;
    }
    off = SVM_SAVE_SEG_BASE + ((DWORD)seg_id * 16u);
    rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 16u);
    if (rc != SVM_OK) {
        return rc;
    }
    svm_wr_le16(vmcb + off + 0u, (WORD)(selector & 0xFFFFu));
    svm_wr_le16(vmcb + off + 2u, (WORD)(attrib & 0x0FFFu));
    svm_wr_le32(vmcb + off + 4u, limit);
    svm_wr_le32(vmcb + off + 8u, base_lo);
    svm_wr_le32(vmcb + off + 12u, base_hi);
    return SVM_OK;
}

WASM_EXPORT INT32 svm_seg_decode(
    const BYTE *vmcb,
    DWORD vmcb_len,
    BYTE seg_id,
    DWORD *out_fields
) {
    DWORD off;
    INT32 rc;
    if (seg_id >= SVM_SEG_COUNT) {
        return SVM_ERR_BAD_PARAM;
    }
    if (out_fields == NULL) {
        return SVM_ERR_NULL;
    }
    off = SVM_SAVE_SEG_BASE + ((DWORD)seg_id * 16u);
    rc = svm_check_vmcb_range(vmcb, vmcb_len, off, 16u);
    if (rc != SVM_OK) {
        return rc;
    }
    out_fields[0] = (DWORD)svm_rd_le16(vmcb + off + 0u);  /* selector */
    out_fields[1] = (DWORD)svm_rd_le16(vmcb + off + 2u);  /* attrib (12-bit) */
    out_fields[2] = svm_rd_le32(vmcb + off + 4u);         /* limit */
    out_fields[3] = svm_rd_le32(vmcb + off + 8u);         /* base_lo */
    out_fields[4] = svm_rd_le32(vmcb + off + 12u);        /* base_hi */
    return SVM_OK;
}

/* Convert standard x86 descriptor bytes 5..6 (access + flags) to SVM 12-bit attrib */
WASM_EXPORT DWORD svm_seg_attrib_from_desc_hi(DWORD desc_hi) {
    DWORD access = (desc_hi >> 8) & 0xFFu;
    DWORD flags = (desc_hi >> 20) & 0x0Fu;
    return access | (flags << 8);
}

WASM_EXPORT INT32 svm_state_set_cpl(BYTE *vmcb, DWORD vmcb_len, BYTE cpl) {
    return svm_vmcb_write_u8(vmcb, vmcb_len, SVM_SAVE_CPL, (BYTE)(cpl & 3u));
}

WASM_EXPORT INT32 svm_state_get_cpl(const BYTE *vmcb, DWORD vmcb_len) {
    BYTE v = 0u;
    INT32 rc = svm_vmcb_read_u8(vmcb, vmcb_len, SVM_SAVE_CPL, &v);
    if (rc != SVM_OK) {
        return rc;
    }
    return (INT32)(v & 3u);
}

WASM_EXPORT INT32 svm_state_write_u64(
    BYTE *vmcb,
    DWORD vmcb_len,
    DWORD field_id,
    DWORD lo,
    DWORD hi
) {
    DWORD off = 0u;
    INT32 rc = svm_get_state_offset(field_id, &off);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u64(vmcb, vmcb_len, off, lo, hi);
}

WASM_EXPORT INT32 svm_state_read_u64(
    const BYTE *vmcb,
    DWORD vmcb_len,
    DWORD field_id,
    DWORD *out_lo,
    DWORD *out_hi
) {
    DWORD off = 0u;
    INT32 rc = svm_get_state_offset(field_id, &off);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_read_u64(vmcb, vmcb_len, off, out_lo, out_hi);
}

/* Populate a valid reset-like real-mode VMCB suitable as a starting state. */
WASM_EXPORT INT32 svm_init_real_mode_vmcb(BYTE *vmcb, DWORD vmcb_len, DWORD asid) {
    BYTE seg;
    INT32 rc = svm_check_vmcb_range(vmcb, vmcb_len, 0u, SVM_VMCB_SIZE);
    if (rc != SVM_OK) {
        return rc;
    }
    if (asid == 0u) {
        return SVM_ERR_BAD_PARAM;
    }
    svm_zero(vmcb, SVM_VMCB_SIZE);

    /* Mandatory VMRUN intercept */
    svm_ctrl_set_misc_intercepts(vmcb, vmcb_len, 0u, SVM_INT4_VMRUN, 0u);
    svm_ctrl_set_asid_tlb(vmcb, vmcb_len, asid, SVM_TLB_CTRL_FLUSH_ASID);

    /* Data & code segments */
    svm_seg_encode(vmcb, vmcb_len, SVM_SEG_CS, 0xF000u, 0x009Bu, 0xFFFFu, 0xFFFF0000u, 0u);
    for (seg = SVM_SEG_ES; seg <= SVM_SEG_GS; seg++) {
        if (seg == SVM_SEG_CS) {
            continue;
        }
        svm_seg_encode(vmcb, vmcb_len, seg, 0u, 0x0093u, 0xFFFFu, 0u, 0u);
    }
    svm_seg_encode(vmcb, vmcb_len, SVM_SEG_GDTR, 0u, 0u, 0xFFFFu, 0u, 0u);
    svm_seg_encode(vmcb, vmcb_len, SVM_SEG_IDTR, 0u, 0u, 0xFFFFu, 0u, 0u);
    svm_seg_encode(vmcb, vmcb_len, SVM_SEG_LDTR, 0u, 0x0082u, 0xFFFFu, 0u, 0u);
    svm_seg_encode(vmcb, vmcb_len, SVM_SEG_TR, 0u, 0x008Bu, 0xFFFFu, 0u, 0u);

    svm_state_set_cpl(vmcb, vmcb_len, 0u);
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_EFER, 0x1000u, 0u); /* SVME = 1 */
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_CR0, 0x60000010u, 0u);
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_RFLAGS, 0x0002u, 0u);
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_RIP, 0xFFF0u, 0u);
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_DR6, 0xFFFF0FF0u, 0u);
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_DR7, 0x0400u, 0u);
    svm_vmcb_write_u64(vmcb, vmcb_len, SVM_SAVE_G_PAT, 0x00070406u, 0x00070406u);
    return SVM_OK;
}

/* ---- SVM VMEXIT code classifier ---- */

WASM_EXPORT DWORD svm_classify_exitcode(DWORD code_lo, DWORD code_hi) {
    if (code_lo == SVM_EXIT_INVALID_LO && code_hi == SVM_EXIT_INVALID_HI) {
        return SVM_EXIT_CLASS_INVALID;
    }
    if (code_hi != 0u) {
        return SVM_EXIT_CLASS_UNKNOWN;
    }
    if (code_lo <= 0x00Fu) {
        return SVM_EXIT_CLASS_CR_READ;
    }
    if (code_lo >= 0x010u && code_lo <= 0x01Fu) {
        return SVM_EXIT_CLASS_CR_WRITE;
    }
    if (code_lo >= 0x020u && code_lo <= 0x02Fu) {
        return SVM_EXIT_CLASS_DR_READ;
    }
    if (code_lo >= 0x030u && code_lo <= 0x03Fu) {
        return SVM_EXIT_CLASS_DR_WRITE;
    }
    if (code_lo >= 0x040u && code_lo <= 0x05Fu) {
        return SVM_EXIT_CLASS_EXCP;
    }
    if (code_lo >= 0x090u && code_lo <= 0x09Fu) {
        return SVM_EXIT_CLASS_CR_WRITE_TRAP;
    }
    switch (code_lo) {
        case SVM_EXIT_INTR:       return SVM_EXIT_CLASS_INTR;
        case SVM_EXIT_NMI:        return SVM_EXIT_CLASS_NMI;
        case SVM_EXIT_SMI:        return SVM_EXIT_CLASS_SMI;
        case SVM_EXIT_INIT:       return SVM_EXIT_CLASS_INIT;
        case SVM_EXIT_VINTR:      return SVM_EXIT_CLASS_VINTR;
        case SVM_EXIT_CR0_SEL_WRITE:
            return SVM_EXIT_CLASS_CR_WRITE;
        case SVM_EXIT_IDTR_READ:
        case SVM_EXIT_GDTR_READ:
        case SVM_EXIT_LDTR_READ:
        case SVM_EXIT_TR_READ:
        case SVM_EXIT_IDTR_WRITE:
        case SVM_EXIT_GDTR_WRITE:
        case SVM_EXIT_LDTR_WRITE:
        case SVM_EXIT_TR_WRITE:
            return SVM_EXIT_CLASS_DESC_TABLE;
        case SVM_EXIT_CPUID:      return SVM_EXIT_CLASS_CPUID;
        case SVM_EXIT_HLT:        return SVM_EXIT_CLASS_HLT;
        case SVM_EXIT_INVD:       return SVM_EXIT_CLASS_INVD;
        case SVM_EXIT_INVLPG:
        case SVM_EXIT_INVLPGA:    return SVM_EXIT_CLASS_INVLPG;
        case SVM_EXIT_IOIO:       return SVM_EXIT_CLASS_IOIO;
        case SVM_EXIT_MSR:        return SVM_EXIT_CLASS_MSR;
        case SVM_EXIT_TASK_SWITCH:return SVM_EXIT_CLASS_TASK_SWITCH;
        case SVM_EXIT_SHUTDOWN:   return SVM_EXIT_CLASS_SHUTDOWN;
        case SVM_EXIT_VMRUN:      return SVM_EXIT_CLASS_VMRUN;
        case SVM_EXIT_VMMCALL:    return SVM_EXIT_CLASS_VMMCALL;
        case SVM_EXIT_VMLOAD:
        case SVM_EXIT_VMSAVE:
        case SVM_EXIT_STGI:
        case SVM_EXIT_CLGI:
        case SVM_EXIT_SKINIT:
        case SVM_EXIT_VMGEXIT:    return SVM_EXIT_CLASS_SVM_INSN;
        case SVM_EXIT_RDTSC:
        case SVM_EXIT_RDPMC:
        case SVM_EXIT_PUSHF:
        case SVM_EXIT_POPF:
        case SVM_EXIT_RSM:
        case SVM_EXIT_IRET:
        case SVM_EXIT_SWINT:
        case SVM_EXIT_PAUSE:
        case SVM_EXIT_FERR_FREEZE:
        case SVM_EXIT_RDTSCP:
        case SVM_EXIT_ICEBP:
        case SVM_EXIT_WBINVD:
        case SVM_EXIT_MONITOR:
        case SVM_EXIT_MWAIT:
        case SVM_EXIT_MWAIT_COND:
        case SVM_EXIT_XSETBV:
        case SVM_EXIT_RDPRU:
        case SVM_EXIT_EFER_WRITE_TRAP:
            return SVM_EXIT_CLASS_MISC_INSN;
        case SVM_EXIT_NPF:        return SVM_EXIT_CLASS_NPF;
        case SVM_EXIT_AVIC_INCOMPLETE_IPI:
        case SVM_EXIT_AVIC_NOACCEL:
            return SVM_EXIT_CLASS_AVIC;
        default:
            return SVM_EXIT_CLASS_UNKNOWN;
    }
}

/* Return CR index (0..15), DR index (0..15), or exception vector (0..31), or -1. */
WASM_EXPORT INT32 svm_exitcode_subindex(DWORD code_lo, DWORD code_hi) {
    if (code_hi != 0u) {
        return -1;
    }
    if (code_lo <= 0x00Fu) {
        return (INT32)code_lo;
    }
    if (code_lo >= 0x010u && code_lo <= 0x01Fu) {
        return (INT32)(code_lo - 0x010u);
    }
    if (code_lo >= 0x020u && code_lo <= 0x02Fu) {
        return (INT32)(code_lo - 0x020u);
    }
    if (code_lo >= 0x030u && code_lo <= 0x03Fu) {
        return (INT32)(code_lo - 0x030u);
    }
    if (code_lo >= 0x040u && code_lo <= 0x05Fu) {
        return (INT32)(code_lo - 0x040u);
    }
    if (code_lo >= 0x090u && code_lo <= 0x09Fu) {
        return (INT32)(code_lo - 0x090u);
    }
    return -1;
}

WASM_EXPORT INT32 svm_exitcode_name(DWORD code_lo, DWORD code_hi, BYTE *out_buf, DWORD out_cap) {
    const char *name = "UNKNOWN";
    if (code_lo == SVM_EXIT_INVALID_LO && code_hi == SVM_EXIT_INVALID_HI) {
        return svm_write_cstr(out_buf, out_cap, "INVALID");
    }
    if (code_hi != 0u) {
        return svm_write_cstr(out_buf, out_cap, "UNKNOWN");
    }
    if (code_lo <= 0x00Fu) {
        name = "CR_READ";
    } else if (code_lo <= 0x01Fu) {
        name = "CR_WRITE";
    } else if (code_lo <= 0x02Fu) {
        name = "DR_READ";
    } else if (code_lo <= 0x03Fu) {
        name = "DR_WRITE";
    } else if (code_lo <= 0x05Fu) {
        name = "EXCP";
    } else if (code_lo >= 0x090u && code_lo <= 0x09Fu) {
        name = "CR_WRITE_TRAP";
    } else {
        switch (code_lo) {
            case SVM_EXIT_INTR:                name = "INTR"; break;
            case SVM_EXIT_NMI:                 name = "NMI"; break;
            case SVM_EXIT_SMI:                 name = "SMI"; break;
            case SVM_EXIT_INIT:                name = "INIT"; break;
            case SVM_EXIT_VINTR:               name = "VINTR"; break;
            case SVM_EXIT_CR0_SEL_WRITE:       name = "CR0_SEL_WRITE"; break;
            case SVM_EXIT_IDTR_READ:           name = "IDTR_READ"; break;
            case SVM_EXIT_GDTR_READ:           name = "GDTR_READ"; break;
            case SVM_EXIT_LDTR_READ:           name = "LDTR_READ"; break;
            case SVM_EXIT_TR_READ:             name = "TR_READ"; break;
            case SVM_EXIT_IDTR_WRITE:          name = "IDTR_WRITE"; break;
            case SVM_EXIT_GDTR_WRITE:          name = "GDTR_WRITE"; break;
            case SVM_EXIT_LDTR_WRITE:          name = "LDTR_WRITE"; break;
            case SVM_EXIT_TR_WRITE:            name = "TR_WRITE"; break;
            case SVM_EXIT_RDTSC:               name = "RDTSC"; break;
            case SVM_EXIT_RDPMC:               name = "RDPMC"; break;
            case SVM_EXIT_PUSHF:               name = "PUSHF"; break;
            case SVM_EXIT_POPF:                name = "POPF"; break;
            case SVM_EXIT_CPUID:               name = "CPUID"; break;
            case SVM_EXIT_RSM:                 name = "RSM"; break;
            case SVM_EXIT_IRET:                name = "IRET"; break;
            case SVM_EXIT_SWINT:               name = "SWINT"; break;
            case SVM_EXIT_INVD:                name = "INVD"; break;
            case SVM_EXIT_PAUSE:               name = "PAUSE"; break;
            case SVM_EXIT_HLT:                 name = "HLT"; break;
            case SVM_EXIT_INVLPG:              name = "INVLPG"; break;
            case SVM_EXIT_INVLPGA:             name = "INVLPGA"; break;
            case SVM_EXIT_IOIO:                name = "IOIO"; break;
            case SVM_EXIT_MSR:                 name = "MSR"; break;
            case SVM_EXIT_TASK_SWITCH:         name = "TASK_SWITCH"; break;
            case SVM_EXIT_FERR_FREEZE:         name = "FERR_FREEZE"; break;
            case SVM_EXIT_SHUTDOWN:            name = "SHUTDOWN"; break;
            case SVM_EXIT_VMRUN:               name = "VMRUN"; break;
            case SVM_EXIT_VMMCALL:             name = "VMMCALL"; break;
            case SVM_EXIT_VMLOAD:              name = "VMLOAD"; break;
            case SVM_EXIT_VMSAVE:              name = "VMSAVE"; break;
            case SVM_EXIT_STGI:                name = "STGI"; break;
            case SVM_EXIT_CLGI:                name = "CLGI"; break;
            case SVM_EXIT_SKINIT:              name = "SKINIT"; break;
            case SVM_EXIT_RDTSCP:              name = "RDTSCP"; break;
            case SVM_EXIT_ICEBP:               name = "ICEBP"; break;
            case SVM_EXIT_WBINVD:              name = "WBINVD"; break;
            case SVM_EXIT_MONITOR:             name = "MONITOR"; break;
            case SVM_EXIT_MWAIT:               name = "MWAIT"; break;
            case SVM_EXIT_MWAIT_COND:          name = "MWAIT_COND"; break;
            case SVM_EXIT_XSETBV:              name = "XSETBV"; break;
            case SVM_EXIT_RDPRU:               name = "RDPRU"; break;
            case SVM_EXIT_EFER_WRITE_TRAP:     name = "EFER_WRITE_TRAP"; break;
            case SVM_EXIT_NPF:                 name = "NPF"; break;
            case SVM_EXIT_AVIC_INCOMPLETE_IPI: name = "AVIC_INCOMPLETE_IPI"; break;
            case SVM_EXIT_AVIC_NOACCEL:        name = "AVIC_NOACCEL"; break;
            case SVM_EXIT_VMGEXIT:             name = "VMGEXIT"; break;
            default:                           name = "UNKNOWN"; break;
        }
    }
    return svm_write_cstr(out_buf, out_cap, name);
}

/* ---- IOIO EXITINFO1 encode / decode ---- */

WASM_EXPORT DWORD svm_ioio_encode(
    BYTE is_in,
    BYTE is_str,
    BYTE is_rep,
    BYTE size_bytes,
    BYTE addr_bits,
    BYTE seg,
    DWORD port
) {
    DWORD info = 0u;
    if (is_in != 0u) {
        info |= SVM_IOIO_TYPE_IN;
    }
    if (is_str != 0u) {
        info |= SVM_IOIO_STR;
    }
    if (is_rep != 0u) {
        info |= SVM_IOIO_REP;
    }
    if (size_bytes == 1u) {
        info |= SVM_IOIO_SZ8;
    } else if (size_bytes == 2u) {
        info |= SVM_IOIO_SZ16;
    } else if (size_bytes == 4u) {
        info |= SVM_IOIO_SZ32;
    }
    if (addr_bits == 16u) {
        info |= SVM_IOIO_A16;
    } else if (addr_bits == 32u) {
        info |= SVM_IOIO_A32;
    } else if (addr_bits == 64u) {
        info |= SVM_IOIO_A64;
    }
    info |= ((DWORD)seg & SVM_IOIO_SEG_MASK) << SVM_IOIO_SEG_SHIFT;
    info |= (port & SVM_IOIO_PORT_MASK) << SVM_IOIO_PORT_SHIFT;
    return info;
}

WASM_EXPORT INT32 svm_ioio_decode(DWORD exitinfo1_lo, DWORD *out_fields) {
    DWORD size_bytes = 0u;
    DWORD addr_bits = 0u;
    if (out_fields == NULL) {
        return SVM_ERR_NULL;
    }
    if ((exitinfo1_lo & SVM_IOIO_SZ8) != 0u) {
        size_bytes = 1u;
    } else if ((exitinfo1_lo & SVM_IOIO_SZ16) != 0u) {
        size_bytes = 2u;
    } else if ((exitinfo1_lo & SVM_IOIO_SZ32) != 0u) {
        size_bytes = 4u;
    }
    if ((exitinfo1_lo & SVM_IOIO_A16) != 0u) {
        addr_bits = 16u;
    } else if ((exitinfo1_lo & SVM_IOIO_A32) != 0u) {
        addr_bits = 32u;
    } else if ((exitinfo1_lo & SVM_IOIO_A64) != 0u) {
        addr_bits = 64u;
    }
    out_fields[0] = (exitinfo1_lo & SVM_IOIO_TYPE_IN) ? 1u : 0u;                  /* is_in */
    out_fields[1] = (exitinfo1_lo & SVM_IOIO_STR) ? 1u : 0u;                      /* is_str */
    out_fields[2] = (exitinfo1_lo & SVM_IOIO_REP) ? 1u : 0u;                      /* is_rep */
    out_fields[3] = size_bytes;                                                   /* size_bytes */
    out_fields[4] = addr_bits;                                                    /* addr_bits */
    out_fields[5] = (exitinfo1_lo >> SVM_IOIO_SEG_SHIFT) & SVM_IOIO_SEG_MASK;     /* seg */
    out_fields[6] = (exitinfo1_lo >> SVM_IOIO_PORT_SHIFT) & SVM_IOIO_PORT_MASK;   /* port */
    return SVM_OK;
}

/* ---- EVENTINJ / EXITINTINFO 64-bit encode / decode ---- */

WASM_EXPORT INT32 svm_event_encode(
    BYTE vector,
    BYTE type,
    BYTE error_valid,
    BYTE valid,
    DWORD error_code,
    DWORD *out_lo,
    DWORD *out_hi
) {
    DWORD lo = 0u;
    if (out_lo == NULL || out_hi == NULL) {
        return SVM_ERR_NULL;
    }
    if (valid != 0u) {
        if (type != SVM_EVENT_TYPE_INTR &&
            type != SVM_EVENT_TYPE_NMI &&
            type != SVM_EVENT_TYPE_EXCP &&
            type != SVM_EVENT_TYPE_SOFTINT) {
            return SVM_ERR_INVALID_EVENT;
        }
        if (type == SVM_EVENT_TYPE_EXCP && vector >= 32u) {
            return SVM_ERR_INVALID_EVENT;
        }
        lo |= SVM_EVENT_VALID_BIT;
    }
    lo |= (DWORD)vector;
    lo |= ((DWORD)type & SVM_EVENT_TYPE_MASK) << SVM_EVENT_TYPE_SHIFT;
    if (error_valid != 0u) {
        lo |= SVM_EVENT_EV_BIT;
    }
    *out_lo = lo;
    *out_hi = (error_valid != 0u) ? error_code : 0u;
    return SVM_OK;
}

WASM_EXPORT INT32 svm_event_decode(DWORD lo, DWORD hi, DWORD *out_fields) {
    if (out_fields == NULL) {
        return SVM_ERR_NULL;
    }
    out_fields[0] = lo & SVM_EVENT_VECTOR_MASK;                                   /* vector */
    out_fields[1] = (lo >> SVM_EVENT_TYPE_SHIFT) & SVM_EVENT_TYPE_MASK;           /* type */
    out_fields[2] = (lo & SVM_EVENT_EV_BIT) ? 1u : 0u;                            /* error_valid */
    out_fields[3] = (lo & SVM_EVENT_VALID_BIT) ? 1u : 0u;                         /* valid */
    out_fields[4] = hi;                                                           /* error_code */
    out_fields[5] = (lo & SVM_EVENT_RESERVED_MASK) ? 1u : 0u;                     /* has_reserved */
    return SVM_OK;
}

WASM_EXPORT INT32 svm_ctrl_set_eventinj(
    BYTE *vmcb,
    DWORD vmcb_len,
    BYTE vector,
    BYTE type,
    BYTE error_valid,
    BYTE valid,
    DWORD error_code
) {
    DWORD lo = 0u;
    DWORD hi = 0u;
    INT32 rc = svm_event_encode(vector, type, error_valid, valid, error_code, &lo, &hi);
    if (rc != SVM_OK) {
        return rc;
    }
    return svm_vmcb_write_u64(vmcb, vmcb_len, SVM_CTRL_EVENTINJ, lo, hi);
}

/* ---- NPT (Nested Page Table) Entry & NPF EXITINFO1 codec ---- */

WASM_EXPORT INT32 svm_npt_encode_entry(
    DWORD phys_lo,
    DWORD phys_hi,
    DWORD flags,
    BYTE no_exec,
    DWORD *out_lo,
    DWORD *out_hi
) {
    if (out_lo == NULL || out_hi == NULL) {
        return SVM_ERR_NULL;
    }
    /* Physical address bits 51:12 */
    *out_lo = (phys_lo & 0xFFFFF000u) | (flags & 0x0FFFu);
    *out_hi = (phys_hi & 0x000FFFFFu) | (no_exec ? SVM_NPT_NX_HI : 0u);
    return SVM_OK;
}

WASM_EXPORT INT32 svm_npt_decode_entry(DWORD entry_lo, DWORD entry_hi, DWORD *out_fields) {
    if (out_fields == NULL) {
        return SVM_ERR_NULL;
    }
    out_fields[0] = entry_lo & 0xFFFFF000u;                   /* phys_lo */
    out_fields[1] = entry_hi & 0x000FFFFFu;                   /* phys_hi */
    out_fields[2] = entry_lo & 0x0FFFu;                       /* flags */
    out_fields[3] = (entry_lo & SVM_NPT_PRESENT) ? 1u : 0u;   /* present */
    out_fields[4] = (entry_lo & SVM_NPT_RW) ? 1u : 0u;        /* writable */
    out_fields[5] = (entry_lo & SVM_NPT_USER) ? 1u : 0u;      /* user */
    out_fields[6] = (entry_lo & SVM_NPT_PS) ? 1u : 0u;        /* large_page */
    out_fields[7] = (entry_hi & SVM_NPT_NX_HI) ? 1u : 0u;     /* no_exec */
    return SVM_OK;
}

WASM_EXPORT INT32 svm_npf_decode_exitinfo1(DWORD info_lo, DWORD info_hi, DWORD *out_fields) {
    if (out_fields == NULL) {
        return SVM_ERR_NULL;
    }
    out_fields[0] = (info_lo & SVM_NPF_PRESENT) ? 1u : 0u;               /* present */
    out_fields[1] = (info_lo & SVM_NPF_WRITE) ? 1u : 0u;                 /* write */
    out_fields[2] = (info_lo & SVM_NPF_USER) ? 1u : 0u;                  /* user */
    out_fields[3] = (info_lo & SVM_NPF_RSVD) ? 1u : 0u;                  /* rsvd */
    out_fields[4] = (info_lo & SVM_NPF_EXEC) ? 1u : 0u;                  /* exec */
    out_fields[5] = (info_lo & SVM_NPF_SHADOW_STACK) ? 1u : 0u;          /* shadow_stack */
    out_fields[6] = (info_hi & SVM_NPF_FINAL_TRANSLATION_HI) ? 1u : 0u;  /* final_gpa */
    out_fields[7] = (info_hi & SVM_NPF_GUEST_PT_WALK_HI) ? 1u : 0u;      /* guest_pt_walk */
    return SVM_OK;
}

WASM_EXPORT INT32 svm_npt_gpa_indices(DWORD gpa_lo, DWORD gpa_hi, DWORD *out_indices) {
    if (out_indices == NULL) {
        return SVM_ERR_NULL;
    }
    out_indices[0] = (gpa_hi >> 7) & 0x1FFu;                          /* PML4 [47:39] */
    out_indices[1] = ((gpa_hi & 0x7Fu) << 2) | (gpa_lo >> 30);        /* PDPT [38:30] */
    out_indices[2] = (gpa_lo >> 21) & 0x1FFu;                         /* PD   [29:21] */
    out_indices[3] = (gpa_lo >> 12) & 0x1FFu;                         /* PT   [20:12] */
    out_indices[4] = gpa_lo & 0xFFFu;                                 /* OFF  [11:0]  */
    return SVM_OK;
}
