/*
 * vibene2k.c - Minimal NDIS 5.0 miniport driver for Realtek RTL8029AS
 * (NE2000 PCI, PCI\VEN_10EC&DEV_8029), matching rust/crates/vibe-dev/src/ne2000.rs.
 *
 * Links exclusively against NDIS.SYS (no ntoskrnl.exe or hal.dll imports).
 */

#ifndef NDIS_MINIPORT_DRIVER
#define NDIS_MINIPORT_DRIVER 1
#endif
#ifndef NDIS50_MINIPORT
#define NDIS50_MINIPORT 1
#endif

#include "vibene2k_ndis.h"

/* ---- Compiler-free memory helpers (no ntoskrnl/crt dependency) ---- */

static VOID
VibeZeroMem(PVOID Dst, ULONG Len)
{
    PUCHAR p = (PUCHAR)Dst;
    while (Len--) {
        *p++ = 0;
    }
}

static VOID
VibeCopyMem(PVOID Dst, const VOID *Src, ULONG Len)
{
    PUCHAR d = (PUCHAR)Dst;
    const UCHAR *s = (const UCHAR *)Src;
    while (Len--) {
        *d++ = *s++;
    }
}

/* Override NdisZeroMemory/NdisMoveMemory macros so no Rtl* import is generated. */
#ifdef NdisZeroMemory
#undef NdisZeroMemory
#endif
#define NdisZeroMemory(d, l) VibeZeroMem((d), (l))

#ifdef NdisMoveMemory
#undef NdisMoveMemory
#endif
#define NdisMoveMemory(d, s, l) VibeCopyMem((d), (s), (l))

/* ---- Inline x86 port I/O (avoids HAL.dll READ_PORT/WRITE_PORT imports) ---- */

static __inline UCHAR
VibeInB(ULONG Port)
{
    UCHAR v;
    __asm__ __volatile__("inb %w1, %b0" : "=a"(v) : "Nd"(Port));
    return v;
}

static __inline VOID
VibeOutB(ULONG Port, UCHAR Value)
{
    __asm__ __volatile__("outb %b0, %w1" : : "a"(Value), "Nd"(Port));
}

static __inline USHORT
VibeInW(ULONG Port)
{
    USHORT v;
    __asm__ __volatile__("inw %w1, %w0" : "=a"(v) : "Nd"(Port));
    return v;
}

static __inline VOID
VibeOutW(ULONG Port, USHORT Value)
{
    __asm__ __volatile__("outw %w0, %w1" : : "a"(Value), "Nd"(Port));
}

static VOID
VibeStallUs(ULONG Microseconds)
{
    ULONG i;
    for (i = 0; i < Microseconds; i++) {
        (VOID)VibeInB(0x80);
    }
}

/* ---- NE2000 / DP8390 hardware definitions (mirrors ne2000.rs) ---- */

#define NE_TAG              0x32454E76UL /* 'vNE2' */
#define NE_DEFAULT_IO_BASE  0xC100
#define NE_IO_SIZE          0x20
#define NE_DEFAULT_IRQ      11

#define NE_ETH_HDR_SIZE     14
#define NE_ETH_MAX_FRAME    1514
#define NE_ETH_MIN_FRAME    60
#define NE_MAX_MULTICAST    32

/* SRAM layout (16 KiB at NIC addresses 0x4000..0x7FFF) */
#define NE_TX_PAGE          0x40
#define NE_PSTART           0x46
#define NE_PSTOP            0x80

/* Register offsets (relative to IoBase) */
#define NE_CR               0x00
#define NE_DATA             0x10
#define NE_RESET            0x1F

/* Page 0 write registers */
#define NE_P0_PSTART        0x01
#define NE_P0_PSTOP         0x02
#define NE_P0_BNRY          0x03
#define NE_P0_TPSR          0x04
#define NE_P0_TBCR0         0x05
#define NE_P0_TBCR1         0x06
#define NE_P0_ISR           0x07
#define NE_P0_RSAR0         0x08
#define NE_P0_RSAR1         0x09
#define NE_P0_RBCR0         0x0A
#define NE_P0_RBCR1         0x0B
#define NE_P0_RCR           0x0C
#define NE_P0_TCR           0x0D
#define NE_P0_DCR           0x0E
#define NE_P0_IMR           0x0F

/* Page 0 read registers */
#define NE_P0_TSR           0x04
#define NE_P0_RSR           0x0C
#define NE_P0_CNTR2         0x0F

/* Page 1 registers */
#define NE_P1_PAR0          0x01
#define NE_P1_CURR          0x07
#define NE_P1_MAR0          0x08

/* Command Register bits */
#define CR_STP              0x01
#define CR_STA              0x02
#define CR_TXP              0x04
#define CR_RD_READ          0x08
#define CR_RD_WRITE         0x10
#define CR_RD_ABORT         0x20
#define CR_PS0              0x00
#define CR_PS1              0x40

/* Interrupt Status / Mask bits */
#define ISR_PRX             0x01
#define ISR_PTX             0x02
#define ISR_RXE             0x04
#define ISR_TXE             0x08
#define ISR_OVW             0x10
#define ISR_CNT             0x20
#define ISR_RDC             0x40
#define ISR_RST             0x80

#define NE_IMR_MASK         (ISR_PRX | ISR_PTX | ISR_RXE | ISR_TXE | ISR_OVW)

/* RCR bits */
#define RCR_AB              0x04    /* Accept Broadcast */
#define RCR_AM              0x08    /* Accept Multicast */
#define RCR_PRO             0x10    /* Promiscuous */

/* DCR bits */
#define DCR_WTS             0x01    /* Word Transfer Select (16-bit) */
#define DCR_LS              0x08    /* Loopback Select (normal) */
#define DCR_FT1             0x40    /* 8-byte FIFO threshold */
#define NE_DCR_INIT         (DCR_WTS | DCR_LS | DCR_FT1)

/* RSR bits */
#define RSR_PRX             0x01

/* PCI configuration registers */
#define PCI_VENDOR_RTL8029  0x10EC
#define PCI_DEVICE_RTL8029  0x8029
#define PCI_CFG_VENDOR      0x00
#define PCI_CFG_BAR0        0x10
#define PCI_CFG_INT_LINE    0x3C

/* ---- Adapter state ---- */

typedef struct _VIBE_NE2K_ADAPTER {
    NDIS_HANDLE         MiniportAdapterHandle;
    NDIS_HANDLE         WrapperHandle;

    ULONG               IoBaseRaw;
    ULONG               IoRange;
    PVOID               IoPortOffset;
    ULONG               InterruptLevel;
    ULONG               InterruptVector;
    NDIS_MINIPORT_INTERRUPT Interrupt;
    BOOLEAN             InterruptRegistered;
    BOOLEAN             IoPortRegistered;

    UCHAR               PermanentAddress[6];
    UCHAR               CurrentAddress[6];
    UCHAR               MulticastList[NE_MAX_MULTICAST][6];
    ULONG               MulticastCount;

    ULONG               PacketFilter;
    ULONG               CurrentLookahead;
    UCHAR               NextPacket;
    UCHAR               ImrMask;
    UCHAR               PendingIsr;
    UCHAR               RcrValue;

    PNDIS_PACKET        TxPendingPacket;
    UCHAR               TxBuffer[NE_ETH_MAX_FRAME + 16];
    UCHAR               RxBuffer[NE_ETH_MAX_FRAME + 16];
    ULONG               RxFrameLen;

    ULONG               XmitOk;
    ULONG               RcvOk;
    ULONG               RcvErrorAlignment;
    ULONG               XmitOneCollision;
    ULONG               XmitMoreCollisions;
} VIBE_NE2K_ADAPTER, *PVIBE_NE2K_ADAPTER;

typedef struct _NE_RX_HEADER {
    UCHAR Status;
    UCHAR NextPage;
    UCHAR LengthLo;
    UCHAR LengthHi;
} NE_RX_HEADER;

/* ---- Supported OID list ---- */

static const NDIS_OID g_SupportedOids[] = {
    OID_GEN_SUPPORTED_LIST,
    OID_GEN_HARDWARE_STATUS,
    OID_GEN_MEDIA_SUPPORTED,
    OID_GEN_MEDIA_IN_USE,
    OID_GEN_MAXIMUM_LOOKAHEAD,
    OID_GEN_MAXIMUM_FRAME_SIZE,
    OID_GEN_LINK_SPEED,
    OID_GEN_TRANSMIT_BUFFER_SPACE,
    OID_GEN_RECEIVE_BUFFER_SPACE,
    OID_GEN_TRANSMIT_BLOCK_SIZE,
    OID_GEN_RECEIVE_BLOCK_SIZE,
    OID_GEN_VENDOR_ID,
    OID_GEN_VENDOR_DESCRIPTION,
    OID_GEN_CURRENT_PACKET_FILTER,
    OID_GEN_CURRENT_LOOKAHEAD,
    OID_GEN_DRIVER_VERSION,
    OID_GEN_MAXIMUM_TOTAL_SIZE,
    OID_GEN_MAC_OPTIONS,
    OID_GEN_MEDIA_CONNECT_STATUS,
    OID_GEN_MAXIMUM_SEND_PACKETS,
    OID_GEN_XMIT_OK,
    OID_GEN_RCV_OK,
    OID_802_3_PERMANENT_ADDRESS,
    OID_802_3_CURRENT_ADDRESS,
    OID_802_3_MULTICAST_LIST,
    OID_802_3_MAXIMUM_LIST_SIZE,
    OID_802_3_RCV_ERROR_ALIGNMENT,
    OID_802_3_XMIT_ONE_COLLISION,
    OID_802_3_XMIT_MORE_COLLISIONS
};

static const CHAR g_VendorDesc[] = "vibeOS Realtek RTL8029AS NE2000";

/* ---- Register helpers ---- */

static __inline ULONG
NePort(PVIBE_NE2K_ADAPTER A, ULONG Offset)
{
    return (ULONG)(ULONG_PTR)A->IoPortOffset + Offset;
}

static VOID
NeSelectPage(PVIBE_NE2K_ADAPTER A, UCHAR Page)
{
    UCHAR cr = VibeInB(NePort(A, NE_CR));
    cr = (UCHAR)((cr & 0x3F) | (Page << 6));
    cr = (UCHAR)(cr & ~CR_TXP);
    VibeOutB(NePort(A, NE_CR), cr);
}

static VOID
NeRemoteDmaRead(PVIBE_NE2K_ADAPTER A, USHORT NicAddr, PVOID Buffer, USHORT Len)
{
    USHORT words;
    PUSHORT dst16;
    PUCHAR dst8;
    USHORT i;

    if (Len == 0) {
        return;
    }

    VibeOutB(NePort(A, NE_CR), CR_STA | CR_RD_ABORT);
    VibeOutB(NePort(A, NE_P0_RBCR0), (UCHAR)(Len & 0xFF));
    VibeOutB(NePort(A, NE_P0_RBCR1), (UCHAR)((Len >> 8) & 0xFF));
    VibeOutB(NePort(A, NE_P0_RSAR0), (UCHAR)(NicAddr & 0xFF));
    VibeOutB(NePort(A, NE_P0_RSAR1), (UCHAR)((NicAddr >> 8) & 0xFF));
    VibeOutB(NePort(A, NE_CR), CR_STA | CR_RD_READ);

    words = (USHORT)(Len / 2);
    dst16 = (PUSHORT)Buffer;
    for (i = 0; i < words; i++) {
        dst16[i] = VibeInW(NePort(A, NE_DATA));
    }
    if (Len & 1) {
        dst8 = (PUCHAR)Buffer;
        dst8[Len - 1] = VibeInB(NePort(A, NE_DATA));
    }

    VibeOutB(NePort(A, NE_P0_ISR), ISR_RDC);
}

static VOID
NeRemoteDmaWrite(PVIBE_NE2K_ADAPTER A, USHORT NicAddr, const VOID *Buffer, USHORT Len)
{
    USHORT writeLen;
    USHORT words;
    const USHORT *src16;
    const UCHAR *src8;
    USHORT i;

    if (Len == 0) {
        return;
    }

    writeLen = (USHORT)((Len + 1) & ~1u);
    VibeOutB(NePort(A, NE_CR), CR_STA | CR_RD_ABORT);
    VibeOutB(NePort(A, NE_P0_RBCR0), (UCHAR)(writeLen & 0xFF));
    VibeOutB(NePort(A, NE_P0_RBCR1), (UCHAR)((writeLen >> 8) & 0xFF));
    VibeOutB(NePort(A, NE_P0_RSAR0), (UCHAR)(NicAddr & 0xFF));
    VibeOutB(NePort(A, NE_P0_RSAR1), (UCHAR)((NicAddr >> 8) & 0xFF));
    VibeOutB(NePort(A, NE_CR), CR_STA | CR_RD_WRITE);

    words = (USHORT)(Len / 2);
    src16 = (const USHORT *)Buffer;
    for (i = 0; i < words; i++) {
        VibeOutW(NePort(A, NE_DATA), src16[i]);
    }
    if (Len & 1) {
        src8 = (const UCHAR *)Buffer;
        VibeOutW(NePort(A, NE_DATA), (USHORT)src8[Len - 1]);
    }

    VibeOutB(NePort(A, NE_P0_ISR), ISR_RDC);
}

static VOID
NeHardwareReset(PVIBE_NE2K_ADAPTER A)
{
    ULONG i;
    (VOID)VibeInB(NePort(A, NE_RESET));
    VibeOutB(NePort(A, NE_RESET), 0);
    for (i = 0; i < 1000; i++) {
        if (VibeInB(NePort(A, NE_P0_ISR)) & ISR_RST) {
            break;
        }
        VibeStallUs(2);
    }
    VibeOutB(NePort(A, NE_P0_ISR), 0x7F);
}

static VOID
NeReadPromMac(PVIBE_NE2K_ADAPTER A)
{
    UCHAR prom[32];
    ULONG i;
    BOOLEAN valid = FALSE;

    /* Put NIC in page 0, word-wide mode, started for remote DMA read. */
    VibeOutB(NePort(A, NE_CR), CR_PS0 | CR_STP | CR_RD_ABORT);
    VibeOutB(NePort(A, NE_P0_DCR), NE_DCR_INIT);
    VibeOutB(NePort(A, NE_P0_RBCR0), 0);
    VibeOutB(NePort(A, NE_P0_RBCR1), 0);
    VibeOutB(NePort(A, NE_P0_IMR), 0);
    VibeOutB(NePort(A, NE_P0_ISR), 0x7F);
    VibeOutB(NePort(A, NE_P0_RCR), 0x20);  /* Monitor */
    VibeOutB(NePort(A, NE_P0_TCR), 0x02);  /* Internal loopback */
    VibeOutB(NePort(A, NE_CR), CR_PS0 | CR_STA | CR_RD_ABORT);

    NeRemoteDmaRead(A, 0x0000, prom, sizeof(prom));

    /* ne2000.rs doubles each PROM byte: MAC lives at indices 0,2,4,6,8,10. */
    for (i = 0; i < 6; i++) {
        A->PermanentAddress[i] = prom[i * 2];
        if (prom[i * 2] != 0x00 && prom[i * 2] != 0xFF) {
            valid = TRUE;
        }
    }

    if (!valid) {
        /* Fallback matches ne2000.rs Default::default() */
        A->PermanentAddress[0] = 0x52;
        A->PermanentAddress[1] = 0x54;
        A->PermanentAddress[2] = 0x00;
        A->PermanentAddress[3] = 0x12;
        A->PermanentAddress[4] = 0x34;
        A->PermanentAddress[5] = 0x56;
    }

    VibeCopyMem(A->CurrentAddress, A->PermanentAddress, 6);
}

static VOID
NeProgramAddressAndFilter(PVIBE_NE2K_ADAPTER A)
{
    ULONG i;
    UCHAR mar[8];

    NeSelectPage(A, 1);
    for (i = 0; i < 6; i++) {
        VibeOutB(NePort(A, NE_P1_PAR0 + i), A->CurrentAddress[i]);
    }

    if (A->PacketFilter & (NDIS_PACKET_TYPE_ALL_MULTICAST | NDIS_PACKET_TYPE_PROMISCUOUS)) {
        for (i = 0; i < 8; i++) {
            mar[i] = 0xFF;
        }
    } else {
        for (i = 0; i < 8; i++) {
            mar[i] = 0x00;
        }
        if ((A->PacketFilter & NDIS_PACKET_TYPE_MULTICAST) && A->MulticastCount > 0) {
            for (i = 0; i < 8; i++) {
                mar[i] = 0xFF;
            }
        }
    }

    for (i = 0; i < 8; i++) {
        VibeOutB(NePort(A, NE_P1_MAR0 + i), mar[i]);
    }

    NeSelectPage(A, 0);
    A->RcrValue = 0;
    if (A->PacketFilter & NDIS_PACKET_TYPE_BROADCAST) {
        A->RcrValue |= RCR_AB;
    }
    if (A->PacketFilter & (NDIS_PACKET_TYPE_MULTICAST | NDIS_PACKET_TYPE_ALL_MULTICAST)) {
        A->RcrValue |= RCR_AM;
    }
    if (A->PacketFilter & NDIS_PACKET_TYPE_PROMISCUOUS) {
        A->RcrValue |= RCR_PRO | RCR_AB | RCR_AM;
    }
    VibeOutB(NePort(A, NE_P0_RCR), A->RcrValue);
}

static VOID
NeInitHardware(PVIBE_NE2K_ADAPTER A)
{
    NeHardwareReset(A);

    /* Page 0 stop & configure DP8390 */
    VibeOutB(NePort(A, NE_CR), CR_PS0 | CR_STP | CR_RD_ABORT);
    VibeOutB(NePort(A, NE_P0_DCR), NE_DCR_INIT);
    VibeOutB(NePort(A, NE_P0_RBCR0), 0);
    VibeOutB(NePort(A, NE_P0_RBCR1), 0);
    VibeOutB(NePort(A, NE_P0_RCR), 0x20);  /* Monitor while configuring */
    VibeOutB(NePort(A, NE_P0_TCR), 0x02);  /* Internal loopback while configuring */

    VibeOutB(NePort(A, NE_P0_PSTART), NE_PSTART);
    VibeOutB(NePort(A, NE_P0_PSTOP), NE_PSTOP);
    VibeOutB(NePort(A, NE_P0_BNRY), NE_PSTART);
    VibeOutB(NePort(A, NE_P0_TPSR), NE_TX_PAGE);
    VibeOutB(NePort(A, NE_P0_ISR), 0x7F);
    VibeOutB(NePort(A, NE_P0_IMR), 0);

    /* Page 1: set CURR = NE_PSTART + 1 (matches ne2000.rs reset) */
    NeSelectPage(A, 1);
    VibeOutB(NePort(A, NE_P1_CURR), NE_PSTART + 1);
    A->NextPacket = NE_PSTART + 1;

    NeProgramAddressAndFilter(A);

    /* Start NIC in normal mode */
    VibeOutB(NePort(A, NE_CR), CR_PS0 | CR_STA | CR_RD_ABORT);
    VibeOutB(NePort(A, NE_P0_TCR), 0x00);
    A->ImrMask = NE_IMR_MASK;
    VibeOutB(NePort(A, NE_P0_IMR), A->ImrMask);
}

/* ---- Resource discovery ---- */

static VOID
NeReadPciResources(PVIBE_NE2K_ADAPTER A)
{
    NDIS_STATUS status;
    NDIS_RESOURCE_LIST *resList = NULL;
    UINT bufSize = 0;
    ULONG i;
    ULONG bar0 = 0;
    UCHAR intLine = 0;
    ULONG vendDev = 0;

    A->IoBaseRaw = NE_DEFAULT_IO_BASE;
    A->IoRange = NE_IO_SIZE;
    A->InterruptLevel = NE_DEFAULT_IRQ;
    A->InterruptVector = NE_DEFAULT_IRQ;

    /* First try NdisMQueryAdapterResources (standard PnP path on XP). */
    NdisMQueryAdapterResources(
        &status,
        A->WrapperHandle,
        resList,
        &bufSize);

    if (status == NDIS_STATUS_RESOURCES && bufSize > 0) {
        status = NdisAllocateMemoryWithTag((PVOID *)&resList, bufSize, NE_TAG);
        if (status == NDIS_STATUS_SUCCESS && resList != NULL) {
            NdisMQueryAdapterResources(
                &status,
                A->WrapperHandle,
                resList,
                &bufSize);
            if (status == NDIS_STATUS_SUCCESS) {
                for (i = 0; i < resList->Count; i++) {
                    PCM_PARTIAL_RESOURCE_DESCRIPTOR desc = &resList->PartialDescriptors[i];
                    if (desc->Type == CmResourceTypePort) {
                        A->IoBaseRaw = desc->u.Port.Start.u.LowPart;
                        A->IoRange = desc->u.Port.Length;
                    } else if (desc->Type == CmResourceTypeInterrupt) {
                        A->InterruptLevel = desc->u.Interrupt.Level;
                        A->InterruptVector = desc->u.Interrupt.Vector;
                    }
                }
                NdisFreeMemory(resList, bufSize, 0);
                return;
            }
            NdisFreeMemory(resList, bufSize, 0);
        }
    }

    /* Fallback: read PCI config space directly via NdisReadPciSlotInformation. */
    if (NdisReadPciSlotInformation(
            A->MiniportAdapterHandle,
            0,
            PCI_CFG_VENDOR,
            &vendDev,
            sizeof(vendDev)) == sizeof(vendDev)) {
        USHORT vid = (USHORT)(vendDev & 0xFFFF);
        USHORT did = (USHORT)((vendDev >> 16) & 0xFFFF);
        if (vid == PCI_VENDOR_RTL8029 && did == PCI_DEVICE_RTL8029) {
            if (NdisReadPciSlotInformation(
                    A->MiniportAdapterHandle,
                    0,
                    PCI_CFG_BAR0,
                    &bar0,
                    sizeof(bar0)) == sizeof(bar0)) {
                ULONG ioAddr = bar0 & ~0x3u;
                if (ioAddr >= 0x100) {
                    A->IoBaseRaw = ioAddr;
                }
            }
            if (NdisReadPciSlotInformation(
                    A->MiniportAdapterHandle,
                    0,
                    PCI_CFG_INT_LINE,
                    &intLine,
                    sizeof(intLine)) == sizeof(intLine)) {
                if (intLine > 0 && intLine < 16) {
                    A->InterruptLevel = intLine;
                    A->InterruptVector = intLine;
                }
            }
        }
    }
}

/* ---- NDIS Miniport handlers ---- */

static VOID NTAPI
NeDisableInterrupt(IN NDIS_HANDLE MiniportAdapterContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    VibeOutB(NePort(A, NE_P0_IMR), 0);
}

static VOID NTAPI
NeEnableInterrupt(IN NDIS_HANDLE MiniportAdapterContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    VibeOutB(NePort(A, NE_P0_IMR), A->ImrMask);
}

static VOID NTAPI
NeIsr(
    OUT PBOOLEAN InterruptRecognized,
    OUT PBOOLEAN QueueMiniportHandleInterrupt,
    IN NDIS_HANDLE MiniportAdapterContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    UCHAR cr;
    UCHAR isr;

    *InterruptRecognized = FALSE;
    *QueueMiniportHandleInterrupt = FALSE;

    cr = VibeInB(NePort(A, NE_CR));
    if ((cr & 0xC0) != 0) {
        VibeOutB(NePort(A, NE_CR), (UCHAR)(cr & 0x3B));
    }

    isr = VibeInB(NePort(A, NE_P0_ISR));
    if ((isr & A->ImrMask) == 0) {
        if ((cr & 0xC0) != 0) {
            VibeOutB(NePort(A, NE_CR), (UCHAR)(cr & ~CR_TXP));
        }
        return;
    }

    A->PendingIsr |= isr;
    VibeOutB(NePort(A, NE_P0_IMR), 0);
    if ((cr & 0xC0) != 0) {
        VibeOutB(NePort(A, NE_CR), (UCHAR)(cr & ~CR_TXP));
    }
    *InterruptRecognized = TRUE;
    *QueueMiniportHandleInterrupt = TRUE;
}

static VOID
NeDrainRxRing(PVIBE_NE2K_ADAPTER A)
{
    ULONG limit = 64;
    BOOLEAN indicated = FALSE;

    while (limit-- > 0) {
        UCHAR curr;
        UCHAR next;
        NE_RX_HEADER hdr;
        USHORT totalLen;
        USHORT frameLen;
        USHORT addr;
        UCHAR bnry;

        NeSelectPage(A, 1);
        curr = VibeInB(NePort(A, NE_P1_CURR));
        NeSelectPage(A, 0);

        if (A->NextPacket == curr) {
            break;
        }

        if (A->NextPacket < NE_PSTART || A->NextPacket >= NE_PSTOP) {
            A->NextPacket = curr;
            break;
        }

        addr = (USHORT)((USHORT)A->NextPacket << 8);
        NeRemoteDmaRead(A, addr, &hdr, sizeof(hdr));

        next = hdr.NextPage;
        totalLen = (USHORT)((USHORT)hdr.LengthLo | ((USHORT)hdr.LengthHi << 8));

        if ((hdr.Status & RSR_PRX) && totalLen >= (NE_ETH_HDR_SIZE + 4) &&
            totalLen <= (NE_ETH_MAX_FRAME + 4)) {
            frameLen = (USHORT)(totalLen - 4);
            NeRemoteDmaRead(A, (USHORT)(addr + 4), A->RxBuffer, frameLen);
            A->RxFrameLen = frameLen;
            A->RcvOk++;

            NdisMEthIndicateReceive(
                A->MiniportAdapterHandle,
                (NDIS_HANDLE)A,
                (PCHAR)A->RxBuffer,
                NE_ETH_HDR_SIZE,
                A->RxBuffer + NE_ETH_HDR_SIZE,
                (UINT)(frameLen - NE_ETH_HDR_SIZE),
                (UINT)(frameLen - NE_ETH_HDR_SIZE));
            indicated = TRUE;
        } else {
            A->RcvErrorAlignment++;
        }

        if (next < NE_PSTART || next >= NE_PSTOP) {
            next = NE_PSTART;
        }
        A->NextPacket = next;
        bnry = (next == NE_PSTART) ? (UCHAR)(NE_PSTOP - 1) : (UCHAR)(next - 1);
        VibeOutB(NePort(A, NE_P0_BNRY), bnry);
    }

    if (indicated) {
        NdisMEthIndicateReceiveComplete(A->MiniportAdapterHandle);
    }
}

static VOID NTAPI
NeHandleInterrupt(IN NDIS_HANDLE MiniportAdapterContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    UCHAR isr;
    UCHAR missed;

    isr = VibeInB(NePort(A, NE_P0_ISR));
    isr |= A->PendingIsr;
    A->PendingIsr = 0;

    /* Acknowledge bits 0..6 (bit 7 RST is read-only status). */
    VibeOutB(NePort(A, NE_P0_ISR), (UCHAR)(isr & 0x7F));

    if (isr & (ISR_PTX | ISR_TXE)) {
        PNDIS_PACKET pkt = A->TxPendingPacket;
        A->TxPendingPacket = NULL;
        if (pkt != NULL) {
            if (isr & ISR_PTX) {
                A->XmitOk++;
                NdisMSendComplete(A->MiniportAdapterHandle, pkt, NDIS_STATUS_SUCCESS);
            } else {
                NdisMSendComplete(A->MiniportAdapterHandle, pkt, NDIS_STATUS_FAILURE);
            }
        }
    }

    if (isr & (ISR_PRX | ISR_RXE | ISR_OVW)) {
        NeDrainRxRing(A);
    }

    if (isr & ISR_CNT) {
        missed = VibeInB(NePort(A, NE_P0_CNTR2));
        A->RcvErrorAlignment += missed;
    }

    VibeOutB(NePort(A, NE_P0_IMR), A->ImrMask);
}

static BOOLEAN NTAPI
NeSyncClearIsr(PVOID SyncContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)SyncContext;
    VibeOutB(NePort(A, NE_P0_IMR), 0);
    VibeOutB(NePort(A, NE_P0_ISR), 0x7F);
    A->PendingIsr = 0;
    return TRUE;
}

static NDIS_STATUS NTAPI
NeSend(
    IN NDIS_HANDLE MiniportAdapterContext,
    IN PNDIS_PACKET Packet,
    IN UINT Flags)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    PNDIS_BUFFER buf = NULL;
    PVOID va = NULL;
    UINT bufLen = 0;
    UINT totalLen = 0;
    UINT copied = 0;
    USHORT txLen;

    UNREFERENCED_PARAMETER(Flags);

    if (A->TxPendingPacket != NULL) {
        return NDIS_STATUS_RESOURCES;
    }

    NdisGetFirstBufferFromPacketSafe(
        Packet,
        &buf,
        &va,
        &bufLen,
        &totalLen,
        NormalPagePriority);

    if (totalLen > NE_ETH_MAX_FRAME) {
        return NDIS_STATUS_FAILURE;
    }

    while (buf != NULL) {
        va = NULL;
        bufLen = 0;
        NdisQueryBufferSafe(buf, &va, &bufLen, NormalPagePriority);
        if (va == NULL) {
            return NDIS_STATUS_RESOURCES;
        }
        if (copied + bufLen > NE_ETH_MAX_FRAME) {
            bufLen = NE_ETH_MAX_FRAME - copied;
        }
        VibeCopyMem(A->TxBuffer + copied, va, bufLen);
        copied += bufLen;
        NdisGetNextBuffer(buf, &buf);
    }

    if (copied < NE_ETH_MIN_FRAME) {
        VibeZeroMem(A->TxBuffer + copied, NE_ETH_MIN_FRAME - copied);
        txLen = NE_ETH_MIN_FRAME;
    } else {
        txLen = (USHORT)copied;
    }

    A->TxPendingPacket = Packet;
    NeRemoteDmaWrite(A, (USHORT)(NE_TX_PAGE << 8), A->TxBuffer, txLen);

    VibeOutB(NePort(A, NE_P0_TPSR), NE_TX_PAGE);
    VibeOutB(NePort(A, NE_P0_TBCR0), (UCHAR)(txLen & 0xFF));
    VibeOutB(NePort(A, NE_P0_TBCR1), (UCHAR)((txLen >> 8) & 0xFF));
    VibeOutB(NePort(A, NE_CR), CR_PS0 | CR_STA | CR_RD_ABORT | CR_TXP);

    return NDIS_STATUS_PENDING;
}

static NDIS_STATUS NTAPI
NeTransferData(
    OUT PNDIS_PACKET Packet,
    OUT PUINT BytesTransferred,
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_HANDLE MiniportReceiveContext,
    IN UINT ByteOffset,
    IN UINT BytesToTransfer)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    PNDIS_BUFFER buf = NULL;
    PVOID va = NULL;
    UINT bufLen = 0;
    UINT avail;
    UINT srcOff;
    UINT remaining;
    UINT copied = 0;

    UNREFERENCED_PARAMETER(MiniportReceiveContext);

    srcOff = NE_ETH_HDR_SIZE + ByteOffset;
    if (srcOff >= A->RxFrameLen) {
        *BytesTransferred = 0;
        return NDIS_STATUS_SUCCESS;
    }

    avail = A->RxFrameLen - srcOff;
    remaining = (BytesToTransfer < avail) ? BytesToTransfer : avail;

    NdisQueryPacket(Packet, NULL, NULL, &buf, NULL);
    while (buf != NULL && remaining > 0) {
        UINT chunk;
        va = NULL;
        bufLen = 0;
        NdisQueryBufferSafe(buf, &va, &bufLen, NormalPagePriority);
        if (va == NULL) {
            return NDIS_STATUS_RESOURCES;
        }
        chunk = (bufLen < remaining) ? bufLen : remaining;
        VibeCopyMem(va, A->RxBuffer + srcOff + copied, chunk);
        copied += chunk;
        remaining -= chunk;
        NdisGetNextBuffer(buf, &buf);
    }

    *BytesTransferred = copied;
    return NDIS_STATUS_SUCCESS;
}

static NDIS_STATUS NTAPI
NeQueryInformation(
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_OID Oid,
    IN PVOID InformationBuffer,
    IN ULONG InformationBufferLength,
    OUT PULONG BytesWritten,
    OUT PULONG BytesNeeded)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    const VOID *src = NULL;
    ULONG srcLen = 0;
    ULONG ulongVal = 0;
    USHORT ushortVal = 0;
    UCHAR vendorId[4];

    *BytesWritten = 0;
    *BytesNeeded = 0;

    switch (Oid) {
    case OID_GEN_SUPPORTED_LIST:
        src = g_SupportedOids;
        srcLen = sizeof(g_SupportedOids);
        break;
    case OID_GEN_HARDWARE_STATUS:
        ulongVal = NdisHardwareStatusReady;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_MEDIA_SUPPORTED:
    case OID_GEN_MEDIA_IN_USE:
        ulongVal = NdisMedium802_3;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_MAXIMUM_LOOKAHEAD:
        ulongVal = 1500;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_MAXIMUM_FRAME_SIZE:
        ulongVal = 1500;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_LINK_SPEED:
        ulongVal = 100000;  /* 10 Mbps in 100 bps units */
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_TRANSMIT_BUFFER_SPACE:
        ulongVal = 1536;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_RECEIVE_BUFFER_SPACE:
        ulongVal = (NE_PSTOP - NE_PSTART) * 256;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_TRANSMIT_BLOCK_SIZE:
    case OID_GEN_RECEIVE_BLOCK_SIZE:
        ulongVal = 1514;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_VENDOR_ID:
        vendorId[0] = A->PermanentAddress[0];
        vendorId[1] = A->PermanentAddress[1];
        vendorId[2] = A->PermanentAddress[2];
        vendorId[3] = 0x00;
        src = vendorId;
        srcLen = sizeof(vendorId);
        break;
    case OID_GEN_VENDOR_DESCRIPTION:
        src = g_VendorDesc;
        srcLen = sizeof(g_VendorDesc);
        break;
    case OID_GEN_CURRENT_PACKET_FILTER:
        ulongVal = A->PacketFilter;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_CURRENT_LOOKAHEAD:
        ulongVal = A->CurrentLookahead;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_DRIVER_VERSION:
        ushortVal = 0x0500;  /* NDIS 5.0 */
        src = &ushortVal;
        srcLen = sizeof(ushortVal);
        break;
    case OID_GEN_MAXIMUM_TOTAL_SIZE:
        ulongVal = NE_ETH_MAX_FRAME;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_MAC_OPTIONS:
        ulongVal = NDIS_MAC_OPTION_TRANSFERS_NOT_PEND |
                   NDIS_MAC_OPTION_COPY_LOOKAHEAD_DATA |
                   NDIS_MAC_OPTION_RECEIVE_SERIALIZED;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_MEDIA_CONNECT_STATUS:
        ulongVal = NdisMediaStateConnected;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_MAXIMUM_SEND_PACKETS:
        ulongVal = 1;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_XMIT_OK:
        ulongVal = A->XmitOk;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_GEN_RCV_OK:
        ulongVal = A->RcvOk;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_802_3_PERMANENT_ADDRESS:
        src = A->PermanentAddress;
        srcLen = 6;
        break;
    case OID_802_3_CURRENT_ADDRESS:
        src = A->CurrentAddress;
        srcLen = 6;
        break;
    case OID_802_3_MULTICAST_LIST:
        src = A->MulticastList;
        srcLen = A->MulticastCount * 6;
        break;
    case OID_802_3_MAXIMUM_LIST_SIZE:
        ulongVal = NE_MAX_MULTICAST;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_802_3_RCV_ERROR_ALIGNMENT:
        ulongVal = A->RcvErrorAlignment;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_802_3_XMIT_ONE_COLLISION:
        ulongVal = A->XmitOneCollision;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    case OID_802_3_XMIT_MORE_COLLISIONS:
        ulongVal = A->XmitMoreCollisions;
        src = &ulongVal;
        srcLen = sizeof(ulongVal);
        break;
    default:
        return NDIS_STATUS_INVALID_OID;
    }

    if (InformationBufferLength < srcLen) {
        *BytesNeeded = srcLen;
        return NDIS_STATUS_BUFFER_TOO_SHORT;
    }

    if (srcLen > 0 && src != NULL) {
        VibeCopyMem(InformationBuffer, src, srcLen);
    }
    *BytesWritten = srcLen;
    return NDIS_STATUS_SUCCESS;
}

static NDIS_STATUS NTAPI
NeSetInformation(
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_OID Oid,
    IN PVOID InformationBuffer,
    IN ULONG InformationBufferLength,
    OUT PULONG BytesRead,
    OUT PULONG BytesNeeded)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    ULONG val;

    *BytesRead = 0;
    *BytesNeeded = 0;

    switch (Oid) {
    case OID_GEN_CURRENT_PACKET_FILTER:
        if (InformationBufferLength < sizeof(ULONG)) {
            *BytesNeeded = sizeof(ULONG);
            return NDIS_STATUS_INVALID_LENGTH;
        }
        VibeCopyMem(&val, InformationBuffer, sizeof(ULONG));
        A->PacketFilter = val;
        NeProgramAddressAndFilter(A);
        *BytesRead = sizeof(ULONG);
        return NDIS_STATUS_SUCCESS;

    case OID_GEN_CURRENT_LOOKAHEAD:
        if (InformationBufferLength < sizeof(ULONG)) {
            *BytesNeeded = sizeof(ULONG);
            return NDIS_STATUS_INVALID_LENGTH;
        }
        VibeCopyMem(&val, InformationBuffer, sizeof(ULONG));
        if (val > 1500) {
            return NDIS_STATUS_INVALID_DATA;
        }
        A->CurrentLookahead = val;
        *BytesRead = sizeof(ULONG);
        return NDIS_STATUS_SUCCESS;

    case OID_802_3_MULTICAST_LIST:
        if ((InformationBufferLength % 6) != 0) {
            return NDIS_STATUS_INVALID_LENGTH;
        }
        if (InformationBufferLength > (NE_MAX_MULTICAST * 6)) {
            *BytesNeeded = NE_MAX_MULTICAST * 6;
            return NDIS_STATUS_MULTICAST_FULL;
        }
        A->MulticastCount = InformationBufferLength / 6;
        if (InformationBufferLength > 0) {
            VibeCopyMem(A->MulticastList, InformationBuffer, InformationBufferLength);
        }
        NeProgramAddressAndFilter(A);
        *BytesRead = InformationBufferLength;
        return NDIS_STATUS_SUCCESS;

    default:
        return NDIS_STATUS_INVALID_OID;
    }
}

static NDIS_STATUS NTAPI
NeReset(
    OUT PBOOLEAN AddressingReset,
    IN NDIS_HANDLE MiniportAdapterContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;
    PNDIS_PACKET pkt;

    NdisMSynchronizeWithInterrupt(&A->Interrupt, NeSyncClearIsr, A);
    pkt = A->TxPendingPacket;
    A->TxPendingPacket = NULL;
    if (pkt != NULL) {
        NdisMSendComplete(A->MiniportAdapterHandle, pkt, NDIS_STATUS_RESET_IN_PROGRESS);
    }

    NeInitHardware(A);
    *AddressingReset = TRUE;
    return NDIS_STATUS_SUCCESS;
}

static VOID NTAPI
NeHalt(IN NDIS_HANDLE MiniportAdapterContext)
{
    PVIBE_NE2K_ADAPTER A = (PVIBE_NE2K_ADAPTER)MiniportAdapterContext;

    if (A->IoPortRegistered) {
        if (A->InterruptRegistered) {
            NdisMSynchronizeWithInterrupt(&A->Interrupt, NeSyncClearIsr, A);
        } else {
            NeSyncClearIsr(A);
        }
        VibeOutB(NePort(A, NE_CR), CR_PS0 | CR_STP | CR_RD_ABORT);
    }

    if (A->InterruptRegistered) {
        NdisMDeregisterInterrupt(&A->Interrupt);
        A->InterruptRegistered = FALSE;
    }

    if (A->IoPortRegistered) {
        NdisMDeregisterIoPortRange(
            A->MiniportAdapterHandle,
            A->IoBaseRaw,
            A->IoRange,
            A->IoPortOffset);
        A->IoPortRegistered = FALSE;
    }

    NdisFreeMemory(A, sizeof(*A), 0);
}

static NDIS_STATUS NTAPI
NeInitialize(
    OUT PNDIS_STATUS OpenErrorStatus,
    OUT PUINT SelectedMediumIndex,
    IN PNDIS_MEDIUM MediumArray,
    IN UINT MediumArraySize,
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN NDIS_HANDLE WrapperConfigurationContext)
{
    NDIS_STATUS status;
    PVIBE_NE2K_ADAPTER A = NULL;
    NDIS_HANDLE cfgHandle = NULL;
    UINT i;
    PVOID netAddrPtr = NULL;
    UINT netAddrLen = 0;

    *OpenErrorStatus = NDIS_STATUS_SUCCESS;

    for (i = 0; i < MediumArraySize; i++) {
        if (MediumArray[i] == NdisMedium802_3) {
            break;
        }
    }
    if (i == MediumArraySize) {
        return NDIS_STATUS_UNSUPPORTED_MEDIA;
    }
    *SelectedMediumIndex = i;

    status = NdisAllocateMemoryWithTag((PVOID *)&A, sizeof(*A), NE_TAG);
    if (status != NDIS_STATUS_SUCCESS || A == NULL) {
        return NDIS_STATUS_RESOURCES;
    }

    VibeZeroMem(A, sizeof(*A));
    A->MiniportAdapterHandle = MiniportAdapterHandle;
    A->WrapperHandle = WrapperConfigurationContext;
    A->CurrentLookahead = 1500;
    A->PacketFilter = NDIS_PACKET_TYPE_DIRECTED | NDIS_PACKET_TYPE_BROADCAST;

    /* Expose attributes before registering I/O ports / interrupts.
     * NE2000 is a serialized PIO adapter (not bus-mastering). */
    NdisMSetAttributesEx(
        MiniportAdapterHandle,
        (NDIS_HANDLE)A,
        0,
        0,
        NdisInterfacePci);

    /* Ensure device property API is referenced cleanly for PnP binding. */
    (VOID)NdisMGetDeviceProperty(MiniportAdapterHandle, NULL, NULL, NULL, NULL, NULL);

    NeReadPciResources(A);

    status = NdisMRegisterIoPortRange(
        &A->IoPortOffset,
        MiniportAdapterHandle,
        A->IoBaseRaw,
        A->IoRange);
    if (status != NDIS_STATUS_SUCCESS) {
        NdisFreeMemory(A, sizeof(*A), 0);
        return status;
    }
    A->IoPortRegistered = TRUE;

    NeHardwareReset(A);
    NeReadPromMac(A);

    /* Optional registry MAC override and configuration handle probe. */
    NdisOpenConfiguration(&status, &cfgHandle, WrapperConfigurationContext);
    if (status == NDIS_STATUS_SUCCESS && cfgHandle != NULL) {
        NDIS_STRING keyName;
        PNDIS_CONFIGURATION_PARAMETER param = NULL;
        static const WCHAR kwMedia[] = { 'M','e','d','i','a','T','y','p','e',0 };

        keyName.Buffer = (PWSTR)kwMedia;
        keyName.Length = (USHORT)(sizeof(kwMedia) - sizeof(WCHAR));
        keyName.MaximumLength = sizeof(kwMedia);
        NdisReadConfiguration(&status, &param, cfgHandle, &keyName, NdisParameterInteger);

        NdisReadNetworkAddress(&status, &netAddrPtr, &netAddrLen, cfgHandle);
        if (status == NDIS_STATUS_SUCCESS && netAddrPtr != NULL && netAddrLen == 6) {
            VibeCopyMem(A->CurrentAddress, netAddrPtr, 6);
        }
        NdisCloseConfiguration(cfgHandle);
    }

    status = NdisMRegisterInterrupt(
        &A->Interrupt,
        MiniportAdapterHandle,
        A->InterruptVector,
        A->InterruptLevel,
        TRUE,
        TRUE,
        NdisInterruptLevelSensitive);
    if (status != NDIS_STATUS_SUCCESS) {
        NdisMDeregisterIoPortRange(
            MiniportAdapterHandle,
            A->IoBaseRaw,
            A->IoRange,
            A->IoPortOffset);
        NdisFreeMemory(A, sizeof(*A), 0);
        return status;
    }
    A->InterruptRegistered = TRUE;

    NeInitHardware(A);
    return NDIS_STATUS_SUCCESS;
}

NTSTATUS NTAPI
DriverEntry(
    IN PDRIVER_OBJECT DriverObject,
    IN PUNICODE_STRING RegistryPath)
{
    NDIS_HANDLE wrapperHandle = NULL;
    NDIS_MINIPORT_CHARACTERISTICS chars;
    NDIS_STATUS status;

    NdisMInitializeWrapper(&wrapperHandle, DriverObject, RegistryPath, NULL);

    VibeZeroMem(&chars, sizeof(chars));
    chars.MajorNdisVersion = 5;
    chars.MinorNdisVersion = 0;
    chars.InitializeHandler = NeInitialize;
    chars.HaltHandler = NeHalt;
    chars.ResetHandler = NeReset;
    chars.SendHandler = NeSend;
    chars.TransferDataHandler = NeTransferData;
    chars.QueryInformationHandler = NeQueryInformation;
    chars.SetInformationHandler = NeSetInformation;
    chars.ISRHandler = NeIsr;
    chars.HandleInterruptHandler = NeHandleInterrupt;
    chars.DisableInterruptHandler = NeDisableInterrupt;
    chars.EnableInterruptHandler = NeEnableInterrupt;

    status = NdisMRegisterMiniport(wrapperHandle, &chars, sizeof(chars));
    return (status == NDIS_STATUS_SUCCESS) ? STATUS_SUCCESS : status;
}
