#![forbid(unsafe_code)]

//! Strict HWND allocation-order and handle-parity verifier.
//!
//! Enforces lockstep `CreateWindowEx` handle ordering, class names, parent relationships,
//! titles, window styles, extended styles, and handle counts against ground-truth NT 5.1
//! through Windows 11 traces when `VIBEOS_STRICT_HWND=1` is set.

pub mod traces;
pub mod verifier;

pub use traces::{
    app_launch_trace, shell_boot_trace, trace_for_exe, win32_styles, CoreApp, HwndAllocSpec,
    TitlePattern, WindowsEdition,
};
pub use verifier::{
    parse_strict_env_flag, strict_mode_enabled, Hwnd, HwndAllocator, HwndMismatch, MismatchKind,
    RecordedHwndCreate, StrictHwndVerifier, DEFAULT_BASE_HWND, DEFAULT_HWND_STRIDE,
};

/// Immediately panics with a `[STRICT HWND FREAKOUT]` diagnostic diff if `$verifier`
/// diverges from `$expected`.
#[macro_export]
macro_rules! assert_strict_match {
    ($verifier:expr, $expected:expr) => {
        ($verifier).assert_strict_or_panic($expected)
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_boot_conforms_across_all_editions() {
        for edition in WindowsEdition::ALL {
            let expected = shell_boot_trace(edition);
            let mut verifier = StrictHwndVerifier::new();
            let hwnds = verifier.replay_conforming_trace(&expected);

            assert_eq!(hwnds.len(), expected.len());
            assert_eq!(verifier.live_count(), expected.len());
            assert_strict_match!(verifier, &expected);

            for (i, spec) in expected.iter().enumerate() {
                assert_eq!(spec.seq_index, i, "non-contiguous seq_index in {edition}");
            }
        }

        assert_eq!(shell_boot_trace(WindowsEdition::Win2000).len(), 13);
        assert_eq!(shell_boot_trace(WindowsEdition::WinXp).len(), 13);
        assert_eq!(shell_boot_trace(WindowsEdition::Win7).len(), 14);
        assert_eq!(shell_boot_trace(WindowsEdition::Win81).len(), 14);
        assert_eq!(shell_boot_trace(WindowsEdition::Win10).len(), 15);
        assert_eq!(shell_boot_trace(WindowsEdition::Win11).len(), 15);

        let win10 = shell_boot_trace(WindowsEdition::Win10);
        assert_eq!(win10[13].class_name, "TrayShowDesktopButtonWClass");
        assert_eq!(win10[14].class_name, "TrayDummySearchControl");

        let win11 = shell_boot_trace(WindowsEdition::Win11);
        assert_eq!(win11[13].class_name, "TrayShowDesktopButtonWClass");
        assert_eq!(
            win11[14].class_name,
            "Windows.UI.Composition.DesktopWindowContentBridge"
        );
    }

    #[test]
    fn all_seven_core_exes_conform_across_editions() {
        let editions = [
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
            WindowsEdition::Win7,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ];

        for edition in editions {
            for app in CoreApp::ALL {
                let expected = app_launch_trace(app, edition);
                assert!(!expected.is_empty());

                let by_name = trace_for_exe(app.exe_name(), edition)
                    .expect("trace_for_exe must resolve every core app");
                assert_eq!(expected, by_name);

                let mut verifier = StrictHwndVerifier::new();
                verifier.replay_conforming_trace(&expected);
                assert_strict_match!(verifier, &expected);
            }
        }

        assert_eq!(
            app_launch_trace(CoreApp::Taskmgr, WindowsEdition::WinXp)[0].class_name,
            "#32770"
        );
        assert_eq!(
            app_launch_trace(CoreApp::Taskmgr, WindowsEdition::Win11)[0].class_name,
            "TaskManagerWindow"
        );
        assert_eq!(
            app_launch_trace(CoreApp::Taskmgr, WindowsEdition::Win11)[4].class_name,
            "DataGrid"
        );
        assert_eq!(
            app_launch_trace(CoreApp::Calc, WindowsEdition::WinXp)[0].class_name,
            "SciCalc"
        );
        assert_eq!(
            app_launch_trace(CoreApp::Calc, WindowsEdition::Win7)[0].class_name,
            "CalcFrame"
        );
        assert_eq!(
            app_launch_trace(CoreApp::Calc, WindowsEdition::Win11)[0].class_name,
            "ApplicationFrameWindow"
        );
    }

    #[test]
    fn out_of_order_allocation_triggers_mismatch() {
        let expected = app_launch_trace(CoreApp::Notepad, WindowsEdition::WinXp);
        let mut verifier = StrictHwndVerifier::new();

        let notepad = verifier.record_create(
            "Notepad",
            None,
            "Untitled - Notepad",
            win32_styles::WS_OVERLAPPEDWINDOW,
            win32_styles::WS_EX_NONE,
            "notepad.exe",
        );
        // Deliberately swap status bar (seq #2) ahead of Edit (seq #1).
        verifier.record_create(
            "msctls_statusbar32",
            Some(notepad),
            "",
            win32_styles::WS_CHILD | win32_styles::WS_CLIPSIBLINGS | win32_styles::WS_BORDER,
            win32_styles::WS_EX_NONE,
            "notepad.exe",
        );
        verifier.record_create(
            "Edit",
            Some(notepad),
            "",
            win32_styles::WS_CHILD | win32_styles::WS_VISIBLE | win32_styles::WS_VSCROLL,
            win32_styles::WS_EX_CLIENTEDGE,
            "notepad.exe",
        );

        let err = verifier
            .verify_against_trace(&expected)
            .expect_err("out-of-order children must fail verification");
        assert!(err.iter().any(|m| {
            m.seq_index == 1
                && matches!(
                    &m.kind,
                    MismatchKind::ClassMismatch {
                        expected: "Edit",
                        actual
                    } if actual == "msctls_statusbar32"
                )
        }));
    }

    #[test]
    #[should_panic(expected = "[STRICT HWND FREAKOUT] seq #3: expected class=\"SysHeader32\" parent=#2, got class=\"Button\" parent=#0")]
    fn wrong_class_and_parent_freaks_out_loudly() {
        let expected = shell_boot_trace(WindowsEdition::WinXp);
        let mut verifier = StrictHwndVerifier::new();

        let mut hwnds = Vec::new();
        for spec in &expected[..3] {
            let parent = spec.parent_seq.map(|p| hwnds[p]);
            let h = verifier.record_create(
                spec.class_name,
                parent,
                spec.title_pattern.sample_title(),
                spec.required_style_bits,
                spec.required_ex_style_bits,
                spec.owner_exe,
            );
            hwnds.push(h);
        }

        // seq #3 should be SysHeader32 with parent #2; inject Button with parent #0.
        verifier.record_create(
            "Button",
            Some(hwnds[0]),
            "Wrong",
            win32_styles::WS_CHILD | win32_styles::WS_CLIPSIBLINGS,
            win32_styles::WS_EX_NONE,
            "explorer.exe",
        );

        assert_strict_match!(verifier, &expected);
    }

    #[test]
    fn wrong_parent_hwnd_triggers_parent_mismatch() {
        let expected = app_launch_trace(CoreApp::Regedit, WindowsEdition::WinXp);
        let mut verifier = StrictHwndVerifier::new();

        let root = verifier.record_create(
            "RegEdit_RegEdit",
            None,
            "Registry Editor",
            win32_styles::WS_OVERLAPPEDWINDOW | win32_styles::WS_CLIPCHILDREN,
            win32_styles::WS_EX_NONE,
            "regedit.exe",
        );
        let _tree = verifier.record_create(
            "SysTreeView32",
            Some(root),
            "",
            win32_styles::WS_CHILD
                | win32_styles::WS_VISIBLE
                | win32_styles::WS_CLIPSIBLINGS
                | win32_styles::WS_TABSTOP,
            win32_styles::WS_EX_CLIENTEDGE,
            "regedit.exe",
        );
        let _list = verifier.record_create(
            "SysListView32",
            Some(root),
            "",
            win32_styles::WS_CHILD
                | win32_styles::WS_VISIBLE
                | win32_styles::WS_CLIPSIBLINGS
                | win32_styles::WS_TABSTOP,
            win32_styles::WS_EX_CLIENTEDGE,
            "regedit.exe",
        );
        // SysHeader32 must be parented to SysListView32 (#2), not RegEdit_RegEdit (#0).
        verifier.record_create(
            "SysHeader32",
            Some(root),
            "",
            win32_styles::WS_CHILD | win32_styles::WS_VISIBLE | win32_styles::WS_CLIPSIBLINGS,
            win32_styles::WS_EX_NONE,
            "regedit.exe",
        );
        verifier.record_create(
            "msctls_statusbar32",
            Some(root),
            "",
            win32_styles::WS_CHILD | win32_styles::WS_VISIBLE | win32_styles::WS_CLIPSIBLINGS,
            win32_styles::WS_EX_NONE,
            "regedit.exe",
        );

        let err = verifier
            .verify_against_trace(&expected)
            .expect_err("wrong parent HWND must fail verification");
        assert_eq!(err.len(), 1);
        assert_eq!(err[0].seq_index, 3);
        assert_eq!(
            err[0].kind,
            MismatchKind::ParentMismatch {
                expected: Some(2),
                actual: Some(0),
            }
        );
    }

    #[test]
    fn missing_sysheader32_triggers_mismatch_and_missing_tail() {
        let expected = shell_boot_trace(WindowsEdition::WinXp);
        let mut verifier = StrictHwndVerifier::new();

        // Replay shell boot while omitting seq #3 (SysHeader32).
        let mut hwnds = Vec::new();
        for spec in &expected {
            if spec.seq_index == 3 {
                hwnds.push(0);
                continue;
            }
            let parent = spec.parent_seq.map(|p| hwnds[p]);
            let h = verifier.record_create(
                spec.class_name,
                parent,
                spec.title_pattern.sample_title(),
                spec.required_style_bits,
                spec.required_ex_style_bits,
                spec.owner_exe,
            );
            hwnds.push(h);
        }

        let err = verifier
            .verify_against_trace(&expected)
            .expect_err("omitting SysHeader32 must fail verification");

        assert!(err.iter().any(|m| {
            m.seq_index == 3
                && matches!(
                    &m.kind,
                    MismatchKind::ClassMismatch {
                        expected: "SysHeader32",
                        actual
                    } if actual == "Shell_TrayWnd"
                )
        }));
        assert!(err.iter().any(|m| {
            m.seq_index == 12
                && matches!(
                    m.kind,
                    MismatchKind::MissingHwnd {
                        expected_class: "ToolbarWindow32",
                        expected_parent_seq: Some(11),
                    }
                )
        }));
    }

    #[test]
    fn extra_hwnd_and_style_bits_trigger_mismatches() {
        let expected = app_launch_trace(CoreApp::Cmd, WindowsEdition::Win10);
        let mut verifier = StrictHwndVerifier::new();

        // Omit WS_VSCROLL on ConsoleWindowClass, then allocate an extra child window.
        let console = verifier.record_create(
            "ConsoleWindowClass",
            None,
            "Command Prompt",
            win32_styles::WS_OVERLAPPEDWINDOW,
            win32_styles::WS_EX_NONE,
            "cmd.exe",
        );
        verifier.record_create(
            "Static",
            Some(console),
            "Unexpected",
            win32_styles::WS_CHILD,
            win32_styles::WS_EX_NONE,
            "cmd.exe",
        );

        let err = verifier
            .verify_against_trace(&expected)
            .expect_err("missing style bit and extra HWND must fail");

        assert!(err.iter().any(|m| {
            m.seq_index == 0
                && matches!(
                    m.kind,
                    MismatchKind::StyleBitsMissing {
                        missing,
                        ..
                    } if missing == win32_styles::WS_VSCROLL
                )
        }));
        assert!(err.iter().any(|m| {
            m.seq_index == 1
                && matches!(
                    &m.kind,
                    MismatchKind::ExtraHwnd {
                        actual_class,
                        actual_parent_seq: Some(0),
                        ..
                    } if actual_class == "Static"
                )
        }));
    }

    #[test]
    fn destroy_tracking_and_env_flag_parsing() {
        let expected = app_launch_trace(CoreApp::Notepad, WindowsEdition::Win11);
        let mut verifier = StrictHwndVerifier::new();
        let hwnds = verifier.replay_conforming_trace(&expected);

        assert_eq!(verifier.live_count(), 3);
        assert!(verifier.record_destroy(hwnds[2]));
        assert!(!verifier.record_destroy(hwnds[2]));
        assert_eq!(verifier.live_count(), 2);
        assert!(verifier.records()[2].destroyed);
        assert_strict_match!(verifier, &expected);

        assert!(parse_strict_env_flag("1"));
        assert!(parse_strict_env_flag("TRUE"));
        assert!(parse_strict_env_flag("yes"));
        assert!(parse_strict_env_flag("on"));
        assert!(!parse_strict_env_flag("0"));
        assert!(!parse_strict_env_flag("false"));
        assert!(!parse_strict_env_flag(""));
    }
}
