/*
 * Modern Windows winbio.dll (Windows Biometric Framework) core header, pool,
 * session lifecycle, BIR/data-block validation, identity validation, factor
 * flags, and database record helpers ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows Biometric Framework SDK headers:
 *       winbio.h, winbio_types.h, winbio_err.h, winerror.h
 *   - Repo cross-check: no prior winbio.dll implementation exists in
 *     src/nt/x86hle/.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * Honest hardware behavior: no fake biometric sensor, no fabricated captures,
 * no fake match/verify/identify success. Hardware-dependent operations
 * validate session/identity/parameter contracts and return honest WBF errors
 * (WINBIO_E_SENSOR_UNAVAILABLE / WINBIO_E_NO_AVAILABLE_SENSOR).
 * Plain ASCII only. All 8-bit JS-callable parameters use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / WBF base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int32_t  LONG;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;
typedef int32_t  HRESULT;

typedef uint32_t WINBIO_SESSION_HANDLE;
typedef uint32_t WINBIO_UNIT_ID;
typedef uint32_t WINBIO_POOL_TYPE;
typedef uint32_t WINBIO_BIOMETRIC_TYPE;
typedef uint8_t  WINBIO_BIOMETRIC_SUBTYPE;
typedef uint32_t WINBIO_SESSION_FLAGS;
typedef uint32_t WINBIO_DATABASE_FLAGS;
typedef uint32_t WINBIO_IDENTITY_TYPE;
typedef uint32_t WINBIO_REJECT_DETAIL;
typedef uint32_t WINBIO_COMPONENT;
typedef uint32_t WINBIO_PROPERTY_TYPE;
typedef uint32_t WINBIO_PROPERTY_ID;
typedef uint32_t WINBIO_BIR_PURPOSE;
typedef uint8_t  WINBIO_BIR_DATA_FLAGS;
typedef uint32_t WINBIO_SENSOR_SUBTYPE;
typedef uint32_t WINBIO_CAPABILITIES;
typedef uint32_t WINBIO_SETTING_SOURCE_TYPE;
typedef uint32_t WINBIO_CREDENTIAL_TYPE;
typedef uint32_t WINBIO_CREDENTIAL_FORMAT;
typedef uint32_t WINBIO_CREDENTIAL_STATE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Standard Win32 / COM HRESULT codes (winerror.h) ---- */

#define S_OK                           ((HRESULT)0x00000000)
#define S_FALSE                        ((HRESULT)0x00000001)
#define E_NOTIMPL                      ((HRESULT)0x80004001)
#define E_POINTER                      ((HRESULT)0x80004003)
#define E_FAIL                         ((HRESULT)0x80004005)
#define E_ACCESSDENIED                 ((HRESULT)0x80070005)
#define E_HANDLE                       ((HRESULT)0x80070006)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000E)
#define E_NOT_SUPPORTED                ((HRESULT)0x80070032)
#define E_INVALIDARG                   ((HRESULT)0x80070057)
#define E_INSUFFICIENT_BUFFER          ((HRESULT)0x8007007A)

/* ---- Windows Biometric Framework status/error codes (winbio_err.h) ---- */

#define WINBIO_I_MORE_DATA                       ((HRESULT)0x00090001)
#define WINBIO_I_EXTENDED_STATUS_INFORMATION     ((HRESULT)0x00090002)

#define WINBIO_E_UNSUPPORTED_FACTOR              ((HRESULT)0x80098001)
#define WINBIO_E_INVALID_UNIT                    ((HRESULT)0x80098002)
#define WINBIO_E_UNKNOWN_ID                      ((HRESULT)0x80098003)
#define WINBIO_E_CANCELED                        ((HRESULT)0x80098004)
#define WINBIO_E_NO_MATCH                        ((HRESULT)0x80098005)
#define WINBIO_E_CAPTURE_ABORTED                 ((HRESULT)0x80098006)
#define WINBIO_E_ENROLLMENT_IN_PROGRESS          ((HRESULT)0x80098007)
#define WINBIO_E_BAD_CAPTURE                     ((HRESULT)0x80098008)
#define WINBIO_E_INVALID_CONTROL_CODE            ((HRESULT)0x80098009)
#define WINBIO_E_DATA_COLLECTION_IN_PROGRESS     ((HRESULT)0x8009800B)
#define WINBIO_E_UNSUPPORTED_DATA_FORMAT         ((HRESULT)0x8009800C)
#define WINBIO_E_UNSUPPORTED_DATA_TYPE           ((HRESULT)0x8009800D)
#define WINBIO_E_UNSUPPORTED_PURPOSE             ((HRESULT)0x8009800E)
#define WINBIO_E_INVALID_DEVICE_STATE            ((HRESULT)0x8009800F)
#define WINBIO_E_DEVICE_BUSY                     ((HRESULT)0x80098010)
#define WINBIO_E_DATABASE_CANT_CREATE            ((HRESULT)0x80098011)
#define WINBIO_E_DATABASE_CANT_OPEN              ((HRESULT)0x80098012)
#define WINBIO_E_DATABASE_CANT_CLOSE             ((HRESULT)0x80098013)
#define WINBIO_E_DATABASE_CANT_ERASE             ((HRESULT)0x80098014)
#define WINBIO_E_DATABASE_CANT_FIND              ((HRESULT)0x80098015)
#define WINBIO_E_DATABASE_ALREADY_EXISTS         ((HRESULT)0x80098016)
#define WINBIO_E_DATABASE_FULL                   ((HRESULT)0x80098018)
#define WINBIO_E_DATABASE_LOCKED                 ((HRESULT)0x80098019)
#define WINBIO_E_DATABASE_CORRUPTED              ((HRESULT)0x8009801A)
#define WINBIO_E_DATABASE_NO_SUCH_RECORD         ((HRESULT)0x8009801B)
#define WINBIO_E_DUPLICATE_ENROLLMENT            ((HRESULT)0x8009801C)
#define WINBIO_E_DATABASE_READ_ERROR             ((HRESULT)0x8009801D)
#define WINBIO_E_DATABASE_WRITE_ERROR            ((HRESULT)0x8009801E)
#define WINBIO_E_DATABASE_NO_RESULTS             ((HRESULT)0x8009801F)
#define WINBIO_E_DATABASE_NO_MORE_RECORDS        ((HRESULT)0x80098020)
#define WINBIO_E_DATABASE_EOF                    ((HRESULT)0x80098021)
#define WINBIO_E_DATABASE_SHUTDOWN               ((HRESULT)0x80098022)
#define WINBIO_E_INVALID_PROPERTY_TYPE           ((HRESULT)0x80098023)
#define WINBIO_E_INVALID_PROPERTY_ID             ((HRESULT)0x80098024)
#define WINBIO_E_UNSUPPORTED_PROPERTY            ((HRESULT)0x80098025)
#define WINBIO_E_ADAPTER_INTEGRITY_FAILURE       ((HRESULT)0x80098026)
#define WINBIO_E_INCORRECT_SESSION_TYPE          ((HRESULT)0x80098027)
#define WINBIO_E_SESSION_HANDLE_CLOSED           ((HRESULT)0x80098028)
#define WINBIO_E_DEADLOCK_DETECTED               ((HRESULT)0x80098029)
#define WINBIO_E_NO_PREBOOT_IDENTITY             ((HRESULT)0x8009802A)
#define WINBIO_E_MAX_ERROR_COUNT_EXCEEDED        ((HRESULT)0x8009802B)
#define WINBIO_E_AUTO_LOGON_DISABLED             ((HRESULT)0x8009802C)
#define WINBIO_E_INVALID_TICKET                  ((HRESULT)0x8009802D)
#define WINBIO_E_TICKET_QUOTA_EXCEEDED           ((HRESULT)0x8009802E)
#define WINBIO_E_DATA_PROTECTION_FAILURE         ((HRESULT)0x8009802F)
#define WINBIO_E_CRED_PROV_DISABLED              ((HRESULT)0x80098030)
#define WINBIO_E_CRED_PROV_NO_CREDENTIAL         ((HRESULT)0x80098031)
#define WINBIO_E_DISABLED                        ((HRESULT)0x80098032)
#define WINBIO_E_CONFIGURATION_FAILURE           ((HRESULT)0x80098033)
#define WINBIO_E_SENSOR_UNAVAILABLE              ((HRESULT)0x80098034)
#define WINBIO_E_SAS_ENABLED                     ((HRESULT)0x80098035)
#define WINBIO_E_DEVICE_FAILURE                  ((HRESULT)0x80098036)
#define WINBIO_E_FAST_USER_SWITCH_PENDING        ((HRESULT)0x80098037)
#define WINBIO_E_NOT_ACTIVE_CONSOLE              ((HRESULT)0x80098038)
#define WINBIO_E_EVENT_MONITOR_ACTIVE            ((HRESULT)0x80098039)
#define WINBIO_E_INVALID_PROPERTY_BUFFER         ((HRESULT)0x8009803A)
#define WINBIO_E_INCORRECT_SENSOR_POOL           ((HRESULT)0x8009803B)
#define WINBIO_E_INVALID_DATABASE_STATE          ((HRESULT)0x8009803C)
#define WINBIO_E_UNSUPPORTED_POOL_TYPE           ((HRESULT)0x8009803D)
#define WINBIO_E_POLICY_PROTECTION_UNAVAILABLE   ((HRESULT)0x8009803E)
#define WINBIO_E_INCORRECT_ACCOUNT_TYPE          ((HRESULT)0x8009803F)
#define WINBIO_E_INVALID_IDENTITY                ((HRESULT)0x80098040)
#define WINBIO_E_NO_AVAILABLE_SENSOR             ((HRESULT)0x80098041)
#define WINBIO_E_UNSUPPORTED_BIOMETRIC_TYPE      ((HRESULT)0x80098042)
#define WINBIO_E_ENROLLMENT_CANCELED_BY_SUSPEND  ((HRESULT)0x80098043)
#define WINBIO_E_ENROLLMENT_CANCELED_BY_POLICY   ((HRESULT)0x80098044)
#define WINBIO_E_ENROLLMENT_CANCELED_BY_USER     ((HRESULT)0x80098045)
#define WINBIO_E_UNAVAILABLE                     ((HRESULT)0x80098046)
#define WINBIO_E_FAILED_TO_PROTECT_KEY           ((HRESULT)0x80098047)
#define WINBIO_E_SELECTION_REQUIRED              ((HRESULT)0x80098048)
#define WINBIO_E_INSUFFICIENT_RESOURCES          ((HRESULT)0x80098049)
#define WINBIO_E_NO_MORE_SAMPLES                 ((HRESULT)0x8009804A)
#define WINBIO_E_BAD_BIR                         ((HRESULT)0x8009804B)
#define WINBIO_E_DATABASE_NO_SUCH_UNIT           ((HRESULT)0x8009804C)
#define WINBIO_E_ENROLLMENT_NOT_IN_PROGRESS      ((HRESULT)0x8009804D)
#define WINBIO_E_INVALID_SUBTYPE                 ((HRESULT)0x8009804E)
#define WINBIO_E_INVALID_TEMPLATE                ((HRESULT)0x8009804F)

/* ---- WINBIO_BIOMETRIC_TYPE factor flags (winbio_types.h) ---- */

#define WINBIO_NO_TYPE                  0x00000000u
#define WINBIO_TYPE_MULTIPLE            0x00000001u
#define WINBIO_TYPE_FACIAL_FEATURES     0x00000002u
#define WINBIO_TYPE_VOICE               0x00000004u
#define WINBIO_TYPE_FINGERPRINT         0x00000008u
#define WINBIO_TYPE_IRIS                0x00000010u
#define WINBIO_TYPE_RETINA              0x00000020u
#define WINBIO_TYPE_HAND_GEOMETRY       0x00000040u
#define WINBIO_TYPE_SIGNATURE_DYNAMICS  0x00000080u
#define WINBIO_TYPE_KEYSTROKE_DYNAMICS  0x00000100u
#define WINBIO_TYPE_LIP_MOVEMENT        0x00000200u
#define WINBIO_TYPE_THERMAL_FACE_IMAGE  0x00000400u
#define WINBIO_TYPE_THERMAL_HAND_IMAGE  0x00000800u
#define WINBIO_TYPE_GAIT                0x00001000u
#define WINBIO_TYPE_SCENT               0x00002000u
#define WINBIO_TYPE_DNA                 0x00004000u
#define WINBIO_TYPE_EAR_SHAPE           0x00008000u
#define WINBIO_TYPE_FINGER_GEOMETRY     0x00010000u
#define WINBIO_TYPE_PALM_PRINT          0x00020000u
#define WINBIO_TYPE_VEIN_PATTERN        0x00040000u
#define WINBIO_TYPE_FOOT_PRINT          0x00080000u
#define WINBIO_TYPE_OTHER               0x40000000u
#define WINBIO_TYPE_PASSWORD            0x80000000u
#define WINBIO_TYPE_ANY                 0xFEFFFFFFu

#define WINBIO_KNOWN_FACTOR_MASK        ( \
    WINBIO_TYPE_MULTIPLE | WINBIO_TYPE_FACIAL_FEATURES | WINBIO_TYPE_VOICE | \
    WINBIO_TYPE_FINGERPRINT | WINBIO_TYPE_IRIS | WINBIO_TYPE_RETINA | \
    WINBIO_TYPE_HAND_GEOMETRY | WINBIO_TYPE_SIGNATURE_DYNAMICS | \
    WINBIO_TYPE_KEYSTROKE_DYNAMICS | WINBIO_TYPE_LIP_MOVEMENT | \
    WINBIO_TYPE_THERMAL_FACE_IMAGE | WINBIO_TYPE_THERMAL_HAND_IMAGE | \
    WINBIO_TYPE_GAIT | WINBIO_TYPE_SCENT | WINBIO_TYPE_DNA | \
    WINBIO_TYPE_EAR_SHAPE | WINBIO_TYPE_FINGER_GEOMETRY | \
    WINBIO_TYPE_PALM_PRINT | WINBIO_TYPE_VEIN_PATTERN | \
    WINBIO_TYPE_FOOT_PRINT | WINBIO_TYPE_OTHER | WINBIO_TYPE_PASSWORD)

#define WINBIO_SUPPORTED_POOL_FACTORS   ( \
    WINBIO_TYPE_FINGERPRINT | WINBIO_TYPE_FACIAL_FEATURES | \
    WINBIO_TYPE_IRIS | WINBIO_TYPE_VOICE)

/* ---- WINBIO_BIOMETRIC_SUBTYPE constants (winbio_types.h) ---- */

#define WINBIO_SUBTYPE_NO_INFORMATION       ((BYTE)0x00u)
#define WINBIO_ANSI_381_POS_UNKNOWN         ((BYTE)0x00u)
#define WINBIO_ANSI_381_POS_RH_THUMB        ((BYTE)0x01u)
#define WINBIO_ANSI_381_POS_RH_INDEX_FINGER ((BYTE)0x02u)
#define WINBIO_ANSI_381_POS_RH_MIDDLE_FINGER ((BYTE)0x03u)
#define WINBIO_ANSI_381_POS_RH_RING_FINGER  ((BYTE)0x04u)
#define WINBIO_ANSI_381_POS_RH_LITTLE_FINGER ((BYTE)0x05u)
#define WINBIO_ANSI_381_POS_LH_THUMB        ((BYTE)0x06u)
#define WINBIO_ANSI_381_POS_LH_INDEX_FINGER ((BYTE)0x07u)
#define WINBIO_ANSI_381_POS_LH_MIDDLE_FINGER ((BYTE)0x08u)
#define WINBIO_ANSI_381_POS_LH_RING_FINGER  ((BYTE)0x09u)
#define WINBIO_ANSI_381_POS_LH_LITTLE_FINGER ((BYTE)0x0Au)
#define WINBIO_SUBTYPE_ANY                  ((BYTE)0xFFu)

/* ---- WINBIO_POOL_TYPE constants (winbio_types.h) ---- */

#define WINBIO_POOL_UNKNOWN    0u
#define WINBIO_POOL_SYSTEM     1u
#define WINBIO_POOL_PRIVATE    2u
#define WINBIO_POOL_UNASSIGNED 3u

/* ---- WINBIO_SESSION_FLAGS constants (winbio_types.h) ---- */

#define WINBIO_FLAG_DEFAULT      0x00000000u
#define WINBIO_FLAG_RAW          0x00000001u
#define WINBIO_FLAG_MAINTENANCE  0x00000002u
#define WINBIO_FLAG_AUTO_HOLD    0x00000004u
#define WINBIO_FLAG_BASIC        0x00010000u
#define WINBIO_FLAG_ADVANCED     0x00020000u
#define WINBIO_FLAG_VALID_MASK   ( \
    WINBIO_FLAG_RAW | WINBIO_FLAG_MAINTENANCE | WINBIO_FLAG_AUTO_HOLD | \
    WINBIO_FLAG_BASIC | WINBIO_FLAG_ADVANCED)

/* ---- WINBIO_DATABASE_FLAGS constants (winbio_types.h) ---- */

#define WINBIO_DB_FLAG_PROCESSED   0x00010000u
#define WINBIO_DB_FLAG_ENCRYPTED   0x00020000u
#define WINBIO_DB_FLAG_SIGNED      0x00040000u
#define WINBIO_DB_FLAG_REMOVABLE   0x00080000u
#define WINBIO_DB_FLAG_ONCHIP      0x00100000u
#define WINBIO_DB_FLAG_PROVISIONED 0x00200000u
#define WINBIO_DB_FLAG_MASK        0xFFFF0000u

/* Well-known special database GUID selectors (winbio_types.h) */
#define WINBIO_DB_DEFAULT_U32      1u
#define WINBIO_DB_BOOTSTRAP_U32    2u
#define WINBIO_DB_ONCHIP_U32       3u

/* ---- WINBIO_IDENTITY_TYPE constants (winbio_types.h) ---- */

#define WINBIO_ID_TYPE_NULL     0u
#define WINBIO_ID_TYPE_WILDCARD 1u
#define WINBIO_ID_TYPE_GUID     2u
#define WINBIO_ID_TYPE_SID      3u

#define WINBIO_SECURITY_MAX_SID_SIZE 68u
#define WINBIO_SID_MAX_SUB_AUTH      15u
#define WINBIO_SID_REVISION          1u

/* ---- WINBIO_BIR_DATA_FLAGS constants (winbio_types.h) ---- */

#define WINBIO_DATA_FLAG_PRIVACY             ((BYTE)0x02u)
#define WINBIO_DATA_FLAG_INTEGRITY           ((BYTE)0x01u)
#define WINBIO_DATA_FLAG_SIGNED              ((BYTE)0x04u)
#define WINBIO_DATA_FLAG_RAW                 ((BYTE)0x20u)
#define WINBIO_DATA_FLAG_INTERMEDIATE        ((BYTE)0x40u)
#define WINBIO_DATA_FLAG_PROCESSED           ((BYTE)0x80u)
#define WINBIO_DATA_FLAG_OPTION_MASK_PRESENT ((BYTE)0x08u)
#define WINBIO_DATA_FLAG_VALID_MASK          ((BYTE)0xEFu)

/* ---- WINBIO_BIR_PURPOSE constants (winbio_types.h) ---- */

#define WINBIO_PURPOSE_NO_PURPOSE_AVAILABLE     0x00000000u
#define WINBIO_PURPOSE_VERIFY                   0x00000001u
#define WINBIO_PURPOSE_IDENTIFY                 0x00000002u
#define WINBIO_PURPOSE_ENROLL                   0x00000004u
#define WINBIO_PURPOSE_ENROLL_FOR_VERIFICATION  0x00000008u
#define WINBIO_PURPOSE_ENROLL_FOR_IDENTIFICATION 0x00000010u
#define WINBIO_PURPOSE_AUDIT                    0x00000080u
#define WINBIO_PURPOSE_VALID_MASK               0x0000009Fu

/* ---- WINBIO_BIR_HEADER valid field flags (winbio_types.h) ---- */

#define WINBIO_BIR_FIELD_NEVER_INTERVAL     0x00000001u
#define WINBIO_BIR_FIELD_REASON             0x00000002u
#define WINBIO_BIR_FIELD_QUALITY            0x00000004u
#define WINBIO_BIR_FIELD_CREATION_DATE      0x00000008u
#define WINBIO_BIR_FIELD_VALIDITY_PERIOD    0x00000010u
#define WINBIO_BIR_FIELD_BIOMETRIC_TYPE     0x00000020u
#define WINBIO_BIR_FIELD_SUBTYPE            0x00000040u
#define WINBIO_BIR_FIELD_DATA_FLAGS         0x00000080u
#define WINBIO_BIR_FIELD_PRODUCT_ID         0x00000100u

#define WINBIO_BIR_VERSION_MAJOR            ((BYTE)1u)
#define WINBIO_BIR_VERSION_MINOR            ((BYTE)0u)

#define WINBIO_BIR_QUALITY_UNKNOWN          ((BYTE)0u)
#define WINBIO_BIR_QUALITY_MAX              ((BYTE)100u)

/* ---- WINBIO_COMPONENT and property constants (winbio_types.h) ---- */

#define WINBIO_COMPONENT_SENSOR  1u
#define WINBIO_COMPONENT_ENGINE  2u
#define WINBIO_COMPONENT_STORAGE 3u

#define WINBIO_PROPERTY_TYPE_SESSION 1u
#define WINBIO_PROPERTY_TYPE_UNIT    2u
#define WINBIO_PROPERTY_TYPE_TEMPLATE 3u
#define WINBIO_PROPERTY_TYPE_ACCOUNT 4u

#define WINBIO_PROPERTY_SAMPLE_HINT         1u
#define WINBIO_PROPERTY_EXTENDED_SENSOR_INFO 2u
#define WINBIO_PROPERTY_ANTI_SPOOF_POLICY   3u
#define WINBIO_PROPERTY_ENROLLMENT_STATUS   4u

/* ---- WINBIO_SETTING_SOURCE_TYPE constants ---- */

#define WINBIO_SETTING_SOURCE_INVALID 0u
#define WINBIO_SETTING_SOURCE_DEFAULT 1u
#define WINBIO_SETTING_SOURCE_POLICY  2u
#define WINBIO_SETTING_SOURCE_LOCAL   3u

/* ---- WINBIO_CREDENTIAL_STATE constants ---- */

#define WINBIO_CREDENTIAL_NOT_SET 0u
#define WINBIO_CREDENTIAL_SET     1u

/* ---- Static pool capacities ---- */

#define WINBIO_MAX_SESSIONS          16u
#define WINBIO_MAX_DATABASES         8u
#define WINBIO_MAX_RECORDS           64u
#define WINBIO_MAX_TEMPLATE_SIZE     64u
#define WINBIO_SCRATCH_BUFFER_SIZE   16384u
#define WINBIO_HANDLE_MAGIC_BASE     0x57420001u
#define WINBIO_DB_HANDLE_MAGIC_BASE  0x44420001u
#define WINBIO_MAX_UNIT_DESC_CHARS   64u
#define WINBIO_MAX_FILE_PATH_CHARS   64u

/* ---- Core structures ---- */

typedef struct WINBIO_GUID_TAG {
    uint32_t Data1;
    uint16_t Data2;
    uint16_t Data3;
    uint8_t  Data4[8];
} WINBIO_UUID;

typedef struct WINBIO_VERSION_TAG {
    DWORD MajorVersion;
    DWORD MinorVersion;
} WINBIO_VERSION;

typedef struct WINBIO_BIR_VERSION_TAG {
    BYTE MajorVersion;
    BYTE MinorVersion;
} WINBIO_BIR_VERSION;

typedef struct WINBIO_BIR_DATA_TAG {
    ULONG Size;
    ULONG Offset;
} WINBIO_BIR_DATA;

typedef struct WINBIO_BIR_TAG {
    WINBIO_BIR_DATA HeaderBlock;
    WINBIO_BIR_DATA StandardDataBlock;
    WINBIO_BIR_DATA VendorDataBlock;
    WINBIO_BIR_DATA SignatureBlock;
} WINBIO_BIR;

typedef struct WINBIO_REGISTERED_FORMAT_TAG {
    USHORT Owner;
    USHORT Type;
} WINBIO_REGISTERED_FORMAT;

typedef struct WINBIO_BIR_HEADER_TAG {
    DWORD                    ValidFields;
    WINBIO_BIR_VERSION       HeaderVersion;
    WINBIO_BIR_VERSION       PatronHeaderVersion;
    WINBIO_BIR_DATA_FLAGS    DataFlags;
    WINBIO_BIOMETRIC_SUBTYPE Subtype;
    WORD                     Reserved;
    WINBIO_BIOMETRIC_TYPE    Type;
    WINBIO_BIR_PURPOSE       Purpose;
    DWORD                    DataQuality;
    ULONGLONG                CreationDate;
    ULONGLONG                ValidityBegin;
    ULONGLONG                ValidityEnd;
    WINBIO_REGISTERED_FORMAT BiometricDataFormat;
    WINBIO_REGISTERED_FORMAT ProductId;
    WINBIO_BIR_DATA          HeaderDataBlock;
} WINBIO_BIR_HEADER;

typedef struct WINBIO_IDENTITY_SID_TAG {
    ULONG Size;
    BYTE  Data[WINBIO_SECURITY_MAX_SID_SIZE];
} WINBIO_IDENTITY_SID;

typedef struct WINBIO_IDENTITY_TAG {
    WINBIO_IDENTITY_TYPE Type;
    union {
        ULONG               Null;
        ULONG               Wildcard;
        WINBIO_UUID         TemplateGuid;
        WINBIO_IDENTITY_SID AccountSid;
    } Value;
} WINBIO_IDENTITY;

typedef struct WINBIO_UNIT_SCHEMA_TAG {
    WINBIO_UNIT_ID        UnitId;
    WINBIO_POOL_TYPE      PoolType;
    WINBIO_BIOMETRIC_TYPE BiometricFactor;
    WINBIO_SENSOR_SUBTYPE SensorSubType;
    WINBIO_CAPABILITIES   Capabilities;
    WCHAR                 DeviceInstanceId[WINBIO_MAX_UNIT_DESC_CHARS];
    WCHAR                 Description[WINBIO_MAX_UNIT_DESC_CHARS];
    WCHAR                 Manufacturer[WINBIO_MAX_UNIT_DESC_CHARS];
    WCHAR                 Model[WINBIO_MAX_UNIT_DESC_CHARS];
    WCHAR                 SerialNumber[WINBIO_MAX_UNIT_DESC_CHARS];
    WINBIO_VERSION        FirmwareVersion;
} WINBIO_UNIT_SCHEMA;

typedef struct WINBIO_STORAGE_SCHEMA_TAG {
    WINBIO_BIOMETRIC_TYPE    BiometricFactor;
    WINBIO_UUID              DatabaseId;
    WINBIO_UUID              DataFormat;
    DWORD                    Attributes;
    WCHAR                    FilePath[WINBIO_MAX_FILE_PATH_CHARS];
    WCHAR                    ConnectionString[WINBIO_MAX_FILE_PATH_CHARS];
} WINBIO_STORAGE_SCHEMA;

typedef struct WINBIO_DB_RECORD_TAG {
    BOOL                     InUse;
    DWORD                    DbIndex;
    WINBIO_IDENTITY          Identity;
    WINBIO_BIOMETRIC_SUBTYPE SubFactor;
    BYTE                     Reserved[3];
    ULONG                    TemplateSize;
    BYTE                     TemplateData[WINBIO_MAX_TEMPLATE_SIZE];
    ULONGLONG                IdentityHash;
} WINBIO_DB_RECORD;

typedef struct WINBIO_DATABASE_ENTRY_TAG {
    BOOL                     InUse;
    BOOL                     Open;
    DWORD                    Handle;
    WINBIO_UUID              DatabaseId;
    WINBIO_UUID              DataFormat;
    WINBIO_BIOMETRIC_TYPE    BiometricFactor;
    DWORD                    Attributes;
    DWORD                    RecordCount;
    DWORD                    MaxRecords;
} WINBIO_DATABASE_ENTRY;

typedef struct WINBIO_SESSION_ENTRY_TAG {
    BOOL                     InUse;
    WINBIO_SESSION_HANDLE    Handle;
    WINBIO_POOL_TYPE         PoolType;
    WINBIO_BIOMETRIC_TYPE    Factor;
    WINBIO_SESSION_FLAGS     Flags;
    DWORD                    DatabaseCount;
    WINBIO_UUID              DatabaseId;
    BOOL                     HasDatabaseId;
    BOOL                     UnitLocked;
    WINBIO_UNIT_ID           LockedUnitId;
    DWORD                    CancelCount;
    BOOL                     EnrollInProgress;
} WINBIO_SESSION_ENTRY;

typedef struct WINBIO_BIR_VALIDATION_REPORT_TAG {
    HRESULT Status;
    DWORD   TotalSize;
    DWORD   HeaderOffset;
    DWORD   HeaderSize;
    DWORD   StandardOffset;
    DWORD   StandardSize;
    DWORD   VendorOffset;
    DWORD   VendorSize;
    DWORD   SignatureOffset;
    DWORD   SignatureSize;
    DWORD   Factor;
    DWORD   Purpose;
    DWORD   DataFlags;
    DWORD   Subtype;
    DWORD   DataQuality;
} WINBIO_BIR_VALIDATION_REPORT;

/* ---- Freestanding memory helpers ---- */

INTERNAL void wb_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = val;
    }
}

INTERNAL void wb_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int wb_memcmp(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (pa[i] < pb[i]) ? -1 : 1;
        }
    }
    return 0;
}

INTERNAL uint32_t wb_read_u32_le(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void wb_write_u32_le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL uint16_t wb_read_u16_le(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0]) | ((uint16_t)p[1] << 8));
}

INTERNAL void wb_write_u16_le(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL BOOL wb_range_ok(ULONG offset, ULONG size, ULONG total_size) {
    if (size == 0u) {
        return TRUE;
    }
    if (offset > total_size) {
        return FALSE;
    }
    if (size > total_size - offset) {
        return FALSE;
    }
    return TRUE;
}

INTERNAL BOOL wb_ranges_overlap(ULONG off_a, ULONG size_a, ULONG off_b, ULONG size_b) {
    ULONG end_a;
    ULONG end_b;
    if (size_a == 0u || size_b == 0u) {
        return FALSE;
    }
    end_a = off_a + size_a;
    end_b = off_b + size_b;
    if (off_a < end_b && off_b < end_a) {
        return TRUE;
    }
    return FALSE;
}

INTERNAL uint32_t wb_fnv1a_32(const BYTE *data, size_t len) {
    uint32_t h = 2166136261u;
    size_t i;
    for (i = 0; i < len; i++) {
        h ^= (uint32_t)data[i];
        h *= 16777619u;
    }
    return h;
}

/* ---- Static module state ---- */

static WINBIO_SESSION_ENTRY  g_sessions[WINBIO_MAX_SESSIONS];
static WINBIO_DATABASE_ENTRY g_databases[WINBIO_MAX_DATABASES];
static WINBIO_DB_RECORD      g_records[WINBIO_MAX_RECORDS];
static DWORD                 g_next_session_seq = 0u;
static DWORD                 g_next_db_seq = 0u;
static BYTE                  g_scratch[WINBIO_SCRATCH_BUFFER_SIZE];

/* Default well-known GUIDs */
static const WINBIO_UUID k_default_db_guid = {
    0x6E3E26A1u, 0x3D62u, 0x45B7u,
    { 0x9Au, 0x2Bu, 0x10u, 0xC4u, 0x55u, 0xD8u, 0x7Eu, 0x01u }
};

static const WINBIO_UUID k_default_format_guid = {
    0x9B2D1F04u, 0x8C31u, 0x4A12u,
    { 0xB0u, 0x01u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x01u }
};

/* ---- Scratch & reset helpers ---- */

WASM_EXPORT BYTE *WinBioGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD WinBioGetScratchBufferSize(void) {
    return (DWORD)WINBIO_SCRATCH_BUFFER_SIZE;
}

WASM_EXPORT void WinBioResetState(void) {
    wb_memset(g_sessions, 0, sizeof(g_sessions));
    wb_memset(g_databases, 0, sizeof(g_databases));
    wb_memset(g_records, 0, sizeof(g_records));
    wb_memset(g_scratch, 0, sizeof(g_scratch));
    g_next_session_seq = 0u;
    g_next_db_seq = 0u;
}

/* ---- Internal lookup helpers ---- */

INTERNAL WINBIO_SESSION_ENTRY *wb_find_session(WINBIO_SESSION_HANDLE handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0; i < WINBIO_MAX_SESSIONS; i++) {
        if (g_sessions[i].InUse && g_sessions[i].Handle == handle) {
            return &g_sessions[i];
        }
    }
    return NULL;
}

INTERNAL WINBIO_DATABASE_ENTRY *wb_find_db_by_guid(const WINBIO_UUID *id) {
    DWORD i;
    if (id == NULL) {
        return NULL;
    }
    for (i = 0; i < WINBIO_MAX_DATABASES; i++) {
        if (g_databases[i].InUse &&
            wb_memcmp(&g_databases[i].DatabaseId, id, sizeof(WINBIO_UUID)) == 0) {
            return &g_databases[i];
        }
    }
    return NULL;
}

INTERNAL WINBIO_DATABASE_ENTRY *wb_find_db_by_handle(DWORD db_handle) {
    DWORD i;
    if (db_handle == 0u) {
        return NULL;
    }
    for (i = 0; i < WINBIO_MAX_DATABASES; i++) {
        if (g_databases[i].InUse && g_databases[i].Handle == db_handle) {
            return &g_databases[i];
        }
    }
    return NULL;
}

INTERNAL BOOL wb_guid_is_zero(const WINBIO_UUID *g) {
    const BYTE *p = (const BYTE *)g;
    size_t i;
    for (i = 0; i < sizeof(WINBIO_UUID); i++) {
        if (p[i] != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Factor / subtype / pool flag helpers ---- */

WASM_EXPORT BOOL WinBioIsKnownFactor(WINBIO_BIOMETRIC_TYPE factor) {
    if (factor == WINBIO_NO_TYPE) {
        return FALSE;
    }
    return ((factor & ~WINBIO_KNOWN_FACTOR_MASK) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinBioIsSingleFactor(WINBIO_BIOMETRIC_TYPE factor) {
    if (!WinBioIsKnownFactor(factor)) {
        return FALSE;
    }
    if (factor == WINBIO_TYPE_MULTIPLE) {
        return FALSE;
    }
    return ((factor & (factor - 1u)) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT DWORD WinBioCountFactors(WINBIO_BIOMETRIC_TYPE factor) {
    DWORD count = 0u;
    DWORD v = factor & WINBIO_KNOWN_FACTOR_MASK;
    while (v != 0u) {
        v &= (v - 1u);
        count++;
    }
    return count;
}

WASM_EXPORT BOOL WinBioIsSupportedPoolFactor(WINBIO_BIOMETRIC_TYPE factor) {
    if (!WinBioIsSingleFactor(factor)) {
        return FALSE;
    }
    return ((factor & WINBIO_SUPPORTED_POOL_FACTORS) != 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinBioIsValidPoolType(WINBIO_POOL_TYPE pool_type) {
    return (pool_type == WINBIO_POOL_SYSTEM ||
            pool_type == WINBIO_POOL_PRIVATE ||
            pool_type == WINBIO_POOL_UNASSIGNED) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinBioIsValidSessionFlags(WINBIO_SESSION_FLAGS flags) {
    if ((flags & ~WINBIO_FLAG_VALID_MASK) != 0u) {
        return FALSE;
    }
    /* BASIC and ADVANCED are mutually exclusive */
    if ((flags & WINBIO_FLAG_BASIC) != 0u &&
        (flags & WINBIO_FLAG_ADVANCED) != 0u) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL WinBioIsValidSubtype(BYTE subtype) {
    if (subtype <= WINBIO_ANSI_381_POS_LH_LITTLE_FINGER ||
        subtype == WINBIO_SUBTYPE_ANY) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL WinBioIsValidDatabaseFlags(DWORD flags) {
    return ((flags & ~WINBIO_DB_FLAG_MASK) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinBioIsValidPurpose(WINBIO_BIR_PURPOSE purpose) {
    if (purpose == WINBIO_PURPOSE_NO_PURPOSE_AVAILABLE) {
        return TRUE;
    }
    return ((purpose & ~WINBIO_PURPOSE_VALID_MASK) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinBioIsValidBirDataFlags(BYTE data_flags) {
    if ((data_flags & ~WINBIO_DATA_FLAG_VALID_MASK) != 0u) {
        return FALSE;
    }
    return TRUE;
}

/* ---- Identity helpers (WINBIO_IDENTITY: NULL, WILDCARD, GUID, SID) ---- */

WASM_EXPORT HRESULT WinBioIdentityInitNull(WINBIO_IDENTITY *identity) {
    if (identity == NULL) {
        return E_POINTER;
    }
    wb_memset(identity, 0, sizeof(WINBIO_IDENTITY));
    identity->Type = WINBIO_ID_TYPE_NULL;
    identity->Value.Null = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioIdentityInitWildcard(WINBIO_IDENTITY *identity) {
    if (identity == NULL) {
        return E_POINTER;
    }
    wb_memset(identity, 0, sizeof(WINBIO_IDENTITY));
    identity->Type = WINBIO_ID_TYPE_WILDCARD;
    identity->Value.Wildcard = WINBIO_ID_TYPE_WILDCARD;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioIdentityInitGuid(WINBIO_IDENTITY *identity,
                                           const WINBIO_UUID *guid) {
    if (identity == NULL || guid == NULL) {
        return E_POINTER;
    }
    wb_memset(identity, 0, sizeof(WINBIO_IDENTITY));
    identity->Type = WINBIO_ID_TYPE_GUID;
    wb_memcpy(&identity->Value.TemplateGuid, guid, sizeof(WINBIO_UUID));
    return S_OK;
}

WASM_EXPORT HRESULT WinBioIdentityValidateSidBytes(const BYTE *sid_bytes,
                                                   DWORD sid_size) {
    BYTE revision;
    BYTE sub_auth_count;
    DWORD expected_size;
    if (sid_bytes == NULL) {
        return E_POINTER;
    }
    if (sid_size < 8u || sid_size > WINBIO_SECURITY_MAX_SID_SIZE) {
        return WINBIO_E_INVALID_IDENTITY;
    }
    revision = sid_bytes[0];
    sub_auth_count = sid_bytes[1];
    if (revision != WINBIO_SID_REVISION) {
        return WINBIO_E_INVALID_IDENTITY;
    }
    if (sub_auth_count > WINBIO_SID_MAX_SUB_AUTH) {
        return WINBIO_E_INVALID_IDENTITY;
    }
    expected_size = 8u + 4u * (DWORD)sub_auth_count;
    if (sid_size != expected_size) {
        return WINBIO_E_INVALID_IDENTITY;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WinBioIdentityInitSid(WINBIO_IDENTITY *identity,
                                          const BYTE *sid_bytes,
                                          DWORD sid_size) {
    HRESULT hr;
    if (identity == NULL || sid_bytes == NULL) {
        return E_POINTER;
    }
    hr = WinBioIdentityValidateSidBytes(sid_bytes, sid_size);
    if (hr != S_OK) {
        return hr;
    }
    wb_memset(identity, 0, sizeof(WINBIO_IDENTITY));
    identity->Type = WINBIO_ID_TYPE_SID;
    identity->Value.AccountSid.Size = sid_size;
    wb_memcpy(identity->Value.AccountSid.Data, sid_bytes, sid_size);
    return S_OK;
}

WASM_EXPORT HRESULT WinBioIdentityValidate(const WINBIO_IDENTITY *identity) {
    if (identity == NULL) {
        return E_POINTER;
    }
    switch (identity->Type) {
        case WINBIO_ID_TYPE_NULL:
            return (identity->Value.Null == 0u) ? S_OK : WINBIO_E_INVALID_IDENTITY;
        case WINBIO_ID_TYPE_WILDCARD:
            return S_OK;
        case WINBIO_ID_TYPE_GUID:
            return wb_guid_is_zero(&identity->Value.TemplateGuid)
                ? WINBIO_E_INVALID_IDENTITY
                : S_OK;
        case WINBIO_ID_TYPE_SID:
            return WinBioIdentityValidateSidBytes(
                identity->Value.AccountSid.Data,
                identity->Value.AccountSid.Size);
        default:
            return WINBIO_E_INVALID_IDENTITY;
    }
}

WASM_EXPORT BOOL WinBioIdentityEqual(const WINBIO_IDENTITY *a,
                                     const WINBIO_IDENTITY *b) {
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    if (a->Type != b->Type) {
        return FALSE;
    }
    switch (a->Type) {
        case WINBIO_ID_TYPE_NULL:
        case WINBIO_ID_TYPE_WILDCARD:
            return TRUE;
        case WINBIO_ID_TYPE_GUID:
            return (wb_memcmp(&a->Value.TemplateGuid,
                              &b->Value.TemplateGuid,
                              sizeof(WINBIO_UUID)) == 0) ? TRUE : FALSE;
        case WINBIO_ID_TYPE_SID:
            if (a->Value.AccountSid.Size != b->Value.AccountSid.Size) {
                return FALSE;
            }
            if (a->Value.AccountSid.Size > WINBIO_SECURITY_MAX_SID_SIZE) {
                return FALSE;
            }
            return (wb_memcmp(a->Value.AccountSid.Data,
                              b->Value.AccountSid.Data,
                              a->Value.AccountSid.Size) == 0) ? TRUE : FALSE;
        default:
            return FALSE;
    }
}

WASM_EXPORT DWORD WinBioIdentityHash(const WINBIO_IDENTITY *identity) {
    BYTE tag[4];
    uint32_t h;
    if (identity == NULL) {
        return 0u;
    }
    wb_write_u32_le(tag, identity->Type);
    h = wb_fnv1a_32(tag, 4u);
    if (identity->Type == WINBIO_ID_TYPE_GUID) {
        h ^= wb_fnv1a_32((const BYTE *)&identity->Value.TemplateGuid,
                         sizeof(WINBIO_UUID));
    } else if (identity->Type == WINBIO_ID_TYPE_SID &&
               identity->Value.AccountSid.Size <= WINBIO_SECURITY_MAX_SID_SIZE) {
        h ^= wb_fnv1a_32(identity->Value.AccountSid.Data,
                         identity->Value.AccountSid.Size);
    }
    return h;
}

/* ---- BIR header & data-block validation and framing ---- */

WASM_EXPORT DWORD WinBioBirGetStructSize(void) {
    return (DWORD)sizeof(WINBIO_BIR);
}

WASM_EXPORT DWORD WinBioBirGetHeaderStructSize(void) {
    return (DWORD)sizeof(WINBIO_BIR_HEADER);
}

WASM_EXPORT DWORD WinBioIdentityGetStructSize(void) {
    return (DWORD)sizeof(WINBIO_IDENTITY);
}

WASM_EXPORT HRESULT WinBioBirValidateHeader(const WINBIO_BIR_HEADER *header) {
    if (header == NULL) {
        return E_POINTER;
    }
    if (header->HeaderVersion.MajorVersion != WINBIO_BIR_VERSION_MAJOR ||
        header->HeaderVersion.MinorVersion != WINBIO_BIR_VERSION_MINOR) {
        return WINBIO_E_BAD_BIR;
    }
    if (!WinBioIsValidBirDataFlags(header->DataFlags)) {
        return WINBIO_E_BAD_BIR;
    }
    if ((header->ValidFields & WINBIO_BIR_FIELD_BIOMETRIC_TYPE) != 0u) {
        if (!WinBioIsKnownFactor(header->Type)) {
            return WINBIO_E_UNSUPPORTED_FACTOR;
        }
    }
    if ((header->ValidFields & WINBIO_BIR_FIELD_SUBTYPE) != 0u) {
        if (!WinBioIsValidSubtype(header->Subtype)) {
            return WINBIO_E_INVALID_SUBTYPE;
        }
    }
    if (!WinBioIsValidPurpose(header->Purpose)) {
        return WINBIO_E_UNSUPPORTED_PURPOSE;
    }
    if ((header->ValidFields & WINBIO_BIR_FIELD_QUALITY) != 0u) {
        if (header->DataQuality > (DWORD)WINBIO_BIR_QUALITY_MAX) {
            return WINBIO_E_BAD_BIR;
        }
    }
    if ((header->ValidFields & WINBIO_BIR_FIELD_VALIDITY_PERIOD) != 0u) {
        if (header->ValidityEnd != 0u &&
            header->ValidityEnd < header->ValidityBegin) {
            return WINBIO_E_BAD_BIR;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT WinBioBirValidateBuffer(
    const BYTE *buffer,
    DWORD total_size,
    WINBIO_BIR_VALIDATION_REPORT *report) {
    WINBIO_BIR bir;
    WINBIO_BIR_HEADER hdr;
    HRESULT hr;
    ULONG base_off = (ULONG)sizeof(WINBIO_BIR);

    if (report != NULL) {
        wb_memset(report, 0, sizeof(WINBIO_BIR_VALIDATION_REPORT));
        report->TotalSize = total_size;
    }
    if (buffer == NULL) {
        if (report != NULL) report->Status = E_POINTER;
        return E_POINTER;
    }
    if (total_size < sizeof(WINBIO_BIR)) {
        if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
        return WINBIO_E_BAD_BIR;
    }

    wb_memcpy(&bir, buffer, sizeof(WINBIO_BIR));

    if (report != NULL) {
        report->HeaderOffset    = bir.HeaderBlock.Offset;
        report->HeaderSize      = bir.HeaderBlock.Size;
        report->StandardOffset  = bir.StandardDataBlock.Offset;
        report->StandardSize    = bir.StandardDataBlock.Size;
        report->VendorOffset    = bir.VendorDataBlock.Offset;
        report->VendorSize      = bir.VendorDataBlock.Size;
        report->SignatureOffset = bir.SignatureBlock.Offset;
        report->SignatureSize   = bir.SignatureBlock.Size;
    }

    /* Header block is mandatory and must hold a WINBIO_BIR_HEADER */
    if (bir.HeaderBlock.Size < sizeof(WINBIO_BIR_HEADER)) {
        if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
        return WINBIO_E_BAD_BIR;
    }
    if (bir.HeaderBlock.Offset < base_off ||
        !wb_range_ok(bir.HeaderBlock.Offset, bir.HeaderBlock.Size, total_size)) {
        if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
        return WINBIO_E_BAD_BIR;
    }

    /* Optional blocks must start at or after WINBIO_BIR and stay in bounds */
    if (bir.StandardDataBlock.Size > 0u) {
        if (bir.StandardDataBlock.Offset < base_off ||
            !wb_range_ok(bir.StandardDataBlock.Offset,
                         bir.StandardDataBlock.Size, total_size)) {
            if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
            return WINBIO_E_BAD_BIR;
        }
    }
    if (bir.VendorDataBlock.Size > 0u) {
        if (bir.VendorDataBlock.Offset < base_off ||
            !wb_range_ok(bir.VendorDataBlock.Offset,
                         bir.VendorDataBlock.Size, total_size)) {
            if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
            return WINBIO_E_BAD_BIR;
        }
    }
    if (bir.SignatureBlock.Size > 0u) {
        if (bir.SignatureBlock.Offset < base_off ||
            !wb_range_ok(bir.SignatureBlock.Offset,
                         bir.SignatureBlock.Size, total_size)) {
            if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
            return WINBIO_E_BAD_BIR;
        }
    }

    /* Reject overlapping blocks */
    if (wb_ranges_overlap(bir.HeaderBlock.Offset, bir.HeaderBlock.Size,
                          bir.StandardDataBlock.Offset, bir.StandardDataBlock.Size) ||
        wb_ranges_overlap(bir.HeaderBlock.Offset, bir.HeaderBlock.Size,
                          bir.VendorDataBlock.Offset, bir.VendorDataBlock.Size) ||
        wb_ranges_overlap(bir.HeaderBlock.Offset, bir.HeaderBlock.Size,
                          bir.SignatureBlock.Offset, bir.SignatureBlock.Size) ||
        wb_ranges_overlap(bir.StandardDataBlock.Offset, bir.StandardDataBlock.Size,
                          bir.VendorDataBlock.Offset, bir.VendorDataBlock.Size) ||
        wb_ranges_overlap(bir.StandardDataBlock.Offset, bir.StandardDataBlock.Size,
                          bir.SignatureBlock.Offset, bir.SignatureBlock.Size) ||
        wb_ranges_overlap(bir.VendorDataBlock.Offset, bir.VendorDataBlock.Size,
                          bir.SignatureBlock.Offset, bir.SignatureBlock.Size)) {
        if (report != NULL) report->Status = WINBIO_E_BAD_BIR;
        return WINBIO_E_BAD_BIR;
    }

    wb_memcpy(&hdr, buffer + bir.HeaderBlock.Offset, sizeof(WINBIO_BIR_HEADER));
    hr = WinBioBirValidateHeader(&hdr);
    if (report != NULL) {
        report->Status      = hr;
        report->Factor      = hdr.Type;
        report->Purpose     = hdr.Purpose;
        report->DataFlags   = hdr.DataFlags;
        report->Subtype     = hdr.Subtype;
        report->DataQuality = hdr.DataQuality;
    }
    return hr;
}

WASM_EXPORT HRESULT WinBioBirBuildPacket(
    BYTE *out_buf,
    DWORD out_cap,
    WINBIO_BIOMETRIC_TYPE factor,
    BYTE subtype,
    WINBIO_BIR_PURPOSE purpose,
    BYTE data_flags,
    BYTE quality,
    const BYTE *standard_data,
    DWORD standard_size,
    const BYTE *vendor_data,
    DWORD vendor_size,
    DWORD *out_written) {
    WINBIO_BIR bir;
    WINBIO_BIR_HEADER hdr;
    DWORD cur;
    DWORD total;

    if (out_written != NULL) {
        *out_written = 0u;
    }
    if (out_buf == NULL) {
        return E_POINTER;
    }
    if (!WinBioIsKnownFactor(factor)) {
        return WINBIO_E_UNSUPPORTED_FACTOR;
    }
    if (!WinBioIsValidSubtype(subtype)) {
        return WINBIO_E_INVALID_SUBTYPE;
    }
    if (!WinBioIsValidPurpose(purpose)) {
        return WINBIO_E_UNSUPPORTED_PURPOSE;
    }
    if (!WinBioIsValidBirDataFlags(data_flags)) {
        return WINBIO_E_BAD_BIR;
    }
    if (quality > WINBIO_BIR_QUALITY_MAX) {
        return WINBIO_E_BAD_BIR;
    }
    if ((standard_size > 0u && standard_data == NULL) ||
        (vendor_size > 0u && vendor_data == NULL)) {
        return E_POINTER;
    }

    total = (DWORD)(sizeof(WINBIO_BIR) + sizeof(WINBIO_BIR_HEADER));
    if (standard_size > 0xFFFFFFFFu - total) {
        return E_INVALIDARG;
    }
    total += standard_size;
    if (vendor_size > 0xFFFFFFFFu - total) {
        return E_INVALIDARG;
    }
    total += vendor_size;

    if (out_cap < total) {
        if (out_written != NULL) {
            *out_written = total;
        }
        return E_INSUFFICIENT_BUFFER;
    }

    wb_memset(&bir, 0, sizeof(bir));
    wb_memset(&hdr, 0, sizeof(hdr));

    cur = (DWORD)sizeof(WINBIO_BIR);
    bir.HeaderBlock.Offset = cur;
    bir.HeaderBlock.Size   = (DWORD)sizeof(WINBIO_BIR_HEADER);
    cur += bir.HeaderBlock.Size;

    if (standard_size > 0u) {
        bir.StandardDataBlock.Offset = cur;
        bir.StandardDataBlock.Size   = standard_size;
        wb_memcpy(out_buf + cur, standard_data, standard_size);
        cur += standard_size;
    }

    if (vendor_size > 0u) {
        bir.VendorDataBlock.Offset = cur;
        bir.VendorDataBlock.Size   = vendor_size;
        wb_memcpy(out_buf + cur, vendor_data, vendor_size);
        cur += vendor_size;
    }

    hdr.ValidFields = WINBIO_BIR_FIELD_BIOMETRIC_TYPE |
                      WINBIO_BIR_FIELD_SUBTYPE |
                      WINBIO_BIR_FIELD_DATA_FLAGS |
                      WINBIO_BIR_FIELD_QUALITY;
    hdr.HeaderVersion.MajorVersion       = WINBIO_BIR_VERSION_MAJOR;
    hdr.HeaderVersion.MinorVersion       = WINBIO_BIR_VERSION_MINOR;
    hdr.PatronHeaderVersion.MajorVersion = WINBIO_BIR_VERSION_MAJOR;
    hdr.PatronHeaderVersion.MinorVersion = WINBIO_BIR_VERSION_MINOR;
    hdr.DataFlags   = data_flags;
    hdr.Subtype     = subtype;
    hdr.Type        = factor;
    hdr.Purpose     = purpose;
    hdr.DataQuality = (DWORD)quality;

    wb_memcpy(out_buf, &bir, sizeof(bir));
    wb_memcpy(out_buf + bir.HeaderBlock.Offset, &hdr, sizeof(hdr));

    if (out_written != NULL) {
        *out_written = cur;
    }
    return S_OK;
}

/* ---- Database metadata & record pool helpers ---- */

WASM_EXPORT HRESULT WinBioDbCreate(const WINBIO_UUID *db_id,
                                   WINBIO_BIOMETRIC_TYPE factor,
                                   DWORD attributes,
                                   DWORD *out_db_handle) {
    DWORD i;
    WINBIO_DATABASE_ENTRY *entry = NULL;

    if (out_db_handle == NULL) {
        return E_POINTER;
    }
    *out_db_handle = 0u;
    if (db_id == NULL) {
        return E_POINTER;
    }
    if (wb_guid_is_zero(db_id)) {
        return E_INVALIDARG;
    }
    if (!WinBioIsSingleFactor(factor)) {
        return WINBIO_E_UNSUPPORTED_FACTOR;
    }
    if (!WinBioIsValidDatabaseFlags(attributes)) {
        return E_INVALIDARG;
    }
    if (wb_find_db_by_guid(db_id) != NULL) {
        return WINBIO_E_DATABASE_ALREADY_EXISTS;
    }

    for (i = 0; i < WINBIO_MAX_DATABASES; i++) {
        if (!g_databases[i].InUse) {
            entry = &g_databases[i];
            break;
        }
    }
    if (entry == NULL) {
        return WINBIO_E_DATABASE_CANT_CREATE;
    }

    wb_memset(entry, 0, sizeof(*entry));
    entry->InUse = TRUE;
    entry->Open = TRUE;
    g_next_db_seq++;
    entry->Handle = WINBIO_DB_HANDLE_MAGIC_BASE + g_next_db_seq;
    wb_memcpy(&entry->DatabaseId, db_id, sizeof(WINBIO_UUID));
    wb_memcpy(&entry->DataFormat, &k_default_format_guid, sizeof(WINBIO_UUID));
    entry->BiometricFactor = factor;
    entry->Attributes = attributes;
    entry->RecordCount = 0u;
    entry->MaxRecords = WINBIO_MAX_RECORDS;

    *out_db_handle = entry->Handle;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDbOpen(const WINBIO_UUID *db_id,
                                 DWORD *out_db_handle) {
    WINBIO_DATABASE_ENTRY *entry;
    if (out_db_handle == NULL) {
        return E_POINTER;
    }
    *out_db_handle = 0u;
    if (db_id == NULL) {
        return E_POINTER;
    }
    entry = wb_find_db_by_guid(db_id);
    if (entry == NULL) {
        return WINBIO_E_DATABASE_CANT_FIND;
    }
    entry->Open = TRUE;
    *out_db_handle = entry->Handle;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDbClose(DWORD db_handle) {
    WINBIO_DATABASE_ENTRY *entry = wb_find_db_by_handle(db_handle);
    if (entry == NULL) {
        return E_HANDLE;
    }
    entry->Open = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDbErase(DWORD db_handle) {
    WINBIO_DATABASE_ENTRY *entry = wb_find_db_by_handle(db_handle);
    DWORD db_idx;
    DWORD i;
    if (entry == NULL) {
        return E_HANDLE;
    }
    if (!entry->Open) {
        return WINBIO_E_INVALID_DATABASE_STATE;
    }
    db_idx = (DWORD)(entry - g_databases);
    for (i = 0; i < WINBIO_MAX_RECORDS; i++) {
        if (g_records[i].InUse && g_records[i].DbIndex == db_idx) {
            wb_memset(&g_records[i], 0, sizeof(g_records[i]));
        }
    }
    entry->RecordCount = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDbGetRecordCount(DWORD db_handle, DWORD *out_count) {
    WINBIO_DATABASE_ENTRY *entry;
    if (out_count == NULL) {
        return E_POINTER;
    }
    *out_count = 0u;
    entry = wb_find_db_by_handle(db_handle);
    if (entry == NULL) {
        return E_HANDLE;
    }
    *out_count = entry->RecordCount;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDbAddRecord(DWORD db_handle,
                                      const WINBIO_IDENTITY *identity,
                                      BYTE subtype,
                                      const BYTE *template_data,
                                      DWORD template_size) {
    WINBIO_DATABASE_ENTRY *entry;
    WINBIO_DB_RECORD *slot = NULL;
    DWORD db_idx;
    DWORD i;
    HRESULT hr;

    entry = wb_find_db_by_handle(db_handle);
    if (entry == NULL) {
        return E_HANDLE;
    }
    if (!entry->Open) {
        return WINBIO_E_INVALID_DATABASE_STATE;
    }
    hr = WinBioIdentityValidate(identity);
    if (hr != S_OK) {
        return hr;
    }
    if (!WinBioIsValidSubtype(subtype) || subtype == WINBIO_SUBTYPE_ANY) {
        return WINBIO_E_INVALID_SUBTYPE;
    }
    if (template_size == 0u || template_size > WINBIO_MAX_TEMPLATE_SIZE ||
        template_data == NULL) {
        return WINBIO_E_INVALID_TEMPLATE;
    }

    db_idx = (DWORD)(entry - g_databases);

    /* Reject duplicate (identity, subtype) in the same database */
    for (i = 0; i < WINBIO_MAX_RECORDS; i++) {
        if (g_records[i].InUse &&
            g_records[i].DbIndex == db_idx &&
            g_records[i].SubFactor == subtype &&
            WinBioIdentityEqual(&g_records[i].Identity, identity)) {
            return WINBIO_E_DUPLICATE_ENROLLMENT;
        }
    }

    for (i = 0; i < WINBIO_MAX_RECORDS; i++) {
        if (!g_records[i].InUse) {
            slot = &g_records[i];
            break;
        }
    }
    if (slot == NULL) {
        return WINBIO_E_DATABASE_FULL;
    }

    wb_memset(slot, 0, sizeof(*slot));
    slot->InUse = TRUE;
    slot->DbIndex = db_idx;
    wb_memcpy(&slot->Identity, identity, sizeof(WINBIO_IDENTITY));
    slot->SubFactor = subtype;
    slot->TemplateSize = template_size;
    wb_memcpy(slot->TemplateData, template_data, template_size);
    slot->IdentityHash = (ULONGLONG)WinBioIdentityHash(identity);
    entry->RecordCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDbFindRecord(DWORD db_handle,
                                       const WINBIO_IDENTITY *identity,
                                       BYTE subtype,
                                       BYTE *out_template,
                                       DWORD out_cap,
                                       DWORD *out_size) {
    WINBIO_DATABASE_ENTRY *entry;
    DWORD db_idx;
    DWORD i;
    HRESULT hr;

    if (out_size != NULL) {
        *out_size = 0u;
    }
    entry = wb_find_db_by_handle(db_handle);
    if (entry == NULL) {
        return E_HANDLE;
    }
    if (!entry->Open) {
        return WINBIO_E_INVALID_DATABASE_STATE;
    }
    hr = WinBioIdentityValidate(identity);
    if (hr != S_OK) {
        return hr;
    }
    if (!WinBioIsValidSubtype(subtype)) {
        return WINBIO_E_INVALID_SUBTYPE;
    }

    db_idx = (DWORD)(entry - g_databases);
    for (i = 0; i < WINBIO_MAX_RECORDS; i++) {
        if (g_records[i].InUse &&
            g_records[i].DbIndex == db_idx &&
            (subtype == WINBIO_SUBTYPE_ANY || g_records[i].SubFactor == subtype) &&
            WinBioIdentityEqual(&g_records[i].Identity, identity)) {
            if (out_size != NULL) {
                *out_size = g_records[i].TemplateSize;
            }
            if (out_template != NULL) {
                if (out_cap < g_records[i].TemplateSize) {
                    return E_INSUFFICIENT_BUFFER;
                }
                wb_memcpy(out_template,
                          g_records[i].TemplateData,
                          g_records[i].TemplateSize);
            }
            return S_OK;
        }
    }
    return WINBIO_E_DATABASE_NO_SUCH_RECORD;
}

WASM_EXPORT HRESULT WinBioDbDeleteRecord(DWORD db_handle,
                                         const WINBIO_IDENTITY *identity,
                                         BYTE subtype) {
    WINBIO_DATABASE_ENTRY *entry;
    DWORD db_idx;
    DWORD i;
    DWORD deleted = 0u;
    HRESULT hr;

    entry = wb_find_db_by_handle(db_handle);
    if (entry == NULL) {
        return E_HANDLE;
    }
    if (!entry->Open) {
        return WINBIO_E_INVALID_DATABASE_STATE;
    }
    hr = WinBioIdentityValidate(identity);
    if (hr != S_OK) {
        return hr;
    }
    if (!WinBioIsValidSubtype(subtype)) {
        return WINBIO_E_INVALID_SUBTYPE;
    }

    db_idx = (DWORD)(entry - g_databases);
    for (i = 0; i < WINBIO_MAX_RECORDS; i++) {
        if (g_records[i].InUse &&
            g_records[i].DbIndex == db_idx &&
            (subtype == WINBIO_SUBTYPE_ANY || g_records[i].SubFactor == subtype) &&
            WinBioIdentityEqual(&g_records[i].Identity, identity)) {
            wb_memset(&g_records[i], 0, sizeof(g_records[i]));
            if (entry->RecordCount > 0u) {
                entry->RecordCount--;
            }
            deleted++;
        }
    }
    return (deleted > 0u) ? S_OK : WINBIO_E_DATABASE_NO_SUCH_RECORD;
}

/* ---- Standard WinBio session & pool lifecycle APIs ---- */

WASM_EXPORT HRESULT WinBioOpenSession(
    WINBIO_BIOMETRIC_TYPE factor,
    WINBIO_POOL_TYPE pool_type,
    WINBIO_SESSION_FLAGS flags,
    WINBIO_UNIT_ID *unit_array,
    DWORD unit_count,
    const WINBIO_UUID *database_id,
    WINBIO_SESSION_HANDLE *session_handle) {
    DWORD i;
    WINBIO_SESSION_ENTRY *slot = NULL;
    DWORD db_sel;

    if (session_handle == NULL) {
        return E_POINTER;
    }
    *session_handle = 0u;

    if (!WinBioIsSingleFactor(factor)) {
        return WINBIO_E_UNSUPPORTED_FACTOR;
    }
    if (!WinBioIsValidPoolType(pool_type)) {
        return WINBIO_E_UNSUPPORTED_POOL_TYPE;
    }
    if (!WinBioIsValidSessionFlags(flags)) {
        return E_INVALIDARG;
    }
    if (pool_type == WINBIO_POOL_SYSTEM && unit_array != NULL && unit_count > 0u) {
        return E_INVALIDARG;
    }
    if (pool_type == WINBIO_POOL_PRIVATE && unit_count > 0u && unit_array == NULL) {
        return E_POINTER;
    }
    if (pool_type == WINBIO_POOL_UNASSIGNED &&
        ((flags & WINBIO_FLAG_MAINTENANCE) == 0u)) {
        return E_INVALIDARG;
    }

    db_sel = (DWORD)(uintptr_t)database_id;
    if (pool_type == WINBIO_POOL_SYSTEM &&
        db_sel != 0u &&
        db_sel != WINBIO_DB_DEFAULT_U32 &&
        db_sel != WINBIO_DB_BOOTSTRAP_U32 &&
        db_sel != WINBIO_DB_ONCHIP_U32) {
        return E_INVALIDARG;
    }

    for (i = 0; i < WINBIO_MAX_SESSIONS; i++) {
        if (!g_sessions[i].InUse) {
            slot = &g_sessions[i];
            break;
        }
    }
    if (slot == NULL) {
        return E_OUTOFMEMORY;
    }

    wb_memset(slot, 0, sizeof(*slot));
    slot->InUse = TRUE;
    g_next_session_seq++;
    slot->Handle = WINBIO_HANDLE_MAGIC_BASE + g_next_session_seq;
    slot->PoolType = pool_type;
    slot->Factor = factor;
    slot->Flags = flags;
    if (database_id != NULL &&
        db_sel != WINBIO_DB_DEFAULT_U32 &&
        db_sel != WINBIO_DB_BOOTSTRAP_U32 &&
        db_sel != WINBIO_DB_ONCHIP_U32) {
        wb_memcpy(&slot->DatabaseId, database_id, sizeof(WINBIO_UUID));
        slot->HasDatabaseId = TRUE;
    } else {
        wb_memcpy(&slot->DatabaseId, &k_default_db_guid, sizeof(WINBIO_UUID));
        slot->HasDatabaseId = TRUE;
    }

    *session_handle = slot->Handle;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioCloseSession(WINBIO_SESSION_HANDLE session_handle) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    wb_memset(slot, 0, sizeof(*slot));
    return S_OK;
}

WASM_EXPORT DWORD WinBioGetActiveSessionCount(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0; i < WINBIO_MAX_SESSIONS; i++) {
        if (g_sessions[i].InUse) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT WinBioFree(void *address) {
    (void)address;
    /* Static pool model: no heap allocation to release. */
    return S_OK;
}

WASM_EXPORT HRESULT WinBioCancel(WINBIO_SESSION_HANDLE session_handle) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    slot->CancelCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioWait(WINBIO_SESSION_HANDLE session_handle) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WinBioEnumBiometricUnits(
    WINBIO_BIOMETRIC_TYPE factor,
    WINBIO_UNIT_SCHEMA **unit_schema_array,
    DWORD *unit_count) {
    if (unit_schema_array == NULL || unit_count == NULL) {
        return E_POINTER;
    }
    *unit_schema_array = NULL;
    *unit_count = 0u;
    if (!WinBioIsKnownFactor(factor)) {
        return WINBIO_E_UNSUPPORTED_FACTOR;
    }
    /* Honest hardware state: zero biometric sensor units are attached. */
    return S_OK;
}

WASM_EXPORT HRESULT WinBioEnumDatabases(
    WINBIO_BIOMETRIC_TYPE factor,
    WINBIO_STORAGE_SCHEMA **storage_schema_array,
    DWORD *storage_count) {
    static WINBIO_STORAGE_SCHEMA s_out_schemas[WINBIO_MAX_DATABASES];
    DWORD i;
    DWORD out_n = 0u;

    if (storage_schema_array == NULL || storage_count == NULL) {
        return E_POINTER;
    }
    *storage_schema_array = NULL;
    *storage_count = 0u;
    if (!WinBioIsKnownFactor(factor)) {
        return WINBIO_E_UNSUPPORTED_FACTOR;
    }

    for (i = 0; i < WINBIO_MAX_DATABASES; i++) {
        if (g_databases[i].InUse &&
            (g_databases[i].BiometricFactor & factor) != 0u) {
            wb_memset(&s_out_schemas[out_n], 0, sizeof(WINBIO_STORAGE_SCHEMA));
            s_out_schemas[out_n].BiometricFactor = g_databases[i].BiometricFactor;
            wb_memcpy(&s_out_schemas[out_n].DatabaseId,
                      &g_databases[i].DatabaseId, sizeof(WINBIO_UUID));
            wb_memcpy(&s_out_schemas[out_n].DataFormat,
                      &g_databases[i].DataFormat, sizeof(WINBIO_UUID));
            s_out_schemas[out_n].Attributes = g_databases[i].Attributes;
            out_n++;
        }
    }

    if (out_n > 0u) {
        *storage_schema_array = s_out_schemas;
    }
    *storage_count = out_n;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioEnumServiceProviders(
    WINBIO_BIOMETRIC_TYPE factor,
    void **bsp_schema_array,
    DWORD *bsp_count) {
    if (bsp_schema_array == NULL || bsp_count == NULL) {
        return E_POINTER;
    }
    *bsp_schema_array = NULL;
    *bsp_count = 0u;
    if (!WinBioIsKnownFactor(factor)) {
        return WINBIO_E_UNSUPPORTED_FACTOR;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WinBioLocateSensor(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_UNIT_ID *unit_id) {
    WINBIO_SESSION_ENTRY *slot;
    if (unit_id == NULL) {
        return E_POINTER;
    }
    *unit_id = 0u;
    slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    /* Honest hardware state: no biometric sensor present. */
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioVerify(
    WINBIO_SESSION_HANDLE session_handle,
    const WINBIO_IDENTITY *identity,
    BYTE sub_factor,
    WINBIO_UNIT_ID *unit_id,
    BOOLEAN *match,
    WINBIO_REJECT_DETAIL *reject_detail) {
    WINBIO_SESSION_ENTRY *slot;
    HRESULT hr;

    if (unit_id != NULL) *unit_id = 0u;
    if (match != NULL) *match = FALSE;
    if (reject_detail != NULL) *reject_detail = 0u;

    slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    hr = WinBioIdentityValidate(identity);
    if (hr != S_OK) {
        return hr;
    }
    if (!WinBioIsValidSubtype(sub_factor)) {
        return WINBIO_E_INVALID_SUBTYPE;
    }
    /* Honest error: no biometric hardware sensor available to verify against. */
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioIdentify(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_UNIT_ID *unit_id,
    WINBIO_IDENTITY *identity,
    BYTE *sub_factor,
    WINBIO_REJECT_DETAIL *reject_detail) {
    WINBIO_SESSION_ENTRY *slot;

    if (unit_id != NULL) *unit_id = 0u;
    if (identity != NULL) wb_memset(identity, 0, sizeof(WINBIO_IDENTITY));
    if (sub_factor != NULL) *sub_factor = WINBIO_SUBTYPE_NO_INFORMATION;
    if (reject_detail != NULL) *reject_detail = 0u;

    slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    /* Honest error: no biometric hardware sensor available to identify from. */
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioCaptureSample(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_BIR_PURPOSE purpose,
    BYTE flags,
    WINBIO_UNIT_ID *unit_id,
    void **sample,
    DWORD *sample_size,
    WINBIO_REJECT_DETAIL *reject_detail) {
    WINBIO_SESSION_ENTRY *slot;

    if (unit_id != NULL) *unit_id = 0u;
    if (sample != NULL) *sample = NULL;
    if (sample_size != NULL) *sample_size = 0u;
    if (reject_detail != NULL) *reject_detail = 0u;

    slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (!WinBioIsValidPurpose(purpose)) {
        return WINBIO_E_UNSUPPORTED_PURPOSE;
    }
    if (!WinBioIsValidBirDataFlags(flags)) {
        return WINBIO_E_BAD_BIR;
    }
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioEnrollBegin(
    WINBIO_SESSION_HANDLE session_handle,
    BYTE sub_factor,
    WINBIO_UNIT_ID unit_id) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    (void)unit_id;
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (!WinBioIsValidSubtype(sub_factor) || sub_factor == WINBIO_SUBTYPE_ANY) {
        return WINBIO_E_INVALID_SUBTYPE;
    }
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioEnrollCapture(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_REJECT_DETAIL *reject_detail) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (reject_detail != NULL) *reject_detail = 0u;
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (!slot->EnrollInProgress) {
        return WINBIO_E_ENROLLMENT_NOT_IN_PROGRESS;
    }
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioEnrollCommit(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_IDENTITY *identity,
    BOOLEAN *is_new_template) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (identity != NULL) wb_memset(identity, 0, sizeof(WINBIO_IDENTITY));
    if (is_new_template != NULL) *is_new_template = FALSE;
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (!slot->EnrollInProgress) {
        return WINBIO_E_ENROLLMENT_NOT_IN_PROGRESS;
    }
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioEnrollDiscard(WINBIO_SESSION_HANDLE session_handle) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    slot->EnrollInProgress = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioLockUnit(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_UNIT_ID unit_id) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (unit_id == 0u) {
        return WINBIO_E_INVALID_UNIT;
    }
    return WINBIO_E_INVALID_UNIT;
}

WASM_EXPORT HRESULT WinBioUnlockUnit(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_UNIT_ID unit_id) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (unit_id == 0u) {
        return WINBIO_E_INVALID_UNIT;
    }
    return WINBIO_E_INVALID_UNIT;
}

WASM_EXPORT HRESULT WinBioGetEnrolledFactors(
    const WINBIO_IDENTITY *account_owner,
    WINBIO_BIOMETRIC_TYPE *enrolled_factors) {
    DWORD i;
    WINBIO_BIOMETRIC_TYPE mask = WINBIO_NO_TYPE;
    HRESULT hr;

    if (enrolled_factors == NULL) {
        return E_POINTER;
    }
    *enrolled_factors = WINBIO_NO_TYPE;
    hr = WinBioIdentityValidate(account_owner);
    if (hr != S_OK) {
        return hr;
    }
    for (i = 0; i < WINBIO_MAX_RECORDS; i++) {
        if (g_records[i].InUse &&
            WinBioIdentityEqual(&g_records[i].Identity, account_owner)) {
            DWORD db_idx = g_records[i].DbIndex;
            if (db_idx < WINBIO_MAX_DATABASES && g_databases[db_idx].InUse) {
                mask |= g_databases[db_idx].BiometricFactor;
            }
        }
    }
    *enrolled_factors = mask;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioDeleteTemplate(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_UNIT_ID unit_id,
    const WINBIO_IDENTITY *identity,
    BYTE sub_factor) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    (void)unit_id;
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (WinBioIdentityValidate(identity) != S_OK) {
        return WINBIO_E_INVALID_IDENTITY;
    }
    if (!WinBioIsValidSubtype(sub_factor)) {
        return WINBIO_E_INVALID_SUBTYPE;
    }
    return WINBIO_E_SENSOR_UNAVAILABLE;
}

WASM_EXPORT HRESULT WinBioGetProperty(
    WINBIO_SESSION_HANDLE session_handle,
    WINBIO_PROPERTY_TYPE property_type,
    WINBIO_PROPERTY_ID property_id,
    WINBIO_UNIT_ID unit_id,
    const WINBIO_IDENTITY *identity,
    BYTE sub_factor,
    void **property_buffer,
    DWORD *property_buffer_size) {
    WINBIO_SESSION_ENTRY *slot;
    (void)unit_id;
    (void)identity;
    (void)sub_factor;

    if (property_buffer == NULL || property_buffer_size == NULL) {
        return E_POINTER;
    }
    *property_buffer = NULL;
    *property_buffer_size = 0u;

    slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    if (property_type < WINBIO_PROPERTY_TYPE_SESSION ||
        property_type > WINBIO_PROPERTY_TYPE_ACCOUNT) {
        return WINBIO_E_INVALID_PROPERTY_TYPE;
    }
    if (property_id == 0u) {
        return WINBIO_E_INVALID_PROPERTY_ID;
    }
    return WINBIO_E_UNSUPPORTED_PROPERTY;
}

WASM_EXPORT HRESULT WinBioGetEnabledSetting(
    BOOLEAN *value,
    WINBIO_SETTING_SOURCE_TYPE *source) {
    if (value == NULL || source == NULL) {
        return E_POINTER;
    }
    *value = FALSE;
    *source = WINBIO_SETTING_SOURCE_DEFAULT;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioGetLogonSetting(
    BOOLEAN *value,
    WINBIO_SETTING_SOURCE_TYPE *source) {
    if (value == NULL || source == NULL) {
        return E_POINTER;
    }
    *value = FALSE;
    *source = WINBIO_SETTING_SOURCE_DEFAULT;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioGetDomainLogonSetting(
    BOOLEAN *value,
    WINBIO_SETTING_SOURCE_TYPE *source) {
    if (value == NULL || source == NULL) {
        return E_POINTER;
    }
    *value = FALSE;
    *source = WINBIO_SETTING_SOURCE_DEFAULT;
    return S_OK;
}

WASM_EXPORT HRESULT WinBioGetCredentialState(
    const WINBIO_IDENTITY *identity,
    WINBIO_CREDENTIAL_TYPE type,
    WINBIO_CREDENTIAL_STATE *credential_state) {
    HRESULT hr;
    (void)type;
    if (credential_state == NULL) {
        return E_POINTER;
    }
    *credential_state = WINBIO_CREDENTIAL_NOT_SET;
    hr = WinBioIdentityValidate(identity);
    if (hr != S_OK) {
        return hr;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WinBioLogonIdentifiedUser(
    WINBIO_SESSION_HANDLE session_handle) {
    WINBIO_SESSION_ENTRY *slot = wb_find_session(session_handle);
    if (slot == NULL) {
        return E_HANDLE;
    }
    return WINBIO_E_NO_MATCH;
}

/* ---- Diagnostic string lookups (static ASCII) ---- */

WASM_EXPORT const char *WinBioGetErrorName(HRESULT hr) {
    switch (hr) {
        case S_OK:                                  return "S_OK";
        case E_POINTER:                             return "E_POINTER";
        case E_HANDLE:                              return "E_HANDLE";
        case E_INVALIDARG:                          return "E_INVALIDARG";
        case E_OUTOFMEMORY:                         return "E_OUTOFMEMORY";
        case E_INSUFFICIENT_BUFFER:                 return "E_INSUFFICIENT_BUFFER";
        case WINBIO_E_UNSUPPORTED_FACTOR:           return "WINBIO_E_UNSUPPORTED_FACTOR";
        case WINBIO_E_INVALID_UNIT:                 return "WINBIO_E_INVALID_UNIT";
        case WINBIO_E_UNKNOWN_ID:                   return "WINBIO_E_UNKNOWN_ID";
        case WINBIO_E_CANCELED:                     return "WINBIO_E_CANCELED";
        case WINBIO_E_NO_MATCH:                     return "WINBIO_E_NO_MATCH";
        case WINBIO_E_BAD_CAPTURE:                  return "WINBIO_E_BAD_CAPTURE";
        case WINBIO_E_UNSUPPORTED_PURPOSE:          return "WINBIO_E_UNSUPPORTED_PURPOSE";
        case WINBIO_E_INVALID_DEVICE_STATE:         return "WINBIO_E_INVALID_DEVICE_STATE";
        case WINBIO_E_DATABASE_CANT_CREATE:         return "WINBIO_E_DATABASE_CANT_CREATE";
        case WINBIO_E_DATABASE_CANT_FIND:           return "WINBIO_E_DATABASE_CANT_FIND";
        case WINBIO_E_DATABASE_ALREADY_EXISTS:      return "WINBIO_E_DATABASE_ALREADY_EXISTS";
        case WINBIO_E_DATABASE_FULL:                return "WINBIO_E_DATABASE_FULL";
        case WINBIO_E_DATABASE_NO_SUCH_RECORD:      return "WINBIO_E_DATABASE_NO_SUCH_RECORD";
        case WINBIO_E_DUPLICATE_ENROLLMENT:         return "WINBIO_E_DUPLICATE_ENROLLMENT";
        case WINBIO_E_INVALID_PROPERTY_TYPE:        return "WINBIO_E_INVALID_PROPERTY_TYPE";
        case WINBIO_E_INVALID_PROPERTY_ID:          return "WINBIO_E_INVALID_PROPERTY_ID";
        case WINBIO_E_UNSUPPORTED_PROPERTY:         return "WINBIO_E_UNSUPPORTED_PROPERTY";
        case WINBIO_E_SENSOR_UNAVAILABLE:           return "WINBIO_E_SENSOR_UNAVAILABLE";
        case WINBIO_E_INVALID_DATABASE_STATE:       return "WINBIO_E_INVALID_DATABASE_STATE";
        case WINBIO_E_UNSUPPORTED_POOL_TYPE:        return "WINBIO_E_UNSUPPORTED_POOL_TYPE";
        case WINBIO_E_INVALID_IDENTITY:             return "WINBIO_E_INVALID_IDENTITY";
        case WINBIO_E_NO_AVAILABLE_SENSOR:          return "WINBIO_E_NO_AVAILABLE_SENSOR";
        case WINBIO_E_BAD_BIR:                      return "WINBIO_E_BAD_BIR";
        case WINBIO_E_ENROLLMENT_NOT_IN_PROGRESS:   return "WINBIO_E_ENROLLMENT_NOT_IN_PROGRESS";
        case WINBIO_E_INVALID_SUBTYPE:              return "WINBIO_E_INVALID_SUBTYPE";
        case WINBIO_E_INVALID_TEMPLATE:             return "WINBIO_E_INVALID_TEMPLATE";
        default:                                    return "WINBIO_E_UNKNOWN";
    }
}

WASM_EXPORT const char *WinBioGetFactorName(WINBIO_BIOMETRIC_TYPE factor) {
    switch (factor) {
        case WINBIO_NO_TYPE:                 return "NONE";
        case WINBIO_TYPE_MULTIPLE:           return "MULTIPLE";
        case WINBIO_TYPE_FACIAL_FEATURES:    return "FACIAL_FEATURES";
        case WINBIO_TYPE_VOICE:              return "VOICE";
        case WINBIO_TYPE_FINGERPRINT:        return "FINGERPRINT";
        case WINBIO_TYPE_IRIS:               return "IRIS";
        case WINBIO_TYPE_RETINA:             return "RETINA";
        case WINBIO_TYPE_HAND_GEOMETRY:      return "HAND_GEOMETRY";
        case WINBIO_TYPE_SIGNATURE_DYNAMICS: return "SIGNATURE_DYNAMICS";
        case WINBIO_TYPE_KEYSTROKE_DYNAMICS: return "KEYSTROKE_DYNAMICS";
        case WINBIO_TYPE_LIP_MOVEMENT:       return "LIP_MOVEMENT";
        case WINBIO_TYPE_THERMAL_FACE_IMAGE: return "THERMAL_FACE_IMAGE";
        case WINBIO_TYPE_THERMAL_HAND_IMAGE: return "THERMAL_HAND_IMAGE";
        case WINBIO_TYPE_GAIT:               return "GAIT";
        case WINBIO_TYPE_SCENT:              return "SCENT";
        case WINBIO_TYPE_DNA:                return "DNA";
        case WINBIO_TYPE_EAR_SHAPE:          return "EAR_SHAPE";
        case WINBIO_TYPE_FINGER_GEOMETRY:    return "FINGER_GEOMETRY";
        case WINBIO_TYPE_PALM_PRINT:         return "PALM_PRINT";
        case WINBIO_TYPE_VEIN_PATTERN:       return "VEIN_PATTERN";
        case WINBIO_TYPE_FOOT_PRINT:         return "FOOT_PRINT";
        case WINBIO_TYPE_OTHER:              return "OTHER";
        case WINBIO_TYPE_PASSWORD:           return "PASSWORD";
        default:                             return "UNKNOWN";
    }
}

WASM_EXPORT const char *WinBioGetSubtypeName(BYTE subtype) {
    switch (subtype) {
        case WINBIO_SUBTYPE_NO_INFORMATION:       return "NO_INFORMATION";
        case WINBIO_ANSI_381_POS_RH_THUMB:        return "RH_THUMB";
        case WINBIO_ANSI_381_POS_RH_INDEX_FINGER: return "RH_INDEX_FINGER";
        case WINBIO_ANSI_381_POS_RH_MIDDLE_FINGER: return "RH_MIDDLE_FINGER";
        case WINBIO_ANSI_381_POS_RH_RING_FINGER:  return "RH_RING_FINGER";
        case WINBIO_ANSI_381_POS_RH_LITTLE_FINGER: return "RH_LITTLE_FINGER";
        case WINBIO_ANSI_381_POS_LH_THUMB:        return "LH_THUMB";
        case WINBIO_ANSI_381_POS_LH_INDEX_FINGER: return "LH_INDEX_FINGER";
        case WINBIO_ANSI_381_POS_LH_MIDDLE_FINGER: return "LH_MIDDLE_FINGER";
        case WINBIO_ANSI_381_POS_LH_RING_FINGER:  return "LH_RING_FINGER";
        case WINBIO_ANSI_381_POS_LH_LITTLE_FINGER: return "LH_LITTLE_FINGER";
        case WINBIO_SUBTYPE_ANY:                  return "ANY";
        default:                                  return "INVALID";
    }
}

WASM_EXPORT const char *WinBioGetPoolTypeName(WINBIO_POOL_TYPE pool_type) {
    switch (pool_type) {
        case WINBIO_POOL_UNKNOWN:    return "UNKNOWN";
        case WINBIO_POOL_SYSTEM:     return "SYSTEM";
        case WINBIO_POOL_PRIVATE:    return "PRIVATE";
        case WINBIO_POOL_UNASSIGNED: return "UNASSIGNED";
        default:                     return "INVALID";
    }
}
