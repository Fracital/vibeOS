//! Complete zero-dependency Rust Wireless, Bluetooth, WinUSB, WPD/MTP, and Sensors/Location
//! subsystem for vibeOS.
//!
//! Modules:
//! - [`wlan_bt`]: `wlanapi.dll` (virtual `vibeOS Wi-Fi 6E` adapter, scan, RSSI/signal quality,
//!   WPA2/WPA3 auth, XML profile store) and `bluetoothapis.dll` (local radio enumeration,
//!   device discovery/pairing, RFCOMM service UUIDs, and BLE GATT service/characteristic/descriptor
//!   read/write/notify tables).
//! - [`winusb_wpd_sensors`]: `winusb.dll` (WinUSB interface/pipe queries, control transfers,
//!   bulk/interrupt pipe I/O), `portabledeviceapi.dll` (WPD/MTP virtual device tree mapping
//!   mounted vibeBox VM disks and Thunar shares with `WPD_OBJECT_*` properties and stream I/O),
//!   and `sensorsapi.dll` / `locationapi.dll` (virtual accelerometer, ambient light, battery,
//!   and privacy-respecting `LatLongReport`).

pub mod winusb_wpd_sensors;
pub mod wlan_bt;

pub use winusb_wpd_sensors::{
    AccelerometerReading, AmbientLightReading, BatteryReading, DEFAULT_WINUSB_DEVICE_PATH,
    LatLongReport, LocationPermission, PortableDevice, SENSOR_ID_ACCELEROMETER,
    SENSOR_ID_AMBIENT_LIGHT, SENSOR_ID_BATTERY, SENSOR_ID_LOCATION, SensorCategory, SensorError,
    SensorInfo, SensorState, SensorsLocationApi, USB_DESC_TYPE_CONFIGURATION, USB_DESC_TYPE_DEVICE,
    USB_DESC_TYPE_STRING, USB_REQ_GET_CONFIGURATION, USB_REQ_GET_DESCRIPTOR, USB_REQ_GET_STATUS,
    USB_REQ_SET_CONFIGURATION, USB_SPEED_FULL, USB_SPEED_HIGH, USB_SPEED_LOW, USB_SPEED_SUPER,
    WINUSB_DEVICE_SPEED, WPD_DEVICE_OBJECT_ID, WPD_OBJECT_CAN_DELETE, WPD_OBJECT_CONTENT_TYPE,
    WPD_OBJECT_ID, WPD_OBJECT_NAME, WPD_OBJECT_ORIGINAL_FILE_NAME, WPD_OBJECT_PARENT_ID,
    WPD_OBJECT_SIZE, WPD_STORAGE_CAPACITY, WPD_STORAGE_FREE_SPACE_IN_BYTES, WPD_THUNAR_SHARE_ID,
    WPD_VIBEBOX_DISK0_ID, WinUsbAlternateSetting, WinUsbDeviceDescriptor, WinUsbDriver,
    WinUsbError, WinUsbHandle, WinUsbInterfaceDescriptor, WinUsbPipeInfo, WinUsbPipePolicy,
    WinUsbPipeType, WinUsbSetupPacket, WinUsbVirtualDevice, WpdContentType, WpdDeviceSource,
    WpdError, WpdMtpManager, WpdObject, WpdPropertyValue,
};
pub use wlan_bt::{
    BT_UUID_A2DP_SINK, BT_UUID_AVRCP, BT_UUID_HFP, BT_UUID_HID, BT_UUID_OBEX_OBJECT_PUSH,
    BT_UUID_SPP, BleGattCharacteristic, BleGattDescriptor, BleGattService, BluetoothAddress,
    BluetoothApi, BluetoothDeviceInfo, BluetoothDeviceSearchParams, BluetoothError,
    BluetoothRadioFindHandle, BluetoothRadioInfo, BtUuid, Dot11AuthAlgorithm, Dot11BssType,
    Dot11CipherAlgorithm, Dot11PhyType, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS,
    ERROR_GEN_FAILURE, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_ITEMS,
    ERROR_NOT_FOUND, ERROR_NOT_READY, ERROR_SUCCESS, GATT_CHAR_BATTERY_LEVEL,
    GATT_CHAR_DEVICE_NAME, GATT_DESC_CCCD, GATT_PROP_AUTHENTICATED_SIGNED_WRITES,
    GATT_PROP_BROADCAST, GATT_PROP_INDICATE, GATT_PROP_NOTIFY, GATT_PROP_READ, GATT_PROP_WRITE,
    GATT_PROP_WRITE_WITHOUT_RESPONSE, GATT_UUID_BATTERY_SERVICE, GATT_UUID_DEVICE_INFO,
    GATT_UUID_GENERIC_ACCESS, GATT_UUID_HEART_RATE, RfcommServiceRecord, VIBEOS_WIFI_6E_GUID,
    WLAN_API_VERSION_1_0, WLAN_API_VERSION_2_0, WLAN_AVAILABLE_NETWORK_CONNECTED,
    WLAN_AVAILABLE_NETWORK_CONSOLE_USER_PROFILE, WLAN_AVAILABLE_NETWORK_HAS_PROFILE,
    WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES,
    WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_MANUAL_HIDDEN_PROFILES, WLAN_PROFILE_GET_PLAINTEXT_KEY,
    WLAN_PROFILE_GROUP_POLICY, WLAN_PROFILE_USER, WlanApi, WlanAvailableNetwork,
    WlanConnectionMode, WlanConnectionParameters, WlanError, WlanGuid, WlanHandle,
    WlanInterfaceInfo, WlanInterfaceState, WlanNotification, WlanProfile, build_wlan_profile_xml,
    rssi_to_signal_quality,
};

/// Unified facade combining `wlanapi.dll`, `bluetoothapis.dll`, `winusb.dll`,
/// `portabledeviceapi.dll`, and `sensorsapi.dll` / `locationapi.dll`.
#[derive(Debug, Clone, Default)]
pub struct WirelessBtSubsystem {
    pub wlan: WlanApi,
    pub bluetooth: BluetoothApi,
    pub winusb: WinUsbDriver,
    pub wpd: WpdMtpManager,
    pub sensors: SensorsLocationApi,
}

impl WirelessBtSubsystem {
    pub fn new() -> Self {
        Self {
            wlan: WlanApi::new(),
            bluetooth: BluetoothApi::new(),
            winusb: WinUsbDriver::new(),
            wpd: WpdMtpManager::new(),
            sensors: SensorsLocationApi::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wlan_enum_scan_profile_and_connect_lifecycle() {
        let mut wlan = WlanApi::new();
        let (handle, ver) = wlan.wlan_open_handle(WLAN_API_VERSION_2_0).unwrap();
        assert_eq!(ver, WLAN_API_VERSION_2_0);

        let ifaces = wlan.wlan_enum_interfaces(handle).unwrap();
        assert_eq!(ifaces.len(), 1);
        assert_eq!(ifaces[0].interface_guid, VIBEOS_WIFI_6E_GUID);
        assert_eq!(ifaces[0].description, "vibeOS Wi-Fi 6E");
        assert_eq!(ifaces[0].state, WlanInterfaceState::Disconnected);

        wlan.wlan_scan(handle, VIBEOS_WIFI_6E_GUID, None).unwrap();
        let nets = wlan
            .wlan_get_available_network_list(handle, VIBEOS_WIFI_6E_GUID, 0)
            .unwrap();
        assert_eq!(nets.len(), 3);
        assert_eq!(nets[0].ssid, "vibeOS-6E-Host");
        assert_eq!(nets[0].default_auth, Dot11AuthAlgorithm::Wpa3Sae);
        assert_eq!(nets[0].signal_quality, 100);
        assert_eq!(nets[1].ssid, "vibeNet-5G");
        assert_eq!(nets[1].default_auth, Dot11AuthAlgorithm::RsnaPsk);
        assert_eq!(nets[1].signal_quality, rssi_to_signal_quality(-58));
        assert_eq!(nets[2].ssid, "vibeOS-Guest");
        assert!(!nets[2].security_enabled);

        // Save WPA3-SAE XML profile and verify key masking vs plaintext flag
        let xml = build_wlan_profile_xml(
            "Home6E",
            "vibeOS-6E-Host",
            Dot11AuthAlgorithm::Wpa3Sae,
            Dot11CipherAlgorithm::Ccmp,
            Some("vibeos-wpa3-pass"),
            true,
        );
        let saved = wlan
            .wlan_set_profile(handle, VIBEOS_WIFI_6E_GUID, WLAN_PROFILE_USER, &xml, false)
            .unwrap();
        assert_eq!(saved, "Home6E");

        let masked = wlan
            .wlan_get_profile(handle, VIBEOS_WIFI_6E_GUID, "Home6E", 0)
            .unwrap();
        assert!(!masked.contains("vibeos-wpa3-pass"));
        assert!(masked.contains("<protected>true</protected>"));

        let plain = wlan
            .wlan_get_profile(
                handle,
                VIBEOS_WIFI_6E_GUID,
                "Home6E",
                WLAN_PROFILE_GET_PLAINTEXT_KEY,
            )
            .unwrap();
        assert!(plain.contains("vibeos-wpa3-pass"));

        // Connect using profile
        let params = WlanConnectionParameters {
            connection_mode: WlanConnectionMode::Profile,
            profile: Some("Home6E".to_string()),
            ssid: None,
            bss_type: Dot11BssType::Infrastructure,
            flags: 0,
        };
        wlan.wlan_connect(handle, VIBEOS_WIFI_6E_GUID, &params)
            .unwrap();

        let ifaces_after = wlan.wlan_enum_interfaces(handle).unwrap();
        assert_eq!(ifaces_after[0].state, WlanInterfaceState::Connected);
        assert_eq!(
            ifaces_after[0].connected_ssid.as_deref(),
            Some("vibeOS-6E-Host")
        );

        let nets_after = wlan
            .wlan_get_available_network_list(handle, VIBEOS_WIFI_6E_GUID, 0)
            .unwrap();
        assert_ne!(nets_after[0].flags & WLAN_AVAILABLE_NETWORK_CONNECTED, 0);
        assert_ne!(nets_after[0].flags & WLAN_AVAILABLE_NETWORK_HAS_PROFILE, 0);

        // Wrong passphrase must be rejected
        let bad_xml = build_wlan_profile_xml(
            "Bad5G",
            "vibeNet-5G",
            Dot11AuthAlgorithm::RsnaPsk,
            Dot11CipherAlgorithm::Ccmp,
            Some("wrong-key"),
            false,
        );
        let bad_params = WlanConnectionParameters {
            connection_mode: WlanConnectionMode::TemporaryProfile,
            profile: Some(bad_xml),
            ssid: None,
            bss_type: Dot11BssType::Infrastructure,
            flags: 0,
        };
        let err = wlan
            .wlan_connect(handle, VIBEOS_WIFI_6E_GUID, &bad_params)
            .unwrap_err();
        assert_eq!(err.win32_code(), ERROR_ACCESS_DENIED);

        // Disconnect and close handle
        wlan.wlan_disconnect(handle, VIBEOS_WIFI_6E_GUID).unwrap();
        assert!(!wlan.drain_notifications().is_empty());
        wlan.wlan_close_handle(handle).unwrap();
        assert_eq!(
            wlan.wlan_enum_interfaces(handle).unwrap_err(),
            WlanError::InvalidHandle
        );
    }

    #[test]
    fn bluetooth_radio_pairing_rfcomm_and_ble_gatt() {
        let mut bt = BluetoothApi::new();

        // Radio enumeration
        let (find_handle, radio_handle) = bt.bluetooth_find_first_radio().unwrap();
        let radio = bt.bluetooth_get_radio_info(radio_handle).unwrap();
        assert_eq!(radio.name, "vibeOS Bluetooth 5.3 Radio");
        assert_eq!(
            bt.bluetooth_find_next_radio(find_handle).unwrap_err(),
            BluetoothError::NoMoreItems
        );
        bt.bluetooth_find_radio_close(find_handle).unwrap();

        // Discover devices
        let devices = bt.bluetooth_discover_devices(&BluetoothDeviceSearchParams::default());
        assert_eq!(devices.len(), 2);

        let headset = devices.iter().find(|d| !d.is_le).unwrap().address;
        let ble_tag = devices.iter().find(|d| d.is_le).unwrap().address;

        // Classic pairing & RFCOMM UUID enumeration
        assert_eq!(
            bt.bluetooth_authenticate_device(headset, Some("9999"))
                .unwrap_err(),
            BluetoothError::AuthenticationFailed
        );
        bt.bluetooth_authenticate_device(headset, Some("0000"))
            .unwrap();
        bt.bluetooth_set_connected(headset, true).unwrap();
        let rfcomm = bt.bluetooth_enumerate_installed_services(headset).unwrap();
        assert!(rfcomm.iter().any(|s| s.uuid == BT_UUID_SPP));
        assert!(rfcomm.iter().any(|s| s.uuid == BT_UUID_A2DP_SINK));

        // BLE GATT read/write/descriptor/notify
        let services = bt.gatt_get_services(ble_tag).unwrap();
        assert_eq!(services.len(), 2);

        let name_bytes = bt
            .gatt_read_characteristic(ble_tag, GATT_UUID_GENERIC_ACCESS, GATT_CHAR_DEVICE_NAME)
            .unwrap();
        assert_eq!(name_bytes, b"vibeSense BLE Tag");

        bt.gatt_write_characteristic(
            ble_tag,
            GATT_UUID_GENERIC_ACCESS,
            GATT_CHAR_DEVICE_NAME,
            b"vibeTag-Pro",
            true,
        )
        .unwrap();
        assert_eq!(
            bt.gatt_read_characteristic(ble_tag, GATT_UUID_GENERIC_ACCESS, GATT_CHAR_DEVICE_NAME)
                .unwrap(),
            b"vibeTag-Pro"
        );

        // Battery notification disabled before CCCD write
        assert!(
            !bt.gatt_emit_notification(
                ble_tag,
                GATT_UUID_BATTERY_SERVICE,
                GATT_CHAR_BATTERY_LEVEL,
                vec![88],
            )
            .unwrap()
        );

        // Enable notifications via CCCD (0x0001)
        bt.gatt_write_descriptor(
            ble_tag,
            GATT_UUID_BATTERY_SERVICE,
            GATT_CHAR_BATTERY_LEVEL,
            GATT_DESC_CCCD,
            &[0x01, 0x00],
        )
        .unwrap();
        assert_eq!(
            bt.gatt_read_descriptor(
                ble_tag,
                GATT_UUID_BATTERY_SERVICE,
                GATT_CHAR_BATTERY_LEVEL,
                GATT_DESC_CCCD,
            )
            .unwrap(),
            vec![0x01, 0x00]
        );

        assert!(
            bt.gatt_emit_notification(
                ble_tag,
                GATT_UUID_BATTERY_SERVICE,
                GATT_CHAR_BATTERY_LEVEL,
                vec![85],
            )
            .unwrap()
        );
        let notifs = bt
            .gatt_poll_notifications(ble_tag, GATT_UUID_BATTERY_SERVICE, GATT_CHAR_BATTERY_LEVEL)
            .unwrap();
        assert_eq!(notifs, vec![vec![85]]);
    }

    #[test]
    fn winusb_queries_control_transfer_and_pipe_io() {
        let mut usb = WinUsbDriver::new();
        let handle = usb.winusb_initialize(DEFAULT_WINUSB_DEVICE_PATH).unwrap();

        let speed = usb
            .winusb_query_device_information(handle, WINUSB_DEVICE_SPEED)
            .unwrap();
        assert_eq!(speed, vec![USB_SPEED_HIGH]);

        let iface = usb.winusb_query_interface_settings(handle, 0).unwrap();
        assert_eq!(iface.num_endpoints, 3);

        let pipe_in = usb.winusb_query_pipe(handle, 0, 0).unwrap();
        let pipe_out = usb.winusb_query_pipe(handle, 0, 1).unwrap();
        assert_eq!(pipe_in.pipe_id, 0x81);
        assert_eq!(pipe_out.pipe_id, 0x02);
        assert_eq!(pipe_in.pipe_type, WinUsbPipeType::Bulk);

        // Standard GET_DESCRIPTOR (Device)
        let mut desc_buf = [0u8; 18];
        let n = usb
            .winusb_control_transfer(
                handle,
                WinUsbSetupPacket {
                    request_type: 0x80,
                    request: USB_REQ_GET_DESCRIPTOR,
                    value: (USB_DESC_TYPE_DEVICE as u16) << 8,
                    index: 0,
                    length: 18,
                },
                &mut desc_buf,
            )
            .unwrap();
        assert_eq!(n, 18);
        assert_eq!(desc_buf[0], 18);
        assert_eq!(desc_buf[1], USB_DESC_TYPE_DEVICE);

        // Vendor control write + readback
        let mut vendor_out = *b"VIBE";
        usb.winusb_control_transfer(
            handle,
            WinUsbSetupPacket {
                request_type: 0x40,
                request: 0xA1,
                value: 0,
                index: 1,
                length: 4,
            },
            &mut vendor_out,
        )
        .unwrap();
        let mut vendor_in = [0u8; 4];
        let vn = usb
            .winusb_control_transfer(
                handle,
                WinUsbSetupPacket {
                    request_type: 0xC0,
                    request: 0xA1,
                    value: 0,
                    index: 1,
                    length: 4,
                },
                &mut vendor_in,
            )
            .unwrap();
        assert_eq!(vn, 4);
        assert_eq!(&vendor_in, b"VIBE");

        // Bulk write (0x02) loops back into bulk read (0x81)
        usb.winusb_set_pipe_policy(handle, 0x81, WinUsbPipePolicy::PipeTransferTimeoutMs(500))
            .unwrap();
        let written = usb.winusb_write_pipe(handle, 0x02, b"hello winusb").unwrap();
        assert_eq!(written, 12);
        let mut rx = [0u8; 32];
        let read = usb.winusb_read_pipe(handle, 0x81, &mut rx).unwrap();
        assert_eq!(&rx[..read], b"hello winusb");

        usb.winusb_free(handle).unwrap();
    }

    #[test]
    fn wpd_mtp_maps_vibebox_disks_and_thunar_shares() {
        let mut wpd = WpdMtpManager::new();
        let devices = wpd.get_devices();
        assert!(devices.contains(&WPD_VIBEBOX_DISK0_ID.to_string()));
        assert!(devices.contains(&WPD_THUNAR_SHARE_ID.to_string()));

        assert_eq!(
            wpd.get_device_friendly_name(WPD_VIBEBOX_DISK0_ID).unwrap(),
            "vibeBox System Disk"
        );
        assert_eq!(
            wpd.get_device_friendly_name(WPD_THUNAR_SHARE_ID).unwrap(),
            "Thunar Shared Folder"
        );

        wpd.open_device(WPD_THUNAR_SHARE_ID).unwrap();
        let root_children = wpd
            .enum_object_ids(WPD_THUNAR_SHARE_ID, WPD_DEVICE_OBJECT_ID)
            .unwrap();
        assert_eq!(root_children, vec!["s10001".to_string()]);

        let folder_id = wpd
            .create_folder(WPD_THUNAR_SHARE_ID, "s10001", "Documents")
            .unwrap();
        let file_id = wpd
            .write_object_stream(
                WPD_THUNAR_SHARE_ID,
                &folder_id,
                "notes.txt",
                WpdContentType::Document,
                b"hello from thunar",
            )
            .unwrap();

        let props = wpd
            .get_object_properties(WPD_THUNAR_SHARE_ID, &file_id)
            .unwrap();
        assert_eq!(
            props.get(WPD_OBJECT_ID),
            Some(&WpdPropertyValue::String(file_id.clone()))
        );
        assert_eq!(
            props.get(WPD_OBJECT_NAME),
            Some(&WpdPropertyValue::String("notes.txt".to_string()))
        );
        assert_eq!(
            props.get(WPD_OBJECT_SIZE),
            Some(&WpdPropertyValue::Uint64(17))
        );

        // Stream update + partial read
        wpd.update_object_stream(WPD_THUNAR_SHARE_ID, &file_id, 17, b"!")
            .unwrap();
        let chunk = wpd
            .read_object_stream(WPD_THUNAR_SHARE_ID, &file_id, 6, 12)
            .unwrap();
        assert_eq!(chunk, b"from thunar!");

        // Recursive delete cleans up folder + file
        assert_eq!(
            wpd.delete_object(WPD_THUNAR_SHARE_ID, &folder_id, false)
                .unwrap_err(),
            WpdError::DirectoryNotEmpty(folder_id.clone())
        );
        wpd.delete_object(WPD_THUNAR_SHARE_ID, &folder_id, true)
            .unwrap();
        assert!(
            wpd.enum_object_ids(WPD_THUNAR_SHARE_ID, "s10001")
                .unwrap()
                .is_empty()
        );
        wpd.close_device(WPD_THUNAR_SHARE_ID).unwrap();
    }

    #[test]
    fn sensors_and_privacy_respecting_location_api() {
        let mut api = SensorsLocationApi::new();

        // Virtual accelerometer, ambient light, and battery work immediately
        let accel = api.get_accelerometer_reading();
        assert_eq!(accel.z_g, -1.0);
        assert_eq!(api.get_ambient_light_reading().lux, 300.0);
        assert_eq!(api.get_battery_reading().charge_percent, 100);

        api.set_battery_reading(BatteryReading {
            charge_percent: 150,
            ac_online: false,
            charging: false,
            remaining_seconds: Some(7200),
            voltage_mv: 11_800,
            timestamp_ms: 42,
        });
        assert_eq!(api.get_battery_reading().charge_percent, 100);

        // Location defaults to Denied for privacy
        assert_eq!(api.get_location_permission(), LocationPermission::Denied);
        assert_eq!(api.get_location_report_status(), SensorState::AccessDenied);
        assert_eq!(
            api.get_lat_long_report().unwrap_err(),
            SensorError::AccessDenied
        );

        // Coarse permission quantizes lat/lon and strips altitude
        api.set_location_permission(LocationPermission::Coarse);
        assert_eq!(api.get_location_report_status(), SensorState::Ready);
        let coarse = api.get_lat_long_report().unwrap();
        assert!((coarse.latitude - 37.8).abs() < 1e-6);
        assert!((coarse.longitude - (-122.4)).abs() < 1e-6);
        assert!(coarse.error_radius_meters >= 5000.0);
        assert_eq!(coarse.altitude_meters, None);

        // Precise permission exposes exact coordinates and altitude
        api.set_location_permission(LocationPermission::Precise);
        let precise = api.get_lat_long_report().unwrap();
        assert!((precise.latitude - 37.7749).abs() < 1e-6);
        assert!((precise.longitude - (-122.4194)).abs() < 1e-6);
        assert_eq!(precise.altitude_meters, Some(16.0));
    }

    #[test]
    fn unified_subsystem_facade_constructs_cleanly() {
        let sub = WirelessBtSubsystem::new();
        assert!(!sub.wpd.get_devices().is_empty());
        assert_eq!(
            sub.sensors.get_location_permission(),
            LocationPermission::Denied
        );
    }
}
