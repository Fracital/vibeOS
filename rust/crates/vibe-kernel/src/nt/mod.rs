//! Core NT Executive subsystems: Object Manager, ALPC port bus, Registry Hive tree,
//! `ntdll` `Rtl*` primitives, NTSTATUS/Win32 error translation, and Service Control Manager.

pub mod alpc;
pub mod object_manager;
pub mod registry;
pub mod rtl;
pub mod scm;
pub mod status;
