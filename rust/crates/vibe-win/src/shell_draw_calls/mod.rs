#![forbid(unsafe_code)]

//! Wave 218: Exact Windows Draw-Call Emitters for Explorer (`explorer.exe`),
//! Taskbar, Start Menu, Desktop, and Window Chrome across Classic (95/98/2000),
//! Windows XP Luna, Vista/7 Aero, and Windows 10/11.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.
//!
//! Submodules:
//! - [`draw_op`]: Self-contained `ShellDrawOp` GDI/UxTheme command enum and
//!   `ShellDrawStream` collector.
//! - [`explorer_draws`]: `emit_explorer_window_draws` for Explorer windows.
//! - [`taskbar_draws`]: `emit_taskbar_draws` for the Windows Taskbar, Quick
//!   Launch, TaskBand, TrayNotify, and Clock.
//! - [`startmenu_draws`]: `emit_start_menu_draws` for Classic, XP Luna 5-pane,
//!   Vista/7 Aero, and Windows 10/11 Start Menus.

extern crate alloc;

pub mod draw_op;
pub mod explorer_draws;
pub mod startmenu_draws;
pub mod taskbar_draws;

pub use draw_op::{
    Color, ControlVisualState, EdgeStyle, FrameControlType, GradientDir, Rect, ShellDrawOp,
    ShellDrawStream, ThemeClass, ThemePart, ThemeState, WindowsEdition, border_flags,
    frame_control_state, palette, text_flags,
};
pub use explorer_draws::{
    ExplorerColumn, ExplorerListItem, ExplorerTaskGroup, ExplorerTaskItem, ExplorerToolbarButton,
    ExplorerWindowState, emit_explorer_window_draws,
};
pub use startmenu_draws::{StartMenuEntry, StartMenuState, emit_start_menu_draws};
pub use taskbar_draws::{
    QuickLaunchIcon, TaskButtonState, TaskbarEdge, TaskbarState, TaskbarWindowButton,
    TrayIconItem, emit_taskbar_draws,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_clips_balanced(stream: &ShellDrawStream) {
        let mut depth: i32 = 0;
        for op in stream.ops() {
            match op {
                ShellDrawOp::SetClip { .. } => depth += 1,
                ShellDrawOp::ClearClip => {
                    depth -= 1;
                    assert!(depth >= 0, "ClearClip without matching SetClip");
                }
                _ => {}
            }
        }
        assert_eq!(depth, 0, "Unbalanced SetClip/ClearClip pair");
    }

    #[test]
    fn tmschema_part_and_state_ids_match_nt51() {
        assert_eq!(ThemePart::Caption.part_id(), 1);
        assert_eq!(ThemePart::FrameLeft.part_id(), 7);
        assert_eq!(ThemePart::CloseButton.part_id(), 18);
        assert_eq!(ThemePart::HeaderItem.part_id(), 1);
        assert_eq!(ThemePart::Pane.part_id(), 1);
        assert_eq!(ThemePart::StatusGripper.part_id(), 3);
        assert_eq!(ThemePart::BackgroundBottom.part_id(), 1);
        assert_eq!(ThemePart::TrayBackground.part_id(), 1);
        assert_eq!(ThemePart::ClockTime.part_id(), 1);
        assert_eq!(ThemePart::UserPane.part_id(), 1);
        assert_eq!(ThemePart::MorePrograms.part_id(), 2);
        assert_eq!(ThemePart::ProgList.part_id(), 4);
        assert_eq!(ThemePart::PlacesList.part_id(), 6);
        assert_eq!(ThemePart::Logoff.part_id(), 8);
        assert_eq!(ThemePart::LogoffButtons.part_id(), 9);
        assert_eq!(ThemePart::NormalGroupBackground.part_id(), 5);
        assert_eq!(ThemePart::NormalGroupHead.part_id(), 8);
        assert_eq!(ThemePart::SpecialGroupHead.part_id(), 12);

        assert_eq!(ThemeState::Default.state_id(), 0);
        assert_eq!(ThemeState::Normal.state_id(), 1);
        assert_eq!(ThemeState::Hot.state_id(), 2);
        assert_eq!(ThemeState::Pressed.state_id(), 3);
        assert_eq!(ThemeState::Disabled.state_id(), 4);
        assert_eq!(ThemeState::Checked.state_id(), 5);
    }

    #[test]
    fn xp_luna_explorer_emits_exact_z_order() {
        let state = ExplorerWindowState::default_xp_my_computer(Rect::from_xywh(40, 30, 800, 600));
        let mut stream = ShellDrawStream::new();
        emit_explorer_window_draws(&state, WindowsEdition::WinXpLuna, &mut stream);
        assert_clips_balanced(&stream);

        let idx_caption = stream
            .find_theme_bg_index(ThemeClass::Window, ThemePart::Caption)
            .expect("missing Window::Caption");
        let idx_frame_left = stream
            .find_theme_bg_index(ThemeClass::Window, ThemePart::FrameLeft)
            .expect("missing Window::FrameLeft");
        let idx_close = stream
            .find_theme_bg_index(ThemeClass::Window, ThemePart::CloseButton)
            .expect("missing Window::CloseButton");
        let idx_rebar = stream
            .find_theme_bg_index(ThemeClass::Rebar, ThemePart::Band)
            .expect("missing Rebar::Band");
        let idx_toolbar = stream
            .find_theme_bg_index(ThemeClass::Toolbar, ThemePart::SplitButton)
            .expect("missing Toolbar::SplitButton");
        let idx_combo = stream
            .find_theme_bg_index(ThemeClass::ComboBox, ThemePart::ComboDropdownButton)
            .expect("missing ComboBox::ComboDropdownButton");
        let idx_special_head = stream
            .find_theme_bg_index(ThemeClass::ExplorerBar, ThemePart::SpecialGroupHead)
            .expect("missing ExplorerBar::SpecialGroupHead");
        let idx_normal_head = stream
            .find_theme_bg_index(ThemeClass::ExplorerBar, ThemePart::NormalGroupHead)
            .expect("missing ExplorerBar::NormalGroupHead");
        let idx_normal_bg = stream
            .find_theme_bg_index(ThemeClass::ExplorerBar, ThemePart::NormalGroupBackground)
            .expect("missing ExplorerBar::NormalGroupBackground");
        let idx_header = stream
            .find_theme_bg_index(ThemeClass::Header, ThemePart::HeaderItem)
            .expect("missing Header::HeaderItem");
        let idx_status_pane = stream
            .find_theme_bg_index(ThemeClass::Status, ThemePart::Pane)
            .expect("missing Status::Pane");
        let idx_status_gripper = stream
            .find_theme_bg_index(ThemeClass::Status, ThemePart::StatusGripper)
            .expect("missing Status::StatusGripper");

        // Strict Windows paint Z-order verification
        assert!(idx_caption < idx_frame_left);
        assert!(idx_frame_left < idx_close);
        assert!(idx_close < idx_rebar);
        assert!(idx_rebar < idx_toolbar);
        assert!(idx_toolbar < idx_combo);
        assert!(idx_combo < idx_special_head);
        assert!(idx_special_head < idx_normal_head);
        assert!(idx_normal_head < idx_normal_bg);
        assert!(idx_normal_bg < idx_header);
        assert!(idx_header < idx_status_pane);
        assert!(idx_status_pane < idx_status_gripper);

        // Verify all 6 XP menu items + 4 columns + 3 task groups
        assert_eq!(stream.count_theme_bg(ThemeClass::Header, ThemePart::HeaderItem), 4);
        assert_eq!(
            stream.count_theme_bg(ThemeClass::ExplorerBar, ThemePart::SpecialGroupHead),
            1
        );
        assert_eq!(
            stream.count_theme_bg(ThemeClass::ExplorerBar, ThemePart::NormalGroupHead),
            2
        );
        assert!(stream.ops().iter().any(|op| matches!(
            op,
            ShellDrawOp::DrawIconEx { icon_id, .. } if icon_id == "xp_throbber_flag"
        )));
        assert!(stream.ops().iter().any(|op| matches!(
            op,
            ShellDrawOp::DrawIconEx { icon_id, .. } if icon_id == "xp_go_green_arrow"
        )));
    }

    #[test]
    fn xp_luna_taskbar_emits_exact_parts_and_order() {
        let mut state = TaskbarState::default_xp(1024, 768);
        state.task_buttons.push(TaskbarWindowButton {
            hwnd: 0x0001_0030,
            title: "Command Prompt".to_string(),
            icon_id: "cmd_icon".to_string(),
            state: TaskButtonState::Flashing,
            group_count: Some(3),
        });
        let mut stream = ShellDrawStream::new();
        emit_taskbar_draws(&state, WindowsEdition::WinXpLuna, &mut stream);

        let idx_bg = stream
            .find_theme_bg_index(ThemeClass::Taskbar, ThemePart::BackgroundBottom)
            .expect("missing Taskbar::BackgroundBottom");
        let idx_start = stream
            .find_theme_bg_index(ThemeClass::Start, ThemePart::PushButton)
            .expect("missing Start::PushButton");
        let idx_band = stream
            .find_theme_bg_index(ThemeClass::Taskband, ThemePart::TaskbandButton)
            .expect("missing Taskband::TaskbandButton");
        let idx_flash = stream
            .find_theme_bg_index(ThemeClass::Taskband, ThemePart::FlashButton)
            .expect("missing Taskband::FlashButton");
        let idx_tray = stream
            .find_theme_bg_index(ThemeClass::TrayNotify, ThemePart::TrayBackground)
            .expect("missing TrayNotify::TrayBackground");
        let idx_clock = stream
            .find_theme_text_index(ThemeClass::Clock, ThemePart::ClockTime)
            .expect("missing Clock::ClockTime DrawThemeText");

        assert!(idx_bg < idx_start);
        assert!(idx_start < idx_band);
        assert!(idx_band < idx_flash);
        assert!(idx_flash < idx_tray);
        assert!(idx_tray < idx_clock);

        // Verify clock text payload and group count
        assert!(stream.ops().iter().any(|op| matches!(
            op,
            ShellDrawOp::DrawThemeText {
                class: ThemeClass::Clock,
                part: ThemePart::ClockTime,
                text,
                ..
            } if text == "12:00 PM"
        )));
        assert!(stream.ops().iter().any(|op| matches!(
            op,
            ShellDrawOp::DrawThemeText {
                class: ThemeClass::Taskband,
                part: ThemePart::GroupCount,
                text,
                ..
            } if text == "3"
        )));
    }

    #[test]
    fn xp_luna_start_menu_emits_all_five_startpanel_panes() {
        let state = StartMenuState::default_xp(Rect::from_xywh(0, 258, 380, 480));
        let mut stream = ShellDrawStream::new();
        emit_start_menu_draws(&state, WindowsEdition::WinXpLuna, &mut stream);

        let idx_user = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::UserPane)
            .expect("missing StartPanel::UserPane");
        let idx_pic = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::UserPicture)
            .expect("missing StartPanel::UserPicture");
        let idx_prog = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::ProgList)
            .expect("missing StartPanel::ProgList");
        let idx_prog_sep = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::ProgListSeparator)
            .expect("missing StartPanel::ProgListSeparator");
        let idx_more = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::MorePrograms)
            .expect("missing StartPanel::MorePrograms");
        let idx_more_arrow = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::MoreProgramsArrow)
            .expect("missing StartPanel::MoreProgramsArrow");
        let idx_places = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::PlacesList)
            .expect("missing StartPanel::PlacesList");
        let idx_logoff = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::Logoff)
            .expect("missing StartPanel::Logoff");
        let idx_logoff_btns = stream
            .find_theme_bg_index(ThemeClass::StartPanel, ThemePart::LogoffButtons)
            .expect("missing StartPanel::LogoffButtons");

        assert!(idx_user < idx_pic);
        assert!(idx_pic < idx_prog);
        assert!(idx_prog < idx_prog_sep);
        assert!(idx_prog_sep < idx_more);
        assert!(idx_more < idx_more_arrow);
        assert!(idx_more_arrow < idx_places);
        assert!(idx_places < idx_logoff);
        assert!(idx_logoff < idx_logoff_btns);
        assert_eq!(
            stream.count_theme_bg(ThemeClass::StartPanel, ThemePart::LogoffButtons),
            2
        );
    }

    #[test]
    fn classic_editions_use_gdi_primitives_without_uxtheme() {
        let exp_state =
            ExplorerWindowState::default_xp_my_computer(Rect::from_xywh(10, 10, 640, 480));
        let tb_state = TaskbarState::default_xp(800, 600);
        let sm_state = StartMenuState::default_xp(Rect::from_xywh(0, 240, 210, 330));

        for edition in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::Win2000,
        ] {
            let mut stream = ShellDrawStream::new();
            emit_explorer_window_draws(&exp_state, edition, &mut stream);
            emit_taskbar_draws(&tb_state, edition, &mut stream);
            emit_start_menu_draws(&sm_state, edition, &mut stream);
            assert_clips_balanced(&stream);

            assert!(
                !stream.ops().iter().any(|op| matches!(
                    op,
                    ShellDrawOp::DrawThemeBackground { .. } | ShellDrawOp::DrawThemeText { .. }
                )),
                "Classic edition {:?} must not emit UxTheme draw calls",
                edition
            );
            assert!(stream
                .ops()
                .iter()
                .any(|op| matches!(op, ShellDrawOp::DrawEdge { .. })));
            assert!(stream
                .ops()
                .iter()
                .any(|op| matches!(op, ShellDrawOp::DrawFrameControl { .. })));
        }
    }

    #[test]
    fn aero_and_modern_editions_emit_expected_shell_bands() {
        let mut exp_state =
            ExplorerWindowState::default_xp_my_computer(Rect::from_xywh(20, 20, 960, 640));
        exp_state.address_path = "Computer\\Local Disk (C:)\\Windows".to_string();
        let tb_state = TaskbarState::default_xp(1280, 720);
        let sm_state = StartMenuState::default_xp(Rect::from_xywh(0, 200, 420, 480));

        // Windows 7 Aero
        let mut aero = ShellDrawStream::new();
        emit_explorer_window_draws(&exp_state, WindowsEdition::Win7Aero, &mut aero);
        emit_taskbar_draws(&tb_state, WindowsEdition::Win7Aero, &mut aero);
        emit_start_menu_draws(&sm_state, WindowsEdition::Win7Aero, &mut aero);
        assert_clips_balanced(&aero);
        assert!(aero
            .find_theme_bg_index(ThemeClass::CommandModule, ThemePart::CommandBarBackground)
            .is_some());
        assert!(aero
            .find_theme_bg_index(ThemeClass::BreadcrumbBar, ThemePart::BreadcrumbItem)
            .is_some());
        assert!(aero
            .find_theme_bg_index(ThemeClass::Navigation, ThemePart::NavPaneItem)
            .is_some());
        assert!(aero
            .find_theme_bg_index(ThemeClass::Start, ThemePart::StartOrb)
            .is_some());
        assert!(aero
            .find_theme_bg_index(ThemeClass::Taskbar, ThemePart::ShowDesktopButton)
            .is_some());

        // Windows 10 Ribbon
        let mut win10 = ShellDrawStream::new();
        emit_explorer_window_draws(&exp_state, WindowsEdition::Win10, &mut win10);
        emit_taskbar_draws(&tb_state, WindowsEdition::Win10, &mut win10);
        emit_start_menu_draws(&sm_state, WindowsEdition::Win10, &mut win10);
        assert_clips_balanced(&win10);
        assert!(win10
            .find_theme_bg_index(ThemeClass::Ribbon, ThemePart::RibbonTab)
            .is_some());
        assert!(win10
            .find_theme_bg_index(ThemeClass::Ribbon, ThemePart::RibbonGroup)
            .is_some());

        // Windows 11 Command Bar
        let mut win11 = ShellDrawStream::new();
        emit_explorer_window_draws(&exp_state, WindowsEdition::Win11, &mut win11);
        emit_taskbar_draws(&tb_state, WindowsEdition::Win11, &mut win11);
        emit_start_menu_draws(&sm_state, WindowsEdition::Win11, &mut win11);
        assert_clips_balanced(&win11);
        assert!(win11
            .find_theme_bg_index(ThemeClass::CommandModule, ThemePart::CommandBarBackground)
            .is_some());
        assert!(win11
            .find_theme_bg_index(ThemeClass::SearchBox, ThemePart::SearchEdit)
            .is_some());
    }

    #[test]
    fn all_editions_chrome_borders_icon_alignment_and_caption_buttons() {
        let bounds = Rect::from_xywh(40, 30, 640, 480);
        let state = ExplorerWindowState::default_xp_my_computer(bounds);

        // 1. Classic (Win95/98/2000): border=4, icon at (border+2, border+1), 16x14 buttons, 2px gap before Close
        let mut classic = ShellDrawStream::new();
        emit_explorer_window_draws(&state, WindowsEdition::Win98, &mut classic);
        let classic_icon = classic.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawIconEx { icon_id, rect, .. } if icon_id == &state.icon_id => Some(*rect),
            _ => None,
        }).expect("missing classic titlebar icon");
        assert_eq!(classic_icon, Rect::from_xywh(bounds.left + 6, bounds.top + 5, 16, 16));
        let classic_btns: alloc::vec::Vec<Rect> = classic.ops().iter().filter_map(|op| match op {
            ShellDrawOp::DrawFrameControl { rect, kind: FrameControlType::Caption, .. } => Some(*rect),
            _ => None,
        }).collect();
        assert_eq!(classic_btns.len(), 3);
        assert_eq!((classic_btns[0].width(), classic_btns[0].height()), (16, 14));
        assert_eq!((classic_btns[1].width(), classic_btns[1].height()), (16, 14));
        assert_eq!((classic_btns[2].width(), classic_btns[2].height()), (16, 14));
        assert_eq!(classic_btns[1].left - classic_btns[0].right, 0);
        assert_eq!(classic_btns[2].left - classic_btns[1].right, 2);

        // 2. XP Luna: border=4, caption_h=30, icon at (border+4, 7), 21x21 buttons with 2px spacing
        let mut xp = ShellDrawStream::new();
        emit_explorer_window_draws(&state, WindowsEdition::WinXpLuna, &mut xp);
        let xp_icon = xp.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawIconEx { icon_id, rect, .. } if icon_id == &state.icon_id => Some(*rect),
            _ => None,
        }).expect("missing XP titlebar icon");
        assert_eq!(xp_icon, Rect::from_xywh(bounds.left + 8, bounds.top + 7, 16, 16));
        let xp_min = xp.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::MinButton, rect, .. } => Some(*rect),
            _ => None,
        }).unwrap();
        let xp_max = xp.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::MaxButton, rect, .. } => Some(*rect),
            _ => None,
        }).unwrap();
        let xp_close = xp.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::CloseButton, rect, .. } => Some(*rect),
            _ => None,
        }).unwrap();
        assert_eq!((xp_min.width(), xp_min.height()), (21, 21));
        assert_eq!((xp_max.width(), xp_max.height()), (21, 21));
        assert_eq!((xp_close.width(), xp_close.height()), (21, 21));
        assert_eq!(xp_max.left - xp_min.right, 2);
        assert_eq!(xp_close.left - xp_max.right, 2);

        // 3. Win 7 Aero: border=8, caption_h=29, icon at (10, 6), 26+26+44 x 18 joined capsule
        let mut aero = ShellDrawStream::new();
        emit_explorer_window_draws(&state, WindowsEdition::Win7Aero, &mut aero);
        let aero_icon = aero.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawIconEx { icon_id, rect, .. } if icon_id == &state.icon_id => Some(*rect),
            _ => None,
        }).expect("missing Aero titlebar icon");
        assert_eq!(aero_icon, Rect::from_xywh(bounds.left + 10, bounds.top + 6, 16, 16));
        let aero_min = aero.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::MinButton, rect, .. } => Some(*rect),
            _ => None,
        }).unwrap();
        let aero_max = aero.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::MaxButton, rect, .. } => Some(*rect),
            _ => None,
        }).unwrap();
        let aero_close = aero.ops().iter().find_map(|op| match op {
            ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::CloseButton, rect, .. } => Some(*rect),
            _ => None,
        }).unwrap();
        assert_eq!((aero_min.width(), aero_min.height()), (26, 18));
        assert_eq!((aero_max.width(), aero_max.height()), (26, 18));
        assert_eq!((aero_close.width(), aero_close.height()), (44, 18));
        assert_eq!(aero_min.right, aero_max.left);
        assert_eq!(aero_max.right, aero_close.left);

        // 4. Win 10 & Win 11: 1px border, caption_h=32, icon at (8, 8), 46x32 buttons
        for ed in [WindowsEdition::Win10, WindowsEdition::Win11] {
            let mut modern = ShellDrawStream::new();
            emit_explorer_window_draws(&state, ed, &mut modern);
            let m_icon = modern.ops().iter().find_map(|op| match op {
                ShellDrawOp::DrawIconEx { icon_id, rect, .. } if icon_id == &state.icon_id => Some(*rect),
                _ => None,
            }).expect("missing modern titlebar icon");
            assert_eq!(m_icon, Rect::from_xywh(bounds.left + 8, bounds.top + 8, 16, 16));
            let m_close = modern.ops().iter().find_map(|op| match op {
                ShellDrawOp::DrawThemeBackground { class: ThemeClass::Window, part: ThemePart::CloseButton, rect, .. } => Some(*rect),
                _ => None,
            }).unwrap();
            assert_eq!((m_close.width(), m_close.height()), (46, 32));
        }
    }
}
