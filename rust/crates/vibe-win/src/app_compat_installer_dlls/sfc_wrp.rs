//! `sfc.dll` and `sfc_os.dll` implementation.
//!
//! Covers System File Checker (`SfcIsFileProtected`, `SfcIsKeyProtected`,
//! `SfcGetNextProtectedFile`) and the Windows Resource Protection (WRP) core
//! verification engine, SHA-256 file hash validation, and repair queue.

use std::collections::{BTreeMap, VecDeque};

// Registry hive root constants for `SfcIsKeyProtected`.
pub const HKEY_CLASSES_ROOT: u32 = 0x8000_0000;
pub const HKEY_CURRENT_USER: u32 = 0x8000_0001;
pub const HKEY_LOCAL_MACHINE: u32 = 0x8000_0002;
pub const HKEY_USERS: u32 = 0x8000_0003;
pub const HKEY_CURRENT_CONFIG: u32 = 0x8000_0005;

// ============================================================================
// Pure-Rust SHA-256 helper (zero external dependencies, safe Rust)
// ============================================================================

const SHA256_K: [u32; 64] = [
    0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4,
    0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe,
    0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f,
    0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da, 0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
    0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc,
    0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
    0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070, 0x19a4_c116,
    0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
    0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7,
    0xc671_78f2,
];

/// Computes the standard FIPS 180-4 SHA-256 digest of `data`.
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09_e667,
        0xbb67_ae85,
        0x3c6e_f372,
        0xa54f_f53a,
        0x510e_527f,
        0x9b05_688c,
        0x1f83_d9ab,
        0x5be0_cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            let base = i * 4;
            w[i] = u32::from_be_bytes([
                chunk[base],
                chunk[base + 1],
                chunk[base + 2],
                chunk[base + 3],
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
                .wrapping_add(SHA256_K[i])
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
    for (idx, word) in h.iter().enumerate() {
        let bytes = word.to_be_bytes();
        out[idx * 4..idx * 4 + 4].copy_from_slice(&bytes);
    }
    out
}

/// Returns the lowercase hexadecimal SHA-256 digest of `data`.
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = sha256_bytes(data);
    let mut s = String::with_capacity(64);
    for b in digest {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

// ============================================================================
// sfc.dll: System File Checker protected file & registry key tables
// ============================================================================

/// Entry returned by `SfcGetNextProtectedFile` (`PROTECTED_FILE_DATA`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtectedFileData {
    pub file_name: String,
    pub file_number: u32,
}

/// Protected system file metadata stored in the SFC table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtectedFileEntry {
    pub canonical_path: String,
    pub version: String,
    pub expected_sha256: String,
    pub expected_size: usize,
}

/// Protected registry key prefix stored in the SFC table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtectedKeyEntry {
    pub root_key: u32,
    pub subkey_prefix: String,
}

/// `sfc.dll` state holding the protected file table and protected registry keys.
#[derive(Debug, Clone)]
pub struct SfcState {
    protected_files: Vec<ProtectedFileEntry>,
    protected_keys: Vec<ProtectedKeyEntry>,
}

impl Default for SfcState {
    fn default() -> Self {
        Self::new()
    }
}

impl SfcState {
    pub fn new() -> Self {
        let default_paths = [
            r"C:\Windows\System32\ntoskrnl.exe",
            r"C:\Windows\System32\hal.dll",
            r"C:\Windows\System32\ntdll.dll",
            r"C:\Windows\System32\kernel32.dll",
            r"C:\Windows\System32\kernelbase.dll",
            r"C:\Windows\System32\user32.dll",
            r"C:\Windows\System32\gdi32.dll",
            r"C:\Windows\System32\advapi32.dll",
            r"C:\Windows\System32\cmd.exe",
            r"C:\Windows\System32\msi.dll",
            r"C:\Windows\System32\sfc.dll",
            r"C:\Windows\System32\sfc_os.dll",
            r"C:\Windows\System32\wintrust.dll",
            r"C:\Windows\System32\sppc.dll",
        ];

        let protected_files = default_paths
            .iter()
            .map(|p| {
                let seed = format!("vibeos-wrp-clean-image:{}", p.to_ascii_lowercase());
                let bytes = seed.as_bytes();
                ProtectedFileEntry {
                    canonical_path: (*p).to_string(),
                    version: "10.0.19041.1".to_string(),
                    expected_sha256: sha256_hex(bytes),
                    expected_size: bytes.len(),
                }
            })
            .collect();

        let protected_keys = vec![
            ProtectedKeyEntry {
                root_key: HKEY_LOCAL_MACHINE,
                subkey_prefix: r"SOFTWARE\Microsoft\Windows NT\CurrentVersion".to_string(),
            },
            ProtectedKeyEntry {
                root_key: HKEY_LOCAL_MACHINE,
                subkey_prefix: r"SYSTEM\CurrentControlSet\Control\Session Manager".to_string(),
            },
            ProtectedKeyEntry {
                root_key: HKEY_LOCAL_MACHINE,
                subkey_prefix: r"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing"
                    .to_string(),
            },
            ProtectedKeyEntry {
                root_key: HKEY_CLASSES_ROOT,
                subkey_prefix: r"CLSID\{00000300-0000-0000-C000-000000000046}".to_string(),
            },
        ];

        Self {
            protected_files,
            protected_keys,
        }
    }

    /// Registers or updates a protected system file entry.
    pub fn add_protected_file(&mut self, entry: ProtectedFileEntry) {
        let norm = normalize_win_path(&entry.canonical_path);
        if let Some(existing) = self
            .protected_files
            .iter_mut()
            .find(|e| normalize_win_path(&e.canonical_path) == norm)
        {
            *existing = entry;
        } else {
            self.protected_files.push(entry);
        }
    }

    /// Registers a protected registry key prefix.
    pub fn add_protected_key(&mut self, root_key: u32, subkey_prefix: impl Into<String>) {
        self.protected_keys.push(ProtectedKeyEntry {
            root_key,
            subkey_prefix: subkey_prefix.into(),
        });
    }

    /// `SfcIsFileProtected`: returns `true` if `file_path` is in the protected system file table.
    pub fn sfc_is_file_protected(&self, file_path: &str) -> bool {
        let norm = normalize_win_path(file_path);
        self.protected_files
            .iter()
            .any(|entry| normalize_win_path(&entry.canonical_path) == norm)
    }

    /// `SfcIsKeyProtected`: returns `true` if `(root_key, subkey)` is protected by WRP.
    pub fn sfc_is_key_protected(&self, root_key: u32, subkey: &str) -> bool {
        let norm = normalize_reg_key(subkey);
        self.protected_keys.iter().any(|entry| {
            if entry.root_key != root_key {
                return false;
            }
            let prefix = normalize_reg_key(&entry.subkey_prefix);
            norm == prefix || norm.starts_with(&format!("{}\\", prefix))
        })
    }

    /// `SfcGetNextProtectedFile`: enumerates protected files using 0-based `file_number`.
    /// Returns `Some(ProtectedFileData)` with incremented `file_number` for the next call,
    /// or `None` when the end of the table is reached.
    pub fn sfc_get_next_protected_file(&self, file_number: u32) -> Option<ProtectedFileData> {
        let entry = self.protected_files.get(file_number as usize)?;
        Some(ProtectedFileData {
            file_name: entry.canonical_path.clone(),
            file_number: file_number + 1,
        })
    }

    /// Looks up full metadata for a protected file path.
    pub fn get_protected_file(&self, file_path: &str) -> Option<&ProtectedFileEntry> {
        let norm = normalize_win_path(file_path);
        self.protected_files
            .iter()
            .find(|entry| normalize_win_path(&entry.canonical_path) == norm)
    }

    pub fn protected_files(&self) -> &[ProtectedFileEntry] {
        &self.protected_files
    }
}

// ============================================================================
// sfc_os.dll: Windows Resource Protection (WRP) verification & repair engine
// ============================================================================

/// Result of verifying a single system file against WRP manifests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WrpVerificationStatus {
    Intact,
    HashMismatch,
    Missing,
    NotProtected,
}

/// Detailed verification report for one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrpFileIntegrityResult {
    pub path: String,
    pub status: WrpVerificationStatus,
    pub expected_sha256: Option<String>,
    pub actual_sha256: Option<String>,
}

/// Status of an item in the WRP repair queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WrpRepairStatus {
    Queued,
    Repaired,
    SourceUnavailable,
}

/// Entry in the `sfc_os.dll` repair queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrpRepairItem {
    pub path: String,
    pub reason: String,
    pub status: WrpRepairStatus,
}

/// Summary produced by a full WRP scan (`sfc /scannow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrpScanSummary {
    pub total_checked: usize,
    pub intact_count: usize,
    pub corrupted_count: usize,
    pub missing_count: usize,
    pub queued_for_repair: usize,
}

/// `sfc_os.dll` WRP core engine holding live file bytes, WinSxS component store
/// backups, and the repair queue.
#[derive(Debug, Clone)]
pub struct WrpState {
    pub wrp_enabled: bool,
    live_files: BTreeMap<String, Vec<u8>>,
    component_store: BTreeMap<String, Vec<u8>>,
    repair_queue: VecDeque<WrpRepairItem>,
    repair_history: Vec<WrpRepairItem>,
}

impl Default for WrpState {
    fn default() -> Self {
        Self::new(&SfcState::new())
    }
}

impl WrpState {
    /// Initializes WRP live files and WinSxS component store backups from `sfc`.
    pub fn new(sfc: &SfcState) -> Self {
        let mut live_files = BTreeMap::new();
        let mut component_store = BTreeMap::new();
        for entry in sfc.protected_files() {
            let norm = normalize_win_path(&entry.canonical_path);
            let clean_bytes = format!("vibeos-wrp-clean-image:{}", norm).into_bytes();
            live_files.insert(norm.clone(), clean_bytes.clone());
            component_store.insert(norm, clean_bytes);
        }
        Self {
            wrp_enabled: true,
            live_files,
            component_store,
            repair_queue: VecDeque::new(),
            repair_history: Vec::new(),
        }
    }

    /// Sets the live bytes for a path (useful to simulate corruption or custom files).
    pub fn set_live_file_bytes(&mut self, path: &str, bytes: Vec<u8>) {
        self.live_files.insert(normalize_win_path(path), bytes);
    }

    /// Removes a live file (simulates accidental deletion).
    pub fn remove_live_file(&mut self, path: &str) {
        self.live_files.remove(&normalize_win_path(path));
    }

    /// Stores a clean backup image in the WinSxS component store.
    pub fn set_component_store_backup(&mut self, path: &str, bytes: Vec<u8>) {
        self.component_store.insert(normalize_win_path(path), bytes);
    }

    /// Verifies a single file's SHA-256 hash against the `SfcState` protected table.
    pub fn verify_file(&self, sfc: &SfcState, path: &str) -> WrpFileIntegrityResult {
        let Some(entry) = sfc.get_protected_file(path) else {
            return WrpFileIntegrityResult {
                path: path.to_string(),
                status: WrpVerificationStatus::NotProtected,
                expected_sha256: None,
                actual_sha256: None,
            };
        };

        let norm = normalize_win_path(path);
        match self.live_files.get(&norm) {
            None => WrpFileIntegrityResult {
                path: entry.canonical_path.clone(),
                status: WrpVerificationStatus::Missing,
                expected_sha256: Some(entry.expected_sha256.clone()),
                actual_sha256: None,
            },
            Some(bytes) => {
                let actual = sha256_hex(bytes);
                let status = if actual == entry.expected_sha256 {
                    WrpVerificationStatus::Intact
                } else {
                    WrpVerificationStatus::HashMismatch
                };
                WrpFileIntegrityResult {
                    path: entry.canonical_path.clone(),
                    status,
                    expected_sha256: Some(entry.expected_sha256.clone()),
                    actual_sha256: Some(actual),
                }
            }
        }
    }

    /// Scans all protected files and optionally enqueues corrupted/missing files for repair.
    pub fn scan_all_protected(&mut self, sfc: &SfcState, enqueue_repairs: bool) -> WrpScanSummary {
        let mut intact_count = 0;
        let mut corrupted_count = 0;
        let mut missing_count = 0;
        let mut queued_for_repair = 0;

        let paths: Vec<String> = sfc
            .protected_files()
            .iter()
            .map(|f| f.canonical_path.clone())
            .collect();

        for path in &paths {
            let res = self.verify_file(sfc, path);
            match res.status {
                WrpVerificationStatus::Intact => intact_count += 1,
                WrpVerificationStatus::HashMismatch => {
                    corrupted_count += 1;
                    if enqueue_repairs {
                        self.enqueue_repair(path, "SHA-256 hash mismatch");
                        queued_for_repair += 1;
                    }
                }
                WrpVerificationStatus::Missing => {
                    missing_count += 1;
                    if enqueue_repairs {
                        self.enqueue_repair(path, "Protected system file missing");
                        queued_for_repair += 1;
                    }
                }
                WrpVerificationStatus::NotProtected => {}
            }
        }

        WrpScanSummary {
            total_checked: paths.len(),
            intact_count,
            corrupted_count,
            missing_count,
            queued_for_repair,
        }
    }

    /// Adds a file to the WRP repair queue.
    pub fn enqueue_repair(&mut self, path: &str, reason: impl Into<String>) {
        self.repair_queue.push_back(WrpRepairItem {
            path: path.to_string(),
            reason: reason.into(),
            status: WrpRepairStatus::Queued,
        });
    }

    /// Processes all queued repair items by restoring clean images from the WinSxS store.
    pub fn process_repair_queue(&mut self) -> Vec<WrpRepairItem> {
        let mut processed = Vec::new();
        while let Some(mut item) = self.repair_queue.pop_front() {
            let norm = normalize_win_path(&item.path);
            if let Some(clean) = self.component_store.get(&norm).cloned() {
                self.live_files.insert(norm, clean);
                item.status = WrpRepairStatus::Repaired;
            } else {
                item.status = WrpRepairStatus::SourceUnavailable;
            }
            self.repair_history.push(item.clone());
            processed.push(item);
        }
        processed
    }

    pub fn pending_repair_count(&self) -> usize {
        self.repair_queue.len()
    }

    pub fn repair_history(&self) -> &[WrpRepairItem] {
        &self.repair_history
    }
}

fn normalize_win_path(path: &str) -> String {
    path.trim().replace('/', "\\").to_ascii_lowercase()
}

fn normalize_reg_key(key: &str) -> String {
    key.trim()
        .trim_start_matches('\\')
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}
