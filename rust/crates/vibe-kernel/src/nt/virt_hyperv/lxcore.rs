//! WSL1 Pico-Process & Linux x86-64 Syscall Translation Bridge (`lxcore.sys`).
//!
//! Implements:
//! - `LxInstance`: WSL1 kernel instance hosting Pico-processes, an in-memory virtual
//!   filesystem (VFS) with NT path translation (`/mnt/<drive>/...` -> `\??\<DRIVE>:\...`,
//!   Linux rootfs -> `\??\LxRoot\...`), and Linux `errno` -> Windows `NTSTATUS` mapping.
//! - `PicoProcess`: NT Pico-process state (PID/PPID/TGID, UID/GID, current working
//!   directory, file descriptor table, `brk` heap + `mmap` virtual memory arena,
//!   environment variables, pending/blocked signal masks, and exit status).
//! - Linux x86-64 syscall dispatcher supporting `SYS_READ` (0), `SYS_WRITE` (1),
//!   `SYS_OPEN` (2), `SYS_CLOSE` (3), `SYS_STAT` (4), `SYS_MMAP` (9), `SYS_BRK` (12),
//!   `SYS_GETPID` (39), `SYS_EXIT` (60), `SYS_UNAME` (63), `SYS_GETCWD` (79),
//!   `SYS_CHDIR` (80), `SYS_GETUID` (102), and `SYS_EXIT_GROUP` (231).

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::VirtHypervError;

// ---------------------------------------------------------------------------
// Linux x86-64 syscall numbers
// ---------------------------------------------------------------------------

pub const SYS_READ: u64 = 0;
pub const SYS_WRITE: u64 = 1;
pub const SYS_OPEN: u64 = 2;
pub const SYS_CLOSE: u64 = 3;
pub const SYS_STAT: u64 = 4;
pub const SYS_MMAP: u64 = 9;
pub const SYS_BRK: u64 = 12;
pub const SYS_GETPID: u64 = 39;
pub const SYS_EXIT: u64 = 60;
pub const SYS_UNAME: u64 = 63;
pub const SYS_GETCWD: u64 = 79;
pub const SYS_CHDIR: u64 = 80;
pub const SYS_GETUID: u64 = 102;
pub const SYS_EXIT_GROUP: u64 = 231;

// ---------------------------------------------------------------------------
// Linux errno constants
// ---------------------------------------------------------------------------

pub const EPERM: i64 = 1;
pub const ENOENT: i64 = 2;
pub const ESRCH: i64 = 3;
pub const EINTR: i64 = 4;
pub const EIO: i64 = 5;
pub const EBADF: i64 = 9;
pub const ENOMEM: i64 = 12;
pub const EACCES: i64 = 13;
pub const EFAULT: i64 = 14;
pub const EEXIST: i64 = 17;
pub const ENOTDIR: i64 = 20;
pub const EISDIR: i64 = 21;
pub const EINVAL: i64 = 22;
pub const EMFILE: i64 = 24;
pub const ERANGE: i64 = 34;
pub const ENOSYS: i64 = 38;

// ---------------------------------------------------------------------------
// Linux open / mmap / stat constants
// ---------------------------------------------------------------------------

pub const O_RDONLY: u32 = 0x0000;
pub const O_WRONLY: u32 = 0x0001;
pub const O_RDWR: u32 = 0x0002;
pub const O_ACCMODE: u32 = 0x0003;
pub const O_CREAT: u32 = 0x0040;
pub const O_EXCL: u32 = 0x0080;
pub const O_TRUNC: u32 = 0x0200;
pub const O_APPEND: u32 = 0x0400;

pub const PROT_NONE: u32 = 0x0;
pub const PROT_READ: u32 = 0x1;
pub const PROT_WRITE: u32 = 0x2;
pub const PROT_EXEC: u32 = 0x4;

pub const MAP_SHARED: u32 = 0x01;
pub const MAP_PRIVATE: u32 = 0x02;
pub const MAP_FIXED: u32 = 0x10;
pub const MAP_ANONYMOUS: u32 = 0x20;

pub const S_IFMT: u32 = 0o170000;
pub const S_IFDIR: u32 = 0o040000;
pub const S_IFCHR: u32 = 0o020000;
pub const S_IFREG: u32 = 0o100000;

pub const SIGKILL: u8 = 9;
pub const SIGTERM: u8 = 15;
pub const SIGSTOP: u8 = 19;

/// Size of Linux x86-64 `struct new_utsname` (6 fields x 65 bytes).
pub const LX_UTSNAME_BYTES: usize = 65 * 6;
/// Size of Linux x86-64 `struct stat`.
pub const LX_STAT_BYTES: usize = 144;
/// Default page size for Pico-process `brk` / `mmap`.
pub const LX_PAGE_SIZE: u64 = 4096;
/// Default initial `brk` base address.
pub const LX_DEFAULT_BRK_START: u64 = 0x0000_0000_0060_0000;
/// Default maximum `brk` address (64 MiB heap ceiling).
pub const LX_DEFAULT_BRK_LIMIT: u64 = 0x0000_0000_0460_0000;
/// Default `mmap` arena start address.
pub const LX_DEFAULT_MMAP_BASE: u64 = 0x0000_7F00_0000_0000;
/// Maximum open file descriptors per Pico-process.
pub const LX_MAX_FDS: i32 = 1024;

// Canonical NTSTATUS codes used by lxcore.sys responses.
const STATUS_SUCCESS: u32 = 0x0000_0000;
const STATUS_UNSUCCESSFUL: u32 = 0xC000_0001;
const STATUS_NOT_IMPLEMENTED: u32 = 0xC000_0002;
const STATUS_ACCESS_VIOLATION: u32 = 0xC000_0005;
const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
const STATUS_NO_MEMORY: u32 = 0xC000_0017;
const STATUS_ACCESS_DENIED: u32 = 0xC000_0022;
const STATUS_BUFFER_TOO_SMALL: u32 = 0xC000_0023;
const STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xC000_0034;
const STATUS_OBJECT_NAME_COLLISION: u32 = 0xC000_0035;
const STATUS_TOO_MANY_OPENED_FILES: u32 = 0xC000_011F;
const STATUS_NOT_A_DIRECTORY: u32 = 0xC000_0103;
const STATUS_FILE_IS_A_DIRECTORY: u32 = 0xC000_00BA;
const STATUS_IO_DEVICE_ERROR: u32 = 0xC000_0185;

/// Translates a positive Linux `errno` code into an NT-compatible `NTSTATUS`.
pub const fn linux_errno_to_ntstatus(errno: i64) -> u32 {
	match errno {
		0 => STATUS_SUCCESS,
		EPERM | EACCES => STATUS_ACCESS_DENIED,
		ENOENT | ESRCH => STATUS_OBJECT_NAME_NOT_FOUND,
		EIO => STATUS_IO_DEVICE_ERROR,
		EBADF => STATUS_INVALID_HANDLE,
		ENOMEM => STATUS_NO_MEMORY,
		EFAULT => STATUS_ACCESS_VIOLATION,
		EEXIST => STATUS_OBJECT_NAME_COLLISION,
		ENOTDIR => STATUS_NOT_A_DIRECTORY,
		EISDIR => STATUS_FILE_IS_A_DIRECTORY,
		EINVAL => STATUS_INVALID_PARAMETER,
		EMFILE => STATUS_TOO_MANY_OPENED_FILES,
		ERANGE => STATUS_BUFFER_TOO_SMALL,
		ENOSYS => STATUS_NOT_IMPLEMENTED,
		_ => STATUS_UNSUCCESSFUL,
	}
}

/// Converts a normalized Linux path into its NT Object Manager equivalent.
///
/// `/mnt/c/Windows/System32` -> `\??\C:\Windows\System32`
/// `/etc/hosts` -> `\??\LxRoot\etc\hosts`
pub fn nt_path_for_linux_path(linux_path: &str) -> String {
	let norm = normalize_linux_path("/", linux_path);
	let bytes = norm.as_bytes();
	if bytes.len() >= 6
		&& &bytes[0..5] == b"/mnt/"
		&& bytes[5].is_ascii_alphabetic()
		&& (bytes.len() == 6 || bytes[6] == b'/')
	{
		let drive = (bytes[5] as char).to_ascii_uppercase();
		let rest = if bytes.len() > 6 { &norm[7..] } else { "" };
		let mut out = String::from("\\??\\");
		out.push(drive);
		out.push_str(":\\");
		for ch in rest.chars() {
			if ch == '/' {
				out.push('\\');
			} else {
				out.push(ch);
			}
		}
		return out;
	}

	let mut out = String::from("\\??\\LxRoot");
	if norm == "/" {
		out.push('\\');
	} else {
		for ch in norm.chars() {
			if ch == '/' {
				out.push('\\');
			} else {
				out.push(ch);
			}
		}
	}
	out
}

/// Resolves and normalizes a Linux path relative to `cwd`.
pub fn normalize_linux_path(cwd: &str, path: &str) -> String {
	let mut parts: Vec<&str> = Vec::new();
	if !path.starts_with('/') {
		for seg in cwd.split('/') {
			if !seg.is_empty() && seg != "." {
				if seg == ".." {
					parts.pop();
				} else {
					parts.push(seg);
				}
			}
		}
	}
	for seg in path.split('/') {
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
		String::from("/")
	} else {
		let mut out = String::new();
		for part in parts {
			out.push('/');
			out.push_str(part);
		}
		out
	}
}

// ---------------------------------------------------------------------------
// Linux x86-64 ABI structures (`new_utsname`, `stat`)
// ---------------------------------------------------------------------------

/// Linux `struct new_utsname` (6 x 65-byte NUL-terminated fields).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LxUtsName {
	pub sysname: String,
	pub nodename: String,
	pub release: String,
	pub version: String,
	pub machine: String,
	pub domainname: String,
}

impl LxUtsName {
	/// Default WSL1 `lxcore.sys` kernel identification.
	pub fn default_wsl1(hostname: &str) -> Self {
		Self {
			sysname: String::from("Linux"),
			nodename: String::from(hostname),
			release: String::from("4.4.0-19041-Microsoft"),
			version: String::from("#488-Microsoft Mon Sep 01 13:43:00 PST 2020"),
			machine: String::from("x86_64"),
			domainname: String::from("(none)"),
		}
	}

	/// Encodes into the exact 390-byte Linux `struct new_utsname` layout.
	pub fn encode(&self) -> [u8; LX_UTSNAME_BYTES] {
		let mut buf = [0u8; LX_UTSNAME_BYTES];
		let fields = [
			self.sysname.as_bytes(),
			self.nodename.as_bytes(),
			self.release.as_bytes(),
			self.version.as_bytes(),
			self.machine.as_bytes(),
			self.domainname.as_bytes(),
		];
		for (idx, field) in fields.iter().enumerate() {
			let base = idx * 65;
			let n = field.len().min(64);
			buf[base..base + n].copy_from_slice(&field[..n]);
			buf[base + n] = 0;
		}
		buf
	}
}

/// Linux x86-64 `struct stat` (144 bytes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LxStat {
	pub st_dev: u64,
	pub st_ino: u64,
	pub st_nlink: u64,
	pub st_mode: u32,
	pub st_uid: u32,
	pub st_gid: u32,
	pub st_rdev: u64,
	pub st_size: i64,
	pub st_blksize: i64,
	pub st_blocks: i64,
	pub st_atime: i64,
	pub st_mtime: i64,
	pub st_ctime: i64,
}

impl LxStat {
	/// Encodes into the 144-byte Linux x86-64 `struct stat` wire layout.
	pub fn encode(&self) -> [u8; LX_STAT_BYTES] {
		let mut out = [0u8; LX_STAT_BYTES];
		out[0..8].copy_from_slice(&self.st_dev.to_le_bytes());
		out[8..16].copy_from_slice(&self.st_ino.to_le_bytes());
		out[16..24].copy_from_slice(&self.st_nlink.to_le_bytes());
		out[24..28].copy_from_slice(&self.st_mode.to_le_bytes());
		out[28..32].copy_from_slice(&self.st_uid.to_le_bytes());
		out[32..36].copy_from_slice(&self.st_gid.to_le_bytes());
		// 36..40: __pad0
		out[40..48].copy_from_slice(&self.st_rdev.to_le_bytes());
		out[48..56].copy_from_slice(&self.st_size.to_le_bytes());
		out[56..64].copy_from_slice(&self.st_blksize.to_le_bytes());
		out[64..72].copy_from_slice(&self.st_blocks.to_le_bytes());
		out[72..80].copy_from_slice(&self.st_atime.to_le_bytes());
		// 80..88: st_atime_nsec
		out[88..96].copy_from_slice(&self.st_mtime.to_le_bytes());
		// 96..104: st_mtime_nsec
		out[104..112].copy_from_slice(&self.st_ctime.to_le_bytes());
		// 112..120: st_ctime_nsec, 120..144: __unused
		out
	}
}

// ---------------------------------------------------------------------------
// Virtual VFS nodes & file descriptors
// ---------------------------------------------------------------------------

/// Node kind inside the WSL1 virtual filesystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LxVfsNodeKind {
	Directory,
	File(Vec<u8>),
}

/// Entry in the `LxInstance` virtual filesystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LxVfsNode {
	pub inode: u64,
	pub mode: u32,
	pub uid: u32,
	pub gid: u32,
	pub kind: LxVfsNodeKind,
}

impl LxVfsNode {
	pub fn to_stat(&self) -> LxStat {
		let size = match &self.kind {
			LxVfsNodeKind::Directory => 4096,
			LxVfsNodeKind::File(data) => data.len() as i64,
		};
		let blocks = (size + 511) / 512;
		LxStat {
			st_dev: 1,
			st_ino: self.inode,
			st_nlink: match &self.kind {
				LxVfsNodeKind::Directory => 2,
				LxVfsNodeKind::File(_) => 1,
			},
			st_mode: self.mode,
			st_uid: self.uid,
			st_gid: self.gid,
			st_rdev: 0,
			st_size: size,
			st_blksize: 4096,
			st_blocks: blocks,
			st_atime: 0,
			st_mtime: 0,
			st_ctime: 0,
		}
	}
}

/// Target of an open file descriptor inside a `PicoProcess`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LxFdTarget {
	Stdin,
	Stdout,
	Stderr,
	VfsFile { path: String },
}

/// Open file descriptor table entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LxFileDescriptor {
	pub target: LxFdTarget,
	pub flags: u32,
	pub offset: usize,
}

// ---------------------------------------------------------------------------
// PicoProcess & memory arena
// ---------------------------------------------------------------------------

/// Virtual memory mapping created via `SYS_MMAP`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LxMmapRegion {
	pub addr: u64,
	pub len: usize,
	pub prot: u32,
	pub flags: u32,
	pub fd: Option<i32>,
	pub offset: u64,
	pub data: Vec<u8>,
}

/// Execution state of a WSL1 Pico-process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PicoProcessState {
	Running,
	Exited(i32),
	TerminatedBySignal(u8),
}

/// WSL1 Pico-process managed by `lxcore.sys`.
#[derive(Debug, Clone)]
pub struct PicoProcess {
	pub pid: u32,
	pub ppid: u32,
	pub tgid: u32,
	pub uid: u32,
	pub gid: u32,
	pub cwd: String,
	pub fd_table: BTreeMap<i32, LxFileDescriptor>,
	pub brk_start: u64,
	pub brk_current: u64,
	pub brk_limit: u64,
	pub brk_mem: Vec<u8>,
	pub mmap_next: u64,
	pub mmap_regions: Vec<LxMmapRegion>,
	pub env: BTreeMap<String, String>,
	pub pending_signals: u64,
	pub blocked_signals: u64,
	pub state: PicoProcessState,
	pub nt_exit_status: u32,
	pub stdin_buf: VecDeque<u8>,
	pub stdout_buf: Vec<u8>,
	pub stderr_buf: Vec<u8>,
}

impl PicoProcess {
	/// Creates a new Pico-process with standard fds 0/1/2 and empty heap/mmap arenas.
	pub fn new(pid: u32, ppid: u32, uid: u32, gid: u32, cwd: &str) -> Self {
		let mut fd_table = BTreeMap::new();
		fd_table.insert(
			0,
			LxFileDescriptor {
				target: LxFdTarget::Stdin,
				flags: O_RDONLY,
				offset: 0,
			},
		);
		fd_table.insert(
			1,
			LxFileDescriptor {
				target: LxFdTarget::Stdout,
				flags: O_WRONLY,
				offset: 0,
			},
		);
		fd_table.insert(
			2,
			LxFileDescriptor {
				target: LxFdTarget::Stderr,
				flags: O_WRONLY,
				offset: 0,
			},
		);

		Self {
			pid,
			ppid,
			tgid: pid,
			uid,
			gid,
			cwd: normalize_linux_path("/", cwd),
			fd_table,
			brk_start: LX_DEFAULT_BRK_START,
			brk_current: LX_DEFAULT_BRK_START,
			brk_limit: LX_DEFAULT_BRK_LIMIT,
			brk_mem: Vec::new(),
			mmap_next: LX_DEFAULT_MMAP_BASE,
			mmap_regions: Vec::new(),
			env: BTreeMap::new(),
			pending_signals: 0,
			blocked_signals: 0,
			state: PicoProcessState::Running,
			nt_exit_status: STATUS_SUCCESS,
			stdin_buf: VecDeque::new(),
			stdout_buf: Vec::new(),
			stderr_buf: Vec::new(),
		}
	}

	/// Allocates the lowest available file descriptor >= 0.
	pub fn alloc_fd(&self) -> Result<i32, i64> {
		for fd in 0..LX_MAX_FDS {
			if !self.fd_table.contains_key(&fd) {
				return Ok(fd);
			}
		}
		Err(EMFILE)
	}

	/// Queues a POSIX signal (1..=64) on this Pico-process.
	pub fn queue_signal(&mut self, sig: u8) -> Result<(), VirtHypervError> {
		if sig == 0 || sig > 64 {
			return Err(VirtHypervError::InvalidParameter);
		}
		let bit = 1u64 << (sig - 1);
		if sig == SIGKILL {
			self.state = PicoProcessState::TerminatedBySignal(sig);
			self.nt_exit_status = 0xC000_013A; // STATUS_CONTROL_C_EXIT / terminated
			self.pending_signals &= !bit;
			return Ok(());
		}
		self.pending_signals |= bit;
		Ok(())
	}

	/// Returns the lowest pending, unblocked signal number (1..=64), if any.
	pub fn next_deliverable_signal(&self) -> Option<u8> {
		let active = self.pending_signals & !self.blocked_signals;
		if active == 0 {
			None
		} else {
			Some((active.trailing_zeros() as u8) + 1)
		}
	}

	/// Reads `len` bytes from the Pico-process's `brk` or `mmap` virtual address space.
	pub fn read_user_bytes(&self, addr: u64, len: usize) -> Result<Vec<u8>, i64> {
		if len == 0 {
			return Ok(Vec::new());
		}
		let end = addr.checked_add(len as u64).ok_or(EFAULT)?;

		if addr >= self.brk_start && end <= self.brk_current {
			let off = (addr - self.brk_start) as usize;
			return Ok(self.brk_mem[off..off + len].to_vec());
		}

		for region in &self.mmap_regions {
			let r_end = region.addr.saturating_add(region.len as u64);
			if addr >= region.addr && end <= r_end {
				if (region.prot & PROT_READ) == 0 {
					return Err(EFAULT);
				}
				let off = (addr - region.addr) as usize;
				return Ok(region.data[off..off + len].to_vec());
			}
		}
		Err(EFAULT)
	}

	/// Writes `src` bytes into the Pico-process's `brk` or `mmap` virtual address space.
	pub fn write_user_bytes(&mut self, addr: u64, src: &[u8]) -> Result<(), i64> {
		if src.is_empty() {
			return Ok(());
		}
		let end = addr.checked_add(src.len() as u64).ok_or(EFAULT)?;

		if addr >= self.brk_start && end <= self.brk_current {
			let off = (addr - self.brk_start) as usize;
			self.brk_mem[off..off + src.len()].copy_from_slice(src);
			return Ok(());
		}

		for region in &mut self.mmap_regions {
			let r_end = region.addr.saturating_add(region.len as u64);
			if addr >= region.addr && end <= r_end {
				if (region.prot & PROT_WRITE) == 0 {
					return Err(EFAULT);
				}
				let off = (addr - region.addr) as usize;
				region.data[off..off + src.len()].copy_from_slice(src);
				return Ok(());
			}
		}
		Err(EFAULT)
	}

	/// Reads a NUL-terminated UTF-8 path/string from guest virtual memory.
	pub fn read_user_cstr(&self, addr: u64, max_len: usize) -> Result<String, i64> {
		let slice: &[u8] = if addr >= self.brk_start && addr < self.brk_current {
			let off = (addr - self.brk_start) as usize;
			&self.brk_mem[off..]
		} else {
			let mut found: Option<&[u8]> = None;
			for region in &self.mmap_regions {
				let r_end = region.addr.saturating_add(region.len as u64);
				if addr >= region.addr && addr < r_end {
					if (region.prot & PROT_READ) == 0 {
						return Err(EFAULT);
					}
					let off = (addr - region.addr) as usize;
					found = Some(&region.data[off..]);
					break;
				}
			}
			found.ok_or(EFAULT)?
		};

		let limit = slice.len().min(max_len);
		let nul_pos = slice[..limit]
			.iter()
			.position(|&b| b == 0)
			.ok_or(EINVAL)?;
		let s = core::str::from_utf8(&slice[..nul_pos]).map_err(|_| EINVAL)?;
		Ok(s.to_string())
	}
}

// ---------------------------------------------------------------------------
// Syscall frame & result
// ---------------------------------------------------------------------------

/// Linux x86-64 syscall register frame (`rax`, `rdi`, `rsi`, `rdx`, `r10`, `r8`, `r9`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LxSyscallFrame {
	pub rax: u64,
	pub rdi: u64,
	pub rsi: u64,
	pub rdx: u64,
	pub r10: u64,
	pub r8: u64,
	pub r9: u64,
}

/// Result of dispatching a Linux x86-64 syscall through `lxcore.sys`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LxSyscallResult {
	/// Raw Linux x86-64 return value (`>= 0` on success, `-errno` on failure).
	pub rax: i64,
	/// Equivalent NT `NTSTATUS` code for NT kernel integration.
	pub nt_status: u32,
	/// True if this syscall terminated the Pico-process (`SYS_EXIT` / `SYS_EXIT_GROUP`).
	pub process_exited: bool,
}

impl LxSyscallResult {
	pub const fn ok(val: i64) -> Self {
		Self {
			rax: val,
			nt_status: STATUS_SUCCESS,
			process_exited: false,
		}
	}

	pub const fn err(errno: i64) -> Self {
		Self {
			rax: -errno,
			nt_status: linux_errno_to_ntstatus(errno),
			process_exited: false,
		}
	}
}

// ---------------------------------------------------------------------------
// LxInstance (lxcore.sys)
// ---------------------------------------------------------------------------

/// WSL1 `lxcore.sys` kernel instance hosting Pico-processes and a virtual Linux VFS.
#[derive(Debug)]
pub struct LxInstance {
	utsname: LxUtsName,
	next_pid: u32,
	next_inode: u64,
	processes: BTreeMap<u32, PicoProcess>,
	vfs: BTreeMap<String, LxVfsNode>,
}

impl LxInstance {
	/// Creates a new `lxcore.sys` instance with standard root directories (`/`, `/etc`,
	/// `/tmp`, `/proc`, `/mnt`, `/mnt/c`).
	pub fn new(hostname: &str) -> Self {
		let mut inst = Self {
			utsname: LxUtsName::default_wsl1(hostname),
			next_pid: 1,
			next_inode: 1,
			processes: BTreeMap::new(),
			vfs: BTreeMap::new(),
		};
		for dir in ["/", "/etc", "/tmp", "/proc", "/mnt", "/mnt/c"] {
			let _ = inst.mkdir(dir, 0o755);
		}
		inst
	}

	/// Creates a directory in the virtual VFS.
	pub fn mkdir(&mut self, path: &str, mode: u32) -> Result<u64, VirtHypervError> {
		let norm = normalize_linux_path("/", path);
		if self.vfs.contains_key(&norm) {
			return Err(VirtHypervError::AlreadyExists);
		}
		let inode = self.alloc_inode();
		self.vfs.insert(
			norm,
			LxVfsNode {
				inode,
				mode: S_IFDIR | (mode & 0o7777),
				uid: 0,
				gid: 0,
				kind: LxVfsNodeKind::Directory,
			},
		);
		Ok(inode)
	}

	/// Writes or creates a regular file in the virtual VFS.
	pub fn write_vfs_file(&mut self, path: &str, data: &[u8], mode: u32) -> u64 {
		let norm = normalize_linux_path("/", path);
		if let Some(node) = self.vfs.get_mut(&norm) {
			node.kind = LxVfsNodeKind::File(data.to_vec());
			node.mode = S_IFREG | (mode & 0o7777);
			return node.inode;
		}
		let inode = self.alloc_inode();
		self.vfs.insert(
			norm,
			LxVfsNode {
				inode,
				mode: S_IFREG | (mode & 0o7777),
				uid: 0,
				gid: 0,
				kind: LxVfsNodeKind::File(data.to_vec()),
			},
		);
		inode
	}

	/// Reads a file from the virtual VFS.
	pub fn read_vfs_file(&self, path: &str) -> Option<&[u8]> {
		let norm = normalize_linux_path("/", path);
		match self.vfs.get(&norm)?.kind {
			LxVfsNodeKind::File(ref bytes) => Some(bytes.as_slice()),
			LxVfsNodeKind::Directory => None,
		}
	}

	/// Spawns a new WSL1 Pico-process and returns its assigned PID.
	pub fn spawn_pico_process(
		&mut self,
		ppid: u32,
		uid: u32,
		gid: u32,
		cwd: &str,
		env: &[(&str, &str)],
	) -> Result<u32, VirtHypervError> {
		let norm_cwd = normalize_linux_path("/", cwd);
		match self.vfs.get(&norm_cwd) {
			Some(node) if matches!(node.kind, LxVfsNodeKind::Directory) => {}
			_ => return Err(VirtHypervError::NotFound),
		}

		let pid = self.next_pid;
		self.next_pid = self
			.next_pid
			.checked_add(1)
			.ok_or(VirtHypervError::InsufficientResources)?;

		let mut proc = PicoProcess::new(pid, ppid, uid, gid, &norm_cwd);
		for (k, v) in env {
			proc.env.insert((*k).to_string(), (*v).to_string());
		}
		self.processes.insert(pid, proc);
		Ok(pid)
	}

	/// Returns an immutable reference to a Pico-process by PID.
	pub fn process(&self, pid: u32) -> Option<&PicoProcess> {
		self.processes.get(&pid)
	}

	/// Returns a mutable reference to a Pico-process by PID.
	pub fn process_mut(&mut self, pid: u32) -> Option<&mut PicoProcess> {
		self.processes.get_mut(&pid)
	}

	/// Sends a POSIX signal to a Pico-process.
	pub fn send_signal(&mut self, pid: u32, sig: u8) -> Result<(), VirtHypervError> {
		let proc = self
			.processes
			.get_mut(&pid)
			.ok_or(VirtHypervError::ProcessNotFound)?;
		proc.queue_signal(sig)
	}

	/// Returns the `LxUtsName` configured for this WSL1 instance.
	pub fn utsname(&self) -> &LxUtsName {
		&self.utsname
	}

	/// Dispatches a Linux x86-64 syscall for `pid` and translates it into VFS / NT state.
	pub fn dispatch_syscall(&mut self, pid: u32, frame: LxSyscallFrame) -> LxSyscallResult {
		match self.processes.get(&pid) {
			None => return LxSyscallResult::err(ESRCH),
			Some(p) if p.state != PicoProcessState::Running => return LxSyscallResult::err(ESRCH),
			Some(_) => {}
		}

		match frame.rax {
			SYS_READ => self.sys_read(pid, frame.rdi as i32, frame.rsi, frame.rdx as usize),
			SYS_WRITE => self.sys_write(pid, frame.rdi as i32, frame.rsi, frame.rdx as usize),
			SYS_OPEN => self.sys_open(pid, frame.rdi, frame.rsi as u32, frame.rdx as u32),
			SYS_CLOSE => self.sys_close(pid, frame.rdi as i32),
			SYS_STAT => self.sys_stat(pid, frame.rdi, frame.rsi),
			SYS_MMAP => self.sys_mmap(
				pid,
				frame.rdi,
				frame.rsi as usize,
				frame.rdx as u32,
				frame.r10 as u32,
				frame.r8 as i32,
				frame.r9,
			),
			SYS_BRK => self.sys_brk(pid, frame.rdi),
			SYS_GETPID => {
				let p = self.processes.get(&pid).unwrap();
				LxSyscallResult::ok(p.pid as i64)
			}
			SYS_UNAME => self.sys_uname(pid, frame.rdi),
			SYS_GETCWD => self.sys_getcwd(pid, frame.rdi, frame.rsi as usize),
			SYS_CHDIR => self.sys_chdir(pid, frame.rdi),
			SYS_GETUID => {
				let p = self.processes.get(&pid).unwrap();
				LxSyscallResult::ok(p.uid as i64)
			}
			SYS_EXIT | SYS_EXIT_GROUP => self.sys_exit(pid, frame.rdi as i32),
			_ => LxSyscallResult::err(ENOSYS),
		}
	}

	fn sys_read(&mut self, pid: u32, fd: i32, buf_addr: u64, count: usize) -> LxSyscallResult {
		let (target, flags, offset) = {
			let proc = self.processes.get(&pid).unwrap();
			let Some(entry) = proc.fd_table.get(&fd) else {
				return LxSyscallResult::err(EBADF);
			};
			(entry.target.clone(), entry.flags, entry.offset)
		};

		if (flags & O_ACCMODE) == O_WRONLY {
			return LxSyscallResult::err(EBADF);
		}

		let data_to_copy: Vec<u8> = match target {
			LxFdTarget::Stdin => {
				let proc = self.processes.get_mut(&pid).unwrap();
				let n = count.min(proc.stdin_buf.len());
				let mut out = Vec::with_capacity(n);
				for _ in 0..n {
					if let Some(b) = proc.stdin_buf.pop_front() {
						out.push(b);
					}
				}
				out
			}
			LxFdTarget::Stdout | LxFdTarget::Stderr => return LxSyscallResult::err(EBADF),
			LxFdTarget::VfsFile { ref path } => {
				let Some(node) = self.vfs.get(path) else {
					return LxSyscallResult::err(ENOENT);
				};
				match &node.kind {
					LxVfsNodeKind::Directory => return LxSyscallResult::err(EISDIR),
					LxVfsNodeKind::File(bytes) => {
						if offset >= bytes.len() {
							Vec::new()
						} else {
							let end = (offset + count).min(bytes.len());
							bytes[offset..end].to_vec()
						}
					}
				}
			}
		};

		let proc = self.processes.get_mut(&pid).unwrap();
		if let Err(errno) = proc.write_user_bytes(buf_addr, &data_to_copy) {
			return LxSyscallResult::err(errno);
		}
		if let Some(entry) = proc.fd_table.get_mut(&fd) {
			entry.offset += data_to_copy.len();
		}
		LxSyscallResult::ok(data_to_copy.len() as i64)
	}

	fn sys_write(&mut self, pid: u32, fd: i32, buf_addr: u64, count: usize) -> LxSyscallResult {
		let (target, flags, offset, payload) = {
			let proc = self.processes.get(&pid).unwrap();
			let Some(entry) = proc.fd_table.get(&fd) else {
				return LxSyscallResult::err(EBADF);
			};
			if (entry.flags & O_ACCMODE) == O_RDONLY {
				return LxSyscallResult::err(EBADF);
			}
			let bytes = match proc.read_user_bytes(buf_addr, count) {
				Ok(b) => b,
				Err(errno) => return LxSyscallResult::err(errno),
			};
			(entry.target.clone(), entry.flags, entry.offset, bytes)
		};

		match target {
			LxFdTarget::Stdin => return LxSyscallResult::err(EBADF),
			LxFdTarget::Stdout => {
				let proc = self.processes.get_mut(&pid).unwrap();
				proc.stdout_buf.extend_from_slice(&payload);
				return LxSyscallResult::ok(payload.len() as i64);
			}
			LxFdTarget::Stderr => {
				let proc = self.processes.get_mut(&pid).unwrap();
				proc.stderr_buf.extend_from_slice(&payload);
				return LxSyscallResult::ok(payload.len() as i64);
			}
			LxFdTarget::VfsFile { ref path } => {
				let Some(node) = self.vfs.get_mut(path) else {
					return LxSyscallResult::err(ENOENT);
				};
				let LxVfsNodeKind::File(ref mut file_bytes) = node.kind else {
					return LxSyscallResult::err(EISDIR);
				};
				let write_pos = if (flags & O_APPEND) != 0 {
					file_bytes.len()
				} else {
					offset
				};
				let end = write_pos + payload.len();
				if end > file_bytes.len() {
					file_bytes.resize(end, 0);
				}
				file_bytes[write_pos..end].copy_from_slice(&payload);

				let proc = self.processes.get_mut(&pid).unwrap();
				if let Some(entry) = proc.fd_table.get_mut(&fd) {
					entry.offset = end;
				}
				LxSyscallResult::ok(payload.len() as i64)
			}
		}
	}

	fn sys_open(&mut self, pid: u32, path_addr: u64, flags: u32, mode: u32) -> LxSyscallResult {
		let (cwd, uid, gid, raw_path) = {
			let proc = self.processes.get(&pid).unwrap();
			let p = match proc.read_user_cstr(path_addr, 4096) {
				Ok(s) => s,
				Err(errno) => return LxSyscallResult::err(errno),
			};
			(proc.cwd.clone(), proc.uid, proc.gid, p)
		};

		let norm = normalize_linux_path(&cwd, &raw_path);
		let exists = self.vfs.contains_key(&norm);

		if exists {
			if (flags & O_CREAT) != 0 && (flags & O_EXCL) != 0 {
				return LxSyscallResult::err(EEXIST);
			}
			if let Some(node) = self.vfs.get_mut(&norm) {
				match &mut node.kind {
					LxVfsNodeKind::Directory => {
						if (flags & O_ACCMODE) != O_RDONLY {
							return LxSyscallResult::err(EISDIR);
						}
					}
					LxVfsNodeKind::File(data) => {
						if (flags & O_TRUNC) != 0 && (flags & O_ACCMODE) != O_RDONLY {
							data.clear();
						}
					}
				}
			}
		} else {
			if (flags & O_CREAT) == 0 {
				return LxSyscallResult::err(ENOENT);
			}
			// Verify parent directory exists.
			let parent = parent_dir(&norm);
			match self.vfs.get(&parent) {
				Some(node) if matches!(node.kind, LxVfsNodeKind::Directory) => {}
				Some(_) => return LxSyscallResult::err(ENOTDIR),
				None => return LxSyscallResult::err(ENOENT),
			}
			let inode = self.alloc_inode();
			self.vfs.insert(
				norm.clone(),
				LxVfsNode {
					inode,
					mode: S_IFREG | (mode & 0o7777),
					uid,
					gid,
					kind: LxVfsNodeKind::File(Vec::new()),
				},
			);
		}

		let proc = self.processes.get_mut(&pid).unwrap();
		let fd = match proc.alloc_fd() {
			Ok(fd) => fd,
			Err(errno) => return LxSyscallResult::err(errno),
		};
		proc.fd_table.insert(
			fd,
			LxFileDescriptor {
				target: LxFdTarget::VfsFile { path: norm },
				flags,
				offset: 0,
			},
		);
		LxSyscallResult::ok(fd as i64)
	}

	fn sys_close(&mut self, pid: u32, fd: i32) -> LxSyscallResult {
		let proc = self.processes.get_mut(&pid).unwrap();
		if proc.fd_table.remove(&fd).is_none() {
			return LxSyscallResult::err(EBADF);
		}
		LxSyscallResult::ok(0)
	}

	fn sys_stat(&mut self, pid: u32, path_addr: u64, stat_addr: u64) -> LxSyscallResult {
		let (cwd, raw_path) = {
			let proc = self.processes.get(&pid).unwrap();
			let p = match proc.read_user_cstr(path_addr, 4096) {
				Ok(s) => s,
				Err(errno) => return LxSyscallResult::err(errno),
			};
			(proc.cwd.clone(), p)
		};

		let norm = normalize_linux_path(&cwd, &raw_path);
		let Some(node) = self.vfs.get(&norm) else {
			return LxSyscallResult::err(ENOENT);
		};
		let stat_bytes = node.to_stat().encode();

		let proc = self.processes.get_mut(&pid).unwrap();
		if let Err(errno) = proc.write_user_bytes(stat_addr, &stat_bytes) {
			return LxSyscallResult::err(errno);
		}
		LxSyscallResult::ok(0)
	}

	#[allow(clippy::too_many_arguments)]
	fn sys_mmap(
		&mut self,
		pid: u32,
		addr: u64,
		len: usize,
		prot: u32,
		flags: u32,
		fd: i32,
		offset: u64,
	) -> LxSyscallResult {
		if len == 0 || (offset & (LX_PAGE_SIZE - 1)) != 0 {
			return LxSyscallResult::err(EINVAL);
		}
		let aligned_len = (len + (LX_PAGE_SIZE as usize - 1)) & !(LX_PAGE_SIZE as usize - 1);
		let is_anon = (flags & MAP_ANONYMOUS) != 0;

		let mut data = vec![0u8; aligned_len];
		let mapped_fd = if is_anon {
			None
		} else {
			let target = {
				let proc = self.processes.get(&pid).unwrap();
				match proc.fd_table.get(&fd) {
					Some(entry) => entry.target.clone(),
					None => return LxSyscallResult::err(EBADF),
				}
			};
			match target {
				LxFdTarget::VfsFile { path } => {
					let Some(node) = self.vfs.get(&path) else {
						return LxSyscallResult::err(ENOENT);
					};
					match &node.kind {
						LxVfsNodeKind::File(bytes) => {
							let start = offset as usize;
							if start < bytes.len() {
								let copy_len = (bytes.len() - start).min(aligned_len);
								data[..copy_len].copy_from_slice(&bytes[start..start + copy_len]);
							}
						}
						LxVfsNodeKind::Directory => return LxSyscallResult::err(EISDIR),
					}
					Some(fd)
				}
				_ => return LxSyscallResult::err(EINVAL),
			}
		};

		let proc = self.processes.get_mut(&pid).unwrap();
		let map_addr = if (flags & MAP_FIXED) != 0 {
			if addr == 0 || (addr & (LX_PAGE_SIZE - 1)) != 0 {
				return LxSyscallResult::err(EINVAL);
			}
			// Remove any existing overlapping mapping for MAP_FIXED.
			let map_end = addr.saturating_add(aligned_len as u64);
			proc.mmap_regions.retain(|r| {
				let r_end = r.addr.saturating_add(r.len as u64);
				r_end <= addr || r.addr >= map_end
			});
			addr
		} else {
			let base = proc.mmap_next;
			proc.mmap_next = base.saturating_add(aligned_len as u64 + LX_PAGE_SIZE);
			base
		};

		proc.mmap_regions.push(LxMmapRegion {
			addr: map_addr,
			len: aligned_len,
			prot,
			flags,
			fd: mapped_fd,
			offset,
			data,
		});
		LxSyscallResult::ok(map_addr as i64)
	}

	fn sys_brk(&mut self, pid: u32, new_brk: u64) -> LxSyscallResult {
		let proc = self.processes.get_mut(&pid).unwrap();
		if new_brk == 0 {
			return LxSyscallResult::ok(proc.brk_current as i64);
		}
		if new_brk < proc.brk_start || new_brk > proc.brk_limit {
			// Linux brk() returns the unchanged current program break on failure.
			return LxSyscallResult::ok(proc.brk_current as i64);
		}
		let new_size = (new_brk - proc.brk_start) as usize;
		proc.brk_mem.resize(new_size, 0);
		proc.brk_current = new_brk;
		LxSyscallResult::ok(proc.brk_current as i64)
	}

	fn sys_uname(&mut self, pid: u32, buf_addr: u64) -> LxSyscallResult {
		let encoded = self.utsname.encode();
		let proc = self.processes.get_mut(&pid).unwrap();
		if let Err(errno) = proc.write_user_bytes(buf_addr, &encoded) {
			return LxSyscallResult::err(errno);
		}
		LxSyscallResult::ok(0)
	}

	fn sys_getcwd(&mut self, pid: u32, buf_addr: u64, size: usize) -> LxSyscallResult {
		let proc = self.processes.get_mut(&pid).unwrap();
		let needed = proc.cwd.len() + 1;
		if size < needed {
			return LxSyscallResult::err(ERANGE);
		}
		let mut bytes = proc.cwd.as_bytes().to_vec();
		bytes.push(0);
		if let Err(errno) = proc.write_user_bytes(buf_addr, &bytes) {
			return LxSyscallResult::err(errno);
		}
		// Linux sys_getcwd returns the number of bytes written including the trailing NUL.
		LxSyscallResult::ok(needed as i64)
	}

	fn sys_chdir(&mut self, pid: u32, path_addr: u64) -> LxSyscallResult {
		let (cwd, raw_path) = {
			let proc = self.processes.get(&pid).unwrap();
			let p = match proc.read_user_cstr(path_addr, 4096) {
				Ok(s) => s,
				Err(errno) => return LxSyscallResult::err(errno),
			};
			(proc.cwd.clone(), p)
		};

		let norm = normalize_linux_path(&cwd, &raw_path);
		match self.vfs.get(&norm) {
			None => return LxSyscallResult::err(ENOENT),
			Some(node) if !matches!(node.kind, LxVfsNodeKind::Directory) => {
				return LxSyscallResult::err(ENOTDIR);
			}
			Some(_) => {}
		}

		let proc = self.processes.get_mut(&pid).unwrap();
		proc.cwd = norm;
		LxSyscallResult::ok(0)
	}

	fn sys_exit(&mut self, pid: u32, exit_code: i32) -> LxSyscallResult {
		let proc = self.processes.get_mut(&pid).unwrap();
		proc.state = PicoProcessState::Exited(exit_code);
		proc.nt_exit_status = exit_code as u32;
		LxSyscallResult {
			rax: 0,
			nt_status: STATUS_SUCCESS,
			process_exited: true,
		}
	}

	fn alloc_inode(&mut self) -> u64 {
		let ino = self.next_inode;
		self.next_inode += 1;
		ino
	}
}

fn parent_dir(norm_path: &str) -> String {
	if norm_path == "/" {
		return String::from("/");
	}
	match norm_path.rfind('/') {
		Some(0) | None => String::from("/"),
		Some(idx) => norm_path[..idx].to_string(),
	}
}
