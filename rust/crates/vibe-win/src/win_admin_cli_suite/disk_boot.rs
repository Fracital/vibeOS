use std::collections::BTreeMap;

use super::{AdminEnv, BcdEntry, CliOutput, PartitionInfo, VolumeInfo};

fn parse_key_val<'a>(token: &'a str, key: &str) -> Option<&'a str> {
    let prefix = format!("{}=", key);
    if token.len() > prefix.len() && token[..prefix.len()].eq_ignore_ascii_case(&prefix) {
        Some(&token[prefix.len()..])
    } else {
        None
    }
}

fn generate_volume_serial(seed: u64, label: &str, fs: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325 ^ seed.wrapping_mul(0x9e3779b97f4a7c15);
    for b in label.bytes().chain(fs.bytes()) {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    let hi = ((h >> 16) & 0xffff) as u16;
    let lo = (h & 0xffff) as u16;
    format!("{:04X}-{:04X}", hi, lo)
}

pub fn run_diskpart(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let script_text = if args.len() >= 2 && args[0].eq_ignore_ascii_case("/s") {
        let path = env.resolve_path(args[1]);
        match env.vfs.read_file(&path) {
            Some(bytes) => String::from_utf8_lossy(bytes).into_owned(),
            None => {
                return CliOutput::err(
                    1,
                    format!("DiskPart could not open the script file: {}\n", path),
                );
            }
        }
    } else if !args.is_empty() {
        args.join(" ")
    } else {
        return CliOutput::ok(
            "Microsoft DiskPart version 10.0.19041.964\n\nCopyright (C) Microsoft Corporation.\nOn computer: VIBEOS-PC\n"
                .to_string(),
        );
    };

    let mut out = String::from(
        "Microsoft DiskPart version 10.0.19041.964\n\nCopyright (C) Microsoft Corporation.\nOn computer: VIBEOS-PC\n\n",
    );

    let lines: Vec<String> = script_text
        .split(|c| c == '\n' || c == ';')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.starts_with('#') && !s.to_ascii_lowercase().starts_with("rem "))
        .collect();

    for line in lines {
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
                let target = tokens.get(1).copied().unwrap_or("").to_ascii_lowercase();
                match target.as_str() {
                    "disk" => {
                        out.push_str("  Disk ###  Status         Size     Free     Dyn  Gpt\n");
                        out.push_str("  --------  -------------  -------  -------  ---  ---\n");
                        for d in &env.disks.disks {
                            let mark = if env.disks.selected_disk == Some(d.number) {
                                "*"
                            } else {
                                " "
                            };
                            let gpt = if d.gpt { "*" } else { " " };
                            out.push_str(&format!(
                                "{} Disk {:<4} {:<14} {:>4} GB  {:>4} GB       {}\n",
                                mark,
                                d.number,
                                d.status,
                                d.size_mb / 1024,
                                d.free_mb / 1024,
                                gpt
                            ));
                        }
                        out.push('\n');
                    }
                    "volume" => {
                        out.push_str("  Volume ###  Ltr  Label        Fs     Type        Size     Status     Info\n");
                        out.push_str("  ----------  ---  -----------  -----  ----------  -------  ---------  --------\n");
                        for v in &env.disks.volumes {
                            let mark = if env.disks.selected_volume == Some(v.number) {
                                "*"
                            } else {
                                " "
                            };
                            let ltr = v.letter.map(|c| c.to_string()).unwrap_or_default();
                            out.push_str(&format!(
                                "{} Volume {:<3}  {:<3}  {:<11}  {:<5}  {:<10}  {:>4} GB  {:<9}  {}\n",
                                mark,
                                v.number,
                                ltr,
                                v.label,
                                v.fs,
                                v.vol_type,
                                v.size_mb / 1024,
                                v.status,
                                v.info
                            ));
                        }
                        out.push('\n');
                    }
                    "partition" => {
                        let Some(disk_num) = env.disks.selected_disk else {
                            out.push_str("There is no disk selected.\nSelect a disk and try again.\n\n");
                            continue;
                        };
                        out.push_str("  Partition ###  Type              Size     Offset\n");
                        out.push_str("  -------------  ----------------  -------  -------\n");
                        for p in env.disks.partitions.iter().filter(|p| p.disk == disk_num) {
                            let mark = if env.disks.selected_partition == Some(p.number) {
                                "*"
                            } else {
                                " "
                            };
                            out.push_str(&format!(
                                "{} Partition {:<3}  {:<16}  {:>4} MB  {:>4} MB\n",
                                mark, p.number, p.part_type, p.size_mb, p.offset_mb
                            ));
                        }
                        out.push('\n');
                    }
                    _ => {
                        out.push_str("Invalid list target.\n\n");
                    }
                }
            }
            "select" => {
                let target = tokens.get(1).copied().unwrap_or("").to_ascii_lowercase();
                let ident = tokens.get(2).copied().unwrap_or("");
                match target.as_str() {
                    "disk" => {
                        if let Ok(num) = ident.parse::<u32>() {
                            if env.disks.disks.iter().any(|d| d.number == num) {
                                env.disks.selected_disk = Some(num);
                                env.disks.selected_partition = None;
                                out.push_str(&format!("Disk {} is now the selected disk.\n\n", num));
                            } else {
                                out.push_str("The disk you specified is not valid.\n\n");
                            }
                        } else {
                            out.push_str("The disk you specified is not valid.\n\n");
                        }
                    }
                    "volume" => {
                        let found = if let Ok(num) = ident.parse::<u32>() {
                            env.disks.volumes.iter().find(|v| v.number == num).map(|v| v.number)
                        } else if ident.len() == 1 {
                            let ch = ident.chars().next().unwrap_or(' ').to_ascii_uppercase();
                            env.disks
                                .volumes
                                .iter()
                                .find(|v| v.letter == Some(ch))
                                .map(|v| v.number)
                        } else {
                            None
                        };
                        if let Some(vnum) = found {
                            env.disks.selected_volume = Some(vnum);
                            out.push_str(&format!("Volume {} is the selected volume.\n\n", vnum));
                        } else {
                            out.push_str("The volume you specified is not valid.\n\n");
                        }
                    }
                    "partition" => {
                        if let (Some(disk_num), Ok(pnum)) =
                            (env.disks.selected_disk, ident.parse::<u32>())
                        {
                            if env
                                .disks
                                .partitions
                                .iter()
                                .any(|p| p.disk == disk_num && p.number == pnum)
                            {
                                env.disks.selected_partition = Some(pnum);
                                out.push_str(&format!(
                                    "Partition {} is now the selected partition.\n\n",
                                    pnum
                                ));
                            } else {
                                out.push_str("The partition you specified is not valid.\n\n");
                            }
                        } else {
                            out.push_str("There is no disk selected.\n\n");
                        }
                    }
                    _ => {
                        out.push_str("Invalid select target.\n\n");
                    }
                }
            }
            "create" => {
                let kind = tokens.get(1).copied().unwrap_or("").to_ascii_lowercase();
                let sub = tokens.get(2).copied().unwrap_or("").to_ascii_lowercase();
                if kind == "partition" && sub == "primary" {
                    let Some(disk_num) = env.disks.selected_disk else {
                        out.push_str("There is no disk selected.\n\n");
                        continue;
                    };
                    let req_size = tokens
                        .iter()
                        .skip(3)
                        .find_map(|t| parse_key_val(t, "size").and_then(|v| v.parse::<u64>().ok()));
                    let Some(disk) = env.disks.disks.iter_mut().find(|d| d.number == disk_num) else {
                        out.push_str("Selected disk not found.\n\n");
                        continue;
                    };
                    if disk.free_mb == 0 {
                        out.push_str("No usable free extent could be found.\n\n");
                        continue;
                    }
                    let size_mb = req_size.unwrap_or(disk.free_mb).min(disk.free_mb);
                    let offset_mb = disk.size_mb.saturating_sub(disk.free_mb) + 1;
                    disk.free_mb = disk.free_mb.saturating_sub(size_mb);

                    let next_pnum = env
                        .disks
                        .partitions
                        .iter()
                        .filter(|p| p.disk == disk_num)
                        .map(|p| p.number)
                        .max()
                        .unwrap_or(0)
                        + 1;
                    env.disks.partitions.push(PartitionInfo {
                        disk: disk_num,
                        number: next_pnum,
                        part_type: "Primary".to_string(),
                        size_mb,
                        offset_mb,
                        active: false,
                    });
                    env.disks.selected_partition = Some(next_pnum);

                    let next_vnum = env
                        .disks
                        .volumes
                        .iter()
                        .map(|v| v.number)
                        .max()
                        .map(|m| m + 1)
                        .unwrap_or(0);
                    env.disks.volumes.push(VolumeInfo {
                        number: next_vnum,
                        disk: disk_num,
                        letter: None,
                        label: String::new(),
                        fs: "RAW".to_string(),
                        vol_type: "Partition".to_string(),
                        size_mb,
                        status: "Healthy".to_string(),
                        info: String::new(),
                        serial: "0000-0000".to_string(),
                    });
                    env.disks.selected_volume = Some(next_vnum);
                    out.push_str("DiskPart succeeded in creating the specified partition.\n\n");
                } else {
                    out.push_str("Unsupported create syntax.\n\n");
                }
            }
            "format" => {
                let Some(vnum) = env.disks.selected_volume else {
                    out.push_str("There is no volume selected.\n\n");
                    continue;
                };
                let mut fs = "NTFS".to_string();
                let mut label: Option<String> = None;
                let mut quick = false;
                for tok in tokens.iter().skip(1) {
                    if let Some(v) = parse_key_val(tok, "fs") {
                        fs = v.to_ascii_uppercase();
                    } else if let Some(v) = parse_key_val(tok, "label") {
                        label = Some(v.trim_matches('"').to_string());
                    } else if tok.eq_ignore_ascii_case("quick") {
                        quick = true;
                    }
                }
                env.disks.format_counter += 1;
                let seed = env.disks.format_counter;
                if let Some(vol) = env.disks.volumes.iter_mut().find(|v| v.number == vnum) {
                    vol.fs = fs.clone();
                    if let Some(lbl) = label {
                        vol.label = lbl;
                    }
                    vol.serial = generate_volume_serial(seed, &vol.label, &vol.fs);
                    let mode = if quick { " (quick)" } else { "" };
                    out.push_str(&format!(
                        "  100 percent completed\n\nDiskPart successfully formatted the volume{}.\n\n",
                        mode
                    ));
                }
            }
            "assign" => {
                let Some(vnum) = env.disks.selected_volume else {
                    out.push_str("There is no volume selected.\n\n");
                    continue;
                };
                let req_letter = tokens
                    .iter()
                    .skip(1)
                    .find_map(|t| parse_key_val(t, "letter"))
                    .and_then(|s| s.chars().next())
                    .map(|c| c.to_ascii_uppercase());
                let letter = match req_letter {
                    Some(c) if c.is_ascii_alphabetic() => c,
                    _ => {
                        let used: Vec<char> =
                            env.disks.volumes.iter().filter_map(|v| v.letter).collect();
                        ('D'..='Z').find(|c| !used.contains(c)).unwrap_or('Z')
                    }
                };
                if let Some(vol) = env.disks.volumes.iter_mut().find(|v| v.number == vnum) {
                    vol.letter = Some(letter);
                    out.push_str(&format!(
                        "DiskPart successfully assigned the drive letter or mount point ({}:).\n\n",
                        letter
                    ));
                }
            }
            "detail" => {
                let target = tokens.get(1).copied().unwrap_or("").to_ascii_lowercase();
                if target == "disk" {
                    let Some(disk_num) = env.disks.selected_disk else {
                        out.push_str("There is no disk selected.\n\n");
                        continue;
                    };
                    if let Some(disk) = env.disks.disks.iter().find(|d| d.number == disk_num) {
                        out.push_str(&format!("{}\n", disk.model));
                        out.push_str(&format!("Disk ID: {{{}}}\n", disk.disk_id));
                        out.push_str(&format!("Type   : {}\n", disk.bus_type));
                        out.push_str(&format!("Status : {}\n", disk.status));
                        out.push_str("Read-only              : No\n");
                        out.push_str(&format!(
                            "Boot Disk              : {}\n\n",
                            if disk.number == 0 { "Yes" } else { "No" }
                        ));
                        out.push_str("  Volume ###  Ltr  Label        Fs     Type        Size     Status     Info\n");
                        out.push_str("  ----------  ---  -----------  -----  ----------  -------  ---------  --------\n");
                        for v in env.disks.volumes.iter().filter(|v| v.disk == disk_num) {
                            let ltr = v.letter.map(|c| c.to_string()).unwrap_or_default();
                            out.push_str(&format!(
                                "  Volume {:<3}  {:<3}  {:<11}  {:<5}  {:<10}  {:>4} GB  {:<9}  {}\n",
                                v.number,
                                ltr,
                                v.label,
                                v.fs,
                                v.vol_type,
                                v.size_mb / 1024,
                                v.status,
                                v.info
                            ));
                        }
                        out.push('\n');
                    }
                } else {
                    out.push_str("Unsupported detail target.\n\n");
                }
            }
            "clean" => {
                if let Some(disk_num) = env.disks.selected_disk {
                    env.disks.partitions.retain(|p| p.disk != disk_num);
                    env.disks.volumes.retain(|v| v.disk != disk_num);
                    if let Some(disk) = env.disks.disks.iter_mut().find(|d| d.number == disk_num) {
                        disk.free_mb = disk.size_mb;
                    }
                    env.disks.selected_partition = None;
                    env.disks.selected_volume = None;
                    out.push_str("DiskPart succeeded in cleaning the disk.\n\n");
                } else {
                    out.push_str("There is no disk selected.\n\n");
                }
            }
            "active" => {
                if let (Some(disk_num), Some(pnum)) =
                    (env.disks.selected_disk, env.disks.selected_partition)
                {
                    for p in env.disks.partitions.iter_mut().filter(|p| p.disk == disk_num) {
                        p.active = p.number == pnum;
                    }
                    out.push_str("DiskPart marked the current partition as active.\n\n");
                } else {
                    out.push_str("There is no partition selected.\n\n");
                }
            }
            "online" => {
                if let Some(disk_num) = env.disks.selected_disk {
                    if let Some(disk) = env.disks.disks.iter_mut().find(|d| d.number == disk_num) {
                        disk.status = "Online".to_string();
                        out.push_str("DiskPart successfully onlined the selected disk.\n\n");
                    }
                } else {
                    out.push_str("There is no disk selected.\n\n");
                }
            }
            other => {
                out.push_str(&format!(
                    "DiskPart: '{}' is not recognized as a DiskPart command.\n\n",
                    other
                ));
            }
        }
    }

    CliOutput::ok(out)
}

pub fn run_bcdedit(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() || args[0].eq_ignore_ascii_case("/enum") {
        let filter = args.get(1).copied().unwrap_or("active").to_ascii_lowercase();
        let mut out = String::new();
        for entry in &env.bcd.entries {
            let show = filter == "all"
                || filter == "active"
                || entry.identifier.eq_ignore_ascii_case(&filter);
            if !show {
                continue;
            }
            out.push_str(&format!("{}\n", entry.title));
            out.push_str(&"-".repeat(entry.title.len()));
            out.push('\n');
            out.push_str(&format!("{:<24}{}\n", "identifier", entry.identifier));
            for (k, v) in &entry.values {
                out.push_str(&format!("{:<24}{}\n", k, v));
            }
            out.push('\n');
        }
        if out.is_empty() {
            return CliOutput::err(
                1,
                "The specified entry identifier is not valid.\n".to_string(),
            );
        }
        return CliOutput::ok(out);
    }

    let verb = args[0].to_ascii_lowercase();
    match verb.as_str() {
        "/set" => {
            if args.len() < 3 {
                return CliOutput::err(
                    1,
                    "The set command specified is not valid.\n".to_string(),
                );
            }
            let (target_id, key, val) = if args[1].starts_with('{') && args.len() >= 4 {
                (args[1].to_string(), args[2].to_ascii_lowercase(), args[3..].join(" "))
            } else {
                ("{current}".to_string(), args[1].to_ascii_lowercase(), args[2..].join(" "))
            };
            if let Some(entry) = env
                .bcd
                .entries
                .iter_mut()
                .find(|e| e.identifier.eq_ignore_ascii_case(&target_id))
            {
                entry.values.insert(key, val);
                CliOutput::ok("The operation completed successfully.\n".to_string())
            } else {
                CliOutput::err(
                    1,
                    format!("An error occurred while attempting to reference the specified entry: {}\n", target_id),
                )
            }
        }
        "/create" => {
            let mut desc = "New Boot Entry".to_string();
            let mut app = "osloader".to_string();
            let mut i = 1;
            while i < args.len() {
                if args[i].eq_ignore_ascii_case("/d") && i + 1 < args.len() {
                    desc = args[i + 1].trim_matches('"').to_string();
                    i += 2;
                } else if args[i].eq_ignore_ascii_case("/application") && i + 1 < args.len() {
                    app = args[i + 1].to_ascii_lowercase();
                    i += 2;
                } else {
                    i += 1;
                }
            }
            env.bcd.next_guid_seq += 1;
            let guid = format!(
                "{{11223344-5566-7788-99aa-{:012x}}}",
                env.bcd.next_guid_seq
            );
            let mut values = BTreeMap::new();
            values.insert("description".to_string(), desc);
            values.insert("device".to_string(), "partition=C:".to_string());
            values.insert(
                "path".to_string(),
                if app == "bootapp" {
                    "\\EFI\\Microsoft\\Boot\\bootmgfw.efi".to_string()
                } else {
                    "\\Windows\\system32\\winload.efi".to_string()
                },
            );
            env.bcd.entries.push(BcdEntry {
                identifier: guid.clone(),
                title: "Windows Boot Loader".to_string(),
                values,
            });
            CliOutput::ok(format!(
                "The entry {} was successfully created.\n",
                guid
            ))
        }
        "/delete" => {
            if args.len() < 2 {
                return CliOutput::err(1, "The delete command requires an identifier.\n".to_string());
            }
            let target = args[1];
            let before = env.bcd.entries.len();
            env.bcd
                .entries
                .retain(|e| !e.identifier.eq_ignore_ascii_case(target));
            if env.bcd.entries.len() < before {
                CliOutput::ok("The operation completed successfully.\n".to_string())
            } else {
                CliOutput::err(
                    1,
                    format!("The specified entry identifier {} is not valid.\n", target),
                )
            }
        }
        "/default" => {
            if args.len() < 2 {
                return CliOutput::err(1, "The /default command requires an identifier.\n".to_string());
            }
            let target = args[1].to_string();
            if !env
                .bcd
                .entries
                .iter()
                .any(|e| e.identifier.eq_ignore_ascii_case(&target))
            {
                return CliOutput::err(
                    1,
                    format!("The specified entry identifier {} is not valid.\n", target),
                );
            }
            if let Some(bm) = env
                .bcd
                .entries
                .iter_mut()
                .find(|e| e.identifier.eq_ignore_ascii_case("{bootmgr}"))
            {
                bm.values.insert("default".to_string(), target);
            }
            CliOutput::ok("The operation completed successfully.\n".to_string())
        }
        "/timeout" => {
            if args.len() < 2 || args[1].parse::<u32>().is_err() {
                return CliOutput::err(1, "The timeout value specified is not valid.\n".to_string());
            }
            if let Some(bm) = env
                .bcd
                .entries
                .iter_mut()
                .find(|e| e.identifier.eq_ignore_ascii_case("{bootmgr}"))
            {
                bm.values.insert("timeout".to_string(), args[1].to_string());
            }
            CliOutput::ok("The operation completed successfully.\n".to_string())
        }
        other => CliOutput::err(
            1,
            format!("The command '{}' is not recognized by bcdedit.\n", other),
        ),
    }
}

pub fn run_chkdsk(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let mut drive_letter = 'C';
    let mut fix = false;
    let mut recover = false;
    let mut scan = false;

    for &arg in args {
        let low = arg.to_ascii_lowercase();
        if low == "/f" {
            fix = true;
        } else if low == "/r" {
            recover = true;
            fix = true;
        } else if low == "/scan" {
            scan = true;
        } else if arg.len() == 2 && arg.ends_with(':') {
            drive_letter = arg.chars().next().unwrap_or('C').to_ascii_uppercase();
        }
    }

    let Some(vol) = env
        .disks
        .volumes
        .iter()
        .find(|v| v.letter == Some(drive_letter))
    else {
        return CliOutput::err(
            3,
            format!("Cannot open volume {} for direct access.\n", drive_letter),
        );
    };

    let total_kb = vol.size_mb * 1024;
    let file_count = env.vfs.file_count().max(128) as u64;
    let in_use_kb = (file_count * 48).min(total_kb / 2);
    let avail_kb = total_kb.saturating_sub(in_use_kb);

    let mut out = format!("The type of the file system is {}.\n", vol.fs);
    if !vol.label.is_empty() {
        out.push_str(&format!("Volume label is {}.\n", vol.label));
    }
    if scan {
        out.push_str("Running online scan on the volume...\n");
    } else if !fix {
        out.push_str(
            "WARNING!  /F parameter not specified.\nRunning CHKDSK in read-only mode.\n\n",
        );
    }

    if vol.fs.eq_ignore_ascii_case("NTFS") {
        out.push_str(&format!(
            "Stage 1: Examining basic file system structure ...\n  {} file records processed.\nFile verification completed.\n\n",
            file_count * 4
        ));
        out.push_str(&format!(
            "Stage 2: Examining file name linkage ...\n  {} index entries processed.\nIndex verification completed.\n\n",
            file_count * 6
        ));
        out.push_str(
            "Stage 3: Examining security descriptors ...\nSecurity descriptor verification completed.\n\n",
        );
        if recover {
            out.push_str(
                "Stage 4: Looking for bad clusters in user file data ...\n  0 bad clusters found.\n",
            );
            out.push_str(
                "Stage 5: Looking for bad, free clusters ...\n  0 bad clusters found.\n\n",
            );
        }
    } else {
        out.push_str(&format!(
            "Volume Serial Number is {}\nWindows is verifying files and folders...\nFile and folder verification is complete.\n\n",
            vol.serial
        ));
    }

    out.push_str(
        "Windows has scanned the file system and found no problems.\nNo further action is required.\n\n",
    );
    out.push_str(&format!("{:>12} KB total disk space.\n", total_kb));
    out.push_str(&format!(
        "{:>12} KB in {} files.\n",
        in_use_kb, file_count
    ));
    out.push_str("           0 KB in bad sectors.\n");
    out.push_str(&format!("{:>12} KB available on disk.\n", avail_kb));
    out.push_str("        4096 bytes in each allocation unit.\n");
    out.push_str(&format!(
        "{:>12} total allocation units on disk.\n",
        total_kb / 4
    ));
    out.push_str(&format!(
        "{:>12} allocation units available on disk.\n",
        avail_kb / 4
    ));

    CliOutput::ok(out)
}

pub fn run_format(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(
            1,
            "Required parameter missing - drive letter (e.g. format E: /FS:NTFS /Q)\n".to_string(),
        );
    }

    let mut drive_letter: Option<char> = None;
    let mut fs = "NTFS".to_string();
    let mut label = String::new();
    let mut quick = false;

    for &arg in args {
        let up = arg.to_ascii_uppercase();
        if arg.len() == 2 && arg.ends_with(':') {
            drive_letter = Some(arg.chars().next().unwrap_or('C').to_ascii_uppercase());
        } else if let Some(rest) = up.strip_prefix("/FS:") {
            fs = match rest {
                "NTFS" => "NTFS".to_string(),
                "FAT32" => "FAT32".to_string(),
                "EXFAT" => "exFAT".to_string(),
                other => {
                    return CliOutput::err(
                        1,
                        format!("Invalid file system specified: {}\n", other),
                    );
                }
            };
        } else if up.starts_with("/V:") {
            label = arg[3..].trim_matches('"').to_string();
        } else if up == "/Q" {
            quick = true;
        }
    }

    let Some(letter) = drive_letter else {
        return CliOutput::err(1, "Invalid drive specification.\n".to_string());
    };

    env.disks.format_counter += 1;
    let seed = env.disks.format_counter;

    let Some(vol) = env
        .disks
        .volumes
        .iter_mut()
        .find(|v| v.letter == Some(letter))
    else {
        return CliOutput::err(
            4,
            format!("Cannot open volume {} for direct access.\n", letter),
        );
    };

    vol.fs = fs.clone();
    vol.label = label.clone();
    vol.serial = generate_volume_serial(seed, &vol.label, &vol.fs);
    let total_kb = vol.size_mb * 1024;

    let mode_line = if quick {
        format!("QuickFormatting {} MB\n", vol.size_mb)
    } else {
        format!("Formatting {} MB\n", vol.size_mb)
    };

    let out = format!(
        "The type of the file system is {}.\n{}\
         Creating file system structures.\n\
         Format complete.\n\
         {:>12} KB total disk space.\n\
         {:>12} KB are available.\n\
         \n\
         Volume label: {}\n\
         Volume Serial Number is {}\n",
        vol.fs,
        mode_line,
        total_kb,
        total_kb.saturating_sub(65536),
        if vol.label.is_empty() {
            "(none)"
        } else {
            &vol.label
        },
        vol.serial
    );

    CliOutput::ok(out)
}
