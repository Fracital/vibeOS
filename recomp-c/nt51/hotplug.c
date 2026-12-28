/*
 * NT 5.1 (Windows XP SP1) HotPlug subsystem port to freestanding C/WASM.
 *
 * Derived from:
 *   base/pnp/hotplug/hotplug.h
 *   base/pnp/hotplug/hardware.h
 *   base/pnp/hotplug/devtree.cpp
 *   base/pnp/hotplug/devicecol.h
 *   base/pnp/hotplug/devicecol.cpp
 *   base/pnp/hotplug/driver.cpp
 *   base/pnp/hotplug/miscutil.cpp
 *   public/sdk/inc/cfgmgr32.h
 *   public/sdk/inc/cfg.h
 *   public/sdk/inc/regstr.h
 *   public/internal/shell/inc/systrayp.h
 *
 * Freestanding constraints:
 *   - Static storage only (no heap allocation).
 *   - No libc calls, no memcpy/memset struct copies, byte loops only.
 *   - 32-bit integer arithmetic only (no 64-bit multiplies / __multi3).
 *   - Zero WASM imports.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

#define HP_INVALID_INDEX        0xFFFFFFFFu
#define HP_SKIPPED_SUPPRESSED   0xFFFFFFFEu

/* public/internal/shell/inc/systrayp.h */
#define PCMCIA_REGFLAG_NOWARN   0x00000001u

/* base/pnp/hotplug/hotplug.h */
#define HOTPLUG_REGFLAG_NOWARN  PCMCIA_REGFLAG_NOWARN
#define HOTPLUG_REGFLAG_VIEWALL (PCMCIA_REGFLAG_NOWARN << 1)
#define TIMERID_DEVICECHANGE    4321u

/* base/pnp/hotplug/hardware.h */
#define IDH_HWWIZARD_DEVICES_LIST       15301u
#define IDH_HWWIZARD_STOP               15305u
#define IDH_HWWIZARD_DISPLAY_COMPONENTS 15307u
#define IDH_HWWIZARD_SHOW_ICON          15308u
#define IDH_HWWIZARD_CLOSE              15309u
#define IDH_HWWIZARD_PROPERTIES         15311u
#define IDH_HWWIZARD_TSHOOT             15313u
#define IDH_HWWIZARD_CONFIRM_STOP_LIST  15321u
#define IDH_HWWIZARD_UNSAFE_REMOVE_LIST 15330u

/* public/sdk/inc/cfgmgr32.h: CM_DEVCAP_* */
#define CM_DEVCAP_LOCKSUPPORTED         0x00000001u
#define CM_DEVCAP_EJECTSUPPORTED        0x00000002u
#define CM_DEVCAP_REMOVABLE             0x00000004u
#define CM_DEVCAP_DOCKDEVICE            0x00000008u
#define CM_DEVCAP_UNIQUEID              0x00000010u
#define CM_DEVCAP_SILENTINSTALL         0x00000020u
#define CM_DEVCAP_RAWDEVICEOK           0x00000040u
#define CM_DEVCAP_SURPRISEREMOVALOK     0x00000080u
#define CM_DEVCAP_HARDWAREDISABLED      0x00000100u
#define CM_DEVCAP_NONDYNAMIC            0x00000200u

/* public/sdk/inc/cfg.h: DN_* */
#define DN_STARTED                      0x00000008u
#define DN_LIAR                         0x00000100u
#define DN_NEED_RESTART                 DN_LIAR
#define DN_HAS_PROBLEM                  0x00000400u
#define DN_DISABLEABLE                  0x00002000u
#define DN_REMOVABLE                    0x00004000u
#define DN_WILL_BE_REMOVED              0x00040000u

/* public/sdk/inc/cfg.h: CM_PROB_* */
#define CM_PROB_OK                      0x00000000u
#define CM_PROB_FAILED_START            0x0000000Au
#define CM_PROB_NEED_RESTART            0x0000000Eu
#define CM_PROB_WILL_BE_REMOVED         0x00000015u
#define CM_PROB_DISABLED                0x00000016u
#define CM_PROB_DEVICE_NOT_THERE        0x00000018u
#define CM_PROB_MOVED                   0x00000019u
#define CM_PROB_HARDWARE_DISABLED       0x0000001Du
#define CM_PROB_DISABLED_SERVICE        0x00000020u
#define CM_PROB_PHANTOM                 0x0000002Du

/* public/sdk/inc/regstr.h */
#define CONFIGFLAG_SUPPRESS_SURPRISE    0x00004000u

/* Well-known sentinel class GUID IDs used by FetchDeviceName */
#define HP_GUID_NULL                    0u
#define HP_GUID_DEVCLASS_UNKNOWN        1u

/* base/pnp/hotplug/devicecol.h: COLLECTION_TYPE */
#define CT_SAFE_REMOVAL_NOTIFICATION    0u
#define CT_VETOED_REMOVAL_NOTIFICATION  1u
#define CT_SURPRISE_REMOVAL_WARNING     2u
#define CT_BLOCKED_DRIVER_NOTIFICATION  3u

/* base/pnp/hotplug/devicecol.h: VETOED_OPERATION */
#define VETOED_EJECT                    1u
#define VETOED_REMOVAL                  2u
#define VETOED_UNDOCK                   3u
#define VETOED_STANDBY                  4u
#define VETOED_HIBERNATE                5u
#define VETOED_WARM_EJECT               6u
#define VETOED_WARM_UNDOCK              7u

/* Problem classification return codes */
#define HP_CLASS_OK                     0u
#define HP_CLASS_FAILED_START           1u
#define HP_CLASS_NEED_RESTART           2u
#define HP_CLASS_WILL_BE_REMOVED        3u
#define HP_CLASS_DISABLED               4u
#define HP_CLASS_NOT_THERE              5u
#define HP_CLASS_MOVED                  6u
#define HP_CLASS_HARDWARE_DISABLED      7u
#define HP_CLASS_DISABLED_SERVICE       8u
#define HP_CLASS_PHANTOM                9u
#define HP_CLASS_OTHER_PROBLEM          10u

/* Static capacities */
#define HP_MAX_NODES                    64u
#define HP_MAX_RELATIONS                8u
#define HP_MAX_COLLECTIONS              8u
#define HP_MAX_COLL_ENTRIES             32u
#define HP_MAX_DRIVERS                  32u

/* DEVTREENODE equivalent (base/pnp/hotplug/hotplug.h) */
typedef struct {
    uint8_t  active;
    uint8_t  b_copy;
    uint8_t  has_ui_number;
    uint8_t  has_loc_override;
    uint8_t  has_loc_info;
    uint8_t  in_removal_list;
    uint8_t  num_eject_relations;
    uint8_t  num_removal_relations;
    uint32_t dev_inst;
    uint32_t parent_idx;
    uint32_t first_child;
    uint32_t next_sibling;
    uint32_t next_child_removal;
    uint32_t tree_depth;
    uint32_t instance_id_hash;
    uint32_t friendly_name_hash;
    uint32_t device_desc_hash;
    uint32_t class_name_hash;
    uint32_t class_guid_id;
    uint32_t drive_mask;
    uint32_t ui_number;
    uint32_t capabilities;
    uint32_t status;
    uint32_t problem;
    uint32_t config_flags;
    uint32_t eject_relations[HP_MAX_RELATIONS];
    uint32_t removal_relations[HP_MAX_RELATIONS];
} hp_devnode_t;

/* DEVICE_COLLECTION_ENTRY equivalent (base/pnp/hotplug/devicecol.h) */
typedef struct {
    uint8_t  active;
    uint8_t  pad[3];
    uint32_t dev_inst;
    uint32_t instance_id_hash;
    uint32_t capabilities;
    uint32_t class_guid_id;
} hp_coll_entry_t;

/* DEVICE_COLLECTION equivalent (base/pnp/hotplug/devicecol.h) */
typedef struct {
    uint8_t  active;
    uint8_t  dock_in_list;
    uint8_t  pad[2];
    uint32_t collection_type;
    uint32_t num_devices;
    uint32_t veto_type;
    uint32_t vetoed_operation;
    hp_coll_entry_t entries[HP_MAX_COLL_ENTRIES];
} hp_collection_t;

/* CDriver record equivalent (base/pnp/hotplug/driver.cpp) */
typedef struct {
    uint8_t  active;
    uint8_t  blocked;
    uint8_t  pad[2];
    uint32_t guid_id;
    uint32_t name_hash;
    uint32_t desc_hash;
    uint32_t mfg_hash;
    uint32_t help_hash;
    uint32_t service_hash;
} hp_driver_t;

/* Global static state */
static uint32_t g_hotplug_flags;
static uint32_t g_node_count;
static uint32_t g_removal_head;
static uint32_t g_removal_order[HP_MAX_NODES];
static uint32_t g_removal_count;
static uint32_t g_driver_enum_pos;
static uint32_t g_driver_count;

static hp_devnode_t g_nodes[HP_MAX_NODES];
static hp_collection_t g_collections[HP_MAX_COLLECTIONS];
static hp_driver_t g_drivers[HP_MAX_DRIVERS];

static void hp_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

WASM_EXPORT void hp_reset(void) {
    hp_zero_bytes((uint8_t *)g_nodes, (uint32_t)sizeof(g_nodes));
    hp_zero_bytes((uint8_t *)g_collections, (uint32_t)sizeof(g_collections));
    hp_zero_bytes((uint8_t *)g_drivers, (uint32_t)sizeof(g_drivers));
    hp_zero_bytes((uint8_t *)g_removal_order, (uint32_t)sizeof(g_removal_order));
    g_hotplug_flags = 0u;
    g_node_count = 0u;
    g_removal_head = HP_INVALID_INDEX;
    g_removal_count = 0u;
    g_driver_enum_pos = 0u;
    g_driver_count = 0u;
}

WASM_EXPORT uint32_t hp_get_flags(void) {
    return g_hotplug_flags;
}

WASM_EXPORT void hp_set_flags(uint32_t flags) {
    g_hotplug_flags = flags & (HOTPLUG_REGFLAG_NOWARN | HOTPLUG_REGFLAG_VIEWALL);
}

WASM_EXPORT uint32_t hp_get_max_nodes(void) {
    return HP_MAX_NODES;
}

WASM_EXPORT uint32_t hp_get_max_relations(void) {
    return HP_MAX_RELATIONS;
}

WASM_EXPORT uint32_t hp_get_max_collections(void) {
    return HP_MAX_COLLECTIONS;
}

WASM_EXPORT uint32_t hp_get_max_coll_entries(void) {
    return HP_MAX_COLL_ENTRIES;
}

WASM_EXPORT uint32_t hp_get_max_drivers(void) {
    return HP_MAX_DRIVERS;
}

/* base/pnp/hotplug/hardware.h help ID table */
WASM_EXPORT uint32_t hp_get_help_id(uint32_t which) {
    switch (which) {
    case 0u: return IDH_HWWIZARD_DEVICES_LIST;
    case 1u: return IDH_HWWIZARD_STOP;
    case 2u: return IDH_HWWIZARD_DISPLAY_COMPONENTS;
    case 3u: return IDH_HWWIZARD_SHOW_ICON;
    case 4u: return IDH_HWWIZARD_CLOSE;
    case 5u: return IDH_HWWIZARD_PROPERTIES;
    case 6u: return IDH_HWWIZARD_TSHOOT;
    case 7u: return IDH_HWWIZARD_CONFIRM_STOP_LIST;
    case 8u: return IDH_HWWIZARD_UNSAFE_REMOVE_LIST;
    default: return 0u;
    }
}

/*
 * base/pnp/hotplug/miscutil.cpp: IsHotPlugDevice
 *
 * A device is considered a HotPlug device if:
 *   - has CM_DEVCAP_REMOVABLE
 *   - does NOT have CM_DEVCAP_SURPRISEREMOVALOK
 *   - does NOT have CM_DEVCAP_DOCKDEVICE
 *   - has DN_STARTED or CM_DEVCAP_EJECTSUPPORTED
 */
WASM_EXPORT uint32_t hp_is_hotplug_device(uint32_t capabilities, uint32_t status) {
    if ((!(capabilities & CM_DEVCAP_REMOVABLE)) ||
        (capabilities & CM_DEVCAP_SURPRISEREMOVALOK) ||
        (capabilities & CM_DEVCAP_DOCKDEVICE)) {
        return 0u;
    }
    if ((!(capabilities & CM_DEVCAP_EJECTSUPPORTED)) &&
        (!(status & DN_STARTED))) {
        return 0u;
    }
    return 1u;
}

/*
 * base/pnp/hotplug/devicecol.cpp: DeviceCollectionBuildFromPipe
 * Checks whether a device triggers a surprise-removal warning.
 */
WASM_EXPORT uint32_t hp_is_surprise_warn_candidate(uint32_t capabilities, uint32_t config_flags) {
    if (!(capabilities & CM_DEVCAP_REMOVABLE)) {
        return 0u;
    }
    if (capabilities & CM_DEVCAP_SURPRISEREMOVALOK) {
        return 0u;
    }
    if (config_flags & CONFIGFLAG_SUPPRESS_SURPRISE) {
        return 0u;
    }
    return 1u;
}

/* base/pnp/hotplug/miscutil.cpp: RemovalPermission */
WASM_EXPORT uint32_t hp_removal_permission(void) {
    return 1u;
}

/*
 * base/pnp/hotplug/devtree.cpp: AddChildSiblings special case
 * If a device is not started, has no problem flag, and is RAWDEVICEOK,
 * assign CM_PROB_FAILED_START.
 */
static uint32_t hp_effective_problem(uint32_t status, uint32_t problem, uint32_t capabilities) {
    if ((!(status & DN_STARTED)) &&
        (!(status & DN_HAS_PROBLEM)) &&
        (capabilities & CM_DEVCAP_RAWDEVICEOK)) {
        return CM_PROB_FAILED_START;
    }
    return problem;
}

WASM_EXPORT uint32_t hp_classify_devnode_problem(uint32_t status, uint32_t problem, uint32_t capabilities) {
    uint32_t eff = hp_effective_problem(status, problem, capabilities);
    if (eff == CM_PROB_OK) {
        if (status & DN_WILL_BE_REMOVED) {
            return HP_CLASS_WILL_BE_REMOVED;
        }
        if (status & DN_NEED_RESTART) {
            return HP_CLASS_NEED_RESTART;
        }
        return HP_CLASS_OK;
    }
    switch (eff) {
    case CM_PROB_FAILED_START:      return HP_CLASS_FAILED_START;
    case CM_PROB_NEED_RESTART:      return HP_CLASS_NEED_RESTART;
    case CM_PROB_WILL_BE_REMOVED:   return HP_CLASS_WILL_BE_REMOVED;
    case CM_PROB_DISABLED:          return HP_CLASS_DISABLED;
    case CM_PROB_DEVICE_NOT_THERE:  return HP_CLASS_NOT_THERE;
    case CM_PROB_MOVED:             return HP_CLASS_MOVED;
    case CM_PROB_HARDWARE_DISABLED: return HP_CLASS_HARDWARE_DISABLED;
    case CM_PROB_DISABLED_SERVICE:  return HP_CLASS_DISABLED_SERVICE;
    case CM_PROB_PHANTOM:           return HP_CLASS_PHANTOM;
    default:                        return HP_CLASS_OTHER_PROBLEM;
    }
}

/*
 * Allocate a node slot and link it into the parent's child-sibling list.
 * Models base/pnp/hotplug/devtree.cpp: AddChildSiblings.
 */
WASM_EXPORT uint32_t hp_node_add(
    uint32_t dev_inst,
    uint32_t parent_idx,
    uint32_t capabilities,
    uint32_t status,
    uint32_t problem,
    uint32_t config_flags,
    uint32_t b_copy
) {
    uint32_t idx;
    uint32_t slot = HP_INVALID_INDEX;
    uint32_t tail;
    hp_devnode_t *node;

    if (dev_inst == 0u) {
        return HP_INVALID_INDEX;
    }
    if (parent_idx != HP_INVALID_INDEX) {
        if (parent_idx >= HP_MAX_NODES || !g_nodes[parent_idx].active) {
            return HP_INVALID_INDEX;
        }
    }

    for (idx = 0u; idx < HP_MAX_NODES; idx++) {
        if (!g_nodes[idx].active) {
            slot = idx;
            break;
        }
    }
    if (slot == HP_INVALID_INDEX) {
        return HP_INVALID_INDEX;
    }

    node = &g_nodes[slot];
    hp_zero_bytes((uint8_t *)node, (uint32_t)sizeof(hp_devnode_t));
    node->active = 1u;
    node->b_copy = (b_copy != 0u) ? 1u : 0u;
    node->dev_inst = dev_inst;
    node->parent_idx = parent_idx;
    node->first_child = HP_INVALID_INDEX;
    node->next_sibling = HP_INVALID_INDEX;
    node->next_child_removal = HP_INVALID_INDEX;
    node->capabilities = capabilities;
    node->status = status;
    node->problem = hp_effective_problem(status, problem, capabilities);
    node->config_flags = config_flags;

    if (parent_idx != HP_INVALID_INDEX) {
        node->tree_depth = g_nodes[parent_idx].tree_depth + 1u;
        if (g_nodes[parent_idx].first_child == HP_INVALID_INDEX) {
            g_nodes[parent_idx].first_child = slot;
        } else {
            tail = g_nodes[parent_idx].first_child;
            while (g_nodes[tail].next_sibling != HP_INVALID_INDEX) {
                tail = g_nodes[tail].next_sibling;
            }
            g_nodes[tail].next_sibling = slot;
        }
    } else {
        node->tree_depth = 0u;
    }

    g_node_count++;
    return slot;
}

WASM_EXPORT uint32_t hp_node_set_name_hash(
    uint32_t idx,
    uint32_t friendly_hash,
    uint32_t desc_hash,
    uint32_t class_hash,
    uint32_t class_guid_id
) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    g_nodes[idx].friendly_name_hash = friendly_hash;
    g_nodes[idx].device_desc_hash = desc_hash;
    g_nodes[idx].class_name_hash = class_hash;
    g_nodes[idx].class_guid_id = class_guid_id;
    return 1u;
}

WASM_EXPORT uint32_t hp_node_set_drive_mask(uint32_t idx, uint32_t drive_mask) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    g_nodes[idx].drive_mask = drive_mask & 0x03FFFFFFu; /* A..Z */
    return 1u;
}

WASM_EXPORT uint32_t hp_node_set_instance_id_hash(uint32_t idx, uint32_t id_hash) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    g_nodes[idx].instance_id_hash = id_hash;
    return 1u;
}

WASM_EXPORT uint32_t hp_node_set_location(
    uint32_t idx,
    uint32_t ui_number,
    uint32_t has_ui_number,
    uint32_t has_loc_override,
    uint32_t has_loc_info
) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    g_nodes[idx].ui_number = ui_number;
    g_nodes[idx].has_ui_number = (has_ui_number != 0u) ? 1u : 0u;
    g_nodes[idx].has_loc_override = (has_loc_override != 0u) ? 1u : 0u;
    g_nodes[idx].has_loc_info = (has_loc_info != 0u) ? 1u : 0u;
    return 1u;
}

WASM_EXPORT uint32_t hp_node_add_eject_relation(uint32_t idx, uint32_t target_dev_inst) {
    uint32_t i;
    uint32_t count;
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active || target_dev_inst == 0u) {
        return 0u;
    }
    count = (uint32_t)g_nodes[idx].num_eject_relations;
    for (i = 0u; i < count; i++) {
        if (g_nodes[idx].eject_relations[i] == target_dev_inst) {
            return 1u;
        }
    }
    if (count >= HP_MAX_RELATIONS) {
        return 0u;
    }
    g_nodes[idx].eject_relations[count] = target_dev_inst;
    g_nodes[idx].num_eject_relations = (uint8_t)(count + 1u);
    return 1u;
}

WASM_EXPORT uint32_t hp_node_add_removal_relation(uint32_t idx, uint32_t target_dev_inst) {
    uint32_t i;
    uint32_t count;
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active || target_dev_inst == 0u) {
        return 0u;
    }
    count = (uint32_t)g_nodes[idx].num_removal_relations;
    for (i = 0u; i < count; i++) {
        if (g_nodes[idx].removal_relations[i] == target_dev_inst) {
            return 1u;
        }
    }
    if (count >= HP_MAX_RELATIONS) {
        return 0u;
    }
    g_nodes[idx].removal_relations[count] = target_dev_inst;
    g_nodes[idx].num_removal_relations = (uint8_t)(count + 1u);
    return 1u;
}

/* base/pnp/hotplug/devtree.cpp: DevTreeNodeByDevInst */
WASM_EXPORT uint32_t hp_node_find_by_devinst(uint32_t dev_inst) {
    uint32_t i;
    if (dev_inst == 0u) {
        return HP_INVALID_INDEX;
    }
    for (i = 0u; i < HP_MAX_NODES; i++) {
        if (g_nodes[i].active && g_nodes[i].dev_inst == dev_inst) {
            return i;
        }
    }
    return HP_INVALID_INDEX;
}

/* base/pnp/hotplug/devtree.cpp: DevTreeNodeByInstanceId */
WASM_EXPORT uint32_t hp_node_find_by_instance_hash(uint32_t id_hash) {
    uint32_t i;
    if (id_hash == 0u) {
        return HP_INVALID_INDEX;
    }
    for (i = 0u; i < HP_MAX_NODES; i++) {
        if (g_nodes[i].active && g_nodes[i].instance_id_hash == id_hash) {
            return i;
        }
    }
    return HP_INVALID_INDEX;
}

WASM_EXPORT uint32_t hp_node_count(void) {
    return g_node_count;
}

WASM_EXPORT uint32_t hp_node_get_depth(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return HP_INVALID_INDEX;
    }
    return g_nodes[idx].tree_depth;
}

WASM_EXPORT uint32_t hp_node_get_parent(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return HP_INVALID_INDEX;
    }
    return g_nodes[idx].parent_idx;
}

WASM_EXPORT uint32_t hp_node_get_first_child(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return HP_INVALID_INDEX;
    }
    return g_nodes[idx].first_child;
}

WASM_EXPORT uint32_t hp_node_get_next_sibling(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return HP_INVALID_INDEX;
    }
    return g_nodes[idx].next_sibling;
}

WASM_EXPORT uint32_t hp_node_get_devinst(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return g_nodes[idx].dev_inst;
}

WASM_EXPORT uint32_t hp_node_get_capabilities(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return g_nodes[idx].capabilities;
}

WASM_EXPORT uint32_t hp_node_get_status(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return g_nodes[idx].status;
}

WASM_EXPORT uint32_t hp_node_get_config_flags(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return g_nodes[idx].config_flags;
}

WASM_EXPORT uint32_t hp_node_get_effective_problem(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return g_nodes[idx].problem;
}

WASM_EXPORT uint32_t hp_node_get_eject_count(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return (uint32_t)g_nodes[idx].num_eject_relations;
}

WASM_EXPORT uint32_t hp_node_get_removal_count(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return (uint32_t)g_nodes[idx].num_removal_relations;
}

WASM_EXPORT uint32_t hp_node_is_hotplug(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    return hp_is_hotplug_device(g_nodes[idx].capabilities, g_nodes[idx].status);
}

/*
 * base/pnp/hotplug/devtree.cpp: DisplayChildSiblings overlay selection
 * Returns: 0 = none, 1 = IDI_PROBLEM_OVL, 2 = IDI_DISABLED_OVL
 */
WASM_EXPORT uint32_t hp_node_get_overlay_state(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    if (g_nodes[idx].problem == CM_PROB_DISABLED) {
        return 2u;
    }
    if (g_nodes[idx].problem != 0u) {
        return 1u;
    }
    return 0u;
}

/*
 * base/pnp/hotplug/devtree.cpp: DisplayChildSiblings visibility predicate
 */
WASM_EXPORT uint32_t hp_node_should_display(
    uint32_t idx,
    uint32_t hotplug_tree,
    uint32_t complex_view,
    uint32_t hotplug_parent
) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    if (!hotplug_tree) {
        return 1u;
    }
    if (hotplug_parent && complex_view) {
        return 1u;
    }
    if (!g_nodes[idx].b_copy && hp_is_hotplug_device(g_nodes[idx].capabilities, g_nodes[idx].status)) {
        return 1u;
    }
    return 0u;
}

/*
 * base/pnp/hotplug/devtree.cpp: FetchDeviceName priority order
 * Returns: 1 = FriendlyName, 2 = DeviceDesc, 3 = ClassName, 0 = Unknown
 */
WASM_EXPORT uint32_t hp_node_fetch_name_source(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    if (g_nodes[idx].friendly_name_hash != 0u) {
        return 1u;
    }
    if (g_nodes[idx].device_desc_hash != 0u) {
        return 2u;
    }
    if (g_nodes[idx].class_name_hash != 0u &&
        g_nodes[idx].class_guid_id != HP_GUID_NULL &&
        g_nodes[idx].class_guid_id != HP_GUID_DEVCLASS_UNKNOWN) {
        return 3u;
    }
    return 0u;
}

/*
 * base/pnp/hotplug/miscutil.cpp: BuildLocationInformation priority order
 * UINumber has precedence over LocationInformationOverride / LocationInformation,
 * falling back to parent description if none exist.
 * Returns: 1 = UINumber, 2 = LocationOverride, 3 = LocationInfo, 4 = ParentName, 0 = None
 */
WASM_EXPORT uint32_t hp_node_get_location_source(uint32_t idx) {
    uint32_t parent;
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    if (g_nodes[idx].has_ui_number) {
        return 1u;
    }
    if (g_nodes[idx].has_loc_override) {
        return 2u;
    }
    if (g_nodes[idx].has_loc_info) {
        return 3u;
    }
    parent = g_nodes[idx].parent_idx;
    if (parent != HP_INVALID_INDEX && parent < HP_MAX_NODES && g_nodes[parent].active) {
        if (hp_node_fetch_name_source(parent) != 0u) {
            return 4u;
        }
    }
    return 0u;
}

/*
 * base/pnp/hotplug/devtree.cpp: RemoveChildSiblings
 * Unlinks idx from its parent and deactivates idx and its descendants.
 */
static uint32_t hp_remove_recursive(uint32_t idx) {
    uint32_t child;
    uint32_t next;
    uint32_t removed = 0u;

    child = g_nodes[idx].first_child;
    while (child != HP_INVALID_INDEX) {
        next = g_nodes[child].next_sibling;
        removed += hp_remove_recursive(child);
        child = next;
    }

    hp_zero_bytes((uint8_t *)&g_nodes[idx], (uint32_t)sizeof(hp_devnode_t));
    if (g_node_count > 0u) {
        g_node_count--;
    }
    return removed + 1u;
}

WASM_EXPORT uint32_t hp_node_remove_subtree(uint32_t idx) {
    uint32_t parent;
    uint32_t cur;
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active) {
        return 0u;
    }
    parent = g_nodes[idx].parent_idx;
    if (parent != HP_INVALID_INDEX && parent < HP_MAX_NODES && g_nodes[parent].active) {
        cur = g_nodes[parent].first_child;
        if (cur == idx) {
            g_nodes[parent].first_child = g_nodes[idx].next_sibling;
        } else {
            while (cur != HP_INVALID_INDEX && g_nodes[cur].next_sibling != idx) {
                cur = g_nodes[cur].next_sibling;
            }
            if (cur != HP_INVALID_INDEX) {
                g_nodes[cur].next_sibling = g_nodes[idx].next_sibling;
            }
        }
    }
    return hp_remove_recursive(idx);
}

/* base/pnp/hotplug/devtree.cpp: TopLevelRemovalNode */
WASM_EXPORT uint32_t hp_top_level_removal_node(uint32_t idx) {
    uint32_t cur = idx;
    uint32_t last = HP_INVALID_INDEX;
    uint32_t guard = 0u;

    while (cur != HP_INVALID_INDEX && cur < HP_MAX_NODES && g_nodes[cur].active && guard < HP_MAX_NODES) {
        last = cur;
        if (hp_is_hotplug_device(g_nodes[cur].capabilities, g_nodes[cur].status)) {
            return cur;
        }
        cur = g_nodes[cur].parent_idx;
        guard++;
    }
    return last;
}

/* base/pnp/hotplug/devtree.cpp: ClearRemovalList */
WASM_EXPORT void hp_clear_removal_list(void) {
    uint32_t i;
    for (i = 0u; i < HP_MAX_NODES; i++) {
        g_nodes[i].next_child_removal = HP_INVALID_INDEX;
        g_nodes[i].in_removal_list = 0u;
        g_removal_order[i] = HP_INVALID_INDEX;
    }
    g_removal_head = HP_INVALID_INDEX;
    g_removal_count = 0u;
}

static void hp_removal_append(uint32_t idx) {
    if (idx >= HP_MAX_NODES || !g_nodes[idx].active || g_nodes[idx].in_removal_list) {
        return;
    }
    if (g_removal_count >= HP_MAX_NODES) {
        return;
    }
    g_nodes[idx].in_removal_list = 1u;
    if (g_removal_head == HP_INVALID_INDEX) {
        g_removal_head = idx;
        g_nodes[idx].next_child_removal = idx;
    } else {
        g_nodes[idx].next_child_removal = g_nodes[g_removal_head].next_child_removal;
        g_nodes[g_removal_head].next_child_removal = idx;
    }
    g_removal_order[g_removal_count] = idx;
    g_removal_count++;
}

/* base/pnp/hotplug/devtree.cpp: AddChildRemoval */
static void hp_add_child_removal_recursive(uint32_t idx) {
    uint32_t child = g_nodes[idx].first_child;
    while (child != HP_INVALID_INDEX) {
        hp_removal_append(child);
        hp_add_child_removal_recursive(child);
        child = g_nodes[child].next_sibling;
    }
}

/*
 * base/pnp/hotplug/devtree.cpp: AddChildRemoval + AddEjectToRemoval
 * Builds the circular removal list starting from root_idx, including all
 * descendants and transitive eject/removal relations (skipping nodes that
 * already carry drive letters, matching devtree.cpp).
 */
WASM_EXPORT uint32_t hp_build_removal_list(uint32_t root_idx) {
    uint32_t scan;
    uint32_t node_idx;
    uint32_t r;
    uint32_t rel_idx;

    hp_clear_removal_list();
    if (root_idx >= HP_MAX_NODES || !g_nodes[root_idx].active) {
        return 0u;
    }

    hp_removal_append(root_idx);
    hp_add_child_removal_recursive(root_idx);

    for (scan = 0u; scan < g_removal_count; scan++) {
        node_idx = g_removal_order[scan];

        for (r = 0u; r < (uint32_t)g_nodes[node_idx].num_eject_relations; r++) {
            rel_idx = hp_node_find_by_devinst(g_nodes[node_idx].eject_relations[r]);
            if (rel_idx == HP_INVALID_INDEX ||
                g_nodes[rel_idx].in_removal_list ||
                g_nodes[rel_idx].drive_mask != 0u) {
                continue;
            }
            hp_removal_append(rel_idx);
        }

        for (r = 0u; r < (uint32_t)g_nodes[node_idx].num_removal_relations; r++) {
            rel_idx = hp_node_find_by_devinst(g_nodes[node_idx].removal_relations[r]);
            if (rel_idx == HP_INVALID_INDEX ||
                g_nodes[rel_idx].in_removal_list ||
                g_nodes[rel_idx].drive_mask != 0u) {
                continue;
            }
            hp_removal_append(rel_idx);
        }
    }

    return g_removal_count;
}

WASM_EXPORT uint32_t hp_removal_list_count(void) {
    return g_removal_count;
}

WASM_EXPORT uint32_t hp_removal_list_get(uint32_t pos) {
    if (pos >= g_removal_count) {
        return HP_INVALID_INDEX;
    }
    return g_removal_order[pos];
}

/*
 * base/pnp/hotplug/devicecol.cpp: collection lifecycle and membership
 */
WASM_EXPORT uint32_t hp_coll_init(uint32_t coll_id, uint32_t coll_type) {
    if (coll_id >= HP_MAX_COLLECTIONS || coll_type > CT_BLOCKED_DRIVER_NOTIFICATION) {
        return 0u;
    }
    hp_zero_bytes((uint8_t *)&g_collections[coll_id], (uint32_t)sizeof(hp_collection_t));
    g_collections[coll_id].active = 1u;
    g_collections[coll_id].collection_type = coll_type;
    return 1u;
}

WASM_EXPORT void hp_coll_destroy(uint32_t coll_id) {
    if (coll_id >= HP_MAX_COLLECTIONS) {
        return;
    }
    hp_zero_bytes((uint8_t *)&g_collections[coll_id], (uint32_t)sizeof(hp_collection_t));
}

WASM_EXPORT uint32_t hp_coll_add(
    uint32_t coll_id,
    uint32_t dev_inst,
    uint32_t id_hash,
    uint32_t capabilities,
    uint32_t config_flags,
    uint32_t class_guid_id
) {
    hp_collection_t *coll;
    uint32_t i;
    uint32_t idx;

    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return HP_INVALID_INDEX;
    }
    coll = &g_collections[coll_id];

    if (coll->collection_type == CT_SURPRISE_REMOVAL_WARNING &&
        (config_flags & CONFIGFLAG_SUPPRESS_SURPRISE)) {
        return HP_SKIPPED_SUPPRESSED;
    }

    /* Deduplicate by instance ID hash when present, otherwise by dev_inst. */
    for (i = 0u; i < coll->num_devices; i++) {
        if (coll->entries[i].active) {
            if ((id_hash != 0u && coll->entries[i].instance_id_hash == id_hash) ||
                (dev_inst != 0u && coll->entries[i].dev_inst == dev_inst)) {
                return i;
            }
        }
    }

    if (coll->num_devices >= HP_MAX_COLL_ENTRIES) {
        return HP_INVALID_INDEX;
    }

    idx = coll->num_devices;
    coll->entries[idx].active = 1u;
    coll->entries[idx].dev_inst = dev_inst;
    coll->entries[idx].instance_id_hash = id_hash;
    coll->entries[idx].capabilities = capabilities;
    coll->entries[idx].class_guid_id = class_guid_id;
    coll->num_devices++;

    if (capabilities & CM_DEVCAP_DOCKDEVICE) {
        coll->dock_in_list = 1u;
    }
    return idx;
}

WASM_EXPORT uint32_t hp_coll_contains(uint32_t coll_id, uint32_t id_hash) {
    uint32_t i;
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active || id_hash == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_collections[coll_id].num_devices; i++) {
        if (g_collections[coll_id].entries[i].active &&
            g_collections[coll_id].entries[i].instance_id_hash == id_hash) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t hp_coll_count(uint32_t coll_id) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    return g_collections[coll_id].num_devices;
}

WASM_EXPORT uint32_t hp_coll_has_dock(uint32_t coll_id) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    return (uint32_t)g_collections[coll_id].dock_in_list;
}

/* base/pnp/hotplug/devicecol.cpp: DeviceCollectionGetDockDeviceIndex */
WASM_EXPORT uint32_t hp_coll_get_dock_index(uint32_t coll_id) {
    uint32_t i;
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return HP_INVALID_INDEX;
    }
    for (i = 0u; i < g_collections[coll_id].num_devices; i++) {
        if (g_collections[coll_id].entries[i].active &&
            (g_collections[coll_id].entries[i].capabilities & CM_DEVCAP_DOCKDEVICE)) {
            return i;
        }
    }
    return HP_INVALID_INDEX;
}

WASM_EXPORT uint32_t hp_coll_get_entry_devinst(uint32_t coll_id, uint32_t entry_idx) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    if (entry_idx >= g_collections[coll_id].num_devices) {
        return 0u;
    }
    return g_collections[coll_id].entries[entry_idx].dev_inst;
}

/* base/pnp/hotplug/devicecol.cpp: DeviceCollectionGetGuid */
WASM_EXPORT uint32_t hp_coll_get_entry_guid(uint32_t coll_id, uint32_t entry_idx) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return HP_INVALID_INDEX;
    }
    if (entry_idx >= g_collections[coll_id].num_devices) {
        return HP_INVALID_INDEX;
    }
    return g_collections[coll_id].entries[entry_idx].class_guid_id;
}

/* base/pnp/hotplug/devicecol.cpp: DeviceCollectionSuppressSurprise */
WASM_EXPORT uint32_t hp_coll_suppress_surprise(uint32_t coll_id) {
    uint32_t i;
    uint32_t updated = 0u;
    uint32_t node_idx;
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    for (i = 0u; i < g_collections[coll_id].num_devices; i++) {
        node_idx = hp_node_find_by_instance_hash(g_collections[coll_id].entries[i].instance_id_hash);
        if (node_idx == HP_INVALID_INDEX) {
            node_idx = hp_node_find_by_devinst(g_collections[coll_id].entries[i].dev_inst);
        }
        if (node_idx != HP_INVALID_INDEX) {
            g_nodes[node_idx].config_flags |= CONFIGFLAG_SUPPRESS_SURPRISE;
            updated++;
        }
    }
    return updated;
}

/* base/pnp/hotplug/devicecol.cpp: DeviceCollectionCheckIfAllRemoved */
WASM_EXPORT uint32_t hp_coll_all_removed(uint32_t coll_id) {
    uint32_t i;
    uint32_t node_idx;
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    for (i = 0u; i < g_collections[coll_id].num_devices; i++) {
        node_idx = hp_node_find_by_instance_hash(g_collections[coll_id].entries[i].instance_id_hash);
        if (node_idx == HP_INVALID_INDEX) {
            node_idx = hp_node_find_by_devinst(g_collections[coll_id].entries[i].dev_inst);
        }
        if (node_idx != HP_INVALID_INDEX) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t hp_coll_set_veto(uint32_t coll_id, uint32_t veto_type, uint32_t vetoed_op) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    if (vetoed_op < VETOED_EJECT || vetoed_op > VETOED_WARM_UNDOCK) {
        return 0u;
    }
    g_collections[coll_id].veto_type = veto_type;
    g_collections[coll_id].vetoed_operation = vetoed_op;
    return 1u;
}

WASM_EXPORT uint32_t hp_coll_get_veto_op(uint32_t coll_id) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    return g_collections[coll_id].vetoed_operation;
}

WASM_EXPORT uint32_t hp_coll_get_veto_type(uint32_t coll_id) {
    if (coll_id >= HP_MAX_COLLECTIONS || !g_collections[coll_id].active) {
        return 0u;
    }
    return g_collections[coll_id].veto_type;
}

/*
 * base/pnp/hotplug/driver.cpp: CBlockedDrivers / CDriver / CDrivers / CDriversEnum
 */
WASM_EXPORT void hp_driver_clear(void) {
    hp_zero_bytes((uint8_t *)g_drivers, (uint32_t)sizeof(g_drivers));
    g_driver_count = 0u;
    g_driver_enum_pos = 0u;
}

WASM_EXPORT uint32_t hp_driver_register(
    uint32_t guid_id,
    uint32_t name_hash,
    uint32_t desc_hash,
    uint32_t mfg_hash,
    uint32_t help_hash,
    uint32_t service_hash,
    uint32_t blocked
) {
    uint32_t i;
    uint32_t idx;

    if (guid_id == 0u) {
        return HP_INVALID_INDEX;
    }
    for (i = 0u; i < g_driver_count; i++) {
        if (g_drivers[i].active && g_drivers[i].guid_id == guid_id) {
            g_drivers[i].name_hash = name_hash;
            g_drivers[i].desc_hash = desc_hash;
            g_drivers[i].mfg_hash = mfg_hash;
            g_drivers[i].help_hash = help_hash;
            g_drivers[i].service_hash = service_hash;
            g_drivers[i].blocked = (blocked != 0u) ? 1u : 0u;
            return i;
        }
    }
    if (g_driver_count >= HP_MAX_DRIVERS) {
        return HP_INVALID_INDEX;
    }
    idx = g_driver_count;
    g_drivers[idx].active = 1u;
    g_drivers[idx].blocked = (blocked != 0u) ? 1u : 0u;
    g_drivers[idx].guid_id = guid_id;
    g_drivers[idx].name_hash = name_hash;
    g_drivers[idx].desc_hash = desc_hash;
    g_drivers[idx].mfg_hash = mfg_hash;
    g_drivers[idx].help_hash = help_hash;
    g_drivers[idx].service_hash = service_hash;
    g_driver_count++;
    return idx;
}

WASM_EXPORT uint32_t hp_driver_count(void) {
    return g_driver_count;
}

WASM_EXPORT uint32_t hp_driver_blocked_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < g_driver_count; i++) {
        if (g_drivers[i].active && g_drivers[i].blocked) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t hp_driver_find_by_guid(uint32_t guid_id) {
    uint32_t i;
    if (guid_id == 0u) {
        return HP_INVALID_INDEX;
    }
    for (i = 0u; i < g_driver_count; i++) {
        if (g_drivers[i].active && g_drivers[i].guid_id == guid_id) {
            return i;
        }
    }
    return HP_INVALID_INDEX;
}

WASM_EXPORT uint32_t hp_driver_find_by_service(uint32_t service_hash) {
    uint32_t i;
    if (service_hash == 0u) {
        return HP_INVALID_INDEX;
    }
    for (i = 0u; i < g_driver_count; i++) {
        if (g_drivers[i].active && g_drivers[i].service_hash == service_hash) {
            return i;
        }
    }
    return HP_INVALID_INDEX;
}

WASM_EXPORT uint32_t hp_driver_is_blocked(uint32_t guid_id) {
    uint32_t idx = hp_driver_find_by_guid(guid_id);
    if (idx == HP_INVALID_INDEX) {
        return 0u;
    }
    return (uint32_t)g_drivers[idx].blocked;
}

WASM_EXPORT uint32_t hp_driver_get_guid(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].active) {
        return 0u;
    }
    return g_drivers[idx].guid_id;
}

WASM_EXPORT uint32_t hp_driver_get_name_hash(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].active) {
        return 0u;
    }
    return g_drivers[idx].name_hash;
}

WASM_EXPORT uint32_t hp_driver_get_desc_hash(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].active) {
        return 0u;
    }
    return g_drivers[idx].desc_hash;
}

WASM_EXPORT uint32_t hp_driver_get_mfg_hash(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].active) {
        return 0u;
    }
    return g_drivers[idx].mfg_hash;
}

WASM_EXPORT uint32_t hp_driver_get_help_hash(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].active) {
        return 0u;
    }
    return g_drivers[idx].help_hash;
}

/* CDriversEnum::Reset / Next / Skip (base/pnp/hotplug/driver.cpp) */
WASM_EXPORT void hp_driver_enum_reset(void) {
    g_driver_enum_pos = 0u;
}

WASM_EXPORT uint32_t hp_driver_enum_next(void) {
    uint32_t pos = g_driver_enum_pos;
    if (pos >= g_driver_count) {
        return HP_INVALID_INDEX;
    }
    g_driver_enum_pos = pos + 1u;
    return pos;
}

WASM_EXPORT uint32_t hp_driver_enum_skip(uint32_t count) {
    uint32_t remaining = (g_driver_enum_pos < g_driver_count)
        ? (g_driver_count - g_driver_enum_pos)
        : 0u;
    if (remaining < count) {
        g_driver_enum_pos = g_driver_count;
        return 0u; /* S_FALSE */
    }
    g_driver_enum_pos += count;
    return 1u; /* S_OK */
}

WASM_EXPORT uint32_t hp_driver_enum_pos(void) {
    return g_driver_enum_pos;
}
