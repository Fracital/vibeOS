//! NT Power Manager (`Po*`) and Event Tracing for Windows (`Etw*`) top-level re-export and tests.

pub use crate::nt::se_ps_po::po_wnf_etw::*;

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::STATUS_INVALID_HANDLE;

	#[test]
	fn po_set_power_state_and_register_system_state_veto_sleep() {
		let mut po = PowerManager::new();
		po.register_device("gpu0", DevicePowerState::D0);

		// Device transition D0 -> D2 via unified PoSetPowerState returns previous D0.
		let prev = po
			.po_set_power_state(Some("gpu0"), PowerStateType::Device(DevicePowerState::D2))
			.unwrap();
		assert_eq!(prev, PowerStateType::Device(DevicePowerState::D0));
		assert_eq!(po.device_power_state("gpu0"), Some(DevicePowerState::D2));

		// Register continuous system + display activity assertion.
		let h = po
			.po_register_system_state(None, ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
			.unwrap();
		assert!(po.is_system_required());
		assert!(po.is_display_required());

		// Non-forced S3 sleep is vetoed while ES_SYSTEM_REQUIRED is active.
		assert_eq!(
			po.po_set_power_state(None, PowerStateType::System(SystemPowerState::S3)),
			Err(STATUS_DEVICE_BUSY)
		);

		// Unregistering releases the assertion, allowing S0 -> S3 and cascading gpu0 -> D3Hot.
		po.po_unregister_system_state(h).unwrap();
		assert!(!po.is_system_required());
		let prev_sys = po
			.po_set_power_state(None, PowerStateType::System(SystemPowerState::S3))
			.unwrap();
		assert_eq!(prev_sys, PowerStateType::System(SystemPowerState::S0));
		assert_eq!(po.system_power_state(), SystemPowerState::S3);
		assert_eq!(po.device_power_state("gpu0"), Some(DevicePowerState::D3Hot));

		// Resume S3 -> S0 restores gpu0 -> D0.
		po.po_set_power_state(None, PowerStateType::System(SystemPowerState::S0))
			.unwrap();
		assert_eq!(po.device_power_state("gpu0"), Some(DevicePowerState::D0));
	}

	#[test]
	fn etw_register_write_ring_buffer_and_unregister() {
		let mut etw = EtwLogger::new();
		let provider = Guid::from_parts(0x22FB2CD6, 0x0E7B, 0x422B, [0xA0, 0xC7, 0x2F, 0xAD, 0x1F, 0xD0, 0xE7, 0x16]);

		let reg = etw.etw_register(provider).unwrap();
		assert!(!etw.etw_provider_enabled(reg, TRACE_LEVEL_INFORMATION, 0x1));

		let sid = etw.start_trace("NT Kernel Logger", 2).unwrap();
		etw.enable_trace_ex2(sid, provider, true, TRACE_LEVEL_INFORMATION, 0x1, 0)
			.unwrap();
		assert!(etw.etw_provider_enabled(reg, TRACE_LEVEL_INFORMATION, 0x1));

		// Write 3 events into a capacity-2 ring buffer -> oldest dropped.
		for i in 1..=3u16 {
			let n = etw
				.etw_write_registered(
					reg,
					i,
					1,
					TRACE_LEVEL_INFORMATION,
					0,
					1,
					0x1,
					4,
					8,
					1000 * (i as u64),
					alloc::vec![i as u8],
				)
				.unwrap();
			assert_eq!(n, 1);
		}
		assert_eq!(etw.session(sid).unwrap().events_dropped, 1);
		let events = etw.drain_session_events(sid).unwrap();
		assert_eq!(events.len(), 2);
		assert_eq!(events[0].event_id, 2);
		assert_eq!(events[1].event_id, 3);

		// Unregistering invalidates the handle.
		etw.etw_unregister(reg).unwrap();
		assert_eq!(
			etw.etw_write_registered(
				reg,
				4,
				1,
				TRACE_LEVEL_INFORMATION,
				0,
				1,
				0x1,
				4,
				8,
				4000,
				alloc::vec![],
			),
			Err(STATUS_INVALID_HANDLE)
		);
	}
}
