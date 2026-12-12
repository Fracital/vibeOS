//! `rundll32.exe` and `regsvr32.exe` command-line parsers and built-in dispatchers.
//!
//! Parses Windows `rundll32.exe <dll>,<entrypoint> [args]` syntax (including
//! quoted paths, ordinal `#N`, and comma/space separators), dispatches standard
//! Windows built-in entrypoints, and implements `regsvr32.exe` COM server
//! registration (`DllRegisterServer`, `DllUnregisterServer`, `DllInstall`) with
//! in-process CLSID/ProgID/TypeLib tracking.

use std::collections::BTreeMap;

use super::reg_cli::{RegStore, RegValue};

/// Errors produced by `rundll32.exe` or `regsvr32.exe` parsing and dispatch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunDllError {
    EmptyCommandLine,
    MissingEntryPoint,
    InvalidOrdinal(String),
    MissingDllPath,
    InvalidSwitch(String),
    InvalidSwitchCombination(String),
    ServerNotFound(String),
    EntryPointNotSupported(String),
}

/// Entrypoint target for `rundll32.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunDllEntryPoint {
    Named(String),
    Ordinal(u16),
}

/// Parsed `rundll32.exe` invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunDllCommand {
    pub dll_path: String,
    pub entry_point: RunDllEntryPoint,
    pub args: String,
}

/// Concrete system action produced by dispatching a `rundll32.exe` command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunDllAction {
    /// `shell32.dll,Control_RunDLL <applet>[,<page>[,<args>]]`
    OpenControlPanel {
        applet: String,
        page: Option<String>,
        args: String,
    },
    /// `shell32.dll,OpenAs_RunDLL <path>`
    OpenWithDialog { target_path: String },
    /// `shell32.dll,SHHelpShortcuts_RunDLL <verb> [args]`
    ShellHelpShortcut { verb: String, args: String },
    /// `url.dll,FileProtocolHandler <url_or_path>`
    OpenFileOrUrl { target: String },
    /// `user32.dll,LockWorkStation`
    LockWorkStation,
    /// `powrprof.dll,SetSuspendState <hibernate>,<force>,<disable_wake>`
    SuspendSystem {
        hibernate: bool,
        force: bool,
        disable_wake: bool,
    },
    /// `advpack.dll,LaunchINFSection <inf>,<section>[,<flags>[,<reboot>]]`
    LaunchInfSection {
        inf_path: String,
        section: String,
        flags: u32,
        reboot_mode: String,
    },
    /// Non-built-in DLL/entrypoint for host or guest loader execution.
    CustomEntry {
        dll_path: String,
        entry_point: RunDllEntryPoint,
        args: String,
    },
}

/// Strips an optional leading `rundll32` / `rundll32.exe` (or full path ending in it).
fn strip_leading_exe<'a>(input: &'a str, exe_stem: &str) -> &'a str {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return trimmed;
    }
    let (token, rest) = if let Some(after_open) = trimmed.strip_prefix('"') {
        if let Some(close_idx) = after_open.find('"') {
            (&after_open[..close_idx], &after_open[close_idx + 1..])
        } else {
            return trimmed;
        }
    } else {
        match trimmed.find(|c: char| c.is_ascii_whitespace()) {
            Some(pos) => (&trimmed[..pos], &trimmed[pos..]),
            None => (trimmed, ""),
        }
    };

    let base = token
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(token)
        .to_ascii_lowercase();
    let exe_full = format!("{}.exe", exe_stem);
    if base == exe_stem || base == exe_full {
        rest.trim_start()
    } else {
        trimmed
    }
}

/// Parses a `rundll32.exe` command line of the form:
/// `[rundll32.exe] <dll>,<entrypoint> [args]` or `[rundll32.exe] <dll> <entrypoint> [args]`.
///
/// Handles quoted DLL paths, spaces around the comma separator, and ordinal entrypoints (`#N`).
pub fn parse_rundll32_cmdline(cmdline: &str) -> Result<RunDllCommand, RunDllError> {
    let input = strip_leading_exe(cmdline, "rundll32");
    if input.is_empty() {
        return Err(RunDllError::EmptyCommandLine);
    }

    // Extract DLL path (either quoted or delimited by ',' or whitespace).
    let (dll_path, mut rest) = if let Some(after_quote) = input.strip_prefix('"') {
        let Some(end_quote) = after_quote.find('"') else {
            return Err(RunDllError::MissingEntryPoint);
        };
        (
            after_quote[..end_quote].to_string(),
            &after_quote[end_quote + 1..],
        )
    } else {
        let split_pos = input
            .find(|c: char| c == ',' || c.is_ascii_whitespace())
            .ok_or(RunDllError::MissingEntryPoint)?;
        (input[..split_pos].to_string(), &input[split_pos..])
    };

    if dll_path.is_empty() {
        return Err(RunDllError::MissingDllPath);
    }

    // Consume comma and/or whitespace separating DLL path from entrypoint.
    rest = rest.trim_start();
    if let Some(after_comma) = rest.strip_prefix(',') {
        rest = after_comma.trim_start();
    }
    if rest.is_empty() {
        return Err(RunDllError::MissingEntryPoint);
    }

    // Extract entrypoint token (terminated by whitespace).
    let (ep_raw, args_raw) = match rest.find(|c: char| c.is_ascii_whitespace()) {
        Some(pos) => (&rest[..pos], rest[pos..].trim()),
        None => (rest, ""),
    };

    if ep_raw.is_empty() {
        return Err(RunDllError::MissingEntryPoint);
    }

    let entry_point = if let Some(ord_str) = ep_raw.strip_prefix('#') {
        let ord = ord_str
            .parse::<u16>()
            .map_err(|_| RunDllError::InvalidOrdinal(ep_raw.to_string()))?;
        RunDllEntryPoint::Ordinal(ord)
    } else {
        RunDllEntryPoint::Named(ep_raw.to_string())
    };

    Ok(RunDllCommand {
        dll_path,
        entry_point,
        args: args_raw.to_string(),
    })
}

/// Extracts the normalized lowercase DLL stem without directory or `.dll` suffix.
fn normalize_dll_stem(dll_path: &str) -> String {
    let base = dll_path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(dll_path)
        .to_ascii_lowercase();
    base.strip_suffix(".dll").unwrap_or(&base).to_string()
}

/// Strips optional Win32 `A`/`W` ANSI/Unicode entrypoint suffix for built-in matching.
fn normalize_entrypoint_name(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with("_rundlla") || lower.ends_with("_rundllw") {
        lower[..lower.len() - 1].to_string()
    } else {
        lower
    }
}

/// Parses a boolean flag from Windows `rundll32` integer/text arguments (`1`, `true`, `yes`).
fn parse_win_bool(token: &str) -> bool {
    let t = token.trim();
    t == "1" || t.eq_ignore_ascii_case("true") || t.eq_ignore_ascii_case("yes")
}

/// Dispatcher for `rundll32.exe` built-ins with an action history log.
#[derive(Debug, Clone, Default)]
pub struct RunDllDispatcher {
    history: Vec<RunDllAction>,
}

impl RunDllDispatcher {
    /// Creates a new `rundll32.exe` dispatcher.
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns all actions dispatched so far.
    pub fn history(&self) -> &[RunDllAction] {
        &self.history
    }

    /// Parses and dispatches a raw `rundll32.exe` command line.
    pub fn dispatch_cmdline(&mut self, cmdline: &str) -> Result<RunDllAction, RunDllError> {
        let cmd = parse_rundll32_cmdline(cmdline)?;
        Ok(self.dispatch(&cmd))
    }

    /// Dispatches a parsed [`RunDllCommand`] into a concrete [`RunDllAction`].
    pub fn dispatch(&mut self, cmd: &RunDllCommand) -> RunDllAction {
        let dll = normalize_dll_stem(&cmd.dll_path);
        let action = match (&cmd.entry_point, dll.as_str()) {
            (RunDllEntryPoint::Named(ep), "shell32") => {
                match normalize_entrypoint_name(ep).as_str() {
                    "control_rundll" => {
                        let mut parts = cmd.args.splitn(3, ',');
                        let applet = parts.next().unwrap_or("").trim().to_string();
                        let page = parts
                            .next()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                        let rest = parts.next().unwrap_or("").trim().to_string();
                        RunDllAction::OpenControlPanel {
                            applet,
                            page,
                            args: rest,
                        }
                    }
                    "openas_rundll" => RunDllAction::OpenWithDialog {
                        target_path: cmd.args.trim().trim_matches('"').to_string(),
                    },
                    "shhelpshortcuts_rundll" => {
                        let trimmed = cmd.args.trim();
                        let (verb, rest) = match trimmed.find(|c: char| c.is_ascii_whitespace()) {
                            Some(pos) => (trimmed[..pos].to_string(), trimmed[pos..].trim().to_string()),
                            None => (trimmed.to_string(), String::new()),
                        };
                        RunDllAction::ShellHelpShortcut { verb, args: rest }
                    }
                    _ => RunDllAction::CustomEntry {
                        dll_path: cmd.dll_path.clone(),
                        entry_point: cmd.entry_point.clone(),
                        args: cmd.args.clone(),
                    },
                }
            }
            (RunDllEntryPoint::Named(ep), "url")
                if ep.eq_ignore_ascii_case("FileProtocolHandler")
                    || ep.eq_ignore_ascii_case("FileProtocolHandlerA")
                    || ep.eq_ignore_ascii_case("FileProtocolHandlerW") =>
            {
                RunDllAction::OpenFileOrUrl {
                    target: cmd.args.trim().trim_matches('"').to_string(),
                }
            }
            (RunDllEntryPoint::Named(ep), "user32")
                if ep.eq_ignore_ascii_case("LockWorkStation") =>
            {
                RunDllAction::LockWorkStation
            }
            (RunDllEntryPoint::Named(ep), "powrprof")
                if ep.eq_ignore_ascii_case("SetSuspendState") =>
            {
                // Accepts comma or space separated flags: hibernate, force, disable_wake
                let tokens: Vec<&str> = cmd
                    .args
                    .split(|c: char| c == ',' || c.is_ascii_whitespace())
                    .filter(|s| !s.is_empty())
                    .collect();
                RunDllAction::SuspendSystem {
                    hibernate: tokens.first().copied().map(parse_win_bool).unwrap_or(false),
                    force: tokens.get(1).copied().map(parse_win_bool).unwrap_or(false),
                    disable_wake: tokens.get(2).copied().map(parse_win_bool).unwrap_or(false),
                }
            }
            (RunDllEntryPoint::Named(ep), "advpack")
                if ep.eq_ignore_ascii_case("LaunchINFSection")
                    || ep.eq_ignore_ascii_case("LaunchINFSectionEx") =>
            {
                let mut parts = cmd.args.splitn(4, ',');
                let inf_path = parts
                    .next()
                    .unwrap_or("")
                    .trim()
                    .trim_matches('"')
                    .to_string();
                let section = parts.next().unwrap_or("DefaultInstall").trim().to_string();
                let flags = parts
                    .next()
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .unwrap_or(0);
                let reboot_mode = parts.next().unwrap_or("").trim().to_string();
                RunDllAction::LaunchInfSection {
                    inf_path,
                    section,
                    flags,
                    reboot_mode,
                }
            }
            _ => RunDllAction::CustomEntry {
                dll_path: cmd.dll_path.clone(),
                entry_point: cmd.entry_point.clone(),
                args: cmd.args.clone(),
            },
        };

        self.history.push(action.clone());
        action
    }
}

/// Parsed `regsvr32.exe [/u] [/s] [/n] [/i[:cmdline]] <dll>` command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegSvr32Command {
    pub unregister: bool,
    pub silent: bool,
    pub no_dll_register_server: bool,
    pub call_dll_install: bool,
    pub install_cmdline: Option<String>,
    pub dll_path: String,
}

/// Parses a `regsvr32.exe` command line.
///
/// Supports `/u` (unregister), `/s` (silent), `/n` (skip `DllRegisterServer`/`DllUnregisterServer`,
/// requires `/i`), `/i` or `/i:cmdline` (invoke `DllInstall`), and legacy `/c`.
pub fn parse_regsvr32_cmdline(cmdline: &str) -> Result<RegSvr32Command, RunDllError> {
    let input = strip_leading_exe(cmdline, "regsvr32");
    if input.is_empty() {
        return Err(RunDllError::EmptyCommandLine);
    }

    let tokens = tokenize_regsvr_args(input);
    let mut unregister = false;
    let mut silent = false;
    let mut no_dll_register_server = false;
    let mut call_dll_install = false;
    let mut install_cmdline: Option<String> = None;
    let mut dll_path: Option<String> = None;

    for tok in tokens {
        if let Some(flag_body) = tok.strip_prefix('/').or_else(|| tok.strip_prefix('-')) {
            let lower = flag_body.to_ascii_lowercase();
            if lower == "u" {
                unregister = true;
            } else if lower == "s" {
                silent = true;
            } else if lower == "n" {
                no_dll_register_server = true;
            } else if lower == "c" {
                // Legacy console output switch, accepted and ignored.
            } else if lower == "i" {
                call_dll_install = true;
            } else if let Some(rest) = flag_body.strip_prefix("i:").or_else(|| flag_body.strip_prefix("I:")) {
                call_dll_install = true;
                install_cmdline = Some(rest.trim_matches('"').to_string());
            } else {
                return Err(RunDllError::InvalidSwitch(tok));
            }
        } else if dll_path.is_none() {
            dll_path = Some(tok);
        } else {
            return Err(RunDllError::InvalidSwitch(tok));
        }
    }

    if no_dll_register_server && !call_dll_install {
        return Err(RunDllError::InvalidSwitchCombination(
            "/n cannot be used without /i".to_string(),
        ));
    }

    let dll_path = dll_path.ok_or(RunDllError::MissingDllPath)?;
    Ok(RegSvr32Command {
        unregister,
        silent,
        no_dll_register_server,
        call_dll_install,
        install_cmdline,
        dll_path,
    })
}

fn tokenize_regsvr_args(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut active = false;

    for ch in input.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                active = true;
            }
            c if c.is_ascii_whitespace() && !in_quotes => {
                if active {
                    out.push(std::mem::take(&mut cur));
                    active = false;
                }
            }
            c => {
                cur.push(c);
                active = true;
            }
        }
    }
    if active {
        out.push(cur);
    }
    out
}

/// Registered in-process COM class metadata (`HKCR\CLSID\{...}`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComClassEntry {
    pub clsid: String,
    pub prog_id: Option<String>,
    pub inproc_server32: String,
    pub threading_model: String,
    pub description: String,
}

/// Registered COM TypeLib metadata (`HKCR\TypeLib\{...}`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComTypeLibEntry {
    pub libid: String,
    pub version: String,
    pub path: String,
    pub description: String,
}

/// Descriptor for a COM DLL server that can be registered via `regsvr32.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComServerDescriptor {
    pub dll_name: String,
    pub classes: Vec<ComClassEntry>,
    pub typelibs: Vec<ComTypeLibEntry>,
    pub supports_dll_install: bool,
}

/// Record of an invoked COM server export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComExportCall {
    DllRegisterServer { dll: String },
    DllUnregisterServer { dll: String },
    DllInstall {
        dll: String,
        install: bool,
        cmdline: Option<String>,
    },
}

/// Result of executing a `regsvr32.exe` command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegSvr32Result {
    pub exit_code: i32,
    pub message: String,
    pub silent: bool,
    pub calls_made: Vec<ComExportCall>,
}

/// In-process COM CLSID/ProgID/TypeLib registry managed by `regsvr32.exe`.
#[derive(Debug, Clone, Default)]
pub struct ComRegistry {
    /// Known server descriptors indexed by lowercase DLL filename (e.g. `scrrun.dll`).
    descriptors: BTreeMap<String, ComServerDescriptor>,
    /// Active CLSID -> class metadata (uppercase CLSID key).
    clsids: BTreeMap<String, ComClassEntry>,
    /// Active ProgID (lowercase) -> uppercase CLSID.
    prog_ids: BTreeMap<String, String>,
    /// Active TypeLib LIBID (uppercase) -> TypeLib metadata.
    typelibs: BTreeMap<String, ComTypeLibEntry>,
    /// Chronological log of all `DllRegisterServer`/`DllUnregisterServer`/`DllInstall` calls.
    call_log: Vec<ComExportCall>,
}

impl ComRegistry {
    /// Creates an empty COM registry.
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a COM DLL server descriptor so `regsvr32` knows which CLSIDs/ProgIDs/TypeLibs it exports.
    pub fn register_server_descriptor(&mut self, desc: ComServerDescriptor) {
        let key = desc
            .dll_name
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(&desc.dll_name)
            .to_ascii_lowercase();
        self.descriptors.insert(key, desc);
    }

    /// Looks up a registered COM class by CLSID (case-insensitive).
    pub fn get_clsid(&self, clsid: &str) -> Option<&ComClassEntry> {
        self.clsids.get(&clsid.to_ascii_uppercase())
    }

    /// Resolves a ProgID (case-insensitive) to its registered CLSID.
    pub fn resolve_prog_id(&self, prog_id: &str) -> Option<&str> {
        self.prog_ids
            .get(&prog_id.to_ascii_lowercase())
            .map(|s| s.as_str())
    }

    /// Looks up a registered TypeLib by LIBID (case-insensitive).
    pub fn get_typelib(&self, libid: &str) -> Option<&ComTypeLibEntry> {
        self.typelibs.get(&libid.to_ascii_uppercase())
    }

    /// Returns the history of COM export calls made through `execute_regsvr32`.
    pub fn call_log(&self) -> &[ComExportCall] {
        &self.call_log
    }

    /// Parses and executes a `regsvr32.exe` command line.
    pub fn execute_regsvr32_cmdline(
        &mut self,
        cmdline: &str,
    ) -> Result<RegSvr32Result, RunDllError> {
        let cmd = parse_regsvr32_cmdline(cmdline)?;
        self.execute_regsvr32(&cmd)
    }

    /// Executes a parsed [`RegSvr32Command`], updating CLSID/ProgID/TypeLib tables.
    pub fn execute_regsvr32(
        &mut self,
        cmd: &RegSvr32Command,
    ) -> Result<RegSvr32Result, RunDllError> {
        let dll_key = cmd
            .dll_path
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(&cmd.dll_path)
            .to_ascii_lowercase();

        let desc = self
            .descriptors
            .get(&dll_key)
            .cloned()
            .ok_or_else(|| RunDllError::ServerNotFound(cmd.dll_path.clone()))?;

        let mut calls_made = Vec::new();

        if cmd.unregister {
            if !cmd.no_dll_register_server {
                self.unregister_descriptor(&desc);
                let call = ComExportCall::DllUnregisterServer {
                    dll: cmd.dll_path.clone(),
                };
                self.call_log.push(call.clone());
                calls_made.push(call);
            }
            if cmd.call_dll_install {
                if !desc.supports_dll_install {
                    return Err(RunDllError::EntryPointNotSupported(format!(
                        "{} does not export DllInstall",
                        cmd.dll_path
                    )));
                }
                self.unregister_descriptor(&desc);
                let call = ComExportCall::DllInstall {
                    dll: cmd.dll_path.clone(),
                    install: false,
                    cmdline: cmd.install_cmdline.clone(),
                };
                self.call_log.push(call.clone());
                calls_made.push(call);
            }
        } else {
            if !cmd.no_dll_register_server {
                self.register_descriptor(&desc);
                let call = ComExportCall::DllRegisterServer {
                    dll: cmd.dll_path.clone(),
                };
                self.call_log.push(call.clone());
                calls_made.push(call);
            }
            if cmd.call_dll_install {
                if !desc.supports_dll_install {
                    return Err(RunDllError::EntryPointNotSupported(format!(
                        "{} does not export DllInstall",
                        cmd.dll_path
                    )));
                }
                self.register_descriptor(&desc);
                let call = ComExportCall::DllInstall {
                    dll: cmd.dll_path.clone(),
                    install: true,
                    cmdline: cmd.install_cmdline.clone(),
                };
                self.call_log.push(call.clone());
                calls_made.push(call);
            }
        }

        let verb = if cmd.unregister {
            "DllUnregisterServer"
        } else if cmd.no_dll_register_server {
            "DllInstall"
        } else {
            "DllRegisterServer"
        };

        Ok(RegSvr32Result {
            exit_code: 0,
            message: format!("{} in {} succeeded.", verb, cmd.dll_path),
            silent: cmd.silent,
            calls_made,
        })
    }

    fn register_descriptor(&mut self, desc: &ComServerDescriptor) {
        for cls in &desc.classes {
            let clsid_key = cls.clsid.to_ascii_uppercase();
            if let Some(ref prog_id) = cls.prog_id {
                self.prog_ids
                    .insert(prog_id.to_ascii_lowercase(), clsid_key.clone());
            }
            self.clsids.insert(clsid_key, cls.clone());
        }
        for tl in &desc.typelibs {
            self.typelibs
                .insert(tl.libid.to_ascii_uppercase(), tl.clone());
        }
    }

    fn unregister_descriptor(&mut self, desc: &ComServerDescriptor) {
        for cls in &desc.classes {
            let clsid_key = cls.clsid.to_ascii_uppercase();
            self.clsids.remove(&clsid_key);
            if let Some(ref prog_id) = cls.prog_id {
                self.prog_ids.remove(&prog_id.to_ascii_lowercase());
            }
        }
        for tl in &desc.typelibs {
            self.typelibs.remove(&tl.libid.to_ascii_uppercase());
        }
    }

    /// Writes all currently registered CLSIDs, ProgIDs, and TypeLibs into a [`RegStore`]
    /// under `HKEY_CLASSES_ROOT`.
    pub fn sync_to_reg_store(&self, store: &mut RegStore) {
        for cls in self.clsids.values() {
            let clsid_path = format!("HKCR\\CLSID\\{}", cls.clsid);
            store.set_value(&clsid_path, "", RegValue::Sz(cls.description.clone()));

            let inproc = format!("{}\\InprocServer32", clsid_path);
            store.set_value(&inproc, "", RegValue::Sz(cls.inproc_server32.clone()));
            store.set_value(
                &inproc,
                "ThreadingModel",
                RegValue::Sz(cls.threading_model.clone()),
            );

            if let Some(ref prog_id) = cls.prog_id {
                let prog_clsid = format!("HKCR\\{}\\CLSID", prog_id);
                store.set_value(&prog_clsid, "", RegValue::Sz(cls.clsid.clone()));
                let back_ref = format!("{}\\ProgID", clsid_path);
                store.set_value(&back_ref, "", RegValue::Sz(prog_id.clone()));
            }
        }

        for tl in self.typelibs.values() {
            let tl_ver = format!("HKCR\\TypeLib\\{}\\{}", tl.libid, tl.version);
            store.set_value(&tl_ver, "", RegValue::Sz(tl.description.clone()));
            let tl_win32 = format!("{}\\0\\win32", tl_ver);
            store.set_value(&tl_win32, "", RegValue::Sz(tl.path.clone()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_rundll32_quoted_ordinal_and_separators() {
        let c1 = parse_rundll32_cmdline(
            r#"rundll32.exe "C:\Program Files\Demo App\plugin.dll",#42 --flag=1"#,
        )
        .unwrap();
        assert_eq!(c1.dll_path, r"C:\Program Files\Demo App\plugin.dll");
        assert_eq!(c1.entry_point, RunDllEntryPoint::Ordinal(42));
        assert_eq!(c1.args, "--flag=1");

        let c2 = parse_rundll32_cmdline("user32.dll LockWorkStation").unwrap();
        assert_eq!(c2.dll_path, "user32.dll");
        assert_eq!(
            c2.entry_point,
            RunDllEntryPoint::Named("LockWorkStation".to_string())
        );
        assert_eq!(c2.args, "");

        let c3 = parse_rundll32_cmdline("shell32.dll, Control_RunDLL desk.cpl,,3").unwrap();
        assert_eq!(c3.dll_path, "shell32.dll");
        assert_eq!(
            c3.entry_point,
            RunDllEntryPoint::Named("Control_RunDLL".to_string())
        );
        assert_eq!(c3.args, "desk.cpl,,3");
    }

    #[test]
    fn dispatch_all_builtin_rundll32_entrypoints() {
        let mut d = RunDllDispatcher::new();

        assert_eq!(
            d.dispatch_cmdline("shell32.dll,Control_RunDLL sysdm.cpl,System,3")
                .unwrap(),
            RunDllAction::OpenControlPanel {
                applet: "sysdm.cpl".to_string(),
                page: Some("System".to_string()),
                args: "3".to_string(),
            }
        );

        assert_eq!(
            d.dispatch_cmdline(r#"shell32.dll,OpenAs_RunDLL "C:\Users\test\notes.xyz""#)
                .unwrap(),
            RunDllAction::OpenWithDialog {
                target_path: r"C:\Users\test\notes.xyz".to_string(),
            }
        );

        assert_eq!(
            d.dispatch_cmdline("shell32.dll,SHHelpShortcuts_RunDLL AddPrinter")
                .unwrap(),
            RunDllAction::ShellHelpShortcut {
                verb: "AddPrinter".to_string(),
                args: String::new(),
            }
        );

        assert_eq!(
            d.dispatch_cmdline("url.dll,FileProtocolHandler https://vibeos.dev")
                .unwrap(),
            RunDllAction::OpenFileOrUrl {
                target: "https://vibeos.dev".to_string(),
            }
        );

        assert_eq!(
            d.dispatch_cmdline("user32.dll,LockWorkStation").unwrap(),
            RunDllAction::LockWorkStation
        );

        assert_eq!(
            d.dispatch_cmdline("powrprof.dll,SetSuspendState 1,0,1")
                .unwrap(),
            RunDllAction::SuspendSystem {
                hibernate: true,
                force: false,
                disable_wake: true,
            }
        );

        assert_eq!(
            d.dispatch_cmdline(r#"advpack.dll,LaunchINFSection C:\setup.inf,InstallMain,4,N"#)
                .unwrap(),
            RunDllAction::LaunchInfSection {
                inf_path: r"C:\setup.inf".to_string(),
                section: "InstallMain".to_string(),
                flags: 4,
                reboot_mode: "N".to_string(),
            }
        );

        assert_eq!(d.history().len(), 7);
    }

    #[test]
    fn regsvr32_parse_and_com_registration_lifecycle() {
        // /n without /i must fail.
        assert!(matches!(
            parse_regsvr32_cmdline("regsvr32 /n scrrun.dll"),
            Err(RunDllError::InvalidSwitchCombination(_))
        ));

        let parsed = parse_regsvr32_cmdline(
            r#"regsvr32.exe /s /n /i:"user" "C:\Windows\System32\scrrun.dll""#,
        )
        .unwrap();
        assert!(parsed.silent);
        assert!(parsed.no_dll_register_server);
        assert!(parsed.call_dll_install);
        assert_eq!(parsed.install_cmdline.as_deref(), Some("user"));
        assert_eq!(parsed.dll_path, r"C:\Windows\System32\scrrun.dll");

        let mut com = ComRegistry::new();
        com.register_server_descriptor(ComServerDescriptor {
            dll_name: "scrrun.dll".to_string(),
            classes: vec![ComClassEntry {
                clsid: "{0D43FE01-F093-11CF-8940-00A0C9054228}".to_string(),
                prog_id: Some("Scripting.FileSystemObject".to_string()),
                inproc_server32: r"C:\Windows\System32\scrrun.dll".to_string(),
                threading_model: "Both".to_string(),
                description: "FileSystem Object".to_string(),
            }],
            typelibs: vec![ComTypeLibEntry {
                libid: "{420B2830-E718-11CF-893D-00A0C9054228}".to_string(),
                version: "1.0".to_string(),
                path: r"C:\Windows\System32\scrrun.dll".to_string(),
                description: "Microsoft Scripting Runtime".to_string(),
            }],
            supports_dll_install: true,
        });

        let res = com
            .execute_regsvr32_cmdline(r#"regsvr32 /s C:\Windows\System32\scrrun.dll"#)
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(
            com.resolve_prog_id("Scripting.FileSystemObject"),
            Some("{0D43FE01-F093-11CF-8940-00A0C9054228}")
        );
        assert!(com
            .get_typelib("{420B2830-E718-11CF-893D-00A0C9054228}")
            .is_some());

        // Sync to RegStore and verify HKCR keys.
        let mut store = RegStore::new();
        com.sync_to_reg_store(&mut store);
        assert_eq!(
            store.get_value(
                "HKCR\\Scripting.FileSystemObject\\CLSID",
                ""
            ),
            Some(&RegValue::Sz(
                "{0D43FE01-F093-11CF-8940-00A0C9054228}".to_string()
            ))
        );

        // Unregister with /u /i:cleanup
        let unreg = com
            .execute_regsvr32_cmdline(r#"regsvr32 /u /s /i:cleanup scrrun.dll"#)
            .unwrap();
        assert_eq!(unreg.exit_code, 0);
        assert_eq!(unreg.calls_made.len(), 2);
        assert!(com.resolve_prog_id("Scripting.FileSystemObject").is_none());
        assert!(com
            .get_clsid("{0D43FE01-F093-11CF-8940-00A0C9054228}")
            .is_none());
    }
}
