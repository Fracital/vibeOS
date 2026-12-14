//! AST evaluator, VirtualFs, arithmetic engine, and BashSession runtime.

use std::collections::{BTreeMap, BTreeSet};

use super::coreutils;
use super::lexer::{lex, ReplaceMode, VarExpansion, VarOp, Word, WordPart};
use super::parser::{parse, AndOrList, AndOrOp, Command, CondExpr, ListItem, Pipeline, Redirect};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ExecResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

impl ExecResult {
    pub fn ok(stdout: impl Into<String>) -> Self {
        Self {
            stdout: stdout.into(),
            stderr: String::new(),
            exit_code: 0,
        }
    }

    pub fn err(stderr: impl Into<String>, exit_code: i32) -> Self {
        Self {
            stdout: String::new(),
            stderr: stderr.into(),
            exit_code,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VfsNode {
    File {
        content: Vec<u8>,
        mode: u32,
        mtime: u64,
    },
    Dir {
        mode: u32,
        mtime: u64,
    },
    Symlink {
        target: String,
    },
}

/// In-memory POSIX + Windows-bridgeable virtual filesystem.
#[derive(Debug, Clone, Default)]
pub struct VirtualFs {
    pub nodes: BTreeMap<String, VfsNode>,
    pub clock: u64,
}

impl VirtualFs {
    pub fn new() -> Self {
        let mut fs = Self {
            nodes: BTreeMap::new(),
            clock: 1_700_000_000,
        };
        for dir in [
            "/",
            "/bin",
            "/usr",
            "/usr/bin",
            "/etc",
            "/tmp",
            "/home",
            "/home/user",
            "/dev",
            "/mnt",
            "/mnt/c",
        ] {
            fs.nodes.insert(
                dir.to_string(),
                VfsNode::Dir {
                    mode: 0o755,
                    mtime: fs.clock,
                },
            );
        }
        fs.nodes.insert(
            "/etc/hostname".to_string(),
            VfsNode::File {
                content: b"vibeos\n".to_vec(),
                mode: 0o644,
                mtime: fs.clock,
            },
        );
        fs
    }

    /// Bridges Windows paths (`C:\foo\bar`) to POSIX (`/mnt/c/foo/bar`) and normalizes `.` and `..`.
    pub fn resolve_path(&self, cwd: &str, raw: &str) -> String {
        let bridged = bridge_windows_path(raw);
        let combined = if bridged.starts_with('/') {
            bridged
        } else if cwd == "/" {
            format!("/{}", bridged)
        } else {
            format!("{}/{}", cwd, bridged)
        };
        normalize_posix_path(&combined)
    }

    pub fn exists(&self, path: &str) -> bool {
        let norm = normalize_posix_path(path);
        norm == "/dev/null" || self.nodes.contains_key(&norm)
    }

    pub fn is_file(&self, path: &str) -> bool {
        let norm = normalize_posix_path(path);
        matches!(self.nodes.get(&norm), Some(VfsNode::File { .. }))
    }

    pub fn is_dir(&self, path: &str) -> bool {
        let norm = normalize_posix_path(path);
        matches!(self.nodes.get(&norm), Some(VfsNode::Dir { .. }))
    }

    pub fn is_symlink(&self, path: &str) -> bool {
        let norm = normalize_posix_path(path);
        matches!(self.nodes.get(&norm), Some(VfsNode::Symlink { .. }))
    }

    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, String> {
        let norm = normalize_posix_path(path);
        if norm == "/dev/null" {
            return Ok(Vec::new());
        }
        match self.nodes.get(&norm) {
            Some(VfsNode::File { content, .. }) => Ok(content.clone()),
            Some(VfsNode::Dir { .. }) => Err(format!("{}: Is a directory", path)),
            Some(VfsNode::Symlink { target }) => {
                let parent = parent_dir(&norm);
                let resolved = self.resolve_path(&parent, target);
                self.read_file(&resolved)
            }
            None => Err(format!("{}: No such file or directory", path)),
        }
    }

    pub fn read_to_string(&self, path: &str) -> Result<String, String> {
        self.read_file(path)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
    }

    pub fn write_file(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        let norm = normalize_posix_path(path);
        if norm == "/dev/null" {
            return Ok(());
        }
        if matches!(self.nodes.get(&norm), Some(VfsNode::Dir { .. })) {
            return Err(format!("{}: Is a directory", path));
        }
        let parent = parent_dir(&norm);
        if !self.is_dir(&parent) {
            return Err(format!("{}: No such file or directory", path));
        }
        self.clock += 1;
        let mtime = self.clock;
        self.nodes.insert(
            norm,
            VfsNode::File {
                content: data.to_vec(),
                mode: 0o644,
                mtime,
            },
        );
        Ok(())
    }

    pub fn append_file(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        let norm = normalize_posix_path(path);
        if norm == "/dev/null" {
            return Ok(());
        }
        if let Some(VfsNode::File { content, mtime, .. }) = self.nodes.get_mut(&norm) {
            content.extend_from_slice(data);
            self.clock += 1;
            *mtime = self.clock;
            return Ok(());
        }
        self.write_file(&norm, data)
    }

    pub fn mkdir(&mut self, path: &str) -> Result<(), String> {
        let norm = normalize_posix_path(path);
        if self.exists(&norm) {
            return Err(format!("cannot create directory '{}': File exists", path));
        }
        let parent = parent_dir(&norm);
        if !self.is_dir(&parent) {
            return Err(format!(
                "cannot create directory '{}': No such file or directory",
                path
            ));
        }
        self.clock += 1;
        self.nodes.insert(
            norm,
            VfsNode::Dir {
                mode: 0o755,
                mtime: self.clock,
            },
        );
        Ok(())
    }

    pub fn mkdir_p(&mut self, path: &str) -> Result<(), String> {
        let norm = normalize_posix_path(path);
        if norm == "/" {
            return Ok(());
        }
        let mut cur = String::new();
        for seg in norm.split('/').filter(|s| !s.is_empty()) {
            cur.push('/');
            cur.push_str(seg);
            if let Some(node) = self.nodes.get(&cur) {
                if !matches!(node, VfsNode::Dir { .. }) {
                    return Err(format!("cannot create directory '{}': File exists", cur));
                }
            } else {
                self.clock += 1;
                self.nodes.insert(
                    cur.clone(),
                    VfsNode::Dir {
                        mode: 0o755,
                        mtime: self.clock,
                    },
                );
            }
        }
        Ok(())
    }

    pub fn remove(&mut self, path: &str, recursive: bool) -> Result<(), String> {
        let norm = normalize_posix_path(path);
        if norm == "/" {
            return Err("cannot remove '/'".to_string());
        }
        let Some(node) = self.nodes.get(&norm) else {
            return Err(format!(
                "cannot remove '{}': No such file or directory",
                path
            ));
        };
        if matches!(node, VfsNode::Dir { .. }) {
            if !recursive {
                return Err(format!("cannot remove '{}': Is a directory", path));
            }
            let prefix = format!("{}/", norm);
            let to_remove: Vec<String> = self
                .nodes
                .keys()
                .filter(|k| *k == &norm || k.starts_with(&prefix))
                .cloned()
                .collect();
            for k in to_remove {
                self.nodes.remove(&k);
            }
        } else {
            self.nodes.remove(&norm);
        }
        Ok(())
    }

    pub fn copy(&mut self, src: &str, dst: &str, recursive: bool) -> Result<(), String> {
        let src_norm = normalize_posix_path(src);
        let mut dst_norm = normalize_posix_path(dst);
        let Some(node) = self.nodes.get(&src_norm).cloned() else {
            return Err(format!("cannot stat '{}': No such file or directory", src));
        };
        if self.is_dir(&dst_norm) {
            let base = basename_str(&src_norm);
            dst_norm = if dst_norm == "/" {
                format!("/{}", base)
            } else {
                format!("{}/{}", dst_norm, base)
            };
        }
        match node {
            VfsNode::File { content, mode, .. } => {
                self.write_file(&dst_norm, &content)?;
                if let Some(VfsNode::File { mode: m, .. }) = self.nodes.get_mut(&dst_norm) {
                    *m = mode;
                }
                Ok(())
            }
            VfsNode::Dir { .. } => {
                if !recursive {
                    return Err(format!("-r not specified; omitting directory '{}'", src));
                }
                self.mkdir_p(&dst_norm)?;
                let prefix = format!("{}/", src_norm);
                let entries: Vec<(String, VfsNode)> = self
                    .nodes
                    .iter()
                    .filter(|(k, _)| k.starts_with(&prefix))
                    .map(|(k, v)| (k[prefix.len()..].to_string(), v.clone()))
                    .collect();
                for (rel, v) in entries {
                    let target = format!("{}/{}", dst_norm, rel);
                    self.nodes.insert(target, v);
                }
                Ok(())
            }
            VfsNode::Symlink { target } => {
                self.nodes.insert(dst_norm, VfsNode::Symlink { target });
                Ok(())
            }
        }
    }

    pub fn rename(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let src_norm = normalize_posix_path(src);
        let mut dst_norm = normalize_posix_path(dst);
        if !self.exists(&src_norm) {
            return Err(format!("cannot stat '{}': No such file or directory", src));
        }
        if self.is_dir(&dst_norm) {
            let base = basename_str(&src_norm);
            dst_norm = if dst_norm == "/" {
                format!("/{}", base)
            } else {
                format!("{}/{}", dst_norm, base)
            };
        }
        if src_norm == dst_norm {
            return Ok(());
        }
        self.copy(&src_norm, &dst_norm, true)?;
        self.remove(&src_norm, true)?;
        Ok(())
    }

    /// Lists direct child names (sorted) of a directory.
    pub fn list_dir(&self, path: &str) -> Result<Vec<String>, String> {
        let norm = normalize_posix_path(path);
        if !self.is_dir(&norm) {
            return Err(format!("cannot access '{}': No such file or directory", path));
        }
        let prefix = if norm == "/" {
            "/".to_string()
        } else {
            format!("{}/", norm)
        };
        let mut names = Vec::new();
        for key in self.nodes.keys() {
            if key == &norm {
                continue;
            }
            if let Some(rest) = key.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('/') {
                    names.push(rest.to_string());
                }
            }
        }
        Ok(names)
    }

    pub fn glob_expand(&self, cwd: &str, pattern: &str) -> Vec<String> {
        let (dir_part, pat_part, prefix_str) = if let Some(idx) = pattern.rfind('/') {
            let d = if idx == 0 { "/" } else { &pattern[..idx] };
            let p = &pattern[idx + 1..];
            let pref = if idx == 0 {
                "/".to_string()
            } else {
                format!("{}/", d)
            };
            (self.resolve_path(cwd, d), p, pref)
        } else {
            (cwd.to_string(), pattern, String::new())
        };

        let Ok(entries) = self.list_dir(&dir_part) else {
            return Vec::new();
        };
        let match_hidden = pat_part.starts_with('.');
        let mut matches = Vec::new();
        for name in entries {
            if name.starts_with('.') && !match_hidden {
                continue;
            }
            if glob_match(pat_part, &name) {
                matches.push(format!("{}{}", prefix_str, name));
            }
        }
        matches.sort();
        matches
    }
}

pub fn bridge_windows_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = raw[2..].replace('\\', "/");
        if rest.is_empty() || rest == "/" {
            return format!("/mnt/{}", drive);
        }
        if rest.starts_with('/') {
            return format!("/mnt/{}{}", drive, rest);
        }
        return format!("/mnt/{}/{}", drive, rest);
    }
    raw.to_string()
}

pub fn normalize_posix_path(path: &str) -> String {
    let mut stack: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    if stack.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", stack.join("/"))
    }
}

pub fn parent_dir(norm_path: &str) -> String {
    if norm_path == "/" {
        return "/".to_string();
    }
    match norm_path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(idx) => norm_path[..idx].to_string(),
    }
}

pub fn basename_str(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return "/";
    }
    match trimmed.rfind('/') {
        Some(idx) => &trimmed[idx + 1..],
        None => trimmed,
    }
}

/// Shell glob matcher supporting `*`, `?`, and `[...]` character classes.
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    glob_match_slice(&p, &t)
}

fn glob_match_slice(p: &[char], t: &[char]) -> bool {
    if p.is_empty() {
        return t.is_empty();
    }
    match p[0] {
        '*' => {
            if glob_match_slice(&p[1..], t) {
                return true;
            }
            if !t.is_empty() {
                return glob_match_slice(p, &t[1..]);
            }
            false
        }
        '?' => !t.is_empty() && glob_match_slice(&p[1..], &t[1..]),
        '\\' if p.len() > 1 => !t.is_empty() && p[1] == t[0] && glob_match_slice(&p[2..], &t[1..]),
        '[' => {
            if t.is_empty() {
                return false;
            }
            let mut i = 1;
            let negate = if i < p.len() && (p[i] == '!' || p[i] == '^') {
                i += 1;
                true
            } else {
                false
            };
            let mut matched = false;
            let ch = t[0];
            let mut closed = false;
            while i < p.len() {
                if p[i] == ']' {
                    closed = true;
                    i += 1;
                    break;
                }
                if i + 2 < p.len() && p[i + 1] == '-' && p[i + 2] != ']' {
                    if ch >= p[i] && ch <= p[i + 2] {
                        matched = true;
                    }
                    i += 3;
                } else {
                    if ch == p[i] {
                        matched = true;
                    }
                    i += 1;
                }
            }
            if !closed {
                return ch == '[' && glob_match_slice(&p[1..], &t[1..]);
            }
            let ok = if negate { !matched } else { matched };
            ok && glob_match_slice(&p[i..], &t[1..])
        }
        c => !t.is_empty() && c == t[0] && glob_match_slice(&p[1..], &t[1..]),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShellOptions {
    pub errexit: bool,
    pub nounset: bool,
    pub pipefail: bool,
    pub xtrace: bool,
    pub noglob: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Flow {
    Normal,
    Break(usize),
    Continue(usize),
    Return(i32),
    Exit(i32),
}

#[derive(Debug, Clone)]
enum FdTarget {
    CaptureStdout,
    CaptureStderr,
    File { path: String },
    Null,
}

#[derive(Debug, Clone)]
pub struct BashSession {
    pub fs: VirtualFs,
    pub env: BTreeMap<String, String>,
    pub exported: BTreeSet<String>,
    pub locals: Vec<BTreeMap<String, Option<String>>>,
    pub functions: BTreeMap<String, Command>,
    pub cwd: String,
    pub exit_code: i32,
    pub args: Vec<String>,
    pub arg0: String,
    pub pid: u32,
    pub aliases: BTreeMap<String, String>,
    pub history: Vec<String>,
    pub options: ShellOptions,
    call_depth: usize,
}

impl Default for BashSession {
    fn default() -> Self {
        Self::new()
    }
}

impl BashSession {
    pub fn new() -> Self {
        let mut env = BTreeMap::new();
        env.insert("HOME".to_string(), "/home/user".to_string());
        env.insert("USER".to_string(), "user".to_string());
        env.insert("PWD".to_string(), "/home/user".to_string());
        env.insert("OLDPWD".to_string(), "/home/user".to_string());
        env.insert("PATH".to_string(), "/usr/bin:/bin".to_string());
        env.insert("SHELL".to_string(), "/bin/bash".to_string());
        env.insert("IFS".to_string(), " \t\n".to_string());
        env.insert("HOSTNAME".to_string(), "vibeos".to_string());

        let exported: BTreeSet<String> = env.keys().cloned().collect();

        Self {
            fs: VirtualFs::new(),
            env,
            exported,
            locals: Vec::new(),
            functions: BTreeMap::new(),
            cwd: "/home/user".to_string(),
            exit_code: 0,
            args: Vec::new(),
            arg0: "bash".to_string(),
            pid: 1000,
            aliases: BTreeMap::new(),
            history: Vec::new(),
            options: ShellOptions::default(),
            call_depth: 0,
        }
    }

    pub fn get_var(&self, name: &str) -> Option<String> {
        match name {
            "?" => Some(self.exit_code.to_string()),
            "$" => Some(self.pid.to_string()),
            "#" => Some(self.args.len().to_string()),
            "0" => Some(self.arg0.clone()),
            "@" | "*" => Some(self.args.join(" ")),
            "-" => {
                let mut flags = String::new();
                if self.options.errexit {
                    flags.push('e');
                }
                if self.options.nounset {
                    flags.push('u');
                }
                if self.options.xtrace {
                    flags.push('x');
                }
                if self.options.noglob {
                    flags.push('f');
                }
                Some(flags)
            }
            _ => {
                if let Ok(idx) = name.parse::<usize>() {
                    if idx >= 1 {
                        return self.args.get(idx - 1).cloned();
                    }
                }
                self.env.get(name).cloned()
            }
        }
    }

    pub fn set_var(&mut self, name: &str, value: String) {
        self.env.insert(name.to_string(), value);
    }

    pub fn set_local(&mut self, name: &str, value: Option<String>) {
        if let Some(frame) = self.locals.last_mut() {
            if !frame.contains_key(name) {
                frame.insert(name.to_string(), self.env.get(name).cloned());
            }
        }
        if let Some(v) = value {
            self.env.insert(name.to_string(), v);
        }
    }

    pub fn unset_var(&mut self, name: &str) {
        self.env.remove(name);
        self.exported.remove(name);
    }

    pub fn resolve_path(&self, raw: &str) -> String {
        if raw == "~" {
            return self.env.get("HOME").cloned().unwrap_or_else(|| "/home/user".to_string());
        }
        if let Some(rest) = raw.strip_prefix("~/") {
            let home = self.env.get("HOME").cloned().unwrap_or_else(|| "/home/user".to_string());
            return self.fs.resolve_path(&home, rest);
        }
        self.fs.resolve_path(&self.cwd, raw)
    }

    pub fn exec(&mut self, script: &str) -> ExecResult {
        self.exec_with_stdin(script, "")
    }

    pub fn exec_with_stdin(&mut self, script: &str, stdin: &str) -> ExecResult {
        if !script.trim().is_empty() {
            self.history.push(script.to_string());
        }
        let tokens = match lex(script) {
            Ok(t) => t,
            Err(e) => {
                self.exit_code = 2;
                return ExecResult::err(format!("bash: {}\n", e.message), 2);
            }
        };
        let ast = match parse(tokens) {
            Ok(s) => s,
            Err(e) => {
                self.exit_code = 2;
                return ExecResult::err(format!("bash: {}\n", e.message), 2);
            }
        };
        let mut flow = Flow::Normal;
        let res = self.eval_list(&ast.items, stdin, &mut flow, false);
        if let Flow::Exit(code) = flow {
            self.exit_code = code;
            return ExecResult {
                stdout: res.stdout,
                stderr: res.stderr,
                exit_code: code,
            };
        }
        res
    }

    pub(crate) fn eval_list(
        &mut self,
        items: &[ListItem],
        stdin: &str,
        flow: &mut Flow,
        in_cond: bool,
    ) -> ExecResult {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut last_code = self.exit_code;

        for item in items {
            let r = self.eval_and_or(&item.list, stdin, flow, in_cond);
            stdout.push_str(&r.stdout);
            stderr.push_str(&r.stderr);
            last_code = r.exit_code;
            self.exit_code = last_code;
            if *flow != Flow::Normal {
                break;
            }
        }

        ExecResult {
            stdout,
            stderr,
            exit_code: last_code,
        }
    }

    fn eval_and_or(
        &mut self,
        list: &AndOrList,
        stdin: &str,
        flow: &mut Flow,
        in_cond: bool,
    ) -> ExecResult {
        let has_rest = !list.rest.is_empty();
        let r0 = self.eval_pipeline(&list.first, stdin, flow, in_cond || has_rest);
        let mut stdout = r0.stdout;
        let mut stderr = r0.stderr;
        let mut code = r0.exit_code;
        self.exit_code = code;

        if *flow != Flow::Normal {
            return ExecResult {
                stdout,
                stderr,
                exit_code: code,
            };
        }

        for (idx, (op, pipe)) in list.rest.iter().enumerate() {
            let is_last = idx + 1 == list.rest.len();
            let should_run = match op {
                AndOrOp::And => code == 0,
                AndOrOp::Or => code != 0,
            };
            if should_run {
                let r = self.eval_pipeline(pipe, stdin, flow, in_cond || !is_last);
                stdout.push_str(&r.stdout);
                stderr.push_str(&r.stderr);
                code = r.exit_code;
                self.exit_code = code;
                if *flow != Flow::Normal {
                    break;
                }
            }
        }

        ExecResult {
            stdout,
            stderr,
            exit_code: code,
        }
    }

    fn eval_pipeline(
        &mut self,
        pipe: &Pipeline,
        stdin: &str,
        flow: &mut Flow,
        in_cond: bool,
    ) -> ExecResult {
        if pipe.commands.len() == 1 {
            let mut r = self.eval_command(&pipe.commands[0], stdin, flow, in_cond || pipe.negated);
            if pipe.negated {
                r.exit_code = if r.exit_code == 0 { 1 } else { 0 };
            }
            self.exit_code = r.exit_code;
            if self.options.errexit && !in_cond && !pipe.negated && r.exit_code != 0 && *flow == Flow::Normal {
                *flow = Flow::Exit(r.exit_code);
            }
            return r;
        }

        let mut cur_stdin = stdin.to_string();
        let mut all_stderr = String::new();
        let mut codes = Vec::with_capacity(pipe.commands.len());

        for cmd in &pipe.commands {
            let mut sub_flow = Flow::Normal;
            let r = self.eval_command(cmd, &cur_stdin, &mut sub_flow, true);
            all_stderr.push_str(&r.stderr);
            cur_stdin = r.stdout;
            codes.push(r.exit_code);
        }

        let mut final_code = if self.options.pipefail {
            codes.iter().rev().copied().find(|&c| c != 0).unwrap_or(0)
        } else {
            *codes.last().unwrap_or(&0)
        };

        if pipe.negated {
            final_code = if final_code == 0 { 1 } else { 0 };
        }
        self.exit_code = final_code;
        if self.options.errexit && !in_cond && !pipe.negated && final_code != 0 && *flow == Flow::Normal {
            *flow = Flow::Exit(final_code);
        }

        ExecResult {
            stdout: cur_stdin,
            stderr: all_stderr,
            exit_code: final_code,
        }
    }

    fn eval_command(
        &mut self,
        cmd: &Command,
        stdin: &str,
        flow: &mut Flow,
        in_cond: bool,
    ) -> ExecResult {
        match cmd {
            Command::Simple {
                assignments,
                args,
                redirects,
            } => self.eval_simple(assignments, args, redirects, stdin, flow),
            Command::If {
                branches,
                else_branch,
                redirects,
            } => self.with_redirects(redirects, stdin, |sess, eff_in| {
                for (cond, body) in branches {
                    let c_res = sess.eval_list(cond, eff_in, flow, true);
                    if *flow != Flow::Normal {
                        return c_res;
                    }
                    if c_res.exit_code == 0 {
                        let b_res = sess.eval_list(body, eff_in, flow, in_cond);
                        return ExecResult {
                            stdout: format!("{}{}", c_res.stdout, b_res.stdout),
                            stderr: format!("{}{}", c_res.stderr, b_res.stderr),
                            exit_code: b_res.exit_code,
                        };
                    }
                }
                if let Some(else_body) = else_branch {
                    sess.eval_list(else_body, eff_in, flow, in_cond)
                } else {
                    sess.exit_code = 0;
                    ExecResult::ok("")
                }
            }),
            Command::For {
                var,
                words,
                body,
                redirects,
            } => self.with_redirects(redirects, stdin, |sess, eff_in| {
                let items = match words {
                    Some(ws) => match sess.expand_words(ws) {
                        Ok(v) => v,
                        Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                    },
                    None => sess.args.clone(),
                };
                let mut stdout = String::new();
                let mut stderr = String::new();
                let mut last_code = 0;
                for val in items {
                    sess.set_var(var, val);
                    let r = sess.eval_list(body, eff_in, flow, in_cond);
                    stdout.push_str(&r.stdout);
                    stderr.push_str(&r.stderr);
                    last_code = r.exit_code;
                    match flow.clone() {
                        Flow::Normal => {}
                        Flow::Break(n) => {
                            *flow = if n <= 1 { Flow::Normal } else { Flow::Break(n - 1) };
                            break;
                        }
                        Flow::Continue(n) => {
                            if n <= 1 {
                                *flow = Flow::Normal;
                                continue;
                            } else {
                                *flow = Flow::Continue(n - 1);
                                break;
                            }
                        }
                        Flow::Return(_) | Flow::Exit(_) => break,
                    }
                }
                ExecResult {
                    stdout,
                    stderr,
                    exit_code: last_code,
                }
            }),
            Command::While {
                cond,
                body,
                redirects,
            } => self.eval_loop(cond, body, redirects, stdin, flow, in_cond, false),
            Command::Until {
                cond,
                body,
                redirects,
            } => self.eval_loop(cond, body, redirects, stdin, flow, in_cond, true),
            Command::Case {
                word,
                arms,
                redirects,
            } => self.with_redirects(redirects, stdin, |sess, eff_in| {
                let val = match sess.expand_word_single(word) {
                    Ok(v) => v,
                    Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                };
                for arm in arms {
                    let mut matched = false;
                    for pat in &arm.patterns {
                        let p = match sess.expand_word_single(pat) {
                            Ok(s) => s,
                            Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                        };
                        if glob_match(&p, &val) {
                            matched = true;
                            break;
                        }
                    }
                    if matched {
                        return sess.eval_list(&arm.body, eff_in, flow, in_cond);
                    }
                }
                ExecResult::ok("")
            }),
            Command::Group { body, redirects } => {
                self.with_redirects(redirects, stdin, |sess, eff_in| {
                    sess.eval_list(body, eff_in, flow, in_cond)
                })
            }
            Command::Subshell { body, redirects } => {
                self.with_redirects(redirects, stdin, |sess, eff_in| {
                    let mut child = sess.fork_subshell();
                    let mut child_flow = Flow::Normal;
                    let mut res = child.eval_list(body, eff_in, &mut child_flow, false);
                    if let Flow::Exit(code) = child_flow {
                        res.exit_code = code;
                    }
                    sess.fs = child.fs;
                    sess.exit_code = res.exit_code;
                    res
                })
            }
            Command::FunctionDef { name, body } => {
                self.functions.insert(name.clone(), (**body).clone());
                ExecResult::ok("")
            }
            Command::ExtendedTest { expr, redirects } => {
                self.with_redirects(redirects, stdin, |sess, _eff_in| {
                    match sess.eval_cond_expr(expr) {
                        Ok(true) => ExecResult::ok(""),
                        Ok(false) => ExecResult {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: 1,
                        },
                        Err(e) => ExecResult::err(format!("bash: {}\n", e), 2),
                    }
                })
            }
        }
    }

    fn eval_loop(
        &mut self,
        cond: &[ListItem],
        body: &[ListItem],
        redirects: &[Redirect],
        stdin: &str,
        flow: &mut Flow,
        in_cond: bool,
        until: bool,
    ) -> ExecResult {
        self.with_redirects(redirects, stdin, |sess, eff_in| {
            let mut stdout = String::new();
            let mut stderr = String::new();
            let mut last_code = 0;
            let mut iters = 0usize;
            const MAX_ITERS: usize = 100_000;

            loop {
                iters += 1;
                if iters > MAX_ITERS {
                    stderr.push_str("bash: loop iteration limit exceeded\n");
                    last_code = 1;
                    break;
                }
                let c_res = sess.eval_list(cond, eff_in, flow, true);
                stdout.push_str(&c_res.stdout);
                stderr.push_str(&c_res.stderr);
                if *flow != Flow::Normal {
                    last_code = c_res.exit_code;
                    break;
                }
                let keep_going = if until {
                    c_res.exit_code != 0
                } else {
                    c_res.exit_code == 0
                };
                if !keep_going {
                    break;
                }
                let b_res = sess.eval_list(body, eff_in, flow, in_cond);
                stdout.push_str(&b_res.stdout);
                stderr.push_str(&b_res.stderr);
                last_code = b_res.exit_code;
                match flow.clone() {
                    Flow::Normal => {}
                    Flow::Break(n) => {
                        *flow = if n <= 1 { Flow::Normal } else { Flow::Break(n - 1) };
                        break;
                    }
                    Flow::Continue(n) => {
                        if n <= 1 {
                            *flow = Flow::Normal;
                            continue;
                        } else {
                            *flow = Flow::Continue(n - 1);
                            break;
                        }
                    }
                    Flow::Return(_) | Flow::Exit(_) => break,
                }
            }
            ExecResult {
                stdout,
                stderr,
                exit_code: last_code,
            }
        })
    }

    fn eval_simple(
        &mut self,
        assignments: &[(String, Word)],
        args: &[Word],
        redirects: &[Redirect],
        stdin: &str,
        flow: &mut Flow,
    ) -> ExecResult {
        // Alias expansion when the first word is an unquoted literal matching an alias.
        if assignments.is_empty() && !args.is_empty() {
            if let Some(cmd_name) = args[0].as_unquoted_literal() {
                if let Some(alias_val) = self.aliases.get(cmd_name).cloned() {
                    let mut rest_expanded = Vec::new();
                    for w in &args[1..] {
                        match self.expand_words(std::slice::from_ref(w)) {
                            Ok(v) => rest_expanded.extend(v),
                            Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                        }
                    }
                    let mut rebuilt = alias_val;
                    for a in rest_expanded {
                        rebuilt.push(' ');
                        rebuilt.push('\'');
                        rebuilt.push_str(&a.replace('\'', "'\\''"));
                        rebuilt.push('\'');
                    }
                    let saved = self.aliases.remove(cmd_name);
                    let r = self.with_redirects(redirects, stdin, |sess, eff_in| {
                        sess.exec_with_stdin(&rebuilt, eff_in)
                    });
                    if let Some(s) = saved {
                        self.aliases.insert(cmd_name.to_string(), s);
                    }
                    return r;
                }
            }
        }

        self.with_redirects(redirects, stdin, |sess, eff_in| {
            let expanded_args = match sess.expand_words(args) {
                Ok(v) => v,
                Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
            };

            if expanded_args.is_empty() {
                let mut last_code = 0;
                for (name, val_word) in assignments {
                    match sess.expand_word_single(val_word) {
                        Ok(val) => {
                            sess.set_var(name, val);
                            last_code = sess.exit_code;
                        }
                        Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                    }
                }
                return ExecResult {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: last_code,
                };
            }

            // Temporary environment assignments for this command invocation.
            let mut saved_env: Vec<(String, Option<String>, bool)> = Vec::new();
            for (name, val_word) in assignments {
                let val = match sess.expand_word_single(val_word) {
                    Ok(v) => v,
                    Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                };
                saved_env.push((
                    name.clone(),
                    sess.env.get(name).cloned(),
                    sess.exported.contains(name),
                ));
                sess.env.insert(name.clone(), val);
                sess.exported.insert(name.clone());
            }

            let cmd_name = &expanded_args[0];
            let cmd_args = &expanded_args[1..];
            let res = sess.invoke_command(cmd_name, cmd_args, eff_in, flow);

            for (name, prev_val, was_exported) in saved_env.into_iter().rev() {
                match prev_val {
                    Some(v) => {
                        sess.env.insert(name.clone(), v);
                    }
                    None => {
                        sess.env.remove(&name);
                    }
                }
                if !was_exported {
                    sess.exported.remove(&name);
                }
            }

            res
        })
    }

    pub(crate) fn invoke_command(
        &mut self,
        name: &str,
        args: &[String],
        stdin: &str,
        flow: &mut Flow,
    ) -> ExecResult {
        if let Some(func_body) = self.functions.get(name).cloned() {
            if self.call_depth >= 256 {
                return ExecResult::err(
                    format!("bash: {}: maximum function nesting level exceeded\n", name),
                    1,
                );
            }
            self.call_depth += 1;
            let saved_args = std::mem::replace(&mut self.args, args.to_vec());
            self.locals.push(BTreeMap::new());
            let mut fn_flow = Flow::Normal;
            let mut res = self.eval_command(&func_body, stdin, &mut fn_flow, false);
            if let Some(frame) = self.locals.pop() {
                for (k, prev) in frame {
                    match prev {
                        Some(v) => {
                            self.env.insert(k, v);
                        }
                        None => {
                            self.env.remove(&k);
                        }
                    }
                }
            }
            self.args = saved_args;
            self.call_depth -= 1;
            match fn_flow {
                Flow::Return(code) => {
                    res.exit_code = code;
                }
                Flow::Exit(code) => {
                    res.exit_code = code;
                    *flow = Flow::Exit(code);
                }
                _ => {}
            }
            self.exit_code = res.exit_code;
            return res;
        }

        if let Some(res) = coreutils::dispatch_command(self, name, args, stdin, flow) {
            return res;
        }

        ExecResult::err(format!("bash: {}: command not found\n", name), 127)
    }

    fn with_redirects<F>(&mut self, redirects: &[Redirect], stdin: &str, f: F) -> ExecResult
    where
        F: FnOnce(&mut Self, &str) -> ExecResult,
    {
        if redirects.is_empty() {
            return f(self, stdin);
        }

        let mut eff_stdin = stdin.to_string();
        let mut fd1 = FdTarget::CaptureStdout;
        let mut fd2 = FdTarget::CaptureStderr;

        for redir in redirects {
            match redir {
                Redirect::Out { fd, target, append } => {
                    let raw = match self.expand_word_single(target) {
                        Ok(s) => s,
                        Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                    };
                    let path = self.resolve_path(&raw);
                    if path == "/dev/null" {
                        if *fd == 1 {
                            fd1 = FdTarget::Null;
                        } else if *fd == 2 {
                            fd2 = FdTarget::Null;
                        }
                    } else {
                        if !*append {
                            if let Err(e) = self.fs.write_file(&path, b"") {
                                return ExecResult::err(format!("bash: {}\n", e), 1);
                            }
                        } else if !self.fs.exists(&path) {
                            if let Err(e) = self.fs.write_file(&path, b"") {
                                return ExecResult::err(format!("bash: {}\n", e), 1);
                            }
                        }
                        let t = FdTarget::File { path };
                        if *fd == 1 {
                            fd1 = t;
                        } else if *fd == 2 {
                            fd2 = t;
                        }
                    }
                }
                Redirect::OutBoth { target, append } => {
                    let raw = match self.expand_word_single(target) {
                        Ok(s) => s,
                        Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                    };
                    let path = self.resolve_path(&raw);
                    if path == "/dev/null" {
                        fd1 = FdTarget::Null;
                        fd2 = FdTarget::Null;
                    } else {
                        if !*append || !self.fs.exists(&path) {
                            if let Err(e) = self.fs.write_file(&path, b"") {
                                return ExecResult::err(format!("bash: {}\n", e), 1);
                            }
                        }
                        fd1 = FdTarget::File { path: path.clone() };
                        fd2 = FdTarget::File { path };
                    }
                }
                Redirect::In { fd, target } => {
                    if *fd == 0 {
                        let raw = match self.expand_word_single(target) {
                            Ok(s) => s,
                            Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                        };
                        let path = self.resolve_path(&raw);
                        match self.fs.read_to_string(&path) {
                            Ok(s) => eff_stdin = s,
                            Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                        }
                    }
                }
                Redirect::DupOut { fd, target_fd } => {
                    if *fd == 2 && *target_fd == 1 {
                        fd2 = fd1.clone();
                    } else if *fd == 1 && *target_fd == 2 {
                        fd1 = fd2.clone();
                    } else if *target_fd == -1 {
                        if *fd == 1 {
                            fd1 = FdTarget::Null;
                        } else if *fd == 2 {
                            fd2 = FdTarget::Null;
                        }
                    }
                }
                Redirect::DupIn { .. } => {}
                Redirect::HereString { word } => {
                    let val = match self.expand_word_single(word) {
                        Ok(s) => s,
                        Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                    };
                    eff_stdin = format!("{}\n", val);
                }
                Redirect::HereDoc { body, expand } => {
                    if *expand {
                        match self.expand_heredoc_body(body) {
                            Ok(s) => eff_stdin = s,
                            Err(e) => return ExecResult::err(format!("bash: {}\n", e), 1),
                        }
                    } else {
                        eff_stdin = body.clone();
                    }
                }
            }
        }

        let res = f(self, &eff_stdin);
        let mut out_stdout = String::new();
        let mut out_stderr = String::new();

        match fd1 {
            FdTarget::CaptureStdout => out_stdout.push_str(&res.stdout),
            FdTarget::CaptureStderr => out_stderr.push_str(&res.stdout),
            FdTarget::File { path } => {
                if let Err(e) = self.fs.append_file(&path, res.stdout.as_bytes()) {
                    return ExecResult::err(format!("bash: {}\n", e), 1);
                }
            }
            FdTarget::Null => {}
        }

        match fd2 {
            FdTarget::CaptureStdout => out_stdout.push_str(&res.stderr),
            FdTarget::CaptureStderr => out_stderr.push_str(&res.stderr),
            FdTarget::File { path } => {
                if let Err(e) = self.fs.append_file(&path, res.stderr.as_bytes()) {
                    return ExecResult::err(format!("bash: {}\n", e), 1);
                }
            }
            FdTarget::Null => {}
        }

        ExecResult {
            stdout: out_stdout,
            stderr: out_stderr,
            exit_code: res.exit_code,
        }
    }

    fn fork_subshell(&mut self) -> Self {
        Self {
            fs: std::mem::take(&mut self.fs),
            env: self.env.clone(),
            exported: self.exported.clone(),
            locals: self.locals.clone(),
            functions: self.functions.clone(),
            cwd: self.cwd.clone(),
            exit_code: self.exit_code,
            args: self.args.clone(),
            arg0: self.arg0.clone(),
            pid: self.pid,
            aliases: self.aliases.clone(),
            history: self.history.clone(),
            options: self.options.clone(),
            call_depth: self.call_depth,
        }
    }

    fn eval_cond_expr(&mut self, expr: &CondExpr) -> Result<bool, String> {
        match expr {
            CondExpr::Or(a, b) => Ok(self.eval_cond_expr(a)? || self.eval_cond_expr(b)?),
            CondExpr::And(a, b) => Ok(self.eval_cond_expr(a)? && self.eval_cond_expr(b)?),
            CondExpr::Not(a) => Ok(!self.eval_cond_expr(a)?),
            CondExpr::Word(w) => Ok(!self.expand_word_single(w)?.is_empty()),
            CondExpr::Unary(op, w) => {
                let val = self.expand_word_single(w)?;
                Ok(self.eval_unary_test(op, &val))
            }
            CondExpr::Binary(lw, op, rw) => {
                let left = self.expand_word_single(lw)?;
                let right = self.expand_word_single(rw)?;
                match op.as_str() {
                    "=" | "==" => {
                        if rw.has_quotes() {
                            Ok(left == right)
                        } else {
                            Ok(glob_match(&right, &left))
                        }
                    }
                    "!=" => {
                        if rw.has_quotes() {
                            Ok(left != right)
                        } else {
                            Ok(!glob_match(&right, &left))
                        }
                    }
                    "<" => Ok(left < right),
                    ">" => Ok(left > right),
                    "=~" => Ok(coreutils::regex_match(&right, &left, true, false)),
                    "-eq" => Ok(parse_int(&left)? == parse_int(&right)?),
                    "-ne" => Ok(parse_int(&left)? != parse_int(&right)?),
                    "-lt" => Ok(parse_int(&left)? < parse_int(&right)?),
                    "-le" => Ok(parse_int(&left)? <= parse_int(&right)?),
                    "-gt" => Ok(parse_int(&left)? > parse_int(&right)?),
                    "-ge" => Ok(parse_int(&left)? >= parse_int(&right)?),
                    other => Err(format!("unknown conditional binary operator: {}", other)),
                }
            }
        }
    }

    pub(crate) fn eval_unary_test(&self, op: &str, val: &str) -> bool {
        match op {
            "-z" => val.is_empty(),
            "-n" => !val.is_empty(),
            "-e" => self.fs.exists(&self.resolve_path(val)),
            "-f" => self.fs.is_file(&self.resolve_path(val)),
            "-d" => self.fs.is_dir(&self.resolve_path(val)),
            "-L" | "-h" => self.fs.is_symlink(&self.resolve_path(val)),
            "-s" => self
                .fs
                .read_file(&self.resolve_path(val))
                .map(|b| !b.is_empty())
                .unwrap_or(false),
            "-r" | "-w" => self.fs.exists(&self.resolve_path(val)),
            "-x" => {
                let p = self.resolve_path(val);
                match self.fs.nodes.get(&p) {
                    Some(VfsNode::File { mode, .. }) => (mode & 0o111) != 0,
                    Some(VfsNode::Dir { .. }) => true,
                    _ => false,
                }
            }
            _ => false,
        }
    }

    fn expand_heredoc_body(&mut self, body: &str) -> Result<String, String> {
        // Lex heredoc body as if inside double quotes (without terminating on `"`).
        let mut out = String::new();
        let bytes = body.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                let next = bytes[i + 1];
                if matches!(next, b'$' | b'`' | b'\\') {
                    out.push(next as char);
                    i += 2;
                    continue;
                }
            }
            if bytes[i] == b'$' {
                // Delegate to lexer by wrapping the remaining slice from `$`
                if let Ok(toks) = lex(&format!("\"{}\"", &body[i..].replace('"', "\\\""))) {
                    // Fallback simple inline expansion
                    let _ = toks;
                }
                if body[i..].starts_with("$((") {
                    if let Some(end) = body[i + 3..].find("))") {
                        let expr = &body[i + 3..i + 3 + end];
                        let val = self.eval_arith(expr)?;
                        out.push_str(&val.to_string());
                        i += 3 + end + 2;
                        continue;
                    }
                } else if body[i..].starts_with("$(") {
                    if let Some(end) = find_matching_paren(&body[i + 2..]) {
                        let cmd = &body[i + 2..i + 2 + end];
                        let val = self.eval_cmd_subst(cmd);
                        out.push_str(&val);
                        i += 2 + end + 1;
                        continue;
                    }
                } else if body[i..].starts_with("${") {
                    if let Some(end) = body[i + 2..].find('}') {
                        let inner = &body[i..i + 2 + end + 1];
                        if let Ok(toks) = lex(inner) {
                            if let Some(super::lexer::Token::Word(w)) = toks.first() {
                                out.push_str(&self.expand_word_single(w)?);
                                i += 2 + end + 1;
                                continue;
                            }
                        }
                    }
                } else if i + 1 < bytes.len()
                    && (bytes[i + 1].is_ascii_alphabetic()
                        || bytes[i + 1] == b'_'
                        || bytes[i + 1].is_ascii_digit()
                        || matches!(bytes[i + 1], b'?' | b'$' | b'#' | b'@' | b'*'))
                {
                    let start = i + 1;
                    let mut end = start + 1;
                    if bytes[start].is_ascii_alphabetic() || bytes[start] == b'_' {
                        while end < bytes.len()
                            && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_')
                        {
                            end += 1;
                        }
                    }
                    let name = &body[start..end];
                    let val = self.expand_var(&VarExpansion::Simple(name.to_string()))?;
                    out.push_str(&val);
                    i = end;
                    continue;
                }
            }
            let ch = body[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        Ok(out)
    }

    pub fn expand_word_single(&mut self, word: &Word) -> Result<String, String> {
        let mut out = String::new();
        for (idx, part) in word.parts.iter().enumerate() {
            match part {
                WordPart::Literal(s) => out.push_str(s),
                WordPart::Unquoted(s) => {
                    if idx == 0 && (s == "~" || s.starts_with("~/")) {
                        let home = self
                            .env
                            .get("HOME")
                            .cloned()
                            .unwrap_or_else(|| "/home/user".to_string());
                        if s == "~" {
                            out.push_str(&home);
                        } else {
                            out.push_str(&home);
                            out.push_str(&s[1..]);
                        }
                    } else {
                        out.push_str(s);
                    }
                }
                WordPart::DoubleQuoted(inner) => {
                    out.push_str(&self.expand_word_single(&Word::new(inner.clone()))?);
                }
                WordPart::Var(v) => {
                    out.push_str(&self.expand_var(v)?);
                }
                WordPart::Arith(expr) => {
                    let val = self.eval_arith(expr)?;
                    out.push_str(&val.to_string());
                }
                WordPart::CmdSubst(cmd) => {
                    out.push_str(&self.eval_cmd_subst(cmd));
                }
            }
        }
        Ok(out)
    }

    pub fn expand_words(&mut self, words: &[Word]) -> Result<Vec<String>, String> {
        let mut out = Vec::new();
        for w in words {
            // Special case: `"$@"` expands to one argument per positional parameter (or 0 if empty).
            if w.parts.len() == 1 {
                if let WordPart::DoubleQuoted(inner) = &w.parts[0] {
                    if inner.len() == 1 {
                        if let WordPart::Var(VarExpansion::Simple(n)) = &inner[0] {
                            if n == "@" {
                                out.extend(self.args.iter().cloned());
                                continue;
                            }
                        }
                    }
                }
            }

            // Build fields respecting IFS word splitting only for unquoted expansions.
            let ifs = self
                .env
                .get("IFS")
                .cloned()
                .unwrap_or_else(|| " \t\n".to_string());

            let mut fields: Vec<(String, bool)> = vec![(String::new(), false)];
            let mut has_quoted_empty = false;

            for (idx, part) in w.parts.iter().enumerate() {
                match part {
                    WordPart::Literal(s) => {
                        has_quoted_empty = true;
                        fields.last_mut().unwrap().0.push_str(s);
                    }
                    WordPart::DoubleQuoted(inner) => {
                        has_quoted_empty = true;
                        let s = self.expand_word_single(&Word::new(inner.clone()))?;
                        fields.last_mut().unwrap().0.push_str(&s);
                    }
                    WordPart::Unquoted(s) => {
                        let expanded = if idx == 0 && (s == "~" || s.starts_with("~/")) {
                            let home = self
                                .env
                                .get("HOME")
                                .cloned()
                                .unwrap_or_else(|| "/home/user".to_string());
                            if s == "~" {
                                home
                            } else {
                                format!("{}{}", home, &s[1..])
                            }
                        } else {
                            s.clone()
                        };
                        let has_glob =
                            expanded.contains('*') || expanded.contains('?') || expanded.contains('[');
                        let last = fields.last_mut().unwrap();
                        last.0.push_str(&expanded);
                        if has_glob {
                            last.1 = true;
                        }
                    }
                    WordPart::Var(VarExpansion::Simple(n)) if n == "@" || n == "*" => {
                        for (i, arg) in self.args.iter().enumerate() {
                            if i > 0 {
                                fields.push((String::new(), false));
                            }
                            let has_glob = arg.contains('*') || arg.contains('?') || arg.contains('[');
                            let last = fields.last_mut().unwrap();
                            last.0.push_str(arg);
                            if has_glob {
                                last.1 = true;
                            }
                        }
                    }
                    WordPart::Var(v) => {
                        let s = self.expand_var(v)?;
                        split_into_fields(&s, &ifs, &mut fields);
                    }
                    WordPart::Arith(expr) => {
                        let val = self.eval_arith(expr)?;
                        fields.last_mut().unwrap().0.push_str(&val.to_string());
                    }
                    WordPart::CmdSubst(cmd) => {
                        let s = self.eval_cmd_subst(cmd);
                        split_into_fields(&s, &ifs, &mut fields);
                    }
                }
            }

            for (field, may_glob) in fields {
                if field.is_empty() && !has_quoted_empty {
                    continue;
                }
                if may_glob && !self.options.noglob {
                    let matches = self.fs.glob_expand(&self.cwd, &field);
                    if !matches.is_empty() {
                        out.extend(matches);
                        continue;
                    }
                }
                out.push(field);
            }
        }
        Ok(out)
    }

    fn eval_cmd_subst(&mut self, cmd: &str) -> String {
        let mut child = self.fork_subshell();
        let res = child.exec(cmd);
        self.fs = child.fs;
        self.exit_code = res.exit_code;
        res.stdout.trim_end_matches('\n').to_string()
    }

    fn expand_var(&mut self, exp: &VarExpansion) -> Result<String, String> {
        match exp {
            VarExpansion::Simple(name) => match self.get_var(name) {
                Some(v) => Ok(v),
                None => {
                    if self.options.nounset {
                        Err(format!("{}: unbound variable", name))
                    } else {
                        Ok(String::new())
                    }
                }
            },
            VarExpansion::Length(name) => {
                if name == "@" || name == "*" {
                    return Ok(self.args.len().to_string());
                }
                match self.get_var(name) {
                    Some(v) => Ok(v.chars().count().to_string()),
                    None => {
                        if self.options.nounset {
                            Err(format!("{}: unbound variable", name))
                        } else {
                            Ok("0".to_string())
                        }
                    }
                }
            }
            VarExpansion::Default {
                name,
                op,
                colon,
                word,
            } => {
                let current = self.get_var(name);
                let is_set = match &current {
                    Some(v) if *colon => !v.is_empty(),
                    Some(_) => true,
                    None => false,
                };
                match op {
                    VarOp::UseDefault => {
                        if is_set {
                            Ok(current.unwrap_or_default())
                        } else {
                            self.expand_word_single(word)
                        }
                    }
                    VarOp::AssignDefault => {
                        if is_set {
                            Ok(current.unwrap_or_default())
                        } else {
                            let val = self.expand_word_single(word)?;
                            self.set_var(name, val.clone());
                            Ok(val)
                        }
                    }
                    VarOp::UseAlternate => {
                        if is_set {
                            self.expand_word_single(word)
                        } else {
                            Ok(String::new())
                        }
                    }
                    VarOp::ErrorIfUnset => {
                        if is_set {
                            Ok(current.unwrap_or_default())
                        } else {
                            let msg = self.expand_word_single(word)?;
                            if msg.is_empty() {
                                Err(format!("{}: parameter null or not set", name))
                            } else {
                                Err(format!("{}: {}", name, msg))
                            }
                        }
                    }
                }
            }
            VarExpansion::Strip {
                name,
                suffix,
                longest,
                pattern,
            } => {
                let val = self.get_var(name).unwrap_or_default();
                let pat = self.expand_word_single(pattern)?;
                Ok(strip_pattern(&val, &pat, *suffix, *longest))
            }
            VarExpansion::Replace {
                name,
                mode,
                pattern,
                replacement,
            } => {
                let val = self.get_var(name).unwrap_or_default();
                let pat = self.expand_word_single(pattern)?;
                let rep = self.expand_word_single(replacement)?;
                Ok(replace_pattern(&val, &pat, &rep, mode))
            }
            VarExpansion::Slice {
                name,
                offset,
                length,
            } => {
                let val = self.get_var(name).unwrap_or_default();
                let chars: Vec<char> = val.chars().collect();
                let total = chars.len() as i64;
                let mut off = self.eval_arith(offset)?;
                if off < 0 {
                    off = total + off;
                }
                if off < 0 || off >= total {
                    return Ok(String::new());
                }
                let start = off as usize;
                let end = match length {
                    None => chars.len(),
                    Some(len_expr) => {
                        let l = self.eval_arith(len_expr)?;
                        if l < 0 {
                            let target = total + l;
                            if target <= off {
                                start
                            } else {
                                target as usize
                            }
                        } else {
                            (start + l as usize).min(chars.len())
                        }
                    }
                };
                Ok(chars[start..end].iter().collect())
            }
        }
    }

    pub fn eval_arith(&mut self, expr: &str) -> Result<i64, String> {
        let expanded = self.expand_arith_vars(expr)?;
        let mut parser = ArithParser::new(&expanded, self);
        let val = parser.parse_comma()?;
        parser.skip_ws();
        if parser.pos < parser.src.len() {
            return Err(format!(
                "arithmetic syntax error near '{}'",
                &expanded[parser.pos..]
            ));
        }
        Ok(val)
    }

    fn expand_arith_vars(&mut self, expr: &str) -> Result<String, String> {
        let mut out = String::new();
        let bytes = expr.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'$' {
                if expr[i..].starts_with("$(") {
                    if let Some(end) = find_matching_paren(&expr[i + 2..]) {
                        let cmd = &expr[i + 2..i + 2 + end];
                        out.push_str(&self.eval_cmd_subst(cmd));
                        i += 2 + end + 1;
                        continue;
                    }
                } else if expr[i..].starts_with("${") {
                    if let Some(end) = expr[i + 2..].find('}') {
                        let inner = &expr[i..i + 2 + end + 1];
                        if let Ok(toks) = lex(inner) {
                            if let Some(super::lexer::Token::Word(w)) = toks.first() {
                                out.push_str(&self.expand_word_single(w)?);
                                i += 2 + end + 1;
                                continue;
                            }
                        }
                    }
                } else if i + 1 < bytes.len()
                    && (bytes[i + 1].is_ascii_alphabetic()
                        || bytes[i + 1] == b'_'
                        || bytes[i + 1].is_ascii_digit()
                        || matches!(bytes[i + 1], b'?' | b'$' | b'#'))
                {
                    let start = i + 1;
                    let mut end = start + 1;
                    if bytes[start].is_ascii_alphabetic() || bytes[start] == b'_' {
                        while end < bytes.len()
                            && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_')
                        {
                            end += 1;
                        }
                    }
                    let name = &expr[start..end];
                    let val = self.get_var(name).unwrap_or_else(|| "0".to_string());
                    out.push_str(&val);
                    i = end;
                    continue;
                }
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        Ok(out)
    }
}

fn split_into_fields(s: &str, ifs: &str, fields: &mut Vec<(String, bool)>) {
    if ifs.is_empty() {
        let has_glob = s.contains('*') || s.contains('?') || s.contains('[');
        let last = fields.last_mut().unwrap();
        last.0.push_str(s);
        if has_glob {
            last.1 = true;
        }
        return;
    }
    let ifs_chars: Vec<char> = ifs.chars().collect();
    let mut in_word = false;
    let mut first_piece = true;
    for ch in s.chars() {
        if ifs_chars.contains(&ch) {
            if in_word {
                fields.push((String::new(), false));
                in_word = false;
            }
        } else {
            if !in_word && !first_piece && !fields.last().unwrap().0.is_empty() {
                fields.push((String::new(), false));
            }
            let last = fields.last_mut().unwrap();
            last.0.push(ch);
            if matches!(ch, '*' | '?' | '[') {
                last.1 = true;
            }
            in_word = true;
            first_piece = false;
        }
    }
}

fn find_matching_paren(s: &str) -> Option<usize> {
    let mut depth = 1usize;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

fn strip_pattern(val: &str, pat: &str, suffix: bool, longest: bool) -> String {
    let indices: Vec<usize> = val
        .char_indices()
        .map(|(i, _)| i)
        .chain(std::iter::once(val.len()))
        .collect();

    if !suffix {
        if longest {
            for &idx in indices.iter().rev() {
                if glob_match(pat, &val[..idx]) {
                    return val[idx..].to_string();
                }
            }
        } else {
            for &idx in &indices {
                if glob_match(pat, &val[..idx]) {
                    return val[idx..].to_string();
                }
            }
        }
    } else if longest {
        for &idx in &indices {
            if glob_match(pat, &val[idx..]) {
                return val[..idx].to_string();
            }
        }
    } else {
        for &idx in indices.iter().rev() {
            if glob_match(pat, &val[idx..]) {
                return val[..idx].to_string();
            }
        }
    }
    val.to_string()
}

fn replace_pattern(val: &str, pat: &str, rep: &str, mode: &ReplaceMode) -> String {
    if pat.is_empty() {
        return val.to_string();
    }
    let indices: Vec<usize> = val
        .char_indices()
        .map(|(i, _)| i)
        .chain(std::iter::once(val.len()))
        .collect();

    match mode {
        ReplaceMode::Prefix => {
            for &end in indices.iter().rev() {
                if glob_match(pat, &val[..end]) {
                    return format!("{}{}", rep, &val[end..]);
                }
            }
            val.to_string()
        }
        ReplaceMode::Suffix => {
            for &start in &indices {
                if glob_match(pat, &val[start..]) {
                    return format!("{}{}", &val[..start], rep);
                }
            }
            val.to_string()
        }
        ReplaceMode::First | ReplaceMode::All => {
            let mut out = String::new();
            let mut pos_idx = 0usize;
            while pos_idx < indices.len() - 1 {
                let start = indices[pos_idx];
                let mut matched_end = None;
                for end_idx in (pos_idx + 1..indices.len()).rev() {
                    let end = indices[end_idx];
                    if glob_match(pat, &val[start..end]) {
                        matched_end = Some(end_idx);
                        break;
                    }
                }
                if let Some(end_idx) = matched_end {
                    out.push_str(rep);
                    pos_idx = end_idx;
                    if *mode == ReplaceMode::First {
                        out.push_str(&val[indices[pos_idx]..]);
                        return out;
                    }
                } else {
                    out.push_str(&val[start..indices[pos_idx + 1]]);
                    pos_idx += 1;
                }
            }
            out
        }
    }
}

fn parse_int(s: &str) -> Result<i64, String> {
    s.trim()
        .parse::<i64>()
        .map_err(|_| format!("integer expression expected: {}", s))
}

/// Full C/Bash arithmetic expression evaluator.
struct ArithParser<'a> {
    src: &'a [u8],
    pos: usize,
    sess: &'a mut BashSession,
}

impl<'a> ArithParser<'a> {
    fn new(input: &'a str, sess: &'a mut BashSession) -> Self {
        Self {
            src: input.as_bytes(),
            pos: 0,
            sess,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.src.len() && self.src[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn starts_with(&self, s: &[u8]) -> bool {
        self.src[self.pos..].starts_with(s)
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn parse_comma(&mut self) -> Result<i64, String> {
        let mut val = self.parse_assign()?;
        loop {
            self.skip_ws();
            if self.peek() == Some(b',') {
                self.pos += 1;
                val = self.parse_assign()?;
            } else {
                break;
            }
        }
        Ok(val)
    }

    fn parse_assign(&mut self) -> Result<i64, String> {
        self.skip_ws();
        let save = self.pos;
        if let Some(name) = self.try_read_ident() {
            self.skip_ws();
            let op = if self.starts_with(b"<<=") {
                self.pos += 3;
                Some("<<=")
            } else if self.starts_with(b">>=") {
                self.pos += 3;
                Some(">>=")
            } else if self.starts_with(b"+=") {
                self.pos += 2;
                Some("+=")
            } else if self.starts_with(b"-=") {
                self.pos += 2;
                Some("-=")
            } else if self.starts_with(b"*=") {
                self.pos += 2;
                Some("*=")
            } else if self.starts_with(b"/=") {
                self.pos += 2;
                Some("/=")
            } else if self.starts_with(b"%=") {
                self.pos += 2;
                Some("%=")
            } else if self.starts_with(b"&=") {
                self.pos += 2;
                Some("&=")
            } else if self.starts_with(b"^=") {
                self.pos += 2;
                Some("^=")
            } else if self.starts_with(b"|=") {
                self.pos += 2;
                Some("|=")
            } else if self.peek() == Some(b'=') && !self.starts_with(b"==") {
                self.pos += 1;
                Some("=")
            } else {
                None
            };

            if let Some(op) = op {
                let rhs = self.parse_assign()?;
                let cur = self.read_var_int(&name);
                let res = match op {
                    "=" => rhs,
                    "+=" => cur.wrapping_add(rhs),
                    "-=" => cur.wrapping_sub(rhs),
                    "*=" => cur.wrapping_mul(rhs),
                    "/=" => {
                        if rhs == 0 {
                            return Err("division by 0".to_string());
                        }
                        cur.wrapping_div(rhs)
                    }
                    "%=" => {
                        if rhs == 0 {
                            return Err("division by 0".to_string());
                        }
                        cur.wrapping_rem(rhs)
                    }
                    "<<=" => cur.wrapping_shl(rhs as u32),
                    ">>=" => cur.wrapping_shr(rhs as u32),
                    "&=" => cur & rhs,
                    "^=" => cur ^ rhs,
                    "|=" => cur | rhs,
                    _ => rhs,
                };
                self.sess.set_var(&name, res.to_string());
                return Ok(res);
            }
        }
        self.pos = save;
        self.parse_ternary()
    }

    fn parse_ternary(&mut self) -> Result<i64, String> {
        let cond = self.parse_log_or()?;
        self.skip_ws();
        if self.peek() == Some(b'?') {
            self.pos += 1;
            let then_val = self.parse_comma()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err("expected ':' in ternary expression".to_string());
            }
            self.pos += 1;
            let else_val = self.parse_ternary()?;
            Ok(if cond != 0 { then_val } else { else_val })
        } else {
            Ok(cond)
        }
    }

    fn parse_log_or(&mut self) -> Result<i64, String> {
        let mut left = self.parse_log_and()?;
        loop {
            self.skip_ws();
            if self.starts_with(b"||") {
                self.pos += 2;
                let right = self.parse_log_and()?;
                left = if left != 0 || right != 0 { 1 } else { 0 };
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_log_and(&mut self) -> Result<i64, String> {
        let mut left = self.parse_bit_or()?;
        loop {
            self.skip_ws();
            if self.starts_with(b"&&") {
                self.pos += 2;
                let right = self.parse_bit_or()?;
                left = if left != 0 && right != 0 { 1 } else { 0 };
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_bit_or(&mut self) -> Result<i64, String> {
        let mut left = self.parse_bit_xor()?;
        loop {
            self.skip_ws();
            if self.peek() == Some(b'|') && !self.starts_with(b"||") && !self.starts_with(b"|=") {
                self.pos += 1;
                left |= self.parse_bit_xor()?;
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_bit_xor(&mut self) -> Result<i64, String> {
        let mut left = self.parse_bit_and()?;
        loop {
            self.skip_ws();
            if self.peek() == Some(b'^') && !self.starts_with(b"^=") {
                self.pos += 1;
                left ^= self.parse_bit_and()?;
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_bit_and(&mut self) -> Result<i64, String> {
        let mut left = self.parse_eq()?;
        loop {
            self.skip_ws();
            if self.peek() == Some(b'&') && !self.starts_with(b"&&") && !self.starts_with(b"&=") {
                self.pos += 1;
                left &= self.parse_eq()?;
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_eq(&mut self) -> Result<i64, String> {
        let mut left = self.parse_rel()?;
        loop {
            self.skip_ws();
            if self.starts_with(b"==") {
                self.pos += 2;
                let right = self.parse_rel()?;
                left = if left == right { 1 } else { 0 };
            } else if self.starts_with(b"!=") {
                self.pos += 2;
                let right = self.parse_rel()?;
                left = if left != right { 1 } else { 0 };
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_rel(&mut self) -> Result<i64, String> {
        let mut left = self.parse_shift()?;
        loop {
            self.skip_ws();
            if self.starts_with(b"<=") {
                self.pos += 2;
                let right = self.parse_shift()?;
                left = if left <= right { 1 } else { 0 };
            } else if self.starts_with(b">=") {
                self.pos += 2;
                let right = self.parse_shift()?;
                left = if left >= right { 1 } else { 0 };
            } else if self.peek() == Some(b'<') && !self.starts_with(b"<<") {
                self.pos += 1;
                let right = self.parse_shift()?;
                left = if left < right { 1 } else { 0 };
            } else if self.peek() == Some(b'>') && !self.starts_with(b">>") {
                self.pos += 1;
                let right = self.parse_shift()?;
                left = if left > right { 1 } else { 0 };
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_shift(&mut self) -> Result<i64, String> {
        let mut left = self.parse_add()?;
        loop {
            self.skip_ws();
            if self.starts_with(b"<<") && !self.starts_with(b"<<=") {
                self.pos += 2;
                let right = self.parse_add()?;
                left = left.wrapping_shl(right as u32);
            } else if self.starts_with(b">>") && !self.starts_with(b">>=") {
                self.pos += 2;
                let right = self.parse_add()?;
                left = left.wrapping_shr(right as u32);
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_add(&mut self) -> Result<i64, String> {
        let mut left = self.parse_mul()?;
        loop {
            self.skip_ws();
            if self.peek() == Some(b'+') && !self.starts_with(b"++") && !self.starts_with(b"+=") {
                self.pos += 1;
                left = left.wrapping_add(self.parse_mul()?);
            } else if self.peek() == Some(b'-')
                && !self.starts_with(b"--")
                && !self.starts_with(b"-=")
            {
                self.pos += 1;
                left = left.wrapping_sub(self.parse_mul()?);
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_mul(&mut self) -> Result<i64, String> {
        let mut left = self.parse_pow()?;
        loop {
            self.skip_ws();
            if self.peek() == Some(b'*') && !self.starts_with(b"**") && !self.starts_with(b"*=") {
                self.pos += 1;
                left = left.wrapping_mul(self.parse_pow()?);
            } else if self.peek() == Some(b'/') && !self.starts_with(b"/=") {
                self.pos += 1;
                let right = self.parse_pow()?;
                if right == 0 {
                    return Err("division by 0".to_string());
                }
                left = left.wrapping_div(right);
            } else if self.peek() == Some(b'%') && !self.starts_with(b"%=") {
                self.pos += 1;
                let right = self.parse_pow()?;
                if right == 0 {
                    return Err("division by 0".to_string());
                }
                left = left.wrapping_rem(right);
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_pow(&mut self) -> Result<i64, String> {
        let base = self.parse_unary()?;
        self.skip_ws();
        if self.starts_with(b"**") {
            self.pos += 2;
            let exp = self.parse_pow()?;
            if exp < 0 {
                return Err("exponent less than 0".to_string());
            }
            Ok(base.wrapping_pow(exp as u32))
        } else {
            Ok(base)
        }
    }

    fn parse_unary(&mut self) -> Result<i64, String> {
        self.skip_ws();
        if self.starts_with(b"++") {
            self.pos += 2;
            self.skip_ws();
            let name = self
                .try_read_ident()
                .ok_or_else(|| "expected variable after ++".to_string())?;
            let val = self.read_var_int(&name).wrapping_add(1);
            self.sess.set_var(&name, val.to_string());
            return Ok(val);
        }
        if self.starts_with(b"--") {
            self.pos += 2;
            self.skip_ws();
            let name = self
                .try_read_ident()
                .ok_or_else(|| "expected variable after --".to_string())?;
            let val = self.read_var_int(&name).wrapping_sub(1);
            self.sess.set_var(&name, val.to_string());
            return Ok(val);
        }
        match self.peek() {
            Some(b'+') => {
                self.pos += 1;
                self.parse_unary()
            }
            Some(b'-') => {
                self.pos += 1;
                Ok(self.parse_unary()?.wrapping_neg())
            }
            Some(b'!') => {
                self.pos += 1;
                Ok(if self.parse_unary()? == 0 { 1 } else { 0 })
            }
            Some(b'~') => {
                self.pos += 1;
                Ok(!self.parse_unary()?)
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Result<i64, String> {
        self.skip_ws();
        let Some(b) = self.peek() else {
            return Ok(0);
        };
        if b == b'(' {
            self.pos += 1;
            let val = self.parse_comma()?;
            self.skip_ws();
            if self.peek() != Some(b')') {
                return Err("expected ')' in arithmetic expression".to_string());
            }
            self.pos += 1;
            return Ok(val);
        }
        if b.is_ascii_digit() {
            return self.read_number();
        }
        if let Some(name) = self.try_read_ident() {
            let val = self.read_var_int(&name);
            self.skip_ws();
            if self.starts_with(b"++") {
                self.pos += 2;
                self.sess.set_var(&name, val.wrapping_add(1).to_string());
            } else if self.starts_with(b"--") {
                self.pos += 2;
                self.sess.set_var(&name, val.wrapping_sub(1).to_string());
            }
            return Ok(val);
        }
        Err(format!("unexpected token in arithmetic: '{}'", b as char))
    }

    fn read_number(&mut self) -> Result<i64, String> {
        let start = self.pos;
        if self.starts_with(b"0x") || self.starts_with(b"0X") {
            self.pos += 2;
            let hex_start = self.pos;
            while let Some(c) = self.peek() {
                if c.is_ascii_hexdigit() {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            let s = std::str::from_utf8(&self.src[hex_start..self.pos]).unwrap_or("0");
            return i64::from_str_radix(s, 16).map_err(|_| format!("invalid hex number: {}", s));
        }
        while let Some(c) = self.peek() {
            if c.is_ascii_digit() {
                self.pos += 1;
            } else {
                break;
            }
        }
        let s = std::str::from_utf8(&self.src[start..self.pos]).unwrap_or("0");
        if s.len() > 1 && s.starts_with('0') {
            return i64::from_str_radix(&s[1..], 8)
                .map_err(|_| format!("invalid octal number: {}", s));
        }
        s.parse::<i64>()
            .map_err(|_| format!("invalid number: {}", s))
    }

    fn try_read_ident(&mut self) -> Option<String> {
        let b = self.peek()?;
        if !(b.is_ascii_alphabetic() || b == b'_') {
            return None;
        }
        let start = self.pos;
        while let Some(c) = self.peek() {
            if c.is_ascii_alphanumeric() || c == b'_' {
                self.pos += 1;
            } else {
                break;
            }
        }
        Some(
            std::str::from_utf8(&self.src[start..self.pos])
                .unwrap_or("")
                .to_string(),
        )
    }

    fn read_var_int(&self, name: &str) -> i64 {
        self.sess
            .get_var(name)
            .and_then(|v| v.trim().parse::<i64>().ok())
            .unwrap_or(0)
    }
}
