//! `MsMpEng.exe` - Windows Defender Antimalware Service Executable.
//!
//! Provides a real-time file scan hook, deterministic signature hash matching,
//! quarantine storage (with restore/delete), path/extension exclusions, and
//! Quick/Full scan state machine.

use std::collections::{BTreeMap, BTreeSet};

/// Severity level for a detected threat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ThreatSeverity {
    Low,
    Moderate,
    High,
    Severe,
}

/// Antimalware threat signature entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreatSignature {
    pub signature_id: u64,
    pub threat_name: String,
    pub severity: ThreatSeverity,
    pub content_hash: u64,
}

/// Quarantined file entry stored by `MsMpEng.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuarantineEntry {
    pub id: u64,
    pub original_path: String,
    pub threat_name: String,
    pub severity: ThreatSeverity,
    pub content_hash: u64,
    pub original_bytes: Vec<u8>,
}

/// Real-time scan hook verdict.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScanVerdict {
    Clean,
    Excluded,
    Disabled,
    Quarantined {
        quarantine_id: u64,
        threat_name: String,
        severity: ThreatSeverity,
    },
}

/// On-demand scan type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanType {
    Quick,
    Full,
    Custom,
}

/// On-demand scan lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanLifecycle {
    Idle,
    Running,
    Completed,
    Canceled,
}

/// Active or last completed on-demand scan status.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanSession {
    pub scan_type: ScanType,
    pub state: ScanLifecycle,
    pub files_scanned: u64,
    pub threats_detected: u64,
    pub last_path: String,
}

/// Windows Defender Antimalware Engine (`MsMpEng.exe`).
#[derive(Debug, Clone)]
pub struct MsMpEngDaemon {
    pub realtime_protection_enabled: bool,
    pub definition_version: String,
    pub signatures_by_hash: BTreeMap<u64, ThreatSignature>,
    pub excluded_paths: BTreeSet<String>,
    pub excluded_extensions: BTreeSet<String>,
    pub quarantine: BTreeMap<u64, QuarantineEntry>,
    pub active_scan: Option<ScanSession>,
    next_quarantine_id: u64,
}

impl Default for MsMpEngDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl MsMpEngDaemon {
    pub fn new() -> Self {
        let mut engine = Self {
            realtime_protection_enabled: true,
            definition_version: "1.421.1024.0".to_string(),
            signatures_by_hash: BTreeMap::new(),
            excluded_paths: BTreeSet::new(),
            excluded_extensions: BTreeSet::new(),
            quarantine: BTreeMap::new(),
            active_scan: None,
            next_quarantine_id: 1,
        };
        // Register standard EICAR test string signature.
        let eicar = b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
        engine.add_signature(
            2147519003,
            "Virus:DOS/EICAR_Test_File",
            ThreatSeverity::Severe,
            Self::hash_bytes(eicar),
        );
        engine
    }

    /// Deterministic 64-bit FNV-1a hash used for signature verification.
    pub fn hash_bytes(data: &[u8]) -> u64 {
        let mut h: u64 = 0xcbf29ce484222325;
        for &b in data {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x100000001b3);
        }
        h
    }

    pub fn add_signature(
        &mut self,
        signature_id: u64,
        threat_name: impl Into<String>,
        severity: ThreatSeverity,
        content_hash: u64,
    ) {
        self.signatures_by_hash.insert(
            content_hash,
            ThreatSignature {
                signature_id,
                threat_name: threat_name.into(),
                severity,
                content_hash,
            },
        );
    }

    pub fn add_path_exclusion(&mut self, path_prefix: impl Into<String>) {
        self.excluded_paths
            .insert(path_prefix.into().to_ascii_lowercase());
    }

    pub fn add_extension_exclusion(&mut self, ext: impl Into<String>) {
        self.excluded_extensions
            .insert(ext.into().trim_start_matches('.').to_ascii_lowercase());
    }

    pub fn is_excluded(&self, path: &str) -> bool {
        let lower = path.to_ascii_lowercase();
        if self
            .excluded_paths
            .iter()
            .any(|prefix| lower.starts_with(prefix))
        {
            return true;
        }
        if let Some((_, ext)) = lower.rsplit_once('.') {
            if self.excluded_extensions.contains(ext) {
                return true;
            }
        }
        false
    }

    /// Real-time filter driver (`WdFilter.sys`) scan hook on file open/write.
    pub fn realtime_scan(&mut self, path: &str, bytes: &[u8]) -> ScanVerdict {
        if !self.realtime_protection_enabled {
            return ScanVerdict::Disabled;
        }
        if self.is_excluded(path) {
            return ScanVerdict::Excluded;
        }
        let hash = Self::hash_bytes(bytes);
        if let Some(sig) = self.signatures_by_hash.get(&hash).cloned() {
            let qid = self.next_quarantine_id;
            self.next_quarantine_id += 1;
            self.quarantine.insert(
                qid,
                QuarantineEntry {
                    id: qid,
                    original_path: path.to_string(),
                    threat_name: sig.threat_name.clone(),
                    severity: sig.severity,
                    content_hash: hash,
                    original_bytes: bytes.to_vec(),
                },
            );
            return ScanVerdict::Quarantined {
                quarantine_id: qid,
                threat_name: sig.threat_name,
                severity: sig.severity,
            };
        }
        ScanVerdict::Clean
    }

    pub fn restore_quarantined(&mut self, quarantine_id: u64) -> Option<QuarantineEntry> {
        self.quarantine.remove(&quarantine_id)
    }

    pub fn start_scan(&mut self, scan_type: ScanType) {
        self.active_scan = Some(ScanSession {
            scan_type,
            state: ScanLifecycle::Running,
            files_scanned: 0,
            threats_detected: 0,
            last_path: String::new(),
        });
    }

    /// Feeds files into an active Quick/Full scan and returns detected verdicts.
    pub fn step_scan(&mut self, targets: &[(&str, &[u8])]) -> Vec<(String, ScanVerdict)> {
        let mut results = Vec::new();
        for &(path, data) in targets {
            let Some(ref scan) = self.active_scan else {
                break;
            };
            if scan.state != ScanLifecycle::Running {
                break;
            }
            let verdict = if self.is_excluded(path) {
                ScanVerdict::Excluded
            } else {
                let hash = Self::hash_bytes(data);
                if let Some(sig) = self.signatures_by_hash.get(&hash).cloned() {
                    let qid = self.next_quarantine_id;
                    self.next_quarantine_id += 1;
                    self.quarantine.insert(
                        qid,
                        QuarantineEntry {
                            id: qid,
                            original_path: path.to_string(),
                            threat_name: sig.threat_name.clone(),
                            severity: sig.severity,
                            content_hash: hash,
                            original_bytes: data.to_vec(),
                        },
                    );
                    ScanVerdict::Quarantined {
                        quarantine_id: qid,
                        threat_name: sig.threat_name,
                        severity: sig.severity,
                    }
                } else {
                    ScanVerdict::Clean
                }
            };

            if let Some(ref mut scan) = self.active_scan {
                scan.files_scanned += 1;
                scan.last_path = path.to_string();
                if matches!(verdict, ScanVerdict::Quarantined { .. }) {
                    scan.threats_detected += 1;
                }
            }
            results.push((path.to_string(), verdict));
        }
        results
    }

    pub fn complete_scan(&mut self) {
        if let Some(ref mut scan) = self.active_scan {
            if scan.state == ScanLifecycle::Running {
                scan.state = ScanLifecycle::Completed;
            }
        }
    }

    pub fn cancel_scan(&mut self) {
        if let Some(ref mut scan) = self.active_scan {
            if scan.state == ScanLifecycle::Running {
                scan.state = ScanLifecycle::Canceled;
            }
        }
    }
}
