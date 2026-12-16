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
pub mod stat_and_math;
pub mod ui;
pub mod wndproc;

pub use engine::{AngleMode, CalcEngine, CalcInputObj, CalcNum, CalcView, NumFmt, WordWidth};
pub use rc::{
    ControlKind, ControlTemplate, DialogTemplate, MenuItem, MenuPopup, MenuResource,
    DIALOG_PROGRAMMER, DIALOG_SCIENTIFIC, DIALOG_STANDARD, ERROR_STRINGS, MENU_PROGRAMMER,
    MENU_SCIENTIFIC_DEC, MENU_SCIENTIFIC_HEX, MENU_STANDARD,
};
pub use stat_and_math::{
    add_subtract_date, base_or_precision_changed, convert_data, convert_length, convert_mass,
    convert_temperature, date_difference, flip_the_bit, get_help_id, init_sci_calc,
    kill_time_calc, set_box, set_num_mode, set_radix, set_stat, stat_box_proc, stat_functions,
    switch_modes, time_calc, time_out_dlg_proc, time_out_message_box, watch_dog_thread_step,
    CalcHistory, CalcModeUi, CalendarDate, DataUnit, DateDiffResult, HistoryEntry, LengthUnit,
    MassUnit, StatBoxState, TemperatureUnit, WatchDogState,
};
pub use ui::{
    compute_text_placement, native_pixel_size, render_calc_rgba32, text_height_px, BitCell,
    CalcLayout, CalcRect, LaidOutControl, TextAlign, TextPlacement,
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

    #[test]
    fn stat_box_mean_sum_squares_stddev_and_controls() {
        use super::stat_and_math::*;

        let (mut engine, mut ui) = init_sci_calc(CalcView::Scientific, false);
        let mut stat = StatBoxState::new();
        set_stat(&mut engine, &mut stat, true);
        assert!(stat.open);
        assert!(stat.stat_keys_enabled);

        // Push 2, 4, 4, 4, 5, 5, 7, 9 (mean = 5, sum = 40, sum_sq = 232, pop_sd = 2, sample_sd = sqrt(32/7))
        for &v in &[2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0] {
            engine.ghno_num = CalcNum::Float(v);
            engine.display_num();
            stat_functions(&mut engine, &mut stat, IDC_DATA);
        }
        assert_eq!(stat.count(), 8);

        // Sum = 40
        stat_functions(&mut engine, &mut stat, IDC_SUM);
        assert!((engine.ghno_num.as_f64() - 40.0).abs() < 1e-12);

        // Mean = 5
        stat_functions(&mut engine, &mut stat, IDC_AVE);
        assert!((engine.ghno_num.as_f64() - 5.0).abs() < 1e-12);

        // Inv + Sum = Sum of squares = 232
        set_box(&mut engine, &mut ui, IDC_INV, true);
        stat_functions(&mut engine, &mut stat, IDC_SUM);
        assert!((engine.ghno_num.as_f64() - 232.0).abs() < 1e-12);

        // Inv + s = Population StdDev = 2.0
        stat_functions(&mut engine, &mut stat, IDC_DEV);
        assert!((engine.ghno_num.as_f64() - 2.0).abs() < 1e-12);

        // !Inv + s = Sample StdDev = sqrt(32 / 7)
        set_box(&mut engine, &mut ui, IDC_INV, false);
        stat_functions(&mut engine, &mut stat, IDC_DEV);
        let expected_sample_sd = (32.0_f64 / 7.0_f64).sqrt();
        assert!((engine.ghno_num.as_f64() - expected_sample_sd).abs() < 1e-12);

        // IDC_LOAD recalls selected item (last pushed = 9)
        stat_box_proc(&mut engine, &mut stat, WM_COMMAND, IDC_LOAD as usize, 0);
        assert!((engine.ghno_num.as_f64() - 9.0).abs() < 1e-12);

        // IDC_RET returns focus to main window
        assert!(stat_box_proc(&mut engine, &mut stat, WM_COMMAND, IDC_RET as usize, 0));
        assert!(stat.focus_returned_to_main);

        // IDC_CD deletes selected item, IDC_CAD clears all
        assert!(stat_box_proc(&mut engine, &mut stat, WM_COMMAND, IDC_CD as usize, 0));
        assert_eq!(stat.count(), 7);
        assert!(stat_box_proc(&mut engine, &mut stat, WM_COMMAND, IDC_CAD as usize, 0));
        assert_eq!(stat.count(), 0);

        // Mean on empty triggers divide-by-zero error
        stat_functions(&mut engine, &mut stat, IDC_AVE);
        assert!(engine.b_error);
        assert_eq!(engine.display_raw(), ERROR_STRINGS[SCERR_DIVIDEZERO]);
    }

    #[test]
    fn watchdog_help_math_radix_and_flip_bit() {
        use super::stat_and_math::*;

        let (mut engine, mut ui) = init_sci_calc(CalcView::Scientific, false);
        let mut wd = WatchDogState::new();

        time_calc(&mut engine, &mut wd, true);
        assert!(!watch_dog_thread_step(&mut wd, 5_000, IDNO));
        assert!(!watch_dog_thread_step(&mut wd, 10_000, IDNO));
        assert_eq!(wd.cms_wait, 20_000);
        assert!(watch_dog_thread_step(&mut wd, 20_000, IDYES));
        time_calc(&mut engine, &mut wd, false);
        assert!(engine.b_error);
        assert_eq!(engine.display_raw(), ERROR_STRINGS[SCERR_ABORTED]);
        kill_time_calc(&mut wd);
        assert!(wd.exiting);

        // Help IDs
        assert_eq!(get_help_id(IDC_SIN), CALC_SCI_SIN);
        assert_eq!(get_help_id(IDC_HEX), CALC_SCI_HEX);
        assert_eq!(get_help_id(IDC_DISPLAY), CALC_STD_VALUE);

        // Trig & antilog10 helpers
        let mut n = CalcNum::Float(3.0);
        num_obj_anti_log10(&mut n);
        assert!((n.as_f64() - 1000.0).abs() < 1e-12);
        let mut deg90 = CalcNum::Float(90.0);
        num_obj_sin(&mut deg90, AngleMode::Degrees);
        assert!((deg90.as_f64() - 1.0).abs() < 1e-12);

        // Radix, word width, and FlipTheBit
        engine.process_command(IDC_CLEAR);
        set_radix(&mut engine, &mut ui, IDM_HEX);
        assert!(ui.show_word_buttons);
        set_num_mode(&mut engine, &mut ui, IDC_BYTE);
        assert_eq!(engine.dw_word_bit_width, 8);
        assert!(flip_the_bit(&mut engine, 0));
        assert!(flip_the_bit(&mut engine, 3));
        assert!(!flip_the_bit(&mut engine, 8));
        assert_eq!(engine.ghno_num.to_masked_u64(0xFF), 0x09);
        assert_eq!(t_to_l("  -42abc"), -42);
        assert_eq!(u_to_dec_t(12345), "12345");
    }

    #[test]
    fn modern_win10_history_date_and_unit_converter() {
        use super::stat_and_math::*;

        let mut engine = CalcEngine::with_view(CalcView::Standard);
        let mut hist = CalcHistory::default();
        let id1 = hist.push("2 + 3 =", "5", CalcNum::Float(5.0));
        hist.push("10 * 4 =", "40", CalcNum::Float(40.0));
        assert_eq!(hist.entries().len(), 2);
        assert_eq!(hist.entries()[0].result_text, "40");
        assert!(hist.recall_into(1, &mut engine));
        assert!((engine.ghno_num.as_f64() - 5.0).abs() < 1e-12);
        assert!(hist.remove(id1));
        assert_eq!(hist.entries().len(), 1);

        // Date Calculation
        let d1 = CalendarDate::new(2024, 1, 31).unwrap();
        let d2 = CalendarDate::new(2026, 3, 15).unwrap();
        let diff = date_difference(d1, d2);
        assert_eq!(diff.years, 2);
        assert_eq!(diff.months, 1);
        assert_eq!(diff.weeks, 2);
        assert_eq!(diff.days, 1);
        assert_eq!(diff.total_days, 774);

        let plus_one_month = add_subtract_date(d1, true, 0, 1, 0);
        assert_eq!(plus_one_month, CalendarDate::new(2024, 2, 29).unwrap());
        let minus_ten_days = add_subtract_date(d2, false, 0, 0, 10);
        assert_eq!(minus_ten_days, CalendarDate::new(2026, 3, 5).unwrap());

        // Unit Converter
        assert!((convert_length(1.0, LengthUnit::Miles, LengthUnit::Kilometers) - 1.609344).abs() < 1e-9);
        assert!((convert_mass(1.0, MassUnit::Kilograms, MassUnit::Pounds) - 2.20462262185).abs() < 1e-6);
        assert!((convert_temperature(100.0, TemperatureUnit::Celsius, TemperatureUnit::Fahrenheit) - 212.0).abs() < 1e-9);
        assert!((convert_temperature(0.0, TemperatureUnit::Celsius, TemperatureUnit::Kelvin) - 273.15).abs() < 1e-9);
        assert!((convert_data(1.0, DataUnit::Kibibytes, DataUnit::Bytes) - 1024.0).abs() < 1e-9);
    }

    #[test]
    fn button_hit_testing_and_mouse_interaction_across_all_modes() {
        use super::ui::CalcLayout;

        // 1. Standard mode: click 1, 2, +, 3, 4, = via actual pixel centers.
        let mut win = CalcWindow::with_view(CalcView::Standard);
        let click_at_id = |w: &mut CalcWindow, id: u16| {
            let layout = w.layout();
            let ctrl = layout.control_by_id(id).expect("control must be visible");
            let (cx, cy) = ctrl.rect.center();
            assert_eq!(w.hit_test(cx, cy), Some(id));
            let lparam = ((cy as u16 as isize) << 16) | (cx as u16 as isize);
            w.wnd_proc(WM_LBUTTONDOWN, 0, lparam);
            assert_eq!(w.pressed_control, Some(id));
            w.wnd_proc(WM_LBUTTONUP, 0, lparam);
            assert_eq!(w.pressed_control, None);
        };
        for &id in &[IDC_1, IDC_2, IDC_ADD, IDC_3, IDC_4, IDC_EQU] {
            click_at_id(&mut win, id);
        }
        assert_eq!(win.engine.display_trimmed(), "46.");

        // Press on '5' then release outside on '9' must cancel click.
        let layout = win.layout();
        let (x5, y5) = layout.control_by_id(IDC_5).unwrap().rect.center();
        let (x9, y9) = layout.control_by_id(IDC_9).unwrap().rect.center();
        assert_eq!(win.mouse_down(x5, y5), Some(IDC_5));
        assert_eq!(win.mouse_up(x9, y9), None);
        assert_eq!(win.engine.display_trimmed(), "46.");

        // Non-interactive display control must not hit-test as a button.
        let (dx, dy) = layout.control_by_id(IDC_DISPLAY).unwrap().rect.center();
        assert_eq!(win.hit_test(dx, dy), None);

        // 2. Scientific mode: overlapping Deg/Rad/Grad vs Qword/Dword/Word/Byte respect radix,
        // and disabled Hex digits A..F do not hit-test in Dec mode.
        let mut sci = CalcWindow::with_view(CalcView::Scientific);
        let sci_dec_layout = sci.layout();
        let (rx, ry) = sci_dec_layout.control_by_id(IDC_RAD).unwrap().rect.center();
        assert_eq!(sci.hit_test(rx, ry), Some(IDC_RAD));
        assert!(sci_dec_layout.control_by_id(IDC_DWORD).is_none());
        let (ax, ay) = sci_dec_layout.control_by_id(IDC_A).unwrap().rect.center();
        assert_eq!(sci.hit_test(ax, ay), None);

        // Switch to Hex by clicking the Hex radio button inside its GroupBox.
        let (hx, hy) = sci_dec_layout.control_by_id(IDC_HEX).unwrap().rect.center();
        assert_eq!(sci.mouse_down(hx, hy), Some(IDC_HEX));
        assert_eq!(sci.mouse_up(hx, hy), Some(IDC_HEX));
        assert_eq!(sci.engine.n_radix, 16);

        let sci_hex_layout = CalcLayout::compute(&sci, sci.viewport_width, sci.viewport_height);
        assert!(sci_hex_layout.control_by_id(IDC_RAD).is_none());
        let (bx, by) = sci_hex_layout.control_by_id(IDC_BYTE).unwrap().rect.center();
        assert_eq!(sci.hit_test(bx, by), Some(IDC_BYTE));
        assert_eq!(sci.hit_test(ax, ay), Some(IDC_A));
    }

    #[test]
    fn centered_button_label_alignment_never_clipped_or_off_center() {
        let views = [
            (CalcView::Standard, IDM_DEC),
            (CalcView::Scientific, IDM_DEC),
            (CalcView::Scientific, IDM_HEX),
            (CalcView::Programmer, IDM_HEX),
        ];

        for &(view, radix_cmd) in &views {
            let mut win = CalcWindow::with_view(view);
            if view != CalcView::Standard {
                win.click(radix_cmd);
            }
            let layout = win.layout();
            let mut button_count = 0usize;

            for ctrl in &layout.controls {
                if !ctrl.visible || ctrl.kind != ControlKind::Button {
                    continue;
                }
                button_count += 1;
                let tp = ctrl
                    .text_placement
                    .expect("visible button must have text placement");
                assert!(
                    !tp.is_clipped(),
                    "button '{}' (id={}) in {:?} clipped: {:?}",
                    ctrl.label,
                    ctrl.id,
                    view,
                    tp
                );
                assert!(
                    tp.horizontal_center_error_px() <= 1,
                    "button '{}' (id={}) in {:?} off-center horizontally: err={} tp={:?}",
                    ctrl.label,
                    ctrl.id,
                    view,
                    tp.horizontal_center_error_px(),
                    tp
                );
                assert!(
                    tp.vertical_center_error_px() <= 1,
                    "button '{}' (id={}) in {:?} off-center vertically: err={} tp={:?}",
                    ctrl.label,
                    ctrl.id,
                    view,
                    tp.vertical_center_error_px(),
                    tp
                );
            }
            assert!(button_count >= 27);

            // Verify actual rendered RGBA32 ink bounding box for every button is inside its inner box.
            let w = layout.viewport_w as usize;
            let h = layout.viewport_h as usize;
            let mut fb = vec![0u8; w * h * 4];
            win.render_rgba32(&mut fb, w, h);

            let face = [212u8, 208, 200, 255];
            for ctrl in &layout.controls {
                if !ctrl.visible || ctrl.kind != ControlKind::Button || !ctrl.enabled {
                    continue;
                }
                let inner = ctrl.rect.inset(2, 2);
                let mut min_x = i32::MAX;
                let mut max_x = i32::MIN;
                let mut min_y = i32::MAX;
                let mut max_y = i32::MIN;
                for py in inner.y..inner.bottom() {
                    for px in inner.x..inner.right() {
                        let idx = (py as usize * w + px as usize) * 4;
                        let px_rgba = [fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]];
                        if px_rgba != face {
                            min_x = min_x.min(px);
                            max_x = max_x.max(px);
                            min_y = min_y.min(py);
                            max_y = max_y.max(py);
                        }
                    }
                }
                assert!(
                    min_x <= max_x && min_y <= max_y,
                    "button '{}' rendered no ink pixels",
                    ctrl.label
                );
                assert!(
                    min_x >= inner.x && max_x < inner.right() && min_y >= inner.y && max_y < inner.bottom(),
                    "rendered ink for '{}' clipped outside inner box: ink=({}..{}, {}..{}) box=({}..{}, {}..{})",
                    ctrl.label,
                    min_x,
                    max_x,
                    min_y,
                    max_y,
                    inner.x,
                    inner.right(),
                    inner.y,
                    inner.bottom()
                );
                let ink_cx_2x = min_x + max_x + 1;
                let box_cx_2x = inner.x + inner.right();
                let ink_cy_2x = min_y + max_y + 1;
                let box_cy_2x = inner.y + inner.bottom();
                assert!(
                    (ink_cx_2x - box_cx_2x).abs() <= 4,
                    "rendered ink for '{}' off-center X: ink=({}..{}) box=({}..{})",
                    ctrl.label,
                    min_x,
                    max_x,
                    inner.x,
                    inner.right()
                );
                // Baseline-only punctuation ('.') intentionally sits on the text baseline
                // within its vertically centered glyph cell.
                if ctrl.label != "." {
                    assert!(
                        (ink_cy_2x - box_cy_2x).abs() <= 4,
                        "rendered ink for '{}' off-center Y: ink=({}..{}) box=({}..{})",
                        ctrl.label,
                        min_y,
                        max_y,
                        inner.y,
                        inner.bottom()
                    );
                }
            }
        }
    }

    #[test]
    fn keyboard_input_digits_operators_enter_esc_backspace_and_numpad() {
        let mut win = CalcWindow::with_view(CalcView::Standard);

        // Top-row virtual keys: 1 2 3 Backspace + 4 5 Enter -> 12 + 45 = 57
        assert!(win.key_down(b'1' as u16, false, false));
        assert!(win.key_down(b'2' as u16, false, false));
        assert!(win.key_down(b'3' as u16, false, false));
        assert!(win.key_down(VK_BACK, false, false));
        assert_eq!(win.engine.display_trimmed(), "12.");
        assert!(win.key_down(VK_OEM_PLUS, false, true)); // Shift + '=' -> '+'
        assert!(win.key_down(b'4' as u16, false, false));
        assert!(win.key_down(b'5' as u16, false, false));
        assert!(win.key_down(VK_RETURN, false, false));
        assert_eq!(win.engine.display_trimmed(), "57.");

        // Esc clears everything
        assert!(win.key_down(VK_ESCAPE, false, false));
        assert_eq!(win.engine.display_trimmed(), "0.");

        // Numpad keys: 8 * 7 - 6 / 5 = -> ((8*7)-6)/5 = 10 in Standard mode
        for &vk in &[
            VK_NUMPAD8,
            VK_MULTIPLY,
            VK_NUMPAD7,
            VK_SUBTRACT,
            VK_NUMPAD6,
            VK_DIVIDE,
            VK_NUMPAD5,
            VK_RETURN,
        ] {
            assert!(win.key_down(vk, false, false));
        }
        assert_eq!(win.engine.display_trimmed(), "10.");

        // WM_CHAR path: Esc, then "9+1\r" -> 10, then Backspace & Esc
        win.wnd_proc(WM_CHAR, 0x1B, 0);
        for ch in "9+1\r".chars() {
            win.wnd_proc(WM_CHAR, ch as usize, 0);
        }
        assert_eq!(win.engine.display_trimmed(), "10.");

        win.wnd_proc(WM_CHAR, 0x1B, 0);
        for ch in "456\x08".chars() {
            win.wnd_proc(WM_CHAR, ch as usize, 0);
        }
        assert_eq!(win.engine.display_trimmed(), "45.");
    }

    #[test]
    fn memory_mc_mr_ms_mplus_and_scientific_unclosed_parens() {
        let mut win = CalcWindow::with_view(CalcView::Standard);

        // 5 + MS should store 5 (displayed value), not 0
        for ch in "5+".chars() {
            win.key_char(ch);
        }
        win.click(IDC_STORE);
        assert_eq!(win.engine.mem_text, " M");
        win.click(IDC_CLEAR);
        win.click(IDC_RECALL);
        assert_eq!(win.engine.display_trimmed(), "5.");

        // M+ adds 10 -> 15, then -15 M+ clears memory indicator
        for ch in "10".chars() {
            win.key_char(ch);
        }
        win.click(IDC_MPLUS);
        win.click(IDC_CLEAR);
        win.click(IDC_RECALL);
        assert_eq!(win.engine.display_trimmed(), "15.");

        win.click(IDC_SIGN);
        win.click(IDC_MPLUS);
        assert_eq!(win.engine.mem_text, "");
        win.click(IDC_MCLEAR);
        win.click(IDC_RECALL);
        assert_eq!(win.engine.display_trimmed(), "0.");

        // Scientific mode: unclosed paren auto-closes on '=': 2 * ( 3 + 4 = -> 14.
        let mut sci = CalcWindow::with_view(CalcView::Scientific);
        for ch in "2*(3+4=".chars() {
            sci.key_char(ch);
        }
        assert_eq!(sci.engine.display_trimmed(), "14.");
        assert_eq!(sci.engine.par_text, "");
        assert_eq!(sci.engine.n_par_num, 0);
    }

    #[test]
    fn programmer_mode_bases_word_widths_bitwise_and_bit_toggle_panel() {
        let mut win = CalcWindow::with_view(CalcView::Standard);
        win.click(IDM_PROGRAMMER);
        assert_eq!(win.engine.n_calc, CalcView::Programmer);
        assert_eq!(win.active_dialog_id, IDD_PROGRAMMER);
        assert_eq!(win.active_menu_id, IDM_PROGCALCMENU);

        // Byte mode signed decimal: 127 + 1 = -128, Hex = 80
        win.click(IDC_BYTE);
        for ch in "127+1=".chars() {
            win.key_char(ch);
        }
        assert_eq!(win.engine.display_trimmed(), "-128");
        win.click(IDC_HEX);
        assert_eq!(win.engine.display_trimmed(), "80");

        // Decimal point is disabled in Programmer mode
        assert!(!win.engine.is_button_enabled(IDC_PNT));

        // Interactive bit panel: toggle bit 0 and bit 2 on 0x80 -> 0x85
        let layout = win.layout();
        assert_eq!(layout.bit_cells.len(), 64);
        let bit0 = layout.bit_cells.iter().find(|c| c.bit_index == 0).unwrap();
        let bit2 = layout.bit_cells.iter().find(|c| c.bit_index == 2).unwrap();
        let bit8 = layout.bit_cells.iter().find(|c| c.bit_index == 8).unwrap();
        assert!(bit0.enabled);
        assert!(bit2.enabled);
        assert!(!bit8.enabled);
        assert!(!bit0.text_placement.is_clipped());

        // Clicking disabled bit 8 does nothing
        let (x8, y8) = bit8.rect.center();
        assert_eq!(win.hit_test_bit(x8, y8), None);
        win.mouse_down(x8, y8);
        win.mouse_up(x8, y8);
        assert_eq!(win.engine.display_trimmed(), "80");

        // Clicking bit 0 and bit 2 toggles them on -> 0x85
        for cell in [bit0, bit2] {
            let (cx, cy) = cell.rect.center();
            assert_eq!(win.hit_test_bit(cx, cy), Some(cell.bit_index));
            win.mouse_down(cx, cy);
            win.mouse_up(cx, cy);
        }
        assert_eq!(win.engine.display_trimmed(), "85");

        // Hex keyboard input + bitwise XOR: 85 ^ FF = 7A
        assert!(win.key_char('^'));
        assert!(win.key_char('f'));
        assert!(win.key_char('F'));
        assert!(win.key_char('\r'));
        assert_eq!(win.engine.display_trimmed(), "7A");

        // Switch to Octal and Binary
        win.click(IDC_OCT);
        assert_eq!(win.engine.display_trimmed(), "172");
        win.click(IDC_BIN);
        assert_eq!(win.engine.display_trimmed(), "1111010");
    }

    #[test]
    fn calc_history_recording_toggle_click_restore_clear_and_crisp_render() {
        let mut win = CalcWindow::with_view(CalcView::Standard);
        assert!(!win.history_open);
        assert!(win.history.entries().is_empty());

        // Evaluate 12 + 34 = 46
        for ch in ['1', '2', '+', '3', '4', '='] {
            assert!(win.key_char(ch));
        }
        assert_eq!(win.engine.display_trimmed(), "46.");
        assert_eq!(win.history.entries().len(), 1);
        assert_eq!(win.history.entries()[0].expression, "12 + 34 =");
        assert_eq!(win.history.entries()[0].result_text, "46");

        // Evaluate 9 * 7 = 63 (newest entry at index 0)
        for ch in ['9', '*', '7', '='] {
            assert!(win.key_char(ch));
        }
        assert_eq!(win.engine.display_trimmed(), "63.");
        assert_eq!(win.history.entries().len(), 2);
        assert_eq!(win.history.entries()[0].result_text, "63");
        assert_eq!(win.history.entries()[1].result_text, "46");

        // Click the History toggle button to open the flyout
        let layout_closed = win.layout();
        let (hx, hy) = layout_closed.history_btn_rect.center();
        assert_eq!(win.hit_test(hx, hy), Some(IDC_HISTORY_TOGGLE));
        win.mouse_down(hx, hy);
        assert_eq!(win.mouse_up(hx, hy), Some(IDC_HISTORY_TOGGLE));
        assert!(win.history_open);

        // Render closed vs open and confirm the flyout visibly renders
        let w = win.viewport_width as usize;
        let h = win.viewport_height as usize;
        let mut fb_open = vec![0u8; w * h * 4];
        win.render_rgba32(&mut fb_open, w, h);
        assert!(fb_open.chunks_exact(4).any(|p| p != &fb_open[0..4]));

        // Click the second history entry ("46") to restore it into the display
        let layout_open = win.layout();
        assert!(layout_open.history_panel_rect.is_some());
        assert_eq!(layout_open.history_entry_rects.len(), 2);
        let (_, entry1_rect) = layout_open.history_entry_rects[1];
        let (ex, ey) = entry1_rect.center();
        assert_eq!(win.hit_test(ex, ey), Some(IDC_HISTORY_ENTRY_BASE + 1));
        win.mouse_down(ex, ey);
        assert_eq!(win.mouse_up(ex, ey), Some(IDC_HISTORY_ENTRY_BASE + 1));
        assert!(!win.history_open);
        assert_eq!(win.engine.display_trimmed(), "46.");

        // Reopen History and click the Clear button
        win.mouse_down(hx, hy);
        win.mouse_up(hx, hy);
        assert!(win.history_open);
        let clear_r = win.layout().history_clear_rect.expect("clear button visible");
        let (cx, cy) = clear_r.center();
        assert_eq!(win.hit_test(cx, cy), Some(IDC_HISTORY_CLEAR));
        win.mouse_down(cx, cy);
        assert_eq!(win.mouse_up(cx, cy), Some(IDC_HISTORY_CLEAR));
        assert!(win.history.entries().is_empty());

        // Verify Win11 calc_variants crisp AA chrome hit-test & history flyout rendering
        use crate::ported::edition_app_variants::{
            calc_variants::{
                compute_calc_history_panel_layout, compute_calc_layout,
                render_calc_variant_with_history_rgba32, CalcEdition, HistoryPanelHit,
                IDC_HAMBURGER, IDC_HISTORY_TOGGLE as VAR_HIST_ID,
            },
            Rect as VarRect,
        };
        let vlayout = compute_calc_layout(CalcEdition::Win11Fluent, VarRect::new(0, 0, 320, 500));
        let hbtn = vlayout.chrome.history_btn_rect.expect("Win11 history button");
        assert_eq!(
            vlayout.hit_test_chrome(hbtn.x + hbtn.w / 2, hbtn.y + hbtn.h / 2),
            Some(VAR_HIST_ID)
        );
        let ham = vlayout.chrome.hamburger_rect.expect("Win11 hamburger button");
        assert_eq!(
            vlayout.hit_test_chrome(ham.x + ham.w / 2, ham.y + ham.h / 2),
            Some(IDC_HAMBURGER)
        );
        let entries = vec![
            ("12 + 34 =".to_string(), "46".to_string()),
            ("9 * 7 =".to_string(), "63".to_string()),
        ];
        let panel = compute_calc_history_panel_layout(&vlayout, entries.len());
        let (_, r0) = panel.entry_rects[0];
        assert_eq!(panel.hit_test(r0.x + 4, r0.y + 4), HistoryPanelHit::Entry(0));
        let cr = panel.clear_btn_rect.expect("variant clear button");
        assert_eq!(panel.hit_test(cr.x + 4, cr.y + 4), HistoryPanelHit::Clear);

        let mut vbuf = vec![0u8; 320 * 500 * 4];
        render_calc_variant_with_history_rgba32(
            &vlayout,
            "63",
            "9 * 7 =",
            true,
            &entries,
            Some(VAR_HIST_ID),
            None,
            Some(0),
            false,
            &mut vbuf,
            320,
            500,
        );
        assert!(vbuf.chunks_exact(4).any(|p| p != &vbuf[0..4]));
    }

    #[test]
    fn calc_button_centering_with_host_truetype_memory_mminus_precision_and_chained_history() {
        fn mock_measure(text: &str, style: crate::ported::text_render::TextStyle) -> i32 {
            let char_w = (style.size_px * 0.55).round().max(4.0) as i32;
            (text.chars().count() as i32) * char_w
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride_px: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
        }

        // 1. Verify button label centering under host TrueType renderer across all 3 views.
        {
            let _guard =
                crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
            for view in [CalcView::Standard, CalcView::Scientific, CalcView::Programmer] {
                let win = CalcWindow::with_view(view);
                let layout = win.layout();
                for ctrl in layout
                    .controls
                    .iter()
                    .filter(|c| c.visible && c.kind == ControlKind::Button)
                {
                    let tp = ctrl
                        .text_placement
                        .expect("visible button must have centered text placement");
                    assert!(
                        tp.horizontal_center_error_px() <= 1,
                        "view {:?} button {} ('{}') horizontal center error {} > 1",
                        view,
                        ctrl.id,
                        ctrl.label,
                        tp.horizontal_center_error_px()
                    );
                    assert!(
                        tp.vertical_center_error_px() <= 1,
                        "view {:?} button {} ('{}') vertical center error {} > 1",
                        view,
                        ctrl.id,
                        ctrl.label,
                        tp.vertical_center_error_px()
                    );
                }
            }
        }

        // 2. Precision: 0.1 + 0.2 == 0.3, cos(90 deg) == 0, sin(30 deg) == 0.5, tan(90 deg) error
        let mut std_win = CalcWindow::with_view(CalcView::Standard);
        for ch in "0.1+0.2=".chars() {
            std_win.key_char(ch);
        }
        assert_eq!(std_win.engine.display_trimmed(), "0.3");

        let mut sci_win = CalcWindow::with_view(CalcView::Scientific);
        sci_win.click(IDC_9);
        sci_win.click(IDC_0);
        sci_win.click(IDC_COS);
        assert_eq!(sci_win.engine.display_trimmed(), "0.");
        sci_win.click(IDC_CLEAR);
        sci_win.click(IDC_3);
        sci_win.click(IDC_0);
        sci_win.click(IDC_SIN);
        assert_eq!(sci_win.engine.display_trimmed(), "0.5");
        sci_win.click(IDC_CLEAR);
        sci_win.click(IDC_9);
        sci_win.click(IDC_0);
        sci_win.click(IDC_TAN);
        assert!(sci_win.engine.b_error);

        // 3. Memory keys: MS, M+, M- (including Ctrl+Q), MR, MC
        let mut mem_win = CalcWindow::with_view(CalcView::Standard);
        mem_win.click(IDC_2);
        mem_win.click(IDC_5);
        mem_win.click(IDC_STORE); // M = 25
        mem_win.click(IDC_CLEAR);
        mem_win.click(IDC_1);
        mem_win.click(IDC_0);
        mem_win.click(IDC_MPLUS); // M = 35
        mem_win.click(IDC_CLEAR);
        mem_win.click(IDC_7);
        mem_win.click(IDC_MMINUS); // M = 28
        mem_win.click(IDC_CLEAR);
        mem_win.click(IDC_3);
        mem_win.key_down(b'Q' as u16, true, false); // Ctrl+Q -> M- -> M = 25
        mem_win.click(IDC_CLEAR);
        mem_win.click(IDC_RECALL);
        assert_eq!(mem_win.engine.display_trimmed(), "25.");
        mem_win.click(IDC_MCLEAR);
        assert_eq!(mem_win.engine.mem_text.trim(), "");

        // 4. Chained operations live History recording: 1 + 2 + 3 = -> "3 + 3 =" / "6"
        let mut hist_win = CalcWindow::with_view(CalcView::Standard);
        for ch in "1+2+3=".chars() {
            hist_win.key_char(ch);
        }
        assert_eq!(hist_win.engine.display_trimmed(), "6.");
        assert_eq!(hist_win.history.entries().len(), 1);
        assert_eq!(hist_win.history.entries()[0].expression, "3 + 3 =");
        assert_eq!(hist_win.history.entries()[0].result_text, "6");

        // 5. Repeated '=' records accurate repeat expressions in History ("6 + 3 =" -> "9", "9 + 3 =" -> "12").
        hist_win.click(IDC_EQU);
        assert_eq!(hist_win.engine.display_trimmed(), "9.");
        assert_eq!(hist_win.history.entries()[0].expression, "6 + 3 =");
        assert_eq!(hist_win.history.entries()[0].result_text, "9");
        hist_win.click(IDC_EQU);
        assert_eq!(hist_win.engine.display_trimmed(), "12.");
        assert_eq!(hist_win.history.entries()[0].expression, "9 + 3 =");
        assert_eq!(hist_win.history.entries()[0].result_text, "12");

        // 6. View menu switching (Standard -> Scientific -> Programmer -> Standard) and divide-by-zero recovery.
        hist_win.click(IDM_SC);
        assert_eq!(hist_win.engine.n_calc, CalcView::Scientific);
        assert_eq!(hist_win.active_dialog_id, IDD_SCIENTIFIC);
        hist_win.click(IDM_PROGRAMMER);
        assert_eq!(hist_win.engine.n_calc, CalcView::Programmer);
        assert_eq!(hist_win.active_dialog_id, IDD_PROGRAMMER);
        hist_win.click(IDM_SSC);
        assert_eq!(hist_win.engine.n_calc, CalcView::Standard);
        assert_eq!(hist_win.active_dialog_id, IDD_STANDARD);
        for ch in "5/0=".chars() {
            hist_win.key_char(ch);
        }
        assert!(hist_win.engine.b_error);
        assert_eq!(hist_win.engine.display_trimmed(), "Cannot divide by zero.");
        hist_win.click(IDC_CLEAR);
        assert!(!hist_win.engine.b_error);
        assert_eq!(hist_win.engine.display_trimmed(), "0.");
    }
}
