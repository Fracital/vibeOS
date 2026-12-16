//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/cmd_xp_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) Command Processor (`CMD.EXE`,
//! NT 5.1.2600), modeling:
//! - Authentic NT 5.1 Win32 console/window constants, internal command IDs,
//!   startup switches (`/C`, `/K`, `/Q`, `/E:ON|OFF`, `/V:ON|OFF`, `/D`, `/A`, `/U`),
//!   and ERRORLEVEL / message error codes
//! - Exact `cmd.exe` tokenizer (double-quote state toggle, caret `^` escape,
//!   handle-prefixed redirections `0`-`9`, metacharacters `&`, `&&`, `||`, `|`,
//!   `(`, `)`, `<`, `>`, `>>`, `>&`, `<&`, `@`)
//! - `%VAR%` percent expansion (batch `%0`-`%9`/`%*`, `%~fdpnx` modifiers,
//!   dynamic vars `%CD%`, `%DATE%`, `%TIME%`, `%ERRORLEVEL%`, `%RANDOM%`,
//!   `%CMDEXTVERSION%`, `%CMDCMDLINE%`, substring `%VAR:~s,l%`, search/replace
//!   `%VAR:a=b%` and `%VAR:*a=b%`) and `!VAR!` delayed expansion
//! - Recursive-descent AST parser matching NT `cparse.c` precedence:
//!   `S0 (&)` -> `S1 (||)` -> `S2 (&&)` -> `S3 (|)` -> `S4 ((S0) / IF / FOR / REM / cmd)`
//! - Batch control flow: `IF` (`NOT`, `/I`, `ERRORLEVEL`, `EXIST`, `DEFINED`, `==`,
//!   `EQU`/`NEQ`/`LSS`/`LEQ`/`GTR`/`GEQ`, `ELSE`), `FOR` (plain, `/L`, `/D`, `/F`
//!   with `delims`/`tokens`/`skip`/`eol`/`usebackq`), `GOTO` (`:label` and `:EOF`),
//!   `CALL` (`:label` and command), `SHIFT [/n]`, `SETLOCAL`/`ENDLOCAL` scope stack
//! - Built-in commands: `ECHO`, `SET` (including full 32-bit `SET /A` evaluator),
//!   `CD`/`CHDIR`, `PUSHD`/`POPD`, `DIR`, `TYPE`, `COPY`, `DEL`/`ERASE`,
//!   `REN`/`RENAME`, `MOVE`, `MD`/`MKDIR`, `RD`/`RMDIR`, `CLS`, `VER`, `TITLE`,
//!   `COLOR`, `PROMPT` (`$P$G` etc.), `PATH`, `EXIT [/B]`, `REM`, `VERIFY`,
//!   `CHCP`, `VOL`, `DATE`, `TIME`, `ASSOC`, `FTYPE`, `PAUSE`
//! - In-memory virtual filesystem for deterministic redirection and file ops

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* PE metadata and default strings                                           */
/* ------------------------------------------------------------------------- */

pub const CMD_PE_FILE_NAME: &str = "CMD.EXE";
pub const CMD_PE_VERSION_STR: &str = "Microsoft Windows XP [Version 5.1.2600]";
pub const CMD_COPYRIGHT_STR: &str = "(C) Copyright 1985-2001 Microsoft Corp.";
pub const CMD_DEFAULT_PROMPT: &str = "$P$G";
pub const CMD_DEFAULT_COMSPEC: &str = "C:\\WINDOWS\\system32\\cmd.exe";
pub const CMD_DEFAULT_CWD: &str = "C:\\Documents and Settings\\Darcy Reed";
pub const CMD_DEFAULT_TITLE: &str = "C:\\WINDOWS\\system32\\cmd.exe";
pub const CMD_DEFAULT_DATE: &str = "Mon 10/25/2001";
pub const CMD_DEFAULT_TIME: &str = "12:00:00.00";
pub const CMD_DEFAULT_VOL_LABEL: &str = "SYSTEM";
pub const CMD_DEFAULT_VOL_SERIAL: &str = "5100-2600";
pub const CMD_EXT_VERSION: u32 = 2;
pub const CMD_DEFAULT_CODEPAGE: u32 = 437;

/* ------------------------------------------------------------------------- */
/* Win32 message, console control, and attribute constants                   */
/* ------------------------------------------------------------------------- */

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_USER: u32 = 0x0400;

pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;

pub const CTRL_C_EVENT: u32 = 0;
pub const CTRL_BREAK_EVENT: u32 = 1;
pub const CTRL_CLOSE_EVENT: u32 = 2;
pub const CTRL_LOGOFF_EVENT: u32 = 5;
pub const CTRL_SHUTDOWN_EVENT: u32 = 6;

pub const ENABLE_PROCESSED_INPUT: u32 = 0x0001;
pub const ENABLE_LINE_INPUT: u32 = 0x0002;
pub const ENABLE_ECHO_INPUT: u32 = 0x0004;
pub const ENABLE_WINDOW_INPUT: u32 = 0x0008;
pub const ENABLE_MOUSE_INPUT: u32 = 0x0010;
pub const ENABLE_PROCESSED_OUTPUT: u32 = 0x0001;
pub const ENABLE_WRAP_AT_EOL: u32 = 0x0002;

pub const STD_INPUT_HANDLE: u32 = 0xFFFF_FFF6;
pub const STD_OUTPUT_HANDLE: u32 = 0xFFFF_FFF5;
pub const STD_ERROR_HANDLE: u32 = 0xFFFF_FFF4;

pub const FOREGROUND_BLUE: u16 = 0x0001;
pub const FOREGROUND_GREEN: u16 = 0x0002;
pub const FOREGROUND_RED: u16 = 0x0004;
pub const FOREGROUND_INTENSITY: u16 = 0x0008;
pub const BACKGROUND_BLUE: u16 = 0x0010;
pub const BACKGROUND_GREEN: u16 = 0x0020;
pub const BACKGROUND_RED: u16 = 0x0040;
pub const BACKGROUND_INTENSITY: u16 = 0x0080;
pub const CMD_DEFAULT_COLOR: u16 = 0x0007;

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 CMD.EXE internal command IDs                             */
/* ------------------------------------------------------------------------- */

pub const ID_CMD_UNKNOWN: u32 = 0;
pub const ID_CMD_ECHO: u32 = 1;
pub const ID_CMD_SET: u32 = 2;
pub const ID_CMD_SETLOCAL: u32 = 3;
pub const ID_CMD_ENDLOCAL: u32 = 4;
pub const ID_CMD_IF: u32 = 5;
pub const ID_CMD_FOR: u32 = 6;
pub const ID_CMD_GOTO: u32 = 7;
pub const ID_CMD_CALL: u32 = 8;
pub const ID_CMD_SHIFT: u32 = 9;
pub const ID_CMD_REM: u32 = 10;
pub const ID_CMD_CD: u32 = 11;
pub const ID_CMD_DIR: u32 = 12;
pub const ID_CMD_TYPE: u32 = 13;
pub const ID_CMD_COPY: u32 = 14;
pub const ID_CMD_DEL: u32 = 15;
pub const ID_CMD_REN: u32 = 16;
pub const ID_CMD_MD: u32 = 17;
pub const ID_CMD_RD: u32 = 18;
pub const ID_CMD_CLS: u32 = 19;
pub const ID_CMD_VER: u32 = 20;
pub const ID_CMD_TITLE: u32 = 21;
pub const ID_CMD_COLOR: u32 = 22;
pub const ID_CMD_PROMPT: u32 = 23;
pub const ID_CMD_PATH: u32 = 24;
pub const ID_CMD_PUSHD: u32 = 25;
pub const ID_CMD_POPD: u32 = 26;
pub const ID_CMD_EXIT: u32 = 27;
pub const ID_CMD_PAUSE: u32 = 28;
pub const ID_CMD_ASSOC: u32 = 29;
pub const ID_CMD_FTYPE: u32 = 30;
pub const ID_CMD_DATE: u32 = 31;
pub const ID_CMD_TIME: u32 = 32;
pub const ID_CMD_VOL: u32 = 33;
pub const ID_CMD_VERIFY: u32 = 34;
pub const ID_CMD_CHCP: u32 = 35;
pub const ID_CMD_MOVE: u32 = 36;

/* ------------------------------------------------------------------------- */
/* Startup switch flags and NT 5.1 error codes                               */
/* ------------------------------------------------------------------------- */

pub const CMD_OPT_CARRY_OUT_TERM: u32 = 0x0001;
pub const CMD_OPT_CARRY_OUT_KEEP: u32 = 0x0002;
pub const CMD_OPT_QUIET: u32 = 0x0004;
pub const CMD_OPT_EXTENSIONS: u32 = 0x0008;
pub const CMD_OPT_DELAYED_EXP: u32 = 0x0010;
pub const CMD_OPT_DISABLE_AUTORUN: u32 = 0x0020;
pub const CMD_OPT_UNICODE_OUT: u32 = 0x0040;

pub const CMD_ERR_SUCCESS: i32 = 0;
pub const CMD_ERR_GENERAL: i32 = 1;
pub const CMD_ERR_FILE_NOT_FOUND: i32 = 2;
pub const CMD_ERR_PATH_NOT_FOUND: i32 = 3;
pub const CMD_ERR_NOT_RECOGNIZED: i32 = 9009;
pub const CMD_ERR_SET_A_DIV_ZERO: i32 = 1_073_750_988;
pub const CMD_ERR_SET_A_SYNTAX: i32 = 1_073_750_992;

/* ------------------------------------------------------------------------- */
/* Capacity limits (matching C11 reference)                                  */
/* ------------------------------------------------------------------------- */

pub const CMD_MAX_LINE: usize = 2048;
pub const CMD_MAX_TOKENS: usize = 256;
pub const CMD_MAX_NODES: usize = 128;
pub const CMD_MAX_REDIRS: usize = 8;
pub const CMD_MAX_ARGS: usize = 32;
pub const CMD_MAX_ENV: usize = 64;
pub const CMD_MAX_LOCAL_DEPTH: usize = 16;
pub const CMD_MAX_DIR_STACK: usize = 16;
pub const CMD_MAX_VFS_ENTRIES: usize = 64;
pub const CMD_MAX_BATCH_LINES: usize = 128;
pub const CMD_MAX_CALL_DEPTH: usize = 16;
pub const CMD_MAX_FOR_VARS: usize = 26;
pub const CMD_MAX_ASSOC: usize = 16;
pub const CMD_MAX_OUTPUT: usize = 8192;
pub const CMD_MAX_BATCH_STEPS: u32 = 10_000;

/* ------------------------------------------------------------------------- */
/* Tokenizer types                                                           */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmdTokenKind {
    Eol,
    Word,
    Pipe,
    And,
    Or,
    Amp,
    LParen,
    RParen,
    RedirIn,
    RedirOut,
    RedirAppend,
    RedirDupOut,
    RedirDupIn,
    At,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmdToken {
    pub kind: CmdTokenKind,
    pub text: String,
    pub redir_fd: i32,
    pub src_pos: usize,
    pub src_end: usize,
}

#[derive(Debug, Clone, Default)]
pub struct CmdTokenList {
    pub items: Vec<CmdToken>,
}

/* ------------------------------------------------------------------------- */
/* AST node types (matching NT cparse.c)                                     */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmdRedirKind {
    In,
    Out,
    Append,
    DupOut,
    DupIn,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmdRedir {
    pub kind: CmdRedirKind,
    pub src_fd: i32,
    pub dst_fd: i32,
    pub target: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmdNodeKind {
    Simple,
    Seq,
    Or,
    And,
    Pipe,
    Paren,
    If,
    For,
    Rem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmdIfCondKind {
    Errorlevel,
    Exist,
    Defined,
    EqEq,
    Equ,
    Neq,
    Lss,
    Leq,
    Gtr,
    Geq,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmdForMode {
    Plain,
    Range,
    Dir,
    File,
}

#[derive(Debug, Clone)]
pub struct CmdNode {
    pub kind: CmdNodeKind,
    pub suppress_echo: bool,
    pub left: i32,
    pub right: i32,
    pub else_branch: i32,
    pub redirs: Vec<CmdRedir>,

    pub cmd_name: String,
    pub raw_args: String,
    pub args: Vec<String>,

    pub if_cond: CmdIfCondKind,
    pub if_not: bool,
    pub if_ignore_case: bool,
    pub if_lhs: String,
    pub if_rhs: String,

    pub for_mode: CmdForMode,
    pub for_var: char,
    pub for_opts: String,
    pub for_set: String,
}

impl CmdNode {
    fn new(kind: CmdNodeKind) -> Self {
        Self {
            kind,
            suppress_echo: false,
            left: -1,
            right: -1,
            else_branch: -1,
            redirs: Vec::new(),
            cmd_name: String::new(),
            raw_args: String::new(),
            args: Vec::new(),
            if_cond: CmdIfCondKind::Errorlevel,
            if_not: false,
            if_ignore_case: false,
            if_lhs: String::new(),
            if_rhs: String::new(),
            for_mode: CmdForMode::Plain,
            for_var: '\0',
            for_opts: String::new(),
            for_set: String::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CmdAst {
    pub nodes: Vec<CmdNode>,
    pub root: i32,
    pub has_error: bool,
    pub error_msg: String,
}

impl Default for CmdAst {
    fn default() -> Self {
        Self {
            nodes: Vec::new(),
            root: -1,
            has_error: false,
            error_msg: String::new(),
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Environment, SETLOCAL stack, VFS, batch frame, and shell state            */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmdEnvVar {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone)]
pub struct CmdLocalFrame {
    pub vars: Vec<CmdEnvVar>,
    pub cwd: String,
    pub extensions: bool,
    pub delayed_expansion: bool,
}

#[derive(Debug, Clone)]
pub struct CmdVfsEntry {
    pub path: String,
    pub is_dir: bool,
    pub data: String,
    pub timestamp: String,
}

#[derive(Debug, Clone)]
pub struct CmdCallFrame {
    pub args: [String; 10],
    pub all_args: String,
    pub return_line: usize,
}

#[derive(Debug, Clone)]
pub struct CmdForBinding {
    pub var_char: char,
    pub value: String,
}

#[derive(Debug, Clone)]
pub struct CmdAssocEntry {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone)]
pub struct CmdState {
    pub options: u32,
    pub echo_on: bool,
    pub extensions: bool,
    pub delayed_expansion: bool,
    pub verify_on: bool,
    pub in_batch: bool,
    pub exit_requested: bool,
    pub exit_batch_only: bool,
    pub ctrl_c_pending: bool,
    pub errorlevel: i32,
    pub exit_code: i32,
    pub codepage: u32,
    pub color_attr: u16,
    pub default_color: u16,
    pub cls_count: u32,
    pub rng_seed: u32,

    pub cwd: String,
    pub prompt: String,
    pub title: String,
    pub cmdline: String,
    pub current_date: String,
    pub current_time: String,
    pub vol_label: String,
    pub vol_serial: String,

    pub env: Vec<CmdEnvVar>,
    pub local_stack: Vec<CmdLocalFrame>,
    pub dir_stack: Vec<String>,
    pub assocs: Vec<CmdAssocEntry>,
    pub ftypes: Vec<CmdAssocEntry>,
    pub vfs: Vec<CmdVfsEntry>,

    pub batch_args: [String; 10],
    pub batch_all_args: String,
    pub call_stack: Vec<CmdCallFrame>,
    pub goto_pending: bool,
    pub goto_eof: bool,
    pub goto_label: String,

    pub for_vars: Vec<CmdForBinding>,

    pub stdout_buf: String,
    pub stderr_buf: String,
    pub stdin_buf: String,
    pub input_line: String,
}

impl Default for CmdState {
    fn default() -> Self {
        let mut st = Self {
            options: CMD_OPT_EXTENSIONS,
            echo_on: true,
            extensions: true,
            delayed_expansion: false,
            verify_on: false,
            in_batch: false,
            exit_requested: false,
            exit_batch_only: false,
            ctrl_c_pending: false,
            errorlevel: 0,
            exit_code: 0,
            codepage: CMD_DEFAULT_CODEPAGE,
            color_attr: CMD_DEFAULT_COLOR,
            default_color: CMD_DEFAULT_COLOR,
            cls_count: 0,
            rng_seed: 0x0051_2600,
            cwd: CMD_DEFAULT_CWD.to_string(),
            prompt: CMD_DEFAULT_PROMPT.to_string(),
            title: CMD_DEFAULT_TITLE.to_string(),
            cmdline: CMD_DEFAULT_COMSPEC.to_string(),
            current_date: CMD_DEFAULT_DATE.to_string(),
            current_time: CMD_DEFAULT_TIME.to_string(),
            vol_label: CMD_DEFAULT_VOL_LABEL.to_string(),
            vol_serial: CMD_DEFAULT_VOL_SERIAL.to_string(),
            env: Vec::new(),
            local_stack: Vec::new(),
            dir_stack: Vec::new(),
            assocs: Vec::new(),
            ftypes: Vec::new(),
            vfs: Vec::new(),
            batch_args: std::array::from_fn(|_| String::new()),
            batch_all_args: String::new(),
            call_stack: Vec::new(),
            goto_pending: false,
            goto_eof: false,
            goto_label: String::new(),
            for_vars: Vec::new(),
            stdout_buf: String::new(),
            stderr_buf: String::new(),
            stdin_buf: String::new(),
            input_line: String::new(),
        };
        cmd_init(&mut st);
        st
    }
}

/* ------------------------------------------------------------------------- */
/* String helpers                                                            */
/* ------------------------------------------------------------------------- */

fn trim_left(s: &str) -> &str {
    s.trim_start_matches([' ', '\t'])
}

fn trim_right(s: &str) -> &str {
    s.trim_end_matches([' ', '\t', '\r', '\n'])
}

fn strip_outer_quotes(s: &str) -> String {
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"' {
        s[1..s.len() - 1].to_string()
    } else {
        s.to_string()
    }
}

fn starts_with_ignore_ascii_case(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix)
}

fn parse_c_int32(s: &str) -> Option<i32> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let (neg, rest) = if let Some(r) = s.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (false, r)
    } else {
        (false, s)
    };
    if rest.is_empty() {
        return None;
    }
    let val = if let Some(hex) = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")) {
        i64::from_str_radix(hex, 16).ok()?
    } else if rest.starts_with('0') && rest.len() > 1 {
        i64::from_str_radix(&rest[1..], 8).ok()?
    } else {
        rest.parse::<i64>().ok()?
    };
    let signed = if neg { -val } else { val };
    Some(signed as i32)
}

/* ------------------------------------------------------------------------- */
/* Output helpers                                                            */
/* ------------------------------------------------------------------------- */

fn write_stdout(st: &mut CmdState, s: &str) {
    let avail = CMD_MAX_OUTPUT.saturating_sub(st.stdout_buf.len());
    if avail > 0 {
        let take = s.len().min(avail);
        st.stdout_buf.push_str(&s[..take]);
    }
}

fn write_stderr(st: &mut CmdState, s: &str) {
    let avail = CMD_MAX_OUTPUT.saturating_sub(st.stderr_buf.len());
    if avail > 0 {
        let take = s.len().min(avail);
        st.stderr_buf.push_str(&s[..take]);
    }
}

pub fn cmd_clear_outputs(st: &mut CmdState) {
    st.stdout_buf.clear();
    st.stderr_buf.clear();
}

/* ------------------------------------------------------------------------- */
/* Environment management                                                    */
/* ------------------------------------------------------------------------- */

pub fn cmd_env_find(st: &CmdState, name: &str) -> Option<usize> {
    st.env.iter().position(|v| v.name.eq_ignore_ascii_case(name))
}

pub fn cmd_env_set(st: &mut CmdState, name: &str, value: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    if let Some(idx) = cmd_env_find(st, name) {
        if value.is_empty() {
            st.env.remove(idx);
        } else {
            st.env[idx].value = value.to_string();
        }
        return true;
    }
    if value.is_empty() {
        return true;
    }
    if st.env.len() >= CMD_MAX_ENV {
        return false;
    }
    st.env.push(CmdEnvVar {
        name: name.to_string(),
        value: value.to_string(),
    });
    true
}

pub fn cmd_next_random(st: &mut CmdState) -> u32 {
    st.rng_seed = st.rng_seed.wrapping_mul(214_013).wrapping_add(2_531_011);
    (st.rng_seed >> 16) & 0x7FFF
}

pub fn cmd_env_get_dynamic(st: &mut CmdState, name: &str) -> Option<String> {
    if let Some(idx) = cmd_env_find(st, name) {
        return Some(st.env[idx].value.clone());
    }
    if !st.extensions {
        return None;
    }
    if name.eq_ignore_ascii_case("CD") {
        return Some(st.cwd.clone());
    }
    if name.eq_ignore_ascii_case("DATE") {
        return Some(st.current_date.clone());
    }
    if name.eq_ignore_ascii_case("TIME") {
        return Some(st.current_time.clone());
    }
    if name.eq_ignore_ascii_case("ERRORLEVEL") {
        return Some(st.errorlevel.to_string());
    }
    if name.eq_ignore_ascii_case("RANDOM") {
        return Some(cmd_next_random(st).to_string());
    }
    if name.eq_ignore_ascii_case("CMDEXTVERSION") {
        return Some(CMD_EXT_VERSION.to_string());
    }
    if name.eq_ignore_ascii_case("CMDCMDLINE") {
        return Some(st.cmdline.clone());
    }
    None
}

/* ------------------------------------------------------------------------- */
/* Path normalization and virtual filesystem                                 */
/* ------------------------------------------------------------------------- */

pub fn cmd_normalize_path(cwd: &str, input: &str) -> String {
    let clean = strip_outer_quotes(input).replace('/', "\\");
    let cb = clean.as_bytes();
    let cwd_drive = cwd.as_bytes().first().copied().unwrap_or(b'C').to_ascii_uppercase() as char;

    let raw = if cb.len() >= 2 && cb[0].is_ascii_alphabetic() && cb[1] == b':' {
        let d = (cb[0] as char).to_ascii_uppercase();
        if cb.get(2) == Some(&b'\\') {
            format!("{}:{}", d, &clean[2..])
        } else if d == cwd_drive {
            if clean.len() > 2 {
                if cwd.ends_with('\\') {
                    format!("{}{}", cwd, &clean[2..])
                } else {
                    format!("{}\\{}", cwd, &clean[2..])
                }
            } else {
                cwd.to_string()
            }
        } else {
            format!("{}:\\{}", d, &clean[2..])
        }
    } else if clean.starts_with('\\') {
        format!("{}:{}", cwd_drive, clean)
    } else if clean.is_empty() {
        cwd.to_string()
    } else if cwd.ends_with('\\') {
        format!("{}{}", cwd, clean)
    } else {
        format!("{}\\{}", cwd, clean)
    };

    let drive = raw.as_bytes().first().copied().unwrap_or(b'C').to_ascii_uppercase() as char;
    let rest = if raw.len() >= 2 && raw.as_bytes()[1] == b':' {
        &raw[2..]
    } else {
        raw.as_str()
    };

    let mut segs: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            segs.pop();
        } else {
            segs.push(part);
        }
    }

    if segs.is_empty() {
        format!("{}:\\", drive)
    } else {
        format!("{}:\\{}", drive, segs.join("\\"))
    }
}

pub fn cmd_wildcard_match(pattern: &str, text: &str) -> bool {
    let pb = pattern.as_bytes();
    let tb = text.as_bytes();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_p: Option<usize> = None;
    let mut star_t: usize = 0;

    while ti < tb.len() {
        if pi < pb.len() && pb[pi] == b'*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if pi < pb.len()
            && (pb[pi] == b'?' || pb[pi].to_ascii_lowercase() == tb[ti].to_ascii_lowercase())
        {
            pi += 1;
            ti += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < pb.len() && pb[pi] == b'*' {
        pi += 1;
    }
    pi == pb.len()
}

pub fn cmd_vfs_find(st: &CmdState, full_path: &str) -> Option<usize> {
    st.vfs.iter().position(|e| e.path.eq_ignore_ascii_case(full_path))
}

pub fn cmd_vfs_mkdir(st: &mut CmdState, full_path: &str) -> bool {
    if cmd_vfs_find(st, full_path).is_some() {
        return true;
    }
    if st.vfs.len() >= CMD_MAX_VFS_ENTRIES {
        return false;
    }
    st.vfs.push(CmdVfsEntry {
        path: full_path.to_string(),
        is_dir: true,
        data: String::new(),
        timestamp: "10/25/2001  12:00 PM".to_string(),
    });
    true
}

pub fn cmd_vfs_write_file(st: &mut CmdState, full_path: &str, data: &str, append: bool) -> bool {
    if let Some(idx) = cmd_vfs_find(st, full_path) {
        if st.vfs[idx].is_dir {
            return false;
        }
        if !append {
            st.vfs[idx].data.clear();
        }
        st.vfs[idx].data.push_str(data);
        return true;
    }
    if st.vfs.len() >= CMD_MAX_VFS_ENTRIES {
        return false;
    }
    st.vfs.push(CmdVfsEntry {
        path: full_path.to_string(),
        is_dir: false,
        data: data.to_string(),
        timestamp: "10/25/2001  12:00 PM".to_string(),
    });
    true
}

pub fn cmd_vfs_delete(st: &mut CmdState, full_path: &str) -> bool {
    if let Some(idx) = cmd_vfs_find(st, full_path) {
        st.vfs.remove(idx);
        true
    } else {
        false
    }
}

fn path_basename(path: &str) -> &str {
    match path.rfind('\\') {
        Some(pos) => &path[pos + 1..],
        None => path,
    }
}

fn path_dirname(path: &str) -> String {
    match path.rfind('\\') {
        None => String::new(),
        Some(pos) => {
            if pos == 2 && path.as_bytes().get(1) == Some(&b':') {
                path[..3].to_string()
            } else {
                path[..pos].to_string()
            }
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Shell initialization and startup switch parsing                           */
/* ------------------------------------------------------------------------- */

pub fn cmd_init(st: &mut CmdState) {
    st.options = CMD_OPT_EXTENSIONS;
    st.echo_on = true;
    st.extensions = true;
    st.delayed_expansion = false;
    st.verify_on = false;
    st.in_batch = false;
    st.exit_requested = false;
    st.exit_batch_only = false;
    st.ctrl_c_pending = false;
    st.errorlevel = 0;
    st.exit_code = 0;
    st.codepage = CMD_DEFAULT_CODEPAGE;
    st.color_attr = CMD_DEFAULT_COLOR;
    st.default_color = CMD_DEFAULT_COLOR;
    st.cls_count = 0;
    st.rng_seed = 0x0051_2600;

    st.cwd = CMD_DEFAULT_CWD.to_string();
    st.prompt = CMD_DEFAULT_PROMPT.to_string();
    st.title = CMD_DEFAULT_TITLE.to_string();
    st.cmdline = CMD_DEFAULT_COMSPEC.to_string();
    st.current_date = CMD_DEFAULT_DATE.to_string();
    st.current_time = CMD_DEFAULT_TIME.to_string();
    st.vol_label = CMD_DEFAULT_VOL_LABEL.to_string();
    st.vol_serial = CMD_DEFAULT_VOL_SERIAL.to_string();

    st.env.clear();
    st.local_stack.clear();
    st.dir_stack.clear();
    st.assocs.clear();
    st.ftypes.clear();
    st.vfs.clear();
    st.call_stack.clear();
    st.for_vars.clear();
    st.stdout_buf.clear();
    st.stderr_buf.clear();
    st.stdin_buf.clear();
    st.input_line.clear();

    cmd_env_set(st, "COMSPEC", CMD_DEFAULT_COMSPEC);
    cmd_env_set(st, "OS", "Windows_NT");
    cmd_env_set(st, "PATH", "C:\\WINDOWS\\system32;C:\\WINDOWS");
    cmd_env_set(st, "PATHEXT", ".COM;.EXE;.BAT;.CMD;.VBS;.JS");
    cmd_env_set(st, "PROMPT", CMD_DEFAULT_PROMPT);
    cmd_env_set(st, "SYSTEMROOT", "C:\\WINDOWS");
    cmd_env_set(st, "WINDIR", "C:\\WINDOWS");
    cmd_env_set(st, "HOMEDRIVE", "C:");
    cmd_env_set(st, "HOMEPATH", "\\Documents and Settings\\Darcy Reed");
    cmd_env_set(st, "USERNAME", "Darcy Reed");

    cmd_vfs_mkdir(st, "C:\\");
    cmd_vfs_mkdir(st, "C:\\WINDOWS");
    cmd_vfs_mkdir(st, "C:\\WINDOWS\\system32");
    cmd_vfs_mkdir(st, "C:\\Documents and Settings");
    cmd_vfs_mkdir(st, "C:\\Documents and Settings\\Darcy Reed");
}

pub fn cmd_parse_switches(st: &mut CmdState, switches: &str) -> String {
    let mut p = trim_left(switches);
    while let Some(rest) = p.strip_prefix('/') {
        let mut chars = rest.chars();
        let Some(sw) = chars.next() else {
            break;
        };
        let sw_up = sw.to_ascii_uppercase();
        p = chars.as_str();
        match sw_up {
            'C' => {
                st.options |= CMD_OPT_CARRY_OUT_TERM;
                return trim_left(p).to_string();
            }
            'K' => {
                st.options |= CMD_OPT_CARRY_OUT_KEEP;
                return trim_left(p).to_string();
            }
            'Q' => {
                st.options |= CMD_OPT_QUIET;
                st.echo_on = false;
            }
            'D' => {
                st.options |= CMD_OPT_DISABLE_AUTORUN;
            }
            'U' => {
                st.options |= CMD_OPT_UNICODE_OUT;
            }
            'A' => {
                st.options &= !CMD_OPT_UNICODE_OUT;
            }
            'E' => {
                if let Some(after) = p.strip_prefix(':') {
                    if starts_with_ignore_ascii_case(after, "ON") {
                        st.extensions = true;
                        st.options |= CMD_OPT_EXTENSIONS;
                        p = &after[2..];
                    } else if starts_with_ignore_ascii_case(after, "OFF") {
                        st.extensions = false;
                        st.options &= !CMD_OPT_EXTENSIONS;
                        p = &after[3..];
                    }
                }
            }
            'V' => {
                if let Some(after) = p.strip_prefix(':') {
                    if starts_with_ignore_ascii_case(after, "ON") {
                        st.delayed_expansion = true;
                        st.options |= CMD_OPT_DELAYED_EXP;
                        p = &after[2..];
                    } else if starts_with_ignore_ascii_case(after, "OFF") {
                        st.delayed_expansion = false;
                        st.options &= !CMD_OPT_DELAYED_EXP;
                        p = &after[3..];
                    }
                }
            }
            _ => {}
        }
        p = trim_left(p);
    }
    String::new()
}

/* ------------------------------------------------------------------------- */
/* Internal command ID lookup                                                */
/* ------------------------------------------------------------------------- */

pub fn cmd_lookup_builtin(name: &str) -> u32 {
    if name.is_empty() {
        return ID_CMD_UNKNOWN;
    }
    match name.to_ascii_uppercase().as_str() {
        "ECHO" => ID_CMD_ECHO,
        "SET" => ID_CMD_SET,
        "SETLOCAL" => ID_CMD_SETLOCAL,
        "ENDLOCAL" => ID_CMD_ENDLOCAL,
        "IF" => ID_CMD_IF,
        "FOR" => ID_CMD_FOR,
        "GOTO" => ID_CMD_GOTO,
        "CALL" => ID_CMD_CALL,
        "SHIFT" => ID_CMD_SHIFT,
        "REM" => ID_CMD_REM,
        "CD" | "CHDIR" => ID_CMD_CD,
        "DIR" => ID_CMD_DIR,
        "TYPE" => ID_CMD_TYPE,
        "COPY" => ID_CMD_COPY,
        "DEL" | "ERASE" => ID_CMD_DEL,
        "REN" | "RENAME" => ID_CMD_REN,
        "MOVE" => ID_CMD_MOVE,
        "MD" | "MKDIR" => ID_CMD_MD,
        "RD" | "RMDIR" => ID_CMD_RD,
        "CLS" => ID_CMD_CLS,
        "VER" => ID_CMD_VER,
        "TITLE" => ID_CMD_TITLE,
        "COLOR" => ID_CMD_COLOR,
        "PROMPT" => ID_CMD_PROMPT,
        "PATH" => ID_CMD_PATH,
        "PUSHD" => ID_CMD_PUSHD,
        "POPD" => ID_CMD_POPD,
        "EXIT" => ID_CMD_EXIT,
        "PAUSE" => ID_CMD_PAUSE,
        "ASSOC" => ID_CMD_ASSOC,
        "FTYPE" => ID_CMD_FTYPE,
        "DATE" => ID_CMD_DATE,
        "TIME" => ID_CMD_TIME,
        "VOL" => ID_CMD_VOL,
        "VERIFY" => ID_CMD_VERIFY,
        "CHCP" => ID_CMD_CHCP,
        _ => ID_CMD_UNKNOWN,
    }
}

/* ------------------------------------------------------------------------- */
/* %VAR% and !VAR! variable expansion                                        */
/* ------------------------------------------------------------------------- */

fn apply_var_modifier(val: &str, modifier: &str) -> String {
    let vlen = val.len() as isize;
    if let Some(sub) = modifier.strip_prefix('~') {
        let mut parts = sub.splitn(2, ',');
        let start_raw = parts.next().unwrap_or("0").trim().parse::<isize>().unwrap_or(0);
        let mut start = if start_raw < 0 { vlen + start_raw } else { start_raw };
        if start < 0 {
            start = 0;
        }
        if start >= vlen {
            return String::new();
        }
        let mut copy_len = vlen - start;
        if let Some(len_str) = parts.next() {
            let req = len_str.trim().parse::<isize>().unwrap_or(0);
            if req < 0 {
                copy_len = vlen + req - start;
            } else if req < copy_len {
                copy_len = req;
            }
        }
        if copy_len <= 0 {
            return String::new();
        }
        let s = start as usize;
        let e = (start + copy_len) as usize;
        return val[s..e.min(val.len())].to_string();
    }

    let Some(eq_pos) = modifier.find('=') else {
        return val.to_string();
    };
    let (star_prefix, needle) = if let Some(rest) = modifier[..eq_pos].strip_prefix('*') {
        (true, rest)
    } else {
        (false, &modifier[..eq_pos])
    };
    let repl = &modifier[eq_pos + 1..];
    if needle.is_empty() {
        return val.to_string();
    }

    if star_prefix {
        for i in 0..=val.len().saturating_sub(needle.len()) {
            if val[i..i + needle.len()].eq_ignore_ascii_case(needle) {
                return format!("{}{}", repl, &val[i + needle.len()..]);
            }
        }
        return val.to_string();
    }

    let mut out = String::new();
    let mut i = 0usize;
    while i < val.len() {
        if i + needle.len() <= val.len() && val[i..i + needle.len()].eq_ignore_ascii_case(needle) {
            out.push_str(repl);
            i += needle.len();
        } else {
            out.push(val.as_bytes()[i] as char);
            i += 1;
        }
    }
    out
}

fn format_tilde_param(st: &CmdState, raw_val: &str, mods: &str) -> String {
    let stripped = strip_outer_quotes(raw_val);
    if mods.is_empty() {
        return stripped;
    }
    let full = cmd_normalize_path(&st.cwd, &stripped);
    let drive = &full[..2];
    let base = path_basename(&full);
    let dir_only = path_dirname(&full);
    let mut path_part = if dir_only.len() >= 2 && dir_only.as_bytes()[1] == b':' {
        dir_only[2..].to_string()
    } else {
        dir_only
    };
    if !path_part.ends_with('\\') {
        path_part.push('\\');
    }

    let (name_only, ext_only) = match base.rfind('.') {
        Some(dot) => (&base[..dot], &base[dot..]),
        None => (base, ""),
    };

    let (mut has_f, mut has_d, mut has_p, mut has_n, mut has_x) = (false, false, false, false, false);
    for ch in mods.chars() {
        match ch.to_ascii_lowercase() {
            'f' => has_f = true,
            'd' => has_d = true,
            'p' => has_p = true,
            'n' => has_n = true,
            'x' => has_x = true,
            _ => {}
        }
    }
    if has_f {
        return full;
    }
    let mut out = String::new();
    if has_d { out.push_str(drive); }
    if has_p { out.push_str(&path_part); }
    if has_n { out.push_str(name_only); }
    if has_x { out.push_str(ext_only); }
    out
}

fn find_for_var(st: &CmdState, c: char) -> Option<String> {
    st.for_vars
        .iter()
        .rev()
        .find(|b| b.var_char == c)
        .map(|b| b.value.clone())
}

pub fn cmd_expand_percent(st: &mut CmdState, input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::new();
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] != b'%' {
            out.push(bytes[i] as char);
            i += 1;
            continue;
        }

        /* Batch-only %% -> literal % or %%x FOR variable */
        if i + 1 < bytes.len() && bytes[i + 1] == b'%' && st.in_batch {
            if i + 2 < bytes.len() {
                if let Some(fv) = find_for_var(st, bytes[i + 2] as char) {
                    out.push_str(&fv);
                    i += 3;
                    continue;
                }
            }
            out.push('%');
            i += 2;
            continue;
        }

        /* %~fdpnxVAR or active single-% FOR variable */
        if i + 1 < bytes.len() && bytes[i + 1] != b'%' {
            if bytes[i + 1] == b'~' {
                let mut j = i + 2;
                let mut mods = String::new();
                while j < bytes.len() && "fdpnxsatzFDPNXSATZ".contains(bytes[j] as char) {
                    mods.push(bytes[j] as char);
                    j += 1;
                }
                if j < bytes.len() {
                    let target = bytes[j] as char;
                    if target.is_ascii_digit() && st.in_batch {
                        let idx = (target as u8 - b'0') as usize;
                        let formatted = format_tilde_param(st, &st.batch_args[idx], &mods);
                        out.push_str(&formatted);
                        i = j + 1;
                        continue;
                    }
                    if let Some(fv) = find_for_var(st, target) {
                        let formatted = format_tilde_param(st, &fv, &mods);
                        out.push_str(&formatted);
                        i = j + 1;
                        continue;
                    }
                }
            } else if let Some(fv) = find_for_var(st, bytes[i + 1] as char) {
                out.push_str(&fv);
                i += 2;
                continue;
            }
        }

        /* Batch positional parameters %0..%9 and %* */
        if st.in_batch && i + 1 < bytes.len() {
            if bytes[i + 1] == b'*' {
                out.push_str(&st.batch_all_args);
                i += 2;
                continue;
            }
            if bytes[i + 1].is_ascii_digit() {
                let idx = (bytes[i + 1] - b'0') as usize;
                out.push_str(&st.batch_args[idx]);
                i += 2;
                continue;
            }
        }

        /* %VAR% or %VAR:mod% */
        let rest = &input[i + 1..];
        let Some(rel_close) = rest.find('%') else {
            out.push('%');
            i += 1;
            continue;
        };
        if rel_close == 0 {
            out.push('%');
            i += 1;
            continue;
        }
        let expr = &rest[..rel_close];
        let (var_name, modifier) = if st.extensions {
            match expr.find(':') {
                Some(colon) => (&expr[..colon], Some(&expr[colon + 1..])),
                None => (expr, None),
            }
        } else {
            (expr, None)
        };

        if let Some(val) = cmd_env_get_dynamic(st, var_name) {
            if let Some(m) = modifier {
                out.push_str(&apply_var_modifier(&val, m));
            } else {
                out.push_str(&val);
            }
        } else if !st.in_batch {
            out.push('%');
            out.push_str(expr);
            out.push('%');
        }
        i = i + 1 + rel_close + 1;
    }
    out
}

pub fn cmd_expand_delayed(st: &mut CmdState, input: &str) -> String {
    if !st.delayed_expansion {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out = String::new();
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] != b'!' {
            out.push(bytes[i] as char);
            i += 1;
            continue;
        }
        let rest = &input[i + 1..];
        let Some(rel_close) = rest.find('!') else {
            out.push('!');
            i += 1;
            continue;
        };
        if rel_close == 0 {
            out.push('!');
            i += 1;
            continue;
        }
        let expr = &rest[..rel_close];
        let (var_name, modifier) = if st.extensions {
            match expr.find(':') {
                Some(colon) => (&expr[..colon], Some(&expr[colon + 1..])),
                None => (expr, None),
            }
        } else {
            (expr, None)
        };
        if let Some(val) = cmd_env_get_dynamic(st, var_name) {
            if let Some(m) = modifier {
                out.push_str(&apply_var_modifier(&val, m));
            } else {
                out.push_str(&val);
            }
        }
        i = i + 1 + rel_close + 1;
    }
    out
}

/* ------------------------------------------------------------------------- */
/* Exact cmd.exe tokenizer                                                   */
/* ------------------------------------------------------------------------- */

fn is_delim(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b',' | b';' | b'=')
}

fn is_meta(c: u8) -> bool {
    matches!(c, b'&' | b'|' | b'<' | b'>' | b'(' | b')')
}

pub fn cmd_tokenize(line: &str) -> CmdTokenList {
    let mut out = CmdTokenList::default();
    let bytes = line.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() && out.items.len() + 1 < CMD_MAX_TOKENS {
        while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'\r' || bytes[i] == b'\n' {
            break;
        }
        let start = i;

        if bytes[i] == b'@' {
            out.items.push(CmdToken {
                kind: CmdTokenKind::At,
                text: "@".to_string(),
                redir_fd: -1,
                src_pos: start,
                src_end: start + 1,
            });
            i += 1;
            continue;
        }

        let mut fd_prefix: i32 = -1;
        if bytes[i].is_ascii_digit()
            && i + 1 < bytes.len()
            && (bytes[i + 1] == b'<' || bytes[i + 1] == b'>')
        {
            fd_prefix = (bytes[i] - b'0') as i32;
            i += 1;
        }

        if bytes[i] == b'>' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'>' {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::RedirAppend,
                    text: ">>".to_string(),
                    redir_fd: if fd_prefix >= 0 { fd_prefix } else { 1 },
                    src_pos: start,
                    src_end: i + 2,
                });
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::RedirDupOut,
                    text: ">&".to_string(),
                    redir_fd: if fd_prefix >= 0 { fd_prefix } else { 1 },
                    src_pos: start,
                    src_end: i + 2,
                });
                i += 2;
            } else {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::RedirOut,
                    text: ">".to_string(),
                    redir_fd: if fd_prefix >= 0 { fd_prefix } else { 1 },
                    src_pos: start,
                    src_end: i + 1,
                });
                i += 1;
            }
            continue;
        }

        if bytes[i] == b'<' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::RedirDupIn,
                    text: "<&".to_string(),
                    redir_fd: if fd_prefix >= 0 { fd_prefix } else { 0 },
                    src_pos: start,
                    src_end: i + 2,
                });
                i += 2;
            } else {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::RedirIn,
                    text: "<".to_string(),
                    redir_fd: if fd_prefix >= 0 { fd_prefix } else { 0 },
                    src_pos: start,
                    src_end: i + 1,
                });
                i += 1;
            }
            continue;
        }

        if bytes[i] == b'&' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::And,
                    text: "&&".to_string(),
                    redir_fd: -1,
                    src_pos: start,
                    src_end: i + 2,
                });
                i += 2;
            } else {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::Amp,
                    text: "&".to_string(),
                    redir_fd: -1,
                    src_pos: start,
                    src_end: i + 1,
                });
                i += 1;
            }
            continue;
        }

        if bytes[i] == b'|' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'|' {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::Or,
                    text: "||".to_string(),
                    redir_fd: -1,
                    src_pos: start,
                    src_end: i + 2,
                });
                i += 2;
            } else {
                out.items.push(CmdToken {
                    kind: CmdTokenKind::Pipe,
                    text: "|".to_string(),
                    redir_fd: -1,
                    src_pos: start,
                    src_end: i + 1,
                });
                i += 1;
            }
            continue;
        }

        if bytes[i] == b'(' {
            out.items.push(CmdToken {
                kind: CmdTokenKind::LParen,
                text: "(".to_string(),
                redir_fd: -1,
                src_pos: start,
                src_end: i + 1,
            });
            i += 1;
            continue;
        }

        if bytes[i] == b')' {
            out.items.push(CmdToken {
                kind: CmdTokenKind::RParen,
                text: ")".to_string(),
                redir_fd: -1,
                src_pos: start,
                src_end: i + 1,
            });
            i += 1;
            continue;
        }

        let mut buf = String::new();
        let mut in_quotes = false;
        while i < bytes.len() && bytes[i] != b'\r' && bytes[i] != b'\n' {
            let c = bytes[i];
            if c == b'"' {
                in_quotes = !in_quotes;
                buf.push('"');
                i += 1;
                continue;
            }
            if !in_quotes {
                if c == b'^' && i + 1 < bytes.len() {
                    buf.push(bytes[i + 1] as char);
                    i += 2;
                    continue;
                }
                if c == b' ' || c == b'\t' || is_meta(c) {
                    break;
                }
            }
            buf.push(c as char);
            i += 1;
        }

        out.items.push(CmdToken {
            kind: CmdTokenKind::Word,
            text: buf,
            redir_fd: -1,
            src_pos: start,
            src_end: i,
        });
    }

    out.items.push(CmdToken {
        kind: CmdTokenKind::Eol,
        text: String::new(),
        redir_fd: -1,
        src_pos: i,
        src_end: i,
    });
    out
}

/* ------------------------------------------------------------------------- */
/* Recursive-descent AST parser (NT cparse.c grammar)                        */
/* ------------------------------------------------------------------------- */

struct CmdParser<'a> {
    src: &'a str,
    toks: &'a CmdTokenList,
    pos: usize,
    ast: CmdAst,
}

impl<'a> CmdParser<'a> {
    fn peek(&self) -> &CmdToken {
        &self.toks.items[self.pos.min(self.toks.items.len() - 1)]
    }

    fn advance(&mut self) -> CmdToken {
        let t = self.peek().clone();
        if self.pos + 1 < self.toks.items.len() {
            self.pos += 1;
        }
        t
    }

    fn alloc_node(&mut self, kind: CmdNodeKind) -> i32 {
        if self.ast.nodes.len() >= CMD_MAX_NODES {
            self.ast.has_error = true;
            self.ast.error_msg = "AST node limit exceeded.".to_string();
            return -1;
        }
        let id = self.ast.nodes.len() as i32;
        self.ast.nodes.push(CmdNode::new(kind));
        id
    }

    fn is_redir_tok(k: CmdTokenKind) -> bool {
        matches!(
            k,
            CmdTokenKind::RedirIn
                | CmdTokenKind::RedirOut
                | CmdTokenKind::RedirAppend
                | CmdTokenKind::RedirDupOut
                | CmdTokenKind::RedirDupIn
        )
    }

    fn parse_redir(&mut self, node_id: usize) -> bool {
        let rt = self.advance();
        if self.ast.nodes[node_id].redirs.len() >= CMD_MAX_REDIRS {
            self.ast.has_error = true;
            self.ast.error_msg = "Too many redirections.".to_string();
            return false;
        }
        if self.peek().kind != CmdTokenKind::Word {
            self.ast.has_error = true;
            self.ast.error_msg = "The syntax of the command is incorrect.".to_string();
            return false;
        }
        let arg = self.advance();
        let redir = match rt.kind {
            CmdTokenKind::RedirIn => CmdRedir {
                kind: CmdRedirKind::In,
                src_fd: rt.redir_fd,
                dst_fd: -1,
                target: strip_outer_quotes(&arg.text),
            },
            CmdTokenKind::RedirOut => CmdRedir {
                kind: CmdRedirKind::Out,
                src_fd: rt.redir_fd,
                dst_fd: -1,
                target: strip_outer_quotes(&arg.text),
            },
            CmdTokenKind::RedirAppend => CmdRedir {
                kind: CmdRedirKind::Append,
                src_fd: rt.redir_fd,
                dst_fd: -1,
                target: strip_outer_quotes(&arg.text),
            },
            CmdTokenKind::RedirDupOut => {
                let d = arg.text.as_bytes().first().copied().unwrap_or(b'1');
                CmdRedir {
                    kind: CmdRedirKind::DupOut,
                    src_fd: rt.redir_fd,
                    dst_fd: if d.is_ascii_digit() { (d - b'0') as i32 } else { 1 },
                    target: String::new(),
                }
            }
            _ => {
                let d = arg.text.as_bytes().first().copied().unwrap_or(b'0');
                CmdRedir {
                    kind: CmdRedirKind::DupIn,
                    src_fd: rt.redir_fd,
                    dst_fd: if d.is_ascii_digit() { (d - b'0') as i32 } else { 0 },
                    target: String::new(),
                }
            }
        };
        self.ast.nodes[node_id].redirs.push(redir);
        true
    }

    fn parse_if(&mut self, suppress_echo: bool) -> i32 {
        let id = self.alloc_node(CmdNodeKind::If);
        if id < 0 {
            return -1;
        }
        let uid = id as usize;
        self.ast.nodes[uid].suppress_echo = suppress_echo;

        if self.peek().kind == CmdTokenKind::Word && self.peek().text.eq_ignore_ascii_case("/I") {
            self.ast.nodes[uid].if_ignore_case = true;
            self.advance();
        }
        if self.peek().kind == CmdTokenKind::Word && self.peek().text.eq_ignore_ascii_case("NOT") {
            self.ast.nodes[uid].if_not = true;
            self.advance();
        }
        if self.peek().kind == CmdTokenKind::Word && self.peek().text.eq_ignore_ascii_case("/I") {
            self.ast.nodes[uid].if_ignore_case = true;
            self.advance();
        }

        if self.peek().kind != CmdTokenKind::Word {
            self.ast.has_error = true;
            self.ast.error_msg = "The syntax of the command is incorrect.".to_string();
            return -1;
        }

        let t = self.peek().clone();
        if t.text.eq_ignore_ascii_case("ERRORLEVEL") {
            self.advance();
            self.ast.nodes[uid].if_cond = CmdIfCondKind::Errorlevel;
            self.ast.nodes[uid].if_lhs = self.advance().text;
        } else if t.text.eq_ignore_ascii_case("EXIST") {
            self.advance();
            self.ast.nodes[uid].if_cond = CmdIfCondKind::Exist;
            self.ast.nodes[uid].if_lhs = self.advance().text;
        } else if t.text.eq_ignore_ascii_case("DEFINED") {
            self.advance();
            self.ast.nodes[uid].if_cond = CmdIfCondKind::Defined;
            self.ast.nodes[uid].if_lhs = self.advance().text;
        } else {
            let first = self.advance().text;
            if let Some(pos) = first.find("==") {
                self.ast.nodes[uid].if_cond = CmdIfCondKind::EqEq;
                self.ast.nodes[uid].if_lhs = first[..pos].to_string();
                let rem = &first[pos + 2..];
                if !rem.is_empty() {
                    self.ast.nodes[uid].if_rhs = rem.to_string();
                } else if self.peek().kind == CmdTokenKind::Word {
                    self.ast.nodes[uid].if_rhs = self.advance().text;
                }
            } else if self.peek().kind == CmdTokenKind::Word {
                let op = self.advance().text;
                self.ast.nodes[uid].if_lhs = first;
                self.ast.nodes[uid].if_cond = match op.to_ascii_uppercase().as_str() {
                    "==" => CmdIfCondKind::EqEq,
                    "EQU" => CmdIfCondKind::Equ,
                    "NEQ" => CmdIfCondKind::Neq,
                    "LSS" => CmdIfCondKind::Lss,
                    "LEQ" => CmdIfCondKind::Leq,
                    "GTR" => CmdIfCondKind::Gtr,
                    "GEQ" => CmdIfCondKind::Geq,
                    _ => {
                        self.ast.has_error = true;
                        self.ast.error_msg = "The syntax of the command is incorrect.".to_string();
                        return -1;
                    }
                };
                if self.peek().kind == CmdTokenKind::Word {
                    self.ast.nodes[uid].if_rhs = self.advance().text;
                }
            } else {
                self.ast.has_error = true;
                self.ast.error_msg = "The syntax of the command is incorrect.".to_string();
                return -1;
            }
        }

        let then_node = self.parse_s0();
        self.ast.nodes[uid].left = then_node;

        if self.peek().kind == CmdTokenKind::Word && self.peek().text.eq_ignore_ascii_case("ELSE") {
            self.advance();
            let else_node = self.parse_s0();
            self.ast.nodes[uid].else_branch = else_node;
        }
        id
    }

    fn parse_for(&mut self, suppress_echo: bool) -> i32 {
        let id = self.alloc_node(CmdNodeKind::For);
        if id < 0 {
            return -1;
        }
        let uid = id as usize;
        self.ast.nodes[uid].suppress_echo = suppress_echo;
        self.ast.nodes[uid].for_mode = CmdForMode::Plain;

        if self.peek().kind == CmdTokenKind::Word && self.peek().text.starts_with('/') {
            let sw = self.advance();
            if sw.text.eq_ignore_ascii_case("/L") {
                self.ast.nodes[uid].for_mode = CmdForMode::Range;
            } else if sw.text.eq_ignore_ascii_case("/D") {
                self.ast.nodes[uid].for_mode = CmdForMode::Dir;
            } else if sw.text.eq_ignore_ascii_case("/F") {
                self.ast.nodes[uid].for_mode = CmdForMode::File;
                if self.peek().kind == CmdTokenKind::Word && self.peek().text.starts_with('"') {
                    let opts = self.advance().text;
                    self.ast.nodes[uid].for_opts = strip_outer_quotes(&opts);
                }
            }
        }

        let vt = self.advance();
        if vt.kind != CmdTokenKind::Word || !vt.text.starts_with('%') {
            self.ast.has_error = true;
            self.ast.error_msg = "FOR variable was unexpected at this time.".to_string();
            return -1;
        }
        let vbytes = vt.text.as_bytes();
        let vchar = if vbytes.len() >= 3 && vbytes[1] == b'%' {
            vbytes[2] as char
        } else if vbytes.len() >= 2 {
            vbytes[1] as char
        } else {
            '\0'
        };
        self.ast.nodes[uid].for_var = vchar;

        let in_tok = self.advance();
        if in_tok.kind != CmdTokenKind::Word || !in_tok.text.eq_ignore_ascii_case("IN") {
            self.ast.has_error = true;
            self.ast.error_msg = "IN was expected in FOR statement.".to_string();
            return -1;
        }

        if self.peek().kind != CmdTokenKind::LParen {
            self.ast.has_error = true;
            self.ast.error_msg = "( was expected in FOR statement.".to_string();
            return -1;
        }
        let lp = self.advance();
        let set_start = lp.src_end;
        let mut depth = 1i32;
        let mut set_end = set_start;
        while self.peek().kind != CmdTokenKind::Eol && depth > 0 {
            let cur = self.advance();
            if cur.kind == CmdTokenKind::LParen {
                depth += 1;
            } else if cur.kind == CmdTokenKind::RParen {
                depth -= 1;
                if depth == 0 {
                    set_end = cur.src_pos;
                    break;
                }
            }
        }
        if depth != 0 {
            self.ast.has_error = true;
            self.ast.error_msg = "Unmatched ( in FOR statement.".to_string();
            return -1;
        }

        if set_end >= set_start {
            self.ast.nodes[uid].for_set = self.src[set_start..set_end].to_string();
        }

        let do_tok = self.advance();
        if do_tok.kind != CmdTokenKind::Word || !do_tok.text.eq_ignore_ascii_case("DO") {
            self.ast.has_error = true;
            self.ast.error_msg = "DO was expected in FOR statement.".to_string();
            return -1;
        }

        let body = self.parse_s0();
        self.ast.nodes[uid].left = body;
        id
    }

    fn parse_s4(&mut self) -> i32 {
        let mut suppress_echo = false;
        while self.peek().kind == CmdTokenKind::At {
            suppress_echo = true;
            self.advance();
        }

        match self.peek().kind {
            CmdTokenKind::Eol | CmdTokenKind::RParen => return -1,
            CmdTokenKind::LParen => {
                self.advance();
                let id = self.alloc_node(CmdNodeKind::Paren);
                if id < 0 {
                    return -1;
                }
                let uid = id as usize;
                self.ast.nodes[uid].suppress_echo = suppress_echo;
                let inner = self.parse_s0();
                self.ast.nodes[uid].left = inner;
                if self.peek().kind == CmdTokenKind::RParen {
                    self.advance();
                } else {
                    self.ast.has_error = true;
                    self.ast.error_msg = "Unmatched parenthesis.".to_string();
                    return -1;
                }
                while Self::is_redir_tok(self.peek().kind) {
                    if !self.parse_redir(uid) {
                        return -1;
                    }
                }
                return id;
            }
            CmdTokenKind::Word => {
                if self.peek().text.eq_ignore_ascii_case("IF") {
                    self.advance();
                    return self.parse_if(suppress_echo);
                }
                if self.peek().text.eq_ignore_ascii_case("FOR") {
                    self.advance();
                    return self.parse_for(suppress_echo);
                }
                if self.peek().text.eq_ignore_ascii_case("REM") || self.peek().text.starts_with("::") {
                    let id = self.alloc_node(CmdNodeKind::Rem);
                    if id < 0 {
                        return -1;
                    }
                    self.ast.nodes[id as usize].suppress_echo = suppress_echo;
                    while self.peek().kind != CmdTokenKind::Eol {
                        self.advance();
                    }
                    return id;
                }
            }
            _ => {}
        }

        let id = self.alloc_node(CmdNodeKind::Simple);
        if id < 0 {
            return -1;
        }
        let uid = id as usize;
        self.ast.nodes[uid].suppress_echo = suppress_echo;

        let mut have_name = false;
        let mut raw_start = 0usize;
        let mut raw_end = 0usize;
        let mut have_raw = false;

        loop {
            let cur_kind = self.peek().kind;
            if matches!(
                cur_kind,
                CmdTokenKind::Eol
                    | CmdTokenKind::Amp
                    | CmdTokenKind::And
                    | CmdTokenKind::Or
                    | CmdTokenKind::Pipe
                    | CmdTokenKind::RParen
            ) {
                break;
            }
            if have_name
                && cur_kind == CmdTokenKind::Word
                && self.peek().text.eq_ignore_ascii_case("ELSE")
            {
                break;
            }
            if Self::is_redir_tok(cur_kind) {
                if !self.parse_redir(uid) {
                    return -1;
                }
                continue;
            }
            if cur_kind == CmdTokenKind::Word {
                let cur = self.advance();
                if !have_name {
                    have_name = true;
                    if starts_with_ignore_ascii_case(&cur.text, "ECHO")
                        && cur.text.len() > 4
                        && "./:\\+;=[]".contains(cur.text.as_bytes()[4] as char)
                    {
                        self.ast.nodes[uid].cmd_name = "ECHO".to_string();
                        if cur.text.len() > 5 {
                            self.ast.nodes[uid].args.push(cur.text[5..].to_string());
                            raw_start = cur.src_pos + 5;
                            raw_end = cur.src_end;
                            have_raw = true;
                        } else {
                            self.ast.nodes[uid].args.push(String::new());
                            raw_start = cur.src_pos + 4;
                            raw_end = cur.src_end;
                            have_raw = true;
                        }
                    } else {
                        self.ast.nodes[uid].cmd_name = cur.text;
                    }
                } else {
                    if self.ast.nodes[uid].args.len() < CMD_MAX_ARGS {
                        self.ast.nodes[uid].args.push(cur.text);
                    }
                    if !have_raw {
                        raw_start = cur.src_pos;
                        have_raw = true;
                    }
                    raw_end = cur.src_end;
                }
            } else {
                self.advance();
            }
        }

        if have_raw && raw_end >= raw_start && raw_end <= self.src.len() {
            self.ast.nodes[uid].raw_args = self.src[raw_start..raw_end].to_string();
        }
        id
    }

    fn parse_s3(&mut self) -> i32 {
        let mut left = self.parse_s4();
        while self.peek().kind == CmdTokenKind::Pipe {
            self.advance();
            let right = self.parse_s4();
            let bin = self.alloc_node(CmdNodeKind::Pipe);
            if bin < 0 {
                return -1;
            }
            self.ast.nodes[bin as usize].left = left;
            self.ast.nodes[bin as usize].right = right;
            left = bin;
        }
        left
    }

    fn parse_s2(&mut self) -> i32 {
        let mut left = self.parse_s3();
        while self.peek().kind == CmdTokenKind::And {
            self.advance();
            let right = self.parse_s3();
            let bin = self.alloc_node(CmdNodeKind::And);
            if bin < 0 {
                return -1;
            }
            self.ast.nodes[bin as usize].left = left;
            self.ast.nodes[bin as usize].right = right;
            left = bin;
        }
        left
    }

    fn parse_s1(&mut self) -> i32 {
        let mut left = self.parse_s2();
        while self.peek().kind == CmdTokenKind::Or {
            self.advance();
            let right = self.parse_s2();
            let bin = self.alloc_node(CmdNodeKind::Or);
            if bin < 0 {
                return -1;
            }
            self.ast.nodes[bin as usize].left = left;
            self.ast.nodes[bin as usize].right = right;
            left = bin;
        }
        left
    }

    fn parse_s0(&mut self) -> i32 {
        let mut left = self.parse_s1();
        while self.peek().kind == CmdTokenKind::Amp {
            self.advance();
            if matches!(self.peek().kind, CmdTokenKind::Eol | CmdTokenKind::RParen) {
                break;
            }
            let right = self.parse_s1();
            let bin = self.alloc_node(CmdNodeKind::Seq);
            if bin < 0 {
                return -1;
            }
            self.ast.nodes[bin as usize].left = left;
            self.ast.nodes[bin as usize].right = right;
            left = bin;
        }
        left
    }
}

pub fn cmd_parse_line(line: &str) -> CmdAst {
    let toks = cmd_tokenize(line);
    if toks.items.len() <= 1 {
        return CmdAst::default();
    }
    let mut parser = CmdParser {
        src: line,
        toks: &toks,
        pos: 0,
        ast: CmdAst::default(),
    };
    let root = parser.parse_s0();
    parser.ast.root = root;
    parser.ast
}

/* ------------------------------------------------------------------------- */
/* SET /A 32-bit signed arithmetic expression evaluator                      */
/* ------------------------------------------------------------------------- */

struct CmdArith<'a> {
    st: &'a mut CmdState,
    src: Vec<u8>,
    pos: usize,
    err: i32,
}

impl<'a> CmdArith<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.src.len() && (self.src[self.pos] == b' ' || self.src[self.pos] == b'\t') {
            self.pos += 1;
        }
    }

    fn peek(&self) -> u8 {
        self.src.get(self.pos).copied().unwrap_or(0)
    }

    fn peek_at(&self, offset: usize) -> u8 {
        self.src.get(self.pos + offset).copied().unwrap_or(0)
    }

    fn parse_primary(&mut self) -> i32 {
        self.skip_ws();
        let c = self.peek();
        if c == b'(' {
            self.pos += 1;
            let v = self.parse_comma();
            self.skip_ws();
            if self.peek() == b')' {
                self.pos += 1;
            } else {
                self.err = CMD_ERR_SET_A_SYNTAX;
            }
            return v;
        }
        if c.is_ascii_digit() {
            let start = self.pos;
            if c == b'0' && matches!(self.peek_at(1), b'x' | b'X') {
                self.pos += 2;
                while self.peek().is_ascii_hexdigit() {
                    self.pos += 1;
                }
            } else {
                while self.peek().is_ascii_digit() {
                    self.pos += 1;
                }
            }
            let tok = String::from_utf8_lossy(&self.src[start..self.pos]);
            return match parse_c_int32(&tok) {
                Some(v) => v,
                None => {
                    self.err = CMD_ERR_SET_A_SYNTAX;
                    0
                }
            };
        }
        if c.is_ascii_alphabetic() || c == b'_' {
            let start = self.pos;
            while self.peek().is_ascii_alphanumeric() || self.peek() == b'_' {
                self.pos += 1;
            }
            let name = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
            if let Some(val) = cmd_env_get_dynamic(self.st, &name) {
                return parse_c_int32(&val).unwrap_or(0);
            }
            return 0;
        }
        self.err = CMD_ERR_SET_A_SYNTAX;
        0
    }

    fn parse_unary(&mut self) -> i32 {
        self.skip_ws();
        match self.peek() {
            b'+' => { self.pos += 1; self.parse_unary() }
            b'-' => { self.pos += 1; 0i32.wrapping_sub(self.parse_unary()) }
            b'~' => { self.pos += 1; !self.parse_unary() }
            b'!' => { self.pos += 1; if self.parse_unary() == 0 { 1 } else { 0 } }
            _ => self.parse_primary(),
        }
    }

    fn parse_mul(&mut self) -> i32 {
        let mut left = self.parse_unary();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            let c = self.peek();
            let next = self.peek_at(1);
            if c == b'*' && next != b'=' {
                self.pos += 1;
                let r = self.parse_unary();
                left = left.wrapping_mul(r);
            } else if c == b'/' && next != b'=' {
                self.pos += 1;
                let r = self.parse_unary();
                if r == 0 {
                    self.err = CMD_ERR_SET_A_DIV_ZERO;
                    return 0;
                }
                left = left.wrapping_div(r);
            } else if c == b'%' && next != b'=' {
                self.pos += 1;
                let r = self.parse_unary();
                if r == 0 {
                    self.err = CMD_ERR_SET_A_DIV_ZERO;
                    return 0;
                }
                left = left.wrapping_rem(r);
            } else {
                break;
            }
        }
        left
    }

    fn parse_add(&mut self) -> i32 {
        let mut left = self.parse_mul();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            let c = self.peek();
            let next = self.peek_at(1);
            if c == b'+' && next != b'=' {
                self.pos += 1;
                let r = self.parse_mul();
                left = left.wrapping_add(r);
            } else if c == b'-' && next != b'=' {
                self.pos += 1;
                let r = self.parse_mul();
                left = left.wrapping_sub(r);
            } else {
                break;
            }
        }
        left
    }

    fn parse_shift(&mut self) -> i32 {
        let mut left = self.parse_add();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            if self.peek() == b'<' && self.peek_at(1) == b'<' && self.peek_at(2) != b'=' {
                self.pos += 2;
                let sh = (self.parse_add() as u32) & 31;
                left = left.wrapping_shl(sh);
            } else if self.peek() == b'>' && self.peek_at(1) == b'>' && self.peek_at(2) != b'=' {
                self.pos += 2;
                let sh = (self.parse_add() as u32) & 31;
                left = left.wrapping_shr(sh);
            } else {
                break;
            }
        }
        left
    }

    fn parse_bitand(&mut self) -> i32 {
        let mut left = self.parse_shift();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            if self.peek() == b'&' && self.peek_at(1) != b'=' {
                self.pos += 1;
                left &= self.parse_shift();
            } else {
                break;
            }
        }
        left
    }

    fn parse_bitxor(&mut self) -> i32 {
        let mut left = self.parse_bitand();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            if self.peek() == b'^' && self.peek_at(1) != b'=' {
                self.pos += 1;
                left ^= self.parse_bitand();
            } else {
                break;
            }
        }
        left
    }

    fn parse_bitor(&mut self) -> i32 {
        let mut left = self.parse_bitxor();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            if self.peek() == b'|' && self.peek_at(1) != b'=' {
                self.pos += 1;
                left |= self.parse_bitxor();
            } else {
                break;
            }
        }
        left
    }

    fn parse_assign(&mut self) -> i32 {
        self.skip_ws();
        let saved = self.pos;

        if self.peek().is_ascii_alphabetic() || self.peek() == b'_' {
            let start = self.pos;
            while self.peek().is_ascii_alphanumeric() || self.peek() == b'_' {
                self.pos += 1;
            }
            let name = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
            self.skip_ws();

            let op = if self.peek() == b'=' {
                self.pos += 1; 1
            } else if self.peek() == b'+' && self.peek_at(1) == b'=' {
                self.pos += 2; 2
            } else if self.peek() == b'-' && self.peek_at(1) == b'=' {
                self.pos += 2; 3
            } else if self.peek() == b'*' && self.peek_at(1) == b'=' {
                self.pos += 2; 4
            } else if self.peek() == b'/' && self.peek_at(1) == b'=' {
                self.pos += 2; 5
            } else if self.peek() == b'%' && self.peek_at(1) == b'=' {
                self.pos += 2; 6
            } else if self.peek() == b'&' && self.peek_at(1) == b'=' {
                self.pos += 2; 7
            } else if self.peek() == b'^' && self.peek_at(1) == b'=' {
                self.pos += 2; 8
            } else if self.peek() == b'|' && self.peek_at(1) == b'=' {
                self.pos += 2; 9
            } else if self.peek() == b'<' && self.peek_at(1) == b'<' && self.peek_at(2) == b'=' {
                self.pos += 3; 10
            } else if self.peek() == b'>' && self.peek_at(1) == b'>' && self.peek_at(2) == b'=' {
                self.pos += 3; 11
            } else {
                0
            };

            if op != 0 {
                let rhs = self.parse_assign();
                if self.err != CMD_ERR_SUCCESS {
                    return 0;
                }
                let cur = if op == 1 {
                    0
                } else {
                    cmd_env_get_dynamic(self.st, &name)
                        .and_then(|v| parse_c_int32(&v))
                        .unwrap_or(0)
                };
                let res = match op {
                    1 => rhs,
                    2 => cur.wrapping_add(rhs),
                    3 => cur.wrapping_sub(rhs),
                    4 => cur.wrapping_mul(rhs),
                    5 => {
                        if rhs == 0 {
                            self.err = CMD_ERR_SET_A_DIV_ZERO;
                            return 0;
                        }
                        cur.wrapping_div(rhs)
                    }
                    6 => {
                        if rhs == 0 {
                            self.err = CMD_ERR_SET_A_DIV_ZERO;
                            return 0;
                        }
                        cur.wrapping_rem(rhs)
                    }
                    7 => cur & rhs,
                    8 => cur ^ rhs,
                    9 => cur | rhs,
                    10 => cur.wrapping_shl((rhs as u32) & 31),
                    11 => cur.wrapping_shr((rhs as u32) & 31),
                    _ => rhs,
                };
                cmd_env_set(self.st, &name, &res.to_string());
                return res;
            }
        }

        self.pos = saved;
        self.parse_bitor()
    }

    fn parse_comma(&mut self) -> i32 {
        let mut v = self.parse_assign();
        while self.err == CMD_ERR_SUCCESS {
            self.skip_ws();
            if self.peek() == b',' {
                self.pos += 1;
                v = self.parse_assign();
            } else {
                break;
            }
        }
        v
    }
}

pub fn cmd_eval_set_a(st: &mut CmdState, expr: &str) -> Result<i32, i32> {
    let trimmed = trim_right(trim_left(expr));
    let clean = strip_outer_quotes(trimmed);
    let mut a = CmdArith {
        st,
        src: clean.into_bytes(),
        pos: 0,
        err: CMD_ERR_SUCCESS,
    };
    let val = a.parse_comma();
    a.skip_ws();
    if a.err == CMD_ERR_SUCCESS && a.pos < a.src.len() {
        a.err = CMD_ERR_SET_A_SYNTAX;
    }
    if a.err != CMD_ERR_SUCCESS {
        Err(a.err)
    } else {
        Ok(val)
    }
}

/* ------------------------------------------------------------------------- */
/* PROMPT $code formatting                                                   */
/* ------------------------------------------------------------------------- */

pub fn cmd_format_prompt(st: &CmdState) -> String {
    let bytes = st.prompt.as_bytes();
    let mut out = String::new();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'$' || i + 1 >= bytes.len() {
            out.push(bytes[i] as char);
            i += 1;
            continue;
        }
        i += 1;
        let code = (bytes[i] as char).to_ascii_uppercase();
        i += 1;
        match code {
            'A' => out.push('&'),
            'B' => out.push('|'),
            'C' => out.push('('),
            'D' => out.push_str(&st.current_date),
            'E' => out.push('\x1B'),
            'F' => out.push(')'),
            'G' => out.push('>'),
            'H' => { out.pop(); }
            'L' => out.push('<'),
            'N' => out.push(st.cwd.chars().next().unwrap_or('C')),
            'P' => out.push_str(&st.cwd),
            'Q' => out.push('='),
            'S' => out.push(' '),
            'T' => out.push_str(&st.current_time),
            'V' => out.push_str(CMD_PE_VERSION_STR),
            '_' => out.push('\n'),
            '$' => out.push('$'),
            '+' => {
                for _ in 0..st.dir_stack.len() {
                    out.push('+');
                }
            }
            _ => {}
        }
    }
    out
}

/* ------------------------------------------------------------------------- */
/* Built-in command execution                                                */
/* ------------------------------------------------------------------------- */

fn exec_simple(st: &mut CmdState, node: &CmdNode) -> i32 {
    let cmd_name_exp = cmd_expand_delayed(st, &node.cmd_name);
    let cmd_name = strip_outer_quotes(&cmd_name_exp);
    let raw_args = cmd_expand_delayed(st, &node.raw_args);
    let args: Vec<String> = node.args.iter().map(|a| cmd_expand_delayed(st, a)).collect();

    /* Drive switch command, e.g. "D:" */
    let cb = cmd_name.as_bytes();
    if cb.len() == 2 && cb[0].is_ascii_alphabetic() && cb[1] == b':' {
        let d = (cb[0] as char).to_ascii_uppercase();
        st.cwd = format!("{}:\\", d);
        let cwd_clone = st.cwd.clone();
        cmd_vfs_mkdir(st, &cwd_clone);
        return CMD_ERR_SUCCESS;
    }

    let id = cmd_lookup_builtin(&cmd_name);
    match id {
        ID_CMD_ECHO => {
            if args.is_empty() {
                write_stdout(st, if st.echo_on { "ECHO is on.\n" } else { "ECHO is off.\n" });
            } else if args.len() == 1
                && args[0].eq_ignore_ascii_case("ON")
                && raw_args.eq_ignore_ascii_case("ON")
            {
                st.echo_on = true;
            } else if args.len() == 1
                && args[0].eq_ignore_ascii_case("OFF")
                && raw_args.eq_ignore_ascii_case("OFF")
            {
                st.echo_on = false;
            } else if args.len() == 1
                && args[0].is_empty()
                && (raw_args.is_empty()
                    || raw_args
                        .chars()
                        .next()
                        .is_some_and(|c| "./:\\+;=[]".contains(c)))
            {
                write_stdout(st, "\n");
            } else {
                write_stdout(st, &raw_args);
                write_stdout(st, "\n");
            }
            st.errorlevel
        }

        ID_CMD_SET => {
            if args.is_empty() {
                let lines: Vec<String> = st
                    .env
                    .iter()
                    .map(|e| format!("{}={}\n", e.name, e.value))
                    .collect();
                for l in lines {
                    write_stdout(st, &l);
                }
                return CMD_ERR_SUCCESS;
            }
            if args[0].eq_ignore_ascii_case("/A") {
                let expr = trim_left(&raw_args);
                let expr = if starts_with_ignore_ascii_case(expr, "/A") {
                    trim_left(&expr[2..])
                } else {
                    expr
                };
                return match cmd_eval_set_a(st, expr) {
                    Ok(val) => {
                        if !st.in_batch {
                            write_stdout(st, &val.to_string());
                        }
                        CMD_ERR_SUCCESS
                    }
                    Err(err) => {
                        if err == CMD_ERR_SET_A_DIV_ZERO {
                            write_stderr(st, "Divide by zero error.\n");
                        } else {
                            write_stderr(
                                st,
                                "Invalid number.  Numeric constants are either decimal (17), hexadecimal (0x11), or octal (021).\n",
                            );
                        }
                        err
                    }
                };
            }
            let p_owned = strip_outer_quotes(trim_left(&raw_args));
            if let Some(eq_pos) = p_owned.find('=') {
                let vname = &p_owned[..eq_pos];
                let vval = &p_owned[eq_pos + 1..];
                cmd_env_set(st, vname, vval);
                CMD_ERR_SUCCESS
            } else {
                let matches: Vec<String> = st
                    .env
                    .iter()
                    .filter(|e| starts_with_ignore_ascii_case(&e.name, &p_owned))
                    .map(|e| format!("{}={}\n", e.name, e.value))
                    .collect();
                if matches.is_empty() {
                    write_stderr(st, &format!("Environment variable {} not defined\n", p_owned));
                    CMD_ERR_GENERAL
                } else {
                    for m in matches {
                        write_stdout(st, &m);
                    }
                    CMD_ERR_SUCCESS
                }
            }
        }

        ID_CMD_SETLOCAL => {
            if st.local_stack.len() >= CMD_MAX_LOCAL_DEPTH {
                write_stderr(st, "Maximum setlocal recursion level reached.\n");
                return CMD_ERR_GENERAL;
            }
            st.local_stack.push(CmdLocalFrame {
                vars: st.env.clone(),
                cwd: st.cwd.clone(),
                extensions: st.extensions,
                delayed_expansion: st.delayed_expansion,
            });
            for a in &args {
                if a.eq_ignore_ascii_case("ENABLEEXTENSIONS") {
                    st.extensions = true;
                } else if a.eq_ignore_ascii_case("DISABLEEXTENSIONS") {
                    st.extensions = false;
                } else if a.eq_ignore_ascii_case("ENABLEDELAYEDEXPANSION") {
                    st.delayed_expansion = true;
                } else if a.eq_ignore_ascii_case("DISABLEDELAYEDEXPANSION") {
                    st.delayed_expansion = false;
                }
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_ENDLOCAL => {
            if let Some(f) = st.local_stack.pop() {
                st.env = f.vars;
                st.cwd = f.cwd;
                st.extensions = f.extensions;
                st.delayed_expansion = f.delayed_expansion;
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_GOTO => {
            if args.is_empty() {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            let lbl = args[0].strip_prefix(':').unwrap_or(&args[0]);
            st.goto_pending = true;
            if lbl.eq_ignore_ascii_case("EOF") {
                st.goto_eof = true;
                st.goto_label.clear();
            } else {
                st.goto_eof = false;
                st.goto_label = lbl.to_string();
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_CALL => {
            if args.is_empty() {
                return CMD_ERR_SUCCESS;
            }
            if let Some(lbl) = args[0].strip_prefix(':') {
                if st.call_stack.len() >= CMD_MAX_CALL_DEPTH {
                    return CMD_ERR_GENERAL;
                }
                st.call_stack.push(CmdCallFrame {
                    args: st.batch_args.clone(),
                    all_args: st.batch_all_args.clone(),
                    return_line: 0,
                });
                for k in 0..10 {
                    st.batch_args[k] = args.get(k).cloned().unwrap_or_default();
                }
                st.batch_all_args = if args.len() > 1 {
                    args[1..].join(" ")
                } else {
                    String::new()
                };
                st.goto_pending = true;
                st.goto_eof = false;
                st.goto_label = lbl.to_string();
                return CMD_ERR_SUCCESS;
            }
            cmd_execute_line(st, &raw_args)
        }

        ID_CMD_SHIFT => {
            let mut start = 0usize;
            if let Some(first) = args.first() {
                let fb = first.as_bytes();
                if fb.len() >= 2 && fb[0] == b'/' && (b'0'..=b'8').contains(&fb[1]) {
                    start = (fb[1] - b'0') as usize;
                }
            }
            for k in start..9 {
                st.batch_args[k] = st.batch_args[k + 1].clone();
            }
            st.batch_args[9].clear();
            CMD_ERR_SUCCESS
        }

        ID_CMD_CD => {
            if args.is_empty() {
                let line = format!("{}\n", st.cwd);
                write_stdout(st, &line);
                return CMD_ERR_SUCCESS;
            }
            let target = if starts_with_ignore_ascii_case(&raw_args, "/D")
                && raw_args.as_bytes().get(2).is_some_and(|c| *c == b' ' || *c == b'\t')
            {
                trim_left(&raw_args[2..])
            } else {
                raw_args.as_str()
            };
            let norm = cmd_normalize_path(&st.cwd, target);
            if cmd_vfs_find(st, &norm).is_some_and(|i| st.vfs[i].is_dir) {
                st.cwd = norm;
                CMD_ERR_SUCCESS
            } else {
                write_stderr(st, "The system cannot find the path specified.\n");
                CMD_ERR_GENERAL
            }
        }

        ID_CMD_PUSHD => {
            if args.is_empty() {
                let lines: Vec<String> = st
                    .dir_stack
                    .iter()
                    .rev()
                    .map(|d| format!("{}\n", d))
                    .collect();
                for l in lines {
                    write_stdout(st, &l);
                }
                return CMD_ERR_SUCCESS;
            }
            let norm = cmd_normalize_path(&st.cwd, &raw_args);
            if !cmd_vfs_find(st, &norm).is_some_and(|i| st.vfs[i].is_dir) {
                write_stderr(st, "The system cannot find the path specified.\n");
                return CMD_ERR_GENERAL;
            }
            if st.dir_stack.len() < CMD_MAX_DIR_STACK {
                st.dir_stack.push(st.cwd.clone());
            }
            st.cwd = norm;
            CMD_ERR_SUCCESS
        }

        ID_CMD_POPD => {
            if let Some(prev) = st.dir_stack.pop() {
                st.cwd = prev;
                CMD_ERR_SUCCESS
            } else {
                CMD_ERR_GENERAL
            }
        }

        ID_CMD_MD => {
            if args.is_empty() {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            for a in &args {
                let norm = cmd_normalize_path(&st.cwd, a);
                if st.extensions {
                    let bytes = norm.as_bytes();
                    for k in 3..bytes.len() {
                        if bytes[k] == b'\\' {
                            let partial = norm[..k].to_string();
                            cmd_vfs_mkdir(st, &partial);
                        }
                    }
                }
                cmd_vfs_mkdir(st, &norm);
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_RD => {
            let mut recursive = false;
            let mut err = CMD_ERR_SUCCESS;
            for a in &args {
                if a.eq_ignore_ascii_case("/S") {
                    recursive = true;
                } else if a.eq_ignore_ascii_case("/Q") {
                    // quiet
                } else {
                    let norm = cmd_normalize_path(&st.cwd, a);
                    if !cmd_vfs_find(st, &norm).is_some_and(|i| st.vfs[i].is_dir) {
                        write_stderr(st, "The system cannot find the file specified.\n");
                        err = CMD_ERR_GENERAL;
                        continue;
                    }
                    let prefix = format!("{}\\", norm);
                    let has_children = st
                        .vfs
                        .iter()
                        .any(|e| starts_with_ignore_ascii_case(&e.path, &prefix));
                    if has_children && !recursive {
                        write_stderr(st, "The directory is not empty.\n");
                        err = CMD_ERR_GENERAL;
                        continue;
                    }
                    st.vfs.retain(|e| {
                        !e.path.eq_ignore_ascii_case(&norm)
                            && !starts_with_ignore_ascii_case(&e.path, &prefix)
                    });
                }
            }
            err
        }

        ID_CMD_DIR => {
            let mut bare = false;
            let mut only_dirs = false;
            let mut only_files = false;
            let mut spec = "*".to_string();
            for a in &args {
                if a.eq_ignore_ascii_case("/B") {
                    bare = true;
                } else if a.eq_ignore_ascii_case("/A:D") || a.eq_ignore_ascii_case("/AD") {
                    only_dirs = true;
                } else if a.eq_ignore_ascii_case("/A:-D") || a.eq_ignore_ascii_case("/A-D") {
                    only_files = true;
                } else if !a.starts_with('/') {
                    spec = strip_outer_quotes(a);
                }
            }

            let (dir_path, pattern) = if spec.contains('*') || spec.contains('?') {
                if spec.contains('\\') || spec.contains(':') {
                    let full = cmd_normalize_path(&st.cwd, &spec);
                    (path_dirname(&full), path_basename(&full).to_string())
                } else {
                    (st.cwd.clone(), spec)
                }
            } else {
                let full = cmd_normalize_path(&st.cwd, &spec);
                if cmd_vfs_find(st, &full).is_some_and(|i| st.vfs[i].is_dir) {
                    (full, "*".to_string())
                } else {
                    (path_dirname(&full), path_basename(&full).to_string())
                }
            };

            if !bare {
                let drive = dir_path.chars().next().unwrap_or('C');
                let hdr = format!(
                    " Volume in drive {} is {}\n Volume Serial Number is {}\n\n Directory of {}\n\n",
                    drive, st.vol_label, st.vol_serial, dir_path
                );
                write_stdout(st, &hdr);
            }

            let mut file_count = 0u32;
            let mut dir_count = 0u32;
            let mut total_bytes = 0usize;
            let mut out_lines = Vec::new();

            for e in &st.vfs {
                if e.path.eq_ignore_ascii_case(&dir_path) {
                    continue;
                }
                if !path_dirname(&e.path).eq_ignore_ascii_case(&dir_path) {
                    continue;
                }
                if only_dirs && !e.is_dir {
                    continue;
                }
                if only_files && e.is_dir {
                    continue;
                }
                let base = path_basename(&e.path);
                if !cmd_wildcard_match(&pattern, base) {
                    continue;
                }
                if e.is_dir {
                    dir_count += 1;
                } else {
                    file_count += 1;
                    total_bytes += e.data.len();
                }
                if bare {
                    out_lines.push(format!("{}\n", base));
                } else if e.is_dir {
                    out_lines.push(format!("{}    <DIR>          {}\n", e.timestamp, base));
                } else {
                    out_lines.push(format!(
                        "{}    {:14} {}\n",
                        e.timestamp,
                        e.data.len(),
                        base
                    ));
                }
            }

            for l in out_lines {
                write_stdout(st, &l);
            }

            if file_count == 0 && dir_count == 0 {
                write_stderr(st, "File Not Found\n");
                return CMD_ERR_GENERAL;
            }
            if !bare {
                let ftr = format!(
                    "{:16} File(s) {:14} bytes\n{:16} Dir(s)\n",
                    file_count, total_bytes, dir_count
                );
                write_stdout(st, &ftr);
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_TYPE => {
            if args.is_empty() {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            let mut err = CMD_ERR_SUCCESS;
            for a in &args {
                let full = cmd_normalize_path(&st.cwd, a);
                if let Some(idx) = cmd_vfs_find(st, &full) {
                    if st.vfs[idx].is_dir {
                        write_stderr(st, "The system cannot find the file specified.\n");
                        err = CMD_ERR_GENERAL;
                    } else {
                        let data = st.vfs[idx].data.clone();
                        write_stdout(st, &data);
                    }
                } else {
                    write_stderr(st, "The system cannot find the file specified.\n");
                    err = CMD_ERR_GENERAL;
                }
            }
            err
        }

        ID_CMD_COPY => {
            let mut ai = 0usize;
            while ai < args.len() && args[ai].starts_with('/') {
                ai += 1;
            }
            if ai + 1 >= args.len() {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            let src_spec = &args[ai];
            let mut dst_full = cmd_normalize_path(&st.cwd, &args[ai + 1]);
            let mut combined = String::new();
            for part in src_spec.split('+') {
                let sfull = cmd_normalize_path(&st.cwd, part);
                if let Some(sidx) = cmd_vfs_find(st, &sfull) {
                    if st.vfs[sidx].is_dir {
                        write_stderr(st, "The system cannot find the file specified.\n");
                        return CMD_ERR_GENERAL;
                    }
                    combined.push_str(&st.vfs[sidx].data);
                } else {
                    write_stderr(st, "The system cannot find the file specified.\n");
                    return CMD_ERR_GENERAL;
                }
            }
            if cmd_vfs_find(st, &dst_full).is_some_and(|i| st.vfs[i].is_dir) {
                let sfull = cmd_normalize_path(&st.cwd, src_spec);
                dst_full.push('\\');
                dst_full.push_str(path_basename(&sfull));
            }
            cmd_vfs_write_file(st, &dst_full, &combined, false);
            write_stdout(st, "        1 file(s) copied.\n");
            CMD_ERR_SUCCESS
        }

        ID_CMD_DEL => {
            if args.is_empty() {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            let mut any_deleted = false;
            for a in &args {
                if a.starts_with('/') {
                    continue;
                }
                let full = cmd_normalize_path(&st.cwd, a);
                if full.contains('*') || full.contains('?') {
                    let dir_p = path_dirname(&full);
                    let pat = path_basename(&full).to_string();
                    let before = st.vfs.len();
                    st.vfs.retain(|e| {
                        e.is_dir
                            || !path_dirname(&e.path).eq_ignore_ascii_case(&dir_p)
                            || !cmd_wildcard_match(&pat, path_basename(&e.path))
                    });
                    if st.vfs.len() < before {
                        any_deleted = true;
                    }
                } else if let Some(idx) = cmd_vfs_find(st, &full) {
                    if !st.vfs[idx].is_dir {
                        st.vfs.remove(idx);
                        any_deleted = true;
                    }
                }
            }
            if !any_deleted {
                write_stderr(st, "Could Not Find file\n");
                CMD_ERR_GENERAL
            } else {
                CMD_ERR_SUCCESS
            }
        }

        ID_CMD_REN => {
            if args.len() < 2 {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            let src_full = cmd_normalize_path(&st.cwd, &args[0]);
            let Some(idx) = cmd_vfs_find(st, &src_full) else {
                write_stderr(st, "The system cannot find the file specified.\n");
                return CMD_ERR_GENERAL;
            };
            let parent = path_dirname(&src_full);
            let new_name = strip_outer_quotes(&args[1]);
            let dst_full = if parent.ends_with('\\') {
                format!("{}{}", parent, new_name)
            } else {
                format!("{}\\{}", parent, new_name)
            };
            st.vfs[idx].path = dst_full;
            CMD_ERR_SUCCESS
        }

        ID_CMD_MOVE => {
            let mut ai = 0usize;
            while ai < args.len() && args[ai].starts_with('/') {
                ai += 1;
            }
            if ai + 1 >= args.len() {
                write_stderr(st, "The syntax of the command is incorrect.\n");
                return CMD_ERR_GENERAL;
            }
            let src_full = cmd_normalize_path(&st.cwd, &args[ai]);
            let mut dst_full = cmd_normalize_path(&st.cwd, &args[ai + 1]);
            let Some(sidx) = cmd_vfs_find(st, &src_full) else {
                write_stderr(st, "The system cannot find the file specified.\n");
                return CMD_ERR_GENERAL;
            };
            if cmd_vfs_find(st, &dst_full).is_some_and(|i| st.vfs[i].is_dir) {
                dst_full.push('\\');
                dst_full.push_str(path_basename(&src_full));
            }
            st.vfs[sidx].path = dst_full;
            write_stdout(st, "        1 file(s) moved.\n");
            CMD_ERR_SUCCESS
        }

        ID_CMD_CLS => {
            st.cls_count += 1;
            cmd_clear_outputs(st);
            CMD_ERR_SUCCESS
        }

        ID_CMD_VER => {
            write_stdout(st, &format!("\n{}\n", CMD_PE_VERSION_STR));
            CMD_ERR_SUCCESS
        }

        ID_CMD_TITLE => {
            st.title = raw_args;
            CMD_ERR_SUCCESS
        }

        ID_CMD_COLOR => {
            if args.is_empty() {
                st.color_attr = st.default_color;
                return CMD_ERR_SUCCESS;
            }
            let s = &args[0];
            if s.is_empty() || s.len() > 2 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
                return CMD_ERR_GENERAL;
            }
            let (bg, fg) = if s.len() == 1 {
                let fg = u16::from_str_radix(s, 16).unwrap_or(0);
                let bg = (st.color_attr >> 4) & 0x0F;
                (bg, fg)
            } else {
                let v = u16::from_str_radix(s, 16).unwrap_or(0);
                ((v >> 4) & 0x0F, v & 0x0F)
            };
            if bg == fg {
                return CMD_ERR_GENERAL;
            }
            st.color_attr = (bg << 4) | fg;
            CMD_ERR_SUCCESS
        }

        ID_CMD_PROMPT => {
            st.prompt = if args.is_empty() {
                CMD_DEFAULT_PROMPT.to_string()
            } else {
                raw_args
            };
            let p = st.prompt.clone();
            cmd_env_set(st, "PROMPT", &p);
            CMD_ERR_SUCCESS
        }

        ID_CMD_PATH => {
            if args.is_empty() {
                if let Some(val) = cmd_env_get_dynamic(st, "PATH") {
                    write_stdout(st, &format!("PATH={}\n", val));
                } else {
                    write_stdout(st, "(null)\n");
                }
            } else if raw_args == ";" {
                cmd_env_set(st, "PATH", "");
            } else {
                cmd_env_set(st, "PATH", &raw_args);
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_EXIT => {
            let mut batch_only = false;
            let mut code = st.errorlevel;
            let mut ai = 0usize;
            if ai < args.len() && args[ai].eq_ignore_ascii_case("/B") {
                batch_only = true;
                ai += 1;
            }
            if ai < args.len() {
                if let Some(parsed) = parse_c_int32(&args[ai]) {
                    code = parsed;
                }
            }
            st.exit_code = code;
            st.errorlevel = code;
            if batch_only {
                st.exit_batch_only = true;
                st.goto_pending = true;
                st.goto_eof = true;
            } else {
                st.exit_requested = true;
            }
            code
        }

        ID_CMD_PAUSE => {
            write_stdout(st, "Press any key to continue . . . \n");
            CMD_ERR_SUCCESS
        }

        ID_CMD_VERIFY => {
            if args.is_empty() {
                write_stdout(st, if st.verify_on { "VERIFY is on.\n" } else { "VERIFY is off.\n" });
            } else if args[0].eq_ignore_ascii_case("ON") {
                st.verify_on = true;
            } else if args[0].eq_ignore_ascii_case("OFF") {
                st.verify_on = false;
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_CHCP => {
            if args.is_empty() {
                let s = format!("Active code page: {}\n", st.codepage);
                write_stdout(st, &s);
            } else if let Some(cp) = parse_c_int32(&args[0]) {
                if cp <= 0 {
                    write_stderr(st, "Invalid code page\n");
                    return CMD_ERR_GENERAL;
                }
                st.codepage = cp as u32;
                let s = format!("Active code page: {}\n", st.codepage);
                write_stdout(st, &s);
            } else {
                write_stderr(st, "Invalid code page\n");
                return CMD_ERR_GENERAL;
            }
            CMD_ERR_SUCCESS
        }

        ID_CMD_VOL => {
            let drive = st.cwd.chars().next().unwrap_or('C');
            let s = format!(
                " Volume in drive {} is {}\n Volume Serial Number is {}\n",
                drive, st.vol_label, st.vol_serial
            );
            write_stdout(st, &s);
            CMD_ERR_SUCCESS
        }

        ID_CMD_DATE => {
            let s = format!("{}\n", st.current_date);
            write_stdout(st, &s);
            CMD_ERR_SUCCESS
        }

        ID_CMD_TIME => {
            let s = format!("{}\n", st.current_time);
            write_stdout(st, &s);
            CMD_ERR_SUCCESS
        }

        ID_CMD_ASSOC | ID_CMD_FTYPE => {
            let is_assoc = id == ID_CMD_ASSOC;
            if args.is_empty() {
                let lines: Vec<String> = {
                    let tbl = if is_assoc { &st.assocs } else { &st.ftypes };
                    tbl.iter().map(|e| format!("{}={}\n", e.key, e.value)).collect()
                };
                for l in lines {
                    write_stdout(st, &l);
                }
                return CMD_ERR_SUCCESS;
            }
            if let Some(eq_pos) = raw_args.find('=') {
                let k = raw_args[..eq_pos].to_string();
                let v = raw_args[eq_pos + 1..].to_string();
                let tbl = if is_assoc { &mut st.assocs } else { &mut st.ftypes };
                let found = tbl.iter().position(|e| e.key.eq_ignore_ascii_case(&k));
                if v.is_empty() {
                    if let Some(idx) = found {
                        tbl.remove(idx);
                    }
                } else if let Some(idx) = found {
                    tbl[idx].value = v;
                } else if tbl.len() < CMD_MAX_ASSOC {
                    tbl.push(CmdAssocEntry { key: k, value: v });
                }
                CMD_ERR_SUCCESS
            } else {
                let found = {
                    let tbl = if is_assoc { &st.assocs } else { &st.ftypes };
                    tbl.iter()
                        .find(|e| e.key.eq_ignore_ascii_case(&raw_args))
                        .map(|e| format!("{}={}\n", e.key, e.value))
                };
                if let Some(line) = found {
                    write_stdout(st, &line);
                    CMD_ERR_SUCCESS
                } else {
                    CMD_ERR_GENERAL
                }
            }
        }

        ID_CMD_REM => st.errorlevel,

        _ => {
            write_stderr(
                st,
                &format!(
                    "'{}' is not recognized as an internal or external command,\noperable program or batch file.\n",
                    cmd_name
                ),
            );
            CMD_ERR_NOT_RECOGNIZED
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Redirection wrapper and AST execution                                     */
/* ------------------------------------------------------------------------- */

fn exec_with_redirs(st: &mut CmdState, ast: &CmdAst, node_id: usize, is_simple: bool) -> i32 {
    let node = &ast.nodes[node_id];
    if node.redirs.is_empty() {
        return if is_simple {
            exec_simple(st, node)
        } else {
            exec_node(st, ast, node.left)
        };
    }

    let saved_out_len = st.stdout_buf.len();
    let saved_err_len = st.stderr_buf.len();
    let saved_stdin = st.stdin_buf.clone();

    for r in &node.redirs {
        if r.kind == CmdRedirKind::In {
            if r.target.eq_ignore_ascii_case("NUL") {
                st.stdin_buf.clear();
            } else {
                let full = cmd_normalize_path(&st.cwd, &r.target);
                if let Some(idx) = cmd_vfs_find(st, &full) {
                    if st.vfs[idx].is_dir {
                        write_stderr(st, "The system cannot find the file specified.\n");
                        return CMD_ERR_GENERAL;
                    }
                    st.stdin_buf = st.vfs[idx].data.clone();
                } else {
                    write_stderr(st, "The system cannot find the file specified.\n");
                    return CMD_ERR_GENERAL;
                }
            }
        }
    }

    let rc = if is_simple {
        exec_simple(st, node)
    } else {
        exec_node(st, ast, node.left)
    };

    let mut cap_out = st.stdout_buf[saved_out_len..].to_string();
    let mut cap_err = st.stderr_buf[saved_err_len..].to_string();

    let mut out_redirected = false;
    let mut err_redirected = false;
    let mut err_to_out = false;
    let mut out_to_err = false;

    for r in &node.redirs {
        if r.kind == CmdRedirKind::DupOut {
            if r.src_fd == 2 && r.dst_fd == 1 {
                err_to_out = true;
                err_redirected = true;
            } else if r.src_fd == 1 && r.dst_fd == 2 {
                out_to_err = true;
                out_redirected = true;
            }
        }
    }

    if err_to_out && !cap_err.is_empty() {
        cap_out.push_str(&cap_err);
        cap_err.clear();
    }
    if out_to_err && !cap_out.is_empty() {
        cap_err.push_str(&cap_out);
        cap_out.clear();
    }

    for r in &node.redirs {
        if matches!(r.kind, CmdRedirKind::Out | CmdRedirKind::Append) {
            let append = r.kind == CmdRedirKind::Append;
            let payload = if r.src_fd == 2 { &cap_err } else { &cap_out };
            if r.src_fd == 2 {
                err_redirected = true;
            } else {
                out_redirected = true;
            }
            if !r.target.eq_ignore_ascii_case("NUL") {
                let full = cmd_normalize_path(&st.cwd, &r.target);
                cmd_vfs_write_file(st, &full, payload, append);
            }
        }
    }

    st.stdout_buf.truncate(saved_out_len);
    if !out_redirected {
        write_stdout(st, &cap_out);
    }

    st.stderr_buf.truncate(saved_err_len);
    if !err_redirected {
        write_stderr(st, &cap_err);
    }

    st.stdin_buf = saved_stdin;
    rc
}

fn eval_if_cond(st: &mut CmdState, node: &CmdNode) -> bool {
    let lhs = cmd_expand_delayed(st, &node.if_lhs);
    let rhs = cmd_expand_delayed(st, &node.if_rhs);

    let cond = match node.if_cond {
        CmdIfCondKind::Errorlevel => parse_c_int32(&lhs).is_some_and(|n| st.errorlevel >= n),
        CmdIfCondKind::Exist => {
            let full = cmd_normalize_path(&st.cwd, &lhs);
            if full.contains('*') || full.contains('?') {
                let dir_p = path_dirname(&full);
                let pat = path_basename(&full);
                st.vfs.iter().any(|e| {
                    path_dirname(&e.path).eq_ignore_ascii_case(&dir_p)
                        && cmd_wildcard_match(pat, path_basename(&e.path))
                })
            } else {
                cmd_vfs_find(st, &full).is_some()
            }
        }
        CmdIfCondKind::Defined => cmd_env_get_dynamic(st, &lhs).is_some(),
        CmdIfCondKind::EqEq => {
            if node.if_ignore_case {
                lhs.eq_ignore_ascii_case(&rhs)
            } else {
                lhs == rhs
            }
        }
        _ => {
            let cmp = if let (Some(la), Some(rb)) = (parse_c_int32(&lhs), parse_c_int32(&rhs)) {
                la.cmp(&rb)
            } else if node.if_ignore_case {
                lhs.to_ascii_lowercase().cmp(&rhs.to_ascii_lowercase())
            } else {
                lhs.cmp(&rhs)
            };
            match node.if_cond {
                CmdIfCondKind::Equ => cmp.is_eq(),
                CmdIfCondKind::Neq => cmp.is_ne(),
                CmdIfCondKind::Lss => cmp.is_lt(),
                CmdIfCondKind::Leq => cmp.is_le(),
                CmdIfCondKind::Gtr => cmp.is_gt(),
                CmdIfCondKind::Geq => cmp.is_ge(),
                _ => false,
            }
        }
    };
    if node.if_not { !cond } else { cond }
}

fn push_for_var(st: &mut CmdState, var_char: char, val: &str) {
    if st.for_vars.len() < CMD_MAX_FOR_VARS {
        st.for_vars.push(CmdForBinding {
            var_char,
            value: val.to_string(),
        });
    }
}

fn exec_for_body(st: &mut CmdState, ast: &CmdAst, body_id: i32) -> i32 {
    if body_id < 0 {
        return st.errorlevel;
    }
    let bid = body_id as usize;
    if ast.nodes[bid].kind == CmdNodeKind::Simple {
        let mut sub = ast.clone();
        sub.nodes[bid].cmd_name = cmd_expand_percent(st, &sub.nodes[bid].cmd_name);
        sub.nodes[bid].raw_args = cmd_expand_percent(st, &sub.nodes[bid].raw_args);
        for a in &mut sub.nodes[bid].args {
            *a = cmd_expand_percent(st, a);
        }
        return exec_node(st, &sub, body_id);
    }
    exec_node(st, ast, body_id)
}

fn exec_for(st: &mut CmdState, ast: &CmdAst, node: &CmdNode) -> i32 {
    let saved_for = st.for_vars.len();
    let mut rc = st.errorlevel;

    match node.for_mode {
        CmdForMode::Range => {
            let mut vals = [0i32, 1, 0];
            let mut vi = 0usize;
            for tok in node.for_set.split(|c: char| is_delim(c as u8)) {
                if tok.is_empty() {
                    continue;
                }
                if vi < 3 {
                    vals[vi] = parse_c_int32(tok).unwrap_or(0);
                    vi += 1;
                }
            }
            let (start, step, end) = (vals[0], vals[1], vals[2]);
            if step == 0 {
                return rc;
            }
            let mut v = start;
            while if step > 0 { v <= end } else { v >= end } {
                push_for_var(st, node.for_var, &v.to_string());
                rc = exec_for_body(st, ast, node.left);
                st.for_vars.truncate(saved_for);
                if st.exit_requested || st.goto_pending {
                    break;
                }
                v = v.wrapping_add(step);
            }
            rc
        }

        CmdForMode::File => {
            let mut delims = " \t".to_string();
            let mut eol = ';';
            let mut skip = 0usize;
            let mut tok_idx: Vec<usize> = vec![1];
            let mut tok_star = false;
            let mut usebackq = false;

            let mut op = node.for_opts.as_str();
            while !op.is_empty() {
                op = trim_left(op);
                if op.is_empty() {
                    break;
                }
                if starts_with_ignore_ascii_case(op, "usebackq") {
                    usebackq = true;
                    op = &op[8..];
                } else if starts_with_ignore_ascii_case(op, "skip=") {
                    let rest = &op[5..];
                    let end = rest.find([' ', '\t']).unwrap_or(rest.len());
                    skip = rest[..end].parse::<usize>().unwrap_or(0);
                    op = &rest[end..];
                } else if starts_with_ignore_ascii_case(op, "eol=") {
                    let rest = &op[4..];
                    if let Some(c) = rest.chars().next() {
                        eol = c;
                        op = &rest[c.len_utf8()..];
                    } else {
                        op = "";
                    }
                } else if starts_with_ignore_ascii_case(op, "delims=") {
                    let rest = &op[7..];
                    let mut d = String::new();
                    let mut idx = 0usize;
                    let rb = rest.as_bytes();
                    while idx < rb.len() {
                        if rb[idx] == b' ' {
                            let after = &rest[idx + 1..];
                            if starts_with_ignore_ascii_case(after, "tokens=")
                                || starts_with_ignore_ascii_case(after, "skip=")
                                || starts_with_ignore_ascii_case(after, "eol=")
                                || starts_with_ignore_ascii_case(after, "usebackq")
                            {
                                break;
                            }
                        }
                        d.push(rb[idx] as char);
                        idx += 1;
                    }
                    delims = d;
                    op = &rest[idx..];
                } else if starts_with_ignore_ascii_case(op, "tokens=") {
                    let rest = &op[7..];
                    let end = rest.find([' ', '\t']).unwrap_or(rest.len());
                    let spec = &rest[..end];
                    tok_idx.clear();
                    tok_star = false;
                    let mut sp = spec;
                    while !sp.is_empty() {
                        if sp.starts_with('*') {
                            tok_star = true;
                            break;
                        }
                        if sp.as_bytes()[0].is_ascii_digit() {
                            let n_end = sp
                                .find(|c: char| !c.is_ascii_digit())
                                .unwrap_or(sp.len());
                            let a = sp[..n_end].parse::<usize>().unwrap_or(1);
                            sp = &sp[n_end..];
                            if let Some(after_dash) = sp.strip_prefix('-') {
                                let b_end = after_dash
                                    .find(|c: char| !c.is_ascii_digit())
                                    .unwrap_or(after_dash.len());
                                let b = after_dash[..b_end].parse::<usize>().unwrap_or(a);
                                for x in a..=b {
                                    tok_idx.push(x);
                                }
                                sp = &after_dash[b_end..];
                            } else {
                                tok_idx.push(a);
                            }
                        } else {
                            sp = &sp[1..];
                        }
                    }
                    if tok_idx.is_empty() && !tok_star {
                        tok_idx.push(1);
                    }
                    op = &rest[end..];
                } else {
                    let end = op.find([' ', '\t']).unwrap_or(op.len());
                    op = &op[end..];
                }
            }

            let set_trim = trim_right(trim_left(&node.for_set));
            let input_text = if (!usebackq && set_trim.starts_with('"') && set_trim.ends_with('"') && set_trim.len() >= 2)
                || (usebackq && set_trim.starts_with('\'') && set_trim.ends_with('\'') && set_trim.len() >= 2)
            {
                set_trim[1..set_trim.len() - 1].to_string()
            } else if (!usebackq && set_trim.starts_with('\'') && set_trim.ends_with('\'') && set_trim.len() >= 2)
                || (usebackq && set_trim.starts_with('`') && set_trim.ends_with('`') && set_trim.len() >= 2)
            {
                let inner_cmd = &set_trim[1..set_trim.len() - 1];
                let saved_out = st.stdout_buf.len();
                cmd_execute_line(st, inner_cmd);
                let captured = st.stdout_buf[saved_out..].to_string();
                st.stdout_buf.truncate(saved_out);
                captured
            } else {
                let fname = strip_outer_quotes(set_trim);
                let full = cmd_normalize_path(&st.cwd, &fname);
                cmd_vfs_find(st, &full)
                    .filter(|&i| !st.vfs[i].is_dir)
                    .map(|i| st.vfs[i].data.clone())
                    .unwrap_or_default()
            };

            for (line_num, raw_line) in input_text.split('\n').enumerate() {
                if line_num < skip {
                    continue;
                }
                let line = raw_line.trim_end_matches('\r');
                if line.is_empty() || line.starts_with(eol) {
                    continue;
                }

                let mut fields: Vec<&str> = Vec::new();
                let mut field_rest: Vec<&str> = Vec::new();
                let mut idx = 0usize;
                let lb = line.as_bytes();
                while idx < lb.len() && fields.len() < 16 {
                    while idx < lb.len() && !delims.is_empty() && delims.contains(lb[idx] as char) {
                        idx += 1;
                    }
                    if idx >= lb.len() {
                        break;
                    }
                    field_rest.push(&line[idx..]);
                    let start = idx;
                    while idx < lb.len() && (delims.is_empty() || !delims.contains(lb[idx] as char)) {
                        idx += 1;
                    }
                    fields.push(&line[start..idx]);
                }
                if fields.is_empty() {
                    continue;
                }

                let mut cur_var = node.for_var as u8;
                let mut max_used = 0usize;
                for &idx1 in &tok_idx {
                    if idx1 > max_used {
                        max_used = idx1;
                    }
                    let val = if idx1 >= 1 && idx1 <= fields.len() {
                        fields[idx1 - 1]
                    } else {
                        ""
                    };
                    push_for_var(st, cur_var as char, val);
                    cur_var = cur_var.wrapping_add(1);
                }
                if tok_star {
                    let rest = if max_used < fields.len() {
                        field_rest[max_used]
                    } else {
                        ""
                    };
                    push_for_var(st, cur_var as char, rest);
                }
                rc = exec_for_body(st, ast, node.left);
                st.for_vars.truncate(saved_for);
                if st.exit_requested || st.goto_pending {
                    break;
                }
            }
            rc
        }

        CmdForMode::Plain | CmdForMode::Dir => {
            let sb = node.for_set.as_bytes();
            let mut i = 0usize;
            while i < sb.len() {
                while i < sb.len() && is_delim(sb[i]) {
                    i += 1;
                }
                if i >= sb.len() {
                    break;
                }
                let mut item = String::new();
                let mut in_q = false;
                while i < sb.len() {
                    let c = sb[i];
                    if c == b'"' {
                        in_q = !in_q;
                        item.push('"');
                        i += 1;
                    } else if !in_q && is_delim(c) {
                        break;
                    } else {
                        item.push(c as char);
                        i += 1;
                    }
                }

                if item.contains('*') || item.contains('?') {
                    let full = cmd_normalize_path(&st.cwd, &item);
                    let dir_p = path_dirname(&full);
                    let pat = path_basename(&full).to_string();
                    let matched: Vec<String> = st
                        .vfs
                        .iter()
                        .filter(|e| {
                            if node.for_mode == CmdForMode::Dir && !e.is_dir {
                                return false;
                            }
                            if node.for_mode == CmdForMode::Plain && e.is_dir {
                                return false;
                            }
                            path_dirname(&e.path).eq_ignore_ascii_case(&dir_p)
                                && cmd_wildcard_match(&pat, path_basename(&e.path))
                        })
                        .map(|e| path_basename(&e.path).to_string())
                        .collect();
                    for m in matched {
                        push_for_var(st, node.for_var, &m);
                        rc = exec_for_body(st, ast, node.left);
                        st.for_vars.truncate(saved_for);
                        if st.exit_requested || st.goto_pending {
                            return rc;
                        }
                    }
                } else {
                    push_for_var(st, node.for_var, &item);
                    rc = exec_for_body(st, ast, node.left);
                    st.for_vars.truncate(saved_for);
                    if st.exit_requested || st.goto_pending {
                        break;
                    }
                }
            }
            rc
        }
    }
}

fn exec_node(st: &mut CmdState, ast: &CmdAst, node_id: i32) -> i32 {
    if node_id < 0 || (node_id as usize) >= ast.nodes.len() {
        return st.errorlevel;
    }
    let uid = node_id as usize;
    let node = &ast.nodes[uid];
    match node.kind {
        CmdNodeKind::Rem => st.errorlevel,
        CmdNodeKind::Simple => {
            let rc = exec_with_redirs(st, ast, uid, true);
            st.errorlevel = rc;
            rc
        }
        CmdNodeKind::Paren => {
            let rc = exec_with_redirs(st, ast, uid, false);
            st.errorlevel = rc;
            rc
        }
        CmdNodeKind::Seq => {
            let mut rc = exec_node(st, ast, node.left);
            if !st.exit_requested && !st.goto_pending {
                rc = exec_node(st, ast, node.right);
            }
            rc
        }
        CmdNodeKind::And => {
            let mut rc = exec_node(st, ast, node.left);
            if rc == 0 && !st.exit_requested && !st.goto_pending {
                rc = exec_node(st, ast, node.right);
            }
            rc
        }
        CmdNodeKind::Or => {
            let mut rc = exec_node(st, ast, node.left);
            if rc != 0 && !st.exit_requested && !st.goto_pending {
                rc = exec_node(st, ast, node.right);
            }
            rc
        }
        CmdNodeKind::Pipe => {
            let saved_out = st.stdout_buf.len();
            exec_node(st, ast, node.left);
            let pipe_data = st.stdout_buf[saved_out..].to_string();
            st.stdout_buf.truncate(saved_out);

            let saved_in = st.stdin_buf.clone();
            st.stdin_buf = pipe_data;
            let rc = exec_node(st, ast, node.right);
            st.stdin_buf = saved_in;
            st.errorlevel = rc;
            rc
        }
        CmdNodeKind::If => {
            if eval_if_cond(st, node) {
                exec_node(st, ast, node.left)
            } else if node.else_branch >= 0 {
                exec_node(st, ast, node.else_branch)
            } else {
                st.errorlevel
            }
        }
        CmdNodeKind::For => exec_for(st, ast, node),
    }
}

/* ------------------------------------------------------------------------- */
/* Line execution and batch script runner                                    */
/* ------------------------------------------------------------------------- */

pub fn cmd_execute_line(st: &mut CmdState, line: &str) -> i32 {
    let trimmed = trim_left(line);
    if trimmed.is_empty() || trimmed.starts_with('\r') || trimmed.starts_with('\n') || trimmed.starts_with(':') {
        return st.errorlevel;
    }

    let expanded = cmd_expand_percent(st, line);
    let ast = cmd_parse_line(&expanded);
    if ast.has_error {
        write_stderr(st, &format!("{}\n", ast.error_msg));
        st.errorlevel = CMD_ERR_GENERAL;
        return CMD_ERR_GENERAL;
    }
    if ast.root < 0 {
        return st.errorlevel;
    }
    exec_node(st, &ast, ast.root)
}

pub fn cmd_run_batch(st: &mut CmdState, script: &str, arg0: &str, args_line: &str) -> i32 {
    let lines: Vec<String> = script
        .split('\n')
        .take(CMD_MAX_BATCH_LINES)
        .map(|l| l.trim_end_matches('\r').to_string())
        .collect();

    let prev_batch = st.in_batch;
    st.in_batch = true;
    st.exit_batch_only = false;
    st.goto_pending = false;
    st.goto_eof = false;
    st.call_stack.clear();

    for slot in &mut st.batch_args {
        slot.clear();
    }
    st.batch_args[0] = if arg0.is_empty() {
        "script.bat".to_string()
    } else {
        arg0.to_string()
    };
    st.batch_all_args = args_line.to_string();

    if !args_line.is_empty() {
        let atoks = cmd_tokenize(args_line);
        let mut ai = 1usize;
        for tok in &atoks.items {
            if tok.kind == CmdTokenKind::Word && ai < 10 {
                st.batch_args[ai] = tok.text.clone();
                ai += 1;
            }
        }
    }

    let mut pc = 0usize;
    let mut steps = 0u32;
    while pc < lines.len() && !st.exit_requested && steps < CMD_MAX_BATCH_STEPS {
        steps += 1;
        let cur = trim_left(&lines[pc]);
        if cur.is_empty() || cur.starts_with(':') {
            pc += 1;
            continue;
        }

        let prev_call_depth = st.call_stack.len();
        cmd_execute_line(st, &lines[pc]);

        if st.exit_requested {
            break;
        }

        if st.goto_pending {
            st.goto_pending = false;
            if st.call_stack.len() > prev_call_depth {
                if let Some(top) = st.call_stack.last_mut() {
                    top.return_line = pc + 1;
                }
            }
            if st.goto_eof {
                st.goto_eof = false;
                if let Some(cf) = st.call_stack.pop() {
                    st.batch_args = cf.args;
                    st.batch_all_args = cf.all_args;
                    pc = cf.return_line;
                    continue;
                }
                break;
            }
            let target_lbl = st.goto_label.clone();
            let found = lines.iter().enumerate().find_map(|(li, line)| {
                let lp = trim_left(line).strip_prefix(':')?;
                let lname = lp.split([' ', '\t']).next().unwrap_or("");
                if lname.eq_ignore_ascii_case(&target_lbl) {
                    Some(li + 1)
                } else {
                    None
                }
            });
            if let Some(next_pc) = found {
                pc = next_pc;
            } else {
                write_stderr(
                    st,
                    &format!("The system cannot find the batch label specified - {}\n", target_lbl),
                );
                st.errorlevel = CMD_ERR_GENERAL;
                break;
            }
            continue;
        }

        pc += 1;
        if pc >= lines.len() {
            if let Some(cf) = st.call_stack.pop() {
                st.batch_args = cf.args;
                st.batch_all_args = cf.all_args;
                pc = cf.return_line;
            }
        }
    }

    st.in_batch = prev_batch;
    st.errorlevel
}

/* ------------------------------------------------------------------------- */
/* Win32 console message / Ctrl-event dispatch                               */
/* ------------------------------------------------------------------------- */

pub fn cmd_console_proc(st: &mut CmdState, msg: u32, wparam: u32, _lparam: u32) -> i32 {
    match msg {
        WM_CREATE => {
            write_stdout(st, &format!("{}\n{}\n\n", CMD_PE_VERSION_STR, CMD_COPYRIGHT_STR));
            0
        }
        WM_CHAR => {
            let ch = wparam & 0xFF;
            if ch == VK_RETURN {
                let line = std::mem::take(&mut st.input_line);
                return cmd_execute_line(st, &line);
            }
            if ch == VK_BACK {
                st.input_line.pop();
                return 0;
            }
            if ch == VK_ESCAPE {
                st.input_line.clear();
                return 0;
            }
            if ch >= 0x20 && st.input_line.len() + 1 < CMD_MAX_LINE {
                st.input_line.push(ch as u8 as char);
            }
            0
        }
        WM_CLOSE => {
            st.exit_requested = true;
            0
        }
        _ => 0,
    }
}

pub fn cmd_ctrl_handler(st: &mut CmdState, ctrl_type: u32) -> bool {
    match ctrl_type {
        CTRL_C_EVENT | CTRL_BREAK_EVENT => {
            st.ctrl_c_pending = true;
            st.input_line.clear();
            write_stdout(st, "^C\n");
            true
        }
        CTRL_CLOSE_EVENT | CTRL_LOGOFF_EVENT | CTRL_SHUTDOWN_EVENT => {
            st.exit_requested = true;
            true
        }
        _ => false,
    }
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_init_and_switch_parsing() {
        let mut st = CmdState::default();
        assert_eq!(st.codepage, 437);
        assert_eq!(st.color_attr, CMD_DEFAULT_COLOR);
        assert!(st.echo_on);
        assert!(st.extensions);
        assert!(!st.delayed_expansion);

        let tail = cmd_parse_switches(&mut st, "/Q /V:ON /D /C echo hello & ver");
        assert_eq!(tail, "echo hello & ver");
        assert!(!st.echo_on);
        assert!(st.delayed_expansion);
        assert_ne!(st.options & CMD_OPT_CARRY_OUT_TERM, 0);
        assert_ne!(st.options & CMD_OPT_DISABLE_AUTORUN, 0);

        let mut st2 = CmdState::default();
        let tail2 = cmd_parse_switches(&mut st2, "/E:OFF /K title XP");
        assert_eq!(tail2, "title XP");
        assert!(!st2.extensions);
        assert_ne!(st2.options & CMD_OPT_CARRY_OUT_KEEP, 0);
    }

    #[test]
    fn test_exact_tokenizer_quotes_caret_and_redirs() {
        let toks = cmd_tokenize(r#"@echo "a & b | c" ^&^| 2>&1 >>out.txt"#);
        let kinds: Vec<CmdTokenKind> = toks.items.iter().map(|t| t.kind).collect();
        assert_eq!(
            kinds,
            vec![
                CmdTokenKind::At,
                CmdTokenKind::Word,
                CmdTokenKind::Word,
                CmdTokenKind::Word,
                CmdTokenKind::RedirDupOut,
                CmdTokenKind::Word,
                CmdTokenKind::RedirAppend,
                CmdTokenKind::Word,
                CmdTokenKind::Eol,
            ]
        );
        assert_eq!(toks.items[1].text, "echo");
        assert_eq!(toks.items[2].text, "\"a & b | c\"");
        assert_eq!(toks.items[3].text, "&|");
        assert_eq!(toks.items[4].redir_fd, 2);
        assert_eq!(toks.items[5].text, "1");
        assert_eq!(toks.items[6].redir_fd, 1);
        assert_eq!(toks.items[7].text, "out.txt");
    }

    #[test]
    fn test_percent_and_delayed_expansion() {
        let mut st = CmdState::default();
        cmd_env_set(&mut st, "GREET", "Hello World XP");

        // Plain, substring (positive & negative), search/replace, *prefix replace
        assert_eq!(cmd_expand_percent(&mut st, "%GREET%"), "Hello World XP");
        assert_eq!(cmd_expand_percent(&mut st, "%GREET:~6,5%"), "World");
        assert_eq!(cmd_expand_percent(&mut st, "%GREET:~-2%"), "XP");
        assert_eq!(cmd_expand_percent(&mut st, "%GREET:~0,-3%"), "Hello World");
        assert_eq!(cmd_expand_percent(&mut st, "%GREET:world=NT51%"), "Hello NT51 XP");
        assert_eq!(cmd_expand_percent(&mut st, "%GREET:* =%"), "World XP");

        // Dynamic variables
        assert_eq!(cmd_expand_percent(&mut st, "%CD%"), CMD_DEFAULT_CWD);
        assert_eq!(cmd_expand_percent(&mut st, "%CMDEXTVERSION%"), "2");
        assert_eq!(cmd_expand_percent(&mut st, "%ERRORLEVEL%"), "0");
        let r1 = cmd_expand_percent(&mut st, "%RANDOM%");
        let r2 = cmd_expand_percent(&mut st, "%RANDOM%");
        assert_ne!(r1, r2);

        // Undefined variable: literal in interactive, empty in batch
        assert_eq!(cmd_expand_percent(&mut st, "%NO_SUCH%"), "%NO_SUCH%");
        st.in_batch = true;
        assert_eq!(cmd_expand_percent(&mut st, "%NO_SUCH%"), "");
        assert_eq!(cmd_expand_percent(&mut st, "100%%"), "100%");

        // Batch parameter %~fdpnx modifiers
        st.batch_args[1] = "\"C:\\WINDOWS\\system32\\cmd.exe\"".to_string();
        assert_eq!(cmd_expand_percent(&mut st, "%~1"), "C:\\WINDOWS\\system32\\cmd.exe");
        assert_eq!(cmd_expand_percent(&mut st, "%~d1"), "C:");
        assert_eq!(cmd_expand_percent(&mut st, "%~p1"), "\\WINDOWS\\system32\\");
        assert_eq!(cmd_expand_percent(&mut st, "%~n1"), "cmd");
        assert_eq!(cmd_expand_percent(&mut st, "%~x1"), ".exe");
        assert_eq!(cmd_expand_percent(&mut st, "%~nx1"), "cmd.exe");

        // Delayed expansion !VAR!
        st.delayed_expansion = true;
        assert_eq!(cmd_expand_delayed(&mut st, "!GREET:~0,5! !UNDEF!"), "Hello ");
    }

    #[test]
    fn test_ast_precedence_and_compound_operators() {
        let mut st = CmdState::default();

        // Precedence: & < || < && < |
        let ast = cmd_parse_line("ver & badcmd || echo fallback && echo ok");
        assert!(!ast.has_error);
        assert_eq!(ast.nodes[ast.root as usize].kind, CmdNodeKind::Seq);

        cmd_execute_line(&mut st, "badcmd 2>NUL || ver >NUL && echo done");
        assert_eq!(st.stdout_buf, "done\n");
        assert_eq!(st.errorlevel, 0);

        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "echo first & echo second");
        assert_eq!(st.stdout_buf, "first\nsecond\n");
    }

    #[test]
    fn test_redirections_and_pipes() {
        let mut st = CmdState::default();

        // Write, append, and TYPE back
        assert_eq!(cmd_execute_line(&mut st, "echo line1>log.txt"), 0);
        assert_eq!(cmd_execute_line(&mut st, "echo line2>>log.txt"), 0);
        assert_eq!(cmd_execute_line(&mut st, "type log.txt"), 0);
        assert_eq!(st.stdout_buf, "line1\nline2\n");

        // Prefix redirection before command name
        cmd_clear_outputs(&mut st);
        assert_eq!(cmd_execute_line(&mut st, ">pre.txt echo prefix_ok"), 0);
        assert_eq!(cmd_execute_line(&mut st, "type pre.txt"), 0);
        assert_eq!(st.stdout_buf, "prefix_ok\n");

        // 2>&1 merges stderr into redirected stdout file
        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "unknown_xyz >err.txt 2>&1");
        assert!(st.stderr_buf.is_empty());
        assert_eq!(cmd_execute_line(&mut st, "type err.txt"), 0);
        assert!(st.stdout_buf.contains("not recognized"));

        // Parenthesized group redirection
        cmd_clear_outputs(&mut st);
        assert_eq!(cmd_execute_line(&mut st, "(echo A & echo B) >grp.txt"), 0);
        assert_eq!(cmd_execute_line(&mut st, "type grp.txt"), 0);
        assert_eq!(st.stdout_buf, "A\nB\n");
    }

    #[test]
    fn test_set_a_arithmetic_evaluator() {
        let mut st = CmdState::default();
        assert_eq!(cmd_eval_set_a(&mut st, "2 + 3 * 4"), Ok(14));
        assert_eq!(cmd_eval_set_a(&mut st, "(2 + 3) * 4"), Ok(20));
        assert_eq!(cmd_eval_set_a(&mut st, "0x10 + 010 + 10"), Ok(34));
        assert_eq!(cmd_eval_set_a(&mut st, "x = 5, x += 10, x <<= 1"), Ok(30));
        assert_eq!(cmd_env_get_dynamic(&mut st, "x").as_deref(), Some("30"));
        assert_eq!(cmd_eval_set_a(&mut st, "y = !0 + (~0) + (7 & 3) + (1 | 4) + (6 ^ 3)"), Ok(1 + (-1) + 3 + 5 + 5));
        assert_eq!(cmd_eval_set_a(&mut st, "10 / 0"), Err(CMD_ERR_SET_A_DIV_ZERO));
        assert_eq!(cmd_eval_set_a(&mut st, "undef_var + 7"), Ok(7));
    }

    #[test]
    fn test_if_else_conditions() {
        let mut st = CmdState::default();
        cmd_env_set(&mut st, "MODE", "Prod");

        cmd_execute_line(&mut st, "if /I %MODE%==prod (echo match) else (echo miss)");
        assert_eq!(st.stdout_buf, "match\n");

        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "if 10 GTR 2 (echo num_gt) else (echo str_lt)");
        assert_eq!(st.stdout_buf, "num_gt\n");

        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "if defined MODE echo has_mode");
        assert_eq!(st.stdout_buf, "has_mode\n");

        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "echo hi>check.txt");
        cmd_execute_line(&mut st, "if exist *.txt echo found_txt");
        assert_eq!(st.stdout_buf, "found_txt\n");

        cmd_clear_outputs(&mut st);
        st.errorlevel = 2;
        cmd_execute_line(&mut st, "if errorlevel 2 echo err_ge_2");
        assert_eq!(st.stdout_buf, "err_ge_2\n");
    }

    #[test]
    fn test_for_plain_range_dir_and_file() {
        let mut st = CmdState::default();

        // Plain FOR
        cmd_execute_line(&mut st, "for %i in (alpha,beta;gamma) do echo %i");
        assert_eq!(st.stdout_buf, "alpha\nbeta\ngamma\n");

        // FOR /L numeric range (up and down)
        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "for /L %n in (1,2,5) do echo %n");
        assert_eq!(st.stdout_buf, "1\n3\n5\n");

        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "for /L %n in (3,-1,1) do echo %n");
        assert_eq!(st.stdout_buf, "3\n2\n1\n");

        // FOR /F over string literal with tokens & delims
        cmd_clear_outputs(&mut st);
        cmd_execute_line(
            &mut st,
            r#"for /F "tokens=1,2* delims=," %a in ("one,two,three,four") do echo %a-%b-%c"#,
        );
        assert_eq!(st.stdout_buf, "one-two-three,four\n");

        // FOR /F over VFS file with skip and eol
        cmd_clear_outputs(&mut st);
        let data_path = cmd_normalize_path(&st.cwd, "data.txt");
        cmd_vfs_write_file(
            &mut st,
            &data_path,
            "header\n;comment\nkey1 val1\nkey2 val2\n",
            false,
        );
        cmd_execute_line(
            &mut st,
            r#"for /F "skip=1 eol=; tokens=1,2" %k in (data.txt) do echo %k=%l"#,
        );
        assert_eq!(st.stdout_buf, "key1=val1\nkey2=val2\n");

        // FOR /D over subdirectories
        cmd_clear_outputs(&mut st);
        cmd_execute_line(&mut st, "md sub1 sub2");
        cmd_execute_line(&mut st, "for /D %d in (sub*) do echo %d");
        assert_eq!(st.stdout_buf, "sub1\nsub2\n");
    }

    #[test]
    fn test_batch_goto_call_shift_and_setlocal() {
        let mut st = CmdState::default();
        let script = r#"
@echo off
set OUTER=keep
setlocal EnableDelayedExpansion
set OUTER=changed
set ACC=0
for /L %%i in (1,1,4) do set /a ACC+=%%i
echo sum=!ACC!
call :sub hello world
echo after_call=%1 %2
shift /1
echo after_shift=%1
endlocal
echo final_outer=%OUTER%
goto :done
echo never_printed
:sub
echo sub_args=%1-%2
goto :eof
:done
echo finished
exit /b 7
"#;
        let rc = cmd_run_batch(&mut st, script, "demo.bat", "argA argB");
        assert_eq!(rc, 7);
        assert!(!st.exit_requested);
        assert!(st.exit_batch_only);
        assert_eq!(
            st.stdout_buf,
            "sum=10\nsub_args=hello-world\nafter_call=argA argB\nafter_shift=argB\nfinal_outer=keep\nfinished\n"
        );
    }

    #[test]
    fn test_builtin_filesystem_and_shell_commands() {
        let mut st = CmdState::default();

        // MD, CD, PUSHD, POPD, PROMPT
        assert_eq!(cmd_execute_line(&mut st, "md work\\nested"), 0);
        assert_eq!(cmd_execute_line(&mut st, "pushd work\\nested"), 0);
        assert_eq!(st.cwd, "C:\\Documents and Settings\\Darcy Reed\\work\\nested");
        assert_eq!(cmd_execute_line(&mut st, "prompt $+$P$G"), 0);
        assert_eq!(
            cmd_format_prompt(&st),
            "+C:\\Documents and Settings\\Darcy Reed\\work\\nested>"
        );
        assert_eq!(cmd_execute_line(&mut st, "popd"), 0);
        assert_eq!(st.cwd, CMD_DEFAULT_CWD);

        // COPY a+b, REN, DIR /B, DEL, RD /S
        assert_eq!(cmd_execute_line(&mut st, "echo A>a.txt"), 0);
        assert_eq!(cmd_execute_line(&mut st, "echo B>b.txt"), 0);
        assert_eq!(cmd_execute_line(&mut st, "copy a.txt+b.txt c.txt"), 0);
        cmd_clear_outputs(&mut st);
        assert_eq!(cmd_execute_line(&mut st, "type c.txt"), 0);
        assert_eq!(st.stdout_buf, "A\nB\n");

        assert_eq!(cmd_execute_line(&mut st, "ren c.txt merged.txt"), 0);
        cmd_clear_outputs(&mut st);
        assert_eq!(cmd_execute_line(&mut st, "dir /B *.txt"), 0);
        assert_eq!(st.stdout_buf, "a.txt\nb.txt\nmerged.txt\n");

        assert_eq!(cmd_execute_line(&mut st, "del *.txt"), 0);
        assert_eq!(cmd_execute_line(&mut st, "rd /S work"), 0);

        // COLOR, TITLE, VER, CHCP, ASSOC, FTYPE, CLS
        assert_eq!(cmd_execute_line(&mut st, "color 1F"), 0);
        assert_eq!(st.color_attr, 0x1F);
        assert_eq!(cmd_execute_line(&mut st, "color 44"), CMD_ERR_GENERAL);
        assert_eq!(cmd_execute_line(&mut st, "title My Prompt"), 0);
        assert_eq!(st.title, "My Prompt");
        assert_eq!(cmd_execute_line(&mut st, "chcp 65001"), 0);
        assert_eq!(st.codepage, 65001);
        assert_eq!(cmd_execute_line(&mut st, "assoc .txt=txtfile"), 0);
        cmd_clear_outputs(&mut st);
        assert_eq!(cmd_execute_line(&mut st, "assoc .txt"), 0);
        assert_eq!(st.stdout_buf, ".txt=txtfile\n");
        assert_eq!(cmd_execute_line(&mut st, "cls"), 0);
        assert_eq!(st.cls_count, 1);
        assert!(st.stdout_buf.is_empty());
    }

    #[test]
    fn test_console_wnd_proc_and_ctrl_handler() {
        let mut st = CmdState::default();
        assert_eq!(cmd_console_proc(&mut st, WM_CREATE, 0, 0), 0);
        assert!(st.stdout_buf.contains(CMD_PE_VERSION_STR));

        cmd_clear_outputs(&mut st);
        for b in b"verx" {
            cmd_console_proc(&mut st, WM_CHAR, *b as u32, 0);
        }
        cmd_console_proc(&mut st, WM_CHAR, VK_BACK, 0);
        assert_eq!(cmd_console_proc(&mut st, WM_CHAR, VK_RETURN, 0), 0);
        assert!(st.stdout_buf.contains(CMD_PE_VERSION_STR));

        assert!(cmd_ctrl_handler(&mut st, CTRL_C_EVENT));
        assert!(st.ctrl_c_pending);
        assert!(st.stdout_buf.ends_with("^C\n"));

        assert_eq!(cmd_console_proc(&mut st, WM_CLOSE, 0, 0), 0);
        assert!(st.exit_requested);
    }
}
