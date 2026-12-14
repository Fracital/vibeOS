//! Classic Win32 utility, security UI, branding, DRM, mail, wireless, and
//! Borland VCL 6 runtime compatibility DLLs for `vibe-win`.
//!
//! Covers:
//! - `winbrand.dll`: Windows branding string formatting (`BrandingFormatString`).
//! - `cmdext.dll`: Windows 10/11 `cmd.exe` extension helpers (`ext-ms-win-cmd-util`).
//! - `authz.dll`: Authorization framework resource manager and access checks.
//! - `aclui.dll`: Security descriptor editor UI (`CreateSecurityPage`, `EditSecurity`).
//! - `getuname.dll`: Unicode character name lookup (`GetUName`) for `charmap.exe`.
//! - `utildll.dll`: Terminal Services and Task Manager SID/time helpers.
//! - `clb.dll`: Column List Box custom control used by `regedt32.exe`.
//! - `ulib.dll`: NT file utility C++ support classes (`DSTRING`/`WSTRING`/`ARRAY`).
//! - `infoadmn.dll`: IIS / Personal Web Server administration info API.
//! - `msdrm.dll`: Active Directory Rights Management Services client API.
//! - `msoert2.dll`: Outlook Express / Windows Mail runtime helpers.
//! - `pnui3240.dll`: RealPlayer 4.0 UI runtime shim.
//! - `wlanutil.dll`: Wireless LAN SSID and signal formatting helpers.
//! - `rtl60.bpl`, `vcl60.bpl`, `vclx60.bpl`: Borland Delphi/C++Builder 6 package shims.

#![forbid(unsafe_code)]

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

pub const COVERED_DLLS: &[&str] = &[
    "winbrand.dll",
    "cmdext.dll",
    "authz.dll",
    "aclui.dll",
    "getuname.dll",
    "utildll.dll",
    "clb.dll",
    "ulib.dll",
    "infoadmn.dll",
    "msdrm.dll",
    "msoert2.dll",
    "pnui3240.dll",
    "wlanutil.dll",
    "rtl60.bpl",
    "vcl60.bpl",
    "vclx60.bpl",
];

// ---------------------------------------------------------------------------
// winbrand.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct WinBrandHost {
    pub windows_long: String,
    pub windows_short: String,
    pub windows_generic: String,
    pub company_name: String,
    pub copyright: String,
}

impl Default for WinBrandHost {
    fn default() -> Self {
        Self::new("Windows 11 Pro", "Windows 11")
    }
}

impl WinBrandHost {
    pub fn new(windows_long: &str, windows_short: &str) -> Self {
        Self {
            windows_long: windows_long.to_string(),
            windows_short: windows_short.to_string(),
            windows_generic: "Windows".to_string(),
            company_name: "Microsoft Corporation".to_string(),
            copyright: "Copyright (c) Microsoft Corporation. All rights reserved.".to_string(),
        }
    }

    /// Expands `%WINDOWS_LONG%`, `%WINDOWS_SHORT%`, `%WINDOWS_GENERIC%`,
    /// `%MICROSOFT_COMPANYNAME%`, and `%WINDOWS_COPYRIGHT%` tokens.
    pub fn branding_format_string(&self, template: &str) -> String {
        template
            .replace("%WINDOWS_LONG%", &self.windows_long)
            .replace("%WINDOWS_SHORT%", &self.windows_short)
            .replace("%WINDOWS_GENERIC%", &self.windows_generic)
            .replace("%MICROSOFT_COMPANYNAME%", &self.company_name)
            .replace("%WINDOWS_COPYRIGHT%", &self.copyright)
    }

    pub fn branding_load_string(&self, resource_id: u32) -> String {
        match resource_id {
            100 => self.windows_long.clone(),
            101 => self.windows_short.clone(),
            102 => self.company_name.clone(),
            _ => self.windows_generic.clone(),
        }
    }
}

// ---------------------------------------------------------------------------
// cmdext.dll (ext-ms-win-cmd-util-l1-1-0.dll host)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct CmdExtHost {
    pub process_image_paths: BTreeMap<u32, String>,
    pub streams: BTreeMap<String, Vec<String>>,
    pub shell_execute_log: Vec<(String, String)>,
}

impl CmdExtHost {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn query_full_process_image_name_ext(&self, pid: u32) -> Option<&str> {
        self.process_image_paths.get(&pid).map(String::as_str)
    }

    pub fn find_streams_ext(&self, path: &str) -> Vec<String> {
        self.streams.get(path).cloned().unwrap_or_default()
    }

    pub fn shell_execute_worker(&mut self, verb: &str, target: &str) -> u32 {
        self.shell_execute_log
            .push((verb.to_string(), target.to_string()));
        // HINSTANCE > 32 indicates ShellExecute success.
        42
    }
}

// ---------------------------------------------------------------------------
// authz.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthzContext {
    pub handle: u32,
    pub user_sid: String,
    pub group_sids: Vec<String>,
    pub privileges: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthzAccessReply {
    pub granted_access_mask: u32,
    pub error_code: u32,
}

#[derive(Debug, Clone, Default)]
pub struct AuthzResourceManager {
    next_handle: u32,
    managers: BTreeMap<u32, String>,
    contexts: BTreeMap<u32, AuthzContext>,
}

impl AuthzResourceManager {
    pub fn new() -> Self {
        Self {
            next_handle: 0x1000,
            managers: BTreeMap::new(),
            contexts: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        h
    }

    pub fn initialize_resource_manager(&mut self, name: &str) -> u32 {
        let handle = self.alloc_handle();
        self.managers.insert(handle, name.to_string());
        handle
    }

    pub fn free_resource_manager(&mut self, handle: u32) -> bool {
        self.managers.remove(&handle).is_some()
    }

    pub fn initialize_context_from_sid(&mut self, rm_handle: u32, sid: &str) -> Option<u32> {
        if !self.managers.contains_key(&rm_handle) {
            return None;
        }
        let handle = self.alloc_handle();
        let is_admin = sid == "S-1-5-18" || sid.ends_with("-500") || sid.ends_with("-544");
        let mut groups = Vec::new();
        groups.push("S-1-1-0".to_string());
        if is_admin {
            groups.push("S-1-5-32-544".to_string());
        }
        self.contexts.insert(
            handle,
            AuthzContext {
                handle,
                user_sid: sid.to_string(),
                group_sids: groups,
                privileges: Vec::new(),
            },
        );
        Some(handle)
    }

    pub fn add_sids_to_context(&mut self, ctx_handle: u32, extra_sids: &[&str]) -> bool {
        let Some(ctx) = self.contexts.get_mut(&ctx_handle) else {
            return false;
        };
        for sid in extra_sids {
            if !ctx.group_sids.iter().any(|g| g == sid) {
                ctx.group_sids.push((*sid).to_string());
            }
        }
        true
    }

    pub fn access_check(&self, ctx_handle: u32, desired_access: u32) -> AuthzAccessReply {
        let Some(ctx) = self.contexts.get(&ctx_handle) else {
            return AuthzAccessReply {
                granted_access_mask: 0,
                error_code: 6, // ERROR_INVALID_HANDLE
            };
        };
        let is_privileged = ctx.user_sid == "S-1-5-18"
            || ctx.group_sids.iter().any(|s| s == "S-1-5-32-544");
        let granted = if is_privileged {
            desired_access
        } else {
            desired_access & 0x001F_FFFF
        };
        AuthzAccessReply {
            granted_access_mask: granted,
            error_code: 0,
        }
    }

    pub fn get_context(&self, ctx_handle: u32) -> Option<&AuthzContext> {
        self.contexts.get(&ctx_handle)
    }

    pub fn free_context(&mut self, ctx_handle: u32) -> bool {
        self.contexts.remove(&ctx_handle).is_some()
    }
}

// ---------------------------------------------------------------------------
// aclui.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityPageDescriptor {
    pub page_handle: u32,
    pub object_name: String,
    pub server_name: Option<String>,
    pub advanced: bool,
}

#[derive(Debug, Clone, Default)]
pub struct AclUiHost {
    next_page: u32,
    pages: Vec<SecurityPageDescriptor>,
}

impl AclUiHost {
    pub fn new() -> Self {
        Self {
            next_page: 0x2000,
            pages: Vec::new(),
        }
    }

    pub fn create_security_page(&mut self, object_name: &str, server_name: Option<&str>) -> u32 {
        let handle = self.next_page;
        self.next_page = self.next_page.wrapping_add(1);
        self.pages.push(SecurityPageDescriptor {
            page_handle: handle,
            object_name: object_name.to_string(),
            server_name: server_name.map(ToString::to_string),
            advanced: false,
        });
        handle
    }

    pub fn edit_security(&mut self, object_name: &str, advanced: bool) -> bool {
        let handle = self.create_security_page(object_name, None);
        if let Some(last) = self.pages.iter_mut().find(|p| p.page_handle == handle) {
            last.advanced = advanced;
        }
        true
    }

    pub fn created_pages(&self) -> &[SecurityPageDescriptor] {
        &self.pages
    }
}

// ---------------------------------------------------------------------------
// getuname.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct GetUNameHost;

impl GetUNameHost {
    pub fn new() -> Self {
        Self
    }

    /// Returns the Unicode character name for a BMP code point (`GetUName`).
    pub fn get_uname(&self, code_point: u16) -> String {
        match code_point {
            0x0000 => "NULL".to_string(),
            0x0009 => "CHARACTER TABULATION".to_string(),
            0x000A => "LINE FEED (LF)".to_string(),
            0x000D => "CARRIAGE RETURN (CR)".to_string(),
            0x0020 => "SPACE".to_string(),
            0x0021 => "EXCLAMATION MARK".to_string(),
            0x0022 => "QUOTATION MARK".to_string(),
            0x0023 => "NUMBER SIGN".to_string(),
            0x0024 => "DOLLAR SIGN".to_string(),
            0x0025 => "PERCENT SIGN".to_string(),
            0x0026 => "AMPERSAND".to_string(),
            0x0027 => "APOSTROPHE".to_string(),
            0x0028 => "LEFT PARENTHESIS".to_string(),
            0x0029 => "RIGHT PARENTHESIS".to_string(),
            0x002A => "ASTERISK".to_string(),
            0x002B => "PLUS SIGN".to_string(),
            0x002C => "COMMA".to_string(),
            0x002D => "HYPHEN-MINUS".to_string(),
            0x002E => "FULL STOP".to_string(),
            0x002F => "SOLIDUS".to_string(),
            0x0030..=0x0039 => {
                let names = [
                    "ZERO", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE",
                ];
                format!("DIGIT {}", names[(code_point - 0x0030) as usize])
            }
            0x0041..=0x005A => format!("LATIN CAPITAL LETTER {}", (code_point as u8) as char),
            0x0061..=0x007A => format!(
                "LATIN SMALL LETTER {}",
                ((code_point as u8).to_ascii_uppercase()) as char
            ),
            0x00A0 => "NO-BREAK SPACE".to_string(),
            0x00A9 => "COPYRIGHT SIGN".to_string(),
            0x00AE => "REGISTERED SIGN".to_string(),
            0x00B0 => "DEGREE SIGN".to_string(),
            0x00B1 => "PLUS-MINUS SIGN".to_string(),
            0x00D7 => "MULTIPLICATION SIGN".to_string(),
            0x00F7 => "DIVISION SIGN".to_string(),
            0x20AC => "EURO SIGN".to_string(),
            0x2122 => "TRADE MARK SIGN".to_string(),
            0x2500..=0x257F => format!("BOX DRAWINGS U+{code_point:04X}"),
            0x4E00..=0x9FFF => format!("CJK UNIFIED IDEOGRAPH-{code_point:04X}"),
            _ => format!("UNICODE CHARACTER U+{code_point:04X}"),
        }
    }
}

// ---------------------------------------------------------------------------
// utildll.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct UtilDllHost {
    sid_user_cache: BTreeMap<String, String>,
    process_sids: BTreeMap<u32, String>,
}

impl Default for UtilDllHost {
    fn default() -> Self {
        Self::new()
    }
}

impl UtilDllHost {
    pub fn new() -> Self {
        let mut sid_user_cache = BTreeMap::new();
        sid_user_cache.insert("S-1-5-18".to_string(), "SYSTEM".to_string());
        sid_user_cache.insert("S-1-5-19".to_string(), "LOCAL SERVICE".to_string());
        sid_user_cache.insert("S-1-5-20".to_string(), "NETWORK SERVICE".to_string());
        sid_user_cache.insert(
            "S-1-5-21-1000-1001".to_string(),
            "Administrator".to_string(),
        );
        Self {
            sid_user_cache,
            process_sids: BTreeMap::new(),
        }
    }

    pub fn register_process_sid(&mut self, pid: u32, sid: &str) {
        self.process_sids.insert(pid, sid.to_string());
    }

    pub fn winstation_get_process_sid(&self, pid: u32) -> &str {
        self.process_sids
            .get(&pid)
            .map(String::as_str)
            .unwrap_or("S-1-5-18")
    }

    pub fn cached_get_user_from_sid(&self, sid: &str) -> &str {
        self.sid_user_cache
            .get(sid)
            .map(String::as_str)
            .unwrap_or("Unknown")
    }

    pub fn get_unknown_string(&self) -> &'static str {
        "Unknown"
    }

    pub fn elapsed_time_string(&self, total_seconds: u64) -> String {
        let hours = total_seconds / 3600;
        let minutes = (total_seconds % 3600) / 60;
        let seconds = total_seconds % 60;
        format!("{hours:02}:{minutes:02}:{seconds:02}")
    }
}

// ---------------------------------------------------------------------------
// clb.dll (Column List Box control)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClbRow {
    pub columns: Vec<String>,
    pub item_data: usize,
}

#[derive(Debug, Clone, Default)]
pub struct ClbHost {
    pub column_widths: Vec<u32>,
    pub rows: Vec<ClbRow>,
}

impl ClbHost {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clb_set_column_widths(&mut self, widths: &[u32]) {
        self.column_widths = widths.to_vec();
    }

    pub fn clb_add_data(&mut self, columns: Vec<String>, item_data: usize) -> usize {
        let idx = self.rows.len();
        self.rows.push(ClbRow { columns, item_data });
        idx
    }

    pub fn custom_control_class_name() -> &'static str {
        "ColumnListBox"
    }
}

// ---------------------------------------------------------------------------
// ulib.dll (NT utility library)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct UlibHost {
    pub fs_types: BTreeMap<String, String>,
}

impl UlibHost {
    pub fn new() -> Self {
        let mut fs_types = BTreeMap::new();
        fs_types.insert("C:".to_string(), "NTFS".to_string());
        Self { fs_types }
    }

    pub fn format_wstring_utf16(input: &str) -> Vec<u16> {
        let mut out: Vec<u16> = input.encode_utf16().collect();
        out.push(0);
        out
    }

    pub fn query_filesystem_type(&self, drive: &str) -> &str {
        self.fs_types
            .get(&drive.to_ascii_uppercase())
            .map(String::as_str)
            .unwrap_or("NTFS")
    }
}

// ---------------------------------------------------------------------------
// infoadmn.dll (IIS / Personal Web Server admin)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InetAdminInfo {
    pub major_version: u32,
    pub minor_version: u32,
    pub max_connections: u32,
    pub server_comment: String,
    pub capabilities_flags: u32,
}

impl Default for InetAdminInfo {
    fn default() -> Self {
        Self {
            major_version: 4,
            minor_version: 0,
            max_connections: 100,
            server_comment: "vibeOS Personal Web Server".to_string(),
            capabilities_flags: 0x0000_0007,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct InfoAdmnHost {
    pub info: InetAdminInfo,
}

impl InfoAdmnHost {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn inet_info_get_version(&self) -> (u32, u32) {
        (self.info.major_version, self.info.minor_version)
    }

    pub fn inet_info_get_admin_information(&self) -> &InetAdminInfo {
        &self.info
    }

    pub fn inet_info_set_admin_information(&mut self, info: InetAdminInfo) -> u32 {
        self.info = info;
        0 // NO_ERROR
    }
}

// ---------------------------------------------------------------------------
// msdrm.dll (AD RMS client)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct MsDrmHost {
    next_handle: u32,
    env_handles: Vec<u32>,
    session_handles: Vec<u32>,
    activated: bool,
}

impl MsDrmHost {
    pub fn new() -> Self {
        Self {
            next_handle: 0x3000,
            env_handles: Vec::new(),
            session_handles: Vec::new(),
            activated: false,
        }
    }

    pub fn drm_init_environment(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1);
        self.env_handles.push(h);
        h
    }

    pub fn drm_close_environment_handle(&mut self, handle: u32) -> i32 {
        if let Some(pos) = self.env_handles.iter().position(|&h| h == handle) {
            self.env_handles.remove(pos);
            0 // S_OK
        } else {
            -2147024890 // E_HANDLE
        }
    }

    pub fn drm_create_client_session(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1);
        self.session_handles.push(h);
        h
    }

    pub fn drm_close_handle(&mut self, handle: u32) -> i32 {
        if let Some(pos) = self.session_handles.iter().position(|&h| h == handle) {
            self.session_handles.remove(pos);
            0
        } else {
            self.drm_close_environment_handle(handle)
        }
    }

    pub fn drm_is_activated(&self) -> bool {
        self.activated
    }

    pub fn drm_get_client_version(&self) -> (u32, u32, u32, u32) {
        (6, 1, 7601, 17514)
    }
}

// ---------------------------------------------------------------------------
// msoert2.dll (Outlook Express / Windows Mail runtime)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct Msoert2Host {
    next_msg_seq: u64,
    alloc_count: usize,
}

impl Msoert2Host {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn crypt_alloc_func(&mut self, size: usize) -> Vec<u8> {
        self.alloc_count += 1;
        alloc::vec![0u8; size]
    }

    pub fn generate_unique_message_id(&mut self, domain: &str) -> String {
        self.next_msg_seq += 1;
        format!("<vibeos-mail-{:08x}@{domain}>", self.next_msg_seq)
    }

    pub fn f_is_html_file(path: &str) -> bool {
        let lower = path.to_ascii_lowercase();
        lower.ends_with(".htm") || lower.ends_with(".html") || lower.ends_with(".mht")
    }
}

// ---------------------------------------------------------------------------
// pnui3240.dll (RealPlayer 4.0 UI runtime)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct Pnui3240Host {
    pub initialized: bool,
    pub main_hwnd: u32,
}

impl Pnui3240Host {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pnui_init(&mut self) -> i32 {
        self.initialized = true;
        0
    }

    pub fn pnui_shutdown(&mut self) {
        self.initialized = false;
        self.main_hwnd = 0;
    }

    pub fn pnui_create_main_window(&mut self) -> u32 {
        if self.main_hwnd == 0 {
            self.main_hwnd = 0x4040;
        }
        self.main_hwnd
    }

    pub fn pnui_get_version(&self) -> (u16, u16, u16, u16) {
        (4, 0, 0, 128)
    }
}

// ---------------------------------------------------------------------------
// wlanutil.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct WlanUtilHost;

impl WlanUtilHost {
    pub fn new() -> Self {
        Self
    }

    /// Converts an ASCII/UTF-8 string to an IEEE 802.11 SSID (max 32 bytes).
    pub fn wlan_string_to_ssid(&self, name: &str) -> Option<Vec<u8>> {
        let bytes = name.as_bytes();
        if bytes.is_empty() || bytes.len() > 32 {
            return None;
        }
        Some(bytes.to_vec())
    }

    pub fn wlan_ssid_to_display_name(&self, ssid: &[u8]) -> String {
        String::from_utf8_lossy(ssid).into_owned()
    }

    pub fn wlan_format_signal_quality(&self, quality_pct: u32) -> u8 {
        match quality_pct.min(100) {
            0..=19 => 1,
            20..=39 => 2,
            40..=59 => 3,
            60..=79 => 4,
            _ => 5,
        }
    }
}

// ---------------------------------------------------------------------------
// rtl60.bpl / vcl60.bpl / vclx60.bpl (Borland Delphi/C++Builder 6 packages)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct BorlandVcl6Runtime {
    pub loaded_packages: Vec<String>,
    pub registered_classes: Vec<String>,
    pub app_initialized: bool,
}

impl BorlandVcl6Runtime {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load_package(&mut self, package_name: &str) -> bool {
        let norm = package_name.to_ascii_lowercase();
        if matches!(norm.as_str(), "rtl60.bpl" | "vcl60.bpl" | "vclx60.bpl") {
            if !self.loaded_packages.iter().any(|p| p == &norm) {
                self.loaded_packages.push(norm);
            }
            return true;
        }
        false
    }

    pub fn register_class(&mut self, class_name: &str) {
        if !self.registered_classes.iter().any(|c| c == class_name) {
            self.registered_classes.push(class_name.to_string());
        }
    }

    pub fn find_class(&self, class_name: &str) -> bool {
        self.registered_classes.iter().any(|c| c == class_name)
    }

    pub fn init_vcl_application(&mut self) {
        self.load_package("rtl60.bpl");
        self.load_package("vcl60.bpl");
        self.load_package("vclx60.bpl");
        self.app_initialized = true;
    }
}

// ---------------------------------------------------------------------------
// Unified Suite
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct CompatWin32DllSuite {
    pub winbrand: WinBrandHost,
    pub cmdext: CmdExtHost,
    pub authz: AuthzResourceManager,
    pub aclui: AclUiHost,
    pub getuname: GetUNameHost,
    pub utildll: UtilDllHost,
    pub clb: ClbHost,
    pub ulib: UlibHost,
    pub infoadmn: InfoAdmnHost,
    pub msdrm: MsDrmHost,
    pub msoert2: Msoert2Host,
    pub pnui3240: Pnui3240Host,
    pub wlanutil: WlanUtilHost,
    pub borland_vcl6: BorlandVcl6Runtime,
}

impl CompatWin32DllSuite {
    pub fn new() -> Self {
        Self {
            winbrand: WinBrandHost::default(),
            cmdext: CmdExtHost::new(),
            authz: AuthzResourceManager::new(),
            aclui: AclUiHost::new(),
            getuname: GetUNameHost::new(),
            utildll: UtilDllHost::new(),
            clb: ClbHost::new(),
            ulib: UlibHost::new(),
            infoadmn: InfoAdmnHost::new(),
            msdrm: MsDrmHost::new(),
            msoert2: Msoert2Host::new(),
            pnui3240: Pnui3240Host::new(),
            wlanutil: WlanUtilHost::new(),
            borland_vcl6: BorlandVcl6Runtime::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        COVERED_DLLS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winbrand_and_cmdext_work() {
        let brand = WinBrandHost::new("Windows 11 Pro", "Windows 11");
        assert_eq!(
            brand.branding_format_string("%WINDOWS_LONG% (%MICROSOFT_COMPANYNAME%)"),
            "Windows 11 Pro (Microsoft Corporation)"
        );
        assert_eq!(brand.branding_load_string(101), "Windows 11");

        let mut cmdext = CmdExtHost::new();
        cmdext
            .process_image_paths
            .insert(42, "C:\\Windows\\System32\\cmd.exe".to_string());
        assert_eq!(
            cmdext.query_full_process_image_name_ext(42),
            Some("C:\\Windows\\System32\\cmd.exe")
        );
        assert_eq!(cmdext.shell_execute_worker("open", "notepad.exe"), 42);
        assert_eq!(cmdext.shell_execute_log.len(), 1);
    }

    #[test]
    fn authz_and_aclui_access_checks() {
        let mut authz = AuthzResourceManager::new();
        let rm = authz.initialize_resource_manager("RegEdit");
        let admin_ctx = authz
            .initialize_context_from_sid(rm, "S-1-5-18")
            .expect("admin context");
        let reply = authz.access_check(admin_ctx, 0xF003_FFFF);
        assert_eq!(reply.error_code, 0);
        assert_eq!(reply.granted_access_mask, 0xF003_FFFF);

        assert!(authz.add_sids_to_context(admin_ctx, &["S-1-5-32-545"]));
        assert!(authz.free_context(admin_ctx));
        assert!(authz.free_resource_manager(rm));

        let mut aclui = AclUiHost::new();
        assert!(aclui.edit_security("HKEY_LOCAL_MACHINE\\SOFTWARE", true));
        assert_eq!(aclui.created_pages().len(), 1);
        assert!(aclui.created_pages()[0].advanced);
    }

    #[test]
    fn getuname_utildll_clb_and_ulib() {
        let uname = GetUNameHost::new();
        assert_eq!(uname.get_uname(0x0041), "LATIN CAPITAL LETTER A");
        assert_eq!(uname.get_uname(0x0037), "DIGIT SEVEN");
        assert_eq!(uname.get_uname(0x20AC), "EURO SIGN");

        let mut util = UtilDllHost::new();
        util.register_process_sid(100, "S-1-5-21-1000-1001");
        let sid = util.winstation_get_process_sid(100);
        assert_eq!(util.cached_get_user_from_sid(sid), "Administrator");
        assert_eq!(util.elapsed_time_string(3661), "01:01:01");

        let mut clb = ClbHost::new();
        clb.clb_set_column_widths(&[120, 80, 200]);
        let idx = clb.clb_add_data(
            alloc::vec!["Run".to_string(), "REG_SZ".to_string(), "calc.exe".to_string()],
            1,
        );
        assert_eq!(idx, 0);
        assert_eq!(ClbHost::custom_control_class_name(), "ColumnListBox");

        let ulib = UlibHost::new();
        assert_eq!(ulib.query_filesystem_type("c:"), "NTFS");
        assert_eq!(UlibHost::format_wstring_utf16("OK"), alloc::vec![79, 75, 0]);
    }

    #[test]
    fn infoadmn_msdrm_msoert2_pnui3240_wlanutil_and_borland_bpl() {
        let mut infoadmn = InfoAdmnHost::new();
        assert_eq!(infoadmn.inet_info_get_version(), (4, 0));
        assert_eq!(
            infoadmn.inet_info_set_admin_information(InetAdminInfo {
                max_connections: 250,
                ..InetAdminInfo::default()
            }),
            0
        );
        assert_eq!(infoadmn.inet_info_get_admin_information().max_connections, 250);

        let mut drm = MsDrmHost::new();
        let env = drm.drm_init_environment();
        let sess = drm.drm_create_client_session();
        assert!(!drm.drm_is_activated());
        assert_eq!(drm.drm_get_client_version().0, 6);
        assert_eq!(drm.drm_close_handle(sess), 0);
        assert_eq!(drm.drm_close_environment_handle(env), 0);

        let mut mail = Msoert2Host::new();
        assert_eq!(mail.crypt_alloc_func(16).len(), 16);
        assert!(mail
            .generate_unique_message_id("vibeos.local")
            .ends_with("@vibeos.local>"));
        assert!(Msoert2Host::f_is_html_file("index.HTML"));
        assert!(!Msoert2Host::f_is_html_file("notes.txt"));

        let mut real = Pnui3240Host::new();
        assert_eq!(real.pnui_init(), 0);
        assert_ne!(real.pnui_create_main_window(), 0);
        assert_eq!(real.pnui_get_version().0, 4);
        real.pnui_shutdown();
        assert!(!real.initialized);

        let wlan = WlanUtilHost::new();
        let ssid = wlan.wlan_string_to_ssid("vibeOS-WiFi").expect("valid SSID");
        assert_eq!(wlan.wlan_ssid_to_display_name(&ssid), "vibeOS-WiFi");
        assert!(wlan.wlan_string_to_ssid(&"a".repeat(33)).is_none());
        assert_eq!(wlan.wlan_format_signal_quality(85), 5);

        let mut vcl = BorlandVcl6Runtime::new();
        vcl.init_vcl_application();
        assert_eq!(vcl.loaded_packages.len(), 3);
        vcl.register_class("TForm");
        assert!(vcl.find_class("TForm"));
    }

    #[test]
    fn covered_dlls_table_contains_all_targets() {
        let suite = CompatWin32DllSuite::new();
        assert_eq!(CompatWin32DllSuite::covered_dlls().len(), 16);
        assert_eq!(suite.winbrand.windows_generic, "Windows");
    }
}
