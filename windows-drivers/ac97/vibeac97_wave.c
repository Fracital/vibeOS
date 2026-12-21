/*
 * vibeac97_wave.c - Pure C PortCls WaveCyclic + Topology miniports for the
 * emulated Intel 82801AA (ICH) AC'97 controller (PCI 8086:2415 at 00:06.0).
 *
 * Exposes:
 *   - WaveCyclic render filter (pin 0 sink stream, pin 1 analog bridge out)
 *     supporting 16-bit PCM mono/stereo at 8000-48000 Hz over a 32-entry
 *     cyclic BDL DMA ring aligned to 4-byte frames to match ac97.rs.
 *   - Topology filter (pin 0 wave bridge in, pin 1 speaker out) with
 *     KSNODETYPE_VOLUME (KSPROPERTY_AUDIO_VOLUMELEVEL) and KSNODETYPE_MUTE
 *     (KSPROPERTY_AUDIO_MUTE) mapped to NAM_MASTER_VOL.
 *
 * Linked cleanly with -nostdlib against portcls.sys (via portcls.def).
 */

#include "vibeac97.h"

#define MAX_BDL_SEGMENTS AC97_BDL_ENTRIES

/* =========================================================================
 * Static GUID instances (no external ksguid.lib needed)
 * ========================================================================= */

/* Wrap flat STATIC_KS* 11-arg tuples into properly braced GUID initializers */
#define VIBE_GUID_INNER(a,b,c,d,e,f,g,h,i,j,k) { (a), (b), (c), { (d), (e), (f), (g), (h), (i), (j), (k) } }
#define VIBE_GUID(x) VIBE_GUID_INNER(x)

static const GUID g_GuidKSCATEGORY_AUDIO = VIBE_GUID(STATIC_KSCATEGORY_AUDIO);

static const GUID g_GuidKSDATAFORMAT_TYPE_AUDIO = VIBE_GUID(STATIC_KSDATAFORMAT_TYPE_AUDIO);
static const GUID g_GuidKSDATAFORMAT_SUBTYPE_PCM = VIBE_GUID(STATIC_KSDATAFORMAT_SUBTYPE_PCM);
static const GUID g_GuidKSDATAFORMAT_SPECIFIER_WAVEFORMATEX = VIBE_GUID(STATIC_KSDATAFORMAT_SPECIFIER_WAVEFORMATEX);

static const GUID g_GuidKSNODETYPE_DAC = VIBE_GUID(STATIC_KSNODETYPE_DAC);
static const GUID g_GuidKSNODETYPE_VOLUME = VIBE_GUID(STATIC_KSNODETYPE_VOLUME);
static const GUID g_GuidKSNODETYPE_MUTE = VIBE_GUID(STATIC_KSNODETYPE_MUTE);
static const GUID g_GuidKSNODETYPE_SPEAKER = VIBE_GUID(STATIC_KSNODETYPE_SPEAKER);
static const GUID g_GuidKSNODETYPE_ANALOG_CONNECTOR = VIBE_GUID(STATIC_KSNODETYPE_ANALOG_CONNECTOR);

static const GUID g_GuidKSPROPSETID_Audio = VIBE_GUID(STATIC_KSPROPSETID_Audio);

static const GUID g_GuidIID_IUnknown = {
    0x00000000L, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID g_GuidIID_IMiniport = {
    0xb4c90a24L, 0x5791, 0x11d0, { 0x86, 0xf9, 0x00, 0xa0, 0xc9, 0x11, 0xb5, 0x44 }
};
static const GUID g_GuidIID_IMiniportWaveCyclic = {
    0xb4c90a27L, 0x5791, 0x11d0, { 0x86, 0xf9, 0x00, 0xa0, 0xc9, 0x11, 0xb5, 0x44 }
};
static const GUID g_GuidIID_IMiniportWaveCyclicStream = {
    0xb4c90a28L, 0x5791, 0x11d0, { 0x86, 0xf9, 0x00, 0xa0, 0xc9, 0x11, 0xb5, 0x44 }
};
static const GUID g_GuidIID_IMiniportTopology = {
    0xb4c90a31L, 0x5791, 0x11d0, { 0x86, 0xf9, 0x00, 0xa0, 0xc9, 0x11, 0xb5, 0x44 }
};

/* =========================================================================
 * COM object structs
 * ========================================================================= */

typedef struct _VIBEAC97_WAVE_MINIPORT {
    IMiniportWaveCyclic Interface;
    LONG RefCount;
    PVIBEAC97_DEVICE_EXT Adapter;
    PPORTWAVECYCLIC Port;
    PDMACHANNEL DmaChannel;
    PSERVICEGROUP ServiceGroup;
} VIBEAC97_WAVE_MINIPORT, *PVIBEAC97_WAVE_MINIPORT;

struct _VIBEAC97_WAVE_STREAM {
    IMiniportWaveCyclicStream Interface;
    LONG RefCount;
    PVIBEAC97_WAVE_MINIPORT Miniport;
    PVIBEAC97_DEVICE_EXT Adapter;
    KSSTATE State;
    ULONG SampleRate;
    USHORT Channels;
    USHORT BitsPerSample;
    ULONG BlockAlign;
    ULONG ByteRate;
    ULONG NotificationIntervalMs;
    ULONG DmaBufferSize;
    ULONG PeriodBytes;
    ULONG BdlCount;
    ULONG LastPosition;
};

typedef struct _VIBEAC97_TOPO_MINIPORT {
    IMiniportTopology Interface;
    LONG RefCount;
    PVIBEAC97_DEVICE_EXT Adapter;
    PPORTTOPOLOGY Port;
} VIBEAC97_TOPO_MINIPORT, *PVIBEAC97_TOPO_MINIPORT;

static __inline BOOLEAN VibeAc97IsEqualGuid(const GUID *a, const GUID *b) {
    return RtlCompareMemory(a, b, sizeof(GUID)) == sizeof(GUID);
}

/* =========================================================================
 * Format validation helpers
 * ========================================================================= */

static BOOLEAN ValidatePcmFormat(
    PKSDATAFORMAT DataFormat,
    PULONG OutRate,
    PUSHORT OutChannels,
    PUSHORT OutBits
) {
    PKSDATAFORMAT_WAVEFORMATEX WfxFmt;
    WAVEFORMATEX *Wfx;

    if (DataFormat == NULL || DataFormat->FormatSize < sizeof(KSDATAFORMAT_WAVEFORMATEX)) {
        return FALSE;
    }
    if (!VibeAc97IsEqualGuid(&DataFormat->MajorFormat, &g_GuidKSDATAFORMAT_TYPE_AUDIO) ||
        !VibeAc97IsEqualGuid(&DataFormat->SubFormat, &g_GuidKSDATAFORMAT_SUBTYPE_PCM) ||
        !VibeAc97IsEqualGuid(&DataFormat->Specifier, &g_GuidKSDATAFORMAT_SPECIFIER_WAVEFORMATEX)) {
        return FALSE;
    }

    WfxFmt = (PKSDATAFORMAT_WAVEFORMATEX)DataFormat;
    Wfx = &WfxFmt->WaveFormatEx;

    if (Wfx->wFormatTag != WAVE_FORMAT_PCM) {
        return FALSE;
    }
    if (Wfx->nChannels < 1 || Wfx->nChannels > 2) {
        return FALSE;
    }
    if (Wfx->wBitsPerSample != 16) {
        return FALSE;
    }
    if (Wfx->nSamplesPerSec < AC97_MIN_RATE || Wfx->nSamplesPerSec > AC97_MAX_RATE) {
        return FALSE;
    }

    if (OutRate != NULL) *OutRate = Wfx->nSamplesPerSec;
    if (OutChannels != NULL) *OutChannels = Wfx->nChannels;
    if (OutBits != NULL) *OutBits = Wfx->wBitsPerSample;
    return TRUE;
}

/* =========================================================================
 * Static filter descriptors (WaveCyclic)
 * ========================================================================= */

static KSDATARANGE_AUDIO g_WavePinDataRangesStream[] = {
    {
        {
            .FormatSize = sizeof(KSDATARANGE_AUDIO),
            .Flags = 0,
            .SampleSize = 0,
            .Reserved = 0,
            .MajorFormat = VIBE_GUID(STATIC_KSDATAFORMAT_TYPE_AUDIO),
            .SubFormat = VIBE_GUID(STATIC_KSDATAFORMAT_SUBTYPE_PCM),
            .Specifier = VIBE_GUID(STATIC_KSDATAFORMAT_SPECIFIER_WAVEFORMATEX)
        },
        2,              /* MaximumChannels */
        16,             /* MinimumBitsPerSample */
        16,             /* MaximumBitsPerSample */
        AC97_MIN_RATE,  /* MinimumSampleFrequency */
        AC97_MAX_RATE   /* MaximumSampleFrequency */
    }
};

static PKSDATARANGE g_WavePinDataRangePointersStream[] = {
    (PKSDATARANGE)&g_WavePinDataRangesStream[0]
};

static KSDATARANGE g_WavePinDataRangesBridge[] = {
    {
        .FormatSize = sizeof(KSDATARANGE),
        .Flags = 0,
        .SampleSize = 0,
        .Reserved = 0,
        .MajorFormat = VIBE_GUID(STATIC_KSDATAFORMAT_TYPE_AUDIO),
        .SubFormat = VIBE_GUID(STATIC_KSDATAFORMAT_SUBTYPE_ANALOG),
        .Specifier = VIBE_GUID(STATIC_KSDATAFORMAT_SPECIFIER_NONE)
    }
};

static PKSDATARANGE g_WavePinDataRangePointersBridge[] = {
    &g_WavePinDataRangesBridge[0]
};

static PCPIN_DESCRIPTOR g_WavePins[] = {
    /* Pin 0: Render stream sink */
    {
        1, /* MaxGlobalInstanceCount */
        1, /* MaxFilterInstanceCount */
        0, /* MinFilterInstanceCount */
        NULL,
        {
            0,
            NULL,
            0,
            NULL,
            SIZEOF_ARRAY(g_WavePinDataRangePointersStream),
            g_WavePinDataRangePointersStream,
            KSPIN_DATAFLOW_IN,
            KSPIN_COMMUNICATION_SINK,
            &g_GuidKSCATEGORY_AUDIO,
            NULL,
            0
        }
    },
    /* Pin 1: Analog bridge out to Topology filter */
    {
        0,
        0,
        0,
        NULL,
        {
            0,
            NULL,
            0,
            NULL,
            SIZEOF_ARRAY(g_WavePinDataRangePointersBridge),
            g_WavePinDataRangePointersBridge,
            KSPIN_DATAFLOW_OUT,
            KSPIN_COMMUNICATION_NONE,
            &g_GuidKSNODETYPE_ANALOG_CONNECTOR,
            NULL,
            0
        }
    }
};

static PCNODE_DESCRIPTOR g_WaveNodes[] = {
    {
        0,
        NULL,
        &g_GuidKSNODETYPE_DAC,
        NULL
    }
};

static PCCONNECTION_DESCRIPTOR g_WaveConnections[] = {
    { PCFILTER_NODE, WAVE_PIN_RENDER_STREAM, 0, 1 },
    { 0, 0, PCFILTER_NODE, WAVE_PIN_RENDER_BRIDGE }
};

static GUID g_WaveCategories[] = {
    VIBE_GUID(STATIC_KSCATEGORY_AUDIO),
    VIBE_GUID(STATIC_KSCATEGORY_RENDER)
};

static PCFILTER_DESCRIPTOR g_WaveFilterDescriptor = {
    0,
    NULL,
    sizeof(PCPIN_DESCRIPTOR),
    SIZEOF_ARRAY(g_WavePins),
    g_WavePins,
    sizeof(PCNODE_DESCRIPTOR),
    SIZEOF_ARRAY(g_WaveNodes),
    g_WaveNodes,
    SIZEOF_ARRAY(g_WaveConnections),
    g_WaveConnections,
    SIZEOF_ARRAY(g_WaveCategories),
    g_WaveCategories
};

/* =========================================================================
 * IMiniportWaveCyclicStream implementation
 * ========================================================================= */

static NTSTATUS NTAPI WaveStream_QueryInterface(
    IMiniportWaveCyclicStream *This,
    REFIID InterfaceId,
    PVOID *Interface
) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    if (Interface == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *Interface = NULL;

    if (VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IUnknown) ||
        VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IMiniportWaveCyclicStream)) {
        *Interface = Self;
        InterlockedIncrement(&Self->RefCount);
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_PARAMETER;
}

static ULONG NTAPI WaveStream_AddRef(IMiniportWaveCyclicStream *This) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    return (ULONG)InterlockedIncrement(&Self->RefCount);
}

static ULONG NTAPI WaveStream_Release(IMiniportWaveCyclicStream *This) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    LONG Ref = InterlockedDecrement(&Self->RefCount);
    if (Ref == 0) {
        KIRQL OldIrql;
        KeAcquireSpinLock(&Self->Adapter->HardwareLock, &OldIrql);
        if (Self->Adapter->ActiveStream == Self) {
            VibeAc97HwStopPcmOut(Self->Adapter);
            Self->Adapter->ActiveStream = NULL;
        }
        KeReleaseSpinLock(&Self->Adapter->HardwareLock, OldIrql);
        if (Self->Miniport != NULL) {
            Self->Miniport->Interface.lpVtbl->Release(&Self->Miniport->Interface);
        }
        ExFreePoolWithTag(Self, VIBEAC97_POOL_TAG);
    }
    return (ULONG)Ref;
}

static NTSTATUS NTAPI WaveStream_SetFormat(
    IMiniportWaveCyclicStream *This,
    PKSDATAFORMAT DataFormat
) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    ULONG Rate = 0;
    USHORT Channels = 0;
    USHORT Bits = 0;
    KIRQL OldIrql;
    NTSTATUS Status;

    if (!ValidatePcmFormat(DataFormat, &Rate, &Channels, &Bits)) {
        return STATUS_INVALID_PARAMETER;
    }

    KeAcquireSpinLock(&Self->Adapter->HardwareLock, &OldIrql);
    Status = VibeAc97HwSetSampleRate(Self->Adapter, Rate);
    if (NT_SUCCESS(Status)) {
        Self->SampleRate = Self->Adapter->SampleRate;
        Self->Channels = Channels;
        Self->BitsPerSample = Bits;
        Self->BlockAlign = (ULONG)Channels * ((ULONG)Bits / 8u);
        Self->ByteRate = Self->SampleRate * Self->BlockAlign;
    }
    KeReleaseSpinLock(&Self->Adapter->HardwareLock, OldIrql);
    return Status;
}

static ULONG NTAPI WaveStream_SetNotificationFreq(
    IMiniportWaveCyclicStream *This,
    ULONG Interval,
    PULONG FrameSize
) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    ULONG BytesPerPeriod;

    if (Interval < 1) {
        Interval = 1;
    } else if (Interval > 100) {
        Interval = 100;
    }
    Self->NotificationIntervalMs = Interval;

    /* Align frame size to 4-byte 16-bit stereo boundary (matches ac97.rs) */
    BytesPerPeriod = (Self->ByteRate * Interval) / 1000u;
    if (BytesPerPeriod < 4u) {
        BytesPerPeriod = 4u;
    }
    BytesPerPeriod &= ~3u;

    if (FrameSize != NULL) {
        *FrameSize = BytesPerPeriod;
    }
    return Interval;
}

static NTSTATUS NTAPI WaveStream_SetState(
    IMiniportWaveCyclicStream *This,
    KSSTATE State
) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    PVIBEAC97_DEVICE_EXT Adapter = Self->Adapter;
    PDMACHANNEL Dma = Self->Miniport->DmaChannel;
    KIRQL OldIrql;

    KeAcquireSpinLock(&Adapter->HardwareLock, &OldIrql);
    Self->State = State;

    switch (State) {
    case KSSTATE_RUN: {
        PHYSICAL_ADDRESS Phys;
        ULONG BufSize;
        ULONG EntryCount;
        ULONG PeriodBytes;

        if (Dma == NULL) {
            KeReleaseSpinLock(&Adapter->HardwareLock, OldIrql);
            return STATUS_DEVICE_NOT_READY;
        }
        Phys = Dma->lpVtbl->PhysicalAddress(Dma);
        BufSize = Dma->lpVtbl->BufferSize(Dma);
        BufSize &= ~3u;
        if (BufSize < 4u) {
            BufSize = AC97_DMA_BUFFER_BYTES;
        }
        EntryCount = MAX_BDL_SEGMENTS;
        PeriodBytes = (BufSize / EntryCount) & ~3u;
        if (PeriodBytes < 4u) {
            EntryCount = 1;
            PeriodBytes = BufSize;
        }

        Self->DmaBufferSize = PeriodBytes * EntryCount;
        Self->PeriodBytes = PeriodBytes;
        Self->BdlCount = EntryCount;
        VibeAc97HwStartCyclicPcmOut(Adapter, Phys.LowPart, Self->DmaBufferSize, EntryCount);
        break;
    }

    case KSSTATE_PAUSE:
    case KSSTATE_ACQUIRE:
        VibeAc97HwStopPcmOut(Adapter);
        break;

    case KSSTATE_STOP:
    default:
        VibeAc97HwStopPcmOut(Adapter);
        Self->LastPosition = 0;
        break;
    }

    KeReleaseSpinLock(&Adapter->HardwareLock, OldIrql);
    return STATUS_SUCCESS;
}

static NTSTATUS NTAPI WaveStream_GetPosition(
    IMiniportWaveCyclicStream *This,
    PULONG Position
) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    PVIBEAC97_DEVICE_EXT Adapter = Self->Adapter;
    UCHAR Civ;
    USHORT Picb;
    ULONG Offset;
    ULONG RemainingBytes;

    if (Position == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    if (!Adapter->Running || Self->PeriodBytes == 0 || Self->BdlCount == 0) {
        *Position = Self->LastPosition;
        return STATUS_SUCCESS;
    }

    Civ = VibeAc97NabmRead8(Adapter, NABM_PCM_OUT_BASE + CH_CIV);
    Picb = VibeAc97NabmRead16(Adapter, NABM_PCM_OUT_BASE + CH_PICB);
    if (Civ >= Self->BdlCount) {
        Civ = 0;
    }

    RemainingBytes = (ULONG)Picb * 2u;
    if (RemainingBytes > Self->PeriodBytes) {
        RemainingBytes = Self->PeriodBytes;
    }
    Offset = (ULONG)Civ * Self->PeriodBytes + (Self->PeriodBytes - RemainingBytes);
    if (Self->DmaBufferSize > 0 && Offset >= Self->DmaBufferSize) {
        Offset = 0;
    }

    Self->LastPosition = Offset;
    *Position = Offset;
    return STATUS_SUCCESS;
}

static NTSTATUS NTAPI WaveStream_NormalizePhysicalPosition(
    IMiniportWaveCyclicStream *This,
    PLONGLONG PhysicalPosition
) {
    PVIBEAC97_WAVE_STREAM Self = (PVIBEAC97_WAVE_STREAM)This;
    ULONG ByteRate;

    if (PhysicalPosition == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    ByteRate = Self->ByteRate ? Self->ByteRate : (AC97_DEFAULT_RATE * 4u);
    /* Convert bytes to 100-ns units without 64-bit CRT division helpers */
    if (*PhysicalPosition >= 0 && *PhysicalPosition < 0x7FFFFFFFLL) {
        ULONG Bytes = (ULONG)(*PhysicalPosition);
        ULONG Seconds = Bytes / ByteRate;
        ULONG Remainder = Bytes % ByteRate;
        ULONGLONG Units = (ULONGLONG)Seconds * _100NS_UNITS_PER_SECOND;
        Units += (ULONGLONG)((Remainder * 1000u) / (ByteRate / 1000u ? ByteRate / 1000u : 1u)) * 10u;
        *PhysicalPosition = (LONGLONG)Units;
    }
    return STATUS_SUCCESS;
}

static void NTAPI WaveStream_Silence(
    IMiniportWaveCyclicStream *This,
    PVOID Buffer,
    ULONG ByteCount
) {
    UNREFERENCED_PARAMETER(This);
    if (Buffer != NULL && ByteCount > 0) {
        RtlZeroMemory(Buffer, ByteCount);
    }
}

static IMiniportWaveCyclicStreamVtbl g_WaveStreamVtbl = {
    WaveStream_QueryInterface,
    WaveStream_AddRef,
    WaveStream_Release,
    WaveStream_SetFormat,
    WaveStream_SetNotificationFreq,
    WaveStream_SetState,
    WaveStream_GetPosition,
    WaveStream_NormalizePhysicalPosition,
    WaveStream_Silence
};

/* =========================================================================
 * IMiniportWaveCyclic implementation
 * ========================================================================= */

static NTSTATUS NTAPI WaveMiniport_QueryInterface(
    IMiniportWaveCyclic *This,
    REFIID InterfaceId,
    PVOID *Interface
) {
    PVIBEAC97_WAVE_MINIPORT Self = (PVIBEAC97_WAVE_MINIPORT)This;
    if (Interface == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *Interface = NULL;

    if (VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IUnknown) ||
        VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IMiniport) ||
        VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IMiniportWaveCyclic)) {
        *Interface = Self;
        InterlockedIncrement(&Self->RefCount);
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_PARAMETER;
}

static ULONG NTAPI WaveMiniport_AddRef(IMiniportWaveCyclic *This) {
    PVIBEAC97_WAVE_MINIPORT Self = (PVIBEAC97_WAVE_MINIPORT)This;
    return (ULONG)InterlockedIncrement(&Self->RefCount);
}

static ULONG NTAPI WaveMiniport_Release(IMiniportWaveCyclic *This) {
    PVIBEAC97_WAVE_MINIPORT Self = (PVIBEAC97_WAVE_MINIPORT)This;
    LONG Ref = InterlockedDecrement(&Self->RefCount);
    if (Ref == 0) {
        if (Self->DmaChannel != NULL) {
            Self->DmaChannel->lpVtbl->Release(Self->DmaChannel);
            Self->DmaChannel = NULL;
        }
        if (Self->ServiceGroup != NULL) {
            Self->ServiceGroup->lpVtbl->Release(Self->ServiceGroup);
            Self->ServiceGroup = NULL;
        }
        if (Self->Port != NULL) {
            Self->Port->lpVtbl->Release(Self->Port);
            Self->Port = NULL;
        }
        ExFreePoolWithTag(Self, VIBEAC97_POOL_TAG);
    }
    return (ULONG)Ref;
}

static NTSTATUS NTAPI WaveMiniport_GetDescription(
    IMiniportWaveCyclic *This,
    PPCFILTER_DESCRIPTOR *Description
) {
    UNREFERENCED_PARAMETER(This);
    if (Description == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *Description = &g_WaveFilterDescriptor;
    return STATUS_SUCCESS;
}

static NTSTATUS NTAPI WaveMiniport_DataRangeIntersection(
    IMiniportWaveCyclic *This,
    ULONG PinId,
    PKSDATARANGE DataRange,
    PKSDATARANGE MatchingDataRange,
    ULONG OutputBufferLength,
    PVOID ResultantFormat,
    PULONG ResultantFormatLength
) {
    PKSDATARANGE_AUDIO AudioRange;
    PKSDATAFORMAT_WAVEFORMATEX OutFmt;
    ULONG Rate;
    USHORT Channels;

    UNREFERENCED_PARAMETER(This);
    UNREFERENCED_PARAMETER(MatchingDataRange);

    if (PinId != WAVE_PIN_RENDER_STREAM || ResultantFormatLength == NULL) {
        return STATUS_NO_MATCH;
    }

    if (!VibeAc97IsEqualGuid(&DataRange->MajorFormat, &g_GuidKSDATAFORMAT_TYPE_AUDIO)) {
        return STATUS_NO_MATCH;
    }

    *ResultantFormatLength = sizeof(KSDATAFORMAT_WAVEFORMATEX);
    if (OutputBufferLength == 0) {
        return STATUS_BUFFER_OVERFLOW;
    }
    if (OutputBufferLength < sizeof(KSDATAFORMAT_WAVEFORMATEX) || ResultantFormat == NULL) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    Rate = AC97_DEFAULT_RATE;
    Channels = 2;
    if (DataRange->FormatSize >= sizeof(KSDATARANGE_AUDIO)) {
        AudioRange = (PKSDATARANGE_AUDIO)DataRange;
        if (AudioRange->MaximumBitsPerSample < 16 || AudioRange->MinimumBitsPerSample > 16) {
            return STATUS_NO_MATCH;
        }
        if (AudioRange->MaximumSampleFrequency < AC97_MIN_RATE ||
            AudioRange->MinimumSampleFrequency > AC97_MAX_RATE) {
            return STATUS_NO_MATCH;
        }
        if (AudioRange->MaximumSampleFrequency < Rate) {
            Rate = AudioRange->MaximumSampleFrequency;
        }
        if (AudioRange->MinimumSampleFrequency > Rate) {
            Rate = AudioRange->MinimumSampleFrequency;
        }
        if (AudioRange->MaximumChannels < Channels) {
            Channels = 1;
        }
    }

    OutFmt = (PKSDATAFORMAT_WAVEFORMATEX)ResultantFormat;
    RtlZeroMemory(OutFmt, sizeof(KSDATAFORMAT_WAVEFORMATEX));
    OutFmt->DataFormat.FormatSize = sizeof(KSDATAFORMAT_WAVEFORMATEX);
    OutFmt->DataFormat.SampleSize = (ULONG)Channels * 2u;
    OutFmt->DataFormat.MajorFormat = g_GuidKSDATAFORMAT_TYPE_AUDIO;
    OutFmt->DataFormat.SubFormat = g_GuidKSDATAFORMAT_SUBTYPE_PCM;
    OutFmt->DataFormat.Specifier = g_GuidKSDATAFORMAT_SPECIFIER_WAVEFORMATEX;

    OutFmt->WaveFormatEx.wFormatTag = WAVE_FORMAT_PCM;
    OutFmt->WaveFormatEx.nChannels = Channels;
    OutFmt->WaveFormatEx.nSamplesPerSec = Rate;
    OutFmt->WaveFormatEx.wBitsPerSample = 16;
    OutFmt->WaveFormatEx.nBlockAlign = (WORD)(Channels * 2u);
    OutFmt->WaveFormatEx.nAvgBytesPerSec = Rate * OutFmt->WaveFormatEx.nBlockAlign;
    OutFmt->WaveFormatEx.cbSize = 0;

    return STATUS_SUCCESS;
}

static NTSTATUS NTAPI WaveMiniport_Init(
    IMiniportWaveCyclic *This,
    PUNKNOWN UnknownAdapter,
    PRESOURCELIST ResourceList,
    PPORTWAVECYCLIC Port
) {
    PVIBEAC97_WAVE_MINIPORT Self = (PVIBEAC97_WAVE_MINIPORT)This;
    NTSTATUS Status;

    UNREFERENCED_PARAMETER(UnknownAdapter);
    UNREFERENCED_PARAMETER(ResourceList);

    if (Port == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    Self->Port = Port;
    Port->lpVtbl->AddRef(Port);

    Status = PcNewServiceGroup(&Self->ServiceGroup, NULL);
    if (!NT_SUCCESS(Status)) {
        return Status;
    }
    Self->Adapter->ServiceGroup = Self->ServiceGroup;
    Self->ServiceGroup->lpVtbl->AddRef(Self->ServiceGroup);

    Status = Port->lpVtbl->NewMasterDmaChannel(
        Port,
        &Self->DmaChannel,
        NULL,
        NULL,
        AC97_DMA_BUFFER_BYTES,
        TRUE,  /* Dma32BitAddresses */
        FALSE, /* Dma64BitAddresses */
        Width32Bits,
        Compatible
    );
    if (!NT_SUCCESS(Status)) {
        return Status;
    }

    return Self->DmaChannel->lpVtbl->AllocateBuffer(
        Self->DmaChannel,
        AC97_DMA_BUFFER_BYTES,
        NULL
    );
}

static NTSTATUS NTAPI WaveMiniport_NewStream(
    IMiniportWaveCyclic *This,
    PMINIPORTWAVECYCLICSTREAM *Stream,
    PUNKNOWN OuterUnknown,
    POOL_TYPE PoolType,
    ULONG Pin,
    BOOLEAN Capture,
    PKSDATAFORMAT DataFormat,
    PDMACHANNEL *DmaChannel,
    PSERVICEGROUP *ServiceGroup
) {
    PVIBEAC97_WAVE_MINIPORT Self = (PVIBEAC97_WAVE_MINIPORT)This;
    PVIBEAC97_WAVE_STREAM NewStr;
    ULONG Rate = AC97_DEFAULT_RATE;
    USHORT Channels = 2;
    USHORT Bits = 16;
    NTSTATUS Status;

    UNREFERENCED_PARAMETER(OuterUnknown);
    UNREFERENCED_PARAMETER(PoolType);

    if (Stream == NULL || DmaChannel == NULL || ServiceGroup == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (Pin != WAVE_PIN_RENDER_STREAM || Capture) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!ValidatePcmFormat(DataFormat, &Rate, &Channels, &Bits)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (Self->Adapter->ActiveStream != NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    NewStr = (PVIBEAC97_WAVE_STREAM)ExAllocatePoolWithTag(
        NonPagedPool,
        sizeof(VIBEAC97_WAVE_STREAM),
        VIBEAC97_POOL_TAG
    );
    if (NewStr == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    RtlZeroMemory(NewStr, sizeof(VIBEAC97_WAVE_STREAM));

    Status = VibeAc97HwSetSampleRate(Self->Adapter, Rate);
    if (!NT_SUCCESS(Status)) {
        ExFreePoolWithTag(NewStr, VIBEAC97_POOL_TAG);
        return Status;
    }

    NewStr->Interface.lpVtbl = &g_WaveStreamVtbl;
    NewStr->RefCount = 1;
    NewStr->Miniport = Self;
    InterlockedIncrement(&Self->RefCount);
    NewStr->Adapter = Self->Adapter;
    NewStr->State = KSSTATE_STOP;
    NewStr->SampleRate = Self->Adapter->SampleRate;
    NewStr->Channels = Channels;
    NewStr->BitsPerSample = Bits;
    NewStr->BlockAlign = (ULONG)Channels * ((ULONG)Bits / 8u);
    NewStr->ByteRate = NewStr->SampleRate * NewStr->BlockAlign;
    NewStr->NotificationIntervalMs = 10;

    Self->Adapter->ActiveStream = NewStr;

    *Stream = &NewStr->Interface;
    *DmaChannel = Self->DmaChannel;
    Self->DmaChannel->lpVtbl->AddRef(Self->DmaChannel);
    *ServiceGroup = Self->ServiceGroup;
    Self->ServiceGroup->lpVtbl->AddRef(Self->ServiceGroup);
    return STATUS_SUCCESS;
}

static IMiniportWaveCyclicVtbl g_WaveMiniportVtbl = {
    WaveMiniport_QueryInterface,
    WaveMiniport_AddRef,
    WaveMiniport_Release,
    WaveMiniport_GetDescription,
    WaveMiniport_DataRangeIntersection,
    WaveMiniport_Init,
    WaveMiniport_NewStream
};

NTSTATUS VibeAc97CreateWaveMiniport(
    PVIBEAC97_DEVICE_EXT Ext,
    PMINIPORTWAVECYCLIC *OutMiniport
) {
    PVIBEAC97_WAVE_MINIPORT Mp;

    if (Ext == NULL || OutMiniport == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    Mp = (PVIBEAC97_WAVE_MINIPORT)ExAllocatePoolWithTag(
        NonPagedPool,
        sizeof(VIBEAC97_WAVE_MINIPORT),
        VIBEAC97_POOL_TAG
    );
    if (Mp == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    RtlZeroMemory(Mp, sizeof(VIBEAC97_WAVE_MINIPORT));
    Mp->Interface.lpVtbl = &g_WaveMiniportVtbl;
    Mp->RefCount = 1;
    Mp->Adapter = Ext;

    *OutMiniport = &Mp->Interface;
    return STATUS_SUCCESS;
}

/* Called from DPC whenever the AC97 PCM Out channel fires IOC/LVBCI */
VOID VibeAc97WaveNotifyDpc(PVIBEAC97_DEVICE_EXT Ext) {
    if (Ext->Running && Ext->ActiveStream != NULL && Ext->ActiveStream->BdlCount > 1) {
        UCHAR Civ = VibeAc97NabmRead8(Ext, NABM_PCM_OUT_BASE + CH_CIV);
        UCHAR NextLvi = (UCHAR)((Civ + Ext->ActiveStream->BdlCount - 1u) % Ext->ActiveStream->BdlCount);
        VibeAc97NabmWrite8(Ext, NABM_PCM_OUT_BASE + CH_LVI, NextLvi);
    }
    if (Ext->PortWave != NULL && Ext->ServiceGroup != NULL) {
        Ext->PortWave->lpVtbl->Notify(Ext->PortWave, Ext->ServiceGroup);
    }
}

/* =========================================================================
 * Topology Miniport (Master Volume + Mute -> NAM_MASTER_VOL)
 * ========================================================================= */

static NTSTATUS NTAPI TopoProperty_Volume(PPCPROPERTY_REQUEST PropertyRequest) {
    PVIBEAC97_TOPO_MINIPORT Self = (PVIBEAC97_TOPO_MINIPORT)PropertyRequest->MajorTarget;
    PVIBEAC97_DEVICE_EXT Adapter = Self->Adapter;

    if (PropertyRequest->Verb & KSPROPERTY_TYPE_BASICSUPPORT) {
        if (PropertyRequest->ValueSize >= sizeof(ULONG) && PropertyRequest->Value != NULL) {
            *(PULONG)PropertyRequest->Value =
                KSPROPERTY_TYPE_GET | KSPROPERTY_TYPE_SET | KSPROPERTY_TYPE_BASICSUPPORT;
            PropertyRequest->ValueSize = sizeof(ULONG);
            return STATUS_SUCCESS;
        }
        return STATUS_BUFFER_TOO_SMALL;
    }

    if (PropertyRequest->ValueSize < sizeof(LONG) || PropertyRequest->Value == NULL) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    if (PropertyRequest->Verb & KSPROPERTY_TYPE_GET) {
        *(PLONG)PropertyRequest->Value = Adapter->VolumeLevelDb;
        PropertyRequest->ValueSize = sizeof(LONG);
        return STATUS_SUCCESS;
    }

    if (PropertyRequest->Verb & KSPROPERTY_TYPE_SET) {
        LONG LevelDb = *(PLONG)PropertyRequest->Value;
        LONG AttenSteps;
        USHORT RegVal;

        /* Map KS volume (0 dB down to -94.5 dB in 1/65536 dB steps) to 6-bit AC97 steps (1.5 dB/step) */
        Adapter->VolumeLevelDb = LevelDb;
        if (LevelDb >= 0) {
            AttenSteps = 0;
        } else {
            AttenSteps = (-LevelDb) / (98304); /* 1.5 * 65536 = 98304 */
            if (AttenSteps > 63) AttenSteps = 63;
        }
        RegVal = (USHORT)((AttenSteps << 8) | AttenSteps);
        if (Adapter->MasterMuted) {
            RegVal |= NAM_VOL_MUTE;
        }
        VibeAc97HwSetVolume(Adapter, RegVal, Adapter->PcmOutVolume);
        return STATUS_SUCCESS;
    }

    return STATUS_INVALID_DEVICE_REQUEST;
}

static NTSTATUS NTAPI TopoProperty_Mute(PPCPROPERTY_REQUEST PropertyRequest) {
    PVIBEAC97_TOPO_MINIPORT Self = (PVIBEAC97_TOPO_MINIPORT)PropertyRequest->MajorTarget;
    PVIBEAC97_DEVICE_EXT Adapter = Self->Adapter;

    if (PropertyRequest->Verb & KSPROPERTY_TYPE_BASICSUPPORT) {
        if (PropertyRequest->ValueSize >= sizeof(ULONG) && PropertyRequest->Value != NULL) {
            *(PULONG)PropertyRequest->Value =
                KSPROPERTY_TYPE_GET | KSPROPERTY_TYPE_SET | KSPROPERTY_TYPE_BASICSUPPORT;
            PropertyRequest->ValueSize = sizeof(ULONG);
            return STATUS_SUCCESS;
        }
        return STATUS_BUFFER_TOO_SMALL;
    }

    if (PropertyRequest->ValueSize < sizeof(BOOL) || PropertyRequest->Value == NULL) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    if (PropertyRequest->Verb & KSPROPERTY_TYPE_GET) {
        *(PBOOL)PropertyRequest->Value = Adapter->MasterMuted ? TRUE : FALSE;
        PropertyRequest->ValueSize = sizeof(BOOL);
        return STATUS_SUCCESS;
    }

    if (PropertyRequest->Verb & KSPROPERTY_TYPE_SET) {
        BOOLEAN Muted = (*(PBOOL)PropertyRequest->Value) != FALSE;
        VibeAc97HwSetMute(Adapter, Muted);
        return STATUS_SUCCESS;
    }

    return STATUS_INVALID_DEVICE_REQUEST;
}

static PCPROPERTY_ITEM g_TopoVolumeProps[] = {
    {
        &g_GuidKSPROPSETID_Audio,
        KSPROPERTY_AUDIO_VOLUMELEVEL,
        PCPROPERTY_ITEM_FLAG_GET | PCPROPERTY_ITEM_FLAG_SET | PCPROPERTY_ITEM_FLAG_BASICSUPPORT,
        TopoProperty_Volume
    }
};

static DEFINE_PCAUTOMATION_TABLE_PROP(g_TopoVolumeAutomation, g_TopoVolumeProps);

static PCPROPERTY_ITEM g_TopoMuteProps[] = {
    {
        &g_GuidKSPROPSETID_Audio,
        KSPROPERTY_AUDIO_MUTE,
        PCPROPERTY_ITEM_FLAG_GET | PCPROPERTY_ITEM_FLAG_SET | PCPROPERTY_ITEM_FLAG_BASICSUPPORT,
        TopoProperty_Mute
    }
};

static DEFINE_PCAUTOMATION_TABLE_PROP(g_TopoMuteAutomation, g_TopoMuteProps);

static KSDATARANGE g_TopoPinDataRangesBridge[] = {
    {
        .FormatSize = sizeof(KSDATARANGE),
        .Flags = 0,
        .SampleSize = 0,
        .Reserved = 0,
        .MajorFormat = VIBE_GUID(STATIC_KSDATAFORMAT_TYPE_AUDIO),
        .SubFormat = VIBE_GUID(STATIC_KSDATAFORMAT_SUBTYPE_ANALOG),
        .Specifier = VIBE_GUID(STATIC_KSDATAFORMAT_SPECIFIER_NONE)
    }
};

static PKSDATARANGE g_TopoPinDataRangePointersBridge[] = {
    &g_TopoPinDataRangesBridge[0]
};

static PCPIN_DESCRIPTOR g_TopoPins[] = {
    /* Pin 0: Analog input from WaveCyclic bridge out */
    {
        0,
        0,
        0,
        NULL,
        {
            0,
            NULL,
            0,
            NULL,
            SIZEOF_ARRAY(g_TopoPinDataRangePointersBridge),
            g_TopoPinDataRangePointersBridge,
            KSPIN_DATAFLOW_IN,
            KSPIN_COMMUNICATION_NONE,
            &g_GuidKSNODETYPE_ANALOG_CONNECTOR,
            NULL,
            0
        }
    },
    /* Pin 1: Speaker output */
    {
        0,
        0,
        0,
        NULL,
        {
            0,
            NULL,
            0,
            NULL,
            SIZEOF_ARRAY(g_TopoPinDataRangePointersBridge),
            g_TopoPinDataRangePointersBridge,
            KSPIN_DATAFLOW_OUT,
            KSPIN_COMMUNICATION_NONE,
            &g_GuidKSNODETYPE_SPEAKER,
            NULL,
            0
        }
    }
};

static PCNODE_DESCRIPTOR g_TopoNodes[] = {
    { 0, &g_TopoVolumeAutomation, &g_GuidKSNODETYPE_VOLUME, NULL },
    { 0, &g_TopoMuteAutomation,   &g_GuidKSNODETYPE_MUTE,   NULL }
};

static PCCONNECTION_DESCRIPTOR g_TopoConnections[] = {
    { PCFILTER_NODE, TOPO_PIN_WAVE_IN, 0, 1 },
    { 0, 0, 1, 1 },
    { 1, 0, PCFILTER_NODE, TOPO_PIN_SPEAKER_OUT }
};

static GUID g_TopoCategories[] = {
    VIBE_GUID(STATIC_KSCATEGORY_AUDIO),
    VIBE_GUID(STATIC_KSCATEGORY_TOPOLOGY)
};

static PCFILTER_DESCRIPTOR g_TopoFilterDescriptor = {
    0,
    NULL,
    sizeof(PCPIN_DESCRIPTOR),
    SIZEOF_ARRAY(g_TopoPins),
    g_TopoPins,
    sizeof(PCNODE_DESCRIPTOR),
    SIZEOF_ARRAY(g_TopoNodes),
    g_TopoNodes,
    SIZEOF_ARRAY(g_TopoConnections),
    g_TopoConnections,
    SIZEOF_ARRAY(g_TopoCategories),
    g_TopoCategories
};

static NTSTATUS NTAPI TopoMiniport_QueryInterface(
    IMiniportTopology *This,
    REFIID InterfaceId,
    PVOID *Interface
) {
    PVIBEAC97_TOPO_MINIPORT Self = (PVIBEAC97_TOPO_MINIPORT)This;
    if (Interface == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *Interface = NULL;

    if (VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IUnknown) ||
        VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IMiniport) ||
        VibeAc97IsEqualGuid(InterfaceId, &g_GuidIID_IMiniportTopology)) {
        *Interface = Self;
        InterlockedIncrement(&Self->RefCount);
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_PARAMETER;
}

static ULONG NTAPI TopoMiniport_AddRef(IMiniportTopology *This) {
    PVIBEAC97_TOPO_MINIPORT Self = (PVIBEAC97_TOPO_MINIPORT)This;
    return (ULONG)InterlockedIncrement(&Self->RefCount);
}

static ULONG NTAPI TopoMiniport_Release(IMiniportTopology *This) {
    PVIBEAC97_TOPO_MINIPORT Self = (PVIBEAC97_TOPO_MINIPORT)This;
    LONG Ref = InterlockedDecrement(&Self->RefCount);
    if (Ref == 0) {
        if (Self->Port != NULL) {
            Self->Port->lpVtbl->Release(Self->Port);
            Self->Port = NULL;
        }
        ExFreePoolWithTag(Self, VIBEAC97_POOL_TAG);
    }
    return (ULONG)Ref;
}

static NTSTATUS NTAPI TopoMiniport_GetDescription(
    IMiniportTopology *This,
    PPCFILTER_DESCRIPTOR *Description
) {
    UNREFERENCED_PARAMETER(This);
    if (Description == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *Description = &g_TopoFilterDescriptor;
    return STATUS_SUCCESS;
}

static NTSTATUS NTAPI TopoMiniport_DataRangeIntersection(
    IMiniportTopology *This,
    ULONG PinId,
    PKSDATARANGE DataRange,
    PKSDATARANGE MatchingDataRange,
    ULONG OutputBufferLength,
    PVOID ResultantFormat,
    PULONG ResultantFormatLength
) {
    UNREFERENCED_PARAMETER(This);
    UNREFERENCED_PARAMETER(PinId);
    UNREFERENCED_PARAMETER(DataRange);
    UNREFERENCED_PARAMETER(MatchingDataRange);
    UNREFERENCED_PARAMETER(OutputBufferLength);
    UNREFERENCED_PARAMETER(ResultantFormat);
    UNREFERENCED_PARAMETER(ResultantFormatLength);
    return STATUS_NOT_IMPLEMENTED;
}

static NTSTATUS NTAPI TopoMiniport_Init(
    IMiniportTopology *This,
    PUNKNOWN UnknownAdapter,
    PRESOURCELIST ResourceList,
    PPORTTOPOLOGY Port
) {
    PVIBEAC97_TOPO_MINIPORT Self = (PVIBEAC97_TOPO_MINIPORT)This;
    UNREFERENCED_PARAMETER(UnknownAdapter);
    UNREFERENCED_PARAMETER(ResourceList);

    if (Port == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    Self->Port = Port;
    Port->lpVtbl->AddRef(Port);
    return STATUS_SUCCESS;
}

static IMiniportTopologyVtbl g_TopoMiniportVtbl = {
    TopoMiniport_QueryInterface,
    TopoMiniport_AddRef,
    TopoMiniport_Release,
    TopoMiniport_GetDescription,
    TopoMiniport_DataRangeIntersection,
    TopoMiniport_Init
};

NTSTATUS VibeAc97CreateTopoMiniport(
    PVIBEAC97_DEVICE_EXT Ext,
    PMINIPORTTOPOLOGY *OutMiniport
) {
    PVIBEAC97_TOPO_MINIPORT Mp;

    if (Ext == NULL || OutMiniport == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    Mp = (PVIBEAC97_TOPO_MINIPORT)ExAllocatePoolWithTag(
        NonPagedPool,
        sizeof(VIBEAC97_TOPO_MINIPORT),
        VIBEAC97_POOL_TAG
    );
    if (Mp == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    RtlZeroMemory(Mp, sizeof(VIBEAC97_TOPO_MINIPORT));
    Mp->Interface.lpVtbl = &g_TopoMiniportVtbl;
    Mp->RefCount = 1;
    Mp->Adapter = Ext;

    *OutMiniport = &Mp->Interface;
    return STATUS_SUCCESS;
}
