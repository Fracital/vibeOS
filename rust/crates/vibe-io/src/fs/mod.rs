//! Filesystem, Windows Registry Hive, and Virtual Host VFS I/O subsystem.
//!
//! Submodules:
//! - [`fat`]: FAT12 / FAT16 / FAT32 read-write filesystem with VFAT LFN support.
//! - [`ntfs`]: NTFS read-only boot & extent filesystem with LZNT1 decompression.
//! - [`hive`]: Windows Registry Hive (`regf` / `hbin`) parser, writer, and patcher.
//! - [`vfs`]: Virtual Host VFS with POSIX/Win32 path normalization, mount table, and symlinks.

pub mod fat;
pub mod hive;
pub mod ntfs;
pub mod vfs;

use std::error::Error;
use std::fmt;

/// Result type for filesystem and registry operations.
pub type FsResult<T> = Result<T, FsError>;

/// POSIX file type bits (`S_IFMT` masks).
pub const S_IFMT: u32 = 0o170000;
pub const S_IFREG: u32 = 0o100000;
pub const S_IFDIR: u32 = 0o040000;
pub const S_IFLNK: u32 = 0o120000;
pub const S_IFCHR: u32 = 0o020000;
pub const S_IFBLK: u32 = 0o060000;

/// Common error type for filesystem, hive, and VFS operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsError {
    NotFound(String),
    AlreadyExists(String),
    IsDirectory(String),
    NotDirectory(String),
    DirectoryNotEmpty(String),
    PermissionDenied(String),
    ReadOnly,
    NoSpace,
    InvalidPath(String),
    InvalidFormat(String),
    TooManySymlinks(String),
    CrossDevice,
    Unsupported(String),
    Io(String),
}

impl FsError {
    /// Returns the corresponding negative POSIX errno value.
    pub fn errno(&self) -> i32 {
        match self {
            FsError::NotFound(_) => -2,          // ENOENT
            FsError::Io(_) => -5,                // EIO
            FsError::PermissionDenied(_) => -13, // EACCES
            FsError::AlreadyExists(_) => -17,    // EEXIST
            FsError::CrossDevice => -18,         // EXDEV
            FsError::NotDirectory(_) => -20,     // ENOTDIR
            FsError::IsDirectory(_) => -21,      // EISDIR
            FsError::InvalidPath(_) => -22,      // EINVAL
            FsError::InvalidFormat(_) => -22,    // EINVAL
            FsError::NoSpace => -28,             // ENOSPC
            FsError::ReadOnly => -30,            // EROFS
            FsError::Unsupported(_) => -38,      // ENOSYS
            FsError::DirectoryNotEmpty(_) => -39, // ENOTEMPTY
            FsError::TooManySymlinks(_) => -40,  // ELOOP
        }
    }
}

impl fmt::Display for FsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FsError::NotFound(p) => write!(f, "no such file or directory: {}", p),
            FsError::AlreadyExists(p) => write!(f, "file already exists: {}", p),
            FsError::IsDirectory(p) => write!(f, "is a directory: {}", p),
            FsError::NotDirectory(p) => write!(f, "not a directory: {}", p),
            FsError::DirectoryNotEmpty(p) => write!(f, "directory not empty: {}", p),
            FsError::PermissionDenied(p) => write!(f, "permission denied: {}", p),
            FsError::ReadOnly => write!(f, "read-only filesystem"),
            FsError::NoSpace => write!(f, "no space left on device"),
            FsError::InvalidPath(p) => write!(f, "invalid path: {}", p),
            FsError::InvalidFormat(msg) => write!(f, "invalid format: {}", msg),
            FsError::TooManySymlinks(p) => write!(f, "too many symbolic links: {}", p),
            FsError::CrossDevice => write!(f, "cross-device link not permitted"),
            FsError::Unsupported(msg) => write!(f, "unsupported operation: {}", msg),
            FsError::Io(msg) => write!(f, "i/o error: {}", msg),
        }
    }
}

impl Error for FsError {}

/// Kind of a filesystem entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FileKind {
    File,
    Directory,
    Symlink,
    CharDevice,
    BlockDevice,
}

impl FileKind {
    /// Returns the POSIX `st_mode` file type bits for this kind.
    pub fn mode_bits(self) -> u32 {
        match self {
            FileKind::File => S_IFREG,
            FileKind::Directory => S_IFDIR,
            FileKind::Symlink => S_IFLNK,
            FileKind::CharDevice => S_IFCHR,
            FileKind::BlockDevice => S_IFBLK,
        }
    }
}

/// Metadata describing a file, directory, or symlink.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Metadata {
    pub kind: FileKind,
    pub size: u64,
    pub mode: u32,
    pub uid: u32,
    pub gid: u32,
    pub nlink: u32,
    pub ino: u64,
    pub atime_ms: u64,
    pub mtime_ms: u64,
    pub ctime_ms: u64,
    pub readonly: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
}

impl Metadata {
    /// Creates default metadata for a regular file.
    pub fn file(size: u64) -> Self {
        Self {
            kind: FileKind::File,
            size,
            mode: S_IFREG | 0o644,
            uid: 0,
            gid: 0,
            nlink: 1,
            ino: 0,
            atime_ms: 0,
            mtime_ms: 0,
            ctime_ms: 0,
            readonly: false,
            hidden: false,
            system: false,
            archive: false,
        }
    }

    /// Creates default metadata for a directory.
    pub fn directory() -> Self {
        Self {
            kind: FileKind::Directory,
            size: 0,
            mode: S_IFDIR | 0o755,
            uid: 0,
            gid: 0,
            nlink: 2,
            ino: 0,
            atime_ms: 0,
            mtime_ms: 0,
            ctime_ms: 0,
            readonly: false,
            hidden: false,
            system: false,
            archive: false,
        }
    }

    /// Creates default metadata for a symbolic link.
    pub fn symlink(target_len: u64) -> Self {
        Self {
            kind: FileKind::Symlink,
            size: target_len,
            mode: S_IFLNK | 0o777,
            uid: 0,
            gid: 0,
            nlink: 1,
            ino: 0,
            atime_ms: 0,
            mtime_ms: 0,
            ctime_ms: 0,
            readonly: false,
            hidden: false,
            system: false,
            archive: false,
        }
    }

    pub fn is_file(&self) -> bool {
        self.kind == FileKind::File
    }

    pub fn is_dir(&self) -> bool {
        self.kind == FileKind::Directory
    }

    pub fn is_symlink(&self) -> bool {
        self.kind == FileKind::Symlink
    }
}

/// A single entry returned by directory listing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub kind: FileKind,
    pub size: u64,
    pub ino: u64,
}

/// Unified filesystem interface implemented by FAT, NTFS, and VirtualFs.
pub trait Filesystem {
    /// Returns metadata for `path`, following symbolic links.
    fn stat(&self, path: &str) -> FsResult<Metadata>;

    /// Returns metadata for `path`, without following the final symbolic link.
    fn lstat(&self, path: &str) -> FsResult<Metadata> {
        self.stat(path)
    }

    /// Lists entries in the directory at `path`.
    fn readdir(&self, path: &str) -> FsResult<Vec<DirEntry>>;

    /// Reads the entire contents of the regular file at `path`.
    fn read_file(&self, path: &str) -> FsResult<Vec<u8>>;

    /// Writes `data` to the file at `path`, creating or truncating it.
    fn write_file(&mut self, _path: &str, _data: &[u8]) -> FsResult<()> {
        Err(FsError::ReadOnly)
    }

    /// Creates a new directory at `path`.
    fn mkdir(&mut self, _path: &str) -> FsResult<()> {
        Err(FsError::ReadOnly)
    }

    /// Removes a regular file or symlink at `path`.
    fn unlink(&mut self, _path: &str) -> FsResult<()> {
        Err(FsError::ReadOnly)
    }

    /// Removes an empty directory at `path`.
    fn rmdir(&mut self, _path: &str) -> FsResult<()> {
        Err(FsError::ReadOnly)
    }

    /// Renames or moves `from` to `to`.
    fn rename(&mut self, _from: &str, _to: &str) -> FsResult<()> {
        Err(FsError::ReadOnly)
    }

    /// Reads the target of a symbolic link.
    fn readlink(&self, _path: &str) -> FsResult<String> {
        Err(FsError::Unsupported("symlinks not supported".into()))
    }

    /// Returns true if `path` exists.
    fn exists(&self, path: &str) -> bool {
        self.stat(path).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_errno_and_display() {
        assert_eq!(FsError::NotFound("/a".into()).errno(), -2);
        assert_eq!(FsError::AlreadyExists("/a".into()).errno(), -17);
        assert_eq!(FsError::ReadOnly.errno(), -30);
        assert_eq!(FsError::TooManySymlinks("/l".into()).errno(), -40);
        assert!(FsError::NotFound("/x".into()).to_string().contains("/x"));
    }

    #[test]
    fn metadata_helpers() {
        let f = Metadata::file(42);
        assert!(f.is_file());
        assert!(!f.is_dir());
        assert_eq!(f.mode & S_IFMT, S_IFREG);

        let d = Metadata::directory();
        assert!(d.is_dir());
        assert_eq!(d.mode & S_IFMT, S_IFDIR);

        let s = Metadata::symlink(5);
        assert!(s.is_symlink());
        assert_eq!(s.mode & S_IFMT, S_IFLNK);
    }
}
