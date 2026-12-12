//! C-ABI WASM exports wrapping the `vibe-win` NT executive subsystems:
//! - Cryptography (`vibe_win::crypto`: SHA-256, HMAC-SHA256, AES-256-CBC, DPAPI)
//! - Windows Search Indexer (`vibe_win::shellinfra::search_indexer`)
//! - WMI / WQL query engine (`vibe_win::wmi`)
//! - WOW64 file system & registry redirectors (`vibe_win::shellinfra::wow64`)
//! - SCM parallel boot wave planner (`vibe_win::services`)
//! - End-to-end Rust Windows boot pipeline (`vibe_win::logon::boot_pipeline`)

use std::cell::RefCell;

use vibe_win::crypto::{DpapiContext, aes_cbc_decrypt, aes_cbc_encrypt, hmac_sha256, sha256};
use vibe_win::logon::{BootConfig, LogonEra, PhaseStatus, VibeBootPipeline};
use vibe_win::services::ServiceControlManager;
use vibe_win::shellinfra::search_indexer::{SearchCategory, SearchDocument, SearchIndexer};
use vibe_win::shellinfra::wow64::{Wow64FsRedirector, Wow64FsState, Wow64RegRedirector};
use vibe_win::wmi::{CimValue, WmiService};

use crate::set_result;

thread_local! {
	static DPAPI_CTX: RefCell<DpapiContext> = RefCell::new(DpapiContext::default());
}

unsafe fn slice_from_raw<'a>(ptr: *const u8, len: usize) -> Result<&'a [u8], ()> {
	if len == 0 {
		return Ok(&[]);
	}
	if ptr.is_null() {
		return Err(());
	}
	Ok(unsafe { std::slice::from_raw_parts(ptr, len) })
}

unsafe fn str_from_raw<'a>(ptr: *const u8, len: usize) -> Result<&'a str, ()> {
	let bytes = unsafe { slice_from_raw(ptr, len)? };
	std::str::from_utf8(bytes).map_err(|_| ())
}

fn push_json_str(out: &mut String, s: &str) {
	out.push('"');
	for ch in s.chars() {
		match ch {
			'"' => out.push_str("\\\""),
			'\\' => out.push_str("\\\\"),
			'\n' => out.push_str("\\n"),
			'\r' => out.push_str("\\r"),
			'\t' => out.push_str("\\t"),
			'\x08' => out.push_str("\\b"),
			'\x0c' => out.push_str("\\f"),
			c if (c as u32) < 0x20 => {
				use std::fmt::Write;
				let _ = write!(out, "\\u{:04x}", c as u32);
			}
			c => out.push(c),
		}
	}
	out.push('"');
}

fn push_json_cim_value(out: &mut String, val: &CimValue) {
	use std::fmt::Write;
	match val {
		CimValue::Null => out.push_str("null"),
		CimValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
		CimValue::Int(v) => {
			let _ = write!(out, "{v}");
		}
		CimValue::Uint(v) => {
			let _ = write!(out, "{v}");
		}
		CimValue::Float(v) => {
			if v.is_finite() {
				let _ = write!(out, "{v}");
			} else {
				out.push_str("null");
			}
		}
		CimValue::String(s) | CimValue::DateTime(s) => push_json_str(out, s),
		CimValue::StringArray(items) => {
			out.push('[');
			for (i, item) in items.iter().enumerate() {
				if i > 0 {
					out.push(',');
				}
				push_json_str(out, item);
			}
			out.push(']');
		}
		CimValue::UintArray(items) => {
			out.push('[');
			for (i, item) in items.iter().enumerate() {
				if i > 0 {
					out.push(',');
				}
				let _ = write!(out, "{item}");
			}
			out.push(']');
		}
	}
}

fn parse_search_category(code: u32) -> SearchCategory {
	match code {
		0 => SearchCategory::Apps,
		1 => SearchCategory::Files,
		2 => SearchCategory::Settings,
		3 => SearchCategory::ControlPanel,
		4 => SearchCategory::StartMenu,
		_ => SearchCategory::Files,
	}
}

fn search_category_name(cat: SearchCategory) -> &'static str {
	match cat {
		SearchCategory::Apps => "Apps",
		SearchCategory::Files => "Files",
		SearchCategory::Settings => "Settings",
		SearchCategory::ControlPanel => "ControlPanel",
		SearchCategory::StartMenu => "StartMenu",
	}
}

fn parse_logon_era(code: u32) -> Option<LogonEra> {
	match code {
		0 => Some(LogonEra::Win31),
		1 => Some(LogonEra::Win95),
		2 => Some(LogonEra::Win98),
		3 => Some(LogonEra::WinMe),
		4 => Some(LogonEra::WinNt4),
		5 => Some(LogonEra::Win2k),
		6 => Some(LogonEra::WinXp),
		7 => Some(LogonEra::WinVista),
		8 => Some(LogonEra::Win7),
		9 => Some(LogonEra::Win81),
		10 => Some(LogonEra::Win10),
		11 => Some(LogonEra::Win11),
		12 => Some(LogonEra::ReactOs),
		_ => None,
	}
}

// ---------------------------------------------------------------------------
// Crypto exports (vibe_win::crypto)
// ---------------------------------------------------------------------------

/// Computes SHA-256 over `[data_ptr..data_ptr + data_len]` and writes the 32-byte digest to the
/// shared result buffer. Returns `32` on success or `-1` on invalid pointer.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` readable bytes when `data_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_crypto_sha256(data_ptr: *const u8, data_len: usize) -> i32 {
	let Ok(data) = (unsafe { slice_from_raw(data_ptr, data_len) }) else {
		return -1;
	};
	let digest = sha256(data);
	set_result(digest.to_vec())
}

/// Computes HMAC-SHA256 and writes the 32-byte tag to the shared result buffer.
/// Returns `32` on success or `-1` on invalid pointers.
///
/// # Safety
/// `key_ptr` and `data_ptr` must be valid for their respective byte lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_crypto_hmac_sha256(
	key_ptr: *const u8,
	key_len: usize,
	data_ptr: *const u8,
	data_len: usize,
) -> i32 {
	let Ok(key) = (unsafe { slice_from_raw(key_ptr, key_len) }) else {
		return -1;
	};
	let Ok(data) = (unsafe { slice_from_raw(data_ptr, data_len) }) else {
		return -1;
	};
	let tag = hmac_sha256(key, data);
	set_result(tag.to_vec())
}

/// Encrypts `pt` using AES-256-CBC with PKCS#7 padding (`key_len` must be 32, `iv_len` must be 16).
/// Writes ciphertext to the shared result buffer and returns its byte length (`>= 0`) or `-1`.
///
/// # Safety
/// All pointers must be valid for their respective byte lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_crypto_aes256_cbc_encrypt(
	key_ptr: *const u8,
	key_len: usize,
	iv_ptr: *const u8,
	iv_len: usize,
	pt_ptr: *const u8,
	pt_len: usize,
) -> i32 {
	if key_len != 32 || iv_len != 16 {
		return -1;
	}
	let Ok(key) = (unsafe { slice_from_raw(key_ptr, key_len) }) else {
		return -1;
	};
	let Ok(iv_slice) = (unsafe { slice_from_raw(iv_ptr, iv_len) }) else {
		return -1;
	};
	let Ok(pt) = (unsafe { slice_from_raw(pt_ptr, pt_len) }) else {
		return -1;
	};
	let mut iv = [0u8; 16];
	iv.copy_from_slice(iv_slice);
	match aes_cbc_encrypt(key, &iv, pt) {
		Ok(ct) => set_result(ct),
		Err(_) => -1,
	}
}

/// Decrypts PKCS#7-padded AES-256-CBC ciphertext (`key_len` must be 32, `iv_len` must be 16).
/// Writes plaintext to the shared result buffer and returns its byte length (`>= 0`) or `-1`.
///
/// # Safety
/// All pointers must be valid for their respective byte lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_crypto_aes256_cbc_decrypt(
	key_ptr: *const u8,
	key_len: usize,
	iv_ptr: *const u8,
	iv_len: usize,
	ct_ptr: *const u8,
	ct_len: usize,
) -> i32 {
	if key_len != 32 || iv_len != 16 {
		return -1;
	}
	let Ok(key) = (unsafe { slice_from_raw(key_ptr, key_len) }) else {
		return -1;
	};
	let Ok(iv_slice) = (unsafe { slice_from_raw(iv_ptr, iv_len) }) else {
		return -1;
	};
	let Ok(ct) = (unsafe { slice_from_raw(ct_ptr, ct_len) }) else {
		return -1;
	};
	let mut iv = [0u8; 16];
	iv.copy_from_slice(iv_slice);
	match aes_cbc_decrypt(key, &iv, ct) {
		Ok(pt) => set_result(pt),
		Err(_) => -1,
	}
}

/// Protects data using DPAPI (`CryptProtectData`) with the module's default `DpapiContext`.
/// Writes the authenticated DPAPI blob to the shared result buffer and returns its length or `-1`.
///
/// # Safety
/// All pointers must be valid for their respective byte lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_crypto_dpapi_protect(
	data_ptr: *const u8,
	data_len: usize,
	desc_ptr: *const u8,
	desc_len: usize,
	entropy_ptr: *const u8,
	entropy_len: usize,
	flags: u32,
) -> i32 {
	let Ok(data) = (unsafe { slice_from_raw(data_ptr, data_len) }) else {
		return -1;
	};
	let Ok(desc) = (unsafe { str_from_raw(desc_ptr, desc_len) }) else {
		return -1;
	};
	let entropy = if entropy_len > 0 {
		match unsafe { slice_from_raw(entropy_ptr, entropy_len) } {
			Ok(e) => Some(e),
			Err(()) => return -1,
		}
	} else {
		None
	};
	let res = DPAPI_CTX.with(|ctx| ctx.borrow_mut().crypt_protect_data(data, desc, entropy, flags));
	match res {
		Ok(blob) => set_result(blob),
		Err(_) => -1,
	}
}

/// Unprotects a DPAPI blob (`CryptUnprotectData`).
///
/// Writes a compact binary record to the shared result buffer:
/// `[flags: u32 LE][desc_len: u32 LE][desc_utf8][data_len: u32 LE][data_bytes]`.
/// Returns total byte length (`>= 12`) or `-1` on authentication/format failure.
///
/// # Safety
/// All pointers must be valid for their respective byte lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_crypto_dpapi_unprotect(
	blob_ptr: *const u8,
	blob_len: usize,
	entropy_ptr: *const u8,
	entropy_len: usize,
	flags: u32,
) -> i32 {
	let Ok(blob) = (unsafe { slice_from_raw(blob_ptr, blob_len) }) else {
		return -1;
	};
	let entropy = if entropy_len > 0 {
		match unsafe { slice_from_raw(entropy_ptr, entropy_len) } {
			Ok(e) => Some(e),
			Err(()) => return -1,
		}
	} else {
		None
	};
	let res = DPAPI_CTX.with(|ctx| ctx.borrow().crypt_unprotect_data(blob, entropy, flags));
	match res {
		Ok(unprotected) => {
			let desc_bytes = unprotected.description.as_bytes();
			let mut out = Vec::with_capacity(12 + desc_bytes.len() + unprotected.data.len());
			out.extend_from_slice(&unprotected.flags.to_le_bytes());
			out.extend_from_slice(&(desc_bytes.len() as u32).to_le_bytes());
			out.extend_from_slice(desc_bytes);
			out.extend_from_slice(&(unprotected.data.len() as u32).to_le_bytes());
			out.extend_from_slice(&unprotected.data);
			set_result(out)
		}
		Err(_) => -1,
	}
}

// ---------------------------------------------------------------------------
// SearchIndexer exports (vibe_win::shellinfra::search_indexer)
// ---------------------------------------------------------------------------

/// Creates a new `SearchIndexer`. When `with_defaults != 0`, seeds standard Windows entries.
#[unsafe(no_mangle)]
pub extern "C" fn hot_search_create(with_defaults: u32) -> *mut SearchIndexer {
	let idx = if with_defaults != 0 {
		SearchIndexer::with_default_windows_entries()
	} else {
		SearchIndexer::new()
	};
	Box::into_raw(Box::new(idx))
}

/// Frees a `SearchIndexer` previously allocated by `hot_search_create`.
///
/// # Safety
/// `handle` must come from `hot_search_create` and not be destroyed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_search_destroy(handle: *mut SearchIndexer) {
	if !handle.is_null() {
		unsafe { drop(Box::from_raw(handle)) };
	}
}

/// Inserts or replaces a document in `SearchIndexer`.
/// `keywords` is a newline- or comma-delimited UTF-8 string.
/// `category`: 0=Apps, 1=Files, 2=Settings, 3=ControlPanel, 4=StartMenu.
/// Returns the total indexed document count on success or `-1` on error.
///
/// # Safety
/// `handle` must be a valid `SearchIndexer` pointer and all string pointers valid for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_search_upsert(
	handle: *mut SearchIndexer,
	id_ptr: *const u8,
	id_len: usize,
	title_ptr: *const u8,
	title_len: usize,
	subtitle_ptr: *const u8,
	subtitle_len: usize,
	keywords_ptr: *const u8,
	keywords_len: usize,
	category: u32,
	target_ptr: *const u8,
	target_len: usize,
	use_count: u32,
	last_used_ms: u64,
) -> i32 {
	if handle.is_null() {
		return -1;
	}
	let Ok(id) = (unsafe { str_from_raw(id_ptr, id_len) }) else {
		return -1;
	};
	let Ok(title) = (unsafe { str_from_raw(title_ptr, title_len) }) else {
		return -1;
	};
	let Ok(subtitle) = (unsafe { str_from_raw(subtitle_ptr, subtitle_len) }) else {
		return -1;
	};
	let Ok(keywords_raw) = (unsafe { str_from_raw(keywords_ptr, keywords_len) }) else {
		return -1;
	};
	let Ok(target) = (unsafe { str_from_raw(target_ptr, target_len) }) else {
		return -1;
	};

	let keywords: Vec<String> = keywords_raw
		.split(|c| c == '\n' || c == ',')
		.map(str::trim)
		.filter(|s| !s.is_empty())
		.map(ToOwned::to_owned)
		.collect();

	let doc = SearchDocument::new(id, title, parse_search_category(category), target)
		.with_subtitle(subtitle)
		.with_keywords(keywords)
		.with_usage(use_count, last_used_ms);

	let idx = unsafe { &mut *handle };
	idx.upsert(doc);
	idx.len() as i32
}

/// Queries `SearchIndexer` and writes ranked hits as a JSON array into the shared result buffer.
/// `category_mask`: 0 searches all categories; otherwise bit 0=Apps, 1=Files, 2=Settings,
/// 3=ControlPanel, 4=StartMenu.
/// Returns byte length (`>= 0`) or `-1` on error.
///
/// # Safety
/// `handle` must be a valid `SearchIndexer` pointer and `query_ptr` valid for `query_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_search_query(
	handle: *const SearchIndexer,
	query_ptr: *const u8,
	query_len: usize,
	limit: u32,
	category_mask: u32,
	now_ms: u64,
) -> i32 {
	use std::fmt::Write;
	if handle.is_null() {
		return -1;
	}
	let Ok(query) = (unsafe { str_from_raw(query_ptr, query_len) }) else {
		return -1;
	};

	let mut cats = Vec::new();
	if category_mask != 0 {
		if (category_mask & (1 << 0)) != 0 {
			cats.push(SearchCategory::Apps);
		}
		if (category_mask & (1 << 1)) != 0 {
			cats.push(SearchCategory::Files);
		}
		if (category_mask & (1 << 2)) != 0 {
			cats.push(SearchCategory::Settings);
		}
		if (category_mask & (1 << 3)) != 0 {
			cats.push(SearchCategory::ControlPanel);
		}
		if (category_mask & (1 << 4)) != 0 {
			cats.push(SearchCategory::StartMenu);
		}
	}

	let idx = unsafe { &*handle };
	let hits = idx.query_filtered(query, &cats, limit as usize, now_ms);

	let mut json = String::with_capacity(hits.len() * 128 + 2);
	json.push('[');
	for (i, hit) in hits.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		json.push_str("{\"id\":");
		push_json_str(&mut json, &hit.id);
		json.push_str(",\"title\":");
		push_json_str(&mut json, &hit.title);
		json.push_str(",\"subtitle\":");
		push_json_str(&mut json, &hit.subtitle);
		json.push_str(",\"category\":");
		push_json_str(&mut json, search_category_name(hit.category));
		json.push_str(",\"target\":");
		push_json_str(&mut json, &hit.target);
		let _ = write!(json, ",\"score\":{}}}", hit.score);
	}
	json.push(']');
	set_result(json.into_bytes())
}

// ---------------------------------------------------------------------------
// WMI / WQL exports (vibe_win::wmi)
// ---------------------------------------------------------------------------

/// Executes a WQL query against default CIMv2 system state (`WmiService::new()`).
/// If `ns_len == 0`, defaults to `root\cimv2`.
/// Writes a JSON array of `{className, namespace, properties}` rows to the shared result buffer.
/// Returns byte length (`>= 0`) or `-1` on query/namespace error.
///
/// # Safety
/// `ns_ptr` and `wql_ptr` must be valid for their respective byte lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_wmi_exec_query(
	ns_ptr: *const u8,
	ns_len: usize,
	wql_ptr: *const u8,
	wql_len: usize,
) -> i32 {
	let namespace = if ns_len == 0 {
		r"root\cimv2"
	} else {
		match unsafe { str_from_raw(ns_ptr, ns_len) } {
			Ok(s) => s,
			Err(()) => return -1,
		}
	};
	let Ok(wql) = (unsafe { str_from_raw(wql_ptr, wql_len) }) else {
		return -1;
	};

	let svc = WmiService::new();
	let Ok(rows) = svc.exec_query(namespace, wql) else {
		return -1;
	};

	let mut json = String::with_capacity(rows.len() * 256 + 2);
	json.push('[');
	for (i, inst) in rows.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		json.push_str("{\"className\":");
		push_json_str(&mut json, &inst.class_name);
		json.push_str(",\"namespace\":");
		push_json_str(&mut json, &inst.namespace);
		json.push_str(",\"properties\":{");
		for (j, (k, v)) in inst.properties.iter().enumerate() {
			if j > 0 {
				json.push(',');
			}
			push_json_str(&mut json, k);
			json.push(':');
			push_json_cim_value(&mut json, v);
		}
		json.push_str("}}");
	}
	json.push(']');
	set_result(json.into_bytes())
}

// ---------------------------------------------------------------------------
// WOW64 Redirector exports (vibe_win::shellinfra::wow64)
// ---------------------------------------------------------------------------

/// Redirects a file system path using `Wow64FsRedirector::default()`.
/// When `disabled != 0`, simulates `Wow64DisableWow64FsRedirection` (`Sysnative` still resolves).
/// Writes the UTF-8 redirected path to the shared result buffer and returns its byte length or `-1`.
///
/// # Safety
/// `path_ptr` must be valid for `path_len` readable bytes when `path_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_wow64_redirect_fs_path(
	path_ptr: *const u8,
	path_len: usize,
	disabled: u32,
) -> i32 {
	let Ok(path) = (unsafe { str_from_raw(path_ptr, path_len) }) else {
		return -1;
	};
	let redirector = Wow64FsRedirector::default();
	let mut state = Wow64FsState::new();
	if disabled != 0 {
		state.disable_redirection();
	}
	let out = redirector.redirect_path(path, &state);
	set_result(out.into_bytes())
}

/// Redirects a Windows registry path using `Wow64RegRedirector::default()`.
/// Honors `KEY_WOW64_64KEY` (0x0100) and `KEY_WOW64_32KEY` (0x0200) in `sam_desired`.
/// Writes the UTF-8 redirected path to the shared result buffer and returns its byte length or `-1`.
///
/// # Safety
/// `path_ptr` must be valid for `path_len` readable bytes when `path_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_wow64_redirect_reg_path(
	path_ptr: *const u8,
	path_len: usize,
	is_wow64: u32,
	sam_desired: u32,
) -> i32 {
	let Ok(path) = (unsafe { str_from_raw(path_ptr, path_len) }) else {
		return -1;
	};
	let redirector = Wow64RegRedirector::default();
	let out = redirector.redirect_path(path, is_wow64 != 0, sam_desired);
	set_result(out.into_bytes())
}

// ---------------------------------------------------------------------------
// SCM Parallel Boot Planner export (vibe_win::services)
// ---------------------------------------------------------------------------

/// Computes the parallel boot wave schedule for the default Windows core service catalog
/// (`ServiceControlManager::with_default_catalog().plan_boot_waves()`).
/// Writes JSON `{waves, cycleWarnings, skippedDisabled, missingDependencies}` to the shared
/// result buffer and returns its byte length.
#[unsafe(no_mangle)]
pub extern "C" fn hot_scm_plan_boot_waves() -> i32 {
	let scm = ServiceControlManager::with_default_catalog();
	let plan = scm.plan_boot_waves();

	let mut json = String::with_capacity(1024);
	json.push_str("{\"waves\":[");
	for (i, wave) in plan.waves.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		json.push('[');
		for (j, svc) in wave.iter().enumerate() {
			if j > 0 {
				json.push(',');
			}
			push_json_str(&mut json, svc);
		}
		json.push(']');
	}
	json.push_str("],\"cycleWarnings\":[");
	for (i, cyc) in plan.cycle_warnings.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		json.push('[');
		for (j, svc) in cyc.iter().enumerate() {
			if j > 0 {
				json.push(',');
			}
			push_json_str(&mut json, svc);
		}
		json.push(']');
	}
	json.push_str("],\"skippedDisabled\":[");
	for (i, svc) in plan.skipped_disabled.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		push_json_str(&mut json, svc);
	}
	json.push_str("],\"missingDependencies\":[");
	for (i, (svc, dep)) in plan.missing_dependencies.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		json.push('[');
		push_json_str(&mut json, svc);
		json.push(',');
		push_json_str(&mut json, dep);
		json.push(']');
	}
	json.push_str("]}");
	set_result(json.into_bytes())
}

// ---------------------------------------------------------------------------
// Boot Pipeline export (vibe_win::logon::boot_pipeline)
// ---------------------------------------------------------------------------

/// Runs `VibeBootPipeline` for the given Windows `era_code` (`0..=12`:
/// 0=Win31, 1=Win95, 2=Win98, 3=WinMe, 4=WinNt4, 5=Win2k, 6=WinXp, 7=WinVista,
/// 8=Win7, 9=Win81, 10=Win10, 11=Win11, 12=ReactOs).
/// Writes the structured JSON `BootReport` to the shared result buffer and returns its byte
/// length (`>= 0`) or `-1` on invalid era / boot error.
#[unsafe(no_mangle)]
pub extern "C" fn hot_boot_pipeline_run(era_code: u32) -> i32 {
	use std::fmt::Write;
	let Some(era) = parse_logon_era(era_code) else {
		return -1;
	};
	let mut pipeline = VibeBootPipeline::new(BootConfig::for_era(era));
	let Ok(report) = pipeline.run_full_boot() else {
		return -1;
	};

	let mut json = String::with_capacity(4096);
	json.push_str("{\"era\":");
	push_json_str(&mut json, report.era.display_name());
	let _ = write!(json, ",\"eraCode\":{era_code},\"computerName\":");
	push_json_str(&mut json, &report.computer_name);
	json.push_str(",\"bootloader\":");
	push_json_str(&mut json, &report.bootloader);
	let _ = write!(
		json,
		",\"zeroGuestBytecode\":{},\"shellExecutable\":",
		if report.zero_guest_bytecode { "true" } else { "false" }
	);
	push_json_str(&mut json, &report.shell_executable);
	let _ = write!(
		json,
		",\"shellPid\":{},\"dwmActive\":{},\"taskbarLive\":{},\"totalBootUs\":{},\"languageIndicator\":",
		report.shell_pid,
		if report.dwm_active { "true" } else { "false" },
		if report.taskbar_live { "true" } else { "false" },
		report.total_boot_us
	);
	push_json_str(&mut json, &report.language_bar.indicator_code);

	// displayMode
	let dm = &report.active_display_mode;
	let _ = write!(
		json,
		",\"displayMode\":{{\"width\":{},\"height\":{},\"bpp\":{},\"refreshHz\":{},\"driver\":",
		dm.width, dm.height, dm.bpp, dm.refresh_hz
	);
	push_json_str(&mut json, &dm.driver);
	json.push('}');

	// mountedVolumes
	json.push_str(",\"mountedVolumes\":[");
	for (i, vol) in report.mounted_volumes.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		json.push_str("{\"driveLetter\":");
		let mut dl = [0u8; 4];
		push_json_str(&mut json, vol.drive_letter.encode_utf8(&mut dl));
		json.push_str(",\"label\":");
		push_json_str(&mut json, &vol.label);
		json.push_str(",\"filesystem\":");
		push_json_str(&mut json, &vol.filesystem);
		let _ = write!(
			json,
			",\"totalMb\":{},\"freeMb\":{},\"isSystem\":{}}}",
			vol.total_mb,
			vol.free_mb,
			if vol.is_system { "true" } else { "false" }
		);
	}
	json.push(']');

	// serviceWaves
	json.push_str(",\"serviceWaves\":[");
	for (i, w) in report.service_waves.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		let _ = write!(json, "{{\"wave\":{},\"svchostGroups\":[", w.wave);
		for (j, g) in w.svchost_groups.iter().enumerate() {
			if j > 0 {
				json.push(',');
			}
			push_json_str(&mut json, g);
		}
		json.push_str("],\"services\":[");
		for (j, s) in w.services.iter().enumerate() {
			if j > 0 {
				json.push(',');
			}
			push_json_str(&mut json, s);
		}
		json.push_str("]}");
	}
	json.push(']');

	// phases
	json.push_str(",\"phases\":[");
	for (i, p) in report.phases.iter().enumerate() {
		if i > 0 {
			json.push(',');
		}
		let status = match p.status {
			PhaseStatus::Completed => "Completed",
			PhaseStatus::Skipped => "Skipped",
			PhaseStatus::Failed => "Failed",
		};
		json.push_str("{\"title\":");
		push_json_str(&mut json, p.title);
		json.push_str(",\"status\":");
		push_json_str(&mut json, status);
		let _ = write!(json, ",\"elapsedUs\":{},\"steps\":[", p.elapsed_us);
		for (j, st) in p.steps.iter().enumerate() {
			if j > 0 {
				json.push(',');
			}
			json.push_str("{\"component\":");
			push_json_str(&mut json, &st.component);
			json.push_str(",\"detail\":");
			push_json_str(&mut json, &st.detail);
			let _ = write!(json, ",\"elapsedUs\":{}}}", st.elapsed_us);
		}
		json.push_str("]}");
	}
	json.push_str("]}");

	set_result(json.into_bytes())
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::{hot_result_len, hot_result_ptr};

	unsafe fn read_result_bytes(len: i32) -> Vec<u8> {
		assert!(len >= 0);
		assert_eq!(hot_result_len(), len as usize);
		if len == 0 {
			return Vec::new();
		}
		unsafe { std::slice::from_raw_parts(hot_result_ptr(), len as usize).to_vec() }
	}

	#[test]
	fn crypto_sha256_hmac_aes_dpapi_roundtrip() {
		// SHA-256("abc")
		let msg = b"abc";
		let n = unsafe { hot_crypto_sha256(msg.as_ptr(), msg.len()) };
		assert_eq!(n, 32);
		let digest = unsafe { read_result_bytes(n) };
		assert_eq!(
			digest,
			[
				0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d,
				0xae, 0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10,
				0xff, 0x61, 0xf2, 0x00, 0x15, 0xad
			]
		);

		// HMAC-SHA256
		let key = b"super-secret-key";
		let n = unsafe { hot_crypto_hmac_sha256(key.as_ptr(), key.len(), msg.as_ptr(), msg.len()) };
		assert_eq!(n, 32);
		let mac = unsafe { read_result_bytes(n) };
		assert_eq!(mac.as_slice(), &hmac_sha256(key, msg));

		// AES-256-CBC roundtrip
		let aes_key = [0x42u8; 32];
		let iv = [0x11u8; 16];
		let pt = b"vibeOS NT executive crypto payload!";
		let ct_len = unsafe {
			hot_crypto_aes256_cbc_encrypt(
				aes_key.as_ptr(),
				aes_key.len(),
				iv.as_ptr(),
				iv.len(),
				pt.as_ptr(),
				pt.len(),
			)
		};
		assert!(ct_len > 0 && ct_len % 16 == 0);
		let ct = unsafe { read_result_bytes(ct_len) };

		let pt_len = unsafe {
			hot_crypto_aes256_cbc_decrypt(
				aes_key.as_ptr(),
				aes_key.len(),
				iv.as_ptr(),
				iv.len(),
				ct.as_ptr(),
				ct.len(),
			)
		};
		assert_eq!(pt_len as usize, pt.len());
		let dec = unsafe { read_result_bytes(pt_len) };
		assert_eq!(dec, pt);

		// DPAPI protect/unprotect roundtrip
		let desc = "vibeOS Credential";
		let ent = b"extra-entropy";
		let blob_len = unsafe {
			hot_crypto_dpapi_protect(
				pt.as_ptr(),
				pt.len(),
				desc.as_ptr(),
				desc.len(),
				ent.as_ptr(),
				ent.len(),
				0x04,
			)
		};
		assert!(blob_len > 32);
		let blob = unsafe { read_result_bytes(blob_len) };

		let unp_len = unsafe {
			hot_crypto_dpapi_unprotect(blob.as_ptr(), blob.len(), ent.as_ptr(), ent.len(), 0)
		};
		assert!(unp_len >= 12);
		let rec = unsafe { read_result_bytes(unp_len) };
		let out_flags = u32::from_le_bytes(rec[0..4].try_into().unwrap());
		let out_desc_len = u32::from_le_bytes(rec[4..8].try_into().unwrap()) as usize;
		let out_desc = std::str::from_utf8(&rec[8..8 + out_desc_len]).unwrap();
		let data_off = 8 + out_desc_len;
		let out_data_len = u32::from_le_bytes(rec[data_off..data_off + 4].try_into().unwrap()) as usize;
		let out_data = &rec[data_off + 4..data_off + 4 + out_data_len];
		assert_eq!(out_flags, 0x04);
		assert_eq!(out_desc, desc);
		assert_eq!(out_data, pt);
	}

	#[test]
	fn search_indexer_upsert_and_query() {
		let handle = hot_search_create(1);
		assert!(!handle.is_null());

		let id = "app:quake3";
		let title = "Quake III Arena";
		let subtitle = "3D Shooter";
		let kw = "fps,arena,opengl";
		let target = r"C:\Games\Quake3\quake3.exe";
		let count = unsafe {
			hot_search_upsert(
				handle,
				id.as_ptr(),
				id.len(),
				title.as_ptr(),
				title.len(),
				subtitle.as_ptr(),
				subtitle.len(),
				kw.as_ptr(),
				kw.len(),
				0,
				target.as_ptr(),
				target.len(),
				5,
				1000,
			)
		};
		assert!(count >= 12);

		let q = "quake";
		let len = unsafe { hot_search_query(handle, q.as_ptr(), q.len(), 5, 0, 2000) };
		assert!(len > 2);
		let json = String::from_utf8(unsafe { read_result_bytes(len) }).unwrap();
		assert!(json.contains("\"id\":\"app:quake3\""));
		assert!(json.contains("\"title\":\"Quake III Arena\""));

		unsafe { hot_search_destroy(handle) };
	}

	#[test]
	fn wmi_wow64_scm_and_boot_pipeline() {
		// WMI query
		let wql = "SELECT Caption, BuildNumber FROM Win32_OperatingSystem";
		let n = unsafe { hot_wmi_exec_query(std::ptr::null(), 0, wql.as_ptr(), wql.len()) };
		assert!(n > 2);
		let json = String::from_utf8(unsafe { read_result_bytes(n) }).unwrap();
		assert!(json.contains("Win32_OperatingSystem"));
		assert!(json.contains("BuildNumber"));

		// WOW64 FS & Reg
		let fs_in = r"C:\Windows\System32\kernel32.dll";
		let n = unsafe { hot_wow64_redirect_fs_path(fs_in.as_ptr(), fs_in.len(), 0) };
		let fs_out = String::from_utf8(unsafe { read_result_bytes(n) }).unwrap();
		assert_eq!(fs_out, r"C:\Windows\SysWOW64\kernel32.dll");

		let reg_in = r"HKLM\SOFTWARE\Vendor\App";
		let n = unsafe { hot_wow64_redirect_reg_path(reg_in.as_ptr(), reg_in.len(), 1, 0) };
		let reg_out = String::from_utf8(unsafe { read_result_bytes(n) }).unwrap();
		assert_eq!(reg_out, r"HKLM\SOFTWARE\Wow6432Node\Vendor\App");

		// SCM parallel boot waves
		let n = hot_scm_plan_boot_waves();
		assert!(n > 20);
		let scm_json = String::from_utf8(unsafe { read_result_bytes(n) }).unwrap();
		assert!(scm_json.contains("\"waves\":["));
		assert!(scm_json.contains("RpcSs"));

		// Boot pipeline for Win10 (code 10)
		let n = hot_boot_pipeline_run(10);
		assert!(n > 100);
		let boot_json = String::from_utf8(unsafe { read_result_bytes(n) }).unwrap();
		assert!(boot_json.contains("\"era\":\"Windows 10\""));
		assert!(boot_json.contains("\"taskbarLive\":true"));
		assert_eq!(hot_boot_pipeline_run(999), -1);
	}
}
