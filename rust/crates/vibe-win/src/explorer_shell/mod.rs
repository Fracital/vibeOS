//! Runnable 1:1 Rust `explorer.exe` shell runtime for all Windows editions
//! (`Win95` through `Win11Mica`).
//!
//! Provides a zero-dependency `#![forbid(unsafe_code)]` RGBA32 framebuffer
//! renderer (`renderer.rs`) and full interactive pointer/keyboard/resize +
//! guest VM launch bridge (`input_vm_bridge.rs`).

#![forbid(unsafe_code)]

pub mod input_vm_bridge;
pub mod renderer;

pub use input_vm_bridge::{
    GuestLaunchCommand, InputVmBridge, KeyModifiers, MouseButton, VK_D, VK_ESCAPE, VK_F4, VK_LWIN,
    VK_RETURN, VK_RWIN,
};
pub use renderer::{
    ControlState, DesktopIcon, DirtyTracker, ExplorerShellEdition, ExplorerShellRuntime,
    QuickLaunchItem, Rect, Rgba8, ShellIconKind, ShellLayout, ShellWindow, StartMenuItem,
    TaskbarButton, WindowCaptionStates, WindowFrameLayout,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_ten_editions_render_valid_rgba32() {
        assert_eq!(ExplorerShellEdition::ALL.len(), 10);
        let mut taskbar_samples = Vec::new();
        for edition in ExplorerShellEdition::ALL {
            let mut shell = ExplorerShellRuntime::new(edition, 1024, 768);
            assert_eq!(shell.framebuffer.len(), 1024 * 768 * 4);
            assert_eq!(shell.layout.taskbar.h, edition.taskbar_height());
            assert_eq!(shell.layout.taskbar.bottom(), 768);
            assert!(!shell.desktop_icons.is_empty());
            assert!(!shell.start_menu_items.is_empty());

            // Verify alpha channel is fully opaque across sampled scanlines.
            for y in [0i32, 20, 384, 767] {
                for x in [0i32, 32, 512, 1023] {
                    assert_eq!(shell.get_pixel(x, y).a, 255, "edition={:?}", edition);
                }
            }

            // Open Start Menu and render it too to ensure zero panics on every edition.
            shell.on_key_down(VK_LWIN, KeyModifiers::default());
            assert!(shell.start_menu_open);
            let dirty = shell.render();
            assert!(dirty.is_some());

            taskbar_samples.push((edition, shell.get_pixel(10, 768 - edition.taskbar_height() / 2)));
        }

        // Classic Win95 grey taskbar must differ from XP Luna green Start and Win10 dark bar.
        let win95_px = taskbar_samples[0].1;
        let winxp_px = taskbar_samples[5].1;
        let win10_px = taskbar_samples[8].1;
        assert_ne!(win95_px, winxp_px);
        assert_ne!(win95_px, win10_px);
        assert_ne!(winxp_px, win10_px);
    }

    #[test]
    fn instant_resize_relayout_and_window_clamping() {
        let mut shell = ExplorerShellRuntime::new(ExplorerShellEdition::Win7Aero, 1024, 768);
        shell.add_window(ShellWindow::new(
            100,
            "Notepad",
            "notepad.exe",
            Rect::new(700, 500, 400, 300),
        ));
        // Window clamped into 1024 x (768 - 40) work area.
        assert!(shell.windows[0].rect.right() <= 1024);
        assert!(shell.windows[0].rect.bottom() <= 728);

        // Resize up to 1920x1080.
        shell.on_resize(1920, 1080);
        assert_eq!(shell.width, 1920);
        assert_eq!(shell.height, 1080);
        assert_eq!(shell.framebuffer.len(), 1920 * 1080 * 4);
        assert_eq!(shell.layout.taskbar, Rect::new(0, 1040, 1920, 40));
        assert_eq!(shell.layout.show_desktop_rect, Rect::new(1905, 1040, 15, 40));
        assert!(shell.render().is_some());

        // Move window near bottom-right of 1920x1080, then shrink to 800x600.
        shell.windows[0].rect = Rect::new(1500, 800, 400, 300);
        shell.on_resize(800, 600);
        assert_eq!(shell.width, 800);
        assert_eq!(shell.height, 600);
        assert_eq!(shell.framebuffer.len(), 800 * 600 * 4);
        assert_eq!(shell.layout.taskbar, Rect::new(0, 560, 800, 40));
        assert!(shell.windows[0].rect.right() <= 800);
        assert!(shell.windows[0].rect.bottom() <= 560);
        for icon in &shell.desktop_icons {
            assert!(icon.rect.bottom() <= 560);
        }
        assert!(shell.render().is_some());
    }

    #[test]
    fn start_button_hover_click_and_win_key_toggle() {
        for edition in [
            ExplorerShellEdition::Win95,
            ExplorerShellEdition::WinXpLuna,
            ExplorerShellEdition::Win7Aero,
            ExplorerShellEdition::Win10Fluent,
            ExplorerShellEdition::Win11Mica,
        ] {
            let mut shell = ExplorerShellRuntime::new(edition, 1024, 768);
            let sb = shell.layout.start_button;
            let cx = sb.x + sb.w / 2;
            let cy = sb.y + sb.h / 2;

            // Hover Start button.
            shell.on_mouse_move(cx, cy);
            assert_eq!(shell.start_button_state, ControlState::Hover);

            // Click Start button -> Start Menu opens in 0ms.
            shell.on_mouse_down(cx, cy, MouseButton::Left);
            assert!(shell.start_menu_open);
            shell.on_mouse_up(cx, cy, MouseButton::Left);
            assert!(shell.render().is_some());

            // Press Escape -> Start Menu closes.
            shell.on_key_down(VK_ESCAPE, KeyModifiers::default());
            assert!(!shell.start_menu_open);

            // Press Win key -> toggles open, then closed.
            shell.on_key_down(VK_LWIN, KeyModifiers::default());
            assert!(shell.start_menu_open);
            shell.on_key_down(VK_RWIN, KeyModifiers::default());
            assert!(!shell.start_menu_open);
        }
    }

    #[test]
    fn start_menu_item_click_emits_guest_launch_and_shutdown() {
        let mut bridge = InputVmBridge::new(ExplorerShellRuntime::new(
            ExplorerShellEdition::WinXpLuna,
            1024,
            768,
        ));
        bridge.on_key_down(VK_LWIN, KeyModifiers::default());
        assert!(bridge.shell.start_menu_open);

        // Click "Notepad" item in Start Menu.
        let notepad_rect = bridge
            .shell
            .start_menu_items
            .iter()
            .find(|i| i.label == "Notepad")
            .expect("Notepad item must exist")
            .rect;
        bridge.on_mouse_move(notepad_rect.x + 10, notepad_rect.y + 10);
        assert!(bridge.shell.hovered_start_item.is_some());
        bridge.on_mouse_down(notepad_rect.x + 10, notepad_rect.y + 10, MouseButton::Left);
        bridge.on_mouse_up(notepad_rect.x + 10, notepad_rect.y + 10, MouseButton::Left);

        assert!(!bridge.shell.start_menu_open);
        let cmds = bridge.drain_commands();
        assert_eq!(
            cmds,
            vec![GuestLaunchCommand::LaunchExe {
                path: "notepad.exe".to_string(),
                args: String::new(),
            }]
        );

        // Reopen and click Turn Off Computer -> emits Shutdown.
        bridge.on_key_down(VK_LWIN, KeyModifiers::default());
        let power_rect = bridge
            .shell
            .start_menu_items
            .iter()
            .find(|i| i.is_shutdown)
            .expect("shutdown item must exist")
            .rect;
        bridge.on_mouse_down(power_rect.x + 8, power_rect.y + 8, MouseButton::Left);
        assert_eq!(bridge.drain_commands(), vec![GuestLaunchCommand::Shutdown]);
        assert!(!bridge.shell.start_menu_open);
    }

    #[test]
    fn taskbar_button_sync_minimize_restore_and_focus() {
        let mut shell = ExplorerShellRuntime::new(ExplorerShellEdition::Win10Fluent, 1024, 768);
        shell.add_window(ShellWindow::new(
            1,
            "Notepad",
            "notepad.exe",
            Rect::new(100, 80, 420, 320),
        ));
        shell.add_window(ShellWindow::new(
            2,
            "Command Prompt",
            "cmd.exe",
            Rect::new(180, 140, 480, 320),
        ));
        assert_eq!(shell.taskbar_buttons.len(), 2);
        assert!(shell.taskbar_buttons[1].active);
        assert!(!shell.taskbar_buttons[0].active);

        // Click active taskbar button (hwnd 2) -> minimizes it.
        let btn2 = shell.taskbar_buttons[1].rect;
        shell.on_mouse_down(btn2.x + 10, btn2.y + 10, MouseButton::Left);
        assert!(shell.windows[1].minimized);
        assert!(shell.windows[0].active);
        assert_eq!(shell.drain_commands(), vec![GuestLaunchCommand::MinimizeHwnd(2)]);

        // Click minimized taskbar button (hwnd 2) -> restores and focuses it.
        shell.on_mouse_down(btn2.x + 10, btn2.y + 10, MouseButton::Left);
        assert!(!shell.windows[1].minimized);
        assert!(shell.windows[1].active);
        assert_eq!(
            shell.drain_commands(),
            vec![
                GuestLaunchCommand::RestoreHwnd(2),
                GuestLaunchCommand::FocusHwnd(2),
            ]
        );

        // Click inactive taskbar button (hwnd 1) -> focuses hwnd 1.
        let btn1 = shell.taskbar_buttons[0].rect;
        shell.on_mouse_down(btn1.x + 10, btn1.y + 10, MouseButton::Left);
        assert!(shell.windows[0].active);
        assert!(!shell.windows[1].active);
        assert_eq!(shell.drain_commands(), vec![GuestLaunchCommand::FocusHwnd(1)]);
    }

    #[test]
    fn window_chrome_drag_move_resize_maximize_close() {
        let mut shell = ExplorerShellRuntime::new(ExplorerShellEdition::Win7Aero, 1024, 768);
        shell.add_window(ShellWindow::new(
            42,
            "Explorer",
            "explorer.exe",
            Rect::new(120, 100, 400, 300),
        ));

        // 1. Drag titlebar by (+60, +40).
        let fl = shell.windows[0].frame_layout(shell.edition);
        let drag_x = fl.titlebar_rect.x + 40;
        let drag_y = fl.titlebar_rect.y + 10;
        shell.on_mouse_down(drag_x, drag_y, MouseButton::Left);
        shell.on_mouse_move(drag_x + 60, drag_y + 40);
        shell.on_mouse_up(drag_x + 60, drag_y + 40, MouseButton::Left);
        assert_eq!(shell.windows[0].rect.x, 180);
        assert_eq!(shell.windows[0].rect.y, 140);

        // 2. Resize from bottom-right corner by (+50, +30).
        let r = shell.windows[0].rect;
        shell.on_mouse_down(r.right() - 2, r.bottom() - 2, MouseButton::Left);
        shell.on_mouse_move(r.right() + 48, r.bottom() + 28);
        shell.on_mouse_up(r.right() + 48, r.bottom() + 28, MouseButton::Left);
        assert_eq!(shell.windows[0].rect.w, 450);
        assert_eq!(shell.windows[0].rect.h, 330);

        // 3. Click maximize button -> maximizes to work_area, click again -> restores.
        let fl = shell.windows[0].frame_layout(shell.edition);
        shell.on_mouse_down(fl.max_btn.x + 5, fl.max_btn.y + 5, MouseButton::Left);
        assert!(shell.windows[0].maximized);
        assert_eq!(shell.windows[0].rect, shell.layout.work_area);
        assert_eq!(shell.drain_commands(), vec![GuestLaunchCommand::MaximizeHwnd(42)]);

        let fl = shell.windows[0].frame_layout(shell.edition);
        shell.on_mouse_down(fl.max_btn.x + 5, fl.max_btn.y + 5, MouseButton::Left);
        assert!(!shell.windows[0].maximized);
        assert_eq!(shell.windows[0].rect, Rect::new(180, 140, 450, 330));
        assert_eq!(shell.drain_commands(), vec![GuestLaunchCommand::RestoreHwnd(42)]);

        // 4. Click close button -> removes window and emits CloseHwnd(42).
        let fl = shell.windows[0].frame_layout(shell.edition);
        shell.on_mouse_down(fl.close_btn.x + 5, fl.close_btn.y + 5, MouseButton::Left);
        assert!(shell.windows.is_empty());
        assert!(shell.taskbar_buttons.is_empty());
        assert_eq!(shell.drain_commands(), vec![GuestLaunchCommand::CloseHwnd(42)]);
    }

    #[test]
    fn desktop_icon_hit_test_double_click_and_drag_select() {
        let mut shell = ExplorerShellRuntime::new(ExplorerShellEdition::Win11Mica, 1024, 768);
        let first_icon = shell.desktop_icons[0].rect;
        let expected_exe = shell.desktop_icons[0].exe_path.clone();

        // Single click selects icon 0 without launching.
        shell.on_mouse_down(first_icon.x + 12, first_icon.y + 12, MouseButton::Left);
        shell.on_mouse_up(first_icon.x + 12, first_icon.y + 12, MouseButton::Left);
        assert!(shell.desktop_icons[0].selected);
        assert!(shell.drain_commands().is_empty());

        // Second click within 500ms launches the icon's authentic command.
        shell.tick(120);
        shell.on_mouse_down(first_icon.x + 12, first_icon.y + 12, MouseButton::Left);
        shell.on_mouse_up(first_icon.x + 12, first_icon.y + 12, MouseButton::Left);
        let cmds = shell.drain_commands();
        assert_eq!(cmds.len(), 1);
        match &cmds[0] {
            GuestLaunchCommand::LaunchExe { path, .. } => assert_eq!(path, &expected_exe),
            other => panic!("expected LaunchExe, got {:?}", other),
        }

        // Rubber-band drag_select starting on empty desktop across first two icons.
        let second_icon = shell.desktop_icons[1].rect;
        shell.on_mouse_down(400, 10, MouseButton::Left);
        assert!(shell.drag_select.is_some());
        shell.on_mouse_move(first_icon.x + 5, second_icon.bottom() - 5);
        assert!(shell.desktop_icons[0].selected);
        assert!(shell.desktop_icons[1].selected);
        assert!(shell.render().is_some());
        shell.on_mouse_up(first_icon.x + 5, second_icon.bottom() - 5, MouseButton::Left);
        assert!(shell.drag_select.is_none());
    }

    #[test]
    fn show_desktop_aero_peek_and_quick_launch() {
        // Win7 Aero Peek pill toggles minimize-all / restore-all.
        let mut win7 = ExplorerShellRuntime::new(ExplorerShellEdition::Win7Aero, 1024, 768);
        win7.add_window(ShellWindow::new(7, "Calc", "calc.exe", Rect::new(100, 100, 300, 240)));
        let peek = win7.layout.show_desktop_rect;
        assert_eq!(peek.w, 15);
        win7.on_mouse_down(peek.x + 4, peek.y + 10, MouseButton::Left);
        assert!(win7.windows[0].minimized);
        assert_eq!(win7.drain_commands(), vec![GuestLaunchCommand::MinimizeHwnd(7)]);
        win7.on_mouse_down(peek.x + 4, peek.y + 10, MouseButton::Left);
        assert!(!win7.windows[0].minimized);
        assert_eq!(
            win7.drain_commands(),
            vec![
                GuestLaunchCommand::RestoreHwnd(7),
                GuestLaunchCommand::FocusHwnd(7),
            ]
        );

        // Win98 Quick Launch emits LaunchExe.
        let mut win98 = ExplorerShellRuntime::new(ExplorerShellEdition::Win98, 1024, 768);
        assert!(!win98.quick_launch.is_empty());
        let ql0 = win98.quick_launch[0].rect;
        let ql0_exe = win98.quick_launch[0].exe_path.clone();
        win98.on_mouse_down(ql0.x + 4, ql0.y + 4, MouseButton::Left);
        assert_eq!(
            win98.drain_commands(),
            vec![GuestLaunchCommand::LaunchExe {
                path: ql0_exe,
                args: String::new(),
            }]
        );
    }

    #[test]
    fn custom_wallpaper_and_client_surface_blitting_dirty_rects() {
        let mut shell = ExplorerShellRuntime::new(ExplorerShellEdition::Win10Fluent, 640, 480);
        // Set solid magenta 2x2 wallpaper.
        let wp = vec![200u8, 40, 180, 255].repeat(4);
        shell.set_wallpaper(2, 2, wp);
        assert!(shell.dirty.is_dirty());
        assert!(shell.render().is_some());
        assert!(!shell.dirty.is_dirty());
        assert_eq!(shell.get_pixel(500, 200), Rgba8::rgb(200, 40, 180));

        // Add window and attach bright green guest client surface.
        shell.add_window(ShellWindow::new(
            99,
            "GuestApp",
            "app.exe",
            Rect::new(100, 80, 200, 150),
        ));
        let fl = shell.windows[0].frame_layout(shell.edition);
        let cw = fl.client_rect.w as u32;
        let ch = fl.client_rect.h as u32;
        let client_pixels = vec![16u8, 220, 64, 255].repeat((cw * ch) as usize);
        assert!(shell.set_window_client_surface(99, cw, ch, client_pixels));
        assert!(shell.render().is_some());
        assert_eq!(
            shell.get_pixel(fl.client_rect.x + 10, fl.client_rect.y + 10),
            Rgba8::rgb(16, 220, 64)
        );
    }

    #[test]
    fn tick_advances_clock_and_dirty_marks_tray() {
        let mut shell = ExplorerShellRuntime::new(ExplorerShellEdition::Win2000, 800, 600);
        assert_eq!(shell.clock_text, "12:00 PM");
        assert!(!shell.dirty.is_dirty());

        shell.tick(60_000);
        assert_eq!(shell.clock_text, "12:01 PM");
        assert!(shell.dirty.is_dirty());
        let dirty = shell.render().expect("tray should be dirty after minute tick");
        assert!(dirty.intersects(shell.layout.clock_rect));
    }

    #[test]
    fn instant_resize_and_draw_dispatcher_all_editions_resizes_taskbar_icons_and_programs() {
        for edition in ExplorerShellEdition::ALL {
            let mut shell = ExplorerShellRuntime::new(edition, 800, 600);
            let old_wa = shell.layout.work_area;

            // Add an explicitly maximized Explorer window with a solid green client surface,
            // plus an implicitly full-work-area program window (maximized=false but fills old work_area).
            let mut exp = ShellWindow::new(10, "File Explorer", "explorer.exe", old_wa);
            exp.maximized = true;
            shell.add_window(exp);
            let fl0 = shell.windows[0].frame_layout(edition);
            let green = vec![24u8, 200, 80, 255]
                .repeat((fl0.client_rect.w as usize) * (fl0.client_rect.h as usize));
            assert!(shell.set_window_client_surface(
                10,
                fl0.client_rect.w as u32,
                fl0.client_rect.h as u32,
                green,
            ));

            let prog = ShellWindow::new(11, "Notepad", "notepad.exe", old_wa);
            shell.add_window(prog);
            shell.focus_window(10);

            // Resize up to 1440x900: framebuffer must be immediately rendered with opaque pixels
            // and exact screen/work-area/taskbar geometry before render() is even called.
            shell.resize(1440, 900);
            assert_eq!(shell.layout.screen, Rect::new(0, 0, 1440, 900));
            assert_eq!(
                shell.layout.taskbar,
                Rect::new(0, 900 - edition.taskbar_height(), 1440, edition.taskbar_height())
            );
            assert_eq!(shell.windows[0].rect, shell.layout.work_area);
            assert_eq!(shell.windows[1].rect, shell.layout.work_area);
            assert!(shell.windows[1].maximized);

            // Backing client surface must be resized to the new maximized client area and filled green.
            let fl_grown = shell.windows[0].frame_layout(edition);
            let (cw, ch, _) = shell.windows[0]
                .client_rgba
                .as_ref()
                .expect("client_rgba preserved and resized");
            assert_eq!(*cw, fl_grown.client_rect.w as u32);
            assert_eq!(*ch, fl_grown.client_rect.h as u32);
            assert_eq!(
                shell.get_pixel(fl_grown.client_rect.right() - 8, fl_grown.client_rect.bottom() - 8),
                Rgba8::rgb(24, 200, 80),
                "edition={:?} resized client surface must fill bottom-right without white gap",
                edition
            );
            // Taskbar bottom-right pixel must be rendered and opaque immediately after resize().
            assert_eq!(
                shell.get_pixel(1430, 899).a,
                255,
                "edition={:?} taskbar pixel must be rendered immediately on resize",
                edition
            );
            for icon in &shell.desktop_icons {
                assert!(icon.rect.bottom() <= shell.layout.work_area.bottom());
            }

            // Simulate dimension drift right before render(): draw dispatcher must auto-detect and realign.
            shell.width = 640;
            shell.height = 480;
            shell.dirty.clear();
            let dirty = shell.render().expect("render() must auto-detect drift and redraw");
            assert_eq!(dirty, Rect::new(0, 0, 640, 480));
            assert_eq!(
                shell.layout.taskbar,
                Rect::new(0, 480 - edition.taskbar_height(), 640, edition.taskbar_height())
            );
            assert_eq!(shell.windows[0].rect, shell.layout.work_area);
            assert_eq!(shell.windows[1].rect, shell.layout.work_area);
            assert_eq!(shell.get_pixel(630, 479).a, 255);
        }
    }
}
