//! Authentic Windows Run Dialog (`Win+R` / `shell32.dll!RunFileDlg`) across
//! Windows 3.1 through Windows 11.

use super::edition::{DialogButton, DialogButtonId, DialogLifecycle, WindowsEdition};

/// Maximum entries kept in the Windows `RunMRU` registry list (`a` through `z`).
pub const RUN_MRU_MAX_ENTRIES: usize = 26;

/// Resolved target produced when the user submits a command in the Run dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunCommandTarget {
    /// Inbox Windows executable or console command (normalized binary path + args).
    Executable {
        image_path: String,
        arguments: String,
        elevated: bool,
        run_minimized: bool,
    },
    /// Microsoft Management Console snap-in (`services.msc`, `devmgmt.msc`, etc.).
    MmcSnapIn {
        snapin_name: String,
        mmc_path: String,
    },
    /// Control Panel applet (`desk.cpl`, `appwiz.cpl`, etc.).
    ControlPanelApplet {
        applet: String,
        control_path: String,
    },
    /// Web or protocol URL (`http://`, `https://`, `ftp://`, `mailto:`, `www.`).
    Url(String),
    /// UNC network share or host path (`\\server\share`).
    UncPath(String),
    /// Local drive or directory path (`C:\Windows`, `D:`, `.`, `..`).
    DriveOrFolderPath(String),
    /// Special Windows shell namespace path (`shell:startup`, `shell:desktop`).
    ShellNamespace(String),
}

/// Error returned when a Run dialog submission fails to resolve.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunDialogError {
    pub command: String,
    pub message: String,
}

/// Interactive state of `shell32.dll!RunFileDlg`.
#[derive(Debug, Clone)]
pub struct RunDialog {
    pub edition: WindowsEdition,
    pub input: String,
    pub mru_history: Vec<String>,
    pub mru_dropdown_open: bool,
    pub selected_mru_index: Option<usize>,
    pub is_elevated: bool,
    pub run_minimized: bool,
    pub run_in_separate_memory_space: bool,
    pub lifecycle: DialogLifecycle,
    pub last_error: Option<RunDialogError>,
}

impl RunDialog {
    /// Create a new Run dialog for the given Windows edition.
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            input: String::new(),
            mru_history: Vec::new(),
            mru_dropdown_open: false,
            selected_mru_index: None,
            is_elevated: !edition.supports_uac(),
            run_minimized: false,
            run_in_separate_memory_space: false,
            lifecycle: DialogLifecycle::Open,
            last_error: None,
        }
    }

    /// Create a Run dialog pre-populated with existing MRU history and elevation state.
    pub fn with_mru(edition: WindowsEdition, mru: Vec<String>, is_elevated: bool) -> Self {
        let mut dlg = Self::new(edition);
        dlg.is_elevated = is_elevated;
        for entry in mru.into_iter().take(RUN_MRU_MAX_ENTRIES) {
            if !entry.trim().is_empty() && !dlg.mru_history.contains(&entry) {
                dlg.mru_history.push(entry);
            }
        }
        if let Some(first) = dlg.mru_history.first() {
            dlg.input = first.clone();
            dlg.selected_mru_index = Some(0);
        }
        dlg
    }

    /// Authentic dialog caption bar text.
    pub const fn title(&self) -> &'static str {
        "Run"
    }

    /// Authentic instruction text shown beside the Run icon.
    pub const fn prompt_text(&self) -> &'static str {
        if self.edition.is_win16() {
            "Type the command line for the program you want to run."
        } else {
            "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you."
        }
    }

    /// Label to the left of the combo box.
    pub const fn input_label(&self) -> &'static str {
        if self.edition.is_win16() {
            "Command Line:"
        } else {
            "Open:"
        }
    }

    /// Administrative privilege notice shown on Vista and later when elevated.
    pub fn admin_privilege_notice(&self) -> Option<&'static str> {
        if self.edition.supports_uac() && self.is_elevated {
            Some("This task will be created with administrative privileges.")
        } else {
            None
        }
    }

    /// Whether the Win3.1 "Run Minimized" checkbox is shown.
    pub const fn shows_run_minimized_checkbox(&self) -> bool {
        self.edition.is_win16()
    }

    /// Footer buttons in authentic left-to-right order.
    pub fn buttons(&self) -> Vec<DialogButton> {
        let can_ok = !self.input.trim().is_empty();
        let mut btns = vec![
            DialogButton::new(DialogButtonId::Ok, "OK", can_ok, true),
            DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
            DialogButton::new(DialogButtonId::Browse, "Browse...", true, false),
        ];
        if self.edition.is_win16() {
            btns.push(DialogButton::new(DialogButtonId::Help, "Help", true, false));
        }
        btns
    }

    /// Update the `Open:` text box.
    pub fn set_input(&mut self, text: impl Into<String>) {
        self.input = text.into();
        self.last_error = None;
    }

    /// Toggle the MRU history dropdown.
    pub fn toggle_mru_dropdown(&mut self) {
        self.mru_dropdown_open = !self.mru_dropdown_open;
    }

    /// Select an entry from the MRU dropdown by index.
    pub fn select_mru(&mut self, index: usize) -> bool {
        if let Some(item) = self.mru_history.get(index).cloned() {
            self.input = item;
            self.selected_mru_index = Some(index);
            self.mru_dropdown_open = false;
            self.last_error = None;
            true
        } else {
            false
        }
    }

    /// Apply a path chosen from the `Browse...` file picker.
    pub fn apply_browse_result(&mut self, path: &str) {
        if path.contains(' ') && !(path.starts_with('"') && path.ends_with('"')) {
            self.input = format!("\"{}\"", path);
        } else {
            self.input = path.to_string();
        }
        self.last_error = None;
    }

    /// Cancel and close the Run dialog.
    pub fn cancel(&mut self) {
        self.mru_dropdown_open = false;
        self.lifecycle = DialogLifecycle::Cancelled;
    }

    /// Record a submitted command into MRU history (most-recent-first, deduplicated).
    fn record_mru(&mut self, raw: &str) {
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        self.mru_history.retain(|x| !x.eq_ignore_ascii_case(&trimmed));
        self.mru_history.insert(0, trimmed);
        if self.mru_history.len() > RUN_MRU_MAX_ENTRIES {
            self.mru_history.truncate(RUN_MRU_MAX_ENTRIES);
        }
        self.selected_mru_index = Some(0);
    }

    /// Submit the current `Open:` input, resolve it, update MRU, and accept the dialog.
    pub fn submit(&mut self) -> Result<RunCommandTarget, RunDialogError> {
        let raw = self.input.trim().to_string();
        if raw.is_empty() {
            let err = RunDialogError {
                command: String::new(),
                message: "Windows cannot find ''. Make sure you typed the name correctly, and then try again.".to_string(),
            };
            self.last_error = Some(err.clone());
            return Err(err);
        }

        match resolve_run_command(&raw, self.edition, self.is_elevated, self.run_minimized) {
            Ok(target) => {
                self.record_mru(&raw);
                self.mru_dropdown_open = false;
                self.last_error = None;
                self.lifecycle = DialogLifecycle::Accepted;
                Ok(target)
            }
            Err(err) => {
                self.last_error = Some(err.clone());
                Err(err)
            }
        }
    }
}

/// Expand standard Windows environment variables found in Run dialog commands.
pub fn expand_env_vars(input: &str, edition: WindowsEdition) -> String {
    let win_dir = if edition == WindowsEdition::WinNt4 || edition == WindowsEdition::Win2000 {
        "C:\\WINNT"
    } else {
        "C:\\Windows"
    };
    let sys_dir = if edition.is_win16() || edition.is_win9x() {
        "C:\\Windows\\System"
    } else if edition == WindowsEdition::WinNt4 || edition == WindowsEdition::Win2000 {
        "C:\\WINNT\\System32"
    } else {
        "C:\\Windows\\System32"
    };
    let comspec = if edition.is_win16() || edition.is_win9x() {
        "C:\\Windows\\COMMAND.COM"
    } else if edition == WindowsEdition::WinNt4 || edition == WindowsEdition::Win2000 {
        "C:\\WINNT\\System32\\cmd.exe"
    } else {
        "C:\\Windows\\System32\\cmd.exe"
    };

    let replacements: [(&str, &str); 8] = [
        ("%windir%", win_dir),
        ("%systemroot%", win_dir),
        ("%systemdrive%", "C:"),
        ("%comspec%", comspec),
        ("%userprofile%", "C:\\Users\\User"),
        ("%appdata%", "C:\\Users\\User\\AppData\\Roaming"),
        ("%temp%", "C:\\Users\\User\\AppData\\Local\\Temp"),
        ("%programfiles%", "C:\\Program Files"),
    ];

    let mut out = input.to_string();
    let lower_orig = out.to_ascii_lowercase();
    if lower_orig.contains('%') {
        for (var, val) in replacements {
            loop {
                let lower = out.to_ascii_lowercase();
                if let Some(pos) = lower.find(var) {
                    out.replace_range(pos..pos + var.len(), val);
                } else {
                    break;
                }
            }
        }
    }
    let _ = sys_dir;
    out
}

/// Split a Run command line into `(program_token, arguments)` handling double quotes.
pub fn split_command_line(raw: &str) -> (String, String) {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix('"') {
        if let Some(end_quote) = rest.find('"') {
            let prog = rest[..end_quote].to_string();
            let args = rest[end_quote + 1..].trim().to_string();
            return (prog, args);
        }
    }
    match s.find(char::is_whitespace) {
        Some(idx) => (s[..idx].to_string(), s[idx..].trim().to_string()),
        None => (s.to_string(), String::new()),
    }
}

/// Resolve a Run dialog command string into a typed `RunCommandTarget`.
pub fn resolve_run_command(
    raw: &str,
    edition: WindowsEdition,
    elevated: bool,
    run_minimized: bool,
) -> Result<RunCommandTarget, RunDialogError> {
    let expanded = expand_env_vars(raw.trim(), edition);
    let trimmed = expanded.trim();
    if trimmed.is_empty() {
        return Err(RunDialogError {
            command: raw.to_string(),
            message: format!(
                "Windows cannot find '{}'. Make sure you typed the name correctly, and then try again.",
                raw
            ),
        });
    }

    let lower = trimmed.to_ascii_lowercase();

    // 1. Shell namespace shortcuts (`shell:startup`, `shell:desktop`, etc.).
    if lower.starts_with("shell:") {
        return Ok(RunCommandTarget::ShellNamespace(trimmed.to_string()));
    }

    // 2. URLs and web addresses.
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ftp://")
        || lower.starts_with("mailto:")
    {
        return Ok(RunCommandTarget::Url(trimmed.to_string()));
    }
    if lower.starts_with("www.") {
        return Ok(RunCommandTarget::Url(format!("http://{}", trimmed)));
    }

    // 3. UNC paths (`\\server\share`).
    if trimmed.starts_with("\\\\") && trimmed.len() > 2 {
        return Ok(RunCommandTarget::UncPath(trimmed.to_string()));
    }

    // 4. Relative folder shortcuts (`.`, `..`, `\`).
    if trimmed == "." || trimmed == ".." || trimmed == "\\" {
        return Ok(RunCommandTarget::DriveOrFolderPath(trimmed.to_string()));
    }

    let (token, args) = split_command_line(trimmed);
    let token_lower = token.to_ascii_lowercase();

    // 5. Explicit drive path (e.g. `C:\Windows\notepad.exe` or `C:\Users` or `D:`).
    let bytes = token.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        if token_lower.ends_with(".exe")
            || token_lower.ends_with(".com")
            || token_lower.ends_with(".bat")
            || token_lower.ends_with(".cmd")
        {
            return Ok(RunCommandTarget::Executable {
                image_path: token,
                arguments: args,
                elevated,
                run_minimized,
            });
        }
        return Ok(RunCommandTarget::DriveOrFolderPath(trimmed.to_string()));
    }

    let win_dir = if edition == WindowsEdition::WinNt4 || edition == WindowsEdition::Win2000 {
        "C:\\WINNT"
    } else {
        "C:\\Windows"
    };
    let sys_dir = if edition.is_win16() || edition.is_win9x() {
        format!("{}\\System", win_dir)
    } else {
        format!("{}\\System32", win_dir)
    };

    // 6. MMC snap-ins (`services.msc`, `devmgmt.msc`, etc.).
    if token_lower.ends_with(".msc") {
        let known_msc = matches!(
            token_lower.as_str(),
            "services.msc"
                | "devmgmt.msc"
                | "compmgmt.msc"
                | "diskmgmt.msc"
                | "eventvwr.msc"
                | "gpedit.msc"
                | "secpol.msc"
                | "lusrmgr.msc"
                | "perfmon.msc"
                | "taskschd.msc"
                | "certmgr.msc"
                | "wf.msc"
                | "fsmgmt.msc"
        );
        if known_msc {
            return Ok(RunCommandTarget::MmcSnapIn {
                snapin_name: token_lower,
                mmc_path: format!("{}\\mmc.exe", sys_dir),
            });
        }
    }

    // 7. Control Panel applets (`desk.cpl`, `appwiz.cpl`, etc.).
    if token_lower.ends_with(".cpl") {
        let known_cpl = matches!(
            token_lower.as_str(),
            "desk.cpl"
                | "appwiz.cpl"
                | "sysdm.cpl"
                | "ncpa.cpl"
                | "inetcpl.cpl"
                | "timedate.cpl"
                | "main.cpl"
                | "mmsys.cpl"
                | "powercfg.cpl"
                | "intl.cpl"
                | "firewall.cpl"
                | "hdwwiz.cpl"
        );
        if known_cpl {
            return Ok(RunCommandTarget::ControlPanelApplet {
                applet: token_lower,
                control_path: format!("{}\\control.exe", sys_dir),
            });
        }
    }

    // 8. Inbox Windows executables and aliases.
    let resolved_exe: Option<String> = match token_lower.as_str() {
        "cmd" | "cmd.exe" => Some(format!("{}\\cmd.exe", sys_dir)),
        "command" | "command.com" => Some(format!("{}\\COMMAND.COM", win_dir)),
        "notepad" | "notepad.exe" => Some(format!("{}\\notepad.exe", sys_dir)),
        "calc" | "calc.exe" => Some(format!("{}\\calc.exe", sys_dir)),
        "control" | "control.exe" => Some(format!("{}\\control.exe", sys_dir)),
        "explorer" | "explorer.exe" => Some(format!("{}\\explorer.exe", win_dir)),
        "taskmgr" | "taskmgr.exe" => Some(format!("{}\\taskmgr.exe", sys_dir)),
        "winver" | "winver.exe" => Some(format!("{}\\winver.exe", sys_dir)),
        "regedit" | "regedit.exe" => Some(format!("{}\\regedit.exe", win_dir)),
        "msconfig" | "msconfig.exe" => Some(format!("{}\\msconfig.exe", sys_dir)),
        "mspaint" | "mspaint.exe" | "pbrush" => Some(format!("{}\\mspaint.exe", sys_dir)),
        "wordpad" | "wordpad.exe" | "write" | "write.exe" => {
            Some("C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe".to_string())
        }
        "charmap" | "charmap.exe" => Some(format!("{}\\charmap.exe", sys_dir)),
        "mstsc" | "mstsc.exe" => Some(format!("{}\\mstsc.exe", sys_dir)),
        "dxdiag" | "dxdiag.exe" => Some(format!("{}\\dxdiag.exe", sys_dir)),
        "powershell" | "powershell.exe" => Some(format!(
            "{}\\WindowsPowerShell\\v1.0\\powershell.exe",
            sys_dir
        )),
        "wt" | "wt.exe" if edition >= WindowsEdition::Win10 => {
            Some("C:\\Users\\User\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe".to_string())
        }
        "progman" | "progman.exe" => Some(format!("{}\\progman.exe", win_dir)),
        "winfile" | "winfile.exe" => Some(format!("{}\\winfile.exe", win_dir)),
        "sndvol" | "sndvol32" | "sndvol.exe" => Some(format!("{}\\SndVol.exe", sys_dir)),
        "cleanmgr" | "cleanmgr.exe" => Some(format!("{}\\cleanmgr.exe", sys_dir)),
        "dfrgui" | "dfrg.msc" | "defrag" => Some(format!("{}\\dfrgui.exe", sys_dir)),
        _ => None,
    };

    if let Some(image_path) = resolved_exe {
        return Ok(RunCommandTarget::Executable {
            image_path,
            arguments: args,
            elevated,
            run_minimized,
        });
    }

    Err(RunDialogError {
        command: raw.to_string(),
        message: format!(
            "Windows cannot find '{}'. Make sure you typed the name correctly, and then try again.",
            raw
        ),
    })
}
