//! `dasHost.exe` - Device Association Framework Provider Host.
//!
//! Tracks Bluetooth, Bluetooth LE, UPnP, and Wi-Fi Direct device discovery,
//! pairing state machines, trust flags, and active connection status.

use std::collections::BTreeMap;

/// Device Association Framework (DAF) transport protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum AssociationProtocol {
    Bluetooth,
    BluetoothLe,
    Upnp,
    WiFiDirect,
}

/// Pairing and association lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairingState {
    Discovered,
    Pairing,
    Paired,
    Connected,
    Disconnected,
    Unpaired,
}

/// Error returned by `dasHost.exe` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DasHostError {
    DeviceNotFound(String),
    NotPaired(String),
    AlreadyPaired(String),
}

/// Paired or discovered device managed by `dasHost.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssociatedDevice {
    pub device_id: String,
    pub friendly_name: String,
    pub protocol: AssociationProtocol,
    pub address: String,
    pub state: PairingState,
    pub trusted: bool,
    pub services: Vec<String>,
}

/// Device Association Framework Provider Host (`dasHost.exe`).
#[derive(Debug, Clone, Default)]
pub struct DasHostDaemon {
    pub devices: BTreeMap<String, AssociatedDevice>,
}

impl DasHostDaemon {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn discover_device(
        &mut self,
        device_id: impl Into<String>,
        friendly_name: impl Into<String>,
        protocol: AssociationProtocol,
        address: impl Into<String>,
        services: Vec<String>,
    ) {
        let device_id = device_id.into();
        self.devices.entry(device_id.clone()).or_insert_with(|| AssociatedDevice {
            device_id,
            friendly_name: friendly_name.into(),
            protocol,
            address: address.into(),
            state: PairingState::Discovered,
            trusted: false,
            services,
        });
    }

    pub fn pair_device(&mut self, device_id: &str) -> Result<PairingState, DasHostError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| DasHostError::DeviceNotFound(device_id.to_string()))?;
        if matches!(dev.state, PairingState::Paired | PairingState::Connected) {
            return Err(DasHostError::AlreadyPaired(device_id.to_string()));
        }
        dev.state = PairingState::Pairing;
        dev.trusted = true;
        dev.state = PairingState::Paired;
        Ok(dev.state)
    }

    pub fn connect_device(&mut self, device_id: &str) -> Result<PairingState, DasHostError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| DasHostError::DeviceNotFound(device_id.to_string()))?;
        if !dev.trusted {
            return Err(DasHostError::NotPaired(device_id.to_string()));
        }
        dev.state = PairingState::Connected;
        Ok(dev.state)
    }

    pub fn disconnect_device(&mut self, device_id: &str) -> Result<PairingState, DasHostError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| DasHostError::DeviceNotFound(device_id.to_string()))?;
        if !dev.trusted {
            return Err(DasHostError::NotPaired(device_id.to_string()));
        }
        dev.state = PairingState::Disconnected;
        Ok(dev.state)
    }

    pub fn unpair_device(&mut self, device_id: &str) -> Result<(), DasHostError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| DasHostError::DeviceNotFound(device_id.to_string()))?;
        dev.trusted = false;
        dev.state = PairingState::Unpaired;
        Ok(())
    }

    pub fn devices_by_protocol(&self, protocol: AssociationProtocol) -> Vec<&AssociatedDevice> {
        self.devices
            .values()
            .filter(|d| d.protocol == protocol)
            .collect()
    }
}
