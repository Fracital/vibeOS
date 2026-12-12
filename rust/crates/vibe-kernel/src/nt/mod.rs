//! Core NT Executive subsystems: Object Manager, ALPC port bus, Registry Hive tree,
//! `ntdll` `Rtl*` primitives, NTSTATUS/Win32 error translation, Service Control Manager,
//! Memory Manager (`mm_exec`), Kernel Scheduler & Dispatcher (`ke_sched`), Layered I/O +
//! Cache Manager + FsRtl (`io_cc`), Security Reference Monitor + Jobs + `regf` +
//! Power/WNF/ETW (`se_ps_po`), Executive Sync + KTM (`ex_tm`), Kernel Debugger + Driver
//! Verifier + PnP Arbiter + BugCheck (`kd_vf`), Kernel FS Drivers (`fs_drivers`), and
//! Multi-Era SSDT / Shadow SSDT (`ssdt`).

pub mod alpc;
pub mod ex_tm;
pub mod fs_drivers;
pub mod io_cc;
pub mod kd_vf;
pub mod ke_sched;
pub mod mm_exec;
pub mod object_manager;
pub mod registry;
pub mod rtl;
pub mod scm;
pub mod se_ps_po;
pub mod ssdt;
pub mod status;
