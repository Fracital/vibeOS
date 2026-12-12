#![forbid(unsafe_code)]

use std::collections::BTreeMap;

pub mod disk_boot_admin;
pub mod net_file_utils;

pub use disk_boot_admin::{
    BcdEntry, BcdStore, DiskInfo, DiskSubsystem, PartitionInfo, PendingShutdown, PowerScheme,
    PowerSetting, PowerState, SfcStore, ShutdownMode, ShutdownState, VolumeInfo, run_bcdedit,
    run_chkdsk, run_diskpart, run_powercfg, run_sfc, run_shutdown,
};
pub use net_file_utils::{
    FirewallProfile, GpSubsystem, LocalGroup, MappedDrive, NetInterface, NetShare, NetSubsystem,
    NetshSubsystem, UserAccount, W32tmSubsystem, WinService, base64_decode, base64_encode,
    md5_digest, run_attrib, run_certutil, run_fc, run_gpupdate, run_icacls, run_net, run_netsh,
    run_robocopy, run_sort, run_tree, run_w32tm, sha1_digest, sha256_digest,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl CliOutput {
    pub fn ok(stdout: String) -> Self {
        Self {
            exit_code: 0,
            stdout,
            stderr: String::new(),
        }
    }

    pub fn err(exit_code: i32, stderr: String) -> Self {
        Self {
            exit_code,
            stdout: String::new(),
            stderr,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileAttrs {
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
}

impl Default for FileAttrs {
    fn default() -> Self {
        Self {
            read_only: false,
            hidden: false,
            system: false,
            archive: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AclEntry {
    pub sid: String,
    pub perm: String,
    pub allow: bool,
    pub inherited: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AclState {
    pub inheritance_enabled: bool,
    pub entries: Vec<AclEntry>,
}

impl Default for AclState {
    fn default() -> Self {
        Self {
            inheritance_enabled: true,
            entries: vec![
                AclEntry {
                    sid: "NT AUTHORITY\\SYSTEM".to_string(),
                    perm: "F".to_string(),
                    allow: true,
                    inherited: true,
                },
                AclEntry {
                    sid: "BUILTIN\\Administrators".to_string(),
                    perm: "F".to_string(),
                    allow: true,
                    inherited: true,
                },
                AclEntry {
                    sid: "BUILTIN\\Users".to_string(),
                    perm: "RX".to_string(),
                    allow: true,
                    inherited: true,
                },
            ],
        }
    }
}

#[derive(Debug, Clone)]
enum VfsKind {
    Dir,
    File(Vec<u8>),
}

#[derive(Debug, Clone)]
struct VfsNode {
    display_path: String,
    kind: VfsKind,
    attrs: FileAttrs,
    acl: AclState,
}

#[derive(Debug, Clone, Default)]
pub struct VirtualFs {
    nodes: BTreeMap<String, VfsNode>,
}

impl VirtualFs {
    pub fn new() -> Self {
        let mut fs = Self::default();
        let _ = fs.mkdir_all("C:\\");
        fs
    }

    fn key(path: &str) -> String {
        normalize_win_path(path).to_ascii_lowercase()
    }

    pub fn mkdir_all(&mut self, path: &str) -> Result<(), String> {
        let norm = normalize_win_path(path);
        let parts: Vec<&str> = norm.split('\\').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return Ok(());
        }
        let mut cur = String::new();
        for (i, part) in parts.iter().enumerate() {
            if i == 0 && part.ends_with(':') {
                cur = format!("{part}\\");
            } else if cur.ends_with('\\') {
                cur.push_str(part);
            } else {
                cur.push('\\');
                cur.push_str(part);
            }
            let k = Self::key(&cur);
            if let Some(existing) = self.nodes.get(&k) {
                if matches!(existing.kind, VfsKind::File(_)) {
                    return Err(format!("Path component is a file: {cur}"));
                }
            } else {
                self.nodes.insert(
                    k,
                    VfsNode {
                        display_path: cur.clone(),
                        kind: VfsKind::Dir,
                        attrs: FileAttrs {
                            archive: false,
                            ..FileAttrs::default()
                        },
                        acl: AclState::default(),
                    },
                );
            }
        }
        Ok(())
    }

    pub fn write_file(&mut self, path: &str, data: Vec<u8>) -> Result<(), String> {
        let norm = normalize_win_path(path);
        if let Some(parent) = parent_win_path(&norm) {
            self.mkdir_all(&parent)?;
        }
        let k = Self::key(&norm);
        if let Some(existing) = self.nodes.get_mut(&k) {
            if matches!(existing.kind, VfsKind::Dir) {
                return Err(format!("Cannot overwrite directory with file: {norm}"));
            }
            existing.kind = VfsKind::File(data);
            existing.attrs.archive = true;
            return Ok(());
        }
        self.nodes.insert(
            k,
            VfsNode {
                display_path: norm,
                kind: VfsKind::File(data),
                attrs: FileAttrs::default(),
                acl: AclState::default(),
            },
        );
        Ok(())
    }

    pub fn read_file_bytes(&self, path: &str) -> Option<&[u8]> {
        let k = Self::key(path);
        match &self.nodes.get(&k)?.kind {
            VfsKind::File(bytes) => Some(bytes.as_slice()),
            VfsKind::Dir => None,
        }
    }

    pub fn read_file_text(&self, path: &str) -> Option<String> {
        self.read_file_bytes(path)
            .map(|b| String::from_utf8_lossy(b).into_owned())
    }

    pub fn exists(&self, path: &str) -> bool {
        self.nodes.contains_key(&Self::key(path))
    }

    pub fn is_dir(&self, path: &str) -> bool {
        self.nodes
            .get(&Self::key(path))
            .is_some_and(|n| matches!(n.kind, VfsKind::Dir))
    }

    pub fn is_file(&self, path: &str) -> bool {
        self.nodes
            .get(&Self::key(path))
            .is_some_and(|n| matches!(n.kind, VfsKind::File(_)))
    }

    pub fn remove_path(&mut self, path: &str) -> bool {
        let k = Self::key(path);
        self.nodes.remove(&k).is_some()
    }

    pub fn get_attrs(&self, path: &str) -> Option<&FileAttrs> {
        self.nodes.get(&Self::key(path)).map(|n| &n.attrs)
    }

    pub fn get_attrs_mut(&mut self, path: &str) -> Option<&mut FileAttrs> {
        self.nodes.get_mut(&Self::key(path)).map(|n| &mut n.attrs)
    }

    pub fn get_acl(&self, path: &str) -> Option<&AclState> {
        self.nodes.get(&Self::key(path)).map(|n| &n.acl)
    }

    pub fn get_acl_mut(&mut self, path: &str) -> Option<&mut AclState> {
        self.nodes.get_mut(&Self::key(path)).map(|n| &mut n.acl)
    }

    pub fn list_subtree(&self, root: &str, recursive: bool) -> Vec<(String, bool)> {
        let root_norm = normalize_win_path(root);
        let root_trim = root_norm.trim_end_matches('\\').to_ascii_lowercase();
        let mut out = Vec::new();
        for (k, node) in &self.nodes {
            let k_trim = k.trim_end_matches('\\');
            if k_trim == root_trim {
                continue;
            }
            if k_trim.len() > root_trim.len()
                && k_trim.starts_with(&root_trim)
                && k_trim.as_bytes()[root_trim.len()] == b'\\'
            {
                let rel = &k_trim[root_trim.len() + 1..];
                if !recursive && rel.contains('\\') {
                    continue;
                }
                let is_dir = matches!(node.kind, VfsKind::Dir);
                out.push((node.display_path.clone(), is_dir));
            }
        }
        out
    }

    pub fn list_direct_children(&self, dir: &str) -> (Vec<String>, Vec<String>) {
        let mut dirs = Vec::new();
        let mut files = Vec::new();
        for (path, is_dir) in self.list_subtree(dir, false) {
            let name = path.rsplit('\\').next().unwrap_or(&path).to_string();
            if is_dir {
                dirs.push(name);
            } else {
                files.push(name);
            }
        }
        dirs.sort_by_key(|s| s.to_ascii_lowercase());
        files.sort_by_key(|s| s.to_ascii_lowercase());
        (dirs, files)
    }

    pub fn match_paths(&self, spec: &str, recurse: bool, include_dirs: bool) -> Vec<String> {
        let norm = normalize_win_path(spec);
        if !norm.contains('*') && !norm.contains('?') {
            if let Some(node) = self.nodes.get(&Self::key(&norm)) {
                if include_dirs || matches!(node.kind, VfsKind::File(_)) {
                    return vec![node.display_path.clone()];
                }
            }
            return Vec::new();
        }

        let (dir_part, pat_part) = match norm.rsplit_once('\\') {
            Some((d, p)) => (if d.ends_with(':') { format!("{d}\\") } else { d.to_string() }, p),
            None => ("C:\\".to_string(), norm.as_str()),
        };

        let mut results = Vec::new();
        for (path, is_dir) in self.list_subtree(&dir_part, recurse) {
            if is_dir && !include_dirs {
                continue;
            }
            let name = path.rsplit('\\').next().unwrap_or(&path);
            if wildcard_match(pat_part, name) {
                results.push(path);
            }
        }
        results
    }
}

pub fn normalize_win_path(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').replace('/', "\\");
    if trimmed.is_empty() {
        return "C:\\".to_string();
    }
    let mut path = if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
        let drive = (trimmed.as_bytes()[0] as char).to_ascii_uppercase();
        format!("{drive}{}", &trimmed[1..])
    } else if trimmed.starts_with('\\') {
        format!("C:{trimmed}")
    } else {
        format!("C:\\{trimmed}")
    };

    while path.contains("\\\\") {
        path = path.replace("\\\\", "\\");
    }
    if path.len() == 2 && path.ends_with(':') {
        path.push('\\');
    } else if path.len() > 3 && path.ends_with('\\') {
        path.pop();
    }
    path
}

fn parent_win_path(norm: &str) -> Option<String> {
    if norm.len() <= 3 {
        return None;
    }
    let (parent, _) = norm.rsplit_once('\\')?;
    if parent.len() == 2 && parent.ends_with(':') {
        Some(format!("{parent}\\"))
    } else {
        Some(parent.to_string())
    }
}

pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<u8> = pattern.bytes().map(|b| b.to_ascii_lowercase()).collect();
    let t: Vec<u8> = text.bytes().map(|b| b.to_ascii_lowercase()).collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

#[derive(Debug, Clone)]
pub struct SystemCliState {
    pub vfs: VirtualFs,
    pub disks: DiskSubsystem,
    pub bcd: BcdStore,
    pub sfc: SfcStore,
    pub shutdown: ShutdownState,
    pub power: PowerState,
    pub net: NetSubsystem,
    pub netsh: NetshSubsystem,
    pub gp: GpSubsystem,
    pub w32tm: W32tmSubsystem,
}

impl Default for SystemCliState {
    fn default() -> Self {
        let mut vfs = VirtualFs::new();
        let _ = vfs.mkdir_all("C:\\Windows\\System32");
        let _ = vfs.mkdir_all("C:\\Users\\Administrator\\Documents");
        let sfc = SfcStore::default_state();
        for (path, bytes) in &sfc.protected_files {
            let _ = vfs.write_file(path, bytes.clone());
        }
        Self {
            vfs,
            disks: DiskSubsystem::default_state(),
            bcd: BcdStore::default_state(),
            sfc,
            shutdown: ShutdownState::default(),
            power: PowerState::default_state(),
            net: NetSubsystem::default_state(),
            netsh: NetshSubsystem::default_state(),
            gp: GpSubsystem::default(),
            w32tm: W32tmSubsystem::default(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SystemCliDispatcher {
    pub state: SystemCliState,
}

impl SystemCliDispatcher {
    pub fn new() -> Self {
        Self {
            state: SystemCliState::default(),
        }
    }

    pub fn exec(&mut self, argv: &[&str]) -> CliOutput {
        self.exec_with_stdin(argv, None)
    }

    pub fn exec_with_stdin(&mut self, argv: &[&str], stdin: Option<&str>) -> CliOutput {
        let Some(&prog) = argv.first() else {
            return CliOutput::err(1, "No command specified.\n".to_string());
        };
        let args = &argv[1..];
        let base = prog
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(prog)
            .to_ascii_lowercase();
        let cmd = base
            .strip_suffix(".exe")
            .or_else(|| base.strip_suffix(".com"))
            .unwrap_or(&base);

        match cmd {
            "chkdsk" => run_chkdsk(&mut self.state, args),
            "diskpart" => run_diskpart(&mut self.state, args, stdin),
            "sfc" => run_sfc(&mut self.state, args),
            "bcdedit" => run_bcdedit(&mut self.state, args),
            "shutdown" => run_shutdown(&mut self.state, args),
            "powercfg" => run_powercfg(&mut self.state, args),
            "net" => run_net(&mut self.state, args),
            "netsh" => run_netsh(&mut self.state, args),
            "robocopy" => run_robocopy(&mut self.state, args),
            "icacls" => run_icacls(&mut self.state, args),
            "attrib" => run_attrib(&mut self.state, args),
            "tree" => run_tree(&self.state, args),
            "fc" => run_fc(&self.state, args),
            "sort" => run_sort(&mut self.state, args, stdin),
            "certutil" => run_certutil(&mut self.state, args),
            "gpupdate" => run_gpupdate(&mut self.state, args),
            "w32tm" => run_w32tm(&mut self.state, args),
            _ => CliOutput::err(
                9009,
                format!("'{prog}' is not recognized as an internal or external command.\n"),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_diskpart_partition_format_assign_and_chkdsk() {
        let mut cli = SystemCliDispatcher::new();
        let script = "\
list disk
select disk 1
create partition primary size=16384
format fs=ntfs quick label=Data
assign letter=E
list volume
list partition
";
        let res = cli.exec_with_stdin(&["diskpart.exe"], Some(script));
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("Disk 1 is now the selected disk."));
        assert!(res.stdout.contains("succeeded in creating the specified partition."));
        assert!(res.stdout.contains("successfully formatted the volume."));
        assert!(res.stdout.contains("successfully assigned the drive letter"));
        assert!(res.stdout.contains("Data"));

        let vol = cli.state.disks.find_volume_by_letter_mut('E').unwrap();
        assert_eq!(vol.fs, "NTFS");
        vol.dirty = true;

        let ro = cli.exec(&["chkdsk.exe", "E:"]);
        assert_eq!(ro.exit_code, 3);
        assert!(ro.stdout.contains("Stage 1: Examining basic file system structure"));

        let fix = cli.exec(&["chkdsk", "E:", "/F", "/R", "/X"]);
        assert_eq!(fix.exit_code, 0);
        assert!(fix.stdout.contains("Volume dismounted."));
        assert!(fix.stdout.contains("Stage 4: Looking for bad clusters"));
        assert!(fix.stdout.contains("made corrections to the file system"));
        assert!(!cli.state.disks.find_volume_by_letter('E').unwrap().dirty);
    }

    #[test]
    fn test_bcdedit_lifecycle() {
        let mut cli = SystemCliDispatcher::new();
        let enum_out = cli.exec(&["C:\\Windows\\System32\\bcdedit.exe", "/enum", "all"]);
        assert_eq!(enum_out.exit_code, 0);
        assert!(enum_out.stdout.contains("{bootmgr}"));
        assert!(enum_out.stdout.contains("{current}"));

        let created = cli.exec(&["bcdedit", "/create", "/d", "Debug OS", "/application", "osloader"]);
        assert_eq!(created.exit_code, 0);
        let guid = created
            .stdout
            .split_whitespace()
            .find(|w| w.starts_with('{') && w.ends_with('}'))
            .unwrap()
            .to_string();

        assert_eq!(cli.exec(&["bcdedit", "/set", &guid, "debug", "on"]).exit_code, 0);
        assert_eq!(cli.exec(&["bcdedit", "/default", &guid]).exit_code, 0);
        assert_eq!(cli.exec(&["bcdedit", "/timeout", "10"]).exit_code, 0);

        let copied = cli.exec(&["bcdedit", "/copy", &guid, "/d", "Debug Copy"]);
        assert_eq!(copied.exit_code, 0);
        let copy_guid = copied
            .stdout
            .split_whitespace()
            .find(|w| w.starts_with('{'))
            .unwrap()
            .trim_end_matches('.')
            .to_string();

        let check = cli.exec(&["bcdedit", "/enum", "{bootmgr}"]);
        assert!(check.stdout.contains(&guid));
        assert!(check.stdout.contains("10"));

        assert_eq!(cli.exec(&["bcdedit", "/delete", &copy_guid]).exit_code, 0);
        assert!(cli.state.bcd.find(&copy_guid).is_none());
    }

    #[test]
    fn test_sfc_shutdown_and_powercfg() {
        let mut cli = SystemCliDispatcher::new();
        assert_eq!(cli.exec(&["sfc.exe", "/verifyonly"]).exit_code, 0);

        // Corrupt a protected system file and verify detection + repair.
        cli.state
            .vfs
            .write_file("C:\\Windows\\System32\\ntdll.dll", b"CORRUPT".to_vec())
            .unwrap();
        let verify = cli.exec(&["sfc", "/verifyonly"]);
        assert_eq!(verify.exit_code, 1);
        assert!(verify.stdout.contains("found integrity violations"));

        let repair = cli.exec(&["sfc", "/scannow"]);
        assert_eq!(repair.exit_code, 0);
        assert!(repair.stdout.contains("successfully repaired them"));
        assert_eq!(cli.exec(&["sfc", "/verifyonly"]).exit_code, 0);

        // Shutdown schedule and abort.
        assert_eq!(cli.exec(&["shutdown", "/a"]).exit_code, 1116);
        let sched = cli.exec(&["shutdown.exe", "/r", "/t", "60", "/f", "/c", "Patch reboot"]);
        assert_eq!(sched.exit_code, 0);
        assert!(cli.state.shutdown.pending.is_some());
        assert_eq!(cli.exec(&["shutdown", "/a"]).exit_code, 0);
        assert!(cli.state.shutdown.pending.is_none());

        // Powercfg schemes and hibernate toggle.
        let list = cli.exec(&["powercfg.exe", "/list"]);
        assert_eq!(list.exit_code, 0);
        assert!(list.stdout.contains("Balanced"));
        assert_eq!(cli.exec(&["powercfg", "/setactive", "SCHEME_MIN"]).exit_code, 0);
        let query = cli.exec(&["powercfg", "/query"]);
        assert!(query.stdout.contains("High performance"));
        assert_eq!(cli.exec(&["powercfg", "/hibernate", "off"]).exit_code, 0);
        assert_eq!(cli.exec(&["shutdown", "/h"]).exit_code, 1);
    }

    #[test]
    fn test_net_and_netsh_administration() {
        let mut cli = SystemCliDispatcher::new();

        assert_eq!(cli.exec(&["net.exe", "user", "alice", "S3cr3t!", "/add"]).exit_code, 0);
        assert_eq!(
            cli.exec(&["net", "localgroup", "Administrators", "alice", "/add"])
                .exit_code,
            0
        );
        let uinfo = cli.exec(&["net", "user", "alice"]);
        assert_eq!(uinfo.exit_code, 0);
        assert!(uinfo.stdout.contains("*Administrators"));

        // Services: start stopped service, stop running service.
        let start_res = cli.exec(&["net", "start", "wuauserv"]);
        assert_eq!(start_res.exit_code, 0);
        assert!(start_res.stdout.contains("started successfully"));
        let stop_res = cli.exec(&["net", "stop", "Spooler"]);
        assert_eq!(stop_res.exit_code, 0);
        assert!(stop_res.stdout.contains("stopped successfully"));

        // Shares & mapped drives.
        assert_eq!(cli.exec(&["net", "share", "Tools=C:\\Tools"]).exit_code, 0);
        assert!(cli.exec(&["net", "share"]).stdout.contains("Tools"));
        assert_eq!(cli.exec(&["net", "use", "Z:", "\\\\SERVER\\Tools"]).exit_code, 0);
        assert!(cli.exec(&["net", "use"]).stdout.contains("Z:"));
        assert!(cli.exec(&["net", "view"]).stdout.contains("VIBEBOX-PC"));

        // Netsh interface, firewall, winsock.
        assert_eq!(
            cli.exec(&[
                "netsh.exe",
                "interface",
                "ip",
                "set",
                "address",
                "name=\"Ethernet\"",
                "static",
                "192.168.10.25",
                "255.255.255.0",
                "192.168.10.1",
            ])
            .exit_code,
            0
        );
        let cfg = cli.exec(&["netsh", "interface", "ip", "show", "config"]);
        assert!(cfg.stdout.contains("192.168.10.25"));
        assert!(cfg.stdout.contains("DHCP enabled:                         No"));
        assert!(
            cli.exec(&["netsh", "advfirewall", "show", "allprofiles"])
                .stdout
                .contains("Domain Profile")
        );
        assert_eq!(cli.exec(&["netsh", "winsock", "reset"]).exit_code, 0);
        assert_eq!(cli.state.netsh.winsock_resets, 1);
    }

    #[test]
    fn test_robocopy_mir_dry_run_exclusions_and_exit_codes() {
        let mut cli = SystemCliDispatcher::new();
        cli.state.vfs.write_file("C:\\Src\\a.txt", b"hello".to_vec()).unwrap();
        cli.state.vfs.write_file("C:\\Src\\skip.tmp", b"temp".to_vec()).unwrap();
        cli.state.vfs.write_file("C:\\Src\\sub\\b.txt", b"world".to_vec()).unwrap();
        cli.state.vfs.write_file("C:\\Src\\ign\\c.txt", b"ignored".to_vec()).unwrap();
        cli.state.vfs.write_file("C:\\Dst\\extra.old", b"stale".to_vec()).unwrap();

        // Missing source -> exit code 16.
        assert_eq!(cli.exec(&["robocopy", "C:\\NoSuchDir", "C:\\Dst"]).exit_code, 16);

        // /L dry-run should report files + extras (1 | 2 = 3) without mutating Dst.
        let dry = cli.exec(&[
            "robocopy.exe",
            "C:\\Src",
            "C:\\Dst",
            "/MIR",
            "/L",
            "/XF",
            "*.tmp",
            "/XD",
            "ign",
        ]);
        assert_eq!(dry.exit_code, 3);
        assert!(!cli.state.vfs.exists("C:\\Dst\\a.txt"));
        assert!(cli.state.vfs.exists("C:\\Dst\\extra.old"));

        // Real /MIR run: copies a.txt & sub\b.txt, purges extra.old -> exit code 3 (1 | 2).
        let mir = cli.exec(&[
            "robocopy",
            "C:\\Src",
            "C:\\Dst",
            "/MIR",
            "/XF",
            "*.tmp",
            "/XD",
            "ign",
        ]);
        assert_eq!(mir.exit_code, 3);
        assert_eq!(cli.state.vfs.read_file_bytes("C:\\Dst\\a.txt"), Some(&b"hello"[..]));
        assert_eq!(cli.state.vfs.read_file_bytes("C:\\Dst\\sub\\b.txt"), Some(&b"world"[..]));
        assert!(!cli.state.vfs.exists("C:\\Dst\\skip.tmp"));
        assert!(!cli.state.vfs.exists("C:\\Dst\\ign\\c.txt"));
        assert!(!cli.state.vfs.exists("C:\\Dst\\extra.old"));

        // Second identical /MIR run -> exit code 0 (nothing to copy, no extras).
        let noop = cli.exec(&[
            "robocopy",
            "C:\\Src",
            "C:\\Dst",
            "/MIR",
            "/XF",
            "*.tmp",
            "/XD",
            "ign",
        ]);
        assert_eq!(noop.exit_code, 0);
    }

    #[test]
    fn test_fc_binary_and_line_diff_and_sort() {
        let mut cli = SystemCliDispatcher::new();
        cli.state.vfs.write_file("C:\\f1.bin", vec![0x01, 0x02, 0x03]).unwrap();
        cli.state.vfs.write_file("C:\\f2.bin", vec![0x01, 0xFF, 0x03]).unwrap();

        let bin_diff = cli.exec(&["fc.exe", "/B", "C:\\f1.bin", "C:\\f2.bin"]);
        assert_eq!(bin_diff.exit_code, 1);
        assert!(bin_diff.stdout.contains("00000001: 02 FF"));

        cli.state.vfs.write_file("C:\\t1.txt", b"Alpha\nBeta\nGamma\n".to_vec()).unwrap();
        cli.state.vfs.write_file("C:\\t2.txt", b"alpha\nBETA\ngamma\n".to_vec()).unwrap();

        assert_eq!(cli.exec(&["fc", "/L", "C:\\t1.txt", "C:\\t2.txt"]).exit_code, 1);
        assert_eq!(cli.exec(&["fc", "/L", "/C", "C:\\t1.txt", "C:\\t2.txt"]).exit_code, 0);

        // Sort with /R and /+N.
        let sorted = cli.exec_with_stdin(&["sort.exe", "/R"], Some("banana\napple\ncherry\n"));
        assert_eq!(sorted.exit_code, 0);
        assert_eq!(sorted.stdout, "cherry\nbanana\napple\n");

        let by_col = cli.exec_with_stdin(&["sort", "/+4"], Some("01_z\n02_a\n03_m\n"));
        assert_eq!(by_col.exit_code, 0);
        assert_eq!(by_col.stdout, "02_a\n03_m\n01_z\n");
    }

    #[test]
    fn test_certutil_hashes_and_base64_roundtrip() {
        let mut cli = SystemCliDispatcher::new();
        cli.state.vfs.write_file("C:\\msg.txt", b"abc".to_vec()).unwrap();

        // Standard NIST / RFC test vectors for "abc":
        let md5 = cli.exec(&["certutil.exe", "-hashfile", "C:\\msg.txt", "MD5"]);
        assert_eq!(md5.exit_code, 0);
        assert!(md5.stdout.contains("900150983cd24fb0d6963f7d28e17f72"));

        let sha1 = cli.exec(&["certutil", "-hashfile", "C:\\msg.txt", "SHA1"]);
        assert_eq!(sha1.exit_code, 0);
        assert!(sha1.stdout.contains("a9993e364706816aba3e25717850c26c9cd0d89d"));

        let sha256 = cli.exec(&["certutil", "-hashfile", "C:\\msg.txt", "SHA256"]);
        assert_eq!(sha256.exit_code, 0);
        assert!(
            sha256
                .stdout
                .contains("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );

        // Base64 -encode / -decode roundtrip.
        let payload = b"vibeOS certificate payload 0123456789\x00\xFF".to_vec();
        cli.state.vfs.write_file("C:\\raw.bin", payload.clone()).unwrap();
        assert_eq!(
            cli.exec(&["certutil", "-encode", "C:\\raw.bin", "C:\\raw.b64"])
                .exit_code,
            0
        );
        let pem = cli.state.vfs.read_file_text("C:\\raw.b64").unwrap();
        assert!(pem.contains("-----BEGIN CERTIFICATE-----"));
        assert!(pem.contains("-----END CERTIFICATE-----"));

        assert_eq!(
            cli.exec(&["certutil", "-decode", "C:\\raw.b64", "C:\\out.bin"])
                .exit_code,
            0
        );
        assert_eq!(cli.state.vfs.read_file_bytes("C:\\out.bin"), Some(payload.as_slice()));
    }

    #[test]
    fn test_attrib_tree_and_icacls() {
        let mut cli = SystemCliDispatcher::new();
        cli.state.vfs.write_file("C:\\Proj\\alpha.txt", b"a".to_vec()).unwrap();
        cli.state.vfs.write_file("C:\\Proj\\sub\\beta.txt", b"b".to_vec()).unwrap();

        // Attrib +/-R +H +S -A /S.
        assert_eq!(
            cli.exec(&["attrib.exe", "+R", "+H", "+S", "-A", "C:\\Proj\\*.txt", "/S"])
                .exit_code,
            0
        );
        let attrs = cli.state.vfs.get_attrs("C:\\Proj\\sub\\beta.txt").unwrap();
        assert!(attrs.read_only && attrs.hidden && attrs.system && !attrs.archive);
        let shown = cli.exec(&["attrib", "C:\\Proj\\alpha.txt"]);
        assert!(shown.stdout.contains("SHR"));

        // Tree /F /A.
        let tree_ascii = cli.exec(&["tree.com", "C:\\Proj", "/F", "/A"]);
        assert_eq!(tree_ascii.exit_code, 0);
        assert!(tree_ascii.stdout.contains("\\---sub"));
        assert!(tree_ascii.stdout.contains("alpha.txt"));
        assert!(tree_ascii.stdout.contains("beta.txt"));

        // Icacls /grant, /deny, /remove, /inheritance:r.
        assert_eq!(
            cli.exec(&["icacls.exe", "C:\\Proj\\alpha.txt", "/grant", "Alice:F"])
                .exit_code,
            0
        );
        assert_eq!(
            cli.exec(&["icacls", "C:\\Proj\\alpha.txt", "/deny", "Guest:W"])
                .exit_code,
            0
        );
        assert_eq!(
            cli.exec(&["icacls", "C:\\Proj\\alpha.txt", "/inheritance:r"])
                .exit_code,
            0
        );
        let acl_view = cli.exec(&["icacls", "C:\\Proj\\alpha.txt"]);
        assert!(acl_view.stdout.contains("Alice:(F)"));
        assert!(acl_view.stdout.contains("Guest:(DENY)(W)"));
        assert!(!acl_view.stdout.contains("NT AUTHORITY\\SYSTEM"));

        assert_eq!(
            cli.exec(&["icacls", "C:\\Proj\\alpha.txt", "/remove", "Guest"])
                .exit_code,
            0
        );
        assert!(!cli.exec(&["icacls", "C:\\Proj\\alpha.txt"]).stdout.contains("Guest"));
    }

    #[test]
    fn test_gpupdate_w32tm_and_dispatcher_unknown() {
        let mut cli = SystemCliDispatcher::new();
        let gp = cli.exec(&["gpupdate.exe", "/force"]);
        assert_eq!(gp.exit_code, 0);
        assert!(gp.stdout.contains("Computer Policy update has completed successfully."));
        assert!(gp.stdout.contains("User Policy update has completed successfully."));
        assert!(cli.state.gp.last_force);

        let tm = cli.exec(&["w32tm.exe", "/query", "/status"]);
        assert_eq!(tm.exit_code, 0);
        assert!(tm.stdout.contains("Stratum: 3"));
        assert!(tm.stdout.contains("time.windows.com"));

        assert_eq!(cli.exec(&["w32tm", "/resync"]).exit_code, 0);
        assert_eq!(cli.state.w32tm.resync_count, 1);

        let unknown = cli.exec(&["nonexistent.exe"]);
        assert_eq!(unknown.exit_code, 9009);
    }
}
