/*
 * vibeac97.c - PortCls WaveCyclic/Topology audio driver for the emulated
 * Intel 82801AA (ICH) AC'97 controller (PCI 8086:2415 at 00:06.0) in vibeOS.
 *
 * Matches the register contract implemented in rust/crates/vibe-dev/src/ac97.rs:
 *   BAR0 (256B I/O): Native Audio Mixer (NAM)
 *   BAR1 ( 64B I/O): Native Audio Bus Master (NABM)
 *   INTA# (IRQ 11) : shared level-triggered interrupt
 */

#include "vibeac97.h"

#define VIBEAC97_MAX_MINIPORTS 2

static const GUID g_GuidCLSID_PortWaveCyclic = {
    0xb4c90a2aL, 0x5791, 0x11d0, { 0x86, 0xf9, 0x00, 0xa0, 0xc9, 0x11, 0xb5, 0x44 }
};
static const GUID g_GuidCLSID_PortTopology = {
    0xb4c90a32L, 0x5791, 0x11d0, { 0x86, 0xf9, 0x00, 0xa0, 0xc9, 0x11, 0xb5, 0x44 }
};

/* =========================================================================
 * Low-level NAM / NABM register accessors
 * ========================================================================= */

USHORT VibeAc97NamRead16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_USHORT((PUSHORT)(Ext->NamBase + Offset));
}

VOID VibeAc97NamWrite16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, USHORT Value) {
    WRITE_PORT_USHORT((PUSHORT)(Ext->NamBase + Offset), Value);
}

UCHAR VibeAc97NabmRead8(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_UCHAR(Ext->NabmBase + Offset);
}

VOID VibeAc97NabmWrite8(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, UCHAR Value) {
    WRITE_PORT_UCHAR(Ext->NabmBase + Offset, Value);
}

USHORT VibeAc97NabmRead16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_USHORT((PUSHORT)(Ext->NabmBase + Offset));
}

VOID VibeAc97NabmWrite16(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, USHORT Value) {
    WRITE_PORT_USHORT((PUSHORT)(Ext->NabmBase + Offset), Value);
}

ULONG VibeAc97NabmRead32(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset) {
    return READ_PORT_ULONG((PULONG)(Ext->NabmBase + Offset));
}

VOID VibeAc97NabmWrite32(PVIBEAC97_DEVICE_EXT Ext, USHORT Offset, ULONG Value) {
    WRITE_PORT_ULONG((PULONG)(Ext->NabmBase + Offset), Value);
}

/* =========================================================================
 * Hardware helpers (shared with vibeac97_wave.c)
 * ========================================================================= */

VOID VibeAc97HwResetChannel(PVIBEAC97_DEVICE_EXT Ext, USHORT ChannelBase) {
    ULONG Retries;

    VibeAc97NabmWrite8(Ext, ChannelBase + CH_CR, CR_RR);
    for (Retries = 0; Retries < 1000; Retries++) {
        if ((VibeAc97NabmRead8(Ext, ChannelBase + CH_CR) & CR_RR) == 0) {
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
    VibeAc97NabmWrite32(Ext, NABM_GLOB_CNT, GlobCnt);

    /* Wait for primary codec ready (PCR) */
    GlobSta = 0;
    for (Retries = 0; Retries < 1000; Retries++) {
        GlobSta = VibeAc97NabmRead32(Ext, NABM_GLOB_STA);
        if ((GlobSta & GLOB_STA_PCR) != 0) {
            break;
        }
        KeStallExecutionProcessor(50);
    }
    if ((GlobSta & GLOB_STA_PCR) == 0) {
        return STATUS_DEVICE_NOT_READY;
    }

    /* Reset NAM mixer registers and wait for powerdown ready mask */
    VibeAc97NamWrite16(Ext, NAM_RESET, 0);
    for (Retries = 0; Retries < 1000; Retries++) {
        if ((VibeAc97NamRead16(Ext, NAM_POWERDOWN) & NAM_POWERDOWN_READY) == NAM_POWERDOWN_READY) {
            break;
        }
        KeStallExecutionProcessor(50);
    }

    Ext->CodecId1 = VibeAc97NamRead16(Ext, NAM_VENDOR_ID1);
    Ext->CodecId2 = VibeAc97NamRead16(Ext, NAM_VENDOR_ID2);

    /* Enable Variable Rate Audio (VRA) if the codec advertises it */
    ExtAudioId = VibeAc97NamRead16(Ext, NAM_EXT_AUDIO_ID);
    Ext->VraSupported = (ExtAudioId & NAM_EXT_AUDIO_VRA) != 0;
    if (Ext->VraSupported) {
        USHORT Ctrl = VibeAc97NamRead16(Ext, NAM_EXT_AUDIO_CTRL);
        VibeAc97NamWrite16(Ext, NAM_EXT_AUDIO_CTRL, (USHORT)(Ctrl | NAM_EXT_AUDIO_VRA));
    }

    Ext->SampleRate = AC97_DEFAULT_RATE;
    VibeAc97NamWrite16(Ext, NAM_FRONT_DAC_RATE, (USHORT)Ext->SampleRate);

    /* Unmute master and PCM out at 0 dB attenuation */
    Ext->MasterMuted = FALSE;
    Ext->VolumeLevelDb = 0;
    VibeAc97HwSetVolume(Ext, 0x0000, 0x0000);

    VibeAc97HwResetChannel(Ext, NABM_PCM_IN_BASE);
    VibeAc97HwResetChannel(Ext, NABM_PCM_OUT_BASE);
    VibeAc97HwResetChannel(Ext, NABM_MIC_IN_BASE);

    return STATUS_SUCCESS;
}

NTSTATUS VibeAc97HwSetSampleRate(PVIBEAC97_DEVICE_EXT Ext, ULONG RateHz) {
    USHORT Applied;

    if (RateHz < AC97_MIN_RATE || RateHz > AC97_MAX_RATE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!Ext->VraSupported && RateHz != AC97_DEFAULT_RATE) {
        return STATUS_NOT_SUPPORTED;
    }

    VibeAc97NamWrite16(Ext, NAM_FRONT_DAC_RATE, (USHORT)RateHz);
    Applied = VibeAc97NamRead16(Ext, NAM_FRONT_DAC_RATE);
    Ext->SampleRate = Applied ? (ULONG)Applied : RateHz;
    return STATUS_SUCCESS;
}

VOID VibeAc97HwSetVolume(PVIBEAC97_DEVICE_EXT Ext, USHORT MasterVol, USHORT PcmVol) {
    Ext->MasterVolume = MasterVol;
    Ext->PcmOutVolume = PcmVol;
    VibeAc97NamWrite16(Ext, NAM_MASTER_VOL, MasterVol);
    VibeAc97NamWrite16(Ext, NAM_PCM_OUT_VOL, PcmVol);
}

VOID VibeAc97HwSetMute(PVIBEAC97_DEVICE_EXT Ext, BOOLEAN Muted) {
    USHORT Master = Ext->MasterVolume;
    Ext->MasterMuted = Muted;
    if (Muted) {
        Master |= NAM_VOL_MUTE;
    } else {
        Master &= (USHORT)~NAM_VOL_MUTE;
    }
    VibeAc97HwSetVolume(Ext, Master, Ext->PcmOutVolume);
}

VOID VibeAc97HwStartCyclicPcmOut(
    PVIBEAC97_DEVICE_EXT Ext,
    ULONG BufferPhysLow,
    ULONG BufferBytes,
    ULONG EntryCount
) {
    ULONG i;
    ULONG PeriodBytes;
    ULONG Samples;

    if (Ext->BdlVirt == NULL || EntryCount == 0 || EntryCount > AC97_BDL_ENTRIES) {
        return;
    }

    /* Align total and per-entry lengths to 4-byte 16-bit stereo frames (ac97.rs) */
    PeriodBytes = (BufferBytes / EntryCount) & ~3u;
    if (PeriodBytes == 0) {
        return;
    }
    Samples = PeriodBytes / 2u;
    if (Samples > 0xFFFFu) {
        Samples = 0xFFFFu;
    }

    RtlZeroMemory(Ext->BdlVirt, AC97_BDL_BYTES);
    for (i = 0; i < EntryCount; i++) {
        Ext->BdlVirt[i].Addr = BufferPhysLow + (i * PeriodBytes);
        Ext->BdlVirt[i].Samples = (USHORT)Samples;
        Ext->BdlVirt[i].Flags = AC97_BDL_IOC | AC97_BDL_BUP;
    }

    VibeAc97HwResetChannel(Ext, NABM_PCM_OUT_BASE);
    VibeAc97NabmWrite32(Ext, NABM_PCM_OUT_BASE + CH_BDBAR, Ext->BdlPhys.LowPart);
    VibeAc97NabmWrite8(Ext, NABM_PCM_OUT_BASE + CH_LVI, (UCHAR)(EntryCount - 1u));
    VibeAc97NabmWrite16(Ext, NABM_PCM_OUT_BASE + CH_SR, SR_W1C_MASK);
    VibeAc97NabmWrite8(
        Ext,
        NABM_PCM_OUT_BASE + CH_CR,
        CR_RPBM | CR_IOCE | CR_LVBIE | CR_FEIE
    );
    Ext->Running = TRUE;
}

VOID VibeAc97HwStopPcmOut(PVIBEAC97_DEVICE_EXT Ext) {
    VibeAc97NabmWrite8(Ext, NABM_PCM_OUT_BASE + CH_CR, 0);
    VibeAc97NabmWrite16(Ext, NABM_PCM_OUT_BASE + CH_SR, SR_W1C_MASK);
    Ext->Running = FALSE;
}

/* =========================================================================
 * BDL allocation
 * ========================================================================= */

static NTSTATUS AllocateBdlMemory(PVIBEAC97_DEVICE_EXT Ext) {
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
    return STATUS_SUCCESS;
}

static VOID FreeBdlMemory(PVIBEAC97_DEVICE_EXT Ext) {
    if (Ext->BdlVirt != NULL) {
        MmFreeContiguousMemorySpecifyCache(Ext->BdlVirt, AC97_BDL_BYTES, MmCached);
        Ext->BdlVirt = NULL;
    }
}

/* =========================================================================
 * Interrupt service routine (via PortCls IInterruptSync) and DPC
 * ========================================================================= */

NTSTATUS NTAPI VibeAc97InterruptSyncRoutine(
    PINTERRUPTSYNC InterruptSync,
    PVOID DynamicContext
) {
    PVIBEAC97_DEVICE_EXT Ext = (PVIBEAC97_DEVICE_EXT)DynamicContext;
    ULONG GlobSta;
    USHORT Sr;
    BOOLEAN Handled = FALSE;

    UNREFERENCED_PARAMETER(InterruptSync);

    if (Ext == NULL || Ext->NabmBase == NULL) {
        return STATUS_UNSUCCESSFUL;
    }

    GlobSta = VibeAc97NabmRead32(Ext, NABM_GLOB_STA);
    if ((GlobSta & GLOB_STA_POINT) != 0) {
        Sr = VibeAc97NabmRead16(Ext, NABM_PCM_OUT_BASE + CH_SR);
        Ext->LastPcmOutStatus = Sr;
        VibeAc97NabmWrite16(Ext, NABM_PCM_OUT_BASE + CH_SR, (USHORT)(Sr & SR_W1C_MASK));
        Handled = TRUE;
    }
    if ((GlobSta & GLOB_STA_PIINT) != 0) {
        Sr = VibeAc97NabmRead16(Ext, NABM_PCM_IN_BASE + CH_SR);
        VibeAc97NabmWrite16(Ext, NABM_PCM_IN_BASE + CH_SR, (USHORT)(Sr & SR_W1C_MASK));
        Handled = TRUE;
    }
    if ((GlobSta & GLOB_STA_MCINT) != 0) {
        Sr = VibeAc97NabmRead16(Ext, NABM_MIC_IN_BASE + CH_SR);
        VibeAc97NabmWrite16(Ext, NABM_MIC_IN_BASE + CH_SR, (USHORT)(Sr & SR_W1C_MASK));
        Handled = TRUE;
    }

    if (Handled) {
        Ext->IrqCount++;
        KeInsertQueueDpc(&Ext->IsrDpc, NULL, NULL);
        return STATUS_SUCCESS;
    }
    return STATUS_UNSUCCESSFUL;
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

    VibeAc97WaveNotifyDpc(Ext);
}

/* =========================================================================
 * PortCls StartDevice / AddDevice / DriverEntry
 * ========================================================================= */

NTSTATUS NTAPI VibeAc97StartDevice(
    PDEVICE_OBJECT DeviceObject,
    PIRP Irp,
    PRESOURCELIST ResourceList
) {
    PVIBEAC97_DEVICE_EXT Ext;
    PCM_PARTIAL_RESOURCE_DESCRIPTOR PortNam;
    PCM_PARTIAL_RESOURCE_DESCRIPTOR PortNabm;
    PMINIPORTWAVECYCLIC WaveMiniport = NULL;
    PMINIPORTTOPOLOGY TopoMiniport = NULL;
    PPORT PortWaveObj = NULL;
    PPORT PortTopoObj = NULL;
    NTSTATUS Status;

    if (ResourceList == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    PortNam = ResourceList->lpVtbl->FindTranslatedEntry(ResourceList, CmResourceTypePort, 0);
    PortNabm = ResourceList->lpVtbl->FindTranslatedEntry(ResourceList, CmResourceTypePort, 1);
    if (PortNam == NULL || PortNabm == NULL) {
        return STATUS_DEVICE_CONFIGURATION_ERROR;
    }

    Ext = (PVIBEAC97_DEVICE_EXT)ExAllocatePoolWithTag(
        NonPagedPool,
        sizeof(VIBEAC97_DEVICE_EXT),
        VIBEAC97_POOL_TAG
    );
    if (Ext == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    RtlZeroMemory(Ext, sizeof(VIBEAC97_DEVICE_EXT));

    Ext->Self = DeviceObject;
    Ext->NamBase = (PUCHAR)(ULONG_PTR)PortNam->u.Port.Start.QuadPart;
    Ext->NamLength = PortNam->u.Port.Length;
    Ext->NabmBase = (PUCHAR)(ULONG_PTR)PortNabm->u.Port.Start.QuadPart;
    Ext->NabmLength = PortNabm->u.Port.Length;
    KeInitializeSpinLock(&Ext->HardwareLock);
    KeInitializeDpc(&Ext->IsrDpc, VibeAc97DpcForIsr, Ext);

    Status = AllocateBdlMemory(Ext);
    if (!NT_SUCCESS(Status)) {
        ExFreePoolWithTag(Ext, VIBEAC97_POOL_TAG);
        return Status;
    }

    Status = VibeAc97HwInitCodec(Ext);
    if (!NT_SUCCESS(Status)) {
        FreeBdlMemory(Ext);
        ExFreePoolWithTag(Ext, VIBEAC97_POOL_TAG);
        return Status;
    }

    /* Connect shared PCI interrupt via PortCls IInterruptSync */
    if (ResourceList->lpVtbl->NumberOfEntriesOfType(ResourceList, CmResourceTypeInterrupt) > 0) {
        Status = PcNewInterruptSync(
            &Ext->InterruptSync,
            NULL,
            ResourceList,
            0,
            InterruptSyncModeNormal
        );
        if (NT_SUCCESS(Status)) {
            Ext->InterruptSync->lpVtbl->RegisterServiceRoutine(
                Ext->InterruptSync,
                VibeAc97InterruptSyncRoutine,
                Ext,
                TRUE
            );
            Status = Ext->InterruptSync->lpVtbl->Connect(Ext->InterruptSync);
        }
        if (!NT_SUCCESS(Status)) {
            if (Ext->InterruptSync != NULL) {
                Ext->InterruptSync->lpVtbl->Release(Ext->InterruptSync);
                Ext->InterruptSync = NULL;
            }
            FreeBdlMemory(Ext);
            ExFreePoolWithTag(Ext, VIBEAC97_POOL_TAG);
            return Status;
        }
    }

    /* Create and register WaveCyclic subdevice */
    Status = PcNewPort(&PortWaveObj, &g_GuidCLSID_PortWaveCyclic);
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }
    Ext->PortWave = (PPORTWAVECYCLIC)PortWaveObj;

    Status = VibeAc97CreateWaveMiniport(Ext, &WaveMiniport);
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    Status = Ext->PortWave->lpVtbl->Init(
        Ext->PortWave,
        DeviceObject,
        Irp,
        (PUNKNOWN)WaveMiniport,
        NULL,
        ResourceList
    );
    WaveMiniport->lpVtbl->Release(WaveMiniport);
    WaveMiniport = NULL;
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    Status = PcRegisterSubdevice(DeviceObject, L"Wave", (PUNKNOWN)Ext->PortWave);
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    /* Create and register Topology subdevice (master volume/mute + speaker pin) */
    Status = PcNewPort(&PortTopoObj, &g_GuidCLSID_PortTopology);
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }
    Ext->PortTopo = (PPORTTOPOLOGY)PortTopoObj;

    Status = VibeAc97CreateTopoMiniport(Ext, &TopoMiniport);
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    Status = Ext->PortTopo->lpVtbl->Init(
        Ext->PortTopo,
        DeviceObject,
        Irp,
        (PUNKNOWN)TopoMiniport,
        NULL,
        ResourceList
    );
    TopoMiniport->lpVtbl->Release(TopoMiniport);
    TopoMiniport = NULL;
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    Status = PcRegisterSubdevice(DeviceObject, L"Topology", (PUNKNOWN)Ext->PortTopo);
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    /* Connect WaveCyclic render bridge out (pin 1) -> Topology wave in (pin 0) */
    Status = PcRegisterPhysicalConnection(
        DeviceObject,
        (PUNKNOWN)Ext->PortWave,
        WAVE_PIN_RENDER_BRIDGE,
        (PUNKNOWN)Ext->PortTopo,
        TOPO_PIN_WAVE_IN
    );
    if (!NT_SUCCESS(Status)) {
        goto CleanupError;
    }

    Ext->Started = TRUE;
    return STATUS_SUCCESS;

CleanupError:
    if (WaveMiniport != NULL) {
        WaveMiniport->lpVtbl->Release(WaveMiniport);
    }
    if (TopoMiniport != NULL) {
        TopoMiniport->lpVtbl->Release(TopoMiniport);
    }
    if (Ext->PortTopo != NULL) {
        Ext->PortTopo->lpVtbl->Release(Ext->PortTopo);
        Ext->PortTopo = NULL;
    }
    if (Ext->PortWave != NULL) {
        Ext->PortWave->lpVtbl->Release(Ext->PortWave);
        Ext->PortWave = NULL;
    }
    if (Ext->InterruptSync != NULL) {
        Ext->InterruptSync->lpVtbl->Disconnect(Ext->InterruptSync);
        Ext->InterruptSync->lpVtbl->Release(Ext->InterruptSync);
        Ext->InterruptSync = NULL;
    }
    FreeBdlMemory(Ext);
    ExFreePoolWithTag(Ext, VIBEAC97_POOL_TAG);
    return Status;
}

NTSTATUS NTAPI VibeAc97AddDevice(
    PDRIVER_OBJECT DriverObject,
    PDEVICE_OBJECT PhysicalDeviceObject
) {
    return PcAddAdapterDevice(
        DriverObject,
        PhysicalDeviceObject,
        VibeAc97StartDevice,
        VIBEAC97_MAX_MINIPORTS,
        PORT_CLASS_DEVICE_EXTENSION_SIZE
    );
}

NTSTATUS NTAPI DriverEntry(
    PDRIVER_OBJECT DriverObject,
    PUNICODE_STRING RegistryPath
) {
    return PcInitializeAdapterDriver(
        DriverObject,
        RegistryPath,
        VibeAc97AddDevice
    );
}
