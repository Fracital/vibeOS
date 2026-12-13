use super::{AdminEnv, CliOutput, FirewallRule, ScheduledTask, TaskState};

fn normalize_task_name(name: &str) -> String {
    let trimmed = name.trim_matches('"');
    if trimmed.starts_with('\\') {
        trimmed.to_string()
    } else {
        format!("\\{}", trimmed)
    }
}

pub fn run_schtasks(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return run_schtasks(env, &["/query"]);
    }
    let verb = args[0].to_ascii_lowercase();
    match verb.as_str() {
        "/create" => {
            let mut tn: Option<String> = None;
            let mut tr: Option<String> = None;
            let mut sc = "DAILY".to_string();
            let mut st = "09:00".to_string();
            let mut ru = format!("{}\\{}", env.computer_name, env.current_user);
            let mut force = false;

            let mut i = 1;
            while i < args.len() {
                let k = args[i].to_ascii_lowercase();
                if k == "/tn" && i + 1 < args.len() {
                    tn = Some(normalize_task_name(args[i + 1]));
                    i += 2;
                } else if k == "/tr" && i + 1 < args.len() {
                    tr = Some(args[i + 1].trim_matches('"').to_string());
                    i += 2;
                } else if k == "/sc" && i + 1 < args.len() {
                    sc = args[i + 1].to_ascii_uppercase();
                    i += 2;
                } else if k == "/st" && i + 1 < args.len() {
                    st = args[i + 1].to_string();
                    i += 2;
                } else if k == "/ru" && i + 1 < args.len() {
                    ru = args[i + 1].to_string();
                    i += 2;
                } else if k == "/f" {
                    force = true;
                    i += 1;
                } else {
                    i += 1;
                }
            }
            let (Some(name), Some(cmd)) = (tn, tr) else {
                return CliOutput::err(
                    1,
                    "ERROR: Invalid syntax. Mandatory options '/tn' and '/tr' are required.\n"
                        .to_string(),
                );
            };
            let exists = env
                .tasks
                .iter()
                .position(|t| t.name.eq_ignore_ascii_case(&name));
            if let Some(idx) = exists {
                if !force {
                    return CliOutput::err(
                        1,
                        format!("ERROR: The task name \"{}\" already exists. Use /F to overwrite.\n", name),
                    );
                }
                env.tasks[idx] = ScheduledTask {
                    name: name.clone(),
                    command: cmd,
                    schedule: sc,
                    start_time: st,
                    run_as: ru,
                    state: TaskState::Ready,
                    last_result: 0,
                    run_count: 0,
                };
            } else {
                env.tasks.push(ScheduledTask {
                    name: name.clone(),
                    command: cmd,
                    schedule: sc,
                    start_time: st,
                    run_as: ru,
                    state: TaskState::Ready,
                    last_result: 0,
                    run_count: 0,
                });
            }
            CliOutput::ok(format!(
                "SUCCESS: The scheduled task \"{}\" has successfully been created.\n",
                name
            ))
        }
        "/query" => {
            let mut filter_tn: Option<String> = None;
            let mut format_mode = "TABLE".to_string();
            let mut i = 1;
            while i < args.len() {
                let k = args[i].to_ascii_lowercase();
                if k == "/tn" && i + 1 < args.len() {
                    filter_tn = Some(normalize_task_name(args[i + 1]));
                    i += 2;
                } else if k == "/fo" && i + 1 < args.len() {
                    format_mode = args[i + 1].to_ascii_uppercase();
                    i += 2;
                } else {
                    i += 1;
                }
            }
            let matching: Vec<&ScheduledTask> = env
                .tasks
                .iter()
                .filter(|t| {
                    filter_tn
                        .as_ref()
                        .map(|n| t.name.eq_ignore_ascii_case(n))
                        .unwrap_or(true)
                })
                .collect();
            if matching.is_empty() {
                return CliOutput::err(
                    1,
                    "ERROR: The system cannot find the file specified.\n".to_string(),
                );
            }
            let mut out = String::new();
            match format_mode.as_str() {
                "LIST" => {
                    for t in matching {
                        out.push_str(&format!(
                            "Folder: \\\nHostName: {}\nTaskName: {}\nNext Run Time: {} {}\nStatus: {}\nTask To Run: {}\nRun As User: {}\n\n",
                            env.computer_name,
                            t.name,
                            t.schedule,
                            t.start_time,
                            t.state.as_str(),
                            t.command,
                            t.run_as
                        ));
                    }
                }
                "CSV" => {
                    out.push_str("\"TaskName\",\"Next Run Time\",\"Status\"\n");
                    for t in matching {
                        out.push_str(&format!(
                            "\"{}\",\"{} {}\",\"{}\"\n",
                            t.name,
                            t.schedule,
                            t.start_time,
                            t.state.as_str()
                        ));
                    }
                }
                _ => {
                    out.push_str("Folder: \\\n");
                    out.push_str("TaskName                                 Next Run Time          Status\n");
                    out.push_str("======================================== ====================== ===============\n");
                    for t in matching {
                        out.push_str(&format!(
                            "{:<40} {:<22} {}\n",
                            t.name,
                            format!("{} {}", t.schedule, t.start_time),
                            t.state.as_str()
                        ));
                    }
                }
            }
            CliOutput::ok(out)
        }
        "/run" => {
            let Some(tn) = find_opt(args, "/tn").map(normalize_task_name) else {
                return CliOutput::err(1, "ERROR: Mandatory option '/tn' is missing.\n".to_string());
            };
            if let Some(t) = env.tasks.iter_mut().find(|t| t.name.eq_ignore_ascii_case(&tn)) {
                if t.state == TaskState::Disabled {
                    return CliOutput::err(
                        1,
                        format!("ERROR: The task \"{}\" is disabled and cannot be run.\n", tn),
                    );
                }
                t.state = TaskState::Running;
                t.run_count += 1;
                t.last_result = 0;
                CliOutput::ok(format!(
                    "SUCCESS: Attempted to run the scheduled task \"{}\".\n",
                    tn
                ))
            } else {
                CliOutput::err(
                    1,
                    format!("ERROR: The specified task name \"{}\" does not exist in the system.\n", tn),
                )
            }
        }
        "/end" => {
            let Some(tn) = find_opt(args, "/tn").map(normalize_task_name) else {
                return CliOutput::err(1, "ERROR: Mandatory option '/tn' is missing.\n".to_string());
            };
            if let Some(t) = env.tasks.iter_mut().find(|t| t.name.eq_ignore_ascii_case(&tn)) {
                t.state = TaskState::Ready;
                CliOutput::ok(format!(
                    "SUCCESS: The scheduled task \"{}\" has been terminated successfully.\n",
                    tn
                ))
            } else {
                CliOutput::err(
                    1,
                    format!("ERROR: The specified task name \"{}\" does not exist in the system.\n", tn),
                )
            }
        }
        "/delete" => {
            let Some(tn) = find_opt(args, "/tn").map(normalize_task_name) else {
                return CliOutput::err(1, "ERROR: Mandatory option '/tn' is missing.\n".to_string());
            };
            let before = env.tasks.len();
            env.tasks.retain(|t| !t.name.eq_ignore_ascii_case(&tn));
            if env.tasks.len() < before {
                CliOutput::ok(format!(
                    "SUCCESS: The scheduled task \"{}\" was successfully deleted.\n",
                    tn
                ))
            } else {
                CliOutput::err(
                    1,
                    format!("ERROR: The specified task name \"{}\" does not exist in the system.\n", tn),
                )
            }
        }
        "/change" => {
            let Some(tn) = find_opt(args, "/tn").map(normalize_task_name) else {
                return CliOutput::err(1, "ERROR: Mandatory option '/tn' is missing.\n".to_string());
            };
            let Some(t) = env.tasks.iter_mut().find(|t| t.name.eq_ignore_ascii_case(&tn)) else {
                return CliOutput::err(
                    1,
                    format!("ERROR: The specified task name \"{}\" does not exist in the system.\n", tn),
                );
            };
            if let Some(cmd) = find_opt(args, "/tr") {
                t.command = cmd.trim_matches('"').to_string();
            }
            if let Some(st) = find_opt(args, "/st") {
                t.start_time = st.to_string();
            }
            if args.iter().any(|a| a.eq_ignore_ascii_case("/disable")) {
                t.state = TaskState::Disabled;
            }
            if args.iter().any(|a| a.eq_ignore_ascii_case("/enable")) {
                t.state = TaskState::Ready;
            }
            CliOutput::ok(format!(
                "SUCCESS: The parameters of scheduled task \"{}\" have been changed.\n",
                tn
            ))
        }
        other => CliOutput::err(
            1,
            format!("ERROR: Invalid argument/option - '{}'.\n", other),
        ),
    }
}

fn find_opt<'a>(args: &[&'a str], key: &str) -> Option<&'a str> {
    for i in 0..args.len() {
        if args[i].eq_ignore_ascii_case(key) && i + 1 < args.len() {
            return Some(args[i + 1]);
        }
    }
    None
}

fn kv_arg<'a>(args: &[&'a str], key: &str) -> Option<String> {
    let prefix = format!("{}=", key);
    for &a in args {
        if a.len() >= prefix.len() && a[..prefix.len()].eq_ignore_ascii_case(&prefix) {
            return Some(a[prefix.len()..].trim_matches('"').to_string());
        }
    }
    None
}

pub fn run_netsh(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(1, "Usage: netsh <interface|wlan|advfirewall|http> ...\n".to_string());
    }
    let ctx = args[0].to_ascii_lowercase();
    match ctx.as_str() {
        "interface" => {
            let sub = args.get(1).copied().unwrap_or("").to_ascii_lowercase();
            let act = args.get(2).copied().unwrap_or("").to_ascii_lowercase();
            let what = args.get(3).copied().unwrap_or("").to_ascii_lowercase();
            if (sub == "ipv4" || sub == "ip") && act == "show" && (what == "addresses" || what == "config") {
                let mut out = String::new();
                for iface in &env.net.interfaces {
                    out.push_str(&format!("\nConfiguration for interface \"{}\"\n", iface.name));
                    out.push_str(&format!(
                        "    DHCP enabled:                         {}\n",
                        if iface.dhcp { "Yes" } else { "No" }
                    ));
                    out.push_str(&format!(
                        "    IP Address:                           {}\n",
                        iface.ip_address
                    ));
                    out.push_str(&format!(
                        "    Subnet Prefix:                        {}/{} (mask {})\n",
                        iface.ip_address, iface.prefix_length, iface.subnet_mask
                    ));
                    if !iface.gateway.is_empty() {
                        out.push_str(&format!(
                            "    Default Gateway:                      {}\n",
                            iface.gateway
                        ));
                    }
                    if what == "config" && !iface.dns.is_empty() {
                        out.push_str(&format!(
                            "    DNS servers configured through DHCP:  {}\n",
                            iface.dns
                        ));
                    }
                    out.push_str(&format!(
                        "    InterfaceMetric:                      {}\n",
                        iface.metric
                    ));
                }
                CliOutput::ok(out)
            } else {
                CliOutput::err(1, "The following command was not found: netsh interface ...\n".to_string())
            }
        }
        "wlan" => {
            let act = args.get(1).copied().unwrap_or("").to_ascii_lowercase();
            let what = args.get(2).copied().unwrap_or("").to_ascii_lowercase();
            if act == "show" && what == "profiles" {
                let mut out = String::from(
                    "\nProfiles on interface Wi-Fi:\n\nGroup policy profiles (read only)\n---------------------------------\n    <None>\n\nUser profiles\n-------------\n",
                );
                for p in &env.net.wlan_profiles {
                    out.push_str(&format!("    All User Profile     : {}\n", p));
                }
                CliOutput::ok(out)
            } else if act == "show" && what == "interfaces" {
                let mut out = format!(
                    "\nThere is 1 interface on the system:\n\n    Name                   : {}\n    Description            : {}\n    State                  : {}\n    SSID                   : {}\n    Radio type             : 802.11ax\n    Signal                 : {}%\n",
                    env.net.wlan_interface.name,
                    env.net.wlan_interface.description,
                    env.net.wlan_interface.state,
                    env.net.wlan_interface.ssid,
                    env.net.wlan_interface.signal_pct
                );
                out.push('\n');
                CliOutput::ok(out)
            } else {
                CliOutput::err(1, "Invalid netsh wlan command.\n".to_string())
            }
        }
        "advfirewall" => {
            let sub = args.get(1).copied().unwrap_or("").to_ascii_lowercase();
            if sub == "show" && args.get(2).map(|s| s.eq_ignore_ascii_case("allprofiles")).unwrap_or(false) {
                let mut out = String::new();
                for prof in &env.net.firewall_profiles {
                    out.push_str(&format!("{} Profile Settings:\n", prof.name));
                    out.push_str("----------------------------------------------------------------------\n");
                    out.push_str(&format!(
                        "State                                 {}\n",
                        if prof.enabled { "ON" } else { "OFF" }
                    ));
                    out.push_str(&format!(
                        "Firewall Policy                       {},{}\n\n",
                        prof.inbound_default, prof.outbound_default
                    ));
                }
                CliOutput::ok(out)
            } else if sub == "firewall" {
                let act = args.get(2).copied().unwrap_or("").to_ascii_lowercase();
                let obj = args.get(3).copied().unwrap_or("").to_ascii_lowercase();
                if act == "add" && obj == "rule" {
                    let name = kv_arg(&args[4..], "name").unwrap_or_else(|| "Unnamed Rule".to_string());
                    let dir = kv_arg(&args[4..], "dir").unwrap_or_else(|| "in".to_string());
                    let action = kv_arg(&args[4..], "action").unwrap_or_else(|| "allow".to_string());
                    let protocol = kv_arg(&args[4..], "protocol").unwrap_or_else(|| "Any".to_string());
                    let localport = kv_arg(&args[4..], "localport").unwrap_or_else(|| "Any".to_string());
                    env.net.firewall_rules.push(FirewallRule {
                        name,
                        direction: dir,
                        action,
                        protocol,
                        local_port: localport,
                        enabled: true,
                    });
                    CliOutput::ok("Ok.\n\n".to_string())
                } else if act == "show" && obj == "rule" {
                    let filter = kv_arg(&args[4..], "name").unwrap_or_else(|| "all".to_string());
                    let mut out = String::new();
                    let mut count = 0usize;
                    for r in &env.net.firewall_rules {
                        if !filter.eq_ignore_ascii_case("all")
                            && !r.name.eq_ignore_ascii_case(&filter)
                        {
                            continue;
                        }
                        count += 1;
                        out.push_str(&format!("\nRule Name:                            {}\n", r.name));
                        out.push_str("----------------------------------------------------------------------\n");
                        out.push_str(&format!(
                            "Enabled:                              {}\n",
                            if r.enabled { "Yes" } else { "No" }
                        ));
                        out.push_str(&format!("Direction:                            {}\n", r.direction));
                        out.push_str(&format!("Protocol:                             {}\n", r.protocol));
                        out.push_str(&format!("LocalPort:                            {}\n", r.local_port));
                        out.push_str(&format!("Action:                               {}\n", r.action));
                    }
                    if count == 0 {
                        CliOutput::err(1, "No rules match the specified criteria.\n".to_string())
                    } else {
                        out.push_str("Ok.\n");
                        CliOutput::ok(out)
                    }
                } else {
                    CliOutput::err(1, "Invalid netsh advfirewall firewall command.\n".to_string())
                }
            } else {
                CliOutput::err(1, "Invalid netsh advfirewall command.\n".to_string())
            }
        }
        "http" => {
            let act = args.get(1).copied().unwrap_or("").to_ascii_lowercase();
            let what = args.get(2).copied().unwrap_or("").to_ascii_lowercase();
            if act == "show" && what == "urlacl" {
                let mut out = String::from("\nURL Reservations:\n-----------------\n\n");
                for acl in &env.net.http_urlacls {
                    out.push_str(&format!("    Reserved URL            : {}\n", acl.url));
                    out.push_str(&format!("        User: {}\n", acl.user));
                    out.push_str("            Listen: Yes\n            Delegate: No\n\n");
                }
                CliOutput::ok(out)
            } else {
                CliOutput::err(1, "Invalid netsh http command.\n".to_string())
            }
        }
        other => CliOutput::err(
            1,
            format!("The following command was not found: {}.\n", other),
        ),
    }
}

fn parse_wmic_fields(args: &[&str]) -> Vec<String> {
    args.iter()
        .flat_map(|a| a.split(','))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.starts_with('/'))
        .collect()
}

fn format_wmic_table(headers: &[&str], rows: &[Vec<String>]) -> String {
    let mut widths: Vec<usize> = headers.iter().map(|h| h.len()).collect();
    for row in rows {
        for (i, cell) in row.iter().enumerate() {
            if i < widths.len() {
                widths[i] = widths[i].max(cell.len());
            }
        }
    }
    let mut out = String::new();
    for (i, h) in headers.iter().enumerate() {
        out.push_str(&format!("{:<width$}  ", h, width = widths[i]));
    }
    out.push('\n');
    for row in rows {
        for (i, cell) in row.iter().enumerate() {
            let w = widths.get(i).copied().unwrap_or(10);
            out.push_str(&format!("{:<width$}  ", cell, width = w));
        }
        out.push('\n');
    }
    out
}

pub fn run_wmic(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(
            1,
            "Usage: wmic <os|cpu|process|logicaldisk|bios|computersystem> <get|list> ...\n"
                .to_string(),
        );
    }
    let alias = args[0].to_ascii_lowercase();
    let verb = args.get(1).copied().unwrap_or("").to_ascii_lowercase();
    let rest = if args.len() > 2 { &args[2..] } else { &[] };

    match (alias.as_str(), verb.as_str()) {
        ("os", "get") => {
            let fields = parse_wmic_fields(rest);
            let cols: Vec<String> = if fields.is_empty() {
                vec![
                    "Caption".to_string(),
                    "Version".to_string(),
                    "BuildNumber".to_string(),
                    "OSArchitecture".to_string(),
                ]
            } else {
                fields
            };
            let hdrs: Vec<&str> = cols.iter().map(|s| s.as_str()).collect();
            let row: Vec<String> = cols
                .iter()
                .map(|c| match c.to_ascii_lowercase().as_str() {
                    "caption" => env.sys_info.os_name.clone(),
                    "version" => env.sys_info.os_version.clone(),
                    "buildnumber" => env.sys_info.os_build.clone(),
                    "osarchitecture" => env.sys_info.architecture.clone(),
                    "csname" => env.computer_name.clone(),
                    _ => String::new(),
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &[row]))
        }
        ("cpu", "get") => {
            let fields = parse_wmic_fields(rest);
            let cols: Vec<String> = if fields.is_empty() {
                vec![
                    "Name".to_string(),
                    "NumberOfCores".to_string(),
                    "NumberOfLogicalProcessors".to_string(),
                    "MaxClockSpeed".to_string(),
                ]
            } else {
                fields
            };
            let hdrs: Vec<&str> = cols.iter().map(|s| s.as_str()).collect();
            let row: Vec<String> = cols
                .iter()
                .map(|c| match c.to_ascii_lowercase().as_str() {
                    "name" => env.sys_info.cpu_name.clone(),
                    "numberofcores" => env.sys_info.cpu_cores.to_string(),
                    "numberoflogicalprocessors" => env.sys_info.cpu_threads.to_string(),
                    "maxclockspeed" => env.sys_info.cpu_mhz.to_string(),
                    _ => String::new(),
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &[row]))
        }
        ("process", "list") => {
            let hdrs = ["HandleCount", "Name", "Priority", "ProcessId", "ThreadCount", "WorkingSetSize"];
            let rows: Vec<Vec<String>> = env
                .processes
                .iter()
                .map(|p| {
                    vec![
                        p.handles.to_string(),
                        format!("{}.exe", p.name),
                        "8".to_string(),
                        p.pid.to_string(),
                        p.threads.to_string(),
                        (p.working_set_kb * 1024).to_string(),
                    ]
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &rows))
        }
        ("process", "get") => {
            let fields = parse_wmic_fields(rest);
            let cols: Vec<String> = if fields.is_empty() {
                vec!["Name".to_string(), "ProcessId".to_string(), "WorkingSetSize".to_string()]
            } else {
                fields
            };
            let hdrs: Vec<&str> = cols.iter().map(|s| s.as_str()).collect();
            let rows: Vec<Vec<String>> = env
                .processes
                .iter()
                .map(|p| {
                    cols.iter()
                        .map(|c| match c.to_ascii_lowercase().as_str() {
                            "name" => format!("{}.exe", p.name),
                            "processid" => p.pid.to_string(),
                            "workingsetsize" => (p.working_set_kb * 1024).to_string(),
                            "threadcount" => p.threads.to_string(),
                            "handlecount" => p.handles.to_string(),
                            _ => String::new(),
                        })
                        .collect()
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &rows))
        }
        ("logicaldisk", "get") => {
            let fields = parse_wmic_fields(rest);
            let cols: Vec<String> = if fields.is_empty() {
                vec![
                    "DeviceID".to_string(),
                    "FileSystem".to_string(),
                    "Size".to_string(),
                    "VolumeName".to_string(),
                ]
            } else {
                fields
            };
            let hdrs: Vec<&str> = cols.iter().map(|s| s.as_str()).collect();
            let rows: Vec<Vec<String>> = env
                .disks
                .volumes
                .iter()
                .filter_map(|v| {
                    let ltr = v.letter?;
                    Some(
                        cols.iter()
                            .map(|c| match c.to_ascii_lowercase().as_str() {
                                "deviceid" | "name" => format!("{}:", ltr),
                                "filesystem" => v.fs.clone(),
                                "size" => (v.size_mb * 1024 * 1024).to_string(),
                                "freespace" => ((v.size_mb * 1024 * 1024) / 2).to_string(),
                                "volumename" => v.label.clone(),
                                "volumeserialnumber" => v.serial.replace('-', ""),
                                _ => String::new(),
                            })
                            .collect(),
                    )
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &rows))
        }
        ("bios", "get") => {
            let fields = parse_wmic_fields(rest);
            let cols: Vec<String> = if fields.is_empty() {
                vec![
                    "Manufacturer".to_string(),
                    "SMBIOSBIOSVersion".to_string(),
                    "SerialNumber".to_string(),
                ]
            } else {
                fields
            };
            let hdrs: Vec<&str> = cols.iter().map(|s| s.as_str()).collect();
            let row: Vec<String> = cols
                .iter()
                .map(|c| match c.to_ascii_lowercase().as_str() {
                    "manufacturer" => env.sys_info.bios_vendor.clone(),
                    "smbiosbiosversion" | "version" => env.sys_info.bios_version.clone(),
                    "serialnumber" => env.sys_info.bios_serial.clone(),
                    _ => String::new(),
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &[row]))
        }
        ("computersystem", "get") => {
            let fields = parse_wmic_fields(rest);
            let cols: Vec<String> = if fields.is_empty() {
                vec![
                    "Manufacturer".to_string(),
                    "Model".to_string(),
                    "Name".to_string(),
                    "TotalPhysicalMemory".to_string(),
                ]
            } else {
                fields
            };
            let hdrs: Vec<&str> = cols.iter().map(|s| s.as_str()).collect();
            let row: Vec<String> = cols
                .iter()
                .map(|c| match c.to_ascii_lowercase().as_str() {
                    "manufacturer" => env.sys_info.manufacturer.clone(),
                    "model" => env.sys_info.model.clone(),
                    "name" => env.computer_name.clone(),
                    "totalphysicalmemory" => (env.sys_info.ram_mb * 1024 * 1024).to_string(),
                    "domain" => env.domain.clone(),
                    _ => String::new(),
                })
                .collect();
            CliOutput::ok(format_wmic_table(&hdrs, &[row]))
        }
        _ => CliOutput::err(
            1,
            format!("{} - Alias not found or unsupported verb '{}'.\n", alias, verb),
        ),
    }
}

pub fn run_dism(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let header = "Deployment Image Servicing and Management tool\nVersion: 10.0.19041.844\n\nImage Version: 10.0.19045.4291\n\n";
    let has_flag = |flag: &str| args.iter().any(|a| a.eq_ignore_ascii_case(flag));
    let find_prefixed = |prefix: &str| -> Option<String> {
        for &a in args {
            if a.len() > prefix.len() && a[..prefix.len()].eq_ignore_ascii_case(prefix) {
                return Some(a[prefix.len()..].to_string());
            }
        }
        None
    };

    if has_flag("/Get-Features") {
        let mut out = String::from(header);
        out.push_str("Features listing for package : Microsoft-Windows-Foundation-Package\n\n");
        out.push_str("------------------------------------ | --------\n");
        out.push_str("Feature Name                         | State\n");
        out.push_str("------------------------------------ | --------\n");
        for (name, enabled) in &env.dism.features {
            out.push_str(&format!(
                "{:<36} | {}\n",
                name,
                if *enabled { "Enabled" } else { "Disabled" }
            ));
        }
        out.push_str("\nThe operation completed successfully.\n");
        return CliOutput::ok(out);
    }

    if has_flag("/Enable-Feature") {
        let Some(fname) = find_prefixed("/FeatureName:") else {
            return CliOutput::err(87, "Error: 87\n/FeatureName:<name> is required.\n".to_string());
        };
        let key = env
            .dism
            .features
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&fname))
            .cloned();
        let Some(real_key) = key else {
            return CliOutput::err(
                50,
                format!("Error: 0x800f080c\nFeature name {} is unknown.\n", fname),
            );
        };
        env.dism.features.insert(real_key.clone(), true);
        return CliOutput::ok(format!(
            "{}Enabling feature(s)\n[==========================100.0%==========================]\nThe operation completed successfully. (Feature {} enabled)\n",
            header, real_key
        ));
    }

    if has_flag("/Disable-Feature") {
        let Some(fname) = find_prefixed("/FeatureName:") else {
            return CliOutput::err(87, "Error: 87\n/FeatureName:<name> is required.\n".to_string());
        };
        let key = env
            .dism
            .features
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&fname))
            .cloned();
        let Some(real_key) = key else {
            return CliOutput::err(
                50,
                format!("Error: 0x800f080c\nFeature name {} is unknown.\n", fname),
            );
        };
        env.dism.features.insert(real_key.clone(), false);
        return CliOutput::ok(format!(
            "{}Disabling feature(s)\n[==========================100.0%==========================]\nThe operation completed successfully. (Feature {} disabled)\n",
            header, real_key
        ));
    }

    if has_flag("/Cleanup-Image") {
        if has_flag("/CheckHealth") {
            let msg = if env.dism.component_store_corrupt {
                "The component store is repairable.\nThe operation completed successfully.\n"
            } else {
                "No component store corruption detected.\nThe operation completed successfully.\n"
            };
            return CliOutput::ok(format!("{}{}", header, msg));
        }
        if has_flag("/ScanHealth") {
            let msg = if env.dism.component_store_corrupt {
                "[==========================100.0%==========================]\nThe component store is repairable.\nThe operation completed successfully.\n"
            } else {
                "[==========================100.0%==========================]\nNo component store corruption detected.\nThe operation completed successfully.\n"
            };
            return CliOutput::ok(format!("{}{}", header, msg));
        }
        if has_flag("/RestoreHealth") {
            env.dism.component_store_corrupt = false;
            return CliOutput::ok(format!(
                "{}[==========================100.0%==========================]\nThe restore operation completed successfully.\nThe operation completed successfully.\n",
                header
            ));
        }
    }

    CliOutput::err(
        87,
        "Error: 87\nAn error occurred while processing the command.\n".to_string(),
    )
}

pub fn run_sfc(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(
            1,
            "Usage: sfc [/SCANNOW] [/VERIFYONLY] [/VERIFYFILE=<file>]\n".to_string(),
        );
    }

    let first = args[0];
    let low = first.to_ascii_lowercase();
    if low == "/scannow" || low == "/verifyonly" {
        let repair = low == "/scannow";
        let mut corrupted = Vec::new();
        for (path, expected) in &env.sfc_protected {
            let current = env.vfs.read_file(path);
            if current != Some(expected.as_slice()) {
                corrupted.push((path.clone(), expected.clone()));
            }
        }
        let mut out = String::from(
            "\nBeginning system scan.  This process will take some time.\n\n\
             Beginning verification phase of system scan.\n\
             Verification 100% complete.\n\n",
        );
        if corrupted.is_empty() {
            out.push_str("Windows Resource Protection did not find any integrity violations.\n");
        } else if repair {
            for (path, expected) in &corrupted {
                env.vfs.write_file(path, expected);
            }
            out.push_str(&format!(
                "Windows Resource Protection found corrupt files ({}) and successfully repaired them.\n\
                 For online repairs, details are included in the CBS log file located at\n\
                 windir\\Logs\\CBS\\CBS.log.\n",
                corrupted.len()
            ));
        } else {
            out.push_str(&format!(
                "Windows Resource Protection found integrity violations ({} file(s)).\n\
                 Details are included in the CBS.Log windir\\Logs\\CBS\\CBS.log.\n",
                corrupted.len()
            ));
        }
        return CliOutput::ok(out);
    }

    if let Some(rest) = first
        .strip_prefix("/verifyfile=")
        .or_else(|| first.strip_prefix("/VERIFYFILE="))
    {
        let path = env.resolve_path(rest);
        let entry = env
            .sfc_protected
            .iter()
            .find(|(p, _)| p.eq_ignore_ascii_case(&path));
        return match entry {
            Some((p, expected)) => {
                if env.vfs.read_file(p) == Some(expected.as_slice()) {
                    CliOutput::ok(
                        "Windows Resource Protection did not find any integrity violations.\n"
                            .to_string(),
                    )
                } else {
                    CliOutput::ok(format!(
                        "Windows Resource Protection found integrity violations in {}.\n",
                        p
                    ))
                }
            }
            None => CliOutput::ok(
                "Windows Resource Protection did not find any integrity violations.\n".to_string(),
            ),
        };
    }

    CliOutput::err(1, format!("Unknown sfc option: {}\n", first))
}

pub fn run_gpupdate(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let mut force = false;
    let mut target = "both".to_string();
    for &arg in args {
        let low = arg.to_ascii_lowercase();
        if low == "/force" {
            force = true;
        } else if let Some(t) = low.strip_prefix("/target:") {
            target = t.to_string();
        }
    }

    env.gp.update_count += 1;
    env.gp.last_force = force;

    let mut out = String::from("Updating policy...\n\n");
    if target == "both" || target == "computer" {
        out.push_str("Computer Policy update has completed successfully.\n");
    }
    if target == "both" || target == "user" {
        out.push_str("User Policy update has completed successfully.\n");
    }
    CliOutput::ok(out)
}

pub fn run_gpresult(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let mut scope = "all".to_string();
    let mut i = 0;
    while i < args.len() {
        let low = args[i].to_ascii_lowercase();
        if low == "/scope" && i + 1 < args.len() {
            scope = args[i + 1].to_ascii_lowercase();
            i += 2;
        } else {
            i += 1;
        }
    }

    let mut out = format!(
        "\nMicrosoft (R) Windows (R) Operating System Group Policy Result tool v2.0\n\n\
         Created on 2026-12-13\n\n\
         RSOP data for {}\\{} on {} : Logging Mode\n\
         ------------------------------------------------------------------------\n\n\
         OS Configuration:            Standalone Workstation\n\
         OS Version:                  {}\n\
         Site Name:                   N/A\n\
         Policy Refresh Count:        {}\n\n",
        env.domain, env.current_user, env.computer_name, env.sys_info.os_version, env.gp.update_count
    );

    if scope == "all" || scope == "computer" {
        out.push_str("COMPUTER SETTINGS\n------------------\n");
        out.push_str("    Applied Group Policy Objects\n    -----------------------------\n");
        for gpo in &env.gp.computer_gpos {
            out.push_str(&format!("        {}\n", gpo));
        }
        out.push('\n');
    }

    if scope == "all" || scope == "user" {
        out.push_str("USER SETTINGS\n--------------\n");
        out.push_str("    Applied Group Policy Objects\n    -----------------------------\n");
        for gpo in &env.gp.user_gpos {
            out.push_str(&format!("        {}\n", gpo));
        }
        out.push_str("\n    The user is a part of the following security groups\n    ---------------------------------------------------\n");
        for grp in &env.gp.security_groups {
            out.push_str(&format!("        {}\n", grp));
        }
        out.push('\n');
    }

    CliOutput::ok(out)
}
