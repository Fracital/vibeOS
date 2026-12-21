#ifndef VIBEAC97_H
#define VIBEAC97_H

#include <ntddk.h>

/* PCI identification (matches rust/crates/vibe-dev/src/ac97.rs) */
#define VIBEAC97_VENDOR_ID           0x8086
#define VIBEAC97_DEVICE_ID           0x2415
#define VIBEAC97_SUBSYSTEM_VENDOR_ID 0x8086
#define VIBEAC97_SUBSYSTEM_ID        0x2415
#define VIBEAC97_REVISION_ID         0x01
#define VIBEAC97_NAM_IO_SIZE         0x100
#define VIBEAC97_NABM_IO_SIZE        0x40

/* NAM (Native Audio Mixer, BAR0) register offsets */
#define NAM_RESET               0x00
#define NAM_MASTER_VOL          0x02
#define NAM_AUX_OUT_VOL         0x04
#define NAM_MONO_VOL            0x06
#define NAM_MASTER_TONE         0x08
#define NAM_PC_BEEP_VOL         0x0A
#define NAM_PHONE_VOL           0x0C
#define NAM_MIC_VOL             0x0E
#define NAM_LINE_IN_VOL         0x10
#define NAM_CD_VOL              0x12
#define NAM_VIDEO_VOL           0x14
#define NAM_AUX_IN_VOL          0x16
#define NAM_PCM_OUT_VOL         0x18
#define NAM_RECORD_SELECT       0x1A
#define NAM_RECORD_GAIN         0x1C
#define NAM_RECORD_GAIN_MIC     0x1E
#define NAM_GENERAL_PURPOSE     0x20
#define NAM_3D_CONTROL          0x22
#define NAM_POWERDOWN           0x26
#define NAM_EXT_AUDIO_ID        0x28
#define NAM_EXT_AUDIO_CTRL      0x2A
#define NAM_FRONT_DAC_RATE      0x2C
#define NAM_SURROUND_DAC_RATE   0x2E
#define NAM_LFE_DAC_RATE        0x30
#define NAM_ADC_RATE            0x32
#define NAM_MIC_ADC_RATE        0x34
#define NAM_VENDOR_ID1          0x7C
#define NAM_VENDOR_ID2          0x7E

#define NAM_POWERDOWN_READY     0x000F
#define NAM_EXT_AUDIO_VRA       0x0001
#define AC97_DEFAULT_RATE       48000

/* NABM (Native Audio Bus Master, BAR1) channel bases */
#define NABM_PCM_IN_BASE        0x00
#define NABM_PCM_OUT_BASE       0x10
#define NABM_MIC_IN_BASE        0x20

/* Per-channel register offsets relative to channel base */
#define CH_BDBAR                0x00
#define CH_CIV                  0x04
#define CH_LVI                  0x05
#define CH_SR                   0x06
#define CH_PICB                 0x08
#define CH_PIV                  0x0A
#define CH_CR                   0x0B

/* Global NABM registers */
#define NABM_GLOB_CNT           0x2C
#define NABM_GLOB_STA           0x30
#define NABM_CAS                0x34

/* Channel Status Register (SR) bits */
#define SR_DCH                  (1u << 0)
#define SR_CELV                 (1u << 1)
#define SR_LVBCI                (1u << 2)
#define SR_BCIS                 (1u << 3)
#define SR_FIFOE                (1u << 4)
#define SR_W1C_MASK             (SR_LVBCI | SR_BCIS | SR_FIFOE)

/* Channel Control Register (CR) bits */
#define CR_RPBM                 (1u << 0)
#define CR_RR                   (1u << 1)
#define CR_LVBIE                (1u << 2)
#define CR_FEIE                 (1u << 3)
#define CR_IOCE                 (1u << 4)

/* Global Control (GLOB_CNT) bits */
#define GLOB_CNT_GIE            (1u << 0)
#define GLOB_CNT_COLD_RESET_N   (1u << 1)
#define GLOB_CNT_WARM_RESET     (1u << 2)
#define GLOB_CNT_SHUTDOWN       (1u << 3)

/* Global Status (GLOB_STA) bits */
#define GLOB_STA_PIINT          (1u << 5)
#define GLOB_STA_POINT          (1u << 6)
#define GLOB_STA_MCINT          (1u << 7)
#define GLOB_STA_PCR            (1u << 8)

/* Buffer Descriptor List (BDL) */
#define AC97_BDL_ENTRIES        32
#define AC97_BDL_IOC            (1u << 15)
#define AC97_BDL_BUP            (1u << 14)

/* Private IOCTLs for smoke-testing or user-mode control */
#define IOCTL_VIBEAC97_PLAY_BUFFER \
    CTL_CODE(FILE_DEVICE_SOUND, 0x800, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_VIBEAC97_STOP \
    CTL_CODE(FILE_DEVICE_SOUND, 0x801, METHOD_NEITHER, FILE_WRITE_ACCESS)
#define IOCTL_VIBEAC97_SET_RATE \
    CTL_CODE(FILE_DEVICE_SOUND, 0x802, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_VIBEAC97_SET_VOLUME \
    CTL_CODE(FILE_DEVICE_SOUND, 0x803, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_VIBEAC97_GET_STATUS \
    CTL_CODE(FILE_DEVICE_SOUND, 0x804, METHOD_BUFFERED, FILE_READ_ACCESS)

typedef struct _VIBEAC97_BDL_ENTRY {
    ULONG Addr;
    USHORT Samples;
    USHORT Flags;
} VIBEAC97_BDL_ENTRY, *PVIBEAC97_BDL_ENTRY;

typedef struct _VIBEAC97_STATUS {
    ULONG SampleRate;
    ULONG CodecVendorId;
    ULONG GlobalStatus;
    USHORT PcmOutStatus;
    UCHAR CurrentIndex;
    UCHAR LastValidIndex;
    UCHAR Running;
    UCHAR VraSupported;
} VIBEAC97_STATUS, *PVIBEAC97_STATUS;

typedef struct _VIBEAC97_DEVICE_EXT {
    PDEVICE_OBJECT Self;
    PDEVICE_OBJECT PhysicalDevice;
    PDEVICE_OBJECT LowerDevice;

    PUCHAR NamBase;
    ULONG NamLength;
    PUCHAR NabmBase;
    ULONG NabmLength;

    PKINTERRUPT InterruptObject;
    ULONG InterruptVector;
    KIRQL InterruptIrql;
    KAFFINITY InterruptAffinity;
    BOOLEAN InterruptLevelTriggered;
    BOOLEAN InterruptMapped;

    KSPIN_LOCK HardwareLock;
    KDPC IsrDpc;

    PVIBEAC97_BDL_ENTRY BdlVirt;
    PHYSICAL_ADDRESS BdlPhys;

    PVOID DmaBufferVirt;
    PHYSICAL_ADDRESS DmaBufferPhys;
    ULONG DmaBufferSize;

    ULONG SampleRate;
    USHORT MasterVolume;
    USHORT PcmOutVolume;
    USHORT CodecId1;
    USHORT CodecId2;
    BOOLEAN VraSupported;
    BOOLEAN Running;
    BOOLEAN Started;
    BOOLEAN Removed;

    ULONG LastPcmOutStatus;
    ULONG IrqCount;
} VIBEAC97_DEVICE_EXT, *PVIBEAC97_DEVICE_EXT;

/* Driver entry and WDM dispatch routines */
DRIVER_INITIALIZE DriverEntry;
DRIVER_ADD_DEVICE VibeAc97AddDevice;
DRIVER_UNLOAD VibeAc97Unload;
DRIVER_STARTIO VibeAc97StartIo;

NTSTATUS NTAPI VibeAc97DispatchCreateClose(PDEVICE_OBJECT DeviceObject, PIRP Irp);
NTSTATUS NTAPI VibeAc97DispatchDeviceControl(PDEVICE_OBJECT DeviceObject, PIRP Irp);
NTSTATUS NTAPI VibeAc97DispatchPnP(PDEVICE_OBJECT DeviceObject, PIRP Irp);
NTSTATUS NTAPI VibeAc97DispatchPower(PDEVICE_OBJECT DeviceObject, PIRP Irp);

BOOLEAN NTAPI VibeAc97Isr(PKINTERRUPT Interrupt, PVOID ServiceContext);
VOID NTAPI VibeAc97DpcForIsr(PKDPC Dpc, PVOID DeferredContext, PVOID SystemArg1, PVOID SystemArg2);

/* Hardware helpers */
NTSTATUS VibeAc97HwInitCodec(PVIBEAC97_DEVICE_EXT Ext);
NTSTATUS VibeAc97HwSetSampleRate(PVIBEAC97_DEVICE_EXT Ext, ULONG RateHz);
VOID VibeAc97HwSetVolume(PVIBEAC97_DEVICE_EXT Ext, USHORT MasterVol, USHORT PcmVol);
VOID VibeAc97HwResetChannel(PVIBEAC97_DEVICE_EXT Ext, USHORT ChannelBase);
VOID VibeAc97HwStartPcmOut(PVIBEAC97_DEVICE_EXT Ext, ULONG BufferBytes);
VOID VibeAc97HwStopPcmOut(PVIBEAC97_DEVICE_EXT Ext);

#endif /* VIBEAC97_H */
