//! Win95 / Win98 SE / WinME Explorer Shell (explorer.exe), command.com interpreter,
//! Active Desktop (98/ME), Quick Launch, My Briefcase, Network Neighborhood,
//! 22 Control Panel applets, Add/Remove Programs, ScanDisk, and Disk Defragmenter.

use std::collections::BTreeMap;

use super::krnl386_thunk::BootConfigStore;
use super::vmm32::{VfatVolume, Win9xEdition};

/// Active Desktop configuration (Windows 98 SE and Windows ME).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveDesktopState {
    pub supported: bool,
    pub enabled: bool,
    pub html_wallpaper: Option<String>,
    pub channel_bar_visible: bool,
    pub web_items: Vec<String>,
}

/// Quick Launch toolbar item on the Win9x taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickLaunchItem {
    pub id: String,
    pub label: String,
    pub target: String,
}

/// My Briefcase sync status for a tracked file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BriefcaseSyncStatus {
    UpToDate,
    NeedsUpdate,
    Orphan,
}

/// Entry tracked inside My Briefcase.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BriefcaseItem {
    pub name: String,
    pub original_path: String,
    pub briefcase_path: String,
    pub cached_len: usize,
    pub status: BriefcaseSyncStatus,
}

/// My Briefcase synchronization manager.
#[derive(Debug, Clone, Default)]
pub struct MyBriefcase {
    pub folder_path: String,
    pub items: Vec<BriefcaseItem>,
}

impl MyBriefcase {
    pub fn new() -> Self {
        Self {
            folder_path: "C:\\WINDOWS\\Desktop\\My Briefcase".to_string(),
            items: Vec::new(),
        }
    }

    pub fn add_file(&mut self, volume: &mut VfatVolume, original_path: &str) -> Result<(), String> {
        let data = volume.read_file(original_path)?.to_vec();
        let entry = volume
            .get_entry(original_path)
            .ok_or_else(|| format!("Source missing: {}", original_path))?
            .clone();
        let _ = volume.mkdir(&self.folder_path);
        let bc_path = format!("{}\\{}", self.folder_path, entry.file_name_lfn);
        volume.write_file(&bc_path, &data)?;
        self.items.push(BriefcaseItem {
            name: entry.file_name_lfn,
            original_path: entry.full_path_lfn,
            briefcase_path: bc_path,
            cached_len: data.len(),
            status: BriefcaseSyncStatus::UpToDate,
        });
        Ok(())
    }

    pub fn refresh_status(&mut self, volume: &VfatVolume) {
        for item in &mut self.items {
            match (
                volume.read_file(&item.original_path),
                volume.read_file(&item.briefcase_path),
            ) {
                (Ok(orig), Ok(copy)) => {
                    item.status = if orig == copy {
                        BriefcaseSyncStatus::UpToDate
                    } else {
                        BriefcaseSyncStatus::NeedsUpdate
                    };
                }
                (Err(_), Ok(_)) => item.status = BriefcaseSyncStatus::Orphan,
                _ => item.status = BriefcaseSyncStatus::NeedsUpdate,
            }
        }
    }

    pub fn update_all(&mut self, volume: &mut VfatVolume) -> usize {
        self.refresh_status(volume);
        let mut updated = 0usize;
        for item in &mut self.items {
            if item.status == BriefcaseSyncStatus::NeedsUpdate {
                if let Ok(orig) = volume.read_file(&item.original_path).map(|b| b.to_vec()) {
                    if volume.write_file(&item.briefcase_path, &orig).is_ok() {
                        item.cached_len = orig.len();
                        item.status = BriefcaseSyncStatus::UpToDate;
                        updated += 1;
                    }
                }
            }
        }
        updated
    }
}

/// Discovered peer in Network Neighborhood.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkPeer {
    pub computer_name: String,
    pub workgroup: String,
    pub comment: String,
    pub shares: Vec<String>,
}

/// Network Neighborhood browser and drive-mapping table.
#[derive(Debug, Clone)]
pub struct NetworkNeighborhood {
    pub local_computer: String,
    pub workgroup: String,
    pub peers: Vec<NetworkPeer>,
    pub mapped_drives: BTreeMap<char, String>,
}

impl NetworkNeighborhood {
    pub fn new_default(edition: Win9xEdition) -> Self {
        let local_name = match edition {
            Win9xEdition::Windows95 => "VIBE95",
            Win9xEdition::Windows98Se => "VIBE98SE",
            Win9xEdition::WindowsMe => "VIBEME",
        };
        Self {
            local_computer: local_name.to_string(),
            workgroup: "WORKGROUP".to_string(),
            peers: vec![
                NetworkPeer {
                    computer_name: local_name.to_string(),
                    workgroup: "WORKGROUP".to_string(),
                    comment: "Local vibeOS Win9x Workstation".to_string(),
                    shares: vec!["C".to_string(), "SHAREDDOCS".to_string()],
                },
                NetworkPeer {
                    computer_name: "FILESERVER".to_string(),
                    workgroup: "WORKGROUP".to_string(),
                    comment: "SMB File Server".to_string(),
                    shares: vec!["PUBLIC".to_string(), "INSTALLERS".to_string()],
                },
                NetworkPeer {
                    computer_name: "PRINTSERVER".to_string(),
                    workgroup: "WORKGROUP".to_string(),
                    comment: "Network Print Spooler".to_string(),
                    shares: vec!["LASERJET".to_string()],
                },
            ],
            mapped_drives: BTreeMap::new(),
        }
    }

    pub fn map_network_drive(&mut self, drive: char, unc_path: &str) -> Result<(), String> {
        let letter = drive.to_ascii_uppercase();
        if !unc_path.starts_with("\\\\") {
            return Err(format!("UNC path must start with \\\\: {}", unc_path));
        }
        self.mapped_drives.insert(letter, unc_path.to_string());
        Ok(())
    }
}

/// Descriptor for one of the 22 classic Win9x Control Panel applets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelApplet {
    pub id: &'static str,
    pub display_name: &'static str,
    pub cpl_module: &'static str,
    pub description: &'static str,
    pub rust_native: bool,
}

/// Returns all 22 classic Windows 9x Control Panel applets (implemented in pure Rust).
pub fn control_panel_applets_9x() -> Vec<ControlPanelApplet> {
    vec![
        ControlPanelApplet {
            id: "accessibility",
            display_name: "Accessibility Options",
            cpl_module: "access.cpl",
            description: "Adjusts keyboard, sound, display, and mouse accessibility settings.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "add_hardware",
            display_name: "Add New Hardware",
            cpl_module: "sysdm.cpl",
            description: "Launches the Plug and Play hardware detection wizard.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "add_remove_programs",
            display_name: "Add/Remove Programs",
            cpl_module: "appwiz.cpl",
            description: "Installs or removes software, Windows Setup components, and Startup Disk.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "date_time",
            display_name: "Date/Time",
            cpl_module: "timedate.cpl",
            description: "Configures system date, time, and time zone.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "display",
            display_name: "Display",
            cpl_module: "desk.cpl",
            description: "Configures background, screen saver, 3D appearance, and SVGA resolution.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "fonts",
            display_name: "Fonts",
            cpl_module: "fonts",
            description: "Views and manages TrueType and raster fonts (MS Sans Serif, Arial, Courier).",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "game_controllers",
            display_name: "Game Controllers",
            cpl_module: "joy.cpl",
            description: "Calibrates joysticks and gamepads.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "internet_options",
            display_name: "Internet Options",
            cpl_module: "inetcpl.cpl",
            description: "Configures home page, cache, security zones, and proxy connections.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "keyboard",
            display_name: "Keyboard",
            cpl_module: "main.cpl",
            description: "Adjusts repeat delay, repeat rate, and keyboard layout.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "mail_and_fax",
            display_name: "Mail and Fax",
            cpl_module: "mlcfg32.cpl",
            description: "Configures MAPI messaging profiles and fax services.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "modems",
            display_name: "Modems",
            cpl_module: "modem.cpl",
            description: "Configures dial-up modem ports and AT initialization strings.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "mouse",
            display_name: "Mouse",
            cpl_module: "main.cpl",
            description: "Configures button swap, double-click speed, and pointer schemes.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "multimedia",
            display_name: "Multimedia",
            cpl_module: "mmsys.cpl",
            description: "Configures WaveOut audio, MIDI synthesizer, and CD audio playback.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "network",
            display_name: "Network",
            cpl_module: "netcpl.cpl",
            description: "Configures Client for Microsoft Networks, TCP/IP, and workgroup identity.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "passwords",
            display_name: "Passwords",
            cpl_module: "password.cpl",
            description: "Manages Windows logon passwords and user profiles.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "power_management",
            display_name: "Power Management",
            cpl_module: "powercfg.cpl",
            description: "Configures APM/ACPI standby and monitor power-off timers.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "printers",
            display_name: "Printers",
            cpl_module: "printers",
            description: "Adds and configures local and network printers.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "regional_settings",
            display_name: "Regional Settings",
            cpl_module: "intl.cpl",
            description: "Configures locale number, currency, time, and date formats.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "sounds",
            display_name: "Sounds",
            cpl_module: "mmsys.cpl",
            description: "Assigns WAV sound schemes to Windows 9x system events.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "system",
            display_name: "System",
            cpl_module: "sysdm.cpl",
            description: "Displays Windows 9x edition, Device Manager, Hardware Profiles, and Performance.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "telephony",
            display_name: "Telephony",
            cpl_module: "telephon.cpl",
            description: "Configures TAPI dialing locations and area code rules.",
            rust_native: true,
        },
        ControlPanelApplet {
            id: "users",
            display_name: "Users",
            cpl_module: "users.cpl",
            description: "Creates and manages multi-user desktop profiles.",
            rust_native: true,
        },
    ]
}

/// Entry in Add/Remove Programs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledProgram {
    pub id: String,
    pub display_name: String,
    pub version: String,
    pub install_dir: String,
    pub estimated_kb: u32,
}

/// Add/Remove Programs applet state (`appwiz.cpl`).
#[derive(Debug, Clone)]
pub struct AddRemovePrograms {
    pub installed: Vec<InstalledProgram>,
    pub windows_components: BTreeMap<String, bool>,
}

impl AddRemovePrograms {
    pub fn new_default(edition: Win9xEdition) -> Self {
        let mut components = BTreeMap::new();
        components.insert("Accessories".to_string(), true);
        components.insert("Communications".to_string(), true);
        components.insert("Multimedia".to_string(), true);
        components.insert("System Tools".to_string(), true);
        components.insert("Games".to_string(), true);
        components.insert(
            "Internet Tools".to_string(),
            edition.supports_active_desktop(),
        );

        let installed = vec![
            InstalledProgram {
                id: "notepad_9x".to_string(),
                display_name: "Windows 9x Accessories Pack (Rust)".to_string(),
                version: "4.0".to_string(),
                install_dir: "C:\\WINDOWS".to_string(),
                estimated_kb: 420,
            },
            InstalledProgram {
                id: "mspaint_9x".to_string(),
                display_name: "Paint & WordPad (Rust)".to_string(),
                version: "4.0".to_string(),
                install_dir: "C:\\Program Files\\Accessories".to_string(),
                estimated_kb: 890,
            },
        ];

        Self {
            installed,
            windows_components: components,
        }
    }

    pub fn install(&mut self, program: InstalledProgram) {
        if let Some(existing) = self.installed.iter_mut().find(|p| p.id == program.id) {
            *existing = program;
        } else {
            self.installed.push(program);
        }
    }

    pub fn uninstall(&mut self, id: &str) -> bool {
        let before = self.installed.len();
        self.installed.retain(|p| p.id != id);
        self.installed.len() != before
    }
}

/// Report returned by ScanDisk (`SCANDSKW.EXE` in pure Rust).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanDiskReport {
    pub drive_letter: char,
    pub files_checked: usize,
    pub dirs_checked: usize,
    pub clusters_checked: u32,
    pub cross_linked_clusters: u32,
    pub invalid_entries_fixed: u32,
    pub passed: bool,
}

/// Runs pure-Rust ScanDisk over a VFAT volume.
pub fn run_scandisk(volume: &VfatVolume) -> ScanDiskReport {
    let mut files_checked = 0usize;
    let mut dirs_checked = 0usize;
    let mut clusters_checked = 0u32;
    let mut seen_clusters = std::collections::BTreeSet::new();
    let mut cross_linked = 0u32;

    for entry in volume.all_entries() {
        if entry.is_dir {
            dirs_checked += 1;
        } else {
            files_checked += 1;
        }
        for &c in &entry.cluster_chain {
            clusters_checked += 1;
            if !seen_clusters.insert(c) {
                cross_linked += 1;
            }
        }
    }

    ScanDiskReport {
        drive_letter: volume.drive_letter,
        files_checked,
        dirs_checked,
        clusters_checked,
        cross_linked_clusters: cross_linked,
        invalid_entries_fixed: 0,
        passed: cross_linked == 0,
    }
}

/// Report returned by Disk Defragmenter (`DEFRAG.EXE` in pure Rust).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DefragReport {
    pub drive_letter: char,
    pub fragmented_files_before: usize,
    pub fragmented_files_after: usize,
    pub clusters_relocated: u32,
}

fn count_fragmented_entries(volume: &VfatVolume) -> usize {
    volume
        .all_entries()
        .iter()
        .filter(|e| {
            e.cluster_chain
                .windows(2)
                .any(|w| w[1] != w[0].saturating_add(1))
        })
        .count()
}

/// Runs pure-Rust Disk Defragmenter over a VFAT volume.
pub fn run_defrag(volume: &mut VfatVolume) -> DefragReport {
    let before = count_fragmented_entries(volume);
    let moved = volume.compact_clusters();
    let after = count_fragmented_entries(volume);
    DefragReport {
        drive_letter: volume.drive_letter,
        fragmented_files_before: before,
        fragmented_files_after: after,
        clusters_relocated: moved,
    }
}

/// Pure-Rust `command.com` interpreter state.
#[derive(Debug, Clone)]
pub struct CommandCom {
    pub current_dir: String,
    pub env: BTreeMap<String, String>,
    pub exit_requested: bool,
}

impl CommandCom {
    pub fn new(boot_cfg: &BootConfigStore) -> Self {
        let mut env = boot_cfg.autoexec_bat.env_vars.clone();
        env.entry("COMSPEC".to_string())
            .or_insert_with(|| "C:\\WINDOWS\\COMMAND.COM".to_string());
        Self {
            current_dir: "C:\\WINDOWS".to_string(),
            env,
            exit_requested: false,
        }
    }

    pub fn execute(
        &mut self,
        line: &str,
        edition: Win9xEdition,
        volume: &mut VfatVolume,
    ) -> String {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let mut parts = trimmed.splitn(2, ' ');
        let cmd = parts.next().unwrap_or("").to_ascii_uppercase();
        let arg = parts.next().unwrap_or("").trim();

        match cmd.as_str() {
            "VER" => {
                let (maj, min, build) = edition.version_tuple();
                format!(
                    "\n{} [Version {}.{}.{}]\n",
                    edition.display_name(),
                    maj,
                    min,
                    build
                )
            }
            "VOL" => format!(
                " Volume in drive {} is {}\n",
                volume.drive_letter, volume.label
            ),
            "DIR" => {
                let target = if arg.is_empty() {
                    self.current_dir.clone()
                } else {
                    self.resolve_arg_path(arg)
                };
                match volume.list_dir(&target) {
                    Ok(entries) => {
                        let mut out = format!(" Directory of {}\n\n", target);
                        for e in &entries {
                            let kind = if e.is_dir { "<DIR>" } else { "     " };
                            out.push_str(&format!(
                                "{:<12} {} {:>10} {}\n",
                                e.short_name_83,
                                kind,
                                e.data.len(),
                                e.file_name_lfn
                            ));
                        }
                        out.push_str(&format!(
                            "        {} item(s), {} bytes free\n",
                            entries.len(),
                            volume.free_bytes()
                        ));
                        out
                    }
                    Err(err) => format!("File not found ({})\n", err),
                }
            }
            "CD" | "CHDIR" => {
                if arg.is_empty() {
                    return format!("{}\n", self.current_dir);
                }
                let target = self.resolve_arg_path(arg);
                if let Some(entry) = volume.get_entry(&target) {
                    if entry.is_dir {
                        self.current_dir = entry.full_path_lfn.clone();
                        return String::new();
                    }
                }
                "Invalid directory\n".to_string()
            }
            "MD" | "MKDIR" => {
                if arg.is_empty() {
                    return "Required parameter missing\n".to_string();
                }
                let target = self.resolve_arg_path(arg);
                match volume.mkdir(&target) {
                    Ok(_) => String::new(),
                    Err(e) => format!("Unable to create directory: {}\n", e),
                }
            }
            "TYPE" => {
                if arg.is_empty() {
                    return "Required parameter missing\n".to_string();
                }
                let target = self.resolve_arg_path(arg);
                match volume.read_file(&target) {
                    Ok(bytes) => String::from_utf8_lossy(bytes).into_owned(),
                    Err(_) => "File not found\n".to_string(),
                }
            }
            "ECHO" => format!("{}\n", arg),
            "SET" => {
                if arg.is_empty() {
                    let mut out = String::new();
                    for (k, v) in &self.env {
                        out.push_str(&format!("{}={}\n", k, v));
                    }
                    out
                } else if let Some(eq) = arg.find('=') {
                    let k = arg[..eq].trim().to_ascii_uppercase();
                    let v = arg[eq + 1..].trim().to_string();
                    self.env.insert(k, v);
                    String::new()
                } else {
                    let key = arg.to_ascii_uppercase();
                    match self.env.get(&key) {
                        Some(v) => format!("{}={}\n", key, v),
                        None => format!("Environment variable {} not defined\n", key),
                    }
                }
            }
            "MEM" => {
                "Memory Type        Total       Used       Free\n\
                 Conventional        640K        28K       612K\n\
                 Extended (XMS)   65,536K     4,096K    61,440K\n"
                    .to_string()
            }
            "CLS" => String::new(),
            "EXIT" => {
                self.exit_requested = true;
                String::new()
            }
            "HELP" => "Built-in commands: VER VOL DIR CD MD TYPE ECHO SET MEM CLS HELP EXIT\n"
                .to_string(),
            _ => "Bad command or file name\n".to_string(),
        }
    }

    fn resolve_arg_path(&self, arg: &str) -> String {
        if arg.contains(':') || arg.starts_with('\\') {
            arg.to_string()
        } else if self.current_dir.ends_with('\\') {
            format!("{}{}", self.current_dir, arg)
        } else {
            format!("{}\\{}", self.current_dir, arg)
        }
    }
}

/// Complete Win95 / Win98 SE / WinME Explorer Shell (`explorer.exe`).
#[derive(Debug, Clone)]
pub struct ExplorerShell9x {
    pub edition: Win9xEdition,
    pub desktop_icons: Vec<String>,
    pub start_menu_items: Vec<String>,
    pub active_desktop: ActiveDesktopState,
    pub quick_launch_enabled: bool,
    pub quick_launch_items: Vec<QuickLaunchItem>,
    pub my_briefcase: MyBriefcase,
    pub network_neighborhood: NetworkNeighborhood,
    pub control_panel_applets: Vec<ControlPanelApplet>,
    pub open_applets: Vec<String>,
    pub add_remove_programs: AddRemovePrograms,
    pub command_com: CommandCom,
}

impl ExplorerShell9x {
    pub fn new(edition: Win9xEdition, boot_cfg: &BootConfigStore) -> Self {
        let mut desktop_icons = vec![
            "My Computer".to_string(),
            if edition == Win9xEdition::WindowsMe {
                "My Network Places".to_string()
            } else {
                "Network Neighborhood".to_string()
            },
            "Recycle Bin".to_string(),
            "My Briefcase".to_string(),
        ];
        if edition.supports_active_desktop() {
            desktop_icons.push("My Documents".to_string());
            desktop_icons.push("Internet Explorer".to_string());
        } else {
            desktop_icons.push("Inbox".to_string());
        }

        let mut start_menu_items = vec!["Programs".to_string()];
        if edition.supports_active_desktop() {
            start_menu_items.push("Favorites".to_string());
        }
        start_menu_items.extend([
            "Documents".to_string(),
            "Settings".to_string(),
            if edition == Win9xEdition::WindowsMe {
                "Search".to_string()
            } else {
                "Find".to_string()
            },
            "Help".to_string(),
            "Run...".to_string(),
            "Shut Down...".to_string(),
        ]);

        let active_desktop = ActiveDesktopState {
            supported: edition.supports_active_desktop(),
            enabled: edition.supports_active_desktop(),
            html_wallpaper: if edition.supports_active_desktop() {
                Some("C:\\WINDOWS\\WEB\\Wallpaper\\Windows98.htm".to_string())
            } else {
                None
            },
            channel_bar_visible: edition == Win9xEdition::Windows98Se,
            web_items: if edition.supports_active_desktop() {
                vec!["Internet Explorer Channel Bar".to_string()]
            } else {
                Vec::new()
            },
        };

        let quick_launch_items = vec![
            QuickLaunchItem {
                id: "show_desktop".to_string(),
                label: "Show Desktop".to_string(),
                target: "explorer:show_desktop".to_string(),
            },
            QuickLaunchItem {
                id: "ie".to_string(),
                label: "Launch Internet Explorer Browser".to_string(),
                target: "C:\\Program Files\\Internet Explorer\\IEXPLORE.EXE".to_string(),
            },
            QuickLaunchItem {
                id: "oe".to_string(),
                label: "Launch Outlook Express".to_string(),
                target: "C:\\Program Files\\Outlook Express\\MSIMN.EXE".to_string(),
            },
            QuickLaunchItem {
                id: "channels".to_string(),
                label: "View Channels".to_string(),
                target: "explorer:channels".to_string(),
            },
        ];

        Self {
            edition,
            desktop_icons,
            start_menu_items,
            active_desktop,
            quick_launch_enabled: edition.supports_active_desktop(),
            quick_launch_items,
            my_briefcase: MyBriefcase::new(),
            network_neighborhood: NetworkNeighborhood::new_default(edition),
            control_panel_applets: control_panel_applets_9x(),
            open_applets: Vec::new(),
            add_remove_programs: AddRemovePrograms::new_default(edition),
            command_com: CommandCom::new(boot_cfg),
        }
    }

    pub fn open_control_panel_applet(&mut self, id_or_name: &str) -> Result<&ControlPanelApplet, String> {
        let needle = id_or_name.to_ascii_lowercase();
        let idx = self
            .control_panel_applets
            .iter()
            .position(|a| {
                a.id == needle
                    || a.display_name.to_ascii_lowercase() == needle
                    || a.cpl_module.to_ascii_lowercase() == needle
            })
            .ok_or_else(|| format!("Control Panel applet not found: {}", id_or_name))?;
        let applet_id = self.control_panel_applets[idx].id.to_string();
        if !self.open_applets.contains(&applet_id) {
            self.open_applets.push(applet_id);
        }
        Ok(&self.control_panel_applets[idx])
    }
}
