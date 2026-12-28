/*
 * NT 5.1 (Windows XP) QoS Packet Scheduler (net/qos/psched)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/qos.h:
 *       SERVICETYPE_*, QOS_NOT_SPECIFIED, POSITIVE_INFINITY_RATE,
 *       TC_NONCONF_*, QOS_OBJECT_*, FLOWSPEC
 *   - public/internal/net/inc/ntddtc.h:
 *       QOS_STATUS_INVALID_* error codes
 *   - net/qos/psched/sys/globals.h:
 *       PS_IP_SERVICETYPE_CONFORMING_*_DEFAULT,
 *       PS_IP_SERVICETYPE_NONCONFORMING_*_DEFAULT,
 *       PS_USER_SERVICETYPE_*_DEFAULT,
 *       PS_IP_DS_CODEPOINT_MASK, PREC_MAX_VALUE, USER_PRIORITY_MAX_VALUE,
 *       NUM_TC_SERVICETYPES, DEFAULT_ISSLOW_*
 *   - net/qos/psched/sys/cmvc.c:
 *       ValidateFlowspec (ServiceType, TokenRate, PeakBandwidth, SDMode,
 *       ShapingRate, 802.1p TrafficClass, DSCP DSClass)
 *   - net/qos/psched/sys/conformr.c:
 *       Token Bucket Conformer (TbcInitializePipe, TbcCreateFlow,
 *       TbcModifyFlow, TbcDeleteFlow, TbcSubmitPacket, EARNED_CREDITS,
 *       TIME_TO_EARN_CREDITS, TIME_TO_SEND, PACKET_IS_CONFORMING,
 *       MAX_TIME_FOR_PACKETS_IN_SHAPER, peak conformance, SD modes)
 *   - net/qos/psched/sys/drrseq.c:
 *       Priority/DRR Sequencer (DrrSeqInitializePipe, AdjustFlowQuanta,
 *       DrrSeqCreateFlow, DrrSeqModifyFlow, DrrSeqDeleteFlow,
 *       DrrSeqSubmitPacket, DequeuePackets, RELATIVE_PRIORITIES,
 *       PRIORITY_GROUPS, INTERNAL_PRIORITIES, DEFAULT_MIN_QUANTUM)
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;
typedef uint32_t SERVICETYPE;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

/* ---- Status codes (public/internal/net/inc/ntddtc.h) ---- */

#define STATUS_SUCCESS                      ((NTSTATUS)0x00000000U)
#define STATUS_UNSUCCESSFUL                 ((NTSTATUS)0xC0000001U)
#define STATUS_INVALID_PARAMETER            ((NTSTATUS)0xC000000DU)
#define STATUS_INSUFFICIENT_RESOURCES       ((NTSTATUS)0xC000009AU)

#define QOS_STATUS_INVALID_SERVICE_TYPE     ((NTSTATUS)0xC0020080U)
#define QOS_STATUS_INVALID_TOKEN_RATE       ((NTSTATUS)0xC0020081U)
#define QOS_STATUS_INVALID_PEAK_RATE        ((NTSTATUS)0xC0020082U)
#define QOS_STATUS_INVALID_SD_MODE          ((NTSTATUS)0xC0020083U)
#define QOS_STATUS_INVALID_QOS_PRIORITY     ((NTSTATUS)0xC0020084U)
#define QOS_STATUS_INVALID_TRAFFIC_CLASS    ((NTSTATUS)0xC0020085U)
#define QOS_STATUS_TC_OBJECT_LENGTH_INVALID ((NTSTATUS)0xC0020086U)
#define QOS_STATUS_INVALID_FLOW_MODE        ((NTSTATUS)0xC0020087U)
#define QOS_STATUS_INVALID_DIFFSERV_FLOW    ((NTSTATUS)0xC0020088U)
#define QOS_STATUS_INVALID_SHAPE_RATE       ((NTSTATUS)0xC0020090U)
#define QOS_STATUS_INVALID_DS_CLASS         ((NTSTATUS)0xC0020091U)

/* ---- Service types (public/sdk/inc/qos.h) ---- */

#define SERVICETYPE_NOTRAFFIC               0x00000000U
#define SERVICETYPE_BESTEFFORT              0x00000001U
#define SERVICETYPE_CONTROLLEDLOAD          0x00000002U
#define SERVICETYPE_GUARANTEED              0x00000003U
#define SERVICETYPE_NETWORK_UNAVAILABLE     0x00000004U
#define SERVICETYPE_GENERAL_INFORMATION     0x00000005U
#define SERVICETYPE_NOCHANGE                0x00000006U
#define SERVICETYPE_NONCONFORMING           0x00000009U
#define SERVICETYPE_NETWORK_CONTROL         0x0000000AU
#define SERVICETYPE_QUALITATIVE             0x0000000DU

#define QOS_NOT_SPECIFIED                   0xFFFFFFFFU
#define POSITIVE_INFINITY_RATE              0xFFFFFFFEU

/* Shape/Discard modes (public/sdk/inc/qos.h) */
#define TC_NONCONF_BORROW                   0U
#define TC_NONCONF_SHAPE                    1U
#define TC_NONCONF_DISCARD                  2U
#define TC_NONCONF_BORROW_PLUS              3U

/* Pipe flags (net/qos/inc/pktsched.h) */
#define PS_DISABLE_DRR                      2U
#define PS_INTERMEDIATE_SYS                 4U

/* DSCP and 802.1p defaults (net/qos/psched/sys/globals.h) */
#define PS_IP_SERVICETYPE_CONFORMING_BESTEFFORT_DEFAULT          0U
#define PS_IP_SERVICETYPE_CONFORMING_CONTROLLEDLOAD_DEFAULT      0x18U
#define PS_IP_SERVICETYPE_CONFORMING_GUARANTEED_DEFAULT          0x28U
#define PS_IP_SERVICETYPE_CONFORMING_QUALITATIVE_DEFAULT         0U
#define PS_IP_SERVICETYPE_CONFORMING_NETWORK_CONTROL_DEFAULT     0x30U
#define PS_IP_SERVICETYPE_CONFORMING_TCPTRAFFIC_DEFAULT          0U

#define PS_IP_SERVICETYPE_NONCONFORMING_BESTEFFORT_DEFAULT       0U
#define PS_IP_SERVICETYPE_NONCONFORMING_CONTROLLEDLOAD_DEFAULT   0U
#define PS_IP_SERVICETYPE_NONCONFORMING_GUARANTEED_DEFAULT       0U
#define PS_IP_SERVICETYPE_NONCONFORMING_QUALITATIVE_DEFAULT      0U
#define PS_IP_SERVICETYPE_NONCONFORMING_NETWORK_CONTROL_DEFAULT  0U
#define PS_IP_SERVICETYPE_NONCONFORMING_TCPTRAFFIC_DEFAULT       0U

#define PS_IP_DS_CODEPOINT_MASK             0x03U
#define PREC_MAX_VALUE                      0x3FU

#define PS_USER_SERVICETYPE_NONCONFORMING_DEFAULT   1U
#define PS_USER_SERVICETYPE_BESTEFFORT_DEFAULT      0U
#define PS_USER_SERVICETYPE_CONTROLLEDLOAD_DEFAULT  4U
#define PS_USER_SERVICETYPE_GUARANTEED_DEFAULT      5U
#define PS_USER_SERVICETYPE_QUALITATIVE_DEFAULT     0U
#define PS_USER_SERVICETYPE_NETWORK_CONTROL_DEFAULT 7U
#define PS_USER_SERVICETYPE_TCPTRAFFIC_DEFAULT      0U
#define USER_PRIORITY_MAX_VALUE                     7U

#define NUM_TC_SERVICETYPES                 6U

/* Time scale: NT 100-ns units per second */
#define OS_TIME_SCALE                       10000000ULL
#define MSIN100NS                           10000ULL
#define MAX_TIME_FOR_PACKETS_IN_SHAPER_MS   250000ULL

/* Token bucket conformer macros (net/qos/psched/sys/conformr.c) */
#define TBC_EARNED_CREDITS(_t, _r) \
    ((ULONGLONG)(((ULONGLONG)(_t) * (ULONGLONG)(_r)) / OS_TIME_SCALE))

#define TBC_TIME_TO_EARN_CREDITS(_c, _r) \
    ((LONGLONG)(((ULONGLONG)(_c) * OS_TIME_SCALE) / (ULONGLONG)(_r)))

#define TBC_TIME_TO_SEND(_c, _r) \
    ((LONGLONG)(((ULONGLONG)(_c) * OS_TIME_SCALE) / (ULONGLONG)(_r)))

#define TBC_PACKET_IS_CONFORMING(_ttime, _curtime, _r) \
    (((LONGLONG)(_ttime) - (LONGLONG)(_curtime)) <= (LONGLONG)(_r))

/* Submit results */
#define TBC_SUBMIT_CONFORMING               0U
#define TBC_SUBMIT_NONCONF_BORROW           1U
#define TBC_SUBMIT_SHAPED                   2U
#define TBC_SUBMIT_DISCARDED                3U
#define TBC_SUBMIT_ERROR                    0xFFFFFFFFU

/* DRR Sequencer constants (net/qos/psched/sys/drrseq.c) */
#define RELATIVE_PRIORITIES                 8U
#define PRIORITY_GROUPS                     (NUM_TC_SERVICETYPES - 1U)
#define INTERNAL_PRIORITIES                 (((PRIORITY_GROUPS - 2U) * RELATIVE_PRIORITIES) + 2U)
#define DEFAULT_MIN_QUANTUM                 1500U

#define PRIORITY_GROUP_NON_CONFORMING       0U
#define PRIORITY_GROUP_BEST_EFFORT          1U
#define PRIORITY_GROUP_CONTROLLED_LOAD      2U
#define PRIORITY_GROUP_GUARANTEED           3U
#define PRIORITY_GROUP_NETWORK_CONTROL      4U

/* Static pool limits */
#define MAX_TBC_PIPES                       4U
#define MAX_TBC_FLOWS                       64U
#define MAX_DSEQ_PIPES                      4U
#define MAX_DSEQ_FLOWS                      64U
#define MAX_DSEQ_PACKETS                    512U
#define INVALID_IDX                         0xFFFFFFFFU

/* ---- Internal static pool structures ---- */

typedef struct _TBC_PIPE {
    BOOLEAN InUse;
    ULONG MaxPacket;
    ULONG HeaderLength;
    ULONG TimerResolution;
    ULONG ControlledLoadMode;
    ULONG GuaranteedMode;
    ULONG NetworkControlMode;
    ULONG QualitativeMode;
    BOOLEAN IntermediateSystem;
    ULONG NonconformingPacketsScheduled;
    ULONG DroppedPackets;
    ULONG ShapedPackets;
} TBC_PIPE;

typedef struct _TBC_FLOW {
    BOOLEAN InUse;
    ULONG PipeId;
    ULONG ServiceType;
    ULONG Mode;
    BOOLEAN Shape;
    BOOLEAN NoConformance;
    ULONG TokenRate;
    ULONG Capacity;
    ULONG PeakRate;
    ULONG MinPolicedUnit;
    LONGLONG LastConformanceTime;
    LONGLONG PeakConformanceTime;
    ULONG LastConformanceCredits;
    ULONG NonconformingPacketsScheduled;
    ULONG DroppedPackets;
    ULONG ShapedPackets;
    ULONG ConformingPackets;
    LONGLONG LastPacketConformanceTime;
    LONGLONG LastPacketDelayTime;
    ULONG LastSubmitResult;
} TBC_FLOW;

typedef struct _DSEQ_PACKET {
    BOOLEAN InUse;
    ULONG PacketId;
    ULONG PacketLength;
    LONGLONG ConformanceTime;
    ULONG Next;
    ULONG Prev;
} DSEQ_PACKET;

typedef struct _DSEQ_FLOW {
    BOOLEAN InUse;
    BOOLEAN Active;
    ULONG PipeId;
    ULONG ServiceType;
    ULONG TokenRate;
    ULONG BucketSize;
    ULONG UserPriority;
    ULONG Priority;
    ULONG PriorityGroup;
    ULONG Quantum;
    ULONG DeficitCounter;
    LONGLONG PacketSendTime;
    LONGLONG LastConformanceTime;
    ULONG ActiveListIdx;
    ULONG ActiveNext;
    ULONG ActivePrev;
    ULONG PktHead;
    ULONG PktTail;
    ULONG PacketsInSequencer;
} DSEQ_FLOW;

typedef struct _DSEQ_PIPE {
    BOOLEAN InUse;
    ULONG Flags;
    ULONG Bandwidth;
    ULONG MinimumQuantum;
    ULONG MinimumRate;
    ULONG TimerResolution;
    ULONG PriorityLevels[PRIORITY_GROUPS];
    ULONG StartPriority[PRIORITY_GROUPS];
    ULONG ActiveFlowCount[PRIORITY_GROUPS];
    ULONG ActiveHead[INTERNAL_PRIORITIES];
    ULONG ActiveTail[INTERNAL_PRIORITIES];
    ULONG TotalActiveFlows;
    ULONG PacketsInSequencer;
    ULONG LastDeqPacketId;
    ULONG LastDeqFlowId;
    ULONG LastDeqPriority;
    ULONG LastDeqLength;
    BOOLEAN LastDeqNonConforming;
} DSEQ_PIPE;

static TBC_PIPE g_TbcPipes[MAX_TBC_PIPES];
static TBC_FLOW g_TbcFlows[MAX_TBC_FLOWS];
static DSEQ_PIPE g_DseqPipes[MAX_DSEQ_PIPES];
static DSEQ_FLOW g_DseqFlows[MAX_DSEQ_FLOWS];
static DSEQ_PACKET g_DseqPackets[MAX_DSEQ_PACKETS];

/* ---- Internal helpers ---- */

static void ZeroBytes(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void DseqActiveAppend(DSEQ_PIPE *pipe, ULONG prio, ULONG flowId) {
    DSEQ_FLOW *flow = &g_DseqFlows[flowId];
    flow->Active = TRUE;
    flow->ActiveListIdx = prio;
    flow->ActiveNext = INVALID_IDX;
    flow->ActivePrev = pipe->ActiveTail[prio];
    if (pipe->ActiveTail[prio] != INVALID_IDX) {
        g_DseqFlows[pipe->ActiveTail[prio]].ActiveNext = flowId;
    } else {
        pipe->ActiveHead[prio] = flowId;
    }
    pipe->ActiveTail[prio] = flowId;
}

static void DseqActiveRemove(DSEQ_PIPE *pipe, ULONG flowId) {
    DSEQ_FLOW *flow = &g_DseqFlows[flowId];
    ULONG prio = flow->ActiveListIdx;
    if (!flow->Active) {
        return;
    }
    if (flow->ActivePrev != INVALID_IDX) {
        g_DseqFlows[flow->ActivePrev].ActiveNext = flow->ActiveNext;
    } else {
        pipe->ActiveHead[prio] = flow->ActiveNext;
    }
    if (flow->ActiveNext != INVALID_IDX) {
        g_DseqFlows[flow->ActiveNext].ActivePrev = flow->ActivePrev;
    } else {
        pipe->ActiveTail[prio] = flow->ActivePrev;
    }
    flow->Active = FALSE;
    flow->ActiveNext = INVALID_IDX;
    flow->ActivePrev = INVALID_IDX;
}

static ULONG DseqPacketAlloc(ULONG packetId, ULONG length, LONGLONG confTime) {
    ULONG i;
    for (i = 0; i < MAX_DSEQ_PACKETS; i++) {
        if (!g_DseqPackets[i].InUse) {
            g_DseqPackets[i].InUse = TRUE;
            g_DseqPackets[i].PacketId = packetId;
            g_DseqPackets[i].PacketLength = length;
            g_DseqPackets[i].ConformanceTime = confTime;
            g_DseqPackets[i].Next = INVALID_IDX;
            g_DseqPackets[i].Prev = INVALID_IDX;
            return i;
        }
    }
    return INVALID_IDX;
}

static void DseqPacketFree(ULONG idx) {
    if (idx < MAX_DSEQ_PACKETS) {
        g_DseqPackets[idx].InUse = FALSE;
        g_DseqPackets[idx].Next = INVALID_IDX;
        g_DseqPackets[idx].Prev = INVALID_IDX;
    }
}

static void DseqFlowPktAppend(DSEQ_FLOW *flow, ULONG pktIdx) {
    DSEQ_PACKET *pkt = &g_DseqPackets[pktIdx];
    pkt->Next = INVALID_IDX;
    pkt->Prev = flow->PktTail;
    if (flow->PktTail != INVALID_IDX) {
        g_DseqPackets[flow->PktTail].Next = pktIdx;
    } else {
        flow->PktHead = pktIdx;
    }
    flow->PktTail = pktIdx;
}

static ULONG DseqFlowPktPopHead(DSEQ_FLOW *flow) {
    ULONG idx = flow->PktHead;
    if (idx == INVALID_IDX) {
        return INVALID_IDX;
    }
    flow->PktHead = g_DseqPackets[idx].Next;
    if (flow->PktHead != INVALID_IDX) {
        g_DseqPackets[flow->PktHead].Prev = INVALID_IDX;
    } else {
        flow->PktTail = INVALID_IDX;
    }
    g_DseqPackets[idx].Next = INVALID_IDX;
    g_DseqPackets[idx].Prev = INVALID_IDX;
    return idx;
}

static BOOLEAN DseqPacketIsConforming(
    const DSEQ_FLOW *flow,
    const DSEQ_PACKET *pkt,
    LONGLONG curTime,
    ULONG timerRes
) {
    return (flow->PacketSendTime <= (curTime + (LONGLONG)timerRes)) &&
           (pkt->PacketLength <= flow->BucketSize);
}

static void DseqAdjustLastPacketTime(DSEQ_FLOW *flow, LONGLONG curTime, ULONG timerRes) {
    if (curTime > (flow->PacketSendTime + (LONGLONG)timerRes)) {
        if (curTime > (flow->LastConformanceTime - (LONGLONG)timerRes)) {
            flow->PacketSendTime = flow->LastConformanceTime;
        } else {
            flow->PacketSendTime = curTime;
        }
    }
}

static ULONG ServiceTypeToPriorityGroupInternal(SERVICETYPE serviceType) {
    switch (serviceType) {
        case SERVICETYPE_CONTROLLEDLOAD:
            return PRIORITY_GROUP_CONTROLLED_LOAD;
        case SERVICETYPE_GUARANTEED:
            return PRIORITY_GROUP_GUARANTEED;
        case SERVICETYPE_NETWORK_CONTROL:
            return PRIORITY_GROUP_NETWORK_CONTROL;
        case SERVICETYPE_NONCONFORMING:
            return PRIORITY_GROUP_NON_CONFORMING;
        case SERVICETYPE_BESTEFFORT:
        case SERVICETYPE_QUALITATIVE:
        default:
            return PRIORITY_GROUP_BEST_EFFORT;
    }
}

static ULONG DefaultSdModeForService(const TBC_PIPE *pipe, SERVICETYPE serviceType) {
    switch (serviceType) {
        case SERVICETYPE_CONTROLLEDLOAD:
            return pipe->ControlledLoadMode;
        case SERVICETYPE_GUARANTEED:
            return pipe->GuaranteedMode;
        case SERVICETYPE_NETWORK_CONTROL:
            return pipe->NetworkControlMode;
        case SERVICETYPE_QUALITATIVE:
            return pipe->QualitativeMode;
        default:
            return TC_NONCONF_BORROW;
    }
}

static void DseqAdjustFlowQuanta(DSEQ_PIPE *pipe, ULONG pipeId, ULONG minRate) {
    ULONG i;
    if (minRate == QOS_NOT_SPECIFIED) {
        if (pipe->Bandwidth != 0) {
            minRate = pipe->Bandwidth;
        }
        for (i = 0; i < MAX_DSEQ_FLOWS; i++) {
            DSEQ_FLOW *f = &g_DseqFlows[i];
            if (!f->InUse || f->PipeId != pipeId) {
                continue;
            }
            if ((f->TokenRate < minRate) &&
                (f->PriorityGroup > PRIORITY_GROUP_BEST_EFFORT) &&
                (f->PriorityGroup != PRIORITY_GROUP_NETWORK_CONTROL)) {
                minRate = f->TokenRate;
            }
        }
    }
    if (minRate == 0 || minRate == QOS_NOT_SPECIFIED) {
        minRate = (pipe->Bandwidth > 0) ? pipe->Bandwidth : 1U;
    }
    for (i = 0; i < MAX_DSEQ_FLOWS; i++) {
        DSEQ_FLOW *f = &g_DseqFlows[i];
        if (!f->InUse || f->PipeId != pipeId) {
            continue;
        }
        if ((f->TokenRate == QOS_NOT_SPECIFIED) ||
            (f->PriorityGroup == PRIORITY_GROUP_NETWORK_CONTROL) ||
            (f->PriorityGroup <= PRIORITY_GROUP_BEST_EFFORT)) {
            f->Quantum = pipe->MinimumQuantum;
        } else {
            ULONGLONG q = ((ULONGLONG)f->TokenRate * (ULONGLONG)pipe->MinimumQuantum) / (ULONGLONG)minRate;
            f->Quantum = (q == 0) ? 1U : (ULONG)q;
        }
    }
    pipe->MinimumRate = minRate;
}

/* ---- Global reset ---- */

WASM_EXPORT void PsResetAll(void) {
    ZeroBytes(g_TbcPipes, sizeof(g_TbcPipes));
    ZeroBytes(g_TbcFlows, sizeof(g_TbcFlows));
    ZeroBytes(g_DseqPipes, sizeof(g_DseqPipes));
    ZeroBytes(g_DseqFlows, sizeof(g_DseqFlows));
    ZeroBytes(g_DseqPackets, sizeof(g_DseqPackets));
}

/* ---- FLOWSPEC validation (net/qos/psched/sys/cmvc.c ValidateFlowspec) ---- */

WASM_EXPORT NTSTATUS PsValidateFlowspec(
    SERVICETYPE serviceType,
    ULONG tokenRate,
    ULONG tokenBucketSize,
    ULONG peakBandwidth,
    ULONG sdMode,
    ULONG shapingRate,
    ULONG userPriority,
    ULONG dsClass
) {
    (void)tokenBucketSize;

    if (userPriority != QOS_NOT_SPECIFIED && userPriority > USER_PRIORITY_MAX_VALUE) {
        return QOS_STATUS_INVALID_TRAFFIC_CLASS;
    }

    if (dsClass != QOS_NOT_SPECIFIED && dsClass > PREC_MAX_VALUE) {
        return QOS_STATUS_INVALID_DS_CLASS;
    }

    if (shapingRate != QOS_NOT_SPECIFIED && shapingRate == 0) {
        return QOS_STATUS_INVALID_SHAPE_RATE;
    }

    if (sdMode != QOS_NOT_SPECIFIED) {
        if (sdMode > TC_NONCONF_BORROW_PLUS) {
            return QOS_STATUS_INVALID_SD_MODE;
        }
        if ((sdMode > TC_NONCONF_BORROW) && (tokenRate == QOS_NOT_SPECIFIED)) {
            return QOS_STATUS_INVALID_TOKEN_RATE;
        }
    }

    if (peakBandwidth != QOS_NOT_SPECIFIED) {
        if (tokenRate == QOS_NOT_SPECIFIED) {
            return QOS_STATUS_INVALID_PEAK_RATE;
        }
        if (tokenRate > peakBandwidth) {
            return QOS_STATUS_INVALID_PEAK_RATE;
        }
    }

    if (tokenRate == 0) {
        return QOS_STATUS_INVALID_TOKEN_RATE;
    }

    switch (serviceType) {
        case SERVICETYPE_BESTEFFORT:
        case SERVICETYPE_NETWORK_CONTROL:
        case SERVICETYPE_QUALITATIVE:
            break;

        case SERVICETYPE_CONTROLLEDLOAD:
        case SERVICETYPE_GUARANTEED:
            if (tokenRate == QOS_NOT_SPECIFIED) {
                return QOS_STATUS_INVALID_TOKEN_RATE;
            }
            break;

        default:
            return QOS_STATUS_INVALID_SERVICE_TYPE;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS PsValidatePriority(ULONG sendPriority, ULONG recvPriority) {
    if (sendPriority > USER_PRIORITY_MAX_VALUE || recvPriority > USER_PRIORITY_MAX_VALUE) {
        return QOS_STATUS_INVALID_QOS_PRIORITY;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT BOOLEAN PsValidateAdmission(
    ULONG remainingBandwidth,
    ULONG nonBestEffortLimit,
    ULONG requestedRate,
    SERVICETYPE serviceType
) {
    if (serviceType == SERVICETYPE_BESTEFFORT ||
        serviceType == SERVICETYPE_QUALITATIVE ||
        serviceType == SERVICETYPE_NETWORK_CONTROL) {
        return TRUE;
    }
    if (requestedRate == QOS_NOT_SPECIFIED || requestedRate == 0) {
        return FALSE;
    }
    if (requestedRate > remainingBandwidth) {
        return FALSE;
    }
    if (requestedRate > nonBestEffortLimit) {
        return FALSE;
    }
    return TRUE;
}

/* ---- DSCP / 802.1p / TOS mapping (net/qos/psched/sys/globals.h) ---- */

WASM_EXPORT BYTE PsGetDefaultDscp(SERVICETYPE serviceType, BYTE conforming) {
    if (conforming) {
        switch (serviceType) {
            case SERVICETYPE_CONTROLLEDLOAD:
                return PS_IP_SERVICETYPE_CONFORMING_CONTROLLEDLOAD_DEFAULT;
            case SERVICETYPE_GUARANTEED:
                return PS_IP_SERVICETYPE_CONFORMING_GUARANTEED_DEFAULT;
            case SERVICETYPE_NETWORK_CONTROL:
                return PS_IP_SERVICETYPE_CONFORMING_NETWORK_CONTROL_DEFAULT;
            case SERVICETYPE_QUALITATIVE:
                return PS_IP_SERVICETYPE_CONFORMING_QUALITATIVE_DEFAULT;
            case SERVICETYPE_BESTEFFORT:
            default:
                return PS_IP_SERVICETYPE_CONFORMING_BESTEFFORT_DEFAULT;
        }
    }
    switch (serviceType) {
        case SERVICETYPE_CONTROLLEDLOAD:
            return PS_IP_SERVICETYPE_NONCONFORMING_CONTROLLEDLOAD_DEFAULT;
        case SERVICETYPE_GUARANTEED:
            return PS_IP_SERVICETYPE_NONCONFORMING_GUARANTEED_DEFAULT;
        case SERVICETYPE_NETWORK_CONTROL:
            return PS_IP_SERVICETYPE_NONCONFORMING_NETWORK_CONTROL_DEFAULT;
        case SERVICETYPE_QUALITATIVE:
            return PS_IP_SERVICETYPE_NONCONFORMING_QUALITATIVE_DEFAULT;
        case SERVICETYPE_BESTEFFORT:
        default:
            return PS_IP_SERVICETYPE_NONCONFORMING_BESTEFFORT_DEFAULT;
    }
}

WASM_EXPORT BYTE PsGetDefaultUserPriority(SERVICETYPE serviceType, BYTE conforming) {
    if (!conforming) {
        return PS_USER_SERVICETYPE_NONCONFORMING_DEFAULT;
    }
    switch (serviceType) {
        case SERVICETYPE_CONTROLLEDLOAD:
            return PS_USER_SERVICETYPE_CONTROLLEDLOAD_DEFAULT;
        case SERVICETYPE_GUARANTEED:
            return PS_USER_SERVICETYPE_GUARANTEED_DEFAULT;
        case SERVICETYPE_NETWORK_CONTROL:
            return PS_USER_SERVICETYPE_NETWORK_CONTROL_DEFAULT;
        case SERVICETYPE_NONCONFORMING:
            return PS_USER_SERVICETYPE_NONCONFORMING_DEFAULT;
        case SERVICETYPE_QUALITATIVE:
            return PS_USER_SERVICETYPE_QUALITATIVE_DEFAULT;
        case SERVICETYPE_BESTEFFORT:
        default:
            return PS_USER_SERVICETYPE_BESTEFFORT_DEFAULT;
    }
}

WASM_EXPORT BYTE PsDscpToTos(BYTE dscp) {
    return (BYTE)((dscp & PREC_MAX_VALUE) << 2);
}

WASM_EXPORT BYTE PsTosToDscp(BYTE tos) {
    return (BYTE)((tos >> 2) & PREC_MAX_VALUE);
}

WASM_EXPORT BYTE PsStampTosPreserveEcn(BYTE origTos, BYTE newDscp) {
    return (BYTE)((origTos & PS_IP_DS_CODEPOINT_MASK) | ((newDscp & PREC_MAX_VALUE) << 2));
}

WASM_EXPORT BOOLEAN PsValidateDscp(BYTE dscp) {
    return (BOOLEAN)(dscp <= PREC_MAX_VALUE);
}

WASM_EXPORT BOOLEAN PsValidateUserPriority(BYTE priority) {
    return (BOOLEAN)(priority <= USER_PRIORITY_MAX_VALUE);
}

WASM_EXPORT ULONG PsServiceTypeToPriorityGroup(SERVICETYPE serviceType) {
    return ServiceTypeToPriorityGroupInternal(serviceType);
}

/* ---- Pure token bucket math helpers (net/qos/psched/sys/conformr.c) ---- */

WASM_EXPORT ULONG PsTbcEarnedCredits(ULONGLONG deltaTime100ns, ULONG tokenRate) {
    if (tokenRate == 0 || tokenRate == QOS_NOT_SPECIFIED) {
        return 0;
    }
    return (ULONG)TBC_EARNED_CREDITS(deltaTime100ns, tokenRate);
}

WASM_EXPORT LONGLONG PsTbcTimeToEarnCredits(ULONG credits, ULONG tokenRate) {
    if (tokenRate == 0 || tokenRate == QOS_NOT_SPECIFIED) {
        return 0;
    }
    return TBC_TIME_TO_EARN_CREDITS(credits, tokenRate);
}

WASM_EXPORT LONGLONG PsTbcTimeToSend(ULONG packetLength, ULONG rate) {
    if (rate == 0 || rate == QOS_NOT_SPECIFIED) {
        return 0;
    }
    return TBC_TIME_TO_SEND(packetLength, rate);
}

WASM_EXPORT BOOLEAN PsTbcIsPacketConforming(
    LONGLONG conformanceTime100ns,
    LONGLONG currentTime100ns,
    ULONG timerResolution100ns
) {
    return (BOOLEAN)TBC_PACKET_IS_CONFORMING(
        conformanceTime100ns, currentTime100ns, timerResolution100ns);
}

/* ---- Token Bucket Conformer pipe and flow pool ---- */

WASM_EXPORT ULONG PsTbcInitPipe(
    ULONG maxPacket,
    ULONG headerLength,
    ULONG timerResolution100ns,
    BYTE intermediateSystem
) {
    ULONG i;
    for (i = 0; i < MAX_TBC_PIPES; i++) {
        if (!g_TbcPipes[i].InUse) {
            TBC_PIPE *p = &g_TbcPipes[i];
            ZeroBytes(p, sizeof(*p));
            p->InUse = TRUE;
            p->MaxPacket = (maxPacket > 0) ? maxPacket : DEFAULT_MIN_QUANTUM;
            p->HeaderLength = headerLength;
            p->TimerResolution = timerResolution100ns / 2U;
            p->ControlledLoadMode = TC_NONCONF_BORROW;
            p->GuaranteedMode = TC_NONCONF_BORROW;
            p->NetworkControlMode = TC_NONCONF_BORROW;
            p->QualitativeMode = TC_NONCONF_BORROW;
            p->IntermediateSystem = (BOOLEAN)(intermediateSystem != 0);
            return i;
        }
    }
    return INVALID_IDX;
}

WASM_EXPORT NTSTATUS PsTbcSetPipeDefaultSdMode(ULONG pipeId, SERVICETYPE serviceType, ULONG sdMode) {
    TBC_PIPE *p;
    if (pipeId >= MAX_TBC_PIPES || !g_TbcPipes[pipeId].InUse) {
        return STATUS_INVALID_PARAMETER;
    }
    if (sdMode > TC_NONCONF_BORROW_PLUS) {
        return QOS_STATUS_INVALID_SD_MODE;
    }
    p = &g_TbcPipes[pipeId];
    switch (serviceType) {
        case SERVICETYPE_CONTROLLEDLOAD:
            p->ControlledLoadMode = sdMode;
            break;
        case SERVICETYPE_GUARANTEED:
            p->GuaranteedMode = sdMode;
            break;
        case SERVICETYPE_NETWORK_CONTROL:
            p->NetworkControlMode = sdMode;
            break;
        case SERVICETYPE_QUALITATIVE:
            p->QualitativeMode = sdMode;
            break;
        default:
            return QOS_STATUS_INVALID_SERVICE_TYPE;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG PsTbcCreateFlow(
    ULONG pipeId,
    SERVICETYPE serviceType,
    ULONG tokenRate,
    ULONG tokenBucketSize,
    ULONG peakRate,
    ULONG minPolicedUnit,
    ULONG sdMode,
    LONGLONG currentTime100ns
) {
    ULONG i;
    TBC_PIPE *pipe;
    TBC_FLOW *flow;
    ULONG mode;
    ULONG capacity;

    if (pipeId >= MAX_TBC_PIPES || !g_TbcPipes[pipeId].InUse) {
        return INVALID_IDX;
    }
    if (PsValidateFlowspec(
            serviceType,
            tokenRate,
            tokenBucketSize,
            peakRate,
            sdMode,
            QOS_NOT_SPECIFIED,
            QOS_NOT_SPECIFIED,
            QOS_NOT_SPECIFIED) != STATUS_SUCCESS) {
        return INVALID_IDX;
    }

    pipe = &g_TbcPipes[pipeId];
    for (i = 0; i < MAX_TBC_FLOWS; i++) {
        if (!g_TbcFlows[i].InUse) {
            flow = &g_TbcFlows[i];
            ZeroBytes(flow, sizeof(*flow));
            flow->InUse = TRUE;
            flow->PipeId = pipeId;
            flow->ServiceType = serviceType;
            flow->TokenRate = tokenRate;
            flow->PeakRate = peakRate;
            flow->MinPolicedUnit = (minPolicedUnit == QOS_NOT_SPECIFIED) ? 0U : minPolicedUnit;

            if (tokenBucketSize == QOS_NOT_SPECIFIED) {
                ULONG rateDiv100 = (tokenRate == QOS_NOT_SPECIFIED) ? 0U : (tokenRate / 100U);
                capacity = (pipe->MaxPacket > rateDiv100) ? pipe->MaxPacket : rateDiv100;
            } else {
                capacity = tokenBucketSize;
            }
            flow->Capacity = capacity;

            mode = (sdMode == QOS_NOT_SPECIFIED)
                ? DefaultSdModeForService(pipe, serviceType)
                : sdMode;
            flow->Mode = mode;

            flow->NoConformance = (BOOLEAN)(
                (mode == TC_NONCONF_BORROW_PLUS) ||
                (tokenRate == QOS_NOT_SPECIFIED));

            flow->LastConformanceTime = currentTime100ns;
            flow->PeakConformanceTime = currentTime100ns;
            flow->LastConformanceCredits = capacity;

            if (mode == TC_NONCONF_SHAPE) {
                flow->Shape = TRUE;
            } else if ((peakRate != QOS_NOT_SPECIFIED) &&
                       (mode != TC_NONCONF_BORROW_PLUS) &&
                       !pipe->IntermediateSystem) {
                flow->Shape = TRUE;
            } else {
                flow->Shape = FALSE;
            }

            return i;
        }
    }
    return INVALID_IDX;
}

WASM_EXPORT NTSTATUS PsTbcModifyFlow(
    ULONG flowId,
    ULONG tokenRate,
    ULONG tokenBucketSize,
    ULONG peakRate,
    ULONG sdMode
) {
    TBC_FLOW *flow;
    TBC_PIPE *pipe;
    ULONG mode;
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return STATUS_INVALID_PARAMETER;
    }
    flow = &g_TbcFlows[flowId];
    pipe = &g_TbcPipes[flow->PipeId];
    if (PsValidateFlowspec(
            flow->ServiceType,
            tokenRate,
            tokenBucketSize,
            peakRate,
            sdMode,
            QOS_NOT_SPECIFIED,
            QOS_NOT_SPECIFIED,
            QOS_NOT_SPECIFIED) != STATUS_SUCCESS) {
        return STATUS_INVALID_PARAMETER;
    }
    flow->TokenRate = tokenRate;
    flow->PeakRate = peakRate;
    if (tokenBucketSize == QOS_NOT_SPECIFIED) {
        ULONG rateDiv100 = (tokenRate == QOS_NOT_SPECIFIED) ? 0U : (tokenRate / 100U);
        flow->Capacity = (pipe->MaxPacket > rateDiv100) ? pipe->MaxPacket : rateDiv100;
    } else {
        flow->Capacity = tokenBucketSize;
    }
    if (flow->LastConformanceCredits > flow->Capacity) {
        flow->LastConformanceCredits = flow->Capacity;
    }
    mode = (sdMode == QOS_NOT_SPECIFIED)
        ? DefaultSdModeForService(pipe, flow->ServiceType)
        : sdMode;
    flow->Mode = mode;
    flow->NoConformance = (BOOLEAN)(
        (mode == TC_NONCONF_BORROW_PLUS) ||
        (tokenRate == QOS_NOT_SPECIFIED));
    if (mode == TC_NONCONF_SHAPE) {
        flow->Shape = TRUE;
    } else if ((peakRate != QOS_NOT_SPECIFIED) &&
               (mode != TC_NONCONF_BORROW_PLUS) &&
               !pipe->IntermediateSystem) {
        flow->Shape = TRUE;
    } else {
        flow->Shape = FALSE;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT void PsTbcDeleteFlow(ULONG flowId) {
    if (flowId < MAX_TBC_FLOWS) {
        g_TbcFlows[flowId].InUse = FALSE;
    }
}

WASM_EXPORT ULONG PsTbcSubmitPacket(
    ULONG flowId,
    ULONG packetLength,
    LONGLONG currentTime100ns
) {
    TBC_FLOW *flow;
    TBC_PIPE *pipe;
    LONGLONG conformanceTime;
    LONGLONG peakConformanceTime;
    LONGLONG transmitTime;
    ULONGLONG earned;
    ULONG credits;
    BOOLEAN nonConf = FALSE;

    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return TBC_SUBMIT_ERROR;
    }
    flow = &g_TbcFlows[flowId];
    pipe = &g_TbcPipes[flow->PipeId];

    if (flow->NoConformance) {
        flow->LastPacketConformanceTime = currentTime100ns;
        flow->LastPacketDelayTime = currentTime100ns;
        flow->ConformingPackets++;
        flow->LastSubmitResult = TBC_SUBMIT_CONFORMING;
        return TBC_SUBMIT_CONFORMING;
    }

    if (currentTime100ns > flow->LastConformanceTime) {
        conformanceTime = currentTime100ns;
        earned = TBC_EARNED_CREDITS(
            (ULONGLONG)(currentTime100ns - flow->LastConformanceTime),
            flow->TokenRate);
        if (earned >= flow->Capacity || (ULONGLONG)flow->LastConformanceCredits + earned >= flow->Capacity) {
            credits = flow->Capacity;
        } else {
            credits = flow->LastConformanceCredits + (ULONG)earned;
        }
    } else {
        conformanceTime = flow->LastConformanceTime;
        credits = flow->LastConformanceCredits;
        if (credits > flow->Capacity) {
            credits = flow->Capacity;
        }
    }

    if (credits < packetLength) {
        conformanceTime += TBC_TIME_TO_EARN_CREDITS(packetLength - credits, flow->TokenRate);
        credits = 0;
        nonConf = TRUE;
        flow->NonconformingPacketsScheduled++;
        pipe->NonconformingPacketsScheduled++;
    } else {
        credits -= packetLength;
    }

    if (flow->PeakRate != QOS_NOT_SPECIFIED) {
        peakConformanceTime = (flow->PeakConformanceTime < currentTime100ns)
            ? currentTime100ns
            : flow->PeakConformanceTime;
        transmitTime = (peakConformanceTime < conformanceTime)
            ? conformanceTime
            : peakConformanceTime;
    } else {
        peakConformanceTime = flow->LastConformanceTime;
        transmitTime = conformanceTime;
    }

    if (flow->Mode == TC_NONCONF_DISCARD) {
        LONGLONG checkTime = pipe->IntermediateSystem ? transmitTime : conformanceTime;
        if (!TBC_PACKET_IS_CONFORMING(checkTime, currentTime100ns, pipe->TimerResolution)) {
            flow->DroppedPackets++;
            pipe->DroppedPackets++;
            flow->LastSubmitResult = TBC_SUBMIT_DISCARDED;
            return TBC_SUBMIT_DISCARDED;
        }
    }

    if (flow->PeakRate != QOS_NOT_SPECIFIED) {
        flow->PeakConformanceTime =
            peakConformanceTime + TBC_TIME_TO_SEND(packetLength, flow->PeakRate);
    }

    flow->LastConformanceTime = conformanceTime;
    flow->LastConformanceCredits = credits;

    if (pipe->IntermediateSystem) {
        if (flow->Mode == TC_NONCONF_SHAPE) {
            flow->LastPacketConformanceTime = transmitTime;
            flow->LastPacketDelayTime = transmitTime;
            if (transmitTime > currentTime100ns &&
                ((ULONGLONG)(transmitTime - currentTime100ns) / MSIN100NS) > MAX_TIME_FOR_PACKETS_IN_SHAPER_MS) {
                flow->DroppedPackets++;
                pipe->DroppedPackets++;
                flow->LastSubmitResult = TBC_SUBMIT_DISCARDED;
                return TBC_SUBMIT_DISCARDED;
            }
        } else {
            flow->LastPacketConformanceTime = transmitTime;
            flow->LastPacketDelayTime = currentTime100ns;
        }
    } else {
        if (flow->Mode == TC_NONCONF_SHAPE) {
            flow->LastPacketConformanceTime = conformanceTime;
            flow->LastPacketDelayTime = transmitTime;
            if (transmitTime > currentTime100ns &&
                ((ULONGLONG)(transmitTime - currentTime100ns) / MSIN100NS) > MAX_TIME_FOR_PACKETS_IN_SHAPER_MS) {
                flow->DroppedPackets++;
                pipe->DroppedPackets++;
                flow->LastSubmitResult = TBC_SUBMIT_DISCARDED;
                return TBC_SUBMIT_DISCARDED;
            }
        } else {
            flow->LastPacketConformanceTime = conformanceTime;
            flow->LastPacketDelayTime = peakConformanceTime;
        }
    }

    if (flow->Shape &&
        (flow->LastPacketDelayTime > currentTime100ns + (LONGLONG)pipe->TimerResolution)) {
        flow->ShapedPackets++;
        pipe->ShapedPackets++;
        flow->LastSubmitResult = TBC_SUBMIT_SHAPED;
        return TBC_SUBMIT_SHAPED;
    }

    if (nonConf ||
        !TBC_PACKET_IS_CONFORMING(flow->LastPacketConformanceTime, currentTime100ns, pipe->TimerResolution)) {
        flow->LastSubmitResult = TBC_SUBMIT_NONCONF_BORROW;
        return TBC_SUBMIT_NONCONF_BORROW;
    }

    flow->ConformingPackets++;
    flow->LastSubmitResult = TBC_SUBMIT_CONFORMING;
    return TBC_SUBMIT_CONFORMING;
}

WASM_EXPORT ULONG PsTbcGetFlowCredits(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].LastConformanceCredits;
}

WASM_EXPORT ULONG PsTbcGetFlowCapacity(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].Capacity;
}

WASM_EXPORT LONGLONG PsTbcGetFlowLastConformanceTime(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].LastConformanceTime;
}

WASM_EXPORT LONGLONG PsTbcGetFlowPeakConformanceTime(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].PeakConformanceTime;
}

WASM_EXPORT LONGLONG PsTbcGetLastPacketConformanceTime(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].LastPacketConformanceTime;
}

WASM_EXPORT LONGLONG PsTbcGetLastPacketDelayTime(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].LastPacketDelayTime;
}

WASM_EXPORT ULONG PsTbcGetFlowNonConformingCount(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].NonconformingPacketsScheduled;
}

WASM_EXPORT ULONG PsTbcGetFlowDroppedCount(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].DroppedPackets;
}

WASM_EXPORT ULONG PsTbcGetFlowShapedCount(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].ShapedPackets;
}

WASM_EXPORT ULONG PsTbcGetFlowConformingCount(ULONG flowId) {
    if (flowId >= MAX_TBC_FLOWS || !g_TbcFlows[flowId].InUse) {
        return 0;
    }
    return g_TbcFlows[flowId].ConformingPackets;
}

/* ---- Priority / DRR Sequencer pool (net/qos/psched/sys/drrseq.c) ---- */

WASM_EXPORT ULONG PsDrrInitPipe(
    ULONG bandwidth,
    ULONG mtuSize,
    ULONG headerSize,
    ULONG flags,
    ULONG timerResolution100ns
) {
    ULONG i, j;
    ULONG prioLevel = 0;

    for (i = 0; i < MAX_DSEQ_PIPES; i++) {
        if (!g_DseqPipes[i].InUse) {
            DSEQ_PIPE *p = &g_DseqPipes[i];
            ZeroBytes(p, sizeof(*p));
            p->InUse = TRUE;
            p->Flags = flags;
            p->Bandwidth = bandwidth;
            p->MinimumQuantum = (mtuSize > headerSize) ? (mtuSize - headerSize) : DEFAULT_MIN_QUANTUM;
            if (p->MinimumQuantum == 0) {
                p->MinimumQuantum = DEFAULT_MIN_QUANTUM;
            }
            p->MinimumRate = (bandwidth > 0) ? bandwidth : QOS_NOT_SPECIFIED;
            p->TimerResolution = timerResolution100ns / 2U;

            p->PriorityLevels[PRIORITY_GROUP_NON_CONFORMING]   = 1U;
            p->PriorityLevels[PRIORITY_GROUP_BEST_EFFORT]      = 1U;
            p->PriorityLevels[PRIORITY_GROUP_CONTROLLED_LOAD]  = RELATIVE_PRIORITIES;
            p->PriorityLevels[PRIORITY_GROUP_GUARANTEED]       = RELATIVE_PRIORITIES;
            p->PriorityLevels[PRIORITY_GROUP_NETWORK_CONTROL]  = RELATIVE_PRIORITIES;

            for (j = 0; j < INTERNAL_PRIORITIES; j++) {
                p->ActiveHead[j] = INVALID_IDX;
                p->ActiveTail[j] = INVALID_IDX;
            }
            for (j = 0; j < PRIORITY_GROUPS; j++) {
                p->ActiveFlowCount[j] = 0;
                p->StartPriority[j] = prioLevel;
                prioLevel += p->PriorityLevels[j];
            }
            p->LastDeqPacketId = INVALID_IDX;
            p->LastDeqFlowId = INVALID_IDX;
            return i;
        }
    }
    return INVALID_IDX;
}

WASM_EXPORT ULONG PsDrrCreateFlow(
    ULONG pipeId,
    SERVICETYPE serviceType,
    ULONG tokenRate,
    ULONG bucketSize,
    ULONG userPriority,
    LONGLONG currentTime100ns
) {
    ULONG i;
    DSEQ_PIPE *pipe;
    DSEQ_FLOW *flow;
    ULONG group;
    ULONG up;

    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return INVALID_IDX;
    }
    if ((serviceType < SERVICETYPE_BESTEFFORT) || (serviceType > SERVICETYPE_QUALITATIVE)) {
        return INVALID_IDX;
    }

    pipe = &g_DseqPipes[pipeId];
    group = ServiceTypeToPriorityGroupInternal(serviceType);

    for (i = 0; i < MAX_DSEQ_FLOWS; i++) {
        if (!g_DseqFlows[i].InUse) {
            flow = &g_DseqFlows[i];
            ZeroBytes(flow, sizeof(*flow));
            flow->InUse = TRUE;
            flow->PipeId = pipeId;
            flow->ServiceType = serviceType;
            flow->TokenRate = tokenRate;
            flow->BucketSize = (bucketSize == QOS_NOT_SPECIFIED) ? pipe->MinimumQuantum : bucketSize;
            flow->PriorityGroup = group;
            flow->PacketSendTime = currentTime100ns;
            flow->LastConformanceTime = currentTime100ns;
            flow->ActiveNext = INVALID_IDX;
            flow->ActivePrev = INVALID_IDX;
            flow->PktHead = INVALID_IDX;
            flow->PktTail = INVALID_IDX;

            if (serviceType == SERVICETYPE_BESTEFFORT ||
                serviceType == SERVICETYPE_NETWORK_CONTROL ||
                serviceType == SERVICETYPE_QUALITATIVE ||
                tokenRate == QOS_NOT_SPECIFIED) {
                flow->Quantum = pipe->MinimumQuantum;
            } else if (tokenRate > 0 && tokenRate < pipe->MinimumRate) {
                DseqAdjustFlowQuanta(pipe, pipeId, tokenRate);
            } else if (tokenRate > 0 && pipe->MinimumRate > 0 && pipe->MinimumRate != QOS_NOT_SPECIFIED) {
                ULONGLONG q = ((ULONGLONG)tokenRate * (ULONGLONG)pipe->MinimumQuantum) / (ULONGLONG)pipe->MinimumRate;
                flow->Quantum = (q == 0) ? 1U : (ULONG)q;
            } else {
                flow->Quantum = pipe->MinimumQuantum;
            }

            if (userPriority == QOS_NOT_SPECIFIED) {
                up = (pipe->PriorityLevels[group] - 1U) / 2U;
            } else {
                up = userPriority;
            }
            flow->UserPriority = up;
            if (up < pipe->PriorityLevels[group]) {
                flow->Priority = pipe->StartPriority[group] + up;
            } else {
                flow->Priority = pipe->StartPriority[group] + pipe->PriorityLevels[group] - 1U;
            }

            return i;
        }
    }
    return INVALID_IDX;
}

WASM_EXPORT void PsDrrDeleteFlow(ULONG flowId) {
    DSEQ_FLOW *flow;
    DSEQ_PIPE *pipe;
    ULONG pktIdx;

    if (flowId >= MAX_DSEQ_FLOWS || !g_DseqFlows[flowId].InUse) {
        return;
    }
    flow = &g_DseqFlows[flowId];
    pipe = &g_DseqPipes[flow->PipeId];

    while ((pktIdx = DseqFlowPktPopHead(flow)) != INVALID_IDX) {
        DseqPacketFree(pktIdx);
        if (pipe->PacketsInSequencer > 0) {
            pipe->PacketsInSequencer--;
        }
    }
    if (flow->Active) {
        DseqActiveRemove(pipe, flowId);
        if (pipe->TotalActiveFlows > 0) {
            pipe->TotalActiveFlows--;
        }
        if (pipe->ActiveFlowCount[flow->PriorityGroup] > 0) {
            pipe->ActiveFlowCount[flow->PriorityGroup]--;
        }
    }
    flow->InUse = FALSE;
    if (flow->TokenRate == pipe->MinimumRate) {
        DseqAdjustFlowQuanta(pipe, flow->PipeId, QOS_NOT_SPECIFIED);
    }
}

WASM_EXPORT NTSTATUS PsDrrEnqueuePacket(
    ULONG flowId,
    ULONG packetId,
    ULONG packetLength,
    LONGLONG conformanceTime100ns,
    LONGLONG currentTime100ns
) {
    DSEQ_FLOW *flow;
    DSEQ_PIPE *pipe;
    ULONG pktIdx;
    BOOLEAN flowInactive;

    if (flowId >= MAX_DSEQ_FLOWS || !g_DseqFlows[flowId].InUse) {
        return STATUS_INVALID_PARAMETER;
    }
    flow = &g_DseqFlows[flowId];
    pipe = &g_DseqPipes[flow->PipeId];

    pktIdx = DseqPacketAlloc(packetId, packetLength, conformanceTime100ns);
    if (pktIdx == INVALID_IDX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    flowInactive = (BOOLEAN)(flow->PktHead == INVALID_IDX);
    DseqFlowPktAppend(flow, pktIdx);
    flow->PacketsInSequencer++;
    pipe->PacketsInSequencer++;

    if (flowInactive) {
        flow->PacketSendTime += (conformanceTime100ns - flow->LastConformanceTime);
        flow->DeficitCounter = flow->Quantum;
        pipe->TotalActiveFlows++;
        pipe->ActiveFlowCount[flow->PriorityGroup]++;
        if (!DseqPacketIsConforming(flow, &g_DseqPackets[pktIdx], currentTime100ns, pipe->TimerResolution)) {
            DseqActiveAppend(pipe, 0U, flowId);
        } else {
            DseqActiveAppend(pipe, flow->Priority, flowId);
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG PsDrrDequeuePacket(ULONG pipeId, LONGLONG currentTime100ns) {
    DSEQ_PIPE *pipe;
    ULONG flowId;
    ULONG nextFlowId;
    ULONG priorityGroup;
    ULONG prio;

    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return INVALID_IDX;
    }
    pipe = &g_DseqPipes[pipeId];
    pipe->LastDeqPacketId = INVALID_IDX;
    pipe->LastDeqFlowId = INVALID_IDX;
    pipe->LastDeqPriority = 0;
    pipe->LastDeqLength = 0;
    pipe->LastDeqNonConforming = FALSE;

    if (pipe->TotalActiveFlows == 0) {
        return INVALID_IDX;
    }

    /* Promote any flows in ActiveFlows[0] that are now conforming */
    flowId = pipe->ActiveHead[0];
    while (flowId != INVALID_IDX) {
        DSEQ_FLOW *f = &g_DseqFlows[flowId];
        nextFlowId = f->ActiveNext;
        if (f->Priority > 0 && f->PktHead != INVALID_IDX) {
            DSEQ_PACKET *pkt = &g_DseqPackets[f->PktHead];
            if (DseqPacketIsConforming(f, pkt, currentTime100ns, pipe->TimerResolution)) {
                f->DeficitCounter = f->Quantum;
                DseqActiveRemove(pipe, flowId);
                DseqActiveAppend(pipe, f->Priority, flowId);
            }
        }
        flowId = nextFlowId;
    }

    for (priorityGroup = PRIORITY_GROUPS - 1U;
         (priorityGroup > 0) && (pipe->ActiveFlowCount[priorityGroup] == 0);
         priorityGroup--) {
    }

    prio = pipe->StartPriority[priorityGroup] + pipe->PriorityLevels[priorityGroup] - 1U;

    while (pipe->TotalActiveFlows > 0 && prio < INTERNAL_PRIORITIES) {
        if (pipe->ActiveHead[prio] != INVALID_IDX) {
            DSEQ_FLOW *f;
            DSEQ_PACKET *pkt;
            ULONG pktIdx;

            flowId = pipe->ActiveHead[prio];
            f = &g_DseqFlows[flowId];
            pktIdx = f->PktHead;
            if (pktIdx == INVALID_IDX) {
                DseqActiveRemove(pipe, flowId);
                pipe->TotalActiveFlows--;
                if (pipe->ActiveFlowCount[f->PriorityGroup] > 0) {
                    pipe->ActiveFlowCount[f->PriorityGroup]--;
                }
                continue;
            }
            pkt = &g_DseqPackets[pktIdx];

            if (pipe->Flags & PS_DISABLE_DRR) {
                DseqFlowPktPopHead(f);
                f->LastConformanceTime = pkt->ConformanceTime;
                if (prio > 0) {
                    DseqAdjustLastPacketTime(f, currentTime100ns, pipe->TimerResolution);
                } else {
                    f->PacketSendTime = currentTime100ns;
                }
                pipe->LastDeqPacketId = pkt->PacketId;
                pipe->LastDeqFlowId = flowId;
                pipe->LastDeqPriority = prio;
                pipe->LastDeqLength = pkt->PacketLength;
                pipe->LastDeqNonConforming = (BOOLEAN)(prio == 0);
                DseqPacketFree(pktIdx);
                f->PacketsInSequencer--;
                pipe->PacketsInSequencer--;

                DseqActiveRemove(pipe, flowId);
                if (f->PktHead == INVALID_IDX) {
                    pipe->TotalActiveFlows--;
                    pipe->ActiveFlowCount[f->PriorityGroup]--;
                } else {
                    DSEQ_PACKET *nextPkt = &g_DseqPackets[f->PktHead];
                    f->PacketSendTime += (nextPkt->ConformanceTime - f->LastConformanceTime);
                    if (!DseqPacketIsConforming(f, nextPkt, currentTime100ns, pipe->TimerResolution)) {
                        DseqActiveAppend(pipe, 0U, flowId);
                    } else {
                        DseqActiveAppend(pipe, prio, flowId);
                    }
                }
                return pipe->LastDeqPacketId;
            } else if (pkt->PacketLength <= f->DeficitCounter) {
                DseqFlowPktPopHead(f);
                f->LastConformanceTime = pkt->ConformanceTime;
                if (prio > 0) {
                    DseqAdjustLastPacketTime(f, currentTime100ns, pipe->TimerResolution);
                } else {
                    f->PacketSendTime = currentTime100ns;
                }
                f->DeficitCounter -= pkt->PacketLength;
                pipe->LastDeqPacketId = pkt->PacketId;
                pipe->LastDeqFlowId = flowId;
                pipe->LastDeqPriority = prio;
                pipe->LastDeqLength = pkt->PacketLength;
                pipe->LastDeqNonConforming = (BOOLEAN)(prio == 0);
                DseqPacketFree(pktIdx);
                f->PacketsInSequencer--;
                pipe->PacketsInSequencer--;

                if (f->PktHead == INVALID_IDX) {
                    DseqActiveRemove(pipe, flowId);
                    pipe->TotalActiveFlows--;
                    pipe->ActiveFlowCount[f->PriorityGroup]--;
                } else {
                    DSEQ_PACKET *nextPkt = &g_DseqPackets[f->PktHead];
                    f->PacketSendTime += (nextPkt->ConformanceTime - f->LastConformanceTime);
                    if ((prio > 0) &&
                        !DseqPacketIsConforming(f, nextPkt, currentTime100ns, pipe->TimerResolution)) {
                        f->DeficitCounter = f->Quantum;
                        DseqActiveRemove(pipe, flowId);
                        DseqActiveAppend(pipe, 0U, flowId);
                    }
                }
                return pipe->LastDeqPacketId;
            } else {
                f->DeficitCounter += f->Quantum;
                DseqActiveRemove(pipe, flowId);
                DseqActiveAppend(pipe, prio, flowId);
            }
        } else {
            if (prio == 0) {
                break;
            }
            prio--;
        }
    }

    return INVALID_IDX;
}

WASM_EXPORT ULONG PsDrrGetLastDeqPacketId(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return INVALID_IDX;
    }
    return g_DseqPipes[pipeId].LastDeqPacketId;
}

WASM_EXPORT ULONG PsDrrGetLastDeqFlowId(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return INVALID_IDX;
    }
    return g_DseqPipes[pipeId].LastDeqFlowId;
}

WASM_EXPORT ULONG PsDrrGetLastDeqPriority(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return 0;
    }
    return g_DseqPipes[pipeId].LastDeqPriority;
}

WASM_EXPORT ULONG PsDrrGetLastDeqLength(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return 0;
    }
    return g_DseqPipes[pipeId].LastDeqLength;
}

WASM_EXPORT BOOLEAN PsDrrGetLastDeqNonConforming(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return FALSE;
    }
    return g_DseqPipes[pipeId].LastDeqNonConforming;
}

WASM_EXPORT ULONG PsDrrGetFlowQuantum(ULONG flowId) {
    if (flowId >= MAX_DSEQ_FLOWS || !g_DseqFlows[flowId].InUse) {
        return 0;
    }
    return g_DseqFlows[flowId].Quantum;
}

WASM_EXPORT ULONG PsDrrGetFlowDeficit(ULONG flowId) {
    if (flowId >= MAX_DSEQ_FLOWS || !g_DseqFlows[flowId].InUse) {
        return 0;
    }
    return g_DseqFlows[flowId].DeficitCounter;
}

WASM_EXPORT ULONG PsDrrGetFlowPriority(ULONG flowId) {
    if (flowId >= MAX_DSEQ_FLOWS || !g_DseqFlows[flowId].InUse) {
        return 0;
    }
    return g_DseqFlows[flowId].Priority;
}

WASM_EXPORT ULONG PsDrrGetFlowPriorityGroup(ULONG flowId) {
    if (flowId >= MAX_DSEQ_FLOWS || !g_DseqFlows[flowId].InUse) {
        return 0;
    }
    return g_DseqFlows[flowId].PriorityGroup;
}

WASM_EXPORT ULONG PsDrrGetPipeMinRate(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return 0;
    }
    return g_DseqPipes[pipeId].MinimumRate;
}

WASM_EXPORT ULONG PsDrrGetPipeTotalActiveFlows(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return 0;
    }
    return g_DseqPipes[pipeId].TotalActiveFlows;
}

WASM_EXPORT ULONG PsDrrGetPipeQueuedPackets(ULONG pipeId) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse) {
        return 0;
    }
    return g_DseqPipes[pipeId].PacketsInSequencer;
}

WASM_EXPORT ULONG PsDrrGetPriorityGroupStart(ULONG pipeId, ULONG group) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse || group >= PRIORITY_GROUPS) {
        return 0;
    }
    return g_DseqPipes[pipeId].StartPriority[group];
}

WASM_EXPORT ULONG PsDrrGetPriorityGroupLevels(ULONG pipeId, ULONG group) {
    if (pipeId >= MAX_DSEQ_PIPES || !g_DseqPipes[pipeId].InUse || group >= PRIORITY_GROUPS) {
        return 0;
    }
    return g_DseqPipes[pipeId].PriorityLevels[group];
}
