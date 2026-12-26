//! Windows CE shell & app helpers grounded in `SHELL/shell.h`:
//! - `explorer`: taskbar/start-menu task list state
//! - `cmd`: `CMDS` enum lookup (`CMDS_EXIT=0` .. `CMDS_FINDFILE=24`, `MAX_CMD_LINE=2304`)
//! - `calc`: deterministic CE Calculator arithmetic evaluator
//! - `pword`: Pocket Word word/line/char metrics
//! - `iesample`: URL scheme validator & back/forward history index

pub const MAX_CMD_LINE: usize = 2304;
pub const MAX_EXPLORER_TASKS: usize = 32;

/// Matches `PRIVATE/WINCEOS/COREOS/SHELL/shell.h` `enum tagCMDS`.
pub const CMDS_UNKNOWN: i32 = -1;
pub const CMDS_NO_COMMAND: i32 = -2;
pub const CMDS_EXIT: i32 = 0;
pub const CMDS_START: i32 = 1;
pub const CMDS_S: i32 = 2;
pub const CMD_GI: i32 = 3;
pub const CMD_ZO: i32 = 4;
pub const CMD_BREAK: i32 = 5;
pub const CMD_RESDUMP: i32 = 6;
pub const CMD_RESFILTER: i32 = 7;
pub const CMD_KILLPROC: i32 = 8;
pub const CMD_HELP: i32 = 9;
pub const CMD_DUMPDWORDS: i32 = 10;
pub const CMD_DUMPFILE: i32 = 11;
pub const CMD_MEMTOOL: i32 = 12;
pub const CMD_RUN: i32 = 13;
pub const CMDS_DISCARD: i32 = 14;
pub const CMDS_WINLIST: i32 = 15;
pub const CMDS_LOG: i32 = 16;
pub const CMDS_MEMTRACK: i32 = 17;
pub const CMDS_HEAPDUMP: i32 = 18;
pub const CMDS_OPTIONS: i32 = 19;
pub const CMDS_SUSPEND: i32 = 20;
pub const CMDS_PROFILE: i32 = 21;
pub const CMDS_LOADEXT: i32 = 22;
pub const CMDS_THREADPRIO: i32 = 23;
pub const CMDS_FINDFILE: i32 = 24;

#[inline]
fn eq_ascii_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        if a[i].to_ascii_lowercase() != b[i].to_ascii_lowercase() {
            return false;
        }
    }
    true
}

/// Resolves a shell command token (first whitespace-delimited word) to `CMDS`.
pub fn cmd_lookup(line: &[u8]) -> i32 {
    let capped = if line.len() > MAX_CMD_LINE {
        &line[..MAX_CMD_LINE]
    } else {
        line
    };
    let mut start = 0usize;
    while start < capped.len() && (capped[start] == b' ' || capped[start] == b'\t') {
        start += 1;
    }
    if start >= capped.len() {
        return CMDS_NO_COMMAND;
    }
    let mut end = start;
    while end < capped.len()
        && capped[end] != b' '
        && capped[end] != b'\t'
        && capped[end] != b'\r'
        && capped[end] != b'\n'
    {
        end += 1;
    }
    let tok = &capped[start..end];
    if eq_ascii_ci(tok, b"exit") {
        CMDS_EXIT
    } else if eq_ascii_ci(tok, b"start") {
        CMDS_START
    } else if eq_ascii_ci(tok, b"s") {
        CMDS_S
    } else if eq_ascii_ci(tok, b"gi") {
        CMD_GI
    } else if eq_ascii_ci(tok, b"zo") {
        CMD_ZO
    } else if eq_ascii_ci(tok, b"break") {
        CMD_BREAK
    } else if eq_ascii_ci(tok, b"rd") || eq_ascii_ci(tok, b"resdump") {
        CMD_RESDUMP
    } else if eq_ascii_ci(tok, b"rf") || eq_ascii_ci(tok, b"resfilter") {
        CMD_RESFILTER
    } else if eq_ascii_ci(tok, b"kp") || eq_ascii_ci(tok, b"killproc") {
        CMD_KILLPROC
    } else if eq_ascii_ci(tok, b"help") || eq_ascii_ci(tok, b"?") {
        CMD_HELP
    } else if eq_ascii_ci(tok, b"dd") {
        CMD_DUMPDWORDS
    } else if eq_ascii_ci(tok, b"df") {
        CMD_DUMPFILE
    } else if eq_ascii_ci(tok, b"mi") || eq_ascii_ci(tok, b"memtool") {
        CMD_MEMTOOL
    } else if eq_ascii_ci(tok, b"run") {
        CMD_RUN
    } else if eq_ascii_ci(tok, b"dis") {
        CMDS_DISCARD
    } else if eq_ascii_ci(tok, b"winlist") {
        CMDS_WINLIST
    } else if eq_ascii_ci(tok, b"log") {
        CMDS_LOG
    } else if eq_ascii_ci(tok, b"memtrack") {
        CMDS_MEMTRACK
    } else if eq_ascii_ci(tok, b"hd") || eq_ascii_ci(tok, b"heapdump") {
        CMDS_HEAPDUMP
    } else if eq_ascii_ci(tok, b"options") {
        CMDS_OPTIONS
    } else if eq_ascii_ci(tok, b"suspend") {
        CMDS_SUSPEND
    } else if eq_ascii_ci(tok, b"prof") {
        CMDS_PROFILE
    } else if eq_ascii_ci(tok, b"loadext") {
        CMDS_LOADEXT
    } else if eq_ascii_ci(tok, b"tp") {
        CMDS_THREADPRIO
    } else if eq_ascii_ci(tok, b"ff") || eq_ascii_ci(tok, b"findfile") {
        CMDS_FINDFILE
    } else {
        CMDS_UNKNOWN
    }
}

/// CE Calculator operation codes.
pub const CALC_OP_ADD: u32 = 1;
pub const CALC_OP_SUB: u32 = 2;
pub const CALC_OP_MUL: u32 = 3;
pub const CALC_OP_DIV: u32 = 4;

pub fn calc_eval(op: u32, lhs: f64, rhs: f64) -> f64 {
    match op {
        CALC_OP_ADD => lhs + rhs,
        CALC_OP_SUB => lhs - rhs,
        CALC_OP_MUL => lhs * rhs,
        CALC_OP_DIV => {
            if rhs == 0.0 {
                f64::NAN
            } else {
                lhs / rhs
            }
        }
        _ => rhs,
    }
}

/// Pocket Word (`pword`) buffer metrics: returns packed `(lines << 32) | words`.
pub fn pword_count(text: &[u8]) -> u64 {
    if text.is_empty() {
        return 0;
    }
    let mut words = 0u32;
    let mut lines = 1u32;
    let mut in_word = false;
    for &b in text {
        if b == b'\n' {
            lines = lines.saturating_add(1);
        }
        let ws = b == b' ' || b == b'\t' || b == b'\r' || b == b'\n';
        if ws {
            in_word = false;
        } else if !in_word {
            in_word = true;
            words = words.saturating_add(1);
        }
    }
    ((lines as u64) << 32) | (words as u64)
}

/// Pocket Internet Explorer (`iesample`) scheme classifier.
/// Returns: 0 = invalid/empty, 1 = http, 2 = https, 3 = file, 4 = about.
pub fn iesample_classify_url(url: &[u8]) -> u32 {
    if url.len() >= 7 && eq_ascii_ci(&url[..7], b"http://") {
        1
    } else if url.len() >= 8 && eq_ascii_ci(&url[..8], b"https://") {
        2
    } else if url.len() >= 7 && eq_ascii_ci(&url[..7], b"file://") {
        3
    } else if url.len() >= 6 && eq_ascii_ci(&url[..6], b"about:") {
        4
    } else {
        0
    }
}

pub struct ExplorerState {
    pub start_open: bool,
    pub task_count: usize,
    pub active_id: u32,
    pub tasks: [u32; MAX_EXPLORER_TASKS],
}

impl ExplorerState {
    pub const fn new() -> Self {
        Self {
            start_open: false,
            task_count: 0,
            active_id: 0,
            tasks: [0; MAX_EXPLORER_TASKS],
        }
    }

    pub fn add_task(&mut self, id: u32) -> bool {
        if self.task_count >= MAX_EXPLORER_TASKS {
            return false;
        }
        self.tasks[self.task_count] = id;
        self.task_count += 1;
        self.active_id = id;
        true
    }

    pub fn remove_task(&mut self, id: u32) -> bool {
        if let Some(pos) = (0..self.task_count).find(|&i| self.tasks[i] == id) {
            for i in (pos + 1)..self.task_count {
                self.tasks[i - 1] = self.tasks[i];
            }
            self.task_count -= 1;
            if self.active_id == id {
                self.active_id = if self.task_count > 0 {
                    self.tasks[self.task_count - 1]
                } else {
                    0
                };
            }
            return true;
        }
        false
    }
}
