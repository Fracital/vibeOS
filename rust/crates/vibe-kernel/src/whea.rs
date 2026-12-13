//! Windows Hardware Error Architecture (LiberNT `ntos/whea`).
//!
//! Manages hardware error source registration (MCE, PCIe AER, NMI, Generic),
//! CPER-structured error records, a bounded error log ring buffer, and
//! hardware recovery callbacks.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use crate::nt::status::{STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND};

/// Bugcheck code for uncorrectable hardware errors (`WHEA_UNCORRECTABLE_ERROR`).
pub const BUGCHECK_WHEA_UNCORRECTABLE_ERROR: u32 = 0x0000_0124;

/// CPER record signature (`"CPER"`).
pub const WHEA_RECORD_SIGNATURE: [u8; 4] = *b"CPER";

/// Severity of a hardware error record (`WHEA_ERROR_SEVERITY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WheaErrorSeverity {
	Recoverable = 0,
	Fatal = 1,
	Corrected = 2,
	Informational = 3,
}

/// Hardware error source classification (`WHEA_ERROR_SOURCE_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WheaErrorSourceType {
	Mce = 0,
	PcieAer = 4,
	Nmi = 6,
	Generic = 7,
}

/// Operational state of a registered error source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WheaErrorSourceState {
	Stopped,
	Started,
	Removed,
}

/// Descriptor for a registered WHEA error source.
#[derive(Debug, Clone)]
pub struct WheaErrorSource {
	pub source_id: u32,
	pub source_type: WheaErrorSourceType,
	pub name: String,
	pub max_raw_data_length: u32,
	pub state: WheaErrorSourceState,
	pub error_count: u64,
}

/// Single CPER section inside a `WheaErrorRecord`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WheaSectionDescriptor {
	pub section_type_guid: [u8; 16],
	pub severity: WheaErrorSeverity,
	pub flags: u32,
	pub data: Vec<u8>,
}

/// Common Platform Error Record (`WHEA_ERROR_RECORD`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WheaErrorRecord {
	pub signature: [u8; 4],
	pub revision: u16,
	pub record_id: u64,
	pub source_id: u32,
	pub source_type: WheaErrorSourceType,
	pub severity: WheaErrorSeverity,
	pub processor_id: u32,
	pub timestamp: u64,
	pub sections: Vec<WheaSectionDescriptor>,
	pub recovered: bool,
}

/// Outcome returned by a registered WHEA recovery callback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WheaRecoveryOutcome {
	Recovered,
	Unrecovered,
	NotApplicable,
}

/// Function pointer invoked when WHEA attempts recovery for an error record.
pub type WheaRecoveryCallback = fn(&WheaErrorRecord) -> WheaRecoveryOutcome;

#[derive(Clone, Copy)]
struct RecoveryRegistration {
	id: u32,
	source_filter: Option<WheaErrorSourceType>,
	callback: WheaRecoveryCallback,
}

/// Summary returned by `whea_report_hw_error`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WheaErrorReportResult {
	pub record_id: u64,
	pub recovered: bool,
	pub bugcheck_recommended: bool,
	pub bugcheck_code: Option<u32>,
}

/// Aggregate counters tracked by `WheaManager`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct WheaStats {
	pub total_errors: u64,
	pub corrected_errors: u64,
	pub recoverable_errors: u64,
	pub recovered_errors: u64,
	pub fatal_errors: u64,
	pub informational_errors: u64,
	pub dropped_log_entries: u64,
}

/// Top-level WHEA subsystem managing error sources, ring-buffer error logs,
/// and recovery callbacks.
pub struct WheaManager {
	next_source_id: u32,
	next_record_id: u64,
	next_callback_id: u32,
	max_log_entries: usize,
	sources: BTreeMap<u32, WheaErrorSource>,
	log_ring: VecDeque<WheaErrorRecord>,
	recovery_callbacks: Vec<RecoveryRegistration>,
	stats: WheaStats,
}

impl WheaManager {
	pub fn new(max_log_entries: usize) -> Self {
		Self {
			next_source_id: 1,
			next_record_id: 1,
			next_callback_id: 1,
			max_log_entries: max_log_entries.max(1),
			sources: BTreeMap::new(),
			log_ring: VecDeque::new(),
			recovery_callbacks: Vec::new(),
			stats: WheaStats::default(),
		}
	}

	/// Registers and starts a hardware error source (MCE, PCIe AER, NMI, Generic).
	pub fn whea_register_error_source(
		&mut self,
		source_type: WheaErrorSourceType,
		name: &str,
		max_raw_data_length: u32,
	) -> Result<u32, u32> {
		if max_raw_data_length == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let source_id = self.next_source_id;
		self.next_source_id += 1;
		self.sources.insert(
			source_id,
			WheaErrorSource {
				source_id,
				source_type,
				name: String::from(name),
				max_raw_data_length,
				state: WheaErrorSourceState::Started,
				error_count: 0,
			},
		);
		Ok(source_id)
	}

	/// Marks an error source removed so further reports against it are rejected.
	pub fn whea_unregister_error_source(&mut self, source_id: u32) -> Result<(), u32> {
		let src = self.sources.get_mut(&source_id).ok_or(STATUS_NOT_FOUND)?;
		src.state = WheaErrorSourceState::Removed;
		Ok(())
	}

	/// Registers a recovery callback for all sources (`None`) or a specific source type.
	pub fn whea_register_recovery_callback(
		&mut self,
		source_filter: Option<WheaErrorSourceType>,
		callback: WheaRecoveryCallback,
	) -> u32 {
		let id = self.next_callback_id;
		self.next_callback_id += 1;
		self.recovery_callbacks.push(RecoveryRegistration {
			id,
			source_filter,
			callback,
		});
		id
	}

	/// Unregisters a previously installed recovery callback.
	pub fn whea_unregister_recovery_callback(&mut self, callback_id: u32) -> bool {
		let before = self.recovery_callbacks.len();
		self.recovery_callbacks.retain(|c| c.id != callback_id);
		self.recovery_callbacks.len() != before
	}

	/// Reports a hardware error from a registered source, runs recovery callbacks,
	/// and appends the CPER record to the bounded ring buffer.
	pub fn whea_report_hw_error(
		&mut self,
		source_id: u32,
		severity: WheaErrorSeverity,
		processor_id: u32,
		timestamp: u64,
		sections: Vec<WheaSectionDescriptor>,
	) -> Result<WheaErrorReportResult, u32> {
		let (source_type, max_len) = {
			let src = self.sources.get_mut(&source_id).ok_or(STATUS_NOT_FOUND)?;
			if src.state != WheaErrorSourceState::Started {
				return Err(STATUS_INVALID_PARAMETER);
			}
			src.error_count += 1;
			(src.source_type, src.max_raw_data_length as usize)
		};

		let total_raw: usize = sections.iter().map(|s| s.data.len()).sum();
		if total_raw > max_len {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let record_id = self.next_record_id;
		self.next_record_id += 1;

		let mut record = WheaErrorRecord {
			signature: WHEA_RECORD_SIGNATURE,
			revision: 0x0210,
			record_id,
			source_id,
			source_type,
			severity,
			processor_id,
			timestamp,
			sections,
			recovered: matches!(
				severity,
				WheaErrorSeverity::Corrected | WheaErrorSeverity::Informational
			),
		};

		if severity == WheaErrorSeverity::Recoverable {
			for reg in &self.recovery_callbacks {
				if reg.source_filter.is_none() || reg.source_filter == Some(source_type) {
					if (reg.callback)(&record) == WheaRecoveryOutcome::Recovered {
						record.recovered = true;
						break;
					}
				}
			}
		}

		self.stats.total_errors += 1;
		match severity {
			WheaErrorSeverity::Corrected => self.stats.corrected_errors += 1,
			WheaErrorSeverity::Informational => self.stats.informational_errors += 1,
			WheaErrorSeverity::Recoverable => {
				self.stats.recoverable_errors += 1;
				if record.recovered {
					self.stats.recovered_errors += 1;
				}
			}
			WheaErrorSeverity::Fatal => self.stats.fatal_errors += 1,
		}

		let bugcheck_recommended = severity == WheaErrorSeverity::Fatal
			|| (severity == WheaErrorSeverity::Recoverable && !record.recovered);

		if self.log_ring.len() >= self.max_log_entries {
			self.log_ring.pop_front();
			self.stats.dropped_log_entries += 1;
		}
		let recovered = record.recovered;
		self.log_ring.push_back(record);

		Ok(WheaErrorReportResult {
			record_id,
			recovered,
			bugcheck_recommended,
			bugcheck_code: bugcheck_recommended.then_some(BUGCHECK_WHEA_UNCORRECTABLE_ERROR),
		})
	}

	pub fn error_log(&self) -> &VecDeque<WheaErrorRecord> {
		&self.log_ring
	}

	pub fn source(&self, source_id: u32) -> Option<&WheaErrorSource> {
		self.sources.get(&source_id)
	}

	pub fn stats(&self) -> WheaStats {
		self.stats
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	fn pcie_aer_recover(record: &WheaErrorRecord) -> WheaRecoveryOutcome {
		if record.source_type == WheaErrorSourceType::PcieAer {
			WheaRecoveryOutcome::Recovered
		} else {
			WheaRecoveryOutcome::NotApplicable
		}
	}

	#[test]
	fn whea_sources_recovery_callbacks_and_ring_eviction() {
		let mut whea = WheaManager::new(2);
		let mce = whea
			.whea_register_error_source(WheaErrorSourceType::Mce, "x86-MCE", 4096)
			.unwrap();
		let pcie = whea
			.whea_register_error_source(WheaErrorSourceType::PcieAer, "PCIe-AER", 4096)
			.unwrap();
		let nmi = whea
			.whea_register_error_source(WheaErrorSourceType::Nmi, "Platform-NMI", 1024)
			.unwrap();

		whea.whea_register_recovery_callback(Some(WheaErrorSourceType::PcieAer), pcie_aer_recover);

		// 1. Corrected MCE -> no bugcheck.
		let r1 = whea
			.whea_report_hw_error(
				mce,
				WheaErrorSeverity::Corrected,
				0,
				100,
				vec![WheaSectionDescriptor {
					section_type_guid: [0x11; 16],
					severity: WheaErrorSeverity::Corrected,
					flags: 1,
					data: vec![0xAA, 0xBB],
				}],
			)
			.unwrap();
		assert!(r1.recovered);
		assert!(!r1.bugcheck_recommended);

		// 2. Recoverable PCIe AER -> recovered by callback.
		let r2 = whea
			.whea_report_hw_error(pcie, WheaErrorSeverity::Recoverable, 1, 200, vec![])
			.unwrap();
		assert!(r2.recovered);
		assert!(!r2.bugcheck_recommended);

		// 3. Fatal NMI -> recommends WHEA_UNCORRECTABLE_ERROR (0x124) and evicts r1 from ring.
		let r3 = whea
			.whea_report_hw_error(nmi, WheaErrorSeverity::Fatal, 0, 300, vec![])
			.unwrap();
		assert!(!r3.recovered);
		assert!(r3.bugcheck_recommended);
		assert_eq!(r3.bugcheck_code, Some(BUGCHECK_WHEA_UNCORRECTABLE_ERROR));

		assert_eq!(whea.error_log().len(), 2);
		assert_eq!(whea.error_log()[0].record_id, r2.record_id);
		assert_eq!(whea.error_log()[1].record_id, r3.record_id);
		assert_eq!(whea.stats().dropped_log_entries, 1);
		assert_eq!(whea.stats().recovered_errors, 1);
		assert_eq!(whea.stats().fatal_errors, 1);

		// Unregistered source rejects further error reports.
		whea.whea_unregister_error_source(nmi).unwrap();
		assert_eq!(
			whea.whea_report_hw_error(nmi, WheaErrorSeverity::Informational, 0, 400, vec![]),
			Err(STATUS_INVALID_PARAMETER)
		);
	}
}
