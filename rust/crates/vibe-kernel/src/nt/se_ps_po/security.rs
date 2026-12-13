//! NT Security Reference Monitor (`Se*`): SIDs, SDDL parsing/formatting, ACE/ACL,
//! Security Descriptors, Access Tokens, privileges, mandatory integrity levels,
//! and exact NT `SeAccessCheck`.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::fmt;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_PRIVILEGE_NOT_HELD, STATUS_SUCCESS,
};

// ---- Access mask constants -----------------------------------------------------------

pub const GENERIC_READ: u32 = 0x8000_0000;
pub const GENERIC_WRITE: u32 = 0x4000_0000;
pub const GENERIC_EXECUTE: u32 = 0x2000_0000;
pub const GENERIC_ALL: u32 = 0x1000_0000;

pub const MAXIMUM_ALLOWED: u32 = 0x0200_0000;
pub const ACCESS_SYSTEM_SECURITY: u32 = 0x0100_0000;

pub const DELETE: u32 = 0x0001_0000;
pub const READ_CONTROL: u32 = 0x0002_0000;
pub const WRITE_DAC: u32 = 0x0004_0000;
pub const WRITE_OWNER: u32 = 0x0008_0000;
pub const SYNCHRONIZE: u32 = 0x0010_0000;

pub const STANDARD_RIGHTS_REQUIRED: u32 = DELETE | READ_CONTROL | WRITE_DAC | WRITE_OWNER;
pub const STANDARD_RIGHTS_ALL: u32 = STANDARD_RIGHTS_REQUIRED | SYNCHRONIZE;
pub const SPECIFIC_RIGHTS_ALL: u32 = 0x0000_FFFF;

// ---- ACE inheritance and audit flags -------------------------------------------------

pub const OBJECT_INHERIT_ACE: u8 = 0x01;
pub const CONTAINER_INHERIT_ACE: u8 = 0x02;
pub const NO_PROPAGATE_INHERIT_ACE: u8 = 0x04;
pub const INHERIT_ONLY_ACE: u8 = 0x08;
pub const INHERITED_ACE: u8 = 0x10;
pub const SUCCESSFUL_ACCESS_ACE_FLAG: u8 = 0x40;
pub const FAILED_ACCESS_ACE_FLAG: u8 = 0x80;

// ---- Mandatory integrity policy flags ------------------------------------------------

pub const SYSTEM_MANDATORY_LABEL_NO_WRITE_UP: u32 = 0x0000_0001;
pub const SYSTEM_MANDATORY_LABEL_NO_READ_UP: u32 = 0x0000_0002;
pub const SYSTEM_MANDATORY_LABEL_NO_EXECUTE_UP: u32 = 0x0000_0004;

// ---- Token group and privilege attributes --------------------------------------------

pub const SE_GROUP_MANDATORY: u32 = 0x0000_0001;
pub const SE_GROUP_ENABLED_BY_DEFAULT: u32 = 0x0000_0002;
pub const SE_GROUP_ENABLED: u32 = 0x0000_0004;
pub const SE_GROUP_OWNER: u32 = 0x0000_0008;
pub const SE_GROUP_USE_FOR_DENY_ONLY: u32 = 0x0000_0010;
pub const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
pub const SE_GROUP_INTEGRITY_ENABLED: u32 = 0x0000_0040;

pub const SE_PRIVILEGE_ENABLED_BY_DEFAULT: u32 = 0x0000_0001;
pub const SE_PRIVILEGE_ENABLED: u32 = 0x0000_0002;
pub const SE_PRIVILEGE_REMOVED: u32 = 0x0000_0004;

// ---- Security Descriptor control bits ------------------------------------------------

pub const SE_OWNER_DEFAULTED: u16 = 0x0001;
pub const SE_GROUP_DEFAULTED: u16 = 0x0002;
pub const SE_DACL_PRESENT: u16 = 0x0004;
pub const SE_DACL_DEFAULTED: u16 = 0x0008;
pub const SE_SACL_PRESENT: u16 = 0x0010;
pub const SE_SACL_DEFAULTED: u16 = 0x0020;
pub const SE_SELF_RELATIVE: u16 = 0x8000;

// ---- Mandatory Integrity Levels ------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u32)]
pub enum IntegrityLevel {
	Untrusted = 0,
	Low = 4096,
	Medium = 8192,
	High = 12288,
	System = 16384,
}

impl IntegrityLevel {
	pub const fn rid(self) -> u32 {
		self as u32
	}

	pub const fn from_rid(rid: u32) -> Option<Self> {
		match rid {
			0 => Some(Self::Untrusted),
			4096 => Some(Self::Low),
			8192 => Some(Self::Medium),
			12288 => Some(Self::High),
			16384 => Some(Self::System),
			_ => None,
		}
	}
}

// ---- Security Identifier (SID) -------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Sid {
	pub revision: u8,
	pub identifier_authority: [u8; 6],
	pub sub_authorities: Vec<u32>,
}

impl Sid {
	pub fn new(authority: u64, sub_authorities: &[u32]) -> Self {
		let bytes = authority.to_be_bytes();
		let mut id_auth = [0u8; 6];
		id_auth.copy_from_slice(&bytes[2..8]);
		Self {
			revision: 1,
			identifier_authority: id_auth,
			sub_authorities: sub_authorities.to_vec(),
		}
	}

	pub fn authority_value(&self) -> u64 {
		let mut buf = [0u8; 8];
		buf[2..8].copy_from_slice(&self.identifier_authority);
		u64::from_be_bytes(buf)
	}

	/// `S-1-5-18` (NT AUTHORITY\SYSTEM)
	pub fn system() -> Self {
		Self::new(5, &[18])
	}

	/// `S-1-5-19` (NT AUTHORITY\LOCAL SERVICE)
	pub fn local_service() -> Self {
		Self::new(5, &[19])
	}

	/// `S-1-5-20` (NT AUTHORITY\NETWORK SERVICE)
	pub fn network_service() -> Self {
		Self::new(5, &[20])
	}

	/// `S-1-5-32-544` (BUILTIN\Administrators)
	pub fn administrators() -> Self {
		Self::new(5, &[32, 544])
	}

	/// `S-1-5-32-545` (BUILTIN\Users)
	pub fn users() -> Self {
		Self::new(5, &[32, 545])
	}

	/// `S-1-1-0` (Everyone / World)
	pub fn everyone() -> Self {
		Self::new(1, &[0])
	}

	/// `S-1-5-11` (NT AUTHORITY\Authenticated Users)
	pub fn authenticated_users() -> Self {
		Self::new(5, &[11])
	}

	/// `S-1-16-<rid>` (Mandatory Integrity Label SID)
	pub fn integrity(level: IntegrityLevel) -> Self {
		Self::integrity_rid(level.rid())
	}

	/// `S-1-16-<rid>` for any integrity RID (0..=16384 or custom).
	pub fn integrity_rid(rid: u32) -> Self {
		Self::new(16, &[rid])
	}

	/// Returns the integrity RID if this SID is a Mandatory Label SID (`S-1-16-<rid>`).
	pub fn as_integrity_rid(&self) -> Option<u32> {
		if self.revision == 1
			&& self.identifier_authority == [0, 0, 0, 0, 0, 16]
			&& self.sub_authorities.len() == 1
		{
			Some(self.sub_authorities[0])
		} else {
			None
		}
	}

	/// Parses an SDDL SID string (`S-1-5-21-...`) or well-known two-letter SDDL alias
	/// (`SY`, `BA`, `BU`, `WD`, `AU`, `LS`, `NS`, `LW`, `ME`, `HI`, `SI`).
	pub fn from_sddl(s: &str) -> Option<Self> {
		let trimmed = s.trim();
		match trimmed {
			"SY" => return Some(Self::system()),
			"BA" => return Some(Self::administrators()),
			"BU" => return Some(Self::users()),
			"WD" => return Some(Self::everyone()),
			"AU" => return Some(Self::authenticated_users()),
			"LS" => return Some(Self::local_service()),
			"NS" => return Some(Self::network_service()),
			"LW" => return Some(Self::integrity(IntegrityLevel::Low)),
			"ME" => return Some(Self::integrity(IntegrityLevel::Medium)),
			"HI" => return Some(Self::integrity(IntegrityLevel::High)),
			"SI" => return Some(Self::integrity(IntegrityLevel::System)),
			_ => {}
		}

		let mut parts = trimmed.split('-');
		let prefix = parts.next()?;
		if !prefix.eq_ignore_ascii_case("S") {
			return None;
		}
		let rev_str = parts.next()?;
		let revision = rev_str.parse::<u8>().ok()?;
		if revision != 1 {
			return None;
		}
		let auth_str = parts.next()?;
		let authority = if let Some(hex) = auth_str
			.strip_prefix("0x")
			.or_else(|| auth_str.strip_prefix("0X"))
		{
			u64::from_str_radix(hex, 16).ok()?
		} else {
			auth_str.parse::<u64>().ok()?
		};
		if authority > 0x0000_FFFF_FFFF_FFFF {
			return None;
		}

		let mut sub_authorities = Vec::new();
		for part in parts {
			let sub = part.parse::<u32>().ok()?;
			sub_authorities.push(sub);
		}
		if sub_authorities.len() > 15 {
			return None;
		}
		Some(Self::new(authority, &sub_authorities))
	}

	/// Formats this SID in canonical SDDL string form (`S-1-<auth>-<sub0>-...`).
	pub fn to_sddl(&self) -> String {
		let auth = self.authority_value();
		let mut out = if auth <= u32::MAX as u64 {
			format!("S-{}-{}", self.revision, auth)
		} else {
			format!("S-{}-0x{:x}", self.revision, auth)
		};
		for sub in &self.sub_authorities {
			out.push('-');
			out.push_str(&sub.to_string());
		}
		out
	}

	/// Encodes this SID into the binary NT `SID` wire format.
	pub fn to_bytes(&self) -> Vec<u8> {
		let count = self.sub_authorities.len().min(u8::MAX as usize);
		let mut out = Vec::with_capacity(8 + count * 4);
		out.push(self.revision);
		out.push(count as u8);
		out.extend_from_slice(&self.identifier_authority);
		for &sub in &self.sub_authorities[..count] {
			out.extend_from_slice(&sub.to_le_bytes());
		}
		out
	}

	/// Decodes a binary NT `SID` structure.
	pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
		if bytes.len() < 8 {
			return None;
		}
		let revision = bytes[0];
		let count = bytes[1] as usize;
		if bytes.len() < 8 + count * 4 {
			return None;
		}
		let mut id_auth = [0u8; 6];
		id_auth.copy_from_slice(&bytes[2..8]);
		let mut sub_authorities = Vec::with_capacity(count);
		for i in 0..count {
			let off = 8 + i * 4;
			sub_authorities.push(u32::from_le_bytes([
				bytes[off],
				bytes[off + 1],
				bytes[off + 2],
				bytes[off + 3],
			]));
		}
		Some(Self {
			revision,
			identifier_authority: id_auth,
			sub_authorities,
		})
	}
}

impl fmt::Display for Sid {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.write_str(&self.to_sddl())
	}
}

// ---- ACE, ACL, and Security Descriptor -----------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum AceType {
	AccessAllowed = 0x00,
	AccessDenied = 0x01,
	SystemAudit = 0x02,
	SystemMandatoryLabel = 0x11,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ace {
	pub ace_type: AceType,
	pub flags: u8,
	pub mask: u32,
	pub sid: Sid,
}

impl Ace {
	pub fn access_allowed(sid: Sid, mask: u32, flags: u8) -> Self {
		Self {
			ace_type: AceType::AccessAllowed,
			flags,
			mask,
			sid,
		}
	}

	pub fn access_denied(sid: Sid, mask: u32, flags: u8) -> Self {
		Self {
			ace_type: AceType::AccessDenied,
			flags,
			mask,
			sid,
		}
	}

	pub fn system_audit(sid: Sid, mask: u32, flags: u8) -> Self {
		Self {
			ace_type: AceType::SystemAudit,
			flags,
			mask,
			sid,
		}
	}

	pub fn mandatory_label(level: IntegrityLevel, policy_mask: u32, flags: u8) -> Self {
		Self {
			ace_type: AceType::SystemMandatoryLabel,
			flags,
			mask: policy_mask,
			sid: Sid::integrity(level),
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Acl {
	pub revision: u8,
	pub aces: Vec<Ace>,
}

impl Default for Acl {
	fn default() -> Self {
		Self::new()
	}
}

impl Acl {
	pub fn new() -> Self {
		Self {
			revision: 2,
			aces: Vec::new(),
		}
	}

	pub fn push(&mut self, ace: Ace) {
		self.aces.push(ace);
	}

	pub fn add_access_allowed(&mut self, sid: Sid, mask: u32, flags: u8) {
		self.aces.push(Ace::access_allowed(sid, mask, flags));
	}

	pub fn add_access_denied(&mut self, sid: Sid, mask: u32, flags: u8) {
		self.aces.push(Ace::access_denied(sid, mask, flags));
	}

	pub fn add_system_audit(&mut self, sid: Sid, mask: u32, flags: u8) {
		self.aces.push(Ace::system_audit(sid, mask, flags));
	}

	pub fn add_mandatory_label(&mut self, level: IntegrityLevel, policy_mask: u32, flags: u8) {
		self.aces.push(Ace::mandatory_label(level, policy_mask, flags));
	}
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SecurityDescriptor {
	pub control: u16,
	pub owner: Option<Sid>,
	pub group: Option<Sid>,
	pub dacl: Option<Acl>,
	pub sacl: Option<Acl>,
}

impl SecurityDescriptor {
	pub fn new(owner: Option<Sid>, group: Option<Sid>, dacl: Option<Acl>, sacl: Option<Acl>) -> Self {
		let mut control = 0u16;
		if dacl.is_some() {
			control |= SE_DACL_PRESENT;
		}
		if sacl.is_some() {
			control |= SE_SACL_PRESENT;
		}
		Self {
			control,
			owner,
			group,
			dacl,
			sacl,
		}
	}

	/// Extracts the first active `SystemMandatoryLabel` ACE from the SACL as `(label_rid, policy)`.
	pub fn mandatory_label(&self) -> Option<(u32, u32)> {
		let sacl = self.sacl.as_ref()?;
		for ace in &sacl.aces {
			if ace.ace_type == AceType::SystemMandatoryLabel && (ace.flags & INHERIT_ONLY_ACE) == 0 {
				if let Some(rid) = ace.sid.as_integrity_rid() {
					return Some((rid, ace.mask));
				}
			}
		}
		None
	}
}

// ---- Privileges and Access Tokens ----------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum Privilege {
	SeAssignPrimaryTokenPrivilege = 3,
	SeIncreaseQuotaPrivilege = 5,
	SeTcbPrivilege = 7,
	SeSecurityPrivilege = 8,
	SeTakeOwnershipPrivilege = 9,
	SeLoadDriverPrivilege = 10,
	SeBackupPrivilege = 17,
	SeRestorePrivilege = 18,
	SeShutdownPrivilege = 19,
	SeDebugPrivilege = 20,
	SeChangeNotifyPrivilege = 23,
	SeImpersonatePrivilege = 29,
}

impl Privilege {
	pub const fn luid(self) -> u32 {
		self as u32
	}

	pub const fn name(self) -> &'static str {
		match self {
			Self::SeAssignPrimaryTokenPrivilege => "SeAssignPrimaryTokenPrivilege",
			Self::SeIncreaseQuotaPrivilege => "SeIncreaseQuotaPrivilege",
			Self::SeTcbPrivilege => "SeTcbPrivilege",
			Self::SeSecurityPrivilege => "SeSecurityPrivilege",
			Self::SeTakeOwnershipPrivilege => "SeTakeOwnershipPrivilege",
			Self::SeLoadDriverPrivilege => "SeLoadDriverPrivilege",
			Self::SeBackupPrivilege => "SeBackupPrivilege",
			Self::SeRestorePrivilege => "SeRestorePrivilege",
			Self::SeShutdownPrivilege => "SeShutdownPrivilege",
			Self::SeDebugPrivilege => "SeDebugPrivilege",
			Self::SeChangeNotifyPrivilege => "SeChangeNotifyPrivilege",
			Self::SeImpersonatePrivilege => "SeImpersonatePrivilege",
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenGroup {
	pub sid: Sid,
	pub attributes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenPrivilege {
	pub privilege: Privilege,
	pub attributes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SecurityImpersonationLevel {
	Anonymous = 0,
	Identification = 1,
	Impersonation = 2,
	Delegation = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenType {
	Primary,
	Impersonation(SecurityImpersonationLevel),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessToken {
	pub token_id: u64,
	pub authentication_id: u64,
	pub user: Sid,
	pub primary_group: Sid,
	pub groups: Vec<TokenGroup>,
	pub privileges: Vec<TokenPrivilege>,
	pub integrity_level: IntegrityLevel,
	pub token_type: TokenType,
}

impl AccessToken {
	/// Builds a `LOCAL SYSTEM` primary token with full privileges and `System` integrity.
	pub fn system() -> Self {
		let sys = Sid::system();
		let admins = Sid::administrators();
		Self {
			token_id: 1,
			authentication_id: 0x3E7,
			user: sys,
			primary_group: admins.clone(),
			groups: vec![
				TokenGroup {
					sid: admins,
					attributes: SE_GROUP_MANDATORY
						| SE_GROUP_ENABLED_BY_DEFAULT
						| SE_GROUP_ENABLED
						| SE_GROUP_OWNER,
				},
				TokenGroup {
					sid: Sid::authenticated_users(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::everyone(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::integrity(IntegrityLevel::System),
					attributes: SE_GROUP_INTEGRITY | SE_GROUP_INTEGRITY_ENABLED,
				},
			],
			privileges: vec![
				TokenPrivilege {
					privilege: Privilege::SeTcbPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeDebugPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeShutdownPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeBackupPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeRestorePrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeImpersonatePrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeTakeOwnershipPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeSecurityPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeAssignPrimaryTokenPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
			],
			integrity_level: IntegrityLevel::System,
			token_type: TokenType::Primary,
		}
	}

	/// Builds an elevated Administrator primary token (`High` integrity).
	pub fn administrator(user_sid: Sid) -> Self {
		let admins = Sid::administrators();
		Self {
			token_id: 2,
			authentication_id: 0x1000,
			user: user_sid,
			primary_group: admins.clone(),
			groups: vec![
				TokenGroup {
					sid: admins,
					attributes: SE_GROUP_MANDATORY
						| SE_GROUP_ENABLED_BY_DEFAULT
						| SE_GROUP_ENABLED
						| SE_GROUP_OWNER,
				},
				TokenGroup {
					sid: Sid::users(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::authenticated_users(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::everyone(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::integrity(IntegrityLevel::High),
					attributes: SE_GROUP_INTEGRITY | SE_GROUP_INTEGRITY_ENABLED,
				},
			],
			privileges: vec![
				TokenPrivilege {
					privilege: Privilege::SeDebugPrivilege,
					attributes: 0,
				},
				TokenPrivilege {
					privilege: Privilege::SeShutdownPrivilege,
					attributes: 0,
				},
				TokenPrivilege {
					privilege: Privilege::SeBackupPrivilege,
					attributes: 0,
				},
				TokenPrivilege {
					privilege: Privilege::SeRestorePrivilege,
					attributes: 0,
				},
				TokenPrivilege {
					privilege: Privilege::SeImpersonatePrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeTakeOwnershipPrivilege,
					attributes: 0,
				},
				TokenPrivilege {
					privilege: Privilege::SeSecurityPrivilege,
					attributes: 0,
				},
			],
			integrity_level: IntegrityLevel::High,
			token_type: TokenType::Primary,
		}
	}

	/// Builds a standard non-elevated user primary token (`Medium` integrity).
	pub fn standard_user(user_sid: Sid) -> Self {
		let users = Sid::users();
		Self {
			token_id: 3,
			authentication_id: 0x2000,
			user: user_sid,
			primary_group: users.clone(),
			groups: vec![
				TokenGroup {
					sid: users,
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::authenticated_users(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::everyone(),
					attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
				},
				TokenGroup {
					sid: Sid::integrity(IntegrityLevel::Medium),
					attributes: SE_GROUP_INTEGRITY | SE_GROUP_INTEGRITY_ENABLED,
				},
			],
			privileges: vec![
				TokenPrivilege {
					privilege: Privilege::SeChangeNotifyPrivilege,
					attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
				},
				TokenPrivilege {
					privilege: Privilege::SeShutdownPrivilege,
					attributes: 0,
				},
			],
			integrity_level: IntegrityLevel::Medium,
			token_type: TokenType::Primary,
		}
	}

	/// Returns true if the token holds `priv_id` and it is currently enabled.
	pub fn has_enabled_privilege(&self, priv_id: Privilege) -> bool {
		self.privileges.iter().any(|p| {
			p.privilege == priv_id
				&& (p.attributes & SE_PRIVILEGE_ENABLED) != 0
				&& (p.attributes & SE_PRIVILEGE_REMOVED) == 0
		})
	}

	/// Enables a privilege that is present in the token. Returns `false` if not held.
	pub fn enable_privilege(&mut self, priv_id: Privilege) -> bool {
		for p in &mut self.privileges {
			if p.privilege == priv_id && (p.attributes & SE_PRIVILEGE_REMOVED) == 0 {
				p.attributes |= SE_PRIVILEGE_ENABLED;
				return true;
			}
		}
		false
	}

	/// Disables a privilege in the token. Returns `false` if not held.
	pub fn disable_privilege(&mut self, priv_id: Privilege) -> bool {
		for p in &mut self.privileges {
			if p.privilege == priv_id {
				p.attributes &= !SE_PRIVILEGE_ENABLED;
				return true;
			}
		}
		false
	}

	/// Sets the token integrity level and updates its integrity group entry.
	pub fn set_integrity_level(&mut self, level: IntegrityLevel) {
		self.integrity_level = level;
		let sid = Sid::integrity(level);
		for g in &mut self.groups {
			if (g.attributes & SE_GROUP_INTEGRITY) != 0 {
				g.sid = sid;
				return;
			}
		}
		self.groups.push(TokenGroup {
			sid,
			attributes: SE_GROUP_INTEGRITY | SE_GROUP_INTEGRITY_ENABLED,
		});
	}

	/// Matches SID for an `AccessAllowed` ACE (user SID, or enabled non-deny-only group).
	pub fn matches_sid_for_allow(&self, sid: &Sid) -> bool {
		if &self.user == sid {
			return true;
		}
		self.groups.iter().any(|g| {
			&g.sid == sid
				&& (g.attributes & SE_GROUP_ENABLED) != 0
				&& (g.attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0
		})
	}

	/// Matches SID for an `AccessDenied` ACE (user SID, enabled group, or deny-only group).
	pub fn matches_sid_for_deny(&self, sid: &Sid) -> bool {
		if &self.user == sid {
			return true;
		}
		self.groups.iter().any(|g| {
			&g.sid == sid
				&& ((g.attributes & SE_GROUP_ENABLED) != 0
					|| (g.attributes & SE_GROUP_USE_FOR_DENY_ONLY) != 0)
		})
	}

	/// Returns true if the token represents the owner SID of an object.
	pub fn is_owner(&self, owner: &Sid) -> bool {
		if &self.user == owner {
			return true;
		}
		self.groups.iter().any(|g| {
			&g.sid == owner
				&& (g.attributes & SE_GROUP_OWNER) != 0
				&& (g.attributes & SE_GROUP_ENABLED) != 0
				&& (g.attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0
		})
	}

	/// Duplicates this token into a new `Primary` or `Impersonation` token with a fresh ID.
	pub fn duplicate(&self, new_type: TokenType, new_token_id: u64) -> Result<Self, u32> {
		if let TokenType::Impersonation(src_level) = self.token_type {
			if let TokenType::Impersonation(dst_level) = new_type {
				if dst_level > src_level {
					return Err(STATUS_ACCESS_DENIED);
				}
			} else if src_level < SecurityImpersonationLevel::Impersonation {
				return Err(STATUS_ACCESS_DENIED);
			}
		}
		let mut copy = self.clone();
		copy.token_id = new_token_id;
		copy.token_type = new_type;
		Ok(copy)
	}

	/// Creates an impersonation token on behalf of `caller`, enforcing `SeImpersonatePrivilege`
	/// when impersonating a different principal at `Impersonation` or `Delegation` level.
	pub fn impersonate_for_caller(
		&self,
		caller: &AccessToken,
		level: SecurityImpersonationLevel,
		new_token_id: u64,
	) -> Result<Self, u32> {
		let same_user = caller.user == self.user && caller.integrity_level >= self.integrity_level;
		let effective_level = if level >= SecurityImpersonationLevel::Impersonation
			&& !same_user
			&& !caller.has_enabled_privilege(Privilege::SeImpersonatePrivilege)
		{
			// NT downgrades impersonation to Identification when SeImpersonatePrivilege is absent.
			SecurityImpersonationLevel::Identification
		} else {
			level
		};
		self.duplicate(TokenType::Impersonation(effective_level), new_token_id)
	}
}

// ---- Generic Mapping & SeAccessCheck -------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GenericMapping {
	pub generic_read: u32,
	pub generic_write: u32,
	pub generic_execute: u32,
	pub generic_all: u32,
}

impl GenericMapping {
	/// Standard NT file object generic mapping.
	pub const fn file_default() -> Self {
		Self {
			generic_read: READ_CONTROL | SYNCHRONIZE | 0x0089,
			generic_write: READ_CONTROL | SYNCHRONIZE | 0x0116,
			generic_execute: READ_CONTROL | SYNCHRONIZE | 0x00A0,
			generic_all: STANDARD_RIGHTS_REQUIRED | SYNCHRONIZE | 0x01FF,
		}
	}

	/// Standard NT registry key generic mapping.
	pub const fn key_default() -> Self {
		Self {
			generic_read: READ_CONTROL | 0x0019,
			generic_write: READ_CONTROL | 0x0006,
			generic_execute: READ_CONTROL | 0x0019,
			generic_all: STANDARD_RIGHTS_REQUIRED | 0x003F,
		}
	}

	/// Expands `GENERIC_READ`, `GENERIC_WRITE`, `GENERIC_EXECUTE`, and `GENERIC_ALL` into
	/// specific + standard rights and strips the generic bits (`RtlMapGenericMask`).
	pub const fn map_mask(&self, mut mask: u32) -> u32 {
		if (mask & GENERIC_READ) != 0 {
			mask |= self.generic_read;
		}
		if (mask & GENERIC_WRITE) != 0 {
			mask |= self.generic_write;
		}
		if (mask & GENERIC_EXECUTE) != 0 {
			mask |= self.generic_execute;
		}
		if (mask & GENERIC_ALL) != 0 {
			mask |= self.generic_all;
		}
		mask & !(GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE | GENERIC_ALL)
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccessCheckResult {
	pub granted_access: u32,
	pub status: u32,
	pub audit_triggered: bool,
}

/// Evaluates NT access control (`SeAccessCheck`):
/// 1. Expands generic rights via `generic_mapping`.
/// 2. Enforces `ACCESS_SYSTEM_SECURITY` (`SeSecurityPrivilege`).
/// 3. Enforces Mandatory Integrity Control (MIC) from `sd.sacl` (default Medium + NoWriteUp).
/// 4. Applies owner implicit rights (`READ_CONTROL | WRITE_DAC`) and `SeTakeOwnershipPrivilege`.
/// 5. Evaluates ordered DACL ACEs (deny/allow accumulation without retroactive revocation).
/// 6. Supports `MAXIMUM_ALLOWED` and SACL `SystemAudit` detection.
pub fn se_access_check(
	sd: &SecurityDescriptor,
	token: &AccessToken,
	desired_access: u32,
	generic_mapping: &GenericMapping,
) -> AccessCheckResult {
	// Identification/Anonymous impersonation tokens cannot be used for object access checks.
	if let TokenType::Impersonation(level) = token.token_type {
		if level < SecurityImpersonationLevel::Impersonation {
			return AccessCheckResult {
				granted_access: 0,
				status: STATUS_ACCESS_DENIED,
				audit_triggered: evaluate_audit(sd, token, desired_access, false),
			};
		}
	}

	let wants_maximum = (desired_access & MAXIMUM_ALLOWED) != 0;
	let explicit_desired = generic_mapping.map_mask(desired_access & !MAXIMUM_ALLOWED);

	// ACCESS_SYSTEM_SECURITY always requires SeSecurityPrivilege.
	if (explicit_desired & ACCESS_SYSTEM_SECURITY) != 0
		&& !token.has_enabled_privilege(Privilege::SeSecurityPrivilege)
	{
		return AccessCheckResult {
			granted_access: 0,
			status: STATUS_PRIVILEGE_NOT_HELD,
			audit_triggered: evaluate_audit(sd, token, explicit_desired, false),
		};
	}

	// Mandatory Integrity Control (MIC): default object level is Medium with NO_WRITE_UP.
	let (object_label_rid, label_policy) = sd
		.mandatory_label()
		.unwrap_or((IntegrityLevel::Medium.rid(), SYSTEM_MANDATORY_LABEL_NO_WRITE_UP));

	let mut mic_blocked = 0u32;
	if token.integrity_level.rid() < object_label_rid {
		if (label_policy & SYSTEM_MANDATORY_LABEL_NO_WRITE_UP) != 0 {
			mic_blocked |= (generic_mapping.generic_write & !READ_CONTROL & !SYNCHRONIZE)
				| WRITE_DAC
				| WRITE_OWNER
				| DELETE
				| ACCESS_SYSTEM_SECURITY;
		}
		if (label_policy & SYSTEM_MANDATORY_LABEL_NO_READ_UP) != 0 {
			mic_blocked |= (generic_mapping.generic_read & !SYNCHRONIZE) | READ_CONTROL;
		}
		if (label_policy & SYSTEM_MANDATORY_LABEL_NO_EXECUTE_UP) != 0 {
			mic_blocked |= generic_mapping.generic_execute & !READ_CONTROL & !SYNCHRONIZE;
		}
	}

	// If explicit rights collide with MIC policy, deny immediately.
	if (explicit_desired & mic_blocked) != 0 {
		return AccessCheckResult {
			granted_access: 0,
			status: STATUS_ACCESS_DENIED,
			audit_triggered: evaluate_audit(sd, token, explicit_desired, false),
		};
	}

	// Implicit rights from object ownership and SeTakeOwnershipPrivilege.
	let mut implicit_granted = 0u32;
	if let Some(owner) = &sd.owner {
		if token.is_owner(owner) {
			implicit_granted |= READ_CONTROL | WRITE_DAC;
		}
	}
	if token.has_enabled_privilege(Privilege::SeTakeOwnershipPrivilege) {
		implicit_granted |= WRITE_OWNER;
	}
	if (explicit_desired & ACCESS_SYSTEM_SECURITY) != 0 {
		// Already verified SeSecurityPrivilege above.
		implicit_granted |= ACCESS_SYSTEM_SECURITY;
	}

	// DACL evaluation.
	let (dacl_granted, dacl_denied) = match &sd.dacl {
		None => {
			// NULL DACL grants all rights.
			let all = generic_mapping.generic_all | STANDARD_RIGHTS_ALL;
			(all, 0u32)
		}
		Some(dacl) => {
			let mut granted = 0u32;
			let mut denied = 0u32;
			for ace in &dacl.aces {
				if (ace.flags & INHERIT_ONLY_ACE) != 0 {
					continue;
				}
				match ace.ace_type {
					AceType::AccessDenied => {
						if token.matches_sid_for_deny(&ace.sid) {
							let mask = generic_mapping.map_mask(ace.mask);
							denied |= mask & !granted;
							if !wants_maximum && (explicit_desired & denied) != 0 {
								return AccessCheckResult {
									granted_access: 0,
									status: STATUS_ACCESS_DENIED,
									audit_triggered: evaluate_audit(
										sd,
										token,
										explicit_desired,
										false,
									),
								};
							}
						}
					}
					AceType::AccessAllowed => {
						if token.matches_sid_for_allow(&ace.sid) {
							let mask = generic_mapping.map_mask(ace.mask);
							granted |= mask & !denied;
						}
					}
					AceType::SystemAudit | AceType::SystemMandatoryLabel => {}
				}
			}
			(granted, denied)
		}
	};

	let total_granted = ((dacl_granted | (implicit_granted & !dacl_denied)) & !mic_blocked)
		| (implicit_granted & ACCESS_SYSTEM_SECURITY);

	if wants_maximum {
		// If additional explicit bits were requested alongside MAXIMUM_ALLOWED, all must be granted.
		if (explicit_desired & !total_granted) != 0 || total_granted == 0 {
			return AccessCheckResult {
				granted_access: 0,
				status: STATUS_ACCESS_DENIED,
				audit_triggered: evaluate_audit(sd, token, explicit_desired, false),
			};
		}
		return AccessCheckResult {
			granted_access: total_granted,
			status: STATUS_SUCCESS,
			audit_triggered: evaluate_audit(sd, token, total_granted, true),
		};
	}

	if explicit_desired == 0 {
		return AccessCheckResult {
			granted_access: 0,
			status: STATUS_SUCCESS,
			audit_triggered: false,
		};
	}

	if (explicit_desired & !total_granted) == 0 {
		AccessCheckResult {
			granted_access: explicit_desired,
			status: STATUS_SUCCESS,
			audit_triggered: evaluate_audit(sd, token, explicit_desired, true),
		}
	} else {
		AccessCheckResult {
			granted_access: 0,
			status: STATUS_ACCESS_DENIED,
			audit_triggered: evaluate_audit(sd, token, explicit_desired, false),
		}
	}
}

fn evaluate_audit(
	sd: &SecurityDescriptor,
	token: &AccessToken,
	access_mask: u32,
	succeeded: bool,
) -> bool {
	let Some(sacl) = &sd.sacl else {
		return false;
	};
	let flag = if succeeded {
		SUCCESSFUL_ACCESS_ACE_FLAG
	} else {
		FAILED_ACCESS_ACE_FLAG
	};
	for ace in &sacl.aces {
		if ace.ace_type == AceType::SystemAudit
			&& (ace.flags & INHERIT_ONLY_ACE) == 0
			&& (ace.flags & flag) != 0
			&& (ace.mask & access_mask) != 0
			&& token.matches_sid_for_deny(&ace.sid)
		{
			return true;
		}
	}
	false
}

/// Checks whether `token` holds an enabled `privilege` (`SeSinglePrivilegeCheck`).
///
/// Exact NT semantics:
/// - Kernel-mode callers (`previous_mode_kernel == true`) always pass.
/// - Impersonation tokens below `SecurityImpersonationLevel::Impersonation` fail.
/// - Otherwise returns `token.has_enabled_privilege(privilege)`.
pub fn se_single_privilege_check(
	privilege: Privilege,
	token: &AccessToken,
	previous_mode_kernel: bool,
) -> bool {
	if previous_mode_kernel {
		return true;
	}
	if let TokenType::Impersonation(level) = token.token_type {
		if level < SecurityImpersonationLevel::Impersonation {
			return false;
		}
	}
	token.has_enabled_privilege(privilege)
}

/// Checks a set of privileges against `token` (`SePrivilegeCheck`).
///
/// When `all_required` is `true`, every privilege in `required` must be enabled;
/// otherwise at least one enabled privilege suffices.
pub fn se_privilege_check(
	required: &[Privilege],
	all_required: bool,
	token: &AccessToken,
	previous_mode_kernel: bool,
) -> bool {
	if previous_mode_kernel {
		return true;
	}
	if let TokenType::Impersonation(level) = token.token_type {
		if level < SecurityImpersonationLevel::Impersonation {
			return false;
		}
	}
	if required.is_empty() {
		return true;
	}
	if all_required {
		required.iter().all(|&p| token.has_enabled_privilege(p))
	} else {
		required.iter().any(|&p| token.has_enabled_privilege(p))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn sid_sddl_and_binary_roundtrip() {
		let domain_user = Sid::from_sddl("S-1-5-21-3623811015-3361044348-30300820-1013").unwrap();
		assert_eq!(
			domain_user.to_sddl(),
			"S-1-5-21-3623811015-3361044348-30300820-1013"
		);
		let raw = domain_user.to_bytes();
		assert_eq!(Sid::from_bytes(&raw).unwrap(), domain_user);

		assert_eq!(Sid::from_sddl("SY").unwrap(), Sid::system());
		assert_eq!(Sid::from_sddl("BA").unwrap(), Sid::administrators());
		assert_eq!(Sid::from_sddl("WD").unwrap(), Sid::everyone());
		assert_eq!(Sid::from_sddl("HI").unwrap(), Sid::integrity(IntegrityLevel::High));
		assert_eq!(Sid::integrity(IntegrityLevel::Medium).to_sddl(), "S-1-16-8192");
	}

	#[test]
	fn se_access_check_ordered_deny_allow_and_generic_mapping() {
		let mapping = GenericMapping::file_default();
		let user_sid = Sid::from_sddl("S-1-5-21-100-200-300-1001").unwrap();
		let token = AccessToken::standard_user(user_sid.clone());

		let mut dacl = Acl::new();
		// Deny specific file write bits (0x0116) to this user, allow read+write to Users.
		dacl.add_access_denied(user_sid.clone(), 0x0116, 0);
		dacl.add_access_allowed(Sid::users(), GENERIC_READ | GENERIC_WRITE, 0);

		let sd = SecurityDescriptor::new(
			Some(Sid::administrators()),
			Some(Sid::administrators()),
			Some(dacl),
			None,
		);

		let read_res = se_access_check(&sd, &token, GENERIC_READ, &mapping);
		assert_eq!(read_res.status, STATUS_SUCCESS);
		assert_eq!(read_res.granted_access, mapping.generic_read);

		let write_res = se_access_check(&sd, &token, GENERIC_WRITE, &mapping);
		assert_eq!(write_res.status, STATUS_ACCESS_DENIED);

		let max_res = se_access_check(&sd, &token, MAXIMUM_ALLOWED, &mapping);
		assert_eq!(max_res.status, STATUS_SUCCESS);
		assert_eq!(max_res.granted_access & 0x0116, 0);
		assert_eq!(max_res.granted_access & 0x0089, 0x0089);

		// Earlier Allow ACE is not retroactively revoked by a subsequent Deny ACE.
		let mut ordered_dacl = Acl::new();
		ordered_dacl.add_access_allowed(user_sid.clone(), GENERIC_READ, 0);
		ordered_dacl.add_access_denied(Sid::users(), GENERIC_ALL, 0);
		let sd2 = SecurityDescriptor::new(None, None, Some(ordered_dacl), None);
		assert_eq!(
			se_access_check(&sd2, &token, GENERIC_READ, &mapping).status,
			STATUS_SUCCESS
		);
		assert_eq!(
			se_access_check(&sd2, &token, GENERIC_WRITE, &mapping).status,
			STATUS_ACCESS_DENIED
		);
	}

	#[test]
	fn se_access_check_enforces_mandatory_integrity_and_audit() {
		let mapping = GenericMapping::file_default();
		let user_sid = Sid::from_sddl("S-1-5-21-1-2-3-1005").unwrap();
		let mut low_token = AccessToken::standard_user(user_sid.clone());
		low_token.set_integrity_level(IntegrityLevel::Low);

		let mut dacl = Acl::new();
		dacl.add_access_allowed(Sid::everyone(), GENERIC_ALL, 0);

		let mut sacl = Acl::new();
		sacl.add_mandatory_label(
			IntegrityLevel::High,
			SYSTEM_MANDATORY_LABEL_NO_WRITE_UP | SYSTEM_MANDATORY_LABEL_NO_READ_UP,
			0,
		);
		sacl.add_system_audit(Sid::everyone(), 0xFFFF_FFFF, FAILED_ACCESS_ACE_FLAG);

		let sd = SecurityDescriptor::new(
			Some(Sid::administrators()),
			None,
			Some(dacl),
			Some(sacl),
		);

		// Low integrity token is blocked from both reading and writing High object.
		let res = se_access_check(&sd, &low_token, GENERIC_READ, &mapping);
		assert_eq!(res.status, STATUS_ACCESS_DENIED);
		assert!(res.audit_triggered);

		// High integrity token succeeds.
		let admin = AccessToken::administrator(user_sid);
		let ok = se_access_check(&sd, &admin, GENERIC_READ | GENERIC_WRITE, &mapping);
		assert_eq!(ok.status, STATUS_SUCCESS);
		assert!(!ok.audit_triggered);
	}

	#[test]
	fn token_impersonation_and_privilege_checks() {
		let user_a = Sid::from_sddl("S-1-5-21-1-2-3-1001").unwrap();
		let user_b = Sid::from_sddl("S-1-5-21-1-2-3-1002").unwrap();
		let caller = AccessToken::standard_user(user_a);
		let target = AccessToken::administrator(user_b);

		// Standard user without SeImpersonatePrivilege gets downgraded to Identification.
		let imp = target
			.impersonate_for_caller(&caller, SecurityImpersonationLevel::Impersonation, 99)
			.unwrap();
		assert_eq!(
			imp.token_type,
			TokenType::Impersonation(SecurityImpersonationLevel::Identification)
		);

		// Identification token cannot pass SeAccessCheck.
		let sd = SecurityDescriptor::new(None, None, None, None);
		let res = se_access_check(&sd, &imp, GENERIC_READ, &GenericMapping::file_default());
		assert_eq!(res.status, STATUS_ACCESS_DENIED);

		// SYSTEM has SeImpersonatePrivilege and can impersonate at Impersonation level.
		let sys = AccessToken::system();
		let imp2 = target
			.impersonate_for_caller(&sys, SecurityImpersonationLevel::Impersonation, 100)
			.unwrap();
		assert_eq!(
			imp2.token_type,
			TokenType::Impersonation(SecurityImpersonationLevel::Impersonation)
		);
		let ok = se_access_check(&sd, &imp2, GENERIC_READ, &GenericMapping::file_default());
		assert_eq!(ok.status, STATUS_SUCCESS);
	}
}
