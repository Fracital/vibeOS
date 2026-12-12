//! Windows 11 system compatibility DLLs:
//! - `samlib.dll`: `SamDb` (`SamConnect`, `SamOpenDomain`, `SamEnumerateUsersInDomain`,
//!   `SamLookupNamesInDomain`).
//! - `ncrypt.dll`: `NCryptKsp` (`NCryptOpenStorageProvider`, `NCryptCreatePersistedKey`,
//!   `NCryptFinalizeKey`, `NCryptSignHash`, `NCryptVerifySignature`).
//! - `version.dll`: `VersionInfo` (`GetFileVersionInfo`, `VerQueryValue` for fixed
//!   `VS_FIXEDFILEINFO` and `StringFileInfo`).
//! - `psapi.dll`: `PsApi` (`EnumProcesses`, `EnumProcessModules`, `GetProcessMemoryInfo`).
//! - `wtsapi32.dll`: `WtsApi32` (`WTSEnumerateSessions`, `WTSQuerySessionInformation`).
//! - `powrprof.dll`: `PowrProf` (`PowerGetActiveScheme`, `CallNtPowerInformation`,
//!   `GetSystemPowerStatus`).

use std::collections::BTreeMap;
use std::fmt;

use super::shell_storage::Guid;

// Common NTSTATUS / SECURITY_STATUS codes.
pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_NO_SUCH_DOMAIN: u32 = 0xC000_00DF;
pub const STATUS_NONE_MAPPED: u32 = 0xC000_0073;
pub const STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xC000_0034;

pub const NTE_BAD_SIGNATURE: u32 = 0x8009_0006;
pub const NTE_BAD_KEY_STATE: u32 = 0x8009_000B;
pub const NTE_BAD_ALGID: u32 = 0x8009_0008;
pub const NTE_EXISTS: u32 = 0x8009_000F;
pub const NTE_NOT_FOUND: u32 = 0x8009_0011;
pub const NTE_INVALID_HANDLE: u32 = 0x8009_0026;
pub const NTE_INVALID_PARAMETER: u32 = 0x8009_0027;

// ============================================================================
// samlib.dll: Security Account Manager database
// ============================================================================

/// Windows Security Identifier (`S-<rev>-<authority>-<subauth>...`).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Sid {
    pub revision: u8,
    pub authority: u64,
    pub sub_authorities: Vec<u32>,
}

impl Sid {
    pub fn new(authority: u64, sub_authorities: Vec<u32>) -> Self {
        Self {
            revision: 1,
            authority,
            sub_authorities,
        }
    }

    pub fn with_rid(&self, rid: u32) -> Self {
        let mut subs = self.sub_authorities.clone();
        subs.push(rid);
        Self {
            revision: self.revision,
            authority: self.authority,
            sub_authorities: subs,
        }
    }

    pub fn rid(&self) -> Option<u32> {
        self.sub_authorities.last().copied()
    }
}

impl fmt::Display for Sid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "S-{}-{}", self.revision, self.authority)?;
        for sub in &self.sub_authorities {
            write!(f, "-{}", sub)?;
        }
        Ok(())
    }
}

/// Opaque SAM server/domain handle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SamHandle(pub u64);

/// `SID_NAME_USE` classification returned by `SamLookupNamesInDomain`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SidNameUse {
    User = 1,
    Group = 2,
    Domain = 3,
    Alias = 4,
    WellKnownGroup = 5,
    Unknown = 8,
}

/// User entry in a SAM domain (`SAM_RID_ENUMERATION` + metadata).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SamUserEntry {
    pub rid: u32,
    pub name: String,
    pub full_name: String,
    pub enabled: bool,
    pub is_admin: bool,
}

/// SAM domain record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SamDomain {
    pub name: String,
    pub sid: Sid,
    pub users: Vec<SamUserEntry>,
}

#[derive(Clone, Debug)]
enum SamHandleTarget {
    Server,
    Domain { domain_key: String },
}

/// `samlib.dll` in-memory Security Account Manager database.
#[derive(Clone, Debug)]
pub struct SamDb {
    server_name: String,
    domains: BTreeMap<String, SamDomain>,
    handles: BTreeMap<SamHandle, SamHandleTarget>,
    next_handle: u64,
}

impl Default for SamDb {
    fn default() -> Self {
        Self::new("VIBEOS-PC")
    }
}

impl SamDb {
    pub fn new(machine_name: &str) -> Self {
        let machine_sid = Sid::new(5, vec![21, 3_623_811_015, 3_361_044_348, 303_008_20]);
        let builtin_sid = Sid::new(5, vec![32]);

        let mut domains = BTreeMap::new();
        domains.insert(
            machine_name.to_ascii_uppercase(),
            SamDomain {
                name: machine_name.to_ascii_uppercase(),
                sid: machine_sid,
                users: vec![
                    SamUserEntry {
                        rid: 500,
                        name: "Administrator".to_string(),
                        full_name: "Built-in Administrator".to_string(),
                        enabled: true,
                        is_admin: true,
                    },
                    SamUserEntry {
                        rid: 501,
                        name: "Guest".to_string(),
                        full_name: "Built-in Guest".to_string(),
                        enabled: false,
                        is_admin: false,
                    },
                    SamUserEntry {
                        rid: 503,
                        name: "DefaultAccount".to_string(),
                        full_name: "System Managed Account".to_string(),
                        enabled: false,
                        is_admin: false,
                    },
                    SamUserEntry {
                        rid: 1001,
                        name: "vida".to_string(),
                        full_name: "vida".to_string(),
                        enabled: true,
                        is_admin: true,
                    },
                ],
            },
        );
        domains.insert(
            "BUILTIN".to_string(),
            SamDomain {
                name: "BUILTIN".to_string(),
                sid: builtin_sid,
                users: Vec::new(),
            },
        );

        Self {
            server_name: machine_name.to_ascii_uppercase(),
            domains,
            handles: BTreeMap::new(),
            next_handle: 0x100,
        }
    }

    fn alloc_handle(&mut self, target: SamHandleTarget) -> SamHandle {
        let h = SamHandle(self.next_handle);
        self.next_handle += 1;
        self.handles.insert(h, target);
        h
    }

    /// `SamConnect`.
    pub fn sam_connect(&mut self, server_name: Option<&str>) -> Result<SamHandle, u32> {
        if let Some(name) = server_name
            && !name.is_empty()
            && name != "."
        {
            let clean = name.trim_start_matches('\\').to_ascii_uppercase();
            if clean != self.server_name && clean != "LOCALHOST" {
                return Err(STATUS_OBJECT_NAME_NOT_FOUND);
            }
        }
        Ok(self.alloc_handle(SamHandleTarget::Server))
    }

    /// `SamLookupDomainInSamServer`.
    pub fn sam_lookup_domain_in_sam_server(
        &self,
        server_handle: SamHandle,
        domain_name: &str,
    ) -> Result<Sid, u32> {
        match self.handles.get(&server_handle) {
            Some(SamHandleTarget::Server) => {}
            _ => return Err(STATUS_INVALID_HANDLE),
        }
        let key = domain_name.to_ascii_uppercase();
        self.domains
            .get(&key)
            .map(|d| d.sid.clone())
            .ok_or(STATUS_NO_SUCH_DOMAIN)
    }

    /// `SamOpenDomain`.
    pub fn sam_open_domain(
        &mut self,
        server_handle: SamHandle,
        domain_sid: &Sid,
    ) -> Result<SamHandle, u32> {
        match self.handles.get(&server_handle) {
            Some(SamHandleTarget::Server) => {}
            _ => return Err(STATUS_INVALID_HANDLE),
        }
        let domain_key = self
            .domains
            .iter()
            .find(|(_, d)| &d.sid == domain_sid)
            .map(|(k, _)| k.clone())
            .ok_or(STATUS_NO_SUCH_DOMAIN)?;
        Ok(self.alloc_handle(SamHandleTarget::Domain { domain_key }))
    }

    /// `SamEnumerateUsersInDomain`.
    pub fn sam_enumerate_users_in_domain(
        &self,
        domain_handle: SamHandle,
    ) -> Result<Vec<SamUserEntry>, u32> {
        let domain = self.get_domain(domain_handle)?;
        Ok(domain.users.clone())
    }

    /// `SamLookupNamesInDomain`: resolves each name to `(rid, SidNameUse)`.
    pub fn sam_lookup_names_in_domain(
        &self,
        domain_handle: SamHandle,
        names: &[&str],
    ) -> Result<Vec<(u32, SidNameUse)>, u32> {
        let domain = self.get_domain(domain_handle)?;
        let mut out = Vec::with_capacity(names.len());
        let mut mapped = 0usize;
        for &name in names {
            let lower = name.to_ascii_lowercase();
            if let Some(u) = domain
                .users
                .iter()
                .find(|u| u.name.to_ascii_lowercase() == lower)
            {
                out.push((u.rid, SidNameUse::User));
                mapped += 1;
            } else {
                out.push((0, SidNameUse::Unknown));
            }
        }
        if mapped == 0 && !names.is_empty() {
            return Err(STATUS_NONE_MAPPED);
        }
        Ok(out)
    }

    /// Add a user to a domain by handle.
    pub fn add_user(
        &mut self,
        domain_handle: SamHandle,
        name: &str,
        full_name: &str,
        is_admin: bool,
    ) -> Result<u32, u32> {
        let key = match self.handles.get(&domain_handle) {
            Some(SamHandleTarget::Domain { domain_key }) => domain_key.clone(),
            _ => return Err(STATUS_INVALID_HANDLE),
        };
        let domain = self.domains.get_mut(&key).ok_or(STATUS_NO_SUCH_DOMAIN)?;
        let next_rid = domain
            .users
            .iter()
            .map(|u| u.rid)
            .max()
            .unwrap_or(1000)
            .max(1000)
            + 1;
        domain.users.push(SamUserEntry {
            rid: next_rid,
            name: name.to_string(),
            full_name: full_name.to_string(),
            enabled: true,
            is_admin,
        });
        Ok(next_rid)
    }

    /// `SamCloseHandle`.
    pub fn sam_close_handle(&mut self, handle: SamHandle) -> u32 {
        if self.handles.remove(&handle).is_some() {
            STATUS_SUCCESS
        } else {
            STATUS_INVALID_HANDLE
        }
    }

    fn get_domain(&self, domain_handle: SamHandle) -> Result<&SamDomain, u32> {
        let key = match self.handles.get(&domain_handle) {
            Some(SamHandleTarget::Domain { domain_key }) => domain_key,
            _ => return Err(STATUS_INVALID_HANDLE),
        };
        self.domains.get(key).ok_or(STATUS_NO_SUCH_DOMAIN)
    }
}

// ============================================================================
// ncrypt.dll: CNG Key Storage Provider (KSP)
// ============================================================================

pub const MS_KEY_STORAGE_PROVIDER: &str = "Microsoft Software Key Storage Provider";
pub const NCRYPT_OVERWRITE_KEY_FLAG: u32 = 0x0000_0080;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NCryptProvHandle(pub u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NCryptKeyHandle(pub u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NCryptAlgorithm {
    Rsa,
    EcdsaP256,
    EcdsaP384,
}

impl NCryptAlgorithm {
    pub fn parse(name: &str) -> Option<Self> {
        match name.to_ascii_uppercase().as_str() {
            "RSA" => Some(Self::Rsa),
            "ECDSA_P256" => Some(Self::EcdsaP256),
            "ECDSA_P384" => Some(Self::EcdsaP384),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Rsa => "RSA",
            Self::EcdsaP256 => "ECDSA_P256",
            Self::EcdsaP384 => "ECDSA_P384",
        }
    }

    pub fn default_bits(&self) -> u32 {
        match self {
            Self::Rsa => 2048,
            Self::EcdsaP256 => 256,
            Self::EcdsaP384 => 384,
        }
    }
}

#[derive(Clone, Debug)]
struct PersistedKey {
    provider: String,
    name: String,
    algorithm: NCryptAlgorithm,
    key_bits: u32,
    finalized: bool,
    secret_material: [u8; 32],
    properties: BTreeMap<String, Vec<u8>>,
}

/// `ncrypt.dll` CNG Key Storage Provider runtime.
#[derive(Clone, Debug)]
pub struct NCryptKsp {
    next_handle: u64,
    providers: BTreeMap<NCryptProvHandle, String>,
    keys: BTreeMap<NCryptKeyHandle, PersistedKey>,
    persisted_store: BTreeMap<(String, String), PersistedKey>,
    keygen_counter: u64,
}

impl Default for NCryptKsp {
    fn default() -> Self {
        Self::new()
    }
}

impl NCryptKsp {
    pub fn new() -> Self {
        Self {
            next_handle: 0x2000,
            providers: BTreeMap::new(),
            keys: BTreeMap::new(),
            persisted_store: BTreeMap::new(),
            keygen_counter: 1,
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_handle;
        self.next_handle += 1;
        id
    }

    /// `NCryptOpenStorageProvider`.
    pub fn ncrypt_open_storage_provider(
        &mut self,
        provider_name: Option<&str>,
    ) -> Result<NCryptProvHandle, u32> {
        let name = provider_name.unwrap_or(MS_KEY_STORAGE_PROVIDER).to_string();
        let h = NCryptProvHandle(self.alloc_id());
        self.providers.insert(h, name);
        Ok(h)
    }

    /// `NCryptCreatePersistedKey`.
    pub fn ncrypt_create_persisted_key(
        &mut self,
        provider: NCryptProvHandle,
        alg_id: &str,
        key_name: Option<&str>,
        flags: u32,
    ) -> Result<NCryptKeyHandle, u32> {
        let prov_name = self
            .providers
            .get(&provider)
            .cloned()
            .ok_or(NTE_INVALID_HANDLE)?;
        let algorithm = NCryptAlgorithm::parse(alg_id).ok_or(NTE_BAD_ALGID)?;
        let name = key_name.unwrap_or("").to_string();

        if !name.is_empty()
            && (flags & NCRYPT_OVERWRITE_KEY_FLAG) == 0
            && self
                .persisted_store
                .contains_key(&(prov_name.clone(), name.clone()))
        {
            return Err(NTE_EXISTS);
        }

        let mut seed_input = Vec::new();
        seed_input.extend_from_slice(prov_name.as_bytes());
        seed_input.push(0);
        seed_input.extend_from_slice(algorithm.as_str().as_bytes());
        seed_input.push(0);
        seed_input.extend_from_slice(name.as_bytes());
        seed_input.extend_from_slice(&self.keygen_counter.to_le_bytes());
        self.keygen_counter += 1;
        let secret_material = sha256(&seed_input);

        let key = PersistedKey {
            provider: prov_name,
            name,
            algorithm,
            key_bits: algorithm.default_bits(),
            finalized: false,
            secret_material,
            properties: BTreeMap::new(),
        };
        let h = NCryptKeyHandle(self.alloc_id());
        self.keys.insert(h, key);
        Ok(h)
    }

    /// `NCryptOpenKey` for a previously finalized persisted key.
    pub fn ncrypt_open_key(
        &mut self,
        provider: NCryptProvHandle,
        key_name: &str,
    ) -> Result<NCryptKeyHandle, u32> {
        let prov_name = self
            .providers
            .get(&provider)
            .cloned()
            .ok_or(NTE_INVALID_HANDLE)?;
        let persisted = self
            .persisted_store
            .get(&(prov_name, key_name.to_string()))
            .cloned()
            .ok_or(NTE_NOT_FOUND)?;
        let h = NCryptKeyHandle(self.alloc_id());
        self.keys.insert(h, persisted);
        Ok(h)
    }

    /// `NCryptSetProperty`.
    pub fn ncrypt_set_property(
        &mut self,
        key: NCryptKeyHandle,
        property: &str,
        value: &[u8],
    ) -> Result<(), u32> {
        let k = self.keys.get_mut(&key).ok_or(NTE_INVALID_HANDLE)?;
        if k.finalized && property == "Length" {
            return Err(NTE_BAD_KEY_STATE);
        }
        if property == "Length" && value.len() == 4 {
            k.key_bits = u32::from_le_bytes([value[0], value[1], value[2], value[3]]);
        }
        k.properties.insert(property.to_string(), value.to_vec());
        Ok(())
    }

    /// `NCryptGetProperty`.
    pub fn ncrypt_get_property(
        &self,
        key: NCryptKeyHandle,
        property: &str,
    ) -> Result<Vec<u8>, u32> {
        let k = self.keys.get(&key).ok_or(NTE_INVALID_HANDLE)?;
        if let Some(v) = k.properties.get(property) {
            return Ok(v.clone());
        }
        match property {
            "Length" => Ok(k.key_bits.to_le_bytes().to_vec()),
            "Algorithm Name" => Ok(k.algorithm.as_str().as_bytes().to_vec()),
            "Name" => Ok(k.name.as_bytes().to_vec()),
            _ => Err(NTE_NOT_FOUND),
        }
    }

    /// `NCryptFinalizeKey`.
    pub fn ncrypt_finalize_key(&mut self, key: NCryptKeyHandle) -> Result<(), u32> {
        let k = self.keys.get_mut(&key).ok_or(NTE_INVALID_HANDLE)?;
        if k.finalized {
            return Err(NTE_BAD_KEY_STATE);
        }
        k.finalized = true;
        if !k.name.is_empty() {
            self.persisted_store
                .insert((k.provider.clone(), k.name.clone()), k.clone());
        }
        Ok(())
    }

    /// `NCryptSignHash`: produces a deterministic 64-byte signature bound to the finalized key and hash.
    pub fn ncrypt_sign_hash(&self, key: NCryptKeyHandle, hash: &[u8]) -> Result<Vec<u8>, u32> {
        if hash.is_empty() {
            return Err(NTE_INVALID_PARAMETER);
        }
        let k = self.keys.get(&key).ok_or(NTE_INVALID_HANDLE)?;
        if !k.finalized {
            return Err(NTE_BAD_KEY_STATE);
        }
        Ok(compute_ksp_signature(k, hash))
    }

    /// `NCryptVerifySignature`: returns `Ok(())` on valid signature or `Err(NTE_BAD_SIGNATURE)`.
    pub fn ncrypt_verify_signature(
        &self,
        key: NCryptKeyHandle,
        hash: &[u8],
        signature: &[u8],
    ) -> Result<(), u32> {
        if hash.is_empty() {
            return Err(NTE_INVALID_PARAMETER);
        }
        let k = self.keys.get(&key).ok_or(NTE_INVALID_HANDLE)?;
        if !k.finalized {
            return Err(NTE_BAD_KEY_STATE);
        }
        let expected = compute_ksp_signature(k, hash);
        if expected.len() == signature.len() && constant_time_eq(&expected, signature) {
            Ok(())
        } else {
            Err(NTE_BAD_SIGNATURE)
        }
    }

    /// `NCryptFreeObject` for key handles.
    pub fn ncrypt_free_key(&mut self, key: NCryptKeyHandle) -> u32 {
        if self.keys.remove(&key).is_some() {
            STATUS_SUCCESS
        } else {
            NTE_INVALID_HANDLE
        }
    }

    /// `NCryptFreeObject` for provider handles.
    pub fn ncrypt_free_provider(&mut self, provider: NCryptProvHandle) -> u32 {
        if self.providers.remove(&provider).is_some() {
            STATUS_SUCCESS
        } else {
            NTE_INVALID_HANDLE
        }
    }
}

fn compute_ksp_signature(key: &PersistedKey, hash: &[u8]) -> Vec<u8> {
    let mut m1 = Vec::with_capacity(64 + hash.len());
    m1.extend_from_slice(b"VIBEOS-NCRYPT-SIG1:");
    m1.extend_from_slice(key.algorithm.as_str().as_bytes());
    m1.extend_from_slice(&key.secret_material);
    m1.extend_from_slice(hash);
    let r = sha256(&m1);

    let mut m2 = Vec::with_capacity(64 + hash.len());
    m2.extend_from_slice(b"VIBEOS-NCRYPT-SIG2:");
    m2.extend_from_slice(&key.secret_material);
    m2.extend_from_slice(&r);
    m2.extend_from_slice(hash);
    let s = sha256(&m2);

    let mut sig = Vec::with_capacity(64);
    sig.extend_from_slice(&r);
    sig.extend_from_slice(&s);
    sig
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Compact zero-dependency FIPS 180-4 SHA-256.
fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for block in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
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
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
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

// ============================================================================
// version.dll: VS_FIXEDFILEINFO + StringFileInfo + VerQueryValue
// ============================================================================

pub const VS_FFI_SIGNATURE: u32 = 0xFEEF_04BD;
pub const VS_FFI_STRUCVERSION: u32 = 0x0001_0000;
pub const VOS_NT_WINDOWS32: u32 = 0x0004_0004;
pub const VFT_APP: u32 = 0x0000_0001;
pub const VFT_DLL: u32 = 0x0000_0002;

/// Exact 52-byte Windows `VS_FIXEDFILEINFO` structure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VsFixedFileInfo {
    pub dw_signature: u32,
    pub dw_struc_version: u32,
    pub dw_file_version_ms: u32,
    pub dw_file_version_ls: u32,
    pub dw_product_version_ms: u32,
    pub dw_product_version_ls: u32,
    pub dw_file_flags_mask: u32,
    pub dw_file_flags: u32,
    pub dw_file_os: u32,
    pub dw_file_type: u32,
    pub dw_file_subtype: u32,
    pub dw_file_date_ms: u32,
    pub dw_file_date_ls: u32,
}

impl VsFixedFileInfo {
    pub const fn new(file_ver: (u16, u16, u16, u16), file_type: u32) -> Self {
        let ms = ((file_ver.0 as u32) << 16) | (file_ver.1 as u32);
        let ls = ((file_ver.2 as u32) << 16) | (file_ver.3 as u32);
        Self {
            dw_signature: VS_FFI_SIGNATURE,
            dw_struc_version: VS_FFI_STRUCVERSION,
            dw_file_version_ms: ms,
            dw_file_version_ls: ls,
            dw_product_version_ms: ms,
            dw_product_version_ls: ls,
            dw_file_flags_mask: 0x0000_003F,
            dw_file_flags: 0,
            dw_file_os: VOS_NT_WINDOWS32,
            dw_file_type: file_type,
            dw_file_subtype: 0,
            dw_file_date_ms: 0,
            dw_file_date_ls: 0,
        }
    }

    pub const fn file_version_tuple(&self) -> (u16, u16, u16, u16) {
        (
            (self.dw_file_version_ms >> 16) as u16,
            (self.dw_file_version_ms & 0xFFFF) as u16,
            (self.dw_file_version_ls >> 16) as u16,
            (self.dw_file_version_ls & 0xFFFF) as u16,
        )
    }

    pub fn to_bytes(&self) -> [u8; 52] {
        let mut out = [0u8; 52];
        let fields = [
            self.dw_signature,
            self.dw_struc_version,
            self.dw_file_version_ms,
            self.dw_file_version_ls,
            self.dw_product_version_ms,
            self.dw_product_version_ls,
            self.dw_file_flags_mask,
            self.dw_file_flags,
            self.dw_file_os,
            self.dw_file_type,
            self.dw_file_subtype,
            self.dw_file_date_ms,
            self.dw_file_date_ls,
        ];
        for (i, v) in fields.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 52 {
            return None;
        }
        let rd = |idx: usize| -> u32 {
            u32::from_le_bytes([
                bytes[idx * 4],
                bytes[idx * 4 + 1],
                bytes[idx * 4 + 2],
                bytes[idx * 4 + 3],
            ])
        };
        let sig = rd(0);
        if sig != VS_FFI_SIGNATURE {
            return None;
        }
        Some(Self {
            dw_signature: sig,
            dw_struc_version: rd(1),
            dw_file_version_ms: rd(2),
            dw_file_version_ls: rd(3),
            dw_product_version_ms: rd(4),
            dw_product_version_ls: rd(5),
            dw_file_flags_mask: rd(6),
            dw_file_flags: rd(7),
            dw_file_os: rd(8),
            dw_file_type: rd(9),
            dw_file_subtype: rd(10),
            dw_file_date_ms: rd(11),
            dw_file_date_ls: rd(12),
        })
    }
}

/// Complete `VS_VERSIONINFO` resource for a PE image.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionResource {
    pub fixed: VsFixedFileInfo,
    pub translations: Vec<(u16, u16)>,
    pub strings: BTreeMap<(String, String), String>,
}

impl VersionResource {
    pub fn new(
        ver: (u16, u16, u16, u16),
        file_type: u32,
        description: &str,
        original_filename: &str,
    ) -> Self {
        let ver_str = format!("{}.{}.{}.{}", ver.0, ver.1, ver.2, ver.3);
        let mut strings = BTreeMap::new();
        let lang = "040904B0".to_string();
        strings.insert(
            (lang.clone(), "CompanyName".to_string()),
            "Microsoft Corporation".to_string(),
        );
        strings.insert(
            (lang.clone(), "FileDescription".to_string()),
            description.to_string(),
        );
        strings.insert((lang.clone(), "FileVersion".to_string()), ver_str.clone());
        strings.insert(
            (lang.clone(), "OriginalFilename".to_string()),
            original_filename.to_string(),
        );
        strings.insert(
            (lang.clone(), "ProductName".to_string()),
            "Microsoft Windows Operating System".to_string(),
        );
        strings.insert((lang, "ProductVersion".to_string()), ver_str);

        Self {
            fixed: VsFixedFileInfo::new(ver, file_type),
            translations: vec![(0x0409, 0x04B0)],
            strings,
        }
    }

    pub fn set_string(&mut self, lang_cp: &str, key: &str, value: &str) {
        self.strings.insert(
            (lang_cp.to_ascii_uppercase(), key.to_string()),
            value.to_string(),
        );
    }
}

/// Typed result returned by `VersionInfo::ver_query_value`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VerQueryValueResult {
    FixedFileInfo(VsFixedFileInfo),
    Translations(Vec<(u16, u16)>),
    String(String),
}

/// `version.dll` registry providing `GetFileVersionInfo` and `VerQueryValue`.
#[derive(Clone, Debug)]
pub struct VersionInfo {
    files: BTreeMap<String, VersionResource>,
}

impl Default for VersionInfo {
    fn default() -> Self {
        Self::new()
    }
}

impl VersionInfo {
    pub fn new() -> Self {
        let mut vi = Self {
            files: BTreeMap::new(),
        };
        vi.register_file(
            "C:\\Windows\\System32\\ntdll.dll",
            VersionResource::new((10, 0, 26100, 1), VFT_DLL, "NT Layer DLL", "ntdll.dll"),
        );
        vi.register_file(
            "C:\\Windows\\System32\\kernel32.dll",
            VersionResource::new(
                (10, 0, 26100, 1),
                VFT_DLL,
                "Windows NT BASE API Client DLL",
                "kernel32.dll",
            ),
        );
        vi.register_file(
            "C:\\Windows\\System32\\shell32.dll",
            VersionResource::new(
                (10, 0, 26100, 1),
                VFT_DLL,
                "Windows Shell Common Dll",
                "shell32.dll",
            ),
        );
        vi
    }

    pub fn register_file(&mut self, path: &str, resource: VersionResource) {
        let key = path.replace('/', "\\").to_ascii_lowercase();
        self.files.insert(key, resource);
    }

    /// `GetFileVersionInfo` (matches exact path or bare filename in System32).
    pub fn get_file_version_info(&self, path: &str) -> Option<&VersionResource> {
        let norm = path.replace('/', "\\").to_ascii_lowercase();
        if let Some(res) = self.files.get(&norm) {
            return Some(res);
        }
        let sys_path = format!("c:\\windows\\system32\\{}", norm);
        self.files.get(&sys_path)
    }

    /// `VerQueryValue` for `"\\"`, `"\\VarFileInfo\\Translation"`, and `"\\StringFileInfo\\<langcp>\\<key>"`.
    pub fn ver_query_value(
        resource: &VersionResource,
        sub_block: &str,
    ) -> Option<VerQueryValueResult> {
        let norm = sub_block.replace('/', "\\");
        if norm == "\\" {
            return Some(VerQueryValueResult::FixedFileInfo(resource.fixed));
        }
        if norm.eq_ignore_ascii_case("\\VarFileInfo\\Translation") {
            return Some(VerQueryValueResult::Translations(
                resource.translations.clone(),
            ));
        }
        let rest = norm.strip_prefix('\\').unwrap_or(&norm);
        let mut parts = rest.split('\\');
        let section = parts.next()?;
        if section.eq_ignore_ascii_case("StringFileInfo") {
            let lang_cp = parts.next()?.to_ascii_uppercase();
            let key = parts.next()?;
            for ((l, k), v) in &resource.strings {
                if l == &lang_cp && k.eq_ignore_ascii_case(key) {
                    return Some(VerQueryValueResult::String(v.clone()));
                }
            }
        }
        None
    }
}

// ============================================================================
// psapi.dll: EnumProcesses, EnumProcessModules, GetProcessMemoryInfo
// ============================================================================

/// `PROCESS_MEMORY_COUNTERS_EX`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProcessMemoryCountersEx {
    pub cb: u32,
    pub page_fault_count: u32,
    pub peak_working_set_size: u64,
    pub working_set_size: u64,
    pub quota_peak_paged_pool_usage: u64,
    pub quota_paged_pool_usage: u64,
    pub quota_peak_non_paged_pool_usage: u64,
    pub quota_non_paged_pool_usage: u64,
    pub pagefile_usage: u64,
    pub peak_pagefile_usage: u64,
    pub private_usage: u64,
}

/// Loaded module descriptor (`MODULEINFO` + name/path).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessModuleInfo {
    pub base_of_dll: u64,
    pub size_of_image: u32,
    pub entry_point: u64,
    pub base_name: String,
    pub full_path: String,
}

/// Tracked process record for `PsApi`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PsProcessRecord {
    pub pid: u32,
    pub image_name: String,
    pub modules: Vec<ProcessModuleInfo>,
    pub memory: ProcessMemoryCountersEx,
}

/// `psapi.dll` process and module enumeration state.
#[derive(Clone, Debug)]
pub struct PsApi {
    processes: BTreeMap<u32, PsProcessRecord>,
}

impl Default for PsApi {
    fn default() -> Self {
        Self::new()
    }
}

impl PsApi {
    pub fn new() -> Self {
        let mut api = Self {
            processes: BTreeMap::new(),
        };
        api.register_process(PsProcessRecord {
            pid: 4,
            image_name: "System".to_string(),
            modules: vec![ProcessModuleInfo {
                base_of_dll: 0xFFFF_F800_0000_0000,
                size_of_image: 0x00A0_0000,
                entry_point: 0xFFFF_F800_0001_0000,
                base_name: "ntoskrnl.exe".to_string(),
                full_path: "C:\\Windows\\System32\\ntoskrnl.exe".to_string(),
            }],
            memory: ProcessMemoryCountersEx {
                cb: 80,
                working_set_size: 4 * 1024 * 1024,
                peak_working_set_size: 8 * 1024 * 1024,
                private_usage: 2 * 1024 * 1024,
                ..ProcessMemoryCountersEx::default()
            },
        });
        api.register_process(PsProcessRecord {
            pid: 1024,
            image_name: "explorer.exe".to_string(),
            modules: vec![
                ProcessModuleInfo {
                    base_of_dll: 0x0000_7FF6_1000_0000,
                    size_of_image: 0x0045_0000,
                    entry_point: 0x0000_7FF6_1000_1000,
                    base_name: "explorer.exe".to_string(),
                    full_path: "C:\\Windows\\explorer.exe".to_string(),
                },
                ProcessModuleInfo {
                    base_of_dll: 0x0000_7FFB_9000_0000,
                    size_of_image: 0x0021_0000,
                    entry_point: 0x0000_7FFB_9000_0000,
                    base_name: "ntdll.dll".to_string(),
                    full_path: "C:\\Windows\\System32\\ntdll.dll".to_string(),
                },
                ProcessModuleInfo {
                    base_of_dll: 0x0000_7FFB_8E00_0000,
                    size_of_image: 0x000C_0000,
                    entry_point: 0x0000_7FFB_8E01_2000,
                    base_name: "kernel32.dll".to_string(),
                    full_path: "C:\\Windows\\System32\\kernel32.dll".to_string(),
                },
            ],
            memory: ProcessMemoryCountersEx {
                cb: 80,
                page_fault_count: 18_420,
                working_set_size: 64 * 1024 * 1024,
                peak_working_set_size: 96 * 1024 * 1024,
                pagefile_usage: 48 * 1024 * 1024,
                peak_pagefile_usage: 64 * 1024 * 1024,
                private_usage: 48 * 1024 * 1024,
                ..ProcessMemoryCountersEx::default()
            },
        });
        api
    }

    pub fn register_process(&mut self, record: PsProcessRecord) {
        self.processes.insert(record.pid, record);
    }

    /// `EnumProcesses`.
    pub fn enum_processes(&self) -> Vec<u32> {
        self.processes.keys().copied().collect()
    }

    /// `EnumProcessModules`: returns base addresses (`HMODULE`) of loaded modules for `pid`.
    pub fn enum_process_modules(&self, pid: u32) -> Option<Vec<u64>> {
        let proc = self.processes.get(&pid)?;
        Some(proc.modules.iter().map(|m| m.base_of_dll).collect())
    }

    /// `GetModuleBaseNameW`.
    pub fn get_module_base_name(&self, pid: u32, hmodule: u64) -> Option<&str> {
        let proc = self.processes.get(&pid)?;
        proc.modules
            .iter()
            .find(|m| m.base_of_dll == hmodule)
            .map(|m| m.base_name.as_str())
    }

    /// `GetProcessMemoryInfo`.
    pub fn get_process_memory_info(&self, pid: u32) -> Option<ProcessMemoryCountersEx> {
        self.processes.get(&pid).map(|p| p.memory)
    }
}

// ============================================================================
// wtsapi32.dll: WTSEnumerateSessions, WTSQuerySessionInformation
// ============================================================================

/// `WTS_CONNECTSTATE_CLASS`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum WtsConnectState {
    Active = 0,
    Connected = 1,
    ConnectQuery = 2,
    Shadow = 3,
    Disconnected = 4,
    Idle = 5,
    Listen = 6,
    Reset = 7,
    Down = 8,
    Init = 9,
}

/// `WTS_INFO_CLASS` subset for `WTSQuerySessionInformation`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum WtsInfoClass {
    UserName = 5,
    WinStationName = 6,
    DomainName = 7,
    ConnectState = 8,
    ClientName = 10,
    SessionId = 4,
    ClientProtocolType = 16,
}

/// `WTS_SESSION_INFO` record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WtsSessionInfo {
    pub session_id: u32,
    pub win_station_name: String,
    pub state: WtsConnectState,
    pub user_name: String,
    pub domain_name: String,
    pub client_name: String,
    pub client_protocol_type: u16,
}

/// Typed result of `WTSQuerySessionInformation`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WtsQueryValue {
    String(String),
    U32(u32),
    U16(u16),
    ConnectState(WtsConnectState),
}

/// `wtsapi32.dll` Terminal Services session table.
#[derive(Clone, Debug)]
pub struct WtsApi32 {
    sessions: BTreeMap<u32, WtsSessionInfo>,
}

impl Default for WtsApi32 {
    fn default() -> Self {
        Self::new()
    }
}

impl WtsApi32 {
    pub fn new() -> Self {
        let mut sessions = BTreeMap::new();
        sessions.insert(
            0,
            WtsSessionInfo {
                session_id: 0,
                win_station_name: "Services".to_string(),
                state: WtsConnectState::Disconnected,
                user_name: "SYSTEM".to_string(),
                domain_name: "NT AUTHORITY".to_string(),
                client_name: String::new(),
                client_protocol_type: 0,
            },
        );
        sessions.insert(
            1,
            WtsSessionInfo {
                session_id: 1,
                win_station_name: "Console".to_string(),
                state: WtsConnectState::Active,
                user_name: "vida".to_string(),
                domain_name: "VIBEOS-PC".to_string(),
                client_name: String::new(),
                client_protocol_type: 0,
            },
        );
        Self { sessions }
    }

    pub fn add_session(&mut self, session: WtsSessionInfo) {
        self.sessions.insert(session.session_id, session);
    }

    /// `WTSEnumerateSessions`.
    pub fn wts_enumerate_sessions(&self) -> Vec<WtsSessionInfo> {
        self.sessions.values().cloned().collect()
    }

    /// `WTSQuerySessionInformation`.
    pub fn wts_query_session_information(
        &self,
        session_id: u32,
        info_class: WtsInfoClass,
    ) -> Option<WtsQueryValue> {
        let s = self.sessions.get(&session_id)?;
        let val = match info_class {
            WtsInfoClass::UserName => WtsQueryValue::String(s.user_name.clone()),
            WtsInfoClass::WinStationName => WtsQueryValue::String(s.win_station_name.clone()),
            WtsInfoClass::DomainName => WtsQueryValue::String(s.domain_name.clone()),
            WtsInfoClass::ConnectState => WtsQueryValue::ConnectState(s.state),
            WtsInfoClass::ClientName => WtsQueryValue::String(s.client_name.clone()),
            WtsInfoClass::SessionId => WtsQueryValue::U32(s.session_id),
            WtsInfoClass::ClientProtocolType => WtsQueryValue::U16(s.client_protocol_type),
        };
        Some(val)
    }

    /// `WTSGetActiveConsoleSessionId`.
    pub fn wts_get_active_console_session_id(&self) -> u32 {
        self.sessions
            .values()
            .find(|s| s.state == WtsConnectState::Active && s.win_station_name == "Console")
            .map(|s| s.session_id)
            .unwrap_or(0xFFFF_FFFF)
    }
}

// ============================================================================
// powrprof.dll: PowerGetActiveScheme, CallNtPowerInformation, GetSystemPowerStatus
// ============================================================================

/// Balanced power scheme (`GUID_TYPICAL_POWER_SAVINGS`).
pub const GUID_TYPICAL_POWER_SAVINGS: Guid = Guid::new(
    0x381B_4222,
    0xF694,
    0x41F0,
    [0x96, 0x85, 0xFF, 0x5B, 0xB2, 0x60, 0xDF, 0x2E],
);

/// High Performance power scheme (`GUID_MIN_POWER_SAVINGS`).
pub const GUID_MIN_POWER_SAVINGS: Guid = Guid::new(
    0x8C5E_7FDA,
    0xE8BF,
    0x4A96,
    [0x9A, 0x85, 0xA6, 0xE2, 0x3A, 0x8C, 0x63, 0x5C],
);

/// Power Saver scheme (`GUID_MAX_POWER_SAVINGS`).
pub const GUID_MAX_POWER_SAVINGS: Guid = Guid::new(
    0xA184_1308,
    0x3541,
    0x4FAB,
    [0xBC, 0x81, 0xF7, 0x15, 0x56, 0xF2, 0x0B, 0x4A],
);

/// `POWER_INFORMATION_LEVEL` subset for `CallNtPowerInformation`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum PowerInformationLevel {
    SystemPowerCapabilities = 4,
    SystemBatteryState = 5,
    ProcessorInformation = 11,
    SystemPowerInformation = 12,
    SystemExecutionState = 16,
}

/// `SYSTEM_POWER_STATUS` returned by `GetSystemPowerStatus`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SystemPowerStatus {
    pub ac_line_status: u8,
    pub battery_flag: u8,
    pub battery_life_percent: u8,
    pub system_status_flag: u8,
    pub battery_life_time: u32,
    pub battery_full_life_time: u32,
}

impl Default for SystemPowerStatus {
    fn default() -> Self {
        Self {
            ac_line_status: 1, // AC online
            battery_flag: 128, // No system battery
            battery_life_percent: 255,
            system_status_flag: 0,
            battery_life_time: 0xFFFF_FFFF,
            battery_full_life_time: 0xFFFF_FFFF,
        }
    }
}

/// `SYSTEM_POWER_CAPABILITIES`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SystemPowerCapabilities {
    pub power_button_present: bool,
    pub sleep_button_present: bool,
    pub lid_present: bool,
    pub system_s1: bool,
    pub system_s2: bool,
    pub system_s3: bool,
    pub system_s4: bool,
    pub system_s5: bool,
    pub hiber_file_present: bool,
    pub rtc_wake: u32,
}

/// `PROCESSOR_POWER_INFORMATION`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProcessorPowerInformation {
    pub number: u32,
    pub max_mhz: u32,
    pub current_mhz: u32,
    pub mhz_limit: u32,
    pub max_idle_state: u32,
    pub current_idle_state: u32,
}

/// `SYSTEM_POWER_INFORMATION`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SystemPowerInformation {
    pub max_idleness_allowed: u32,
    pub idleness: u32,
    pub time_remaining: u32,
    pub cooling_mode: u8,
}

/// Typed output of `PowrProf::call_nt_power_information`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NtPowerInfoOutput {
    Capabilities(SystemPowerCapabilities),
    BatteryStatus(SystemPowerStatus),
    Processors(Vec<ProcessorPowerInformation>),
    SystemPower(SystemPowerInformation),
    ExecutionState(u32),
}

/// `powrprof.dll` power management state.
#[derive(Clone, Debug)]
pub struct PowrProf {
    active_scheme: Guid,
    power_status: SystemPowerStatus,
    capabilities: SystemPowerCapabilities,
    processors: Vec<ProcessorPowerInformation>,
    system_power_info: SystemPowerInformation,
    execution_state: u32,
}

impl Default for PowrProf {
    fn default() -> Self {
        Self::new()
    }
}

impl PowrProf {
    pub fn new() -> Self {
        let processors = (0..4)
            .map(|n| ProcessorPowerInformation {
                number: n,
                max_mhz: 4200,
                current_mhz: 3600,
                mhz_limit: 4200,
                max_idle_state: 3,
                current_idle_state: 1,
            })
            .collect();
        Self {
            active_scheme: GUID_TYPICAL_POWER_SAVINGS,
            power_status: SystemPowerStatus::default(),
            capabilities: SystemPowerCapabilities {
                power_button_present: true,
                sleep_button_present: true,
                lid_present: false,
                system_s1: false,
                system_s2: false,
                system_s3: true,
                system_s4: true,
                system_s5: true,
                hiber_file_present: true,
                rtc_wake: 4,
            },
            processors,
            system_power_info: SystemPowerInformation {
                max_idleness_allowed: 50,
                idleness: 10,
                time_remaining: 0,
                cooling_mode: 0, // PO_TZ_ACTIVE
            },
            execution_state: 0x8000_0001, // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        }
    }

    /// `PowerGetActiveScheme`.
    pub fn power_get_active_scheme(&self) -> Guid {
        self.active_scheme
    }

    /// `PowerSetActiveScheme`.
    pub fn power_set_active_scheme(&mut self, scheme: Guid) {
        self.active_scheme = scheme;
    }

    /// `GetSystemPowerStatus`.
    pub fn get_system_power_status(&self) -> SystemPowerStatus {
        self.power_status
    }

    pub fn set_system_power_status(&mut self, status: SystemPowerStatus) {
        self.power_status = status;
    }

    /// `CallNtPowerInformation`.
    pub fn call_nt_power_information(
        &self,
        level: PowerInformationLevel,
    ) -> Result<NtPowerInfoOutput, u32> {
        match level {
            PowerInformationLevel::SystemPowerCapabilities => {
                Ok(NtPowerInfoOutput::Capabilities(self.capabilities))
            }
            PowerInformationLevel::SystemBatteryState => {
                Ok(NtPowerInfoOutput::BatteryStatus(self.power_status))
            }
            PowerInformationLevel::ProcessorInformation => {
                Ok(NtPowerInfoOutput::Processors(self.processors.clone()))
            }
            PowerInformationLevel::SystemPowerInformation => {
                Ok(NtPowerInfoOutput::SystemPower(self.system_power_info))
            }
            PowerInformationLevel::SystemExecutionState => {
                Ok(NtPowerInfoOutput::ExecutionState(self.execution_state))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samdb_connect_enumerate_and_lookup() {
        let mut sam = SamDb::new("VIBEOS-PC");
        let srv = sam.sam_connect(None).unwrap();
        let dom_sid = sam
            .sam_lookup_domain_in_sam_server(srv, "VIBEOS-PC")
            .unwrap();
        let dom = sam.sam_open_domain(srv, &dom_sid).unwrap();

        let users = sam.sam_enumerate_users_in_domain(dom).unwrap();
        assert!(users.iter().any(|u| u.name == "Administrator" && u.rid == 500));
        assert!(users.iter().any(|u| u.name == "vida" && u.rid == 1001));

        let found = sam
            .sam_lookup_names_in_domain(dom, &["vida", "nonexistent"])
            .unwrap();
        assert_eq!(found[0], (1001, SidNameUse::User));
        assert_eq!(found[1], (0, SidNameUse::Unknown));

        assert_eq!(sam.sam_close_handle(dom), STATUS_SUCCESS);
        assert_eq!(sam.sam_close_handle(srv), STATUS_SUCCESS);
    }

    #[test]
    fn ncrypt_ksp_create_finalize_sign_verify() {
        let mut ksp = NCryptKsp::new();
        let prov = ksp.ncrypt_open_storage_provider(None).unwrap();
        let key = ksp
            .ncrypt_create_persisted_key(prov, "ECDSA_P256", Some("vibe-test-key"), 0)
            .unwrap();

        let digest = sha256(b"win11 payload");
        // Signing before finalize must fail with NTE_BAD_KEY_STATE.
        assert_eq!(ksp.ncrypt_sign_hash(key, &digest), Err(NTE_BAD_KEY_STATE));

        ksp.ncrypt_finalize_key(key).unwrap();
        let sig = ksp.ncrypt_sign_hash(key, &digest).unwrap();
        assert_eq!(sig.len(), 64);
        ksp.ncrypt_verify_signature(key, &digest, &sig).unwrap();

        let bad_digest = sha256(b"tampered");
        assert_eq!(
            ksp.ncrypt_verify_signature(key, &bad_digest, &sig),
            Err(NTE_BAD_SIGNATURE)
        );

        // Reopen persisted key by name and verify signature.
        let reopened = ksp.ncrypt_open_key(prov, "vibe-test-key").unwrap();
        ksp.ncrypt_verify_signature(reopened, &digest, &sig)
            .unwrap();
    }

    #[test]
    fn version_psapi_wts_and_powrprof() {
        // version.dll
        let vi = VersionInfo::new();
        let res = vi.get_file_version_info("ntdll.dll").unwrap();
        match VersionInfo::ver_query_value(res, "\\").unwrap() {
            VerQueryValueResult::FixedFileInfo(ffi) => {
                assert_eq!(ffi.dw_signature, VS_FFI_SIGNATURE);
                assert_eq!(ffi.file_version_tuple(), (10, 0, 26100, 1));
                let encoded = ffi.to_bytes();
                assert_eq!(VsFixedFileInfo::from_bytes(&encoded), Some(ffi));
            }
            _ => panic!("expected fixed file info"),
        }
        assert_eq!(
            VersionInfo::ver_query_value(res, "\\StringFileInfo\\040904B0\\OriginalFilename"),
            Some(VerQueryValueResult::String("ntdll.dll".to_string()))
        );

        // psapi.dll
        let psapi = PsApi::new();
        assert!(psapi.enum_processes().contains(&1024));
        let mods = psapi.enum_process_modules(1024).unwrap();
        assert_eq!(mods.len(), 3);
        assert_eq!(
            psapi.get_module_base_name(1024, mods[0]),
            Some("explorer.exe")
        );
        assert_eq!(
            psapi.get_process_memory_info(1024).unwrap().working_set_size,
            64 * 1024 * 1024
        );

        // wtsapi32.dll
        let wts = WtsApi32::new();
        assert_eq!(wts.wts_enumerate_sessions().len(), 2);
        assert_eq!(wts.wts_get_active_console_session_id(), 1);
        assert_eq!(
            wts.wts_query_session_information(1, WtsInfoClass::UserName),
            Some(WtsQueryValue::String("vida".to_string()))
        );

        // powrprof.dll
        let mut pwr = PowrProf::new();
        assert_eq!(pwr.power_get_active_scheme(), GUID_TYPICAL_POWER_SAVINGS);
        pwr.power_set_active_scheme(GUID_MIN_POWER_SAVINGS);
        assert_eq!(pwr.power_get_active_scheme(), GUID_MIN_POWER_SAVINGS);
        assert_eq!(pwr.get_system_power_status().ac_line_status, 1);
        match pwr
            .call_nt_power_information(PowerInformationLevel::ProcessorInformation)
            .unwrap()
        {
            NtPowerInfoOutput::Processors(procs) => assert_eq!(procs.len(), 4),
            _ => panic!("expected processor info"),
        }
    }
}
