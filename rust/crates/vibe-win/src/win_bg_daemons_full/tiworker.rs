//! `TiWorker.exe` - Windows Modules Installer Worker (TrustedInstaller).
//!
//! Manages Component-Based Servicing (CBS) package staging and installation,
//! WinSxS component store cleanup, and exclusive TrustedInstaller servicing locks.

use std::collections::BTreeMap;

/// Lifecycle state of a CBS package in WinSxS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CbsPackageState {
    Absent,
    Staged,
    Installed,
    Superseded,
    UninstallPending,
}

/// Single CBS package manifest tracked by `TiWorker.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CbsPackage {
    pub identity: String,
    pub version: String,
    pub size_bytes: u64,
    pub state: CbsPackageState,
    pub dependencies: Vec<String>,
}

/// Result of a WinSxS component store cleanup (`StartComponentCleanup`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ComponentCleanupReport {
    pub packages_removed: usize,
    pub bytes_reclaimed: u64,
}

/// Error returned by `TiWorker.exe` servicing operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TiWorkerError {
    ServicingLockHeldBy(String),
    ServicingLockNotHeld,
    PackageNotFound(String),
    MissingDependency { package: String, dependency: String },
    InvalidPackageState { package: String, state: CbsPackageState },
}

/// Windows Modules Installer Worker (`TiWorker.exe`).
#[derive(Debug, Clone, Default)]
pub struct TiWorkerDaemon {
    pub packages: BTreeMap<String, CbsPackage>,
    pub servicing_lock_holder: Option<String>,
    pub pending_reboot: bool,
    pub total_bytes_reclaimed: u64,
}

impl TiWorkerDaemon {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn acquire_servicing_lock(&mut self, holder: impl Into<String>) -> Result<(), TiWorkerError> {
        let holder = holder.into();
        if let Some(ref existing) = self.servicing_lock_holder {
            if existing != &holder {
                return Err(TiWorkerError::ServicingLockHeldBy(existing.clone()));
            }
        }
        self.servicing_lock_holder = Some(holder);
        Ok(())
    }

    pub fn release_servicing_lock(&mut self, holder: &str) -> Result<(), TiWorkerError> {
        match self.servicing_lock_holder.as_deref() {
            Some(existing) if existing == holder => {
                self.servicing_lock_holder = None;
                Ok(())
            }
            Some(other) => Err(TiWorkerError::ServicingLockHeldBy(other.to_string())),
            None => Err(TiWorkerError::ServicingLockNotHeld),
        }
    }

    fn require_lock(&self, holder: &str) -> Result<(), TiWorkerError> {
        match self.servicing_lock_holder.as_deref() {
            Some(existing) if existing == holder => Ok(()),
            Some(other) => Err(TiWorkerError::ServicingLockHeldBy(other.to_string())),
            None => Err(TiWorkerError::ServicingLockNotHeld),
        }
    }

    pub fn stage_package(
        &mut self,
        holder: &str,
        identity: impl Into<String>,
        version: impl Into<String>,
        size_bytes: u64,
        dependencies: Vec<String>,
    ) -> Result<(), TiWorkerError> {
        self.require_lock(holder)?;
        let identity = identity.into();
        self.packages.insert(
            identity.clone(),
            CbsPackage {
                identity,
                version: version.into(),
                size_bytes,
                state: CbsPackageState::Staged,
                dependencies,
            },
        );
        Ok(())
    }

    pub fn install_package(&mut self, holder: &str, identity: &str) -> Result<(), TiWorkerError> {
        self.require_lock(holder)?;
        let deps = {
            let pkg = self
                .packages
                .get(identity)
                .ok_or_else(|| TiWorkerError::PackageNotFound(identity.to_string()))?;
            if pkg.state != CbsPackageState::Staged {
                return Err(TiWorkerError::InvalidPackageState {
                    package: identity.to_string(),
                    state: pkg.state,
                });
            }
            pkg.dependencies.clone()
        };

        for dep in deps {
            let dep_installed = self
                .packages
                .get(&dep)
                .map_or(false, |d| d.state == CbsPackageState::Installed);
            if !dep_installed {
                return Err(TiWorkerError::MissingDependency {
                    package: identity.to_string(),
                    dependency: dep,
                });
            }
        }

        if let Some(pkg) = self.packages.get_mut(identity) {
            pkg.state = CbsPackageState::Installed;
            self.pending_reboot = true;
        }
        Ok(())
    }

    pub fn mark_superseded(&mut self, holder: &str, identity: &str) -> Result<(), TiWorkerError> {
        self.require_lock(holder)?;
        let pkg = self
            .packages
            .get_mut(identity)
            .ok_or_else(|| TiWorkerError::PackageNotFound(identity.to_string()))?;
        pkg.state = CbsPackageState::Superseded;
        Ok(())
    }

    /// Removes superseded and absent packages from the WinSxS component store.
    pub fn cleanup_component_store(
        &mut self,
        holder: &str,
    ) -> Result<ComponentCleanupReport, TiWorkerError> {
        self.require_lock(holder)?;
        let mut to_remove = Vec::new();
        let mut bytes_reclaimed = 0u64;
        for (id, pkg) in &self.packages {
            if matches!(pkg.state, CbsPackageState::Superseded | CbsPackageState::Absent) {
                to_remove.push(id.clone());
                bytes_reclaimed = bytes_reclaimed.saturating_add(pkg.size_bytes);
            }
        }
        let packages_removed = to_remove.len();
        for id in to_remove {
            self.packages.remove(&id);
        }
        self.total_bytes_reclaimed = self.total_bytes_reclaimed.saturating_add(bytes_reclaimed);
        Ok(ComponentCleanupReport {
            packages_removed,
            bytes_reclaimed,
        })
    }
}
