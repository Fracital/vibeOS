//! NT Object Manager: hierarchical object namespace (`\??`, `\Device`,
//! `\BaseNamedObjects`, `\Sessions\0..1`, `\Windows`, `\RPC Control`),
//! reference-counted per-process handle tables, and 16-hop symbolic link resolution.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::status::*;

pub const MAX_SYMLINK_DEPTH: usize = 16;

pub const OBJ_INHERIT: u32 = 0x0000_0002;
pub const OBJ_PERMANENT: u32 = 0x0000_0010;
pub const OBJ_EXCLUSIVE: u32 = 0x0000_0020;
pub const OBJ_CASE_INSENSITIVE: u32 = 0x0000_0040;
pub const OBJ_OPENIF: u32 = 0x0000_0080;
pub const OBJ_KERNEL_HANDLE: u32 = 0x0000_0200;

pub const DUPLICATE_CLOSE_SOURCE: u32 = 0x0000_0001;
pub const DUPLICATE_SAME_ACCESS: u32 = 0x0000_0002;
pub const DUPLICATE_SAME_ATTRIBUTES: u32 = 0x0000_0004;

pub type ObjectId = u64;
pub type NtHandle = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NtObjectType {
	Directory,
	SymbolicLink,
	Event,
	Mutant,
	Semaphore,
	Section,
	Port,
	Process,
	Thread,
	Token,
	Job,
	Desktop,
	WindowStation,
	Device,
	File,
	Key,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcPortBody {
	pub is_server: bool,
	pub port_name: String,
	pub server_port_id: u64,
	pub connection_id: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NtObjectBody {
	Directory(BTreeMap<String, ObjectId>),
	SymbolicLink(String),
	Event { manual_reset: bool, signaled: bool },
	Mutant { owner_tid: u32, count: u32 },
	Semaphore { count: i32, max_count: i32 },
	Port(AlpcPortBody),
	Generic(Vec<u8>),
}

#[derive(Debug, Clone)]
pub struct NtObjectHeader {
	pub id: ObjectId,
	pub obj_type: NtObjectType,
	pub name: String,
	pub full_path: Option<String>,
	pub parent_id: Option<ObjectId>,
	pub permanent: bool,
	pub attributes: u32,
	pub pointer_count: usize,
	pub handle_count: usize,
	pub body: NtObjectBody,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NtProcessHandleEntry {
	pub handle: NtHandle,
	pub pid: u32,
	pub object_id: ObjectId,
	pub access_mask: u32,
	pub inherit: bool,
	pub protect_from_close: bool,
}

#[derive(Debug, Default)]
pub struct NtProcessHandleTable {
	pub pid: u32,
	next_handle: NtHandle,
	entries: BTreeMap<NtHandle, NtProcessHandleEntry>,
}

impl NtProcessHandleTable {
	pub fn new(pid: u32) -> Self {
		Self {
			pid,
			next_handle: 0x4,
			entries: BTreeMap::new(),
		}
	}

	pub fn allocate(
		&mut self,
		object_id: ObjectId,
		access_mask: u32,
		inherit: bool,
		protect_from_close: bool,
	) -> NtHandle {
		let handle = self.next_handle;
		self.next_handle = self.next_handle.wrapping_add(4);
		self.entries.insert(
			handle,
			NtProcessHandleEntry {
				handle,
				pid: self.pid,
				object_id,
				access_mask,
				inherit,
				protect_from_close,
			},
		);
		handle
	}

	pub fn get(&self, handle: NtHandle) -> Option<&NtProcessHandleEntry> {
		self.entries.get(&handle)
	}

	pub fn get_mut(&mut self, handle: NtHandle) -> Option<&mut NtProcessHandleEntry> {
		self.entries.get_mut(&handle)
	}

	pub fn remove(&mut self, handle: NtHandle) -> Option<NtProcessHandleEntry> {
		self.entries.remove(&handle)
	}

	pub fn len(&self) -> usize {
		self.entries.len()
	}

	pub fn is_empty(&self) -> bool {
		self.entries.is_empty()
	}

	pub fn handles(&self) -> Vec<NtHandle> {
		self.entries.keys().copied().collect()
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtResolveResult {
	pub status: u32,
	pub object_id: Option<ObjectId>,
	pub resolved_path: String,
	pub remaining_path: String,
	pub symlinks_followed: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NtObjectOpResult {
	pub status: u32,
	pub handle: NtHandle,
	pub object_id: Option<ObjectId>,
	pub already_existed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtObjectQueryInfo {
	pub id: ObjectId,
	pub obj_type: NtObjectType,
	pub name: String,
	pub full_path: Option<String>,
	pub handle_count: usize,
	pub pointer_count: usize,
	pub permanent: bool,
	pub attributes: u32,
	pub access_mask: u32,
	pub target: Option<String>,
	pub child_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtDirectoryEntry {
	pub name: String,
	pub obj_type: NtObjectType,
	pub full_path: String,
	pub target: Option<String>,
}

/// Normalizes an NT object path to canonical backslash form with a leading `\`.
pub fn normalize_nt_path(raw: &str) -> String {
	let mut parts: Vec<&str> = Vec::new();
	for seg in raw.trim().split(['\\', '/']) {
		if seg.is_empty() || seg == "." {
			continue;
		}
		if seg == ".." {
			parts.pop();
		} else {
			parts.push(seg);
		}
	}
	if parts.is_empty() {
		return "\\".to_string();
	}
	let mut out = String::new();
	for part in parts {
		out.push('\\');
		out.push_str(part);
	}
	out
}

fn split_parent_leaf(norm_path: &str) -> Option<(String, String)> {
	if norm_path == "\\" || !norm_path.starts_with('\\') {
		return None;
	}
	let trimmed = &norm_path[1..];
	match trimmed.rfind('\\') {
		Some(idx) => {
			let parent = if idx == 0 {
				"\\".to_string()
			} else {
				let mut p = String::with_capacity(idx + 1);
				p.push('\\');
				p.push_str(&trimmed[..idx]);
				p
			};
			let leaf = trimmed[idx + 1..].to_string();
			Some((parent, leaf))
		}
		None => Some(("\\".to_string(), trimmed.to_string())),
	}
}

pub struct NtObjectManager {
	next_object_id: ObjectId,
	root_id: ObjectId,
	objects: BTreeMap<ObjectId, NtObjectHeader>,
	process_tables: BTreeMap<u32, NtProcessHandleTable>,
}

impl Default for NtObjectManager {
	fn default() -> Self {
		Self::new()
	}
}

impl NtObjectManager {
	pub fn new() -> Self {
		let mut om = Self {
			next_object_id: 2,
			root_id: 1,
			objects: BTreeMap::new(),
			process_tables: BTreeMap::new(),
		};
		om.objects.insert(
			1,
			NtObjectHeader {
				id: 1,
				obj_type: NtObjectType::Directory,
				name: "\\".to_string(),
				full_path: Some("\\".to_string()),
				parent_id: None,
				permanent: true,
				attributes: OBJ_PERMANENT | OBJ_CASE_INSENSITIVE,
				pointer_count: 1,
				handle_count: 0,
				body: NtObjectBody::Directory(BTreeMap::new()),
			},
		);
		om.seed_standard_namespace();
		om
	}

	fn seed_standard_namespace(&mut self) {
		let dirs = [
			"\\GLOBAL??",
			"\\??",
			"\\Device",
			"\\BaseNamedObjects",
			"\\Sessions",
			"\\Sessions\\0",
			"\\Sessions\\0\\BaseNamedObjects",
			"\\Sessions\\1",
			"\\Sessions\\1\\BaseNamedObjects",
			"\\Windows",
			"\\RPC Control",
			"\\KernelObjects",
			"\\ObjectTypes",
			"\\Driver",
			"\\FileSystem",
			"\\KnownDlls",
			"\\Registry",
		];
		for dir in dirs {
			let res = self.create_directory(dir, 0, true, OBJ_PERMANENT | OBJ_CASE_INSENSITIVE);
			if res.status == STATUS_SUCCESS && res.handle != 0 {
				let _ = self.close_handle(0, res.handle);
			}
		}
		// Standard default system volume and C: drive symlink.
		let dev = self.create_object(
			NtObjectType::Device,
			Some("\\Device\\HarddiskVolume1"),
			NtObjectBody::Generic(Vec::new()),
			0,
			0,
			OBJ_PERMANENT | OBJ_CASE_INSENSITIVE,
			true,
			false,
		);
		if dev.status == STATUS_SUCCESS && dev.handle != 0 {
			let _ = self.close_handle(0, dev.handle);
		}
		let _ = self.register_drive_letter('C', "\\Device\\HarddiskVolume1");
	}

	pub fn register_drive_letter(&mut self, letter: char, device_path: &str) -> u32 {
		let upper = letter.to_ascii_uppercase();
		let mut link_path = String::from("\\??\\");
		link_path.push(upper);
		link_path.push(':');
		let res = self.create_symbolic_link(&link_path, device_path, 0, true, true);
		if res.handle != 0 {
			let _ = self.close_handle(0, res.handle);
		}
		res.status
	}

	fn ensure_process_table(&mut self, pid: u32) -> &mut NtProcessHandleTable {
		self.process_tables
			.entry(pid)
			.or_insert_with(|| NtProcessHandleTable::new(pid))
	}

	pub fn get_object(&self, id: ObjectId) -> Option<&NtObjectHeader> {
		self.objects.get(&id)
	}

	pub fn get_object_mut(&mut self, id: ObjectId) -> Option<&mut NtObjectHeader> {
		self.objects.get_mut(&id)
	}

	pub fn resolve_handle(&self, pid: u32, handle: NtHandle) -> Option<&NtObjectHeader> {
		let entry = self.process_tables.get(&pid)?.get(handle)?;
		self.objects.get(&entry.object_id)
	}

	pub fn resolve_handle_id(&self, pid: u32, handle: NtHandle) -> Option<ObjectId> {
		Some(self.process_tables.get(&pid)?.get(handle)?.object_id)
	}

	/// Resolves an NT namespace path, following up to `max_depth` (default `MAX_SYMLINK_DEPTH` = 16)
	/// symbolic links. When a non-directory object (such as a `\Device\*` volume) is reached with
	/// trailing segments, returns that object with `remaining_path` populated.
	pub fn resolve_path(
		&self,
		raw_path: &str,
		follow_final_symlink: bool,
		max_depth: usize,
	) -> NtResolveResult {
		let mut current_path = normalize_nt_path(raw_path);
		if current_path == "\\" {
			return NtResolveResult {
				status: STATUS_SUCCESS,
				object_id: Some(self.root_id),
				resolved_path: "\\".to_string(),
				remaining_path: String::new(),
				symlinks_followed: 0,
			};
		}

		let mut symlinks_followed = 0usize;

		loop {
			let segments: Vec<&str> = current_path[1..]
				.split('\\')
				.filter(|s| !s.is_empty())
				.collect();

			let mut cur_id = self.root_id;
			let mut traversed = String::new();
			let mut restarted = false;

			for (idx, seg) in segments.iter().enumerate() {
				let is_last = idx + 1 == segments.len();
				let Some(cur_obj) = self.objects.get(&cur_id) else {
					return NtResolveResult {
						status: STATUS_OBJECT_PATH_NOT_FOUND,
						object_id: None,
						resolved_path: current_path,
						remaining_path: String::new(),
						symlinks_followed,
					};
				};

				let NtObjectBody::Directory(children) = &cur_obj.body else {
					// Reached a non-directory object (e.g. \Device\HarddiskVolume1) with trailing path.
					let mut rem = String::new();
					for r in &segments[idx..] {
						rem.push('\\');
						rem.push_str(r);
					}
					return NtResolveResult {
						status: STATUS_SUCCESS,
						object_id: Some(cur_id),
						resolved_path: if traversed.is_empty() { "\\".to_string() } else { traversed },
						remaining_path: rem,
						symlinks_followed,
					};
				};

				let key = seg.to_ascii_lowercase();
				let Some(&child_id) = children.get(&key) else {
					let status = if is_last {
						STATUS_OBJECT_NAME_NOT_FOUND
					} else {
						STATUS_OBJECT_PATH_NOT_FOUND
					};
					return NtResolveResult {
						status,
						object_id: None,
						resolved_path: current_path,
						remaining_path: String::new(),
						symlinks_followed,
					};
				};

				let Some(child) = self.objects.get(&child_id) else {
					return NtResolveResult {
						status: STATUS_OBJECT_NAME_NOT_FOUND,
						object_id: None,
						resolved_path: current_path,
						remaining_path: String::new(),
						symlinks_followed,
					};
				};

				if let NtObjectBody::SymbolicLink(target) = &child.body
					&& (!is_last || follow_final_symlink)
				{
					symlinks_followed += 1;
					if symlinks_followed > max_depth {
						return NtResolveResult {
							status: STATUS_TOO_MANY_LINKS,
							object_id: None,
							resolved_path: current_path,
							remaining_path: String::new(),
							symlinks_followed,
						};
					}
					let mut rebuilt = normalize_nt_path(target);
					if !is_last {
						for r in &segments[idx + 1..] {
							if !rebuilt.ends_with('\\') {
								rebuilt.push('\\');
							}
							rebuilt.push_str(r);
						}
					}
					current_path = normalize_nt_path(&rebuilt);
					restarted = true;
					break;
				}

				traversed.push('\\');
				traversed.push_str(&child.name);
				cur_id = child_id;
			}

			if !restarted {
				return NtResolveResult {
					status: STATUS_SUCCESS,
					object_id: Some(cur_id),
					resolved_path: if traversed.is_empty() { "\\".to_string() } else { traversed },
					remaining_path: String::new(),
					symlinks_followed,
				};
			}
		}
	}

	pub fn create_directory(
		&mut self,
		path: &str,
		pid: u32,
		permanent: bool,
		attributes: u32,
	) -> NtObjectOpResult {
		self.create_object(
			NtObjectType::Directory,
			Some(path),
			NtObjectBody::Directory(BTreeMap::new()),
			pid,
			0x000f_000f,
			attributes,
			permanent,
			true,
		)
	}

	pub fn create_symbolic_link(
		&mut self,
		path: &str,
		target: &str,
		pid: u32,
		permanent: bool,
		open_if_exists: bool,
	) -> NtObjectOpResult {
		let norm_target = normalize_nt_path(target);
		self.create_object(
			NtObjectType::SymbolicLink,
			Some(path),
			NtObjectBody::SymbolicLink(norm_target),
			pid,
			0x000f_0001,
			OBJ_CASE_INSENSITIVE | if permanent { OBJ_PERMANENT } else { 0 },
			permanent,
			open_if_exists,
		)
	}

	#[allow(clippy::too_many_arguments)]
	pub fn create_object(
		&mut self,
		obj_type: NtObjectType,
		path: Option<&str>,
		body: NtObjectBody,
		pid: u32,
		access_mask: u32,
		attributes: u32,
		permanent: bool,
		open_if_exists: bool,
	) -> NtObjectOpResult {
		let permanent = permanent || (attributes & OBJ_PERMANENT != 0);
		let open_if = open_if_exists || (attributes & OBJ_OPENIF != 0);
		let inherit = (attributes & OBJ_INHERIT) != 0;

		let (parent_id, name, full_path) = if let Some(raw) = path {
			let norm = normalize_nt_path(raw);
			let Some((parent_path, leaf)) = split_parent_leaf(&norm) else {
				return NtObjectOpResult {
					status: STATUS_OBJECT_NAME_INVALID,
					handle: 0,
					object_id: None,
					already_existed: false,
				};
			};
			let parent_res = self.resolve_path(&parent_path, true, MAX_SYMLINK_DEPTH);
			if parent_res.status != STATUS_SUCCESS || !parent_res.remaining_path.is_empty() {
				return NtObjectOpResult {
					status: if parent_res.status == STATUS_SUCCESS {
						STATUS_OBJECT_PATH_NOT_FOUND
					} else {
						parent_res.status
					},
					handle: 0,
					object_id: None,
					already_existed: false,
				};
			}
			let pid_obj = parent_res.object_id.unwrap();
			let existing_id = match self.objects.get(&pid_obj) {
				Some(NtObjectHeader {
					body: NtObjectBody::Directory(children),
					..
				}) => children.get(&leaf.to_ascii_lowercase()).copied(),
				_ => {
					return NtObjectOpResult {
						status: STATUS_OBJECT_PATH_NOT_FOUND,
						handle: 0,
						object_id: None,
						already_existed: false,
					};
				}
			};
			if let Some(eid) = existing_id {
				if !open_if {
					return NtObjectOpResult {
						status: STATUS_OBJECT_NAME_COLLISION,
						handle: 0,
						object_id: None,
						already_existed: true,
					};
				}
				if self.objects.get(&eid).map(|o| o.obj_type) != Some(obj_type) {
					return NtObjectOpResult {
						status: STATUS_OBJECT_TYPE_MISMATCH,
						handle: 0,
						object_id: None,
						already_existed: true,
					};
				}
				let handle = self.allocate_handle_for_object(pid, eid, access_mask, inherit, false);
				return NtObjectOpResult {
					status: STATUS_OBJECT_NAME_EXISTS,
					handle,
					object_id: Some(eid),
					already_existed: true,
				};
			}
			let fp = if parent_res.resolved_path == "\\" {
				let mut s = String::from("\\");
				s.push_str(&leaf);
				s
			} else {
				let mut s = parent_res.resolved_path;
				s.push('\\');
				s.push_str(&leaf);
				s
			};
			(Some(pid_obj), leaf, Some(fp))
		} else {
			(None, String::new(), None)
		};

		let id = self.next_object_id;
		self.next_object_id += 1;

		let header = NtObjectHeader {
			id,
			obj_type,
			name: name.clone(),
			full_path,
			parent_id,
			permanent,
			attributes,
			pointer_count: if permanent { 1 } else { 0 },
			handle_count: 0,
			body,
		};
		self.objects.insert(id, header);

		if let Some(pid_obj) = parent_id
			&& let Some(parent) = self.objects.get_mut(&pid_obj)
			&& let NtObjectBody::Directory(children) = &mut parent.body
		{
			children.insert(name.to_ascii_lowercase(), id);
		}

		let handle = self.allocate_handle_for_object(pid, id, access_mask, inherit, false);
		NtObjectOpResult {
			status: STATUS_SUCCESS,
			handle,
			object_id: Some(id),
			already_existed: false,
		}
	}

	fn allocate_handle_for_object(
		&mut self,
		pid: u32,
		object_id: ObjectId,
		access_mask: u32,
		inherit: bool,
		protect_from_close: bool,
	) -> NtHandle {
		if let Some(obj) = self.objects.get_mut(&object_id) {
			obj.handle_count += 1;
			obj.pointer_count += 1;
		}
		self.ensure_process_table(pid)
			.allocate(object_id, access_mask, inherit, protect_from_close)
	}

	pub fn open_object(
		&mut self,
		path: &str,
		expected_type: Option<NtObjectType>,
		pid: u32,
		access_mask: u32,
		follow_final_symlink: bool,
	) -> NtObjectOpResult {
		let res = self.resolve_path(path, follow_final_symlink, MAX_SYMLINK_DEPTH);
		if res.status != STATUS_SUCCESS || !res.remaining_path.is_empty() {
			return NtObjectOpResult {
				status: if res.status == STATUS_SUCCESS {
					STATUS_OBJECT_NAME_NOT_FOUND
				} else {
					res.status
				},
				handle: 0,
				object_id: None,
				already_existed: false,
			};
		}
		let oid = res.object_id.unwrap();
		if let Some(want) = expected_type
			&& self.objects.get(&oid).map(|o| o.obj_type) != Some(want)
		{
			return NtObjectOpResult {
				status: STATUS_OBJECT_TYPE_MISMATCH,
				handle: 0,
				object_id: None,
				already_existed: false,
			};
		}
		let handle = self.allocate_handle_for_object(pid, oid, access_mask, false, false);
		NtObjectOpResult {
			status: STATUS_SUCCESS,
			handle,
			object_id: Some(oid),
			already_existed: true,
		}
	}

	pub fn set_handle_protect(&mut self, pid: u32, handle: NtHandle, protect: bool) -> u32 {
		let Some(entry) = self.process_tables.get_mut(&pid).and_then(|t| t.get_mut(handle)) else {
			return STATUS_INVALID_HANDLE;
		};
		entry.protect_from_close = protect;
		STATUS_SUCCESS
	}

	pub fn close_handle(&mut self, pid: u32, handle: NtHandle) -> u32 {
		let Some(table) = self.process_tables.get_mut(&pid) else {
			return STATUS_INVALID_HANDLE;
		};
		let Some(entry) = table.get(handle) else {
			return STATUS_INVALID_HANDLE;
		};
		if entry.protect_from_close {
			return STATUS_HANDLE_NOT_CLOSABLE;
		}
		let entry = table.remove(handle).unwrap();
		self.release_object_ref(entry.object_id, true);
		STATUS_SUCCESS
	}

	fn release_object_ref(&mut self, object_id: ObjectId, decrement_handle: bool) {
		let should_reap = if let Some(obj) = self.objects.get_mut(&object_id) {
			if decrement_handle && obj.handle_count > 0 {
				obj.handle_count -= 1;
			}
			if obj.pointer_count > 0 {
				obj.pointer_count -= 1;
			}
			!obj.permanent && obj.handle_count == 0 && obj.pointer_count == 0
		} else {
			false
		};

		if should_reap
			&& let Some(removed) = self.objects.remove(&object_id)
			&& let Some(parent_id) = removed.parent_id
			&& let Some(parent) = self.objects.get_mut(&parent_id)
			&& let NtObjectBody::Directory(children) = &mut parent.body
		{
			children.remove(&removed.name.to_ascii_lowercase());
		}
	}

	pub fn duplicate_handle(
		&mut self,
		src_pid: u32,
		src_handle: NtHandle,
		dst_pid: u32,
		desired_access: u32,
		flags: u32,
	) -> (u32, NtHandle) {
		let Some(src_entry) = self
			.process_tables
			.get(&src_pid)
			.and_then(|t| t.get(src_handle))
			.copied()
		else {
			return (STATUS_INVALID_HANDLE, 0);
		};

		let access = if (flags & DUPLICATE_SAME_ACCESS) != 0 {
			src_entry.access_mask
		} else {
			desired_access
		};
		let inherit = if (flags & DUPLICATE_SAME_ATTRIBUTES) != 0 {
			src_entry.inherit
		} else {
			false
		};

		let new_handle =
			self.allocate_handle_for_object(dst_pid, src_entry.object_id, access, inherit, false);

		if (flags & DUPLICATE_CLOSE_SOURCE) != 0 {
			let _ = self.close_handle(src_pid, src_handle);
		}
		(STATUS_SUCCESS, new_handle)
	}

	pub fn close_process_handles(&mut self, pid: u32) -> usize {
		let Some(table) = self.process_tables.remove(&pid) else {
			return 0;
		};
		let mut count = 0usize;
		for entry in table.entries.values() {
			self.release_object_ref(entry.object_id, true);
			count += 1;
		}
		count
	}

	pub fn query_object(&self, pid: u32, handle: NtHandle) -> Option<NtObjectQueryInfo> {
		let entry = self.process_tables.get(&pid)?.get(handle)?;
		let obj = self.objects.get(&entry.object_id)?;
		let (target, child_count) = match &obj.body {
			NtObjectBody::SymbolicLink(t) => (Some(t.clone()), None),
			NtObjectBody::Directory(c) => (None, Some(c.len())),
			_ => (None, None),
		};
		Some(NtObjectQueryInfo {
			id: obj.id,
			obj_type: obj.obj_type,
			name: obj.name.clone(),
			full_path: obj.full_path.clone(),
			handle_count: obj.handle_count,
			pointer_count: obj.pointer_count,
			permanent: obj.permanent,
			attributes: obj.attributes,
			access_mask: entry.access_mask,
			target,
			child_count,
		})
	}

	pub fn query_directory_object(&self, path: &str) -> Result<Vec<NtDirectoryEntry>, u32> {
		let res = self.resolve_path(path, true, MAX_SYMLINK_DEPTH);
		if res.status != STATUS_SUCCESS {
			return Err(res.status);
		}
		let oid = res.object_id.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		let obj = self.objects.get(&oid).ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		let NtObjectBody::Directory(children) = &obj.body else {
			return Err(STATUS_OBJECT_TYPE_MISMATCH);
		};
		let mut out = Vec::with_capacity(children.len());
		for &cid in children.values() {
			if let Some(child) = self.objects.get(&cid) {
				let target = match &child.body {
					NtObjectBody::SymbolicLink(t) => Some(t.clone()),
					_ => None,
				};
				out.push(NtDirectoryEntry {
					name: child.name.clone(),
					obj_type: child.obj_type,
					full_path: child.full_path.clone().unwrap_or_default(),
					target,
				});
			}
		}
		Ok(out)
	}

	pub fn query_symbolic_link(&self, path: &str) -> Result<String, u32> {
		let res = self.resolve_path(path, false, MAX_SYMLINK_DEPTH);
		if res.status != STATUS_SUCCESS {
			return Err(res.status);
		}
		let oid = res.object_id.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		let obj = self.objects.get(&oid).ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		match &obj.body {
			NtObjectBody::SymbolicLink(target) => Ok(target.clone()),
			_ => Err(STATUS_OBJECT_TYPE_MISMATCH),
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::format;

	#[test]
	fn standard_namespace_directories_exist() {
		let om = NtObjectManager::new();
		for dir in [
			"\\",
			"\\??",
			"\\Device",
			"\\BaseNamedObjects",
			"\\Sessions\\0",
			"\\Sessions\\0\\BaseNamedObjects",
			"\\Sessions\\1",
			"\\Sessions\\1\\BaseNamedObjects",
			"\\Windows",
			"\\RPC Control",
		] {
			let res = om.resolve_path(dir, true, MAX_SYMLINK_DEPTH);
			assert_eq!(res.status, STATUS_SUCCESS, "missing {dir}");
			let obj = om.get_object(res.object_id.unwrap()).unwrap();
			assert_eq!(obj.obj_type, NtObjectType::Directory);
		}
	}

	#[test]
	fn refcounted_handles_duplicate_and_reap_non_permanent_objects() {
		let mut om = NtObjectManager::new();
		let created = om.create_object(
			NtObjectType::Event,
			Some("\\BaseNamedObjects\\MyTestEvent"),
			NtObjectBody::Event {
				manual_reset: true,
				signaled: false,
			},
			100,
			0x001f_0003,
			OBJ_CASE_INSENSITIVE,
			false,
			false,
		);
		assert_eq!(created.status, STATUS_SUCCESS);
		let h1 = created.handle;
		assert_eq!(om.query_object(100, h1).unwrap().handle_count, 1);

		// Duplicate to PID 200
		let (st, h2) = om.duplicate_handle(100, h1, 200, 0, DUPLICATE_SAME_ACCESS);
		assert_eq!(st, STATUS_SUCCESS);
		assert_eq!(om.query_object(200, h2).unwrap().handle_count, 2);

		// Closing h1 keeps object alive because PID 200 still holds h2
		assert_eq!(om.close_handle(100, h1), STATUS_SUCCESS);
		assert_eq!(om.resolve_path("\\BaseNamedObjects\\mytestevent", true, MAX_SYMLINK_DEPTH).status, STATUS_SUCCESS);

		// Protect h2 from close, verify STATUS_HANDLE_NOT_CLOSABLE, then unprotect and close
		assert_eq!(om.set_handle_protect(200, h2, true), STATUS_SUCCESS);
		assert_eq!(om.close_handle(200, h2), STATUS_HANDLE_NOT_CLOSABLE);
		assert_eq!(om.set_handle_protect(200, h2, false), STATUS_SUCCESS);
		assert_eq!(om.close_handle(200, h2), STATUS_SUCCESS);

		// Non-permanent object is now reaped
		assert_eq!(
			om.resolve_path("\\BaseNamedObjects\\MyTestEvent", true, MAX_SYMLINK_DEPTH).status,
			STATUS_OBJECT_NAME_NOT_FOUND
		);
	}

	#[test]
	fn symlink_chain_16_hops_ok_and_17_hops_fails() {
		let mut om = NtObjectManager::new();
		// Target object
		let target = om.create_object(
			NtObjectType::Event,
			Some("\\BaseNamedObjects\\TargetEvt"),
			NtObjectBody::Event {
				manual_reset: false,
				signaled: true,
			},
			4,
			0,
			OBJ_PERMANENT,
			true,
			false,
		);
		assert_eq!(target.status, STATUS_SUCCESS);

		// Build chain: Link1 -> Link2 -> ... -> Link16 -> TargetEvt (16 hops)
		for i in (1..=16).rev() {
			let link_path = format!("\\BaseNamedObjects\\Link{i}");
			let next_target = if i == 16 {
				"\\BaseNamedObjects\\TargetEvt".to_string()
			} else {
				format!("\\BaseNamedObjects\\Link{}", i + 1)
			};
			let r = om.create_symbolic_link(&link_path, &next_target, 4, true, false);
			assert_eq!(r.status, STATUS_SUCCESS);
		}
		let ok = om.resolve_path("\\BaseNamedObjects\\Link1", true, MAX_SYMLINK_DEPTH);
		assert_eq!(ok.status, STATUS_SUCCESS);
		assert_eq!(ok.symlinks_followed, 16);
		assert_eq!(ok.object_id, target.object_id);

		// Add Link0 -> Link1 (17 hops) -> STATUS_TOO_MANY_LINKS
		let r0 = om.create_symbolic_link("\\BaseNamedObjects\\Link0", "\\BaseNamedObjects\\Link1", 4, true, false);
		assert_eq!(r0.status, STATUS_SUCCESS);
		let too_many = om.resolve_path("\\BaseNamedObjects\\Link0", true, MAX_SYMLINK_DEPTH);
		assert_eq!(too_many.status, STATUS_TOO_MANY_LINKS);
	}

	#[test]
	fn drive_letter_symlink_preserves_remaining_path() {
		let om = NtObjectManager::new();
		let res = om.resolve_path("\\??\\C:\\Windows\\System32\\ntdll.dll", true, MAX_SYMLINK_DEPTH);
		assert_eq!(res.status, STATUS_SUCCESS);
		assert_eq!(res.resolved_path, "\\Device\\HarddiskVolume1");
		assert_eq!(res.remaining_path, "\\Windows\\System32\\ntdll.dll");
	}
}
