//! `kernel32.dll` runtime: processes, threads, fibers, TLS/FLS slots, waitable
//! synchronization objects, `ConHost` console host, environment block, and
//! `.INI` profile reader/writer.

use std::collections::{BTreeMap, VecDeque};

use super::{Handle, WinError};

pub const TLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;
pub const FLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;
pub const MAX_TLS_SLOTS: u32 = 1088;
pub const MAX_FLS_SLOTS: u32 = 128;

pub const WAIT_OBJECT_0: u32 = 0x0000_0000;
pub const WAIT_ABANDONED_0: u32 = 0x0000_0080;
pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
pub const WAIT_FAILED: u32 = 0xFFFF_FFFF;
pub const INFINITE: u32 = 0xFFFF_FFFF;

pub const STILL_ACTIVE: u32 = 259;

// Console mode flags.
pub const ENABLE_PROCESSED_INPUT: u32 = 0x0001;
pub const ENABLE_LINE_INPUT: u32 = 0x0002;
pub const ENABLE_ECHO_INPUT: u32 = 0x0004;
pub const ENABLE_WINDOW_INPUT: u32 = 0x0008;
pub const ENABLE_MOUSE_INPUT: u32 = 0x0010;
pub const ENABLE_PROCESSED_OUTPUT: u32 = 0x0001;
pub const ENABLE_WRAP_AT_EOL_OUTPUT: u32 = 0x0002;
pub const ENABLE_VIRTUAL_TERMINAL_PROCESSING: u32 = 0x0004;

// --- Process / Thread / Fiber ---

#[derive(Debug, Clone)]
pub struct ProcessRecord {
    pub pid: u32,
    pub parent_pid: u32,
    pub image_name: String,
    pub command_line: String,
    pub exit_code: u32,
    pub alive: bool,
}

#[derive(Debug, Clone)]
pub struct ThreadRecord {
    pub tid: u32,
    pub pid: u32,
    pub entry_point: u64,
    pub parameter: u64,
    pub suspend_count: u32,
    pub exit_code: u32,
    pub alive: bool,
    pub last_error: WinError,
    pub tls_values: BTreeMap<u32, u64>,
    pub current_fiber: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct FiberRecord {
    pub id: u64,
    pub owner_tid: u32,
    pub entry_point: u64,
    pub parameter: u64,
    pub fls_values: BTreeMap<u32, u64>,
}

// --- Sync Objects ---

#[derive(Debug, Clone)]
enum SyncObject {
    Event {
        manual_reset: bool,
        signaled: bool,
        name: Option<String>,
    },
    Mutex {
        owner_tid: Option<u32>,
        recursion_count: u32,
        abandoned: bool,
        name: Option<String>,
    },
    Semaphore {
        count: i32,
        max_count: i32,
        name: Option<String>,
    },
    Thread {
        tid: u32,
    },
    Process {
        pid: u32,
    },
}

// --- ConHost ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConsoleCell {
    pub ch: char,
    pub attr: u16,
}

impl Default for ConsoleCell {
    fn default() -> Self {
        Self {
            ch: ' ',
            attr: 0x07,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConsoleInputRecord {
    KeyEvent {
        key_down: bool,
        repeat_count: u16,
        virtual_key_code: u16,
        virtual_scan_code: u16,
        unicode_char: char,
        control_key_state: u32,
    },
    WindowBufferSizeEvent {
        cols: u16,
        rows: u16,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsoleScreenBufferInfo {
    pub width: u16,
    pub height: u16,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub attributes: u16,
}

/// Win32 Console Host (`conhost`) screen buffer and input queue.
#[derive(Debug, Clone)]
pub struct ConHost {
    width: u16,
    height: u16,
    cursor_x: u16,
    cursor_y: u16,
    attributes: u16,
    input_mode: u32,
    output_mode: u32,
    title: String,
    cells: Vec<ConsoleCell>,
    input_queue: VecDeque<ConsoleInputRecord>,
}

impl Default for ConHost {
    fn default() -> Self {
        Self::new(80, 25)
    }
}

impl ConHost {
    pub fn new(width: u16, height: u16) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        Self {
            width: w,
            height: h,
            cursor_x: 0,
            cursor_y: 0,
            attributes: 0x07,
            input_mode: ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT,
            output_mode: ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT,
            title: "vibeOS Console".to_string(),
            cells: vec![ConsoleCell::default(); (w as usize) * (h as usize)],
            input_queue: VecDeque::new(),
        }
    }

    pub fn screen_buffer_info(&self) -> ConsoleScreenBufferInfo {
        ConsoleScreenBufferInfo {
            width: self.width,
            height: self.height,
            cursor_x: self.cursor_x,
            cursor_y: self.cursor_y,
            attributes: self.attributes,
        }
    }

    pub fn title(&self) -> &str {
        &self.title
    }

    pub fn set_title(&mut self, title: &str) {
        self.title = title.to_string();
    }

    pub fn input_mode(&self) -> u32 {
        self.input_mode
    }

    pub fn set_input_mode(&mut self, mode: u32) {
        self.input_mode = mode;
    }

    pub fn output_mode(&self) -> u32 {
        self.output_mode
    }

    pub fn set_output_mode(&mut self, mode: u32) {
        self.output_mode = mode;
    }

    pub fn set_text_attribute(&mut self, attr: u16) {
        self.attributes = attr;
    }

    pub fn set_cursor_position(&mut self, x: u16, y: u16) -> Result<(), WinError> {
        if x >= self.width || y >= self.height {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        self.cursor_x = x;
        self.cursor_y = y;
        Ok(())
    }

    pub fn cell(&self, x: u16, y: u16) -> Option<ConsoleCell> {
        if x < self.width && y < self.height {
            Some(self.cells[(y as usize) * (self.width as usize) + (x as usize)])
        } else {
            None
        }
    }

    pub fn read_line_text(&self, y: u16) -> String {
        if y >= self.height {
            return String::new();
        }
        let start = (y as usize) * (self.width as usize);
        let end = start + (self.width as usize);
        let line: String = self.cells[start..end].iter().map(|c| c.ch).collect();
        line.trim_end().to_string()
    }

    pub fn clear_screen(&mut self) {
        let blank = ConsoleCell {
            ch: ' ',
            attr: self.attributes,
        };
        for c in &mut self.cells {
            *c = blank;
        }
        self.cursor_x = 0;
        self.cursor_y = 0;
    }

    fn scroll_up(&mut self) {
        let w = self.width as usize;
        let h = self.height as usize;
        if h <= 1 {
            self.clear_screen();
            return;
        }
        self.cells.copy_within(w.., 0);
        let blank = ConsoleCell {
            ch: ' ',
            attr: self.attributes,
        };
        for c in &mut self.cells[(h - 1) * w..] {
            *c = blank;
        }
    }

    fn newline(&mut self) {
        self.cursor_x = 0;
        if self.cursor_y + 1 >= self.height {
            self.scroll_up();
        } else {
            self.cursor_y += 1;
        }
    }

    pub fn write_console(&mut self, text: &str) -> usize {
        let processed = (self.output_mode & ENABLE_PROCESSED_OUTPUT) != 0;
        let wrap = (self.output_mode & ENABLE_WRAP_AT_EOL_OUTPUT) != 0;
        let mut written = 0usize;

        for ch in text.chars() {
            written += 1;
            if processed {
                match ch {
                    '\r' => {
                        self.cursor_x = 0;
                        continue;
                    }
                    '\n' => {
                        self.newline();
                        continue;
                    }
                    '\x08' => {
                        if self.cursor_x > 0 {
                            self.cursor_x -= 1;
                        }
                        continue;
                    }
                    '\t' => {
                        let spaces = 8 - (self.cursor_x % 8);
                        for _ in 0..spaces {
                            self.put_char(' ', wrap);
                        }
                        continue;
                    }
                    _ => {}
                }
            }
            self.put_char(ch, wrap);
        }
        written
    }

    fn put_char(&mut self, ch: char, wrap: bool) {
        let idx = (self.cursor_y as usize) * (self.width as usize) + (self.cursor_x as usize);
        if idx < self.cells.len() {
            self.cells[idx] = ConsoleCell {
                ch,
                attr: self.attributes,
            };
        }
        if self.cursor_x + 1 >= self.width {
            if wrap {
                self.newline();
            }
        } else {
            self.cursor_x += 1;
        }
    }

    pub fn fill_output_character(&mut self, ch: char, count: usize, start_x: u16, start_y: u16) -> usize {
        if start_x >= self.width || start_y >= self.height {
            return 0;
        }
        let start = (start_y as usize) * (self.width as usize) + (start_x as usize);
        let n = count.min(self.cells.len() - start);
        for c in &mut self.cells[start..start + n] {
            c.ch = ch;
        }
        n
    }

    pub fn fill_output_attribute(&mut self, attr: u16, count: usize, start_x: u16, start_y: u16) -> usize {
        if start_x >= self.width || start_y >= self.height {
            return 0;
        }
        let start = (start_y as usize) * (self.width as usize) + (start_x as usize);
        let n = count.min(self.cells.len() - start);
        for c in &mut self.cells[start..start + n] {
            c.attr = attr;
        }
        n
    }

    pub fn push_input_record(&mut self, rec: ConsoleInputRecord) {
        self.input_queue.push_back(rec);
    }

    pub fn push_input_text(&mut self, text: &str) {
        for ch in text.chars() {
            let vk = match ch {
                '\r' | '\n' => 0x0D,
                '\x08' => 0x08,
                c => (c.to_ascii_uppercase() as u16) & 0xFF,
            };
            self.input_queue.push_back(ConsoleInputRecord::KeyEvent {
                key_down: true,
                repeat_count: 1,
                virtual_key_code: vk,
                virtual_scan_code: 0,
                unicode_char: ch,
                control_key_state: 0,
            });
            self.input_queue.push_back(ConsoleInputRecord::KeyEvent {
                key_down: false,
                repeat_count: 1,
                virtual_key_code: vk,
                virtual_scan_code: 0,
                unicode_char: ch,
                control_key_state: 0,
            });
        }
    }

    pub fn pending_input_count(&self) -> usize {
        self.input_queue.len()
    }

    pub fn peek_console_input(&self, max_records: usize) -> Vec<ConsoleInputRecord> {
        self.input_queue.iter().take(max_records).cloned().collect()
    }

    pub fn read_console_input(&mut self, max_records: usize) -> Vec<ConsoleInputRecord> {
        let mut out = Vec::with_capacity(max_records.min(self.input_queue.len()));
        while out.len() < max_records {
            match self.input_queue.pop_front() {
                Some(rec) => out.push(rec),
                None => break,
            }
        }
        out
    }

    /// Read cooked line input (when `ENABLE_LINE_INPUT` is set) or raw characters.
    pub fn read_console(&mut self, max_chars: usize) -> String {
        let line_mode = (self.input_mode & ENABLE_LINE_INPUT) != 0;
        let echo = (self.input_mode & ENABLE_ECHO_INPUT) != 0;
        let mut out = String::new();

        while out.chars().count() < max_chars {
            let Some(rec) = self.input_queue.pop_front() else {
                break;
            };
            if let ConsoleInputRecord::KeyEvent {
                key_down: true,
                unicode_char,
                ..
            } = rec
            {
                if unicode_char == '\0' {
                    continue;
                }
                if line_mode && unicode_char == '\x08' {
                    if out.pop().is_some() && echo {
                        self.write_console("\x08 \x08");
                    }
                    continue;
                }
                if line_mode && (unicode_char == '\r' || unicode_char == '\n') {
                    if echo {
                        self.write_console("\r\n");
                    }
                    out.push_str("\r\n");
                    break;
                }
                out.push(unicode_char);
                if echo {
                    let mut buf = [0u8; 4];
                    self.write_console(unicode_char.encode_utf8(&mut buf));
                }
            }
        }
        out
    }
}

// --- INI Profile Reader / Writer ---

/// Case-insensitive Windows `.INI` file representation preserving original casing.
#[derive(Debug, Clone, Default)]
pub struct IniFile {
    // lower_section -> (display_section, Vec<(lower_key, display_key, value)>)
    sections: BTreeMap<String, (String, Vec<(String, String, String)>)>,
}

impl IniFile {
    pub fn parse(text: &str) -> Self {
        let mut ini = Self::default();
        let mut current_section = String::new();
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                current_section = line[1..line.len() - 1].trim().to_string();
                let key = current_section.to_ascii_lowercase();
                ini.sections
                    .entry(key)
                    .or_insert_with(|| (current_section.clone(), Vec::new()));
                continue;
            }
            if let Some(eq_idx) = line.find('=') {
                let k = line[..eq_idx].trim();
                let v = line[eq_idx + 1..].trim();
                if !k.is_empty() {
                    ini.set(&current_section, k, v);
                }
            }
        }
        ini
    }

    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        let sec = self.sections.get(&section.to_ascii_lowercase())?;
        let lk = key.to_ascii_lowercase();
        sec.1
            .iter()
            .find(|(k, _, _)| *k == lk)
            .map(|(_, _, v)| v.as_str())
    }

    pub fn section_names(&self) -> Vec<String> {
        self.sections
            .values()
            .filter(|(name, _)| !name.is_empty())
            .map(|(name, _)| name.clone())
            .collect()
    }

    pub fn key_names(&self, section: &str) -> Vec<String> {
        match self.sections.get(&section.to_ascii_lowercase()) {
            Some((_, entries)) => entries.iter().map(|(_, disp, _)| disp.clone()).collect(),
            None => Vec::new(),
        }
    }

    pub fn set(&mut self, section: &str, key: &str, value: &str) {
        let sec_key = section.to_ascii_lowercase();
        let entry = self
            .sections
            .entry(sec_key)
            .or_insert_with(|| (section.to_string(), Vec::new()));
        let lk = key.to_ascii_lowercase();
        if let Some(existing) = entry.1.iter_mut().find(|(k, _, _)| *k == lk) {
            existing.2 = value.to_string();
        } else {
            entry.1.push((lk, key.to_string(), value.to_string()));
        }
    }

    pub fn delete_key(&mut self, section: &str, key: &str) {
        if let Some((_, entries)) = self.sections.get_mut(&section.to_ascii_lowercase()) {
            let lk = key.to_ascii_lowercase();
            entries.retain(|(k, _, _)| *k != lk);
        }
    }

    pub fn delete_section(&mut self, section: &str) {
        self.sections.remove(&section.to_ascii_lowercase());
    }

    pub fn serialize(&self) -> String {
        let mut out = String::new();
        for (disp_sec, entries) in self.sections.values() {
            if !disp_sec.is_empty() {
                if !out.is_empty() {
                    out.push_str("\r\n");
                }
                out.push('[');
                out.push_str(disp_sec);
                out.push_str("]\r\n");
            }
            for (_, disp_key, val) in entries {
                out.push_str(disp_key);
                out.push('=');
                out.push_str(val);
                out.push_str("\r\n");
            }
        }
        out
    }
}

// --- Kernel32Runtime ---

/// `kernel32.dll` runtime state.
pub struct Kernel32Runtime {
    next_pid: u32,
    next_tid: u32,
    next_handle: u64,
    next_fiber_id: u64,
    current_pid: u32,
    current_tid: u32,
    processes: BTreeMap<u32, ProcessRecord>,
    threads: BTreeMap<u32, ThreadRecord>,
    fibers: BTreeMap<u64, FiberRecord>,
    tls_allocated: Vec<bool>,
    fls_allocated: Vec<Option<u64>>, // Some(callback_addr) if allocated
    sync_objects: BTreeMap<Handle, SyncObject>,
    named_sync: BTreeMap<String, Handle>,
    pub console: ConHost,
    env: BTreeMap<String, (String, String)>, // lower -> (original_name, value)
    ini_files: BTreeMap<String, IniFile>,    // lower_path -> IniFile
}

impl Default for Kernel32Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl Kernel32Runtime {
    pub fn new() -> Self {
        let mut rt = Self {
            next_pid: 1004,
            next_tid: 1008,
            next_handle: 0x0001_0004,
            next_fiber_id: 0x0020_0000,
            current_pid: 1000,
            current_tid: 1004,
            processes: BTreeMap::new(),
            threads: BTreeMap::new(),
            fibers: BTreeMap::new(),
            tls_allocated: vec![false; MAX_TLS_SLOTS as usize],
            fls_allocated: vec![None; MAX_FLS_SLOTS as usize],
            sync_objects: BTreeMap::new(),
            named_sync: BTreeMap::new(),
            console: ConHost::default(),
            env: BTreeMap::new(),
            ini_files: BTreeMap::new(),
        };
        rt.processes.insert(
            1000,
            ProcessRecord {
                pid: 1000,
                parent_pid: 0,
                image_name: "vibeos.exe".to_string(),
                command_line: "vibeos.exe".to_string(),
                exit_code: STILL_ACTIVE,
                alive: true,
            },
        );
        rt.threads.insert(
            1004,
            ThreadRecord {
                tid: 1004,
                pid: 1000,
                entry_point: 0,
                parameter: 0,
                suspend_count: 0,
                exit_code: STILL_ACTIVE,
                alive: true,
                last_error: WinError::ERROR_SUCCESS,
                tls_values: BTreeMap::new(),
                current_fiber: None,
            },
        );
        rt.set_environment_variable("OS", "Windows_NT");
        rt.set_environment_variable("SystemRoot", "C:\\Windows");
        rt.set_environment_variable("SystemDrive", "C:");
        rt.set_environment_variable("ComSpec", "C:\\Windows\\System32\\cmd.exe");
        rt
    }

    fn alloc_handle(&mut self) -> Handle {
        let h = Handle(self.next_handle);
        self.next_handle += 4;
        h
    }

    pub fn get_current_process_id(&self) -> u32 {
        self.current_pid
    }

    pub fn get_current_thread_id(&self) -> u32 {
        self.current_tid
    }

    pub fn set_current_thread(&mut self, tid: u32) -> Result<(), WinError> {
        let pid = self
            .threads
            .get(&tid)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .pid;
        self.current_tid = tid;
        self.current_pid = pid;
        Ok(())
    }

    pub fn get_last_error(&self) -> WinError {
        self.threads
            .get(&self.current_tid)
            .map_or(WinError::ERROR_SUCCESS, |t| t.last_error)
    }

    pub fn set_last_error(&mut self, err: WinError) {
        if let Some(t) = self.threads.get_mut(&self.current_tid) {
            t.last_error = err;
        }
    }

    pub fn create_process(&mut self, image_name: &str, command_line: &str) -> (Handle, u32, Handle, u32) {
        let pid = self.next_pid;
        self.next_pid += 4;
        let tid = self.next_tid;
        self.next_tid += 4;

        self.processes.insert(
            pid,
            ProcessRecord {
                pid,
                parent_pid: self.current_pid,
                image_name: image_name.to_string(),
                command_line: command_line.to_string(),
                exit_code: STILL_ACTIVE,
                alive: true,
            },
        );
        self.threads.insert(
            tid,
            ThreadRecord {
                tid,
                pid,
                entry_point: 0,
                parameter: 0,
                suspend_count: 0,
                exit_code: STILL_ACTIVE,
                alive: true,
                last_error: WinError::ERROR_SUCCESS,
                tls_values: BTreeMap::new(),
                current_fiber: None,
            },
        );
        let ph = self.alloc_handle();
        let th = self.alloc_handle();
        self.sync_objects.insert(ph, SyncObject::Process { pid });
        self.sync_objects.insert(th, SyncObject::Thread { tid });
        (ph, pid, th, tid)
    }

    pub fn terminate_process(&mut self, handle: Handle, exit_code: u32) -> Result<(), WinError> {
        let pid = match self.sync_objects.get(&handle) {
            Some(SyncObject::Process { pid }) => *pid,
            _ if handle == Handle::CURRENT_PROCESS => self.current_pid,
            _ => return Err(WinError::ERROR_INVALID_HANDLE),
        };
        if let Some(proc_rec) = self.processes.get_mut(&pid) {
            proc_rec.alive = false;
            proc_rec.exit_code = exit_code;
        }
        let tids: Vec<u32> = self
            .threads
            .values()
            .filter(|t| t.pid == pid && t.alive)
            .map(|t| t.tid)
            .collect();
        for tid in tids {
            self.mark_thread_exited(tid, exit_code);
        }
        Ok(())
    }

    pub fn create_thread(
        &mut self,
        entry_point: u64,
        parameter: u64,
        suspended: bool,
    ) -> (Handle, u32) {
        let tid = self.next_tid;
        self.next_tid += 4;
        self.threads.insert(
            tid,
            ThreadRecord {
                tid,
                pid: self.current_pid,
                entry_point,
                parameter,
                suspend_count: if suspended { 1 } else { 0 },
                exit_code: STILL_ACTIVE,
                alive: true,
                last_error: WinError::ERROR_SUCCESS,
                tls_values: BTreeMap::new(),
                current_fiber: None,
            },
        );
        let h = self.alloc_handle();
        self.sync_objects.insert(h, SyncObject::Thread { tid });
        (h, tid)
    }

    pub fn suspend_thread(&mut self, handle: Handle) -> Result<u32, WinError> {
        let tid = self.resolve_thread_handle(handle)?;
        let t = self
            .threads
            .get_mut(&tid)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        let prev = t.suspend_count;
        t.suspend_count = t.suspend_count.saturating_add(1);
        Ok(prev)
    }

    pub fn resume_thread(&mut self, handle: Handle) -> Result<u32, WinError> {
        let tid = self.resolve_thread_handle(handle)?;
        let t = self
            .threads
            .get_mut(&tid)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        let prev = t.suspend_count;
        t.suspend_count = t.suspend_count.saturating_sub(1);
        Ok(prev)
    }

    pub fn terminate_thread(&mut self, handle: Handle, exit_code: u32) -> Result<(), WinError> {
        let tid = self.resolve_thread_handle(handle)?;
        self.mark_thread_exited(tid, exit_code);
        Ok(())
    }

    pub fn get_exit_code_thread(&self, handle: Handle) -> Result<u32, WinError> {
        let tid = self.resolve_thread_handle(handle)?;
        self.threads
            .get(&tid)
            .map(|t| t.exit_code)
            .ok_or(WinError::ERROR_INVALID_HANDLE)
    }

    fn resolve_thread_handle(&self, handle: Handle) -> Result<u32, WinError> {
        if handle == Handle::CURRENT_THREAD {
            return Ok(self.current_tid);
        }
        match self.sync_objects.get(&handle) {
            Some(SyncObject::Thread { tid }) => Ok(*tid),
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    fn mark_thread_exited(&mut self, tid: u32, exit_code: u32) {
        if let Some(t) = self.threads.get_mut(&tid) {
            t.alive = false;
            t.exit_code = exit_code;
        }
        // Any mutex owned by an exiting thread becomes abandoned.
        for obj in self.sync_objects.values_mut() {
            if let SyncObject::Mutex {
                owner_tid,
                recursion_count,
                abandoned,
                ..
            } = obj
            {
                if *owner_tid == Some(tid) {
                    *owner_tid = None;
                    *recursion_count = 0;
                    *abandoned = true;
                }
            }
        }
    }

    // --- TLS ---

    pub fn tls_alloc(&mut self) -> u32 {
        for (i, used) in self.tls_allocated.iter_mut().enumerate() {
            if !*used {
                *used = true;
                return i as u32;
            }
        }
        self.set_last_error(WinError::ERROR_NOT_ENOUGH_MEMORY);
        TLS_OUT_OF_INDEXES
    }

    pub fn tls_free(&mut self, index: u32) -> Result<(), WinError> {
        let idx = index as usize;
        if idx >= self.tls_allocated.len() || !self.tls_allocated[idx] {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        self.tls_allocated[idx] = false;
        for t in self.threads.values_mut() {
            t.tls_values.remove(&index);
        }
        Ok(())
    }

    pub fn tls_set_value(&mut self, index: u32, value: u64) -> Result<(), WinError> {
        let idx = index as usize;
        if idx >= self.tls_allocated.len() || !self.tls_allocated[idx] {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        if let Some(t) = self.threads.get_mut(&self.current_tid) {
            t.tls_values.insert(index, value);
        }
        Ok(())
    }

    pub fn tls_get_value(&self, index: u32) -> Result<u64, WinError> {
        let idx = index as usize;
        if idx >= self.tls_allocated.len() || !self.tls_allocated[idx] {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        Ok(self
            .threads
            .get(&self.current_tid)
            .and_then(|t| t.tls_values.get(&index).copied())
            .unwrap_or(0))
    }

    // --- Fibers & FLS ---

    pub fn convert_thread_to_fiber(&mut self, parameter: u64) -> Result<u64, WinError> {
        let tid = self.current_tid;
        let t = self
            .threads
            .get_mut(&tid)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        if let Some(existing) = t.current_fiber {
            return Ok(existing);
        }
        let id = self.next_fiber_id;
        self.next_fiber_id += 0x1000;
        t.current_fiber = Some(id);
        self.fibers.insert(
            id,
            FiberRecord {
                id,
                owner_tid: tid,
                entry_point: 0,
                parameter,
                fls_values: BTreeMap::new(),
            },
        );
        Ok(id)
    }

    pub fn create_fiber(&mut self, entry_point: u64, parameter: u64) -> u64 {
        let id = self.next_fiber_id;
        self.next_fiber_id += 0x1000;
        self.fibers.insert(
            id,
            FiberRecord {
                id,
                owner_tid: self.current_tid,
                entry_point,
                parameter,
                fls_values: BTreeMap::new(),
            },
        );
        id
    }

    pub fn switch_to_fiber(&mut self, fiber_id: u64) -> Result<(), WinError> {
        if !self.fibers.contains_key(&fiber_id) {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        if let Some(f) = self.fibers.get_mut(&fiber_id) {
            f.owner_tid = self.current_tid;
        }
        if let Some(t) = self.threads.get_mut(&self.current_tid) {
            t.current_fiber = Some(fiber_id);
        }
        Ok(())
    }

    pub fn delete_fiber(&mut self, fiber_id: u64) -> Result<(), WinError> {
        self.fibers
            .remove(&fiber_id)
            .ok_or(WinError::ERROR_INVALID_PARAMETER)?;
        for t in self.threads.values_mut() {
            if t.current_fiber == Some(fiber_id) {
                t.current_fiber = None;
            }
        }
        Ok(())
    }

    pub fn get_fiber_data(&self) -> Option<u64> {
        let fid = self.threads.get(&self.current_tid)?.current_fiber?;
        self.fibers.get(&fid).map(|f| f.parameter)
    }

    pub fn fls_alloc(&mut self, callback: u64) -> u32 {
        for (i, slot) in self.fls_allocated.iter_mut().enumerate() {
            if slot.is_none() {
                *slot = Some(callback);
                return i as u32;
            }
        }
        FLS_OUT_OF_INDEXES
    }

    pub fn fls_free(&mut self, index: u32) -> Result<(), WinError> {
        let idx = index as usize;
        if idx >= self.fls_allocated.len() || self.fls_allocated[idx].is_none() {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        self.fls_allocated[idx] = None;
        for f in self.fibers.values_mut() {
            f.fls_values.remove(&index);
        }
        Ok(())
    }

    pub fn fls_set_value(&mut self, index: u32, value: u64) -> Result<(), WinError> {
        let idx = index as usize;
        if idx >= self.fls_allocated.len() || self.fls_allocated[idx].is_none() {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        // If thread has an active fiber, store in the fiber; otherwise fall back to thread TLS-like storage.
        let active_fiber = self
            .threads
            .get(&self.current_tid)
            .and_then(|t| t.current_fiber);
        if let Some(fid) = active_fiber {
            if let Some(f) = self.fibers.get_mut(&fid) {
                f.fls_values.insert(index, value);
                return Ok(());
            }
        }
        let fid = self.convert_thread_to_fiber(0)?;
        if let Some(f) = self.fibers.get_mut(&fid) {
            f.fls_values.insert(index, value);
        }
        Ok(())
    }

    pub fn fls_get_value(&self, index: u32) -> Result<u64, WinError> {
        let idx = index as usize;
        if idx >= self.fls_allocated.len() || self.fls_allocated[idx].is_none() {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        let fid = self
            .threads
            .get(&self.current_tid)
            .and_then(|t| t.current_fiber);
        Ok(fid
            .and_then(|id| self.fibers.get(&id))
            .and_then(|f| f.fls_values.get(&index).copied())
            .unwrap_or(0))
    }

    // --- Waitable Sync Objects ---

    pub fn create_event(
        &mut self,
        manual_reset: bool,
        initial_state: bool,
        name: Option<&str>,
    ) -> Handle {
        if let Some(n) = name {
            let key = n.to_ascii_lowercase();
            if let Some(&existing) = self.named_sync.get(&key) {
                self.set_last_error(WinError::ERROR_ALREADY_EXISTS);
                return existing;
            }
        }
        let h = self.alloc_handle();
        if let Some(n) = name {
            self.named_sync.insert(n.to_ascii_lowercase(), h);
        }
        self.sync_objects.insert(
            h,
            SyncObject::Event {
                manual_reset,
                signaled: initial_state,
                name: name.map(|s| s.to_string()),
            },
        );
        self.set_last_error(WinError::ERROR_SUCCESS);
        h
    }

    pub fn set_event(&mut self, handle: Handle) -> Result<(), WinError> {
        match self.sync_objects.get_mut(&handle) {
            Some(SyncObject::Event { signaled, .. }) => {
                *signaled = true;
                Ok(())
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    pub fn reset_event(&mut self, handle: Handle) -> Result<(), WinError> {
        match self.sync_objects.get_mut(&handle) {
            Some(SyncObject::Event { signaled, .. }) => {
                *signaled = false;
                Ok(())
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    pub fn create_mutex(&mut self, initial_owner: bool, name: Option<&str>) -> Handle {
        if let Some(n) = name {
            let key = n.to_ascii_lowercase();
            if let Some(&existing) = self.named_sync.get(&key) {
                self.set_last_error(WinError::ERROR_ALREADY_EXISTS);
                return existing;
            }
        }
        let h = self.alloc_handle();
        if let Some(n) = name {
            self.named_sync.insert(n.to_ascii_lowercase(), h);
        }
        let (owner_tid, recursion_count) = if initial_owner {
            (Some(self.current_tid), 1)
        } else {
            (None, 0)
        };
        self.sync_objects.insert(
            h,
            SyncObject::Mutex {
                owner_tid,
                recursion_count,
                abandoned: false,
                name: name.map(|s| s.to_string()),
            },
        );
        self.set_last_error(WinError::ERROR_SUCCESS);
        h
    }

    pub fn release_mutex(&mut self, handle: Handle) -> Result<(), WinError> {
        match self.sync_objects.get_mut(&handle) {
            Some(SyncObject::Mutex {
                owner_tid,
                recursion_count,
                ..
            }) => {
                if *owner_tid != Some(self.current_tid) {
                    return Err(WinError::ERROR_NOT_OWNER);
                }
                *recursion_count = recursion_count.saturating_sub(1);
                if *recursion_count == 0 {
                    *owner_tid = None;
                }
                Ok(())
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    pub fn create_semaphore(
        &mut self,
        initial_count: i32,
        max_count: i32,
        name: Option<&str>,
    ) -> Result<Handle, WinError> {
        if max_count <= 0 || initial_count < 0 || initial_count > max_count {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        if let Some(n) = name {
            let key = n.to_ascii_lowercase();
            if let Some(&existing) = self.named_sync.get(&key) {
                self.set_last_error(WinError::ERROR_ALREADY_EXISTS);
                return Ok(existing);
            }
        }
        let h = self.alloc_handle();
        if let Some(n) = name {
            self.named_sync.insert(n.to_ascii_lowercase(), h);
        }
        self.sync_objects.insert(
            h,
            SyncObject::Semaphore {
                count: initial_count,
                max_count,
                name: name.map(|s| s.to_string()),
            },
        );
        self.set_last_error(WinError::ERROR_SUCCESS);
        Ok(h)
    }

    pub fn release_semaphore(
        &mut self,
        handle: Handle,
        release_count: i32,
    ) -> Result<i32, WinError> {
        if release_count <= 0 {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        match self.sync_objects.get_mut(&handle) {
            Some(SyncObject::Semaphore { count, max_count, .. }) => {
                let prev = *count;
                let next = prev.checked_add(release_count).ok_or(WinError::ERROR_TOO_MANY_POSTS)?;
                if next > *max_count {
                    return Err(WinError::ERROR_TOO_MANY_POSTS);
                }
                *count = next;
                Ok(prev)
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    fn is_signaled(&self, handle: Handle) -> Result<bool, WinError> {
        match self.sync_objects.get(&handle) {
            Some(SyncObject::Event { signaled, .. }) => Ok(*signaled),
            Some(SyncObject::Mutex { owner_tid, .. }) => {
                Ok(owner_tid.is_none() || *owner_tid == Some(self.current_tid))
            }
            Some(SyncObject::Semaphore { count, .. }) => Ok(*count > 0),
            Some(SyncObject::Thread { tid }) => {
                Ok(self.threads.get(tid).map_or(true, |t| !t.alive))
            }
            Some(SyncObject::Process { pid }) => {
                Ok(self.processes.get(pid).map_or(true, |p| !p.alive))
            }
            None => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    /// Consume/acquire a signaled object. Returns `true` if a mutex was acquired in abandoned state.
    fn acquire_signaled(&mut self, handle: Handle) -> Result<bool, WinError> {
        let tid = self.current_tid;
        match self.sync_objects.get_mut(&handle) {
            Some(SyncObject::Event {
                manual_reset,
                signaled,
                ..
            }) => {
                if !*manual_reset {
                    *signaled = false;
                }
                Ok(false)
            }
            Some(SyncObject::Mutex {
                owner_tid,
                recursion_count,
                abandoned,
                ..
            }) => {
                let was_abandoned = *abandoned;
                *abandoned = false;
                if *owner_tid == Some(tid) {
                    *recursion_count = recursion_count.saturating_add(1);
                } else {
                    *owner_tid = Some(tid);
                    *recursion_count = 1;
                }
                Ok(was_abandoned)
            }
            Some(SyncObject::Semaphore { count, .. }) => {
                *count -= 1;
                Ok(false)
            }
            Some(SyncObject::Thread { .. }) | Some(SyncObject::Process { .. }) => Ok(false),
            None => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    pub fn wait_for_single_object(
        &mut self,
        handle: Handle,
        _timeout_ms: u32,
    ) -> Result<u32, WinError> {
        if !self.is_signaled(handle)? {
            return Ok(WAIT_TIMEOUT);
        }
        let abandoned = self.acquire_signaled(handle)?;
        Ok(if abandoned {
            WAIT_ABANDONED_0
        } else {
            WAIT_OBJECT_0
        })
    }

    pub fn wait_for_multiple_objects(
        &mut self,
        handles: &[Handle],
        wait_all: bool,
        _timeout_ms: u32,
    ) -> Result<u32, WinError> {
        if handles.is_empty() || handles.len() > 64 {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }
        if wait_all {
            for &h in handles {
                if !self.is_signaled(h)? {
                    return Ok(WAIT_TIMEOUT);
                }
            }
            let mut any_abandoned = false;
            for &h in handles {
                if self.acquire_signaled(h)? {
                    any_abandoned = true;
                }
            }
            Ok(if any_abandoned {
                WAIT_ABANDONED_0
            } else {
                WAIT_OBJECT_0
            })
        } else {
            for (idx, &h) in handles.iter().enumerate() {
                if self.is_signaled(h)? {
                    let abandoned = self.acquire_signaled(h)?;
                    let base = if abandoned {
                        WAIT_ABANDONED_0
                    } else {
                        WAIT_OBJECT_0
                    };
                    return Ok(base + idx as u32);
                }
            }
            Ok(WAIT_TIMEOUT)
        }
    }

    pub fn close_handle(&mut self, handle: Handle) -> Result<(), WinError> {
        let obj = self
            .sync_objects
            .remove(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        let name = match obj {
            SyncObject::Event { name, .. }
            | SyncObject::Mutex { name, .. }
            | SyncObject::Semaphore { name, .. } => name,
            _ => None,
        };
        if let Some(n) = name {
            self.named_sync.remove(&n.to_ascii_lowercase());
        }
        Ok(())
    }

    // --- Environment Block ---

    pub fn set_environment_variable(&mut self, name: &str, value: &str) {
        self.env.insert(
            name.to_ascii_lowercase(),
            (name.to_string(), value.to_string()),
        );
    }

    pub fn remove_environment_variable(&mut self, name: &str) -> bool {
        self.env.remove(&name.to_ascii_lowercase()).is_some()
    }

    pub fn get_environment_variable(&self, name: &str) -> Option<&str> {
        self.env
            .get(&name.to_ascii_lowercase())
            .map(|(_, v)| v.as_str())
    }

    pub fn expand_environment_strings(&self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let var_name = &input[i + 1..i + 1 + rel_end];
                    if !var_name.is_empty() {
                        if let Some(val) = self.get_environment_variable(var_name) {
                            out.push_str(val);
                            i = i + 1 + rel_end + 1;
                            continue;
                        }
                    }
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    /// Build a Windows double-null-terminated UTF-16 environment block.
    pub fn build_environment_block_utf16(&self) -> Vec<u16> {
        let mut out = Vec::new();
        for (name, val) in self.env.values() {
            for u in name.encode_utf16() {
                out.push(u);
            }
            out.push(b'=' as u16);
            for u in val.encode_utf16() {
                out.push(u);
            }
            out.push(0);
        }
        out.push(0);
        out
    }

    // --- INI Profile Reader / Writer ---

    pub fn load_ini_content(&mut self, file_path: &str, content: &str) {
        self.ini_files
            .insert(file_path.to_ascii_lowercase(), IniFile::parse(content));
    }

    pub fn export_ini_content(&self, file_path: &str) -> Option<String> {
        self.ini_files
            .get(&file_path.to_ascii_lowercase())
            .map(|f| f.serialize())
    }

    /// `GetPrivateProfileString`:
    /// - `section == None`: returns null-separated list of section names.
    /// - `key == None`: returns null-separated list of keys in `section`.
    /// - otherwise: returns the value or `default`.
    pub fn get_private_profile_string(
        &self,
        section: Option<&str>,
        key: Option<&str>,
        default: &str,
        file_path: &str,
    ) -> String {
        let Some(ini) = self.ini_files.get(&file_path.to_ascii_lowercase()) else {
            return default.to_string();
        };
        let Some(sec) = section else {
            return ini.section_names().join("\0");
        };
        let Some(k) = key else {
            return ini.key_names(sec).join("\0");
        };
        ini.get(sec, k).unwrap_or(default).to_string()
    }

    /// `GetPrivateProfileInt`: parse integer value or return `default`.
    pub fn get_private_profile_int(
        &self,
        section: &str,
        key: &str,
        default: i32,
        file_path: &str,
    ) -> i32 {
        let raw = self.get_private_profile_string(Some(section), Some(key), "", file_path);
        let s = raw.trim();
        if s.is_empty() {
            return default;
        }
        if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
            i32::from_str_radix(hex, 16).unwrap_or(default)
        } else {
            s.parse::<i32>().unwrap_or(default)
        }
    }

    /// `WritePrivateProfileString`:
    /// - `key == None`: deletes the entire section.
    /// - `value == None`: deletes the key from the section.
    /// - otherwise: sets `section/key = value`.
    pub fn write_private_profile_string(
        &mut self,
        section: &str,
        key: Option<&str>,
        value: Option<&str>,
        file_path: &str,
    ) {
        let ini = self
            .ini_files
            .entry(file_path.to_ascii_lowercase())
            .or_default();
        match (key, value) {
            (None, _) => ini.delete_section(section),
            (Some(k), None) => ini.delete_key(section, k),
            (Some(k), Some(v)) => ini.set(section, k, v),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threads_tls_fibers_and_fls() {
        let mut k32 = Kernel32Runtime::new();
        let main_tid = k32.get_current_thread_id();

        let slot = k32.tls_alloc();
        assert_ne!(slot, TLS_OUT_OF_INDEXES);
        k32.tls_set_value(slot, 0xCAFE_BABE).unwrap();
        assert_eq!(k32.tls_get_value(slot).unwrap(), 0xCAFE_BABE);

        let (th, tid2) = k32.create_thread(0x401000, 42, true);
        assert_eq!(k32.resume_thread(th).unwrap(), 1);
        k32.set_current_thread(tid2).unwrap();
        assert_eq!(k32.tls_get_value(slot).unwrap(), 0);
        k32.tls_set_value(slot, 0x1234).unwrap();

        // Fiber + FLS isolation across fibers.
        let fls = k32.fls_alloc(0);
        let f1 = k32.convert_thread_to_fiber(100).unwrap();
        k32.fls_set_value(fls, 777).unwrap();
        let f2 = k32.create_fiber(0x402000, 200);
        k32.switch_to_fiber(f2).unwrap();
        assert_eq!(k32.get_fiber_data(), Some(200));
        assert_eq!(k32.fls_get_value(fls).unwrap(), 0);
        k32.fls_set_value(fls, 888).unwrap();

        k32.switch_to_fiber(f1).unwrap();
        assert_eq!(k32.fls_get_value(fls).unwrap(), 777);
        k32.delete_fiber(f2).unwrap();
        k32.fls_free(fls).unwrap();

        k32.set_current_thread(main_tid).unwrap();
        assert_eq!(k32.tls_get_value(slot).unwrap(), 0xCAFE_BABE);
        k32.terminate_thread(th, 0).unwrap();
        assert_eq!(k32.wait_for_single_object(th, 0).unwrap(), WAIT_OBJECT_0);
        assert_eq!(k32.get_exit_code_thread(th).unwrap(), 0);
    }

    #[test]
    fn sync_event_mutex_semaphore_and_wait_multiple() {
        let mut k32 = Kernel32Runtime::new();

        // Auto-reset event consumes signal on wait.
        let auto_ev = k32.create_event(false, true, Some("AutoEv"));
        assert_eq!(k32.wait_for_single_object(auto_ev, 0).unwrap(), WAIT_OBJECT_0);
        assert_eq!(k32.wait_for_single_object(auto_ev, 0).unwrap(), WAIT_TIMEOUT);

        // Manual-reset event stays signaled until ResetEvent.
        let man_ev = k32.create_event(true, false, None);
        assert_eq!(k32.wait_for_single_object(man_ev, 0).unwrap(), WAIT_TIMEOUT);
        k32.set_event(man_ev).unwrap();
        assert_eq!(k32.wait_for_single_object(man_ev, 0).unwrap(), WAIT_OBJECT_0);
        assert_eq!(k32.wait_for_single_object(man_ev, 0).unwrap(), WAIT_OBJECT_0);
        k32.reset_event(man_ev).unwrap();
        assert_eq!(k32.wait_for_single_object(man_ev, 0).unwrap(), WAIT_TIMEOUT);

        // Recursive mutex + abandoned mutex on thread termination.
        let mtx = k32.create_mutex(true, Some("AppMutex"));
        assert_eq!(k32.wait_for_single_object(mtx, 0).unwrap(), WAIT_OBJECT_0);
        k32.release_mutex(mtx).unwrap();
        k32.release_mutex(mtx).unwrap();
        assert_eq!(k32.release_mutex(mtx), Err(WinError::ERROR_NOT_OWNER));

        // Semaphore count & max enforcement.
        let sem = k32.create_semaphore(1, 2, None).unwrap();
        assert_eq!(k32.wait_for_single_object(sem, 0).unwrap(), WAIT_OBJECT_0);
        assert_eq!(k32.wait_for_single_object(sem, 0).unwrap(), WAIT_TIMEOUT);
        assert_eq!(k32.release_semaphore(sem, 2).unwrap(), 0);
        assert_eq!(
            k32.release_semaphore(sem, 1),
            Err(WinError::ERROR_TOO_MANY_POSTS)
        );

        // WaitForMultipleObjects (wait_any vs wait_all).
        k32.set_event(man_ev).unwrap();
        let idx = k32
            .wait_for_multiple_objects(&[auto_ev, man_ev], false, 0)
            .unwrap();
        assert_eq!(idx, WAIT_OBJECT_0 + 1);
        assert_eq!(
            k32.wait_for_multiple_objects(&[auto_ev, man_ev], true, 0)
                .unwrap(),
            WAIT_TIMEOUT
        );
        k32.set_event(auto_ev).unwrap();
        assert_eq!(
            k32.wait_for_multiple_objects(&[auto_ev, man_ev], true, 0)
                .unwrap(),
            WAIT_OBJECT_0
        );
    }

    #[test]
    fn conhost_output_scrolling_and_line_input() {
        let mut con = ConHost::new(20, 3);
        con.set_text_attribute(0x1E);
        con.write_console("line0\nline1\nline2\nline3");
        // Scrolled once so line0 is gone.
        assert_eq!(con.read_line_text(0), "line1");
        assert_eq!(con.read_line_text(1), "line2");
        assert_eq!(con.read_line_text(2), "line3");
        assert_eq!(con.cell(0, 2).unwrap().attr, 0x1E);

        // Cooked line editing with backspace.
        con.push_input_text("abx\x08c\r");
        let line = con.read_console(64);
        assert_eq!(line, "abc\r\n");
    }

    #[test]
    fn environment_and_ini_profile() {
        let mut k32 = Kernel32Runtime::new();
        k32.set_environment_variable("APP_DIR", "C:\\Program Files\\Vibe");
        assert_eq!(
            k32.get_environment_variable("app_dir"),
            Some("C:\\Program Files\\Vibe")
        );
        assert_eq!(
            k32.expand_environment_strings("%SystemRoot%\\notepad.exe;%APP_DIR%"),
            "C:\\Windows\\notepad.exe;C:\\Program Files\\Vibe"
        );
        let block = k32.build_environment_block_utf16();
        assert_eq!(&block[block.len() - 2..], &[0, 0]);

        let ini_path = "C:\\Windows\\win.ini";
        k32.load_ini_content(
            ini_path,
            "[Desktop]\r\nWallpaper=bliss.bmp\r\nTile=1\r\n[Fonts]\r\nSize=0x10\r\n",
        );
        assert_eq!(
            k32.get_private_profile_string(Some("desktop"), Some("WALLPAPER"), "none", ini_path),
            "bliss.bmp"
        );
        assert_eq!(k32.get_private_profile_int("Fonts", "Size", 0, ini_path), 16);

        k32.write_private_profile_string("Desktop", Some("Wallpaper"), Some("vibe.bmp"), ini_path);
        assert_eq!(
            k32.get_private_profile_string(Some("Desktop"), Some("Wallpaper"), "", ini_path),
            "vibe.bmp"
        );
        k32.write_private_profile_string("Desktop", Some("Tile"), None, ini_path);
        assert_eq!(
            k32.get_private_profile_string(Some("Desktop"), Some("Tile"), "missing", ini_path),
            "missing"
        );
        assert!(k32.export_ini_content(ini_path).unwrap().contains("Wallpaper=vibe.bmp"));
    }
}
