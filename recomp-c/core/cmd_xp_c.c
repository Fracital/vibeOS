/*
 * Reference C11 decompilation of Windows XP (NT 5.1) Command Processor (CMD.EXE).
 * Binary: CMD.EXE, NT 5.1.2600 (Windows XP SP2/SP3), x86.
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 console/window constants, internal command IDs,
 *    startup switches (/C, /K, /Q, /E:ON|OFF, /V:ON|OFF, /D, /A, /U), and
 *    ERRORLEVEL / message error codes
 *  - Exact cmd.exe tokenizer (double-quote state toggle, caret ^ escape,
 *    handle-prefixed redirections 0-9, metacharacters &, &&, ||, |, (, ), <, >, >>)
 *  - %VAR% percent expansion (batch %0-%9/%*, %~fdpnx modifiers, dynamic vars
 *    %CD%, %DATE%, %TIME%, %ERRORLEVEL%, %RANDOM%, %CMDEXTVERSION%, %CMDCMDLINE%,
 *    substring %VAR:~s,l%, search/replace %VAR:a=b% and %VAR:*a=b%) and
 *    !VAR! delayed expansion
 *  - Recursive-descent AST parser matching NT cparse.c precedence:
 *    S0 (&) -> S1 (||) -> S2 (&&) -> S3 (|) -> S4 ((S0) / IF / FOR / REM / cmd)
 *  - Batch control flow: IF [NOT] [/I] (ERRORLEVEL, EXIST, DEFINED, ==,
 *    EQU/NEQ/LSS/LEQ/GTR/GEQ) with ELSE, FOR (plain, /L, /D, /F with
 *    delims/tokens/skip/eol/usebackq), GOTO (:label and :EOF), CALL (:label
 *    and command), SHIFT [/n], SETLOCAL/ENDLOCAL scope stack
 *  - Built-in commands: ECHO, SET (including full 32-bit SET /A evaluator),
 *    CD/CHDIR, PUSHD/POPD, DIR, TYPE, COPY, DEL/ERASE, REN/RENAME, MOVE,
 *    MD/MKDIR, RD/RMDIR, CLS, VER, TITLE, COLOR, PROMPT ($P$G etc.), PATH,
 *    EXIT [/B], REM, VERIFY, CHCP, VOL, DATE, TIME, ASSOC, FTYPE, PAUSE
 *  - In-memory virtual filesystem for deterministic redirection and file ops
 */

#include <ctype.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* PE metadata and default strings                                           */
/* ------------------------------------------------------------------------- */

#define CMD_PE_FILE_NAME         "CMD.EXE"
#define CMD_PE_VERSION_STR       "Microsoft Windows XP [Version 5.1.2600]"
#define CMD_COPYRIGHT_STR        "(C) Copyright 1985-2001 Microsoft Corp."
#define CMD_DEFAULT_PROMPT       "$P$G"
#define CMD_DEFAULT_COMSPEC      "C:\\WINDOWS\\system32\\cmd.exe"
#define CMD_DEFAULT_CWD          "C:\\Documents and Settings\\User"
#define CMD_DEFAULT_TITLE        "C:\\WINDOWS\\system32\\cmd.exe"
#define CMD_DEFAULT_DATE         "Mon 10/25/2001"
#define CMD_DEFAULT_TIME         "12:00:00.00"
#define CMD_DEFAULT_VOL_LABEL    "SYSTEM"
#define CMD_DEFAULT_VOL_SERIAL   "5100-2600"
#define CMD_EXT_VERSION          2u
#define CMD_DEFAULT_CODEPAGE     437u

/* ------------------------------------------------------------------------- */
/* Win32 message, console control, and attribute constants                   */
/* ------------------------------------------------------------------------- */

#define WM_CREATE                0x0001u
#define WM_DESTROY               0x0002u
#define WM_CLOSE                 0x0010u
#define WM_KEYDOWN               0x0100u
#define WM_CHAR                  0x0102u
#define WM_COMMAND               0x0111u
#define WM_USER                  0x0400u

#define VK_BACK                  0x08u
#define VK_TAB                   0x09u
#define VK_RETURN                0x0Du
#define VK_ESCAPE                0x1Bu

#define CTRL_C_EVENT             0u
#define CTRL_BREAK_EVENT         1u
#define CTRL_CLOSE_EVENT         2u
#define CTRL_LOGOFF_EVENT        5u
#define CTRL_SHUTDOWN_EVENT      6u

#define ENABLE_PROCESSED_INPUT   0x0001u
#define ENABLE_LINE_INPUT        0x0002u
#define ENABLE_ECHO_INPUT        0x0004u
#define ENABLE_WINDOW_INPUT      0x0008u
#define ENABLE_MOUSE_INPUT       0x0010u
#define ENABLE_PROCESSED_OUTPUT  0x0001u
#define ENABLE_WRAP_AT_EOL       0x0002u

#define STD_INPUT_HANDLE         0xFFFFFFF6u
#define STD_OUTPUT_HANDLE        0xFFFFFFF5u
#define STD_ERROR_HANDLE         0xFFFFFFF4u

#define FOREGROUND_BLUE          0x0001u
#define FOREGROUND_GREEN         0x0002u
#define FOREGROUND_RED           0x0004u
#define FOREGROUND_INTENSITY     0x0008u
#define BACKGROUND_BLUE          0x0010u
#define BACKGROUND_GREEN         0x0020u
#define BACKGROUND_RED           0x0040u
#define BACKGROUND_INTENSITY     0x0080u
#define CMD_DEFAULT_COLOR        0x0007u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 CMD.EXE internal command IDs                             */
/* ------------------------------------------------------------------------- */

#define ID_CMD_UNKNOWN           0u
#define ID_CMD_ECHO              1u
#define ID_CMD_SET               2u
#define ID_CMD_SETLOCAL          3u
#define ID_CMD_ENDLOCAL          4u
#define ID_CMD_IF                5u
#define ID_CMD_FOR               6u
#define ID_CMD_GOTO              7u
#define ID_CMD_CALL              8u
#define ID_CMD_SHIFT             9u
#define ID_CMD_REM               10u
#define ID_CMD_CD                11u
#define ID_CMD_DIR               12u
#define ID_CMD_TYPE              13u
#define ID_CMD_COPY              14u
#define ID_CMD_DEL               15u
#define ID_CMD_REN               16u
#define ID_CMD_MD                17u
#define ID_CMD_RD                18u
#define ID_CMD_CLS               19u
#define ID_CMD_VER               20u
#define ID_CMD_TITLE             21u
#define ID_CMD_COLOR             22u
#define ID_CMD_PROMPT            23u
#define ID_CMD_PATH              24u
#define ID_CMD_PUSHD             25u
#define ID_CMD_POPD              26u
#define ID_CMD_EXIT              27u
#define ID_CMD_PAUSE             28u
#define ID_CMD_ASSOC             29u
#define ID_CMD_FTYPE             30u
#define ID_CMD_DATE              31u
#define ID_CMD_TIME              32u
#define ID_CMD_VOL               33u
#define ID_CMD_VERIFY            34u
#define ID_CMD_CHCP              35u
#define ID_CMD_MOVE              36u

/* ------------------------------------------------------------------------- */
/* Startup switch flags and NT 5.1 error codes                               */
/* ------------------------------------------------------------------------- */

#define CMD_OPT_CARRY_OUT_TERM   0x0001u /* /C */
#define CMD_OPT_CARRY_OUT_KEEP   0x0002u /* /K */
#define CMD_OPT_QUIET            0x0004u /* /Q */
#define CMD_OPT_EXTENSIONS       0x0008u /* /E:ON (default) */
#define CMD_OPT_DELAYED_EXP      0x0010u /* /V:ON */
#define CMD_OPT_DISABLE_AUTORUN  0x0020u /* /D */
#define CMD_OPT_UNICODE_OUT      0x0040u /* /U */

#define CMD_ERR_SUCCESS          0
#define CMD_ERR_GENERAL          1
#define CMD_ERR_FILE_NOT_FOUND   2
#define CMD_ERR_PATH_NOT_FOUND   3
#define CMD_ERR_NOT_RECOGNIZED   9009
#define CMD_ERR_SET_A_DIV_ZERO   1073750988 /* NT 5.1 MSG_SET_A_DIVIDE_BY_ZERO */
#define CMD_ERR_SET_A_SYNTAX     1073750992 /* NT 5.1 MSG_SET_A_INVALID_NUMBER */

/* ------------------------------------------------------------------------- */
/* Fixed buffer capacities                                                   */
/* ------------------------------------------------------------------------- */

#define CMD_MAX_LINE             2048u
#define CMD_MAX_TEXT             4096u
#define CMD_MAX_PATH             260u
#define CMD_MAX_NAME             128u
#define CMD_MAX_VAL              512u
#define CMD_MAX_TOKENS           256u
#define CMD_MAX_NODES            128u
#define CMD_MAX_REDIRS           8u
#define CMD_MAX_ARGS             32u
#define CMD_MAX_ENV              64u
#define CMD_MAX_LOCAL_DEPTH      16u
#define CMD_MAX_DIR_STACK        16u
#define CMD_MAX_VFS_ENTRIES      64u
#define CMD_MAX_FILE_DATA        2048u
#define CMD_MAX_BATCH_LINES      128u
#define CMD_MAX_CALL_DEPTH       16u
#define CMD_MAX_FOR_VARS         26u
#define CMD_MAX_ASSOC            16u
#define CMD_MAX_OUTPUT           8192u
#define CMD_MAX_BATCH_STEPS      10000u

/* ------------------------------------------------------------------------- */
/* Tokenizer types                                                           */
/* ------------------------------------------------------------------------- */

typedef enum {
    CMD_TOK_EOL = 0,
    CMD_TOK_WORD,
    CMD_TOK_PIPE,          /* | */
    CMD_TOK_AND,           /* && */
    CMD_TOK_OR,            /* || */
    CMD_TOK_AMP,           /* & */
    CMD_TOK_LPAREN,        /* ( */
    CMD_TOK_RPAREN,        /* ) */
    CMD_TOK_REDIR_IN,      /* < */
    CMD_TOK_REDIR_OUT,     /* > */
    CMD_TOK_REDIR_APPEND,  /* >> */
    CMD_TOK_REDIR_DUP_OUT, /* >& */
    CMD_TOK_REDIR_DUP_IN,  /* <& */
    CMD_TOK_AT             /* @ */
} CmdTokenKind;

typedef struct {
    CmdTokenKind kind;
    char         text[CMD_MAX_VAL];
    int32_t      redir_fd; /* -1 if default, else 0..9 */
    uint32_t     src_pos;
    uint32_t     src_end;
} CmdToken;

typedef struct {
    CmdToken items[CMD_MAX_TOKENS];
    uint32_t count;
} CmdTokenList;

/* ------------------------------------------------------------------------- */
/* AST node types (matching NT cparse.c)                                     */
/* ------------------------------------------------------------------------- */

typedef enum {
    CMD_REDIR_IN = 0,
    CMD_REDIR_OUT,
    CMD_REDIR_APPEND,
    CMD_REDIR_DUP_OUT,
    CMD_REDIR_DUP_IN
} CmdRedirKind;

typedef struct {
    CmdRedirKind kind;
    int32_t      src_fd;
    int32_t      dst_fd;
    char         target[CMD_MAX_PATH];
} CmdRedir;

typedef enum {
    CMD_NODE_SIMPLE = 0,
    CMD_NODE_SEQ,       /* lhs & rhs */
    CMD_NODE_OR,        /* lhs || rhs */
    CMD_NODE_AND,       /* lhs && rhs */
    CMD_NODE_PIPE,      /* lhs | rhs */
    CMD_NODE_PAREN,     /* ( child ) */
    CMD_NODE_IF,
    CMD_NODE_FOR,
    CMD_NODE_REM
} CmdNodeKind;

typedef enum {
    CMD_IF_ERRORLEVEL = 0,
    CMD_IF_EXIST,
    CMD_IF_DEFINED,
    CMD_IF_EQ_EQ,
    CMD_IF_EQU,
    CMD_IF_NEQ,
    CMD_IF_LSS,
    CMD_IF_LEQ,
    CMD_IF_GTR,
    CMD_IF_GEQ
} CmdIfCondKind;

typedef enum {
    CMD_FOR_PLAIN = 0,
    CMD_FOR_RANGE, /* /L */
    CMD_FOR_DIR,   /* /D */
    CMD_FOR_FILE   /* /F */
} CmdForMode;

typedef struct {
    CmdNodeKind   kind;
    bool          suppress_echo;
    int32_t       left;
    int32_t       right;
    int32_t       else_branch;
    CmdRedir      redirs[CMD_MAX_REDIRS];
    uint32_t      redir_count;

    /* Simple command payload */
    char          cmd_name[CMD_MAX_NAME];
    char          raw_args[CMD_MAX_LINE];
    char          args[CMD_MAX_ARGS][CMD_MAX_VAL];
    uint32_t      arg_count;

    /* IF payload */
    CmdIfCondKind if_cond;
    bool          if_not;
    bool          if_ignore_case;
    char          if_lhs[CMD_MAX_VAL];
    char          if_rhs[CMD_MAX_VAL];

    /* FOR payload */
    CmdForMode    for_mode;
    char          for_var;
    char          for_opts[CMD_MAX_VAL];
    char          for_set[CMD_MAX_LINE];
} CmdNode;

typedef struct {
    CmdNode  nodes[CMD_MAX_NODES];
    uint32_t count;
    int32_t  root;
    bool     has_error;
    char     error_msg[CMD_MAX_VAL];
} CmdAst;

/* ------------------------------------------------------------------------- */
/* Environment, SETLOCAL stack, VFS, batch frame, and shell state            */
/* ------------------------------------------------------------------------- */

typedef struct {
    char name[CMD_MAX_NAME];
    char value[CMD_MAX_VAL];
} CmdEnvVar;

typedef struct {
    CmdEnvVar vars[CMD_MAX_ENV];
    uint32_t  count;
    char      cwd[CMD_MAX_PATH];
    bool      extensions;
    bool      delayed_expansion;
} CmdLocalFrame;

typedef struct {
    char     path[CMD_MAX_PATH];
    bool     is_dir;
    char     data[CMD_MAX_FILE_DATA];
    uint32_t size;
    char     timestamp[32];
} CmdVfsEntry;

typedef struct {
    char     args[10][CMD_MAX_VAL];
    char     all_args[CMD_MAX_LINE];
    uint32_t return_line;
    bool     active;
} CmdCallFrame;

typedef struct {
    char var_char;
    char value[CMD_MAX_VAL];
    bool active;
} CmdForBinding;

typedef struct {
    char key[CMD_MAX_NAME];
    char value[CMD_MAX_VAL];
} CmdAssocEntry;

typedef struct {
    /* Core shell options and status */
    uint32_t      options;
    bool          echo_on;
    bool          extensions;
    bool          delayed_expansion;
    bool          verify_on;
    bool          in_batch;
    bool          exit_requested;
    bool          exit_batch_only;
    bool          ctrl_c_pending;
    int32_t       errorlevel;
    int32_t       exit_code;
    uint32_t      codepage;
    uint16_t      color_attr;
    uint16_t      default_color;
    uint32_t      cls_count;
    uint32_t      rng_seed;

    /* Strings */
    char          cwd[CMD_MAX_PATH];
    char          prompt[CMD_MAX_VAL];
    char          title[CMD_MAX_VAL];
    char          cmdline[CMD_MAX_LINE];
    char          current_date[32];
    char          current_time[32];
    char          vol_label[32];
    char          vol_serial[16];

    /* Environment and SETLOCAL stack */
    CmdEnvVar     env[CMD_MAX_ENV];
    uint32_t      env_count;
    CmdLocalFrame local_stack[CMD_MAX_LOCAL_DEPTH];
    uint32_t      local_depth;

    /* PUSHD/POPD stack */
    char          dir_stack[CMD_MAX_DIR_STACK][CMD_MAX_PATH];
    uint32_t      dir_stack_depth;

    /* File associations */
    CmdAssocEntry assocs[CMD_MAX_ASSOC];
    uint32_t      assoc_count;
    CmdAssocEntry ftypes[CMD_MAX_ASSOC];
    uint32_t      ftype_count;

    /* Virtual filesystem */
    CmdVfsEntry   vfs[CMD_MAX_VFS_ENTRIES];
    uint32_t      vfs_count;

    /* Batch execution state */
    char          batch_args[10][CMD_MAX_VAL];
    char          batch_all_args[CMD_MAX_LINE];
    CmdCallFrame  call_stack[CMD_MAX_CALL_DEPTH];
    uint32_t      call_depth;
    bool          goto_pending;
    bool          goto_eof;
    char          goto_label[CMD_MAX_NAME];

    /* Active FOR loop variable bindings */
    CmdForBinding for_vars[CMD_MAX_FOR_VARS];
    uint32_t      for_var_count;

    /* Console I/O buffers */
    char          stdout_buf[CMD_MAX_OUTPUT];
    uint32_t      stdout_len;
    char          stderr_buf[CMD_MAX_OUTPUT];
    uint32_t      stderr_len;
    char          stdin_buf[CMD_MAX_FILE_DATA];
    uint32_t      stdin_len;
    char          input_line[CMD_MAX_LINE];
    uint32_t      input_len;
} CmdState;

/* ------------------------------------------------------------------------- */
/* String helpers                                                            */
/* ------------------------------------------------------------------------- */

static void cmd_copy_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0) {
        return;
    }
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t i = 0;
    while (i + 1 < dst_cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static void cmd_append_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0 || !src) {
        return;
    }
    size_t len = strlen(dst);
    size_t i = 0;
    while (len + 1 < dst_cap && src[i] != '\0') {
        dst[len++] = src[i++];
    }
    dst[len] = '\0';
}

static void cmd_append_char(char *dst, size_t dst_cap, char c) {
    if (dst_cap == 0) {
        return;
    }
    size_t len = strlen(dst);
    if (len + 1 < dst_cap) {
        dst[len] = c;
        dst[len + 1] = '\0';
    }
}

static int cmd_stricmp(const char *a, const char *b) {
    while (*a && *b) {
        int ca = tolower((unsigned char)*a);
        int cb = tolower((unsigned char)*b);
        if (ca != cb) {
            return ca - cb;
        }
        a++;
        b++;
    }
    return tolower((unsigned char)*a) - tolower((unsigned char)*b);
}

static int cmd_strnicmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        int ca = tolower((unsigned char)a[i]);
        int cb = tolower((unsigned char)b[i]);
        if (ca != cb || ca == 0) {
            return ca - cb;
        }
    }
    return 0;
}

static const char *cmd_trim_left(const char *s) {
    while (*s == ' ' || *s == '\t') {
        s++;
    }
    return s;
}

static void cmd_trim_right(char *s) {
    size_t len = strlen(s);
    while (len > 0 && (s[len - 1] == ' ' || s[len - 1] == '\t' ||
                       s[len - 1] == '\r' || s[len - 1] == '\n')) {
        s[--len] = '\0';
    }
}

static void cmd_strip_outer_quotes(char *s) {
    size_t len = strlen(s);
    if (len >= 2 && s[0] == '"' && s[len - 1] == '"') {
        memmove(s, s + 1, len - 2);
        s[len - 2] = '\0';
    }
}

/* ------------------------------------------------------------------------- */
/* Output helpers                                                            */
/* ------------------------------------------------------------------------- */

static void cmd_write_stdout(CmdState *st, const char *s) {
    if (!s) {
        return;
    }
    size_t i = 0;
    while (s[i] != '\0' && st->stdout_len + 1 < CMD_MAX_OUTPUT) {
        st->stdout_buf[st->stdout_len++] = s[i++];
    }
    st->stdout_buf[st->stdout_len] = '\0';
}

static void cmd_write_stderr(CmdState *st, const char *s) {
    if (!s) {
        return;
    }
    size_t i = 0;
    while (s[i] != '\0' && st->stderr_len + 1 < CMD_MAX_OUTPUT) {
        st->stderr_buf[st->stderr_len++] = s[i++];
    }
    st->stderr_buf[st->stderr_len] = '\0';
}

static void cmd_clear_outputs(CmdState *st) {
    st->stdout_len = 0;
    st->stdout_buf[0] = '\0';
    st->stderr_len = 0;
    st->stderr_buf[0] = '\0';
}

/* ------------------------------------------------------------------------- */
/* Environment management                                                    */
/* ------------------------------------------------------------------------- */

static int32_t cmd_env_find(const CmdState *st, const char *name) {
    for (uint32_t i = 0; i < st->env_count; i++) {
        if (cmd_stricmp(st->env[i].name, name) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

static bool cmd_env_set(CmdState *st, const char *name, const char *value) {
    if (!name || name[0] == '\0') {
        return false;
    }
    int32_t idx = cmd_env_find(st, name);
    if (!value || value[0] == '\0') {
        if (idx >= 0) {
            for (uint32_t i = (uint32_t)idx; i + 1 < st->env_count; i++) {
                st->env[i] = st->env[i + 1];
            }
            st->env_count--;
        }
        return true;
    }
    if (idx >= 0) {
        cmd_copy_str(st->env[idx].value, CMD_MAX_VAL, value);
        return true;
    }
    if (st->env_count >= CMD_MAX_ENV) {
        return false;
    }
    cmd_copy_str(st->env[st->env_count].name, CMD_MAX_NAME, name);
    cmd_copy_str(st->env[st->env_count].value, CMD_MAX_VAL, value);
    st->env_count++;
    return true;
}

static uint32_t cmd_next_random(CmdState *st) {
    /* NT 5.1 MSVCRT LCG: seed = seed * 214013 + 2531011; (seed >> 16) & 0x7FFF */
    st->rng_seed = st->rng_seed * 214013u + 2531011u;
    return (st->rng_seed >> 16) & 0x7FFFu;
}

static bool cmd_env_get_dynamic(CmdState *st, const char *name,
                                char *out, size_t out_cap) {
    int32_t idx = cmd_env_find(st, name);
    if (idx >= 0) {
        cmd_copy_str(out, out_cap, st->env[idx].value);
        return true;
    }
    if (!st->extensions) {
        return false;
    }
    if (cmd_stricmp(name, "CD") == 0) {
        cmd_copy_str(out, out_cap, st->cwd);
        return true;
    }
    if (cmd_stricmp(name, "DATE") == 0) {
        cmd_copy_str(out, out_cap, st->current_date);
        return true;
    }
    if (cmd_stricmp(name, "TIME") == 0) {
        cmd_copy_str(out, out_cap, st->current_time);
        return true;
    }
    if (cmd_stricmp(name, "ERRORLEVEL") == 0) {
        snprintf(out, out_cap, "%d", st->errorlevel);
        return true;
    }
    if (cmd_stricmp(name, "RANDOM") == 0) {
        snprintf(out, out_cap, "%u", cmd_next_random(st));
        return true;
    }
    if (cmd_stricmp(name, "CMDEXTVERSION") == 0) {
        snprintf(out, out_cap, "%u", CMD_EXT_VERSION);
        return true;
    }
    if (cmd_stricmp(name, "CMDCMDLINE") == 0) {
        cmd_copy_str(out, out_cap, st->cmdline);
        return true;
    }
    return false;
}

/* ------------------------------------------------------------------------- */
/* Path normalization and virtual filesystem                                 */
/* ------------------------------------------------------------------------- */

static void cmd_normalize_path(const char *cwd, const char *input,
                               char *out, size_t out_cap) {
    char raw[CMD_MAX_PATH];
    raw[0] = '\0';

    char clean[CMD_MAX_PATH];
    cmd_copy_str(clean, sizeof(clean), input ? input : "");
    cmd_strip_outer_quotes(clean);

    for (size_t i = 0; clean[i] != '\0'; i++) {
        if (clean[i] == '/') {
            clean[i] = '\\';
        }
    }

    if (isalpha((unsigned char)clean[0]) && clean[1] == ':') {
        if (clean[2] == '\\') {
            cmd_copy_str(raw, sizeof(raw), clean);
            raw[0] = (char)toupper((unsigned char)raw[0]);
        } else {
            /* Drive-relative path: prepend drive root or cwd if same drive */
            if (toupper((unsigned char)clean[0]) == toupper((unsigned char)cwd[0])) {
                cmd_copy_str(raw, sizeof(raw), cwd);
                if (clean[2] != '\0') {
                    size_t rlen = strlen(raw);
                    if (rlen > 0 && raw[rlen - 1] != '\\') {
                        cmd_append_char(raw, sizeof(raw), '\\');
                    }
                    cmd_append_str(raw, sizeof(raw), clean + 2);
                }
            } else {
                raw[0] = (char)toupper((unsigned char)clean[0]);
                raw[1] = ':';
                raw[2] = '\\';
                raw[3] = '\0';
                cmd_append_str(raw, sizeof(raw), clean + 2);
            }
        }
    } else if (clean[0] == '\\') {
        raw[0] = (char)toupper((unsigned char)cwd[0]);
        raw[1] = ':';
        raw[2] = '\0';
        cmd_append_str(raw, sizeof(raw), clean);
    } else {
        cmd_copy_str(raw, sizeof(raw), cwd);
        if (clean[0] != '\0') {
            size_t rlen = strlen(raw);
            if (rlen > 0 && raw[rlen - 1] != '\\') {
                cmd_append_char(raw, sizeof(raw), '\\');
            }
            cmd_append_str(raw, sizeof(raw), clean);
        }
    }

    /* Resolve '.' and '..' components */
    char drive = raw[0] ? (char)toupper((unsigned char)raw[0]) : 'C';
    const char *p = raw;
    if (isalpha((unsigned char)p[0]) && p[1] == ':') {
        p += 2;
    }
    while (*p == '\\') {
        p++;
    }

    char segs[32][CMD_MAX_NAME];
    uint32_t seg_count = 0;

    while (*p != '\0') {
        const char *start = p;
        while (*p != '\0' && *p != '\\') {
            p++;
        }
        size_t slen = (size_t)(p - start);
        if (slen == 1 && start[0] == '.') {
            /* skip */
        } else if (slen == 2 && start[0] == '.' && start[1] == '.') {
            if (seg_count > 0) {
                seg_count--;
            }
        } else if (slen > 0 && seg_count < 32) {
            size_t copy_n = slen < (CMD_MAX_NAME - 1) ? slen : (CMD_MAX_NAME - 1);
            memcpy(segs[seg_count], start, copy_n);
            segs[seg_count][copy_n] = '\0';
            seg_count++;
        }
        while (*p == '\\') {
            p++;
        }
    }

    out[0] = '\0';
    cmd_append_char(out, out_cap, drive);
    cmd_append_char(out, out_cap, ':');
    if (seg_count == 0) {
        cmd_append_char(out, out_cap, '\\');
        return;
    }
    for (uint32_t i = 0; i < seg_count; i++) {
        cmd_append_char(out, out_cap, '\\');
        cmd_append_str(out, out_cap, segs[i]);
    }
}

static bool cmd_wildcard_match(const char *pattern, const char *text) {
    const char *p = pattern;
    const char *t = text;
    const char *star_p = NULL;
    const char *star_t = NULL;

    while (*t != '\0') {
        if (*p == '*') {
            star_p = p++;
            star_t = t;
        } else if (*p == '?' || tolower((unsigned char)*p) == tolower((unsigned char)*t)) {
            p++;
            t++;
        } else if (star_p) {
            p = star_p + 1;
            t = ++star_t;
        } else {
            return false;
        }
    }
    while (*p == '*') {
        p++;
    }
    return *p == '\0';
}

static int32_t cmd_vfs_find(const CmdState *st, const char *full_path) {
    for (uint32_t i = 0; i < st->vfs_count; i++) {
        if (cmd_stricmp(st->vfs[i].path, full_path) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

static bool cmd_vfs_mkdir(CmdState *st, const char *full_path) {
    if (cmd_vfs_find(st, full_path) >= 0) {
        return true;
    }
    if (st->vfs_count >= CMD_MAX_VFS_ENTRIES) {
        return false;
    }
    CmdVfsEntry *e = &st->vfs[st->vfs_count++];
    cmd_copy_str(e->path, CMD_MAX_PATH, full_path);
    e->is_dir = true;
    e->data[0] = '\0';
    e->size = 0;
    cmd_copy_str(e->timestamp, sizeof(e->timestamp), "10/25/2001  12:00 PM");
    return true;
}

static bool cmd_vfs_write_file(CmdState *st, const char *full_path,
                               const char *data, bool append) {
    int32_t idx = cmd_vfs_find(st, full_path);
    CmdVfsEntry *e = NULL;
    if (idx >= 0) {
        if (st->vfs[idx].is_dir) {
            return false;
        }
        e = &st->vfs[idx];
    } else {
        if (st->vfs_count >= CMD_MAX_VFS_ENTRIES) {
            return false;
        }
        e = &st->vfs[st->vfs_count++];
        cmd_copy_str(e->path, CMD_MAX_PATH, full_path);
        e->is_dir = false;
        e->data[0] = '\0';
        e->size = 0;
        cmd_copy_str(e->timestamp, sizeof(e->timestamp), "10/25/2001  12:00 PM");
    }
    if (!append) {
        e->data[0] = '\0';
        e->size = 0;
    }
    if (data) {
        cmd_append_str(e->data, CMD_MAX_FILE_DATA, data);
        e->size = (uint32_t)strlen(e->data);
    }
    return true;
}

static bool cmd_vfs_delete(CmdState *st, const char *full_path) {
    int32_t idx = cmd_vfs_find(st, full_path);
    if (idx < 0) {
        return false;
    }
    for (uint32_t i = (uint32_t)idx; i + 1 < st->vfs_count; i++) {
        st->vfs[i] = st->vfs[i + 1];
    }
    st->vfs_count--;
    return true;
}

static const char *cmd_path_basename(const char *path) {
    const char *slash = strrchr(path, '\\');
    return slash ? (slash + 1) : path;
}

static void cmd_path_dirname(const char *path, char *out, size_t out_cap) {
    const char *slash = strrchr(path, '\\');
    if (!slash) {
        out[0] = '\0';
        return;
    }
    size_t len = (size_t)(slash - path);
    if (len == 2 && path[1] == ':') {
        len = 3; /* keep C:\ */
    }
    if (len >= out_cap) {
        len = out_cap - 1;
    }
    memcpy(out, path, len);
    out[len] = '\0';
}

/* ------------------------------------------------------------------------- */
/* Shell initialization and startup switch parsing                           */
/* ------------------------------------------------------------------------- */

void cmd_init(CmdState *st) {
    memset(st, 0, sizeof(*st));
    st->options = CMD_OPT_EXTENSIONS;
    st->echo_on = true;
    st->extensions = true;
    st->delayed_expansion = false;
    st->verify_on = false;
    st->codepage = CMD_DEFAULT_CODEPAGE;
    st->color_attr = CMD_DEFAULT_COLOR;
    st->default_color = CMD_DEFAULT_COLOR;
    st->rng_seed = 0x512600u;

    cmd_copy_str(st->cwd, sizeof(st->cwd), CMD_DEFAULT_CWD);
    cmd_copy_str(st->prompt, sizeof(st->prompt), CMD_DEFAULT_PROMPT);
    cmd_copy_str(st->title, sizeof(st->title), CMD_DEFAULT_TITLE);
    cmd_copy_str(st->cmdline, sizeof(st->cmdline), CMD_DEFAULT_COMSPEC);
    cmd_copy_str(st->current_date, sizeof(st->current_date), CMD_DEFAULT_DATE);
    cmd_copy_str(st->current_time, sizeof(st->current_time), CMD_DEFAULT_TIME);
    cmd_copy_str(st->vol_label, sizeof(st->vol_label), CMD_DEFAULT_VOL_LABEL);
    cmd_copy_str(st->vol_serial, sizeof(st->vol_serial), CMD_DEFAULT_VOL_SERIAL);

    /* Default NT 5.1 environment variables */
    cmd_env_set(st, "COMSPEC", CMD_DEFAULT_COMSPEC);
    cmd_env_set(st, "OS", "Windows_NT");
    cmd_env_set(st, "PATH", "C:\\WINDOWS\\system32;C:\\WINDOWS");
    cmd_env_set(st, "PATHEXT", ".COM;.EXE;.BAT;.CMD;.VBS;.JS");
    cmd_env_set(st, "PROMPT", CMD_DEFAULT_PROMPT);
    cmd_env_set(st, "SYSTEMROOT", "C:\\WINDOWS");
    cmd_env_set(st, "WINDIR", "C:\\WINDOWS");
    cmd_env_set(st, "HOMEDRIVE", "C:");
    cmd_env_set(st, "HOMEPATH", "\\Documents and Settings\\User");
    cmd_env_set(st, "USERNAME", "User");

    /* Default VFS directories */
    cmd_vfs_mkdir(st, "C:\\");
    cmd_vfs_mkdir(st, "C:\\WINDOWS");
    cmd_vfs_mkdir(st, "C:\\WINDOWS\\system32");
    cmd_vfs_mkdir(st, "C:\\Documents and Settings");
    cmd_vfs_mkdir(st, "C:\\Documents and Settings\\User");
}

void cmd_parse_switches(CmdState *st, const char *switches,
                        char *out_command, size_t out_cap) {
    if (out_command && out_cap > 0) {
        out_command[0] = '\0';
    }
    if (!switches) {
        return;
    }
    const char *p = cmd_trim_left(switches);
    while (*p == '/') {
        p++;
        char sw = (char)toupper((unsigned char)*p);
        if (sw == '\0') {
            break;
        }
        p++;
        if (sw == 'C') {
            st->options |= CMD_OPT_CARRY_OUT_TERM;
            p = cmd_trim_left(p);
            if (out_command && out_cap > 0) {
                cmd_copy_str(out_command, out_cap, p);
            }
            return;
        }
        if (sw == 'K') {
            st->options |= CMD_OPT_CARRY_OUT_KEEP;
            p = cmd_trim_left(p);
            if (out_command && out_cap > 0) {
                cmd_copy_str(out_command, out_cap, p);
            }
            return;
        }
        if (sw == 'Q') {
            st->options |= CMD_OPT_QUIET;
            st->echo_on = false;
        } else if (sw == 'D') {
            st->options |= CMD_OPT_DISABLE_AUTORUN;
        } else if (sw == 'U') {
            st->options |= CMD_OPT_UNICODE_OUT;
        } else if (sw == 'A') {
            st->options &= ~CMD_OPT_UNICODE_OUT;
        } else if (sw == 'E' && *p == ':') {
            p++;
            if (cmd_strnicmp(p, "ON", 2) == 0) {
                st->extensions = true;
                st->options |= CMD_OPT_EXTENSIONS;
                p += 2;
            } else if (cmd_strnicmp(p, "OFF", 3) == 0) {
                st->extensions = false;
                st->options &= ~CMD_OPT_EXTENSIONS;
                p += 3;
            }
        } else if (sw == 'V' && *p == ':') {
            p++;
            if (cmd_strnicmp(p, "ON", 2) == 0) {
                st->delayed_expansion = true;
                st->options |= CMD_OPT_DELAYED_EXP;
                p += 2;
            } else if (cmd_strnicmp(p, "OFF", 3) == 0) {
                st->delayed_expansion = false;
                st->options &= ~CMD_OPT_DELAYED_EXP;
                p += 3;
            }
        }
        p = cmd_trim_left(p);
    }
}

/* ------------------------------------------------------------------------- */
/* Internal command ID lookup                                                */
/* ------------------------------------------------------------------------- */

uint32_t cmd_lookup_builtin(const char *name) {
    if (!name || name[0] == '\0') {
        return ID_CMD_UNKNOWN;
    }
    if (cmd_stricmp(name, "ECHO") == 0)     return ID_CMD_ECHO;
    if (cmd_stricmp(name, "SET") == 0)      return ID_CMD_SET;
    if (cmd_stricmp(name, "SETLOCAL") == 0) return ID_CMD_SETLOCAL;
    if (cmd_stricmp(name, "ENDLOCAL") == 0) return ID_CMD_ENDLOCAL;
    if (cmd_stricmp(name, "IF") == 0)       return ID_CMD_IF;
    if (cmd_stricmp(name, "FOR") == 0)      return ID_CMD_FOR;
    if (cmd_stricmp(name, "GOTO") == 0)     return ID_CMD_GOTO;
    if (cmd_stricmp(name, "CALL") == 0)     return ID_CMD_CALL;
    if (cmd_stricmp(name, "SHIFT") == 0)    return ID_CMD_SHIFT;
    if (cmd_stricmp(name, "REM") == 0)      return ID_CMD_REM;
    if (cmd_stricmp(name, "CD") == 0 || cmd_stricmp(name, "CHDIR") == 0) return ID_CMD_CD;
    if (cmd_stricmp(name, "DIR") == 0)      return ID_CMD_DIR;
    if (cmd_stricmp(name, "TYPE") == 0)     return ID_CMD_TYPE;
    if (cmd_stricmp(name, "COPY") == 0)     return ID_CMD_COPY;
    if (cmd_stricmp(name, "DEL") == 0 || cmd_stricmp(name, "ERASE") == 0) return ID_CMD_DEL;
    if (cmd_stricmp(name, "REN") == 0 || cmd_stricmp(name, "RENAME") == 0) return ID_CMD_REN;
    if (cmd_stricmp(name, "MOVE") == 0)     return ID_CMD_MOVE;
    if (cmd_stricmp(name, "MD") == 0 || cmd_stricmp(name, "MKDIR") == 0) return ID_CMD_MD;
    if (cmd_stricmp(name, "RD") == 0 || cmd_stricmp(name, "RMDIR") == 0) return ID_CMD_RD;
    if (cmd_stricmp(name, "CLS") == 0)      return ID_CMD_CLS;
    if (cmd_stricmp(name, "VER") == 0)      return ID_CMD_VER;
    if (cmd_stricmp(name, "TITLE") == 0)    return ID_CMD_TITLE;
    if (cmd_stricmp(name, "COLOR") == 0)    return ID_CMD_COLOR;
    if (cmd_stricmp(name, "PROMPT") == 0)   return ID_CMD_PROMPT;
    if (cmd_stricmp(name, "PATH") == 0)     return ID_CMD_PATH;
    if (cmd_stricmp(name, "PUSHD") == 0)    return ID_CMD_PUSHD;
    if (cmd_stricmp(name, "POPD") == 0)     return ID_CMD_POPD;
    if (cmd_stricmp(name, "EXIT") == 0)     return ID_CMD_EXIT;
    if (cmd_stricmp(name, "PAUSE") == 0)    return ID_CMD_PAUSE;
    if (cmd_stricmp(name, "ASSOC") == 0)    return ID_CMD_ASSOC;
    if (cmd_stricmp(name, "FTYPE") == 0)    return ID_CMD_FTYPE;
    if (cmd_stricmp(name, "DATE") == 0)     return ID_CMD_DATE;
    if (cmd_stricmp(name, "TIME") == 0)     return ID_CMD_TIME;
    if (cmd_stricmp(name, "VOL") == 0)      return ID_CMD_VOL;
    if (cmd_stricmp(name, "VERIFY") == 0)   return ID_CMD_VERIFY;
    if (cmd_stricmp(name, "CHCP") == 0)     return ID_CMD_CHCP;
    return ID_CMD_UNKNOWN;
}

/* ------------------------------------------------------------------------- */
/* %VAR% and !VAR! variable expansion                                        */
/* ------------------------------------------------------------------------- */

static void cmd_apply_var_modifier(const char *val, const char *mod,
                                   char *out, size_t out_cap) {
    out[0] = '\0';
    size_t vlen = strlen(val);
    if (mod[0] == '~') {
        /* Substring: ~start[,length] */
        const char *p = mod + 1;
        char *endp = NULL;
        long start = strtol(p, &endp, 10);
        if (start < 0) {
            start = (long)vlen + start;
        }
        if (start < 0) {
            start = 0;
        }
        if ((size_t)start >= vlen) {
            return;
        }
        long copy_len = (long)(vlen - (size_t)start);
        if (endp && *endp == ',') {
            long req = strtol(endp + 1, NULL, 10);
            if (req < 0) {
                copy_len = (long)vlen + req - start;
            } else if (req < copy_len) {
                copy_len = req;
            }
        }
        if (copy_len <= 0) {
            return;
        }
        size_t n = (size_t)copy_len;
        if (n >= out_cap) {
            n = out_cap - 1;
        }
        memcpy(out, val + start, n);
        out[n] = '\0';
        return;
    }

    /* Search and replace: old=new or *old=new */
    const char *eq = strchr(mod, '=');
    if (!eq) {
        cmd_copy_str(out, out_cap, val);
        return;
    }
    bool star_prefix = (mod[0] == '*');
    const char *needle_start = star_prefix ? (mod + 1) : mod;
    size_t needle_len = (size_t)(eq - needle_start);
    const char *repl = eq + 1;

    if (needle_len == 0) {
        cmd_copy_str(out, out_cap, val);
        return;
    }

    if (star_prefix) {
        /* Replace from start of val through first occurrence of needle */
        for (size_t i = 0; i + needle_len <= vlen; i++) {
            if (cmd_strnicmp(val + i, needle_start, needle_len) == 0) {
                cmd_copy_str(out, out_cap, repl);
                cmd_append_str(out, out_cap, val + i + needle_len);
                return;
            }
        }
        cmd_copy_str(out, out_cap, val);
        return;
    }

    size_t i = 0;
    while (i < vlen) {
        if (i + needle_len <= vlen &&
            cmd_strnicmp(val + i, needle_start, needle_len) == 0) {
            cmd_append_str(out, out_cap, repl);
            i += needle_len;
        } else {
            cmd_append_char(out, out_cap, val[i]);
            i++;
        }
    }
}

static void cmd_format_tilde_param(const CmdState *st, const char *raw_val,
                                   const char *mods, char *out, size_t out_cap) {
    char stripped[CMD_MAX_PATH];
    cmd_copy_str(stripped, sizeof(stripped), raw_val);
    cmd_strip_outer_quotes(stripped);

    if (mods[0] == '\0') {
        cmd_copy_str(out, out_cap, stripped);
        return;
    }

    char full[CMD_MAX_PATH];
    cmd_normalize_path(st->cwd, stripped, full, sizeof(full));

    char drive[4] = { full[0], full[1], '\0', '\0' };
    const char *base = cmd_path_basename(full);
    const char *dot = strrchr(base, '.');

    char dir_only[CMD_MAX_PATH];
    cmd_path_dirname(full, dir_only, sizeof(dir_only));
    char path_part[CMD_MAX_PATH];
    if (strlen(dir_only) >= 2 && dir_only[1] == ':') {
        cmd_copy_str(path_part, sizeof(path_part), dir_only + 2);
    } else {
        cmd_copy_str(path_part, sizeof(path_part), dir_only);
    }
    size_t plen = strlen(path_part);
    if (plen == 0 || path_part[plen - 1] != '\\') {
        cmd_append_char(path_part, sizeof(path_part), '\\');
    }

    char name_only[CMD_MAX_NAME];
    char ext_only[CMD_MAX_NAME];
    if (dot) {
        size_t nlen = (size_t)(dot - base);
        if (nlen >= sizeof(name_only)) nlen = sizeof(name_only) - 1;
        memcpy(name_only, base, nlen);
        name_only[nlen] = '\0';
        cmd_copy_str(ext_only, sizeof(ext_only), dot);
    } else {
        cmd_copy_str(name_only, sizeof(name_only), base);
        ext_only[0] = '\0';
    }

    out[0] = '\0';
    bool has_f = false, has_d = false, has_p = false, has_n = false, has_x = false;
    for (size_t i = 0; mods[i] != '\0'; i++) {
        char m = (char)tolower((unsigned char)mods[i]);
        if (m == 'f') has_f = true;
        else if (m == 'd') has_d = true;
        else if (m == 'p') has_p = true;
        else if (m == 'n') has_n = true;
        else if (m == 'x') has_x = true;
    }
    if (has_f) {
        cmd_copy_str(out, out_cap, full);
        return;
    }
    if (has_d) cmd_append_str(out, out_cap, drive);
    if (has_p) cmd_append_str(out, out_cap, path_part);
    if (has_n) cmd_append_str(out, out_cap, name_only);
    if (has_x) cmd_append_str(out, out_cap, ext_only);
}

static const char *cmd_find_for_var(const CmdState *st, char c) {
    /* Search newest binding first so nested FOR loops shadow outer ones */
    for (int32_t i = (int32_t)st->for_var_count - 1; i >= 0; i--) {
        if (st->for_vars[i].active && st->for_vars[i].var_char == c) {
            return st->for_vars[i].value;
        }
    }
    return NULL;
}

void cmd_expand_percent(CmdState *st, const char *input,
                        char *out, size_t out_cap) {
    out[0] = '\0';
    if (!input) {
        return;
    }
    size_t i = 0;
    while (input[i] != '\0') {
        if (input[i] != '%') {
            cmd_append_char(out, out_cap, input[i++]);
            continue;
        }

        /* Batch-only %% -> literal % */
        if (input[i + 1] == '%') {
            if (st->in_batch) {
                /* Check if %%x is an active FOR variable */
                char next_c = input[i + 2];
                if (next_c != '\0' && cmd_find_for_var(st, next_c) != NULL) {
                    cmd_append_str(out, out_cap, cmd_find_for_var(st, next_c));
                    i += 3;
                    continue;
                }
                cmd_append_char(out, out_cap, '%');
                i += 2;
                continue;
            }
        }

        /* Active single-% FOR variable in interactive or already-unwrapped batch */
        if (input[i + 1] != '\0' && input[i + 1] != '%') {
            if (input[i + 1] == '~') {
                /* %~fdpnxVAR for batch %0-%9 or FOR var */
                size_t j = i + 2;
                char mods[16];
                size_t mlen = 0;
                while (input[j] != '\0' && strchr("fdpnxsatzFDPNXSATZ", input[j]) != NULL &&
                       mlen + 1 < sizeof(mods)) {
                    mods[mlen++] = input[j++];
                }
                mods[mlen] = '\0';
                if (input[j] >= '0' && input[j] <= '9' && st->in_batch) {
                    char formatted[CMD_MAX_VAL];
                    cmd_format_tilde_param(st, st->batch_args[input[j] - '0'],
                                           mods, formatted, sizeof(formatted));
                    cmd_append_str(out, out_cap, formatted);
                    i = j + 1;
                    continue;
                }
                const char *fv = (input[j] != '\0') ? cmd_find_for_var(st, input[j]) : NULL;
                if (fv) {
                    char formatted[CMD_MAX_VAL];
                    cmd_format_tilde_param(st, fv, mods, formatted, sizeof(formatted));
                    cmd_append_str(out, out_cap, formatted);
                    i = j + 1;
                    continue;
                }
            } else {
                const char *fv = cmd_find_for_var(st, input[i + 1]);
                if (fv) {
                    cmd_append_str(out, out_cap, fv);
                    i += 2;
                    continue;
                }
            }
        }

        /* Batch positional parameters %0..%9 and %* */
        if (st->in_batch && input[i + 1] == '*') {
            cmd_append_str(out, out_cap, st->batch_all_args);
            i += 2;
            continue;
        }
        if (st->in_batch && input[i + 1] >= '0' && input[i + 1] <= '9') {
            cmd_append_str(out, out_cap, st->batch_args[input[i + 1] - '0']);
            i += 2;
            continue;
        }

        /* %VAR% or %VAR:mod% */
        const char *close = strchr(input + i + 1, '%');
        if (!close || close == input + i + 1) {
            cmd_append_char(out, out_cap, input[i++]);
            continue;
        }

        char expr[CMD_MAX_VAL];
        size_t elen = (size_t)(close - (input + i + 1));
        if (elen >= sizeof(expr)) {
            elen = sizeof(expr) - 1;
        }
        memcpy(expr, input + i + 1, elen);
        expr[elen] = '\0';

        char var_name[CMD_MAX_NAME];
        const char *colon = strchr(expr, ':');
        if (colon && st->extensions) {
            size_t nlen = (size_t)(colon - expr);
            if (nlen >= sizeof(var_name)) nlen = sizeof(var_name) - 1;
            memcpy(var_name, expr, nlen);
            var_name[nlen] = '\0';
        } else {
            cmd_copy_str(var_name, sizeof(var_name), expr);
            colon = NULL;
        }

        char val[CMD_MAX_VAL];
        if (cmd_env_get_dynamic(st, var_name, val, sizeof(val))) {
            if (colon) {
                char mod_out[CMD_MAX_VAL];
                cmd_apply_var_modifier(val, colon + 1, mod_out, sizeof(mod_out));
                cmd_append_str(out, out_cap, mod_out);
            } else {
                cmd_append_str(out, out_cap, val);
            }
        } else if (!st->in_batch) {
            /* Authentic cmd.exe interactive quirk: undefined %VAR% stays literal */
            cmd_append_char(out, out_cap, '%');
            cmd_append_str(out, out_cap, expr);
            cmd_append_char(out, out_cap, '%');
        }
        i = (size_t)(close - input) + 1;
    }
}

void cmd_expand_delayed(CmdState *st, const char *input,
                        char *out, size_t out_cap) {
    out[0] = '\0';
    if (!input) {
        return;
    }
    if (!st->delayed_expansion) {
        cmd_copy_str(out, out_cap, input);
        return;
    }
    size_t i = 0;
    while (input[i] != '\0') {
        if (input[i] != '!') {
            cmd_append_char(out, out_cap, input[i++]);
            continue;
        }
        const char *close = strchr(input + i + 1, '!');
        if (!close || close == input + i + 1) {
            cmd_append_char(out, out_cap, input[i++]);
            continue;
        }

        char expr[CMD_MAX_VAL];
        size_t elen = (size_t)(close - (input + i + 1));
        if (elen >= sizeof(expr)) elen = sizeof(expr) - 1;
        memcpy(expr, input + i + 1, elen);
        expr[elen] = '\0';

        char var_name[CMD_MAX_NAME];
        const char *colon = strchr(expr, ':');
        if (colon && st->extensions) {
            size_t nlen = (size_t)(colon - expr);
            if (nlen >= sizeof(var_name)) nlen = sizeof(var_name) - 1;
            memcpy(var_name, expr, nlen);
            var_name[nlen] = '\0';
        } else {
            cmd_copy_str(var_name, sizeof(var_name), expr);
            colon = NULL;
        }

        char val[CMD_MAX_VAL];
        if (cmd_env_get_dynamic(st, var_name, val, sizeof(val))) {
            if (colon) {
                char mod_out[CMD_MAX_VAL];
                cmd_apply_var_modifier(val, colon + 1, mod_out, sizeof(mod_out));
                cmd_append_str(out, out_cap, mod_out);
            } else {
                cmd_append_str(out, out_cap, val);
            }
        }
        /* Undefined !VAR! expands to empty string in both batch and interactive */
        i = (size_t)(close - input) + 1;
    }
}

/* ------------------------------------------------------------------------- */
/* Exact cmd.exe tokenizer                                                   */
/* ------------------------------------------------------------------------- */

static bool cmd_is_delim(char c) {
    return c == ' ' || c == '\t' || c == ',' || c == ';' || c == '=';
}

static bool cmd_is_meta(char c) {
    return c == '&' || c == '|' || c == '<' || c == '>' || c == '(' || c == ')';
}

static void cmd_push_token(CmdTokenList *list, CmdTokenKind kind,
                           const char *text, int32_t redir_fd,
                           uint32_t src_pos, uint32_t src_end) {
    if (list->count >= CMD_MAX_TOKENS) {
        return;
    }
    CmdToken *t = &list->items[list->count++];
    t->kind = kind;
    cmd_copy_str(t->text, sizeof(t->text), text);
    t->redir_fd = redir_fd;
    t->src_pos = src_pos;
    t->src_end = src_end;
}

void cmd_tokenize(const char *line, CmdTokenList *out) {
    out->count = 0;
    if (!line) {
        return;
    }
    size_t i = 0;
    while (line[i] != '\0') {
        while (line[i] == ' ' || line[i] == '\t') {
            i++;
        }
        if (line[i] == '\0' || line[i] == '\r' || line[i] == '\n') {
            break;
        }

        uint32_t start = (uint32_t)i;

        /* Leading @ command echo suppressor */
        if (line[i] == '@') {
            cmd_push_token(out, CMD_TOK_AT, "@", -1, start, start + 1);
            i++;
            continue;
        }

        /* Handle-prefixed redirection: single digit 0-9 directly before < or > */
        int32_t fd_prefix = -1;
        if (line[i] >= '0' && line[i] <= '9' &&
            (line[i + 1] == '<' || line[i + 1] == '>')) {
            fd_prefix = line[i] - '0';
            i++;
        }

        if (line[i] == '>') {
            if (line[i + 1] == '>') {
                cmd_push_token(out, CMD_TOK_REDIR_APPEND, ">>",
                               fd_prefix >= 0 ? fd_prefix : 1,
                               start, (uint32_t)(i + 2));
                i += 2;
            } else if (line[i + 1] == '&') {
                cmd_push_token(out, CMD_TOK_REDIR_DUP_OUT, ">&",
                               fd_prefix >= 0 ? fd_prefix : 1,
                               start, (uint32_t)(i + 2));
                i += 2;
            } else {
                cmd_push_token(out, CMD_TOK_REDIR_OUT, ">",
                               fd_prefix >= 0 ? fd_prefix : 1,
                               start, (uint32_t)(i + 1));
                i += 1;
            }
            continue;
        }

        if (line[i] == '<') {
            if (line[i + 1] == '&') {
                cmd_push_token(out, CMD_TOK_REDIR_DUP_IN, "<&",
                               fd_prefix >= 0 ? fd_prefix : 0,
                               start, (uint32_t)(i + 2));
                i += 2;
            } else {
                cmd_push_token(out, CMD_TOK_REDIR_IN, "<",
                               fd_prefix >= 0 ? fd_prefix : 0,
                               start, (uint32_t)(i + 1));
                i += 1;
            }
            continue;
        }

        if (line[i] == '&') {
            if (line[i + 1] == '&') {
                cmd_push_token(out, CMD_TOK_AND, "&&", -1, start, (uint32_t)(i + 2));
                i += 2;
            } else {
                cmd_push_token(out, CMD_TOK_AMP, "&", -1, start, (uint32_t)(i + 1));
                i += 1;
            }
            continue;
        }

        if (line[i] == '|') {
            if (line[i + 1] == '|') {
                cmd_push_token(out, CMD_TOK_OR, "||", -1, start, (uint32_t)(i + 2));
                i += 2;
            } else {
                cmd_push_token(out, CMD_TOK_PIPE, "|", -1, start, (uint32_t)(i + 1));
                i += 1;
            }
            continue;
        }

        if (line[i] == '(') {
            cmd_push_token(out, CMD_TOK_LPAREN, "(", -1, start, (uint32_t)(i + 1));
            i++;
            continue;
        }

        if (line[i] == ')') {
            cmd_push_token(out, CMD_TOK_RPAREN, ")", -1, start, (uint32_t)(i + 1));
            i++;
            continue;
        }

        /* Word token: preserves quotes, handles caret escape outside quotes */
        char buf[CMD_MAX_VAL];
        buf[0] = '\0';
        bool in_quotes = false;

        while (line[i] != '\0' && line[i] != '\r' && line[i] != '\n') {
            char c = line[i];
            if (c == '"') {
                in_quotes = !in_quotes;
                cmd_append_char(buf, sizeof(buf), c);
                i++;
                continue;
            }
            if (!in_quotes) {
                if (c == '^' && line[i + 1] != '\0') {
                    cmd_append_char(buf, sizeof(buf), line[i + 1]);
                    i += 2;
                    continue;
                }
                if (c == ' ' || c == '\t' || cmd_is_meta(c)) {
                    break;
                }
                /* Stop before fd-prefixed redirection like 2>&1 if at word start */
            }
            cmd_append_char(buf, sizeof(buf), c);
            i++;
        }

        cmd_push_token(out, CMD_TOK_WORD, buf, -1, start, (uint32_t)i);
    }
    cmd_push_token(out, CMD_TOK_EOL, "", -1, (uint32_t)i, (uint32_t)i);
}

/* ------------------------------------------------------------------------- */
/* Recursive-descent AST parser (NT cparse.c grammar)                        */
/* ------------------------------------------------------------------------- */

typedef struct {
    const char         *src;
    const CmdTokenList *toks;
    uint32_t            pos;
    CmdAst             *ast;
} CmdParser;

static const CmdToken *p_peek(const CmdParser *p) {
    if (p->pos < p->toks->count) {
        return &p->toks->items[p->pos];
    }
    return &p->toks->items[p->toks->count - 1];
}

static const CmdToken *p_advance(CmdParser *p) {
    const CmdToken *t = p_peek(p);
    if (p->pos + 1 < p->toks->count) {
        p->pos++;
    }
    return t;
}

static int32_t p_alloc_node(CmdParser *p, CmdNodeKind kind) {
    if (p->ast->count >= CMD_MAX_NODES) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "AST node limit exceeded.");
        return -1;
    }
    int32_t id = (int32_t)p->ast->count++;
    CmdNode *n = &p->ast->nodes[id];
    memset(n, 0, sizeof(*n));
    n->kind = kind;
    n->left = -1;
    n->right = -1;
    n->else_branch = -1;
    return id;
}

static bool p_is_redir_tok(CmdTokenKind k) {
    return k == CMD_TOK_REDIR_IN || k == CMD_TOK_REDIR_OUT ||
           k == CMD_TOK_REDIR_APPEND || k == CMD_TOK_REDIR_DUP_OUT ||
           k == CMD_TOK_REDIR_DUP_IN;
}

static bool p_parse_redir(CmdParser *p, CmdNode *node) {
    const CmdToken *rt = p_advance(p);
    if (node->redir_count >= CMD_MAX_REDIRS) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "Too many redirections.");
        return false;
    }
    const CmdToken *arg = p_peek(p);
    if (arg->kind != CMD_TOK_WORD) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "The syntax of the command is incorrect.");
        return false;
    }
    p_advance(p);

    CmdRedir *r = &node->redirs[node->redir_count++];
    r->src_fd = rt->redir_fd;
    r->dst_fd = -1;
    r->target[0] = '\0';

    if (rt->kind == CMD_TOK_REDIR_IN) {
        r->kind = CMD_REDIR_IN;
        cmd_copy_str(r->target, sizeof(r->target), arg->text);
        cmd_strip_outer_quotes(r->target);
    } else if (rt->kind == CMD_TOK_REDIR_OUT) {
        r->kind = CMD_REDIR_OUT;
        cmd_copy_str(r->target, sizeof(r->target), arg->text);
        cmd_strip_outer_quotes(r->target);
    } else if (rt->kind == CMD_TOK_REDIR_APPEND) {
        r->kind = CMD_REDIR_APPEND;
        cmd_copy_str(r->target, sizeof(r->target), arg->text);
        cmd_strip_outer_quotes(r->target);
    } else if (rt->kind == CMD_TOK_REDIR_DUP_OUT) {
        r->kind = CMD_REDIR_DUP_OUT;
        r->dst_fd = (arg->text[0] >= '0' && arg->text[0] <= '9') ? (arg->text[0] - '0') : 1;
    } else {
        r->kind = CMD_REDIR_DUP_IN;
        r->dst_fd = (arg->text[0] >= '0' && arg->text[0] <= '9') ? (arg->text[0] - '0') : 0;
    }
    return true;
}

static int32_t p_parse_s0(CmdParser *p);

static int32_t p_parse_if(CmdParser *p, bool suppress_echo) {
    int32_t id = p_alloc_node(p, CMD_NODE_IF);
    if (id < 0) return -1;
    p->ast->nodes[id].suppress_echo = suppress_echo;

    /* Optional /I */
    if (p_peek(p)->kind == CMD_TOK_WORD && cmd_stricmp(p_peek(p)->text, "/I") == 0) {
        p->ast->nodes[id].if_ignore_case = true;
        p_advance(p);
    }
    /* Optional NOT */
    if (p_peek(p)->kind == CMD_TOK_WORD && cmd_stricmp(p_peek(p)->text, "NOT") == 0) {
        p->ast->nodes[id].if_not = true;
        p_advance(p);
    }
    /* Also allow /I after NOT */
    if (p_peek(p)->kind == CMD_TOK_WORD && cmd_stricmp(p_peek(p)->text, "/I") == 0) {
        p->ast->nodes[id].if_ignore_case = true;
        p_advance(p);
    }

    const CmdToken *t = p_peek(p);
    if (t->kind != CMD_TOK_WORD) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "The syntax of the command is incorrect.");
        return -1;
    }

    if (cmd_stricmp(t->text, "ERRORLEVEL") == 0) {
        p_advance(p);
        p->ast->nodes[id].if_cond = CMD_IF_ERRORLEVEL;
        cmd_copy_str(p->ast->nodes[id].if_lhs, CMD_MAX_VAL, p_advance(p)->text);
    } else if (cmd_stricmp(t->text, "EXIST") == 0) {
        p_advance(p);
        p->ast->nodes[id].if_cond = CMD_IF_EXIST;
        cmd_copy_str(p->ast->nodes[id].if_lhs, CMD_MAX_VAL, p_advance(p)->text);
    } else if (cmd_stricmp(t->text, "DEFINED") == 0) {
        p_advance(p);
        p->ast->nodes[id].if_cond = CMD_IF_DEFINED;
        cmd_copy_str(p->ast->nodes[id].if_lhs, CMD_MAX_VAL, p_advance(p)->text);
    } else {
        /* String/numeric comparison: a==b or a EQU/NEQ/LSS/LEQ/GTR/GEQ b */
        char first[CMD_MAX_VAL];
        cmd_copy_str(first, sizeof(first), p_advance(p)->text);
        char *eqeq = strstr(first, "==");
        if (eqeq) {
            *eqeq = '\0';
            p->ast->nodes[id].if_cond = CMD_IF_EQ_EQ;
            cmd_copy_str(p->ast->nodes[id].if_lhs, CMD_MAX_VAL, first);
            if (*(eqeq + 2) != '\0') {
                cmd_copy_str(p->ast->nodes[id].if_rhs, CMD_MAX_VAL, eqeq + 2);
            } else if (p_peek(p)->kind == CMD_TOK_WORD) {
                cmd_copy_str(p->ast->nodes[id].if_rhs, CMD_MAX_VAL, p_advance(p)->text);
            }
        } else if (p_peek(p)->kind == CMD_TOK_WORD) {
            const CmdToken *op = p_advance(p);
            cmd_copy_str(p->ast->nodes[id].if_lhs, CMD_MAX_VAL, first);
            if (strcmp(op->text, "==") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_EQ_EQ;
            } else if (cmd_stricmp(op->text, "EQU") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_EQU;
            } else if (cmd_stricmp(op->text, "NEQ") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_NEQ;
            } else if (cmd_stricmp(op->text, "LSS") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_LSS;
            } else if (cmd_stricmp(op->text, "LEQ") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_LEQ;
            } else if (cmd_stricmp(op->text, "GTR") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_GTR;
            } else if (cmd_stricmp(op->text, "GEQ") == 0) {
                p->ast->nodes[id].if_cond = CMD_IF_GEQ;
            } else {
                p->ast->has_error = true;
                cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                             "The syntax of the command is incorrect.");
                return -1;
            }
            if (p_peek(p)->kind == CMD_TOK_WORD) {
                cmd_copy_str(p->ast->nodes[id].if_rhs, CMD_MAX_VAL, p_advance(p)->text);
            }
        } else {
            p->ast->has_error = true;
            cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                         "The syntax of the command is incorrect.");
            return -1;
        }
    }

    int32_t then_node = p_parse_s0(p);
    p->ast->nodes[id].left = then_node;

    if (p_peek(p)->kind == CMD_TOK_WORD && cmd_stricmp(p_peek(p)->text, "ELSE") == 0) {
        p_advance(p);
        p->ast->nodes[id].else_branch = p_parse_s0(p);
    }
    return id;
}

static int32_t p_parse_for(CmdParser *p, bool suppress_echo) {
    int32_t id = p_alloc_node(p, CMD_NODE_FOR);
    if (id < 0) return -1;
    p->ast->nodes[id].suppress_echo = suppress_echo;
    p->ast->nodes[id].for_mode = CMD_FOR_PLAIN;

    if (p_peek(p)->kind == CMD_TOK_WORD && p_peek(p)->text[0] == '/') {
        const CmdToken *sw = p_advance(p);
        if (cmd_stricmp(sw->text, "/L") == 0) {
            p->ast->nodes[id].for_mode = CMD_FOR_RANGE;
        } else if (cmd_stricmp(sw->text, "/D") == 0) {
            p->ast->nodes[id].for_mode = CMD_FOR_DIR;
        } else if (cmd_stricmp(sw->text, "/F") == 0) {
            p->ast->nodes[id].for_mode = CMD_FOR_FILE;
            if (p_peek(p)->kind == CMD_TOK_WORD && p_peek(p)->text[0] == '"') {
                cmd_copy_str(p->ast->nodes[id].for_opts, CMD_MAX_VAL, p_advance(p)->text);
                cmd_strip_outer_quotes(p->ast->nodes[id].for_opts);
            }
        }
    }

    /* Loop variable: %i or %%i */
    const CmdToken *vt = p_advance(p);
    if (vt->kind != CMD_TOK_WORD || vt->text[0] != '%') {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "FOR variable was unexpected at this time.");
        return -1;
    }
    char vchar = (vt->text[1] == '%' && vt->text[2] != '\0') ? vt->text[2] : vt->text[1];
    p->ast->nodes[id].for_var = vchar;

    /* Expect IN */
    const CmdToken *in_tok = p_advance(p);
    if (in_tok->kind != CMD_TOK_WORD || cmd_stricmp(in_tok->text, "IN") != 0) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "IN was expected in FOR statement.");
        return -1;
    }

    /* Expect ( set ) */
    if (p_peek(p)->kind != CMD_TOK_LPAREN) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "( was expected in FOR statement.");
        return -1;
    }
    const CmdToken *lp = p_advance(p);
    uint32_t set_start = lp->src_end;
    int depth = 1;
    uint32_t set_end = set_start;
    while (p_peek(p)->kind != CMD_TOK_EOL && depth > 0) {
        const CmdToken *cur = p_advance(p);
        if (cur->kind == CMD_TOK_LPAREN) {
            depth++;
        } else if (cur->kind == CMD_TOK_RPAREN) {
            depth--;
            if (depth == 0) {
                set_end = cur->src_pos;
                break;
            }
        }
    }
    if (depth != 0) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "Unmatched ( in FOR statement.");
        return -1;
    }

    size_t slen = set_end > set_start ? (size_t)(set_end - set_start) : 0;
    if (slen >= CMD_MAX_LINE) slen = CMD_MAX_LINE - 1;
    memcpy(p->ast->nodes[id].for_set, p->src + set_start, slen);
    p->ast->nodes[id].for_set[slen] = '\0';

    /* Expect DO */
    const CmdToken *do_tok = p_advance(p);
    if (do_tok->kind != CMD_TOK_WORD || cmd_stricmp(do_tok->text, "DO") != 0) {
        p->ast->has_error = true;
        cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                     "DO was expected in FOR statement.");
        return -1;
    }

    p->ast->nodes[id].left = p_parse_s0(p);
    return id;
}

static int32_t p_parse_s4(CmdParser *p) {
    bool suppress_echo = false;
    while (p_peek(p)->kind == CMD_TOK_AT) {
        suppress_echo = true;
        p_advance(p);
    }

    const CmdToken *t = p_peek(p);
    if (t->kind == CMD_TOK_EOL || t->kind == CMD_TOK_RPAREN) {
        return -1;
    }

    /* Parenthesized command group: ( S0 ) [redirs...] */
    if (t->kind == CMD_TOK_LPAREN) {
        p_advance(p);
        int32_t id = p_alloc_node(p, CMD_NODE_PAREN);
        if (id < 0) return -1;
        p->ast->nodes[id].suppress_echo = suppress_echo;
        p->ast->nodes[id].left = p_parse_s0(p);
        if (p_peek(p)->kind == CMD_TOK_RPAREN) {
            p_advance(p);
        } else {
            p->ast->has_error = true;
            cmd_copy_str(p->ast->error_msg, sizeof(p->ast->error_msg),
                         "Unmatched parenthesis.");
            return -1;
        }
        while (p_is_redir_tok(p_peek(p)->kind)) {
            if (!p_parse_redir(p, &p->ast->nodes[id])) {
                return -1;
            }
        }
        return id;
    }

    /* Special compound keywords: IF, FOR, REM */
    if (t->kind == CMD_TOK_WORD) {
        if (cmd_stricmp(t->text, "IF") == 0) {
            p_advance(p);
            return p_parse_if(p, suppress_echo);
        }
        if (cmd_stricmp(t->text, "FOR") == 0) {
            p_advance(p);
            return p_parse_for(p, suppress_echo);
        }
        if (cmd_stricmp(t->text, "REM") == 0 ||
            (t->text[0] == ':' && t->text[1] == ':')) {
            int32_t id = p_alloc_node(p, CMD_NODE_REM);
            if (id < 0) return -1;
            p->ast->nodes[id].suppress_echo = suppress_echo;
            while (p_peek(p)->kind != CMD_TOK_EOL) {
                p_advance(p);
            }
            return id;
        }
    }

    /* Simple command: words and redirections in any order */
    int32_t id = p_alloc_node(p, CMD_NODE_SIMPLE);
    if (id < 0) return -1;
    CmdNode *node = &p->ast->nodes[id];
    node->suppress_echo = suppress_echo;

    bool have_name = false;
    uint32_t raw_start = 0;
    uint32_t raw_end = 0;
    bool have_raw = false;

    while (true) {
        const CmdToken *cur = p_peek(p);
        if (cur->kind == CMD_TOK_EOL || cur->kind == CMD_TOK_AMP ||
            cur->kind == CMD_TOK_AND || cur->kind == CMD_TOK_OR ||
            cur->kind == CMD_TOK_PIPE || cur->kind == CMD_TOK_RPAREN) {
            break;
        }
        /* Stop before ELSE when inside an IF branch */
        if (have_name && cur->kind == CMD_TOK_WORD &&
            cmd_stricmp(cur->text, "ELSE") == 0) {
            break;
        }
        if (p_is_redir_tok(cur->kind)) {
            if (!p_parse_redir(p, node)) {
                return -1;
            }
            continue;
        }
        if (cur->kind == CMD_TOK_WORD) {
            p_advance(p);
            if (!have_name) {
                have_name = true;
                /* Support ECHO. / ECHO/ / ECHO: / ECHO+ syntax */
                if (cmd_strnicmp(cur->text, "ECHO", 4) == 0 &&
                    cur->text[4] != '\0' &&
                    strchr("./:\\+;=[]", cur->text[4]) != NULL) {
                    cmd_copy_str(node->cmd_name, sizeof(node->cmd_name), "ECHO");
                    if (cur->text[5] != '\0') {
                        cmd_copy_str(node->args[node->arg_count++], CMD_MAX_VAL,
                                     cur->text + 5);
                        raw_start = cur->src_pos + 5;
                        raw_end = cur->src_end;
                        have_raw = true;
                    } else {
                        /* ECHO. with no following text prints blank line */
                        cmd_copy_str(node->args[node->arg_count++], CMD_MAX_VAL, "");
                        raw_start = cur->src_pos + 4;
                        raw_end = cur->src_end;
                        have_raw = true;
                    }
                } else {
                    cmd_copy_str(node->cmd_name, sizeof(node->cmd_name), cur->text);
                }
            } else {
                if (node->arg_count < CMD_MAX_ARGS) {
                    cmd_copy_str(node->args[node->arg_count++], CMD_MAX_VAL, cur->text);
                }
                if (!have_raw) {
                    raw_start = cur->src_pos;
                    have_raw = true;
                }
                raw_end = cur->src_end;
            }
        } else {
            p_advance(p);
        }
    }

    if (have_raw && raw_end >= raw_start) {
        size_t rlen = (size_t)(raw_end - raw_start);
        if (rlen >= sizeof(node->raw_args)) rlen = sizeof(node->raw_args) - 1;
        memcpy(node->raw_args, p->src + raw_start, rlen);
        node->raw_args[rlen] = '\0';
    }
    return id;
}

static int32_t p_parse_s3(CmdParser *p) {
    int32_t left = p_parse_s4(p);
    while (p_peek(p)->kind == CMD_TOK_PIPE) {
        p_advance(p);
        int32_t right = p_parse_s4(p);
        int32_t bin = p_alloc_node(p, CMD_NODE_PIPE);
        if (bin < 0) return -1;
        p->ast->nodes[bin].left = left;
        p->ast->nodes[bin].right = right;
        left = bin;
    }
    return left;
}

static int32_t p_parse_s2(CmdParser *p) {
    int32_t left = p_parse_s3(p);
    while (p_peek(p)->kind == CMD_TOK_AND) {
        p_advance(p);
        int32_t right = p_parse_s3(p);
        int32_t bin = p_alloc_node(p, CMD_NODE_AND);
        if (bin < 0) return -1;
        p->ast->nodes[bin].left = left;
        p->ast->nodes[bin].right = right;
        left = bin;
    }
    return left;
}

static int32_t p_parse_s1(CmdParser *p) {
    int32_t left = p_parse_s2(p);
    while (p_peek(p)->kind == CMD_TOK_OR) {
        p_advance(p);
        int32_t right = p_parse_s2(p);
        int32_t bin = p_alloc_node(p, CMD_NODE_OR);
        if (bin < 0) return -1;
        p->ast->nodes[bin].left = left;
        p->ast->nodes[bin].right = right;
        left = bin;
    }
    return left;
}

static int32_t p_parse_s0(CmdParser *p) {
    int32_t left = p_parse_s1(p);
    while (p_peek(p)->kind == CMD_TOK_AMP) {
        p_advance(p);
        if (p_peek(p)->kind == CMD_TOK_EOL || p_peek(p)->kind == CMD_TOK_RPAREN) {
            break;
        }
        int32_t right = p_parse_s1(p);
        int32_t bin = p_alloc_node(p, CMD_NODE_SEQ);
        if (bin < 0) return -1;
        p->ast->nodes[bin].left = left;
        p->ast->nodes[bin].right = right;
        left = bin;
    }
    return left;
}

void cmd_parse_line(const char *line, CmdAst *ast) {
    memset(ast, 0, sizeof(*ast));
    ast->root = -1;

    CmdTokenList toks;
    cmd_tokenize(line, &toks);
    if (toks.count <= 1) {
        return;
    }

    CmdParser parser;
    parser.src = line;
    parser.toks = &toks;
    parser.pos = 0;
    parser.ast = ast;

    ast->root = p_parse_s0(&parser);
}

/* ------------------------------------------------------------------------- */
/* SET /A 32-bit signed arithmetic expression evaluator                      */
/* ------------------------------------------------------------------------- */

typedef struct {
    CmdState   *st;
    const char *src;
    size_t      pos;
    int32_t     err;
} CmdArith;

static void a_skip_ws(CmdArith *a) {
    while (a->src[a->pos] == ' ' || a->src[a->pos] == '\t') {
        a->pos++;
    }
}

static int32_t a_parse_comma(CmdArith *a);
static int32_t a_parse_assign(CmdArith *a);

static int32_t a_parse_primary(CmdArith *a) {
    a_skip_ws(a);
    char c = a->src[a->pos];
    if (c == '(') {
        a->pos++;
        int32_t v = a_parse_comma(a);
        a_skip_ws(a);
        if (a->src[a->pos] == ')') {
            a->pos++;
        } else {
            a->err = CMD_ERR_SET_A_SYNTAX;
        }
        return v;
    }
    if (c >= '0' && c <= '9') {
        char *endp = NULL;
        long val = strtol(a->src + a->pos, &endp, 0);
        if (endp == a->src + a->pos) {
            a->err = CMD_ERR_SET_A_SYNTAX;
            return 0;
        }
        a->pos = (size_t)(endp - a->src);
        return (int32_t)val;
    }
    if (isalpha((unsigned char)c) || c == '_') {
        char name[CMD_MAX_NAME];
        size_t n = 0;
        while ((isalnum((unsigned char)a->src[a->pos]) || a->src[a->pos] == '_') &&
               n + 1 < sizeof(name)) {
            name[n++] = a->src[a->pos++];
        }
        name[n] = '\0';
        char buf[CMD_MAX_VAL];
        if (cmd_env_get_dynamic(a->st, name, buf, sizeof(buf))) {
            return (int32_t)strtol(buf, NULL, 0);
        }
        return 0;
    }
    a->err = CMD_ERR_SET_A_SYNTAX;
    return 0;
}

static int32_t a_parse_unary(CmdArith *a) {
    a_skip_ws(a);
    char c = a->src[a->pos];
    if (c == '+') { a->pos++; return a_parse_unary(a); }
    if (c == '-') { a->pos++; return (int32_t)(0u - (uint32_t)a_parse_unary(a)); }
    if (c == '~') { a->pos++; return ~a_parse_unary(a); }
    if (c == '!') { a->pos++; return a_parse_unary(a) == 0 ? 1 : 0; }
    return a_parse_primary(a);
}

static int32_t a_parse_mul(CmdArith *a) {
    int32_t left = a_parse_unary(a);
    while (!a->err) {
        a_skip_ws(a);
        char c = a->src[a->pos];
        if (c == '*' && a->src[a->pos + 1] != '=') {
            a->pos++;
            int32_t r = a_parse_unary(a);
            left = (int32_t)((uint32_t)left * (uint32_t)r);
        } else if (c == '/' && a->src[a->pos + 1] != '=') {
            a->pos++;
            int32_t r = a_parse_unary(a);
            if (r == 0) { a->err = CMD_ERR_SET_A_DIV_ZERO; return 0; }
            left = (left == INT32_MIN && r == -1) ? INT32_MIN : (left / r);
        } else if (c == '%' && a->src[a->pos + 1] != '=') {
            a->pos++;
            int32_t r = a_parse_unary(a);
            if (r == 0) { a->err = CMD_ERR_SET_A_DIV_ZERO; return 0; }
            left = (left == INT32_MIN && r == -1) ? 0 : (left % r);
        } else {
            break;
        }
    }
    return left;
}

static int32_t a_parse_add(CmdArith *a) {
    int32_t left = a_parse_mul(a);
    while (!a->err) {
        a_skip_ws(a);
        char c = a->src[a->pos];
        if (c == '+' && a->src[a->pos + 1] != '=') {
            a->pos++;
            int32_t r = a_parse_mul(a);
            left = (int32_t)((uint32_t)left + (uint32_t)r);
        } else if (c == '-' && a->src[a->pos + 1] != '=') {
            a->pos++;
            int32_t r = a_parse_mul(a);
            left = (int32_t)((uint32_t)left - (uint32_t)r);
        } else {
            break;
        }
    }
    return left;
}

static int32_t a_parse_shift(CmdArith *a) {
    int32_t left = a_parse_add(a);
    while (!a->err) {
        a_skip_ws(a);
        if (a->src[a->pos] == '<' && a->src[a->pos + 1] == '<' && a->src[a->pos + 2] != '=') {
            a->pos += 2;
            uint32_t sh = (uint32_t)a_parse_add(a) & 31u;
            left = (int32_t)((uint32_t)left << sh);
        } else if (a->src[a->pos] == '>' && a->src[a->pos + 1] == '>' && a->src[a->pos + 2] != '=') {
            a->pos += 2;
            uint32_t sh = (uint32_t)a_parse_add(a) & 31u;
            left = left >> sh;
        } else {
            break;
        }
    }
    return left;
}

static int32_t a_parse_bitand(CmdArith *a) {
    int32_t left = a_parse_shift(a);
    while (!a->err) {
        a_skip_ws(a);
        if (a->src[a->pos] == '&' && a->src[a->pos + 1] != '=') {
            a->pos++;
            left &= a_parse_shift(a);
        } else {
            break;
        }
    }
    return left;
}

static int32_t a_parse_bitxor(CmdArith *a) {
    int32_t left = a_parse_bitand(a);
    while (!a->err) {
        a_skip_ws(a);
        if (a->src[a->pos] == '^' && a->src[a->pos + 1] != '=') {
            a->pos++;
            left ^= a_parse_bitand(a);
        } else {
            break;
        }
    }
    return left;
}

static int32_t a_parse_bitor(CmdArith *a) {
    int32_t left = a_parse_bitxor(a);
    while (!a->err) {
        a_skip_ws(a);
        if (a->src[a->pos] == '|' && a->src[a->pos + 1] != '=') {
            a->pos++;
            left |= a_parse_bitxor(a);
        } else {
            break;
        }
    }
    return left;
}

static int32_t a_parse_assign(CmdArith *a) {
    a_skip_ws(a);
    size_t saved = a->pos;

    if (isalpha((unsigned char)a->src[a->pos]) || a->src[a->pos] == '_') {
        char name[CMD_MAX_NAME];
        size_t n = 0;
        while ((isalnum((unsigned char)a->src[a->pos]) || a->src[a->pos] == '_') &&
               n + 1 < sizeof(name)) {
            name[n++] = a->src[a->pos++];
        }
        name[n] = '\0';
        a_skip_ws(a);

        int op = 0;
        if (a->src[a->pos] == '=') {
            op = 1; a->pos += 1;
        } else if (a->src[a->pos] == '+' && a->src[a->pos + 1] == '=') {
            op = 2; a->pos += 2;
        } else if (a->src[a->pos] == '-' && a->src[a->pos + 1] == '=') {
            op = 3; a->pos += 2;
        } else if (a->src[a->pos] == '*' && a->src[a->pos + 1] == '=') {
            op = 4; a->pos += 2;
        } else if (a->src[a->pos] == '/' && a->src[a->pos + 1] == '=') {
            op = 5; a->pos += 2;
        } else if (a->src[a->pos] == '%' && a->src[a->pos + 1] == '=') {
            op = 6; a->pos += 2;
        } else if (a->src[a->pos] == '&' && a->src[a->pos + 1] == '=') {
            op = 7; a->pos += 2;
        } else if (a->src[a->pos] == '^' && a->src[a->pos + 1] == '=') {
            op = 8; a->pos += 2;
        } else if (a->src[a->pos] == '|' && a->src[a->pos + 1] == '=') {
            op = 9; a->pos += 2;
        } else if (a->src[a->pos] == '<' && a->src[a->pos + 1] == '<' && a->src[a->pos + 2] == '=') {
            op = 10; a->pos += 3;
        } else if (a->src[a->pos] == '>' && a->src[a->pos + 1] == '>' && a->src[a->pos + 2] == '=') {
            op = 11; a->pos += 3;
        }

        if (op != 0) {
            int32_t rhs = a_parse_assign(a);
            if (a->err) return 0;

            int32_t cur = 0;
            if (op != 1) {
                char buf[CMD_MAX_VAL];
                if (cmd_env_get_dynamic(a->st, name, buf, sizeof(buf))) {
                    cur = (int32_t)strtol(buf, NULL, 0);
                }
            }
            int32_t res = rhs;
            switch (op) {
                case 1: res = rhs; break;
                case 2: res = (int32_t)((uint32_t)cur + (uint32_t)rhs); break;
                case 3: res = (int32_t)((uint32_t)cur - (uint32_t)rhs); break;
                case 4: res = (int32_t)((uint32_t)cur * (uint32_t)rhs); break;
                case 5:
                    if (rhs == 0) { a->err = CMD_ERR_SET_A_DIV_ZERO; return 0; }
                    res = (cur == INT32_MIN && rhs == -1) ? INT32_MIN : (cur / rhs);
                    break;
                case 6:
                    if (rhs == 0) { a->err = CMD_ERR_SET_A_DIV_ZERO; return 0; }
                    res = (cur == INT32_MIN && rhs == -1) ? 0 : (cur % rhs);
                    break;
                case 7: res = cur & rhs; break;
                case 8: res = cur ^ rhs; break;
                case 9: res = cur | rhs; break;
                case 10: res = (int32_t)((uint32_t)cur << ((uint32_t)rhs & 31u)); break;
                case 11: res = cur >> ((uint32_t)rhs & 31u); break;
                default: break;
            }
            char numbuf[32];
            snprintf(numbuf, sizeof(numbuf), "%d", res);
            cmd_env_set(a->st, name, numbuf);
            return res;
        }
    }

    a->pos = saved;
    return a_parse_bitor(a);
}

static int32_t a_parse_comma(CmdArith *a) {
    int32_t v = a_parse_assign(a);
    while (!a->err) {
        a_skip_ws(a);
        if (a->src[a->pos] == ',') {
            a->pos++;
            v = a_parse_assign(a);
        } else {
            break;
        }
    }
    return v;
}

int32_t cmd_eval_set_a(CmdState *st, const char *expr, int32_t *out_val) {
    char clean[CMD_MAX_LINE];
    cmd_copy_str(clean, sizeof(clean), expr);
    cmd_trim_right(clean);
    const char *p = cmd_trim_left(clean);
    if (p[0] == '"') {
        char unq[CMD_MAX_LINE];
        cmd_copy_str(unq, sizeof(unq), p);
        cmd_strip_outer_quotes(unq);
        cmd_copy_str(clean, sizeof(clean), unq);
        p = clean;
    }

    CmdArith a;
    a.st = st;
    a.src = p;
    a.pos = 0;
    a.err = CMD_ERR_SUCCESS;

    int32_t val = a_parse_comma(&a);
    a_skip_ws(&a);
    if (!a.err && a.src[a.pos] != '\0') {
        a.err = CMD_ERR_SET_A_SYNTAX;
    }
    if (out_val) {
        *out_val = val;
    }
    return a.err;
}

/* ------------------------------------------------------------------------- */
/* PROMPT $code formatting                                                   */
/* ------------------------------------------------------------------------- */

void cmd_format_prompt(const CmdState *st, char *out, size_t out_cap) {
    out[0] = '\0';
    const char *p = st->prompt;
    for (size_t i = 0; p[i] != '\0'; i++) {
        if (p[i] != '$' || p[i + 1] == '\0') {
            cmd_append_char(out, out_cap, p[i]);
            continue;
        }
        char code = (char)toupper((unsigned char)p[++i]);
        switch (code) {
            case 'A': cmd_append_char(out, out_cap, '&'); break;
            case 'B': cmd_append_char(out, out_cap, '|'); break;
            case 'C': cmd_append_char(out, out_cap, '('); break;
            case 'D': cmd_append_str(out, out_cap, st->current_date); break;
            case 'E': cmd_append_char(out, out_cap, 0x1B); break;
            case 'F': cmd_append_char(out, out_cap, ')'); break;
            case 'G': cmd_append_char(out, out_cap, '>'); break;
            case 'H': {
                size_t len = strlen(out);
                if (len > 0) out[len - 1] = '\0';
                break;
            }
            case 'L': cmd_append_char(out, out_cap, '<'); break;
            case 'N': cmd_append_char(out, out_cap, st->cwd[0] ? st->cwd[0] : 'C'); break;
            case 'P': cmd_append_str(out, out_cap, st->cwd); break;
            case 'Q': cmd_append_char(out, out_cap, '='); break;
            case 'S': cmd_append_char(out, out_cap, ' '); break;
            case 'T': cmd_append_str(out, out_cap, st->current_time); break;
            case 'V': cmd_append_str(out, out_cap, CMD_PE_VERSION_STR); break;
            case '_': cmd_append_char(out, out_cap, '\n'); break;
            case '$': cmd_append_char(out, out_cap, '$'); break;
            case '+':
                for (uint32_t d = 0; d < st->dir_stack_depth; d++) {
                    cmd_append_char(out, out_cap, '+');
                }
                break;
            default:
                break;
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Built-in command execution                                                */
/* ------------------------------------------------------------------------- */

static bool cmd_parse_int32(const char *s, int32_t *out) {
    if (!s || s[0] == '\0') return false;
    char *endp = NULL;
    long v = strtol(s, &endp, 0);
    if (endp == s || *endp != '\0') return false;
    *out = (int32_t)v;
    return true;
}

int32_t cmd_execute_line(CmdState *st, const char *line);
static int32_t cmd_exec_node(CmdState *st, const CmdAst *ast, int32_t node_id);

static int32_t cmd_exec_simple(CmdState *st, const CmdNode *node) {
    char cmd_name[CMD_MAX_NAME];
    cmd_expand_delayed(st, node->cmd_name, cmd_name, sizeof(cmd_name));
    cmd_strip_outer_quotes(cmd_name);

    char raw_args[CMD_MAX_LINE];
    cmd_expand_delayed(st, node->raw_args, raw_args, sizeof(raw_args));

    char args[CMD_MAX_ARGS][CMD_MAX_VAL];
    for (uint32_t i = 0; i < node->arg_count; i++) {
        cmd_expand_delayed(st, node->args[i], args[i], CMD_MAX_VAL);
    }

    /* Drive switch command, e.g. "D:" */
    if (isalpha((unsigned char)cmd_name[0]) && cmd_name[1] == ':' && cmd_name[2] == '\0') {
        st->cwd[0] = (char)toupper((unsigned char)cmd_name[0]);
        st->cwd[1] = ':';
        st->cwd[2] = '\\';
        st->cwd[3] = '\0';
        cmd_vfs_mkdir(st, st->cwd);
        return CMD_ERR_SUCCESS;
    }

    uint32_t id = cmd_lookup_builtin(cmd_name);

    switch (id) {
        case ID_CMD_ECHO: {
            if (node->arg_count == 0) {
                cmd_write_stdout(st, st->echo_on ? "ECHO is on.\n" : "ECHO is off.\n");
            } else if (node->arg_count == 1 && cmd_stricmp(args[0], "ON") == 0 &&
                       cmd_stricmp(raw_args, "ON") == 0) {
                st->echo_on = true;
            } else if (node->arg_count == 1 && cmd_stricmp(args[0], "OFF") == 0 &&
                       cmd_stricmp(raw_args, "OFF") == 0) {
                st->echo_on = false;
            } else if (node->arg_count == 1 && args[0][0] == '\0' &&
                       (raw_args[0] == '\0' || strchr("./:\\+;=[]", raw_args[0]) != NULL)) {
                cmd_write_stdout(st, "\n");
            } else {
                cmd_write_stdout(st, raw_args);
                cmd_write_stdout(st, "\n");
            }
            return st->errorlevel; /* ECHO preserves ERRORLEVEL in NT 5.1 */
        }

        case ID_CMD_SET: {
            if (node->arg_count == 0) {
                for (uint32_t i = 0; i < st->env_count; i++) {
                    cmd_write_stdout(st, st->env[i].name);
                    cmd_write_stdout(st, "=");
                    cmd_write_stdout(st, st->env[i].value);
                    cmd_write_stdout(st, "\n");
                }
                return CMD_ERR_SUCCESS;
            }
            if (cmd_stricmp(args[0], "/A") == 0) {
                const char *expr = cmd_trim_left(raw_args);
                if (cmd_strnicmp(expr, "/A", 2) == 0) {
                    expr = cmd_trim_left(expr + 2);
                }
                int32_t val = 0;
                int32_t err = cmd_eval_set_a(st, expr, &val);
                if (err != CMD_ERR_SUCCESS) {
                    cmd_write_stderr(st, err == CMD_ERR_SET_A_DIV_ZERO
                                         ? "Divide by zero error.\n"
                                         : "Invalid number.  Numeric constants are either decimal (17), hexadecimal (0x11), or octal (021).\n");
                    return err;
                }
                if (!st->in_batch) {
                    char num[32];
                    snprintf(num, sizeof(num), "%d", val);
                    cmd_write_stdout(st, num);
                }
                return CMD_ERR_SUCCESS;
            }
            const char *p = cmd_trim_left(raw_args);
            char unquoted[CMD_MAX_LINE];
            if (p[0] == '"') {
                cmd_copy_str(unquoted, sizeof(unquoted), p);
                cmd_strip_outer_quotes(unquoted);
                p = unquoted;
            }
            const char *eq = strchr(p, '=');
            if (!eq) {
                /* List variables matching prefix */
                bool found = false;
                size_t plen = strlen(p);
                for (uint32_t i = 0; i < st->env_count; i++) {
                    if (cmd_strnicmp(st->env[i].name, p, plen) == 0) {
                        cmd_write_stdout(st, st->env[i].name);
                        cmd_write_stdout(st, "=");
                        cmd_write_stdout(st, st->env[i].value);
                        cmd_write_stdout(st, "\n");
                        found = true;
                    }
                }
                if (!found) {
                    cmd_write_stderr(st, "Environment variable ");
                    cmd_write_stderr(st, p);
                    cmd_write_stderr(st, " not defined\n");
                    return CMD_ERR_GENERAL;
                }
                return CMD_ERR_SUCCESS;
            }
            char vname[CMD_MAX_NAME];
            size_t nlen = (size_t)(eq - p);
            if (nlen >= sizeof(vname)) nlen = sizeof(vname) - 1;
            memcpy(vname, p, nlen);
            vname[nlen] = '\0';
            cmd_env_set(st, vname, eq + 1);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_SETLOCAL: {
            if (st->local_depth >= CMD_MAX_LOCAL_DEPTH) {
                cmd_write_stderr(st, "Maximum setlocal recursion level reached.\n");
                return CMD_ERR_GENERAL;
            }
            CmdLocalFrame *f = &st->local_stack[st->local_depth++];
            f->count = st->env_count;
            for (uint32_t i = 0; i < st->env_count; i++) {
                f->vars[i] = st->env[i];
            }
            cmd_copy_str(f->cwd, sizeof(f->cwd), st->cwd);
            f->extensions = st->extensions;
            f->delayed_expansion = st->delayed_expansion;

            for (uint32_t i = 0; i < node->arg_count; i++) {
                if (cmd_stricmp(args[i], "ENABLEEXTENSIONS") == 0) {
                    st->extensions = true;
                } else if (cmd_stricmp(args[i], "DISABLEEXTENSIONS") == 0) {
                    st->extensions = false;
                } else if (cmd_stricmp(args[i], "ENABLEDELAYEDEXPANSION") == 0) {
                    st->delayed_expansion = true;
                } else if (cmd_stricmp(args[i], "DISABLEDELAYEDEXPANSION") == 0) {
                    st->delayed_expansion = false;
                }
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_ENDLOCAL: {
            if (st->local_depth == 0) {
                return CMD_ERR_SUCCESS;
            }
            CmdLocalFrame *f = &st->local_stack[--st->local_depth];
            st->env_count = f->count;
            for (uint32_t i = 0; i < f->count; i++) {
                st->env[i] = f->vars[i];
            }
            cmd_copy_str(st->cwd, sizeof(st->cwd), f->cwd);
            st->extensions = f->extensions;
            st->delayed_expansion = f->delayed_expansion;
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_GOTO: {
            if (node->arg_count == 0) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            const char *lbl = args[0];
            if (lbl[0] == ':') lbl++;
            if (cmd_stricmp(lbl, "EOF") == 0) {
                st->goto_pending = true;
                st->goto_eof = true;
                st->goto_label[0] = '\0';
            } else {
                st->goto_pending = true;
                st->goto_eof = false;
                cmd_copy_str(st->goto_label, sizeof(st->goto_label), lbl);
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_CALL: {
            if (node->arg_count == 0) {
                return CMD_ERR_SUCCESS;
            }
            if (args[0][0] == ':') {
                /* CALL :label [args...] handled by batch runner */
                if (st->call_depth >= CMD_MAX_CALL_DEPTH) {
                    return CMD_ERR_GENERAL;
                }
                CmdCallFrame *cf = &st->call_stack[st->call_depth++];
                for (int k = 0; k < 10; k++) {
                    cmd_copy_str(cf->args[k], CMD_MAX_VAL, st->batch_args[k]);
                }
                cmd_copy_str(cf->all_args, CMD_MAX_LINE, st->batch_all_args);
                cf->active = true;

                /* Set new batch args for subroutine */
                for (int k = 0; k < 10; k++) {
                    if ((uint32_t)k < node->arg_count) {
                        cmd_copy_str(st->batch_args[k], CMD_MAX_VAL, args[k]);
                    } else {
                        st->batch_args[k][0] = '\0';
                    }
                }
                st->batch_all_args[0] = '\0';
                for (uint32_t k = 1; k < node->arg_count; k++) {
                    if (k > 1) cmd_append_char(st->batch_all_args, CMD_MAX_LINE, ' ');
                    cmd_append_str(st->batch_all_args, CMD_MAX_LINE, args[k]);
                }

                st->goto_pending = true;
                st->goto_eof = false;
                cmd_copy_str(st->goto_label, sizeof(st->goto_label), args[0] + 1);
                return CMD_ERR_SUCCESS;
            }
            /* CALL command: perform a second expansion pass and execute */
            return cmd_execute_line(st, raw_args);
        }

        case ID_CMD_SHIFT: {
            int start = 0;
            if (node->arg_count > 0 && args[0][0] == '/' &&
                args[0][1] >= '0' && args[0][1] <= '8') {
                start = args[0][1] - '0';
            }
            for (int k = start; k < 9; k++) {
                cmd_copy_str(st->batch_args[k], CMD_MAX_VAL, st->batch_args[k + 1]);
            }
            st->batch_args[9][0] = '\0';
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_CD: {
            if (node->arg_count == 0) {
                cmd_write_stdout(st, st->cwd);
                cmd_write_stdout(st, "\n");
                return CMD_ERR_SUCCESS;
            }
            const char *target = raw_args;
            if (cmd_strnicmp(target, "/D", 2) == 0 &&
                (target[2] == ' ' || target[2] == '\t')) {
                target = cmd_trim_left(target + 2);
            }
            char norm[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, target, norm, sizeof(norm));
            int32_t idx = cmd_vfs_find(st, norm);
            if (idx < 0 || !st->vfs[idx].is_dir) {
                cmd_write_stderr(st, "The system cannot find the path specified.\n");
                return CMD_ERR_GENERAL;
            }
            cmd_copy_str(st->cwd, sizeof(st->cwd), norm);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_PUSHD: {
            if (node->arg_count == 0) {
                for (int32_t i = (int32_t)st->dir_stack_depth - 1; i >= 0; i--) {
                    cmd_write_stdout(st, st->dir_stack[i]);
                    cmd_write_stdout(st, "\n");
                }
                return CMD_ERR_SUCCESS;
            }
            char norm[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, raw_args, norm, sizeof(norm));
            int32_t idx = cmd_vfs_find(st, norm);
            if (idx < 0 || !st->vfs[idx].is_dir) {
                cmd_write_stderr(st, "The system cannot find the path specified.\n");
                return CMD_ERR_GENERAL;
            }
            if (st->dir_stack_depth < CMD_MAX_DIR_STACK) {
                cmd_copy_str(st->dir_stack[st->dir_stack_depth++], CMD_MAX_PATH, st->cwd);
            }
            cmd_copy_str(st->cwd, sizeof(st->cwd), norm);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_POPD: {
            if (st->dir_stack_depth == 0) {
                return CMD_ERR_GENERAL;
            }
            cmd_copy_str(st->cwd, sizeof(st->cwd), st->dir_stack[--st->dir_stack_depth]);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_MD: {
            if (node->arg_count == 0) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            for (uint32_t i = 0; i < node->arg_count; i++) {
                char norm[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, args[i], norm, sizeof(norm));
                /* Create intermediate parents if extensions enabled */
                if (st->extensions) {
                    char partial[CMD_MAX_PATH];
                    cmd_copy_str(partial, sizeof(partial), norm);
                    for (size_t k = 3; partial[k] != '\0'; k++) {
                        if (partial[k] == '\\') {
                            partial[k] = '\0';
                            cmd_vfs_mkdir(st, partial);
                            partial[k] = '\\';
                        }
                    }
                }
                cmd_vfs_mkdir(st, norm);
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_RD: {
            bool recursive = false;
            int32_t err = CMD_ERR_SUCCESS;
            for (uint32_t i = 0; i < node->arg_count; i++) {
                if (cmd_stricmp(args[i], "/S") == 0) {
                    recursive = true;
                } else if (cmd_stricmp(args[i], "/Q") == 0) {
                    /* quiet */
                } else {
                    char norm[CMD_MAX_PATH];
                    cmd_normalize_path(st->cwd, args[i], norm, sizeof(norm));
                    int32_t idx = cmd_vfs_find(st, norm);
                    if (idx < 0 || !st->vfs[idx].is_dir) {
                        cmd_write_stderr(st, "The system cannot find the file specified.\n");
                        err = CMD_ERR_GENERAL;
                        continue;
                    }
                    size_t nlen = strlen(norm);
                    bool has_children = false;
                    for (uint32_t j = 0; j < st->vfs_count; j++) {
                        if (cmd_strnicmp(st->vfs[j].path, norm, nlen) == 0 &&
                            st->vfs[j].path[nlen] == '\\') {
                            has_children = true;
                            break;
                        }
                    }
                    if (has_children && !recursive) {
                        cmd_write_stderr(st, "The directory is not empty.\n");
                        err = CMD_ERR_GENERAL;
                        continue;
                    }
                    /* Delete matching subtree */
                    uint32_t j = 0;
                    while (j < st->vfs_count) {
                        if (cmd_stricmp(st->vfs[j].path, norm) == 0 ||
                            (cmd_strnicmp(st->vfs[j].path, norm, nlen) == 0 &&
                             st->vfs[j].path[nlen] == '\\')) {
                            cmd_vfs_delete(st, st->vfs[j].path);
                        } else {
                            j++;
                        }
                    }
                }
            }
            return err;
        }

        case ID_CMD_DIR: {
            bool bare = false;
            bool only_dirs = false;
            bool only_files = false;
            char spec[CMD_MAX_PATH];
            cmd_copy_str(spec, sizeof(spec), "*");

            for (uint32_t i = 0; i < node->arg_count; i++) {
                if (cmd_stricmp(args[i], "/B") == 0) {
                    bare = true;
                } else if (cmd_stricmp(args[i], "/A:D") == 0 || cmd_stricmp(args[i], "/AD") == 0) {
                    only_dirs = true;
                } else if (cmd_stricmp(args[i], "/A:-D") == 0 || cmd_stricmp(args[i], "/A-D") == 0) {
                    only_files = true;
                } else if (args[i][0] != '/') {
                    cmd_copy_str(spec, sizeof(spec), args[i]);
                    cmd_strip_outer_quotes(spec);
                }
            }

            char dir_path[CMD_MAX_PATH];
            char pattern[CMD_MAX_NAME];
            if (strchr(spec, '*') || strchr(spec, '?')) {
                if (strchr(spec, '\\') || strchr(spec, ':')) {
                    char full_spec[CMD_MAX_PATH];
                    cmd_normalize_path(st->cwd, spec, full_spec, sizeof(full_spec));
                    cmd_path_dirname(full_spec, dir_path, sizeof(dir_path));
                    cmd_copy_str(pattern, sizeof(pattern), cmd_path_basename(full_spec));
                } else {
                    cmd_copy_str(dir_path, sizeof(dir_path), st->cwd);
                    cmd_copy_str(pattern, sizeof(pattern), spec);
                }
            } else {
                char full[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, spec, full, sizeof(full));
                int32_t idx = cmd_vfs_find(st, full);
                if (idx >= 0 && st->vfs[idx].is_dir) {
                    cmd_copy_str(dir_path, sizeof(dir_path), full);
                    cmd_copy_str(pattern, sizeof(pattern), "*");
                } else {
                    cmd_path_dirname(full, dir_path, sizeof(dir_path));
                    cmd_copy_str(pattern, sizeof(pattern), cmd_path_basename(full));
                }
            }

            if (!bare) {
                char hdr[CMD_MAX_VAL];
                snprintf(hdr, sizeof(hdr),
                         " Volume in drive %c is %s\n Volume Serial Number is %s\n\n Directory of %s\n\n",
                         dir_path[0], st->vol_label, st->vol_serial, dir_path);
                cmd_write_stdout(st, hdr);
            }

            uint32_t file_count = 0;
            uint32_t dir_count = 0;
            uint32_t total_bytes = 0;

            for (uint32_t i = 0; i < st->vfs_count; i++) {
                if (cmd_stricmp(st->vfs[i].path, dir_path) == 0) {
                    continue;
                }
                char parent[CMD_MAX_PATH];
                cmd_path_dirname(st->vfs[i].path, parent, sizeof(parent));
                if (cmd_stricmp(parent, dir_path) != 0) {
                    continue;
                }
                if (only_dirs && !st->vfs[i].is_dir) continue;
                if (only_files && st->vfs[i].is_dir) continue;

                const char *base = cmd_path_basename(st->vfs[i].path);
                if (!cmd_wildcard_match(pattern, base)) {
                    continue;
                }
                if (st->vfs[i].is_dir) {
                    dir_count++;
                } else {
                    file_count++;
                    total_bytes += st->vfs[i].size;
                }
                if (bare) {
                    cmd_write_stdout(st, base);
                    cmd_write_stdout(st, "\n");
                } else {
                    char line[CMD_MAX_VAL];
                    if (st->vfs[i].is_dir) {
                        snprintf(line, sizeof(line), "%s    <DIR>          %s\n",
                                 st->vfs[i].timestamp, base);
                    } else {
                        snprintf(line, sizeof(line), "%s    %14u %s\n",
                                 st->vfs[i].timestamp, st->vfs[i].size, base);
                    }
                    cmd_write_stdout(st, line);
                }
            }

            if (file_count == 0 && dir_count == 0) {
                cmd_write_stderr(st, "File Not Found\n");
                return CMD_ERR_GENERAL;
            }
            if (!bare) {
                char ftr[128];
                snprintf(ftr, sizeof(ftr), "%16u File(s) %14u bytes\n%16u Dir(s)\n",
                         file_count, total_bytes, dir_count);
                cmd_write_stdout(st, ftr);
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_TYPE: {
            if (node->arg_count == 0) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            int32_t err = CMD_ERR_SUCCESS;
            for (uint32_t i = 0; i < node->arg_count; i++) {
                char full[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, args[i], full, sizeof(full));
                int32_t idx = cmd_vfs_find(st, full);
                if (idx < 0 || st->vfs[idx].is_dir) {
                    cmd_write_stderr(st, "The system cannot find the file specified.\n");
                    err = CMD_ERR_GENERAL;
                } else {
                    cmd_write_stdout(st, st->vfs[idx].data);
                }
            }
            return err;
        }

        case ID_CMD_COPY: {
            if (node->arg_count < 2) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            /* Skip /Y or /-Y switches */
            uint32_t ai = 0;
            while (ai < node->arg_count && args[ai][0] == '/') ai++;
            if (ai + 1 >= node->arg_count) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            char src_spec[CMD_MAX_VAL];
            cmd_copy_str(src_spec, sizeof(src_spec), args[ai]);
            char dst_full[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, args[ai + 1], dst_full, sizeof(dst_full));

            /* Support a+b concatenation */
            char combined[CMD_MAX_FILE_DATA];
            combined[0] = '\0';
            const char *p = src_spec;
            while (*p != '\0') {
                char part[CMD_MAX_PATH];
                size_t k = 0;
                while (*p != '\0' && *p != '+' && k + 1 < sizeof(part)) {
                    part[k++] = *p++;
                }
                part[k] = '\0';
                if (*p == '+') p++;

                char sfull[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, part, sfull, sizeof(sfull));
                int32_t sidx = cmd_vfs_find(st, sfull);
                if (sidx < 0 || st->vfs[sidx].is_dir) {
                    cmd_write_stderr(st, "The system cannot find the file specified.\n");
                    return CMD_ERR_GENERAL;
                }
                cmd_append_str(combined, sizeof(combined), st->vfs[sidx].data);
            }

            /* If dst is an existing directory, copy inside it */
            int32_t didx = cmd_vfs_find(st, dst_full);
            if (didx >= 0 && st->vfs[didx].is_dir) {
                char sfull[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, args[ai], sfull, sizeof(sfull));
                cmd_append_char(dst_full, sizeof(dst_full), '\\');
                cmd_append_str(dst_full, sizeof(dst_full), cmd_path_basename(sfull));
            }
            cmd_vfs_write_file(st, dst_full, combined, false);
            cmd_write_stdout(st, "        1 file(s) copied.\n");
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_DEL: {
            if (node->arg_count == 0) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            bool any_deleted = false;
            for (uint32_t i = 0; i < node->arg_count; i++) {
                if (args[i][0] == '/') continue;
                char full[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, args[i], full, sizeof(full));
                if (strchr(full, '*') || strchr(full, '?')) {
                    char dir_p[CMD_MAX_PATH];
                    cmd_path_dirname(full, dir_p, sizeof(dir_p));
                    const char *pat = cmd_path_basename(full);
                    uint32_t j = 0;
                    while (j < st->vfs_count) {
                        char parent[CMD_MAX_PATH];
                        cmd_path_dirname(st->vfs[j].path, parent, sizeof(parent));
                        if (!st->vfs[j].is_dir && cmd_stricmp(parent, dir_p) == 0 &&
                            cmd_wildcard_match(pat, cmd_path_basename(st->vfs[j].path))) {
                            cmd_vfs_delete(st, st->vfs[j].path);
                            any_deleted = true;
                        } else {
                            j++;
                        }
                    }
                } else {
                    int32_t idx = cmd_vfs_find(st, full);
                    if (idx >= 0 && !st->vfs[idx].is_dir) {
                        cmd_vfs_delete(st, full);
                        any_deleted = true;
                    }
                }
            }
            if (!any_deleted) {
                cmd_write_stderr(st, "Could Not Find file\n");
                return CMD_ERR_GENERAL;
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_REN: {
            if (node->arg_count < 2) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            char src_full[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, args[0], src_full, sizeof(src_full));
            int32_t idx = cmd_vfs_find(st, src_full);
            if (idx < 0) {
                cmd_write_stderr(st, "The system cannot find the file specified.\n");
                return CMD_ERR_GENERAL;
            }
            char parent[CMD_MAX_PATH];
            cmd_path_dirname(src_full, parent, sizeof(parent));
            char new_name[CMD_MAX_NAME];
            cmd_copy_str(new_name, sizeof(new_name), args[1]);
            cmd_strip_outer_quotes(new_name);

            char dst_full[CMD_MAX_PATH];
            cmd_copy_str(dst_full, sizeof(dst_full), parent);
            size_t plen = strlen(dst_full);
            if (plen > 0 && dst_full[plen - 1] != '\\') {
                cmd_append_char(dst_full, sizeof(dst_full), '\\');
            }
            cmd_append_str(dst_full, sizeof(dst_full), new_name);
            cmd_copy_str(st->vfs[idx].path, CMD_MAX_PATH, dst_full);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_MOVE: {
            uint32_t ai = 0;
            while (ai < node->arg_count && args[ai][0] == '/') ai++;
            if (ai + 1 >= node->arg_count) {
                cmd_write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            char src_full[CMD_MAX_PATH];
            char dst_full[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, args[ai], src_full, sizeof(src_full));
            cmd_normalize_path(st->cwd, args[ai + 1], dst_full, sizeof(dst_full));
            int32_t sidx = cmd_vfs_find(st, src_full);
            if (sidx < 0) {
                cmd_write_stderr(st, "The system cannot find the file specified.\n");
                return CMD_ERR_GENERAL;
            }
            int32_t didx = cmd_vfs_find(st, dst_full);
            if (didx >= 0 && st->vfs[didx].is_dir) {
                cmd_append_char(dst_full, sizeof(dst_full), '\\');
                cmd_append_str(dst_full, sizeof(dst_full), cmd_path_basename(src_full));
            }
            cmd_copy_str(st->vfs[sidx].path, CMD_MAX_PATH, dst_full);
            cmd_write_stdout(st, "        1 file(s) moved.\n");
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_CLS:
            st->cls_count++;
            cmd_clear_outputs(st);
            return CMD_ERR_SUCCESS;

        case ID_CMD_VER:
            cmd_write_stdout(st, "\n" CMD_PE_VERSION_STR "\n");
            return CMD_ERR_SUCCESS;

        case ID_CMD_TITLE:
            cmd_copy_str(st->title, sizeof(st->title), raw_args);
            return CMD_ERR_SUCCESS;

        case ID_CMD_COLOR: {
            if (node->arg_count == 0) {
                st->color_attr = st->default_color;
                return CMD_ERR_SUCCESS;
            }
            const char *s = args[0];
            size_t slen = strlen(s);
            if (slen == 0 || slen > 2) {
                return CMD_ERR_GENERAL;
            }
            uint16_t bg = 0, fg = 0;
            if (slen == 1) {
                if (!isxdigit((unsigned char)s[0])) return CMD_ERR_GENERAL;
                fg = (uint16_t)strtol(s, NULL, 16);
                bg = (st->color_attr >> 4) & 0x0Fu;
            } else {
                if (!isxdigit((unsigned char)s[0]) || !isxdigit((unsigned char)s[1])) {
                    return CMD_ERR_GENERAL;
                }
                uint16_t v = (uint16_t)strtol(s, NULL, 16);
                bg = (v >> 4) & 0x0Fu;
                fg = v & 0x0Fu;
            }
            if (bg == fg) {
                return CMD_ERR_GENERAL;
            }
            st->color_attr = (uint16_t)((bg << 4) | fg);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_PROMPT:
            if (node->arg_count == 0) {
                cmd_copy_str(st->prompt, sizeof(st->prompt), CMD_DEFAULT_PROMPT);
            } else {
                cmd_copy_str(st->prompt, sizeof(st->prompt), raw_args);
            }
            cmd_env_set(st, "PROMPT", st->prompt);
            return CMD_ERR_SUCCESS;

        case ID_CMD_PATH: {
            if (node->arg_count == 0) {
                char val[CMD_MAX_VAL];
                if (cmd_env_get_dynamic(st, "PATH", val, sizeof(val))) {
                    cmd_write_stdout(st, "PATH=");
                    cmd_write_stdout(st, val);
                    cmd_write_stdout(st, "\n");
                } else {
                    cmd_write_stdout(st, "(null)\n");
                }
            } else if (strcmp(raw_args, ";") == 0) {
                cmd_env_set(st, "PATH", "");
            } else {
                cmd_env_set(st, "PATH", raw_args);
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_EXIT: {
            bool batch_only = false;
            int32_t code = st->errorlevel;
            uint32_t ai = 0;
            if (ai < node->arg_count && cmd_stricmp(args[ai], "/B") == 0) {
                batch_only = true;
                ai++;
            }
            if (ai < node->arg_count) {
                int32_t parsed = 0;
                if (cmd_parse_int32(args[ai], &parsed)) {
                    code = parsed;
                }
            }
            st->exit_code = code;
            st->errorlevel = code;
            if (batch_only) {
                st->exit_batch_only = true;
                st->goto_pending = true;
                st->goto_eof = true;
            } else {
                st->exit_requested = true;
            }
            return code;
        }

        case ID_CMD_PAUSE:
            cmd_write_stdout(st, "Press any key to continue . . . \n");
            return CMD_ERR_SUCCESS;

        case ID_CMD_VERIFY:
            if (node->arg_count == 0) {
                cmd_write_stdout(st, st->verify_on ? "VERIFY is on.\n" : "VERIFY is off.\n");
            } else if (cmd_stricmp(args[0], "ON") == 0) {
                st->verify_on = true;
            } else if (cmd_stricmp(args[0], "OFF") == 0) {
                st->verify_on = false;
            }
            return CMD_ERR_SUCCESS;

        case ID_CMD_CHCP: {
            if (node->arg_count == 0) {
                char buf[64];
                snprintf(buf, sizeof(buf), "Active code page: %u\n", st->codepage);
                cmd_write_stdout(st, buf);
            } else {
                int32_t cp = 0;
                if (!cmd_parse_int32(args[0], &cp) || cp <= 0) {
                    cmd_write_stderr(st, "Invalid code page\n");
                    return CMD_ERR_GENERAL;
                }
                st->codepage = (uint32_t)cp;
                char buf[64];
                snprintf(buf, sizeof(buf), "Active code page: %u\n", st->codepage);
                cmd_write_stdout(st, buf);
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_VOL: {
            char buf[128];
            snprintf(buf, sizeof(buf),
                     " Volume in drive %c is %s\n Volume Serial Number is %s\n",
                     st->cwd[0], st->vol_label, st->vol_serial);
            cmd_write_stdout(st, buf);
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_DATE:
            cmd_write_stdout(st, st->current_date);
            cmd_write_stdout(st, "\n");
            return CMD_ERR_SUCCESS;

        case ID_CMD_TIME:
            cmd_write_stdout(st, st->current_time);
            cmd_write_stdout(st, "\n");
            return CMD_ERR_SUCCESS;

        case ID_CMD_ASSOC:
        case ID_CMD_FTYPE: {
            CmdAssocEntry *tbl = (id == ID_CMD_ASSOC) ? st->assocs : st->ftypes;
            uint32_t *cnt = (id == ID_CMD_ASSOC) ? &st->assoc_count : &st->ftype_count;
            if (node->arg_count == 0) {
                for (uint32_t i = 0; i < *cnt; i++) {
                    cmd_write_stdout(st, tbl[i].key);
                    cmd_write_stdout(st, "=");
                    cmd_write_stdout(st, tbl[i].value);
                    cmd_write_stdout(st, "\n");
                }
                return CMD_ERR_SUCCESS;
            }
            const char *eq = strchr(raw_args, '=');
            if (!eq) {
                for (uint32_t i = 0; i < *cnt; i++) {
                    if (cmd_stricmp(tbl[i].key, raw_args) == 0) {
                        cmd_write_stdout(st, tbl[i].key);
                        cmd_write_stdout(st, "=");
                        cmd_write_stdout(st, tbl[i].value);
                        cmd_write_stdout(st, "\n");
                        return CMD_ERR_SUCCESS;
                    }
                }
                return CMD_ERR_GENERAL;
            }
            char k[CMD_MAX_NAME];
            size_t klen = (size_t)(eq - raw_args);
            if (klen >= sizeof(k)) klen = sizeof(k) - 1;
            memcpy(k, raw_args, klen);
            k[klen] = '\0';
            const char *v = eq + 1;
            int32_t found = -1;
            for (uint32_t i = 0; i < *cnt; i++) {
                if (cmd_stricmp(tbl[i].key, k) == 0) { found = (int32_t)i; break; }
            }
            if (v[0] == '\0') {
                if (found >= 0) {
                    for (uint32_t i = (uint32_t)found; i + 1 < *cnt; i++) {
                        tbl[i] = tbl[i + 1];
                    }
                    (*cnt)--;
                }
            } else if (found >= 0) {
                cmd_copy_str(tbl[found].value, CMD_MAX_VAL, v);
            } else if (*cnt < CMD_MAX_ASSOC) {
                cmd_copy_str(tbl[*cnt].key, CMD_MAX_NAME, k);
                cmd_copy_str(tbl[*cnt].value, CMD_MAX_VAL, v);
                (*cnt)++;
            }
            return CMD_ERR_SUCCESS;
        }

        case ID_CMD_REM:
            return st->errorlevel;

        default: {
            cmd_write_stderr(st, "'");
            cmd_write_stderr(st, cmd_name);
            cmd_write_stderr(st, "' is not recognized as an internal or external command,\noperable program or batch file.\n");
            return CMD_ERR_NOT_RECOGNIZED;
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Redirection wrapper and AST execution                                     */
/* ------------------------------------------------------------------------- */

static int32_t cmd_exec_with_redirs(CmdState *st, const CmdAst *ast,
                                    int32_t node_id, bool is_simple) {
    const CmdNode *node = &ast->nodes[node_id];
    if (node->redir_count == 0) {
        return is_simple ? cmd_exec_simple(st, node)
                         : cmd_exec_node(st, ast, node->left);
    }

    /* Save output buffer positions and stdin */
    uint32_t saved_out_len = st->stdout_len;
    uint32_t saved_err_len = st->stderr_len;
    char saved_stdin[CMD_MAX_FILE_DATA];
    uint32_t saved_stdin_len = st->stdin_len;
    memcpy(saved_stdin, st->stdin_buf, saved_stdin_len + 1);

    /* Apply input redirections */
    for (uint32_t i = 0; i < node->redir_count; i++) {
        const CmdRedir *r = &node->redirs[i];
        if (r->kind == CMD_REDIR_IN) {
            if (cmd_stricmp(r->target, "NUL") == 0) {
                st->stdin_buf[0] = '\0';
                st->stdin_len = 0;
            } else {
                char full[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, r->target, full, sizeof(full));
                int32_t idx = cmd_vfs_find(st, full);
                if (idx < 0 || st->vfs[idx].is_dir) {
                    cmd_write_stderr(st, "The system cannot find the file specified.\n");
                    return CMD_ERR_GENERAL;
                }
                cmd_copy_str(st->stdin_buf, sizeof(st->stdin_buf), st->vfs[idx].data);
                st->stdin_len = (uint32_t)strlen(st->stdin_buf);
            }
        }
    }

    int32_t rc = is_simple ? cmd_exec_simple(st, node)
                           : cmd_exec_node(st, ast, node->left);

    /* Capture newly written stdout and stderr */
    char cap_out[CMD_MAX_OUTPUT];
    char cap_err[CMD_MAX_OUTPUT];
    cmd_copy_str(cap_out, sizeof(cap_out), st->stdout_buf + saved_out_len);
    cmd_copy_str(cap_err, sizeof(cap_err), st->stderr_buf + saved_err_len);

    bool out_redirected = false;
    bool err_redirected = false;
    bool err_to_out = false;
    bool out_to_err = false;

    for (uint32_t i = 0; i < node->redir_count; i++) {
        const CmdRedir *r = &node->redirs[i];
        if (r->kind == CMD_REDIR_DUP_OUT) {
            if (r->src_fd == 2 && r->dst_fd == 1) {
                err_to_out = true;
                err_redirected = true;
            } else if (r->src_fd == 1 && r->dst_fd == 2) {
                out_to_err = true;
                out_redirected = true;
            }
        }
    }

    if (err_to_out && cap_err[0] != '\0') {
        cmd_append_str(cap_out, sizeof(cap_out), cap_err);
        cap_err[0] = '\0';
    }
    if (out_to_err && cap_out[0] != '\0') {
        cmd_append_str(cap_err, sizeof(cap_err), cap_out);
        cap_out[0] = '\0';
    }

    for (uint32_t i = 0; i < node->redir_count; i++) {
        const CmdRedir *r = &node->redirs[i];
        if (r->kind == CMD_REDIR_OUT || r->kind == CMD_REDIR_APPEND) {
            bool append = (r->kind == CMD_REDIR_APPEND);
            const char *payload = (r->src_fd == 2) ? cap_err : cap_out;
            if (r->src_fd == 2) err_redirected = true;
            else out_redirected = true;

            if (cmd_stricmp(r->target, "NUL") != 0) {
                char full[CMD_MAX_PATH];
                cmd_normalize_path(st->cwd, r->target, full, sizeof(full));
                cmd_vfs_write_file(st, full, payload, append);
            }
        }
    }

    /* Restore non-redirected streams */
    st->stdout_len = saved_out_len;
    st->stdout_buf[saved_out_len] = '\0';
    if (!out_redirected) {
        cmd_write_stdout(st, cap_out);
    }

    st->stderr_len = saved_err_len;
    st->stderr_buf[saved_err_len] = '\0';
    if (!err_redirected) {
        cmd_write_stderr(st, cap_err);
    }

    memcpy(st->stdin_buf, saved_stdin, saved_stdin_len + 1);
    st->stdin_len = saved_stdin_len;
    return rc;
}

static bool cmd_eval_if_cond(CmdState *st, const CmdNode *node) {
    char lhs[CMD_MAX_VAL];
    char rhs[CMD_MAX_VAL];
    cmd_expand_delayed(st, node->if_lhs, lhs, sizeof(lhs));
    cmd_expand_delayed(st, node->if_rhs, rhs, sizeof(rhs));

    bool cond = false;
    switch (node->if_cond) {
        case CMD_IF_ERRORLEVEL: {
            int32_t n = 0;
            if (cmd_parse_int32(lhs, &n)) {
                cond = (st->errorlevel >= n);
            }
            break;
        }
        case CMD_IF_EXIST: {
            char full[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, lhs, full, sizeof(full));
            if (strchr(full, '*') || strchr(full, '?')) {
                char dir_p[CMD_MAX_PATH];
                cmd_path_dirname(full, dir_p, sizeof(dir_p));
                const char *pat = cmd_path_basename(full);
                for (uint32_t i = 0; i < st->vfs_count; i++) {
                    char parent[CMD_MAX_PATH];
                    cmd_path_dirname(st->vfs[i].path, parent, sizeof(parent));
                    if (cmd_stricmp(parent, dir_p) == 0 &&
                        cmd_wildcard_match(pat, cmd_path_basename(st->vfs[i].path))) {
                        cond = true;
                        break;
                    }
                }
            } else {
                cond = (cmd_vfs_find(st, full) >= 0);
            }
            break;
        }
        case CMD_IF_DEFINED: {
            char tmp[CMD_MAX_VAL];
            cond = cmd_env_get_dynamic(st, lhs, tmp, sizeof(tmp));
            break;
        }
        case CMD_IF_EQ_EQ:
            cond = node->if_ignore_case ? (cmd_stricmp(lhs, rhs) == 0)
                                        : (strcmp(lhs, rhs) == 0);
            break;
        default: {
            /* EQU/NEQ/LSS/LEQ/GTR/GEQ: numeric if both parse as int32, else string */
            int32_t la = 0, rb = 0;
            int cmp = 0;
            if (cmd_parse_int32(lhs, &la) && cmd_parse_int32(rhs, &rb)) {
                cmp = (la < rb) ? -1 : ((la > rb) ? 1 : 0);
            } else {
                cmp = node->if_ignore_case ? cmd_stricmp(lhs, rhs) : strcmp(lhs, rhs);
            }
            switch (node->if_cond) {
                case CMD_IF_EQU: cond = (cmp == 0); break;
                case CMD_IF_NEQ: cond = (cmp != 0); break;
                case CMD_IF_LSS: cond = (cmp < 0); break;
                case CMD_IF_LEQ: cond = (cmp <= 0); break;
                case CMD_IF_GTR: cond = (cmp > 0); break;
                case CMD_IF_GEQ: cond = (cmp >= 0); break;
                default: break;
            }
            break;
        }
    }
    return node->if_not ? !cond : cond;
}

static void cmd_push_for_var(CmdState *st, char var_char, const char *val) {
    if (st->for_var_count < CMD_MAX_FOR_VARS) {
        CmdForBinding *b = &st->for_vars[st->for_var_count++];
        b->var_char = var_char;
        cmd_copy_str(b->value, CMD_MAX_VAL, val);
        b->active = true;
    }
}

static void cmd_pop_for_vars(CmdState *st, uint32_t saved_count) {
    st->for_var_count = saved_count;
}

static int32_t cmd_exec_for_body(CmdState *st, const CmdAst *ast, int32_t body_id) {
    /* Re-expand FOR variables inside simple command or recursively execute */
    if (body_id < 0) return st->errorlevel;
    const CmdNode *bn = &ast->nodes[body_id];
    if (bn->kind == CMD_NODE_SIMPLE) {
        CmdNode copy = *bn;
        char tmp[CMD_MAX_LINE];
        cmd_expand_percent(st, copy.cmd_name, tmp, sizeof(tmp));
        cmd_copy_str(copy.cmd_name, sizeof(copy.cmd_name), tmp);
        cmd_expand_percent(st, copy.raw_args, tmp, sizeof(tmp));
        cmd_copy_str(copy.raw_args, sizeof(copy.raw_args), tmp);
        for (uint32_t i = 0; i < copy.arg_count; i++) {
            cmd_expand_percent(st, copy.args[i], tmp, sizeof(tmp));
            cmd_copy_str(copy.args[i], CMD_MAX_VAL, tmp);
        }
        CmdAst sub = *ast;
        sub.nodes[body_id] = copy;
        return cmd_exec_node(st, &sub, body_id);
    }
    return cmd_exec_node(st, ast, body_id);
}

static int32_t cmd_exec_for(CmdState *st, const CmdAst *ast, const CmdNode *node) {
    uint32_t saved_for = st->for_var_count;
    int32_t rc = st->errorlevel;

    if (node->for_mode == CMD_FOR_RANGE) {
        /* FOR /L %i IN (start,step,end) */
        int32_t vals[3] = { 0, 1, 0 };
        uint32_t vi = 0;
        const char *p = node->for_set;
        while (*p != '\0' && vi < 3) {
            while (*p && (cmd_is_delim(*p))) p++;
            if (*p == '\0') break;
            char tok[32];
            size_t k = 0;
            while (*p && !cmd_is_delim(*p) && k + 1 < sizeof(tok)) {
                tok[k++] = *p++;
            }
            tok[k] = '\0';
            vals[vi++] = (int32_t)strtol(tok, NULL, 0);
        }
        int32_t start = vals[0], step = vals[1], end = vals[2];
        if (step == 0) {
            return rc;
        }
        for (int32_t v = start;
             (step > 0) ? (v <= end) : (v >= end);
             v += step) {
            char num[32];
            snprintf(num, sizeof(num), "%d", v);
            cmd_push_for_var(st, node->for_var, num);
            rc = cmd_exec_for_body(st, ast, node->left);
            cmd_pop_for_vars(st, saved_for);
            if (st->exit_requested || st->goto_pending) break;
        }
        return rc;
    }

    if (node->for_mode == CMD_FOR_FILE) {
        /* FOR /F ["options"] %i IN ("string" | 'command' | file) */
        char delims[64] = " \t";
        char eol = ';';
        uint32_t skip = 0;
        uint32_t tok_idx[8] = { 1, 0, 0, 0, 0, 0, 0, 0 };
        uint32_t tok_cnt = 1;
        bool tok_star = false;
        bool usebackq = false;

        /* Parse FOR /F options */
        const char *op = node->for_opts;
        while (*op != '\0') {
            while (*op == ' ' || *op == '\t') op++;
            if (cmd_strnicmp(op, "usebackq", 8) == 0) {
                usebackq = true;
                op += 8;
            } else if (cmd_strnicmp(op, "skip=", 5) == 0) {
                op += 5;
                skip = (uint32_t)strtol(op, NULL, 10);
                while (*op && *op != ' ' && *op != '\t') op++;
            } else if (cmd_strnicmp(op, "eol=", 4) == 0) {
                op += 4;
                if (*op) eol = *op++;
            } else if (cmd_strnicmp(op, "delims=", 7) == 0) {
                op += 7;
                size_t di = 0;
                while (*op != '\0' && di + 1 < sizeof(delims)) {
                    if (*op == ' ' && (cmd_strnicmp(op + 1, "tokens=", 7) == 0 ||
                                       cmd_strnicmp(op + 1, "skip=", 5) == 0 ||
                                       cmd_strnicmp(op + 1, "eol=", 4) == 0 ||
                                       cmd_strnicmp(op + 1, "usebackq", 8) == 0)) {
                        break;
                    }
                    delims[di++] = *op++;
                }
                delims[di] = '\0';
            } else if (cmd_strnicmp(op, "tokens=", 7) == 0) {
                op += 7;
                tok_cnt = 0;
                while (*op && *op != ' ' && *op != '\t' && tok_cnt < 8) {
                    if (*op == '*') {
                        tok_star = true;
                        op++;
                        break;
                    }
                    if (*op >= '1' && *op <= '9') {
                        uint32_t a = (uint32_t)strtol(op, (char **)&op, 10);
                        if (*op == '-') {
                            op++;
                            uint32_t b = (uint32_t)strtol(op, (char **)&op, 10);
                            for (uint32_t x = a; x <= b && tok_cnt < 8; x++) {
                                tok_idx[tok_cnt++] = x;
                            }
                        } else {
                            tok_idx[tok_cnt++] = a;
                        }
                    } else {
                        op++;
                    }
                }
                if (tok_cnt == 0 && !tok_star) {
                    tok_idx[0] = 1;
                    tok_cnt = 1;
                }
            } else {
                while (*op && *op != ' ' && *op != '\t') op++;
            }
        }

        /* Resolve input text from string literal, command, or file */
        char input_text[CMD_MAX_FILE_DATA];
        input_text[0] = '\0';
        const char *set_p = cmd_trim_left(node->for_set);
        char set_trim[CMD_MAX_LINE];
        cmd_copy_str(set_trim, sizeof(set_trim), set_p);
        cmd_trim_right(set_trim);
        size_t slen = strlen(set_trim);

        if ((!usebackq && slen >= 2 && set_trim[0] == '"' && set_trim[slen - 1] == '"') ||
            (usebackq && slen >= 2 && set_trim[0] == '\'' && set_trim[slen - 1] == '\'')) {
            set_trim[slen - 1] = '\0';
            cmd_copy_str(input_text, sizeof(input_text), set_trim + 1);
        } else if ((!usebackq && slen >= 2 && set_trim[0] == '\'' && set_trim[slen - 1] == '\'') ||
                   (usebackq && slen >= 2 && set_trim[0] == '`' && set_trim[slen - 1] == '`')) {
            set_trim[slen - 1] = '\0';
            uint32_t saved_out = st->stdout_len;
            cmd_execute_line(st, set_trim + 1);
            cmd_copy_str(input_text, sizeof(input_text), st->stdout_buf + saved_out);
            st->stdout_len = saved_out;
            st->stdout_buf[saved_out] = '\0';
        } else {
            cmd_strip_outer_quotes(set_trim);
            char full[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, set_trim, full, sizeof(full));
            int32_t idx = cmd_vfs_find(st, full);
            if (idx >= 0 && !st->vfs[idx].is_dir) {
                cmd_copy_str(input_text, sizeof(input_text), st->vfs[idx].data);
            }
        }

        /* Iterate lines */
        const char *lp = input_text;
        uint32_t line_num = 0;
        while (*lp != '\0') {
            char line[CMD_MAX_LINE];
            size_t li = 0;
            while (*lp != '\0' && *lp != '\n' && li + 1 < sizeof(line)) {
                if (*lp != '\r') line[li++] = *lp;
                lp++;
            }
            if (*lp == '\n') lp++;
            line[li] = '\0';

            if (line_num < skip) {
                line_num++;
                continue;
            }
            line_num++;
            if (line[0] == '\0' || line[0] == eol) {
                continue;
            }

            /* Split line into tokens by delims */
            char fields[16][CMD_MAX_VAL];
            const char *field_rest[16];
            uint32_t fcnt = 0;
            const char *fp = line;
            while (*fp != '\0' && fcnt < 16) {
                while (*fp != '\0' && delims[0] != '\0' && strchr(delims, *fp) != NULL) {
                    fp++;
                }
                if (*fp == '\0') break;
                field_rest[fcnt] = fp;
                size_t k = 0;
                while (*fp != '\0' && (delims[0] == '\0' || strchr(delims, *fp) == NULL) &&
                       k + 1 < CMD_MAX_VAL) {
                    fields[fcnt][k++] = *fp++;
                }
                fields[fcnt][k] = '\0';
                fcnt++;
            }
            if (fcnt == 0) continue;

            char cur_var = node->for_var;
            uint32_t max_used = 0;
            for (uint32_t ti = 0; ti < tok_cnt; ti++) {
                uint32_t idx1 = tok_idx[ti];
                if (idx1 > max_used) max_used = idx1;
                const char *val = (idx1 >= 1 && idx1 <= fcnt) ? fields[idx1 - 1] : "";
                cmd_push_for_var(st, cur_var++, val);
            }
            if (tok_star) {
                const char *rest = (max_used < fcnt) ? field_rest[max_used] : "";
                cmd_push_for_var(st, cur_var, rest);
            }
            rc = cmd_exec_for_body(st, ast, node->left);
            cmd_pop_for_vars(st, saved_for);
            if (st->exit_requested || st->goto_pending) break;
        }
        return rc;
    }

    /* Plain FOR or FOR /D */
    const char *p = node->for_set;
    while (*p != '\0') {
        while (*p && cmd_is_delim(*p)) p++;
        if (*p == '\0') break;
        char item[CMD_MAX_VAL];
        size_t k = 0;
        bool in_q = false;
        while (*p != '\0' && k + 1 < sizeof(item)) {
            if (*p == '"') {
                in_q = !in_q;
                item[k++] = *p++;
            } else if (!in_q && cmd_is_delim(*p)) {
                break;
            } else {
                item[k++] = *p++;
            }
        }
        item[k] = '\0';

        if (strchr(item, '*') || strchr(item, '?')) {
            char full[CMD_MAX_PATH];
            cmd_normalize_path(st->cwd, item, full, sizeof(full));
            char dir_p[CMD_MAX_PATH];
            cmd_path_dirname(full, dir_p, sizeof(dir_p));
            const char *pat = cmd_path_basename(full);
            for (uint32_t i = 0; i < st->vfs_count; i++) {
                if (node->for_mode == CMD_FOR_DIR && !st->vfs[i].is_dir) continue;
                if (node->for_mode == CMD_FOR_PLAIN && st->vfs[i].is_dir) continue;
                char parent[CMD_MAX_PATH];
                cmd_path_dirname(st->vfs[i].path, parent, sizeof(parent));
                if (cmd_stricmp(parent, dir_p) == 0 &&
                    cmd_wildcard_match(pat, cmd_path_basename(st->vfs[i].path))) {
                    cmd_push_for_var(st, node->for_var, cmd_path_basename(st->vfs[i].path));
                    rc = cmd_exec_for_body(st, ast, node->left);
                    cmd_pop_for_vars(st, saved_for);
                    if (st->exit_requested || st->goto_pending) return rc;
                }
            }
        } else {
            cmd_push_for_var(st, node->for_var, item);
            rc = cmd_exec_for_body(st, ast, node->left);
            cmd_pop_for_vars(st, saved_for);
            if (st->exit_requested || st->goto_pending) break;
        }
    }
    return rc;
}

static int32_t cmd_exec_node(CmdState *st, const CmdAst *ast, int32_t node_id) {
    if (node_id < 0 || (uint32_t)node_id >= ast->count) {
        return st->errorlevel;
    }
    const CmdNode *node = &ast->nodes[node_id];
    int32_t rc = st->errorlevel;

    switch (node->kind) {
        case CMD_NODE_REM:
            return st->errorlevel;

        case CMD_NODE_SIMPLE:
            rc = cmd_exec_with_redirs(st, ast, node_id, true);
            st->errorlevel = rc;
            return rc;

        case CMD_NODE_PAREN:
            rc = cmd_exec_with_redirs(st, ast, node_id, false);
            st->errorlevel = rc;
            return rc;

        case CMD_NODE_SEQ:
            rc = cmd_exec_node(st, ast, node->left);
            if (!st->exit_requested && !st->goto_pending) {
                rc = cmd_exec_node(st, ast, node->right);
            }
            return rc;

        case CMD_NODE_AND:
            rc = cmd_exec_node(st, ast, node->left);
            if (rc == 0 && !st->exit_requested && !st->goto_pending) {
                rc = cmd_exec_node(st, ast, node->right);
            }
            return rc;

        case CMD_NODE_OR:
            rc = cmd_exec_node(st, ast, node->left);
            if (rc != 0 && !st->exit_requested && !st->goto_pending) {
                rc = cmd_exec_node(st, ast, node->right);
            }
            return rc;

        case CMD_NODE_PIPE: {
            uint32_t saved_out = st->stdout_len;
            cmd_exec_node(st, ast, node->left);
            char pipe_data[CMD_MAX_FILE_DATA];
            cmd_copy_str(pipe_data, sizeof(pipe_data), st->stdout_buf + saved_out);
            st->stdout_len = saved_out;
            st->stdout_buf[saved_out] = '\0';

            char saved_in[CMD_MAX_FILE_DATA];
            uint32_t saved_in_len = st->stdin_len;
            memcpy(saved_in, st->stdin_buf, saved_in_len + 1);

            cmd_copy_str(st->stdin_buf, sizeof(st->stdin_buf), pipe_data);
            st->stdin_len = (uint32_t)strlen(st->stdin_buf);

            rc = cmd_exec_node(st, ast, node->right);

            memcpy(st->stdin_buf, saved_in, saved_in_len + 1);
            st->stdin_len = saved_in_len;
            st->errorlevel = rc;
            return rc;
        }

        case CMD_NODE_IF:
            if (cmd_eval_if_cond(st, node)) {
                rc = cmd_exec_node(st, ast, node->left);
            } else if (node->else_branch >= 0) {
                rc = cmd_exec_node(st, ast, node->else_branch);
            }
            return rc;

        case CMD_NODE_FOR:
            return cmd_exec_for(st, ast, node);
    }
    return rc;
}

/* ------------------------------------------------------------------------- */
/* Line execution and batch script runner                                    */
/* ------------------------------------------------------------------------- */

int32_t cmd_execute_line(CmdState *st, const char *line) {
    if (!line) {
        return st->errorlevel;
    }
    const char *trimmed = cmd_trim_left(line);
    if (trimmed[0] == '\0' || trimmed[0] == '\r' || trimmed[0] == '\n') {
        return st->errorlevel;
    }
    /* Labels start with ':' */
    if (trimmed[0] == ':') {
        return st->errorlevel;
    }

    char expanded[CMD_MAX_LINE];
    cmd_expand_percent(st, line, expanded, sizeof(expanded));

    CmdAst ast;
    cmd_parse_line(expanded, &ast);
    if (ast.has_error) {
        cmd_write_stderr(st, ast.error_msg);
        cmd_write_stderr(st, "\n");
        st->errorlevel = CMD_ERR_GENERAL;
        return CMD_ERR_GENERAL;
    }
    if (ast.root < 0) {
        return st->errorlevel;
    }
    return cmd_exec_node(st, &ast, ast.root);
}

int32_t cmd_run_batch(CmdState *st, const char *script,
                      const char *arg0, const char *args_line) {
    /* Split script into lines */
    char lines[CMD_MAX_BATCH_LINES][CMD_MAX_LINE];
    uint32_t line_count = 0;
    const char *p = script ? script : "";
    while (*p != '\0' && line_count < CMD_MAX_BATCH_LINES) {
        size_t i = 0;
        while (*p != '\0' && *p != '\n' && i + 1 < CMD_MAX_LINE) {
            if (*p != '\r') lines[line_count][i++] = *p;
            p++;
        }
        if (*p == '\n') p++;
        lines[line_count][i] = '\0';
        line_count++;
    }

    bool prev_batch = st->in_batch;
    st->in_batch = true;
    st->exit_batch_only = false;
    st->goto_pending = false;
    st->goto_eof = false;
    st->call_depth = 0;

    for (int k = 0; k < 10; k++) {
        st->batch_args[k][0] = '\0';
    }
    cmd_copy_str(st->batch_args[0], CMD_MAX_VAL, arg0 ? arg0 : "script.bat");
    cmd_copy_str(st->batch_all_args, CMD_MAX_LINE, args_line ? args_line : "");

    if (args_line) {
        CmdTokenList atoks;
        cmd_tokenize(args_line, &atoks);
        uint32_t ai = 1;
        for (uint32_t i = 0; i < atoks.count && ai < 10; i++) {
            if (atoks.items[i].kind == CMD_TOK_WORD) {
                cmd_copy_str(st->batch_args[ai++], CMD_MAX_VAL, atoks.items[i].text);
            }
        }
    }

    uint32_t pc = 0;
    uint32_t steps = 0;
    while (pc < line_count && !st->exit_requested && steps < CMD_MAX_BATCH_STEPS) {
        steps++;
        const char *cur = cmd_trim_left(lines[pc]);
        if (cur[0] == '\0' || cur[0] == ':') {
            pc++;
            continue;
        }

        uint32_t prev_call_depth = st->call_depth;
        cmd_execute_line(st, lines[pc]);

        if (st->exit_requested) {
            break;
        }

        if (st->goto_pending) {
            st->goto_pending = false;
            if (st->call_depth > prev_call_depth) {
                /* CALL :label pushed a frame; record return line */
                st->call_stack[st->call_depth - 1].return_line = pc + 1;
            }
            if (st->goto_eof) {
                st->goto_eof = false;
                if (st->call_depth > 0) {
                    CmdCallFrame *cf = &st->call_stack[--st->call_depth];
                    for (int k = 0; k < 10; k++) {
                        cmd_copy_str(st->batch_args[k], CMD_MAX_VAL, cf->args[k]);
                    }
                    cmd_copy_str(st->batch_all_args, CMD_MAX_LINE, cf->all_args);
                    pc = cf->return_line;
                    continue;
                }
                break;
            }
            /* Find :label */
            bool found = false;
            for (uint32_t li = 0; li < line_count; li++) {
                const char *lp = cmd_trim_left(lines[li]);
                if (lp[0] == ':') {
                    lp++;
                    char lname[CMD_MAX_NAME];
                    size_t k = 0;
                    while (lp[k] != '\0' && lp[k] != ' ' && lp[k] != '\t' &&
                           k + 1 < sizeof(lname)) {
                        lname[k] = lp[k];
                        k++;
                    }
                    lname[k] = '\0';
                    if (cmd_stricmp(lname, st->goto_label) == 0) {
                        pc = li + 1;
                        found = true;
                        break;
                    }
                }
            }
            if (!found) {
                cmd_write_stderr(st, "The system cannot find the batch label specified - ");
                cmd_write_stderr(st, st->goto_label);
                cmd_write_stderr(st, "\n");
                st->errorlevel = CMD_ERR_GENERAL;
                break;
            }
            continue;
        }

        pc++;
        if (pc >= line_count && st->call_depth > 0) {
            CmdCallFrame *cf = &st->call_stack[--st->call_depth];
            for (int k = 0; k < 10; k++) {
                cmd_copy_str(st->batch_args[k], CMD_MAX_VAL, cf->args[k]);
            }
            cmd_copy_str(st->batch_all_args, CMD_MAX_LINE, cf->all_args);
            pc = cf->return_line;
        }
    }

    st->in_batch = prev_batch;
    return st->errorlevel;
}

/* ------------------------------------------------------------------------- */
/* Win32 console message / Ctrl-event dispatch                               */
/* ------------------------------------------------------------------------- */

int32_t cmd_console_proc(CmdState *st, uint32_t msg, uint32_t wparam, uint32_t lparam) {
    (void)lparam;
    switch (msg) {
        case WM_CREATE:
            cmd_write_stdout(st, CMD_PE_VERSION_STR "\n" CMD_COPYRIGHT_STR "\n\n");
            return 0;

        case WM_CHAR: {
            uint32_t ch = wparam & 0xFFu;
            if (ch == VK_RETURN) {
                st->input_line[st->input_len] = '\0';
                char line_copy[CMD_MAX_LINE];
                cmd_copy_str(line_copy, sizeof(line_copy), st->input_line);
                st->input_len = 0;
                st->input_line[0] = '\0';
                return cmd_execute_line(st, line_copy);
            }
            if (ch == VK_BACK) {
                if (st->input_len > 0) {
                    st->input_len--;
                    st->input_line[st->input_len] = '\0';
                }
                return 0;
            }
            if (ch == VK_ESCAPE) {
                st->input_len = 0;
                st->input_line[0] = '\0';
                return 0;
            }
            if (ch >= 0x20u && st->input_len + 1 < CMD_MAX_LINE) {
                st->input_line[st->input_len++] = (char)ch;
                st->input_line[st->input_len] = '\0';
            }
            return 0;
        }

        case WM_CLOSE:
            st->exit_requested = true;
            return 0;

        default:
            return 0;
    }
}

bool cmd_ctrl_handler(CmdState *st, uint32_t ctrl_type) {
    switch (ctrl_type) {
        case CTRL_C_EVENT:
        case CTRL_BREAK_EVENT:
            st->ctrl_c_pending = true;
            st->input_len = 0;
            st->input_line[0] = '\0';
            cmd_write_stdout(st, "^C\n");
            return true;

        case CTRL_CLOSE_EVENT:
        case CTRL_LOGOFF_EVENT:
        case CTRL_SHUTDOWN_EVENT:
            st->exit_requested = true;
            return true;

        default:
            return false;
    }
}
