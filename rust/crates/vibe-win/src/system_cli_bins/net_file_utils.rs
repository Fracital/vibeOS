use super::{AclEntry, CliOutput, FileAttrs, SystemCliState, normalize_win_path, wildcard_match};

#[derive(Debug, Clone)]
pub struct UserAccount {
    pub name: String,
    pub password: String,
    pub active: bool,
    pub full_name: String,
}

#[derive(Debug, Clone)]
pub struct LocalGroup {
    pub name: String,
    pub members: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct WinService {
    pub name: String,
    pub display_name: String,
    pub running: bool,
}

#[derive(Debug, Clone)]
pub struct NetShare {
    pub name: String,
    pub resource: String,
    pub remark: String,
}

#[derive(Debug, Clone)]
pub struct MappedDrive {
    pub local: String,
    pub remote: String,
    pub status: String,
}

#[derive(Debug, Clone)]
pub struct NetSubsystem {
    pub computer_name: String,
    pub users: Vec<UserAccount>,
    pub groups: Vec<LocalGroup>,
    pub services: Vec<WinService>,
    pub shares: Vec<NetShare>,
    pub mappings: Vec<MappedDrive>,
}

impl NetSubsystem {
    pub fn default_state() -> Self {
        Self {
            computer_name: "VIBEBOX-PC".to_string(),
            users: vec![
                UserAccount {
                    name: "Administrator".to_string(),
                    password: String::new(),
                    active: true,
                    full_name: "Built-in Administrator".to_string(),
                },
                UserAccount {
                    name: "Guest".to_string(),
                    password: String::new(),
                    active: false,
                    full_name: "Built-in Guest".to_string(),
                },
            ],
            groups: vec![
                LocalGroup {
                    name: "Administrators".to_string(),
                    members: vec!["Administrator".to_string()],
                },
                LocalGroup {
                    name: "Users".to_string(),
                    members: vec!["Administrator".to_string()],
                },
            ],
            services: vec![
                WinService {
                    name: "Dnscache".to_string(),
                    display_name: "DNS Client".to_string(),
                    running: true,
                },
                WinService {
                    name: "EventLog".to_string(),
                    display_name: "Windows Event Log".to_string(),
                    running: true,
                },
                WinService {
                    name: "Spooler".to_string(),
                    display_name: "Print Spooler".to_string(),
                    running: true,
                },
                WinService {
                    name: "W32Time".to_string(),
                    display_name: "Windows Time".to_string(),
                    running: true,
                },
                WinService {
                    name: "wuauserv".to_string(),
                    display_name: "Windows Update".to_string(),
                    running: false,
                },
            ],
            shares: vec![
                NetShare {
                    name: "ADMIN$".to_string(),
                    resource: "C:\\Windows".to_string(),
                    remark: "Remote Admin".to_string(),
                },
                NetShare {
                    name: "C$".to_string(),
                    resource: "C:\\".to_string(),
                    remark: "Default share".to_string(),
                },
                NetShare {
                    name: "IPC$".to_string(),
                    resource: String::new(),
                    remark: "Remote IPC".to_string(),
                },
            ],
            mappings: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct NetInterface {
    pub name: String,
    pub dhcp: bool,
    pub ip: String,
    pub mask: String,
    pub gateway: String,
    pub dns: String,
}

#[derive(Debug, Clone)]
pub struct FirewallProfile {
    pub name: String,
    pub state_on: bool,
    pub inbound_action: String,
    pub outbound_action: String,
}

#[derive(Debug, Clone)]
pub struct NetshSubsystem {
    pub interfaces: Vec<NetInterface>,
    pub firewall_profiles: Vec<FirewallProfile>,
    pub winsock_resets: u32,
}

impl NetshSubsystem {
    pub fn default_state() -> Self {
        Self {
            interfaces: vec![NetInterface {
                name: "Ethernet".to_string(),
                dhcp: true,
                ip: "10.0.2.15".to_string(),
                mask: "255.255.255.0".to_string(),
                gateway: "10.0.2.2".to_string(),
                dns: "10.0.2.3".to_string(),
            }],
            firewall_profiles: vec![
                FirewallProfile {
                    name: "Domain Profile".to_string(),
                    state_on: true,
                    inbound_action: "BlockInbound".to_string(),
                    outbound_action: "AllowOutbound".to_string(),
                },
                FirewallProfile {
                    name: "Private Profile".to_string(),
                    state_on: true,
                    inbound_action: "BlockInbound".to_string(),
                    outbound_action: "AllowOutbound".to_string(),
                },
                FirewallProfile {
                    name: "Public Profile".to_string(),
                    state_on: true,
                    inbound_action: "BlockInbound".to_string(),
                    outbound_action: "AllowOutbound".to_string(),
                },
            ],
            winsock_resets: 0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct GpSubsystem {
    pub computer_policy_rev: u32,
    pub user_policy_rev: u32,
    pub last_force: bool,
}

impl Default for GpSubsystem {
    fn default() -> Self {
        Self {
            computer_policy_rev: 1,
            user_policy_rev: 1,
            last_force: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct W32tmSubsystem {
    pub stratum: u8,
    pub source: String,
    pub last_sync_time: String,
    pub poll_interval: u8,
    pub resync_count: u32,
}

impl Default for W32tmSubsystem {
    fn default() -> Self {
        Self {
            stratum: 3,
            source: "time.windows.com,0x9".to_string(),
            last_sync_time: "2026-12-12 23:00:00".to_string(),
            poll_interval: 10,
            resync_count: 0,
        }
    }
}

pub fn run_net(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let Some(&sub) = args.first() else {
        return CliOutput::ok(
            "The syntax of this command is:\n\nNET [ USER | LOCALGROUP | START | STOP | SHARE | USE | VIEW ]\n"
                .to_string(),
        );
    };

    match sub.to_ascii_lowercase().as_str() {
        "user" => run_net_user(state, &args[1..]),
        "localgroup" => run_net_localgroup(state, &args[1..]),
        "start" => run_net_start(state, &args[1..]),
        "stop" => run_net_stop(state, &args[1..]),
        "share" => run_net_share(state, &args[1..]),
        "use" => run_net_use(state, &args[1..]),
        "view" => run_net_view(state, &args[1..]),
        _ => CliOutput::err(2, format!("Unknown NET subcommand: {sub}\n")),
    }
}

fn run_net_user(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        let mut out = format!("\nUser accounts for \\\\{}\n\n", state.net.computer_name);
        out.push_str("-------------------------------------------------------------------------------\n");
        for u in &state.net.users {
            out.push_str(&format!("{:<25}\n", u.name));
        }
        out.push_str("The command completed successfully.\n");
        return CliOutput::ok(out);
    }

    let username = args[0];
    let has_add = args[1..].iter().any(|a| a.eq_ignore_ascii_case("/add"));
    let has_del = args[1..].iter().any(|a| a.eq_ignore_ascii_case("/delete"));
    let active_flag = args[1..].iter().find_map(|a| {
        let low = a.to_ascii_lowercase();
        low.strip_prefix("/active:").map(|v| v == "yes")
    });

    if has_add {
        if state
            .net
            .users
            .iter()
            .any(|u| u.name.eq_ignore_ascii_case(username))
        {
            return CliOutput::err(2, format!("The account already exists: {username}\n"));
        }
        let password = args
            .get(1)
            .filter(|a| !a.starts_with('/'))
            .copied()
            .unwrap_or("")
            .to_string();
        state.net.users.push(UserAccount {
            name: username.to_string(),
            password,
            active: active_flag.unwrap_or(true),
            full_name: String::new(),
        });
        return CliOutput::ok("The command completed successfully.\n".to_string());
    }

    if has_del {
        if let Some(pos) = state
            .net
            .users
            .iter()
            .position(|u| u.name.eq_ignore_ascii_case(username))
        {
            state.net.users.remove(pos);
            for g in &mut state.net.groups {
                g.members.retain(|m| !m.eq_ignore_ascii_case(username));
            }
            return CliOutput::ok("The command completed successfully.\n".to_string());
        }
        return CliOutput::err(2, format!("The user name could not be found: {username}\n"));
    }

    if let Some(active) = active_flag {
        if let Some(u) = state
            .net
            .users
            .iter_mut()
            .find(|u| u.name.eq_ignore_ascii_case(username))
        {
            u.active = active;
            return CliOutput::ok("The command completed successfully.\n".to_string());
        }
        return CliOutput::err(2, format!("The user name could not be found: {username}\n"));
    }

    if let Some(u) = state
        .net
        .users
        .iter()
        .find(|u| u.name.eq_ignore_ascii_case(username))
    {
        let active_str = if u.active { "Yes" } else { "No" };
        let groups: Vec<&str> = state
            .net
            .groups
            .iter()
            .filter(|g| g.members.iter().any(|m| m.eq_ignore_ascii_case(&u.name)))
            .map(|g| g.name.as_str())
            .collect();
        let out = format!(
            "User name                    {}\nFull Name                    {}\nAccount active               {}\nLocal Group Memberships      {}\nThe command completed successfully.\n",
            u.name,
            u.full_name,
            active_str,
            if groups.is_empty() {
                "*None".to_string()
            } else {
                groups
                    .iter()
                    .map(|g| format!("*{g}"))
                    .collect::<Vec<_>>()
                    .join(" ")
            }
        );
        CliOutput::ok(out)
    } else {
        CliOutput::err(2, format!("The user name could not be found: {username}\n"))
    }
}

fn run_net_localgroup(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        let mut out = format!("\nAliases for \\\\{}\n\n", state.net.computer_name);
        out.push_str("-------------------------------------------------------------------------------\n");
        for g in &state.net.groups {
            out.push_str(&format!("*{}\n", g.name));
        }
        out.push_str("The command completed successfully.\n");
        return CliOutput::ok(out);
    }

    let group_name = args[0];
    let has_add = args[1..].iter().any(|a| a.eq_ignore_ascii_case("/add"));
    let has_del = args[1..].iter().any(|a| a.eq_ignore_ascii_case("/delete"));
    let member_opt = args.get(1).filter(|a| !a.starts_with('/')).copied();

    if let Some(member) = member_opt {
        let Some(grp) = state
            .net
            .groups
            .iter_mut()
            .find(|g| g.name.eq_ignore_ascii_case(group_name))
        else {
            return CliOutput::err(2, format!("There is no such local group: {group_name}\n"));
        };
        if has_add {
            if !grp.members.iter().any(|m| m.eq_ignore_ascii_case(member)) {
                grp.members.push(member.to_string());
            }
            return CliOutput::ok("The command completed successfully.\n".to_string());
        }
        if has_del {
            grp.members.retain(|m| !m.eq_ignore_ascii_case(member));
            return CliOutput::ok("The command completed successfully.\n".to_string());
        }
        return CliOutput::err(2, "Specify /add or /delete for group member.\n".to_string());
    }

    if has_add {
        if state
            .net
            .groups
            .iter()
            .any(|g| g.name.eq_ignore_ascii_case(group_name))
        {
            return CliOutput::err(2, format!("Local group already exists: {group_name}\n"));
        }
        state.net.groups.push(LocalGroup {
            name: group_name.to_string(),
            members: Vec::new(),
        });
        return CliOutput::ok("The command completed successfully.\n".to_string());
    }

    if has_del {
        if let Some(pos) = state
            .net
            .groups
            .iter()
            .position(|g| g.name.eq_ignore_ascii_case(group_name))
        {
            state.net.groups.remove(pos);
            return CliOutput::ok("The command completed successfully.\n".to_string());
        }
        return CliOutput::err(2, format!("There is no such local group: {group_name}\n"));
    }

    if let Some(grp) = state
        .net
        .groups
        .iter()
        .find(|g| g.name.eq_ignore_ascii_case(group_name))
    {
        let mut out = format!("Alias name     {}\nMembers\n\n", grp.name);
        out.push_str("-------------------------------------------------------------------------------\n");
        for m in &grp.members {
            out.push_str(&format!("{m}\n"));
        }
        out.push_str("The command completed successfully.\n");
        CliOutput::ok(out)
    } else {
        CliOutput::err(2, format!("There is no such local group: {group_name}\n"))
    }
}

fn run_net_start(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        let mut out = String::from("These Windows services are started:\n\n");
        for svc in &state.net.services {
            if svc.running {
                out.push_str(&format!("   {}\n", svc.display_name));
            }
        }
        out.push_str("\nThe command completed successfully.\n");
        return CliOutput::ok(out);
    }

    let query = args.join(" ");
    let Some(svc) = state.net.services.iter_mut().find(|s| {
        s.name.eq_ignore_ascii_case(&query) || s.display_name.eq_ignore_ascii_case(&query)
    }) else {
        return CliOutput::err(2, format!("The service name is invalid: {query}\n"));
    };
    if svc.running {
        return CliOutput::err(
            2,
            format!("The requested service has already been started: {}\n", svc.display_name),
        );
    }
    svc.running = true;
    CliOutput::ok(format!(
        "The {} service is starting.\nThe {} service was started successfully.\n",
        svc.display_name, svc.display_name
    ))
}

fn run_net_stop(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(2, "Usage: net stop <service>\n".to_string());
    }
    let query = args.join(" ");
    let Some(svc) = state.net.services.iter_mut().find(|s| {
        s.name.eq_ignore_ascii_case(&query) || s.display_name.eq_ignore_ascii_case(&query)
    }) else {
        return CliOutput::err(2, format!("The service name is invalid: {query}\n"));
    };
    if !svc.running {
        return CliOutput::err(
            2,
            format!("The {} service is not started.\n", svc.display_name),
        );
    }
    svc.running = false;
    CliOutput::ok(format!(
        "The {} service is stopping.\nThe {} service was stopped successfully.\n",
        svc.display_name, svc.display_name
    ))
}

fn run_net_share(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        let mut out = String::from(
            "Share name   Resource                        Remark\n\n-------------------------------------------------------------------------------\n",
        );
        for sh in &state.net.shares {
            out.push_str(&format!(
                "{:<12} {:<31} {}\n",
                sh.name, sh.resource, sh.remark
            ));
        }
        out.push_str("The command completed successfully.\n");
        return CliOutput::ok(out);
    }

    let first = args[0];
    if args[1..].iter().any(|a| a.eq_ignore_ascii_case("/delete")) {
        if let Some(pos) = state
            .net
            .shares
            .iter()
            .position(|s| s.name.eq_ignore_ascii_case(first))
        {
            state.net.shares.remove(pos);
            return CliOutput::ok(format!("{first} was deleted successfully.\n"));
        }
        return CliOutput::err(2, format!("This shared resource does not exist: {first}\n"));
    }

    if let Some((name, path)) = first.split_once('=') {
        if state
            .net
            .shares
            .iter()
            .any(|s| s.name.eq_ignore_ascii_case(name))
        {
            return CliOutput::err(2, format!("The name has already been shared: {name}\n"));
        }
        state.net.shares.push(NetShare {
            name: name.to_string(),
            resource: path.to_string(),
            remark: String::new(),
        });
        return CliOutput::ok(format!("{name} was shared successfully.\n"));
    }

    if let Some(sh) = state
        .net
        .shares
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case(first))
    {
        CliOutput::ok(format!(
            "Share name        {}\nPath              {}\nRemark            {}\nThe command completed successfully.\n",
            sh.name, sh.resource, sh.remark
        ))
    } else {
        CliOutput::err(2, format!("This shared resource does not exist: {first}\n"))
    }
}

fn run_net_use(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        if state.net.mappings.is_empty() {
            return CliOutput::ok("New connections will be remembered.\n\nThere are no entries in the list.\n".to_string());
        }
        let mut out = String::from(
            "New connections will be remembered.\n\nStatus       Local     Remote                    Network\n\n-------------------------------------------------------------------------------\n",
        );
        for m in &state.net.mappings {
            out.push_str(&format!(
                "{:<12} {:<9} {:<25} Microsoft Windows Network\n",
                m.status, m.local, m.remote
            ));
        }
        out.push_str("The command completed successfully.\n");
        return CliOutput::ok(out);
    }

    let local = args[0].to_ascii_uppercase();
    if args[1..].iter().any(|a| a.eq_ignore_ascii_case("/delete")) {
        if let Some(pos) = state
            .net
            .mappings
            .iter()
            .position(|m| m.local.eq_ignore_ascii_case(&local))
        {
            state.net.mappings.remove(pos);
            return CliOutput::ok(format!("{local} was deleted successfully.\n"));
        }
        return CliOutput::err(
            2,
            format!("The network connection could not be found: {local}\n"),
        );
    }

    let Some(&remote) = args.get(1) else {
        return CliOutput::err(2, "Usage: net use <drive:> <\\\\server\\share>\n".to_string());
    };
    if state
        .net
        .mappings
        .iter()
        .any(|m| m.local.eq_ignore_ascii_case(&local))
    {
        return CliOutput::err(2, format!("The local device name is already in use: {local}\n"));
    }
    state.net.mappings.push(MappedDrive {
        local,
        remote: remote.to_string(),
        status: "OK".to_string(),
    });
    CliOutput::ok("The command completed successfully.\n".to_string())
}

fn run_net_view(state: &mut SystemCliState, _args: &[&str]) -> CliOutput {
    let mut out = String::from(
        "Server Name            Remark\n\n-------------------------------------------------------------------------------\n",
    );
    out.push_str(&format!("\\\\{:<20} Local Workstation\n", state.net.computer_name));
    out.push_str("The command completed successfully.\n");
    CliOutput::ok(out)
}

pub fn run_netsh(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::ok("netsh> \n".to_string());
    }
    let lowered: Vec<String> = args.iter().map(|s| s.to_ascii_lowercase()).collect();

    if lowered.first().map(String::as_str) == Some("winsock")
        && lowered.get(1).map(String::as_str) == Some("reset")
    {
        state.netsh.winsock_resets += 1;
        return CliOutput::ok(
            "\nSuccessfully reset the Winsock Catalog.\nYou must restart the computer in order to complete the reset.\n"
                .to_string(),
        );
    }

    if lowered.first().map(String::as_str) == Some("advfirewall") {
        if lowered.get(1).map(String::as_str) == Some("show")
            && lowered.get(2).map(String::as_str) == Some("allprofiles")
        {
            let mut out = String::new();
            for p in &state.netsh.firewall_profiles {
                out.push_str(&format!("{} Settings:\n", p.name));
                out.push_str("----------------------------------------------------------------------\n");
                out.push_str(&format!(
                    "State                                 {}\n",
                    if p.state_on { "ON" } else { "OFF" }
                ));
                out.push_str(&format!(
                    "Firewall Policy                       {},{}\n\n",
                    p.inbound_action, p.outbound_action
                ));
            }
            out.push_str("Ok.\n");
            return CliOutput::ok(out);
        }
        if lowered.get(1).map(String::as_str) == Some("set")
            && lowered.get(2).map(String::as_str) == Some("allprofiles")
            && lowered.get(3).map(String::as_str) == Some("state")
        {
            let on = match lowered.get(4).map(String::as_str) {
                Some("on") => true,
                Some("off") => false,
                _ => return CliOutput::err(1, "Expected 'on' or 'off'.\n".to_string()),
            };
            for p in &mut state.netsh.firewall_profiles {
                p.state_on = on;
            }
            return CliOutput::ok("Ok.\n".to_string());
        }
        return CliOutput::err(1, "Unsupported advfirewall command.\n".to_string());
    }

    if lowered.first().map(String::as_str) == Some("interface")
        && matches!(lowered.get(1).map(String::as_str), Some("ip" | "ipv4"))
    {
        if lowered.get(2).map(String::as_str) == Some("show")
            && matches!(
                lowered.get(3).map(String::as_str),
                Some("config" | "addresses")
            )
        {
            let mut out = String::new();
            for iface in &state.netsh.interfaces {
                out.push_str(&format!(
                    "\nConfiguration for interface \"{}\"\n",
                    iface.name
                ));
                out.push_str(&format!(
                    "    DHCP enabled:                         {}\n",
                    if iface.dhcp { "Yes" } else { "No" }
                ));
                out.push_str(&format!(
                    "    IP Address:                           {}\n",
                    iface.ip
                ));
                out.push_str(&format!(
                    "    Subnet Mask:                          {}\n",
                    iface.mask
                ));
                out.push_str(&format!(
                    "    Default Gateway:                      {}\n",
                    iface.gateway
                ));
                out.push_str(&format!(
                    "    DNS servers:                          {}\n",
                    iface.dns
                ));
            }
            return CliOutput::ok(out);
        }

        if lowered.get(2).map(String::as_str) == Some("set")
            && lowered.get(3).map(String::as_str) == Some("address")
        {
            let rest = &args[4..];
            let mut iface_name = String::from("Ethernet");
            let mut dhcp = false;
            let mut static_vals: Vec<String> = Vec::new();
            let mut ip_opt: Option<String> = None;
            let mut mask_opt: Option<String> = None;
            let mut gw_opt: Option<String> = None;

            for &tok in rest {
                let low = tok.to_ascii_lowercase();
                if let Some(v) = tok
                    .strip_prefix("name=")
                    .or_else(|| tok.strip_prefix("NAME="))
                {
                    iface_name = v.trim_matches('"').to_string();
                } else if low == "dhcp" || low == "source=dhcp" {
                    dhcp = true;
                } else if low == "static" || low == "source=static" {
                    dhcp = false;
                } else if let Some(v) = low.strip_prefix("addr=").or_else(|| low.strip_prefix("address=")) {
                    ip_opt = Some(v.to_string());
                } else if let Some(v) = low.strip_prefix("mask=") {
                    mask_opt = Some(v.to_string());
                } else if let Some(v) = low.strip_prefix("gateway=") {
                    gw_opt = Some(v.to_string());
                } else {
                    static_vals.push(tok.trim_matches('"').to_string());
                }
            }

            // Handle positional form: set address "Ethernet" static 192.168.1.50 255.255.255.0 192.168.1.1
            if !rest.iter().any(|t| t.to_ascii_lowercase().starts_with("name="))
                && !static_vals.is_empty()
                && !static_vals[0].contains('.')
            {
                iface_name = static_vals.remove(0);
            }

            let Some(iface) = state
                .netsh
                .interfaces
                .iter_mut()
                .find(|i| i.name.eq_ignore_ascii_case(&iface_name))
            else {
                return CliOutput::err(1, format!("Interface not found: {iface_name}\n"));
            };

            if dhcp {
                iface.dhcp = true;
                return CliOutput::ok("Ok.\n".to_string());
            }

            let ip = ip_opt.or_else(|| static_vals.first().cloned());
            let mask = mask_opt.or_else(|| static_vals.get(1).cloned());
            let gw = gw_opt.or_else(|| static_vals.get(2).cloned());
            let (Some(ip), Some(mask)) = (ip, mask) else {
                return CliOutput::err(
                    1,
                    "Expected static IP and subnet mask.\n".to_string(),
                );
            };
            iface.dhcp = false;
            iface.ip = ip;
            iface.mask = mask;
            if let Some(g) = gw {
                iface.gateway = g;
            }
            return CliOutput::ok("Ok.\n".to_string());
        }
    }

    CliOutput::err(1, format!("The following command was not found: {}\n", args.join(" ")))
}

pub fn run_robocopy(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.len() < 2 {
        return CliOutput::err(
            16,
            "ERROR : No Source or Destination Directory Specified.\n".to_string(),
        );
    }

    let src = normalize_win_path(args[0]);
    let dst = normalize_win_path(args[1]);

    let mut include_subdirs = false;
    let mut include_empty = false;
    let mut purge = false;
    let mut list_only = false;
    let mut file_specs: Vec<String> = Vec::new();
    let mut xf_patterns: Vec<String> = Vec::new();
    let mut xd_patterns: Vec<String> = Vec::new();

    let mut i = 2;
    while i < args.len() {
        let tok = args[i];
        let up = tok.to_ascii_uppercase();
        if up == "/E" {
            include_subdirs = true;
            include_empty = true;
            i += 1;
        } else if up == "/S" {
            include_subdirs = true;
            i += 1;
        } else if up == "/MIR" {
            include_subdirs = true;
            include_empty = true;
            purge = true;
            i += 1;
        } else if up == "/PURGE" {
            purge = true;
            i += 1;
        } else if up == "/L" {
            list_only = true;
            i += 1;
        } else if up == "/XF" {
            i += 1;
            while i < args.len() && !args[i].starts_with('/') {
                xf_patterns.push(args[i].to_string());
                i += 1;
            }
        } else if up == "/XD" {
            i += 1;
            while i < args.len() && !args[i].starts_with('/') {
                xd_patterns.push(args[i].to_string());
                i += 1;
            }
        } else if up.starts_with('/') {
            // Accept common formatting/retry switches like /R:0, /W:0, /NFL, /NDL, /NJH, /NJS.
            i += 1;
        } else {
            file_specs.push(tok.to_string());
            i += 1;
        }
    }

    if file_specs.is_empty() {
        file_specs.push("*".to_string());
    }

    if !state.vfs.is_dir(&src) {
        return CliOutput::err(
            16,
            format!("ERROR 2 (0x00000002) Accessing Source Directory {src}\nThe system cannot find the file specified.\n"),
        );
    }

    if state.vfs.is_file(&dst) {
        return CliOutput::err(
            16,
            format!("ERROR: Destination {dst} is an existing file.\n"),
        );
    }

    let mut copied_files: usize = 0;
    let mut skipped_files: usize = 0;
    let mut extra_count: usize = 0;
    let mut mismatch_count: usize = 0;
    let mut out = String::new();
    out.push_str("\n-------------------------------------------------------------------------------\n");
    out.push_str("   ROBOCOPY     ::     Robust File Copy for Windows\n");
    out.push_str("-------------------------------------------------------------------------------\n");
    out.push_str(&format!("  Source : {src}\n    Dest : {dst}\n\n"));

    if !list_only && !state.vfs.exists(&dst) {
        let _ = state.vfs.mkdir_all(&dst);
    }

    let src_entries = state.vfs.list_subtree(&src, include_subdirs);
    let mut expected_rel_files: Vec<String> = Vec::new();
    let mut expected_rel_dirs: Vec<String> = Vec::new();

    for (abs_path, is_dir) in src_entries {
        let Some(rel) = relative_subpath(&src, &abs_path) else {
            continue;
        };
        if rel.is_empty() {
            continue;
        }
        let segments: Vec<&str> = rel.split('\\').collect();
        if is_dir {
            if segments.iter().any(|seg| matches_any_pattern(seg, &xd_patterns)) {
                continue;
            }
            expected_rel_dirs.push(rel.clone());
            let dst_dir = join_win_path(&dst, &rel);
            if state.vfs.is_file(&dst_dir) {
                mismatch_count += 1;
                out.push_str(&format!("\t*MISMATCH\t{dst_dir}\n"));
                continue;
            }
            if include_empty && !state.vfs.exists(&dst_dir) {
                out.push_str(&format!("\t  New Dir \t{dst_dir}\n"));
                if !list_only {
                    let _ = state.vfs.mkdir_all(&dst_dir);
                }
            }
        } else {
            let parent_segs = &segments[..segments.len().saturating_sub(1)];
            if parent_segs
                .iter()
                .any(|seg| matches_any_pattern(seg, &xd_patterns))
            {
                continue;
            }
            let file_name = segments.last().copied().unwrap_or("");
            if !matches_any_pattern(file_name, &file_specs) {
                continue;
            }
            if matches_any_pattern(file_name, &xf_patterns) {
                continue;
            }
            expected_rel_files.push(rel.clone());
            let dst_file = join_win_path(&dst, &rel);
            if state.vfs.is_dir(&dst_file) {
                mismatch_count += 1;
                out.push_str(&format!("\t*MISMATCH\t{dst_file}\n"));
                continue;
            }
            let src_bytes = state.vfs.read_file_bytes(&abs_path).unwrap_or(&[]).to_vec();
            let same = state
                .vfs
                .read_file_bytes(&dst_file)
                .is_some_and(|b| b == src_bytes.as_slice());
            if same {
                skipped_files += 1;
            } else {
                copied_files += 1;
                out.push_str(&format!("\t    New File\t{}\t{rel}\n", src_bytes.len()));
                if !list_only {
                    let _ = state.vfs.write_file(&dst_file, src_bytes);
                }
            }
        }
    }

    // Detect extras in destination (and delete them when /PURGE or /MIR is set).
    if state.vfs.is_dir(&dst) {
        let dst_entries = state.vfs.list_subtree(&dst, include_subdirs);
        let mut extra_files = Vec::new();
        let mut extra_dirs = Vec::new();
        for (abs_path, is_dir) in dst_entries {
            let Some(rel) = relative_subpath(&dst, &abs_path) else {
                continue;
            };
            if rel.is_empty() {
                continue;
            }
            let segments: Vec<&str> = rel.split('\\').collect();
            if is_dir {
                if segments.iter().any(|seg| matches_any_pattern(seg, &xd_patterns)) {
                    continue;
                }
                if !expected_rel_dirs
                    .iter()
                    .any(|e| e.eq_ignore_ascii_case(&rel))
                {
                    extra_dirs.push((abs_path, rel));
                }
            } else {
                let parent_segs = &segments[..segments.len().saturating_sub(1)];
                if parent_segs
                    .iter()
                    .any(|seg| matches_any_pattern(seg, &xd_patterns))
                {
                    continue;
                }
                if !expected_rel_files
                    .iter()
                    .any(|e| e.eq_ignore_ascii_case(&rel))
                {
                    extra_files.push((abs_path, rel));
                }
            }
        }

        for (abs_path, rel) in extra_files {
            extra_count += 1;
            out.push_str(&format!("\t*EXTRA File\t{rel}\n"));
            if purge && !list_only {
                state.vfs.remove_path(&abs_path);
            }
        }
        // Remove deepest extra directories first.
        extra_dirs.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
        for (abs_path, rel) in extra_dirs {
            extra_count += 1;
            out.push_str(&format!("\t*EXTRA Dir\t{rel}\n"));
            if purge && !list_only {
                state.vfs.remove_path(&abs_path);
            }
        }
    }

    out.push_str(&format!(
        "\n   Files : Copied={copied_files}, Skipped={skipped_files}, Extra={extra_count}, Mismatch={mismatch_count}\n"
    ));

    let mut code = 0;
    if copied_files > 0 {
        code |= 1;
    }
    if extra_count > 0 {
        code |= 2;
    }
    if mismatch_count > 0 {
        code |= 4;
    }

    CliOutput {
        exit_code: code,
        stdout: out,
        stderr: String::new(),
    }
}

pub fn run_icacls(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(
            1,
            "Usage: icacls <path> [/grant[:r] sid:perm] [/deny sid:perm] [/remove[:g|:d] sid] [/inheritance:e|d|r] [/T]\n"
                .to_string(),
        );
    }

    let target = normalize_win_path(args[0]);
    if !state.vfs.exists(&target) {
        return CliOutput::err(
            2,
            format!("{target}: The system cannot find the file specified.\n"),
        );
    }

    let recursive = args[1..].iter().any(|a| a.eq_ignore_ascii_case("/T"));
    let has_mutation = args[1..].iter().any(|a| !a.eq_ignore_ascii_case("/T"));

    let mut paths = vec![target.clone()];
    if recursive && state.vfs.is_dir(&target) {
        for (p, _) in state.vfs.list_subtree(&target, true) {
            paths.push(p);
        }
    }

    if !has_mutation {
        let mut out = String::new();
        for p in &paths {
            if let Some(acl) = state.vfs.get_acl(p) {
                out.push_str(&format!("{p}"));
                for (idx, ace) in acl.entries.iter().enumerate() {
                    let prefix = if idx == 0 { " " } else { "    " };
                    let kind = if ace.allow { "" } else { "(DENY)" };
                    let inh = if ace.inherited { "(I)" } else { "" };
                    out.push_str(&format!("{prefix}{}:{inh}{kind}({})\n", ace.sid, ace.perm));
                }
                if acl.entries.is_empty() {
                    out.push_str(" (no ACL entries)\n");
                }
            }
        }
        out.push_str(&format!(
            "Successfully processed {} files; Failed processing 0 files\n",
            paths.len()
        ));
        return CliOutput::ok(out);
    }

    let mut i = 1;
    while i < args.len() {
        let opt = args[i];
        let low = opt.to_ascii_lowercase();
        if low == "/t" {
            i += 1;
            continue;
        }
        if low == "/grant" || low == "/grant:r" {
            let replace = low == "/grant:r";
            let Some(&spec) = args.get(i + 1) else {
                return CliOutput::err(1, "Missing sid:perm for /grant.\n".to_string());
            };
            let Some((sid, perm)) = spec.split_once(':') else {
                return CliOutput::err(1, format!("Invalid sid:perm specification: {spec}\n"));
            };
            for p in &paths {
                if let Some(acl) = state.vfs.get_acl_mut(p) {
                    if replace {
                        acl.entries
                            .retain(|e| !(e.allow && e.sid.eq_ignore_ascii_case(sid)));
                    }
                    acl.entries.push(AclEntry {
                        sid: sid.to_string(),
                        perm: perm.to_string(),
                        allow: true,
                        inherited: false,
                    });
                }
            }
            i += 2;
        } else if low == "/deny" {
            let Some(&spec) = args.get(i + 1) else {
                return CliOutput::err(1, "Missing sid:perm for /deny.\n".to_string());
            };
            let Some((sid, perm)) = spec.split_once(':') else {
                return CliOutput::err(1, format!("Invalid sid:perm specification: {spec}\n"));
            };
            for p in &paths {
                if let Some(acl) = state.vfs.get_acl_mut(p) {
                    acl.entries.insert(
                        0,
                        AclEntry {
                            sid: sid.to_string(),
                            perm: perm.to_string(),
                            allow: false,
                            inherited: false,
                        },
                    );
                }
            }
            i += 2;
        } else if low == "/remove" || low == "/remove:g" || low == "/remove:d" {
            let Some(&sid) = args.get(i + 1) else {
                return CliOutput::err(1, "Missing sid for /remove.\n".to_string());
            };
            for p in &paths {
                if let Some(acl) = state.vfs.get_acl_mut(p) {
                    acl.entries.retain(|e| {
                        if !e.sid.eq_ignore_ascii_case(sid) {
                            return true;
                        }
                        match low.as_str() {
                            "/remove:g" => !e.allow,
                            "/remove:d" => e.allow,
                            _ => false,
                        }
                    });
                }
            }
            i += 2;
        } else if let Some(mode) = low.strip_prefix("/inheritance:") {
            for p in &paths {
                if let Some(acl) = state.vfs.get_acl_mut(p) {
                    match mode {
                        "e" => {
                            acl.inheritance_enabled = true;
                        }
                        "d" => {
                            acl.inheritance_enabled = false;
                            for e in &mut acl.entries {
                                e.inherited = false;
                            }
                        }
                        "r" => {
                            acl.inheritance_enabled = false;
                            acl.entries.retain(|e| !e.inherited);
                        }
                        _ => {
                            return CliOutput::err(
                                1,
                                format!("Invalid inheritance mode: {mode}\n"),
                            );
                        }
                    }
                }
            }
            i += 1;
        } else {
            return CliOutput::err(1, format!("Invalid icacls parameter: {opt}\n"));
        }
    }

    CliOutput::ok(format!(
        "processed file: {target}\nSuccessfully processed {} files; Failed processing 0 files\n",
        paths.len()
    ))
}

pub fn run_attrib(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let mut set_r: Option<bool> = None;
    let mut set_h: Option<bool> = None;
    let mut set_s: Option<bool> = None;
    let mut set_a: Option<bool> = None;
    let mut recurse = false;
    let mut include_dirs = false;
    let mut pattern_arg: Option<String> = None;

    for &arg in args {
        let up = arg.to_ascii_uppercase();
        match up.as_str() {
            "+R" => set_r = Some(true),
            "-R" => set_r = Some(false),
            "+H" => set_h = Some(true),
            "-H" => set_h = Some(false),
            "+S" => set_s = Some(true),
            "-S" => set_s = Some(false),
            "+A" => set_a = Some(true),
            "-A" => set_a = Some(false),
            "/S" => recurse = true,
            "/D" => include_dirs = true,
            _ if up.starts_with('/') => {
                return CliOutput::err(1, format!("Invalid switch - {arg}\n"));
            }
            _ => pattern_arg = Some(arg.to_string()),
        }
    }

    let modifying = set_r.is_some() || set_h.is_some() || set_s.is_some() || set_a.is_some();
    let target_spec = pattern_arg.unwrap_or_else(|| "C:\\*".to_string());
    let matched = state
        .vfs
        .match_paths(&target_spec, recurse, include_dirs || !recurse && state.vfs.is_dir(&normalize_win_path(&target_spec)));

    if matched.is_empty() {
        return CliOutput::err(1, format!("File not found - {target_spec}\n"));
    }

    if modifying {
        for p in &matched {
            if let Some(attrs) = state.vfs.get_attrs_mut(p) {
                if let Some(v) = set_r {
                    attrs.read_only = v;
                }
                if let Some(v) = set_h {
                    attrs.hidden = v;
                }
                if let Some(v) = set_s {
                    attrs.system = v;
                }
                if let Some(v) = set_a {
                    attrs.archive = v;
                }
            }
        }
        return CliOutput::ok(String::new());
    }

    let mut out = String::new();
    for p in &matched {
        if let Some(attrs) = state.vfs.get_attrs(p) {
            out.push_str(&format!("{}  {p}\n", format_attrs(attrs)));
        }
    }
    CliOutput::ok(out)
}

fn format_attrs(a: &FileAttrs) -> String {
    let ch = |flag: bool, c: char| if flag { c } else { ' ' };
    format!(
        "{}  {}{}{}     ",
        ch(a.archive, 'A'),
        ch(a.system, 'S'),
        ch(a.hidden, 'H'),
        ch(a.read_only, 'R')
    )
}

pub fn run_tree(state: &SystemCliState, args: &[&str]) -> CliOutput {
    let mut show_files = false;
    let mut ascii = false;
    let mut root_arg: Option<&str> = None;

    for &arg in args {
        let up = arg.to_ascii_uppercase();
        if up == "/F" {
            show_files = true;
        } else if up == "/A" {
            ascii = true;
        } else if up.starts_with('/') {
            return CliOutput::err(1, format!("Invalid switch - {arg}\n"));
        } else {
            root_arg = Some(arg);
        }
    }

    let root = normalize_win_path(root_arg.unwrap_or("C:\\"));
    if !state.vfs.is_dir(&root) {
        return CliOutput::err(1, format!("Invalid path - {root}\n"));
    }

    let mut out = format!("Folder PATH listing\n{root}\n");
    render_tree_dir(state, &root, "", show_files, ascii, &mut out);
    CliOutput::ok(out)
}

fn render_tree_dir(
    state: &SystemCliState,
    dir: &str,
    prefix: &str,
    show_files: bool,
    ascii: bool,
    out: &mut String,
) {
    let (dirs, files) = state.vfs.list_direct_children(dir);
    let vert = if ascii { "|   " } else { "\u{2502}   " };
    let mid = if ascii { "+---" } else { "\u{251c}\u{2500}\u{2500}\u{2500}" };
    let last = if ascii { "\\---" } else { "\u{2514}\u{2500}\u{2500}\u{2500}" };

    if show_files {
        let file_prefix = if dirs.is_empty() { "    " } else { vert };
        for f in &files {
            out.push_str(&format!("{prefix}{file_prefix}{f}\n"));
        }
    }

    for (idx, sub_name) in dirs.iter().enumerate() {
        let is_last = idx + 1 == dirs.len();
        let branch = if is_last { last } else { mid };
        out.push_str(&format!("{prefix}{branch}{sub_name}\n"));
        let next_prefix = format!("{prefix}{}", if is_last { "    " } else { vert });
        let child_path = join_win_path(dir, sub_name);
        render_tree_dir(state, &child_path, &next_prefix, show_files, ascii, out);
    }
}

pub fn run_fc(state: &SystemCliState, args: &[&str]) -> CliOutput {
    let mut binary = false;
    let mut line_mode = false;
    let mut case_insensitive = false;
    let mut show_line_nums = false;
    let mut files: Vec<&str> = Vec::new();

    for &arg in args {
        let up = arg.to_ascii_uppercase();
        match up.as_str() {
            "/B" => binary = true,
            "/L" => line_mode = true,
            "/C" => case_insensitive = true,
            "/N" => show_line_nums = true,
            _ if up.starts_with('/') => {
                return CliOutput::err(2, format!("FC: Invalid switch {arg}\n"));
            }
            _ => files.push(arg),
        }
    }

    if files.len() != 2 {
        return CliOutput::err(2, "FC: Insufficient number of file specifications\n".to_string());
    }

    let p1 = normalize_win_path(files[0]);
    let p2 = normalize_win_path(files[1]);
    let Some(b1) = state.vfs.read_file_bytes(&p1) else {
        return CliOutput::err(2, format!("FC: cannot open {p1} - No such file or folder\n"));
    };
    let Some(b2) = state.vfs.read_file_bytes(&p2) else {
        return CliOutput::err(2, format!("FC: cannot open {p2} - No such file or folder\n"));
    };

    let mut out = format!("Comparing files {p1} and {p2}\n");

    if binary && !line_mode {
        let min_len = b1.len().min(b2.len());
        let mut diffs = 0usize;
        for idx in 0..min_len {
            if b1[idx] != b2[idx] {
                out.push_str(&format!("{idx:08X}: {:02X} {:02X}\n", b1[idx], b2[idx]));
                diffs += 1;
            }
        }
        if b1.len() != b2.len() {
            diffs += 1;
            if b1.len() > b2.len() {
                out.push_str(&format!("FC: {p1} longer than {p2}\n"));
            } else {
                out.push_str(&format!("FC: {p2} longer than {p1}\n"));
            }
        }
        if diffs == 0 {
            out.push_str("FC: no differences encountered\n");
            return CliOutput::ok(out);
        }
        return CliOutput {
            exit_code: 1,
            stdout: out,
            stderr: String::new(),
        };
    }

    let t1 = String::from_utf8_lossy(b1);
    let t2 = String::from_utf8_lossy(b2);
    let l1: Vec<&str> = t1.lines().collect();
    let l2: Vec<&str> = t2.lines().collect();
    let max_lines = l1.len().max(l2.len());
    let mut diffs = 0usize;

    let lines_equal = |a: &str, b: &str| -> bool {
        if case_insensitive {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };

    let mut idx = 0;
    while idx < max_lines {
        let s1 = l1.get(idx).copied();
        let s2 = l2.get(idx).copied();
        let eq = match (s1, s2) {
            (Some(a), Some(b)) => lines_equal(a, b),
            (None, None) => true,
            _ => false,
        };
        if !eq {
            let start = idx;
            while idx < max_lines {
                let a = l1.get(idx).copied();
                let b = l2.get(idx).copied();
                if matches!((a, b), (Some(x), Some(y)) if lines_equal(x, y)) {
                    break;
                }
                idx += 1;
            }
            diffs += 1;
            out.push_str(&format!("***** {p1}\n"));
            for k in start..idx {
                if let Some(line) = l1.get(k) {
                    if show_line_nums {
                        out.push_str(&format!("{:>5}:  {line}\n", k + 1));
                    } else {
                        out.push_str(&format!("{line}\n"));
                    }
                }
            }
            out.push_str(&format!("***** {p2}\n"));
            for k in start..idx {
                if let Some(line) = l2.get(k) {
                    if show_line_nums {
                        out.push_str(&format!("{:>5}:  {line}\n", k + 1));
                    } else {
                        out.push_str(&format!("{line}\n"));
                    }
                }
            }
            out.push_str("*****\n\n");
        } else {
            idx += 1;
        }
    }

    if diffs == 0 {
        out.push_str("FC: no differences encountered\n");
        CliOutput::ok(out)
    } else {
        CliOutput {
            exit_code: 1,
            stdout: out,
            stderr: String::new(),
        }
    }
}

pub fn run_sort(state: &mut SystemCliState, args: &[&str], stdin: Option<&str>) -> CliOutput {
    let mut reverse = false;
    let mut start_col: usize = 1;
    let mut out_file: Option<String> = None;
    let mut in_file: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        let arg = args[i];
        let up = arg.to_ascii_uppercase();
        if up == "/R" {
            reverse = true;
            i += 1;
        } else if let Some(col_str) = up.strip_prefix("/+") {
            let Ok(n) = col_str.parse::<usize>() else {
                return CliOutput::err(1, format!("Invalid column specification: {arg}\n"));
            };
            start_col = n.max(1);
            i += 1;
        } else if up == "/O" {
            let Some(&p) = args.get(i + 1) else {
                return CliOutput::err(1, "Missing output file after /O.\n".to_string());
            };
            out_file = Some(p.to_string());
            i += 2;
        } else if up.starts_with('/') {
            return CliOutput::err(1, format!("Invalid sort option: {arg}\n"));
        } else {
            in_file = Some(arg.to_string());
            i += 1;
        }
    }

    let content = if let Some(ref path) = in_file {
        let Some(txt) = state.vfs.read_file_text(path) else {
            return CliOutput::err(1, format!("{path} The system cannot find the file specified.\n"));
        };
        txt
    } else {
        stdin.unwrap_or("").to_string()
    };

    let mut lines: Vec<String> = content.lines().map(ToString::to_string).collect();
    let offset = start_col.saturating_sub(1);
    lines.sort_by(|a, b| {
        let ka: String = a.chars().skip(offset).collect();
        let kb: String = b.chars().skip(offset).collect();
        let ord = ka.to_ascii_lowercase().cmp(&kb.to_ascii_lowercase()).then_with(|| ka.cmp(&kb));
        if reverse { ord.reverse() } else { ord }
    });

    let mut result = lines.join("\n");
    if !result.is_empty() {
        result.push('\n');
    }

    if let Some(out_path) = out_file {
        let _ = state.vfs.write_file(&out_path, result.into_bytes());
        return CliOutput::ok(String::new());
    }

    CliOutput::ok(result)
}

pub fn run_certutil(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let Some(&cmd) = args.first() else {
        return CliOutput::ok(
            "Usage: certutil -hashfile <file> [MD5|SHA1|SHA256] | -encode <in> <out> | -decode <in> <out>\n"
                .to_string(),
        );
    };

    match cmd.to_ascii_lowercase().as_str() {
        "-hashfile" | "/hashfile" => {
            let Some(&path) = args.get(1) else {
                return CliOutput::err(1, "Expected file path for -hashfile.\n".to_string());
            };
            let algo = args.get(2).copied().unwrap_or("SHA1").to_ascii_uppercase();
            let Some(data) = state.vfs.read_file_bytes(path) else {
                return CliOutput::err(
                    2,
                    format!("CertUtil: -hashfile command FAILED: file not found: {path}\n"),
                );
            };
            let digest = match algo.as_str() {
                "MD5" => to_hex(&md5_digest(data)),
                "SHA1" => to_hex(&sha1_digest(data)),
                "SHA256" => to_hex(&sha256_digest(data)),
                _ => {
                    return CliOutput::err(
                        1,
                        format!("Unsupported hash algorithm: {algo} (use MD5, SHA1, or SHA256)\n"),
                    );
                }
            };
            let out = format!(
                "{algo} hash of {path}:\n{digest}\nCertUtil: -hashfile command completed successfully.\n"
            );
            CliOutput::ok(out)
        }
        "-encode" | "/encode" => {
            let (Some(&in_path), Some(&out_path)) = (args.get(1), args.get(2)) else {
                return CliOutput::err(
                    1,
                    "Usage: certutil -encode <InFile> <OutFile>\n".to_string(),
                );
            };
            let Some(data) = state.vfs.read_file_bytes(in_path) else {
                return CliOutput::err(
                    2,
                    format!("CertUtil: -encode command FAILED: file not found: {in_path}\n"),
                );
            };
            let in_len = data.len();
            let b64 = base64_encode(data);
            let mut pem = String::from("-----BEGIN CERTIFICATE-----\n");
            for chunk in b64.as_bytes().chunks(64) {
                pem.push_str(std::str::from_utf8(chunk).unwrap_or(""));
                pem.push('\n');
            }
            pem.push_str("-----END CERTIFICATE-----\n");
            let out_len = pem.len();
            let _ = state.vfs.write_file(out_path, pem.into_bytes());
            CliOutput::ok(format!(
                "Input Length = {in_len}\nOutput Length = {out_len}\nCertUtil: -encode command completed successfully.\n"
            ))
        }
        "-decode" | "/decode" => {
            let (Some(&in_path), Some(&out_path)) = (args.get(1), args.get(2)) else {
                return CliOutput::err(
                    1,
                    "Usage: certutil -decode <InFile> <OutFile>\n".to_string(),
                );
            };
            let Some(text) = state.vfs.read_file_text(in_path) else {
                return CliOutput::err(
                    2,
                    format!("CertUtil: -decode command FAILED: file not found: {in_path}\n"),
                );
            };
            let mut clean = String::new();
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with("-----BEGIN") || trimmed.starts_with("-----END") {
                    continue;
                }
                clean.push_str(trimmed);
            }
            let Ok(decoded) = base64_decode(&clean) else {
                return CliOutput::err(
                    1,
                    "CertUtil: -decode command FAILED: invalid Base64 data.\n".to_string(),
                );
            };
            let in_len = text.len();
            let out_len = decoded.len();
            let _ = state.vfs.write_file(out_path, decoded);
            CliOutput::ok(format!(
                "Input Length = {in_len}\nOutput Length = {out_len}\nCertUtil: -decode command completed successfully.\n"
            ))
        }
        _ => CliOutput::err(1, format!("CertUtil: Unknown command: {cmd}\n")),
    }
}

pub fn run_gpupdate(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let mut force = false;
    let mut target = "both";

    for &arg in args {
        let low = arg.to_ascii_lowercase();
        if low == "/force" {
            force = true;
        } else if low == "/target:computer" {
            target = "computer";
        } else if low == "/target:user" {
            target = "user";
        } else if low.starts_with("/wait:") || low == "/logoff" || low == "/boot" {
            // Accepted options.
        } else {
            return CliOutput::err(1, format!("Invalid GPUPDATE parameter: {arg}\n"));
        }
    }

    state.gp.last_force = force;
    let mut out = String::from("Updating policy...\n\n");
    if target == "both" || target == "computer" {
        state.gp.computer_policy_rev += 1;
        out.push_str("Computer Policy update has completed successfully.\n");
    }
    if target == "both" || target == "user" {
        state.gp.user_policy_rev += 1;
        out.push_str("User Policy update has completed successfully.\n");
    }
    CliOutput::ok(out)
}

pub fn run_w32tm(state: &mut SystemCliState, args: &[&str]) -> CliOutput {
    let lowered: Vec<String> = args.iter().map(|s| s.to_ascii_lowercase()).collect();
    if lowered.contains(&"/query".to_string()) {
        if lowered.contains(&"/status".to_string()) {
            let out = format!(
                "Leap Indicator: 0(no warning)\nStratum: {} (secondary reference - syncd by (S)NTP)\nPrecision: -23 (119.209ns per tick)\nRoot Delay: 0.0156250s\nRoot Dispersion: 0.0312500s\nReferenceId: 0x0A000202 (source IP:  10.0.2.2)\nLast Successful Sync Time: {}\nSource: {}\nPoll Interval: {} (1024s)\n",
                state.w32tm.stratum,
                state.w32tm.last_sync_time,
                state.w32tm.source,
                state.w32tm.poll_interval
            );
            return CliOutput::ok(out);
        }
        if lowered.contains(&"/source".to_string()) {
            return CliOutput::ok(format!("{}\n", state.w32tm.source));
        }
        if lowered.contains(&"/peers".to_string()) {
            return CliOutput::ok(format!(
                "#Peers: 1\n\nPeer: {}\nState: Active\nTime Remaining: 512.0000000s\nMode: 3 (Client)\nStratum: {}\n",
                state.w32tm.source, state.w32tm.stratum
            ));
        }
    }

    if lowered.contains(&"/resync".to_string()) {
        state.w32tm.resync_count += 1;
        return CliOutput::ok(
            "Sending resync command to local computer\nThe command completed successfully.\n"
                .to_string(),
        );
    }

    CliOutput::err(
        1,
        "Usage: w32tm /query [/status | /source | /peers] | /resync\n".to_string(),
    )
}

fn relative_subpath(root: &str, full: &str) -> Option<String> {
    let r = root.trim_end_matches('\\');
    let f = full.trim_end_matches('\\');
    if f.eq_ignore_ascii_case(r) {
        return Some(String::new());
    }
    if f.len() > r.len()
        && f[..r.len()].eq_ignore_ascii_case(r)
        && f.as_bytes()[r.len()] == b'\\'
    {
        return Some(f[r.len() + 1..].to_string());
    }
    None
}

fn join_win_path(base: &str, rel: &str) -> String {
    let b = base.trim_end_matches('\\');
    if rel.is_empty() {
        b.to_string()
    } else {
        format!("{b}\\{rel}")
    }
}

fn matches_any_pattern(name: &str, patterns: &[String]) -> bool {
    patterns.iter().any(|p| wildcard_match(p, name))
}

fn to_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Pure-Rust RFC 1321 MD5 digest.
pub fn md5_digest(input: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

/// Pure-Rust FIPS 180-4 SHA-1 digest.
pub fn sha1_digest(input: &[u8]) -> [u8; 20] {
    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xefcdab89;
    let mut h2: u32 = 0x98badcfe;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xc3d2e1f0;

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9eba1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32),
                _ => (b ^ c ^ d, 0xca62c1d6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

/// Pure-Rust FIPS 180-4 SHA-256 digest.
pub fn sha256_digest(input: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, ()> {
    let mut vals: Vec<u8> = Vec::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        vals.push(b);
    }
    if vals.len() % 4 != 0 {
        return Err(());
    }
    let mut out = Vec::with_capacity(vals.len() / 4 * 3);
    for chunk in vals.chunks_exact(4) {
        let v0 = b64_val(chunk[0])?;
        let v1 = b64_val(chunk[1])?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        let v2 = if pad2 { 0 } else { b64_val(chunk[2])? };
        let v3 = if pad3 { 0 } else { b64_val(chunk[3])? };
        let n = ((v0 as u32) << 18) | ((v1 as u32) << 12) | ((v2 as u32) << 6) | (v3 as u32);
        out.push(((n >> 16) & 0xff) as u8);
        if !pad2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if !pad3 {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}

fn b64_val(b: u8) -> Result<u8, ()> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(()),
    }
}
