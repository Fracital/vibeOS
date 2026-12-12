//! WOW64 32-on-64 Subsystem Thunk & Redirection Layer (`wow64.dll`).
//!
//! Provides:
//! - File system redirector (`System32` -> `SysWOW64`, `Sysnative` bypass,
//!   `Wow64DisableWow64FsRedirection` / `Wow64RevertWow64FsRedirection`, and
//!   exempt directories such as `drivers\etc`, `spool`, `catroot`, `tasks`).
//! - Registry redirector (`HKLM\SOFTWARE\...` -> `HKLM\SOFTWARE\Wow6432Node\...`,
//!   honoring `KEY_WOW64_64KEY`, `KEY_WOW64_32KEY`, and shared keys such as
//!   `Classes` and `Microsoft\Windows\CurrentVersion\Run`).
//! - 32-bit <-> 64-bit thunk helpers for `UNICODE_STRING`, `OBJECT_ATTRIBUTES`,
//!   `PEB32`/`PEB64`, and `TEB32`/`TEB64`.

use std::fmt;

/// Access the 64-bit registry view regardless of caller bitness.
pub const KEY_WOW64_64KEY: u32 = 0x0100;
/// Access the 32-bit registry view (`Wow6432Node`) regardless of caller bitness.
pub const KEY_WOW64_32KEY: u32 = 0x0200;

/// Error returned when a 64-bit pointer or struct cannot be thunked to 32-bit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wow64ThunkError {
    PointerOverflow { field: &'static str, value: u64 },
    BufferTooSmall { expected: usize, actual: usize },
}

impl fmt::Display for Wow64ThunkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PointerOverflow { field, value } => {
                write!(f, "64-bit pointer 0x{value:016x} overflows 32-bit field {field}")
            }
            Self::BufferTooSmall { expected, actual } => {
                write!(f, "buffer too small: expected {expected} bytes, got {actual}")
            }
        }
    }
}

impl std::error::Error for Wow64ThunkError {}

// ---------------------------------------------------------------------------
// File system redirector
// ---------------------------------------------------------------------------

/// Per-thread state for `Wow64DisableWow64FsRedirection` / `Wow64RevertWow64FsRedirection`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Wow64FsState {
    disabled: bool,
}

impl Wow64FsState {
    pub const fn new() -> Self {
        Self { disabled: false }
    }

    pub const fn is_disabled(&self) -> bool {
        self.disabled
    }

    /// Equivalent to `Wow64DisableWow64FsRedirection(&old_value)`.
    /// Returns the previous state token to pass back to `revert_redirection`.
    pub fn disable_redirection(&mut self) -> bool {
        let old = self.disabled;
        self.disabled = true;
        old
    }

    /// Equivalent to `Wow64RevertWow64FsRedirection(old_value)`.
    pub fn revert_redirection(&mut self, old_value: bool) {
        self.disabled = old_value;
    }
}

/// Exempt subdirectories under `System32` that are never redirected to `SysWOW64`.
pub const FS_EXEMPT_SUBDIRS: &[&str] = &[
    r"drivers\etc",
    "spool",
    "catroot",
    "catroot2",
    "logfiles",
    "tasks",
    "driverstore",
];

/// WOW64 file system redirector (`System32` <-> `SysWOW64` / `Sysnative`).
#[derive(Debug, Clone)]
pub struct Wow64FsRedirector {
    windows_dir: String,
    exempt_subdirs: Vec<String>,
}

impl Default for Wow64FsRedirector {
    fn default() -> Self {
        Self::new(r"C:\Windows")
    }
}

impl Wow64FsRedirector {
    pub fn new(windows_dir: impl Into<String>) -> Self {
        let win = normalize_slashes(&windows_dir.into())
            .trim_end_matches('\\')
            .to_string();
        Self {
            windows_dir: win,
            exempt_subdirs: FS_EXEMPT_SUBDIRS
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
        }
    }

    pub fn windows_dir(&self) -> &str {
        &self.windows_dir
    }

    /// Redirect a file path for a 32-bit WOW64 process according to `state`.
    pub fn redirect_path(&self, path: &str, state: &Wow64FsState) -> String {
        let norm = normalize_slashes(path);
        let win_lower = self.windows_dir.to_ascii_lowercase();
        let norm_lower = norm.to_ascii_lowercase();

        // Check Sysnative first: always resolves to the real 64-bit System32 directory.
        let sysnative_prefix = format!(r"{win_lower}\sysnative");
        if let Some(rest) = strip_dir_prefix(&norm, &norm_lower, &sysnative_prefix) {
            return format!(r"{}\System32{rest}", self.windows_dir);
        }

        if state.is_disabled() {
            return norm;
        }

        let sys32_prefix = format!(r"{win_lower}\system32");
        if let Some(rest) = strip_dir_prefix(&norm, &norm_lower, &sys32_prefix) {
            let sub = rest.trim_start_matches('\\');
            if self.is_exempt_subdir(sub) {
                return norm;
            }
            return format!(r"{}\SysWOW64{rest}", self.windows_dir);
        }

        norm
    }

    fn is_exempt_subdir(&self, sub_path: &str) -> bool {
        if sub_path.is_empty() {
            return false;
        }
        let lower = sub_path.to_ascii_lowercase();
        for exempt in &self.exempt_subdirs {
            if lower == *exempt {
                return true;
            }
            if let Some(after) = lower.strip_prefix(exempt.as_str()) {
                if after.starts_with('\\') {
                    return true;
                }
            }
        }
        false
    }
}

fn normalize_slashes(path: &str) -> String {
    path.replace('/', "\\")
}

/// If `lower` equals `prefix_lower` or starts with `prefix_lower + "\\"`.
/// Returns the matching suffix slice from the original-case `orig`.
fn strip_dir_prefix<'a>(orig: &'a str, lower: &str, prefix_lower: &str) -> Option<&'a str> {
    if lower == prefix_lower {
        return Some("");
    }
    if lower.starts_with(prefix_lower) && lower.as_bytes().get(prefix_lower.len()) == Some(&b'\\') {
        return Some(&orig[prefix_lower.len()..]);
    }
    None
}

// ---------------------------------------------------------------------------
// Registry redirector
// ---------------------------------------------------------------------------

/// Shared `HKLM\SOFTWARE` subkeys that are NOT redirected into `Wow6432Node`.
pub const REG_SHARED_SUBKEYS: &[&str] = &[
    "classes",
    r"microsoft\windows\currentversion\run",
    r"microsoft\windows\currentversion\runonce",
    r"microsoft\windows nt\currentversion\profilelist",
    r"microsoft\cryptography",
    r"microsoft\enterprisecertificates",
    r"microsoft\systemcertificates",
    "policies",
    "registeredapplications",
];

/// WOW64 registry redirector (`HKLM\SOFTWARE\...` -> `HKLM\SOFTWARE\Wow6432Node\...`).
#[derive(Debug, Clone)]
pub struct Wow64RegRedirector {
    shared_subkeys: Vec<String>,
}

impl Default for Wow64RegRedirector {
    fn default() -> Self {
        Self::new()
    }
}

impl Wow64RegRedirector {
    pub fn new() -> Self {
        Self {
            shared_subkeys: REG_SHARED_SUBKEYS
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
        }
    }

    /// Redirect a registry path according to caller bitness and `sam_desired`
    /// (`KEY_WOW64_64KEY` / `KEY_WOW64_32KEY`).
    pub fn redirect_path(&self, path: &str, is_wow64_process: bool, sam_desired: u32) -> String {
        let norm = normalize_slashes(path);
        let force_64 = (sam_desired & KEY_WOW64_64KEY) != 0;
        let force_32 = (sam_desired & KEY_WOW64_32KEY) != 0;

        let use_32_view = if force_64 && !force_32 {
            false
        } else if force_32 {
            true
        } else {
            is_wow64_process
        };

        if !use_32_view {
            return norm;
        }

        let lower = norm.to_ascii_lowercase();
        let software_roots = [
            r"hklm\software",
            r"hkey_local_machine\software",
            r"\registry\machine\software",
        ];

        for root in software_roots {
            if let Some(rest) = strip_dir_prefix(&norm, &lower, root) {
                let prefix_orig = &norm[..root.len()];
                if rest.is_empty() {
                    return format!(r"{prefix_orig}\Wow6432Node");
                }
                let sub = rest.trim_start_matches('\\');
                let sub_lower = sub.to_ascii_lowercase();

                // Already under Wow6432Node: do not double-redirect.
                if sub_lower == "wow6432node" || sub_lower.starts_with(r"wow6432node\") {
                    return norm;
                }

                if self.is_shared_subkey(&sub_lower) {
                    return norm;
                }

                return format!(r"{prefix_orig}\Wow6432Node\{sub}");
            }
        }

        norm
    }

    fn is_shared_subkey(&self, sub_lower: &str) -> bool {
        for shared in &self.shared_subkeys {
            if sub_lower == *shared {
                return true;
            }
            if let Some(after) = sub_lower.strip_prefix(shared.as_str()) {
                if after.starts_with('\\') {
                    return true;
                }
            }
        }
        false
    }
}

// ---------------------------------------------------------------------------
// 32-bit <-> 64-bit structure thunks
// ---------------------------------------------------------------------------

/// 32-bit `UNICODE_STRING` (8 bytes).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UnicodeString32 {
    pub length: u16,
    pub maximum_length: u16,
    pub buffer: u32,
}

/// 64-bit `UNICODE_STRING` (16 bytes with 4-byte alignment padding).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UnicodeString64 {
    pub length: u16,
    pub maximum_length: u16,
    pub buffer: u64,
}

impl UnicodeString32 {
    pub const SIZE: usize = 8;

    pub const fn to_64(self) -> UnicodeString64 {
        UnicodeString64 {
            length: self.length,
            maximum_length: self.maximum_length,
            buffer: self.buffer as u64,
        }
    }

    pub fn to_bytes(self) -> [u8; Self::SIZE] {
        let mut out = [0u8; Self::SIZE];
        out[0..2].copy_from_slice(&self.length.to_le_bytes());
        out[2..4].copy_from_slice(&self.maximum_length.to_le_bytes());
        out[4..8].copy_from_slice(&self.buffer.to_le_bytes());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Wow64ThunkError> {
        if bytes.len() < Self::SIZE {
            return Err(Wow64ThunkError::BufferTooSmall {
                expected: Self::SIZE,
                actual: bytes.len(),
            });
        }
        Ok(Self {
            length: u16::from_le_bytes([bytes[0], bytes[1]]),
            maximum_length: u16::from_le_bytes([bytes[2], bytes[3]]),
            buffer: u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]),
        })
    }
}

impl UnicodeString64 {
    pub const SIZE: usize = 16;

    pub fn to_32(self) -> Result<UnicodeString32, Wow64ThunkError> {
        let buffer = narrow_ptr("UNICODE_STRING.Buffer", self.buffer)?;
        Ok(UnicodeString32 {
            length: self.length,
            maximum_length: self.maximum_length,
            buffer,
        })
    }

    pub fn to_bytes(self) -> [u8; Self::SIZE] {
        let mut out = [0u8; Self::SIZE];
        out[0..2].copy_from_slice(&self.length.to_le_bytes());
        out[2..4].copy_from_slice(&self.maximum_length.to_le_bytes());
        out[8..16].copy_from_slice(&self.buffer.to_le_bytes());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Wow64ThunkError> {
        if bytes.len() < Self::SIZE {
            return Err(Wow64ThunkError::BufferTooSmall {
                expected: Self::SIZE,
                actual: bytes.len(),
            });
        }
        Ok(Self {
            length: u16::from_le_bytes([bytes[0], bytes[1]]),
            maximum_length: u16::from_le_bytes([bytes[2], bytes[3]]),
            buffer: u64::from_le_bytes([
                bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
                bytes[15],
            ]),
        })
    }
}

/// 32-bit `OBJECT_ATTRIBUTES` (24 bytes).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ObjectAttributes32 {
    pub length: u32,
    pub root_directory: u32,
    pub object_name: u32,
    pub attributes: u32,
    pub security_descriptor: u32,
    pub security_qos: u32,
}

/// 64-bit `OBJECT_ATTRIBUTES` (48 bytes).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ObjectAttributes64 {
    pub length: u32,
    pub root_directory: u64,
    pub object_name: u64,
    pub attributes: u32,
    pub security_descriptor: u64,
    pub security_qos: u64,
}

impl ObjectAttributes32 {
    pub const SIZE: usize = 24;

    pub const fn to_64(self) -> ObjectAttributes64 {
        ObjectAttributes64 {
            length: ObjectAttributes64::SIZE as u32,
            root_directory: sign_extend_handle(self.root_directory),
            object_name: self.object_name as u64,
            attributes: self.attributes,
            security_descriptor: self.security_descriptor as u64,
            security_qos: self.security_qos as u64,
        }
    }

    pub fn to_bytes(self) -> [u8; Self::SIZE] {
        let mut out = [0u8; Self::SIZE];
        out[0..4].copy_from_slice(&self.length.to_le_bytes());
        out[4..8].copy_from_slice(&self.root_directory.to_le_bytes());
        out[8..12].copy_from_slice(&self.object_name.to_le_bytes());
        out[12..16].copy_from_slice(&self.attributes.to_le_bytes());
        out[16..20].copy_from_slice(&self.security_descriptor.to_le_bytes());
        out[20..24].copy_from_slice(&self.security_qos.to_le_bytes());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Wow64ThunkError> {
        if bytes.len() < Self::SIZE {
            return Err(Wow64ThunkError::BufferTooSmall {
                expected: Self::SIZE,
                actual: bytes.len(),
            });
        }
        Ok(Self {
            length: read_u32(bytes, 0),
            root_directory: read_u32(bytes, 4),
            object_name: read_u32(bytes, 8),
            attributes: read_u32(bytes, 12),
            security_descriptor: read_u32(bytes, 16),
            security_qos: read_u32(bytes, 20),
        })
    }
}

impl ObjectAttributes64 {
    pub const SIZE: usize = 48;

    pub fn to_32(self) -> Result<ObjectAttributes32, Wow64ThunkError> {
        Ok(ObjectAttributes32 {
            length: ObjectAttributes32::SIZE as u32,
            root_directory: narrow_handle("OBJECT_ATTRIBUTES.RootDirectory", self.root_directory)?,
            object_name: narrow_ptr("OBJECT_ATTRIBUTES.ObjectName", self.object_name)?,
            attributes: self.attributes,
            security_descriptor: narrow_ptr(
                "OBJECT_ATTRIBUTES.SecurityDescriptor",
                self.security_descriptor,
            )?,
            security_qos: narrow_ptr(
                "OBJECT_ATTRIBUTES.SecurityQualityOfService",
                self.security_qos,
            )?,
        })
    }
}

/// 32-bit Process Environment Block (`PEB32`) core fields.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Peb32 {
    pub inherited_address_space: u8,
    pub read_image_file_exec_options: u8,
    pub being_debugged: u8,
    pub bit_field: u8,
    pub mutant: u32,
    pub image_base_address: u32,
    pub ldr: u32,
    pub process_parameters: u32,
    pub process_heap: u32,
    pub os_major_version: u32,
    pub os_minor_version: u32,
    pub os_build_number: u16,
    pub os_platform_id: u32,
}

/// 64-bit Process Environment Block (`PEB64`) core fields.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Peb64 {
    pub inherited_address_space: u8,
    pub read_image_file_exec_options: u8,
    pub being_debugged: u8,
    pub bit_field: u8,
    pub mutant: u64,
    pub image_base_address: u64,
    pub ldr: u64,
    pub process_parameters: u64,
    pub process_heap: u64,
    pub os_major_version: u32,
    pub os_minor_version: u32,
    pub os_build_number: u16,
    pub os_platform_id: u32,
}

impl Peb32 {
    pub const fn to_64(self) -> Peb64 {
        Peb64 {
            inherited_address_space: self.inherited_address_space,
            read_image_file_exec_options: self.read_image_file_exec_options,
            being_debugged: self.being_debugged,
            bit_field: self.bit_field,
            mutant: sign_extend_handle(self.mutant),
            image_base_address: self.image_base_address as u64,
            ldr: self.ldr as u64,
            process_parameters: self.process_parameters as u64,
            process_heap: self.process_heap as u64,
            os_major_version: self.os_major_version,
            os_minor_version: self.os_minor_version,
            os_build_number: self.os_build_number,
            os_platform_id: self.os_platform_id,
        }
    }
}

impl Peb64 {
    pub fn to_32(self) -> Result<Peb32, Wow64ThunkError> {
        Ok(Peb32 {
            inherited_address_space: self.inherited_address_space,
            read_image_file_exec_options: self.read_image_file_exec_options,
            being_debugged: self.being_debugged,
            bit_field: self.bit_field,
            mutant: narrow_handle("PEB.Mutant", self.mutant)?,
            image_base_address: narrow_ptr("PEB.ImageBaseAddress", self.image_base_address)?,
            ldr: narrow_ptr("PEB.Ldr", self.ldr)?,
            process_parameters: narrow_ptr("PEB.ProcessParameters", self.process_parameters)?,
            process_heap: narrow_ptr("PEB.ProcessHeap", self.process_heap)?,
            os_major_version: self.os_major_version,
            os_minor_version: self.os_minor_version,
            os_build_number: self.os_build_number,
            os_platform_id: self.os_platform_id,
        })
    }
}

/// 32-bit Thread Environment Block (`TEB32`) core fields.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Teb32 {
    pub exception_list: u32,
    pub stack_base: u32,
    pub stack_limit: u32,
    pub self_ptr: u32,
    pub process_id: u32,
    pub thread_id: u32,
    pub peb_ptr: u32,
    pub last_error_value: u32,
    pub wow32_reserved: u32,
}

/// 64-bit Thread Environment Block (`TEB64`) core fields.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Teb64 {
    pub exception_list: u64,
    pub stack_base: u64,
    pub stack_limit: u64,
    pub self_ptr: u64,
    pub process_id: u64,
    pub thread_id: u64,
    pub peb_ptr: u64,
    pub last_error_value: u32,
    pub wow32_reserved: u64,
}

impl Teb32 {
    pub const fn to_64(self) -> Teb64 {
        Teb64 {
            exception_list: self.exception_list as u64,
            stack_base: self.stack_base as u64,
            stack_limit: self.stack_limit as u64,
            self_ptr: self.self_ptr as u64,
            process_id: self.process_id as u64,
            thread_id: self.thread_id as u64,
            peb_ptr: self.peb_ptr as u64,
            last_error_value: self.last_error_value,
            wow32_reserved: self.wow32_reserved as u64,
        }
    }
}

impl Teb64 {
    pub fn to_32(self) -> Result<Teb32, Wow64ThunkError> {
        Ok(Teb32 {
            exception_list: narrow_ptr("TEB.ExceptionList", self.exception_list)?,
            stack_base: narrow_ptr("TEB.StackBase", self.stack_base)?,
            stack_limit: narrow_ptr("TEB.StackLimit", self.stack_limit)?,
            self_ptr: narrow_ptr("TEB.Self", self.self_ptr)?,
            process_id: narrow_ptr("TEB.ClientId.UniqueProcess", self.process_id)?,
            thread_id: narrow_ptr("TEB.ClientId.UniqueThread", self.thread_id)?,
            peb_ptr: narrow_ptr("TEB.ProcessEnvironmentBlock", self.peb_ptr)?,
            last_error_value: self.last_error_value,
            wow32_reserved: narrow_ptr("TEB.WOW32Reserved", self.wow32_reserved)?,
        })
    }
}

const fn sign_extend_handle(h: u32) -> u64 {
    // Windows sign-extends 32-bit kernel pseudo-handles (like -1 / -2) to 64-bit.
    (h as i32) as i64 as u64
}

fn narrow_ptr(field: &'static str, value: u64) -> Result<u32, Wow64ThunkError> {
    if value <= u32::MAX as u64 {
        Ok(value as u32)
    } else {
        Err(Wow64ThunkError::PointerOverflow { field, value })
    }
}

fn narrow_handle(field: &'static str, value: u64) -> Result<u32, Wow64ThunkError> {
    if value <= u32::MAX as u64 {
        return Ok(value as u32);
    }
    // Accept sign-extended negative pseudo-handles (e.g. 0xFFFF_FFFF_FFFF_FFFF).
    let signed = value as i64;
    if signed >= i32::MIN as i64 && signed <= i32::MAX as i64 {
        return Ok((signed as i32) as u32);
    }
    Err(Wow64ThunkError::PointerOverflow { field, value })
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fs_redirection_sysnative_exempt_and_disable_revert() {
        let redir = Wow64FsRedirector::default();
        let mut state = Wow64FsState::new();

        // Standard System32 -> SysWOW64.
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\kernel32.dll", &state),
            r"C:\Windows\SysWOW64\kernel32.dll"
        );
        // Forward slashes and mixed case work.
        assert_eq!(
            redir.redirect_path("c:/windows/system32/cmd.exe", &state),
            r"C:\Windows\SysWOW64\cmd.exe"
        );

        // Exempt subdirectories are not redirected.
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\drivers\etc\hosts", &state),
            r"C:\Windows\System32\drivers\etc\hosts"
        );
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\spool\drivers", &state),
            r"C:\Windows\System32\spool\drivers"
        );
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\catroot\{F750E6C3}", &state),
            r"C:\Windows\System32\catroot\{F750E6C3}"
        );
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\tasks\Update", &state),
            r"C:\Windows\System32\tasks\Update"
        );

        // Sysnative bypasses redirection to real System32.
        assert_eq!(
            redir.redirect_path(r"C:\Windows\Sysnative\cmd.exe", &state),
            r"C:\Windows\System32\cmd.exe"
        );

        // Wow64DisableWow64FsRedirection / Revert.
        let prev = state.disable_redirection();
        assert!(!prev);
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\ntdll.dll", &state),
            r"C:\Windows\System32\ntdll.dll"
        );
        state.revert_redirection(prev);
        assert_eq!(
            redir.redirect_path(r"C:\Windows\System32\ntdll.dll", &state),
            r"C:\Windows\SysWOW64\ntdll.dll"
        );
    }

    #[test]
    fn registry_redirection_flags_and_shared_keys() {
        let reg = Wow64RegRedirector::default();

        // 32-bit process redirects HKLM\SOFTWARE\Contoso -> Wow6432Node.
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Contoso\App", true, 0),
            r"HKLM\SOFTWARE\Wow6432Node\Contoso\App"
        );
        // KEY_WOW64_64KEY bypasses redirection for 32-bit caller.
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Contoso\App", true, KEY_WOW64_64KEY),
            r"HKLM\SOFTWARE\Contoso\App"
        );
        // 64-bit process does not redirect by default, unless KEY_WOW64_32KEY is set.
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Contoso\App", false, 0),
            r"HKLM\SOFTWARE\Contoso\App"
        );
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Contoso\App", false, KEY_WOW64_32KEY),
            r"HKLM\SOFTWARE\Wow6432Node\Contoso\App"
        );
        // Already under Wow6432Node is not double-redirected.
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Wow6432Node\Contoso", true, 0),
            r"HKLM\SOFTWARE\Wow6432Node\Contoso"
        );
        // Shared keys are not redirected.
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Classes\.txt", true, 0),
            r"HKLM\SOFTWARE\Classes\.txt"
        );
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run", true, 0),
            r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run"
        );
    }

    #[test]
    fn thunk_unicode_object_attributes_peb_and_teb() {
        let u32_str = UnicodeString32 {
            length: 12,
            maximum_length: 14,
            buffer: 0x0040_1200,
        };
        let bytes32 = u32_str.to_bytes();
        assert_eq!(UnicodeString32::from_bytes(&bytes32).unwrap(), u32_str);
        let u64_str = u32_str.to_64();
        let bytes64 = u64_str.to_bytes();
        assert_eq!(UnicodeString64::from_bytes(&bytes64).unwrap(), u64_str);
        assert_eq!(u64_str.to_32().unwrap(), u32_str);

        // Overflowing 64-bit pointer fails cleanly.
        let high = UnicodeString64 {
            length: 4,
            maximum_length: 4,
            buffer: 0x0000_7FF7_0000_1000,
        };
        assert!(matches!(
            high.to_32(),
            Err(Wow64ThunkError::PointerOverflow { .. })
        ));

        // OBJECT_ATTRIBUTES sign-extends pseudo-handle -1 cleanly.
        let oa32 = ObjectAttributes32 {
            length: ObjectAttributes32::SIZE as u32,
            root_directory: 0xFFFF_FFFF,
            object_name: 0x0012_FF00,
            attributes: 0x40,
            security_descriptor: 0,
            security_qos: 0,
        };
        let oa64 = oa32.to_64();
        assert_eq!(oa64.root_directory, u64::MAX);
        assert_eq!(oa64.length, ObjectAttributes64::SIZE as u32);
        assert_eq!(oa64.to_32().unwrap(), oa32);

        // PEB32 <-> PEB64 and TEB32 <-> TEB64 roundtrip.
        let peb32 = Peb32 {
            being_debugged: 1,
            mutant: 0xFFFF_FFFF,
            image_base_address: 0x0040_0000,
            ldr: 0x7700_1000,
            process_parameters: 0x0002_0000,
            process_heap: 0x0050_0000,
            os_major_version: 10,
            os_minor_version: 0,
            os_build_number: 19045,
            os_platform_id: 2,
            ..Default::default()
        };
        assert_eq!(peb32.to_64().to_32().unwrap(), peb32);

        let teb32 = Teb32 {
            exception_list: 0xFFFF_FFFF,
            stack_base: 0x0019_0000,
            stack_limit: 0x0018_C000,
            self_ptr: 0x7EFD_D000,
            process_id: 4200,
            thread_id: 4204,
            peb_ptr: 0x7EFD_E000,
            last_error_value: 2,
            wow32_reserved: 0x7400_0000,
        };
        assert_eq!(teb32.to_64().to_32().unwrap(), teb32);
    }
}
