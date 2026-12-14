/*
 * Reference C11 decompilation of Windows Shell Library (SHELL32.DLL).
 *
 * Self-contained C11 source modeling:
 *  - Authentic Win32 message IDs (WM_*, BFFM_*), dialog/control/icon resource
 *    IDs (ID_*), SHFileOperationW operation codes (FO_*), flags (FOF_*), and
 *    DE_* / ERROR_* status codes
 *  - PathCompactPathExW: exact Win32 ellipsis ("...") path truncation with
 *    separator preservation, prefix calculation, and small-buffer edge cases
 *  - SHGetFolderPathW / SHGetSpecialFolderPathW: complete CSIDL_* resolution
 *    anchored at C:\Users\user (with CSIDL_FLAG_CREATE directory creation and
 *    virtual-folder E_INVALIDARG rejection)
 *  - Recycle Bin $I / $R binary metadata format: exact Vista/Win7/Win8
 *    (version 1, 544-byte fixed record) and Win10/11 (version 2, variable
 *    UTF-16LE record) serialization/deserialization, $R payload storage with
 *    extension preservation, SHQueryRecycleBinW, SHEmptyRecycleBinW, and
 *    restore-from-bin
 *  - SHFileOperationW: exact double-NUL PCZZWSTR list parsing, wildcard
 *    expansion (* and ?), FO_COPY / FO_MOVE / FO_DELETE / FO_RENAME semantics,
 *    FOF_MULTIDESTFILES, FOF_RENAMEONCOLLISION ("Copy of ..." / "Copy (N) of"),
 *    FOF_WANTMAPPINGHANDLE / SHNAMEMAPPINGW, FOF_ALLOWUNDO (Recycle Bin),
 *    FOF_FILESONLY, FOF_NORECURSION, DE_* validation, shell change
 *    notifications (SHCNE_*), and modal progress/confirmation dialog proc
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Module metadata constants                                                 */
/* ------------------------------------------------------------------------- */

#define SHELL32_PE_FILE_NAME        "SHELL32.DLL"
#define SHELL32_NT_VERSION          0x0501u
#define SHELL32_MAX_PATH            260u
#define SHELL32_MAX_BUFFER          4096u
#define SHELL32_MAX_ITEMS           128u
#define SHELL32_MAX_MULTI_PATHS     64u
#define SHELL32_MAX_MAPPINGS        64u
#define SHELL32_MAX_CONTENT         1024u
#define SHELL32_MAX_NOTIFICATIONS   64u
#define SHELL32_MAX_UNDO            64u

/* ------------------------------------------------------------------------- */
/* Win32 message constants (WM_*, BFFM_*)                                    */
/* ------------------------------------------------------------------------- */

#define WM_DESTROY                  0x0002u
#define WM_CLOSE                    0x0010u
#define WM_NOTIFY                   0x004Eu
#define WM_KEYDOWN                  0x0100u
#define WM_INITDIALOG               0x0110u
#define WM_COMMAND                  0x0111u
#define WM_TIMER                    0x0113u
#define WM_USER                     0x0400u

/* Shell file operation and notification custom messages */
#define WM_SHELL_FILEOP_PROGRESS    (WM_USER + 0x0010u)
#define WM_SHELL_FILEOP_CONFIRM     (WM_USER + 0x0011u)
#define WM_SHELL_CHANGE_NOTIFY      (WM_USER + 0x0012u)

/* SHBrowseForFolder messages (shlobj.h) */
#define BFFM_INITIALIZED            1u
#define BFFM_SELCHANGED             2u
#define BFFM_VALIDATEFAILEDW        4u
#define BFFM_SETSTATUSTEXTA         (WM_USER + 100u)
#define BFFM_ENABLEOK               (WM_USER + 101u)
#define BFFM_SETSELECTIONA          (WM_USER + 102u)
#define BFFM_SETSELECTIONW          (WM_USER + 103u)
#define BFFM_SETSTATUSTEXTW         (WM_USER + 104u)

/* ------------------------------------------------------------------------- */
/* Standard Win32 dialog button, template, control, and icon IDs (ID_*)      */
/* ------------------------------------------------------------------------- */

#define ID_OK                       1u
#define ID_CANCEL                   2u
#define ID_ABORT                    3u
#define ID_RETRY                    4u
#define ID_IGNORE                   5u
#define ID_YES                      6u
#define ID_NO                       7u
#define ID_YESTOALL                 1000u
#define ID_NOTOALL                  1001u

/* Shell32 dialog template IDs */
#define ID_DLG_RUN_DIALOG           1003u
#define ID_DLG_FILEOP_PROGRESS      1020u
#define ID_DLG_CONFIRM_DELETE       1021u
#define ID_DLG_CONFIRM_REPLACE      1022u
#define ID_DLG_CONFIRM_RECYCLE      1023u
#define ID_DLG_BROWSE_FOR_FOLDER    1024u
#define ID_DLG_ABOUT_SHELL          14352u

/* Progress and confirmation dialog control IDs */
#define ID_PROG_ANIMATION           100u
#define ID_PROG_FROM_TO             101u
#define ID_PROG_FILENAME            102u
#define ID_PROG_BAR                 103u
#define ID_PROG_TIME_REMAINING      104u
#define ID_CONFIRM_ICON             105u
#define ID_CONFIRM_MESSAGE          106u
#define ID_CONFIRM_SRC_INFO         107u
#define ID_CONFIRM_DST_INFO         108u

/* Shell32 standard icon resource IDs */
#define ID_ICON_DOCUMENT            1u
#define ID_ICON_APPLICATION         2u
#define ID_ICON_FOLDER              4u
#define ID_ICON_FOLDER_OPEN         5u
#define ID_ICON_DRIVE_FIXED         9u
#define ID_ICON_RECYCLE_EMPTY       32u
#define ID_ICON_RECYCLE_FULL        33u
#define ID_ICON_DESKTOP             35u

/* ------------------------------------------------------------------------- */
/* SHFileOperationW function codes (FO_*) and flags (FOF_*)                  */
/* ------------------------------------------------------------------------- */

#define FO_MOVE                     0x0001u
#define FO_COPY                     0x0002u
#define FO_DELETE                   0x0003u
#define FO_RENAME                   0x0004u

#define FOF_MULTIDESTFILES          0x0001u
#define FOF_CONFIRMMOUSE            0x0002u
#define FOF_SILENT                  0x0004u
#define FOF_RENAMEONCOLLISION       0x0008u
#define FOF_NOCONFIRMATION          0x0010u
#define FOF_WANTMAPPINGHANDLE       0x0020u
#define FOF_ALLOWUNDO               0x0040u
#define FOF_FILESONLY               0x0080u
#define FOF_SIMPLEPROGRESS          0x0100u
#define FOF_NOCONFIRMMKDIR          0x0200u
#define FOF_NOERRORUI               0x0400u
#define FOF_NOCOPYSECURITYATTRIBS   0x0800u
#define FOF_NORECURSION             0x1000u
#define FOF_NO_CONNECTED_ELEMENTS   0x2000u
#define FOF_WANTNUKEWARNING         0x4000u
#define FOF_NORECURSEREPARSE        0x8000u
#define FOF_NO_UI                   (FOF_SILENT | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_NOCONFIRMMKDIR)

/* ------------------------------------------------------------------------- */
/* Win32 ERROR_* and SHFileOperationW DE_* return codes                      */
/* ------------------------------------------------------------------------- */

#define ERROR_SUCCESS               0x00000000u
#define ERROR_FILE_NOT_FOUND        0x00000002u
#define ERROR_PATH_NOT_FOUND        0x00000003u
#define ERROR_ACCESS_DENIED         0x00000005u
#define ERROR_FILE_EXISTS           0x00000050u
#define ERROR_INVALID_PARAMETER     0x00000057u
#define ERROR_ALREADY_EXISTS        0x000000B7u
#define ERROR_CANCELLED             0x000004C7u

#define DE_SAMEFILE                 0x00000071u
#define DE_MANYSRC1DEST             0x00000072u
#define DE_DIFFDIR                  0x00000073u
#define DE_ROOTDIR                  0x00000074u
#define DE_OPCANCELLED              0x00000075u
#define DE_DESTSUBTREE              0x00000076u
#define DE_ACCESSDENIEDSRC          0x00000078u
#define DE_PATHTOODEEP              0x00000079u
#define DE_MANYDEST                 0x0000007Au
#define DE_INVALIDFILES             0x0000007Cu
#define DE_DESTSAMETREE             0x0000007Du
#define DE_FLDDESTISFILE            0x0000007Eu
#define DE_FILEDESTISFLD            0x00000080u
#define DE_FILENAMETOOLONG          0x00000081u
#define DE_DEST_IS_CDROM            0x00000082u
#define DE_DEST_IS_DVD              0x00000083u
#define DE_DEST_IS_CDRECORD         0x00000084u
#define DE_FILE_TOO_LARGE           0x00000085u
#define DE_SRC_IS_CDROM             0x00000086u
#define DE_SRC_IS_DVD               0x00000087u
#define DE_SRC_IS_CDRECORD          0x00000088u
#define DE_ERROR_MAX                0x000000B7u
#define DE_ERRORONDEST              0x00010000u

/* ------------------------------------------------------------------------- */
/* HRESULT, CSIDL_*, and SHGFP_* constants for SHGetFolderPathW              */
/* ------------------------------------------------------------------------- */

#define HRESULT_S_OK                ((int32_t)0x00000000)
#define HRESULT_S_FALSE             ((int32_t)0x00000001)
#define HRESULT_E_NOTIMPL           ((int32_t)0x80004001u)
#define HRESULT_E_FAIL              ((int32_t)0x80004005u)
#define HRESULT_E_INVALIDARG        ((int32_t)0x80070057u)

#define SHGFP_TYPE_CURRENT          0u
#define SHGFP_TYPE_DEFAULT          1u

#define CSIDL_FLAG_MASK             0xFF00u
#define CSIDL_FLAG_CREATE           0x8000u
#define CSIDL_FLAG_DONT_VERIFY      0x4000u
#define CSIDL_FLAG_DONT_UNEXPAND    0x2000u
#define CSIDL_FLAG_NO_ALIAS         0x1000u
#define CSIDL_FLAG_PER_USER_INIT    0x0800u

#define CSIDL_DESKTOP               0x0000u
#define CSIDL_INTERNET              0x0001u
#define CSIDL_PROGRAMS              0x0002u
#define CSIDL_CONTROLS              0x0003u
#define CSIDL_PRINTERS              0x0004u
#define CSIDL_PERSONAL              0x0005u
#define CSIDL_MYDOCUMENTS           0x0005u
#define CSIDL_FAVORITES             0x0006u
#define CSIDL_STARTUP               0x0007u
#define CSIDL_RECENT                0x0008u
#define CSIDL_SENDTO                0x0009u
#define CSIDL_BITBUCKET             0x000Au
#define CSIDL_STARTMENU             0x000Bu
#define CSIDL_MYMUSIC               0x000Du
#define CSIDL_MYVIDEO               0x000Eu
#define CSIDL_DESKTOPDIRECTORY      0x0010u
#define CSIDL_DRIVES                0x0011u
#define CSIDL_NETWORK               0x0012u
#define CSIDL_NETHOOD               0x0013u
#define CSIDL_FONTS                 0x0014u
#define CSIDL_TEMPLATES             0x0015u
#define CSIDL_COMMON_STARTMENU      0x0016u
#define CSIDL_COMMON_PROGRAMS       0x0017u
#define CSIDL_COMMON_STARTUP        0x0018u
#define CSIDL_COMMON_DESKTOPDIRECTORY 0x0019u
#define CSIDL_APPDATA               0x001Au
#define CSIDL_PRINTHOOD             0x001Bu
#define CSIDL_LOCAL_APPDATA         0x001Cu
#define CSIDL_COMMON_FAVORITES      0x001Fu
#define CSIDL_INTERNET_CACHE        0x0020u
#define CSIDL_COOKIES               0x0021u
#define CSIDL_HISTORY               0x0022u
#define CSIDL_COMMON_APPDATA        0x0023u
#define CSIDL_WINDOWS               0x0024u
#define CSIDL_SYSTEM                0x0025u
#define CSIDL_PROGRAM_FILES         0x0026u
#define CSIDL_MYPICTURES            0x0027u
#define CSIDL_PROFILE               0x0028u
#define CSIDL_SYSTEMX86             0x0029u
#define CSIDL_PROGRAM_FILESX86      0x002Au
#define CSIDL_PROGRAM_FILES_COMMON  0x002Bu
#define CSIDL_PROGRAM_FILES_COMMONX86 0x002Cu
#define CSIDL_COMMON_TEMPLATES      0x002Du
#define CSIDL_COMMON_DOCUMENTS      0x002Eu
#define CSIDL_COMMON_ADMINTOOLS     0x002Fu
#define CSIDL_ADMINTOOLS            0x0030u
#define CSIDL_COMMON_MUSIC          0x0035u
#define CSIDL_COMMON_PICTURES       0x0036u
#define CSIDL_COMMON_VIDEO          0x0037u
#define CSIDL_RESOURCES             0x0038u
#define CSIDL_CDBURN_AREA           0x003Bu

/* ------------------------------------------------------------------------- */
/* File attributes, SHCNE_*, and Recycle Bin constants                       */
/* ------------------------------------------------------------------------- */

#define FILE_ATTRIBUTE_READONLY     0x00000001u
#define FILE_ATTRIBUTE_HIDDEN       0x00000002u
#define FILE_ATTRIBUTE_SYSTEM       0x00000004u
#define FILE_ATTRIBUTE_DIRECTORY    0x00000010u
#define FILE_ATTRIBUTE_ARCHIVE      0x00000020u
#define FILE_ATTRIBUTE_NORMAL       0x00000080u

#define SHCNE_RENAMEITEM            0x00000001u
#define SHCNE_CREATE                0x00000002u
#define SHCNE_DELETE                0x00000004u
#define SHCNE_MKDIR                 0x00000008u
#define SHCNE_RMDIR                 0x00000010u
#define SHCNE_UPDATEDIR             0x00001000u
#define SHCNE_UPDATEITEM            0x00002000u
#define SHCNE_RENAMEFOLDER          0x00020000u

#define SHCNF_PATHW                 0x0005u

#define RECYCLE_I_VERSION_VISTA     1u
#define RECYCLE_I_VERSION_WIN10     2u
#define RECYCLE_I_VISTA_SIZE        544u
#define RECYCLE_I_WIN10_HEADER_SIZE 28u

#define SHERB_NOCONFIRMATION        0x00000001u
#define SHERB_NOPROGRESSUI          0x00000002u
#define SHERB_NOSOUND               0x00000004u

/* Default Windows FILETIME epoch offset (2026-01-01T00:00:00Z in 100ns ticks) */
#define SHELL32_DEFAULT_FILETIME    UINT64_C(134117088000000000)

/* ------------------------------------------------------------------------- */
/* Core data structures                                                      */
/* ------------------------------------------------------------------------- */

typedef struct ShellVfsNode {
    bool     in_use;
    uint16_t path[SHELL32_MAX_PATH];
    bool     is_dir;
    uint32_t attributes;
    uint64_t size;
    uint64_t created_ft;
    uint64_t modified_ft;
    size_t   data_len;
    uint8_t  data[SHELL32_MAX_CONTENT];
} ShellVfsNode;

typedef struct ShellNameMapping {
    uint16_t old_path[SHELL32_MAX_PATH];
    uint16_t new_path[SHELL32_MAX_PATH];
    uint32_t cch_old_path;
    uint32_t cch_new_path;
} ShellNameMapping;

typedef struct ShellFileOpStruct {
    uint32_t hwnd;
    uint32_t w_func;
    uint16_t p_from[SHELL32_MAX_BUFFER];
    size_t   p_from_len;
    uint16_t p_to[SHELL32_MAX_BUFFER];
    size_t   p_to_len;
    uint32_t f_flags;
    bool     f_any_operations_aborted;
    uint32_t h_name_mappings;
    uint16_t progress_title[SHELL32_MAX_PATH];
} ShellFileOpStruct;

typedef struct ShellRecycleMeta {
    uint64_t version;
    uint64_t original_size;
    uint64_t deletion_filetime;
    uint16_t original_path[SHELL32_MAX_PATH];
} ShellRecycleMeta;

typedef struct ShellQueryRbInfo {
    uint32_t cb_size;
    int64_t  i64_size;
    int64_t  i64_num_items;
} ShellQueryRbInfo;

typedef struct ShellChangeNotifyEvent {
    uint32_t event_id;
    uint32_t flags;
    uint16_t item1[SHELL32_MAX_PATH];
    uint16_t item2[SHELL32_MAX_PATH];
} ShellChangeNotifyEvent;

typedef struct ShellUndoEntry {
    uint32_t w_func;
    uint16_t src_path[SHELL32_MAX_PATH];
    uint16_t dst_path[SHELL32_MAX_PATH];
    uint16_t recycle_i_path[SHELL32_MAX_PATH];
    uint16_t recycle_r_path[SHELL32_MAX_PATH];
} ShellUndoEntry;

typedef enum ShellConfirmDecision {
    SHELL_CONFIRM_PENDING   = 0,
    SHELL_CONFIRM_YES       = 1,
    SHELL_CONFIRM_YES_ALL   = 2,
    SHELL_CONFIRM_NO        = 3,
    SHELL_CONFIRM_NO_ALL    = 4,
    SHELL_CONFIRM_CANCEL    = 5
} ShellConfirmDecision;

typedef struct ShellFileOpDialog {
    uint32_t template_id;
    uint32_t w_func;
    uint32_t f_flags;
    uint32_t total_items;
    uint32_t completed_items;
    uint32_t progress_percent;
    bool     cancelled;
    ShellConfirmDecision confirm_decision;
    uint16_t current_item_compact[SHELL32_MAX_PATH];
    uint16_t title[SHELL32_MAX_PATH];
} ShellFileOpDialog;

typedef struct ShellState {
    uint16_t user_profile[SHELL32_MAX_PATH];
    uint16_t recycle_bin_root[SHELL32_MAX_PATH];
    uint64_t current_filetime;
    uint32_t recycle_seq;
    uint32_t recycle_i_version;
    uint32_t next_mapping_handle;
    ShellVfsNode nodes[SHELL32_MAX_ITEMS];
    ShellNameMapping mappings[SHELL32_MAX_MAPPINGS];
    size_t   mapping_count;
    uint32_t active_mapping_handle;
    ShellChangeNotifyEvent notifications[SHELL32_MAX_NOTIFICATIONS];
    size_t   notification_count;
    ShellUndoEntry undo_log[SHELL32_MAX_UNDO];
    size_t   undo_count;
} ShellState;

/* ------------------------------------------------------------------------- */
/* UTF-16 string helpers                                                     */
/* ------------------------------------------------------------------------- */

static uint16_t sh_ascii_lower(uint16_t ch) {
    if (ch >= (uint16_t)'A' && ch <= (uint16_t)'Z') {
        return (uint16_t)(ch + 32u);
    }
    return ch;
}

static uint16_t sh_ascii_upper(uint16_t ch) {
    if (ch >= (uint16_t)'a' && ch <= (uint16_t)'z') {
        return (uint16_t)(ch - 32u);
    }
    return ch;
}

static size_t sh_u16_len(const uint16_t *s) {
    size_t n = 0;
    if (s == NULL) {
        return 0;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static size_t sh_u16_copy(uint16_t *dst, size_t dst_cap, const uint16_t *src) {
    size_t i = 0;
    if (dst == NULL || dst_cap == 0u) {
        return 0;
    }
    if (src == NULL) {
        dst[0] = 0u;
        return 0;
    }
    while (i + 1u < dst_cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static size_t sh_u16_from_ascii(uint16_t *dst, size_t dst_cap, const char *src) {
    size_t i = 0;
    if (dst == NULL || dst_cap == 0u) {
        return 0;
    }
    if (src == NULL) {
        dst[0] = 0u;
        return 0;
    }
    while (i + 1u < dst_cap && src[i] != '\0') {
        dst[i] = (uint16_t)(unsigned char)src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static size_t sh_u16_append_ascii(uint16_t *dst, size_t dst_cap, const char *suffix) {
    size_t cur = sh_u16_len(dst);
    size_t i = 0;
    if (dst == NULL || dst_cap == 0u || suffix == NULL) {
        return cur;
    }
    while (cur + 1u < dst_cap && suffix[i] != '\0') {
        dst[cur] = (uint16_t)(unsigned char)suffix[i];
        cur++;
        i++;
    }
    dst[cur] = 0u;
    return cur;
}

static size_t sh_u16_append(uint16_t *dst, size_t dst_cap, const uint16_t *suffix) {
    size_t cur = sh_u16_len(dst);
    size_t i = 0;
    if (dst == NULL || dst_cap == 0u || suffix == NULL) {
        return cur;
    }
    while (cur + 1u < dst_cap && suffix[i] != 0u) {
        dst[cur] = suffix[i];
        cur++;
        i++;
    }
    dst[cur] = 0u;
    return cur;
}

static bool sh_u16_eq_icase(const uint16_t *a, const uint16_t *b) {
    size_t i = 0;
    if (a == NULL || b == NULL) {
        return a == b;
    }
    while (a[i] != 0u && b[i] != 0u) {
        if (sh_ascii_lower(a[i]) != sh_ascii_lower(b[i])) {
            return false;
        }
        i++;
    }
    return a[i] == 0u && b[i] == 0u;
}

static bool sh_u16_starts_with_icase(const uint16_t *s, const uint16_t *prefix) {
    size_t i = 0;
    if (s == NULL || prefix == NULL) {
        return false;
    }
    while (prefix[i] != 0u) {
        if (s[i] == 0u || sh_ascii_lower(s[i]) != sh_ascii_lower(prefix[i])) {
            return false;
        }
        i++;
    }
    return true;
}

static void sh_write_le32(uint8_t *buf, uint32_t v) {
    buf[0] = (uint8_t)(v & 0xFFu);
    buf[1] = (uint8_t)((v >> 8) & 0xFFu);
    buf[2] = (uint8_t)((v >> 16) & 0xFFu);
    buf[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t sh_read_le32(const uint8_t *buf) {
    return ((uint32_t)buf[0])
         | ((uint32_t)buf[1] << 8)
         | ((uint32_t)buf[2] << 16)
         | ((uint32_t)buf[3] << 24);
}

static void sh_write_le64(uint8_t *buf, uint64_t v) {
    size_t i;
    for (i = 0; i < 8u; i++) {
        buf[i] = (uint8_t)((v >> (i * 8u)) & 0xFFu);
    }
}

static uint64_t sh_read_le64(const uint8_t *buf) {
    uint64_t v = 0;
    size_t i;
    for (i = 0; i < 8u; i++) {
        v |= ((uint64_t)buf[i]) << (i * 8u);
    }
    return v;
}

/* ------------------------------------------------------------------------- */
/* Path helpers and PathCompactPathExW                                       */
/* ------------------------------------------------------------------------- */

bool shell32_path_is_sep(uint16_t ch) {
    return ch == (uint16_t)'\\' || ch == (uint16_t)'/';
}

bool shell32_path_has_wildcard(const uint16_t *path) {
    size_t i;
    if (path == NULL) {
        return false;
    }
    for (i = 0; path[i] != 0u; i++) {
        if (path[i] == (uint16_t)'*' || path[i] == (uint16_t)'?') {
            return true;
        }
    }
    return false;
}

/*
 * Normalize a Windows path:
 *  - Converts '/' to '\'
 *  - Uppercases drive letter (c:\ -> C:\)
 *  - Collapses repeated '\' (preserving leading '\\' for UNC paths)
 *  - Resolves '.' and '..' path components
 *  - Strips trailing '\' unless the path is a drive root (e.g. C:\)
 */
size_t shell32_path_normalize(const uint16_t *src, uint16_t *dst, size_t dst_cap) {
    uint16_t temp[SHELL32_MAX_PATH];
    size_t len = 0;
    size_t i = 0;
    size_t prefix_len = 0;
    size_t seg_starts[64];
    size_t seg_lens[64];
    size_t seg_count = 0;
    size_t out_pos = 0;
    size_t s;

    if (dst == NULL || dst_cap == 0u) {
        return 0;
    }
    dst[0] = 0u;
    if (src == NULL || src[0] == 0u) {
        return 0;
    }

    while (src[i] != 0u && len + 1u < SHELL32_MAX_PATH) {
        uint16_t ch = src[i];
        if (ch == (uint16_t)'/') {
            ch = (uint16_t)'\\';
        }
        temp[len++] = ch;
        i++;
    }
    temp[len] = 0u;

    /* Detect drive prefix (X:\) or UNC prefix (\\) */
    if (len >= 2u && temp[1] == (uint16_t)':') {
        temp[0] = sh_ascii_upper(temp[0]);
        if (len >= 3u && temp[2] == (uint16_t)'\\') {
            prefix_len = 3u;
        } else {
            prefix_len = 2u;
        }
    } else if (len >= 2u && temp[0] == (uint16_t)'\\' && temp[1] == (uint16_t)'\\') {
        prefix_len = 2u;
    } else if (len >= 1u && temp[0] == (uint16_t)'\\') {
        prefix_len = 1u;
    }

    i = prefix_len;
    while (i < len) {
        size_t start;
        size_t slen;
        while (i < len && temp[i] == (uint16_t)'\\') {
            i++;
        }
        if (i >= len) {
            break;
        }
        start = i;
        while (i < len && temp[i] != (uint16_t)'\\') {
            i++;
        }
        slen = i - start;

        if (slen == 1u && temp[start] == (uint16_t)'.') {
            continue;
        }
        if (slen == 2u && temp[start] == (uint16_t)'.' && temp[start + 1u] == (uint16_t)'.') {
            if (seg_count > 0u) {
                seg_count--;
            }
            continue;
        }
        if (seg_count < 64u) {
            seg_starts[seg_count] = start;
            seg_lens[seg_count] = slen;
            seg_count++;
        }
    }

    /* Emit prefix */
    for (i = 0; i < prefix_len && out_pos + 1u < dst_cap; i++) {
        dst[out_pos++] = temp[i];
    }
    if (prefix_len == 2u && temp[1] == (uint16_t)':' && seg_count > 0u && out_pos + 1u < dst_cap) {
        dst[out_pos++] = (uint16_t)'\\';
    }

    /* Emit segments */
    for (s = 0; s < seg_count; s++) {
        size_t k;
        if (s > 0u && out_pos + 1u < dst_cap) {
            dst[out_pos++] = (uint16_t)'\\';
        }
        for (k = 0; k < seg_lens[s] && out_pos + 1u < dst_cap; k++) {
            dst[out_pos++] = temp[seg_starts[s] + k];
        }
    }

    dst[out_pos] = 0u;
    return out_pos;
}

bool shell32_path_is_root(const uint16_t *path) {
    size_t len = sh_u16_len(path);
    if (len == 3u && path[1] == (uint16_t)':' && path[2] == (uint16_t)'\\') {
        return true;
    }
    if (len == 1u && path[0] == (uint16_t)'\\') {
        return true;
    }
    return false;
}

/* Returns true if `candidate` is strictly inside `parent_dir` (case-insensitive). */
bool shell32_path_is_subpath(const uint16_t *parent_dir, const uint16_t *candidate) {
    size_t plen = sh_u16_len(parent_dir);
    size_t clen = sh_u16_len(candidate);
    if (plen == 0u || clen <= plen) {
        return false;
    }
    if (!sh_u16_starts_with_icase(candidate, parent_dir)) {
        return false;
    }
    if (parent_dir[plen - 1u] == (uint16_t)'\\') {
        return true;
    }
    return candidate[plen] == (uint16_t)'\\';
}

size_t shell32_path_parent(const uint16_t *path, uint16_t *dst, size_t dst_cap) {
    size_t len = sh_u16_len(path);
    size_t last_sep = len;
    size_t i;

    if (dst == NULL || dst_cap == 0u) {
        return 0;
    }
    dst[0] = 0u;
    if (len == 0u || shell32_path_is_root(path)) {
        return 0;
    }
    for (i = 0; i < len; i++) {
        if (shell32_path_is_sep(path[i])) {
            last_sep = i;
        }
    }
    if (last_sep == len) {
        return 0;
    }
    /* Preserve root backslash for "C:\foo" -> "C:\" */
    if (last_sep == 2u && path[1] == (uint16_t)':') {
        size_t copy_n = 3u;
        if (copy_n >= dst_cap) {
            copy_n = dst_cap - 1u;
        }
        for (i = 0; i < copy_n; i++) {
            dst[i] = path[i];
        }
        dst[copy_n] = 0u;
        return copy_n;
    }
    if (last_sep >= dst_cap) {
        last_sep = dst_cap - 1u;
    }
    for (i = 0; i < last_sep; i++) {
        dst[i] = path[i];
    }
    dst[last_sep] = 0u;
    return last_sep;
}

size_t shell32_path_filename(const uint16_t *path, uint16_t *dst, size_t dst_cap) {
    size_t len = sh_u16_len(path);
    size_t start = 0;
    size_t i;

    if (dst == NULL || dst_cap == 0u) {
        return 0;
    }
    dst[0] = 0u;
    for (i = 0; i < len; i++) {
        if (shell32_path_is_sep(path[i])) {
            start = i + 1u;
        }
    }
    return sh_u16_copy(dst, dst_cap, path + start);
}

size_t shell32_path_extension(const uint16_t *path, uint16_t *dst, size_t dst_cap) {
    uint16_t fname[SHELL32_MAX_PATH];
    size_t flen;
    size_t dot_pos;
    size_t i;

    if (dst == NULL || dst_cap == 0u) {
        return 0;
    }
    dst[0] = 0u;
    flen = shell32_path_filename(path, fname, SHELL32_MAX_PATH);
    dot_pos = flen;
    for (i = 0; i < flen; i++) {
        if (fname[i] == (uint16_t)'.') {
            dot_pos = i;
        }
    }
    if (dot_pos == flen || dot_pos == 0u) {
        return 0;
    }
    return sh_u16_copy(dst, dst_cap, fname + dot_pos);
}

size_t shell32_path_join(const uint16_t *dir, const uint16_t *leaf, uint16_t *dst, size_t dst_cap) {
    uint16_t raw[SHELL32_MAX_PATH];
    size_t dlen;
    raw[0] = 0u;
    sh_u16_copy(raw, SHELL32_MAX_PATH, dir);
    dlen = sh_u16_len(raw);
    if (dlen > 0u && !shell32_path_is_sep(raw[dlen - 1u])) {
        sh_u16_append_ascii(raw, SHELL32_MAX_PATH, "\\");
    }
    sh_u16_append(raw, SHELL32_MAX_PATH, leaf);
    return shell32_path_normalize(raw, dst, dst_cap);
}

/* Case-insensitive Win32 '*' and '?' wildcard matcher. */
bool shell32_wildcard_match(const uint16_t *pattern, const uint16_t *text) {
    size_t p = 0;
    size_t t = 0;
    size_t star_p = (size_t)-1;
    size_t star_t = 0;

    if (pattern == NULL || text == NULL) {
        return false;
    }
    while (text[t] != 0u) {
        if (pattern[p] == (uint16_t)'*') {
            star_p = p++;
            star_t = t;
        } else if (pattern[p] == (uint16_t)'?' ||
                   sh_ascii_lower(pattern[p]) == sh_ascii_lower(text[t])) {
            p++;
            t++;
        } else if (star_p != (size_t)-1) {
            p = star_p + 1u;
            star_t++;
            t = star_t;
        } else {
            return false;
        }
    }
    while (pattern[p] == (uint16_t)'*') {
        p++;
    }
    return pattern[p] == 0u;
}

/*
 * Exact Win32 PathCompactPathExW(pszOut, pszSrc, cchMax, dwFlags).
 *
 * cchMax is the maximum number of UTF-16 code units in pszOut INCLUDING the
 * terminating NUL character (so at most cchMax - 1 visible characters).
 *
 * Algorithm matching shlwapi/shell32:
 *  - If cchMax == 0: returns true without writing.
 *  - If len(pszSrc) < cchMax: copies pszSrc verbatim and returns true.
 *  - If max_chars <= 3 (cchMax <= 4): fills max_chars '.' characters + NUL.
 *  - Finds the last path separator ('\\' or '/').
 *    - If a separator exists and (file_len + 4 <= max_chars):
 *        prefix_len = max_chars - (file_len + 4)
 *        writes pszSrc[0..prefix_len] + "..." + sep + filename
 *      Example: "C:\\path1\\path2\\sample.txt" with cchMax=20 (max_chars=19)
 *        -> "C:\\pa...\\sample.txt" (len 19 + NUL = 20).
 *    - Otherwise (no separator, or filename itself is too long for "...\\name"):
 *        takes the filename (or pszSrc if no separator), keeps (max_chars - 3)
 *        leading characters, and appends "...".
 */
bool shell32_path_compact_path_ex(
    uint16_t *psz_out,
    size_t out_cap,
    const uint16_t *psz_src,
    uint32_t cch_max,
    uint32_t dw_flags
) {
    size_t src_len;
    size_t max_chars;
    size_t last_sep;
    size_t i;

    (void)dw_flags;
    if (psz_out == NULL || psz_src == NULL || out_cap == 0u) {
        return false;
    }
    if (cch_max == 0u) {
        return true;
    }
    if ((size_t)cch_max > out_cap) {
        cch_max = (uint32_t)out_cap;
    }

    src_len = sh_u16_len(psz_src);
    max_chars = (size_t)cch_max - 1u;

    if (src_len <= max_chars) {
        sh_u16_copy(psz_out, out_cap, psz_src);
        return true;
    }

    if (max_chars <= 3u) {
        for (i = 0; i < max_chars; i++) {
            psz_out[i] = (uint16_t)'.';
        }
        psz_out[max_chars] = 0u;
        return true;
    }

    last_sep = src_len;
    for (i = 0; i < src_len; i++) {
        if (shell32_path_is_sep(psz_src[i])) {
            last_sep = i;
        }
    }

    if (last_sep < src_len) {
        const uint16_t *fname = psz_src + last_sep + 1u;
        size_t file_len = src_len - (last_sep + 1u);
        uint16_t sep_char = psz_src[last_sep];

        if (file_len + 4u <= max_chars) {
            size_t prefix_len = max_chars - (file_len + 4u);
            size_t pos = 0;
            for (i = 0; i < prefix_len; i++) {
                psz_out[pos++] = psz_src[i];
            }
            psz_out[pos++] = (uint16_t)'.';
            psz_out[pos++] = (uint16_t)'.';
            psz_out[pos++] = (uint16_t)'.';
            psz_out[pos++] = sep_char;
            for (i = 0; i < file_len; i++) {
                psz_out[pos++] = fname[i];
            }
            psz_out[pos] = 0u;
            return true;
        } else {
            size_t keep = max_chars - 3u;
            size_t pos = 0;
            if (keep > file_len) {
                keep = file_len;
            }
            for (i = 0; i < keep; i++) {
                psz_out[pos++] = fname[i];
            }
            psz_out[pos++] = (uint16_t)'.';
            psz_out[pos++] = (uint16_t)'.';
            psz_out[pos++] = (uint16_t)'.';
            psz_out[pos] = 0u;
            return true;
        }
    } else {
        size_t keep = max_chars - 3u;
        size_t pos = 0;
        for (i = 0; i < keep; i++) {
            psz_out[pos++] = psz_src[i];
        }
        psz_out[pos++] = (uint16_t)'.';
        psz_out[pos++] = (uint16_t)'.';
        psz_out[pos++] = (uint16_t)'.';
        psz_out[pos] = 0u;
        return true;
    }
}

/* ------------------------------------------------------------------------- */
/* Double-NUL (PCZZWSTR) list parser                                         */
/* ------------------------------------------------------------------------- */

size_t shell32_parse_double_nul_list(
    const uint16_t *buf,
    size_t buf_len,
    uint16_t out_paths[][SHELL32_MAX_PATH],
    size_t max_paths
) {
    size_t count = 0;
    size_t pos = 0;

    if (buf == NULL || buf_len == 0u || max_paths == 0u) {
        return 0;
    }
    while (pos < buf_len && buf[pos] != 0u && count < max_paths) {
        size_t dst_i = 0;
        while (pos < buf_len && buf[pos] != 0u) {
            if (dst_i + 1u < SHELL32_MAX_PATH) {
                out_paths[count][dst_i++] = buf[pos];
            }
            pos++;
        }
        out_paths[count][dst_i] = 0u;
        count++;
        if (pos < buf_len && buf[pos] == 0u) {
            pos++;
        }
    }
    return count;
}

/* ------------------------------------------------------------------------- */
/* Shell State and VFS primitives                                            */
/* ------------------------------------------------------------------------- */

static void sh_record_notify(
    ShellState *state,
    uint32_t event_id,
    const uint16_t *item1,
    const uint16_t *item2
) {
    size_t idx;
    if (state == NULL) {
        return;
    }
    if (state->notification_count < SHELL32_MAX_NOTIFICATIONS) {
        idx = state->notification_count++;
    } else {
        size_t i;
        for (i = 1u; i < SHELL32_MAX_NOTIFICATIONS; i++) {
            state->notifications[i - 1u] = state->notifications[i];
        }
        idx = SHELL32_MAX_NOTIFICATIONS - 1u;
    }
    state->notifications[idx].event_id = event_id;
    state->notifications[idx].flags = SHCNF_PATHW;
    sh_u16_copy(state->notifications[idx].item1, SHELL32_MAX_PATH, item1);
    sh_u16_copy(state->notifications[idx].item2, SHELL32_MAX_PATH, item2);
}

static void sh_record_undo(
    ShellState *state,
    uint32_t w_func,
    const uint16_t *src_path,
    const uint16_t *dst_path,
    const uint16_t *recycle_i_path,
    const uint16_t *recycle_r_path
) {
    size_t idx;
    if (state == NULL) {
        return;
    }
    if (state->undo_count < SHELL32_MAX_UNDO) {
        idx = state->undo_count++;
    } else {
        size_t i;
        for (i = 1u; i < SHELL32_MAX_UNDO; i++) {
            state->undo_log[i - 1u] = state->undo_log[i];
        }
        idx = SHELL32_MAX_UNDO - 1u;
    }
    state->undo_log[idx].w_func = w_func;
    sh_u16_copy(state->undo_log[idx].src_path, SHELL32_MAX_PATH, src_path);
    sh_u16_copy(state->undo_log[idx].dst_path, SHELL32_MAX_PATH, dst_path);
    sh_u16_copy(state->undo_log[idx].recycle_i_path, SHELL32_MAX_PATH, recycle_i_path);
    sh_u16_copy(state->undo_log[idx].recycle_r_path, SHELL32_MAX_PATH, recycle_r_path);
}

int32_t shell32_vfs_find(const ShellState *state, const uint16_t *raw_path) {
    uint16_t norm[SHELL32_MAX_PATH];
    size_t i;
    if (state == NULL || raw_path == NULL) {
        return -1;
    }
    if (shell32_path_normalize(raw_path, norm, SHELL32_MAX_PATH) == 0u) {
        return -1;
    }
    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        if (state->nodes[i].in_use && sh_u16_eq_icase(state->nodes[i].path, norm)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t sh_vfs_alloc_slot(ShellState *state) {
    size_t i;
    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        if (!state->nodes[i].in_use) {
            memset(&state->nodes[i], 0, sizeof(ShellVfsNode));
            state->nodes[i].in_use = true;
            return (int32_t)i;
        }
    }
    return -1;
}

bool shell32_vfs_mkdir_all(ShellState *state, const uint16_t *raw_path) {
    uint16_t norm[SHELL32_MAX_PATH];
    uint16_t cur[SHELL32_MAX_PATH];
    size_t nlen;
    size_t i;

    if (state == NULL || raw_path == NULL) {
        return false;
    }
    nlen = shell32_path_normalize(raw_path, norm, SHELL32_MAX_PATH);
    if (nlen == 0u) {
        return false;
    }

    /* Create every ancestor component starting after drive root "X:\" */
    for (i = 0; i <= nlen; i++) {
        bool at_boundary = (i == nlen) || (i >= 3u && norm[i] == (uint16_t)'\\');
        if (i == 2u && norm[1] == (uint16_t)':' && nlen >= 3u && norm[2] == (uint16_t)'\\') {
            /* Create drive root "X:\" */
            cur[0] = norm[0];
            cur[1] = norm[1];
            cur[2] = norm[2];
            cur[3] = 0u;
            if (shell32_vfs_find(state, cur) < 0) {
                int32_t slot = sh_vfs_alloc_slot(state);
                if (slot < 0) {
                    return false;
                }
                sh_u16_copy(state->nodes[slot].path, SHELL32_MAX_PATH, cur);
                state->nodes[slot].is_dir = true;
                state->nodes[slot].attributes = FILE_ATTRIBUTE_DIRECTORY;
                state->nodes[slot].created_ft = state->current_filetime;
                state->nodes[slot].modified_ft = state->current_filetime;
            }
            continue;
        }
        if (at_boundary && i > 3u) {
            size_t k;
            int32_t existing;
            for (k = 0; k < i; k++) {
                cur[k] = norm[k];
            }
            cur[i] = 0u;
            existing = shell32_vfs_find(state, cur);
            if (existing >= 0) {
                if (!state->nodes[existing].is_dir) {
                    return false;
                }
            } else {
                int32_t slot = sh_vfs_alloc_slot(state);
                if (slot < 0) {
                    return false;
                }
                sh_u16_copy(state->nodes[slot].path, SHELL32_MAX_PATH, cur);
                state->nodes[slot].is_dir = true;
                state->nodes[slot].attributes = FILE_ATTRIBUTE_DIRECTORY;
                state->nodes[slot].created_ft = state->current_filetime;
                state->nodes[slot].modified_ft = state->current_filetime;
            }
        }
    }
    return true;
}

bool shell32_vfs_write_file(
    ShellState *state,
    const uint16_t *raw_path,
    const uint8_t *data,
    size_t data_len,
    uint32_t attributes
) {
    uint16_t norm[SHELL32_MAX_PATH];
    uint16_t parent[SHELL32_MAX_PATH];
    int32_t idx;
    size_t copy_len;

    if (state == NULL || raw_path == NULL) {
        return false;
    }
    if (shell32_path_normalize(raw_path, norm, SHELL32_MAX_PATH) == 0u) {
        return false;
    }
    if (shell32_path_parent(norm, parent, SHELL32_MAX_PATH) > 0u) {
        if (!shell32_vfs_mkdir_all(state, parent)) {
            return false;
        }
    }

    idx = shell32_vfs_find(state, norm);
    if (idx >= 0) {
        if (state->nodes[idx].is_dir) {
            return false;
        }
    } else {
        idx = sh_vfs_alloc_slot(state);
        if (idx < 0) {
            return false;
        }
        sh_u16_copy(state->nodes[idx].path, SHELL32_MAX_PATH, norm);
        state->nodes[idx].created_ft = state->current_filetime;
    }

    copy_len = data_len;
    if (copy_len > SHELL32_MAX_CONTENT) {
        copy_len = SHELL32_MAX_CONTENT;
    }
    if (data != NULL && copy_len > 0u) {
        memcpy(state->nodes[idx].data, data, copy_len);
    }
    state->nodes[idx].is_dir = false;
    state->nodes[idx].attributes = (attributes != 0u) ? attributes : FILE_ATTRIBUTE_ARCHIVE;
    state->nodes[idx].data_len = copy_len;
    state->nodes[idx].size = (uint64_t)data_len;
    state->nodes[idx].modified_ft = state->current_filetime;
    return true;
}

void shell32_state_init(ShellState *state) {
    if (state == NULL) {
        return;
    }
    memset(state, 0, sizeof(ShellState));
    sh_u16_from_ascii(state->user_profile, SHELL32_MAX_PATH, "C:\\Users\\user");
    sh_u16_from_ascii(
        state->recycle_bin_root,
        SHELL32_MAX_PATH,
        "C:\\$Recycle.Bin\\S-1-5-21-1000-1000-1000-1001"
    );
    state->current_filetime = SHELL32_DEFAULT_FILETIME;
    state->recycle_seq = 1u;
    state->recycle_i_version = RECYCLE_I_VERSION_WIN10;
    state->next_mapping_handle = 1u;

    /* Seed root, user profile, and recycle bin directories */
    shell32_vfs_mkdir_all(state, state->user_profile);
    shell32_vfs_mkdir_all(state, state->recycle_bin_root);
}

/* ------------------------------------------------------------------------- */
/* SHGetFolderPathW / SHGetSpecialFolderPathW (C:\Users\user)                */
/* ------------------------------------------------------------------------- */

static bool sh_resolve_csidl_path(
    const ShellState *state,
    uint32_t base_csidl,
    uint16_t *out_path,
    size_t out_cap
) {
    uint16_t tmp[SHELL32_MAX_PATH];
    const uint16_t *profile = state->user_profile;
    tmp[0] = 0u;

    switch (base_csidl) {
        case CSIDL_PROFILE:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            break;
        case CSIDL_DESKTOP:
        case CSIDL_DESKTOPDIRECTORY:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\Desktop");
            break;
        case CSIDL_PERSONAL:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\Documents");
            break;
        case CSIDL_FAVORITES:
        case CSIDL_COMMON_FAVORITES:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\Favorites");
            break;
        case CSIDL_MYMUSIC:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\Music");
            break;
        case CSIDL_MYVIDEO:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\Videos");
            break;
        case CSIDL_MYPICTURES:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\Pictures");
            break;
        case CSIDL_APPDATA:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming");
            break;
        case CSIDL_LOCAL_APPDATA:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(tmp, SHELL32_MAX_PATH, "\\AppData\\Local");
            break;
        case CSIDL_STARTMENU:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu"
            );
            break;
        case CSIDL_PROGRAMS:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs"
            );
            break;
        case CSIDL_STARTUP:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH,
                "\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
            );
            break;
        case CSIDL_ADMINTOOLS:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH,
                "\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools"
            );
            break;
        case CSIDL_RECENT:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\Recent"
            );
            break;
        case CSIDL_SENDTO:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\SendTo"
            );
            break;
        case CSIDL_NETHOOD:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\Network Shortcuts"
            );
            break;
        case CSIDL_PRINTHOOD:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\Printer Shortcuts"
            );
            break;
        case CSIDL_TEMPLATES:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Roaming\\Microsoft\\Windows\\Templates"
            );
            break;
        case CSIDL_INTERNET_CACHE:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH,
                "\\AppData\\Local\\Microsoft\\Windows\\Temporary Internet Files"
            );
            break;
        case CSIDL_COOKIES:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Local\\Microsoft\\Windows\\Cookies"
            );
            break;
        case CSIDL_HISTORY:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Local\\Microsoft\\Windows\\History"
            );
            break;
        case CSIDL_CDBURN_AREA:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, profile);
            sh_u16_append_ascii(
                tmp, SHELL32_MAX_PATH, "\\AppData\\Local\\Microsoft\\Windows\\Burn\\Burn"
            );
            break;
        case CSIDL_COMMON_DESKTOPDIRECTORY:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Users\\Public\\Desktop");
            break;
        case CSIDL_COMMON_DOCUMENTS:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Users\\Public\\Documents");
            break;
        case CSIDL_COMMON_MUSIC:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Users\\Public\\Music");
            break;
        case CSIDL_COMMON_PICTURES:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Users\\Public\\Pictures");
            break;
        case CSIDL_COMMON_VIDEO:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Users\\Public\\Videos");
            break;
        case CSIDL_COMMON_APPDATA:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\ProgramData");
            break;
        case CSIDL_COMMON_STARTMENU:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\ProgramData\\Microsoft\\Windows\\Start Menu");
            break;
        case CSIDL_COMMON_PROGRAMS:
            sh_u16_from_ascii(
                tmp, SHELL32_MAX_PATH, "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs"
            );
            break;
        case CSIDL_COMMON_STARTUP:
            sh_u16_from_ascii(
                tmp, SHELL32_MAX_PATH,
                "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
            );
            break;
        case CSIDL_COMMON_ADMINTOOLS:
            sh_u16_from_ascii(
                tmp, SHELL32_MAX_PATH,
                "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools"
            );
            break;
        case CSIDL_COMMON_TEMPLATES:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\ProgramData\\Microsoft\\Windows\\Templates");
            break;
        case CSIDL_WINDOWS:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Windows");
            break;
        case CSIDL_SYSTEM:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Windows\\System32");
            break;
        case CSIDL_SYSTEMX86:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Windows\\SysWOW64");
            break;
        case CSIDL_FONTS:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Windows\\Fonts");
            break;
        case CSIDL_RESOURCES:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Windows\\Resources");
            break;
        case CSIDL_PROGRAM_FILES:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Program Files");
            break;
        case CSIDL_PROGRAM_FILESX86:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Program Files (x86)");
            break;
        case CSIDL_PROGRAM_FILES_COMMON:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Program Files\\Common Files");
            break;
        case CSIDL_PROGRAM_FILES_COMMONX86:
            sh_u16_from_ascii(tmp, SHELL32_MAX_PATH, "C:\\Program Files (x86)\\Common Files");
            break;
        case CSIDL_BITBUCKET:
            sh_u16_copy(tmp, SHELL32_MAX_PATH, state->recycle_bin_root);
            break;
        default:
            return false;
    }

    sh_u16_copy(out_path, out_cap, tmp);
    return true;
}

int32_t shell32_sh_get_folder_path(
    ShellState *state,
    uint32_t hwnd_owner,
    uint32_t n_folder,
    uint32_t h_token,
    uint32_t dw_flags,
    uint16_t *psz_path,
    size_t out_cap
) {
    uint32_t base_csidl = n_folder & (~CSIDL_FLAG_MASK);
    bool create_if_missing = (n_folder & CSIDL_FLAG_CREATE) != 0u;
    uint16_t resolved[SHELL32_MAX_PATH];

    (void)hwnd_owner;
    (void)h_token;

    if (state == NULL || psz_path == NULL || out_cap == 0u) {
        return HRESULT_E_INVALIDARG;
    }
    if (dw_flags != SHGFP_TYPE_CURRENT && dw_flags != SHGFP_TYPE_DEFAULT) {
        return HRESULT_E_INVALIDARG;
    }

    /* Virtual-only CSIDLs have no filesystem path */
    if (base_csidl == CSIDL_INTERNET || base_csidl == CSIDL_CONTROLS ||
        base_csidl == CSIDL_PRINTERS || base_csidl == CSIDL_DRIVES ||
        base_csidl == CSIDL_NETWORK) {
        psz_path[0] = 0u;
        return HRESULT_E_INVALIDARG;
    }

    if (!sh_resolve_csidl_path(state, base_csidl, resolved, SHELL32_MAX_PATH)) {
        psz_path[0] = 0u;
        return HRESULT_E_INVALIDARG;
    }

    if (create_if_missing) {
        if (!shell32_vfs_mkdir_all(state, resolved)) {
            return HRESULT_E_FAIL;
        }
    }

    sh_u16_copy(psz_path, out_cap, resolved);
    return HRESULT_S_OK;
}

bool shell32_sh_get_special_folder_path(
    ShellState *state,
    uint32_t hwnd_owner,
    uint16_t *psz_path,
    size_t out_cap,
    uint32_t csidl,
    bool f_create
) {
    uint32_t folder = csidl | (f_create ? CSIDL_FLAG_CREATE : 0u);
    return shell32_sh_get_folder_path(
        state, hwnd_owner, folder, 0u, SHGFP_TYPE_CURRENT, psz_path, out_cap
    ) == HRESULT_S_OK;
}

/* ------------------------------------------------------------------------- */
/* Recycle Bin $I / $R binary format and operations                          */
/* ------------------------------------------------------------------------- */

/*
 * Encode a Windows Recycle Bin $I metadata file:
 *  - Version 1 (Vista/7/8): 544 bytes fixed
 *      [0..8]   u64 version = 1
 *      [8..16]  u64 original_size
 *      [16..24] u64 deletion_filetime
 *      [24..544] UTF-16LE original_path[260] (NUL-terminated, zero-padded)
 *  - Version 2 (Win10/11): 28 + path_chars * 2 bytes
 *      [0..8]   u64 version = 2
 *      [8..16]  u64 original_size
 *      [16..24] u64 deletion_filetime
 *      [24..28] u32 path_chars (including terminating NUL)
 *      [28..]   UTF-16LE original_path[path_chars]
 */
bool shell32_recycle_encode_i_file(
    const ShellRecycleMeta *meta,
    uint8_t *out_buf,
    size_t out_cap,
    size_t *out_len
) {
    size_t path_len;
    size_t i;

    if (meta == NULL || out_buf == NULL || out_len == NULL) {
        return false;
    }
    path_len = sh_u16_len(meta->original_path);
    if (path_len >= SHELL32_MAX_PATH) {
        path_len = SHELL32_MAX_PATH - 1u;
    }

    if (meta->version == RECYCLE_I_VERSION_VISTA) {
        if (out_cap < RECYCLE_I_VISTA_SIZE) {
            return false;
        }
        memset(out_buf, 0, RECYCLE_I_VISTA_SIZE);
        sh_write_le64(out_buf + 0u, RECYCLE_I_VERSION_VISTA);
        sh_write_le64(out_buf + 8u, meta->original_size);
        sh_write_le64(out_buf + 16u, meta->deletion_filetime);
        for (i = 0; i < path_len; i++) {
            uint16_t ch = meta->original_path[i];
            out_buf[24u + i * 2u] = (uint8_t)(ch & 0xFFu);
            out_buf[24u + i * 2u + 1u] = (uint8_t)((ch >> 8) & 0xFFu);
        }
        *out_len = RECYCLE_I_VISTA_SIZE;
        return true;
    } else if (meta->version == RECYCLE_I_VERSION_WIN10) {
        uint32_t path_chars = (uint32_t)(path_len + 1u);
        size_t total_len = RECYCLE_I_WIN10_HEADER_SIZE + (size_t)path_chars * 2u;
        if (out_cap < total_len) {
            return false;
        }
        memset(out_buf, 0, total_len);
        sh_write_le64(out_buf + 0u, RECYCLE_I_VERSION_WIN10);
        sh_write_le64(out_buf + 8u, meta->original_size);
        sh_write_le64(out_buf + 16u, meta->deletion_filetime);
        sh_write_le32(out_buf + 24u, path_chars);
        for (i = 0; i < path_len; i++) {
            uint16_t ch = meta->original_path[i];
            out_buf[28u + i * 2u] = (uint8_t)(ch & 0xFFu);
            out_buf[28u + i * 2u + 1u] = (uint8_t)((ch >> 8) & 0xFFu);
        }
        *out_len = total_len;
        return true;
    }
    return false;
}

bool shell32_recycle_decode_i_file(
    const uint8_t *buf,
    size_t buf_len,
    ShellRecycleMeta *out_meta
) {
    uint64_t version;
    size_t i;

    if (buf == NULL || out_meta == NULL || buf_len < 24u) {
        return false;
    }
    memset(out_meta, 0, sizeof(ShellRecycleMeta));
    version = sh_read_le64(buf + 0u);
    out_meta->version = version;
    out_meta->original_size = sh_read_le64(buf + 8u);
    out_meta->deletion_filetime = sh_read_le64(buf + 16u);

    if (version == RECYCLE_I_VERSION_VISTA) {
        size_t max_chars;
        if (buf_len < RECYCLE_I_VISTA_SIZE) {
            return false;
        }
        max_chars = SHELL32_MAX_PATH;
        for (i = 0; i < max_chars; i++) {
            uint16_t ch = (uint16_t)buf[24u + i * 2u]
                        | ((uint16_t)buf[24u + i * 2u + 1u] << 8);
            out_meta->original_path[i] = ch;
            if (ch == 0u) {
                break;
            }
        }
        out_meta->original_path[SHELL32_MAX_PATH - 1u] = 0u;
        return true;
    } else if (version == RECYCLE_I_VERSION_WIN10) {
        uint32_t path_chars;
        size_t copy_chars;
        if (buf_len < RECYCLE_I_WIN10_HEADER_SIZE) {
            return false;
        }
        path_chars = sh_read_le32(buf + 24u);
        if (path_chars == 0u ||
            RECYCLE_I_WIN10_HEADER_SIZE + (size_t)path_chars * 2u > buf_len) {
            return false;
        }
        copy_chars = (size_t)path_chars;
        if (copy_chars >= SHELL32_MAX_PATH) {
            copy_chars = SHELL32_MAX_PATH - 1u;
        }
        for (i = 0; i < copy_chars; i++) {
            uint16_t ch = (uint16_t)buf[28u + i * 2u]
                        | ((uint16_t)buf[28u + i * 2u + 1u] << 8);
            out_meta->original_path[i] = ch;
            if (ch == 0u) {
                break;
            }
        }
        out_meta->original_path[SHELL32_MAX_PATH - 1u] = 0u;
        return true;
    }
    return false;
}

static uint64_t sh_vfs_subtree_size(const ShellState *state, const uint16_t *norm_path) {
    int32_t idx = shell32_vfs_find(state, norm_path);
    uint64_t total = 0;
    size_t i;

    if (idx < 0) {
        return 0;
    }
    if (!state->nodes[idx].is_dir) {
        return state->nodes[idx].size;
    }
    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        if (state->nodes[i].in_use && !state->nodes[i].is_dir &&
            shell32_path_is_subpath(norm_path, state->nodes[i].path)) {
            total += state->nodes[i].size;
        }
    }
    return total;
}

/* Move a node (and all descendants if a directory) to a new normalized path. */
static void sh_vfs_relocate_subtree(
    ShellState *state,
    const uint16_t *old_norm,
    const uint16_t *new_norm
) {
    size_t old_len = sh_u16_len(old_norm);
    size_t i;

    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        if (!state->nodes[i].in_use) {
            continue;
        }
        if (sh_u16_eq_icase(state->nodes[i].path, old_norm)) {
            sh_u16_copy(state->nodes[i].path, SHELL32_MAX_PATH, new_norm);
            state->nodes[i].modified_ft = state->current_filetime;
        } else if (shell32_path_is_subpath(old_norm, state->nodes[i].path)) {
            uint16_t updated[SHELL32_MAX_PATH];
            sh_u16_copy(updated, SHELL32_MAX_PATH, new_norm);
            sh_u16_append(updated, SHELL32_MAX_PATH, state->nodes[i].path + old_len);
            sh_u16_copy(state->nodes[i].path, SHELL32_MAX_PATH, updated);
            state->nodes[i].modified_ft = state->current_filetime;
        }
    }
}

static void sh_vfs_delete_subtree(ShellState *state, const uint16_t *norm_path) {
    size_t i;
    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        if (!state->nodes[i].in_use) {
            continue;
        }
        if (sh_u16_eq_icase(state->nodes[i].path, norm_path) ||
            shell32_path_is_subpath(norm_path, state->nodes[i].path)) {
            memset(&state->nodes[i], 0, sizeof(ShellVfsNode));
        }
    }
}

static void sh_format_recycle_tag(uint32_t seq, char out_tag[7]) {
    static const char k_alphabet[36] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    uint32_t v = seq;
    int i;
    out_tag[0] = 'R';
    for (i = 5; i >= 1; i--) {
        out_tag[i] = k_alphabet[v % 36u];
        v /= 36u;
    }
    out_tag[6] = '\0';
}

bool shell32_recycle_move_to_bin(
    ShellState *state,
    const uint16_t *raw_src,
    uint16_t *out_i_path,
    size_t out_i_cap,
    uint16_t *out_r_path,
    size_t out_r_cap
) {
    uint16_t src_norm[SHELL32_MAX_PATH];
    uint16_t ext[SHELL32_MAX_PATH];
    uint16_t i_leaf[SHELL32_MAX_PATH];
    uint16_t r_leaf[SHELL32_MAX_PATH];
    uint16_t i_full[SHELL32_MAX_PATH];
    uint16_t r_full[SHELL32_MAX_PATH];
    char tag[7];
    char i_prefix[12];
    char r_prefix[12];
    int32_t idx;
    ShellRecycleMeta meta;
    uint8_t encoded[SHELL32_MAX_CONTENT];
    size_t encoded_len = 0;

    if (state == NULL || raw_src == NULL) {
        return false;
    }
    if (shell32_path_normalize(raw_src, src_norm, SHELL32_MAX_PATH) == 0u) {
        return false;
    }
    idx = shell32_vfs_find(state, src_norm);
    if (idx < 0) {
        return false;
    }

    shell32_vfs_mkdir_all(state, state->recycle_bin_root);

    sh_format_recycle_tag(state->recycle_seq++, tag);
    snprintf(i_prefix, sizeof(i_prefix), "$I%s", tag);
    snprintf(r_prefix, sizeof(r_prefix), "$R%s", tag);

    shell32_path_extension(src_norm, ext, SHELL32_MAX_PATH);
    sh_u16_from_ascii(i_leaf, SHELL32_MAX_PATH, i_prefix);
    sh_u16_append(i_leaf, SHELL32_MAX_PATH, ext);
    sh_u16_from_ascii(r_leaf, SHELL32_MAX_PATH, r_prefix);
    sh_u16_append(r_leaf, SHELL32_MAX_PATH, ext);

    shell32_path_join(state->recycle_bin_root, i_leaf, i_full, SHELL32_MAX_PATH);
    shell32_path_join(state->recycle_bin_root, r_leaf, r_full, SHELL32_MAX_PATH);

    memset(&meta, 0, sizeof(meta));
    meta.version = state->recycle_i_version;
    meta.original_size = sh_vfs_subtree_size(state, src_norm);
    meta.deletion_filetime = state->current_filetime;
    sh_u16_copy(meta.original_path, SHELL32_MAX_PATH, src_norm);

    if (!shell32_recycle_encode_i_file(&meta, encoded, sizeof(encoded), &encoded_len)) {
        return false;
    }

    /* Move payload to $R and write metadata to $I */
    sh_vfs_relocate_subtree(state, src_norm, r_full);
    if (!shell32_vfs_write_file(
            state, i_full, encoded, encoded_len, FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM
        )) {
        /* Roll back payload move on metadata failure */
        sh_vfs_relocate_subtree(state, r_full, src_norm);
        return false;
    }

    if (out_i_path != NULL && out_i_cap > 0u) {
        sh_u16_copy(out_i_path, out_i_cap, i_full);
    }
    if (out_r_path != NULL && out_r_cap > 0u) {
        sh_u16_copy(out_r_path, out_r_cap, r_full);
    }
    return true;
}

bool shell32_recycle_restore(ShellState *state, const uint16_t *raw_i_path) {
    uint16_t i_norm[SHELL32_MAX_PATH];
    uint16_t i_leaf[SHELL32_MAX_PATH];
    uint16_t r_leaf[SHELL32_MAX_PATH];
    uint16_t r_full[SHELL32_MAX_PATH];
    uint16_t parent[SHELL32_MAX_PATH];
    int32_t i_idx;
    int32_t r_idx;
    ShellRecycleMeta meta;

    if (state == NULL || raw_i_path == NULL) {
        return false;
    }
    if (shell32_path_normalize(raw_i_path, i_norm, SHELL32_MAX_PATH) == 0u) {
        return false;
    }
    i_idx = shell32_vfs_find(state, i_norm);
    if (i_idx < 0 || state->nodes[i_idx].is_dir) {
        return false;
    }
    if (!shell32_recycle_decode_i_file(
            state->nodes[i_idx].data, state->nodes[i_idx].data_len, &meta
        )) {
        return false;
    }

    shell32_path_filename(i_norm, i_leaf, SHELL32_MAX_PATH);
    if (sh_u16_len(i_leaf) < 2u || i_leaf[0] != (uint16_t)'$' ||
        sh_ascii_upper(i_leaf[1]) != (uint16_t)'I') {
        return false;
    }
    sh_u16_copy(r_leaf, SHELL32_MAX_PATH, i_leaf);
    r_leaf[1] = (uint16_t)'R';
    shell32_path_parent(i_norm, parent, SHELL32_MAX_PATH);
    shell32_path_join(parent, r_leaf, r_full, SHELL32_MAX_PATH);

    r_idx = shell32_vfs_find(state, r_full);
    if (r_idx < 0) {
        return false;
    }
    if (shell32_vfs_find(state, meta.original_path) >= 0) {
        return false;
    }
    if (shell32_path_parent(meta.original_path, parent, SHELL32_MAX_PATH) > 0u) {
        if (!shell32_vfs_mkdir_all(state, parent)) {
            return false;
        }
    }

    sh_vfs_relocate_subtree(state, r_full, meta.original_path);
    sh_vfs_delete_subtree(state, i_norm);
    sh_record_notify(state, SHCNE_CREATE, meta.original_path, NULL);
    sh_record_notify(state, SHCNE_UPDATEITEM, state->recycle_bin_root, NULL);
    return true;
}

int32_t shell32_sh_query_recycle_bin(
    const ShellState *state,
    const uint16_t *psz_root_path,
    ShellQueryRbInfo *p_rb_info
) {
    size_t i;
    (void)psz_root_path;

    if (state == NULL || p_rb_info == NULL) {
        return HRESULT_E_INVALIDARG;
    }
    p_rb_info->i64_size = 0;
    p_rb_info->i64_num_items = 0;

    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        uint16_t leaf[SHELL32_MAX_PATH];
        ShellRecycleMeta meta;
        if (!state->nodes[i].in_use || state->nodes[i].is_dir) {
            continue;
        }
        if (!shell32_path_is_subpath(state->recycle_bin_root, state->nodes[i].path)) {
            continue;
        }
        shell32_path_filename(state->nodes[i].path, leaf, SHELL32_MAX_PATH);
        if (leaf[0] == (uint16_t)'$' && sh_ascii_upper(leaf[1]) == (uint16_t)'I') {
            if (shell32_recycle_decode_i_file(
                    state->nodes[i].data, state->nodes[i].data_len, &meta
                )) {
                p_rb_info->i64_num_items += 1;
                p_rb_info->i64_size += (int64_t)meta.original_size;
            }
        }
    }
    return HRESULT_S_OK;
}

int32_t shell32_sh_empty_recycle_bin(
    ShellState *state,
    uint32_t hwnd,
    const uint16_t *psz_root_path,
    uint32_t dw_flags
) {
    size_t i;
    (void)hwnd;
    (void)psz_root_path;
    (void)dw_flags;

    if (state == NULL) {
        return HRESULT_E_INVALIDARG;
    }
    for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
        if (state->nodes[i].in_use &&
            shell32_path_is_subpath(state->recycle_bin_root, state->nodes[i].path)) {
            memset(&state->nodes[i], 0, sizeof(ShellVfsNode));
        }
    }
    sh_record_notify(state, SHCNE_UPDATEITEM, state->recycle_bin_root, NULL);
    return HRESULT_S_OK;
}

/* ------------------------------------------------------------------------- */
/* SHFileOperationW helpers: collision naming, mappings, subtree copy        */
/* ------------------------------------------------------------------------- */

static void sh_record_mapping(
    ShellState *state,
    const uint16_t *old_path,
    const uint16_t *new_path
) {
    if (state == NULL || state->mapping_count >= SHELL32_MAX_MAPPINGS) {
        return;
    }
    ShellNameMapping *m = &state->mappings[state->mapping_count++];
    m->cch_old_path = (uint32_t)sh_u16_copy(m->old_path, SHELL32_MAX_PATH, old_path);
    m->cch_new_path = (uint32_t)sh_u16_copy(m->new_path, SHELL32_MAX_PATH, new_path);
}

void shell32_sh_free_name_mappings(ShellState *state, uint32_t h_name_mappings) {
    if (state == NULL || h_name_mappings == 0u) {
        return;
    }
    if (state->active_mapping_handle == h_name_mappings) {
        state->mapping_count = 0u;
        state->active_mapping_handle = 0u;
    }
}

/*
 * Generate authentic Windows XP collision filename:
 *  - First collision:  "Copy of <name>"
 *  - N-th collision:   "Copy (N) of <name>" (for N >= 2)
 */
static bool sh_resolve_collision_name(
    const ShellState *state,
    const uint16_t *desired_norm,
    uint16_t *out_norm,
    size_t out_cap
) {
    uint16_t parent[SHELL32_MAX_PATH];
    uint16_t fname[SHELL32_MAX_PATH];
    uint32_t attempt;

    shell32_path_parent(desired_norm, parent, SHELL32_MAX_PATH);
    shell32_path_filename(desired_norm, fname, SHELL32_MAX_PATH);

    for (attempt = 1u; attempt <= 999u; attempt++) {
        uint16_t candidate_leaf[SHELL32_MAX_PATH];
        uint16_t candidate_full[SHELL32_MAX_PATH];
        char prefix[32];

        if (attempt == 1u) {
            snprintf(prefix, sizeof(prefix), "Copy of ");
        } else {
            snprintf(prefix, sizeof(prefix), "Copy (%u) of ", attempt);
        }
        sh_u16_from_ascii(candidate_leaf, SHELL32_MAX_PATH, prefix);
        sh_u16_append(candidate_leaf, SHELL32_MAX_PATH, fname);
        shell32_path_join(parent, candidate_leaf, candidate_full, SHELL32_MAX_PATH);
        if (shell32_vfs_find(state, candidate_full) < 0) {
            sh_u16_copy(out_norm, out_cap, candidate_full);
            return true;
        }
    }
    return false;
}

static uint32_t sh_copy_single_node(
    ShellState *state,
    const uint16_t *src_norm,
    const uint16_t *dst_norm,
    bool no_recursion
) {
    int32_t src_idx = shell32_vfs_find(state, src_norm);
    uint16_t dst_parent[SHELL32_MAX_PATH];
    size_t src_len;
    size_t i;

    if (src_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }

    if (shell32_path_parent(dst_norm, dst_parent, SHELL32_MAX_PATH) > 0u) {
        if (!shell32_vfs_mkdir_all(state, dst_parent)) {
            return ERROR_PATH_NOT_FOUND;
        }
    }

    if (!state->nodes[src_idx].is_dir) {
        ShellVfsNode snap = state->nodes[src_idx];
        if (!shell32_vfs_write_file(
                state, dst_norm, snap.data, snap.data_len, snap.attributes
            )) {
            return ERROR_ACCESS_DENIED;
        }
        sh_record_notify(state, SHCNE_CREATE, dst_norm, NULL);
        return ERROR_SUCCESS;
    }

    /* Directory copy */
    if (!shell32_vfs_mkdir_all(state, dst_norm)) {
        return ERROR_ACCESS_DENIED;
    }
    sh_record_notify(state, SHCNE_MKDIR, dst_norm, NULL);

    if (no_recursion) {
        return ERROR_SUCCESS;
    }

    /* Snapshot matching descendant indices before mutating VFS */
    src_len = sh_u16_len(src_norm);
    {
        size_t desc_indices[SHELL32_MAX_ITEMS];
        size_t desc_count = 0;

        for (i = 0; i < SHELL32_MAX_ITEMS; i++) {
            if (state->nodes[i].in_use &&
                shell32_path_is_subpath(src_norm, state->nodes[i].path)) {
                desc_indices[desc_count++] = i;
            }
        }
        for (i = 0; i < desc_count; i++) {
            ShellVfsNode snap = state->nodes[desc_indices[i]];
            uint16_t child_dst[SHELL32_MAX_PATH];
            sh_u16_copy(child_dst, SHELL32_MAX_PATH, dst_norm);
            sh_u16_append(child_dst, SHELL32_MAX_PATH, snap.path + src_len);
            if (snap.is_dir) {
                if (!shell32_vfs_mkdir_all(state, child_dst)) {
                    return ERROR_ACCESS_DENIED;
                }
            } else {
                if (!shell32_vfs_write_file(
                        state, child_dst, snap.data, snap.data_len, snap.attributes
                    )) {
                    return ERROR_ACCESS_DENIED;
                }
            }
        }
    }
    return ERROR_SUCCESS;
}

static size_t sh_expand_source_pattern(
    const ShellState *state,
    const uint16_t *raw_pattern,
    bool files_only,
    uint16_t out_matches[][SHELL32_MAX_PATH],
    size_t max_matches
) {
    uint16_t norm[SHELL32_MAX_PATH];
    uint16_t dir_part[SHELL32_MAX_PATH];
    uint16_t pat_leaf[SHELL32_MAX_PATH];
    size_t count = 0;
    size_t i;

    if (shell32_path_normalize(raw_pattern, norm, SHELL32_MAX_PATH) == 0u) {
        return 0;
    }
    if (!shell32_path_has_wildcard(norm)) {
        if (count < max_matches) {
            sh_u16_copy(out_matches[count++], SHELL32_MAX_PATH, norm);
        }
        return count;
    }

    shell32_path_parent(norm, dir_part, SHELL32_MAX_PATH);
    shell32_path_filename(norm, pat_leaf, SHELL32_MAX_PATH);

    for (i = 0; i < SHELL32_MAX_ITEMS && count < max_matches; i++) {
        uint16_t node_parent[SHELL32_MAX_PATH];
        uint16_t node_leaf[SHELL32_MAX_PATH];
        if (!state->nodes[i].in_use) {
            continue;
        }
        if (files_only && state->nodes[i].is_dir) {
            continue;
        }
        shell32_path_parent(state->nodes[i].path, node_parent, SHELL32_MAX_PATH);
        if (!sh_u16_eq_icase(node_parent, dir_part)) {
            continue;
        }
        shell32_path_filename(state->nodes[i].path, node_leaf, SHELL32_MAX_PATH);
        if (shell32_wildcard_match(pat_leaf, node_leaf)) {
            sh_u16_copy(out_matches[count++], SHELL32_MAX_PATH, state->nodes[i].path);
        }
    }
    return count;
}

/* ------------------------------------------------------------------------- */
/* Modal progress / confirmation dialog state machine                        */
/* ------------------------------------------------------------------------- */

void shell32_fileop_dlg_init(
    ShellFileOpDialog *dlg,
    uint32_t template_id,
    uint32_t w_func,
    uint32_t f_flags,
    uint32_t total_items,
    const uint16_t *title
) {
    if (dlg == NULL) {
        return;
    }
    memset(dlg, 0, sizeof(ShellFileOpDialog));
    dlg->template_id = template_id;
    dlg->w_func = w_func;
    dlg->f_flags = f_flags;
    dlg->total_items = total_items;
    dlg->confirm_decision = ((f_flags & FOF_NOCONFIRMATION) != 0u)
        ? SHELL_CONFIRM_YES_ALL
        : SHELL_CONFIRM_PENDING;
    if (title != NULL) {
        sh_u16_copy(dlg->title, SHELL32_MAX_PATH, title);
    }
}

bool shell32_fileop_dlg_proc(
    ShellFileOpDialog *dlg,
    uint32_t msg,
    uint32_t wparam,
    const uint16_t *lparam_path
) {
    if (dlg == NULL) {
        return false;
    }
    switch (msg) {
        case WM_INITDIALOG:
            dlg->progress_percent = 0u;
            dlg->completed_items = 0u;
            dlg->cancelled = false;
            return true;
        case WM_SHELL_FILEOP_PROGRESS:
            dlg->completed_items = wparam;
            if (dlg->total_items > 0u) {
                uint32_t pct = (dlg->completed_items * 100u) / dlg->total_items;
                dlg->progress_percent = (pct > 100u) ? 100u : pct;
            } else {
                dlg->progress_percent = 100u;
            }
            if (lparam_path != NULL) {
                shell32_path_compact_path_ex(
                    dlg->current_item_compact, SHELL32_MAX_PATH, lparam_path, 48u, 0u
                );
            }
            return true;
        case WM_COMMAND:
            switch (wparam) {
                case ID_YES:
                case ID_OK:
                    dlg->confirm_decision = SHELL_CONFIRM_YES;
                    return true;
                case ID_YESTOALL:
                    dlg->confirm_decision = SHELL_CONFIRM_YES_ALL;
                    return true;
                case ID_NO:
                    dlg->confirm_decision = SHELL_CONFIRM_NO;
                    return true;
                case ID_NOTOALL:
                    dlg->confirm_decision = SHELL_CONFIRM_NO_ALL;
                    return true;
                case ID_CANCEL:
                case ID_ABORT:
                    dlg->confirm_decision = SHELL_CONFIRM_CANCEL;
                    dlg->cancelled = true;
                    return true;
                default:
                    return false;
            }
        case WM_CLOSE:
            dlg->confirm_decision = SHELL_CONFIRM_CANCEL;
            dlg->cancelled = true;
            return true;
        default:
            return false;
    }
}

/* ------------------------------------------------------------------------- */
/* Exact SHFileOperationW (FO_COPY / FO_MOVE / FO_DELETE / FO_RENAME)        */
/* ------------------------------------------------------------------------- */

uint32_t shell32_sh_file_operation(ShellState *state, ShellFileOpStruct *lp_file_op) {
    uint16_t raw_from[SHELL32_MAX_MULTI_PATHS][SHELL32_MAX_PATH];
    uint16_t raw_to[SHELL32_MAX_MULTI_PATHS][SHELL32_MAX_PATH];
    uint16_t expanded_from[SHELL32_MAX_MULTI_PATHS][SHELL32_MAX_PATH];
    size_t raw_from_count;
    size_t raw_to_count;
    size_t src_count = 0;
    size_t i;
    bool multi_dest;
    bool rename_on_collision;
    bool want_mappings;
    bool allow_undo;
    bool files_only;
    bool no_recursion;

    if (state == NULL || lp_file_op == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    lp_file_op->f_any_operations_aborted = false;
    lp_file_op->h_name_mappings = 0u;

    if (lp_file_op->w_func != FO_MOVE && lp_file_op->w_func != FO_COPY &&
        lp_file_op->w_func != FO_DELETE && lp_file_op->w_func != FO_RENAME) {
        return ERROR_INVALID_PARAMETER;
    }

    multi_dest = (lp_file_op->f_flags & FOF_MULTIDESTFILES) != 0u;
    rename_on_collision = (lp_file_op->f_flags & FOF_RENAMEONCOLLISION) != 0u;
    want_mappings = (lp_file_op->f_flags & FOF_WANTMAPPINGHANDLE) != 0u;
    allow_undo = (lp_file_op->f_flags & FOF_ALLOWUNDO) != 0u;
    files_only = (lp_file_op->f_flags & FOF_FILESONLY) != 0u;
    no_recursion = (lp_file_op->f_flags & FOF_NORECURSION) != 0u;

    raw_from_count = shell32_parse_double_nul_list(
        lp_file_op->p_from, lp_file_op->p_from_len, raw_from, SHELL32_MAX_MULTI_PATHS
    );
    if (raw_from_count == 0u) {
        return DE_INVALIDFILES;
    }

    /* Expand wildcards in pFrom */
    for (i = 0; i < raw_from_count && src_count < SHELL32_MAX_MULTI_PATHS; i++) {
        uint16_t matches[SHELL32_MAX_MULTI_PATHS][SHELL32_MAX_PATH];
        size_t mcount = sh_expand_source_pattern(
            state, raw_from[i], files_only, matches, SHELL32_MAX_MULTI_PATHS - src_count
        );
        size_t m;
        if (mcount == 0u) {
            return ERROR_FILE_NOT_FOUND;
        }
        for (m = 0; m < mcount; m++) {
            sh_u16_copy(expanded_from[src_count++], SHELL32_MAX_PATH, matches[m]);
        }
    }

    raw_to_count = shell32_parse_double_nul_list(
        lp_file_op->p_to, lp_file_op->p_to_len, raw_to, SHELL32_MAX_MULTI_PATHS
    );

    if (want_mappings) {
        state->mapping_count = 0u;
        state->active_mapping_handle = 0u;
    }

    /* ----- FO_DELETE ----- */
    if (lp_file_op->w_func == FO_DELETE) {
        for (i = 0; i < src_count; i++) {
            const uint16_t *src = expanded_from[i];
            int32_t src_idx;
            bool was_dir;

            if (shell32_path_is_root(src)) {
                return DE_ROOTDIR;
            }
            src_idx = shell32_vfs_find(state, src);
            if (src_idx < 0) {
                return ERROR_FILE_NOT_FOUND;
            }
            was_dir = state->nodes[src_idx].is_dir;

            if (allow_undo) {
                uint16_t i_path[SHELL32_MAX_PATH];
                uint16_t r_path[SHELL32_MAX_PATH];
                if (!shell32_recycle_move_to_bin(
                        state, src, i_path, SHELL32_MAX_PATH, r_path, SHELL32_MAX_PATH
                    )) {
                    return ERROR_ACCESS_DENIED;
                }
                sh_record_undo(state, FO_DELETE, src, NULL, i_path, r_path);
                sh_record_notify(state, SHCNE_UPDATEITEM, state->recycle_bin_root, NULL);
            } else {
                sh_vfs_delete_subtree(state, src);
            }
            sh_record_notify(state, was_dir ? SHCNE_RMDIR : SHCNE_DELETE, src, NULL);
        }
        return ERROR_SUCCESS;
    }

    /* Non-delete operations require pTo */
    if (raw_to_count == 0u) {
        return DE_INVALIDFILES;
    }

    /* ----- FO_RENAME ----- */
    if (lp_file_op->w_func == FO_RENAME) {
        uint16_t src_parent[SHELL32_MAX_PATH];
        uint16_t dst_norm[SHELL32_MAX_PATH];
        uint16_t dst_parent[SHELL32_MAX_PATH];
        int32_t src_idx;
        int32_t dst_idx;
        bool was_dir;

        if (src_count > 1u) {
            return DE_MANYSRC1DEST;
        }
        if (shell32_path_is_root(expanded_from[0])) {
            return DE_ROOTDIR;
        }
        src_idx = shell32_vfs_find(state, expanded_from[0]);
        if (src_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        if (shell32_path_normalize(raw_to[0], dst_norm, SHELL32_MAX_PATH) == 0u) {
            return DE_INVALIDFILES;
        }

        /* If pTo is a bare filename (no separator), join with source parent */
        if (shell32_path_parent(dst_norm, dst_parent, SHELL32_MAX_PATH) == 0u) {
            shell32_path_parent(expanded_from[0], src_parent, SHELL32_MAX_PATH);
            shell32_path_join(src_parent, raw_to[0], dst_norm, SHELL32_MAX_PATH);
            shell32_path_parent(dst_norm, dst_parent, SHELL32_MAX_PATH);
        } else {
            shell32_path_parent(expanded_from[0], src_parent, SHELL32_MAX_PATH);
        }

        if (!sh_u16_eq_icase(src_parent, dst_parent)) {
            return DE_DIFFDIR;
        }
        if (sh_u16_eq_icase(expanded_from[0], dst_norm)) {
            return DE_SAMEFILE;
        }

        dst_idx = shell32_vfs_find(state, dst_norm);
        if (dst_idx >= 0) {
            if (rename_on_collision) {
                uint16_t resolved[SHELL32_MAX_PATH];
                if (!sh_resolve_collision_name(state, dst_norm, resolved, SHELL32_MAX_PATH)) {
                    return ERROR_ALREADY_EXISTS;
                }
                if (want_mappings) {
                    sh_record_mapping(state, dst_norm, resolved);
                }
                sh_u16_copy(dst_norm, SHELL32_MAX_PATH, resolved);
            } else {
                return ERROR_ALREADY_EXISTS;
            }
        }

        was_dir = state->nodes[src_idx].is_dir;
        sh_vfs_relocate_subtree(state, expanded_from[0], dst_norm);
        if (allow_undo) {
            sh_record_undo(state, FO_RENAME, expanded_from[0], dst_norm, NULL, NULL);
        }
        sh_record_notify(
            state,
            was_dir ? SHCNE_RENAMEFOLDER : SHCNE_RENAMEITEM,
            expanded_from[0],
            dst_norm
        );
        if (want_mappings && state->mapping_count > 0u) {
            state->active_mapping_handle = state->next_mapping_handle++;
            lp_file_op->h_name_mappings = state->active_mapping_handle;
        }
        return ERROR_SUCCESS;
    }

    /* ----- FO_COPY and FO_MOVE ----- */
    if (multi_dest) {
        if (raw_to_count != src_count) {
            return (raw_to_count > src_count) ? DE_MANYDEST : DE_MANYSRC1DEST;
        }
    } else if (raw_to_count > 1u) {
        return DE_MANYDEST;
    }

    for (i = 0; i < src_count; i++) {
        const uint16_t *src = expanded_from[i];
        uint16_t raw_dst_norm[SHELL32_MAX_PATH];
        uint16_t final_dst[SHELL32_MAX_PATH];
        int32_t src_idx;
        int32_t raw_dst_idx;
        int32_t final_dst_idx;
        bool src_is_dir;

        src_idx = shell32_vfs_find(state, src);
        if (src_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        src_is_dir = state->nodes[src_idx].is_dir;

        if (shell32_path_normalize(
                multi_dest ? raw_to[i] : raw_to[0], raw_dst_norm, SHELL32_MAX_PATH
            ) == 0u) {
            return DE_INVALIDFILES;
        }

        raw_dst_idx = shell32_vfs_find(state, raw_dst_norm);

        /* Determine target path:
         * - Multiple sources to single destination => destination is a directory
         * - Single source to existing directory => place inside that directory
         * - Otherwise destination is the exact target path
         */
        if (!multi_dest && src_count > 1u) {
            uint16_t leaf[SHELL32_MAX_PATH];
            if (raw_dst_idx >= 0 && !state->nodes[raw_dst_idx].is_dir) {
                return DE_FLDDESTISFILE;
            }
            if (raw_dst_idx < 0) {
                if (!shell32_vfs_mkdir_all(state, raw_dst_norm)) {
                    return ERROR_PATH_NOT_FOUND;
                }
            }
            shell32_path_filename(src, leaf, SHELL32_MAX_PATH);
            shell32_path_join(raw_dst_norm, leaf, final_dst, SHELL32_MAX_PATH);
        } else if (raw_dst_idx >= 0 && state->nodes[raw_dst_idx].is_dir) {
            uint16_t leaf[SHELL32_MAX_PATH];
            shell32_path_filename(src, leaf, SHELL32_MAX_PATH);
            shell32_path_join(raw_dst_norm, leaf, final_dst, SHELL32_MAX_PATH);
        } else {
            if (src_is_dir && raw_dst_idx >= 0 && !state->nodes[raw_dst_idx].is_dir) {
                return DE_FLDDESTISFILE;
            }
            sh_u16_copy(final_dst, SHELL32_MAX_PATH, raw_dst_norm);
        }

        /* Prevent copying/moving a directory into its own subtree */
        if (src_is_dir && shell32_path_is_subpath(src, final_dst)) {
            return DE_DESTSUBTREE;
        }

        /* Same-file check */
        if (sh_u16_eq_icase(src, final_dst)) {
            if (lp_file_op->w_func == FO_COPY && rename_on_collision) {
                uint16_t resolved[SHELL32_MAX_PATH];
                if (!sh_resolve_collision_name(state, final_dst, resolved, SHELL32_MAX_PATH)) {
                    return DE_SAMEFILE;
                }
                if (want_mappings) {
                    sh_record_mapping(state, final_dst, resolved);
                }
                sh_u16_copy(final_dst, SHELL32_MAX_PATH, resolved);
            } else {
                return DE_SAMEFILE;
            }
        }

        /* Collision check */
        final_dst_idx = shell32_vfs_find(state, final_dst);
        if (final_dst_idx >= 0) {
            if (src_is_dir && !state->nodes[final_dst_idx].is_dir) {
                return DE_FLDDESTISFILE;
            }
            if (!src_is_dir && state->nodes[final_dst_idx].is_dir) {
                return DE_FILEDESTISFLD;
            }
            if (rename_on_collision) {
                uint16_t resolved[SHELL32_MAX_PATH];
                if (!sh_resolve_collision_name(state, final_dst, resolved, SHELL32_MAX_PATH)) {
                    return ERROR_ALREADY_EXISTS;
                }
                if (want_mappings) {
                    sh_record_mapping(state, final_dst, resolved);
                }
                sh_u16_copy(final_dst, SHELL32_MAX_PATH, resolved);
            }
        }

        if (lp_file_op->w_func == FO_COPY) {
            uint32_t rc = sh_copy_single_node(state, src, final_dst, no_recursion);
            if (rc != ERROR_SUCCESS) {
                return rc;
            }
            if (allow_undo) {
                sh_record_undo(state, FO_COPY, src, final_dst, NULL, NULL);
            }
        } else {
            /* FO_MOVE */
            uint16_t dst_parent[SHELL32_MAX_PATH];
            if (shell32_path_is_root(src)) {
                return DE_ROOTDIR;
            }
            if (shell32_path_parent(final_dst, dst_parent, SHELL32_MAX_PATH) > 0u) {
                if (!shell32_vfs_mkdir_all(state, dst_parent)) {
                    return ERROR_PATH_NOT_FOUND;
                }
            }
            if (shell32_vfs_find(state, final_dst) >= 0) {
                sh_vfs_delete_subtree(state, final_dst);
            }
            sh_vfs_relocate_subtree(state, src, final_dst);
            if (allow_undo) {
                sh_record_undo(state, FO_MOVE, src, final_dst, NULL, NULL);
            }
            sh_record_notify(
                state,
                src_is_dir ? SHCNE_RENAMEFOLDER : SHCNE_RENAMEITEM,
                src,
                final_dst
            );
        }
    }

    if (want_mappings && state->mapping_count > 0u) {
        state->active_mapping_handle = state->next_mapping_handle++;
        lp_file_op->h_name_mappings = state->active_mapping_handle;
    }

    return ERROR_SUCCESS;
}
