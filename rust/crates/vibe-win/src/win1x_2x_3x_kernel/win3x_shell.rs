//! Windows 3.0 / 3.1 / 3.11 shell coordinator in 100% Rust.
//!
//! Unites `progman.exe`, `winfile.exe`, `control.exe`, `pifedit.exe`,
//! `sysedit.exe`, and `dosprmpt.pif` on top of `Kernel16` (`KRNL286`/`KRNL386`)
//! with zero real Microsoft binaries loaded.

use std::collections::BTreeMap;

use super::krnl286_386::{Kernel16, KernelMode, Win3xVersion};

/// A single shortcut icon inside a Program Manager group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramItem {
    pub title: String,
    pub command_line: String,
    pub working_dir: String,
    pub icon_index: u16,
}

/// A Program Manager group window (`.GRP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramGroup {
    pub name: String,
    pub grp_file: String,
    pub minimized: bool,
    pub items: Vec<ProgramItem>,
}

/// Rust-native `PROGMAN.EXE` (Program Manager) state.
#[derive(Debug, Clone)]
pub struct ProgramManager {
    pub htask: u16,
    pub active_group: String,
    pub groups: BTreeMap<String, ProgramGroup>,
    pub exit_requested: bool,
}

impl ProgramManager {
    pub fn new(version: Win3xVersion, htask: u16) -> Self {
        let mut groups = BTreeMap::new();
        groups.insert(
            "Main".to_string(),
            ProgramGroup {
                name: "Main".to_string(),
                grp_file: "MAIN.GRP".to_string(),
                minimized: false,
                items: vec![
                    ProgramItem {
                        title: "File Manager".to_string(),
                        command_line: "WINFILE.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 0,
                    },
                    ProgramItem {
                        title: "Control Panel".to_string(),
                        command_line: "CONTROL.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 1,
                    },
                    ProgramItem {
                        title: "Print Manager".to_string(),
                        command_line: "PRINTMAN.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 2,
                    },
                    ProgramItem {
                        title: "Clipboard Viewer".to_string(),
                        command_line: "CLIPBRD.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 3,
                    },
                    ProgramItem {
                        title: "MS-DOS Prompt".to_string(),
                        command_line: "DOSPRMPT.PIF".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 4,
                    },
                    ProgramItem {
                        title: "PIF Editor".to_string(),
                        command_line: "PIFEDIT.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 5,
                    },
                ],
            },
        );
        groups.insert(
            "Accessories".to_string(),
            ProgramGroup {
                name: "Accessories".to_string(),
                grp_file: "ACCESSOR.GRP".to_string(),
                minimized: true,
                items: vec![
                    ProgramItem {
                        title: "Write".to_string(),
                        command_line: "WRITE.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 0,
                    },
                    ProgramItem {
                        title: "Paintbrush".to_string(),
                        command_line: "PBRUSH.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 1,
                    },
                    ProgramItem {
                        title: "Notepad".to_string(),
                        command_line: "NOTEPAD.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 2,
                    },
                    ProgramItem {
                        title: "Calculator".to_string(),
                        command_line: "CALC.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 3,
                    },
                    ProgramItem {
                        title: "Clock".to_string(),
                        command_line: "CLOCK.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 4,
                    },
                    ProgramItem {
                        title: "SysEdit".to_string(),
                        command_line: "SYSEDIT.EXE".to_string(),
                        working_dir: "C:\\WINDOWS\\SYSTEM".to_string(),
                        icon_index: 5,
                    },
                ],
            },
        );
        groups.insert(
            "Games".to_string(),
            ProgramGroup {
                name: "Games".to_string(),
                grp_file: "GAMES.GRP".to_string(),
                minimized: true,
                items: vec![
                    ProgramItem {
                        title: "Solitaire".to_string(),
                        command_line: "SOL.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 0,
                    },
                    ProgramItem {
                        title: if version == Win3xVersion::Win30 {
                            "Reversi".to_string()
                        } else {
                            "Minesweeper".to_string()
                        },
                        command_line: if version == Win3xVersion::Win30 {
                            "REVERSI.EXE".to_string()
                        } else {
                            "WINMINE.EXE".to_string()
                        },
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 1,
                    },
                ],
            },
        );
        if matches!(version, Win3xVersion::Win31 | Win3xVersion::Win311) {
            groups.insert(
                "StartUp".to_string(),
                ProgramGroup {
                    name: "StartUp".to_string(),
                    grp_file: "STARTUP.GRP".to_string(),
                    minimized: true,
                    items: Vec::new(),
                },
            );
        }
        if version == Win3xVersion::Win311 {
            groups.insert(
                "Network".to_string(),
                ProgramGroup {
                    name: "Network".to_string(),
                    grp_file: "NETWORK.GRP".to_string(),
                    minimized: true,
                    items: vec![ProgramItem {
                        title: "Network Setup".to_string(),
                        command_line: "NETSETUP.EXE".to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 0,
                    }],
                },
            );
        }

        Self {
            htask,
            active_group: "Main".to_string(),
            groups,
            exit_requested: false,
        }
    }

    pub fn create_group(&mut self, name: &str, grp_file: Option<&str>) {
        let key = name.trim().to_string();
        let file = grp_file
            .map(str::to_string)
            .unwrap_or_else(|| format!("{}.GRP", key.to_ascii_uppercase().replace(' ', "")));
        self.groups.entry(key.clone()).or_insert(ProgramGroup {
            name: key.clone(),
            grp_file: file,
            minimized: false,
            items: Vec::new(),
        });
        self.active_group = key;
    }

    pub fn add_item(&mut self, group_name: &str, item: ProgramItem) -> Result<(), String> {
        let group = self
            .groups
            .get_mut(group_name)
            .ok_or_else(|| format!("Program group not found: {group_name}"))?;
        group.items.push(item);
        Ok(())
    }

    pub fn delete_group(&mut self, name: &str) -> bool {
        self.groups.remove(name).is_some()
    }

    /// Processes a standard PROGMAN DDE execute command such as
    /// `[CreateGroup(Tools)]`, `[AddItem(SYSEDIT.EXE,SysEdit)]`,
    /// `[ShowGroup(Tools,1)]`, `[DeleteGroup(Tools)]`, `[ExitProgman(1)]`.
    pub fn handle_dde_command(&mut self, cmd: &str) -> Result<String, String> {
        let trimmed = cmd.trim();
        let inner = trimmed
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .ok_or_else(|| format!("Invalid PROGMAN DDE syntax: {cmd}"))?;
        let open = inner
            .find('(')
            .ok_or_else(|| format!("Missing '(' in PROGMAN DDE command: {cmd}"))?;
        let close = inner
            .rfind(')')
            .ok_or_else(|| format!("Missing ')' in PROGMAN DDE command: {cmd}"))?;
        let verb = inner[..open].trim().to_ascii_uppercase();
        let args: Vec<&str> = inner[open + 1..close]
            .split(',')
            .map(|a| a.trim().trim_matches('"'))
            .filter(|a| !a.is_empty())
            .collect();

        match verb.as_str() {
            "CREATEGROUP" => {
                let name = *args
                    .first()
                    .ok_or_else(|| "CreateGroup requires a group name".to_string())?;
                let grp = args.get(1).copied();
                self.create_group(name, grp);
                Ok(format!("Created group {name}"))
            }
            "ADDITEM" => {
                let cmd_line = *args
                    .first()
                    .ok_or_else(|| "AddItem requires a command line".to_string())?;
                let title = args.get(1).copied().unwrap_or(cmd_line);
                let target_group = self.active_group.clone();
                self.add_item(
                    &target_group,
                    ProgramItem {
                        title: title.to_string(),
                        command_line: cmd_line.to_string(),
                        working_dir: "C:\\WINDOWS".to_string(),
                        icon_index: 0,
                    },
                )?;
                Ok(format!("Added {title} to {target_group}"))
            }
            "SHOWGROUP" => {
                let name = *args
                    .first()
                    .ok_or_else(|| "ShowGroup requires a group name".to_string())?;
                let show_cmd = args.get(1).copied().unwrap_or("1");
                let group = self
                    .groups
                    .get_mut(name)
                    .ok_or_else(|| format!("Group not found: {name}"))?;
                group.minimized = show_cmd == "2";
                self.active_group = name.to_string();
                Ok(format!("ShowGroup {name} ({show_cmd})"))
            }
            "DELETEGROUP" => {
                let name = *args
                    .first()
                    .ok_or_else(|| "DeleteGroup requires a group name".to_string())?;
                if self.delete_group(name) {
                    Ok(format!("Deleted group {name}"))
                } else {
                    Err(format!("Group not found: {name}"))
                }
            }
            "EXITPROGMAN" => {
                self.exit_requested = true;
                Ok("Progman exit requested".to_string())
            }
            _ => Err(format!("Unsupported PROGMAN DDE verb: {verb}")),
        }
    }
}

/// Entry stored inside `WINFILE.EXE` (File Manager).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinFileEntry {
    pub path: String,
    pub is_dir: bool,
    pub size: u32,
    pub contents: Vec<u8>,
}

/// Rust-native `WINFILE.EXE` (Windows 3.x File Manager).
#[derive(Debug, Clone)]
pub struct FileManager {
    pub active_drive: char,
    pub current_dir: String,
    entries: BTreeMap<String, WinFileEntry>,
}

impl FileManager {
    pub fn new() -> Self {
        let mut entries = BTreeMap::new();
        for dir in ["C:\\", "C:\\WINDOWS", "C:\\WINDOWS\\SYSTEM", "C:\\DOS"] {
            entries.insert(
                dir.to_string(),
                WinFileEntry {
                    path: dir.to_string(),
                    is_dir: true,
                    size: 0,
                    contents: Vec::new(),
                },
            );
        }
        for (path, size) in [
            ("C:\\AUTOEXEC.BAT", 128),
            ("C:\\CONFIG.SYS", 128),
            ("C:\\WINDOWS\\PROGMAN.EXE", 115_312),
            ("C:\\WINDOWS\\WINFILE.EXE", 146_864),
            ("C:\\WINDOWS\\CONTROL.EXE", 15_872),
            ("C:\\WINDOWS\\PIFEDIT.EXE", 55_168),
            ("C:\\WINDOWS\\DOSPRMPT.PIF", 545),
            ("C:\\WINDOWS\\WIN.INI", 2_048),
            ("C:\\WINDOWS\\SYSTEM.INI", 1_536),
            ("C:\\WINDOWS\\README.TXT", 4_096),
            ("C:\\WINDOWS\\SYSTEM\\SYSEDIT.EXE", 18_896),
        ] {
            entries.insert(
                path.to_string(),
                WinFileEntry {
                    path: path.to_string(),
                    is_dir: false,
                    size,
                    contents: Vec::new(),
                },
            );
        }
        Self {
            active_drive: 'C',
            current_dir: "C:\\WINDOWS".to_string(),
            entries,
        }
    }

    pub fn list_dir(&self, dir: &str) -> Vec<&WinFileEntry> {
        let norm = normalize_win_path(dir);
        let prefix = if norm.ends_with('\\') {
            norm.clone()
        } else {
            format!("{norm}\\")
        };
        self.entries
            .values()
            .filter(|e| {
                if e.path == norm || !e.path.starts_with(&prefix) {
                    return false;
                }
                let rest = &e.path[prefix.len()..];
                !rest.is_empty() && !rest.contains('\\')
            })
            .collect()
    }

    pub fn mkdir(&mut self, path: &str) -> Result<(), String> {
        let norm = normalize_win_path(path);
        if self.entries.contains_key(&norm) {
            return Err(format!("Path already exists: {norm}"));
        }
        self.entries.insert(
            norm.clone(),
            WinFileEntry {
                path: norm,
                is_dir: true,
                size: 0,
                contents: Vec::new(),
            },
        );
        Ok(())
    }

    pub fn copy_file(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let s = normalize_win_path(src);
        let d = normalize_win_path(dst);
        let mut entry = self
            .entries
            .get(&s)
            .cloned()
            .ok_or_else(|| format!("Source file not found: {s}"))?;
        entry.path = d.clone();
        self.entries.insert(d, entry);
        Ok(())
    }

    pub fn delete_file(&mut self, path: &str) -> Result<(), String> {
        let norm = normalize_win_path(path);
        self.entries
            .remove(&norm)
            .map(|_| ())
            .ok_or_else(|| format!("File not found: {norm}"))
    }

    pub fn exists(&self, path: &str) -> bool {
        self.entries.contains_key(&normalize_win_path(path))
    }

    /// Resolves the associated application command from `WIN.INI [Extensions]`.
    pub fn resolve_association(&self, kernel: &Kernel16, path: &str) -> Option<String> {
        let ext = path.rsplit('.').next()?.to_ascii_lowercase();
        let val = kernel.get_profile_string("Extensions", &ext, "");
        if val.is_empty() {
            None
        } else {
            Some(val)
        }
    }
}

impl Default for FileManager {
    fn default() -> Self {
        Self::new()
    }
}

fn normalize_win_path(path: &str) -> String {
    let trimmed = path.trim().replace('/', "\\").to_ascii_uppercase();
    if trimmed.len() > 3 && trimmed.ends_with('\\') {
        trimmed.trim_end_matches('\\').to_string()
    } else {
        trimmed
    }
}

/// Rust-native `CONTROL.EXE` (Control Panel) applet registry and INI bridge.
#[derive(Debug, Clone)]
pub struct ControlPanel {
    pub applets: Vec<String>,
    pub color_scheme: String,
    pub mouse_double_click_ms: u32,
}

impl ControlPanel {
    pub fn new(version: Win3xVersion, mode: KernelMode) -> Self {
        let mut applets = vec![
            "Color".to_string(),
            "Fonts".to_string(),
            "Ports".to_string(),
            "Mouse".to_string(),
            "Desktop".to_string(),
            "Keyboard".to_string(),
            "Printers".to_string(),
            "International".to_string(),
            "Date/Time".to_string(),
            "Sound".to_string(),
        ];
        if mode == KernelMode::Enhanced386 {
            applets.push("386 Enhanced".to_string());
        }
        if matches!(version, Win3xVersion::Win31 | Win3xVersion::Win311) {
            applets.push("Drivers".to_string());
        }
        if version == Win3xVersion::Win311 {
            applets.push("Network".to_string());
        }
        Self {
            applets,
            color_scheme: "Windows Default".to_string(),
            mouse_double_click_ms: 452,
        }
    }

    pub fn set_desktop_wallpaper(&self, kernel: &mut Kernel16, wallpaper: &str, tile: bool) {
        kernel.write_profile_string("Desktop", "Wallpaper", Some(wallpaper));
        kernel.write_profile_string(
            "Desktop",
            "TileWallPaper",
            Some(if tile { "1" } else { "0" }),
        );
    }

    pub fn set_color_scheme(&mut self, kernel: &mut Kernel16, scheme: &str) {
        self.color_scheme = scheme.to_string();
        kernel.write_private_profile_string("CONTROL.INI", "current", "color schemes", Some(scheme));
    }

    pub fn set_386_min_timeslice(&self, kernel: &mut Kernel16, ms: u32) -> Result<(), String> {
        if kernel.mode() != KernelMode::Enhanced386 {
            return Err("386 Enhanced applet requires 386 Enhanced Mode".to_string());
        }
        kernel.write_private_profile_string(
            "SYSTEM.INI",
            "386Enh",
            "MinTimeSlice",
            Some(&ms.to_string()),
        );
        Ok(())
    }
}

/// Program Information File (`.PIF`) record edited by `PIFEDIT.EXE`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PifRecord {
    pub pif_name: String,
    pub program_filename: String,
    pub window_title: String,
    pub optional_params: String,
    pub startup_dir: String,
    pub mem_required_kb: u16,
    pub mem_desired_kb: u16,
    pub ems_limit_kb: u16,
    pub xms_limit_kb: u16,
    pub windowed: bool,
    pub background_execution: bool,
    pub exclusive_execution: bool,
    pub close_window_on_exit: bool,
}

/// Rust-native `PIFEDIT.EXE` (PIF Editor).
#[derive(Debug, Clone)]
pub struct PifEditor {
    records: BTreeMap<String, PifRecord>,
}

impl PifEditor {
    pub fn new() -> Self {
        let mut records = BTreeMap::new();
        records.insert(
            "DOSPRMPT.PIF".to_string(),
            PifRecord {
                pif_name: "DOSPRMPT.PIF".to_string(),
                program_filename: "COMMAND.COM".to_string(),
                window_title: "MS-DOS Prompt".to_string(),
                optional_params: String::new(),
                startup_dir: "C:\\WINDOWS".to_string(),
                mem_required_kb: 128,
                mem_desired_kb: 640,
                ems_limit_kb: 1024,
                xms_limit_kb: 1024,
                windowed: true,
                background_execution: false,
                exclusive_execution: false,
                close_window_on_exit: true,
            },
        );
        Self { records }
    }

    pub fn get(&self, pif_name: &str) -> Option<&PifRecord> {
        self.records.get(&pif_name.to_ascii_uppercase())
    }

    pub fn save(&mut self, mut record: PifRecord) {
        record.pif_name = record.pif_name.to_ascii_uppercase();
        self.records.insert(record.pif_name.clone(), record);
    }
}

impl Default for PifEditor {
    fn default() -> Self {
        Self::new()
    }
}

/// Rust-native `SYSEDIT.EXE` (4-pane System Configuration Editor).
#[derive(Debug, Clone)]
pub struct SystemConfigEditor {
    pub autoexec_bat: String,
    pub config_sys: String,
    pub win_ini: String,
    pub system_ini: String,
}

impl SystemConfigEditor {
    pub fn open_from_kernel(kernel: &Kernel16) -> Self {
        Self {
            autoexec_bat: "@ECHO OFF\r\nPROMPT $P$G\r\nPATH C:\\WINDOWS;C:\\DOS\r\nSET TEMP=C:\\WINDOWS\\TEMP\r\n".to_string(),
            config_sys: "DEVICE=C:\\WINDOWS\\HIMEM.SYS\r\nDOS=HIGH\r\nFILES=30\r\nBUFFERS=20\r\n".to_string(),
            win_ini: kernel.render_ini("WIN.INI"),
            system_ini: kernel.render_ini("SYSTEM.INI"),
        }
    }

    /// Flushes edited `WIN.INI` and `SYSTEM.INI` panes back into `Kernel16`.
    pub fn save_to_kernel(&self, kernel: &mut Kernel16) {
        kernel.replace_ini_from_text("WIN.INI", &self.win_ini);
        kernel.replace_ini_from_text("SYSTEM.INI", &self.system_ini);
    }
}

/// Interactive DOS VM session launched via `DOSPRMPT.PIF`.
#[derive(Debug, Clone)]
pub struct DosPromptSession {
    pub vm_id: u32,
    pub active: bool,
    pub cwd: String,
    pub windowed: bool,
    pub xms_kb: u16,
    pub ems_kb: u16,
    pub env: BTreeMap<String, String>,
    pub output_lines: Vec<String>,
}

impl DosPromptSession {
    pub fn start(vm_id: u32, pif: &PifRecord) -> Self {
        let mut env = BTreeMap::new();
        env.insert("PATH".to_string(), "C:\\WINDOWS;C:\\DOS".to_string());
        env.insert("PROMPT".to_string(), "$P$G".to_string());
        env.insert("COMSPEC".to_string(), "C:\\COMMAND.COM".to_string());
        Self {
            vm_id,
            active: true,
            cwd: pif.startup_dir.clone(),
            windowed: pif.windowed,
            xms_kb: pif.xms_limit_kb,
            ems_kb: pif.ems_limit_kb,
            env,
            output_lines: vec![
                "Microsoft(R) MS-DOS(R) Version 6.22 (Rust-native DOS VM)".to_string(),
                "Type EXIT to return to Windows.".to_string(),
            ],
        }
    }

    /// Runs a command inside the `DOSPRMPT.PIF` VM box.
    pub fn run_command(&mut self, cmd_line: &str, files: &FileManager) -> String {
        if !self.active {
            return "DOS session already exited".to_string();
        }
        let trimmed = cmd_line.trim();
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let verb = parts.next().unwrap_or("").to_ascii_uppercase();
        let arg = parts.next().unwrap_or("").trim();

        let response = match verb.as_str() {
            "" => String::new(),
            "VER" => "MS-DOS Version 6.22 (vibeOS Rust VM)".to_string(),
            "DIR" => {
                let target = if arg.is_empty() { &self.cwd } else { arg };
                let entries = files.list_dir(target);
                let mut lines = vec![format!(" Directory of {target}")];
                for e in entries {
                    let name = e.path.rsplit('\\').next().unwrap_or(&e.path);
                    if e.is_dir {
                        lines.push(format!("{name:<14} <DIR>"));
                    } else {
                        lines.push(format!("{name:<14} {:>8}", e.size));
                    }
                }
                lines.join("\n")
            }
            "MEM" => format!(
                "Conventional: 640K  XMS: {}K  EMS: {}K  VM: #{}",
                self.xms_kb, self.ems_kb, self.vm_id
            ),
            "SET" => {
                if let Some((k, v)) = arg.split_once('=') {
                    self.env
                        .insert(k.trim().to_ascii_uppercase(), v.trim().to_string());
                    format!("{}={}", k.trim().to_ascii_uppercase(), v.trim())
                } else {
                    self.env
                        .iter()
                        .map(|(k, v)| format!("{k}={v}"))
                        .collect::<Vec<_>>()
                        .join("\n")
                }
            }
            "ECHO" => arg.to_string(),
            "CD" => {
                if !arg.is_empty() {
                    self.cwd = normalize_win_path(arg);
                }
                self.cwd.clone()
            }
            "CLS" => {
                self.output_lines.clear();
                String::new()
            }
            "EXIT" => {
                self.active = false;
                "Returning to Windows...".to_string()
            }
            other => format!("Bad command or file name: {other}"),
        };
        if !response.is_empty() {
            self.output_lines.push(response.clone());
        }
        response
    }
}

/// Full Windows 3.0 / 3.1 / 3.11 shell runtime coordinator.
#[derive(Debug, Clone)]
pub struct Win3xShellRuntime {
    pub kernel: Kernel16,
    pub progman: ProgramManager,
    pub winfile: FileManager,
    pub control: ControlPanel,
    pub pifedit: PifEditor,
    pub sysedit: SystemConfigEditor,
    pub dos_prompt: Option<DosPromptSession>,
    next_vm_id: u32,
    launched_components: Vec<String>,
    real_ms_binaries_loaded: usize,
}

impl Win3xShellRuntime {
    /// Boots the complete Win 3.x kernel + shell stack with 0 real Microsoft binaries.
    pub fn boot(version: Win3xVersion, mode: KernelMode) -> Self {
        let mut kernel = Kernel16::new(version, mode);
        let progman_mod = kernel.register_builtin_ne_module(
            "PROGMAN",
            "Program Manager (Rust native)",
            false,
            vec!["KERNEL".to_string(), "USER".to_string(), "GDI".to_string()],
            Vec::new(),
        );
        let progman_task = kernel.create_task("PROGMAN", progman_mod);
        kernel.dde.register_server("PROGMAN", "PROGMAN", progman_task);

        let progman = ProgramManager::new(version, progman_task);
        let winfile = FileManager::new();
        let control = ControlPanel::new(version, mode);
        let pifedit = PifEditor::new();
        let sysedit = SystemConfigEditor::open_from_kernel(&kernel);

        Self {
            kernel,
            progman,
            winfile,
            control,
            pifedit,
            sysedit,
            dos_prompt: None,
            next_vm_id: 2,
            launched_components: vec!["PROGMAN.EXE".to_string()],
            real_ms_binaries_loaded: 0,
        }
    }

    pub fn real_ms_binaries_loaded(&self) -> usize {
        self.real_ms_binaries_loaded + self.kernel.real_ms_binaries_loaded()
    }

    pub fn launched_components(&self) -> &[String] {
        &self.launched_components
    }

    /// Launches a Win 3.x shell utility or application (`WINFILE.EXE`, `CONTROL.EXE`,
    /// `PIFEDIT.EXE`, `SYSEDIT.EXE`, `DOSPRMPT.PIF`, or any registered app) as a
    /// Rust-native NE module and cooperative task.
    pub fn launch_component(&mut self, target: &str) -> Result<u16, String> {
        let upper = target
            .trim()
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .to_ascii_uppercase();
        if upper.is_empty() {
            return Err("Empty launch target".to_string());
        }

        if upper == "DOSPRMPT.PIF" {
            let pif = self
                .pifedit
                .get("DOSPRMPT.PIF")
                .cloned()
                .ok_or_else(|| "DOSPRMPT.PIF not found".to_string())?;
            let vm_id = self.next_vm_id;
            self.next_vm_id += 1;
            self.dos_prompt = Some(DosPromptSession::start(vm_id, &pif));
        } else if upper == "SYSEDIT.EXE" {
            self.sysedit = SystemConfigEditor::open_from_kernel(&self.kernel);
        }

        let mod_name = upper
            .strip_suffix(".EXE")
            .or_else(|| upper.strip_suffix(".PIF"))
            .unwrap_or(&upper);
        let hmod = self.kernel.register_builtin_ne_module(
            mod_name,
            &format!("{upper} (Rust native)"),
            false,
            vec!["KERNEL".to_string(), "USER".to_string()],
            Vec::new(),
        );
        let htask = self.kernel.create_task(mod_name, hmod);
        self.launched_components.push(upper);
        Ok(htask)
    }

    /// Executes a DDE command against `PROGMAN|PROGMAN` through `Kernel16`'s DDE broker.
    pub fn progman_dde_execute(&mut self, client_task: u16, command: &str) -> Result<String, String> {
        let conv = self
            .kernel
            .dde
            .initiate(client_task, "PROGMAN", "PROGMAN")?;
        self.kernel.dde.execute(conv, command)?;
        let result = self.progman.handle_dde_command(command)?;
        self.kernel.dde.terminate(conv)?;
        Ok(result)
    }
}
