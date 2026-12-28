/*
 * Standalone freestanding C -> WASM port of NT 5.1 help.exe command-help
 * lookup engine, message table, argument parser, and formatter.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/help/help.c
 *   base/fs/utils/help/msg.mc
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Message IDs from base/fs/utils/help/msg.mc */
#define HELP_USAGE_MESSAGE              0x5A4Du
#define HELP_NOT_FOUND_MESSAGE          0x5A4Eu
#define HELP_HEADER_MESSAGE             0x5A4Fu
#define HELP_FIRST_HELP_MESSAGE         HELP_HEADER_MESSAGE
#define HELP_FIRST_COMMAND_HELP_MESSAGE 0x5A50u /* HELP_ASSOC_HELP_MESSAGE */

/* NT 5.1 MAX_PATH used for CommandString[MAX_PATH] in DisplaySingleHelp */
#define HELP_MAX_PATH                   260u

/* Lookup / dispatch result modes matching wmain() in help.c */
#define HELP_MODE_NONE                  0u
#define HELP_MODE_FULL                  1u
#define HELP_MODE_SINGLE                2u
#define HELP_MODE_USAGE                 3u
#define HELP_MODE_NOT_FOUND             4u

/* Invalid command table index sentinel */
#define HELP_INDEX_NONE                 0xFFFFFFFFu

/* Topic classification categories for deterministic grouping */
#define HELP_TOPIC_UNKNOWN              0u
#define HELP_TOPIC_FILESYSTEM           1u
#define HELP_TOPIC_DISK                 2u
#define HELP_TOPIC_BATCH                3u
#define HELP_TOPIC_CONSOLE              4u
#define HELP_TOPIC_TEXT                 5u
#define HELP_TOPIC_SYSTEM               6u
#define HELP_TOPIC_ENV                  7u
#define HELP_TOPIC_HELP                 8u
#define HELP_TOPIC_COUNT                9u

#define HELP_INPUT_CAP                  512u
#define HELP_OUTPUT_CAP                 8192u
#define HELP_CMD_CAP                    260u
#define HELP_SPAWN_CAP                  264u

/* Static buffers to keep well under the 64 KiB wasm stack. */
static uint8_t g_input_buf[HELP_INPUT_CAP];
static uint8_t g_output_buf[HELP_OUTPUT_CAP];
static uint8_t g_cmd_buf[HELP_CMD_CAP];
static uint8_t g_spawn_buf[HELP_SPAWN_CAP];

static uint32_t g_output_len;
static uint32_t g_spawn_len;
static uint32_t g_last_mode;
static uint32_t g_last_msg_id;
static uint32_t g_last_index;
static uint32_t g_last_argc;
static uint32_t g_stat_lookups;
static uint32_t g_stat_hits;
static uint32_t g_stat_misses;

typedef struct {
    uint32_t msg_id;
    uint32_t topic;
    const char *line;
} HelpEntry;

static const char g_usage_msg[] =
    "Provides help information for Windows XP commands.\n"
    "\n"
    "HELP [command]\n"
    "\n"
    "    command - displays help information on that command.\n";

static const char g_not_found_msg[] =
    "This command is not supported by the help utility.  Try \"x /?\".\n";

static const char g_header_msg[] =
    "For more information on a specific command, type HELP command-name\n";

/*
 * Exact command table from base/fs/utils/help/msg.mc.
 * In help.c DisplaySingleHelp(), each message begins with the command name
 * followed by a space (0x20), allowing prefix match + space terminator check.
 */
static const HelpEntry g_commands[] = {
    { 0x5A50u, HELP_TOPIC_FILESYSTEM, "ASSOC    Displays or modifies file extension associations." },
    { 0x5A51u, HELP_TOPIC_SYSTEM,     "AT       Schedules commands and programs to run on a computer." },
    { 0x5A52u, HELP_TOPIC_FILESYSTEM, "ATTRIB   Displays or changes file attributes." },
    { 0x5A53u, HELP_TOPIC_SYSTEM,     "BREAK    Sets or clears extended CTRL+C checking." },
    { 0x5A54u, HELP_TOPIC_FILESYSTEM, "CACLS    Displays or modifies access control lists (ACLs) of files." },
    { 0x5A55u, HELP_TOPIC_BATCH,      "CALL     Calls one batch program from another." },
    { 0x5A56u, HELP_TOPIC_FILESYSTEM, "CD       Displays the name of or changes the current directory." },
    { 0x5A57u, HELP_TOPIC_CONSOLE,    "CHCP     Displays or sets the active code page number." },
    { 0x5A58u, HELP_TOPIC_FILESYSTEM, "CHDIR    Displays the name of or changes the current directory." },
    { 0x5A59u, HELP_TOPIC_DISK,       "CHKDSK   Checks a disk and displays a status report." },
    { 0x5A5Au, HELP_TOPIC_DISK,       "CHKNTFS  Displays or modifies the checking of disk at boot time." },
    { 0x5A5Bu, HELP_TOPIC_CONSOLE,    "CLS      Clears the screen." },
    { 0x5A5Cu, HELP_TOPIC_SYSTEM,     "CMD      Starts a new instance of the Windows command interpreter." },
    { 0x5A5Du, HELP_TOPIC_CONSOLE,    "COLOR    Sets the default console foreground and background colors." },
    { 0x5A5Eu, HELP_TOPIC_FILESYSTEM, "COMP     Compares the contents of two files or sets of files." },
    { 0x5A5Fu, HELP_TOPIC_FILESYSTEM, "COMPACT  Displays or alters the compression of files on NTFS partitions." },
    { 0x5A60u, HELP_TOPIC_DISK,       "CONVERT  Converts FAT volumes to NTFS.  You cannot convert the current drive." },
    { 0x5A61u, HELP_TOPIC_FILESYSTEM, "COPY     Copies one or more files to another location." },
    { 0x5A62u, HELP_TOPIC_SYSTEM,     "DATE     Displays or sets the date." },
    { 0x5A63u, HELP_TOPIC_FILESYSTEM, "DEL      Deletes one or more files." },
    { 0x5A64u, HELP_TOPIC_FILESYSTEM, "DIR      Displays a list of files and subdirectories in a directory." },
    { 0x5A65u, HELP_TOPIC_DISK,       "DISKCOMP Compares the contents of two floppy disks." },
    { 0x5A66u, HELP_TOPIC_DISK,       "DISKCOPY Copies the contents of one floppy disk to another." },
    { 0x5A67u, HELP_TOPIC_CONSOLE,    "DOSKEY   Edits command lines, recalls Windows commands, and creates macros." },
    { 0x5A68u, HELP_TOPIC_BATCH,      "ECHO     Displays messages, or turns command echoing on or off." },
    { 0x5A69u, HELP_TOPIC_BATCH,      "ENDLOCAL Ends localization of environment changes in a batch file." },
    { 0x5A6Au, HELP_TOPIC_FILESYSTEM, "ERASE    Deletes one or more files." },
    { 0x5A6Bu, HELP_TOPIC_SYSTEM,     "EXIT     Quits the CMD.EXE program (command interpreter)." },
    { 0x5A6Cu, HELP_TOPIC_TEXT,       "FC       Compares two files or sets of files, and displays the differences between them." },
    { 0x5A6Du, HELP_TOPIC_TEXT,       "FIND     Searches for a text string in a file or files." },
    { 0x5A6Eu, HELP_TOPIC_TEXT,       "FINDSTR  Searches for strings in files." },
    { 0x5A6Fu, HELP_TOPIC_BATCH,      "FOR      Runs a specified command for each file in a set of files." },
    { 0x5A70u, HELP_TOPIC_DISK,       "FORMAT   Formats a disk for use with Windows." },
    { 0x5A71u, HELP_TOPIC_FILESYSTEM, "FTYPE    Displays or modifies file types used in file extension associations." },
    { 0x5A72u, HELP_TOPIC_BATCH,      "GOTO     Directs the Windows command interpreter to a labeled line in a batch program." },
    { 0x5A73u, HELP_TOPIC_CONSOLE,    "GRAFTABL Enables Windows to display an extended character set in graphics mode." },
    { 0x5A74u, HELP_TOPIC_HELP,       "HELP     Provides Help information for Windows commands." },
    { 0x5A75u, HELP_TOPIC_BATCH,      "IF       Performs conditional processing in batch programs." },
    { 0x5A76u, HELP_TOPIC_DISK,       "LABEL    Creates, changes, or deletes the volume label of a disk." },
    { 0x5A77u, HELP_TOPIC_FILESYSTEM, "MD       Creates a directory." },
    { 0x5A78u, HELP_TOPIC_FILESYSTEM, "MKDIR    Creates a directory." },
    { 0x5A79u, HELP_TOPIC_CONSOLE,    "MODE     Configures a system device." },
    { 0x5A7Au, HELP_TOPIC_TEXT,       "MORE     Displays output one screen at a time." },
    { 0x5A7Bu, HELP_TOPIC_FILESYSTEM, "MOVE     Moves one or more files from one directory to another directory." },
    { 0x5A7Cu, HELP_TOPIC_ENV,        "PATH     Displays or sets a search path for executable files." },
    { 0x5A7Du, HELP_TOPIC_BATCH,      "PAUSE    Suspends processing of a batch file and displays a message." },
    { 0x5A7Eu, HELP_TOPIC_FILESYSTEM, "POPD     Restores the previous value of the current directory saved by PUSHD." },
    { 0x5A7Fu, HELP_TOPIC_SYSTEM,     "PRINT    Prints a text file." },
    { 0x5A80u, HELP_TOPIC_CONSOLE,    "PROMPT   Changes the Windows command prompt." },
    { 0x5A81u, HELP_TOPIC_FILESYSTEM, "PUSHD    Saves the current directory then changes it." },
    { 0x5A82u, HELP_TOPIC_FILESYSTEM, "RD       Removes a directory." },
    { 0x5A83u, HELP_TOPIC_DISK,       "RECOVER  Recovers readable information from a bad or defective disk." },
    { 0x5A84u, HELP_TOPIC_BATCH,      "REM      Records comments (remarks) in batch files or CONFIG.SYS." },
    { 0x5A85u, HELP_TOPIC_FILESYSTEM, "REN      Renames a file or files." },
    { 0x5A86u, HELP_TOPIC_FILESYSTEM, "RENAME   Renames a file or files." },
    { 0x5A87u, HELP_TOPIC_FILESYSTEM, "REPLACE  Replaces files." },
    { 0x5A88u, HELP_TOPIC_FILESYSTEM, "RMDIR    Removes a directory." },
    { 0x5A89u, HELP_TOPIC_ENV,        "SET      Displays, sets, or removes Windows environment variables." },
    { 0x5A8Au, HELP_TOPIC_BATCH,      "SETLOCAL Begins localization of environment changes in a batch file." },
    { 0x5A8Bu, HELP_TOPIC_BATCH,      "SHIFT    Shifts the position of replaceable parameters in batch files." },
    { 0x5A8Cu, HELP_TOPIC_TEXT,       "SORT     Sorts input." },
    { 0x5A8Du, HELP_TOPIC_SYSTEM,     "START    Starts a separate window to run a specified program or command." },
    { 0x5A8Eu, HELP_TOPIC_DISK,       "SUBST    Associates a path with a drive letter." },
    { 0x5A8Fu, HELP_TOPIC_SYSTEM,     "TIME     Displays or sets the system time." },
    { 0x5A90u, HELP_TOPIC_CONSOLE,    "TITLE    Sets the window title for a CMD.EXE session." },
    { 0x5A91u, HELP_TOPIC_FILESYSTEM, "TREE     Graphically displays the directory structure of a drive or path." },
    { 0x5A92u, HELP_TOPIC_TEXT,       "TYPE     Displays the contents of a text file." },
    { 0x5A93u, HELP_TOPIC_SYSTEM,     "VER      Displays the Windows version." },
    { 0x5A94u, HELP_TOPIC_DISK,       "VERIFY   Tells Windows whether to verify that your files are written correctly to a disk." },
    { 0x5A95u, HELP_TOPIC_DISK,       "VOL      Displays a disk volume label and serial number." },
    { 0x5A96u, HELP_TOPIC_FILESYSTEM, "XCOPY    Copies files and directory trees." }
};

#define HELP_COMMAND_COUNT              (sizeof(g_commands) / sizeof(g_commands[0]))
#define HELP_LAST_HELP_MESSAGE          (HELP_FIRST_COMMAND_HELP_MESSAGE + (uint32_t)HELP_COMMAND_COUNT - 1u)

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t is_space_ascii(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void out_reset(void) {
    g_output_len = 0u;
}

static void out_push_byte(uint8_t c) {
    if (g_output_len < HELP_OUTPUT_CAP - 1u) {
        g_output_buf[g_output_len++] = c;
    }
}

static void out_push_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && g_output_len < HELP_OUTPUT_CAP - 1u) {
        g_output_buf[g_output_len++] = (uint8_t)s[i++];
    }
}

static void out_finish(void) {
    g_output_buf[g_output_len] = 0u;
}

static void spawn_build(const uint8_t *cmd, uint32_t len) {
    uint32_t i;
    uint32_t n = len;
    if (n > HELP_MAX_PATH - 4u) {
        n = HELP_MAX_PATH - 4u;
    }
    g_spawn_len = 0u;
    for (i = 0u; i < n && g_spawn_len < HELP_SPAWN_CAP - 4u; i++) {
        g_spawn_buf[g_spawn_len++] = cmd[i];
    }
    g_spawn_buf[g_spawn_len++] = (uint8_t)' ';
    g_spawn_buf[g_spawn_len++] = (uint8_t)'/';
    g_spawn_buf[g_spawn_len++] = (uint8_t)'?';
    g_spawn_buf[g_spawn_len] = 0u;
}

/*
 * Case-insensitive prefix + space-terminator match mirroring
 * DisplaySingleHelp() in base/fs/utils/help/help.c:
 *   if (!_wcsnicmp(Command, MessageString, Count) && MessageString[Count] == L' ')
 */
static uint32_t match_command_bytes(const uint8_t *cmd, uint32_t len) {
    uint32_t i;
    if (len == 0u) {
        return HELP_INDEX_NONE;
    }
    for (i = 0u; i < (uint32_t)HELP_COMMAND_COUNT; i++) {
        const char *line = g_commands[i].line;
        uint32_t j = 0u;
        uint32_t matched = 1u;
        while (j < len) {
            uint8_t lc = (uint8_t)line[j];
            if (lc == 0u || to_upper_ascii(cmd[j]) != to_upper_ascii(lc)) {
                matched = 0u;
                break;
            }
            j++;
        }
        if (matched && line[len] == ' ') {
            return i;
        }
    }
    return HELP_INDEX_NONE;
}

static uint32_t is_slash_question(const uint8_t *tok, uint32_t len) {
    if (len == 2u && tok[0] == (uint8_t)'/' && tok[1] == (uint8_t)'?') {
        return 1u;
    }
    return 0u;
}

static uint32_t format_entry_internal(uint32_t index, uint32_t append_nl) {
    if (index >= (uint32_t)HELP_COMMAND_COUNT) {
        return 0u;
    }
    out_push_cstr(g_commands[index].line);
    if (append_nl) {
        out_push_byte((uint8_t)'\n');
    }
    return cstr_len(g_commands[index].line) + (append_nl ? 1u : 0u);
}

WASM_EXPORT void nt51_help_reset(void) {
    zero_bytes(g_input_buf, HELP_INPUT_CAP);
    zero_bytes(g_output_buf, HELP_OUTPUT_CAP);
    zero_bytes(g_cmd_buf, HELP_CMD_CAP);
    zero_bytes(g_spawn_buf, HELP_SPAWN_CAP);
    g_output_len = 0u;
    g_spawn_len = 0u;
    g_last_mode = HELP_MODE_NONE;
    g_last_msg_id = 0u;
    g_last_index = HELP_INDEX_NONE;
    g_last_argc = 0u;
    g_stat_lookups = 0u;
    g_stat_hits = 0u;
    g_stat_misses = 0u;
}

WASM_EXPORT uint32_t nt51_help_input_ptr(void) {
    return (uint32_t)(unsigned long)g_input_buf;
}

WASM_EXPORT uint32_t nt51_help_input_cap(void) {
    return HELP_INPUT_CAP;
}

WASM_EXPORT uint32_t nt51_help_output_ptr(void) {
    return (uint32_t)(unsigned long)g_output_buf;
}

WASM_EXPORT uint32_t nt51_help_output_cap(void) {
    return HELP_OUTPUT_CAP;
}

WASM_EXPORT uint32_t nt51_help_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t nt51_help_spawn_ptr(void) {
    return (uint32_t)(unsigned long)g_spawn_buf;
}

WASM_EXPORT uint32_t nt51_help_spawn_len(void) {
    return g_spawn_len;
}

WASM_EXPORT uint32_t nt51_help_get_count(void) {
    return (uint32_t)HELP_COMMAND_COUNT;
}

WASM_EXPORT uint32_t nt51_help_get_usage_msg_id(void) {
    return HELP_USAGE_MESSAGE;
}

WASM_EXPORT uint32_t nt51_help_get_not_found_msg_id(void) {
    return HELP_NOT_FOUND_MESSAGE;
}

WASM_EXPORT uint32_t nt51_help_get_first_msg_id(void) {
    return HELP_FIRST_HELP_MESSAGE;
}

WASM_EXPORT uint32_t nt51_help_get_first_cmd_msg_id(void) {
    return HELP_FIRST_COMMAND_HELP_MESSAGE;
}

WASM_EXPORT uint32_t nt51_help_get_last_msg_id_const(void) {
    return HELP_LAST_HELP_MESSAGE;
}

WASM_EXPORT uint32_t nt51_help_get_msg_id(uint32_t index) {
    if (index >= (uint32_t)HELP_COMMAND_COUNT) {
        return 0u;
    }
    return g_commands[index].msg_id;
}

WASM_EXPORT uint32_t nt51_help_get_topic(uint32_t index) {
    if (index >= (uint32_t)HELP_COMMAND_COUNT) {
        return HELP_TOPIC_UNKNOWN;
    }
    return g_commands[index].topic;
}

WASM_EXPORT uint32_t nt51_help_match_input(uint32_t input_len) {
    uint32_t len = input_len;
    uint32_t idx;
    if (len > HELP_INPUT_CAP) {
        len = HELP_INPUT_CAP;
    }
    g_stat_lookups++;
    idx = match_command_bytes(g_input_buf, len);
    if (idx != HELP_INDEX_NONE) {
        g_stat_hits++;
        g_last_index = idx;
        g_last_msg_id = g_commands[idx].msg_id;
    } else {
        g_stat_misses++;
        g_last_index = HELP_INDEX_NONE;
        g_last_msg_id = HELP_NOT_FOUND_MESSAGE;
    }
    return idx;
}

WASM_EXPORT uint32_t nt51_help_format_entry(uint32_t index) {
    out_reset();
    if (index >= (uint32_t)HELP_COMMAND_COUNT) {
        out_finish();
        return 0u;
    }
    format_entry_internal(index, 0u);
    out_finish();
    return g_output_len;
}

WASM_EXPORT uint32_t nt51_help_format_summary(uint32_t index) {
    const char *line;
    uint32_t i = 0u;
    out_reset();
    if (index >= (uint32_t)HELP_COMMAND_COUNT) {
        out_finish();
        return 0u;
    }
    line = g_commands[index].line;
    while (line[i] != '\0' && line[i] != ' ') {
        i++;
    }
    while (line[i] == ' ') {
        i++;
    }
    out_push_cstr(line + i);
    out_finish();
    return g_output_len;
}

WASM_EXPORT uint32_t nt51_help_format_full(void) {
    uint32_t i;
    out_reset();
    out_push_cstr(g_header_msg);
    for (i = 0u; i < (uint32_t)HELP_COMMAND_COUNT; i++) {
        format_entry_internal(i, 1u);
    }
    out_finish();
    g_last_mode = HELP_MODE_FULL;
    g_last_msg_id = HELP_FIRST_HELP_MESSAGE;
    g_last_index = HELP_INDEX_NONE;
    return g_output_len;
}

WASM_EXPORT uint32_t nt51_help_format_usage(void) {
    out_reset();
    out_push_cstr(g_usage_msg);
    out_finish();
    g_last_mode = HELP_MODE_USAGE;
    g_last_msg_id = HELP_USAGE_MESSAGE;
    g_last_index = HELP_INDEX_NONE;
    return g_output_len;
}

WASM_EXPORT uint32_t nt51_help_format_not_found(void) {
    out_reset();
    out_push_cstr(g_not_found_msg);
    out_finish();
    g_last_mode = HELP_MODE_NOT_FOUND;
    g_last_msg_id = HELP_NOT_FOUND_MESSAGE;
    g_last_index = HELP_INDEX_NONE;
    return g_output_len;
}

WASM_EXPORT uint32_t nt51_help_format_by_topic(uint32_t topic) {
    uint32_t i;
    uint32_t count = 0u;
    out_reset();
    for (i = 0u; i < (uint32_t)HELP_COMMAND_COUNT; i++) {
        if (g_commands[i].topic == topic) {
            format_entry_internal(i, 1u);
            count++;
        }
    }
    out_finish();
    return count;
}

/*
 * Parse arguments matching wmain() in base/fs/utils/help/help.c.
 * Input buffer holds the arguments after argv[0] (the program name has
 * already been shifted past with SHIFT(argc, argv)).
 *   0 args                 -> HELP_MODE_FULL (DisplayFullHelp)
 *   1 arg != "/?" and hit  -> HELP_MODE_SINGLE (DisplaySingleHelp + "<cmd> /?")
 *   1 arg != "/?" and miss -> HELP_MODE_NOT_FOUND (HELP_NOT_FOUND_MESSAGE)
 *   "/?", or >= 2 args     -> HELP_MODE_USAGE (HELP_USAGE_MESSAGE)
 */
WASM_EXPORT uint32_t nt51_help_parse_cmdline(uint32_t input_len) {
    uint32_t len = input_len;
    uint32_t pos = 0u;
    uint32_t argc = 0u;
    uint32_t tok0_start = 0u;
    uint32_t tok0_len = 0u;

    if (len > HELP_INPUT_CAP) {
        len = HELP_INPUT_CAP;
    }

    g_spawn_len = 0u;
    g_spawn_buf[0] = 0u;

    while (pos < len) {
        uint32_t start;
        while (pos < len && is_space_ascii(g_input_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        start = pos;
        while (pos < len && !is_space_ascii(g_input_buf[pos])) {
            pos++;
        }
        if (argc == 0u) {
            tok0_start = start;
            tok0_len = pos - start;
        }
        argc++;
    }

    g_last_argc = argc;

    if (argc == 0u) {
        nt51_help_format_full();
        return g_last_mode;
    }

    if (argc == 1u && !is_slash_question(g_input_buf + tok0_start, tok0_len)) {
        uint32_t i;
        uint32_t idx;
        uint32_t copy_len = tok0_len;
        if (copy_len > HELP_CMD_CAP - 1u) {
            copy_len = HELP_CMD_CAP - 1u;
        }
        for (i = 0u; i < copy_len; i++) {
            g_cmd_buf[i] = g_input_buf[tok0_start + i];
        }
        g_cmd_buf[copy_len] = 0u;

        g_stat_lookups++;
        idx = match_command_bytes(g_cmd_buf, copy_len);
        if (idx != HELP_INDEX_NONE) {
            g_stat_hits++;
            spawn_build(g_cmd_buf, copy_len);
            nt51_help_format_entry(idx);
            g_last_mode = HELP_MODE_SINGLE;
            g_last_msg_id = g_commands[idx].msg_id;
            g_last_index = idx;
            return g_last_mode;
        }

        g_stat_misses++;
        nt51_help_format_not_found();
        return g_last_mode;
    }

    nt51_help_format_usage();
    return g_last_mode;
}

WASM_EXPORT uint32_t nt51_help_get_last_mode(void) {
    return g_last_mode;
}

WASM_EXPORT uint32_t nt51_help_get_last_msg_id(void) {
    return g_last_msg_id;
}

WASM_EXPORT uint32_t nt51_help_get_last_index(void) {
    return g_last_index;
}

WASM_EXPORT uint32_t nt51_help_get_last_argc(void) {
    return g_last_argc;
}

WASM_EXPORT uint32_t nt51_help_stat_lookups(void) {
    return g_stat_lookups;
}

WASM_EXPORT uint32_t nt51_help_stat_hits(void) {
    return g_stat_hits;
}

WASM_EXPORT uint32_t nt51_help_stat_misses(void) {
    return g_stat_misses;
}

WASM_EXPORT uint32_t nt51_help_stat_topic_count(uint32_t topic) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < (uint32_t)HELP_COMMAND_COUNT; i++) {
        if (g_commands[i].topic == topic) {
            count++;
        }
    }
    return count;
}
