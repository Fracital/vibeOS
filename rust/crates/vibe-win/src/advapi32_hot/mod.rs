//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of `advapi32.dll`,
//! `sechost.dll`, and `bcrypt.dll` hot paths (Registry + WOW64 + live change
//! notifications, SIDs/Tokens/DACL `AccessCheck`, Event Log, and CNG RNG/Hash/HMAC/AES).

#![forbid(unsafe_code)]

pub mod registry;
pub mod security_bcrypt;

pub use registry::{
    HKey, LStatus, RegChangeEvent, RegEnumKeyInfo, RegEnumValueInfo, RegKeyInfo,
    RegNotifyCallback, RegValueData, RegistryStore, WatchId, DELETE, ERROR_ACCESS_DENIED,
    ERROR_CHILD_MUST_BE_VOLATILE, ERROR_FILE_NOT_FOUND, ERROR_INVALID_HANDLE,
    ERROR_INVALID_PARAMETER, ERROR_KEY_DELETED,
    ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, HKEY_CLASSES_ROOT, HKEY_CURRENT_CONFIG,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, HKEY_USERS, KEY_ALL_ACCESS, KEY_CREATE_LINK,
    KEY_CREATE_SUB_KEY, KEY_ENUMERATE_SUB_KEYS, KEY_EXECUTE, KEY_NOTIFY, KEY_QUERY_VALUE, KEY_READ,
    KEY_SET_VALUE, KEY_WOW64_32KEY, KEY_WOW64_64KEY, KEY_WRITE, READ_CONTROL, REG_BINARY,
    REG_CREATED_NEW_KEY, REG_DWORD, REG_DWORD_BIG_ENDIAN, REG_DWORD_LITTLE_ENDIAN, REG_EXPAND_SZ,
    REG_LINK, REG_MULTI_SZ, REG_NONE, REG_NOTIFY_CHANGE_ATTRIBUTES, REG_NOTIFY_CHANGE_LAST_SET,
    REG_NOTIFY_CHANGE_NAME, REG_NOTIFY_CHANGE_SECURITY, REG_OPENED_EXISTING_KEY,
    REG_OPTION_NON_VOLATILE, REG_OPTION_VOLATILE, REG_QWORD, REG_QWORD_LITTLE_ENDIAN, REG_SZ,
    STANDARD_RIGHTS_ALL, STANDARD_RIGHTS_READ, STANDARD_RIGHTS_WRITE, SYNCHRONIZE,
};
pub use security_bcrypt::{
    AccessCheckResult, Ace, Acl, AesChainingMode, BcryptAlgHandle, BcryptCipherOutput,
    BcryptHashHandle, BcryptKeyHandle, BcryptProvider, ConvertSidToStringSidW,
    ConvertStringSidToSidW, EventLogHandle, EventLogRecord, GenericMapping, Luid,
    LuidAndAttributes, SecurityDescriptor, SecurityImpersonationLevel, SecurityStore,
    SecurityToken, Sid, SidAndAttributes, TokenElevation, TokenHandle, TokenInformation,
    TokenInformationClass, TokenType, ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE,
    BCRYPT_AES_ALGORITHM, BCRYPT_ALG_HANDLE_HMAC_FLAG, BCRYPT_BLOCK_PADDING, BCRYPT_CHAINING_MODE,
    BCRYPT_CHAIN_MODE_CBC, BCRYPT_CHAIN_MODE_CTR, BCRYPT_CHAIN_MODE_ECB, BCRYPT_CHAIN_MODE_GCM,
    BCRYPT_MD5_ALGORITHM, BCRYPT_RNG_ALGORITHM, BCRYPT_SHA1_ALGORITHM, BCRYPT_SHA256_ALGORITHM,
    BCRYPT_USE_SYSTEM_PREFERRED_RNG, ERROR_INVALID_SID, ERROR_NOT_ALL_ASSIGNED,
    ERROR_NO_SUCH_PRIVILEGE, ERROR_NO_TOKEN, EVENTLOG_AUDIT_FAILURE, EVENTLOG_AUDIT_SUCCESS,
    EVENTLOG_ERROR_TYPE, EVENTLOG_INFORMATION_TYPE, EVENTLOG_SUCCESS, EVENTLOG_WARNING_TYPE,
    GENERIC_ALL, GENERIC_EXECUTE, GENERIC_READ, GENERIC_WRITE, MAXIMUM_ALLOWED,
    SE_BACKUP_PRIVILEGE, SE_CHANGE_NOTIFY_PRIVILEGE, SE_DEBUG_PRIVILEGE, SE_GROUP_ENABLED,
    SE_GROUP_ENABLED_BY_DEFAULT, SE_GROUP_INTEGRITY, SE_GROUP_INTEGRITY_ENABLED,
    SE_GROUP_MANDATORY, SE_GROUP_OWNER, SE_GROUP_USE_FOR_DENY_ONLY, SE_IMPERSONATE_PRIVILEGE,
    SE_PRIVILEGE_ENABLED, SE_PRIVILEGE_ENABLED_BY_DEFAULT, SE_PRIVILEGE_REMOVED,
    SE_RESTORE_PRIVILEGE, SE_SECURITY_PRIVILEGE, SE_SHUTDOWN_PRIVILEGE, SE_TCB_PRIVILEGE,
    STATUS_AUTH_TAG_MISMATCH, STATUS_BUFFER_TOO_SMALL, STATUS_INVALID_HANDLE,
    STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_NOT_SUPPORTED, STATUS_SUCCESS,
    TOKEN_ADJUST_DEFAULT, TOKEN_ADJUST_GROUPS, TOKEN_ADJUST_PRIVILEGES, TOKEN_ADJUST_SESSIONID,
    TOKEN_ALL_ACCESS, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_IMPERSONATE, TOKEN_QUERY,
    TOKEN_QUERY_SOURCE,
};

/// Unified `advapi32.dll` + `sechost.dll` + `bcrypt.dll` host combining the
/// Registry hive tree, Security/Token/EventLog authority, and CNG crypto provider.
#[derive(Debug, Clone)]
pub struct Advapi32HotHost {
    pub registry: RegistryStore,
    pub security: SecurityStore,
    pub bcrypt: BcryptProvider,
}

impl Default for Advapi32HotHost {
    fn default() -> Self {
        Self::new()
    }
}

impl Advapi32HotHost {
    pub fn new() -> Self {
        Self {
            registry: RegistryStore::new(),
            security: SecurityStore::new(),
            bcrypt: BcryptProvider::new(),
        }
    }

    /// Creates a host with a deterministic CNG PRNG seed.
    pub fn with_rng_seed(seed: u64) -> Self {
        Self {
            registry: RegistryStore::new(),
            security: SecurityStore::new(),
            bcrypt: BcryptProvider::with_rng_seed(seed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    fn hex(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for &b in bytes {
            s.push_str(&format!("{:02x}", b));
        }
        s
    }

    fn from_hex(s: &str) -> Vec<u8> {
        let clean: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
        assert_eq!(clean.len() % 2, 0);
        let mut out = Vec::with_capacity(clean.len() / 2);
        for pair in clean.chunks_exact(2) {
            let hi = (pair[0] as char).to_digit(16).unwrap() as u8;
            let lo = (pair[1] as char).to_digit(16).unwrap() as u8;
            out.push((hi << 4) | lo);
        }
        out
    }

    #[test]
    fn registry_crud_types_enum_and_delete_tree() {
        let mut host = Advapi32HotHost::new();

        // Create key -> REG_CREATED_NEW_KEY, reopen -> REG_OPENED_EXISTING_KEY.
        let (hkey, disp1) = host
            .registry
            .RegCreateKeyExW(
                HKEY_CURRENT_USER,
                "Software\\VibeOS\\App",
                0,
                "AppClass",
                REG_OPTION_NON_VOLATILE,
                KEY_ALL_ACCESS,
            )
            .unwrap();
        assert_eq!(disp1, REG_CREATED_NEW_KEY);

        let (hkey2, disp2) = host
            .registry
            .RegCreateKeyExW(
                HKEY_CURRENT_USER,
                "software\\vibeos\\app",
                0,
                "",
                REG_OPTION_NON_VOLATILE,
                KEY_READ,
            )
            .unwrap();
        assert_eq!(disp2, REG_OPENED_EXISTING_KEY);

        // Read-only handle cannot write.
        assert_eq!(
            host.registry
                .set_value_data(hkey2, "Blocked", &RegValueData::dword(1)),
            ERROR_ACCESS_DENIED
        );

        // Store all value types.
        assert_eq!(
            host.registry
                .set_value_data(hkey, "Title", &RegValueData::sz("vibeOS")),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry
                .set_value_data(hkey, "Path", &RegValueData::expand_sz("%SystemRoot%\\cmd.exe")),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry
                .set_value_data(hkey, "Blob", &RegValueData::binary([0xDE, 0xAD, 0xBE, 0xEF])),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry
                .set_value_data(hkey, "Count", &RegValueData::dword(42)),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry
                .set_value_data(hkey, "Big", &RegValueData::qword(0x0102_0304_0506_0708)),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry
                .set_value_data(hkey, "List", &RegValueData::multi_sz(&["alpha", "beta", "gamma"])),
            ERROR_SUCCESS
        );

        // Query values case-insensitively through the read-only handle.
        assert_eq!(
            host.registry
                .RegQueryValueExW(hkey2, "title")
                .unwrap()
                .as_string()
                .as_deref(),
            Some("vibeOS")
        );
        assert_eq!(
            host.registry
                .RegQueryValueExW(hkey2, "PATH")
                .unwrap()
                .as_string()
                .as_deref(),
            Some("%SystemRoot%\\cmd.exe")
        );
        assert_eq!(
            host.registry.RegQueryValueExW(hkey2, "blob").unwrap().data,
            vec![0xDE, 0xAD, 0xBE, 0xEF]
        );
        assert_eq!(
            host.registry
                .RegQueryValueExW(hkey2, "count")
                .unwrap()
                .as_dword(),
            Some(42)
        );
        assert_eq!(
            host.registry
                .RegQueryValueExW(hkey2, "big")
                .unwrap()
                .as_qword(),
            Some(0x0102_0304_0506_0708)
        );
        assert_eq!(
            host.registry
                .RegQueryValueExW(hkey2, "list")
                .unwrap()
                .as_multi_sz(),
            Some(vec![
                "alpha".to_string(),
                "beta".to_string(),
                "gamma".to_string()
            ])
        );

        // Create child subkeys and check RegQueryInfoKeyW + RegEnumKeyExW + RegEnumValueW.
        let (child, _) = host
            .registry
            .RegCreateKeyExW(hkey, "ChildA\\GrandChild", 0, "", 0, KEY_ALL_ACCESS)
            .unwrap();
        assert_eq!(host.registry.RegCloseKey(child), ERROR_SUCCESS);

        let info = host.registry.RegQueryInfoKeyW(hkey).unwrap();
        assert_eq!(info.class, "AppClass");
        assert_eq!(info.subkey_count, 1);
        assert_eq!(info.value_count, 6);

        let enum_k0 = host.registry.RegEnumKeyExW(hkey, 0).unwrap();
        assert_eq!(enum_k0.name, "ChildA");
        assert_eq!(host.registry.RegEnumKeyExW(hkey, 1), Err(ERROR_NO_MORE_ITEMS));

        let mut value_names = Vec::new();
        for idx in 0..10 {
            match host.registry.RegEnumValueW(hkey, idx) {
                Ok(v) => value_names.push(v.name),
                Err(ERROR_NO_MORE_ITEMS) => break,
                Err(e) => panic!("unexpected error {e}"),
            }
        }
        assert_eq!(value_names.len(), 6);

        // Delete a single value.
        assert_eq!(host.registry.RegDeleteValueW(hkey, "Count"), ERROR_SUCCESS);
        assert_eq!(
            host.registry.RegQueryValueExW(hkey, "Count"),
            Err(ERROR_FILE_NOT_FOUND)
        );

        // RegDeleteKeyExW must refuse non-empty key, RegDeleteTreeW removes subtree.
        assert_eq!(
            host.registry.RegDeleteKeyExW(hkey, "ChildA", 0, 0),
            ERROR_ACCESS_DENIED
        );
        assert_eq!(
            host.registry.RegDeleteTreeW(hkey, Some("ChildA")),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry.RegOpenKeyExW(hkey, "ChildA", 0, KEY_READ),
            Err(ERROR_FILE_NOT_FOUND)
        );

        assert_eq!(host.registry.RegCloseKey(hkey), ERROR_SUCCESS);
        assert_eq!(host.registry.RegCloseKey(hkey2), ERROR_SUCCESS);
    }

    #[test]
    fn registry_wow64_redirection_and_live_watchers() {
        let mut host = Advapi32HotHost::new();

        // Write different values to 64-bit vs 32-bit WOW64 views of HKLM\SOFTWARE\Vendor.
        let (h64, _) = host
            .registry
            .RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                "SOFTWARE\\Vendor",
                0,
                "",
                0,
                KEY_ALL_ACCESS | KEY_WOW64_64KEY,
            )
            .unwrap();
        let (h32, _) = host
            .registry
            .RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                "SOFTWARE\\Vendor",
                0,
                "",
                0,
                KEY_ALL_ACCESS | KEY_WOW64_32KEY,
            )
            .unwrap();

        assert_eq!(
            host.registry.handle_path(h64).as_deref(),
            Some("HKEY_LOCAL_MACHINE\\SOFTWARE\\Vendor")
        );
        assert_eq!(
            host.registry.handle_path(h32).as_deref(),
            Some("HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Vendor")
        );

        assert_eq!(
            host.registry
                .set_value_data(h64, "Arch", &RegValueData::sz("x64")),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry
                .set_value_data(h32, "Arch", &RegValueData::sz("x86")),
            ERROR_SUCCESS
        );

        assert_eq!(
            host.registry
                .RegQueryValueExW(h64, "Arch")
                .unwrap()
                .as_string()
                .as_deref(),
            Some("x64")
        );
        assert_eq!(
            host.registry
                .RegQueryValueExW(h32, "Arch")
                .unwrap()
                .as_string()
                .as_deref(),
            Some("x86")
        );

        // Register a live subtree watcher on h64.
        let events: Arc<Mutex<Vec<RegChangeEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);
        let _watch_id = host
            .registry
            .RegNotifyChangeKeyValue(
                h64,
                true,
                REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
                move |ev| {
                    events_clone.lock().unwrap().push(ev.clone());
                },
            )
            .unwrap();

        let (sub, _) = host
            .registry
            .RegCreateKeyExW(h64, "Nested", 0, "", 0, KEY_ALL_ACCESS)
            .unwrap();
        assert_eq!(
            host.registry
                .set_value_data(sub, "Flag", &RegValueData::dword(7)),
            ERROR_SUCCESS
        );

        {
            let recorded = events.lock().unwrap();
            assert!(
                recorded
                    .iter()
                    .any(|e| e.notify_filter == REG_NOTIFY_CHANGE_NAME
                        && e.changed_path.ends_with("\\Nested")),
                "expected subkey creation event, got {recorded:?}"
            );
            assert!(
                recorded.iter().any(|e| e.notify_filter == REG_NOTIFY_CHANGE_LAST_SET
                    && e.value_name.as_deref() == Some("Flag")),
                "expected nested value write event, got {recorded:?}"
            );
        }

        // Closing the watched handle detaches its live watcher.
        assert_eq!(host.registry.RegCloseKey(h64), ERROR_SUCCESS);
        let before = events.lock().unwrap().len();
        assert_eq!(
            host.registry
                .set_value_data(sub, "AfterClose", &RegValueData::dword(9)),
            ERROR_SUCCESS
        );
        assert_eq!(events.lock().unwrap().len(), before);
        assert_eq!(host.registry.RegCloseKey(sub), ERROR_SUCCESS);
        assert_eq!(host.registry.RegCloseKey(h32), ERROR_SUCCESS);
    }

    #[test]
    fn sid_conversion_and_token_lifecycle() {
        // Well-known SIDs and string/binary round-trips.
        assert_eq!(ConvertSidToStringSidW(&Sid::local_system()), "S-1-5-18");
        assert_eq!(
            ConvertSidToStringSidW(&Sid::administrators()),
            "S-1-5-32-544"
        );
        assert_eq!(ConvertSidToStringSidW(&Sid::users()), "S-1-5-32-545");
        assert_eq!(ConvertSidToStringSidW(&Sid::everyone()), "S-1-1-0");

        let parsed = ConvertStringSidToSidW("S-1-5-21-3623811015-3361044348-30300820-1013").unwrap();
        assert_eq!(
            ConvertSidToStringSidW(&parsed),
            "S-1-5-21-3623811015-3361044348-30300820-1013"
        );
        let bin = parsed.to_bytes();
        assert_eq!(Sid::from_bytes(&bin).unwrap(), parsed);

        // Hex authority (>= 2^32).
        let hex_sid = ConvertStringSidToSidW("S-1-0x100000001-42").unwrap();
        assert_eq!(ConvertSidToStringSidW(&hex_sid), "S-1-0x100000001-42");

        // Token APIs.
        let mut host = Advapi32HotHost::new();
        let sys_tok = host
            .security
            .OpenProcessToken(4, TOKEN_ALL_ACCESS)
            .unwrap();

        // Thread without impersonation returns ERROR_NO_TOKEN.
        assert_eq!(
            host.security.OpenThreadToken(99, TOKEN_QUERY, false),
            Err(ERROR_NO_TOKEN)
        );

        // Duplicate to impersonation token and attach to thread 99.
        let imp_tok = host
            .security
            .DuplicateTokenEx(
                sys_tok,
                TOKEN_QUERY | TOKEN_IMPERSONATE | TOKEN_ADJUST_PRIVILEGES,
                SecurityImpersonationLevel::SecurityImpersonation,
                TokenType::TokenImpersonation,
            )
            .unwrap();

        match host
            .security
            .GetTokenInformation(imp_tok, TokenInformationClass::TokenUser)
            .unwrap()
        {
            TokenInformation::TokenUser(u) => assert_eq!(u.sid, Sid::local_system()),
            other => panic!("unexpected {other:?}"),
        }
        match host
            .security
            .GetTokenInformation(imp_tok, TokenInformationClass::TokenElevation)
            .unwrap()
        {
            TokenInformation::TokenElevation(e) => assert!(e.token_is_elevated),
            other => panic!("unexpected {other:?}"),
        }
        match host
            .security
            .GetTokenInformation(imp_tok, TokenInformationClass::TokenIntegrityLevel)
            .unwrap()
        {
            TokenInformation::TokenIntegrityLevel(il) => {
                assert_eq!(il.sid, Sid::system_integrity())
            }
            other => panic!("unexpected {other:?}"),
        }

        assert!(host
            .security
            .CheckTokenMembership(imp_tok, &Sid::administrators())
            .unwrap());
        assert!(!host
            .security
            .CheckTokenMembership(imp_tok, &Sid::users())
            .unwrap());

        // Enable SeBackupPrivilege and request a non-existent privilege -> ERROR_NOT_ALL_ASSIGNED.
        let (prev, status) = host
            .security
            .AdjustTokenPrivileges(
                imp_tok,
                false,
                &[
                    LuidAndAttributes {
                        luid: Luid::new(SE_BACKUP_PRIVILEGE, 0),
                        attributes: SE_PRIVILEGE_ENABLED,
                    },
                    LuidAndAttributes {
                        luid: Luid::new(999, 0),
                        attributes: SE_PRIVILEGE_ENABLED,
                    },
                ],
            )
            .unwrap();
        assert_eq!(status, ERROR_NOT_ALL_ASSIGNED);
        assert_eq!(prev.len(), 1);
        assert_eq!(prev[0].attributes & SE_PRIVILEGE_ENABLED, 0);

        match host
            .security
            .GetTokenInformation(imp_tok, TokenInformationClass::TokenPrivileges)
            .unwrap()
        {
            TokenInformation::TokenPrivileges(privs) => {
                let backup = privs
                    .iter()
                    .find(|p| p.luid == Luid::new(SE_BACKUP_PRIVILEGE, 0))
                    .unwrap();
                assert_ne!(backup.attributes & SE_PRIVILEGE_ENABLED, 0);
            }
            other => panic!("unexpected {other:?}"),
        }

        assert_eq!(host.security.CloseToken(imp_tok), ERROR_SUCCESS);
        assert_eq!(host.security.CloseToken(sys_tok), ERROR_SUCCESS);
    }

    #[test]
    fn dacl_access_check_and_event_log() {
        let mut host = Advapi32HotHost::new();
        let alice = Sid::new(5, vec![21, 100, 200, 300, 1001]);
        host.security
            .set_process_token(100, SecurityToken::standard_user_token(alice.clone()));
        let tok = host
            .security
            .OpenProcessToken(100, TOKEN_QUERY | TOKEN_DUPLICATE)
            .unwrap();

        let mapping = GenericMapping {
            generic_read: 0x0001,
            generic_write: 0x0002,
            generic_execute: 0x0004,
            generic_all: 0x0007,
        };

        // Deny Alice write, allow Users read+write.
        let sd = SecurityDescriptor {
            owner: Some(Sid::administrators()),
            group: Some(Sid::administrators()),
            dacl: Some(Acl::new(vec![
                Ace::access_denied(alice.clone(), 0x0002),
                Ace::access_allowed(Sid::users(), 0x0003),
            ])),
        };

        let read_res = host
            .security
            .AccessCheck(&sd, tok, GENERIC_READ, &mapping)
            .unwrap();
        assert!(read_res.access_status);
        assert_eq!(read_res.granted_access, 0x0001);

        let write_res = host
            .security
            .AccessCheck(&sd, tok, GENERIC_WRITE, &mapping)
            .unwrap();
        assert!(!write_res.access_status);
        assert_eq!(write_res.granted_access, 0);

        // Empty DACL denies everything; NULL DACL allows everything.
        let empty_sd = SecurityDescriptor {
            owner: None,
            group: None,
            dacl: Some(Acl::default()),
        };
        assert!(
            !host
                .security
                .AccessCheck(&empty_sd, tok, GENERIC_READ, &mapping)
                .unwrap()
                .access_status
        );
        let null_sd = SecurityDescriptor::default();
        assert!(
            host.security
                .AccessCheck(&null_sd, tok, GENERIC_ALL, &mapping)
                .unwrap()
                .access_status
        );

        // Event Log lifecycle.
        let elog = host
            .security
            .RegisterEventSourceW(None, "VibeOS-Security")
            .unwrap();
        assert_eq!(
            host.security.ReportEventW(
                elog,
                EVENTLOG_AUDIT_FAILURE,
                1,
                4625,
                Some(&alice),
                &["Access denied for write"],
                &[0x01, 0x02],
            ),
            ERROR_SUCCESS
        );
        assert_eq!(host.security.event_records().len(), 1);
        assert_eq!(host.security.event_records()[0].event_id, 4625);
        assert_eq!(host.security.event_records()[0].source_name, "VibeOS-Security");
        assert_eq!(host.security.DeregisterEventSource(elog), ERROR_SUCCESS);
        assert_eq!(
            host.security
                .ReportEventW(elog, EVENTLOG_INFORMATION_TYPE, 0, 1, None, &[], &[]),
            ERROR_INVALID_HANDLE
        );
    }

    #[test]
    fn bcrypt_rfc_hashes_and_hmac_sha256() {
        let mut host = Advapi32HotHost::new();

        // SHA-256 ("abc" and empty) - FIPS 180-4.
        let sha256_alg = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_SHA256_ALGORITHM, None, 0)
            .unwrap();
        let h = host.bcrypt.BCryptCreateHash(sha256_alg, None, 0).unwrap();
        assert_eq!(host.bcrypt.BCryptHashData(h, b"abc", 0), STATUS_SUCCESS);
        let mut digest = [0u8; 32];
        assert_eq!(host.bcrypt.BCryptFinishHash(h, &mut digest, 0), STATUS_SUCCESS);
        assert_eq!(
            hex(&digest),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(host.bcrypt.BCryptDestroyHash(h), STATUS_SUCCESS);

        // Empty SHA-256.
        let h_empty = host.bcrypt.BCryptCreateHash(sha256_alg, None, 0).unwrap();
        assert_eq!(
            host.bcrypt.BCryptFinishHash(h_empty, &mut digest, 0),
            STATUS_SUCCESS
        );
        assert_eq!(
            hex(&digest),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(host.bcrypt.BCryptDestroyHash(h_empty), STATUS_SUCCESS);
        assert_eq!(
            host.bcrypt.BCryptCloseAlgorithmProvider(sha256_alg, 0),
            STATUS_SUCCESS
        );

        // SHA-1 ("abc") - FIPS 180-4 / RFC 3174.
        let sha1_alg = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_SHA1_ALGORITHM, None, 0)
            .unwrap();
        let h1 = host.bcrypt.BCryptCreateHash(sha1_alg, None, 0).unwrap();
        assert_eq!(host.bcrypt.BCryptHashData(h1, b"abc", 0), STATUS_SUCCESS);
        let mut sha1_out = [0u8; 20];
        assert_eq!(
            host.bcrypt.BCryptFinishHash(h1, &mut sha1_out, 0),
            STATUS_SUCCESS
        );
        assert_eq!(hex(&sha1_out), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(host.bcrypt.BCryptDestroyHash(h1), STATUS_SUCCESS);
        assert_eq!(
            host.bcrypt.BCryptCloseAlgorithmProvider(sha1_alg, 0),
            STATUS_SUCCESS
        );

        // MD5 ("message digest") - RFC 1321.
        let md5_alg = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_MD5_ALGORITHM, None, 0)
            .unwrap();
        let hm = host.bcrypt.BCryptCreateHash(md5_alg, None, 0).unwrap();
        assert_eq!(
            host.bcrypt.BCryptHashData(hm, b"message digest", 0),
            STATUS_SUCCESS
        );
        let mut md5_out = [0u8; 16];
        assert_eq!(
            host.bcrypt.BCryptFinishHash(hm, &mut md5_out, 0),
            STATUS_SUCCESS
        );
        assert_eq!(hex(&md5_out), "f96b697d7cb7938d525a2f31aaf161d0");
        assert_eq!(host.bcrypt.BCryptDestroyHash(hm), STATUS_SUCCESS);
        assert_eq!(
            host.bcrypt.BCryptCloseAlgorithmProvider(md5_alg, 0),
            STATUS_SUCCESS
        );

        // HMAC-SHA256 - RFC 4231 Test Cases 1 and 2.
        let hmac_alg = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_SHA256_ALGORITHM, None, BCRYPT_ALG_HANDLE_HMAC_FLAG)
            .unwrap();

        // Test Case 1: key = 0x0b * 20, data = "Hi There".
        let key1 = [0x0bu8; 20];
        let hh1 = host
            .bcrypt
            .BCryptCreateHash(hmac_alg, Some(&key1), 0)
            .unwrap();
        assert_eq!(host.bcrypt.BCryptHashData(hh1, b"Hi There", 0), STATUS_SUCCESS);
        let mut mac1 = [0u8; 32];
        assert_eq!(host.bcrypt.BCryptFinishHash(hh1, &mut mac1, 0), STATUS_SUCCESS);
        assert_eq!(
            hex(&mac1),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        assert_eq!(host.bcrypt.BCryptDestroyHash(hh1), STATUS_SUCCESS);

        // Test Case 2: key = "Jefe", data = "what do ya want for nothing?".
        let hh2 = host
            .bcrypt
            .BCryptCreateHash(hmac_alg, Some(b"Jefe"), 0)
            .unwrap();
        assert_eq!(
            host.bcrypt
                .BCryptHashData(hh2, b"what do ya want for nothing?", 0),
            STATUS_SUCCESS
        );
        let mut mac2 = [0u8; 32];
        assert_eq!(host.bcrypt.BCryptFinishHash(hh2, &mut mac2, 0), STATUS_SUCCESS);
        assert_eq!(
            hex(&mac2),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        assert_eq!(host.bcrypt.BCryptDestroyHash(hh2), STATUS_SUCCESS);
        assert_eq!(
            host.bcrypt.BCryptCloseAlgorithmProvider(hmac_alg, 0),
            STATUS_SUCCESS
        );
    }

    #[test]
    fn bcrypt_aes128_and_aes256_ecb_cbc_ctr_gcm_and_rng() {
        let mut host = Advapi32HotHost::with_rng_seed(0x1234_5678_9ABC_DEF0);

        // 1. FIPS 197 Appendix C.1 (AES-128 ECB) & C.3 (AES-256 ECB).
        let aes_alg = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_AES_ALGORITHM, None, 0)
            .unwrap();
        assert_eq!(
            host.bcrypt
                .BCryptSetProperty(aes_alg, BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_ECB),
            STATUS_SUCCESS
        );

        let k128 = from_hex("000102030405060708090a0b0c0d0e0f");
        let pt128 = from_hex("00112233445566778899aabbccddeeff");
        let kh128 = host
            .bcrypt
            .BCryptGenerateSymmetricKey(aes_alg, &k128, 0)
            .unwrap();
        let ct128 = host
            .bcrypt
            .BCryptEncrypt(kh128, &pt128, None, None, 0)
            .unwrap();
        assert_eq!(hex(&ct128.ciphertext), "69c4e0d86a7b0430d8cdb78070b4c55a");
        assert_eq!(
            host.bcrypt
                .BCryptDecrypt(kh128, &ct128.ciphertext, None, None, None, 0)
                .unwrap(),
            pt128
        );
        assert_eq!(host.bcrypt.BCryptDestroyKey(kh128), STATUS_SUCCESS);

        let k256 =
            from_hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
        let kh256 = host
            .bcrypt
            .BCryptGenerateSymmetricKey(aes_alg, &k256, 0)
            .unwrap();
        let ct256 = host
            .bcrypt
            .BCryptEncrypt(kh256, &pt128, None, None, 0)
            .unwrap();
        assert_eq!(hex(&ct256.ciphertext), "8ea2b7ca516745bfeafc49904b496089");
        assert_eq!(
            host.bcrypt
                .BCryptDecrypt(kh256, &ct256.ciphertext, None, None, None, 0)
                .unwrap(),
            pt128
        );
        assert_eq!(host.bcrypt.BCryptDestroyKey(kh256), STATUS_SUCCESS);

        // 2. NIST SP 800-38A F.2.1 AES-128-CBC + PKCS#7 round-trip.
        assert_eq!(
            host.bcrypt
                .BCryptSetProperty(aes_alg, BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_CBC),
            STATUS_SUCCESS
        );
        let cbc_key = from_hex("2b7e151628aed2a6abf7158809cf4f3c");
        let cbc_iv = from_hex("000102030405060708090a0b0c0d0e0f");
        let cbc_pt = from_hex("6bc1bee22e409f96e93d7e117393172a");
        let kh_cbc = host
            .bcrypt
            .BCryptGenerateSymmetricKey(aes_alg, &cbc_key, 0)
            .unwrap();
        let cbc_ct = host
            .bcrypt
            .BCryptEncrypt(kh_cbc, &cbc_pt, Some(&cbc_iv), None, 0)
            .unwrap();
        assert_eq!(hex(&cbc_ct.ciphertext), "7649abac8119b246cee98e9b12e9197d");

        // PKCS#7 padded CBC round-trip on non-block-aligned payload.
        let msg = b"vibeOS advapi32 + bcrypt hot path!";
        let padded_ct = host
            .bcrypt
            .BCryptEncrypt(kh_cbc, msg, Some(&cbc_iv), None, BCRYPT_BLOCK_PADDING)
            .unwrap();
        assert_eq!(padded_ct.ciphertext.len(), 48);
        let recovered = host
            .bcrypt
            .BCryptDecrypt(
                kh_cbc,
                &padded_ct.ciphertext,
                Some(&cbc_iv),
                None,
                None,
                BCRYPT_BLOCK_PADDING,
            )
            .unwrap();
        assert_eq!(recovered, msg);
        assert_eq!(host.bcrypt.BCryptDestroyKey(kh_cbc), STATUS_SUCCESS);

        // 3. NIST SP 800-38A F.5.1 AES-128-CTR.
        assert_eq!(
            host.bcrypt
                .BCryptSetProperty(aes_alg, BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_CTR),
            STATUS_SUCCESS
        );
        let ctr_iv = from_hex("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
        let kh_ctr = host
            .bcrypt
            .BCryptGenerateSymmetricKey(aes_alg, &cbc_key, 0)
            .unwrap();
        let ctr_ct = host
            .bcrypt
            .BCryptEncrypt(kh_ctr, &cbc_pt, Some(&ctr_iv), None, 0)
            .unwrap();
        assert_eq!(hex(&ctr_ct.ciphertext), "874d6191b620e3261bef6864990db6ce");
        assert_eq!(
            host.bcrypt
                .BCryptDecrypt(kh_ctr, &ctr_ct.ciphertext, Some(&ctr_iv), None, None, 0)
                .unwrap(),
            cbc_pt
        );
        assert_eq!(host.bcrypt.BCryptDestroyKey(kh_ctr), STATUS_SUCCESS);

        // 4. NIST SP 800-38D Test Case 4 (AES-128-GCM with AAD) + tamper detection.
        assert_eq!(
            host.bcrypt
                .BCryptSetProperty(aes_alg, BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_GCM),
            STATUS_SUCCESS
        );
        let gcm_key = from_hex("feffe9928665731c6d6a8f9467308308");
        let gcm_iv = from_hex("cafebabefacedbaddecaf888");
        let gcm_pt = from_hex(
            "d9313225f88406e5a55909c5aff5269a\
             86a7a9531534f7da2e4c303d8a318a72\
             1c3c0c95956809532fcf0e2449a6b525\
             b16aedf5aa0de657ba637b39",
        );
        let gcm_aad = from_hex("feedfacedeadbeeffeedfacedeadbeefabaddad2");
        let kh_gcm = host
            .bcrypt
            .BCryptGenerateSymmetricKey(aes_alg, &gcm_key, 0)
            .unwrap();
        let gcm_out = host
            .bcrypt
            .BCryptEncrypt(kh_gcm, &gcm_pt, Some(&gcm_iv), Some(&gcm_aad), 0)
            .unwrap();
        assert_eq!(
            hex(&gcm_out.ciphertext),
            "42831ec2217774244b7221b784d0d49c\
             e3aa212f2c02a4e035c17e2329aca12e\
             21d514b25466931c7d8f6a5aac84aa05\
             1ba30b396a0aac973d58e091"
        );
        let tag = gcm_out.tag.unwrap();
        assert_eq!(hex(&tag), "5bc94fbc3221a5db94fae95ae7121a47");

        // Valid decrypt succeeds; tampering ciphertext triggers STATUS_AUTH_TAG_MISMATCH.
        assert_eq!(
            host.bcrypt
                .BCryptDecrypt(
                    kh_gcm,
                    &gcm_out.ciphertext,
                    Some(&gcm_iv),
                    Some(&gcm_aad),
                    Some(&tag),
                    0
                )
                .unwrap(),
            gcm_pt
        );
        let mut tampered = gcm_out.ciphertext.clone();
        tampered[0] ^= 0x01;
        assert_eq!(
            host.bcrypt.BCryptDecrypt(
                kh_gcm,
                &tampered,
                Some(&gcm_iv),
                Some(&gcm_aad),
                Some(&tag),
                0
            ),
            Err(STATUS_AUTH_TAG_MISMATCH)
        );
        assert_eq!(host.bcrypt.BCryptDestroyKey(kh_gcm), STATUS_SUCCESS);
        assert_eq!(
            host.bcrypt.BCryptCloseAlgorithmProvider(aes_alg, 0),
            STATUS_SUCCESS
        );

        // 5. BCryptGenRandom via provider handle and BCRYPT_USE_SYSTEM_PREFERRED_RNG.
        let rng_alg = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_RNG_ALGORITHM, None, 0)
            .unwrap();
        let mut r1 = [0u8; 32];
        let mut r2 = [0u8; 32];
        assert_eq!(
            host.bcrypt.BCryptGenRandom(Some(rng_alg), &mut r1, 0),
            STATUS_SUCCESS
        );
        assert_eq!(
            host.bcrypt
                .BCryptGenRandom(None, &mut r2, BCRYPT_USE_SYSTEM_PREFERRED_RNG),
            STATUS_SUCCESS
        );
        assert_ne!(r1, [0u8; 32]);
        assert_ne!(r1, r2);
        assert_eq!(
            host.bcrypt.BCryptCloseAlgorithmProvider(rng_alg, 0),
            STATUS_SUCCESS
        );
    }

    #[test]
    fn host_end_to_end_registry_security_and_crypto_integration() {
        let mut host = Advapi32HotHost::with_rng_seed(0xCAFE_BABE);

        // Generate a random 32-byte AES-256 key, encrypt a secret, store it in HKLM,
        // read it back, decrypt, and audit via Event Log.
        let mut key = [0u8; 32];
        let mut iv = [0u8; 12];
        assert_eq!(
            host.bcrypt
                .BCryptGenRandom(None, &mut key, BCRYPT_USE_SYSTEM_PREFERRED_RNG),
            STATUS_SUCCESS
        );
        assert_eq!(
            host.bcrypt
                .BCryptGenRandom(None, &mut iv, BCRYPT_USE_SYSTEM_PREFERRED_RNG),
            STATUS_SUCCESS
        );

        let aes = host
            .bcrypt
            .BCryptOpenAlgorithmProvider(BCRYPT_AES_ALGORITHM, None, 0)
            .unwrap();
        assert_eq!(
            host.bcrypt
                .BCryptSetProperty(aes, BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_GCM),
            STATUS_SUCCESS
        );
        let kh = host.bcrypt.BCryptGenerateSymmetricKey(aes, &key, 0).unwrap();
        let sealed = host
            .bcrypt
            .BCryptEncrypt(kh, b"top-secret-token", Some(&iv), Some(b"HKLM"), 0)
            .unwrap();

        let (hk, _) = host
            .registry
            .RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                "SOFTWARE\\VibeOS\\Secrets",
                0,
                "",
                REG_OPTION_VOLATILE,
                KEY_ALL_ACCESS,
            )
            .unwrap();
        assert_eq!(
            host.registry
                .set_value_data(hk, "Ciphertext", &RegValueData::binary(sealed.ciphertext)),
            ERROR_SUCCESS
        );
        assert_eq!(
            host.registry.set_value_data(
                hk,
                "Tag",
                &RegValueData::binary(sealed.tag.unwrap().to_vec())
            ),
            ERROR_SUCCESS
        );

        let stored_ct = host.registry.RegQueryValueExW(hk, "Ciphertext").unwrap().data;
        let stored_tag = host.registry.RegQueryValueExW(hk, "Tag").unwrap().data;
        let plain = host
            .bcrypt
            .BCryptDecrypt(kh, &stored_ct, Some(&iv), Some(b"HKLM"), Some(&stored_tag), 0)
            .unwrap();
        assert_eq!(plain, b"top-secret-token");

        let elog = host
            .security
            .RegisterEventSourceW(Some("\\\\LOCALHOST"), "VibeOS-Vault")
            .unwrap();
        assert_eq!(
            host.security.ReportEventW(
                elog,
                EVENTLOG_AUDIT_SUCCESS,
                0,
                1000,
                Some(&Sid::local_system()),
                &["Secret unsealed"],
                &[],
            ),
            ERROR_SUCCESS
        );
        assert_eq!(host.security.event_records().len(), 1);
        assert_eq!(host.security.DeregisterEventSource(elog), ERROR_SUCCESS);
        assert_eq!(host.registry.RegCloseKey(hk), ERROR_SUCCESS);
        assert_eq!(host.bcrypt.BCryptDestroyKey(kh), STATUS_SUCCESS);
        assert_eq!(host.bcrypt.BCryptCloseAlgorithmProvider(aes, 0), STATUS_SUCCESS);
    }
}
