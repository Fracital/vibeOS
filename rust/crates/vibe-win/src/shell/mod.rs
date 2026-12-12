//! Windows shell (Explorer, Start Menu, Taskbar, Progman), CMD, Control Panel, MSI, and MMC.
//!
//! Zero-dependency Rust implementation compiling cleanly for both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::HashMap;

pub mod cmd;
pub mod control;
pub mod explorer;
pub mod msi;

pub use cmd::{CmdConfig, CmdFsEntry, CmdProcessor, CmdResult, CmdVfs, MemoryVfs};
pub use control::{
    ControlPanelApplet, ControlPanelCategory, ControlPanelHost, ControlPanelViewMode,
    CplInvokeResult, ParsedRundll32, Rundll32DispatchResult, Rundll32Dispatcher,
};
pub use explorer::{
    DesktopGrid, DesktopIcon, ExplorerShell, ProgmanGroup, ProgmanItem, ProgramManager, Rect,
    StartMenuCache, StartMenuTree, TaskbarHit, TaskbarPinnedApp, TaskbarState, TaskbarWindowButton,
    TrayIcon,
};
pub use msi::{
    CFB_SIGNATURE, CfbDirectoryEntry, CfbDocument, CfbHeader, MmcConsole, MmcHost, MmcResultColumn,
    MmcResultPane, MmcResultRow, MmcScopeNode, MmcSnapInId, MmcSnapInMeta, MsiActionMode,
    MsiActionStep, MsiCommandLine, MsiExecutionResult, MsiExitCode, MsiInstaller, MsiPackage,
    MsiPropertyTable, MsiUiLevel, build_cfb, parse_cfb, parse_msi_command_line,
};

/// Windows shell visual and behavioral era.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShellEra {
    Win31,
    Win95,
    Nt4,
    Win98,
    WinMe,
    Win2k,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl ShellEra {
    pub const ALL: &'static [ShellEra] = &[
        ShellEra::Win31,
        ShellEra::Win95,
        ShellEra::Nt4,
        ShellEra::Win98,
        ShellEra::WinMe,
        ShellEra::Win2k,
        ShellEra::WinXp,
        ShellEra::Win7,
        ShellEra::Win81,
        ShellEra::Win10,
        ShellEra::Win11,
    ];

    /// Parse a case-insensitive era identifier (e.g. `"winxp"`, `"Win7"`, `"NT4"`, `"Win8.1"`).
    pub fn parse(input: &str) -> Option<Self> {
        let norm: String = input
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        match norm.as_str() {
            "win31" | "windows31" | "31" | "win311" => Some(Self::Win31),
            "win95" | "windows95" | "95" => Some(Self::Win95),
            "nt4" | "winnt4" | "windowsnt4" | "nt40" => Some(Self::Nt4),
            "win98" | "windows98" | "98" | "win98se" => Some(Self::Win98),
            "winme" | "windowsme" | "me" => Some(Self::WinMe),
            "win2k" | "win2000" | "windows2000" | "2000" | "2k" => Some(Self::Win2k),
            "winxp" | "windowsxp" | "xp" => Some(Self::WinXp),
            "win7" | "windows7" | "7" => Some(Self::Win7),
            "win81" | "windows81" | "81" | "win8" => Some(Self::Win81),
            "win10" | "windows10" | "10" => Some(Self::Win10),
            "win11" | "windows11" | "11" => Some(Self::Win11),
            _ => None,
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Nt4 => "Windows NT 4.0",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::Win2k => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    pub const fn os_version(self) -> &'static str {
        match self {
            Self::Win31 => "3.10.103",
            Self::Win95 => "4.00.950",
            Self::Nt4 => "4.00.1381",
            Self::Win98 => "4.10.2222",
            Self::WinMe => "4.90.3000",
            Self::Win2k => "5.00.2195",
            Self::WinXp => "5.1.2600",
            Self::Win7 => "6.1.7601",
            Self::Win81 => "6.3.9600",
            Self::Win10 => "10.0.19045",
            Self::Win11 => "10.0.22631",
        }
    }

    pub const fn rank(self) -> u8 {
        match self {
            Self::Win31 => 0,
            Self::Win95 => 1,
            Self::Nt4 => 2,
            Self::Win98 => 3,
            Self::WinMe => 4,
            Self::Win2k => 5,
            Self::WinXp => 6,
            Self::Win7 => 7,
            Self::Win81 => 8,
            Self::Win10 => 9,
            Self::Win11 => 10,
        }
    }

    pub const fn uses_progman(self) -> bool {
        matches!(self, Self::Win31)
    }

    pub const fn has_quick_launch(self) -> bool {
        matches!(self, Self::Win98 | Self::WinMe | Self::Win2k | Self::WinXp)
    }

    pub const fn has_start_orb(self) -> bool {
        matches!(self, Self::Win7)
    }

    pub const fn has_centered_taskbar(self) -> bool {
        matches!(self, Self::Win11)
    }

    pub const fn taskbar_height(self) -> u32 {
        match self {
            Self::Win31 => 0,
            Self::Win95 | Self::Nt4 | Self::Win98 | Self::WinMe | Self::Win2k => 28,
            Self::WinXp => 30,
            Self::Win7 | Self::Win81 | Self::Win10 => 40,
            Self::Win11 => 48,
        }
    }
}

/// Kind of entry in a Start Menu, desktop, or folder shell namespace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShellItemKind {
    Application,
    Folder,
    Separator,
    ControlPanel,
    Document,
    SystemCommand,
}

/// A shell item representing an application, submenu folder, document, or system command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellItem {
    pub id: String,
    pub label: String,
    pub icon: String,
    pub kind: ShellItemKind,
    pub target: String,
    pub args: String,
    pub working_dir: String,
    pub pinned: bool,
    pub children: Vec<ShellItem>,
}

impl ShellItem {
    pub fn app(id: &str, label: &str, icon: &str, target: &str) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            icon: icon.to_string(),
            kind: ShellItemKind::Application,
            target: target.to_string(),
            args: String::new(),
            working_dir: String::new(),
            pinned: false,
            children: Vec::new(),
        }
    }

    pub fn app_with_args(id: &str, label: &str, icon: &str, target: &str, args: &str) -> Self {
        let mut item = Self::app(id, label, icon, target);
        item.args = args.to_string();
        item
    }

    pub fn pinned_app(id: &str, label: &str, icon: &str, target: &str) -> Self {
        let mut item = Self::app(id, label, icon, target);
        item.pinned = true;
        item
    }

    pub fn folder(id: &str, label: &str, icon: &str, children: Vec<ShellItem>) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            icon: icon.to_string(),
            kind: ShellItemKind::Folder,
            target: String::new(),
            args: String::new(),
            working_dir: String::new(),
            pinned: false,
            children,
        }
    }

    pub fn system_cmd(id: &str, label: &str, icon: &str, command: &str) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            icon: icon.to_string(),
            kind: ShellItemKind::SystemCommand,
            target: command.to_string(),
            args: String::new(),
            working_dir: String::new(),
            pinned: false,
            children: Vec::new(),
        }
    }

    pub fn separator(id: &str) -> Self {
        Self {
            id: id.to_string(),
            label: String::new(),
            icon: String::new(),
            kind: ShellItemKind::Separator,
            target: String::new(),
            args: String::new(),
            working_dir: String::new(),
            pinned: false,
            children: Vec::new(),
        }
    }
}

/// Action resolved by `ShellExecute` or shell UI dispatch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellAction {
    LaunchExe {
        path: String,
        args: String,
        working_dir: Option<String>,
    },
    RunBatch {
        path: String,
        args: String,
    },
    OpenControlPanel {
        applet: Option<String>,
        sub_index: u32,
        tab: Option<String>,
    },
    RunDll {
        dll: String,
        entry_point: String,
        args: String,
    },
    RunMsi {
        package: String,
        action: String,
        args: String,
    },
    OpenMmc {
        snapin: String,
    },
    OpenHelp {
        path: String,
        compiled_html: bool,
    },
    OpenFolder {
        path: String,
    },
    OpenUrl {
        url: String,
    },
    SystemCommand {
        command: String,
    },
}

/// File association entry mapping an extension and ProgID to shell verb commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileAssocEntry {
    pub extension: String,
    pub prog_id: String,
    pub description: String,
    pub default_exe: String,
    pub open_command: String,
    pub edit_command: Option<String>,
    pub print_command: Option<String>,
    pub icon: String,
}

/// Windows file association table (`HKCR` / `ASSOC` / `FTYPE` / `ShellExecute` dispatch).
#[derive(Debug, Clone)]
pub struct FileAssocTable {
    by_ext: HashMap<String, FileAssocEntry>,
    by_prog_id: HashMap<String, String>,
}

impl Default for FileAssocTable {
    fn default() -> Self {
        Self::new_default()
    }
}

impl FileAssocTable {
    pub fn new_empty() -> Self {
        Self {
            by_ext: HashMap::new(),
            by_prog_id: HashMap::new(),
        }
    }

    /// Create a table seeded with standard Windows file associations.
    pub fn new_default() -> Self {
        let mut table = Self::new_empty();
        let defaults = [
            (".exe", "exefile", "Application", "", "\"%1\" %*", None, "application-x-executable"),
            (".com", "comfile", "MS-DOS Application", "", "\"%1\" %*", None, "application-x-executable"),
            (".bat", "batfile", "Windows Batch File", "cmd.exe", "cmd.exe /c \"%1\" %*", Some("notepad.exe \"%1\""), "utilities-terminal"),
            (".cmd", "cmdfile", "Windows Command Script", "cmd.exe", "cmd.exe /c \"%1\" %*", Some("notepad.exe \"%1\""), "utilities-terminal"),
            (".txt", "txtfile", "Text Document", "notepad.exe", "notepad.exe \"%1\"", Some("notepad.exe \"%1\""), "accessories-text-editor"),
            (".ini", "inifile", "Configuration Settings", "notepad.exe", "notepad.exe \"%1\"", Some("notepad.exe \"%1\""), "accessories-text-editor"),
            (".log", "txtfile", "Text Document", "notepad.exe", "notepad.exe \"%1\"", Some("notepad.exe \"%1\""), "accessories-text-editor"),
            (".rtf", "rtffile", "Rich Text Format", "wordpad.exe", "wordpad.exe \"%1\"", Some("wordpad.exe \"%1\""), "x-office-document"),
            (".hlp", "hlpfile", "Windows Help File", "winhlp32.exe", "winhlp32.exe \"%1\"", None, "help-browser"),
            (".chm", "chm.file", "Compiled HTML Help File", "hh.exe", "hh.exe \"%1\"", None, "help-browser"),
            (".cpl", "cplfile", "Control Panel Extension", "control.exe", "rundll32.exe shell32.dll,Control_RunDLL \"%1\",%*", None, "preferences-system"),
            (".msc", "MSCFile", "Microsoft Common Console Document", "mmc.exe", "mmc.exe \"%1\" %*", None, "preferences-system"),
            (".msi", "Msi.Package", "Windows Installer Package", "msiexec.exe", "msiexec.exe /i \"%1\" %*", None, "package-x-generic"),
            (".bmp", "Paint.Picture", "Bitmap Image", "mspaint.exe", "mspaint.exe \"%1\"", Some("mspaint.exe \"%1\""), "applications-graphics"),
            (".png", "pngfile", "PNG Image", "shimgvw.dll", "rundll32.exe shimgvw.dll,ImageView_Fullscreen %1", Some("mspaint.exe \"%1\""), "image-x-generic"),
            (".jpg", "jpegfile", "JPEG Image", "shimgvw.dll", "rundll32.exe shimgvw.dll,ImageView_Fullscreen %1", Some("mspaint.exe \"%1\""), "image-x-generic"),
            (".reg", "regfile", "Registration Entries", "regedit.exe", "regedit.exe \"%1\"", Some("notepad.exe \"%1\""), "preferences-system"),
            (".htm", "htmlfile", "HTML Document", "iexplore.exe", "iexplore.exe \"%1\"", Some("notepad.exe \"%1\""), "web-browser"),
            (".html", "htmlfile", "HTML Document", "iexplore.exe", "iexplore.exe \"%1\"", Some("notepad.exe \"%1\""), "web-browser"),
            (".wav", "soundrec", "Wave Sound", "mplay32.exe", "mplay32.exe \"%1\"", None, "multimedia-player"),
            (".mp3", "mp3file", "MP3 Format Sound", "wmplayer.exe", "wmplayer.exe \"%1\"", None, "multimedia-player"),
        ];

        for (ext, prog_id, desc, exe, open_cmd, edit_cmd, icon) in defaults {
            table.register(FileAssocEntry {
                extension: ext.to_string(),
                prog_id: prog_id.to_string(),
                description: desc.to_string(),
                default_exe: exe.to_string(),
                open_command: open_cmd.to_string(),
                edit_command: edit_cmd.map(|s| s.to_string()),
                print_command: None,
                icon: icon.to_string(),
            });
        }
        table
    }

    pub fn normalize_ext(ext: &str) -> String {
        let trimmed = ext.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            return String::new();
        }
        if trimmed.starts_with('.') {
            trimmed
        } else {
            format!(".{trimmed}")
        }
    }

    pub fn register(&mut self, mut entry: FileAssocEntry) {
        let ext = Self::normalize_ext(&entry.extension);
        if ext.is_empty() {
            return;
        }
        entry.extension = ext.clone();
        self.by_prog_id
            .insert(entry.prog_id.to_ascii_lowercase(), ext.clone());
        self.by_ext.insert(ext, entry);
    }

    pub fn unregister(&mut self, ext: &str) -> Option<FileAssocEntry> {
        let norm = Self::normalize_ext(ext);
        let removed = self.by_ext.remove(&norm);
        if let Some(ref entry) = removed {
            self.by_prog_id.remove(&entry.prog_id.to_ascii_lowercase());
        }
        removed
    }

    pub fn lookup(&self, ext: &str) -> Option<&FileAssocEntry> {
        let norm = Self::normalize_ext(ext);
        self.by_ext.get(&norm)
    }

    pub fn set_prog_id(&mut self, ext: &str, prog_id: &str) {
        let norm = Self::normalize_ext(ext);
        if norm.is_empty() {
            return;
        }
        if let Some(existing) = self.by_ext.get_mut(&norm) {
            existing.prog_id = prog_id.to_string();
        } else {
            self.register(FileAssocEntry {
                extension: norm,
                prog_id: prog_id.to_string(),
                description: prog_id.to_string(),
                default_exe: String::new(),
                open_command: format!("\"%1\""),
                edit_command: None,
                print_command: None,
                icon: "text-x-generic".to_string(),
            });
        }
    }

    pub fn list_sorted(&self) -> Vec<&FileAssocEntry> {
        let mut items: Vec<&FileAssocEntry> = self.by_ext.values().collect();
        items.sort_by(|a, b| a.extension.cmp(&b.extension));
        items
    }

    pub fn format_assoc_line(&self, ext: &str) -> Option<String> {
        self.lookup(ext)
            .map(|e| format!("{}={}", e.extension, e.prog_id))
    }

    /// Resolve a `ShellExecute` call (`path`, `verb`, `params`) into a concrete [`ShellAction`].
    pub fn resolve_shell_execute(
        &self,
        target: &str,
        verb: &str,
        params: &str,
    ) -> Option<ShellAction> {
        let trimmed = target.trim().trim_matches('"');
        if trimmed.is_empty() {
            return None;
        }

        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("ftp://")
            || lower.starts_with("mailto:")
        {
            return Some(ShellAction::OpenUrl {
                url: trimmed.to_string(),
            });
        }

        let verb_lower = if verb.trim().is_empty() {
            "open".to_string()
        } else {
            verb.trim().to_ascii_lowercase()
        };

        if verb_lower == "explore" || trimmed.ends_with('\\') || trimmed.ends_with('/') {
            return Some(ShellAction::OpenFolder {
                path: trimmed.to_string(),
            });
        }

        let ext = extract_extension(trimmed)?;
        let entry = self.by_ext.get(&ext)?;

        // Edit verb overrides specialized dispatch for script/text/image/reg types.
        if verb_lower == "edit" {
            if let Some(ref edit_cmd) = entry.edit_command {
                let exe = edit_cmd
                    .split_whitespace()
                    .next()
                    .unwrap_or("notepad.exe")
                    .to_string();
                return Some(ShellAction::LaunchExe {
                    path: exe,
                    args: format!("\"{trimmed}\""),
                    working_dir: None,
                });
            }
        }

        match ext.as_str() {
            ".exe" | ".com" => Some(ShellAction::LaunchExe {
                path: trimmed.to_string(),
                args: params.to_string(),
                working_dir: None,
            }),
            ".bat" | ".cmd" => Some(ShellAction::RunBatch {
                path: trimmed.to_string(),
                args: params.to_string(),
            }),
            ".cpl" => Some(ShellAction::OpenControlPanel {
                applet: Some(basename_win(trimmed).to_ascii_lowercase()),
                sub_index: 0,
                tab: if params.trim().is_empty() {
                    None
                } else {
                    Some(params.trim().to_string())
                },
            }),
            ".msc" => Some(ShellAction::OpenMmc {
                snapin: basename_win(trimmed).to_ascii_lowercase(),
            }),
            ".msi" => {
                let action = match verb_lower.as_str() {
                    "uninstall" => "uninstall",
                    "repair" => "repair",
                    _ => "install",
                };
                Some(ShellAction::RunMsi {
                    package: trimmed.to_string(),
                    action: action.to_string(),
                    args: params.to_string(),
                })
            }
            ".hlp" => Some(ShellAction::OpenHelp {
                path: trimmed.to_string(),
                compiled_html: false,
            }),
            ".chm" => Some(ShellAction::OpenHelp {
                path: trimmed.to_string(),
                compiled_html: true,
            }),
            _ => {
                let open_lower = entry.open_command.to_ascii_lowercase();
                if open_lower.starts_with("rundll32.exe ") {
                    let rest = entry.open_command[13..].trim();
                    let expanded = rest.replace("%1", trimmed).replace("%*", params);
                    if let Ok(parsed) = control::parse_rundll32_command(&expanded) {
                        return Some(ShellAction::RunDll {
                            dll: parsed.dll_name,
                            entry_point: parsed.entry_point,
                            args: parsed.args_string,
                        });
                    }
                }
                let exe = if !entry.default_exe.is_empty() {
                    entry.default_exe.clone()
                } else {
                    entry
                        .open_command
                        .split_whitespace()
                        .next()
                        .unwrap_or("notepad.exe")
                        .to_string()
                };
                let args = if params.is_empty() {
                    format!("\"{trimmed}\"")
                } else {
                    format!("\"{trimmed}\" {params}")
                };
                Some(ShellAction::LaunchExe {
                    path: exe,
                    args,
                    working_dir: None,
                })
            }
        }
    }
}

pub(crate) fn extract_extension(path: &str) -> Option<String> {
    let base = basename_win(path);
    let dot = base.rfind('.')?;
    if dot == 0 || dot + 1 >= base.len() {
        return None;
    }
    Some(base[dot..].to_ascii_lowercase())
}

pub(crate) fn basename_win(path: &str) -> &str {
    let trimmed = path.trim().trim_matches('"');
    match trimmed.rfind(['\\', '/']) {
        Some(idx) => &trimmed[idx + 1..],
        None => trimmed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_era_parse_and_properties() {
        assert_eq!(ShellEra::parse("WinXP"), Some(ShellEra::WinXp));
        assert_eq!(ShellEra::parse("NT4"), Some(ShellEra::Nt4));
        assert_eq!(ShellEra::parse("Win8.1"), Some(ShellEra::Win81));
        assert_eq!(ShellEra::parse("Windows 11"), Some(ShellEra::Win11));
        assert_eq!(ShellEra::parse("win31"), Some(ShellEra::Win31));
        assert_eq!(ShellEra::parse("unknown"), None);

        assert!(ShellEra::Win31.uses_progman());
        assert!(!ShellEra::Win95.uses_progman());
        assert!(ShellEra::Win7.has_start_orb());
        assert!(ShellEra::Win11.has_centered_taskbar());
        assert_eq!(ShellEra::ALL.len(), 11);
    }

    #[test]
    fn file_assoc_shell_execute_dispatch() {
        let assoc = FileAssocTable::new_default();

        assert_eq!(
            assoc.resolve_shell_execute(r"C:\Windows\notepad.exe", "open", "a.txt"),
            Some(ShellAction::LaunchExe {
                path: r"C:\Windows\notepad.exe".to_string(),
                args: "a.txt".to_string(),
                working_dir: None,
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute(r"C:\scripts\setup.bat", "open", "/q"),
            Some(ShellAction::RunBatch {
                path: r"C:\scripts\setup.bat".to_string(),
                args: "/q".to_string(),
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute(r"C:\scripts\setup.bat", "edit", ""),
            Some(ShellAction::LaunchExe {
                path: "notepad.exe".to_string(),
                args: "\"C:\\scripts\\setup.bat\"".to_string(),
                working_dir: None,
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute("desk.cpl", "open", ""),
            Some(ShellAction::OpenControlPanel {
                applet: Some("desk.cpl".to_string()),
                sub_index: 0,
                tab: None,
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute("services.msc", "open", ""),
            Some(ShellAction::OpenMmc {
                snapin: "services.msc".to_string(),
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute(r"C:\pkg\app.msi", "open", "/qn"),
            Some(ShellAction::RunMsi {
                package: r"C:\pkg\app.msi".to_string(),
                action: "install".to_string(),
                args: "/qn".to_string(),
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute(r"C:\docs\manual.chm", "open", ""),
            Some(ShellAction::OpenHelp {
                path: r"C:\docs\manual.chm".to_string(),
                compiled_html: true,
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute(r"C:\docs\readme.txt", "open", ""),
            Some(ShellAction::LaunchExe {
                path: "notepad.exe".to_string(),
                args: "\"C:\\docs\\readme.txt\"".to_string(),
                working_dir: None,
            })
        );
        assert_eq!(
            assoc.resolve_shell_execute("https://vibeos.local", "open", ""),
            Some(ShellAction::OpenUrl {
                url: "https://vibeos.local".to_string(),
            })
        );
    }

    #[test]
    fn file_assoc_register_and_format() {
        let mut assoc = FileAssocTable::new_default();
        assert_eq!(assoc.format_assoc_line(".txt").as_deref(), Some(".txt=txtfile"));
        assoc.set_prog_id(".foo", "FooFile");
        assert_eq!(assoc.format_assoc_line("foo").as_deref(), Some(".foo=FooFile"));
        assert!(assoc.unregister(".foo").is_some());
        assert!(assoc.lookup(".foo").is_none());
    }
}
