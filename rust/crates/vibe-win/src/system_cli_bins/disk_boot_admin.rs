use super::{CliOutput, SystemCliState};

#[derive(Debug, Clone)]
pub struct PartitionInfo {
    pub index: u32,
    pub part_type: String,
    pub size_mb: u64,
    pub offset_kb: u64,
    pub active: bool,
    pub volume_index: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct DiskInfo {
    pub index: u32,
    pub status: String,
    pub size_mb: u64,
    pub free_mb: u64,
    pub gpt: bool,
    pub partitions: Vec<PartitionInfo>,
}

#[derive(Debug, Clone)]
pub struct VolumeInfo {
    pub index: u32,
    pub letter: Option<char>,
    pub label: String,
    pub fs: String,
    pub vol_type: String,
    pub size_mb: u64,
    pub status: String,
    pub info: String,
    pub dirty: bool,
    pub bad_sectors: u32,
    pub used_kb: u64,
    pub alloc_unit_bytes: u32,
    pub serial: String,
}

#[derive(Debug, Clone)]
pub struct DiskSubsystem {
    pub disks: Vec<DiskInfo>,
    pub volumes: Vec<VolumeInfo>,
    pub selected_disk: Option<u32>,
    pub selected_partition: Option<u32>,
    pub selected_volume: Option<u32>,
}

impl DiskSubsystem {
    pub fn default_state() -> Self {
        let vol0 = VolumeInfo {
            index: 0,
            letter: Some('C'),
            label: "Windows".to_string(),
            fs: "NTFS".to_string(),
            vol_type: "Partition".to_string(),
            size_mb: 65536,
            status: "Healthy".to_string(),
            info: "Boot".to_string(),
            dirty: false,
            bad_sectors: 0,
            used_kb: 18_432_000,
            alloc_unit_bytes: 4096,
            serial: "4A9C-7E12".to_string(),
        };
        let disk0 = DiskInfo {
            index: 0,
            status: "Online".to_string(),
            size_mb: 131072,
            free_mb: 65536,
            gpt: false,
            partitions: vec![PartitionInfo {
                index: 1,
                part_type: "Primary".to_string(),
                size_mb: 65536,
                offset_kb: 1024,
                active: true,
                volume_index: Some(0),
            }],
        };
        let disk1 = DiskInfo {
            index: 1,
            status: "Online".to_string(),
            size_mb: 32768,
            free_mb: 32768,
            gpt: false,
            partitions: Vec::new(),
        };
        Self {
            disks: vec![disk0, disk1],
            volumes: vec![vol0],
            selected_disk: None,
            selected_partition: None,
            selected_volume: None,
        }
    }

    pub fn find_volume_by_letter(&self, letter: char) -> Option<&VolumeInfo> {
        let upper = letter.to_ascii_uppercase();
        self.volumes.iter().find(|v| v.letter == Some(upper))
    }

    pub fn find_volume_by_letter_mut(&mut self, letter: char) -> Option<&mut VolumeInfo> {
        let upper = letter.to_ascii_uppercase();
        self.volumes.iter_mut().find(|v| v.letter == Some(upper))
    }

    fn next_free_letter(&self) -> Option<char> {
        for b in b'D'..=b'Z' {
            let c = b as char;
            if self.volumes.iter().all(|v| v.letter != Some(c)) {
                return Some(c);
            }
        }
        None
    }

    fn next_volume_index(&self) -> u32 {
        self.volumes
            .iter()
            .map(|v| v.index)
            .max()
            .map_or(0, |m| m + 1)
    }
}

#[derive(Debug, Clone)]
pub struct BcdEntry {
    pub id: String,
    pub entry_type: String,
    pub elements: Vec<(String, String)>,
}

impl BcdEntry {
    pub fn get(&self, key: &str) -> Option<&str> {
        self.elements
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }

    pub fn set(&mut self, key: &str, value: &str) {
        if let Some(pair) = self
            .elements
            .iter_mut()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
        {
            pair.1 = value.to_string();
        } else {
            self.elements
                .push((key.to_ascii_lowercase(), value.to_string()));
        }
    }

    pub fn remove(&mut self, key: &str) -> bool {
        if let Some(pos) = self
            .elements
            .iter()
            .position(|(k, _)| k.eq_ignore_ascii_case(key))
        {
            self.elements.remove(pos);
            true
        } else {
            false
        }
    }
}

#[derive(Debug, Clone)]
pub struct BcdStore {
    pub entries: Vec<BcdEntry>,
    pub next_guid_seq: u32,
}

impl BcdStore {
    pub fn default_state() -> Self {
        let bootmgr = BcdEntry {
            id: "{bootmgr}".to_string(),
            entry_type: "Windows Boot Manager".to_string(),
            elements: vec![
                ("device".to_string(), "partition=C:".to_string()),
                ("description".to_string(), "Windows Boot Manager".to_string()),
                ("locale".to_string(), "en-US".to_string()),
                ("default".to_string(), "{current}".to_string()),
                ("displayorder".to_string(), "{current}".to_string()),
                ("timeout".to_string(), "30".to_string()),
            ],
        };
        let current = BcdEntry {
            id: "{current}".to_string(),
            entry_type: "Windows Boot Loader".to_string(),
            elements: vec![
                ("device".to_string(), "partition=C:".to_string()),
                (
                    "path".to_string(),
                    "\\Windows\\system32\\winload.exe".to_string(),
                ),
                ("description".to_string(), "Windows 10".to_string()),
                ("locale".to_string(), "en-US".to_string()),
                ("osdevice".to_string(), "partition=C:".to_string()),
                ("systemroot".to_string(), "\\Windows".to_string()),
                ("nx".to_string(), "OptIn".to_string()),
            ],
        };
        Self {
            entries: vec![bootmgr, current],
            next_guid_seq: 1,
        }
    }

    fn alloc_guid(&mut self) -> String {
        let seq = self.next_guid_seq;
        self.next_guid_seq += 1;
        format!("{{a1b2c3d4-0000-4000-8000-{seq:012x}}}")
    }

    fn resolve_id(&self, raw: &str) -> String {
        if raw.eq_ignore_ascii_case("{default}") {
            if let Some(bm) = self
                .entries
                .iter()
                .find(|e| e.id.eq_ignore_ascii_case("{bootmgr}"))
                && let Some(def) = bm.get("default")
            {
                return def.to_string();
            }
        }
        raw.to_string()
    }

    pub fn find(&self, id: &str) -> Option<&BcdEntry> {
        let resolved = self.resolve_id(id);
        self.entries
            .iter()
            .find(|e| e.id.eq_ignore_ascii_case(&resolved))
    }

    pub fn find_mut(&mut self, id: &str) -> Option<&mut BcdEntry> {
        let resolved = self.resolve_id(id);
        self.entries
            .iter_mut()
            .find(|e| e.id.eq_ignore_ascii_case(&resolved))
    }
}

#[derive(Debug, Clone)]
pub struct SfcStore {
    pub protected_files: Vec<(String, Vec<u8>)>,
}

impl SfcStore {
    pub fn default_state() -> Self {
        Self {
            protected_files: vec![
                (
                    "C:\\Windows\\System32\\ntoskrnl.exe".to_string(),
                    b"MZ\x90\x00NTOSKRNL_IMAGE_V10".to_vec(),
                ),
                (
                    "C:\\Windows\\System32\\kernel32.dll".to_string(),
                    b"MZ\x90\x00KERNEL32_IMAGE_V10".to_vec(),
                ),
                (
                    "C:\\Windows\\System32\\ntdll.dll".to_string(),
                    b"MZ\x90\x00NTDLL_IMAGE_V10".to_vec(),
                ),
                (
                    "C:\\Windows\\System32\\cmd.exe".to_string(),
                    b"MZ\x90\x00CMD_IMAGE_V10".to_vec(),
                ),
            ],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShutdownMode {
    Shutdown,
    Restart,
    Logoff,
    Hibernate,
}

#[derive(Debug, Clone)]
pub struct PendingShutdown {
    pub mode: ShutdownMode,
    pub timeout_secs: u32,
    pub force: bool,
    pub comment: String,
    pub target: String,
}

#[derive(Debug, Clone, Default)]
pub struct ShutdownState {
    pub pending: Option<PendingShutdown>,
    pub last_action: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PowerSetting {
    pub subgroup: String,
    pub name: String,
    pub ac_index: u32,
    pub dc_index: u32,
}

#[derive(Debug, Clone)]
pub struct PowerScheme {
    pub guid: String,
    pub name: String,
    pub settings: Vec<PowerSetting>,
}

#[derive(Debug, Clone)]
pub struct PowerState {
    pub schemes: Vec<PowerScheme>,
    pub active_guid: String,
    pub hibernate_enabled: bool,
}

impl PowerState {
    pub fn default_state() -> Self {
        let balanced = "381b4222-f694-41f0-9685-ff5bb260df2e".to_string();
        let high_perf = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c".to_string();
        let power_saver = "a1841308-3541-4fab-bc81-f71556f20b4a".to_string();
        Self {
            schemes: vec![
                PowerScheme {
                    guid: balanced.clone(),
                    name: "Balanced".to_string(),
                    settings: vec![
                        PowerSetting {
                            subgroup: "Display".to_string(),
                            name: "Turn off display after".to_string(),
                            ac_index: 600,
                            dc_index: 300,
                        },
                        PowerSetting {
                            subgroup: "Processor power management".to_string(),
                            name: "Minimum processor state".to_string(),
                            ac_index: 5,
                            dc_index: 5,
                        },
                        PowerSetting {
                            subgroup: "Processor power management".to_string(),
                            name: "Maximum processor state".to_string(),
                            ac_index: 100,
                            dc_index: 100,
                        },
                    ],
                },
                PowerScheme {
                    guid: high_perf,
                    name: "High performance".to_string(),
                    settings: vec![
                        PowerSetting {
                            subgroup: "Display".to_string(),
                            name: "Turn off display after".to_string(),
                            ac_index: 900,
                            dc_index: 600,
                        },
                        PowerSetting {
                            subgroup: "Processor power management".to_string(),
                            name: "Minimum processor state".to_string(),
                            ac_index: 100,
                            dc_index: 100,
                        },
                        PowerSetting {
                            subgroup: "Processor power management".to_string(),
                            name: "Maximum processor state".to_string(),
                            ac_index: 100,
                            dc_index: 100,
                        },
                    ],
                },
                PowerScheme {
                    guid: power_saver,
                    name: "Power saver".to_string(),
                    settings: vec![
                        PowerSetting {
                            subgroup: "Display".to_string(),
                            name: "Turn off display after".to_string(),
                            ac_index: 300,
                            dc_index: 120,
                        },
                        PowerSetting {
                            subgroup: "Processor power management".to_string(),
                            name: "Minimum processor state".to_string(),
                            ac_index: 5,
                            dc_index: 5,
                        },
                        PowerSetting {
                            subgroup: "Processor power management".to_string(),
                            name: "Maximum processor state".to_string(),
                            ac_index: 70,
                            dc_index: 50,
                        },
                    ],
                },
            ],
            active_guid: balanced,
            hibernate_enabled: true,
        }
    }

    fn resolve_scheme_guid(&self, input: &str) -> String {
        if input.eq_ignore_ascii_case("SCHEME_BALANCED") {
            "381b4222-f694-41f0-9685-ff5bb260df2e".to_string()
        } else if input.eq_ignore_ascii_case("SCHEME_MIN") {
            "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c".to_string()
        } else if input.eq_ignore_ascii_case("SCHEME_MAX") {
            "a1841308-3541-4fab-bc81-f71556f20b4a".to_string()
        } else if input.eq_ignore_ascii_case("SCHEME_CURRENT") {
            self.active_guid.clone()
        } else {
            input.to_ascii_lowercase()
        }
    }
}

pub fn run_chkdsk(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let mut drive: char = 'C';
    let mut fix = false;
    let mut recover = false;
    let mut dismount = false;

    for &arg in args {
        let up = arg.to_ascii_uppercase();
        if up == "/F" {
            fix = true;
        } else if up == "/R" {
            recover = true;
            fix = true;
        } else if up == "/X" {
            dismount = true;
            fix = true;
        } else if up == "/V" || up == "/I" || up == "/C" {
            // Accepted compatibility switches.
        } else if up.len() == 2 && up.ends_with(':') && up.as_bytes()[0].is_ascii_alphabetic() {
            drive = up.as_bytes()[0] as char;
        } else if up.starts_with('/') {
            return CliOutput::err(1, format!("Invalid parameter - {arg}\n"));
        }
    }

    let Some(vol) = state.disks.find_volume_by_letter_mut(drive) else {
        return CliOutput::err(
            3,
            format!("Cannot open volume for direct access: {drive}:\n"),
        );
    };

    let mut out = String::new();
    let fs = vol.fs.clone();
    out.push_str(&format!("The type of the file system is {fs}.\n"));
    if !vol.label.is_empty() {
        out.push_str(&format!("Volume label is {}.\n", vol.label));
    }
    out.push_str(&format!("Volume Serial Number is {}\n\n", vol.serial));

    if dismount {
        out.push_str("Volume dismounted. All opened handles to this volume are now invalid.\n");
    }

    if !fix {
        out.push_str("WARNING!  /F parameter not specified.\n");
        out.push_str("Running CHKDSK in read-only mode.\n\n");
    }

    if fs.eq_ignore_ascii_case("NTFS") {
        out.push_str("Stage 1: Examining basic file system structure ...\n");
        out.push_str("  256 file records processed.\n");
        out.push_str("File verification completed.\n");
        out.push_str("Stage 2: Examining file name linkage ...\n");
        out.push_str("  312 index entries processed.\n");
        out.push_str("Index verification completed.\n");
        out.push_str("Stage 3: Examining security descriptors ...\n");
        out.push_str("Security descriptor verification completed.\n");
        if recover {
            out.push_str("Stage 4: Looking for bad clusters in user file data ...\n");
            out.push_str("  240 files processed.\n");
            out.push_str("File data verification completed.\n");
            out.push_str("Stage 5: Looking for bad, free clusters ...\n");
            out.push_str("Free space verification is complete.\n");
        }
    } else {
        out.push_str("Windows is verifying files and folders...\n");
        out.push_str("File and folder verification is complete.\n");
        if recover {
            out.push_str("Windows is verifying free space...\n");
            out.push_str("Free space verification is complete.\n");
        }
    }

    let mut exit_code = 0;
    if vol.dirty {
        if fix {
            vol.dirty = false;
            out.push_str("\nWindows has made corrections to the file system.\n");
            out.push_str("No further action is required.\n");
        } else {
            exit_code = 3;
            out.push_str("\nWindows found problems with the file system.\n");
            out.push_str("Run CHKDSK with the /F (fix) option to correct these.\n");
        }
    } else {
        out.push_str("\nWindows has scanned the file system and found no problems.\n");
        out.push_str("No further action is required.\n");
    }

    let total_kb = vol.size_mb * 1024;
    let avail_kb = total_kb.saturating_sub(vol.used_kb);
    let bad_kb = u64::from(vol.bad_sectors) * (u64::from(vol.alloc_unit_bytes) / 1024).max(1);
    out.push_str(&format!(
        "\n{:12} KB total disk space.\n{:12} KB in use by files.\n{:12} KB in bad sectors.\n{:12} KB available on disk.\n\n{:12} bytes in each allocation unit.\n",
        total_kb, vol.used_kb, bad_kb, avail_kb, vol.alloc_unit_bytes
    ));

    CliOutput {
        exit_code,
        stdout: out,
        stderr: String::new(),
    }
}

pub fn run_diskpart(
    state: &mut SystemCliState,
    args: &[&str],
    stdin: Option<&str>,
) -> CliOutput {
    let mut script_lines: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if a.eq_ignore_ascii_case("/s") {
            if let Some(&script_path) = args.get(i + 1) {
                if let Some(content) = state.vfs.read_file_text(script_path) {
                    for line in content.lines() {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() && !trimmed.starts_with("rem ") {
                            script_lines.push(trimmed.to_string());
                        }
                    }
                } else {
                    return CliOutput::err(
                        1,
                        format!("DiskPart could not open script file: {script_path}\n"),
                    );
                }
                i += 2;
                continue;
            }
            return CliOutput::err(1, "Missing script path after /s.\n".to_string());
        } else {
            // Allow passing a single command directly in argv.
            script_lines.push(args[i..].join(" "));
            break;
        }
    }

    if script_lines.is_empty()
        && let Some(input) = stdin
    {
        for line in input.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.to_ascii_lowercase().starts_with("rem ") {
                script_lines.push(trimmed.to_string());
            }
        }
    }

    let mut out = String::from("Microsoft DiskPart version 10.0.19041.1\n\n");
    if script_lines.is_empty() {
        out.push_str("DISKPART> ");
        return CliOutput::ok(out);
    }

    for line in script_lines {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.is_empty() {
            continue;
        }
        let cmd = tokens[0].to_ascii_lowercase();
        match cmd.as_str() {
            "exit" => {
                out.push_str("Leaving DiskPart...\n");
                break;
            }
            "list" => {
                let target = tokens.get(1).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
                match target.as_str() {
                    "disk" => {
                        out.push_str("  Disk ###  Status         Size     Free     Dyn  Gpt\n");
                        out.push_str("  --------  -------------  -------  -------  ---  ---\n");
                        for d in &state.disks.disks {
                            let mark = if state.disks.selected_disk == Some(d.index) {
                                '*'
                            } else {
                                ' '
                            };
                            let gpt = if d.gpt { "*" } else { " " };
                            out.push_str(&format!(
                                "{} Disk {:<3}  {:<13}  {:>5} MB  {:>5} MB       {}\n",
                                mark, d.index, d.status, d.size_mb, d.free_mb, gpt
                            ));
                        }
                    }
                    "volume" => {
                        out.push_str(
                            "  Volume ###  Ltr  Label        Fs     Type        Size     Status     Info\n",
                        );
                        out.push_str(
                            "  ----------  ---  -----------  -----  ----------  -------  ---------  --------\n",
                        );
                        for v in &state.disks.volumes {
                            let mark = if state.disks.selected_volume == Some(v.index) {
                                '*'
                            } else {
                                ' '
                            };
                            let ltr = v.letter.map_or(' ', |c| c);
                            out.push_str(&format!(
                                "{} Volume {:<3}   {}   {:<11}  {:<5}  {:<10}  {:>5} MB  {:<9}  {}\n",
                                mark,
                                v.index,
                                ltr,
                                v.label,
                                v.fs,
                                v.vol_type,
                                v.size_mb,
                                v.status,
                                v.info
                            ));
                        }
                    }
                    "partition" => {
                        let Some(di) = state.disks.selected_disk else {
                            return CliOutput::err(1, "There is no disk selected.\n".to_string());
                        };
                        let Some(disk) = state.disks.disks.iter().find(|d| d.index == di) else {
                            return CliOutput::err(1, "Selected disk not found.\n".to_string());
                        };
                        out.push_str("  Partition ###  Type              Size     Offset\n");
                        out.push_str("  -------------  ----------------  -------  -------\n");
                        for p in &disk.partitions {
                            let mark = if state.disks.selected_partition == Some(p.index) {
                                '*'
                            } else {
                                ' '
                            };
                            out.push_str(&format!(
                                "{} Partition {:<3}  {:<16}  {:>5} MB  {:>5} KB\n",
                                mark, p.index, p.part_type, p.size_mb, p.offset_kb
                            ));
                        }
                    }
                    _ => {
                        return CliOutput::err(
                            1,
                            format!("Unknown LIST target: {}\n", tokens.get(1).copied().unwrap_or("")),
                        );
                    }
                }
            }
            "select" => {
                let target = tokens.get(1).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
                let val = tokens.get(2).copied().unwrap_or("");
                match target.as_str() {
                    "disk" => {
                        let Ok(idx) = val.parse::<u32>() else {
                            return CliOutput::err(1, "Invalid disk index.\n".to_string());
                        };
                        if state.disks.disks.iter().any(|d| d.index == idx) {
                            state.disks.selected_disk = Some(idx);
                            state.disks.selected_partition = None;
                            out.push_str(&format!("Disk {idx} is now the selected disk.\n"));
                        } else {
                            return CliOutput::err(
                                1,
                                format!("The disk you specified is not valid: {idx}.\n"),
                            );
                        }
                    }
                    "volume" => {
                        let found = if let Ok(idx) = val.parse::<u32>() {
                            state.disks.volumes.iter().find(|v| v.index == idx).map(|v| v.index)
                        } else if val.len() == 1 && val.as_bytes()[0].is_ascii_alphabetic() {
                            let ch = val.as_bytes()[0].to_ascii_uppercase() as char;
                            state
                                .disks
                                .volumes
                                .iter()
                                .find(|v| v.letter == Some(ch))
                                .map(|v| v.index)
                        } else {
                            None
                        };
                        if let Some(vidx) = found {
                            state.disks.selected_volume = Some(vidx);
                            out.push_str(&format!("Volume {vidx} is the selected volume.\n"));
                        } else {
                            return CliOutput::err(
                                1,
                                format!("The volume you specified is not valid: {val}.\n"),
                            );
                        }
                    }
                    "partition" => {
                        let Some(di) = state.disks.selected_disk else {
                            return CliOutput::err(1, "There is no disk selected.\n".to_string());
                        };
                        let Ok(pidx) = val.parse::<u32>() else {
                            return CliOutput::err(1, "Invalid partition index.\n".to_string());
                        };
                        let found = state
                            .disks
                            .disks
                            .iter()
                            .find(|d| d.index == di)
                            .and_then(|d| d.partitions.iter().find(|p| p.index == pidx))
                            .map(|p| (p.index, p.volume_index));
                        if let Some((pi, vi)) = found {
                            state.disks.selected_partition = Some(pi);
                            if let Some(v) = vi {
                                state.disks.selected_volume = Some(v);
                            }
                            out.push_str(&format!("Partition {pi} is now the selected partition.\n"));
                        } else {
                            return CliOutput::err(
                                1,
                                format!("The partition you specified is not valid: {pidx}.\n"),
                            );
                        }
                    }
                    _ => {
                        return CliOutput::err(1, format!("Unknown SELECT target: {target}\n"));
                    }
                }
            }
            "create" => {
                let kind = tokens.get(1).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
                let sub = tokens.get(2).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
                if kind != "partition" || sub != "primary" {
                    return CliOutput::err(
                        1,
                        "Expected: create partition primary [size=<mb>]\n".to_string(),
                    );
                }
                let Some(di) = state.disks.selected_disk else {
                    return CliOutput::err(1, "There is no disk selected.\n".to_string());
                };
                let mut req_size: Option<u64> = None;
                for &tok in &tokens[3..] {
                    let low = tok.to_ascii_lowercase();
                    if let Some(rest) = low.strip_prefix("size=") {
                        if let Ok(mb) = rest.parse::<u64>() {
                            req_size = Some(mb);
                        } else {
                            return CliOutput::err(1, format!("Invalid size: {tok}\n"));
                        }
                    }
                }
                let new_vol_idx = state.disks.next_volume_index();
                let Some(disk) = state.disks.disks.iter_mut().find(|d| d.index == di) else {
                    return CliOutput::err(1, "Selected disk not found.\n".to_string());
                };
                let size_mb = req_size.unwrap_or(disk.free_mb);
                if size_mb == 0 || size_mb > disk.free_mb {
                    return CliOutput::err(
                        1,
                        "No usable free extent could be found.\n".to_string(),
                    );
                }
                let new_part_idx = disk
                    .partitions
                    .iter()
                    .map(|p| p.index)
                    .max()
                    .map_or(1, |m| m + 1);
                let offset_kb = disk
                    .partitions
                    .last()
                    .map_or(1024, |p| p.offset_kb + p.size_mb * 1024);
                disk.free_mb -= size_mb;
                disk.partitions.push(PartitionInfo {
                    index: new_part_idx,
                    part_type: "Primary".to_string(),
                    size_mb,
                    offset_kb,
                    active: false,
                    volume_index: Some(new_vol_idx),
                });
                state.disks.volumes.push(VolumeInfo {
                    index: new_vol_idx,
                    letter: None,
                    label: String::new(),
                    fs: "RAW".to_string(),
                    vol_type: "Partition".to_string(),
                    size_mb,
                    status: "Healthy".to_string(),
                    info: String::new(),
                    dirty: false,
                    bad_sectors: 0,
                    used_kb: 0,
                    alloc_unit_bytes: 4096,
                    serial: format!("8F00-{new_vol_idx:04X}"),
                });
                state.disks.selected_partition = Some(new_part_idx);
                state.disks.selected_volume = Some(new_vol_idx);
                out.push_str("DiskPart succeeded in creating the specified partition.\n");
            }
            "format" => {
                let mut fs = "NTFS".to_string();
                let mut label: Option<String> = None;
                let mut quick = false;
                for &tok in &tokens[1..] {
                    let low = tok.to_ascii_lowercase();
                    if let Some(rest) = low.strip_prefix("fs=") {
                        fs = rest.to_ascii_uppercase();
                    } else if let Some(rest) = tok
                        .strip_prefix("label=")
                        .or_else(|| tok.strip_prefix("LABEL="))
                    {
                        label = Some(rest.trim_matches('"').to_string());
                    } else if low == "quick" {
                        quick = true;
                    }
                }
                let Some(vidx) = state.disks.selected_volume else {
                    return CliOutput::err(
                        1,
                        "There is no volume selected.\n".to_string(),
                    );
                };
                let Some(vol) = state.disks.volumes.iter_mut().find(|v| v.index == vidx) else {
                    return CliOutput::err(1, "Selected volume not found.\n".to_string());
                };
                vol.fs = fs;
                if let Some(lbl) = label {
                    vol.label = lbl;
                }
                vol.dirty = false;
                vol.used_kb = 0;
                if quick {
                    out.push_str("  100 percent completed\n");
                } else {
                    out.push_str("  100 percent completed (full format)\n");
                }
                out.push_str("DiskPart successfully formatted the volume.\n");
            }
            "assign" => {
                let mut req_letter: Option<char> = None;
                for &tok in &tokens[1..] {
                    let low = tok.to_ascii_lowercase();
                    if let Some(rest) = low.strip_prefix("letter=") {
                        let ch = rest.trim_end_matches(':');
                        if ch.len() == 1 && ch.as_bytes()[0].is_ascii_alphabetic() {
                            req_letter = Some(ch.as_bytes()[0].to_ascii_uppercase() as char);
                        } else {
                            return CliOutput::err(1, format!("Invalid drive letter: {tok}\n"));
                        }
                    }
                }
                let Some(vidx) = state.disks.selected_volume else {
                    return CliOutput::err(1, "There is no volume selected.\n".to_string());
                };
                let letter = match req_letter {
                    Some(c) => {
                        if state
                            .disks
                            .volumes
                            .iter()
                            .any(|v| v.index != vidx && v.letter == Some(c))
                        {
                            return CliOutput::err(
                                1,
                                format!("The specified drive letter {c}: is not free to be assigned.\n"),
                            );
                        }
                        c
                    }
                    None => match state.disks.next_free_letter() {
                        Some(c) => c,
                        None => {
                            return CliOutput::err(
                                1,
                                "No free drive letters are available.\n".to_string(),
                            );
                        }
                    },
                };
                if let Some(vol) = state.disks.volumes.iter_mut().find(|v| v.index == vidx) {
                    vol.letter = Some(letter);
                }
                out.push_str("DiskPart successfully assigned the drive letter or mount point.\n");
            }
            "remove" => {
                let Some(vidx) = state.disks.selected_volume else {
                    return CliOutput::err(1, "There is no volume selected.\n".to_string());
                };
                if let Some(vol) = state.disks.volumes.iter_mut().find(|v| v.index == vidx) {
                    vol.letter = None;
                }
                out.push_str("DiskPart successfully removed the drive letter or mount point.\n");
            }
            "active" => {
                let (Some(di), Some(pi)) =
                    (state.disks.selected_disk, state.disks.selected_partition)
                else {
                    return CliOutput::err(1, "There is no partition selected.\n".to_string());
                };
                if let Some(disk) = state.disks.disks.iter_mut().find(|d| d.index == di) {
                    for p in &mut disk.partitions {
                        p.active = p.index == pi;
                    }
                }
                out.push_str("DiskPart marked the current partition as active.\n");
            }
            "clean" => {
                let Some(di) = state.disks.selected_disk else {
                    return CliOutput::err(1, "There is no disk selected.\n".to_string());
                };
                let mut removed_vols = Vec::new();
                if let Some(disk) = state.disks.disks.iter_mut().find(|d| d.index == di) {
                    for p in &disk.partitions {
                        if let Some(vi) = p.volume_index {
                            removed_vols.push(vi);
                        }
                    }
                    disk.partitions.clear();
                    disk.free_mb = disk.size_mb;
                }
                state
                    .disks
                    .volumes
                    .retain(|v| !removed_vols.contains(&v.index));
                state.disks.selected_partition = None;
                state.disks.selected_volume = None;
                out.push_str("DiskPart succeeded in cleaning the disk.\n");
            }
            _ => {
                return CliOutput::err(1, format!("Unknown DiskPart command: {line}\n"));
            }
        }
    }

    CliOutput::ok(out)
}

pub fn run_sfc(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let mut scannow = false;
    let mut verifyonly = false;
    let mut target_file: Option<(String, bool)> = None;

    for &arg in args {
        let low = arg.to_ascii_lowercase();
        if low == "/scannow" {
            scannow = true;
        } else if low == "/verifyonly" {
            verifyonly = true;
        } else if let Some(rest) = arg
            .strip_prefix("/scanfile=")
            .or_else(|| arg.strip_prefix("/SCANFILE="))
        {
            target_file = Some((rest.to_string(), true));
        } else if let Some(rest) = arg
            .strip_prefix("/verifyfile=")
            .or_else(|| arg.strip_prefix("/VERIFYFILE="))
        {
            target_file = Some((rest.to_string(), false));
        } else {
            return CliOutput::err(1, format!("Invalid SFC option: {arg}\n"));
        }
    }

    if !scannow && !verifyonly && target_file.is_none() {
        return CliOutput::ok(
            "Microsoft (R) Windows (R) Resource Checker Version 6.0\n\nSFC [/SCANNOW] [/VERIFYONLY] [/SCANFILE=<file>] [/VERIFYFILE=<file>]\n"
                .to_string(),
        );
    }

    let mut out = String::new();
    out.push_str("Beginning system scan.  This process will take some time.\n\n");
    out.push_str("Beginning verification phase of system scan.\n");
    out.push_str("Verification 100% complete.\n\n");

    let mut corrupt_paths: Vec<(String, Vec<u8>)> = Vec::new();
    let files_to_check: Vec<(String, Vec<u8>)> = if let Some((ref path, _)) = target_file {
        let norm = super::normalize_win_path(path);
        state
            .sfc
            .protected_files
            .iter()
            .filter(|(p, _)| super::normalize_win_path(p).eq_ignore_ascii_case(&norm))
            .cloned()
            .collect()
    } else {
        state.sfc.protected_files.clone()
    };

    for (path, expected) in files_to_check {
        match state.vfs.read_file_bytes(&path) {
            Some(actual) if actual == expected.as_slice() => {}
            _ => corrupt_paths.push((path, expected)),
        }
    }

    let repair = scannow || target_file.as_ref().is_some_and(|(_, rep)| *rep);
    if corrupt_paths.is_empty() {
        out.push_str("Windows Resource Protection did not find any integrity violations.\n");
        CliOutput::ok(out)
    } else if repair {
        for (path, expected) in &corrupt_paths {
            let _ = state.vfs.write_file(path, expected.clone());
        }
        out.push_str(&format!(
            "Windows Resource Protection found corrupt files ({}) and successfully repaired them.\n",
            corrupt_paths.len()
        ));
        out.push_str("Details are included in the CBS.Log windir\\Logs\\CBS\\CBS.log.\n");
        CliOutput::ok(out)
    } else {
        out.push_str(&format!(
            "Windows Resource Protection found integrity violations ({} file(s)).\n",
            corrupt_paths.len()
        ));
        out.push_str("Details are included in the CBS.Log windir\\Logs\\CBS\\CBS.log.\n");
        CliOutput {
            exit_code: 1,
            stdout: out,
            stderr: String::new(),
        }
    }
}

fn format_bcd_entry(entry: &BcdEntry) -> String {
    let mut s = String::new();
    s.push_str(&format!("{}\n", entry.entry_type));
    s.push_str(&"-".repeat(entry.entry_type.len()));
    s.push('\n');
    s.push_str(&format!("{:<24}{}\n", "identifier", entry.id));
    for (k, v) in &entry.elements {
        s.push_str(&format!("{k:<24}{v}\n"));
    }
    s.push('\n');
    s
}

pub fn run_bcdedit(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return run_bcdedit(state, &["/enum", "active"]);
    }

    let cmd = args[0].to_ascii_lowercase();
    match cmd.as_str() {
        "/enum" => {
            let filter = args.get(1).copied().unwrap_or("active");
            let mut out = String::new();
            if filter.eq_ignore_ascii_case("all") || filter.eq_ignore_ascii_case("active") {
                for entry in &state.bcd.entries {
                    out.push_str(&format_bcd_entry(entry));
                }
                CliOutput::ok(out)
            } else if let Some(entry) = state.bcd.find(filter) {
                CliOutput::ok(format_bcd_entry(entry))
            } else {
                CliOutput::err(
                    1,
                    format!("The specified entry identifier is not valid: {filter}\n"),
                )
            }
        }
        "/set" => {
            let (id, key, val) = if args.len() >= 4 && args[1].starts_with('{') {
                (args[1], args[2], args[3..].join(" "))
            } else if args.len() >= 3 {
                ("{current}", args[1], args[2..].join(" "))
            } else {
                return CliOutput::err(
                    1,
                    "Usage: bcdedit /set [{id}] <datatype> <value>\n".to_string(),
                );
            };
            let Some(entry) = state.bcd.find_mut(id) else {
                return CliOutput::err(1, format!("Entry not found: {id}\n"));
            };
            entry.set(key, &val);
            CliOutput::ok("The operation completed successfully.\n".to_string())
        }
        "/deletevalue" => {
            let (id, key) = if args.len() >= 3 && args[1].starts_with('{') {
                (args[1], args[2])
            } else if args.len() >= 2 {
                ("{current}", args[1])
            } else {
                return CliOutput::err(
                    1,
                    "Usage: bcdedit /deletevalue [{id}] <datatype>\n".to_string(),
                );
            };
            let Some(entry) = state.bcd.find_mut(id) else {
                return CliOutput::err(1, format!("Entry not found: {id}\n"));
            };
            if entry.remove(key) {
                CliOutput::ok("The operation completed successfully.\n".to_string())
            } else {
                CliOutput::err(
                    1,
                    format!("An error occurred while attempting to delete the specified data element: {key}\n"),
                )
            }
        }
        "/create" => {
            let mut desc = "New Boot Entry".to_string();
            let mut app_type = "osloader".to_string();
            let mut i = 1;
            while i < args.len() {
                if args[i].eq_ignore_ascii_case("/d") {
                    if let Some(&d) = args.get(i + 1) {
                        desc = d.trim_matches('"').to_string();
                        i += 2;
                        continue;
                    }
                } else if args[i].eq_ignore_ascii_case("/application")
                    && let Some(&a) = args.get(i + 1)
                {
                    app_type = a.to_ascii_lowercase();
                    i += 2;
                    continue;
                }
                i += 1;
            }
            let entry_type = match app_type.as_str() {
                "osloader" => "Windows Boot Loader",
                "resume" => "Resume from Hibernate",
                _ => "Boot Application",
            };
            let guid = state.bcd.alloc_guid();
            state.bcd.entries.push(BcdEntry {
                id: guid.clone(),
                entry_type: entry_type.to_string(),
                elements: vec![("description".to_string(), desc)],
            });
            CliOutput::ok(format!("The entry {guid} was successfully created.\n"))
        }
        "/copy" => {
            let Some(&src_id) = args.get(1) else {
                return CliOutput::err(
                    1,
                    "Usage: bcdedit /copy <id> /d <description>\n".to_string(),
                );
            };
            let mut desc = None;
            let mut i = 2;
            while i < args.len() {
                if args[i].eq_ignore_ascii_case("/d")
                    && let Some(&d) = args.get(i + 1)
                {
                    desc = Some(d.trim_matches('"').to_string());
                    i += 2;
                    continue;
                }
                i += 1;
            }
            let Some(src) = state.bcd.find(src_id).cloned() else {
                return CliOutput::err(1, format!("Entry not found: {src_id}\n"));
            };
            let guid = state.bcd.alloc_guid();
            let mut cloned = src;
            cloned.id = guid.clone();
            if let Some(d) = desc {
                cloned.set("description", &d);
            }
            state.bcd.entries.push(cloned);
            CliOutput::ok(format!("The entry was successfully copied to {guid}.\n"))
        }
        "/delete" => {
            let Some(&target_id) = args.get(1) else {
                return CliOutput::err(1, "Usage: bcdedit /delete <id> [/f]\n".to_string());
            };
            let force = args[2..].iter().any(|a| a.eq_ignore_ascii_case("/f"));
            let resolved = state.bcd.resolve_id(target_id);
            if resolved.eq_ignore_ascii_case("{bootmgr}") && !force {
                return CliOutput::err(
                    1,
                    "Cannot delete {bootmgr} without /f.\n".to_string(),
                );
            }
            if let Some(pos) = state
                .bcd
                .entries
                .iter()
                .position(|e| e.id.eq_ignore_ascii_case(&resolved))
            {
                state.bcd.entries.remove(pos);
                CliOutput::ok("The operation completed successfully.\n".to_string())
            } else {
                CliOutput::err(1, format!("Entry not found: {target_id}\n"))
            }
        }
        "/default" => {
            let Some(&target_id) = args.get(1) else {
                return CliOutput::err(1, "Usage: bcdedit /default <id>\n".to_string());
            };
            if state.bcd.find(target_id).is_none() {
                return CliOutput::err(1, format!("Entry not found: {target_id}\n"));
            }
            let resolved = state.bcd.resolve_id(target_id);
            if let Some(bm) = state.bcd.find_mut("{bootmgr}") {
                bm.set("default", &resolved);
                CliOutput::ok("The operation completed successfully.\n".to_string())
            } else {
                CliOutput::err(1, "Windows Boot Manager entry {bootmgr} not found.\n".to_string())
            }
        }
        "/timeout" => {
            let Some(&secs_str) = args.get(1) else {
                return CliOutput::err(1, "Usage: bcdedit /timeout <seconds>\n".to_string());
            };
            let Ok(secs) = secs_str.parse::<u32>() else {
                return CliOutput::err(1, format!("Invalid timeout value: {secs_str}\n"));
            };
            if let Some(bm) = state.bcd.find_mut("{bootmgr}") {
                bm.set("timeout", &secs.to_string());
                CliOutput::ok("The operation completed successfully.\n".to_string())
            } else {
                CliOutput::err(1, "Windows Boot Manager entry {bootmgr} not found.\n".to_string())
            }
        }
        _ => CliOutput::err(
            1,
            format!("The command is not recognized: {}\n", args[0]),
        ),
    }
}

pub fn run_shutdown(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let mut mode: Option<ShutdownMode> = None;
    let mut abort = false;
    let mut force = false;
    let mut timeout: Option<u32> = None;
    let mut comment = String::new();
    let mut target = "localhost".to_string();

    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        let low = a.to_ascii_lowercase();
        match low.as_str() {
            "/s" | "-s" => mode = Some(ShutdownMode::Shutdown),
            "/r" | "-r" => mode = Some(ShutdownMode::Restart),
            "/l" | "-l" => mode = Some(ShutdownMode::Logoff),
            "/h" | "-h" => mode = Some(ShutdownMode::Hibernate),
            "/a" | "-a" => abort = true,
            "/f" | "-f" => force = true,
            "/t" | "-t" => {
                let Some(&val) = args.get(i + 1) else {
                    return CliOutput::err(1, "Missing timeout value for /t.\n".to_string());
                };
                let Ok(secs) = val.parse::<u32>() else {
                    return CliOutput::err(1, format!("Invalid timeout value: {val}\n"));
                };
                if secs > 315_360_000 {
                    return CliOutput::err(
                        1,
                        "The valid range for /t is 0-315360000.\n".to_string(),
                    );
                }
                timeout = Some(secs);
                i += 2;
                continue;
            }
            "/c" | "-c" => {
                let Some(&val) = args.get(i + 1) else {
                    return CliOutput::err(1, "Missing comment text for /c.\n".to_string());
                };
                if val.len() > 512 {
                    return CliOutput::err(
                        1,
                        "Comment length cannot exceed 512 characters.\n".to_string(),
                    );
                }
                comment = val.trim_matches('"').to_string();
                i += 2;
                continue;
            }
            "/m" | "-m" => {
                if let Some(&val) = args.get(i + 1) {
                    target = val.trim_start_matches('\\').to_string();
                    i += 2;
                    continue;
                }
                return CliOutput::err(1, "Missing computer name for /m.\n".to_string());
            }
            _ => {
                return CliOutput::err(1, format!("Invalid shutdown option: {a}\n"));
            }
        }
        i += 1;
    }

    if abort {
        if state.shutdown.pending.take().is_some() {
            state.shutdown.last_action = Some("aborted".to_string());
            return CliOutput::ok("The scheduled shutdown has been cancelled.\n".to_string());
        }
        return CliOutput::err(
            1116,
            "Unable to abort the system shutdown because no shutdown was in progress.(1116)\n"
                .to_string(),
        );
    }

    let Some(m) = mode else {
        return CliOutput::ok(
            "Usage: shutdown [/s | /r | /l | /h | /a] [/f] [/t xxx] [/c \"comment\"]\n".to_string(),
        );
    };

    match m {
        ShutdownMode::Hibernate => {
            if !state.power.hibernate_enabled {
                return CliOutput::err(
                    1,
                    "Hibernation is not enabled on this system.\n".to_string(),
                );
            }
            state.shutdown.last_action = Some("hibernate".to_string());
            CliOutput::ok("System is hibernating...\n".to_string())
        }
        ShutdownMode::Logoff => {
            state.shutdown.last_action = Some("logoff".to_string());
            CliOutput::ok("Logging off current session...\n".to_string())
        }
        ShutdownMode::Shutdown | ShutdownMode::Restart => {
            let secs = timeout.unwrap_or(30);
            if secs > 0 {
                force = true;
            }
            let action = if m == ShutdownMode::Restart {
                "restart"
            } else {
                "shutdown"
            };
            state.shutdown.pending = Some(PendingShutdown {
                mode: m,
                timeout_secs: secs,
                force,
                comment: comment.clone(),
                target: target.clone(),
            });
            state.shutdown.last_action = Some(format!("{action} in {secs}s"));
            let mut msg = format!("Scheduled system {action} on {target} in {secs} second(s).");
            if !comment.is_empty() {
                msg.push_str(&format!(" Comment: {comment}"));
            }
            msg.push('\n');
            CliOutput::ok(msg)
        }
    }
}

pub fn run_powercfg(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::ok(
            "POWERCFG /LIST | /SETACTIVE <GUID> | /QUERY [GUID] | /HIBERNATE <ON|OFF>\n"
                .to_string(),
        );
    }

    let cmd = args[0].to_ascii_lowercase();
    match cmd.as_str() {
        "/list" | "/l" | "-list" | "-l" => {
            let mut out = String::from("Existing Power Schemes (* Active)\n");
            out.push_str("-----------------------------------\n");
            for s in &state.power.schemes {
                let star = if s.guid.eq_ignore_ascii_case(&state.power.active_guid) {
                    " *"
                } else {
                    ""
                };
                out.push_str(&format!(
                    "Power Scheme GUID: {}  ({}){}\n",
                    s.guid, s.name, star
                ));
            }
            CliOutput::ok(out)
        }
        "/getactivescheme" | "-getactivescheme" => {
            if let Some(s) = state
                .power
                .schemes
                .iter()
                .find(|s| s.guid.eq_ignore_ascii_case(&state.power.active_guid))
            {
                CliOutput::ok(format!("Power Scheme GUID: {}  ({})\n", s.guid, s.name))
            } else {
                CliOutput::err(1, "No active power scheme found.\n".to_string())
            }
        }
        "/setactive" | "/s" | "-setactive" | "-s" => {
            let Some(&raw) = args.get(1) else {
                return CliOutput::err(1, "Usage: powercfg /setactive <scheme_GUID>\n".to_string());
            };
            let guid = state.power.resolve_scheme_guid(raw);
            if state
                .power
                .schemes
                .iter()
                .any(|s| s.guid.eq_ignore_ascii_case(&guid))
            {
                state.power.active_guid = guid;
                CliOutput::ok(String::new())
            } else {
                CliOutput::err(1, format!("The power scheme {raw} does not exist.\n"))
            }
        }
        "/query" | "/q" | "-query" | "-q" => {
            let target_guid = args
                .get(1)
                .map(|g| state.power.resolve_scheme_guid(g))
                .unwrap_or_else(|| state.power.active_guid.clone());
            let Some(scheme) = state
                .power
                .schemes
                .iter()
                .find(|s| s.guid.eq_ignore_ascii_case(&target_guid))
            else {
                return CliOutput::err(
                    1,
                    format!("The power scheme {target_guid} does not exist.\n"),
                );
            };
            let mut out = format!("Power Scheme GUID: {}  ({})\n", scheme.guid, scheme.name);
            for setting in &scheme.settings {
                out.push_str(&format!(
                    "  Subgroup: {}\n    Power Setting: {}\n      Current AC Power Setting Index: 0x{:08x}\n      Current DC Power Setting Index: 0x{:08x}\n",
                    setting.subgroup, setting.name, setting.ac_index, setting.dc_index
                ));
            }
            CliOutput::ok(out)
        }
        "/hibernate" | "/h" | "-hibernate" | "-h" => {
            let Some(&mode) = args.get(1) else {
                return CliOutput::err(1, "Usage: powercfg /hibernate <on|off>\n".to_string());
            };
            if mode.eq_ignore_ascii_case("on") {
                state.power.hibernate_enabled = true;
                CliOutput::ok(String::new())
            } else if mode.eq_ignore_ascii_case("off") {
                state.power.hibernate_enabled = false;
                CliOutput::ok(String::new())
            } else {
                CliOutput::err(1, format!("Invalid parameter: {mode}\n"))
            }
        }
        "/availablesleepstates" | "/a" => {
            let mut out = String::from("The following sleep states are available on this system:\n");
            out.push_str("    Standby ( S3 )\n");
            if state.power.hibernate_enabled {
                out.push_str("    Hibernate\n");
                out.push_str("    Fast Startup\n");
            }
            CliOutput::ok(out)
        }
        _ => CliOutput::err(1, format!("Invalid Parameters -- try \"/?\" for help: {}\n", args[0])),
    }
}
