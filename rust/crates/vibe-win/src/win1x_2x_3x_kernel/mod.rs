//! Unified 100% Rust Windows 1.01 / 2.03 / 3.0 / 3.1 / 3.11 core kernel and
//! shell runtime (`#![forbid(unsafe_code)]`, zero external crates, zero real
//! Microsoft binaries loaded).

#![forbid(unsafe_code)]

pub mod krnl286_386;
pub mod msdos_exec;
pub mod win3x_shell;

use krnl286_386::{KernelMode, Win3xVersion};
use msdos_exec::{FileCommand, FileCommandOutcome, MsDosExecutive, SpecialCommand, Win1x2xEra};
use win3x_shell::Win3xShellRuntime;

/// Classic 16-bit Windows versions booted by `Win1x3xRuntime`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win1x3xVersion {
    Win101,
    Win203,
    Win30,
    Win31,
    Win311,
}

impl Win1x3xVersion {
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win101 => "Windows 1.01",
            Self::Win203 => "Windows 2.03",
            Self::Win30 => "Windows 3.0",
            Self::Win31 => "Windows 3.1",
            Self::Win311 => "Windows 3.11",
        }
    }

    pub const fn shell_name(self) -> &'static str {
        match self {
            Self::Win101 | Self::Win203 => "MSDOS.EXE",
            Self::Win30 | Self::Win31 | Self::Win311 => "PROGMAN.EXE",
        }
    }

    pub const fn default_kernel_mode(self) -> Option<KernelMode> {
        match self {
            Self::Win101 | Self::Win203 => None,
            Self::Win30 => Some(KernelMode::Standard286),
            Self::Win31 | Self::Win311 => Some(KernelMode::Enhanced386),
        }
    }
}

/// Summary produced after booting a Windows 1.x / 2.x / 3.x session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootReport {
    pub version: Win1x3xVersion,
    pub shell_name: String,
    pub kernel_name: String,
    pub tiled_window_manager: bool,
    pub real_ms_binaries_loaded: usize,
    pub booted: bool,
}

/// Active backend inside `Win1x3xRuntime`.
#[derive(Debug, Clone)]
pub enum Win1x3xBackend {
    MsDosExec(MsDosExecutive),
    Win3x(Win3xShellRuntime),
}

/// Unified facade booting Windows 1.01, 2.03, 3.0, 3.1, and 3.11 end-to-end.
#[derive(Debug, Clone)]
pub struct Win1x3xRuntime {
    version: Win1x3xVersion,
    backend: Win1x3xBackend,
    shutdown_complete: bool,
}

impl Win1x3xRuntime {
    /// Boots the requested Windows version with its canonical default mode.
    pub fn boot(version: Win1x3xVersion) -> Self {
        Self::boot_with_mode(version, version.default_kernel_mode())
    }

    /// Boots the requested Windows version with an explicit `KernelMode` override (for Win 3.x).
    pub fn boot_with_mode(version: Win1x3xVersion, mode: Option<KernelMode>) -> Self {
        let backend = match version {
            Win1x3xVersion::Win101 => {
                Win1x3xBackend::MsDosExec(MsDosExecutive::new(Win1x2xEra::Win101, 640, 350))
            }
            Win1x3xVersion::Win203 => {
                Win1x3xBackend::MsDosExec(MsDosExecutive::new(Win1x2xEra::Win203, 640, 480))
            }
            Win1x3xVersion::Win30 => Win1x3xBackend::Win3x(Win3xShellRuntime::boot(
                Win3xVersion::Win30,
                mode.unwrap_or(KernelMode::Standard286),
            )),
            Win1x3xVersion::Win31 => Win1x3xBackend::Win3x(Win3xShellRuntime::boot(
                Win3xVersion::Win31,
                mode.unwrap_or(KernelMode::Enhanced386),
            )),
            Win1x3xVersion::Win311 => Win1x3xBackend::Win3x(Win3xShellRuntime::boot(
                Win3xVersion::Win311,
                mode.unwrap_or(KernelMode::Enhanced386),
            )),
        };

        Self {
            version,
            backend,
            shutdown_complete: false,
        }
    }

    pub fn version(&self) -> Win1x3xVersion {
        self.version
    }

    pub fn real_ms_binaries_loaded(&self) -> usize {
        match &self.backend {
            Win1x3xBackend::MsDosExec(exec) => exec.real_ms_binaries_loaded(),
            Win1x3xBackend::Win3x(shell) => shell.real_ms_binaries_loaded(),
        }
    }

    pub fn boot_report(&self) -> BootReport {
        let (kernel_name, tiled) = match &self.backend {
            Win1x3xBackend::MsDosExec(exec) => (
                "KERNEL.EXE (Real Mode Rust)".to_string(),
                exec.era() == Win1x2xEra::Win101,
            ),
            Win1x3xBackend::Win3x(shell) => (
                shell.kernel.mode().kernel_binary_name().to_string(),
                false,
            ),
        };
        BootReport {
            version: self.version,
            shell_name: self.version.shell_name().to_string(),
            kernel_name,
            tiled_window_manager: tiled,
            real_ms_binaries_loaded: self.real_ms_binaries_loaded(),
            booted: !self.shutdown_complete,
        }
    }

    pub fn msdos_exec(&self) -> Option<&MsDosExecutive> {
        match &self.backend {
            Win1x3xBackend::MsDosExec(exec) => Some(exec),
            Win1x3xBackend::Win3x(_) => None,
        }
    }

    pub fn msdos_exec_mut(&mut self) -> Option<&mut MsDosExecutive> {
        match &mut self.backend {
            Win1x3xBackend::MsDosExec(exec) => Some(exec),
            Win1x3xBackend::Win3x(_) => None,
        }
    }

    pub fn win3x(&self) -> Option<&Win3xShellRuntime> {
        match &self.backend {
            Win1x3xBackend::Win3x(shell) => Some(shell),
            Win1x3xBackend::MsDosExec(_) => None,
        }
    }

    pub fn win3x_mut(&mut self) -> Option<&mut Win3xShellRuntime> {
        match &mut self.backend {
            Win1x3xBackend::Win3x(shell) => Some(shell),
            Win1x3xBackend::MsDosExec(_) => None,
        }
    }

    /// Launches an application or shell utility across either Win 1.x/2.x or Win 3.x.
    pub fn launch_app(&mut self, target: &str) -> Result<String, String> {
        if self.shutdown_complete {
            return Err("Runtime is already shut down".to_string());
        }
        match &mut self.backend {
            Win1x3xBackend::MsDosExec(exec) => match exec.exec_file(FileCommand::Run {
                command_line: target.to_string(),
                minimized: false,
            })? {
                FileCommandOutcome::Launched { window_id, app } => {
                    Ok(format!("window={window_id} app={app}"))
                }
                _ => Err("Unexpected file command outcome".to_string()),
            },
            Win1x3xBackend::Win3x(shell) => {
                let htask = shell.launch_component(target)?;
                Ok(format!("htask={htask:#x} app={}", target.to_ascii_uppercase()))
            }
        }
    }

    /// Ends the Windows session cleanly.
    pub fn shutdown(&mut self) -> bool {
        if self.shutdown_complete {
            return false;
        }
        match &mut self.backend {
            Win1x3xBackend::MsDosExec(exec) => {
                let _ = exec.exec_special(SpecialCommand::EndSession);
            }
            Win1x3xBackend::Win3x(shell) => {
                shell.progman.exit_requested = true;
                if let Some(dos) = shell.dos_prompt.as_mut() {
                    dos.active = false;
                }
            }
        }
        self.shutdown_complete = true;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use krnl286_386::{
        dde_msg, heap_flags, ne_seg_flags, parse_ne_header, Kernel16, KernelMode, NeExport,
        OleServerEntry, OleVersion, TaskState, Win3xVersion,
    };
    use msdos_exec::{
        CalcOp, FileCommand, FileCommandOutcome, FileKind, InboxAppInstance, InboxAppKind,
        MsDosExecutive, SpecialCommand, SplitOrientation, ViewCommand, ViewFormat, Win1x2xEra,
        WindowState, WIN101_ICON_AREA_HEIGHT,
    };

    fn build_minimal_ne_image() -> Vec<u8> {
        let mut buf = vec![0u8; 0x200];
        // MZ header + e_lfanew = 0x80
        buf[0..2].copy_from_slice(b"MZ");
        buf[0x3C..0x40].copy_from_slice(&0x80u32.to_le_bytes());

        // NE header at 0x80
        let ne = 0x80;
        buf[ne..ne + 2].copy_from_slice(b"NE");
        buf[ne + 0x02] = 5; // linker major
        buf[ne + 0x03] = 10; // linker minor
        buf[ne + 0x0C..ne + 0x0E].copy_from_slice(&0x0302u16.to_le_bytes()); // module flags (EXE)
        buf[ne + 0x14..ne + 0x16].copy_from_slice(&0x0010u16.to_le_bytes()); // entry IP
        buf[ne + 0x16..ne + 0x18].copy_from_slice(&0x0001u16.to_le_bytes()); // entry CS
        buf[ne + 0x1C..ne + 0x1E].copy_from_slice(&2u16.to_le_bytes()); // 2 segments
        buf[ne + 0x22..ne + 0x24].copy_from_slice(&0x0040u16.to_le_bytes()); // seg table offset
        buf[ne + 0x32..ne + 0x34].copy_from_slice(&4u16.to_le_bytes()); // align shift = 16 bytes
        buf[ne + 0x3E..ne + 0x40].copy_from_slice(&0x030Au16.to_le_bytes()); // Win 3.1

        // Segment 1 (CODE, PRELOAD, MOVEABLE) at sector 0x10 (offset 0x100), len 16
        let seg_tbl = ne + 0x40;
        buf[seg_tbl..seg_tbl + 2].copy_from_slice(&0x0010u16.to_le_bytes());
        buf[seg_tbl + 2..seg_tbl + 4].copy_from_slice(&16u16.to_le_bytes());
        let code_flags = ne_seg_flags::MOVEABLE | ne_seg_flags::PRELOAD | ne_seg_flags::DISCARDABLE;
        buf[seg_tbl + 4..seg_tbl + 6].copy_from_slice(&code_flags.to_le_bytes());
        buf[seg_tbl + 6..seg_tbl + 8].copy_from_slice(&64u16.to_le_bytes());

        // Segment 2 (DATA, MOVEABLE) at sector 0x12 (offset 0x120), len 32
        let s2 = seg_tbl + 8;
        buf[s2..s2 + 2].copy_from_slice(&0x0012u16.to_le_bytes());
        buf[s2 + 2..s2 + 4].copy_from_slice(&32u16.to_le_bytes());
        let data_flags = ne_seg_flags::DATA | ne_seg_flags::MOVEABLE;
        buf[s2 + 4..s2 + 6].copy_from_slice(&data_flags.to_le_bytes());
        buf[s2 + 6..s2 + 8].copy_from_slice(&128u16.to_le_bytes());

        // Code bytes at 0x100
        buf[0x100..0x104].copy_from_slice(&[0xB8, 0x00, 0x4C, 0xCD]);
        buf
    }

    #[test]
    fn boot_all_five_windows_versions_zero_real_ms_binaries() {
        let versions = [
            (Win1x3xVersion::Win101, "MSDOS.EXE", true),
            (Win1x3xVersion::Win203, "MSDOS.EXE", false),
            (Win1x3xVersion::Win30, "PROGMAN.EXE", false),
            (Win1x3xVersion::Win31, "PROGMAN.EXE", false),
            (Win1x3xVersion::Win311, "PROGMAN.EXE", false),
        ];
        for (ver, expected_shell, expected_tiled) in versions {
            let mut rt = Win1x3xRuntime::boot(ver);
            let report = rt.boot_report();
            assert_eq!(report.version, ver);
            assert_eq!(report.shell_name, expected_shell);
            assert_eq!(report.tiled_window_manager, expected_tiled);
            assert_eq!(report.real_ms_binaries_loaded, 0);
            assert!(report.booted);
            assert!(rt.launch_app("CLOCK.EXE").is_ok());
            assert_eq!(rt.real_ms_binaries_loaded(), 0);
            assert!(rt.shutdown());
            assert!(!rt.boot_report().booted);
        }
    }

    #[test]
    fn win101_tiled_window_manager_non_overlapping_and_icon_area() {
        let mut exec = MsDosExecutive::new(Win1x2xEra::Win101, 640, 350);
        let clock_id = exec.launch_inbox_app(InboxAppKind::Clock, false, Some(SplitOrientation::Vertical));
        let calc_id = exec.launch_inbox_app(InboxAppKind::Calc, false, Some(SplitOrientation::Horizontal));
        let note_id = exec.launch_inbox_app(InboxAppKind::Notepad, true, None);

        assert!(exec.verify_tiled_non_overlapping());
        assert_eq!(exec.icon_area_windows(), &[note_id]);
        let note_win = exec.windows().get(&note_id).unwrap();
        assert_eq!(note_win.state, WindowState::Iconized);
        assert_eq!(note_win.rect.y, 350 - WIN101_ICON_AREA_HEIGHT);

        // Win 1.01 rejects arbitrary overlapping moves.
        assert!(exec.move_window(clock_id, 10, 10).is_err());

        // Iconizing a tiled window collapses its split and adds it to the bottom icon area.
        exec.iconize_window(calc_id).unwrap();
        assert_eq!(exec.icon_area_windows(), &[note_id, calc_id]);
        assert!(exec.verify_tiled_non_overlapping());

        // Restoring returns it to a non-overlapping tiled pane.
        exec.restore_window(calc_id).unwrap();
        assert!(exec.verify_tiled_non_overlapping());
        assert_eq!(exec.icon_area_windows(), &[note_id]);
    }

    #[test]
    fn win203_overlapping_window_manager_zorder_move_resize_zoom() {
        let mut exec = MsDosExecutive::new(Win1x2xEra::Win203, 640, 480);
        let shell_id = exec.shell_window_id();
        let w1 = exec.launch_inbox_app(InboxAppKind::Write, false, None);
        let w2 = exec.launch_inbox_app(InboxAppKind::Paint, false, None);

        // Windows overlap in Win 2.03 mode.
        let r1 = exec.windows().get(&w1).unwrap().rect;
        let r2 = exec.windows().get(&w2).unwrap().rect;
        assert!(r1.overlaps(&r2));

        exec.move_window(w1, 40, 50).unwrap();
        exec.resize_window(w1, 300, 220).unwrap();
        exec.bring_to_front(shell_id).unwrap();
        assert!(exec.windows()[&shell_id].z_order > exec.windows()[&w2].z_order);

        exec.zoom_window(w1).unwrap();
        assert_eq!(exec.windows()[&w1].state, WindowState::Zoomed);
        assert_eq!(exec.windows()[&w1].rect.width, 640);

        exec.restore_window(w1).unwrap();
        assert_eq!(exec.windows()[&w1].state, WindowState::Normal);
        assert_eq!(exec.windows()[&w1].rect.width, 300);
        assert_eq!(exec.windows()[&w1].rect.height, 220);
    }

    #[test]
    fn msdos_exec_file_menu_all_commands() {
        let mut exec = MsDosExecutive::new(Win1x2xEra::Win101, 640, 350);

        let run_out = exec
            .exec_file(FileCommand::Run {
                command_line: "CALC.EXE".to_string(),
                minimized: false,
            })
            .unwrap();
        assert!(matches!(run_out, FileCommandOutcome::Launched { .. }));

        let load_out = exec
            .exec_file(FileCommand::Load {
                program: "CLOCK.EXE".to_string(),
            })
            .unwrap();
        if let FileCommandOutcome::Launched { window_id, .. } = load_out {
            assert_eq!(exec.windows()[&window_id].state, WindowState::Iconized);
        } else {
            panic!("expected Launched");
        }

        exec.exec_file(FileCommand::Copy {
            source: "README.TXT".to_string(),
            dest: "NOTES.TXT".to_string(),
        })
        .unwrap();

        let info = exec
            .exec_file(FileCommand::GetInfo {
                target: "NOTES.TXT".to_string(),
            })
            .unwrap();
        if let FileCommandOutcome::Info(fi) = info {
            assert_eq!(fi.name, "NOTES.TXT");
            assert_eq!(fi.kind, FileKind::Document);
        } else {
            panic!("expected Info");
        }

        exec.exec_file(FileCommand::Print {
            target: "NOTES.TXT".to_string(),
        })
        .unwrap();
        assert_eq!(exec.print_queue(), &["NOTES.TXT"]);

        exec.exec_file(FileCommand::Rename {
            old_name: "NOTES.TXT".to_string(),
            new_name: "ARCHIVE.TXT".to_string(),
        })
        .unwrap();
        assert!(exec.active_volume().entries.contains_key("ARCHIVE.TXT"));

        exec.exec_file(FileCommand::Delete {
            target: "ARCHIVE.TXT".to_string(),
        })
        .unwrap();
        assert!(!exec.active_volume().entries.contains_key("ARCHIVE.TXT"));
    }

    #[test]
    fn msdos_exec_view_menu_filters_sorts_and_formats() {
        let mut exec = MsDosExecutive::new(Win1x2xEra::Win101, 640, 350);

        exec.exec_view(ViewCommand::Programs);
        let progs = exec.list_visible_entries();
        assert!(progs.iter().all(|e| e.kind() == FileKind::Program));
        assert!(progs.iter().any(|e| e.name == "REVERSI.EXE"));

        exec.exec_view(ViewCommand::Partial("C*.EXE".to_string()));
        let c_exes: Vec<String> = exec.list_visible_entries().into_iter().map(|e| e.name).collect();
        assert_eq!(
            c_exes,
            vec!["CALC.EXE", "CALENDAR.EXE", "CARDFILE.EXE", "CLOCK.EXE"]
        );

        exec.exec_view(ViewCommand::All);
        exec.exec_view(ViewCommand::BySize);
        let by_size = exec.list_visible_entries();
        assert_eq!(by_size[0].name, "WRITE.EXE");

        exec.exec_view(ViewCommand::ByKind);
        let by_kind = exec.list_visible_entries();
        assert_eq!(by_kind[0].kind(), FileKind::Directory);

        exec.exec_view(ViewCommand::Long);
        assert_eq!(exec.view_settings().format, ViewFormat::Long);
        let rows = exec.format_visible_listing();
        assert!(rows.iter().any(|r| r.contains("<DIR>")));
    }

    #[test]
    fn msdos_exec_special_menu_commands() {
        let mut exec = MsDosExecutive::new(Win1x2xEra::Win203, 640, 480);

        exec.exec_special(SpecialCommand::CreateDirectory {
            name: "DOCS".to_string(),
        })
        .unwrap();
        assert!(exec.active_volume().entries["DOCS"].is_dir);

        exec.exec_special(SpecialCommand::ChangeVolumeName {
            label: "WIN203DISK".to_string(),
        })
        .unwrap();
        assert_eq!(exec.active_volume().label, "WIN203DISK");

        exec.exec_special(SpecialCommand::FormatDataDisk {
            drive: 'A',
            label: "BACKUP".to_string(),
        })
        .unwrap();
        assert_eq!(exec.volume('A').unwrap().label, "BACKUP");
        assert!(!exec.volume('A').unwrap().bootable_system);

        exec.exec_special(SpecialCommand::MakeSystemDisk { drive: 'A' })
            .unwrap();
        let a_vol = exec.volume('A').unwrap();
        assert!(a_vol.bootable_system);
        assert!(a_vol.entries.contains_key("IO.SYS"));
        assert!(a_vol.entries.contains_key("MSDOS.SYS"));
        assert!(a_vol.entries.contains_key("COMMAND.COM"));

        exec.exec_special(SpecialCommand::EndSession).unwrap();
        assert!(exec.session_ended());
        assert!(exec.windows().is_empty());
    }

    #[test]
    fn classic_inbox_apps_all_nine_launch_and_operate() {
        let mut exec = MsDosExecutive::new(Win1x2xEra::Win203, 640, 480);
        let all_nine = [
            InboxAppKind::Clock,
            InboxAppKind::Calc,
            InboxAppKind::Notepad,
            InboxAppKind::Reversi,
            InboxAppKind::Paint,
            InboxAppKind::Write,
            InboxAppKind::Cardfile,
            InboxAppKind::Calendar,
            InboxAppKind::Terminal,
        ];
        let mut ids = Vec::new();
        for kind in all_nine {
            let id = exec.launch_inbox_app(kind, false, None);
            assert_eq!(exec.inbox_app(id).unwrap().kind(), kind);
            ids.push((kind, id));
        }

        // Exercise Calculator arithmetic.
        let calc_id = ids.iter().find(|(k, _)| *k == InboxAppKind::Calc).unwrap().1;
        let calc = exec.inbox_app_mut(calc_id).unwrap();
        assert_eq!(calc.calc_apply(CalcOp::Add, 42).unwrap(), 42);
        assert_eq!(calc.calc_apply(CalcOp::Mul, 2).unwrap(), 84);
        assert!(calc.calc_apply(CalcOp::Div, 0).is_err());

        // Exercise Reversi initial 4-piece board.
        let rev_id = ids.iter().find(|(k, _)| *k == InboxAppKind::Reversi).unwrap().1;
        if let InboxAppInstance::Reversi { board, .. } = exec.inbox_app(rev_id).unwrap() {
            assert_ne!(board[3][3], msdos_exec::ReversiCell::Empty);
            assert_ne!(board[3][4], msdos_exec::ReversiCell::Empty);
        } else {
            panic!("expected Reversi");
        }
    }

    #[test]
    fn krnl_ne_header_parser_and_segment_loader() {
        let img = build_minimal_ne_image();
        let (info, segs) = parse_ne_header(&img).unwrap();
        assert_eq!(info.seg_count, 2);
        assert_eq!(info.expected_win_ver, 0x030A);
        assert!(!info.is_dll);
        assert_eq!(segs.len(), 2);
        assert!(segs[0].loaded);
        assert_eq!(&segs[0].data[0..4], &[0xB8, 0x00, 0x4C, 0xCD]);
        assert!(!segs[1].loaded);

        let mut kernel = Kernel16::new(Win3xVersion::Win31, KernelMode::Enhanced386);
        let hmod = kernel
            .load_ne_image(
                "TESTAPP",
                &img,
                vec![NeExport {
                    ordinal: 1,
                    name: "WINMAIN".to_string(),
                    segment: 1,
                    offset: 0x0010,
                }],
            )
            .unwrap();
        let module = kernel.get_module(hmod).unwrap();
        assert_eq!(module.name, "TESTAPP");
        assert!(module.segments[0].selector != 0);
        assert!(module.find_export_by_name("WINMAIN").is_some());
        assert_eq!(kernel.real_ms_binaries_loaded(), 0);
    }

    #[test]
    fn krnl_cooperative_multitasking_yield_wait_event_post_app_message() {
        let mut kernel = Kernel16::new(Win3xVersion::Win30, KernelMode::Standard286);
        let m1 = kernel.register_builtin_ne_module("APP1", "App 1", false, vec![], vec![]);
        let m2 = kernel.register_builtin_ne_module("APP2", "App 2", false, vec![], vec![]);
        let t1 = kernel.create_task("APP1", m1);
        let t2 = kernel.create_task("APP2", m2);

        assert_eq!(kernel.current_task(), Some(t1));
        assert_eq!(kernel.yield_task(), Some(t2));
        assert_eq!(kernel.yield_task(), Some(t1));

        // WaitEvent with no pending events blocks t1 and schedules t2.
        assert!(!kernel.wait_event(t1).unwrap());
        assert_eq!(kernel.task(t1).unwrap().state, TaskState::WaitingEvent);
        assert_eq!(kernel.current_task(), Some(t2));

        // PostAppMessage wakes t1 and delivers the message.
        kernel.post_app_message(t1, 0x0010, 0x0111, 42, 0xCAFE).unwrap();
        assert_eq!(kernel.task(t1).unwrap().state, TaskState::Ready);
        let msg = kernel.get_app_message(t1).unwrap();
        assert_eq!(msg.msg, 0x0111);
        assert_eq!(msg.wparam, 42);
        assert_eq!(msg.lparam, 0xCAFE);
    }

    #[test]
    fn krnl_global_and_local_heap_fixed_moveable_discardable() {
        let mut kernel = Kernel16::new(Win3xVersion::Win31, KernelMode::Enhanced386);

        let h_fixed = kernel
            .global_heap
            .alloc(heap_flags::FIXED | heap_flags::ZEROINIT, 64)
            .unwrap();
        let h_move = kernel
            .global_heap
            .alloc(heap_flags::MOVEABLE | heap_flags::ZEROINIT, 128)
            .unwrap();
        let h_disc = kernel
            .global_heap
            .alloc(heap_flags::MOVEABLE | heap_flags::DISCARDABLE, 256)
            .unwrap();

        kernel.global_heap.write_bytes(h_move, 0, b"WIN31").unwrap();
        assert_eq!(kernel.global_heap.read_bytes(h_move, 0, 5).unwrap(), b"WIN31");

        // Locking prevents discard.
        let addr = kernel.global_heap.lock(h_disc).unwrap();
        assert!(addr >= 0x0010_0000);
        assert!(!kernel.global_heap.discard(h_disc).unwrap());
        kernel.global_heap.unlock(h_disc).unwrap();

        // Compacting with reclaim_discardable discards unlocked discardable handle.
        let reclaimed = kernel.global_heap.compact(true);
        assert_eq!(reclaimed, 256);
        assert!(kernel.global_heap.get_block(h_disc).unwrap().discarded);
        assert!(kernel.global_heap.lock(h_disc).is_err());

        // Local heap allocation and realloc.
        let l_handle = kernel
            .local_heap
            .alloc(heap_flags::MOVEABLE | heap_flags::ZEROINIT, 32)
            .unwrap();
        kernel.local_heap.realloc(l_handle, 96, None).unwrap();
        assert_eq!(kernel.local_heap.get_block(l_handle).unwrap().size, 96);
        kernel.global_heap.free(h_fixed).unwrap();
    }

    #[test]
    fn krnl_profile_strings_win_ini_and_system_ini() {
        let mut kernel = Kernel16::new(Win3xVersion::Win311, KernelMode::Enhanced386);
        assert_eq!(
            kernel.get_private_profile_string("SYSTEM.INI", "boot", "shell", ""),
            "progman.exe"
        );
        assert_eq!(
            kernel.get_private_profile_string("SYSTEM.INI", "boot", "kernel", ""),
            "KRNL386.EXE"
        );

        kernel.write_profile_string("Desktop", "Wallpaper", Some("CHESS.BMP"));
        assert_eq!(
            kernel.get_profile_string("desktop", "wallpaper", "(None)"),
            "CHESS.BMP"
        );

        kernel.write_profile_string("Desktop", "Wallpaper", None);
        assert_eq!(
            kernel.get_profile_string("Desktop", "Wallpaper", "(None)"),
            "(None)"
        );
    }

    #[test]
    fn krnl_dde_and_ole_10_20_server_table() {
        let mut kernel = Kernel16::new(Win3xVersion::Win31, KernelMode::Enhanced386);
        kernel.dde.register_server("EXCEL", "SYSTEM", 0x0204);

        let conv = kernel.dde.initiate(0x0200, "EXCEL", "SYSTEM").unwrap();
        kernel.dde.execute(conv, "[OPEN(\"BUDGET.XLS\")]").unwrap();
        kernel
            .dde
            .send_data(conv, "R1C1", b"1024".to_vec())
            .unwrap();
        assert_eq!(kernel.dde.request_data(conv, "R1C1").unwrap(), b"1024");
        kernel.dde.terminate(conv).unwrap();

        let log = &kernel.dde.conversation(conv).unwrap().message_log;
        assert_eq!(log[0].0, dde_msg::WM_DDE_INITIATE);
        assert!(log.iter().any(|(m, _)| *m == dde_msg::WM_DDE_EXECUTE));
        assert!(log.iter().any(|(m, _)| *m == dde_msg::WM_DDE_DATA));
        assert_eq!(log.last().unwrap().0, dde_msg::WM_DDE_TERMINATE);

        // Verify OLE 1.0 and OLE 2.0 server registrations.
        assert_eq!(
            kernel.ole.lookup_prog_id("PBrush").unwrap().version,
            OleVersion::Ole10
        );
        assert_eq!(
            kernel.ole.lookup_prog_id("Paint.Picture").unwrap().version,
            OleVersion::Ole20
        );
        kernel.ole.register_server(OleServerEntry {
            class_id: "{00020900-0000-0000-C000-000000000046}".to_string(),
            prog_id: "Word.Document.6".to_string(),
            friendly_name: "Microsoft Word 6.0 Document".to_string(),
            server_exe: "WINWORD.EXE".to_string(),
            version: OleVersion::Ole20,
            verbs: vec!["Edit".to_string(), "Open".to_string()],
            active_objects: 0,
        });
        assert_eq!(kernel.ole.activate_object("Word.Document.6").unwrap(), 1);
        assert_eq!(kernel.ole.release_object("Word.Document.6").unwrap(), 0);
    }

    #[test]
    fn win3x_shell_progman_dde_winfile_and_control_panel() {
        let mut rt = Win1x3xRuntime::boot(Win1x3xVersion::Win311);
        let shell = rt.win3x_mut().unwrap();

        // PROGMAN DDE group and item creation.
        let installer_task = shell.launch_component("SETUP.EXE").unwrap();
        shell
            .progman_dde_execute(installer_task, "[CreateGroup(vibeOS Tools)]")
            .unwrap();
        shell
            .progman_dde_execute(installer_task, "[AddItem(SYSEDIT.EXE,System Editor)]")
            .unwrap();
        assert!(shell.progman.groups.contains_key("vibeOS Tools"));
        assert_eq!(shell.progman.groups["vibeOS Tools"].items.len(), 1);

        // WINFILE operations and WIN.INI association lookup.
        shell.launch_component("WINFILE.EXE").unwrap();
        shell.winfile.mkdir("C:\\WORK").unwrap();
        shell
            .winfile
            .copy_file("C:\\WINDOWS\\README.TXT", "C:\\WORK\\README.TXT")
            .unwrap();
        assert!(shell.winfile.exists("C:\\WORK\\README.TXT"));
        assert_eq!(
            shell
                .winfile
                .resolve_association(&shell.kernel, "C:\\WORK\\README.TXT")
                .as_deref(),
            Some("notepad.exe ^.txt")
        );

        // CONTROL.EXE writes directly to WIN.INI / SYSTEM.INI / CONTROL.INI.
        shell.launch_component("CONTROL.EXE").unwrap();
        assert!(shell.control.applets.iter().any(|a| a == "Network"));
        assert!(shell.control.applets.iter().any(|a| a == "386 Enhanced"));
        shell
            .control
            .set_desktop_wallpaper(&mut shell.kernel, "CARS.BMP", true);
        shell
            .control
            .set_386_min_timeslice(&mut shell.kernel, 15)
            .unwrap();
        assert_eq!(
            shell.kernel.get_profile_string("Desktop", "Wallpaper", ""),
            "CARS.BMP"
        );
        assert_eq!(
            shell
                .kernel
                .get_private_profile_string("SYSTEM.INI", "386Enh", "MinTimeSlice", ""),
            "15"
        );
        assert_eq!(shell.real_ms_binaries_loaded(), 0);
    }

    #[test]
    fn win3x_shell_pifedit_sysedit_and_dosprmpt_pif() {
        let mut rt = Win1x3xRuntime::boot(Win1x3xVersion::Win31);
        let shell = rt.win3x_mut().unwrap();

        // PIFEDIT modifies DOSPRMPT.PIF settings.
        shell.launch_component("PIFEDIT.EXE").unwrap();
        let mut pif = shell.pifedit.get("DOSPRMPT.PIF").unwrap().clone();
        pif.xms_limit_kb = 2048;
        pif.windowed = true;
        shell.pifedit.save(pif);

        // DOSPRMPT.PIF boots a Rust-native DOS VM with updated PIF settings.
        shell.launch_component("DOSPRMPT.PIF").unwrap();
        let dos = shell.dos_prompt.as_mut().unwrap();
        assert_eq!(dos.xms_kb, 2048);
        assert!(dos.run_command("VER", &shell.winfile).contains("6.22"));
        assert!(dos.run_command("MEM", &shell.winfile).contains("2048K"));
        assert!(dos
            .run_command("DIR C:\\WINDOWS", &shell.winfile)
            .contains("PROGMAN.EXE"));
        dos.run_command("EXIT", &shell.winfile);
        assert!(!dos.active);

        // SYSEDIT edits all four system files and syncs WIN.INI / SYSTEM.INI back to Kernel16.
        shell.launch_component("SYSEDIT.EXE").unwrap();
        assert!(shell.sysedit.autoexec_bat.contains("PATH"));
        assert!(shell.sysedit.config_sys.contains("HIMEM.SYS"));
        shell.sysedit.win_ini.push_str("\r\n[Custom]\r\nMode=Rust\r\n");
        shell.sysedit.save_to_kernel(&mut shell.kernel);
        assert_eq!(
            shell.kernel.get_profile_string("Custom", "Mode", ""),
            "Rust"
        );
        assert_eq!(shell.real_ms_binaries_loaded(), 0);
    }
}
