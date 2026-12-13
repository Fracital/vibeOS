//! `dllhost.exe` - COM Surrogate Process.
//!
//! Handles out-of-proc CLSID activation for in-proc COM DLLs, STA/MTA apartment
//! threading isolation, IUnknown ref-counting, and idle timeout shutdown.

use std::collections::BTreeMap;

/// COM apartment threading model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComApartment {
    Sta,
    Mta,
}

/// Registered COM class hosted via `DllSurrogate`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComClassEntry {
    pub clsid: String,
    pub app_id: String,
    pub dll_path: String,
    pub apartment: ComApartment,
}

/// Active COM object instance inside a `dllhost.exe` surrogate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComInstance {
    pub instance_id: u64,
    pub clsid: String,
    pub apartment: ComApartment,
    pub ref_count: u32,
}

/// Single `dllhost.exe /Processid:{AppID}` surrogate process.
#[derive(Debug, Clone)]
pub struct DllhostProcess {
    pub pid: u32,
    pub app_id: String,
    pub apartment: ComApartment,
    pub instances: BTreeMap<u64, ComInstance>,
    pub idle_ticks: u64,
    pub idle_timeout_ticks: u64,
    pub alive: bool,
}

impl DllhostProcess {
    pub fn active_object_count(&self) -> usize {
        self.instances.len()
    }
}

/// Error returned by `dllhost.exe` COM surrogate operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DllhostError {
    ClsidNotRegistered(String),
    InstanceNotFound(u64),
    ApartmentMismatch {
        expected: ComApartment,
        found: ComApartment,
    },
}

/// Manager for `dllhost.exe` COM Surrogate processes.
#[derive(Debug, Clone)]
pub struct DllhostManager {
    pub classes: BTreeMap<String, ComClassEntry>,
    pub surrogates: BTreeMap<String, DllhostProcess>,
    pub default_idle_timeout_ticks: u64,
    next_pid: u32,
    next_instance_id: u64,
}

impl Default for DllhostManager {
    fn default() -> Self {
        Self::new(60)
    }
}

impl DllhostManager {
    pub fn new(default_idle_timeout_ticks: u64) -> Self {
        Self {
            classes: BTreeMap::new(),
            surrogates: BTreeMap::new(),
            default_idle_timeout_ticks,
            next_pid: 3200,
            next_instance_id: 1,
        }
    }

    pub fn register_class(&mut self, entry: ComClassEntry) {
        self.classes
            .insert(entry.clsid.to_ascii_uppercase(), entry);
    }

    /// Activates a CLSID in its matching `dllhost.exe` surrogate (`CoCreateInstance`).
    pub fn activate_clsid(&mut self, clsid: &str) -> Result<(u32, u64), DllhostError> {
        let key = clsid.to_ascii_uppercase();
        let class = self
            .classes
            .get(&key)
            .cloned()
            .ok_or_else(|| DllhostError::ClsidNotRegistered(clsid.to_string()))?;

        let timeout = self.default_idle_timeout_ticks;
        let next_pid = &mut self.next_pid;
        let surrogate = self
            .surrogates
            .entry(class.app_id.clone())
            .or_insert_with(|| {
                let pid = *next_pid;
                *next_pid += 4;
                DllhostProcess {
                    pid,
                    app_id: class.app_id.clone(),
                    apartment: class.apartment,
                    instances: BTreeMap::new(),
                    idle_ticks: 0,
                    idle_timeout_ticks: timeout,
                    alive: true,
                }
            });

        if !surrogate.alive {
            let pid = *next_pid;
            *next_pid += 4;
            surrogate.pid = pid;
            surrogate.alive = true;
            surrogate.idle_ticks = 0;
        }
        if surrogate.apartment != class.apartment {
            return Err(DllhostError::ApartmentMismatch {
                expected: surrogate.apartment,
                found: class.apartment,
            });
        }

        let iid = self.next_instance_id;
        self.next_instance_id += 1;
        surrogate.idle_ticks = 0;
        surrogate.instances.insert(
            iid,
            ComInstance {
                instance_id: iid,
                clsid: key,
                apartment: class.apartment,
                ref_count: 1,
            },
        );
        Ok((surrogate.pid, iid))
    }

    pub fn add_ref(&mut self, instance_id: u64) -> Result<u32, DllhostError> {
        for surrogate in self.surrogates.values_mut() {
            if let Some(inst) = surrogate.instances.get_mut(&instance_id) {
                inst.ref_count = inst.ref_count.saturating_add(1);
                surrogate.idle_ticks = 0;
                return Ok(inst.ref_count);
            }
        }
        Err(DllhostError::InstanceNotFound(instance_id))
    }

    pub fn release(&mut self, instance_id: u64) -> Result<u32, DllhostError> {
        for surrogate in self.surrogates.values_mut() {
            if let Some(inst) = surrogate.instances.get_mut(&instance_id) {
                inst.ref_count = inst.ref_count.saturating_sub(1);
                let remaining = inst.ref_count;
                if remaining == 0 {
                    surrogate.instances.remove(&instance_id);
                }
                return Ok(remaining);
            }
        }
        Err(DllhostError::InstanceNotFound(instance_id))
    }

    /// Advances idle timers and shuts down surrogates that exceed their idle timeout.
    pub fn tick_idle(&mut self, elapsed_ticks: u64) -> Vec<u32> {
        let mut shutdown_pids = Vec::new();
        for surrogate in self.surrogates.values_mut() {
            if !surrogate.alive {
                continue;
            }
            if surrogate.instances.is_empty() {
                surrogate.idle_ticks = surrogate.idle_ticks.saturating_add(elapsed_ticks);
                if surrogate.idle_ticks >= surrogate.idle_timeout_ticks {
                    surrogate.alive = false;
                    shutdown_pids.push(surrogate.pid);
                }
            } else {
                surrogate.idle_ticks = 0;
            }
        }
        shutdown_pids
    }
}
