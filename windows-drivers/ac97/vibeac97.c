/*
 * vibeac97.c - WDM audio miniport for the emulated Intel 82801AA (ICH) AC'97
 * controller (PCI 8086:2415 at 00:06.0) in vibeOS.
 *
 * Matches the register contract implemented in rust/crates/vibe-dev/src/ac97.rs:
 *   BAR0 (256B I/O): Native Audio Mixer (NAM)
 *   BAR1 ( 64B I/O): Native Audio Bus Master (NABM)
 *   INTA# (IRQ 11) : shared level-triggered interrupt
 */

#include "vibeac97.h"

static const WCHAR g_DeviceName[] = L"\\Device\\VibeAC97";
static const WCHAR g_SymLinkName[] = L"\\DosDevices\\VibeAC97";

#define AC97_DMA_BUFFER_BYTES (64 * 1024)
#define AC97_BDL_BYTES        (AC97_BDL_ENTRIES * sizeof(VIBEAC97_BDL_ENTRY))

static __inline USHORT NamRead16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_USHORT((PUSHORT)(Ext->NamBase + Offset));
}

static __inline VOID NamWrite16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, USHORT Value) {
    WRITE_PORT_USHORT((PUSHORT)(Ext->NamBase + Offset), Value);
}

static __inline UCHAR NabmRead8(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_UCHAR(Ext->NabmBase + Offset);
}

static __inline VOID NabmWrite8(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, UCHAR Value) {
    WRITE_PORT_UCHAR(Ext->NabmBase + Offset, Value);
}

static __inline USHORT NabmRead16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_USHORT((PUSHORT)(Ext->NabmBase + Offset));
}

static __inline VOID NabmWrite16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, USHORT Value) {
    WRITE_PORT_USHORT((PUSHORT)(Ext->NabmBase + Offset), Value);
}

static __inline ULONG NabmRead32(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_ULONG((PULONG)(Ext->NabmBase + Offset));
}

static __inline VOID NabmWrite32(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, ULONG Value) {
    WRITE_PORT_ULONG((PULONG)(Ext->NabmBase + Offset), Value);
}

static NTSTATUS NTAPI ForwardIrpSyncComplete(
    PDEVICE_OBJECT DeviceObject,
    PIRP Irp,
    PVOID Context
) {
    PKEVENT Event = (PKEVENT)Context;
    UNREFERENCED_PARAMETER(DeviceObject);
    UNREFERENCED_PARAMETER(Irp);
    KeSetEvent(Event, IO_NO_INCREMENT, FALSE);
    return STATUS_MORE_PROCESSING_REQUIRED;
}

static NTSTATUS ForwardIrpAndWait(PVIBEAC97_DEVICE_EXT Ext, PIRP Irp) {
    KEVENT Event;
    NTSTATUS Status;

    KeInitializeEvent(&Event, NotificationEvent, FALSE);
    IoCopyCurrentIrpStackLocationToNext(Irp);
    IoSetCompletionRoutine(
        Irp,
        ForwardIrpSyncComplete,
        &Event,
        TRUE,
        TRUE,
        TRUE
    );

    Status = IoCallDriver(Ext->LowerDevice, Irp);
    if (Status == STATUS_PENDING) {
        KeWaitForSingleObject(&Event, Executive, KernelMode, FALSE, NULL);
        Status = Irp->IoStatus.Status;
    }
    return Status;
}

VOID VibeAc97HwResetChannel(PVIBEAC97_DEVICE_EXT Ext, USHORT ChannelBase) {
    ULONG Retries;

    NabmWrite8(Ext, ChannelBase + CH_CR, CR_RR);
    for (Retries = 0; Retries < 1000; Retries++) {
        if ((NabmRead8(Ext, ChannelBase + CH_CR) & CR_RR) == 0) {
            break;
        }
        KeStallExecutionProcessor(10);
    }
}

NTSTATUS VibeAc97HwInitCodec(PVIBEAC97_DEVICE_EXT Ext) {
    ULONG GlobCnt;
    ULONG GlobSta;
    ULONG Retries;
    USHORT ExtAudioId;

    /* Release cold reset and enable global interrupts */
    GlobCnt = GLOB_CNT_COLD_RESET_N | GLOB_CNT_GIE;
    NabmWrite32(Ext, NABM_GLOB_CNT, GlobCnt);

    /* Wait for primary codec ready (PCR) */
    GlobSta = 0;
    for (Retries = 0; Retries < 1000; Retries++) {
        GlobSta = NabmRead32(Ext, NABM_GLOB_STA);
        if ((GlobSta & GLOB_STA_PCR) != 0) {
            break;
        }
        KeStallExecutionProcessor(50);
    }
    if ((GlobSta & GLOB_STA_PCR) == 0) {
        return STATUS_DEVICE_NOT_READY;
    }

    /* Reset NAM mixer registers and wait for powerdown ready mask */
    NamWrite16(Ext, NAM_RESET, 0);
    for (Retries = 0; Retries < 1000; Retries++) {
        if ((NamRead16(Ext, NAM_POWERDOWN) & NAM_POWERDOWN_READY) == NAM_POWERDOWN_READY) {
            break;
        }
        KeStallExecutionProcessor(50);
    }

    Ext->CodecId1 = NamRead16(Ext, NAM_VENDOR_ID1);
    Ext->CodecId2 = NamRead16(Ext, NAM_VENDOR_ID2);

    /* Enable Variable Rate Audio (VRA) if the codec advertises it */
    ExtAudioId = NamRead16(Ext, NAM_EXT_AUDIO_ID);
    Ext->VraSupported = (ExtAudioId & NAM_EXT_AUDIO_VRA) != 0;
    if (Ext->VraSupported) {
        USHORT Ctrl = NamRead16(Ext, NAM_EXT_AUDIO_CTRL);
        NamWrite16(Ext, NAM_EXT_AUDIO_CTRL, (USHORT)(Ctrl | NAM_EXT_AUDIO_VRA));
    }

    Ext->SampleRate = AC97_DEFAULT_RATE;
    NamWrite16(Ext, NAM_FRONT_DAC_RATE, (USHORT)Ext->SampleRate);

    /* Unmute master and PCM out at 0 dB attenuation */
    VibeAc97HwSetVolume(Ext, 0x0000, 0x0000);

    VibeAc97HwResetChannel(Ext, NABM_PCM_IN_BASE);
    VibeAc97HwResetChannel(Ext, NABM_PCM_OUT_BASE);
    VibeAc97HwResetChannel(Ext, NABM_MIC_IN_BASE);

    return STATUS_SUCCESS;
}

NTSTATUS VibeAc97HwSetSampleRate(PVIBEAC97_DEVICE_EXT Ext, ULONG RateHz) {
    USHORT Applied;

    if (RateHz < 8000 || RateHz > 48000) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!Ext->VraSupported && RateHz != AC97_DEFAULT_RATE) {
        return STATUS_NOT_SUPPORTED;
    }

    NamWrite16(Ext, NAM_FRONT_DAC_RATE, (USHORT)RateHz);
    Applied = NamRead16(Ext, NAM_FRONT_DAC_RATE);
    Ext->SampleRate = Applied ? (ULONG)Applied : RateHz;
    return STATUS_SUCCESS;
}

VOID VibeAc97HwSetVolume(PVIBEAC97_DEVICE_EXT Ext, USHORT MasterVol, USHORT PcmVol) {
    Ext->MasterVolume = MasterVol;
    Ext->PcmOutVolume = PcmVol;
    NamWrite16(Ext, NAM_MASTER_VOL, MasterVol);
    NamWrite16(Ext, NAM_PCM_OUT_VOL, PcmVol);
}

VOID VibeAc97HwStartPcmOut(PVIBEAC97_DEVICE_EXT Ext, ULONG BufferBytes) {
    ULONG BytesToPlay;
    ULONG Samples;

    if (Ext->BdlVirt == NULL || Ext->DmaBufferVirt == NULL) {
        return;
    }

    BytesToPlay = BufferBytes;
    if (BytesToPlay == 0 || BytesToPlay > Ext->DmaBufferSize) {
        BytesToPlay = Ext->DmaBufferSize;
    }
    /* Align to 4-byte 16-bit stereo frame boundary to match ac97.rs DMA consumer */
    BytesToPlay &= ~3u;
    if (BytesToPlay == 0) {
        return;
    }
    /* 16-bit samples => divide byte length by 2 for BDL sample count */
    Samples = BytesToPlay / 2;
    if (Samples > 0xFFFF) {
        Samples = 0xFFFF;
    }

    RtlZeroMemory(Ext->BdlVirt, AC97_BDL_BYTES);
    Ext->BdlVirt[0].Addr = Ext->DmaBufferPhys.LowPart;
    Ext->BdlVirt[0].Samples = (USHORT)Samples;
    Ext->BdlVirt[0].Flags = AC97_BDL_IOC | AC97_BDL_BUP;

    VibeAc97HwResetChannel(Ext, NABM_PCM_OUT_BASE);
    NabmWrite32(Ext, NABM_PCM_OUT_BASE + CH_BDBAR, Ext->BdlPhys.LowPart);
    NabmWrite8(Ext, NABM_PCM_OUT_BASE + CH_LVI, 0);
    NabmWrite16(Ext, NABM_PCM_OUT_BASE + CH_SR, SR_W1C_MASK);
    NabmWrite8(
        Ext,
        NABM_PCM_OUT_BASE + CH_CR,
        CR_RPBM | CR_IOCE | CR_LVBIE | CR_FEIE
    );
    Ext->Running = TRUE;
}

VOID VibeAc97HwStopPcmOut(PVIBEAC97_DEVICE_EXT Ext) {
    NabmWrite8(Ext, NABM_PCM_OUT_BASE + CH_CR, 0);
    NabmWrite16(Ext, NABM_PCM_OUT_BASE + CH_SR, SR_W1C_MASK);
    Ext->Running = FALSE;
}

static NTSTATUS AllocateDmaMemory(PVIBEAC97_DEVICE_EXT Ext) {
    PHYSICAL_ADDRESS LowAddr;
    PHYSICAL_ADDRESS HighAddr;
    PHYSICAL_ADDRESS Boundary;

    LowAddr.QuadPart = 0;
    HighAddr.QuadPart = 0xFFFFFFFFULL;
    Boundary.QuadPart = 0;

    Ext->BdlVirt = (PVIBEAC97_BDL_ENTRY)MmAllocateContiguousMemorySpecifyCache(
        AC97_BDL_BYTES,
        LowAddr,
        HighAddr,
        Boundary,
        MmCached
    );
    if (Ext->BdlVirt == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    Ext->BdlPhys = MmGetPhysicalAddress(Ext->BdlVirt);
    RtlZeroMemory(Ext->BdlVirt, AC97_BDL_BYTES);

    Ext->DmaBufferVirt = MmAllocateContiguousMemorySpecifyCache(
        AC97_DMA_BUFFER_BYTES,
        LowAddr,
        HighAddr,
        Boundary,
        MmCached
    );
    if (Ext->DmaBufferVirt == NULL) {
        MmFreeContiguousMemorySpecifyCache(Ext->BdlVirt, AC97_BDL_BYTES, MmCached);
        Ext->BdlVirt = NULL;
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    Ext->DmaBufferPhys = MmGetPhysicalAddress(Ext->DmaBufferVirt);
    Ext->DmaBufferSize = AC97_DMA_BUFFER_BYTES;
    RtlZeroMemory(Ext->DmaBufferVirt, AC97_DMA_BUFFER_BYTES);

    return STATUS_SUCCESS;
}

static VOID FreeDmaMemory(PVIBEAC97_DEVICE_EXT Ext) {
    if (Ext->DmaBufferVirt != NULL) {
        MmFreeContiguousMemorySpecifyCache(
            Ext->DmaBufferVirt,
            Ext->DmaBufferSize,
            MmCached
        );
        Ext->DmaBufferVirt = NULL;
        Ext->DmaBufferSize = 0;
    }
    if (Ext->BdlVirt != NULL) {
        MmFreeContiguousMemorySpecifyCache(Ext->BdlVirt, AC97_BDL_BYTES, MmCached);
        Ext->BdlVirt = NULL;
    }
}

static NTSTATUS StartDevice(PVIBEAC97_DEVICE_EXT Ext, PIRP Irp) {
    PIO_STACK_LOCATION Stack;
    PCM_RESOURCE_LIST Resources;
    PCM_PARTIAL_RESOURCE_DESCRIPTOR Desc;
    ULONG i;
    ULONG IoIndex = 0;
    NTSTATUS Status;

    Stack = IoGetCurrentIrpStackLocation(Irp);
    Resources = Stack->Parameters.StartDevice.AllocatedResourcesTranslated;
    if (Resources == NULL || Resources->Count == 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    for (i = 0; i < Resources->List[0].PartialResourceList.Count; i++) {
        Desc = &Resources->List[0].PartialResourceList.PartialDescriptors[i];
        switch (Desc->Type) {
        case CmResourceTypePort:
            if (IoIndex == 0) {
                Ext->NamBase = (PUCHAR)(ULONG_PTR)Desc->u.Port.Start.QuadPart;
                Ext->NamLength = Desc->u.Port.Length;
            } else if (IoIndex == 1) {
                Ext->NabmBase = (PUCHAR)(ULONG_PTR)Desc->u.Port.Start.QuadPart;
                Ext->NabmLength = Desc->u.Port.Length;
            }
            IoIndex++;
            break;
        case CmResourceTypeInterrupt:
            Ext->InterruptVector = Desc->u.Interrupt.Vector;
            Ext->InterruptIrql = (KIRQL)Desc->u.Interrupt.Level;
            Ext->InterruptAffinity = Desc->u.Interrupt.Affinity;
            Ext->InterruptLevelTriggered = (Desc->Flags & CM_RESOURCE_INTERRUPT_LATCHED) == 0;
            Ext->InterruptMapped = TRUE;
            break;
        default:
            break;
        }
    }

    if (Ext->NamBase == NULL || Ext->NabmBase == NULL) {
        return STATUS_DEVICE_CONFIGURATION_ERROR;
    }

    Status = AllocateDmaMemory(Ext);
    if (!NT_SUCCESS(Status)) {
        return Status;
    }

    Status = VibeAc97HwInitCodec(Ext);
    if (!NT_SUCCESS(Status)) {
        FreeDmaMemory(Ext);
        return Status;
    }

    if (Ext->InterruptMapped) {
        Status = IoConnectInterrupt(
            &Ext->InterruptObject,
            VibeAc97Isr,
            Ext,
            NULL,
            Ext->InterruptVector,
            Ext->InterruptIrql,
            Ext->InterruptIrql,
            Ext->InterruptLevelTriggered ? LevelSensitive : Latched,
            TRUE,
            Ext->InterruptAffinity,
            FALSE
        );
        if (!NT_SUCCESS(Status)) {
            FreeDmaMemory(Ext);
            return Status;
        }
    }

    Ext->Started = TRUE;
    return STATUS_SUCCESS;
}

static VOID StopDevice(PVIBEAC97_DEVICE_EXT Ext) {
    if (Ext->Started) {
        VibeAc97HwStopPcmOut(Ext);
        Ext->Started = FALSE;
    }
    if (Ext->InterruptObject != NULL) {
        IoDisconnectInterrupt(Ext->InterruptObject);
        Ext->InterruptObject = NULL;
    }
    FreeDmaMemory(Ext);
}

BOOLEAN NTAPI VibeAc97Isr(PKINTERRUPT Interrupt, PVOID ServiceContext) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)ServiceContext;
    ULONG GlobSta;
    USHORT Sr;
    BOOLEAN Handled = FALSE;

    UNREFERENCED_PARAMETER(Interrupt);

    if (Ext->NabmBase == NULL) {
        return FALSE;
    }

    GlobSta = NabmRead32(Ext, NABM_GLOB_STA);
    if ((GlobSta & GLOB_STA_POINT) != 0) {
        Sr = NabmRead16(Ext, NABM_PCM_OUT_BASE + CH_SR);
        Ext->LastPcmOutStatus = Sr;
        NabmWrite16(Ext, NABM_PCM_OUT_BASE + CH_SR, (USHORT)(Sr & SR_W1C_MASK));
        Handled = TRUE;
    }
    if ((GlobSta & GLOB_STA_PIINT) != 0) {
        Sr = NabmRead16(Ext, NABM_PCM_IN_BASE + CH_SR);
        NabmWrite16(Ext, NABM_PCM_IN_BASE + CH_SR, (USHORT)(Sr & SR_W1C_MASK));
        Handled = TRUE;
    }
    if ((GlobSta & GLOB_STA_MCINT) != 0) {
        Sr = NabmRead16(Ext, NABM_MIC_IN_BASE + CH_SR);
        NabmWrite16(Ext, NABM_MIC_IN_BASE + CH_SR, (USHORT)(Sr & SR_W1C_MASK));
        Handled = TRUE;
    }

    if (Handled) {
        Ext->IrqCount++;
        KeInsertQueueDpc(&Ext->IsrDpc, NULL, NULL);
    }
    return Handled;
}

VOID NTAPI VibeAc97DpcForIsr(
    PKDPC Dpc,
    PVOID DeferredContext,
    PVOID SystemArg1,
    PVOID SystemArg2
) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)DeferredContext;
    UNREFERENCED_PARAMETER(Dpc);
    UNREFERENCED_PARAMETER(SystemArg1);
    UNREFERENCED_PARAMETER(SystemArg2);

    if ((Ext->LastPcmOutStatus & (SR_LVBCI | SR_DCH)) != 0) {
        Ext->Running = FALSE;
    }
    if (Ext->Self != NULL && Ext->Self->CurrentIrp != NULL) {
        IoStartNextPacket(Ext->Self, FALSE);
    }
}

VOID NTAPI VibeAc97StartIo(PDEVICE_OBJECT DeviceObject, PIRP Irp) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)DeviceObject->DeviceExtension;
    PIO_STACK_LOCATION Stack = IoGetCurrentIrpStackLocation(Irp);
    NTSTATUS Status = STATUS_INVALID_DEVICE_REQUEST;
    ULONG Bytes = 0;

    if (Stack->MajorFunction == IRP_MJ_DEVICE_CONTROL &&
        Stack->Parameters.DeviceIoControl.IoControlCode == IOCTL_VIBEAC97_PLAY_BUFFER) {
        ULONG InLen = Stack->Parameters.DeviceIoControl.InputBufferLength;
        if (Irp->AssociatedIrp.SystemBuffer != NULL &&
            Ext->DmaBufferVirt != NULL &&
            InLen > 0) {
            if (InLen > Ext->DmaBufferSize) {
                InLen = Ext->DmaBufferSize;
            }
            RtlCopyMemory(Ext->DmaBufferVirt, Irp->AssociatedIrp.SystemBuffer, InLen);
            VibeAc97HwStartPcmOut(Ext, InLen);
            Bytes = InLen;
            Status = STATUS_SUCCESS;
        } else {
            Status = STATUS_INVALID_PARAMETER;
        }
    }

    Irp->IoStatus.Status = Status;
    Irp->IoStatus.Information = Bytes;
    IoCompleteRequest(Irp, IO_SOUND_INCREMENT);
    if (!Ext->Running) {
        IoStartNextPacket(DeviceObject, FALSE);
    }
}

NTSTATUS NTAPI VibeAc97DispatchCreateClose(PDEVICE_OBJECT DeviceObject, PIRP Irp) {
    UNREFERENCED_PARAMETER(DeviceObject);
    Irp->IoStatus.Status = STATUS_SUCCESS;
    Irp->IoStatus.Information = 0;
    IoCompleteRequest(Irp, IO_NO_INCREMENT);
    return STATUS_SUCCESS;
}

NTSTATUS NTAPI VibeAc97DispatchDeviceControl(PDEVICE_OBJECT DeviceObject, PIRP Irp) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)DeviceObject->DeviceExtension;
    PIO_STACK_LOCATION Stack = IoGetCurrentIrpStackLocation(Irp);
    ULONG Code = Stack->Parameters.DeviceIoControl.IoControlCode;
    NTSTATUS Status = STATUS_INVALID_DEVICE_REQUEST;
    ULONG Info = 0;
    KIRQL OldIrql;

    if (!Ext->Started) {
        Irp->IoStatus.Status = STATUS_DEVICE_NOT_READY;
        Irp->IoStatus.Information = 0;
        IoCompleteRequest(Irp, IO_NO_INCREMENT);
        return STATUS_DEVICE_NOT_READY;
    }

    switch (Code) {
    case IOCTL_VIBEAC97_PLAY_BUFFER:
        IoMarkIrpPending(Irp);
        IoStartPacket(DeviceObject, Irp, NULL, NULL);
        return STATUS_PENDING;

    case IOCTL_VIBEAC97_STOP:
        KeAcquireSpinLock(&Ext->HardwareLock, &OldIrql);
        VibeAc97HwStopPcmOut(Ext);
        KeReleaseSpinLock(&Ext->HardwareLock, OldIrql);
        Status = STATUS_SUCCESS;
        break;

    case IOCTL_VIBEAC97_SET_RATE:
        if (Stack->Parameters.DeviceIoControl.InputBufferLength >= sizeof(ULONG) &&
            Irp->AssociatedIrp.SystemBuffer != NULL) {
            ULONG Rate = *(PULONG)Irp->AssociatedIrp.SystemBuffer;
            KeAcquireSpinLock(&Ext->HardwareLock, &OldIrql);
            Status = VibeAc97HwSetSampleRate(Ext, Rate);
            KeReleaseSpinLock(&Ext->HardwareLock, OldIrql);
        } else {
            Status = STATUS_BUFFER_TOO_SMALL;
        }
        break;

    case IOCTL_VIBEAC97_SET_VOLUME:
        if (Stack->Parameters.DeviceIoControl.InputBufferLength >= sizeof(ULONG) &&
            Irp->AssociatedIrp.SystemBuffer != NULL) {
            ULONG Packed = *(PULONG)Irp->AssociatedIrp.SystemBuffer;
            KeAcquireSpinLock(&Ext->HardwareLock, &OldIrql);
            VibeAc97HwSetVolume(Ext, (USHORT)(Packed & 0xFFFF), (USHORT)(Packed >> 16));
            KeReleaseSpinLock(&Ext->HardwareLock, OldIrql);
            Status = STATUS_SUCCESS;
        } else {
            Status = STATUS_BUFFER_TOO_SMALL;
        }
        break;

    case IOCTL_VIBEAC97_GET_STATUS:
        if (Stack->Parameters.DeviceIoControl.OutputBufferLength >= sizeof(VIBEAC97_STATUS) &&
            Irp->AssociatedIrp.SystemBuffer != NULL) {
            PVIBEAC97_STATUS St = (PVIBEAC97_STATUS)Irp->AssociatedIrp.SystemBuffer;
            St->SampleRate = Ext->SampleRate;
            St->CodecVendorId = ((ULONG)Ext->CodecId1 << 16) | Ext->CodecId2;
            St->GlobalStatus = NabmRead32(Ext, NABM_GLOB_STA);
            St->PcmOutStatus = NabmRead16(Ext, NABM_PCM_OUT_BASE + CH_SR);
            St->CurrentIndex = NabmRead8(Ext, NABM_PCM_OUT_BASE + CH_CIV);
            St->LastValidIndex = NabmRead8(Ext, NABM_PCM_OUT_BASE + CH_LVI);
            St->Running = Ext->Running ? 1 : 0;
            St->VraSupported = Ext->VraSupported ? 1 : 0;
            Info = sizeof(VIBEAC97_STATUS);
            Status = STATUS_SUCCESS;
        } else {
            Status = STATUS_BUFFER_TOO_SMALL;
        }
        break;

    default:
        Status = STATUS_INVALID_DEVICE_REQUEST;
        break;
    }

    Irp->IoStatus.Status = Status;
    Irp->IoStatus.Information = Info;
    IoCompleteRequest(Irp, IO_NO_INCREMENT);
    return Status;
}

NTSTATUS NTAPI VibeAc97DispatchPnP(PDEVICE_OBJECT DeviceObject, PIRP Irp) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)DeviceObject->DeviceExtension;
    PIO_STACK_LOCATION Stack = IoGetCurrentIrpStackLocation(Irp);
    NTSTATUS Status;
    UNICODE_STRING SymLink;

    switch (Stack->MinorFunction) {
    case IRP_MN_START_DEVICE:
        Status = ForwardIrpAndWait(Ext, Irp);
        if (NT_SUCCESS(Status)) {
            Status = StartDevice(Ext, Irp);
        }
        Irp->IoStatus.Status = Status;
        Irp->IoStatus.Information = 0;
        IoCompleteRequest(Irp, IO_NO_INCREMENT);
        return Status;

    case IRP_MN_QUERY_STOP_DEVICE:
    case IRP_MN_QUERY_REMOVE_DEVICE:
        Irp->IoStatus.Status = STATUS_SUCCESS;
        IoSkipCurrentIrpStackLocation(Irp);
        return IoCallDriver(Ext->LowerDevice, Irp);

    case IRP_MN_STOP_DEVICE:
        StopDevice(Ext);
        Irp->IoStatus.Status = STATUS_SUCCESS;
        IoSkipCurrentIrpStackLocation(Irp);
        return IoCallDriver(Ext->LowerDevice, Irp);

    case IRP_MN_SURPRISE_REMOVAL:
        Ext->Removed = TRUE;
        StopDevice(Ext);
        Irp->IoStatus.Status = STATUS_SUCCESS;
        IoSkipCurrentIrpStackLocation(Irp);
        return IoCallDriver(Ext->LowerDevice, Irp);

    case IRP_MN_REMOVE_DEVICE:
        Ext->Removed = TRUE;
        StopDevice(Ext);
        RtlInitUnicodeString(&SymLink, g_SymLinkName);
        IoDeleteSymbolicLink(&SymLink);
        Irp->IoStatus.Status = STATUS_SUCCESS;
        IoSkipCurrentIrpStackLocation(Irp);
        Status = IoCallDriver(Ext->LowerDevice, Irp);
        IoDetachDevice(Ext->LowerDevice);
        IoDeleteDevice(DeviceObject);
        return Status;

    default:
        IoSkipCurrentIrpStackLocation(Irp);
        return IoCallDriver(Ext->LowerDevice, Irp);
    }
}

NTSTATUS NTAPI VibeAc97DispatchPower(PDEVICE_OBJECT DeviceObject, PIRP Irp) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)DeviceObject->DeviceExtension;
    PoStartNextPowerIrp(Irp);
    IoSkipCurrentIrpStackLocation(Irp);
    return PoCallDriver(Ext->LowerDevice, Irp);
}

NTSTATUS NTAPI VibeAc97AddDevice(PDRIVER_OBJECT DriverObject, PDEVICE_OBJECT PhysicalDeviceObject) {
    UNICODE_STRING DevName;
    UNICODE_STRING SymLink;
    PDEVICE_OBJECT Fdo = NULL;
    PVIBEAC97_DEVICE_EXT Ext;
    NTSTATUS Status;

    RtlInitUnicodeString(&DevName, g_DeviceName);
    Status = IoCreateDevice(
        DriverObject,
        sizeof(VIBEAC97_DEVICE_EXT),
        &DevName,
        FILE_DEVICE_SOUND,
        FILE_DEVICE_SECURE_OPEN,
        FALSE,
        &Fdo
    );
    if (!NT_SUCCESS(Status)) {
        return Status;
    }

    Ext = (PVIBEAC97_DEVICE_EXT)Fdo->DeviceExtension;
    RtlZeroMemory(Ext, sizeof(VIBEAC97_DEVICE_EXT));
    Ext->Self = Fdo;
    Ext->PhysicalDevice = PhysicalDeviceObject;
    KeInitializeSpinLock(&Ext->HardwareLock);
    KeInitializeDpc(&Ext->IsrDpc, VibeAc97DpcForIsr, Ext);

    Ext->LowerDevice = IoAttachDeviceToDeviceStack(Fdo, PhysicalDeviceObject);
    if (Ext->LowerDevice == NULL) {
        IoDeleteDevice(Fdo);
        return STATUS_NO_SUCH_DEVICE;
    }

    RtlInitUnicodeString(&SymLink, g_SymLinkName);
    Status = IoCreateSymbolicLink(&SymLink, &DevName);
    if (!NT_SUCCESS(Status)) {
        IoDetachDevice(Ext->LowerDevice);
        IoDeleteDevice(Fdo);
        return Status;
    }

    Fdo->Flags |= DO_BUFFERED_IO | DO_POWER_PAGABLE;
    Fdo->Flags &= ~DO_DEVICE_INITIALIZING;
    return STATUS_SUCCESS;
}

VOID NTAPI VibeAc97Unload(PDRIVER_OBJECT DriverObject) {
    UNREFERENCED_PARAMETER(DriverObject);
}

NTSTATUS NTAPI DriverEntry(PDRIVER_OBJECT DriverObject, PUNICODE_STRING RegistryPath) {
    UNREFERENCED_PARAMETER(RegistryPath);

    DriverObject->DriverExtension->AddDevice = VibeAc97AddDevice;
    DriverObject->DriverUnload = VibeAc97Unload;
    DriverObject->DriverStartIo = VibeAc97StartIo;

    DriverObject->MajorFunction[IRP_MJ_CREATE] = VibeAc97DispatchCreateClose;
    DriverObject->MajorFunction[IRP_MJ_CLOSE] = VibeAc97DispatchCreateClose;
    DriverObject->MajorFunction[IRP_MJ_DEVICE_CONTROL] = VibeAc97DispatchDeviceControl;
    DriverObject->MajorFunction[IRP_MJ_PNP] = VibeAc97DispatchPnP;
    DriverObject->MajorFunction[IRP_MJ_POWER] = VibeAc97DispatchPower;

    return STATUS_SUCCESS;
}
