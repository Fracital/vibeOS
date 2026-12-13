//! `sppc.dll` and `sppcext.dll` implementation.
//!
//! Covers the Software Licensing Client (`SLOpen`, `SLClose`,
//! `SLGetLicensingStatusInformation`, `SLGetWindowsInformationDWORD`, genuine
//! activated state) and Software Protection Platform Extended (`sppcext.dll`:
//! KMS/MAK/Digital License token cache and `SLActivateProduct`).

use std::collections::BTreeMap;

// Standard Software Licensing HRESULT / status codes.
pub const SL_S_OK: i32 = 0;
pub const SL_E_INVALID_HANDLE: i32 = 0x8007_0006u32 as i32;
pub const SL_E_INVALID_ARG: i32 = 0x8007_0057u32 as i32;
pub const SL_E_VALUE_NOT_FOUND: i32 = 0xC004_F012u32 as i32;
pub const SL_E_PRODUCT_SKU_NOT_INSTALLED: i32 = 0xC004_F015u32 as i32;
pub const SL_E_PKEY_INVALID_KEY: i32 = 0xC004_F050u32 as i32;
pub const SL_E_KMS_SERVER_NOT_CONFIGURED: i32 = 0xC004_F074u32 as i32;

/// Well-known Windows Application ID (SLID).
pub const WINDOWS_APP_SLID: &str = "55c92734-d682-4d71-983e-d6ec3f16059f";
/// Default Windows 10/11 Pro SKU SLID.
pub const WINDOWS_PRO_SKU_SLID: &str = "2de67392-b7a7-462a-b1ca-108dd189f588";

/// `SL_LICENSING_STATUS` values returned by `SLGetLicensingStatusInformation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum SlLicensingStatus {
    Unlicensed = 0,
    Licensed = 1,
    InGracePeriod = 2,
    Notification = 3,
    ExtendedGrace = 4,
}

/// Genuine local status returned by `SLIsGenuineLocal`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum SlGenuineState {
    IsGenuine = 0,
    IsInvalid = 1,
    Offline = 2,
    Last = 3,
}

/// Entry returned by `SLGetLicensingStatusInformation`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlStatusInfo {
    pub sku_id: String,
    pub status: SlLicensingStatus,
    pub grace_time_minutes: u32,
    pub total_grace_days: u32,
    pub reason_hresult: i32,
    pub validity_expiration_utc: u64,
}

/// `sppc.dll` Software Licensing Client state.
#[derive(Debug, Clone)]
pub struct SppcState {
    next_handle: u32,
    open_handles: BTreeMap<u32, bool>,
    sku_statuses: BTreeMap<String, SlStatusInfo>,
    dword_policies: BTreeMap<String, u32>,
    string_policies: BTreeMap<String, String>,
    genuine_state: SlGenuineState,
}

impl Default for SppcState {
    fn default() -> Self {
        Self::new()
    }
}

impl SppcState {
    /// Creates an initialized `SppcState` representing a genuine, activated Windows installation.
    pub fn new() -> Self {
        let mut sku_statuses = BTreeMap::new();
        sku_statuses.insert(
            WINDOWS_PRO_SKU_SLID.to_string(),
            SlStatusInfo {
                sku_id: WINDOWS_PRO_SKU_SLID.to_string(),
                status: SlLicensingStatus::Licensed,
                grace_time_minutes: 0,
                total_grace_days: 0,
                reason_hresult: SL_S_OK,
                validity_expiration_utc: 0,
            },
        );

        let mut dword_policies = BTreeMap::new();
        dword_policies.insert("Security-SPP-GenuineLocalStatus".to_string(), 1);
        dword_policies.insert("Kernel-ProductInfo".to_string(), 0x0000_0030); // PRODUCT_PROFESSIONAL
        dword_policies.insert("Kernel-ExpirationDate".to_string(), 0);
        dword_policies.insert("WorkstationService-DomainJoinEnabled".to_string(), 1);
        dword_policies.insert(
            "TerminalServices-RemoteConnectionManager-AllowRemoteConnections".to_string(),
            1,
        );
        dword_policies.insert(
            "TerminalServices-RemoteConnectionManager-MaxUserSessions".to_string(),
            2,
        );
        dword_policies.insert("Microsoft-Windows-Core-AllowHyperV".to_string(), 1);
        dword_policies.insert("Shell-InBoxGames-FreeCell-EnableGame".to_string(), 1);

        let mut string_policies = BTreeMap::new();
        string_policies.insert(
            "Kernel-EditionID".to_string(),
            "Professional".to_string(),
        );
        string_policies.insert(
            "Security-SPP-ActivationChannel".to_string(),
            "DigitalLicense".to_string(),
        );

        Self {
            next_handle: 0x6000,
            open_handles: BTreeMap::new(),
            sku_statuses,
            dword_policies,
            string_policies,
            genuine_state: SlGenuineState::IsGenuine,
        }
    }

    /// `SLOpen`: opens a Software Licensing Context handle (`HSLC`).
    pub fn sl_open(&mut self) -> Result<u32, i32> {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(0x6000);
        self.open_handles.insert(h, true);
        Ok(h)
    }

    /// `SLClose`: closes an `HSLC` handle.
    pub fn sl_close(&mut self, hslc: u32) -> i32 {
        if self.open_handles.remove(&hslc).is_some() {
            SL_S_OK
        } else {
            SL_E_INVALID_HANDLE
        }
    }

    /// `SLGetLicensingStatusInformation`: returns licensing status records for the
    /// requested application/SKU SLID (or all SKUs when `product_sku_id` is `None`).
    pub fn sl_get_licensing_status_information(
        &self,
        hslc: u32,
        app_id: Option<&str>,
        product_sku_id: Option<&str>,
    ) -> Result<Vec<SlStatusInfo>, i32> {
        if !self.open_handles.contains_key(&hslc) {
            return Err(SL_E_INVALID_HANDLE);
        }
        if let Some(app) = app_id {
            if !app.eq_ignore_ascii_case(WINDOWS_APP_SLID) {
                return Err(SL_E_PRODUCT_SKU_NOT_INSTALLED);
            }
        }
        if let Some(sku) = product_sku_id {
            let lower = sku.to_ascii_lowercase();
            let found = self
                .sku_statuses
                .values()
                .find(|s| s.sku_id.eq_ignore_ascii_case(&lower))
                .cloned();
            return match found {
                Some(info) => Ok(vec![info]),
                None => Err(SL_E_PRODUCT_SKU_NOT_INSTALLED),
            };
        }
        Ok(self.sku_statuses.values().cloned().collect())
    }

    /// `SLGetWindowsInformationDWORD`: retrieves a Windows licensing policy DWORD value.
    pub fn sl_get_windows_information_dword(&self, value_name: &str) -> Result<u32, i32> {
        if value_name.trim().is_empty() {
            return Err(SL_E_INVALID_ARG);
        }
        self.dword_policies
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(value_name))
            .map(|(_, v)| *v)
            .ok_or(SL_E_VALUE_NOT_FOUND)
    }

    /// `SLGetWindowsInformation` (string variant): retrieves a string licensing policy value.
    pub fn sl_get_windows_information_string(&self, value_name: &str) -> Result<String, i32> {
        if value_name.trim().is_empty() {
            return Err(SL_E_INVALID_ARG);
        }
        self.string_policies
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(value_name))
            .map(|(_, v)| v.clone())
            .ok_or(SL_E_VALUE_NOT_FOUND)
    }

    /// `SLIsGenuineLocal`: reports whether the local Windows installation is genuine.
    pub fn sl_is_genuine_local(&self, app_id: &str) -> Result<SlGenuineState, i32> {
        if !app_id.eq_ignore_ascii_case(WINDOWS_APP_SLID) {
            return Err(SL_E_PRODUCT_SKU_NOT_INSTALLED);
        }
        Ok(self.genuine_state)
    }

    /// Updates a DWORD licensing policy value.
    pub fn set_dword_policy(&mut self, name: impl Into<String>, value: u32) {
        self.dword_policies.insert(name.into(), value);
    }

    /// Updates licensing status for a SKU (used by `sppcext.dll` on activation).
    pub fn set_sku_status(&mut self, info: SlStatusInfo) {
        if info.status == SlLicensingStatus::Licensed {
            self.genuine_state = SlGenuineState::IsGenuine;
            self.dword_policies
                .insert("Security-SPP-GenuineLocalStatus".to_string(), 1);
        }
        self.sku_statuses.insert(info.sku_id.clone(), info);
    }
}

// ============================================================================
// sppcext.dll: Software Protection Platform Extended (KMS/MAK/Digital License)
// ============================================================================

/// Activation channel supported by `sppcext.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivationChannel {
    Kms,
    Mak,
    DigitalLicense,
    Retail,
    Oem,
}

/// KMS client configuration stored in `sppcext.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KmsClientConfig {
    pub server_host: String,
    pub server_port: u16,
    pub renewal_interval_minutes: u32,
    pub activation_interval_minutes: u32,
}

/// Cached activation license token stored by `sppcext.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LicenseToken {
    pub token_id: String,
    pub sku_id: String,
    pub channel: ActivationChannel,
    pub partial_product_key: String,
    pub issued_utc: u64,
    pub expires_utc: Option<u64>,
    pub genuine: bool,
}

/// Request passed to `SLActivateProduct`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivationRequest {
    pub sku_id: String,
    pub channel: ActivationChannel,
    pub product_key: Option<String>,
    pub now_utc: u64,
}

/// Result returned by `SLActivateProduct`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivationResult {
    pub hresult: i32,
    pub activated: bool,
    pub token: Option<LicenseToken>,
    pub message: String,
}

/// `sppcext.dll` state holding KMS client settings and the KMS/MAK/Digital License
/// token cache.
#[derive(Debug, Clone)]
pub struct SppcExtState {
    kms_config: Option<KmsClientConfig>,
    token_cache: BTreeMap<String, LicenseToken>,
    next_token_seq: u64,
}

impl Default for SppcExtState {
    fn default() -> Self {
        Self::new()
    }
}

impl SppcExtState {
    pub fn new() -> Self {
        let mut token_cache = BTreeMap::new();
        token_cache.insert(
            WINDOWS_PRO_SKU_SLID.to_string(),
            LicenseToken {
                token_id: "TOK-DL-0001".to_string(),
                sku_id: WINDOWS_PRO_SKU_SLID.to_string(),
                channel: ActivationChannel::DigitalLicense,
                partial_product_key: "3V66T".to_string(),
                issued_utc: 1_700_000_000,
                expires_utc: None,
                genuine: true,
            },
        );
        Self {
            kms_config: None,
            token_cache,
            next_token_seq: 2,
        }
    }

    /// Configures a KMS host and port for volume activation.
    pub fn configure_kms(&mut self, server_host: impl Into<String>, server_port: u16) {
        self.kms_config = Some(KmsClientConfig {
            server_host: server_host.into(),
            server_port,
            renewal_interval_minutes: 10_080,   // 7 days
            activation_interval_minutes: 120,   // 2 hours
        });
    }

    pub fn kms_config(&self) -> Option<&KmsClientConfig> {
        self.kms_config.as_ref()
    }

    /// Stores a license token directly in the token cache.
    pub fn store_token(&mut self, token: LicenseToken) {
        self.token_cache.insert(token.sku_id.clone(), token);
    }

    /// Looks up a cached license token by SKU SLID.
    pub fn get_token(&self, sku_id: &str) -> Option<&LicenseToken> {
        self.token_cache
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(sku_id))
            .map(|(_, v)| v)
    }

    /// Invalidates a cached token for `sku_id`.
    pub fn invalidate_token(&mut self, sku_id: &str) -> bool {
        self.token_cache.remove(sku_id).is_some()
    }

    pub fn cached_token_count(&self) -> usize {
        self.token_cache.len()
    }

    /// `SLActivateProduct`: activates a Windows SKU using KMS, MAK, Digital License,
    /// Retail, or OEM channel, updates the token cache, and optionally synchronizes
    /// the activated state back to `SppcState`.
    pub fn sl_activate_product(
        &mut self,
        req: &ActivationRequest,
        sppc: Option<&mut SppcState>,
    ) -> ActivationResult {
        if req.sku_id.trim().is_empty() {
            return ActivationResult {
                hresult: SL_E_INVALID_ARG,
                activated: false,
                token: None,
                message: "SKU ID must not be empty".to_string(),
            };
        }

        if req.channel == ActivationChannel::Kms && self.kms_config.is_none() {
            return ActivationResult {
                hresult: SL_E_KMS_SERVER_NOT_CONFIGURED,
                activated: false,
                token: None,
                message: "KMS server is not configured".to_string(),
            };
        }

        let partial_key = match req.channel {
            ActivationChannel::DigitalLicense => "3V66T".to_string(),
            ActivationChannel::Kms => req
                .product_key
                .as_deref()
                .map(extract_partial_key)
                .unwrap_or_else(|| "T83GX".to_string()),
            ActivationChannel::Mak | ActivationChannel::Retail | ActivationChannel::Oem => {
                let Some(ref key) = req.product_key else {
                    return ActivationResult {
                        hresult: SL_E_PKEY_INVALID_KEY,
                        activated: false,
                        token: None,
                        message: "Product key required for MAK/Retail/OEM activation".to_string(),
                    };
                };
                if !is_valid_product_key_format(key) {
                    return ActivationResult {
                        hresult: SL_E_PKEY_INVALID_KEY,
                        activated: false,
                        token: None,
                        message: "Invalid 5x5 product key format".to_string(),
                    };
                }
                extract_partial_key(key)
            }
        };

        let seq = self.next_token_seq;
        self.next_token_seq += 1;
        let prefix = match req.channel {
            ActivationChannel::Kms => "KMS",
            ActivationChannel::Mak => "MAK",
            ActivationChannel::DigitalLicense => "DL",
            ActivationChannel::Retail => "RET",
            ActivationChannel::Oem => "OEM",
        };
        let expires_utc = if req.channel == ActivationChannel::Kms {
            Some(req.now_utc.saturating_add(180 * 24 * 60 * 60)) // 180-day KMS lease
        } else {
            None
        };

        let token = LicenseToken {
            token_id: format!("TOK-{}-{:04}", prefix, seq),
            sku_id: req.sku_id.clone(),
            channel: req.channel,
            partial_product_key: partial_key,
            issued_utc: req.now_utc,
            expires_utc,
            genuine: true,
        };

        self.token_cache.insert(req.sku_id.clone(), token.clone());

        if let Some(sppc_state) = sppc {
            sppc_state.set_sku_status(SlStatusInfo {
                sku_id: req.sku_id.clone(),
                status: SlLicensingStatus::Licensed,
                grace_time_minutes: 0,
                total_grace_days: 0,
                reason_hresult: SL_S_OK,
                validity_expiration_utc: expires_utc.unwrap_or(0),
            });
            sppc_state.string_policies.insert(
                "Security-SPP-ActivationChannel".to_string(),
                format!("{:?}", req.channel),
            );
        }

        ActivationResult {
            hresult: SL_S_OK,
            activated: true,
            token: Some(token),
            message: format!("Activated SKU {} via {:?}", req.sku_id, req.channel),
        }
    }
}

fn is_valid_product_key_format(key: &str) -> bool {
    let parts: Vec<&str> = key.trim().split('-').collect();
    if parts.len() != 5 {
        return false;
    }
    parts
        .iter()
        .all(|p| p.len() == 5 && p.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn extract_partial_key(key: &str) -> String {
    key.trim()
        .rsplit('-')
        .next()
        .unwrap_or("00000")
        .to_ascii_uppercase()
}
