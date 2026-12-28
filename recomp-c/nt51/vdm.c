/*
 * NT 5.1 (Windows XP) VDM / NTVDM Kernel Helper Core
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/internal/base/inc/vdm.h:
 *       VDMSERVICECLASS, VDMVIRTUALICA, ICA_* flags, VDM_PM_IRETBOP*,
 *       VDM_RM_IRETBOPSIZE, FIXED_NTVDMSTATE_*, VDM_* state flags,
 *       EFLAGS_* masks, VDM_INTERRUPTHANDLER, VDM_INT_* handler flags,
 *       ADLIB_* action codes, PM_CLI_CONTROL_*, VDMEVENTCLASS,
 *       VDM_NUMBER_OF_LPT, PRT_MODE_*, PRT_DATA_BUFFER_SIZE,
 *       VDMINTACK_* flags, VDMEVENTINFO, V86/PM_VIRTUAL_INT_EXTENSIONS
 *   - base/ntos/vdm/vdm.c:
 *       NtVdmControl service class surface
 *   - base/ntos/vdm/i386/vdmentry.c:
 *       VdmFeatures, VdmAdlibEmulation, VdmPMCliControl,
 *       VdmCheckPMCliTimeStamp, VdmSetPMCliTimeStamp, VdmClearPMCliTimeStamp
 *   - base/ntos/vdm/i386/vdmints.c:
 *       VdmpIcaScan, VdmpIcaAccept, VdmpRestartDelayedInterrupts,
 *       GetIretHookAddress, VdmpDispatchableIntPending,
 *       PushRmInterrupt (RM reflector CS/IP encoding),
 *       VdmDispatchInterrupts (cascade and EFLAGS clear rules)
 *   - base/ntos/vdm/i386/vdmnpx.c:
 *       MOD16, MOD32, VdmUserCr0MapIn, VdmUserCr0MapOut,
 *       VdmSkipNpxInstruction ModR/M and SIB length calculation
 *   - base/ntos/vdm/i386/vdmprint.c:
 *       VdmPrinterStatus simulation, VdmPrinterWriteData 16-byte buffer
 *   - base/ntos/vdm/i386/vdmfault.c:
 *       VdmDispatchPageFault 1MB limit check
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)
#define STATUS_INVALID_PARAMETER_1  ((NTSTATUS)0xC00000EF)
#define STATUS_ILLEGAL_INSTRUCTION  ((NTSTATUS)0xC000001D)

/* ---- VDMSERVICECLASS (public/internal/base/inc/vdm.h) ---- */

#define VdmStartExecution       0u
#define VdmQueueInterrupt       1u
#define VdmDelayInterrupt       2u
#define VdmInitialize           3u
#define VdmFeatures             4u
#define VdmSetInt21Handler      5u
#define VdmQueryDir             6u
#define VdmPrinterDirectIoOpen  7u
#define VdmPrinterDirectIoClose 8u
#define VdmPrinterInitialize    9u
#define VdmSetLdtEntries        10u
#define VdmSetProcessLdtInfo    11u
#define VdmAdlibEmulation       12u
#define VdmPMCliControl         13u
#define VdmServiceClassMax      14u

/* ---- VDM virtual ICA constants (public/internal/base/inc/vdm.h) ---- */

#define ICA_AEOI 0x0020u
#define ICA_SFNM 0x0100u
#define ICA_SMM  0x0200u

#define VDM_PM_IRETBOPSEG  0x147u
#define VDM_PM_IRETBOPOFF  0x6u
#define VDM_PM_IRETBOPSIZE 8u
#define VDM_RM_IRETBOPSIZE 4u

/* ---- Fixed VDM state linear address ---- */

#define FIXED_NTVDMSTATE_SEGMENT 0x70u
#define FIXED_NTVDMSTATE_OFFSET  0x14u
#define FIXED_NTVDMSTATE_LINEAR  ((FIXED_NTVDMSTATE_SEGMENT << 4) + FIXED_NTVDMSTATE_OFFSET)

/* ---- VDM state flags ---- */

#define VDM_INT_HARDWARE        0x00000001u
#define VDM_INT_TIMER           0x00000002u
#define VDM_INT_HOOK_IN_PM      0x00000004u
#define VDM_INTERRUPT_PENDING   (VDM_INT_HARDWARE | VDM_INT_TIMER)

#define VDM_BREAK_EXCEPTIONS    0x00000008u
#define VDM_BREAK_DEBUGGER      0x00000010u
#define VDM_PROFILE             0x00000020u
#define VDM_ANALYZE_PROFILE     0x00000040u
#define VDM_TRACE_HISTORY       0x00000080u

#define VDM_32BIT_APP           0x00000100u
#define VDM_VIRTUAL_INTERRUPTS  0x00000200u
#define VDM_ON_MIPS             0x00000400u
#define VDM_EXEC                0x00000800u
#define VDM_RM                  0x00001000u
#define VDM_USE_DBG_VDMEVENT    0x00004000u

#define VDM_WOWBLOCKED          0x00100000u
#define VDM_IDLEACTIVITY        0x00200000u
#define VDM_TIMECHANGE          0x00400000u
#define VDM_WOWHUNGAPP          0x00800000u
#define VDM_PE_MASK             0x80000000u

#define INITIAL_VDM_TIB_FLAGS   (VDM_USE_DBG_VDMEVENT | VDM_BREAK_DEBUGGER)

/* ---- EFLAGS masks (public/internal/base/inc/vdm.h + x86 VIF/VIP) ---- */

#define EFLAGS_TF_MASK   0x00000100u
#define EFLAGS_IF_MASK   0x00000200u
#define EFLAGS_PL_MASK   0x00003000u
#define EFLAGS_NT_MASK   0x00004000u
#define EFLAGS_RF_MASK   0x00010000u
#define EFLAGS_VM_MASK   0x00020000u
#define EFLAGS_AC_MASK   0x00040000u
#define EFLAGS_VIF_MASK  0x00080000u
#define EFLAGS_VIP_MASK  0x00100000u

/* ---- Interrupt handler flags ---- */

#define VDM_INT_INT_GATE  0x00000001u
#define VDM_INT_TRAP_GATE 0x00000000u
#define VDM_INT_32        0x00000002u
#define VDM_INT_16        0x00000000u
#define VDM_INT_HOOKED    0x00000004u

/* ---- Adlib action codes ---- */

#define ADLIB_USER_EMULATION   0u
#define ADLIB_DIRECT_IO        1u
#define ADLIB_KERNEL_EMULATION 2u

/* ---- Protected-mode CLI control codes ---- */

#define PM_CLI_CONTROL_DISABLE 0u
#define PM_CLI_CONTROL_ENABLE  1u
#define PM_CLI_CONTROL_CHECK   2u
#define PM_CLI_CONTROL_SET     3u
#define PM_CLI_CONTROL_CLEAR   4u
#define PM_CLI_CONTROL_FLAG    0x00000001u

/* ---- Virtual interrupt extension feature flags ---- */

#define V86_VIRTUAL_INT_EXTENSIONS 0x00000001u
#define PM_VIRTUAL_INT_EXTENSIONS  0x00000002u

/* ---- VDMEVENTCLASS ---- */

#define VdmIO       0u
#define VdmStringIO 1u
#define VdmMemAccess 2u
#define VdmIntAck   3u
#define VdmBop      4u
#define VdmError    5u
#define VdmIrq13    6u
#define VdmMaxEvent 7u

/* ---- VDMINTACK flags ---- */

#define VDMINTACK_RAEOIMASK 0x0000FFFFu
#define VDMINTACK_SLAVE     0x00010000u
#define VDMINTACK_AEOI      0x00020000u

/* ---- Printer constants (base/ntos/vdm/i386/vdmprint.c) ---- */

#define VDM_NUMBER_OF_LPT            3u
#define PRT_MODE_NO_SIMULATION       1u
#define PRT_MODE_SIMULATE_STATUS_PORT 2u
#define PRT_MODE_DIRECT_IO           3u
#define PRT_MODE_VDD_CONNECTED       4u
#define PRT_DATA_BUFFER_SIZE         16u

#define PRT_DATA_PORT_OFFSET    0u
#define PRT_STATUS_PORT_OFFSET  1u
#define PRT_CONTROL_PORT_OFFSET 2u
#define PRT_IRQ_BIT             0x10u
#define PRT_NOTBUSY             0x80u
#define PRT_HOST_LPT_BUSY       0x01u
#define PRT_STATUS_REG_MASK     0x07u

/* ---- CR0 bits for NPX mapping (base/ntos/vdm/i386/vdmnpx.c) ---- */

#define CR0_PE_BIT 0x01u
#define CR0_MP_BIT 0x02u
#define CR0_EM_BIT 0x04u

/* ---- Static pool capacities ---- */

#define VDM_IVT_VECTORS   256u
#define VDM_BDA_SIZE      256u
#define VDM_IO_TRAP_MAX   64u
#define VDM_EVENT_WIRE_SZ 32u

/* ---- Internal state structures ---- */

typedef struct {
    LONG   ica_count[8];
    LONG   ica_int_line;
    LONG   ica_cpu_int;
    USHORT ica_base;
    USHORT ica_hipri;
    USHORT ica_mode;
    BYTE   ica_master;
    BYTE   ica_irr;
    BYTE   ica_isr;
    BYTE   ica_imr;
    BYTE   ica_ssr;
} VDMVIRTUALICA;

typedef struct {
    USHORT cs_selector;
    USHORT flags;
    ULONG  eip;
} VDM_INTERRUPTHANDLER;

typedef struct {
    BYTE   active;
    BYTE   pad0;
    USHORT port_start;
    USHORT port_end;
    USHORT action;
    USHORT flags;
    USHORT last_port;
    BYTE   last_size;
    BYTE   last_read;
    ULONG  handler_id;
    ULONG  hit_count;
    ULONG  last_value;
} VDM_IO_TRAP_ENTRY;

typedef struct {
    USHORT virt_port_start;
    USHORT virt_port_end;
    USHORT phys_port_start;
    USHORT phys_port_end;
    USHORT action;
    BYTE   index_reg;
    BYTE   status;
} VDM_ADLIB_STATE;

typedef struct {
    USHORT port_addr[VDM_NUMBER_OF_LPT];
    BYTE   mode[VDM_NUMBER_OF_LPT];
    BYTE   state[VDM_NUMBER_OF_LPT];
    BYTE   status[VDM_NUMBER_OF_LPT];
    BYTE   control[VDM_NUMBER_OF_LPT];
    BYTE   host_state[VDM_NUMBER_OF_LPT];
    USHORT bytes_in_buffer[VDM_NUMBER_OF_LPT];
    BYTE   buffer[VDM_NUMBER_OF_LPT][PRT_DATA_BUFFER_SIZE];
    ULONG  scratch;
} VDM_PRINTER_STATE;

typedef struct {
    ULONG size;
    ULONG event_class;
    ULONG instr_size;
    ULONG word0;
    ULONG word1;
    ULONG word2;
    ULONG word3;
    ULONG word4;
} VDM_EVENT_STATE;

/* ---- Global static pools ---- */

static ULONG g_ntvdm_state = INITIAL_VDM_TIB_FLAGS;
static ULONG g_virtual_int_ext = 0u;
static BYTE  g_iopl_allowed = 0u;
static ULONG g_vdm_control = 0u;
static ULONG g_pm_cli_timestamp = 0u;
static ULONG g_pm_cli_max_time = 1u;

static VDMVIRTUALICA g_ica_master;
static VDMVIRTUALICA g_ica_slave;
static ULONG g_delay_irq = 0u;
static ULONG g_delay_iret = 0u;
static ULONG g_undelay_irq = 0u;
static ULONG g_iret_hooked = 0u;
static ULONG g_rm_bop_table = 0u;
static ULONG g_last_int_ack_info = 0u;

static BYTE g_ivt[VDM_IVT_VECTORS * 4u];
static BYTE g_bda[VDM_BDA_SIZE];

static VDM_INTERRUPTHANDLER g_int_table[VDM_IVT_VECTORS];
static VDM_IO_TRAP_ENTRY    g_io_traps[VDM_IO_TRAP_MAX];
static VDM_ADLIB_STATE      g_adlib;
static VDM_PRINTER_STATE    g_printer;
static VDM_EVENT_STATE      g_event;

/* ---- NPX constant tables (base/ntos/vdm/i386/vdmnpx.c) ---- */

static const BYTE g_mod16[4] = { 0u, 1u, 2u, 0u };
static const BYTE g_mod32[4] = { 0u, 1u, 4u, 0u };

static const BYTE g_cr0_map_in[4] = {
    /* !EM !MP */ 0u,
    /* !EM  MP */ CR0_PE_BIT,
    /*  EM !MP */ CR0_EM_BIT,
    /*  EM  MP */ (BYTE)(CR0_EM_BIT | CR0_MP_BIT)
};

static const BYTE g_cr0_map_out[8] = {
    /* !EM !MP !PE */ 0u,
    /* !EM !MP  PE */ CR0_MP_BIT,
    /* !EM  MP !PE */ CR0_MP_BIT,
    /* !EM  MP  PE */ CR0_MP_BIT,
    /*  EM !MP !PE */ CR0_EM_BIT,
    /*  EM !MP  PE */ (BYTE)(CR0_EM_BIT | CR0_MP_BIT),
    /*  EM  MP !PE */ (BYTE)(CR0_EM_BIT | CR0_MP_BIT),
    /*  EM  MP  PE */ (BYTE)(CR0_EM_BIT | CR0_MP_BIT)
};

/* ---- Internal helpers ---- */

static void vdm_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void vdm_put_u32_le(BYTE *out, ULONG v) {
    out[0] = (BYTE)(v & 0xFFu);
    out[1] = (BYTE)((v >> 8) & 0xFFu);
    out[2] = (BYTE)((v >> 16) & 0xFFu);
    out[3] = (BYTE)((v >> 24) & 0xFFu);
}

static ULONG vdm_get_u32_le(const BYTE *in) {
    return ((ULONG)in[0])
         | ((ULONG)in[1] << 8)
         | ((ULONG)in[2] << 16)
         | ((ULONG)in[3] << 24);
}

static VDMVIRTUALICA *vdm_ica_select(BYTE is_slave) {
    return is_slave ? &g_ica_slave : &g_ica_master;
}

static void vdm_ica_reset_internal(void) {
    vdm_zero(&g_ica_master, sizeof(g_ica_master));
    vdm_zero(&g_ica_slave, sizeof(g_ica_slave));

    g_ica_master.ica_base = 0x08u;
    g_ica_master.ica_master = 1u;
    g_ica_master.ica_int_line = -1;
    g_ica_master.ica_ssr = 0x04u; /* IRQ2 cascade bitmask on master */

    g_ica_slave.ica_base = 0x70u;
    g_ica_slave.ica_master = 0u;
    g_ica_slave.ica_int_line = -1;
    g_ica_slave.ica_ssr = 2u; /* cascade line number on master */

    g_delay_irq = 0u;
    g_delay_iret = 0u;
    g_undelay_irq = 0u;
    g_iret_hooked = 0u;
    g_rm_bop_table = 0u;
    g_last_int_ack_info = 0u;
}

/* ---- Reset & service helpers ---- */

WASM_EXPORT
void vdm_reset_all(void) {
    g_ntvdm_state = INITIAL_VDM_TIB_FLAGS;
    g_virtual_int_ext = 0u;
    g_iopl_allowed = 0u;
    g_vdm_control = 0u;
    g_pm_cli_timestamp = 0u;
    g_pm_cli_max_time = 1u;

    vdm_ica_reset_internal();
    vdm_zero(g_ivt, sizeof(g_ivt));
    vdm_zero(g_bda, sizeof(g_bda));
    vdm_zero(g_int_table, sizeof(g_int_table));
    vdm_zero(g_io_traps, sizeof(g_io_traps));
    vdm_zero(&g_adlib, sizeof(g_adlib));
    g_adlib.status = 0x06u;
    vdm_zero(&g_printer, sizeof(g_printer));
    vdm_zero(&g_event, sizeof(g_event));
}

WASM_EXPORT
BOOLEAN vdm_control_query_service_valid(ULONG service) {
    return (BOOLEAN)(service < VdmServiceClassMax);
}

/* ---- Real-mode seg:off / IVT / BDA math ---- */

WASM_EXPORT
ULONG vdm_seg_off_to_linear(USHORT seg, USHORT off, BYTE a20_enabled) {
    ULONG lin = ((ULONG)seg << 4) + (ULONG)off;
    return a20_enabled ? (lin & 0x1FFFFFu) : (lin & 0xFFFFFu);
}

WASM_EXPORT
ULONG vdm_packed_to_linear(ULONG seg_off, BYTE a20_enabled) {
    USHORT seg = (USHORT)(seg_off >> 16);
    USHORT off = (USHORT)(seg_off & 0xFFFFu);
    return vdm_seg_off_to_linear(seg, off, a20_enabled);
}

WASM_EXPORT
USHORT vdm_linear_to_seg(ULONG linear) {
    return (USHORT)((linear >> 4) & 0xFFFFu);
}

WASM_EXPORT
USHORT vdm_linear_to_off(ULONG linear) {
    return (USHORT)(linear & 0x000Fu);
}

WASM_EXPORT
ULONG vdm_fixed_state_linear(void) {
    return FIXED_NTVDMSTATE_LINEAR;
}

WASM_EXPORT
BOOLEAN vdm_is_below_1mb(ULONG addr) {
    return (BOOLEAN)(addr < 0x00100000u);
}

WASM_EXPORT
ULONG vdm_ivt_entry_addr(BYTE int_num) {
    return (ULONG)int_num * 4u;
}

WASM_EXPORT
void vdm_ivt_set_entry(BYTE int_num, USHORT seg, USHORT off) {
    ULONG idx = (ULONG)int_num * 4u;
    g_ivt[idx + 0u] = (BYTE)(off & 0xFFu);
    g_ivt[idx + 1u] = (BYTE)((off >> 8) & 0xFFu);
    g_ivt[idx + 2u] = (BYTE)(seg & 0xFFu);
    g_ivt[idx + 3u] = (BYTE)((seg >> 8) & 0xFFu);
}

WASM_EXPORT
ULONG vdm_ivt_get_entry(BYTE int_num) {
    ULONG idx = (ULONG)int_num * 4u;
    ULONG off = (ULONG)g_ivt[idx + 0u] | ((ULONG)g_ivt[idx + 1u] << 8);
    ULONG seg = (ULONG)g_ivt[idx + 2u] | ((ULONG)g_ivt[idx + 3u] << 8);
    return (seg << 16) | off;
}

WASM_EXPORT
ULONG vdm_bda_addr(USHORT offset) {
    if (offset >= VDM_BDA_SIZE) {
        return 0xFFFFFFFFu;
    }
    return 0x0400u + (ULONG)offset;
}

WASM_EXPORT
BOOLEAN vdm_bda_write8(USHORT offset, BYTE val) {
    if (offset >= VDM_BDA_SIZE) {
        return FALSE;
    }
    g_bda[offset] = val;
    return TRUE;
}

WASM_EXPORT
BYTE vdm_bda_read8(USHORT offset) {
    if (offset >= VDM_BDA_SIZE) {
        return 0u;
    }
    return g_bda[offset];
}

WASM_EXPORT
BOOLEAN vdm_bda_write16(USHORT offset, USHORT val) {
    if ((ULONG)offset + 1u >= VDM_BDA_SIZE) {
        return FALSE;
    }
    g_bda[offset] = (BYTE)(val & 0xFFu);
    g_bda[offset + 1u] = (BYTE)((val >> 8) & 0xFFu);
    return TRUE;
}

WASM_EXPORT
USHORT vdm_bda_read16(USHORT offset) {
    if ((ULONG)offset + 1u >= VDM_BDA_SIZE) {
        return 0u;
    }
    return (USHORT)((USHORT)g_bda[offset] | ((USHORT)g_bda[offset + 1u] << 8));
}

WASM_EXPORT
ULONG vdm_rm_reflector_addr(ULONG dosx_rm_reflector, BYTE int_num) {
    USHORT cs = (USHORT)((dosx_rm_reflector >> 16) & 0xFFFFu);
    USHORT ip = (USHORT)(dosx_rm_reflector & 0xFFFFu);
    cs = (USHORT)(cs - (USHORT)int_num);
    ip = (USHORT)(ip + (USHORT)((ULONG)int_num * 16u));
    return ((ULONG)cs << 16) | (ULONG)ip;
}

/* ---- VDM state & EFLAGS helpers (vdmentry.c, vdmints.c) ---- */

WASM_EXPORT
ULONG vdm_state_get(void) {
    return g_ntvdm_state;
}

WASM_EXPORT
void vdm_state_set(ULONG value) {
    g_ntvdm_state = value;
}

WASM_EXPORT
ULONG vdm_state_set_bits(ULONG bits) {
    g_ntvdm_state |= bits;
    return g_ntvdm_state;
}

WASM_EXPORT
ULONG vdm_state_clear_bits(ULONG bits) {
    g_ntvdm_state &= ~bits;
    return g_ntvdm_state;
}

WASM_EXPORT
void vdm_set_virtual_int_extensions(ULONG flags) {
    g_virtual_int_ext = flags & (V86_VIRTUAL_INT_EXTENSIONS | PM_VIRTUAL_INT_EXTENSIONS);
}

WASM_EXPORT
void vdm_set_iopl_allowed(BYTE allowed) {
    g_iopl_allowed = allowed ? 1u : 0u;
}

WASM_EXPORT
ULONG vdm_features_query(void) {
    if (g_iopl_allowed) {
        return V86_VIRTUAL_INT_EXTENSIONS;
    }
    return g_virtual_int_ext & ~PM_VIRTUAL_INT_EXTENSIONS;
}

WASM_EXPORT
BOOLEAN vdm_eflags_is_v86(ULONG eflags) {
    return (BOOLEAN)((eflags & EFLAGS_VM_MASK) != 0u);
}

WASM_EXPORT
BOOLEAN vdm_eflags_get_if(ULONG eflags) {
    return (BOOLEAN)((eflags & EFLAGS_IF_MASK) != 0u);
}

WASM_EXPORT
BOOLEAN vdm_eflags_get_vif(ULONG eflags) {
    return (BOOLEAN)((eflags & EFLAGS_VIF_MASK) != 0u);
}

WASM_EXPORT
BOOLEAN vdm_eflags_get_vip(ULONG eflags) {
    return (BOOLEAN)((eflags & EFLAGS_VIP_MASK) != 0u);
}

WASM_EXPORT
ULONG vdm_eflags_set_if(ULONG eflags, BYTE on) {
    return on ? (eflags | EFLAGS_IF_MASK) : (eflags & ~EFLAGS_IF_MASK);
}

WASM_EXPORT
ULONG vdm_eflags_set_vif(ULONG eflags, BYTE on) {
    return on ? (eflags | EFLAGS_VIF_MASK) : (eflags & ~EFLAGS_VIF_MASK);
}

WASM_EXPORT
ULONG vdm_eflags_set_vip(ULONG eflags, BYTE on) {
    return on ? (eflags | EFLAGS_VIP_MASK) : (eflags & ~EFLAGS_VIP_MASK);
}

WASM_EXPORT
ULONG vdm_eflags_clear_for_int_dispatch(ULONG eflags) {
    BOOLEAN is_v86 = (BOOLEAN)((eflags & EFLAGS_VM_MASK) != 0u);
    if (((g_virtual_int_ext & V86_VIRTUAL_INT_EXTENSIONS) && is_v86) ||
        ((g_virtual_int_ext & PM_VIRTUAL_INT_EXTENSIONS) && !is_v86)) {
        eflags &= ~EFLAGS_VIF_MASK;
    } else if (!g_iopl_allowed || !is_v86) {
        g_ntvdm_state &= ~VDM_VIRTUAL_INTERRUPTS;
    } else {
        eflags &= ~EFLAGS_IF_MASK;
    }
    eflags &= ~(EFLAGS_NT_MASK | EFLAGS_TF_MASK);
    return eflags;
}

WASM_EXPORT
ULONG vdm_eflags_maybe_set_vip(ULONG eflags) {
    BOOLEAN is_v86 = (BOOLEAN)((eflags & EFLAGS_VM_MASK) != 0u);
    if (!(g_ntvdm_state & VDM_INTERRUPT_PENDING)) {
        return eflags;
    }
    if (((g_virtual_int_ext & V86_VIRTUAL_INT_EXTENSIONS) && is_v86) ||
        ((g_virtual_int_ext & PM_VIRTUAL_INT_EXTENSIONS) && !is_v86)) {
        eflags |= EFLAGS_VIP_MASK;
    }
    return eflags;
}

WASM_EXPORT
void vdm_pm_cli_set_max_time(ULONG max_time) {
    g_pm_cli_max_time = max_time ? max_time : 1u;
}

static void vdm_pm_cli_check_internal(ULONG user_time) {
    if ((g_vdm_control & PM_CLI_CONTROL_FLAG) && g_pm_cli_timestamp != 0u) {
        if (((user_time + 1u) - g_pm_cli_timestamp) >= g_pm_cli_max_time) {
            g_pm_cli_timestamp = 0u;
            g_ntvdm_state |= VDM_VIRTUAL_INTERRUPTS;
        }
    }
}

WASM_EXPORT
NTSTATUS vdm_pm_cli_control(ULONG control, ULONG user_time) {
    switch (control) {
    case PM_CLI_CONTROL_DISABLE:
        g_vdm_control &= ~PM_CLI_CONTROL_FLAG;
        return STATUS_SUCCESS;
    case PM_CLI_CONTROL_ENABLE:
        g_vdm_control |= PM_CLI_CONTROL_FLAG;
        if ((g_ntvdm_state & VDM_VIRTUAL_INTERRUPTS) == 0u) {
            g_pm_cli_timestamp = user_time + 1u;
        }
        return STATUS_SUCCESS;
    case PM_CLI_CONTROL_CHECK:
        vdm_pm_cli_check_internal(user_time);
        return STATUS_SUCCESS;
    case PM_CLI_CONTROL_SET:
        if ((g_vdm_control & PM_CLI_CONTROL_FLAG) && g_pm_cli_timestamp == 0u) {
            g_pm_cli_timestamp = user_time + 1u;
        }
        return STATUS_SUCCESS;
    case PM_CLI_CONTROL_CLEAR:
        if (g_vdm_control & PM_CLI_CONTROL_FLAG) {
            g_pm_cli_timestamp = 0u;
        }
        return STATUS_SUCCESS;
    default:
        return STATUS_INVALID_PARAMETER_1;
    }
}

WASM_EXPORT
BOOLEAN vdm_dispatchable_int_pending(ULONG eflags, ULONG user_time) {
    if (eflags & EFLAGS_VM_MASK) {
        if (g_virtual_int_ext & V86_VIRTUAL_INT_EXTENSIONS) {
            return (BOOLEAN)((eflags & EFLAGS_VIF_MASK) != 0u);
        }
        if (g_iopl_allowed) {
            return (BOOLEAN)((eflags & EFLAGS_IF_MASK) != 0u);
        }
        return (BOOLEAN)((g_ntvdm_state & VDM_VIRTUAL_INTERRUPTS) != 0u);
    }

    if (g_virtual_int_ext & PM_VIRTUAL_INT_EXTENSIONS) {
        return (BOOLEAN)((eflags & EFLAGS_VIF_MASK) != 0u);
    }

    if ((g_ntvdm_state & VDM_VIRTUAL_INTERRUPTS) == 0u) {
        vdm_pm_cli_check_internal(user_time);
    }
    return (BOOLEAN)((g_ntvdm_state & VDM_VIRTUAL_INTERRUPTS) != 0u);
}

/* ---- Virtual 8259A PIC (VDMVIRTUALICA) (base/ntos/vdm/i386/vdmints.c) ---- */

WASM_EXPORT
void vdm_ica_reset(void) {
    vdm_ica_reset_internal();
}

WASM_EXPORT
void vdm_ica_set_base(BYTE is_slave, BYTE base) {
    vdm_ica_select(is_slave)->ica_base = (USHORT)base;
}

WASM_EXPORT
BYTE vdm_ica_get_base(BYTE is_slave) {
    return (BYTE)vdm_ica_select(is_slave)->ica_base;
}

WASM_EXPORT
void vdm_ica_set_mode(BYTE is_slave, USHORT mode) {
    vdm_ica_select(is_slave)->ica_mode = mode;
}

WASM_EXPORT
USHORT vdm_ica_get_mode(BYTE is_slave) {
    return vdm_ica_select(is_slave)->ica_mode;
}

WASM_EXPORT
void vdm_ica_set_imr(BYTE is_slave, BYTE imr) {
    vdm_ica_select(is_slave)->ica_imr = imr;
}

WASM_EXPORT
BYTE vdm_ica_get_imr(BYTE is_slave) {
    return vdm_ica_select(is_slave)->ica_imr;
}

WASM_EXPORT
BYTE vdm_ica_get_irr(BYTE is_slave) {
    return vdm_ica_select(is_slave)->ica_irr;
}

WASM_EXPORT
BYTE vdm_ica_get_isr(BYTE is_slave) {
    return vdm_ica_select(is_slave)->ica_isr;
}

WASM_EXPORT
void vdm_ica_set_hipri(BYTE is_slave, BYTE hipri) {
    vdm_ica_select(is_slave)->ica_hipri = (USHORT)(hipri & 7u);
}

WASM_EXPORT
BYTE vdm_ica_get_hipri(BYTE is_slave) {
    return (BYTE)vdm_ica_select(is_slave)->ica_hipri;
}

WASM_EXPORT
void vdm_ica_set_delay_irq(ULONG mask) {
    g_delay_irq = mask;
}

WASM_EXPORT
ULONG vdm_ica_get_delay_irq(void) {
    return g_delay_irq;
}

WASM_EXPORT
void vdm_ica_set_delay_iret(ULONG mask) {
    g_delay_iret = mask;
}

WASM_EXPORT
ULONG vdm_ica_get_delay_iret(void) {
    return g_delay_iret;
}

WASM_EXPORT
void vdm_ica_set_iret_hooked(ULONG mask) {
    g_iret_hooked = mask;
}

WASM_EXPORT
void vdm_ica_set_rm_bop_table(ULONG addr) {
    g_rm_bop_table = addr;
}

WASM_EXPORT
LONG vdm_ica_scan(BYTE is_slave) {
    VDMVIRTUALICA *ica = vdm_ica_select(is_slave);
    ULONG irr_imr_delay = g_delay_irq | g_delay_iret;
    ULONG active_isr;
    int i;
    int line;
    BYTE bit;

    if (is_slave) {
        irr_imr_delay >>= 8;
    }

    irr_imr_delay = (ULONG)ica->ica_irr & ~(ULONG)(ica->ica_imr | (BYTE)irr_imr_delay);
    if (!irr_imr_delay) {
        return -1;
    }

    active_isr = (ica->ica_mode & (ICA_SMM | ICA_SFNM)) ? 0u : (ULONG)ica->ica_isr;

    for (i = 0; i < 8; i++) {
        line = (int)((ica->ica_hipri + (USHORT)i) & 7u);
        bit = (BYTE)(1u << line);
        if (active_isr & (ULONG)bit) {
            break;
        }
        if (irr_imr_delay & (ULONG)bit) {
            return (LONG)line;
        }
    }

    return -1;
}

WASM_EXPORT
LONG vdm_ica_accept(BYTE is_slave) {
    VDMVIRTUALICA *ica = vdm_ica_select(is_slave);
    LONG line;
    BYTE bit;

    ica->ica_cpu_int = 0;
    line = vdm_ica_scan(is_slave);
    if (line < 0) {
        return -1;
    }

    bit = (BYTE)(1u << line);
    ica->ica_isr |= bit;

    if (--ica->ica_count[line] <= 0) {
        ica->ica_irr &= (BYTE)(~bit);
        ica->ica_count[line] = 0;
    }

    return line;
}

WASM_EXPORT
BOOLEAN vdm_ica_raise_irq(BYTE irq) {
    BYTE line;
    BYTE bit;
    VDMVIRTUALICA *ica;

    if (irq >= 16u) {
        return FALSE;
    }

    if (irq >= 8u) {
        line = (BYTE)(irq - 8u);
        ica = &g_ica_slave;
        bit = (BYTE)(1u << line);
        ica->ica_irr |= bit;
        ica->ica_count[line]++;

        if (vdm_ica_scan(1u) >= 0) {
            BYTE cas_line = g_ica_slave.ica_ssr;
            BYTE cas_bit = (BYTE)(1u << cas_line);
            g_ica_slave.ica_cpu_int = 1;
            g_ica_master.ica_irr |= cas_bit;
            g_ica_master.ica_count[cas_line]++;
        }
    } else {
        line = irq;
        ica = &g_ica_master;
        bit = (BYTE)(1u << line);
        ica->ica_irr |= bit;
        ica->ica_count[line]++;
    }

    if (vdm_ica_scan(0u) >= 0) {
        g_ica_master.ica_cpu_int = 1;
        g_ntvdm_state |= VDM_INT_HARDWARE;
    }

    return TRUE;
}

WASM_EXPORT
BOOLEAN vdm_ica_clear_irq(BYTE irq) {
    BYTE line;
    BYTE bit;
    VDMVIRTUALICA *ica;

    if (irq >= 16u) {
        return FALSE;
    }

    if (irq >= 8u) {
        line = (BYTE)(irq - 8u);
        ica = &g_ica_slave;
    } else {
        line = irq;
        ica = &g_ica_master;
    }

    bit = (BYTE)(1u << line);
    ica->ica_irr &= (BYTE)(~bit);
    ica->ica_count[line] = 0;
    return TRUE;
}

WASM_EXPORT
LONG vdm_ica_restart_delayed(void) {
    LONG line;

    g_undelay_irq = 0u;
    line = vdm_ica_scan(1u);
    if (line != -1) {
        BYTE cas_line = g_ica_slave.ica_ssr;
        g_ica_slave.ica_int_line = line;
        g_ica_slave.ica_cpu_int = 1;

        g_ica_master.ica_irr |= (BYTE)(1u << cas_line);
        g_ica_master.ica_count[cas_line]++;
    }

    line = vdm_ica_scan(0u);
    if (line != -1) {
        g_ica_master.ica_cpu_int = 1;
        g_ica_master.ica_int_line = line;
    }

    return line;
}

WASM_EXPORT
LONG vdm_ica_accept_cascade(void) {
    LONG irq_line;
    VDMVIRTUALICA *adapter = &g_ica_master;

    g_ntvdm_state &= ~VDM_INT_HARDWARE;
    g_last_int_ack_info = 0u;

    irq_line = vdm_ica_accept(0u);
    if (irq_line >= 0) {
        BYTE bit = (BYTE)(1u << irq_line);
        if (g_ica_master.ica_ssr & bit) {
            adapter = &g_ica_slave;
            irq_line = vdm_ica_accept(1u);
            if (irq_line < 0) {
                g_ica_master.ica_isr &= (BYTE)(~bit);
            }
        }
    }

    if (irq_line < 0) {
        return -1;
    }

    if (adapter->ica_mode & ICA_AEOI) {
        g_last_int_ack_info = VDMINTACK_AEOI;
        if (adapter == &g_ica_slave) {
            g_last_int_ack_info |= VDMINTACK_SLAVE;
        }
    }

    return (LONG)(irq_line + (LONG)adapter->ica_base);
}

WASM_EXPORT
ULONG vdm_ica_get_int_ack_info(void) {
    return g_last_int_ack_info;
}

WASM_EXPORT
LONG vdm_ica_eoi(BYTE is_slave, BYTE specific, BYTE irq_line, BYTE rotate) {
    VDMVIRTUALICA *ica = vdm_ica_select(is_slave);
    LONG cleared = -1;

    if (specific) {
        BYTE line = (BYTE)(irq_line & 7u);
        BYTE bit = (BYTE)(1u << line);
        if (ica->ica_isr & bit) {
            ica->ica_isr &= (BYTE)(~bit);
            cleared = (LONG)line;
        }
        if (rotate) {
            ica->ica_hipri = (USHORT)((line + 1u) & 7u);
        }
    } else {
        int i;
        for (i = 0; i < 8; i++) {
            BYTE line = (BYTE)((ica->ica_hipri + (USHORT)i) & 7u);
            BYTE bit = (BYTE)(1u << line);
            if (ica->ica_isr & bit) {
                ica->ica_isr &= (BYTE)(~bit);
                cleared = (LONG)line;
                if (rotate) {
                    ica->ica_hipri = (USHORT)((line + 1u) & 7u);
                }
                break;
            }
        }
    }

    if (is_slave && g_ica_slave.ica_isr == 0u && vdm_ica_scan(1u) < 0) {
        BYTE cas_line = g_ica_slave.ica_ssr;
        g_ica_master.ica_irr &= (BYTE)(~(1u << cas_line));
        g_ica_master.ica_count[cas_line] = 0;
    }

    return cleared;
}

WASM_EXPORT
ULONG vdm_ica_get_iret_hook_addr(ULONG eflags, BYTE irq) {
    ULONG irq_mask;
    ULONG addr_bop_table;
    ULONG iret_bop_size;

    if (irq >= 16u) {
        return 0u;
    }

    irq_mask = 1u << irq;
    if (!(irq_mask & g_iret_hooked) || !g_rm_bop_table) {
        return 0u;
    }

    if (eflags & EFLAGS_VM_MASK) {
        addr_bop_table = g_rm_bop_table;
        iret_bop_size = VDM_RM_IRETBOPSIZE;
    } else {
        addr_bop_table = (VDM_PM_IRETBOPSEG << 16) | VDM_PM_IRETBOPOFF;
        iret_bop_size = VDM_PM_IRETBOPSIZE;
    }

    g_delay_iret |= irq_mask;
    return addr_bop_table + iret_bop_size * (ULONG)irq;
}

/* ---- I/O port trap range table ---- */

WASM_EXPORT
void vdm_io_trap_reset(void) {
    vdm_zero(g_io_traps, sizeof(g_io_traps));
}

WASM_EXPORT
LONG vdm_io_trap_register(
    USHORT port_start,
    USHORT port_end,
    ULONG  handler_id,
    USHORT action,
    USHORT flags
) {
    ULONG i;
    if (port_end < port_start) {
        return -1;
    }

    for (i = 0u; i < VDM_IO_TRAP_MAX; i++) {
        if (!g_io_traps[i].active) {
            g_io_traps[i].active = 1u;
            g_io_traps[i].port_start = port_start;
            g_io_traps[i].port_end = port_end;
            g_io_traps[i].handler_id = handler_id;
            g_io_traps[i].action = action;
            g_io_traps[i].flags = flags;
            g_io_traps[i].hit_count = 0u;
            g_io_traps[i].last_port = 0u;
            g_io_traps[i].last_size = 0u;
            g_io_traps[i].last_read = 0u;
            g_io_traps[i].last_value = 0u;
            return (LONG)i;
        }
    }

    return -1;
}

WASM_EXPORT
BOOLEAN vdm_io_trap_unregister(LONG slot) {
    if (slot < 0 || (ULONG)slot >= VDM_IO_TRAP_MAX || !g_io_traps[slot].active) {
        return FALSE;
    }
    vdm_zero(&g_io_traps[slot], sizeof(g_io_traps[slot]));
    return TRUE;
}

WASM_EXPORT
LONG vdm_io_trap_lookup(USHORT port) {
    ULONG i;
    for (i = 0u; i < VDM_IO_TRAP_MAX; i++) {
        if (g_io_traps[i].active &&
            port >= g_io_traps[i].port_start &&
            port <= g_io_traps[i].port_end) {
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT
LONG vdm_io_trap_dispatch(USHORT port, USHORT size, BYTE is_read, ULONG value) {
    LONG slot = vdm_io_trap_lookup(port);
    if (slot < 0) {
        return -1;
    }

    g_io_traps[slot].hit_count++;
    g_io_traps[slot].last_port = port;
    g_io_traps[slot].last_size = (BYTE)size;
    g_io_traps[slot].last_read = is_read ? 1u : 0u;
    g_io_traps[slot].last_value = value;

    return (LONG)g_io_traps[slot].handler_id;
}

WASM_EXPORT
ULONG vdm_io_trap_get_hits(LONG slot) {
    if (slot < 0 || (ULONG)slot >= VDM_IO_TRAP_MAX || !g_io_traps[slot].active) {
        return 0u;
    }
    return g_io_traps[slot].hit_count;
}

WASM_EXPORT
USHORT vdm_io_trap_get_action(LONG slot) {
    if (slot < 0 || (ULONG)slot >= VDM_IO_TRAP_MAX || !g_io_traps[slot].active) {
        return 0u;
    }
    return g_io_traps[slot].action;
}

WASM_EXPORT
USHORT vdm_io_trap_get_last_port(LONG slot) {
    if (slot < 0 || (ULONG)slot >= VDM_IO_TRAP_MAX || !g_io_traps[slot].active) {
        return 0u;
    }
    return g_io_traps[slot].last_port;
}

WASM_EXPORT
ULONG vdm_io_trap_get_last_value(LONG slot) {
    if (slot < 0 || (ULONG)slot >= VDM_IO_TRAP_MAX || !g_io_traps[slot].active) {
        return 0u;
    }
    return g_io_traps[slot].last_value;
}

WASM_EXPORT
void vdm_adlib_configure(
    USHORT virt_start,
    USHORT virt_end,
    USHORT phys_start,
    USHORT phys_end,
    USHORT action
) {
    g_adlib.virt_port_start = virt_start;
    g_adlib.virt_port_end = virt_end;
    g_adlib.phys_port_start = phys_start;
    g_adlib.phys_port_end = phys_end;
    g_adlib.action = action;
    g_adlib.index_reg = 0u;
    g_adlib.status = 0x06u; /* OPL2 emulation status (vdmentry.c) */
}

WASM_EXPORT
BYTE vdm_adlib_get_status(void) {
    return g_adlib.status;
}

WASM_EXPORT
USHORT vdm_adlib_get_action(void) {
    return g_adlib.action;
}

/* ---- VDM_TIB event info pack / unpack ---- */

WASM_EXPORT
void vdm_event_pack_io(USHORT port, USHORT size, BYTE is_read, ULONG instr_size) {
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmIO;
    g_event.instr_size = instr_size;
    g_event.word0 = (ULONG)port;
    g_event.word1 = (ULONG)size;
    g_event.word2 = is_read ? 1u : 0u;
}

WASM_EXPORT
void vdm_event_pack_string_io(
    USHORT port,
    USHORT size,
    BYTE   rep,
    BYTE   is_read,
    ULONG  count,
    ULONG  address,
    ULONG  instr_size
) {
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmStringIO;
    g_event.instr_size = instr_size;
    g_event.word0 = (ULONG)port;
    g_event.word1 = (ULONG)size;
    g_event.word2 = (rep ? 1u : 0u) | (is_read ? 2u : 0u);
    g_event.word3 = count;
    g_event.word4 = address;
}

WASM_EXPORT
BOOLEAN vdm_event_pack_mem_fault(ULONG fault_addr, ULONG rw_mode, ULONG instr_size) {
    if (fault_addr >= 0x00100000u) {
        return FALSE;
    }
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmMemAccess;
    g_event.instr_size = instr_size;
    g_event.word0 = fault_addr;
    g_event.word1 = rw_mode;
    return TRUE;
}

WASM_EXPORT
void vdm_event_pack_int_ack(ULONG int_ack_info, ULONG instr_size) {
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmIntAck;
    g_event.instr_size = instr_size;
    g_event.word0 = int_ack_info;
}

WASM_EXPORT
void vdm_event_pack_bop(ULONG bop_number, ULONG instr_size) {
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmBop;
    g_event.instr_size = instr_size;
    g_event.word0 = bop_number;
}

WASM_EXPORT
void vdm_event_pack_error(NTSTATUS error_status, ULONG instr_size) {
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmError;
    g_event.instr_size = instr_size;
    g_event.word0 = (ULONG)error_status;
}

WASM_EXPORT
void vdm_event_pack_irq13(void) {
    vdm_zero(&g_event, sizeof(g_event));
    g_event.size = VDM_EVENT_WIRE_SZ;
    g_event.event_class = VdmIrq13;
    g_event.instr_size = 0u;
}

WASM_EXPORT
ULONG vdm_event_get_size(void) { return g_event.size; }

WASM_EXPORT
ULONG vdm_event_get_class(void) { return g_event.event_class; }

WASM_EXPORT
ULONG vdm_event_get_instr_size(void) { return g_event.instr_size; }

WASM_EXPORT
ULONG vdm_event_get_word0(void) { return g_event.word0; }

WASM_EXPORT
ULONG vdm_event_get_word1(void) { return g_event.word1; }

WASM_EXPORT
ULONG vdm_event_get_word2(void) { return g_event.word2; }

WASM_EXPORT
ULONG vdm_event_get_word3(void) { return g_event.word3; }

WASM_EXPORT
ULONG vdm_event_get_word4(void) { return g_event.word4; }

WASM_EXPORT
ULONG vdm_event_write_buf(BYTE *out, ULONG cap) {
    if (!out || cap < VDM_EVENT_WIRE_SZ) {
        return 0u;
    }
    vdm_put_u32_le(out + 0u,  g_event.size);
    vdm_put_u32_le(out + 4u,  g_event.event_class);
    vdm_put_u32_le(out + 8u,  g_event.instr_size);
    vdm_put_u32_le(out + 12u, g_event.word0);
    vdm_put_u32_le(out + 16u, g_event.word1);
    vdm_put_u32_le(out + 20u, g_event.word2);
    vdm_put_u32_le(out + 24u, g_event.word3);
    vdm_put_u32_le(out + 28u, g_event.word4);
    return VDM_EVENT_WIRE_SZ;
}

WASM_EXPORT
BOOLEAN vdm_event_read_buf(const BYTE *in, ULONG len) {
    if (!in || len < VDM_EVENT_WIRE_SZ) {
        return FALSE;
    }
    g_event.size        = vdm_get_u32_le(in + 0u);
    g_event.event_class = vdm_get_u32_le(in + 4u);
    g_event.instr_size  = vdm_get_u32_le(in + 8u);
    g_event.word0       = vdm_get_u32_le(in + 12u);
    g_event.word1       = vdm_get_u32_le(in + 16u);
    g_event.word2       = vdm_get_u32_le(in + 20u);
    g_event.word3       = vdm_get_u32_le(in + 24u);
    g_event.word4       = vdm_get_u32_le(in + 28u);
    return TRUE;
}

/* ---- VDM interrupt handler table ---- */

WASM_EXPORT
void vdm_int_handler_set(BYTE int_num, USHORT cs, ULONG eip, USHORT flags) {
    g_int_table[int_num].cs_selector = cs;
    g_int_table[int_num].eip = eip;
    g_int_table[int_num].flags = flags;
}

WASM_EXPORT
USHORT vdm_int_handler_get_cs(BYTE int_num) {
    return g_int_table[int_num].cs_selector;
}

WASM_EXPORT
ULONG vdm_int_handler_get_eip(BYTE int_num) {
    return g_int_table[int_num].eip;
}

WASM_EXPORT
USHORT vdm_int_handler_get_flags(BYTE int_num) {
    return g_int_table[int_num].flags;
}

/* ---- NPX helpers (base/ntos/vdm/i386/vdmnpx.c) ---- */

WASM_EXPORT
BYTE vdm_npx_cr0_map_in(BYTE index) {
    return g_cr0_map_in[index & 3u];
}

WASM_EXPORT
BYTE vdm_npx_cr0_map_out(BYTE index) {
    return g_cr0_map_out[index & 7u];
}

WASM_EXPORT
ULONG vdm_npx_skip_len(BYTE addr32, BYTE modrm, BYTE sib, ULONG base_len) {
    ULONG len = base_len + 1u; /* include ModR/M byte */
    if (modrm <= 0xBFu) {
        BYTE mod = (BYTE)(modrm >> 6);
        BYTE rm = (BYTE)(modrm & 7u);
        if (addr32) {
            len += (ULONG)g_mod32[mod];
            if (mod == 0u && rm == 5u) {
                len += 4u;
            }
            if (rm == 4u) {
                len += 1u; /* SIB byte */
                if (mod == 0u && (sib & 7u) == 5u) {
                    len += 4u;
                }
            }
        } else {
            len += (ULONG)g_mod16[mod];
            if (mod == 0u && rm == 6u) {
                len += 2u;
            }
        }
    }
    return len;
}

/* ---- Printer port helpers (base/ntos/vdm/i386/vdmprint.c) ---- */

WASM_EXPORT
BOOLEAN vdm_lpt_init(BYTE adapter, USHORT base_port, BYTE mode) {
    if (adapter >= VDM_NUMBER_OF_LPT) {
        return FALSE;
    }
    g_printer.port_addr[adapter] = base_port;
    g_printer.mode[adapter] = mode;
    g_printer.state[adapter] = 0u;
    g_printer.status[adapter] = 0u;
    g_printer.control[adapter] = 0u;
    g_printer.host_state[adapter] = 0u;
    g_printer.bytes_in_buffer[adapter] = 0u;
    return TRUE;
}

WASM_EXPORT
BOOLEAN vdm_lpt_set_regs(BYTE adapter, BYTE status, BYTE control, BYTE host_state) {
    if (adapter >= VDM_NUMBER_OF_LPT) {
        return FALSE;
    }
    g_printer.status[adapter] = status;
    g_printer.control[adapter] = control;
    g_printer.host_state[adapter] = host_state;
    return TRUE;
}

WASM_EXPORT
LONG vdm_lpt_status_read(USHORT port) {
    BYTE adapter;
    g_ntvdm_state |= VDM_IDLEACTIVITY;

    for (adapter = 0u; adapter < VDM_NUMBER_OF_LPT; adapter++) {
        if (port == (USHORT)(g_printer.port_addr[adapter] + PRT_STATUS_PORT_OFFSET)) {
            break;
        }
    }
    if (adapter >= VDM_NUMBER_OF_LPT) {
        return -1;
    }

    if (g_printer.mode[adapter] == PRT_MODE_SIMULATE_STATUS_PORT) {
        if (!(g_printer.status[adapter] & PRT_NOTBUSY) &&
            !(g_printer.host_state[adapter] & PRT_HOST_LPT_BUSY)) {
            if (g_printer.control[adapter] & PRT_IRQ_BIT) {
                return -1;
            }
            g_printer.status[adapter] |= PRT_NOTBUSY;
        }
        g_printer.scratch = (ULONG)(g_printer.status[adapter] | PRT_STATUS_REG_MASK);
        return (LONG)(g_printer.scratch & 0xFFu);
    }

    return -1;
}

WASM_EXPORT
LONG vdm_lpt_write_data(USHORT port, BYTE value) {
    BYTE adapter;
    g_ntvdm_state |= VDM_IDLEACTIVITY;

    for (adapter = 0u; adapter < VDM_NUMBER_OF_LPT; adapter++) {
        if (port == (USHORT)(g_printer.port_addr[adapter] + PRT_DATA_PORT_OFFSET)) {
            break;
        }
    }
    if (adapter >= VDM_NUMBER_OF_LPT) {
        return -1;
    }

    if (g_printer.mode[adapter] != PRT_MODE_DIRECT_IO) {
        return -1;
    }

    if (g_printer.bytes_in_buffer[adapter] < PRT_DATA_BUFFER_SIZE) {
        g_printer.buffer[adapter][g_printer.bytes_in_buffer[adapter]] = value;
        g_printer.bytes_in_buffer[adapter]++;
    }

    return (g_printer.bytes_in_buffer[adapter] >= PRT_DATA_BUFFER_SIZE) ? 1 : 0;
}

WASM_EXPORT
USHORT vdm_lpt_flush(BYTE adapter) {
    USHORT count;
    if (adapter >= VDM_NUMBER_OF_LPT) {
        return 0u;
    }
    count = g_printer.bytes_in_buffer[adapter];
    g_printer.bytes_in_buffer[adapter] = 0u;
    return count;
}

WASM_EXPORT
USHORT vdm_lpt_get_buffered_count(BYTE adapter) {
    if (adapter >= VDM_NUMBER_OF_LPT) {
        return 0u;
    }
    return g_printer.bytes_in_buffer[adapter];
}

/* ---- Scratch buffer for JS event serialization ---- */

static BYTE g_event_wire[VDM_EVENT_WIRE_SZ];

WASM_EXPORT
ULONG vdm_get_event_wire_ptr(void) {
    return (ULONG)(uintptr_t)g_event_wire;
}
