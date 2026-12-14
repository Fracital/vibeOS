//! 1:1 port of Windows NT 5.1 `notepad.exe` window procedure (`NPWndProc`, `NPCommand`, `NPSize`).

use alloc::string::ToString;

use super::rc::{
    translate_accelerator, M_ABOUT, M_CLEAR, M_COPY, M_CUT, M_DATETIME, M_EXIT, M_FIND,
    M_FINDNEXT, M_GOTO, M_HELP, M_NEW, M_OPEN, M_PAGESETUP, M_PASTE, M_PRINT, M_REPLACE, M_SAVE,
    M_SAVEAS, M_SELECTALL, M_SETFONT, M_STATUSBAR, M_UNDO, M_WW, VK_BACK, VK_DELETE, VK_DOWN,
    VK_END, VK_HOME, VK_LEFT, VK_RETURN, VK_RIGHT, VK_TAB, VK_UP,
};
use super::state::{DialogRequest, NotepadState, PendingAction};

// Win32 window message constants handled by NPWndProc.
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_FINDREPLACE: u32 = 0xC000;

// WM_SIZE wParam values.
pub const SIZE_RESTORED: usize = 0;
pub const SIZE_MINIMIZED: usize = 1;
pub const SIZE_MAXIMIZED: usize = 2;

// FINDREPLACE.Flags constants from commdlg.h.
pub const FR_DOWN: u32 = 0x0000_0001;
pub const FR_MATCHCASE: u32 = 0x0000_0004;
pub const FR_FINDNEXT: u32 = 0x0000_0008;
pub const FR_REPLACE: u32 = 0x0000_0010;
pub const FR_REPLACEALL: u32 = 0x0000_0020;
pub const FR_DIALOGTERM: u32 = 0x0000_0040;

/// Keyboard modifier state passed alongside `WM_KEYDOWN`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct KeyModifiers {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
}

/// Computes the edit control viewport height, accounting for the status bar when visible.
// PORT-REF: notepad.exe:notepad.c:NPSize
pub fn np_size(state: &mut NotepadState, cx_new: i32, cy_new: i32) -> (i32, i32) {
    state.client_width = cx_new.max(0);
    state.client_height = cy_new.max(0);
    let edit_height = if state.status_bar {
        (state.client_height - state.status_height).max(0)
    } else {
        state.client_height
    };
    (state.client_width, edit_height)
}

/// Notepad command dispatcher (`NPCommand` in `notepad.c`).
// PORT-REF: notepad.exe:notepad.c:NPCommand
pub fn np_command(state: &mut NotepadState, cmd_id: u16, formatted_time_date: &str) -> bool {
    match cmd_id {
        M_EXIT => {
            if state.check_save(PendingAction::Close) {
                state.closed = true;
            }
        }
        M_NEW => {
            state.new_document(true);
        }
        M_OPEN => {
            if state.check_save(PendingAction::Open) {
                state.pending_dialog = Some(DialogRequest::OpenFile);
            }
        }
        M_SAVE => {
            state.save_as = state.opened_as;
            if !state.untitled {
                let fname = state.file_name.clone();
                let _ = state.save_bytes(&fname, state.save_as);
            } else {
                state.pending_dialog = Some(DialogRequest::SaveAs {
                    default_name: "*.txt".to_string(),
                    encoding: state.opened_as,
                });
            }
        }
        M_SAVEAS => {
            let default_name = if state.untitled {
                "*.txt".to_string()
            } else {
                state.file_name.clone()
            };
            state.pending_dialog = Some(DialogRequest::SaveAs {
                default_name,
                encoding: state.opened_as,
            });
        }
        M_PAGESETUP => {
            state.pending_dialog = Some(DialogRequest::PageSetup);
        }
        M_PRINT => {
            state.pending_dialog = Some(DialogRequest::Print);
        }
        M_UNDO => {
            state.undo();
        }
        M_CUT => {
            state.cut();
        }
        M_COPY => {
            state.copy();
        }
        M_PASTE => {
            state.paste();
        }
        M_CLEAR => {
            state.clear_selection();
        }
        M_SELECTALL => {
            state.select_all();
        }
        M_REPLACE => {
            state.find_replace.dialog_open = true;
            state.find_replace.is_replace_dialog = true;
            state.pending_dialog = Some(DialogRequest::Replace);
        }
        M_FINDNEXT => {
            if !state.find_replace.search.is_empty() {
                state.search(false);
            } else {
                state.find_replace.dialog_open = true;
                state.find_replace.is_replace_dialog = false;
                state.pending_dialog = Some(DialogRequest::Find);
            }
        }
        M_FIND => {
            state.find_replace.dialog_open = true;
            state.find_replace.is_replace_dialog = false;
            state.pending_dialog = Some(DialogRequest::Find);
        }
        M_GOTO => {
            if !state.word_wrap {
                let current_line = state.line_from_char(state.sel_start) + 1;
                state.pending_dialog = Some(DialogRequest::Goto { current_line });
            }
        }
        M_DATETIME => {
            state.insert_date_time(false, formatted_time_date);
        }
        M_WW => {
            state.toggle_word_wrap();
        }
        M_SETFONT => {
            state.pending_dialog = Some(DialogRequest::Font);
        }
        M_STATUSBAR => {
            if !state.word_wrap {
                state.toggle_status_bar();
            }
        }
        M_HELP => {
            state.pending_dialog = Some(DialogRequest::HelpTopics);
        }
        M_ABOUT => {
            state.pending_dialog = Some(DialogRequest::About);
        }
        _ => return false,
    }
    true
}

/// Main window procedure matching `notepad.c:NPWndProc`.
// PORT-REF: notepad.exe:notepad.c:NPWndProc
pub fn np_wnd_proc(
    state: &mut NotepadState,
    message: u32,
    wparam: usize,
    lparam: isize,
    mods: KeyModifiers,
    formatted_time_date: &str,
) -> isize {
    match message {
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            if np_command(state, cmd_id, formatted_time_date) {
                0
            } else {
                1
            }
        }
        WM_CLOSE => {
            if state.check_save(PendingAction::Close) {
                state.closed = true;
            }
            0
        }
        WM_DESTROY => {
            state.closed = true;
            0
        }
        WM_SIZE => {
            if wparam == SIZE_RESTORED || wparam == SIZE_MAXIMIZED {
                let cx = (lparam & 0xFFFF) as i16 as i32;
                let cy = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                np_size(state, cx, cy);
            }
            0
        }
        WM_INITMENU => {
            let _ = state.reset_menu();
            0
        }
        WM_KEYDOWN => {
            let vk = (wparam & 0xFFFF) as u16;
            if let Some(cmd_id) = translate_accelerator(vk, mods.ctrl, mods.alt, mods.shift) {
                if cmd_id == M_CLEAR && state.sel_start == state.sel_end {
                    state.delete_key();
                } else {
                    np_command(state, cmd_id, formatted_time_date);
                }
                return 0;
            }

            match vk {
                VK_BACK => {
                    state.backspace();
                }
                VK_DELETE => {
                    state.delete_key();
                }
                VK_RETURN => {
                    state.replace_selection_text("\r\n");
                }
                VK_TAB => {
                    state.replace_selection_text("\t");
                }
                VK_LEFT => {
                    let pos = state.sel_start.saturating_sub(1);
                    state.set_selection(pos, pos);
                }
                VK_RIGHT => {
                    let pos = (state.sel_end + 1).min(state.char_len());
                    state.set_selection(pos, pos);
                }
                VK_HOME => {
                    let line = state.line_from_char(state.sel_start);
                    let start = state.line_index(line).unwrap_or(0);
                    state.set_selection(start, start);
                }
                VK_END => {
                    let line = state.line_from_char(state.sel_start);
                    let end = state
                        .line_index(line + 1)
                        .map_or(state.char_len(), |next_start| next_start.saturating_sub(1));
                    state.set_selection(end, end);
                }
                VK_UP => {
                    let line = state.line_from_char(state.sel_start);
                    if line > 0 {
                        let col = state
                            .sel_start
                            .saturating_sub(state.line_index(line).unwrap_or(0));
                        let prev_start = state.line_index(line - 1).unwrap_or(0);
                        let prev_end = state
                            .line_index(line)
                            .map_or(state.char_len(), |s| s.saturating_sub(1));
                        let target = (prev_start + col).min(prev_end);
                        state.set_selection(target, target);
                    }
                }
                VK_DOWN => {
                    let line = state.line_from_char(state.sel_start);
                    if let Some(next_start) = state.line_index(line + 1) {
                        let col = state
                            .sel_start
                            .saturating_sub(state.line_index(line).unwrap_or(0));
                        let next_end = state
                            .line_index(line + 2)
                            .map_or(state.char_len(), |s| s.saturating_sub(1));
                        let target = (next_start + col).min(next_end);
                        state.set_selection(target, target);
                    }
                }
                _ => {}
            }
            0
        }
        WM_CHAR => {
            if let Some(ch) = char::from_u32(wparam as u32) {
                match ch {
                    '\x08' => state.backspace(),
                    '\r' => state.replace_selection_text("\r\n"),
                    '\t' => state.replace_selection_text("\t"),
                    c if !c.is_control() => {
                        let mut buf = [0u8; 4];
                        let s = c.encode_utf8(&mut buf);
                        state.replace_selection_text(s);
                    }
                    _ => {}
                }
            }
            0
        }
        WM_FINDREPLACE => {
            let flags = wparam as u32;
            state.find_replace.reverse = (flags & FR_DOWN) == 0;
            state.find_replace.case_sensitive = (flags & FR_MATCHCASE) != 0;

            if (flags & FR_FINDNEXT) != 0 {
                state.search(false);
            } else if (flags & FR_REPLACE) != 0 {
                state.replace_next();
            } else if (flags & FR_REPLACEALL) != 0 {
                state.replace_all();
            } else if (flags & FR_DIALOGTERM) != 0 {
                state.find_replace.dialog_open = false;
            }
            0
        }
        _ => 1,
    }
}
