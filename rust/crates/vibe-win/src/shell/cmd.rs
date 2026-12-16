//! Windows Command Processor (`cmd.exe`) with tokenizer, `%VAR%` and delayed `!VAR!`
//! expansion, pipes, redirection, built-in commands, and batch script execution engine.

use std::collections::HashMap;

use super::{FileAssocTable, ShellEra};

/// Directory entry returned by [`CmdVfs::read_dir`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmdFsEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
}

/// Virtual filesystem interface used by [`CmdProcessor`].
pub trait CmdVfs {
    fn exists(&self, path: &str) -> bool;
    fn is_dir(&self, path: &str) -> bool;
    fn read_text(&self, path: &str) -> Result<String, String>;
    fn write_text(&mut self, path: &str, content: &str, append: bool) -> Result<(), String>;
    fn read_dir(&self, path: &str) -> Result<Vec<CmdFsEntry>, String>;
    fn mkdir(&mut self, path: &str, recursive: bool) -> Result<(), String>;
    fn rmdir(&mut self, path: &str, recursive: bool) -> Result<(), String>;
    fn remove_file(&mut self, path: &str) -> Result<(), String>;
    fn copy_file(&mut self, src: &str, dst: &str) -> Result<(), String>;
    fn rename(&mut self, src: &str, dst: &str) -> Result<(), String>;
}

#[derive(Debug, Clone)]
enum MemNode {
    Dir,
    File(String),
}

/// Zero-dependency in-memory Windows-style virtual filesystem (case-insensitive paths).
#[derive(Debug, Clone)]
pub struct MemoryVfs {
    /// Keyed by uppercase normalized path (`C:\WINDOWS\SYSTEM32`), stores `(display_path, node)`.
    nodes: HashMap<String, (String, MemNode)>,
}

impl Default for MemoryVfs {
    fn default() -> Self {
        Self::new_seeded()
    }
}

impl MemoryVfs {
    pub fn new_empty() -> Self {
        let mut vfs = Self {
            nodes: HashMap::new(),
        };
        vfs.insert_dir(r"C:\");
        vfs
    }

    /// Create an in-memory VFS seeded with standard Windows system directories.
    pub fn new_seeded() -> Self {
        let mut vfs = Self::new_empty();
        for dir in [
            r"C:\Windows",
            r"C:\Windows\System32",
            r"C:\Users",
            r"C:\Users\Darcy Reed",
            r"C:\Temp",
        ] {
            let _ = vfs.mkdir(dir, true);
        }
        vfs
    }

    fn insert_dir(&mut self, path: &str) {
        let norm = normalize_win_path(path, r"C:\");
        let key = norm.to_ascii_uppercase();
        self.nodes.entry(key).or_insert((norm, MemNode::Dir));
    }

    fn parent_path(norm: &str) -> Option<String> {
        if norm.len() <= 3 && norm.ends_with('\\') {
            return None;
        }
        let trimmed = norm.trim_end_matches('\\');
        let idx = trimmed.rfind('\\')?;
        if idx <= 2 {
            Some(format!("{}\\", &trimmed[..idx]))
        } else {
            Some(trimmed[..idx].to_string())
        }
    }

    fn base_name(norm: &str) -> &str {
        let trimmed = norm.trim_end_matches('\\');
        match trimmed.rfind('\\') {
            Some(idx) => &trimmed[idx + 1..],
            None => trimmed,
        }
    }
}

impl CmdVfs for MemoryVfs {
    fn exists(&self, path: &str) -> bool {
        let key = normalize_win_path(path, r"C:\").to_ascii_uppercase();
        self.nodes.contains_key(&key)
    }

    fn is_dir(&self, path: &str) -> bool {
        let key = normalize_win_path(path, r"C:\").to_ascii_uppercase();
        matches!(self.nodes.get(&key), Some((_, MemNode::Dir)))
    }

    fn read_text(&self, path: &str) -> Result<String, String> {
        let key = normalize_win_path(path, r"C:\").to_ascii_uppercase();
        match self.nodes.get(&key) {
            Some((_, MemNode::File(s))) => Ok(s.clone()),
            Some((_, MemNode::Dir)) => Err(format!("Access is denied: {path}")),
            None => Err(format!("The system cannot find the file specified: {path}")),
        }
    }

    fn write_text(&mut self, path: &str, content: &str, append: bool) -> Result<(), String> {
        let norm = normalize_win_path(path, r"C:\");
        if let Some(parent) = Self::parent_path(&norm) {
            if !self.is_dir(&parent) {
                self.mkdir(&parent, true)?;
            }
        }
        let key = norm.to_ascii_uppercase();
        if append {
            if let Some((_, MemNode::File(existing))) = self.nodes.get_mut(&key) {
                existing.push_str(content);
                return Ok(());
            }
        }
        self.nodes
            .insert(key, (norm, MemNode::File(content.to_string())));
        Ok(())
    }

    fn read_dir(&self, path: &str) -> Result<Vec<CmdFsEntry>, String> {
        let norm = normalize_win_path(path, r"C:\");
        let dir_key = norm.to_ascii_uppercase();
        if !matches!(self.nodes.get(&dir_key), Some((_, MemNode::Dir))) {
            return Err(format!("The system cannot find the path specified: {path}"));
        }
        let prefix = if dir_key.ends_with('\\') {
            dir_key.clone()
        } else {
            format!("{dir_key}\\")
        };

        let mut entries = Vec::new();
        for (k, (display, node)) in &self.nodes {
            if k == &dir_key {
                continue;
            }
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('\\') {
                    let name = Self::base_name(display).to_string();
                    let (is_dir, size) = match node {
                        MemNode::Dir => (true, 0),
                        MemNode::File(s) => (false, s.len() as u64),
                    };
                    entries.push(CmdFsEntry { name, is_dir, size });
                }
            }
        }
        entries.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
        Ok(entries)
    }

    fn mkdir(&mut self, path: &str, recursive: bool) -> Result<(), String> {
        let norm = normalize_win_path(path, r"C:\");
        let key = norm.to_ascii_uppercase();
        if self.nodes.contains_key(&key) {
            return Ok(());
        }
        if let Some(parent) = Self::parent_path(&norm) {
            if !self.is_dir(&parent) {
                if recursive {
                    self.mkdir(&parent, true)?;
                } else {
                    return Err(format!("The system cannot find the path specified: {parent}"));
                }
            }
        }
        self.nodes.insert(key, (norm, MemNode::Dir));
        Ok(())
    }

    fn rmdir(&mut self, path: &str, recursive: bool) -> Result<(), String> {
        let norm = normalize_win_path(path, r"C:\");
        let key = norm.to_ascii_uppercase();
        if !matches!(self.nodes.get(&key), Some((_, MemNode::Dir))) {
            return Err(format!("The system cannot find the file specified: {path}"));
        }
        let prefix = if key.ends_with('\\') {
            key.clone()
        } else {
            format!("{key}\\")
        };
        let children: Vec<String> = self
            .nodes
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        if !children.is_empty() && !recursive {
            return Err("The directory is not empty.".to_string());
        }
        for child in children {
            self.nodes.remove(&child);
        }
        self.nodes.remove(&key);
        Ok(())
    }

    fn remove_file(&mut self, path: &str) -> Result<(), String> {
        let key = normalize_win_path(path, r"C:\").to_ascii_uppercase();
        match self.nodes.get(&key) {
            Some((_, MemNode::File(_))) => {
                self.nodes.remove(&key);
                Ok(())
            }
            Some((_, MemNode::Dir)) => Err(format!("Access is denied: {path}")),
            None => Err(format!("Could Not Find {path}")),
        }
    }

    fn copy_file(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let data = self.read_text(src)?;
        let dst_norm = normalize_win_path(dst, r"C:\");
        let final_dst = if self.is_dir(&dst_norm) {
            let src_norm = normalize_win_path(src, r"C:\");
            let name = Self::base_name(&src_norm);
            normalize_win_path(name, &dst_norm)
        } else {
            dst_norm
        };
        self.write_text(&final_dst, &data, false)
    }

    fn rename(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let src_norm = normalize_win_path(src, r"C:\");
        let src_key = src_norm.to_ascii_uppercase();
        let (_, node) = self
            .nodes
            .remove(&src_key)
            .ok_or_else(|| format!("The system cannot find the file specified: {src}"))?;
        let dst_norm = if dst.contains('\\') || dst.contains('/') || dst.contains(':') {
            normalize_win_path(dst, r"C:\")
        } else if let Some(parent) = Self::parent_path(&src_norm) {
            normalize_win_path(dst, &parent)
        } else {
            normalize_win_path(dst, r"C:\")
        };
        let dst_key = dst_norm.to_ascii_uppercase();
        self.nodes.insert(dst_key, (dst_norm, node));
        Ok(())
    }
}

/// Configuration for [`CmdProcessor`].
#[derive(Debug, Clone)]
pub struct CmdConfig {
    pub era: ShellEra,
    pub computer_name: String,
    pub user_name: String,
    pub max_batch_steps: usize,
}

impl Default for CmdConfig {
    fn default() -> Self {
        Self {
            era: ShellEra::WinXp,
            computer_name: "DESKTOP-VIBEOS".to_string(),
            user_name: "Darcy Reed".to_string(),
            max_batch_steps: 20_000,
        }
    }
}

/// Execution output from `exec_line` or `run_batch`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CmdResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub cleared_screen: bool,
    pub exited: bool,
    pub launched: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
struct LocalScope {
    env: HashMap<String, (String, String)>,
    cwd: String,
    delayed_expansion: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChainOp {
    Always,
    And,
    Or,
}

#[derive(Debug, Clone)]
struct Redirection {
    stdout_path: Option<(String, bool)>,
    stderr_path: Option<(String, bool)>,
    stderr_to_stdout: bool,
    stdin_path: Option<String>,
}

/// Windows `cmd.exe` command processor.
pub struct CmdProcessor<F: CmdVfs = MemoryVfs> {
    pub vfs: F,
    pub config: CmdConfig,
    pub cwd: String,
    pub title: String,
    pub echo_on: bool,
    pub delayed_expansion: bool,
    pub errorlevel: i32,
    pub assoc: FileAssocTable,
    env: HashMap<String, (String, String)>,
    local_stack: Vec<LocalScope>,
    rng_state: u32,
}

impl Default for CmdProcessor<MemoryVfs> {
    fn default() -> Self {
        Self::new(MemoryVfs::new_seeded(), CmdConfig::default())
    }
}

impl<F: CmdVfs> CmdProcessor<F> {
    pub fn new(vfs: F, config: CmdConfig) -> Self {
        let mut env = HashMap::new();
        let defaults = [
            ("COMSPEC", r"C:\Windows\System32\cmd.exe"),
            ("OS", "Windows_NT"),
            ("PATH", r"C:\Windows\System32;C:\Windows"),
            ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
            ("PROMPT", "$P$G"),
            ("SYSTEMDRIVE", "C:"),
            ("SYSTEMROOT", r"C:\Windows"),
            ("TEMP", r"C:\Temp"),
            ("TMP", r"C:\Temp"),
            ("WINDIR", r"C:\Windows"),
            ("COMPUTERNAME", config.computer_name.as_str()),
            ("USERNAME", config.user_name.as_str()),
        ];
        for (k, v) in defaults {
            env.insert(k.to_ascii_uppercase(), (k.to_string(), v.to_string()));
        }

        Self {
            vfs,
            config,
            cwd: r"C:\Users\Darcy Reed".to_string(),
            title: "Command Prompt".to_string(),
            echo_on: true,
            delayed_expansion: false,
            errorlevel: 0,
            assoc: FileAssocTable::new_default(),
            env,
            local_stack: Vec::new(),
            rng_state: 0x5EED_1234,
        }
    }

    pub fn get_env(&self, name: &str) -> Option<String> {
        let upper = name.to_ascii_uppercase();
        match upper.as_str() {
            "CD" => Some(self.cwd.clone()),
            "ERRORLEVEL" => Some(self.errorlevel.to_string()),
            "DATE" => Some("Sat 12/12/2026".to_string()),
            "TIME" => Some("12:00:00.00".to_string()),
            "RANDOM" => Some(((self.rng_state >> 16) & 0x7FFF).to_string()),
            _ => self.env.get(&upper).map(|(_, v)| v.clone()),
        }
    }

    pub fn set_env(&mut self, name: &str, value: &str) {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return;
        }
        let upper = trimmed.to_ascii_uppercase();
        if value.is_empty() {
            self.env.remove(&upper);
        } else {
            self.env
                .insert(upper, (trimmed.to_string(), value.to_string()));
        }
    }

    fn next_random(&mut self) -> u32 {
        self.rng_state = self.rng_state.wrapping_mul(1103515245).wrapping_add(12345);
        (self.rng_state >> 16) & 0x7FFF
    }

    /// Expand `%VAR%`, `%VAR:old=new%`, `%VAR:~start,len%`, and batch args `%0`..`%9`, `%*`.
    pub fn expand_percent(&mut self, input: &str, batch_args: &[String]) -> String {
        let chars: Vec<char> = input.chars().collect();
        let mut out = String::with_capacity(input.len());
        let mut i = 0;
        while i < chars.len() {
            if chars[i] != '%' {
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1] == '%' {
                out.push('%');
                i += 2;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1] == '*' {
                if batch_args.len() > 1 {
                    out.push_str(&batch_args[1..].join(" "));
                }
                i += 2;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1].is_ascii_digit() {
                let idx = (chars[i + 1] as u8 - b'0') as usize;
                if let Some(arg) = batch_args.get(idx) {
                    out.push_str(arg);
                }
                i += 2;
                continue;
            }
            if let Some(end_rel) = chars[i + 1..].iter().position(|&c| c == '%') {
                let expr: String = chars[i + 1..i + 1 + end_rel].iter().collect();
                if let Some(val) = self.eval_var_expr(&expr) {
                    out.push_str(&val);
                } else if !batch_args.is_empty() {
                    // In batch files, undefined %VAR% expands to empty string.
                } else {
                    out.push('%');
                    out.push_str(&expr);
                    out.push('%');
                }
                i = i + 2 + end_rel;
                continue;
            }
            out.push('%');
            i += 1;
        }
        out
    }

    /// Expand delayed `!VAR!` expressions when `delayed_expansion` is enabled.
    pub fn expand_delayed(&mut self, input: &str) -> String {
        if !self.delayed_expansion || !input.contains('!') {
            return input.to_string();
        }
        let chars: Vec<char> = input.chars().collect();
        let mut out = String::with_capacity(input.len());
        let mut i = 0;
        while i < chars.len() {
            if chars[i] != '!' {
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if let Some(end_rel) = chars[i + 1..].iter().position(|&c| c == '!') {
                let expr: String = chars[i + 1..i + 1 + end_rel].iter().collect();
                if let Some(val) = self.eval_var_expr(&expr) {
                    out.push_str(&val);
                }
                i = i + 2 + end_rel;
                continue;
            }
            out.push('!');
            i += 1;
        }
        out
    }

    fn eval_var_expr(&mut self, expr: &str) -> Option<String> {
        if expr.eq_ignore_ascii_case("RANDOM") {
            return Some(self.next_random().to_string());
        }
        if let Some(colon) = expr.find(':') {
            let name = &expr[..colon];
            let modifier = &expr[colon + 1..];
            let val = self.get_env(name)?;
            if let Some(slice_spec) = modifier.strip_prefix('~') {
                return Some(apply_substring_slice(&val, slice_spec));
            }
            if let Some(eq) = modifier.find('=') {
                let from = &modifier[..eq];
                let to = &modifier[eq + 1..];
                if !from.is_empty() {
                    return Some(replace_ascii_case_insensitive(&val, from, to));
                }
            }
            return Some(val);
        }
        self.get_env(expr)
    }

    /// Execute a single command line (may contain chaining `&`, `&&`, `||`, pipes `|`, redirections).
    pub fn exec_line(&mut self, line: &str) -> CmdResult {
        let mut res = CmdResult::default();
        self.exec_line_with_args(line, &[], &mut res, None);
        res
    }

    /// Execute a multi-line Windows batch script with positional arguments.
    pub fn run_batch(&mut self, script: &str, args: &[&str]) -> CmdResult {
        let mut batch_args = Vec::with_capacity(args.len() + 1);
        batch_args.push("script.bat".to_string());
        for a in args {
            batch_args.push((*a).to_string());
        }
        let mut res = CmdResult::default();
        self.run_batch_lines(script, &batch_args, &mut res);
        res
    }

    fn run_batch_lines(&mut self, script: &str, batch_args: &[String], res: &mut CmdResult) {
        let lines: Vec<&str> = script.lines().collect();
        let mut labels: HashMap<String, usize> = HashMap::new();
        for (idx, raw) in lines.iter().enumerate() {
            let trimmed = raw.trim();
            if let Some(rest) = trimmed.strip_prefix(':') {
                if !rest.starts_with(':') {
                    if let Some(name) = rest.split_whitespace().next() {
                        labels
                            .entry(name.to_ascii_uppercase())
                            .or_insert(idx);
                    }
                }
            }
        }

        let mut pc: usize = 0;
        let mut steps: usize = 0;
        let mut call_stack: Vec<(usize, Vec<String>)> = Vec::new();
        let mut current_args = batch_args.to_vec();

        while pc < lines.len() && steps < self.config.max_batch_steps {
            steps += 1;
            let raw = lines[pc].trim();
            pc += 1;
            if raw.is_empty() || raw.starts_with(':') {
                continue;
            }

            let mut flow = BatchFlow::Continue;
            self.exec_line_with_args(raw, &current_args, res, Some(&mut flow));

            match flow {
                BatchFlow::Continue => {}
                BatchFlow::Exit { code, batch_only } => {
                    self.errorlevel = code;
                    res.exit_code = code;
                    if batch_only {
                        if let Some((ret_pc, prev_args)) = call_stack.pop() {
                            pc = ret_pc;
                            current_args = prev_args;
                            continue;
                        }
                        break;
                    } else {
                        res.exited = true;
                        break;
                    }
                }
                BatchFlow::Goto(label) => {
                    if label.eq_ignore_ascii_case("EOF") || label.eq_ignore_ascii_case(":EOF") {
                        if let Some((ret_pc, prev_args)) = call_stack.pop() {
                            pc = ret_pc;
                            current_args = prev_args;
                            continue;
                        }
                        break;
                    }
                    let key = label.trim_start_matches(':').to_ascii_uppercase();
                    if let Some(&target_pc) = labels.get(&key) {
                        pc = target_pc + 1;
                    } else {
                        res.stderr.push_str(&format!(
                            "The system cannot find the batch label specified - {label}\n"
                        ));
                        self.errorlevel = 1;
                        res.exit_code = 1;
                        break;
                    }
                }
                BatchFlow::CallLabel(label, sub_args) => {
                    let key = label.trim_start_matches(':').to_ascii_uppercase();
                    if let Some(&target_pc) = labels.get(&key) {
                        let mut next_args = Vec::with_capacity(sub_args.len() + 1);
                        next_args.push(label);
                        next_args.extend(sub_args);
                        call_stack.push((pc, current_args));
                        current_args = next_args;
                        pc = target_pc + 1;
                    } else {
                        res.stderr.push_str(&format!(
                            "The system cannot find the batch label specified - {label}\n"
                        ));
                        self.errorlevel = 1;
                        res.exit_code = 1;
                    }
                }
            }
        }
        res.exit_code = self.errorlevel;
    }

    fn exec_line_with_args(
        &mut self,
        raw_line: &str,
        batch_args: &[String],
        res: &mut CmdResult,
        mut flow: Option<&mut BatchFlow>,
    ) {
        let mut line = raw_line.trim();
        if line.is_empty() {
            return;
        }
        if let Some(stripped) = line.strip_prefix('@') {
            line = stripped.trim_start();
        }
        if line.is_empty() || line.starts_with("::") {
            return;
        }

        let expanded = self.expand_percent(line, batch_args);
        let segments = split_chain(&expanded);
        for (op, seg) in segments {
            match op {
                ChainOp::Always => {}
                ChainOp::And => {
                    if self.errorlevel != 0 {
                        continue;
                    }
                }
                ChainOp::Or => {
                    if self.errorlevel == 0 {
                        continue;
                    }
                }
            }
            let flow_ref = flow.as_deref_mut();
            self.exec_pipeline(&seg, batch_args, res, flow_ref);
            if res.exited {
                break;
            }
            if let Some(f) = flow.as_deref() {
                if !matches!(f, BatchFlow::Continue) {
                    break;
                }
            }
        }
        res.exit_code = self.errorlevel;
    }

    fn exec_pipeline(
        &mut self,
        segment: &str,
        batch_args: &[String],
        res: &mut CmdResult,
        mut flow: Option<&mut BatchFlow>,
    ) {
        let stages = split_pipes(segment);
        if stages.len() <= 1 {
            let delayed = self.expand_delayed(segment);
            self.exec_single(&delayed, None, batch_args, res, flow);
            return;
        }

        let mut pipe_in: Option<String> = None;
        for (idx, stage) in stages.iter().enumerate() {
            let is_last = idx + 1 == stages.len();
            let delayed = self.expand_delayed(stage);
            if is_last {
                self.exec_single(&delayed, pipe_in.as_deref(), batch_args, res, flow.as_deref_mut());
            } else {
                let mut stage_res = CmdResult::default();
                self.exec_single(&delayed, pipe_in.as_deref(), batch_args, &mut stage_res, None);
                res.stderr.push_str(&stage_res.stderr);
                pipe_in = Some(stage_res.stdout);
            }
        }
    }

    fn exec_single(
        &mut self,
        command_str: &str,
        piped_stdin: Option<&str>,
        batch_args: &[String],
        res: &mut CmdResult,
        flow: Option<&mut BatchFlow>,
    ) {
        let trimmed = command_str.trim();
        if trimmed.is_empty() {
            return;
        }
        let upper_head = trimmed
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_ascii_uppercase();

        // Control-flow statements (`IF`, `FOR`) parse their own body before redirection splitting.
        if upper_head == "IF" {
            self.exec_if(trimmed, batch_args, res, flow);
            return;
        }
        if upper_head == "FOR" {
            self.exec_for(trimmed, batch_args, res, flow);
            return;
        }
        if upper_head == "REM" {
            return;
        }

        let (clean_cmd, redir) = parse_redirections(trimmed);
        let mut stdin_data = piped_stdin.map(|s| s.to_string());
        if let Some(ref in_path) = redir.stdin_path {
            let full = normalize_win_path(in_path, &self.cwd);
            match self.vfs.read_text(&full) {
                Ok(text) => stdin_data = Some(text),
                Err(err) => {
                    res.stderr.push_str(&format!("{err}\n"));
                    self.errorlevel = 1;
                    return;
                }
            }
        }

        let mut local_out = String::new();
        let mut local_err = String::new();
        self.dispatch_builtin(
            &clean_cmd,
            stdin_data.as_deref(),
            batch_args,
            &mut local_out,
            &mut local_err,
            res,
            flow,
        );

        if redir.stderr_to_stdout {
            local_out.push_str(&local_err);
            local_err.clear();
        }

        if let Some((ref path, append)) = redir.stdout_path {
            let full = normalize_win_path(path, &self.cwd);
            if let Err(err) = self.vfs.write_text(&full, &local_out, append) {
                res.stderr.push_str(&format!("{err}\n"));
                self.errorlevel = 1;
            }
        } else {
            res.stdout.push_str(&local_out);
        }

        if let Some((ref path, append)) = redir.stderr_path {
            let full = normalize_win_path(path, &self.cwd);
            if let Err(err) = self.vfs.write_text(&full, &local_err, append) {
                res.stderr.push_str(&format!("{err}\n"));
                self.errorlevel = 1;
            }
        } else {
            res.stderr.push_str(&local_err);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn dispatch_builtin(
        &mut self,
        clean_cmd: &str,
        stdin_data: Option<&str>,
        batch_args: &[String],
        out: &mut String,
        err: &mut String,
        res: &mut CmdResult,
        flow: Option<&mut BatchFlow>,
    ) {
        let trimmed = clean_cmd.trim();
        if trimmed.is_empty() {
            return;
        }

        // Drive-letter switch like `D:`
        if trimmed.len() == 2 && trimmed.as_bytes()[0].is_ascii_alphabetic() && trimmed.ends_with(':') {
            let drive = trimmed.to_ascii_uppercase();
            self.cwd = format!("{drive}\\");
            self.errorlevel = 0;
            return;
        }

        // Handle `ECHO.` / `ECHO:` / `ECHO ` preserving exact spacing.
        let lower_prefix = trimmed.to_ascii_lowercase();
        if lower_prefix == "echo." || lower_prefix == "echo:" {
            out.push('\n');
            self.errorlevel = 0;
            return;
        }
        if let Some(rest) = strip_cmd_prefix(trimmed, "echo") {
            let r = rest.trim();
            if r.is_empty() {
                out.push_str(if self.echo_on {
                    "ECHO is on.\n"
                } else {
                    "ECHO is off.\n"
                });
            } else if r.eq_ignore_ascii_case("on") {
                self.echo_on = true;
            } else if r.eq_ignore_ascii_case("off") {
                self.echo_on = false;
            } else {
                let text = rest.strip_prefix(' ').unwrap_or(rest);
                out.push_str(text);
                out.push('\n');
            }
            self.errorlevel = 0;
            return;
        }

        let tokens = tokenize_args(trimmed);
        if tokens.is_empty() {
            return;
        }
        let cmd = tokens[0].to_ascii_uppercase();
        let args = &tokens[1..];

        match cmd.as_str() {
            "SET" => self.cmd_set(trimmed, out, err),
            "CD" | "CHDIR" => self.cmd_cd(args, out, err),
            "DIR" => self.cmd_dir(args, out, err),
            "TYPE" => self.cmd_type(args, out, err),
            "COPY" => self.cmd_copy(args, out, err),
            "DEL" | "ERASE" => self.cmd_del(args, err),
            "MD" | "MKDIR" => self.cmd_mkdir(args, err),
            "RD" | "RMDIR" => self.cmd_rmdir(args, err),
            "REN" | "RENAME" => self.cmd_ren(args, err),
            "CLS" => {
                res.cleared_screen = true;
                self.errorlevel = 0;
            }
            "VER" => {
                out.push_str(&format!(
                    "\nMicrosoft {} [Version {}]\n",
                    self.config.era.display_name(),
                    self.config.era.os_version()
                ));
                self.errorlevel = 0;
            }
            "PATH" => {
                if let Some(rest) = strip_cmd_prefix(trimmed, "path") {
                    let r = rest.trim();
                    if r.is_empty() {
                        let p = self.get_env("PATH").unwrap_or_default();
                        out.push_str(&format!("PATH={p}\n"));
                    } else if r == ";" {
                        self.set_env("PATH", "");
                    } else {
                        self.set_env("PATH", r.trim_start_matches('='));
                    }
                }
                self.errorlevel = 0;
            }
            "TITLE" => {
                if let Some(rest) = strip_cmd_prefix(trimmed, "title") {
                    self.title = rest.trim().to_string();
                }
                self.errorlevel = 0;
            }
            "ASSOC" => self.cmd_assoc(trimmed, out, err),
            "SETLOCAL" => {
                self.local_stack.push(LocalScope {
                    env: self.env.clone(),
                    cwd: self.cwd.clone(),
                    delayed_expansion: self.delayed_expansion,
                });
                for arg in args {
                    if arg.eq_ignore_ascii_case("EnableDelayedExpansion") {
                        self.delayed_expansion = true;
                    } else if arg.eq_ignore_ascii_case("DisableDelayedExpansion") {
                        self.delayed_expansion = false;
                    }
                }
                self.errorlevel = 0;
            }
            "ENDLOCAL" => {
                if let Some(scope) = self.local_stack.pop() {
                    self.env = scope.env;
                    self.cwd = scope.cwd;
                    self.delayed_expansion = scope.delayed_expansion;
                }
                self.errorlevel = 0;
            }
            "GOTO" => {
                if let Some(label) = args.first() {
                    if let Some(f) = flow {
                        *f = BatchFlow::Goto(label.clone());
                    }
                    self.errorlevel = 0;
                } else {
                    err.push_str("The syntax of the command is incorrect.\n");
                    self.errorlevel = 1;
                }
            }
            "CALL" => {
                if let Some(target) = args.first() {
                    if target.starts_with(':') {
                        if let Some(f) = flow {
                            *f = BatchFlow::CallLabel(target.clone(), args[1..].to_vec());
                        }
                        self.errorlevel = 0;
                    } else {
                        let full = normalize_win_path(target, &self.cwd);
                        if let Ok(script) = self.vfs.read_text(&full) {
                            let mut sub_args = vec![target.clone()];
                            sub_args.extend(args[1..].iter().cloned());
                            self.run_batch_lines(&script, &sub_args, res);
                        } else {
                            let rest = args.join(" ");
                            self.exec_line_with_args(&rest, batch_args, res, None);
                        }
                    }
                }
            }
            "EXIT" => {
                let mut batch_only = false;
                let mut code = self.errorlevel;
                for arg in args {
                    if arg.eq_ignore_ascii_case("/B") {
                        batch_only = true;
                    } else if let Ok(n) = arg.parse::<i32>() {
                        code = n;
                    }
                }
                self.errorlevel = code;
                if let Some(f) = flow {
                    *f = BatchFlow::Exit { code, batch_only };
                } else if !batch_only {
                    res.exited = true;
                }
            }
            "START" => {
                let mut idx = 0;
                // Skip optional title in quotes or /B /WAIT flags.
                while idx < args.len() && args[idx].starts_with('/') {
                    idx += 1;
                }
                if idx < args.len() {
                    let target = args[idx].clone();
                    let launch_args = args[idx + 1..].join(" ");
                    res.launched.push((target, launch_args));
                }
                self.errorlevel = 0;
            }
            "FINDSTR" | "FIND" => {
                let needle = args
                    .iter()
                    .find(|a| !a.starts_with('/'))
                    .map(|s| s.as_str())
                    .unwrap_or("");
                let case_insensitive = args.iter().any(|a| a.eq_ignore_ascii_case("/I"));
                let text = stdin_data.unwrap_or("");
                let mut matched = false;
                for line in text.lines() {
                    let hit = if case_insensitive {
                        line.to_ascii_lowercase()
                            .contains(&needle.to_ascii_lowercase())
                    } else {
                        line.contains(needle)
                    };
                    if hit {
                        out.push_str(line);
                        out.push('\n');
                        matched = true;
                    }
                }
                self.errorlevel = if matched { 0 } else { 1 };
            }
            _ => {
                // Try executing a `.bat` / `.cmd` file from VFS.
                let candidate = normalize_win_path(&tokens[0], &self.cwd);
                let batch_path = if self.vfs.exists(&candidate) && !self.vfs.is_dir(&candidate) {
                    Some(candidate)
                } else {
                    let bat = format!("{candidate}.bat");
                    let cmd_ext = format!("{candidate}.cmd");
                    if self.vfs.exists(&bat) {
                        Some(bat)
                    } else if self.vfs.exists(&cmd_ext) {
                        Some(cmd_ext)
                    } else {
                        None
                    }
                };
                if let Some(bp) = batch_path {
                    if let Ok(script) = self.vfs.read_text(&bp) {
                        let mut sub_args = vec![bp];
                        sub_args.extend(args.iter().cloned());
                        self.run_batch_lines(&script, &sub_args, res);
                        return;
                    }
                }
                err.push_str(&format!(
                    "'{}' is not recognized as an internal or external command,\noperable program or batch file.\n",
                    tokens[0]
                ));
                self.errorlevel = 9009;
            }
        }
    }

    fn cmd_set(&mut self, full_cmd: &str, out: &mut String, err: &mut String) {
        let rest = strip_cmd_prefix(full_cmd, "set").unwrap_or("").trim();
        if rest.is_empty() {
            let mut vars: Vec<(&String, &String)> =
                self.env.values().map(|(k, v)| (k, v)).collect();
            vars.sort_by(|a, b| a.0.to_ascii_uppercase().cmp(&b.0.to_ascii_uppercase()));
            for (k, v) in vars {
                out.push_str(&format!("{k}={v}\n"));
            }
            self.errorlevel = 0;
            return;
        }
        if rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/A") {
            let expr = rest[2..].trim().trim_matches('"');
            match self.eval_set_a(expr) {
                Ok(_) => self.errorlevel = 0,
                Err(e) => {
                    err.push_str(&format!("{e}\n"));
                    self.errorlevel = 1;
                }
            }
            return;
        }
        let unquoted = if rest.starts_with('"') && rest.ends_with('"') && rest.len() >= 2 {
            &rest[1..rest.len() - 1]
        } else {
            rest
        };
        if let Some(eq) = unquoted.find('=') {
            let name = &unquoted[..eq];
            let val = &unquoted[eq + 1..];
            self.set_env(name, val);
            self.errorlevel = 0;
        } else {
            let prefix = unquoted.to_ascii_uppercase();
            let mut found = false;
            let mut vars: Vec<(&String, &String)> =
                self.env.values().map(|(k, v)| (k, v)).collect();
            vars.sort_by(|a, b| a.0.to_ascii_uppercase().cmp(&b.0.to_ascii_uppercase()));
            for (k, v) in vars {
                if k.to_ascii_uppercase().starts_with(&prefix) {
                    out.push_str(&format!("{k}={v}\n"));
                    found = true;
                }
            }
            if !found {
                err.push_str(&format!("Environment variable {unquoted} not defined\n"));
                self.errorlevel = 1;
            } else {
                self.errorlevel = 0;
            }
        }
    }

    fn eval_set_a(&mut self, expr: &str) -> Result<i64, String> {
        let mut last = 0i64;
        for part in expr.split(',') {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            if let Some((lhs, op, rhs)) = split_assignment(p) {
                let rhs_val = self.eval_arith(rhs)?;
                let cur = self
                    .get_env(lhs)
                    .and_then(|v| v.trim().parse::<i64>().ok())
                    .unwrap_or(0);
                let next = match op {
                    "=" => rhs_val,
                    "+=" => cur.wrapping_add(rhs_val),
                    "-=" => cur.wrapping_sub(rhs_val),
                    "*=" => cur.wrapping_mul(rhs_val),
                    "/=" => {
                        if rhs_val == 0 {
                            return Err("Divide by zero error.".to_string());
                        }
                        cur / rhs_val
                    }
                    "%=" => {
                        if rhs_val == 0 {
                            return Err("Divide by zero error.".to_string());
                        }
                        cur % rhs_val
                    }
                    _ => rhs_val,
                };
                self.set_env(lhs, &next.to_string());
                last = next;
            } else {
                last = self.eval_arith(p)?;
            }
        }
        Ok(last)
    }

    fn eval_arith(&self, input: &str) -> Result<i64, String> {
        let tokens = tokenize_arith(input)?;
        let mut pos = 0;
        let val = self.parse_add_sub(&tokens, &mut pos)?;
        Ok(val)
    }

    fn parse_add_sub(&self, tokens: &[ArithTok], pos: &mut usize) -> Result<i64, String> {
        let mut left = self.parse_mul_div(tokens, pos)?;
        while let Some(tok) = tokens.get(*pos) {
            match tok {
                ArithTok::Plus => {
                    *pos += 1;
                    left = left.wrapping_add(self.parse_mul_div(tokens, pos)?);
                }
                ArithTok::Minus => {
                    *pos += 1;
                    left = left.wrapping_sub(self.parse_mul_div(tokens, pos)?);
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_mul_div(&self, tokens: &[ArithTok], pos: &mut usize) -> Result<i64, String> {
        let mut left = self.parse_unary(tokens, pos)?;
        while let Some(tok) = tokens.get(*pos) {
            match tok {
                ArithTok::Star => {
                    *pos += 1;
                    left = left.wrapping_mul(self.parse_unary(tokens, pos)?);
                }
                ArithTok::Slash => {
                    *pos += 1;
                    let r = self.parse_unary(tokens, pos)?;
                    if r == 0 {
                        return Err("Divide by zero error.".to_string());
                    }
                    left /= r;
                }
                ArithTok::Percent => {
                    *pos += 1;
                    let r = self.parse_unary(tokens, pos)?;
                    if r == 0 {
                        return Err("Divide by zero error.".to_string());
                    }
                    left %= r;
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_unary(&self, tokens: &[ArithTok], pos: &mut usize) -> Result<i64, String> {
        match tokens.get(*pos) {
            Some(ArithTok::Minus) => {
                *pos += 1;
                Ok(-self.parse_unary(tokens, pos)?)
            }
            Some(ArithTok::Plus) => {
                *pos += 1;
                self.parse_unary(tokens, pos)
            }
            Some(ArithTok::LParen) => {
                *pos += 1;
                let v = self.parse_add_sub(tokens, pos)?;
                if matches!(tokens.get(*pos), Some(ArithTok::RParen)) {
                    *pos += 1;
                }
                Ok(v)
            }
            Some(ArithTok::Num(n)) => {
                *pos += 1;
                Ok(*n)
            }
            Some(ArithTok::Ident(name)) => {
                *pos += 1;
                Ok(self
                    .get_env(name)
                    .and_then(|v| v.trim().parse::<i64>().ok())
                    .unwrap_or(0))
            }
            _ => Err("Missing operand.".to_string()),
        }
    }

    fn cmd_cd(&mut self, args: &[String], out: &mut String, err: &mut String) {
        let filtered: Vec<&str> = args
            .iter()
            .filter(|a| !a.eq_ignore_ascii_case("/D"))
            .map(|s| s.as_str())
            .collect();
        if filtered.is_empty() {
            out.push_str(&format!("{}\n", self.cwd));
            self.errorlevel = 0;
            return;
        }
        let target = normalize_win_path(filtered[0], &self.cwd);
        if self.vfs.is_dir(&target) {
            self.cwd = target;
            self.errorlevel = 0;
        } else {
            err.push_str(&format!(
                "The system cannot find the path specified: {}\n",
                filtered[0]
            ));
            self.errorlevel = 1;
        }
    }

    fn cmd_dir(&mut self, args: &[String], out: &mut String, err: &mut String) {
        let mut bare = false;
        let mut target_arg: Option<&str> = None;
        for a in args {
            if a.eq_ignore_ascii_case("/B") {
                bare = true;
            } else if !a.starts_with('/') && target_arg.is_none() {
                target_arg = Some(a.as_str());
            }
        }

        let (dir_path, pattern) = match target_arg {
            None => (self.cwd.clone(), None),
            Some(t) if t.contains('*') || t.contains('?') => {
                let norm = normalize_win_path(t, &self.cwd);
                let idx = norm.rfind('\\').unwrap_or(2);
                let dir = if idx <= 2 {
                    format!("{}\\", &norm[..idx])
                } else {
                    norm[..idx].to_string()
                };
                let pat = norm[idx + 1..].to_string();
                (dir, Some(pat))
            }
            Some(t) => (normalize_win_path(t, &self.cwd), None),
        };

        let entries = match self.vfs.read_dir(&dir_path) {
            Ok(e) => e,
            Err(e) => {
                err.push_str(&format!("{e}\n"));
                self.errorlevel = 1;
                return;
            }
        };

        let filtered: Vec<&CmdFsEntry> = entries
            .iter()
            .filter(|e| match pattern.as_deref() {
                Some(p) => wildcard_match(p, &e.name),
                None => true,
            })
            .collect();

        if bare {
            for e in &filtered {
                out.push_str(&format!("{}\n", e.name));
            }
        } else {
            out.push_str(&format!(" Directory of {dir_path}\n\n"));
            let mut file_count = 0usize;
            let mut dir_count = 0usize;
            let mut total_bytes = 0u64;
            for e in &filtered {
                if e.is_dir {
                    dir_count += 1;
                    out.push_str(&format!("12/12/2026  12:00 PM    <DIR>          {}\n", e.name));
                } else {
                    file_count += 1;
                    total_bytes += e.size;
                    out.push_str(&format!(
                        "12/12/2026  12:00 PM    {:>14} {}\n",
                        e.size, e.name
                    ));
                }
            }
            out.push_str(&format!(
                "               {file_count} File(s) {total_bytes} bytes\n               {dir_count} Dir(s)\n"
            ));
        }
        self.errorlevel = 0;
    }

    fn cmd_type(&mut self, args: &[String], out: &mut String, err: &mut String) {
        if args.is_empty() {
            err.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let mut ok = true;
        for a in args {
            let full = normalize_win_path(a, &self.cwd);
            match self.vfs.read_text(&full) {
                Ok(text) => out.push_str(&text),
                Err(e) => {
                    err.push_str(&format!("{e}\n"));
                    ok = false;
                }
            }
        }
        self.errorlevel = if ok { 0 } else { 1 };
    }

    fn cmd_copy(&mut self, args: &[String], out: &mut String, err: &mut String) {
        let paths: Vec<&str> = args
            .iter()
            .filter(|a| !a.starts_with('/'))
            .map(|s| s.as_str())
            .collect();
        if paths.len() < 2 {
            err.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let src = normalize_win_path(paths[0], &self.cwd);
        let dst = normalize_win_path(paths[1], &self.cwd);
        match self.vfs.copy_file(&src, &dst) {
            Ok(()) => {
                out.push_str("        1 file(s) copied.\n");
                self.errorlevel = 0;
            }
            Err(e) => {
                err.push_str(&format!("{e}\n"));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_del(&mut self, args: &[String], err: &mut String) {
        let paths: Vec<&str> = args
            .iter()
            .filter(|a| !a.starts_with('/'))
            .map(|s| s.as_str())
            .collect();
        if paths.is_empty() {
            err.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let mut ok = true;
        for p in paths {
            let full = normalize_win_path(p, &self.cwd);
            if p.contains('*') || p.contains('?') {
                let idx = full.rfind('\\').unwrap_or(2);
                let dir = if idx <= 2 {
                    format!("{}\\", &full[..idx])
                } else {
                    full[..idx].to_string()
                };
                let pat = &full[idx + 1..];
                if let Ok(entries) = self.vfs.read_dir(&dir) {
                    for e in entries {
                        if !e.is_dir && wildcard_match(pat, &e.name) {
                            let target = normalize_win_path(&e.name, &dir);
                            let _ = self.vfs.remove_file(&target);
                        }
                    }
                }
            } else if let Err(e) = self.vfs.remove_file(&full) {
                err.push_str(&format!("{e}\n"));
                ok = false;
            }
        }
        self.errorlevel = if ok { 0 } else { 1 };
    }

    fn cmd_mkdir(&mut self, args: &[String], err: &mut String) {
        if args.is_empty() {
            err.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        for a in args {
            let full = normalize_win_path(a, &self.cwd);
            if let Err(e) = self.vfs.mkdir(&full, true) {
                err.push_str(&format!("{e}\n"));
                self.errorlevel = 1;
                return;
            }
        }
        self.errorlevel = 0;
    }

    fn cmd_rmdir(&mut self, args: &[String], err: &mut String) {
        let recursive = args.iter().any(|a| a.eq_ignore_ascii_case("/S"));
        let paths: Vec<&str> = args
            .iter()
            .filter(|a| !a.starts_with('/'))
            .map(|s| s.as_str())
            .collect();
        if paths.is_empty() {
            err.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        for p in paths {
            let full = normalize_win_path(p, &self.cwd);
            if let Err(e) = self.vfs.rmdir(&full, recursive) {
                err.push_str(&format!("{e}\n"));
                self.errorlevel = 1;
                return;
            }
        }
        self.errorlevel = 0;
    }

    fn cmd_ren(&mut self, args: &[String], err: &mut String) {
        if args.len() < 2 {
            err.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let src = normalize_win_path(&args[0], &self.cwd);
        if let Err(e) = self.vfs.rename(&src, &args[1]) {
            err.push_str(&format!("{e}\n"));
            self.errorlevel = 1;
        } else {
            self.errorlevel = 0;
        }
    }

    fn cmd_assoc(&mut self, full_cmd: &str, out: &mut String, err: &mut String) {
        let rest = strip_cmd_prefix(full_cmd, "assoc").unwrap_or("").trim();
        if rest.is_empty() {
            for entry in self.assoc.list_sorted() {
                out.push_str(&format!("{}={}\n", entry.extension, entry.prog_id));
            }
            self.errorlevel = 0;
            return;
        }
        if let Some(eq) = rest.find('=') {
            let ext = rest[..eq].trim();
            let prog = rest[eq + 1..].trim();
            if prog.is_empty() {
                self.assoc.unregister(ext);
            } else {
                self.assoc.set_prog_id(ext, prog);
                out.push_str(&format!("{}={}\n", FileAssocTable::normalize_ext(ext), prog));
            }
            self.errorlevel = 0;
        } else if let Some(line) = self.assoc.format_assoc_line(rest) {
            out.push_str(&format!("{line}\n"));
            self.errorlevel = 0;
        } else {
            err.push_str(&format!("File association not found for extension {rest}\n"));
            self.errorlevel = 1;
        }
    }

    fn exec_if(
        &mut self,
        trimmed: &str,
        batch_args: &[String],
        res: &mut CmdResult,
        flow: Option<&mut BatchFlow>,
    ) {
        let mut rest = trimmed[2..].trim_start();
        let mut case_insensitive = false;
        if rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/I") && rest[2..].starts_with(char::is_whitespace) {
            case_insensitive = true;
            rest = rest[2..].trim_start();
        }
        let mut negate = false;
        if rest.len() >= 3 && rest[..3].eq_ignore_ascii_case("NOT") && rest[3..].starts_with(char::is_whitespace) {
            negate = true;
            rest = rest[3..].trim_start();
        }

        let (cond, body) = if let Some(after) = strip_cmd_prefix(rest, "exist") {
            let (path_tok, remainder) = take_first_token(after.trim_start());
            let full = normalize_win_path(&path_tok, &self.cwd);
            (self.vfs.exists(&full), remainder)
        } else if let Some(after) = strip_cmd_prefix(rest, "errorlevel") {
            let (num_tok, remainder) = take_first_token(after.trim_start());
            let threshold = num_tok.parse::<i32>().unwrap_or(0);
            (self.errorlevel >= threshold, remainder)
        } else if let Some(after) = strip_cmd_prefix(rest, "defined") {
            let (var_tok, remainder) = take_first_token(after.trim_start());
            (self.get_env(&var_tok).is_some(), remainder)
        } else {
            // Comparison: `lhs==rhs body` or `lhs OP rhs body` (EQU/NEQ/LSS/LEQ/GTR/GEQ).
            let (lhs, after_lhs) = take_first_token_stop_eq(rest);
            if let Some(after_eq) = after_lhs.trim_start().strip_prefix("==") {
                let (rhs, remainder) = take_first_token(after_eq.trim_start());
                let eq = if case_insensitive {
                    lhs.eq_ignore_ascii_case(&rhs)
                } else {
                    lhs == rhs
                };
                (eq, remainder)
            } else {
                let (op, after_op) = take_first_token(after_lhs.trim_start());
                let (rhs, remainder) = take_first_token(after_op.trim_start());
                let cmp_res = compare_cmd_values(&lhs, &rhs, &op, case_insensitive);
                (cmp_res, remainder)
            }
        };

        let truth = if negate { !cond } else { cond };
        if truth {
            let body_clean = body.trim().trim_start_matches('(').trim_end_matches(')').trim();
            self.exec_line_with_args(body_clean, batch_args, res, flow);
        }
    }

    fn exec_for(
        &mut self,
        trimmed: &str,
        batch_args: &[String],
        res: &mut CmdResult,
        mut flow: Option<&mut BatchFlow>,
    ) {
        let mut rest = trimmed[3..].trim_start();
        let mut numeric_loop = false;
        if rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/L") && rest[2..].starts_with(char::is_whitespace) {
            numeric_loop = true;
            rest = rest[2..].trim_start();
        }

        let (var_tok, after_var) = take_first_token(rest);
        let var_name = var_tok.trim_start_matches('%');
        if var_name.len() != 1 {
            res.stderr.push_str("FOR variable must be a single character.\n");
            self.errorlevel = 1;
            return;
        }
        let after_in = match strip_cmd_prefix(after_var.trim_start(), "in") {
            Some(s) => s.trim_start(),
            None => {
                res.stderr.push_str("IN was expected in FOR statement.\n");
                self.errorlevel = 1;
                return;
            }
        };

        let Some(open) = after_in.find('(') else {
            return;
        };
        let Some(close_rel) = after_in[open + 1..].find(')') else {
            return;
        };
        let set_spec = &after_in[open + 1..open + 1 + close_rel];
        let after_set = after_in[open + 2 + close_rel..].trim_start();
        let body = match strip_cmd_prefix(after_set, "do") {
            Some(s) => s.trim().trim_start_matches('(').trim_end_matches(')').trim(),
            None => return,
        };

        let values: Vec<String> = if numeric_loop {
            let nums: Vec<i64> = set_spec
                .split([',', ' '])
                .filter(|s| !s.is_empty())
                .filter_map(|s| s.parse::<i64>().ok())
                .collect();
            if nums.len() < 3 || nums[1] == 0 {
                Vec::new()
            } else {
                let (mut cur, step, end) = (nums[0], nums[1], nums[2]);
                let mut out = Vec::new();
                while (step > 0 && cur <= end) || (step < 0 && cur >= end) {
                    out.push(cur.to_string());
                    cur += step;
                    if out.len() > 10_000 {
                        break;
                    }
                }
                out
            }
        } else {
            set_spec
                .split([',', ' ', ';'])
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .collect()
        };

        let single_pat = format!("%{var_name}");
        let double_pat = format!("%%{var_name}");
        for val in values {
            let inst = body
                .replace(&double_pat, &val)
                .replace(&single_pat, &val);
            self.exec_line_with_args(&inst, batch_args, res, flow.as_deref_mut());
            if res.exited {
                break;
            }
            if let Some(f) = flow.as_deref() {
                if !matches!(f, BatchFlow::Continue) {
                    break;
                }
            }
        }
    }
}

#[derive(Debug, Clone)]
enum BatchFlow {
    Continue,
    Goto(String),
    CallLabel(String, Vec<String>),
    Exit { code: i32, batch_only: bool },
}

#[derive(Debug, Clone)]
enum ArithTok {
    Num(i64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    LParen,
    RParen,
}

fn tokenize_arith(input: &str) -> Result<Vec<ArithTok>, String> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit() {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric()) {
                i += 1;
            }
            let s: String = chars[start..i].iter().collect();
            let n = if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
                i64::from_str_radix(hex, 16).map_err(|_| format!("Invalid number: {s}"))?
            } else {
                s.parse::<i64>().map_err(|_| format!("Invalid number: {s}"))?
            };
            out.push(ArithTok::Num(n));
            continue;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let s: String = chars[start..i].iter().collect();
            out.push(ArithTok::Ident(s));
            continue;
        }
        match c {
            '+' => out.push(ArithTok::Plus),
            '-' => out.push(ArithTok::Minus),
            '*' => out.push(ArithTok::Star),
            '/' => out.push(ArithTok::Slash),
            '%' => out.push(ArithTok::Percent),
            '(' => out.push(ArithTok::LParen),
            ')' => out.push(ArithTok::RParen),
            _ => return Err(format!("Invalid operator: {c}")),
        }
        i += 1;
    }
    Ok(out)
}

fn split_assignment(s: &str) -> Option<(&str, &str, &str)> {
    for op in ["+=", "-=", "*=", "/=", "%=", "="] {
        if let Some(idx) = s.find(op) {
            let lhs = s[..idx].trim();
            let rhs = s[idx + op.len()..].trim();
            if !lhs.is_empty() && lhs.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Some((lhs, op, rhs));
            }
        }
    }
    None
}

/// Normalize a Windows path relative to `cwd` (resolves `/`, `.`, `..`, and drive letters).
pub fn normalize_win_path(path: &str, cwd: &str) -> String {
    let raw = path.trim().trim_matches('"').replace('/', "\\");
    if raw.is_empty() {
        return cwd.to_string();
    }

    let (drive, rest) = if raw.len() >= 2 && raw.as_bytes()[1] == b':' {
        let d = raw.as_bytes()[0].to_ascii_uppercase() as char;
        (d, &raw[2..])
    } else {
        let d = cwd.as_bytes().first().copied().unwrap_or(b'C').to_ascii_uppercase() as char;
        if raw.starts_with('\\') {
            (d, raw.as_str())
        } else {
            let combined = if cwd.ends_with('\\') {
                format!("{cwd}{raw}")
            } else {
                format!("{cwd}\\{raw}")
            };
            return normalize_win_path(&combined, cwd);
        }
    };

    let mut parts: Vec<&str> = Vec::new();
    for seg in rest.split('\\') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        format!("{drive}:\\")
    } else {
        format!("{drive}:\\{}", parts.join("\\"))
    }
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_p: Option<usize> = None;
    let mut star_t: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn strip_cmd_prefix<'a>(line: &'a str, kw: &str) -> Option<&'a str> {
    if line.len() < kw.len() {
        return None;
    }
    if !line[..kw.len()].eq_ignore_ascii_case(kw) {
        return None;
    }
    let rest = &line[kw.len()..];
    if rest.is_empty()
        || rest.starts_with(char::is_whitespace)
        || rest.starts_with('/')
        || rest.starts_with('=')
    {
        Some(rest)
    } else {
        None
    }
}

fn tokenize_args(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let mut cur = String::new();
        let mut in_quotes = false;
        while i < chars.len() {
            let c = chars[i];
            if c == '^' && !in_quotes && i + 1 < chars.len() {
                cur.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == '"' {
                in_quotes = !in_quotes;
                i += 1;
                continue;
            }
            if !in_quotes && c.is_whitespace() {
                break;
            }
            cur.push(c);
            i += 1;
        }
        out.push(cur);
    }
    out
}

fn split_chain(input: &str) -> Vec<(ChainOp, String)> {
    let mut result = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut cur = String::new();
    let mut next_op = ChainOp::Always;
    let mut in_quotes = false;
    let mut paren_depth = 0usize;
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if c == '^' && !in_quotes && i + 1 < chars.len() {
            cur.push(c);
            cur.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '"' {
            in_quotes = !in_quotes;
            cur.push(c);
            i += 1;
            continue;
        }
        if !in_quotes {
            if c == '(' {
                paren_depth += 1;
            } else if c == ')' && paren_depth > 0 {
                paren_depth -= 1;
            }
        }
        if !in_quotes && paren_depth == 0 {
            if c == '&' {
                // Keep `2>&1` intact as a redirection token.
                let is_redir_dup = cur.ends_with('>') && chars.get(i + 1).is_some_and(|d| d.is_ascii_digit());
                if !is_redir_dup {
                    let is_and = chars.get(i + 1) == Some(&'&');
                    if !cur.trim().is_empty() {
                        result.push((next_op, cur.trim().to_string()));
                    }
                    cur.clear();
                    next_op = if is_and { ChainOp::And } else { ChainOp::Always };
                    i += if is_and { 2 } else { 1 };
                    continue;
                }
            } else if c == '|' && chars.get(i + 1) == Some(&'|') {
                if !cur.trim().is_empty() {
                    result.push((next_op, cur.trim().to_string()));
                }
                cur.clear();
                next_op = ChainOp::Or;
                i += 2;
                continue;
            }
        }
        cur.push(c);
        i += 1;
    }
    if !cur.trim().is_empty() {
        result.push((next_op, cur.trim().to_string()));
    }
    result
}

fn split_pipes(input: &str) -> Vec<String> {
    let mut stages = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '^' && !in_quotes && i + 1 < chars.len() {
            cur.push(c);
            cur.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '"' {
            in_quotes = !in_quotes;
        }
        if !in_quotes && c == '|' {
            stages.push(cur.trim().to_string());
            cur.clear();
            i += 1;
            continue;
        }
        cur.push(c);
        i += 1;
    }
    if !cur.trim().is_empty() {
        stages.push(cur.trim().to_string());
    }
    stages
}

fn parse_redirections(input: &str) -> (String, Redirection) {
    let mut redir = Redirection {
        stdout_path: None,
        stderr_path: None,
        stderr_to_stdout: false,
        stdin_path: None,
    };
    let mut clean = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut in_quotes = false;
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if c == '^' && !in_quotes && i + 1 < chars.len() {
            clean.push(c);
            clean.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '"' {
            in_quotes = !in_quotes;
            clean.push(c);
            i += 1;
            continue;
        }
        if !in_quotes {
            // Check `2>&1`
            if c == '2'
                && chars.get(i + 1) == Some(&'>')
                && chars.get(i + 2) == Some(&'&')
                && chars.get(i + 3) == Some(&'1')
            {
                redir.stderr_to_stdout = true;
                i += 4;
                continue;
            }
            // Check `2>>` or `2>`
            if c == '2' && chars.get(i + 1) == Some(&'>') {
                let append = chars.get(i + 2) == Some(&'>');
                i += if append { 3 } else { 2 };
                let (path, next_i) = read_redir_target(&chars, i);
                redir.stderr_path = Some((path, append));
                i = next_i;
                continue;
            }
            // Check `>>` or `>`
            if c == '>' {
                let append = chars.get(i + 1) == Some(&'>');
                i += if append { 2 } else { 1 };
                let (path, next_i) = read_redir_target(&chars, i);
                redir.stdout_path = Some((path, append));
                i = next_i;
                continue;
            }
            // Check `<`
            if c == '<' {
                i += 1;
                let (path, next_i) = read_redir_target(&chars, i);
                redir.stdin_path = Some(path);
                i = next_i;
                continue;
            }
        }
        clean.push(c);
        i += 1;
    }

    (clean.trim().to_string(), redir)
}

fn read_redir_target(chars: &[char], mut i: usize) -> (String, usize) {
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    let mut target = String::new();
    let mut in_quotes = false;
    while i < chars.len() {
        let c = chars[i];
        if c == '"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes && (c.is_whitespace() || c == '>' || c == '<') {
            break;
        }
        target.push(c);
        i += 1;
    }
    (target, i)
}

fn take_first_token(s: &str) -> (String, &str) {
    let bytes = s.as_bytes();
    let mut i = 0;
    let mut in_quotes = false;
    while i < bytes.len() {
        let c = bytes[i] as char;
        if c == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && c.is_whitespace() {
            break;
        }
        i += 1;
    }
    (s[..i].trim_matches('"').to_string(), &s[i..])
}

fn take_first_token_stop_eq(s: &str) -> (String, &str) {
    let bytes = s.as_bytes();
    let mut i = 0;
    let mut in_quotes = false;
    while i < bytes.len() {
        let c = bytes[i] as char;
        if c == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && (c.is_whitespace() || (c == '=' && bytes.get(i + 1) == Some(&b'='))) {
            break;
        }
        i += 1;
    }
    (s[..i].trim_matches('"').to_string(), &s[i..])
}

fn compare_cmd_values(lhs: &str, rhs: &str, op: &str, case_insensitive: bool) -> bool {
    let (li, ri) = (lhs.parse::<i64>().ok(), rhs.parse::<i64>().ok());
    let ord = if let (Some(a), Some(b)) = (li, ri) {
        a.cmp(&b)
    } else if case_insensitive {
        lhs.to_ascii_lowercase().cmp(&rhs.to_ascii_lowercase())
    } else {
        lhs.cmp(rhs)
    };
    match op.to_ascii_uppercase().as_str() {
        "EQU" => ord.is_eq(),
        "NEQ" => ord.is_ne(),
        "LSS" => ord.is_lt(),
        "LEQ" => ord.is_le(),
        "GTR" => ord.is_gt(),
        "GEQ" => ord.is_ge(),
        _ => false,
    }
}

fn apply_substring_slice(val: &str, spec: &str) -> String {
    let chars: Vec<char> = val.chars().collect();
    let len = chars.len() as isize;
    let parts: Vec<&str> = spec.split(',').collect();
    let start_raw = parts.first().and_then(|s| s.parse::<isize>().ok()).unwrap_or(0);
    let start = if start_raw < 0 {
        (len + start_raw).max(0) as usize
    } else {
        start_raw.min(len) as usize
    };
    if let Some(count_raw) = parts.get(1).and_then(|s| s.parse::<isize>().ok()) {
        let end = if count_raw < 0 {
            (len + count_raw).max(start as isize) as usize
        } else {
            (start as isize + count_raw).min(len) as usize
        };
        chars[start..end].iter().collect()
    } else {
        chars[start..].iter().collect()
    }
}

fn replace_ascii_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    let h_lower = haystack.to_ascii_lowercase();
    let n_lower = needle.to_ascii_lowercase();
    let mut out = String::with_capacity(haystack.len());
    let mut idx = 0;
    while let Some(pos) = h_lower[idx..].find(&n_lower) {
        out.push_str(&haystack[idx..idx + pos]);
        out.push_str(replacement);
        idx += pos + needle.len();
    }
    out.push_str(&haystack[idx..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cmd_env_expansion_and_set_arithmetic() {
        let mut cmd = CmdProcessor::default();
        cmd.exec_line("SET GREETING=HelloWorld");
        let r = cmd.exec_line("ECHO %GREETING:~0,5% %GREETING:World=Rust%");
        assert_eq!(r.stdout.trim(), "Hello HelloRust");

        cmd.exec_line("SET /A X=6*7+3");
        let r2 = cmd.exec_line("ECHO %X%");
        assert_eq!(r2.stdout.trim(), "45");

        cmd.exec_line("SET /A X+=5");
        assert_eq!(cmd.get_env("X").as_deref(), Some("50"));
    }

    #[test]
    fn cmd_redirection_pipes_and_fs_commands() {
        let mut cmd = CmdProcessor::default();
        cmd.exec_line("MD work");
        cmd.exec_line("CD work");
        assert_eq!(cmd.cwd, r"C:\Users\Darcy Reed\work");

        cmd.exec_line("ECHO alpha > notes.txt");
        cmd.exec_line("ECHO beta >> notes.txt");
        cmd.exec_line("ECHO gamma >> notes.txt");

        let typed = cmd.exec_line("TYPE notes.txt");
        assert_eq!(typed.stdout, "alpha\nbeta\ngamma\n");

        let piped = cmd.exec_line("TYPE notes.txt | FINDSTR beta");
        assert_eq!(piped.stdout, "beta\n");

        cmd.exec_line("COPY notes.txt copy.txt");
        cmd.exec_line("REN copy.txt renamed.txt");
        let dir = cmd.exec_line("DIR /B *.txt");
        assert_eq!(dir.stdout, "notes.txt\nrenamed.txt\n");

        cmd.exec_line("DEL renamed.txt");
        assert!(!cmd.vfs.exists(r"C:\Users\Darcy Reed\work\renamed.txt"));

        // Redirect stderr to stdout (`2>&1`).
        let err_redir = cmd.exec_line("TYPE missing.txt 2>&1");
        assert!(err_redir.stdout.contains("cannot find"));
        assert!(err_redir.stderr.is_empty());
    }

    #[test]
    fn cmd_batch_delayed_expansion_for_if_goto_call_setlocal() {
        let mut cmd = CmdProcessor::default();
        let script = r#"
@echo off
SETLOCAL EnableDelayedExpansion
SET SUM=0
FOR /L %%i IN (1,1,5) DO SET /A SUM+=%%i
ECHO SUM=!SUM!
CALL :DOUBLE !SUM!
ECHO DOUBLED=!OUT!
IF !OUT! EQU 30 ECHO OK
GOTO :DONE
ECHO SHOULD_NOT_PRINT
:DOUBLE
SET /A OUT=%1*2
GOTO :EOF
:DONE
ENDLOCAL
ECHO AFTER=%SUM%
"#;
        let res = cmd.run_batch(script, &[]);
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "SUM=15\nDOUBLED=30\nOK\nAFTER=\n");
    }

    #[test]
    fn cmd_ver_title_assoc_cls_start() {
        let mut cmd = CmdProcessor::default();
        let ver = cmd.exec_line("VER");
        assert!(ver.stdout.contains("Windows XP"));

        cmd.exec_line("TITLE Build Console");
        assert_eq!(cmd.title, "Build Console");

        let assoc = cmd.exec_line("ASSOC .txt");
        assert_eq!(assoc.stdout.trim(), ".txt=txtfile");

        let cls = cmd.exec_line("CLS && START notepad.exe readme.txt");
        assert!(cls.cleared_screen);
        assert_eq!(
            cls.launched,
            vec![("notepad.exe".to_string(), "readme.txt".to_string())]
        );
    }
}
