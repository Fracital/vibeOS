#ifndef VIBEVBE_H
#define VIBEVBE_H

#ifdef __MINGW32__
#include <ntddk.h>
#define _MINIPORT_
#define EMULATOR_READ_ACCESS  0x01
#define EMULATOR_WRITE_ACCESS 0x02
typedef enum _EMULATOR_PORT_ACCESS_TYPE {
    Uchar,
    Ushort,
    Ulong
} EMULATOR_PORT_ACCESS_TYPE, *PEMULATOR_PORT_ACCESS_TYPE;
typedef struct _EMULATOR_ACCESS_ENTRY {
    ULONG BasePort;
    ULONG NumConsecutivePorts;
    EMULATOR_PORT_ACCESS_TYPE AccessType;
    UCHAR AccessMode;
    UCHAR StringSupport;
    PVOID Routine;
} EMULATOR_ACCESS_ENTRY, *PEMULATOR_ACCESS_ENTRY;
typedef VOID (NTAPI *PBANKED_SECTION_ROUTINE)(
    ULONG ReadBank,
    ULONG WriteBank,
    PVOID Context
);
#else
#include <miniport.h>
#endif
#include <ntddvdeo.h>
#include <video.h>
#include <dderror.h>

/* PCI identification (matches rust/crates/vibe-dev/src/pci.rs and svga.rs) */
#define VIBEVBE_VENDOR_ID           0x1234
#define VIBEVBE_DEVICE_ID           0x1111
#define VIBEVBE_SUBSYSTEM_VENDOR_ID 0x1AF4
#define VIBEVBE_SUBSYSTEM_ID        0x1100
#define VIBEVBE_REVISION_ID         0x02

#define VIBEVBE_LFB_DEFAULT_BASE    0xE0000000u
#define VIBEVBE_MMIO_DEFAULT_BASE   0xFEBD0000u
#define VIBEVBE_MMIO_SIZE           0x1000u

/* Bochs DISPI I/O ports (matches rust/crates/vibe-dev/src/svga.rs) */
#define DISPI_INDEX_PORT            0x01CE
#define DISPI_DATA_PORT             0x01CF

/* Bochs DISPI register indices */
#define DISPI_INDEX_ID              0x00
#define DISPI_INDEX_XRES            0x01
#define DISPI_INDEX_YRES            0x02
#define DISPI_INDEX_BPP             0x03
#define DISPI_INDEX_ENABLE          0x04
#define DISPI_INDEX_BANK            0x05
#define DISPI_INDEX_VIRT_WIDTH      0x06
#define DISPI_INDEX_VIRT_HEIGHT     0x07
#define DISPI_INDEX_X_OFFSET        0x08
#define DISPI_INDEX_Y_OFFSET        0x09
#define DISPI_INDEX_VIDEO_MEMORY_64K 0x0A
#define DISPI_INDEX_LEGACY_MODE     0x0B
#define DISPI_INDEX_CURRENT_VBE_MODE 0x0C
#define DISPI_INDEX_LFB_LO          0x0D
#define DISPI_INDEX_LFB_HI          0x0E

#define DISPI_ID0                   0xB0C0
#define DISPI_ID5                   0xB0C5

/* DISPI enable flags */
#define DISPI_DISABLED              0x00
#define DISPI_ENABLED               0x01
#define DISPI_GETCAPS               0x02
#define DISPI_8BIT_DAC              0x20
#define DISPI_LFB_ENABLED           0x40
#define DISPI_NOCLEARMEM            0x80

/* QEMU stdvga BAR2 MMIO layout */
#define VIBEVBE_MMIO_EDID_OFFSET    0x000
#define VIBEVBE_MMIO_DISPI_OFFSET   0x500

/* Mode limits (matches rust/crates/vibe-dev/src/svga.rs) */
#define DISPI_MAX_XRES              2560
#define DISPI_MAX_YRES              1600
#define DISPI_MAX_BPP               32

typedef struct _VIBEVBE_MODE {
    ULONG Width;
    ULONG Height;
    ULONG BitsPerPixel;
    ULONG RefreshRate;
} VIBEVBE_MODE, *PVIBEVBE_MODE;

typedef struct _VIBEVBE_DEVICE_EXT {
    PVOID IoIndexPort;
    PVOID IoDataPort;
    PVOID MmioBase;
    PHYSICAL_ADDRESS LfbPhysAddr;
    ULONG LfbLength;
    ULONG VramBytes;
    USHORT DispiId;

    ULONG CurrentModeIndex;
    ULONG CurrentWidth;
    ULONG CurrentHeight;
    ULONG CurrentBpp;
    ULONG CurrentStride;
    BOOLEAN ModeActive;
    BOOLEAN UseMmioDispi;
} VIBEVBE_DEVICE_EXT, *PVIBEVBE_DEVICE_EXT;

/* Miniport entry points */
ULONG NTAPI DriverEntry(PVOID Context1, PVOID Context2);

VP_STATUS NTAPI VibeVbeFindAdapter(
    PVOID HwDeviceExtension,
    PVOID HwContext,
    PWSTR ArgumentString,
    PVIDEO_PORT_CONFIG_INFO ConfigInfo,
    PUCHAR Again
);

BOOLEAN NTAPI VibeVbeInitialize(PVOID HwDeviceExtension);

BOOLEAN NTAPI VibeVbeStartIO(
    PVOID HwDeviceExtension,
    PVIDEO_REQUEST_PACKET RequestPacket
);

BOOLEAN NTAPI VibeVbeResetHw(
    PVOID HwDeviceExtension,
    ULONG Columns,
    ULONG Rows
);

VP_STATUS NTAPI VibeVbeGetPowerState(
    PVOID HwDeviceExtension,
    ULONG HwId,
    PVIDEO_POWER_MANAGEMENT VideoPowerControl
);

VP_STATUS NTAPI VibeVbeSetPowerState(
    PVOID HwDeviceExtension,
    ULONG HwId,
    PVIDEO_POWER_MANAGEMENT VideoPowerControl
);

VP_STATUS NTAPI VibeVbeGetChildDescriptor(
    PVOID HwDeviceExtension,
    PVIDEO_CHILD_ENUM_INFO ChildEnumInfo,
    PVIDEO_CHILD_TYPE VideoChildType,
    PUCHAR pChildDescriptor,
    PULONG UId,
    PULONG pUnused
);

#endif /* VIBEVBE_H */
