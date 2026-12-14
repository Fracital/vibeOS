#![forbid(unsafe_code)]

//! 1:1 port of Microsoft Windows NT 5.1 `calc.exe`.
//!
//! Submodules:
//! - [`rc`]: Control IDs (`IDC_*`), menu resources (`IDM_*`), dialog templates,
//!   string tables, and key colors from `resource.h`, `calc.rc`, and `scikeys.c`.
//! - [`engine`]: `ProcessCommands`, `DoOperation`, `SciCalcFunctions`, `DisplayNum`,
//!   `SetRadix`, `MenuFunctions`, and `CALCINPUTOBJ` from `scicomm.c`, `scioper.c`,
//!   `scifunc.c`, `scidisp.c`, `sciset.c`, `scimenu.c`, and `input.c`.
//! - [`wndproc`]: `CalcWndProc`, `SubDispEditProc`, `ParseCmdLine`, and
//!   `IDA_ACCELTABLE` dispatch from `sciproc.c`, `calc.c`, and `calc.rc`.

pub mod engine;
pub mod rc;
pub mod wndproc;

pub use engine::{AngleMode, CalcEngine, CalcInputObj, CalcNum, CalcView, NumFmt, WordWidth};
pub use rc::{
    ControlKind, ControlTemplate, DialogTemplate, MenuItem, MenuPopup, MenuResource,
    DIALOG_SCIENTIFIC, DIALOG_STANDARD, ERROR_STRINGS, MENU_SCIENTIFIC_DEC, MENU_SCIENTIFIC_HEX,
    MENU_STANDARD,
};
pub use wndproc::{AccelInput, CalcWindow, CustomDrawRequest, CustomDrawResult};

#[cfg(test)]
mod tests {
    use super::engine::*;
    use super::rc::*;
    use super::wndproc::*;

    #[test]
    fn resource_id_invariants_match_winmain_asserts() {
        // PORT-REF: calc.exe:calc.c:WinMain
        assert_eq!(IDC_F - IDC_0, 15);
        assert_eq!(IDC_PWR - IDC_AND, 95 - 86);
        assert_eq!(IDC_EQU - IDC_CHOP, 112 - 96);
        assert_eq!(MENU_STANDARD.popups.len(), 3);
        assert_eq!(MENU_STANDARD.popups[0].title, "&Edit");
        assert_eq!(MENU_STANDARD.popups[1].title, "&View");
        assert_eq!(MENU_STANDARD.popups[2].title, "&Help");
        assert_eq!(ERROR_STRINGS[SCERR_DIVIDEZERO], "Cannot divide by zero.");
        assert_eq!(ERROR_STRINGS[SCERR_DOMAIN], "Invalid input for function.");
        assert_eq!(get_key_color(IDC_0, false, false), COLOR_BLUE);
        assert_eq!(get_key_color(IDC_ADD, false, false), COLOR_RED);
        assert_eq!(get_key_color(IDC_SIN, false, false), COLOR_PURPLE);
        assert_eq!(get_key_color(IDC_REC, true, false), COLOR_BLUE);
        assert_eq!(get_key_color(IDC_REC, false, false), COLOR_PURPLE);
    }

    #[test]
    fn standard_mode_left_to_right_vs_scientific_precedence() {
        // Standard mode: 2 + 3 * 4 = 20 (no precedence).
        let mut std_calc = CalcEngine::with_view(CalcView::Standard);
        std_calc.process_commands(&[IDC_2, IDC_ADD, IDC_3, IDC_MUL, IDC_4, IDC_EQU]);
        assert_eq!(std_calc.display_trimmed(), "20.");

        // Scientific mode: 2 + 3 * 4 = 14 (precedence: * > +).
        let mut sci_calc = CalcEngine::with_view(CalcView::Scientific);
        sci_calc.process_commands(&[IDC_2, IDC_ADD, IDC_3, IDC_MUL, IDC_4, IDC_EQU]);
        assert_eq!(sci_calc.display_trimmed(), "14.");

        // Scientific mode: 2 + 3 * 4 ^ 2 = 50 (precedence: ^ > * > +).
        sci_calc.process_commands(&[
            IDC_CLEAR, IDC_2, IDC_ADD, IDC_3, IDC_MUL, IDC_4, IDC_PWR, IDC_2, IDC_EQU,
        ]);
        assert_eq!(sci_calc.display_trimmed(), "50.");
    }

    #[test]
    fn parentheses_stack_and_indicator() {
        let mut calc = CalcEngine::with_view(CalcView::Scientific);
        // ( 2 + 3 ) * 4 = 20
        calc.process_command(IDC_OPENP);
        assert_eq!(calc.par_text, "(=1");
        assert_eq!(calc.display_raw(), "(");
        calc.process_commands(&[IDC_2, IDC_ADD, IDC_3, IDC_CLOSEP]);
        assert_eq!(calc.par_text, "");
        assert_eq!(calc.display_trimmed(), "5.");
        calc.process_commands(&[IDC_MUL, IDC_4, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "20.");

        // Nested: ( ( 1 + 2 ) * ( 3 + 4 ) ) = 21
        calc.process_commands(&[
            IDC_CLEAR, IDC_OPENP, IDC_OPENP, IDC_1, IDC_ADD, IDC_2, IDC_CLOSEP, IDC_MUL, IDC_OPENP,
            IDC_3, IDC_ADD, IDC_4, IDC_CLOSEP, IDC_CLOSEP, IDC_EQU,
        ]);
        assert_eq!(calc.display_trimmed(), "21.");
        assert_eq!(calc.par_text, "");
    }

    #[test]
    fn repeated_equals_and_operator_change() {
        let mut calc = CalcEngine::with_view(CalcView::Standard);
        calc.process_commands(&[IDC_3, IDC_ADD, IDC_4, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "7.");
        calc.process_command(IDC_EQU);
        assert_eq!(calc.display_trimmed(), "11.");
        calc.process_command(IDC_EQU);
        assert_eq!(calc.display_trimmed(), "15.");

        // 5 + = -> 10
        calc.process_commands(&[IDC_CLEAR, IDC_5, IDC_ADD, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "10.");

        // Operator replacement: 5 + - 3 = 2
        calc.process_commands(&[IDC_CLEAR, IDC_5, IDC_ADD, IDC_SUB, IDC_3, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "2.");
    }

    #[test]
    fn percent_and_sqrt_in_standard_mode() {
        let mut win = CalcWindow::with_view(CalcView::Standard);
        // 200 + 15 % = 230 (WM_COMMAND translates IDC_MOD -> IDC_PERCENT in Standard mode)
        for &cmd in &[IDC_2, IDC_0, IDC_0, IDC_ADD, IDC_1, IDC_5, IDC_MOD, IDC_EQU] {
            win.click(cmd);
        }
        assert_eq!(win.engine.display_trimmed(), "230.");

        // sqrt(9) = 3
        for &cmd in &[IDC_CLEAR, IDC_9, IDC_SQRT] {
            win.click(cmd);
        }
        assert_eq!(win.engine.display_trimmed(), "3.");
    }

    #[test]
    fn inv_and_hyp_scientific_functions() {
        let mut calc = CalcEngine::with_view(CalcView::Scientific);

        // sin(30 deg) = 0.5
        calc.process_commands(&[IDC_3, IDC_0, IDC_SIN]);
        assert_eq!(calc.display_trimmed(), "0.5");

        // Inv + sin(0.5) = 30 deg, and b_inv clears automatically
        calc.process_commands(&[IDC_INV, IDC_SIN]);
        assert_eq!(calc.display_trimmed(), "30.");
        assert!(!calc.b_inv);

        // cos(90 deg) = 0
        calc.process_commands(&[IDC_CLEAR, IDC_9, IDC_0, IDC_COS]);
        assert_eq!(calc.display_trimmed(), "0.");

        // Inv + cos(0) = 90 deg
        calc.process_commands(&[IDC_INV, IDC_COS]);
        assert_eq!(calc.display_trimmed(), "90.");

        // Inv + tan(1) = 45 deg
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_INV, IDC_TAN]);
        assert_eq!(calc.display_trimmed(), "45.");

        // Grads mode: sin(100 grad) = 1
        calc.process_commands(&[IDC_CLEAR, IDM_GRAD, IDC_1, IDC_0, IDC_0, IDC_SIN]);
        assert_eq!(calc.display_trimmed(), "1.");

        // Radians mode: cos(pi) = -1
        calc.process_commands(&[IDC_CLEAR, IDM_RAD, IDC_PI, IDC_COS]);
        assert_eq!(calc.display_trimmed(), "-1.");

        // Hyp + sin(0) = 0, Hyp + cos(0) = 1, and b_hyp clears
        calc.process_commands(&[IDC_CLEAR, IDC_0, IDC_HYP, IDC_COS]);
        assert_eq!(calc.display_trimmed(), "1.");
        assert!(!calc.b_hyp);

        // Inv + Hyp + sin(sinh(1)) = 1
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_HYP, IDC_SIN, IDC_INV, IDC_HYP, IDC_SIN]);
        assert_eq!(calc.display_trimmed(), "1.");
        assert!(!calc.b_inv);
        assert!(!calc.b_hyp);

        // Inv + ln(1) = e, then ln(e) = 1
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_INV, IDC_LN, IDC_LN]);
        assert_eq!(calc.display_trimmed(), "1.");

        // Inv + log(3) = 1000, then log(1000) = 3
        calc.process_commands(&[IDC_CLEAR, IDC_3, IDC_INV, IDC_LOG]);
        assert_eq!(calc.display_trimmed(), "1000.");
        calc.process_command(IDC_LOG);
        assert_eq!(calc.display_trimmed(), "3.");

        // 5! = 120
        calc.process_commands(&[IDC_CLEAR, IDC_5, IDC_FAC]);
        assert_eq!(calc.display_trimmed(), "120.");

        // 27 Inv x^3 = 3
        calc.process_commands(&[IDC_CLEAR, IDC_2, IDC_7, IDC_INV, IDC_CUB]);
        assert_eq!(calc.display_trimmed(), "3.");

        // 16 Inv x^y 4 = 2 (4th root of 16)
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_6, IDC_INV, IDC_PWR, IDC_4, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "2.");
    }

    #[test]
    fn hex_dec_oct_bin_radix_and_word_width_masking() {
        let mut calc = CalcEngine::with_view(CalcView::Scientific);

        // 255 Dec -> FF Hex -> 377 Oct -> 11111111 Bin
        calc.process_commands(&[IDC_2, IDC_5, IDC_5, IDC_HEX]);
        assert_eq!(calc.display_trimmed(), "FF");
        calc.process_command(IDC_OCT);
        assert_eq!(calc.display_trimmed(), "377");
        calc.process_command(IDC_BIN);
        assert_eq!(calc.display_trimmed(), "11111111");
        calc.process_command(IDC_DEC);
        assert_eq!(calc.display_trimmed(), "255.");

        // Two's complement & word-width masking: -1 in Byte / Word / Dword / Qword
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_SIGN, IDC_HEX]);
        assert_eq!(calc.display_trimmed(), "FFFFFFFFFFFFFFFF");
        calc.process_command(IDC_DWORD);
        assert_eq!(calc.display_trimmed(), "FFFFFFFF");
        calc.process_command(IDC_WORD);
        assert_eq!(calc.display_trimmed(), "FFFF");
        calc.process_command(IDC_BYTE);
        assert_eq!(calc.display_trimmed(), "FF");

        // Bitwise ops in Hex Byte mode: 0F And F0 = 0, 0F Or F0 = FF, FF Xor 0F = F0
        calc.process_commands(&[IDC_CLEAR, IDC_F, IDC_AND, IDC_F, IDC_0, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "0");
        calc.process_commands(&[IDC_CLEAR, IDC_F, IDC_OR, IDC_F, IDC_0, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "FF");
        calc.process_commands(&[IDC_XOR, IDC_F, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "F0");

        // Not F0 in Byte mode -> F
        calc.process_command(IDC_COM);
        assert_eq!(calc.display_trimmed(), "F");

        // Lsh and Inv+Lsh (Rsh): 1 << 4 = 10 (hex), 10 >> 2 = 4
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_LSHF, IDC_4, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "10");
        calc.process_commands(&[IDC_INV, IDC_LSHF, IDC_2, IDC_EQU]);
        assert_eq!(calc.display_trimmed(), "4");
    }

    #[test]
    fn fe_scientific_notation_and_memory_operations() {
        let mut calc = CalcEngine::with_view(CalcView::Scientific);

        // F-E toggle on 125
        calc.process_commands(&[IDC_1, IDC_2, IDC_5, IDC_FE]);
        assert_eq!(calc.display_trimmed(), "1.25e+2");
        calc.process_command(IDC_FE);
        assert_eq!(calc.display_trimmed(), "125.");

        // Memory: MS, M+, MR, MC
        calc.process_commands(&[IDC_CLEAR, IDC_4, IDC_2, IDC_STORE]);
        assert_eq!(calc.mem_text, " M");
        calc.process_commands(&[IDC_CLEAR, IDC_8, IDC_MPLUS]);
        assert_eq!(calc.mem_text, " M");
        calc.process_commands(&[IDC_CLEAR, IDC_RECALL]);
        assert_eq!(calc.display_trimmed(), "50.");
        calc.process_command(IDC_MCLEAR);
        assert_eq!(calc.mem_text, "");
        calc.process_command(IDC_RECALL);
        assert_eq!(calc.display_trimmed(), "0.");
    }

    #[test]
    fn divide_by_zero_and_invalid_input_error_states() {
        let mut calc = CalcEngine::with_view(CalcView::Scientific);

        // 5 / 0 = -> "Cannot divide by zero."
        calc.process_commands(&[IDC_5, IDC_DIV, IDC_0, IDC_EQU]);
        assert!(calc.b_error);
        assert_eq!(calc.display_raw(), "Cannot divide by zero.");

        // Further digit input is blocked and beeps while in error state
        let beeps_before = calc.beep_count;
        calc.process_command(IDC_7);
        assert_eq!(calc.beep_count, beeps_before + 1);
        assert_eq!(calc.display_raw(), "Cannot divide by zero.");

        // CE clears error state
        calc.process_command(IDC_CENTR);
        assert!(!calc.b_error);
        assert_eq!(calc.display_trimmed(), "0.");

        // 0 -> 1/x -> "Cannot divide by zero."
        calc.process_command(IDC_REC);
        assert!(calc.b_error);
        assert_eq!(calc.display_raw(), "Cannot divide by zero.");

        // ln(-1) -> "Invalid input for function."
        calc.process_commands(&[IDC_CLEAR, IDC_1, IDC_SIGN, IDC_LN]);
        assert!(calc.b_error);
        assert_eq!(calc.display_raw(), "Invalid input for function.");

        // asin(2) -> "Invalid input for function."
        calc.process_commands(&[IDC_CLEAR, IDC_2, IDC_INV, IDC_SIN]);
        assert!(calc.b_error);
        assert_eq!(calc.display_raw(), "Invalid input for function.");
    }

    #[test]
    fn digit_grouping_and_wndproc_menus_and_accelerators() {
        let mut win = CalcWindow::with_view(CalcView::Standard);
        assert_eq!(win.active_dialog_id, IDD_STANDARD);
        assert_eq!(win.active_menu_id, IDM_CALCMENU);

        // Digit grouping in decimal mode
        win.click(IDM_USE_SEPARATOR);
        for &d in &[IDC_1, IDC_2, IDC_3, IDC_4, IDC_5, IDC_6, IDC_7] {
            win.click(d);
        }
        assert_eq!(win.get_dlg_item_text(IDC_DISPLAY), "1,234,567. ");

        // Copy strips trailing decimal point, Paste replays expression
        win.click(IDM_COPY);
        assert_eq!(win.engine.clipboard, "1234567");
        win.wnd_proc(WM_INITMENUPOPUP, 0, 0);
        assert!(win.paste_enabled);

        // Switch to Scientific view via View -> Scientific
        win.click(IDM_SC);
        assert_eq!(win.active_dialog_id, IDD_SCIENTIFIC);
        assert_eq!(win.active_menu_id, IDM_DECCALCMENU);

        // Switch to Hex via F5 accelerator
        assert!(win.send_accelerator(AccelInput::VirtKey {
            vk: VK_F5,
            ctrl: false,
            shift: false,
        }));
        assert_eq!(win.active_menu_id, IDM_HEXCALCMENU);
        assert_eq!(win.last_flashed_button, Some(IDM_HEX));

        // Paste hex value with grouping enabled
        win.engine.clipboard = String::from("1A2B3C4D");
        win.click(IDM_PASTE);
        assert_eq!(win.get_dlg_item_text(IDC_DISPLAY), "1A2B 3C4D ");

        // Custom draw WM_NOTIFY
        let cd = win.handle_custom_draw(CustomDrawRequest {
            id_from: IDC_ADD,
            code: NM_CUSTOMDRAW,
            draw_stage: CDDS_PREPAINT,
            item_state: 0,
        });
        assert_eq!(cd.lresult, CDRF_SKIPDEFAULT);
        assert_eq!(cd.label, Some("+"));
        assert_eq!(cd.text_color, COLOR_RED);

        // WM_CLOSE posts quit
        win.wnd_proc(WM_CLOSE, 0, 0);
        assert!(win.quit_posted);
    }
}
