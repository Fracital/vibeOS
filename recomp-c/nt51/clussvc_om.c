/*
 * Standalone C->WASM port of NT 5.1 Cluster Service Object Manager (OM).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/service/inc/om.h
 *   base/cluster/service/om/omp.h
 *   base/cluster/service/om/ominit.c
 *   base/cluster/service/om/omlist.c
 *   base/cluster/service/om/obmgmt.c
 *   base/cluster/service/om/omlog.c
 *   public/sdk/inc/winerror.h
 *
 * Freestanding design: static buffers only, no heap, no libc, no 64-bit
 * arithmetic, and no struct assignment (byte loops only to avoid memset/memcpy
 * emission under clang-19 wasm32).
 */

typedef unsigned char uint8_t;
typedef signed int int32_t;
typedef unsigned int uint32_t;

/* Win32 error codes from public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                   0U
#define ERROR_NOT_ENOUGH_MEMORY         8U
#define ERROR_INVALID_PARAMETER         87U
#define ERROR_INVALID_NAME              123U
#define ERROR_DUPLICATE_SERVICE_NAME    1078U
#define ERROR_RESOURCE_NOT_FOUND        5007U
#define ERROR_OBJECT_ALREADY_EXISTS     5010U
#define ERROR_INVALID_STATE             5023U

/* Constants from base/cluster/service/om/omp.h */
#define ENUM_GROW_SIZE                  5U

/* Constants from base/cluster/service/inc/om.h */
#define OM_FLAG_OBJECT_INSERTED         0x00000001U

/* OBJECT_TYPE enum from base/cluster/service/inc/om.h */
#define ObjectTypeResource              1U
#define ObjectTypeResType               2U
#define ObjectTypeGroup                 3U
#define ObjectTypeNode                  4U
#define ObjectTypeCluster               5U
#define ObjectTypeNetwork               6U
#define ObjectTypeNetInterface          7U
#define ObjectTypeMax                   8U

/* Freed object signature 'rFmO' and refcount sentinel from obmgmt.c */
#define OM_SIGNATURE_FREED              0x72466D4FU
#define OM_REFCOUNT_FREED_SENTINEL      0xFEEEFEEEU

/* Constants from base/cluster/service/om/omlog.c */
#define OM_UTF8_BOM_LEN                 3U
#define OM_MAX_FILE_SIZE_MB             (0xFFFFF000U / (1024U * 1024U))
#define OM_MIN_LOG_LIMIT_BYTES          (256U * 1024U)
#define OM_DEFAULT_LOG_LIMIT_BYTES      (1024U * 1024U)
#define OM_LOG_BUFFER_SIZE              (64U * 1024U)

/* Log record opcodes mirroring OmpLogPrint/OmpLogStartRecord/OmpLogStopRecord */
#define OM_LOG_OP_NONE                  0U
#define OM_LOG_OP_START                 1U
#define OM_LOG_OP_STOP                  2U
#define OM_LOG_OP_OTCREATE              3U
#define OM_LOG_OP_OBCREATE              4U
#define OM_LOG_OP_OBDELETE              5U
#define OM_LOG_OP_OBRENAME              6U
#define OM_LOG_OP_TRUNCATE              7U

/* Static capacities */
#define OM_MAX_OBJECTS                  64U
#define OM_MAX_NOTIFIES                 64U
#define OM_MAX_LOG_ENTRIES              64U
#define OM_MAX_ID_LEN                   48U
#define OM_MAX_NAME_LEN                 48U
#define OM_MAX_TYPE_NAME_LEN            32U
#define OM_IO_BUF_LEN                   128U

#define OM_EXPORT __attribute__((visibility("default")))

/* Special lock index representing global OmpObjectTypeLock */
#define OM_GLOBAL_TYPE_LOCK             0U

typedef struct _OM_OBJECT_TYPE_ENTRY {
    uint32_t in_use;
    uint32_t type;
    uint32_t signature;
    uint32_t object_size;
    uint32_t enum_key;
    int32_t  list_head;
    int32_t  list_tail;
    uint32_t lock_depth;
    uint32_t lock_owner;
    uint32_t delete_calls;
    uint32_t has_delete_cb;
    uint32_t enum_cursor;
    uint8_t  name[OM_MAX_TYPE_NAME_LEN];
} OM_OBJECT_TYPE_ENTRY;

typedef struct _OM_OBJECT_ENTRY {
    uint32_t in_use;
    uint32_t flags;
    uint32_t signature;
    uint32_t ref_count;
    uint32_t object_type;
    uint32_t enum_key;
    int32_t  next;
    int32_t  prev;
    uint32_t on_deadlist;
    uint8_t  id[OM_MAX_ID_LEN];
    uint8_t  name[OM_MAX_NAME_LEN];
} OM_OBJECT_ENTRY;

typedef struct _OM_NOTIFY_ENTRY {
    uint32_t in_use;
    uint32_t is_type_level;
    uint32_t object_type;
    int32_t  object_idx;
    uint32_t cb_id;
    uint32_t notify_mask;
    uint32_t context;
} OM_NOTIFY_ENTRY;

typedef struct _OM_LOG_ENTRY {
    uint32_t seq;
    uint32_t op;
    uint32_t object_type;
    int32_t  object_idx;
    uint32_t aux;
} OM_LOG_ENTRY;

/* Global state mirroring ominit.c, obmgmt.c, and omlog.c */
static OM_OBJECT_TYPE_ENTRY g_types[ObjectTypeMax];
static OM_OBJECT_ENTRY      g_objects[OM_MAX_OBJECTS];
static OM_NOTIFY_ENTRY      g_notifies[OM_MAX_NOTIFIES];
static OM_LOG_ENTRY         g_logs[OM_MAX_LOG_ENTRIES];
static uint8_t              g_io_buf[OM_IO_BUF_LEN];

static uint32_t g_om_inited = 0U;          /* OmInited in ominit.c */
static uint32_t g_rundown = 0U;            /* Rundown tracking flag */
static uint32_t g_last_error = 0U;         /* SetLastError backing */
static uint32_t g_created = 0U;            /* Created out param for OmCreateObject */

static uint32_t g_type_lock_depth = 0U;    /* OmpObjectTypeLock recursion */
static uint32_t g_type_lock_owner = 0U;    /* OmpObjectTypeLock owner id */
static uint32_t g_deadlock_count = 0U;     /* Detected lock inversion / contention */
static uint32_t g_deadlist_count = 0U;     /* gDeadListHead active count (OM_TRACE_REF) */
static uint32_t g_last_leaked_count = 0U;  /* Deadlist scan count at OmShutdown */

static uint32_t g_log_file_limit = OM_DEFAULT_LOG_LIMIT_BYTES;
static uint32_t g_log_lowater = 0U;
static uint32_t g_log_session_offset = OM_UTF8_BOM_LEN;
static uint32_t g_log_to_file = 0U;
static uint32_t g_log_seq = 0U;
static uint32_t g_log_count = 0U;
static uint32_t g_log_write_pos = 0U;
static uint32_t g_log_truncate_count = 0U;

/* Byte-loop helpers to avoid libc memset/memcpy/strlen emission */
static void om_zero(uint8_t *dst, uint32_t len)
{
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t om_strlen(const uint8_t *s, uint32_t max_len)
{
    uint32_t i = 0U;
    while (i < max_len && s[i] != 0U) {
        i++;
    }
    return i;
}

static void om_copy_str(uint8_t *dst, uint32_t dst_max, const uint8_t *src, uint32_t src_max)
{
    uint32_t i = 0U;
    if (dst_max == 0U) {
        return;
    }
    while (i + 1U < dst_max && i < src_max && src[i] != 0U) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0U;
}

static uint8_t om_tolower(uint8_t c)
{
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

/* Case-insensitive compare mirroring lstrcmpiW in omlist.c */
static int32_t om_stricmp(const uint8_t *a, uint32_t a_max, const uint8_t *b, uint32_t b_max)
{
    uint32_t i = 0U;
    while (i < a_max && i < b_max) {
        uint8_t ca = om_tolower(a[i]);
        uint8_t cb = om_tolower(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0U) {
            return 0;
        }
        i++;
    }
    if (i < a_max && a[i] != 0U) {
        return 1;
    }
    if (i < b_max && b[i] != 0U) {
        return -1;
    }
    return 0;
}

static void om_log_append(uint32_t op, uint32_t object_type, int32_t object_idx, uint32_t aux)
{
    OM_LOG_ENTRY *e = &g_logs[g_log_write_pos];
    e->seq = ++g_log_seq;
    e->op = op;
    e->object_type = object_type;
    e->object_idx = object_idx;
    e->aux = aux;
    g_log_write_pos++;
    if (g_log_write_pos >= OM_MAX_LOG_ENTRIES) {
        g_log_write_pos = 0U;
    }
    if (g_log_count < OM_MAX_LOG_ENTRIES) {
        g_log_count++;
    }
}

static int32_t om_valid_type(uint32_t object_type)
{
    if (object_type == 0U || object_type >= ObjectTypeMax) {
        return 0;
    }
    return 1;
}

static int32_t om_valid_obj(int32_t handle)
{
    if (handle < 0 || (uint32_t)handle >= OM_MAX_OBJECTS) {
        return 0;
    }
    if (!g_objects[handle].in_use) {
        return 0;
    }
    return 1;
}

/* OmpFindIdInList from base/cluster/service/om/omlist.c */
static int32_t omp_find_id_in_list(uint32_t object_type, const uint8_t *id, uint32_t id_max)
{
    int32_t cur = g_types[object_type].list_head;
    while (cur >= 0) {
        if (om_stricmp(g_objects[cur].id, OM_MAX_ID_LEN, id, id_max) == 0) {
            return cur;
        }
        cur = g_objects[cur].next;
    }
    return -1;
}

/* OmpFindNameInList from base/cluster/service/om/omlist.c */
static int32_t omp_find_name_in_list(uint32_t object_type, const uint8_t *name, uint32_t name_max)
{
    int32_t cur = g_types[object_type].list_head;
    while (cur >= 0) {
        if (g_objects[cur].name[0] != 0U &&
            om_stricmp(g_objects[cur].name, OM_MAX_NAME_LEN, name, name_max) == 0) {
            return cur;
        }
        cur = g_objects[cur].next;
    }
    return -1;
}

/* OmpFindNotifyCbInList from base/cluster/service/om/omlist.c */
static int32_t omp_find_notify_cb(uint32_t is_type_level, uint32_t object_type, int32_t object_idx, uint32_t cb_id)
{
    uint32_t i;
    for (i = 0U; i < OM_MAX_NOTIFIES; i++) {
        if (g_notifies[i].in_use &&
            g_notifies[i].is_type_level == is_type_level &&
            g_notifies[i].cb_id == cb_id) {
            if (is_type_level) {
                if (g_notifies[i].object_type == object_type) {
                    return (int32_t)i;
                }
            } else {
                if (g_notifies[i].object_idx == object_idx) {
                    return (int32_t)i;
                }
            }
        }
    }
    return -1;
}

static void omp_unlink_object(OM_OBJECT_TYPE_ENTRY *t, int32_t handle)
{
    OM_OBJECT_ENTRY *obj = &g_objects[handle];
    if (obj->prev >= 0) {
        g_objects[obj->prev].next = obj->next;
    } else {
        t->list_head = obj->next;
    }
    if (obj->next >= 0) {
        g_objects[obj->next].prev = obj->prev;
    } else {
        t->list_tail = obj->prev;
    }
    obj->prev = -1;
    obj->next = -1;
    obj->flags &= ~OM_FLAG_OBJECT_INSERTED;
}

static int32_t omp_alloc_object_slot(void)
{
    uint32_t i;
    for (i = 0U; i < OM_MAX_OBJECTS; i++) {
        if (!g_objects[i].in_use) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t omp_alloc_notify_slot(void)
{
    uint32_t i;
    for (i = 0U; i < OM_MAX_NOTIFIES; i++) {
        if (!g_notifies[i].in_use) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* Scratch buffer accessors for freestanding string passing */
OM_EXPORT uint32_t om_get_io_buf_ptr(void)
{
    return (uint32_t)(&g_io_buf[0]);
}

OM_EXPORT void om_set_io_buf(uint32_t offset, uint32_t val)
{
    if (offset < OM_IO_BUF_LEN) {
        g_io_buf[offset] = (uint8_t)(val & 0xFFU);
    }
}

OM_EXPORT uint32_t om_get_io_buf(uint32_t offset)
{
    if (offset < OM_IO_BUF_LEN) {
        return (uint32_t)g_io_buf[offset];
    }
    return 0U;
}

OM_EXPORT uint32_t om_get_last_error(void)
{
    return g_last_error;
}

OM_EXPORT uint32_t om_get_created(void)
{
    return g_created;
}

/* Deterministic full reset of static tables */
OM_EXPORT void om_reset(void)
{
    uint32_t i;
    om_zero((uint8_t *)g_types, sizeof(g_types));
    om_zero((uint8_t *)g_objects, sizeof(g_objects));
    om_zero((uint8_t *)g_notifies, sizeof(g_notifies));
    om_zero((uint8_t *)g_logs, sizeof(g_logs));
    om_zero(g_io_buf, sizeof(g_io_buf));

    for (i = 0U; i < ObjectTypeMax; i++) {
        g_types[i].list_head = -1;
        g_types[i].list_tail = -1;
    }
    for (i = 0U; i < OM_MAX_OBJECTS; i++) {
        g_objects[i].next = -1;
        g_objects[i].prev = -1;
    }

    g_om_inited = 0U;
    g_rundown = 0U;
    g_last_error = ERROR_SUCCESS;
    g_created = 0U;

    g_type_lock_depth = 0U;
    g_type_lock_owner = 0U;
    g_deadlock_count = 0U;
    g_deadlist_count = 0U;
    g_last_leaked_count = 0U;

    g_log_file_limit = OM_DEFAULT_LOG_LIMIT_BYTES;
    g_log_lowater = 0U;
    g_log_session_offset = OM_UTF8_BOM_LEN;
    g_log_to_file = 0U;
    g_log_seq = 0U;
    g_log_count = 0U;
    g_log_write_pos = 0U;
    g_log_truncate_count = 0U;
}

/* OmInitialize from base/cluster/service/om/ominit.c */
OM_EXPORT uint32_t om_initialize(void)
{
    uint32_t i;
    if (g_om_inited) {
        g_last_error = ERROR_DUPLICATE_SERVICE_NAME;
        return ERROR_DUPLICATE_SERVICE_NAME;
    }

    for (i = 0U; i < ObjectTypeMax; i++) {
        g_types[i].list_head = -1;
        g_types[i].list_tail = -1;
        g_types[i].lock_depth = 0U;
        g_types[i].lock_owner = 0U;
    }

    g_type_lock_depth = 0U;
    g_type_lock_owner = 0U;
    g_rundown = 0U;
    g_log_to_file = 1U;
    g_log_session_offset = OM_UTF8_BOM_LEN;
    g_log_lowater = OM_UTF8_BOM_LEN;

    /* OmpOpenObjectLog + OmpLogStartRecord */
    om_log_append(OM_LOG_OP_START, 0U, -1, g_log_file_limit);

    g_om_inited = 1U;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmShutdown from base/cluster/service/om/ominit.c */
OM_EXPORT uint32_t om_shutdown(void)
{
    uint32_t i;
    uint32_t leaked = 0U;

    g_om_inited = 0U;
    g_rundown = 1U;

    /* OM_TRACE_REF deadlist scan from ominit.c */
    for (i = 0U; i < OM_MAX_OBJECTS; i++) {
        if (g_objects[i].on_deadlist && g_objects[i].in_use) {
            leaked++;
        }
    }
    g_last_leaked_count = leaked;

    /* OmpLogStopRecord */
    om_log_append(OM_LOG_OP_STOP, 0U, -1, leaked);
    g_log_to_file = 0U;

    /* ZeroMemory(&OmpObjectTypeTable, sizeof(OmpObjectTypeTable)) */
    om_zero((uint8_t *)g_types, sizeof(g_types));
    for (i = 0U; i < ObjectTypeMax; i++) {
        g_types[i].list_head = -1;
        g_types[i].list_tail = -1;
    }

    g_last_error = ERROR_SUCCESS;
    return leaked;
}

OM_EXPORT uint32_t om_is_initialized(void)
{
    return g_om_inited;
}

OM_EXPORT uint32_t om_set_rundown(uint32_t enable)
{
    g_rundown = enable ? 1U : 0U;
    return g_rundown;
}

OM_EXPORT uint32_t om_get_rundown(void)
{
    return g_rundown;
}

/* OmCreateType from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_create_type(uint32_t object_type, uint32_t object_size, uint32_t signature, uint32_t has_delete_cb)
{
    OM_OBJECT_TYPE_ENTRY *t;

    if (!om_valid_type(object_type) || object_size == 0U) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (g_rundown) {
        g_last_error = ERROR_INVALID_STATE;
        return ERROR_INVALID_STATE;
    }

    t = &g_types[object_type];
    if (t->in_use) {
        g_last_error = ERROR_OBJECT_ALREADY_EXISTS;
        return ERROR_OBJECT_ALREADY_EXISTS;
    }

    om_zero((uint8_t *)t, sizeof(OM_OBJECT_TYPE_ENTRY));
    t->in_use = 1U;
    t->type = object_type;
    t->signature = signature;
    t->object_size = object_size;
    t->has_delete_cb = has_delete_cb ? 1U : 0U;
    t->list_head = -1;
    t->list_tail = -1;
    om_copy_str(t->name, OM_MAX_TYPE_NAME_LEN, g_io_buf, OM_IO_BUF_LEN);

    om_log_append(OM_LOG_OP_OTCREATE, object_type, -1, signature);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

OM_EXPORT uint32_t om_get_type_count(void)
{
    uint32_t i;
    uint32_t count = 0U;
    for (i = 1U; i < ObjectTypeMax; i++) {
        if (g_types[i].in_use) {
            count++;
        }
    }
    return count;
}

OM_EXPORT uint32_t om_get_type_signature(uint32_t object_type)
{
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        return 0U;
    }
    return g_types[object_type].signature;
}

OM_EXPORT uint32_t om_get_type_enum_key(uint32_t object_type)
{
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        return 0U;
    }
    return g_types[object_type].enum_key;
}

OM_EXPORT uint32_t om_get_type_delete_calls(uint32_t object_type)
{
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        return 0U;
    }
    return g_types[object_type].delete_calls;
}

/* Forward declaration used by om_create_object */
uint32_t om_set_object_name(int32_t obj_handle);
uint32_t om_dereference_object(int32_t obj_handle);

/* OmCreateObject from base/cluster/service/om/obmgmt.c
 * g_io_buf[0..] holds Id string.
 * If name_offset > 0 && name_offset < OM_IO_BUF_LEN, g_io_buf[name_offset..] holds optional Name.
 */
OM_EXPORT int32_t om_create_object(uint32_t object_type, uint32_t name_offset)
{
    OM_OBJECT_TYPE_ENTRY *t;
    int32_t existing;
    int32_t slot;
    OM_OBJECT_ENTRY *obj;
    uint8_t id_tmp[OM_MAX_ID_LEN];
    uint8_t name_tmp[OM_MAX_NAME_LEN];
    uint32_t has_name = 0U;

    g_created = 0U;

    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    if (g_rundown) {
        g_last_error = ERROR_INVALID_STATE;
        return -1;
    }
    if (g_io_buf[0] == 0U) {
        g_last_error = ERROR_INVALID_NAME;
        return -1;
    }

    t = &g_types[object_type];
    om_copy_str(id_tmp, OM_MAX_ID_LEN, g_io_buf, OM_IO_BUF_LEN);
    name_tmp[0] = 0U;
    if (name_offset > 0U && name_offset < OM_IO_BUF_LEN && g_io_buf[name_offset] != 0U) {
        om_copy_str(name_tmp, OM_MAX_NAME_LEN, &g_io_buf[name_offset], OM_IO_BUF_LEN - name_offset);
        has_name = 1U;
    }

    /* Try to open existing inserted object first (OmReferenceObjectById) */
    existing = omp_find_id_in_list(object_type, id_tmp, OM_MAX_ID_LEN);
    if (existing >= 0) {
        g_objects[existing].ref_count++;
        g_last_error = ERROR_SUCCESS;
        if (has_name) {
            om_copy_str(g_io_buf, OM_IO_BUF_LEN, name_tmp, OM_MAX_NAME_LEN);
            if (om_set_object_name(existing) != ERROR_SUCCESS) {
                om_dereference_object(existing);
                return -1;
            }
        }
        g_created = 0U;
        return existing;
    }

    /* If name given, ensure uniqueness in inserted list */
    if (has_name && omp_find_name_in_list(object_type, name_tmp, OM_MAX_NAME_LEN) >= 0) {
        g_last_error = ERROR_OBJECT_ALREADY_EXISTS;
        return -1;
    }

    slot = omp_alloc_object_slot();
    if (slot < 0) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return -1;
    }

    obj = &g_objects[slot];
    om_zero((uint8_t *)obj, sizeof(OM_OBJECT_ENTRY));
    obj->in_use = 1U;
    obj->signature = t->signature;
    obj->ref_count = 1U;
    obj->object_type = object_type;
    obj->next = -1;
    obj->prev = -1;
    obj->on_deadlist = 1U;
    g_deadlist_count++;
    om_copy_str(obj->id, OM_MAX_ID_LEN, id_tmp, OM_MAX_ID_LEN);
    if (has_name) {
        om_copy_str(obj->name, OM_MAX_NAME_LEN, name_tmp, OM_MAX_NAME_LEN);
    }

    g_created = 1U;
    om_log_append(OM_LOG_OP_OBCREATE, object_type, slot, obj->signature);
    g_last_error = ERROR_SUCCESS;
    return slot;
}

/* OmInsertObject from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_insert_object(int32_t obj_handle)
{
    OM_OBJECT_ENTRY *obj;
    OM_OBJECT_TYPE_ENTRY *t;

    if (!om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    obj = &g_objects[obj_handle];
    if (!om_valid_type(obj->object_type) || !g_types[obj->object_type].in_use) {
        g_last_error = ERROR_INVALID_STATE;
        return ERROR_INVALID_STATE;
    }
    if (obj->flags & OM_FLAG_OBJECT_INSERTED) {
        g_last_error = ERROR_OBJECT_ALREADY_EXISTS;
        return ERROR_OBJECT_ALREADY_EXISTS;
    }

    t = &g_types[obj->object_type];
    if (omp_find_id_in_list(obj->object_type, obj->id, OM_MAX_ID_LEN) >= 0) {
        g_last_error = ERROR_OBJECT_ALREADY_EXISTS;
        return ERROR_OBJECT_ALREADY_EXISTS;
    }

    obj->enum_key = ++t->enum_key;
    obj->prev = t->list_tail;
    obj->next = -1;
    if (t->list_tail >= 0) {
        g_objects[t->list_tail].next = obj_handle;
    } else {
        t->list_head = obj_handle;
    }
    t->list_tail = obj_handle;
    obj->flags |= OM_FLAG_OBJECT_INSERTED;

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmRemoveObject from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_remove_object(int32_t obj_handle)
{
    OM_OBJECT_ENTRY *obj;
    OM_OBJECT_TYPE_ENTRY *t;

    if (!om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    obj = &g_objects[obj_handle];
    if (!(obj->flags & OM_FLAG_OBJECT_INSERTED)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    t = &g_types[obj->object_type];
    omp_unlink_object(t, obj_handle);
    om_log_append(OM_LOG_OP_OBDELETE, obj->object_type, obj_handle, obj->enum_key);

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmReferenceObject / OmpReferenceHeader from base/cluster/service/inc/om.h */
OM_EXPORT uint32_t om_reference_object(int32_t obj_handle)
{
    if (!om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }
    if (g_objects[obj_handle].ref_count == OM_REFCOUNT_FREED_SENTINEL ||
        g_objects[obj_handle].ref_count == 0U) {
        g_last_error = ERROR_INVALID_STATE;
        return 0U;
    }
    g_objects[obj_handle].ref_count++;
    g_last_error = ERROR_SUCCESS;
    return g_objects[obj_handle].ref_count;
}

/* OmpDereferenceObject from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_dereference_object(int32_t obj_handle)
{
    OM_OBJECT_ENTRY *obj;
    OM_OBJECT_TYPE_ENTRY *t;

    if (!om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFU;
    }

    obj = &g_objects[obj_handle];
    if (obj->ref_count == OM_REFCOUNT_FREED_SENTINEL || obj->ref_count == 0U) {
        g_last_error = ERROR_INVALID_STATE;
        return 0xFFFFFFFFU;
    }

    obj->ref_count--;
    if (obj->ref_count == 0U) {
        t = &g_types[obj->object_type];
        if (obj->flags & OM_FLAG_OBJECT_INSERTED) {
            omp_unlink_object(t, obj_handle);
        }
        if (t->in_use && t->has_delete_cb) {
            t->delete_calls++;
        }
        obj->signature = OM_SIGNATURE_FREED;
        obj->ref_count = OM_REFCOUNT_FREED_SENTINEL;
        if (obj->on_deadlist) {
            obj->on_deadlist = 0U;
            if (g_deadlist_count > 0U) {
                g_deadlist_count--;
            }
        }
        obj->in_use = 0U;
        g_last_error = ERROR_SUCCESS;
        return 0U;
    }

    g_last_error = ERROR_SUCCESS;
    return obj->ref_count;
}

/* OmSetObjectName from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_set_object_name(int32_t obj_handle)
{
    OM_OBJECT_ENTRY *obj;
    int32_t dup;

    if (g_io_buf[0] == 0U) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }
    if (!om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    obj = &g_objects[obj_handle];
    dup = omp_find_name_in_list(obj->object_type, g_io_buf, OM_IO_BUF_LEN);
    if (dup >= 0) {
        if (dup != obj_handle) {
            g_last_error = ERROR_OBJECT_ALREADY_EXISTS;
            return ERROR_OBJECT_ALREADY_EXISTS;
        }
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    om_copy_str(obj->name, OM_MAX_NAME_LEN, g_io_buf, OM_IO_BUF_LEN);
    om_log_append(OM_LOG_OP_OBRENAME, obj->object_type, obj_handle, om_strlen(obj->name, OM_MAX_NAME_LEN));
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmpReferenceObjectById from base/cluster/service/om/obmgmt.c */
OM_EXPORT int32_t om_reference_object_by_id(uint32_t object_type)
{
    int32_t found;
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return -1;
    }
    found = omp_find_id_in_list(object_type, g_io_buf, OM_IO_BUF_LEN);
    if (found < 0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return -1;
    }
    g_objects[found].ref_count++;
    g_last_error = ERROR_SUCCESS;
    return found;
}

/* OmpReferenceObjectByName from base/cluster/service/om/obmgmt.c */
OM_EXPORT int32_t om_reference_object_by_name(uint32_t object_type)
{
    int32_t found;
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return -1;
    }
    found = omp_find_name_in_list(object_type, g_io_buf, OM_IO_BUF_LEN);
    if (found < 0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return -1;
    }
    g_objects[found].ref_count++;
    g_last_error = ERROR_SUCCESS;
    return found;
}

/* OmCountObjects from base/cluster/service/om/obmgmt.c */
OM_EXPORT int32_t om_count_objects(uint32_t object_type)
{
    int32_t cur;
    int32_t count = 0;
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return -1;
    }
    cur = g_types[object_type].list_head;
    while (cur >= 0) {
        count++;
        cur = g_objects[cur].next;
    }
    g_last_error = ERROR_SUCCESS;
    return count;
}

OM_EXPORT uint32_t om_get_object_refcount(int32_t obj_handle)
{
    if (obj_handle < 0 || (uint32_t)obj_handle >= OM_MAX_OBJECTS) {
        return 0U;
    }
    return g_objects[obj_handle].ref_count;
}

OM_EXPORT uint32_t om_get_object_flags(int32_t obj_handle)
{
    if (!om_valid_obj(obj_handle)) {
        return 0U;
    }
    return g_objects[obj_handle].flags;
}

OM_EXPORT uint32_t om_get_object_enum_key(int32_t obj_handle)
{
    if (!om_valid_obj(obj_handle)) {
        return 0U;
    }
    return g_objects[obj_handle].enum_key;
}

OM_EXPORT uint32_t om_get_object_signature(int32_t obj_handle)
{
    if (obj_handle < 0 || (uint32_t)obj_handle >= OM_MAX_OBJECTS) {
        return 0U;
    }
    return g_objects[obj_handle].signature;
}

OM_EXPORT uint32_t om_get_object_type(int32_t obj_handle)
{
    if (!om_valid_obj(obj_handle)) {
        return 0U;
    }
    return g_objects[obj_handle].object_type;
}

/* Enumeration cursor mirroring OmEnumObjects EnumKey skip logic in obmgmt.c */
OM_EXPORT uint32_t om_enum_begin(uint32_t object_type)
{
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_types[object_type].enum_cursor = 0U;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

OM_EXPORT int32_t om_enum_next(uint32_t object_type)
{
    OM_OBJECT_TYPE_ENTRY *t;
    int32_t cur;

    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return -1;
    }

    t = &g_types[object_type];
    cur = t->list_head;
    while (cur >= 0 && g_objects[cur].enum_key <= t->enum_cursor) {
        cur = g_objects[cur].next;
    }

    if (cur < 0) {
        g_last_error = ERROR_SUCCESS;
        return -1;
    }

    t->enum_cursor = g_objects[cur].enum_key;
    /* OmEnumObjects references the returned object before callout */
    g_objects[cur].ref_count++;
    g_last_error = ERROR_SUCCESS;
    return cur;
}

OM_EXPORT uint32_t om_enum_cursor_key(uint32_t object_type)
{
    if (!om_valid_type(object_type) || !g_types[object_type].in_use) {
        return 0U;
    }
    return g_types[object_type].enum_cursor;
}

/* OmRegisterTypeNotify from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_register_type_notify(uint32_t object_type, uint32_t cb_id, uint32_t notify_mask, uint32_t context)
{
    int32_t idx;
    if (cb_id == 0U || !om_valid_type(object_type) || !g_types[object_type].in_use) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    idx = omp_find_notify_cb(1U, object_type, -1, cb_id);
    if (idx < 0) {
        idx = omp_alloc_notify_slot();
        if (idx < 0) {
            g_last_error = ERROR_NOT_ENOUGH_MEMORY;
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        g_notifies[idx].in_use = 1U;
        g_notifies[idx].is_type_level = 1U;
        g_notifies[idx].object_type = object_type;
        g_notifies[idx].object_idx = -1;
        g_notifies[idx].cb_id = cb_id;
    }

    g_notifies[idx].notify_mask = notify_mask;
    g_notifies[idx].context = context;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmRegisterNotify from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_register_notify(int32_t obj_handle, uint32_t cb_id, uint32_t notify_mask, uint32_t context)
{
    int32_t idx;
    if (cb_id == 0U || !om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    idx = omp_find_notify_cb(0U, g_objects[obj_handle].object_type, obj_handle, cb_id);
    if (idx < 0) {
        idx = omp_alloc_notify_slot();
        if (idx < 0) {
            g_last_error = ERROR_NOT_ENOUGH_MEMORY;
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        g_notifies[idx].in_use = 1U;
        g_notifies[idx].is_type_level = 0U;
        g_notifies[idx].object_type = g_objects[obj_handle].object_type;
        g_notifies[idx].object_idx = obj_handle;
        g_notifies[idx].cb_id = cb_id;
    }

    g_notifies[idx].notify_mask = notify_mask;
    g_notifies[idx].context = context;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmDeregisterNotify from base/cluster/service/om/obmgmt.c */
OM_EXPORT uint32_t om_deregister_notify(int32_t obj_handle, uint32_t cb_id)
{
    int32_t idx;
    if (cb_id == 0U || !om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    idx = omp_find_notify_cb(0U, g_objects[obj_handle].object_type, obj_handle, cb_id);
    if (idx < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    om_zero((uint8_t *)&g_notifies[idx], sizeof(OM_NOTIFY_ENTRY));
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* OmNotifyCb / OmpGetCbList dispatch count (ENUM_GROW_SIZE batching) */
OM_EXPORT uint32_t om_notify_cb(int32_t obj_handle, uint32_t notification)
{
    uint32_t i;
    uint32_t obj_type;
    uint32_t matched = 0U;
    uint32_t total = 0U;
    uint32_t cap = ENUM_GROW_SIZE;

    if (!om_valid_obj(obj_handle)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }

    obj_type = g_objects[obj_handle].object_type;

    /* Type-level callbacks first (OmpGetCbList order in obmgmt.c) */
    for (i = 0U; i < OM_MAX_NOTIFIES; i++) {
        if (g_notifies[i].in_use && g_notifies[i].is_type_level &&
            g_notifies[i].object_type == obj_type) {
            total++;
            if (total > cap) {
                cap += ENUM_GROW_SIZE;
            }
            if (g_notifies[i].notify_mask & notification) {
                matched++;
            }
        }
    }

    /* Object-level callbacks second */
    for (i = 0U; i < OM_MAX_NOTIFIES; i++) {
        if (g_notifies[i].in_use && !g_notifies[i].is_type_level &&
            g_notifies[i].object_idx == obj_handle) {
            total++;
            if (total > cap) {
                cap += ENUM_GROW_SIZE;
            }
            if (g_notifies[i].notify_mask & notification) {
                matched++;
            }
        }
    }

    g_last_error = ERROR_SUCCESS;
    return matched;
}

/* Lock-order & deadlock tracking for OmpObjectTypeLock (0) and per-type locks (1..7) */
OM_EXPORT uint32_t om_lock_acquire(uint32_t object_type, uint32_t owner_id)
{
    if (owner_id == 0U || object_type >= ObjectTypeMax) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    if (object_type == OM_GLOBAL_TYPE_LOCK) {
        if (g_type_lock_depth > 0U && g_type_lock_owner != owner_id) {
            g_deadlock_count++;
            g_last_error = ERROR_INVALID_STATE;
            return ERROR_INVALID_STATE;
        }
        g_type_lock_owner = owner_id;
        g_type_lock_depth++;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    /* Lock order violation: taking per-type lock while another owner holds global lock */
    if (g_type_lock_depth > 0U && g_type_lock_owner != owner_id) {
        g_deadlock_count++;
        g_last_error = ERROR_INVALID_STATE;
        return ERROR_INVALID_STATE;
    }
    if (g_types[object_type].lock_depth > 0U && g_types[object_type].lock_owner != owner_id) {
        g_deadlock_count++;
        g_last_error = ERROR_INVALID_STATE;
        return ERROR_INVALID_STATE;
    }

    g_types[object_type].lock_owner = owner_id;
    g_types[object_type].lock_depth++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

OM_EXPORT uint32_t om_lock_release(uint32_t object_type, uint32_t owner_id)
{
    if (owner_id == 0U || object_type >= ObjectTypeMax) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    if (object_type == OM_GLOBAL_TYPE_LOCK) {
        if (g_type_lock_depth == 0U || g_type_lock_owner != owner_id) {
            g_last_error = ERROR_INVALID_STATE;
            return ERROR_INVALID_STATE;
        }
        g_type_lock_depth--;
        if (g_type_lock_depth == 0U) {
            g_type_lock_owner = 0U;
        }
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    if (g_types[object_type].lock_depth == 0U || g_types[object_type].lock_owner != owner_id) {
        g_last_error = ERROR_INVALID_STATE;
        return ERROR_INVALID_STATE;
    }
    g_types[object_type].lock_depth--;
    if (g_types[object_type].lock_depth == 0U) {
        g_types[object_type].lock_owner = 0U;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

OM_EXPORT uint32_t om_get_deadlock_count(void)
{
    return g_deadlock_count;
}

OM_EXPORT uint32_t om_get_deadlist_count(void)
{
    return g_deadlist_count;
}

OM_EXPORT uint32_t om_get_last_leaked_count(void)
{
    return g_last_leaked_count;
}

/* OmpOpenObjectLog sizing & OmpTruncateFile simulation from omlog.c */
OM_EXPORT uint32_t om_log_configure(uint32_t limit_mb, uint32_t current_size_bytes)
{
    uint32_t limit;
    if (limit_mb == 0U) {
        g_log_to_file = 0U;
        g_log_file_limit = 0U;
        return 0U;
    }
    if (limit_mb > OM_MAX_FILE_SIZE_MB) {
        limit_mb = OM_MAX_FILE_SIZE_MB;
    }
    limit = (limit_mb * (1024U * 1024U)) / 8U;
    if (limit < OM_MIN_LOG_LIMIT_BYTES) {
        limit = OM_MIN_LOG_LIMIT_BYTES;
    }
    g_log_file_limit = limit;
    g_log_to_file = 1U;

    /* Halfway low-water mark from OmpLoggerWorkThread in omlog.c */
    if (g_log_lowater == 0U && current_size_bytes > (limit / 2U)) {
        g_log_lowater = current_size_bytes;
    }

    /* Truncation when fileSize > OmpLogFileLimit */
    if (current_size_bytes > limit) {
        uint32_t keep_start = g_log_lowater;
        if (keep_start > g_log_session_offset) {
            keep_start = g_log_session_offset;
        }
        if (keep_start > current_size_bytes) {
            g_log_lowater = OM_UTF8_BOM_LEN;
        } else {
            uint32_t moved = current_size_bytes - keep_start;
            g_log_lowater = moved + OM_UTF8_BOM_LEN;
        }
        g_log_session_offset = OM_UTF8_BOM_LEN;
        g_log_truncate_count++;
        om_log_append(OM_LOG_OP_TRUNCATE, 0U, -1, g_log_lowater);
    }

    return g_log_file_limit;
}

OM_EXPORT uint32_t om_log_get_limit(void)
{
    return g_log_file_limit;
}

OM_EXPORT uint32_t om_log_get_lowater(void)
{
    return g_log_lowater;
}

OM_EXPORT uint32_t om_log_get_count(void)
{
    return g_log_count;
}

OM_EXPORT uint32_t om_log_get_op(uint32_t index)
{
    if (index >= g_log_count) {
        return OM_LOG_OP_NONE;
    }
    return g_logs[index].op;
}

OM_EXPORT uint32_t om_log_get_truncate_count(void)
{
    return g_log_truncate_count;
}
