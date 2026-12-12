//! Group Policy (`gpedit`/`gpapi.dll`) and Windows Update Agent (`wuauserv`/`wuapi.dll`).
//!
//! Zero external crate dependencies, portable across `x86_64` and `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// Magic header for binary Registry Policy (`.pol`) files (`"PReg"`).
pub const PREG_SIGNATURE: [u8; 4] = *b"PReg";

/// Supported PReg file format version (1).
pub const PREG_VERSION: u32 = 1;

/// Flag for `RefreshPolicyEx`: force re-application of all GPOs even if unchanged.
pub const RP_FORCE: u32 = 0x0000_0001;

/// Windows registry value types encoded in `.pol` (`PReg`) files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RegValueType {
    None,
    Sz,
    ExpandSz,
    Binary,
    Dword,
    DwordBigEndian,
    MultiSz,
    Qword,
    Unknown(u32),
}

impl RegValueType {
    pub fn from_u32(raw: u32) -> Self {
        match raw {
            0 => Self::None,
            1 => Self::Sz,
            2 => Self::ExpandSz,
            3 => Self::Binary,
            4 => Self::Dword,
            5 => Self::DwordBigEndian,
            7 => Self::MultiSz,
            11 => Self::Qword,
            other => Self::Unknown(other),
        }
    }

    pub fn to_u32(self) -> u32 {
        match self {
            Self::None => 0,
            Self::Sz => 1,
            Self::ExpandSz => 2,
            Self::Binary => 3,
            Self::Dword => 4,
            Self::DwordBigEndian => 5,
            Self::MultiSz => 7,
            Self::Qword => 11,
            Self::Unknown(raw) => raw,
        }
    }
}

/// Errors returned when parsing a binary `.pol` (`PReg`) policy file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PRegError {
    InvalidHeader,
    UnsupportedVersion(u32),
    UnexpectedEof,
    ExpectedDelimiter(u16),
    InvalidUtf16,
    SizeOverflow,
}

impl fmt::Display for PRegError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidHeader => write!(f, "invalid PReg signature"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported PReg version {v}"),
            Self::UnexpectedEof => write!(f, "unexpected end of PReg stream"),
            Self::ExpectedDelimiter(ch) => write!(f, "expected PReg delimiter 0x{ch:04X}"),
            Self::InvalidUtf16 => write!(f, "invalid UTF-16LE string in PReg entry"),
            Self::SizeOverflow => write!(f, "PReg data size exceeds remaining buffer"),
        }
    }
}

impl std::error::Error for PRegError {}

/// A single `[key;value;type;size;data]` entry inside a `.pol` (`PReg`) file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PRegEntry {
    pub key: String,
    pub value_name: String,
    pub reg_type: RegValueType,
    pub data: Vec<u8>,
}

impl PRegEntry {
    pub fn dword(key: impl Into<String>, value_name: impl Into<String>, value: u32) -> Self {
        Self {
            key: key.into(),
            value_name: value_name.into(),
            reg_type: RegValueType::Dword,
            data: value.to_le_bytes().to_vec(),
        }
    }

    pub fn qword(key: impl Into<String>, value_name: impl Into<String>, value: u64) -> Self {
        Self {
            key: key.into(),
            value_name: value_name.into(),
            reg_type: RegValueType::Qword,
            data: value.to_le_bytes().to_vec(),
        }
    }

    pub fn sz(key: impl Into<String>, value_name: impl Into<String>, value: &str) -> Self {
        Self {
            key: key.into(),
            value_name: value_name.into(),
            reg_type: RegValueType::Sz,
            data: encode_utf16le_nul(value),
        }
    }

    pub fn expand_sz(key: impl Into<String>, value_name: impl Into<String>, value: &str) -> Self {
        Self {
            key: key.into(),
            value_name: value_name.into(),
            reg_type: RegValueType::ExpandSz,
            data: encode_utf16le_nul(value),
        }
    }

    pub fn binary(
        key: impl Into<String>,
        value_name: impl Into<String>,
        data: impl Into<Vec<u8>>,
    ) -> Self {
        Self {
            key: key.into(),
            value_name: value_name.into(),
            reg_type: RegValueType::Binary,
            data: data.into(),
        }
    }

    /// Creates a `**del.<value_name>` directive that removes a value from the target key.
    pub fn delete_value(key: impl Into<String>, value_name: &str) -> Self {
        Self {
            key: key.into(),
            value_name: format!("**del.{value_name}"),
            reg_type: RegValueType::Sz,
            data: encode_utf16le_nul(" "),
        }
    }

    /// Creates a `**delvals.` directive that clears all existing values under the target key.
    pub fn delete_all_values(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            value_name: "**delvals.".to_string(),
            reg_type: RegValueType::Sz,
            data: encode_utf16le_nul(" "),
        }
    }

    pub fn as_dword(&self) -> Option<u32> {
        if self.reg_type == RegValueType::Dword && self.data.len() == 4 {
            Some(u32::from_le_bytes([
                self.data[0],
                self.data[1],
                self.data[2],
                self.data[3],
            ]))
        } else {
            None
        }
    }

    pub fn as_qword(&self) -> Option<u64> {
        if self.reg_type == RegValueType::Qword && self.data.len() == 8 {
            Some(u64::from_le_bytes([
                self.data[0],
                self.data[1],
                self.data[2],
                self.data[3],
                self.data[4],
                self.data[5],
                self.data[6],
                self.data[7],
            ]))
        } else {
            None
        }
    }

    pub fn as_sz(&self) -> Option<String> {
        if matches!(self.reg_type, RegValueType::Sz | RegValueType::ExpandSz)
            && self.data.len().is_multiple_of(2)
        {
            let mut units = Vec::with_capacity(self.data.len() / 2);
            for chunk in self.data.chunks_exact(2) {
                let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    break;
                }
                units.push(u);
            }
            String::from_utf16(&units).ok()
        } else {
            None
        }
    }
}

fn encode_utf16le_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn read_u16_le(bytes: &[u8], pos: &mut usize) -> Result<u16, PRegError> {
    if *pos + 2 > bytes.len() {
        return Err(PRegError::UnexpectedEof);
    }
    let val = u16::from_le_bytes([bytes[*pos], bytes[*pos + 1]]);
    *pos += 2;
    Ok(val)
}

fn read_u32_le(bytes: &[u8], pos: &mut usize) -> Result<u32, PRegError> {
    if *pos + 4 > bytes.len() {
        return Err(PRegError::UnexpectedEof);
    }
    let val = u32::from_le_bytes([
        bytes[*pos],
        bytes[*pos + 1],
        bytes[*pos + 2],
        bytes[*pos + 3],
    ]);
    *pos += 4;
    Ok(val)
}

fn expect_u16_le(bytes: &[u8], pos: &mut usize, expected: u16) -> Result<(), PRegError> {
    let actual = read_u16_le(bytes, pos)?;
    if actual != expected {
        return Err(PRegError::ExpectedDelimiter(expected));
    }
    Ok(())
}

fn read_utf16le_nul(bytes: &[u8], pos: &mut usize) -> Result<String, PRegError> {
    let mut units = Vec::new();
    loop {
        let unit = read_u16_le(bytes, pos)?;
        if unit == 0 {
            break;
        }
        units.push(unit);
    }
    String::from_utf16(&units).map_err(|_| PRegError::InvalidUtf16)
}

/// Parses a binary Windows `.pol` (`PReg`) registry policy file per MS-GPREG.
pub fn parse_preg(bytes: &[u8]) -> Result<Vec<PRegEntry>, PRegError> {
    if bytes.len() < 8 || bytes[0..4] != PREG_SIGNATURE {
        return Err(PRegError::InvalidHeader);
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if version != PREG_VERSION {
        return Err(PRegError::UnsupportedVersion(version));
    }

    let mut pos = 8usize;
    let mut entries = Vec::new();
    while pos < bytes.len() {
        expect_u16_le(bytes, &mut pos, b'[' as u16)?;
        let key = read_utf16le_nul(bytes, &mut pos)?;
        expect_u16_le(bytes, &mut pos, b';' as u16)?;
        let value_name = read_utf16le_nul(bytes, &mut pos)?;
        expect_u16_le(bytes, &mut pos, b';' as u16)?;
        let raw_type = read_u32_le(bytes, &mut pos)?;
        expect_u16_le(bytes, &mut pos, b';' as u16)?;
        let size = read_u32_le(bytes, &mut pos)? as usize;
        expect_u16_le(bytes, &mut pos, b';' as u16)?;
        if size > bytes.len().saturating_sub(pos) {
            return Err(PRegError::SizeOverflow);
        }
        let data = bytes[pos..pos + size].to_vec();
        pos += size;
        expect_u16_le(bytes, &mut pos, b']' as u16)?;

        entries.push(PRegEntry {
            key,
            value_name,
            reg_type: RegValueType::from_u32(raw_type),
            data,
        });
    }

    Ok(entries)
}

/// Serializes registry policy entries into a binary Windows `.pol` (`PReg`) buffer.
pub fn serialize_preg(entries: &[PRegEntry]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&PREG_SIGNATURE);
    out.extend_from_slice(&PREG_VERSION.to_le_bytes());

    let open = (b'[' as u16).to_le_bytes();
    let semi = (b';' as u16).to_le_bytes();
    let close = (b']' as u16).to_le_bytes();

    for entry in entries {
        out.extend_from_slice(&open);
        out.extend_from_slice(&encode_utf16le_nul(&entry.key));
        out.extend_from_slice(&semi);
        out.extend_from_slice(&encode_utf16le_nul(&entry.value_name));
        out.extend_from_slice(&semi);
        out.extend_from_slice(&entry.reg_type.to_u32().to_le_bytes());
        out.extend_from_slice(&semi);
        out.extend_from_slice(&(entry.data.len() as u32).to_le_bytes());
        out.extend_from_slice(&semi);
        out.extend_from_slice(&entry.data);
        out.extend_from_slice(&close);
    }

    out
}

/// Scope level in the Active Directory LSDOU precedence hierarchy.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum GpoScope {
    Local,
    Site,
    Domain,
    OrganizationalUnit { depth: u32, dn: String },
}

impl GpoScope {
    /// Numeric rank in LSDOU order (0 = Local, 1 = Site, 2 = Domain, 3 + depth = OU).
    pub fn rank(&self) -> u64 {
        match self {
            Self::Local => 0,
            Self::Site => 1,
            Self::Domain => 2,
            Self::OrganizationalUnit { depth, .. } => 3 + u64::from(*depth),
        }
    }
}

/// Whether a GPO targets Machine (`HKLM`) or User (`HKCU`) policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GpoTarget {
    Machine,
    User,
}

/// Link flags on a GPO link (`GPLINK_OPT_ENFORCED`, enabled).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GpoLinkFlags {
    pub enabled: bool,
    pub enforced: bool,
}

impl Default for GpoLinkFlags {
    fn default() -> Self {
        Self {
            enabled: true,
            enforced: false,
        }
    }
}

/// A Group Policy Object registered with [`GroupPolicyEngine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupPolicyObject {
    pub guid: String,
    pub display_name: String,
    pub scope: GpoScope,
    /// Link order within the same scope (1 is highest priority, applied last).
    pub link_order: u32,
    pub flags: GpoLinkFlags,
    pub version: u32,
    pub machine_enabled: bool,
    pub user_enabled: bool,
    pub machine_entries: Vec<PRegEntry>,
    pub user_entries: Vec<PRegEntry>,
}

/// Metadata returned by [`GroupPolicyEngine::get_applied_gpo_list`] (`GetAppliedGPOList`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppliedGpoInfo {
    pub guid: String,
    pub display_name: String,
    pub scope: GpoScope,
    pub version: u32,
    pub enforced: bool,
    pub link_order: u32,
}

/// Resolved registry policy value in the Resultant Set of Policy (RSoP).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EffectiveRegistryValue {
    pub key: String,
    pub value_name: String,
    pub reg_type: RegValueType,
    pub data: Vec<u8>,
    pub source_gpo_guid: String,
}

impl EffectiveRegistryValue {
    pub fn as_dword(&self) -> Option<u32> {
        if self.reg_type == RegValueType::Dword && self.data.len() == 4 {
            Some(u32::from_le_bytes([
                self.data[0],
                self.data[1],
                self.data[2],
                self.data[3],
            ]))
        } else {
            None
        }
    }

    pub fn as_sz(&self) -> Option<String> {
        if matches!(self.reg_type, RegValueType::Sz | RegValueType::ExpandSz)
            && self.data.len().is_multiple_of(2)
        {
            let mut units = Vec::with_capacity(self.data.len() / 2);
            for chunk in self.data.chunks_exact(2) {
                let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    break;
                }
                units.push(u);
            }
            String::from_utf16(&units).ok()
        } else {
            None
        }
    }
}

/// Summary returned by [`GroupPolicyEngine::refresh_policy_ex`] (`RefreshPolicyEx`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefreshPolicyResult {
    pub target: GpoTarget,
    pub forced: bool,
    pub applied_count: usize,
    pub effective_values_count: usize,
    pub refresh_generation: u64,
}

/// Windows Group Policy engine (`gpedit`/`gpapi.dll`) with LSDOU merger and `.pol` support.
#[derive(Debug, Clone)]
pub struct GroupPolicyEngine {
    gpos: Vec<GroupPolicyObject>,
    blocked_scopes: BTreeSet<GpoScope>,
    machine_rsop: BTreeMap<(String, String), EffectiveRegistryValue>,
    user_rsop: BTreeMap<(String, String), EffectiveRegistryValue>,
    refresh_generation: u64,
}

impl Default for GroupPolicyEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GroupPolicyEngine {
    /// Creates a new engine pre-configured with vibeOS's default Local Machine GPO
    /// that disables Windows Update automatic downloads and reboots.
    pub fn new() -> Self {
        let mut engine = Self::new_empty();
        let au_key = r"Software\Policies\Microsoft\Windows\WindowsUpdate\AU";
        engine.add_gpo(GroupPolicyObject {
            guid: "{00000000-0000-0000-0000-000000000001}".to_string(),
            display_name: "Local Group Policy (vibeOS Defaults)".to_string(),
            scope: GpoScope::Local,
            link_order: 1,
            flags: GpoLinkFlags {
                enabled: true,
                enforced: false,
            },
            version: 1,
            machine_enabled: true,
            user_enabled: true,
            machine_entries: vec![
                PRegEntry::dword(au_key, "NoAutoUpdate", 1),
                PRegEntry::dword(au_key, "NoAutoRebootWithLoggedOnUsers", 1),
                PRegEntry::dword(au_key, "AUOptions", 1),
            ],
            user_entries: Vec::new(),
        });
        engine.refresh_policy_ex(true, RP_FORCE);
        engine
    }

    /// Creates an empty engine with no pre-loaded GPOs.
    pub fn new_empty() -> Self {
        Self {
            gpos: Vec::new(),
            blocked_scopes: BTreeSet::new(),
            machine_rsop: BTreeMap::new(),
            user_rsop: BTreeMap::new(),
            refresh_generation: 0,
        }
    }

    /// Adds or replaces a GPO by GUID.
    pub fn add_gpo(&mut self, gpo: GroupPolicyObject) {
        if let Some(existing) = self
            .gpos
            .iter_mut()
            .find(|g| g.guid.eq_ignore_ascii_case(&gpo.guid))
        {
            *existing = gpo;
        } else {
            self.gpos.push(gpo);
        }
    }

    /// Removes a GPO by GUID.
    pub fn remove_gpo(&mut self, guid: &str) -> bool {
        let before = self.gpos.len();
        self.gpos.retain(|g| !g.guid.eq_ignore_ascii_case(guid));
        self.gpos.len() != before
    }

    /// Sets or clears `BlockInheritance` on a container scope (typically an OU or Domain).
    pub fn set_block_inheritance(&mut self, scope: GpoScope, block: bool) {
        if block {
            self.blocked_scopes.insert(scope);
        } else {
            self.blocked_scopes.remove(&scope);
        }
    }

    /// Parses a binary `.pol` (`PReg`) file and attaches its entries to the named GPO.
    pub fn import_pol(
        &mut self,
        guid: &str,
        target: GpoTarget,
        bytes: &[u8],
    ) -> Result<usize, PRegError> {
        let entries = parse_preg(bytes)?;
        let count = entries.len();
        if let Some(gpo) = self
            .gpos
            .iter_mut()
            .find(|g| g.guid.eq_ignore_ascii_case(guid))
        {
            match target {
                GpoTarget::Machine => gpo.machine_entries = entries,
                GpoTarget::User => gpo.user_entries = entries,
            }
            gpo.version = gpo.version.saturating_add(1);
        }
        Ok(count)
    }

    /// Exports a GPO's registry entries as a binary `.pol` (`PReg`) buffer.
    pub fn export_pol(&self, guid: &str, target: GpoTarget) -> Option<Vec<u8>> {
        let gpo = self
            .gpos
            .iter()
            .find(|g| g.guid.eq_ignore_ascii_case(guid))?;
        let entries = match target {
            GpoTarget::Machine => &gpo.machine_entries,
            GpoTarget::User => &gpo.user_entries,
        };
        Some(serialize_preg(entries))
    }

    fn ordered_applicable_gpos(&self, target: GpoTarget) -> Vec<&GroupPolicyObject> {
        let highest_blocked_rank = self.blocked_scopes.iter().map(GpoScope::rank).max();

        let mut normal: Vec<&GroupPolicyObject> = Vec::new();
        let mut enforced: Vec<&GroupPolicyObject> = Vec::new();

        for gpo in &self.gpos {
            if !gpo.flags.enabled {
                continue;
            }
            let section_enabled = match target {
                GpoTarget::Machine => gpo.machine_enabled,
                GpoTarget::User => gpo.user_enabled,
            };
            if !section_enabled {
                continue;
            }

            if gpo.flags.enforced {
                enforced.push(gpo);
            } else {
                if let Some(block_rank) = highest_blocked_rank
                    && gpo.scope.rank() < block_rank
                {
                    continue;
                }
                normal.push(gpo);
            }
        }

        // Application order (first applied = lowest precedence, last applied = winner):
        // 1. Non-enforced GPOs in LSDOU order (Local -> Site -> Domain -> OU0 -> OU1 ...).
        //    Within the same scope, higher link_order is applied first so link_order=1 wins.
        normal.sort_by(|a, b| {
            a.scope
                .rank()
                .cmp(&b.scope.rank())
                .then_with(|| a.scope.cmp(&b.scope))
                .then_with(|| b.link_order.cmp(&a.link_order))
                .then_with(|| a.guid.cmp(&b.guid))
        });

        // 2. Enforced GPOs override non-enforced GPOs, and higher-level containers override
        //    lower-level containers (Domain Enforced beats OU Enforced).
        enforced.sort_by(|a, b| {
            b.scope
                .rank()
                .cmp(&a.scope.rank())
                .then_with(|| b.scope.cmp(&a.scope))
                .then_with(|| b.link_order.cmp(&a.link_order))
                .then_with(|| a.guid.cmp(&b.guid))
        });

        normal.extend(enforced);
        normal
    }

    /// Returns the list of applied GPOs in LSDOU application order (`GetAppliedGPOList`).
    pub fn get_applied_gpo_list(&self, target: GpoTarget) -> Vec<AppliedGpoInfo> {
        self.ordered_applicable_gpos(target)
            .into_iter()
            .map(|g| AppliedGpoInfo {
                guid: g.guid.clone(),
                display_name: g.display_name.clone(),
                scope: g.scope.clone(),
                version: g.version,
                enforced: g.flags.enforced,
                link_order: g.link_order,
            })
            .collect()
    }

    /// Recomputes and applies the Resultant Set of Policy (`RefreshPolicyEx`).
    pub fn refresh_policy_ex(&mut self, is_machine: bool, flags: u32) -> RefreshPolicyResult {
        let target = if is_machine {
            GpoTarget::Machine
        } else {
            GpoTarget::User
        };
        let forced = (flags & RP_FORCE) != 0;

        let ordered: Vec<(String, Vec<PRegEntry>)> = self
            .ordered_applicable_gpos(target)
            .into_iter()
            .map(|g| {
                let entries = match target {
                    GpoTarget::Machine => g.machine_entries.clone(),
                    GpoTarget::User => g.user_entries.clone(),
                };
                (g.guid.clone(), entries)
            })
            .collect();

        let applied_count = ordered.len();
        let mut merged: BTreeMap<(String, String), EffectiveRegistryValue> = BTreeMap::new();

        for (guid, entries) in ordered {
            for entry in entries {
                let norm_key = entry.key.to_ascii_lowercase();
                if entry.value_name.eq_ignore_ascii_case("**delvals.") {
                    merged.retain(|(k, _), _| k != &norm_key);
                    continue;
                }
                if let Some(target_val) = strip_prefix_ignore_ascii_case(&entry.value_name, "**del.")
                {
                    merged.remove(&(norm_key, target_val.to_ascii_lowercase()));
                    continue;
                }
                let norm_val = entry.value_name.to_ascii_lowercase();
                merged.insert(
                    (norm_key, norm_val),
                    EffectiveRegistryValue {
                        key: entry.key,
                        value_name: entry.value_name,
                        reg_type: entry.reg_type,
                        data: entry.data,
                        source_gpo_guid: guid.clone(),
                    },
                );
            }
        }

        let effective_values_count = merged.len();
        match target {
            GpoTarget::Machine => self.machine_rsop = merged,
            GpoTarget::User => self.user_rsop = merged,
        }
        self.refresh_generation = self.refresh_generation.saturating_add(1);

        RefreshPolicyResult {
            target,
            forced,
            applied_count,
            effective_values_count,
            refresh_generation: self.refresh_generation,
        }
    }

    /// Looks up an effective registry policy value from the last `refresh_policy_ex` run.
    pub fn rsop_value(
        &self,
        target: GpoTarget,
        key: &str,
        value_name: &str,
    ) -> Option<&EffectiveRegistryValue> {
        let map = match target {
            GpoTarget::Machine => &self.machine_rsop,
            GpoTarget::User => &self.user_rsop,
        };
        map.get(&(key.to_ascii_lowercase(), value_name.to_ascii_lowercase()))
    }

    /// Returns all effective registry policy values for `target`.
    pub fn rsop_entries(&self, target: GpoTarget) -> Vec<&EffectiveRegistryValue> {
        let map = match target {
            GpoTarget::Machine => &self.machine_rsop,
            GpoTarget::User => &self.user_rsop,
        };
        map.values().collect()
    }
}

fn strip_prefix_ignore_ascii_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

// ============================================================================
// Windows Update Agent (wuauserv / wuapi.dll)
// ============================================================================

/// Policy mode governing [`WindowsUpdateAgent`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WuaPolicyMode {
    /// Default vibeOS mode: offline and disabled so VMs never stall or reboot.
    DisabledOffline,
    /// Reports available updates from the local catalog but does not auto-install.
    NotifyOnly,
    /// Allows download/install on explicit request, but never flags a reboot.
    AutoInstallNeverReboot,
}

/// WUAPI update classification (`UpdateType`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateType {
    Software,
    Driver,
}

impl UpdateType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Software => "Software",
            Self::Driver => "Driver",
        }
    }
}

/// MSRC severity level for an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateSeverity {
    Unspecified,
    Low,
    Moderate,
    Important,
    Critical,
}

/// WUAPI `UpdateOperation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateOperation {
    Installation,
    Uninstallation,
}

/// WUAPI `OperationResultCode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationResultCode {
    NotStarted = 0,
    InProgress = 1,
    Succeeded = 2,
    SucceededWithErrors = 3,
    Failed = 4,
    Aborted = 5,
}

/// Metadata for a Windows Update catalog item (`IUpdate`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateRecord {
    pub update_id: String,
    pub kb_article: String,
    pub title: String,
    pub description: String,
    pub update_type: UpdateType,
    pub severity: UpdateSeverity,
    pub is_installed: bool,
    pub is_hidden: bool,
    pub is_downloaded: bool,
    pub reboot_required: bool,
    pub size_bytes: u64,
}

/// An entry in the Windows Update history log (`IUpdateHistoryEntry`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateHistoryEntry {
    pub operation: UpdateOperation,
    pub result_code: OperationResultCode,
    pub hresult: u32,
    pub date_unix_secs: u64,
    pub title: String,
    pub description: String,
    pub update_id: String,
    pub client_application_id: String,
}

/// Result returned by [`UpdateSearcher::search`] (`ISearchResult`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    pub result_code: OperationResultCode,
    pub updates: Vec<UpdateRecord>,
    pub warnings: Vec<String>,
}

/// Errors returned by [`WindowsUpdateAgent`] and [`UpdateSearcher`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WuaError {
    ServiceDisabledOffline,
    InvalidCriteria(String),
    UpdateNotFound(String),
}

impl fmt::Display for WuaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ServiceDisabledOffline => {
                write!(f, "Windows Update is disabled by vibeOS offline policy")
            }
            Self::InvalidCriteria(c) => write!(f, "invalid WUAPI search criteria: {c}"),
            Self::UpdateNotFound(id) => write!(f, "update not found: {id}"),
        }
    }
}

impl std::error::Error for WuaError {}

/// WUAPI `IUpdateSession` handle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateSession {
    pub client_application_id: String,
    pub online: bool,
    pub policy_mode: WuaPolicyMode,
}

impl UpdateSession {
    /// Creates an [`UpdateSearcher`] bound to this session's policy and online state.
    pub fn create_update_searcher(&self) -> UpdateSearcher {
        UpdateSearcher {
            online: self.online,
            include_potentially_superseded: false,
            policy_mode: self.policy_mode,
        }
    }
}

/// WUAPI `IUpdateSearcher` supporting criteria expressions such as
/// `IsInstalled=0 and Type='Software'`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateSearcher {
    pub online: bool,
    pub include_potentially_superseded: bool,
    pub policy_mode: WuaPolicyMode,
}

impl UpdateSearcher {
    /// Searches the agent's update catalog using WUAPI criteria syntax.
    ///
    /// When `policy_mode` is [`WuaPolicyMode::DisabledOffline`], online queries for
    /// uninstalled updates return immediately with an empty list and an advisory
    /// warning so callers never stall waiting for Windows Update servers.
    pub fn search(
        &self,
        agent: &WindowsUpdateAgent,
        criteria: &str,
    ) -> Result<SearchResult, WuaError> {
        let trimmed = criteria.trim();
        let clauses = parse_wua_criteria(trimmed)?;

        let mut warnings = Vec::new();
        if self.policy_mode == WuaPolicyMode::DisabledOffline && self.online {
            warnings.push(
                "Windows Update is disabled by vibeOS offline policy; skipping online scan"
                    .to_string(),
            );
            // Only return already-installed records when offline policy blocks online discovery.
            let updates = agent
                .catalog
                .iter()
                .filter(|u| u.is_installed && eval_wua_criteria(u, &clauses))
                .cloned()
                .collect();
            return Ok(SearchResult {
                result_code: OperationResultCode::Succeeded,
                updates,
                warnings,
            });
        }

        let updates = agent
            .catalog
            .iter()
            .filter(|u| eval_wua_criteria(u, &clauses))
            .cloned()
            .collect();

        Ok(SearchResult {
            result_code: OperationResultCode::Succeeded,
            updates,
            warnings,
        })
    }

    pub fn get_total_history_count(&self, agent: &WindowsUpdateAgent) -> usize {
        agent.history.len()
    }

    pub fn query_history(
        &self,
        agent: &WindowsUpdateAgent,
        start_index: usize,
        count: usize,
    ) -> Vec<UpdateHistoryEntry> {
        agent
            .history
            .iter()
            .skip(start_index)
            .take(count)
            .cloned()
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum WuaPredicate {
    IsInstalled(bool),
    IsHidden(bool),
    IsDownloaded(bool),
    RebootRequired(bool),
    UpdateType(UpdateType),
}

/// Disjunctive normal form: outer Vec is OR, inner Vec is AND.
type WuaCriteriaDnf = Vec<Vec<WuaPredicate>>;

fn parse_wua_criteria(input: &str) -> Result<WuaCriteriaDnf, WuaError> {
    if input.is_empty() {
        return Ok(vec![Vec::new()]);
    }

    let mut dnf = Vec::new();
    for or_part in split_keyword_ci(input, " or ") {
        let mut conj = Vec::new();
        for and_part in split_keyword_ci(or_part, " and ") {
            let atom = and_part.trim().trim_matches(|c| c == '(' || c == ')').trim();
            if atom.is_empty() {
                return Err(WuaError::InvalidCriteria(input.to_string()));
            }
            conj.push(parse_wua_predicate(atom)?);
        }
        dnf.push(conj);
    }
    Ok(dnf)
}

fn split_keyword_ci<'a>(input: &'a str, kw: &str) -> Vec<&'a str> {
    let lower = input.to_ascii_lowercase();
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(kw) {
        let idx = search_from + rel;
        parts.push(&input[start..idx]);
        start = idx + kw.len();
        search_from = start;
    }
    parts.push(&input[start..]);
    parts
}

fn parse_wua_predicate(atom: &str) -> Result<WuaPredicate, WuaError> {
    let (lhs, rhs) = atom
        .split_once('=')
        .ok_or_else(|| WuaError::InvalidCriteria(atom.to_string()))?;
    let field = lhs.trim().to_ascii_lowercase();
    let val = rhs.trim();

    match field.as_str() {
        "isinstalled" => Ok(WuaPredicate::IsInstalled(parse_wua_bool(val, atom)?)),
        "ishidden" => Ok(WuaPredicate::IsHidden(parse_wua_bool(val, atom)?)),
        "isdownloaded" => Ok(WuaPredicate::IsDownloaded(parse_wua_bool(val, atom)?)),
        "rebootrequired" => Ok(WuaPredicate::RebootRequired(parse_wua_bool(val, atom)?)),
        "type" => {
            let unquoted = val.trim_matches('\'').trim_matches('"');
            if unquoted.eq_ignore_ascii_case("software") {
                Ok(WuaPredicate::UpdateType(UpdateType::Software))
            } else if unquoted.eq_ignore_ascii_case("driver") {
                Ok(WuaPredicate::UpdateType(UpdateType::Driver))
            } else {
                Err(WuaError::InvalidCriteria(atom.to_string()))
            }
        }
        _ => Err(WuaError::InvalidCriteria(atom.to_string())),
    }
}

fn parse_wua_bool(val: &str, atom: &str) -> Result<bool, WuaError> {
    if val == "0" || val.eq_ignore_ascii_case("false") {
        Ok(false)
    } else if val == "1" || val.eq_ignore_ascii_case("true") {
        Ok(true)
    } else {
        Err(WuaError::InvalidCriteria(atom.to_string()))
    }
}

fn eval_wua_criteria(update: &UpdateRecord, dnf: &WuaCriteriaDnf) -> bool {
    dnf.iter().any(|conj| {
        conj.iter().all(|pred| match pred {
            WuaPredicate::IsInstalled(b) => update.is_installed == *b,
            WuaPredicate::IsHidden(b) => update.is_hidden == *b,
            WuaPredicate::IsDownloaded(b) => update.is_downloaded == *b,
            WuaPredicate::RebootRequired(b) => update.reboot_required == *b,
            WuaPredicate::UpdateType(t) => update.update_type == *t,
        })
    })
}

/// Windows Update Agent service (`wuauserv` / `wuapi.dll`).
///
/// Defaults to [`WuaPolicyMode::DisabledOffline`] so Windows Update never stalls
/// boot or triggers unsolicited reboots inside a vibeOS VM.
#[derive(Debug, Clone)]
pub struct WindowsUpdateAgent {
    service_name: String,
    policy_mode: WuaPolicyMode,
    catalog: Vec<UpdateRecord>,
    history: Vec<UpdateHistoryEntry>,
    reboot_required: bool,
}

impl Default for WindowsUpdateAgent {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowsUpdateAgent {
    /// Creates a new Windows Update Agent in vibeOS offline-disabled mode.
    pub fn new() -> Self {
        let baseline_id = "f1a2b3c4-0001-4000-8000-000000000001".to_string();
        Self {
            service_name: "wuauserv".to_string(),
            policy_mode: WuaPolicyMode::DisabledOffline,
            catalog: vec![UpdateRecord {
                update_id: baseline_id.clone(),
                kb_article: "KB5034123".to_string(),
                title: "2024-01 Cumulative Update for Windows 11 Version 22H2 for x64-based Systems (KB5034123)".to_string(),
                description: "Baseline cumulative update pre-integrated in vibeOS image.".to_string(),
                update_type: UpdateType::Software,
                severity: UpdateSeverity::Important,
                is_installed: true,
                is_hidden: false,
                is_downloaded: true,
                reboot_required: false,
                size_bytes: 0,
            }],
            history: vec![UpdateHistoryEntry {
                operation: UpdateOperation::Installation,
                result_code: OperationResultCode::Succeeded,
                hresult: 0,
                date_unix_secs: 1_704_067_200,
                title: "2024-01 Cumulative Update for Windows 11 Version 22H2 for x64-based Systems (KB5034123)".to_string(),
                description: "Pre-integrated baseline image update.".to_string(),
                update_id: baseline_id,
                client_application_id: "vibeOS.ImageBuilder".to_string(),
            }],
            reboot_required: false,
        }
    }

    pub fn service_name(&self) -> &str {
        &self.service_name
    }

    pub fn policy_mode(&self) -> WuaPolicyMode {
        self.policy_mode
    }

    pub fn set_policy_mode(&mut self, mode: WuaPolicyMode) {
        self.policy_mode = mode;
        if matches!(
            mode,
            WuaPolicyMode::DisabledOffline | WuaPolicyMode::AutoInstallNeverReboot
        ) {
            self.reboot_required = false;
        }
    }

    /// Synchronizes WUA policy from the Machine RSoP of a [`GroupPolicyEngine`].
    pub fn apply_gpo(&mut self, gpo: &GroupPolicyEngine) {
        let au_key = r"Software\Policies\Microsoft\Windows\WindowsUpdate\AU";
        let no_auto_update = gpo
            .rsop_value(GpoTarget::Machine, au_key, "NoAutoUpdate")
            .and_then(EffectiveRegistryValue::as_dword)
            .unwrap_or(1);
        let no_auto_reboot = gpo
            .rsop_value(GpoTarget::Machine, au_key, "NoAutoRebootWithLoggedOnUsers")
            .and_then(EffectiveRegistryValue::as_dword)
            .unwrap_or(1);

        if no_auto_update != 0 {
            self.set_policy_mode(WuaPolicyMode::DisabledOffline);
        } else if no_auto_reboot != 0 {
            self.set_policy_mode(WuaPolicyMode::AutoInstallNeverReboot);
        } else {
            self.set_policy_mode(WuaPolicyMode::NotifyOnly);
        }
    }

    /// Creates a new `UpdateSession` (`CoCreateInstance(CLSID_UpdateSession)`).
    pub fn create_session(&self, client_application_id: &str) -> UpdateSession {
        UpdateSession {
            client_application_id: client_application_id.to_string(),
            online: self.policy_mode != WuaPolicyMode::DisabledOffline,
            policy_mode: self.policy_mode,
        }
    }

    /// Adds an update record to the local catalog.
    pub fn add_catalog_update(&mut self, update: UpdateRecord) {
        if let Some(existing) = self
            .catalog
            .iter_mut()
            .find(|u| u.update_id.eq_ignore_ascii_case(&update.update_id))
        {
            *existing = update;
        } else {
            self.catalog.push(update);
        }
    }

    /// Installs a catalog update by ID and appends an [`UpdateHistoryEntry`].
    ///
    /// Blocked when [`WuaPolicyMode::DisabledOffline`] is active. Never flags a
    /// pending VM reboot under `DisabledOffline` or `AutoInstallNeverReboot`.
    pub fn install_update(
        &mut self,
        update_id: &str,
        client_application_id: &str,
        date_unix_secs: u64,
    ) -> Result<OperationResultCode, WuaError> {
        if self.policy_mode == WuaPolicyMode::DisabledOffline {
            return Err(WuaError::ServiceDisabledOffline);
        }

        let record = self
            .catalog
            .iter_mut()
            .find(|u| u.update_id.eq_ignore_ascii_case(update_id))
            .ok_or_else(|| WuaError::UpdateNotFound(update_id.to_string()))?;

        record.is_downloaded = true;
        record.is_installed = true;
        let title = record.title.clone();
        let description = record.description.clone();
        let id = record.update_id.clone();

        if self.policy_mode != WuaPolicyMode::AutoInstallNeverReboot && record.reboot_required {
            self.reboot_required = true;
        }

        self.history.insert(
            0,
            UpdateHistoryEntry {
                operation: UpdateOperation::Installation,
                result_code: OperationResultCode::Succeeded,
                hresult: 0,
                date_unix_secs,
                title,
                description,
                update_id: id,
                client_application_id: client_application_id.to_string(),
            },
        );

        Ok(OperationResultCode::Succeeded)
    }

    pub fn history(&self) -> &[UpdateHistoryEntry] {
        &self.history
    }

    pub fn reboot_pending(&self) -> bool {
        self.reboot_required
    }
}
