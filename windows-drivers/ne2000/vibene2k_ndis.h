/*
 * vibene2k_ndis.h - Minimal NDIS 5.0 header shim for i686-w64-mingw32.
 *
 * mingw-w64's ddk/ndis.h currently fails to compile cleanly against ntddndis.h
 * (redeclares enum _NDIS_REQUEST_TYPE and omits a comma in
 * NdisMWanIndicateReceiveComplete). Under WDK (__MINGW32__ undefined),
 * vibene2k.c includes the real <ndis.h>.
 */

#ifndef VIBENE2K_NDIS_H
#define VIBENE2K_NDIS_H

#ifdef __MINGW32__

#include <ntddk.h>
#include <ntddndis.h>

typedef int NDIS_STATUS, *PNDIS_STATUS;
typedef PVOID NDIS_HANDLE, *PNDIS_HANDLE;
typedef unsigned int UINT, *PUINT;
typedef ULONG NDIS_OID, *PNDIS_OID;
typedef UNICODE_STRING NDIS_STRING, *PNDIS_STRING;
typedef MDL NDIS_BUFFER, *PNDIS_BUFFER;
typedef CM_PARTIAL_RESOURCE_LIST NDIS_RESOURCE_LIST, *PNDIS_RESOURCE_LIST;

/* Common NDIS status codes */
#define NDIS_STATUS_SUCCESS             ((NDIS_STATUS)0x00000000L)
#define NDIS_STATUS_PENDING             ((NDIS_STATUS)0x00000103L)
#define NDIS_STATUS_FAILURE             ((NDIS_STATUS)0xC0000001L)
#define NDIS_STATUS_RESOURCES           ((NDIS_STATUS)0xC000009AL)
#define NDIS_STATUS_BUFFER_TOO_SHORT    ((NDIS_STATUS)0xC0010016L)
#define NDIS_STATUS_INVALID_OID         ((NDIS_STATUS)0xC0010017L)
#define NDIS_STATUS_INVALID_LENGTH      ((NDIS_STATUS)0xC0010014L)
#define NDIS_STATUS_INVALID_DATA        ((NDIS_STATUS)0xC0010015L)
#define NDIS_STATUS_MULTICAST_FULL      ((NDIS_STATUS)0xC0010009L)
#define NDIS_STATUS_UNSUPPORTED_MEDIA   ((NDIS_STATUS)0xC0010019L)
#define NDIS_STATUS_RESET_IN_PROGRESS   ((NDIS_STATUS)0xC001000DL)

/* NDIS interface / interrupt / parameter types */
typedef enum _NDIS_INTERFACE_TYPE {
    NdisInterfaceInternal = Internal,
    NdisInterfaceIsa = Isa,
    NdisInterfaceEisa = Eisa,
    NdisInterfaceMca = MicroChannel,
    NdisInterfaceTurboChannel = TurboChannel,
    NdisInterfacePci = PCIBus,
    NdisInterfacePcMcia = PCMCIABus
} NDIS_INTERFACE_TYPE, *PNDIS_INTERFACE_TYPE;

typedef enum _NDIS_INTERRUPT_MODE {
    NdisInterruptLevelSensitive = 0,
    NdisInterruptLatched = 1
} NDIS_INTERRUPT_MODE, *PNDIS_INTERRUPT_MODE;

typedef enum _NDIS_PARAMETER_TYPE {
    NdisParameterInteger = 0,
    NdisParameterHexInteger,
    NdisParameterString,
    NdisParameterMultiString,
    NdisParameterBinary
} NDIS_PARAMETER_TYPE, *PNDIS_PARAMETER_TYPE;

typedef struct _NDIS_CONFIGURATION_PARAMETER {
    NDIS_PARAMETER_TYPE ParameterType;
    union {
        ULONG IntegerData;
        NDIS_STRING StringData;
    } ParameterData;
} NDIS_CONFIGURATION_PARAMETER, *PNDIS_CONFIGURATION_PARAMETER;

typedef struct _NDIS_PACKET_PRIVATE {
    UINT PhysicalCount;
    UINT TotalLength;
    PNDIS_BUFFER Head;
    PNDIS_BUFFER Tail;
    PVOID Pool;
    UINT Count;
    ULONG Flags;
    BOOLEAN ValidCounts;
    UCHAR NdisPacketFlags;
    USHORT NdisPacketOobOffset;
} NDIS_PACKET_PRIVATE, *PNDIS_PACKET_PRIVATE;

typedef struct _NDIS_PACKET {
    NDIS_PACKET_PRIVATE Private;
    union {
        struct {
            UCHAR MiniportReserved[2 * sizeof(PVOID)];
            UCHAR WrapperReserved[2 * sizeof(PVOID)];
        };
        UCHAR MacReserved[4 * sizeof(PVOID)];
    };
    ULONG_PTR Reserved[2];
    UCHAR ProtocolReserved[1];
} NDIS_PACKET, *PNDIS_PACKET;

#define NdisGetNextBuffer(CurrentBuffer, NextBuffer) \
    do { *(NextBuffer) = (PNDIS_BUFFER)(CurrentBuffer)->Next; } while (0)

#define NdisQueryPacket(Packet, PhysicalBufferCount, BufferCount, FirstBuffer, TotalPacketLength) \
    do { \
        PNDIS_BUFFER *_fb = (FirstBuffer); \
        PUINT _tpl = (TotalPacketLength); \
        if (_fb) { *_fb = (Packet)->Private.Head; } \
        if (_tpl) { *_tpl = (Packet)->Private.TotalLength; } \
    } while (0)

/* Miniport callback typedefs */
typedef BOOLEAN (NTAPI *W_CHECK_FOR_HANG_HANDLER)(IN NDIS_HANDLE MiniportAdapterContext);
typedef VOID (NTAPI *W_DISABLE_INTERRUPT_HANDLER)(IN NDIS_HANDLE MiniportAdapterContext);
typedef VOID (NTAPI *W_ENABLE_INTERRUPT_HANDLER)(IN NDIS_HANDLE MiniportAdapterContext);
typedef VOID (NTAPI *W_HALT_HANDLER)(IN NDIS_HANDLE MiniportAdapterContext);
typedef VOID (NTAPI *W_HANDLE_INTERRUPT_HANDLER)(IN NDIS_HANDLE MiniportAdapterContext);
typedef NDIS_STATUS (NTAPI *W_INITIALIZE_HANDLER)(
    OUT PNDIS_STATUS OpenErrorStatus,
    OUT PUINT SelectedMediumIndex,
    IN PNDIS_MEDIUM MediumArray,
    IN UINT MediumArraySize,
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN NDIS_HANDLE WrapperConfigurationContext);
typedef VOID (NTAPI *W_ISR_HANDLER)(
    OUT PBOOLEAN InterruptRecognized,
    OUT PBOOLEAN QueueMiniportHandleInterrupt,
    IN NDIS_HANDLE MiniportAdapterContext);
typedef NDIS_STATUS (NTAPI *W_QUERY_INFORMATION_HANDLER)(
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_OID Oid,
    IN PVOID InformationBuffer,
    IN ULONG InformationBufferLength,
    OUT PULONG BytesWritten,
    OUT PULONG BytesNeeded);
typedef NDIS_STATUS (NTAPI *W_RECONFIGURE_HANDLER)(
    OUT PNDIS_STATUS OpenErrorStatus,
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_HANDLE WrapperConfigurationContext);
typedef NDIS_STATUS (NTAPI *W_RESET_HANDLER)(
    OUT PBOOLEAN AddressingReset,
    IN NDIS_HANDLE MiniportAdapterContext);
typedef NDIS_STATUS (NTAPI *W_SEND_HANDLER)(
    IN NDIS_HANDLE MiniportAdapterContext,
    IN PNDIS_PACKET Packet,
    IN UINT Flags);
typedef NDIS_STATUS (NTAPI *W_SET_INFORMATION_HANDLER)(
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_OID Oid,
    IN PVOID InformationBuffer,
    IN ULONG InformationBufferLength,
    OUT PULONG BytesRead,
    OUT PULONG BytesNeeded);
typedef NDIS_STATUS (NTAPI *W_TRANSFER_DATA_HANDLER)(
    OUT PNDIS_PACKET Packet,
    OUT PUINT BytesTransferred,
    IN NDIS_HANDLE MiniportAdapterContext,
    IN NDIS_HANDLE MiniportReceiveContext,
    IN UINT ByteOffset,
    IN UINT BytesToTransfer);

typedef VOID (NTAPI *W_RETURN_PACKET_HANDLER)(IN NDIS_HANDLE, IN PNDIS_PACKET);
typedef VOID (NTAPI *W_SEND_PACKETS_HANDLER)(IN NDIS_HANDLE, IN PNDIS_PACKET *, IN UINT);
typedef VOID (NTAPI *W_ALLOCATE_COMPLETE_HANDLER)(IN NDIS_HANDLE, IN PVOID, IN PPHYSICAL_ADDRESS, IN ULONG, IN PVOID);

typedef BOOLEAN (NTAPI *PNDIS_SYNCHRONIZE_ROUTINE)(IN PVOID SynchronizeContext);

typedef struct _NDIS_MINIPORT_CHARACTERISTICS {
    UCHAR MajorNdisVersion;
    UCHAR MinorNdisVersion;
    UINT Reserved;
    W_CHECK_FOR_HANG_HANDLER CheckForHangHandler;
    W_DISABLE_INTERRUPT_HANDLER DisableInterruptHandler;
    W_ENABLE_INTERRUPT_HANDLER EnableInterruptHandler;
    W_HALT_HANDLER HaltHandler;
    W_HANDLE_INTERRUPT_HANDLER HandleInterruptHandler;
    W_INITIALIZE_HANDLER InitializeHandler;
    W_ISR_HANDLER ISRHandler;
    W_QUERY_INFORMATION_HANDLER QueryInformationHandler;
    W_RECONFIGURE_HANDLER ReconfigureHandler;
    W_RESET_HANDLER ResetHandler;
    W_SEND_HANDLER SendHandler;
    W_SET_INFORMATION_HANDLER SetInformationHandler;
    W_TRANSFER_DATA_HANDLER TransferDataHandler;
    /* NDIS 4.0 */
    W_RETURN_PACKET_HANDLER ReturnPacketHandler;
    W_SEND_PACKETS_HANDLER SendPacketsHandler;
    W_ALLOCATE_COMPLETE_HANDLER AllocateCompleteHandler;
    /* NDIS 5.0 */
    PVOID CoCreateVcHandler;
    PVOID CoDeleteVcHandler;
    PVOID CoActivateVcHandler;
    PVOID CoDeactivateVcHandler;
    PVOID CoSendPacketsHandler;
    PVOID CoRequestHandler;
} NDIS_MINIPORT_CHARACTERISTICS, *PNDIS_MINIPORT_CHARACTERISTICS;

typedef struct _NDIS_MINIPORT_INTERRUPT {
    PKINTERRUPT InterruptObject;
    KSPIN_LOCK DpcCountLock;
    PVOID Reserved;
    W_ISR_HANDLER MiniportIsr;
    W_HANDLE_INTERRUPT_HANDLER MiniportDpc;
    KDPC InterruptDpc;
    PVOID Miniport;
    UCHAR DpcCount;
    BOOLEAN Filler1;
    KEVENT DpcsCompletedEvent;
    BOOLEAN SharedInterrupt;
    BOOLEAN IsrRequested;
} NDIS_MINIPORT_INTERRUPT, *PNDIS_MINIPORT_INTERRUPT;

/* NDIS_MINIPORT_BLOCK prefix for NdisMEthIndicateReceive / Complete (XP x86) */
typedef VOID (NTAPI *ETH_RCV_INDICATE_HANDLER)(
    IN PVOID Filter,
    IN NDIS_HANDLE MacReceiveContext,
    IN PCHAR Address,
    IN PVOID HeaderBuffer,
    IN UINT HeaderBufferSize,
    IN PVOID LookaheadBuffer,
    IN UINT LookaheadBufferSize,
    IN UINT PacketSize);

typedef VOID (NTAPI *ETH_RCV_COMPLETE_HANDLER)(IN PVOID Filter);

typedef struct _NDIS_MINIPORT_BLOCK_IND {
    ULONG Signature;
    PVOID NextMiniport;
    PVOID DriverHandle;
    PVOID MiniportAdapterContext;
    UNICODE_STRING MiniportName;
    PVOID BindPaths;
    PVOID OpenQueue;
    UCHAR ShortRef[8];
    PVOID DeviceContext;
    UCHAR Padding1;
    UCHAR LockAcquired;
    UCHAR PmodeOpens;
    UCHAR AssignedProcessor;
    KSPIN_LOCK Lock;
    PVOID MediaRequest;
    PVOID Interrupt;
    ULONG Flags;
    ULONG PnPFlags;
    LIST_ENTRY PacketList;
    PVOID FirstPendingPacket;
    PVOID ReturnPacketsQueue;
    ULONG RequestBuffer;
    PVOID SetMCastBuffer;
    PVOID PrimaryMiniport;
    PVOID WrapperContext;
    PVOID BusDataContext;
    ULONG PnpCapabilities;
    PVOID Resources;
    KTIMER WakeUpDpcTimer_Timer;
    KDPC WakeUpDpcTimer_Dpc;
    UNICODE_STRING BaseName;
    UNICODE_STRING SymbolicLinkName;
    ULONG CheckForHangSeconds;
    USHORT CFHangTicks;
    USHORT CFHangCurrentTick;
    NDIS_STATUS ResetStatus;
    NDIS_HANDLE ResetOpen;
    PVOID EthDB;
    PVOID TrDB;
    PVOID FddiDB;
    PVOID ArcDB;
    PVOID PacketIndicateHandler;
    PVOID SendCompleteHandler;
    PVOID SendResourcesHandler;
    PVOID ResetCompleteHandler;
    NDIS_MEDIUM MediaType;
    ULONG BusNumber;
    NDIS_INTERFACE_TYPE BusType;
    NDIS_INTERFACE_TYPE AdapterType;
    PDEVICE_OBJECT DeviceObject;
    PDEVICE_OBJECT PhysicalDeviceObject;
    PDEVICE_OBJECT NextDeviceObject;
    PVOID MapRegisters;
    PVOID CallMgrAfList;
    PVOID MiniportThread;
    PVOID SetInfoBuf;
    USHORT SetInfoBufLen;
    USHORT MaxSendPackets;
    NDIS_STATUS FakeStatus;
    PVOID LockHandler;
    PUNICODE_STRING pAdapterInstanceName;
    PVOID TimerQueue;
    UINT MacOptions;
    PVOID PendingRequest;
    UINT MaximumLongAddresses;
    UINT MaximumShortAddresses;
    UINT CurrentLookahead;
    UINT MaximumLookahead;
    W_HANDLE_INTERRUPT_HANDLER HandleInterruptHandler;
    W_DISABLE_INTERRUPT_HANDLER DisableInterruptHandler;
    W_ENABLE_INTERRUPT_HANDLER EnableInterruptHandler;
    W_SEND_PACKETS_HANDLER SendPacketsHandler;
    PVOID DeferredSendHandler;
    ETH_RCV_INDICATE_HANDLER EthRxIndicateHandler;
    PVOID TrRxIndicateHandler;
    PVOID FddiRxIndicateHandler;
    ETH_RCV_COMPLETE_HANDLER EthRxCompleteHandler;
} NDIS_MINIPORT_BLOCK_IND, *PNDIS_MINIPORT_BLOCK_IND;

#define NdisMEthIndicateReceive(MiniportAdapterHandle, MiniportReceiveContext, HeaderBuffer, HeaderBufferSize, LookaheadBuffer, LookaheadBufferSize, PacketSize) \
    do { \
        PNDIS_MINIPORT_BLOCK_IND _mb = (PNDIS_MINIPORT_BLOCK_IND)(MiniportAdapterHandle); \
        (*_mb->EthRxIndicateHandler)( \
            _mb->EthDB, \
            (MiniportReceiveContext), \
            (PCHAR)(HeaderBuffer), \
            (HeaderBuffer), \
            (HeaderBufferSize), \
            (LookaheadBuffer), \
            (LookaheadBufferSize), \
            (PacketSize)); \
    } while (0)

#define NdisMEthIndicateReceiveComplete(MiniportAdapterHandle) \
    do { \
        PNDIS_MINIPORT_BLOCK_IND _mb = (PNDIS_MINIPORT_BLOCK_IND)(MiniportAdapterHandle); \
        (*_mb->EthRxCompleteHandler)(_mb->EthDB); \
    } while (0)

/* NDIS.SYS imports (exact stdcall decorations matching ndis.def) */
DECLSPEC_IMPORT VOID NTAPI NdisInitializeWrapper(
    OUT PNDIS_HANDLE NdisWrapperHandle,
    IN PVOID SystemSpecific1,
    IN PVOID SystemSpecific2,
    IN PVOID SystemSpecific3);

#define NdisMInitializeWrapper(NdisWrapperHandle, SystemSpecific1, SystemSpecific2, SystemSpecific3) \
    NdisInitializeWrapper((NdisWrapperHandle), (SystemSpecific1), (SystemSpecific2), (SystemSpecific3))

DECLSPEC_IMPORT NDIS_STATUS NTAPI NdisMRegisterMiniport(
    IN NDIS_HANDLE NdisWrapperHandle,
    IN PNDIS_MINIPORT_CHARACTERISTICS MiniportCharacteristics,
    IN UINT CharacteristicsLength);

DECLSPEC_IMPORT VOID NTAPI NdisMSetAttributesEx(
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN NDIS_HANDLE MiniportAdapterContext,
    IN UINT CheckForHangTimeInSeconds,
    IN ULONG AttributeFlags,
    IN NDIS_INTERFACE_TYPE AdapterType);

DECLSPEC_IMPORT NDIS_STATUS NTAPI NdisMRegisterIoPortRange(
    OUT PVOID *PortOffset,
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN UINT InitialPort,
    IN UINT NumberOfPorts);

DECLSPEC_IMPORT VOID NTAPI NdisMDeregisterIoPortRange(
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN UINT InitialPort,
    IN UINT NumberOfPorts,
    IN PVOID PortOffset);

DECLSPEC_IMPORT NDIS_STATUS NTAPI NdisMRegisterInterrupt(
    OUT PNDIS_MINIPORT_INTERRUPT Interrupt,
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN UINT InterruptVector,
    IN UINT InterruptLevel,
    IN BOOLEAN RequestIsr,
    IN BOOLEAN SharedInterrupt,
    IN NDIS_INTERRUPT_MODE InterruptMode);

DECLSPEC_IMPORT VOID NTAPI NdisMDeregisterInterrupt(
    IN PNDIS_MINIPORT_INTERRUPT Interrupt);

DECLSPEC_IMPORT VOID NTAPI NdisMQueryAdapterResources(
    OUT PNDIS_STATUS Status,
    IN NDIS_HANDLE WrapperConfigurationContext,
    OUT PNDIS_RESOURCE_LIST ResourceList,
    IN OUT PUINT BufferSize);

DECLSPEC_IMPORT ULONG NTAPI NdisReadPciSlotInformation(
    IN NDIS_HANDLE NdisAdapterHandle,
    IN ULONG SlotNumber,
    IN ULONG Offset,
    IN PVOID Buffer,
    IN ULONG Length);

DECLSPEC_IMPORT VOID NTAPI NdisMGetDeviceProperty(
    IN NDIS_HANDLE MiniportAdapterHandle,
    OUT PDEVICE_OBJECT *PhysicalDeviceObject,
    OUT PDEVICE_OBJECT *FunctionalDeviceObject,
    OUT PDEVICE_OBJECT *NextDeviceObject,
    OUT PCM_RESOURCE_LIST *AllocatedResources,
    OUT PCM_RESOURCE_LIST *AllocatedResourcesTranslated);

DECLSPEC_IMPORT VOID NTAPI NdisMSendComplete(
    IN NDIS_HANDLE MiniportAdapterHandle,
    IN PNDIS_PACKET Packet,
    IN NDIS_STATUS Status);

DECLSPEC_IMPORT VOID NTAPI NdisOpenConfiguration(
    OUT PNDIS_STATUS Status,
    OUT PNDIS_HANDLE ConfigurationHandle,
    IN NDIS_HANDLE WrapperConfigurationContext);

DECLSPEC_IMPORT VOID NTAPI NdisCloseConfiguration(
    IN NDIS_HANDLE ConfigurationHandle);

DECLSPEC_IMPORT VOID NTAPI NdisReadConfiguration(
    OUT PNDIS_STATUS Status,
    OUT PNDIS_CONFIGURATION_PARAMETER *ParameterValue,
    IN NDIS_HANDLE ConfigurationHandle,
    IN PNDIS_STRING Keyword,
    IN NDIS_PARAMETER_TYPE ParameterType);

DECLSPEC_IMPORT VOID NTAPI NdisReadNetworkAddress(
    OUT PNDIS_STATUS Status,
    OUT PVOID *NetworkAddress,
    OUT PUINT NetworkAddressLength,
    IN NDIS_HANDLE ConfigurationHandle);

DECLSPEC_IMPORT NDIS_STATUS NTAPI NdisAllocateMemoryWithTag(
    OUT PVOID *VirtualAddress,
    IN UINT Length,
    IN ULONG Tag);

DECLSPEC_IMPORT VOID NTAPI NdisFreeMemory(
    IN PVOID VirtualAddress,
    IN UINT Length,
    IN UINT MemoryFlags);

DECLSPEC_IMPORT BOOLEAN NTAPI NdisMSynchronizeWithInterrupt(
    IN PNDIS_MINIPORT_INTERRUPT Interrupt,
    IN PNDIS_SYNCHRONIZE_ROUTINE SynchronizeFunction,
    IN PVOID SynchronizeContext);

DECLSPEC_IMPORT VOID NTAPI NdisQueryBufferSafe(
    IN PNDIS_BUFFER Buffer,
    OUT PVOID *VirtualAddress,
    OUT PUINT Length,
    IN UINT Priority);

DECLSPEC_IMPORT VOID NTAPI NdisGetFirstBufferFromPacketSafe(
    IN PNDIS_PACKET Packet,
    OUT PNDIS_BUFFER *FirstBuffer,
    OUT PVOID *FirstBufferVA,
    OUT PUINT FirstBufferLength,
    OUT PUINT TotalBufferLength,
    IN UINT Priority);

#else
#include <ndis.h>
#endif /* __MINGW32__ */

#endif /* VIBENE2K_NDIS_H */
