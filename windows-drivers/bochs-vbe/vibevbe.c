/*
 * vibevbe.c - XPDM video display miniport for the emulated Bochs/QEMU VBE VGA
 * adapter (PCI 1234:1111 at 00:02.0) in vibeOS.
 *
 * Matches the register and BAR contract in rust/crates/vibe-dev/src/svga.rs
 * and rust/crates/vibe-dev/src/pci.rs:
 *   BAR0 (prefetchable memory): Linear Framebuffer (default 0xE0000000)
 *   BAR2 (4 KiB MMIO)         : EDID at 0x000, DISPI registers at 0x500
 *   Legacy I/O ports          : 0x01CE (index), 0x01CF (data)
 */

#include "vibevbe.h"

static const VIBEVBE_MODE g_Modes[] = {
    {  640,  480, 16, 60 },
    {  640,  480, 32, 60 },
    {  800,  600, 16, 60 },
    {  800,  600, 32, 60 },
    { 1024,  768, 16, 60 },
    { 1024,  768, 32, 60 },
    { 1280,  720, 32, 60 },
    { 1280, 1024, 32, 60 },
    { 1440,  900, 32, 60 },
    { 1600,  900, 32, 60 },
    { 1920, 1080, 32, 60 },
    { 2560, 1600, 32, 60 },
};

#define VIBEVBE_MODE_COUNT (sizeof(g_Modes) / sizeof(g_Modes[0]))

static __inline USHORT DispiRead(PVIBEVBE_DEVICE_EXT Ext, USHORT Index) {
    if (Ext->UseMmioDispi && Ext->MmioBase != NULL) {
        PUSHORT Reg = (PUSHORT)((PUCHAR)Ext->MmioBase + VIBEVBE_MMIO_DISPI_OFFSET + (Index * 2));
        return VideoPortReadRegisterUshort(Reg);
    }
    VideoPortWritePortUshort((PUSHORT)Ext->IoIndexPort, Index);
    return VideoPortReadPortUshort((PUSHORT)Ext->IoDataPort);
}

static __inline VOID DispiWrite(PVIBEVBE_DEVICE_EXT Ext, USHORT Index, USHORT Value) {
    if (Ext->UseMmioDispi && Ext->MmioBase != NULL) {
        PUSHORT Reg = (PUSHORT)((PUCHAR)Ext->MmioBase + VIBEVBE_MMIO_DISPI_OFFSET + (Index * 2));
        VideoPortWriteRegisterUshort(Reg, Value);
        return;
    }
    VideoPortWritePortUshort((PUSHORT)Ext->IoIndexPort, Index);
    VideoPortWritePortUshort((PUSHORT)Ext->IoDataPort, Value);
}

static VOID FillModeInfo(
    PVIBEVBE_DEVICE_EXT Ext,
    ULONG ModeIndex,
    PVIDEO_MODE_INFORMATION Info
) {
    const VIBEVBE_MODE *M = &g_Modes[ModeIndex];
    ULONG BytesPerPixel = M->BitsPerPixel / 8;
    ULONG Stride = M->Width * BytesPerPixel;

    VideoPortZeroMemory(Info, sizeof(VIDEO_MODE_INFORMATION));
    Info->Length = sizeof(VIDEO_MODE_INFORMATION);
    Info->ModeIndex = ModeIndex;
    Info->VisScreenWidth = M->Width;
    Info->VisScreenHeight = M->Height;
    Info->ScreenStride = Stride;
    Info->NumberOfPlanes = 1;
    Info->BitsPerPlane = M->BitsPerPixel;
    Info->Frequency = M->RefreshRate;
    Info->XMillimeter = 320;
    Info->YMillimeter = 240;
    Info->NumberRedBits = (M->BitsPerPixel == 32) ? 8 : 5;
    Info->NumberGreenBits = (M->BitsPerPixel == 32) ? 8 : 6;
    Info->NumberBlueBits = (M->BitsPerPixel == 32) ? 8 : 5;
    Info->RedMask = (M->BitsPerPixel == 32) ? 0x00FF0000u : 0xF800u;
    Info->GreenMask = (M->BitsPerPixel == 32) ? 0x0000FF00u : 0x07E0u;
    Info->BlueMask = (M->BitsPerPixel == 32) ? 0x000000FFu : 0x001Fu;
    Info->AttributeFlags = VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_NO_OFF_SCREEN;
    Info->VideoMemoryBitmapWidth = M->Width;
    Info->VideoMemoryBitmapHeight = M->Height;
    Info->DriverSpecificAttributeFlags = (Ext->VramBytes >= Stride * M->Height) ? 0 : 1;
}

static BOOLEAN ModeFitsInVram(PVIBEVBE_DEVICE_EXT Ext, const VIBEVBE_MODE *M) {
    ULONG BytesPerPixel = M->BitsPerPixel / 8;
    ULONG Needed;

    if (M->Width > DISPI_MAX_XRES || M->Height > DISPI_MAX_YRES || M->BitsPerPixel > DISPI_MAX_BPP) {
        return FALSE;
    }
    Needed = M->Width * M->Height * BytesPerPixel;
    return Needed <= Ext->VramBytes;
}

static VP_STATUS ProgramVbeMode(PVIBEVBE_DEVICE_EXT Ext, ULONG ModeIndex) {
    const VIBEVBE_MODE *M;

    if (ModeIndex >= VIBEVBE_MODE_COUNT) {
        return ERROR_INVALID_PARAMETER;
    }
    M = &g_Modes[ModeIndex];
    if (!ModeFitsInVram(Ext, M)) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    /* Disable display before reprogramming geometry, then re-enable with LFB. */
    DispiWrite(Ext, DISPI_INDEX_ENABLE, DISPI_DISABLED);
    DispiWrite(Ext, DISPI_INDEX_XRES, (USHORT)M->Width);
    DispiWrite(Ext, DISPI_INDEX_YRES, (USHORT)M->Height);
    DispiWrite(Ext, DISPI_INDEX_BPP, (USHORT)M->BitsPerPixel);
    DispiWrite(Ext, DISPI_INDEX_VIRT_WIDTH, (USHORT)M->Width);
    DispiWrite(Ext, DISPI_INDEX_VIRT_HEIGHT, (USHORT)M->Height);
    DispiWrite(Ext, DISPI_INDEX_X_OFFSET, 0);
    DispiWrite(Ext, DISPI_INDEX_Y_OFFSET, 0);
    DispiWrite(Ext, DISPI_INDEX_ENABLE, (USHORT)(DISPI_ENABLED | DISPI_LFB_ENABLED));

    Ext->CurrentModeIndex = ModeIndex;
    Ext->CurrentWidth = M->Width;
    Ext->CurrentHeight = M->Height;
    Ext->CurrentBpp = M->BitsPerPixel;
    Ext->CurrentStride = M->Width * (M->BitsPerPixel / 8);
    Ext->ModeActive = TRUE;
    return NO_ERROR;
}

VP_STATUS NTAPI VibeVbeFindAdapter(
    PVOID HwDeviceExtension,
    PVOID HwContext,
    PWSTR ArgumentString,
    PVIDEO_PORT_CONFIG_INFO ConfigInfo,
    PUCHAR Again
) {
    PVIBEVBE_DEVICE_EXT Ext = (PVIBEVBE_DEVICE_EXT)HwDeviceExtension;
    VIDEO_ACCESS_RANGE AccessRanges[4];
    VP_STATUS Status;
    USHORT DispiId;
    USHORT Vram64k;
    ULONG i;

    UNREFERENCED_PARAMETER(HwContext);
    UNREFERENCED_PARAMETER(ArgumentString);

    if (Again != NULL) {
        *Again = 0;
    }
    if (ConfigInfo->Length < sizeof(VIDEO_PORT_CONFIG_INFO)) {
        return ERROR_INVALID_PARAMETER;
    }

    VideoPortZeroMemory(AccessRanges, sizeof(AccessRanges));
    Status = VideoPortGetAccessRanges(
        HwDeviceExtension,
        0,
        NULL,
        4,
        AccessRanges,
        NULL,
        NULL,
        NULL
    );
    if (Status != NO_ERROR) {
        return Status;
    }

    Ext->LfbPhysAddr.QuadPart = 0;
    Ext->LfbLength = 0;
    Ext->MmioBase = NULL;
    Ext->UseMmioDispi = FALSE;

    for (i = 0; i < 4; i++) {
        if (AccessRanges[i].RangeLength == 0) {
            continue;
        }
        if (AccessRanges[i].RangeInIoSpace) {
            continue;
        }
        if (AccessRanges[i].RangeLength >= (1u << 20)) {
            Ext->LfbPhysAddr = AccessRanges[i].RangeStart;
            Ext->LfbLength = AccessRanges[i].RangeLength;
        } else if (AccessRanges[i].RangeLength >= VIBEVBE_MMIO_SIZE) {
            Ext->MmioBase = VideoPortGetDeviceBase(
                HwDeviceExtension,
                AccessRanges[i].RangeStart,
                AccessRanges[i].RangeLength,
                VIDEO_MEMORY_SPACE_MEMORY
            );
            if (Ext->MmioBase != NULL) {
                Ext->UseMmioDispi = TRUE;
            }
        }
    }

    /* Map legacy DISPI I/O ports 0x01CE / 0x01CF as fallback. */
    {
        PHYSICAL_ADDRESS PortAddr;
        PortAddr.QuadPart = DISPI_INDEX_PORT;
        Ext->IoIndexPort = VideoPortGetDeviceBase(
            HwDeviceExtension,
            PortAddr,
            2,
            VIDEO_MEMORY_SPACE_IO
        );
        PortAddr.QuadPart = DISPI_DATA_PORT;
        Ext->IoDataPort = VideoPortGetDeviceBase(
            HwDeviceExtension,
            PortAddr,
            2,
            VIDEO_MEMORY_SPACE_IO
        );
    }

    DispiId = DispiRead(Ext, DISPI_INDEX_ID);
    if (DispiId < DISPI_ID0 || DispiId > DISPI_ID5) {
        return ERROR_DEV_NOT_EXIST;
    }
    Ext->DispiId = DispiId;

    Vram64k = DispiRead(Ext, DISPI_INDEX_VIDEO_MEMORY_64K);
    Ext->VramBytes = (Vram64k != 0) ? ((ULONG)Vram64k * 65536u) : Ext->LfbLength;
    if (Ext->VramBytes == 0) {
        Ext->VramBytes = 16u * 1024u * 1024u;
    }

    ConfigInfo->VdmPhysicalVideoMemoryAddress.QuadPart = 0xA0000;
    ConfigInfo->VdmPhysicalVideoMemoryLength = 0x20000;
    ConfigInfo->NumEmulatorAccessEntries = 0;
    ConfigInfo->EmulatorAccessEntries = NULL;
    ConfigInfo->EmulatorAccessEntriesContext = 0;
    ConfigInfo->HardwareStateSize = 0;

    return NO_ERROR;
}

BOOLEAN NTAPI VibeVbeInitialize(PVOID HwDeviceExtension) {
    PVIBEVBE_DEVICE_EXT Ext = (PVIBEVBE_DEVICE_EXT)HwDeviceExtension;
    Ext->ModeActive = FALSE;
    return TRUE;
}

BOOLEAN NTAPI VibeVbeResetHw(
    PVOID HwDeviceExtension,
    ULONG Columns,
    ULONG Rows
) {
    PVIBEVBE_DEVICE_EXT Ext = (PVIBEVBE_DEVICE_EXT)HwDeviceExtension;
    UNREFERENCED_PARAMETER(Columns);
    UNREFERENCED_PARAMETER(Rows);

    DispiWrite(Ext, DISPI_INDEX_ENABLE, DISPI_DISABLED);
    Ext->ModeActive = FALSE;
    return FALSE; /* Let HAL perform standard VGA text mode reset */
}

BOOLEAN NTAPI VibeVbeStartIO(
    PVOID HwDeviceExtension,
    PVIDEO_REQUEST_PACKET RequestPacket
) {
    PVIBEVBE_DEVICE_EXT Ext = (PVIBEVBE_DEVICE_EXT)HwDeviceExtension;
    PSTATUS_BLOCK StatusBlock = RequestPacket->StatusBlock;
    ULONG IoCode = RequestPacket->IoControlCode;

    StatusBlock->Status = ERROR_INVALID_FUNCTION;
    StatusBlock->Information = 0;

    switch (IoCode) {
    case IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES:
        if (RequestPacket->OutputBufferLength < sizeof(VIDEO_NUM_MODES)) {
            StatusBlock->Status = ERROR_INSUFFICIENT_BUFFER;
            return TRUE;
        }
        {
            PVIDEO_NUM_MODES NumModes = (PVIDEO_NUM_MODES)RequestPacket->OutputBuffer;
            ULONG Count = 0;
            ULONG i;
            for (i = 0; i < VIBEVBE_MODE_COUNT; i++) {
                if (ModeFitsInVram(Ext, &g_Modes[i])) {
                    Count++;
                }
            }
            NumModes->NumModes = Count;
            NumModes->ModeInformationLength = sizeof(VIDEO_MODE_INFORMATION);
            StatusBlock->Information = sizeof(VIDEO_NUM_MODES);
            StatusBlock->Status = NO_ERROR;
        }
        break;

    case IOCTL_VIDEO_QUERY_AVAIL_MODES:
        {
            PVIDEO_MODE_INFORMATION Info = (PVIDEO_MODE_INFORMATION)RequestPacket->OutputBuffer;
            ULONG Needed = 0;
            ULONG i;
            for (i = 0; i < VIBEVBE_MODE_COUNT; i++) {
                if (ModeFitsInVram(Ext, &g_Modes[i])) {
                    Needed += sizeof(VIDEO_MODE_INFORMATION);
                }
            }
            if (RequestPacket->OutputBufferLength < Needed) {
                StatusBlock->Status = ERROR_INSUFFICIENT_BUFFER;
                return TRUE;
            }
            for (i = 0; i < VIBEVBE_MODE_COUNT; i++) {
                if (ModeFitsInVram(Ext, &g_Modes[i])) {
                    FillModeInfo(Ext, i, Info);
                    Info++;
                }
            }
            StatusBlock->Information = Needed;
            StatusBlock->Status = NO_ERROR;
        }
        break;

    case IOCTL_VIDEO_QUERY_CURRENT_MODE:
        if (RequestPacket->OutputBufferLength < sizeof(VIDEO_MODE_INFORMATION)) {
            StatusBlock->Status = ERROR_INSUFFICIENT_BUFFER;
            return TRUE;
        }
        FillModeInfo(Ext, Ext->CurrentModeIndex, (PVIDEO_MODE_INFORMATION)RequestPacket->OutputBuffer);
        StatusBlock->Information = sizeof(VIDEO_MODE_INFORMATION);
        StatusBlock->Status = NO_ERROR;
        break;

    case IOCTL_VIDEO_SET_CURRENT_MODE:
        if (RequestPacket->InputBufferLength < sizeof(VIDEO_MODE)) {
            StatusBlock->Status = ERROR_INSUFFICIENT_BUFFER;
            return TRUE;
        }
        {
            PVIDEO_MODE Mode = (PVIDEO_MODE)RequestPacket->InputBuffer;
            ULONG ModeIndex = Mode->RequestedMode & ~VIDEO_MODE_NO_ZERO_MEMORY;
            StatusBlock->Status = ProgramVbeMode(Ext, ModeIndex);
        }
        break;

    case IOCTL_VIDEO_MAP_VIDEO_MEMORY:
        if (RequestPacket->InputBufferLength < sizeof(VIDEO_MEMORY) ||
            RequestPacket->OutputBufferLength < sizeof(VIDEO_MEMORY_INFORMATION)) {
            StatusBlock->Status = ERROR_INSUFFICIENT_BUFFER;
            return TRUE;
        }
        {
            PVIDEO_MEMORY Req = (PVIDEO_MEMORY)RequestPacket->InputBuffer;
            PVIDEO_MEMORY_INFORMATION Out = (PVIDEO_MEMORY_INFORMATION)RequestPacket->OutputBuffer;
            ULONG MapSize = Ext->VramBytes;
            VP_STATUS MapStatus;

            Out->VideoRamBase = Req->RequestedVirtualAddress;
            Out->VideoRamLength = MapSize;
            MapStatus = VideoPortMapMemory(
                HwDeviceExtension,
                Ext->LfbPhysAddr,
                &Out->VideoRamLength,
                NULL,
                &Out->VideoRamBase
            );
            if (MapStatus == NO_ERROR) {
                Out->FrameBufferBase = Out->VideoRamBase;
                Out->FrameBufferLength = Out->VideoRamLength;
                StatusBlock->Information = sizeof(VIDEO_MEMORY_INFORMATION);
            }
            StatusBlock->Status = MapStatus;
        }
        break;

    case IOCTL_VIDEO_UNMAP_VIDEO_MEMORY:
        if (RequestPacket->InputBufferLength < sizeof(VIDEO_MEMORY)) {
            StatusBlock->Status = ERROR_INSUFFICIENT_BUFFER;
            return TRUE;
        }
        {
            PVIDEO_MEMORY Req = (PVIDEO_MEMORY)RequestPacket->InputBuffer;
            StatusBlock->Status = VideoPortUnmapMemory(
                HwDeviceExtension,
                Req->RequestedVirtualAddress,
                NULL
            );
        }
        break;

    case IOCTL_VIDEO_RESET_DEVICE:
        DispiWrite(Ext, DISPI_INDEX_ENABLE, DISPI_DISABLED);
        Ext->ModeActive = FALSE;
        StatusBlock->Status = NO_ERROR;
        break;

    default:
        StatusBlock->Status = ERROR_INVALID_FUNCTION;
        break;
    }

    return TRUE;
}

VP_STATUS NTAPI VibeVbeGetPowerState(
    PVOID HwDeviceExtension,
    ULONG HwId,
    PVIDEO_POWER_MANAGEMENT VideoPowerControl
) {
    UNREFERENCED_PARAMETER(HwDeviceExtension);
    UNREFERENCED_PARAMETER(HwId);
    if (VideoPowerControl != NULL) {
        VideoPowerControl->PowerState = VideoPowerOn;
    }
    return NO_ERROR;
}

VP_STATUS NTAPI VibeVbeSetPowerState(
    PVOID HwDeviceExtension,
    ULONG HwId,
    PVIDEO_POWER_MANAGEMENT VideoPowerControl
) {
    UNREFERENCED_PARAMETER(HwDeviceExtension);
    UNREFERENCED_PARAMETER(HwId);
    UNREFERENCED_PARAMETER(VideoPowerControl);
    return NO_ERROR;
}

VP_STATUS NTAPI VibeVbeGetChildDescriptor(
    PVOID HwDeviceExtension,
    PVIDEO_CHILD_ENUM_INFO ChildEnumInfo,
    PVIDEO_CHILD_TYPE VideoChildType,
    PUCHAR pChildDescriptor,
    PULONG UId,
    PULONG pUnused
) {
    PVIBEVBE_DEVICE_EXT Ext = (PVIBEVBE_DEVICE_EXT)HwDeviceExtension;
    ULONG i;

    UNREFERENCED_PARAMETER(pUnused);

    if (ChildEnumInfo->ChildIndex != 0) {
        return VIDEO_ENUM_NO_MORE_DEVICES;
    }
    if (Ext->MmioBase == NULL || pChildDescriptor == NULL || ChildEnumInfo->ChildDescriptorSize < 128) {
        return VIDEO_ENUM_NO_MORE_DEVICES;
    }

    *VideoChildType = Monitor;
    *UId = 1;
    for (i = 0; i < 128; i++) {
        pChildDescriptor[i] = VideoPortReadRegisterUchar(
            (PUCHAR)Ext->MmioBase + VIBEVBE_MMIO_EDID_OFFSET + i
        );
    }
    return VIDEO_ENUM_MORE_DEVICES;
}

ULONG NTAPI DriverEntry(PVOID Context1, PVOID Context2) {
    VIDEO_HW_INITIALIZATION_DATA InitData;

    VideoPortZeroMemory(&InitData, sizeof(InitData));
    InitData.HwInitDataSize = sizeof(VIDEO_HW_INITIALIZATION_DATA);
    InitData.AdapterInterfaceType = PCIBus;
    InitData.HwDeviceExtensionSize = sizeof(VIBEVBE_DEVICE_EXT);
    InitData.HwFindAdapter = VibeVbeFindAdapter;
    InitData.HwInitialize = VibeVbeInitialize;
    InitData.HwStartIO = VibeVbeStartIO;
    InitData.HwResetHw = VibeVbeResetHw;
    InitData.HwGetPowerState = VibeVbeGetPowerState;
    InitData.HwSetPowerState = VibeVbeSetPowerState;
    InitData.HwGetVideoChildDescriptor = VibeVbeGetChildDescriptor;

    return VideoPortInitialize(Context1, Context2, &InitData, NULL);
}
