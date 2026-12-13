//! Authentic 1:1 Windows Shell Dialogs across all editions (`Win31` through
//! `Win11`).
//!
//! Zero external dependencies, `#![forbid(unsafe_code)]`, and clean on both
//! native targets and `wasm32-unknown-unknown` with `-D warnings`.
//!
//! Implements:
//! 1. Run Dialog (`Win+R` / `shell32.dll!RunFileDlg`)
//! 2. File / Folder / Drive Properties Sheet (`SHObjectProperties`)
//! 3. Folder Options Dialog (`rundll32 shell32.dll,Options_RunDLL 0`)
//! 4. About Windows (`winver.exe` / `ShellAboutW`)
//! 5. Taskbar and Start Menu Properties
//! 6. Display Properties (`desk.cpl`)
//! 7. Shut Down Windows (`Alt+F4` on Desktop) and Windows XP Log Off

#![forbid(unsafe_code)]

pub mod about_windows;
pub mod display_properties;
pub mod edition;
pub mod folder_options;
pub mod properties_sheet;
pub mod run_dialog;
pub mod shutdown_dialog;
pub mod taskbar_properties;

pub use about_windows::{AboutWindowsDialog, WinverBannerStyle};
pub use display_properties::{
    ColorQuality, ColorSchemeKind, DisplayFontSize, DisplayPropertiesDialog,
    DisplayPropertiesTabId, DisplayResolution, DisplaySettingsState, DisplayThemePreset,
    ScreenSaverKind, VisualStyleKind, WallpaperPosition,
};
pub use edition::{
    format_bytes_with_commas, format_windows_size, size_on_disk, DialogButton, DialogButtonId,
    DialogLifecycle, WindowsEdition,
};
pub use folder_options::{
    BrowseFolderMode, ClickItemMode, ExplorerStartTarget, FolderOptionsDialog,
    FolderOptionsGeneral, FolderOptionsSearch, FolderOptionsTabId, FolderOptionsView,
    HiddenFilesVisibility, SearchScopeMode, ViewSettingKey,
};
pub use properties_sheet::{
    CompatibilityOsMode, CompatibilityTabState, DetailPropertyRow, DetailsTabState,
    DriveHardwareTabState, DriveKind, DriveQuotaTabState, DriveToolsTabState, FileAttributes,
    GeneralTabState, HardwareDeviceEntry, NtfsPermission, PermissionToggle, PreviousVersionEntry,
    PreviousVersionsTabState, PropertiesSheet, PropertiesTabId, ReducedColorMode,
    SecurityPrincipalAcl, SecurityTabState, ShellObjectKind,
};
pub use run_dialog::{
    expand_env_vars, resolve_run_command, split_command_line, RunCommandTarget, RunDialog,
    RunDialogError, RUN_MRU_MAX_ENTRIES,
};
pub use shutdown_dialog::{
    PowerAction, ShutdownDialogStyle, ShutdownOption, ShutdownWindowsDialog, XpLogOffDialog,
};
pub use taskbar_properties::{
    NotificationIconBehavior, NotificationIconEntry, StartMenuPowerAction, StartMenuStyle,
    TaskbarAlignment, TaskbarButtonCombine, TaskbarLocation, TaskbarPropertiesDialog,
    TaskbarPropertiesTabId, TaskbarSettingsState,
};

/// Unified handle for hosting any of the 7 standard Windows shell dialogs.
#[derive(Debug, Clone)]
pub enum ShellDialog {
    Run(RunDialog),
    Properties(PropertiesSheet),
    FolderOptions(FolderOptionsDialog),
    AboutWindows(AboutWindowsDialog),
    TaskbarProperties(TaskbarPropertiesDialog),
    DisplayProperties(DisplayPropertiesDialog),
    ShutdownWindows(ShutdownWindowsDialog),
    XpLogOff(XpLogOffDialog),
}

impl ShellDialog {
    /// Window caption bar title of the active shell dialog.
    pub fn title(&self) -> String {
        match self {
            Self::Run(d) => d.title().to_string(),
            Self::Properties(d) => d.title(),
            Self::FolderOptions(d) => d.title().to_string(),
            Self::AboutWindows(d) => d.title(),
            Self::TaskbarProperties(d) => d.title().to_string(),
            Self::DisplayProperties(d) => d.title().to_string(),
            Self::ShutdownWindows(d) => d.title().to_string(),
            Self::XpLogOff(d) => d.title().to_string(),
        }
    }

    /// Current modal lifecycle state.
    pub const fn lifecycle(&self) -> DialogLifecycle {
        match self {
            Self::Run(d) => d.lifecycle,
            Self::Properties(d) => d.lifecycle,
            Self::FolderOptions(d) => d.lifecycle,
            Self::AboutWindows(d) => d.lifecycle,
            Self::TaskbarProperties(d) => d.lifecycle,
            Self::DisplayProperties(d) => d.lifecycle,
            Self::ShutdownWindows(d) => d.lifecycle,
            Self::XpLogOff(d) => d.lifecycle,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_dialog_all_editions_prompt_mru_admin_and_commands() {
        assert_eq!(WindowsEdition::ALL.len(), 13);
        for edition in WindowsEdition::ALL {
            let mut dlg = RunDialog::with_mru(
                edition,
                vec!["notepad".to_string(), "calc".to_string()],
                true,
            );
            assert_eq!(dlg.title(), "Run");
            assert!(!dlg.prompt_text().is_empty());
            if edition.is_win16() {
                assert_eq!(dlg.input_label(), "Command Line:");
                assert!(dlg.shows_run_minimized_checkbox());
                assert_eq!(dlg.buttons().len(), 4);
            } else {
                assert_eq!(dlg.input_label(), "Open:");
                assert!(!dlg.shows_run_minimized_checkbox());
                assert_eq!(dlg.buttons().len(), 3);
            }

            if edition.supports_uac() {
                assert_eq!(
                    dlg.admin_privilege_notice(),
                    Some("This task will be created with administrative privileges.")
                );
            } else {
                assert_eq!(dlg.admin_privilege_notice(), None);
            }

            // Test MRU dropdown toggle and selection.
            dlg.toggle_mru_dropdown();
            assert!(dlg.mru_dropdown_open);
            assert!(dlg.select_mru(1));
            assert_eq!(dlg.input, "calc");
            assert!(!dlg.mru_dropdown_open);

            // Submit built-in commands, MMC snap-ins, URLs, UNC and drive paths.
            for cmd in [
                "cmd",
                "notepad",
                "calc",
                "control",
                "explorer",
                "taskmgr",
                "winver",
                "regedit",
                "msconfig",
            ] {
                dlg.set_input(cmd);
                let target = dlg.submit().expect("built-in command must resolve");
                assert!(matches!(target, RunCommandTarget::Executable { .. }));
                assert_eq!(dlg.mru_history[0], cmd);
            }

            dlg.set_input("services.msc");
            assert!(matches!(
                dlg.submit().unwrap(),
                RunCommandTarget::MmcSnapIn { ref snapin_name, .. } if snapin_name == "services.msc"
            ));

            dlg.set_input("devmgmt.msc");
            assert!(matches!(
                dlg.submit().unwrap(),
                RunCommandTarget::MmcSnapIn { ref snapin_name, .. } if snapin_name == "devmgmt.msc"
            ));

            dlg.set_input("https://example.com");
            assert_eq!(
                dlg.submit().unwrap(),
                RunCommandTarget::Url("https://example.com".to_string())
            );

            dlg.set_input("\\\\fileserver\\public");
            assert_eq!(
                dlg.submit().unwrap(),
                RunCommandTarget::UncPath("\\\\fileserver\\public".to_string())
            );

            dlg.set_input("C:\\Windows\\System32");
            assert_eq!(
                dlg.submit().unwrap(),
                RunCommandTarget::DriveOrFolderPath("C:\\Windows\\System32".to_string())
            );

            // Invalid command returns authentic Windows error text.
            dlg.set_input("nonexistent_xyz_binary");
            let err = dlg.submit().unwrap_err();
            assert!(err.message.contains("Windows cannot find 'nonexistent_xyz_binary'"));
        }
    }

    #[test]
    fn properties_sheet_files_executables_folders_and_drives_all_editions() {
        for edition in WindowsEdition::ALL {
            // 1. Executable file properties.
            let mut exe_sheet = PropertiesSheet::for_file(
                edition,
                "notepad.exe",
                "C:\\Windows\\System32",
                "Application (.exe)",
                "Windows Application",
                201_216,
                true,
            );
            assert_eq!(exe_sheet.title(), "notepad.exe Properties");
            assert!(exe_sheet.tabs.contains(&PropertiesTabId::General));
            assert_eq!(
                exe_sheet.tabs.contains(&PropertiesTabId::Security),
                edition.supports_ntfs_security()
            );
            assert_eq!(
                exe_sheet.tabs.contains(&PropertiesTabId::Compatibility),
                edition.supports_compatibility_tab()
            );
            assert_eq!(
                exe_sheet.tabs.contains(&PropertiesTabId::PreviousVersions),
                edition.supports_previous_versions()
            );

            assert!(exe_sheet.general.formatted_size().contains("201,216 bytes"));
            assert!(exe_sheet
                .general
                .formatted_size_on_disk()
                .contains("204,800 bytes"));

            // Verify Security ACL SIDs and Deny-overrides-Allow rules on NT editions.
            if let Some(sec) = exe_sheet.security.as_mut() {
                assert!(sec.principals.iter().any(|p| p.sid == "S-1-5-18"));
                assert!(sec.principals.iter().any(|p| p.sid == "S-1-5-32-544"));
                assert!(sec.principals.iter().any(|p| p.sid == "S-1-5-32-545"));
                let users = &mut sec.principals[2];
                assert!(users.is_effectively_allowed(NtfsPermission::Read));
                assert!(!users.is_effectively_allowed(NtfsPermission::Write));
                users.set_allow(NtfsPermission::FullControl, true);
                assert!(users.is_effectively_allowed(NtfsPermission::Write));
                users.set_deny(NtfsPermission::Write, true);
                assert!(!users.is_effectively_allowed(NtfsPermission::Write));
                assert!(!users.is_effectively_allowed(NtfsPermission::FullControl));
            }

            // Verify Compatibility modes on XP+.
            if let Some(compat) = exe_sheet.compatibility.as_mut() {
                assert!(compat.available_modes.contains(&CompatibilityOsMode::Win95));
                assert!(compat
                    .available_modes
                    .contains(&CompatibilityOsMode::Win98Me));
                if edition >= WindowsEdition::Win7 {
                    assert!(compat
                        .available_modes
                        .contains(&CompatibilityOsMode::WinXpSp3));
                }
                if edition >= WindowsEdition::Win10 {
                    assert!(compat.available_modes.contains(&CompatibilityOsMode::Win7));
                    assert!(compat.available_modes.contains(&CompatibilityOsMode::Win8));
                }
                compat.run_in_compat_mode = true;
                compat.run_as_administrator = true;
            }

            // Dirty/Apply/Cancel rollback check.
            exe_sheet.set_read_only(true);
            assert!(exe_sheet.dirty);
            exe_sheet.cancel();
            assert_eq!(exe_sheet.lifecycle, DialogLifecycle::Cancelled);
            assert!(!exe_sheet.general.attributes.read_only);

            // 2. Folder properties.
            let folder_sheet = PropertiesSheet::for_folder(
                edition,
                "Documents",
                "C:\\Users\\User",
                12_345_678,
                42,
                7,
            );
            assert_eq!(
                folder_sheet.general.formatted_contains().as_deref(),
                Some("42 Files, 7 Folders")
            );

            // 3. Fixed NTFS Drive properties (Tools, Hardware, Quota).
            let drive_sheet = PropertiesSheet::for_drive(
                edition,
                "Local Disk",
                'C',
                DriveKind::FixedLocal,
                "NTFS",
                40 * 1024 * 1024 * 1024,
                80 * 1024 * 1024 * 1024,
            );
            assert_eq!(drive_sheet.title(), "Local Disk (C:) Properties");
            assert_eq!(
                drive_sheet.general.drive_capacity_bytes(),
                Some(120 * 1024 * 1024 * 1024)
            );
            if !edition.is_win16() {
                assert!(drive_sheet.tabs.contains(&PropertiesTabId::Tools));
                assert!(drive_sheet.tools.is_some());
            }
            if edition >= WindowsEdition::Win2000 {
                assert!(drive_sheet.tabs.contains(&PropertiesTabId::Hardware));
                assert!(drive_sheet.tabs.contains(&PropertiesTabId::Quota));
                assert!(drive_sheet.hardware.is_some());
                assert!(drive_sheet.quota.is_some());
            }
        }
    }

    #[test]
    fn folder_options_all_editions_tabs_advanced_tree_and_defaults() {
        for edition in WindowsEdition::ALL {
            let mut dlg = FolderOptionsDialog::new(edition);
            assert!(dlg.tabs.contains(&FolderOptionsTabId::General));
            assert!(dlg.tabs.contains(&FolderOptionsTabId::View));
            assert_eq!(
                dlg.tabs.contains(&FolderOptionsTabId::Search),
                edition.supports_uac()
            );

            if edition >= WindowsEdition::Win10 {
                assert_eq!(dlg.title(), "File Explorer Options");
            }

            // Toggle key View Advanced Settings entries.
            assert!(dlg.view.get(ViewSettingKey::HideExtensionsForKnownFileTypes));
            assert!(dlg.view.get(ViewSettingKey::HideProtectedOperatingSystemFiles));
            dlg.set_view_setting(ViewSettingKey::HideExtensionsForKnownFileTypes, false);
            dlg.set_view_setting(ViewSettingKey::DisplayFullPathInTitleBar, true);
            dlg.set_view_setting(ViewSettingKey::UseCheckBoxesToSelectItems, true);
            dlg.set_view_setting(ViewSettingKey::HideProtectedOperatingSystemFiles, false);
            assert!(dlg.view.pending_protected_os_warning.is_some());

            dlg.set_hidden_files(HiddenFilesVisibility::Show);
            dlg.apply_to_folders();
            dlg.reset_folders();
            assert_eq!(dlg.view.applied_to_all_folders_count, 1);
            assert_eq!(dlg.view.reset_folders_count, 1);

            // Restore defaults on View tab.
            assert!(dlg.select_tab(FolderOptionsTabId::View));
            dlg.restore_defaults_current_tab();
            assert!(dlg.view.get(ViewSettingKey::HideExtensionsForKnownFileTypes));
            assert!(!dlg.view.get(ViewSettingKey::UseCheckBoxesToSelectItems));
            assert_eq!(dlg.view.hidden_files, HiddenFilesVisibility::DontShow);

            // Verify every ViewSettingKey has a non-empty authentic label.
            for key in ViewSettingKey::ALL {
                assert!(!key.label().is_empty());
            }

            dlg.accept();
            assert_eq!(dlg.lifecycle, DialogLifecycle::Accepted);
        }
    }

    #[test]
    fn about_windows_winver_all_editions() {
        for edition in WindowsEdition::ALL {
            let mut dlg = AboutWindowsDialog::new(edition);
            assert_eq!(dlg.title(), "About Windows");
            assert_eq!(dlg.banner_text(), edition.display_name());
            assert_eq!(dlg.product_line(), edition.product_name());
            assert_eq!(dlg.version_line(), edition.version_build_string());
            assert_eq!(dlg.copyright_line(), edition.copyright_notice());
            assert_eq!(dlg.license_holder, "User");
            assert_eq!(dlg.organization, "vibeOS");
            assert_eq!(dlg.buttons().len(), 1);
            assert_eq!(dlg.buttons()[0].label, "OK");

            if edition.supports_uac() {
                assert!(dlg.memory_line().is_none());
            } else {
                assert!(dlg.memory_line().is_some());
            }

            dlg.accept();
            assert_eq!(dlg.lifecycle, DialogLifecycle::Accepted);

            let custom = AboutWindowsDialog::shell_about(
                edition,
                "Program Manager",
                Some("vibeOS Shell".to_string()),
            );
            assert_eq!(custom.title(), "About Program Manager");
        }
    }

    #[test]
    fn taskbar_properties_all_editions() {
        for edition in WindowsEdition::ALL {
            let mut dlg = TaskbarPropertiesDialog::new(edition);
            assert!(!dlg.title().is_empty());
            assert_eq!(dlg.supports_desktop_peek(), edition.supports_desktop_peek());

            dlg.set_lock_taskbar(false);
            dlg.set_auto_hide(true);
            dlg.set_use_small_buttons(true);
            dlg.set_taskbar_buttons(TaskbarButtonCombine::NeverCombine);
            dlg.set_use_desktop_peek(false);
            assert!(dlg.dirty);

            // Location change: Win11 restricts to Bottom, all others allow Left/Top/Right/Bottom.
            let left_ok = dlg.set_taskbar_location(TaskbarLocation::Left);
            if edition == WindowsEdition::Win11 {
                assert!(!left_ok);
                assert_eq!(dlg.settings.taskbar_location, TaskbarLocation::Bottom);
            } else {
                assert!(left_ok);
                assert_eq!(dlg.settings.taskbar_location, TaskbarLocation::Left);
            }

            // Notification Area Customize.
            dlg.open_notification_customize();
            assert!(dlg.notification_customize_open);
            assert!(dlg.set_notification_icon_behavior(
                "volume",
                NotificationIconBehavior::HideIconAndNotifications
            ));
            dlg.close_notification_customize();
            assert!(!dlg.notification_customize_open);

            dlg.apply();
            assert!(!dlg.dirty);
            dlg.accept();
            assert_eq!(dlg.lifecycle, DialogLifecycle::Accepted);
        }
    }

    #[test]
    fn display_properties_desk_cpl_all_editions() {
        for edition in WindowsEdition::ALL {
            let mut dlg = DisplayPropertiesDialog::new(edition);
            assert_eq!(dlg.tabs.len(), 5);
            assert!(!dlg.themes.is_empty());
            assert!(!dlg.wallpapers.is_empty());
            assert!(!dlg.resolutions.is_empty());

            // Select XP theme and verify wallpaper + Luna Blue sync.
            assert!(dlg.select_theme("Windows XP"));
            assert_eq!(dlg.settings.wallpaper, "Bliss");
            assert_eq!(dlg.settings.visual_style, VisualStyleKind::XpLunaBlue);
            assert_eq!(dlg.settings.color_scheme, ColorSchemeKind::DefaultBlue);

            // Switch to Olive Green & Silver & Classic.
            dlg.set_visual_style(VisualStyleKind::XpLunaOliveGreen);
            assert_eq!(dlg.settings.color_scheme, ColorSchemeKind::OliveGreen);
            dlg.set_visual_style(VisualStyleKind::XpLunaSilver);
            assert_eq!(dlg.settings.color_scheme, ColorSchemeKind::Silver);
            dlg.set_visual_style(VisualStyleKind::WindowsClassic);
            assert_eq!(dlg.settings.color_scheme, ColorSchemeKind::WindowsStandard);

            // Screen saver configuration.
            dlg.set_screen_saver(ScreenSaverKind::Pipes3D);
            dlg.set_screen_saver_wait_minutes(15);
            dlg.set_screen_saver_password_protect(true);
            assert_eq!(dlg.settings.screen_saver, ScreenSaverKind::Pipes3D);
            assert_eq!(dlg.settings.screen_saver_wait_minutes, 15);
            assert!(dlg.settings.screen_saver_password_protect);

            // Resolution slider & color quality.
            assert!(dlg.set_resolution_index(2));
            assert_eq!(dlg.current_resolution(), DisplayResolution::new(1024, 768));
            if !edition.is_win16() {
                assert!(dlg.set_color_quality(ColorQuality::Bits16));
                assert_eq!(dlg.settings.color_quality.bpp(), 16);
                assert!(dlg.set_color_quality(ColorQuality::Bits32));
                assert_eq!(dlg.settings.color_quality.bpp(), 32);
            }

            // Wallpaper position era gating.
            assert!(dlg.set_wallpaper_position(WallpaperPosition::Center));
            assert_eq!(
                dlg.set_wallpaper_position(WallpaperPosition::Span),
                edition >= WindowsEdition::Win8
            );

            dlg.accept();
            assert_eq!(dlg.lifecycle, DialogLifecycle::Accepted);
        }
    }

    #[test]
    fn shutdown_dialog_era_exact_options_all_editions() {
        for edition in WindowsEdition::ALL {
            let mut dlg = ShutdownWindowsDialog::new(edition);
            assert!(!dlg.options.is_empty());
            assert!(!dlg.title().is_empty());

            match edition {
                WindowsEdition::Win31 => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::Win31ExitDialog);
                    assert_eq!(dlg.title(), "Exit Windows");
                    assert_eq!(dlg.confirm(), Some(PowerAction::ExitWindows));
                }
                WindowsEdition::Win95 | WindowsEdition::Win98 => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::Win9xRadioList);
                    assert!(dlg.select_action(PowerAction::RestartMsDos));
                    assert_eq!(dlg.confirm(), Some(PowerAction::RestartMsDos));
                }
                WindowsEdition::WinMe | WindowsEdition::WinNt4 => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::Win9xRadioList);
                    assert!(!dlg.select_action(PowerAction::RestartMsDos));
                    assert!(dlg.select_action(PowerAction::Restart));
                    assert_eq!(dlg.confirm(), Some(PowerAction::Restart));
                }
                WindowsEdition::Win2000 => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::Win2000Dropdown);
                    assert!(dlg.select_action(PowerAction::ShutDown));
                    assert_eq!(dlg.confirm(), Some(PowerAction::ShutDown));
                }
                WindowsEdition::WinXp => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::WinXpTurnOffButtons);
                    assert_eq!(dlg.title(), "Turn off computer");
                    assert_eq!(dlg.xp_standby_label(), "Stand By");
                    dlg.shift_held = true;
                    assert_eq!(dlg.xp_standby_label(), "Hibernate");
                    assert!(dlg.select_action(PowerAction::StandBy));
                    assert_eq!(dlg.confirm(), Some(PowerAction::Hibernate));

                    // Companion XP Log Off dialog.
                    let mut logoff = XpLogOffDialog::new(true);
                    assert_eq!(logoff.title(), "Log Off Windows");
                    assert_eq!(logoff.actions().len(), 2);
                    assert!(logoff.choose(PowerAction::SwitchUser));
                    assert_eq!(logoff.chosen_action, Some(PowerAction::SwitchUser));
                }
                WindowsEdition::WinVista | WindowsEdition::Win7 => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::ModernDropdown);
                    assert!(dlg.select_action(PowerAction::SwitchUser));
                    assert!(dlg.select_action(PowerAction::LogOff));
                    assert!(dlg.select_action(PowerAction::Sleep));
                    assert!(dlg.select_action(PowerAction::Restart));
                    assert!(dlg.select_action(PowerAction::ShutDown));
                    assert_eq!(dlg.confirm(), Some(PowerAction::ShutDown));
                }
                WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11 => {
                    assert_eq!(dlg.style, ShutdownDialogStyle::ModernDropdown);
                    assert!(dlg.select_action(PowerAction::SwitchUser));
                    assert!(dlg.select_action(PowerAction::SignOut));
                    assert!(dlg.select_action(PowerAction::Sleep));
                    assert!(dlg.select_action(PowerAction::Restart));
                    assert!(dlg.select_action(PowerAction::ShutDown));
                    assert_eq!(dlg.confirm(), Some(PowerAction::ShutDown));
                }
            }
        }
    }

    #[test]
    fn unified_shell_dialog_wrapper_smoke() {
        let wrapped = ShellDialog::AboutWindows(AboutWindowsDialog::new(WindowsEdition::Win11));
        assert_eq!(wrapped.title(), "About Windows");
        assert_eq!(wrapped.lifecycle(), DialogLifecycle::Open);
    }
}
