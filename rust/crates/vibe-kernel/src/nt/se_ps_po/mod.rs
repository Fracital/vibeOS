//! NT Security Reference Monitor (`Se*`), Process & Job Object Manager (`Ps*`),
//! Binary `regf`/`hbin` Registry Hive Engine (`Cm*`), Power Manager (`Po*`),
//! Windows Notification Facility (`WnfBroker`), and Kernel ETW Trace Bus (`EtwLogger`).

pub mod po_wnf_etw;
pub mod ps_job;
pub mod regf;
pub mod security;

pub use po_wnf_etw::{
	DevicePowerState, EtwEvent, EtwLogger, EtwProviderFilter, EtwTraceSession, Guid, PowerAction,
	PowerManager, PowerRequestType, PowerTransitionEvent, SystemPowerState, WnfBroker,
	WnfStateEntry, WnfStateName, WnfSubscription,
};
pub use ps_job::{
	EProcess, EThread, JobLimits, JobObject, ProcessState, PsManager, ThreadState,
	JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_JOB_TIME,
	JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
	JOB_OBJECT_LIMIT_PROCESS_TIME,
};
pub use regf::{CmHive, CmKeyNode, CmValue, HiveError, lh_name_hash, regf_checksum};
pub use security::{
	AccessCheckResult, AccessToken, Ace, AceType, Acl, GenericMapping, IntegrityLevel, Privilege,
	SecurityDescriptor, SecurityImpersonationLevel, Sid, TokenGroup, TokenPrivilege, TokenType,
	GENERIC_ALL, GENERIC_EXECUTE, GENERIC_READ, GENERIC_WRITE, MAXIMUM_ALLOWED, se_access_check,
};

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::{STATUS_ACCESS_DENIED, STATUS_SUCCESS};
	use alloc::vec;

	#[test]
	fn end_to_end_se_ps_regf_po_wnf_etw_integration() {
		// 1. Security + Process/Job integration: create a sandboxed process with Low integrity
		//    token inside a KillOnJobClose job, and verify SeAccessCheck blocks writes to a
		//    Medium-integrity registry key SD.
		let mut ps = PsManager::new();
		let user_sid = Sid::from_sddl("S-1-5-21-900-800-700-1001").unwrap();
		let mut low_token = AccessToken::standard_user(user_sid);
		low_token.set_integrity_level(IntegrityLevel::Low);

		let job = ps.nt_create_job_object(Some("AppContainerJob")).unwrap();
		ps.nt_set_information_job_object(
			job,
			JobLimits {
				limit_flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
				active_process_limit: Some(4),
				..JobLimits::default()
			},
		)
		.unwrap();

		let pid = ps
			.ps_create_process(Some(4), "sandboxed.exe", Some(low_token), Some(1))
			.unwrap();
		ps.nt_assign_process_to_job_object(job, pid).unwrap();

		let mut dacl = Acl::new();
		dacl.add_access_allowed(Sid::everyone(), GENERIC_ALL, 0);
		let key_sd = SecurityDescriptor::new(Some(Sid::system()), None, Some(dacl), None);
		let key_map = GenericMapping::key_default();

		let proc_tok = &ps.ps_lookup_process_by_pid(pid).unwrap().token;
		assert_eq!(
			se_access_check(&key_sd, proc_tok, GENERIC_WRITE, &key_map).status,
			STATUS_ACCESS_DENIED
		);
		assert_eq!(
			se_access_check(&key_sd, proc_tok, GENERIC_READ, &key_map).status,
			STATUS_SUCCESS
		);

		// 2. Binary regf hive persists power configuration and reloads cleanly.
		let mut hive = CmHive::new("SYSTEM");
		hive.set_value(
			"CurrentControlSet\\Control\\Power",
			"CsEnabled",
			CmValue::Dword(1),
		);
		let raw_hive = hive.serialize();
		let reloaded = CmHive::parse(&raw_hive).unwrap();
		assert_eq!(
			reloaded.get_value("CurrentControlSet\\Control\\Power", "CsEnabled"),
			Some(&CmValue::Dword(1))
		);

		// 3. Power transition emits WNF state update and ETW kernel event.
		let mut po = PowerManager::new();
		let mut wnf = WnfBroker::new();
		let mut etw = EtwLogger::new();

		let po_wnf = WnfStateName::from_raw(0x0D83_063E_A3BE_0075);
		let sub = wnf.nt_subscribe_wnf_state_change(po_wnf, pid);
		let po_provider = Guid::from_parts(0x331C3B3A, 0x2005, 0x44C2, [0xAC, 0x5E, 0x77, 0x22, 0x0C, 0x37, 0xD6, 0xB4]);
		let trace = etw.start_trace("PowerDiag", 16).unwrap();
		etw.enable_trace_ex2(trace, po_provider, true, po_wnf_etw::TRACE_LEVEL_INFORMATION, 0xFF, 0)
			.unwrap();

		po.po_set_system_power_state(SystemPowerState::S3, PowerAction::Sleep, false)
			.unwrap();
		let stamp = wnf
			.nt_update_wnf_state_data(po_wnf, &[SystemPowerState::S3 as u8], None)
			.unwrap();
		assert_eq!(stamp, 1);
		assert_eq!(wnf.poll_notifications(sub).unwrap(), vec![1]);

		let captured = etw.etw_write(
			po_provider,
			42,
			1,
			po_wnf_etw::TRACE_LEVEL_INFORMATION,
			0,
			1,
			0x01,
			pid,
			ps.ps_lookup_process_by_pid(pid).unwrap().threads[0],
			1_000_000,
			vec![SystemPowerState::S3 as u8],
		);
		assert_eq!(captured, 1);

		// 4. Closing the job terminates the sandboxed process.
		assert_eq!(ps.nt_close_job_object(job).unwrap(), 1);
		assert!(!ps.ps_lookup_process_by_pid(pid).unwrap().is_alive());
	}
}
