//! MS-DOS 6.00 DOSSHELL tasklist switcher and wildcard filter engine.
//! Grounded in `/home/dev/src/dos-6.0/dosshell/inc/{tasklist.h,filemgr.h,cddefcol.h}`.

pub const MAX_TASKS: usize = 16;
pub const TASK_TITLE_CAP: usize = 24;

// Classic DOSSHELL ABGR palette constants (Ocean blue theme)
pub const DOSSHELL_BG_ABGR: u32 = 0xFF80_0000; // Navy / #000080
pub const DOSSHELL_MENU_ABGR: u32 = 0xFFC0_C0C0; // Silver / #C0C0C0
pub const DOSSHELL_SEL_ABGR: u32 = 0xFFAA_AA00; // Cyan-teal / #00AAAA
pub const DOSSHELL_TEXT_ABGR: u32 = 0xFFFF_FFFF; // White

#[derive(Clone, Copy, Debug)]
pub struct TaskEntry {
    pub active: bool,
    pub id: u16,
    pub title: [u8; TASK_TITLE_CAP],
    pub title_len: u8,
}

impl TaskEntry {
    pub const fn empty() -> Self {
        Self {
            active: false,
            id: 0,
            title: [0; TASK_TITLE_CAP],
            title_len: 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct DosShellState {
    pub tasks: [TaskEntry; MAX_TASKS],
    pub active_idx: usize,
    pub next_id: u16,
}

impl DosShellState {
    pub const fn new() -> Self {
        Self {
            tasks: [TaskEntry::empty(); MAX_TASKS],
            active_idx: 0,
            next_id: 1,
        }
    }

    pub fn add_task(&mut self, title: &[u8]) -> Option<u16> {
        for i in 0..MAX_TASKS {
            if !self.tasks[i].active {
                let id = self.next_id;
                self.next_id = self.next_id.wrapping_add(1);
                let len = title.len().min(TASK_TITLE_CAP);
                let mut buf = [0u8; TASK_TITLE_CAP];
                buf[..len].copy_from_slice(&title[..len]);
                self.tasks[i] = TaskEntry {
                    active: true,
                    id,
                    title: buf,
                    title_len: len as u8,
                };
                self.active_idx = i;
                return Some(id);
            }
        }
        None
    }

    pub fn remove_task(&mut self, id: u16) -> bool {
        for i in 0..MAX_TASKS {
            if self.tasks[i].active && self.tasks[i].id == id {
                self.tasks[i] = TaskEntry::empty();
                return true;
            }
        }
        false
    }

    pub fn count(&self) -> usize {
        let mut n = 0usize;
        for t in &self.tasks {
            if t.active {
                n += 1;
            }
        }
        n
    }

    pub fn switch_next(&mut self) -> Option<u16> {
        if self.count() == 0 {
            return None;
        }
        for step in 1..=MAX_TASKS {
            let idx = (self.active_idx + step) % MAX_TASKS;
            if self.tasks[idx].active {
                self.active_idx = idx;
                return Some(self.tasks[idx].id);
            }
        }
        None
    }
}

/// Case-insensitive DOS wildcard matcher supporting `*` and `?` (e.g. `*.COM`, `CONFIG.???`).
pub fn wildcard_match(pattern: &[u8], text: &[u8]) -> bool {
    let mut pi = 0usize;
    let mut ti = 0usize;
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < text.len() {
        if pi < pattern.len()
            && (pattern[pi] == b'?' || pattern[pi].to_ascii_uppercase() == text[ti].to_ascii_uppercase())
        {
            pi += 1;
            ti += 1;
        } else if pi < pattern.len() && pattern[pi] == b'*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < pattern.len() && pattern[pi] == b'*' {
        pi += 1;
    }
    pi == pattern.len()
}
