//! Complete Rust I/O stack for vibeOS and vibeDOS.
//!
//! Subsystems:
//! - [`block`]: Block device trait, COW overlays, VMDK, catalog extent disks, MBR/GPT/ISO-9660.
//! - [`fs`]: FAT12/16/32, NTFS boot/extent reader, Windows Registry Hive reader/writer/patcher, host VFS.
//! - [`hid`]: USB Mass Storage (BOT/SCSI), USB HID Keyboard/Tablet, VMware VMMouse, INTERLNK, modern guest cursor/mouse sync.
//! - [`net`]: Wisp v1/v2 framing, RetroProxy HTTP compatibility bridge, and Guest Winsock HLE.

pub mod block;
pub mod fs;
pub mod hid;
pub mod net;
