//! Interactive input event loop and Windows guest VM command bridge for
//! `ExplorerShellRuntime`.
//!
//! Handles pointer hover/click/double-click/drag/resize/wheel, keyboard
//! shortcuts (`Win`, `Esc`, `Alt+F4`, `Win+D`, `Enter`), clock ticks, and
//! emits `GuestLaunchCommand` entries so the host (`vibebox` / `vibe-dev`) can
//! launch real `.exe` binaries and synchronize HWNDs in the guest OS while
//! Rust owns 100% of the shell UI at 60 FPS.

use super::renderer::{ActiveDrag, ControlState, ExplorerShellRuntime, Rect};

/// Standard Win32 virtual key codes handled by the shell.
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_D: u32 = 0x44;
pub const VK_LWIN: u32 = 0x5B;
pub const VK_RWIN: u32 = 0x5C;
pub const VK_F4: u32 = 0x73;

/// Mouse button identifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

/// Active keyboard modifier flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyModifiers {
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub win: bool,
}

/// Command emitted by the Rust shell runtime for dispatch into the Windows guest VM.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuestLaunchCommand {
    LaunchExe { path: String, args: String },
    FocusHwnd(u32),
    CloseHwnd(u32),
    MinimizeHwnd(u32),
    MaximizeHwnd(u32),
    RestoreHwnd(u32),
    Shutdown,
}

/// Thin stateful bridge wrapper around `ExplorerShellRuntime` for hosts that
/// prefer an explicit bridge handle.
pub struct InputVmBridge {
    pub shell: ExplorerShellRuntime,
}

impl InputVmBridge {
    pub fn new(shell: ExplorerShellRuntime) -> Self {
        Self { shell }
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        self.shell.on_mouse_move(x, y);
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32, btn: MouseButton) {
        self.shell.on_mouse_down(x, y, btn);
    }

    pub fn on_mouse_up(&mut self, x: i32, y: i32, btn: MouseButton) {
        self.shell.on_mouse_up(x, y, btn);
    }

    pub fn on_mouse_wheel(&mut self, dz: i32) {
        self.shell.on_mouse_wheel(dz);
    }

    pub fn on_key_down(&mut self, vk: u32, mods: KeyModifiers) {
        self.shell.on_key_down(vk, mods);
    }

    pub fn on_resize(&mut self, w: u32, h: u32) {
        self.shell.on_resize(w, h);
    }

    pub fn tick(&mut self, dt_ms: u32) {
        self.shell.tick(dt_ms);
    }

    pub fn drain_commands(&mut self) -> Vec<GuestLaunchCommand> {
        self.shell.drain_commands()
    }
}

impl ExplorerShellRuntime {
    /// Drain all queued `GuestLaunchCommand` items for dispatch into the guest VM.
    pub fn drain_commands(&mut self) -> Vec<GuestLaunchCommand> {
        std::mem::take(&mut self.command_queue)
    }

    /// Peek at queued `GuestLaunchCommand` items without draining them.
    pub fn pending_commands(&self) -> &[GuestLaunchCommand] {
        &self.command_queue
    }

    /// Handle pointer movement in framebuffer coordinates.
    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        // Active drag operations take priority.
        match self.active_drag {
            ActiveDrag::MoveWindow {
                hwnd,
                offset_x,
                offset_y,
            } => {
                let wa = self.layout.work_area;
                if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
                    let old_r = win.rect;
                    let nx = (x - offset_x).clamp(-win.rect.w + 64, wa.w - 64);
                    let ny = (y - offset_y).clamp(0, (wa.h - 28).max(0));
                    if nx != win.rect.x || ny != win.rect.y {
                        win.rect.x = nx;
                        win.rect.y = ny;
                        self.dirty.mark_dirty(old_r.union(win.rect));
                    }
                }
                return;
            }
            ActiveDrag::ResizeWindow {
                hwnd,
                start_x,
                start_y,
                orig_rect,
            } => {
                let wa = self.layout.work_area;
                if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
                    let old_r = win.rect;
                    let nw = (orig_rect.w + (x - start_x)).clamp(180, (wa.w - orig_rect.x).max(180));
                    let nh = (orig_rect.h + (y - start_y)).clamp(120, (wa.h - orig_rect.y).max(120));
                    if nw != win.rect.w || nh != win.rect.h {
                        win.rect.w = nw;
                        win.rect.h = nh;
                        self.dirty.mark_dirty(old_r.union(win.rect));
                    }
                }
                return;
            }
            ActiveDrag::DesktopSelect { anchor_x, anchor_y } => {
                let old_sel = self.drag_select;
                let left = anchor_x.min(x);
                let top = anchor_y.min(y);
                let right = anchor_x.max(x);
                let bottom = anchor_y.max(y);
                let sel = Rect::from_ltrb(left, top, right, bottom);
                self.drag_select = Some(sel);
                for icon in &mut self.desktop_icons {
                    icon.selected = icon.rect.intersects(sel);
                }
                let mut dirty_r = sel;
                if let Some(prev) = old_sel {
                    dirty_r = dirty_r.union(prev);
                }
                self.dirty.mark_dirty(dirty_r);
                self.dirty.mark_dirty(self.layout.work_area);
                return;
            }
            ActiveDrag::None => {}
        }

        // Start button hover state.
        let new_start_state = if self.layout.start_button.contains(x, y) {
            if self.start_button_state == ControlState::Pressed {
                ControlState::Pressed
            } else {
                ControlState::Hover
            }
        } else {
            ControlState::Normal
        };
        if new_start_state != self.start_button_state {
            self.start_button_state = new_start_state;
            self.dirty.mark_dirty(self.layout.start_button);
        }

        // Show Desktop pill hover state.
        let new_peek =
            !self.layout.show_desktop_rect.is_empty() && self.layout.show_desktop_rect.contains(x, y);
        if new_peek != self.hovered_show_desktop {
            self.hovered_show_desktop = new_peek;
            self.dirty.mark_dirty(self.layout.show_desktop_rect);
        }

        // Taskbar button hover state.
        let new_tb_hover = self
            .taskbar_buttons
            .iter()
            .find(|b| b.rect.contains(x, y))
            .map(|b| b.hwnd);
        if new_tb_hover != self.hovered_taskbar_hwnd {
            self.hovered_taskbar_hwnd = new_tb_hover;
            self.dirty.mark_dirty(self.layout.taskbar);
        }

        // Start Menu item hover state.
        if self.start_menu_open {
            let new_item = self
                .start_menu_items
                .iter()
                .find(|item| item.rect.contains(x, y))
                .map(|item| item.id);
            if new_item != self.hovered_start_item {
                self.hovered_start_item = new_item;
                self.dirty.mark_dirty(self.layout.start_menu_rect);
            }
            return;
        }

        // Topmost window caption button hover states.
        let top_idx = self.hit_test_window(x, y);
        let edition = self.edition;
        for (i, win) in self.windows.iter_mut().enumerate() {
            let old_states = win.caption_states;
            if Some(i) == top_idx {
                let fl = win.frame_layout(edition);
                win.caption_states.minimize = if fl.min_btn.contains(x, y) {
                    ControlState::Hover
                } else {
                    ControlState::Normal
                };
                win.caption_states.maximize = if fl.max_btn.contains(x, y) {
                    ControlState::Hover
                } else {
                    ControlState::Normal
                };
                win.caption_states.close = if fl.close_btn.contains(x, y) {
                    ControlState::Hover
                } else {
                    ControlState::Normal
                };
            } else {
                win.caption_states.minimize = ControlState::Normal;
                win.caption_states.maximize = ControlState::Normal;
                win.caption_states.close = ControlState::Normal;
            }
            if win.caption_states != old_states {
                self.dirty.mark_dirty(win.rect);
            }
        }
    }

    /// Handle pointer press in framebuffer coordinates.
    pub fn on_mouse_down(&mut self, x: i32, y: i32, btn: MouseButton) {
        if btn != MouseButton::Left {
            if self.start_menu_open && !self.layout.start_menu_rect.contains(x, y) {
                self.close_start_menu();
            }
            return;
        }

        // 1. Start Menu open: check item click or outside dismiss.
        if self.start_menu_open {
            if self.layout.start_menu_rect.contains(x, y) {
                if let Some(item) = self
                    .start_menu_items
                    .iter()
                    .find(|i| i.rect.contains(x, y))
                    .cloned()
                {
                    if item.is_shutdown {
                        self.command_queue.push(GuestLaunchCommand::Shutdown);
                    } else if !item.exe_path.is_empty() {
                        self.command_queue.push(GuestLaunchCommand::LaunchExe {
                            path: item.exe_path,
                            args: item.exe_args,
                        });
                    }
                    self.close_start_menu();
                }
                return;
            }
            if self.layout.start_button.contains(x, y) {
                self.close_start_menu();
                return;
            }
            self.close_start_menu();
        }

        // 2. Start button click -> open Start Menu in 0ms.
        if self.layout.start_button.contains(x, y) {
            self.start_menu_open = true;
            self.start_button_state = ControlState::Pressed;
            self.hovered_start_item = None;
            self.dirty.mark_dirty(self.layout.start_button);
            self.dirty.mark_dirty(self.layout.start_menu_rect);
            return;
        }

        // 3. Show Desktop / Aero Peek pill click.
        if !self.layout.show_desktop_rect.is_empty() && self.layout.show_desktop_rect.contains(x, y)
        {
            self.toggle_show_desktop();
            return;
        }

        // 4. Quick Launch item click.
        if let Some(ql) = self
            .quick_launch
            .iter()
            .find(|q| q.rect.contains(x, y))
            .cloned()
        {
            self.command_queue.push(GuestLaunchCommand::LaunchExe {
                path: ql.exe_path,
                args: ql.exe_args,
            });
            return;
        }

        // 5. Taskbar button click (minimize / restore / focus).
        if let Some(tb_btn) = self
            .taskbar_buttons
            .iter()
            .find(|b| b.rect.contains(x, y))
            .cloned()
        {
            self.handle_taskbar_button_click(tb_btn.hwnd);
            return;
        }

        // Ignore other clicks inside taskbar strip.
        if self.layout.taskbar.contains(x, y) {
            return;
        }

        // 6. Open windows (topmost in z-order).
        if let Some(win_idx) = self.hit_test_window(x, y) {
            let hwnd = self.windows[win_idx].hwnd;
            let fl = self.windows[win_idx].frame_layout(self.edition);
            let win_rect = self.windows[win_idx].rect;
            let maximized = self.windows[win_idx].maximized;

            // Caption buttons.
            if fl.close_btn.contains(x, y) {
                self.close_window(hwnd);
                self.command_queue.push(GuestLaunchCommand::CloseHwnd(hwnd));
                return;
            }
            if fl.min_btn.contains(x, y) {
                self.minimize_window(hwnd);
                return;
            }
            if fl.max_btn.contains(x, y) {
                self.toggle_maximize_window(hwnd);
                return;
            }

            // Bring window to front and emit FocusHwnd.
            if !self.windows[win_idx].active {
                self.focus_window(hwnd);
                self.command_queue.push(GuestLaunchCommand::FocusHwnd(hwnd));
            }

            // Bottom-right resize grip (10x10 corner when not maximized).
            if !maximized
                && x >= win_rect.right() - 10
                && y >= win_rect.bottom() - 10
            {
                self.active_drag = ActiveDrag::ResizeWindow {
                    hwnd,
                    start_x: x,
                    start_y: y,
                    orig_rect: win_rect,
                };
                return;
            }

            // Titlebar drag move (when not maximized).
            if !maximized && fl.titlebar_rect.contains(x, y) {
                self.active_drag = ActiveDrag::MoveWindow {
                    hwnd,
                    offset_x: x - win_rect.x,
                    offset_y: y - win_rect.y,
                };
                return;
            }
            return;
        }

        // 7. Desktop icon hit-test (single click select, double-click launch).
        if let Some(icon_idx) = self
            .desktop_icons
            .iter()
            .position(|icon| icon.rect.contains(x, y))
        {
            let icon_id = self.desktop_icons[icon_idx].id;
            for (i, icon) in self.desktop_icons.iter_mut().enumerate() {
                icon.selected = i == icon_idx;
            }
            self.dirty.mark_dirty(self.layout.work_area);

            let is_double_click = self.last_click_icon_id == Some(icon_id)
                && self.elapsed_ms.saturating_sub(self.last_click_ms) <= 500;
            if is_double_click {
                let icon = &self.desktop_icons[icon_idx];
                self.command_queue.push(GuestLaunchCommand::LaunchExe {
                    path: icon.exe_path.clone(),
                    args: icon.exe_args.clone(),
                });
                self.last_click_icon_id = None;
            } else {
                self.last_click_icon_id = Some(icon_id);
                self.last_click_ms = self.elapsed_ms;
            }
            return;
        }

        // 8. Empty desktop click -> clear selection and begin rubber-band drag_select.
        for icon in &mut self.desktop_icons {
            icon.selected = false;
        }
        self.last_click_icon_id = None;
        self.active_drag = ActiveDrag::DesktopSelect {
            anchor_x: x,
            anchor_y: y,
        };
        self.drag_select = Some(Rect::new(x, y, 0, 0));
        self.dirty.mark_dirty(self.layout.work_area);
    }

    /// Handle pointer release.
    pub fn on_mouse_up(&mut self, x: i32, y: i32, btn: MouseButton) {
        if btn != MouseButton::Left {
            return;
        }
        if let Some(sel) = self.drag_select.take() {
            self.dirty.mark_dirty(sel);
        }
        self.active_drag = ActiveDrag::None;

        if self.start_button_state == ControlState::Pressed {
            self.start_button_state = if self.layout.start_button.contains(x, y) {
                ControlState::Hover
            } else {
                ControlState::Normal
            };
            self.dirty.mark_dirty(self.layout.start_button);
        }
    }

    /// Handle mouse wheel delta (`dz > 0` scrolls up, `dz < 0` scrolls down).
    pub fn on_mouse_wheel(&mut self, dz: i32) {
        if dz == 0 {
            return;
        }
        if let Some(win) = self
            .windows
            .iter_mut()
            .filter(|w| w.active && !w.minimized)
            .max_by_key(|w| w.z_order)
        {
            win.scroll_y = (win.scroll_y - dz * 24).max(0);
            self.dirty.mark_dirty(win.rect);
        }
    }

    /// Handle keyboard press (`vk` is a Win32 virtual-key code).
    pub fn on_key_down(&mut self, vk: u32, mods: KeyModifiers) {
        match vk {
            VK_LWIN | VK_RWIN => {
                if self.start_menu_open {
                    self.close_start_menu();
                } else {
                    self.start_menu_open = true;
                    self.hovered_start_item = None;
                    self.dirty.mark_dirty(self.layout.start_button);
                    self.dirty.mark_dirty(self.layout.start_menu_rect);
                }
            }
            VK_ESCAPE => {
                if self.start_menu_open {
                    self.close_start_menu();
                } else if let Some(sel) = self.drag_select.take() {
                    self.active_drag = ActiveDrag::None;
                    self.dirty.mark_dirty(sel);
                }
            }
            VK_F4 if mods.alt => {
                if let Some(hwnd) = self
                    .windows
                    .iter()
                    .filter(|w| w.active && !w.minimized)
                    .max_by_key(|w| w.z_order)
                    .map(|w| w.hwnd)
                {
                    self.close_window(hwnd);
                    self.command_queue.push(GuestLaunchCommand::CloseHwnd(hwnd));
                }
            }
            VK_D if mods.win => {
                self.toggle_show_desktop();
            }
            VK_RETURN if !self.start_menu_open => {
                let to_launch: Vec<(String, String)> = self
                    .desktop_icons
                    .iter()
                    .filter(|i| i.selected)
                    .map(|i| (i.exe_path.clone(), i.exe_args.clone()))
                    .collect();
                for (path, args) in to_launch {
                    self.command_queue
                        .push(GuestLaunchCommand::LaunchExe { path, args });
                }
            }
            _ => {}
        }
    }

    /// Handle viewport resize event.
    pub fn on_resize(&mut self, w: u32, h: u32) {
        self.resize(w, h);
    }

    /// Advance shell timers and taskbar clock by `dt_ms` milliseconds.
    pub fn tick(&mut self, dt_ms: u32) {
        self.elapsed_ms = self.elapsed_ms.saturating_add(dt_ms as u64);
        self.clock_accum_ms = self.clock_accum_ms.saturating_add(dt_ms as u64);
        if self.clock_accum_ms >= 60_000 {
            let mins = (self.clock_accum_ms / 60_000) as u32;
            self.clock_accum_ms %= 60_000;
            let total_mins = (self.clock_hour as u32) * 60 + (self.clock_minute as u32) + mins;
            self.clock_hour = ((total_mins / 60) % 24) as u8;
            self.clock_minute = (total_mins % 60) as u8;
            let (h12, ampm) = match self.clock_hour {
                0 => (12, "AM"),
                1..=11 => (self.clock_hour, "AM"),
                12 => (12, "PM"),
                h => (h - 12, "PM"),
            };
            self.clock_text = format!("{}:{:02} {}", h12, self.clock_minute, ampm);
            self.dirty.mark_dirty(self.layout.tray_area);
            self.dirty.mark_dirty(self.layout.clock_rect);
        }
    }

    fn close_start_menu(&mut self) {
        if self.start_menu_open {
            self.start_menu_open = false;
            self.hovered_start_item = None;
            self.start_button_state = ControlState::Normal;
            self.dirty.mark_dirty(self.layout.start_menu_rect);
            self.dirty.mark_dirty(self.layout.start_button);
        }
    }

    fn hit_test_window(&self, x: i32, y: i32) -> Option<usize> {
        self.windows
            .iter()
            .enumerate()
            .filter(|(_, w)| !w.minimized && w.rect.contains(x, y))
            .max_by_key(|(_, w)| w.z_order)
            .map(|(i, _)| i)
    }

    fn handle_taskbar_button_click(&mut self, hwnd: u32) {
        let Some(win) = self.windows.iter().find(|w| w.hwnd == hwnd) else {
            return;
        };
        if win.minimized {
            self.focus_window(hwnd);
            self.command_queue.push(GuestLaunchCommand::RestoreHwnd(hwnd));
            self.command_queue.push(GuestLaunchCommand::FocusHwnd(hwnd));
        } else if win.active {
            self.minimize_window(hwnd);
        } else {
            self.focus_window(hwnd);
            self.command_queue.push(GuestLaunchCommand::FocusHwnd(hwnd));
        }
    }

    fn minimize_window(&mut self, hwnd: u32) {
        if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
            let old_r = win.rect;
            win.minimized = true;
            win.active = false;
            self.dirty.mark_dirty(old_r);
            self.command_queue.push(GuestLaunchCommand::MinimizeHwnd(hwnd));
        }
        if let Some(top) = self
            .windows
            .iter_mut()
            .filter(|w| !w.minimized)
            .max_by_key(|w| w.z_order)
        {
            top.active = true;
        }
        self.sync_taskbar_buttons();
        self.dirty.mark_dirty(self.layout.taskbar);
    }

    fn toggle_maximize_window(&mut self, hwnd: u32) {
        let wa = self.layout.work_area;
        if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
            let old_r = win.rect;
            if win.maximized {
                win.maximized = false;
                win.rect = win.restore_rect;
                self.command_queue.push(GuestLaunchCommand::RestoreHwnd(hwnd));
            } else {
                win.restore_rect = win.rect;
                win.maximized = true;
                win.rect = wa;
                self.command_queue.push(GuestLaunchCommand::MaximizeHwnd(hwnd));
            }
            self.dirty.mark_dirty(old_r.union(win.rect));
        }
        self.clamp_windows_to_work_area();
    }

    fn toggle_show_desktop(&mut self) {
        let any_visible = self.windows.iter().any(|w| !w.minimized);
        if any_visible {
            self.show_desktop_saved.clear();
            for win in &mut self.windows {
                if !win.minimized {
                    self.show_desktop_saved.push(win.hwnd);
                    win.minimized = true;
                    win.active = false;
                    self.command_queue
                        .push(GuestLaunchCommand::MinimizeHwnd(win.hwnd));
                }
            }
        } else {
            let saved = std::mem::take(&mut self.show_desktop_saved);
            for hwnd in saved {
                if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
                    win.minimized = false;
                    self.command_queue.push(GuestLaunchCommand::RestoreHwnd(hwnd));
                }
            }
            if let Some(top) = self
                .windows
                .iter_mut()
                .filter(|w| !w.minimized)
                .max_by_key(|w| w.z_order)
            {
                top.active = true;
                self.command_queue
                    .push(GuestLaunchCommand::FocusHwnd(top.hwnd));
            }
        }
        self.sync_taskbar_buttons();
        self.dirty.mark_full();
    }
}
